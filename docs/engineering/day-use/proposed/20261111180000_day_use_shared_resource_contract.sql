-- DRAFT ONLY — shared Day Use / Lodge Events resource availability.
-- A local disposable PostgreSQL fixture exercised selected cases on
-- 2026-11-12 (see docs/engineering/day-use/luna-followup-evidence-2026-11-12/).
-- Database-owner review and broader acceptance remain required. No live
-- schema has been changed.
--
-- Shared identity is the lodge-scoped resource_key already used by the common
-- day_use_config.resources list consumed by Day Use and Lodge Events. A
-- requirement in a template is planning data; only a row on pool_day_use or
-- event_booking_resources is an allocation request.
-- The current Conference renderer sends resource keys without timestamps, so
-- its allocations default to the complete event. Existing server RPCs also
-- accept explicit start_at/end_at values; those are stored as independent
-- windows and are never widened to the event span.

begin;

-- Event allocations may either follow the whole event or preserve an
-- explicitly supplied independent window. Preserve existing intervals: only
-- rows exactly matching the current event span are backfilled as whole-event.
-- New legacy RPC inserts with custom times are inferred as independent below.
alter table public.event_booking_resources
  add column if not exists allocation_window_mode text;
update public.event_booking_resources allocation
   set allocation_window_mode = case
     when event.booking_date is not null and event.start_time is not null and event.end_time is not null
      and allocation.start_at = ((event.booking_date + event.start_time) at time zone 'Africa/Gaborone')
      and allocation.end_at = ((event.booking_date + event.end_time) at time zone 'Africa/Gaborone')
     then 'whole_event' else 'independent' end
  from public.conference_bookings event
 where allocation.event_booking_id = event.id
   and allocation.allocation_window_mode is null;
update public.event_booking_resources
   set allocation_window_mode = 'independent'
 where allocation_window_mode is null;
alter table public.event_booking_resources
  alter column allocation_window_mode set not null;
alter table public.event_booking_resources
  drop constraint if exists event_booking_resources_allocation_window_mode_check;
alter table public.event_booking_resources
  add constraint event_booking_resources_allocation_window_mode_check
  check (allocation_window_mode in ('whole_event', 'independent'));

