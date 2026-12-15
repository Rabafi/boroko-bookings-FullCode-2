import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { PRODUCT_IDS } from './packages/product-config/index.js'

const allowedRendererHost = process.env.ELECTRON_RENDERER_ALLOWED_HOST?.trim()
const productId = process.env.BOROKO_PRODUCT?.trim()
if (!PRODUCT_IDS.includes(productId)) {
  throw new Error(`BOROKO_PRODUCT must be explicitly set to one of: ${PRODUCT_IDS.join(', ')}`)
}
const productDefine = { __TSA_BONNO_PRODUCT__: JSON.stringify(productId) }

export default defineConfig(({ command }) => ({
  main: {
    plugins: [externalizeDepsPlugin()],
    define: productDefine,
    // The dev launcher can start without staging the Bar server or compiling its contracts.
    resolve: command === 'serve' ? {
      alias: { '@tsa-bonno/bar-contracts': resolve('packages/bar-contracts/src/index.ts') }
    } : undefined,
    build: { outDir: `out/${productId}/main`, rollupOptions: { input: { index: resolve('src/main/index.js'), barStorageWorker: resolve('src/main/bar-local/profileStorageWorker.js') } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    define: productDefine,
    build: { outDir: `out/${productId}/preload` }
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
        return html.replace('<html>', `<html data-startup-product="${productId}">`)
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
}))
