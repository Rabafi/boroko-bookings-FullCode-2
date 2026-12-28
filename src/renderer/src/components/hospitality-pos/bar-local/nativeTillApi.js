// @ts-check
import { localBarCatalogueSnapshotProof } from '../../../../../shared/barLocalCatalogueSnapshot.js'
import { loadBarListPage, loadCompleteBarList } from '../../../../../shared/barLocalPagination.js'
import { estimateBarCashSale, validateBarPromotionSnapshot } from '../../../../../shared/barLocalCashEstimate.js'
import { centsToMoney, centsValue, evaluateTenders, moneyToCents, validateTabSettlementQuote } from './tenderMath.js'
import { buildRepeatPreview } from './repeatRound.js'
import { createLocalHposFloorApi } from './hposFloorApi.js'
import { createLocalHposDisplaysApi } from './hposDisplaysApi.js'
import { createLocalHposOpenChecksApi } from './hposOpenChecksApi.js'
import { createHposLocalOps } from './hposLocalOps.js'

const BAR_LOCAL_RESUME_TAB_KEY = 'hpos:bar-local:resume-tab:v1'
const LOCAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** @param {any[]} cart @param {any[]} menu @param {any} [promotion] @param {boolean} [requireChoices] */
export function estimateNativeHposTill(cart, menu, promotion = null, requireChoices = false, combos = []) {
  /** @type {any[]} */
  const pricedLines = []
  for (const line of cart) {
    if (line.combo_id) {
      const combo = combos.find((row) => String(row.id) === String(line.combo_id))
      if (!combo || combo.active !== true || Number(combo.version) !== Number(line.combo_version)) {
        throw new Error('This combo changed or is no longer available. Refresh the menu and review the basket.')
      }
      const selections = Array.isArray(line.combo_selections) ? line.combo_selections : []
      const slots = Array.isArray(combo.slots) ? combo.slots : []
      const componentRows = []
      const selectedBySlot = new Map()
      let adjustmentCents = 0n
      for (const selection of selections) {
        const slot = slots.find((row) => String(row.id) === String(selection.slot_id))
        const option = slot?.items?.find((row) => String(row.menu_item_id) === String(selection.menu_item_id))
        const product = menu.find((row) => String(row.id || row.product_id) === String(selection.menu_item_id))
        if (!slot || !option || !product || product.active === false || product.is_available === false || product.available === false || product.tax_rate == null) {
          throw new Error('A selected combo choice is no longer available. Refresh the combo before selling.')
        }
        const slotRows = selectedBySlot.get(String(slot.id)) || []
        slotRows.push(selection)
        selectedBySlot.set(String(slot.id), slotRows)
        const modifiers = (selection.modifiers || []).map((modifier) => String(modifier.id || modifier.option_id || modifier.modifier_option_id))
        const base = estimateBarCashSale([{
          quantity: 1,
          modifiers,
          product: { product_id: product.product_id || product.id, category: product.category, price: String(product.price),
            tax_rate: String(product.tax_rate), modifier_groups: (product.modifier_groups || []).map((group) => ({ ...group,
              min_selections: group.min_selections, required: group.required })) }
        }])
        const baseCents = moneyToCents(product.price)
        const deltaText = String(option.price_delta ?? '0')
        const isNegativeDelta = deltaText.startsWith('-')
        const optionDeltaCentsRaw = moneyToCents(isNegativeDelta ? deltaText.slice(1) : deltaText)
        const optionDeltaCents = optionDeltaCentsRaw === null ? null : isNegativeDelta ? -BigInt(optionDeltaCentsRaw) : BigInt(optionDeltaCentsRaw)
        if (baseCents === null || optionDeltaCents === null) throw new Error('A combo price could not be verified. Refresh the menu before selling.')
        const standaloneCents = base.subtotalCents
        const weight = standaloneCents + optionDeltaCents
        adjustmentCents += optionDeltaCents + standaloneCents - BigInt(baseCents)
        componentRows.push({ slot, option, product, modifiers, standaloneCents, weight: weight > 0n ? weight : 0n })
      }
      for (const slot of slots) {
        const count = (selectedBySlot.get(String(slot.id)) || []).length
        const minimum = Number(slot.min_selections || 0)
        const maximum = Number(slot.max_selections || 0)
        if (count < minimum || count > maximum || (slot.required && count === 0)) {
          throw new Error(`Choose the required number of options for ${slot.slot_name || 'this combo slot'}.`)
        }
      }
      if (!componentRows.length) throw new Error('Select at least one item in this combo before adding it.')
      const taxRates = new Set(componentRows.map((row) => String(row.product.tax_rate)))
      if (taxRates.size !== 1) throw new Error('This combo has mixed tax rates and cannot be sold under the current tax policy.')
      const baseComboCents = moneyToCents(combo.base_price)
      if (baseComboCents === null) throw new Error('The combo price could not be verified. Refresh the menu.')
      const totalCents = BigInt(baseComboCents) + adjustmentCents
      if (totalCents < 0n) throw new Error('The selected combo choices produce an invalid price. Review the combo setup.')
      const totalWeight = componentRows.reduce((sum, row) => sum + row.weight, 0n) || BigInt(componentRows.length)
      let assigned = 0n
      const shares = componentRows.map((row, index) => {
        const weight = componentRows.some((candidate) => candidate.weight > 0n) ? row.weight : 1n
        const numerator = totalCents * weight
        const base = numerator / totalWeight
        assigned += base
        return { ...row, index, cents: base, remainder: numerator % totalWeight }
      })
      let remainder = totalCents - assigned
      shares.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1)
      for (let index = 0; remainder > 0n; index += 1, remainder -= 1n) shares[index % shares.length].cents += 1n
      for (const row of shares) {
        pricedLines.push({
          quantity: Number(line.quantity), modifiers: [],
          product: { product_id: row.product.product_id || row.product.id,
            category: combo.category || row.product.category, price: `${row.cents / 100n}.${(row.cents % 100n).toString().padStart(2, '0')}`,
            tax_rate: String(row.product.tax_rate), modifier_groups: [] }
        })
      }
      continue
    }
    const product = menu.find((row) => row.id === line.menu_item_id || row.product_id === line.menu_item_id)
    if (!product || product.tax_rate == null) throw new Error('The current product price and tax could not be verified. Refresh the Till.')
    pricedLines.push({ quantity: Number(line.quantity), modifiers: (line.modifiers || []).map((option) => String(option.id || option.modifier_option_id)),
      product: { product_id: product.product_id || product.id, category: product.category, price: String(line.base_unit_price ?? line.unit_price),
        tax_rate: String(product.tax_rate), modifier_groups: (product.modifier_groups || []).map((group) => ({ ...group,
          min_selections: requireChoices ? group.min_selections : 0, required: requireChoices && group.required })) }})
  }
  return estimateBarCashSale(pricedLines, promotion?._barLocalPromotion || promotion)
}

/** Render only values from the committed service receipt; input basket totals
 * are deliberately absent from this projection. @param {any} receipt */
export function nativeHposReceipt(receipt) {
  receipt = receipt?.receipt || receipt
  if (!receipt?.sale_id || !receipt.receipt_number || !Array.isArray(receipt.lines) || !Array.isArray(receipt.tenders)
    || receipt.total == null || receipt.tax == null) throw new Error('The saved operation has no complete sale receipt. Resolve it in Sales before starting another sale.')
  if (receipt.tax_mode === 'inclusive' && (moneyToCents(receipt.gross_subtotal) === null
    || moneyToCents(receipt.gross_discount) === null
    || receipt.lines.some((line) => line?.tax_included !== true || !Number.isSafeInteger(line?.tax_config_version)
      || line.tax_config_version < 1 || moneyToCents(line?.gross_subtotal) === null
      || moneyToCents(line?.gross_discount) === null || moneyToCents(line?.line_total) === null))) {
    throw new Error('The saved receipt is missing its included-tax snapshots. Resolve the receipt in Sales; do not re-ring the sale.')
  }
  return { success: true, id: receipt.sale_id, receipt_number: receipt.receipt_number,
    receipt_series: typeof receipt.receipt_series === 'string' ? receipt.receipt_series : undefined, created_at: receipt.created_at,
    server_received_at: receipt.created_at, total: receipt.total, tax_mode: receipt.tax_mode,
    gross_total: receipt.gross_subtotal, gross_subtotal: receipt.gross_subtotal, gross_discount: receipt.gross_discount,
    tax_total: receipt.tax, discount_total: receipt.tax_mode === 'inclusive' ? receipt.gross_discount : receipt.discount, tip_total: receipt.tip,
    walk_in_name: 'Counter', _authority_mode: 'bar_local',
    items: receipt.lines.map((line) => ({ ...line, id: line.sale_line_id, item_name: line.name,
      subtotal: line.line_subtotal, net_subtotal: line.line_subtotal, gross_subtotal: line.gross_subtotal })),
    payment_breakdown: receipt.tenders.map((row) => ({ ...row, method: row.method === 'customer_credit' ? 'account' : row.method })),
    change_due: receipt.change ?? centsToMoney(receipt.tenders.reduce((sum, row) => {
      const change = moneyToCents(row.change ?? '0')
      if (change === null || !Number.isSafeInteger(sum + change)) throw new Error('The saved receipt has an invalid change amount. Resolve it in Sales.')
      return sum + change
    }, 0)) }
}

/** Narrow compatibility for counter sales in the original Till. Open-tab
 * management remains on the local Open tabs route. @param {any} bridge @param {any} user @returns {any} */
