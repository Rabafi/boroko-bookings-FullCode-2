-- Command Central release automation.
--
-- Server-authoritative, transactional release governance for the three cloud
-- Windows desktop products. Discovery (scheduled or authorized manual check)
-- only registers + verifies DRAFTS; activation requires explicit, verified,
-- freshly-reauthenticated master-admin action. Legacy create/update entry
-- points cannot bypass activation rules after cutover. Privileged RPCs are
-- service-role only; the read-only updater gate is anon+authenticated.
--
-- Products (scope; Legacy POS / local Bar / PWA / booking site excluded):
--   lodge-camp      -> com.boroko.bookings        / Rabafi/boroko-bookings-releases
--   hotel           -> com.boroko.hotel           / Rabafi/boroko-hotel-releases
--   hospitality-pos -> com.boroko.hospitalitypos  / Rabafi/boroko-hospitality-pos-releases

-- ============================ schema ============================

alter table public.app_releases add column if not exists version_major int not null default 0;
alter table public.app_releases add column if not exists version_minor int not null default 0;
alter table public.app_releases add column if not exists version_patch int not null default 0;

alter table public.app_releases add column if not exists source text not null default 'manual';
alter table public.app_releases add column if not exists github_owner text;
alter table public.app_releases add column if not exists github_repo text;
alter table public.app_releases add column if not exists github_tag text;
alter table public.app_releases add column if not exists github_release_id bigint;
alter table public.app_releases add column if not exists github_node_id text;
alter table public.app_releases add column if not exists github_published_at timestamptz;
alter table public.app_releases add column if not exists github_release_status text;
alter table public.app_releases add column if not exists github_prerelease boolean not null default false;

alter table public.app_releases add column if not exists artifact_identity jsonb not null default '{}'::jsonb;
alter table public.app_releases add column if not exists artifact_fingerprint text;
alter table public.app_releases add column if not exists previous_artifact_fingerprint text;
alter table public.app_releases add column if not exists artifact_changed_at timestamptz;
alter table public.app_releases add column if not exists artifact_size bigint;
alter table public.app_releases add column if not exists trusted_sha512 text;
alter table public.app_releases add column if not exists trusted_sha256 text;
alter table public.app_releases add column if not exists manifest_path text;
alter table public.app_releases add column if not exists verification_state text not null default 'unverified';
alter table public.app_releases add column if not exists verification jsonb not null default '{}'::jsonb;
alter table public.app_releases add column if not exists verified_at timestamptz;

alter table public.app_releases add column if not exists approval_kind text;
alter table public.app_releases add column if not exists approved_at timestamptz;
alter table public.app_releases add column if not exists approved_by text;
alter table public.app_releases add column if not exists approval_operation_id text;
alter table public.app_releases add column if not exists paused_from text;
-- approval is bound to the exact artifact fingerprint that was verified at approval time
alter table public.app_releases add column if not exists approved_artifact_fingerprint text;

alter table public.app_releases add column if not exists revision bigint not null default 0;

