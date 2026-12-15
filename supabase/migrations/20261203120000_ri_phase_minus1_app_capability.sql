-- Revenue Integrity / Phase -1
-- Server-side capability primitive. Complements app_require_lodge_role (role check)
-- with a SEPARATE capability check that mirrors the shipped desktop policy:
-- src/shared/accessControl.js ROLE_CAPABILITIES + per-user capability_overrides +
-- normalizeAppRole. Phase -1 only needs 'housekeeping.manage'; it does NOT depend
-- on the later Phase-1 role split.
-- Additive + forward-only. Pinned search_path. No client execution.

begin;

create or replace function public.app_normalize_app_role(p_role text)
returns text
language sql
immutable
as $$
  select case
    when lower(btrim(coalesce(p_role, ''))) in ('superadmin', 'super_admin') then 'super_admin'
    when lower(btrim(coalesce(p_role, ''))) in ('administrator', 'admin') then 'admin'
    when lower(btrim(coalesce(p_role, ''))) = 'owner' then 'admin'      -- owner maps to admin app-side (kept literal server-side elsewhere)
    when lower(btrim(coalesce(p_role, ''))) in ('frontdesk', 'front_desk', 'receptionist') then 'receptionist'
    when lower(btrim(coalesce(p_role, ''))) in ('night_audit', 'night-audit') then 'receptionist'  -- shipped normalizeAppRole; literal role preserved for server role checks
    when lower(btrim(coalesce(p_role, ''))) in ('ops', 'operations') then 'operations'
    when lower(btrim(coalesce(p_role, ''))) in ('accounts', 'accounting', 'finance') then 'finance'
    when lower(btrim(coalesce(p_role, ''))) in ('pos_cashier', 'barcashier', 'kitchencashier', 'cashier') then 'cashier'
    when lower(btrim(coalesce(p_role, ''))) in ('pos_supervisor', 'supervisor') then 'supervisor'
    when lower(btrim(coalesce(p_role, ''))) = 'manager' then 'manager'
    else 'receptionist'
  end;
$$;

create or replace function public.app_user_has_capability(
  p_lodge_id uuid,
  p_capability text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user record;
  v_role text;
  v_override jsonb;
begin
  if public.app_is_service_role() then
    return true;
  end if;

  if p_lodge_id is null or nullif(btrim(coalesce(p_capability, '')), '') is null then
    return false;
  end if;

  select u.role, coalesce(u.capability_overrides, '{}'::jsonb) as capability_overrides
    into v_user
  from public.users u
  where u.id = public.app_current_user_id()
    and u.lodge_id = p_lodge_id
    and coalesce(u.status, 'active') = 'active'
  limit 1;

  if not found then
    return false;
  end if;

  v_role := public.app_normalize_app_role(v_user.role);

  -- Mirror shipped defaults for the capabilities Phase -1 needs.
  v_override := v_user.capability_overrides -> p_capability;
  if v_override is not null and jsonb_typeof(v_override) = 'boolean' then
    return (v_override::text)::boolean;   -- explicit per-user grant/deny wins
  end if;

  if p_capability = 'housekeeping.manage' then
    -- src/shared/accessControl.js: receptionist + operations + manager/admin/super_admin (owner->admin; night_audit->receptionist)
    return v_role in ('receptionist', 'operations', 'manager', 'admin', 'super_admin');
  end if;

  if p_capability = 'payments.refund' then
    return v_role in ('finance', 'manager', 'admin', 'super_admin');  -- shipped sensitive capability; NOT granted to receptionist
  end if;

  if p_capability in ('night_audit.force_close', 'settings.controls') then
    return v_role in ('manager', 'admin', 'super_admin');
  end if;

  return false;  -- deny by default
end;
$$;

create or replace function public.app_require_capability(
  p_lodge_id uuid,
  p_capability text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.app_is_service_role() then
    return;
  end if;

  if not coalesce(public.app_lodge_access(p_lodge_id), false) then
    raise exception 'Access denied for this lodge.' using errcode = '42501';
  end if;

  if not public.app_user_has_capability(p_lodge_id, p_capability) then
    raise exception 'Capability % is required.', p_capability using errcode = '42501';
  end if;
end;
$$;

-- Append-only evidence for room occupancy / housekeeping transitions.
-- Dedicated table (NOT financial_audit_log, whose action CHECK constraint
-- does not admit housekeeping actions). Clients cannot write; RLS select-own-lodge.
create table if not exists public.room_status_audit (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  room_id uuid,
  booking_id uuid,
  action text not null,                                  -- 'housekeeping_status_changed' | 'turnaround_started' | 'turnaround_completed' | 'room_status_changed'
  actor_id uuid,
  changed_at timestamptz not null default now(),
  previous_status text,
  new_status text,
  previous_housekeeping_status text,
  new_housekeeping_status text,
  reason text,
  before_snapshot jsonb,
  after_snapshot jsonb,
  operation_key text
);

create index if not exists room_status_audit_lodge_changed_idx on public.room_status_audit (lodge_id, changed_at desc);
create index if not exists room_status_audit_room_idx on public.room_status_audit (room_id);

alter table public.room_status_audit enable row level security;
revoke all on table public.room_status_audit from public, anon, authenticated;
grant select on table public.room_status_audit to anon, authenticated;  -- RLS restricts; no write policy
drop policy if exists room_status_audit_select_own_lodge on public.room_status_audit;
create policy room_status_audit_select_own_lodge on public.room_status_audit
  for select using (public.app_lodge_access(lodge_id));

-- Internal-only writers (SECURITY DEFINER callers); revoke from clients.
revoke all on function public.app_normalize_app_role(text) from public, anon, authenticated;
revoke all on function public.app_user_has_capability(uuid, text) from public, anon, authenticated;
revoke all on function public.app_require_capability(uuid, text) from public, anon, authenticated;
grant execute on function public.app_require_capability(uuid, text) to service_role;  -- security-definer callees use it; not exposed to clients

commit;
