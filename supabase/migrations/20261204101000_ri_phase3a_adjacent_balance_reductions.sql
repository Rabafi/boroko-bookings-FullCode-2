-- C-18 Phase 3a: independent approval for adjacent balance reductions.
-- Preserve every public signature + original atomic body; internal originals revoked.
begin;

create table if not exists public.ri_approval_challenge (
 id uuid primary key default gen_random_uuid(),
 lodge_id uuid not null,
 requester_id uuid not null,
 approver_id uuid not null,
 capability text not null check(capability in('payments.refund','prepayments.refund','prepayments.reverse')),
 required_capability text not null check(required_capability in('payments.refund','prepayments.refund','prepayments.reverse')),
 operation_key text not null check(length(operation_key) between 8 and 128),
 action text not null,
 payload jsonb not null,
 payload_hash text not null,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '5 minutes',
 consumed_at timestamptz,
 check(requester_id<>approver_id)
);
create index if not exists ri_approval_challenge_open_idx on public.ri_approval_challenge(lodge_id,requester_id,approver_id,operation_key,action,expires_at) where consumed_at is null;
alter table public.ri_approval_challenge enable row level security;
revoke all on public.ri_approval_challenge from public,anon,authenticated;

create or replace function public.ri_verify_independent_approval(
 p_lodge_id uuid,p_required_capability text,p_pin text,p_operation_key text,p_action text,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_requester uuid:=public.app_current_user_id(); v_approver record; v_id uuid; v_recent integer; v_key text:=nullif(btrim(p_operation_key),'');
begin
 perform public.app_reject_pwa_financial_mutation(); perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
 if v_requester is null then raise exception 'Authenticated session required' using errcode='42501'; end if;
 if not exists(select 1 from public.users u where u.id=v_requester and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then raise exception 'Active requester lodge membership required'; end if;
 if p_required_capability not in('payments.refund','prepayments.refund','prepayments.reverse') then raise exception 'Unsupported approval capability'; end if;
 perform public.app_require_capability(p_lodge_id,'payments.refund');
 if p_required_capability<>'payments.refund' then perform public._prepayments_require_capability(p_lodge_id,p_required_capability); end if;
 if v_key is null or length(v_key)<8 or length(v_key)>128 then raise exception 'Original operation key must be 8..128 characters'; end if;
 if nullif(btrim(coalesce(p_action,'')),'') is null then raise exception 'Approval action required'; end if;
 if nullif(btrim(coalesce(p_pin,'')),'') is null then
  insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded) values(p_lodge_id,v_requester,false); raise exception 'Approval PIN required';
 end if;
 select count(*) into v_recent from public.refund_pin_attempts a where a.lodge_id=p_lodge_id and a.requester_id=v_requester and not a.succeeded and a.attempted_at>=now()-interval '15 minutes';
 if v_recent>=5 then raise exception 'Too many failed approval PIN attempts' using errcode='42501'; end if;
 select u.id,u.name into v_approver from public.users u where u.lodge_id=p_lodge_id and u.id<>v_requester and coalesce(u.status,'active')='active' and u.pin_hash is not null
   and public.app_user_has_capability_for_user(u.id,p_lodge_id,'payments.refund') and extensions.crypt(p_pin,u.pin_hash)=u.pin_hash order by u.created_at,u.id limit 1;
 if v_approver.id is null then
  insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded) values(p_lodge_id,v_requester,false); raise exception 'Invalid PIN or independent authorised approver';
 end if;
 insert into public.ri_approval_challenge(lodge_id,requester_id,approver_id,capability,required_capability,operation_key,action,payload,payload_hash)
 values(p_lodge_id,v_requester,v_approver.id,'payments.refund',p_required_capability,v_key,p_action,coalesce(p_payload,'{}'),md5(coalesce(p_payload,'{}')::text)) returning id into v_id;
 insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded,supplied_approver_id) values(p_lodge_id,v_requester,true,v_approver.id);
 return jsonb_build_object('success',true,'approved_by',v_approver.id,'approval_challenge_id',v_id,'requester_id',v_requester,'operation_key',v_key,'expires_in_seconds',300);
end; $$;
revoke all on function public.ri_verify_independent_approval(uuid,text,text,text,text,jsonb) from public;
grant execute on function public.ri_verify_independent_approval(uuid,text,text,text,text,jsonb) to anon,authenticated,service_role;

