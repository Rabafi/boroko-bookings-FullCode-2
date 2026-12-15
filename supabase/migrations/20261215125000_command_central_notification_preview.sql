-- CC16: permission-filtered READ-ONLY notification-rule evaluation.
-- SOURCE ONLY — not deployed by this change.
--
-- app_evaluate_notification_rule_preview runs the identical CASE queries
-- as app_evaluate_notification_rule (20260614150000) but only SELECTs:
-- it inserts nothing into notification_events or admin_notifications.
-- Operators can therefore see exactly what a dispatch would create
-- (entity_type/entity_id/entity_label per pending row) without creating
-- it. Cooldown suppression mirrors dispatch semantics: while a rule is
-- in cooldown the preview reports cooldown_active with zero pending.
-- The mutating evaluate RPCs are unchanged.

create or replace function public.app_evaluate_notification_rule_preview(p_rule_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rule record;
  v_last_dispatch timestamptz;
  v_pending jsonb := '[]'::jsonb;
  v_trial_length_days int := 30;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;

  select * into v_rule from public.notification_rules where rule_key = p_rule_key and enabled = true;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Rule not found or disabled');
  end if;

  select dispatched_at into v_last_dispatch
  from public.notification_events
  where rule_key = p_rule_key and dispatched = true
  order by dispatched_at desc limit 1;

  if v_last_dispatch is not null and v_last_dispatch > now() - (v_rule.cooldown_minutes || ' minutes')::interval then
    return jsonb_build_object(
      'ok', true, 'preview', true, 'rule_key', p_rule_key,
      'cooldown_active', true, 'would_create', '[]'::jsonb, 'would_create_count', 0
    );
  end if;

  case p_rule_key
    when 'trial_ending' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'entity_type', 'lodge', 'entity_id', s.lodge_id::text,
        'entity_label', coalesce(s.lodge_name, s.company_name, 'Unknown')
      ) order by s.lodge_id), '[]'::jsonb)
      into v_pending
      from public.settings s
      where s.trial_started_at is not null
        and s.deleted = false
        and (s.trial_started_at + (v_trial_length_days || ' days')::interval) > now()
        and (s.trial_started_at + (v_trial_length_days || ' days')::interval) <= now() + interval '3 days'
        and not exists (
          select 1 from public.notification_events ne
          where ne.rule_key = 'trial_ending' and ne.entity_id = s.lodge_id::text
            and ne.created_at > now() - interval '7 days'
        );

    when 'trial_expired' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'entity_type', 'lodge', 'entity_id', s.lodge_id::text,
        'entity_label', coalesce(s.lodge_name, s.company_name, 'Unknown')
      ) order by s.lodge_id), '[]'::jsonb)
      into v_pending
      from public.settings s
      where s.trial_started_at is not null
        and s.deleted = false
        and (s.trial_started_at + (v_trial_length_days || ' days')::interval) < now()
        and not exists (
          select 1 from public.notification_events ne
          where ne.rule_key = 'trial_expired' and ne.entity_id = s.lodge_id::text
            and ne.created_at > now() - interval '7 days'
        );

    when 'sync_failure' then
      select coalesce(jsonb_agg(pending_row order by pending_row->>'entity_id'), '[]'::jsonb)
      into v_pending
      from (
        select jsonb_build_object(
          'entity_type', 'lodge', 'entity_id', dhr.lodge_id::text,
          'entity_label', coalesce(s.lodge_name, s.company_name, dhr.lodge_id::text)
        ) as pending_row
        from public.device_health_reports dhr
        left join public.settings s on s.lodge_id = dhr.lodge_id
        where (dhr.failed_queue_count > 0 or dhr.reconciliation_state = 'mismatch')
          and dhr.reported_at > now() - interval '24 hours'
          and not exists (
            select 1 from public.notification_events ne
            where ne.rule_key = 'sync_failure' and ne.entity_id = dhr.lodge_id::text
              and ne.created_at > now() - interval '24 hours'
          )
      ) rows;

    when 'license_expiring' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'entity_type', 'lodge', 'entity_id', s.lodge_id::text,
        'entity_label', coalesce(s.lodge_name, s.company_name, 'Unknown')
      ) order by s.lodge_id), '[]'::jsonb)
      into v_pending
      from public.settings s
      join public.licenses l on l.lodge_id = s.lodge_id
      where l.is_active = true
        and l.expires_at is not null
        and l.expires_at > now()
        and l.expires_at <= now() + interval '7 days'
        and not exists (
          select 1 from public.notification_events ne
          where ne.rule_key = 'license_expiring' and ne.entity_id = s.lodge_id::text
            and ne.created_at > now() - interval '14 days'
        );

    when 'support_urgent' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'entity_type', 'ticket', 'entity_id', t.id::text,
        'entity_label', t.title
      ) order by t.id), '[]'::jsonb)
      into v_pending
      from public.support_tickets t
      where t.priority in ('Urgent', 'Critical')
        and t.status not in ('resolved', 'closed')
        and not exists (
          select 1 from public.notification_events ne
          where ne.rule_key = 'support_urgent' and ne.entity_id = t.id::text
            and ne.created_at > now() - interval '24 hours'
        );

    when 'lead_followup_overdue' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'entity_type', 'lead', 'entity_id', ml.id::text,
        'entity_label', ml.contact_name || ' (' || ml.lodge_name || ')'
      ) order by ml.id), '[]'::jsonb)
      into v_pending
      from public.marketing_leads ml
      where ml.follow_up_at is not null
        and ml.follow_up_at < now()
        and (ml.stage is null or ml.stage not in ('won', 'lost'))
        and not exists (
          select 1 from public.notification_events ne
          where ne.rule_key = 'lead_followup_overdue' and ne.entity_id = ml.id::text
            and ne.created_at > now() - interval '7 days'
        );

    else
      return jsonb_build_object('ok', false, 'error', 'Unknown rule: ' || p_rule_key);
  end case;

  return jsonb_build_object(
    'ok', true, 'preview', true, 'rule_key', p_rule_key,
    'cooldown_active', false,
    'would_create', v_pending,
    'would_create_count', jsonb_array_length(v_pending)
  );
end;
$$;

revoke all on function public.app_evaluate_notification_rule_preview(text) from public;
grant execute on function public.app_evaluate_notification_rule_preview(text) to authenticated, service_role;
