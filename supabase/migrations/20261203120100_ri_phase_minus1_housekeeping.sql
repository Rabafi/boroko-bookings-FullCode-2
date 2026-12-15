-- Revenue Integrity / Phase -1
-- Harden housekeeping + turnaround writes. Close inside the RPC, not the caller.
-- Keep the current wire contracts. Add session + lodge + capability + PWA policy,
-- input validation, atomic actor/transition, and append-only audit.
-- Phase -1 preserves receptionist access on update_room_housekeeping; Phase 1
-- moves reception to a report-only action. Additive + forward-only.

begin;

-- ---------------------------------------------------------------------------
-- update_room_housekeeping(uuid,uuid,text,text) : KEEP current wire contract
-- ---------------------------------------------------------------------------
create or replace function public.update_room_housekeeping(
  p_id uuid,
  p_lodge_id uuid,
  p_status text,
  p_notes text default ''::text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := public.app_current_user_id();
  v_status text := lower(btrim(coalesce(p_status, 'clean')));
  v_notes text := left(coalesce(p_notes, ''), 2000);
  v_before public.rooms%rowtype;
  v_updated uuid;
begin
  -- PWA session-type policy inside the function.
  perform public.app_reject_pwa_financial_mutation();

  -- Active session + lodge + capability. (Phase -1 keeps shipped housekeeping.manage incl. receptionist.)
  perform public.app_require_capability(p_lodge_id, 'housekeeping.manage');

  if p_id is null or p_lodge_id is null then
    return jsonb_build_object('success', false, 'error', 'id and lodge_id are required');
  end if;

  if not public.app_lodge_access(p_lodge_id) then
    raise exception 'Access denied for this lodge.' using errcode = '42501';
  end if;

  -- Validate status. Keep currently-used values; reject anything else.
  if v_status not in ('clean', 'dirty', 'in_progress', 'inspected') then
    return jsonb_build_object('success', false, 'error', 'Invalid housekeeping status');
  end if;

  -- Resource ownership + lock order: room.
  select * into v_before
  from public.rooms
  where id = p_id and lodge_id = p_lodge_id
  for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Room not found');
  end if;

  update public.rooms
     set housekeeping_status = v_status,
         housekeeping_notes = v_notes,
         updated_at = now()
   where id = p_id and lodge_id = p_lodge_id
  returning id into v_updated;

  if v_updated is null then
    return jsonb_build_object('success', false, 'error', 'Room not found');
  end if;

  -- Audit ACTUAL transitions only (not no-op retries). Atomic with the change.
  if v_before.housekeeping_status is distinct from v_status
     or v_before.housekeeping_notes is distinct from v_notes then
    insert into public.room_status_audit (
      lodge_id, room_id, action, actor_id,
      previous_housekeeping_status, new_housekeeping_status, reason,
      before_snapshot, after_snapshot
    ) values (
      p_lodge_id, p_id, 'housekeeping_status_changed', v_actor,
      v_before.housekeeping_status, v_status, nullif(v_notes, ''),
      to_jsonb(v_before), to_jsonb((select r from public.rooms r where r.id = p_id))
    );
  end if;

  return jsonb_build_object('success', true, 'id', v_updated);
end;
$$;

revoke execute on function public.update_room_housekeeping(uuid, uuid, text, text) from public;
grant execute on function public.update_room_housekeeping(uuid, uuid, text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- start_turnaround(uuid,uuid) : KEEP current wire contract + safe repeat
-- ---------------------------------------------------------------------------
create or replace function public.start_turnaround(p_booking_id uuid, p_lodge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_room_id uuid;
  v_actor uuid := public.app_current_user_id();
  v_existing uuid;
  v_before text;
begin
  perform public.app_reject_pwa_financial_mutation();
  -- Existing start role boundary (unchanged); applied inside.
  perform public.app_require_lodge_role(p_lodge_id, array['manager', 'admin', 'super_admin', 'operations', 'receptionist']);

  if not public.app_lodge_access(p_lodge_id) then
    raise exception 'Access denied for this lodge.' using errcode = '42501';
  end if;

  -- Validate booking state + room lodge.
  select room_id into v_room_id from public.bookings where id = p_booking_id and lodge_id = p_lodge_id;
  if v_room_id is null then
    return jsonb_build_object('success', false, 'error', 'Booking not found');
  end if;

  -- Safe repeat: an already-open dirty turnaround returns the existing id, no duplicate, no double-write.
  select id into v_existing
  from public.turnaround_tracking
  where lodge_id = p_lodge_id and room_id = v_room_id and booking_id = p_booking_id and status = 'dirty'
  order by dirty_at desc nulls last
  limit 1;
  if v_existing is not null then
    return jsonb_build_object('success', true, 'id', v_existing, 'already_started', true);
  end if;

  select housekeeping_status into v_before from public.rooms where id = v_room_id and lodge_id = p_lodge_id for update;

  v_id := gen_random_uuid();
  insert into public.turnaround_tracking (id, lodge_id, room_id, booking_id, status, dirty_at)
    values (v_id, p_lodge_id, v_room_id, p_booking_id, 'dirty', now());
  update public.rooms set housekeeping_status = 'dirty', updated_at = now() where id = v_room_id and lodge_id = p_lodge_id;

  insert into public.room_status_audit (
    lodge_id, room_id, booking_id, action, actor_id, previous_housekeeping_status, new_housekeeping_status
  ) values (p_lodge_id, v_room_id, p_booking_id, 'turnaround_started', v_actor, v_before, 'dirty');

  return jsonb_build_object('success', true, 'id', v_id);
end;
$$;

revoke execute on function public.start_turnaround(uuid, uuid) from public;
grant execute on function public.start_turnaround(uuid, uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- complete_turnaround(uuid,uuid) : KEEP current wire contract + safe repeat
-- ---------------------------------------------------------------------------
create or replace function public.complete_turnaround(p_turnaround_id uuid, p_lodge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room_id uuid;
  v_actor uuid := public.app_current_user_id();
  v_before text;
  v_status text;
begin
  perform public.app_reject_pwa_financial_mutation();
  -- Existing completion role boundary (unchanged); reception cannot clear.
  perform public.app_require_lodge_role(p_lodge_id, array['manager', 'admin', 'super_admin', 'operations']);

  if not public.app_lodge_access(p_lodge_id) then
    raise exception 'Access denied for this lodge.' using errcode = '42501';
  end if;

  select room_id, status into v_room_id, v_status
  from public.turnaround_tracking
  where id = p_turnaround_id and lodge_id = p_lodge_id
  for update;
  if v_room_id is null then
    return jsonb_build_object('success', false, 'error', 'Turnaround not found');
  end if;

  -- Safe repeat: already completed returns success without re-emitting audit.
  if v_status = 'clean' then
    return jsonb_build_object('success', true, 'already_completed', true);
  end if;

  select housekeeping_status into v_before from public.rooms where id = v_room_id and lodge_id = p_lodge_id for update;

  update public.turnaround_tracking
     set status = 'clean', cleaning_completed_at = now(), ready_at = now()
   where id = p_turnaround_id and lodge_id = p_lodge_id;
  update public.rooms set housekeeping_status = 'clean', updated_at = now() where id = v_room_id and lodge_id = p_lodge_id;

  insert into public.room_status_audit (
    lodge_id, room_id, action, actor_id, previous_housekeeping_status, new_housekeeping_status
  ) values (p_lodge_id, v_room_id, 'turnaround_completed', v_actor, v_before, 'clean');

  return jsonb_build_object('success', true);
end;
$$;

revoke execute on function public.complete_turnaround(uuid, uuid) from public;
grant execute on function public.complete_turnaround(uuid, uuid) to anon, authenticated, service_role;

commit;
