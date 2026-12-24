// Explicit guarded qualification only. The candidate is not an installed migration.
import '../qualification/next35-stock-observations/qualify.mjs'

if (process.env.QUALIFY_NEXT35_FORECAST_INTEGRATION === '1') {
  await import('../qualification/next35-forecast-integration/qualify.mjs')
}
