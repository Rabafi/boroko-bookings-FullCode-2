-- CC19: scoped device push with immutable request + receipt.
-- SOURCE ONLY — not deployed by this change.
--
-- The legacy app_push_update_notification broadcast one row to every
-- lodge with no product/audience scope and no per-device receipt. It is
-- retired below (returns a refusal, inserts nothing). Delivery now goes
-- through cc_push_update_to_devices:
--   * explicit targets only (lodge_id + device_id pairs, 1..100,
--     deduplicated) for one product — no fleet-wide fallback;
--   * immutable request row keyed by the caller's operation_id with a
--     payload hash: replay returns the stored receipt, changed payload
--     under the same operation is an idempotency_conflict;
--   * stale inventory is rejected before dispatch: a target device must
--     have a device_health_reports row in the last 30 days, otherwise it
--     is refused (unknown_device / stale_device) per-target;
--   * each eligible target gets its own admin_notifications row and the
--     receipt lists delivered notification ids vs refused targets.
--     Requested, delivered and installed stay separate states: a
--     delivered notice proves neither publication nor installation.

create table if not exists public.cc_device_push_requests (
  operation_id uuid primary key,
  request_hash text not null,
  product_id text not null,
  version text not null,
  message text not null default '',
  force_update boolean not null default false,
  targets jsonb not null,
  actor_email text,
  receipt jsonb,
  created_at timestamptz not null default now()
);

alter table public.cc_device_push_requests enable row level security;
revoke all on table public.cc_device_push_requests from public, anon, authenticated;

