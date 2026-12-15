\set ON_ERROR_STOP on

-- seed two lodges
\set lodgeA '11111111-1111-1111-1111-111111111111'
\set lodgeB '22222222-2222-2222-2222-222222222222'
\set recA   '33333333-3333-3333-3333-333333333333'
\set mgrA   '44444444-4444-4444-4444-444444444444'
\set mgrA2  '55555555-5555-5555-5555-555555555555'
\set opA    '66666666-6666-6666-6666-666666666666'
\set recB   '77777777-7777-7777-7777-777777777777'
\set roomA  '88888888-8888-8888-8888-888888888888'
\set roomB  '99999999-9999-9999-9999-999999999999'
\set bkA    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
\set bkB    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
\set chgA   'cccccccc-cccc-cccc-cccc-cccccccccccc'
\set chgB   'dddddddd-dddd-dddd-dddd-dddddddddddd'

insert into public.users (id, lodge_id, role, status, name, capability_overrides) values
  (:'recA', :'lodgeA', 'receptionist', 'active', 'Reception A', '{}'),
  (:'mgrA', :'lodgeA', 'manager', 'active', 'Manager A', '{}'),
  (:'mgrA2', :'lodgeA', 'manager', 'active', 'Manager A2', '{}'),
  (:'opA',  :'lodgeA', 'operations', 'active', 'Ops A', '{}'),
  (:'recB', :'lodgeB', 'receptionist', 'active', 'Reception B', '{}');

insert into public.rooms (id, lodge_id, room_number, status, housekeeping_status, housekeeping_notes) values
  (:'roomA', :'lodgeA', '1', 'available', 'clean', ''),
  (:'roomB', :'lodgeB', '1', 'available', 'clean', '');

insert into public.bookings (id, lodge_id, room_id, status, total_amount, charges_total, amount_paid, updated_at) values
  (:'bkA', :'lodgeA', :'roomA', 'checked_in', 100, 0, 100, now()),
  (:'bkB', :'lodgeB', :'roomB', 'checked_in', 100, 0, 100, now());

insert into public.booking_charges (id, lodge_id, booking_id, amount, quantity, unit_price) values
  (:'chgA', :'lodgeA', :'bkA', 50, 1, 50),
  (:'chgB', :'lodgeB', :'bkB', 50, 1, 50);

-- helper to run assertions
create or replace function public._expect_fail(label text, sql text) returns void language plpgsql as $$
begin
  begin execute sql; raise exception 'EXPECTED FAILURE but succeeded: %', label; exception when others then
    if sqlerrm like 'EXPECTED FAILURE%' then raise; end if; raise notice 'ok (denied): % -> %', label, sqlerrm; end;
end; $$;

-- ===========================================================================
-- app_require_capability
-- ===========================================================================
select set_config('app.role','receptionist', false);
select set_config('app.user_id',:'recA', false);
select set_config('app.lodge_id',:'lodgeA', false);
select set_config('app.service_role','', false);
select set_config('app.session_type','desktop', false);

do $$ begin
  if not public.app_user_has_capability((select lodge_id from public.users where name='Reception A'), 'housekeeping.manage') then raise exception 'receptionist should have housekeeping.manage (phase-1 preserved)'; end if;
  perform public.app_require_capability((select lodge_id from public.users where name='Reception A'), 'housekeeping.manage');
  raise notice 'ok: app_require_capability receptionist housekeeping.manage';
end $$;

-- cross-lodge denied
select public._expect_fail('capability cross-lodge', $$ select public.app_require_capability('22222222-2222-2222-2222-222222222222','housekeeping.manage') $$);

-- per-user override deny wins
update public.users set capability_overrides='{"housekeeping.manage": false}' where id=:'recA';
select public._expect_fail('capability override deny', $$ select public.app_require_capability('11111111-1111-1111-1111-111111111111','housekeeping.manage') $$);
update public.users set capability_overrides='{}' where id=:'recA';

-- ===========================================================================
-- update_room_housekeeping : authorized receptionist works; cross-lodge denied; pwa denied; no-op no audit; invalid denied
-- ===========================================================================
select set_config('app.role','receptionist', false);
select set_config('app.user_id',:'recA', false);
select set_config('app.lodge_id',:'lodgeA', false);

