-- CC06: persisted per-issue work states for the Today ranked work list.
-- SOURCE ONLY — not deployed by this change.
--
-- One row per builder issue id (e.g. 'urgent_tickets:<uuid>',
-- 'failed_devices:<lodge>|<device>'). Assignment, snooze-until,
-- explicit resolution and the severity recorded at snooze time are
-- persisted with actor + optimistic version + audit timestamps, so a
-- snooze or assignment survives sessions and resurfaces on expiry or
-- material worsening (renderer builder semantics, workList.js).
-- Writes are serialised per issue with an advisory lock and an
-- expected-version check (0 = expect absent); a stale writer gets
-- VERSION_CONFLICT and overwrites nothing. Reads are gated to
-- service role / super_admin like the other CC read models.

create table if not exists public.cc_work_item_states (
  issue_id text primary key check (length(btrim(issue_id)) between 1 and 256),
  company_id uuid,
  assignee_email text,
  snooze_until timestamptz,
  resolution text,
  status text,
  severity_at_snooze text,
  version integer not null default 1 check (version >= 1),
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.cc_work_item_states enable row level security;
revoke all on table public.cc_work_item_states from public, anon, authenticated;

create or replace function public.cc_set_work_item_state(
  p_issue_id text,
  p_company_id uuid default null,
  p_assignee_email text default null,
  p_snooze_until timestamptz default null,
  p_resolution text default null,
  p_status text default null,
  p_severity_at_snooze text default null,
  p_expected_version integer default null,
  p_actor_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_issue_id text := btrim(coalesce(p_issue_id, ''));
  v_current_version integer;
  v_new_version integer;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  if v_issue_id = '' or length(v_issue_id) > 256 then
    return jsonb_build_object('ok', false, 'code', 'invalid_issue', 'error', 'A valid work item ID is required.');
  end if;
  if p_snooze_until is not null and p_snooze_until <= now() then
    return jsonb_build_object('ok', false, 'code', 'invalid_snooze', 'error', 'Snooze time must be in the future.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(format('cc-work-item:%s', v_issue_id), 0));

  select version into v_current_version
    from public.cc_work_item_states
   where issue_id = v_issue_id
   for update;
  if not found then v_current_version := 0; end if;

  if p_expected_version is not null and p_expected_version <> v_current_version then
    return jsonb_build_object('ok', false, 'code', 'VERSION_CONFLICT',
      'error', 'This work item changed since it was loaded. Refresh Today and re-apply.',
      'current_version', v_current_version);
  end if;

  v_new_version := v_current_version + 1;
  insert into public.cc_work_item_states (
    issue_id, company_id, assignee_email, snooze_until, resolution, status,
    severity_at_snooze, version, updated_by, created_at, updated_at
  ) values (
    v_issue_id, p_company_id, nullif(btrim(coalesce(p_assignee_email, '')), ''),
    p_snooze_until, nullif(btrim(coalesce(p_resolution, '')), ''),
    nullif(btrim(coalesce(p_status, '')), ''),
    nullif(btrim(coalesce(p_severity_at_snooze, '')), ''),
    v_new_version, p_actor_email, now(), now()
  )
  on conflict (issue_id) do update set
    company_id = excluded.company_id,
    assignee_email = excluded.assignee_email,
    snooze_until = excluded.snooze_until,
    resolution = excluded.resolution,
    status = excluded.status,
    severity_at_snooze = excluded.severity_at_snooze,
    version = excluded.version,
    updated_by = excluded.updated_by,
    updated_at = now();

  return jsonb_build_object('ok', true, 'issue_id', v_issue_id, 'version', v_new_version);
end;
$$;

revoke all on function public.cc_set_work_item_state(text,uuid,text,timestamptz,text,text,text,integer,text) from public;
grant execute on function public.cc_set_work_item_state(text,uuid,text,timestamptz,text,text,text,integer,text) to service_role;

create or replace function public.cc_list_work_item_states(p_company_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  select coalesce(jsonb_agg(to_jsonb(rows) order by rows.issue_id), '[]'::jsonb)
    into v_rows
    from (
      select issue_id, company_id, assignee_email, snooze_until, resolution, status,
             severity_at_snooze, version, updated_by, created_at, updated_at
        from public.cc_work_item_states
       where p_company_id is null or company_id = p_company_id
    ) rows;
  return jsonb_build_object('ok', true, 'states', v_rows);
end;
$$;

revoke all on function public.cc_list_work_item_states(uuid) from public;
grant execute on function public.cc_list_work_item_states(uuid) to authenticated, service_role;
