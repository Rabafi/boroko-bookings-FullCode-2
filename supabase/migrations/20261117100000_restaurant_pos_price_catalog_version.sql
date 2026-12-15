-- Restaurant POS annual package price refresh.
--
-- A new immutable catalogue version keeps issued quotes and active licence
-- snapshots on their original prices. New quotes use this version after it is
-- applied. Copy every current package, add-on, entitlement, scope, active flag,
-- and dependency before changing only the three Restaurant package prices.

do $$
declare
  v_current public.commercial_catalog_versions%rowtype;
  v_new_id uuid;
  v_package_count integer;
  v_addon_count integer;
  v_entitlement_count integer;
  v_rows_copied integer;
begin
  select * into v_current
  from public.commercial_catalog_versions
  where is_active = true
  order by effective_at desc, created_at desc
  limit 1
  for update;

  if v_current.id is null then
    raise exception 'Cannot publish Restaurant prices without an active commercial catalogue';
  end if;
  if v_current.version = '2026-11-restaurant-pos-1' then
    raise exception 'Restaurant price catalogue version 2026-11-restaurant-pos-1 already exists and is active';
  end if;
  if exists (
    select 1 from public.commercial_catalog_versions
    where version = '2026-11-restaurant-pos-1'
  ) then
    raise exception 'Restaurant price catalogue version 2026-11-restaurant-pos-1 already exists';
  end if;

  select count(*) into v_package_count
  from public.commercial_package_prices
  where catalog_version_id = v_current.id;
  select count(*) into v_addon_count
  from public.commercial_addon_prices
  where catalog_version_id = v_current.id;
  select count(*) into v_entitlement_count
  from public.commercial_package_entitlements
  where catalog_version_id = v_current.id;

  if v_package_count = 0 then raise exception 'Active catalogue has no package rows'; end if;

  insert into public.commercial_catalog_versions (version, currency, is_active, effective_at)
  values ('2026-11-restaurant-pos-1', v_current.currency, false, clock_timestamp())
  returning id into v_new_id;

  insert into public.commercial_package_prices (
    catalog_version_id, product_id, commercial_package_key, display_name,
    internal_plan, billing_basis, price_bwp, included_features, excluded_features,
    upgrade_target, eligible_property_types, eligible_operating_profiles, sales_copy
  )
  select
    v_new_id, product_id, commercial_package_key, display_name,
    internal_plan, billing_basis, price_bwp, included_features, excluded_features,
    upgrade_target, eligible_property_types, eligible_operating_profiles, sales_copy
  from public.commercial_package_prices
  where catalog_version_id = v_current.id;
  get diagnostics v_rows_copied = row_count;
  if v_rows_copied <> v_package_count then
    raise exception 'Package rows copied from active catalogue %, expected %', v_rows_copied, v_package_count;
  end if;

  insert into public.commercial_addon_prices (
    catalog_version_id, product_id, addon_key, display_name, billing_basis,
    one_time_price_bwp, annual_price_bwp, eligible_property_types,
    eligible_operating_profiles, included_features, active, required_addon_keys
  )
  select
    v_new_id, product_id, addon_key, display_name, billing_basis,
    one_time_price_bwp, annual_price_bwp, eligible_property_types,
    eligible_operating_profiles, included_features, active, required_addon_keys
  from public.commercial_addon_prices
  where catalog_version_id = v_current.id;
  get diagnostics v_rows_copied = row_count;
  if v_rows_copied <> v_addon_count then
    raise exception 'Add-on rows copied from active catalogue %, expected %', v_rows_copied, v_addon_count;
  end if;

  insert into public.commercial_package_entitlements (
    catalog_version_id, product_id, commercial_package_key, feature_key, enabled
  )
  select v_new_id, product_id, commercial_package_key, feature_key, enabled
  from public.commercial_package_entitlements
  where catalog_version_id = v_current.id;
  get diagnostics v_rows_copied = row_count;
  if v_rows_copied <> v_entitlement_count then
    raise exception 'Package entitlements copied from active catalogue %, expected %', v_rows_copied, v_entitlement_count;
  end if;

  update public.commercial_package_prices
  set price_bwp = case commercial_package_key
    when 'restaurant_service' then 13999
    when 'restaurant_control' then 20999
    when 'restaurant_growth' then 25999
  end
  where catalog_version_id = v_new_id
    and product_id = 'hospitality-pos'
    and commercial_package_key in ('restaurant_service', 'restaurant_control', 'restaurant_growth');
  get diagnostics v_rows_copied = row_count;
  if v_rows_copied <> 3 then
    raise exception 'Expected to update exactly three Restaurant POS package prices, updated %', v_rows_copied;
  end if;

  if exists (
    select 1
    from (values
      ('restaurant_service', 13999::numeric),
      ('restaurant_control', 20999::numeric),
      ('restaurant_growth', 25999::numeric)
    ) as expected(package_key, price_bwp)
    left join public.commercial_package_prices actual
      on actual.catalog_version_id = v_new_id
     and actual.product_id = 'hospitality-pos'
     and actual.commercial_package_key = expected.package_key
     and actual.price_bwp = expected.price_bwp
    where actual.id is null
  ) then
    raise exception 'New Restaurant POS catalogue does not contain the approved annual prices';
  end if;

  update public.commercial_catalog_versions set is_active = false where is_active = true;
  update public.commercial_catalog_versions set is_active = true where id = v_new_id;
end;
$$;
