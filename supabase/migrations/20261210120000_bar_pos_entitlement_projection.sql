-- POS entitlement projection + unified trial/paid eligibility (additive).
--
-- 1. get_lodge_entitlement: hospitality-pos now merges enabled, unexpired
--    lodge_features assignment rows (written by admin_assign_commercial_subscription
--    for selected add-ons) into the effective feature set, with explicit
--    product overrides still applied last. Previously POS decisions combined
--    only the base package map, so an ordinary paid Accounting/Stock
--    assignment arrived at the Bar receiver as base-only. POS merges are
--    pinned to the licence's catalogue revision (known POS feature keys only).
-- Local trial/paid eligibility unification lives in the bar-local chain
-- migration 0213_unified_trial_paid_eligibility.sql (separate schema).

create or replace function public.get_lodge_entitlement(
  p_lodge_id uuid,
  p_product_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_settings public.settings%rowtype;
  v_license public.licenses%rowtype;
  v_overrides jsonb := '{}'::jsonb;
  v_override_snapshot jsonb := '{}'::jsonb;
  v_trial_end timestamptz;
  v_days_left integer;
  v_expired boolean;
  v_plan text;
  v_payment_status text;
  v_subscription_state text;
  v_access_allowed boolean;
  v_grace_days integer;
  v_lease_days integer;
  v_grace_ends_at timestamptz;
  v_offline_valid_until timestamptz;
  v_product text := nullif(lower(btrim(coalesce(p_product_id, ''))), '');
  v_effective_features jsonb;
  v_package_features jsonb := '{}'::jsonb;
  v_catalog_version_id uuid;
  v_effective_limits jsonb;
  v_base_limits jsonb;
begin
  if v_product is not null and not public._commercial_valid_product(v_product) then
    return jsonb_build_object('success', false, 'error', 'Unknown commercial product');
  end if;

  select * into v_settings
    from public.settings s
   where s.lodge_id = p_lodge_id
     and coalesce(s.deleted, false) = false
    order by s.updated_at desc nulls last, s.created_at desc nulls last
    limit 1;

  select * into v_license
    from public.licenses l
   where l.lodge_id = p_lodge_id
     and coalesce(l.is_active, true) = true
     and (
       v_product is null
       or coalesce(nullif(lower(btrim(l.product_id)), ''), 'lodge-camp') = v_product
     )
    order by
      case public._subscription_state(l.payment_status, l.next_due_date, l.expires_at, l.is_active, l.grace_period_days)
        when 'active' then 0 when 'grace_period' then 1 when 'suspended' then 2
        when 'expired' then 3 when 'cancelled' then 4 else 5
      end,
      l.expires_at desc nulls last,
      l.issued_at desc nulls last
    limit 1;

  if v_license.id is not null then
    v_plan := public._normalize_subscription_plan(v_license.subscription_plan);
    v_payment_status := lower(coalesce(v_license.payment_status, 'active'));
    v_grace_days := greatest(coalesce(v_license.grace_period_days, 7), 0);
    -- Bar-only lodges keep a 365-day offline lease (owner-approved Beyond 30);
    -- every other product stays capped at 30 days.
    if coalesce(v_settings.operating_profile->>'hospitality_mode', '') = 'bar_only' then
      v_lease_days := greatest(least(coalesce(v_license.offline_lease_days, 7), 365), 1);
    else
      v_lease_days := greatest(least(coalesce(v_license.offline_lease_days, 7), 30), 1);
    end if;
    v_subscription_state := public._subscription_state(v_payment_status, v_license.next_due_date, v_license.expires_at, v_license.is_active, v_grace_days);
    v_access_allowed := public._subscription_access_allowed(v_subscription_state);
    v_grace_ends_at := case when v_license.next_due_date is null then null else (v_license.next_due_date + v_grace_days)::timestamptz + interval '1 day' end;
    v_offline_valid_until := public._offline_valid_until(v_subscription_state, v_license.expires_at, v_license.next_due_date, v_grace_days, v_lease_days);
    v_product := coalesce(nullif(lower(btrim(v_license.product_id)), ''), 'lodge-camp');
    select cv.id into v_catalog_version_id
      from public.commercial_catalog_versions cv
     where (v_license.commercial_catalog_version is not null and cv.version = v_license.commercial_catalog_version)
        or (v_license.commercial_catalog_version is null and cv.is_active = true)
     order by cv.is_active desc, cv.effective_at desc, cv.created_at desc
     limit 1;
    -- Lodge/Camp keeps its historical lodge_features path. Hospitality-POS
    -- also merges assigned lodge_features rows: the assignment writer
    -- projects selected add-on features there (20260923000001), and the POS
    -- package map alone would silently drop paid add-ons. Explicit product
    -- overrides still apply last via _commercial_active_override_snapshot.
    -- POS rows are pinned to this licence assignment's catalogue revision:
    -- only feature keys the POS catalogue knows at that revision may merge,
    -- so stale or non-POS lodge-level flags cannot leak into a POS decision.
    if v_product in ('lodge-camp', 'hospitality-pos') then
      select coalesce(jsonb_object_agg(lf.feature_name, lf.enabled), '{}'::jsonb)
        into v_overrides
        from public.lodge_features lf
       where lf.lodge_id = p_lodge_id
         and (lf.expires_at is null or lf.expires_at > now())
         and (
           v_product = 'lodge-camp'
           or v_catalog_version_id is null
           or lf.feature_name in (
             select distinct feature_key from (
               select jsonb_array_elements_text(
                        case when jsonb_typeof(package_price.included_features) = 'array'
                             then package_price.included_features else '[]'::jsonb end
                      ) as feature_key
                 from public.commercial_package_prices package_price
                where package_price.catalog_version_id = v_catalog_version_id
                  and package_price.product_id = v_product
               union
               select e.feature_key
                 from public.commercial_package_entitlements e
                where e.catalog_version_id = v_catalog_version_id
                  and e.product_id = v_product
               union
               select jsonb_array_elements_text(
                        case when jsonb_typeof(addon_price.included_features) = 'array'
                             then addon_price.included_features else '[]'::jsonb end
                      ) as feature_key
                 from public.commercial_addon_prices addon_price
                where addon_price.catalog_version_id = v_catalog_version_id
                  and addon_price.product_id = v_product
             ) known(feature_key)
           )
         );
    end if;
    select coalesce((
             select jsonb_object_agg(feature.feature_key, true)
               from public.commercial_package_prices package_price
              cross join lateral jsonb_array_elements_text(
                case when jsonb_typeof(package_price.included_features) = 'array'
                     then package_price.included_features else '[]'::jsonb end
              ) feature(feature_key)
              where package_price.catalog_version_id = v_catalog_version_id
                and package_price.product_id = v_product
                and package_price.commercial_package_key = v_license.commercial_package_key
           ), '{}'::jsonb)
           || coalesce((
             select jsonb_object_agg(e.feature_key, e.enabled)
               from public.commercial_package_entitlements e
              where e.catalog_version_id = v_catalog_version_id
                and e.product_id = v_product
                and e.commercial_package_key = v_license.commercial_package_key
           ), '{}'::jsonb)
      into v_package_features;
    v_override_snapshot := public._commercial_active_override_snapshot(p_lodge_id, v_product);
    v_base_limits := public._commercial_base_limits(v_product, v_plan);
    v_effective_limits := case when v_access_allowed then v_base_limits || coalesce(v_override_snapshot->'limits', '{}'::jsonb) else '{}'::jsonb end;
    v_effective_features := case
      when v_access_allowed then
        -- Lodge retains the historical plan baseline.  Hotel may use the
        -- Enterprise baseline only when an older licence has no package map;
        -- POS has no plan-limit fallback and must remain package-scoped.
        case when v_product = 'lodge-camp'
                   or (v_product = 'hotel' and v_package_features = '{}'::jsonb)
             then public._license_plan_features(v_plan, false, false)
             else '{}'::jsonb end
        || coalesce(v_package_features, '{}'::jsonb)
        || coalesce(v_overrides, '{}'::jsonb)
        || coalesce(v_override_snapshot->'features', '{}'::jsonb)
      else public._license_plan_features(v_plan, false, true)
    end;

    return jsonb_build_object(
      'lodge_id', p_lodge_id,
      'status', case when v_access_allowed then 'licensed' else 'expired' end,
      'daysLeft', null,
      'expired', not v_access_allowed,
      'plan', v_plan,
      'product_id', v_product,
      'commercial_package_key', v_license.commercial_package_key,
      'commercial_catalog_version', v_license.commercial_catalog_version,
      'commercial_pricing_snapshot', v_license.commercial_pricing_snapshot,
      'plan_version_code', coalesce(v_license.plan_version_code, '2026.04'),
      'payment_status', v_payment_status,
      'subscription_state', v_subscription_state,
      'monthly_fee', coalesce(v_license.monthly_fee, 0),
      'currency', v_license.currency,
      'next_due_date', v_license.next_due_date,
      'expires_at', v_license.expires_at,
      'grace_period_days', v_grace_days,
      'grace_period_ends_at', v_grace_ends_at,
      'offline_lease_days', v_lease_days,
      'offline_valid_until', v_offline_valid_until,
      'source_license_id', v_license.id,
      'lodge_name', coalesce(v_license.lodge_name, v_settings.lodge_name, v_settings.company_name),
      'base_limits', v_base_limits,
      'effective_limits', v_effective_limits,
      'commercial_overrides', v_override_snapshot,
      'effective_features', v_effective_features
    );
  end if;

  v_trial_end := coalesce(v_settings.trial_started_at, now()) + interval '30 days';
  if v_settings.trial_started_at is null then
    v_days_left := 30;
    v_expired := false;
  else
    v_days_left := greatest(0, ceil(extract(epoch from (v_trial_end - now())) / 86400.0))::integer;
    v_expired := v_days_left <= 0;
  end if;
  return jsonb_build_object(
    'lodge_id', p_lodge_id,
    'status', case when v_expired then 'expired' else 'trial' end,
    'daysLeft', v_days_left,
    'expired', v_expired,
    'plan', case when v_expired then null else 'Trial' end,
    'product_id', v_product,
    'commercial_package_key', null,
    'commercial_catalog_version', null,
    'commercial_pricing_snapshot', null,
    'plan_version_code', 'trial',
    'payment_status', case when v_expired then 'expired' else 'trial' end,
    'monthly_fee', 0,
    'currency', null,
    'next_due_date', null,
    'expires_at', case when v_expired then v_trial_end else null end,
    'grace_period_days', 0,
    'grace_period_ends_at', null,
    'offline_lease_days', 30,
    'offline_valid_until', least(v_trial_end, now() + interval '30 days'),
    'source_license_id', null,
    'lodge_name', coalesce(v_settings.lodge_name, v_settings.company_name),
    'base_limits', '{}'::jsonb,
    'effective_limits', '{}'::jsonb,
    'commercial_overrides', case when v_product is null then '{}'::jsonb else public._commercial_active_override_snapshot(p_lodge_id, v_product) end,
    'effective_features', public._license_plan_features('Pro', true, v_expired)
  );
end;
$$;
