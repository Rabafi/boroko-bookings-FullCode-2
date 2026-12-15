/**
 * Finite, source-backed desktop IPC result descriptions shared by main,
 * preload and renderer. These declarations describe contracts; they do not
 * validate values crossing Electron IPC or Supabase/cache boundaries.
 */
/**
 * A main-process read helper's array after it has added its transport metadata.
 * The array container is known, but its row values and source label remain
 * unvalidated. `_complete` is guaranteed boolean because the helper normalizes
 * it with `complete === true` before defining the property.
 */
export type ReadMetadataRows = unknown[] & {
  readonly _source: unknown;
  readonly _complete: boolean;
};

/**
 * Outer result constructed by the main POS read-failure helper. The error text
 * and empty rows are transported as-is; this type does not validate upstream
 * cache/RPC data or make an empty success result authoritative.
 */
export interface UnavailablePosRead {
  _available: false;
  _source: 'unavailable';
  _label: string;
  _error: unknown;
  rows: unknown[];
}


export type AuthLoginResult =
  | { ok: true; code: null; user: unknown; mode: unknown; warning: unknown }
  | { ok: false; code: unknown; error: unknown; memberships?: unknown };

export type AuthLogoutResult = { ok: true };

export interface ProductInfo {
  id: string;
  name: string;
  brandName: string;
  shortName: string;
  businessNoun: string;
  businessNounTitle: string;
  businessNounPlural: string;
  tagline: string;
  loginTagline: string;
  allowedPropertyTypes: readonly string[];
  hospitalityModes: readonly string[];
  allowedRoutePrefixes: readonly string[];
  defaultHome: string;
  theme: unknown;
  releaseRepo: string;
}

/** Array membership is guarded by the main handler; item records remain unknown. */
export interface InventoryItemsReadStatus {
  items: unknown[];
  source: unknown;
  complete: boolean;
}

export type AdminNotificationsReadResult =
  | { ok: true; count: unknown }
  | { ok: false; count: 0; error: unknown };

/** The external URL handler reports a protocol rejection or successful shell call. */
export type ShellOpenExternalResult =
  | { success: false; error: string }
  | { success: true };

/**
 * `bookings:refund` success envelopes constructed by the main booking domain.
 * Booking IDs and nested request/RPC leaves remain unvalidated and therefore
 * unknown; the numeric totals are produced by the existing Number/Math paths.
 */
export type BookingRefundSuccessResult =
  | {
      success: true;
      offline: true;
      pending_approval: true;
      booking_id: unknown;
      request_id: string;
      request: unknown;
      refund_amount: number;
      retained_amount: number;
      retained_percent: number;
      method: string;
      proof_reference: string;
      notes: string;
      approved_by?: never;
      approved_by_name?: never;
      credit_transfer?: never;
      credit_entry_id?: never;
      credit_balance?: never;
    }
  | {
      success: true;
      offline?: never;
      pending_approval?: never;
      booking_id: unknown;
      refund_amount: number;
      retained_amount: number;
      retained_percent: number;
      approved_by: unknown;
      approved_by_name: unknown;
      credit_transfer: boolean;
      credit_entry_id: unknown;
      credit_balance: unknown;
      request_id?: never;
      request?: never;
      method?: never;
      proof_reference?: never;
      notes?: never;
    };

export type BookingRefundIpcResult =
  | BookingRefundSuccessResult
  | { success: false; error: unknown };

/** Group totals are constructed locally; nested successful refunds retain the single-booking producer's exact union. */
export interface BookingRefundGroupSuccessResult {
  success: true;
  group_id: unknown;
  invoice_number: unknown;
  refund_amount: number;
  retained_amount: number;
  results: Array<{
    booking_id: unknown;
    refund_amount: number;
    retained_amount: number;
    result: BookingRefundSuccessResult;
  }>;
}

export type BookingRefundGroupIpcResult =
  | BookingRefundGroupSuccessResult
  | { success: false; error: unknown };

export interface SyncGroupedCounts {
  missing_parent: number;
  blocked_dependencies: number;
  financial_risk_items: number;
  failed_items: number;
  pending_items: number;
}

