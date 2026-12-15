-- Revenue Integrity / Phase -1 / C-18
-- Protect BOTH exposed approve_booking_refund overloads together.
-- Preserve wire signatures + customer-credit result fields; harden semantics.
-- PIN verification is server-side, requester-bound, approver-bound, single-use.
-- Forward-only. No production rollout authorised.
begin;

create table if not exists public.refund_approval_challenge (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  requester_id uuid not null,
  approver_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '5 minutes',
  consumed_at timestamptz,
  check (requester_id <> approver_id)
);
create index if not exists refund_approval_challenge_open_idx
  on public.refund_approval_challenge (lodge_id, requester_id, approver_id, expires_at)
  where consumed_at is null;
alter table public.refund_approval_challenge enable row level security;
revoke all on table public.refund_approval_challenge from public, anon, authenticated;

create table if not exists public.refund_pin_attempts (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  requester_id uuid,
  supplied_approver_id uuid,
  succeeded boolean not null,
  attempted_at timestamptz not null default now()
);
create index if not exists refund_pin_attempts_window_idx
  on public.refund_pin_attempts (lodge_id, requester_id, attempted_at desc);
alter table public.refund_pin_attempts enable row level security;
revoke all on table public.refund_pin_attempts from public, anon, authenticated;

create table if not exists public.refund_approval_requests (
  id uuid primary key default gen_random_uuid(),
  lodge_id uuid not null,
  booking_id uuid not null,
  requester_id uuid not null,
  approver_id uuid not null,
  challenge_id uuid not null references public.refund_approval_challenge(id),
  operation_key text not null,
  request_hash text not null,
  retained_percent numeric not null,
  method text not null,
  proof_reference text,
  approval_note text,
  destination text not null,
  amount_paid_before numeric not null,
  refund_amount numeric not null,
  retained_amount numeric not null,
  created_at timestamptz not null default now(),
  unique (lodge_id, operation_key),
  check (requester_id <> approver_id)
);
create index if not exists refund_approval_requests_booking_idx
  on public.refund_approval_requests (lodge_id, booking_id, created_at desc);
alter table public.refund_approval_requests enable row level security;
revoke all on table public.refund_approval_requests from public, anon, authenticated;
grant select on table public.refund_approval_requests to anon, authenticated;
drop policy if exists refund_approval_requests_select_own_lodge on public.refund_approval_requests;
create policy refund_approval_requests_select_own_lodge on public.refund_approval_requests
  for select using (public.app_lodge_access(lodge_id));

-- Evaluate a DIFFERENT user's capability; do not inherit service-role privilege.
create or replace function public.app_user_has_capability_for_user(
  p_user_id uuid, p_lodge_id uuid, p_capability text
) returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_user record;
begin
  if p_user_id is null or p_lodge_id is null
     or nullif(btrim(coalesce(p_capability,'')),'') is null then return false; end if;
  select public.app_normalize_app_role(u.role) as role,
         coalesce(u.capability_overrides,'{}'::jsonb) as overrides
    into v_user from public.users u
   where u.id = p_user_id and u.lodge_id = p_lodge_id
     and coalesce(u.status,'active') = 'active' limit 1;
  if not found then return false; end if;
  if v_user.overrides -> p_capability is not null
     and jsonb_typeof(v_user.overrides -> p_capability) = 'boolean'
    then return (v_user.overrides -> p_capability)::text::boolean; end if;
  if p_capability = 'payments.refund'
    then return v_user.role in ('finance','manager','admin','super_admin'); end if;
  return false;
end; $$;
revoke all on function public.app_user_has_capability_for_user(uuid,uuid,text)
  from public, anon, authenticated;

