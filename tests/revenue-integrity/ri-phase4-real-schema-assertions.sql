\set ON_ERROR_STOP on
-- Real-schema Phase 4 positive + negative coverage; all synthetic rows are rolled back.
begin;
reset role;
select set_config('request.jwt.claim.role','anon',true);
select set_config('request.headers','{"x-boroko-session":"requester-token"}',true);
select set_config('request.jwt.claim.role','anon',true);

reset role;
insert into public.ri_policy(lodge_id,operating_mode,independent_count_required)
values('11111111-1111-1111-1111-111111111111','accounts_office_manual',true)
on conflict(lodge_id) do update set independent_count_required=true;
set local role anon;

do $phase4_pending$
declare v_result jsonb; v_cat jsonb;
begin
 v_result:=public.ri_run_reconciliation_v2('11111111-1111-1111-1111-111111111111','2030-01-01','phase4-pending');
 if coalesce((v_result->>'v1_unchanged')::boolean,false) is not true then raise exception 'Phase 4 changed v1'; end if;
 select value into v_cat from jsonb_array_elements(v_result->'categories') where value->>'category'='backdated_posting';
 if coalesce((v_cat->>'pending_configuration')::boolean,false) then null; else raise exception 'Unset backdated grace is not pending'; end if;
 select value into v_cat from jsonb_array_elements(v_result->'categories') where value->>'category'='rate_below_floor';
 if coalesce((v_cat->>'pending_configuration')::boolean,false) then null; else raise exception 'Unset rate floor/tolerance is not pending'; end if;
 select value into v_cat from jsonb_array_elements(v_result->'categories') where value->>'category'='control_not_performed';
 if coalesce((v_cat->>'count')::int,0)<>1 then raise exception 'Missing independent coverage not emitted exactly once'; end if;
end $phase4_pending$;

reset role;
insert into public.ri_policy(lodge_id,operating_mode,timezone,independent_count_required,alert_grace_minutes,rate_floor_amount,rate_floor_tolerance)
values('11111111-1111-1111-1111-111111111111','accounts_office_manual','UTC',false,1,1000,0)
on conflict(lodge_id) do update set timezone='UTC',independent_count_required=false,alert_grace_minutes=1,rate_floor_amount=1000,rate_floor_tolerance=0;
insert into public.bookings(id,lodge_id,status,total_amount,charges_total,amount_paid,payment_status,check_in,check_out,deposit_amount)
values('d5000000-0000-4000-8000-000000000000','11111111-1111-1111-1111-111111111111','confirmed',100,0,0,'unpaid','2030-01-01','2030-01-02',50);
insert into public.payments(id,booking_id,lodge_id,amount,method,type,paid_at,created_at,recorded_by,idempotency_key)
values('d4000000-0000-4000-8000-000000000001','d5000000-0000-4000-8000-000000000000','11111111-1111-1111-1111-111111111111',1,'manual','payment','2030-01-01 09:00+00','2030-01-01 11:00+00',null,'phase4-backdated-payment');
insert into public.ri_offline_intent(lodge_id,original_operation_key,operation_type,payload,payload_hash,client_operation_at,server_captured_at,requester_id,status)
values('11111111-1111-1111-1111-111111111111','phase4-original-offline-key','update_booking_payment','{}','x','2030-01-01 09:00+00','2030-01-01 11:00+00',null,'held_unverified');
insert into public.night_audit_close(id,lodge_id,business_date,closed_by,closed_at,status)
values('d4000000-0000-4000-8000-000000000002','11111111-1111-1111-1111-111111111111','2030-01-01',null,'2030-01-01 10:00+00','closed');
insert into public.bookings(id,lodge_id,status,total_amount,charges_total,amount_paid,payment_status,check_in,check_out,deposit_amount)
values('d4000000-0000-4000-8000-000000000003','11111111-1111-1111-1111-111111111111','confirmed',10000,0,50,'partial','2030-02-01','2030-02-02',50);
insert into public.payments(id,booking_id,lodge_id,amount,method,type,paid_at,created_at,recorded_by,idempotency_key)
values('d4000000-0000-4000-8000-000000000004','d4000000-0000-4000-8000-000000000003','11111111-1111-1111-1111-111111111111',50,'manual','deposit','2030-02-01 09:00+00','2030-02-01 09:00+00',null,'phase4-deposit-received');

set local role anon;
do $phase4$
declare v_pos jsonb; v_neg jsonb; v_cat jsonb;
begin
 v_pos:=public.ri_run_reconciliation_v2('11111111-1111-1111-1111-111111111111','2030-01-01','phase4-positive');
 v_neg:=public.ri_run_reconciliation_v2('11111111-1111-1111-1111-111111111111','2030-02-01','phase4-negative');

 select value into v_cat from jsonb_array_elements(v_pos->'categories') where value->>'category'='backdated_posting';
 if coalesce((v_cat->>'count')::int,0)<1 then raise exception 'backdated_posting not populated: %',v_pos; end if;
 select value into v_cat from jsonb_array_elements(v_neg->'categories') where value->>'category'='backdated_posting';
 if coalesce((v_cat->>'count')::int,0)<>0 then raise exception 'backdated_posting false positive: %',v_neg; end if;

 select value into v_cat from jsonb_array_elements(v_pos->'categories') where value->>'category'='offline_replay_after_close';
 if coalesce((v_cat->>'count')::int,0)<1 then raise exception 'offline_replay_after_close not populated: %',v_pos; end if;
 select value into v_cat from jsonb_array_elements(v_neg->'categories') where value->>'category'='offline_replay_after_close';
 if coalesce((v_cat->>'count')::int,0)<>0 then raise exception 'offline_replay_after_close false positive: %',v_neg; end if;

 select value into v_cat from jsonb_array_elements(v_pos->'categories') where value->>'category'='deposit_unreconciled';
 if coalesce((v_cat->>'count')::int,0)<1 then raise exception 'deposit_unreconciled not populated: %',v_pos; end if;
 select value into v_cat from jsonb_array_elements(v_neg->'categories') where value->>'category'='deposit_unreconciled';
 if coalesce((v_cat->>'count')::int,0)<>0 then raise exception 'deposit_unreconciled false positive on reconciled deposit: %',v_neg; end if;

 select value into v_cat from jsonb_array_elements(v_pos->'categories') where value->>'category'='rate_below_floor';
 if coalesce((v_cat->>'count')::int,0)<1 then raise exception 'rate_below_floor not populated: %',v_pos; end if;
 select value into v_cat from jsonb_array_elements(v_neg->'categories') where value->>'category'='rate_below_floor';
 if coalesce((v_cat->>'count')::int,0)<>0 then raise exception 'rate_below_floor false positive: %',v_neg; end if;

 if not exists(select 1 from public.ri_offline_intent i where i.original_operation_key='phase4-original-offline-key' and i.payload_hash='x') then raise exception 'Original offline key/evidence lost'; end if;
 if coalesce((v_pos->>'v1_unchanged')::boolean,false) is not true then raise exception 'Phase 4 changed v1'; end if;
end $phase4$;

reset role;
select 'PASS: Phase 4 real-schema backdated + offline-close + deposit + rate positive/negative' as result;
rollback;
