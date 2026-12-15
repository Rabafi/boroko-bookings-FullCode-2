-- UNAPPLIED PROPOSAL. Requires the Day Use authority/config/resource drafts,
-- 20261113085000_day_use_billing_guard.sql and the existing financial receipt contract.
-- Never run this file against a customer database as an acceptance fixture.
-- Local PostgreSQL acceptance does not establish linked-schema compatibility.
begin;

-- The immutable financial operation receipt owns the source relationship.
-- Tender wording and a device-local marker cannot establish/erase a receivable.
create or replace view public.day_use_billing_sources as
select p.*,
       f.entity_id as billing_booking_id,
       c.id as billing_charge_id,
       c.amount as billing_charge_amount,
       c.voided_at as billing_charge_voided_at,
       r.resolution as billing_resolution,
       r.operation_key as billing_resolution_key,
       case
         when r.resolution = 'no_charge' and f.operation_key is null then 'standalone'
         when r.resolution = 'voided' and f.operation_type = 'add_booking_charge'
              and f.operation_result->>'success' = 'true' and c.id is not null and b.id is not null
              and c.booking_id = f.entity_id and c.amount = p.total and c.voided_at is not null
              and r.charge_id = c.id and r.booking_id = b.id then 'standalone'
         when r.entry_id is not null then 'inconsistent'
         when f.operation_key is not null and
              (f.operation_type is distinct from 'add_booking_charge' or c.id is null or b.id is null or f.operation_result->>'success' is distinct from 'true'
               or c.booking_id is distinct from f.entity_id
               or c.amount is distinct from p.total) then 'inconsistent'
         when c.voided_at is not null then 'voided'
         when c.id is not null then 'posted'
         when lower(btrim(coalesce(p.payment_method, ''))) like 'charge to booking%' then 'unknown'
         else 'standalone'
       end as billing_state,
       f.operation_key is not null as billing_has_receipt
  from public.pool_day_use p
  left join public.financial_operation_idempotency f
    on f.lodge_id = p.lodge_id
   and f.operation_key = 'dayuse-charge:' || p.id::text
  left join public.booking_charges c
    on c.lodge_id = f.lodge_id and c.id::text = f.operation_result->>'id'
  left join public.bookings b
    on b.lodge_id = f.lodge_id and b.id = f.entity_id
  left join public.day_use_billing_resolutions r
    on r.lodge_id = p.lodge_id and r.entry_id = p.id;
revoke all on public.day_use_billing_sources from public, anon, authenticated;

-- Keep all original columns/types for the four legacy report aggregations.
-- A receipt excludes the visit until a void/no-charge resolution is recorded
-- on the server. Recovery changes the billing owner; it records no payment.
create or replace view public.day_use_direct_report_rows as
select p.* from public.pool_day_use p
 join public.day_use_billing_sources s on s.lodge_id=p.lodge_id and s.id=p.id
 where lower(btrim(coalesce(p.status, ''))) <> 'cancelled'
   and lower(btrim(coalesce(p.payment_method, ''))) not like 'charge to booking%'
   and p.total is not null and p.total >= 0
   and s.billing_state = 'standalone';
revoke all on public.day_use_direct_report_rows from public, anon, authenticated;

