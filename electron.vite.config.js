import { existsSync } from 'node:fs'
import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin, loadEnv } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { PRODUCT_IDS } from './packages/product-config/index.js'

const allowedRendererHost = process.env.ELECTRON_RENDERER_ALLOWED_HOST?.trim()
const productId = process.env.BOROKO_PRODUCT?.trim()
if (!PRODUCT_IDS.includes(productId)) {
  throw new Error(`BOROKO_PRODUCT must be explicitly set to one of: ${PRODUCT_IDS.join(', ')}`)
}
const productDefine = { __TSA_BONNO_PRODUCT__: JSON.stringify(productId) }

const makeConfig = (development) => defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: productDefine,
    build: {
      outDir: development ? '.tmp/dev-desktop/hospitality-pos/main' : `out/${productId}/main`,
      ...(productId === 'hospitality-pos' ? {
        rollupOptions: {
          input: {
            index: resolve('src/main/index.js'),
            barStorageWorker: resolve('src/main/bar-local/profileStorageWorker.js')
          }
        }
      } : {})
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    define: productDefine,
    build: { outDir: development ? '.tmp/dev-desktop/hospitality-pos/preload' : `out/${productId}/preload` }
  },
  renderer: {
    define: productDefine,
    server: allowedRendererHost ? { allowedHosts: [allowedRendererHost] } : {},
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), {
      name: 'startup-product-style',
      transformIndexHtml(html) {
        let next = html.replace('<html>', `<html data-startup-product="${productId}">`)
        if (development) {
          // Vite's React preamble is an inline module script; dev CSP must allow it.
          next = next.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        }
        return next
      }
    }],
    build: {
      outDir: `out/${productId}/renderer`,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom') || id.includes('node_modules/react-router-dom')) {
              return 'react-vendor'
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'icons'
            }
            if (id.includes('node_modules/date-fns')) {
              return 'dates'
            }
            if (id.includes('node_modules/@supabase/supabase-js')) {
              return 'supabase'
            }
            if (id.includes('node_modules/@e965/xlsx') || id.includes('node_modules/xlsx')) {
              return 'xlsx'
            }
            return undefined
          }
        }
      }
    }
  }
})

export default defineConfig(({ command, mode }) => {
  if (command === 'build' && productId === 'lodge-camp') {
    const root = process.cwd()
    for (const file of ['postcss.config.js', 'tailwind.config.js']) {
      if (!existsSync(resolve(root, file))) {
        throw new Error(`LodgingOS build requires ${file} to compile its interface styles.`)
      }
    }
    const env = loadEnv(mode, root, 'VITE_SUPABASE_')
    const url = env.VITE_SUPABASE_URL?.trim() || ''
    if (!URL.canParse(url) || !['https:', 'http:'].includes(new URL(url).protocol)) {
      throw new Error('LodgingOS build requires a valid VITE_SUPABASE_URL.')
    }
    if (!env.VITE_SUPABASE_KEY?.trim()) {
      throw new Error('LodgingOS build requires VITE_SUPABASE_KEY (the public client key).')
    }
  }
  // Keep the running POS preload available when release output is cleaned or rebuilt.
  return makeConfig(command === 'serve' && productId === 'hospitality-pos')
})
