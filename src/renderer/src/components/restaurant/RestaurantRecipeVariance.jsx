// @ts-check
import { useState, useEffect, useMemo } from 'react'
import { AlertTriangle, CheckCircle2, TrendingUp, Search } from 'lucide-react'
import { useAccess, useAuth, useSettings } from '../../app-context'
import { isBarOnlyMode } from '../../../../shared/propertyTypes'
import { createBarLocalStockProApi } from './barLocalStockProApi.js'
import { unpackTransport } from '../../transportUnpack'
import { ErrorNotice } from '../shared/ErrorNotice'

const SEVERITY_COLORS = {
  ok: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  watch: 'bg-amber-100 text-amber-700 border-amber-200',
  high: 'bg-orange-100 text-orange-700 border-orange-200',
  critical: 'bg-red-100 text-red-700 border-red-200'
}

export default function RestaurantRecipeVariance() {
  const access = useAccess()
  const { settings } = useSettings()
  const { user } = useAuth()
  const barOnly = isBarOnlyMode(settings)
  const localAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true
  const localScope = useMemo(() => ({
    businessId: String(settings?.id || settings?.lodge_id || user?.lodge_id || ''),
    outletId: String(settings?.outlet_id || ''),
    staffId: String(user?.id || user?.user_id || '')
  }), [settings?.id, settings?.lodge_id, settings?.outlet_id, user?.lodge_id, user?.id, user?.user_id])
  const localApi = useMemo(() => {
    if (!localAuthority) return null
    try { return createBarLocalStockProApi(window.api?.barLocal, localScope) }
    catch (error) { return { error } }
  }, [localAuthority, localScope])
  const [report, setReport] = useState([])
  const [unsnapshottedSaleLines, setUnsnapshottedSaleLines] = useState(null)
  const [preparationLosses, setPreparationLosses] = useState([])
  const [unvaluedPreparationLossLines, setUnvaluedPreparationLossLines] = useState(null)
  const [preparationLossIngredients, setPreparationLossIngredients] = useState([])
  const [loading, setLoading] = useState(true)
  const [sourceComplete, setSourceComplete] = useState(false)
  const [startDate, setStartDate] = useState(new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10))
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10))
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')

  useEffect(() => { loadReport() }, [localAuthority, localApi])

  async function loadReport() {
    if (startDate > endDate) {
      setError('The start date must be on or before the end date.')
      return
    }
    try {
      setLoading(true)
      setError('')
      if (localAuthority) {
        if (!localApi || localApi.error) throw localApi?.error || new Error('The signed-in local Stock Pro scope is unavailable. No hosted variance request was made.')
        const loaded = await localApi.loadVariance(startDate, endDate)
        setReport(Array.isArray(loaded.report) ? loaded.report : [])
        setPreparationLosses(Array.isArray(loaded.preparationLosses) ? loaded.preparationLosses : [])
        setPreparationLossIngredients(Array.isArray(loaded.preparationLossIngredients) ? loaded.preparationLossIngredients : [])
        const evidenceComplete = loaded.unsnapshottedSaleLines === 0 && loaded.unvaluedPreparationLossLines === 0
        setSourceComplete(evidenceComplete)
        if (!evidenceComplete) {
          setError(`Variance totals are unavailable: ${loaded.unsnapshottedSaleLines} sale line(s) in this period have no frozen recipe snapshot and ${loaded.unvaluedPreparationLossLines} preparation-loss line(s) have no confirmed cost. The listed rows are investigation evidence only, not complete financial truth.`)
        }
        return
      }
      const pos = window.api?.pos
      if (typeof pos?.getRecipePreparationLosses !== 'function' || typeof pos?.getRecipePreparationLossIngredientSummary !== 'function') {
        throw new Error('This report needs the latest desktop update. Close every Tsa Bonno window and reopen the app, then try again.')
      }
      const [data, losses, ingredients] = await Promise.all([
        pos.getRecipeVarianceReport(startDate, endDate).then(unpackTransport),
        pos.getRecipePreparationLosses(startDate, endDate).then(unpackTransport),
        pos.getRecipePreparationLossIngredientSummary(startDate, endDate).then(unpackTransport)
      ])
      const reportReady = Array.isArray(data) && data._source === 'server' && data._complete === true
      const lossesReady = Array.isArray(losses) && losses._source === 'server' && losses._complete === true
      const ingredientsReady = Array.isArray(ingredients) && ingredients._source === 'server' && ingredients._complete === true
      setSourceComplete(reportReady && lossesReady && ingredientsReady)
      setReport(Array.isArray(data) ? data : [])
      setPreparationLosses(Array.isArray(losses) ? losses : [])
      setPreparationLossIngredients(Array.isArray(ingredients) ? ingredients : [])
      if (!(reportReady && lossesReady && ingredientsReady)) setError('Variance evidence is unavailable until the server confirms complete report sources. No cached or estimated cost is shown as financial truth.')
    } catch (err) {
      console.error('Failed to load variance report:', err)
      setError(err.message || 'Could not load recipe variance.')
    } finally {
      setLoading(false)
    }
  }

  const filtered = report.filter(r =>
    r.inventory_item_name?.toLowerCase().includes(search.toLowerCase())
  )

  const totalVarianceValue = report.reduce((sum, r) => sum + Math.abs(Number(r.variance_value) || 0), 0)
  const localCostEvidenceIncomplete = localAuthority && (Number(unsnapshottedSaleLines || 0) > 0 || report.some(row => row.cost_complete !== true))
  const highVarianceCount = report.filter(r => r.severity === 'high' || r.severity === 'critical').length
  const watchCount = report.filter(r => r.severity === 'watch').length
  const unlinkedCount = report.filter(r => !r.linked_recipes || r.linked_recipes.length === 0).length
  const totalPreparationLoss = preparationLosses.reduce((sum, row) => sum + (Number(row.preparation_loss_cost) || 0), 0)
  const localPreparationCostIncomplete = localAuthority && (Number(unvaluedPreparationLossLines || 0) > 0 || preparationLosses.some(row => row.cost_complete !== true))

  return (
    <div className="restaurant-native-page">
      <div className="restaurant-native-hero">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{barOnly ? 'Drink & Prep Variance' : 'Recipe Variance Report'}</h1>
          <p className="text-sm text-gray-500 mt-1">{localAuthority ? 'Compare frozen recipe use with the depletion movements recorded for completed sales, then review posted prep yields and cancellation losses.' : barOnly ? 'Compare expected cocktail and prepared-portion use with actual bar stock movement and posted prep yields.' : 'Compare theoretical recipe use and planned prep yields with actual stock and production.'}</p>
        </div>
        <div className="flex gap-2 items-end">
          <div>
            <label className="text-xs text-gray-500">From</label>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bb-input ml-1" />
          </div>
          <div>
            <label className="text-xs text-gray-500">To</label>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="bb-input ml-1" />
          </div>
          <button onClick={loadReport} className="bb-btn-primary text-sm">Load</button>
        </div>
      </div>

      {error && <ErrorNotice className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</ErrorNotice>}

      {loading ? (
        <div className="restaurant-native-loading">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#174c3a] border-t-transparent" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Summary cards */}
          <div className="restaurant-native-kpis">
            <div className="bb-card p-4 text-center">
              <div className="text-2xl font-bold text-gray-800">{sourceComplete && !localCostEvidenceIncomplete ? `P ${totalVarianceValue.toFixed(2)}` : 'Unavailable'}</div>
              <div className="text-xs text-gray-500">Total Variance Value</div>
            </div>
            <div className="bb-card p-4 text-center">
              <div className="text-2xl font-bold text-red-600">{highVarianceCount}</div>
              <div className="text-xs text-gray-500">High / Critical Items</div>
            </div>
            <div className="bb-card p-4 text-center">
              <div className="text-2xl font-bold text-amber-600">{watchCount}</div>
              <div className="text-xs text-gray-500">Watch Items</div>
            </div>
            <div className="bb-card p-4 text-center">
              <div className="text-2xl font-bold text-gray-500">{unlinkedCount}</div>
              <div className="text-xs text-gray-500">Unlinked Items</div>
            </div>
          </div>

          <section className="bb-card overflow-hidden">
            <div className="border-b border-amber-100 bg-amber-50 px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 font-semibold text-amber-900"><AlertTriangle size={18} /> Preparation loss</h2>
                  <p className="mt-1 text-xs text-amber-800">Cancelled food and cocktails whose ingredients were already prepared. The sale revenue is voided, but the ingredients remain consumed. This is operational waste, not financial revenue.</p>
                </div>
                <div className="text-right">
              <div className="text-lg font-bold text-amber-900">{sourceComplete && !localPreparationCostIncomplete ? `P ${totalPreparationLoss.toFixed(2)}` : 'Unavailable'}</div>
                  <div className="text-xs text-amber-800">{sourceComplete ? `${preparationLosses.length} cancellation${preparationLosses.length === 1 ? '' : 's'}` : 'Unavailable'}</div>
                </div>
              </div>
            </div>
            {localAuthority && Number(unvaluedPreparationLossLines || 0) > 0 && <p className="border-t border-amber-100 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900">{unvaluedPreparationLossLines} returned or voided sale line{unvaluedPreparationLossLines === 1 ? '' : 's'} have incomplete frozen recipe evidence. Their costs are not included in the total.</p>}
            {preparationLosses.length === 0 ? (
              <p className="px-4 py-6 text-sm text-gray-500">{localAuthority && Number(unvaluedPreparationLossLines || 0) > 0 ? 'Preparation-loss rows exist, but their recipe snapshot evidence is unavailable for valuation.' : 'No recipe-based preparation losses were recorded for this period.'}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left">
                    <tr>
                      <th className="px-4 py-3 font-medium text-gray-600">Date / receipt</th>
                      <th className="px-4 py-3 font-medium text-gray-600">Prepared items</th>
                      <th className="px-4 py-3 font-medium text-gray-600">Reason</th>
                      <th className="px-4 py-3 font-medium text-gray-600">Operator / approved by</th>
                      <th className="px-4 py-3 text-right font-medium text-gray-600">Frozen recipe cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preparationLosses.map((loss, index) => (
                      <tr key={`${loss.receipt_number || loss.order_number || 'loss'}-${index}`} className="hover:bg-gray-50">
                        <td className="px-4 py-3"><div>{loss.business_date}</div><div className="text-xs text-gray-500">{loss.receipt_number || loss.order_number || 'Receipt unavailable'}</div></td>
                        <td className="px-4 py-3 font-medium text-gray-800">{loss.item_names}</td>
                        <td className="px-4 py-3 text-gray-600">{loss.reason}</td>
                        <td className="px-4 py-3 text-gray-600"><div>{loss.operator_name}</div><div className="text-xs text-gray-500">Approved by {loss.approved_by_name}</div></td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-800">{sourceComplete && (!localAuthority || loss.cost_complete === true) && Number.isFinite(Number(loss.preparation_loss_cost)) ? `P ${Number(loss.preparation_loss_cost).toFixed(2)}` : 'Unavailable'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="border-t border-gray-100 px-4 py-3 text-xs text-gray-500">Cost and ingredient quantities come from the recipe snapshot frozen on each sale line at the time of sale — never from today’s recipe. Investigate preparation losses; do not make a stock adjustment from this report.</p>
          </section>

          <section className="bb-card overflow-hidden">
            <div className="border-b border-gray-100 px-4 py-4">
              <h2 className="font-semibold text-gray-900">Preparation loss by ingredient</h2>
              <p className="mt-1 text-xs text-gray-500">Physical quantity lost and its share of recipe consumption in this period. For example, 2 L lost out of 18 L used in recipes is 11.11%. This is not a percentage of stock bought: purchases, opening stock and closing counts are tracked separately.</p>
            </div>
            {preparationLossIngredients.length === 0 ? (
              <p className="px-4 py-6 text-sm text-gray-500">No ingredient quantity was lost through prepared-item cancellations for this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left"><tr>
                    <th className="px-4 py-3 font-medium text-gray-600">Ingredient</th>
                    <th className="px-4 py-3 text-right font-medium text-gray-600">Lost in preparation</th>
                    <th className="px-4 py-3 text-right font-medium text-gray-600">Total recipe use</th>
                    <th className="px-4 py-3 text-right font-medium text-gray-600">Loss share</th>
                  </tr></thead>
                  <tbody className="divide-y">
                    {preparationLossIngredients.map((ingredient, index) => (
                      <tr key={`${ingredient.inventory_item_name}-${ingredient.unit}-${index}`} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium text-gray-800">{ingredient.inventory_item_name}</td>
                        <td className="px-4 py-3 text-right text-amber-800">{sourceComplete && Number.isFinite(Number(ingredient.preparation_loss_quantity)) ? `${Number(ingredient.preparation_loss_quantity).toFixed(2)} ${ingredient.unit}` : 'Unavailable'}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{sourceComplete && Number.isFinite(Number(ingredient.total_recipe_quantity)) ? `${Number(ingredient.total_recipe_quantity).toFixed(2)} ${ingredient.unit}` : 'Unavailable'}</td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-800">{sourceComplete && Number.isFinite(Number(ingredient.loss_percentage)) ? `${Number(ingredient.loss_percentage).toFixed(2)}%` : 'Unavailable'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Search */}
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Search ingredients or prep batches..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="bb-input w-full pl-10"
            />
          </div>

          {/* Variance table */}
          <div className="bb-card overflow-hidden">
            {localAuthority && <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 bg-gray-50 px-4 py-2.5 text-xs text-gray-600">
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">Sale-time recipe snapshot basis</span>
              <span>Expected use and cost come from each completed sale’s frozen recipe. Recorded depletion comes from its linked stock movement; this is not a physical stocktake.</span>
              {Number(unsnapshottedSaleLines || 0) > 0 && <span className="font-semibold text-amber-800">{unsnapshottedSaleLines} completed sale line{unsnapshottedSaleLines === 1 ? '' : 's'} had no recipe snapshot and are excluded from expected use and cost.</span>}
            </div>}
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left">
                <tr>
                  <th className="px-4 py-3 font-medium text-gray-600">Ingredient / prep batch</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Current Stock</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Theoretical / planned</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">{localAuthority ? 'Recorded depletion' : 'Actual'}</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Variance</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Value</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-center">Severity</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Linked Recipes</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="px-4 py-12 text-center text-gray-500">
                      {report.length === 0 ? 'No variance data for this period' : 'No matching ingredients'}
                    </td>
                  </tr>
                ) : filtered.map((row, i) => (
                  <tr key={i} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      <div className="font-medium">{row.inventory_item_name}</div>
                      <div className="text-xs text-gray-400">{row.unit}</div>
                    </td>
                    <td className="px-4 py-3 text-right">{Number(row.current_stock || 0).toFixed(2)}</td>
                    <td className="px-4 py-3 text-right">{row.theoretical_quantity == null ? '—' : Number(row.theoretical_quantity).toFixed(2)}</td>
                    <td className="px-4 py-3 text-right">{row.actual_quantity != null ? Number(row.actual_quantity).toFixed(2) : '-'}</td>
                    <td className={`px-4 py-3 text-right font-medium ${
                      row.variance_quantity > 0 ? 'text-red-600' : row.variance_quantity < 0 ? 'text-blue-600' : 'text-gray-600'
                    }`}>
                      {row.variance_quantity != null ? Number(row.variance_quantity).toFixed(2) : '-'}
                    </td>
                    <td className="px-4 py-3 text-right font-medium">
                      {localAuthority && row.cost_complete !== true
                        ? <span className="text-amber-800" title="Frozen recipe or recorded movement cost evidence is incomplete.">Unavailable</span>
                        : row.variance_value != null ? `P ${Math.abs(Number(row.variance_value)).toFixed(2)}` : '-'}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`text-xs font-medium px-2 py-1 rounded-full border ${SEVERITY_COLORS[row.severity] || 'bg-gray-100'}`}>
                        {row.severity || 'ok'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 max-w-[200px]">
                      <div className="truncate">{row.linked_recipes?.map(r => r.recipe_name || r.menu_item).filter(Boolean).join(', ') || 'None'}</div>
                      {row.recipe_basis === 'sale_time_snapshot' && <div className="mt-0.5 text-[10px] text-emerald-700">sale-time snapshot{Number(row.unsnapshotted_lines) > 0 ? ` · ${row.unsnapshotted_lines} unsnapshotted line${Number(row.unsnapshotted_lines) === 1 ? '' : 's'}` : ''}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="restaurant-native-financial-warning">Variance is an investigation signal, not an automatic stock adjustment. Confirm counts, waste and recipe setup before changing stock.</p>
        </div>
      )}
    </div>
  )
}
