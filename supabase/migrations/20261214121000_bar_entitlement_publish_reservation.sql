-- §5 item 3 (RS15 hardening, undeployed): hosted entitlement publication as
-- ONE locked SQL reservation + finalize pair.
--
-- Previously the edge function resolved the commercial decision, catalogue
-- and lease in separate reads, allocated max(version)+1 unlocked, and a
-- missing/invalid effective-features object silently became an EMPTY set
-- (publishing a reduced grant). Now:
--   * bar_entitlement_publish_reserve_v1 resolves assignment / product /
--     overrides / expiry / lease / catalogue revision / prerequisites in a
--     single transaction under a per-business advisory lock, freezes
--     issued_at + terms + signer + commercial revision, and reserves the
--     version from the shared per-business high-water mark (grants UNION
--     reservations, across every issuer incl. legacy clock-derived rows).
--   * Invalid/missing effective features, malformed bundles or a missing
--     lease are explicit 'source_invalid' refusals; a purchased bundle the
--     Bar cannot support is an explicit 'incompatible' refusal. Neither
--     ever publishes a subset.
--   * Unchanged terms replay the exact stored signed document; an exact
--     vendor-requested version keeps its semantics (replay or conflict).
--   * bar_entitlement_publish_finalize_v1 re-checks the frozen digest and
--     the current commercial revision under the same lock, inserts once,
--     and returns the stored winner on replay/conflict.
-- Additive: bar_entitlement_grants and the owner load RPC are unchanged;
-- base-only (zero-feature) paid licences remain valid grants.

create table if not exists public.bar_entitlement_grant_reservations (
  reservation_id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  version bigint not null check (version >= 1),
  features text[] not null default '{}'::text[],
  expires_at timestamptz,
  key_id text not null,
  issued_at timestamptz not null,
  commercial_revision text,
  terms_digest text not null,
  status text not null default 'reserved' check (status in ('reserved', 'finalized', 'abandoned')),
  grant_id uuid,
  created_at timestamptz not null default now(),
  finalized_at timestamptz,
  unique (business_id, version)
);

alter table public.bar_entitlement_grant_reservations enable row level security;
revoke all on table public.bar_entitlement_grant_reservations from public, anon, authenticated;
grant select, insert, update, delete on table public.bar_entitlement_grant_reservations to service_role;

create or replace function public.bar_entitlement_terms_digest_v1(
  p_business_id uuid, p_version bigint, p_features text[], p_expires_at timestamptz,
  p_key_id text, p_issued_at timestamptz, p_commercial_revision text
) returns text
language sql immutable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(
    'bar-entitlement-terms-v1|' || p_business_id::text || '|' || p_version::text || '|'
    || coalesce((select string_agg(f, ',' order by f) from unnest(coalesce(p_features, '{}'::text[])) as f), '') || '|'
    || coalesce(to_char(p_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), '') || '|'
    || p_key_id || '|'
    || to_char(p_issued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || '|'
    || coalesce(p_commercial_revision, '')
  , 'UTF8')), 'hex');
$$;

create or replace function public.bar_entitlement_commercial_revision_v1(p_decision jsonb)
returns text
language sql immutable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(
    'bar-entitlement-commercial-v1|'
    || coalesce(p_decision->>'source_license_id', '') || '|'
    || coalesce(p_decision->>'commercial_catalog_version', '') || '|'
    || coalesce(p_decision->>'expires_at', '') || '|'
    || coalesce(p_decision->>'offline_valid_until', '') || '|'
    || coalesce(p_decision->>'status', '') || '|'
    || coalesce(p_decision->>'product_id', '') || '|'
    || coalesce((
         select string_agg(k, ',' order by k) from jsonb_each(coalesce(p_decision->'effective_features', '{}'::jsonb)) e(k, v)
          where jsonb_typeof(e.v) = 'true'
       ), '')
  , 'UTF8')), 'hex');
$$;

-- Content identity of a stored signed document against frozen terms.
-- issued_at is deliberately excluded: the stored winner keeps its own.
create or replace function public.bar_entitlement_document_matches_v1(
  p_document jsonb, p_business_id uuid, p_version bigint, p_features text[],
  p_expires_at timestamptz, p_key_id text
) returns boolean
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_doc_features text[];
  v_doc_expires text := p_document->>'expires_at';
