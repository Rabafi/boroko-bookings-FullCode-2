import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'

// The signup-confirmation page has its own in-memory Auth client. Load it
// without starting the Manager session or reading saved business data.
const { default: Page } = window.location.pathname === '/confirm-email'
  ? await import('./pages/ConfirmEmail.jsx')
  : await import('./App.jsx')

createRoot(/** @type {HTMLElement} */ (document.getElementById('root'))).render(
  <StrictMode>
    <Page />
  </StrictMode>,
)
