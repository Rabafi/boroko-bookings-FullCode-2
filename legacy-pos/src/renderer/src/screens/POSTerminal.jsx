import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { ShoppingCart, X, Plus, Minus, Search, Banknote, ReceiptText, Check, Clock, Users, Percent, Package } from 'lucide-react';
import { buildPosTotals } from '@shared/totals.js';
import { buildCreatePosOrderPayload } from '@shared/payloads.js';
import { sanitizePosError } from '@shared/errors.js';
import { createBarcodeScannerDecoder, normalizeBarcode, isScannerEditableTarget } from '@shared/barcodeScanner.js';
import { isCommercialFeatureIncluded } from '../../../../../src/shared/commercialAccess.js';

/** @typedef {{menu_item_id?: string|null, inventory_item_id?: string|null, depletion_qty?: number|null, item_name?: string, quantity: number, unit_price: number|string, subtotal?: number|string|null, net_subtotal?: number|string|null, gross_subtotal?: number|string|null, modifiers?: Array<{name?: string, price?: number|string}>}} PosLineExpectedView */
/** @typedef {{id?: string, success?: boolean, offline?: boolean, provisional?: boolean, total?: number|string|null, gross_total?: number|string|null, discount_total?: number|string|null, tax_rate?: number|string|null, tax_total?: number|string|null, tip_total?: number|string|null, payment_method?: string|null, payment_breakdown?: unknown, items?: PosLineExpectedView[]}} CreateOrderResultExpectedView */
/** @typedef {{id?: string|null, total?: number|null, gross_total?: number|null, discount_total?: number|null, tax_rate?: number|null, tax_total?: number|null, tip_total?: number|null, status?: string, created_at?: string, payment_method?: string|null, payment_breakdown?: unknown, walk_in_name?: string|null, table_name?: string|null, waiter_name?: string|null, cashier_name?: string|null, pos_order_items?: PosLineExpectedView[], _pending_sync?: boolean}} ReceiptOrderExpectedView */
/** @typedef {{id: string, name: string, price: number|string, category?: string|null, inventory_item_id?: string|null, depletion_qty?: number|null, outlet_id?: string|null, barcode?: string|null, is_available?: boolean}} PosMenuItemExpectedView */
/** @typedef {{id: string, name?: string, current_stock: number|string, outlet_id?: string|null, is_active?: boolean}} PosInventoryItemExpectedView */
/** @typedef {{id: string, name: string, email?: string|null, role: string}} PosStaffExpectedView */
/** @typedef {{id: string|null, name: string}} PosOutletExpectedView */
/** The existing truthy-id filters exclude null and empty IDs; remaining rows keep their existing fields. */
/** @typedef {PosOutletExpectedView & {id: string}} PosOutletIdentifiedExpectedView */
/** @typedef {{id: string, name?: string, number?: string}} PosRoomExpectedView */
/** @typedef {{id: string, room_id?: string|null, status: string, guest_name?: string}} PosBookingExpectedView */
/** @typedef {{id: string, status?: string, event_name?: string, client_name?: string, booking_date?: string, start_time?: string}} PosEventExpectedView */
/** @typedef {{id?: string, name: string, options?: Array<{id?: string, name: string, price?: number|string}>}} PosModifierGroupExpectedView */
/** @typedef {{group: string, name: string, price: number}} PosModifierSelectionView */
/** @typedef {{id?: string, name?: string, active?: boolean, enabled?: boolean, applies_to_category?: string, discount_type?: string, discount_value?: number|string}} PosPromotionExpectedView */
/** @typedef {{id: string, outlet_id?: string|null, status?: string, cashier_id?: unknown}} PosShiftExpectedView */
/** @typedef {{outletFilter: unknown[]|null}} PosUserAccessExpectedView */
/** @typedef {{method: string, amount: string, reference: string}} PosSplitPaymentExpectedView */
/** @typedef {{barcode?: unknown}} BarcodeScanExpectedView */
/** Map.get accepts any runtime key; this local view preserves the native miss result for nullable IDs while stored rows remain string-keyed. */
/** @typedef {Map<string, PosInventoryItemExpectedView> & {get(key: string|null|undefined): PosInventoryItemExpectedView|undefined}} PosInventoryLookupExpectedView */
/** The concrete decoder returns a result for every completed outcome; these are its source-backed branches. */
/** @typedef {{type: 'ignored'} | {type: 'buffered', length: number, barcode: string} | {type: 'completed', result: BarcodeScanExpectedView & {success: boolean}}} BarcodeScannerOutcomeExpectedView */
/** @typedef {{_cart_key?: string, menu_item_id?: string|null, inventory_item_id?: string|null, depletion_qty?: number|null, item_name: string, category?: string, quantity: number, unit_price: number|string, subtotal?: number|string|null, net_subtotal?: number|string|null, gross_subtotal?: number|string|null, modifiers?: PosModifierSelectionView[], item_notes?: string|null}} PosCartLineExpectedView */

const CURRENCY = 'P';
/** @param {unknown} v */
const fmt = (v) => Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'orange_money', label: 'Orange Money' },
  { value: 'myzaka', label: 'MyZaka' },
  { value: 'smega', label: 'SMEGA' },
  { value: 'bank_transfer', label: 'Ewallet/PaytoCell' },
  { value: 'folio', label: 'Room Folio' },
  { value: 'other', label: 'Other' }
];
const QUICK_PAYMENT_METHODS = PAYMENT_METHODS.filter((m) => m.value !== 'folio' && m.value !== 'other');
/** @param {unknown} v */
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
/** @param {ReceiptOrderExpectedView} [order] */
const orderTenderLabel = (order = {}) => {
  let rows = Array.isArray(order.payment_breakdown) ? order.payment_breakdown : [];
  if (typeof order.payment_breakdown === 'string') {
    try { const parsed = JSON.parse(order.payment_breakdown); rows = Array.isArray(parsed) ? parsed : []; } catch { rows = []; }
  }
  if (!rows.length || rows.some((row) => !String(row?.method || row?.type || '').trim() || !Number.isFinite(Number(row?.amount)))) return 'Tender unavailable';
  const methods = [...new Set(rows.map((row) => String(row.method || row.type).trim()).filter(Boolean))];
  return methods.length > 1 ? 'Split tender' : methods[0];
};
/** @param {PosLineExpectedView} item */
const modifierTotal = (item) => (item.modifiers || []).reduce((sum, mod) => sum + Number(mod?.price || 0), 0);
/** @param {PosLineExpectedView} item */
const lineUnitPrice = (item) => money(Number(item.unit_price || 0) + modifierTotal(item));
/** @param {unknown} value */
const normalizeStockValue = (value) => {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) ? Math.max(0, numeric) : 0;
};
/** @param {unknown} value @param {number} [fallback] */
const normalizePositiveQty = (value, fallback = 1) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
};
/** @param {Map<string, PosInventoryItemExpectedView>} inventoryMap @param {string|null|undefined} inventoryItemId @param {number|null} [depletionQty] */
const getInventoryAvailableUnits = (inventoryMap, inventoryItemId, depletionQty = 1) => {
  if (!inventoryItemId) return Number.POSITIVE_INFINITY;
  const row = inventoryMap.get(inventoryItemId);
  if (!row) return 0;
  return Math.floor(normalizeStockValue(row.current_stock) / normalizePositiveQty(depletionQty, 1));
};
/** @param {PosMenuItemExpectedView|undefined} item @param {Map<string, PosInventoryItemExpectedView>} inventoryMap */
const isOrderableMenuItem = (item, inventoryMap) => {
  if (item?.is_available === false) return false;
  return getInventoryAvailableUnits(inventoryMap, item?.inventory_item_id, item?.depletion_qty) > 0;
};
/** @param {PosLineExpectedView[]} [items] */
const buildOrderStockUsage = (items = []) => {
  const usage = new Map();
  for (const item of items || []) {
    if (!item?.inventory_item_id) continue;
    const delta = Math.max(0, Number(item.quantity || 0)) * normalizePositiveQty(item.depletion_qty, 1);
    usage.set(item.inventory_item_id, (usage.get(item.inventory_item_id) || 0) + delta);
  }
  return usage;
};
/** @param {Partial<PosLineExpectedView>} [item] */
const normalizeSubmitItem = (item = {}) => ({
  menu_item_id: item.menu_item_id || null,
  inventory_item_id: item.inventory_item_id || null,
  depletion_qty: normalizePositiveQty(item.depletion_qty, 1),
  item_name: String(item.item_name || '').trim(),
  quantity: Number(item.quantity || 0),
  unit_price: Number(item.unit_price || 0),
  modifiers: item.modifiers || []
});
/** @param {{cart: PosLineExpectedView[], customerType: string, selectedRoom: string, selectedEventId: string, walkInName: string, paymentMethod: string, paymentBreakdown: unknown, outletId: string|null, totals: {total?: number|string|null}, serviceMode: string, tableName: string}} input */
const buildSubmitSignature = ({ cart, customerType, selectedRoom, selectedEventId, walkInName, paymentMethod, paymentBreakdown, outletId, totals, serviceMode, tableName }) => JSON.stringify({
  customerType,
  selectedRoom: customerType === 'room' ? selectedRoom || null : null,
  selectedEventId: customerType === 'event' ? selectedEventId || null : null,
  walkInName: customerType === 'walkin' ? String(walkInName || '').trim() : null,
  paymentMethod,
  paymentBreakdown,
  outletId: outletId || null,
  total: Number(totals?.total || 0),
  serviceMode,
  tableName: tableName || null,
  items: (cart || []).map(normalizeSubmitItem).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
});
const createIntentId = () => globalThis.crypto?.randomUUID?.() || `pos-${Date.now()}-${Math.random().toString(16).slice(2)}`;

