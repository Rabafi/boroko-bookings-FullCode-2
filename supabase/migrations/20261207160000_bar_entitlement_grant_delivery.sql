-- Vendor-published, signed entitlement grants for automatic Bar licence
-- delivery. The Bar fetches its own grant with its verified owner session and
-- activates it through the existing signed-grant verification. Additive.
create table if not exists public.bar_entitlement_grants (
  grant_id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  authority_id uuid,
  authority_epoch bigint,
  version bigint not null check (version >= 1),
  key_id text not null,
  grant_document jsonb not null,
  published_at timestamptz not null default now(),
  unique (business_id, version)
);

create index if not exists bar_entitlement_grants_business_idx
  on public.bar_entitlement_grants(business_id, version desc);

alter table public.bar_entitlement_grants enable row level security;
revoke all on table public.bar_entitlement_grants from public, anon, authenticated;
grant select, insert, update, delete on table public.bar_entitlement_grants to service_role;

create or replace function public.bar_recovery_load_entitlement_v1(
  p_business_id uuid, p_authority_id uuid, p_authority_epoch bigint
) returns jsonb
language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_link public.bar_recovery_owner_links%rowtype;
  v_grant jsonb;
begin
  select * into v_link from public.bar_recovery_owner_links
   where business_id = p_business_id and auth_user_id = v_user_id;
  if not found or v_link.authority_id <> p_authority_id or v_link.authority_epoch > p_authority_epoch then
    raise exception 'The verified owner link does not cover this Bar authority.' using errcode = '42501';
  end if;
  -- The signed grant is business-scoped and survives a replacement epoch.
  select grant_document into v_grant from public.bar_entitlement_grants
   where business_id = p_business_id order by version desc limit 1;
  return v_grant;
end;
$$;

revoke all on function public.bar_recovery_load_entitlement_v1(uuid, uuid, bigint) from public, anon;
grant execute on function public.bar_recovery_load_entitlement_v1(uuid, uuid, bigint) to authenticated;

comment on table public.bar_entitlement_grants is
  'Vendor-signed Bar entitlement grants. Bars read only their own grant through the owner-link RPC; signatures are verified locally.';