create or replace function public.cc_push_update_to_devices(
  p_operation_id uuid,
  p_product_id text,
  p_version text,
  p_message text default '',
  p_force boolean default false,
  p_targets jsonb default '[]'::jsonb,
  p_actor_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_version text := btrim(coalesce(p_version, ''));
  v_message text := coalesce(p_message, '');
  v_targets jsonb := '[]'::jsonb;
  v_target jsonb;
  v_lodge_id text;
  v_device_id text;
  v_hash text;
  v_existing_hash text;
  v_existing_receipt jsonb;
  v_delivered jsonb := '[]'::jsonb;
  v_refused jsonb := '[]'::jsonb;
  v_receipt jsonb;
  v_notification_id uuid;
  v_lodge_name text;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  if p_operation_id is null then
    return jsonb_build_object('ok', false, 'error', 'A stable operation_id is required.');
  end if;
  if p_product_id not in ('lodge-camp', 'hotel', 'hospitality-pos') then
    return jsonb_build_object('ok', false, 'error', 'A valid product_id is required.');
  end if;
  if v_version = '' or length(v_version) > 32 then
    return jsonb_build_object('ok', false, 'error', 'A version (1-32 characters) is required.');
  end if;
  if p_targets is null or jsonb_typeof(p_targets) <> 'array'
     or jsonb_array_length(p_targets) < 1 or jsonb_array_length(p_targets) > 100 then
    return jsonb_build_object('ok', false, 'error', 'Between 1 and 100 device targets are required.');
  end if;

  for v_target in select value from jsonb_array_elements(p_targets) loop
    v_lodge_id := lower(btrim(coalesce(v_target->>'lodge_id', '')));
    v_device_id := btrim(coalesce(v_target->>'device_id', ''));
    if v_lodge_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or v_device_id = '' or length(v_device_id) > 128 then
      return jsonb_build_object('ok', false, 'error', 'Each target needs a valid lodge_id and device_id.');
    end if;
    if not (v_targets @> jsonb_build_array(jsonb_build_object('lodge_id', v_lodge_id, 'device_id', v_device_id))) then
      v_targets := v_targets || jsonb_build_array(jsonb_build_object('lodge_id', v_lodge_id, 'device_id', v_device_id));
    end if;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(format('cc-device-push:%s', p_operation_id), 0));
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'product_id', p_product_id, 'version', v_version, 'message', v_message,
    'force', coalesce(p_force, false), 'targets', v_targets
  )::text, 'UTF8')), 'hex');

  select request_hash, receipt into v_existing_hash, v_existing_receipt
    from public.cc_device_push_requests
   where operation_id = p_operation_id
   for update;
  if found then
    if v_existing_hash <> v_hash then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict',
        'error', 'This operation was already submitted with different details.');
    end if;
    return coalesce(v_existing_receipt, jsonb_build_object('ok', true)) || jsonb_build_object('replayed', true);
  end if;

  insert into public.cc_device_push_requests (
    operation_id, request_hash, product_id, version, message, force_update, targets, actor_email
  ) values (
    p_operation_id, v_hash, p_product_id, v_version, v_message, coalesce(p_force, false), v_targets, p_actor_email
  );

  for v_target in select value from jsonb_array_elements(v_targets) loop
    v_lodge_id := v_target->>'lodge_id';
    v_device_id := v_target->>'device_id';
    if not exists (
      select 1 from public.device_health_reports dhr
       where dhr.lodge_id::text = v_lodge_id and dhr.device_id = v_device_id
    ) then
      v_refused := v_refused || jsonb_build_array(jsonb_build_object(
        'lodge_id', v_lodge_id, 'device_id', v_device_id, 'reason', 'unknown_device'));
    elsif not exists (
      select 1 from public.device_health_reports dhr
       where dhr.lodge_id::text = v_lodge_id and dhr.device_id = v_device_id
         and dhr.reported_at > now() - interval '30 days'
    ) then
      v_refused := v_refused || jsonb_build_array(jsonb_build_object(
        'lodge_id', v_lodge_id, 'device_id', v_device_id, 'reason', 'stale_device'));
    else
      select coalesce(s.lodge_name, s.company_name) into v_lodge_name
        from public.settings s where s.lodge_id::text = v_lodge_id;
      insert into public.admin_notifications (title, body, type, entity_type, entity_id, lodge_id, lodge_name, actor_email)
      values (
        'App Update Available: v' || v_version,
        coalesce(nullif(v_message, ''), 'A new version (v' || v_version || ') is available. Please update at your earliest convenience.'),
        'system', 'device', v_device_id, v_lodge_id, v_lodge_name, p_actor_email
      )
      returning id into v_notification_id;
      v_delivered := v_delivered || jsonb_build_array(jsonb_build_object(
        'lodge_id', v_lodge_id, 'device_id', v_device_id, 'notification_id', v_notification_id));
    end if;
  end loop;

  if jsonb_array_length(v_delivered) = 0 then
    v_receipt := jsonb_build_object(
      'ok', false, 'code', 'NO_ELIGIBLE_TARGETS', 'operation_id', p_operation_id,
      'product_id', p_product_id, 'version', v_version,
      'delivered', v_delivered, 'refused', v_refused,
      'delivered_count', 0, 'refused_count', jsonb_array_length(v_refused)
    );
  else
    v_receipt := jsonb_build_object(
      'ok', true, 'operation_id', p_operation_id,
      'product_id', p_product_id, 'version', v_version,
      'delivered', v_delivered, 'refused', v_refused,
      'delivered_count', jsonb_array_length(v_delivered),
      'refused_count', jsonb_array_length(v_refused)
    );
  end if;

  update public.cc_device_push_requests
     set receipt = v_receipt
   where operation_id = p_operation_id;

  return v_receipt;
end;
$$;

revoke all on function public.cc_push_update_to_devices(uuid,text,text,text,boolean,jsonb,text) from public;
grant execute on function public.cc_push_update_to_devices(uuid,text,text,text,boolean,jsonb,text) to authenticated, service_role;

-- Retire the unscoped fleet-wide broadcast: refuse, insert nothing.
create or replace function public.app_push_update_notification(
  p_version text,
  p_message text default '',
  p_force boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  return jsonb_build_object(
    'ok', false, 'code', 'UNSCOPED_PUSH_DISABLED',
    'error', 'Unscoped fleet-wide push is disabled. Use cc_push_update_to_devices with explicit device targets.'
  );
end;
$$;

revoke all on function public.app_push_update_notification(text,text,boolean) from public;
grant execute on function public.app_push_update_notification(text,text,boolean) to authenticated, service_role;
