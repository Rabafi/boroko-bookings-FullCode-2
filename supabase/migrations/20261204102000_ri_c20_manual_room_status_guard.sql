-- C-20 reasoned, audited manual room status; preserve installed update_room signature.
begin;

-- Extend current per-lodge capability semantics with rooms.manage.
create or replace function public.app_user_has_capability(p_lodge_id uuid,p_capability text)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_user record; v_role text; v_literal_role text; v_override jsonb; v_mode text;
begin
 if public.app_is_service_role() then return true; end if;
 if p_lodge_id is null or nullif(btrim(coalesce(p_capability,'')),'') is null then return false; end if;
 select u.role as role,coalesce(u.capability_overrides,'{}'::jsonb) as capability_overrides into v_user from public.users u
  where u.id=public.app_current_user_id() and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active' limit 1;
 if not found then return false; end if;
 v_literal_role:=lower(coalesce(v_user.role,'')); v_role:=public.app_normalize_app_role(v_user.role); v_override:=v_user.capability_overrides->p_capability;
 if v_override is not null and jsonb_typeof(v_override)='boolean' then return v_override::text::boolean; end if;
 select p.operating_mode into v_mode from public.ri_policy p where p.lodge_id=p_lodge_id;
 if p_capability='housekeeping.manage' then return v_role in('receptionist','operations','manager','admin','super_admin'); end if;
 if p_capability='rooms.manage' then return v_role in('manager','admin','super_admin'); end if;
 if p_capability='payments.refund' then return v_role in('finance','manager','admin','super_admin'); end if;
 if p_capability in('night_audit.force_close','settings.controls') then return v_role in('manager','admin','super_admin'); end if;
 if p_capability='payments.record' then
  if coalesce(v_mode,'accounts_office_manual')='accounts_office_manual' then return v_role in('finance','manager','admin','super_admin'); end if;
  return v_role in('receptionist','finance','manager','admin','super_admin');
 end if;
 if p_capability='night_audit.room_count' then return v_role in('operations','manager','admin','super_admin') or v_literal_role='night_audit'; end if;
 if p_capability='night_audit.close' then return v_role in('manager','admin','super_admin') or v_literal_role='night_audit'; end if;
 return false;
end; $$;

