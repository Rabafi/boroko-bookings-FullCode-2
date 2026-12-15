import { useState, useEffect, useCallback } from 'react';
import { Monitor, RefreshCw } from 'lucide-react';
import { createLegacyLocalDisplayApis } from './legacyLocalDisplayApis.js';

const CURRENCY = 'P';
/** @typedef {{name?: string}} CustomerDisplayModifierExpectedView */
/** @typedef {{item_name: string, quantity: number|string, unit_price?: number|string|null, line_total?: number|string|null, net_subtotal?: number|string|null, subtotal?: number|string|null, gross_subtotal?: number|string|null, item_notes?: string|null, modifiers?: CustomerDisplayModifierExpectedView[]|null}} CustomerDisplayItemExpectedView */
/** @typedef {{total?: number|string|null}} CustomerDisplayTotalsExpectedView */
/** @typedef {{lodge_name?: string|null, table_name?: string|null, staff_name?: string|null, items?: CustomerDisplayItemExpectedView[]|null, discount_total?: number|string|null, tax_total?: number|string|null, _financial_complete?: boolean, total?: number|string|null, totals?: CustomerDisplayTotalsExpectedView|null}} CustomerDisplayExpectedView */
/** @param {number|string|null|undefined} v */
const fmt = (v) => Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** @param {Partial<CustomerDisplayItemExpectedView>} [item] */
const recordedLineAmount = (item = {}) => {
  const value = item.line_total ?? item.net_subtotal ?? item.subtotal ?? item.gross_subtotal;
  return value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
};
/** @param {Partial<CustomerDisplayItemExpectedView>} [item] */
const estimatedLineAmount = (item = {}) => {
  const quantity = Number(item.quantity);
  const unitPrice = Number(item.unit_price);
  return Number.isFinite(quantity) && Number.isFinite(unitPrice) ? quantity * unitPrice : null;
};

