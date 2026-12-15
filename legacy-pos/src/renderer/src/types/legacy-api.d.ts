import type { LegacyWindowApi } from '../../../shared/legacyApiContract.js'

declare global {
  interface Window {
    api: LegacyWindowApi
  }
}

export {}