/** `enabled` and `reason` are normalized; persisted timestamps/path stay unknown. */
export type SyncOfflineModeSnapshot =
  | {
      enabled: false;
      reason: '';
      startedAt: null;
      endedAt: null;
      acknowledgedRisksAt: null;
      lastBackupAt: null;
      lastBackupPath: null;
    }
  | {
      enabled: boolean;
      reason: string;
      startedAt: unknown;
      endedAt: unknown;
      acknowledgedRisksAt: unknown;
      lastBackupAt: unknown;
      lastBackupPath: unknown;
      updatedAt: unknown;
      updatedBy: unknown;
    };

/** Summary counters are constructed; parsed event/operation values remain unknown. */
export interface SyncOperationJournalSummary {
  total: number;
  truncated: boolean;
  limit: number;
  fileSizeBytes: number | null;
  oldestAt: unknown;
  newestAt: unknown;
  byEvent: Record<string, unknown>;
  byOperation: Record<string, unknown>;
  file: string | null;
}

/** Constructed peer summary; discovery metadata remains unvalidated. */
export interface MeshPeerHealthSnapshot {
  nodeId: unknown;
  address: string;
  httpPort: number;
  lastSeenAt: string;
  clockOffsetMs: number;
  manual: boolean;
  discoverySource: unknown;
  sameSubnet: unknown;
}

/**
 * Constructed health envelope from meshState. Active lock entries and node IDs
 * are forwarded from runtime state without validating their contents.
 */
export interface MeshHealthSnapshot {
  enabled: boolean;
  running: boolean;
  nodeId: unknown;
  peerCount: number;
  peers: MeshPeerHealthSnapshot[];
  activeLockCount: number;
  activeLocks: unknown[];
  lastQueueMergeAt: string | null;
  lastQueueRepair: unknown;
  lastTeamSync: unknown;
  lastError: unknown;
  lastDiscoveryError: string | null;
  lastBeaconAt: string | null;
  lastPeerSeenAt: string | null;
  httpPort: number | null;
  localInterfaces: Array<{
    name: string;
    address: string;
    netmask: string;
    network: string;
    broadcast: string;
    cidr: string | null;
    private: boolean;
  }>;
  discoveryTargets: string[];
  rememberedPeerCount: number;
  warnings: string[];
}

/** Finite statuses constructed by subscriptionPlans; no cache/RPC rows enter this shape. */
export interface UsageLimitStatusSnapshot {
  used: number;
  limit: number | null;
  grace: number | null;
  effectiveLimit: number | null;
  ratio: number;
  percentUsed: number;
  state: 'unlimited' | 'blocked' | 'grace' | 'critical' | 'warning' | 'ok';
  blocked: boolean;
  isBlocked: boolean;
  isInGrace: boolean;
  isAtLimit: boolean;
  isAbovePlan: boolean;
  remainingGrace: number | null;
  badgeLabel: string;
}

export interface UsageSnapshotLimits {
  monthlyBookings?: number | null;
  monthlyBookingsGrace?: number | null;
  rooms?: number | null;
  users?: number | null;
}

export type UsageCreationMonthStatusSnapshot = Omit<UsageLimitStatusSnapshot, 'state' | 'blocked' | 'isBlocked' | 'isInGrace' | 'badgeLabel'> & {
  state: 'informational';
  blocked: false;
  isBlocked: false;
  isInGrace: false;
  badgeLabel: 'Informational only';
  enforced: false;
  benchmarkState: UsageLimitStatusSnapshot['state'];
};

export interface UsageBookingAllowanceSnapshot {
  plan: string;
  targetMonthUsed: number;
  createdMonthUsed: number;
  targetMonthStatus: UsageLimitStatusSnapshot;
  creationMonthStatus: UsageCreationMonthStatusSnapshot;
  combinedStatus: UsageLimitStatusSnapshot;
  isBlocked: boolean;
  isInGrace: boolean;
  blockReason: 'target_month' | null;
}

export interface UsageRecommendationMetricSnapshot {
  key: 'bookings' | 'rooms' | 'users';
  label: string;
  used: number;
  limit: number | null;
  status: UsageLimitStatusSnapshot;
  ratio: number;
}

export interface UsagePlanRecommendationSnapshot {
  label: string;
  tone: 'good' | 'urgent' | 'warning';
  recommendedPlan: string | null;
  reason: string;
  strong: boolean;
  details: string;
  currentUsage: { bookings: number; rooms: number; users: number };
  currentUsagePct?: { bookings: number; rooms: number; users: number };
  metrics?: UsageRecommendationMetricSnapshot[];
}

