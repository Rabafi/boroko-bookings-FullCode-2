// @ts-check
import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { Search, Building2, Home, Receipt, LifeBuoy, Users, Server, X } from 'lucide-react'
import { ErrorNotice } from './shared/ErrorNotice'
import { ADMIN_READ_SPECS, decodeAdminResult } from '../utils/adminApi'
import { useScopedRead } from '../utils/useScopedRead'
import { useAuth } from '../app-context'
import { commandCentralOperatorScope } from './command-central/operatorScope'
import { commandCentralSearchErrorMessage, commandCentralSearchRequestKey } from './command-central/searchScope'
import { adaptSearchResults, groupSearchResults, initialHighlightIndex, moveHighlight } from './command-central/searchAdapter.js'

/** @typedef {Record<string, unknown>} AdminCompanyReadView */

const TYPE_ICONS = {
  company: Building2,
  lodges: Home,
  invoice: Receipt,
  ticket: LifeBuoy,
  lead: Users,
  device: Server
}

const TYPE_COLORS = {
  company: 'text-blue-400',
  invoice: 'text-green-400',
  ticket: 'text-amber-400',
  lead: 'text-cyan-400',
  device: 'text-red-400'
}

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LIMIT = 20

/**
 * Shared search panel used by the /search section and by the Ctrl+K overlay
 * (CC05). Reads are scoped (late responses for a superseded query are
 * ignored via useScopedRead), results are typed by searchAdapter, arrows
 * move selection, Enter opens the highlighted result, Escape is handed to
 * the host (overlay closes and returns focus; the section just clears).
 *
 * @param {{onOpenResult?: (result: ReturnType<typeof adaptSearchResults>['results'][number]) => void, onEscape?: () => void, placeholder?: string, inputId?: string, autoFocus?: boolean}} props
 */
export function SearchPanel({ onOpenResult, onEscape, placeholder = 'Search companies, invoices, tickets, leads, devices...', inputId = 'cc-global-search', autoFocus = false }) {
  const { user, authRuntimeStatus } = useAuth()
  const operatorScope = authRuntimeStatus ? commandCentralOperatorScope(user, authRuntimeStatus) : null
  return operatorScope
    ? <ScopedSearchPanel key={operatorScope} operatorScope={operatorScope} onOpenResult={onOpenResult}
        onEscape={onEscape} placeholder={placeholder} inputId={inputId} autoFocus={autoFocus} />
    : <p className="text-xs text-gray-400" role="status">Search is unavailable until the Command Central session is verified.</p>
}

