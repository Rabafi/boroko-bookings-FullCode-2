-- CC24 governed test-data reset (Command Central destructive surface).
--
-- ONE transaction binds actor + fresh elevation + disposable classification
-- + scoped preview (mode/days/reason/confirmation/preview identity) to the
-- EXACT target set captured at preview time. Execution never selects a new
-- target set from its own mode predicate (the flaw in candidate
-- 20261203120500_ri_phase_minus1_c19_reset_test_data.sql, whose execution
-- recomputes booking/customer sets at run time): it locks the stored
-- preview, rechecks that every previewed row still exists untouched, marks
-- the preview used, deletes only previewed ids, and writes the reset audit
-- rows, the CC operation receipt and the CC audit event atomically.
-- Duplicates with the same operation id + payload hash replay the stored
-- receipt; a used preview, a changed payload, a changed target set, a
-- revoked elevation or a non-disposable target all fail closed.
--
-- Disposable classification is server-side and independent of the visible
-- test_mode_enabled lodge feature: the target must ALSO be allowlisted in
-- cc_disposable_test_lodges with environment_marker = 'disposable_test'.
-- The allowlist ships EMPTY (fail closed); an operator with service-role
-- SQL access classifies a disposable lodge explicitly. Test mode alone
-- never suffices, and allowlist alone with test mode off also fails.
--
-- Legacy entry-point inventory (reviewed 2026-12-14, repo-wide):
--   * public.reset_test_data(uuid,text,int,text,text,uuid)
--       Baseline body deleted financial_audit_log rows and trusted a
--       caller-supplied p_triggered_by; candidate 20261203120500 rewrote it
--       to recompute targets at execution. Its only repo caller was the
--       desktop main domain (src/main/domains/admin.js), now routed through
--       cc_run_governed_test_reset. RETIRED below to an always-raising stub;
--       EXECUTE revoked from public/anon/authenticated, granted only to
--       service_role so direct callers get the precise retirement error.
--       No supported caller remains on the legacy contract.
--   * public.get_test_data_reset_preview(uuid,text,int)
--       Read-only counts. PRESERVED for desktop-main diagnostics only
--       (pre-deployment masked preview + main-layer drift recheck);
--       EXECUTE revoked from public/anon/authenticated, service_role only.
--   * public.get_test_data_reset_audit(uuid,int)
--       Read-only audit history. PRESERVED for desktop-main audit reads;
--       EXECUTE revoked from public/anon/authenticated, service_role only.
--   * cc_create_test_reset_preview / cc_run_governed_test_reset /
--     cc_get_test_reset_receipt (new): service_role only (desktop main
--     behind the master-admin + destructive-capability IPC boundary, with
--     fresh-elevation revalidation inside cc_run_*/cc_get_*).
--   * cc_disposable_test_lodges / cc_test_reset_previews /
--     lodge_reset_event: service_role only, RLS enabled, no browser grants.
-- No PWA, Legacy POS, booking-site or other surface calls any of these.
--
-- DEPLOYMENT GATE: this migration is source-only until applied to the
-- hosted project. Until then cc_* RPCs do not exist, the desktop keeps Run
-- Reset unavailable (governed_contract_absent) with diagnostics retained,
-- and no reset can execute through any path.

begin;

-- ─── Disposable-environment allowlist (empty = fail closed) ─────────────────
create table if not exists public.cc_disposable_test_lodges (
  lodge_id uuid primary key,
  environment_marker text not null check (environment_marker = 'disposable_test'),
  created_at timestamptz not null default now(),
  created_by uuid,
  revoked_at timestamptz,
  revoke_reason text
);

alter table public.cc_disposable_test_lodges enable row level security;
revoke all on table public.cc_disposable_test_lodges from public, anon, authenticated;
grant select, insert, update on table public.cc_disposable_test_lodges to service_role;

comment on table public.cc_disposable_test_lodges is
  'CC24 server-side allowlist of disposable test lodges. Presence with marker disposable_test and no revocation is required IN ADDITION to test_mode_enabled. Ships empty; seeded only by deliberate service-role operator SQL.';