create or replace function public._ri_consume_independent_approval(
 p_lodge_id uuid,p_required_capability text,p_operation_key text,p_action text,p_payload jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_requester uuid:=public.app_current_user_id(); v_challenge record; v_hash text:=md5(coalesce(p_payload,'{}')::text);
begin
 perform public.app_reject_pwa_financial_mutation(); perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
 perform public.app_require_capability(p_lodge_id,'payments.refund');
 if p_required_capability<>'payments.refund' then perform public._prepayments_require_capability(p_lodge_id,p_required_capability); end if;
 if v_requester is null then raise exception 'Authenticated session required'; end if;
 update public.ri_approval_challenge c set consumed_at=now()
  where c.id=(select c.id from public.ri_approval_challenge c where c.lodge_id=p_lodge_id and c.requester_id=v_requester
    and c.required_capability=p_required_capability and c.operation_key=p_operation_key and c.action=p_action
    and c.payload_hash=v_hash and c.consumed_at is null and c.expires_at>now() order by c.created_at desc,c.id desc limit 1 for update)
  returning c.* into v_challenge;
 if v_challenge.id is null then raise exception 'Fresh independently PIN-verified approval bound to original key + exact payload is required' using errcode='42501'; end if;
 -- recheck independent approver at settlement
 if v_challenge.approver_id=v_requester or not public.app_user_has_capability_for_user(v_challenge.approver_id,p_lodge_id,'payments.refund') then raise exception 'Independent approver authority was revoked' using errcode='42501'; end if;
 return jsonb_build_object('approver_id',v_challenge.approver_id,'challenge_id',v_challenge.id,'requester_id',v_requester);
end; $$;
revoke all on function public._ri_consume_independent_approval(uuid,text,text,text,jsonb) from public,anon,authenticated;

-- ───────────────────────── customer credit refund ─────────────────────────
alter function public.refund_customer_credit(uuid,uuid,numeric,text,text,text,text,uuid,uuid)
 rename to _refund_customer_credit_original;
revoke all on function public._refund_customer_credit_original(uuid,uuid,numeric,text,text,text,text,uuid,uuid) from public,anon,authenticated,service_role;
create or replace function public.refund_customer_credit(
 p_lodge_id uuid,p_customer_id uuid,p_amount numeric,p_method text,p_idempotency_key text,
 p_reference text default '',p_notes text default '',p_requested_by uuid default null,p_approved_by uuid default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid:=public.app_current_user_id(); v_requester uuid; v_approver uuid; v_result jsonb; v_hash text; v_payload jsonb; v_key text:=nullif(btrim(p_idempotency_key),'');
begin
 perform public.app_reject_pwa_financial_mutation(); perform public.app_require_lodge_role(p_lodge_id,array['manager','admin','super_admin']);
 perform public.app_require_capability(p_lodge_id,'payments.refund'); perform public._prepayments_require_capability(p_lodge_id,'prepayments.refund'); perform public._prepayments_require_operation_key(v_key);
 if v_key is null then raise exception 'Idempotency key is required'; end if;
 v_requester:=coalesce(v_actor,case when public.app_is_service_role() then p_requested_by else null end); if v_requester is null then raise exception 'Authenticated session required'; end if;
 v_hash:=md5(round(p_amount,2)::text||':'||coalesce(p_method,'')||':'||coalesce(p_reference,''));
 v_payload:=jsonb_build_object('lodge_id',p_lodge_id,'customer_id',p_customer_id,'amount',round(p_amount,2),'method',p_method,'reference',coalesce(p_reference,''),'notes',coalesce(p_notes,''),'operation_key',v_key);
 -- Exact original-key replay is checked before requiring a fresh challenge.
 if exists(select 1 from public.financial_operation_idempotency f where f.lodge_id=p_lodge_id and f.operation_type='refund_customer_credit' and f.operation_key=v_key and f.request_hash=v_hash and f.entity_id=p_customer_id) then
  v_result:=public._refund_customer_credit_original(p_lodge_id,p_customer_id,p_amount,p_method,v_key,p_reference,p_notes,p_requested_by,p_approved_by);
  return v_result;
 end if;
 v_approver:=(public._ri_consume_independent_approval(p_lodge_id,'prepayments.refund',v_key,'refund_customer_credit',v_payload)->>'approver_id')::uuid;
 v_result:=public._refund_customer_credit_original(p_lodge_id,p_customer_id,p_amount,p_method,v_key,p_reference,p_notes,p_requested_by,v_approver);
 if not coalesce((v_result->>'success')::boolean,false) then raise exception '%',coalesce(v_result->>'error','Customer credit refund rejected'); end if;
 return v_result||jsonb_build_object('approved_by',v_approver,'independent_approval',true,'original_operation_key',v_key);
end; $$;
revoke all on function public.refund_customer_credit(uuid,uuid,numeric,text,text,text,text,uuid,uuid) from public; grant execute on function public.refund_customer_credit(uuid,uuid,numeric,text,text,text,text,uuid,uuid) to anon,authenticated,service_role;

-- ───────────────────── customer credit reversal ─────────────────────
alter function public.reverse_customer_credit_entry(uuid,uuid,text,text,uuid) rename to _reverse_customer_credit_entry_original;
revoke all on function public._reverse_customer_credit_entry_original(uuid,uuid,text,text,uuid) from public,anon,authenticated,service_role;
create or replace function public.reverse_customer_credit_entry(
 p_lodge_id uuid,p_entry_id uuid,p_notes text,p_idempotency_key text,p_recorded_by uuid default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid:=public.app_current_user_id(); v_requester uuid; v_approver uuid; v_result jsonb; v_hash text; v_payload jsonb; v_key text:=nullif(btrim(p_idempotency_key),'');
begin
 perform public.app_reject_pwa_financial_mutation(); perform public.app_require_lodge_role(p_lodge_id,array['manager','admin','super_admin']);
 perform public.app_require_capability(p_lodge_id,'payments.refund'); perform public._prepayments_require_capability(p_lodge_id,'prepayments.reverse'); perform public._prepayments_require_operation_key(v_key);
 if v_key is null then raise exception 'Idempotency key is required'; end if;
 v_requester:=coalesce(v_actor,case when public.app_is_service_role() then p_recorded_by else null end); if v_requester is null then raise exception 'Authenticated session required'; end if;
 v_hash:=md5(p_entry_id::text||':'||coalesce(p_notes,''));
 v_payload:=jsonb_build_object('lodge_id',p_lodge_id,'entry_id',p_entry_id,'notes',coalesce(p_notes,''),'operation_key',v_key);
 if exists(select 1 from public.financial_operation_idempotency f where f.lodge_id=p_lodge_id and f.operation_type='reverse_customer_credit' and f.operation_key=v_key and f.request_hash=v_hash and f.entity_id=p_entry_id) then
  v_result:=public._reverse_customer_credit_entry_original(p_lodge_id,p_entry_id,p_notes,v_key,p_recorded_by);
  return v_result;
 end if;
 v_approver:=(public._ri_consume_independent_approval(p_lodge_id,'prepayments.reverse',v_key,'reverse_customer_credit_entry',v_payload)->>'approver_id')::uuid;
 v_result:=public._reverse_customer_credit_entry_original(p_lodge_id,p_entry_id,p_notes,v_key,v_approver);
 if not coalesce((v_result->>'success')::boolean,false) then raise exception '%',coalesce(v_result->>'error','Customer credit reversal rejected'); end if;
 return v_result||jsonb_build_object('approved_by',v_approver,'independent_approval',true,'original_operation_key',v_key);
end; $$;
revoke all on function public.reverse_customer_credit_entry(uuid,uuid,text,text,uuid) from public; grant execute on function public.reverse_customer_credit_entry(uuid,uuid,text,text,uuid) to anon,authenticated,service_role;

-- ───────────── cash-neutral duplicate event-payment correction ─────────────
alter function public.void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text) rename to _void_duplicate_event_payment_original;
revoke all on function public._void_duplicate_event_payment_original(uuid,uuid,uuid,uuid,numeric,text,text) from public,anon,authenticated,service_role;
create or replace function public.void_duplicate_event_payment(
 p_lodge_id uuid,p_event_id uuid,p_original_payment_id uuid,p_duplicate_payment_id uuid,p_expected_amount numeric,p_reason text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid:=public.app_current_user_id(); v_key text:=nullif(btrim(p_idempotency_key),''); v_approver uuid; v_result jsonb; v_payload jsonb;
begin
 perform public.app_reject_pwa_financial_mutation(); perform public.app_require_lodge_role(p_lodge_id,array['finance','manager','admin','super_admin']); perform public.app_require_capability(p_lodge_id,'payments.refund');
 if v_actor is null then return jsonb_build_object('success',false,'error','An authenticated actor is required'); end if;
 if v_key is null then return jsonb_build_object('success',false,'error','A valid idempotency key is required'); end if;
 v_payload:=jsonb_build_object('lodge_id',p_lodge_id,'event_id',p_event_id,'original_payment_id',p_original_payment_id,'duplicate_payment_id',p_duplicate_payment_id,
   'expected_amount',round(p_expected_amount,2),'reason',nullif(btrim(coalesce(p_reason,'')),''),'operation_key',v_key);
 -- original exact-replay check first; no second approval on retry
 if exists(select 1 from public.payments p where p.void_idempotency_key=v_key and p.voided_at is not null) then
  v_result:=public._void_duplicate_event_payment_original(p_lodge_id,p_event_id,p_original_payment_id,p_duplicate_payment_id,p_expected_amount,p_reason,v_key);
  return v_result;
 end if;
 -- Subtransaction preserves original success=false output + rolls back approval consumption on rejected work.
 begin
  v_approver:=(public._ri_consume_independent_approval(p_lodge_id,'payments.refund',v_key,'void_duplicate_event_payment',v_payload)->>'approver_id')::uuid;
  v_result:=public._void_duplicate_event_payment_original(p_lodge_id,p_event_id,p_original_payment_id,p_duplicate_payment_id,p_expected_amount,p_reason,v_key);
  if not coalesce((v_result->>'success')::boolean,false) then raise exception 'RI_RETURN_ORIGINAL'; end if;
 exception when others then
  if sqlerrm='RI_RETURN_ORIGINAL' then return v_result; else raise; end if;
 end;
 return v_result||jsonb_build_object('approved_by',v_approver,'independent_approval',true,'original_operation_key',v_key);
end; $$;
revoke all on function public.void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text) from public;
grant execute on function public.void_duplicate_event_payment(uuid,uuid,uuid,uuid,numeric,text,text) to anon,authenticated,service_role;

commit;
