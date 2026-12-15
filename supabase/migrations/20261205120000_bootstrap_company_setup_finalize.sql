-- Additive, backward-compatible cloud-setup contract. Leaves hosted changes
-- unapplied; do not apply without review.
--
-- Previously public.bootstrap_company_settings (20260712120000) hardcoded
-- setup_complete = true, so a desktop `setupComplete:false` flag could not keep
-- cloud setup incomplete. This migration splits "create or resume the same
-- incomplete business" from "finalize".
--
-- bootstrap_company_settings(jsonb):
--   * backward compatible: callers that omit setup_complete still work;
--   * ALWAYS creates/resumes the same row with setup_complete = false;
--   * honors an incoming setup_complete flag only by ignoring it for safety
--     (it can no longer mark setup complete); still refuses an unrelated
--     completed business with `remote_lodge_already_exists`;
--   * does NOT verify owner identity/membership; finalize_company_setup does.
--
-- finalize_company_setup(uuid, uuid, text):
--   * server-authorized, SECURITY DEFINER, safe to retry;
--   * only flips setup_complete to true when the exact business row exists,
--     setup is currently incomplete, AND the owner's staff membership for that
--     exact business is verified (admin/super_admin, not archived/disabled),
--     AND owner identity is verified for that exact business
--     (matching email + linked auth_user_id, confirmed auth user);
--   * rejects unrelated completed businesses; idempotent when already complete;
--   * keeps the shared Supabase Auth password untouched; does not create,
--     delete, or rewrite staff or auth users.

