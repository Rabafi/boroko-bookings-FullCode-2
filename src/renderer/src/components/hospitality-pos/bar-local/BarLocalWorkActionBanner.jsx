// @ts-check
/**
 * R05 shared work-action banner (2026-12-18): renders the cross-surface
 * states of deriveSurfaceWorkAction that no surface currently explains —
 * reconnect, lock, check-previous and no-trading-permission — with a
 * route to the owning surface. Presentation only: the decision function
 * chooses, the server still validates every action.
 *
 * Deliberate suppressions (return null):
 * - check-status / resolve-recount: My Shift already renders these inline
 *   from the same decision; duplicating them would show the warning twice.
 * - start-work / start-selling / resume-selling / sell family: each
 *   surface's own primary control owns its start path (Till/Sell never
 *   start work from a trading surface; they route to My Shift instead).
 * - Till/Sell mounts: pending verified snapshot reads Till does not yet
 *   expose as proven values — a retained verified attendance state, a
 *   shift state distinguishing failed/not-loaded from verified-none, an
 *   unresolved boolean distinguishing a failed recovery probe from
 *   verified-none, and a boolean trading capability for the serving
 *   operator. Mounting with guessed fields would show false blockers.
 * - Team check-previous: Team mounts from its verified attendance load
 *   but does not read Till unresolved work, so it never asserts that
 *   state; its own pending-attendance warning stays inline on Team.
 */

/**
 * @param {{decision?: {action?: string, blockers?: string[]} | null,
 *          onOpenMyShift?: () => void, onOpenShiftClose?: () => void}} props
 */
export default function BarLocalWorkActionBanner({ decision, onOpenMyShift, onOpenShiftClose }) {
  if (!decision) return null
  const goMyShift = onOpenMyShift || (() => { window.location.hash = '/hpos/my-shift' })
  void onOpenShiftClose
  if (decision.action === 'reconnect') {
    return <div className="hpos-my-shift-warning" role="alert">The local Bar service could not be reached. Reconnect before starting or resuming work — nothing was started.</div>
  }
  if (decision.action === 'lock') {
    return <div className="hpos-my-shift-warning" role="alert">Sign in to this Bar before starting work.</div>
  }
  if (decision.action === 'check-previous') {
    return (
      <div className="hpos-my-shift-warning" role="alert">
        <span>Resolve your previous Till result first. It is unresolved and must not be repeated or replaced. </span>
        <button type="button" className="hpos-secondary-action" onClick={goMyShift}>Open My Shift</button>
      </div>
    )
  }
  if (Array.isArray(decision.blockers) && decision.blockers.includes('no-trading-permission')) {
    return <div className="hpos-my-shift-warning" role="alert">Your role cannot trade from the Till. Ask a manager if you need Till access.</div>
  }
  return null
}
