import { useState, useEffect, useCallback, useMemo } from 'react';
import { Calculator, RefreshCw, Download } from 'lucide-react';

const CURRENCY = 'P';
/** @param {number|string|null|undefined} v */
const fmt = (v) => Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'orange_money', 'myzaka', 'smega', 'other'];
/** @param {unknown} cause @param {string} fallback */
function errorMessage(cause, fallback) {
  const errorView = /** @type {{message?: unknown}|null|undefined} */ (cause);
  return /** @type {string} */ (errorView?.message || fallback);
}

/** @typedef {{id: string, status: string, cashier_id?: string|null, cashier_name?: string|null, opened_at?: string|null, opening_float?: number|string|null}} CashUpShiftExpectedView */
/** @typedef {{orders_count?: number|string, void_count?: number|string, pending_count?: number|string, returns_total?: number|string, gross_sales: number|string|null, net_sales: number|string|null, by_method: Record<string, number|string|null|undefined>, complete: true, financial_truth: 'server_confirmed'}} CashUpCompleteSummaryExpectedView */
/** @typedef {{orders_count?: number|string, void_count?: number|string, pending_count?: number|string, gross_sales?: number|string|null, returns_total?: number|string, net_sales?: number|string|null, by_method?: Record<string, number|string|null|undefined>, complete: false, financial_truth: 'operator_blind'|'cache_estimate'}} CashUpIncompleteSummaryExpectedView */
/** @typedef {CashUpCompleteSummaryExpectedView|CashUpIncompleteSummaryExpectedView} CashUpSummaryExpectedView */
/** @typedef {{id: string, date?: string|null, created_at?: string|null, complete?: boolean, financial_truth?: string, net_sales?: number|string|null, _pending_sync?: boolean}} CashUpRecordExpectedView */
/** @typedef {{role?: string|null, id?: string|null, name?: string|null, email?: string|null}} CashUpUserExpectedView */
/** @typedef {{currency?: string|null}} CashUpSettingsExpectedView */
/** @typedef {Record<string, string>} CashUpCountedMethods */
/** @typedef {Record<string, number>} CashUpVarianceByMethod */
/** @typedef {{shift_id: string|null, date: string, opening_float: number, counted_by_method: Record<string, number>, variance_by_method: Record<string, number>, cash_over_short: number, notes: string|null, cashier_id: string|null|undefined, cashier_name: string|null|undefined}} CashUpSubmissionExpectedView */
/** @param {CashUpSummaryExpectedView|null} summary @returns {summary is CashUpCompleteSummaryExpectedView} */
function hasConfirmedSummary(summary) {
  return summary?.complete === true && summary.financial_truth === 'server_confirmed';
}
/** @param {{user: CashUpUserExpectedView, settings: CashUpSettingsExpectedView|null, isOnline: boolean}} props */
export default function CashUp({ user, settings, isOnline }) {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [loading, setLoading] = useState(true);
  const [openingFloat, setOpeningFloat] = useState('');
  const [countedMethods, setCountedMethods] = useState(/** @type {CashUpCountedMethods} */ ({}));
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [cashups, setCashups] = useState(/** @type {CashUpRecordExpectedView[]} */ ([]));
  const [summary, setSummary] = useState(/** @type {CashUpSummaryExpectedView|null} */ (null));
  const [openShifts, setOpenShifts] = useState(/** @type {CashUpShiftExpectedView[]} */ ([]));
  const [currentShift, setCurrentShift] = useState(/** @type {CashUpShiftExpectedView|null} */ (null));
  const currency = settings?.currency || CURRENCY;
  const canFinalize = ['supervisor', 'manager', 'admin', 'super_admin', 'administrator', 'superadmin']
    .includes(String(user?.role || '').toLowerCase());
  const summaryReady = hasConfirmedSummary(summary);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const shifts = await window.api.pos.getShifts();
      // Expected shift row view from the RPC/cache; values remain unvalidated at this renderer boundary.
      const available = /** @type {CashUpShiftExpectedView[]} */ (shifts || []).filter((shift) => shift.status === 'open');
      setOpenShifts(available);
      const openShift = available.find((shift) => shift.id === currentShift?.id)
        || available.find((shift) => shift.cashier_id === user?.id)
        || available[0]
        || null;
      setCurrentShift(openShift);
      setOpeningFloat(openShift ? String(Number(openShift.opening_float) || 0) : '');
      // Expected result view from get_pos_shift_cashup_preview_v2 or the local summary; RPC/cache data is not validated here.
      const s = /** @type {CashUpSummaryExpectedView} */ (await window.api.pos.getCashupSummary({
        date,
        openingFloat: Number(openShift?.opening_float) || 0,
        shiftId: openShift?.id || null
      }));
      setSummary(s);
      const c = await window.api.pos.getCashups({ limit: 10 });
      setCashups(/** @type {CashUpRecordExpectedView[]} */ (c || []));
    } catch (e) {
      console.error('Failed to load cash-up data:', e);
    } finally {
      setLoading(false);
    }
  }, [date, currentShift?.id, user?.id]);

  useEffect(() => { loadOrders(); }, [loadOrders]);

  useEffect(() => {
    if (summary?.by_method) {
      const initial = /** @type {CashUpCountedMethods} */ ({});
      for (const m of PAYMENT_METHODS) {
        initial[m] = '';
      }
      setCountedMethods((prev) => ({ ...initial, ...prev }));
    }
  }, [summary?.by_method]);

  const varianceByMethod = useMemo(() => {
    if (!hasConfirmedSummary(summary)) return /** @type {CashUpVarianceByMethod} */ ({});
    const result = /** @type {CashUpVarianceByMethod} */ ({});
    for (const m of PAYMENT_METHODS) {
      const expected = m === 'cash'
        ? (Number(summary.by_method?.cash || 0) + (Number(openingFloat) || 0))
        : Number(summary.by_method?.[m] || 0);
      const counted = Number(countedMethods[m]) || 0;
      result[m] = counted - expected;
    }
    return result;
  }, [summary, summaryReady, countedMethods, openingFloat]);

  const totalVariance = useMemo(() => {
    return Object.values(varianceByMethod).reduce((sum, v) => sum + v, 0);
  }, [varianceByMethod]);

  const handleSubmitCashup = async () => {
    if (!currentShift) {
      alert('Select an open shift first.');
      return;
    }
    if (!canFinalize) {
      alert('A supervisor or manager must finalize the cash-up.');
      return;
    }
    if (!isOnline) {
      alert('Reconnect and sync all sales before finalizing the cash-up.');
      return;
    }
    if (!summaryReady) {
      alert('The server has not certified a complete cash-up preview. Refresh while online and resolve incomplete tenders before finalizing.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = /** @type {CashUpSubmissionExpectedView} */ ({
        shift_id: currentShift?.id || null,
        date,
        opening_float: Number(openingFloat) || 0,
        counted_by_method: {},
        variance_by_method: {},
        cash_over_short: 0,
        notes: notes || null,
        cashier_id: user.id,
        cashier_name: user.name || user.email
      });
      for (const m of PAYMENT_METHODS) {
        const counted = Number(countedMethods[m]) || 0;
        if (counted > 0 || m === 'cash') {
          payload.counted_by_method[m] = counted;
        }
        if (varianceByMethod[m] !== undefined) {
          payload.variance_by_method[m] = varianceByMethod[m];
        }
      }
      payload.cash_over_short = totalVariance;
      await window.api.pos.createCashup(payload);
      setOpeningFloat('');
      setCountedMethods({});
      setNotes('');
      await loadOrders();
      alert('Cash-up saved successfully!');
    } catch (e) {
      alert(errorMessage(e, 'Failed to save cash-up.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-6">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-800">Cash-Up</h1>
        <div className="flex items-center gap-3">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
          />
          <button onClick={loadOrders} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50">
            <RefreshCw className="inline h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mb-5 rounded-xl border border-slate-200 bg-white p-4">
        <label className="text-xs font-bold uppercase tracking-wide text-slate-500">Shift to reconcile</label>
        <select
          value={currentShift?.id || ''}
          onChange={(event) => {
            const shift = openShifts.find((row) => row.id === event.target.value) || null;
            setCurrentShift(shift);
            setOpeningFloat(shift ? String(Number(shift.opening_float) || 0) : '');
          }}
          className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold"
        >
          <option value="">Select an open shift</option>
          {openShifts.map((shift) => (
            <option key={shift.id} value={shift.id}>
              {shift.cashier_name || 'Unknown cashier'} · opened {shift.opened_at ? new Date(shift.opened_at).toLocaleString('en-GB') : 'unknown'}
            </option>
          ))}
        </select>
        {!canFinalize && (
          <p className="mt-2 text-xs font-semibold text-amber-700">A supervisor or manager login is required to finalize a cash-up.</p>
        )}
        {!isOnline && (
          <p className="mt-2 text-xs font-semibold text-red-600">Cash-up cannot close a shift offline. Reconnect and sync first.</p>
        )}
        {!summaryReady && isOnline && (
          <p className="mt-2 text-xs font-semibold text-amber-700">Financial expectations are unavailable until the server confirms every posted tender and amount.</p>
        )}
      </div>

      {loading ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
              {[1,2,3,4,5].map((i) => <div key={i} className="h-4 w-full animate-pulse rounded bg-slate-100" />)}
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
              {[1,2,3].map((i) => <div key={i} className="h-4 w-full animate-pulse rounded bg-slate-100" />)}
            </div>
          </div>
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
              {[1,2,3,4].map((i) => <div key={i} className="h-10 w-full animate-pulse rounded bg-slate-100" />)}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Summary */}
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-4 font-bold text-slate-800">Sales Summary</h2>
              <div className="space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-slate-500">Orders</span><span className="font-semibold">{summary?.orders_count || 0}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Voids</span><span className="font-semibold text-red-600">{summary?.void_count || 0}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Pending Sync</span><span className="font-semibold text-amber-600">{summary?.pending_count || 0}</span></div>
                <hr className="border-slate-100" />
                <div className="flex justify-between"><span className="text-slate-500">Gross Sales</span><span className="font-semibold">{summaryReady ? `${currency} ${fmt(summary?.gross_sales)}` : 'Unavailable'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Returns</span><span className="font-semibold text-red-600">{summaryReady ? `-${currency} ${fmt(summary?.returns_total)}` : 'Unavailable'}</span></div>
                <div className="flex justify-between border-t border-slate-200 pt-2"><span className="font-bold">Net Sales</span><span className="font-bold text-emerald-700">{summaryReady ? `${currency} ${fmt(summary?.net_sales)}` : 'Unavailable'}</span></div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-4 font-bold text-slate-800">By Payment Method (Expected)</h2>
              <div className="space-y-2 text-sm">
                {summaryReady && PAYMENT_METHODS.filter((m) => Number(summary?.by_method?.[m] || 0) > 0).map((m) => (
                  <div key={m} className="flex justify-between">
                    <span className="text-slate-500 capitalize">{m.replace(/_/g, ' ')}</span>
                    <span className="font-semibold">{currency} {fmt(summary?.by_method?.[m])}</span>
                  </div>
                ))}
                {!summaryReady && <p className="text-xs font-semibold text-amber-700">Unavailable until the server confirms a complete recorded tender envelope.</p>}
                {summaryReady && PAYMENT_METHODS.every((m) => !(Number(summary?.by_method?.[m] || 0) > 0)) && (
                  <p className="text-xs text-slate-400">No sales for this date</p>
                )}
              </div>
            </div>
          </div>

          {/* Cash Count */}
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-4 font-bold text-slate-800">Count & Variance</h2>
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-slate-500">Opening Float ({currency})</label>
                  <p className="mt-1 rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">
                    {currency} {fmt(openingFloat)}
                  </p>
                </div>
                {PAYMENT_METHODS.map((m) => {
                    const expected = m === 'cash'
                    ? (Number(summary?.by_method?.cash || 0) + (Number(openingFloat) || 0))
                    : Number(summary?.by_method?.[m] || 0);
                  if (!summaryReady || (expected <= 0 && m !== 'cash')) return null;
                  return (
                    <div key={m} className="grid grid-cols-3 gap-2 items-end">
                      <div>
                        <label className="text-xs font-medium text-slate-500 capitalize">{m.replace(/_/g, ' ')} Expected</label>
                        <p className="mt-1 text-sm font-semibold text-slate-700">{currency} {fmt(expected)}</p>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-500">Counted</label>
                        <input
                          type="number"
                          value={countedMethods[m] || ''}
                          onChange={(e) => setCountedMethods((prev) => ({ ...prev, [m]: e.target.value }))}
                          placeholder="0.00"
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                          min="0"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-500">Variance</label>
                        <p className={`mt-1 text-sm font-bold ${varianceByMethod[m] === 0 ? 'text-slate-800' : varianceByMethod[m] > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                          {currency} {fmt(varianceByMethod[m])}
                        </p>
                      </div>
                    </div>
                  );
                })}
                <div className="pt-2 border-t border-slate-200">
                  <div className="flex justify-between">
                    <span className="text-xs font-medium text-slate-500">Total Variance</span>
                    <span className={`text-sm font-bold ${totalVariance === 0 ? 'text-slate-800' : totalVariance > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                      {currency} {fmt(totalVariance)}
                    </span>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-500">Notes</label>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional notes..."
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    rows={2}
                  />
                </div>
                <button
                  onClick={handleSubmitCashup}
                  disabled={submitting || !currentShift || !canFinalize || !isOnline || !summaryReady}
                  className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Submit Cash-Up'}
                </button>
              </div>
            </div>

            {/* Recent Cash-Ups */}
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="mb-4 font-bold text-slate-800">Recent Cash-Ups</h2>
              {cashups.length === 0 ? (
                <p className="text-xs text-slate-400">No cash-ups yet</p>
              ) : (
                <div className="space-y-2">
                  {cashups.slice(0, 5).map((c) => (
                    <div key={c.id} className="flex justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs">
                      <span className="text-slate-500">{c.date || c.created_at?.slice(0, 10)}</span>
                      <span className="font-semibold">{c.complete === true && c.financial_truth === 'server_confirmed' ? `${currency} ${fmt(c.net_sales)}` : 'Unavailable'}</span>
                      {c._pending_sync && <span className="text-amber-600">Pending</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