create or replace function public.app_check_shared_resource_window(
  p_lodge_id uuid,
  p_resource_key text,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_day_use_id uuid default null,
  p_event_id uuid default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $shared_resource$
declare
  v_key text := nullif(btrim(p_resource_key), '');
  v_resources jsonb;
begin
  if v_key is null then return; end if;
  if p_lodge_id is null or p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'A resource request needs a lodge and a valid start and end time.' using errcode = '22023';
  end if;

  -- Lock the authoritative shared catalogue row before the resource identity.
  -- The config update guard below uses the same lock order, so an allocation
  -- cannot race a resource removal and leave an orphaned key.
  select coalesce(resources, '[]'::jsonb) into v_resources
    from public.day_use_config
   where lodge_id = p_lodge_id
   for share;
  if not found or not exists (
    select 1 from jsonb_array_elements(coalesce(v_resources, '[]'::jsonb)) as configured(resource)
     where nullif(btrim(configured.resource->>'key'), '') = v_key
  ) then
    raise exception 'This resource is no longer configured for this lodge. Reload resource setup and choose an available resource.' using errcode = '23503';
  end if;

  -- All writers lock the same lodge-scoped resource identity before checking
  -- either surface. Concurrent event and Day Use requests serialize here.
  perform pg_advisory_xact_lock(hashtextextended('shared-resource:' || p_lodge_id::text || ':' || v_key, 0));

  if exists (
    select 1
      from public.event_booking_resources allocation
      join public.conference_bookings event on event.id = allocation.event_booking_id
     where allocation.lodge_id = p_lodge_id
       and allocation.resource_key = v_key
       and event.status not in ('cancelled', 'completed')
       and (p_event_id is null or allocation.event_booking_id <> p_event_id)
       and allocation.start_at < p_end_at
       and allocation.end_at > p_start_at
  ) then
    raise exception 'This resource is already allocated to a Lodge Event during the requested time.' using errcode = '23P01';
  end if;

  if exists (
    select 1
      from public.pool_day_use allocation
     where allocation.lodge_id = p_lodge_id
       and allocation.resource_key = v_key
       and allocation.status <> 'cancelled'
       and (p_day_use_id is null or allocation.id <> p_day_use_id)
       and ((allocation.date + nullif(allocation.start_time, '')::time) at time zone 'Africa/Gaborone') < p_end_at
       and ((allocation.date + coalesce(nullif(allocation.end_time, '')::time,
             nullif(allocation.start_time, '')::time + make_interval(mins => round(coalesce(allocation.duration_hours, 0) * 60)::integer)))
             at time zone 'Africa/Gaborone') > p_start_at
  ) then
    raise exception 'This resource is already requested for another Day Use activity during the requested time.' using errcode = '23P01';
  end if;
end;
$shared_resource$;

create or replace function public.app_guard_day_use_resource_catalogue_update()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $resource_catalogue$
declare
  v_key text;
begin
  if new.resources is not distinct from old.resources then return new; end if;

  -- Day Use allocation checks take a FOR SHARE lock on this row before the
  -- resource advisory lock. The update already holds its row lock, preserving
  -- one lock order and preventing a check/remove race.
  for v_key in
    select distinct nullif(btrim(old_resource->>'key'), '')
      from jsonb_array_elements(coalesce(old.resources, '[]'::jsonb)) as old_items(old_resource)
     where nullif(btrim(old_items.old_resource->>'key'), '') is not null
       and not exists (
         select 1 from jsonb_array_elements(coalesce(new.resources, '[]'::jsonb)) as new_items(new_resource)
          where nullif(btrim(new_items.new_resource->>'key'), '') = nullif(btrim(old_items.old_resource->>'key'), '')
       )
     order by 1
  loop
    perform pg_advisory_xact_lock(hashtextextended('shared-resource:' || new.lodge_id::text || ':' || v_key, 0));
    if exists (
      select 1 from public.pool_day_use allocation
       where allocation.lodge_id = new.lodge_id and allocation.resource_key = v_key
         and allocation.status <> 'cancelled'
    ) or exists (
      select 1 from public.event_booking_resources allocation
      join public.conference_bookings event on event.id = allocation.event_booking_id
       where allocation.lodge_id = new.lodge_id and allocation.resource_key = v_key
         and event.status not in ('cancelled', 'completed')
    ) then
      raise exception 'This resource still has an active Day Use or Lodge Event allocation. Cancel or move those allocations before removing it.' using errcode = '23503';
    end if;
  end loop;
  return new;
end;
$resource_catalogue$;

drop trigger if exists day_use_resource_catalogue_guard on public.day_use_config;
create trigger day_use_resource_catalogue_guard
before update of resources on public.day_use_config
for each row execute function public.app_guard_day_use_resource_catalogue_update();

create or replace function public.app_guard_day_use_shared_resource()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $day_use_resource$
declare
  v_start timestamptz;
  v_end timestamptz;
begin
  if new.resource_key is null or btrim(new.resource_key) = '' or new.status = 'cancelled' then
    return new;
  end if;
  if new.start_time is null or coalesce(new.duration_hours, 0) <= 0 then
    raise exception 'Choose a start time and activity duration before requesting a resource.' using errcode = '22023';
  end if;
  v_start := ((new.date + nullif(new.start_time, '')::time) at time zone 'Africa/Gaborone');
  v_end := ((new.date + coalesce(nullif(new.end_time, '')::time,
    nullif(new.start_time, '')::time + make_interval(mins => round(new.duration_hours * 60)::integer))) at time zone 'Africa/Gaborone');
  perform public.app_check_shared_resource_window(new.lodge_id, new.resource_key, v_start, v_end, new.id, null);
  return new;
end;
$day_use_resource$;

drop trigger if exists pool_day_use_shared_resource_guard on public.pool_day_use;
create trigger pool_day_use_shared_resource_guard
before insert or update of lodge_id, date, start_time, end_time, duration_hours, resource_key, status
on public.pool_day_use
for each row execute function public.app_guard_day_use_shared_resource();

create or replace function public.app_guard_event_shared_resource()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $event_resource$
declare
  v_event record;
  v_expected_start timestamptz;
  v_expected_end timestamptz;
begin
  if not new.exclusive_use then
    raise exception 'Shared-capacity resource allocations are not supported by this contract yet.' using errcode = '0A000';
  end if;
  select lodge_id, booking_date, start_time, end_time, status
    into v_event
    from public.conference_bookings
   where id = new.event_booking_id;
  if not found or v_event.lodge_id <> new.lodge_id then
    raise exception 'The Lodge Event and resource must belong to the same lodge.' using errcode = '42501';
  end if;
  if v_event.booking_date is null or v_event.start_time is null or v_event.end_time is null or v_event.end_time <= v_event.start_time then
    raise exception 'Save a valid event date and time before assigning a shared resource.' using errcode = '22023';
  end if;
  v_expected_start := (v_event.booking_date + v_event.start_time) at time zone 'Africa/Gaborone';
  v_expected_end := (v_event.booking_date + v_event.end_time) at time zone 'Africa/Gaborone';
  if new.start_at is null or new.end_at is null or new.end_at <= new.start_at then
    raise exception 'An event resource needs a valid start and end time.' using errcode = '22023';
  end if;
  if new.allocation_window_mode is null then
    new.allocation_window_mode := case
      when new.start_at = v_expected_start and new.end_at = v_expected_end then 'whole_event'
      else 'independent'
    end;
  end if;
  if new.allocation_window_mode = 'whole_event'
     and (new.start_at is distinct from v_expected_start or new.end_at is distinct from v_expected_end) then
    raise exception 'A whole-event resource must cover the event date and time. Choose an independent window explicitly to keep a separate resource period.' using errcode = '22023';
  elsif new.allocation_window_mode not in ('whole_event', 'independent') then
    raise exception 'Choose whole_event or independent resource timing.' using errcode = '22023';
  end if;
  perform public.app_check_shared_resource_window(
    new.lodge_id, new.resource_key, new.start_at, new.end_at, null, new.event_booking_id
  );
  if exists (select 1 from public.event_booking_resources other
    where other.event_booking_id = new.event_booking_id
      and other.resource_key = new.resource_key and other.id <> new.id) then
    raise exception 'Add a resource only once to an event allocation.' using errcode = '22023';
  end if;
  return new;
end;
$event_resource$;

drop trigger if exists event_booking_resources_shared_guard on public.event_booking_resources;
create trigger event_booking_resources_shared_guard
before insert or update of lodge_id, resource_key, start_at, end_at, exclusive_use, event_booking_id, allocation_window_mode
on public.event_booking_resources
for each row execute function public.app_guard_event_shared_resource();

create or replace function public.app_reconcile_event_shared_resources()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $event_reconcile$
declare
  v_old_start timestamptz;
  v_new_start timestamptz;
  v_new_end timestamptz;
  v_key text;
begin
  if new.status in ('cancelled', 'completed') then return new; end if;
  if new.booking_date is null or new.start_time is null or new.end_time is null or new.end_time <= new.start_time then
    if exists (select 1 from public.event_booking_resources where event_booking_id = new.id) then
      raise exception 'A Lodge Event with resource assignments needs a valid date and time before it can be active.' using errcode = '22023';
    end if;
    return new;
  end if;
  v_old_start := (old.booking_date + old.start_time) at time zone 'Africa/Gaborone';
  v_new_start := (new.booking_date + new.start_time) at time zone 'Africa/Gaborone';
  v_new_end := (new.booking_date + new.end_time) at time zone 'Africa/Gaborone';

  -- Match allocation/catalogue writers: catalogue row before resource locks.
  -- The allocation trigger below reacquires this share lock in this transaction.
  perform 1 from public.day_use_config where lodge_id = new.lodge_id for share;

  -- Acquire all resource locks in a stable order before moving any allocation
  -- so concurrent multi-resource reschedules cannot deadlock by key order.
  for v_key in
    select distinct resource_key from public.event_booking_resources
     where event_booking_id = new.id order by resource_key
  loop
    perform pg_advisory_xact_lock(hashtextextended('shared-resource:' || new.lodge_id::text || ':' || v_key, 0));
  end loop;

  -- Whole-event allocations follow the event's complete date/time. Explicit
  -- independent windows move by the event's start delta while preserving
  -- their duration; an end-only extension does not silently widen them.
  update public.event_booking_resources allocation
     set start_at = v_new_start,
         end_at = v_new_end
   where allocation.event_booking_id = new.id
     and allocation.allocation_window_mode = 'whole_event';
  update public.event_booking_resources allocation
     set start_at = allocation.start_at + (v_new_start - v_old_start),
         end_at = allocation.end_at + (v_new_start - v_old_start)
   where allocation.event_booking_id = new.id
     and allocation.allocation_window_mode = 'independent';
  return new;
end;
$event_reconcile$;

drop trigger if exists conference_bookings_shared_resource_reconcile on public.conference_bookings;
create trigger conference_bookings_shared_resource_reconcile
after update of booking_date, start_time, end_time, status
on public.conference_bookings
for each row
when (old.booking_date is distinct from new.booking_date
   or old.start_time is distinct from new.start_time
   or old.end_time is distinct from new.end_time
   or old.status is distinct from new.status)
execute function public.app_reconcile_event_shared_resources();

-- Trigger helpers execute as the owner; clients cannot call them as RPCs.
revoke all on function public.app_check_shared_resource_window(uuid, text, timestamptz, timestamptz, uuid, uuid) from public, anon, authenticated;
revoke all on function public.app_guard_day_use_resource_catalogue_update() from public, anon, authenticated;
revoke all on function public.app_guard_day_use_shared_resource() from public, anon, authenticated;
revoke all on function public.app_guard_event_shared_resource() from public, anon, authenticated;
revoke all on function public.app_reconcile_event_shared_resources() from public, anon, authenticated;

commit;

-- Bounded current contract: one configured resource key per Day Use entry,
-- interpreted as one exclusive allocation over its explicit duration. Event
-- resource rows continue to use their existing exclusive_use field. This does
-- not implement shared-capacity quantities, multiple Day Use allocations,
-- buffers, maintenance windows, staff scheduling, or a shared future session.
-- The current text-time/party entry is not a session-level scheduler.
-- Each event resource follows the full event span; independent timed
-- sub-windows and prep/teardown buffers are not supported in this contract.
--
-- Isolated acceptance: missing Day Use time/duration fails closed; exact
-- overlap across both surfaces conflicts; adjacent intervals are allowed;
-- same-surface edits exclude self; cancellation/re-activation is safe; crossed
-- last-resource concurrent writers yield one winner; different lodges remain
-- isolated; duplicate operation replay does not double-book; retries and dead
-- letter recovery preserve the original allocation identity. App callers must
-- require the shared authority before presenting an allocation as confirmed.
