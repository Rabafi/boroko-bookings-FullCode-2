import { createRequire } from 'node:module'
import { createCcReadFence } from '../../src/renderer/src/components/command-central/readFence.js'
import * as releaseRecovery from '../../src/renderer/src/utils/ccReleaseRecovery.js'
import * as releaseJournal from '../../src/renderer/src/utils/releaseIntentJournal.js'
import { compareVersions } from '../../src/shared/releases/releaseVersion.js'

const esbuild = createRequire(import.meta.url)('esbuild')

// Run the production tab functions with stable hooks and their real policy helpers.
export function createReleaseRenderer(source, api, initialProduct = null) {
  const states = [], effects = [], dependencies = []
  let hook = 0, initialized = false
  const react = {
    useState(initial) {
      const i = hook++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
    useRef(initial) { const i = hook++; return states[i] ??= { current: initial } },
    useEffect(effect, deps) {
      const i = hook++
      if (!dependencies[i] || !deps || deps.some((d, n) => !Object.is(d, dependencies[i][n]))) {
        dependencies[i] = deps || []
        effects.push(effect)
      }
    },
    useLayoutEffect() { hook++ },
    useCallback(callback) { hook++; return callback }
  }
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  const stub = () => null
  const mockRequire = spec => {
    if (spec === 'react') return react
    if (spec === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: Symbol.for('react.fragment') }
    if (spec === './command-central/readFence') return { createCcReadFence }
    if (spec === '../utils/ccReleaseRecovery') return releaseRecovery
    if (spec === '../utils/releaseIntentJournal') return releaseJournal
    if (spec === '../../../shared/releases/releaseVersion.js') return { compareVersions }
    if (spec === './shared/Pagination') return { default: stub, usePagination: items => ({ page: 1, setPage() {}, totalPages: 1, paginated: items }) }
    if (spec === './shared/Toast') return { useToast: () => ({ success() {}, error() {}, info() {} }) }
    return new Proxy({ default: stub }, { get: (target, key) => key in target ? target[key] : stub })
  }
  const exposed = source.replace('function FeaturesTab()', 'export function FeaturesTab()')
    .replace('function AppVersionsTab({ actorId })', 'export function AppVersionsTab({ actorId })')
    .replace('function AppVersionsTab()', 'export function AppVersionsTab()')
  const code = esbuild.transformSync(exposed, { loader: 'jsx', format: 'cjs', jsx: 'automatic', target: 'es2022' }).code
  const module = { exports: {} }, storage = new Map()
  const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
  new Function('require', 'module', 'exports', 'window', code)(mockRequire, module, module.exports, { api, localStorage })
  const render = component => {
    hook = 0
    let tree = component({ actorId: 'fixture-operator' })
    if (!initialized && initialProduct && component === module.exports.AppVersionsTab) {
      initialized = true
      const find = node => !node || typeof node !== 'object' ? null : node.type === 'select' ? node
        : [].concat(node.props?.children || []).map(find).find(Boolean)
      find(tree)?.props.onChange({ target: { value: initialProduct } })
      hook = 0
      tree = component({ actorId: 'fixture-operator' })
    }
    return tree
  }
  return { module, states, render, async load() {
    for (const effect of effects.splice(0)) effect()
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
  } }
}
