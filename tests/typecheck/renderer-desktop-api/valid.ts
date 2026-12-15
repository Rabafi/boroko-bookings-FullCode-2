import type { DesktopApi, AuthLoginResult, InventoryItemsReadStatus, ProductInfo, SyncClearFailedResult, SyncRetryResult } from '../../../src/renderer/src/types/desktop-api';

declare const api: DesktopApi;

const login: Promise<AuthLoginResult> = api.auth.login('operator@example.test', 'secret', null);
const loginDefaultLodge: Promise<AuthLoginResult> = api.auth.login('operator@example.test', 'secret');
const payment: Promise<unknown> = api.bookings.updatePayment('booking-1', 10, 'cash', 'payment-op-1');
const refund: Promise<unknown> = api.bookings.refund('booking-1', { approver_pin: '1234' });
const stockRead: Promise<InventoryItemsReadStatus> = api.inventory.getItemsWithReadStatus();
const adjustment = api.inventory.adjustStock('item-1', -1, 'count correction', '1234', 'adjust-op-1');
const retry: Promise<SyncRetryResult> = api.sync.retryFailed(['queue-1']);
const clear: Promise<SyncClearFailedResult> = api.sync.clearFailed();
const notificationRows: Promise<unknown> = api.admin.getNotifications({ unread_only: true });
const unreadCount: Promise<unknown> = api.admin.getUnreadCount();
const notificationRead: Promise<{ count: unknown }> = api.admin.markNotificationsRead(null);
const notificationCleanup: Promise<{ ok: true; count: unknown } | { ok: false; count: 0; error: unknown }> = api.admin.cleanupNotifications(90);
const version: Promise<string> = api.app.getVersion();
const product: Promise<ProductInfo> = api.app.getProduct();
const settingsSave = api.settings.save({});
const settingsSaveResult: Promise<Awaited<ReturnType<typeof api.settings.save>>> = settingsSave;
void settingsSaveResult;
const updateVersion: Promise<string> = api.updates.getVersion();
const updateCheck = api.updates.check();
const updateDownload = api.updates.download();
const updateStateCleanup: () => unknown = api.updates.onAvailable((state) => state.phase);
const updateProgressCleanup: () => unknown = api.updates.onProgress((progress) => progress.bytesPerSecond);
const updateErrorCleanup: () => unknown = api.updates.onError((updateError) => updateError.message);
const updateNotice = api.admin.pushUpdateNotification('1.2.3'.trim(), 'Maintenance release', false);
const droppedFilePath: string = api.import.getDroppedFilePath(new File([], 'report.csv'));
const unsubscribe: () => unknown = api.sync.onStatusChanged((value) => value);
const accountingCall = api.restaurantAccountingV2.invoke('getAccounts');
const accounts: Promise<unknown> = accountingCall;
const tablesDefault: Promise<unknown> = api.pos.getTablesWithStatus();
const tablesNullOutlet: Promise<unknown> = api.pos.getTablesWithStatus(null);
const tablesForOutlet: Promise<unknown> = api.pos.getTablesWithStatus('outlet-1');
const reservationsDefault: Promise<unknown> = api.pos.getRestaurantReservations();
const reservationsNullFilters: Promise<unknown> = api.pos.getRestaurantReservations(null, null, null);
const reservationsForRange: Promise<unknown> = api.pos.getRestaurantReservations(
  '2026-11-01',
  '2026-11-30',
  'outlet-1',
);
const waitlistDefault: Promise<unknown> = api.pos.getRestaurantWaitlist();
const waitlistWithReservations: Promise<unknown> = api.pos.getRestaurantWaitlist(undefined, true);
const waitlistForOutlet: Promise<unknown> = api.pos.getRestaurantWaitlist('outlet-1', false);
const seatSingleTable: Promise<unknown> = api.pos.seatRestaurantReservation(
  'reservation-1',
  'table-1',
);
const seatMultipleTables: Promise<unknown> = api.pos.seatRestaurantReservation(
  'reservation-1',
  ['table-1', 'table-2'],
);
const channelSyncQueue: Promise<unknown> = api.channelManager.processSyncQueue();
const channelSyncQueueForKey: Promise<unknown> = api.channelManager.processSyncQueue('booking-dotcom');

void login;
void loginDefaultLodge;
void payment;
void refund;
void stockRead;
void adjustment;
void retry;
void clear;
void notificationRows;
void unreadCount;
void notificationRead;
void notificationCleanup;
void version;
void product;
void updateVersion;
void updateCheck;
void updateDownload;
void updateStateCleanup;
void updateProgressCleanup;
void updateErrorCleanup;
void updateNotice;
void droppedFilePath;
void unsubscribe;
void accounts;
void tablesDefault;
void tablesNullOutlet;
void tablesForOutlet;
void reservationsDefault;
void reservationsNullFilters;
void reservationsForRange;
void waitlistDefault;
void waitlistWithReservations;
void waitlistForOutlet;
void seatSingleTable;
void seatMultipleTables;
void channelSyncQueue;
void channelSyncQueueForKey;
