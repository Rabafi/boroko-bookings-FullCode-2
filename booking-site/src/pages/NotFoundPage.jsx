import { useEffect, useRef } from 'react'

export default function NotFoundPage() {
  const headingRef = useRef(/** @type {HTMLHeadingElement|null} */ (null))

  useEffect(() => {
    if (headingRef.current) {
      headingRef.current.setAttribute('tabIndex', '-1')
      headingRef.current.focus()
    }
  }, [])

  return (
    <div className="flex min-h-screen items-center justify-center overflow-x-hidden bg-[var(--bg)] px-4">
      <div className="surface-card max-w-md rounded-[32px] p-8 text-center">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-[var(--brand-soft)] text-3xl">🏕️</div>
        <h1 ref={headingRef} className="font-display break-words text-3xl text-[var(--text)]" tabIndex={-1}>
          Booking page not found
        </h1>
        <p className="mt-3 text-sm leading-7 text-[var(--muted)]">
          The booking link you opened does not exist or is no longer active. Please check the link or contact the property directly.
        </p>
        <p className="mt-6 text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">
          Reservation page
        </p>
      </div>
    </div>
  )
}
