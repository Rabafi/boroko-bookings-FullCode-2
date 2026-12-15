import { createContext, useContext, useState, useEffect } from 'react'
import { useAuth } from './AuthContext'
import { buildAccessSnapshot, getRoleMeta, storeAccessSnapshot } from '../lib/access'
import { getEntitlement } from '../lib/api'

/** @typedef {Record<string, unknown> & {success?: unknown, status?: unknown, entitlement_unverified?: unknown, effective_features?: unknown}} ManagerEntitlement */
/** @typedef {ReturnType<typeof buildAccessSnapshot>} AccessSnapshot */
/**
 * @typedef {Object} FeaturesContextValue
 * @property {Record<string, unknown>} features
 * @property {ManagerEntitlement|null} entitlement
 * @property {AccessSnapshot|null} access
 * @property {boolean} loading
 * @property {(capability: string) => boolean} can
 * @property {(feature: string) => boolean} isEnabled
 * @property {ReturnType<typeof getRoleMeta>} roleMeta
 */

const FeaturesContext = createContext({})
/**
 * All route consumers are rendered under FeaturesProvider by App.jsx. This
 * type view preserves the existing empty default object and adds no runtime
 * provider check.
 * @returns {FeaturesContextValue}
 */
export const useFeatures = () => /** @type {FeaturesContextValue} */ (useContext(FeaturesContext))

/** @param {{children: import('react').ReactNode}} props */
export function FeaturesProvider({ children }) {
  const { user } = useAuth()
  const [features, setFeatures] = useState(/** @type {Record<string, unknown>} */ ({}))
  const [entitlement, setEntitlement] = useState(/** @type {ManagerEntitlement|null} */ (null))
  const [access, setAccess] = useState(/** @type {AccessSnapshot|null} */ (null))
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function load() {
      if (!user?.lodge_id) {
        setFeatures({})
        setEntitlement(null)
        setAccess(null)
        setLoading(false)
        return
      }

      setLoading(true)
      // Prefer live entitlement RPC.  Session feature hints are not an
      // entitlement proof and are only used when the RPC/cache is verified.
      // The API returns RPC/cache JSON and checks only its access-state flags;
      // this expected-data view does not claim the rest of the payload is validated.
      const nextEntitlement = /** @type {ManagerEntitlement|null} */ (
        await getEntitlement(user.lodge_id).catch(() => null)
      )
      if (cancelled) return

      const verifiedEntitlement = nextEntitlement && nextEntitlement.success !== false && nextEntitlement.entitlement_unverified !== true
      const nextFeatures = verifiedEntitlement && nextEntitlement?.effective_features && typeof nextEntitlement.effective_features === 'object'
        ? /** @type {Record<string, unknown>} */ (nextEntitlement.effective_features)
        : {}
      const nextAccess = buildAccessSnapshot(user, nextFeatures)

      setEntitlement(nextEntitlement || {
        success: false,
        status: 'unverified',
        entitlement_unverified: true,
        effective_features: {}
      })
      setFeatures(nextFeatures)
      setAccess(nextAccess)
      storeAccessSnapshot(user.lodge_id, nextAccess)
      setLoading(false)
    }

    load()
    return () => {
      cancelled = true
    }
  }, [user?.lodge_id, user?.role, user?.capability_overrides, user?.effective_features, user?.plan, user?.product_id, user?.commercial_package_key, user?.pwa_plan])

  /** @param {string} feature */
  const isEnabled = (feature) => {
    // Missing entitlement data is not an implicit allow.
    return features[feature] === true
  }

  /** @param {string} capability */
  const can = (capability) => access?.capabilities?.[capability] === true

  return (
    <FeaturesContext.Provider
      value={{
        features,
        entitlement,
        access,
        loading,
        can,
        isEnabled,
        roleMeta: getRoleMeta(user?.role)
      }}
    >
      {children}
    </FeaturesContext.Provider>
  )
}
