// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clock3,
  RefreshCw,
  Repeat,
  Scissors,
  Search,
  UserRound,
  WalletCards,
  X,
} from "lucide-react";
import { useNavigate } from "react-router";
import { useAuth, useSettings } from "../../app-context";
import { isBarOnlyMode } from "../../../../shared/propertyTypes";
import {
  TAB_RECOVERY_OUTCOMES,
  REPLAY_MANAGER_ROLES,
  archiveRecoveryEnvelope,
  quarantineRecoveryRecord,
  buildSplitPayload,
  buildTransferPayload,
  defaultCanReplayOperation,
  describeRecoveryEnvelope,
  listRecoveryEnvelopes,
  readRecoveryEnvelope,
  recoveryResultMessage,
  removeRecoveryKey,
  replaySavedTabOperation,
  submitNewTabOperation
} from "../../../../shared/posTabRecovery";
import { HposButton, HposEmptyState, HposNotice, HposPageHero } from "./HposUi";
import { createLocalHposOpenChecksApi } from "./bar-local/hposOpenChecksApi.js";
import { createLocalHposTillApi } from "./bar-local/nativeTillApi.js";

const BAR_LOCAL_RESUME_TAB_KEY = "hpos:bar-local:resume-tab:v1";

/**
 * Consumer projection of main getPosTabs rows and the local Open Checks adapter.
 * IPC/cache payloads are not runtime-validated; optional line_count is supplied by the local adapter.
 * @typedef {{id: string, outlet_id: string | null, items: unknown, line_count?: number, created_at: string, updated_at: string, table_name?: string | null, tab_name?: string | null, customer_name?: string | null, waiter_name?: string | null, waiter_id?: string | null, opened_by_name?: string | null, status?: string, tab_version?: number | null, version?: number | null, financial_complete?: boolean, _financial_complete?: boolean, financial_snapshot?: unknown, _pending_sync?: boolean, [field: string]: unknown}} HposOpenTabExpectedView
 * @typedef {{operationId: string | null, kind: 'split' | 'transfer', tenantId: string | null, outletId: string | null, sourceTabId: string | null, actorId: string | null, expectedVersion: unknown, payload: Record<string, unknown>, payloadFingerprint: string | undefined, request: Record<string, unknown> | null, createdAt: unknown, lastCheckedAt: unknown, outcome: unknown, authoritativeResult: unknown, lastCode: unknown, [field: string]: unknown}} HposRecoveryEnvelopeExpectedView
 * @typedef {{key: string, kind: 'split' | 'transfer', corrupt: true, raw: string, envelope?: undefined} | {key: string, kind: 'split' | 'transfer', corrupt: false, legacy: boolean, envelope: HposRecoveryEnvelopeExpectedView}} HposRecoveryListItemExpectedView
 * @typedef {{outcome: 'needs_review', corrupt: true, operationId?: undefined, lastCode?: undefined, lastCheckedAt?: undefined, storageError?: boolean}} HposCorruptRecoveryPendingExpectedView
 * @typedef {{staff_user_id?: string | null, staff_name?: string | null, pos_shift_id?: string, pos_shift?: {id: string, status?: string, outlet_id?: string | null}}} HposTransferChoiceExpectedView
 */

/** @param {string | number | null | undefined} value */
const age = (value) => {
  const mins = Math.max(
    0,
    Math.floor((Date.now() - new Date(value || Date.now()).getTime()) / 60000),
  );
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
};

/** @param {HposOpenTabExpectedView | null | undefined} tab */
const tabValue = (tab) => {
  // Type-only view for the existing optional property read; cached/RPC JSON is not validated here.
  const financialComplete = tab?.financial_complete === true || tab?._financial_complete === true || (/** @type {{financial_complete?: unknown} | null | undefined} */ (tab?.financial_snapshot))?.financial_complete === true;
  if (!financialComplete) return null;
  if (tab?.total === null || tab?.total === undefined || tab?.total === "") return null;
  const value = Number(tab.total);
  return Number.isFinite(value) ? value : null;
};

// Offline estimate from saved lines (uncertified): settle stays possible
// while disconnected, clearly marked. The Till rebuilds the basket from the
// same lines and the server prices at replay.
/** @param {HposOpenTabExpectedView | null | undefined} tab */
const tabLocalValue = (tab) => {
  const lines = Array.isArray(tab?.items) ? tab.items : [];
  if (!lines.length) return null;
  let sum = 0;
  for (const line of lines) {
    const qty = Number(line?.quantity || 0);
    const price = Number(line?.unit_price ?? line?.price ?? 0) + Number(line?.modifier_total || 0);
    if (!Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0) return null;
    sum += qty * price;
  }
  return sum;
};
/** @param {HposOpenTabExpectedView | null | undefined} tab */
const tabSettleValue = (tab) => tabValue(tab) ?? tabLocalValue(tab);
/** @param {HposOpenTabExpectedView | null | undefined} tab */
const tabSettleEstimated = (tab) => tabValue(tab) === null && tabSettleValue(tab) !== null;

