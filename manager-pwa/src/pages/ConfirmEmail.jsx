import { useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { ArrowRight, CircleAlert, CircleCheck, Mail } from 'lucide-react'
import hospitalityLogo from '../assets/tsa-bonno-hospitalityos-logo-light.png'

function confirmationToken() {
  const values = new URLSearchParams(window.location.hash.slice(1)).getAll('token_hash')
  return values.length === 1 && /^[\w-]{1,256}$/.test(values[0]) ? values[0] : null
}

export default function ConfirmEmail() {
  const [token, setToken] = useState(confirmationToken)
  useEffect(() => {
    const readNewLink = () => setToken(confirmationToken())
    window.addEventListener('hashchange', readNewLink)
    return () => window.removeEventListener('hashchange', readNewLink)
  }, [])
  return <ConfirmationForm key={token} token={token} />
}

/** @param {{ token: string|null }} props */
function ConfirmationForm({ token }) {
  const [status, setStatus] = useState(token ? 'ready' : 'invalid')
  const inFlight = useRef(false)

  async function confirm() {
    if (!token || inFlight.current) return
    inFlight.current = true
    setStatus('verifying')
    try {
      window.history.replaceState(null, '', '/confirm-email')
      const { auth } = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
        auth: {
          storageKey: 'boroko-email-confirmation',
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        }
      })
      const { data, error } = await auth.verifyOtp({ token_hash: token, type: 'email' })
      if (error) {
        setStatus(error.code === 'otp_expired' ? 'expired' : 'unavailable')
        return
      }
      if (data.session) void auth.signOut({ scope: 'local' }).catch(() => {})
      setStatus(data.user?.email_confirmed_at ? 'verified' : 'unavailable')
    } catch {
      setStatus('unavailable')
    } finally {
      inFlight.current = false
    }
  }

  const verified = status === 'verified'
  const expired = status === 'expired'
  const invalid = status === 'invalid'
  const retry = status === 'unavailable'
  const verifying = status === 'verifying'
  const needsAttention = expired || invalid || retry
  const StatusIcon = verified ? CircleCheck : needsAttention ? CircleAlert : Mail

  return (
    <main className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top,#edf6f0_0%,#f8f7f2_65%)] px-4 py-10 text-[#142b23] sm:px-8">
      <section className="w-full max-w-md overflow-hidden rounded-[1.75rem] border border-[#dae5dd] bg-white shadow-[0_22px_65px_-30px_#174c3a66]" aria-labelledby="confirmation-title">
        <div className="grid min-h-36 place-items-center border-b-4 border-[#c8ad72] bg-[linear-gradient(125deg,#102f27,#174c3a)] px-8 py-6">
          <img src={hospitalityLogo} alt="Tsa Bonno HospitalityOS" className="h-20 w-full max-w-64 object-contain" />
        </div>
        <div className="px-6 pb-8 pt-7 sm:px-9 sm:pb-10 sm:pt-8">
          <div className={`mb-5 inline-grid h-12 w-12 place-items-center rounded-2xl ${needsAttention ? 'bg-[#fff3df] text-[#80511b]' : 'bg-[#e8f4eb] text-[#174c3a]'}`}>
            <StatusIcon size={23} aria-hidden="true" />
          </div>
          <h1 id="confirmation-title" className="text-2xl font-bold tracking-tight sm:text-[1.75rem]">
            {verified ? 'Email verified' : 'Confirm your Tsa Bonno email'}
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-[#4c6157]" role="status">
            {verified && 'You can close this page and sign in to your Tsa Bonno desktop app. If you use the Manager app, you can sign in below.'}
            {expired && 'This link has expired or was already used. If you have already confirmed your email, sign in. Otherwise, ask your administrator for a fresh confirmation email.'}
            {invalid && 'Open the link in your latest confirmation email. If you need a fresh link, ask your administrator.'}
            {retry && 'We could not verify the email. Check your connection and try again, or ask your administrator for a fresh link.'}
            {verifying && 'Checking your confirmation link…'}
            {status === 'ready' && 'Confirm this email to finish setting up your account.'}
          </p>
          {!verified && !expired && !invalid && (
            <button type="button" onClick={confirm} disabled={verifying} className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#174c3a] px-4 py-3 text-sm font-semibold text-[#ffffff] hover:bg-[#103d2e] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#174c3a] disabled:opacity-60">
              {verifying ? 'Verifying…' : retry ? 'Try again' : 'Confirm email'}
              {!verifying && <ArrowRight size={17} aria-hidden="true" />}
            </button>
          )}
          <a className={`mt-6 flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#174c3a] ${verified ? 'bg-[#174c3a] text-[#ffffff] hover:bg-[#103d2e]' : 'border border-[#d6e3da] text-[#174c3a] hover:bg-[#f0f7f1]'}`} href="/">
            Sign in to Manager <ArrowRight size={17} aria-hidden="true" />
          </a>
        </div>
      </section>
    </main>
  )
}
