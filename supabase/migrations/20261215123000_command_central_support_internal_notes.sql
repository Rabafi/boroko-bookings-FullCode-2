-- CC10: separate internal notes from customer-visible support replies.
-- SOURCE ONLY — not deployed by this change.
--
-- support_ticket_messages gains a visibility column ('customer' |
-- 'internal'). Existing admin-note rows written by the Command Central
-- updateSupportTicket path (metadata source = 'command_central_update')
-- are backfilled to 'internal' so they stop surfacing in lodge views.
-- New internal notes go through add_support_ticket_internal_note
-- (service-role/super-admin gate, operation-id idempotent replay);
-- the lodge-facing get_lodge_support_tickets restatement below excludes
-- internal rows from the thread and from unread calculations.
-- Archive/restore are audited status transitions handled in the desktop
-- domain (status 'archived'); no schema change is needed for them.

begin;

alter table public.support_ticket_messages
  add column if not exists visibility text not null default 'customer'
    check (visibility in ('customer', 'internal'));

update public.support_ticket_messages
   set visibility = 'internal'
 where visibility = 'customer'
   and metadata->>'source' = 'command_central_update';

create index if not exists support_ticket_messages_visibility_idx
  on public.support_ticket_messages (ticket_id, visibility, created_at, id);

create or replace function public.add_support_ticket_internal_note(
  p_ticket_id uuid,
  p_lodge_id uuid,
  p_body text,
  p_sender_name text default null,
  p_sender_role text default null,
  p_sender_user_id text default null,
  p_sender_surface text default null,
  p_operation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_body text := btrim(coalesce(p_body, ''));
  v_operation_id text := nullif(btrim(coalesce(p_operation_id, '')), '');
  v_hash text;
  v_existing_id uuid;
  v_existing_hash text;
  v_message_id uuid;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    return jsonb_build_object('success', false, 'error', 'Access denied: admin only');
  end if;
  if v_body = '' then
    return jsonb_build_object('success', false, 'error', 'Note text is required.');
  end if;
  if not exists (
    select 1 from public.support_tickets
     where id = p_ticket_id and lodge_id = p_lodge_id
  ) then
    return jsonb_build_object('success', false, 'error', 'Request not found');
  end if;

  if v_operation_id is not null then
    if length(v_operation_id) < 8 or length(v_operation_id) > 128 then
      return jsonb_build_object('success', false, 'error', 'operation_id must be between 8 and 128 characters');
    end if;
    perform pg_advisory_xact_lock(hashtextextended(format('support-note:%s:%s', p_lodge_id, v_operation_id), 0));
    v_hash := encode(sha256(convert_to(jsonb_build_object(
      'lodge_id', p_lodge_id,
      'ticket_id', p_ticket_id,
      'body', v_body,
      'sender_name', coalesce(nullif(btrim(coalesce(p_sender_name, '')), ''), 'Command Central'),
      'sender_role', coalesce(nullif(btrim(coalesce(p_sender_role, '')), ''), 'super_admin'),
      'sender_user_id', coalesce(nullif(btrim(coalesce(p_sender_user_id, '')), ''), ''),
      'sender_surface', coalesce(nullif(btrim(coalesce(p_sender_surface, '')), ''), 'command_central'),
      'visibility', 'internal'
    )::text, 'UTF8')), 'hex');
    select id, client_payload_hash into v_existing_id, v_existing_hash
      from public.support_ticket_messages
     where lodge_id = p_lodge_id and ticket_id = p_ticket_id and client_operation_id = v_operation_id
     for update;
    if found then
      if v_existing_hash is null or v_existing_hash <> v_hash then
        return jsonb_build_object('success', false, 'error', 'This note was already submitted with different details.', 'code', 'idempotency_conflict');
      end if;
      return jsonb_build_object('success', true, 'message_id', v_existing_id, 'replayed', true);
    end if;
  end if;

  insert into public.support_ticket_messages (
    ticket_id, lodge_id, body, sender_type, sender_name, sender_role,
    sender_user_id, sender_surface, metadata, visibility,
    client_operation_id, client_payload_hash
  ) values (
    p_ticket_id, p_lodge_id, v_body, 'admin',
    coalesce(nullif(btrim(coalesce(p_sender_name, '')), ''), 'Command Central'),
    coalesce(nullif(btrim(coalesce(p_sender_role, '')), ''), 'super_admin'),
    coalesce(nullif(btrim(coalesce(p_sender_user_id, '')), ''), ''),
    coalesce(nullif(btrim(coalesce(p_sender_surface, '')), ''), 'command_central'),
    jsonb_build_object('source', 'command_central_internal_note'),
    'internal',
    v_operation_id,
    v_hash
  )
  returning id into v_message_id;

  return jsonb_build_object('success', true, 'message_id', v_message_id);
end;
$$;

revoke all on function public.add_support_ticket_internal_note(uuid,uuid,text,text,text,text,text,text) from public;
grant execute on function public.add_support_ticket_internal_note(uuid,uuid,text,text,text,text,text,text) to service_role;

drop function if exists public.get_lodge_support_tickets(uuid, integer);

create function public.get_lodge_support_tickets(
  p_lodge_id uuid,
  p_limit integer default 50
)
returns table (
  id uuid,
  lodge_id uuid,
  lodge_name text,
  title text,
  description text,
  category text,
  priority text,
  status text,
  admin_notes text,
  created_at timestamptz,
  updated_at timestamptz,
  resolved_at timestamptz,
  requester_name text,
  requester_role text,
  requester_user_id text,
  messages jsonb,
  manager_read_message_id uuid,
  manager_read_at timestamptz,
  front_desk_read_message_id uuid,
  front_desk_read_at timestamptz,
  manager_has_unread boolean,
  front_desk_has_unread boolean
)
language sql
security definer
set search_path to 'public'
as $$
  select
    s.id,
    s.lodge_id,
    s.lodge_name,
    s.title,
    s.description,
    s.category,
    s.priority,
    s.status,
    coalesce(s.admin_notes, '') as admin_notes,
    s.created_at,
    s.updated_at,
    s.resolved_at,
    coalesce(first_manager.sender_name, '') as requester_name,
    coalesce(first_manager.sender_role, '') as requester_role,
    coalesce(first_manager.sender_user_id, '') as requester_user_id,
    coalesce(thread.messages, '[]'::jsonb) as messages,
    manager_receipt.last_read_message_id as manager_read_message_id,
    manager_receipt.last_read_at as manager_read_at,
    desk_receipt.last_read_message_id as front_desk_read_message_id,
    desk_receipt.last_read_at as front_desk_read_at,
    exists (
      select 1
        from public.support_ticket_messages unread_manager
       where unread_manager.ticket_id = s.id
         and coalesce(unread_manager.visibility, 'customer') <> 'internal'
         and lower(coalesce(unread_manager.sender_type, '')) not in
           ('manager', 'manager_pwa', 'pwa', 'mobile', 'mobile_manager')
         and (
           manager_receipt.last_read_message_id is null
           or (unread_manager.created_at, unread_manager.id)
              > (manager_read_message.created_at, manager_read_message.id)
         )
    ) as manager_has_unread,
    exists (
      select 1
        from public.support_ticket_messages unread_desk
       where unread_desk.ticket_id = s.id
         and coalesce(unread_desk.visibility, 'customer') <> 'internal'
         and lower(coalesce(unread_desk.sender_type, '')) in
           ('manager', 'manager_pwa', 'pwa', 'mobile', 'mobile_manager')
         and (
           desk_receipt.last_read_message_id is null
           or (unread_desk.created_at, unread_desk.id)
              > (desk_read_message.created_at, desk_read_message.id)
         )
    ) as front_desk_has_unread
  from public.support_tickets s
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'ticket_id', m.ticket_id,
        'lodge_id', m.lodge_id,
        'body', m.body,
        'sender_type', m.sender_type,
        'sender_name', m.sender_name,
        'sender_role', m.sender_role,
        'sender_user_id', m.sender_user_id,
        'sender_surface', m.sender_surface,
        'metadata', m.metadata,
        'visibility', coalesce(m.visibility, 'customer'),
        'created_at', m.created_at
      )
      order by m.created_at asc, m.id asc
    ) as messages
    from public.support_ticket_messages m
    where m.ticket_id = s.id
      and coalesce(m.visibility, 'customer') <> 'internal'
  ) thread on true
  left join lateral (
    select m.sender_name, m.sender_role, m.sender_user_id
      from public.support_ticket_messages m
     where m.ticket_id = s.id
       and lower(coalesce(m.sender_type, '')) in
         ('manager', 'manager_pwa', 'pwa', 'mobile', 'mobile_manager')
     order by m.created_at asc, m.id asc
     limit 1
  ) first_manager on true
  left join public.support_ticket_read_receipts manager_receipt
    on manager_receipt.ticket_id = s.id
   and manager_receipt.audience = 'manager'
  left join public.support_ticket_messages manager_read_message
    on manager_read_message.id = manager_receipt.last_read_message_id
  left join public.support_ticket_read_receipts desk_receipt
    on desk_receipt.ticket_id = s.id
   and desk_receipt.audience = 'front_desk'
  left join public.support_ticket_messages desk_read_message
    on desk_read_message.id = desk_receipt.last_read_message_id
  where s.lodge_id = p_lodge_id
    and public.app_lodge_access(p_lodge_id)
  order by coalesce(s.updated_at, s.created_at) desc, s.id desc
  limit greatest(coalesce(p_limit, 50), 1);
$$;

revoke all on function public.get_lodge_support_tickets(uuid, integer) from public;
grant execute on function public.get_lodge_support_tickets(uuid, integer)
  to anon, authenticated, service_role;

commit;

notify pgrst, 'reload schema';