do $$ begin
  alter table public.app_releases add constraint app_releases_verification_state_check
    check (verification_state in ('unverified','verified','failed','changed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.app_releases add constraint app_releases_approval_kind_check
    check (approval_kind is null or approval_kind in ('staged','full'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.app_releases add constraint app_releases_source_check
    check (source in ('manual','github_discovery'));
exception when duplicate_object then null; end $$;

-- populate numeric semver key for existing rows
update public.app_releases set
  version_major = coalesce(nullif(split_part(split_part(version, '-', 1), '.', 1), '')::int, 0),
  version_minor = coalesce(nullif(split_part(split_part(version, '-', 1), '.', 2), '')::int, 0),
  version_patch = coalesce(nullif(split_part(split_part(version, '-', 1), '.', 3), '')::int, 0)
where version ~ '^[0-9]+\.[0-9]+\.[0-9]+';

-- ============================ product registry ============================

create table if not exists public.app_release_products (
  product_id text primary key,
  label text not null,
  app_id text not null,                 -- preserved Windows application identity
  app_data_name text not null,          -- preserved stored-data identity
  repo_owner text not null,             -- fixed GitHub owner
  repo_name text not null,              -- fixed GitHub releases repository
  artifact_prefix text not null,
  artifact_arch text not null default 'x64',
  manifest_name text not null default 'latest.yml',
  channel text not null default 'latest',
  stable_only boolean not null default true,
  distribution text not null default 'cloud-windows',
  created_at timestamptz not null default now()
);

insert into public.app_release_products (product_id, label, app_id, app_data_name, repo_owner, repo_name, artifact_prefix) values
  ('lodge-camp', 'LodgingOS', 'com.boroko.bookings', 'boroko-bookings', 'Rabafi', 'boroko-bookings-releases', 'Tsa-Bonno-LodgingOS'),
  ('hotel', 'HotelOS', 'com.boroko.hotel', 'boroko-hotel', 'Rabafi', 'boroko-hotel-releases', 'Tsa-Bonno-HotelOS'),
  ('hospitality-pos', 'Restaurant & Bar POS', 'com.boroko.hospitalitypos', 'boroko-hospitality-pos', 'Rabafi', 'boroko-hospitality-pos-releases', 'Tsa-Bonno-Restaurant-Bar-POS')
on conflict (product_id) do nothing;

alter table public.app_release_products enable row level security;
revoke all on public.app_release_products from public, anon, authenticated;
grant select on public.app_release_products to service_role;

-- ============================ audit ============================

create table if not exists public.app_release_events (
  id uuid primary key default gen_random_uuid(),
  product_id text not null,
  version text not null,
  actor_kind text not null check (actor_kind in ('user','job','service')),
  actor_id text not null,
  action text not null,
  operation_id text,
  before_state jsonb,
  after_state jsonb,
  detail jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  operation_payload jsonb
);
create unique index if not exists app_release_events_operation_unique on public.app_release_events(operation_id) where operation_id is not null;
create index if not exists app_release_events_product_version on public.app_release_events(product_id, version, occurred_at desc);
alter table public.app_release_events enable row level security;
revoke all on public.app_release_events from public, anon, authenticated;
grant select on public.app_release_events to service_role;

-- ============================ discovery state ============================

create table if not exists public.app_release_discovery_state (
  product_id text primary key,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_error jsonb,
  consecutive_failures int not null default 0,
  last_run_id text,
  last_release_count int not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.app_release_discovery_state enable row level security;
revoke all on public.app_release_discovery_state from public, anon, authenticated;
grant select on public.app_release_discovery_state to service_role;

-- ============================ helpers ============================

create or replace function public.app_release_require_service() returns void
language plpgsql stable set search_path = public as $$
begin
  if not public.app_is_service_role() then raise exception 'Access denied: service role required' using errcode = '42501'; end if;
end; $$;

create or replace function public.app_release_is_stable_version(p_version text) returns boolean
language sql immutable as $$ select p_version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; $$;

create or replace function public.app_release_append_event(
  p_product_id text, p_version text, p_actor_kind text, p_actor_id text, p_action text,
  p_before jsonb, p_after jsonb, p_operation_id text, p_detail jsonb default '{}'::jsonb, p_operation_payload jsonb default null
) returns void language sql set search_path = public as $$
  insert into public.app_release_events(product_id, version, actor_kind, actor_id, action, before_state, after_state, operation_id, detail, operation_payload)
  values (p_product_id, p_version, coalesce(nullif(p_actor_kind,''),'service'), coalesce(nullif(p_actor_id,''),'unknown'),
          p_action, p_before, p_after, nullif(p_operation_id,''), coalesce(p_detail,'{}'::jsonb), p_operation_payload);
$$;

-- ============================ discovery reconciliation ============================

create or replace function public.app_release_discovery_reconcile(
  p_product_id text,
  p_release jsonb,
  p_verification jsonb,
  p_actor_kind text default 'job',
  p_actor_id text default 'release-discovery',
  p_operation_id text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_product public.app_release_products%rowtype;
  v_existing public.app_releases%rowtype;
  v_before jsonb;
  v_version text;
  v_tag text;
  v_published_at timestamptz;
  v_verified boolean;
  v_fp text;
  v_old_fp text;
  v_release_id bigint;
  v_node text;
  v_notes text;
  v_pub_status text;
  v_prerelease boolean;
  v_major int; v_minor int; v_patch int;
  v_action text;
  v_artifact jsonb;
  v_size bigint;
  v_sha512 text; v_sha256 text; v_manifest_path text;
  v_now timestamptz := now();
begin
  perform public.app_release_require_service();

  select * into v_product from public.app_release_products where product_id = p_product_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown product', 'code', 'UNKNOWN_PRODUCT'); end if;

  v_version := btrim(coalesce(p_release->>'version',''));
  if not public.app_release_is_stable_version(v_version) then
    return jsonb_build_object('ok', false, 'error', 'version is not a stable normalized semver', 'code', 'INVALID_VERSION', 'version', v_version);
  end if;

  -- canonical repository pinning: reject anything not this product's fixed repo
  if btrim(coalesce(p_release->>'github_owner','')) <> v_product.repo_owner
     or btrim(coalesce(p_release->>'github_repo','')) <> v_product.repo_name then
    return jsonb_build_object('ok', false, 'error', 'wrong repository', 'code', 'WRONG_REPOSITORY');
  end if;

  v_tag := btrim(coalesce(p_release->>'tag',''));
  if v_tag = '' then return jsonb_build_object('ok', false, 'error', 'missing tag', 'code', 'MALFORMED_RELEASE'); end if;

  v_pub_status := coalesce(p_release->>'release_status','');
  v_prerelease := coalesce((p_release->>'prerelease')::boolean, false);
  if v_pub_status = 'draft' or v_prerelease then
    return jsonb_build_object('ok', false, 'error', 'only published, non-prerelease releases are reconciled', 'code', 'INELIGIBLE_RELEASE');
  end if;
  if v_pub_status <> 'published' then return jsonb_build_object('ok', false, 'error', 'release is not published', 'code', 'NOT_PUBLISHED'); end if;

  begin v_published_at := (p_release->>'published_at')::timestamptz; exception when others then v_published_at := null; end;
  if v_published_at is null then return jsonb_build_object('ok', false, 'error', 'release has no publication date', 'code', 'NOT_PUBLISHED'); end if;

  v_release_id := nullif(p_release->>'github_release_id','')::bigint;
  v_node := nullif(p_release->>'node_id','');
  v_notes := coalesce(p_release->>'release_notes','');
  v_verified := coalesce((p_verification->>'verified')::boolean, (p_verification->>'state') = 'verified', false);
  v_fp := nullif(p_verification->>'artifact_fingerprint','');
  v_artifact := coalesce(p_verification->'pinned', '{}'::jsonb);

  v_major := split_part(v_version, '.', 1)::int;
  v_minor := split_part(v_version, '.', 2)::int;
  v_patch := split_part(v_version, '.', 3)::int;

  -- one draft per product+version; concurrency-safe row lock on conflict
  select * into v_existing from public.app_releases
   where product_id = p_product_id and version = v_version for update;

  v_before := case when found then to_jsonb(v_existing) else null end;

  -- verified artifact evidence from pinned evidence
  v_size := nullif(v_artifact->'artifacts'->0->>'size','')::bigint;
  v_sha512 := coalesce(nullif(v_artifact->>'recomputed_sha512',''), nullif(v_artifact->'artifacts'->0->>'manifest_sha512',''));
  v_sha256 := coalesce(nullif(v_artifact->>'recomputed_sha256',''), nullif(v_artifact->'artifacts'->0->>'digest_sha256',''));
  v_manifest_path := nullif(v_artifact->>'manifest_path','');

  if not found then
    -- CREATE ONE DRAFT (never rolling_out; never force_update; never approval)
    insert into public.app_releases(
      product_id, version, version_major, version_minor, version_patch,
      release_notes, channel, force_update, min_version, status, rollout_pct,
      source, github_owner, github_repo, github_tag, github_release_id, github_node_id,
      github_published_at, github_release_status, github_prerelease,
      artifact_identity, artifact_fingerprint, artifact_size, trusted_sha512, trusted_sha256, manifest_path,
      verification_state, verification, verified_at, revision
    ) values (
      p_product_id, v_version, v_major, v_minor, v_patch,
      v_notes, 'stable', false, null, 'draft', 0,
      'github_discovery', v_product.repo_owner, v_product.repo_name, v_tag, v_release_id, v_node,
      v_published_at, 'published', false,
      v_artifact, v_fp, v_size, v_sha512, v_sha256, v_manifest_path,
      case when v_verified then 'verified' else 'failed' end,
      coalesce(p_verification,'{}'::jsonb), case when v_verified then v_now else null end, 1
    )
    on conflict (product_id, version) where product_id is not null do nothing;
    v_action := 'draft_created';
    select * into v_existing from public.app_releases where product_id = p_product_id and version = v_version;
  else
    v_old_fp := v_existing.artifact_fingerprint;

    if v_old_fp is not null and v_fp is not null and v_old_fp <> v_fp then
      -- CHANGED ARTIFACT: never inherit prior approval; require new review.
      update public.app_releases set
        release_notes = v_notes,
        github_owner = v_product.repo_owner, github_repo = v_product.repo_name, github_tag = v_tag,
        github_release_id = coalesce(v_release_id, github_release_id), github_node_id = coalesce(v_node, github_node_id),
        github_published_at = v_published_at, github_release_status = 'published', github_prerelease = false,
        source = case when source = 'manual' then 'github_discovery' else source end,
        artifact_identity = v_artifact, artifact_fingerprint = v_fp,
        previous_artifact_fingerprint = v_old_fp, artifact_changed_at = v_now,
        artifact_size = v_size, trusted_sha512 = v_sha512, trusted_sha256 = v_sha256, manifest_path = v_manifest_path,
        verification_state = case when v_verified then 'verified' else 'failed' end,
        verification = coalesce(p_verification,'{}'::jsonb),
        verified_at = case when v_verified then v_now else verified_at end,
        status = 'draft', approval_kind = null, approved_at = null, approved_by = null, approval_operation_id = null, approved_artifact_fingerprint = null, paused_from = null,
        revision = revision + 1, updated_at = v_now
      where id = v_existing.id;
      v_action := 'artifact_changed';
    else
      -- ORDINARY RECHECK: preserve operator state, rollout %, approval history.
      update public.app_releases set
        release_notes = v_notes,  -- ordinary notes edit does not revoke approval
        github_owner = v_product.repo_owner, github_repo = v_product.repo_name, github_tag = v_tag,
        github_release_id = coalesce(v_release_id, github_release_id), github_node_id = coalesce(v_node, github_node_id),
        github_published_at = v_published_at, github_release_status = 'published', github_prerelease = false,
        source = case when source = 'manual' then 'github_discovery' else source end,
        artifact_identity = v_artifact, artifact_fingerprint = coalesce(v_fp, artifact_fingerprint),
        artifact_size = coalesce(v_size, artifact_size), trusted_sha512 = coalesce(v_sha512, trusted_sha512),
        trusted_sha256 = coalesce(v_sha256, trusted_sha256), manifest_path = coalesce(v_manifest_path, manifest_path),
        -- a FAILED recheck stops offering; only a fresh verified recheck restores verified.
        -- operator state (status/rollout) + approval history preserved; gate additionally
        -- requires verification_state='verified' + approved_artifact_fingerprint=artifact_fingerprint.
        verification_state = case when v_verified then 'verified' else 'failed' end,
        verification = coalesce(p_verification,'{}'::jsonb),
        verified_at = case when v_verified then v_now else verified_at end,
        revision = revision + 1, updated_at = v_now
      where id = v_existing.id;
      v_action := case when v_existing.source = 'manual' and v_existing.artifact_fingerprint is null then 'manual_release_associated' else 'rechecked' end;
    end if;
    select * into v_existing from public.app_releases where id = v_existing.id;
  end if;

  -- discovery events are append-only audit; concurrent runs don't conflict on operation id (apply_action dedupes operator retries)
  perform public.app_release_append_event(p_product_id, v_version, coalesce(nullif(p_actor_kind,''),'job'), coalesce(nullif(p_actor_id,''),'release-discovery'), v_action, v_before, to_jsonb(v_existing), null, jsonb_build_object('verification', coalesce(p_verification,'{}'::jsonb), 'operation_id', p_operation_id));

  return jsonb_build_object('ok', true, 'product_id', p_product_id, 'version', v_version, 'action', v_action, 'status', v_existing.status, 'verification_state', v_existing.verification_state, 'artifact_fingerprint', v_existing.artifact_fingerprint, 'revision', v_existing.revision, 'id', v_existing.id);
end; $$;

revoke all on function public.app_release_discovery_reconcile(text,jsonb,jsonb,text,text,text) from public, anon, authenticated;
grant execute on function public.app_release_discovery_reconcile(text,jsonb,jsonb,text,text,text) to service_role;

-- ============================ discovery check-state ============================

create or replace function public.app_release_record_discovery_check(
  p_product_id text, p_phase text, p_at timestamptz, p_actor_kind text default 'job', p_actor_id text default 'release-discovery',
  p_run_id text default null, p_release_count int default 0, p_error jsonb default null, p_detail jsonb default null
) returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.app_release_require_service();
  if p_product_id not in (select product_id from public.app_release_products) then return; end if;
  insert into public.app_release_discovery_state(product_id, last_attempt_at, last_success_at, last_error, consecutive_failures, last_run_id, last_release_count, updated_at)
  values (
    p_product_id,
    p_at,
    case when p_phase = 'success' then p_at else null end,
    case when p_phase = 'failure' then p_error else null end,
    case when p_phase = 'failure' then 1 else 0 end,
    p_run_id,
    case when p_phase = 'success' then coalesce(p_release_count,0) else 0 end,
    now()
  )
  on conflict (product_id) do update set
    last_attempt_at = case when p_phase = 'attempt' or excluded.last_attempt_at is not null then excluded.last_attempt_at else public.app_release_discovery_state.last_attempt_at end,
    last_success_at = case when p_phase = 'success' then excluded.last_success_at else public.app_release_discovery_state.last_success_at end,
    last_error = case when p_phase = 'failure' then excluded.last_error when p_phase = 'success' then null else public.app_release_discovery_state.last_error end,
    consecutive_failures = case when p_phase = 'failure' then public.app_release_discovery_state.consecutive_failures + 1 when p_phase = 'success' then 0 else public.app_release_discovery_state.consecutive_failures end,
    last_run_id = coalesce(excluded.last_run_id, public.app_release_discovery_state.last_run_id),
    last_release_count = case when p_phase = 'success' then excluded.last_release_count else public.app_release_discovery_state.last_release_count end,
    updated_at = now();
end; $$;

revoke all on function public.app_release_record_discovery_check(text,text,timestamptz,text,text,text,int,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.app_release_record_discovery_check(text,text,timestamptz,text,text,text,int,jsonb,jsonb) to service_role;

-- ============================ authoritative activation ============================

create or replace function public.app_release_apply_action(
  p_product_id text,
  p_version text,
  p_action text,
  p_rollout_pct int default null,
  p_expected_revision bigint default null,
  p_operation_id text default null,
  p_actor_user_id text default null,
  p_actor_kind text default 'user',
  p_detail jsonb default '{}'::jsonb,
  p_expected_artifact_fingerprint text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_row public.app_releases%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_actor text;
  v_pct int;
  v_prior_op jsonb;
  v_op_payload jsonb;
begin
  perform public.app_release_require_service();

  if p_product_id not in (select product_id from public.app_release_products) then
    return jsonb_build_object('ok', false, 'error', 'unknown product', 'code', 'UNKNOWN_PRODUCT');
  end if;
  if not public.app_release_is_stable_version(btrim(coalesce(p_version,''))) then
    return jsonb_build_object('ok', false, 'error', 'version is not a stable normalized semver', 'code', 'INVALID_VERSION');
  end if;
  if p_action not in ('approve_staged','approve_full','approve_artifact','pause','resume','set_rollout','retire') then
    return jsonb_build_object('ok', false, 'error', 'invalid action', 'code', 'INVALID_ACTION');
  end if;

  v_actor := coalesce(nullif(btrim(coalesce(p_actor_user_id,'')),''), case when p_actor_kind='job' then 'release-discovery' else 'unknown' end);
  if p_actor_kind not in ('user','job','service') then p_actor_kind := 'user'; end if;
  -- Actor is supplied by the authenticated main process / server context, never trusted from a renderer field;
  -- here it arrives over the service-role channel only.

  -- operation payload for retry scoping
  v_op_payload := jsonb_build_object(
    'product_id', p_product_id, 'version', btrim(p_version), 'action', p_action,
    'rollout_pct', p_rollout_pct, 'expected_revision', p_expected_revision,
    'artifact_fingerprint', p_expected_artifact_fingerprint, 'detail', coalesce(p_detail,'{}'::jsonb)
  );

  -- retry safety scoped to SAME product+version+action+operation payload
  if nullif(btrim(coalesce(p_operation_id,'')),'') is not null then
    if exists (select 1 from public.app_release_events where operation_id = p_operation_id) then
      -- operation id already used
      if exists (select 1 from public.app_release_events where operation_id = p_operation_id
                  and product_id = p_product_id and version = btrim(p_version) and action = p_action
                  and coalesce(operation_payload, 'null'::jsonb) = v_op_payload) then
        select jsonb_build_object('ok', true, 'replayed', true, 'action', action, 'after_state', after_state, 'operation_id', operation_id, 'revision', (after_state->>'revision')::bigint)
          into v_prior_op from public.app_release_events where operation_id = p_operation_id limit 1;
        return v_prior_op;
      else
        return jsonb_build_object('ok', false, 'error', 'operation id reused for a different request', 'code', 'OPERATION_ID_CONFLICT', 'operation_id', p_operation_id);
      end if;
    end if;
  end if;

  -- row lock + optimistic concurrency
  select * into v_row from public.app_releases where product_id = p_product_id and version = btrim(p_version) for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'product release not found', 'code', 'RELEASE_NOT_FOUND'); end if;

  if p_expected_revision is not null and p_expected_revision <> v_row.revision then
    return jsonb_build_object('ok', false, 'error', 'stale revision; reload before retrying', 'code', 'STALE_REVISION', 'current_revision', v_row.revision);
  end if;

  v_before := to_jsonb(v_row);

  -- ---- transition validation + verification gate ----
  if p_action in ('approve_staged','approve_full') then
    -- approve_staged: draft only. approve_full: draft (initial full) OR upgrade a staged rolling_out to full.
    if (p_action = 'approve_staged' and v_row.status <> 'draft')
       or (p_action = 'approve_full' and v_row.status not in ('draft','rolling_out')) then
      return jsonb_build_object('ok', false, 'error', 'invalid transition for approval', 'code', 'INVALID_TRANSITION', 'status', v_row.status);
    end if;
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then
      return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified; run Check for releases and review', 'code', 'NOT_VERIFIED', 'verification_state', v_row.verification_state);
    end if;
    if v_row.github_prerelease or v_row.channel <> 'stable' then return jsonb_build_object('ok', false, 'error', 'only stable non-prerelease releases can be activated', 'code', 'INELIGIBLE'); end if;
    if v_row.artifact_changed_at is not null and v_row.previous_artifact_fingerprint is not null and v_row.artifact_changed_at > coalesce(v_row.approved_at, 'epoch'::timestamptz) then
      -- artifact changed after any prior approval; require explicit re-review. (falls through; approval requires current verified fp)
      null;
    end if;
  end if;

  if p_action = 'approve_staged' then
    v_pct := p_rollout_pct;
    if v_pct is null or v_pct < 1 or v_pct > 100 then return jsonb_build_object('ok', false, 'error', 'staged rollout percentage must be 1-100', 'code', 'INVALID_ROLLOUT'); end if;
  elsif p_action = 'approve_full' then v_pct := 100;
  elsif p_action = 'set_rollout' then
    if v_row.status <> 'rolling_out' then return jsonb_build_object('ok', false, 'error', 'percentage can only be adjusted while rolling_out', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
    v_pct := p_rollout_pct;
    if v_pct is null or v_pct < 0 or v_pct > 100 then return jsonb_build_object('ok', false, 'error', 'rollout percentage must be 0-100', 'code', 'INVALID_ROLLOUT'); end if;
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified', 'code', 'NOT_VERIFIED'); end if;
    if v_row.approved_at is null or v_row.approved_artifact_fingerprint is null or v_row.approved_artifact_fingerprint <> v_row.artifact_fingerprint then return jsonb_build_object('ok', false, 'error', 'artifact approval missing; approve verified artifact first', 'code', 'APPROVAL_MISSING'); end if;
  end if;

  if p_action = 'pause' and v_row.status not in ('rolling_out','full') then return jsonb_build_object('ok', false, 'error', 'only an active release can be paused', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
  if p_action = 'resume' and v_row.status <> 'paused' then return jsonb_build_object('ok', false, 'error', 'only a paused release can be resumed', 'code', 'INVALID_TRANSITION', 'status', v_row.status); end if;
  if p_action = 'resume' and (v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null) then return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified', 'code', 'NOT_VERIFIED'); end if;
  -- actionable: can't resume into eligibility while artifact approval is missing
  if p_action = 'resume' and (v_row.approved_at is null or v_row.approved_artifact_fingerprint is null or v_row.approved_artifact_fingerprint <> v_row.artifact_fingerprint) then
    return jsonb_build_object('ok', false, 'error', 'artifact approval missing; approve the verified artifact first (approve_artifact), then resume', 'code', 'APPROVAL_MISSING', 'status', v_row.status);
  end if;
  if p_action = 'retire' and v_row.status = 'retired' then return jsonb_build_object('ok', false, 'error', 'already retired', 'code', 'INVALID_TRANSITION'); end if;

  -- ---- approve_artifact: bind approval to exact reviewed verified fingerprint; preserve rollout status + percentage + paused ----
  if p_action = 'approve_artifact' then
    if v_row.verification_state <> 'verified' or v_row.artifact_fingerprint is null then
      return jsonb_build_object('ok', false, 'error', 'release artifacts are not verified; run Check for releases and review', 'code', 'NOT_VERIFIED', 'verification_state', v_row.verification_state);
    end if;
    if v_row.status = 'retired' then return jsonb_build_object('ok', false, 'error', 'a retired release cannot be reapproved', 'code', 'INVALID_TRANSITION'); end if;
    if v_row.github_prerelease or v_row.channel <> 'stable' then return jsonb_build_object('ok', false, 'error', 'only stable non-prerelease releases can be activated', 'code', 'INELIGIBLE'); end if;
    if p_expected_artifact_fingerprint is null or p_expected_artifact_fingerprint <> v_row.artifact_fingerprint then
      return jsonb_build_object('ok', false, 'error', 'stale artifact fingerprint; re-review the exact artifact', 'code', 'STALE_FINGERPRINT', 'current_artifact_fingerprint', v_row.artifact_fingerprint);
    end if;
  end if;

  -- ---- apply ----
  if p_action = 'approve_artifact' then
    -- preserve rollout status + percentage + paused_from + approval_kind; re-bind approval to exact fingerprint
    update public.app_releases set approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'approve_staged' then
    update public.app_releases set status='rolling_out', rollout_pct=v_pct, approval_kind='staged', approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'approve_full' then
    update public.app_releases set status='full', rollout_pct=100, approval_kind='full', approved_at=now(), approved_by=v_actor, approved_artifact_fingerprint=v_row.artifact_fingerprint, approval_operation_id=nullif(btrim(coalesce(p_operation_id,'')),''), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'pause' then
    update public.app_releases set paused_from=v_row.status, status='paused', revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'resume' then
    update public.app_releases set status=coalesce(nullif(v_row.paused_from,''),'rolling_out'), paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
    update public.app_releases set status='rolling_out' where id=v_row.id and status not in ('rolling_out','full');
  elsif p_action = 'set_rollout' then
    update public.app_releases set rollout_pct=v_pct, revision=revision+1, updated_at=now() where id=v_row.id;
  elsif p_action = 'retire' then
    update public.app_releases set status='retired', paused_from=null, revision=revision+1, updated_at=now() where id=v_row.id;
  end if;

  select * into v_row from public.app_releases where id = v_row.id;
  v_after := to_jsonb(v_row);

  perform public.app_release_append_event(p_product_id, btrim(p_version), p_actor_kind, v_actor, p_action, v_before, v_after, nullif(btrim(coalesce(p_operation_id,'')),''), coalesce(p_detail,'{}'::jsonb), v_op_payload);

  return jsonb_build_object('ok', true, 'product_id', p_product_id, 'version', btrim(p_version), 'action', p_action,
    'status', v_row.status, 'rollout_pct', v_row.rollout_pct, 'approval_kind', v_row.approval_kind,
    'approved_at', v_row.approved_at, 'approved_by', v_row.approved_by, 'revision', v_row.revision, 'operation_id', nullif(btrim(coalesce(p_operation_id,'')),''));
end; $$;

revoke all on function public.app_release_apply_action(text,text,text,int,bigint,text,text,text,jsonb,text) from public, anon, authenticated;
grant execute on function public.app_release_apply_action(text,text,text,int,bigint,text,text,text,jsonb,text) to service_role;

-- ============================ read: audit ============================

create or replace function public.app_release_get_events(p_product_id text, p_version text default null, p_limit int default 100)
returns setof public.app_release_events language plpgsql security definer set search_path = public as $$
begin
  perform public.app_release_require_service();
  return query select * from public.app_release_events
   where product_id = p_product_id and (p_version is null or version = p_version)
   order by occurred_at desc limit greatest(1, least(coalesce(p_limit,100), 500));
end; $$;
revoke all on function public.app_release_get_events(text,text,int) from public, anon, authenticated;
grant execute on function public.app_release_get_events(text,text,int) to service_role;

create or replace function public.app_release_get_discovery_state(p_product_id text default null)
returns setof public.app_release_discovery_state language plpgsql security definer set search_path = public as $$
begin
  perform public.app_release_require_service();
  return query select * from public.app_release_discovery_state where (p_product_id is null or product_id = p_product_id);
end; $$;
revoke all on function public.app_release_get_discovery_state(text) from public, anon, authenticated;
grant execute on function public.app_release_get_discovery_state(text) to service_role;

-- ============================ read-only updater gate ============================

-- Deterministic per-device cohort. abs() on bigint avoids INT_MIN overflow;
-- assignment is stable across restarts for a persisted installation id.
-- (Migration note: previously abs(hashtext(id))%100; abs(hashtext::bigint)%100
--  is identical for all inputs except hashtext=INT_MIN which previously errored.)
create or replace function public.app_release_cohort_bucket(p_device_id text) returns int
language sql immutable as $$
  select case when p_device_id is null or btrim(p_device_id)='' then null
         else (abs(hashtext(p_device_id)::bigint) % 100)::int end;
$$;

create or replace function public.app_check_product_release_authorization(
  p_product_id text, p_current_version text, p_device_id text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_product public.app_release_products%rowtype;
  v_cand public.app_releases%rowtype;
  v_highest public.app_releases%rowtype;
  v_cur_major int; v_cur_minor int; v_cur_patch int;
  v_bucket int;
  v_newer boolean := false;
  v_eligible boolean := false;
  v_reason text := 'no_authorized_release';
  v_artifact jsonb;
begin
  if p_product_id not in (select product_id from public.app_release_products where distribution = 'cloud-windows') then
    return jsonb_build_object('ok', false, 'authorized', false, 'error', 'unknown product', 'reason', 'unknown_product');
  end if;
  select * into v_product from public.app_release_products where product_id = p_product_id;

  -- semver key for current version; invalid current sorts lowest
  begin v_cur_major := split_part(split_part(coalesce(p_current_version,''),'-',1),'.',1)::int; exception when others then v_cur_major := 0; end;
  begin v_cur_minor := split_part(split_part(coalesce(p_current_version,''),'-',1),'.',2)::int; exception when others then v_cur_minor := 0; end;
  begin v_cur_patch := split_part(split_part(coalesce(p_current_version,''),'-',1),'.',3)::int; exception when others then v_cur_patch := 0; end;

  -- highest-semver stable row overall
  select * into v_highest from public.app_releases where product_id = p_product_id and channel = 'stable'
   order by version_major desc, version_minor desc, version_patch desc limit 1;

  -- paused/retired target stops new offers, incl. when an earlier release is active
  if found and v_highest.status in ('paused','retired') then
    return jsonb_build_object('ok', true, 'authorized', false, 'product_id', p_product_id, 'reason', 'target_' || v_highest.status, 'latest_version', v_highest.version);
  end if;

  -- highest-semver ACTIVE + verified candidate
  select * into v_cand from public.app_releases
   where product_id = p_product_id and channel = 'stable' and status in ('rolling_out','full')
     and verification_state = 'verified' and artifact_fingerprint is not null
     and not github_prerelease
     -- approval bound to the EXACT verified artifact; discovery can never activate/add evidence without re-approval
     and approved_at is not null
     and approved_artifact_fingerprint is not null
     and approved_artifact_fingerprint = artifact_fingerprint
   order by version_major desc, version_minor desc, version_patch desc limit 1;

  if not found then
    return jsonb_build_object('ok', true, 'authorized', false, 'product_id', p_product_id, 'reason', v_reason);
  end if;

  -- paused/retired at >= candidate semver blocks fallback to an earlier active record
  if exists (select 1 from public.app_releases
              where product_id = p_product_id and channel = 'stable' and status in ('paused','retired')
                and (version_major, version_minor, version_patch) >= (v_cand.version_major, v_cand.version_minor, v_cand.version_patch)) then
    return jsonb_build_object('ok', true, 'authorized', false, 'product_id', p_product_id, 'reason', 'shadowed_by_paused_or_retired', 'latest_version', v_cand.version);
  end if;

  v_newer := (v_cand.version_major, v_cand.version_minor, v_cand.version_patch) > (v_cur_major, v_cur_minor, v_cur_patch);
  v_bucket := public.app_release_cohort_bucket(p_device_id);

  if not v_newer then v_reason := 'already_current';
  elsif v_cand.status = 'full' then v_eligible := true;
  elsif v_cand.rollout_pct >= 100 then v_eligible := true;
  elsif v_cand.rollout_pct <= 0 then v_reason := 'rollout_zero';
  elsif v_bucket is null then v_reason := 'no_device_identity';
  elsif v_bucket < v_cand.rollout_pct then v_eligible := true;
  else v_reason := 'outside_rollout_cohort';
  end if;

  -- authorized artifact identity
  v_artifact := jsonb_build_object(
    'name', v_cand.manifest_path,
    'size', v_cand.artifact_size,
    'sha512', v_cand.trusted_sha512,
    'sha256', v_cand.trusted_sha256,
    'fingerprint', v_cand.artifact_fingerprint
  );

  return jsonb_build_object(
    'ok', true, 'authorized', v_eligible, 'product_id', p_product_id,
    'version', v_cand.version, 'channel', v_cand.channel, 'status', v_cand.status,
    'rollout_pct', v_cand.rollout_pct, 'cohort_bucket', v_bucket,
    'artifact', v_artifact,
    'github', jsonb_build_object('owner', v_cand.github_owner, 'repo', v_cand.github_repo, 'tag', v_cand.github_tag, 'release_id', v_cand.github_release_id),
    'canonical_base', case when v_cand.github_owner is not null and v_cand.github_repo is not null and v_cand.github_tag is not null
        then 'https://github.com/' || v_cand.github_owner || '/' || v_cand.github_repo || '/releases/download/' || v_cand.github_tag end,
    'force_update', v_cand.force_update, 'min_version', v_cand.min_version,
    'reason', case when v_eligible then 'authorized' else v_reason end
  );
end; $$;

revoke all on function public.app_check_product_release_authorization(text,text,text) from public;
grant execute on function public.app_check_product_release_authorization(text,text,text) to anon, authenticated, service_role;

-- ============================ legacy cutover: no bypass ============================

-- Manual create is always an explicit DRAFT; never rolling_out/full, never force.
drop function if exists public.app_create_product_release(text, text, text, text, boolean, text);
create or replace function public.app_create_product_release(
  p_product_id text, p_version text, p_release_notes text default '', p_channel text default 'stable', p_force_update boolean default false, p_min_version text default null, p_actor_user_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_version text := btrim(coalesce(p_version,''));
begin
  perform public.app_release_require_service();
  if p_product_id not in (select product_id from public.app_release_products) then return jsonb_build_object('ok', false, 'error', 'A valid product and version are required', 'code', 'UNKNOWN_PRODUCT'); end if;
  if not public.app_release_is_stable_version(v_version) then return jsonb_build_object('ok', false, 'error', 'version must be stable semver X.Y.Z', 'code', 'INVALID_VERSION'); end if;
  if exists (select 1 from public.app_releases where product_id = p_product_id and version = v_version) then
    return jsonb_build_object('ok', false, 'error', 'a release with this product/version already exists', 'code', 'ALREADY_EXISTS');
  end if;
  insert into public.app_releases(product_id, version, version_major, version_minor, version_patch, release_notes, channel, force_update, min_version, status, rollout_pct, source, verification_state, revision)
  values (p_product_id, v_version, split_part(v_version,'.',1)::int, split_part(v_version,'.',2)::int, split_part(v_version,'.',3)::int,
          coalesce(p_release_notes,''), 'stable', coalesce(p_force_update,false), nullif(btrim(coalesce(p_min_version,'')),''), 'draft', 0, 'manual', 'unverified', 1);
  perform public.app_release_append_event(p_product_id, v_version, 'user', coalesce(nullif(btrim(coalesce(p_actor_user_id,'')),''),'command-central'), 'manual_created', null, null, null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'product_id', p_product_id, 'version', v_version, 'status', 'draft');
end; $$;

-- Legacy update routes through app_release_apply_action; cannot bypass verification/transitions.
drop function if exists public.app_update_product_release(text, text, int, text, text);
create or replace function public.app_update_product_release(
  p_product_id text, p_version text, p_rollout_pct int default null, p_status text default null, p_release_notes text default null,
  p_actor_user_id text default null, p_operation_id text default null, p_expected_revision bigint default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_action text;
begin
  perform public.app_release_require_service();
  -- release-notes-only update (no status/rollout change)
  if p_status is null and p_rollout_pct is null then
    update public.app_releases set release_notes = coalesce(p_release_notes, release_notes), revision = revision + 1, updated_at = now()
     where product_id = p_product_id and version = btrim(p_version);
    if not found then return jsonb_build_object('ok', false, 'error', 'Product release was not found', 'code', 'RELEASE_NOT_FOUND'); end if;
    perform public.app_release_append_event(p_product_id, btrim(p_version), 'user', coalesce(nullif(btrim(coalesce(p_actor_user_id,'')),''),'command-central'), 'notes_updated', null, null, p_operation_id, '{}'::jsonb);
    return jsonb_build_object('ok', true, 'product_id', p_product_id, 'version', btrim(p_version));
  end if;
  if p_status is not null and p_status not in ('draft','rolling_out','full','paused','retired') then return jsonb_build_object('ok', false, 'error', 'Invalid release status', 'code', 'INVALID_STATUS'); end if;
  if p_rollout_pct is not null and (p_rollout_pct < 0 or p_rollout_pct > 100) then return jsonb_build_object('ok', false, 'error', 'Rollout must be between 0 and 100', 'code', 'INVALID_ROLLOUT'); end if;

  if p_status is null then
    v_action := 'set_rollout';
  elsif p_status = 'paused' then v_action := 'pause';
  elsif p_status = 'retired' then v_action := 'retire';
  elsif p_status = 'rolling_out' then v_action := 'resume';   -- resumes paused; verified active only
  elsif p_status = 'full' then v_action := 'approve_full';    -- verified + transition checked
  else v_action := 'approve_staged'; end if;                  -- 'draft' target cannot reactivate; see below

  if p_status = 'draft' then return jsonb_build_object('ok', false, 'error', 'cannot return an active release to draft; retire instead', 'code', 'INVALID_TRANSITION'); end if;

  -- status='rolling_out' on a draft maps to approve_staged
  if v_action = 'resume' and (select status from public.app_releases where product_id=p_product_id and version=btrim(p_version)) = 'draft' then
    v_action := 'approve_staged';
  end if;

  return public.app_release_apply_action(p_product_id, p_version, v_action, p_rollout_pct, p_expected_revision, p_operation_id, p_actor_user_id, 'user', '{}'::jsonb);
end; $$;

-- Legacy UNSCOPED update is retired outright (it could match any product row by version).
create or replace function public.app_update_release(p_version text, p_rollout_pct int default null, p_status text default null, p_release_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'app_update_release is retired; use app_release_apply_action with product scope' using errcode = '42501';
end; $$;

-- Legacy unscoped create becomes a harmless DRAFT with no product (never eligible).
create or replace function public.app_create_release(p_version text, p_release_notes text default '', p_channel text default 'stable', p_force_update boolean default false, p_min_version text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform public.app_release_require_service();
  insert into public.app_releases(version, release_notes, channel, force_update, min_version, status, rollout_pct, product_id, revision)
  values (btrim(p_version), coalesce(p_release_notes,''), 'stable', false, nullif(btrim(coalesce(p_min_version,'')),''), 'draft', 0, null, 1);
  return jsonb_build_object('ok', true, 'version', btrim(p_version), 'status', 'draft', 'note', 'unscoped legacy row is never eligible for any product gate');
end; $$;

revoke all on function public.app_create_product_release(text,text,text,text,boolean,text,text) from public, anon, authenticated;
grant execute on function public.app_create_product_release(text,text,text,text,boolean,text,text) to service_role;
revoke all on function public.app_update_product_release(text,text,int,text,text,text,text,bigint) from public, anon, authenticated;
grant execute on function public.app_update_product_release(text,text,int,text,text,text,text,bigint) to service_role;
revoke all on function public.app_update_release(text,int,text,text) from public, anon, authenticated;
grant execute on function public.app_update_release(text,int,text,text) to service_role;
revoke all on function public.app_create_release(text,text,text,boolean,text) from public, anon, authenticated;
grant execute on function public.app_create_release(text,text,text,boolean,text) to service_role;

-- reinforce DB-enforced unique product/version reconciliation key (idempotent)
create unique index if not exists app_releases_product_version_unique on public.app_releases(product_id, version) where product_id is not null;

-- Explicitly create drafts going forward (original table default was rolling_out@0).
alter table public.app_releases alter column status set default 'draft';

notify pgrst, 'reload schema';
