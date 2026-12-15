import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './styles/hospitality-pos.css'
import './styles/restaurant-workspaces.css'
import './components/hotel/hotelTheme.css'
import App from './App'

// Last-resort renderer fallback: a crash must never leave a blank window.
const showFatal = (message) => {
  try {
    const root = document.getElementById('root')
    if (!root || root.childElementCount > 0) return
    const main = document.createElement('main')
    main.style.cssText = 'min-height:100vh;display:grid;place-items:center;background:#f6efe7;color:#36463a;font-family:system-ui,sans-serif;padding:24px'
    const card = document.createElement('section')
    card.style.cssText = 'max-width:560px;background:#fff;border:1px solid #eadfe3;border-radius:16px;padding:24px'
    const title = document.createElement('h1')
    title.textContent = 'This screen could not be shown'
    title.style.cssText = 'font-size:20px;font-weight:800;margin:0 0 8px'
    const text = document.createElement('p')
    text.textContent = 'Your saved Bar data is unchanged. Reload this window, or go back to the Bar setup choices.'
    text.style.cssText = 'margin:0 0 12px;font-size:14px;line-height:1.5'
    const detail = document.createElement('pre')
    detail.textContent = String(message || 'Unknown error')
    detail.style.cssText = 'white-space:pre-wrap;word-break:break-word;background:#faf5f7;border:1px solid #eadfe3;border-radius:8px;padding:10px;font-size:12px'
    card.append(title, text, detail)
    main.append(card)
    root.append(main)
  } catch { /* never recurse or mask the original failure */ }
}
window.addEventListener('error', (event) => showFatal(event?.error?.message || event?.message))
window.addEventListener('unhandledrejection', (event) => showFatal(event?.reason?.message || event?.reason))

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
