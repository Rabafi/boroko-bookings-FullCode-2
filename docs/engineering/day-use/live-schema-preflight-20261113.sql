-- Read-only metadata only; no guest, payment, booking or other business rows.
begin read only;
select jsonb_build_object(
  'database', current_database(),
  'server_version', current_setting('server_version'),
  'captured_at', now(),
  'relations', (select jsonb_object_agg(name,to_regclass('public.'||name)::text)
    from unnest(array['pool_day_use','day_use_config','event_booking_resources',
      'booking_charges','financial_operation_idempotency','day_use_create_receipts',
      'day_use_billing_resolutions','day_use_billing_sources']) name),
  'columns', (select jsonb_agg(jsonb_build_object('table',table_name,'column',column_name,
      'type',data_type,'nullable',is_nullable) order by table_name,ordinal_position)
    from information_schema.columns where table_schema='public'
      and ((table_name='pool_day_use' and column_name in
        ('id','lodge_id','date','status','total','deposit_amount','balance_due','payment_method','updated_at','request_hash'))
       or (table_name='event_booking_resources' and column_name in
        ('event_booking_id','lodge_id','resource_key','start_at','end_at','allocation_window_mode'))
       or (table_name='booking_charges' and column_name in
        ('id','lodge_id','booking_id','amount','voided_at')))),
  'functions', (select jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,
      'security_definer',p.prosecdef,'definition_md5',md5(pg_get_functiondef(p.oid)),
      'day_use_source_count',case when p.prokind='f' then
        (select count(*) from regexp_matches(pg_get_functiondef(p.oid),'from[[:space:]]+public\.pool_day_use\M','gi')) end,
      'anon_execute',has_function_privilege('anon',p.oid,'execute'),
      'authenticated_execute',has_function_privilege('authenticated',p.oid,'execute'))
      order by p.oid::regprocedure::text)
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f' and p.proname in (
      'add_pool_day_use','update_pool_day_use','delete_pool_day_use','save_day_use_config',
      'add_booking_charge','get_day_use_report','get_day_use_billing_status','resolve_day_use_booking_charge',
      'get_manager_dashboard_snapshot','get_reports_snapshot_before_refund_fee_fix',
      'get_profit_loss_summary_before_finality','get_outlet_profit_loss_summary')),
  'triggers', (select coalesce(jsonb_agg(jsonb_build_object('table',c.relname,'name',t.tgname,
      'enabled',t.tgenabled) order by c.relname,t.tgname),'[]'::jsonb)
    from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in ('pool_day_use','event_booking_resources','conference_bookings') and not t.tgisinternal)
) as day_use_schema_preflight;
commit;
