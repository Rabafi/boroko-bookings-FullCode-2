-- DRAFT ONLY — never applied. A local disposable PostgreSQL fixture exercised
-- first-create and same-revision races on 2026-11-12; database-owner review,
-- broader validation and deployed-caller acceptance remain required.
begin;

create or replace function public.save_day_use_config(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $day_use_config$
declare
  v_lodge_id uuid := nullif(payload->>'lodge_id', '')::uuid;
  v_expected timestamptz := nullif(payload->>'expected_updated_at', '')::timestamptz;
  v_current timestamptz;
  v_templates jsonb := payload->'templates';
  v_resources jsonb := payload->'resources';
  v_saved public.day_use_config%rowtype;
begin
  if v_lodge_id is null then raise exception 'Lodge is required.' using errcode = '22023'; end if;
  perform public.app_day_use_require_lodge(v_lodge_id, array['admin','manager']::text[]);
  if jsonb_typeof(v_templates) <> 'array' or jsonb_typeof(v_resources) <> 'array' then
    raise exception 'Activity and resource setup must be arrays.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_templates) > 200 or jsonb_array_length(v_resources) > 200 then
    raise exception 'Day Use setup exceeds the supported item limit.' using errcode = '22023';
  end if;

  -- Serialize first creation and all edits for this lodge before comparing.
  perform pg_advisory_xact_lock(hashtextextended('day-use-config:' || v_lodge_id::text, 0));
  select updated_at into v_current from public.day_use_config where lodge_id = v_lodge_id for update;
  if not found then
    if v_expected is not null then raise exception 'Day Use setup changed on another terminal. Reload and retry.' using errcode = '40001'; end if;
  elsif v_expected is null or v_expected is distinct from v_current then
    raise exception 'Day Use setup changed on another terminal. Reload and retry.' using errcode = '40001';
  end if;

  insert into public.day_use_config(lodge_id, templates, resources, updated_at)
  values (v_lodge_id, v_templates, v_resources, clock_timestamp())
  on conflict (lodge_id) do update
    set templates = excluded.templates, resources = excluded.resources, updated_at = excluded.updated_at
  returning * into v_saved;
  return jsonb_build_object('success', true, 'data', to_jsonb(v_saved));
end;
$day_use_config$;

revoke all on function public.save_day_use_config(jsonb) from public, anon, authenticated;
grant execute on function public.save_day_use_config(jsonb) to anon, authenticated, service_role;
notify pgrst, 'reload schema';
commit;

-- Acceptance required: initial creation versus a non-null expected revision;
-- two concurrent saves from one revision (exactly one succeeds); unauthorized
-- roles and cross-lodge access; malformed/oversized configuration; conflict
-- preserves the operator draft; authenticated desktop session acceptance.
