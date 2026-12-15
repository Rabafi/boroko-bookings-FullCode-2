/**
 * Channel boundary shared by Legacy Electron main and preload.
 * Request tuples mirror the current ipcRenderer.invoke calls and matching
 * ipcMain.handle registrations. `unknown` means structured-cloned input or
 * output is not runtime-validated by this contract.
 */
export interface LegacyPosIpcContract {
  'pos:auth-login': { args: [credentials: { email: string; password: string }]; result: unknown };
  'pos:auth-restore': { args: [credentials: unknown]; result: unknown };
  'pos:auth-has-trusted-session': { args: [email: string]; result: unknown };
  'pos:auth-logout': { args: []; result: unknown };
  'pos:config': { args: []; result: unknown };
  'pos:save-config': { args: [data: unknown]; result: unknown };
  'pos:go-online': { args: []; result: boolean };
  'pos:go-offline': { args: []; result: boolean };
  'pos:get-is-online': { args: []; result: boolean };
  'pos:get-menu-items': { args: []; result: unknown };
  'pos:get-menu-item-by-id': { args: [id: string]; result: unknown };
  'pos:create-menu-item': { args: [data: unknown]; result: unknown };
  'pos:update-menu-item': { args: [id: string, data: unknown]; result: unknown };
  'pos:delete-menu-item': { args: [id: string]; result: unknown };
  'pos:set-bar-pack-template': { args: [data: unknown]; result: unknown };
  'pos:create-order': { args: [data: unknown]; result: unknown };
  'pos:get-orders': { args: [filters?: unknown]; result: unknown };
  'pos:void-order': { args: [payload: unknown]; result: unknown };
  'pos:partial-return': { args: [payload: unknown]; result: unknown };
  'pos:get-cashup-summary': { args: [filters?: unknown]; result: unknown };
  'pos:create-cashup': { args: [payload: unknown]; result: unknown };
  'pos:get-cashups': { args: [filters?: unknown]; result: unknown };
  'pos:get-outlets': { args: []; result: unknown };
  'pos:get-staff': { args: []; result: unknown };
  'pos:get-approver-candidates': { args: []; result: unknown };
  'pos:get-inventory': { args: []; result: unknown };
  'pos:get-rooms': { args: []; result: unknown };
  'pos:get-bookings': { args: []; result: unknown };
  'pos:get-events': { args: []; result: unknown };
  'pos:get-tables': { args: []; result: unknown };
  'pos:save-table': { args: [table: unknown]; result: unknown };
  'pos:get-tabs': { args: []; result: unknown };
  'pos:save-tab': { args: [tab: unknown]; result: unknown };
  'pos:update-tab-status': { args: [data: unknown]; result: unknown };
  'pos:transfer-tab-waiter': { args: [data?: unknown]; result: unknown };
  'pos:get-tickets': { args: [filters?: unknown]; result: unknown };
  'pos:update-ticket-status': { args: [data: unknown]; result: unknown };
  'pos:get-hardware-settings': { args: []; result: unknown };
  'pos:save-hardware-settings': { args: [settings: unknown]; result: unknown };
  'pos:print-receipt': { args: [data: unknown]; result: unknown };
  'pos:open-cash-drawer': { args: [settings: unknown]; result: unknown };
  'pos:test-hardware': { args: [data: unknown]; result: unknown };
  'pos:send-payment-terminal-total': { args: [data?: unknown]; result: unknown };
  'pos:get-receipt-printers': { args: []; result: string[] };
  'pos:get-displays': { args: []; result: unknown[] };
  'pos:open-customer-display': { args: []; result: boolean };
  'pos:close-customer-display': { args: []; result: boolean };
  'pos:update-customer-display': { args: [snapshot: unknown]; result: unknown };
  'pos:get-customer-display': { args: []; result: unknown };
  'pos:open-kitchen-display': { args: []; result: boolean };
  'pos:close-kitchen-display': { args: []; result: boolean };
  'pos:open-external-display': { args: [display: unknown]; result: boolean };
  'pos:get-shifts': { args: []; result: unknown };
  'pos:open-shift': { args: [data: unknown]; result: unknown };
  'pos:close-shift': { args: [data: unknown]; result: unknown };
  'pos:get-modifier-groups': { args: []; result: unknown };
  'pos:save-modifier-groups': { args: [groups: unknown]; result: unknown };
  'pos:get-promotions': { args: []; result: unknown };
  'pos:save-promotions': { args: [promos: unknown]; result: unknown };
  'pos:get-floor-layout': { args: []; result: unknown };
  'pos:save-floor-layout': { args: [layout: unknown]; result: unknown };
  'pos:export-history': { args: [filters?: unknown]; result: unknown };
  'pos:get-sync-status': { args: []; result: unknown };
  'pos:get-sync-queue-detail': { args: []; result: unknown };
  'pos:sync-retry': { args: []; result: unknown };
  'pos:get-settings': { args: []; result: unknown };
  'pos:get-user-pos-access': { args: []; result: unknown };
  'pos:get-app-version': { args: []; result: string };
  'pos:get-low-resource-config': { args: []; result: unknown };
  'pos:get-mesh-status': { args: []; result: unknown };
  'pos:mesh-sync-now': { args: []; result: unknown };
  'pos:mesh-refresh-discovery': { args: []; result: unknown };
  'pos:mesh-connect-manual': { args: [address: string]; result: unknown };
  'pos:update-get-state': { args: []; result: unknown };
  'pos:update-get-install-safety': { args: []; result: unknown };
  'pos:update-check': { args: []; result: unknown };
  'pos:update-download': { args: []; result: unknown };
  'pos:update-install': { args: [options?: unknown]; result: unknown };
  'pos:get-inventory-diagnostics': { args: []; result: unknown };
  'pos:get-window-state': { args: []; result: unknown };
  'pos:toggle-fullscreen': { args: []; result: unknown };
  'pos:bootstrap-reference-data': { args: []; result: unknown };
}

export type LegacyPosIpcChannel = keyof LegacyPosIpcContract;
export type LegacyPosIpcArgs<Channel extends LegacyPosIpcChannel> = LegacyPosIpcContract[Channel]['args'];
export type LegacyPosIpcResult<Channel extends LegacyPosIpcChannel> = LegacyPosIpcContract[Channel]['result'];

export interface LegacyPosEventContract {
  'display:update': { payload: unknown };
  'pos:update-available': { payload: unknown };
  'pos:update-not-available': { payload: unknown };
  'pos:update-progress': { payload: unknown };
  'pos:update-ready': { payload: unknown };
  'pos:update-error': { payload: unknown };
}

export type LegacyPosEvent = keyof LegacyPosEventContract;
export type LegacyPosEventPayload<Event extends LegacyPosEvent> = LegacyPosEventContract[Event]['payload'];
