-- Custodial (vendor-readable) escrow of the local Bar backup key.
-- The owner's verified Supabase account authorizes save/load; the vendor's
-- service role can read it by design. This deliberately removes the client
-- key ceremony: one account, no client-held recovery key.
create table if not exists public.bar_recovery_key_escrow (
  business_id uuid not null,
  authority_id uuid not null,
  authority_epoch bigint not null check (authority_epoch >= 0),
  auth_user_id uuid not null references auth.users(id) on delete restrict,
  key_material text not null check (length(key_material) between 16 and 4096),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (business_id, authority_id, authority_epoch)
);

alter table public.bar_recovery_key_escrow enable row level security;

revoke all on table public.bar_recovery_key_escrow from public, anon, authenticated;
grant select, insert, update, delete on table public.bar_recovery_key_escrow to service_role;

create or replace function public.bar_recovery_save_key_v1(
  p_business_id uuid, p_authority_id uuid, p_authority_epoch bigint, p_key_material text
) returns jsonb
language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_link public.bar_recovery_owner_links%rowtype;
begin
  if p_key_material is null or length(p_key_material) not between 16 and 4096 then
    raise exception 'A valid recovery key is required.' using errcode = '22023';
  end if;
  select * into v_link from public.bar_recovery_owner_links
   where business_id = p_business_id and auth_user_id = v_user_id;
  if not found or v_link.authority_id <> p_authority_id or v_link.authority_epoch > p_authority_epoch then
    raise exception 'The verified owner link does not cover this Bar authority.' using errcode = '42501';
  end if;
  insert into public.bar_recovery_key_escrow(business_id, authority_id, authority_epoch, auth_user_id, key_material)
  values (p_business_id, p_authority_id, p_authority_epoch, v_user_id, p_key_material)
  on conflict (business_id, authority_id, authority_epoch) do update
    set auth_user_id = excluded.auth_user_id, key_material = excluded.key_material, updated_at = now()
    where public.bar_recovery_key_escrow.auth_user_id = excluded.auth_user_id;
  if not found then
    raise exception 'The recovery key is already escrowed for a different owner.' using errcode = '42501';
  end if;
  return jsonb_build_object('saved', true, 'business_id', p_business_id,
    'authority_id', p_authority_id, 'authority_epoch', p_authority_epoch);
end;
$$;

create or replace function public.bar_recovery_load_key_v1(
  p_business_id uuid, p_authority_id uuid, p_authority_epoch bigint
) returns text
language plpgsql security definer set search_path = public, auth, pg_temp as $$
declare
  v_user_id uuid := public.bar_recovery_assert_verified_user_v1();
  v_link public.bar_recovery_owner_links%rowtype;
  v_key text;
begin
  select * into v_link from public.bar_recovery_owner_links
   where business_id = p_business_id and auth_user_id = v_user_id;
  if not found or v_link.authority_id <> p_authority_id or v_link.authority_epoch > p_authority_epoch then
    raise exception 'The verified owner link does not cover this Bar authority.' using errcode = '42501';
  end if;
  select key_material into v_key from public.bar_recovery_key_escrow
   where business_id = p_business_id and authority_id = p_authority_id
     and authority_epoch = p_authority_epoch and auth_user_id = v_user_id;
  return v_key;
end;
$$;

revoke all on function public.bar_recovery_save_key_v1(uuid, uuid, bigint, text) from public, anon;
revoke all on function public.bar_recovery_load_key_v1(uuid, uuid, bigint) from public, anon;
grant execute on function public.bar_recovery_save_key_v1(uuid, uuid, bigint, text) to authenticated;
grant execute on function public.bar_recovery_load_key_v1(uuid, uuid, bigint) to authenticated;

comment on table public.bar_recovery_key_escrow is
  'Owner-authorized, vendor-readable escrow of a Bar backup key for custodial recovery. Never exposed to anon.';
