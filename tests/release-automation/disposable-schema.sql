-- Minimal disposable baseline for release-automation migration tests.
create extension if not exists pgcrypto;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;

create or replace function public.app_request_role() returns text language sql stable as $$
  select lower(coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('role', true), ''), ''));
$$;
create or replace function public.app_is_service_role() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(current_setting('app.service_role', true), '') = 'service_role' or public.app_request_role() = 'service_role';
$$;
create or replace function public.app_current_role(p_token text default null) returns text language sql stable as $$ select 'service_role'; $$;
create or replace function public.app_current_user_id(p_token text default null) returns uuid language sql stable as $$ select null::uuid; $$;

create table if not exists public.app_releases (
  id uuid primary key default gen_random_uuid(),
  version text not null,
  release_notes text not null default '',
  channel text not null default 'stable',
  force_update boolean not null default false,
  min_version text,
  rollout_pct int not null default 0 check (rollout_pct >= 0 and rollout_pct <= 100),
  status text not null default 'rolling_out' check (status in ('draft','rolling_out','full','paused','retired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
