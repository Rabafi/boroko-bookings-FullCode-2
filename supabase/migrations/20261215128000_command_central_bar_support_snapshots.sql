-- CC08: hosted Bar support-snapshot revision store (source only).
-- SOURCE ONLY — not deployed by this change.
--
-- Stores complete Bar-produced support snapshots per authority with
-- retained-revision semantics:
--   * UNIQUE(authority_id, revision): replay of the same revision with
--     the same payload_hash returns the stored row (replayed=true);
--     the same revision with a different hash is refused
--     (idempotency_conflict) and never overwrites evidence.
--   * Out-of-order delivery is retained, not rejected: submitting
--     revision 5 after 6 stores 5 but the projection stays at 6
--     (stale=true in the receipt).
--   * Incomplete payloads (complete=false or missing identity/revision)
--     are refused with NOTHING stored, so a pause halfway through
--     revision 7 can never displace complete revision 6.
--   * The projection RPC returns only the latest COMPLETE revision.
-- Submission is by the trusted sync path (service role); reads are
-- master-admin/super_admin gated like the other CC read models. The
-- payload_hash is the producer's canonical-JSON SHA-256 (see
-- src/shared/barSupportSnapshot.js); transport signing stays with the
-- existing Cloud Sync signed-record path.

create table if not exists public.cc_bar_snapshots (
  authority_id uuid not null,
  business_id uuid not null,
  revision bigint not null check (revision >= 1),
  generation bigint,
  product_id text,
  payload jsonb not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  complete boolean not null default false,
  submitted_at timestamptz not null default now(),
  primary key (authority_id, revision)
);

alter table public.cc_bar_snapshots enable row level security;
revoke all on table public.cc_bar_snapshots from public, anon, authenticated;

create or replace function public.cc_submit_bar_snapshot(
  p_authority_id uuid,
  p_business_id uuid,
  p_revision bigint,
  p_generation bigint,
  p_product_id text,
  p_payload jsonb,
  p_payload_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_hash text;
  v_existing_complete boolean;
  v_latest_revision bigint;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  if p_authority_id is null or p_business_id is null or p_revision is null or p_revision < 1 then
    return jsonb_build_object('ok', false, 'code', 'invalid_identity', 'error', 'authority_id, business_id and a positive revision are required.');
  end if;
  if coalesce(p_payload->>'kind', '') <> 'bar-support-snapshot'
     or (p_payload->>'version')::int is distinct from 1
     or coalesce(p_payload->>'authority_id', '') <> p_authority_id::text
     or coalesce(p_payload->>'business_id', '') <> p_business_id::text
     or coalesce((p_payload->>'revision')::bigint, -1) <> p_revision then
    return jsonb_build_object('ok', false, 'code', 'payload_identity_mismatch', 'error', 'Snapshot payload identity does not match the submission keys.');
  end if;
  if coalesce(p_payload->>'complete', 'false') <> 'true' then
    return jsonb_build_object('ok', false, 'code', 'incomplete_snapshot', 'error', 'Incomplete snapshots are not stored and never displace the last complete revision.');
  end if;
  if coalesce(p_payload_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_hash', 'error', 'A SHA-256 payload_hash is required.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(format('cc-bar-snapshot:%s', p_authority_id), 0));

  select payload_hash, complete into v_existing_hash, v_existing_complete
    from public.cc_bar_snapshots
   where authority_id = p_authority_id and revision = p_revision
   for update;
  if found then
    if v_existing_hash <> p_payload_hash then
      return jsonb_build_object('ok', false, 'code', 'idempotency_conflict',
        'error', 'This revision was already submitted with different content.');
    end if;
    return jsonb_build_object('ok', true, 'replayed', true, 'authority_id', p_authority_id, 'revision', p_revision);
  end if;

  insert into public.cc_bar_snapshots (authority_id, business_id, revision, generation, product_id, payload, payload_hash, complete)
  values (p_authority_id, p_business_id, p_revision, p_generation, p_product_id, p_payload, p_payload_hash, true);

  select max(revision) into v_latest_revision
    from public.cc_bar_snapshots
   where authority_id = p_authority_id and complete;

  return jsonb_build_object(
    'ok', true, 'replayed', false,
    'authority_id', p_authority_id, 'revision', p_revision,
    'stale', p_revision < v_latest_revision,
    'projection_revision', v_latest_revision
  );
end;
$$;

revoke all on function public.cc_submit_bar_snapshot(uuid,uuid,bigint,bigint,text,jsonb,text) from public;
grant execute on function public.cc_submit_bar_snapshot(uuid,uuid,bigint,bigint,text,jsonb,text) to service_role;

create or replace function public.cc_get_bar_snapshot_projection(p_authority_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row record;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  select * into v_row
    from public.cc_bar_snapshots
   where authority_id = p_authority_id and complete
   order by revision desc
   limit 1;
  if not found then
    return jsonb_build_object('ok', true, 'available', false, 'snapshot', null);
  end if;
  return jsonb_build_object(
    'ok', true, 'available', true,
    'revision', v_row.revision,
    'payload_hash', v_row.payload_hash,
    'submitted_at', v_row.submitted_at,
    'snapshot', v_row.payload
  );
end;
$$;

revoke all on function public.cc_get_bar_snapshot_projection(uuid) from public;
grant execute on function public.cc_get_bar_snapshot_projection(uuid) to authenticated, service_role;
