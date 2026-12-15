-- Private, authenticated recovery for the dedicated local Bar authority.
-- This migration defines a fail-closed contract only. No trust root is seeded,
-- no Bar is linked, and no hosted receiver is activated by applying it.

create table if not exists public.bar_recovery_authority_roots (
  root_id uuid primary key,
  algorithm text not null check (algorithm = 'Ed25519'),
  public_key_b64 text not null check (length(public_key_b64) between 40 and 128),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  check ((active and retired_at is null) or (not active))
);

create table if not exists public.bar_recovery_owner_links (
  business_id uuid primary key,
  authority_id uuid not null,
  authority_epoch bigint not null check (authority_epoch >= 0),
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  local_owner_staff_id uuid not null,
  binding_id uuid not null unique default gen_random_uuid(),
  certificate_id uuid not null unique,
  root_id uuid not null references public.bar_recovery_authority_roots(root_id) on delete restrict,
  authority_public_key_b64 text not null,
  authority_key_fingerprint text not null check (authority_key_fingerprint ~ '^[a-f0-9]{64}$'),
  auth_email_verified boolean not null check (auth_email_verified),
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (auth_user_id, business_id)
);

create table if not exists public.bar_recovery_owner_challenges (
  challenge_id uuid primary key default gen_random_uuid(),
  nonce text not null unique,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid not null,
  authority_id uuid not null,
  authority_epoch bigint not null check (authority_epoch >= 0),
  local_owner_staff_id uuid not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > issued_at)
);
create index if not exists bar_recovery_owner_challenges_user_expiry_idx
  on public.bar_recovery_owner_challenges(auth_user_id, expires_at desc);

create table if not exists public.bar_recovery_edge_permits (
  permit_id uuid primary key,
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('complete_owner_link','begin_upload','complete_upload')),
  business_id uuid not null,
  package_id uuid,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > created_at)
);

