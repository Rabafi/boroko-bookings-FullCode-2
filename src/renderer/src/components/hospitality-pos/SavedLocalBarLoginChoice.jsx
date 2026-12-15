import { useEffect, useState } from 'react'

/** An explicit workspace switch; never forward credentials between businesses. */
export default function SavedLocalBarLoginChoice({ fromBusinessPicker = false }) {
  const [entry, setEntry] = useState(/** @type {{status: string, label?: string}|null} */ (null))
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    // Re-read the credential-free chooser label when Login regains focus: a Bar
    // profile saved or renamed while this screen stays open must show its actual
    // business name, never a stale or generic one. No credential crosses profiles.
    const load = () => {
      Promise.resolve(window.api?.barLocal?.getChooserEntry?.()).then((value) => {
        if (!active) return
        if (['ready', 'draft', 'recovery'].includes(value?.status)) { setEntry(value); setError('') }
        else setEntry(null)
      }).catch(() => {
        if (active) setError('Saved Bar selection could not be checked. Use Switch business and retry before entering Bar credentials.')
      })
    }
    load()
    window.addEventListener('focus', load)
    return () => { active = false; window.removeEventListener('focus', load) }
  }, [])
  const open = async () => {
    if (working) return
    setWorking(true)
    setError('')
    try {
      try { sessionStorage.removeItem('hpos:neutral-restaurant-action') } catch { /* The main process still validates the selected workspace. */ }
      const result = await window.api.barLocal.selectLocalBarWorkspace()
      if (result?.workspace !== 'local_bar' || (result?.restart_required !== true && result?.switched !== true)) throw new Error('The saved Bar switch was not confirmed. Your existing setup is preserved.')
      // Keep the switch fenced until the main-owned relaunch completes.
    } catch (cause) {
      const message = cause?.message || ''
      setError(message.replace(/^Error invoking remote method '[^']+':\s*(?:BarLocalAdapterError:\s*)?/, '') || 'The saved Bar could not be opened. Keep the existing setup and retry from Switch business.')
      setWorking(false)
    }
  }
  if (!entry && !error) return null
  if (fromBusinessPicker) return <section className="flex flex-col justify-between rounded-2xl border border-orange-200 bg-white p-5" aria-label="Saved local Bar">
    {entry && <>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold text-gray-800 break-words">{entry.label || 'Saved Bar'}</h2>
          <span className="rounded-full bg-orange-100 px-2 py-1 text-[11px] font-semibold text-orange-800">Bar</span>
        </div>
        <p className="mt-3 text-sm text-slate-700">Sign in to this business with its own local setup and offline access.</p>
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" disabled={working} onClick={open} className="rounded-lg bg-[#be4d2d] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
          {working ? 'Opening Bar…' : 'Use Business'}
        </button>
      </div>
    </>}
    {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
  </section>
  return <section className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3" aria-label="Saved local Bar">
    {entry && <>
      <p className="text-sm font-semibold text-slate-800">Looking for {entry.label || 'your saved Bar'}?</p>
      <p className="mt-1 text-xs text-slate-700">This sign-in is for the selected cloud business. Open the saved local Bar before entering its email and password.</p>
      <button type="button" disabled={working} onClick={open} className="mt-2 rounded-lg bg-amber-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {working ? 'Opening saved local Bar…' : `Open saved local Bar — ${entry.label || 'Local Bar'}`}
      </button>
    </>}
    {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
  </section>
}
