\set ON_ERROR_STOP on
-- Real-schema C-24 emergency + replay check; all synthetic rows are rolled back.
begin;
-- Reuse the active manager + session created by c18-real-schema-assertions.
reset role;
select set_config('request.jwt.claim.role','anon',true);
select set_config('request.headers','{"x-boroko-session":"requester-token"}',true);
set local role anon;

do $c24$
declare
 v_payload jsonb:=jsonb_build_object('event_type','emergency','key_label','K-1','operation_key','c24-real-emergency','reason','Lost key; staff recovery','purpose','lost key','source_reference','paper-register-1');
 v_first jsonb;
 v_replay jsonb;
 v_event_id uuid;
begin
 v_first:=public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',v_payload);
 v_replay:=public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',v_payload);
 if not coalesce((v_first->>'success')::boolean,false) then raise exception 'C-24 emergency rejected: %',v_first; end if;
 if not coalesce((v_replay->>'already_recorded')::boolean,false) then raise exception 'C-24 exact replay not recognized'; end if;
 if v_first->>'event_id' is distinct from v_replay->>'event_id' then raise exception 'C-24 replay changed event identity'; end if;
 v_event_id:=nullif(v_first->>'event_id','')::uuid;
 if v_event_id is null then raise exception 'C-24 event id missing: %',v_first; end if;
 if not exists(select 1 from public.lodge_key_register_events e where e.id=v_event_id and e.original_payload=v_payload and e.actor_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then raise exception 'C-24 original evidence missing'; end if;
 if not exists(select 1 from public.ri_owner_case c where c.lodge_id='11111111-1111-1111-1111-111111111111' and c.case_type='c24_emergency' and c.operation_key='c24-emergency:c24-real-emergency' and c.original_evidence=v_payload and c.status='open') then raise exception 'C-24 durable emergency owner case missing'; end if;
 if (select count(*) from public.ri_owner_case c where c.operation_key='c24-emergency:c24-real-emergency')<>1 then raise exception 'C-24 replay duplicated owner case'; end if;
end $c24$;

do $c24$
begin
 begin
  perform public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',jsonb_build_object('event_type','emergency','key_label','CHANGED','operation_key','c24-real-emergency','reason','changed','purpose','lost key','source_reference','paper-register-1'));
  raise exception 'C-24 changed replay unexpectedly succeeded';
 exception when others then
  if sqlerrm='C-24 changed replay unexpectedly succeeded' then raise; end if;
 end;
end $c24$;

reset role;
select 'PASS: C-24 real-schema emergency + original payload + exact replay' as result;
rollback;
