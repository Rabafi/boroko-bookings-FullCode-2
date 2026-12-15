-- Revenue Integrity / Phase -1
-- Secure booking-charge void. One internal mutation; guarded compatibility
-- wrappers for BOTH verified installed signatures:
--   3-arg (uuid,uuid,text) p_id                       [POS + older callers]
--   4-arg (uuid,uuid,text,timestamptz) p_charge_id    [desktop + queued replay; preserves p_expected_booking_updated_at]
-- revoke PUBLIC; keep anon+authenticated transport; enforce session+lodge+
-- capability+PWA inside; authoritative totals via existing trigger; one audit
-- event; stable lock order; idempotent retry. Additive + forward-only.

begin;

-- ---------------------------------------------------------------------------
-- _void_booking_charge_internal : protected; NOT callable by clients.
-- No re-authorisation here. Callers MUST authorise first (desktop manager+
-- path, or the PIN-verified POS-void path). Used so authorised POS reversals
-- don't re-require a manager-role session inside.
-- ---------------------------------------------------------------------------
create or replace function public._void_booking_charge_internal(
  p_charge_id uuid,
  p_lodge_id uuid,
  p_reason text,
  p_actor uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge public.booking_charges%rowtype;
  v_booking_before public.bookings%rowtype;
  v_was_voided boolean;
begin
  if p_charge_id is null or p_lodge_id is null then
    return jsonb_build_object('success', false, 'error', 'id and lodge_id are required');
  end if;

  -- Stable lock order: booking first, then charge.
  select * into v_charge from public.booking_charges
   where id = p_charge_id and lodge_id = p_lodge_id;
  if not found then
    return jsonb_build_object('success', true, 'id', p_charge_id, 'already_voided', true);  -- soft success for replay / missing
  end if;

  select * into v_booking_before from public.bookings where id = v_charge.booking_id and lodge_id = p_lodge_id for update;

  -- Re-lock + re-read charge under lock after booking lock.
  select * into v_charge from public.booking_charges
   where id = p_charge_id and lodge_id = p_lodge_id for update;

  v_was_voided := v_charge.voided_at is not null;

  if v_was_voided then
    return jsonb_build_object('success', true, 'id', p_charge_id, 'already_voided', true);  -- exact replay; no second effect
  end if;

  update public.booking_charges
     set voided_at = now(),
         void_reason = coalesce(nullif(btrim(coalesce(p_reason, '')), ''), void_reason, 'Voided')
   where id = p_charge_id and lodge_id = p_lodge_id and voided_at is null;

  -- One authoritative audit event with before/after + actor. (existing trigger ignores UPDATE; we write it.)
  insert into public.financial_audit_log (
    lodge_id, booking_id, action, actor_id, amount_delta, before_snapshot, after_snapshot
  ) values (
    p_lodge_id, v_charge.booking_id, 'charge_deleted', p_actor,
    -coalesce(v_charge.amount, coalesce(v_charge.quantity, 1) * coalesce(v_charge.unit_price, 0)),
    to_jsonb(v_charge), to_jsonb((select c from public.booking_charges c where c.id = p_charge_id))
  );

  return jsonb_build_object('success', true, 'id', p_charge_id, 'voided', true);
end;
$$;

revoke all on function public._void_booking_charge_internal(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public._void_booking_charge_internal(uuid, uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Shared authorised front (manager/admin/super_admin/owner + session + lodge + PWA)
-- ---------------------------------------------------------------------------
create or replace function public._delete_booking_charge_authorized(
  p_charge_id uuid,
  p_lodge_id uuid,
  p_reason text,
  p_expected_booking_updated_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.app_current_user_id();
  v_charge_lodge uuid;
  v_charge_booking uuid;
  v_booking_updated timestamptz;
begin
  perform public.app_reject_pwa_financial_mutation();
  perform public.app_require_lodge_role(p_lodge_id, array['manager', 'admin', 'super_admin', 'owner']);

  if not public.app_lodge_access(p_lodge_id) then
    raise exception 'Access denied for this lodge.' using errcode = '42501';
  end if;

  if not public.app_is_service_role() and v_actor is null then
    return jsonb_build_object('success', false, 'error', 'An authenticated session is required.');
  end if;

  -- Resource ownership: charge must belong to this lodge.
  select lodge_id, booking_id into v_charge_lodge, v_charge_booking from public.booking_charges where id = p_charge_id;
  if v_charge_lodge is distinct from p_lodge_id then
    return jsonb_build_object('success', true, 'id', p_charge_id, 'already_voided', true);
  end if;

  -- Preserve optimistic concurrency where supplied.
  if p_expected_booking_updated_at is not null then
    select updated_at into v_booking_updated from public.bookings where id = v_charge_booking and lodge_id = p_lodge_id;
    if v_booking_updated is distinct from p_expected_booking_updated_at then
      return jsonb_build_object('success', false, 'error', 'stale', 'message', 'This booking was updated on another device. Refresh and reapply your change.');
    end if;
  end if;

  return public._void_booking_charge_internal(p_charge_id, p_lodge_id, p_reason, v_actor);
end;
$$;

revoke all on function public._delete_booking_charge_authorized(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public._delete_booking_charge_authorized(uuid, uuid, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Public guarded compatibility wrappers (two verified signatures, one contract)
-- ---------------------------------------------------------------------------
-- 3-arg p_id form (POS + older). Keep arity distinct from 4-arg for PostgREST.
create or replace function public.delete_booking_charge(
  p_id uuid,
  p_lodge_id uuid,
  p_reason text default 'Voided'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._delete_booking_charge_authorized(p_id, p_lodge_id, p_reason, null);
end;
$$;

-- 4-arg p_charge_id + expected-version form (desktop + queued replay). p_charge_id != p_id arity.
-- NOTE: p_expected_booking_updated_at has NO default, so a 3-arg call can never be
-- ambiguous with this 4-arg form (unambiguous PostgREST name resolution).
create or replace function public.delete_booking_charge(
  p_charge_id uuid,
  p_lodge_id uuid,
  p_reason text,
  p_expected_booking_updated_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public._delete_booking_charge_authorized(p_charge_id, p_lodge_id, p_reason, p_expected_booking_updated_at);
end;
$$;

revoke execute on function public.delete_booking_charge(uuid, uuid, text) from public;
revoke execute on function public.delete_booking_charge(uuid, uuid, text, timestamptz) from public;
grant execute on function public.delete_booking_charge(uuid, uuid, text) to anon, authenticated, service_role;
grant execute on function public.delete_booking_charge(uuid, uuid, text, timestamptz) to anon, authenticated, service_role;

commit;
