-- UNAPPLIED DRAFT: install only after the Day Use authority draft. This is a
-- proposed server contract, not evidence of linked-schema or release status.
begin;

create table if not exists public.day_use_billing_resolutions (
  lodge_id uuid not null,
  entry_id uuid not null,
  operation_key text not null,
  request_hash text not null,
  resolution text not null check (resolution in ('no_charge','voided')),
  payment_method text not null,
  booking_id uuid,
  charge_id uuid,
  actor_id uuid,
  created_at timestamptz not null default now(),
  primary key(lodge_id,entry_id),
  unique(lodge_id,operation_key)
);
alter table public.day_use_billing_resolutions enable row level security;
revoke all on public.day_use_billing_resolutions from public,anon,authenticated;

-- Serialize the official room-charge operation with Day Use create/update/
-- delete and recovery. The existing financial receipt remains authoritative.
-- Non-Day-Use callers keep the existing contract unchanged.
alter function public.add_booking_charge(uuid,uuid,text,text,numeric,numeric,uuid,timestamptz,text)
  rename to add_booking_charge_before_day_use_guard;
revoke all on function public.add_booking_charge_before_day_use_guard(uuid,uuid,text,text,numeric,numeric,uuid,timestamptz,text)
  from public,anon,authenticated,service_role;
create function public.add_booking_charge(p_booking_id uuid,p_lodge_id uuid,p_description text,
  p_category text,p_quantity numeric,p_unit_price numeric,p_outlet_id uuid,
  p_expected_updated_at timestamptz,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_id uuid; v_entry public.pool_day_use%rowtype; v_receipt boolean;
begin
  if p_idempotency_key like 'dayuse-charge:%' then
    perform public.app_reject_pwa_financial_mutation();
    perform public.app_require_lodge_role(p_lodge_id,array['receptionist','finance','manager','admin','super_admin']);
    begin v_id:=substring(p_idempotency_key from length('dayuse-charge:')+1)::uuid;
    exception when invalid_text_representation then raise exception 'Invalid Day Use charge reference.' using errcode='22023'; end;
    if p_idempotency_key <> 'dayuse-charge:' || v_id::text then
      raise exception 'Invalid Day Use charge reference.' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || p_lodge_id::text || ':' || v_id::text,0));
    -- Existing operations are replayed by the original contract, which checks
    -- the complete request hash and does not re-create the ledger charge.
    select exists(select 1 from public.financial_operation_idempotency
      where lodge_id=p_lodge_id and operation_key=p_idempotency_key) into v_receipt;
    if not v_receipt then
      if exists(select 1 from public.day_use_billing_resolutions where lodge_id=p_lodge_id and entry_id=v_id) then
        raise exception 'This original charge was closed during recovery. Do not replay it; review the Day Use entry.' using errcode='55000';
      end if;
      select * into v_entry from public.pool_day_use where lodge_id=p_lodge_id and id=v_id for update;
      if not found or lower(coalesce(v_entry.status,''))='cancelled' then
        raise exception 'The Day Use entry is unavailable or cancelled; no room charge was made.' using errcode='55000';
      end if;
      if lower(btrim(coalesce(v_entry.payment_method,''))) not like 'charge to booking%'
        or coalesce(v_entry.deposit_amount,0) <> 0
        or coalesce(p_quantity,0) <> 1 or p_unit_price is distinct from v_entry.total
        or coalesce(v_entry.total,0) <= 0 or p_outlet_id is not null then
        raise exception 'The room charge does not match the pending Day Use entry.' using errcode='22023';
      end if;
    end if;
  end if;
  return public.add_booking_charge_before_day_use_guard(p_booking_id,p_lodge_id,p_description,p_category,
    p_quantity,p_unit_price,p_outlet_id,p_expected_updated_at,p_idempotency_key);
end; $$;
revoke all on function public.add_booking_charge(uuid,uuid,text,text,numeric,numeric,uuid,timestamptz,text) from public;
grant execute on function public.add_booking_charge(uuid,uuid,text,text,numeric,numeric,uuid,timestamptz,text)
  to anon,authenticated,service_role;

