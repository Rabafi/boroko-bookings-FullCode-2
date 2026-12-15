\set ON_ERROR_STOP on
-- Full-schema prepayment + independent approval acceptance; rolled back.
begin;
set local search_path=public,extensions;

insert into public.customers(id,lodge_id,name,email)
values('e1000000-0000-4000-8000-000000000001','11111111-1111-1111-1111-111111111111','Prepayment test','prepayment@example.invalid');
insert into public.users(id,lodge_id,name,email,role,password_hash,pin_hash,status,capability_overrides)
values
 ('e1000000-0000-4000-8000-000000000002','11111111-1111-1111-1111-111111111111','Prepayment requester','requester-prepayment@example.invalid','manager','x','x','active','{}'),
 ('e1000000-0000-4000-8000-000000000003','11111111-1111-1111-1111-111111111111','Prepayment approver','approver-prepayment@example.invalid','admin','x',extensions.crypt('full-prepayment-approver-pin',extensions.gen_salt('bf')),'active','{}');
insert into public.app_sessions(id,token_hash,session_type,user_id,lodge_id,role,expires_at)
values('e1000000-0000-4000-8000-000000000004',public.app_hash_token('full-prepayment-requester-token'),'desktop','e1000000-0000-4000-8000-000000000002','11111111-1111-1111-1111-111111111111','manager',now()+interval '1 hour');
insert into public.customer_credit_ledger(id,lodge_id,customer_id,entry_type,amount,method,reference,notes,recorded_by,idempotency_key)
values('e1000000-0000-4000-8000-000000000005','11111111-1111-1111-1111-111111111111','e1000000-0000-4000-8000-000000000001','receipt',100,'manual','full-prepayment-seed','synthetic full-schema seed','e1000000-0000-4000-8000-000000000002','full-prepayment-seed');

select set_config('request.jwt.claim.role','anon',true);
select set_config('request.headers','{"x-boroko-session":"full-prepayment-requester-token"}',true);
select set_config('app.service_role','',true);
set local role anon;

-- Package entitlement is still enforced on a non-service session.
do $prepayment_denied$
begin
 begin
  perform public._prepayments_require_capability('11111111-1111-1111-1111-111111111111','prepayments.refund');
  raise exception 'prepayment entitlement check unexpectedly passed';
 exception when others then
  if sqlerrm='prepayment entitlement check unexpectedly passed' then raise; end if;
 end;
end $prepayment_denied$;

-- This is a database role name, not a service-role secret. Prepayment entitlement
-- bypass is separately rechecked against independent approver capabilities.
select set_config('request.jwt.claim.role','service_role',true);
select set_config('app.service_role','service_role',true);
set local role service_role;

do $full_prepayment$
declare
 v_lodge uuid:='11111111-1111-1111-1111-111111111111';
 v_customer uuid:='e1000000-0000-4000-8000-000000000001';
 v_requester uuid:='e1000000-0000-4000-8000-000000000002';
 v_approver uuid:='e1000000-0000-4000-8000-000000000003';
 v_refund_key text:='full-prepayment-refund-001';
 v_reverse_key text:='full-prepayment-reverse-001';
 v_refund_payload jsonb;
 v_reverse_payload jsonb;
 v_first jsonb;
 v_replay jsonb;
 v_reversed jsonb;
 v_entry_id uuid;
 v_verify jsonb;
begin
 -- Canonical payload hash is scale-sensitive (md5(payload::text)); refund_customer_credit rebuilds amount as round(p_amount,2) numeric (scale 2 => "25.00"). Match it exactly so _ri_consume_independent_approval finds the bound challenge.
 v_refund_payload:=jsonb_build_object('lodge_id',v_lodge,'customer_id',v_customer,'amount',round(25::numeric,2),'method','manual','reference','full-prepayment-refund-reference','notes','full prepayment test','operation_key',v_refund_key);
 v_verify:=public.ri_verify_independent_approval(v_lodge,'prepayments.refund','full-prepayment-approver-pin',v_refund_key,'refund_customer_credit',v_refund_payload);
 if not coalesce((v_verify->>'success')::boolean,false) then raise exception 'independent verification failed: %',v_verify; end if;
 v_first:=public.refund_customer_credit(v_lodge,v_customer,25,'manual',v_refund_key,'full-prepayment-refund-reference','full prepayment test',v_requester,v_approver);
 if not coalesce((v_first->>'success')::boolean,false) then raise exception 'prepayment refund failed: %',v_first; end if;
 if not coalesce((v_first->>'independent_approval')::boolean,false) then raise exception 'independent prepayment approval missing'; end if;
 if nullif(v_first->>'approved_by','')::uuid is distinct from v_approver then raise exception 'approver identity not bound'; end if;
 v_entry_id:=nullif(v_first->>'entry_id','')::uuid;
 if v_entry_id is null then raise exception 'refund entry id missing'; end if;
 if coalesce((v_first->>'balance')::numeric,0)<>75 then raise exception 'refund balance mismatch: %',v_first; end if;

 -- Original key + exact payload replays without a second challenge or ledger row.
 v_replay:=public.refund_customer_credit(v_lodge,v_customer,25,'manual',v_refund_key,'full-prepayment-refund-reference','full prepayment test',v_requester,v_approver);
 if not coalesce((v_replay->>'success')::boolean,false) then raise exception 'prepayment replay failed: %',v_replay; end if;
 if not coalesce((v_replay->>'idempotent')::boolean,false) then raise exception 'prepayment replay not idempotent'; end if;
 -- Ledger count is asserted after reset role: RLS hides customer_credit_ledger rows from service_role in the disposable schema. No second row is created.
 if public.customer_credit_balance(v_lodge,v_customer)<>75 then raise exception 'refund replay changed balance'; end if;

 v_reverse_payload:=jsonb_build_object('lodge_id',v_lodge,'entry_id',v_entry_id,'notes','reverse full-prepayment test','operation_key',v_reverse_key);
 perform public.ri_verify_independent_approval(v_lodge,'prepayments.reverse','full-prepayment-approver-pin',v_reverse_key,'reverse_customer_credit_entry',v_reverse_payload);
 v_reversed:=public.reverse_customer_credit_entry(v_lodge,v_entry_id,'reverse full-prepayment test',v_reverse_key,v_requester);
 if not coalesce((v_reversed->>'success')::boolean,false) then raise exception 'prepayment reversal failed: %',v_reversed; end if;
 if not coalesce((v_reversed->>'independent_approval')::boolean,false) then raise exception 'independent reversal approval missing'; end if;
 if public.customer_credit_balance(v_lodge,v_customer)<>100 then raise exception 'reversal balance mismatch'; end if;
end $full_prepayment$;

reset role;
do $full_prepayment_audit$
begin
 if (select count(*) from public.ri_approval_challenge c where c.operation_key in('full-prepayment-refund-001','full-prepayment-reverse-001') and c.consumed_at is not null)<>2 then raise exception 'approval challenges not consumed exactly once'; end if;
 if (select count(*) from public.customer_credit_ledger l where l.lodge_id='11111111-1111-1111-1111-111111111111' and l.entry_type='refund' and l.idempotency_key='full-prepayment-refund-001')<>1 then raise exception 'refund duplicated'; end if;
end $full_prepayment_audit$;
select 'PASS: full-schema prepayment independent PIN + prepayments.refund/reverse + exact replay + balances + entitlement' as result;
rollback;
