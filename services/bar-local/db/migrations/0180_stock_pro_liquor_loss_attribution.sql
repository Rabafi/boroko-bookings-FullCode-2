-- Preserve movement-level provenance in the existing blind-count interval
-- report. The count ledger already reconciles physical counts against the
-- frozen lot balance; this adds sale/comp identity and refuses to label an
-- interval complete when one of its lot events has no committed sequence.

CREATE OR REPLACE FUNCTION bar_local.liquor_count_movement_breakdown(
  p_business_id uuid,p_outlet_id uuid,p_count_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,bar_local AS $$
DECLARE
  v_lot_id uuid;
  v_count_operation_id uuid;
  v_count_sequence bigint;
  v_prior_count_sequence bigint;
  v_origin_sequence bigint;
  v_start_sequence bigint;
  v_rows jsonb;
BEGIN
  SELECT c.lot_id,c.operation_id,count_op.commit_sequence,
         COALESCE(origin_op.commit_sequence,CASE WHEN l.source_kind='legacy_unallocated' THEN 0 END)
    INTO v_lot_id,v_count_operation_id,v_count_sequence,v_origin_sequence
    FROM bar_local.liquor_count_records c
    JOIN bar_local.operations count_op
      ON count_op.operation_id=c.operation_id AND count_op.business_id=c.business_id
     AND count_op.outlet_id=c.outlet_id AND count_op.status='committed'
     AND count_op.command='stock.liquor_count'
    JOIN bar_local.stock_lots l
      ON l.id=c.lot_id AND l.business_id=c.business_id AND l.outlet_id=c.outlet_id
    LEFT JOIN bar_local.stock_movements origin_movement
      ON origin_movement.id=l.origin_movement_id AND origin_movement.business_id=l.business_id
     AND origin_movement.outlet_id=l.outlet_id AND origin_movement.product_id=l.product_id
    LEFT JOIN bar_local.operations origin_op
      ON origin_op.operation_id=origin_movement.operation_id AND origin_op.business_id=l.business_id
     AND origin_op.outlet_id=l.outlet_id AND origin_op.status='committed'
   WHERE c.id=p_count_id AND c.business_id=p_business_id AND c.outlet_id=p_outlet_id;

  IF v_lot_id IS NULL OR v_count_sequence IS NULL OR v_origin_sequence IS NULL THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'The saved count or lot origin has no verifiable local operation sequence. Movement reconciliation is unavailable; refresh and have a manager review the lot history.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM bar_local.liquor_count_records prior_count
    LEFT JOIN bar_local.operations prior_op ON prior_op.operation_id=prior_count.operation_id
     AND prior_op.business_id=prior_count.business_id AND prior_op.outlet_id=prior_count.outlet_id
    WHERE prior_count.business_id=p_business_id AND prior_count.outlet_id=p_outlet_id
      AND prior_count.lot_id=v_lot_id AND prior_count.id<>p_count_id
      AND (prior_op.operation_id IS NULL OR prior_op.status<>'committed'
        OR prior_op.commit_sequence IS NULL OR prior_op.command<>'stock.liquor_count')
  ) THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'An earlier saved count is missing its committed operation sequence. Movement reconciliation is unavailable; refresh and have a manager review the lot history.');
  END IF;

  SELECT max(prior_op.commit_sequence) INTO v_prior_count_sequence
    FROM bar_local.liquor_count_records prior_count
    JOIN bar_local.operations prior_op ON prior_op.operation_id=prior_count.operation_id
     AND prior_op.business_id=p_business_id AND prior_op.outlet_id=prior_count.outlet_id
     AND prior_op.status='committed' AND prior_op.command='stock.liquor_count'
     AND prior_op.commit_sequence IS NOT NULL
   WHERE prior_count.business_id=p_business_id AND prior_count.outlet_id=p_outlet_id
     AND prior_count.lot_id=v_lot_id AND prior_count.id<>p_count_id
     AND prior_op.commit_sequence<v_count_sequence;

  v_start_sequence:=GREATEST(COALESCE(v_prior_count_sequence,v_origin_sequence),v_origin_sequence);
  IF v_start_sequence>=v_count_sequence THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'The saved lot/count sequence is out of order. Movement reconciliation is unavailable; refresh and review the lot history.');
  END IF;

  -- A lot event without an authenticated committed operation cannot be placed
  -- on either side of the count watermark, so never omit it and report zero.
  IF EXISTS (
    SELECT 1 FROM bar_local.stock_lot_events e
    JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
     AND m.business_id=e.business_id AND m.outlet_id=e.outlet_id AND m.product_id=e.product_id
    LEFT JOIN bar_local.operations movement_op ON movement_op.operation_id=m.operation_id
     AND movement_op.business_id=m.business_id AND movement_op.outlet_id=m.outlet_id
    WHERE e.business_id=p_business_id AND e.outlet_id=p_outlet_id
      AND (e.lot_id=v_lot_id OR (e.linked_lot_id=v_lot_id AND e.event_kind IN ('return_restore','return_quarantine')))
      AND (movement_op.operation_id IS NULL OR movement_op.status<>'committed'
        OR movement_op.commit_sequence IS NULL OR movement_op.command IS NULL)
  ) THEN
    PERFORM bar_local.raise_business('COUNT_SEQUENCE_UNAVAILABLE',
      'A lot movement has no authenticated committed operation sequence. Reconciliation is unavailable; refresh and have a manager review the movement history.');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'operation_id',x.operation_id::text,'commit_sequence',x.commit_sequence::text,
      'operation_command',x.operation_command,'movement_class',x.movement_class,
      'sale_id',x.sale_id,'receipt_number',x.receipt_number,'sale_lines',x.sale_lines,
      'comp',x.comp,
      'reason',x.reason,'reference',x.reference,'event_kind',x.event_kind,
      'linked_lot_id',x.linked_lot_id,'event_lot_id',x.event_lot_id,'event_lot_code',x.event_lot_code,
      'quantity',round(x.net_quantity,6)::text,
      'frozen_cost',CASE WHEN x.uncosted_rows>0 THEN NULL ELSE round(x.frozen_cost,2)::text END
    ) ORDER BY x.commit_sequence,x.operation_id,x.reason,x.reference,x.event_kind,x.event_lot_id),'[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT m.operation_id,movement_op.commit_sequence,movement_op.command AS operation_command,
        CASE
          WHEN comp.id IS NOT NULL THEN 'comp'
          WHEN e.event_kind IN ('return_restore','return_quarantine')
            OR movement_op.command IN ('sale.return','sale.correct_after_close','sale.void') THEN 'return'
          WHEN e.event_kind IN ('transfer_in','transfer_out') OR movement_op.command='stock.transfer' THEN 'transfer'
          WHEN movement_op.command='stock.liquor_count' THEN 'count_adjustment'
          WHEN e.event_kind='waste' OR m.reason IN ('stock.waste','stock.lot.waste') THEN 'waste'
          WHEN movement_op.command IN ('sale.commit','sale.comp') THEN 'sale'
          ELSE 'other'
        END AS movement_class,
        s.id AS sale_id,s.receipt_number::text AS receipt_number,
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'sale_line_id',sl.id,'product_id',sl.product_id,'name',sl.name_snapshot,
          'quantity',sl.quantity::text,'unit_price',sl.unit_price::text,
          'gross_discount',sl.gross_discount::text
        ) ORDER BY sl.line_number) FROM bar_local.sale_lines sl WHERE sl.sale_id=s.id),'[]'::jsonb) AS sale_lines,
        CASE WHEN comp.id IS NULL THEN NULL ELSE jsonb_build_object(
          'comp_id',comp.id,'sale_line_id',comp.sale_line_id,'product_id',comp.product_id,
          'reason',comp.reason,'menu_value_discount',comp.menu_value_discount::text,
          'approved_by_staff_id',comp.approved_by_staff_id,
          'approved_by_name',COALESCE(comp_approver.display_name,'Unknown manager'),
          'tax_removed',comp.tax_removed
        ) END AS comp,
        m.reason,m.reference,e.event_kind,e.linked_lot_id,e.lot_id AS event_lot_id,
        event_lot.lot_code AS event_lot_code,sum(e.delta_quantity) AS net_quantity,
        count(*) FILTER(WHERE m.unit_cost IS NULL)::integer AS uncosted_rows,
        sum(abs(e.delta_quantity)*m.unit_cost) AS frozen_cost
      FROM bar_local.stock_lot_events e
      JOIN bar_local.stock_movements m ON m.id=e.stock_movement_id
       AND m.business_id=p_business_id AND m.outlet_id=p_outlet_id AND m.product_id=e.product_id
      JOIN bar_local.operations movement_op ON movement_op.operation_id=m.operation_id
       AND movement_op.business_id=p_business_id AND movement_op.outlet_id=p_outlet_id
       AND movement_op.status='committed' AND movement_op.commit_sequence IS NOT NULL
      JOIN bar_local.stock_lots event_lot ON event_lot.id=e.lot_id
       AND event_lot.business_id=p_business_id AND event_lot.outlet_id=p_outlet_id
      LEFT JOIN bar_local.sales s ON s.operation_id=m.operation_id
       AND s.business_id=p_business_id AND s.outlet_id=p_outlet_id
      LEFT JOIN bar_local.sale_comps comp ON comp.operation_id=m.operation_id
       AND comp.business_id=p_business_id AND comp.outlet_id=p_outlet_id
      LEFT JOIN bar_local.staff comp_approver ON comp_approver.id=comp.approved_by_staff_id
       AND comp_approver.business_id=p_business_id
      WHERE e.business_id=p_business_id AND e.outlet_id=p_outlet_id
        AND (e.lot_id=v_lot_id OR (e.linked_lot_id=v_lot_id AND e.event_kind IN ('return_restore','return_quarantine')))
        AND movement_op.commit_sequence>v_start_sequence
        AND movement_op.commit_sequence<=v_count_sequence
        AND movement_op.operation_id<>v_count_operation_id
      GROUP BY m.operation_id,movement_op.commit_sequence,movement_op.command,s.id,s.receipt_number,
        comp.id,comp.sale_line_id,comp.product_id,comp.reason,comp.menu_value_discount,
        comp.approved_by_staff_id,comp_approver.display_name,comp.tax_removed,m.reason,m.reference,e.event_kind,
        e.linked_lot_id,e.lot_id,event_lot.lot_code
    ) x;
  RETURN v_rows;
END;
$$;
ALTER FUNCTION bar_local.liquor_count_movement_breakdown(uuid,uuid,uuid) OWNER TO bar_local_migrator;
REVOKE ALL ON FUNCTION bar_local.liquor_count_movement_breakdown(uuid,uuid,uuid) FROM PUBLIC,bar_local_runtime;
