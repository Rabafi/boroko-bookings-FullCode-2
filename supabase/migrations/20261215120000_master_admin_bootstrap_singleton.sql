-- CC02: atomic cross-process master-admin bootstrap.
-- SOURCE ONLY — not deployed by this change. Until this migration is
-- applied, desktop setup fails closed (the domain has no direct-insert
-- fallback), so the current racy check-then-insert path cannot recreate
-- two master admins from two processes racing initial setup.
--
-- The singleton guarantee lives at the authority: an advisory transaction
-- lock serialises bootstrap attempts across every process, and the insert
-- happens only when master_admins is still empty. A second caller (same
-- or different email) receives unique_violation and creates nothing.

create or replace function public.bootstrap_master_admin(
  p_email text,
  p_password_hash text,
  p_name text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform pg_advisory_xact_lock(20261215);
  if exists (select 1 from public.master_admins) then
    raise exception 'master admin already exists' using errcode = '23505';
  end if;
  insert into public.master_admins (email, password_hash, name)
  values (lower(btrim(p_email)), p_password_hash, nullif(btrim(coalesce(p_name, '')), ''))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.bootstrap_master_admin(text, text, text) from public;
revoke all on function public.bootstrap_master_admin(text, text, text) from anon, authenticated;
grant execute on function public.bootstrap_master_admin(text, text, text) to service_role;

comment on function public.bootstrap_master_admin(text, text, text) is
  'CC02 singleton bootstrap: advisory-locked insert only when master_admins is empty; service_role only. Source-only until deployed.';
