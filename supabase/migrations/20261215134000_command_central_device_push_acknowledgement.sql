-- CC19 completion (2026-12-18): requested / acknowledged / installed are
-- separate, evidence-backed states. Successor to
-- 20261215127000_command_central_scoped_device_push.sql (neither deployed
-- yet; the push function is restated here with honest receipt keys).
--
--   * cc_push_update_to_devices now reports inserted notifications as
--     'requested' (queued), never 'delivered': insertion into
--     admin_notifications proves neither device receipt nor installation.
--   * cc_device_push_acknowledgements is the immutable per-target evidence
--     table: one row per (operation, lodge, device), written once.
--   * cc_device_push_ack records a device acknowledgement (first writer
--     wins; exact replay returns the stored row). cc_device_push_report_
--     installed records installation separately (requires the ack; first
--     report wins, a different later version conflicts).
--   * Both device RPCs require the target pair to be bound in the stored
--     request (push_target_mismatch otherwise) and the caller to be the
--     service role or the owner-linked account for that business
--     (bar_recovery_owner_links). A device-side transport that verifies
--     the paired device credential before calling these RPCs is the
--     deployment step; until then they fail closed for other callers.
--   * cc_device_push_target_states derives each target's current state
--     (refused / requested / acknowledged / installed) for Command
--     Central. Silence is 'requested' (unknown), never delivered.
-- Service-role mediated; RPCs are security definer with explicit checks.

alter table public.cc_device_push_requests
  add column if not exists receipt jsonb;

create table if not exists public.cc_device_push_acknowledgements (
  operation_id uuid not null references public.cc_device_push_requests(operation_id),
  lodge_id uuid not null,
  device_id text not null,
  acknowledged_at timestamptz not null default now(),
  installed_at timestamptz,
  installed_version text,
  primary key (operation_id, lodge_id, device_id)
);

