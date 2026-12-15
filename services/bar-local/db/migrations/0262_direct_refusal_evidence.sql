-- F25 residual (0262): stamp licence policy evidence on the direct-insert
-- refusal shells that sit OUTSIDE the claim path, following 0258 exactly.
--
-- Inventory of every operations-row creation / record_refusal site in
-- migrations 0001-0260 (grep: INSERT INTO bar_local.operations +
-- record_refusal; only the rows below create an operations row directly):
--
--   claim path (COVERED by 0258, unchanged here):
--     * 0011/0013 claim_operation body -- the innermost claim INSERT.
--       0258 renamed it to claim_operation_before_licence_policy_evidence
--       and its outermost wrapper stamps policy_version/posting_required
--       on every first (non-replayed) executing/refused claim.
--     * Every ordinary cmd_* handler: claims first, then records business
--       refusals via record_refusal on the claimed row. The claim stamp
--       and the refusal commit/roll back together (0258 header).
--     * 0241/0242 claim wrappers: record_refusal on the just-claimed row
--       and return operation_status='refused'; the 0258 wrapper stamps
--       refused first executions in the same transaction.
--     * 0256 _assert_expenses_feature_refusal (expense.create/void):
--       already restated by 0258 to carry evidence on its recreated row.
--
--   direct-insert shells (UNCOVERED before 0262: their sub-block rollback
--   removes the delegate's claimed+stamped row, then they INSERT a fresh
--   operations row + record_refusal; none carried policy_version/
--   posting_required, so the refused row was NULL/NULL):
--     * 0247 cmd_tab_add -- tab.add, PRICE_CHANGED price binding.
--       Financial: chargeable tab lines + stock depletion under a
--       previewed price. INCLUDED.
--     * 0248 cmd_purchase_order_create -- purchase_order.create,
--       RECOMMENDATION_STALE. Financial: purchase commitment pinned to
--       reviewed product/supplier versions and unit costs. INCLUDED.
--     * 0250 cmd_drawer_period_handover -- drawer.period.handover,
--       ATTENDANCE_LINK_REQUIRED. Cash handover/close; 0258 wind-down
--       allowlist (posting_required=false). INCLUDED so the wind-down
--       admission is evidenced like its claim-path counterpart.
--     * 0254 cmd_shift_open -- shift.open, VALIDATION_FAILED /
--       SHARED_DRAWER_ZERO_FLOAT. Opening-float cash pool. INCLUDED.
--     * 0255 cmd_drawer_period_submit -- drawer.period.submit,
--       DRAWER_CLOSE_*. Cash count close; wind-down (false). INCLUDED.
--     * 0255 cmd_drawer_period_review -- drawer.period.review,
--       DRAWER_CLOSE_*. Cash count approval; wind-down (false). INCLUDED.
--
--   Excluded as non-financial: none of the direct-insert shells. Every
--   shell above creates/closes/blocks a charge, cash, float or purchase
--   record, so each is financially meaningful. Purely administrative
--   record_refusal sites (catalogue, stations, staff, checklists, ...)
--   have no direct-insert shell: they refuse on the claim-path row and
--   are already stamped by 0258, so there is no uncovered shell to exclude.
--
-- Method (0258 helper approach, never overwrite): each shell's exception
-- handler now captures bar_local._licence_policy_evidence(command) -- the
-- entitlement_version snapshot plus the posting_required classification
-- exactly as 0258 defines it (financial posting list evaluated on that
-- snapshot, wind-down allowlist false, everything else NULL) -- inserts
-- it with the recreated operations row, and then fill-only UPDATEs
-- WHERE policy_version IS NULL (the 0258 claim-wrapper guard), so an
-- existing stamp is never overwritten. ON CONFLICT DO NOTHING is kept.
-- Replays never reach these handlers (delegates return replayed refusals
-- as jsonb), so refusal/replay idempotency is unchanged and replays keep
-- their originally captured evidence.
--
-- Implementation: surgical pg_get_functiondef patch (0259 pattern) --
-- bodies are preserved verbatim; only the evidence capture columns,
-- values and guarded fill are added, with a count=1 assertion per anchor
-- per function so any drift from the 0247-0255 bodies fails loudly.
--
-- Head order: 0258 licence evidence -> 0259 claim-refused guard ->
-- 0260 search precedence -> 0261 (reserved, other agent) ->
-- 0262 (this migration).

DO $migration$
DECLARE
  v_item record;
  v_anchor record;
  v_definition text;
  v_count integer;
BEGIN
  FOR v_item IN
    SELECT item.signature, item.label FROM (VALUES
      ('bar_local.cmd_tab_add(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_tab_add (tab.add, 0247)'),
      ('bar_local.cmd_purchase_order_create(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_purchase_order_create (purchase_order.create, 0248)'),
      ('bar_local.cmd_drawer_period_handover(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_drawer_period_handover (drawer.period.handover, 0250)'),
      ('bar_local.cmd_shift_open(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_shift_open (shift.open, 0254)'),
      ('bar_local.cmd_drawer_period_submit(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_drawer_period_submit (drawer.period.submit, 0255)'),
      ('bar_local.cmd_drawer_period_review(text, uuid, jsonb, text, text)'::regprocedure,
       'cmd_drawer_period_review (drawer.period.review, 0255)')
    ) AS item(signature, label)
  LOOP
    v_definition := pg_get_functiondef(v_item.signature);
    v_definition := replace(v_definition, chr(13), '');

    FOR v_anchor IN
      SELECT anchor.old_text, anchor.new_text, anchor.anchor_label FROM (VALUES
        ($a1$v_error jsonb;$a1$,
         $b1$v_error jsonb;
  v_evidence record;$b1$,
         'declare v_evidence'),
        ($a2$INSERT INTO bar_local.operations$a2$,
         $b2$SELECT * INTO v_evidence
      FROM bar_local._licence_policy_evidence(p_envelope->>'command');
    INSERT INTO bar_local.operations$b2$,
         'capture evidence before insert'),
        ($a3$payload, status)$a3$,
         $b3$payload, status, policy_version, posting_required)$b3$,
         'evidence columns'),
        ($a4$'executing')$a4$,
         $b4$'executing', v_evidence.policy_version, v_evidence.posting_required)$b4$,
         'evidence values'),
        ($a5$ON CONFLICT (operation_id) DO NOTHING;$a5$,
         $b5$ON CONFLICT (operation_id) DO NOTHING;
    UPDATE bar_local.operations
       SET policy_version = v_evidence.policy_version,
           posting_required = v_evidence.posting_required
     WHERE operation_id = (p_envelope->>'operation_id')::uuid
       AND policy_version IS NULL;$b5$,
         'guarded fill-only stamp')
      ) AS anchor(old_text, new_text, anchor_label)
    LOOP
      v_count := (length(v_definition)
                  - length(replace(v_definition, v_anchor.old_text, '')))
                 / nullif(length(v_anchor.old_text), 0);
      IF v_count <> 1 THEN
        RAISE EXCEPTION '0262 direct refusal evidence: % anchor changed (count %) for % (%s)',
          v_anchor.anchor_label, v_count, v_item.label, v_item.signature;
      END IF;
      v_definition := replace(v_definition, v_anchor.old_text, v_anchor.new_text);
    END LOOP;

    EXECUTE v_definition;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', v_item.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO bar_local_runtime', v_item.signature);
  END LOOP;
END;
$migration$;
