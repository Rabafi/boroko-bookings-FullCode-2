-- Phase 4: populate previously empty reconciliation-v2 events.
-- Additive forward-only draft; original v2 implementation remains intact internally.
begin;

alter function public.ri_run_reconciliation_v2(uuid,date,text)
 rename to _ri_phase4_original_reconciliation_v2;
revoke all on function public._ri_phase4_original_reconciliation_v2(uuid,date,text)
 from public,anon,authenticated,service_role;

create or replace function public.ri_run_reconciliation_v2(p_lodge_id uuid,p_business_date date,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
 v_result jsonb;
 v_key text;
 v_policy public.ri_policy%rowtype;
 v_timezone text:='UTC';
 v_grace_minutes integer;
 v_rate_floor numeric;
 v_rate_tolerance numeric;
 v_count integer:=0;
 v_amount numeric:=0;
 v_evidence jsonb:='[]'::jsonb;
 v_categories jsonb;
 v_critical integer:=0;
begin
 perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);

 -- The existing implementation supplies every existing category and key policy.
 v_result:=public._ri_phase4_original_reconciliation_v2(p_lodge_id,p_business_date,p_operation_key);
 v_key:=v_result->>'operation_key';
 select * into v_policy from public.ri_policy p where p.lodge_id=p_lodge_id;
 v_timezone:=coalesce(v_policy.timezone,'UTC');
 v_grace_minutes:=v_policy.alert_grace_minutes;
 v_rate_floor:=v_policy.rate_floor_amount;
 v_rate_tolerance:=v_policy.rate_floor_tolerance;

 -- C-08 backdated_posting. Two independently observable sources are supported:
 -- server payment recorded_at/created_at vs paid_at, and original client vs server
 -- capture for durable offline intents. No grace is invented when it is pending.
 v_count:=0; v_amount:=0; v_evidence:='[]'::jsonb;
 if v_grace_minutes is not null then
  with source(kind,event_id,operation_key,operation_type,client_at,server_at) as (
   select 'payment',p.id::text,p.idempotency_key,'paid_at_vs_created_at',p.paid_at,p.created_at
   from public.payments p
   where p.lodge_id=p_lodge_id
    and p.paid_at < p.created_at-make_interval(mins=>v_grace_minutes)
    and ((p.paid_at at time zone v_timezone)::date=p_business_date
      or (p.created_at at time zone v_timezone)::date=p_business_date)
   union all
   select 'offline_intent',i.id::text,i.original_operation_key,i.operation_type,i.client_operation_at,i.server_captured_at
   from public.ri_offline_intent i
   where i.lodge_id=p_lodge_id
    and i.client_operation_at is not null
    and i.server_captured_at-i.client_operation_at>make_interval(mins=>v_grace_minutes)
    and ((i.client_operation_at at time zone v_timezone)::date=p_business_date
      or (i.server_captured_at at time zone v_timezone)::date=p_business_date)
  )
  select count(*)::int,coalesce(jsonb_agg(jsonb_build_object(
    'kind',kind,'event_id',event_id,'operation_key',operation_key,'operation_type',operation_type,'source',kind,
    'client_operation_at',client_at,'server_operation_at',server_at,
    'client_operation_at_semantic',case when kind='payment' then 'paid_at' else 'original_offline_client_operation_at' end,
    'server_operation_at_semantic',case when kind='payment' then 'payment_created_at' else 'server_captured_at' end,
    'grace_minutes',v_grace_minutes
  ) order by kind,event_id),'[]'::jsonb)
  into v_count,v_evidence from source;
 end if;
 update public.ri_reconciliation_v2 set count=v_count,amount=0,evidence=v_evidence,
   pending_configuration=v_grace_minutes is null
 where lodge_id=p_lodge_id and operation_key=v_key and category='backdated_posting';

 -- C-08 offline_replay_after_close. Capture after a closed business date is not
 -- permission to replay silently; original operation key and evidence are retained.
 with source as (
  select i.id,i.original_operation_key,i.operation_type,i.client_operation_at,i.server_captured_at,n.id as close_id,n.closed_at
  from public.ri_offline_intent i
  join public.night_audit_close n on n.lodge_id=i.lodge_id
   and n.business_date=p_business_date and n.status='closed' and n.closed_at is not null
  where i.lodge_id=p_lodge_id
   and n.business_date=p_business_date
   and i.server_captured_at>n.closed_at
   and (i.client_operation_at is null or i.client_operation_at<=n.closed_at)
 )
 select count(*)::int,coalesce(jsonb_agg(jsonb_build_object(
   'intent_id',id,'original_operation_key',original_operation_key,'operation_type',operation_type,
   'client_operation_at',client_operation_at,'server_captured_at',server_captured_at,
   'close_id',close_id,'closed_at',closed_at,'original_key_retained',true
 ) order by id),'[]'::jsonb) into v_count,v_evidence from source;
 update public.ri_reconciliation_v2 set count=v_count,amount=0,evidence=v_evidence,pending_configuration=false
 where lodge_id=p_lodge_id and operation_key=v_key and category='offline_replay_after_close';

 -- C-07 deposit_unreconciled. Compare expected deposit with deposit receipts,
 -- and for settled/cancelled stays require refund + retained-fee disposition.
 with source as (
  select b.id,b.status,coalesce(b.deposit_amount,0)::numeric as expected_deposit,
   coalesce(sum(p.amount) filter(where p.type='deposit'),0)::numeric as deposit_received,
   coalesce(sum(abs(p.amount)) filter(where p.type='refund'),0)::numeric as refunded,
   coalesce(sum(p.amount) filter(where p.type='retention_fee'),0)::numeric as retained
  from public.bookings b
  left join public.payments p on p.booking_id=b.id and p.lodge_id=b.lodge_id
  where b.lodge_id=p_lodge_id
   and (coalesce(b.deposit_amount,0)>0 or exists(select 1 from public.payments pd where pd.booking_id=b.id and pd.lodge_id=b.lodge_id and pd.type='deposit'))
   and (b.check_in=p_business_date
     or (b.updated_at at time zone v_timezone)::date=p_business_date
     or (b.created_at at time zone v_timezone)::date=p_business_date
     or exists(select 1 from public.payments pp where pp.booking_id=b.id and pp.lodge_id=b.lodge_id and pp.type='deposit' and (pp.paid_at at time zone v_timezone)::date=p_business_date))
  group by b.id,b.status,b.deposit_amount
 ), evaluated as (
  select *,refunded+retained as settled,
   abs(deposit_received-expected_deposit) as receipt_mismatch,
   case when b.status in('cancelled','checked_out','no_show') then greatest(deposit_received-refunded-retained,0) else 0 end as unsettled
  from source b
 ), unreconciled as (
  select * from evaluated where receipt_mismatch>0 or unsettled>0
 )
 select count(*)::int,coalesce(sum(receipt_mismatch+unsettled),0),coalesce(jsonb_agg(jsonb_build_object(
   'booking_id',id,'status',status,'expected_deposit',expected_deposit,'deposit_received',deposit_received,
   'refunded',refunded,'retained',retained,'settled',settled,'receipt_mismatch',receipt_mismatch,'unsettled',unsettled,
   'reconciliation','deposit received vs refund settled or retained'
 ) order by id),'[]'::jsonb) into v_count,v_amount,v_evidence from unreconciled;
 update public.ri_reconciliation_v2 set count=v_count,amount=v_amount,evidence=v_evidence,pending_configuration=false
 where lodge_id=p_lodge_id and operation_key=v_key and category='deposit_unreconciled';

 -- C-05 rate_below_floor. Only an explicitly configured floor + tolerance emits
 -- findings. Existing rate plans/calendars are not replaced; unset new floor
 -- policy remains pending_configuration and never invents a threshold.
 v_count:=0; v_amount:=0; v_evidence:='[]'::jsonb;
 if v_rate_floor is not null and v_rate_tolerance is not null then
  with source as (
   select b.id,b.total_amount,b.check_in,b.check_out,
    (coalesce(b.total_amount,0)/greatest(coalesce(b.check_out-b.check_in,1),1))::numeric as rate_per_night
   from public.bookings b
   where b.lodge_id=p_lodge_id and b.check_in=p_business_date
    and coalesce(b.status,'') not in('cancelled','no_show')
  ), unreconciled as (
   select *,v_rate_floor as configured_floor,v_rate_tolerance as configured_tolerance,
    greatest(v_rate_floor-v_rate_tolerance-rate_per_night,0)::numeric as shortfall
   from source where rate_per_night < v_rate_floor-v_rate_tolerance
  )
  select count(*)::int,coalesce(sum(shortfall),0),coalesce(jsonb_agg(jsonb_build_object(
    'booking_id',id,'total_amount',total_amount,'check_in',check_in,'check_out',check_out,
    'rate_per_night',rate_per_night,'configured_floor',configured_floor,'configured_tolerance',configured_tolerance,
    'shortfall',shortfall,'mandatory_approved_override_required',true
  ) order by id),'[]'::jsonb) into v_count,v_amount,v_evidence from unreconciled;
 end if;
 update public.ri_reconciliation_v2 set count=v_count,amount=v_amount,evidence=v_evidence,
   pending_configuration=v_rate_floor is null or v_rate_tolerance is null
 where lodge_id=p_lodge_id and operation_key=v_key and category='rate_below_floor';

 -- Rebuild authoritative output after replacing the four placeholders.
 select coalesce(jsonb_agg(jsonb_build_object('category',category,'severity',severity,'count',count,'pending_configuration',pending_configuration) order by category),'[]'::jsonb)
 into v_categories from public.ri_reconciliation_v2 r
 where r.lodge_id=p_lodge_id and r.operation_key=v_key;
 select count(*)::int into v_critical from public.ri_reconciliation_v2 r
 where r.lodge_id=p_lodge_id and r.operation_key=v_key and r.severity='critical' and r.count>0;
 v_result:=jsonb_set(v_result,'{categories}',coalesce(v_categories,'[]'::jsonb));
 return v_result||jsonb_build_object('critical_count',v_critical,'checks_passed',v_critical=0,
   'phase4_events_populated',jsonb_build_array('backdated_posting','offline_replay_after_close','deposit_unreconciled','rate_below_floor'),
   'new_thresholds_invented',false,'v1_unchanged',true);
end; $$;
revoke all on function public.ri_run_reconciliation_v2(uuid,date,text) from public;
grant execute on function public.ri_run_reconciliation_v2(uuid,date,text) to anon,authenticated,service_role;

commit;
