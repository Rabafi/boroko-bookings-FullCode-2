do $$
declare
  v_old uuid;
  v_new uuid;
  v_price numeric;
  v_row_count integer;
begin
  select id into v_old from public.commercial_catalog_versions where version = '2026-10-test-old';
  select id into v_new from public.commercial_catalog_versions where version = '2026-11-restaurant-pos-1';
  if v_old is null or v_new is null then raise exception 'Expected old and new catalog versions'; end if;
  if (select is_active from public.commercial_catalog_versions where id = v_old) then raise exception 'Old catalogue must be inactive'; end if;
  if not (select is_active from public.commercial_catalog_versions where id = v_new) then raise exception 'New catalogue must be active'; end if;

  select count(*) into v_row_count from public.commercial_package_prices where catalog_version_id = v_old;
  if v_row_count <> (select count(*) from public.commercial_package_prices where catalog_version_id = v_new) then
    raise exception 'Package row count changed during catalogue copy';
  end if;
  if exists (
    select product_id, commercial_package_key, display_name, internal_plan, billing_basis,
      included_features, excluded_features, upgrade_target, eligible_property_types,
      eligible_operating_profiles, sales_copy
    from public.commercial_package_prices where catalog_version_id = v_old
    except
    select product_id, commercial_package_key, display_name, internal_plan, billing_basis,
      included_features, excluded_features, upgrade_target, eligible_property_types,
      eligible_operating_profiles, sales_copy
    from public.commercial_package_prices where catalog_version_id = v_new
  ) or exists (
    select product_id, commercial_package_key, display_name, internal_plan, billing_basis,
      included_features, excluded_features, upgrade_target, eligible_property_types,
      eligible_operating_profiles, sales_copy
    from public.commercial_package_prices where catalog_version_id = v_new
    except
    select product_id, commercial_package_key, display_name, internal_plan, billing_basis,
      included_features, excluded_features, upgrade_target, eligible_property_types,
      eligible_operating_profiles, sales_copy
    from public.commercial_package_prices where catalog_version_id = v_old
  ) then raise exception 'Package contract fields changed during catalogue copy'; end if;

  if exists (
    select product_id, addon_key, display_name, billing_basis, one_time_price_bwp,
      annual_price_bwp, eligible_property_types, eligible_operating_profiles,
      included_features, active, required_addon_keys
    from public.commercial_addon_prices where catalog_version_id = v_old
    except
    select product_id, addon_key, display_name, billing_basis, one_time_price_bwp,
      annual_price_bwp, eligible_property_types, eligible_operating_profiles,
      included_features, active, required_addon_keys
    from public.commercial_addon_prices where catalog_version_id = v_new
  ) or exists (
    select product_id, addon_key, display_name, billing_basis, one_time_price_bwp,
      annual_price_bwp, eligible_property_types, eligible_operating_profiles,
      included_features, active, required_addon_keys
    from public.commercial_addon_prices where catalog_version_id = v_new
    except
    select product_id, addon_key, display_name, billing_basis, one_time_price_bwp,
      annual_price_bwp, eligible_property_types, eligible_operating_profiles,
      included_features, active, required_addon_keys
    from public.commercial_addon_prices where catalog_version_id = v_old
  ) then raise exception 'Add-on scopes, activity, or dependencies changed during catalogue copy'; end if;

  if exists (
    select product_id, commercial_package_key, feature_key, enabled
    from public.commercial_package_entitlements where catalog_version_id = v_old
    except
    select product_id, commercial_package_key, feature_key, enabled
    from public.commercial_package_entitlements where catalog_version_id = v_new
  ) or exists (
    select product_id, commercial_package_key, feature_key, enabled
    from public.commercial_package_entitlements where catalog_version_id = v_new
    except
    select product_id, commercial_package_key, feature_key, enabled
    from public.commercial_package_entitlements where catalog_version_id = v_old
  ) then raise exception 'Package entitlements changed during catalogue copy'; end if;

  if exists (
    select 1 from (values
      ('restaurant_service', 13999::numeric),
      ('restaurant_control', 20999::numeric),
      ('restaurant_growth', 25999::numeric)
    ) expected(package_key, price)
    left join public.commercial_package_prices actual
      on actual.catalog_version_id = v_new and actual.product_id = 'hospitality-pos'
      and actual.commercial_package_key = expected.package_key and actual.price_bwp = expected.price
    where actual.id is null
  ) then raise exception 'Restaurant prices do not match the approved amounts'; end if;

  if exists (
    select old.product_id, old.commercial_package_key
    from public.commercial_package_prices old
    join public.commercial_package_prices new
      on new.catalog_version_id = v_new and new.product_id = old.product_id
      and new.commercial_package_key = old.commercial_package_key
    where old.catalog_version_id = v_old
      and not (old.product_id = 'hospitality-pos' and old.commercial_package_key in
        ('restaurant_service', 'restaurant_control', 'restaurant_growth'))
      and old.price_bwp <> new.price_bwp
  ) then raise exception 'A non-Restaurant catalogue price changed'; end if;

  select price_bwp into v_price from public.commercial_package_prices
  where catalog_version_id = v_old and product_id = 'hospitality-pos' and commercial_package_key = 'restaurant_service';
  if v_price <> 8999 then raise exception 'The old catalogue price changed: %', v_price; end if;
  if not exists (select 1 from public.disposable_quote_fixture
    where commercial_catalog_version = '2026-10-test-old'
      and commercial_package_key = 'restaurant_service' and saved_annual_amount = 8999) then
    raise exception 'The synthetic issued quote changed during catalogue migration';
  end if;

  raise notice 'PASS: catalogue copied all package, add-on and entitlement fields; only Restaurant prices changed; old quote stayed at 8999 BWP';
end $$;
