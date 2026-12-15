-- C-24 manual key issue/return register (no lock hardware). Phase 2 independent.
begin;
create table if not exists public.lodge_key_register_events (
  id uuid primary key default gen_random_uuid(), lodge_id uuid not null, room_id uuid, stay_id uuid,
  event_type text not null check (event_type in ('issue','return','replacement','staff_issue','service','emergency','report')),
  key_label text, actor_id uuid, counterparty text, purpose text, reason text, source_reference text,
  client_operation_at timestamptz, server_recorded_at timestamptz not null default now(), operation_key text, created_at timestamptz not null default now()
);
alter table public.lodge_key_register_events enable row level security;
revoke all on table public.lodge_key_register_events from public, anon, authenticated; grant select on table public.lodge_key_register_events to anon, authenticated;
drop policy if exists lodge_key_register_select_own_lodge on public.lodge_key_register_events;
create policy lodge_key_register_select_own_lodge on public.lodge_key_register_events for select using (public.app_lodge_access(lodge_id));

create or replace function public.record_lodge_key_event(p_lodge_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid := public.app_current_user_id(); v_type text := p_payload->>'event_type'; v_key text; v_op text;
begin
  perform public.app_reject_pwa_financial_mutation();
  perform public.app_require_lodge_role(p_lodge_id, array['owner','admin','manager','super_admin','operations','receptionist','night_audit']);
  if not public.app_lodge_access(p_lodge_id) then raise exception 'Access denied for this lodge.' using errcode='42501'; end if;
  if v_type not in ('issue','return','replacement','staff_issue','service','emergency','report') then return jsonb_build_object('success',false,'error','Invalid event_type'); end if;
  v_op := nullif(btrim(coalesce(p_payload->>'operation_key','')),''); v_key := nullif(btrim(coalesce(p_payload->>'key_label','')),'');
  if v_op is not null and exists(select 1 from public.lodge_key_register_events where lodge_id=p_lodge_id and operation_key=v_op) then return jsonb_build_object('success',true,'already_recorded',true); end if;
  insert into public.lodge_key_register_events (lodge_id,room_id,stay_id,event_type,key_label,actor_id,counterparty,purpose,reason,source_reference,client_operation_at,operation_key)
    values (p_lodge_id, nullif(p_payload->>'room_id','')::uuid, nullif(p_payload->>'stay_id','')::uuid, v_type, v_key, v_actor, nullif(p_payload->>'counterparty',''), nullif(p_payload->>'purpose',''), nullif(p_payload->>'reason',''), nullif(p_payload->>'source_reference',''), nullif(p_payload->>'client_operation_at','')::timestamptz, v_op);
  return jsonb_build_object('success',true);
end; $$;
revoke execute on function public.record_lodge_key_event(uuid,jsonb) from public; grant execute on function public.record_lodge_key_event(uuid,jsonb) to anon, authenticated, service_role;
commit;
