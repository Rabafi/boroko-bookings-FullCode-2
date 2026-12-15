import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { build } from 'esbuild'

const fixture = {
  state: {
    supabase: null,
    lodgeId: 'reports-native-add-test-lodge',
    isOnline: true,
  },
  bookings: [],
  queryRows: [],
  rooms: [{ id: 'reports-native-add-test-room' }],
}

globalThis.__reportsNativeAddRegressionFixture = fixture

const reportStubs = {
  name: 'reports-native-add-regression-stubs',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^\.\.\/state\.js$/ }, () => ({
      path: 'state.js',
      namespace: 'reports-native-add-regression',
    }))
    buildApi.onResolve({ filter: /^\.\// }, (args) => ({
      path: args.path,
      namespace: 'reports-native-add-regression',
    }))
    buildApi.onLoad({ filter: /.*/, namespace: 'reports-native-add-regression' }, (args) => {
      if (args.path === 'state.js') {
        return {
          contents: 'export const state = globalThis.__reportsNativeAddRegressionFixture.state;',
          loader: 'js',
        }
      }

      return {
        contents: `
          const fixture = globalThis.__reportsNativeAddRegressionFixture;
          export const LOCAL_TIME_ZONE = 'UTC';
          export const getLocalDateKey = (date) => date.toISOString().slice(0, 10);
          export const recordCriticalError = () => {};
          export const readCache = (name) => name === 'bookings' ? fixture.bookings : [];
          export const readSyncMeta = () => null;
          export const getAllRooms = async () => fixture.rooms;
          export const getAllBookings = async () => [];
          export const getExpenses = async () => [];
          export const getMaintenanceRowsForPeriod = async () => [];
          export const getInventorySpend = async () => [];
          export const getPosOrders = async () => [];
          export const getOutlets = async () => [];
          export const getPosRevenueSummary = async () => ({});
          export const getSupplySpend = async () => [];
          export const getRoomSupplyAllocations = async () => [];
          export const getConferenceBookings = async () => [];
          export const getPoolDayUse = async () => [];
        `,
        loader: 'js',
      }
    })
  },
}

const bundledReports = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [path.resolve('src/main/domains/reports.js')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  logLevel: 'silent',
  plugins: [reportStubs],
})
const reportsUrl = `data:text/javascript;base64,${Buffer.from(bundledReports.outputFiles[0].text).toString('base64')}`
const { getOccupancyReport } = await import(reportsUrl)

function supabaseWithBookings(rows) {
  const query = {
    data: rows,
    error: null,
    select() { return this },
    eq() { return this },
    not() { return this },
    lte() { return this },
    gt() { return this },
  }
  return { from: () => query }
}

const scenarios = [
  {
    name: 'numeric amounts',
    rows: [
      { total_amount: 125, charges_total: 7 },
      { total_amount: 20, charges_total: 0 },
    ],
    expected: 152,
  },
  {
    name: 'string amounts',
    rows: [{ total_amount: '100', charges_total: '20' }],
    expected: '010020',
  },
  {
    name: 'mixed number and string amounts',
    rows: [
      { total_amount: 100, charges_total: '25' },
      { total_amount: '6', charges_total: 2 },
    ],
    expected: '1002562',
  },
  {
    name: 'null and falsy amounts use the existing zero defaults',
    rows: [
      { total_amount: null, charges_total: 0 },
      { total_amount: '', charges_total: null },
      { total_amount: 12 },
    ],
    expected: 12,
  },
]

test('getOccupancyReport preserves the prior native-add result for number|string amounts', async () => {
  for (const scenario of scenarios) {
    const previousNativeAddResult = scenario.rows.reduce(
      (sum, booking) => sum + (booking.total_amount || 0) + (booking.charges_total || 0),
      0,
    )
    assert.equal(previousNativeAddResult, scenario.expected, `${scenario.name}: fixture matches prior behavior`)

    for (const source of ['live query', 'cache fallback']) {
      fixture.bookings = scenario.rows.map((booking) => ({
        room_id: 'reports-native-add-test-room',
        check_in: '2026-01-02',
        check_out: '2026-01-03',
        status: 'confirmed',
        ...booking,
      }))
      fixture.queryRows = source === 'live query' ? fixture.bookings : []
      fixture.state.supabase = supabaseWithBookings(fixture.queryRows)

      const reportRows = await getOccupancyReport('2026-01-01', '2026-01-08')
      assert.equal(reportRows[0].actual_revenue, previousNativeAddResult, `${scenario.name} via ${source}`)
      assert.equal(reportRows[0].actual_revenue, scenario.expected, `${scenario.name} output via ${source}`)
    }
  }
})
