import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'

// The signup-confirmation page has its own in-memory Auth client. Load it
// without starting the Manager session or reading saved business data.
const isConfirmationPage = window.location.pathname === '/confirm-email'
const isExpiredEmailLink = [window.location.hash.slice(1), window.location.search.slice(1)]
  .some((params) => new URLSearchParams(params).get('error_code') === 'otp_expired')
const { default: Page } = isConfirmationPage
  ? await import('./pages/ConfirmEmail.jsx')
  : isExpiredEmailLink
    ? await import('./pages/ExpiredPasswordLink.jsx')
    : await import('./App.jsx')

createRoot(/** @type {HTMLElement} */ (document.getElementById('root'))).render(
  <StrictMode>
    <Page />
  </StrictMode>,
)
