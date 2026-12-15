import { useContext, useEffect, useState } from 'react'
import { useAccess, useAuth, useSettings } from '../app-context'
import { BAR_POS_ADDON_CATALOG, resolveBarAddonState } from '../../../shared/commercialEntitlements'
import { isTrialAddonEnabled, setTrialAddonEnabled, TrialAddonContext } from '../utils/barTrialAddons'

/**
 * Add-on toggles. During the trial every add-on exists; afterwards only the
 * bought ones. A basic package with no add-ons shows nothing. It is a display
 * preference, not an entitlement: the signed grant and local service decide.
 */
export default function BarTrialAddonToggles() {
  const { settings } = useSettings()
  const { user } = useAuth()
  const canEdit = user?.role === 'owner'
  const access = useAccess()
  const { trialActive, businessId, license } = useContext(TrialAddonContext)
  const [values, setValues] = useState({})
  // Render every owned add-on — including ones currently turned off on this
  // till — so an off switch stays reachable and can be turned back on (F13).
  // enterprise_addons is the enabled list used for gating; owned_addons is
  // the ownership list. Hosted shells without owned_addons fall back to
  // enterprise_addons, which there already means owned.
  const ownedSource = Array.isArray(access?.entitlement?.owned_addons)
    ? access.entitlement.owned_addons
    : access?.entitlement?.enterprise_addons
  const owned = Array.isArray(ownedSource)
    ? ownedSource.filter((key) => typeof key === 'string'
      && BAR_POS_ADDON_CATALOG.some((addon) => addon.addonKey === key))
    : []
  // Bound to the verified owned add-on list (trial projection includes
  // every add-on; a paid grant contributes only its installed bundles).
  const visible = owned
  const visibleKey = visible.join('|')

  useEffect(() => {
    setValues(Object.fromEntries(visible.map((key) => [key, isTrialAddonEnabled(businessId, key)])))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, visibleKey])

  if (settings?.authority_mode !== 'bar_local' || visible.length === 0) return null
  return <div className="mt-4 rounded-xl border border-[#e5d9de] bg-white p-4">
    <h3 className="text-sm font-bold text-[#35242c]">{trialActive ? 'Add-ons included in your trial' : 'Your add-ons'}</h3>
    {trialActive && <p className="mt-1 text-xs text-[#806d73]">
      {typeof license?.days_remaining === 'number'
        ? `${license.days_remaining} day${license.days_remaining === 1 ? '' : 's'} left in your trial`
        : 'Trial active'}
      {typeof license?.trial_expires_at === 'string'
        ? ` · ends ${new Date(license.trial_expires_at).toLocaleDateString()}`
        : ''}.
    </p>}
    <p className="mt-1 text-xs text-[#806d73]">Show on this till: turn an add-on off to hide its screens on this till only. Your licence is unchanged and no data is deleted.</p>
    {!canEdit && <p className="mt-1 text-xs text-[#806d73]">Only the signed-in Bar owner can change these display preferences.</p>}
    <div className="mt-3 grid gap-2"><fieldset disabled={!canEdit} className="grid gap-2 disabled:opacity-60 m-0 p-0 border-0">
      {visible.map((key) => {
        const addon = BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === key)
        const addonState = resolveBarAddonState({
          addonKey: key,
          trialActive: trialActive === true,
          licenseState: license?.locked === true ? 'expired' : trialActive ? 'trial' : 'active',
          scopeVerified: true,
          isOwner: canEdit,
          ownedKeys: new Set(owned),
          enabledKeys: new Set(Array.isArray(access?.entitlement?.enterprise_addons) ? access.entitlement.enterprise_addons : []),
          preferenceEnabled: (candidate) => isTrialAddonEnabled(businessId, candidate)
        })
        const dependencyReasons = addonState.reason === 'prerequisite-missing'
          ? [`${BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === addonState.blockedBy)?.displayName || addonState.blockedBy} is not included in your licence`]
          : addonState.reason === 'prerequisite-hidden'
            ? [`${BAR_POS_ADDON_CATALOG.find((entry) => entry.addonKey === addonState.blockedBy)?.displayName || addonState.blockedBy} is switched off on this till`]
            : addonState.reason === 'expired'
              ? ['Licence expired — renew in Subscription & Access']
              : []
        return <label key={key} className="flex items-start gap-2 text-sm text-[#5d464e]">
          <input type="checkbox" checked={values[key] !== false} onChange={(event) => {
            setTrialAddonEnabled(businessId, key, event.target.checked)
            setValues((current) => ({ ...current, [key]: event.target.checked }))
          }} />
          <span>
            <strong>{addon?.displayName || key}</strong>
            {addon?.description && <span className="block text-xs text-[#806d73]">{addon.description}</span>}
            {dependencyReasons.length > 0 && <span className="block text-xs text-[#806d73]">Needs {dependencyReasons.join('; ')}, so its screens stay hidden for now.</span>}
          </span>
        </label>
      })}
    </fieldset></div>
  </div>
}
