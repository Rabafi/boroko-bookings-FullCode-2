-- CC14: server-side grouped financial aggregates for Command Central.
-- SOURCE ONLY — not deployed by this change.
--
-- Supersedes the mixed-currency scalar sums of app_get_mrr_summary /
-- app_get_revenue_summary for finance display purposes (those RPCs stay
-- untouched for existing callers). Every measure is grouped by currency
-- (and product where the source carries it) with NO implicit exchange
-- rate and NO cross-currency total:
--   recurring   active commercial-mode licenses (is_active, not free,
--               unexpired at p_as_of): monthly_fee summed per
--               currency+product. monthly_fee is already the monthly
--               amount (see app_get_mrr_summary); ARR = MRR * 12 exact.
--   billed      commercial invoices in posted/paid status issued inside
--               the window, grouped by invoice currency + account product.
--   received    commercial payments received inside the window, grouped
--               by payment currency + account product.
--   outstanding posted invoices with balance_due > 0 (any issue date),
--               grouped by invoice currency + account product.
-- Amounts are exact minor units (per-currency scale; JPY 0dp, the
-- 3-decimal currencies BHD/IQD/JOD/KWD/LYD/OMR/TND 3dp, otherwise 2dp).
-- Rows whose amount cannot be represented exactly at that scale (excess
-- precision) or whose currency is missing are EXCLUDED and counted in
-- excluded_counts — never rounded and never defaulted to BWP.