/** @param {{operatorScope:string,onOpenResult?: (result: ReturnType<typeof adaptSearchResults>['results'][number]) => void, onEscape?: () => void, placeholder:string, inputId:string, autoFocus:boolean}} props */
function ScopedSearchPanel({ operatorScope, onOpenResult, onEscape, placeholder, inputId, autoFocus }) {
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [highlighted, setHighlighted] = useState(-1)
  const inputRef = useRef(null)

  // Debounce authorised suggest reads by 250 ms; Enter flushes immediately.
  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < 2) { setDebouncedQuery(''); return undefined }
    const timer = setTimeout(() => setDebouncedQuery(trimmed), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  // A new query clears obsolete highlights synchronously.
  useEffect(() => { setHighlighted(-1) }, [query])

  const scopeKey = commandCentralSearchRequestKey(operatorScope, query, debouncedQuery)
  const { data, error, loading } = useScopedRead(
    scopeKey,
    async (key) => {
      const [, q] = JSON.parse(key)
      try {
        const api = /** @type {{admin?: {globalSearch?: (query: string, limit?: number) => Promise<unknown>}}} */ (window.api)
        if (!api?.admin?.globalSearch) return { ok: false, error: { message: 'Search is unavailable in this session.' } }
        const res = await api.admin.globalSearch(q, SEARCH_LIMIT)
        const decoded = decodeAdminResult('globalSearch', res, ADMIN_READ_SPECS.globalSearch)
        if (!decoded.ok) return { ok: false, error: decoded.error }
        const responseView = /** @type {{results?: unknown} | null | undefined} */ (res)
        return { ok: true, value: adaptSearchResults(responseView?.results, q) }
      } catch (e) {
        return { ok: false, error: { message: commandCentralSearchErrorMessage(e) } }
      }
    },
    { enabled: scopeKey !== null }
  )

  const results = data?.results || []
  const dropped = data?.dropped || 0

  // Only a unique exact match (or a lone result) is pre-highlighted;
  // ambiguous matches require an explicit arrow/click selection.
  useEffect(() => {
    if (data) setHighlighted(initialHighlightIndex(results, debouncedQuery))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const openHighlighted = useCallback(() => {
    const result = results[highlighted]
    if (result && onOpenResult) onOpenResult(result)
  }, [highlighted, results, onOpenResult])

  /** @param {import('react').KeyboardEvent<HTMLInputElement>} e */
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlighted((current) => moveHighlight(current, 1, results.length)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlighted((current) => moveHighlight(current, -1, results.length)) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      const trimmed = query.trim()
      if (trimmed.length >= 2 && debouncedQuery !== trimmed) setDebouncedQuery(trimmed)
      else openHighlighted()
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation()
      if (onEscape) onEscape()
      else { setQuery(''); setDebouncedQuery('') }
    }
  }

  const groups = useMemo(() => groupSearchResults(results), [results])
  const flatIndexByKey = useMemo(() => {
    const map = new Map()
    results.forEach((r, i) => map.set(r.key, i))
    return map
  }, [results])
  const listboxId = `${inputId}-results`

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className="flex-1 relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden="true" />
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={highlighted >= 0 && results[highlighted] ? `${inputId}-option-${highlighted}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            autoFocus={autoFocus}
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            className="w-full bg-gray-800 border border-gray-700 text-white text-sm rounded-lg pl-9 pr-8 py-2.5 focus:border-purple-500 focus:outline-none"
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); setDebouncedQuery(''); inputRef.current?.focus() }}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-white">
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {error && (
        <ErrorNotice className="bg-red-950/30 border border-red-900/40 rounded-xl p-3 text-red-300 text-xs">{error}</ErrorNotice>
      )}

      {loading && scopeKey && (
        <p className="text-xs text-gray-500" role="status">Searching for “{debouncedQuery}”…</p>
      )}

      {!loading && scopeKey && !error && results.length === 0 && (
        <div className="bg-gray-800 rounded-xl p-6 text-center text-gray-500">
          <Search size={28} className="mx-auto mb-2 opacity-40" aria-hidden="true" />
          <p className="text-sm">No results for “{debouncedQuery}”</p>
        </div>
      )}

      {results.length > 0 && (
        <div id={listboxId} role="listbox" aria-label="Search results" className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
          {groups.map((group) => {
            const Icon = TYPE_ICONS[group.entityType] || Search
            return (
              <div key={group.entityType} className="space-y-2">
                <div className="flex items-center gap-2">
                  <Icon size={14} className={TYPE_COLORS[group.entityType]} aria-hidden="true" />
                  <span className="text-xs font-semibold text-gray-400 uppercase">{group.label} ({group.items.length})</span>
                </div>
                <div className="bg-gray-800 rounded-xl divide-y divide-gray-700">
                  {group.items.map((item) => {
                    const flatIndex = flatIndexByKey.get(item.key) ?? -1
                    const selected = flatIndex === highlighted
                    return (
                      <button
                        key={item.key}
                        id={`${inputId}-option-${flatIndex}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseEnter={() => setHighlighted(flatIndex)}
                        onClick={() => onOpenResult?.(item)}
                        className={`w-full text-left px-4 py-3 transition-colors ${selected ? 'bg-purple-900/40' : 'hover:bg-gray-750'}`}
                      >
                        <span className="block text-sm text-white font-medium">{item.title}</span>
                        <span className="block text-[11px] text-gray-500">
                          {item.subtitle}{item.companyId && item.entityType !== 'company' ? ` · ${item.companyId}` : ''}{item.productId ? ` · ${item.productId}` : ''}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
          {results.length >= SEARCH_LIMIT && (
            <p className="text-[11px] text-gray-500">Results may be truncated to the first {SEARCH_LIMIT} per type — refine the search to narrow them.</p>
          )}
          {results.length > 1 && highlighted < 0 && (
            <p className="text-[11px] text-gray-400">More than one match — use ↑ ↓ or click to choose, then press Enter.</p>
          )}
        </div>
      )}
      {scopeKey && dropped > 0 && (
        <p className="text-[11px] text-gray-500">{dropped} result(s) could not be opened because their type or ID was unavailable.</p>
      )}
    </div>
  )
}

/** @param {{onNavigate?: (section: string) => void, onOpenCompany?: (company: AdminCompanyReadView) => void, companies?: AdminCompanyReadView[], onOpenResult?: (result: ReturnType<typeof adaptSearchResults>['results'][number]) => void}} props */
export default function GlobalSearch({ onNavigate, onOpenCompany, companies = [], onOpenResult }) {
  const handleOpen = useCallback((/** @type {ReturnType<typeof adaptSearchResults>['results'][number]} */ result) => {
    if (onOpenResult) { onOpenResult(result); return }
    // Legacy fallback, still ID-exact: a company opens only by its full ID.
    if (result.entityType === 'company' && result.companyId && onOpenCompany) {
      const match = companies.find(c => String(c.lodge_id || c.id || '') === result.companyId)
      if (match) { onOpenCompany(match); return }
    }
    onNavigate?.(result.destinationSection || 'companies')
  }, [onOpenResult, onOpenCompany, onNavigate, companies])

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Search className="text-purple-400" size={20} aria-hidden="true" />
        <h2 className="text-white font-semibold text-lg">Global Search</h2>
      </div>
      <SearchPanel onOpenResult={handleOpen} inputId="cc-global-search-section" />
    </div>
  )
}