-- Enforce ledger ownership even for a different device with no local marker.
-- A tender change is permitted only through the auditable resolution below.
create or replace function public.app_guard_day_use_billing() returns trigger
language plpgsql security definer set search_path=public as $$
declare v_row public.pool_day_use%rowtype; v_receipt record; v_resolved boolean;
  v_old_tender text; v_new_tender text;
begin
  if tg_op='INSERT' then
    if lower(btrim(coalesce(new.payment_method,'')))='charge to booking' then
      raise exception 'A room charge must be confirmed by its ledger receipt.' using errcode='55000';
    end if;
    return new;
  end if;
  v_row:=old;
  if tg_op='UPDATE' and (new.id is distinct from old.id or new.lodge_id is distinct from old.lodge_id) then
    raise exception 'A Day Use entry cannot be moved or reidentified.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || old.lodge_id::text || ':' || old.id::text,0));
  select f.operation_type, f.entity_id, f.operation_result, c.id as charge_id, c.booking_id,
         c.amount, c.voided_at into v_receipt
    from public.financial_operation_idempotency f
    left join public.booking_charges c on c.lodge_id=f.lodge_id and c.id::text=f.operation_result->>'id'
   where f.lodge_id=old.lodge_id and f.operation_key='dayuse-charge:' || old.id::text;
  select exists(select 1 from public.day_use_billing_resolutions
    where lodge_id=old.lodge_id and entry_id=old.id) into v_resolved;
  v_old_tender:=lower(btrim(coalesce(old.payment_method,'')));
  if tg_op='DELETE' then
    if (v_receipt.operation_type is not null and not v_resolved)
       or (v_old_tender like 'charge to booking%' and not v_resolved) then
      raise exception 'Resolve the room charge before removing this entry.' using errcode='55000';
    end if;
    return old;
  end if;
  v_new_tender:=lower(btrim(coalesce(new.payment_method,'')));
  if v_resolved and v_new_tender like 'charge to booking%'
     and v_new_tender is distinct from v_old_tender then
    raise exception 'This room charge was closed during recovery. Do not reopen the original charge.' using errcode='55000';
  end if;
  if v_receipt.operation_type is not null and not v_resolved
     and v_new_tender is distinct from v_old_tender and v_new_tender <> 'charge to booking' then
    raise exception 'Resolve the recorded room charge before changing its payment method.' using errcode='55000';
  end if;
  if v_new_tender='charge to booking' and v_new_tender is distinct from v_old_tender then
    if v_resolved or v_receipt.operation_type is distinct from 'add_booking_charge'
       or v_receipt.operation_result->>'success' is distinct from 'true'
       or v_receipt.charge_id is null or v_receipt.voided_at is not null
       or v_receipt.booking_id is distinct from v_receipt.entity_id
       or v_receipt.amount is distinct from old.total then
      raise exception 'The room charge is not confirmed or was voided. Review the booking receipt.' using errcode='55000';
    end if;
  end if;
  if (v_old_tender like 'charge to booking%' or v_receipt.operation_type is not null)
     and not v_resolved then
    if (v_new_tender is distinct from v_old_tender and v_new_tender not like 'charge to booking%')
       or (to_jsonb(new) - array['status','payment_method','updated_at'])
          is distinct from (to_jsonb(old) - array['status','payment_method','updated_at'])
       or (lower(coalesce(new.status,''))='cancelled' and lower(coalesce(old.status,''))<>'cancelled') then
      raise exception 'Resolve the room charge before changing payment or cancelling this entry.' using errcode='55000';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists guard_day_use_billing on public.pool_day_use;
create trigger guard_day_use_billing before insert or update or delete on public.pool_day_use
  for each row execute function public.app_guard_day_use_billing();
revoke all on function public.app_guard_day_use_billing() from public,anon,authenticated;

