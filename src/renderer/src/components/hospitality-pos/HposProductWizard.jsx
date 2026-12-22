// @ts-check
import { useEffect, useMemo, useRef, useState } from "react";
import { ScanLine, X } from "lucide-react";
import { useAuth, useSettings } from "../../app-context";
import { ErrorNotice } from "../shared/ErrorNotice";
import { createLocalHposStationsApi } from "./bar-local/hposStationsApi.js";
import { BAR_PRODUCT_CATEGORIES, BAR_PACK_SIZES, BAR_COUNTED_UNITS } from "../../../../shared/barModeProfile";
import { createBarcodeScannerDecoder } from "../../../../shared/barcodeScanner";
import { catalogueAssistance } from "./bar-local/productCatalogueAssist.js";
import ProductMarginPreview from "./bar-local/ProductMarginPreview";

/**
 * Unified product-creation flow launched from Products and Stock alike.
 * One form, five concerns: what (name/category/price/barcode), stock
 * (create-matching by default or link existing), counted unit/outlet/
 * opening/threshold, optional packs, plain-language review.
 *
 * Editing reuses the same flow but never replays opening stock: current
 * quantity leads to Count/Receive actions instead. Recipe products get a
 * read-only recovery panel (no casual conversion).
 */
/** @param {string} [initialBarcode] */
const emptyForm = (initialBarcode = "") => ({
  mode: "product",
  name: "",
  category: "Beer",
  price: "",
  barcode: initialBarcode || "",
  available: true,
  kitchenStationId: "",
  depletionQty: "1",
  stockChoice: "create",
  linkStockId: "",
  stockName: "",
  unit: "bottle",
  outletId: "",
  openingStock: "",
  reorderLevel: "",
  unitCost: "",
  sellingPrice: "",
  pack6: false,
  pack12: false,
  pack24: false,
  pack6Barcode: "",
  pack12Barcode: "",
  pack24Barcode: "",
  operationKey: "",
});

