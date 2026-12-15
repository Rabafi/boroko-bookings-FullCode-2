// @ts-check
import { useState } from 'react'

/** @param {{onConnect?:(request:{base_url:string,certificate_fingerprint:string,staff_id?:string,pin?:string,email?:string,password?:string,confirm:string})=>Promise<unknown>}} props */
export default function BarReplacementConnection({ onConnect = (request) => window.api.barLocal.reconnectServer(request) }) {
  const [base, setBase] = useState('')
  const [fingerprint, setFingerprint] = useState('')
  const [staff, setStaff] = useState('')
  const [pin, setPin] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [legacyPin, setLegacyPin] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const connect = async () => {
    setBusy(true); setMessage('')
    try {
      await onConnect({ base_url: base.trim(), certificate_fingerprint: fingerprint.trim(), ...(legacyPin ? { staff_id: staff.trim(), pin } : { email: email.trim(), password }), confirm })
      setMessage('Replacement verified and saved. Restart this till, sign in, then check every saved operation before trading.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Replacement was not verified. The original profile is retained.') }
    finally { setBusy(false); setPin(''); setPassword('') }
  }
  return <details className="bar-recovery-details bar-recovery-replacement">
    <summary>Advanced · Owner: connect this till to a replacement server</summary>
    <p className="bar-recovery-help">This reconnects a preserved till only after the original Bar authority has already been safely promoted. It does not restore an offline backup or prove that a failed host cannot write. Do not use it to activate a machine restored from an offline backup. Your original device credential and saved operations are kept; a new empty Bar cannot replace your existing Bar.</p>
    <label className="bar-recovery-label">Replacement service address<input value={base} onChange={e => setBase(e.target.value)} placeholder="https://192.168.1.20:8787" /></label>
    <label className="bar-recovery-label">Server certificate fingerprint<input value={fingerprint} onChange={e => setFingerprint(e.target.value)} /></label>
    <label className="bar-recovery-label" style={{ display: 'flex', gridTemplateColumns: 'auto 1fr', alignItems: 'center', gap: 8 }}><input type="checkbox" checked={legacyPin} onChange={e => setLegacyPin(e.target.checked)} />My original owner account uses a staff ID and PIN</label>
    {legacyPin ? <>
      <label className="bar-recovery-label">Owner staff ID<input value={staff} onChange={e => setStaff(e.target.value)} /></label>
      <label className="bar-recovery-label">Owner PIN<input type="password" autoComplete="off" inputMode="numeric" maxLength={12} value={pin} onChange={e => setPin(e.target.value)} /></label>
    </> : <>
      <label className="bar-recovery-label">Owner email<input type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label className="bar-recovery-label">Owner password<input type="password" autoComplete="off" maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></label>
    </>}
    <label className="bar-recovery-label">Type RECONNECT_SERVER<input value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
    <button type="button" disabled={busy || confirm !== 'RECONNECT_SERVER'} onClick={() => void connect()} className="bar-recovery-button" style={{ marginTop: 12 }}>{busy ? 'Verifying original Bar…' : 'Verify replacement and restart'}</button>
    {message && <p role="status" className="bar-recovery-help">{message}</p>}
  </details>
}