-- ─── Server-side preview records (exact target set, single-use) ─────────────
create table if not exists public.cc_test_reset_previews (
  preview_id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  actor_id uuid not null,
  actor_email text not null default '',
  mode text not null check (mode in ('recent_activity', 'tagged_test_data', 'full_demo_reset')),
  days integer not null check (days between 1 and 3650),
  reason text not null check (length(btrim(reason)) >= 8),
  cutoff timestamptz not null,
  counts jsonb not null default '{}'::jsonb,
  target_revision text not null,
  preview_digest text not null,
  booking_ids uuid[] not null default '{}'::uuid[],
  customer_ids uuid[] not null default '{}'::uuid[],
  invoice_numbers text[] not null default '{}'::text[],
  quotation_ids uuid[] not null default '{}'::uuid[],
  expense_ids uuid[] not null default '{}'::uuid[],
  pos_order_ids uuid[] not null default '{}'::uuid[],
  maintenance_ticket_ids uuid[] not null default '{}'::uuid[],
  conference_booking_ids uuid[] not null default '{}'::uuid[],
  pool_day_use_ids uuid[] not null default '{}'::uuid[],
  status text not null default 'issued' check (status in ('issued', 'used')),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_operation_id uuid,
  created_at timestamptz not null default now()
);

create index if not exists cc_test_reset_previews_lodge_created_idx
  on public.cc_test_reset_previews (lodge_id, created_at desc);
create index if not exists cc_test_reset_previews_expires_idx
  on public.cc_test_reset_previews (expires_at);

alter table public.cc_test_reset_previews enable row level security;
revoke all on table public.cc_test_reset_previews from public, anon, authenticated;
grant select, insert, update on table public.cc_test_reset_previews to service_role;

