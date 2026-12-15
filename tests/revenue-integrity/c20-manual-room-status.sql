-- C-20 synthetic acceptance. Requires real schema + migrations through C-20.
-- No production use. Original `update_room` internal is exercised through public contract.
\set ON_ERROR_STOP on
begin;
insert into public.rooms(id,lodge_id,room_number,status,room_type)
values('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','C20','available','room');
insert into public.users(id,lodge_id,name,email,role,password_hash,status)
values('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','C20','c20@example.invalid','manager','x','active');
insert into public.app_sessions(id,token_hash,session_type,user_id,lodge_id,role,expires_at)
values('44444444-4444-4444-4444-444444444444',public.app_hash_token('c20-test-token'),'desktop','33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','manager',now()+interval '1 hour');
select set_config('request.jwt.claim.role','anon',true);
select set_config('request.headers','{"x-boroko-session":"c20-test-token"}',true);
set local role anon;
do $c20$
declare v_result jsonb;
begin
 v_result:=public.update_room('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111',
   jsonb_build_object('status','occupied','manual_reason','C-20 disposable check','operation_key','c20-test-key'),null);
 if not coalesce((v_result->>'success')::boolean,false) then raise exception 'update_room rejected: %',v_result; end if;
 if not coalesce((v_result->>'occupancy_conflict')::boolean,false) then raise exception 'occupancy conflict not detected'; end if;
 if not exists(select 1 from public.ri_manual_room_status_event e where e.room_id='22222222-2222-2222-2222-222222222222' and e.operation_key='c20-test-key' and e.new_status='occupied') then raise exception 'manual event missing'; end if;
 if not exists(select 1 from public.room_status_audit a where a.room_id='22222222-2222-2222-2222-222222222222' and a.action='manual_room_status_changed' and a.new_status='occupied') then raise exception 'room audit missing'; end if;
 if not exists(select 1 from public.ri_reconciliation_v2 r where r.lodge_id='11111111-1111-1111-1111-111111111111' and r.category='manual_room_status' and r.operation_key='manual-room:c20-test-key') then raise exception 'reconciliation missing'; end if;
 if not exists(select 1 from public.ri_owner_case c where c.lodge_id='11111111-1111-1111-1111-111111111111' and c.case_type='manual_room_status') then raise exception 'owner case missing'; end if;
 -- prove original non-status fields are not reapplied on retry; capability is rechecked by public RPC
 v_result:=public.update_room('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111',
   jsonb_build_object('status','occupied','room_number','SHOULD-NOT-REAPPLY','manual_reason','retry','operation_key','c20-test-key'),null);
 if not coalesce((v_result->>'idempotent')::boolean,false) then raise exception 'retry not idempotent'; end if;
end $c20$;
rollback;
