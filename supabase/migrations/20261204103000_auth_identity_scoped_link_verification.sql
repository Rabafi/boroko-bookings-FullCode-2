-- Link a Supabase Auth identity to the exact selected business only after the
-- server confirms the authenticated user's email is verified. Never replace a
-- different identity already linked to that scoped staff profile.
create or replace function public.authenticate_user_from_supabase(
  p_lodge_id uuid,
  p_session_type text default 'desktop'
)
returns table(
  contract_version integer,
  found boolean,
  authenticated boolean,
  id uuid,
  name text,
  email text,
  role text,
  status text,
  lodge_id uuid,
  created_at timestamptz,
  session_token text,
  session_expires_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_auth_user_id uuid := public.app_authenticated_user_id();
  v_email text := public.app_authenticated_email();
  v_verified_email text;
  v_email_confirmed_at timestamptz;
  v_user public.users%rowtype;
  v_email_match_count integer := 0;
  v_effective_lodge_id uuid := p_lodge_id;
begin
  if v_auth_user_id is null or v_email is null then
    return query
    select
      4, false, false, null::uuid, ''::text, v_email, null::text, null::text, p_lodge_id,
      null::timestamptz, null::text, null::timestamptz;
    return;
  end if;

  -- Read the authoritative Auth row, not renderer metadata or email equality.
  select lower(btrim(coalesce(auth_user.email, ''))), auth_user.email_confirmed_at
    into v_verified_email, v_email_confirmed_at
  from auth.users auth_user
  where auth_user.id = v_auth_user_id;

  if v_email_confirmed_at is null or v_verified_email is null or v_verified_email <> v_email then
    return query
    select
      4, false, false, null::uuid, ''::text, v_email, null::text, null::text, p_lodge_id,
      null::timestamptz, null::text, null::timestamptz;
    return;
  end if;

  select count(*)
    into v_email_match_count
  from public.users u
  where u.lodge_id = v_effective_lodge_id
    and lower(btrim(u.email)) = v_email;

  -- A caller that chose a business may never fall through to another business.
  if v_email_match_count = 0 and p_lodge_id is not null then
    return query
    select
      4, false, false, null::uuid, ''::text, v_email, null::text, null::text, p_lodge_id,
      null::timestamptz, null::text, null::timestamptz;
    return;
  end if;

  if v_email_match_count = 0 then
    select count(*), (array_agg(u.lodge_id order by u.created_at, u.id))[1]
      into v_email_match_count, v_effective_lodge_id
    from public.users u
    where lower(btrim(u.email)) = v_email;
  end if;

  if v_email_match_count <> 1 then
    return query
    select
      4, false, false, null::uuid, ''::text, v_email, null::text, null::text, p_lodge_id,
      null::timestamptz, null::text, null::timestamptz;
    return;
  end if;

  select u.*
    into v_user
  from public.users u
  where u.lodge_id = v_effective_lodge_id
    and lower(btrim(u.email)) = v_email
  for update;

  if exists (
    select 1
    from public.users conflict
    where conflict.lodge_id = v_effective_lodge_id
      and conflict.auth_user_id = v_auth_user_id
      and conflict.id <> v_user.id
  ) then
    raise exception 'Supabase Auth identity is already linked to another staff profile in this business';
  end if;

  if v_user.auth_user_id is not null and v_user.auth_user_id <> v_auth_user_id then
    raise exception 'This staff profile is already linked to a different Supabase Auth identity. An authorized administrator must reconcile the account before sign-in.';
  end if;

  if v_user.auth_user_id is null then
    update public.users
       set auth_user_id = v_auth_user_id
     where public.users.id = v_user.id
       and public.users.lodge_id = v_effective_lodge_id
       and public.users.auth_user_id is null;
    if not found then
      raise exception 'This staff profile changed while its verified Auth identity was being linked. Refresh and retry sign-in.';
    end if;
    v_user.auth_user_id := v_auth_user_id;
  end if;

  return query
  select
    4,
    true,
    issued.session_token is not null,
    v_user.id,
    v_user.name,
    lower(btrim(v_user.email)),
    lower(btrim(v_user.role)),
    lower(btrim(coalesce(v_user.status, 'active'))),
    v_user.lodge_id,
    v_user.created_at,
    issued.session_token,
    issued.session_expires_at
  from (select 1) keep_row
  left join lateral (
    select issued_row.session_token, issued_row.session_expires_at
    from public.issue_app_session(
      v_user.id,
      v_user.lodge_id,
      v_user.role,
      coalesce(nullif(lower(btrim(p_session_type)), ''), 'desktop'),
      jsonb_build_object(
        'email', lower(btrim(v_user.email)),
        'auth_user_id', v_auth_user_id,
        'auth_link_reconciled', true
      )
    ) as issued_row(session_token, session_expires_at)
    where coalesce(v_user.status, 'active') = 'active'
  ) issued on true;
end;
$$;

grant execute on function public.authenticate_user_from_supabase(uuid, text)
to authenticated, service_role;
