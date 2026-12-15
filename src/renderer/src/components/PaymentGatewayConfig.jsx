// @ts-check
import { useCallback, useEffect, useState } from 'react'
import { Plus, Pencil, RefreshCw, Check, X, AlertTriangle, Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { Modal } from './shared/Modal'
import { ErrorNotice } from './shared/ErrorNotice'
import { decodePaymentDashboardResult, decodeProviderConfigResult, decodeVerificationResult } from '../utils/managedSetup'

const PROVIDERS = [
  { key: 'dpo', label: 'DPO' },
  { key: 'paygate', label: 'PayGate' },
  { key: 'paystack', label: 'PayStack' },
  { key: 'flutterwave', label: 'Flutterwave' },
  { key: 'stripe', label: 'Stripe' },
  { key: 'manual_adapter', label: 'Manual / Cash' }
]

/** @typedef {{provider: string, label: string, mode: string, public_key: string, secret_key: string, webhook_secret: string, merchant_account_id: string, country: string, currency: string, default_currency: string, supported_currencies: string[], allowed_payment_methods: string[]}} PaymentProviderConfigForm */
/** @typedef {{id: string, provider: string, label: string | null, mode: string, country: string, currency: string, default_currency: string | null, public_key: string | null, merchant_account_id: string | null, is_active: boolean, supported_currencies: unknown, allowed_payment_methods: unknown}} PaymentProviderConfigRow */
/** @typedef {{id: string, provider: string, amount: number, currency: string, status: string, payment_method: string | null, created_at: string}} RecentPaymentTransaction */
/** @typedef {{id: string, provider: string, amount: number, currency: string, created_at: string}} PendingPaymentTransaction */
/** @typedef {{id: string, provider: string, amount: number, currency: string, error_message: string | null, created_at: string}} FailedPaymentTransaction */
/** @typedef {{recent_transactions: RecentPaymentTransaction[], pending_transactions: PendingPaymentTransaction[], failed_transactions: FailedPaymentTransaction[]}} PaymentGatewayDashboard */

/** @type {PaymentProviderConfigForm} */
const emptyForm = {
  provider: '',
  label: '',
  mode: 'test',
  public_key: '',
  secret_key: '',
  webhook_secret: '',
  merchant_account_id: '',
  country: 'BW',
  currency: 'BWP',
  default_currency: 'BWP',
  supported_currencies: ['BWP'],
  allowed_payment_methods: ['card', 'mobile_money']
}

/**
 * CC22: when mounted from Command Central (`commandCentral`), the lodge is
 * an explicit authorised target. The verification path carries no lodge, so
 * the generic sandbox signature check is DISABLED there pending a scoped
 * validation contract; ordinary settings-route callers (no lodgeId) keep
 * the generic sandbox check, labelled as such.
 * @param {{lodgeId?: string | null, commandCentral?: boolean}} props
 */
export default function PaymentGatewayConfig({ lodgeId = null, commandCentral = false }) {
  const [configs, setConfigs] = useState(/** @type {unknown[]} */ ([]))
  const [dashboard, setDashboard] = useState(/** @type {unknown} */ ({ recent_transactions: [], pending_transactions: [], failed_transactions: [] }))
  const [loading, setLoading] = useState(true)
  const [showModal, setShowModal] = useState(false)
  const [editing, setEditing] = useState(/** @type {PaymentProviderConfigRow['id'] | null} */ (null))
  /** @type {[PaymentProviderConfigForm, import('react').Dispatch<import('react').SetStateAction<PaymentProviderConfigForm>>]} */
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [saving, setSaving] = useState(false)
  /** @type {[Record<string, boolean>, import('react').Dispatch<import('react').SetStateAction<Record<string, boolean>>>]} */
  const [showSecrets, setShowSecrets] = useState({})
  const [testResult, setTestResult] = useState(/** @type {unknown} */ (null))
  const [signatureTest, setSignatureTest] = useState({
    provider: '',
    signature: '',
    payload: '{"event_id":"sandbox_event","status":"completed","amount":1,"currency":"BWP"}',
    timestamp: ''
  })
  // CC22 per-read failure state, appended after the legacy hooks above.
  // Provider config and dashboard decode separately so one failure never
  // hides or fabricates the other (CC22-B).
  const [providersError, setProvidersError] = useState('')
  const [dashboardError, setDashboardError] = useState('')
  const [loadSeq] = useState(() => ({ value: 0 }))

  const load = useCallback(async () => {
    const sequence = ++loadSeq.value
    setLoading(true)
    setError('')
    // A target change clears provider, verification and modal state
    // synchronously, before any read can land for the new target.
    setProvidersError('')
    setDashboardError('')
    setTestResult(null)
    setShowModal(false)
    setEditing(null)
    setForm(emptyForm)
    setShowSecrets({})
    setSignatureTest((current) => ({ ...current, provider: '', signature: '', timestamp: '' }))
    try {
      const settled = await Promise.allSettled([
        window.api.payments.getProviderConfig(null, lodgeId),
        window.api.payments.getPaymentDashboard(lodgeId)
      ])
      if (loadSeq.value !== sequence) return
      const rejectionMessage = (/** @type {PromiseSettledResult<unknown>} */ entry) =>
        entry.status === 'rejected' ? (entry.reason?.message || 'Request failed') : ''
      // The main handler returns the `{ data, error }` wrapper and the domain
      // helper array-checks RPC data.
      const configResult = settled[0].status === 'fulfilled' ? settled[0].value : undefined
      const providerResult = configResult
      const configData = Array.isArray(providerResult) ? /** @type {unknown[]} */ (providerResult) : providerResult?.data
      const decodedProviders = decodeProviderConfigResult(providerResult, rejectionMessage(settled[0]))
      setConfigs(decodedProviders.ok ? decodedProviders.configs : [])
      setProvidersError(decodedProviders.ok ? '' : decodedProviders.error)
      if (decodedProviders.ok && Array.isArray(configData) && configData.length > 0) {
        setSignatureTest((current) => current.provider ? current : ({ ...current, provider: configData[0].provider || '' }))
      }
      // Dashboard state keeps the raw RPC/cache object (the view guards each
      // list); its failure is decoded and reported separately above.
      const dashData = settled[1].status === 'fulfilled' ? settled[1].value : undefined
      const dashboardExpectation = dashData
      const decodedDashboard = decodePaymentDashboardResult(dashboardExpectation, rejectionMessage(settled[1]))
      setDashboard(dashboardExpectation || { recent_transactions: [], pending_transactions: [], failed_transactions: [] })
      setDashboardError(decodedDashboard.ok ? '' : decodedDashboard.error)
    } finally {
      if (loadSeq.value === sequence) setLoading(false)
    }
  }, [lodgeId, loadSeq])

  useEffect(() => {
    load()
    return () => { loadSeq.value += 1 }
  }, [load, loadSeq])

  useEffect(() => {
    if (!success) return
    const timer = setTimeout(() => setSuccess(''), 3000)
    return () => clearTimeout(timer)
  }, [success])

  const openAdd = () => { setEditing(null); setForm(emptyForm); setError(''); setShowModal(true) }
  /** @param {PaymentProviderConfigRow} c */
  const openEdit = (c) => {
    setEditing(c.id)
    setForm({
      provider: c.provider || '',
      label: c.label || '',
      mode: c.mode || 'test',
      public_key: c.public_key || '',
      secret_key: '',
      webhook_secret: '',
      merchant_account_id: c.merchant_account_id || '',
      country: c.country || 'BW',
      currency: c.currency || 'BWP',
      default_currency: c.default_currency || 'BWP',
      supported_currencies: c.supported_currencies || ['BWP'],
      allowed_payment_methods: c.allowed_payment_methods || ['card', 'mobile_money']
    })
    setError('')
    setShowModal(true)
  }

  /** @param {import('react').FormEvent<HTMLFormElement>} e */
  const handleSave = async (e) => {
    e.preventDefault()
    if (!form.provider) { setError('Provider is required'); return }
    setSaving(true)
    setError('')
    try {
      const result = await window.api.payments.saveProviderConfig(form, lodgeId)
      if (result && typeof result === 'object' && (Reflect.get(result, 'success') === false || Reflect.get(result, 'ok') === false)) {
        throw new Error(Reflect.get(result, 'error') || 'Failed to save config')
      }
      setShowModal(false)
      setForm(emptyForm)
      setShowSecrets({})
      setSuccess('Payment config saved')
      load()
    } catch (err) {
      setError(/** @type {Error} */ (err)?.message || 'Failed to save config')
    } finally {
      setSaving(false)
    }
  }

  const handleVerifySignature = async () => {
    setTestResult(null)
    setError('')
    // CC22: the verification path does not carry the selected lodge, so in
    // Command Central it is disabled pending a scoped validation contract.
    // A generic sandbox pass must never satisfy this company's readiness.
    if (commandCentral) { setError('Target-scoped verification is unavailable pending a scoped validation contract. No verification was sent.'); return }
    if (!signatureTest.provider) { setError('Provider is required'); return }
    if (!signatureTest.signature.trim()) { setError('Webhook signature is required'); return }
    try {
      const result = await window.api.payments.verifyWebhookSignature(
        signatureTest.provider,
        signatureTest.signature.trim(),
        signatureTest.payload,
        signatureTest.timestamp || null
      )
      // Only display-safe fields enter state; raw results (and any secret
      // material) are never echoed back to the form or a log.
      setTestResult(decodeVerificationResult(result))
      if (result?.verified === true) setSuccess('Webhook signature verified')
    } catch (err) {
      setError(/** @type {Error} */ (err)?.message || 'Signature verification failed')
    }
  }

  const closeModal = () => { setShowModal(false); setEditing(null); setForm(emptyForm); setShowSecrets({}) }

  if (loading) return <div className="flex items-center justify-center h-64"><RefreshCw className="animate-spin w-6 h-6 text-gray-400" /></div>

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">Payment Gateway Configuration</h1>
          {commandCentral && (
            <p className="mt-1 text-sm text-gray-500">
              Prerequisites: authorised target company selected explicitly; credentials are entered only in the save form and never echoed back. Blockers: target-scoped verification is unavailable pending a scoped contract (below).
            </p>
          )}
        </div>
        <button onClick={openAdd} className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 flex items-center gap-1"><Plus className="w-4 h-4" />Add Provider</button>
      </div>

      {error && <ErrorNotice className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-red-700"><AlertTriangle className="w-4 h-4" />{error}</ErrorNotice>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded-lg flex items-center gap-2 text-green-700"><Check className="w-4 h-4" />{success}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-xl border">
          <div className="p-4 border-b">
            <h3 className="font-semibold">Configured Providers</h3>
          </div>
          <div className="p-4 space-y-3">
            {providersError ? (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                <p>Provider configuration could not be loaded: {providersError}</p>
                <p className="mt-1 text-xs">Known settings are not shown while this read has failed.</p>
                <button onClick={() => load()} className="mt-2 px-3 py-1 bg-white border rounded-lg text-xs hover:bg-red-100">Retry provider configuration</button>
              </div>
            ) : configs.length === 0 ? (
              <div className="text-gray-500 text-sm">No payment providers configured</div>
            ) : configs.map(c => (
              <div key={c.id} className="flex items-center justify-between p-3 border rounded-lg">
                <div>
                  <div className="font-medium">{c.label || c.provider}</div>
                  <div className="text-xs text-gray-500">{c.provider} | {c.mode} | {c.currency}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-0.5 rounded text-xs ${c.is_active ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>{c.is_active ? 'Active' : 'Inactive'}</span>
                  <button onClick={() => openEdit(c)} className="p-1 hover:bg-gray-100 rounded"><Pencil className="w-4 h-4" /></button>
                </div>
              </div>
            ))}
            <button onClick={openAdd} className="w-full p-3 border-2 border-dashed rounded-lg text-gray-400 hover:text-gray-600 hover:border-gray-300 text-sm">+ Add Provider</button>
          </div>
        </div>

        <div className="bg-white rounded-xl border">
          <div className="p-4 border-b">
            <h3 className="font-semibold">Recent Transactions</h3>
          </div>
          <div className="p-4">
            {dashboardError ? (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
                <p>Payment dashboard could not be loaded: {dashboardError}</p>
                <p className="mt-1 text-xs">Provider settings above are unaffected; transaction figures are unknown, not zero.</p>
                <button onClick={() => load()} className="mt-2 px-3 py-1 bg-white border rounded-lg text-xs hover:bg-red-100">Retry dashboard</button>
              </div>
            ) : (!Array.isArray(dashboard.recent_transactions) || dashboard.recent_transactions.length === 0) ? (
              <div className="text-gray-500 text-sm">No transactions yet</div>
            ) : (
              <div className="space-y-2">
                {dashboard.recent_transactions.slice(0, 5).map(t => (
                  <div key={t.id} className="flex items-center justify-between p-2 border rounded text-sm">
                    <div>
                      <div className="font-medium">{t.provider}</div>
                      <div className="text-xs text-gray-500">{new Date(t.created_at).toLocaleString()}</div>
                    </div>
                    <div className="text-right">
                      <div>{t.currency} {Number(t.amount).toFixed(2)}</div>
                      <span className={`px-1.5 py-0.5 rounded text-xs ${t.status === 'completed' ? 'bg-green-100 text-green-800' : t.status === 'failed' ? 'bg-red-100 text-red-800' : 'bg-yellow-100 text-yellow-800'}`}>{t.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border">
          <div className="p-4 border-b">
            <h3 className="font-semibold">Failed Transactions</h3>
          </div>
          <div className="p-4">
            {(!Array.isArray(dashboard.failed_transactions) || dashboard.failed_transactions.length === 0) ? (
              <div className="text-gray-500 text-sm">No failed transactions</div>
            ) : (
              <div className="space-y-2">
                {dashboard.failed_transactions.map(t => (
                  <div key={t.id} className="p-2 border rounded text-sm bg-red-50">
                    <div className="font-medium">{t.provider} - {t.currency} {Number(t.amount).toFixed(2)}</div>
                    <div className="text-xs text-red-600">{t.error_message || 'Unknown error'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border">
          <div className="p-4 border-b">
            <h3 className="font-semibold">{commandCentral ? 'Generic Sandbox Signature Check' : 'Webhook Signature Check'}</h3>
          </div>
          <div className="p-4 space-y-3">
            {commandCentral ? (
              <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <p>Disabled for the selected company pending a scoped validation contract. This verification path does not carry the selected lodge, so it cannot confirm this company&apos;s provider configuration.</p>
                <p className="mt-1 text-xs">Verify a sandbox provider signature without creating a payment or settling a booking — generic sandbox checks only, never target readiness.</p>
              </div>
            ) : (
              <p className="text-sm text-gray-500">Generic sandbox check only: verify a sandbox provider signature without creating a payment or settling a booking. This is not tied to a specific business configuration.</p>
            )}
            <div>
              <label className="block text-sm font-medium mb-1">Provider</label>
              <select disabled={commandCentral} value={signatureTest.provider} onChange={e => setSignatureTest({ ...signatureTest, provider: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm disabled:opacity-50">
                <option value="">Select...</option>
                {configs.map(c => <option key={c.id || c.provider} value={c.provider}>{c.label || c.provider}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Signature</label>
              <input disabled={commandCentral} value={signatureTest.signature} onChange={e => setSignatureTest({ ...signatureTest, signature: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm disabled:opacity-50" placeholder="provider signature" />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Timestamp</label>
              <input disabled={commandCentral} value={signatureTest.timestamp} onChange={e => setSignatureTest({ ...signatureTest, timestamp: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm disabled:opacity-50" placeholder="optional provider timestamp" />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Payload</label>
              <textarea disabled={commandCentral} value={signatureTest.payload} onChange={e => setSignatureTest({ ...signatureTest, payload: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm min-h-[90px] font-mono disabled:opacity-50" />
            </div>
            <button onClick={handleVerifySignature} disabled={commandCentral} className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm hover:bg-purple-700 disabled:opacity-50 flex items-center gap-1"><ShieldCheck className="w-4 h-4" />Verify Signature</button>
            {testResult && (
              <div className={`p-3 border rounded-lg text-sm ${testResult.verified ? 'bg-green-50' : 'bg-amber-50'}`}>
                <div className={`font-medium ${testResult.verified ? 'text-green-800' : 'text-amber-800'}`}>Verification Result: {testResult.verified ? 'verified' : 'not verified'}</div>
                {testResult.provider && <div className="text-xs mt-1">Provider: {testResult.provider}</div>}
                {testResult.reason && <div className="text-xs mt-1">{testResult.reason}</div>}
                <div className="text-xs mt-1 text-gray-500">Generic sandbox result only — it does not confirm a business provider configuration.</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {showModal && (
        <Modal title={editing ? 'Edit Provider' : 'Add Provider'} onClose={closeModal}>
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-sm font-medium mb-1">Provider</label>
                <select value={form.provider} onChange={e => setForm({ ...form, provider: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" required>
                  <option value="">Select...</option>
                  {PROVIDERS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                </select></div>
              <div><label className="block text-sm font-medium mb-1">Mode</label>
                <select value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm">
                  <option value="test">Test</option>
                  <option value="live">Live</option>
                </select></div>
            </div>
            <div><label className="block text-sm font-medium mb-1">Label</label>
              <input value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="My Payment Provider" /></div>
            <div><label className="block text-sm font-medium mb-1">Public Key</label>
              <input value={form.public_key} onChange={e => setForm({ ...form, public_key: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="pk_..." /></div>
            <div className="relative"><label className="block text-sm font-medium mb-1">Secret Key</label>
              <div className="flex gap-2">
                <input type={showSecrets.secret_key ? 'text' : 'password'} value={form.secret_key} onChange={e => setForm({ ...form, secret_key: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="sk_..." />
                <button type="button" onClick={() => setShowSecrets({ ...showSecrets, secret_key: !showSecrets.secret_key })} className="p-2 border rounded-lg hover:bg-gray-50">{showSecrets.secret_key ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
              </div></div>
            <div className="relative"><label className="block text-sm font-medium mb-1">Webhook Secret</label>
              <div className="flex gap-2">
                <input type={showSecrets.webhook_secret ? 'text' : 'password'} value={form.webhook_secret} onChange={e => setForm({ ...form, webhook_secret: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="whsec_..." />
                <button type="button" onClick={() => setShowSecrets({ ...showSecrets, webhook_secret: !showSecrets.webhook_secret })} className="p-2 border rounded-lg hover:bg-gray-50">{showSecrets.webhook_secret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
              </div></div>
            <div><label className="block text-sm font-medium mb-1">Merchant Account ID</label>
              <input value={form.merchant_account_id} onChange={e => setForm({ ...form, merchant_account_id: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="block text-sm font-medium mb-1">Default Currency</label>
                <input value={form.default_currency} onChange={e => setForm({ ...form, default_currency: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="BWP" /></div>
              <div><label className="block text-sm font-medium mb-1">Country</label>
                <input value={form.country} onChange={e => setForm({ ...form, country: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" placeholder="BW" /></div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={closeModal} className="px-4 py-2 text-sm border rounded-lg hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={saving} className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">{saving ? 'Saving...' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