-- Existing 2-arg client remains valid. It now proves independent approver,
-- requester capability and requester<>approver, and records a short-lived,
-- single-use server-side challenge. Client claims of identity are not accepted.
create or replace function public.verify_refund_approver_pin(
  p_lodge_id uuid, p_pin text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_requester uuid := public.app_current_user_id();
  v_approver record; v_challenge_id uuid; v_recent_failures integer;
begin
  perform public.app_reject_pwa_financial_mutation();
  perform public.app_require_lodge_role(p_lodge_id, array[]::text[]);
  if v_requester is null then
    return jsonb_build_object('success',false,'error','An authenticated session is required');
  end if;
  if not exists (select 1 from public.users u where u.id=v_requester
      and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then
    return jsonb_build_object('success',false,'error','Active lodge membership is required');
  end if;
  perform public.app_require_capability(p_lodge_id,'payments.refund');
  if nullif(btrim(coalesce(p_pin,'')),'') is null then
    insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded) values(p_lodge_id,v_requester,false);
    return jsonb_build_object('success',false,'error','Approval PIN is required');
  end if;

  select count(*) into v_recent_failures from public.refund_pin_attempts a
   where a.lodge_id=p_lodge_id and a.requester_id=v_requester
     and not a.succeeded and a.attempted_at >= now() - interval '15 minutes';
  if v_recent_failures >= 5 then
    raise exception 'Too many failed refund PIN attempts. Try again in 15 minutes.' using errcode='42501';
  end if;

  select u.id,u.name,u.role into v_approver from public.users u
   where u.lodge_id=p_lodge_id and u.id <> v_requester
     and coalesce(u.status,'active')='active' and u.pin_hash is not null
     and public.app_user_has_capability_for_user(u.id,p_lodge_id,'payments.refund')
     and extensions.crypt(p_pin,u.pin_hash)=u.pin_hash
   order by u.created_at asc,u.id asc limit 1;
  if v_approver.id is null then
    insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded) values(p_lodge_id,v_requester,false);
    return jsonb_build_object('success',false,'error','Invalid approval PIN or independent authorised approver');
  end if;

  insert into public.refund_approval_challenge(lodge_id,requester_id,approver_id)
  values(p_lodge_id,v_requester,v_approver.id) returning id into v_challenge_id;
  insert into public.refund_pin_attempts(lodge_id,requester_id,succeeded,supplied_approver_id)
  values(p_lodge_id,v_requester,true,v_approver.id);
  return jsonb_build_object('success',true,'approved_by',v_approver.id,
    'approved_by_name',v_approver.name,'approved_by_role',v_approver.role,
    'approval_challenge_id',v_challenge_id,'approval_expires_in_seconds',300,
    'requester_id',v_requester);
end; $$;

