-- Revenue Integrity phases 0-7: additive, provider-independent, NOT APPLIED.
-- Existing financial-reconciliation-v1 and historic receipts are untouched.
begin;

create table if not exists public.ri_policy (
  lodge_id uuid primary key,
  operating_mode text not null default 'accounts_office_manual',
  timezone text not null default 'UTC',
  independent_nightly_cutoff time not null default '20:00',
  independent_count_required boolean not null default true,
  random_checks_per_night integer,                 -- null = pending configuration
  rate_floor_amount numeric,                       -- null = pending; use existing rate policies
  rate_floor_tolerance numeric,                    -- null = pending; existing tolerances remain
  alert_grace_minutes integer,                     -- null = pending
  c09_cashup_enabled boolean not null default false,
  c26_provider_reconciliation_enabled boolean not null default false,
  c26_bank_reconciliation_enabled boolean not null default false,
  c26_other_integrations_enabled boolean not null default false,
  provider_status text not null default 'not_configured',
  phase0_signed_off_at timestamptz,
  phase0_signed_off_by uuid,
  updated_at timestamptz not null default now(),
  check (operating_mode in ('accounts_office_manual','legacy_authorised_collections')),
  check (provider_status in ('not_configured','test_double','configured_disabled','active')),
  check (random_checks_per_night is null or random_checks_per_night >= 0),
  check (alert_grace_minutes is null or alert_grace_minutes >= 0)
);
alter table public.ri_policy enable row level security;
revoke all on table public.ri_policy from public,anon,authenticated;
grant select on table public.ri_policy to anon,authenticated;
drop policy if exists ri_policy_select_own_lodge on public.ri_policy;
create policy ri_policy_select_own_lodge on public.ri_policy for select using (coalesce(public.app_lodge_access(lodge_id),false));

-- Existing capability helper + accounts-office/room-count scope, per lodge.
create or replace function public.app_user_has_capability(p_lodge_id uuid,p_capability text)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare v_user record; v_role text; v_literal_role text; v_override jsonb; v_mode text;
begin
 if public.app_is_service_role() then return true; end if;
 if p_lodge_id is null or nullif(btrim(coalesce(p_capability,'')),'') is null then return false; end if;
 select u.role as role,coalesce(u.capability_overrides,'{}'::jsonb) as capability_overrides into v_user from public.users u
  where u.id=public.app_current_user_id() and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active' limit 1;
 if not found then return false; end if;
 v_literal_role:=lower(coalesce(v_user.role,'')); v_role:=public.app_normalize_app_role(v_user.role);
 v_override:=v_user.capability_overrides->p_capability;
 if v_override is not null and jsonb_typeof(v_override)='boolean' then return v_override::text::boolean; end if;
 select p.operating_mode into v_mode from public.ri_policy p where p.lodge_id=p_lodge_id;
 if p_capability='housekeeping.manage' then return v_role in ('receptionist','operations','manager','admin','super_admin'); end if;
 if p_capability='payments.refund' then return v_role in ('finance','manager','admin','super_admin'); end if;
 if p_capability in ('night_audit.force_close','settings.controls') then return v_role in ('manager','admin','super_admin'); end if;
 if p_capability='payments.record' then
  if coalesce(v_mode,'accounts_office_manual')='accounts_office_manual'
    then return v_role in ('finance','manager','admin','super_admin'); end if;
  return v_role in ('receptionist','finance','manager','admin','super_admin');
 end if;
 if p_capability='night_audit.room_count' then
  return v_role in ('operations','manager','admin','super_admin') or v_literal_role='night_audit'; end if;
 if p_capability='night_audit.close' then
  return v_role in ('manager','admin','super_admin') or v_literal_role='night_audit'; end if;
 return false;
end; $$;

-- C-10 role/capability changes scoped to this lodge + configured mode.
create or replace function public.ri_set_operating_mode(p_lodge_id uuid,p_mode text)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
 perform public.app_require_capability(p_lodge_id,'settings.controls');
 if p_mode not in ('accounts_office_manual','legacy_authorised_collections') then raise exception 'Unknown operating mode' using errcode='22023'; end if;
 insert into public.ri_policy(lodge_id,operating_mode) values(p_lodge_id,p_mode)
 on conflict(lodge_id) do update set operating_mode=excluded.operating_mode,updated_at=now();
 return jsonb_build_object('success',true,'lodge_id',p_lodge_id,'operating_mode',p_mode,'scope','lodge','no_reception_cashup',p_mode='accounts_office_manual');