-- ─── Reset event log (shape mirrors candidate 20261203120500; tightened) ────
create table if not exists public.lodge_reset_event (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  actor_id uuid,
  reset_mode text not null,
  reason text,
  scope jsonb not null default '{}'::jsonb,
  deleted_counts jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.lodge_reset_event enable row level security;
revoke all on table public.lodge_reset_event from public, anon, authenticated;
grant select, insert on table public.lodge_reset_event to service_role;

-- Original financial audit evidence is append-only (mirrors the candidate
-- hardening so this migration is self-contained whether or not
-- 20261203120500 was ever applied).
create or replace function public._financial_audit_log_block_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'financial_audit_log rows are append-only; original audit evidence cannot be changed or deleted'
    using errcode = '55000';
end;
$$;

drop trigger if exists financial_audit_log_no_delete on public.financial_audit_log;
create trigger financial_audit_log_no_delete
  before delete on public.financial_audit_log
  for each row execute function public._financial_audit_log_block_delete();
drop trigger if exists financial_audit_log_no_update on public.financial_audit_log;
create trigger financial_audit_log_no_update
  before update on public.financial_audit_log
  for each row execute function public._financial_audit_log_block_delete();
drop trigger if exists financial_audit_log_no_truncate on public.financial_audit_log;
create trigger financial_audit_log_no_truncate
  before truncate on public.financial_audit_log
  for each statement execute function public._financial_audit_log_block_delete();

-- ─── Internal helpers ────────────────────────────────────────────────────────

-- Preview issuance requires an active master admin (identity match) but not
-- freshness: freshness is an execution-time property, revalidated by
-- _command_central_require_fresh_master_admin inside the run/receipt RPCs.
create or replace function public._cc_test_reset_require_active_master_admin(
  p_actor_id uuid,
  p_actor_email text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if not public.app_is_service_role() then
    raise exception 'Unauthorized' using errcode = '42501';
  end if;
  if p_actor_id is null or nullif(btrim(coalesce(p_actor_email, '')), '') is null then
    raise exception 'A Command Central master-admin identity is required' using errcode = '42501';
  end if;
  if not exists (
    select 1
      from public.master_admins admin
     where admin.id = p_actor_id
       and lower(btrim(admin.email)) = lower(btrim(p_actor_email))
       and coalesce(admin.is_active, true) = true
  ) then
    raise exception 'The actor is not an active Command Central master administrator' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public._cc_test_reset_require_active_master_admin(uuid, text) from public, anon, authenticated;
grant execute on function public._cc_test_reset_require_active_master_admin(uuid, text) to service_role;

-- PREVIEW-TIME ONLY target capture. Returns the exact id arrays (sorted)
-- and legacy-shaped counts for one lodge/mode/cutoff. cc_run_governed_test_reset
-- must never call this to select what to delete; execution deletes only the
-- arrays stored on the preview row after locking/rechecking them.
create or replace function public._cc_test_reset_preview_targets(
  p_lodge_id uuid,
  p_mode text,
  p_cutoff timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_booking_ids uuid[] := '{}'::uuid[];
  v_customer_ids uuid[] := '{}'::uuid[];
  v_invoice_numbers text[] := '{}'::text[];
  v_quotation_ids uuid[] := '{}'::uuid[];
  v_expense_ids uuid[] := '{}'::uuid[];
  v_pos_order_ids uuid[] := '{}'::uuid[];
  v_maintenance_ids uuid[] := '{}'::uuid[];
  v_conference_ids uuid[] := '{}'::uuid[];
  v_pool_day_use_ids uuid[] := '{}'::uuid[];
begin
  if p_mode = 'recent_activity' then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_booking_ids
      from public.bookings
     where lodge_id = p_lodge_id and coalesce(created_at, now()) >= p_cutoff;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_customer_ids
      from public.customers
     where lodge_id = p_lodge_id and coalesce(created_at, now()) >= p_cutoff;
  elsif p_mode = 'tagged_test_data' then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_booking_ids
      from public.bookings
     where lodge_id = p_lodge_id
       and (lower(coalesce(source, '')) = 'test'
         or lower(coalesce(notes, '')) like '%[test]%'
         or lower(coalesce(notes, '')) like '%test booking%');
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_customer_ids
      from public.customers
     where lodge_id = p_lodge_id
       and (lower(coalesce(email, '')) like '%+test@%'
         or lower(coalesce(name, '')) like '%test%');
  else
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_booking_ids
      from public.bookings where lodge_id = p_lodge_id;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_customer_ids
      from public.customers where lodge_id = p_lodge_id;
  end if;

  select coalesce(array_agg(distinct nullif(btrim(invoice_number), '') order by nullif(btrim(invoice_number), '')), '{}'::text[])
    into v_invoice_numbers
    from public.bookings
   where lodge_id = p_lodge_id and id = any(v_booking_ids)
     and nullif(btrim(invoice_number), '') is not null;

  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_quotation_ids
    from public.quotations
   where lodge_id = p_lodge_id and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff);
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_expense_ids
    from public.expenses
   where lodge_id = p_lodge_id
     and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff or coalesce(date::timestamptz, now()) >= p_cutoff);
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_pos_order_ids
    from public.pos_orders
   where lodge_id = p_lodge_id and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff);
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_maintenance_ids
    from public.maintenance_tickets
   where lodge_id = p_lodge_id and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff);
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_conference_ids
    from public.conference_bookings
   where lodge_id = p_lodge_id and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff);
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_pool_day_use_ids
    from public.pool_day_use
   where lodge_id = p_lodge_id and (p_mode = 'full_demo_reset' or coalesce(created_at, now()) >= p_cutoff);

  return jsonb_build_object(
    'booking_ids', to_jsonb(v_booking_ids),
    'customer_ids', to_jsonb(v_customer_ids),
    'invoice_numbers', to_jsonb(v_invoice_numbers),
    'quotation_ids', to_jsonb(v_quotation_ids),
    'expense_ids', to_jsonb(v_expense_ids),
    'pos_order_ids', to_jsonb(v_pos_order_ids),
    'maintenance_ticket_ids', to_jsonb(v_maintenance_ids),
    'conference_booking_ids', to_jsonb(v_conference_ids),
    'pool_day_use_ids', to_jsonb(v_pool_day_use_ids),
    'counts', jsonb_build_object(
      'bookings', coalesce(array_length(v_booking_ids, 1), 0),
      'payments', (select count(*) from public.payments where lodge_id = p_lodge_id and booking_id = any(v_booking_ids)),
      'booking_charges', (select count(*) from public.booking_charges where lodge_id = p_lodge_id and booking_id = any(v_booking_ids)),
      'invoices', (
        select count(*) from public.invoices
         where lodge_id = p_lodge_id
           and (booking_id = any(v_booking_ids)
             or (array_length(v_invoice_numbers, 1) > 0 and invoice_number = any(v_invoice_numbers)))
      ),
      'customers', coalesce(array_length(v_customer_ids, 1), 0),
      'quotations', coalesce(array_length(v_quotation_ids, 1), 0),
      'expenses', coalesce(array_length(v_expense_ids, 1), 0),
      'pos_orders', coalesce(array_length(v_pos_order_ids, 1), 0),
      'maintenance_tickets', coalesce(array_length(v_maintenance_ids, 1), 0),
      'conference_bookings', coalesce(array_length(v_conference_ids, 1), 0),
      'pool_day_use', coalesce(array_length(v_pool_day_use_ids, 1), 0)
    )
  );
end;
$$;