create table if not exists public.bar_recovery_upload_sessions (
  upload_session_id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  authority_id uuid not null,
  authority_epoch bigint not null check (authority_epoch >= 0),
  package_id uuid not null,
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  manifest jsonb not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  manifest_signature_b64 text not null,
  certificate_id uuid not null,
  status text not null default 'uploading' check (status in ('uploading','verified','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  verified_at timestamptz,
  unique (business_id, package_id),
  check (expires_at > created_at)
);
create index if not exists bar_recovery_upload_sessions_user_idx
  on public.bar_recovery_upload_sessions(auth_user_id, business_id, created_at desc);

create table if not exists public.bar_recovery_upload_objects (
  upload_session_id uuid not null references public.bar_recovery_upload_sessions(upload_session_id) on delete restrict,
  business_id uuid not null,
  package_id uuid not null,
  object_id uuid not null,
  object_kind text not null check (object_kind in ('database_base','wal_segment','external_asset','device_journal','pending_operations')),
  object_name text not null unique,
  expected_bytes bigint not null check (expected_bytes > 0),
  expected_sha256 text not null check (expected_sha256 ~ '^[a-f0-9]{64}$'),
  verified_at timestamptz,
  primary key (upload_session_id, object_id),
  unique (business_id, package_id, object_id),
  check (object_name = business_id::text || '/' || package_id::text || '/' || object_id::text)
);

create table if not exists public.bar_recovery_receipts (
  receipt_id uuid primary key,
  business_id uuid not null,
  authority_id uuid not null,
  authority_epoch bigint not null check (authority_epoch >= 0),
  package_id uuid not null,
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  upload_session_id uuid not null unique references public.bar_recovery_upload_sessions(upload_session_id) on delete restrict,
  manifest jsonb not null,
  manifest_sha256 text not null check (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  acknowledgement jsonb not null,
  recoverable_at timestamptz not null,
  acknowledged_at timestamptz not null default now(),
  unique (business_id, package_id)
);
create index if not exists bar_recovery_receipts_latest_idx
  on public.bar_recovery_receipts(business_id, recoverable_at desc);

alter table public.bar_recovery_authority_roots enable row level security;
alter table public.bar_recovery_owner_links enable row level security;
alter table public.bar_recovery_owner_challenges enable row level security;
alter table public.bar_recovery_edge_permits enable row level security;
alter table public.bar_recovery_upload_sessions enable row level security;
alter table public.bar_recovery_upload_objects enable row level security;
alter table public.bar_recovery_receipts enable row level security;

revoke all on public.bar_recovery_authority_roots, public.bar_recovery_owner_links,
  public.bar_recovery_owner_challenges, public.bar_recovery_edge_permits,
  public.bar_recovery_upload_sessions, public.bar_recovery_upload_objects,
  public.bar_recovery_receipts from public, anon, authenticated;
grant select, insert, update on public.bar_recovery_authority_roots,
  public.bar_recovery_edge_permits to service_role;
grant select on public.bar_recovery_owner_links, public.bar_recovery_owner_challenges,
  public.bar_recovery_upload_sessions, public.bar_recovery_upload_objects,
  public.bar_recovery_receipts to service_role;

create or replace function public.bar_recovery_reject_immutable_change_v1()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  raise exception 'Verified Bar recovery identity and receipts are immutable.' using errcode='55000';
end; $$;
revoke all on function public.bar_recovery_reject_immutable_change_v1() from public,anon,authenticated;
drop trigger if exists bar_recovery_owner_link_immutable on public.bar_recovery_owner_links;
create trigger bar_recovery_owner_link_immutable before update or delete on public.bar_recovery_owner_links
for each row execute function public.bar_recovery_reject_immutable_change_v1();
drop trigger if exists bar_recovery_receipt_immutable on public.bar_recovery_receipts;
create trigger bar_recovery_receipt_immutable before update or delete on public.bar_recovery_receipts
for each row execute function public.bar_recovery_reject_immutable_change_v1();

create or replace function public.bar_recovery_object_reservation_immutable_v1()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  if tg_op='DELETE' or (to_jsonb(new)-'verified_at') is distinct from (to_jsonb(old)-'verified_at')
    or (old.verified_at is not null and new.verified_at is distinct from old.verified_at) then
    raise exception 'A reserved Bar recovery object cannot be replaced or removed.' using errcode='55000';
  end if;
  return new;
end; $$;
revoke all on function public.bar_recovery_object_reservation_immutable_v1() from public,anon,authenticated;
drop trigger if exists bar_recovery_object_reservation_immutable on public.bar_recovery_upload_objects;
create trigger bar_recovery_object_reservation_immutable before update or delete on public.bar_recovery_upload_objects
for each row execute function public.bar_recovery_object_reservation_immutable_v1();

create or replace function public.bar_recovery_upload_identity_immutable_v1()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  if (to_jsonb(new)-'status'-'verified_at') is distinct from (to_jsonb(old)-'status'-'verified_at')
    or old.status <> 'uploading' or new.status not in ('verified','uploading') then
    raise exception 'A recovery upload manifest and identity cannot be changed.' using errcode='55000';
  end if;
  return new;
end; $$;
revoke all on function public.bar_recovery_upload_identity_immutable_v1() from public,anon,authenticated;
drop trigger if exists bar_recovery_upload_identity_immutable on public.bar_recovery_upload_sessions;
create trigger bar_recovery_upload_identity_immutable before update on public.bar_recovery_upload_sessions
for each row execute function public.bar_recovery_upload_identity_immutable_v1();

-- The immutable owner link can only be established by the authenticated RPC
-- after the Edge Function validates a root-issued authority certificate and a
-- one-use signature from the locally authenticated Bar owner.
create or replace function public.bar_recovery_assert_verified_user_v1()
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare v_user_id uuid := auth.uid(); v_verified_at timestamptz;
begin
  if v_user_id is null then raise exception 'Authenticated Supabase user required.' using errcode = '42501'; end if;
  select email_confirmed_at into v_verified_at from auth.users where id = v_user_id;
  if v_verified_at is null then raise exception 'Verified Supabase email required.' using errcode = '42501'; end if;
  return v_user_id;
end;
$$;

create or replace function public.bar_recovery_begin_owner_link_v1(
  p_business_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_local_owner_staff_id uuid
) returns jsonb
language plpgsql security definer set search_path = public, auth, pg_temp
as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_link public.bar_recovery_owner_links%rowtype;
  v_id uuid := gen_random_uuid(); v_nonce text := encode(extensions.gen_random_bytes(32), 'hex'); v_now timestamptz := clock_timestamp();
begin
  if p_business_id is null or p_authority_id is null or p_local_owner_staff_id is null or p_authority_epoch < 0 then
    raise exception 'Invalid Bar recovery scope.' using errcode = '22023';
  end if;
  select * into v_link from public.bar_recovery_owner_links where business_id = p_business_id;
  if found then
    if v_link.auth_user_id <> v_user_id then raise exception 'Recovery owner is unavailable for this account.' using errcode = '42501'; end if;
    if v_link.authority_id <> p_authority_id then raise exception 'Recovery authority does not match this Bar.' using errcode = '42501'; end if;
    return jsonb_build_object('already_linked', true, 'owner_link', jsonb_build_object(
      'contract_version',1,'status','verified','binding_id',v_link.binding_id,
      'business_id',v_link.business_id,'authority_id',v_link.authority_id,'authority_epoch',v_link.authority_epoch,
      'auth_user_id',v_link.auth_user_id,'local_owner_staff_id',v_link.local_owner_staff_id,
      'auth_email_verified',true,'verified_at',v_link.verified_at));
  end if;
  insert into public.bar_recovery_owner_challenges(challenge_id,nonce,auth_user_id,business_id,authority_id,authority_epoch,local_owner_staff_id,issued_at,expires_at)
  values(v_id,v_nonce,v_user_id,p_business_id,p_authority_id,p_authority_epoch,p_local_owner_staff_id,v_now,v_now + interval '10 minutes');
  return jsonb_build_object('already_linked',false,'challenge',jsonb_build_object(
    'challenge_id',v_id,'nonce',v_nonce,'auth_user_id',v_user_id,'business_id',p_business_id,
    'authority_id',p_authority_id,'authority_epoch',p_authority_epoch,'local_owner_staff_id',p_local_owner_staff_id,
    'issued_at',v_now,'expires_at',v_now + interval '10 minutes'));
end;
$$;

create or replace function public.bar_recovery_get_owner_challenge_v1(p_challenge_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_row public.bar_recovery_owner_challenges%rowtype;
begin
  select * into v_row from public.bar_recovery_owner_challenges where challenge_id=p_challenge_id and auth_user_id=v_user_id and consumed_at is null and expires_at>clock_timestamp();
  if not found then raise exception 'Owner-link challenge is expired or unavailable.' using errcode='42501'; end if;
  return jsonb_build_object('challenge_id',v_row.challenge_id,'nonce',v_row.nonce,'auth_user_id',v_row.auth_user_id,
    'business_id',v_row.business_id,'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,
    'local_owner_staff_id',v_row.local_owner_staff_id,'issued_at',v_row.issued_at,'expires_at',v_row.expires_at);
end; $$;

create or replace function public.bar_recovery_get_owner_link_v1(p_business_id uuid, p_authority_id uuid, p_authority_epoch bigint)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_row public.bar_recovery_owner_links%rowtype;
begin
  select * into v_row from public.bar_recovery_owner_links where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found then return null; end if;
  if p_authority_epoch < v_row.authority_epoch then raise exception 'Recovery authority epoch is stale.' using errcode='42501'; end if;
  return jsonb_build_object('contract_version',1,'status','verified','binding_id',v_row.binding_id,
    'business_id',v_row.business_id,'authority_id',v_row.authority_id,'authority_epoch',v_row.authority_epoch,
    'auth_user_id',v_row.auth_user_id,'local_owner_staff_id',v_row.local_owner_staff_id,
    'auth_email_verified',true,'verified_at',v_row.verified_at,
    'certificate_id',v_row.certificate_id,'root_id',v_row.root_id,
    'authority_public_key_b64',v_row.authority_public_key_b64,'authority_key_fingerprint',v_row.authority_key_fingerprint);
end; $$;

create or replace function public.bar_recovery_consume_permit_v1(p_permit_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_permit public.bar_recovery_edge_permits%rowtype;
begin
  select * into v_permit from public.bar_recovery_edge_permits where permit_id=p_permit_id and auth_user_id=v_user_id
    and action=p_action and consumed_at is null and expires_at>clock_timestamp() for update;
  if not found then raise exception 'Recovery authorization proof is unavailable.' using errcode='42501'; end if;
  update public.bar_recovery_edge_permits set consumed_at=clock_timestamp() where permit_id=p_permit_id;
  return v_permit.payload;
end; $$;

create or replace function public.bar_recovery_complete_owner_link_v1(p_permit_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_payload jsonb := public.bar_recovery_consume_permit_v1(p_permit_id,'complete_owner_link');
  v_challenge public.bar_recovery_owner_challenges%rowtype; v_link public.bar_recovery_owner_links%rowtype; v_user_id uuid := auth.uid();
begin
  select * into v_challenge from public.bar_recovery_owner_challenges where challenge_id=(v_payload->>'challenge_id')::uuid
    and auth_user_id=v_user_id and consumed_at is null and expires_at>clock_timestamp() for update;
  if not found or v_payload->>'business_id' <> v_challenge.business_id::text
     or v_payload->>'authority_id' <> v_challenge.authority_id::text
     or v_payload->>'authority_epoch' <> v_challenge.authority_epoch::text
     or v_payload->>'local_owner_staff_id' <> v_challenge.local_owner_staff_id::text then
    raise exception 'Owner-link proof does not match the active challenge.' using errcode='42501';
  end if;
  select * into v_link from public.bar_recovery_owner_links where business_id=v_challenge.business_id for update;
  if found then raise exception 'This Bar already has an immutable recovery owner link.' using errcode='23505'; end if;
  insert into public.bar_recovery_owner_links(business_id,authority_id,authority_epoch,auth_user_id,local_owner_staff_id,
    certificate_id,root_id,authority_public_key_b64,authority_key_fingerprint,auth_email_verified,verified_at)
  values(v_challenge.business_id,v_challenge.authority_id,v_challenge.authority_epoch,v_user_id,v_challenge.local_owner_staff_id,
    (v_payload->>'certificate_id')::uuid,(v_payload->>'root_id')::uuid,v_payload->>'public_key_b64',
    v_payload->>'public_key_fingerprint',true,clock_timestamp()) returning * into v_link;
  update public.bar_recovery_owner_challenges set consumed_at=clock_timestamp() where challenge_id=v_challenge.challenge_id;
  return jsonb_build_object('contract_version',1,'status','verified','binding_id',v_link.binding_id,
    'business_id',v_link.business_id,'authority_id',v_link.authority_id,'authority_epoch',v_link.authority_epoch,
    'auth_user_id',v_link.auth_user_id,'local_owner_staff_id',v_link.local_owner_staff_id,'auth_email_verified',true,'verified_at',v_link.verified_at);
end; $$;

create or replace function public.bar_recovery_reserve_upload_v1(p_permit_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_payload jsonb := public.bar_recovery_consume_permit_v1(p_permit_id,'begin_upload');
  v_manifest jsonb := v_payload->'manifest'; v_user_id uuid := auth.uid(); v_link public.bar_recovery_owner_links%rowtype;
  v_session public.bar_recovery_upload_sessions%rowtype; v_object jsonb; v_object_name text; v_objects jsonb := '[]'::jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links where business_id=(v_manifest->>'business_id')::uuid
    and authority_id=(v_manifest->>'authority_id')::uuid and auth_user_id=v_user_id for share;
  if not found or (v_manifest->>'authority_epoch')::bigint < v_link.authority_epoch then
    raise exception 'Recovery owner or authority scope is unavailable.' using errcode='42501';
  end if;
  select * into v_session from public.bar_recovery_upload_sessions where business_id=(v_manifest->>'business_id')::uuid and package_id=(v_manifest->>'package_id')::uuid for update;
  if found then
    if v_session.auth_user_id<>v_user_id or v_session.manifest_sha256<>v_payload->>'manifest_sha256' then
      raise exception 'Package identity was already used with different data.' using errcode='23505';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('object_id',o.object_id,'object_name',o.object_name,'bytes',o.expected_bytes,'sha256',o.expected_sha256) order by o.object_id),'[]'::jsonb)
      into v_objects from public.bar_recovery_upload_objects o where o.upload_session_id=v_session.upload_session_id;
    return jsonb_build_object('upload_session_id',v_session.upload_session_id,'expires_at',v_session.expires_at,'status',v_session.status,'objects',v_objects);
  end if;
  insert into public.bar_recovery_upload_sessions(business_id,authority_id,authority_epoch,package_id,auth_user_id,manifest,
    manifest_sha256,manifest_signature_b64,certificate_id,expires_at)
  values((v_manifest->>'business_id')::uuid,(v_manifest->>'authority_id')::uuid,(v_manifest->>'authority_epoch')::bigint,
    (v_manifest->>'package_id')::uuid,v_user_id,v_manifest,v_payload->>'manifest_sha256',v_payload->>'manifest_signature_b64',
    (v_payload->>'certificate_id')::uuid,clock_timestamp()+interval '7 days') returning * into v_session;
  for v_object in select value from jsonb_array_elements(v_manifest->'objects') loop
    v_object_name:=v_session.business_id::text||'/'||v_session.package_id::text||'/'||(v_object->>'object_id');
    insert into public.bar_recovery_upload_objects(upload_session_id,business_id,package_id,object_id,object_kind,object_name,expected_bytes,expected_sha256)
    values(v_session.upload_session_id,v_session.business_id,v_session.package_id,(v_object->>'object_id')::uuid,v_object->>'kind',
      v_object_name,(v_object->>'bytes')::bigint,v_object->>'sha256');
    v_objects:=v_objects||jsonb_build_array(jsonb_build_object('object_id',v_object->>'object_id','object_name',v_object_name,
      'bytes',(v_object->>'bytes')::bigint,'sha256',v_object->>'sha256'));
  end loop;
  return jsonb_build_object('upload_session_id',v_session.upload_session_id,'expires_at',v_session.expires_at,'status',v_session.status,'objects',v_objects);
end; $$;

create or replace function public.bar_recovery_get_upload_v1(p_upload_session_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_session public.bar_recovery_upload_sessions%rowtype; v_objects jsonb;
begin
  select * into v_session from public.bar_recovery_upload_sessions where upload_session_id=p_upload_session_id and auth_user_id=v_user_id;
  if not found then raise exception 'Upload session is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('object_id',object_id,'object_name',object_name,'bytes',expected_bytes,'sha256',expected_sha256) order by object_id),'[]'::jsonb)
    into v_objects from public.bar_recovery_upload_objects where upload_session_id=v_session.upload_session_id;
  return jsonb_build_object('upload_session_id',v_session.upload_session_id,'business_id',v_session.business_id,
    'authority_id',v_session.authority_id,'authority_epoch',v_session.authority_epoch,'package_id',v_session.package_id,
    'manifest',v_session.manifest,'manifest_sha256',v_session.manifest_sha256,'manifest_signature_b64',v_session.manifest_signature_b64,
    'certificate_id',v_session.certificate_id,'status',v_session.status,'expires_at',v_session.expires_at,'objects',v_objects);
end; $$;

create or replace function public.bar_recovery_complete_upload_v1(p_permit_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_payload jsonb := public.bar_recovery_consume_permit_v1(p_permit_id,'complete_upload');
  v_session public.bar_recovery_upload_sessions%rowtype; v_ack jsonb; v_user_id uuid := auth.uid();
begin
  select * into v_session from public.bar_recovery_upload_sessions where upload_session_id=(v_payload->>'upload_session_id')::uuid
    and auth_user_id=v_user_id for update;
  if not found or v_session.manifest_sha256<>v_payload->>'manifest_sha256' then raise exception 'Verified upload session is unavailable.' using errcode='42501'; end if;
  select acknowledgement into v_ack from public.bar_recovery_receipts where upload_session_id=v_session.upload_session_id;
  if found then return v_ack; end if;
  if v_session.status<>'uploading' or v_session.expires_at<=clock_timestamp() then raise exception 'Upload session expired or cannot be completed.' using errcode='22023'; end if;
  if jsonb_typeof(v_payload->'verified_object_ids')<>'array'
    or jsonb_array_length(v_payload->'verified_object_ids')<>(select count(*) from public.bar_recovery_upload_objects where upload_session_id=v_session.upload_session_id)
    or exists(select 1 from public.bar_recovery_upload_objects o where o.upload_session_id=v_session.upload_session_id
      and not exists(select 1 from jsonb_array_elements_text(v_payload->'verified_object_ids') ids(value) where value=o.object_id::text)) then
    raise exception 'Not every encrypted recovery object has been verified.' using errcode='22023';
  end if;
  v_ack:=v_payload->'acknowledgement';
  if jsonb_typeof(v_ack)<>'object' or v_ack->>'contract_version'<>'1' or v_ack->>'status'<>'acknowledged'
    or v_ack->>'acknowledgement_id' is null or v_ack->>'business_id'<>v_session.business_id::text
    or v_ack->>'authority_id'<>v_session.authority_id::text or v_ack->>'authority_epoch'<>v_session.authority_epoch::text
    or v_ack->>'package_id'<>v_session.package_id::text or v_ack->>'manifest_sha256'<>v_session.manifest_sha256
    or v_ack->>'recoverable_at'<>v_session.manifest->>'recoverable_at'
    or jsonb_typeof(v_session.manifest->'cutoff')<>'object'
    or v_ack->>'cutoff_id' is distinct from v_session.manifest->'cutoff'->>'cutoff_id'
    or v_ack->>'covered_commit_sequence' is distinct from v_session.manifest->'cutoff'->>'commit_sequence'
    or v_ack->>'covered_wal_flush_lsn' is distinct from v_session.manifest->'cutoff'->>'wal_flush_lsn'
    or v_ack->>'chain_integrity_verified'<>'true' or v_ack->>'coverage_verified'<>'true'
    or v_ack->>'key_material_included'<>'false'
    or jsonb_typeof(v_ack->'acknowledged_object_ids')<>'array'
    or jsonb_array_length(v_ack->'acknowledged_object_ids')<>(select count(*) from public.bar_recovery_upload_objects where upload_session_id=v_session.upload_session_id)
    or exists(select 1 from public.bar_recovery_upload_objects o where o.upload_session_id=v_session.upload_session_id
      and not exists(select 1 from jsonb_array_elements_text(v_ack->'acknowledged_object_ids') ids(value) where value=o.object_id::text)) then
    raise exception 'The recovery acknowledgement does not match the verified package.' using errcode='22023';
  end if;
  insert into public.bar_recovery_receipts(receipt_id,business_id,authority_id,authority_epoch,package_id,auth_user_id,
    upload_session_id,manifest,manifest_sha256,acknowledgement,recoverable_at)
  values((v_ack->>'acknowledgement_id')::uuid,v_session.business_id,v_session.authority_id,v_session.authority_epoch,
    v_session.package_id,v_user_id,v_session.upload_session_id,v_session.manifest,v_session.manifest_sha256,v_ack,
    (v_ack->>'recoverable_at')::timestamptz);
  update public.bar_recovery_upload_objects set verified_at=clock_timestamp() where upload_session_id=v_session.upload_session_id
    and object_id in (select value::uuid from jsonb_array_elements_text(v_payload->'verified_object_ids') ids(value));
  update public.bar_recovery_upload_sessions set status='verified',verified_at=clock_timestamp() where upload_session_id=v_session.upload_session_id;
  return v_ack;
end; $$;

create or replace function public.bar_recovery_status_v1(p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_link public.bar_recovery_owner_links%rowtype;
  v_receipt public.bar_recovery_receipts%rowtype; v_pending integer; v_has_receipt boolean;
begin
  select * into v_link from public.bar_recovery_owner_links where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found then return jsonb_build_object('contract_version',1,'business_id',p_business_id,'authority_id',p_authority_id,
    'authority_epoch',p_authority_epoch,'status','unprotected','owner_link','not_configured','automatic_backup','not_configured',
    'enabled',false,'last_recoverable_at',null,'last_acknowledged_at',null,'pending_packages',0,'restore_available',false,
    'separate_from_reporting',true,'last_error',null); end if;
  if p_authority_epoch<v_link.authority_epoch then raise exception 'Recovery authority epoch is stale.' using errcode='42501'; end if;
  select * into v_receipt from public.bar_recovery_receipts
    where business_id=p_business_id and authority_id=p_authority_id and authority_epoch=p_authority_epoch
    order by recoverable_at desc,acknowledged_at desc limit 1;
  v_has_receipt:=found;
  select count(*)::integer into v_pending from public.bar_recovery_upload_sessions
    where business_id=p_business_id and authority_id=p_authority_id and authority_epoch=p_authority_epoch
      and auth_user_id=v_user_id and status='uploading' and expires_at>clock_timestamp();
  if not v_has_receipt then return jsonb_build_object('contract_version',1,'status','unprotected','owner_link','verified','automatic_backup','enabled',
    'business_id',p_business_id,'authority_id',p_authority_id,'authority_epoch',p_authority_epoch,
    'enabled',true,'last_recoverable_at',null,'last_acknowledged_at',null,'pending_packages',v_pending,'restore_available',false,
    'separate_from_reporting',true,'last_error',null); end if;
  return jsonb_build_object('contract_version',1,'status',case when v_receipt.recoverable_at < clock_timestamp()-interval '24 hours' then 'stale' else 'protected' end,
    'owner_link','verified','automatic_backup','enabled','business_id',p_business_id,'authority_id',p_authority_id,
    'authority_epoch',p_authority_epoch,'enabled',true,'last_recoverable_at',v_receipt.recoverable_at,
    'last_acknowledged_at',v_receipt.acknowledged_at,'pending_packages',v_pending,'restore_available',true,
    'separate_from_reporting',true,'last_error',null);
end; $$;

create or replace function public.bar_recovery_list_restore_points_v1(p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_link public.bar_recovery_owner_links%rowtype; v_rows jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found or p_authority_epoch<v_link.authority_epoch then raise exception 'Recovery owner or authority scope is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('receipt',acknowledgement,'manifest',manifest) order by recoverable_at desc),'[]'::jsonb)
    into v_rows from public.bar_recovery_receipts where business_id=p_business_id and auth_user_id=v_user_id;
  return jsonb_build_object('restore_points',v_rows);
end; $$;

create or replace function public.bar_recovery_get_restore_point_v1(p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_package_id uuid)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare v_user_id uuid := public.bar_recovery_assert_verified_user_v1(); v_link public.bar_recovery_owner_links%rowtype; v_receipt public.bar_recovery_receipts%rowtype; v_objects jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found or p_authority_epoch<v_link.authority_epoch then raise exception 'Recovery owner or authority scope is unavailable.' using errcode='42501'; end if;
  select * into v_receipt from public.bar_recovery_receipts where business_id=p_business_id and authority_id=p_authority_id and package_id=p_package_id and auth_user_id=v_user_id;
  if not found then raise exception 'Verified restore point is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('object_id',object_id,'object_name',object_name,'bytes',expected_bytes,'sha256',expected_sha256) order by object_id),'[]'::jsonb)
    into v_objects from public.bar_recovery_upload_objects where upload_session_id=v_receipt.upload_session_id and verified_at is not null;
  return jsonb_build_object('receipt',v_receipt.acknowledgement,'manifest',v_receipt.manifest,'objects',v_objects);
end; $$;

-- Storage receives only exact, pre-reserved ciphertext objects from the linked
-- Auth subject. There is deliberately no SELECT, UPDATE or DELETE policy.
create or replace function public.bar_recovery_storage_upload_allowed_v1(p_object_name text)
returns boolean language sql security definer set search_path=public,auth,pg_temp as $$
  select auth.uid() is not null and exists (
    select 1 from public.bar_recovery_upload_objects o
    join public.bar_recovery_upload_sessions s using(upload_session_id)
    join public.bar_recovery_owner_links l on l.business_id=s.business_id and l.authority_id=s.authority_id and l.auth_user_id=auth.uid()
    join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null
    where o.object_name=p_object_name and o.business_id=s.business_id and o.package_id=s.package_id
      and s.auth_user_id=auth.uid() and s.status='uploading' and s.expires_at>clock_timestamp()
  );
$$;
revoke all on function public.bar_recovery_storage_upload_allowed_v1(text) from public, anon;
grant execute on function public.bar_recovery_storage_upload_allowed_v1(text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('bar-private-recovery','bar-private-recovery',false,68719476736,array['application/octet-stream'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists bar_recovery_exact_reserved_insert on storage.objects;
create policy bar_recovery_exact_reserved_insert on storage.objects
for insert to authenticated with check (
  bucket_id='bar-private-recovery' and public.bar_recovery_storage_upload_allowed_v1(name)
);

-- Restrictive guards prevent an older permissive Storage policy from opening
-- this new bucket for read, listing, replacement or deletion.
drop policy if exists bar_recovery_no_direct_select on storage.objects;
create policy bar_recovery_no_direct_select on storage.objects as restrictive
for select to anon, authenticated using (bucket_id <> 'bar-private-recovery');
drop policy if exists bar_recovery_no_direct_update on storage.objects;
create policy bar_recovery_no_direct_update on storage.objects as restrictive
for update to anon, authenticated using (bucket_id <> 'bar-private-recovery') with check (bucket_id <> 'bar-private-recovery');
drop policy if exists bar_recovery_no_direct_delete on storage.objects;
create policy bar_recovery_no_direct_delete on storage.objects as restrictive
for delete to anon, authenticated using (bucket_id <> 'bar-private-recovery');
drop policy if exists bar_recovery_exact_insert_restriction on storage.objects;
create policy bar_recovery_exact_insert_restriction on storage.objects as restrictive
for insert to authenticated with check (bucket_id <> 'bar-private-recovery' or public.bar_recovery_storage_upload_allowed_v1(name));

revoke all on function public.bar_recovery_assert_verified_user_v1() from public, anon, authenticated;
revoke all on function public.bar_recovery_consume_permit_v1(uuid,text) from public, anon, authenticated;
revoke all on function public.bar_recovery_begin_owner_link_v1(uuid,uuid,bigint,uuid) from public, anon;
revoke all on function public.bar_recovery_get_owner_challenge_v1(uuid) from public, anon;
revoke all on function public.bar_recovery_get_owner_link_v1(uuid,uuid,bigint) from public, anon;
revoke all on function public.bar_recovery_complete_owner_link_v1(uuid) from public, anon;
revoke all on function public.bar_recovery_reserve_upload_v1(uuid) from public, anon;
revoke all on function public.bar_recovery_get_upload_v1(uuid) from public, anon;
revoke all on function public.bar_recovery_complete_upload_v1(uuid) from public, anon;
revoke all on function public.bar_recovery_status_v1(uuid,uuid,bigint) from public, anon;
revoke all on function public.bar_recovery_list_restore_points_v1(uuid,uuid,bigint) from public, anon;
revoke all on function public.bar_recovery_get_restore_point_v1(uuid,uuid,bigint,uuid) from public, anon;
grant execute on function public.bar_recovery_begin_owner_link_v1(uuid,uuid,bigint,uuid) to authenticated;
grant execute on function public.bar_recovery_get_owner_challenge_v1(uuid) to authenticated;
grant execute on function public.bar_recovery_get_owner_link_v1(uuid,uuid,bigint) to authenticated;
grant execute on function public.bar_recovery_complete_owner_link_v1(uuid) to authenticated;
grant execute on function public.bar_recovery_reserve_upload_v1(uuid) to authenticated;
grant execute on function public.bar_recovery_get_upload_v1(uuid) to authenticated;
grant execute on function public.bar_recovery_complete_upload_v1(uuid) to authenticated;
grant execute on function public.bar_recovery_status_v1(uuid,uuid,bigint) to authenticated;
grant execute on function public.bar_recovery_list_restore_points_v1(uuid,uuid,bigint) to authenticated;
grant execute on function public.bar_recovery_get_restore_point_v1(uuid,uuid,bigint,uuid) to authenticated;

comment on table public.bar_recovery_owner_links is 'Immutable local Bar to verified Supabase Auth subject binding; established only after root-certified local authority and owner challenge proofs.';
comment on table public.bar_recovery_receipts is 'Verified client-encrypted disaster-recovery packages. Distinct from reporting exports and Supabase platform backups.';
