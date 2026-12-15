// @ts-check
import { useEffect, useRef } from 'react'

/**
 * @param {boolean} open
 * @param {() => void} onClose
 * @returns {void}
 */
export function useSheetDismiss(open, onClose) {
  const dismiss = useRef(onClose)
  useEffect(() => { dismiss.current = onClose }, [onClose])

  useEffect(() => {
    if (!open) return
    const trigger = document.activeElement
    /** @param {KeyboardEvent} event */
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss.current()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [open])
}