begin
  if jsonb_typeof(p_document) <> 'object'
     or jsonb_typeof(p_document->'features') <> 'array'
     or coalesce(p_document->>'business_id', '') <> p_business_id::text
     or coalesce(p_document->>'key_id', '') <> p_key_id
     or coalesce(p_document->>'version', '') !~ '^[0-9]{1,19}$'
     or (p_document->>'version')::bigint <> p_version
     or coalesce(p_document->>'issued_at', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}'
  then
    return false;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_document->'features') e where jsonb_typeof(e) <> 'string'
  ) then
    return false;
  end if;
  select coalesce(array_agg(f order by f), '{}'::text[])
    into v_doc_features
    from jsonb_array_elements_text(p_document->'features') as f;
  if v_doc_features is distinct from coalesce(p_features, '{}'::text[]) then
    return false;
  end if;
  if p_expires_at is null then
    return v_doc_expires is null;
  end if;
  if v_doc_expires is null or v_doc_expires !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}' then
    return false;
  end if;
  begin
    return v_doc_expires::timestamptz = p_expires_at;
  exception when others then
    return false;
  end;
end;
$$;

create or replace function public.bar_entitlement_publish_reserve_v1(
  p_business_id uuid,
  p_supported_features text[],
  p_requested_features text[],
  p_requested_version bigint,
  p_requested_expires_at timestamptz,
  p_key_id text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_decision jsonb;
  v_effective jsonb;
  v_effective_true text[] := '{}'::text[];
  v_catalog_version text;
  v_catalog_version_id uuid;
  v_features text[];
  v_expires_at timestamptz;
  v_revision text := null;
  v_lease_raw text;
  v_lease_at timestamptz;
  v_lease_ok boolean;
  v_granted text[] := '{}'::text[];
  v_unsupported text[];
  v_bundle record;
  v_included text[];
  v_required text[];
  v_key text;
  v_removed boolean;
  v_latest public.bar_entitlement_grants%rowtype;
  v_reservation public.bar_entitlement_grant_reservations%rowtype;
  v_version bigint;
  v_issued_at timestamptz;
  v_digest text;
begin
  if p_business_id is null or coalesce(btrim(p_key_id), '') = '' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  -- One publisher per business at a time, across every issuer path.
  perform pg_advisory_xact_lock(hashtextextended('bar_entitlement_grants:' || p_business_id::text, 0));

  if p_requested_features is not null then
    -- Explicit vendor issuance: exact version, exact features (base-only
    -- empty remains valid), frozen in the same reservation machinery.
    if p_requested_version is null or p_requested_version < 1 then
      return jsonb_build_object('outcome', 'invalid_request');
    end if;
    if exists (select 1 from unnest(p_requested_features) as f where coalesce(btrim(f), '') = '' or length(f) > 80) then
      return jsonb_build_object('outcome', 'invalid_request');
    end if;
    select coalesce(array_agg(distinct f order by f), '{}'::text[]) into v_features
      from unnest(p_requested_features) as f;
    v_expires_at := p_requested_expires_at;
    v_version := p_requested_version;
  else
    -- Automatic owner sync: resolve the whole commercial decision NOW,
    -- inside the lock, pinned to the decision's catalogue revision.
    if p_supported_features is null or cardinality(p_supported_features) = 0
       or cardinality(p_supported_features) > 500 then
      return jsonb_build_object('outcome', 'invalid_request');
    end if;
    v_decision := public.get_lodge_entitlement(p_business_id, 'hospitality-pos');
    if jsonb_typeof(v_decision) is distinct from 'object' then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if coalesce(v_decision->>'status', '') <> 'licensed' or coalesce(v_decision->>'expired', 'true') = 'true' then
      return jsonb_build_object('outcome', 'unavailable');
    end if;
    v_effective := v_decision->'effective_features';
    if jsonb_typeof(v_effective) <> 'object' then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if exists (select 1 from jsonb_each(v_effective) e where jsonb_typeof(e.value) not in ('true', 'false')) then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    select coalesce(array_agg(k order by k), '{}'::text[]) into v_effective_true
      from jsonb_each(v_effective) e where jsonb_typeof(e.value) = 'true';

    v_catalog_version := nullif(v_decision->>'commercial_catalog_version', '');
    select cv.id into v_catalog_version_id
      from public.commercial_catalog_versions cv
     where (v_catalog_version is not null and cv.version = v_catalog_version)
        or (v_catalog_version is null and cv.is_active)
     order by cv.is_active desc, cv.effective_at desc, cv.created_at desc
     limit 1;
    if v_catalog_version_id is null then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if (select count(*) from public.commercial_addon_prices b
         where b.product_id = 'hospitality-pos' and b.active
           and b.catalog_version_id = v_catalog_version_id) = 0 then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if exists (select 1 from public.commercial_addon_prices b
                where b.product_id = 'hospitality-pos' and b.active
                  and b.catalog_version_id = v_catalog_version_id
                  and (jsonb_typeof(b.included_features) <> 'array'
                       or jsonb_typeof(b.required_addon_keys) <> 'array')) then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if exists (select 1 from public.commercial_addon_prices b,
                        lateral jsonb_array_elements(b.included_features) e
                where b.product_id = 'hospitality-pos' and b.active
                  and b.catalog_version_id = v_catalog_version_id
                  and jsonb_typeof(e) <> 'string') then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    if exists (select 1 from public.commercial_addon_prices b,
                        lateral jsonb_array_elements(b.required_addon_keys) e
                where b.product_id = 'hospitality-pos' and b.active
                  and b.catalog_version_id = v_catalog_version_id
                  and jsonb_typeof(e) <> 'string') then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;

    -- Purchased = every included feature effectively assigned. A purchased
    -- bundle this Bar build does not support refuses the whole issuance:
    -- publishing the supported subset would silently downgrade the licence.
    select coalesce(array_agg(distinct b.addon_key order by b.addon_key), '{}'::text[])
      into v_unsupported
      from public.commercial_addon_prices b
     where b.product_id = 'hospitality-pos' and b.active
       and b.catalog_version_id = v_catalog_version_id
       and coalesce(b.addon_key, '') <> ''
       and jsonb_array_length(b.included_features) > 0
       and not exists (
             select 1 from jsonb_array_elements_text(b.included_features) f
              where not (f = any (v_effective_true)))
       and not (b.addon_key = any (p_supported_features));
    if cardinality(coalesce(v_unsupported, '{}'::text[])) > 0 then
      return jsonb_build_object('outcome', 'incompatible',
                                'unsupported_purchased_addons', to_jsonb(v_unsupported));
    end if;

    for v_bundle in
      select b.addon_key,
             coalesce((select array_agg(f order by f) from jsonb_array_elements_text(b.included_features) f), '{}'::text[]) as included
        from public.commercial_addon_prices b
       where b.product_id = 'hospitality-pos' and b.active
         and b.catalog_version_id = v_catalog_version_id
    loop
      if coalesce(v_bundle.addon_key, '') <> ''
         and v_bundle.addon_key = any (p_supported_features)
         and cardinality(v_bundle.included) > 0
         and not exists (select 1 from unnest(v_bundle.included) f where not (f = any (v_effective_true))) then
        v_granted := v_granted || v_bundle.addon_key;
      end if;
    end loop;
    -- Prerequisite closure over the issuable set (Accounting requires Stock).
    if cardinality(v_granted) > 0 then
    loop
      v_removed := false;
      foreach v_key in array v_granted loop
        select coalesce((select array_agg(f order by f) from jsonb_array_elements_text(b.required_addon_keys) f), '{}'::text[])
          into v_required
          from public.commercial_addon_prices b
         where b.product_id = 'hospitality-pos' and b.active
           and b.catalog_version_id = v_catalog_version_id and b.addon_key = v_key;
        if exists (select 1 from unnest(coalesce(v_required, '{}'::text[])) r where not (r = any (v_granted))) then
          v_granted := array_remove(v_granted, v_key);
          v_removed := true;
        end if;
      end loop;
      exit when not v_removed;
    end loop;
    end if;
    select coalesce(array_agg(distinct f order by f), '{}'::text[]) into v_features from unnest(v_granted) f;

    -- Lease: perpetual only from an explicit no-expiry decision. A dated
    -- licence with a missing/malformed lease fails closed.
    v_lease_raw := nullif(v_decision->>'offline_valid_until', '');
    v_lease_at := null;
    v_lease_ok := false;
    if v_lease_raw is not null then
      begin
        v_lease_at := v_lease_raw::timestamptz;
        v_lease_ok := true;
      exception when others then
        v_lease_ok := false;
      end;
    end if;
    if (v_decision->>'expires_at') is not null and not v_lease_ok then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
    v_expires_at := case when v_lease_ok then v_lease_at else null end;
    v_revision := public.bar_entitlement_commercial_revision_v1(v_decision);
  end if;

  -- Exact replay: unchanged terms return the stored signed document with
  -- its original issued_at; the same version with different content is a
  -- conflict, never an overwrite.
  if p_requested_features is not null then
    select * into v_latest from public.bar_entitlement_grants
     where business_id = p_business_id and version = v_version;
    if found then
      if public.bar_entitlement_document_matches_v1(v_latest.grant_document, p_business_id, v_version, v_features, v_expires_at, p_key_id) then
        return jsonb_build_object('outcome', 'replay', 'version', v_version,
                                  'grant_document', v_latest.grant_document);
      end if;
      return jsonb_build_object('outcome', 'conflict', 'version', v_version);
    end if;
  else
    select * into v_latest from public.bar_entitlement_grants
     where business_id = p_business_id order by version desc limit 1;
    if found and public.bar_entitlement_document_matches_v1(v_latest.grant_document, p_business_id, v_latest.version, v_features, v_expires_at, p_key_id) then
      return jsonb_build_object('outcome', 'replay', 'version', v_latest.version,
                                'grant_document', v_latest.grant_document);
    end if;
  end if;

  -- Explicit version already reserved with different terms: conflict,
  -- never a silent substitution of a different version.
  if p_requested_features is not null then
    select * into v_reservation from public.bar_entitlement_grant_reservations
     where business_id = p_business_id and version = v_version;
    if found and (v_reservation.status <> 'reserved'
                  or v_reservation.features is distinct from v_features
                  or v_reservation.expires_at is distinct from v_expires_at
                  or v_reservation.key_id <> p_key_id) then
      return jsonb_build_object('outcome', 'conflict', 'version', v_version);
    end if;
  end if;

  -- Resume an identical in-flight reservation (concurrent retry) instead
  -- of allocating a second version for the same terms.
  select * into v_reservation from public.bar_entitlement_grant_reservations
   where business_id = p_business_id and status = 'reserved'
     and features = v_features
     and expires_at is not distinct from v_expires_at
     and key_id = p_key_id
     and commercial_revision is not distinct from v_revision
     and (p_requested_features is null or version = v_version)
   order by version desc limit 1;
  if found then
    return jsonb_build_object(
      'outcome', 'reserved', 'version', v_reservation.version,
      'features', to_jsonb(v_reservation.features),
      'expires_at', case when v_reservation.expires_at is null then null
                         else to_char(v_reservation.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
      'issued_at', to_char(v_reservation.issued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'key_id', v_reservation.key_id, 'terms_digest', v_reservation.terms_digest);
  end if;

  if p_requested_features is null then
    select greatest(coalesce((select max(version) from public.bar_entitlement_grants where business_id = p_business_id), 0), coalesce((select max(version) from public.bar_entitlement_grant_reservations where business_id = p_business_id), 0)) + 1 into v_version;
    if v_version >= 9007199254740991 then
      return jsonb_build_object('outcome', 'source_invalid');
    end if;
  end if;

  v_issued_at := clock_timestamp();
  v_digest := public.bar_entitlement_terms_digest_v1(
    p_business_id, v_version, v_features, v_expires_at, p_key_id, v_issued_at, v_revision);
  insert into public.bar_entitlement_grant_reservations
    (business_id, version, features, expires_at, key_id, issued_at, commercial_revision, terms_digest)
  values
    (p_business_id, v_version, v_features, v_expires_at, p_key_id, v_issued_at, v_revision, v_digest);
  return jsonb_build_object(
    'outcome', 'reserved', 'version', v_version,
    'features', to_jsonb(v_features),
    'expires_at', case when v_expires_at is null then null
                       else to_char(v_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'issued_at', to_char(v_issued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'key_id', p_key_id, 'terms_digest', v_digest);
end;
$$;

create or replace function public.bar_entitlement_publish_finalize_v1(
  p_business_id uuid, p_version bigint, p_terms_digest text, p_key_id text,
  p_grant_document jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_reservation public.bar_entitlement_grant_reservations%rowtype;
  v_existing public.bar_entitlement_grants%rowtype;
  v_decision jsonb;
  v_grant_id uuid;
begin
  if p_business_id is null or p_version is null or p_version < 1
     or coalesce(btrim(p_terms_digest), '') = '' or coalesce(btrim(p_key_id), '') = ''
     or jsonb_typeof(p_grant_document) <> 'object' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bar_entitlement_grants:' || p_business_id::text, 0));

  select * into v_existing from public.bar_entitlement_grants
   where business_id = p_business_id and version = p_version;
  if found then
    if public.bar_entitlement_document_matches_v1(
         v_existing.grant_document, p_business_id, p_version,
         coalesce((select array_agg(f order by f) from jsonb_array_elements_text(coalesce(p_grant_document->'features', '[]'::jsonb)) f), '{}'::text[]),
         case when (p_grant_document->>'expires_at') is null then null
              else (p_grant_document->>'expires_at')::timestamptz end, p_key_id)
       and public.bar_entitlement_document_matches_v1(
         p_grant_document, p_business_id, p_version,
         coalesce((select array_agg(f order by f) from jsonb_array_elements_text(coalesce(v_existing.grant_document->'features', '[]'::jsonb)) f), '{}'::text[]),
         case when (v_existing.grant_document->>'expires_at') is null then null
              else (v_existing.grant_document->>'expires_at')::timestamptz end, p_key_id) then
      return jsonb_build_object('outcome', 'replayed', 'version', p_version,
                                'grant_document', v_existing.grant_document);
    end if;
    return jsonb_build_object('outcome', 'conflict', 'version', p_version);
  end if;

  select * into v_reservation from public.bar_entitlement_grant_reservations
   where business_id = p_business_id and version = p_version;
  if not found or v_reservation.status <> 'reserved' then
    return jsonb_build_object('outcome', 'reservation_missing', 'version', p_version);
  end if;
  if v_reservation.terms_digest <> p_terms_digest or v_reservation.key_id <> p_key_id then
    return jsonb_build_object('outcome', 'conflict', 'version', p_version);
  end if;
  if not public.bar_entitlement_document_matches_v1(
       p_grant_document, p_business_id, p_version, v_reservation.features,
       v_reservation.expires_at, p_key_id)
     or coalesce(p_grant_document->>'issued_at', '') <>
        to_char(v_reservation.issued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') then
    return jsonb_build_object('outcome', 'conflict', 'version', p_version);
  end if;

  -- Generation/revision re-check: the commercial decision that produced
  -- the frozen terms must still be the current decision.
  if v_reservation.commercial_revision is not null then
    v_decision := public.get_lodge_entitlement(p_business_id, 'hospitality-pos');
    if jsonb_typeof(v_decision) is distinct from 'object'
       or coalesce(v_decision->>'status', '') <> 'licensed'
       or coalesce(v_decision->>'expired', 'true') = 'true'
       or public.bar_entitlement_commercial_revision_v1(v_decision) is distinct from v_reservation.commercial_revision then
      return jsonb_build_object('outcome', 'revision_stale', 'version', p_version);
    end if;
  end if;

  insert into public.bar_entitlement_grants (business_id, version, key_id, grant_document)
  values (p_business_id, p_version, p_key_id, p_grant_document)
  on conflict (business_id, version) do nothing
  returning grant_id into v_grant_id;

  select * into v_existing from public.bar_entitlement_grants
   where business_id = p_business_id and version = p_version;
  if not found then
    return jsonb_build_object('outcome', 'publish_failed', 'version', p_version);
  end if;
  if not public.bar_entitlement_document_matches_v1(
       v_existing.grant_document, p_business_id, p_version, v_reservation.features,
       v_reservation.expires_at, p_key_id) then
    return jsonb_build_object('outcome', 'conflict', 'version', p_version);
  end if;
  update public.bar_entitlement_grant_reservations
     set status = 'finalized', grant_id = v_existing.grant_id, finalized_at = clock_timestamp()
   where reservation_id = v_reservation.reservation_id;
  return jsonb_build_object('outcome', 'published', 'version', p_version,
                            'grant_document', v_existing.grant_document);
end;
$$;

revoke all on function public.bar_entitlement_terms_digest_v1(uuid, bigint, text[], timestamptz, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.bar_entitlement_commercial_revision_v1(jsonb) from public, anon, authenticated;
revoke all on function public.bar_entitlement_document_matches_v1(jsonb, uuid, bigint, text[], timestamptz, text) from public, anon, authenticated;
revoke all on function public.bar_entitlement_publish_reserve_v1(uuid, text[], text[], bigint, timestamptz, text) from public, anon, authenticated;
revoke all on function public.bar_entitlement_publish_finalize_v1(uuid, bigint, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.bar_entitlement_publish_reserve_v1(uuid, text[], text[], bigint, timestamptz, text) to service_role;
grant execute on function public.bar_entitlement_publish_finalize_v1(uuid, bigint, text, text, jsonb) to service_role;

comment on function public.bar_entitlement_publish_reserve_v1(uuid, text[], text[], bigint, timestamptz, text) is
  '§5/RS15: resolves commercial terms in one locked transaction and reserves a frozen entitlement version. Service-role only; signing happens in the edge function over the frozen terms.';
comment on function public.bar_entitlement_publish_finalize_v1(uuid, bigint, text, text, jsonb) is
  '§5/RS15: revision-checked insert-once publication returning the stored winner. Service-role only.';
