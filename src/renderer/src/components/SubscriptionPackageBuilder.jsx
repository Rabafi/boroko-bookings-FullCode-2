// @ts-check
import { useCallback, useMemo, useState } from 'react'
import { Download, Send, CheckCircle, AlertTriangle, ArrowLeft } from 'lucide-react'
import { useSettings } from '../app-context'
import { computeEffectiveFeatures } from '../../../shared/entitlementMerge'
import { buildSubscriptionRequest, generateQuoteNumber, SUBSCRIPTION_REQUEST_TYPES, SUBSCRIPTION_REQUEST_STATUS } from '../../../shared/subscriptionRequest'
import { ENTERPRISE_ADDON_CATALOG } from '../../../shared/enterpriseAddons'
import { buildCommercialPricingSnapshot, buildSubscriptionCommercialDocument, formatCommercialMoney, getAdvertisedEnterpriseAddons, getCommercialPackageCatalog, getCommercialPackageLabel, getCommercialPackageDisplayName, TRIAL_POLICY } from '../../../shared/commercialPackages'
import { expandCommercialAddonKeys, getBarAddonDisplayPrice, getCommercialAddon, getCommercialAddonDependents, getCommercialAddonOffers } from '../../../shared/commercialEntitlements'
import { getCommercialFeatureSet } from '../../../shared/commercialAccess'
import { getProductDefinition, getRuntimeProductId } from '../../../shared/productIdentity'
import { getHospitalityMode, isBarOnlyMode } from '../../../shared/propertyTypes'
import { ErrorNotice } from './shared/ErrorNotice'

const BUILD_PRODUCT = getProductDefinition(getRuntimeProductId())
const IS_HOTEL_PRODUCT = BUILD_PRODUCT.id === 'hotel'

/** The component constructs warning notices with removable add-ons and info notices without them. */
/** @typedef {{type: 'warning', message: string, removeKeys: string[]} | {type: 'info', message: string, removeKeys?: never}} AddonNoticeExpectedView */

