-- Revenue Integrity / Phase -1 / C-19 (T19)
-- reset_test_data may NOT delete original financial audit evidence.
-- Require an authorised owner/admin session + server-verified explicit test lodge
-- + same scope for preview/execution; preserve financial_audit_log; append a
-- separate reset event; protect against indirect deletion via FK cascade/trigger
-- for audit tables; reject PWA; session-derived actor. Additive + forward-only.

begin;

-- Audit-preservation hardening for financial_audit_log: block ANY delete (not just
-- client RLS), including SECURITY DEFINER + cascade + trigger sources. Original
-- evidence is never removed. (reset_test_data no longer deletes it; this is belt-and-braces.)
create or replace function public._financial_audit_log_block_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'financial_audit_log rows are append-only; original audit evidence cannot be changed or deleted'
    using errcode = '55000';
end;
$$;

drop trigger if exists financial_audit_log_no_delete on public.financial_audit_log;
create trigger financial_audit_log_no_delete
  before delete on public.financial_audit_log
  for each row execute function public._financial_audit_log_block_delete();
drop trigger if exists financial_audit_log_no_update on public.financial_audit_log;
create trigger financial_audit_log_no_update
  before update on public.financial_audit_log
  for each row execute function public._financial_audit_log_block_delete();
drop trigger if exists financial_audit_log_no_truncate on public.financial_audit_log;
create trigger financial_audit_log_no_truncate
  before truncate on public.financial_audit_log
  for each statement execute function public._financial_audit_log_block_delete();

