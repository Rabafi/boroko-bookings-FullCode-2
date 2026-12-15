// @ts-check
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  ArchiveRestore,
  BadgeDollarSign,
  ClipboardCheck,
  Clock3,
  PackagePlus,
  PackageSearch,
  PenLine,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TrendingDown,
  X,
} from "lucide-react";
import { useAccess, useSettings, useAuth } from "../../app-context";
import { canAccessCapability } from "../../../../shared/accessControl";
import { isBarOnlyMode } from "../../../../shared/propertyTypes";
import { createBarLocalRestaurantStockApi } from "./barLocalRestaurantStockApi";

const today = () => {
  const value = new Date();
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
};
const qty = (value) => Number(value || 0);
const formatLocalDateTime = (value) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : "—";
const isLow = (item) =>
  qty(item.reorder_level) > 0 &&
  qty(item.current_stock) <= qty(item.reorder_level);
const isEmpty = (item) => qty(item.current_stock) <= 0;
const INVENTORY_CATEGORIES = [
  "Beverages",
  "Fresh produce",
  "Meat & seafood",
  "Dairy & chilled",
  "Dry goods",
  "Frozen",
  "Bakery",
  "Prepared ingredients",
  "Packaging",
  "Cleaning & consumables",
  "Other",
];
const INVENTORY_UNITS = [
  "each",
  "g",
  "kg",
  "ml",
  "litre",
  "portion",
  "pack",
  "case",
  "bottle",
  "can",
  "keg",
];

const ACTION = {
  primary: {
    border: 0,
    background: "linear-gradient(135deg, #e8994e, #c96b3e)",
    color: "#251a20",
  },
  outline: {
    border: "1px solid rgba(255,255,255,.24)",
    background: "rgba(255,255,255,.09)",
    color: "#fff",
  },
};

