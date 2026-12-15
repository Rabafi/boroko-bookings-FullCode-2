// @ts-check
import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { SearchPanel } from '../GlobalSearch'

/**
 * Ctrl+K search overlay (CC05). Opens over the current route without
 * navigating away, so the record/context behind it is preserved on close.
 * Escape (or backdrop/close) returns focus to the element that opened it.
 *
 * @param {{onClose: () => void, onOpenResult: (result: import('./searchAdapter.js').adaptSearchResults extends (...args: never[]) => infer R ? R['results'][number] : never) => void}} props
 */
export default function SearchOverlay({ onClose, onOpenResult }) {
  const dialogRef = useRef(null)
  const openerRef = useRef(null)
  if (!openerRef.current && typeof document !== 'undefined') openerRef.current = document.activeElement

  useEffect(() => {
    return () => {
      const opener = openerRef.current
      if (opener && typeof opener.focus === 'function') opener.focus()
    }
  }, [])

  /** @param {import('react').KeyboardEvent<HTMLDivElement>} e */
  const handleKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key !== 'Tab') return
    // Keep Tab inside the dialog.
    const root = dialogRef.current
    if (!root) return
    const focusable = Array.from(root.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])'))
      .filter((el) => !el.hasAttribute('disabled') && !el.getAttribute('aria-hidden'))
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-16 print:hidden"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search Command Central"
        className="w-full max-w-2xl rounded-2xl border border-gray-700 bg-gray-900 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Search</h2>
          <button type="button" onClick={onClose} aria-label="Close search" className="text-gray-400 hover:text-white">
            <X size={18} />
          </button>
        </div>
        <SearchPanel inputId="cc-global-search-overlay" autoFocus onEscape={onClose} onOpenResult={onOpenResult} />
        <p className="mt-3 text-[11px] text-gray-500">↑ ↓ select · Enter open · Esc return to the current record</p>
      </div>
    </div>
  )
}