export function createLocalHposTillApi(bridge, user) {
  let menu = []
  let menuScope = null
  let combos = []
  let promotions = []
  const floorApi = createLocalHposFloorApi(bridge)
  const displaysApi = createLocalHposDisplaysApi(bridge)
  const getReceiptDevicePreferences = async () => {
    const snapshot = await bridge.getCatalogueSnapshot()
    const scope = snapshot?.scope
    if (snapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id
      || !scope?.actor_staff_id || !scope?.device_id || (user?.id && scope.actor_staff_id !== user.id)) {
      throw new Error('The local Bar device scope could not be confirmed. Refresh the Till before printing.')
    }
    const result = await bridge.query('device.receipt_profile', { outlet_id: scope.outlet_id })
    if (result?.complete !== true || result?.pagination?.has_more !== false
      || result.scope?.business_id !== scope.business_id || result.scope?.outlet_id !== scope.outlet_id
      || result.scope?.actor_staff_id !== scope.actor_staff_id || result.scope?.device_id !== scope.device_id
      || typeof result.scope?.role !== 'string' || !Number.isSafeInteger(result.snapshot_watermark)
      || !Array.isArray(result.unavailable) || result.unavailable.length > 0
      || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)
      || !result.data.preferences || typeof result.data.preferences !== 'object' || Array.isArray(result.data.preferences)
      || !Number.isSafeInteger(result.data.version) || result.data.version < 0) {
      throw new Error('This POS computer’s receipt settings could not be verified for the current Bar outlet. Open Manage > System Health > Devices and refresh.')
    }
    return {
      receipt_printer_name: '', receipt_paper_width: '80mm', receipt_print_mode: 'windows',
      auto_print_receipts: false, receipt_cut_enabled: true, escpos_enabled: false,
      escpos_connection_type: 'network', escpos_network_host: '', escpos_network_port: 9100,
      escpos_printer_path: '', escpos_codepage: 'cp437', escpos_timeout_ms: 8000,
      barcode_scanner_enabled: true, barcode_scanner_min_length: 4, barcode_scanner_max_length: 128,
      barcode_scanner_inter_key_ms: 120, barcode_scanner_idle_complete_ms: 180,
      barcode_scanner_accept_enter: true, barcode_scanner_accept_tab: true,
      barcode_scanner_prefix: '', barcode_scanner_suffix: '', barcode_scanner_sound_enabled: true,
      ...result.data.preferences
    }
  }
  const getScopedOpenChecksApi = async () => {
    const snapshot = await bridge.getCatalogueSnapshot()
    if (snapshot?.complete !== true || !snapshot.scope?.business_id || !snapshot.scope?.outlet_id
      || !snapshot.scope?.actor_staff_id || (user?.id && snapshot.scope.actor_staff_id !== user.id)) {
      throw new Error('The authenticated local Bar outlet could not be verified. Refresh before opening or settling tabs.')
    }
    return createLocalHposOpenChecksApi(bridge, {
      businessId: snapshot.scope.business_id,
      outletId: snapshot.scope.outlet_id,
      actorStaffId: snapshot.scope.actor_staff_id
    })
  }
  // Only a committed sale receipt may supply authoritative display totals.
  let lastCommittedSale = null
  const checked = (result) => {
    if (result?.complete !== true || result.unavailable?.length) throw new Error('The local Bar read is incomplete. Refresh before trading.')
    return result.data
  }
  const loadMenu = async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // `menu.availability` + `menu` must come from one currently verified
      // snapshot. Never reuse a cached catalogue proof for a fresh native read.
      const snapshot = await bridge.getCatalogueSnapshot({ force: true })
      const native = await bridge.readHposMenu('menu')
      if (snapshot?.complete !== true || !Array.isArray(snapshot.products) || native?.complete !== true || !Array.isArray(native.rows)) {
        throw new Error('The local Till catalogue is incomplete. Refresh before trading.')
      }
      const proof = localBarCatalogueSnapshotProof(snapshot)
      if (native.snapshot !== proof) continue
      menuScope = snapshot.scope
      const byId = new Map(snapshot.products.map((row) => [row.product_id, row]))
      menu = native.rows.filter((row) => row.archived_at == null).map((row) => {
        const product = byId.get(row.id)
        if (!product) throw new Error('The local Till product snapshots do not match. Refresh before trading.')
        return { ...row, product_id: row.id, modifier_groups: product.modifier_groups || [], product_version: product.version }
      })
      return menu
    }
    throw new Error('The local menu changed while loading. Refresh the Till before trading.')
  }
  const loadCombos = async () => {
    if (!menuScope) await loadMenu()
    const first = await bridge.query('menu.combos', { limit: 200 })
    if (first?.complete !== true || !Array.isArray(first.data) || !first.scope
      || first.scope.business_id !== menuScope?.business_id || first.scope.outlet_id !== menuScope?.outlet_id
      || first.scope.actor_staff_id !== menuScope?.actor_staff_id || !Number.isSafeInteger(first.snapshot_watermark)
      || first.unavailable?.length) throw new Error('The local combo catalogue is incomplete or belongs to another Bar session.')
    combos = await loadCompleteBarList((name, filters) => bridge.query(name, filters), 'menu.combos')
    return combos
  }
  const loadPromotions = async () => {
    const result = await bridge.query('menu.promotions', {})
    const verified = validateBarPromotionSnapshot(result, result.scope?.business_id, result.scope?.outlet_id)
    promotions = verified.promotions.map((row) => ({ ...row, id: row.promotion_id, active: true,
      discount_value: row.discount_type === 'percent' ? row.percent : row.amount,
      minimum_spend: row.minimum_subtotal, applies_to_category: row.scope === 'category' ? row.category : 'All', _barLocalPromotion: row }))
    return promotions
  }
  const localSaleRefusalMessage = (code, message) => {
    if (code === 'TAX_MODE_UNSUPPORTED') {
      return 'Local Bar sales currently support tax-exclusive product prices only. In Manage > Settings, turn off “Product prices include tax” and verify product prices and tax settings before continuing. Refresh the sale quote before taking payment.'
    }
    return message || 'The local Bar service refused this sale.'
  }
  const outcome = (result) => {
    if (result?.outcome === 'committed_local') return nativeHposReceipt(result.result || result.receipt)
    if (result?.outcome === 'unknown') throw new Error('The sale outcome is unknown. Retry the original saved operation before taking another payment.')
    const code = result?.error?.code || 'LOCAL_COMMAND_REFUSED'
    return { success: false, code, error: localSaleRefusalMessage(code, result?.error?.message) }
  }
  const getCurrentShift = async () => {
    const shift = checked(await bridge.query('shift.current', {}))
    return shift?.status === 'open' ? { ...shift, id: shift.shift_id } : null
  }
  const getDrawerPeriodState = async (outletId) => {
    const snapshot = await bridge.getCatalogueSnapshot()
    const scope = snapshot?.scope
    if (snapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id
      || scope.outlet_id !== String(outletId || '') || !scope?.actor_staff_id
      || (user?.id && scope.actor_staff_id !== user.id)) {
      throw new Error('The authenticated Bar outlet could not be verified for the cash drawer. Refresh the Till before continuing.')
    }
    const result = await bridge.query('drawer.period', { outlet_id: scope.outlet_id })
    if (result?.complete !== true || result?.pagination?.has_more !== false
      || !Number.isSafeInteger(result?.snapshot_watermark) || result.snapshot_watermark < 0
      || !Array.isArray(result?.unavailable) || result.unavailable.length > 0
      || result.scope?.business_id !== scope.business_id || result.scope?.outlet_id !== scope.outlet_id
      || result.scope?.actor_staff_id !== scope.actor_staff_id || result.scope?.device_id !== scope.device_id
      || typeof result.scope?.role !== 'string'
      || (typeof scope.role === 'string' && result.scope.role !== scope.role)
      || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)
      || (result.data.period !== null && (!result.data.period || typeof result.data.period !== 'object'
        || typeof result.data.period.status !== 'string'))) {
      throw new Error('The local cash drawer status could not be verified for this outlet. Open Staff shift close and refresh it before taking payment.')
    }
    return { success: true, period: result.data.period || null }
  }
  const serializeSaleItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) throw new Error('Add at least one item before requesting a local sale quote.')
    return items.map((line) => line.combo_id ? ({
      combo_id: String(line.combo_id), combo_version: Number(line.combo_version), quantity: String(line.quantity),
      selections: (line.combo_selections || []).map((selection) => ({ slot_id: String(selection.slot_id),
        menu_item_id: String(selection.menu_item_id), modifiers: (selection.modifiers || []).map((option) => String(option.id || option.option_id || option.modifier_option_id)) }))
    }) : ({ product_id: line.menu_item_id,
      quantity: String(line.quantity), modifiers: (line.modifiers || []).map((option) => String(option.id || option.modifier_option_id)), notes: line.item_notes || null }))
  }
  const quoteSale = async ({ items, promotionId = null, tipAmount = '0', discountPercent = '', discountReason = '' } = {}) => {
    const scopeSnapshot = await bridge.getCatalogueSnapshot()
    const scope = scopeSnapshot?.scope
    if (scopeSnapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id || !scope?.actor_staff_id
      || typeof scope.device_id !== 'string' || !scope.device_id
      || (user?.id && scope.actor_staff_id !== user.id)) {
      throw new Error('The authenticated local Bar scope could not be verified. Refresh the Till before quoting this sale.')
    }
    if (menuScope && (menuScope.business_id !== scope.business_id || menuScope.outlet_id !== scope.outlet_id
      || menuScope.actor_staff_id !== scope.actor_staff_id || menuScope.device_id !== scope.device_id)) {
      throw new Error('The local Bar outlet changed after the menu loaded. Refresh the Till before quoting this sale.')
    }
    const shift = await getCurrentShift()
    if (!shift || !LOCAL_UUID.test(String(shift.shift_id || ''))
      || (shift.outlet_id && shift.outlet_id !== scope.outlet_id)) {
      throw new Error('An open local Till shift for this outlet could not be verified. Open or refresh the shift before quoting a sale.')
    }
    const tipCents = moneyToCents(tipAmount ?? '0')
    if (tipCents === null || tipCents < 0) throw new Error('Enter a tip amount in whole cents before requesting a local sale quote.')
    if (promotionId && !LOCAL_UUID.test(String(promotionId))) throw new Error('The selected local promotion identity is invalid. Refresh promotions before quoting this sale.')
    const discountText = String(discountPercent ?? '').trim()
    const parsedDiscountPercent = discountText === '' ? 0 : Number(discountText)
    const cleanDiscountReason = String(discountReason ?? '').trim()
    if (!Number.isFinite(parsedDiscountPercent) || parsedDiscountPercent < 0 || parsedDiscountPercent > 100
      || (discountText && !/^(?:100(?:\.0{1,4})?|(?:0|[1-9]\d?)(?:\.\d{1,4})?)$/.test(discountText))) {
      throw new Error('Enter a discount percentage from 0 to 100, using up to four decimal places.')
    }
    if (parsedDiscountPercent > 0 && !cleanDiscountReason) throw new Error('Enter a reason before requesting a manual discount quote.')
    if (cleanDiscountReason.length > 300) throw new Error('The discount reason must be 300 characters or fewer.')
    if (promotionId && parsedDiscountPercent > 0) throw new Error('Choose either an offer or a manual discount for this sale, not both.')
    let result
    try {
      result = await bridge.query('sales.quote', {
        shift_id: shift.shift_id,
        items: serializeSaleItems(items),
        ...(promotionId ? { promotion_id: String(promotionId) } : {}),
        ...(parsedDiscountPercent > 0 ? { discount_percent: discountText, discount_reason: cleanDiscountReason } : {}),
        tip_amount: centsToMoney(tipCents)
      })
    } catch (error) {
      if (error?.code === 'TAX_MODE_UNSUPPORTED') {
        throw Object.assign(new Error(localSaleRefusalMessage(error.code, error.message)), { code: error.code })
      }
      throw error
    }
    const data = result?.data
    const cents = {
      subtotalCents: data?.subtotal_cents,
      grossSubtotalCents: data?.gross_subtotal_cents,
      grossDiscountCents: data?.gross_discount_cents,
      netDiscountCents: data?.net_discount_cents,
      discountCents: data?.discount_cents,
      promotionDiscountCents: data?.promotion_discount_cents,
      taxCents: data?.tax_cents,
      tipCents: data?.tip_cents,
      totalCents: data?.total_cents
    }
    const manualDiscountCents = data?.discount_amount_cents != null
      ? data.discount_amount_cents
      : data?.discount_amount != null ? moneyToCents(data.discount_amount) : (parsedDiscountPercent === 0 ? 0 : null)
    const returnedDiscountPercent = data?.discount_percent == null ? null : Number(data.discount_percent)
    const discountApprovalThresholdPercent = data?.discount_approval_threshold_percent == null
      ? null : Number(data.discount_approval_threshold_percent)
    const discountApprovalRequired = data?.discount_approval_required
    const configuredDefaultTaxRate = typeof data?.default_tax_rate === 'string'
      && /^(0|1)(?:\.\d{1,4})?$/.test(data.default_tax_rate)
      ? Number(data.default_tax_rate)
      : Number.NaN
    const quoteVersion = data?.quote_version
    const taxMode = data?.tax_mode
    const taxConfigVersion = data?.tax_config_version
    const validExclusive = quoteVersion === 1 && taxMode === 'exclusive' && data?.tax_inclusive === false
      && cents.grossDiscountCents === cents.discountCents && cents.netDiscountCents === cents.grossDiscountCents
      && cents.grossSubtotalCents - cents.discountCents === cents.subtotalCents
    const validInclusive = quoteVersion === 2 && taxMode === 'inclusive' && data?.tax_inclusive === true
      && Number.isSafeInteger(taxConfigVersion) && taxConfigVersion > 0
      && cents.grossDiscountCents === cents.discountCents
      && cents.grossSubtotalCents - cents.grossDiscountCents === cents.subtotalCents + cents.taxCents
    if (result?.complete !== true || result.pagination?.has_more !== false
      || !Array.isArray(result.unavailable) || result.unavailable.length
      || !Number.isSafeInteger(result.snapshot_watermark) || result.snapshot_watermark < 0
      || result.scope?.business_id !== scope.business_id || result.scope?.outlet_id !== scope.outlet_id
      || result.scope?.actor_staff_id !== scope.actor_staff_id
      || result.scope?.device_id !== scope.device_id || typeof result.scope?.role !== 'string'
      || (typeof scope.role === 'string' && result.scope.role !== scope.role)
      || (!validExclusive && !validInclusive)
      || !Number.isFinite(configuredDefaultTaxRate) || configuredDefaultTaxRate < 0 || configuredDefaultTaxRate > 1
      || !/^[0-9a-f]{64}$/.test(String(data?.quote_hash || ''))
      || Object.values(cents).some((value) => !Number.isSafeInteger(value) || value < 0)
      || cents.tipCents !== tipCents
      || cents.subtotalCents + cents.taxCents + cents.tipCents !== cents.totalCents
      || !Number.isSafeInteger(manualDiscountCents) || manualDiscountCents < 0
       || (cents.grossDiscountCents > 0 && (typeof discountApprovalRequired !== 'boolean'
         || !Number.isFinite(discountApprovalThresholdPercent) || discountApprovalThresholdPercent < 0 || discountApprovalThresholdPercent > 100
         || discountApprovalRequired !== (cents.grossSubtotalCents > 0
           && (cents.grossDiscountCents / cents.grossSubtotalCents * 100) > discountApprovalThresholdPercent)))
      || (parsedDiscountPercent > 0 && (returnedDiscountPercent !== parsedDiscountPercent
        || manualDiscountCents <= 0 || manualDiscountCents > cents.grossSubtotalCents
        || manualDiscountCents !== cents.grossDiscountCents
        || data?.discount_reason !== cleanDiscountReason
         || typeof discountApprovalRequired !== 'boolean'))
      || (parsedDiscountPercent === 0 && manualDiscountCents !== 0)
      || !Array.isArray(data?.lines)) {
      throw new Error('The local sale quote, tax mode or configured default rate could not be verified for this outlet. Keep tax-inclusive pricing off and refresh the Till before taking payment.')
    }
    return { ...result, data: { ...data, ...cents, quoteVersion, taxMode, taxInclusive: data.tax_inclusive,
      taxConfigVersion, manualDiscountCents, discountPercent: returnedDiscountPercent,
      discountApprovalRequired, discountApprovalThresholdPercent, discountReason: cleanDiscountReason,
      shift_id: shift.shift_id } }
  }
  // W02 residual (batch 15 step 2): read-only resumed-tab settlement quote
  // preview for the Till payment surface. Mirrors the settlement pre-checks
  // in createOrder (scoped tab detail, exact open-line set, scope-bound
  // tabs.settlement_quote envelope, pure quote validator) but issues no
  // command: settlement itself still re-verifies server-side unchanged.
  const quoteTabSettlement = async ({ tabId, expectedVersion, tipAmount = '0' } = {}) => {
    if (!LOCAL_UUID.test(String(tabId || ''))
      || !Number.isSafeInteger(Number(expectedVersion)) || Number(expectedVersion) < 1) {
      throw new Error('The saved tab identity or version is unavailable. Refresh Open tabs before taking payment.')
    }
    const tipCents = moneyToCents(tipAmount ?? '0')
    if (tipCents === null || tipCents < 0) throw new Error('Enter a tip amount in whole cents before quoting this tab.')
    const scopeSnapshot = await bridge.getCatalogueSnapshot()
    const scope = scopeSnapshot?.scope
    if (scopeSnapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id || !scope?.actor_staff_id
      || typeof scope.device_id !== 'string' || !scope.device_id
      || (user?.id && scope.actor_staff_id !== user.id)) {
      throw new Error('The authenticated local Bar scope could not be verified. Refresh the Till before quoting this tab.')
    }
    const detail = await (await getScopedOpenChecksApi()).getTabDetails(String(tabId))
    if (detail.tab.status !== 'open' || Number(detail.tab.version) !== Number(expectedVersion)) {
      throw new Error('This tab changed on another till. Refresh Open tabs and review its current lines before taking payment.')
    }
    const tabLines = detail.tab.lines.filter((line) => line?.status === 'open')
    if (!tabLines.length) throw new Error('This tab has no open lines to settle. Refresh Open tabs.')
    const quoteResult = await bridge.query('tabs.settlement_quote', {
      tab_id: String(tabId), expected_version: Number(expectedVersion),
      tip_amount: centsToMoney(tipCents)
    })
    const validatedQuote = validateTabSettlementQuote(quoteResult?.data, {
      tabId: String(tabId),
      expectedVersion: Number(expectedVersion),
      tipCents,
      tabLineIds: tabLines.map((line) => String(line?.tab_line_id || line?.id || ''))
    })
    if (quoteResult?.complete !== true || quoteResult.pagination?.has_more !== false
      || !Array.isArray(quoteResult.unavailable) || quoteResult.unavailable.length !== 0
      || !Number.isSafeInteger(quoteResult.snapshot_watermark) || quoteResult.snapshot_watermark < 0
      || quoteResult.scope?.business_id !== scope.business_id || quoteResult.scope?.outlet_id !== scope.outlet_id
      || quoteResult.scope?.actor_staff_id !== scope.actor_staff_id || quoteResult.scope?.device_id !== scope.device_id
      || typeof quoteResult.scope?.role !== 'string'
      || (typeof scope.role === 'string' && quoteResult.scope.role !== scope.role)
      || !validatedQuote.ok) {
      throw new Error('The local authority could not verify this tab settlement quote and saved tax allocation. Refresh Open tabs before taking payment.')
    }
    return { ...quoteResult, data: { ...quoteResult.data, totalCents: validatedQuote.totalCents, quoteHash: validatedQuote.quoteHash } }
  }
  const compWorkflowKey = (scope) => `hpos:bar-local:sale-comp:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}`
  const getCompScope = async () => {
    const snapshot = await bridge.getCatalogueSnapshot()
    const scope = snapshot?.scope
    if (snapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id || !scope?.actor_staff_id
      || !scope?.device_id || (user?.id && scope.actor_staff_id !== user.id)) {
      throw new Error('The authenticated local Bar, outlet and operator could not be verified. No comp was requested.')
    }
    const readiness = await bridge.refreshReadiness()
    if (readiness?.ready !== true || typeof readiness.authority_id !== 'string' || !readiness.authority_id.trim()
      || !Number.isSafeInteger(readiness.authority_epoch) || readiness.authority_epoch < 0
      || readiness.business_id !== scope.business_id || readiness.outlet_id !== scope.outlet_id) {
      throw new Error('The local Bar authority identity could not be verified. Preserve any saved comp and refresh local service readiness before retrying.')
    }
    const authorityScope = { ...scope, authority_id: readiness.authority_id, authority_epoch: readiness.authority_epoch }
    return { scope: authorityScope, key: compWorkflowKey(authorityScope) }
  }
  const readCompWorkflow = (key, scope) => {
    let raw
    try { raw = globalThis.localStorage?.getItem(key) }
    catch { throw new Error('The saved comp recovery record could not be read. Keep the basket and ask a manager to reconcile it before continuing.') }
    if (!raw) return null
    let value
    try { value = JSON.parse(raw) }
    catch { throw new Error('The saved comp recovery record is damaged. Preserve it and ask a manager to reconcile the operation.') }
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema !== 1
      || value.business_id !== scope.business_id || value.outlet_id !== scope.outlet_id
      || value.actor_staff_id !== scope.actor_staff_id || value.device_id !== scope.device_id
      || value.authority_id !== scope.authority_id || value.authority_epoch !== scope.authority_epoch
      || !LOCAL_UUID.test(String(value.operation_id || '')) || !['awaiting_approval', 'approved', 'committing', 'unknown'].includes(value.stage)
      || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)
      || !Array.isArray(value.payload.items) || value.payload.items.length !== 1
      || typeof value.reason !== 'string' || !value.reason.trim()
      || !value.line || typeof value.line !== 'object' || Array.isArray(value.line)) {
      throw new Error('The saved comp recovery record does not match this Bar, outlet or operator. Preserve it and resolve the original operation first.')
    }
    if (value.payload.shift_id !== value.shift_id || value.payload.reason !== value.reason
      || value.payload.quote_hash !== value.quote_hash || value.payload.items[0]?.product_id !== value.product_id
      || String(value.payload.items[0]?.quantity) !== String(value.quantity)
      || (value.approval_id && value.payload.approval_id !== value.approval_id)) {
      throw new Error('The saved comp payload changed or is incomplete. Preserve the record and have a manager reconcile it before retrying.')
    }
    return value
  }
  const writeCompWorkflow = (key, workflow) => {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(workflow)) }
    catch { throw new Error('The exact comp could not be saved on this computer, so it was not dispatched. Free local storage and try again.') }
  }
  const clearCompWorkflow = (key) => {
    try { globalThis.localStorage?.removeItem(key) }
    catch { throw new Error('The comp result is confirmed, but its local recovery marker could not be cleared. Refresh the Till before starting another sale.') }
  }
  const verifyCompReceipt = (raw, expected = null) => {
    const response = raw?.result || raw?.receipt || raw
    const receipt = response?.receipt || response
    const comp = response?.comp || receipt?.comp
    const normalized = nativeHposReceipt(receipt)
    const line = Array.isArray(receipt?.lines) && receipt.lines.length === 1 ? receipt.lines[0] : null
    const lineTotal = moneyToCents(line?.line_total)
    const lineTax = moneyToCents(line?.line_tax)
    const lineGross = moneyToCents(line?.gross_subtotal)
    const tip = moneyToCents(receipt?.tip ?? '0')
    const total = moneyToCents(receipt?.total)
    const tax = moneyToCents(receipt?.tax)
    const discount = moneyToCents(comp?.menu_value_discount)
    const lineId = line?.sale_line_id
    const isQuantity = (value) => typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d{1,8})?$/.test(value)
    const stockEvidenceValid = Array.isArray(comp?.stock_movements) && comp.stock_movements.every((movement) =>
      movement && LOCAL_UUID.test(String(movement.stock_movement_id || ''))
      && movement.product_id === comp.product_id
      && isQuantity(String(movement.delta_quantity ?? ''))
      && typeof movement.reason === 'string'
      && (movement.unit_cost === null || (typeof movement.unit_cost === 'string' && /^\d+(?:\.\d{1,8})?$/.test(movement.unit_cost)))
      && Array.isArray(movement.lot_events)
      && movement.lot_events.every((event) => event && LOCAL_UUID.test(String(event.lot_id || ''))
        && typeof event.event_kind === 'string' && event.event_kind.length > 0
        && isQuantity(String(event.delta_quantity ?? ''))
        && (event.linked_lot_id == null || LOCAL_UUID.test(String(event.linked_lot_id)))))
    if (!comp || !LOCAL_UUID.test(String(comp.comp_id || '')) || !LOCAL_UUID.test(String(lineId || ''))
      || !LOCAL_UUID.test(String(comp.product_id || '')) || comp.sale_line_id !== lineId
      || comp.tax_removed !== true || !stockEvidenceValid
      || typeof comp.reason !== 'string' || !comp.reason.trim()
      || !Array.isArray(receipt?.tenders) || receipt.tenders.length !== 0
      || total !== 0 || tax !== 0 || tip !== 0 || lineTotal !== 0 || lineTax !== 0
      || discount === null || discount <= 0 || lineGross === null || discount !== lineGross
      || (expected && (comp.reason !== expected.reason || comp.product_id !== expected.product_id
        || String(line?.quantity) !== String(expected.quantity) || discount <= 0))) {
      throw new Error('The local Bar did not return a complete zero-tender comp receipt with its exact reason and stock evidence. Preserve the operation and resolve it in Sales; do not retry as a new comp.')
    }
    const originalLine = normalized.items[0]
    const items = normalized.items.map((item, index) => index === 0 ? {
      ...item,
      item_notes: [item.item_notes, `Comp reason: ${comp.reason}`].filter(Boolean).join(' · ')
    } : item)
    return {
      ...normalized,
      sale_kind: 'comp',
      comp,
      discount_total: discount / 100,
      gross_total: receipt.gross_subtotal,
      items,
      payment_breakdown: [],
      original_comp_item: originalLine
    }
  }
  const resolveCompOutcome = (result, workflow, key) => {
    if (result?.outcome === 'committed_local') {
      const receipt = verifyCompReceipt(result.result || result.receipt, workflow)
      clearCompWorkflow(key)
      return { success: true, receipt, line_id: workflow.line.id, operation_id: workflow.operation_id }
    }
    if (result?.outcome === 'unknown') {
      const error = new Error('The comp outcome is unknown. Keep this line unchanged and retry only the saved comp operation; do not create another comp.')
      error.code = 'UNKNOWN_OUTCOME'; error.operation_id = workflow.operation_id
      throw error
    }
    if (result?.outcome === 'refused') {
      clearCompWorkflow(key)
      return { success: false, terminal: true, code: result.error?.code || 'LOCAL_COMMAND_REFUSED', error: result.error?.message || 'The local Bar refused the comp. Review the policy or approval and start a new attempt only after confirming no comp was recorded.' }
    }
    throw new Error('The comp response could not be verified. Preserve the original operation and check Sales before continuing.')
  }
  const verifyFreshCompQuote = async (workflow) => {
    const currentShift = await getCurrentShift()
    const quote = await quoteSale({ items: [workflow.line], promotionId: null, tipAmount: '0' })
    if (!currentShift || currentShift.shift_id !== workflow.shift_id
      || quote?.data?.shift_id !== workflow.shift_id || quote?.data?.quote_hash !== workflow.quote_hash
      || quote?.data?.taxMode !== workflow.tax_mode || quote?.data?.tipCents !== 0
      || quote?.data?.promotionDiscountCents !== 0 || quote?.data?.discountCents !== 0
      || quote?.data?.lines?.length !== 1) {
      throw new Error('The current server quote changed after this comp was saved. Keep the saved operation and ask a manager to review it; a new operation ID is not safe.')
    }
    return quote
  }
  const dispatchCompWorkflow = async (workflow, key, managerPin = '') => {
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved Bar operations could not be checked. The comp was not dispatched.')
    const matchingIntent = open.find((intent) => intent?.operation_id === workflow.operation_id && intent?.command === 'sale.comp')
    if (matchingIntent) {
      workflow = { ...workflow, stage: 'unknown' }
      writeCompWorkflow(key, workflow)
      const result = await bridge.retryOperation(workflow.operation_id)
      return resolveCompOutcome(result, workflow, key)
    }
    const otherPending = open.find((intent) => intent?.operation_id !== workflow.operation_id)
    if (otherPending) throw new Error(`Resolve saved ${otherPending.command} operation ${otherPending.operation_id} before continuing this comp.`)

    if (!workflow.approval_id) {
      if (!/^\d{4,12}$/.test(managerPin)) throw new Error('Enter a different authorised manager’s PIN to approve this comp. The PIN is never saved.')
      await verifyFreshCompQuote(workflow)
      const approval = await bridge.requestApprovalForCommand({ command: 'sale.comp', payload: workflow.payload,
        operation_id: workflow.operation_id, target_type: 'sale_comp', target_id: workflow.operation_id, pin: managerPin })
      if (!approval?.approval_id) throw new Error(approval?.error?.message || 'A different manager’s approval was not confirmed. Keep the saved comp and retry with an authorised manager PIN.')
      workflow = { ...workflow, approval_id: approval.approval_id,
        payload: { ...workflow.payload, approval_id: approval.approval_id }, stage: 'approved' }
      writeCompWorkflow(key, workflow)
    }
    await verifyFreshCompQuote(workflow)
    workflow = { ...workflow, stage: 'committing' }
    writeCompWorkflow(key, workflow)
    const result = await bridge.command({ command: 'sale.comp', operation_id: workflow.operation_id, payload: workflow.payload })
    return resolveCompOutcome(result, workflow, key)
  }
  const createComp = async ({ line, reason, managerPin } = {}) => {
    const { scope, key } = await getCompScope()
    const existingWorkflow = readCompWorkflow(key, scope)
    if (existingWorkflow) throw new Error(`Comp operation ${existingWorkflow.operation_id} is still saved. Resolve that exact comp before starting another.`)
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved Bar operations could not be checked. No comp was requested.')
    if (open.length) throw new Error(`Resolve saved ${open[0].command} operation ${open[0].operation_id} before requesting a comp.`)
    if (!line || line.combo_id || !line.menu_item_id || String(line.category || '').trim().toLowerCase() === 'pool') {
      throw new Error('Only a standalone, non-pool Bar product line can be comped from Sell.')
    }
    const quantity = Number(line.quantity)
    const productId = String(line.menu_item_id)
    if (!Number.isFinite(quantity) || quantity <= 0 || !LOCAL_UUID.test(productId)) throw new Error('The exact product line or quantity could not be verified.')
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (!cleanReason || cleanReason.length > 500) throw new Error('Enter a reason for this comp (up to 500 characters).')
    await loadMenu()
    const product = menu.find((row) => String(row.id) === productId)
    if (!product || product.is_available !== true) throw new Error('This product is no longer available in the current Bar catalogue. Refresh the Till before requesting a comp.')
    const shift = await getCurrentShift()
    if (!shift || !LOCAL_UUID.test(String(shift.shift_id || ''))) throw new Error('An open local shift for this outlet could not be confirmed. Open or refresh the shift before requesting a comp.')
    const quoted = await quoteSale({ items: [line], promotionId: null, tipAmount: '0' })
    const quote = quoted?.data
    const quoteLine = Array.isArray(quote?.lines) && quote.lines.length === 1 ? quote.lines[0] : null
    const quoteValue = quote?.grossSubtotalCents
    if (!quote || !['exclusive', 'inclusive'].includes(quote.taxMode) || quote.shift_id !== shift.shift_id
      || quote.tipCents !== 0 || quote.promotionDiscountCents !== 0 || quote.discountCents !== 0
      || quoteValue === null || quoteValue <= 0 || !quoteLine || quoteLine.product_id !== productId
      || String(quoteLine.quantity) !== String(quantity)) {
      throw new Error('The local Bar could not verify a positive, exact one-line server quote. Refresh the Till and review the tax settings before requesting a comp.')
    }
    const shiftId = String(quote.shift_id || '')
    if (!LOCAL_UUID.test(shiftId)) throw new Error('An open local shift for this outlet could not be confirmed. Open or refresh the shift before requesting a comp.')
    const operationId = crypto.randomUUID()
    const items = serializeSaleItems([line])
    const payload = { shift_id: shiftId, items, quote_hash: quote.quote_hash, reason: cleanReason,
      tenders: [], tip_amount: '0.00', discount_amount: '0.00', promotion_code: null, tab_id: null }
    const workflow = { schema: 1, business_id: scope.business_id, outlet_id: scope.outlet_id,
      actor_staff_id: scope.actor_staff_id, device_id: scope.device_id,
      authority_id: scope.authority_id, authority_epoch: scope.authority_epoch, operation_id: operationId,
      shift_id: shiftId, product_id: productId, quantity: String(quantity), line: {
        id: line.id, menu_item_id: productId, item_name: String(line.item_name || product.name), quantity,
        unit_price: line.unit_price, base_unit_price: line.base_unit_price ?? line.unit_price,
        modifier_total: line.modifier_total || 0, modifiers: Array.isArray(line.modifiers) ? line.modifiers : [],
        item_notes: line.item_notes || null, category: line.category || null
      }, reason: cleanReason, quote_hash: quote.quote_hash, tax_mode: quote.taxMode,
      approval_id: null, stage: 'awaiting_approval', payload }
    // The reason, exact quote, line, approval operation ID and retry payload
    // are durably recorded before the first approval or financial dispatch.
    writeCompWorkflow(key, workflow)
    return dispatchCompWorkflow(workflow, key, managerPin)
  }
  const getPendingComp = async () => {
    const { scope, key } = await getCompScope()
    const workflow = readCompWorkflow(key, scope)
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved Bar operations could not be checked. Keep the comp line unchanged.')
    const openComp = open.find((intent) => intent?.command === 'sale.comp')
    if (openComp) {
      if (workflow && workflow.operation_id !== openComp.operation_id) throw new Error('A saved comp and a different unresolved sale.comp operation were found. Keep both records and ask a manager to reconcile them.')
      return workflow ? { ...workflow, state: 'pending' }
        : { schema: 1, operation_id: openComp.operation_id, stage: 'unknown', state: 'orphan', line: null, reason: null }
    }
    if (!workflow) return null
    try {
      const saved = await bridge.getOperation(workflow.operation_id)
      if (saved.status === 'committed') {
        const receipt = verifyCompReceipt(saved.result || saved.receipt, workflow)
        clearCompWorkflow(key)
        return { ...workflow, state: 'committed', receipt }
      }
      if (saved.status === 'refused') {
        clearCompWorkflow(key)
        return { ...workflow, state: 'refused', error: saved.error?.message || 'The saved comp was refused and did not commit. Review the policy before starting a new attempt.' }
      }
      return { ...workflow, state: 'pending' }
    } catch (error) {
      if (error?.code === 'OPERATION_NOT_FOUND' && workflow.stage === 'awaiting_approval') return { ...workflow, state: 'approval_required' }
      return { ...workflow, state: 'unknown', error: error?.message || 'The saved comp status could not be verified. Keep its original operation ID.' }
    }
  }
  const resumeComp = async ({ operationId, managerPin = '' } = {}) => {
    const { scope, key } = await getCompScope()
    const workflow = readCompWorkflow(key, scope)
    if (!workflow || workflow.operation_id !== operationId) {
      const open = await bridge.getOpenIntents()
      const orphan = Array.isArray(open) && open.find((intent) => intent?.command === 'sale.comp' && intent.operation_id === operationId)
      if (!orphan) throw new Error('The saved comp is not present in this Bar device journal. Preserve the operation ID and ask a manager to reconcile it.')
      const result = await bridge.retryOperation(operationId)
      const receipt = result?.outcome === 'committed_local' ? verifyCompReceipt(result.result || result.receipt) : null
      if (receipt) return { success: true, receipt, operation_id: operationId, line_id: null }
      if (result?.outcome === 'refused') return { success: false, terminal: true, error: result.error?.message || 'The saved comp was refused and did not commit.' }
      throw new Error('The original comp outcome is still unknown. Keep this operation ID and retry only this saved comp.')
    }
    if (workflow.stage === 'awaiting_approval' || !workflow.approval_id) return dispatchCompWorkflow(workflow, key, managerPin)
    const open = await bridge.getOpenIntents()
    if (!Array.isArray(open)) throw new Error('Saved Bar operations could not be checked. Keep the comp pending.')
    const matchingIntent = open.find((intent) => intent?.operation_id === workflow.operation_id && intent?.command === 'sale.comp')
    const result = matchingIntent
      ? await bridge.retryOperation(workflow.operation_id)
      : await bridge.command({ command: 'sale.comp', operation_id: workflow.operation_id, payload: workflow.payload })
    return resolveCompOutcome(result, workflow, key)
  }
  const tabScopeKey = (scope) => `hpos:bar-local:tabs:${scope.business_id}:${scope.outlet_id}:${scope.actor_staff_id}`
  const tabWorkflowKey = (scope) => `${tabScopeKey(scope)}:pending-hold`
  const readTabWorkflow = (scope) => {
    try {
      const raw = globalThis.localStorage?.getItem(tabWorkflowKey(scope))
      if (!raw) return null
      const value = JSON.parse(raw)
      // The add payload is the original operation contract. Older recovery
      // records did not repeat its version beside the payload, so recover that
      // immutable version instead of discarding a valid uncertain operation.
      if (value && typeof value === 'object' && value.stage !== 'opening' && value.expectedVersion === undefined) {
        value.expectedVersion = value.addPayload?.expected_version
      }
      if (!value || value.schema !== 1 || !['opening', 'adding', 'addition_refused'].includes(value.stage)
        || typeof value.fingerprint !== 'string' || !value.openPayload || typeof value.openPayload !== 'object'
        || !LOCAL_UUID.test(String(value.openOperationId || ''))
        || (value.stage !== 'opening' && (!LOCAL_UUID.test(String(value.tabId || ''))
          || !Number.isSafeInteger(value.expectedVersion) || value.expectedVersion < 1
          || !value.addPayload || typeof value.addPayload !== 'object' || Array.isArray(value.addPayload)
          || value.addPayload.tab_id !== value.tabId || value.addPayload.expected_version !== value.expectedVersion
          || !Array.isArray(value.addPayload.items) || !value.addPayload.items.length
          || !LOCAL_UUID.test(String(value.addOperationId || ''))))) {
        throw new Error('A saved local tab hold record is damaged. Keep it and ask the owner to reconcile it before opening another tab.')
      }
      return value
    } catch (error) {
      if (error?.message?.includes('damaged')) throw error
      throw new Error('The local tab hold recovery record could not be read. Nothing was sent; check device storage before continuing.')
    }
  }
  const writeTabWorkflow = (scope, value) => {
    try {
      globalThis.localStorage?.setItem(tabWorkflowKey(scope), JSON.stringify(value))
      if (JSON.stringify(readTabWorkflow(scope)) !== JSON.stringify(value)) throw new Error('read-back did not match')
    } catch {
      throw new Error('The local tab hold could not be saved safely on this device. Nothing was sent; check storage and retry.')
    }
  }
  const clearTabWorkflow = (scope) => {
    try { globalThis.localStorage?.removeItem(tabWorkflowKey(scope)) }
    catch { throw new Error('The local tab recovery marker could not be cleared. Keep the operation reference and ask the owner to reconcile the device record.') }
  }
  const submitStoredTabAdd = async (record, scopeRecord) => {
    const savedVersion = record?.expectedVersion ?? record?.addPayload?.expected_version
    if (!record || !LOCAL_UUID.test(String(record.tabId || ''))
      || !Number.isSafeInteger(savedVersion) || savedVersion < 1
      || record.addPayload?.tab_id !== record.tabId || record.addPayload?.expected_version !== savedVersion
      || !Array.isArray(record.addPayload?.items) || !record.addPayload.items.length
      || !LOCAL_UUID.test(String(record.addOperationId || ''))) {
      throw new Error('The saved tab-add identity, version or contents are incomplete. Keep the record and have it reconciled before retrying.')
    }
    const operations = createHposLocalOps(bridge, { scopeKey: tabScopeKey(scopeRecord) })
    const added = await operations.submit({ key: `tab-add:${record.tabId}:${savedVersion}:${record.addOperationId}`,
      command: 'tab.add', payload: record.addPayload, operationId: record.addOperationId })
    if (!added?.success) {
      writeTabWorkflow(scopeRecord, { ...record, stage: 'addition_refused' })
      return { success: false, code: added?.code, error: added?.error || 'The local Bar refused to add these tab lines.' }
    }
    clearTabWorkflow(scopeRecord)
    return { success: true, tab: { tab_id: record.tabId, version: savedVersion + 1 }, offline: false }
  }
  const localTabItems = (tab) => (tab.lines || []).filter((line) => line?.status === 'open').map((line) => ({
    id: line.tab_line_id,
    tab_line_id: line.tab_line_id,
    menu_item_id: line.product_id,
    item_name: line.name,
    category: null,
    quantity: Number(line.quantity),
    unit_price: Number(line.unit_price),
    base_unit_price: Number(line.unit_price),
    tax_rate: Number(line.tax_rate),
    line_subtotal: line.line_subtotal,
    line_tax: line.line_tax,
    line_total: line.line_total,
    item_notes: line.notes || null,
    modifiers: []
  }))
  const api = {
    outlets: { getAll: async () => (await bridge.readHposMenu('outlets')).rows },
    inventory: {
      getItems: async () => (await bridge.readHposMenu('stock')).rows,
      getLowStock: async () => (await bridge.readHposMenu('stock')).rows.filter((row) => Number(row.current_stock) <= Number(row.reorder_level))
    },
    pos: {
      getMenuItems: loadMenu,
      getCombos: loadCombos,
      getCustomers: async () => loadCompleteBarList((name, filters) => bridge.query(name, filters), 'customers.list'),
      // Bounded picker search (W07): one validated page at a time instead
      // of loading the complete customer list on the Sell critical path.
      searchCustomers: async ({ search = '', cursor = null, limit = 25 } = {}) => {
        const boundedLimit = Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 25
        const term = String(search || '').trim()
        return loadBarListPage((name, filters) => bridge.query(name, filters), 'customers.list', {
          ...(term ? { search: term } : {}),
          limit: boundedLimit,
          ...(cursor ? { cursor } : {})
        })
      },
      getPromotions: loadPromotions,
      quoteSale,
      quoteTabSettlement,
      createComp,
      getPendingComp,
      resumeComp,
      getStaff: async () => {
        // Narrow roster first (works for cashier base sessions); staff.list
        // (staff.manage) remains the fallback for older services.
        if (typeof bridge.staffRoster === 'function') {
          let roster = null
          let rosterRouteMissing = false
          try {
            roster = await bridge.staffRoster()
          } catch (rosterError) {
            // An older installed Bar service has no roster route at all.
            // Fall through to staff.list instead of failing Unlock Till;
            // only a successful verified fallback may list operators.
            rosterRouteMissing = /no such .*route|route_not_found|not registered/i.test(String(rosterError?.message || rosterError?.code || ''))
            if (!rosterRouteMissing) throw rosterError
          }
          if (!rosterRouteMissing) {
            if (!Array.isArray(roster)) throw new Error('The local staff roster could not be verified. Refresh the Till before choosing an operator.')
            return roster
              .filter((row) => row && typeof row.id === 'string' && LOCAL_UUID.test(row.id) && typeof row.display_name === 'string' && row.display_name.trim() && row.locked !== true)
              // Local Bar requires a PIN hash for every staff row (schema pin_hash NOT NULL);
              // the service verifies it on operator activation. The narrow roster carries no PIN material.
              .map((row) => ({ id: row.id, name: row.display_name, role: String(row.role || 'staff'), status: 'active', has_pin: true }))
          }
          try {
            const fallback = await bridge.query('staff.list', { include_suspended: false })
            if (!fallback || fallback.complete !== true || fallback.pagination?.has_more !== false
              || !Array.isArray(fallback.data) || !Array.isArray(fallback.unavailable) || fallback.unavailable.length !== 0) {
              throw new Error('invalid fallback roster')
            }
            return fallback.data.map((row) => {
              if (!row || typeof row.staff_id !== 'string' || !LOCAL_UUID.test(row.staff_id)
                || typeof row.display_name !== 'string' || !row.display_name.trim()
                || (row.status !== undefined && !['active', 'suspended'].includes(String(row.status)))) {
                throw new Error('invalid fallback roster')
              }
              return { id: row.staff_id, name: row.display_name, role: String(row.role || 'staff'), status: String(row.status || 'active'), has_pin: true }
            }).filter((row) => row.status === 'active')
          } catch {
            throw new Error('Staff list needs a Bar service update. Ask support to update the Bar service (System Health), then retry Unlock Till.')
          }
        }
        const result = await bridge.query('staff.list', { include_suspended: false })
        if (!result || result.complete !== true || result.pagination?.has_more !== false
          || !Array.isArray(result.data) || !Array.isArray(result.unavailable) || result.unavailable.length !== 0) {
          throw new Error('The local staff list could not be verified. Refresh the Till before choosing an operator.')
        }
        return result.data.map((row) => {
          if (!row || typeof row.staff_id !== 'string' || !LOCAL_UUID.test(row.staff_id)
            || typeof row.display_name !== 'string' || !row.display_name.trim()
            || (row.status !== undefined && !['active', 'suspended'].includes(String(row.status)))) {
            throw new Error('The local service returned an invalid staff record. Refresh the Till.')
          }
          return { id: row.staff_id, name: row.display_name, role: String(row.role || 'staff'), status: String(row.status || 'active') }
        }).filter((row) => row.status === 'active')
      },
      getTabs: async (filters = {}) => {
        const api = await getScopedOpenChecksApi()
        const rows = await api.listActiveTabs()
        let marker = null
        try {
          const raw = globalThis.sessionStorage?.getItem(BAR_LOCAL_RESUME_TAB_KEY)
          if (raw) marker = JSON.parse(raw)
        } catch {
          throw new Error('The selected local tab could not be resumed safely because its device marker is unreadable. Refresh Open tabs and try again.')
        }
        const workflow = readTabWorkflow({ business_id: api.scope.businessId, outlet_id: api.scope.outletId, actor_staff_id: api.scope.actorStaffId })
        const statusRows = (filters?.status === 'open' || filters?.status === 'active'
          ? rows
          : rows.filter((row) => String(row.status || '').toLowerCase() === 'open'))
          .filter((row) => !(workflow && ['adding', 'addition_refused'].includes(workflow.stage)
            && String(row.id) === String(workflow.tabId)
            && (!marker || marker.tab_id !== workflow.tabId)))
        if (!marker) return statusRows
        if (marker.schema !== 1 || !LOCAL_UUID.test(String(marker.tab_id || ''))
          || marker.outlet_id !== api.scope?.outletId || !Number.isSafeInteger(Number(marker.expected_version))) {
          throw new Error('The selected local tab marker does not match this outlet. Return to Open tabs and choose it again.')
        }
        const selected = statusRows.find((row) => row.id === marker.tab_id)
        if (!selected) throw new Error('The selected local tab is no longer open in this outlet. Refresh Open tabs before continuing.')
        const detail = await api.getTabDetails(marker.tab_id)
        const lines = detail.tab.lines.filter((line) => line?.status === 'open')
        if (detail.scope.outlet_id !== marker.outlet_id || detail.tab.status !== 'open'
          || Number(detail.tab.version) !== Number(marker.expected_version)
          || Number(detail.tab.version) !== Number(selected.version)
          || lines.length !== Number(selected.line_count)) {
          throw new Error('This tab changed on another till while it was opening. Refresh Open tabs and review the latest lines before continuing.')
        }
        const resumed = { ...selected, items: localTabItems(detail.tab), total: detail.tab.gross_total,
          line_count: lines.length, _local_watermark: detail.watermark, _local_scope: detail.scope }
        try { globalThis.sessionStorage?.removeItem(BAR_LOCAL_RESUME_TAB_KEY) }
        catch { throw new Error('The tab was read, but the resume marker could not be cleared. Return to Open tabs and resolve the saved device marker.') }
        return statusRows.map((row) => row.id === selected.id ? resumed : row)
      },
      getRecipes: async () => {
        const snapshot = await bridge.readHposMenu('modifiers')
        if (snapshot?.complete !== true || !Array.isArray(snapshot.recipes)) {
          throw new Error('The local recipe snapshot could not be verified. Refresh the Till.')
        }
        return snapshot.recipes
      },
      getTablesWithStatus: async () => floorApi.listTables(),
      getHardwareSettings: getReceiptDevicePreferences,
      // Card-terminal (bridge) preferences live in device.till_profile, NOT
      // in the receipt profile (which deliberately strips payment_terminal_*
      // fields). Scope-checked the same way as the send path below.
      getPaymentTerminalSettings: async () => {
        const snapshot = await bridge.getCatalogueSnapshot()
        const scope = snapshot?.scope
        if (snapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id
          || !scope?.actor_staff_id || !scope?.device_id || (user?.id && scope.actor_staff_id !== user.id)) {
          throw new Error('The signed-in Bar scope could not be verified for the card machine. Refresh the Till.')
        }
        const profile = await bridge.query('device.till_profile', { outlet_id: scope.outlet_id }).catch(() => null)
        if (profile?.complete !== true || profile?.pagination?.has_more !== false
          || profile?.scope?.business_id !== scope.business_id || profile?.scope?.outlet_id !== scope.outlet_id
          || profile?.scope?.actor_staff_id !== scope.actor_staff_id || profile?.scope?.device_id !== scope.device_id
          || !profile?.data?.preferences || typeof profile.data.preferences !== 'object' || Array.isArray(profile.data.preferences)) {
          throw new Error('This POS computer’s card terminal settings are unavailable. Update the Bar app and service together, then refresh.')
        }
        return profile.data.preferences
      },
      // Feed the amount to the card machine through the configured local
      // bridge. The main process uses these verified preferences instead of
      // the cloud settings cache; the sale is still confirmed with Pay.
      // `device.till_profile` is read only here, so an older service disables
      // the bridge with a clear message instead of breaking the whole Till.
      sendPaymentTerminalTotal: async (data = {}) => {
        const snapshot = await bridge.getCatalogueSnapshot()
        const scope = snapshot?.scope
        if (snapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id
          || !scope?.actor_staff_id || !scope?.device_id || (user?.id && scope.actor_staff_id !== user.id)) {
          return { success: false, error: 'The signed-in Bar scope could not be verified for the card machine. Refresh the Till.' }
        }
        const profile = await bridge.query('device.till_profile', { outlet_id: scope.outlet_id }).catch(() => null)
        if (profile?.complete !== true || profile?.pagination?.has_more !== false
          || profile?.scope?.business_id !== scope.business_id || profile?.scope?.outlet_id !== scope.outlet_id
          || profile?.scope?.actor_staff_id !== scope.actor_staff_id || profile?.scope?.device_id !== scope.device_id
          || !profile?.data?.preferences || typeof profile.data.preferences !== 'object' || Array.isArray(profile.data.preferences)) {
          return { success: false, error: 'This POS computer’s card terminal settings are unavailable. Update the Bar app and service together, then refresh.' }
        }
        const send = window.api?.pos?.sendPaymentTerminalTotal
        if (typeof send !== 'function') {
          return { success: false, error: 'This app build cannot reach a card machine bridge. Update the Bar app and service together.' }
        }
        return send(data, profile.data.preferences)
      },
      getUnconfirmedPosUsage: async () => ({ usage: {}, orderCount: 0, meshOrderCount: 0, meshDeliveryCount: 0 }),
      getCurrentShift,
      getDrawerPeriodState,
      getActiveShifts: async () => { const shift = await getCurrentShift();return shift ? [shift] : [] },
      getMenuStockReadiness: async () => {
        const readiness = await bridge.refreshReadiness()
        if (readiness?.ready !== true) {
          const blockers = Array.isArray(readiness?.blockers) ? readiness.blockers.filter((value) => typeof value === 'string') : []
          return {
            success: false,
            code: blockers.includes('empty_catalogue') ? 'empty_catalogue' : 'local_authority_not_ready',
            blockers,
            error: blockers.includes('empty_catalogue')
              ? 'Add at least one active product to the local catalogue before trading.'
              : `The local Bar authority is not ready to trade. ${blockers.join(' ')}`
          }
        }
        const rows = await loadMenu()
        return { success: true, rows: rows.map((row) => ({ menu_item_id: row.id,
          readiness: row.stock_method === 'non_stock' ? 'non_stock' : row.stock_method === 'recipe' ? 'recipe' : 'direct',
          on_hand: row.inventory_item_id ? row.stock_quantity : null, stock_unit: row.unit || 'each' })) }
      },
      getModifierGroups: async () => {
        if (!menu.length) await loadMenu()
        const groups = new Map()
        for (const product of menu) for (const group of product.modifier_groups || []) {
          const id = group.group_id || group.modifier_group_id
          if (!groups.has(id)) groups.set(id, { ...group, id, menu_item_ids: [], applies_to_categories: [],
            options: (group.options || []).map((option) => ({ ...option, id: option.option_id || option.modifier_option_id })) })
          groups.get(id).menu_item_ids.push(product.id)
        }
        return [...groups.values()]
      },
      getPendingPosSubmitAttempt: async () => {
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. Selling remains paused.')
        if (!open.length) return { success: true, resolved: false }
        const first = open[0]
        if (first.command !== 'sale.commit' && first.command !== 'tab.settle') return { success: false, error: `Resolve saved ${first.command} operation ${first.operation_id} in its local workflow before selling.` }
        return { success: true, resolved: false, submitIntentId: first.operation_id, orderId: first.operation_id, createdAtClient: first.created_at,
          payload: { id: first.operation_id, submit_intent_id: first.operation_id, __barLocalSaleRecovery: true, items: [] } }
      },
      openShift: async (request) => {
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('Saved local operations could not be checked. The shift was not opened.')
        const pending = open.find((intent) => intent.command === 'shift.open')
        let result
        if (pending) {
          // Reuse the journaled opening attempt and its original payload. A
          // changed float cannot be attached to an ambiguous operation ID.
          result = await bridge.retryOperation(pending.operation_id)
        } else {
          result = await bridge.command({ command: 'shift.open', operation_id: crypto.randomUUID(), payload: { opening_float: String(request.opening_float) } })
        }
        if (result?.outcome === 'unknown') throw new Error('The shift outcome is unknown. Retry this saved opening attempt before starting another shift.')
        return result?.outcome === 'committed_local' ? { success: true, shift: await getCurrentShift() }
          : { success: false, error: result?.error?.message || 'The local Bar refused to open this shift.' }
      },
      createOrder: async (request, approvalPin = '') => {
        const operationId = request.submit_intent_id || request.id
        if (!operationId) throw new Error('A stable sale operation ID is required.')
        if (request.__barLocalSaleRecovery === true) return outcome(await bridge.retryOperation(operationId))
        // Receipt recovery precedes all current-state/price checks. A committed
        // sale must replay after a price change or shift close.
        try {
          const saved = await bridge.getOperation(operationId)
          if (saved.status === 'committed') return nativeHposReceipt(saved.receipt || saved.result)
          if (saved.status === 'refused') return { success: false, code: saved.error?.code, error: saved.error?.message }
          return outcome(await bridge.retryOperation(operationId))
        } catch (cause) {
          // Electron IPC drops the custom error code, so the service's stable
          // not-found message is the surviving signal for a brand-new sale.
          const notFound = cause?.code === 'OPERATION_NOT_FOUND'
            || /No local operation receipt exists for this identifier/i.test(String(cause?.message || ''))
          if (!notFound) throw cause
        }
        if (request.tab_id || request.resolve_tab) {
          if (!request.tab_id || !Number.isSafeInteger(Number(request.expected_tab_version)) || Number(request.expected_tab_version) < 1) {
            throw new Error('The saved tab identity or version is unavailable. Refresh Open tabs before taking payment.')
          }
          // A local tab already holds immutable priced lines. Settle those
          // exact server lines; never reprice them from the live catalogue.
          const detail = await (await getScopedOpenChecksApi()).getTabDetails(String(request.tab_id))
          if (detail.tab.status !== 'open' || Number(detail.tab.version) !== Number(request.expected_tab_version)) {
            return { success: false, code: 'catalog_refresh_required', error: 'This tab changed on another till. Refresh Open tabs and review its current lines before taking payment.' }
          }
          const tabLines = detail.tab.lines.filter((line) => line?.status === 'open')
          if (!tabLines.length) return { success: false, code: 'catalog_refresh_required', error: 'This tab has no open lines to settle. Refresh Open tabs.' }
          if (request.promotion_id || Number(request.discount_total || 0) !== 0) {
            return { success: false, code: 'catalog_refresh_required', error: 'Discounts on saved tabs are not available in this Till flow yet. Clear the discount and refresh the tab before taking payment.' }
          }
          const tipCents = moneyToCents(request.tip_total ?? '0')
          if (tipCents === null || tipCents < 0) {
            throw new Error('The tip must use whole cents. No payment was submitted.')
          }
          const scopeSnapshot = await bridge.getCatalogueSnapshot()
          const scope = scopeSnapshot?.scope
          const quoteResult = await bridge.query('tabs.settlement_quote', {
            tab_id: String(request.tab_id), expected_version: Number(request.expected_tab_version),
            tip_amount: centsToMoney(tipCents)
          })
          const quote = quoteResult?.data
          // Pure quote cross-check shared with Legacy (F03): integer-cent
          // totals, per-line tax basis, line identity set, tab/version.
          const validatedQuote = validateTabSettlementQuote(quote, {
            tabId: String(request.tab_id),
            expectedVersion: Number(request.expected_tab_version),
            tipCents,
            tabLineIds: tabLines.map((line) => String(line?.id || ''))
          })
          if (scopeSnapshot?.complete !== true || !scope?.business_id || !scope?.outlet_id || !scope?.actor_staff_id
            || quoteResult?.complete !== true || quoteResult.pagination?.has_more !== false
            || !Array.isArray(quoteResult.unavailable) || quoteResult.unavailable.length !== 0
            || !Number.isSafeInteger(quoteResult.snapshot_watermark) || quoteResult.snapshot_watermark < 0
            || quoteResult.scope?.business_id !== scope.business_id || quoteResult.scope?.outlet_id !== scope.outlet_id
            || quoteResult.scope?.actor_staff_id !== scope.actor_staff_id || quoteResult.scope?.device_id !== scope.device_id
            || typeof quoteResult.scope?.role !== 'string'
            || (typeof scope.role === 'string' && quoteResult.scope.role !== scope.role)
            || !validatedQuote.ok) {
            throw new Error('The local authority could not verify this tab settlement quote and saved tax allocation. Refresh Open tabs before taking payment.')
          }
          const due = validatedQuote.totalCents
          if (moneyToCents(request.total) !== due) {
            return { success: false, code: 'catalog_refresh_required', error: 'The amount due does not match the saved tab lines. Refresh Open tabs and rebuild the payment before charging.' }
          }
          const rows = (request.payment_breakdown || []).map((row) => ({ ...row,
            method: row.method === 'account' ? 'customer_credit' : row.method,
            amount: String(row.amount), tendered: row.method === 'cash' ? String(request.cash_received ?? row.amount) : '',
            provider_status: ['card', 'mobile_money', 'bank_transfer', 'external'].includes(row.method) ? 'locally_asserted' : 'not_applicable',
            customer_id: row.customer_id || request.customer_id || '', voucher_code: row.voucher_code || '' }))
          const tenders = evaluateTenders({ totalCents: due, rows })
          if (tenders.error) throw new Error(tenders.error)
          const payload = { tab_id: String(request.tab_id), expected_version: Number(request.expected_tab_version),
            quote_hash: quote.quote_hash, tenders: tenders.tenders, tip_amount: centsToMoney(tipCents), discount_amount: '0.00',
            ...(request.terminal_request_id ? { terminal_request_id: request.terminal_request_id } : {}),
            ...(request.terminal_approval_ref ? { terminal_approval_ref: request.terminal_approval_ref } : {}),
            ...(request.terminal_currency ? { terminal_currency: request.terminal_currency } : {}),
            ...(request.terminal_binding_kind ? { terminal_binding_kind: request.terminal_binding_kind } : {}),
            ...(request.terminal_tab_id ? { terminal_tab_id: request.terminal_tab_id } : {}),
            customer_id: request.customer_id || null, promotion_code: null }
          const settled = outcome(await bridge.command({ command: 'tab.settle', operation_id: operationId, payload }))
          if (settled?.success && settled.id) lastCommittedSale = { saleId: settled.id }
          return settled
        }
        const localQuote = request.local_quote
        const quoteHash = String(request.quote_hash || localQuote?.quote_hash || '')
        const quoteFields = ['subtotalCents', 'grossSubtotalCents', 'discountCents', 'promotionDiscountCents', 'taxCents', 'tipCents', 'totalCents']
        if (!/^[0-9a-f]{64}$/.test(quoteHash) || !localQuote || quoteFields.some((field) =>
          !Number.isSafeInteger(localQuote[field]) || localQuote[field] < 0)
          || !Array.isArray(localQuote.lines) || localQuote.shift_id !== request.shift_id
          || !Number.isSafeInteger(moneyToCents(request.tip_total ?? '0'))
          || localQuote.tipCents !== moneyToCents(request.tip_total ?? '0')) {
          return { success: false, code: 'QUOTE_REQUIRED', error: 'Refresh the local sale quote before taking payment. Its exact total and shift must match this basket.' }
        }
        const readiness = await bridge.refreshReadiness()
        if (readiness?.ready !== true) throw new Error('The local Bar is not ready. Refresh System health before taking payment.')
        await loadMenu()
        if (request.promotion_id) await loadPromotions()
        if ((request.items || []).some((line) => line.combo_id)) await loadCombos()
        for (const line of request.items || []) {
          if (line.combo_id) {
            const combo = combos.find((row) => String(row.id) === String(line.combo_id))
            if (!combo || combo.active !== true || Number(combo.version) !== Number(line.combo_version)) {
              return { success: false, code: 'catalog_refresh_required', error: 'The combo changed or is no longer active. Refresh and rebuild this sale.' }
            }
            for (const selection of line.combo_selections || []) {
              const slot = combo.slots?.find((row) => String(row.id) === String(selection.slot_id))
              const choice = slot?.items?.find((row) => String(row.menu_item_id) === String(selection.menu_item_id))
              const product = menu.find((row) => String(row.id) === String(selection.menu_item_id))
              if (!choice || !product || product.active === false || product.is_available !== true) {
                return { success: false, code: 'catalog_refresh_required', error: 'A selected combo item is no longer available. Refresh and rebuild this sale.' }
              }
            }
            continue
          }
          const product = menu.find((row) => row.id === line.menu_item_id)
          if (!product || product.is_available !== true || moneyToCents(line.base_unit_price ?? line.unit_price) !== moneyToCents(product.price)) {
            return { success: false, code: 'catalog_refresh_required', error: 'The product price or availability changed. Refresh and rebuild this sale.' }
          }
        }
        const promotion = request.promotion_id ? promotions.find((row) => row.id === request.promotion_id) : null
        if (request.promotion_id && !promotion) return { success: false, error: 'The selected promotion is no longer active. Refresh before taking payment.' }
        const tipCents = moneyToCents(request.tip_total ?? '0')
        if (tipCents === null) throw new Error('The tip must use whole cents.')
        const due = localQuote.totalCents
        if (!Number.isSafeInteger(due) || moneyToCents(request.total) !== due) return { success: false, code: 'catalog_refresh_required', error: 'The local amount due changed. Refresh the sale before taking payment.' }
        const rows = (request.payment_breakdown || []).map((row) => ({ ...row,
          method: row.method === 'account' ? 'customer_credit' : row.method,
          amount: String(row.amount), tendered: row.method === 'cash' ? String(request.cash_received ?? row.amount) : '',
          provider_status: ['card', 'mobile_money', 'bank_transfer', 'external'].includes(row.method) ? 'locally_asserted' : 'not_applicable',
          customer_id: row.customer_id || request.customer_id || '', voucher_code: row.voucher_code || '' }))
        const zeroDueDiscount = due === 0 && localQuote.discountPercent === 100
          && localQuote.manualDiscountCents === localQuote.grossSubtotalCents
          && localQuote.tipCents === 0 && localQuote.promotionDiscountCents === 0
        const tenders = zeroDueDiscount ? { tenders: [], error: '' } : evaluateTenders({ totalCents: due, rows })
        if (tenders.error) throw new Error(tenders.error)
        const manualDiscountCents = Number(localQuote.manualDiscountCents || 0)
        const manualDiscountPercent = localQuote.discountPercent == null ? null : Number(localQuote.discountPercent)
        const manualDiscountReason = String(request.manual_discount_reason || '').trim()
        const hasQuotedDiscount = Number(localQuote.grossDiscountCents) > 0
        if (hasQuotedDiscount && (typeof localQuote.discountApprovalRequired !== 'boolean'
          || !Number.isFinite(localQuote.discountApprovalThresholdPercent))) {
          return { success: false, code: 'QUOTE_MISMATCH', error: 'The server discount approval decision could not be verified. Refresh the sale before payment.' }
        }
        if (manualDiscountCents > 0 && (!manualDiscountPercent || !manualDiscountReason
          || manualDiscountPercent !== Number(request.manual_discount_percent)
          || manualDiscountReason !== String(localQuote.discountReason || '').trim()
          || !Number.isFinite(localQuote.discountApprovalThresholdPercent))) {
          return { success: false, code: 'QUOTE_MISMATCH', error: 'The server discount quote, reason or approval threshold does not match the saved sale. Refresh the sale before payment.' }
        }
        /** @type {Record<string, any>} */
        let payload = { shift_id: request.shift_id, items: serializeSaleItems(request.items), quote_hash: quoteHash,
          tenders: tenders.tenders,
          discount_amount: centsToMoney(manualDiscountCents),
          ...(manualDiscountCents > 0 ? { discount_percent: manualDiscountPercent, discount_reason: manualDiscountReason } : {}),
          ...(request.terminal_request_id ? { terminal_request_id: request.terminal_request_id } : {}),
          ...(request.terminal_approval_ref ? { terminal_approval_ref: request.terminal_approval_ref } : {}),
          ...(request.terminal_currency ? { terminal_currency: request.terminal_currency } : {}),
          ...(request.terminal_binding_kind ? { terminal_binding_kind: request.terminal_binding_kind } : {}),
          ...(request.terminal_tab_id ? { terminal_tab_id: request.terminal_tab_id } : {}),
          tip_amount: centsToMoney(tipCents),
          customer_id: request.customer_id || null, promotion_code: promotion?.code || null }
        const approvalRequired = localQuote.discountApprovalRequired === true
        if (approvalRequired) {
          if (!/^\d{4,12}$/.test(approvalPin)) return { success: false, code: 'APPROVAL_REQUIRED', error: 'A different authorised manager must approve this promotion with their PIN.' }
          const approval = await bridge.requestApprovalForCommand({ command: 'sale.commit', payload, operation_id: operationId,
            target_type: 'sale_discount', target_id: operationId, pin: approvalPin })
          if (!approval?.approval_id) throw new Error('Manager approval was not confirmed. No sale was submitted.')
          payload = { ...payload, approval_id: approval.approval_id }
        }
        const committed = await bridge.command({ command: 'sale.commit', operation_id: operationId, payload })
        const receipt = outcome(committed)
        if (receipt?.success && receipt.id) {
          lastCommittedSale = { saleId: receipt.id }
        }
        return receipt
      },
      updateCustomerDisplay: async (snapshot) => {
        const items = Array.isArray(snapshot?.items) ? snapshot.items : []
        const base = {
          table_name: snapshot?.table_name || null,
          staff_name: snapshot?.staff_name || null,
          items
        }
        // A presentation can be authoritative only when the caller supplies
        // the exact receipt identity returned by this committed operation.
        // Equal totals and client-side change/message fields are not proof.
        const requestedSaleId = String(snapshot?.sale_id || '')
        const isCommitted = snapshot?.source === 'committed_sale'
          && requestedSaleId.length > 0 && requestedSaleId === lastCommittedSale?.saleId
        if (isCommitted) {
          return displaysApi.writeCustomerDisplay({
            ...base,
            source: 'committed_sale',
            sale_id: requestedSaleId,
            cash_received: snapshot?.cash_received,
            change_due: snapshot?.change_due,
            message: snapshot?.message || null
          })
        }
        return displaysApi.writeCustomerDisplay({ ...base, source: 'live_basket' })
      },
      saveTab: async (request) => {
        if (!request || !LOCAL_UUID.test(String(request.id || '')) || !Array.isArray(request.items) || !request.items.length) {
          return { success: false, error: 'A saved local tab needs a valid identity and at least one item.' }
        }
        const openChecks = await getScopedOpenChecksApi()
        const scope = openChecks.scope
        if (!scope?.businessId || !scope?.outletId || !scope?.actorStaffId) throw new Error('The local tab outlet and operator could not be verified. Nothing was saved.')
        const operations = createHposLocalOps(bridge, { scopeKey: tabScopeKey({ business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.actorStaffId }) })
        const normalizeItems = (lines) => lines.map((line) => {
          if (line?.combo_id) throw new Error('Combo lines cannot be held on a local tab yet. Remove the combo or use the supported counter sale flow.')
          const productId = String(line?.menu_item_id || line?.product_id || '')
          const quantity = Number(line?.quantity)
          if (!LOCAL_UUID.test(productId) || !Number.isFinite(quantity) || quantity <= 0) throw new Error('A tab item or quantity could not be verified. Nothing was saved.')
          const modifiers = Array.isArray(line?.modifiers) ? line.modifiers.map((option) => String(option?.id || option?.option_id || option?.modifier_option_id || '')) : []
          if (modifiers.some((id) => !LOCAL_UUID.test(id))) throw new Error('A selected tab modifier could not be verified. Nothing was saved.')
          return { product_id: productId, quantity: String(line.quantity), modifiers, notes: String(line?.item_notes || '').trim() || null }
        })
        const requestedItems = normalizeItems(request.items)
        // Optional preview price binding (W10): request.expected_unit_prices
        // aligns with request.items (already-saved lines carry placeholders).
        // Prices for the NEW lines are frozen into the workflow payload so
        // retries replay verbatim; the server refuses PRICE_CHANGED
        // atomically (0247) when the catalogue moved after the preview.
        const expectedPricesFor = (/** @type {any[]} */ newLines) => {
          if (request.expected_unit_prices === undefined) return null
          if (!Array.isArray(request.expected_unit_prices) || request.expected_unit_prices.length !== request.items.length) {
            throw new Error('The previewed prices do not match the lines to add. Review the repeat preview again before continuing.')
          }
          return newLines.map((line) => {
            const index = request.items.indexOf(line)
            const value = index >= 0 ? request.expected_unit_prices[index] : undefined
            if (typeof value !== 'string' || moneyToCents(value) === null) {
              throw new Error('A previewed price is missing or invalid. Review the repeat preview again before continuing.')
            }
            return value
          })
        }
        const addPayloadFor = (/** @type {string} */ payloadTabId, /** @type {number} */ payloadVersion, /** @type {any[]} */ newLines) => {
          const expected = expectedPricesFor(newLines)
          return { tab_id: payloadTabId, expected_version: payloadVersion, items: normalizeItems(newLines), ...(expected ? { expected_unit_prices: expected } : {}) }
        }
        const requestFingerprint = JSON.stringify({ outlet_id: scope.outletId, items: requestedItems })
        const scopeRecord = { business_id: scope.businessId, outlet_id: scope.outletId, actor_staff_id: scope.actorStaffId }
        let workflow = readTabWorkflow(scopeRecord)
        if (workflow && workflow.fingerprint !== requestFingerprint && workflow.stage !== 'addition_refused') {
          throw new Error(`A previous tab hold for tab ${workflow.tabId || 'not yet identified'} is unresolved. Retry its original contents or resume that tab from Open tabs; changed contents were not sent.`)
        }
        if (workflow?.stage === 'opening'
          && (workflow.openPayload.table_label !== String(request.table_name || request.tab_name || '').trim().slice(0, 120)
            || workflow.openPayload.note !== (String(request.customer_name || '').trim().slice(0, 500) || null))) {
          throw new Error('The saved tab-open request is unresolved and has different tab details. Retry the original name or ask the owner to reconcile it; no replacement tab was sent.')
        }

        const existingTab = Number.isSafeInteger(Number(request.expected_version)) && Number(request.expected_version) > 0
        let tabId = existingTab ? String(request.id) : null
        let expectedVersion = existingTab ? Number(request.expected_version) : null
        let linesToAdd = []
        if (workflow?.stage === 'opening' && existingTab) {
          throw new Error('A new local tab is still being opened from an earlier hold. Resolve that exact hold before changing another tab.')
        }
        const submitStoredAdd = (record) => submitStoredTabAdd(record, scopeRecord)
        if (existingTab) {
          if (!LOCAL_UUID.test(tabId)) throw new Error('The saved tab identity is invalid. Refresh Open tabs before continuing.')
          if (workflow && workflow.stage !== 'opening' && workflow.tabId && workflow.tabId !== tabId) {
            throw new Error(`A local tab hold for ${workflow.tabId} is unresolved. Resolve that tab before changing another check.`)
          }
          // Resolve the exact saved add before consulting the current tab
          // version. A successful earlier add may already have advanced it.
          if (workflow?.stage === 'adding' && workflow.tabId === tabId) {
            return submitStoredAdd(workflow)
          }
          const detail = await openChecks.getTabDetails(tabId)
          if (detail.tab.status !== 'open') {
            throw new Error('This tab is no longer open. Refresh Open tabs before continuing.')
          }
          if (Number(detail.tab.version) !== expectedVersion) {
            throw new Error('This tab changed on another till. Refresh Open tabs and review it before adding items.')
          }
          const savedLines = detail.tab.lines.filter((line) => line?.status === 'open')
          const savedIds = new Set(savedLines.map((line) => String(line.tab_line_id)))
          for (const saved of savedLines) {
            const current = request.items.find((line) => String(line?.id || line?.tab_line_id || '') === String(saved.tab_line_id))
            if (!current || String(current.menu_item_id || current.product_id || '') !== String(saved.product_id)
              || Number(current.quantity) !== Number(saved.quantity)
              || moneyToCents(current.base_unit_price ?? current.unit_price) !== moneyToCents(saved.unit_price)
              || String(current.item_notes || '').trim() !== String(saved.notes || '').trim()
              || (Array.isArray(current.modifiers) && current.modifiers.length > 0)) {
              throw new Error('Saved local tabs can only add new lines; editing, removing, or changing an existing line is not supported. Keep the existing lines and add new items, or settle the tab.')
            }
          }
          linesToAdd = request.items.filter((line) => !savedIds.has(String(line?.id || line?.tab_line_id || '')))
          if (!linesToAdd.length) return { success: true, tab: { tab_id: tabId, version: expectedVersion }, message: 'The tab is already saved; no new lines were added.' }
          if (workflow?.stage === 'addition_refused' && workflow.tabId === tabId) {
            // The prior operation has an authoritative refusal, so a new
            // attempt may use a fresh stable key and the current tab version.
            workflow = { ...workflow, stage: 'adding', fingerprint: requestFingerprint,
              expectedVersion, addOperationId: crypto.randomUUID(),
              addPayload: addPayloadFor(tabId, expectedVersion, linesToAdd) }
            writeTabWorkflow(scopeRecord, workflow)
          } else if (!workflow) {
            workflow = { schema: 1, stage: 'adding', fingerprint: requestFingerprint,
              openOperationId: crypto.randomUUID(), openPayload: {}, tabId, expectedVersion,
              addOperationId: crypto.randomUUID(), addPayload: addPayloadFor(tabId, expectedVersion, linesToAdd) }
            writeTabWorkflow(scopeRecord, workflow)
          }
        } else if (workflow?.stage === 'addition_refused') {
          throw new Error(`The earlier line add was refused, but tab ${workflow.tabId} is open. Resume it from Open tabs, review the lines and make a fresh hold there.`)
        } else if (!workflow) {
          const tableLabel = String(request.table_name || request.tab_name || '').trim().slice(0, 120)
          if (!tableLabel) return { success: false, error: 'Enter a tab name before saving this check.' }
          const openPayload = {
            table_label: tableLabel,
            owner_staff_id: LOCAL_UUID.test(String(request.waiter_id || '')) ? String(request.waiter_id) : scope.actorStaffId,
            note: String(request.customer_name || '').trim().slice(0, 500) || null
          }
          workflow = { schema: 1, stage: 'opening', fingerprint: requestFingerprint,
            openOperationId: crypto.randomUUID(), openPayload, addOperationId: crypto.randomUUID(), addPayload: null, tabId: null }
          writeTabWorkflow(scopeRecord, workflow)
        }

        if (workflow?.stage === 'opening') {
          const opened = await operations.submit({ key: `tab-open:${workflow.openOperationId}`, command: 'tab.open',
            payload: workflow.openPayload, operationId: workflow.openOperationId })
          if (!opened?.success) {
            clearTabWorkflow(scopeRecord)
            return { success: false, code: opened?.code, error: opened?.error || 'The local Bar refused to open this tab.' }
          }
          tabId = String(opened.result?.tab_id || opened.receipt?.tab_id || '')
          expectedVersion = Number(opened.result?.version || opened.receipt?.version || 1)
          if (!LOCAL_UUID.test(tabId) || expectedVersion !== 1) throw new Error('The local authority did not confirm the new tab identity. Keep the saved operation and check Open tabs before retrying.')
          workflow = { ...workflow, stage: 'adding', tabId, expectedVersion,
            addPayload: { tab_id: tabId, expected_version: expectedVersion, items: requestedItems,
              ...(expectedPricesFor(request.items) ? { expected_unit_prices: expectedPricesFor(request.items) } : {}) } }
          writeTabWorkflow(scopeRecord, workflow)
          linesToAdd = request.items
        }

        if (workflow?.stage === 'addition_refused') {
          workflow = { ...workflow, stage: 'adding', expectedVersion,
            fingerprint: requestFingerprint,
            addOperationId: crypto.randomUUID(),
            addPayload: addPayloadFor(tabId, expectedVersion, linesToAdd) }
          writeTabWorkflow(scopeRecord, workflow)
        } else if (workflow?.stage === 'adding' && workflow.tabId && !existingTab) {
          tabId = String(workflow.tabId)
          expectedVersion = Number(workflow.expectedVersion || workflow.addPayload?.expected_version)
          linesToAdd = request.items
        }

        if (!workflow || workflow.stage !== 'adding' || !LOCAL_UUID.test(String(tabId || '')) || !Number.isSafeInteger(expectedVersion)) {
          throw new Error('The local tab-add intent is incomplete. Keep the saved record and refresh Open tabs before continuing.')
        }
        const added = await submitStoredAdd(workflow)
        if (!added?.success) {
          return { success: false, code: added?.code, error: existingTab
            ? (added?.error || 'The local Bar refused to add these lines. Refresh the tab before trying again.')
            : `Tab ${tabId} was opened, but its lines were not confirmed. Resume that tab from Open tabs before starting another hold. ${added?.error || ''}`.trim() }
        }
        return added
      },
      // Repeat-last-round preview (W10): read-only. Resolves the latest
      // committed addition against the CURRENT menu; degrades to explicit
      // manual selection when provenance is incomplete or ambiguous.
      getPendingTabAdd: async () => {
        const api = await getScopedOpenChecksApi()
        const scope = { business_id: api.scope.businessId, outlet_id: api.scope.outletId, actor_staff_id: api.scope.actorStaffId }
        const pending = readTabWorkflow(scope)
        return pending && pending.stage !== 'opening' ? { tabId: pending.tabId, operationId: pending.addOperationId, stage: pending.stage } : null
      },
      resolvePendingTabAdd: async (operationId, dismissRefused = false) => {
        const api = await getScopedOpenChecksApi()
        const scope = { business_id: api.scope.businessId, outlet_id: api.scope.outletId, actor_staff_id: api.scope.actorStaffId }
        const pending = readTabWorkflow(scope)
        if (!pending || pending.addOperationId !== operationId) throw new Error('The saved tab addition changed. Refresh Open tabs.')
        if (dismissRefused && pending.stage === 'addition_refused') {
          clearTabWorkflow(scope)
          return { success: true }
        }
        if (dismissRefused || pending.stage !== 'adding') throw new Error('Only a confirmed refused addition can be dismissed.')
        return submitStoredTabAdd(pending, scope)
      },
      getTabRepeatPreview: async (tabId) => {
        if (!LOCAL_UUID.test(String(tabId || ''))) throw new Error('The tab identity is invalid. Refresh Open tabs.')
        const openChecks = await getScopedOpenChecksApi()
        const detail = await openChecks.getTabDetails(tabId)
        const provResult = await bridge.query('tab.provenance', { tab_id: tabId })
        if (!provResult || provResult.complete !== true || provResult.pagination?.has_more !== false
          || !Array.isArray(provResult.unavailable) || provResult.unavailable.length
          || provResult.scope?.business_id !== detail.scope.business_id
          || provResult.scope?.outlet_id !== detail.scope.outlet_id
          || provResult.scope?.actor_staff_id !== detail.scope.actor_staff_id
          || provResult.data?.tab_id !== tabId
          || Number(provResult.data?.version) !== Number(detail.tab.version)
          || !Array.isArray(provResult.data?.lines)) {
          throw new Error('The tab round history could not be verified. Refresh Open tabs before repeating a round.')
        }
        if (!menu.length) await loadMenu()
        return buildRepeatPreview({ tab: detail.tab, provenance: provResult.data, menuItems: menu })
      },
      // Confirm a repeat preview through the proven saved-add workflow:
      // the request replays every saved line unchanged plus the selected
      // new lines, with preview prices bound (0247 PRICE_CHANGED guard).
      // Version conflicts and price changes refuse before any stock moves;
      // a timeout resumes the frozen payload under its original key.
      repeatTabRound: async (preview, selectedTabLineIds) => {
        if (!preview || !LOCAL_UUID.test(String(preview.tabId || ''))) {
          throw new Error('The repeat preview is invalid. Reopen the tab and preview the round again.')
        }
        const wanted = new Set((Array.isArray(selectedTabLineIds) ? selectedTabLineIds : []).map(String))
        const selected = (preview.items || []).filter((item) => wanted.has(String(item.tabLineId)) && item.selectable === true && item.expectedUnitPriceCents !== null)
        if (!selected.length) throw new Error('Choose at least one line to repeat.')
        const openChecks = await getScopedOpenChecksApi()
        const detail = await openChecks.getTabDetails(String(preview.tabId))
        const scopeRecord = detail.scope
        const pending = readTabWorkflow(scopeRecord)
        if (pending?.stage === 'adding') {
          const expectedItems = selected.map((item) => ({ product_id: item.productId, quantity: String(item.quantity),
            modifiers: item.modifiers || [], notes: String(item.notes || '').trim() || null }))
          const expectedPrices = selected.map((item) => centsToMoney(item.expectedUnitPriceCents))
          if (pending.tabId !== preview.tabId || pending.expectedVersion !== preview.expectedVersion
            || JSON.stringify(pending.addPayload.items) !== JSON.stringify(expectedItems)
            || JSON.stringify(pending.addPayload.expected_unit_prices) !== JSON.stringify(expectedPrices)) {
            throw new Error('A different saved tab addition is unresolved. Recover its original operation before repeating another round.')
          }
          // A previous reply may have been lost after commit. Replay the saved
          // operation before comparing the now-advanced tab version.
          return submitStoredTabAdd(pending, scopeRecord)
        }
        if (detail.tab.status !== 'open') throw new Error('This tab is no longer open. Refresh Open tabs.')
        if (!Number.isSafeInteger(preview.expectedVersion) || Number(detail.tab.version) !== preview.expectedVersion) {
          throw new Error('This tab changed after the round was previewed. Close and preview the round again before adding anything.')
        }
        const savedLines = detail.tab.lines.filter((line) => line?.status === 'open')
        const passthrough = savedLines.map((line) => ({
          id: line.tab_line_id,
          menu_item_id: line.product_id,
          quantity: line.quantity,
          unit_price: line.unit_price,
          item_notes: line.notes || '',
          modifiers: []
        }))
        const freshLines = selected.map((item) => ({
          menu_item_id: item.productId,
          quantity: item.quantity,
          modifiers: (item.modifiers || []).map((id) => ({ id })),
          item_notes: item.notes || null
        }))
        return api.pos.saveTab({
          id: String(preview.tabId),
          expected_version: preview.expectedVersion,
          items: [...passthrough, ...freshLines],
          expected_unit_prices: [
            ...passthrough.map(() => '0.00'),
            ...selected.map((item) => centsToMoney(item.expectedUnitPriceCents))
          ]
        })
      }
    }
  }
  return api
}
