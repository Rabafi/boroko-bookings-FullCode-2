// @ts-check
export const FINANCIAL_SYNC_TABLES = new Set([
  'create_booking',
  'create_campsite_booking',
  'create_multi_room_booking',
  'create_booking_invoice_group',
  'create_booking_record',
  'reschedule_booking',
  'reschedule_accommodation_booking',
  'update_booking',
  'update_campsite_booking',
  'update_booking_status',
  'update_booking_payment',
  'convert_quotation_to_booking',
  'add_booking_charge',
  'delete_booking_charge',
  'create_room_rate_override',
  'update_room_rate_override',
  'delete_room_rate_override',
  'approve_booking_refund',
  'record_customer_credit',
  'apply_customer_credit_to_booking',
  'refund_customer_credit',
  'reverse_customer_credit_entry',
  'add_pool_day_use',
  'update_pool_day_use',
  'delete_pool_day_use',
  'create_pos_order',
  'create_pos_order_v3',
  'upsert_pos_tab',
  'update_pos_tab_status',
  'create_pos_partial_return_with_pin',
  'create_pos_return_v3',
  'void_pos_order',
  'approve_pos_void_with_pin',
  'upsert_pos_cashup',
  'submit_pos_shift_cashup',
  'submit_pos_shift_cashup_with_attendance_pin',
  'review_pos_cashup_submission_offline',
  'finalize_pos_shift_cashup_v2',
  'open_pos_drawer_period',
  'record_pos_cash_movement',
  'record_pos_cash_count',
  'submit_pos_drawer_period_cashup',
  'review_pos_drawer_period_cashup',
  'transfer_pos_tab_waiter',
  'create_conference_booking',
  'update_conference_booking',
  'update_conference_booking_payment',
  'delete_conference_booking',
  'create_event_booking',
  'update_event_booking',
  'update_event_payment',
  'record_event_invoice_payment',
  'cancel_event_booking',
  'add_event_line_item',
  'void_event_line_item',
  'create_expense',
  'update_expense',
  'delete_expense',
  'create_inventory_item',
  'update_inventory_item',
  'delete_inventory_item',
  'add_inventory_purchase',
  'adjust_inventory_stock',
  'create_inventory_stocktake_session',
  'save_inventory_stocktake_counts',
  'post_inventory_stocktake_session',
  'post_bar_physical_count',
  'post_bar_simple_delivery',
  'create_supply_item',
  'update_supply_item',
  'delete_supply_item',
  'add_supply_purchase',
  'adjust_supply_stock',
  'save_room_supply_allocations',
  'load_supply_to_room',
  'use_room_supply_stock',
  'return_room_supply_to_store',
  'create_supply_stocktake_session',
  'create_room_supply_stocktake_session',
  'save_supply_stocktake_counts',
  'save_room_supply_stocktake_counts',
  'post_supply_stocktake_session',
  'post_room_supply_stocktake_session',
  'create_room_supply_stocktake_line',
  'update_maintenance_ticket',
  'resolve_maintenance_ticket',
  'add_pool_day_use',
  'update_pool_day_use',
  'delete_pool_day_use',
  // F&B progressive activation: offline-eligible creates that move money or
  // stock must surface in sync-risk reporting like any other financial item.
  'create_fnb_room_service_order',
  'create_fnb_meal_entitlement',
  'redeem_fnb_meal',
  'create_fnb_temperature_log',
  'capture_fnb_supplier_invoice'
])

/** @typedef {{_queue_id?: unknown, _depends_on?: unknown, _depends_on_all?: unknown}} PendingSyncRecord */

/**
 * @param {PendingSyncRecord[]} [pending=[]]
 * @param {Set<string>} [completedQueueIds]
 * @param {Set<string>} [failedQueueIds]
 * @param {((dependencyId: string) => boolean) | null} [isDependencyResolved]
 */
export function pickNextReadySyncItemIndex(
  pending = [],
  completedQueueIds = new Set(),
  failedQueueIds = new Set(),
  isDependencyResolved = null
) {
  const pendingIds = new Set(pending.map((item) => item?._queue_id).filter(Boolean))
  return pending.findIndex((item) => {
    const dependencyIds = [...new Set([
      item?._depends_on,
      ...(Array.isArray(item?._depends_on_all) ? item._depends_on_all : [])
    ].map((value) => String(value || '').trim()).filter(Boolean))]
    if (dependencyIds.length === 0) return true
    return dependencyIds.every((dependencyId) => {
      if (failedQueueIds.has(dependencyId)) return true
      if (completedQueueIds.has(dependencyId)) return true
      if (pendingIds.has(dependencyId)) return false
      // Parent absent from all tracking sets (pending, completed, failed).
      // Consumed in a prior sync run — treat dependency as resolved.
      return true
    })
  })
}

/** @param {{table?: unknown}} [item={}] */
export function isFinancialSyncItem(item = {}) {
  const table = String(item?.table || '').trim()
  return FINANCIAL_SYNC_TABLES.has(table)
}
