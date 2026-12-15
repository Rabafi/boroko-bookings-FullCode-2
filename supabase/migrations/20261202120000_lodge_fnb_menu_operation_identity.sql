-- Lodge F&B menu save identity (2026-12-02)
-- ---------------------------------------------------------------------------
-- A menu create used to be identified only by its payload. If the server
-- committed the row but the response was lost (timeout, renderer reload,
-- dropped IPC), the operator's retry created a second item. Disabling the
-- button or matching names is not an authoritative guard: the retry may come
-- from a different renderer instance or from offline replay.
--
-- create_pos_menu_item now accepts an optional stable operation key. When the
-- key is present the first result is stored in restaurant_catalog_operations
-- (the same envelope already used by the atomic Bar product save and the
-- offline menu update) and every later call with the same key returns that
-- recorded result instead of inserting again. A different payload under the
-- same key fails closed. Callers without a key keep the previous behaviour.
--
-- update_pos_menu_item is also corrected so a narrow availability payload
-- ({"is_available": false}) cannot erase an unrelated barcode. That makes the
-- safe availability toggle used by the Lodge Menu possible.

begin;

create or replace function public.create_pos_menu_item(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lodge_id uuid := nullif(payload->>'lodge_id', '')::uuid;
  v_outlet_id uuid := nullif(payload->>'outlet_id', '')::uuid;
  v_inventory_item_id uuid := nullif(payload->>'inventory_item_id', '')::uuid;
  v_name text := btrim(coalesce(payload->>'name', ''));
  v_category text := coalesce(nullif(btrim(payload->>'category'), ''), 'Other');
  v_method text := lower(coalesce(nullif(payload->>'stock_method', ''), case when v_inventory_item_id is null then 'recipe' else 'direct' end));
  v_station_id uuid := nullif(payload->>'kitchen_station_id', '')::uuid;
  v_operation_key text := nullif(btrim(coalesce(payload->>'operation_key', payload->>'idempotency_key', '')), '');
  -- The client-generated row id and the key itself are transport details, not
  -- business fields. Excluding them lets a true retry match while a changed
  -- name, price, stock link, or outlet still fails closed under the same key.
  v_payload_hash text := encode(digest((payload - 'id' - 'operation_key' - 'idempotency_key')::text, 'sha256'), 'hex');
  v_existing public.restaurant_catalog_operations%rowtype;
  v_actor uuid;
  v_result jsonb;
  v_id uuid;
  v_available boolean;
begin
  if v_lodge_id is null or v_name = '' then return jsonb_build_object('success', false, 'error', 'lodge_id and name are required.'); end if;
  perform public.app_require_lodge_role(v_lodge_id, array['manager', 'admin', 'super_admin']);

  if v_operation_key is not null then
    if length(v_operation_key) < 8 or length(v_operation_key) > 128 then
      return jsonb_build_object('success', false, 'error', 'A stable menu save retry key must be 8 to 128 characters.');
    end if;
    v_actor := public.app_current_user_id();
    if v_actor is null then
      return jsonb_build_object('success', false, 'error', 'Your staff session could not be verified. Sign in again before saving the menu item.');
    end if;
    -- Serialise concurrent retries of the same save before reading the record.
    perform pg_advisory_xact_lock(hashtextextended('pos-menu-create:' || v_lodge_id::text || ':' || v_operation_key, 0));
    select * into v_existing
      from public.restaurant_catalog_operations
     where lodge_id = v_lodge_id
       and operation_key = v_operation_key
     for update;
    if found then
      if v_existing.payload_hash is distinct from v_payload_hash then
        raise exception 'Menu save operation key was already used with a different payload' using errcode = '23505';
      end if;
      return v_existing.result || jsonb_build_object('replayed', true);
    end if;
  end if;

  if public.restaurant_menu_category_requires_recipe(v_category) then v_method := 'recipe'; end if;
  if v_method not in ('direct', 'recipe', 'non_stock') then return jsonb_build_object('success', false, 'error', 'Choose packaged/direct stock, recipe, or non-stock service.'); end if;
  if v_method = 'direct' and v_inventory_item_id is null then return jsonb_build_object('success', false, 'error', 'A packaged item needs a direct stock link before it can be sold.'); end if;
  if v_method <> 'direct' then v_inventory_item_id := null; end if;
  if v_inventory_item_id is not null and not exists (select 1 from public.inventory_items ii where ii.id = v_inventory_item_id and ii.lodge_id = v_lodge_id and (v_outlet_id is null or ii.outlet_id is null or ii.outlet_id = v_outlet_id)) then return jsonb_build_object('success', false, 'error', 'The selected stock item does not belong to this restaurant or outlet.'); end if;
  if v_station_id is not null and not exists (select 1 from public.pos_kitchen_stations s where s.id = v_station_id and s.lodge_id = v_lodge_id and s.enabled = true and (s.outlet_id is null or s.outlet_id = v_outlet_id)) then return jsonb_build_object('success', false, 'error', 'Station is disabled or does not serve this outlet.'); end if;
  v_available := case when v_method = 'recipe' then false when v_method = 'direct' then true else coalesce((payload->>'is_available')::boolean, true) end;
  insert into public.pos_menu_items (lodge_id, name, category, price, is_available, barcode, stock_method, inventory_item_id, depletion_qty, outlet_id, dietary_flags, prep_time_minutes, is_popular, kitchen_station_id)
  values (v_lodge_id, v_name, v_category, coalesce((payload->>'price')::numeric, 0), v_available, nullif(payload->>'barcode', ''), v_method, v_inventory_item_id, case when v_method = 'direct' then coalesce(nullif(payload->>'depletion_qty', '')::numeric, 1) else null end, v_outlet_id, coalesce(payload->'dietary_flags', '[]'::jsonb), coalesce((payload->>'prep_time_minutes')::integer, 0), coalesce((payload->>'is_popular')::boolean, false), v_station_id)
  returning id into v_id;

  v_result := jsonb_build_object(
    'success', true,
    'id', v_id,
    'stock_method', v_method,
    'recipe_required', v_method = 'recipe',
    'operation_key', v_operation_key,
    'replayed', false
  );
  if v_operation_key is not null then
    insert into public.restaurant_catalog_operations (lodge_id, operation_key, payload_hash, result, created_by)
    values (v_lodge_id, v_operation_key, v_payload_hash, v_result, v_actor);
  end if;
  return v_result;
end;
$$;

create or replace function public.update_pos_menu_item(p_id uuid, p_lodge_id uuid, payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_existing public.pos_menu_items%rowtype;
  v_inventory_item_id uuid;
  v_outlet_id uuid;
  v_station_id uuid;
  v_category text;
  v_method text;
  v_available boolean;
  v_has_recipe boolean;
begin
  perform public.app_require_lodge_role(p_lodge_id, array['manager', 'admin', 'super_admin']);
  select * into v_existing from public.pos_menu_items where id = p_id and lodge_id = p_lodge_id for update;
  if not found then return jsonb_build_object('success', false, 'error', 'Menu item not found.'); end if;
  v_category := coalesce(nullif(btrim(payload->>'category'), ''), v_existing.category);
  v_method := lower(coalesce(nullif(payload->>'stock_method', ''), v_existing.stock_method, case when v_existing.inventory_item_id is null then 'recipe' else 'direct' end));
  if public.restaurant_menu_category_requires_recipe(v_category) then v_method := 'recipe'; end if;
  v_inventory_item_id := case when payload ? 'inventory_item_id' then nullif(payload->>'inventory_item_id', '')::uuid else v_existing.inventory_item_id end;
  v_outlet_id := case when payload ? 'outlet_id' then nullif(payload->>'outlet_id', '')::uuid else v_existing.outlet_id end;
  v_station_id := case when payload ? 'kitchen_station_id' then nullif(payload->>'kitchen_station_id', '')::uuid else v_existing.kitchen_station_id end;
  v_has_recipe := public._pos_menu_item_has_stock_recipe(p_lodge_id, p_id);
  if v_method not in ('direct', 'recipe', 'non_stock') then return jsonb_build_object('success', false, 'error', 'Choose packaged/direct stock, recipe, or non-stock service.'); end if;
  if v_method = 'direct' and v_inventory_item_id is null then return jsonb_build_object('success', false, 'error', 'A packaged item needs a direct stock link before it can be sold.'); end if;
  if v_method = 'direct' and v_has_recipe then return jsonb_build_object('success', false, 'error', 'Remove the recipe before changing this item to direct stock.'); end if;
  if v_method = 'non_stock' and v_has_recipe then return jsonb_build_object('success', false, 'error', 'Remove the recipe before changing this item to a non-stock service.'); end if;
  if v_method <> 'direct' then v_inventory_item_id := null; end if;
  if v_inventory_item_id is not null and not exists (select 1 from public.inventory_items ii where ii.id = v_inventory_item_id and ii.lodge_id = p_lodge_id and (v_outlet_id is null or ii.outlet_id is null or ii.outlet_id = v_outlet_id)) then return jsonb_build_object('success', false, 'error', 'The selected stock item does not belong to this restaurant or outlet.'); end if;
  if v_station_id is not null and not exists (select 1 from public.pos_kitchen_stations s where s.id = v_station_id and s.lodge_id = p_lodge_id and s.enabled = true and (s.outlet_id is null or s.outlet_id = v_outlet_id)) then return jsonb_build_object('success', false, 'error', 'Station is disabled or does not serve this outlet.'); end if;
  v_available := case when v_method = 'recipe' then v_has_recipe when v_method = 'direct' then coalesce((payload->>'is_available')::boolean, v_existing.is_available) else coalesce((payload->>'is_available')::boolean, v_existing.is_available) end;
  update public.pos_menu_items set
    name = coalesce(nullif(payload->>'name', ''), name),
    category = v_category,
    price = coalesce((payload->>'price')::numeric, price),
    is_available = v_available,
    -- A partial payload must not erase fields it did not send.
    barcode = case when payload ? 'barcode' then payload->>'barcode' else barcode end,
    stock_method = v_method,
    inventory_item_id = v_inventory_item_id,
    depletion_qty = case
      when v_method <> 'direct' then null
      when payload ? 'depletion_qty' then coalesce(nullif(payload->>'depletion_qty', '')::numeric, 1)
      else depletion_qty
    end,
    outlet_id = v_outlet_id,
    dietary_flags = coalesce(payload->'dietary_flags', dietary_flags),
    prep_time_minutes = coalesce((payload->>'prep_time_minutes')::integer, prep_time_minutes),
    is_popular = coalesce((payload->>'is_popular')::boolean, is_popular),
    kitchen_station_id = v_station_id,
    updated_at = now()
  where id = p_id and lodge_id = p_lodge_id;
  return jsonb_build_object('success', true, 'recipe_required', v_method = 'recipe' and not v_has_recipe);
end;
$$;

revoke all on function public.create_pos_menu_item(jsonb) from public;
grant execute on function public.create_pos_menu_item(jsonb) to authenticated, service_role;
revoke all on function public.update_pos_menu_item(uuid, uuid, jsonb) from public;
grant execute on function public.update_pos_menu_item(uuid, uuid, jsonb) to authenticated, service_role;

commit;
