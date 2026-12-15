-- Minimal disposable fixture mirroring the real signatures/columns used by
-- Phase -1. NOT applied to any linked/production project.
\set ON_ERROR_STOP on

create schema if not exists public;

-- auth schema stub (Supabase provides this on a real instance)
create schema if not exists auth;
create or replace function auth.role() returns text language sql stable as $$ select current_setting('app.role', true); $$;

-- Supabase roles (raw PostgreSQL doesn't ship these)
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;

-- app session stubs matching real signatures (app_* from baseline)
create table if not exists public.app_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null,
  session_type text not null default 'desktop',
  user_id uuid not null,
  lodge_id uuid not null,
  role text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day',
  revoked_at timestamptz,
  metadata jsonb not null default '{}'::jsonb
);

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid,
  role text,
  status text default 'active',
  name text,
  pin_hash text,
  capability_overrides jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.app_is_service_role() returns boolean language sql stable security definer set search_path=public as $$
  select coalesce(current_setting('app.service_role', true), '') = 'service_role' or auth.role() = 'service_role';
$$;

create or replace function public.auth_role_stub() returns text language sql stable as $$ select current_setting('app.role', true); $$;

create or replace function public.app_current_user_id(p_token text default null) returns uuid language sql stable security definer set search_path=public as $$
  select coalesce((select user_id from public.app_sessions where token_hash = p_token limit 1), nullif(current_setting('app.user_id', true), '')::uuid);
$$;

create or replace function public.app_current_role(p_token text default null) returns text language sql stable security definer set search_path=public as $$
  select coalesce((select role from public.app_sessions where token_hash = p_token limit 1), current_setting('app.role', true), '');
$$;

create or replace function public.app_current_lodge_id(p_token text default null) returns uuid language sql stable security definer set search_path=public as $$
  select coalesce((select lodge_id from public.app_sessions where token_hash = p_token limit 1), nullif(current_setting('app.lodge_id', true), '')::uuid);
$$;

create or replace function public.app_current_session_row(p_token text default null) returns public.app_sessions language sql stable security definer set search_path=public as $$
  select * from public.app_sessions where token_hash = p_token limit 1;
$$;

create or replace function public.app_lodge_access(p_lodge_id uuid, p_token text default null) returns boolean language sql stable security definer set search_path=public as $$
  select public.app_is_service_role() or (p_lodge_id is not null and public.app_current_lodge_id(p_token) = p_lodge_id);
$$;

create or replace function public.app_reject_pwa_financial_mutation() returns void language plpgsql security definer set search_path=public as $$
declare v_session public.app_sessions%rowtype;
begin
  select * into v_session from public.app_sessions where token_hash = nullif(btrim(coalesce(public.app_request_headers()->>'x-boroko-session','')),'');
  if v_session.id is not null and v_session.session_type = 'pwa' then raise exception 'This action is only available in the Front Desk system.' using errcode='42501'; end if;
  if coalesce(current_setting('app.session_type', true),'') = 'pwa' then raise exception 'This action is only available in the Front Desk system.' using errcode='42501'; end if;
end; $$;

create or replace function public.app_request_headers() returns jsonb language sql stable as $$ select '{}'::jsonb; $$;

create or replace function public.app_require_lodge_role(p_lodge_id uuid, p_allowed_roles text[] default array['admin'::text]) returns void language plpgsql security definer set search_path=public as $$
declare v_role text := lower(coalesce(public.app_current_role(),''));
begin
  if public.app_is_service_role() then return; end if;
  if not public.app_lodge_access(p_lodge_id) then raise exception 'Access denied for this lodge.' using errcode='42501'; end if;
  if coalesce(array_length(p_allowed_roles,1),0)=0 then return; end if;
  if not (v_role = any(select lower(value) from unnest(p_allowed_roles) as value)) then raise exception 'This session is not allowed to perform that action.' using errcode='42501'; end if;
end; $$;

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, room_number text, status text, housekeeping_status text default 'clean', housekeeping_notes text default '', updated_at timestamptz default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, room_id uuid, status text default 'checked_in', total_amount numeric default 0, charges_total numeric default 0, amount_paid numeric default 0, payment_status text default 'unpaid', payment_method text, updated_at timestamptz default now()
);

create table if not exists public.booking_charges (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, booking_id uuid, amount numeric default 0, quantity numeric default 1, unit_price numeric default 0, voided_at timestamptz, void_reason text
);

create table if not exists public.financial_audit_log (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, booking_id uuid, action text not null, actor_id uuid, amount_delta numeric, before_snapshot jsonb, after_snapshot jsonb, created_at timestamptz default now(),
  constraint financial_audit_log_action_check check (action in ('payment_recorded','refund_recorded','charge_added','charge_deleted','booking_total_edited','booking_status_changed','customer_credit_adjusted'))
);

create table if not exists public.turnaround_tracking (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, room_id uuid, booking_id uuid, status text not null, dirty_at timestamptz, cleaning_completed_at timestamptz, ready_at timestamptz
);

-- recompute charges_total on any charge change (stands in for trg_sync_charges_total)
create or replace function public._sync_charges_total_stub() returns trigger language plpgsql as $$
declare v_b uuid;
begin
  v_b := coalesce(new.booking_id, old.booking_id);
  update public.bookings b set charges_total = coalesce((select sum(amount) from public.booking_charges c where c.booking_id=v_b and c.voided_at is null),0) where b.id=v_b;
  return coalesce(new, old);