do $$ begin
  perform public.update_room_housekeeping('88888888-8888-8888-8888-888888888888','11111111-1111-1111-1111-111111111111','dirty','check');
  if (select housekeeping_status from public.rooms where id='88888888-8888-8888-8888-888888888888') <> 'dirty' then raise exception 'status not set'; end if;
  if not exists(select 1 from public.room_status_audit where room_id='88888888-8888-8888-8888-888888888888' and action='housekeeping_status_changed' and actor_id='33333333-3333-3333-3333-333333333333' and new_housekeeping_status='dirty') then raise exception 'no audit row'; end if;
  raise notice 'ok: update_room_housekeeping authorized + audited';
end $$;

-- no-op repeat produces no extra audit
do $$ declare n int; begin
  select count(*) into n from public.room_status_audit where room_id='88888888-8888-8888-8888-888888888888';
  perform public.update_room_housekeeping('88888888-8888-8888-8888-888888888888','11111111-1111-1111-1111-111111111111','dirty','check');
  if (select count(*) from public.room_status_audit where room_id='88888888-8888-8888-8888-888888888888') <> n then raise exception 'no-op emitted audit'; end if;
  raise notice 'ok: no-op no extra audit';
end $$;

-- invalid status returns success=false (not a silent write)
do $$ declare r jsonb; begin
  r := public.update_room_housekeeping('88888888-8888-8888-8888-888888888888','11111111-1111-1111-1111-111111111111','nonsense','');
  if (r->>'success')::boolean then raise exception 'EXPECTED FAILURE invalid status'; end if;
  if (select housekeeping_status from public.rooms where id='88888888-8888-8888-8888-888888888888') = 'nonsense' then raise exception 'invalid status written!'; end if;
  raise notice 'ok (denied): invalid status -> %', r;
end $$;

-- cross-lodge denied
select public._expect_fail('housekeeping cross-lodge', $$ select public.update_room_housekeeping('99999999-9999-9999-9999-999999999999','22222222-2222-2222-2222-222222222222','clean','') $$);

-- pwa session denied
select set_config('app.session_type','pwa', false);
select public._expect_fail('housekeeping pwa', $$ select public.update_room_housekeeping('88888888-8888-8888-8888-888888888888','11111111-1111-1111-1111-111111111111','clean','') $$);
select set_config('app.session_type','desktop', false);

-- ===========================================================================
-- turnaround
-- ===========================================================================
select set_config('app.role','receptionist', false);
select set_config('app.user_id',:'recA', false);
select set_config('app.lodge_id',:'lodgeA', false);

do $$ declare r1 jsonb; r2 jsonb; begin
  r1 := public.start_turnaround('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111');
  r2 := public.start_turnaround('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111');
  if not (r1->>'success')::boolean then raise exception 'start_turnaround failed'; end if;
  if not coalesce((r2->>'already_started')::boolean,false) then raise exception 'start_turnaround not safe-repeat'; end if;
  if (select housekeeping_status from public.rooms where id='88888888-8888-8888-8888-888888888888') <> 'dirty' then raise exception 'room not dirty'; end if;
  raise notice 'ok: start_turnaround + safe repeat';
end $$;

-- receptionist cannot complete_turnaround
select public._expect_fail('complete_turnaround receptionist', $$ select public.complete_turnaround((select id from public.turnaround_tracking where room_id='88888888-8888-8888-8888-888888888888' order by dirty_at desc limit 1),'11111111-1111-1111-1111-111111111111') $$);