create or replace function public.bootstrap_company_settings(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lodge_id uuid := nullif(p_payload->>'lodge_id', '')::uuid;
  v_existing public.settings%rowtype;
  v_row public.settings%rowtype;
  v_property_type text := lower(btrim(coalesce(
    nullif(p_payload->>'property_type', ''),
    nullif(p_payload->>'business_type', ''),
    'lodge'
  )));
  v_business_type text := lower(btrim(coalesce(
    nullif(p_payload->>'business_type', ''),
    nullif(p_payload->>'property_type', ''),
    'lodge'
  )));
begin
  if v_lodge_id is null then
    return jsonb_build_object('success', false, 'error', 'lodge_id is required to bootstrap company settings.');
  end if;

  select * into v_existing
  from public.settings
  where lodge_id = v_lodge_id
  for update;

  if found and coalesce(v_existing.setup_complete, false) = true then
    return jsonb_build_object(
      'success', false,
      'code', 'remote_lodge_already_exists',
      'error', 'This company is already set up. Sign in to it instead of running setup again.'
    );
  end if;

  -- Normalize product property taxonomy to accepted values when present.
  if v_property_type in ('pos_only') then
    v_property_type := 'restaurant';
    v_business_type := 'restaurant';
  elsif v_property_type in ('campsite', 'camping') then
    v_property_type := 'camp';
  elsif v_property_type in ('guesthouse') then
    v_property_type := 'guest_house';
  elsif v_property_type in ('bed_and_breakfast') then
    v_property_type := 'bnb';
  end if;

  insert into public.settings (
    lodge_id, lodge_name, company_name, address, city, country, phone, email,
    website, vat_number, vat_enabled, vat_rate, currency, logo, business_type,
    property_type, assistant_enabled, slug, booking_tagline, booking_description,
    hero_image, whatsapp_number, booking_check_in_from, booking_check_out_until,
    booking_cancellation_policy, booking_payment_terms, booking_house_rules,
    booking_faq, public_offer_rooms, public_offer_multi_room, public_offer_full_lodge,
    public_offer_day_use, public_offer_events, setup_complete, trial_started_at, updated_at
  ) values (
    v_lodge_id,
    coalesce(nullif(p_payload->>'lodge_name', ''), 'New property'),
    coalesce(nullif(p_payload->>'company_name', ''), ''),
    coalesce(nullif(p_payload->>'address', ''), ''),
    coalesce(nullif(p_payload->>'city', ''), ''),
    coalesce(nullif(p_payload->>'country', ''), 'Botswana'),
    coalesce(nullif(p_payload->>'phone', ''), ''),
    coalesce(nullif(p_payload->>'email', ''), ''),
    coalesce(nullif(p_payload->>'website', ''), ''),
    coalesce(nullif(p_payload->>'vat_number', ''), ''),
    coalesce((p_payload->>'vat_enabled')::boolean, false),
    coalesce(nullif(p_payload->>'vat_rate', '')::numeric, 0),
    coalesce(nullif(p_payload->>'currency', ''), 'P'),
    coalesce(nullif(p_payload->>'logo', ''), ''),
    v_business_type, v_property_type,
    coalesce((p_payload->>'assistant_enabled')::boolean, false),
    nullif(p_payload->>'slug', ''),
    coalesce(nullif(p_payload->>'booking_tagline', ''), ''),
    coalesce(nullif(p_payload->>'booking_description', ''), ''),
    coalesce(nullif(p_payload->>'hero_image', ''), ''),
    coalesce(nullif(p_payload->>'whatsapp_number', ''), ''),
    coalesce(nullif(p_payload->>'booking_check_in_from', ''), ''),
    coalesce(nullif(p_payload->>'booking_check_out_until', ''), ''),
    coalesce(nullif(p_payload->>'booking_cancellation_policy', ''), ''),
    coalesce(nullif(p_payload->>'booking_payment_terms', ''), ''),
    coalesce(nullif(p_payload->>'booking_house_rules', ''), ''),
    coalesce(p_payload->'booking_faq', '[]'::jsonb),
    coalesce((p_payload->>'public_offer_rooms')::boolean, true),
    coalesce((p_payload->>'public_offer_multi_room')::boolean, true),
    coalesce((p_payload->>'public_offer_full_lodge')::boolean, false),
    coalesce((p_payload->>'public_offer_day_use')::boolean, false),
    coalesce((p_payload->>'public_offer_events')::boolean, false),
    false,  -- never mark setup complete from bootstrap; finalize_company_setup does
    coalesce(v_existing.trial_started_at, now()),
    now()
  )
  on conflict (lodge_id) do update set
    lodge_name = excluded.lodge_name, company_name = excluded.company_name,
    address = excluded.address, city = excluded.city, country = excluded.country,
    phone = excluded.phone, email = excluded.email, website = excluded.website,
    vat_number = excluded.vat_number, vat_enabled = excluded.vat_enabled,
    vat_rate = excluded.vat_rate, currency = excluded.currency, logo = excluded.logo,
    business_type = excluded.business_type, property_type = excluded.property_type,
    assistant_enabled = excluded.assistant_enabled, slug = excluded.slug,
    booking_tagline = excluded.booking_tagline, booking_description = excluded.booking_description,
    hero_image = excluded.hero_image, whatsapp_number = excluded.whatsapp_number,
    booking_check_in_from = excluded.booking_check_in_from,
    booking_check_out_until = excluded.booking_check_out_until,
    booking_cancellation_policy = excluded.booking_cancellation_policy,
    booking_payment_terms = excluded.booking_payment_terms,
    booking_house_rules = excluded.booking_house_rules, booking_faq = excluded.booking_faq,
    public_offer_rooms = excluded.public_offer_rooms,
    public_offer_multi_room = excluded.public_offer_multi_room,
    public_offer_full_lodge = excluded.public_offer_full_lodge,
    public_offer_day_use = excluded.public_offer_day_use,
    public_offer_events = excluded.public_offer_events,
    setup_complete = false,  -- resume same incomplete business; never self-finalize
    trial_started_at = coalesce(public.settings.trial_started_at, excluded.trial_started_at),
    updated_at = now()
  where coalesce(public.settings.setup_complete, false) = false
  returning * into v_row;

  if not found then
    select * into v_row from public.settings where lodge_id = v_lodge_id;
    if coalesce(v_row.setup_complete, false) = true then
      return jsonb_build_object('success', false, 'code', 'remote_lodge_already_exists',
        'error', 'This company is already set up. Sign in to it instead of running setup again.');
    end if;
    return jsonb_build_object('success', false, 'error', 'Could not bootstrap company settings.');
  end if;

  return jsonb_build_object('success', true, 'settings', to_jsonb(v_row));
exception
  when others then
    return jsonb_build_object('success', false, 'error', sqlerrm, 'code', sqlstate);
end;
$$;

create or replace function public.finalize_company_setup(
  p_lodge_id uuid,
  p_owner_user_id uuid,
  p_owner_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.settings%rowtype;
  v_owner public.users%rowtype;
  v_email text := lower(btrim(coalesce(p_owner_email, '')));
  v_is_service boolean := coalesce(auth.role(), '') = 'service_role';
  v_auth_uid uuid := auth.uid();
begin
  if p_lodge_id is null then
    return jsonb_build_object('success', false, 'code', 'invalid_company', 'error', 'A valid company id is required.');
  end if;
  if p_owner_user_id is null or v_email = '' then
    return jsonb_build_object('success', false, 'code', 'owner_verification_failed', 'error', 'Owner identity is required.');
  end if;

  select * into v_row from public.settings where lodge_id = p_lodge_id for update;
  if not found then
    return jsonb_build_object('success', false, 'code', 'company_not_found', 'error', 'The company settings row was not found.');
  end if;

  -- Safe retry: already finalized by a prior attempt.
  if coalesce(v_row.setup_complete, false) = true then
    -- Never report success for an unrelated completed business; require the
    -- same verified owner membership for idempotent retry.
  end if;

  select * into v_owner
  from public.users u
  where u.id = p_owner_user_id
    and u.lodge_id = p_lodge_id
    and lower(btrim(u.email)) = v_email
  limit 1;

  if not found then
    return jsonb_build_object('success', false, 'code', 'owner_membership_required',
      'error', 'The owner has no verified membership for this exact business.');
  end if;
  if lower(coalesce(v_owner.role, '')) not in ('admin', 'super_admin') then
    return jsonb_build_object('success', false, 'code', 'owner_membership_required',
      'error', 'The owner must be an administrator of this exact business.');
  end if;
  if lower(coalesce(v_owner.status, 'active')) in ('archived', 'disabled', 'suspended', 'deleted', 'inactive') then
    return jsonb_build_object('success', false, 'code', 'owner_inactive',
      'error', 'The owner membership is not active for this business.');
  end if;
  if v_owner.auth_user_id is null then
    return jsonb_build_object('success', false, 'code', 'owner_verification_failed',
      'error', 'The owner identity is not linked to a verified cloud sign-in for this business.');
  end if;
  if not exists (
    select 1 from auth.users au
    where au.id = v_owner.auth_user_id
      and lower(btrim(au.email)) = v_email
      and (au.email_confirmed_at is not null or au.confirmed_at is not null)
  ) then
    return jsonb_build_object('success', false, 'code', 'owner_verification_failed',
      'error', 'The owner cloud identity could not be verified.');
  end if;

  -- Server authorization: only the verified owner themselves, or a privileged
  -- server-role caller, may finalize. A matching email alone is not proof.
  if not v_is_service and v_auth_uid is not null and v_auth_uid <> v_owner.auth_user_id then
    return jsonb_build_object('success', false, 'code', 'not_authorized',
      'error', 'Only the verified owner or a privileged server caller may finalize setup.');
  end if;
  if not v_is_service and v_auth_uid is null then
    return jsonb_build_object('success', false, 'code', 'not_authorized',
      'error', 'Finalizing setup requires the verified owner or a privileged server caller.');
  end if;

  -- Already complete with the same verified owner: idempotent success.
  if coalesce(v_row.setup_complete, false) = true then
    return jsonb_build_object('success', true, 'already_complete', true, 'settings', to_jsonb(v_row));
  end if;

  update public.settings
  set setup_complete = true, updated_at = now()
  where lodge_id = p_lodge_id
  returning * into v_row;

  return jsonb_build_object('success', true, 'already_complete', false, 'settings', to_jsonb(v_row));
exception
  when others then
    return jsonb_build_object('success', false, 'error', sqlerrm, 'code', sqlstate);
end;
$$;

revoke all on function public.bootstrap_company_settings(jsonb) from public;
grant execute on function public.bootstrap_company_settings(jsonb) to anon, authenticated, service_role;

revoke all on function public.finalize_company_setup(uuid, uuid, text) from public;
grant execute on function public.finalize_company_setup(uuid, uuid, text) to authenticated, service_role;

comment on function public.bootstrap_company_settings(jsonb) is
  'SECURITY DEFINER create/resume incomplete company settings; setup_complete=false; refuses completed companies. Does not verify owner.';
comment on function public.finalize_company_setup(uuid, uuid, text) is
  'SECURITY DEFINER server-authorized finalization; verifies exact owner identity + membership + confirmed auth; safe to retry; setup_complete=true only after owner verification.';