revoke all on function public._cc_test_reset_preview_targets(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public._cc_test_reset_preview_targets(uuid, text, timestamptz) to service_role;

-- ─── Governed preview creation ───────────────────────────────────────────────
create or replace function public.cc_create_test_reset_preview(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_lodge_id uuid := nullif(btrim(coalesce(p_payload->>'lodge_id', '')), '')::uuid;
  v_actor_id uuid := nullif(btrim(coalesce(p_payload->>'actor_id', '')), '')::uuid;
  v_actor_email text := nullif(btrim(coalesce(p_payload->>'actor_email', '')), '');
  v_mode text := coalesce(nullif(btrim(coalesce(p_payload->>'mode', '')), ''), 'full_demo_reset');
  v_days integer := coalesce(nullif(btrim(coalesce(p_payload->>'days', '')), '')::integer, 30);
  v_reason text := btrim(coalesce(p_payload->>'reason', ''));
  v_cutoff timestamptz := now() - make_interval(days => greatest(coalesce(v_days, 30), 1));
  v_targets jsonb;
  v_counts jsonb;
  v_target_revision text;
  v_preview_digest text;
  v_preview public.cc_test_reset_previews%rowtype;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return jsonb_build_object('success', false, 'error', 'A test reset preview payload is required');
  end if;
  if v_lodge_id is null or v_actor_id is null then
    return jsonb_build_object('success', false, 'error', 'A valid target lodge and actor are required');
  end if;
  if v_mode not in ('recent_activity', 'tagged_test_data', 'full_demo_reset') then
    return jsonb_build_object('success', false, 'error', 'Unsupported reset mode');
  end if;
  if v_days is null or v_days < 1 or v_days > 3650 then
    return jsonb_build_object('success', false, 'error', 'Reset days window must be between 1 and 3650');
  end if;
  if length(v_reason) < 8 then
    return jsonb_build_object('success', false, 'error', 'A reset reason of at least 8 characters is required');
  end if;

  perform public._cc_test_reset_require_active_master_admin(v_actor_id, v_actor_email);

  -- Disposable classification is independent of the test-mode flag: the
  -- allowlist row must exist, carry the marker, and be unrevoked.
  if not exists (
    select 1 from public.cc_disposable_test_lodges d
     where d.lodge_id = v_lodge_id
       and d.environment_marker = 'disposable_test'
       and d.revoked_at is null
  ) then
    return jsonb_build_object('success', false, 'error', 'Target lodge is not classified as a disposable test lodge. Test mode alone does not authorise a reset.');
  end if;
  if not public.test_mode_enabled_for_lodge(v_lodge_id) then
    return jsonb_build_object('success', false, 'error', 'Test mode is not enabled for this lodge');
  end if;

  v_targets := public._cc_test_reset_preview_targets(v_lodge_id, v_mode, v_cutoff);
  v_counts := v_targets->'counts';

  v_target_revision := md5(concat_ws('|',
    'cc24-target-v1', v_lodge_id::text, v_actor_id::text, v_mode, v_days::text,
    v_reason, v_cutoff::text,
    (v_targets->>'booking_ids'), (v_targets->>'customer_ids'),
    (v_targets->>'invoice_numbers'), (v_targets->>'quotation_ids'),
    (v_targets->>'expense_ids'), (v_targets->>'pos_order_ids'),
    (v_targets->>'maintenance_ticket_ids'), (v_targets->>'conference_booking_ids'),
    (v_targets->>'pool_day_use_ids')
  ));
  v_preview_digest := md5(concat_ws('|', 'cc24-preview-v1', v_target_revision, v_counts::text));

  insert into public.cc_test_reset_previews (
    lodge_id, actor_id, actor_email, mode, days, reason, cutoff, counts,
    target_revision, preview_digest,
    booking_ids, customer_ids, invoice_numbers, quotation_ids, expense_ids,
    pos_order_ids, maintenance_ticket_ids, conference_booking_ids, pool_day_use_ids,
    expires_at
  ) values (
    v_lodge_id, v_actor_id, lower(v_actor_email), v_mode, v_days, v_reason, v_cutoff, v_counts,
    v_target_revision, v_preview_digest,
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'booking_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'customer_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::text order by x::text) from jsonb_array_elements_text(v_targets->'invoice_numbers') x), '{}'::text[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'quotation_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'expense_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'pos_order_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'maintenance_ticket_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'conference_booking_ids') x), '{}'::uuid[]),
    coalesce((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(v_targets->'pool_day_use_ids') x), '{}'::uuid[]),
    now() + interval '5 minutes'
  )
  returning * into v_preview;

  return jsonb_build_object(
    'success', true,
    'preview_id', v_preview.preview_id,
    'preview_digest', v_preview.preview_digest,
    'target_revision', v_preview.target_revision,
    'mode', v_preview.mode,
    'cutoff', v_preview.cutoff,
    'counts', v_preview.counts,
    'expires_at', v_preview.expires_at
  );
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow then
  return jsonb_build_object('success', false, 'error', 'One of the preview identifiers or values is invalid');
