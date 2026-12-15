create table public.commercial_catalog_versions (
  id uuid primary key default gen_random_uuid(), version text not null unique,
  currency text not null default 'BWP', is_active boolean not null default false,
  effective_at timestamptz not null default now(), created_at timestamptz not null default now()
);
create table public.commercial_package_prices (
  id uuid primary key default gen_random_uuid(), catalog_version_id uuid not null references public.commercial_catalog_versions(id),
  product_id text not null, commercial_package_key text not null, display_name text not null, internal_plan text not null,
  billing_basis text not null, price_bwp numeric(14,2) not null, included_features jsonb not null default '[]',
  excluded_features jsonb not null default '[]', upgrade_target text, eligible_property_types text[] not null default '{}',
  eligible_operating_profiles text[] not null default '{}', sales_copy text not null default '', created_at timestamptz not null default now(),
  unique(catalog_version_id, product_id, commercial_package_key)
);
create table public.commercial_addon_prices (
  id uuid primary key default gen_random_uuid(), catalog_version_id uuid not null references public.commercial_catalog_versions(id),
  product_id text not null, addon_key text not null, display_name text not null, billing_basis text not null,
  one_time_price_bwp numeric(14,2) not null default 0, annual_price_bwp numeric(14,2), eligible_property_types text[] not null default '{}',
  eligible_operating_profiles text[] not null default '{}', included_features jsonb not null default '[]', active boolean not null default true,
  required_addon_keys text[] not null default '{}', created_at timestamptz not null default now(),
  unique(catalog_version_id, product_id, addon_key)
);
create table public.commercial_package_entitlements (
  id uuid primary key default gen_random_uuid(), catalog_version_id uuid not null references public.commercial_catalog_versions(id),
  product_id text not null, commercial_package_key text not null, feature_key text not null, enabled boolean not null default true,
  unique(catalog_version_id, product_id, commercial_package_key, feature_key)
);
insert into public.commercial_catalog_versions(id, version, currency, is_active, effective_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-10-test-old','BWP',true,'2026-10-01T00:00:00Z');
insert into public.commercial_package_prices(catalog_version_id,product_id,commercial_package_key,display_name,internal_plan,billing_basis,price_bwp,included_features,excluded_features,upgrade_target,eligible_property_types,eligible_operating_profiles,sales_copy)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',v.product_id,v.package_key,v.display_name,v.internal_plan,v.billing_basis,v.price,'[]','[]',null,v.property_types,v.profiles,'seeded disposable test row'
from (values
 ('lodge-camp','starter','Starter','Starter','annual_license',8999::numeric,array['guest_house']::text[],array[]::text[]),
 ('lodge-camp','standard','Standard','Standard','annual_license',12999::numeric,array['guest_house']::text[],array[]::text[]),
 ('lodge-camp','pro','Pro','Pro','annual_license',18999::numeric,array['guest_house']::text[],array[]::text[]),
 ('hotel','hotel_core','Hotel Core','Enterprise','initial_purchase',37998::numeric,array['hotel']::text[],array[]::text[]),
 ('hospitality-pos','bar_pos','Bar POS','Pro','annual_license',4500::numeric,array['bar']::text[],array['bar_only']::text[]),
 ('hospitality-pos','restaurant_service','Restaurant Service','Pro','annual_license',8999::numeric,array['restaurant']::text[],array['restaurant_bar']::text[]),
 ('hospitality-pos','restaurant_control','Restaurant Control','Pro','annual_license',12999::numeric,array['restaurant']::text[],array['restaurant_bar']::text[]),
 ('hospitality-pos','restaurant_growth','Restaurant Growth','Pro','annual_license',18999::numeric,array['restaurant']::text[],array['restaurant_bar']::text[])
) as v(product_id,package_key,display_name,internal_plan,billing_basis,price,property_types,profiles);
insert into public.commercial_addon_prices(catalog_version_id,product_id,addon_key,display_name,billing_basis,one_time_price_bwp,annual_price_bwp,eligible_property_types,eligible_operating_profiles,included_features,active,required_addon_keys)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','bar_stock_purchasing_pro','Stock & Purchasing Pro','annual_addon',0,2500,array['restaurant','bar'],array['bar_only'],'["inventory_advanced"]',true,'{}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','bar_accounting_workforce','Accounting & Workforce','annual_addon',0,3500,array['restaurant','bar'],array['bar_only'],'["restaurant_accounting"]',true,array['bar_stock_purchasing_pro']),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','bar_growth_multi_outlet','Growth & Multi-Outlet','annual_addon',0,2000,array['restaurant','bar'],array['bar_only'],'["multi_outlet_controls"]',true,'{}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','retired_hidden','Retired','annual_addon',0,100,array['bar'],array['bar_only'],'[]',false,'{}');
insert into public.commercial_package_entitlements(catalog_version_id,product_id,commercial_package_key,feature_key,enabled)
values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','bar_pos','pwa',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','hospitality-pos','bar_pos','owner_mobile_view',false),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','lodge-camp','starter','bookings',true),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','lodge-camp','starter','reports',false);
create table public.disposable_quote_fixture(commercial_catalog_version text not null, commercial_package_key text not null, saved_annual_amount numeric not null);
insert into public.disposable_quote_fixture values ('2026-10-test-old','restaurant_service',8999);
