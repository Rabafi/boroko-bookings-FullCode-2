-- A legacy Bar-only commercial package can coexist with a generic restaurant
-- property_type. Do not advertise those businesses as cloud POS memberships.
-- The actual login path also checks the selected tenant's authoritative
-- settings; this membership filter prevents a misleading chooser entry.

create or replace function public._desktop_membership_is_bar_local(p_settings jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_profile jsonb := p_settings->'operating_profile';
  v_profile_text text;
  v_alias text;
  v_fields text[];
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    return true;
  end if;

  if jsonb_typeof(v_profile) = 'string' then
    v_profile_text := p_settings->>'operating_profile';
    v_alias := lower(regexp_replace(btrim(coalesce(v_profile_text, '')), '[[:space:]-]+', '_', 'g'));
    if v_alias in ('bar', 'bar_only', 'bar_pos') then
      return true;
    end if;
    if v_alias in ('', 'restaurant', 'restaurant_bar', 'restaurant_only', 'mixed') then
      v_profile := '{}'::jsonb;
    else
    begin
      v_profile := nullif(v_profile_text, '')::jsonb;
    exception when others then
      -- An unparseable profile is not sufficient evidence for cloud POS.
      return true;
    end;
    end if;
  end if;

  v_fields := array[
    p_settings->>'property_type', p_settings->>'business_type',
    p_settings->>'hospitality_mode', p_settings->>'operating_mode',
    p_settings->>'product_id', p_settings->>'product_family',
    p_settings->>'product_family_id', p_settings->>'product_key',
    p_settings->>'commercial_package_key', p_settings->>'package_key',
    v_profile->>'hospitality_mode', v_profile->>'operating_mode',
    v_profile->>'product_id', v_profile->>'product_family',
    v_profile->>'product_family_id', v_profile->>'product_key',
    v_profile->>'commercial_package_key', v_profile->>'package_key'
  ];

  return exists (
    select 1
    from unnest(v_fields) as candidate(value)
    where lower(regexp_replace(btrim(coalesce(candidate.value, '')), '[[:space:]-]+', '_', 'g'))
      in ('bar', 'bar_only', 'bar_pos')
  );
end;
$$;

revoke all on function public._desktop_membership_is_bar_local(jsonb) from public, anon, authenticated;

create or replace function public.list_desktop_product_memberships(p_product_id text)
returns table (
  lodge_id uuid,
  lodge_display_name text,
  property_type text,
  product_family text,
  role text
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := public.app_authenticated_email();
  v_product text := lower(btrim(coalesce(p_product_id, '')));
begin
  if v_email is null then
    return;
  end if;

  if v_product not in ('lodge-camp', 'hotel', 'hospitality-pos') then
    raise exception 'Unsupported Boroko product.' using errcode = '22023';
  end if;

  return query
  select
    u.lodge_id,
    coalesce(s.lodge_name, s.company_name, 'Unnamed company') as lodge_display_name,
    public.normalize_settings_property_type(coalesce(s.property_type, s.business_type, 'lodge')) as property_type,
    public.resolve_product_family(coalesce(s.property_type, s.business_type, 'lodge')) as product_family,
    lower(btrim(u.role)) as role
  from public.users u
  join public.settings s on s.lodge_id = u.lodge_id
  where lower(btrim(u.email)) = v_email
    and coalesce(s.deleted, false) = false
    and public.resolve_product_family(coalesce(s.property_type, s.business_type, 'lodge')) = v_product
    and (
      v_product <> 'hospitality-pos'
      or (
        public.normalize_settings_property_type(coalesce(s.property_type, s.business_type, 'lodge')) = 'restaurant'
        and not public._desktop_membership_is_bar_local(to_jsonb(s))
      )
    )
  order by lodge_display_name, u.lodge_id;
end;
$$;

grant execute on function public.list_desktop_product_memberships(text) to authenticated, service_role;