/** Summary assembled by usageSupport; query and cache inputs are not exposed. */
export interface UsageLimitSummary {
  plan: string;
  limits: UsageSnapshotLimits;
  usage: {
    monthlyBookings: number;
    targetMonthBookings: number;
    creationMonthBookings: number;
    rooms: number;
    users: number;
  };
  source: 'cache' | 'remote';
  statuses: {
    bookings: UsageLimitStatusSnapshot;
    bookingTargetMonth: UsageLimitStatusSnapshot;
    bookingCreationMonth: UsageBookingAllowanceSnapshot['creationMonthStatus'];
    rooms: UsageLimitStatusSnapshot;
    users: UsageLimitStatusSnapshot;
  };
  bookingAllowance: UsageBookingAllowanceSnapshot;
  recommendation: UsagePlanRecommendationSnapshot;
  monthlyResetCopy: string;
}

/** Summary with the extra fields returned by the usage read producer. */
export interface UsageLimitSnapshotData extends UsageLimitSummary {
  creationMonthSource?: 'cache' | 'remote';
  lastUsageSyncAt: unknown;
}

/** Complete successful usage IPC result; this declaration does not validate RPC/cache data. */
export interface UsageLimitSnapshot extends UsageLimitSnapshotData {
  stale: boolean;
  warning: string;
}

/** Main handler returns either the constructed snapshot or its error envelope. */
export type UsageSnapshotResult = UsageLimitSnapshot | { error: unknown };

/** Constructed outer snapshot; queue IDs and persisted metadata remain unvalidated. */
export interface FullSyncStatusSnapshot {
  pending: number;
  failed: number;
  currentQueueLength: number;
  currentDeadLetterWrites: number;
  isOnline: boolean;
  syncInProgress: boolean;
  replayAuthReady: boolean;
  failedBookingIds: unknown[];
  financialPendingBookingIds: unknown[];
  financialFailedBookingIds: unknown[];
  financialPendingCount: number;
  financialFailedCount: number;
  groupedCounts: SyncGroupedCounts;
  offlineMode: SyncOfflineModeSnapshot;
  operationJournal: SyncOperationJournalSummary;
  lastSuccessfulSyncAt: unknown;
  syncMeta: {
    lastSyncStartedAt: unknown;
    lastSyncFinishedAt: unknown;
    lastSyncOutcome: unknown;
    lastSyncError: unknown;
    replayAuthNotReadyAt: unknown;
  };
  faults: unknown[];
  cacheStale: {
    active: boolean;
    names: unknown[];
    attempts: number;
    lastError: unknown;
    lastFailedAt: unknown;
  };
  mesh: MeshHealthSnapshot;
}

/** The main handler's error fallback intentionally omits snapshot-only fields.
 * `_available: false` marks a failed read so the UI never renders it as a
 * verified-empty queue. The field is optional to keep older callers valid. */
export type SyncStatusSnapshot = FullSyncStatusSnapshot | { pending: number; failed: number; isOnline: false; mesh?: MeshHealthSnapshot; _available?: false };

/** Main handler returns the constructed state/journal or its explicit access/error fallback. */
export type SyncOfflineModeResult =
  | (SyncOfflineModeSnapshot & { operationJournal: SyncOperationJournalSummary })
  | { enabled: false; error: unknown };

/** State write adds updatedAt while preserving the normalized offline-mode projection. */
export type SyncOfflineModeWriteSnapshot = SyncOfflineModeSnapshot & { updatedAt: unknown };

export type SyncOfflineModeWriteResult =
  | { success: true; offlineMode: SyncOfflineModeWriteSnapshot }
  | { success: false; error: unknown };

