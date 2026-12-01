-- Authenticated replacement-device discovery and exact signed restore-point
-- provenance. This migration is source-only until separately approved/deployed.

create or replace function public.bar_recovery_list_owned_bars_v1()
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_rows jsonb;
begin
  with linked_scopes as (
    select l.business_id, l.authority_id, r.authority_epoch,
      l.authority_public_key_b64, l.authority_key_fingerprint
    from public.bar_recovery_owner_links l
    join public.bar_recovery_receipts r on r.business_id=l.business_id
      and r.authority_id=l.authority_id and r.auth_user_id=v_user_id
      and r.authority_epoch>=l.authority_epoch
    join public.bar_recovery_upload_sessions s on s.upload_session_id=r.upload_session_id
      and s.auth_user_id=v_user_id and s.status='verified'
      and s.authority_id=r.authority_id and s.authority_epoch=r.authority_epoch
      and s.manifest_sha256=r.manifest_sha256
    where l.auth_user_id=v_user_id
    group by l.business_id,l.authority_id,r.authority_epoch,
      l.authority_public_key_b64,l.authority_key_fingerprint
  ), scopes as (
    select business_id,authority_id,authority_epoch,authority_public_key_b64,authority_key_fingerprint
      from linked_scopes
    union all
    select l.business_id,l.authority_id,l.authority_epoch,
      l.authority_public_key_b64,l.authority_key_fingerprint
    from public.bar_recovery_owner_links l
    where l.auth_user_id=v_user_id and not exists (
      select 1 from linked_scopes s where s.business_id=l.business_id and s.authority_id=l.authority_id
    )
  ), summaries as (
    select s.business_id,s.authority_id,s.authority_epoch,
      max(r.recoverable_at) as last_recoverable_at,
      count(r.receipt_id)::integer as restore_point_count,
      s.authority_public_key_b64,s.authority_key_fingerprint
    from scopes s
    left join public.bar_recovery_receipts r on r.business_id=s.business_id
      and r.authority_id=s.authority_id and r.authority_epoch=s.authority_epoch
      and r.auth_user_id=v_user_id
    left join public.bar_recovery_upload_sessions us on us.upload_session_id=r.upload_session_id
      and us.auth_user_id=v_user_id and us.status='verified'
      and us.authority_id=r.authority_id and us.authority_epoch=r.authority_epoch
      and us.manifest_sha256=r.manifest_sha256
    where r.receipt_id is null or us.upload_session_id is not null
    group by s.business_id,s.authority_id,s.authority_epoch,
      s.authority_public_key_b64,s.authority_key_fingerprint
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'business_id',business_id,
      'authority_id',authority_id,
      'authority_epoch',authority_epoch,
      'last_recoverable_at',last_recoverable_at,
      'restore_point_count',restore_point_count,
      'authority_public_key_b64',authority_public_key_b64,
      'authority_key_fingerprint',authority_key_fingerprint
    ) order by last_recoverable_at desc nulls last,business_id,authority_id,authority_epoch desc),'[]'::jsonb)
    into v_rows from summaries;
  return jsonb_build_object('bars',v_rows);
end; $$;
revoke all on function public.bar_recovery_list_owned_bars_v1() from public,anon;
grant execute on function public.bar_recovery_list_owned_bars_v1() to authenticated;

create or replace function public.bar_recovery_list_restore_points_v1(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint
)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_link public.bar_recovery_owner_links%rowtype;
  v_rows jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links
    where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found or p_authority_epoch<v_link.authority_epoch then
    raise exception 'Recovery owner or authority scope is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'receipt',r.acknowledgement,
      'manifest',r.manifest,
      'manifest_signature_b64',s.manifest_signature_b64
    ) order by r.recoverable_at desc,r.acknowledged_at desc),'[]'::jsonb)
    into v_rows
    from public.bar_recovery_receipts r
    join public.bar_recovery_upload_sessions s on s.upload_session_id=r.upload_session_id
      and s.auth_user_id=v_user_id and s.status='verified'
      and s.business_id=r.business_id and s.authority_id=r.authority_id
      and s.authority_epoch=r.authority_epoch and s.manifest_sha256=r.manifest_sha256
    where r.business_id=p_business_id and r.authority_id=p_authority_id
      and r.authority_epoch=p_authority_epoch and r.auth_user_id=v_user_id;
  return jsonb_build_object('restore_points',v_rows);
end; $$;
revoke all on function public.bar_recovery_list_restore_points_v1(uuid,uuid,bigint) from public,anon;
grant execute on function public.bar_recovery_list_restore_points_v1(uuid,uuid,bigint) to authenticated;

create or replace function public.bar_recovery_get_restore_point_v1(
  p_business_id uuid,p_authority_id uuid,p_authority_epoch bigint,p_package_id uuid
)
returns jsonb language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_link public.bar_recovery_owner_links%rowtype;
  v_receipt public.bar_recovery_receipts%rowtype;
  v_session public.bar_recovery_upload_sessions%rowtype;
  v_objects jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links
    where business_id=p_business_id and authority_id=p_authority_id and auth_user_id=v_user_id;
  if not found or p_authority_epoch<v_link.authority_epoch then
    raise exception 'Recovery owner or authority scope is unavailable.' using errcode='42501';
  end if;
  select * into v_receipt from public.bar_recovery_receipts
    where business_id=p_business_id and authority_id=p_authority_id
      and authority_epoch=p_authority_epoch and package_id=p_package_id and auth_user_id=v_user_id;
  if not found then raise exception 'Verified restore point is unavailable.' using errcode='42501'; end if;
  select * into v_session from public.bar_recovery_upload_sessions
    where upload_session_id=v_receipt.upload_session_id and business_id=v_receipt.business_id
      and authority_id=v_receipt.authority_id and authority_epoch=v_receipt.authority_epoch
      and package_id=v_receipt.package_id and auth_user_id=v_user_id
      and status='verified' and manifest_sha256=v_receipt.manifest_sha256;
  if not found then raise exception 'Verified restore signature provenance is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'object_id',object_id,'object_name',object_name,'bytes',expected_bytes,'sha256',expected_sha256
    ) order by object_id),'[]'::jsonb)
    into v_objects from public.bar_recovery_upload_objects
    where upload_session_id=v_session.upload_session_id and verified_at is not null;
  return jsonb_build_object(
    'receipt',v_receipt.acknowledgement,
    'manifest',v_receipt.manifest,
    'manifest_signature_b64',v_session.manifest_signature_b64,
    'objects',v_objects
  );
end; $$;
revoke all on function public.bar_recovery_get_restore_point_v1(uuid,uuid,bigint,uuid) from public,anon;
grant execute on function public.bar_recovery_get_restore_point_v1(uuid,uuid,bigint,uuid) to authenticated;