export default function HposOpenChecks() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { settings } = useSettings();
  const barOnly = isBarOnlyMode(settings);
  const localAuthority = user?.localAuthority === true;
  const localOpenChecksApi = useMemo(() => localAuthority
    ? createLocalHposOpenChecksApi(window.api?.barLocal, {
      outletId: settings?.outlet_id || null,
      businessId: settings?.lodge_id || settings?.business_id || null,
      actorStaffId: user?.id || null,
    })
    : null, [localAuthority, settings?.outlet_id, settings?.lodge_id, settings?.business_id, user?.id]);
  const [splitApprovalPin, setSplitApprovalPin] = useState("");
  const splitDispatcher = useCallback(/** @param {Record<string, unknown>} args */ (args) => localAuthority
    ? localOpenChecksApi?.splitTabLines(args, String(args.__local_approval_pin || splitApprovalPin))
    : window.api?.pos?.splitBillEvenly?.(args), [localAuthority, localOpenChecksApi, splitApprovalPin]);
  const [transferApprovalPin, setTransferApprovalPin] = useState("");
  const transferDispatcher = useCallback(/** @param {Record<string, unknown>} args */ (args) => localAuthority
    ? localOpenChecksApi?.transferTabWaiter(args, String(args.__local_approval_pin || transferApprovalPin))
    : window.api?.pos?.transferTabWaiter?.(args), [localAuthority, localOpenChecksApi, transferApprovalPin]);
  const currency = settings?.currency || '';
  const [tabs, setTabs] = useState(/** @type {HposOpenTabExpectedView[]} */ ([]));
  const [tabsReadFailed, setTabsReadFailed] = useState(false);
  const [unverifiedTabCount, setUnverifiedTabCount] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("newest");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const loadGenerationRef = useRef(0);
  const [splitTab, setSplitTab] = useState(/** @type {HposOpenTabExpectedView | null} */ (null));
  const [splitCount, setSplitCount] = useState(2);
  const [splitLineChoices, setSplitLineChoices] = useState(/** @type {Array<{id: string, name: string, quantity: number, total: number}>} */ ([]));
  const [splitLineIds, setSplitLineIds] = useState(/** @type {string[]} */ ([]));
  const [splitLineLabel, setSplitLineLabel] = useState("");
  // Repeat last round (W10): preview resolves against current catalogue;
  // confirm goes through the saved-add workflow with prices bound.
  const repeatApi = useMemo(() => localAuthority
    ? createLocalHposTillApi(window.api?.barLocal, user)?.pos
    : null, [localAuthority, user]);
  const [repeatTab, setRepeatTab] = useState(/** @type {HposOpenTabExpectedView | null} */ (null));
  const [repeatPreview, setRepeatPreview] = useState(/** @type {any} */ (null));
  const [repeatSelected, setRepeatSelected] = useState(/** @type {string[]} */ ([]));
  const [repeatBusy, setRepeatBusy] = useState(false);
  const [repeatError, setRepeatError] = useState("");
  const repeatInFlight = useRef(false);
  const repeatGeneration = useRef(0);
  const [pendingTabAdd, setPendingTabAdd] = useState(/** @type {any} */ (null));
  const [tabAddRecoveryBusy, setTabAddRecoveryBusy] = useState(false);
  const tabAddRecoveryFlight = useRef(false);
  useEffect(() => () => { repeatGeneration.current += 1; }, [user?.id, settings?.outlet_id]);
  const closeRepeat = () => {
    repeatGeneration.current += 1;
    setRepeatTab(null);
    setRepeatPreview(null);
    setRepeatError("");
  };
  const [splitLinesLoading, setSplitLinesLoading] = useState(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitError, setSplitError] = useState("");
  const [splitPending, setSplitPending] = useState(/** @type {(HposRecoveryEnvelopeExpectedView & {corrupt?: false}) | HposCorruptRecoveryPendingExpectedView | null} */ (null));
  const [splitQuarantine, setSplitQuarantine] = useState("");
  const [transferTab, setTransferTab] = useState(/** @type {HposOpenTabExpectedView | null} */ (null));
  const [transferChoices, setTransferChoices] = useState(/** @type {HposTransferChoiceExpectedView[]} */ ([]));
  const [transferTarget, setTransferTarget] = useState("");
  const [transferNotes, setTransferNotes] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState("");
  const [transferPending, setTransferPending] = useState(/** @type {(HposRecoveryEnvelopeExpectedView & {corrupt?: false}) | HposCorruptRecoveryPendingExpectedView | null} */ (null));
  const [transferQuarantine, setTransferQuarantine] = useState("");
  const [mergeTab, setMergeTab] = useState(/** @type {HposOpenTabExpectedView | null} */ (null));
  const [mergeTarget, setMergeTarget] = useState("");
  const [mergeApprovalPin, setMergeApprovalPin] = useState("");
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState("");
  const [mergePending, setMergePending] = useState(/** @type {Record<string, any> | null} */ (null));
  const [mergeRecoveries, setMergeRecoveries] = useState(/** @type {Record<string, any>[]} */ ([]));
  const [mergeRecoveryPin, setMergeRecoveryPin] = useState("");
  const [mergeRecoveryBusyId, setMergeRecoveryBusyId] = useState("");
  const [sharedTillOperatorId, setSharedTillOperatorId] = useState(/** @type {string | null} */ (null));
  const tenantId = settings?.lodge_id || user?.lodge_id || null;
  const actorId = sharedTillOperatorId || user?.id || null;
  const actorRole = user?.role || null;
  const [inbox, setInbox] = useState(/** @type {HposRecoveryListItemExpectedView[]} */ ([]));
  const [inboxStorageError, setInboxStorageError] = useState(false);

  const refreshInbox = useCallback(() => {
    const { envelopes, storageError } = listRecoveryEnvelopes({ tenantId });
    setInbox(envelopes);
    setInboxStorageError(storageError);
  }, [tenantId]);

  /** @param {HposOpenTabExpectedView | null} tab */
  const refreshSplitPending = useCallback(/** @param {HposOpenTabExpectedView | null} tab */ (tab) => {
    if (!tab?.id) {
      setSplitPending(null);
      setSplitQuarantine("");
      return;
    }
    const { envelope, corrupt, raw, storageError } = readRecoveryEnvelope("split", { tenantId, sourceTabId: tab.id });
    if (storageError) {
      setSplitPending({ outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, corrupt: true, storageError: true });
      setSplitQuarantine("");
      return;
    }
    if (corrupt) {
      const qkey = quarantineRecoveryRecord("split", { sourceTabId: tab.id, raw });
      setSplitPending({ outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, corrupt: true });
      setSplitQuarantine(qkey || "");
      return;
    }
    setSplitQuarantine("");
    setSplitPending(envelope);
  }, [tenantId]);

  /** @param {HposOpenTabExpectedView | null} tab */
  const refreshTransferPending = useCallback(/** @param {HposOpenTabExpectedView | null} tab */ (tab) => {
    if (!tab?.id) {
      setTransferPending(null);
      setTransferQuarantine("");
      return;
    }
    const { envelope, corrupt, raw, storageError } = readRecoveryEnvelope("transfer", { tenantId, sourceTabId: tab.id });
    if (storageError) {
      setTransferPending({ outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, corrupt: true, storageError: true });
      setTransferQuarantine("");
      return;
    }
    if (corrupt) {
      const qkey = quarantineRecoveryRecord("transfer", { sourceTabId: tab.id, raw });
      setTransferPending({ outcome: TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW, corrupt: true });
      setTransferQuarantine(qkey || "");
      return;
    }
    setTransferQuarantine("");
    setTransferPending(envelope);
  }, [tenantId]);

  useEffect(() => {
    if (!barOnly) {
      setSharedTillOperatorId(null);
      return undefined;
    }
    if (localAuthority) {
      setSharedTillOperatorId(user?.id || null);
      return undefined;
    }
    let active = true;
    // This is a read-only rehydration path. It must not touch or extend the
    // Till lease merely because Open Tabs mounted.
    Promise.resolve(window.api?.pos?.getSharedTillOperatorSession?.({}))
      .then((result) => {
        if (active) setSharedTillOperatorId(result?.success ? result.session?.staffId || null : null);
      })
      .catch(() => {
        if (active) setSharedTillOperatorId(null);
      });
    return () => { active = false; };
  }, [barOnly, localAuthority, user?.id]);

  // Tabs being settled on the other till (mesh tab holds). Any live hold
  // counts as foreign: this screen only ever reads, never holds.
  const [settlingTabIds, setSettlingTabIds] = useState(/** @type {Set<string>} */ (new Set()));
  const load = useCallback(async ({ quiet = false } = {}) => {
    const generation = ++loadGenerationRef.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const [rows, mesh] = localAuthority
        ? [await localOpenChecksApi?.listActiveTabs({ allowVerifiedPartial: true }), null]
        : await Promise.all([
          window.api?.pos?.getTabs?.({ status: "active" }) || [],
          Promise.resolve(window.api?.mesh?.getDiagnostics?.()).catch(() => null) || null,
        ]);
      if (generation !== loadGenerationRef.current) return;
      const unverifiedCount = localAuthority && Number.isSafeInteger(rows?.unverifiedCount)
        ? rows.unverifiedCount
        : 0;
      // getTabs returns the domain's persisted tab-row projection; the main IPC
      // error envelope remains unvalidated and still follows the existing catch path.
      setTabs(
        /** @type {HposOpenTabExpectedView[]} */ (rows).filter(
          (row) =>
            !["closed", "paid", "cancelled", "voided"].includes(
              String(row.status || "").toLowerCase(),
            ),
        ),
      );
      setTabsReadFailed(false);
      setUnverifiedTabCount(unverifiedCount);
      if (localAuthority) {
        const pendingAdd = await repeatApi?.getPendingTabAdd();
        if (generation !== loadGenerationRef.current) return;
        setPendingTabAdd(pendingAdd || null);
        try {
          const recoveries = await localOpenChecksApi?.listPendingMerges() || [];
          if (generation !== loadGenerationRef.current) return;
          setMergeRecoveries(recoveries);
        } catch (recoveryReadError) {
          if (generation !== loadGenerationRef.current) return;
          setMergeRecoveries([]);
          setError(recoveryReadError?.message || "Saved local tab-merge recovery could not be read.");
        }
      } else { setMergeRecoveries([]); setPendingTabAdd(null); }
      const holds = new Set();
      for (const lock of mesh?.activeLocks || []) {
        if (lock?.resourceKind === 'pos-tab' && lock?.resourceId) holds.add(String(lock.resourceId));
      }
      setSettlingTabIds(holds);
    } catch (loadError) {
      if (generation !== loadGenerationRef.current) return;
      setTabsReadFailed(true);
      setUnverifiedTabCount(0);
      setError(loadError?.message || "Open tabs could not be loaded.");
    } finally {
      if (generation === loadGenerationRef.current && !quiet) setLoading(false);
    }
  }, [localAuthority, localOpenChecksApi, repeatApi]);

  useEffect(() => {
    load();
    refreshInbox();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") load({ quiet: true });
    }, 15000);
    const handleVisible = () => {
      if (document.visibilityState === "visible") load({ quiet: true });
    };
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      loadGenerationRef.current += 1;
      clearInterval(id);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [load, refreshInbox]);

  const localTabScopeMatches = (/** @type {HposOpenTabExpectedView | null | undefined} */ tab) => {
    if (!localAuthority) return true;
    const savedScope = /** @type {{business_id?: string, outlet_id?: string, actor_staff_id?: string} | null | undefined} */ (tab?._local_scope);
    const expectedBusinessId = settings?.lodge_id || settings?.business_id || null;
    return Boolean(savedScope && expectedBusinessId && settings?.outlet_id && user?.id
      && savedScope.business_id === expectedBusinessId
      && savedScope.outlet_id === settings.outlet_id
      && savedScope.actor_staff_id === user.id);
  };
  const currentScopeTabs = localAuthority ? tabs.filter(localTabScopeMatches) : tabs;
  const scopeMismatchCount = localAuthority ? tabs.length - currentScopeTabs.length : 0;
  const filtered = useMemo(
    () =>
      currentScopeTabs.filter((tab) =>
        `${tab.table_name || ""} ${tab.tab_name || ""} ${tab.customer_name || ""} ${tab.waiter_name || ""}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    [currentScopeTabs, query],
  );
  // Operator-chosen ordering over the filtered set; search matching above
  // is unchanged.
  const sorted = useMemo(() => {
    const rows = [...filtered];
    const ageOf = (/** @type {HposOpenTabExpectedView} */ tab) => new Date(tab.updated_at || tab.created_at || 0).getTime();
    const valueOf = (/** @type {HposOpenTabExpectedView} */ tab) => tabValue(tab);
    rows.sort((a, b) => {
      if (sort === "oldest") return ageOf(a) - ageOf(b);
      if (sort === "highest") return (valueOf(b) ?? -1) - (valueOf(a) ?? -1);
      if (sort === "lowest") return (valueOf(a) ?? Number.MAX_SAFE_INTEGER) - (valueOf(b) ?? Number.MAX_SAFE_INTEGER);
      return ageOf(b) - ageOf(a);
    });
    return rows;
  }, [filtered, sort]);
  const tabTotalsComplete = unverifiedTabCount === 0 && scopeMismatchCount === 0 && currentScopeTabs.every((tab) => tabValue(tab) !== null);
  const total = tabTotalsComplete ? currentScopeTabs.reduce((sum, tab) => sum + tabValue(tab), 0) : null;
  const currentOwnerId = sharedTillOperatorId || user?.id || null;
  const canControl = (/** @type {HposOpenTabExpectedView | null | undefined} */ tab) =>
    (!localAuthority || (!tabsReadFailed && localTabScopeMatches(tab)))
    && (!barOnly || Boolean(tab?.waiter_id && currentOwnerId && tab.waiter_id === currentOwnerId));
  const ownerTitle = (/** @type {HposOpenTabExpectedView | null | undefined} */ tab) => localAuthority && tabsReadFailed
    ? "The latest local open-tab read failed. Refresh and verify this tab before changing it."
    : localAuthority && !localTabScopeMatches(tab)
      ? "This tab belongs to an earlier local business, outlet, or operator scope. Refresh before changing it."
    : canControl(tab)
      ? "Only the assigned waiter or verified Till operator can change this tab."
      : `Assigned to ${tab?.waiter_name || tab?.opened_by_name || "another waiter"}. Unlock that waiter or ask them to transfer it.`;
  // Recovery inbox copy: envelopes carry only ids and keys, never tab or
  // waiter names, so rows resolve display names from the loaded tab list and
  // fall back to plain language. Raw key slices and server codes stay in the
  // title tooltip for support; the visible line is operator-readable.
  const inboxStatusCopy = (/** @type {HposRecoveryListItemExpectedView} */ row) => {
    if (row?.corrupt) return "Needs a look — the saved record can't be read";
    switch (row?.envelope?.outcome) {
      case TAB_RECOVERY_OUTCOMES.IN_FLIGHT: return "Sending…";
      case TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW: return "Needs a manager to review";
      case TAB_RECOVERY_OUTCOMES.REJECTED: return "Not posted — needs a fresh attempt";
      case TAB_RECOVERY_OUTCOMES.NOT_SENT: return "Couldn't send yet";
      default: return "Not confirmed yet";
    }
  };
  const inboxTabLabel = (/** @type {string | null | undefined} */ sourceTabId) => {
    const found = (tabs || []).find((entry) => String(entry?.id || "") === String(sourceTabId || ""));
    return found?.table_name || found?.tab_name || found?.customer_name || null;
  };
  const inboxDetail = (/** @type {HposRecoveryListItemExpectedView} */ row) => {
    const envelope = row?.envelope || {};
    const bits = [];
    if (row?.kind === "split" && Number(envelope?.payload?.split_count) > 0) {
      bits.push(`Split into ${Number(envelope.payload.split_count)}`);
    }
    const tabName = inboxTabLabel(envelope?.sourceTabId);
    bits.push(tabName ? `Tab ${tabName}` : "For a tab that is no longer open");
    if (envelope?.createdAt) {
      bits.push(`Saved ${new Date(envelope.createdAt).toLocaleString()}`);
    }
    return bits.join(" · ");
  };
  const inboxSupportTitle = (/** @type {HposRecoveryListItemExpectedView} */ row) => {
    const envelope = row?.envelope || {};
    const key = envelope?.operationId ? `Operation ${envelope.operationId}` : "Operation key unavailable";
    const tab = envelope?.sourceTabId ? `Tab ${envelope.sourceTabId}` : "Tab unknown";
    const code = envelope?.lastCode ? `Last server code: ${envelope.lastCode}` : "No server code recorded";
    return `${key} · ${tab} · ${code}`;
  };
  const markLocalTabForResume = (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!localAuthority) return true;
    const version = Number(tab.tab_version ?? tab.version);
    if (!tab.id || !tab.outlet_id || !Number.isSafeInteger(version) || version < 1) {
      setError("This local tab is missing its verified outlet or version. Refresh Open tabs before continuing.");
      return false;
    }
    try {
      window.sessionStorage.setItem(BAR_LOCAL_RESUME_TAB_KEY, JSON.stringify({
        schema: 1,
        tab_id: tab.id,
        outlet_id: tab.outlet_id,
        expected_version: version,
      }));
      return true;
    } catch {
      setError("The local tab could not be marked for safe resume on this device. Check storage and try again.");
      return false;
    }
  };
  /** @param {HposOpenTabExpectedView} tab */
  const openRepeat = async (tab) => {
    if (!repeatApi || !canControl(tab) || tab._pending_local_add === true) return;
    const generation = ++repeatGeneration.current;
    setRepeatTab(tab);
    setRepeatPreview(null);
    setRepeatSelected([]);
    setRepeatError("");
    try {
      const preview = await repeatApi.getTabRepeatPreview(tab.id);
      if (generation !== repeatGeneration.current) return;
      setRepeatPreview(preview);
      setRepeatSelected(preview.mode === "last-round"
        ? preview.items.filter((/** @type {any} */ item) => item.selectable).map((/** @type {any} */ item) => item.tabLineId)
        : []);
    } catch (previewError) {
      if (generation !== repeatGeneration.current) return;
      setRepeatError(/** @type {any} */ (previewError)?.message || "The round could not be previewed. Refresh Open tabs and try again.");
    }
  };

  const confirmRepeat = async () => {
    if (!repeatApi || !repeatPreview || repeatInFlight.current || !repeatSelected.length) return;
    repeatInFlight.current = true;
    setRepeatBusy(true);
    setRepeatError("");
    try {
      const result = await repeatApi.repeatTabRound(repeatPreview, repeatSelected);
      if (result?.success) {
        closeRepeat();
        await load({ quiet: true });
      } else {
        setRepeatError(result?.error || "The local Bar refused to add these lines. Close and preview the round again.");
      }
    } catch (confirmError) {
      setRepeatError(/** @type {any} */ (confirmError)?.message || "The repeat could not be confirmed. Close and preview the round again.");
    } finally {
      repeatInFlight.current = false;
      setRepeatBusy(false);
    }
  };

  const recoverTabAdd = async () => {
    if (!repeatApi || !pendingTabAdd || tabAddRecoveryFlight.current) return;
    tabAddRecoveryFlight.current = true;
    setTabAddRecoveryBusy(true);
    try {
      const result = await repeatApi.resolvePendingTabAdd(pendingTabAdd.operationId, pendingTabAdd.stage === "addition_refused");
      await load({ quiet: true });
      if (!result?.success) setError(result?.error || "The saved addition was refused. Review the original attempt.");
    } catch (recoveryError) {
      setError(recoveryError?.message || "The saved addition remains unconfirmed. Keep its original operation.");
    } finally {
      tabAddRecoveryFlight.current = false;
      setTabAddRecoveryBusy(false);
    }
  };

  const resume = (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!canControl(tab)) return;
    if (!markLocalTabForResume(tab)) return;
    return navigate("/hpos/pos", {
      state: {
        tableName: tab.table_name || "",
        tabName: tab.tab_name || tab.customer_name || "",
        tabId: tab.id,
        tabVersion: tab.tab_version ?? tab.version ?? null,
        resumeIntent: true,
      },
    });
  };
  // Settle resumes the tab and opens payment immediately so adding items and
  // paying stay distinct actions: Resume tab = keep selling, Settle = pay now.
  // Certified totals are preferred; an uncertified local estimate (offline
  // tab) still settles, marked, with server pricing at replay.
  const settle = (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!canControl(tab) || tabSettleValue(tab) === null) return;
    if (!markLocalTabForResume(tab)) return;
    return navigate("/hpos/pos", {
      state: {
        tableName: tab.table_name || "",
        tabName: tab.tab_name || tab.customer_name || "",
        tabId: tab.id,
        tabVersion: tab.tab_version ?? tab.version ?? null,
        resumeIntent: true,
        settle: true,
      },
    });
  };
  const openSplit = async (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!canControl(tab)) return;
    setSplitTab(tab);
    setSplitCount(2);
    setSplitLineIds([]);
    setSplitLineChoices([]);
    setSplitLineLabel(`${tab.table_name || tab.tab_name || "Open tab"} - split`);
    setSplitApprovalPin("");
    setSplitError("");
    refreshSplitPending(tab);
    if (!localAuthority) return;
    setSplitLinesLoading(true);
    try {
      const detail = await localOpenChecksApi?.getTabDetails(tab.id);
      const version = Number(tab.tab_version ?? tab.version);
      const lines = detail?.tab?.lines?.filter((line) => line?.status === "open") || [];
      if (!detail || detail.tab.status !== "open" || Number(detail.tab.version) !== version
        || lines.length !== Number(tab.line_count) || lines.length < 2
        || lines.some((line) => typeof line.tab_line_id !== "string" || !Number.isFinite(Number(line.quantity)) || !Number.isFinite(Number(line.line_total)))) {
        throw new Error("This tab changed or has fewer than two open lines. Refresh Open tabs before splitting.");
      }
      setSplitLineChoices(lines.map((line) => ({ id: String(line.tab_line_id), name: String(line.name || "Item"),
        quantity: Number(line.quantity), total: Number(line.line_total) })))
    } catch (detailError) {
      setSplitError(detailError?.message || "The current tab lines could not be verified.");
    } finally {
      setSplitLinesLoading(false);
    }
  };
  const applySplitOutcome = (out) => {
    setSplitPending(out.envelope);
    refreshInbox();
    if (out.classification.outcome === TAB_RECOVERY_OUTCOMES.COMMITTED) {
      setSplitPending(null);
      setSplitTab(null);
      load({ quiet: true });
      return null;
    }
    return recoveryResultMessage('split', out.classification, out.result, out.envelope?.operationId);
  };

  const runSplit = async ({ corrected = false } = {}) => {
    if (!splitTab?.id || splitBusy || tabValue(splitTab) === null || !canControl(splitTab)) return;
    setSplitBusy(true);
    setSplitError("");
    try {
      // New-attempt entry path: intent comes from the visible form only.
      const version = splitTab.tab_version ?? splitTab.version ?? 1;
      const count = Number(splitCount);
      const payload = localAuthority
        ? { line_ids: [...splitLineIds].sort(), expected_version: Number(version), table_label: splitLineLabel.trim() || null }
        : buildSplitPayload({ splitCount: count, sourceTabVersion: version });
      if (localAuthority && (!splitLineIds.length || splitLineIds.length >= splitLineChoices.length || !/^\d{4,12}$/.test(splitApprovalPin))) {
        throw new Error("Select at least one but not all open lines, then enter a different authorised manager’s PIN.");
      }
      const out = await submitNewTabOperation({
        kind: "split",
        tenantId,
        sourceTabId: splitTab.id,
        outletId: splitTab.outlet_id || null,
        actorId: localAuthority ? user?.id || null : actorId,
        expectedVersion: version,
        payload,
        request: localAuthority
          ? { __bar_local_authority: true, source_tab_id: splitTab.id, ...payload }
          : { source_tab_id: splitTab.id, split_count: count, target_table_names: [], source_tab_version: version },
        corrected,
        dispatch: splitDispatcher,
      });
      const message = applySplitOutcome(out);
      if (message) throw new Error(message);
    } catch (splitFailure) {
      setSplitError(splitFailure?.message || "Could not split this check.");
    } finally {
      setSplitApprovalPin("");
      setSplitBusy(false);
    }
  };

  const openTransfer = async (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!barOnly || !tab?.id || !canControl(tab)) return;
    setTransferTab(tab);
    setTransferTarget("");
    setTransferNotes("");
    setTransferApprovalPin("");
    setTransferError("");
    refreshTransferPending(tab);
    if (localAuthority) {
      try {
        const targets = await localOpenChecksApi?.listTransferTargets();
        const choices = (targets || []).filter((row) => row.staff_user_id && row.staff_user_id !== tab.waiter_id);
        setTransferChoices(/** @type {HposTransferChoiceExpectedView[]} */ (choices));
        if (!choices.length) setTransferError("No other active staff members are available in this business.");
      } catch (loadError) {
        setTransferError(loadError?.message || "Active local staff could not be confirmed.");
      }
      return;
    }
    try {
      // Main returns active attendance rows or [] on its catch path. The
      // source rows remain expected data; no runtime validation is added.
      const attendance = /** @type {{staff_user_id?: string | null; staff_name?: string | null}[]} */ ((await window.api?.pos?.getBarActiveShifts?.()) || []);
      const choices = (await Promise.all(attendance.map(async (row) => {
        const shift = await window.api?.pos?.getStaffOpenShift?.(row.staff_user_id).catch(() => null);
        if (!shift?.id || String(shift.status || "").toLowerCase() !== "open") return null;
        if ((shift.outlet_id || null) !== (tab.outlet_id || null) || row.staff_user_id === tab.waiter_id) return null;
        return { ...row, pos_shift_id: shift.id, pos_shift: shift };
      }))).filter(Boolean);
      setTransferChoices(/** @type {HposTransferChoiceExpectedView[]} */ (choices));
      if (!choices.length) setTransferError("No other waiter has a confirmed active attendance and Till shift for this outlet.");
    } catch (loadError) {
      setTransferError(loadError?.message || "Active waiter shifts could not be confirmed.");
    }
  };

  const applyTransferOutcome = (out) => {
    setTransferPending(out.envelope);
    refreshInbox();
    if (out.classification.outcome === TAB_RECOVERY_OUTCOMES.COMMITTED) {
      setTransferPending(null);
      setTransferTab(null);
      load({ quiet: true });
      return null;
    }
    return recoveryResultMessage('transfer', out.classification, out.result, out.envelope?.operationId);
  };

  const runTransfer = async ({ corrected = false } = {}) => {
    if (!transferTab?.id || !transferTarget || transferBusy || !canControl(transferTab)) return;
    const target = transferChoices.find((row) => row.staff_user_id === transferTarget);
    if (!target?.staff_user_id || (!localAuthority && !target.pos_shift_id)) return;
    if (localAuthority && !/^\d{4,12}$/.test(transferApprovalPin)) {
      setTransferError("Enter a different authorised manager’s 4–12 digit PIN to approve this transfer.");
      return;
    }
    setTransferBusy(true);
    setTransferError("");
    try {
      // New-attempt entry path: intent comes from the visible form only.
      const version = transferTab.tab_version ?? 1;
      const notes = transferNotes.trim() || null;
      const payload = buildTransferPayload({
        targetWaiterId: target.staff_user_id,
        targetShiftId: target.pos_shift_id || null,
        expectedTabVersion: version,
        notes
      });
      const out = await submitNewTabOperation({
        kind: "transfer",
        tenantId,
        sourceTabId: transferTab.id,
        outletId: transferTab.outlet_id || null,
        actorId: localAuthority ? user?.id || null : actorId,
        expectedVersion: version,
        payload,
        request: {
          ...(localAuthority ? { __bar_local_authority: true } : {}),
          tab_id: transferTab.id,
          target_waiter_id: target.staff_user_id,
          target_shift_id: target.pos_shift_id || null,
          expected_tab_version: version,
          notes,
        },
        corrected,
        dispatch: transferDispatcher,
      });
      const message = applyTransferOutcome(out);
      if (message) throw new Error(message);
    } catch (transferFailure) {
      setTransferError(transferFailure?.message || "Could not confirm the waiter transfer.");
    } finally {
      setTransferApprovalPin("");
      setTransferBusy(false);
    }
  };

  const openMerge = async (/** @type {HposOpenTabExpectedView} */ tab) => {
    if (!localAuthority || !canControl(tab)) return;
    setMergeTab(tab);
    setMergeTarget("");
    setMergeApprovalPin("");
    setMergeError("");
    setMergePending(null);
    try {
      const pending = await localOpenChecksApi?.getPendingMerge(tab.id, tab.outlet_id);
      if (pending) {
        setMergePending(pending);
        setMergeTarget(pending.payload.target_tab_id);
        setMergeError("A previous merge is unresolved. Check its saved outcome before starting anything else.");
      }
    } catch (readError) {
      setMergeError(readError?.message || "Saved merge recovery could not be read.");
    }
  };

  const runMerge = async ({ retry = false } = {}) => {
    if (!mergeTab || mergeBusy || (!retry && !mergeTarget)) return;
    if (!retry && !/^\d{4,12}$/.test(mergeApprovalPin)) {
      setMergeError("Enter a different authorised manager’s PIN to approve this merge.");
      return;
    }
    const target = tabs.find((row) => row.id === mergeTarget);
    if (!retry && (!target || target.status !== "open" || target.id === mergeTab.id || !canControl(mergeTab))) {
      setMergeError("Choose a different tab that is still open, then refresh and try again.");
      return;
    }
    setMergeBusy(true);
    setMergeError("");
    try {
      const request = retry && mergePending
        ? { ...mergePending.payload, operation_id: mergePending.operation_id, outlet_id: mergeTab.outlet_id, is_replay: true }
        : { source_tab_id: mergeTab.id, target_tab_id: target.id,
          source_expected_version: Number(mergeTab.tab_version ?? mergeTab.version),
          target_expected_version: Number(target.tab_version ?? target.version),
          outlet_id: mergeTab.outlet_id, operation_id: crypto.randomUUID() };
      const result = await localOpenChecksApi?.mergeTabs(request, mergeApprovalPin);
      if (result?.outcome === "committed_local") {
        setMergeTab(null);
        setMergePending(null);
        await load({ quiet: true });
        return;
      }
      if (result?.outcome === "unknown") {
        const pending = { source_tab_id: request.source_tab_id, outlet_id: request.outlet_id,
          operation_id: request.operation_id, payload: request, outcome: "unknown" };
        setMergePending(pending);
        setMergeRecoveries((current) => current.some((row) => row.operation_id === pending.operation_id) ? current : [...current, pending]);
        setMergeError("The merge outcome is not confirmed. Retry the original operation; do not start a replacement merge.");
        return;
      }
      if (result?.success === false) {
        setMergePending(null);
        setMergeRecoveries((current) => current.filter((row) => row.operation_id !== request.operation_id));
        setMergeError(result.error || "The local Bar refused to merge these tabs. No merge was confirmed.");
        return;
      }
      throw new Error("The local Bar returned no confirmed merge outcome. Check its saved operation before trying again.");
    } catch (mergeFailure) {
      setMergeError(mergeFailure?.message || "Could not confirm this tab merge.");
    } finally {
      setMergeApprovalPin("");
      setMergeBusy(false);
    }
  };

  const replayMergeRecovery = async (/** @type {Record<string, any>} */ record) => {
    if (mergeRecoveryBusyId) return;
    setMergeRecoveryBusyId(String(record.operation_id));
    try {
      const result = await localOpenChecksApi?.mergeTabs({ source_tab_id: record.source_tab_id,
        outlet_id: record.outlet_id, is_replay: true }, mergeRecoveryPin);
      if (result?.outcome === "committed_local" || result?.success === false) {
        setMergeRecoveries((current) => current.filter((row) => row.operation_id !== record.operation_id));
        setMergeRecoveryPin("");
        await load({ quiet: true });
        return;
      }
      setError(result?.error || "The saved merge is still unresolved. Retry the same operation after confirming the local service is available.");
    } catch (replayError) {
      setError(replayError?.message || "The saved merge outcome could not be checked. Keep its exact operation record.");
    } finally {
      setMergeRecoveryBusyId("");
    }
  };

  // Replay entry path: see replaySplit. No target choices, tab cache, or
  // ownership state are consulted; the saved request goes out verbatim.
  const replayTransfer = async () => {
    if (!transferTab?.id || transferBusy) return;
    setTransferBusy(true);
    setTransferError("");
    try {
      const out = await replaySavedTabOperation({
        kind: "transfer",
        tenantId,
        sourceTabId: transferTab.id,
        actorId: localAuthority ? user?.id || null : actorId,
        actorRole,
        dispatch: transferDispatcher,
      });
      const message = applyTransferOutcome(out);
      if (message) throw new Error(message);
    } catch (transferFailure) {
      setTransferError(transferFailure?.message || "Could not check the transfer status.");
    } finally {
      setTransferBusy(false);
    }
  };

  const checkTransferStatus = () => replayTransfer();

  // Replay entry path: resubmits the SAVED operation verbatim (same request,
  // same key, is_replay). Reads storage fresh; never touches editable form
  // state, so a reopened default form cannot alter the replayed intent.
  const replaySplit = async () => {
    if (!splitTab?.id || splitBusy) return;
    setSplitBusy(true);
    setSplitError("");
    try {
      const out = await replaySavedTabOperation({
        kind: "split",
        tenantId,
        sourceTabId: splitTab.id,
        actorId: localAuthority ? user?.id || null : actorId,
        actorRole,
        dispatch: splitDispatcher,
      });
      const message = applySplitOutcome(out);
      if (message) throw new Error(message);
    } catch (splitFailure) {
      setSplitError(splitFailure?.message || "Could not check the split status.");
    } finally {
      setSplitBusy(false);
    }
  };

  const checkSplitStatus = () => replaySplit();

  const startCorrectedSplit = async () => {
    if (!splitTab?.id || splitBusy) return;
    await runSplit({ corrected: true });
  };

  const startCorrectedTransfer = async () => {
    if (!transferTab?.id || transferBusy) return;
    await runTransfer({ corrected: true });
  };

  // Pending-operation discovery independent of the active tab list: an
  // envelope survives tab closure, ownership change, and reload. Replay is
  // authorized per operation (originator or manager); the server enforces
  // the rest. Committed attempts are archived out of this list.
  const [inboxBusyKey, setInboxBusyKey] = useState(/** @type {string | null} */ (null));
  // Per-row outcome notes: a replay that stays unresolved must still tell
  // the operator what the server said — otherwise Check status looks dead.
  const [inboxNotes, setInboxNotes] = useState(/** @type {Record<string, string>} */ ({}));
  const isManagerForRecovery = actorRole && REPLAY_MANAGER_ROLES.has(String(actorRole).trim().toLowerCase());
  // Manager-only escape hatch for records that can never resolve by replay
  // (missing tab reference, unreadable record): archive keeps the envelope
  // in the resolved slot for audit instead of deleting evidence. Only after
  // support verifies whether the operation committed.
  const archiveInboxItem = (/** @type {HposRecoveryListItemExpectedView} */ row) => {
    if (!row?.envelope || inboxBusyKey || !isManagerForRecovery) return;
    const label = row.kind === 'split' ? 'bill split' : 'waiter transfer';
    const confirmed = window.confirm(
      `Archive this ${label} record? Only do this after support has verified whether it committed. The archived record is kept for audit.`
    );
    if (!confirmed) return;
    const key = `${row.kind}:${row.envelope?.operationId || row.key}`;
    try {
      archiveRecoveryEnvelope(row.kind, row.envelope, { tenantId, sourceTabId: row.envelope.sourceTabId });
      // The archive clears derived keys; drop the exact listed key too so
      // records stored outside the derived shapes leave together with it.
      removeRecoveryKey(row.key);
    } catch {
      // Refresh below surfaces whatever remains.
    }
    setInboxNotes((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    refreshInbox();
  };
  const replayInboxItem = async (/** @type {HposRecoveryListItemExpectedView} */ row) => {
    if (!row?.envelope || inboxBusyKey) return;
    const key = `${row.kind}:${row.envelope.operationId}`;
    const savedForLocal = row.envelope.request?.__bar_local_authority === true;
    if ((localAuthority && (!savedForLocal || row.envelope.outletId !== settings?.outlet_id
        || !defaultCanReplayOperation({ envelope: row.envelope, actorId: user?.id || null, actorRole })))
      || (!localAuthority && savedForLocal)) {
      setInboxNotes((prev) => ({ ...prev, [key]: 'This saved check change belongs to another authority, outlet, or operator. It was left untouched; ask the owner to reconcile it before replaying.' }));
      return;
    }
    setInboxBusyKey(key);
    try {
      const replay = (approvalPin = '') => replaySavedTabOperation({
        kind: row.kind,
        tenantId,
        sourceTabId: row.envelope.sourceTabId,
        actorId: localAuthority ? user?.id || null : actorId,
        actorRole,
        storageKey: row.key,
        dispatch: (args) => (row.kind === 'split' ? splitDispatcher : transferDispatcher)(
          approvalPin ? { ...args, __local_approval_pin: approvalPin } : args),
      });
      let out = await replay();
      if (localAuthority && out.result?.code === 'LOCAL_APPROVAL_REQUIRED') {
        const approvalPin = window.prompt('The exact operation was not recorded by the local service. Enter a different authorised manager’s PIN to submit this same saved change:') || '';
        if (!/^\d{4,12}$/.test(approvalPin)) {
          setInboxNotes((prev) => ({ ...prev, [key]: 'The local service has no saved operation yet. Keep this recovery record and retry after an authorised manager is available.' }));
          return;
        }
        out = await replay(approvalPin);
      }
      if (out.classification.outcome === TAB_RECOVERY_OUTCOMES.COMMITTED) {
        setInboxNotes((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        await load({ quiet: true });
      } else {
        const message = recoveryResultMessage(row.kind, out.classification, out.result, row.envelope?.operationId);
        if (message) setInboxNotes((prev) => ({ ...prev, [key]: message }));
      }
    } catch (replayError) {
      setInboxNotes((prev) => ({ ...prev, [key]: replayError?.message || "Check status could not reach the server. Try again." }));
    } finally {
      refreshInbox();
      if (splitTab?.id) refreshSplitPending(splitTab);
      if (transferTab?.id) refreshTransferPending(transferTab);
      setInboxBusyKey(null);
    }
  };

  return (
    <div className="hpos-page-frame hpos-service-checks">
      <HposPageHero
        eyebrow="Live service"
        title="Open tabs"
        description="See every running tab, who owns it, how long it has been open, and resume or split it safely."
        actions={
          <HposButton
            icon={RefreshCw}
            onClick={() => load()}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </HposButton>
        }
      />
      <div className="hpos-summary-strip">
        <div>
          <span>{unverifiedTabCount ? "Verified tabs shown" : "Open now"}</span>
          <strong>{scopeMismatchCount ? "Refreshing scope" : unverifiedTabCount ? `${currentScopeTabs.length} shown · ${unverifiedTabCount} unavailable` : currentScopeTabs.length}</strong>
        </div>
        <div>
          <span>Value on open tabs</span>
          <strong>
            {total === null ? 'Unavailable' : `${currency} ${total.toLocaleString("en-GB", { minimumFractionDigits: 2 })}`}
          </strong>
        </div>
        <label>
          <Search size={16} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              barOnly
                ? "Search tabs, customers or operators"
                : "Search tables, tabs, customers or staff"
            }
          />
        </label>
        <label>
          <span className="hpos-visually-hidden">Sort open tabs</span>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value)}
            aria-label="Sort open tabs"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="highest">Highest value</option>
            <option value="lowest">Lowest value</option>
          </select>
        </label>
      </div>
      {error && <HposNotice tone="error">{error}</HposNotice>}
      {localAuthority && unverifiedTabCount > 0 && (
        <HposNotice tone="warning">
          {unverifiedTabCount} open-tab record{unverifiedTabCount === 1 ? " could not" : "s could not"} be verified. The verified tabs below remain available, but do not assume any missing check is closed. Refresh; if the warning remains, ask a manager to reconcile the affected record.
        </HposNotice>
      )}
      {localAuthority && scopeMismatchCount > 0 && (
        <HposNotice tone="warning">
          The active business, outlet, or operator changed. Earlier-scope tabs are hidden until the local read refreshes; no empty-list conclusion is available yet.
        </HposNotice>
      )}
      {localAuthority && pendingTabAdd && (
        <section className="hpos-service-inbox" aria-live="polite">
          <h2>Saved tab addition</h2>
          <p className="hpos-service-dialog__hint">Tab {String(pendingTabAdd.tabId).slice(0, 8)}… · operation {String(pendingTabAdd.operationId).slice(0, 8)}…</p>
          <p>{pendingTabAdd.stage === "addition_refused"
            ? "The local authority refused this addition. Dismiss the refused attempt to review the open tab."
            : "The addition may already have committed. Check or retry the original operation before adding more lines."}</p>
          <HposButton disabled={tabAddRecoveryBusy} onClick={() => void recoverTabAdd()}>
            {tabAddRecoveryBusy ? "Checking…" : pendingTabAdd.stage === "addition_refused" ? "Dismiss refused attempt" : "Check status / retry original"}
          </HposButton>
        </section>
      )}
      {localAuthority && mergeRecoveries.length > 0 && (
        <section className="hpos-service-inbox" aria-live="polite">
          <h2>Saved tab merges needing a status check ({mergeRecoveries.length})</h2>
          <p className="hpos-service-dialog__hint">A merge may have completed even if this till lost the reply. Status check reuses the saved operation and tab versions; never start a replacement while one is unresolved.</p>
          <label className="hpos-form-field"><span>Manager PIN if the local authority asks for fresh approval</span>
            <input type="password" inputMode="numeric" autoComplete="off" value={mergeRecoveryPin}
              onChange={(event) => setMergeRecoveryPin(event.target.value.replace(/\D/g, "").slice(0, 12))} disabled={Boolean(mergeRecoveryBusyId)} />
          </label>
          {mergeRecoveries.map((record) => {
            const source = tabs.find((row) => row.id === record.source_tab_id);
            const target = tabs.find((row) => row.id === record.payload?.target_tab_id);
            return <div key={record.operation_id} className="hpos-service-inbox__row">
              <div><strong>Merge not confirmed</strong>
                <span>{source?.table_name || source?.tab_name || `Source ${String(record.source_tab_id).slice(0, 8)}…`} → {target?.table_name || target?.tab_name || `target ${String(record.payload?.target_tab_id || "").slice(0, 8)}…`}</span>
                <span>Saved versions {record.payload?.source_expected_version} and {record.payload?.target_expected_version} · operation {String(record.operation_id).slice(0, 8)}…</span>
              </div>
              <HposButton disabled={Boolean(mergeRecoveryBusyId)} onClick={() => replayMergeRecovery(record)}>
                {mergeRecoveryBusyId === record.operation_id ? "Checking…" : "Check status / retry original"}
              </HposButton>
            </div>;
          })}
        </section>
      )}
      {inboxStorageError && <HposNotice tone="warning">Saved operations could not be read. Needs review. Restore local storage access and check again before starting another operation.</HposNotice>}
      {inbox.length > 0 && (
        <section className="hpos-service-inbox" data-testid="recovery-inbox" aria-live="polite">
          <h2>Unresolved operations ({inbox.length})</h2>
          <p className="hpos-service-dialog__hint">A bill split or waiter transfer was saved but the till never got a confirmed answer — even if the tab has since closed. Check status asks the server again with the same reference, so it can never post twice.</p>
          {inbox.map((row) => {
            const savedForLocal = row.envelope?.request?.__bar_local_authority === true;
            const allowed = row.corrupt ? false : localAuthority
              ? savedForLocal && row.envelope.outletId === settings?.outlet_id
                && defaultCanReplayOperation({ envelope: row.envelope, actorId: user?.id || null, actorRole })
              : !savedForLocal && defaultCanReplayOperation({ envelope: row.envelope, actorId, actorRole });
            const noteKey = `${row.kind}:${row.envelope?.operationId || row.key}`;
            return (
              <div key={noteKey} className="hpos-service-inbox__row" title={inboxSupportTitle(row)}>
                <div>
                  <strong>{row.kind === 'split' ? 'Bill split' : 'Waiter transfer'} — {inboxStatusCopy(row)}</strong>
                  <span>{inboxDetail(row)}</span>
                  {row.envelope?.lastCheckedAt && <span>Last checked {new Date(row.envelope.lastCheckedAt).toLocaleString()}</span>}
                  {inboxNotes[noteKey] && <span className="hpos-service-inbox__note">{inboxNotes[noteKey]}</span>}
                  {!allowed && <span>Only the person who started it or a manager can check it.</span>}
                </div>
                <HposButton
                  disabled={inboxBusyKey === `${row.kind}:${row.envelope?.operationId}` || !allowed}
                  onClick={() => replayInboxItem(row)}
                  title={allowed ? 'Ask the local or cloud authority for the confirmed outcome of this saved operation' : 'Only the originating operator or a manager in the same authority and outlet can replay this operation'}
                >
                  {inboxBusyKey === `${row.kind}:${row.envelope?.operationId}` ? 'Checking…' : 'Check status'}
                </HposButton>
                {(row.corrupt || row.envelope?.outcome === TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW) && isManagerForRecovery && (
                  <HposButton
                    disabled={Boolean(inboxBusyKey)}
                    onClick={() => archiveInboxItem(row)}
                    title="After support verifies whether this operation committed, archive this record. The archived record is kept for audit."
                  >
                    Archive
                  </HposButton>
                )}
              </div>
            );
          })}
        </section>
      )}
      {loading ? (
        <div className="hpos-service-loading">
          <RefreshCw className="is-spinning" size={22} />
          <span>Loading open tabs…</span>
        </div>
      ) : (
        <section className="hpos-check-grid" aria-live="polite">
          {sorted.map((tab) => (
            <article key={tab.id} className="hpos-check-card">
              <div className="hpos-check-card-head">
                <span>{tab.table_name || tab.tab_name || "Open tab"}</span>
                <strong>
                  {tabSettleValue(tab) === null ? 'Unavailable' : `${currency} ${tabSettleValue(tab).toFixed(2)}${tabSettleEstimated(tab) ? ' *' : ''}`}
                </strong>
              </div>
              <p>
                {tab.customer_name ||
                  tab.tab_name ||
                  (barOnly ? "Walk-in tab" : "Table service")}
                {tab._pending_sync === true ? " · Pending sync" : ""}
                {tabSettleEstimated(tab) ? " · estimate" : ""}
              </p>
              {localAuthority && tab._pending_local_add === true && (
                <HposNotice tone="warning">A saved local line-add operation needs its original outcome checked. Resume this tab or retry its saved hold before starting a different change.</HposNotice>
              )}
              <div>
                <span>
                  <UserRound size={14} />
                  {tab.waiter_name || tab.opened_by_name || "Unassigned"}
                </span>
                <span>
                  <Clock3 size={14} />
                  {age(tab.updated_at || tab.created_at)}
                </span>
                <span>
                  <WalletCards size={14} />
                  {tab.line_count ?? (tab.items || []).length} lines
                </span>
              </div>
              <footer>
                <button
                  type="button"
                  onClick={() => openSplit(tab)}
                  disabled={!canControl(tab) || (localAuthority ? Number(tab.line_count || 0) < 2 : (tab.items || []).length < 2 || tabValue(tab) === null)}
                  title={!canControl(tab) ? ownerTitle(tab) : (localAuthority ? "Move selected open lines to a new tab with independent manager approval." : "Split this tab through the server-authoritative operation.")}
                >
                  <Scissors size={14} />
                  Split
                </button>
                {barOnly && (
                  <button
                    type="button"
                    onClick={() => openTransfer(tab)}
                    disabled={!canControl(tab) || !tab.waiter_id}
                    title={!canControl(tab) ? ownerTitle(tab) : (!tab.waiter_id ? "An assigned waiter is required before transfer." : (localAuthority ? "Transfer this tab to an active local staff member with manager approval." : "Transfer to another waiter with an active same-outlet shift."))}
                  >
                    <UserRound size={14} />
                    Transfer waiter
                  </button>
                )}
                {localAuthority && (
                  <button type="button" onClick={() => openMerge(tab)} disabled={!canControl(tab) || tabs.filter((row) => row.id !== tab.id && row.status === "open").length === 0}
                    title={!canControl(tab) ? ownerTitle(tab) : "Move all open lines to another tab with independent manager approval."}>
                    Merge into…
                  </button>
                )}
                {localAuthority && (
                  <button
                    type="button"
                    onClick={() => void openRepeat(tab)}
                    disabled={!canControl(tab) || tab._pending_local_add === true}
                    title={!canControl(tab) ? ownerTitle(tab) : (tab._pending_local_add === true ? "A saved line-add needs its outcome checked first." : "Add the most recent confirmed round to this tab again, at today's prices.")}
                  >
                    <Repeat size={14} />
                    Repeat round
                  </button>
                )}
                <button
                  type="button"
                  className="is-primary"
                  onClick={() => resume(tab)}
                  disabled={!canControl(tab)}
                  title={!canControl(tab) ? ownerTitle(tab) : "Resume this tab."}
                >
                  Resume tab →
                </button>
                {settlingTabIds.has(String(tab.id)) && (
                  <p role="status" style={{ margin: "0 0 8px", fontSize: "12px", fontWeight: 800, color: "#8b5a11" }}>
                    Settling on the other till — wait a moment.
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => settle(tab)}
                  disabled={!canControl(tab) || tabSettleValue(tab) === null || settlingTabIds.has(String(tab.id))}
                  title={settlingTabIds.has(String(tab.id)) ? "This tab is being settled on the other till. Wait a moment, then refresh." : (!canControl(tab) ? ownerTitle(tab) : (tabSettleValue(tab) === null ? "No lines to settle. Resume the tab instead." : (tabSettleEstimated(tab) ? "Resume this tab and open payment (uncertified estimate; server prices at replay)." : "Resume this tab and open payment.")))}
                >
                  Settle
                </button>
              </footer>
            </article>
          ))}
          {!sorted.length && localAuthority && tabsReadFailed && (
            <HposEmptyState
              icon={WalletCards}
              title="Open tabs unavailable"
              description="The last local read failed, so this screen cannot confirm that there are no open tabs. Refresh before continuing."
            />
          )}
          {!sorted.length && localAuthority && !tabsReadFailed && scopeMismatchCount > 0 && (
            <HposEmptyState
              icon={WalletCards}
              title="Waiting for current outlet tabs"
              description="The previous scope is no longer displayed. Refresh the current local outlet before treating this list as empty."
            />
          )}
          {!sorted.length && localAuthority && !tabsReadFailed && scopeMismatchCount === 0 && unverifiedTabCount > 0 && (
            <HposEmptyState
              icon={WalletCards}
              title="No tab records could be verified"
              description="The service returned open-tab records that could not be read safely. Do not treat this as an empty list; refresh or ask a manager to reconcile the saved checks."
            />
          )}
          {!sorted.length && (!localAuthority || (!tabsReadFailed && scopeMismatchCount === 0 && unverifiedTabCount === 0)) && (
            <HposEmptyState
              icon={WalletCards}
              title="No open tabs"
              description={
                query
                  ? "Nothing matches this search."
                  : "Held and running tabs will appear here automatically."
              }
            />
          )}
        </section>
      )}

      {splitTab && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section
            className="hpos-service-dialog hpos-service-split-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="split-check-title"
          >
            <button
              type="button"
              className="hpos-service-dialog__close"
              onClick={() => { setSplitApprovalPin(""); setSplitTab(null); }}
              disabled={splitBusy}
              aria-label="Close"
            >
              <X size={18} />
            </button>
            <p className="hpos-eyebrow">Open check control</p>
            <h2 id="split-check-title">
              {localAuthority ? "Move lines from " : "Split "}{splitTab.table_name || splitTab.tab_name || "check"}{localAuthority ? " to a new tab" : " evenly"}
            </h2>
            {localAuthority ? (
              <>
                <p>Select lines to move. The source tab must keep at least one open line. A different authorised manager approves the change.</p>
                {splitLinesLoading ? <p>Loading verified tab lines…</p> : splitLineChoices.map((line) => (
                  <label key={line.id} className="hpos-form-field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input type="checkbox" checked={splitLineIds.includes(line.id)} disabled={splitBusy}
                      onChange={(event) => setSplitLineIds((current) => event.target.checked
                        ? [...current, line.id]
                        : current.filter((id) => id !== line.id))} />
                    <span>{line.name} · {line.quantity} · {currency} {line.total.toFixed(2)}</span>
                  </label>
                ))}
                <label className="hpos-form-field"><span>Name for the new tab (optional)</span>
                  <input value={splitLineLabel} onChange={(event) => setSplitLineLabel(event.target.value.slice(0, 120))} disabled={splitBusy} />
                </label>
                <label className="hpos-form-field"><span>Different manager’s PIN</span>
                  <input type="password" inputMode="numeric" autoComplete="off" value={splitApprovalPin}
                    onChange={(event) => setSplitApprovalPin(event.target.value.replace(/\D/g, "").slice(0, 12))} disabled={splitBusy} />
                </label>
              </>
            ) : (
              <>
                <p>Create equal checks using the single authoritative split operation.</p>
                <label className="hpos-service-split-count">Number of checks
                  <input type="number" min="2" max="10" value={splitCount}
                    onChange={(event) => setSplitCount(Math.min(10, Math.max(2, Number(event.target.value) || 2)))} />
                  <small>{tabValue(splitTab) === null ? "Authoritative total unavailable; refresh before splitting." : `${currency} ${(tabValue(splitTab) / Number(splitCount || 2)).toFixed(2)} per check before rounding`}</small>
                </label>
              </>
            )}
            {splitError && <HposNotice tone="error">{splitError}</HposNotice>}
            {(splitQuarantine || splitPending?.corrupt) && <HposNotice tone="warning">{splitPending?.storageError ? "Local split storage could not be read." : splitQuarantine ? `A damaged local split record was quarantined (${splitQuarantine}).` : "A damaged local split record could not be quarantined."} Outcome not confirmed. Keep the record and ask support to inspect it before posting any correction.</HposNotice>}
            {splitPending?.operationId && (
              <div className="hpos-service-recovery" data-testid="split-recovery-panel">
                <p><strong>Original attempt:</strong> {describeRecoveryEnvelope(splitPending)} · status {splitPending.outcome}{splitPending.lastCode ? ` (${splitPending.lastCode})` : ""}</p>
                <p>Operation {String(splitPending.operationId).slice(0, 8)}… · tab {String(splitTab.id).slice(0, 8)}…{splitPending.lastCheckedAt ? ` · last checked ${new Date(splitPending.lastCheckedAt).toLocaleString()}` : ""}</p>
                {splitPending.outcome === TAB_RECOVERY_OUTCOMES.UNKNOWN && <p>Outcome not confirmed: the split may or may not have committed. Replaying uses the original key and never posts a duplicate.</p>}
                {splitPending.outcome === TAB_RECOVERY_OUTCOMES.REJECTED && <p>The server rejected this attempt, so nothing was posted. A deliberate correction needs a new key.</p>}
                {splitPending.outcome === TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW && <p>This key conflicts with different details. Keep this record and ask support to inspect the original operation before correcting.</p>}
                <div className="hpos-service-dialog__actions">
                  <HposButton onClick={checkSplitStatus} disabled={splitBusy}>Check status</HposButton>
                  <HposButton onClick={replaySplit} disabled={splitBusy}>Retry original</HposButton>
                  {splitPending.outcome === TAB_RECOVERY_OUTCOMES.REJECTED && <HposButton tone="primary" onClick={startCorrectedSplit} disabled={splitBusy}>Start corrected attempt</HposButton>}
                </div>
                <p className="hpos-service-dialog__hint">Status check replays the saved operation under its original key. If the server never received it, this submits it exactly once; if it did, the server returns the stored result without duplicating.</p>
              </div>
            )}
            <footer>
              <HposButton
                onClick={() => { setSplitApprovalPin(""); setSplitTab(null); }}
                disabled={splitBusy}
              >
                Cancel
              </HposButton>
              <HposButton
                tone="primary"
                icon={Scissors}
                onClick={() => runSplit({})}
                disabled={splitBusy || splitLinesLoading || (!localAuthority && tabValue(splitTab) === null)
                  || (localAuthority && (!splitLineIds.length || splitLineIds.length >= splitLineChoices.length || !/^\d{4,12}$/.test(splitApprovalPin)))}
              >
                {splitBusy ? "Splitting…" : "Split checks"}
              </HposButton>
            </footer>
          </section>
        </div>
      )}

      {repeatTab && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="repeat-round-title">
            <button
              type="button"
              className="hpos-service-dialog__close"
              onClick={closeRepeat}
              disabled={repeatBusy}
              aria-label="Close"
            >
              <X size={18} />
            </button>
            <p className="hpos-eyebrow">Open check control</p>
            <h2 id="repeat-round-title">Repeat a round on {repeatTab.table_name || repeatTab.tab_name || "this tab"}</h2>
            {repeatError && <HposNotice tone="error">{repeatError}</HposNotice>}
            {!repeatPreview && !repeatError && <p>Reading the verified tab and its round history…</p>}
            {repeatPreview && (
              <>
                {repeatPreview.mode === "last-round" ? (
                  <p>The most recent confirmed round on this tab is selected below at today’s prices. If a price changed after this preview, nothing is added and you’ll be asked to review again.</p>
                ) : (
                  <p>Choose the lines to repeat. {
                    repeatPreview.reason === "partial-round" ? "The last round was partly changed (a line was cancelled or moved), so it cannot be repeated automatically."
                    : repeatPreview.reason === "ambiguous-round" ? "The latest round cannot be identified unambiguously from the verified history."
                    : repeatPreview.reason === "no-provenance" ? "This tab has no verified round history yet."
                    : repeatPreview.reason === "no-additions" ? "No open line on this tab came from a confirmed round add."
                    : "The verified history does not prove one complete round."
                  }</p>
                )}
                {repeatPreview.items.map((/** @type {any} */ item, index) => (
                  <label key={`${item.tabLineId}:${index}`} className="hpos-form-field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input type="checkbox" checked={repeatSelected.includes(item.tabLineId)} disabled={repeatBusy || !item.selectable}
                      onChange={(event) => setRepeatSelected((current) => event.target.checked
                        ? [...current, item.tabLineId]
                        : current.filter((id) => id !== item.tabLineId))} />
                    <span>
                      {item.name} · ×{item.quantity}
                      {item.expectedUnitPriceCents !== null && ` · ${currency} ${(item.expectedUnitPriceCents / 100).toFixed(2)} each`}
                      {item.priceChanged && " · price changed since the round"}
                      {item.issues.length > 0 && ` · ${item.issues.map((/** @type {string} */ issue) => ({
                        "removed": "product removed",
                        "unavailable": "unavailable",
                        "modifier-removed": "a modifier is no longer offered",
                        "price-unverified": "price unverified",
                        "ambiguous-line": "line history is ambiguous; refresh the tab before repeating",
                        "low-stock": "low on hand"
                      }[issue] || issue)).join(", ")}`}
                    </span>
                  </label>
                ))}
                {!repeatPreview.items.length && <p>This tab has no open lines to repeat.</p>}
                <footer>
                  <HposButton
                    onClick={closeRepeat}
                    disabled={repeatBusy}
                  >
                    Cancel
                  </HposButton>
                  <HposButton
                    tone="primary"
                    icon={Repeat}
                    onClick={() => void confirmRepeat()}
                    disabled={repeatBusy || !repeatSelected.length}
                  >
                    {repeatBusy ? "Adding…" : `Add ${repeatSelected.length} line${repeatSelected.length === 1 ? "" : "s"} to this tab`}
                  </HposButton>
                </footer>
              </>
            )}
          </section>
        </div>
      )}

      {transferTab && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="transfer-waiter-title">
            <button type="button" className="hpos-service-dialog__close" onClick={() => { setTransferApprovalPin(""); setTransferTab(null); }} disabled={transferBusy} aria-label="Close"><X size={18} /></button>
            <h2 id="transfer-waiter-title">{localAuthority ? "Transfer tab to staff" : "Transfer waiter"}</h2>
            <p className="hpos-service-dialog__hint">Tab: {transferTab.table_name || transferTab.tab_name || "Open tab"}. Only its currently assigned waiter (or verified Till operator) can confirm this transfer.</p>
            {transferError && <HposNotice tone="error">{transferError}</HposNotice>}
            {(transferQuarantine || transferPending?.corrupt) && <HposNotice tone="warning">{transferPending?.storageError ? "Local transfer storage could not be read." : transferQuarantine ? `A damaged local transfer record was quarantined (${transferQuarantine}).` : "A damaged local transfer record could not be quarantined."} Outcome not confirmed. Keep the record and ask support to inspect it before posting any correction.</HposNotice>}
            {transferPending?.operationId && (
              <div className="hpos-service-recovery" data-testid="transfer-recovery-panel">
                <p><strong>Original attempt:</strong> {describeRecoveryEnvelope(transferPending)} · status {transferPending.outcome}{transferPending.lastCode ? ` (${transferPending.lastCode})` : ""}</p>
                <p>Operation {String(transferPending.operationId).slice(0, 8)}… · tab {String(transferTab.id).slice(0, 8)}…{transferPending.lastCheckedAt ? ` · last checked ${new Date(transferPending.lastCheckedAt).toLocaleString()}` : ""}</p>
                {transferPending.outcome === TAB_RECOVERY_OUTCOMES.UNKNOWN && <p>Outcome not confirmed: the transfer may or may not have committed. Replaying uses the original key and never posts a duplicate.</p>}
                {transferPending.outcome === TAB_RECOVERY_OUTCOMES.REJECTED && <p>The server rejected this attempt, so nothing was posted. A deliberate correction needs a new key.</p>}
                {transferPending.outcome === TAB_RECOVERY_OUTCOMES.NEEDS_REVIEW && <p>This key conflicts with different details. Keep this record and ask support to inspect the original operation before correcting.</p>}
                <div className="hpos-service-dialog__actions">
                  <HposButton onClick={checkTransferStatus} disabled={transferBusy}>Check status</HposButton>
                  <HposButton onClick={replayTransfer} disabled={transferBusy}>Retry original</HposButton>
                  {transferPending.outcome === TAB_RECOVERY_OUTCOMES.REJECTED && <HposButton tone="primary" onClick={startCorrectedTransfer} disabled={transferBusy || !transferTarget}>Start corrected attempt</HposButton>}
                </div>
                <p className="hpos-service-dialog__hint">Status check replays the saved operation under its original key. If the server never received it, this submits it exactly once; if it did, the server returns the stored result without duplicating.</p>
              </div>
            )}
            <label className="hpos-form-field"><span>{localAuthority ? "Active staff member in this business" : "Active waiter for this outlet"}</span><select value={transferTarget} onChange={(event) => setTransferTarget(event.target.value)} disabled={transferBusy || !transferChoices.length}><option value="">Choose {localAuthority ? "staff member" : "waiter"}</option>{transferChoices.map((row) => <option key={`${row.staff_user_id}:${row.pos_shift_id || row.staff_user_id}`} value={row.staff_user_id}>{row.staff_name || row.staff_user_id}</option>)}</select></label>
            <label className="hpos-form-field"><span>Note (optional)</span><textarea value={transferNotes} onChange={(event) => setTransferNotes(event.target.value.slice(0, 1000))} disabled={transferBusy} maxLength={1000} rows={3} placeholder="Reason or handover note" /></label>
            {localAuthority && <label className="hpos-form-field"><span>Different manager’s PIN</span><input type="password" inputMode="numeric" autoComplete="off" value={transferApprovalPin} onChange={(event) => setTransferApprovalPin(event.target.value.replace(/\D/g, "").slice(0, 12))} disabled={transferBusy} /></label>}
            <div className="hpos-service-dialog__actions"><HposButton onClick={() => { setTransferApprovalPin(""); setTransferTab(null); }} disabled={transferBusy}>Cancel</HposButton><HposButton tone="primary" onClick={() => runTransfer({})} disabled={transferBusy || !transferTarget || (localAuthority && !/^\d{4,12}$/.test(transferApprovalPin))}>{transferBusy ? "Transferring…" : (localAuthority ? "Transfer tab" : "Transfer waiter")}</HposButton></div>
          </section>
        </div>
      )}
      {mergeTab && localAuthority && (
        <div className="hpos-modal-backdrop" role="presentation">
          <section className="hpos-service-dialog" role="dialog" aria-modal="true" aria-labelledby="merge-tab-title">
            <button type="button" className="hpos-service-dialog__close" onClick={() => { setMergeApprovalPin(""); setMergeTab(null); }} disabled={mergeBusy} aria-label="Close"><X size={18} /></button>
            <h2 id="merge-tab-title">Merge open tab</h2>
            <p className="hpos-service-dialog__hint">All open lines from {mergeTab.table_name || mergeTab.tab_name || "the source tab"} move into the selected tab atomically. The source tab closes. A different authorised manager approves.</p>
            {mergeError && <HposNotice tone={mergePending ? "warning" : "error"}>{mergeError}</HposNotice>}
            {mergePending && (
              <div className="hpos-service-recovery">
                <p>Saved operation {String(mergePending.operation_id || "").slice(0, 8)}… · outcome {mergePending.outcome || "unknown"}. The original operation key and both saved tab versions will be reused.</p>
                <div className="hpos-service-dialog__actions">
                  <HposButton onClick={() => runMerge({ retry: true })} disabled={mergeBusy}>Check status / retry original</HposButton>
                </div>
              </div>
            )}
            <label className="hpos-form-field"><span>Tab to keep</span>
              <select value={mergeTarget} onChange={(event) => setMergeTarget(event.target.value)} disabled={mergeBusy || Boolean(mergePending)}>
                <option value="">Choose an open tab</option>
                {tabs.filter((row) => row.id !== mergeTab.id && row.status === "open").map((row) => (
                  <option key={row.id} value={row.id}>{row.table_name || row.tab_name || row.id} · version {row.tab_version ?? row.version}</option>
                ))}
              </select>
            </label>
            <label className="hpos-form-field"><span>{mergePending ? "Manager PIN if local authority requests fresh approval" : "Different manager’s PIN"}</span>
              <input type="password" inputMode="numeric" autoComplete="off" value={mergeApprovalPin}
                onChange={(event) => setMergeApprovalPin(event.target.value.replace(/\D/g, "").slice(0, 12))} disabled={mergeBusy} />
            </label>
            <div className="hpos-service-dialog__actions">
              <HposButton onClick={() => { setMergeApprovalPin(""); setMergeTab(null); }} disabled={mergeBusy}>Cancel</HposButton>
              {!mergePending && <HposButton tone="primary" onClick={() => runMerge()} disabled={mergeBusy || !mergeTarget || !/^\d{4,12}$/.test(mergeApprovalPin)}>{mergeBusy ? "Merging…" : "Merge tabs"}</HposButton>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
