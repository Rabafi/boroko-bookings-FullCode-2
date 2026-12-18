-- §3/V02 completion (2026-12-18): current-link revalidation in the v2
-- licence-delivery wrappers (successor to 20261214122000; neither is
-- deployed yet, so the weaker finalize signature is dropped outright).
--
--   * reserve_v2 revalidates the CURRENT owner link (business + authority
--     generation) under the per-business advisory lock before binding or
--     replaying any delivery. A rotated/revoked link refuses with
--     owner_link_mismatch even when the delivery_id/digest replay exactly;
--     the stored grant/reservation is retained untouched — only
--     re-delivery is refused, and the receiver maps the outcome to
--     entitlement_delivery_stale so the device mints a new attempt.
--   * finalize_v2 additionally binds the authenticated device and the
--     authority generation: the delivery row must match the caller's
--     device/authority/epoch, and the current owner link must still match,
--     before the v1 finalize runs. The previous seven-parameter signature
--     (no device/authority binding) is dropped.
-- Service-role only (the edge function is the sole caller).

create or replace function public.bar_entitlement_delivery_reserve_v2(
  p_delivery_id uuid,
  p_request_digest text,
  p_device_id uuid,
  p_business_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_supported_features text[],
  p_key_id text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_delivery public.bar_entitlement_deliveries%rowtype;
  v_reservation public.bar_entitlement_grant_reservations%rowtype;
  v_grant public.bar_entitlement_grants%rowtype;
  v_result jsonb;
begin
  if p_delivery_id is null or p_device_id is null or p_business_id is null
     or p_authority_id is null or p_authority_epoch is null or p_authority_epoch < 0
     or coalesce(p_request_digest, '') !~ '^[0-9a-f]{64}$'
     or coalesce(btrim(p_key_id), '') = '' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bar_entitlement_grants:' || p_business_id::text, 0));

  -- Current-link revalidation: binding and replay both require the exact
  -- authority generation the owner account is linked to RIGHT NOW.
  if not exists (
    select 1 from public.bar_recovery_owner_links l
     where l.business_id = p_business_id
       and l.authority_id = p_authority_id
       and l.authority_epoch = p_authority_epoch
  ) then
    return jsonb_build_object('outcome', 'owner_link_mismatch',
                              'delivery_id', p_delivery_id,
                              'request_digest', lower(p_request_digest));
  end if;

  select * into v_delivery from public.bar_entitlement_deliveries
   where delivery_id = p_delivery_id for update;
  if found then
    if v_delivery.business_id <> p_business_id
       or v_delivery.authority_id <> p_authority_id
       or v_delivery.authority_epoch <> p_authority_epoch
       or v_delivery.device_id <> p_device_id
       or v_delivery.request_digest <> lower(p_request_digest) then
      return jsonb_build_object('outcome', 'delivery_conflict',
                                'delivery_id', p_delivery_id,
                                'request_digest', lower(p_request_digest));
    end if;
    -- Same delivery, same intent: replay its bound reservation/grant.
    if v_delivery.version is not null then
      select * into v_grant from public.bar_entitlement_grants
       where business_id = p_business_id and version = v_delivery.version;
      if found then
        return jsonb_build_object('outcome', 'replay', 'version', v_delivery.version,
                                  'grant_document', v_grant.grant_document,
                                  'delivery_id', p_delivery_id,
                                  'request_digest', v_delivery.request_digest,
                                  'terms_digest', v_delivery.terms_digest);
      end if;
      select * into v_reservation from public.bar_entitlement_grant_reservations
       where business_id = p_business_id and version = v_delivery.version and status = 'reserved';
      if found then
        return jsonb_build_object(
          'outcome', 'reserved', 'version', v_reservation.version,
          'features', to_jsonb(v_reservation.features),
          'expires_at', case when v_reservation.expires_at is null then null
                             else to_char(v_reservation.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
          'issued_at', to_char(v_reservation.issued_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'key_id', v_reservation.key_id, 'terms_digest', v_reservation.terms_digest,
          'delivery_id', p_delivery_id, 'request_digest', v_delivery.request_digest);
      end if;
    end if;
    return jsonb_build_object('outcome', 'delivery_conflict',
                              'delivery_id', p_delivery_id,
                              'request_digest', lower(p_request_digest));
  end if;

  -- New delivery: resolve + reserve terms via the v1 machinery (same lock
  -- already held; reserve_v1 re-acquires it re-entrantly per transaction).
  v_result := public.bar_entitlement_publish_reserve_v1(
    p_business_id, p_supported_features, null, null, null, p_key_id);
  if coalesce(v_result->>'outcome', '') not in ('reserved', 'replay') then
    -- Refusals bind nothing: no delivery row is created for an unissued intent.
    return v_result || jsonb_build_object(
      'delivery_id', p_delivery_id, 'request_digest', lower(p_request_digest));
  end if;

  insert into public.bar_entitlement_deliveries
    (delivery_id, business_id, authority_id, authority_epoch, device_id,
     request_digest, terms_digest, version, status)
  values
    (p_delivery_id, p_business_id, p_authority_id, p_authority_epoch, p_device_id,
     lower(p_request_digest),
     case when coalesce(v_result->>'outcome', '') = 'reserved' then v_result->>'terms_digest' else null end,
     (v_result->>'version')::bigint,
     case when coalesce(v_result->>'outcome', '') = 'replay' then 'finalized' else 'reserved' end)
  on conflict (delivery_id) do nothing
  returning * into v_delivery;
  if not found then
    select * into v_delivery from public.bar_entitlement_deliveries
     where delivery_id = p_delivery_id for update;
    if v_delivery.business_id <> p_business_id
       or v_delivery.authority_id <> p_authority_id
       or v_delivery.authority_epoch <> p_authority_epoch
       or v_delivery.device_id <> p_device_id
       or v_delivery.request_digest <> lower(p_request_digest) then
      return jsonb_build_object('outcome', 'delivery_conflict',
                                'delivery_id', p_delivery_id,
                                'request_digest', lower(p_request_digest));
    end if;
  end if;
  return v_result || jsonb_build_object(
    'delivery_id', p_delivery_id,
    'request_digest', lower(p_request_digest),
    'terms_digest', coalesce(v_result->>'terms_digest', v_delivery.terms_digest));
end;
$$;

drop function if exists public.bar_entitlement_delivery_finalize_v2(uuid, text, uuid, bigint, text, text, jsonb);

create or replace function public.bar_entitlement_delivery_finalize_v2(
  p_delivery_id uuid,
  p_request_digest text,
  p_device_id uuid,
  p_authority_id uuid,
  p_authority_epoch bigint,
  p_business_id uuid,
  p_version bigint,
  p_terms_digest text,
  p_key_id text,
  p_grant_document jsonb
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_delivery public.bar_entitlement_deliveries%rowtype;
  v_result jsonb;
begin
  if p_delivery_id is null or p_device_id is null or p_authority_id is null
     or p_authority_epoch is null or p_authority_epoch < 0
     or p_business_id is null or p_version is null or p_version < 1
     or coalesce(p_request_digest, '') !~ '^[0-9a-f]{64}$'
     or coalesce(btrim(p_terms_digest), '') = '' or coalesce(btrim(p_key_id), '') = ''
     or jsonb_typeof(p_grant_document) <> 'object' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bar_entitlement_grants:' || p_business_id::text, 0));

  select * into v_delivery from public.bar_entitlement_deliveries
   where delivery_id = p_delivery_id for update;
  if not found then
    return jsonb_build_object('outcome', 'delivery_missing',
                              'delivery_id', p_delivery_id,
                              'request_digest', lower(p_request_digest));
  end if;
  if v_delivery.business_id <> p_business_id
     or v_delivery.device_id <> p_device_id
     or v_delivery.authority_id <> p_authority_id
     or v_delivery.authority_epoch <> p_authority_epoch
     or v_delivery.request_digest <> lower(p_request_digest)
     or (v_delivery.version is not null and v_delivery.version <> p_version)
     or (v_delivery.terms_digest is not null and v_delivery.terms_digest <> p_terms_digest) then
    return jsonb_build_object('outcome', 'delivery_conflict',
                              'delivery_id', p_delivery_id,
                              'request_digest', lower(p_request_digest));
  end if;
  -- Finalize-time current-link revalidation: the generation the delivery
  -- was reserved under must still be the owner's linked generation.
  if not exists (
    select 1 from public.bar_recovery_owner_links l
     where l.business_id = p_business_id
       and l.authority_id = p_authority_id
       and l.authority_epoch = p_authority_epoch
  ) then
    return jsonb_build_object('outcome', 'owner_link_mismatch',
                              'delivery_id', p_delivery_id,
                              'request_digest', lower(p_request_digest));
  end if;

  v_result := public.bar_entitlement_publish_finalize_v1(
    p_business_id, p_version, p_terms_digest, p_key_id, p_grant_document);
  if coalesce(v_result->>'outcome', '') in ('published', 'replayed') then
    update public.bar_entitlement_deliveries
       set status = 'finalized', version = p_version,
           terms_digest = coalesce(terms_digest, p_terms_digest),
           finalized_at = coalesce(finalized_at, clock_timestamp())
     where delivery_id = p_delivery_id;
  end if;
  return v_result || jsonb_build_object(
    'delivery_id', p_delivery_id,
    'request_digest', lower(p_request_digest),
    'terms_digest', p_terms_digest);
end;
$$;

revoke all on function public.bar_entitlement_delivery_reserve_v2(uuid, text, uuid, uuid, uuid, bigint, text[], text) from public, anon, authenticated;
revoke all on function public.bar_entitlement_delivery_finalize_v2(uuid, text, uuid, uuid, uuid, bigint, uuid, bigint, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.bar_entitlement_delivery_reserve_v2(uuid, text, uuid, uuid, uuid, bigint, text[], text) to service_role;
grant execute on function public.bar_entitlement_delivery_finalize_v2(uuid, text, uuid, uuid, uuid, bigint, uuid, bigint, text, text, jsonb) to service_role;

comment on function public.bar_entitlement_delivery_reserve_v2(uuid, text, uuid, uuid, uuid, bigint, text[], text) is
  '§3/V02 (20261215133000): binds one stable licence delivery identity to the frozen reservation, revalidating the CURRENT owner link/generation under lock before binding or replay. Same delivery + changed scope/digest is a delivery_conflict; rotated/revoked link is owner_link_mismatch. Service-role only.';
comment on function public.bar_entitlement_delivery_finalize_v2(uuid, text, uuid, uuid, uuid, bigint, uuid, bigint, text, text, jsonb) is
  '§3/V02 (20261215133000): finalize binds delivery_id + request_digest + device + authority generation and revalidates the current owner link before the v1 insert-once finalize. Service-role only.';