create or replace function public.get_day_use_billing_status(p_lodge_id uuid, p_entry_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare v_row record; v_deleted boolean; v_receipt record;
begin
  perform public.app_day_use_require_lodge(p_lodge_id,
    array['admin','manager','finance','receptionist','front_desk','super_admin']);
  select * into v_row from public.day_use_billing_sources
   where lodge_id = p_lodge_id and id = p_entry_id;
  if found then
    return jsonb_build_object('success', true, 'id', v_row.id,
      'state', v_row.billing_state, 'booking_id', v_row.billing_booking_id,
      'charge_id', v_row.billing_charge_id, 'amount', v_row.billing_charge_amount,
      'voided_at', v_row.billing_charge_voided_at, 'entry_total', v_row.total,
      'resolution', v_row.billing_resolution, 'resolution_operation_key',v_row.billing_resolution_key,
      'source', 'server-receipt', 'operation_key', 'dayuse-charge:' || p_entry_id::text);
  end if;
  select deleted_at is not null into v_deleted from public.day_use_create_receipts
   where lodge_id = p_lodge_id and entry_id = p_entry_id;
  select f.entity_id, c.id, c.amount, c.voided_at into v_receipt
    from public.financial_operation_idempotency f
    left join public.booking_charges c on c.lodge_id = f.lodge_id
      and c.id::text = f.operation_result->>'id'
   where f.lodge_id = p_lodge_id
     and f.operation_key = 'dayuse-charge:' || p_entry_id::text;
  return jsonb_build_object('success', true, 'id', p_entry_id,
    'state', case when found then 'inconsistent' when v_deleted then 'deleted' else 'missing' end,
    'booking_id', v_receipt.entity_id, 'charge_id', v_receipt.id,
    'amount', v_receipt.amount, 'voided_at', v_receipt.voided_at,
    'source', 'server-receipt', 'operation_key', 'dayuse-charge:' || p_entry_id::text);
end;
$$;

create or replace function public.get_day_use_report(p_lodge_id uuid, p_start_date date, p_end_date date)
returns jsonb language plpgsql stable security definer set search_path = public
as $$
declare v_direct numeric; v_booked numeric; v_deposit numeric; v_balance numeric;
  v_active integer; v_cancelled integer; v_standalone integer; v_unresolved integer;
  v_orphans integer; v_booking_mismatches integer;
begin
  perform public.app_day_use_require_lodge(p_lodge_id,
    array['admin','manager','finance','receptionist','front_desk','super_admin']);
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'A valid report date range is required.' using errcode = '22023';
  end if;
  select count(*) filter (where lower(btrim(coalesce(s.status,''))) <> 'cancelled'),
         count(*) filter (where lower(btrim(coalesce(s.status,''))) = 'cancelled'),
         count(*) filter (where lower(btrim(coalesce(s.status,''))) <> 'cancelled' and s.billing_state='standalone'),
         count(*) filter (where s.billing_state in ('unknown','inconsistent','voided')
           or s.total is null or s.total < 0
           or (lower(btrim(coalesce(s.status,''))) = 'cancelled' and s.billing_state='posted')),
         coalesce(sum(s.billing_charge_amount) filter (where s.billing_state='posted'),0)
    into v_active,v_cancelled,v_standalone,v_unresolved,v_booked
    from public.day_use_billing_sources s
   where s.lodge_id=p_lodge_id and s.date between p_start_date and p_end_date;
  select coalesce(sum(total),0),coalesce(sum(deposit_amount),0),coalesce(sum(balance_due),0)
    into v_direct,v_deposit,v_balance from public.day_use_direct_report_rows
   where lodge_id=p_lodge_id and date between p_start_date and p_end_date;
  -- An orphaned live charge must not disappear because its visit was removed.
  -- Use the charge's ledger date when there is no service-date row to select.
  select count(*) into v_orphans
    from public.financial_operation_idempotency f
    left join public.booking_charges c on c.lodge_id=f.lodge_id and c.id::text=f.operation_result->>'id'
   where f.lodge_id=p_lodge_id
     and f.operation_key like 'dayuse-charge:%'
     and coalesce(c.created_at,f.created_at)::date between p_start_date and p_end_date
     and not exists (select 1 from public.pool_day_use p
       where p.lodge_id=f.lodge_id and f.operation_key='dayuse-charge:' || p.id::text)
     and (c.id is null or c.voided_at is null);
  -- A correct receipt alone does not prove that the booking projection used
  -- by the existing reports includes the live charge once.
  select count(*) into v_booking_mismatches
    from public.bookings b
   where b.lodge_id=p_lodge_id
     and exists (select 1 from public.day_use_billing_sources s
       where s.lodge_id=b.lodge_id and s.billing_booking_id=b.id
         and s.date between p_start_date and p_end_date
         and s.billing_state in ('posted','voided'))
     and (lower(coalesce(b.status,''))='cancelled'
       or b.charges_total is distinct from (
         select greatest(0,coalesce(sum(c.amount),0)) from public.booking_charges c
          where c.lodge_id=b.lodge_id and c.booking_id=b.id and c.voided_at is null));
  return jsonb_build_object('source','server-receipt','active_count',v_active,
    'cancelled_count',v_cancelled,'standalone_count',v_standalone,
    'direct_value_estimate',v_direct,'booking_owned_value',v_booked,
    'deposit_recorded_estimate',v_deposit,'balance_due_estimate',v_balance,
    'cash_collected',null,'cash_ledger_available',false,
    'value_basis','service-date visit value; booking-owned values are already in booking reports',
    'unresolved_count',v_unresolved+v_orphans+v_booking_mismatches,'orphan_charge_count',v_orphans,
    'booking_mismatch_count',v_booking_mismatches,
    'complete',v_unresolved+v_orphans+v_booking_mismatches=0 and v_standalone=0,
    'financial_truth',case when v_unresolved+v_orphans+v_booking_mismatches=0 and v_standalone=0 then 'reconciled_booking_sources' else 'incomplete' end);
end;
$$;

-- Correct the existing calculations in place, preserving all later payment
-- readers, refund handling, outlet logic and finality wrappers. A missing or
-- changed body aborts the entire proposal; no silent partial rewrite.
do $$
declare v_sig text; v_def text; v_new text;
begin
  foreach v_sig in array array[
    'public.get_manager_dashboard_snapshot(uuid,date)',
    'public.get_reports_snapshot_before_refund_fee_fix(uuid,date)',
    'public.get_profit_loss_summary_before_finality(uuid,date,date)',
    'public.get_outlet_profit_loss_summary(uuid,date,date)'
  ] loop
    if to_regprocedure(v_sig) is null then raise exception 'Required report is absent: %',v_sig; end if;
    select pg_get_functiondef(to_regprocedure(v_sig)) into v_def;
    if (select count(*) from regexp_matches(v_def,'from[[:space:]]+public\.pool_day_use\M','gi')) <> 1 then
      raise exception 'Expected exactly one Day Use aggregation in %; inspect target schema.',v_sig;
    end if;
    v_new := regexp_replace(v_def,'from[[:space:]]+public\.pool_day_use\M','from public.day_use_direct_report_rows','gi');
    execute v_new;
  end loop;
end;
$$;

-- Add scoped source reconciliation to existing report envelopes. Existing
-- incompleteness is preserved. A successful transport never certifies cash.
do $$
declare v_name text; v_sig text; v_internal text; v_params text; v_args text;
  v_start text; v_end text; v_role text; v_roles text[]; v_default text;
begin
  foreach v_name in array array['get_manager_dashboard_snapshot','get_reports_snapshot',
    'get_profit_loss_summary','get_outlet_profit_loss_summary'] loop
    if v_name in ('get_manager_dashboard_snapshot','get_reports_snapshot') then
      v_sig := v_name || '(uuid,date)'; v_params := 'p_lodge_id uuid,p_today date default current_date';
      v_args := 'p_lodge_id,p_today';
      v_start := 'date_trunc(''month'',coalesce(p_today,current_date)::timestamp)::date';
      v_end := '(date_trunc(''month'',coalesce(p_today,current_date)::timestamp)+interval ''1 month''-interval ''1 day'')::date';
    else
      v_sig := v_name || '(uuid,date,date)'; v_params := 'p_lodge_id uuid,p_start_date date,p_end_date date';
      v_args := 'p_lodge_id,p_start_date,p_end_date'; v_start := 'p_start_date'; v_end := 'p_end_date';
    end if;
    v_roles := array[]::text[];
    foreach v_role in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(v_role,'public.' || v_sig,'execute') then v_roles:=array_append(v_roles,v_role); end if;
    end loop;
    v_internal := v_name || '_before_day_use_reconciliation';
    if to_regprocedure(replace('public.' || v_sig,v_name,v_internal)) is not null then
      raise exception 'Day Use report wrapper already exists; use a reviewed forward correction.';
    end if;
    execute format('alter function public.%s rename to %I',v_sig,v_internal);
    execute format('revoke all on function public.%s from public,anon,authenticated,service_role',replace(v_sig,v_name,v_internal));
    execute format($wrapper$
      create function public.%I(%s) returns jsonb language plpgsql stable security definer set search_path=public as $body$
      declare v_report jsonb; v_day_use jsonb;
      begin
        v_day_use:=public.get_day_use_report(p_lodge_id,%s,%s);
        v_report:=public.%I(%s);
        return v_report || jsonb_build_object('dayUseReport',v_day_use,
          'dayUseValueBasis','visit_value_estimate','dayUseCashCollected',null,
          'complete',coalesce((v_report->>'complete')::boolean,false) and (v_day_use->>'complete')::boolean,
          '_complete',coalesce((v_report->>'complete')::boolean,false) and (v_day_use->>'complete')::boolean,
          'financial_truth',case when (v_day_use->>'complete')::boolean then coalesce(v_report->>'financial_truth','unqualified') else 'server_incomplete' end);
      end;$body$;
    $wrapper$,v_name,v_params,v_start,v_end,v_internal,v_args);
    execute format('revoke all on function public.%s from public',v_sig);
    foreach v_role in array v_roles loop execute format('grant execute on function public.%s to %I',v_sig,v_role); end loop;
  end loop;
end;
$$;

revoke all on function public.get_day_use_billing_status(uuid,uuid),public.get_day_use_report(uuid,date,date) from public;
grant execute on function public.get_day_use_billing_status(uuid,uuid),public.get_day_use_report(uuid,date,date) to anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
