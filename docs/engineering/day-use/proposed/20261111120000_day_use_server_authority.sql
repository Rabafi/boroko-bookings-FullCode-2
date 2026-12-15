-- =============================================================================
-- DRAFT PROPOSAL — NOT APPLIED, NOT VERIFIED AGAINST A LIVE DATABASE
-- =============================================================================
--
-- Addressed audit: docs/engineering/day-use/AUDIT_2026-11-11.md
--   F01  Day Use privileged RPCs lack caller authorization
--   F02  The entry-update RPC is not granted to the desktop's session role
--   F06  Availability is a non-atomic estimate; status changes bypass it
--   F07  Stock mutation and removal are not a complete inventory contract
--   F08  Stable-key claims do not cover the whole operation
--
-- WHY THIS FILE IS NOT IN supabase/migrations/
--   It has not been applied to any environment. It was executed against one
--   nonce-named local PostgreSQL 17.6 disposable fixture on 2026-11-12 (see
--   docs/engineering/day-use/luna-followup-evidence-2026-11-12/). That does
--   not qualify it for a live lodge. Before it becomes a migration it must be:
--     1. reviewed by a database owner;
--     2. independently reviewed and the disposable acceptance rerun;
--     3. verified with the concurrency, replay and conservation cases listed
--        at the bottom of this file;
--     4. moved into supabase/migrations/ with the next timestamp.
--
-- The desktop application-session client calls these RPCs as the `anon` role
-- with the `x-boroko-session` header, exactly like the Bar POS surface
-- (supabase/migrations/20260818100000_bar_pos_tab_anon_session_grants.sql).
-- Every function below therefore resolves the lodge and the role from the
-- session, never from the payload.
--
-- =============================================================================

begin;

-- Exact receipts also cover updates and deletes, where the source row may be
-- overwritten or removed before an offline retry arrives.
create table if not exists public.day_use_create_receipts (
  lodge_id uuid not null,
  entry_id uuid not null,
  request_hash text not null,
  result jsonb not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (lodge_id, entry_id)
);
alter table public.day_use_create_receipts enable row level security;
revoke all on public.day_use_create_receipts from public, anon, authenticated;

create table if not exists public.day_use_operation_receipts (
  lodge_id uuid not null,
  operation text not null check (operation in ('update', 'delete')),
  operation_key text not null,
  request_hash text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (lodge_id, operation, operation_key)
);
alter table public.day_use_operation_receipts enable row level security;
revoke all on public.day_use_operation_receipts from public, anon, authenticated;

-- =============================================================================
-- 1. Session-scoped lodge and role guard (F01)
-- =============================================================================

-- The lodge always comes from the signed-in session. A payload may never
-- select a different lodge, and a caller without a session may never write.
create or replace function public.app_day_use_require_lodge(
  p_lodge_id uuid,
  p_allowed_roles text[] default array['admin'::text, 'manager'::text, 'receptionist'::text, 'front_desk'::text]
)
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_session_lodge uuid := public.app_current_lodge_id();
  v_role text := lower(coalesce(public.app_current_role(), ''));
begin
  if public.app_is_service_role() then
    return;
  end if;

  if v_session_lodge is null then
    raise exception 'Day Use requires a signed-in lodge session.'
      using errcode = '42501';
  end if;

  if p_lodge_id is null or p_lodge_id <> v_session_lodge then
    raise exception 'Access denied for this lodge.'
      using errcode = '42501';
  end if;

  if not public.app_lodge_access(p_lodge_id) then
    raise exception 'Access denied for this lodge.'
      using errcode = '42501';
  end if;

  if coalesce(array_length(p_allowed_roles, 1), 0) > 0
     and not (v_role = any (select lower(value) from unnest(p_allowed_roles) as value)) then
    raise exception 'This session is not allowed to perform that action.'
      using errcode = '42501';
  end if;
end;
$$;

-- =============================================================================
-- 2. Deterministic slot identity and lock (F06)
-- =============================================================================

-- Locking the existing booking rows does not protect an empty slot, so the
-- slot is locked by a deterministic advisory key instead. Two terminals that
-- book the same activity and time slot serialise on the same key even when
-- the slot has no rows yet.
create or replace function public.app_day_use_slot_lock_key(
  p_lodge_id uuid,
  p_template_key text,
  p_template_name text,
  p_start_time text
)
returns text
language sql
immutable
as $$
  select 'dayuse:'
    || coalesce(p_lodge_id::text, '')
    || ':'
    || coalesce(
         nullif(lower(btrim(coalesce(p_template_key, ''))), ''),
         nullif(lower(btrim(coalesce(p_template_name, ''))), ''),
         'unnamed'
       )
    || ':'
    || coalesce(nullif(btrim(coalesce(p_start_time, '')), ''), 'any');
