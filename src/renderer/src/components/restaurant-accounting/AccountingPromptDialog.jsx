import { useCallback, useEffect, useRef, useState } from 'react'
import { AccountingButton, inputClass, labelClass } from './RestaurantAccountingUi'

// Controlled replacement for the native browser prompt on local Bar Accounting surfaces.
// promptText() resolves with the entered string on submit, or null when the
// operator cancels (Cancel button, Escape, or backdrop click) so callers keep
// their existing "if (!value) return" no-dispatch guard. The entered value is
// returned exactly as typed; callers keep their existing trimming/payload
// handling and the server remains the authority for PIN and reason checks.
export function accountingPromptCanSubmit(value, required = true) {
  return !required || String(value ?? '').trim().length > 0
}

function AccountingPromptDialog({ request, onSubmit, onCancel }) {
  const [value, setValue] = useState(request.initialValue || '')
  // Submit latch: set on the first submit so a double Enter/click cannot
  // resolve (and therefore dispatch) twice. A fresh mount per request
  // (keyed by request.id in the hook) resets it for every open.
  const submittedRef = useRef(false)
  const inputRef = useRef(null)
  const dialogRef = useRef(null)
  const titleId = `accounting-prompt-title-${request.id}`
  const inputId = `accounting-prompt-input-${request.id}`
  const isPin = request.kind === 'pin'
  const canSubmit = accountingPromptCanSubmit(value, request.required)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try { inputRef.current?.focus() } catch { /* focus is best-effort */ }
    })
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (submittedRef.current) return
        event.preventDefault()
        onCancel()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = Array.from(dialogRef.current.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )).filter((node) => node.offsetParent !== null || node === document.activeElement)
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onCancel])

  const submit = (event) => {
    event.preventDefault()
    if (submittedRef.current || !accountingPromptCanSubmit(value, request.required)) return
    submittedRef.current = true
    onSubmit(value)
  }

  const cancel = () => {
    if (submittedRef.current) return
    onCancel()
  }

  return <div
    className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/45 p-4"
    role="presentation"
    onMouseDown={(event) => { if (event.target === event.currentTarget) cancel() }}
  >
    <section
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-[0_28px_90px_rgba(15,23,42,0.28)]"
    >
      <h2 id={titleId} className="text-base font-extrabold text-slate-900">{request.title}</h2>
      <form onSubmit={submit} className="mt-4 space-y-4">
        <label htmlFor={inputId} className={labelClass}>
          {request.label}
          <input
            ref={inputRef}
            id={inputId}
            className={`${inputClass} mt-1`}
            type={isPin ? 'password' : 'text'}
            inputMode={isPin ? 'numeric' : undefined}
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            required={request.required}
          />
        </label>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AccountingButton type="button" tone="secondary" onClick={cancel}>{request.cancelLabel}</AccountingButton>
          <AccountingButton type="submit" disabled={!canSubmit}>{request.confirmLabel}</AccountingButton>
        </div>
      </form>
    </section>
  </div>
}

export function useAccountingPrompt() {
  const [request, setRequest] = useState(null)
  const resolverRef = useRef(null)
  const returnFocusRef = useRef(null)
  const requestIdRef = useRef(0)

  const settle = useCallback((value) => {
    const resolve = resolverRef.current
    resolverRef.current = null
    setRequest(null)
    if (resolve) resolve(value)
    const target = returnFocusRef.current
    returnFocusRef.current = null
    if (target && typeof target.focus === 'function') {
      requestAnimationFrame(() => { try { target.focus() } catch { /* best-effort */ } })
    }
  }, [])

  const promptText = useCallback(({ kind = 'text', title, label, confirmLabel = 'Confirm', cancelLabel = 'Cancel', required = true, initialValue = '' } = {}) => new Promise((resolve) => {
    // A second prompt supersedes (cancels) any open one without dispatching.
    if (resolverRef.current) {
      const previous = resolverRef.current
      resolverRef.current = null
      previous(null)
    }
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    resolverRef.current = resolve
    requestIdRef.current += 1
    setRequest({
      id: requestIdRef.current,
      kind,
      title: title || label || 'Confirm',
      label: label || title || '',
      confirmLabel,
      cancelLabel,
      required,
      initialValue: String(initialValue ?? ''),
    })
  }), [])

  // Unmounting with a prompt open resolves it as cancelled, never as a value.
  useEffect(() => () => {
    if (resolverRef.current) {
      const resolve = resolverRef.current
      resolverRef.current = null
      resolve(null)
    }
  }, [])

  const handleSubmit = useCallback((value) => settle(value), [settle])
  const handleCancel = useCallback(() => settle(null), [settle])

  const dialog = request
    ? <AccountingPromptDialog key={request.id} request={request} onSubmit={handleSubmit} onCancel={handleCancel} />
    : null

  return { promptText, dialog }
}