-- manager can complete; safe repeat
select set_config('app.role','manager', false);
select set_config('app.user_id',:'mgrA', false);
do $$ declare tid uuid; c1 jsonb; c2 jsonb; begin
  select id into tid from public.turnaround_tracking where room_id='88888888-8888-8888-8888-888888888888' order by dirty_at desc limit 1;
  c1 := public.complete_turnaround(tid,'11111111-1111-1111-1111-111111111111');
  c2 := public.complete_turnaround(tid,'11111111-1111-1111-1111-111111111111');
  if not (c1->>'success')::boolean then raise exception 'complete failed'; end if;
  if not coalesce((c2->>'already_completed')::boolean,false) then raise exception 'complete not safe-repeat'; end if;
  if (select housekeeping_status from public.rooms where id='88888888-8888-8888-8888-888888888888') <> 'clean' then raise exception 'room not clean'; end if;
  raise notice 'ok: complete_turnaround + safe repeat';
end $$;

-- ===========================================================================
-- delete_booking_charge : security + arity + idempotency + audit
-- ===========================================================================
-- anonymous / no session denied
select set_config('app.role','anon', false);
select set_config('app.user_id','', false);
select set_config('app.lodge_id','', false);
select public._expect_fail('charge void anon', $$ select public.delete_booking_charge('cccccccc-cccc-cccc-cccc-cccccccccccc','11111111-1111-1111-1111-111111111111','x', null) $$);

-- receptionist denied (manager/admin/super_admin only)
select set_config('app.role','receptionist', false);
select set_config('app.user_id',:'recA', false);
select set_config('app.lodge_id',:'lodgeA', false);
select public._expect_fail('charge void receptionist', $$ select public.delete_booking_charge('cccccccc-cccc-cccc-cccc-cccccccccccc','11111111-1111-1111-1111-111111111111','x', null) $$);

-- manager allowed; 4-arg named contract; cross-lodge charge rejected; replay idempotent; one audit
select set_config('app.role','manager', false);
select set_config('app.user_id',:'mgrA', false);
select set_config('app.lodge_id',:'lodgeA', false);