-- Shared settlement. All checks and mutations execute in the caller transaction.
create or replace function public._approve_booking_refund_internal(
  p_booking_id uuid,p_lodge_id uuid,p_retained_percent numeric,p_method text,
  p_notes text,p_requested_by uuid,p_approved_by uuid,p_proof_reference text,
  p_approval_note text,p_operation_key text,p_request_hash text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_booking public.bookings%rowtype; v_after public.bookings%rowtype;
  v_actor uuid; v_service boolean := public.app_is_service_role();
  v_requester uuid; v_refund jsonb; v_challenge record; v_claim jsonb;
  v_method text := coalesce(nullif(p_method,''),'refund');
  v_retained numeric; v_refund_amount numeric; v_retained_amount numeric;
  v_paid numeric; v_settled_total numeric := 0; v_final_payment_status text := 'unpaid';
  v_should_cancel boolean; v_effective_status text; v_inner_key text;
  v_refund_payment_id uuid; v_credit_entry_id uuid; v_new_credit_balance numeric;
  v_approval_request_id uuid; v_result jsonb;
begin
  perform public.app_reject_pwa_financial_mutation();
  perform public.app_require_lodge_role(p_lodge_id,array[]::text[]);
  v_actor := public.app_current_user_id();
  v_requester := coalesce(v_actor,case when v_service then p_requested_by else null end);
  if v_requester is null then raise exception 'An authenticated session is required.' using errcode='42501'; end if;
  if p_approved_by is null then raise exception 'Refund approval is required.' using errcode='42501'; end if;
  if p_approved_by = v_requester then
    raise exception 'Approver must be a different person from the requester.' using errcode='42501';
  end if;
  if not exists(select 1 from public.users u where u.id=v_requester
      and u.lodge_id=p_lodge_id and coalesce(u.status,'active')='active') then
    raise exception 'Active requester lodge membership is required.' using errcode='42501'; end if;
  perform public.app_require_capability(p_lodge_id,'payments.refund');
  if v_service then
    if not public.app_user_has_capability_for_user(v_requester,p_lodge_id,'payments.refund') then
      raise exception 'Capability payments.refund is required.' using errcode='42501'; end if;
  end if;
  -- Recheck approver at settlement; never trust caller-supplied identity.
  if not public.app_user_has_capability_for_user(p_approved_by,p_lodge_id,'payments.refund') then
    raise exception 'Approver does not have independent payments.refund rights.' using errcode='42501'; end if;
  if nullif(btrim(coalesce(p_operation_key,'')),'') is null
     or length(p_operation_key) < 8 or length(p_operation_key) > 128 then
    raise exception 'Operation key must be between 8 and 128 characters.' using errcode='22023'; end if;
  if v_method not in ('refund','customer_credit_transfer') then
    raise exception 'Unsupported refund method.' using errcode='22023'; end if;
  if p_retained_percent is null or p_retained_percent < 0 or p_retained_percent > 100
     or p_retained_percent::text = 'NaN' then
    raise exception 'Retained percentage must be between 0 and 100.' using errcode='22023'; end if;

  -- Serialize retries before locking/checking state. Claim + effects + receipt
  -- are one transaction; any error rolls back claim and all financial effects.
  v_claim := public._claim_financial_operation(p_lodge_id,p_operation_key,
    'approve_booking_refund',p_booking_id,p_request_hash);
  if not coalesce((v_claim->>'success')::boolean,false) then
    raise exception '%',coalesce(v_claim->>'error','Idempotency conflict') using errcode='23505'; end if;
  if coalesce((v_claim->>'found')::boolean,false) then
    return (v_claim->'operation_result') || jsonb_build_object('idempotent',true); end if;

  select * into v_booking from public.bookings b
   where b.id=p_booking_id and b.lodge_id=p_lodge_id for update;
  if not found then raise exception 'Booking not found.' using errcode='22023'; end if;
  if coalesce(v_booking.status,'') in ('checked_in','checked_out') then
    raise exception 'Refunds are only allowed before check-in or on already-cancelled bookings.' using errcode='22023'; end if;
  if v_method='customer_credit_transfer' and v_booking.customer_id is null then
    raise exception 'Customer credit transfer requires a guest record on the booking.' using errcode='22023'; end if;

  -- Independent PIN challenge is required for a NEW settlement, consumed
  -- atomically with lock + claim + ledger + audit. Exact operation bound below.
  select c.* into v_challenge from public.refund_approval_challenge c
   where c.lodge_id=p_lodge_id and c.requester_id=v_requester
     and c.approver_id=p_approved_by and c.consumed_at is null and c.expires_at > now()
   order by c.created_at desc,c.id desc limit 1 for update;
  if v_challenge.id is null then
    raise exception 'Fresh independently PIN-verified approval is required.' using errcode='42501'; end if;

  v_paid := greatest(coalesce(v_booking.amount_paid,0),0);
  v_retained := p_retained_percent;
  v_refund_amount := round(v_paid*((100-v_retained)/100.0),2);
  v_retained_amount := round(v_paid-v_refund_amount,2);
  if v_paid <= 0 then raise exception 'There is no paid balance available to refund.' using errcode='22023'; end if;
  if v_refund_amount <= 0 then raise exception 'Retained percentage leaves nothing to refund.' using errcode='22023'; end if;
  v_should_cancel := coalesce(v_booking.status,'') in ('pending','confirmed');
  v_effective_status := case when v_should_cancel or coalesce(v_booking.status,'')='cancelled' then 'cancelled' else v_booking.status end;
  -- Preserve the original installed inner-payment key derivation exactly.
  v_inner_key := 'refund-approval:'||p_booking_id::text||':'||md5(
    coalesce(p_approved_by::text,'')||':'||coalesce(v_retained::text,'')||':'||v_method||':'||
    coalesce(p_notes,'')||':'||coalesce(p_proof_reference,''));

  insert into public.refund_approval_requests(
    lodge_id,booking_id,requester_id,approver_id,challenge_id,operation_key,request_hash,
    retained_percent,method,proof_reference,approval_note,destination,amount_paid_before,
    refund_amount,retained_amount)
  values(p_lodge_id,p_booking_id,v_requester,p_approved_by,v_challenge.id,p_operation_key,p_request_hash,
    v_retained,v_method,nullif(p_proof_reference,''),nullif(p_approval_note,''),
    case when v_method='customer_credit_transfer' then 'customer_credit' else 'external_refund' end,
    v_paid,v_refund_amount,v_retained_amount) returning id into v_approval_request_id;
  update public.refund_approval_challenge set consumed_at=now() where id=v_challenge.id and consumed_at is null;
  if not found then raise exception 'Approval challenge was already consumed.' using errcode='42501'; end if;

  v_refund := public.record_booking_refund(p_booking_id,p_lodge_id,v_retained,v_method,
    trim(both from concat(coalesce(nullif(p_notes,''),''),
      case when coalesce(nullif(p_proof_reference,''),'')<>'' then ' | Proof: '||p_proof_reference else '' end,
      case when coalesce(nullif(p_approval_note,''),'')<>'' then ' | Approval: '||p_approval_note else '' end)),
    v_requester,v_inner_key);
  if not coalesce((v_refund->>'success')::boolean,false) then
    raise exception '%',coalesce(v_refund->>'error','Refund failed'); end if;
  if coalesce((v_refund->>'idempotent')::boolean,false) then
    return jsonb_build_object('success',true,'idempotent',true,'already_settled',true,'booking_id',p_booking_id,
      'refund_amount',v_refund_amount,'retained_amount',v_retained_amount,'retained_percent',v_retained,
      'approval_request_id',v_approval_request_id,'no_duplicate_ledger_or_credit',true);
  end if;

  if v_method='customer_credit_transfer' and v_refund_amount>0 then
    select p.id into v_refund_payment_id from public.payments p
     where p.booking_id=p_booking_id and p.lodge_id=p_lodge_id and p.idempotency_key=v_inner_key limit 1;
    if v_refund_payment_id is null then raise exception 'Refund payment record was not found for customer credit transfer.'; end if;
    v_credit_entry_id := gen_random_uuid();
    insert into public.customer_credit_ledger(
      id,lodge_id,customer_id,entry_type,amount,method,reference,notes,booking_id,payment_id,recorded_by,idempotency_key)
    values(v_credit_entry_id,p_lodge_id,v_booking.customer_id,'adjustment_in',round(v_refund_amount,2),
      'customer_credit_transfer','Cancelled booking '||p_booking_id,
      trim(both from concat('Transfer from cancelled booking refund',case when coalesce(nullif(p_notes,''),'')<>'' then ': '||p_notes else '' end)),
      p_booking_id,v_refund_payment_id,p_approved_by,v_inner_key||':credit');
    v_new_credit_balance := public.customer_credit_balance(p_lodge_id,v_booking.customer_id);
    insert into public.financial_audit_log(lodge_id,booking_id,customer_id,action,actor_id,amount_delta,before_snapshot,after_snapshot,idempotency_key)
    values(p_lodge_id,p_booking_id,v_booking.customer_id,'customer_credit_adjusted',p_approved_by,round(v_refund_amount,2),
      jsonb_build_object('previous_balance',v_new_credit_balance-v_refund_amount),
      jsonb_build_object('new_balance',v_new_credit_balance,'entry_id',v_credit_entry_id,'source','cancelled_booking_refund','approval_request_id',v_approval_request_id),
      v_inner_key||':credit');
  end if;

  if v_effective_status='cancelled' then
    v_settled_total := round(greatest(v_retained_amount,0),2);
    v_final_payment_status := case when v_settled_total>0 then 'paid' else 'unpaid' end;
    update public.bookings set status='cancelled',total_amount=v_settled_total,payment_status=v_final_payment_status,updated_at=now()
     where id=p_booking_id and lodge_id=p_lodge_id returning * into v_after;
    insert into public.financial_audit_log(lodge_id,booking_id,action,actor_id,amount_delta,before_snapshot,after_snapshot,idempotency_key)
    values(p_lodge_id,p_booking_id,'booking_total_edited',p_approved_by,null,
      jsonb_build_object('status',v_booking.status,'total_amount',v_booking.total_amount,'amount_paid',v_booking.amount_paid,'payment_status',v_booking.payment_status),
      jsonb_build_object('status',v_after.status,'total_amount',v_after.total_amount,'amount_paid',v_after.amount_paid,
        'payment_status',v_after.payment_status,'reason','refund_retained_settlement','approval_request_id',v_approval_request_id),
      p_operation_key||':settlement');
  end if;

  insert into public.refund_approval_log(lodge_id,booking_id,approved_by,requested_by,refund_amount,retained_amount,
    retained_percent,method,notes,proof_reference,approval_note)
  values(p_lodge_id,p_booking_id,p_approved_by,v_requester,v_refund_amount,v_retained_amount,v_retained,v_method,
    nullif(p_notes,''),nullif(p_proof_reference,''),nullif(p_approval_note,''));

  v_result := v_refund || jsonb_build_object('approved_by',p_approved_by,'requested_by',v_requester,
    'approval_request_id',v_approval_request_id,'booking_status',v_effective_status,'settled_total_amount',v_settled_total,
    'final_payment_status',v_final_payment_status,'credit_transfer',v_method='customer_credit_transfer',
    'credit_entry_id',v_credit_entry_id,'credit_balance',v_new_credit_balance,'idempotent',false);
  perform public._record_financial_operation(p_lodge_id,p_operation_key,'approve_booking_refund',p_booking_id,p_request_hash,v_result);
  return v_result;
end; $$;
revoke all on function public._approve_booking_refund_internal(uuid,uuid,numeric,text,text,uuid,uuid,text,text,text,text)
  from public,anon,authenticated;

-- Original installed 9-argument overload. Stable key preserves exact retry;
-- caller-supplied requested_by is compatibility data, never trusted for authority.
create or replace function public.approve_booking_refund(
  p_booking_id uuid,p_lodge_id uuid,p_retained_percent numeric default 0,
  p_method text default 'refund',p_notes text default '',p_requested_by uuid default null,
  p_approved_by uuid default null,p_proof_reference text default '',p_approval_note text default ''
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_actor uuid; v_key text; v_hash text; v_method text := coalesce(nullif(p_method,''),'refund');
begin
  v_actor := coalesce(public.app_current_user_id(),case when public.app_is_service_role() then p_requested_by else null end);
  v_key := 'refund-approval:'||p_booking_id::text||':'||md5(jsonb_build_object(
    'requester',v_actor,'approved_by',p_approved_by,'retained_percent',p_retained_percent,
    'method',p_method,'notes',p_notes,'proof_reference',p_proof_reference,'approval_note',p_approval_note)::text);
  v_hash := md5(jsonb_build_object('booking_id',p_booking_id,'lodge_id',p_lodge_id,
    'retained_percent',p_retained_percent,'method',p_method,'notes',p_notes,'requested_by',p_requested_by,
    'approved_by',p_approved_by,'proof_reference',p_proof_reference,'approval_note',p_approval_note)::text);
  return public._approve_booking_refund_internal(p_booking_id,p_lodge_id,p_retained_percent,v_method,p_notes,
    p_requested_by,p_approved_by,p_proof_reference,p_approval_note,v_key,v_hash);
end; $$;

-- Original installed 10-argument overload. Same payload + original key = replay;
-- same key + any changed payload = rejection. No new exposed overload.
create or replace function public.approve_booking_refund(
  p_booking_id uuid,p_lodge_id uuid,p_retained_percent numeric,p_method text,p_notes text,
  p_requested_by uuid,p_approved_by uuid,p_proof_reference text,p_approval_note text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_method text := coalesce(nullif(p_method,''),'refund'); v_hash text;
begin
  v_hash := md5(jsonb_build_object('booking_id',p_booking_id,'lodge_id',p_lodge_id,
    'retained_percent',p_retained_percent,'method',p_method,'notes',p_notes,'requested_by',p_requested_by,
    'approved_by',p_approved_by,'proof_reference',p_proof_reference,'approval_note',p_approval_note)::text);
  return public._approve_booking_refund_internal(p_booking_id,p_lodge_id,p_retained_percent,v_method,p_notes,
    p_requested_by,p_approved_by,p_proof_reference,p_approval_note,p_idempotency_key,v_hash);
end; $$;

revoke all on function public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text) from public;
revoke all on function public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text,text) from public;
grant execute on function public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text) to anon,authenticated,service_role;
grant execute on function public.approve_booking_refund(uuid,uuid,numeric,text,text,uuid,uuid,text,text,text) to anon,authenticated,service_role;
revoke all on function public.verify_refund_approver_pin(uuid,text) from public;
grant execute on function public.verify_refund_approver_pin(uuid,text) to anon,authenticated,service_role;
commit;
