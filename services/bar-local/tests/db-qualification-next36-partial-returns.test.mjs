// Explicit guarded qualification only. The candidate is not an installed migration.
import '../qualification/next36-partial-returns/qualify.mjs'

// The posting guard is a separate, explicitly opted-in candidate. It must
// never be applied to the installed service suite or the base qualification.
if (process.env.QUALIFY_NEXT36_LINE_GUARD === '1') {
  await import('../qualification/next36-partial-returns/line-guard-qualification.mjs')
}