end; $$;
drop trigger if exists trg_sync_charges_total_stub on public.booking_charges;
create trigger trg_sync_charges_total_stub after insert or update or delete on public.booking_charges for each row execute function public._sync_charges_total_stub();

-- record_booking_refund stub (real body in baseline; we only test grant containment)
create or replace function public.record_booking_refund(p_booking_id uuid, p_lodge_id uuid, p_retained_percent numeric default 0, p_method text default 'refund', p_notes text default '', p_recorded_by uuid default null, p_idempotency_key text default null) returns jsonb language plpgsql security definer set search_path=public as $$ begin return jsonb_build_object('success', true); end; $$;
grant execute on function public.record_booking_refund(uuid,uuid,numeric,text,text,uuid,text) to public, anon, authenticated;

create table if not exists public.payments (id uuid primary key default gen_random_uuid(), booking_id uuid, lodge_id uuid, amount numeric, method text, type text, paid_at timestamptz, recorded_by uuid, idempotency_key text, created_at timestamptz default now());
create or replace function public.compute_payment_status(p_paid numeric, p_total numeric, p_charges numeric) returns text language sql stable as $$ select case when p_paid >= coalesce(p_total,0)+coalesce(p_charges,0) then 'paid' when p_paid>0 then 'partial' else 'unpaid' end; $$;
create table if not exists public.test_data_reset_audit (id uuid primary key default gen_random_uuid(), lodge_id uuid, triggered_by uuid, reset_mode text, reason text, deleted_counts jsonb, created_at timestamptz default now());
create or replace function public.test_mode_enabled_for_lodge(p_lodge_id uuid) returns boolean language sql stable security definer set search_path=public as $$ select true; $$;
create table if not exists public.invoice_delivery_log (id uuid primary key default gen_random_uuid(), lodge_id uuid, booking_id uuid, invoice_number text);
create table if not exists public.refund_approval_log (id uuid primary key default gen_random_uuid(), lodge_id uuid, booking_id uuid);
create table if not exists public.invoices (id uuid primary key default gen_random_uuid(), lodge_id uuid, booking_id uuid, invoice_number text);
create table if not exists public.quotations (id uuid primary key default gen_random_uuid(), lodge_id uuid, created_at timestamptz default now());
create table if not exists public.expenses (id uuid primary key default gen_random_uuid(), lodge_id uuid, created_at timestamptz default now(), date timestamptz default now());
create table if not exists public.maintenance_tickets (id uuid primary key default gen_random_uuid(), lodge_id uuid, created_at timestamptz default now());
create table if not exists public.conference_bookings (id uuid primary key default gen_random_uuid(), lodge_id uuid, created_at timestamptz default now());
create table if not exists public.pool_day_use (id uuid primary key default gen_random_uuid(), lodge_id uuid, created_at timestamptz default now());
create table if not exists public.customers (id uuid primary key default gen_random_uuid(), lodge_id uuid, name text, email text, created_at timestamptz default now());
-- POS stubs for apply_pos_void_with_pin
create table if not exists public.pos_orders (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, outlet_id uuid, shift_id uuid, cashier_id uuid, status text not null, total numeric default 0, folio_charge_id uuid, event_booking_id uuid, updated_at timestamptz default now()
);
create table if not exists public.pos_override_log (
  id uuid primary key, lodge_id uuid not null, order_id uuid, action text, requested_by uuid, approved_by uuid, reason text, outlet_id uuid, created_at timestamptz default now()
);
create table if not exists public.pos_audit_log (
  id uuid primary key default gen_random_uuid(), lodge_id uuid, outlet_id uuid, shift_id uuid, order_id uuid, actor_id uuid, operator_id uuid, approver_id uuid, device_id text, action text, entity_type text, entity_id uuid, staff_id uuid, amount_delta numeric, before_snapshot jsonb, after_snapshot jsonb, details jsonb
);
create table if not exists public.pos_void_operation_receipts (
  override_log_id uuid primary key, lodge_id uuid not null, order_id uuid not null, outlet_id uuid, actor_id uuid not null, payload_hash text not null, result jsonb not null, created_at timestamptz not null default now()
);
create table if not exists public.pos_pin_attempts (id uuid primary key default gen_random_uuid(), lodge_id uuid, staff_id uuid, device_id text, capability text, succeeded boolean, attempted_at timestamptz default now());
create table if not exists public.event_booking_line_items (id uuid primary key default gen_random_uuid(), event_booking_id uuid, description text, voided_at timestamptz, void_reason text);

create or replace function public.app_require_pos_outlet_access(p_lodge_id uuid, p_outlet_id uuid) returns void language plpgsql security definer set search_path=public as $$ begin return; end; $$;
create or replace function public._pos_validate_pin_internal(p_lodge_id uuid, p_staff_id uuid, p_pin text, p_capability text, p_device_id text) returns boolean language plpgsql security definer set search_path=public as $$ begin return true; end; $$;
create or replace function public._pos_resolve_pin_internal(p_lodge_id uuid, p_pin text, p_capability text, p_device_id text) returns uuid language plpgsql security definer set search_path=public as $$ begin return (select id from public.users where lodge_id=p_lodge_id and role in ('supervisor','manager','admin','super_admin') order by created_at limit 1); end; $$;
create or replace function public._restore_pos_order_stock(p_order_id uuid, p_lodge_id uuid) returns jsonb language plpgsql security definer set search_path=public as $$ begin return '[]'::jsonb; end; $$;
create or replace function public.recalculate_event_totals(p_event_booking_id uuid) returns void language plpgsql security definer set search_path=public as $$ begin return; end; $$;

-- (auth schema created at top)