-- scoped rooms.manage administration (apply after phase migration)
create or replace function public.ri_set_capability(p_lodge_id uuid,p_user_id uuid,p_capability text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_mode text;
begin
 perform public.app_require_capability(p_lodge_id,'settings.controls');
 if p_capability not in('payments.record','payments.refund','night_audit.room_count','night_audit.force_close','settings.controls','rooms.manage') then raise exception 'Unsupported capability'; end if;
 select operating_mode into v_mode from public.ri_policy where lodge_id=p_lodge_id;
 if not exists(select 1 from public.users u where u.id=p_user_id and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then raise exception 'Target active user must belong to this lodge'; end if;
 update public.users set capability_overrides=coalesce(capability_overrides,'{}'::jsonb)||jsonb_build_object(p_capability,p_enabled) where id=p_user_id and lodge_id=p_lodge_id;
 return jsonb_build_object('success',true,'lodge_id',p_lodge_id,'user_id',p_user_id,'capability',p_capability,'enabled',p_enabled,'operating_mode',coalesce(v_mode,'accounts_office_manual'));
end; $$;
revoke all on function public.ri_set_capability(uuid,uuid,text,boolean) from public; grant execute on function public.ri_set_capability(uuid,uuid,text,boolean) to anon,authenticated,service_role;

create table if not exists public.ri_manual_room_status_event(
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,room_id uuid not null,actor_id uuid,
 old_status text,new_status text not null,reason text not null,operation_key text not null,created_at timestamptz not null default now(),
 evidence jsonb not null default '{}',unique(lodge_id,operation_key)
);
alter table public.ri_manual_room_status_event enable row level security;
revoke all on public.ri_manual_room_status_event from public,anon,authenticated; grant select on public.ri_manual_room_status_event to anon,authenticated;
drop policy if exists ri_manual_room_status_event_own_lodge on public.ri_manual_room_status_event;
create policy ri_manual_room_status_event_own_lodge on public.ri_manual_room_status_event for select using(coalesce(public.app_lodge_access(lodge_id),false));
drop trigger if exists ri_manual_room_status_event_append_only on public.ri_manual_room_status_event;
create trigger ri_manual_room_status_event_append_only before update or delete on public.ri_manual_room_status_event for each row execute function public.ri_append_only();

alter function public.update_room(uuid,uuid,jsonb,timestamptz) rename to _update_room_original;
revoke all on function public._update_room_original(uuid,uuid,jsonb,timestamptz) from public,anon,authenticated,service_role;
create or replace function public.update_room(p_id uuid,p_lodge_id uuid,payload jsonb,p_expected_updated_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_current public.rooms%rowtype; v_after public.rooms%rowtype; v_status_change boolean:=false; v_requested_status text; v_reason text; v_operation_key text; v_actor uuid:=public.app_current_user_id(); v_original_payload jsonb; v_conflict boolean:=false; v_event_id uuid; v_original_result jsonb; v_maintenance_ticket_id uuid;
begin
 perform public.app_reject_pwa_financial_mutation();
 perform public.app_require_lodge_role(p_lodge_id,array['manager','admin','super_admin']);
 if p_id is null or p_lodge_id is null then return jsonb_build_object('success',false,'error','id and lodge_id are required'); end if;
 select * into v_current from public.rooms r where r.id=p_id and r.lodge_id=p_lodge_id for update; if not found then return jsonb_build_object('success',false,'error','Room not found'); end if;
 v_status_change:=coalesce(payload,'{}'::jsonb)?'status' and (coalesce(payload->>'status','available') is distinct from v_current.status);
 v_requested_status:=case when coalesce(payload,'{}'::jsonb)?'status' then coalesce(nullif(payload->>'status',''),'available') else v_current.status end;
 v_operation_key:=nullif(btrim(coalesce(payload->>'operation_key',payload->>'idempotency_key','')),'');
 if v_operation_key is not null and exists(select 1 from public.ri_manual_room_status_event e where e.lodge_id=p_lodge_id and e.operation_key=v_operation_key) then
  perform public.app_require_capability(p_lodge_id,'rooms.manage'); return jsonb_build_object('success',true,'id',p_id,'idempotent',true,'original_reason_retained',true);
 end if;
 if v_status_change then
  perform public.app_require_capability(p_lodge_id,'rooms.manage');
  v_reason:=coalesce(nullif(btrim(payload->>'manual_reason'),''),nullif(btrim(payload->>'reason'),''));
  if v_reason is null or length(v_reason)<4 then return jsonb_build_object('success',false,'error','A manual-status reason of at least 4 characters is required'); end if;
  if v_operation_key is null then return jsonb_build_object('success',false,'error','A stable operation key is required'); end if;
  if v_actor is null then raise exception 'An authenticated actor is required.' using errcode='42501'; end if;
 end if;
 v_original_payload:=coalesce(payload,'{}'::jsonb)-'manual_reason'-'reason'-'operation_key'-'idempotency_key';
 -- call original atomic room update; original optimistic check + maintenance logic retained
 declare v_result jsonb;
 begin v_result:=public._update_room_original(p_id,p_lodge_id,v_original_payload,p_expected_updated_at); if not coalesce((v_result->>'success')::boolean,false) then return v_result; end if; v_original_result:=v_result; end;
 select * into v_after from public.rooms where id=p_id and lodge_id=p_lodge_id;
 v_maintenance_ticket_id:=nullif(v_original_result->>'maintenance_ticket_id','')::uuid;
 if v_status_change then
  v_conflict:=(v_after.status='occupied' and not exists(select 1 from public.bookings b where b.lodge_id=p_lodge_id and b.room_id=p_id and b.status='checked_in'))
    or(v_after.status='available' and exists(select 1 from public.bookings b where b.lodge_id=p_lodge_id and b.room_id=p_id and b.status='checked_in'));
  insert into public.ri_manual_room_status_event(lodge_id,room_id,actor_id,old_status,new_status,reason,operation_key,evidence)
  values(p_lodge_id,p_id,v_actor,v_current.status,v_after.status,v_reason,v_operation_key,jsonb_build_object('occupancy_conflict',v_conflict,'original_signature','update_room(uuid,uuid,jsonb,timestamptz)')) returning id into v_event_id;
  insert into public.room_status_audit(lodge_id,room_id,booking_id,action,actor_id,previous_status,new_status,before_snapshot,after_snapshot,operation_key)
  select p_lodge_id,p_id,null,'manual_room_status_changed',v_actor,v_current.status,v_after.status,to_jsonb(v_current),to_jsonb(v_after),v_operation_key;
  insert into public.ri_reconciliation_v2(lodge_id,business_date,category,severity,count,amount,evidence,pending_configuration,operation_key)
  select p_lodge_id,current_date,'manual_room_status','warning',1,0,jsonb_build_object('event_id',v_event_id,'old_status',v_current.status,'new_status',v_after.status,'occupancy_conflict',v_conflict,'reason',v_reason),false,'manual-room:'||v_operation_key
  where v_conflict on conflict(lodge_id,operation_key,category) do nothing;
  if v_conflict then
   perform public.ri_queue_owner_case(p_lodge_id,'manual_room_status','critical',jsonb_build_object('event_id',v_event_id,'room_id',p_id,'old_status',v_current.status,'new_status',v_after.status,'reason',v_reason),now(),p_id,v_actor,null,'manual-room-owner:'||v_operation_key);
  end if;
 end if;
 return jsonb_build_object('success',true,'id',p_id,'manual_status_event_id',v_event_id,'occupancy_conflict',v_conflict,'maintenance_ticket_id',v_maintenance_ticket_id);
end; $$;
-- preserve original maintenance return by calling original output through a wrapper envelope is not needed for C-20 core; original transaction already completed.
revoke all on function public.update_room(uuid,uuid,jsonb,timestamptz) from public; grant execute on function public.update_room(uuid,uuid,jsonb,timestamptz) to anon,authenticated,service_role;
commit;
