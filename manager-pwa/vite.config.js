/* global process */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootPackage = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'))
const sourceBuildId = [
  process.env.VERCEL_GIT_COMMIT_SHA,
  process.env.COMMIT_REF,
  process.env.GITHUB_SHA
].find((value) => typeof value === 'string' && value.trim())
const buildId = process.env.VITE_BUILD_ID?.trim()
  || `${sourceBuildId?.trim().slice(0, 12) || 'vite'}-${Date.now().toString(36)}`

// The service worker installs the complete build, including dynamic imports.
// Runtime browsing alone cannot populate routes that have never been opened.
function offlineShellManifest() {
  const publicRoot = path.resolve(__dirname, 'public')
  function publicAssets(directory, prefix = '') {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const relative = `${prefix}/${entry.name}`
      if (entry.isDirectory()) return publicAssets(path.join(directory, entry.name), relative)
      return entry.isFile() && !['/sw.js', '/offline-assets.js'].includes(relative) ? [relative] : []
    })
  }
  return {
    name: 'manager-offline-shell-manifest',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const assets = [...new Set(['/index.html', ...publicAssets(publicRoot),
        ...Object.keys(bundle).filter(name => !name.endsWith('.map') && name !== 'sw.js').map(name => `/${name}`)
      ])].sort()
      this.emitFile({ type: 'asset', fileName: 'offline-assets.js',
        source: `self.__MANAGER_OFFLINE_SHELL__=${JSON.stringify({ buildId, assets })};` })
    }
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), offlineShellManifest()],
  define: {
    __BOROKO_APP_VERSION__: JSON.stringify(rootPackage.version),
    __BOROKO_APP_BUILD_ID__: JSON.stringify(buildId)
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, '../src/shared')
    }
  },
  server: {
    fs: {
      allow: ['..']
    }
  }
})
