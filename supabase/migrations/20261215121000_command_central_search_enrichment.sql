-- CC05: enrich app_global_search with structured identity so Command
-- Central search navigates by immutable IDs instead of display titles.
-- SOURCE ONLY — not deployed by this change.
--
-- Supersedes the 20260614160000 definition (same signature, gate, grants,
-- and {ok, results} envelope):
--   * every row now also carries lodge_id/company_id and product_id taken
--     from structured source columns (settings.lodge_id, licenses.lodge_id
--     + licenses.product_id, support_tickets.lodge_id,
--     device_health_reports.lodge_id; leads have neither and return null).
--     The renderer adapter (searchAdapter.js) already consumes these
--     fields and never guesses identity from title/subtitle text.
--   * LIKE wildcards in the operator query are escaped, so '%'/'_' in a
--     query match literally instead of widening the search.
--   * exact immutable-ID matches are included per type (lodge/license/
--     ticket/lead id, license_key), so an exact case/company ID search
--     resolves even when no title matches.
--   * per-source ordering is deterministic (title-ish key, then id)
--     before LIMIT, and the limit is clamped to 1..100.
-- Access filtering stays at the existing gate (service role or
-- super_admin); the desktop Main handler additionally requires the
-- command_central.view capability before dispatch.

create or replace function public.app_global_search(
  p_query text,
  p_limit int default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_results jsonb := '[]'::jsonb;
  v_query text;
  v_pattern text;
  v_limit int;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;

  if length(p_query) < 2 then
    return jsonb_build_object('ok', true, 'results', '[]'::jsonb, 'error', 'Query must be at least 2 characters');
  end if;

  v_query := lower(btrim(p_query));
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_limit := least(greatest(coalesce(p_limit, 20), 1), 100);

  -- Lodges (settings is the company/lodge entity)
  select v_results || jsonb_agg(row_to_json(t)) into v_results
  from (
    select 'lodge' as type, s.lodge_id::text as id, coalesce(s.lodge_name, s.company_name, 'Unknown') as title,
           s.business_type as subtitle, 'Home' as icon,
           s.lodge_id::text as lodge_id, s.lodge_id::text as company_id,
           null::text as product_id
    from public.settings s
    where s.deleted = false
      and (lower(s.lodge_name) like v_pattern escape '\'
           or lower(s.company_name) like v_pattern escape '\'
           or lower(s.email) like v_pattern escape '\'
           or s.lodge_id::text = v_query)
    order by lower(coalesce(s.lodge_name, s.company_name, '')), s.lodge_id
    limit v_limit
  ) t;

  -- Licenses
  select v_results || jsonb_agg(row_to_json(t)) into v_results
  from (
    select 'license' as type, l.id::text as id,
           (l.subscription_plan || ' — ' || coalesce(s.lodge_name, l.lodge_name, 'Unknown')) as title,
           (case when l.is_active then 'active' else 'inactive' end) as subtitle,
           'CreditCard' as icon,
           l.lodge_id::text as lodge_id, l.lodge_id::text as company_id,
           l.product_id as product_id
    from public.licenses l
    left join public.settings s on s.lodge_id = l.lodge_id
    where lower(l.subscription_plan) like v_pattern escape '\'
       or lower(l.lodge_name) like v_pattern escape '\'
       or lower(l.license_key) like v_pattern escape '\'
       or l.id::text = v_query
       or lower(l.license_key) = v_query
    order by lower(coalesce(s.lodge_name, l.lodge_name, '')), l.subscription_plan, l.id
    limit v_limit
  ) t;

  -- Support tickets (using title)
  select v_results || jsonb_agg(row_to_json(t)) into v_results
  from (
    select 'ticket' as type, t.id::text as id, t.title,
           (t.priority || ' — ' || t.status) as subtitle, 'LifeBuoy' as icon,
           t.lodge_id::text as lodge_id, t.lodge_id::text as company_id,
           null::text as product_id
    from public.support_tickets t
    where lower(t.title) like v_pattern escape '\'
       or lower(t.description) like v_pattern escape '\'
       or t.id::text = v_query
    order by lower(t.title), t.id
    limit v_limit
  ) t;

  -- Marketing leads (prospects: no company/product identity yet)
  select v_results || jsonb_agg(row_to_json(t)) into v_results
  from (
    select 'lead' as type, ml.id::text as id, ml.contact_name as title,
           (ml.lodge_name || ' — ' || coalesce(ml.stage, ml.status, 'new')) as subtitle,
           'Users' as icon,
           null::text as lodge_id, null::text as company_id,
           null::text as product_id
    from public.marketing_leads ml
    where lower(ml.contact_name) like v_pattern escape '\'
       or lower(ml.lodge_name) like v_pattern escape '\'
       or lower(ml.email) like v_pattern escape '\'
       or ml.id::text = v_query
    order by lower(ml.contact_name), ml.id
    limit v_limit
  ) t;

  -- Device health reports (using real columns)
  select v_results || jsonb_agg(row_to_json(t)) into v_results
  from (
    select 'device' as type, dhr.id::text as id,
           (dhr.device_id || ' (' || dhr.client_type || ')') as title,
           (dhr.reconciliation_state || ' — ' || coalesce(s.lodge_name, dhr.lodge_id::text)) as subtitle,
           'Server' as icon,
           dhr.lodge_id::text as lodge_id, dhr.lodge_id::text as company_id,
           null::text as product_id
    from public.device_health_reports dhr
    left join public.settings s on s.lodge_id = dhr.lodge_id
    where lower(dhr.device_id) like v_pattern escape '\'
       or lower(dhr.lodge_id::text) like v_pattern escape '\'
       or dhr.id::text = v_query
    order by lower(dhr.device_id), dhr.id
    limit v_limit
  ) t;

  return jsonb_build_object('ok', true, 'results', coalesce(v_results, '[]'::jsonb));
end;
$$;

revoke all on function public.app_global_search(text, int) from public;
grant execute on function public.app_global_search(text, int) to authenticated, service_role;
