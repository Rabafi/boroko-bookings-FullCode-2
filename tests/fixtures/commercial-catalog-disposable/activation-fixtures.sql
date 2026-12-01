create table public.subscription_package_requests (
  id uuid primary key, status text not null, lodge_id uuid, existing_license_id uuid,
  product_id text, commercial_package_key text, commercial_catalog_version text,
  canonical_pricing_snapshot jsonb, requested_addons jsonb default '[]',
  activated_at timestamptz, activated_by text, activation_payload jsonb, updated_at timestamptz default now()
);
create table public.licenses (
  id uuid primary key, lodge_id uuid not null, business_type text, subscription_plan text,
  product_id text, commercial_package_key text, commercial_catalog_version text,
  commercial_pricing_snapshot jsonb, payment_status text, is_active boolean default false,
  activated_at timestamptz, subscription_state text, next_due_date date, expires_at date,
  grace_period_days integer default 7
);
create table public.settings(lodge_id uuid, property_type text);
create table public.lodge_features(
  lodge_id uuid not null, feature_name text not null, enabled boolean, reason text,
  granted_at timestamptz, updated_at timestamptz, primary key(lodge_id,feature_name)
);
create table public.activation_audit_log(
  license_id uuid, lodge_id uuid, action text, previous_plan text, new_plan text,
  previous_addons jsonb, new_addons jsonb, effective_features jsonb,
  activated_by text, activation_reason text, related_request_id uuid
);
create function public._commercial_addon_dependency_error(text,jsonb,uuid default null)
returns text language sql as $$ select null::text $$;
create function public._subscription_state(text,date,date,boolean,integer)
returns text language sql as $$ select $1 $$;
insert into public.subscription_package_requests(id,status,lodge_id,existing_license_id,product_id,commercial_package_key,commercial_catalog_version,canonical_pricing_snapshot,requested_addons)
values
 ('11111111-1111-4111-8111-111111111111','approved','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc','hospitality-pos','restaurant_service','2026-10-test-old','{"catalog_version":"2026-10-test-old","totals":{"recurring_annual":8999},"selection":{"selected_addon_keys":[]}}','[]'),
 ('22222222-2222-4222-8222-222222222222','approved','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','ffffffff-ffff-4fff-8fff-ffffffffffff','hospitality-pos','restaurant_service','2026-11-restaurant-pos-1','{"catalog_version":"2026-11-restaurant-pos-1","totals":{"recurring_annual":13999},"selection":{"selected_addon_keys":[]}}','[]');
insert into public.licenses(id,lodge_id,business_type,subscription_plan,product_id,payment_status,is_active,grace_period_days)
values
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','restaurant','Starter','hospitality-pos','trial',false,7),
 ('ffffffff-ffff-4fff-8fff-ffffffffffff','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','restaurant','Starter','hospitality-pos','trial',false,7);
insert into public.settings(lodge_id,property_type) values
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','restaurant'),
 ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','restaurant');
