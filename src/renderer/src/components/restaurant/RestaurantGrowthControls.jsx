// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { Gift, HandCoins, PackageCheck, BellRing, RefreshCw } from 'lucide-react'
import { unpackTransport } from '../../transportUnpack'
import { useAccess, useSettings } from '../../app-context'
import { canAccessCapability } from '../../../../shared/accessControl.js'
import { createLocalHposVoucherApi } from '../hospitality-pos/bar-local/hposVoucherApi.js'
import { ErrorNotice } from '../shared/ErrorNotice'
import RestaurantLocalTips from './RestaurantLocalTips.jsx'

const today = () => new Date().toISOString().slice(0, 10)

const emptyGift = () => ({ code: '', amount: '', expires_at: '' })

/** @param {{businessId:string,outletId:string,staffId:string,refreshKey:number}} props */
function LocalBarVoucherPanel({ businessId, outletId, staffId, refreshKey }) {
  const [vouchers, setVouchers] = useState([])
  const [status, setStatus] = useState('loading')
  const [loadError, setLoadError] = useState('')
  const [journalError, setJournalError] = useState('')
  const [otherOpenIntent, setOtherOpenIntent] = useState(null)
  const [pending, setPending] = useState(null)
  const [gift, setGift] = useState(emptyGift)
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState('success')
  const requestSequence = useRef(0)

  const load = useCallback(async () => {
    const requestId = ++requestSequence.current
    setStatus('loading')
    setLoadError('')
    setJournalError('')
    try {
      const bridge = window.api?.barLocal
      const api = createLocalHposVoucherApi(bridge, { businessId, outletId, staffId })
      const saved = api.pending(window.localStorage)
      if (requestId !== requestSequence.current) return
      setPending(saved)
      if (saved) {
        setGift({
          code: String(saved.payload.code || ''),
          amount: String(saved.payload.amount || ''),
          expires_at: String(saved.payload.expires_on || '')
        })
      }

      const rows = await api.list()
      if (requestId !== requestSequence.current) return
      setVouchers(rows)
      setStatus('loaded')

      try {
        if (typeof bridge?.getOpenIntents !== 'function') throw new Error('The local operation journal is unavailable.')
        const open = await bridge.getOpenIntents()
        if (!Array.isArray(open)) throw new Error('The local operation journal could not be checked.')
        if (requestId !== requestSequence.current) return
        setOtherOpenIntent(open.find(row => row?.operation_id !== saved?.operation_id) || null)
      } catch (error) {
        if (requestId === requestSequence.current) setJournalError(error?.message || 'The local operation journal could not be checked.')
      }
    } catch (error) {
      if (requestId === requestSequence.current) {
        setStatus('error')
        setLoadError(error?.message || 'The local voucher list could not be loaded.')
      }
    }
  }, [businessId, outletId, staffId])

  useEffect(() => {
    setVouchers([])
    setPending(null)
    setOtherOpenIntent(null)
    setGift(emptyGift())
    setPin('')
    void load()
    return () => { requestSequence.current += 1 }
  }, [load, refreshKey])

  async function issue(event) {
    event.preventDefault()
    if (status !== 'loaded' || journalError || otherOpenIntent || pending) return
    setBusy(true)
    setNotice('')
    try {
      const api = createLocalHposVoucherApi(window.api?.barLocal, { businessId, outletId, staffId })
      await api.issue(window.localStorage, { code: gift.code, amount: String(gift.amount), expires_on: gift.expires_at || null, pin })
      setGift(emptyGift())
      setPin('')
      setNoticeTone('success')
      setNotice('The local authority confirmed voucher issuance.')
      await load()
    } catch (error) {
      setNoticeTone('error')
      setNotice(error?.message || 'The voucher result is unresolved. Keep the saved operation and retry it.')
      try {
        const api = createLocalHposVoucherApi(window.api?.barLocal, { businessId, outletId, staffId })
        const saved = api.pending(window.localStorage)
        setPending(saved)
        if (saved) setGift({ code: String(saved.payload.code || ''), amount: String(saved.payload.amount || ''), expires_at: String(saved.payload.expires_on || '') })
      } catch (recoveryError) {
        setNotice(`${error?.message || 'Voucher result unresolved.'} ${recoveryError?.message || 'Saved recovery data needs support.'}`)
      }
    } finally {
      setPin('')
      setBusy(false)
    }
  }

  async function retryPending() {
    if (!pending) return
    setBusy(true)
    setNotice('')
    try {
      const api = createLocalHposVoucherApi(window.api?.barLocal, { businessId, outletId, staffId })
      await api.issue(window.localStorage, {
        code: String(pending.payload.code || ''),
        amount: String(pending.payload.amount || ''),
        expires_on: pending.payload.expires_on || null,
        pin
      })
      setPending(null)
      setGift(emptyGift())
      setNoticeTone('success')
      setNotice('The local authority confirmed the saved voucher operation.')
      await load()
    } catch (error) {
      setNoticeTone('error')
      setNotice(error?.message || 'The voucher result is unresolved. Retry this same saved operation.')
      try {
        const api = createLocalHposVoucherApi(window.api?.barLocal, { businessId, outletId, staffId })
        const saved = api.pending(window.localStorage)
        setPending(saved)
      } catch (recoveryError) {
        setNotice(`${error?.message || 'Voucher result unresolved.'} ${recoveryError?.message || 'Saved recovery data needs support.'}`)
      }
    } finally {
      setPin('')
      setBusy(false)
    }
  }

  const entryDisabled = busy || status !== 'loaded' || Boolean(journalError || otherOpenIntent || pending)
  const input = 'bb-input mt-1 w-full'
  return <>
    <form className="bb-card p-5" onSubmit={issue}>
      <h2 className="flex items-center gap-2 font-bold"><Gift size={18}/> Gift card / digital voucher</h2>
      <p className="mb-3 text-xs text-slate-500">Creates a local Bar voucher liability. Redemption is recorded atomically through the POS sale.</p>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs">Code<input required disabled={entryDisabled} value={gift.code} onChange={event=>setGift({...gift,code:event.target.value.toUpperCase()})} className={input}/></label>
        <label className="text-xs">Value<input required disabled={entryDisabled} type="number" min="0.01" step="0.01" value={gift.amount} onChange={event=>setGift({...gift,amount:event.target.value})} className={input}/></label>
        <label className="col-span-2 text-xs">Expiry (optional)<input disabled={entryDisabled} type="date" value={gift.expires_at} onChange={event=>setGift({...gift,expires_at:event.target.value})} className={input}/></label>
        {!pending && <label className="col-span-2 text-xs">Approving manager PIN<input required disabled={entryDisabled} type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={event=>setPin(event.target.value.replace(/\D/g,'').slice(0,12))} className={input}/></label>}
      </div>
      <button disabled={entryDisabled} className="bb-btn-primary mt-4 w-full">Issue gift card</button>
      <p className="mt-3 text-xs text-slate-500">The PIN is used only for manager approval and is never saved. Uncertain results keep the original operation for recovery.</p>
      {journalError && <ErrorNotice className="mt-3 text-sm text-amber-800">{journalError} New vouchers are paused until the journal can be checked.</ErrorNotice>}
      {otherOpenIntent && !pending && <p className="mt-3 text-sm text-amber-800" role="alert">Another local operation is unresolved. Recover it from the original operator/workspace before issuing a voucher.</p>}
      {pending && <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm" role="alert">
        <strong>Saved voucher operation needs recovery</strong>
        <p className="mt-1">The original code, value and expiry are restored. Retrying uses the same operation ID and saved approval; it will not issue a new voucher.</p>
        <p className="mt-2 font-mono">{pending.payload.code} · {pending.payload.amount} · {pending.payload.expires_on || 'No expiry'} · operation {pending.operation_id}</p>
        {!pending.payload.approval_id && <label className="mt-3 block text-xs">Approving manager PIN<input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={event=>setPin(event.target.value.replace(/\D/g,'').slice(0,12))} className={input}/></label>}
        <button type="button" disabled={busy || Boolean(journalError)} onClick={()=>void retryPending()} className="bb-btn-primary mt-3">Retry saved voucher operation</button>
      </div>}
      {notice && <p className={`mt-3 text-sm ${noticeTone === 'error' ? 'text-red-700' : 'text-emerald-700'}`} role={noticeTone === 'error' ? 'alert' : 'status'}>{notice}</p>}
    </form>
    <section className="bb-card overflow-hidden lg:col-span-2">
      <div className="border-b p-5"><h2 className="font-bold">Local Bar vouchers</h2><p className="mt-1 text-xs text-slate-500">Complete list from this outlet's local voucher ledger.</p></div>
      {status === 'loading' && <p className="p-6 text-sm text-slate-500" role="status">Loading the local voucher ledger…</p>}
      {status === 'error' && <div className="p-6 text-sm text-red-800" role="alert"><p>The local voucher list could not be verified: {loadError}</p><button type="button" onClick={()=>void load()} className="bb-btn-outline mt-3">Retry voucher list</button></div>}
      {status === 'loaded' && (vouchers.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left text-xs text-slate-500"><th className="p-3">Code</th><th>Value</th><th>Balance</th><th>Status</th><th>Expires</th></tr></thead><tbody>{vouchers.map(row=><tr key={row.voucher_id} className="border-b"><td className="p-3 font-mono">{row.code}</td><td>{Number(row.initial_amount).toFixed(2)}</td><td>{Number(row.balance).toFixed(2)}</td><td>{row.status}</td><td>{row.expires_on || 'Never'}</td></tr>)}</tbody></table></div> : <p className="p-6 text-sm text-slate-500" role="status">No local Bar vouchers have been issued for this outlet.</p>)}
    </section>
  </>
}

export default function RestaurantGrowthControls({ tabKey = 'growth', localAuthority = false }) {
  const access = useAccess(); const { settings } = useSettings()
  const [items, setItems] = useState([]); const [expiring, setExpiring] = useState([]); const [staff, setStaff] = useState([]); const [payouts, setPayouts] = useState([]); const [tipBalances, setTipBalances] = useState([]); const [notice, setNotice] = useState(''); const [noticeTone, setNoticeTone] = useState('success'); const [busy, setBusy] = useState(false)
  const [voucherRefreshKey, setVoucherRefreshKey] = useState(0)
  const [gift, setGift] = useState(emptyGift)
  const [payout, setPayout] = useState({ staff_id: '', amount: '', method: 'cash', business_date: today(), reference: '' })
  const [lot, setLot] = useState({ inventory_item_id: '', lot_code: '', received_quantity: '', unit_cost: '', expires_on: '' })
  const [policy, setPolicy] = useState({ cancellation_cutoff_hours: '24', no_show_forfeit_percent: '100', reminder_hours_before: '24' })
  async function load() { if (localAuthority) { setVoucherRefreshKey(value => value + 1); return } const [stock, expiry, users, tipRows, balances] = await Promise.all([window.api.inventory.getItems().catch(() => []), window.api.pos.getExpiryLots(14).catch(() => []), window.api.users.getAll().catch(() => []), window.api.pos.getTipPayouts ? window.api.pos.getTipPayouts(30).catch(() => []) : Promise.resolve([]), window.api.pos.getTipBalances ? window.api.pos.getTipBalances(30).then(unpackTransport).catch(() => []) : Promise.resolve([])]); setItems(Array.isArray(stock) ? stock : []); setExpiring(Array.isArray(expiry) ? expiry : []); setStaff((Array.isArray(users) ? users : []).filter((user) => user?.id && String(user.status || 'active').toLowerCase() === 'active')); setPayouts(Array.isArray(tipRows) ? tipRows : []); setTipBalances(Array.isArray(balances) ? balances : []) }
  useEffect(() => { if (!localAuthority) void load() }, [localAuthority])
  async function submit(event, action, reset) { event.preventDefault(); setBusy(true); setNotice(''); try { const result = await action(); if (!result?.success) throw new Error(result?.error || 'Could not save'); reset?.(); setNoticeTone('success'); setNotice('Saved securely.'); await load() } catch (error) { setNoticeTone('error'); setNotice(error.message || 'Could not save') } finally { setBusy(false) } }
  const input = 'bb-input mt-1 w-full'
  const showGift = tabKey === 'growth' || tabKey === 'customer-funds', showLocalTips = tabKey === 'tips' && localAuthority, showTips = tabKey === 'tips' && !localAuthority, showLots = tabKey === 'lots', showPolicy = tabKey === 'growth' || tabKey === 'policies'
  const title = showLots ? 'Lots & Expiry' : (showTips || showLocalTips) ? 'Tips & Payouts' : tabKey === 'customer-funds' ? 'Gift Cards' : tabKey === 'policies' ? 'Reservation Policies' : 'Gift Cards & Reservation Policies'
  return <div className="mx-auto max-w-7xl p-6"><div className="mb-6 flex items-center justify-between"><div><h1 className="text-2xl font-bold text-slate-900">{title}</h1><p className="mt-1 text-sm text-slate-500">{showLots ? 'Register received stock lots and surface near-expiry items.' : (showTips || showLocalTips) ? 'Record manager-approved tip-pool payouts.' : tabKey === 'customer-funds' ? 'Issue stored-value gift cards and keep the liability visible with other customer funds.' : 'Set the cancellation and no-show rules used by the service team.'}</p></div><button aria-label="Refresh" onClick={()=>void load()} className="bb-btn-outline"><RefreshCw size={14}/></button></div>{notice && <div className={`mb-4 rounded-lg border p-3 text-sm ${noticeTone === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{notice}</div>}<div className="grid gap-5 lg:grid-cols-2">
    {showGift && (localAuthority
      ? <LocalBarVoucherPanel key={`${settings?.id || ''}:${settings?.outlet_id || ''}:${access?.user?.id || ''}`} businessId={String(settings?.id || '')} outletId={String(settings?.outlet_id || '')} staffId={String(access?.user?.id || '')} refreshKey={voucherRefreshKey}/>
      : <form className="bb-card p-5" onSubmit={e => submit(e, () => window.api.pos.createGiftCard(gift), () => setGift(emptyGift()))}><h2 className="flex items-center gap-2 font-bold"><Gift size={18}/> Gift card / digital voucher</h2><p className="mb-3 text-xs text-slate-500">Creates stored value; redemption remains through the POS voucher flow.</p><div className="grid grid-cols-2 gap-3"><label className="text-xs">Code<input required value={gift.code} onChange={e=>setGift({...gift,code:e.target.value.toUpperCase()})} className={input}/></label><label className="text-xs">Value<input required type="number" min="0.01" step="0.01" value={gift.amount} onChange={e=>setGift({...gift,amount:e.target.value})} className={input}/></label><label className="col-span-2 text-xs">Expiry (optional)<input type="date" value={gift.expires_at} onChange={e=>setGift({...gift,expires_at:e.target.value})} className={input}/></label></div><button disabled={busy} className="bb-btn-primary mt-4 w-full">Issue gift card</button></form>)}
    {showLocalTips && <RestaurantLocalTips key={`${settings?.id || ''}:${settings?.outlet_id || ''}:${access?.user?.id || ''}`} businessId={String(settings?.id || '')} outletId={String(settings?.outlet_id || '')} staffId={String(access?.user?.id || '')} canManageStaff={canAccessCapability(access, 'staff.manage')} canReadSales={canAccessCapability(access, 'pos.reports')} canCashup={canAccessCapability(access, 'pos.cashup')} refreshKey={voucherRefreshKey} />}
    {showTips && <><form className="bb-card p-5" onSubmit={e => submit(e, () => window.api.pos.recordTipPayout(payout), () => setPayout({...payout,staff_id:'',amount:'',reference:''}))}><h2 className="flex items-center gap-2 font-bold"><HandCoins size={18}/> Tips pool payout</h2><p className="mb-3 text-xs text-slate-500">Only available, sales-earned tips can be paid out.</p><div className="grid grid-cols-2 gap-3"><label className="col-span-2 text-xs">Staff member<select required value={payout.staff_id} onChange={e=>setPayout({...payout,staff_id:e.target.value})} className={input}><option value="">Choose active staff member</option>{staff.map(user=><option key={user.id} value={user.id}>{user.name || user.email} · available {Number(tipBalances.find(row=>row.staff_id===user.id)?.available || 0).toFixed(2)}</option>)}</select></label><label className="text-xs">Amount<input required type="number" min="0.01" step="0.01" value={payout.amount} onChange={e=>setPayout({...payout,amount:e.target.value})} className={input}/></label><label className="text-xs">Method<select value={payout.method} onChange={e=>setPayout({...payout,method:e.target.value})} className={input}>{['cash','bank','mobile_money'].map(x=><option key={x}>{x}</option>)}</select></label><label className="col-span-2 text-xs">Business date<input type="date" value={payout.business_date} onChange={e=>setPayout({...payout,business_date:e.target.value})} className={input}/></label></div><button disabled={busy || !payout.staff_id} className="bb-btn-primary mt-4 w-full">Record tip payout</button></form><section className="bb-card overflow-hidden"><div className="border-b p-5"><h2 className="font-bold">Earned tip balances</h2><p className="mt-1 text-xs text-slate-500">Earned from completed POS sales, less recorded payouts.</p></div>{tipBalances.length ? <div className="divide-y">{tipBalances.map(row=><div key={row.staff_id} className="flex items-center justify-between gap-3 p-4 text-sm"><strong>{row.staff_name}</strong><span>Earned {Number(row.earned).toFixed(2)} · paid {Number(row.paid).toFixed(2)} · <strong>available {Number(row.available).toFixed(2)}</strong></span></div>)}</div> : <p className="p-8 text-center text-sm text-slate-500">No sales tips have been recorded in the last 30 days.</p>}</section><section className="bb-card overflow-hidden"><div className="border-b p-5"><h2 className="font-bold">Recent payouts</h2></div>{payouts.length ? <div className="divide-y">{payouts.map(row=><div key={row.id} className="flex items-center justify-between gap-3 p-4 text-sm"><div><strong>{row.staff_name}</strong><small className="mt-1 block text-slate-500">{row.business_date} · {row.method.replace('_',' ')}</small></div><strong>{Number(row.amount || 0).toFixed(2)}</strong></div>)}</div> : <p className="p-8 text-center text-sm text-slate-500">No tip payouts have been recorded in the last 30 days.</p>}</section></>}
    {showLots && <form className="bb-card p-5" onSubmit={e => submit(e, () => window.api.pos.recordInventoryLot(lot), () => setLot({inventory_item_id:'',lot_code:'',received_quantity:'',unit_cost:'',expires_on:''}))}><h2 className="flex items-center gap-2 font-bold"><PackageCheck size={18}/> Stock expiry & batch lot</h2><p className="mb-3 text-xs text-slate-500">Register a received lot so managers can work oldest/nearest-expiry stock first.</p><div className="grid grid-cols-2 gap-3"><label className="col-span-2 text-xs">Inventory item<select required value={lot.inventory_item_id} onChange={e=>setLot({...lot,inventory_item_id:e.target.value})} className={input}><option value="">Choose item</option>{items.map(i=><option value={i.id} key={i.id}>{i.name}</option>)}</select></label><label className="text-xs">Lot / batch code<input required value={lot.lot_code} onChange={e=>setLot({...lot,lot_code:e.target.value})} className={input}/></label><label className="text-xs">Quantity<input required type="number" min="0.01" step="0.01" value={lot.received_quantity} onChange={e=>setLot({...lot,received_quantity:e.target.value})} className={input}/></label><label className="text-xs">Unit cost<input type="number" min="0" step="0.01" value={lot.unit_cost} onChange={e=>setLot({...lot,unit_cost:e.target.value})} className={input}/></label><label className="text-xs">Expiry<input type="date" value={lot.expires_on} onChange={e=>setLot({...lot,expires_on:e.target.value})} className={input}/></label></div><button disabled={busy} className="bb-btn-primary mt-4 w-full">Register lot</button><div className="mt-3 text-xs text-amber-700">{expiring.length ? `${expiring.length} lot(s) expire within 14 days.` : 'No near-expiry lots.'}</div></form>}
    {showPolicy && <form className="bb-card p-5" onSubmit={e => submit(e, () => window.api.pos.saveReservationPolicy(policy))}><h2 className="flex items-center gap-2 font-bold"><BellRing size={18}/> Reservation policy & reminders</h2><p className="mb-3 text-xs text-slate-500">Applies the cancellation/no-show terms used by managers and assisted WhatsApp reminders.</p><div className="grid grid-cols-3 gap-3"><label className="text-xs">Cutoff hours<input type="number" min="0" value={policy.cancellation_cutoff_hours} onChange={e=>setPolicy({...policy,cancellation_cutoff_hours:e.target.value})} className={input}/></label><label className="text-xs">No-show forfeit %<input type="number" min="0" max="100" value={policy.no_show_forfeit_percent} onChange={e=>setPolicy({...policy,no_show_forfeit_percent:e.target.value})} className={input}/></label><label className="text-xs">Reminder hours<input type="number" min="1" value={policy.reminder_hours_before} onChange={e=>setPolicy({...policy,reminder_hours_before:e.target.value})} className={input}/></label></div><button disabled={busy} className="bb-btn-primary mt-4 w-full">Save reservation policy</button></form>}
  </div></div>
}