$$;

-- The saved activity for a lodge, matched by key and then by name. The saved
-- configuration is the only authority for the rules; a caller-supplied rule
-- snapshot is never trusted.
create or replace function public.app_day_use_resolve_template(
  p_lodge_id uuid,
  p_template_key text,
  p_template_name text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_templates jsonb;
  v_template jsonb;
  v_key text := nullif(lower(btrim(coalesce(p_template_key, ''))), '');
  v_name text := nullif(lower(btrim(coalesce(p_template_name, ''))), '');
begin
  select coalesce(templates, '[]'::jsonb)
    into v_templates
    from public.day_use_config
   where lodge_id = p_lodge_id
   for share;

  if v_templates is null then
    if v_key is not null then raise exception 'This activity is no longer configured. Reload Activity Setup before retrying.' using errcode = '23503'; end if;
    return null;
  end if;

  if v_key is not null then
    select t into v_template
      from jsonb_array_elements(v_templates) as t
     where lower(coalesce(t->>'key', '')) = v_key
     limit 1;
    if v_template is null then raise exception 'This activity is no longer configured. Reload Activity Setup before retrying.' using errcode = '23503'; end if;
  end if;

  if v_key is null and v_name is not null then
    select t into v_template
      from jsonb_array_elements(v_templates) as t
     where lower(btrim(coalesce(t->>'name', ''))) = v_name
     limit 1;
  end if;

  return v_template;
end;
$$;

-- Guests already booked into the same activity, date and normalised slot.
create or replace function public.app_day_use_slot_booked_guests(
  p_lodge_id uuid,
  p_template_key text,
  p_template_name text,
  p_date date,
  p_start_time text,
  p_exclude_id uuid default null
)
returns numeric
language sql
stable
as $$
  with target as (
    select lower(nullif(btrim(activity->>'key'), '')) as template_key,
           lower(btrim(coalesce(activity->>'name', ''))) as template_name
      from public.day_use_config config
      cross join lateral jsonb_array_elements(coalesce(config.templates, '[]'::jsonb)) activity
     where config.lodge_id = p_lodge_id
       and ((nullif(btrim(coalesce(p_template_key, '')), '') is not null
             and lower(coalesce(activity->>'key', '')) = lower(btrim(p_template_key)))
         or (nullif(btrim(coalesce(p_template_key, '')), '') is null
             and lower(btrim(coalesce(activity->>'name', ''))) = lower(btrim(coalesce(p_template_name, '')))))
     limit 1
  )
  select coalesce(sum(greatest(coalesce(e.adults, 0), 0) + greatest(coalesce(e.children, 0), 0)), 0)
    from public.pool_day_use e
    left join target on true
   where e.lodge_id = p_lodge_id
     and e.date = p_date
     and lower(coalesce(e.status, '')) <> 'cancelled'
     and (p_exclude_id is null or e.id <> p_exclude_id)
     and (
       lower(coalesce(e.template_key, '')) = coalesce(target.template_key, lower(btrim(coalesce(p_template_key, ''))), '')
       or (nullif(btrim(coalesce(e.template_key, '')), '') is null
           and lower(btrim(coalesce(e.template_name, ''))) = coalesce(target.template_name, lower(btrim(coalesce(p_template_name, ''))), ''))
     )
     and coalesce(nullif(btrim(coalesce(e.start_time, '')), ''), 'any')
       = coalesce(nullif(btrim(coalesce(p_start_time, '')), ''), 'any');
$$;

-- =============================================================================
-- 3. Create the day-use entry (F01, F06, F07, F08)
-- =============================================================================

alter table public.pool_day_use
  add column if not exists idempotency_key text,
  add column if not exists request_hash text,
  add column if not exists created_by uuid,
  add column if not exists updated_at timestamptz;

create or replace function public.add_pool_day_use(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $pool_day_use$
declare
  v_id uuid := coalesce(nullif(payload->>'id', '')::uuid, gen_random_uuid());
  v_lodge_id uuid := (payload->>'lodge_id')::uuid;
  v_date date := (payload->>'date')::date;
  v_template_key text := nullif(payload->>'template_key', '');
  v_template_name text := nullif(payload->>'template_name', '');
  v_start_time text := nullif(payload->>'start_time', '');
  v_adults integer := greatest(coalesce((payload->>'adults')::integer, 1), 0);
  v_children integer := greatest(coalesce((payload->>'children')::integer, 0), 0);
  v_status text := case when payload ? 'status' then lower(nullif(payload->>'status', '')) else null end;
  v_pricing_mode text := lower(coalesce(nullif(payload->>'pricing_mode', ''), 'per_person'));
  v_fee_per_adult numeric := coalesce((payload->>'fee_per_adult')::numeric, 0);
  v_fee_per_child numeric := coalesce((payload->>'fee_per_child')::numeric, 0);
  v_flat_fee numeric := coalesce((payload->>'flat_fee')::numeric, 0);
  v_hourly_rate numeric := coalesce((payload->>'hourly_rate')::numeric, 0);
  v_duration_hours numeric := greatest(coalesce((payload->>'duration_hours')::numeric, 0), 0);
  v_package_name text := nullif(payload->>'package_name', '');
  v_package_fee numeric := coalesce((payload->>'package_fee')::numeric, 0);
  v_deposit_amount numeric := greatest(coalesce((payload->>'deposit_amount')::numeric, 0), 0);
  v_activity_type text := lower(coalesce(nullif(payload->>'activity_type', ''), 'facility'));
  v_template jsonb;
  v_request_hash text := encode(digest(
    coalesce(payload::text, '') || '|' || coalesce(payload->>'idempotency_key', ''),
    'sha256'), 'hex');
  v_existing record;
  v_booked numeric := 0;
  v_capacity numeric := 0;
  v_maximum numeric := 0;
  v_effective_max numeric := 0;
  v_total numeric := 0;
  v_extras_total numeric := 0;
  v_balance_due numeric;
  v_extra jsonb;
  v_inventory_item_id uuid;
  v_quantity numeric;
  v_unit_price numeric;
  v_unit_cost numeric;
  v_inventory_unit_cost numeric;
  v_name text;
  v_stock numeric;
  v_item_ids uuid[] := '{}';
  v_actor uuid := public.app_current_user_id();
  v_create_receipt record;
  v_result jsonb;
begin
  -- F01: the caller must hold a lodge session with a Day Use role, and the
  -- payload may not name a different lodge.
  perform public.app_day_use_require_lodge(v_lodge_id);

  -- All mutations serialize on the same entry identity, including retries
  -- after the source row has been removed.
  perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || v_lodge_id::text || ':' || v_id::text, 0));

  if v_status not in ('reserved', 'checked_in', 'active', 'completed', 'cancelled') then
    raise exception 'Status must be reserved, checked_in, active, completed, or cancelled';
  end if;
  if v_pricing_mode not in ('per_person', 'flat', 'hourly', 'package') then
    raise exception 'Pricing mode must be per_person, flat, hourly, or package';
  end if;
  if v_activity_type not in ('pool', 'facility', 'braai', 'mixed') then
    raise exception 'Activity type must be pool, facility, braai, or mixed';
  end if;
  if greatest(v_fee_per_adult, v_fee_per_child, v_flat_fee, v_hourly_rate, v_package_fee, v_deposit_amount) > 999999.99
     or least(v_fee_per_adult, v_fee_per_child, v_flat_fee, v_hourly_rate, v_package_fee, v_deposit_amount) < 0 then
    raise exception 'Day-use pricing values must be between P0.00 and P999,999.99';
  end if;

  -- Immutable receipts survive deletes. An exact retry after deletion returns
  -- its original outcome and cannot recreate the visit or consume stock.
  select request_hash, result, deleted_at into v_create_receipt
    from public.day_use_create_receipts
   where lodge_id = v_lodge_id and entry_id = v_id;
  if found then
    if v_create_receipt.request_hash <> v_request_hash then
      raise exception 'This day-use entry id was already used for a different request.' using errcode = '22023';
    end if;
    return v_create_receipt.result || jsonb_build_object('idempotent', true, 'deleted', v_create_receipt.deleted_at is not null);
  end if;

  -- F08: legacy rows without a verifiable receipt fail closed.
  select id, request_hash, total into v_existing
    from public.pool_day_use
   where id = v_id and lodge_id = v_lodge_id
   for update;

  if found then
    if v_existing.request_hash is null then
      raise exception 'This saved Day Use entry has no verifiable operation receipt. Check the saved entry before retrying.'
        using errcode = '55000';
    end if;
    if v_existing.request_hash <> v_request_hash then
      raise exception 'This day-use entry id was already used for a different request.';
    end if;
    return jsonb_build_object(
      'success', true,
      'id', v_existing.id,
      'total', v_existing.total,
      'idempotent', true
    );
  end if;

  -- F06: the saved activity is the only rule authority.
  v_template := public.app_day_use_resolve_template(v_lodge_id, v_template_key, v_template_name);
  v_template_key := coalesce(nullif(v_template->>'key', ''), v_template_key);
  v_template_name := coalesce(nullif(v_template->>'name', ''), v_template_name);
  -- A one-off activity name remains supported. Without a saved template it
  -- has no saved capacity/rule authority, but still receives other server
  -- validation and never inherits customer-specific presets.

  if v_template is not null then
    if coalesce((v_template->>'archived')::boolean, false) then
      raise exception 'This activity is archived. Restore it in Activity Setup before adding entries.';
    end if;

    -- Closed days, seasons and one-off closed dates.
    if jsonb_array_length(coalesce(v_template->'closed_dates', '[]'::jsonb)) > 0 then
      if exists (
        select 1 from jsonb_array_elements_text(v_template->'closed_dates') as d
         where d = v_date::text
      ) then
        raise exception 'This activity is closed on %', v_date::text;
      end if;
    end if;

    if nullif(btrim(coalesce(v_template->>'season_start', '')), '') is not null
       and v_date < (v_template->>'season_start')::date then
      raise exception 'This activity is only available from %.', v_template->>'season_start';
    end if;
    if nullif(btrim(coalesce(v_template->>'season_end', '')), '') is not null
       and v_date > (v_template->>'season_end')::date then
      raise exception 'This activity ended on %.', v_template->>'season_end';
    end if;

    -- Operating days. An explicitly empty list means the activity is closed.
    if v_template ? 'operating_days' then
      if jsonb_array_length(coalesce(v_template->'operating_days', '[]'::jsonb)) = 0 then
        raise exception 'This activity has no open days.';
      end if;
      if not exists (
        select 1 from jsonb_array_elements_text(v_template->'operating_days') as d
         where d::integer = extract(dow from v_date)::integer
      ) then
        raise exception 'This activity is closed on that day of the week.';
      end if;
    end if;
  end if;

  -- F06: serialise every writer for this slot, including when the slot is
  -- still empty.
  perform pg_advisory_xact_lock(
    hashtextextended(
      public.app_day_use_slot_lock_key(v_lodge_id, v_template_key, v_template_name, v_start_time),
      0
    )
  );

  if v_template is not null then
    v_capacity := greatest(coalesce((v_template->>'capacity_per_slot')::numeric, 0), 0);
    v_maximum := greatest(coalesce((v_template->>'max_participants')::numeric, 0), 0);
    v_effective_max := case
      when v_capacity > 0 and v_maximum > 0 then least(v_capacity, v_maximum)
      when v_capacity > 0 then v_capacity
      else v_maximum
    end;

    if v_effective_max > 0 then
      v_booked := public.app_day_use_slot_booked_guests(
        v_lodge_id, v_template_key, v_template_name, v_date, v_start_time, v_id
      );
      if v_booked + (v_adults + v_children) > v_effective_max then
        raise exception 'This time slot allows up to % people for this activity and % are already booked. Choose another time or reduce the party size.',
          v_effective_max, v_booked;
      end if;
    end if;
  end if;

  -- Totals.
  if v_pricing_mode = 'flat' then
    v_total := v_flat_fee;
  elsif v_pricing_mode = 'hourly' then
    v_total := v_hourly_rate * v_duration_hours;
  elsif v_pricing_mode = 'package' then
    v_total := v_package_fee;
  else
    v_total := (v_adults * v_fee_per_adult) + (v_children * v_fee_per_child);
  end if;

  -- F07: aggregate repeated item lines, lock the stock rows in a
  -- deterministic order, reject insufficient stock atomically and write one
  -- movement row per consumed item.
  for v_extra in
    select value
      from jsonb_array_elements(coalesce(payload->'extras', '[]'::jsonb))
  loop
    v_inventory_item_id := nullif(v_extra->>'inventory_item_id', '')::uuid;
    v_quantity := greatest(coalesce((v_extra->>'quantity')::numeric, 0), 0);
    v_unit_price := coalesce((v_extra->>'unit_price')::numeric, 0);
    v_name := coalesce(nullif(v_extra->>'name', ''), 'Extra');

    if v_quantity <= 0 then
      continue;
    end if;
    if v_unit_price < 0 or v_unit_price > 999999.99 then
      raise exception 'Day-use extra price for % must be between P0.00 and P999,999.99', v_name;
    end if;

    v_extras_total := v_extras_total + (v_quantity * v_unit_price);

    if v_inventory_item_id is not null then
      v_item_ids := array_append(v_item_ids, v_inventory_item_id);
    end if;
  end loop;

  if cardinality(v_item_ids) > 0 then
    -- Deterministic lock order prevents two writers deadlocking each other.
    perform 1
      from public.inventory_items
     where id = any(v_item_ids) and lodge_id = v_lodge_id
     order by id
     for update;

  end if;

  for v_extra in
    select value
      from jsonb_array_elements(coalesce(payload->'extras', '[]'::jsonb))
  loop
    v_inventory_item_id := nullif(v_extra->>'inventory_item_id', '')::uuid;
    v_quantity := greatest(coalesce((v_extra->>'quantity')::numeric, 0), 0);
    v_unit_price := coalesce((v_extra->>'unit_price')::numeric, 0);
    v_name := coalesce(nullif(v_extra->>'name', ''), 'Extra');

      if v_quantity <= 0 then
      continue;
    end if;

    if v_inventory_item_id is null then
      continue;
    end if;

    select current_stock, coalesce(latest_unit_cost, 0) into v_stock, v_inventory_unit_cost
      from public.inventory_items
     where id = v_inventory_item_id and lodge_id = v_lodge_id;

    if v_stock is null or v_stock < v_quantity then
      raise exception 'Not enough stock for %', v_name;
    end if;
    if v_inventory_unit_cost < 0 then raise exception 'Inventory item % has an invalid unit cost.', v_name using errcode = '22023'; end if;
      -- The client-supplied unit_price is the selling price. The movement
      -- ledger records the server-read inventory cost for a later reversal.
    v_unit_cost := v_inventory_unit_cost;

    update public.inventory_items
       set current_stock = current_stock - v_quantity
     where id = v_inventory_item_id and lodge_id = v_lodge_id;

    insert into public.inventory_movements (
      lodge_id, item_id, movement_type, quantity, unit_cost, total_cost,
      notes, reference_type, reference_id, source, created_by
    ) values (
      v_lodge_id, v_inventory_item_id, 'day_use', v_quantity, v_unit_cost,
      v_quantity * v_unit_cost,
      'Day Use ' || coalesce(payload->>'guest_name', 'Walk-in'),
      'pool_day_use', v_id, 'day_use', v_actor
    );
  end loop;

  v_total := v_total + v_extras_total;
  v_deposit_amount := least(v_deposit_amount, v_total);
  v_balance_due := greatest(v_total - v_deposit_amount, 0);

  insert into public.pool_day_use (
    id, lodge_id, date, guest_name, phone,
    adults, children, fee_per_adult, fee_per_child,
    template_key, template_name,
    activity_type, includes_pool, includes_facility_access, includes_braai,
    status, start_time, end_time, duration_hours,
    pricing_mode, flat_fee, hourly_rate, package_name, package_fee,
    base_total, extras_total, extras, total,
    deposit_amount, balance_due,
    resource_key, resource_name, resource_type, service_notes,
    payment_method, notes,
    idempotency_key, request_hash, created_by, updated_at
  ) values (
    v_id,
    v_lodge_id,
    v_date,
    coalesce(payload->>'guest_name', 'Walk-in'),
    nullif(payload->>'phone', ''),
    v_adults,
    v_children,
    v_fee_per_adult,
    v_fee_per_child,
    v_template_key,
    v_template_name,
    v_activity_type,
    coalesce((payload->>'includes_pool')::boolean, v_activity_type in ('pool', 'mixed')),
    coalesce((payload->>'includes_facility_access')::boolean, v_activity_type in ('facility', 'braai', 'mixed')),
    coalesce((payload->>'includes_braai')::boolean, v_activity_type in ('braai', 'mixed')),
    v_status,
    v_start_time,
    nullif(payload->>'end_time', ''),
    v_duration_hours,
    v_pricing_mode,
    v_flat_fee,
    v_hourly_rate,
    v_package_name,
    v_package_fee,
    v_total - v_extras_total,
    v_extras_total,
    payload->'extras',
    v_total,
    v_deposit_amount,
    v_balance_due,
    nullif(payload->>'resource_key', ''),
    nullif(payload->>'resource_name', ''),
    nullif(payload->>'resource_type', ''),
    nullif(payload->>'service_notes', ''),
    coalesce(nullif(payload->>'payment_method', ''), 'cash'),
    nullif(payload->>'notes', ''),
    nullif(payload->>'idempotency_key', ''),
    v_request_hash,
    v_actor,
    now()
  );

  v_result := jsonb_build_object(
    'success', true,
    'id', v_id,
    'total', v_total,
    'balance_due', v_balance_due
  );
  insert into public.day_use_create_receipts(lodge_id, entry_id, request_hash, result)
  values (v_lodge_id, v_id, v_request_hash, v_result);
  return v_result;