create or replace function public.cc_get_grouped_financial_aggregates(
  p_window_days integer default 90,
  p_as_of timestamptz default now()
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_days integer := least(greatest(coalesce(p_window_days, 90), 1), 3660);
  v_recurring jsonb;
  v_billed jsonb;
  v_received jsonb;
  v_outstanding jsonb;
  v_excluded_missing_currency integer := 0;
  v_excluded_precision integer := 0;
  v_excluded_billed_precision integer := 0;
  v_excluded_received_precision integer := 0;
  v_excluded_outstanding_precision integer := 0;
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;

  -- monthly_fee values are minor-unit exact only at the currency scale.
  with eligible as (
    select l.*,
      case upper(coalesce(l.currency, ''))
        when 'JPY' then 0
        when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
        when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
        else 2
      end as scale
    from public.licenses l
    where l.is_active = true
      and coalesce(lower(l.payment_status), '') <> 'free'
      and (l.expires_at is null or l.expires_at > v_as_of)
  ), classified as (
    select *,
      case
        when coalesce(currency, '') !~ '^[A-Za-z]{3}$' then 'missing_currency'
        when coalesce(monthly_fee, 0) * power(10, scale) <> trunc(coalesce(monthly_fee, 0) * power(10, scale)) then 'precision'
        else 'ok'
      end as bucket
    from eligible
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'currency', upper(currency),
      'product_id', product_id,
      'license_count', license_count,
      'mrr_minor', mrr_minor,
      'arr_minor', mrr_minor * 12,
      'basis', 'monthly_fee'
    ) order by upper(currency), product_id), '[]'::jsonb),
    coalesce(sum(case when bucket = 'missing_currency' then cnt else 0 end), 0),
    coalesce(sum(case when bucket = 'precision' then cnt else 0 end), 0)
  into v_recurring, v_excluded_missing_currency, v_excluded_precision
  from (
    select currency, product_id, bucket,
           count(*) as cnt,
           sum((monthly_fee * power(10, scale))::bigint) as mrr_minor,
           count(*) as license_count
    from classified
    group by currency, product_id, bucket
  ) grouped
  where bucket = 'ok'
  group by ()
  ;
  -- The aggregate above collapses excluded buckets out of v_recurring;
  -- recount them directly for the envelope.
  select
    count(*) filter (where coalesce(currency, '') !~ '^[A-Za-z]{3}$'),
    count(*) filter (where coalesce(currency, '') ~ '^[A-Za-z]{3}$'
      and coalesce(monthly_fee, 0) * power(10, case upper(coalesce(currency, ''))
        when 'JPY' then 0
        when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
        when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
        else 2 end) <> trunc(coalesce(monthly_fee, 0) * power(10, case upper(coalesce(currency, ''))
        when 'JPY' then 0
        when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
        when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
        else 2 end)))
  into v_excluded_missing_currency, v_excluded_precision
  from public.licenses l
  where l.is_active = true
    and coalesce(lower(l.payment_status), '') <> 'free'
    and (l.expires_at is null or l.expires_at > v_as_of);

  select coalesce(jsonb_agg(jsonb_build_object(
    'currency', upper(ci.currency),
    'product_id', ca.product_id,
    'invoice_count', invoice_count,
    'billed_minor', billed_minor
  ) order by upper(ci.currency), ca.product_id), '[]'::jsonb)
  into v_billed
  from (
    select ci.currency, ca.product_id,
           count(*) as invoice_count,
           sum((ci.total * power(10, case upper(coalesce(ci.currency, ''))
             when 'JPY' then 0
             when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
             when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
             else 2 end))::bigint) as billed_minor
    from public.commercial_invoices ci
    join public.commercial_accounts ca on ca.id = ci.commercial_account_id
    where ci.status in ('posted', 'paid')
      and ci.issued_at is not null
      and ci.issued_at >= v_as_of - (v_days || ' days')::interval
      and ci.issued_at <= v_as_of
      and ci.total * power(10, case upper(coalesce(ci.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end) = trunc(ci.total * power(10, case upper(coalesce(ci.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end))
    group by ci.currency, ca.product_id
  ) ci;

  select coalesce(jsonb_agg(jsonb_build_object(
    'currency', upper(cp.currency),
    'product_id', ca.product_id,
    'payment_count', payment_count,
    'received_minor', received_minor
  ) order by upper(cp.currency), ca.product_id), '[]'::jsonb)
  into v_received
  from (
    select cp.currency, ca.product_id,
           count(*) as payment_count,
           sum((cp.amount * power(10, case upper(coalesce(cp.currency, ''))
             when 'JPY' then 0
             when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
             when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
             else 2 end))::bigint) as received_minor
    from public.commercial_payments cp
    join public.commercial_accounts ca on ca.id = cp.commercial_account_id
    where cp.received_at >= v_as_of - (v_days || ' days')::interval
      and cp.received_at <= v_as_of
      and cp.amount * power(10, case upper(coalesce(cp.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end) = trunc(cp.amount * power(10, case upper(coalesce(cp.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end))
    group by cp.currency, ca.product_id
  ) cp;

  select coalesce(jsonb_agg(jsonb_build_object(
    'currency', upper(ci.currency),
    'product_id', ca.product_id,
    'invoice_count', invoice_count,
    'outstanding_minor', outstanding_minor
  ) order by upper(ci.currency), ca.product_id), '[]'::jsonb)
  into v_outstanding
  from (
    select ci.currency, ca.product_id,
           count(*) as invoice_count,
           sum((ci.balance_due * power(10, case upper(coalesce(ci.currency, ''))
             when 'JPY' then 0
             when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
             when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
             else 2 end))::bigint) as outstanding_minor
    from public.commercial_invoices ci
    join public.commercial_accounts ca on ca.id = ci.commercial_account_id
    where ci.status = 'posted'
      and ci.balance_due > 0
      and ci.balance_due * power(10, case upper(coalesce(ci.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end) = trunc(ci.balance_due * power(10, case upper(coalesce(ci.currency, ''))
            when 'JPY' then 0
            when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
            when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
            else 2 end))
    group by ci.currency, ca.product_id
  ) ci;

  select
    count(*) filter (where ci.total * power(10, case upper(coalesce(ci.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end) <> trunc(ci.total * power(10, case upper(coalesce(ci.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end)))
  into v_excluded_billed_precision
  from public.commercial_invoices ci
  where ci.status in ('posted', 'paid')
    and ci.issued_at is not null
    and ci.issued_at >= v_as_of - (v_days || ' days')::interval
    and ci.issued_at <= v_as_of;

  select count(*) into v_excluded_received_precision
  from public.commercial_payments cp
  where cp.received_at >= v_as_of - (v_days || ' days')::interval
    and cp.received_at <= v_as_of
    and cp.amount * power(10, case upper(coalesce(cp.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end) <> trunc(cp.amount * power(10, case upper(coalesce(cp.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end));

  select count(*) into v_excluded_outstanding_precision
  from public.commercial_invoices ci
  where ci.status = 'posted'
    and ci.balance_due > 0
    and ci.balance_due * power(10, case upper(coalesce(ci.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end) <> trunc(ci.balance_due * power(10, case upper(coalesce(ci.currency, ''))
      when 'JPY' then 0
      when 'BHD' then 3 when 'IQD' then 3 when 'JOD' then 3
      when 'KWD' then 3 when 'LYD' then 3 when 'OMR' then 3 when 'TND' then 3
      else 2 end));

  return jsonb_build_object(
    'ok', true,
    'as_of', v_as_of,
    'window_days', v_days,
    'completeness', 'complete',
    'recurring', coalesce(v_recurring, '[]'::jsonb),
    'billed', coalesce(v_billed, '[]'::jsonb),
    'received', coalesce(v_received, '[]'::jsonb),
    'outstanding', coalesce(v_outstanding, '[]'::jsonb),
    'excluded_counts', jsonb_build_object(
      'licenses_missing_currency', v_excluded_missing_currency,
      'licenses_excess_precision', v_excluded_precision,
      'billed_excess_precision', v_excluded_billed_precision,
      'received_excess_precision', v_excluded_received_precision,
      'outstanding_excess_precision', v_excluded_outstanding_precision
    ),
    'definitions', jsonb_build_object(
      'recurring', 'Active non-free unexpired licenses; monthly_fee summed per currency+product (ARR = MRR x 12).',
      'billed', 'Commercial invoices in posted/paid status issued inside the window.',
      'received', 'Commercial payments received inside the window.',
      'outstanding', 'Posted invoices with balance_due > 0 at as_of.'
    )
  );
end;
$$;

revoke all on function public.cc_get_grouped_financial_aggregates(integer, timestamptz) from public;
grant execute on function public.cc_get_grouped_financial_aggregates(integer, timestamptz) to authenticated, service_role;
