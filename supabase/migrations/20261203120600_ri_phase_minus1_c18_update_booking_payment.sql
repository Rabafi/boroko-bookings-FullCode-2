-- Revenue Integrity / Phase -1 / C-18 / T17
-- Reject negative generic payment adjustments on update_booking_payment UNLESS they
-- run through the approved correction contract (approve_booking_refund). Keep
-- ordinary authorised positive collection, deposit, allocation + supported offline
-- payment replay; keep PWA financial block; keep role behaviour for other lodges
-- during Phase -1. Additive + forward-only.

begin;

create or replace function public.update_booking_payment(
  p_booking_id uuid,
  p_lodge_id uuid,
  p_amount numeric,
  p_method text,
  p_type text default 'payment',
  p_idempotency_key text default null,
  p_recorded_by uuid default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_new_paid numeric;
  v_total_owed numeric;
  v_status text;
  v_actor uuid := public.app_current_user_id();
begin
  perform public.app_reject_pwa_financial_mutation();
  -- Phase -1 does NOT globally remove receptionist; accounts-office mode is a per-lodge role config; other lodges keep existing authorised collections.
  perform public.app_require_lodge_role(p_lodge_id, array['receptionist', 'finance', 'manager', 'admin', 'super_admin']);

  if v_actor is null then
    return jsonb_build_object('success', false, 'error', 'An authenticated session is required to record a payment.');
  end if;

  if nullif(btrim(coalesce(p_idempotency_key, '')), '') is null then
    return jsonb_build_object('success', false, 'error', 'Payment idempotency key is required');
  end if;

  -- C-18: reject negative generic payment adjustments regardless of p_type. Paid-balance reduction goes through approve_booking_refund.
  if p_amount is null or p_amount < 0 then
    return jsonb_build_object('success', false, 'error', 'Negative generic payment adjustments are not allowed; use the approved correction contract.', 'code', 'negative_adjustment_rejected');
  end if;

  select * into v_booking from public.bookings where id = p_booking_id and lodge_id = p_lodge_id for update;
  if not found then return jsonb_build_object('success', false, 'error', 'Booking not found'); end if;

  if p_expected_updated_at is not null and v_booking.updated_at is distinct from p_expected_updated_at then
    return jsonb_build_object('success', false, 'error', 'This booking was updated on another device. Refresh the booking and try again.', 'stale', true, 'current_updated_at', v_booking.updated_at);
  end if;

  if exists (select 1 from public.payments where idempotency_key = p_idempotency_key) then
    return jsonb_build_object('success', true, 'amount_paid', coalesce(v_booking.amount_paid, 0), 'payment_status', coalesce(v_booking.payment_status, 'unpaid'), 'idempotent', true);
  end if;

  v_new_paid := round((coalesce(v_booking.amount_paid, 0) + p_amount)::numeric, 2);
  v_total_owed := round((coalesce(v_booking.total_amount, 0) + coalesce(v_booking.charges_total, 0))::numeric, 2);

  if v_new_paid < 0 then
    return jsonb_build_object('success', false, 'error', format('Adjustment of %s would reduce amount paid below zero (current: %s). Use the refund flow to reduce a guest''s paid balance.', round(p_amount::numeric, 2), round(coalesce(v_booking.amount_paid, 0)::numeric, 2)));
  end if;

  if p_amount > 0 and v_total_owed > 0 and v_new_paid > v_total_owed then
    return jsonb_build_object('success', false, 'error', format('Payment of %s would overpay this booking. Total owed: %s, already paid: %s. Adjust the booking total first if a larger payment is intended.', round(p_amount::numeric, 2), v_total_owed, round(coalesce(v_booking.amount_paid, 0)::numeric, 2)));
  end if;

  v_status := public.compute_payment_status(v_new_paid, v_booking.total_amount, v_booking.charges_total);

  update public.bookings set amount_paid = v_new_paid, payment_status = v_status, payment_method = coalesce(p_method, payment_method), updated_at = now() where id = p_booking_id and lodge_id = p_lodge_id;

  begin
    insert into public.payments (booking_id, lodge_id, amount, method, type, paid_at, recorded_by, idempotency_key)
      values (p_booking_id, p_lodge_id, p_amount, p_method, p_type, now(), v_actor, p_idempotency_key);   -- session-derived actor; p_recorded_by ignored
  exception when unique_violation then
    select amount_paid, payment_status into v_new_paid, v_status from public.bookings where id = p_booking_id and lodge_id = p_lodge_id;
    return jsonb_build_object('success', true, 'amount_paid', coalesce(v_new_paid, 0), 'payment_status', coalesce(v_status, 'unpaid'), 'idempotent', true);
  end;

  return jsonb_build_object('success', true, 'amount_paid', v_new_paid, 'payment_status', v_status);
end;
$$;

commit;
