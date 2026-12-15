-- CC18: narrow scoped diagnostic counts for Command Central System Health.
-- SOURCE ONLY — not deployed by this change.
--
-- Replaces bulk diagnostic reads and magic search probes with one
-- permission-gated RPC returning small per-source counts. Each section
-- is computed independently: a failing section reports
-- available=false with its error class while the others still return,
-- so unknown / no-signal / true-zero stay distinguishable. Counts are
-- point-in-time at generated_at; transport success alone never implies
-- freshness. Optional p_lodge_id scopes lodge-owned sources; leads are
-- not lodge-scoped and report available=false under a lodge filter.

create or replace function public.cc_get_diagnostic_counts(
  p_lodge_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_generated_at timestamptz := now();
  v_result jsonb := jsonb_build_object('generated_at', v_generated_at, 'lodge_id', p_lodge_id);
  v_count bigint;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;

  begin
    select count(*) into v_count from public.settings s
     where s.deleted = false
       and (p_lodge_id is null or s.lodge_id = p_lodge_id);
    v_result := v_result || jsonb_build_object('companies_active',
      jsonb_build_object('available', true, 'count', v_count));
  exception when others then
    v_result := v_result || jsonb_build_object('companies_active',
      jsonb_build_object('available', false, 'error', SQLSTATE));
  end;

  begin
    select count(*) into v_count from public.licenses l
     where l.is_active = true
       and (p_lodge_id is null or l.lodge_id = p_lodge_id);
    v_result := v_result || jsonb_build_object('licenses_active',
      jsonb_build_object('available', true, 'count', v_count));
  exception when others then
    v_result := v_result || jsonb_build_object('licenses_active',
      jsonb_build_object('available', false, 'error', SQLSTATE));
  end;

  begin
    select count(*) into v_count from public.support_tickets t
     where t.priority in ('Urgent', 'Critical')
       and coalesce(lower(t.status), '') not in ('resolved', 'closed')
       and (p_lodge_id is null or t.lodge_id = p_lodge_id);
    v_result := v_result || jsonb_build_object('tickets_open_urgent',
      jsonb_build_object('available', true, 'count', v_count));
  exception when others then
    v_result := v_result || jsonb_build_object('tickets_open_urgent',
      jsonb_build_object('available', false, 'error', SQLSTATE));
  end;

  begin
    select count(*) into v_count from public.device_health_reports dhr
     where dhr.reported_at > v_generated_at - interval '24 hours'
       and (dhr.failed_queue_count > 0 or dhr.reconciliation_state = 'mismatch')
       and (p_lodge_id is null or dhr.lodge_id = p_lodge_id);
    v_result := v_result || jsonb_build_object('devices_failed_24h',
      jsonb_build_object('available', true, 'count', v_count));
  exception when others then
    v_result := v_result || jsonb_build_object('devices_failed_24h',
      jsonb_build_object('available', false, 'error', SQLSTATE));
  end;

  if p_lodge_id is not null then
    v_result := v_result || jsonb_build_object('leads_overdue',
      jsonb_build_object('available', false, 'error', 'not_lodge_scoped'));
  else
    begin
      select count(*) into v_count from public.marketing_leads ml
       where ml.follow_up_at is not null
         and ml.follow_up_at < v_generated_at
         and (ml.stage is null or ml.stage not in ('won', 'lost'));
      v_result := v_result || jsonb_build_object('leads_overdue',
        jsonb_build_object('available', true, 'count', v_count));
    exception when others then
      v_result := v_result || jsonb_build_object('leads_overdue',
        jsonb_build_object('available', false, 'error', SQLSTATE));
    end;
  end if;

  return v_result;
end;
$$;

revoke all on function public.cc_get_diagnostic_counts(uuid) from public;
grant execute on function public.cc_get_diagnostic_counts(uuid) to authenticated, service_role;
