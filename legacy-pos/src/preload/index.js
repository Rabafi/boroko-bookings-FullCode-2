import { contextBridge, ipcRenderer } from 'electron';

/**
 * Keep the channel's declared argument tuple and result view attached to the
 * exact invoke promise returned by Electron.
 * @template {import('../shared/legacyIpcContract').LegacyPosIpcChannel} Channel
 * @param {Channel} channel
 * @param {...import('../shared/legacyIpcContract').LegacyPosIpcArgs<Channel>} args
 * @returns {Promise<import('../shared/legacyIpcContract').LegacyPosIpcResult<Channel>>}
 */
const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

/**
 * Tie renderer subscriptions to the same event channel contract as main sends.
 * @template {import('../shared/legacyIpcContract').LegacyPosEvent} Event
 * @param {Event} channel
 * @param {(payload: import('../shared/legacyIpcContract').LegacyPosEventPayload<Event>) => void} cb
 */
const onIpc = (channel, cb) => {
  /** @param {import('electron').IpcRendererEvent} _event @param {import('../shared/legacyIpcContract').LegacyPosEventPayload<Event>} value */
  const listener = (_event, value) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
};

/** @type {Omit<import('../shared/legacyApiContract').LegacyPosApi, 'barLocal'>} */
const posAPI = {
  // Auth
  login: (email, password) => invoke('pos:auth-login', { email, password }),
  restoreSession: (credentials) => invoke('pos:auth-restore', credentials),
  hasTrustedSession: (email) => invoke('pos:auth-has-trusted-session', email),
  logout: () => invoke('pos:auth-logout'),
  getConfig: () => invoke('pos:config'),
  saveConfig: (data) => invoke('pos:save-config', data),

  // Connection
  goOnline: () => invoke('pos:go-online'),
  goOffline: () => invoke('pos:go-offline'),
  getIsOnline: () => invoke('pos:get-is-online'),

  // Menu Items
  getMenuItems: () => invoke('pos:get-menu-items'),
  getMenuItemById: (id) => invoke('pos:get-menu-item-by-id', id),
  createMenuItem: (data) => invoke('pos:create-menu-item', data),
  updateMenuItem: (id, data) => invoke('pos:update-menu-item', id, data),
  deleteMenuItem: (id) => invoke('pos:delete-menu-item', id),
  setBarPackTemplate: (data) => invoke('pos:set-bar-pack-template', data),

  // Orders
  createOrder: (data) => invoke('pos:create-order', data),
  getOrders: (filters) => invoke('pos:get-orders', filters),
  voidOrder: (payload) => invoke('pos:void-order', payload),
  partialReturn: (payload) => invoke('pos:partial-return', payload),

  // Cash-Up
  createCashup: (payload) => invoke('pos:create-cashup', payload),
  getCashups: (filters) => invoke('pos:get-cashups', filters),
  getCashupSummary: (filters) => invoke('pos:get-cashup-summary', filters),

  // Outlets
  getOutlets: () => invoke('pos:get-outlets'),

  // Staff
  getStaff: () => invoke('pos:get-staff'),
  getApproverCandidates: () => invoke('pos:get-approver-candidates'),

  // Inventory
  getInventory: () => invoke('pos:get-inventory'),

  // Rooms & Bookings
  getRooms: () => invoke('pos:get-rooms'),
  getBookings: () => invoke('pos:get-bookings'),
  getEvents: () => invoke('pos:get-events'),

  // Tables & Tabs
  getTables: () => invoke('pos:get-tables'),
  saveTable: (table) => invoke('pos:save-table', table),
  getTabs: () => invoke('pos:get-tabs'),
  saveTab: (tab) => invoke('pos:save-tab', tab),
  updateTabStatus: (data) => invoke('pos:update-tab-status', data),
  transferTabWaiter: (data) => invoke('pos:transfer-tab-waiter', data),

  // Prep Tickets
  getTickets: (filters) => invoke('pos:get-tickets', filters),
  updateTicketStatus: (data) => invoke('pos:update-ticket-status', data),

  // Hardware
  getHardwareSettings: () => invoke('pos:get-hardware-settings'),
  saveHardwareSettings: (settings) => invoke('pos:save-hardware-settings', settings),
  printReceipt: (data) => invoke('pos:print-receipt', data),
  openCashDrawer: (settings) => invoke('pos:open-cash-drawer', settings),
  testHardware: (data) => invoke('pos:test-hardware', data),
  sendPaymentTerminalTotal: (data) => invoke('pos:send-payment-terminal-total', data),
  getReceiptPrinters: () => invoke('pos:get-receipt-printers'),
  getDisplays: () => invoke('pos:get-displays'),

  // Customer Display
  openCustomerDisplay: () => invoke('pos:open-customer-display'),
  closeCustomerDisplay: () => invoke('pos:close-customer-display'),
  updateCustomerDisplay: (snapshot) => invoke('pos:update-customer-display', snapshot),
  getCustomerDisplay: () => invoke('pos:get-customer-display'),

  // Kitchen Display
  openKitchenDisplay: () => invoke('pos:open-kitchen-display'),
  closeKitchenDisplay: () => invoke('pos:close-kitchen-display'),

  // Shifts
  getShifts: () => invoke('pos:get-shifts'),
  openShift: (data) => invoke('pos:open-shift', data),
  closeShift: (data) => invoke('pos:close-shift', data),

  // Modifier Groups
  getModifierGroups: () => invoke('pos:get-modifier-groups'),
  saveModifierGroups: (groups) => invoke('pos:save-modifier-groups', groups),

  // Promotions
  getPromotions: () => invoke('pos:get-promotions'),
  savePromotions: (promos) => invoke('pos:save-promotions', promos),

  // Floor Layout
  getFloorLayout: () => invoke('pos:get-floor-layout'),
  saveFloorLayout: (layout) => invoke('pos:save-floor-layout', layout),

  // Export
  exportHistory: (filters) => invoke('pos:export-history', filters),

  // Sync
  getSyncStatus: () => invoke('pos:get-sync-status'),
  getSyncQueueDetail: () => invoke('pos:get-sync-queue-detail'),
  syncRetry: () => invoke('pos:sync-retry'),

  // Settings
  getSettings: () => invoke('pos:get-settings'),
  getUserPosAccess: () => invoke('pos:get-user-pos-access'),
  getAppVersion: () => invoke('pos:get-app-version'),
  getLowResourceConfig: () => invoke('pos:get-low-resource-config'),

  // App Updates
  updates: {
    onAvailable: (cb) => onIpc('pos:update-available', cb),
    onNotAvailable: (cb) => onIpc('pos:update-not-available', cb),
    onProgress: (cb) => onIpc('pos:update-progress', cb),
    onReady: (cb) => onIpc('pos:update-ready', cb),
    onError: (cb) => onIpc('pos:update-error', cb),
    check: () => invoke('pos:update-check'),
    download: () => invoke('pos:update-download'),
    install: (options) => invoke('pos:update-install', options || {}),
    getState: () => invoke('pos:update-get-state'),
    getInstallSafety: () => invoke('pos:update-get-install-safety')
  },
  mesh: {
    getStatus: () => invoke('pos:get-mesh-status'),
    syncNow: () => invoke('pos:mesh-sync-now'),
    refreshDiscovery: () => invoke('pos:mesh-refresh-discovery'),
    connectManual: (address) => invoke('pos:mesh-connect-manual', address)
  },

  // Bootstrap & Window
  bootstrapReferenceData: () => invoke('pos:bootstrap-reference-data'),
  getWindowState: () => invoke('pos:get-window-state'),
  toggleFullscreen: () => invoke('pos:toggle-fullscreen'),
  getInventoryDiagnostics: () => invoke('pos:get-inventory-diagnostics')
};