function newOperationKey() {
  try {
    return crypto.randomUUID();
  } catch {
    return `op-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  }
}

const PRODUCT_SAVE_FIELD_LABELS = /** @type {Record<string, string>} */ ({
  price: "selling price",
  depletion_qty: "quantity used per sale",
  opening_stock: "opening stock",
  reorder_level: "reorder level",
  unit_cost: "unit cost",
  selling_price: "selling price",
});

function productSaveErrorMessage(error) {
  const message = error?.message || "Could not save.";
  // Structured pre-dispatch refusal from the main-process boundary: branch on
  // code/field, never on message text.
  if (error?.code === "VALIDATION_FAILED" && error?.field) {
    const fieldLabel = PRODUCT_SAVE_FIELD_LABELS[error.field] || String(error.field).replaceAll("_", " ");
    return `Check ${fieldLabel}. Enter an ordinary number such as 12.50 or 0.5. No change was sent for this attempt; correct it and try again.`;
  }
  const canonicalNumberRejected = message.includes("must be an integer; use a decimal string for money and quantities");
  const invalidDecimal = message.includes("must be a decimal string");
  if (!canonicalNumberRejected && !invalidDecimal) return message;

  const fieldPath = message.match(/\$\.payload\.([A-Za-z0-9_]+)/)?.[1];
  const fieldLabel = PRODUCT_SAVE_FIELD_LABELS[fieldPath || ""] || fieldPath?.replaceAll("_", " ") || "money or quantity field";
  return `Check ${fieldLabel}. Enter an ordinary number such as 12.50 or 0.5. No change was sent for this attempt; correct it and try again.`;
}

function knownValidationRejectedBeforeDispatch(message) {
  return message.includes("must be an integer; use a decimal string for money and quantities");
}

// Mirror of public.restaurant_menu_category_requires_recipe (20260716025000).
// The server silently forces these sections onto the recipe method, so the
// no-stock choice fails closed here instead of saving an unavailable draft.
const SERVER_RECIPE_FORCED_CATEGORIES = Object.freeze([
  "breakfast", "starters", "mains", "sides", "desserts", "cocktails", "food",
]);

/** @typedef {Record<string, unknown> & {id: string, sku?: string, name: string, category: string, price: number|string|null, barcode?: string|null, inventory_item_id?: string|null, stock_method?: string|null, depletion_qty?: number|string|null, available?: boolean, is_available?: boolean, product_version?: number, updated_at?: string|null, tax_rate?: number|string|null, track_stock?: boolean, archived_at?: string|null}} HposWizardProductExpectedView */
/** @typedef {Record<string, unknown> & {id: string, unit?: string|null, outlet_id?: string|null, reorder_level?: number|string|null, latest_unit_cost?: number|string|null, selling_price?: number|string|null, stock_version?: number, updated_at?: string|null}} HposWizardStockExpectedView */
/** Retry IPC may be absent from an older preload/API object; this expected view preserves that undefined result. */
/** @typedef {{success: true, publication?: string, error?: string}|{success: false, error?: string}|undefined} HposWizardRetryExpectedView */
/** @typedef {{pack6?: boolean, pack12?: boolean, pack24?: boolean, pack6Barcode?: string|null, pack12Barcode?: string|null, pack24Barcode?: string|null}} HposWizardPacksExpectedView */
/** @typedef {{id: string, name: string, applies_to_categories: string[], min_selections: number, max_selections: number, options: {name: string, price_delta: number}[], active?: boolean}} HposWizardModifierGroupExpectedView */
/** @typedef {ReturnType<typeof emptyForm>} HposWizardForm */
/** @typedef {HposWizardForm & {pack6: boolean, pack12: boolean, pack24: boolean, pack6Barcode: string, pack12Barcode: string, pack24Barcode: string}} HposWizardFormState */
/** @typedef {Record<string, unknown> & {id: string|number, name?: string, barcode?: string|null, is_active?: boolean, current_stock?: number|string, unit?: string|null, outlet_id?: string|null, type?: string|null}} HposWizardInventoryExpectedView */
/** @typedef {Record<string, unknown> & {id: string|number|null, name: string, type?: string|null, is_active?: boolean}} HposWizardOutletExpectedView */
/** @typedef {{success?: boolean, code?: string, barcode?: string}} HposWizardScanExpectedView */
/** @param {{initialBarcode?: string, initialProduct?: HposWizardProductExpectedView|null, initialStock?: HposWizardStockExpectedView|null, initialPacks?: HposWizardPacksExpectedView|null, initialAvailable?: boolean, hasRecipe?: boolean, modifierGroups?: HposWizardModifierGroupExpectedView[], onManageModifiers?: (() => void)|null, onEditExisting?: ((duplicate: HposWizardProductExpectedView) => void)|null, onClose?: (() => void)|null, onSaved?: ((result: {success: true}, options: {addAnother: boolean}) => void)|null}} props */
export default function HposProductWizard({
  initialBarcode = "",
  initialProduct = null,
  initialStock = null,
  initialPacks = null,
  templateProduct = null,
  templateUnit = "",
  templatePacks = null,
  initialAvailable = true,
  hasRecipe = false,
  recipePreview = null,
  modifierGroups = [],
  onManageModifiers = null,
  onEditExisting = null,
  onReviewStock = null,
  onUseTemplate = null,
  onClose = null,
  onSaved = null,
}) {
  const { settings } = useSettings();
  const { user } = useAuth();
  // Match the shell/header/Manage hub signal so a committed local Bar can
  // never fall through to cloud product-save IPC while the user projection
  // catches up, and a cloud session never treats itself as local.
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const localStationsApi = useMemo(() => {
    const outletId = String(settings?.outlet_id || "");
    if (!localAuthority || !outletId) return null;
    try { return createLocalHposStationsApi(window.api.barLocal, { businessId: user?.lodge_id, outletId }); }
    catch { return null; }
  }, [localAuthority, settings?.outlet_id, user?.lodge_id]);
  const currency = settings?.currency || '';
  const editing = Boolean(initialProduct?.id);
  const [form, setForm] = useState(/** @type {HposWizardFormState} */ (() => {
    const base = emptyForm(initialBarcode);
    // Template mode (W09): create-only, built from emptyForm with an
    // explicit allowlist — category, verified unit, pack layout toggles
    // and the suggested selling price/depletion. Name, all identifiers,
    // barcodes, stock links, costs, opening counts and publication state
    // start empty; the source product is never spread into a create.
    if (templateProduct && !initialProduct) {
      return {
        ...base,
        operationKey: newOperationKey(),
        name: "",
        category: templateProduct.category || "Beer",
        price: templateProduct.price != null ? String(templateProduct.price) : "",
        barcode: initialBarcode || "",
        stockChoice: "",
        linkStockId: "",
        stockName: "",
        unit: templateUnit || "bottle",
        outletId: "",
        openingStock: "",
        reorderLevel: "",
        unitCost: "",
        sellingPrice: "",
        depletionQty: "1",
        pack6: templatePacks?.pack6 === true,
        pack12: templatePacks?.pack12 === true,
        pack24: templatePacks?.pack24 === true,
        pack6Barcode: "",
        pack12Barcode: "",
        pack24Barcode: "",
      };
    }
    if (!initialProduct) return { ...base, operationKey: newOperationKey() };
    const packs = initialPacks || {};
    return {
      ...base,
      operationKey: newOperationKey(),
      name: initialProduct.name || "",
      category: initialProduct.category || "Beer",
      price: initialProduct.price != null ? String(initialProduct.price) : "",
      barcode: initialProduct.barcode || initialBarcode || "",
      available: initialAvailable,
      kitchenStationId: initialProduct.kitchen_station_id || "",
      stockChoice: initialProduct.inventory_item_id ? "link" : initialProduct.stock_method === "non_stock" ? "none" : "create",
      linkStockId: initialProduct.inventory_item_id || "",
      unit: initialStock?.unit || "bottle",
      outletId: initialStock?.outlet_id || "",
      reorderLevel: initialStock?.reorder_level ?? "",
      unitCost: initialStock?.latest_unit_cost ?? "",
      sellingPrice: initialStock?.selling_price ?? "",
      depletionQty: initialProduct.depletion_qty ?? "1",
      pack6: packs.pack6 === true,
      pack12: packs.pack12 === true,
      pack24: packs.pack24 === true,
      pack6Barcode: packs.pack6Barcode || "",
      pack12Barcode: packs.pack12Barcode || "",
      pack24Barcode: packs.pack24Barcode || "",
    };
  }));
  const [menuItems, setMenuItems] = useState([]);
  const [inventoryItems, setInventoryItems] = useState([]);
  const [allInventoryItems, setAllInventoryItems] = useState([]);
  const [outlets, setOutlets] = useState([]);
  const [prepStations, setPrepStations] = useState([]);
  const [prepStationsVerified, setPrepStationsVerified] = useState(!localAuthority);
  const [prepStationError, setPrepStationError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [publicationNotice, setPublicationNotice] = useState("");
  const [publicationKey, setPublicationKey] = useState("");
  const [scanTarget, setScanTarget] = useState(/** @type {'barcode'|'pack6Barcode'|'pack12Barcode'|'pack24Barcode'|null} */ (null));
  const [scanStatus, setScanStatus] = useState("");
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [localListsVerified, setLocalListsVerified] = useState(!localAuthority);
  const localSaveInFlight = useRef(false);
  // After a failed save, the operation key retires only when the operator
  // actually changes the submitted values: an explicit retry of identical
  // values must keep the key for verbatim replay (no duplicates), while
  // corrected values need a fresh key (no overwrite collisions).
  const failedRef = useRef(false);
  const lastSubmittedRef = useRef(null);
  /** @param {HposWizardForm} values */
  const businessKey = (values) => {
    const { operationKey: _ignored, ...rest } = values || {};
    return JSON.stringify(rest);
  };
  /** @param {Partial<HposWizardForm>} patch */
  const set = (patch) => {
    if (unknownOutcome || localSaveInFlight.current) return;
    setForm((current) => {
      const next = { ...current, ...patch };
      if (failedRef.current && businessKey(next) !== lastSubmittedRef.current) {
        failedRef.current = false;
        next.operationKey = newOperationKey();
      }
      return next;
    });
    setUnknownOutcome(false);
  };

  // Shared by the mount load and post-save refresh: after "Save & add
  // another" the just-created stock must appear in Link existing stock
  // instead of waiting for the wizard to be closed and reopened.
  const refreshLists = async () => {
    if (localAuthority) {
      setLocalListsVerified(false);
      const [menu, stock, outlets] = await Promise.all([
        window.api.barLocal.readHposMenu("menu"),
        window.api.barLocal.readHposMenu("stock"),
        window.api.barLocal.readHposMenu("outlets"),
      ]);
      if (![menu, stock, outlets].every((result) => result?.complete === true && Array.isArray(result.rows)) || menu.snapshot !== stock.snapshot) {
        throw new Error("The local product and stock lists could not be verified together. Reopen this form to refresh them.");
      }
      setMenuItems(menu.rows);
      setAllInventoryItems(stock.rows);
      setInventoryItems(stock.rows.filter((row) => row.is_active !== false));
      setOutlets(outlets.rows);
      setLocalListsVerified(true);
      return outlets.rows;
    }
    const [menu, stock, outletRows] = await Promise.all([
      window.api?.pos?.getMenuItems?.() ?? [],
      window.api?.inventory?.getItems?.() ?? [],
      window.api?.outlets?.getAll?.() ?? [],
    ]);
    setMenuItems(Array.isArray(menu) ? menu : []);
    setAllInventoryItems(Array.isArray(stock) ? stock : []);
    // Delisted stock is never offered for linking: deleting its product
    // delists it, and re-creating the product mints fresh stock instead.
    setInventoryItems(
      (Array.isArray(stock) ? stock : []).filter((row) => row?.is_active !== false),
    );
    const rows = Array.isArray(outletRows) ? outletRows : [];
    setOutlets(rows);
    return rows;
  };

  useEffect(() => {
    let active = true;
    refreshLists()
      .then((rows) => {
        if (!active) return;
        if (!editing && !form.outletId) {
          const beverage = rows.find((outlet) => outlet?.type === "beverage" && outlet?.is_active !== false);
          if (beverage) set({ outletId: beverage.id });
        }
      })
      .catch((error) => { if (active && localAuthority) setSaveError(error?.message || "The local product and stock lists could not be verified."); })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let active = true;
    setPrepStations([]);
    setPrepStationError("");
    if (!localAuthority) {
      setPrepStationsVerified(true);
      return () => { active = false; };
    }
    setPrepStationsVerified(false);
    if (!localStationsApi) {
      setPrepStationError("The authenticated Bar outlet is unavailable. Refresh the local session.");
      return () => { active = false; };
    }
    localStationsApi.listStations()
      .then((rows) => {
        if (!active) return;
        setPrepStations(rows);
        setPrepStationsVerified(true);
      })
      .catch((error) => {
        if (!active) return;
        setPrepStationsVerified(false);
        setPrepStationError(error?.message || "Could not verify local prep stations. Retry before saving this product.");
      });
    return () => { active = false; };
  }, [localAuthority, localStationsApi]);

  // Keyboard-wedge scan arming for any barcode field.
  useEffect(() => {
    if (!scanTarget) return undefined;
    const decoder = createBarcodeScannerDecoder();
    /** @type {number | ReturnType<typeof setTimeout> | null} */
    let idleTimer = null;
    /** @param {HposWizardScanExpectedView} [result] */
    const finish = (/** @type {HposWizardScanExpectedView} */ result = {}) => {
      setScanTarget(null);
      if (!result.success) {
        setScanStatus(`Barcode scan failed: ${result.code || "invalid_scan"}.`);
        return;
      }
      set({ [scanTarget]: result.barcode });
      setScanStatus(`Barcode captured: ${result.barcode}`);
    };
    /** @param {KeyboardEvent} event */
    const onKeyDown = (event) => {
      const key = String(event.key || "");
      if (!(key.length === 1 || key === "Enter" || key === "NumpadEnter" || key === "Tab")) return;
      const outcome = decoder.consumeKey(event);
      if (outcome.type === "buffered" || outcome.type === "completed") event.preventDefault();
      if (outcome.type === "buffered") {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          const flushed = decoder.flush();
          if (flushed.type === "completed") finish(flushed.result);
        }, decoder.getOptions().idleCompleteMs);
        return;
      }
      if (outcome.type === "completed") finish(outcome.result);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      clearTimeout(idleTimer);
      window.removeEventListener("keydown", onKeyDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanTarget]);

  const linkedStock = useMemo(
    () => inventoryItems.find((row) => String(row.id) === String(form.linkStockId || "")) || null,
    [inventoryItems, form.linkStockId],
  );
  const effectiveOutlet = useMemo(
    () => outlets.find((outlet) => String(outlet.id) === String(form.stockChoice === "link" ? linkedStock?.outlet_id || form.outletId : form.outletId)) || null,
    [outlets, form.stockChoice, form.outletId, linkedStock],
  );
  const outletIsBeverage = Boolean(
    effectiveOutlet && effectiveOutlet.type === "beverage" && effectiveOutlet.is_active !== false,
  );
  const nameNeedle = form.name.trim().toLowerCase();
  const barcodeNeedle = form.barcode.trim();
  const assistance = useMemo(() => catalogueAssistance({
    items: menuItems, name: form.name, code: form.barcode, editingId: initialProduct?.id, category: form.category
  }), [menuItems, form.name, form.barcode, form.category, initialProduct?.id]);
  const duplicateProduct = assistance.barcodeMatches[0] || null;
  const packBarcodeMatches = useMemo(() => {
    if (form.mode !== "product") return [];
    const seen = new Set([form.barcode.trim().toLowerCase()].filter(Boolean));
    return [6, 12, 24].filter((size) => form[`pack${size}`]).flatMap((size) => {
      const code = String(form[`pack${size}Barcode`] || "").trim().toLowerCase();
      if (!code) return [];
      const repeated = seen.has(code);
      seen.add(code);
      const existing = menuItems.find((row) => String(row.barcode || "").trim().toLowerCase() === code
        && !(row.template_parent_product_id === initialProduct?.id && Number(row.template_pack_size) === size));
      return repeated || existing ? [{ size, existing, repeated }] : [];
    });
  }, [form, menuItems, initialProduct?.id]);
  const stockBarcodeMatch = useMemo(() => {
    const code = form.barcode.trim().toLowerCase();
    if (!code || form.stockChoice !== "create" || editing) return null;
    return allInventoryItems.find((row) => String(row.barcode || "").trim().toLowerCase() === code) || null;
  }, [allInventoryItems, form.barcode, form.stockChoice, editing]);
  const duplicateStock = useMemo(() => {
    if (editing || form.stockChoice !== "create") return null;
    const stockNeedle = String(form.stockName || "").trim().toLowerCase() || nameNeedle;
    if (barcodeNeedle) {
      const byBarcode = inventoryItems.find((row) => String(row.barcode || "").trim() === barcodeNeedle);
      if (byBarcode) return byBarcode;
    }
    if (!stockNeedle) return null;
    return inventoryItems.find((row) => String(row.name || "").trim().toLowerCase() === stockNeedle) || null;
  }, [inventoryItems, barcodeNeedle, nameNeedle, form.stockName, editing, form.stockChoice]);
  // A <select> shows every category without filtering. Legacy rows may carry
  // a custom category outside BAR_PRODUCT_CATEGORIES; keep that exact value
  // visible while editing instead of silently resetting it to Beer.
  const visibleCategories = useMemo(() => {
    const current = String(form.category || "").trim();
    if (!current || BAR_PRODUCT_CATEGORIES.includes(current)) return BAR_PRODUCT_CATEGORIES;
    return Object.freeze([...BAR_PRODUCT_CATEGORIES, current]);
  }, [form.category]);
  // Modifier groups that offer sizes & extras for the chosen category.
  // An empty applies_to_categories list means the group covers all sections.
  const applicableModifiers = useMemo(() => {
    const needle = String(form.category || "").trim().toLowerCase();
    return (Array.isArray(modifierGroups) ? modifierGroups : []).filter((group) => {
      const scopes = Array.isArray(group?.applies_to_categories)
        ? group.applies_to_categories.map((value) => String(value || "").trim().toLowerCase()).filter(Boolean)
        : [];
      if (scopes.length === 0 || scopes.includes("all")) return true;
      return needle !== "" && scopes.includes(needle);
    });
  }, [modifierGroups, form.category]);
  const isPool = String(form.category || '').trim().toLowerCase() === 'pool';

  const depletion = Number(form.depletionQty ?? "1");
  const reviewSentence = useMemo(() => {
    if (form.mode === "stock-only") {
      return "Stock-only: counted but not sold directly. No selling price or packs.";
    }
    if (hasRecipe) {
      return recipePreview ? `One sale consumes ${recipePreview.lines.map((line) => `${line.quantity} ${line.unit} ${line.name}`).join(", ")} (recipe version ${recipePreview.version}).`
        : "Ingredient quantities are unavailable. Refresh the verified recipe before relying on this preview.";
    }
    if (form.stockChoice === "none") {
      return "No stock tracking: each sale records revenue only and depletes nothing. Mark the product unavailable yourself when the tray runs out.";
    }
    if (!form.stockChoice || (form.stockChoice === "link" && !linkedStock)) return "Choose a verified stock source to preview consumption.";
    const unit = (form.stockChoice === "link" ? linkedStock?.unit : null) || form.unit || "unit";
    if (!Number.isFinite(depletion) || depletion <= 0) return "Enter a positive quantity to preview stock consumption.";
    const perSale = depletion;
    const packs = BAR_PACK_SIZES.filter((size) => form[`pack${size}`]);
    const packText = packs.length && outletIsBeverage
      ? ` ${packs.map((size) => `A ${size === 24 ? "case of 24" : `${size}-pack`} consumes ${size * perSale} ${unit}${size * perSale === 1 ? "" : "s"}.`).join(" ")}`
      : "";
    return `One sale consumes ${perSale} ${unit}${perSale === 1 ? "" : "s"}.${packText}`;
  }, [form, depletion, outletIsBeverage, linkedStock, hasRecipe, recipePreview]);

  const validate = () => {
    if (!form.name.trim()) return "Enter the product name.";
    if (initialProduct?.archived_at && !restoreConfirmed) return "Confirm that saving should restore this archived product.";
    if (duplicateProduct) return "This barcode belongs to another product. Review that product or enter a unique barcode.";
    if (packBarcodeMatches.length) return "A pack barcode is already in use. Review the matching product or enter a unique barcode.";
    if (stockBarcodeMatch) return "This barcode belongs to an existing stock item. Review it or choose a unique barcode.";
    if (!String(form.category || "").trim()) return "Choose a category.";
    if (templateProduct && !editing && !["create", "link", "none"].includes(form.stockChoice)) {
      return "Choose how the new product tracks stock: create its own stock, link existing stock, or no stock tracking. Nothing from the template product's stock is copied.";
    }
    if (form.mode === "stock-only" && form.stockChoice === "none") {
      return "Stock-only items always create counted stock. Switch back to a sellable product for no-stock tracking.";
    }
    if (form.mode === "product") {
      const hasSavedRoute = Boolean(initialProduct?.kitchen_station_id || Number(initialProduct?.prep_route_version) > 0);
      if (localAuthority && !prepStationsVerified && (form.kitchenStationId || hasSavedRoute)) return "The local prep-station list is unavailable. Refresh it before changing this preparation route.";
      if (localAuthority && form.kitchenStationId && !prepStations.some((station) => station.id === form.kitchenStationId && station.enabled === true)) {
        return "Choose an active prep station from this outlet, or select No preparation ticket.";
      }
      if (!(Number(isPool ? 1 : form.price) > 0)) return "Set a selling price greater than zero.";
      if (isPool) {
        if (form.stockChoice !== "none") return "Pool tables must use No stock tracking — sales record cash only and deplete nothing.";
        if (BAR_PACK_SIZES.some((size) => form[`pack${size}`])) return "Pool tables do not use packs. Keep all pack boxes unticked.";
        return null;
      }
      if (form.stockChoice === "none") {
        if (SERVER_RECIPE_FORCED_CATEGORIES.includes(String(form.category || "").trim().toLowerCase())) {
          return "This section needs a recipe with ingredients — no-stock tracking is not allowed here. Use Simple Food or Snacks for in-house food sold without stock.";
        }
        return null;
      }
      if (!Number.isFinite(depletion) || depletion <= 0) return "Enter the positive stock quantity consumed by one sale.";
      if (form.stockChoice === "link" && !form.linkStockId) return "Choose the existing stock item to link, or switch to creating matching stock.";
      if (BAR_PACK_SIZES.some((size) => form[`pack${size}`]) && !outletIsBeverage) {
        return "Packs need an active Bar outlet. Assign the stock to one first.";
      }
    }
    if (form.stockChoice === "create") {
      const openingStock = Number(form.openingStock || 0);
      if (!Number.isFinite(openingStock)) return "Enter opening stock as an ordinary number, or leave it blank for zero.";
      if (openingStock < 0) return "Opening stock cannot be negative.";
    }
    return null;
  };

  const buildPayload = () => ({
    operation_key: form.operationKey || newOperationKey(),
    menu_item_id: editing ? initialProduct.id : null,
    inventory_item_id:
      form.stockChoice === "link" ? form.linkStockId : initialStock?.id || undefined,
    expected_menu_version: editing ? (localAuthority ? initialProduct.product_version : initialProduct.updated_at || null) : null,
    // Linking needs the selected row's version: a product that currently
    // tracks nothing has no stock version of its own to offer.
    expected_stock_version: localAuthority
      ? ((form.stockChoice === "link" ? linkedStock : initialStock)?.stock_version ?? null)
      : form.stockChoice === "link"
        ? linkedStock?.updated_at || initialStock?.updated_at || null
        : initialStock?.updated_at || null,
    name: form.name.trim(),
    category: form.category.trim() || "Beer",
    price: Number(form.price),
    barcode: form.barcode.trim() || null,
    depletion_qty: Number.isFinite(depletion) && depletion > 0 ? depletion : 1,
    // Edits preserve the hydrated availability; a sold-out item stays
    // sold-out unless the operator explicitly re-enables it.
    is_available: editing ? form.available !== false : true,
    ...(localAuthority ? {
      track_stock: form.stockChoice !== "none",
      kitchen_station_id: form.kitchenStationId || null,
      prep_route_version: initialProduct?.prep_route_version ?? null,
    } : {}),
    stock_mode: form.stockChoice === "link" ? "link" : "create",
    track_stock: form.stockChoice !== "none",
    stock_name: String(form.stockName || "").trim() || form.name.trim(),
    stock_category: form.category.trim() || "Beer",
    stock_unit: form.unit,
    stock_barcode: form.barcode.trim() || null,
    outlet_id: form.stockChoice === "link" ? linkedStock?.outlet_id || form.outletId || null : form.outletId || null,
    // Never replay opening stock on edit: the server ignores it for links
    // and the wizard omits it when editing.
    opening_stock: editing || form.stockChoice !== "create" ? 0 : Number(form.openingStock || 0),
    reorder_level: Number(form.reorderLevel || 0),
    unit_cost: Number(form.unitCost || 0),
    selling_price: Number(form.sellingPrice || form.price) || 0,
    pack6: form.pack6,
    pack12: form.pack12,
    pack24: form.pack24,
    pack6Barcode: form.pack6Barcode || null,
    pack12Barcode: form.pack12Barcode || null,
    pack24Barcode: form.pack24Barcode || null,
  });

  const save = async (addAnother, retry = false) => {
    if (localSaveInFlight.current) return;
    if (unknownOutcome && !retry) return;
    if (localAuthority && (localSaveInFlight.current || unknownOutcome || !localListsVerified)) return;
    const problem = validate();
    if (problem) {
      setSaveError(problem);
      return;
    }
    localSaveInFlight.current = true;
    lastSubmittedRef.current = businessKey(form);
    setSaving(true);
    setSaveError("");
    setPublicationNotice("");
    setUnknownOutcome(false);
    let localDispatched = false;
    let localRefused = false;
    try {
      if (localAuthority) {
        const pending = await window.api.barLocal.getOpenIntents();
        if (!Array.isArray(pending) || pending.some((intent) => ["catalogue.bar_product.save", "catalogue.stock_item.save", "catalogue.upsert"].includes(intent?.command))) {
          throw new Error("Check saved catalogue changes in Products before starting a new save.");
        }
        const request = form.mode === "stock-only" ? {
          operation_key: form.operationKey, local_stock_only: true,
          name: String(form.stockName || form.name).trim(), category: form.category.trim() || "Other",
          unit: form.unit, barcode: form.barcode.trim() || null, outlet_id: form.outletId || null,
          opening_stock: String(Number(form.openingStock || 0)), reorder_level: String(Number(form.reorderLevel || 0)),
          unit_cost: form.unitCost === "" ? null : String(form.unitCost),
        } : hasRecipe && editing ? {
          operation_key: form.operationKey, local_recipe_update: true,
          menu_item_id: initialProduct.id, expected_menu_version: initialProduct.product_version,
          sku: initialProduct.sku, name: form.name.trim(), category: form.category.trim() || initialProduct.category || "Beer",
          price: Number(form.price), tax_rate: String(initialProduct.tax_rate ?? "0"),
          track_stock: initialProduct.track_stock === true, active: initialProduct.archived_at == null,
        } : buildPayload();
        localDispatched = true;
        const result = await window.api.barLocal.saveHposBarProduct(request);
        localRefused = result?.outcome === "refused";
        if (result?.success !== true || result.outcome !== "committed_local" || result.operation_key !== form.operationKey) {
          const structuredError = new Error((typeof result?.error === "string" ? result.error : result?.error?.message) || "The local product save could not be confirmed.");
          structuredError.code = result?.code || null;
          structuredError.outcome = result?.outcome || null;
          structuredError.field = result?.field || null;
          throw structuredError;
        }
        localDispatched = false;
      } else if (form.mode === "stock-only") {
        // Stock-only creation carries no operation key on the legacy stock
        // contract, so an ambiguous failure must not auto-retry: the
        // operator verifies in Stock first, then explicitly retries.
        const result = await window.api?.inventory?.createItem?.({
          name: form.name.trim(),
          category: form.category.trim() || "Beer",
          current_stock: editing ? undefined : Number(form.openingStock || 0),
          unit: form.unit,
          reorder_level: Number(form.reorderLevel || 0),
          unit_cost: form.unitCost,
          outlet_id: form.outletId || null,
          barcode: form.barcode.trim() || null,
        });
        if (!result?.success) throw new Error(result?.error || "Could not save this stock item.");
      } else if (hasRecipe && editing) {
        // Recipe products: price/barcode/availability only. Stock linkage
        // and packs stay untouched (no casual conversion contract exists).
        const result = await window.api?.pos?.updateMenuItem?.(initialProduct.id, {
          name: form.name.trim(),
          category: form.category.trim() || initialProduct.category || "Beer",
          price: Number(form.price),
          barcode: form.barcode.trim() || null,
          is_available: form.available !== false,
        });
        if (!result?.success) throw new Error(result?.error || "Could not save this product.");
      } else if (form.stockChoice === "none" && !hasRecipe) {
        // In-house food sold without depleting anything (fatcakes by the
        // tray). The atomic product+stock contract requires a stock identity,
        // so this uses the plain menu-item contract with an explicit
        // non-stock method instead. Outlet stays null (global, sells at the
        // Bar Till) on create and untouched on edit; a delinked stock item
        // stays listed in Stock with its history. Like stock-only creation
        // this carries no operation key: an ambiguous failure must be checked
        // in Products before any retry, never replayed blindly.
        const payload = {
          name: form.name.trim(),
          category: form.category.trim() || "Beer",
          price: String(form.category || '').trim().toLowerCase() === 'pool' ? 1 : Number(form.price),
          barcode: form.barcode.trim() || null,
          stock_method: "non_stock",
          inventory_item_id: null,
          depletion_qty: null,
          is_available: editing ? form.available !== false : true,
        };
        const result = editing
          ? await window.api?.pos?.updateMenuItem?.(initialProduct.id, payload)
          : await window.api?.pos?.createMenuItem?.(payload);
        if (!result?.success) throw new Error(result?.error || "Could not save this product.");
      } else {
        const payload = buildPayload();
        // No staged legacy fallback: when the atomic contract is missing
        // server-side the request stays preserved and the operator is told
        // which update is required. Legacy writes must never run silently.
        const saved = await window.api?.pos?.saveBarProductWithStock?.(payload);
        if (!saved?.success) throw new Error(saved?.error || "Could not save this product.");
        if (saved.publication === "pending") {
          setPublicationKey(form.operationKey);
          setPublicationNotice("Saved. Catalog publication is pending — the Till picks it up after publish.");
        }
        if (saved.publication === "failed") {
          setPublicationKey(form.operationKey);
          setPublicationNotice("Saved, but catalog publication needs manager review. Use Retry publication.");
        }
      }
      const keep = addAnother
        ? { ...emptyForm(), operationKey: newOperationKey(), category: form.category, unit: form.unit, outletId: form.outletId, mode: form.mode, stockChoice: form.stockChoice }
        : null;
      if (keep) {
        // Reload so the stock (and product) just created is linkable and
        // duplicate-checked in the next round without reopening the wizard.
        await refreshLists().catch(() => {});
        setForm(keep);
        onSaved?.({ success: true }, { addAnother: true });
      } else {
        onSaved?.({ success: true }, { addAnother: false });
        onClose?.();
      }
    } catch (error) {
      failedRef.current = true;
      const message = error?.message || "Could not save.";
      setSaveError(productSaveErrorMessage(error));
      // Ambiguous outcomes keep the operation key for verbatim retry; the
      // operator verifies first, then explicitly retries (never auto).
      if (localAuthority ? (localDispatched && !localRefused && error?.outcome !== "refused" && error?.code !== "VALIDATION_FAILED" && error?.code !== "OPERATION_NOT_FOUND" && !knownValidationRejectedBeforeDispatch(message)) : /Nothing was confirmed|outcome unknown|reuses the original|update, then retry/i.test(message)) {
        setUnknownOutcome(true);
      }
    } finally {
      localSaveInFlight.current = false;
      setSaving(false);
    }
  };

  const retryLocalSave = async () => {
    if (localSaveInFlight.current || !unknownOutcome) return;
    localSaveInFlight.current = true;
    setSaving(true);
    try {
      const result = await window.api.barLocal.retryHposBarProduct(form.operationKey);
      if (result?.success === true && result.outcome === "committed_local" && result.operation_key === form.operationKey) {
        onSaved?.({ success: true }, { addAnother: false });
        onClose?.();
      } else if (result?.outcome === "refused" && result.operation_key === form.operationKey) {
        setUnknownOutcome(false);
        setSaveError(result.code === "OPERATION_NOT_FOUND"
          ? "There is no saved retry record for this attempt on this computer. Check Products and pending saves. If the original was refused, verify nothing was created, then start a fresh product; if its outcome is unknown, verify the original before starting again. No retry key was replaced."
          : result.error || "The local service refused the saved product change.");
      } else {
        setSaveError("The saved local product change could not be confirmed. Review its operation in Products before starting another save.");
      }
    } catch (error) {
      const rawMessage = error?.message || "The saved local product change could not be confirmed.";
      if (rawMessage.includes("No durable intent exists for this operation id")) {
        setSaveError("There is no saved retry record for this attempt on this computer. Check Products and pending saves. If the original was refused, verify nothing was created, then start a fresh product; if its outcome is unknown, verify the original before starting again. No retry key was replaced.");
      } else {
        setSaveError(productSaveErrorMessage(error));
      }
    } finally {
      localSaveInFlight.current = false;
      setSaving(false);
    }
  };

  const retryPublication = async () => {
    setSaveError("");
    try {
      // One path for banner and wizard: replays the stored save verbatim,
      // sweeps its outlets, and marks the request, so the notice always
      // agrees with the Products banner. Sweeping the form outlet directly
      // could report success without touching the request's outlets.
      const result = localAuthority
        ? /** @type {HposWizardRetryExpectedView} */ (/** @type {unknown} */ (await window.api.barLocal.retryHposBarProduct(form.operationKey)))
        : /** @type {HposWizardRetryExpectedView} */ (/** @type {unknown} */ (await window.api?.pos?.retryProductRequest?.(publicationKey)));
      if (!result?.success) throw new Error(result?.error || "Publication is still pending.");
      if (result?.publication === "published") {
        setPublicationNotice("Catalog published.");
      } else if (result?.publication === "failed") {
        setPublicationNotice("Saved, but catalog publication needs manager review. Use Retry publication.");
      } else {
        throw new Error(result?.error || "Publication is still pending.");
      }
    } catch (error) {
      setSaveError(error?.message || "Publication is still pending.");
    }
  };

  /** @param {'barcode'|'pack6Barcode'|'pack12Barcode'|'pack24Barcode'} key @param {string} label @param {string} placeholder */
  const barcodeField = (key, label, placeholder) => (
    <label>
      {label}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input
          type="text"
          value={form[key] || ""}
          onChange={(event) => set({ [key]: event.target.value })}
          placeholder={placeholder}
          autoComplete="off"
          style={{ flex: 1 }}
        />
        <button
          type="button"
          onClick={() => {
            setScanStatus(`Waiting for scanner input for ${label}…`);
            setScanTarget(key);
          }}
          disabled={saving}
          aria-label={`Scan ${label}`}
        >
          <ScanLine size={14} /> {scanTarget === key ? "Scanning…" : "Scan"}
        </button>
        {form[key] && (
          <button type="button" onClick={() => set({ [key]: "" })} disabled={saving} aria-label={`Clear ${label}`}>
            <X size={14} />
          </button>
        )}
      </div>
      <small>Leading zeroes are preserved. Singles and packs may intentionally differ — each barcode is kept, never bulk-overwritten.</small>
    </label>
  );

  return (
    <div className="hpos-modal-backdrop" role="presentation">
      <section
        className="hpos-service-dialog hpos-service-menu-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bar-product-wizard-title"
      >
        <button
          type="button"
          className="hpos-service-dialog__close"
          onClick={() => onClose?.()}
          disabled={saving}
          aria-label="Close"
        >
          <X size={18} />
        </button>
        <p className="hpos-eyebrow">{editing ? "Edit product and stock" : "New product and stock"}</p>
        <h2 id="bar-product-wizard-title">{editing ? `Edit ${initialProduct.name}` : "Add a product"}</h2>
        <p>One flow for the sellable and the counted stock behind it. Nothing here edits recipe ingredients.</p>

        {templateProduct && !editing && (
          <div className="hpos-inline-notice" role="status">
            <strong>New product based on {templateProduct.name}.</strong> Suggested category {templateProduct.category || "unspecified"}, unit {templateUnit || "unspecified"}, stock method {templateProduct.stock_method || "unspecified"}, pack layout and price ({templateProduct.price != null ? `${currency}${Number(templateProduct.price).toFixed(2)}` : "none set"}) were carried
            over for your review. The name, barcodes, stock links, costs and opening counts start empty —
            give this product its own identity and stock decision. Tax follows the category rate;
            confirm the price before saving.
          </div>
        )}

        {hasRecipe && (
          <div className="hpos-inline-notice">
            <strong>Recipe product (Included with Stock add-on).</strong> This item is consumed through a
            recipe, so stock linking is read-only here. Manage ingredients in
            Stock &amp; Purchasing Pro (Recipes &amp; margin). Price, barcode
            and availability below remain editable.
          </div>
        )}
        {initialProduct?.archived_at && <label className="hpos-inline-notice is-stack">
          <span>Saving this product restores it to the active catalogue. Past receipts and stock links remain unchanged.</span>
          <span><input type="checkbox" checked={restoreConfirmed} onChange={(event) => setRestoreConfirmed(event.target.checked)} /> Confirm restore on save</span>
        </label>}

        {loading ? (
          <div className="hpos-service-loading"><span>Loading stock and outlets…</span></div>
        ) : (
          <>
            <div className="hpos-service-form hpos-service-form--two">
              <label className="is-wide">
                What are you adding?
                <select value={form.mode} onChange={(event) => set({ mode: event.target.value, stockChoice: event.target.value === "stock-only" && form.stockChoice === "none" ? "create" : form.stockChoice })} disabled={editing || hasRecipe}>
                  <option value="product">For sale at the Till</option>
                  <option value="stock-only">Stock only (not sold directly)</option>
                </select>
                <small>For-sale products appear at the Till with a selling price — choose below whether sales deplete stock or sell without tracking. Stock-only items are counted and received but never sold directly and need no selling price or menu entry.</small>
              </label>
              <label className="is-wide">
                Product name
                <input autoFocus type="text" value={form.name} onChange={(event) => set({ name: event.target.value })} placeholder="Heineken 330ml" />
              </label>
              <label>
                Category (shared with stock)
                <select value={form.category} onChange={(event) => {
                  const next = event.target.value;
                  if (String(next || '').trim().toLowerCase() === 'pool') {
                    set({ category: next, mode: "product", price: "1", stockChoice: "none", name: form.name || "Pool Table 1" });
                  } else {
                    set({ category: next });
                  }
                }}>
                  {visibleCategories.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
                <small>For example, Coke uses Softs. Pool tables use Pool. Shared with stock.</small>
              </label>
              {isPool && form.mode === "product" && !hasRecipe && (
                <div className="hpos-inline-notice is-stack" role="status">
                  <span>
                    <strong>Pool table cash.</strong> Price stays P1, No stock tracking. At night type cash from each table box as quantity: Table 1 P80 = quantity 80. One table = one product (Pool Table 1, Pool Table 2).
                  </span>
                </div>
              )}
              {form.mode === "product" && (
                <label>
                  Selling price ({currency})
                  <input type="number" min="0.01" step="0.01" value={isPool ? "1" : form.price} onChange={(event) => set({ price: event.target.value })} disabled={isPool} />
                  {isPool ? <small>Pool price is fixed P1. You type the cash as quantity at night.</small> : null}
                </label>
              )}
              {form.mode === "product" && !isPool && <ProductMarginPreview price={form.price} currency={currency} />}
              {barcodeField("barcode", form.mode === "product" ? "Single barcode (optional)" : "Barcode (optional)", "Scan or enter barcode")}
              {form.mode === "product" && !hasRecipe && form.stockChoice !== "none" && (
                <label>
                  Stock units consumed per sale
                  <input type="number" min="0.000001" step="any" inputMode="decimal" value={form.depletionQty ?? "1"} onChange={(event) => set({ depletionQty: event.target.value })} />
                  <small>1 for one bottle, can or portion. Use a decimal for weighed or measured use, for example 0.3 for 0.3 kg of potatoes per Fries, or 0.05 litres per pour.</small>
                </label>
              )}
              {editing && (
                <label>
                  <input
                    type="checkbox"
                    checked={form.available !== false}
                    onChange={(event) => set({ available: event.target.checked })}
                  />
                  Available for sale
                  <small>Unchanged edits keep the current availability — a sold-out item stays sold-out unless re-enabled here.</small>
                </label>
              )}
              {localAuthority && form.mode === "product" && (
                <label className="is-wide">
                  Preparation station (optional)
                  <select
                    value={form.kitchenStationId || ""}
                    onChange={(event) => set({ kitchenStationId: event.target.value })}
                    disabled={saving || !prepStationsVerified}
                  >
                    <option value="">No preparation ticket</option>
                    {form.kitchenStationId && !prepStations.some((station) => station.id === form.kitchenStationId) && (
                      <option value={form.kitchenStationId} disabled>Saved station is unavailable — choose another</option>
                    )}
                    {prepStations.filter((station) => station.enabled === true).map((station) => (
                      <option key={station.id} value={station.id}>{station.name} · {station.type}</option>
                    ))}
                  </select>
                  <small>Choose a station only when staff must prepare this product. The local Bar does not infer kitchen work from its category. No preparation ticket keeps packaged products off the prep board.</small>
                  {prepStationError && <small role="alert" className="text-red-700">Could not verify prep stations: {prepStationError}</small>}
                  {prepStationsVerified && prepStations.length === 0 && <small>No stations are configured for this outlet. Set them up on the original Kitchen Stations page before routing preparation work.</small>}
                </label>
              )}
            </div>

            {(duplicateProduct || duplicateStock) && (
              <div className="hpos-inline-notice is-stack" role="status">
                <span>
                  <strong>Catalogue match:</strong>{" "}
                  {duplicateProduct ? `“${duplicateProduct.name}” is already a sellable product` : barcodeNeedle && String(duplicateStock.barcode || "").trim() === barcodeNeedle ? `barcode is already on stock “${duplicateStock.name}”` : `“${duplicateStock.name}” is already a stock item — link it instead of creating a second one`}
                </span>
                {duplicateProduct && onEditExisting && (
                  <button type="button" className="hpos-secondary-action" onClick={() => onEditExisting(duplicateProduct)}>
                    {duplicateProduct.archived_at ? "Review archived product" : "Open existing product"}
                  </button>
                )}
              </div>
            )}
            {stockBarcodeMatch && <div className="hpos-inline-notice is-stack" role="status">
              <span>Barcode belongs to {stockBarcodeMatch.name}{stockBarcodeMatch.is_active === false ? " (archived stock)" : " (stock)"}.</span>
              {onReviewStock && <button type="button" className="hpos-secondary-action" onClick={onReviewStock}>Review stock</button>}
            </div>}
            {packBarcodeMatches.map(({ size, existing, repeated }) => <div key={size} className="hpos-inline-notice is-stack" role="status">
              <span>{size}-pack barcode {repeated ? "is repeated in this form" : `belongs to ${existing?.name}${existing?.archived_at ? " (archived)" : ""}`}.</span>
              {existing && onEditExisting && <button type="button" className="hpos-secondary-action" onClick={() => onEditExisting(existing)}>
                {existing.archived_at ? "Review archived product" : "Open existing product"}
              </button>}
            </div>)}
            {!editing && !templateProduct && onUseTemplate && assistance.similar.length > 0 && (
              <div className="hpos-inline-notice is-stack">
                <span>Similar products. Review a template to reuse editable defaults.</span>
                {assistance.similar.map((row) => <button key={row.id} type="button"
                  className="hpos-secondary-action" onClick={() => onUseTemplate(row)}>
                  Use {row.name} · {row.category} as template
                </button>)}
              </div>
            )}

            {form.mode === "product" && !hasRecipe && !isPool && (
              <div className="hpos-inline-notice is-stack" role="status">
                <span>
                  <strong>Sizes &amp; extras: </strong>
                  {applicableModifiers.length > 0 ? (
                    <>offered at the Till for {form.category || "this category"}: {applicableModifiers.map((group) => group.name).join(", ")}.</>
                  ) : (
                    <>no modifier group covers {form.category || "this category"} yet. Add one for sizes (Small / Large) or extras instead of duplicating products.</>
                  )}
                </span>
                {onManageModifiers ? (
                  <button type="button" className="hpos-secondary-action" onClick={() => onManageModifiers()}>
                    Manage sizes &amp; extras
                  </button>
                ) : (
                  <span> Manage groups in Products › Modifiers.</span>
                )}
              </div>
            )}

            {!hasRecipe && (
              <>
                <h3>Stock</h3>
                <div className="hpos-service-form hpos-service-form--two">
                  <label className="is-wide">
                    Stock source
                    <select value={isPool ? "none" : form.stockChoice} onChange={(event) => set({ stockChoice: event.target.value })} disabled={isPool || (editing && form.stockChoice === "link")}>
                      <option value="create">Create matching stock</option>
                      <option value="link">Link existing stock</option>
                      <option value="none" disabled={form.mode === "stock-only"}>No stock tracking — sell without depleting anything</option>
                    </select>
                    {isPool ? <small>Pool tables never track stock. Cash only. This box is locked.</small> : <small>Creating copies the name, category and barcode once — edit the stock name first when one stock serves several products. Linking preserves the existing stock metadata unless you edit it in Stock. No tracking suits in-house food cooked by the tray, such as fatcakes: sales record revenue only, and you mark the product unavailable yourself when it runs out.</small>}
                  </label>
                  {form.stockChoice === "link" ? (
                    <label className="is-wide">
                      Existing stock item
                      <select value={form.linkStockId} onChange={(event) => set({ linkStockId: event.target.value })}>
                        <option value="">Choose a stock item…</option>
                        {inventoryItems.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.name} · {Number(row.current_stock || 0)} {row.unit || "each"}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : form.stockChoice === "create" ? (
                    <>
                      <label>
                        Stock item name
                        <input type="text" value={form.stockName} onChange={(event) => set({ stockName: event.target.value })} placeholder={form.name.trim() ? `Same as product (“${form.name.trim()}”)` : "Same as product"} />
                        <small>Name the counted thing, not the variation — for example stock “Russian” serves products “Russian (Full)” and “Russian (Half)”.</small>
                      </label>
                      <label>
                        Counted unit
                        <select value={form.unit} onChange={(event) => set({ unit: event.target.value })}>
                          {BAR_COUNTED_UNITS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        <small>Use kilograms or grams for weighed ingredients such as potatoes, litres for measured pours.</small>
                      </label>
                      <label>
                        Stock location
                        <select value={form.outletId} onChange={(event) => set({ outletId: event.target.value })}>
                          <option value="">Unassigned</option>
                          {outlets.filter((outlet) => outlet?.is_active !== false).map((outlet) => (
                            <option key={outlet.id} value={outlet.id}>
                              {outlet.name}{outlet.type === "beverage" ? " (Bar)" : ""}
                            </option>
                          ))}
                        </select>
                        <small>Packs need an active Bar location.</small>
                      </label>
                      {!editing && (
                        <label>
                          Opening quantity
                          <input type="number" min="0" step="any" value={form.openingStock} onChange={(event) => set({ openingStock: event.target.value })} placeholder="0" />
                          <small>Recorded once. Later changes use Receive or Count.</small>
                        </label>
                      )}
                      <label>
                        Low-stock threshold
                        <input type="number" min="0" step="any" value={form.reorderLevel} onChange={(event) => set({ reorderLevel: event.target.value })} placeholder="0" />
                      </label>
                      <label>
                        Unit cost ({currency}, optional)
                        <input type="number" min="0" step="any" value={form.unitCost} onChange={(event) => set({ unitCost: event.target.value })} placeholder="0.00" />
                      </label>
                      <label>
                        Stock selling price ({currency})
                        <input type="number" min="0" step="any" value={form.sellingPrice} onChange={(event) => set({ sellingPrice: event.target.value })} placeholder={form.price || "Same as selling price"} />
                        <small>Defaults to the selling price. Required above zero for Bar locations.</small>
                      </label>
                    </>
                  ) : (
                    <div className="hpos-inline-notice is-wide is-stack">
                      <span>
                        <strong>No stock tracking.</strong> This product sells at the Till without depleting anything and never runs out on its own — mark it unavailable when the tray is empty.
                        {editing && initialStock ? " Its previous stock item stays listed in Stock with its history." : ""}
                      </span>
                    </div>
                  )}
                  {editing && (
                    <div className="hpos-inline-notice is-wide">
                      Current quantity leads to Count or Receive actions in Stock — opening stock is never replayed by editing.
                    </div>
                  )}
                </div>

                {form.mode === "product" && form.stockChoice !== "none" && (
                  <>
                    <h3>Packs (optional)</h3>
                    {!outletIsBeverage ? (
                      <div className="hpos-inline-notice">
                        Assign the stock to an active Bar outlet to enable 6-packs, 12-packs and cases.
                      </div>
                    ) : (
                      <>
                        <div className="hpos-inline-notice">
                          Packs work for any counted unit: a 6-pack of fatcake portions removes 6 portions, just as a 6-pack of bottles removes 6 bottles. Sizes stay 6, 12 and 24.
                        </div>
                      <div style={{ display: "grid", gap: 10 }}>
                        {BAR_PACK_SIZES.map((size) => {
                          const key = `pack${size}`;
                          const barcodeKey = `${key}Barcode`;
                          return (
                            <div key={size} style={{ display: "grid", gap: 5 }}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={form[key] === true}
                                  onChange={(event) => set({ [key]: event.target.checked })}
                                />
                                {size === 24 ? "Case 24" : `${size}-pack`}
                              </label>
                              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                <input
                                  type="text"
                                  value={form[barcodeKey] || ""}
                                  onChange={(event) => set({ [barcodeKey]: event.target.value })}
                                  placeholder={`${size === 24 ? "Case 24" : `${size}-pack`} barcode (optional)`}
                                  autoComplete="off"
                                  style={{ flex: 1 }}
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setScanStatus(`Waiting for scanner input for ${size}-pack barcode…`);
                                    setScanTarget(barcodeKey);
                                  }}
                                  disabled={saving}
                                  aria-label={`Scan ${size}-pack barcode`}
                                >
                                  <ScanLine size={14} /> {scanTarget === barcodeKey ? "Scanning…" : "Scan"}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      </>
                    )}
                  </>
                )}
              </>
            )}

            <div className="hpos-inline-notice is-stack" role="status">
              <span>
                <strong>Review:</strong> {reviewSentence}
                {form.stockChoice === "create" && !editing && Number(form.openingStock || 0) > 0 && (
                  <> Opening {form.openingStock} is added once.</>
                )}
              </span>
            </div>
            {scanStatus && <div role="status" className="hpos-inline-notice">{scanStatus}</div>}
            {saveError && <ErrorNotice className="hpos-inline-error">{saveError}</ErrorNotice>}
            {unknownOutcome && (
              <div className="hpos-inline-notice is-stack" role="status">
                <span>
                  <strong>Outcome unknown — nothing was confirmed.</strong>{" "}
                  {localAuthority ? "Retry checks the saved local request using its original operation ID." : form.mode === "stock-only"
                    ? "Check Stock for this item before retrying; retrying blindly may duplicate it."
                    : form.stockChoice === "none"
                    ? "Check Products for this item before retrying; retrying blindly may duplicate it."
                    : "The details are locked until this operation is resolved. Retrying uses the original save identity."}{" "}
                </span>
                <button type="button" className="hpos-secondary-action" onClick={localAuthority ? retryLocalSave : () => save(false, true)} disabled={saving}>
                  {localAuthority ? "Retry saved change" : "I checked — retry"}
                </button>
              </div>
            )}
            {publicationNotice && (
              <div className="hpos-inline-notice is-stack" role="status">
                <span>{publicationNotice}</span>{" "}
                {publicationKey && (publicationNotice.includes("pending") || publicationNotice.includes("needs manager review")) && (
                  <button type="button" className="hpos-secondary-action" onClick={retryPublication} disabled={saving}>
                    Retry publication
                  </button>
                )}
              </div>
            )}
            <footer>
              <button type="button" className="hpos-secondary-action" onClick={() => onClose?.()} disabled={saving}>
                Cancel
              </button>
              {!editing && (
                <button type="button" className="hpos-secondary-action" onClick={() => save(true)} disabled={saving || (localAuthority && (unknownOutcome || !localListsVerified))}>
                  {saving ? "Saving…" : "Save & add another"}
                </button>
              )}
              <button type="button" className="hpos-primary-action" onClick={() => save(false)} disabled={saving || (localAuthority && (unknownOutcome || !localListsVerified))}>
                {saving ? "Saving…" : editing ? "Save changes" : "Save product"}
              </button>
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