-- A failed/unknown charge can be closed only while holding the same lock as
-- its dispatch. This fences a delayed offline replay. A posted charge must
-- first be voided in the booking ledger. No cash payment is created here.
create or replace function public.resolve_day_use_booking_charge(p_lodge_id uuid,p_entry_id uuid,
  p_payment_method text,p_expected_updated_at timestamptz,p_operation_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_entry public.pool_day_use%rowtype; v_old public.day_use_billing_resolutions%rowtype;
  v_receipt record; v_resolution text; v_tender text:=btrim(coalesce(p_payment_method,''));
  v_hash text:=encode(digest(jsonb_build_object('entry',p_entry_id,'tender',v_tender,
    'expected_updated_at',p_expected_updated_at)::text,'sha256'),'hex');
begin
  perform public.app_reject_pwa_financial_mutation();
  perform public.app_day_use_require_lodge(p_lodge_id,array['receptionist','finance','manager','admin','super_admin']);
  if nullif(btrim(coalesce(p_operation_key,'')),'') is null or length(p_operation_key)>128
    or v_tender='' or lower(v_tender) like 'charge to booking%' then
    raise exception 'A recovery reference and a non-booking payment method are required.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('dayuse-operation:' || p_lodge_id::text || ':' || p_entry_id::text,0));
  select * into v_old from public.day_use_billing_resolutions where lodge_id=p_lodge_id and entry_id=p_entry_id;
  if found then
    if v_old.operation_key is distinct from p_operation_key or v_old.request_hash is distinct from v_hash then
      raise exception 'This recovery was already recorded with different details.' using errcode='22023';
    end if;
    return jsonb_build_object('success',true,'id',p_entry_id,'resolution',v_old.resolution,'idempotent',true);
  end if;
  select * into v_entry from public.pool_day_use where lodge_id=p_lodge_id and id=p_entry_id for update;
  if not found then raise exception 'Day Use entry not found.' using errcode='P0002'; end if;
  if p_expected_updated_at is null or v_entry.updated_at is distinct from p_expected_updated_at then
    raise exception 'This entry changed. Refresh it before recovery.' using errcode='40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_lodge_id::text || ':dayuse-charge:' || p_entry_id::text,0));
  select f.operation_type, f.entity_id, f.operation_result, c.id as charge_id, c.booking_id, c.amount, c.voided_at
    into v_receipt from public.financial_operation_idempotency f
    left join public.booking_charges c on c.lodge_id=f.lodge_id and c.id::text=f.operation_result->>'id'
    where f.lodge_id=p_lodge_id and f.operation_key='dayuse-charge:' || p_entry_id::text;
  if not found then
    if lower(btrim(coalesce(v_entry.payment_method,''))) not like 'charge to booking%' then
      raise exception 'This entry has no pending room charge to resolve.' using errcode='55000';
    end if;
    v_resolution:='no_charge';
  else
    if v_receipt.operation_type is distinct from 'add_booking_charge'
      or v_receipt.operation_result->>'success' is distinct from 'true' or v_receipt.charge_id is null
      or v_receipt.booking_id is distinct from v_receipt.entity_id or v_receipt.amount is distinct from v_entry.total then
      raise exception 'The booking receipt is inconsistent. Ask a manager to reconcile it before recovery.' using errcode='55000';
    end if;
    if v_receipt.voided_at is null then raise exception 'Void the room charge in Bookings before resolving this entry.' using errcode='55000'; end if;
    v_resolution:='voided';
  end if;
  insert into public.day_use_billing_resolutions(lodge_id,entry_id,operation_key,request_hash,resolution,
    payment_method,booking_id,charge_id,actor_id)
  values(p_lodge_id,p_entry_id,p_operation_key,v_hash,v_resolution,v_tender,
    v_receipt.entity_id,v_receipt.charge_id,public.app_current_user_id());
  update public.pool_day_use set payment_method=v_tender,updated_at=clock_timestamp()
   where lodge_id=p_lodge_id and id=p_entry_id;
  return jsonb_build_object('success',true,'id',p_entry_id,'resolution',v_resolution,'idempotent',false);
end; $$;
revoke all on function public.resolve_day_use_booking_charge(uuid,uuid,text,timestamptz,text) from public;
grant execute on function public.resolve_day_use_booking_charge(uuid,uuid,text,timestamptz,text)
  to anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
