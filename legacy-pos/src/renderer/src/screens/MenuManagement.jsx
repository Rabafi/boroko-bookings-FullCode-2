import { useState, useEffect, useCallback } from 'react';
import { Plus, Pencil, Trash2, X, Package } from 'lucide-react';

/** @typedef {{id: string, name: string, category?: string|null, price?: number|string|null, barcode?: string|null, inventory_item_id?: string|null, depletion_qty?: number|string|null, is_available?: boolean, outlet_id?: string|null}} MenuItemExpectedView */
/** @typedef {{id: string, name: string, category?: string|null, selling_price?: number|string|null, price?: number|string|null, unit_price?: number|string|null, barcode?: string|null, outlet_id?: string|null, current_stock?: number|string|null}} MenuInventoryItemExpectedView */
/** @typedef {{id: string|null, name: string}} MenuOutletExpectedView */
/** @typedef {{name: string, category: string, price: string|number, barcode: string, inventory_item_id: string, depletion_qty: string|number, is_available: boolean, outlet_id: string}} MenuFormExpectedView */
/** @typedef {{inventory_item_id: string, pack_size: string, enabled: boolean}} MenuPackTemplateExpectedView */
/** @typedef {{user?: unknown, settings?: unknown, isOnline: boolean}} MenuManagementPropsExpectedView */
/** @param {unknown} cause @param {string} fallback */
function errorMessage(cause, fallback) {
  const errorView = /** @type {{message?: unknown}|null|undefined} */ (cause);
  return /** @type {string} */ (errorView?.message || fallback);
}
/** @param {MenuManagementPropsExpectedView} props */
export default function MenuManagement({ user, settings, isOnline }) {
  const [menuItems, setMenuItems] = useState(/** @type {MenuItemExpectedView[]} */ ([]));
  const [inventoryItems, setInventoryItems] = useState(/** @type {MenuInventoryItemExpectedView[]} */ ([]));
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingItem, setEditingItem] = useState(/** @type {MenuItemExpectedView|null} */ (null));
  const [form, setForm] = useState(/** @type {MenuFormExpectedView} */ ({ name: '', category: 'Food', price: '', barcode: '', inventory_item_id: '', depletion_qty: '1', is_available: true, outlet_id: '' }));
  const [outlets, setOutlets] = useState(/** @type {MenuOutletExpectedView[]} */ ([]));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [showPackTemplate, setShowPackTemplate] = useState(false);
  const [packTemplate, setPackTemplate] = useState(/** @type {MenuPackTemplateExpectedView} */ ({ inventory_item_id: '', pack_size: '', enabled: false }));

  const loadMenu = useCallback(async () => {
    try {
      const [items, outs, inv] = await Promise.all([
        window.api.pos.getMenuItems().catch(() => []),
        window.api.pos.getOutlets().catch(() => []),
        window.api.pos.getInventory().catch(() => [])
      ]);
      // Expected row views from main's RPC/cache handlers; the renderer does not validate those returned values.
      setMenuItems(/** @type {MenuItemExpectedView[]} */ (items || []));
      setOutlets(/** @type {MenuOutletExpectedView[]} */ (outs || []));
      setInventoryItems(/** @type {MenuInventoryItemExpectedView[]} */ (inv || []));
    } catch (e) { console.error('Failed to load menu:', e); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { loadMenu(); }, [loadMenu]);

  const emptyForm = /** @type {MenuFormExpectedView} */ ({ name: '', category: 'Food', price: '', barcode: '', inventory_item_id: '', depletion_qty: '1', is_available: true, outlet_id: '' });
  /** @param {MenuInventoryItemExpectedView|null|undefined} item */
  const inventoryCategory = (item) => String(item?.category || '').toLowerCase().includes('bar') ? 'Drinks' : (item?.category || 'Drinks');
  /** @param {MenuInventoryItemExpectedView|null|undefined} item */
  const inventoryPrice = (item) => item?.selling_price || item?.price || item?.unit_price || '';
  const openCreate = () => { setEditingItem(null); setForm(emptyForm); setShowForm(true); setError(''); };
  /** @param {MenuInventoryItemExpectedView} inventoryItem */
  const openCreateFromInventory = (inventoryItem) => {
    setEditingItem(null);
    setForm({
      ...emptyForm,
      name: inventoryItem.name || '',
      category: inventoryCategory(inventoryItem),
      price: inventoryPrice(inventoryItem),
      barcode: inventoryItem.barcode || '',
      inventory_item_id: inventoryItem.id || '',
      depletion_qty: '1',
      outlet_id: inventoryItem.outlet_id || ''
    });
    setShowForm(true);
    setError('');
  };
  /** @param {MenuItemExpectedView} item */
  const openEdit = (item) => {
    setEditingItem(item);
    setForm({
      name: item.name || '',
      category: item.category || 'Food',
      price: item.price || '',
      barcode: item.barcode || '',
      inventory_item_id: item.inventory_item_id || '',
      depletion_qty: item.depletion_qty || '1',
      is_available: item.is_available !== false,
      outlet_id: item.outlet_id || ''
    });
    setShowForm(true);
    setError('');
  };

  const handleSave = async () => {
    if (!form.name || !form.price) { setError('Name and price are required.'); return; }
    setSaving(true); setError('');
    try {
      if (editingItem) await window.api.pos.updateMenuItem(editingItem.id, form);
      else await window.api.pos.createMenuItem(form);
      setShowForm(false); await loadMenu();
    } catch (e) { setError(errorMessage(e, 'Save failed.')); }
    finally { setSaving(false); }
  };

  /** @param {string} id */
  const handleDelete = async (id) => {
    if (!confirm('Delete this menu item?')) return;
    try { await window.api.pos.deleteMenuItem(id); await loadMenu(); }
    catch (e) { alert(errorMessage(e, 'Delete failed.')); }
  };

  const handleSavePackTemplate = async () => {
    if (!packTemplate.inventory_item_id || !packTemplate.pack_size) { alert('Select inventory item and pack size.'); return; }
    try {
      await window.api.pos.setBarPackTemplate({ ...packTemplate, pack_size: Number(packTemplate.pack_size) });
      setShowPackTemplate(false);
      alert('Pack template saved.');
    } catch (e) { alert(errorMessage(e, 'Failed to save pack template.')); }
  };

  const categories = [...new Set(menuItems.map((i) => i.category || 'Other'))];

  return (
    <div className="p-6">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-800">Menu Management</h1>
        <div className="flex gap-2">
          <button onClick={() => setShowPackTemplate(true)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium hover:bg-slate-50">
            <Package className="mr-1 inline h-4 w-4" /> Bar Packs
          </button>
          <button onClick={openCreate} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
            <Plus className="mr-1 inline h-4 w-4" /> Add Item
          </button>
        </div>
      </div>

      {!isOnline && <div className="mb-4 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-700">Offline changes will be saved locally and queued for sync.</div>}

      {loading ? (
        <div className="space-y-3">
          {[1,2,3,4,5].map((i) => (
            <div key={i} className="flex items-center gap-4 rounded-xl border border-slate-200 bg-white p-4">
              <div className="h-10 w-10 animate-pulse rounded-lg bg-slate-200" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-48 animate-pulse rounded bg-slate-200" />
                <div className="h-3 w-24 animate-pulse rounded bg-slate-100" />
              </div>
              <div className="h-8 w-20 animate-pulse rounded bg-slate-100" />
            </div>
          ))}
        </div>
      ) : menuItems.length === 0 ? (
        <div className="py-12 text-center space-y-2">
          {inventoryItems.length > 0 ? (
            <>
              <p className="text-sm text-amber-600 font-medium">Bar inventory loaded ({inventoryItems.length} items) but no POS menu items linked.</p>
              <p className="text-xs text-slate-400">Add a new menu item and link it to a Bar inventory item, or use the Bar Packs template.</p>
              <div className="mx-auto mt-4 grid max-w-3xl gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {inventoryItems.slice(0, 9).map((item) => (
                  <button key={item.id} onClick={() => openCreateFromInventory(item)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs shadow-sm hover:border-emerald-300 hover:bg-emerald-50">
                    <span className="block truncate font-bold text-slate-800">{item.name}</span>
                    <span className="block text-slate-500">Create linked menu item</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-400">No menu items. Add your first item to get started.</p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {categories.map((cat) => (
            <div key={cat}>
              <h2 className="mb-2 text-sm font-bold text-slate-500 uppercase tracking-wide">{cat}</h2>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50">
                    <tr>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500">Name</th>
                      <th className="px-4 py-2 text-right text-xs font-semibold text-slate-500">Price</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500">Barcode</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500">Inventory Link</th>
                      <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500">Outlet</th>
                      <th className="px-4 py-2 text-center text-xs font-semibold text-slate-500">Status</th>
                      <th className="px-4 py-2 text-right text-xs font-semibold text-slate-500">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {menuItems.filter((i) => (i.category || 'Other') === cat).map((item) => {
                      const outlet = outlets.find((o) => o.id === item.outlet_id);
                      const inventory = inventoryItems.find((inv) => inv.id === item.inventory_item_id);
                      return (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-semibold text-slate-800">{item.name}</td>
                          <td className="px-4 py-2.5 text-right font-bold text-emerald-700">P {Number(item.price || 0).toFixed(2)}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-500 font-mono">{item.barcode || '-'}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-500">{inventory?.name || (item.inventory_item_id ? 'Linked item' : '-')}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-500">{outlet?.name || 'All'}</td>
                          <td className="px-4 py-2.5 text-center">
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${item.is_available !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                              {item.is_available !== false ? 'Available' : 'Unavailable'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button onClick={() => openEdit(item)} className="mr-2 text-slate-400 hover:text-blue-600"><Pencil className="inline h-4 w-4" /></button>
                            <button onClick={() => handleDelete(item.id)} className="text-slate-400 hover:text-red-600"><Trash2 className="inline h-4 w-4" /></button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <h2 className="font-bold text-slate-800">{editingItem ? 'Edit Item' : 'Add Item'}</h2>
              <button onClick={() => setShowForm(false)} className="text-slate-400 hover:text-slate-600"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-6 space-y-4">
              {error && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</div>}
              <div>
                <label className="text-xs font-medium text-slate-500">Name *</label>
                <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-500">Category</label>
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <option>Food</option><option>Drinks</option><option>Other</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-500">Price (P) *</label>
                  <input type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" min="0" step="0.01" />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-slate-500">Barcode</label>
                <input type="text" value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="text-xs font-medium text-slate-500">Inventory Stock Link</label>
                <select value={form.inventory_item_id} onChange={(e) => setForm({ ...form, inventory_item_id: e.target.value, depletion_qty: e.target.value ? form.depletion_qty || '1' : '' })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">No stock link</option>
                  {inventoryItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}{item.outlet_id ? ` (${outlets.find((o) => o.id === item.outlet_id)?.name || 'Outlet'})` : ''}{item.current_stock !== undefined ? ` - ${item.current_stock} in stock` : ''}
                    </option>
                  ))}
                </select>
                {inventoryItems.length === 0 && (
                  <p className="mt-1 text-xs text-amber-600">No inventory items loaded yet. Sync inventory first, or save without a stock link.</p>
                )}
              </div>
              {form.inventory_item_id && (
                <div>
                  <label className="text-xs font-medium text-slate-500">Stock Used Per Sale</label>
                  <input type="number" value={form.depletion_qty} onChange={(e) => setForm({ ...form, depletion_qty: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" min="0.001" step="0.001" />
                </div>
              )}
              <div>
                <label className="text-xs font-medium text-slate-500">Outlet</label>
                <select value={form.outlet_id} onChange={(e) => setForm({ ...form, outlet_id: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">All outlets</option>
                  {/* Preserve null from the unvalidated RPC/cache view at React's string-valued select boundary. */}
                  {outlets.map((o) => <option key={o.id} value={/** @type {string} */ (o.id)}>{o.name}</option>)}
                </select>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.is_available} onChange={(e) => setForm({ ...form, is_available: e.target.checked })} className="rounded border-slate-300" />
                Available for sale
              </label>
            </div>
            <div className="flex gap-3 border-t border-slate-100 px-6 py-4">
              <button onClick={handleSave} disabled={saving} className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button onClick={() => setShowForm(false)} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showPackTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white shadow-2xl p-6 space-y-4">
            <h2 className="font-bold text-slate-800">Bar Pack Template</h2>
            <p className="text-xs text-slate-500">Configure pack sizes for inventory-backed bar items.</p>
            <div>
              <label className="text-xs font-medium text-slate-500">Inventory Item</label>
              <select value={packTemplate.inventory_item_id} onChange={(e) => setPackTemplate({ ...packTemplate, inventory_item_id: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="">Select item...</option>
                {inventoryItems.map((i) => (
                  <option key={i.id} value={i.id}>{i.name}{i.outlet_id ? ` (${outlets.find((o) => o.id === i.outlet_id)?.name || 'Bar'})` : ''}</option>
                ))}
                {inventoryItems.length === 0 && menuItems.filter((i) => i.inventory_item_id).map((i) => (
                  <option key={i.inventory_item_id} value={/** @type {string} */ (i.inventory_item_id)}>{i.name} (via menu)</option>
                ))}
              </select>
              {inventoryItems.length === 0 && (
                <p className="mt-1 text-xs text-amber-600">No inventory items loaded. Bar inventory may need to be synced first.</p>
              )}
            </div>
            <div>
              <label className="text-xs font-medium text-slate-500">Pack Size</label>
              <select value={packTemplate.pack_size} onChange={(e) => setPackTemplate({ ...packTemplate, pack_size: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="">Select...</option>
                <option value="6">6 Pack</option>
                <option value="12">12 Pack</option>
                <option value="24">Case (24)</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={packTemplate.enabled} onChange={(e) => setPackTemplate({ ...packTemplate, enabled: e.target.checked })} className="rounded border-slate-300" />
              Enable pack template
            </label>
            <div className="flex gap-3">
              <button onClick={handleSavePackTemplate} className="flex-1 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Save</button>
              <button onClick={() => setShowPackTemplate(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
