import { useLayoutEffect, useRef, useState } from 'react'

// Only the commissioned Bar shell opts in. Other operating modes retain their
// existing dialog behavior. Callbacks are read from the latest render.
export function useBarDialogKeyboard(options) {
  const dialogRef = useRef(null)
  const latest = useRef(options)
  latest.current = options
  const [enabled, setEnabled] = useState(false)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog?.closest('.hpos-app-shell[data-bar-only="true"]')) return
    setEnabled(true)
    const previous = document.activeElement
    const focusable = () => [...dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length)
    const handleKey = event => {
      // Let the input method finish composing before interpreting keys as
      // dialog actions. Some platforms report composition through keyCode 229.
      if (event.isComposing || event.keyCode === 229) return
      if (event.repeat && ['Enter', ' ', 'Escape'].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!latest.current.busy) latest.current.onClose?.()
        return
      }
      if (event.key === 'Tab') {
        const items = focusable(), first = items[0], last = items.at(-1)
        if (!first) { event.preventDefault(); dialog.focus(); return }
        if (!dialog.contains(document.activeElement) || document.activeElement === dialog ||
            (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        }
        return
      }
      if (!dialog.contains(document.activeElement) || event.altKey || event.ctrlKey || event.metaKey) return
      // In particular, holding a digit must not enter a repeated staff PIN.
      if (event.repeat) return
      latest.current.onKey?.(event)
    }
    document.addEventListener('keydown', handleKey, true)
    dialog.focus()
    return () => {
      document.removeEventListener('keydown', handleKey, true)
      if (previous?.isConnected && (dialog.contains(document.activeElement) || document.activeElement === document.body)) previous.focus()
    }
  }, [])

  return { dialogRef, enabled }
}