end;
$pool_day_use$;

-- =============================================================================
-- 4. Update the entry (F01, F02, F06)
-- =============================================================================

create or replace function public.update_pool_day_use(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $pool_day_use$
declare
  v_id uuid := (payload->>'id')::uuid;
  v_lodge_id uuid := (payload->>'lodge_id')::uuid;
  v_status text := case when payload ? 'status' then lower(nullif(payload->>'status', '')) else null end;
  v_expected_updated_at timestamptz := nullif(payload->>'expected_updated_at', '')::timestamptz;
  v_payment_method text := nullif(payload->>'payment_method', '');
  v_settle boolean := coalesce((payload->>'settle_balance')::boolean, false);
  v_existing record;
  v_template jsonb;
  v_booked numeric := 0;
  v_effective_max numeric := 0;
  v_capacity numeric := 0;
  v_maximum numeric := 0;
  v_operation_key text := nullif(payload->>'idempotency_key', '');
  v_request_hash text := encode(digest(coalesce(payload::text, ''), 'sha256'), 'hex');
  v_template_key text;
  v_template_name text;
  v_receipt record;
  v_result jsonb;
  v_updated_at timestamptz;
begin
  perform public.app_day_use_require_lodge(v_lodge_id);
  if v_operation_key is null then raise exception 'A stable update operation key is required.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || v_lodge_id::text || ':' || v_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('dayuse-update:' || v_lodge_id::text || ':' || v_operation_key, 0));
  select request_hash, result into v_receipt
    from public.day_use_operation_receipts
   where lodge_id = v_lodge_id and operation = 'update' and operation_key = v_operation_key;
  if found then
    if v_receipt.request_hash <> v_request_hash then raise exception 'This update operation key was already used with different details.' using errcode = '22023'; end if;
    return v_receipt.result;
  end if;

  if v_status is not null and v_status not in ('reserved', 'checked_in', 'active', 'completed', 'cancelled') then
    raise exception 'Invalid day-use status.' using errcode = '22023';
  end if;

  select * into v_existing
    from public.pool_day_use
   where id = v_id and lodge_id = v_lodge_id
   for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Day-use entry not found for this lodge.');
  end if;

  if v_expected_updated_at is not null and v_existing.updated_at is distinct from v_expected_updated_at then
    raise exception 'Day-use entry changed on another device. Refresh and retry.' using errcode = '40001';
  end if;

  -- F06: reopening a cancelled row returns its places to sale, so the slot
  -- must be re-checked against the current rows before it is restored.
  if v_status <> 'cancelled' and lower(coalesce(v_existing.status, '')) = 'cancelled' then
    v_template := public.app_day_use_resolve_template(
      v_lodge_id, v_existing.template_key, v_existing.template_name
    );
    v_template_key := coalesce(nullif(v_template->>'key', ''), v_existing.template_key);
    v_template_name := coalesce(nullif(v_template->>'name', ''), v_existing.template_name);
    if v_template is not null then
      if coalesce((v_template->>'archived')::boolean, false) then
        raise exception 'This activity is archived. Restore it in Activity Setup before reopening the entry.';
      end if;

      -- Reopening must apply today's saved rules to the entry's activity date,
      -- just as creation does. A prior cancellation is not an override.
      if exists (select 1 from jsonb_array_elements_text(coalesce(v_template->'closed_dates', '[]'::jsonb)) as d
        where d = v_existing.date::text) then
        raise exception 'This activity is closed on %', v_existing.date::text;
      end if;
      if nullif(btrim(coalesce(v_template->>'season_start', '')), '') is not null
         and v_existing.date < (v_template->>'season_start')::date then
        raise exception 'This activity is only available from %.', v_template->>'season_start';
      end if;
      if nullif(btrim(coalesce(v_template->>'season_end', '')), '') is not null
         and v_existing.date > (v_template->>'season_end')::date then
        raise exception 'This activity ended on %.', v_template->>'season_end';
      end if;
      if v_template ? 'operating_days' and not exists (
        select 1 from jsonb_array_elements_text(coalesce(v_template->'operating_days', '[]'::jsonb)) as d
         where d::integer = extract(dow from v_existing.date)::integer
      ) then
        raise exception 'This activity is closed on that day of the week.';
      end if;

      v_capacity := greatest(coalesce((v_template->>'capacity_per_slot')::numeric, 0), 0);
      v_maximum := greatest(coalesce((v_template->>'max_participants')::numeric, 0), 0);
      v_effective_max := case
        when v_capacity > 0 and v_maximum > 0 then least(v_capacity, v_maximum)
        when v_capacity > 0 then v_capacity
        else v_maximum
      end;

      if v_effective_max > 0 then
        perform pg_advisory_xact_lock(
          hashtextextended(
            public.app_day_use_slot_lock_key(
              v_lodge_id, v_template_key, v_template_name, v_existing.start_time
            ),
            0
          )
        );
        v_booked := public.app_day_use_slot_booked_guests(
          v_lodge_id, v_template_key, v_template_name,
          v_existing.date, v_existing.start_time, v_id
        );
        if v_booked + (coalesce(v_existing.adults, 0) + coalesce(v_existing.children, 0)) > v_effective_max then
          raise exception 'This time slot allows up to % people for this activity and % are already booked. The entry cannot be reopened.',
            v_effective_max, v_booked;
        end if;
      end if;
    end if;
  end if;

  update public.pool_day_use
     set status = coalesce(v_status, status),
         payment_method = coalesce(v_payment_method, payment_method),
         deposit_amount = case when v_settle then total else deposit_amount end,
         balance_due = case when v_settle then 0 else balance_due end,
         updated_at = clock_timestamp()
   where id = v_id and lodge_id = v_lodge_id;
  select updated_at into v_updated_at from public.pool_day_use where id = v_id and lodge_id = v_lodge_id;

  v_result := jsonb_build_object(
    'success', true,
    'id', v_id,
    'status', coalesce(v_status, v_existing.status),
    'deposit_amount', case when v_settle then v_existing.total else v_existing.deposit_amount end,
    'balance_due', case when v_settle then 0 else v_existing.balance_due end,
    'payment_method', coalesce(v_payment_method, v_existing.payment_method),
    'updated_at', v_updated_at
  );
  insert into public.day_use_operation_receipts(lodge_id, operation, operation_key, request_hash, result)
  values (v_lodge_id, 'update', v_operation_key, v_request_hash, v_result);
  return v_result;
end;
$pool_day_use$;

-- =============================================================================
-- 5. Remove the entry and reverse its stock (F07)
-- =============================================================================

drop function if exists public.delete_pool_day_use(uuid, uuid);
create or replace function public.delete_pool_day_use(p_id uuid, p_lodge_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $pool_day_use$
declare
  v_existing record;
  v_extra jsonb;
  v_inventory_item_id uuid;
  v_quantity numeric;
  v_unit_cost numeric;
  v_current_unit_cost numeric;
  v_cost_snapshot_missing boolean;
  v_actor uuid := public.app_current_user_id();
  v_request_hash text := encode(digest(p_id::text || '|' || p_lodge_id::text || '|' || coalesce(p_idempotency_key, ''), 'sha256'), 'hex');
  v_receipt record;
  v_result jsonb;
begin
  perform public.app_day_use_require_lodge(p_lodge_id);
  if nullif(p_idempotency_key, '') is null then raise exception 'A stable delete operation key is required.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || p_lodge_id::text || ':' || p_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('dayuse-delete:' || p_lodge_id::text || ':' || p_idempotency_key, 0));
  select request_hash, result into v_receipt
    from public.day_use_operation_receipts
   where lodge_id = p_lodge_id and operation = 'delete' and operation_key = p_idempotency_key;
  if found then
    if v_receipt.request_hash <> v_request_hash then raise exception 'This delete operation key was already used with different details.' using errcode = '22023'; end if;
    return v_receipt.result;
  end if;

  select * into v_existing
    from public.pool_day_use
   where id = p_id and lodge_id = p_lodge_id
   for update;

  if not found then
    return jsonb_build_object('success', false, 'error', 'Day-use entry not found for this lodge.');
  end if;

  -- F07: the removal is a reversal. Every consumed item is returned to stock
  -- and a movement row records the reversal, so the ledger and the stock
  -- never disagree. A cancelled entry keeps its consumed stock: a cancelled
  -- booking never went back to the shelf.
  if lower(coalesce(v_existing.status, '')) <> 'cancelled' then
    for v_extra in
      select value from jsonb_array_elements(coalesce(v_existing.extras, '[]'::jsonb))
    loop
      v_inventory_item_id := nullif(v_extra->>'inventory_item_id', '')::uuid;
      v_quantity := greatest(coalesce((v_extra->>'quantity')::numeric, 0), 0);

      if v_inventory_item_id is null or v_quantity <= 0 then
        continue;
      end if;

      update public.inventory_items
         set current_stock = current_stock + v_quantity
       where id = v_inventory_item_id and lodge_id = p_lodge_id
       returning coalesce(latest_unit_cost, 0) into v_current_unit_cost;
      if not found then raise exception 'The inventory item for this Day Use reversal is unavailable. Restore it before retrying.' using errcode = '23503'; end if;
      -- Reverse at the cost in the original stock movement. Older entries
      -- without one fall back to current catalogue cost and are marked instead
      -- of claiming historical precision.
      select movement.unit_cost into v_unit_cost
        from public.inventory_movements movement
       where movement.lodge_id = p_lodge_id
         and movement.reference_type = 'pool_day_use'
         and movement.reference_id = p_id
         and movement.item_id = v_inventory_item_id
         and movement.movement_type = 'day_use'
       order by movement.created_at, movement.id
       limit 1;
      v_cost_snapshot_missing := not found;
      if v_cost_snapshot_missing then v_unit_cost := v_current_unit_cost; end if;
      if v_unit_cost < 0 then raise exception 'The Day Use reversal cost is invalid.' using errcode = '22023'; end if;

      insert into public.inventory_movements (
        lodge_id, item_id, movement_type, quantity, unit_cost, total_cost,
        notes, reference_type, reference_id, source, created_by
      ) values (
        p_lodge_id, v_inventory_item_id, 'day_use_reversal', v_quantity, v_unit_cost,
        v_quantity * v_unit_cost,
        'Day Use entry removed · ' || coalesce(v_existing.guest_name, 'Walk-in') ||
          case when v_cost_snapshot_missing then ' · original stock cost unavailable; current catalogue cost used' else '' end,
        'pool_day_use', p_id, 'day_use', v_actor
      );
    end loop;
  end if;

  delete from public.pool_day_use where id = p_id and lodge_id = p_lodge_id;

  v_result := jsonb_build_object('success', true, 'id', p_id);
  insert into public.day_use_create_receipts(lodge_id, entry_id, request_hash, result, deleted_at)
  values (
    p_lodge_id, p_id,
    coalesce(v_existing.request_hash, encode(digest('legacy-deleted:' || p_id::text, 'sha256'), 'hex')),
    v_result, clock_timestamp()
  )
  on conflict (lodge_id, entry_id) do update set deleted_at = excluded.deleted_at;
  insert into public.day_use_operation_receipts(lodge_id, operation, operation_key, request_hash, result)
  values (p_lodge_id, 'delete', p_idempotency_key, v_request_hash, v_result);
  return v_result;
end;
$pool_day_use$;

-- =============================================================================
-- 6. Grants (F02)
-- =============================================================================

-- The desktop application-session client executes as `anon` with the
-- x-boroko-session header. The functions above are SECURITY DEFINER and
-- enforce the session, lodge and role themselves.
revoke all on function public.add_pool_day_use(jsonb) from public, anon, authenticated;
grant execute on function public.add_pool_day_use(jsonb) to anon, authenticated, service_role;

revoke all on function public.update_pool_day_use(jsonb) from public, anon, authenticated;
grant execute on function public.update_pool_day_use(jsonb) to anon, authenticated, service_role;

revoke all on function public.delete_pool_day_use(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.delete_pool_day_use(uuid, uuid, text) to anon, authenticated, service_role;

revoke all on function public.app_day_use_require_lodge(uuid, text[]) from public, anon, authenticated;
grant execute on function public.app_day_use_require_lodge(uuid, text[]) to service_role;
revoke all on function public.app_day_use_resolve_template(uuid, text, text) from public, anon, authenticated;
grant execute on function public.app_day_use_resolve_template(uuid, text, text) to service_role;
revoke all on function public.app_day_use_slot_lock_key(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.app_day_use_slot_lock_key(uuid, text, text, text) to service_role;
revoke all on function public.app_day_use_slot_booked_guests(uuid, text, text, date, text, uuid) from public, anon, authenticated;
grant execute on function public.app_day_use_slot_booked_guests(uuid, text, text, date, text, uuid) to service_role;

notify pgrst, 'reload schema';
commit;

-- =============================================================================
-- 7. Acceptance cases that MUST pass before this proposal becomes a migration
-- =============================================================================
--
--  1. A session for lodge A cannot create, update or delete a lodge B entry.
--  2. A session without a Day Use role is rejected with 42501.
--  3. Two concurrent creates for the same activity and slot never exceed the
--     configured capacity, including when the slot starts empty.
--  4. Reopening a cancelled entry is rejected when the slot is full.
--  5. A replayed create with the same entry id and a different payload is
--     rejected; the same payload returns the original entry.
--  6. The last unit of an item cannot be sold twice.
--  7. Removing an entry returns the consumed stock exactly once and writes a
--     reversal movement row.
--  8. Cancelling an entry keeps its consumed stock.
--  9. Day Use revenue and the booking charge for the same entry are counted
--     once across the desktop report, the PWA estimate and the SQL reports.
-- 10. A rolled back transaction leaves no movement rows and no stock change.
