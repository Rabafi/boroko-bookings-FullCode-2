-- Minimal isolated stand-ins for the existing Command Central foundation.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create function public.app_is_service_role() returns boolean language sql stable
  security definer set search_path = public as $$ select current_setting('role', true) = 'service_role' $$;
create table public.support_tickets (
  id uuid primary key, lodge_id uuid not null, lodge_name text, title text not null,
  status text default 'open', priority text, category text, created_at timestamptz, updated_at timestamptz
);
create table public.command_central_operations (
  operation_id uuid primary key, operation_type text not null, target_lodge_id uuid, product_id text,
  request_hash text not null, status text not null, result jsonb, reason text not null, actor_id uuid, actor_email text
);
create table public.command_central_audit_events (
  id uuid primary key default gen_random_uuid(), operation_id uuid references public.command_central_operations,
  event_type text, target_lodge_id uuid, actor_id uuid, actor_email text, reason text, before_state jsonb, after_state jsonb
);
create table public.activity_logs (id uuid primary key default gen_random_uuid(), lodge_id text, action text, details jsonb);
create function public.command_central_claim_operation(p_operation_id uuid, p_operation_type text, p_target_lodge_id uuid,
  p_product_id text, p_request_hash text, p_reason text, p_actor_id uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_existing public.command_central_operations%rowtype;
begin
  if not public.app_is_service_role() then raise exception 'Unauthorized' using errcode = '42501'; end if;
  if p_operation_id is null or length(btrim(coalesce(p_request_hash, ''))) < 16 then
    return jsonb_build_object('ok',false,'code','VALIDATION_FAILED');
  end if;
  select * into v_existing from public.command_central_operations where operation_id = p_operation_id for update;
  if found then
    if v_existing.request_hash <> p_request_hash then return jsonb_build_object('ok',false,'code','DUPLICATE_OPERATION','error','Operation ID reused'); end if;
    return jsonb_build_object('ok',true,'replayed',true,'status',v_existing.status,'result',v_existing.result);
  end if;
  insert into public.command_central_operations values (p_operation_id,p_operation_type,p_target_lodge_id,p_product_id,p_request_hash,'started',null,p_reason,p_actor_id,p_actor_email);
  return jsonb_build_object('ok',true,'replayed',false);
end; $$;
create function public.command_central_complete_operation(p_operation_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$ begin
  if not public.app_is_service_role() then raise exception 'Unauthorized' using errcode = '42501'; end if;
  update public.command_central_operations set status='completed', result=p_result where operation_id=p_operation_id and status='started';
end; $$;
create function public.command_central_fail_operation(p_operation_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$ begin
  if not public.app_is_service_role() then raise exception 'Unauthorized' using errcode = '42501'; end if;
  update public.command_central_operations set status='failed', result=p_result where operation_id=p_operation_id and status='started';
end; $$;
create function public.log_admin_audit(p_lodge_id text, p_lodge_name text, p_action text, p_actor_id uuid,
  p_actor_email text, p_entity_type text, p_entity_id text, p_details jsonb) returns void
language plpgsql security definer set search_path = public as $$ begin
  insert into public.activity_logs(lodge_id,action,details) values (p_lodge_id,p_action,p_details);
end; $$;
