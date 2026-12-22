-- Run only in the disposable fixture database after the source migration.
insert into public.support_tickets(id,lodge_id,lodge_name,title,status,priority,created_at,updated_at)
select md5(i::text)::uuid, '00000000-0000-4000-8000-000000000001'::uuid, 'Same name', 'Case ' || i,
  case when i <= 17 then 'open' else 'resolved' end, case when i <= 3 then 'High' else 'Normal' end,
  case when i = 22 then null else '2026-12-21 10:00:00+00'::timestamptz end, '2026-12-21 11:00:00+00'::timestamptz
from generate_series(1,22) i;
insert into public.support_tickets values (md5('other')::uuid,'00000000-0000-4000-8000-000000000002','Same name','Other','open','High',null,now(),now());
do $$ begin
  if has_function_privilege('authenticated','public.command_central_support_page(uuid,text,integer,timestamptz,timestamptz,uuid)','execute')
     or has_function_privilege('anon','public.command_central_transition_support_case(uuid,uuid,uuid,timestamptz,text,text,uuid,text)','execute') then
    raise exception 'Unexpected public function grant';
  end if;
end; $$;
set role service_role;
do $$
declare
  company uuid := '00000000-0000-4000-8000-000000000001';
  other_company uuid := '00000000-0000-4000-8000-000000000002';
  actor uuid := '00000000-0000-4000-8000-000000000003';
  op uuid := '00000000-0000-4000-8000-000000000004';
  first_page jsonb; second_page jsonb; active_page jsonb; result jsonb; replay jsonb; last_row jsonb; ticket uuid;
begin
  first_page := public.command_central_support_page(company,null,20,null,null,null);
  if (first_page->>'total')::int <> 22 or (first_page->>'open_count')::int <> 17
     or (first_page->>'high_count')::int <> 3 or jsonb_array_length(first_page->'rows') <> 20
     or not (first_page->>'has_more')::boolean then raise exception 'Incorrect first page: %', first_page; end if;
  last_row := first_page->'rows'->19;
  second_page := public.command_central_support_page(company,null,20,(first_page->>'as_of')::timestamptz,
    (last_row->>'created_at')::timestamptz,(last_row->>'id')::uuid);
  if jsonb_array_length(second_page->'rows') <> 2 or (second_page->>'has_more')::boolean
    or first_page->'rows' @> jsonb_build_array(second_page->'rows'->0) then raise exception 'Bad tied cursor: %', second_page; end if;
  active_page := public.command_central_support_page(company,'active',100,null,null,null);
  if (active_page->>'filtered_total')::int <> 17 or jsonb_array_length(active_page->'rows') <> 17 then raise exception 'Bad active filter'; end if;
  ticket := (first_page->'rows'->0->>'id')::uuid;
  result := public.command_central_transition_support_case(op,company,ticket,'2026-12-21 11:00:00+00','archive','Reviewed duplicate case',actor,'operator@example.test');
  if not (result->>'success')::boolean or result->>'status' <> 'archived' then raise exception 'Archive failed: %', result; end if;
  replay := public.command_central_transition_support_case(op,company,ticket,'2026-12-21 11:00:00+00','archive','Reviewed duplicate case',actor,'operator@example.test');
  if replay <> result then raise exception 'Replay changed receipt'; end if;
  replay := public.command_central_transition_support_case(op,company,ticket,'2026-12-21 11:00:00+00','archive','Changed request reason',actor,'operator@example.test');
  if replay->>'code' <> 'DUPLICATE_OPERATION' then raise exception 'Changed payload accepted'; end if;
  replay := public.command_central_transition_support_case('00000000-0000-4000-8000-000000000005',other_company,ticket,
    '2026-12-21 11:00:00+00','archive','Wrong company review',actor,null);
  if replay->>'code' <> 'CASE_CHANGED' then raise exception 'Wrong company accepted'; end if;
  replay := public.command_central_transition_support_case('00000000-0000-4000-8000-000000000006',company,ticket,
    '2026-12-21 11:00:00+00','restore','Stale revision review',actor,null);
  if replay->>'code' <> 'CASE_CHANGED' then raise exception 'Stale revision accepted'; end if;
  replay := public.command_central_transition_support_case('00000000-0000-4000-8000-000000000007',company,ticket,
    (result->>'updated_at')::timestamptz,'restore','Restoring reviewed case',actor,null);
  if not (replay->>'success')::boolean or replay->>'status' <> 'open' then raise exception 'Restore failed'; end if;
end; $$;
reset role;
do $$ begin
  if (select count(*) from public.command_central_audit_events) <> 2 or (select count(*) from public.activity_logs) <> 2 then
    raise exception 'Audit duplicated or missing';
  end if;
end; $$;
