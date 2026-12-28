import { useContext, useEffect, useRef, useState } from 'react'
import { useAccess, useAuth, useSettings } from '../app-context'
import { BAR_POS_ADDON_CATALOG } from '../../../shared/commercialEntitlements'
import { isTrialAddonEnabled, setTrialAddonEnabled, TrialAddonContext } from '../utils/barTrialAddons'
import { canChangeOwnerAddonPreferences, OWNER_ADDON_KEYS, ownerAddonDisplayEnabled } from '../utils/barOwnerAddonPreferences'

// Pending requests retain their exact operation ID and payload across a restart.
function readPending(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    return value && OWNER_ADDON_KEYS.includes(value.payload?.addon_key)
      && typeof value.payload?.enabled === 'boolean' && Number.isSafeInteger(value.payload?.expected_version)
      && typeof value.operation_id === 'string' ? value : null
  } catch { return null }
}

export default function BarTrialAddonToggles() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const access = useAccess()
  const { trialActive, businessId, license } = useContext(TrialAddonContext)
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const storageKey = `bar-local:owner-addon-request:${businessId}:${user?.id || ''}`
  const scopeRef = useRef(storageKey)
  scopeRef.current = storageKey
  const canEdit = canChangeOwnerAddonPreferences({ role: user?.role, businessId, actorId: user?.id,
    capabilities: access?.capabilities, entitlementStatus: access?.entitlement?.local_entitlement_status })
  const prefs = access?.entitlement?.addon_preferences
  const owned = Array.isArray(access?.entitlement?.owned_addons) ? access.entitlement.owned_addons : []
  const visible = OWNER_ADDON_KEYS.filter((key) => owned.includes(key))

  useEffect(() => { setPending(readPending(storageKey)); setMessage(''); setBusy(false) }, [storageKey])

  const submit = async (request) => {
    if (!canEdit || busy) return
    setBusy(true); setMessage('')
    try {
      // Refuse to submit if the recovery identity cannot be saved locally.
      localStorage.setItem(storageKey, JSON.stringify(request))
      setPending(request)
      const response = await window.api.barLocal.command({ command: 'owner.addon.set', ...request })
      if (response?.outcome === 'committed_local'
        && response.result?.business_id === businessId && response.result?.addon_key === request.payload.addon_key
        && response.result?.enabled === request.payload.enabled
        && response.result?.version === request.payload.expected_version + 1) {
        localStorage.removeItem(storageKey)
        if (scopeRef.current !== storageKey) return
        setPending(null)
        // Clear an older till-only hide after the authority has saved the choice.
        setTrialAddonEnabled(businessId, request.payload.addon_key, true)
        setMessage('The Bar’s add-on preference was saved.')
      } else if (response?.outcome === 'refused') {
        localStorage.removeItem(storageKey)
        if (scopeRef.current !== storageKey) return
        setPending(null)
        setTrialAddonEnabled(businessId, request.payload.addon_key, isTrialAddonEnabled(businessId, request.payload.addon_key))
        setMessage('The local authority refused this change. Review the current preference.')
      } else {
        if (scopeRef.current === storageKey) setMessage('The outcome is unconfirmed. Retry the saved request before changing another preference.')
      }
    } catch (error) {
      if (scopeRef.current === storageKey) setMessage('The local request could not be confirmed. Retry the saved request if one is shown.')
    } finally { if (scopeRef.current === storageKey) setBusy(false) }
  }

  const change = (key, enabled) => {
    if (!canEdit || pending || busy || !prefs?.[key] || !owned.includes(key)) return
    void submit({ operation_id: crypto.randomUUID(), payload: {
      addon_key: key, enabled, expected_version: prefs[key].version
    } })
  }

  if (settings?.authority_mode !== 'bar_local' || (!visible.length && !pending)) return null
  return <div className="mt-4 rounded-xl border border-[#e5d9de] bg-white p-4">
    <h3 className="text-sm font-bold text-[#35242c]">{trialActive ? 'Add-ons included in your trial' : 'Your add-ons'}</h3>
    {trialActive && <p className="mt-1 text-xs text-[#806d73]">{typeof license?.days_remaining === 'number' ? `${license.days_remaining} days left in your trial` : 'Trial active'}</p>}
    <p className="mt-1 text-xs text-[#806d73]">The owner can switch included add-ons on or off for this Bar. Your licence and existing records remain unchanged.</p>
    {!canEdit && <p className="mt-1 text-xs text-[#806d73]">Changing preferences requires the signed-in Bar owner with verified access and settings permission.</p>}
    {!prefs && <p className="mt-1 text-xs text-[#806d73]">Preferences could not be verified. Reconnect to the local Bar service to refresh them.</p>}
    <div className="mt-3 grid gap-2">{visible.map((key) => {
      const addon = BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === key)
      const localOn = ownerAddonDisplayEnabled(prefs, key, isTrialAddonEnabled(businessId, key))
      const checked = localOn
      const stockOff = key === 'bar_accounting_workforce' && (!ownerAddonDisplayEnabled(prefs, 'bar_stock_purchasing_pro',
        isTrialAddonEnabled(businessId, 'bar_stock_purchasing_pro')) || !owned.includes('bar_stock_purchasing_pro'))
      return <div key={key}>
        <label className="flex items-start gap-2 text-sm text-[#5d464e]">
          <input type="checkbox" checked={checked} disabled={!canEdit || !prefs?.[key] || busy || Boolean(pending) || (stockOff && !checked)}
            onChange={(event) => change(key, event.target.checked)} />
          <span><strong>{addon?.displayName || key}</strong>
            <span className="block text-xs text-[#806d73]">{addon?.description}</span>
            {stockOff && <span className="block text-xs text-[#806d73]">Requires Stock &amp; Purchasing Pro.</span>}
          </span>
        </label>
        {canEdit && prefs?.[key]?.enabled === true && !localOn && !pending && <button type="button" disabled={busy}
          className="mt-1 text-xs underline" onClick={() => change(key, false)}>Save this till’s previous off choice for the Bar</button>}
      </div>
    })}</div>
    {pending && canEdit && <button type="button" disabled={busy} className="mt-3 rounded border px-3 py-1 text-sm"
      onClick={() => { void submit(pending) }}>{busy ? 'Saving…' : 'Retry saved request'}</button>}
    {message && <p className="mt-2 text-xs text-[#5d464e]" role="status">{message}</p>}
  </div>
}