/** Local Bar bridge: fixed pos:bar-local:* channels straight to the runtime. */
const barLocalAPI = {
  getStatus: () => ipcRenderer.invoke('pos:bar-local:get-status'),
  selectCloudWorkspace: () => ipcRenderer.invoke('pos:bar-local:select-cloud-workspace'),
  pairDevice: (request) => ipcRenderer.invoke('pos:bar-local:pair-device', request),
  reconnectServer: (request) => ipcRenderer.invoke('pos:bar-local:reconnect-server', request),
  resumeProvisioning: () => ipcRenderer.invoke('pos:bar-local:resume-provisioning'),
  login: (staffId, pin) => ipcRenderer.invoke('pos:bar-local:login', staffId, pin),
  logout: () => ipcRenderer.invoke('pos:bar-local:logout'),
  startPairing: (request) => ipcRenderer.invoke('pos:bar-local:start-pairing', request),
  adminStatus: () => ipcRenderer.invoke('pos:bar-local:admin-status'),
  adminExportDeviceJournal: (request) => ipcRenderer.invoke('pos:bar-local:admin-export-device-journal', request),
  adminExportRecoveryOperations: (request) => ipcRenderer.invoke('pos:bar-local:admin-export-recovery-operations', request),
  adminBackups: () => ipcRenderer.invoke('pos:bar-local:admin-backups'),
  adminRunBackup: (request) => ipcRenderer.invoke('pos:bar-local:admin-run-backup', request),
  adminVerifyBackup: (request) => ipcRenderer.invoke('pos:bar-local:admin-verify-backup', request),
  adminRestoreDrill: (request) => ipcRenderer.invoke('pos:bar-local:admin-restore-drill', request),
  adminCreateSupportSnapshot: () => ipcRenderer.invoke('pos:bar-local:admin-create-support-snapshot'),
  adminGetSupportSnapshot: () => ipcRenderer.invoke('pos:bar-local:admin-get-support-snapshot'),
  adminReplicationStatus: () => ipcRenderer.invoke('pos:bar-local:admin-replication-status'),
  adminSetDurability: (request) => ipcRenderer.invoke('pos:bar-local:admin-set-durability', request),
  adminSwitchover: (request) => ipcRenderer.invoke('pos:bar-local:admin-switchover', request),
  adminUpdateStatus: () => ipcRenderer.invoke('pos:bar-local:admin-update-status'),
  adminCloudSyncStatus: () => ipcRenderer.invoke('pos:bar-local:admin-cloud-sync-status'),
  adminCloudSyncConfig: (request) => ipcRenderer.invoke('pos:bar-local:admin-cloud-sync-config', request),
  adminCloudSyncRun: (request) => ipcRenderer.invoke('pos:bar-local:admin-cloud-sync-run', request),
  query: (name, filters) => ipcRenderer.invoke('pos:bar-local:query', name, filters),
  writeCustomerDisplay: (snapshot) => ipcRenderer.invoke('pos:bar-local:write-customer-display', snapshot),
  events: (after, limit) => ipcRenderer.invoke('pos:bar-local:events', after, limit),
  requestApproval: (command, payload, pin, options) => ipcRenderer.invoke('pos:bar-local:request-approval', command, payload, pin, options),
  command: (command, payload, options) => ipcRenderer.invoke('pos:bar-local:command', command, payload, options),
  retry: (operationId) => ipcRenderer.invoke('pos:bar-local:retry', operationId),
  getOpenIntents: () => ipcRenderer.invoke('pos:bar-local:get-open-intents'),
  getOperation: (operationId) => ipcRenderer.invoke('pos:bar-local:get-operation', operationId),
  resolveOperation: (operationId) => ipcRenderer.invoke('pos:bar-local:resolve-operation', operationId),
  refreshReadiness: () => ipcRenderer.invoke('pos:bar-local:refresh-readiness'),
  printReceipt: (saleId) => ipcRenderer.invoke('pos:bar-local:print-receipt', saleId)
};

contextBridge.exposeInMainWorld('api', { pos: { ...posAPI, barLocal: barLocalAPI }, barLocal: barLocalAPI });

/** @param {import('electron').IpcRendererEvent} _event @param {import('../shared/legacyIpcContract').LegacyPosEventPayload<'display:update'>} snapshot */
const dispatchCustomerDisplayUpdate = (_event, snapshot) => {
  window.dispatchEvent(new CustomEvent('customer-display-update', { detail: snapshot }));
};
ipcRenderer.on('display:update', dispatchCustomerDisplayUpdate);