/** Constructed aggregate from locally persisted queues; individual entries remain raw. */
export interface SyncDetailsSnapshot {
  isOnline: boolean;
  syncInProgress: boolean;
  replayAuthReady: boolean;
  pendingCount: number;
  failedCount: number;
  lastSuccessfulSyncAt: unknown;
  syncMeta: {
    lastSyncStartedAt: unknown;
    lastSyncFinishedAt: unknown;
    lastSyncOutcome: unknown;
    lastSyncError: unknown;
  };
  financialPendingBookingIds: unknown[];
  financialFailedBookingIds: unknown[];
  unresolvedLocal: {
    total: number;
    length: number;
    bookings: { count: number; ids: unknown[] };
    customers: { count: number; ids: unknown[] };
    rooms: { count: number; ids: unknown[] };
    users: { count: number; ids: unknown[] };
    quotations: { count: number; ids: unknown[] };
    posOrders: { count: number; ids: unknown[] };
    conferenceBookings: { count: number; ids: unknown[] };
    poolDayUse: { count: number; ids: unknown[] };
    inventoryItems: { count: number; ids: unknown[] };
  };
  financialPendingCount: number;
  financialFailedCount: number;
  groupedCounts: SyncGroupedCounts;
  pending: unknown[];
  failed: unknown[];
  faults: unknown[];
  offlineMode: SyncOfflineModeSnapshot;
  operationJournal: SyncOperationJournalSummary;
  cacheFreshness: Record<string, unknown>;
  cacheStale: {
    active: boolean;
    names: unknown[];
    attempts: number;
    lastError: unknown;
    lastFailedAt: unknown;
  };
}

/** The main handler returns only queue arrays when access or snapshot production fails.
 * `_available: false` distinguishes that failure from a genuinely empty queue. */
export type SyncDetailsResult = SyncDetailsSnapshot | { pending: unknown[]; failed: unknown[]; _available?: false };

/** Fixed settings projection from the local cache; values copied with `||` stay unknown. */
export interface PosHardwareSettings {
  receipt_printer_name: unknown;
  receipt_paper_width: unknown;
  receipt_print_mode: unknown;
  auto_print_receipts: boolean;
  receipt_cut_enabled: boolean;
  cash_drawer_enabled: boolean;
  cash_drawer_manual: boolean;
  cash_drawer_command: unknown;
  cash_drawer_open_on_cash: boolean;
  cash_drawer_open_timing: unknown;
  cash_drawer_pin: unknown;
  cash_drawer_pulse_on_ms: unknown;
  cash_drawer_pulse_off_ms: unknown;
  escpos_enabled: boolean;
  escpos_connection_type: unknown;
  escpos_network_host: unknown;
  escpos_network_port: unknown;
  escpos_printer_path: unknown;
  escpos_codepage: unknown;
  escpos_timeout_ms: unknown;
  payment_terminal_provider: unknown;
  payment_terminal_name: unknown;
  payment_terminal_mode: unknown;
  payment_terminal_bridge_url: unknown;
  payment_terminal_timeout_ms: unknown;
  barcode_scanner_enabled: boolean;
  barcode_scanner_min_length: number;
  barcode_scanner_max_length: number;
  barcode_scanner_inter_key_ms: number;
  barcode_scanner_idle_complete_ms: number;
  barcode_scanner_accept_enter: boolean;
  barcode_scanner_accept_tab: boolean;
  barcode_scanner_prefix: string;
  barcode_scanner_suffix: string;
  barcode_scanner_sound_enabled: boolean;
  scanner_last_verified_at: unknown;
  scanner_last_terminator: string | null;
  scanner_last_character_count: number | null;
  scanner_last_average_inter_key_ms: number | null;
  hardware_last_test_at: unknown;
  hardware_last_test_kind: string;
  hardware_last_test_success: boolean;
  customer_display_enabled: boolean;
  display_welcome_message: string;
  display_customer_display_id: string;
  display_bar_display_id: string;
  display_kitchen_display_id: string;
  display_customer_auto_open: boolean;
  updated_at: unknown;
}

export type BarcodeScannerVerificationFailureCode =
  | 'scanner_disabled'
  | 'empty_scan'
  | 'scan_too_short'
  | 'scan_too_long'
  | 'invalid_characters';

/** The scanner verifier hashes the barcode and returns normalized verification metadata only. */
export type BarcodeScannerVerificationResult =
  | { success: false; error: unknown; code?: BarcodeScannerVerificationFailureCode }
  | {
      success: true;
      settings: PosHardwareSettings;
      verification: {
        verified_at: string;
        character_count: number;
        terminator: string | null;
        average_inter_key_ms: number | null;
      };
    };