export default function SubscriptionPackageBuilder() {
  const { settings } = useSettings()
  const barOnly = isBarOnlyMode(settings)
  const [selectedPackageKey, setSelectedPackageKey] = useState(
    IS_HOTEL_PRODUCT ? 'hotel_core' : BUILD_PRODUCT.id === 'hospitality-pos' ? (barOnly ? 'bar_pos' : 'restaurant_growth') : 'pro'
  )
  const [selectedAddons, setSelectedAddons] = useState(/** @type {string[]} */ ([]))
  const [addonNotice, setAddonNotice] = useState(/** @type {AddonNoticeExpectedView|null} */ (null))
  const [roomCount, setRoomCount] = useState('')
  const [userCount, setUserCount] = useState('')
  const [expectedBookings, setExpectedBookings] = useState('')
  const [trialAlreadyUsed, setTrialAlreadyUsed] = useState(() => Boolean(settings?.trial_started_at))
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  // The submit RPC returns raw data; only the locally generated request quote is known to be a string.
  const [submittedQuote, setSubmittedQuote] = useState(/** @type {unknown} */ (null))
  const [error, setError] = useState('')

  const commercialPackages = getCommercialPackageCatalog(BUILD_PRODUCT.id)
  // Never show a package the quote server would refuse: Bar sees Bar POS,
  // Restaurant sees restaurant packages. Lodge/Hotel keep the full list.
  const hospitalityProfile = BUILD_PRODUCT.id === 'hospitality-pos' ? getHospitalityMode(settings) : null
  const visibleCommercialPackages = useMemo(() => {
    if (BUILD_PRODUCT.id !== 'hospitality-pos' || !hospitalityProfile) return commercialPackages
    const eligible = commercialPackages.filter((entry) => {
      const profiles = entry?.eligibleOperatingProfiles
      if (!profiles?.length) return true
      return profiles.includes(hospitalityProfile)
    })
    return eligible.length ? eligible : commercialPackages
  }, [commercialPackages, hospitalityProfile])
  const selectedPackage = visibleCommercialPackages.find((entry) => entry.commercialPackageKey === selectedPackageKey) || visibleCommercialPackages[0]
  // Quote preview never throws during render: a mismatch shows a friendly
  // message and blocks submit instead of crashing the page.
  const previewPricing = useMemo(() => {
    try {
      return {
        ok: true,
        snapshot: buildCommercialPricingSnapshot({
          commercialPackageKey: selectedPackage?.commercialPackageKey,
          addons: selectedAddons,
          productId: BUILD_PRODUCT.id,
          operatingProfile: hospitalityProfile,
          propertyType: settings?.property_type || settings?.business_type || null,
          trialAlreadyUsed
        })
      }
    } catch (err) {
      return { ok: false, error: err?.message || 'This package is not available for your business type.', snapshot: null }
    }
  }, [selectedPackage, selectedAddons, hospitalityProfile, settings, trialAlreadyUsed])
  const selectedPlan = selectedPackage?.internalPlan || 'Starter'
  const eligibleAddons = IS_HOTEL_PRODUCT
    ? getAdvertisedEnterpriseAddons(settings?.property_type || settings?.business_type || 'hotel', BUILD_PRODUCT.id)
    : selectedPackageKey === 'bar_pos'
      ? getCommercialAddonOffers(BUILD_PRODUCT.id, settings?.property_type || settings?.business_type || 'restaurant')
      : []

  const effectiveFeatures = selectedPackageKey === 'bar_pos'
    ? Object.fromEntries([...getCommercialFeatureSet(BUILD_PRODUCT.id, selectedPackageKey, selectedAddons)].map((feature) => [feature, true]))
    : computeEffectiveFeatures(settings?.subscription_plan || 'Starter', selectedAddons)

  /** @param {string} key */
  const toggleAddon = (key) => {
    const addon = getCommercialAddon(BUILD_PRODUCT.id, key)
    if (selectedAddons.includes(key)) {
      const dependents = getCommercialAddonDependents(BUILD_PRODUCT.id, key)
        .filter((entry) => selectedAddons.includes(entry.addonKey))
      if (dependents.length) {
        const names = dependents.map((entry) => entry.displayName).join(', ')
        setAddonNotice({
          type: 'warning',
          message: `${names} requires ${addon?.displayName || key}. Remove ${names} first if you no longer want both.`,
          removeKeys: [key, ...dependents.map((entry) => entry.addonKey)]
        })
        return
      }
      setSelectedAddons((prev) => prev.filter((entry) => entry !== key))
      setAddonNotice(null)
      return
    }
    const expanded = expandCommercialAddonKeys(BUILD_PRODUCT.id, [...selectedAddons, key])
    const added = expanded.filter((entry) => entry !== key && !selectedAddons.includes(entry))
    setSelectedAddons(expanded)
    if (added.length) {
      const addedNames = added.map((entry) => getCommercialAddon(BUILD_PRODUCT.id, entry)?.displayName || entry).join(', ')
      setAddonNotice({
        type: 'info',
        message: `${addon?.displayName || key} requires ${addedNames}. Both are now selected and included in the quote total.`
      })
    } else {
      setAddonNotice(null)
    }
  }

  const removeAddonNoticeSelection = () => {
    if (!addonNotice?.removeKeys) return
    setSelectedAddons((prev) => prev.filter((key) => !addonNotice.removeKeys.includes(key)))
    setAddonNotice(null)
  }

  const buildRequest = useCallback((status = SUBSCRIPTION_REQUEST_STATUS.draft) => {
    const quoteNumber = generateQuoteNumber()
    const pricing = buildCommercialPricingSnapshot({
      commercialPackageKey: selectedPackageKey,
      addons: selectedAddons,
      productId: BUILD_PRODUCT.id,
      operatingProfile: BUILD_PRODUCT.id === 'hospitality-pos' ? getHospitalityMode(settings) : null,
      propertyType: settings?.property_type || settings?.business_type || null,
      trialAlreadyUsed
    })
    const request = buildSubscriptionRequest({
      source: 'desktop_app',
      request_type: SUBSCRIPTION_REQUEST_TYPES.plan_upgrade,
      lodge_id: settings?.lodge_id || null,
      company_name: settings?.company_name || settings?.lodge_name || '',
      property_name: settings?.lodge_name || '',
      contact_name: settings?.contact_name || '',
      contact_email: settings?.contact_email || '',
      contact_phone: settings?.contact_phone || '',
      country: settings?.country || '',
      property_type: settings?.property_type || settings?.business_type || (barOnly ? 'bar' : 'lodge'),
      operating_profile: BUILD_PRODUCT.id === 'hospitality-pos' ? getHospitalityMode(settings) : null,
      product_id: BUILD_PRODUCT.id,
      commercial_package_key: selectedPackageKey,
      current_plan: settings?.subscription_plan || 'Starter',
      requested_plan: selectedPlan,
      requested_addons: selectedAddons,
      room_count: Number(roomCount) || null,
      user_count: Number(userCount) || null,
      expected_monthly_bookings: Number(expectedBookings) || null,
      pricing_snapshot: pricing,
      notes: [
        notes,
        trialAlreadyUsed ? 'Client indicated this property has already used its free trial.' : 'Client indicated this property has not used its free trial.'
      ].filter(Boolean).join('\n')
    })
    request.quote_number = quoteNumber
    request.status = status
    return request
  }, [selectedPackageKey, selectedAddons, roomCount, userCount, expectedBookings, notes, settings, trialAlreadyUsed, selectedPlan])

  const generateQuote = useCallback(async () => {
    let request
    try {
      request = buildRequest(SUBSCRIPTION_REQUEST_STATUS.draft)
    } catch (err) {
      setError(err?.message || 'This package is not available for your business type.')
      return
    }
    const documentPayload = buildSubscriptionCommercialDocument(request, 'quote', {
      document_number: request.quote_number
    })
    try {
      const result = await window.api.subscriptionRequests.exportDocumentPdf(documentPayload)
      if (result?.success === false && !result?.canceled) throw new Error(result.error || 'PDF export failed')
    } catch {
    const lines = [
      `SUBSCRIPTION QUOTATION`,
        `Quote: ${request.quote_number}`,
      `Date: ${new Date().toLocaleDateString()}`,
      ``,
      `Property: ${request.property_name}`,
      `Current Package: ${getCommercialPackageLabel(request.current_plan || 'Starter', BUILD_PRODUCT.id)}`,
      `Package: ${request.pricing_snapshot?.package_label || getCommercialPackageDisplayName({ productId: BUILD_PRODUCT.id, commercialPackageKey: request.commercial_package_key, plan: request.requested_plan })}`,
      ``,
      `Room Count: ${request.room_count || 'TBD'}`,
      `User Count: ${request.user_count || 'TBD'}`,
      `Expected Monthly Bookings: ${request.expected_monthly_bookings || 'TBD'}`,
      ``
    ]

    if (selectedAddons.length > 0) {
      lines.push(`ADD-ONS:`)
      for (const addonKey of selectedAddons) {
        const addon = eligibleAddons.find((a) => (a.key || a.addonKey) === addonKey)
          || ENTERPRISE_ADDON_CATALOG.find((a) => a.key === addonKey)
        lines.push(`  - ${addon?.label || addon?.displayName || addonKey}`)
      }
      lines.push(``)
    }

      lines.push(`PRICING:`)
      if (barOnly) lines.push('  Bundled reference only. Final terms require an authoritative quote.')
      lines.push(`  Annual / recurring: ${formatCommercialMoney(request.pricing_snapshot?.totals?.recurring_annual ?? request.pricing_snapshot?.annual_subtotal)}`)
      lines.push(`  Due now: ${formatCommercialMoney(request.pricing_snapshot?.totals?.total_due_now ?? request.pricing_snapshot?.total_due_now)}`)
      lines.push(`  Trial: ${request.pricing_snapshot?.trial?.eligible ? `${TRIAL_POLICY.trialDays} days included once` : 'Not included / already used'}`)
      lines.push(``)
      lines.push(`FEATURES INCLUDED:`)
    for (const [feature, enabled] of Object.entries(effectiveFeatures)) {
      if (enabled) lines.push(`  ✓ ${feature.replace(/_/g, ' ')}`)
    }

    if (notes) { lines.push(``, `NOTES:`, notes) }

    const blob = new Blob([lines.join('\n')], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
      a.download = `${request.quote_number}.txt`
    a.click()
    URL.revokeObjectURL(url)
    }
  }, [buildRequest, selectedAddons, effectiveFeatures])

  const submitRequest = async () => {
    setSubmitting(true)
    setError('')
    try {
      const request = buildRequest(SUBSCRIPTION_REQUEST_STATUS.submitted)
      const result = await window.api.subscriptionRequests.submit(request)
      const documentPayload = buildSubscriptionCommercialDocument(request, 'quote', {
        document_number: result?.quote_number || request.quote_number,
        pricing_snapshot: result?.quote_payload || request.pricing_snapshot
      })
      await window.api.subscriptionRequests.exportDocumentPdf(documentPayload).catch(() => null)
      setSubmittedQuote(result?.quote_number || request.quote_number)
      setSubmitted(true)
    } catch (err) {
      setError(err?.message || 'Failed to submit request')
    } finally {
      setSubmitting(false)
    }
  }

  if (submitted) {
    return (
      <div className="bb-page">
        <div className="bb-card flex flex-col items-center justify-center py-16 text-center">
          <CheckCircle size={48} className="mb-4 text-emerald-500" />
          <h2 className="text-lg font-bold text-slate-800">Request Submitted</h2>
          <p className="mt-2 max-w-md text-sm text-slate-500">
            Your subscription upgrade request has been submitted successfully.
          </p>
          {submittedQuote && (
            <p className="mt-2 text-xs font-mono text-slate-400">
              Reference: {submittedQuote}
            </p>
          )}
          <p className="mt-3 max-w-md text-xs text-slate-400">
            The quotation has been generated for your records and the same request has been sent to Tsa Bonno for review.
            Activation only happens after manual payment approval.
          </p>
          <button onClick={() => { setSubmitted(false); setSubmittedQuote(null) }} className="mt-6 btn-primary">
            Submit Another Request
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="bb-page">
      <div className="bb-page-header">
        <div>
           <p className="bb-section-kicker">{IS_HOTEL_PRODUCT ? 'HOTEL PACKAGE' : barOnly ? 'BAR PACKAGE' : 'SUBSCRIPTION'}</p>
          <h1 className="bb-page-header-title">{IS_HOTEL_PRODUCT ? 'Hotel quotation' : barOnly ? 'Build your bar package' : 'Choose a package'}</h1>
          <p className="bb-page-header-subtitle">{IS_HOTEL_PRODUCT ? 'HotelOS is a separate Tsa Bonno product. Request a property-specific quotation for the hotel workspace and any optional services.' : barOnly ? 'Start with Bar POS, then add only the stock, workforce, accounting, growth or multi-outlet depth your bar needs.' : 'Choose your HospitalityOS package and request a quotation.'}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          <section className="bb-card p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-800">{IS_HOTEL_PRODUCT ? 'Product package' : 'Target package'}</h2>
            {visibleCommercialPackages.length === 0 && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
                No package is available for your business type yet. Contact Tsa Bonno and we will set the right package for you.
              </p>
            )}
            <div className={`grid grid-cols-2 gap-2 ${IS_HOTEL_PRODUCT ? 'sm:grid-cols-1' : 'sm:grid-cols-3'}`}>
              {visibleCommercialPackages.map((plan) => (
                <button
                  key={plan.commercialPackageKey}
                  onClick={() => { setSelectedPackageKey(plan.commercialPackageKey); setAddonNotice(null) }}
                  className={`rounded-xl border p-3 text-left text-sm transition-colors ${
                    selectedPackageKey === plan.commercialPackageKey ? 'border-[#174c3a] bg-emerald-50 ring-1 ring-[#174c3a]' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <p className="font-bold text-slate-800">{plan.displayName || plan.name}</p>
                  <p className="mt-0.5 text-[10px] text-slate-500">{plan.priceLabel}</p>
                </button>
              ))}
            </div>
          </section>

          {IS_HOTEL_PRODUCT && selectedPackageKey === 'hotel_core' && (
            <section className="bb-card p-5">
              <h2 className="mb-3 text-sm font-bold text-slate-800">Optional hotel services</h2>
              <div className="space-y-2">
                {eligibleAddons.map((addon) => (
                  <label key={addon.key} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${selectedAddons.includes(addon.key) ? 'border-[#174c3a] bg-emerald-50' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="checkbox" checked={selectedAddons.includes(addon.key)} onChange={() => toggleAddon(addon.key)} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800">{addon.label}</p>
                      <p className="text-xs text-slate-500">{addon.description}</p>
                      <span className="mt-1 inline-block rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">{addon.status}</span>
                    </div>
                  </label>
                ))}
              </div>
            </section>
          )}

          {barOnly && selectedPackageKey === 'bar_pos' && (
            <section className="bb-card p-5">
              <h2 className="mb-1 text-sm font-bold text-slate-800">Optional bar bundles</h2>
              <p className="mb-3 text-xs text-slate-500">Each bundle is annual and unlocks a complete operating area without adding restaurant floor or kitchen screens.</p>
              {addonNotice && (
                <div className={`mb-3 rounded-xl border px-3 py-2 text-xs ${addonNotice.type === 'warning' ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`} role="status">
                  <p>{addonNotice.message}</p>
                  {addonNotice.removeKeys && (
                    <button type="button" onClick={removeAddonNoticeSelection} className="mt-2 rounded-lg border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-800">
                      Remove both add-ons
                    </button>
                  )}
                </div>
              )}
              <div className="space-y-2">
                {eligibleAddons.map((addon) => {
                  const requiredAddons = (addon.requiredAddonKeys || []).flatMap((key) => {
                    const required = getCommercialAddon(BUILD_PRODUCT.id, key)
                    return required ? [required] : []
                  })
                  const missingRequired = requiredAddons.filter((entry) => !selectedAddons.includes(entry.addonKey))
                  const prices = [addon, ...requiredAddons].map(getBarAddonDisplayPrice)
                  const displayPrice = prices[0]
                  const combinedAnnual = prices.every(price => price?.currency === 'BWP')
                    ? prices.reduce((sum, price) => sum + (price?.amount || 0), 0) : null
                  const combinedLabel = addon.addonKey === 'bar_accounting_workforce'
                    ? 'Accounting & Purchasing'
                    : `${addon.displayName} with ${requiredAddons.map((entry) => entry.displayName).join(', ')}`
                  return (
                  <label key={addon.addonKey} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${selectedAddons.includes(addon.addonKey) ? 'border-[#174c3a] bg-emerald-50' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="checkbox" checked={selectedAddons.includes(addon.addonKey)} onChange={() => toggleAddon(addon.addonKey)} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold text-slate-800">{addon.displayName}</p><span className="text-xs font-bold text-emerald-800">{displayPrice?.currency === 'BWP' ? `${formatCommercialMoney(displayPrice.amount)}/year · bundled reference` : 'Price requires review'}</span></div>
                      <p className="mt-1 text-xs text-slate-500">{addon.description}</p>
                      {requiredAddons.length > 0 && (
                        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-[11px] text-amber-900">
                          <p className="font-semibold">Requires {requiredAddons.map((entry) => entry.displayName).join(', ')}.</p>
                          <p className="mt-1"><strong>{combinedLabel}: {combinedAnnual === null ? 'Price requires review' : `+${formatCommercialMoney(combinedAnnual)}/year · bundled reference`}</strong>{missingRequired.length > 0 ? ` — selecting this also selects ${missingRequired.map((entry) => entry.displayName).join(', ')}.` : ' — the required add-on is already selected.'}</p>
                          {combinedAnnual !== null && <p className="mt-1 text-amber-800/80">{[addon, ...requiredAddons].map((entry, index) => `${entry.displayName} ${formatCommercialMoney(prices[index]?.amount)}`).join(' + ')}.</p>}
                        </div>
                      )}
                    </div>
                  </label>
                  )
                })}
              </div>
            </section>
          )}

          <section className="bb-card p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-800">{barOnly ? 'Bar details' : 'Property Details'}</h2>
            <div className={`grid gap-3 ${barOnly ? 'grid-cols-1' : 'grid-cols-3'}`}>
              {!barOnly && <>
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">Room Count</label>
                <input className="input" type="number" min="0" value={roomCount} onChange={(e) => setRoomCount(e.target.value)} placeholder="e.g. 50" />
              </div>
              </>}
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">{barOnly ? 'Cashiers, bartenders and managers' : 'Users'}</label>
                <input className="input" type="number" min="0" value={userCount} onChange={(e) => setUserCount(e.target.value)} placeholder={barOnly ? 'e.g. 2' : 'e.g. 10'} />
              </div>
              {!barOnly &&
              <div>
                <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">Monthly Bookings</label>
                <input className="input" type="number" min="0" value={expectedBookings} onChange={(e) => setExpectedBookings(e.target.value)} placeholder="e.g. 500" />
              </div>}
            </div>
            <div className="mt-3">
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">Notes</label>
              <textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any additional requirements or questions..." />
            </div>
            <label className="mt-3 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
              <input type="checkbox" checked={!trialAlreadyUsed} onChange={(e) => setTrialAlreadyUsed(!e.target.checked)} className="mt-0.5" />
               <span>This property has not used its one-month free trial yet. The trial is available once per property for the selected product package.</span>
            </label>
          </section>
        </div>

        <div className="space-y-4">
          <section className="bb-card p-5">
            <h2 className="mb-3 text-sm font-bold text-slate-800">Quote Summary</h2>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">Package</span><span className="font-semibold text-slate-800">{selectedPackage?.displayName || getCommercialPackageLabel(selectedPlan, BUILD_PRODUCT.id)}</span></div>
              {selectedAddons.length > 0 && (
                <div>
                  <span className="text-slate-500">Add-ons:</span>
                  <ul className="mt-1 space-y-0.5">
                    {selectedAddons.map((key) => {
                      const addon = eligibleAddons.find((a) => (a.key || a.addonKey) === key)
                        || ENTERPRISE_ADDON_CATALOG.find((a) => a.key === key)
                      return <li key={key} className="text-xs text-slate-600">• {addon?.label || addon?.displayName || key}</li>
                    })}
                  </ul>
                </div>
              )}
              <div className="border-t border-slate-100 pt-2">
                {!previewPricing.ok ? (
                  <p className="text-xs text-amber-700" role="status">{previewPricing.error} Choose the Bar package for this bar.</p>
                ) : (
                  <>
                    {barOnly && <p className="mb-2 text-xs text-amber-700">Local reference preview. Final pricing requires an authoritative quote and review.</p>}
                    <p className="text-xs text-slate-500">Due now: {formatCommercialMoney(previewPricing.snapshot?.totals?.total_due_now)}</p>
                    <p className="text-xs text-slate-400">Recurring add-ons: {formatCommercialMoney(previewPricing.snapshot?.totals?.recurring_annual, 'None')}</p>
                    {previewPricing.snapshot?.trial?.eligible && (
                      <p className="mt-1 text-xs font-semibold text-emerald-700">One-month free trial included — P0 due now, then {formatCommercialMoney(previewPricing.snapshot?.totals?.recurring_annual)} per year.</p>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>

          <div className="flex flex-col gap-2">
            <button onClick={generateQuote} disabled={!previewPricing.ok} title={!previewPricing.ok ? previewPricing.error : undefined} className="btn-secondary w-full justify-center"><Download size={14} /> Download Quote</button>
            <button onClick={submitRequest} disabled={submitting || !previewPricing.ok} title={!previewPricing.ok ? previewPricing.error : undefined} className="btn-primary w-full justify-center"><Send size={14} /> {submitting ? 'Submitting...' : 'Generate & Submit Quote'}</button>
          </div>

          {error && <ErrorNotice className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700"><AlertTriangle size={12} className="shrink-0" />{error}</ErrorNotice>}

          <p className="text-[10px] text-center text-slate-400">This is a request, not a payment. Our team will review and send a formal quotation.</p>
        </div>
      </div>
    </div>
  )
}