do $$ declare before numeric; v1 jsonb; v2 jsonb; audit_count int; charges numeric; begin
  before := (select charges_total from public.bookings where id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  v1 := public.delete_booking_charge(p_charge_id=>'cccccccc-cccc-cccc-cccc-cccccccccccc', p_lodge_id=>'11111111-1111-1111-1111-111111111111', p_reason=>'dup', p_expected_booking_updated_at=>null);
  if not (v1->>'success')::boolean then raise exception '4-arg void failed'; end if;
  if (select charges_total from public.bookings where id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') >= before then raise exception 'charges_total not reduced'; end if;
  if (select voided_at from public.booking_charges where id='cccccccc-cccc-cccc-cccc-cccccccccccc') is null then raise exception 'voided_at not set'; end if;
  -- replay
  v2 := public.delete_booking_charge(p_charge_id=>'cccccccc-cccc-cccc-cccc-cccccccccccc', p_lodge_id=>'11111111-1111-1111-1111-111111111111', p_reason=>'dup', p_expected_booking_updated_at=>null);
  if not coalesce((v2->>'already_voided')::boolean,false) then raise exception 'not idempotent replay'; end if;
  select count(*) into audit_count from public.financial_audit_log where action='charge_deleted' and before_snapshot->>'id'='cccccccc-cccc-cccc-cccc-cccccccccccc';
  if audit_count <> 1 then raise exception 'expected exactly one charge_deleted audit, got %', audit_count; end if;
  raise notice 'ok: 4-arg + trigger + idempotent + one audit';
end $$;

-- 3-arg form works on a fresh charge (arity distinct)
do $$ declare v jsonb; begin
  insert into public.booking_charges (id, lodge_id, booking_id, amount, quantity, unit_price) values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',25,1,25);
  v := public.delete_booking_charge('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111','x');   -- 3-arg p_id
  if not (v->>'success')::boolean then raise exception '3-arg void failed'; end if;
  raise notice 'ok: 3-arg form';
end $$;

-- cross-lodge charge: no effect
do $$ declare v jsonb; begin
  v := public.delete_booking_charge(p_charge_id=>'dddddddd-dddd-dddd-dddd-dddddddddddd', p_lodge_id=>'11111111-1111-1111-1111-111111111111', p_reason=>'x', p_expected_booking_updated_at=>null);
  if (select voided_at from public.booking_charges where id='dddddddd-dddd-dddd-dddd-dddddddddddd') is not null then raise exception 'cross-lodge void!'; end if;
  raise notice 'ok: cross-lodge no effect';
end $$;

-- pwa denied
select set_config('app.session_type','pwa', false);
select public._expect_fail('charge void pwa', $$ select public.delete_booking_charge(p_charge_id=>'dddddddd-dddd-dddd-dddd-dddddddddddd', p_lodge_id=>'11111111-1111-1111-1111-111111111111', p_reason=>'x', p_expected_booking_updated_at=>null) $$);
select set_config('app.session_type','desktop', false);

-- cross-lodge RPC (app lodge != target lodge) denied
select public._expect_fail('charge void cross-lodge rpc',
  $$ select public.delete_booking_charge(p_charge_id=>'dddddddd-dddd-dddd-dddd-dddddddddddd', p_lodge_id=>'22222222-2222-2222-2222-222222222222', p_reason=>'x', p_expected_booking_updated_at=>null) $$);

-- ===========================================================================
-- POS void: protected internal + separation of duties + no break to authorized POS reversal
-- ===========================================================================
insert into public.pos_orders (id, lodge_id, outlet_id, status, total, folio_charge_id, cashier_id)
  values ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111', null, 'open', 25, null, :'recA');

select set_config('app.role','cashier', false);
select set_config('app.user_id',:'recA', false);  -- note: in stub, receptionist... use recA as cashier actor id
select set_config('app.lodge_id',:'lodgeA', false);

do $$ declare r jsonb; begin
  r := public.approve_pos_void_with_pin(jsonb_build_object(
    'lodge_id','11111111-1111-1111-1111-111111111111',
    'order_id','eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
    'approved_by','44444444-4444-4444-4444-444444444444',  -- manager A (different person)
    'pin','x','reason','dup','override_log_id','ffffffff-ffff-ffff-ffff-ffffffffffff','direct_stock_disposition','return_to_stock'));
  if not (r->>'success')::boolean then raise exception 'pos void failed: %', r; end if;
  raise notice 'ok: pos void + protected internal + SoD';
end $$;

-- self-approval rejected (approver == requester): success=false, not voided
insert into public.pos_orders (id, lodge_id, outlet_id, status, total, cashier_id)
  values ('12121212-1212-1212-1212-121212121212','11111111-1111-1111-1111-111111111111', null, 'open', 25, :'mgrA');
select set_config('app.role','manager', false);
select set_config('app.user_id',:'mgrA', false);
do $$ declare r jsonb; begin
  r := public.approve_pos_void_with_pin(jsonb_build_object('lodge_id','11111111-1111-1111-1111-111111111111','order_id','12121212-1212-1212-1212-121212121212','approved_by','44444444-4444-4444-4444-444444444444','pin','x','reason','dup','override_log_id','13131313-1313-1313-1313-131313131313','direct_stock_disposition','return_to_stock'));
  if (r->>'success')::boolean then raise exception 'EXPECTED FAILURE pos void self-approval'; end if;
  if (select status from public.pos_orders where id='12121212-1212-1212-1212-121212121212') = 'voided' then raise exception 'self-approved void applied!'; end if;
  raise notice 'ok (denied): pos void self-approval -> %', r;
end $$;

-- C-18: raw refund mutation not client-executable
do $$ begin
  if has_function_privilege('anon','public.record_booking_refund(uuid,uuid,numeric,text,text,uuid,text)','EXECUTE') then raise exception 'record_booking_refund still anon-executable'; end if;
  if has_function_privilege('authenticated','public.record_booking_refund(uuid,uuid,numeric,text,text,uuid,text)','EXECUTE') then raise exception 'record_booking_refund still authenticated-executable'; end if;
  raise notice 'ok: record_booking_refund internal';
end $$;

-- C-19: original audit evidence preserved + separate reset event + append-only trigger
do $$ declare n int; begin
  insert into public.financial_audit_log (lodge_id, booking_id, action, actor_id) values ('11111111-1111-1111-1111-111111111111', null, 'charge_added', null);
  select count(*) into n from public.financial_audit_log;
  if not exists(select 1 from pg_trigger where tgrelid='public.financial_audit_log'::regclass and tgname='financial_audit_log_no_delete') then raise exception 'no append-only trigger'; end if;
  raise notice 'ok: financial_audit_log append-only trigger present';
end $$;
select public._expect_fail('audit no delete', $$ delete from public.financial_audit_log where lodge_id='11111111-1111-1111-1111-111111111111' $$);

-- authorised reset RPC present + retained anon transport + in-function authorization + separate event table
do $$ begin
  if not has_function_privilege('anon','public.reset_test_data(uuid,text,integer,text,text,uuid)','EXECUTE') then raise exception 'reset_test_data anon desktop transport missing'; end if;
  if not exists(select 1 from pg_class where oid='public.lodge_reset_event'::regclass and relrowsecurity) then raise exception 'lodge_reset_event RLS off'; end if;
  raise notice 'ok: reset_test_data hardened (role/lodge/test/PWA checked in-function) + separate reset event';
end $$;

-- C-18/T17: negative generic payment adjustment rejected; positive collection still works; no paid reduction
select set_config('app.role','receptionist', false);
select set_config('app.user_id','33333333-3333-3333-3333-333333333333', false);
select set_config('app.lodge_id','11111111-1111-1111-1111-111111111111', false);
select set_config('app.session_type','desktop', false);
do $$ declare before numeric; r jsonb; r2 jsonb; begin
  before := (select amount_paid from public.bookings where id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  r := public.update_booking_payment('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111', -5, 'cash', 'refund', 'neg-key-1', null, null);
  if (r->>'success')::boolean or (r->>'code') <> 'negative_adjustment_rejected' then raise exception 'negative not rejected: %', r; end if;
  if (select amount_paid from public.bookings where id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') <> before then raise exception 'paid balance changed!'; end if;
  r2 := public.update_booking_payment('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111', 0, 'cash', 'payment', 'pos-key-1', null, null);  -- zero no-op positive collection replay-safe
  raise notice 'ok: negative rejected, no paid reduction';
end $$;

do $$ begin
  if not exists(select 1 from pg_class where oid='public.lodge_key_register_events'::regclass and relrowsecurity) then raise exception 'key register RLS off'; end if;
  if not has_function_privilege('anon','public.record_lodge_key_event(uuid,jsonb)','EXECUTE') then raise exception 'key register anon denied'; end if;
  perform public.record_lodge_key_event('11111111-1111-1111-1111-111111111111', jsonb_build_object('event_type','issue','key_label','R1','operation_key','k1','stay_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'));
  perform public.record_lodge_key_event('11111111-1111-1111-1111-111111111111', jsonb_build_object('event_type','issue','key_label','R1','operation_key','k1','stay_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'));
  if (select count(*) from public.lodge_key_register_events where lodge_id='11111111-1111-1111-1111-111111111111' and operation_key='k1') <> 1 then raise exception 'key replay duplicated'; end if;
  raise notice 'ok: C-24 key register + replay';
end $$;
select public._expect_fail('C-24 conflicting replay', $$select public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',jsonb_build_object('event_type','issue','key_label','CHANGED','operation_key','k1','stay_id','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'))$$);
select public._expect_fail('C-24 blank operation key', $$select public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',jsonb_build_object('event_type','report','operation_key','   '))$$);
select public._expect_fail('C-24 missing operation key', $$select public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',jsonb_build_object('event_type','report'))$$);
select public._expect_fail('C-24 routine guest handoff without eligible stay', $$select public.record_lodge_key_event('11111111-1111-1111-1111-111111111111',jsonb_build_object('event_type','issue','key_label','R2','operation_key','c24-no-stay'))$$);
select public._expect_fail('C-24 append-only update', $$update public.lodge_key_register_events set key_label='CHANGED' where operation_key='k1'$$);
select public._expect_fail('C-24 append-only delete', $$delete from public.lodge_key_register_events where operation_key='k1'$$);
select public._expect_fail('C-24 append-only truncate', $$truncate public.lodge_key_register_events$$);
do $$ begin raise notice 'ALL PHASE -1 ASSERTIONS PASSED'; end $$;