-- separate reset event (original rows + this event; tombstone alone insufficient)
create table if not exists public.lodge_reset_event (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  actor_id uuid,
  reset_mode text not null,
  reason text,
  scope jsonb not null default '{}'::jsonb,
  deleted_counts jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.lodge_reset_event enable row level security;
revoke all on table public.lodge_reset_event from public, anon, authenticated;
grant select on table public.lodge_reset_event to anon, authenticated;
drop policy if exists lodge_reset_event_select_own_lodge on public.lodge_reset_event;
create policy lodge_reset_event_select_own_lodge on public.lodge_reset_event for select using (public.app_lodge_access(lodge_id));

create or replace function public.reset_test_data(
  p_lodge_id uuid,
  p_mode text default 'full_demo_reset',
  p_days integer default 30,
  p_confirmation text default '',
  p_reason text default '',
  p_triggered_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.app_current_user_id();
  v_cutoff timestamptz := now() - make_interval(days => greatest(coalesce(p_days, 30), 1));
  v_mode text := coalesce(nullif(p_mode, ''), 'full_demo_reset');
  v_booking_ids uuid[] := '{}'::uuid[];
  v_customer_ids uuid[] := '{}'::uuid[];
  v_invoice_numbers text[] := '{}'::text[];
  v_counts jsonb;
  v_role text;
begin
  -- session + lodge + role; session-derived actor; no PWA; server-verified test lodge; explicit phrase; never trust p_triggered_by.
  perform public.app_reject_pwa_financial_mutation();
  if not coalesce(public.app_lodge_access(p_lodge_id), false) then raise exception 'Access denied for this lodge.' using errcode = '42501'; end if;
  if not public.app_is_service_role() then
    if v_actor is null then return jsonb_build_object('success', false, 'error', 'An authenticated owner/admin session is required.'); end if;
    select public.app_normalize_app_role(u.role) into v_role from public.users u
     where u.id=v_actor and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active';
    if coalesce(v_role,'') not in ('admin','super_admin') then
      raise exception 'This session is not allowed to perform that action.' using errcode='42501'; end if;
  end if;

  if not public.test_mode_enabled_for_lodge(p_lodge_id) then
    return jsonb_build_object('success', false, 'error', 'Test mode is not enabled for this lodge');   -- server-verified; reject non-test lodges
  end if;
  if p_confirmation <> 'RESET TEST DATA' then
    return jsonb_build_object('success', false, 'error', 'Confirmation phrase did not match');
  end if;
  if v_mode not in ('recent_activity', 'tagged_test_data', 'full_demo_reset') then
    return jsonb_build_object('success', false, 'error', 'Unsupported reset mode');
  end if;

  if v_mode = 'recent_activity' then
    select coalesce(array_agg(id), '{}'::uuid[]) into v_booking_ids from public.bookings where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
    select coalesce(array_agg(id), '{}'::uuid[]) into v_customer_ids from public.customers where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
  elsif v_mode = 'tagged_test_data' then
    select coalesce(array_agg(id), '{}'::uuid[]) into v_booking_ids from public.bookings where lodge_id = p_lodge_id and (lower(coalesce(source, '')) = 'test' or lower(coalesce(notes, '')) like '%[test]%' or lower(coalesce(notes, '')) like '%test booking%');
    select coalesce(array_agg(id), '{}'::uuid[]) into v_customer_ids from public.customers where lodge_id = p_lodge_id and (lower(coalesce(email, '')) like '%+test@%' or lower(coalesce(name, '')) like '%test%');
  else
    select coalesce(array_agg(id), '{}'::uuid[]) into v_booking_ids from public.bookings where lodge_id = p_lodge_id;
    select coalesce(array_agg(id), '{}'::uuid[]) into v_customer_ids from public.customers where lodge_id = p_lodge_id;
  end if;

  select coalesce(array_agg(distinct nullif(btrim(invoice_number), '')), '{}'::text[]) into v_invoice_numbers from public.bookings where lodge_id = p_lodge_id and id = any(v_booking_ids) and nullif(btrim(invoice_number), '') is not null;

  v_counts := jsonb_build_object(
    'bookings', coalesce(array_length(v_booking_ids, 1), 0),
    'payments', (select count(*) from public.payments where lodge_id = p_lodge_id and booking_id = any(v_booking_ids)),
    'booking_charges', (select count(*) from public.booking_charges where lodge_id = p_lodge_id and booking_id = any(v_booking_ids)),
    'invoices', (select count(*) from public.invoices where lodge_id = p_lodge_id and (booking_id = any(v_booking_ids) or (array_length(v_invoice_numbers, 1) > 0 and invoice_number = any(v_invoice_numbers)))),
    'customers', coalesce(array_length(v_customer_ids, 1), 0)
  );

  delete from public.booking_charges where lodge_id = p_lodge_id and booking_id = any(v_booking_ids);
  delete from public.payments where lodge_id = p_lodge_id and booking_id = any(v_booking_ids);
  delete from public.invoice_delivery_log where lodge_id = p_lodge_id and (booking_id = any(v_booking_ids) or (array_length(v_invoice_numbers, 1) > 0 and invoice_number = any(v_invoice_numbers)));
  delete from public.invoices where lodge_id = p_lodge_id and (booking_id = any(v_booking_ids) or (array_length(v_invoice_numbers, 1) > 0 and invoice_number = any(v_invoice_numbers)));
  delete from public.refund_approval_log where lodge_id = p_lodge_id and booking_id = any(v_booking_ids);
  -- NOTE: financial_audit_log is NOT deleted. Original audit rows are preserved; a separate reset event is appended.
  delete from public.bookings where lodge_id = p_lodge_id and id = any(v_booking_ids);

  if v_mode = 'full_demo_reset' then
    delete from public.quotations where lodge_id = p_lodge_id;
    delete from public.expenses where lodge_id = p_lodge_id;
    delete from public.pos_orders where lodge_id = p_lodge_id;
    delete from public.maintenance_tickets where lodge_id = p_lodge_id;
    delete from public.conference_bookings where lodge_id = p_lodge_id;
    delete from public.pool_day_use where lodge_id = p_lodge_id;
  else
    delete from public.quotations where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
    delete from public.expenses where lodge_id = p_lodge_id and (coalesce(created_at, now()) >= v_cutoff or coalesce(date::timestamptz, now()) >= v_cutoff);
    delete from public.pos_orders where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
    delete from public.maintenance_tickets where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
    delete from public.conference_bookings where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
    delete from public.pool_day_use where lodge_id = p_lodge_id and coalesce(created_at, now()) >= v_cutoff;
  end if;

  delete from public.customers where lodge_id = p_lodge_id and id = any(v_customer_ids) and not exists (select 1 from public.bookings b where b.lodge_id = p_lodge_id and b.customer_id = public.customers.id);

  -- original separate reset audit table (kept) ...
  insert into public.test_data_reset_audit (lodge_id, triggered_by, reset_mode, reason, deleted_counts)
    values (p_lodge_id, v_actor, v_mode, nullif(p_reason, ''), v_counts);   -- session-derived, not caller p_triggered_by

  -- ... PLUS a separate reset event recording actor + scope + time + reason + original preserved evidence
  insert into public.lodge_reset_event (lodge_id, actor_id, reset_mode, reason, scope, deleted_counts)
    values (p_lodge_id, v_actor, v_mode, nullif(p_reason, ''), jsonb_build_object('mode', v_mode, 'days', p_days, 'booking_ids_count', coalesce(array_length(v_booking_ids,1),0), 'customer_ids_count', coalesce(array_length(v_customer_ids,1),0), 'original_financial_audit_preserved', true), v_counts);

  return jsonb_build_object('success', true, 'mode', v_mode, 'deleted_counts', v_counts, 'original_audit_preserved', true);
end;
$$;

revoke execute on function public.reset_test_data(uuid, text, integer, text, text, uuid) from public;
grant execute on function public.reset_test_data(uuid, text, integer, text, text, uuid) to anon, authenticated, service_role;

commit;