/** The handler's error branch returns an empty object, with no settings fields. */
export type PosHardwareSettingsResult = PosHardwareSettings | (object & {
  [Key in keyof PosHardwareSettings]?: never;
});

export type AdminNotificationsCleanupResult =
  | { ok: true; count: unknown }
  | { ok: false; count: 0; error: unknown };

/**
 * Known channel results are finite and tied to handlers that construct these
 * outer shapes. The generic lookup below only indexes this map; it does not
 * assert that an arbitrary IPC/JSON value has been validated.
 */
export type SyncRetryFailedResult =
  | { success: true; retried: number; remaining: number }
  | { success: false; error: unknown };

export type SyncClearFailedResult =
  | { success: true; removed: number; financialCleared: number; integrityAlertsRecorded: number; remaining: number }
  | { success: false; error: unknown };

export type SyncRunNowResult =
  | { success: true }
  | { success: false; error: unknown }
  | { success: false; skipped: true; error: unknown }
  | { success: false; skipped: true; reason: unknown; error: unknown };

export type PosDiscardLocalVoidRecordResult =
  | { success: true; resolved: 'synced'; overrideId: string; discarded?: never; disposition?: never }
  | { success: true; discarded: string; disposition: 'orphan' | 'superseded' | 'order_stands'; orderId: unknown | null; resolved?: never; overrideId?: never }
  | { success: false; error: unknown };

export type PosSaveHardwareSettingsResult =
  | { success: true; settings: PosHardwareSettings }
  | { success: false; error: unknown };

/** Terminal bridge JSON is returned as received; these leaf payloads are not schema-validated. */
export type PosHardwareTestResult =
  | { success: true; verified: true; transport: 'network' | 'path'; target: string; message: string }
  | { success: true; verified: true; approved: true; message: unknown; approval_code: unknown; reference: unknown; terminal: unknown }
  | { success: true; verified: false; kind: string; message: string }
  | { success: false; error: unknown; manual?: never; message?: never }
  | { success: false; manual: true; error: unknown; message?: never }
  | { success: false; declined: true; error: unknown; terminal: unknown; manual?: never; message?: never };

export type PosOpenDisplayResult =
  | { success: true; kind: string; fullScreen: boolean; restored: boolean; displayId: number | null }
  | { success: false; error: unknown };
export interface DesktopIpcResultContracts {
  'auth:login': AuthLoginResult;
  'auth:logout': AuthLogoutResult;
  'app:getVersion': string;
  'app:getProduct': ProductInfo;
  'inventory:getItemsWithReadStatus': InventoryItemsReadStatus;
  'bookings:refund': BookingRefundIpcResult;
  'bookings:refundGroup': BookingRefundGroupIpcResult;
  'admin:markNotificationsRead': AdminNotificationsReadResult;
  'admin:cleanupNotifications': AdminNotificationsCleanupResult;
  'shell:openExternal': ShellOpenExternalResult;
  'sync:getStatus': SyncStatusSnapshot;
  'sync:retryFailed': SyncRetryFailedResult;
  'sync:clearFailed': SyncClearFailedResult;
  'sync:runNow': SyncRunNowResult;
  'reports:clearCriticalErrors': { success: true };
  'pos:discardLocalVoidRecord': PosDiscardLocalVoidRecordResult;
  'pos:saveHardwareSettings': PosSaveHardwareSettingsResult;
  'pos:testHardware': PosHardwareTestResult;
  'pos:openDisplay': PosOpenDisplayResult;
  'usage:getSnapshot': UsageSnapshotResult;
  'sync:getDetails': SyncDetailsResult;
  'sync:getOfflineMode': SyncOfflineModeResult;
  'sync:setOfflineMode': SyncOfflineModeWriteResult;
  'pos:getHardwareSettings': PosHardwareSettingsResult;
  'pos:verifyBarcodeScanner': BarcodeScannerVerificationResult;
  /** Raw JSONB from the global-search RPC; shape is not validated in main. */
  'admin:globalSearch': unknown;
  /** The AI turn may wrap unvalidated model/tool/RPC data in several branches. */
  'ai:turn': unknown;
}

export type DesktopIpcChannel = keyof DesktopIpcResultContracts;
export type DesktopIpcResult<Channel extends DesktopIpcChannel> = DesktopIpcResultContracts[Channel];