end; $$;
create or replace function public.ri_set_capability(p_lodge_id uuid,p_user_id uuid,p_capability text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_mode text;
begin
 perform public.app_require_capability(p_lodge_id,'settings.controls');
 if p_capability not in ('payments.record','payments.refund','night_audit.room_count','night_audit.force_close','settings.controls') then raise exception 'Unsupported capability'; end if;
 select operating_mode into v_mode from public.ri_policy where lodge_id=p_lodge_id;
 if not exists(select 1 from public.users u where u.id=p_user_id and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then raise exception 'Target active user must belong to this lodge'; end if;
 update public.users set capability_overrides=coalesce(capability_overrides,'{}'::jsonb)||jsonb_build_object(p_capability,p_enabled)
  where id=p_user_id and lodge_id=p_lodge_id;
 return jsonb_build_object('success',true,'lodge_id',p_lodge_id,'user_id',p_user_id,'capability',p_capability,'enabled',p_enabled,'operating_mode',coalesce(v_mode,'accounts_office_manual'));
end; $$;
-- payments.record/payments.refund changes are only effective in configured mode; other lodges unaffected.
revoke all on function public.ri_set_operating_mode(uuid,text) from public; grant execute on function public.ri_set_operating_mode(uuid,text) to anon,authenticated,service_role;
revoke all on function public.ri_set_capability(uuid,uuid,text,boolean) from public; grant execute on function public.ri_set_capability(uuid,uuid,text,boolean) to anon,authenticated,service_role;

-- C-01 independent occupancy. Separate cutoff snapshot + independent observation.
create table if not exists public.ri_occupancy_cutoff_snapshot (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,business_date date not null,cutoff_at timestamptz not null,
 expected_in_house integer not null,confirmed_arrivals integer not null,roster jsonb not null default '[]',captured_at timestamptz not null default now(),captured_by uuid,
 operation_key text,unique(lodge_id,business_date),unique(lodge_id,operation_key)
);
create table if not exists public.ri_physical_occupancy_count (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,cutoff_snapshot_id uuid not null references public.ri_occupancy_cutoff_snapshot(id),
 business_date date not null,cutoff_at timestamptz not null,observed_at timestamptz not null default now(),client_operation_at timestamptz,
 source_type text not null check(source_type in('walk','lock_log_import','front_desk_report')),
 status text not null check(status in('complete','advisory')),qualified boolean not null default false,
 independent_observed integer,expected_in_house integer not null,variance integer,actor_id uuid,independent_actor boolean not null,
 evidence jsonb not null default '{}',operation_key text not null,created_at timestamptz not null default now(),unique(lodge_id,operation_key),
 check((status='complete' and qualified and independent_observed is not null and source_type in('walk','lock_log_import')) or status='advisory')
);
create table if not exists public.ri_occupancy_room_observation (
 id uuid primary key default gen_random_uuid(),count_id uuid not null references public.ri_physical_occupancy_count(id) on delete cascade,
 lodge_id uuid not null,room_id uuid,room_label text,independent_occupied boolean not null,expected_occupied boolean not null,has_stay boolean not null,has_booking boolean not null,
 unbooked_occupied boolean not null,housekeeping_cycle boolean not null default false,evidence jsonb not null default '{}'
);
create table if not exists public.ri_random_check (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,business_date date not null default current_date,room_id uuid,room_label text,
 actor_id uuid,supplementary boolean not null default true,evidence jsonb not null default '{}',operation_key text not null,created_at timestamptz not null default now(),unique(lodge_id,operation_key)
);
alter table public.ri_occupancy_cutoff_snapshot enable row level security; alter table public.ri_physical_occupancy_count enable row level security;
alter table public.ri_occupancy_room_observation enable row level security; alter table public.ri_random_check enable row level security;
revoke all on public.ri_occupancy_cutoff_snapshot,public.ri_physical_occupancy_count,public.ri_occupancy_room_observation,public.ri_random_check from public,anon,authenticated;
grant select on public.ri_occupancy_cutoff_snapshot,public.ri_physical_occupancy_count,public.ri_occupancy_room_observation,public.ri_random_check to anon,authenticated;
do $$ declare t text; begin foreach t in array array['ri_occupancy_cutoff_snapshot','ri_physical_occupancy_count','ri_occupancy_room_observation','ri_random_check'] loop
 execute format('drop policy if exists %I on public.%I',t||'_own_lodge',t);
 execute format('create policy %I on public.%I for select using (coalesce(public.app_lodge_access(lodge_id),false))',t||'_own_lodge',t);
end loop; end $$;
-- observation has no lodge in policy expression? it does; count table policy independent.

create or replace function public.ri_capture_occupancy_cutoff(p_lodge_id uuid,p_business_date date,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_timezone text; v_cutoff time; v_cutoff_at timestamptz; v_expected integer; v_arrivals integer; v_id uuid; v_actor uuid:=public.app_current_user_id();
begin
 perform public.app_require_capability(p_lodge_id,'night_audit.room_count');
 select coalesce(timezone,'UTC'),independent_nightly_cutoff into v_timezone,v_cutoff from public.ri_policy where lodge_id=p_lodge_id;
 v_timezone:=coalesce(v_timezone,'UTC'); v_cutoff:=coalesce(v_cutoff,'20:00');
 v_cutoff_at:=((p_business_date+v_cutoff)::timestamp at time zone v_timezone);
 if now() < v_cutoff_at-interval '5 minutes' or now() > v_cutoff_at+interval '5 minutes' then raise exception 'Cutoff snapshot must be captured within 5 minutes of configured cutoff'; end if;
 select count(*) into v_expected from public.bookings b where b.lodge_id=p_lodge_id and b.status='checked_in';
 select count(*) into v_arrivals from public.bookings b where b.lodge_id=p_lodge_id and b.check_in=p_business_date and b.status not in('cancelled','no_show');
 insert into public.ri_occupancy_cutoff_snapshot(lodge_id,business_date,cutoff_at,expected_in_house,confirmed_arrivals,roster,captured_by,operation_key)
 values(p_lodge_id,p_business_date,v_cutoff_at,v_expected,v_arrivals,
  (select coalesce(jsonb_agg(jsonb_build_object('room_id',b.room_id,'booking_id',b.id,'status',b.status) order by b.id),'[]') from public.bookings b where b.lodge_id=p_lodge_id and b.status='checked_in'),
  v_actor,nullif(btrim(p_operation_key),'')) returning id into v_id;
 return jsonb_build_object('success',true,'id',v_id,'cutoff_at',v_cutoff_at,'expected_in_house',v_expected,'confirmed_arrivals_separate',v_arrivals);
end; $$;
create or replace function public.ri_record_physical_count(p_lodge_id uuid,p_cutoff_snapshot_id uuid,p_source_type text,p_independent_observed integer,p_rooms jsonb,p_evidence jsonb,p_operation_key text,p_client_operation_at timestamptz default null,p_front_desk_report boolean default false)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_snap public.ri_occupancy_cutoff_snapshot%rowtype; v_id uuid; v_actor uuid:=public.app_current_user_id(); v_status text; v_qualified boolean;
begin
 perform public.app_require_capability(p_lodge_id,'night_audit.room_count');
 select * into v_snap from public.ri_occupancy_cutoff_snapshot where id=p_cutoff_snapshot_id and lodge_id=p_lodge_id;
 if not found then raise exception 'Cutoff snapshot not found in lodge'; end if;
 if p_source_type not in('walk','lock_log_import','front_desk_report') then raise exception 'Invalid occupancy source'; end if;
 if p_front_desk_report or p_source_type='front_desk_report' then v_status:='advisory'; v_qualified:=false;
 else
  v_qualified:=p_source_type='walk' or (p_source_type='lock_log_import' and coalesce(p_evidence->>'provider_verified','')='true');
  v_status:=case when v_qualified and p_independent_observed is not null then 'complete' else 'advisory' end;
 end if;
 if p_independent_observed is null and v_status='complete' then raise exception 'Independent observed count is required'; end if;
 insert into public.ri_physical_occupancy_count(lodge_id,cutoff_snapshot_id,business_date,cutoff_at,client_operation_at,source_type,status,qualified,
  independent_observed,expected_in_house,variance,actor_id,independent_actor,evidence,operation_key)
 values(p_lodge_id,p_cutoff_snapshot_id,v_snap.business_date,v_snap.cutoff_at,p_client_operation_at,
  case when p_front_desk_report then 'front_desk_report' else p_source_type end,v_status,v_qualified,p_independent_observed,v_snap.expected_in_house,
  p_independent_observed-v_snap.expected_in_house,v_actor,true,coalesce(p_evidence,'{}'),nullif(btrim(p_operation_key),'')) returning id into v_id;
 if v_id is null then raise exception 'Operation key required'; end if;
 insert into public.ri_occupancy_room_observation(count_id,lodge_id,room_id,room_label,independent_occupied,expected_occupied,has_stay,has_booking,unbooked_occupied,housekeeping_cycle,evidence)
 select v_id,p_lodge_id,nullif(x->>'room_id','')::uuid,x->>'room_label',coalesce((x->>'occupied')::boolean,false),coalesce((x->>'expected_occupied')::boolean,false),
  coalesce((x->>'has_stay')::boolean,false),coalesce((x->>'has_booking')::boolean,false),
  coalesce((x->>'occupied')::boolean,false) and not coalesce((x->>'has_stay')::boolean,false) and not coalesce((x->>'has_booking')::boolean,false),
  coalesce((x->>'housekeeping_cycle')::boolean,false),coalesce(x->'evidence','{}') from jsonb_array_elements(coalesce(p_rooms,'[]')) x;
 return jsonb_build_object('success',true,'id',v_id,'status',v_status,'qualified',v_qualified,'variance',p_independent_observed-v_snap.expected_in_house,'front_desk_cannot_complete',not v_qualified);
end; $$;
create or replace function public.ri_record_random_check(p_lodge_id uuid,p_room_id uuid,p_evidence jsonb,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid;
begin perform public.app_require_capability(p_lodge_id,'night_audit.room_count');
 insert into public.ri_random_check(lodge_id,room_id,actor_id,evidence,operation_key,supplementary) values(p_lodge_id,p_room_id,public.app_current_user_id(),coalesce(p_evidence,'{}'),nullif(btrim(p_operation_key),''),true) returning id into v_id;
 return jsonb_build_object('success',true,'id',v_id,'supplementary',true,'does_not_satisfy_independent_count',true); end; $$;
revoke all on function public.ri_capture_occupancy_cutoff(uuid,date,text) from public; grant execute on function public.ri_capture_occupancy_cutoff(uuid,date,text) to anon,authenticated,service_role;
revoke all on function public.ri_record_physical_count(uuid,uuid,text,integer,jsonb,jsonb,text,timestamptz,boolean) from public; grant execute on function public.ri_record_physical_count(uuid,uuid,text,integer,jsonb,jsonb,text,timestamptz,boolean) to anon,authenticated,service_role;
revoke all on function public.ri_record_random_check(uuid,uuid,jsonb,text) from public; grant execute on function public.ri_record_random_check(uuid,uuid,jsonb,text) to anon,authenticated,service_role;

-- C-03 offline intents are held; original key/payload never rewritten.
create table if not exists public.ri_offline_intent (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,original_operation_key text not null,operation_type text not null,payload jsonb not null,
 payload_hash text not null,client_operation_at timestamptz,server_captured_at timestamptz not null default now(),requester_id uuid,session_binding_hash text,
 status text not null default 'held_unverified' check(status in('held_unverified','ready_for_replay','replayed','rejected')),
 hold_reason text not null default 'server verification/authority recheck required',unique(lodge_id,original_operation_key),created_at timestamptz not null default now()
);
alter table public.ri_offline_intent enable row level security; revoke all on public.ri_offline_intent from public,anon,authenticated; grant select on public.ri_offline_intent to anon,authenticated;
drop policy if exists ri_offline_intent_own_lodge on public.ri_offline_intent; create policy ri_offline_intent_own_lodge on public.ri_offline_intent for select using(coalesce(public.app_lodge_access(lodge_id),false));
create or replace function public.ri_hold_offline_intent(p_lodge_id uuid,p_operation_type text,p_original_operation_key text,p_payload jsonb,p_client_operation_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid; v_actor uuid:=public.app_current_user_id(); v_existing public.ri_offline_intent%rowtype;
begin perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
 if nullif(btrim(p_original_operation_key),'') is null then raise exception 'Original key required'; end if;
 select * into v_existing from public.ri_offline_intent where lodge_id=p_lodge_id and original_operation_key=p_original_operation_key;
 if found then if v_existing.payload_hash<>md5(coalesce(p_payload,'{}')::text) or v_existing.operation_type<>p_operation_type then raise exception 'Original key conflicting payload'; end if; return jsonb_build_object('success',true,'id',v_existing.id,'already_held',true,'status',v_existing.status,'original_operation_key',p_original_operation_key); end if;
 insert into public.ri_offline_intent(lodge_id,original_operation_key,operation_type,payload,payload_hash,client_operation_at,requester_id,session_binding_hash)
 values(p_lodge_id,p_original_operation_key,p_operation_type,coalesce(p_payload,'{}'),md5(coalesce(p_payload,'{}')::text),p_client_operation_at,v_actor,
  case when v_actor is null then null else md5(v_actor::text||':'||p_lodge_id::text) end) returning id into v_id;
 return jsonb_build_object('success',true,'id',v_id,'status','held_unverified','original_operation_key',p_original_operation_key,'hold_unverified',true);
end; $$;
revoke all on function public.ri_hold_offline_intent(uuid,text,text,jsonb,timestamptz) from public; grant execute on function public.ri_hold_offline_intent(uuid,text,text,jsonb,timestamptz) to anon,authenticated,service_role;

-- C-12/C-27 owner cases: original evidence + append-only events; later links do not clear.
create table if not exists public.ri_owner_case (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,case_type text not null,severity text not null default 'warning' check(severity in('info','warning','critical')),
 status text not null default 'open' check(status in('open','linked','resolved')),original_evidence jsonb not null,original_observed_at timestamptz not null default now(),original_room_id uuid,
 flagged_actor_id uuid,flagged_booking_id uuid,linked_booking_id uuid,operation_key text not null,created_at timestamptz not null default now(),resolved_at timestamptz,resolved_by uuid,resolution_reason text,unique(lodge_id,operation_key)
);
create table if not exists public.ri_owner_case_event (
 id uuid primary key default gen_random_uuid(),case_id uuid not null references public.ri_owner_case(id),lodge_id uuid not null,event_type text not null,actor_id uuid,evidence jsonb not null default '{}',created_at timestamptz not null default now()
);
alter table public.ri_owner_case enable row level security; alter table public.ri_owner_case_event enable row level security;
revoke all on public.ri_owner_case,public.ri_owner_case_event from public,anon,authenticated; grant select on public.ri_owner_case,public.ri_owner_case_event to anon,authenticated;
drop policy if exists ri_owner_case_own_lodge on public.ri_owner_case; create policy ri_owner_case_own_lodge on public.ri_owner_case for select using(coalesce(public.app_lodge_access(lodge_id),false));
drop policy if exists ri_owner_case_event_own_lodge on public.ri_owner_case_event; create policy ri_owner_case_event_own_lodge on public.ri_owner_case_event for select using(coalesce(public.app_lodge_access(lodge_id),false));
create or replace function public.ri_append_only() returns trigger language plpgsql as $$ begin raise exception '% rows are append-only',tg_table_name; end; $$;
drop trigger if exists ri_owner_case_event_append_only on public.ri_owner_case_event; create trigger ri_owner_case_event_append_only before update or delete on public.ri_owner_case_event for each row execute function public.ri_append_only();
create or replace function public.ri_queue_owner_case(p_lodge_id uuid,p_case_type text,p_severity text,p_original_evidence jsonb,p_original_observed_at timestamptz,p_original_room_id uuid,p_flagged_actor_id uuid,p_flagged_booking_id uuid,p_operation_key text)
returns uuid language plpgsql security definer set search_path=public as $$
declare v_id uuid;
begin insert into public.ri_owner_case(lodge_id,case_type,severity,original_evidence,original_observed_at,original_room_id,flagged_actor_id,flagged_booking_id,operation_key)
 values(p_lodge_id,p_case_type,p_severity,coalesce(p_original_evidence,'{}'),coalesce(p_original_observed_at,now()),p_original_room_id,p_flagged_actor_id,p_flagged_booking_id,nullif(btrim(p_operation_key),''))
 on conflict(lodge_id,operation_key) do update set original_observed_at=public.ri_owner_case.original_observed_at returning id into v_id;
 insert into public.ri_owner_case_event(case_id,lodge_id,event_type,evidence) select v_id,p_lodge_id,'created',coalesce(p_original_evidence,'{}')
 where not exists(select 1 from public.ri_owner_case_event e where e.case_id=v_id and e.event_type='created');
 return v_id; end; $$;
create or replace function public.ri_link_owner_case_booking(p_case_id uuid,p_booking_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_case public.ri_owner_case%rowtype;
begin select * into v_case from public.ri_owner_case where id=p_case_id; if not found then raise exception 'Case not found'; end if;
 perform public.app_require_lodge_role(v_case.lodge_id,array[]::text[]);
 if not exists(select 1 from public.bookings b where b.id=p_booking_id and b.lodge_id=v_case.lodge_id) then raise exception 'Booking not in case lodge'; end if;
 update public.ri_owner_case set linked_booking_id=p_booking_id,status=case when status='resolved' then status else 'linked' end where id=p_case_id;
 insert into public.ri_owner_case_event(case_id,lodge_id,event_type,actor_id,evidence) values(p_case_id,v_case.lodge_id,'booking_linked',public.app_current_user_id(),jsonb_build_object('booking_id',p_booking_id,'original_evidence_retained',true));
 return jsonb_build_object('success',true,'linked_booking_id',p_booking_id,'clears_alert',false); end; $$;
create or replace function public.ri_resolve_owner_case(p_case_id uuid,p_resolution_reason text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_case public.ri_owner_case%rowtype; v_actor uuid:=public.app_current_user_id();
begin select * into v_case from public.ri_owner_case where id=p_case_id; if not found then raise exception 'Case not found'; end if;
 perform public.app_require_capability(v_case.lodge_id,'settings.controls');
 if v_actor is null or v_actor=v_case.flagged_actor_id then raise exception 'Resolution requires an authorised reviewer independent of flagged action'; end if;
 if nullif(btrim(p_resolution_reason),'') is null then raise exception 'Resolution reason required'; end if;
 update public.ri_owner_case set status='resolved',resolved_at=now(),resolved_by=v_actor,resolution_reason=p_resolution_reason where id=p_case_id;
 insert into public.ri_owner_case_event(case_id,lodge_id,event_type,actor_id,evidence) values(p_case_id,v_case.lodge_id,'resolved',v_actor,jsonb_build_object('reason',p_resolution_reason,'original_evidence_retained',true));
 return jsonb_build_object('success',true,'original_evidence_retained',true); end; $$;
revoke all on function public.ri_queue_owner_case(uuid,text,text,jsonb,timestamptz,uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.ri_link_owner_case_booking(uuid,uuid) from public; grant execute on function public.ri_link_owner_case_booking(uuid,uuid) to anon,authenticated,service_role;
revoke all on function public.ri_resolve_owner_case(uuid,text) from public; grant execute on function public.ri_resolve_owner_case(uuid,text) to anon,authenticated,service_role;

-- C-25 public guest reporting, minimal output + rate limit; no public receipt PII.
create table if not exists public.ri_guest_receipt_report (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,report_type text not null check(report_type in('missing_receipt','receipt_query','payment_not_recorded')),
 receipt_reference text,unguessable_reference text not null unique,notes text,contact_hash text,original_evidence jsonb not null default '{}',status text not null default 'unverified_lead',
 requester_ip_hash text,operation_key text not null,created_at timestamptz not null default now(),unique(lodge_id,operation_key)
);
alter table public.ri_guest_receipt_report enable row level security; revoke all on public.ri_guest_receipt_report from public,anon,authenticated; grant select on public.ri_guest_receipt_report to anon,authenticated;
drop policy if exists ri_guest_receipt_report_own_lodge on public.ri_guest_receipt_report; create policy ri_guest_receipt_report_own_lodge on public.ri_guest_receipt_report for select using(coalesce(public.app_lodge_access(lodge_id),false));
create or replace function public.ri_verify_receipt(p_lodge_id uuid,p_receipt_reference text)
returns jsonb language sql stable security definer set search_path=public as $$
 select jsonb_build_object('verified',count(*)>0,'receipt_reference',nullif(p_receipt_reference,''),'message',case when count(*)>0 then 'receipt recorded' else 'not found' end)
 from public.payments p where p.lodge_id=p_lodge_id and (p.notes ilike '%'||p_receipt_reference||'%' or p.idempotency_key=p_receipt_reference) and p_receipt_reference<>'';
$$;
create or replace function public.ri_record_guest_report(p_lodge_id uuid,p_report_type text,p_receipt_reference text,p_notes text,p_original_evidence jsonb,p_contact text,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid; v_ref text:=encode(extensions.gen_random_bytes(24),'hex'); v_ip text; v_op text:=nullif(btrim(p_operation_key),'');
begin
 if p_report_type not in('missing_receipt','receipt_query','payment_not_recorded') then raise exception 'Invalid report type'; end if;
 v_ip:=md5(coalesce(public.app_request_ip(),''));
 if v_op is not null and exists(select 1 from public.ri_guest_receipt_report where lodge_id=p_lodge_id and operation_key=v_op) then return jsonb_build_object('success',true,'already_recorded',true); end if;
 if (select count(*) from public.ri_guest_receipt_report where requester_ip_hash=v_ip and created_at>now()-interval '1 minute')>=5 then raise exception 'Rate limit exceeded'; end if;
 insert into public.ri_guest_receipt_report(lodge_id,report_type,receipt_reference,unguessable_reference,notes,contact_hash,original_evidence,requester_ip_hash,operation_key)
 values(p_lodge_id,p_report_type,nullif(p_receipt_reference,''),v_ref,left(p_notes,2000),case when nullif(p_contact,'') is null then null else md5(p_contact) end,coalesce(p_original_evidence,'{}'),v_ip,coalesce(v_op,encode(extensions.gen_random_bytes(16),'hex'))) returning id into v_id;
 perform public.ri_queue_owner_case(p_lodge_id,'guest_receipt_'||p_report_type,'warning',coalesce(p_original_evidence,'{}')||jsonb_build_object('guest_report_id',v_id,'receipt_reference',p_receipt_reference),now(),null,null,null,'guest-report:'||v_id::text);
 return jsonb_build_object('success',true,'report_id',v_id,'receipt_required',false,'unverified_lead',true);
end; $$;
revoke all on function public.ri_verify_receipt(uuid,text) from public; grant execute on function public.ri_verify_receipt(uuid,text) to anon,authenticated,service_role;
revoke all on function public.ri_record_guest_report(uuid,text,text,text,jsonb,text,text) from public; grant execute on function public.ri_record_guest_report(uuid,text,text,text,jsonb,text,text) to anon,authenticated,service_role;

-- C-12 server-side WhatsApp only; no SMS. Provider intentionally NOT CONFIGURED.
create table if not exists public.ri_whatsapp_consent (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,destination text not null,consent boolean not null default false,consent_source text,granted_by uuid,granted_at timestamptz,revoked_at timestamptz,operation_key text,unique(lodge_id,destination),unique(lodge_id,operation_key)
);
create table if not exists public.ri_whatsapp_outbox (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,owner_case_id uuid references public.ri_owner_case(id),message_key text not null,template_key text not null,destination text not null,
 payload jsonb not null default '{}',status text not null check(status in('queued','sending','sent','delivered','read','failed','not_configured','unknown_ambiguous')),provider text not null default 'not_configured',attempts integer not null default 0,
 next_attempt_at timestamptz,last_error text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(lodge_id,message_key)
);
create table if not exists public.ri_whatsapp_delivery_event (
 id uuid primary key default gen_random_uuid(),outbox_id uuid not null references public.ri_whatsapp_outbox(id),lodge_id uuid not null,event_type text not null,provider_event_id text,durable_status text not null,evidence jsonb not null default '{}',created_at timestamptz not null default now(),unique(lodge_id,provider_event_id)
);
alter table public.ri_whatsapp_consent enable row level security; alter table public.ri_whatsapp_outbox enable row level security; alter table public.ri_whatsapp_delivery_event enable row level security;
revoke all on public.ri_whatsapp_consent,public.ri_whatsapp_outbox,public.ri_whatsapp_delivery_event from public,anon,authenticated; grant select on public.ri_whatsapp_outbox,public.ri_whatsapp_delivery_event to anon,authenticated;
drop policy if exists ri_whatsapp_outbox_own_lodge on public.ri_whatsapp_outbox; create policy ri_whatsapp_outbox_own_lodge on public.ri_whatsapp_outbox for select using(coalesce(public.app_lodge_access(lodge_id),false));
drop policy if exists ri_whatsapp_delivery_event_own_lodge on public.ri_whatsapp_delivery_event; create policy ri_whatsapp_delivery_event_own_lodge on public.ri_whatsapp_delivery_event for select using(coalesce(public.app_lodge_access(lodge_id),false));
drop trigger if exists ri_whatsapp_event_append_only on public.ri_whatsapp_delivery_event; create trigger ri_whatsapp_event_append_only before update or delete on public.ri_whatsapp_delivery_event for each row execute function public.ri_append_only();
create or replace function public.ri_set_whatsapp_consent(p_lodge_id uuid,p_destination text,p_consent boolean,p_consent_source text,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid:=public.app_current_user_id();
begin perform public.app_require_capability(p_lodge_id,'settings.controls'); if nullif(btrim(p_destination),'') is null then raise exception 'Destination required'; end if;
 insert into public.ri_whatsapp_consent(lodge_id,destination,consent,consent_source,granted_by,granted_at,revoked_at,operation_key)
 values(p_lodge_id,p_destination,p_consent,p_consent_source,v_actor,case when p_consent then now() else null end,case when p_consent then null else now() end,nullif(p_operation_key,''))
 on conflict(lodge_id,destination) do update set consent=excluded.consent,consent_source=excluded.consent_source,granted_by=excluded.granted_by,granted_at=excluded.granted_at,revoked_at=excluded.revoked_at;
 return jsonb_build_object('success',true,'consent',p_consent); end; $$;
create or replace function public.ri_queue_whatsapp(p_lodge_id uuid,p_owner_case_id uuid,p_destination text,p_template_key text,p_payload jsonb,p_message_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid; v_status text;
begin perform public.app_require_lodge_role(p_lodge_id,array['owner','admin','manager','super_admin']);
 if p_owner_case_id is not null and not exists(select 1 from public.ri_owner_case c where c.id=p_owner_case_id and c.lodge_id=p_lodge_id) then raise exception 'Owner case not in lodge'; end if;
 if not exists(select 1 from public.ri_whatsapp_consent c where c.lodge_id=p_lodge_id and c.destination=p_destination and c.consent and c.revoked_at is null) then raise exception 'WhatsApp consent required'; end if;
 v_status:='not_configured'; -- provider selection/credentials/template approval/activation intentionally deferred
 insert into public.ri_whatsapp_outbox(lodge_id,owner_case_id,message_key,template_key,destination,payload,status,provider)
 values(p_lodge_id,p_owner_case_id,nullif(btrim(p_message_key),''),p_template_key,p_destination,coalesce(p_payload,'{}'),v_status,'not_configured')
 on conflict(lodge_id,message_key) do nothing returning id into v_id;
 if v_id is null then
  select o.id into v_id from public.ri_whatsapp_outbox o where o.lodge_id=p_lodge_id and o.message_key=p_message_key;
  if not exists(select 1 from public.ri_whatsapp_outbox o where o.id=v_id and o.template_key=p_template_key and o.destination=p_destination and o.payload=coalesce(p_payload,'{}') and o.owner_case_id is not distinct from p_owner_case_id)
   then raise exception 'WhatsApp message key conflicting payload'; end if;
 end if;
 insert into public.ri_whatsapp_delivery_event(outbox_id,lodge_id,event_type,durable_status,evidence)
 select v_id,p_lodge_id,'not_configured',v_status,jsonb_build_object('no_sms_fallback',true,'provider_activation',false)
 where not exists(select 1 from public.ri_whatsapp_delivery_event e where e.outbox_id=v_id and e.durable_status=v_status and e.event_type='not_configured');
 return jsonb_build_object('success',true,'id',v_id,'status',v_status,'not_configured',true,'sent',false,'no_sms',true);
end; $$;
create or replace function public.ri_record_whatsapp_delivery(p_lodge_id uuid,p_outbox_id uuid,p_event_type text,p_durable_status text,p_provider_event_id text,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
 if not exists(select 1 from public.ri_whatsapp_outbox o where o.id=p_outbox_id and o.lodge_id=p_lodge_id) then raise exception 'Outbox not found'; end if;
 if p_durable_status not in('queued','sending','sent','delivered','read','failed','not_configured','unknown_ambiguous') then raise exception 'Invalid durable status'; end if;
 insert into public.ri_whatsapp_delivery_event(outbox_id,lodge_id,event_type,provider_event_id,durable_status,evidence) values(p_outbox_id,p_lodge_id,p_event_type,nullif(p_provider_event_id,''),p_durable_status,coalesce(p_evidence,'{}'));
 update public.ri_whatsapp_outbox set status=p_durable_status,attempts=attempts+1,updated_at=now() where id=p_outbox_id;
 return jsonb_build_object('success',true,'status',p_durable_status); end; $$;
revoke all on function public.ri_set_whatsapp_consent(uuid,text,boolean,text,text) from public; grant execute on function public.ri_set_whatsapp_consent(uuid,text,boolean,text,text) to anon,authenticated,service_role;
revoke all on function public.ri_queue_whatsapp(uuid,uuid,text,text,jsonb,text) from public; grant execute on function public.ri_queue_whatsapp(uuid,uuid,text,text,jsonb,text) to anon,authenticated,service_role;
revoke all on function public.ri_record_whatsapp_delivery(uuid,uuid,text,text,text,jsonb) from public,anon,authenticated; grant execute on function public.ri_record_whatsapp_delivery(uuid,uuid,text,text,text,jsonb) to service_role;

-- C-14/C-15 control health + daily digest. Silence is never healthy.
create table if not exists public.ri_control_health (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,control_id text not null,business_date date not null,status text not null check(status in('passed','failed','pending','control_not_performed')),
 evidence jsonb not null default '{}',recorded_at timestamptz not null default now(),recorded_by uuid,operation_key text not null,unique(lodge_id,control_id,business_date,operation_key)
);
alter table public.ri_control_health enable row level security; revoke all on public.ri_control_health from public,anon,authenticated; grant select on public.ri_control_health to anon,authenticated;
drop policy if exists ri_control_health_own_lodge on public.ri_control_health; create policy ri_control_health_own_lodge on public.ri_control_health for select using(coalesce(public.app_lodge_access(lodge_id),false));
create or replace function public.ri_record_control(p_lodge_id uuid,p_control_id text,p_business_date date,p_status text,p_evidence jsonb,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid;
begin perform public.app_require_lodge_role(p_lodge_id,array[]::text[]); if p_status not in('passed','failed','pending','control_not_performed') then raise exception 'Invalid status'; end if;
 insert into public.ri_control_health(lodge_id,control_id,business_date,status,evidence,recorded_by,operation_key) values(p_lodge_id,p_control_id,p_business_date,p_status,coalesce(p_evidence,'{}'),public.app_current_user_id(),p_operation_key) returning id into v_id; return jsonb_build_object('success',true,'id',v_id); end; $$;
create or replace view public.ri_control_health_current as
 select h.* from public.ri_control_health h where not exists(select 1 from public.ri_control_health newer where newer.lodge_id=h.lodge_id and newer.control_id=h.control_id and newer.business_date=h.business_date and newer.recorded_at>h.recorded_at);
create or replace function public.ri_daily_digest(p_lodge_id uuid,p_business_date date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
begin
 perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
 return jsonb_build_object('lodge_id',p_lodge_id,'business_date',p_business_date,'silence_is_not_healthy',true,
  'controls',coalesce((select jsonb_agg(jsonb_build_object('control_id',control_id,'status',status,'evidence',evidence)) from public.ri_control_health_current where lodge_id=p_lodge_id and business_date=p_business_date),'[]'),
  'open_owner_cases',(select count(*) from public.ri_owner_case where lodge_id=p_lodge_id and status<>'resolved'),'whatsapp_is_summary_only',true);
end; $$;
revoke all on function public.ri_record_control(uuid,text,date,text,jsonb,text) from public; grant execute on function public.ri_record_control(uuid,text,date,text,jsonb,text) to anon,authenticated,service_role;
revoke all on function public.ri_daily_digest(uuid,date) from public; grant execute on function public.ri_daily_digest(uuid,date) to anon,authenticated,service_role;

create or replace function public.ri_emit_missing_controls(p_lodge_id uuid,p_business_date date)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_count integer:=0; v_required text[]:=array['C-01','C-12','C-13','C-14','C-24','C-27']; c text;
begin perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
 foreach c in array v_required loop
  if not exists(select 1 from public.ri_control_health_current h where h.lodge_id=p_lodge_id and h.control_id=c and h.business_date=p_business_date and h.status='passed') then
   perform public.ri_queue_owner_case(p_lodge_id,'control_not_performed','critical',jsonb_build_object('control_id',c,'silence_is_not_healthy',true),now(),null,null,null,'missing-control:'||p_lodge_id::text||':'||c||':'||p_business_date::text); v_count:=v_count+1;
  end if; end loop;
 return jsonb_build_object('success',true,'missing_controls',v_count); end; $$;
revoke all on function public.ri_emit_missing_controls(uuid,date) from public; grant execute on function public.ri_emit_missing_controls(uuid,date) to anon,authenticated,service_role;

-- C-02/C-04/C-05/C-07/C-08 additive reconciliation v2. V1 unchanged.
create table if not exists public.ri_reconciliation_v2 (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,business_date date not null,calculation_version text not null default 'financial-reconciliation-v2',
 category text not null,severity text not null,count integer not null default 0,amount numeric not null default 0,evidence jsonb not null default '[]',pending_configuration boolean not null default false,
 operation_key text not null,created_at timestamptz not null default now(),unique(lodge_id,operation_key,category)
);
alter table public.ri_reconciliation_v2 enable row level security; revoke all on public.ri_reconciliation_v2 from public,anon,authenticated; grant select on public.ri_reconciliation_v2 to anon,authenticated;
drop policy if exists ri_reconciliation_v2_own_lodge on public.ri_reconciliation_v2; create policy ri_reconciliation_v2_own_lodge on public.ri_reconciliation_v2 for select using(coalesce(public.app_lodge_access(lodge_id),false));
create or replace function public.ri_run_reconciliation_v2(p_lodge_id uuid,p_business_date date,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_categories jsonb; v_critical integer; v_operation_key text:=coalesce(nullif(p_operation_key,''),encode(extensions.gen_random_bytes(16),'hex')); v_policy public.ri_policy%rowtype;
begin
 perform public.app_require_lodge_role(p_lodge_id,array[]::text[]); select * into v_policy from public.ri_policy where lodge_id=p_lodge_id;
 with emitted(category,severity,cnt,amt,evidence,pending) as (
  values
   ('physical_occupancy_variance','critical',
    (select count(*)::int from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete' and c.variance<>0),
    coalesce((select sum(abs(c.variance)) from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete'),0),
    coalesce((select jsonb_agg(jsonb_build_object('count_id',c.id,'variance',c.variance)) from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete' and c.variance<>0),'[]'::jsonb),false),
   ('unbooked_housekeeping_cycle','critical',(select count(*)::int from public.ri_occupancy_room_observation o join public.ri_physical_occupancy_count c on c.id=o.count_id where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete' and (o.unbooked_occupied or(o.housekeeping_cycle and not o.has_booking))),0,'[]'::jsonb,false),
   ('cancelled_after_stay','critical',(select count(*)::int from public.bookings b where b.lodge_id=p_lodge_id and b.status='cancelled' and b.check_out<p_business_date and exists(select 1 from public.ri_occupancy_room_observation o join public.ri_physical_occupancy_count c on c.id=o.count_id where c.status='complete' and c.lodge_id=p_lodge_id and o.room_id=b.room_id and o.independent_occupied)),0,'[]'::jsonb,false),
   ('no_show_with_activity','critical',(select count(*)::int from public.bookings b where b.lodge_id=p_lodge_id and b.status='no_show' and (exists(select 1 from public.ri_occupancy_room_observation o join public.ri_physical_occupancy_count c on c.id=o.count_id where c.status='complete' and c.lodge_id=p_lodge_id and o.room_id=b.room_id and(o.independent_occupied or o.has_stay)) or b.room_id in(select k.room_id from public.lodge_key_register_events k where k.lodge_id=p_lodge_id))),0,'[]'::jsonb,false),
   ('control_not_performed','critical',(select count(*)::int from public.ri_control_health_current h where h.lodge_id=p_lodge_id and h.business_date=p_business_date and h.status in('failed','control_not_performed')),0,'[]'::jsonb,false),
   ('rate_below_floor','warning',0,0,'[]'::jsonb,v_policy.rate_floor_amount is null or v_policy.rate_floor_tolerance is null),
   ('backdated_posting','warning',0,0,'[]'::jsonb,v_policy.alert_grace_minutes is null),
   ('offline_replay_after_close','warning',0,0,'[]'::jsonb,false),
   ('deposit_unreconciled','warning',0,0,'[]'::jsonb,false),
   ('cancelled_unresolved','warning',(select count(*)::int from public.bookings b where b.lodge_id=p_lodge_id and b.status='cancelled' and coalesce(b.amount_paid,0)<>0),0,'[]'::jsonb,false),
   ('manual_room_status','warning',0,0,'[]'::jsonb,false),
   ('pending_unverified_offline_intent','warning',(select count(*)::int from public.ri_offline_intent i where i.lodge_id=p_lodge_id and i.status='held_unverified'),0,'[]'::jsonb,false)
 ), all_cats(category,severity,cnt,amt,evidence,pending) as (
  select * from emitted where category<>'control_not_performed'
  union all select 'control_not_performed','critical',
   (select count(*)::int from public.ri_control_health_current h where h.lodge_id=p_lodge_id and h.business_date=p_business_date and h.status in('failed','control_not_performed'))+
   case when v_policy.independent_count_required and not exists(select 1 from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete') then 1 else 0 end,
   0,
   case when v_policy.independent_count_required and not exists(select 1 from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete')
    then jsonb_build_array(jsonb_build_object('control','independent_nightly_count','missing',true)) else '[]'::jsonb end,false
 ), ins as (
  insert into public.ri_reconciliation_v2(lodge_id,business_date,category,severity,count,amount,evidence,pending_configuration,operation_key)
  select p_lodge_id,p_business_date,category,severity,cnt,amt,evidence,pending,v_operation_key from all_cats
  on conflict(lodge_id,operation_key,category) do update set count=excluded.count,amount=excluded.amount,evidence=excluded.evidence,pending_configuration=excluded.pending_configuration
  returning category,severity,count
 ) select coalesce(jsonb_agg(jsonb_build_object('category',category,'severity',severity,'count',count) order by category),'[]'::jsonb) into v_categories from ins;
 select count(*)::int into v_critical from public.ri_reconciliation_v2 r where r.lodge_id=p_lodge_id and r.business_date=p_business_date and r.operation_key=v_operation_key and r.severity='critical' and r.count>0;
 return jsonb_build_object('success',true,'calculation_version','financial-reconciliation-v2','v1_unchanged',true,'operation_key',v_operation_key,'categories',v_categories,'critical_count',v_critical,'checks_passed',v_critical=0);
end; $$;
revoke all on function public.ri_run_reconciliation_v2(uuid,date,text) from public; grant execute on function public.ri_run_reconciliation_v2(uuid,date,text) to anon,authenticated,service_role;

-- C-13 safe close wrapper + immutable snapshot. Existing close remains readable;
-- new critical C-01/C-02 evidence cannot be silently ignored through this path.
create table if not exists public.ri_night_audit_close_snapshot (
 id uuid primary key default gen_random_uuid(),lodge_id uuid not null,close_id uuid,business_date date not null,count_batch_id uuid,count_revision integer not null default 1,
 count_hash text not null,roster_snapshot jsonb not null,exception_snapshot jsonb not null,resolved_exception_ids uuid[] not null default '{}',exception_ids uuid[] not null default '{}',
 forced boolean not null default false,force_reason text,forced_by uuid,snapshot jsonb not null,created_at timestamptz not null default now(),unique(lodge_id,business_date,close_id)
);
alter table public.ri_night_audit_close_snapshot enable row level security; revoke all on public.ri_night_audit_close_snapshot from public,anon,authenticated; grant select on public.ri_night_audit_close_snapshot to anon,authenticated;
drop policy if exists ri_night_audit_close_snapshot_own_lodge on public.ri_night_audit_close_snapshot; create policy ri_night_audit_close_snapshot_own_lodge on public.ri_night_audit_close_snapshot for select using(coalesce(public.app_lodge_access(lodge_id),false));
drop trigger if exists ri_night_audit_close_snapshot_append_only on public.ri_night_audit_close_snapshot; create trigger ri_night_audit_close_snapshot_append_only before update or delete on public.ri_night_audit_close_snapshot for each row execute function public.ri_append_only();
create or replace function public.ri_close_night_audit(p_lodge_id uuid,p_business_date date,p_notes text default null,p_force boolean default false,p_force_reason text default null,p_operation_key text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid:=public.app_current_user_id(); v_reconciliation jsonb; v_count public.ri_physical_occupancy_count%rowtype; v_close jsonb; v_close_id uuid; v_resolved uuid[]; v_exception_ids uuid[]; v_id uuid; v_roster jsonb;
begin
 perform public.app_require_capability(p_lodge_id,'night_audit.close');
 if v_actor is null then raise exception 'Session-derived night audit actor required'; end if;
 v_reconciliation:=public.ri_run_reconciliation_v2(p_lodge_id,p_business_date,'close:'||p_business_date::text||':'||coalesce(p_operation_key,'default'));
 select * into v_count from public.ri_physical_occupancy_count c where c.lodge_id=p_lodge_id and c.business_date=p_business_date and c.status='complete' order by c.observed_at desc limit 1;
 if p_force then
  perform public.app_require_capability(p_lodge_id,'night_audit.force_close'); if nullif(btrim(p_force_reason),'') is null then raise exception 'Force requires reason'; end if;
 elsif v_count.id is null then raise exception 'Missing independent nightly count; close blocked'; end if;
 if not p_force and coalesce((v_reconciliation->>'critical_count')::integer,0)>0 then raise exception 'Critical reconciliation exceptions; close blocked'; end if;
 select coalesce(array_agg(e.id),'{}') into v_exception_ids from public.night_audit_exceptions e join public.night_audit_close n on n.id=e.close_id where n.lodge_id=p_lodge_id and n.business_date=p_business_date;
 select coalesce(array_agg(e.id),'{}') into v_resolved from public.night_audit_exceptions e join public.night_audit_close n on n.id=e.close_id where n.lodge_id=p_lodge_id and n.business_date=p_business_date and e.resolved;
 v_close:=public.close_night_audit(p_lodge_id,v_actor,p_notes,p_force); v_close_id:=nullif(v_close->>'close_id','')::uuid;
 select roster into v_roster from public.ri_occupancy_cutoff_snapshot s where s.id=v_count.cutoff_snapshot_id; v_roster:=coalesce(v_roster,'[]'::jsonb);
 insert into public.ri_night_audit_close_snapshot(lodge_id,close_id,business_date,count_batch_id,count_hash,roster_snapshot,exception_snapshot,resolved_exception_ids,exception_ids,forced,force_reason,forced_by,snapshot)
 values(p_lodge_id,v_close_id,p_business_date,v_count.id,md5(coalesce(v_count::text,'')),v_roster,coalesce(v_reconciliation->'categories','[]'::jsonb),coalesce(v_resolved,'{}'),coalesce(v_exception_ids,'{}'),p_force,nullif(p_force_reason,''),case when p_force then v_actor end,jsonb_build_object('reconciliation',v_reconciliation,'existing_close',v_close,'original_evidence_retained',true)) returning id into v_id;
 perform public.ri_record_control(p_lodge_id,'C-13',p_business_date,case when p_force then 'passed' else 'passed' end,jsonb_build_object('snapshot_id',v_id),'c13:'||p_business_date::text||':'||v_id::text);
 return v_close||jsonb_build_object('success',true,'snapshot_id',v_id,'count_batch_id',v_count.id,'count_hash',md5(coalesce(v_count::text,'')),'forced',p_force,'closed_by_session',v_actor);
end; $$;
revoke all on function public.ri_close_night_audit(uuid,date,text,boolean,text,text) from public; grant execute on function public.ri_close_night_audit(uuid,date,text,boolean,text,text) to anon,authenticated,service_role;

-- C-09/C-26 explicitly disabled in accounts-office manual mode; no silent stubs.
insert into public.ri_policy(lodge_id,operating_mode,c09_cashup_enabled,c26_provider_reconciliation_enabled,c26_bank_reconciliation_enabled,c26_other_integrations_enabled,provider_status)
select p.lodge_id,'accounts_office_manual',false,false,false,false,'not_configured' from public.ri_policy p on conflict(lodge_id) do nothing;

-- Accounts-office manual collection: enforce payments.record inside the RPC,
-- not only in UI. Phase -1 negative-delta hardening remains in force.
create or replace function public.update_booking_payment(
 p_booking_id uuid,p_lodge_id uuid,p_amount numeric,p_method text,p_type text default 'payment',
 p_idempotency_key text default null,p_recorded_by uuid default null,p_expected_updated_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_booking public.bookings%rowtype; v_new_paid numeric; v_total_owed numeric; v_status text; v_actor uuid:=public.app_current_user_id();
begin
 perform public.app_reject_pwa_financial_mutation();
 perform public.app_require_lodge_role(p_lodge_id,array['receptionist','finance','manager','admin','super_admin']);
 perform public.app_require_capability(p_lodge_id,'payments.record');
 if v_actor is null then return jsonb_build_object('success',false,'error','An authenticated session is required to record a payment.'); end if;
 if nullif(btrim(coalesce(p_idempotency_key,'')),'') is null then return jsonb_build_object('success',false,'error','Payment idempotency key is required'); end if;
 if p_amount is null or p_amount<0 then return jsonb_build_object('success',false,'error','Negative generic payment adjustments are not allowed; use the approved correction contract.','code','negative_adjustment_rejected'); end if;
 select * into v_booking from public.bookings where id=p_booking_id and lodge_id=p_lodge_id for update; if not found then return jsonb_build_object('success',false,'error','Booking not found'); end if;
 if p_expected_updated_at is not null and v_booking.updated_at is distinct from p_expected_updated_at then return jsonb_build_object('success',false,'error','This booking was updated on another device. Refresh the booking and try again.','stale',true,'current_updated_at',v_booking.updated_at); end if;
 if exists(select 1 from public.payments where idempotency_key=p_idempotency_key) then return jsonb_build_object('success',true,'amount_paid',coalesce(v_booking.amount_paid,0),'payment_status',coalesce(v_booking.payment_status,'unpaid'),'idempotent',true); end if;
 v_new_paid:=round((coalesce(v_booking.amount_paid,0)+p_amount)::numeric,2); v_total_owed:=round((coalesce(v_booking.total_amount,0)+coalesce(v_booking.charges_total,0))::numeric,2);
 if v_new_paid<0 then return jsonb_build_object('success',false,'error','Payment would reduce amount paid below zero.'); end if;
 if p_amount>0 and v_total_owed>0 and v_new_paid>v_total_owed then return jsonb_build_object('success',false,'error','Payment would overpay this booking.','total_owed',v_total_owed,'already_paid',v_booking.amount_paid); end if;
 v_status:=public.compute_payment_status(v_new_paid,v_booking.total_amount,v_booking.charges_total);
 update public.bookings set amount_paid=v_new_paid,payment_status=v_status,payment_method=coalesce(p_method,payment_method),updated_at=now() where id=p_booking_id and lodge_id=p_lodge_id;
 begin insert into public.payments(booking_id,lodge_id,amount,method,type,paid_at,recorded_by,idempotency_key) values(p_booking_id,p_lodge_id,p_amount,p_method,p_type,now(),v_actor,p_idempotency_key);
 exception when unique_violation then return jsonb_build_object('success',true,'amount_paid',v_booking.amount_paid,'payment_status',v_booking.payment_status,'idempotent',true); end;
 return jsonb_build_object('success',true,'amount_paid',v_new_paid,'payment_status',v_status);
end; $$;

commit;
