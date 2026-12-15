-- Revenue Integrity / Phase -1 / C-18
-- Move the raw refund mutation behind an internal, non-client-executable boundary.
-- Approval still flows through approve_booking_refund (secured separately); this
-- migration stops direct client calls to record_booking_refund. Existing
-- authorised callers run inside SECURITY DEFINER functions (approve_booking_refund,
-- internal POS paths) and continue to work. Additive + forward-only.

begin;

revoke execute on function public.record_booking_refund(uuid, uuid, numeric, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.record_booking_refund(uuid, uuid, numeric, text, text, uuid, text) to service_role;

commit;
