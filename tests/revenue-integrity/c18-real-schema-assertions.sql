\set ON_ERROR_STOP on
set search_path = public;

create temp table c18_results(label text, result jsonb);
grant all on c18_results to anon;
insert into public.users(id,lodge_id,name,email,role,password_hash,pin_hash,status)
values
 ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','Requester','requester@example.test','manager','x',extensions.crypt('requester-pin',extensions.gen_salt('bf')),'active'),
 ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','11111111-1111-1111-1111-111111111111','Approver','approver@example.test','admin','x',extensions.crypt('approver-pin',extensions.gen_salt('bf')),'active');
insert into public.app_sessions(id,token_hash,session_type,user_id,lodge_id,role,expires_at)
values('cccccccc-cccc-cccc-cccc-cccccccccccc',public.app_hash_token('requester-token'),'desktop','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','11111111-1111-1111-1111-111111111111','manager',now()+interval '1 day');
insert into public.bookings(id,lodge_id,status,total_amount,amount_paid,charges_total,payment_status,check_in,check_out)
values
 ('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111','confirmed',100,100,0,'paid','2030-01-01','2030-01-02'),
 ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111','confirmed',100,100,0,'paid','2030-01-01','2030-01-02');
insert into public.payments(id,booking_id,lodge_id,amount,method,type,paid_at,recorded_by,idempotency_key)
values
 ('ffffffff-ffff-ffff-ffff-ffffffffffff','dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',100,'manual','payment',now(),'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','original-dddd'),
 ('99999999-9999-9999-9999-999999999999','eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111',100,'manual','payment',now(),'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','original-eeee');

set role anon;
select set_config('request.jwt.claim.role','anon',false);
select set_config('request.headers','{"x-boroko-session":"requester-token"}',false);

-- self approval cannot work, even with a caller-supplied approver id
do $$ begin
 begin
   perform public.approve_booking_refund('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',0,'refund','','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','','','self-approval-key');
   raise exception 'self approval unexpectedly succeeded';
 exception when others then
   if sqlerrm like '%self approval unexpectedly succeeded%' then raise; end if;
 end;
end $$;

-- caller assertion without a server-created PIN challenge cannot work
do $$ begin
 begin
   perform public.approve_booking_refund('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',0,'refund','','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','','','forged-approver-key');
   raise exception 'forged approver unexpectedly succeeded';
 exception when others then
   if sqlerrm like '%forged approver unexpectedly succeeded%' then raise; end if;
 end;
end $$;

-- original 10-arg installed form: verify + approve + exact replay + conflict rejection
insert into c18_results
select 'verify',public.verify_refund_approver_pin('11111111-1111-1111-1111-111111111111','approver-pin');
insert into c18_results
select 'approved',public.approve_booking_refund('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',0,'refund','real schema test','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','proof-1','approved','c18-real-schema-key');
insert into c18_results
select 'replay',public.approve_booking_refund('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',0,'refund','real schema test','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','proof-1','approved','c18-real-schema-key');

do $$ begin
 begin
   perform public.approve_booking_refund('dddddddd-dddd-dddd-dddd-dddddddddddd','11111111-1111-1111-1111-111111111111',0,'refund','CHANGED PAYLOAD','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','proof-1','approved','c18-real-schema-key');
   raise exception 'conflicting replay unexpectedly succeeded';
 exception when others then
   if sqlerrm like '%conflicting replay unexpectedly succeeded%' then raise; end if;
 end;
end $$;

-- original installed 9-arg form remains executable and safe
insert into c18_results select 'verify9',public.verify_refund_approver_pin('11111111-1111-1111-1111-111111111111','approver-pin');
insert into c18_results
select 'approved9',public.approve_booking_refund('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee','11111111-1111-1111-1111-111111111111',0,'refund','legacy nine','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','proof-9','approved');

reset role;
select set_config('request.jwt.claim.role','postgres',false);
select set_config('request.headers','{}',false);
select jsonb_pretty(jsonb_object_agg(label,result)) from c18_results;

do $$ declare v_results jsonb; begin
 select jsonb_object_agg(label,result) into v_results from c18_results;
 if not coalesce((v_results->'approved'->>'success')::boolean,false) then raise exception '10-arg refund failed: %',v_results; end if;
 if not coalesce((v_results->'replay'->>'idempotent')::boolean,false) then raise exception 'exact replay not idempotent: %',v_results; end if;
 if not coalesce((v_results->'approved9'->>'success')::boolean,false) then raise exception '9-arg refund failed: %',v_results; end if;
 if (select count(*) from public.payments where booking_id='dddddddd-dddd-dddd-dddd-dddddddddddd' and type='refund') <> 1 then raise exception 'refund ledger duplicated'; end if;
 if (select count(*) from public.refund_approval_requests where lodge_id='11111111-1111-1111-1111-111111111111') <> 2 then raise exception 'approval request count mismatch'; end if;
 if not has_function_privilege('anon','public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text)','EXECUTE') then raise exception 'installed 9-arg grant lost'; end if;
 if not has_function_privilege('anon','public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text,text)','EXECUTE') then raise exception 'installed 10-arg grant lost'; end if;
end $$;

select 'PASS: C-18 real-schema disposable assertions' as result;
