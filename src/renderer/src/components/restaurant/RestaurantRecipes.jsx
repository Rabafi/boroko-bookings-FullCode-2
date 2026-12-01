// @ts-check
import { useState, useEffect } from "react";
import { useSearchParams } from "react-router";
import { Plus, Pencil, Trash2, X } from "lucide-react";
import { ErrorNotice } from "../shared/ErrorNotice";
import { useAccess, useSettings } from "../../app-context";
import { canAccessCapability } from "../../../../shared/accessControl";
import { createBarLocalRecipesApi } from "./barLocalRecipesApi.js";

/** Recipe lines returned by get_restaurant_recipes or the locally checked recipe loader; remote IPC/RPC rows are not validated here. */
/** @typedef {{id?: string|null, inventory_item_id: string|null, name?: string|null, ingredient_name?: string|null, inventory_item_name?: string|null, quantity: number|string, unit?: string|null, unit_cost?: number|string|null, recipe_unit_cost?: number|string|null, latest_unit_cost?: number|string|null, wastage_pct?: number|string|null, waste_percent?: number|string|null, sort_order?: number}} RestaurantRecipeIngredientReadView */
/** Recipe rows from `pos:getRecipes`; the main producer forwards RPC/cache rows as expected data without runtime validation. */
/** @typedef {{id: string, name?: string|null, menu_item_id?: string|null, menu_item_name?: string|null, version?: number|null, serving_size?: number|string|null, selling_price?: number|string|null, ingredients?: RestaurantRecipeIngredientReadView[]|null}} RestaurantRecipeReadView */
/** Menu rows consumed by this editor; both online/cache data and local API projections are expected data, not renderer validation. */
/** @typedef {{id: string, name: string, price?: number|string|null, active?: boolean}} RestaurantRecipeMenuItemReadView */
/** Inventory rows consumed by this editor; the IPC producer may return cache-backed records. */
/** @typedef {{id: string, name: string, unit?: string|null, current_stock?: unknown, latest_unit_cost?: unknown}} RestaurantRecipeInventoryItemReadView */
/** Recipe form values preserve the component's existing string inputs and payload coercions. */
/** @typedef {{inventory_item_id: string, quantity: string, unit: string, waste_percent: string, unit_cost: string}} RestaurantRecipeIngredientFormView */
/** @typedef {{name: string, menu_item_id: string, serving_size: string, ingredients: RestaurantRecipeIngredientFormView[]}} RestaurantRecipeFormView */
/** Request shape accepted by main `pos:saveRecipe`; no renderer payload validation is added. */
/** @typedef {{id?: string, version?: number, name: string, menu_item_id: string|null, serving_size: string|null, ingredients: Array<{inventory_item_id: string|null, quantity: number, unit: string|null, waste_percent: number, sort_order: number}>}} RestaurantRecipeSaveRequestView */
/** Handler result forms forwarded to this page; raw IPC values are not validated. */
/** @typedef {{success?: boolean, error?: string, recipe?: RestaurantRecipeReadView}} RestaurantRecipeMutationResultView */
/** Row returned by the existing local API's checked pendingAll projection. */
/** @typedef {{productId: string, operationId: string, payload: unknown}} RestaurantPendingRecipeOperationView */
/** Local API load result after its completeness, scope, and row guards pass. */
/** @typedef {{recipes: RestaurantRecipeReadView[], menuItems: RestaurantRecipeMenuItemReadView[], inventoryItems: RestaurantRecipeInventoryItemReadView[]}} RestaurantLocalRecipeLoadView */
/** Error.message is read by the existing catch fallbacks; rejection values remain otherwise unvalidated. */
/** Error rejections are expected to expose message; this view does not validate the rejection value. */
/** @typedef {{message?: string|null}} RestaurantRecipeErrorReadView */