export default function RestaurantStock() {
  const access = useAccess();
  const { settings } = useSettings();
  const { user } = useAuth();
  const navigate = useNavigate();
  const barOnly = isBarOnlyMode(settings);
  const localAuthority = settings?.authority_mode === "bar_local";
  const localScopeKey = localAuthority
    ? [settings?.id || settings?.lodge_id || "", settings?.outlet_id || "", user?.id || ""].join(":")
    : "cloud";
  const currentScopeKey = useRef(localScopeKey);
  currentScopeKey.current = localScopeKey;
  const loadSequence = useRef(0);
  const localStockPro = useMemo(() => {
    if (!localAuthority) return null;
    try {
      return createBarLocalRestaurantStockApi(window.api?.barLocal, {
        businessId: String(settings?.id || settings?.lodge_id || ""),
        outletId: String(settings?.outlet_id || ""),
        staffId: String(user?.id || ""),
      });
    } catch (error) {
      return { error };
    }
  }, [localAuthority, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.id]);
  const canManageInventory = canAccessCapability(access, "inventory.manage");
  const currency = settings?.currency || "P";
  const [tab, setTab] = useState("stock");
  const [items, setItems] = useState([]);
  const [lowStock, setLowStock] = useState([]);
  const [movements, setMovements] = useState([]);
  const [movementDate, setMovementDate] = useState(today);
  const [stocktakes, setStocktakes] = useState([]);
  const [stockReadVerified, setStockReadVerified] = useState(false);
  const [stockValuation, setStockValuation] = useState(null);
  const [stockValuationError, setStockValuationError] = useState("");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [adjusting, setAdjusting] = useState(null);
  const [adjustment, setAdjustment] = useState({ delta: "", notes: "", manager_pin: "", operation_id: "" });
  const [adjustmentOutcomeUnknown, setAdjustmentOutcomeUnknown] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editingItemOperation, setEditingItemOperation] = useState(null);
  const [editingItemOutcomeUnknown, setEditingItemOutcomeUnknown] = useState(false);
  const [newItem, setNewItem] = useState({
    name: "",
    category: "",
    opening_stock: "",
    unit: "each",
    reorder_level: "",
    unit_cost: "",
  });
  const [newItemOperationId, setNewItemOperationId] = useState(null);
  const [newItemOutcomeUnknown, setNewItemOutcomeUnknown] = useState(false);
  const [activeStocktake, setActiveStocktake] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async (selectedMovementDate = movementDate) => {
    const sequence = ++loadSequence.current;
    const scopeAtStart = localScopeKey;
    const isCurrent = () => sequence === loadSequence.current && (!localAuthority || scopeAtStart === currentScopeKey.current);
    setLoading(true);
    setError("");
    if (localAuthority) {
      setStockReadVerified(false);
      setItems([]);
      setLowStock([]);
      setMovements([]);
      setStocktakes([]);
      setStockValuation(null);
      setStockValuationError("");
    }
    try {
      if (localAuthority) {
        if (!localStockPro || localStockPro.error) {
          throw localStockPro?.error || new Error("The signed-in local Bar stock scope is unavailable.");
        }
        const inventory = localStockPro.inventory;
        const stockRead = await inventory.getItemsWithReadStatus();
        if (stockRead?.complete !== true || stockRead.source !== "bar_local" || !Array.isArray(stockRead.items)) {
          throw new Error("The local Bar stock read is incomplete. Refresh before relying on the list.");
        }
        const snapshot = await inventory.getRestaurantStockSnapshot(selectedMovementDate);
        if (snapshot?.complete !== true || !Number.isSafeInteger(snapshot.snapshot_watermark) || snapshot.snapshot_watermark < 0 ||
            !Array.isArray(snapshot.items) || !Array.isArray(snapshot.lowStock) || !Array.isArray(snapshot.movements) || !Array.isArray(snapshot.stocktakes)) {
          throw new Error("The local Bar stock snapshot is incomplete. Refresh before relying on the list.");
        }
        if (!isCurrent()) return;
        setItems(snapshot.items);
        setLowStock(snapshot.lowStock);
        setMovements(snapshot.movements);
        setStocktakes(snapshot.stocktakes);
        setStockReadVerified(true);
        try {
          const valuation = await inventory.getStockValuationReport(selectedMovementDate, selectedMovementDate);
          if (valuation?.complete !== true || !Number.isFinite(Number(valuation.valued_amount))) {
            throw new Error("The local stock valuation is incomplete.");
          }
          if (!isCurrent()) return;
          setStockValuation(valuation);
        } catch (valuationError) {
          if (!isCurrent()) return;
          setStockValuation(null);
          setStockValuationError(valuationError?.message || "Local stock valuation is unavailable.");
        }
        return;
      }
      const snapshot = window.api.inventory.getRestaurantStockSnapshot
        ? await window.api.inventory.getRestaurantStockSnapshot(
            selectedMovementDate,
          )
        : await Promise.all([
            window.api.inventory.getItems(),
            window.api.inventory.getLowStock(),
            window.api.inventory.getMovements({
              limit: 200,
              start_date: selectedMovementDate,
              end_date: selectedMovementDate,
            }),
            window.api.inventory.getStocktakes(12),
          ]).then(([items, lowStock, movements, stocktakes]) => ({
            items,
            lowStock,
            movements,
            stocktakes,
          }));
      if (snapshot?.error) throw new Error(snapshot.error);
      if (!isCurrent()) return;
      setItems(Array.isArray(snapshot?.items) ? snapshot.items : []);
      setLowStock(Array.isArray(snapshot?.lowStock) ? snapshot.lowStock : []);
      setMovements(
        Array.isArray(snapshot?.movements) ? snapshot.movements : [],
      );
      setStocktakes(
        Array.isArray(snapshot?.stocktakes) ? snapshot.stocktakes : [],
      );
      setStockReadVerified(true);
      setStockValuation(null);
      setStockValuationError("");
    } catch (err) {
      if (!isCurrent()) return;
      if (localAuthority) {
        setItems([]);
        setLowStock([]);
        setMovements([]);
        setStocktakes([]);
        setStockReadVerified(false);
        setStockValuation(null);
        setStockValuationError(err?.message || "Local stock valuation is unavailable.");
      }
      setError(err?.message || `Could not load ${barOnly ? "bar" : "restaurant"} inventory.`);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };
  useEffect(() => {
    load();
    return () => { loadSequence.current += 1; };
  }, [localAuthority, localStockPro]);

  const categories = useMemo(
    () =>
      [
        ...new Set(
          items
            .map((item) => String(item.category || "").trim())
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b)),
    [items],
  );
  const filtered = useMemo(
    () =>
      items.filter(
        (item) =>
          String(item.name || "")
            .toLowerCase()
            .includes(search.trim().toLowerCase()) &&
          (categoryFilter === "all" ||
            String(item.category || "") === categoryFilter),
      ),
    [items, search, categoryFilter],
  );
  const outOfStock = items.filter(isEmpty).length;
  const draftStocktakes = stocktakes.filter(
    (row) => row.status !== "posted",
  ).length;
  const stockValue = items.reduce((sum, item) => sum + qty(item.current_stock) * qty(item.latest_unit_cost ?? item.unit_cost), 0);
  const confirmedStockValue = localAuthority
    ? stockValuation && stockReadVerified
      ? `${Number(stockValuation.missing_cost_products || 0) > 0 ? "≥" : ""}${currency}${Number(stockValuation.valued_amount).toFixed(2)}`
      : "—"
    : `${currency}${stockValue.toFixed(2)}`;
  const stockValueDetail = localAuthority
    ? !stockReadVerified ? "Stock valuation is not verified"
      : !stockValuation ? (stockValuationError || "Stock valuation is unavailable")
        : Number(stockValuation.missing_cost_products || 0) > 0
          ? `${stockValuation.missing_cost_products} item(s) have no verified cost`
          : "Verified on-hand value at frozen cost"
    : "On-hand quantity at latest unit cost";
  const formInput =
    "mt-1 w-full rounded-xl border border-[#d7c9c8] bg-[#fffdfb] px-3 py-2 text-sm text-[#35242c] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]";

  const saveAdjustment = async () => {
    if (localAuthority && !stockReadVerified) {
      setError("Refresh and verify local stock before recording a stock change.");
      return;
    }
    const delta = Number(adjustment.delta);
    if (
      !adjusting ||
      !Number.isFinite(delta) ||
      delta === 0 ||
      !adjustment.notes.trim()
    ) {
      setError("Enter a non-zero quantity and a reason for this adjustment.");
      return;
    }
    if (localAuthority && delta < 0 && !/^\d{4,12}$/.test(adjustment.manager_pin)) {
      setError("A different authorised manager must enter a 4–12 digit PIN to approve waste or loss.");
      return;
    }
    setSaving(true);
    setError("");
    const scopeAtStart = localScopeKey;
    let localCommandSubmitted = false;
    try {
      const operationId = adjustment.operation_id || crypto.randomUUID();
      if (localAuthority) {
        if (!localStockPro || localStockPro.error) throw localStockPro?.error || new Error("The local Bar stock scope is unavailable.");
        localCommandSubmitted = true;
        const result = await localStockPro.inventory.adjustStock(
          adjusting.id, delta, adjustment.notes.trim(), null, operationId, adjustment.manager_pin,
        );
        if (!result?.success) {
          const failure = new Error(result?.error || "Could not record this local stock adjustment.");
          failure.outcome = result?.outcome;
          throw failure;
        }
      } else {
        const result = await window.api.inventory.adjustStock(
          adjusting.id, delta, adjustment.notes.trim(), null, operationId,
        );
        if (!result?.success) throw new Error(result?.error || "Could not record this adjustment.");
      }
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      setNotice(`Stock adjusted for ${adjusting.name}.`);
      setAdjusting(null);
      await load();
    } catch (err) {
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      if (localAuthority && localCommandSubmitted) {
        const definitelyNotSubmitted = /nothing was submitted/i.test(String(err?.message || ""));
        if (err?.outcome === "unknown" || (!definitelyNotSubmitted && !["refused", "terminal_refusal"].includes(err?.outcome))) setAdjustmentOutcomeUnknown(true);
        else setAdjustmentOutcomeUnknown(false);
      }
      setError(err?.message || "Could not record this adjustment.");
    } finally {
      setSaving(false);
    }
  };

  const createItem = async () => {
    if (localAuthority && !stockReadVerified) {
      setError("Refresh and verify the local Bar stock scope before adding an item.");
      return;
    }
    if (!newItem.name.trim()) {
      setError("Enter an inventory item name.");
      return;
    }
    setSaving(true);
    setError("");
    const scopeAtStart = localScopeKey;
    let localCommandSubmitted = false;
    try {
      if (localAuthority && (!localStockPro || localStockPro.error)) {
        throw localStockPro?.error || new Error("The local Bar stock scope is unavailable.");
      }
      const request = {
        name: newItem.name.trim(),
        category: newItem.category.trim() || null,
        current_stock: qty(newItem.opening_stock),
        unit: newItem.unit.trim() || "each",
        reorder_level: qty(newItem.reorder_level),
        unit_cost: newItem.unit_cost === "" ? null : Number(newItem.unit_cost),
        ...(localAuthority ? { outlet_id: settings?.outlet_id || null } : {}),
      };
      const requestKey = JSON.stringify(request);
      const operation = localAuthority
        ? (newItemOperationId?.payload === requestKey ? newItemOperationId : { id: crypto.randomUUID(), payload: requestKey })
        : null;
      if (localAuthority) setNewItemOperationId(operation);
      localCommandSubmitted = localAuthority;
      const result = localAuthority
        ? await localStockPro.inventory.createItem({ ...request, operation_id: operation.id })
        : await window.api.inventory.createItem(request);
      if (!result?.success) {
        const failure = new Error(result?.error || "Could not create inventory item.");
        failure.outcome = result?.outcome;
        throw failure;
      }
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      setNewItem({
        name: "",
        category: "",
        opening_stock: "",
        unit: "each",
        reorder_level: "",
        unit_cost: "",
      });
      setShowCreate(false);
      setNewItemOperationId(null);
      setNewItemOutcomeUnknown(false);
      setNotice(
        "Inventory item created. Link it to a Menu item when it becomes sellable.",
      );
      await load();
    } catch (err) {
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      if (localAuthority && localCommandSubmitted) {
        if (err?.outcome === "unknown" || !["refused", "terminal_refusal"].includes(err?.outcome)) setNewItemOutcomeUnknown(true);
        else setNewItemOutcomeUnknown(false);
      }
      setError(err?.message || "Could not create inventory item.");
    } finally {
      setSaving(false);
    }
  };

  const saveItemDetails = async () => {
    if (localAuthority && !stockReadVerified) {
      setError("Refresh and verify local stock before editing an item.");
      return;
    }
    if (!editing?.name?.trim()) {
      setError("Enter an inventory item name.");
      return;
    }
    setSaving(true);
    setError("");
    const scopeAtStart = localScopeKey;
    let localCommandSubmitted = false;
    try {
      if (localAuthority && (!localStockPro || localStockPro.error)) {
        throw localStockPro?.error || new Error("The local Bar stock scope is unavailable.");
      }
      const request = {
        name: editing.name.trim(),
        category: editing.category?.trim() || null,
        unit: editing.unit?.trim() || "each",
        reorder_level: qty(editing.reorder_level),
        unit_cost: qty(editing.unit_cost),
        ...(localAuthority ? {
          outlet_id: settings?.outlet_id || null,
          expected_version: Number(editing.product_version),
        } : {}),
      };
      const operation = localAuthority
        ? (editingItemOperation?.payload === JSON.stringify(request)
          ? editingItemOperation
          : { id: crypto.randomUUID(), payload: JSON.stringify(request) })
        : null;
      if (localAuthority) setEditingItemOperation(operation);
      localCommandSubmitted = localAuthority;
      const result = localAuthority
        ? await localStockPro.inventory.updateItem(editing.id, { ...request, operation_id: operation.id })
        : await window.api.inventory.updateItem(editing.id, request);
      if (!result?.success) {
        const failure = new Error(result?.error || "Could not update inventory item.");
        failure.outcome = result?.outcome;
        throw failure;
      }
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      setNotice(`Inventory details updated for ${editing.name}.`);
      setEditing(null);
      setEditingItemOperation(null);
      setEditingItemOutcomeUnknown(false);
      await load();
    } catch (err) {
      if (localAuthority && scopeAtStart !== currentScopeKey.current) return;
      if (localAuthority && localCommandSubmitted) {
        if (err?.outcome === "unknown" || !["refused", "terminal_refusal"].includes(err?.outcome)) setEditingItemOutcomeUnknown(true);
        else setEditingItemOutcomeUnknown(false);
      }
      setError(err?.message || "Could not update inventory item.");
    } finally {
      setSaving(false);
    }
  };

  const openStocktake = async (id) => {
    if (localAuthority) {
      setError("Local Bar counts are recorded as verified blind-count entries. Open Service stock to start a bottle or stock count.");
      return;
    }
    try {
      const result = await window.api.inventory.getStocktake(id);
      if (!result?.id) throw new Error("Could not open this stocktake.");
      setActiveStocktake({
        ...result,
        lines: (result.lines || []).map((line) => ({
          ...line,
          counted_qty: line.counted_qty ?? "",
        })),
      });
    } catch (err) {
      setError(err?.message || "Could not open this stocktake.");
    }
  };
  const startStocktake = async () => {
    if (localAuthority) {
      navigate("/hpos/stock");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await window.api.inventory.createStocktake({
        title: `${barOnly ? "Bar" : "Restaurant"} stocktake — ${today()}`,
      });
      if (!result?.success)
        throw new Error(result?.error || "Could not start a stocktake.");
      setNotice(
        "Stocktake started. Enter physical counts, save, then post when reviewed.",
      );
      await load();
      await openStocktake(result.stocktake_id || result.id);
    } catch (err) {
      setError(err?.message || "Could not start a stocktake.");
    } finally {
      setSaving(false);
    }
  };
  const saveCounts = async (post = false) => {
    if (!activeStocktake) return;
    if (localAuthority) {
      setError("Draft stocktakes are not supported for local Bar authority. Use Service stock to record a verified blind count.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const lines = activeStocktake.lines.map((line) => ({
        ...line,
        counted_qty: line.counted_qty === "" ? null : Number(line.counted_qty),
      }));
      const saved = await window.api.inventory.saveStocktakeCounts(
        activeStocktake.id,
        lines,
      );
      if (!saved?.success)
        throw new Error(saved?.error || "Could not save counts.");
      if (!post) {
        setNotice("Stocktake counts saved.");
        return;
      }
      const posted = await window.api.inventory.postStocktake(
        activeStocktake.id,
        `${barOnly ? "Bar" : "Restaurant"} physical stocktake`,
      );
      if (!posted?.success)
        throw new Error(posted?.error || "Could not post stocktake.");
      setNotice("Stocktake posted and inventory movements recorded.");
      setActiveStocktake(null);
      await load();
    } catch (err) {
      setError(err?.message || "Could not save stocktake.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl p-3 md:p-6">
      <section className="relative overflow-hidden rounded-[26px] bg-[linear-gradient(135deg,#241a22_0%,#3e2935_54%,#713c31_100%)] px-5 py-6 text-white shadow-[0_22px_48px_rgba(54,31,41,.24)] md:px-7">
        <div className="absolute -right-16 -top-24 h-64 w-64 rounded-full bg-white/5" />
        <div className="relative flex flex-wrap items-start justify-between gap-5">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-[.16em] text-white/60">
              Live stock health
            </p>
            <h2 className="mt-2 text-3xl font-black tracking-tight">
              Make the next stock decision
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-white/75">
              Review availability, count physical stock, investigate movement
              and act before service is affected.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => {
                void load();
              }}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-extrabold disabled:opacity-60"
              style={ACTION.outline}
            >
              <RefreshCw size={15} /> Reload stock data
            </button>
            {canManageInventory && (
              <>
                <button
                  onClick={() => {
                    setError("");
                    setNewItemOperationId(null);
                    setNewItemOutcomeUnknown(false);
                    setShowCreate(true);
                  }}
                  disabled={localAuthority && !stockReadVerified}
                  className="inline-flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm font-extrabold shadow-lg"
                  style={ACTION.primary}
                >
                  <PackagePlus size={16} /> Add inventory item
                </button>
                <button
                  onClick={startStocktake}
                  disabled={saving || (localAuthority && !stockReadVerified)}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/25 bg-white/10 px-3 py-2.5 text-sm font-extrabold text-white disabled:opacity-60"
                >
                  <ClipboardCheck size={16} /> {localAuthority ? "Count bottles & stock" : "Start stocktake"}
                </button>
              </>
            )}
          </div>
        </div>
        <div className="relative mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {[
            [
              "Tracked items",
              localAuthority && !stockReadVerified ? "—" : items.length,
              localAuthority && !stockReadVerified ? "Stock read not verified" : localAuthority && !items.length ? "No local stock records yet" : "Everything in the stock ledger",
              ArchiveRestore,
            ],
            [
              "Need attention",
              localAuthority && !stockReadVerified ? "—" : lowStock.length,
              localAuthority && !stockReadVerified ? "Stock read not verified" : localAuthority && !items.length ? "No local stock records yet" : lowStock.length
                ? "At or below reorder point"
                : "No reorder warnings",
              TrendingDown,
            ],
            [
              "Out of stock",
              localAuthority && !stockReadVerified ? "—" : outOfStock,
              localAuthority && !stockReadVerified ? "Stock read not verified" : localAuthority && !items.length ? "No local stock records yet" : outOfStock
                ? "Review linked menu availability"
                : "Nothing at zero",
              PackageSearch,
            ],
            [
              localAuthority ? "Count records" : "Open counts",
              localAuthority && !stockReadVerified ? "—" : localAuthority ? stocktakes.length : draftStocktakes,
              localAuthority && !stockReadVerified ? "Count status not verified" : localAuthority ? "Verified posted blind-count history" : draftStocktakes
                ? "Finish or review draft counts"
                : "No count awaiting review",
              Clock3,
            ],
            [
              "Stock value",
              confirmedStockValue,
              stockValueDetail,
              BadgeDollarSign,
            ],
          ].map(([label, value, detail, Icon]) => (
            <div
              key={label}
              className="rounded-2xl border border-white/10 bg-black/15 p-4"
            >
              <div className="flex items-center justify-between text-xs font-bold text-white/65">
                <span>{label}</span>
                <Icon size={16} />
              </div>
              <strong className="mt-2 block text-3xl leading-none">
                {value}
              </strong>
              <span className="mt-2 block text-[11px] text-white/60">
                {detail}
              </span>
            </div>
          ))}
        </div>
      </section>

      {(notice || error) && (
        <div
          className={`mt-4 rounded-2xl border px-4 py-3 text-sm font-semibold ${error ? "border-[#f2b4aa] bg-[#fff0ed] text-[#8b3027]" : "border-[#9cd7be] bg-[#eaf9f0] text-[#17613f]"}`}
        >
          {error || notice}
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2 rounded-2xl border border-[#decfd0] bg-[#f4ece8] p-2">
        {[
          ["stock", "Stock health"],
          ["movements", "Movement ledger"],
          ["stocktakes", localAuthority ? "Blind count history" : "Physical counts"],
        ].map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`rounded-xl px-4 py-2.5 text-sm font-extrabold transition ${tab === key ? "bg-[#35242c] text-white shadow-md" : "text-[#795f68] hover:bg-white/70"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-20 text-center text-sm font-semibold text-[#806d73]">
          Loading live inventory…
        </div>
      ) : localAuthority && !stockReadVerified ? (
        <section className="mt-5 rounded-[22px] border border-[#f2b4aa] bg-[#fff0ed] p-6 text-[#8b3027]">
          <h2 className="text-lg font-black">Local stock is unavailable</h2>
          <p className="mt-2 text-sm">The app could not verify this outlet’s stock, movement and count records. No empty or zero totals are being reported.</p>
          <button onClick={() => { void load(); }} className="mt-4 rounded-xl bg-white px-4 py-2.5 text-sm font-extrabold text-[#693c33]">Retry stock read</button>
        </section>
      ) : tab === "stock" ? (
        <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[linear-gradient(145deg,#fffdfb,#f7efeb)] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e8dcda] px-5 py-5">
            <div>
              <h2 className="text-lg font-black text-[#35242c]">
                Stock health
              </h2>
              <p className="mt-1 text-sm text-[#806d73]">
                Red rows need a purchasing, menu or count decision.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <label className="relative min-w-[240px]">
                <Search
                  className="absolute left-3 top-3 text-[#9a858b]"
                  size={16}
                />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search inventory…"
                  className="w-full rounded-xl border border-[#d9caca] bg-white py-2.5 pl-10 pr-3 text-sm text-[#35242c] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]"
                />
              </label>
              <select
                aria-label="Filter stock by category"
                value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}
                className="rounded-xl border border-[#d9caca] bg-white px-3 py-2.5 text-sm font-semibold text-[#5d464e] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]"
              >
                <option value="all">All categories</option>
                {categories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {lowStock.length > 0 && (
            <div className="mx-5 mt-5 flex items-start gap-3 rounded-2xl border border-[#f2c094] bg-[#fff1de] p-4 text-[#794017]">
              <TrendingDown className="mt-0.5 shrink-0" size={19} />
              <div>
                <strong>
                  {lowStock.length} item{lowStock.length === 1 ? "" : "s"} need
                  attention
                </strong>
                <p className="mt-1 text-sm">
                  Review a linked menu item, then use Purchasing or a physical
                  count to resolve it.
                </p>
              </div>
            </div>
          )}
          <div className="overflow-x-auto p-2">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="text-left text-[10px] font-extrabold uppercase tracking-[.11em] text-[#8b747c]">
                  <th className="px-4 py-3">Inventory item</th>
                  <th className="px-4 py-3">Service status</th>
                  <th className="px-4 py-3">On hand</th>
                  <th className="px-4 py-3">Reorder point</th>
                  <th className="px-4 py-3">Unit cost</th>
                  {canManageInventory && <th className="px-4 py-3" />}
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => {
                  const attention = isLow(item);
                  const empty = isEmpty(item);
                  return (
                    <tr
                      key={item.id}
                      className={`border-t border-[#eadfdd] ${attention ? "bg-[#fff7f3]" : ""}`}
                    >
                      <td className="px-4 py-4 font-extrabold text-[#35242c]">
                        {item.name}
                        <small className="mt-1 block font-medium text-[#907b82]">
                          {item.category || "Uncategorised"}
                        </small>
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${empty ? "bg-[#f8ddd7] text-[#9b352a]" : attention ? "bg-[#fff0c9] text-[#8d5a09]" : "bg-[#dff3e8] text-[#1d6947]"}`}
                        >
                          {empty
                            ? "Out of stock"
                            : attention
                              ? "Needs attention"
                              : "Ready for service"}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-4 font-black ${attention ? "text-[#aa3d2e]" : "text-[#246549]"}`}
                      >
                        {qty(item.current_stock)} {item.unit || "each"}
                      </td>
                      <td className="px-4 py-4 font-semibold text-[#6e5961]">
                        {qty(item.reorder_level) || "—"}
                      </td>
                      <td className="px-4 py-4 font-semibold text-[#6e5961]">
                        {item.latest_unit_cost != null
                          ? `${currency}${Number(item.latest_unit_cost).toFixed(2)} / ${item.unit || "unit"}`
                          : "—"}
                      </td>
                      {canManageInventory && (
                        <td className="px-4 py-4">
                          <div className="flex justify-end gap-2">
                            <button
                              onClick={() => {
                                setEditing({
                                  id: item.id,
                                  product_version: item.product_version,
                                  name: item.name || "",
                                  category: item.category || "",
                                  unit: item.unit || "each",
                                  reorder_level: item.reorder_level ?? "",
                                  unit_cost: item.latest_unit_cost ?? "",
                                });
                                setEditingItemOperation(null);
                                setEditingItemOutcomeUnknown(false);
                                setError("");
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d8c0b9] bg-white px-3 py-2 text-xs font-extrabold text-[#693c33] hover:border-[#d87945]"
                            >
                              <PenLine size={14} /> Edit
                            </button>
                            <button
                              onClick={() => {
                                setAdjusting(item);
                                setAdjustment({ delta: "", notes: "", manager_pin: "", operation_id: crypto.randomUUID() });
                                setAdjustmentOutcomeUnknown(false);
                                setError("");
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d8c0b9] bg-white px-3 py-2 text-xs font-extrabold text-[#693c33] hover:border-[#d87945]"
                            >
                              <SlidersHorizontal size={14} /> Adjust
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!filtered.length && (
                  <tr>
                    <td
                      colSpan={canManageInventory ? 6 : 5}
                      className="px-4 py-14 text-center text-[#806d73]"
                    >
                      {localAuthority && !items.length && !search.trim() && categoryFilter === "all"
                        ? "No local stock items yet. Add the first item to begin counting stock."
                        : "No inventory item matches that search."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : tab === "movements" ? (
        <Ledger
          movements={movements}
          currency={currency}
          date={movementDate}
          onDateChange={(value) => {
            setMovementDate(value);
            load(value);
          }}
        />
      ) : (
        <Counts
          rows={stocktakes}
          canManageInventory={canManageInventory}
          onOpen={openStocktake}
          emptyText={localAuthority ? "No local blind-count records yet." : "No physical counts have been started."}
        />
      )}

      {adjusting && (
        <Modal
          onClose={saving || adjustmentOutcomeUnknown ? null : () => setAdjusting(null)}
          title={`Adjust ${adjusting.name}`}
          subtitle="Every adjustment creates an auditable movement. Use a positive amount for stock in and a negative amount for waste, loss or breakage."
        >
          <label className="block text-sm font-bold text-[#5d464e]">
            Quantity change
            <input
              autoFocus
              className={formInput}
              type="number"
              step="0.01"
              value={adjustment.delta}
              disabled={adjustmentOutcomeUnknown}
              onChange={(e) => setAdjustment({ ...adjustment, delta: e.target.value, operation_id: crypto.randomUUID() })}
              placeholder="Use - for a reduction"
            />
          </label>
          <label className="mt-4 block text-sm font-bold text-[#5d464e]">
            Reason
            <textarea
              className={formInput}
              rows="3"
              value={adjustment.notes}
              disabled={adjustmentOutcomeUnknown}
              onChange={(e) => setAdjustment({ ...adjustment, notes: e.target.value, operation_id: crypto.randomUUID() })}
              placeholder="Physical count, breakage, spoilage…"
            />
          </label>
          {localAuthority && Number(adjustment.delta) < 0 && (
            <label className="mt-4 block text-sm font-bold text-[#5d464e]">
              Different manager approval PIN
              <input className={formInput} type="password" inputMode="numeric" autoComplete="off" value={adjustment.manager_pin} disabled={adjustmentOutcomeUnknown} onChange={(e) => setAdjustment({ ...adjustment, manager_pin: e.target.value })} />
              <small className="mt-1 block font-medium text-[#907b82]">A manager other than the person recording the loss must approve it.</small>
            </label>
          )}
          {adjustmentOutcomeUnknown && <p role="alert" className="mt-4 rounded-xl border border-[#f2c094] bg-[#fff1de] p-3 text-sm font-semibold text-[#794017]">The save outcome is unknown. Retry this exact adjustment before recording another one.</p>}
          <ModalActions
            onCancel={() => { setAdjusting(null); setAdjustmentOutcomeUnknown(false); }}
            onConfirm={saveAdjustment}
            confirmLabel={saving ? "Saving…" : adjustmentOutcomeUnknown ? "Retry exact adjustment" : "Record adjustment"}
            busy={saving}
            disableCancel={adjustmentOutcomeUnknown}
          />
        </Modal>
      )}
      {showCreate && (
        <Modal
          onClose={saving || newItemOutcomeUnknown ? null : () => setShowCreate(false)}
          title="Add inventory item"
          subtitle={localAuthority ? "Create a stock record for the authenticated Bar outlet. Enter only a physically checked opening quantity; supplier receipts keep the cost history current." : "Create a business-wide stock item. Its opening unit cost is an estimate; each supplier receipt updates the moving-average cost used for stock valuation."}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-bold text-[#5d464e] sm:col-span-2">
              Item name
              <input
                autoFocus
                className={formInput}
                value={newItem.name}
                disabled={newItemOutcomeUnknown}
                onChange={(e) =>
                  setNewItem({ ...newItem, name: e.target.value })
                }
              />
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Stock category
              <select
                className={formInput}
                value={newItem.category}
                disabled={newItemOutcomeUnknown}
                onChange={(e) =>
                  setNewItem({ ...newItem, category: e.target.value })
                }
              >
                <option value="">Choose category</option>
                {INVENTORY_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Counting unit
              <select
                className={formInput}
                value={newItem.unit}
                disabled={newItemOutcomeUnknown}
                onChange={(e) =>
                  setNewItem({ ...newItem, unit: e.target.value })
                }
              >
                {INVENTORY_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </label>
            {[
              ["Opening stock", "opening_stock", "0"],
              ["Reorder point", "reorder_level", "0"],
              ["Opening unit-cost estimate", "unit_cost", "0.00"],
            ].map(([label, key, placeholder]) => (
              <label
                key={key}
                className="block text-sm font-bold text-[#5d464e]"
              >
                {label}
                <input
                  className={formInput}
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder={placeholder}
                  value={newItem[key]}
                  disabled={newItemOutcomeUnknown}
                  onChange={(e) =>
                    setNewItem({ ...newItem, [key]: e.target.value })
                  }
                />
              </label>
            ))}
          </div>
          {newItemOutcomeUnknown && <p role="alert" className="mt-4 rounded-xl border border-[#f2c094] bg-[#fff1de] p-3 text-sm font-semibold text-[#794017]">The save outcome is unknown. Retry with these unchanged details before creating another item.</p>}
          <ModalActions
            onCancel={() => setShowCreate(false)}
            onConfirm={createItem}
            confirmLabel={saving ? "Creating…" : newItemOutcomeUnknown ? "Retry exact save" : "Create inventory item"}
            busy={saving}
            disableCancel={newItemOutcomeUnknown}
          />
        </Modal>
      )}
      {editing && (
        <Modal
          onClose={saving || editingItemOutcomeUnknown ? null : () => setEditing(null)}
          title={`Edit ${editing.name}`}
          subtitle="Update the catalogue details and reorder point. Record real stock changes through Adjust, Purchasing or a physical count."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-bold text-[#5d464e] sm:col-span-2">
              Item name
              <input
                autoFocus
                className={formInput}
                value={editing.name}
                disabled={editingItemOutcomeUnknown}
                onChange={(e) =>
                  setEditing({ ...editing, name: e.target.value })
                }
              />
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Stock category
              <select
                className={formInput}
                value={editing.category}
                disabled={editingItemOutcomeUnknown}
                onChange={(e) =>
                  setEditing({ ...editing, category: e.target.value })
                }
              >
                {editing.category &&
                  !INVENTORY_CATEGORIES.includes(editing.category) && (
                    <option value={editing.category}>{editing.category}</option>
                  )}
                {INVENTORY_CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Counting unit
              <select
                className={formInput}
                value={editing.unit}
                disabled={editingItemOutcomeUnknown}
                onChange={(e) =>
                  setEditing({ ...editing, unit: e.target.value })
                }
              >
                {editing.unit && !INVENTORY_UNITS.includes(editing.unit) && (
                  <option value={editing.unit}>{editing.unit}</option>
                )}
                {INVENTORY_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {unit}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Reorder point
              <input
                className={formInput}
                type="number"
                min="0"
                step="0.01"
                value={editing.reorder_level}
                disabled={editingItemOutcomeUnknown}
                onChange={(e) =>
                  setEditing({ ...editing, reorder_level: e.target.value })
                }
              />
            </label>
            <label className="block text-sm font-bold text-[#5d464e]">
              Current unit cost
              <input
                className={formInput}
                type="number"
                min="0"
                step="0.0001"
                value={editing.unit_cost}
                disabled={editingItemOutcomeUnknown}
                onChange={(e) =>
                  setEditing({ ...editing, unit_cost: e.target.value })
                }
              />
              <small className="mt-1 block font-medium text-[#907b82]">
                Cost for one {editing.unit || "unit"}; the next supplier receipt
                can update it.
              </small>
            </label>
          </div>
          {editingItemOutcomeUnknown && <p role="alert" className="mt-4 rounded-xl border border-[#f2c094] bg-[#fff1de] p-3 text-sm font-semibold text-[#794017]">The save outcome is unknown. Retry with these unchanged details before editing another item.</p>}
          <ModalActions
            onCancel={() => setEditing(null)}
            onConfirm={saveItemDetails}
            confirmLabel={saving ? "Saving…" : editingItemOutcomeUnknown ? "Retry exact save" : "Save item details"}
            busy={saving}
            disableCancel={editingItemOutcomeUnknown}
          />
        </Modal>
      )}
      {activeStocktake && (
        <Modal
          onClose={saving ? null : () => setActiveStocktake(null)}
          wide
          title={activeStocktake.title || "Physical stocktake"}
          subtitle="Enter what is physically present. Save counts for review; posting creates the audited variance movements."
        >
          <div className="max-h-[54vh] overflow-y-auto rounded-xl border border-[#e2d4d2]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-[#f6eee9] text-left text-[10px] font-extrabold uppercase tracking-[.1em] text-[#806b73]">
                <tr>
                  <th className="p-3">Item</th>
                  <th className="p-3">Expected</th>
                  <th className="p-3">Counted</th>
                </tr>
              </thead>
              <tbody>
                {activeStocktake.lines.map((line, index) => (
                  <tr
                    key={line.id || line.item_id}
                    className="border-t border-[#ecdfdc]"
                  >
                    <td className="p-3 font-bold text-[#35242c]">
                      {line.item_name}
                      <small className="block font-medium text-[#8b767d]">
                        {line.item_unit}
                      </small>
                    </td>
                    <td className="p-3 font-semibold text-[#67535b]">
                      {line.expected_qty}
                    </td>
                    <td className="p-3">
                      <input
                        className="w-32 rounded-lg border border-[#d9caca] bg-white px-2 py-1.5 outline-none focus:border-[#d87945]"
                        type="number"
                        step="0.01"
                        value={line.counted_qty}
                        onChange={(e) =>
                          setActiveStocktake({
                            ...activeStocktake,
                            lines: activeStocktake.lines.map((row, i) =>
                              i === index
                                ? { ...row, counted_qty: e.target.value }
                                : row,
                            ),
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveStocktake(null)}
              className="rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52]"
            >
              Close
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => saveCounts(false)}
              className="rounded-xl border border-[#d8c8c7] bg-[#f7eee9] px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-60"
            >
              Save counts
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => saveCounts(true)}
              className="rounded-xl bg-[#d87945] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-60"
            >
              {saving ? "Posting…" : "Post stocktake"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Ledger({ movements, currency, date, onDateChange }) {
  return (
    <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffdfb] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#e8dcda] px-5 py-5">
        <div>
          <h2 className="text-lg font-black text-[#35242c]">Movement ledger</h2>
          <p className="mt-1 text-sm text-[#806d73]">
            Stock changes for the selected local business day, including
            recipe-sale ingredient deductions.
          </p>
        </div>
        <label className="grid gap-1 text-[10px] font-extrabold uppercase tracking-[.1em] text-[#806b73]">
          Date
          <input
            type="date"
            value={date}
            onChange={(event) => onDateChange(event.target.value)}
            className="rounded-xl border border-[#d9caca] bg-white px-3 py-2 text-sm font-semibold normal-case tracking-normal text-[#35242c] outline-none focus:border-[#d87945] focus:ring-2 focus:ring-[#f4d2bb]"
          />
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[700px] text-sm">
          <thead className="bg-[#f6eee9] text-left text-[10px] font-extrabold uppercase tracking-[.1em] text-[#806b73]">
            <tr>
              {["When", "Item", "Movement", "Quantity", "Reason"].map(
                (label) => (
                  <th key={label} className="px-4 py-3">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {movements.map((row) => (
              <tr key={row.id} className="border-t border-[#ecdfdc]">
                <td className="px-4 py-3 text-[#735e66]">
                  {formatLocalDateTime(row.created_at)}
                </td>
                <td className="px-4 py-3 font-bold text-[#35242c]">
                  {row.item_name || row.inventory_item_name || "Inventory item"}
                </td>
                <td className="px-4 py-3">
                  <span className="rounded-full bg-[#f2e5df] px-2.5 py-1 text-[10px] font-extrabold text-[#6d4037]">
                    {row.movement_type || row.type || "movement"}
                  </span>
                </td>
                <td className="px-4 py-3 font-extrabold text-[#473039]">
                  {row.quantity ?? row.delta ?? "—"}
                </td>
                <td className="px-4 py-3 text-[#735e66]">{row.notes || "—"}</td>
              </tr>
            ))}
            {!movements.length && (
              <tr>
                <td
                  colSpan="5"
                  className="px-4 py-14 text-center text-[#806d73]"
                >
                  No stock movements for this date.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function Counts({ rows, canManageInventory, onOpen, emptyText = "No physical counts have been started." }) {
  return (
    <section className="mt-5 overflow-hidden rounded-[22px] border border-[#decfd0] bg-[#fffdfb] shadow-[0_12px_28px_rgba(65,38,48,.08)]">
      <div className="border-b border-[#e8dcda] px-5 py-5">
        <h2 className="text-lg font-black text-[#35242c]">Physical counts</h2>
        <p className="mt-1 text-sm text-[#806d73]">
          Draft counts remain separate from stock until a manager reviews and
          posts them.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead className="bg-[#f6eee9] text-left text-[10px] font-extrabold uppercase tracking-[.1em] text-[#806b73]">
            <tr>
              {["Stocktake", "Status", "Started", ""].map((label) => (
                <th key={label} className="px-4 py-3">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-[#ecdfdc]">
                <td className="px-4 py-4 font-bold text-[#35242c]">
                  {row.title || "Stocktake"}
                </td>
                <td className="px-4 py-4">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${row.status === "posted" ? "bg-[#dff3e8] text-[#1d6947]" : "bg-[#fff0c9] text-[#8d5a09]"}`}
                  >
                    {row.status || "draft"}
                  </span>
                </td>
                <td className="px-4 py-4 text-[#735e66]">
                  {formatLocalDateTime(row.created_at)}
                </td>
                <td className="px-4 py-4 text-right">
                  {canManageInventory && row.status !== "posted" && (
                    <button
                      onClick={() => onOpen(row.id)}
                      className="rounded-lg border border-[#d8c0b9] bg-white px-3 py-2 text-xs font-extrabold text-[#693c33]"
                    >
                      Open count
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td
                  colSpan="4"
                  className="px-4 py-14 text-center text-[#806d73]"
                >
                  {emptyText}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function Modal({ title, subtitle, children, wide = false, onClose }) {
  useEffect(() => {
    if (!onClose) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[2000] grid place-items-center overflow-y-auto bg-[#241920]/65 p-4"
      onMouseDown={(event) => {
        if (onClose && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="restaurant-stock-dialog-title"
        className={`relative my-5 w-full ${wide ? "max-w-4xl" : "max-w-xl"} rounded-[24px] border border-white/20 bg-[#fffaf7] p-6 shadow-2xl`}
      >
        <h2
          id="restaurant-stock-dialog-title"
          className="pr-12 text-xl font-black text-[#35242c]"
        >
          {title}
        </h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="absolute right-5 top-5 grid h-10 w-10 place-items-center rounded-xl border border-[#decfd0] bg-white text-[#6d565e] transition hover:border-[#d87945] hover:text-[#9b4a34]"
          >
            <X size={18} />
          </button>
        )}
        <p className="mt-2 text-sm leading-6 text-[#79656d]">{subtitle}</p>
        <div className="mt-5">{children}</div>
      </div>
    </div>
  );
}
function ModalActions({ onCancel, onConfirm, confirmLabel, busy, disableCancel = false }) {
  return (
    <div className="mt-6 flex justify-end gap-2">
      <button
        type="button"
        disabled={busy || disableCancel}
        onClick={onCancel}
        className="rounded-xl border border-[#d8c8c7] bg-white px-4 py-2.5 text-sm font-extrabold text-[#604a52] disabled:opacity-50"
      >
        Cancel
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onConfirm}
        className="rounded-xl bg-[#d87945] px-4 py-2.5 text-sm font-extrabold text-[#291b21] disabled:opacity-60"
      >
        {confirmLabel}
      </button>
    </div>
  );
}
