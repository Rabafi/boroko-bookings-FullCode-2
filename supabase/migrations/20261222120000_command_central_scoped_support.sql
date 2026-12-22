-- Source-only Command Central support paging and governed case transitions.
-- Desktop callers use the service-role boundary after master/capability checks.
begin;

create index if not exists support_tickets_company_page_idx
  on public.support_tickets (lodge_id, (coalesce(created_at, '-infinity'::timestamptz)) desc, id desc);

create or replace function public.command_central_support_page(
  p_lodge_id uuid, p_status text default null, p_limit integer default 25,
  p_as_of timestamptz default null, p_after_created_at timestamptz default null, p_after_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, statement_timestamp());
  v_result jsonb;
begin
  if public.app_is_service_role() is distinct from true then raise exception 'Unauthorized' using errcode = '42501'; end if;
  if p_lodge_id is null or p_limit is null or p_limit not between 1 and 100
     or (p_status is not null and p_status not in ('active','open','acknowledged','in_progress','resolved','closed','archived'))
     or (p_after_id is null and p_after_created_at is not null)
     or (p_after_id is not null and p_as_of is null) or v_as_of > statement_timestamp() then
    raise exception 'Invalid support page request' using errcode = '22023';
  end if;
  -- The page and all counts share one statement snapshot. The upper creation
  -- bound prevents newer inserts shifting subsequent pages. Status changes
  -- remain current and can change counts on a later request.
  with base as materialized (
    select id, lodge_id, lodge_name, title, status, priority, category, created_at, updated_at
      from public.support_tickets
     where lodge_id = p_lodge_id and coalesce(created_at, '-infinity'::timestamptz) <= v_as_of
  ), filtered as materialized (
    select * from base where p_status is null
       or (p_status = 'active' and lower(status) in ('open','acknowledged','in_progress'))
       or (p_status <> 'active' and lower(status) = p_status)
  ), page as materialized (
    select * from filtered
     where p_after_id is null or (coalesce(created_at, '-infinity'::timestamptz), id)
       < (coalesce(p_after_created_at, '-infinity'::timestamptz), p_after_id)
     order by coalesce(created_at, '-infinity'::timestamptz) desc, id desc limit p_limit + 1
  ), numbered as (
    select *, row_number() over (order by coalesce(created_at, '-infinity'::timestamptz) desc, id desc) as rn from page
  )
  select jsonb_build_object(
    'as_of', v_as_of, 'total', (select count(*) from base),
    'open_count', (select count(*) from base where lower(status) in ('open','acknowledged','in_progress')),
    'high_count', (select count(*) from base where lower(status) in ('open','acknowledged','in_progress') and lower(priority) in ('high','urgent')),
    'status_counts', coalesce((select jsonb_object_agg(s, n) from
      (select coalesce(lower(status), 'unknown') as s, count(*) as n from base group by coalesce(lower(status), 'unknown')) counts), '{}'::jsonb),
    'filtered_total', (select count(*) from filtered),
    'has_more', (select count(*) > p_limit from page),
    'rows', coalesce((select jsonb_agg(to_jsonb(n) - 'rn' order by rn) from numbered n where rn <= p_limit), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.command_central_transition_support_case(
  p_operation_id uuid, p_lodge_id uuid, p_ticket_id uuid, p_expected_updated_at timestamptz,
  p_action text, p_reason text, p_actor_id uuid, p_actor_email text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_hash text;
  v_claim jsonb;
  v_ticket public.support_tickets%rowtype;
  v_status text;
  v_result jsonb;
  v_updated timestamptz;
begin
  if public.app_is_service_role() is distinct from true then raise exception 'Unauthorized' using errcode = '42501'; end if;
  if p_operation_id is null or p_lodge_id is null or p_ticket_id is null or p_expected_updated_at is null
     or p_actor_id is null or p_action is null or p_action not in ('archive','restore')
     or length(v_reason) not between 8 and 500 then
    return jsonb_build_object('success', false, 'code', 'VALIDATION_FAILED', 'error', 'A scoped case, revision, operator and reason are required.');
  end if;
  v_hash := encode(sha256(convert_to(jsonb_build_object('kind','support_case_lifecycle',
    'lodge_id',p_lodge_id,'ticket_id',p_ticket_id,'expected_updated_at',p_expected_updated_at,
    'action',p_action,'reason',v_reason,'actor_id',p_actor_id,'actor_email',p_actor_email)::text,'UTF8')), 'hex');
  -- The foundation claim helper locks existing rows. Serialize first claims too.
  perform pg_advisory_xact_lock(hashtextextended('cc-support-case:' || p_operation_id::text, 0));
  v_claim := public.command_central_claim_operation(p_operation_id, 'support_case.' || p_action,
    p_lodge_id, null, v_hash, v_reason, p_actor_id, p_actor_email);
  if not coalesce((v_claim->>'ok')::boolean, false) then
    return jsonb_build_object('success',false,'code','DUPLICATE_OPERATION','error',coalesce(v_claim->>'error','Could not claim case operation.'));
  end if;
  if coalesce((v_claim->>'replayed')::boolean, false) then
    return coalesce(v_claim->'result', jsonb_build_object('success',false,'error','Previous case operation has no result.'));
  end if;
  select * into v_ticket from public.support_tickets where id = p_ticket_id and lodge_id = p_lodge_id for update;
  if not found or v_ticket.updated_at is distinct from p_expected_updated_at
     or (p_action = 'archive' and coalesce(lower(v_ticket.status), '') not in ('open','acknowledged','in_progress','resolved','closed'))
     or (p_action = 'restore' and coalesce(lower(v_ticket.status), '') <> 'archived') then
    v_result := jsonb_build_object('success',false,'code','CASE_CHANGED','error','This case changed or is unavailable. Refresh before reviewing again.');
    perform public.command_central_fail_operation(p_operation_id, v_result);
    return v_result;
  end if;
  v_status := case when p_action = 'archive' then 'archived' else 'open' end;
  v_updated := clock_timestamp();
  update public.support_tickets set status = v_status, updated_at = v_updated where id = p_ticket_id and lodge_id = p_lodge_id;
  v_result := jsonb_build_object('success',true,'operation_id',p_operation_id,'id',p_ticket_id,
    'lodge_id',p_lodge_id,'status',v_status,'updated_at',v_updated);
  insert into public.command_central_audit_events(operation_id,event_type,target_lodge_id,actor_id,actor_email,reason,before_state,after_state)
  values (p_operation_id,'support_case.' || p_action,p_lodge_id,p_actor_id,p_actor_email,v_reason,
    jsonb_build_object('id',p_ticket_id,'status',v_ticket.status,'updated_at',v_ticket.updated_at),v_result);
  perform public.log_admin_audit(p_lodge_id::text,v_ticket.lodge_name,'support_ticket_' || case when p_action = 'archive' then 'archived' else 'restored' end,
    p_actor_id,p_actor_email,'support_ticket',p_ticket_id::text,jsonb_build_object('reason',v_reason,'operation_id',p_operation_id,'from_status',v_ticket.status,'to_status',v_status));
  perform public.command_central_complete_operation(p_operation_id, v_result);
  return v_result;
end;
$$;

revoke all on function public.command_central_support_page(uuid,text,integer,timestamptz,timestamptz,uuid) from public, anon, authenticated;
revoke all on function public.command_central_transition_support_case(uuid,uuid,uuid,timestamptz,text,text,uuid,text) from public, anon, authenticated;
grant execute on function public.command_central_support_page(uuid,text,integer,timestamptz,timestamptz,uuid) to service_role;
grant execute on function public.command_central_transition_support_case(uuid,uuid,uuid,timestamptz,text,text,uuid,text) to service_role;
notify pgrst, 'reload schema';
commit;