end;
$$;

revoke all on function public.cc_create_test_reset_preview(jsonb) from public, anon, authenticated;
grant execute on function public.cc_create_test_reset_preview(jsonb) to service_role;

-- ─── Governed execution (one transaction) ────────────────────────────────────
create or replace function public.cc_run_governed_test_reset(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_operation_id uuid := nullif(btrim(coalesce(p_payload->>'operation_id', '')), '')::uuid;
  v_preview_id uuid := nullif(btrim(coalesce(p_payload->>'preview_id', '')), '')::uuid;
  v_preview_digest text := nullif(btrim(coalesce(p_payload->>'preview_digest', '')), '');
  v_lodge_id uuid := nullif(btrim(coalesce(p_payload->>'lodge_id', '')), '')::uuid;
  v_mode text := coalesce(nullif(btrim(coalesce(p_payload->>'mode', '')), ''), 'full_demo_reset');
  v_days integer := coalesce(nullif(btrim(coalesce(p_payload->>'days', '')), '')::integer, 30);
  v_reason text := btrim(coalesce(p_payload->>'reason', ''));
  v_confirmation text := coalesce(p_payload->>'confirmation', '');
  v_actor_id uuid := nullif(btrim(coalesce(p_payload->>'actor_id', '')), '')::uuid;
  v_actor_email text := nullif(btrim(coalesce(p_payload->>'actor_email', '')), '');
  v_fresh_auth_at timestamptz := nullif(btrim(coalesce(p_payload->>'fresh_auth_at', '')), '')::timestamptz;
  v_preview public.cc_test_reset_previews%rowtype;
  v_existing public.command_central_operations%rowtype;
  v_request_hash text;
  v_claim jsonb;
  v_locked uuid[];
  v_counts jsonb;
  v_deleted_customers integer := 0;
  v_result jsonb;
  v_fail jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return jsonb_build_object('success', false, 'error', 'A governed test reset payload is required');
  end if;
  if v_operation_id is null or v_preview_id is null or v_lodge_id is null or v_preview_digest is null then
    return jsonb_build_object('success', false, 'error', 'A stable operation id, preview id and preview digest are required');
  end if;
  if v_mode not in ('recent_activity', 'tagged_test_data', 'full_demo_reset') then
    return jsonb_build_object('success', false, 'error', 'Unsupported reset mode');
  end if;
  if v_days is null or v_days < 1 or v_days > 3650 then
    return jsonb_build_object('success', false, 'error', 'Reset days window must be between 1 and 3650');
  end if;
  if length(v_reason) < 8 then
    return jsonb_build_object('success', false, 'error', 'A reset reason of at least 8 characters is required');
  end if;
  if upper(btrim(v_confirmation)) <> 'RESET TEST DATA' then
    return jsonb_build_object('success', false, 'error', 'Confirmation phrase did not match');
  end if;

  -- Actor + capability + fresh elevation, revalidated server-side. A
  -- service-role key alone is never sufficient.
  perform public._command_central_require_fresh_master_admin(v_actor_id, v_actor_email, v_fresh_auth_at);

  -- Request hash deliberately excludes fresh_auth_at: a genuine retry of
  -- the same operation after a lost response carries a newer elevation
  -- timestamp but must still replay, not conflict.
  v_request_hash := md5(concat_ws('|',
    'cc24-run-v1', v_operation_id::text, v_preview_id::text, v_preview_digest,
    v_lodge_id::text, v_actor_id::text, v_mode, v_days::text, v_reason,
    upper(btrim(v_confirmation))
  ));

  -- Serialise per disposable lodge, then lock the preview row. The
  -- allowlist recheck happens here (under lock) so revocation between
  -- preview and execution fails closed.
  perform 1 from public.cc_disposable_test_lodges d
   where d.lodge_id = v_lodge_id
     and d.environment_marker = 'disposable_test'
     and d.revoked_at is null
   for update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Target lodge is not classified as a disposable test lodge. Test mode alone does not authorise a reset.');
  end if;

  select * into v_preview
    from public.cc_test_reset_previews p
   where p.preview_id = v_preview_id
   for update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Governed reset preview was not found. Preview the impact again.');
  end if;

  -- Receipt replay precedes the single-use check: the same operation id
  -- with the same bound payload returns its stored terminal receipt.
  select * into v_existing
    from public.command_central_operations o
   where o.operation_id = v_operation_id
   for update;
  if found then
    if v_existing.operation_type <> 'test_data_reset.run' or v_existing.request_hash <> v_request_hash then
      return jsonb_build_object('success', false, 'error', 'Operation ID was already used with different input');
    end if;
    if v_existing.status = 'completed' then
      return coalesce(v_existing.result, jsonb_build_object('success', false, 'error', 'Previous reset operation has no result'))
        || jsonb_build_object('replayed', true);
    end if;
    if v_existing.status = 'failed' then
      return coalesce(v_existing.result, jsonb_build_object('success', false, 'error', 'Previous reset operation failed'));
    end if;
    return jsonb_build_object('success', false, 'error', 'Reset operation is already in progress for this operation id');
  end if;

  -- Scoped preview revalidation against the locked server record.
  if v_preview.lodge_id <> v_lodge_id then
    return jsonb_build_object('success', false, 'error', 'Reset preview target mismatch. No reset was performed.');
  end if;
  if v_preview.actor_id <> v_actor_id then
    return jsonb_build_object('success', false, 'error', 'Reset preview actor mismatch. No reset was performed.');
  end if;
  if v_preview.mode <> v_mode or v_preview.days <> v_days or v_preview.reason <> v_reason then
    return jsonb_build_object('success', false, 'error', 'Reset preview scope changed (mode/days/reason). Preview the impact again.');
  end if;
  if v_preview.preview_digest <> v_preview_digest then
    return jsonb_build_object('success', false, 'error', 'Reset preview digest mismatch. Preview the impact again.');
  end if;
  if v_preview.status <> 'issued' then
    return jsonb_build_object('success', false, 'error', 'Reset preview has already been used. Preview the impact again.');
  end if;
  if v_preview.expires_at < now() then
    return jsonb_build_object('success', false, 'error', 'Reset preview has expired. Preview the impact again.');
  end if;
  if not public.test_mode_enabled_for_lodge(v_lodge_id) then
    return jsonb_build_object('success', false, 'error', 'Test mode is not enabled for this lodge');
  end if;

  -- Exact target-set lock/recheck: every previewed id must still exist in
  -- the same lodge. A same-count-different-rows change fails here because
  -- a previewed id is missing (locked rows are compared as sorted sets).
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.bookings where lodge_id = v_lodge_id and id = any(v_preview.booking_ids) for update;
  if v_locked is distinct from v_preview.booking_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.customers where lodge_id = v_lodge_id and id = any(v_preview.customer_ids) for update;
  if v_locked is distinct from v_preview.customer_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.quotations where lodge_id = v_lodge_id and id = any(v_preview.quotation_ids) for update;
  if v_locked is distinct from v_preview.quotation_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.expenses where lodge_id = v_lodge_id and id = any(v_preview.expense_ids) for update;
  if v_locked is distinct from v_preview.expense_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.pos_orders where lodge_id = v_lodge_id and id = any(v_preview.pos_order_ids) for update;
  if v_locked is distinct from v_preview.pos_order_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.maintenance_tickets where lodge_id = v_lodge_id and id = any(v_preview.maintenance_ticket_ids) for update;
  if v_locked is distinct from v_preview.maintenance_ticket_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.conference_bookings where lodge_id = v_lodge_id and id = any(v_preview.conference_booking_ids) for update;
  if v_locked is distinct from v_preview.conference_booking_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into v_locked
    from public.pool_day_use where lodge_id = v_lodge_id and id = any(v_preview.pool_day_use_ids) for update;
  if v_locked is distinct from v_preview.pool_day_use_ids then
    return jsonb_build_object('success', false, 'error', 'Reset preview target set changed since preview. Preview the impact again.');
  end if;

  -- Claim the one operation bound to this preview identity.
  v_claim := public.command_central_claim_operation(
    v_operation_id, 'test_data_reset.run', v_lodge_id, null, v_request_hash,
    v_reason, v_actor_id, lower(v_actor_email)
  );
  if coalesce((v_claim->>'ok')::boolean, false) = false then
    return jsonb_build_object('success', false, 'error', coalesce(v_claim->>'error', 'Could not claim reset operation'));
  end if;
  if coalesce((v_claim->>'replayed')::boolean, false) then
    return coalesce(v_claim->'result', jsonb_build_object('success', false, 'error', 'Previous reset operation has no result'))
      || jsonb_build_object('replayed', true);
  end if;

  update public.cc_test_reset_previews
     set status = 'used', used_at = now(), used_operation_id = v_operation_id
   where preview_id = v_preview.preview_id;

  -- Actual dependent counts for the terminal receipt (previewed bookings).
  v_counts := jsonb_build_object(
    'bookings', coalesce(array_length(v_preview.booking_ids, 1), 0),
    'payments', (select count(*) from public.payments where lodge_id = v_lodge_id and booking_id = any(v_preview.booking_ids)),
    'booking_charges', (select count(*) from public.booking_charges where lodge_id = v_lodge_id and booking_id = any(v_preview.booking_ids)),
    'invoices', (
      select count(*) from public.invoices
       where lodge_id = v_lodge_id
         and (booking_id = any(v_preview.booking_ids)
           or (array_length(v_preview.invoice_numbers, 1) > 0 and invoice_number = any(v_preview.invoice_numbers)))
    ),
    'customers', coalesce(array_length(v_preview.customer_ids, 1), 0),
    'quotations', coalesce(array_length(v_preview.quotation_ids, 1), 0),
    'expenses', coalesce(array_length(v_preview.expense_ids, 1), 0),
    'pos_orders', coalesce(array_length(v_preview.pos_order_ids, 1), 0),
    'maintenance_tickets', coalesce(array_length(v_preview.maintenance_ticket_ids, 1), 0),
    'conference_bookings', coalesce(array_length(v_preview.conference_booking_ids, 1), 0),
    'pool_day_use', coalesce(array_length(v_preview.pool_day_use_ids, 1), 0)
  );

  -- Delete ONLY previewed ids (dependents of previewed bookings included).
  -- financial_audit_log is never deleted: original evidence is preserved
  -- and the append-only triggers above enforce that for every path.
  delete from public.booking_charges where lodge_id = v_lodge_id and booking_id = any(v_preview.booking_ids);
  delete from public.payments where lodge_id = v_lodge_id and booking_id = any(v_preview.booking_ids);
  delete from public.invoice_delivery_log
   where lodge_id = v_lodge_id
     and (booking_id = any(v_preview.booking_ids)
       or (array_length(v_preview.invoice_numbers, 1) > 0 and invoice_number = any(v_preview.invoice_numbers)));
  delete from public.invoices
   where lodge_id = v_lodge_id
     and (booking_id = any(v_preview.booking_ids)
       or (array_length(v_preview.invoice_numbers, 1) > 0 and invoice_number = any(v_preview.invoice_numbers)));
  delete from public.refund_approval_log where lodge_id = v_lodge_id and booking_id = any(v_preview.booking_ids);
  delete from public.bookings where lodge_id = v_lodge_id and id = any(v_preview.booking_ids);

  delete from public.quotations where lodge_id = v_lodge_id and id = any(v_preview.quotation_ids);
  delete from public.expenses where lodge_id = v_lodge_id and id = any(v_preview.expense_ids);
  delete from public.pos_orders where lodge_id = v_lodge_id and id = any(v_preview.pos_order_ids);
  delete from public.maintenance_tickets where lodge_id = v_lodge_id and id = any(v_preview.maintenance_ticket_ids);
  delete from public.conference_bookings where lodge_id = v_lodge_id and id = any(v_preview.conference_booking_ids);
  delete from public.pool_day_use where lodge_id = v_lodge_id and id = any(v_preview.pool_day_use_ids);

  delete from public.customers
   where lodge_id = v_lodge_id and id = any(v_preview.customer_ids)
     and not exists (select 1 from public.bookings b where b.lodge_id = v_lodge_id and b.customer_id = public.customers.id);
  get diagnostics v_deleted_customers = row_count;
  v_counts := jsonb_set(v_counts, '{customers}', to_jsonb(v_deleted_customers));

  insert into public.test_data_reset_audit (lodge_id, triggered_by, reset_mode, reason, deleted_counts)
  values (v_lodge_id, v_actor_id, v_mode, v_reason, v_counts);

  insert into public.lodge_reset_event (lodge_id, actor_id, reset_mode, reason, scope, deleted_counts)
  values (
    v_lodge_id, v_actor_id, v_mode, v_reason,
    jsonb_build_object(
      'preview_id', v_preview.preview_id,
      'preview_digest', v_preview.preview_digest,
      'target_revision', v_preview.target_revision,
      'mode', v_mode, 'days', v_days,
      'preview_counts', v_preview.counts,
      'original_financial_audit_preserved', true
    ),
    v_counts
  );

  v_result := jsonb_build_object(
    'success', true,
    'status', 'committed',
    'operation_id', v_operation_id,
    'preview_id', v_preview.preview_id,
    'preview_digest', v_preview.preview_digest,
    'target_revision', v_preview.target_revision,
    'mode', v_mode,
    'deleted_counts', v_counts,
    'preview_counts', v_preview.counts,
    'original_audit_preserved', true
  );

  perform public.command_central_complete_operation(v_operation_id, v_result);
  insert into public.command_central_audit_events(operation_id, event_type, target_lodge_id, actor_id, actor_email, reason, before_state, after_state)
  values (
    v_operation_id, 'test_data_reset_committed', v_lodge_id, v_actor_id, lower(v_actor_email), v_reason,
    jsonb_build_object(
      'preview_id', v_preview.preview_id,
      'preview_digest', v_preview.preview_digest,
      'target_revision', v_preview.target_revision,
      'counts', v_preview.counts
    ),
    v_result
  );
  return v_result;
exception when others then
  -- Subtransaction rollback has already undone claim/deletes/preview-used:
  -- the refusal is atomic and no receipt exists for this operation.
  v_fail := jsonb_build_object(
    'success', false,
    'error', 'Governed test reset failed and the transaction was rolled back: ' || sqlerrm
  );
  if v_operation_id is not null then
    perform public.command_central_fail_operation(v_operation_id, v_fail);
  end if;
  return v_fail;
end;
$$;

revoke all on function public.cc_run_governed_test_reset(jsonb) from public, anon, authenticated;
grant execute on function public.cc_run_governed_test_reset(jsonb) to service_role;

-- ─── Receipt lookup (lost-response recovery, same operation id) ──────────────
create or replace function public.cc_get_test_reset_receipt(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_operation_id uuid := nullif(btrim(coalesce(p_payload->>'operation_id', '')), '')::uuid;
  v_preview_id uuid := nullif(btrim(coalesce(p_payload->>'preview_id', '')), '')::uuid;
  v_actor_id uuid := nullif(btrim(coalesce(p_payload->>'actor_id', '')), '')::uuid;
  v_actor_email text := nullif(btrim(coalesce(p_payload->>'actor_email', '')), '');
  v_fresh_auth_at timestamptz := nullif(btrim(coalesce(p_payload->>'fresh_auth_at', '')), '')::timestamptz;
  v_operation public.command_central_operations%rowtype;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or v_operation_id is null then
    return jsonb_build_object('success', false, 'error', 'An operation id is required for receipt lookup');
  end if;
  perform public._command_central_require_fresh_master_admin(v_actor_id, v_actor_email, v_fresh_auth_at);

  select * into v_operation
    from public.command_central_operations o
   where o.operation_id = v_operation_id
     and o.operation_type = 'test_data_reset.run';

  -- Unknown operation, different actor, or a preview id that does not match
  -- the stored receipt all read as "not found" (no cross-actor disclosure).
  if not found
     or v_operation.actor_id is distinct from v_actor_id
     or (v_preview_id is not null and coalesce(v_operation.result->>'preview_id', '') <> v_preview_id::text) then
    return jsonb_build_object('success', true, 'found', false, 'status', 'not_found', 'operation_id', v_operation_id);
  end if;

  return jsonb_build_object(
    'success', true,
    'found', true,
    'status', v_operation.status,
    'operation_id', v_operation.operation_id,
    'result', coalesce(v_operation.result, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.cc_get_test_reset_receipt(jsonb) from public, anon, authenticated;
grant execute on function public.cc_get_test_reset_receipt(jsonb) to service_role;

-- ─── Legacy entry-point retirement / hardening ───────────────────────────────
-- reset_test_data: retired. The always-raising stub plus grant revocation
-- closes every scoped-product bypass (anon/authenticated/PWA/direct SQL);
-- the sole former caller (desktop main) no longer dispatches it.
create or replace function public.reset_test_data(
  p_lodge_id uuid,
  p_mode text default 'full_demo_reset',
  p_days integer default 30,
  p_confirmation text default '',
  p_reason text default '',
  p_triggered_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  raise exception 'Legacy reset_test_data is retired. Use cc_run_governed_test_reset through Command Central with a governed preview.'
    using errcode = '42501';
end;
$$;

revoke all on function public.reset_test_data(uuid, text, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.reset_test_data(uuid, text, integer, text, text, uuid) to service_role;

-- Read-only diagnostics/audit helpers: desktop-main (service_role) only.
revoke all on function public.get_test_data_reset_preview(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.get_test_data_reset_preview(uuid, text, integer) to service_role;

revoke all on function public.get_test_data_reset_audit(uuid, integer) from public, anon, authenticated;
grant execute on function public.get_test_data_reset_audit(uuid, integer) to service_role;

notify pgrst, 'reload schema';

commit;