alter table public.cc_device_push_acknowledgements enable row level security;
revoke all on table public.cc_device_push_acknowledgements from public, anon, authenticated;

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
  v_requested jsonb := '[]'::jsonb;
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
      v_requested := v_requested || jsonb_build_array(jsonb_build_object(
        'lodge_id', v_lodge_id, 'device_id', v_device_id, 'notification_id', v_notification_id));
    end if;
  end loop;

  if jsonb_array_length(v_requested) = 0 then
    v_receipt := jsonb_build_object(
      'ok', false, 'code', 'NO_ELIGIBLE_TARGETS', 'operation_id', p_operation_id,
      'product_id', p_product_id, 'version', v_version,
      'requested', v_requested, 'refused', v_refused,
      'requested_count', 0, 'refused_count', jsonb_array_length(v_refused)
    );
  else
    v_receipt := jsonb_build_object(
      'ok', true, 'operation_id', p_operation_id,
      'product_id', p_product_id, 'version', v_version,
      'requested', v_requested, 'refused', v_refused,
      'requested_count', jsonb_array_length(v_requested),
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

create or replace function public.cc_device_push_ack(
  p_operation_id uuid,
  p_lodge_id uuid,
  p_device_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_targets jsonb;
  v_receipt jsonb;
  v_existing public.cc_device_push_acknowledgements%rowtype;
begin
  if p_operation_id is null or p_lodge_id is null or coalesce(btrim(p_device_id), '') = '' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request',
      'error', 'An operation, lodge and device are required to acknowledge a push.');
  end if;
  if not (
    public.app_is_service_role()
    or exists (
      select 1 from public.bar_recovery_owner_links l
       where l.business_id = p_lodge_id and l.auth_user_id = auth.uid()
    )
  ) then
    return jsonb_build_object('ok', false, 'code', 'push_ack_forbidden',
      'error', 'Only the linked owner account for this business may acknowledge its device pushes.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(format('cc-device-push:%s', p_operation_id), 0));

  select targets, receipt into v_targets, v_receipt
    from public.cc_device_push_requests
   where operation_id = p_operation_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'push_request_not_found',
      'error', 'No device push exists for this operation.');
  end if;
  if not (v_targets @> jsonb_build_array(jsonb_build_object('lodge_id', p_lodge_id::text, 'device_id', p_device_id))) then
    return jsonb_build_object('ok', false, 'code', 'push_target_mismatch',
      'error', 'This device was not a target of the push operation.');
  end if;
  if v_receipt is not null
     and not (coalesce(v_receipt->'requested', '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('lodge_id', p_lodge_id::text, 'device_id', p_device_id))) then
    return jsonb_build_object('ok', false, 'code', 'push_target_mismatch',
      'error', 'This device was refused at push time and was never queued for this update.');
  end if;

  insert into public.cc_device_push_acknowledgements (operation_id, lodge_id, device_id)
  values (p_operation_id, p_lodge_id, p_device_id)
  on conflict (operation_id, lodge_id, device_id) do nothing;

  select * into v_existing
    from public.cc_device_push_acknowledgements
   where operation_id = p_operation_id and lodge_id = p_lodge_id and device_id = p_device_id;

  return jsonb_build_object(
    'ok', true, 'outcome', 'acknowledged',
    'operation_id', p_operation_id, 'lodge_id', p_lodge_id, 'device_id', p_device_id,
    'acknowledged_at', to_char(v_existing.acknowledged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'installed_at', case when v_existing.installed_at is null then null
                         else to_char(v_existing.installed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end,
    'installed_version', v_existing.installed_version
  );
end;
$$;

revoke all on function public.cc_device_push_ack(uuid,uuid,text) from public;
grant execute on function public.cc_device_push_ack(uuid,uuid,text) to authenticated, service_role;

create or replace function public.cc_device_push_report_installed(
  p_operation_id uuid,
  p_lodge_id uuid,
  p_device_id text,
  p_installed_version text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_version text := btrim(coalesce(p_installed_version, ''));
  v_existing public.cc_device_push_acknowledgements%rowtype;
begin
  if p_operation_id is null or p_lodge_id is null or coalesce(btrim(p_device_id), '') = ''
     or v_version = '' or length(v_version) > 32 then
    return jsonb_build_object('ok', false, 'code', 'invalid_request',
      'error', 'An operation, lodge, device and installed version (1-32 characters) are required.');
  end if;
  if not (
    public.app_is_service_role()
    or exists (
      select 1 from public.bar_recovery_owner_links l
       where l.business_id = p_lodge_id and l.auth_user_id = auth.uid()
    )
  ) then
    return jsonb_build_object('ok', false, 'code', 'push_ack_forbidden',
      'error', 'Only the linked owner account for this business may report its device installations.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(format('cc-device-push:%s', p_operation_id), 0));

  select * into v_existing
    from public.cc_device_push_acknowledgements
   where operation_id = p_operation_id and lodge_id = p_lodge_id and device_id = p_device_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'push_not_acknowledged',
      'error', 'This device has not acknowledged the push; installation cannot be reported first.');
  end if;
  if v_existing.installed_at is not null then
    if v_existing.installed_version = v_version then
      return jsonb_build_object(
        'ok', true, 'outcome', 'already_installed',
        'operation_id', p_operation_id, 'lodge_id', p_lodge_id, 'device_id', p_device_id,
        'acknowledged_at', to_char(v_existing.acknowledged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'installed_at', to_char(v_existing.installed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'installed_version', v_existing.installed_version
      );
    end if;
    return jsonb_build_object('ok', false, 'code', 'install_conflict',
      'error', 'A different version was already reported installed for this push; the first report stands.');
  end if;

  update public.cc_device_push_acknowledgements
     set installed_at = now(), installed_version = v_version
   where operation_id = p_operation_id and lodge_id = p_lodge_id and device_id = p_device_id
   returning * into v_existing;

  return jsonb_build_object(
    'ok', true, 'outcome', 'installed',
    'operation_id', p_operation_id, 'lodge_id', p_lodge_id, 'device_id', p_device_id,
    'acknowledged_at', to_char(v_existing.acknowledged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'installed_at', to_char(v_existing.installed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'installed_version', v_existing.installed_version
  );
end;
$$;

revoke all on function public.cc_device_push_report_installed(uuid,uuid,text,text) from public;
grant execute on function public.cc_device_push_report_installed(uuid,uuid,text,text) to authenticated, service_role;

create or replace function public.cc_device_push_target_states(
  p_operation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.cc_device_push_requests%rowtype;
  v_states jsonb := '[]'::jsonb;
  v_target jsonb;
  v_ack public.cc_device_push_acknowledgements%rowtype;
  v_requested_ids jsonb;
  v_state text;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  if p_operation_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request', 'error', 'An operation_id is required.');
  end if;

  select * into v_request
    from public.cc_device_push_requests
   where operation_id = p_operation_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'push_request_not_found',
      'error', 'No device push exists for this operation.');
  end if;

  v_requested_ids := coalesce(v_request.receipt->'requested', '[]'::jsonb);

  for v_target in select value from jsonb_array_elements(v_request.targets) loop
    select * into v_ack
      from public.cc_device_push_acknowledgements
     where operation_id = p_operation_id
       and lodge_id::text = v_target->>'lodge_id'
       and device_id = v_target->>'device_id';
    if not (v_requested_ids @> jsonb_build_array(jsonb_build_object(
          'lodge_id', v_target->>'lodge_id', 'device_id', v_target->>'device_id'))) then
      v_state := 'refused';
    elsif found and v_ack.installed_at is not null then
      v_state := 'installed';
    elsif found then
      v_state := 'acknowledged';
    else
      v_state := 'requested';
    end if;
    v_states := v_states || jsonb_build_array(jsonb_build_object(
      'lodge_id', v_target->>'lodge_id',
      'device_id', v_target->>'device_id',
      'state', v_state,
      'acknowledged_at', case when found then to_char(v_ack.acknowledged_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') else null end,
      'installed_at', case when found and v_ack.installed_at is not null then to_char(v_ack.installed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') else null end,
      'installed_version', case when found then v_ack.installed_version else null end
    ));
  end loop;

  return jsonb_build_object(
    'ok', true, 'operation_id', p_operation_id,
    'product_id', v_request.product_id, 'version', v_request.version,
    'targets', v_states
  );
end;
$$;

revoke all on function public.cc_device_push_target_states(uuid) from public;
grant execute on function public.cc_device_push_target_states(uuid) to authenticated, service_role;

comment on function public.cc_device_push_ack(uuid,uuid,text) is
  'CC19 (20261215134000): immutable per-target device acknowledgement. First writer wins; replay returns the stored row. Caller must be service role or the owner-linked account for the target business.';
comment on function public.cc_device_push_report_installed(uuid,uuid,text,text) is
  'CC19 (20261215134000): separate installation evidence. Requires prior acknowledgement; first installed version stands, conflicts refuse.';
comment on function public.cc_device_push_target_states(uuid) is
  'CC19 (20261215134000): derived per-target states (refused/requested/acknowledged/installed). Silence remains requested (unknown), never delivered.';
