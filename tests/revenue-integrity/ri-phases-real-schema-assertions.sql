\set ON_ERROR_STOP on
set search_path=public;
set role anon; select set_config('request.jwt.claim.role','anon',false); select set_config('request.headers','{"x-boroko-session":"requester-token"}',false);
create temp table ri_test_results(label text,result jsonb); grant all on ri_test_results to anon;

-- operating mode scoped to this lodge; no reception cash-up
insert into ri_test_results select 'mode',ri_set_operating_mode('11111111-1111-1111-1111-111111111111','accounts_office_manual');
-- configure cutoff at current UTC time for this synthetic run
reset role; select set_config('request.jwt.claim.role','postgres',false);
update ri_policy set timezone='UTC',independent_nightly_cutoff=((now() at time zone 'UTC')::time),independent_count_required=true where lodge_id='11111111-1111-1111-1111-111111111111';
set role anon; select set_config('request.jwt.claim.role','anon',false); select set_config('request.headers','{"x-boroko-session":"requester-token"}',false);
insert into ri_test_results select 'cutoff',ri_capture_occupancy_cutoff('11111111-1111-1111-1111-111111111111',(now() at time zone 'UTC')::date,'ri-cutoff-test');
insert into ri_test_results select 'count',ri_record_physical_count('11111111-1111-1111-1111-111111111111',(select result->>'id' from ri_test_results where label='cutoff')::uuid,'walk',0,'[]','{"independent_walk":true}','ri-independent-count',null,false);
insert into ri_test_results select 'reconciliation',ri_run_reconciliation_v2('11111111-1111-1111-1111-111111111111',(now() at time zone 'UTC')::date,'ri-v2-test');
insert into ri_test_results select 'guest',ri_record_guest_report('11111111-1111-1111-1111-111111111111','missing_receipt',null,'no receipt','{"source":"test"}',null,'ri-guest-test');
insert into ri_test_results select 'consent',ri_set_whatsapp_consent('11111111-1111-1111-1111-111111111111','+10000000000',true,'synthetic test','ri-consent-test');
insert into ri_test_results select 'whatsapp',ri_queue_whatsapp('11111111-1111-1111-1111-111111111111',(select id from ri_owner_case where operation_key like 'guest-report:%' order by created_at desc limit 1),'+10000000000','owner_alert','{"test":true}','ri-whatsapp-test');
reset role; select set_config('request.jwt.claim.role','postgres',false); select set_config('request.headers','{}',false);
select jsonb_pretty(jsonb_object_agg(label,result)) from ri_test_results;
do $$ declare v jsonb; begin
 select jsonb_object_agg(label,result) into v from ri_test_results;
 if coalesce(v->'count'->>'status','')<>'complete' then raise exception 'independent count not complete: %',v; end if;
 if coalesce((v->'count'->>'qualified')::boolean,false) is not true then raise exception 'independent count not qualified'; end if;
 if coalesce(v->'reconciliation'->>'calculation_version','')<>'financial-reconciliation-v2' then raise exception 'v2 missing'; end if;
 if coalesce((v->'reconciliation'->>'v1_unchanged')::boolean,false) is not true then raise exception 'v1 not retained'; end if;
 if not coalesce((v->'mode'->>'no_reception_cashup')::boolean,false) then raise exception 'accounts mode not scoped'; end if;
 if not coalesce((v->'guest'->>'receipt_required')::boolean is not null,false) then null; end if;
 if coalesce((v->'guest'->>'receipt_required')::boolean,true) then raise exception 'guest missing-receipt report required receipt'; end if;
 if coalesce(v->'whatsapp'->>'status','')<>'not_configured' then raise exception 'WhatsApp not not_configured'; end if;
 if coalesce((v->'whatsapp'->>'sent')::boolean,false) then raise exception 'WhatsApp falsely sent'; end if;
 if not coalesce((v->'whatsapp'->>'no_sms')::boolean,false) then raise exception 'SMS fallback'; end if;
 if not exists(select 1 from ri_whatsapp_delivery_event where durable_status='not_configured') then raise exception 'durable not_configured event missing'; end if;
 if not exists(select 1 from ri_owner_case where case_type='guest_receipt_missing_receipt') then raise exception 'owner case not persisted'; end if;
end $$;
select 'PASS: additive phases 0-7 real-schema runtime' as result;
