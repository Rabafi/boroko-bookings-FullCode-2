\set ON_ERROR_STOP on
set search_path=public;
reset role;
select set_config('request.jwt.claim.role','postgres',false);
select set_config('request.headers','{}',false);
update public.users set role='admin' where id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
update public.app_sessions set role='admin' where id='cccccccc-cccc-cccc-cccc-cccccccccccc';
insert into public.lodge_features(lodge_id,feature_name,enabled)
values('11111111-1111-1111-1111-111111111111','test_mode_enabled',true);
insert into public.financial_audit_log(lodge_id,booking_id,action,actor_id,amount_delta,before_snapshot,after_snapshot,idempotency_key)
values('11111111-1111-1111-1111-111111111111','dddddddd-dddd-dddd-dddd-dddddddddddd','payment_recorded','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',100,'{}','{"original":true}','c19-original-evidence');

create temp table c19_original_audit as select * from public.financial_audit_log;
create temp table c19_reset_result(label text,result jsonb);
grant all on c19_reset_result to anon;
set role anon;
select set_config('request.jwt.claim.role','anon',false);
select set_config('request.headers','{"x-boroko-session":"requester-token"}',false);
insert into c19_reset_result select 'reset',public.reset_test_data('11111111-1111-1111-1111-111111111111','full_demo_reset',30,'RESET TEST DATA','C-19 full-schema disposable verification','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
reset role;
select set_config('request.jwt.claim.role','postgres',false);
select set_config('request.headers','{}',false);

do $$ begin
 if not coalesce((select (result->>'success')::boolean from c19_reset_result where label='reset'),false) then raise exception 'reset failed: %',(select result from c19_reset_result); end if;
 if (select count(*) from public.bookings where lodge_id='11111111-1111-1111-1111-111111111111')<>0 then raise exception 'bookings not reset'; end if;
 if (select count(*) from public.payments where lodge_id='11111111-1111-1111-1111-111111111111')<>0 then raise exception 'payments not reset'; end if;
 if (select count(*) from public.financial_audit_log f where not exists(select 1 from c19_original_audit o where o.id=f.id and o=f))<>0 then raise exception 'original audit row changed'; end if;
 if (select count(*) from public.financial_audit_log o where not exists(select 1 from public.financial_audit_log f where f.id=o.id))<>0 then raise exception 'original audit row removed'; end if;
 if not exists(select 1 from public.lodge_reset_event where lodge_id='11111111-1111-1111-1111-111111111111' and actor_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and scope->>'original_financial_audit_preserved'='true') then raise exception 'separate reset event missing'; end if;
 if not exists(select 1 from public.test_data_reset_audit where lodge_id='11111111-1111-1111-1111-111111111111' and triggered_by='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') then raise exception 'reset audit missing'; end if;
end $$;

do $$ begin begin update public.financial_audit_log set amount_delta=999 where idempotency_key='c19-original-evidence'; raise exception 'audit update unexpectedly succeeded'; exception when others then if sqlerrm like '%audit update unexpectedly succeeded%' then raise; end if; end; end $$;
do $$ begin begin delete from public.financial_audit_log where idempotency_key='c19-original-evidence'; raise exception 'audit delete unexpectedly succeeded'; exception when others then if sqlerrm like '%audit delete unexpectedly succeeded%' then raise; end if; end; end $$;
do $$ begin begin truncate public.financial_audit_log; raise exception 'audit truncate unexpectedly succeeded'; exception when others then if sqlerrm like '%audit truncate unexpectedly succeeded%' then raise; end if; end; end $$;

-- unauthorized caller cannot reset
set role anon;
select set_config('request.jwt.claim.role','anon',false);
select set_config('request.headers','{}',false);
do $$ declare v_result jsonb; begin
 v_result:=public.reset_test_data('11111111-1111-1111-1111-111111111111','full_demo_reset',30,'RESET TEST DATA','x',null);
 if coalesce((v_result->>'success')::boolean,false) then raise exception 'unauthenticated reset unexpectedly succeeded'; end if;
exception when others then
 if sqlerrm like '%unauthenticated reset unexpectedly succeeded%' then raise; end if;
end $$;
reset role;
select set_config('request.jwt.claim.role','postgres',false);
select set_config('request.headers','{}',false);
select 'PASS: C-19 full real-schema reset + append-only audit' as result;