/** @param {{user: {id: string}, settings?: {currency?: string, currency_code?: string, vat_enabled?: boolean, vat_rate?: number|string, commercial_entitlement?: {product_id?: string, commercial_package_key?: string, enterprise_addons?: string[]}}|null, isOnline: boolean, lowResource?: {}|null, barOnly?: boolean}} props */
export default function POSTerminal({ user, settings, isOnline, lowResource, barOnly = false }) {
  const [menuItems, setMenuItems] = useState(/** @type {PosMenuItemExpectedView[]} */ ([]));
  const [inventoryItems, setInventoryItems] = useState(/** @type {PosInventoryItemExpectedView[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('All');
  const [cart, setCart] = useState(/** @type {PosCartLineExpectedView[]} */ ([]));
  const [paymentMode, setPaymentMode] = useState('single');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentReference, setPaymentReference] = useState('');
  const [terminalSending, setTerminalSending] = useState(false);
  const [terminalMessage, setTerminalMessage] = useState('');
  const [splitPayments, setSplitPayments] = useState(/** @type {PosSplitPaymentExpectedView[]} */ ([{ method: 'cash', amount: '', reference: '' }]));
  const [customerType, setCustomerType] = useState('walkin');
  const [walkInName, setWalkInName] = useState('');
  const [selectedRoom, setSelectedRoom] = useState('');
  const [rooms, setRooms] = useState(/** @type {PosRoomExpectedView[]} */ ([]));
  const [bookings, setBookings] = useState(/** @type {PosBookingExpectedView[]} */ ([]));
  const [events, setEvents] = useState(/** @type {PosEventExpectedView[]} */ ([]));
  const [selectedEventId, setSelectedEventId] = useState('');
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [orderNotes, setOrderNotes] = useState('');
  const [discountValue, setDiscountValue] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [taxRate, setTaxRate] = useState('');
  const [tipAmount, setTipAmount] = useState('');
  const [serviceMode, setServiceMode] = useState('takeaway');
  const [tableName, setTableName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [lastOrder, setLastOrder] = useState(
    /** @type {ReceiptOrderExpectedView|null} */
    (null)
  );
  const [showReceipt, setShowReceipt] = useState(false);
  const [error, setError] = useState('');
  const [barcodeFlash, setBarcodeFlash] = useState(/** @type {{ok: boolean, message: string}|null} */ (null));
  const currency = settings?.currency || CURRENCY;
  const taxEnabled = settings?.vat_enabled === true;
  const commercialEntitlement = settings?.commercial_entitlement || {};
  const commercialContextKnown = commercialEntitlement?.product_id === 'hospitality-pos' && Boolean(commercialEntitlement?.commercial_package_key);
  const canUseTips = !barOnly || (
    commercialContextKnown && isCommercialFeatureIncluded(
      commercialEntitlement.product_id,
      /** The preceding entitlement guard requires this producer field to be non-empty. */
      /** @type {string} */ (commercialEntitlement.commercial_package_key),
      'tips_payouts',
      commercialEntitlement.enterprise_addons || []
    )
  );

  useEffect(() => {
    if (!canUseTips) setTipAmount('');
  }, [canUseTips]);

  // Outlet state
  const [outlets, setOutlets] = useState(/** @type {PosOutletExpectedView[]} */ ([]));
  const [selectedOutlet, setSelectedOutlet] = useState(/** @type {PosOutletExpectedView | null} */ (null));
  const [outletFilter, setOutletFilter] = useState(/** @type {unknown[] | null} */ (null));

  // Staff/PIN state
  const [posStaff, setPosStaff] = useState(/** @type {PosStaffExpectedView[]} */ ([]));
  const [selectedStaff, setSelectedStaff] = useState(/** @type {PosStaffExpectedView | null} */ (null));
  const [showStaffLogin, setShowStaffLogin] = useState(false);
  const [pendingStaffId, setPendingStaffId] = useState('');
  const [staffPin, setStaffPin] = useState('');

  // Waiter state
  const [waiters, setWaiters] = useState(/** @type {PosStaffExpectedView[]} */ ([]));
  const [selectedWaiter, setSelectedWaiter] = useState(/** @type {PosStaffExpectedView | null} */ (null));
  const [showWaiterPicker, setShowWaiterPicker] = useState(false);

  // Modifier state
  const [modifierGroups, setModifierGroups] = useState(/** @type {PosModifierGroupExpectedView[]} */ ([]));
  const [showModifiers, setShowModifiers] = useState(false);
  const [modifierTargetIdx, setModifierTargetIdx] = useState(/** @type {number|null} */ (null));
  const [modifierSelections, setModifierSelections] = useState(/** @type {PosModifierSelectionView[]} */ ([]));

  // Promotions state
  const [promotions, setPromotions] = useState(/** @type {PosPromotionExpectedView[]} */ ([]));
  const [appliedPromo, setAppliedPromo] = useState(/** @type {PosPromotionExpectedView | null} */ (null));

  // Shift state
  const [currentShift, setCurrentShift] = useState(/** @type {PosShiftExpectedView | null} */ (null));
  const [openShifts, setOpenShifts] = useState(/** @type {PosShiftExpectedView[]} */ ([]));

  // Staged data loading: rooms/bookings loaded on demand
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const searchRef = useRef(null);
  const barcodeDecoderRef = useRef(/** @type {ReturnType<typeof createBarcodeScannerDecoder> | null} */ (null));
  // Compatibility name retained for diagnostics/tests that identify the
  // Legacy POS scanner buffer; the decoder now owns the actual buffer.
  const barcodeBufferRef = barcodeDecoderRef;
  const barcodeIdleTimerRef = useRef(/** @type {number | null} */ (null));
  if (!barcodeDecoderRef.current) barcodeDecoderRef.current = createBarcodeScannerDecoder();
  const menuItemsRef = useRef(/** @type {PosMenuItemExpectedView[]} */ ([]));
  const selectedOutletRef = useRef(/** @type {PosOutletExpectedView | null} */ (null));
  const outletsRef = useRef(/** @type {PosOutletExpectedView[]} */ ([]));
  const inventoryItemsRef = useRef(/** @type {PosInventoryItemExpectedView[]} */ ([]));
  const submitIntentRef = useRef(/** @type {{signature: string|null, intentId: string|null}} */ ({ signature: null, intentId: null }));
  const displayPreviewVersionRef = useRef(0);

  const cartForTotals = useMemo(() => cart.map((item) => ({
    ...item,
    unit_price: lineUnitPrice(item)
  })), [cart]);

  const inventoryById = useMemo(
    () => new Map((inventoryItems || []).map((item) => [item.id, item])),
    [inventoryItems]
  );

  const outletById = useMemo(
    () => new Map((/** @type {PosOutletIdentifiedExpectedView[]} */ ((outlets || []).filter((outlet) => outlet?.id))).map((outlet) => [outlet.id, outlet])),
    [outlets]
  );

  const allowedOutlets = useMemo(() => {
    const selectableOutlets = /** @type {PosOutletIdentifiedExpectedView[]} */ ((outlets || []).filter((outlet) => outlet?.id));
    if (!Array.isArray(outletFilter) || outletFilter.length === 0) return selectableOutlets;
    return selectableOutlets.filter((outlet) => outletFilter.includes(outlet.id));
  }, [outletFilter, outlets]);

  /** @param {PosMenuItemExpectedView|null|undefined} item */
  const getEffectiveItemOutletId = useCallback((item) => {
    if (!item) return null;
    return item.outlet_id || inventoryById.get(item.inventory_item_id)?.outlet_id || null;
  }, [inventoryById]);

  /** @param {PosMenuItemExpectedView} item */
  const itemMatchesOutlet = useCallback((item) => {
    const itemOutletId = getEffectiveItemOutletId(item);
    if (selectedOutlet?.id) return itemOutletId === selectedOutlet.id;
    if (Array.isArray(outletFilter) && outletFilter.length > 0) {
      return !itemOutletId || outletFilter.includes(itemOutletId);
    }
    return true;
  }, [getEffectiveItemOutletId, outletFilter, selectedOutlet]);

  const unlinkedInventoryItems = useMemo(() => {
    const linkedInventoryIds = new Set((menuItems || []).map((item) => item.inventory_item_id).filter(Boolean));
    return (inventoryItems || [])
      .filter((item) => item?.id && item.is_active !== false && !linkedInventoryIds.has(item.id))
      .filter(itemMatchesOutlet);
  }, [inventoryItems, itemMatchesOutlet, menuItems]);

  const terminalMenuItems = menuItems || [];

  const orderStockIssues = useMemo(() => {
    const usage = buildOrderStockUsage(cart);
    const issues = [];
    for (const item of cart) {
      if (!item.inventory_item_id) continue;
      const availableStock = normalizeStockValue(inventoryById.get(item.inventory_item_id)?.current_stock);
      const requiredStock = usage.get(item.inventory_item_id) || 0;
      if (requiredStock > availableStock) {
        issues.push({
          itemName: item.item_name,
          availableUnits: getInventoryAvailableUnits(inventoryById, item.inventory_item_id, item.depletion_qty)
        });
      }
    }
    return issues;
  }, [cart, inventoryById]);

  // ── Staged Data Loading ──────────────────────────────────────────────────
  // Phase 1: load menu, outlets, staff immediately (required for terminal)
  const loadCoreData = useCallback(async () => {
    try {
      const [menu, out, staff, modGroups, promos, shifts, inventory] = await Promise.all([
        window.api.pos.getMenuItems().catch(() => []),
        window.api.pos.getOutlets().catch(() => []),
        window.api.pos.getStaff().catch(() => []),
        window.api.pos.getModifierGroups().catch(() => []),
        window.api.pos.getPromotions().catch(() => []),
        window.api.pos.getShifts().catch(() => []),
        window.api.pos.getInventory().catch(() => [])
      ]);
      // These IPC rows are expected producer views; cache-backed rows are not runtime-validated here.
      const menuRows = /** @type {PosMenuItemExpectedView[]} */ (menu || []);
      const inventoryRows = /** @type {PosInventoryItemExpectedView[]} */ (inventory || []);
      const outletRows = /** @type {PosOutletExpectedView[]} */ (out || []);
      const staffRows = /** @type {PosStaffExpectedView[]} */ (staff || []);
      setMenuItems(menuRows);
      setInventoryItems(inventoryRows);
      setOutlets(outletRows);
      setPosStaff(staffRows.filter((s) => ['cashier', 'supervisor', 'waiter'].includes(String(s.role || '').toLowerCase())));
      setWaiters(staffRows.filter((s) => String(s.role || '').toLowerCase() === 'waiter'));
      setModifierGroups(/** @type {PosModifierGroupExpectedView[]} */ (modGroups || []));
      setPromotions(/** @type {PosPromotionExpectedView[]} */ (promos || []));

      const availableShifts = /** @type {PosShiftExpectedView[]} */ (shifts || []).filter((s) => s.status === 'open' && s.cashier_id === user.id);
      setOpenShifts(availableShifts);

      // The main handler returns {outletFilter: getUserOutletFilter()}; its values stay unknown.
      const access = /** @type {PosUserAccessExpectedView} */ (await window.api.pos.getUserPosAccess());
      setOutletFilter(access.outletFilter);
      const allowed = access.outletFilter;
      if (Array.isArray(allowed) && allowed.length === 1) {
        const match = /** @type {PosOutletExpectedView[]} */ (out || []).find((o) => o.id === allowed[0]);
        if (match) {
          setSelectedOutlet(match);
          setCurrentShift(availableShifts.find((shift) => shift.outlet_id === match.id) || null);
        }
      } else if (allowed === null && /** @type {PosOutletExpectedView[]} */ (out || []).length === 1) {
        setSelectedOutlet(/** @type {PosOutletExpectedView[]} */ (out)[0]);
        setCurrentShift(availableShifts.find((shift) => shift.outlet_id === (/** @type {PosOutletExpectedView[]} */ (out)[0]).id) || null);
      }

      const cashierStaff = /** @type {PosStaffExpectedView[]} */ (staff || []).filter((s) => ['cashier', 'supervisor'].includes(String(s.role || '').toLowerCase()));
      if (cashierStaff.length === 1) setSelectedStaff(cashierStaff[0]);
    } catch (e) {
      console.error('Failed to load POS data:', e);
    } finally {
      setLoading(false);
    }
  }, [user]);

  // Phase 2: load rooms/bookings only when "Room Folio" is selected
  const loadRoomData = useCallback(async () => {
    if (roomsLoaded) return;
    try {
      const [roomList, bookingList] = await Promise.all([
        window.api.pos.getRooms().catch(() => []),
        window.api.pos.getBookings().catch(() => [])
      ]);
      // These IPC rows are expected producer views; cached rows are not runtime-validated here.
      setRooms(/** @type {PosRoomExpectedView[]} */ (roomList || []));
      setBookings(/** @type {PosBookingExpectedView[]} */ (bookingList || []));
      setRoomsLoaded(true);
    } catch (e) {
      console.error('Failed to load room data:', e);
    }
  }, [roomsLoaded]);

  const loadEventData = useCallback(async () => {
    if (eventsLoaded) return;
    try {
      const rows = await window.api.pos.getEvents().catch(() => []);
      // These IPC rows are expected producer views; cached rows are not runtime-validated here.
      setEvents(/** @type {PosEventExpectedView[]} */ (rows || []));
      setEventsLoaded(true);
    } catch (e) {
      console.error('Failed to load event data:', e);
    }
  }, [eventsLoaded]);

  useEffect(() => { loadCoreData(); }, [loadCoreData]);

  useEffect(() => { menuItemsRef.current = terminalMenuItems; }, [terminalMenuItems]);
  useEffect(() => { selectedOutletRef.current = selectedOutlet; }, [selectedOutlet]);
  useEffect(() => { outletsRef.current = outlets; }, [outlets]);
  useEffect(() => { inventoryItemsRef.current = inventoryItems; }, [inventoryItems]);
  useEffect(() => {
    setTaxRate(taxEnabled ? String(settings?.vat_rate || '') : '');
  }, [taxEnabled, settings?.vat_rate]);

  useEffect(() => {
    // The decoder is initialized synchronously above and is never reset to null.
    const decoder = /** @type {ReturnType<typeof createBarcodeScannerDecoder>} */ (barcodeDecoderRef.current);
    const clearIdleTimer = () => {
      if (barcodeIdleTimerRef.current) {
        window.clearTimeout(barcodeIdleTimerRef.current);
        barcodeIdleTimerRef.current = null;
      }
    };
    /** @param {BarcodeScanExpectedView|null|undefined} result */
    const showScan = (result) => {
      const code = normalizeBarcode(result?.barcode || '');
      if (!code) return;
      const currentInventoryMap = /** @type {PosInventoryLookupExpectedView} */ (new Map((inventoryItemsRef.current || []).map((item) => [item.id, item])));
      const matches = (menuItemsRef.current || []).filter((item) => String(item.barcode || '').trim() === code);
      /** @param {PosMenuItemExpectedView} item */
      const itemOutlet = (item) => item.outlet_id || currentInventoryMap.get(item.inventory_item_id)?.outlet_id || null;
      const eligible = matches.filter((item) => !itemOutlet(item) || itemOutlet(item) === selectedOutletRef.current?.id);
      const available = eligible.filter((item) => item.is_available !== false);
      let message = '';
      if (!selectedOutletRef.current?.id) message = 'Select an outlet before scanning a product.';
      else if (matches.length === 0) message = `Barcode not found: ${code}`;
      else if (eligible.length === 0) {
        const foundOutletId = itemOutlet(matches[0]);
        const outletName = (outletsRef.current || []).find((o) => o.id === foundOutletId)?.name || 'another outlet';
        message = `This barcode belongs to ${outletName}`;
      } else if (available.length > 1) message = 'Two active products share this barcode. Manager setup is required.';
      else if (!available[0] || !isOrderableMenuItem(available[0], currentInventoryMap)) message = `${(available[0] || eligible[0]).name} is sold out`;
      if (message) {
        setBarcodeFlash({ ok: false, message });
      } else {
        addToCart(available[0]);
        setBarcodeFlash({ ok: true, message: `${available[0].name} added` });
      }
      window.setTimeout(() => setBarcodeFlash(null), 2500);
    };
    /** @param {KeyboardEvent} event */
    const handleKeyDown = (event) => {
      if (isScannerEditableTarget(event.target, searchRef.current)) return;
      const outcome = /** @type {BarcodeScannerOutcomeExpectedView} */ (decoder.consumeKey(event));
      if (outcome.type === 'buffered') {
        if (event.key?.length === 1) event.preventDefault();
        clearIdleTimer();
        // This decoder is constructed without config, so its source-backed default remains numeric.
        barcodeIdleTimerRef.current = window.setTimeout(() => {
          const idleResult = decoder.flush('idle');
          if (idleResult.type === 'completed') showScan(idleResult.result);
        }, /** @type {number} */ (decoder.getOptions().idleCompleteMs));
      } else if (outcome.type === 'completed') {
        event.preventDefault();
        event.stopPropagation();
        clearIdleTimer();
        if (outcome.result.success) showScan(outcome.result);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      clearIdleTimer();
      decoder.reset();
    };
  }, [inventoryItems]);

  // Load rooms when customer type switches to 'room'
  useEffect(() => {
    if (customerType === 'room' && !roomsLoaded) loadRoomData();
    if (customerType === 'event' && !eventsLoaded) loadEventData();
  }, [customerType, roomsLoaded, eventsLoaded, loadRoomData, loadEventData]);

  const categories = useMemo(() => {
    const cats = [...new Set(terminalMenuItems.filter(itemMatchesOutlet).map((i) => i.category || 'Other'))];
    return ['All', ...cats];
  }, [terminalMenuItems, itemMatchesOutlet]);

  useEffect(() => {
    if (!categories.includes(activeCategory)) setActiveCategory('All');
  }, [activeCategory, categories]);

  const filteredItems = useMemo(() => {
    let items = terminalMenuItems.filter((i) => i.is_available !== false);
    items = items.filter(itemMatchesOutlet);
    if (search) {
      const q = search.toLowerCase();
      items = items.filter((i) =>
        String(i.name || '').toLowerCase().includes(q) ||
        String(i.barcode || '').toLowerCase().includes(q)
      );
    }
    if (activeCategory !== 'All') items = items.filter((i) => (i.category || 'Other') === activeCategory);
    return items;
  }, [terminalMenuItems, itemMatchesOutlet, search, activeCategory]);

  /** @param {string} outletId */
  const handleOutletChange = (outletId) => {
    const nextOutlet = outletById.get(outletId) || null;
    if ((selectedOutlet?.id || '') === (nextOutlet?.id || '')) return;
    if (cart.length > 0) {
      setError('Clear the current cart before switching outlets.');
      return;
    }
    setSelectedOutlet(nextOutlet);
    setCurrentShift(nextOutlet
      ? openShifts.find((shift) => shift.outlet_id === nextOutlet.id) || null
      : null);
    setError('');
  };

  // ── Cart Operations ────────────────────────────────────────────────────────
  /** @param {PosMenuItemExpectedView} item */
  const addToCart = (item) => {
    if (!isOrderableMenuItem(item, inventoryById)) {
      setError(`${item.name} is sold out on the latest synced stock.`);
      return;
    }
    const itemOutletId = getEffectiveItemOutletId(item);
    if (selectedOutlet?.id && itemOutletId && itemOutletId !== selectedOutlet.id) {
      const outletName = outletById.get(itemOutletId)?.name || 'another outlet';
      setError(`${item.name} belongs to ${outletName}. Clear the cart and switch outlets first.`);
      return;
    }
    if (!selectedOutlet?.id && itemOutletId) {
      const nextOutlet = outletById.get(itemOutletId);
      if (nextOutlet) setSelectedOutlet(nextOutlet);
    }
    const itemKey = `menu:${item.id}`;
    setCart((prev) => {
      const existing = prev.find((c) => c._cart_key === itemKey || (!c._cart_key && c.menu_item_id === item.id));
      const candidate = existing
        ? prev.map((c) => (c._cart_key === itemKey || (!c._cart_key && c.menu_item_id === item.id)) ? { ...c, quantity: c.quantity + 1 } : c)
        : [...prev, {
        _cart_key: itemKey, menu_item_id: item.id, inventory_item_id: item.inventory_item_id || null,
        depletion_qty: item.depletion_qty || 1, item_name: item.name, category: item.category || 'Other',
        quantity: 1, unit_price: item.price || 0, modifiers: [], item_notes: null
      }];
      if (item.inventory_item_id) {
        const usage = buildOrderStockUsage(candidate);
        const availableStock = normalizeStockValue(inventoryById.get(item.inventory_item_id)?.current_stock);
        if ((usage.get(item.inventory_item_id) || 0) > availableStock) {
          const availableUnits = getInventoryAvailableUnits(inventoryById, item.inventory_item_id, item.depletion_qty);
          setError(availableStock <= 0 ? `${item.name} is sold out.` : `Only ${availableUnits} sale unit(s) of ${item.name} are left.`);
          return prev;
        }
      }
      setError('');
      return candidate;
    });
  };

  /** @param {number} idx @param {number} delta */
  const updateCartQty = (idx, delta) => {
    setCart((prev) => {
      const next = [...prev];
      const qty = (next[idx].quantity || 0) + delta;
      if (qty <= 0) next.splice(idx, 1); else next[idx] = { ...next[idx], quantity: qty };
      if (delta > 0 && next[idx]?.inventory_item_id) {
        const usage = buildOrderStockUsage(next);
        const availableStock = normalizeStockValue(inventoryById.get(next[idx].inventory_item_id)?.current_stock);
        if ((usage.get(next[idx].inventory_item_id) || 0) > availableStock) {
          const availableUnits = getInventoryAvailableUnits(inventoryById, next[idx].inventory_item_id, next[idx].depletion_qty);
          setError(`Only ${availableUnits} sale unit(s) of ${next[idx].item_name} are left.`);
          return prev;
        }
      }
      setError('');
      return next;
    });
  };

  /** @param {number} idx */
  const removeFromCart = (idx) => setCart((prev) => prev.filter((_, i) => i !== idx));

  // ── Modifier Handling ──────────────────────────────────────────────────────
  const openModifiers = (idx) => {
    setModifierTargetIdx(idx);
    setModifierSelections(cart[idx]?.modifiers || []);
    setShowModifiers(true);
  };

  const applyModifiers = () => {
    if (modifierTargetIdx === null) return;
    setCart((prev) => prev.map((c, i) => i === modifierTargetIdx ? { ...c, modifiers: modifierSelections } : c));
    setShowModifiers(false);
  };

  // ── Promotions ─────────────────────────────────────────────────────────────
  const applicablePromo = useMemo(() => {
    if (!promotions.length || !cart.length) return null;
    for (const promo of promotions) {
      if (!promo || promo.active === false || promo.enabled === false) continue;
      if (promo.applies_to_category && promo.applies_to_category !== 'All') {
        const hasMatching = cartForTotals.some((c) => (c.category || 'Other') === promo.applies_to_category);
        if (!hasMatching) continue;
      }
      return promo;
    }
    return null;
  }, [promotions, cartForTotals]);

  // ── Totals ─────────────────────────────────────────────────────────────────
  const cartTotals = useMemo(() => {
    let discount = Number(discountValue) || 0;
    if (appliedPromo && applicablePromo && applicablePromo === appliedPromo) {
      const promoValue = Number(applicablePromo.discount_value) || 0;
      if (applicablePromo.discount_type === 'percent') {
        const sub = cartForTotals.reduce((s, c) => s + c.quantity * c.unit_price, 0);
        discount += sub * promoValue / 100;
      } else {
        discount += promoValue;
      }
    }
    return buildPosTotals(cartForTotals, {
      discount_total: discount,
      tax_rate: taxEnabled ? Number(taxRate) || 0 : 0,
      tip_total: canUseTips ? Number(tipAmount) || 0 : 0
    });
  }, [cartForTotals, discountValue, taxEnabled, taxRate, tipAmount, canUseTips, appliedPromo, applicablePromo]);

  const effectivePaymentMethod = customerType === 'room' || customerType === 'event'
    ? 'folio'
    : paymentMode === 'split'
      ? 'split'
      : paymentMethod;

  const paymentBreakdown = useMemo(() => {
    if (customerType === 'room' || customerType === 'event') {
      return [{ method: 'folio', amount: cartTotals.total, reference: null }];
    }
    if (paymentMode !== 'split') {
      return [{ method: paymentMethod, amount: cartTotals.total, reference: paymentReference || null }];
    }
    return splitPayments
      .map((row) => ({
        method: row.method || 'cash',
        amount: money(row.amount),
        reference: row.reference || null
      }))
      .filter((row) => row.amount !== 0);
  }, [customerType, paymentMode, paymentMethod, paymentReference, splitPayments, cartTotals.total]);

  const paymentTotal = useMemo(
    () => paymentBreakdown.reduce((sum, row) => money(sum + Number(row.amount || 0)), 0),
    [paymentBreakdown]
  );
  const paymentBalance = money(cartTotals.total - paymentTotal);

  /** @param {number} idx @param {Partial<PosSplitPaymentExpectedView>} patch */
  const updateSplitPayment = (idx, patch) => {
    setSplitPayments((prev) => prev.map((row, i) => i === idx ? { ...row, ...patch } : row));
  };

  const addSplitPayment = () => {
    setSplitPayments((prev) => [...prev, { method: 'cash', amount: Math.max(0, paymentBalance).toFixed(2), reference: '' }].slice(0, 6));
  };

  /** @param {number} idx */
  const removeSplitPayment = (idx) => {
    setSplitPayments((prev) => prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx));
  };

  const handleSendTerminalTotal = async () => {
    setTerminalSending(true);
    setTerminalMessage('');
    try {
      const hw = await window.api.pos.getHardwareSettings().catch(() => ({}));
      // Trusted reservation (Main journal v2): stable request/checkout/
      // planned-operation identity for this submit attempt, claimed in
      // Main before dispatch so a duplicate send cannot charge twice and
      // a crash recovers the original attempt here.
      const terminalRequestId = submitIntentRef.current.intentId || createIntentId();
      submitIntentRef.current.intentId = terminalRequestId;
      const result = await window.api.pos.sendPaymentTerminalTotal({
        settings: hw,
        amount: cartTotals.total,
        currency: settings?.currency_code || 'BWP',
        reference: terminalRequestId,
        request_id: terminalRequestId,
        checkout_id: terminalRequestId,
        planned_operation_id: terminalRequestId,
        operator_id: selectedStaff?.id || null,
        outlet_id: selectedOutlet?.id || null,
        metadata: {
          cashier_id: selectedStaff?.id || null,
          outlet_id: selectedOutlet?.id || null,
          service_mode: serviceMode
        }
      });
      if (result?.success) {
        const ref = result.approval_code || result.reference || '';
        if (ref) setPaymentReference(ref);
        setTerminalMessage(result.message || 'Payment approved by terminal.');
      } else {
        setTerminalMessage(result?.error || 'Terminal did not approve the payment.');
      }
    } catch (e) {
      setTerminalMessage(e?.message || 'Could not reach the payment terminal.');
    } finally {
      setTerminalSending(false);
    }
  };

  useEffect(() => {
    const version = ++displayPreviewVersionRef.current;
    const items = cartForTotals.map((item) => ({
      item_name: item.item_name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      modifiers: item.modifiers || []
    }));
    const timer = setTimeout(() => {
      void (async () => {
        let authority = null;
        try { authority = await window.api.barLocal.getStatus(); } catch { /* Do not guess the active data authority. */ }
        if (version !== displayPreviewVersionRef.current) return;
        if (authority?.authority_mode === 'bar_local') {
          await window.api.barLocal.writeCustomerDisplay({
            items,
            table_name: tableName || null,
            staff_name: selectedStaff?.name || null
          });
          return;
        }
        // A Bar-only business never sends a preview to the cloud IPC path.
        // Restaurant/Lodge keeps its established cloud display workflow.
        if (authority?.authority_mode === 'cloud' && !barOnly) {
          await window.api.pos.updateCustomerDisplay({
            items,
            totals: cartTotals,
            currency,
            service_mode: serviceMode,
            table_name: tableName || null,
            updated_at: new Date().toISOString()
          });
        }
      })().catch(() => {});
    }, 250);
    return () => {
      clearTimeout(timer);
      if (displayPreviewVersionRef.current === version) displayPreviewVersionRef.current += 1;
    };
  }, [barOnly, cartForTotals, cartTotals, currency, selectedStaff?.name, serviceMode, tableName]);

  // ── Submit Order ───────────────────────────────────────────────────────────
  const handleSubmitOrder = async () => {
    if (!selectedStaff) { setError('Select a cashier/operator first.'); return; }
    if (cart.length === 0) { setError('Add items to the cart first.'); return; }
    if (barOnly && !canUseTips && Number(tipAmount || 0) !== 0) {
      setError('Tip tender is not included in the current Bar POS package.');
      return;
    }
    if (customerType === 'room' && !selectedRoom) { setError('Select a room for folio charge.'); return; }
    if (customerType === 'event' && !selectedEventId) { setError('Select an event for folio charge.'); return; }
    if (orderStockIssues.length > 0) {
      setError(`${orderStockIssues[0].itemName} no longer has enough synced stock for this order.`);
      return;
    }
    if (!['room', 'event'].includes(customerType) && paymentMode === 'split' && Math.abs(paymentBalance) > 0.01) {
      setError(`Split payments must match the total. Balance: ${currency} ${fmt(paymentBalance)}`);
      return;
    }
    const missingProviderReferences = paymentBreakdown.filter((row) => {
      const method = String(row?.method || '').trim().toLowerCase();
      const reference = String(row?.reference || '').trim();
      return ['card', 'mobile_money'].includes(method) && (!reference || reference.length > 120);
    });
    if (missingProviderReferences.length > 0) {
      const labels = [...new Set(missingProviderReferences.map((row) => String(row.method).toLowerCase() === 'mobile_money' ? 'mobile money' : 'card'))];
      setError(`Enter the ${labels.join(' and ')} transaction or approval reference before recording payment.`);
      return;
    }

    // Offline folio guard
    if (customerType === 'room' && paymentMethod === 'folio' && !isOnline) {
      const activeBooking = bookings.find((b) => b.room_id === selectedRoom && b.status !== 'cancelled');
      if (!activeBooking) {
        setError('Room folio charge requires an active booking cached locally. Go online first or sync bookings.');
        return;
      }
    }
    if (customerType === 'event' && !isOnline) {
      const activeEvent = events.find((event) => event.id === selectedEventId && !['cancelled', 'completed'].includes(String(event.status || '').toLowerCase()));
      if (!activeEvent) {
        setError('Event folio charge requires an active event cached locally. Go online first or sync events.');
        return;
      }
    }

    setError('');
    setSubmitting(true);
    try {
      const submitSignature = buildSubmitSignature({
        cart: cartForTotals,
        customerType,
        selectedRoom,
        selectedEventId,
        walkInName,
        paymentMethod: effectivePaymentMethod,
        paymentBreakdown,
        outletId: selectedOutlet?.id || null,
        totals: cartTotals,
        serviceMode,
        tableName
      });
      if (submitIntentRef.current.signature !== submitSignature || !submitIntentRef.current.intentId) {
        submitIntentRef.current = { signature: submitSignature, intentId: createIntentId() };
      }
      const submitIntentId = submitIntentRef.current.intentId;
      const bookingId = customerType === 'room' && selectedRoom
        ? bookings.find((b) => b.room_id === selectedRoom && ['confirmed', 'checked_in'].includes(String(b.status || '').toLowerCase()))?.id || null
        : null;

      if (customerType === 'room' && paymentMethod === 'folio' && !bookingId) {
        setError('No active booking found for this room. Cannot charge to folio.');
        setSubmitting(false);
        return;
      }

      // The main handler returns its local queued-result envelope or the RPC result after checking success; this expected view does not validate RPC JSON.
      const result = /** @type {CreateOrderResultExpectedView} */ (await window.api.pos.createOrder({
        id: submitIntentId,
        submit_intent_id: submitIntentId,
        items: cartForTotals,
        payment_method: effectivePaymentMethod,
        payment_breakdown: paymentBreakdown,
        walk_in_name: customerType === 'walkin' ? walkInName : null,
        room_id: customerType === 'room' ? selectedRoom : null,
        booking_id: bookingId,
        event_booking_id: customerType === 'event' ? selectedEventId : null,
        notes: orderNotes,
        discount_total: Number(discountValue) || 0,
        tax_rate: taxEnabled ? Number(taxRate) || 0 : 0,
        tax_total: taxEnabled ? cartTotals.tax_total : 0,
        tip_total: Number(tipAmount) || 0,
        service_mode: serviceMode,
        table_name: tableName || null,
        outlet_id: selectedOutlet?.id || null,
        waiter_name: selectedWaiter?.name || null,
        cashier_id: selectedStaff.id,
        cashier_name: selectedStaff.name || selectedStaff.email,
        shift_id: currentShift?.id || null,
        promotion_id: appliedPromo?.id || null,
        manual_discount: !appliedPromo && Number(discountValue || 0) > 0
          ? { type: 'amount', value: Number(discountValue), reason: discountReason || 'Manual discount' }
          : null,
        created_at_client: new Date().toISOString()
      }));

      if (result?.success) {
        const authoritativeItems = result.offline
          ? cartForTotals
          : (Array.isArray(result.items) ? result.items : cartForTotals);
        const orderData = {
          id: result.id || submitIntentId,
          total: result.offline ? cartTotals.total : (Number.isFinite(Number(result.total)) ? Number(result.total) : null),
          gross_total: result.offline ? cartTotals.gross_total : (Number.isFinite(Number(result.gross_total)) ? Number(result.gross_total) : null),
          discount_total: result.offline ? cartTotals.discount_total : (Number.isFinite(Number(result.discount_total)) ? Number(result.discount_total) : null),
          tax_rate: result.offline ? cartTotals.tax_rate : (Number.isFinite(Number(result.tax_rate)) ? Number(result.tax_rate) : null),
          tax_total: result.offline ? cartTotals.tax_total : (Number.isFinite(Number(result.tax_total)) ? Number(result.tax_total) : null),
          tip_total: result.offline ? cartTotals.tip_total : (Number.isFinite(Number(result.tip_total)) ? Number(result.tip_total) : null),
          status: result.offline ? 'pending' : 'completed', created_at: new Date().toISOString(),
          payment_method: result.offline ? (result.payment_method || effectivePaymentMethod) : (result.payment_method ?? null),
          payment_breakdown: result.offline ? (result.payment_breakdown || paymentBreakdown) : (result.payment_breakdown ?? null),
          walk_in_name: customerType === 'walkin' ? walkInName : null,
          table_name: tableName || null, waiter_name: selectedWaiter?.name || null,
          cashier_name: selectedStaff.name || selectedStaff.email,
          pos_order_items: authoritativeItems.map((item, idx) => ({
            id: `local-${idx}`,
            ...item,
            subtotal: item.subtotal ?? item.net_subtotal ?? item.gross_subtotal ?? null
          })),
          _pending_sync: result.offline || false
        };
        submitIntentRef.current = { signature: null, intentId: null };
        setLastOrder(orderData);
        setShowReceipt(true);
        setCart([]); setWalkInName(''); setSelectedRoom(''); setOrderNotes('');
        setDiscountValue(''); setDiscountReason(''); setTipAmount(''); setPaymentReference('');
        setSplitPayments([{ method: 'cash', amount: '', reference: '' }]);
        setPaymentMode('single');
        setAppliedPromo(null);
      }
    } catch (err) {
      setError(sanitizePosError((/** @type {{message?: unknown}|null|undefined} */ (err))?.message));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return (
    <div className="flex h-full min-h-[520px] bg-slate-100">
      <div className="flex flex-1 flex-col border-r border-slate-200 bg-white p-4 space-y-4">
        <div className="flex gap-3">
          <div className="h-11 w-32 animate-pulse rounded-lg bg-slate-200" />
          <div className="h-11 w-32 animate-pulse rounded-lg bg-slate-200" />
        </div>
        <div className="h-12 w-full animate-pulse rounded-lg bg-slate-200" />
        <div className="flex gap-2">
          {[1,2,3,4].map((i) => <div key={i} className="h-11 w-20 animate-pulse rounded-lg bg-slate-200" />)}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 flex-1">
          {[1,2,3,4,5,6,7,8].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-lg bg-slate-200" />
          ))}
        </div>
      </div>
      <div className="w-[440px] bg-slate-50 p-4 space-y-3">
        <div className="h-12 w-full animate-pulse rounded-lg bg-slate-200" />
        {[1,2,3].map((i) => <div key={i} className="h-20 w-full animate-pulse rounded-lg bg-slate-200" />)}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-[520px] bg-slate-100 overflow-hidden">
      {/* Menu Panel */}
      <div className="flex flex-1 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
          <select value={selectedOutlet?.id || ''} onChange={(e) => handleOutletChange(e.target.value)} className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold">
            <option value="">{outlets.length === 0 ? 'No outlets' : 'All outlets'}</option>
            {allowedOutlets.map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
          <span className="hidden rounded-full bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-500 xl:inline-flex">
            {filteredItems.length} shown
          </span>
          <select value={selectedStaff?.id || ''} onChange={(e) => {
            const s = posStaff.find((x) => x.id === e.target.value);
            setSelectedStaff(s || null);
          }} className="min-h-11 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold">
            <option value="">Select cashier...</option>
            {posStaff.map((s) => (
              <option key={s.id} value={s.id}>{s.name || s.email}</option>
            ))}
          </select>
          {currentShift && (
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-700">Shift Open</span>
          )}
        </div>
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400" />
            <input ref={searchRef} type="text" value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const code = normalizeBarcode(search);
                if (!code) return;
                const currentInventoryMap = /** @type {PosInventoryLookupExpectedView} */ (new Map((inventoryItemsRef.current || []).map((item) => [item.id, item])));
                const matches = (menuItemsRef.current || []).filter((item) => String(item.barcode || '').trim() === code);
                /** @param {PosMenuItemExpectedView} item */
                const itemOutlet = (item) => item.outlet_id || currentInventoryMap.get(item.inventory_item_id)?.outlet_id || null;
                const eligible = matches.filter((item) => !itemOutlet(item) || itemOutlet(item) === selectedOutletRef.current?.id);
                const available = eligible.filter((item) => item.is_available !== false);
                if (!selectedOutletRef.current?.id) setBarcodeFlash({ ok: false, message: 'Select an outlet before scanning a product.' });
                else if (matches.length === 0) setBarcodeFlash({ ok: false, message: `Barcode not found: ${code}` });
                else if (eligible.length === 0) setBarcodeFlash({ ok: false, message: 'This barcode belongs to another outlet.' });
                else if (available.length !== 1) setBarcodeFlash({ ok: false, message: 'Barcode is unavailable or duplicated. Manager setup is required.' });
                else if (!isOrderableMenuItem(available[0], currentInventoryMap)) setBarcodeFlash({ ok: false, message: `${available[0].name} is sold out` });
                else {
                  addToCart(available[0]);
                  setSearch('');
                  setBarcodeFlash({ ok: true, message: `${available[0].name} added` });
                }
                window.setTimeout(() => setBarcodeFlash(null), 2500);
              }}
              placeholder="Search items or scan barcode..."
              className="min-h-12 w-full rounded-lg border border-slate-200 bg-slate-50 py-3 pl-12 pr-4 text-base focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
          </div>
          {barcodeFlash && (
            <div className={`rounded-lg px-3 py-2 text-xs font-bold ${barcodeFlash.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
              {barcodeFlash.message}
            </div>
          )}
        </div>
        <div className="relative border-b border-slate-100">
          <div className="touch-scroll-x flex gap-2 overflow-x-auto px-4 py-3 scrollbar-hide" style={{ scrollbarWidth: 'none' }}>
            {categories.map((cat) => (
              <button key={cat} onClick={() => setActiveCategory(cat)}
                className={`min-h-11 whitespace-nowrap rounded-lg px-4 text-sm font-semibold transition-colors ${activeCategory === cat ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
                {cat}
              </button>
            ))}
          </div>
          <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-white to-transparent" />
        </div>
        <div className="touch-scroll-y flex-1 overflow-y-auto p-4">
          {filteredItems.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              {menuItems.length > 0 ? (
                <p className="text-sm text-slate-400">No items available for the selected outlet/category.</p>
              ) : unlinkedInventoryItems.length > 0 ? (
                <p className="text-sm text-amber-600 font-medium">
                  {unlinkedInventoryItems.length} inventory item(s) need to be linked to the published POS menu before they can be sold.
                </p>
              ) : (
                <p className="text-sm text-slate-400">No items found. Add menu items in Menu Management.</p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {filteredItems.map((item) => {
                const availableUnits = getInventoryAvailableUnits(inventoryById, item.inventory_item_id, item.depletion_qty);
                const soldOut = !isOrderableMenuItem(item, inventoryById);
                return (
                  <button key={item.id} onClick={() => addToCart(item)} disabled={soldOut}
                    className={`flex min-h-[116px] flex-col items-start rounded-lg border border-slate-200 bg-white p-4 text-left shadow-sm transition-all active:scale-[0.99] ${soldOut ? 'cursor-not-allowed opacity-60' : 'hover:border-emerald-300 hover:shadow-md'}`}>
                    <span className="text-base font-bold leading-snug text-slate-800 line-clamp-2">{item.name}</span>
                    <span className="mt-2 text-xs font-semibold uppercase text-slate-400">{item.category || 'Other'}</span>
                    {item.inventory_item_id && (
                      <span className={`mt-1 text-xs font-bold ${soldOut ? 'text-red-600' : availableUnits <= 3 ? 'text-amber-600' : 'text-slate-400'}`}>
                        {soldOut ? 'Sold out' : `${availableUnits} left`}
                      </span>
                    )}
                    <span className="mt-auto pt-3 text-lg font-black text-emerald-700">{currency} {fmt(item.price)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Cart Panel */}
      <div className="flex min-h-0 w-[440px] flex-col bg-slate-50">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-emerald-600" />
            <span className="font-bold text-slate-800">Order ({cart.length})</span>
          </div>
          {cart.length > 0 && <button onClick={() => setCart([])} className="min-h-10 rounded-lg px-3 text-xs font-semibold text-red-400 hover:bg-red-50 hover:text-red-600 transition-colors">Clear All</button>}
        </div>
        <div className="touch-scroll-y min-h-[220px] flex-1 overflow-y-auto">
          <div className="px-4 py-3">
          {cart.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">No items in cart</p>
          ) : (
            <div className="space-y-3">
              {cart.map((item, idx) => (
                <div key={idx} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-base font-bold text-slate-800">{item.item_name}</p>
                      <p className="text-xs text-slate-500">{currency} {fmt(lineUnitPrice(item))} ea</p>
                        {(item.modifiers || []).length > 0 && (
                        <p className="mt-1 text-xs font-medium text-amber-700">{(item.modifiers || []).map((m) => `${m.name}${Number(m.price || 0) ? ` +${currency} ${fmt(m.price)}` : ''}`).join(', ')}</p>
                      )}
                    </div>
                    <button onClick={() => removeFromCart(idx)} className="flex h-8 w-8 items-center justify-center rounded-md text-slate-300 hover:bg-red-50 hover:text-red-500 transition-colors"><X className="h-4 w-4" /></button>
                  </div>
                  <div className="mt-3 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button onClick={() => updateCartQty(idx, -1)} className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"><Minus className="h-5 w-5" /></button>
                      <span className="w-10 text-center text-lg font-black">{item.quantity}</span>
                      <button onClick={() => updateCartQty(idx, 1)} className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200"><Plus className="h-5 w-5" /></button>
                      {modifierGroups.length > 0 && (
                        <button onClick={() => openModifiers(idx)} className="flex h-11 w-11 items-center justify-center rounded-lg bg-amber-100 text-amber-700 hover:bg-amber-200" title="Add modifiers"><Package className="h-5 w-5" /></button>
                      )}
                    </div>
                    <span className="text-base font-black text-slate-800">{currency} {fmt(item.quantity * lineUnitPrice(item))}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          </div>

        {/* Order Config - scrolls with items */}
        <div className="touch-scroll-y max-h-[46vh] overflow-y-auto border-t border-slate-200 bg-white px-4 py-3 space-y-2">
          <div className="flex gap-2">
            <select value={barOnly ? 'walkin' : customerType} onChange={(e) => setCustomerType(e.target.value)} className="min-h-11 flex-1 rounded-lg border border-slate-200 px-3 text-sm font-semibold">
              <option value="walkin">Walk-in</option>
              {!barOnly && <option value="room">Room Folio</option>}
              {!barOnly && <option value="event">Event Folio</option>}
            </select>
            <select value={serviceMode} onChange={(e) => setServiceMode(e.target.value)} className="min-h-11 flex-1 rounded-lg border border-slate-200 px-3 text-sm font-semibold">
              <option value="takeaway">Takeaway</option>
              <option value="table">Table</option>
              {!barOnly && <option value="room">Room Service</option>}
            </select>
          </div>
          <button
            type="button"
            onClick={() => setDetailsExpanded((value) => !value)}
            className="flex min-h-10 w-full items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-bold text-slate-700 hover:bg-slate-100"
          >
            <span>Order details</span>
            <span className="text-xs text-slate-400">
              {detailsExpanded ? 'Hide' : [walkInName, orderNotes, discountValue && `Discount ${currency} ${discountValue}`, canUseTips && tipAmount && `Tip ${currency} ${tipAmount}`].filter(Boolean).join(' · ') || 'Add notes, guest, discount'}
            </span>
          </button>
          {detailsExpanded && customerType === 'walkin' && (
            <input type="text" value={walkInName} onChange={(e) => setWalkInName(e.target.value)} placeholder="Guest name (optional)" className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
          )}
          {!barOnly && customerType === 'room' && (
            <select value={selectedRoom} onChange={(e) => setSelectedRoom(e.target.value)} className="min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm">
              <option value="">Select room...</option>
              {rooms.map((room) => {
                const booking = bookings.find((b) => b.room_id === room.id && ['confirmed', 'checked_in'].includes(String(b.status || '').toLowerCase()));
                return <option key={room.id} value={room.id}>{room.name || room.number || room.id}{booking ? ` (${booking.guest_name})` : ''}</option>;
              })}
            </select>
          )}
          {!barOnly && customerType === 'event' && (
            <select value={selectedEventId} onChange={(e) => setSelectedEventId(e.target.value)} className="min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm">
              <option value="">Select event...</option>
              {events.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.event_name || event.client_name || 'Event'} — {event.booking_date} {event.start_time || ''}
                </option>
              ))}
            </select>
          )}
          {detailsExpanded && serviceMode === 'table' && (
            <input type="text" value={tableName} onChange={(e) => setTableName(e.target.value)} placeholder="Table name/number" className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />
          )}
          {/* Waiter Selection */}
          {detailsExpanded && serviceMode === 'table' && waiters.length > 0 && (
            <select value={selectedWaiter?.id || ''} onChange={(e) => { const w = waiters.find((x) => x.id === e.target.value); setSelectedWaiter(w || null); }}
              className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm">
              <option value="">Select waiter...</option>
              {waiters.map((w) => <option key={w.id} value={w.id}>{w.name || w.email}</option>)}
            </select>
          )}
          {detailsExpanded && <input type="text" value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} placeholder="Order notes..." className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" />}
          {detailsExpanded && <div className={`grid gap-2 ${taxEnabled ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div>
              <label className="text-xs font-semibold text-slate-500">Discount ({currency})</label>
              <input type="number" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} placeholder="0" className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" min="0" />
            </div>
            {taxEnabled && (
              <div>
                <label className="text-xs font-semibold text-slate-500">Tax/VAT Rate (%)</label>
                <input type="number" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} placeholder="0" className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" min="0" max="100" />
              </div>
            )}
          </div>}
          {detailsExpanded && canUseTips && <div>
            <label className="text-xs font-semibold text-slate-500">Tip ({currency})</label>
            <input type="number" value={tipAmount} onChange={(e) => setTipAmount(e.target.value)} placeholder="0" className="min-h-10 w-full rounded-lg border border-slate-200 px-3 text-sm" min="0" />
          </div>}
          {applicablePromo && (
            <button onClick={() => setAppliedPromo(appliedPromo ? null : applicablePromo)}
              className={`min-h-11 w-full rounded-lg border px-3 text-sm font-semibold ${appliedPromo ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-amber-300 bg-amber-50 text-amber-700'}`}>
              <Percent className="mr-1 inline h-3 w-3" /> {appliedPromo ? 'Remove' : 'Apply'} Promo: {applicablePromo.name || 'Discount'}
            </button>
          )}
        </div>
        </div>

        {/* Totals & Payment - Fixed at bottom */}
        <div className="shrink-0 space-y-3 border-t border-slate-200 bg-white px-4 py-3">
          {Number(cartTotals.discount_total) > 0 && (
            <div className="flex justify-between text-xs text-emerald-600"><span>Discount</span><span>-{currency} {fmt(cartTotals.discount_total)}</span></div>
          )}
          {taxEnabled && Number(cartTotals.tax_total) > 0 && (
            <div className="flex justify-between text-xs text-slate-500"><span>Tax ({cartTotals.tax_rate}%)</span><span>{currency} {fmt(cartTotals.tax_total)}</span></div>
          )}
          {canUseTips && Number(cartTotals.tip_total) > 0 && (
            <div className="flex justify-between text-xs text-slate-500"><span>Tip</span><span>{currency} {fmt(cartTotals.tip_total)}</span></div>
          )}
          <div className="flex justify-between border-t border-slate-200 pt-2">
            <span className="text-base font-bold text-slate-800">Total</span>
            <span className="text-2xl font-black text-emerald-700">{currency} {fmt(cartTotals.total)}</span>
          </div>
          {!['room', 'event'].includes(customerType) && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setPaymentMode('single')}
                  className={`min-h-11 rounded-lg border px-3 text-sm font-bold ${paymentMode === 'single' ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                  Single
                </button>
                <button onClick={() => setPaymentMode('split')}
                  className={`min-h-11 rounded-lg border px-3 text-sm font-bold ${paymentMode === 'split' ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                  Split
                </button>
              </div>
              {paymentMode === 'single' ? (
                <>
                  <div className="grid grid-cols-3 gap-1.5">
                    {QUICK_PAYMENT_METHODS.map((m) => (
                      <button key={m.value} onClick={() => setPaymentMethod(m.value)}
                        className={`min-h-12 rounded-lg border px-2 py-2 text-[11px] font-bold transition-all ${paymentMethod === m.value ? 'border-emerald-600 bg-emerald-50 text-emerald-700 shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}>
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {(paymentMethod === 'card' || paymentMethod === 'bank_transfer' || paymentMethod === 'other') && (
                    <input type="text" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder="Reference / approval code" className="min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm" />
                  )}
                  {paymentMethod === 'card' && (
                    <div className="space-y-1">
                      <button onClick={handleSendTerminalTotal} disabled={terminalSending || cart.length === 0}
                        className="min-h-11 w-full rounded-lg border border-blue-200 bg-blue-50 px-3 text-sm font-bold text-blue-700 hover:bg-blue-100 disabled:opacity-50">
                        {terminalSending ? 'Sending to terminal...' : 'Send Total to Card Terminal'}
                      </button>
                      {terminalMessage && <p className="text-xs font-medium text-slate-500">{terminalMessage}</p>}
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                  {splitPayments.map((row, idx) => (
                    <div key={idx} className="grid grid-cols-[1fr_96px_40px] gap-2">
                      <select value={row.method} onChange={(e) => updateSplitPayment(idx, { method: e.target.value })}
                        className="min-h-11 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold">
                        {QUICK_PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                      </select>
                      <input type="number" value={row.amount} onChange={(e) => updateSplitPayment(idx, { amount: e.target.value })}
                        className="min-h-11 rounded-lg border border-slate-200 bg-white px-2 text-sm font-bold" placeholder="0.00" min="0" />
                      <button onClick={() => removeSplitPayment(idx)} className="flex h-11 w-10 items-center justify-center rounded-lg bg-white text-slate-400 hover:bg-red-50 hover:text-red-600">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2">
                    <button onClick={addSplitPayment} className="min-h-10 rounded-lg bg-white px-3 text-sm font-bold text-slate-700 shadow-sm">Add payment</button>
                    <span className={`text-sm font-black ${Math.abs(paymentBalance) <= 0.01 ? 'text-emerald-700' : 'text-red-600'}`}>
                      Balance {currency} {fmt(paymentBalance)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
          {customerType === 'room' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm font-semibold text-amber-800">
              Room folio charge
            </div>
          )}
          {error && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</div>}
          {orderStockIssues.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
              {orderStockIssues[0].itemName} exceeds latest synced stock.
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={() => window.api.pos.openCashDrawer(settings)} className="flex h-14 w-14 items-center justify-center rounded-lg border border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200" title="Open Cash Drawer">
              <Banknote className="h-5 w-5" />
            </button>
            <button onClick={handleSubmitOrder} disabled={submitting || cart.length === 0 || orderStockIssues.length > 0}
              className="min-h-14 flex-1 rounded-lg bg-emerald-600 px-4 text-lg font-black text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
              {submitting ? 'Processing...' : `Pay ${currency} ${fmt(cartTotals.total)}`}
            </button>
          </div>
        </div>
      </div>

      {/* Receipt Modal */}
      {showReceipt && lastOrder && (
        <ReceiptModal order={lastOrder} settings={settings} currency={currency}
          onClose={() => { setShowReceipt(false); setLastOrder(null); }} />
      )}

      {/* Modifier Modal */}
      {showModifiers && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl space-y-5">
            <h2 className="text-xl font-black text-slate-800">Modifiers</h2>
            {modifierGroups.map((group) => (
              <div key={group.id || group.name}>
                <p className="mb-2 text-sm font-bold text-slate-600">{group.name}</p>
                <div className="flex flex-wrap gap-2">
                  {(group.options || []).map((opt) => {
                    const name = typeof opt === 'string' ? opt : opt.name;
                    const price = typeof opt === 'object' ? Number(opt.price || 0) : 0;
                    const active = modifierSelections.some((s) => s.group === group.name && s.name === name);
                    return (
                      <button key={name} onClick={() => {
                        setModifierSelections((prev) => {
                          if (prev.some((s) => s.group === group.name && s.name === name)) {
                            return prev.filter((s) => !(s.group === group.name && s.name === name));
                          }
                          return [...prev, { group: group.name, name, price }];
                        });
                      }} className={`min-h-11 rounded-lg px-4 text-sm font-bold ${active ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'}`}>
                        {name}{price ? ` +${currency} ${fmt(price)}` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="flex gap-3">
              <button onClick={applyModifiers} className="min-h-12 flex-1 rounded-lg bg-emerald-600 px-4 text-sm font-bold text-white">Apply</button>
              <button onClick={() => setShowModifiers(false)} className="min-h-12 rounded-lg border border-slate-200 px-4 text-sm font-bold text-slate-600">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** @param {{order: ReceiptOrderExpectedView, settings?: object|null, currency: string, onClose: () => void}} props */
function ReceiptModal({ order, settings, currency, onClose }) {
  const handlePrint = async () => {
    const hw = await window.api.pos.getHardwareSettings().catch(() => null);
    const shouldOpenDrawer = /** @type {Array<{method?: unknown, amount?: unknown}>} */ (order.payment_breakdown || []).some((p) => String(p.method || '').toLowerCase() === 'cash' && Number(p.amount || 0) > 0);
    await window.api.pos.printReceipt({ order, business: settings || {}, settings: hw || settings || {}, openDrawer: shouldOpenDrawer })
      .catch((e) => alert(e?.message || 'Print failed'));
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="font-bold text-slate-800">Order Confirmed</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-6">
          <div className="text-center mb-4">
            <Check className="mx-auto h-12 w-12 text-emerald-500" />
            <p className={`mt-2 text-sm font-semibold ${order._pending_sync ? 'text-amber-700' : 'text-slate-500'}`}>
              {order._pending_sync ? 'Provisional receipt — pending server confirmation' : 'Order submitted successfully'}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-4 text-sm space-y-1">
            <div className="flex justify-between"><span className="text-slate-500">Order ID</span><span className="font-mono text-xs">{String(order.id).slice(0, 8)}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Items</span><span>{order.pos_order_items?.length || 0}</span></div>
            <div className="flex justify-between font-bold"><span>Total</span><span>{order._pending_sync ? 'Pending server total' : Number.isFinite(Number(order.total)) ? `${currency} ${fmt(order.total)}` : 'Unavailable'}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Payment</span><span className="uppercase">{orderTenderLabel(order)}</span></div>
            {order.waiter_name && <div className="flex justify-between"><span className="text-slate-500">Waiter</span><span>{order.waiter_name}</span></div>}
          </div>
        </div>
        <div className="flex gap-3 border-t border-slate-100 px-6 py-4">
          <button onClick={handlePrint} className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
            <ReceiptText className="mr-2 inline h-4 w-4" /> Print Receipt
          </button>
          <button onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">Close</button>
        </div>
      </div>
    </div>
  );
}