export default function CustomerDisplay() {
  const [display, setDisplay] = useState(/** @type {CustomerDisplayExpectedView|null} */ (null));
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [authority, setAuthority] = useState(null);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    try {
      const currentAuthority = await window.api.barLocal.getStatus();
      setAuthority(currentAuthority);
      if (currentAuthority?.authority_mode === 'bar_local') {
        if (currentAuthority.configured !== true || currentAuthority.restart_required === true) {
          throw new Error('Restart or repair this paired local Bar till before refreshing the customer display. Cloud display reads are blocked.');
        }
        if (currentAuthority.session_active !== true) {
          throw new Error('Sign in to the local Bar authority to verify its customer display.');
        }
        const row = await createLegacyLocalDisplayApis(window.api.barLocal, currentAuthority).displays.readCustomerDisplay();
        setDisplay(row ? /** @type {CustomerDisplayExpectedView} */ ({
          ...row,
          lodge_name: currentAuthority.business_name || 'Tsa Bonno Bar',
          _financial_complete: row.source === 'committed_sale' && row.estimated === false
        }) : null);
      } else if (currentAuthority?.authority_mode === 'cloud') {
        // Existing cloud Restaurant/Lodge display reads keep their original IPC path.
        const row = await window.api.pos.getCustomerDisplay();
        setDisplay(/** @type {CustomerDisplayExpectedView|null} */ (row || null));
      } else {
        throw new Error('The active POS authority could not be verified. Retry before showing a blank display.');
      }
      setLoadError('');
    } catch (cause) {
      const error = /** @type {{message?: unknown}|null|undefined} */ (cause);
      setLoadError(typeof error?.message === 'string' ? error.message : 'The customer display could not be verified. Retry before showing a blank display.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 15000);
    const clock = setInterval(() => setNow(Date.now()), 60000);
    return () => { clearInterval(interval); clearInterval(clock); };
  }, [load]);

  useEffect(() => {
    // A local Bar event is only an invalidation signal: always re-read the
    // authenticated local snapshot instead of trusting renderer IPC payloads.
    /** @param {Event} e */
    const handler = (e) => {
      if (authority?.authority_mode === 'bar_local') {
        void load();
        return;
      }
      if (authority?.authority_mode === 'cloud') {
        setDisplay(/** @type {CustomEvent<CustomerDisplayExpectedView|null>} */ (e).detail);
      } else {
        void load();
      }
    };
    window.addEventListener('customer-display-update', handler);
    return () => window.removeEventListener('customer-display-update', handler);
  }, [authority?.authority_mode, load]);

  const items = Array.isArray(display?.items) ? display.items : [];
  const localAuthority = authority?.authority_mode === 'bar_local';
  const displayAgeMs = display?.created_at ? now - Date.parse(String(display.created_at)) : 0;
  const displayStale = localAuthority && Boolean(display) && (!Number.isFinite(displayAgeMs) || displayAgeMs > 45000);
  const hasOrder = items.length > 0;

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="flex min-h-screen flex-col">
        <header className="flex shrink-0 items-center justify-between border-b border-white/10 bg-slate-900 px-8 py-5">
          <div>
            <p className="text-sm font-bold uppercase tracking-[0.22em] text-emerald-300">
              {display?.lodge_name || 'Tsa Bonno POS Legacy'}
            </p>
            <h1 className="mt-1 text-4xl font-bold">
              {loadError ? 'Display unavailable' : displayStale ? 'Standby' : hasOrder ? (display?.table_name ? `Table ${display.table_name}` : 'Current order') : 'Welcome'}
            </h1>
          </div>
          <div className="text-right text-sm text-slate-300">
            {new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-auto p-6">
          {loading ? (
            <div className="flex min-h-[70vh] items-center justify-center text-slate-300">
              <RefreshCw className="mr-3 animate-spin" /> Loading display...
            </div>
          ) : loadError ? (
            <div role="alert" className="mx-auto flex min-h-[70vh] max-w-3xl flex-col items-center justify-center rounded-3xl border border-amber-300/40 bg-amber-500/10 p-8 text-center text-amber-100">
              <h2 className="text-2xl font-bold">The customer display could not be verified.</h2>
              <p className="mt-3 text-base">{loadError}</p>
              <button type="button" onClick={load} className="mt-5 rounded-xl bg-white px-5 py-3 font-bold text-slate-950">Retry refresh</button>
            </div>
          ) : displayStale ? (
            <div className="flex min-h-[70vh] flex-col items-center justify-center rounded-3xl border border-amber-300/30 bg-amber-500/10 text-center">
              <Monitor size={58} className="text-amber-200" />
              <h2 className="mt-5 text-4xl font-bold">Standby</h2>
              <p className="mt-3 max-w-xl text-xl text-slate-200">This local display has not received a current Till update. It is hiding the older order until a fresh update arrives.</p>
              <button type="button" onClick={load} className="mt-5 rounded-xl bg-white px-5 py-3 font-bold text-slate-950">Refresh display</button>
            </div>
          ) : hasOrder ? (
            <div className="grid min-h-[70vh] gap-6 lg:grid-cols-[1fr_26rem]">
              <section className="rounded-3xl border border-white/10 bg-white/[0.04] p-6">
                <div className="mb-5 flex items-center justify-between">
                  <h2 className="text-2xl font-bold">Your Order</h2>
                  {display?.staff_name && (
                    <span className="rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-slate-200">
                      Served by {display.staff_name}
                    </span>
                  )}
                </div>
                <div className="space-y-3">
                  {items.map((item, index) => (
                    <div key={`${item.item_name}-${index}`} className="rounded-2xl border border-white/10 bg-slate-900/80 p-5">
                      <div className="flex items-start justify-between gap-6">
                        <div className="min-w-0">
                          <p className="truncate text-2xl font-bold">{item.item_name}</p>
                          {(Number(item.modifiers?.length) > 0 || item.item_notes) && (
                            <p className="mt-2 text-base font-semibold text-amber-200">
                              {[...(item.modifiers || []).map((mod) => mod.name), item.item_notes].filter(Boolean).join(' - ')}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-xl font-bold">x{Number(item.quantity || 0)}</p>
                          <p className="mt-1 text-lg text-slate-300">
                            {recordedLineAmount(item) === null
                              ? estimatedLineAmount(item) === null ? 'Estimate unavailable' : `Estimated ${CURRENCY} ${fmt(estimatedLineAmount(item))}`
                              : `${CURRENCY} ${fmt(recordedLineAmount(item))}`}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <aside className="flex flex-col justify-end rounded-3xl border border-emerald-400/30 bg-emerald-500/10 p-6">
                <div className="space-y-4 text-xl">
                  {Number(display?.discount_total || 0) > 0 && (
                    <div className="flex justify-between text-amber-200">
                      <span>Discount</span>
                      <strong>-{CURRENCY} {fmt(display?.discount_total)}</strong>
                    </div>
                  )}
                  {Number(display?.tax_total || 0) > 0 && (
                    <div className="flex justify-between text-slate-200">
                      <span>Tax</span>
                      <strong>{CURRENCY} {fmt(display?.tax_total)}</strong>
                    </div>
                  )}
                </div>
                <div className="mt-8 border-t border-white/10 pt-6">
                  <p className="text-lg font-bold uppercase tracking-[0.18em] text-emerald-200">{display?._financial_complete === true ? 'Total due' : 'Estimated total'}</p>
                  <p className="mt-2 text-6xl font-black">{display?._financial_complete === true && Number.isFinite(Number(display?.total)) ? `${CURRENCY} ${fmt(display.total)}` : Number.isFinite(Number(display?.totals?.total ?? display?.total)) ? `${CURRENCY} ${fmt(display?.totals?.total ?? display?.total)}` : 'Estimate unavailable'}</p>
                </div>
              </aside>
            </div>
          ) : (
            <div className="flex min-h-[70vh] flex-col items-center justify-center rounded-3xl border border-white/10 bg-white/[0.03] text-center">
              <Monitor size={58} className="text-emerald-300" />
              <h2 className="mt-5 text-4xl font-bold">Welcome</h2>
              <p className="mt-3 max-w-xl text-xl text-slate-300">
                Your order will appear here as items are added at the POS.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