export default function RestaurantRecipes() {
  const [searchParams] = useSearchParams();
  const access = useAccess();
  const { settings } = useSettings();
  const localAuthority = settings?.authority_mode === 'bar_local';
  const canManageLocal = canAccessCapability(access, 'pos.menu_manage');
  const [recipes, setRecipes] = useState(/** @type {RestaurantRecipeReadView[]} */ ([]));
  const [menuItems, setMenuItems] = useState(/** @type {RestaurantRecipeMenuItemReadView[]} */ ([]));
  const [inventoryItems, setInventoryItems] = useState(/** @type {RestaurantRecipeInventoryItemReadView[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState(/** @type {RestaurantRecipeReadView|null} */ (null));
  const [form, setForm] = useState(/** @type {RestaurantRecipeFormView} */ ({
    name: "",
    menu_item_id: "",
    serving_size: "",
    ingredients: [],
  }));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingLocal, setPendingLocal] = useState(/** @type {RestaurantPendingRecipeOperationView[]} */ ([]));

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    const menuItemId = searchParams.get("menu_item_id");
    if (!menuItemId) return;
    setEditingRecipe(null);
    setForm({
      name: searchParams.get("recipe_name") || "",
      menu_item_id: menuItemId,
      serving_size: "1",
      ingredients: [
        { inventory_item_id: "", quantity: "", unit: "", waste_percent: "", unit_cost: "" },
      ],
    });
    setError("");
    setNotice(
      "Add the ingredients used for one serving. Saving the recipe will make this menu item available at Till.",
    );
    setShowForm(true);
  }, [searchParams]);

  async function loadData() {
    try {
      setLoading(true);
      setError("");
      if (localAuthority) {
        if (!canManageLocal) throw new Error('This local Bar login cannot manage recipe configuration. Sign in with a manager who has Menu management permission.');
        const api = createBarLocalRecipesApi(window.api?.barLocal, { businessId: String(settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(access?.user?.id || '') });
        const result = /** @type {RestaurantLocalRecipeLoadView} */ (await api.load());
        setRecipes(result.recipes);
        setMenuItems(result.menuItems);
        setInventoryItems(result.inventoryItems);
        setPendingLocal(api.pendingAll(window.localStorage));
        return;
      }
      const [r, m, inventory] = await Promise.all([
        window.api.pos.getRecipes(),
        window.api.pos.getMenuItems(),
        window.api.inventory.getItems(),
      ]);
      // Main forwards recipe JSON/cache rows without validating their object shapes.
      setRecipes(/** @type {RestaurantRecipeReadView[]} */ (Array.isArray(r) ? r : []));
      setMenuItems(/** @type {RestaurantRecipeMenuItemReadView[]} */ (Array.isArray(m) ? m : []));
      setInventoryItems(/** @type {RestaurantRecipeInventoryItemReadView[]} */ (Array.isArray(inventory) ? inventory : []));
    } catch (err) {
      console.error("Failed to load recipes:", err);
      setError((/** @type {RestaurantRecipeErrorReadView} */ (err)).message || "Could not load recipes and stock ingredients.");
    } finally {
      setLoading(false);
    }
  }

  function openNew() {
    setEditingRecipe(null);
    setForm({
      name: "",
      menu_item_id: "",
      serving_size: "",
      ingredients: [
        { inventory_item_id: "", quantity: "", unit: "", waste_percent: "", unit_cost: "" },
      ],
    });
    setShowForm(true);
  }

  /** @param {RestaurantRecipeReadView} recipe */
  function openEdit(recipe) {
    setEditingRecipe(recipe);
    setForm({
      name: recipe.name || recipe.menu_item_name || "",
      menu_item_id: recipe.menu_item_id || "",
      serving_size: recipe.serving_size || "",
      ingredients:
        (recipe.ingredients || []).length > 0
          ? recipe.ingredients.map((i) => ({
              inventory_item_id: i.inventory_item_id || "",
              quantity: i.quantity || "",
              unit: i.unit || "",
              waste_percent: i.wastage_pct || i.waste_percent || "",
              unit_cost: i.unit_cost || i.recipe_unit_cost || "",
            }))
          : [
              {
                inventory_item_id: "",
                quantity: "",
                unit: "",
                waste_percent: "",
                unit_cost: "",
              },
            ],
    });
    setShowForm(true);
  }

  function addIngredient() {
    setForm({
      ...form,
      ingredients: [
        ...form.ingredients,
        { inventory_item_id: "", quantity: "", unit: "", waste_percent: "", unit_cost: "" },
      ],
    });
  }

  /** @param {number} index @param {keyof RestaurantRecipeIngredientFormView} field @param {string} value */
  function updateIngredient(index, field, value) {
    const updated = [...form.ingredients];
    updated[index] = { ...updated[index], [field]: value };
    setForm({ ...form, ingredients: updated });
  }

  /** @param {number} index */
  function removeIngredient(index) {
    if (form.ingredients.length <= 1) return;
    setForm({
      ...form,
      ingredients: form.ingredients.filter((_, i) => i !== index),
    });
  }

  async function saveRecipe() {
    if (!form.name.trim() && !localAuthority) return;
    const validIngredients = form.ingredients.filter(
      (i) => i.inventory_item_id && Number(i.quantity) > 0,
    );
    if (validIngredients.length === 0) {
      setError(
        "Add at least one stock ingredient with a quantity greater than zero.",
      );
      return;
    }
    /** @type {RestaurantRecipeSaveRequestView} */
    const payload = {
      name: form.name.trim(),
      menu_item_id: form.menu_item_id || null,
      serving_size: form.serving_size || null,
      ingredients: validIngredients.map((i, idx) => ({
        inventory_item_id: i.inventory_item_id || null,
        quantity: Number(i.quantity) || 0,
        unit: i.unit || null,
        waste_percent: Number(i.waste_percent) || 0,
        sort_order: idx,
      })),
    };
    try {
      setSaving(true);
      setError("");
      setNotice("");
      if (localAuthority) {
        if (!canManageLocal) throw new Error('Menu management permission is required to save a local Bar recipe.')
        if (!form.menu_item_id) throw new Error('Choose the Bar product this recipe produces.')
        if (validIngredients.some((line) => !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(String(line.unit_cost || inventoryItems.find((item) => item.id === line.inventory_item_id)?.latest_unit_cost || '')))) {
          throw new Error('Enter a valid unit cost for each stock ingredient. Use the current local stock cost shown beside the ingredient when it is available.')
        }
        const savedRecipe = recipes.find((recipe) => recipe.menu_item_id === form.menu_item_id)
        const localPayload = {
          product_id: form.menu_item_id,
          expected_version: Number(savedRecipe?.version || 0),
          lines: validIngredients.map((line) => ({
            ingredient_product_id: line.inventory_item_id,
            quantity: String(line.quantity).trim(),
            unit_cost: String(line.unit_cost || inventoryItems.find((item) => item.id === line.inventory_item_id)?.latest_unit_cost || '0.00').trim()
          }))
        }
        const api = createBarLocalRecipesApi(window.api?.barLocal, { businessId: String(settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(access?.user?.id || '') })
        await api.save(window.localStorage, localPayload)
        setShowForm(false)
        setEditingRecipe(null)
        setNotice(`Recipe ${savedRecipe ? 'updated' : 'created'} in the local Bar catalogue.`)
        await loadData()
        return
      }
      if (editingRecipe) {
        payload.id = editingRecipe.id;
        payload.version = (editingRecipe.version || 1) + 1;
      }
      const result = /** @type {RestaurantRecipeMutationResultView} */ (await window.api.pos.saveRecipe(payload));
      if (result?.success === false)
        throw new Error(result.error || "Could not save recipe.");
      setShowForm(false);
      setEditingRecipe(null);
      setNotice(
        `Recipe ${editingRecipe ? "updated" : "created"} and linked ingredient quantities saved.`,
      );
      await loadData();
    } catch (err) {
      console.error("Failed to save recipe:", err);
      if (localAuthority) {
        try {
          const api = createBarLocalRecipesApi(window.api?.barLocal, { businessId: String(settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(access?.user?.id || '') })
          setPendingLocal(api.pendingAll(window.localStorage))
        } catch { /* The primary save error remains visible. */ }
      }
      setError((/** @type {RestaurantRecipeErrorReadView} */ (err)).message || "Could not save recipe.");
    } finally {
      setSaving(false);
    }
  }

  /** @param {string} id */
  async function deleteRecipe(id) {
    if (!confirm("Delete this recipe?")) return;
    try {
      setError("");
      setNotice("");
      if (localAuthority) {
        if (!canManageLocal) throw new Error('Menu management permission is required to remove a local Bar recipe.')
        const recipe = recipes.find((row) => row.id === id)
        if (!recipe) throw new Error('The local recipe changed or was removed. Refresh before continuing.')
        const api = createBarLocalRecipesApi(window.api?.barLocal, { businessId: String(settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(access?.user?.id || '') })
        await api.save(window.localStorage, { product_id: String(id), expected_version: Number(recipe.version), lines: [] })
        setNotice('Recipe removed from the local Bar catalogue.')
        await loadData()
        return
      }
      const result = /** @type {RestaurantRecipeMutationResultView} */ (await window.api.pos.deleteRecipe(id));
      if (result?.success === false)
        throw new Error(result.error || "Could not delete recipe.");
      setNotice("Recipe deleted.");
      await loadData();
    } catch (err) {
      console.error("Failed to delete recipe:", err);
      setError((/** @type {RestaurantRecipeErrorReadView} */ (err)).message || "Could not delete recipe.");
    }
  }

  return (
    <div className="restaurant-native-page">
      <div className="restaurant-native-hero">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            {localAuthority ? 'Bar Recipes & Costing' : 'Recipes & Costing'}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {localAuthority ? 'Build each Bar product recipe from counted local stock and cost it from the local snapshot.' : 'Create, edit, and cost recipes'}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={openNew}
            disabled={localAuthority && !canManageLocal}
            className="bb-btn-primary text-sm flex items-center gap-1.5"
          >
            <Plus size={14} /> New Recipe
          </button>
          <button onClick={loadData} className="bb-btn-outline text-sm">
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <ErrorNotice className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </ErrorNotice>
      )}
      {notice && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {localAuthority && pendingLocal.map((operation) => <div key={operation.operationId} role="status" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        Recipe operation {operation.operationId} has an unresolved local result. Retry the saved operation before changing this recipe.
      <button className="ml-3 rounded bg-amber-800 px-3 py-1 font-semibold text-white" onClick={async () => { try { const api = createBarLocalRecipesApi(window.api?.barLocal, { businessId: String(settings?.id || ''), outletId: String(settings?.outlet_id || ''), staffId: String(access?.user?.id || '') }); await api.retry(window.localStorage, operation.productId); setNotice('The saved recipe operation was confirmed.'); await loadData() } catch (err) { setError((/** @type {RestaurantRecipeErrorReadView} */ (err)).message || 'The saved recipe remains unresolved.') } }}>Retry same operation</button>
      </div>)}

      {loading ? (
        <div className="restaurant-native-loading">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
        </div>
      ) : recipes.length === 0 ? (
        <div className="restaurant-native-empty">
          <p className="text-gray-500 text-lg mb-2">No recipes configured</p>
          <p className="text-gray-400 text-sm">
            Click "New Recipe" to create your first recipe
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {recipes.map((recipe) => {
            const totalCost = (recipe.ingredients || []).reduce(
              (sum, ing) =>
                sum +
                (ing.quantity || 0) *
                  (ing.recipe_unit_cost ??
                    ing.unit_cost ??
                    ing.latest_unit_cost ??
                    0) *
                  (1 + (ing.wastage_pct || ing.waste_percent || 0) / 100),
              0,
            );
            const sellingPrice = recipe.selling_price || 0;
            const margin =
              sellingPrice > 0
                ? (((sellingPrice - totalCost) / sellingPrice) * 100).toFixed(1)
                : null;

            return (
              <div key={recipe.id} className="bb-card p-5">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="font-semibold text-gray-900">
                      {recipe.name || recipe.menu_item_name}
                    </h3>
                    {Number(recipe.version) > 1 && (
                      <span className="text-xs text-gray-400">
                        Recipe revision {recipe.version}
                      </span>
                    )}
                    {recipe.menu_item_name && (
                      <p className="text-xs text-gray-500">
                        Linked menu item: {recipe.menu_item_name}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="flex gap-3 text-sm">
                      <div className="text-right">
                        <div className="text-gray-500 text-xs">Cost</div>
                        <div className="font-medium">
                          P {totalCost.toFixed(2)}
                        </div>
                      </div>
                      {sellingPrice > 0 && (
                        <div className="text-right">
                          <div className="text-gray-500 text-xs">Selling</div>
                          <div className="font-medium">
                            P {sellingPrice.toFixed(2)}
                          </div>
                        </div>
                      )}
                      {margin != null && (
                        <div className="text-right">
                          <div className="text-gray-500 text-xs">Margin</div>
                          <div
                            className={`font-medium ${Number(margin) < 30 ? "text-red-600" : Number(margin) < 60 ? "text-amber-600" : "text-emerald-600"}`}
                          >
                            {margin}%
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="flex gap-1">
                    {!localAuthority || canManageLocal ? <button
                        onClick={() => openEdit(recipe)}
                        className="text-gray-400 hover:text-blue-600 p-1"
                      >
                        <Pencil size={14} />
                    </button> : null}
                    {(!localAuthority || canManageLocal) && <button
                        onClick={() => deleteRecipe(recipe.id)}
                        className="text-gray-400 hover:text-red-600 p-1"
                      >
                        <Trash2 size={14} />
                    </button>}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                  {(recipe.ingredients || []).map((ing, i) => (
                    <div
                      key={i}
                      className="bg-gray-50 rounded-lg px-3 py-2 text-sm"
                    >
                      <div className="font-medium">
                        {ing.name ||
                          ing.ingredient_name ||
                          ing.inventory_item_name ||
                          "Stock item"}
                      </div>
                      <div className="text-gray-500 text-xs">
                        {ing.quantity} {ing.unit || "units"} @ P{" "}
                        {Number(
                          ing.recipe_unit_cost ??
                            ing.unit_cost ??
                            ing.latest_unit_cost ??
                            0,
                        ).toFixed(4)}{" "}
                        per {ing.unit || "unit"}
                        {(ing.wastage_pct || ing.waste_percent) > 0 && (
                          <span className="text-amber-500">
                            {" "}
                            +{ing.wastage_pct || ing.waste_percent}% waste
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {!recipe.menu_item_id && (
                  <div className="mt-3 text-xs text-amber-600 bg-amber-50 rounded px-3 py-1.5">
                    Not linked to a menu item
                  </div>
                )}
                {recipe.menu_item_id && sellingPrice <= 0 && (
                  <div className="mt-3 text-xs text-amber-700 bg-amber-50 rounded px-3 py-1.5">
                    This recipe is linked, but its menu item has no selling
                    price. Go to Menu &amp; Modifiers and set a price before
                    selling it.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Add/Edit form modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">
                {editingRecipe ? "Edit Recipe" : "New Recipe"}
              </h2>
              <button
                onClick={() => {
                  setShowForm(false);
                  setEditingRecipe(null);
                }}
                className="text-gray-400 hover:text-gray-600"
              >
                <X size={20} />
              </button>
            </div>
            <div className="space-y-3">
              {error && (
                <ErrorNotice className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">
                  {error}
                </ErrorNotice>
              )}
              {!localAuthority && <div>
                <label className="text-xs font-medium text-gray-600">
                  Recipe Name *
                </label>
                <input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="bb-input w-full mt-1"
                  placeholder="e.g. Classic Burger"
                />
              </div>}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-gray-600">
                    Linked Menu Item
                  </label>
                  <select
                    value={form.menu_item_id}
                    required={localAuthority}
                    onChange={(e) => {
                      const item = menuItems.find((row) => row.id === e.target.value)
                      setForm({ ...form, menu_item_id: e.target.value, ...(localAuthority ? { name: item?.name || '' } : {}) })
                    }}
                    className="bb-input w-full mt-1"
                  >
                    <option value="" disabled={localAuthority}>{localAuthority ? 'Choose a Bar product…' : 'None'}</option>
                    {menuItems.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
                {!localAuthority && <div>
                  <label className="text-xs font-medium text-gray-600">
                    Serving Size
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={form.serving_size}
                    onChange={(e) =>
                      setForm({ ...form, serving_size: e.target.value })
                    }
                    className="bb-input w-full mt-1"
                    placeholder="1"
                  />
                </div>}
              </div>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-medium text-gray-600">
                    Ingredients
                  </label>
                  <button
                    onClick={addIngredient}
                    className="text-xs text-blue-600 hover:underline flex items-center gap-1"
                  >
                    <Plus size={12} /> Add
                  </button>
                </div>
                <p className="mb-2 text-xs leading-5 text-gray-500">
                  {localAuthority
                    ? 'Enter the stock quantity and unit cost used for one serving. Local Bar recipes use the stock unit configured in the catalogue.'
                    : <>Add the stock used for one serving. <strong>Waste %</strong>{" "}is optional—for example, enter 5 when roughly 5% is lost during preparation.</>}
                </p>
                <div className="space-y-3">
                  {form.ingredients.map((ing, i) => (
                    <div
                      key={i}
                      className="rounded-xl border border-stone-200 bg-stone-50 p-3"
                    >
                      <div className="grid grid-cols-2 gap-2">
                        <label className="col-span-2 text-xs font-medium text-gray-600">
                          Stock item
                          <select
                            value={ing.inventory_item_id}
                            onChange={(e) =>
                              updateIngredient(
                                i,
                                "inventory_item_id",
                                e.target.value,
                              )
                            }
                            className="bb-input mt-1 w-full"
                            aria-label={`Ingredient ${i + 1}`}
                          >
                            <option value="">Choose stock item…</option>
                            {inventoryItems.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}{localAuthority ? ` · ${item.unit} · current cost ${item.latest_unit_cost ?? 'not available'}` : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="text-xs font-medium text-gray-600">
                          Quantity per serving
                          <input
                            value={ing.quantity}
                            onChange={(e) =>
                              updateIngredient(i, "quantity", e.target.value)
                            }
                            type="number"
                            min="0"
                            step="0.01"
                            className="bb-input mt-1 w-full"
                            placeholder="e.g. 0.25"
                          />
                        </label>
                        {!localAuthority && <label className="text-xs font-medium text-gray-600">
                          Unit
                          <select
                            value={ing.unit}
                            onChange={(e) =>
                              updateIngredient(i, "unit", e.target.value)
                            }
                            className="bb-input mt-1 w-full"
                            aria-label={`Unit ${i + 1}`}
                          >
                            <option value="">Choose unit…</option>
                            {["each", "g", "kg", "ml", "l", "portion"].map(
                              (unit) => (
                                <option key={unit} value={unit}>
                                  {unit}
                                </option>
                              ),
                            )}
                          </select>
                        </label>}
                        {localAuthority && <label className="text-xs font-medium text-gray-600">
                          Unit cost per {inventoryItems.find((item) => item.id === ing.inventory_item_id)?.unit || 'stock unit'}
                          <input
                            value={ing.unit_cost || inventoryItems.find((item) => item.id === ing.inventory_item_id)?.latest_unit_cost || ''}
                            onChange={(e) => updateIngredient(i, 'unit_cost', e.target.value)}
                            type="number"
                            min="0"
                            step="0.01"
                            className="bb-input mt-1 w-full"
                            placeholder="0.00"
                          />
                        </label>}
                        {!localAuthority && <label className="text-xs font-medium text-gray-600">
                          Waste %{" "}
                          <span className="font-normal text-gray-400">
                            optional
                          </span>
                          <input
                            value={ing.waste_percent}
                            onChange={(e) =>
                              updateIngredient(
                                i,
                                "waste_percent",
                                e.target.value,
                              )
                            }
                            type="number"
                            min="0"
                            step="0.01"
                            className="bb-input mt-1 w-full"
                            placeholder="e.g. 5"
                          />
                        </label>}
                      </div>
                      {form.ingredients.length > 1 && (
                        <button
                          onClick={() => removeIngredient(i)}
                          className="mt-3 flex items-center gap-1 text-xs font-medium text-gray-400 hover:text-red-600"
                        >
                          <Trash2 size={14} />
                          Remove ingredient
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex gap-3 mt-6">
              <button
                onClick={() => {
                  setShowForm(false);
                  setEditingRecipe(null);
                }}
                className="bb-btn-outline flex-1"
              >
                Cancel
              </button>
              <button
                onClick={saveRecipe}
                disabled={(!localAuthority && !form.name.trim()) || (localAuthority && !form.menu_item_id) || saving}
                className="bb-btn-primary flex-1"
              >
                {saving
                  ? "Saving…"
                  : editingRecipe
                    ? "Save Changes"
                    : "Create Recipe"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
