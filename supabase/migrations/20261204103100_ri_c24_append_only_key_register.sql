-- C-24 hardening: preserve manual register signature + original evidence.
-- Forward-only, disposable draft. Historical rows and operation keys are not rewritten.
begin;

-- New retries require a nonblank key. Keep legacy null/blank history readable.
create unique index if not exists lodge_key_register_events_operation_key_uidx
 on public.lodge_key_register_events(lodge_id,operation_key)
 where operation_key is not null and btrim(operation_key)<>'';

alter table public.lodge_key_register_events
 add column if not exists original_payload jsonb;

-- No client can mutate/delete history; append-only server trigger.
create or replace function public.ri_c24_append_only() returns trigger language plpgsql as $$ begin raise exception 'lodge_key_register_events is append-only'; end; $$;
drop trigger if exists lodge_key_register_events_append_only on public.lodge_key_register_events;
create trigger lodge_key_register_events_append_only before update or delete on public.lodge_key_register_events
 for each row execute function public.ri_c24_append_only();
drop trigger if exists lodge_key_register_events_no_truncate on public.lodge_key_register_events;
create trigger lodge_key_register_events_no_truncate before truncate on public.lodge_key_register_events
 for each statement execute function public.ri_c24_append_only();

create or replace function public.record_lodge_key_event(p_lodge_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
 v_actor uuid:=public.app_current_user_id();
 v_payload jsonb;
 v_type text;
 v_key text;
 v_op text;
 v_existing public.lodge_key_register_events%rowtype;
 v_room uuid;
 v_stay uuid;
 v_operation_at timestamptz;
 v_counterparty text;
 v_purpose text;
 v_reason text;
 v_source_reference text;
 v_event_id uuid;
begin
 perform public.app_reject_pwa_financial_mutation();
 perform public.app_require_lodge_role(p_lodge_id,array['owner','admin','manager','super_admin','operations','receptionist','night_audit']);
 if p_lodge_id is null then return jsonb_build_object('success',false,'error','Lodge required'); end if;
 if not coalesce(public.app_lodge_access(p_lodge_id),false) then raise exception 'Access denied for this lodge.' using errcode='42501'; end if;
 if v_actor is null then raise exception 'An authenticated active lodge actor is required.' using errcode='42501'; end if;
 if not exists(select 1 from public.users u where u.id=v_actor and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then
  raise exception 'An authenticated active lodge actor is required.' using errcode='42501';
 end if;

 v_payload:=coalesce(p_payload,'{}'::jsonb);
 if jsonb_typeof(v_payload)<>'object' then return jsonb_build_object('success',false,'error','Payload must be a JSON object'); end if;
 v_type:=v_payload->>'event_type';
 if v_type not in('issue','return','replacement','staff_issue','service','emergency','report') then return jsonb_build_object('success',false,'error','Invalid event_type'); end if;

 v_op:=nullif(btrim(coalesce(v_payload->>'operation_key','')),'');
 v_key:=nullif(btrim(coalesce(v_payload->>'key_label','')),'');
 if v_op is null then raise exception 'A nonblank stable operation key is required' using errcode='22023'; end if;

 v_room:=nullif(v_payload->>'room_id','')::uuid;
 v_stay:=nullif(v_payload->>'stay_id','')::uuid;
 v_operation_at:=nullif(v_payload->>'client_operation_at','')::timestamptz;
 v_counterparty:=nullif(v_payload->>'counterparty','');
 v_purpose:=nullif(v_payload->>'purpose','');
 v_reason:=nullif(v_payload->>'reason','');
 v_source_reference:=nullif(v_payload->>'source_reference','');

 if v_type='emergency' and nullif(btrim(coalesce(v_reason,'')),'') is null then
  return jsonb_build_object('success',false,'error','Emergency handoff requires a reason');
 end if;

 -- Exact original-key replay returns the original event; changed payload is rejected.
 select * into v_existing from public.lodge_key_register_events e
 where e.lodge_id=p_lodge_id and e.operation_key=v_op;
 if found then
  if v_existing.original_payload is not null then
   if v_existing.original_payload is distinct from v_payload
    or v_existing.actor_id is distinct from v_actor then raise exception 'Operation key conflicting payload'; end if;
  else
   -- Legacy migration-120800 rows have no serialized payload. Check every known field.
   if v_existing.event_type<>v_type or v_existing.key_label is distinct from v_key
    or v_existing.room_id is distinct from v_room or v_existing.stay_id is distinct from v_stay
    or v_existing.counterparty is distinct from v_counterparty or v_existing.purpose is distinct from v_purpose
    or v_existing.reason is distinct from v_reason or v_existing.source_reference is distinct from v_source_reference
    or v_existing.client_operation_at is distinct from v_operation_at or v_existing.actor_id is distinct from v_actor
   then raise exception 'Operation key conflicting payload'; end if;
  end if;
  return jsonb_build_object('success',true,'already_recorded',true,'event_id',v_existing.id,'original_payload_retained',true);
 end if;

 if v_room is not null and not exists(select 1 from public.rooms r where r.id=v_room and r.lodge_id=p_lodge_id) then
  return jsonb_build_object('success',false,'error','Room not in lodge');
 end if;
 if v_stay is not null and not exists(
  select 1 from public.bookings b
  where b.id=v_stay and b.lodge_id=p_lodge_id
   and (v_room is null or b.room_id is null or b.room_id=v_room)
 ) then return jsonb_build_object('success',false,'error','Stay not in lodge or room'); end if;

 -- Routine guest handoff requires a booking-linked, currently eligible stay.
 -- Separate staff_issue/service/emergency/report paths do not pretend to be guest handoff.
 if v_type in('issue','replacement') then
  if v_stay is null then raise exception 'An eligible stay is required for routine guest key handoff' using errcode='22023'; end if;
  if not exists(
   select 1 from public.bookings b
   where b.id=v_stay and b.lodge_id=p_lodge_id
    and coalesce(b.status,'checked_in') in('pending','confirmed','checked_in')
    and (v_room is null or b.room_id is null or b.room_id=v_room)
  ) then raise exception 'Stay is not eligible for routine guest key handoff' using errcode='22023'; end if;
 end if;
 if v_type='return' and v_stay is null then raise exception 'Booking-linked return requires a stay' using errcode='22023'; end if;

 insert into public.lodge_key_register_events(
  lodge_id,room_id,stay_id,event_type,key_label,actor_id,counterparty,purpose,reason,source_reference,client_operation_at,operation_key,original_payload
 ) values(
  p_lodge_id,v_room,v_stay,v_type,v_key,v_actor,v_counterparty,v_purpose,v_reason,v_source_reference,v_operation_at,v_op,v_payload
 ) on conflict(lodge_id,operation_key)
   where operation_key is not null and btrim(operation_key)<>''
   do nothing returning id into v_event_id;

 if v_event_id is null then
  -- A concurrent identical retry won the insert; verify it before reporting replay.
  select * into v_existing from public.lodge_key_register_events e where e.lodge_id=p_lodge_id and e.operation_key=v_op;
  if not found then raise exception 'Operation key replay could not be verified'; end if;
  if v_existing.original_payload is distinct from v_payload or v_existing.actor_id is distinct from v_actor then raise exception 'Operation key conflicting payload'; end if;
  return jsonb_build_object('success',true,'already_recorded',true,'event_id',v_existing.id,'original_payload_retained',true);
 end if;

 if v_type='emergency' and to_regprocedure('public.ri_queue_owner_case(uuid,text,text,jsonb,timestamptz,uuid,uuid,uuid,text)') is not null then
  perform public.ri_queue_owner_case(
   p_lodge_id,'c24_emergency','critical',v_payload,coalesce(v_operation_at,now()),v_room,v_actor,v_stay,'c24-emergency:'||v_op
  );
 end if;

 return jsonb_build_object('success',true,'already_recorded',false,'event_id',v_event_id,'operation_key',v_op,'actor_id',v_actor);
end; $$;
revoke all on function public.record_lodge_key_event(uuid,jsonb) from public;
grant execute on function public.record_lodge_key_event(uuid,jsonb) to anon,authenticated,service_role;

commit;
