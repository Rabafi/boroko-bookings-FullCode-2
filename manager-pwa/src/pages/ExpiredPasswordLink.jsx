import { useRef, useState } from 'react'
import { sendPasswordResetEmail } from '../lib/supabase'

export default function ExpiredPasswordLink() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('ready')
  const sending = useRef(false)

  /** @param {import('react').FormEvent<HTMLFormElement>} event */
  async function requestReset(event) {
    event.preventDefault()
    if (sending.current || status === 'sent') return
    sending.current = true
    setStatus('sending')
    try {
      await sendPasswordResetEmail(email.trim().toLowerCase())
      setStatus('sent')
    } catch {
      setStatus('failed')
    } finally {
      sending.current = false
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-950 px-6 text-white">
      <div className="w-full max-w-sm space-y-5">
        <h1 className="text-2xl font-bold">Password reset link expired</h1>
        <p className="text-sm text-gray-300">This link expired or was already used. Enter your work email to request a new one.</p>
        {status === 'sent' ? (
          <p role="status" className="text-sm text-green-200">If this email has a Tsa Bonno account, look for a new reset email and open its latest link.</p>
        ) : (
          <form className="space-y-3" onSubmit={requestReset}>
            <label className="block text-sm" htmlFor="reset-email">Work email</label>
            <input
              id="reset-email"
              className="w-full rounded-xl border border-gray-600 bg-gray-800 px-4 py-3"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
            {status === 'failed' && (
              <p role="alert" className="text-sm text-red-300">We couldn’t request a reset link. Check your connection and try again in a moment.</p>
            )}
            <button type="submit" disabled={status === 'sending'} className="w-full rounded-xl bg-green-700 px-4 py-3 font-semibold hover:bg-green-600 disabled:opacity-60">
              {status === 'sending' ? 'Requesting…' : 'Request a new link'}
            </button>
          </form>
        )}
        <a
          href="/"
          onClick={() => sessionStorage.removeItem('boroko_password_recovery')}
          className="block text-center text-sm font-semibold text-green-300 hover:underline"
        >
          Back to Tsa Bonno sign in
        </a>
      </div>
    </main>
  )
}
