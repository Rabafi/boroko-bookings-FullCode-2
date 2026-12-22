import { useEffect, useState } from 'react'
import BarOwnerProjection from '../components/BarOwnerProjection'
import { serviceWorkerUrl } from '../lib/buildInfo'
import { activateInstalledShell, hasCompleteOfflineShell } from '../lib/offlineShellClient'

// This entry point deliberately avoids the Manager authentication provider.
// The owner view has its own online sign-in and encrypted local unlock.
export default function BarOwnerStandalone() {
  const [shellStatus, setShellStatus] = useState('checking')
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) { setShellStatus('unavailable'); return }
    void navigator.serviceWorker.getRegistration()
      .then(async existing => setShellStatus(await hasCompleteOfflineShell(existing?.active) ? 'installed' : 'missing'))
      .catch(() => setShellStatus('unavailable'))
  }, [])
  const installShell = async () => {
    setShellStatus('checking')
    try {
      const registration = await navigator.serviceWorker.register(serviceWorkerUrl(), { updateViaCache: 'none' })
      const worker = await activateInstalledShell(registration)
      setShellStatus(await hasCompleteOfflineShell(worker) ? 'installed' : 'unavailable')
    } catch { setShellStatus('unavailable') }
  }
  return <>
    <div className="mx-auto max-w-7xl px-4 pt-3">
      <a href="/?manager=1#/" className="text-sm font-semibold text-slate-700 underline">Open Manager</a>
      {shellStatus === 'checking' && <p role="status" className="text-xs text-slate-600">Checking or installing the offline shell…</p>}
      {shellStatus === 'missing' && <button type="button" onClick={installShell} className="ml-4 text-sm font-semibold text-slate-700 underline">Install offline shell</button>}
      {shellStatus === 'unavailable' && <p role="status" className="text-xs text-amber-800">Offline shell installation is unavailable on this device.</p>}
    </div>
    <BarOwnerProjection />
  </>
}
