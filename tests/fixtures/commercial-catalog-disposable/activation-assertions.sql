do $$
declare
  old_result jsonb;
  new_result jsonb;
  old_snapshot numeric;
  new_snapshot numeric;
  old_catalog text;
  new_catalog text;
  current_price numeric;
  old_request_status text;
  new_request_status text;
begin
  old_result := public.activate_subscription_request(
    '11111111-1111-4111-8111-111111111111', 'disposable-test',
    '{"license_id":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","lodge_id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","product_id":"hospitality-pos"}'::jsonb);
  new_result := public.activate_subscription_request(
    '22222222-2222-4222-8222-222222222222', 'disposable-test',
    '{"license_id":"ffffffff-ffff-4fff-8fff-ffffffffffff","lodge_id":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","product_id":"hospitality-pos"}'::jsonb);
  if coalesce((old_result->>'success')::boolean, false) is not true then raise exception 'old quote activation failed: %', old_result; end if;
  if coalesce((new_result->>'success')::boolean, false) is not true then raise exception 'new quote activation failed: %', new_result; end if;
  select (commercial_pricing_snapshot->'totals'->>'recurring_annual')::numeric, commercial_catalog_version into old_snapshot, old_catalog from public.licenses where id='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  select (commercial_pricing_snapshot->'totals'->>'recurring_annual')::numeric, commercial_catalog_version into new_snapshot, new_catalog from public.licenses where id='ffffffff-ffff-4fff-8fff-ffffffffffff';
  select price_bwp into current_price from public.commercial_package_prices where catalog_version_id=(select id from public.commercial_catalog_versions where version='2026-11-restaurant-pos-1') and product_id='hospitality-pos' and commercial_package_key='restaurant_service';
  select status into old_request_status from public.subscription_package_requests where id='11111111-1111-4111-8111-111111111111';
  select status into new_request_status from public.subscription_package_requests where id='22222222-2222-4222-8222-222222222222';
  if old_snapshot <> 8999 or old_catalog <> '2026-10-test-old' or old_request_status <> 'activated' then raise exception 'old issued quote was not preserved: snapshot %, catalog %, status %', old_snapshot, old_catalog, old_request_status; end if;
  if new_snapshot <> 13999 or new_catalog <> '2026-11-restaurant-pos-1' or current_price <> 13999 or new_request_status <> 'activated' then raise exception 'new quote did not use new price: snapshot %, catalog %, current %, status %', new_snapshot, new_catalog, current_price, new_request_status; end if;
  raise notice 'PASS: old quote remained % BWP under %, new quote activated at % BWP under %; package catalogue price % BWP', old_snapshot, old_catalog, new_snapshot, new_catalog, current_price;
end $$;
