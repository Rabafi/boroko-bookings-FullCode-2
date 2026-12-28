// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  BookOpen,
  Boxes,
  Users,
  UserRound,
  ClipboardCheck,
  BarChart3,
  ReceiptText,
  Monitor,
  Building2,
  Settings,
  ShieldCheck,
  Database,
  CreditCard,
  FileText,
  Wine,
  ChefHat,
  ArrowUpRight,
  ArrowDown,
  LayoutDashboard,
  ClipboardList,
  CheckCircle2,
  Landmark,
  BookCopy,
  Wallet,
  CircleDollarSign,
  FileSpreadsheet,
  PiggyBank,
  Scale,
  Coins,
} from 'lucide-react';
import { useAccess, useAuth, useSettings } from '../../app-context';
import { canAccessCapability } from '../../../../shared/accessControl';
import { isCommercialFeatureIncluded } from '../../../../shared/commercialAccess';
import { BAR_POS_ADDON_CATALOG, getBarAddonDisplayPrice, getBarAddonForFeature } from '../../../../shared/commercialEntitlements';
import { loadCompleteBarList } from '../../../../shared/barLocalPagination.js';
import { buildTodayTasks, classifyTodaySectionError, formatTodayCheckedAt, groupTodayTasks, todayTaskReasonText } from './bar-local/todayTasks.js';
import { loadDailySalesBriefing, loadBriefingWeekdayComparison, loadReviewedBriefingCashDifference } from './bar-local/dailyBriefing.js';
import { briefingPublicationConfirmation, canOfferAccountingPublication, createBriefingPublisher, verifiedBriefingAuthority } from './bar-local/publishedBriefing.js';
import { loadTodayAccountingChecks } from './bar-local/todayAccountingChecks.js';
import { getBarPackageGuideKeys } from './bar-local/barPackageGuide.js';
import { loadTodayTradingStatus } from './bar-local/todayTradingStatus.js';
import BarTodayOverview from './bar-local/BarTodayOverview.jsx';
import { HPOS_LOCAL_RECOVERY_ROUTE, withLocalBarRecoveryItems } from './bar-local/hposRecoveryRoutes.js';
import { loadCurrentDaySalesBriefing } from '../../../../shared/dailySalesBriefing.js';
import { centsToMoney } from './bar-local/tenderMath.js';
import { buildProtectionSnapshot } from './barRecoveryProtection.js';
import { createBarLocalAccountsPayableApi } from '../restaurant-accounting/barLocalAccountsPayableApi.js';
import { formatCommercialMoney } from '../../../../shared/commercialPackages';
import { BAR_BASE_SETUP_STAGE_KEYS, getHposMoreItems } from '../../../../shared/barModeProfile';
import { BarAddonBadge } from './HposUi';
import { isBarOnlyMode } from '../../../../shared/propertyTypes';

const GROUPS = [
  {
    id: 'run',
    label: 'Run service',
    routes: [
      '/restaurant/floor-workspace',
      '/restaurant/kitchen-workspace',
      '/restaurant/menu-production',
      '/restaurant/inventory',
      '/restaurant/team-workspace',
      '/hpos/menu',
      '/hpos/stock',
      '/hpos/team',
      '/hpos/customers',
      '/hpos/growth-tools',
    ],
  },
  {
    id: 'oversight',
    label: 'Money & oversight',
    routes: [
      '/restaurant/finance-close',
      '/hpos/cash',
      '/hpos/reports',
      '/hpos/expenses',
      '/hpos/business-control',
      '/restaurant/outlet-control',
      '/hpos/system-health?tab=audit',
    ],
  },
  {
    id: 'accounting',
    label: 'Restaurant Accounting',
    routes: [
      '/restaurant/chart-of-accounts',
      '/restaurant/general-ledger',
      '/restaurant/accounts-payable',
      '/restaurant/bank-reconciliation',
      '/restaurant/tax-returns',
      '/restaurant/budgets',
      '/restaurant/balance-sheet',
      '/restaurant/payroll',
    ],
  },
  {
    id: 'controls',
    label: 'Standards & guest care',
    routes: [
      '/restaurant/control-workspace',
      '/hpos/control',
    ],
  },
  {
    id: 'admin',
    label: 'Administration & systems',
    routes: [
      '/staff',
      '/pos/customer-display',
      '/pos/bar-display',
      '/settings',
      '/hpos/system-health',
      '/settings?tab=license',
      '/data-management',
    ],
  },
];

const META = {
  '/restaurant/floor-workspace': [
    BookOpen,
    'Tables, reservations and waiting-list flow in one workspace.',
  ],
  '/restaurant/kitchen-workspace': [ChefHat, 'Live tickets, station setup and kitchen timing in one workspace.'],
  '/restaurant/menu-production': [
    BookOpen,
    'Menu items, modifiers, combos, recipes, prep batches and variance.',
  ],
  '/restaurant/inventory': [
    Boxes,
    'Stock control, purchasing, suggestions and expiry in one workspace.',
  ],
  '/restaurant/team-workspace': [Users, 'Shifts, staff performance and tip payouts in one workspace.'],
  '/restaurant/finance-close': [ReceiptText, 'Cash-ups, sales, settlements, customer funds, expenses, tips and day close.'],
  '/restaurant/control-workspace': [ClipboardCheck, 'Checklists, alerts, guest feedback and service policies.'],
  '/staff': [Users, 'Add, reactivate and set access for the staff accounts available to shifts.'],
  '/restaurant/chart-of-accounts': [FileSpreadsheet, 'Configure business-scoped accounts and post dated opening journals.'],
  '/restaurant/general-ledger': [BookOpen, 'Review immutable journals, reversals and event-level POS posting.'],
  '/restaurant/accounts-payable': [Wallet, 'Capture, approve, accrue and pay supplier bills safely.'],
  '/restaurant/bank-reconciliation': [Scale, 'Import statement evidence, approve matches and lock reconciled periods.'],
  '/restaurant/tax-returns': [FileSpreadsheet, 'Prepare, review and record external tax filing evidence.'],
  '/restaurant/budgets': [PiggyBank, 'Maintain an atomic monthly revenue and expense matrix.'],
  '/restaurant/balance-sheet': [Scale, 'Review ledger-derived financial statements and cash flow.'],
  '/restaurant/payroll': [Coins, 'Run private, versioned, maker-checker payroll without claiming payment.'],
  '/hpos/customers': [
    UserRound,
    'Customer accounts, loyalty and service history.',
  ],
  '/hpos/growth-tools': [CreditCard, 'Issue controlled bar vouchers and keep the stored-value liability in the existing POS flow.'],
  '/hpos/business-control': [
    BarChart3,
    'Cross-business owner signals, bar control, labour, promotions and guest flow.',
  ],
  '/restaurant/outlet-control': [
    Building2,
    'Compare authorised outlets, transfer stock, and review outlet contribution.',
  ],
  '/pos/customer-display': [
    Monitor,
    'Open the customer-facing order and total display.',
  ],
  '/pos/bar-display': [Wine, 'Open the live bar preparation board.'],
  '/hpos/control': [ClipboardCheck, 'Run opening, closing, safety and service controls.'],
  '/hpos/stock': [
    Boxes,
    'Fast service stock counts, deliveries and shortages for the shift.',
  ],
  '/hpos/cash': [ReceiptText, 'Open, count and reconcile the cash drawer and staff handovers.'],
  '/hpos/reports': [BarChart3, 'Review sales, tenders, tabs, discounts, voids and receipt history.'],
  '/settings': [Settings, 'Restaurant identity, preferences and integrations.'],
  '/hpos/system-health': [
    ShieldCheck,
    'Sync status, failed work and restaurant/bar diagnostics.',
  ],
  '/settings?tab=license': [
    CreditCard,
    'Package, subscription and feature access.',
  ],
  '/data-management': [Database, 'Import, export and protected data tools.'],
  [HPOS_LOCAL_RECOVERY_ROUTE]: [Database, 'Review local backup status and authorised recovery options.'],
};

const BAR_META = {
  '/hpos/menu': [
    BookOpen,
    'Maintain drinks, bar products, pack sizes, prices and availability.',
  ],
  '/hpos/stock': [
    Boxes,
    'Create bar stock, receive simple deliveries, count bottles and act on shortages.',
  ],
  '/hpos/cash': [ReceiptText, 'Open, count and reconcile the cash drawer and staff handovers.'],
  '/hpos/reports': [BarChart3, 'Review sales, tenders, tabs, discounts, voids and receipt history.'],
  '/staff': [Users, 'Add cashiers, bartenders and managers, assign PINs, outlets and the least access needed.'],
  '/hpos/team': [Users, 'Clock cashiers and bartenders in and keep live shift accountability visible.'],
  '/hpos/system-health?tab=audit': [ShieldCheck, 'Review recent bar sales, cash, stock and staff-access events.'],
  '/restaurant/inventory': [Boxes, 'Run suppliers, purchasing, reorder suggestions, lots, expiry and advanced stock control.'],
  '/restaurant/menu-production': [BookOpen, 'Cost cocktails and prepared portions, record prep and investigate ingredient variance.'],
  '/restaurant/team-workspace': [Users, 'Plan the bar workforce and review attendance and performance evidence.'],
  '/restaurant/chart-of-accounts': [FileSpreadsheet, 'Open the controlled accounting workspace for this bar.'],
  '/restaurant/general-ledger': [BookOpen, 'Review posted journals and the bar ledger without changing history.'],
  '/restaurant/accounts-payable': [Wallet, 'Capture, approve and settle bar supplier bills through controlled steps.'],
  '/restaurant/bank-reconciliation': [Scale, 'Match bar bank activity to recorded money and close reconciled periods.'],
  '/restaurant/tax-returns': [FileSpreadsheet, 'Prepare and retain tax working-paper evidence for the bar.'],
  '/restaurant/budgets': [PiggyBank, 'Plan monthly bar revenue and operating costs.'],
  '/restaurant/balance-sheet': [Scale, 'Review ledger-derived bar financial statements and cash flow.'],
  '/restaurant/payroll': [Coins, 'Prepare private payroll through maker-checker controls.'],
  '/hpos/expenses': [Wallet, 'Capture bar operating expenses and retain their supporting evidence.'],
  '/restaurant/outlet-control': [Building2, 'Compare bar outlets and transfer accountable stock custody.'],
  '/hpos/business-control': [BarChart3, 'Review growth, promotions, drink margin, labour and owner exception signals.'],
  '/hpos/customers': [
    UserRound,
    'Manage customer tabs, loyalty and visit history.',
  ],
  '/hpos/control': [
    ClipboardCheck,
    'Run opening, closing, safety and cash-control checklists, and open the base incident log.',
  ],
  '/multi-outlet-pos': [
    Building2,
    'Compare sales and controls across authorised bar outlets.',
  ],
  '/settings': [
    Settings,
    'Bar identity, sales preferences, devices and integrations.',
  ],
  '/hpos/system-health': [
    ShieldCheck,
    'Sync status, failed work and bar POS diagnostics.',
  ],
};

const BAR_ADDON_VALUE = Object.freeze({
  bar_stock_purchasing_pro: Object.freeze({
    eyebrow: 'Buying & stock cost',
    summary: 'Keep suppliers, purchase orders, controlled deliveries, stock valuation and margin controls together.',
  }),
  bar_accounting_workforce: Object.freeze({
    eyebrow: 'Financial position',
    summary: 'Record supplier finance and operating costs, then use controlled accounting, bank, tax, budget and profit-and-loss workspaces.',
  }),
  bar_growth_multi_outlet: Object.freeze({
    eyebrow: 'Growth',
    summary: 'Add customer accounts, loyalty, promotions, vouchers, owner insight and accountable multi-outlet controls.',
  }),
});

function addonKey(value) {
  if (typeof value === 'string') return value;
  return value?.addon_key || value?.addonKey || value?.key || '';
}

function isAllowed(access, capability) {
  if (!capability) return true;
  return canAccessCapability(access, capability);
}

export default function HposManageHub() {
  const navigate = useNavigate();
  const access = useAccess();
  const { user } = useAuth();
  const { settings } = useSettings();
  const barOnly = isBarOnlyMode(settings);
  // Match the shell/header/readiness authority signal. A local authority mode
  // must never route Manage's setup summary through hosted POS setup IPC just
  // because the user projection has not yet copied its localAuthority flag.
  const localBarAuthority = settings?.authority_mode === 'bar_local' || user?.localAuthority === true;
  const canManagePos = canAccessCapability(access, 'pos.manage');
  // No commercial package key means isCommercialFeatureIncluded() fails
  // closed (commercialAccess.js) and the filtered workspace list is empty
  // for reasons unrelated to role. Distinguish that below.
  const hasCommercialPackageKey = Boolean(String(access?.entitlement?.commercial_package_key || '').trim());
  const refreshEntitlement = access?.refreshEntitlement;
  // Silent self-refresh: no manual bar. Refreshes on open, every 60s while
  // open, and when returning to the tab, so a Command Central package change
  // lands on its own. Failures stay silent here; the global access refresh
  // (App.jsx) owns loud errors.
  const refreshAccess = useCallback(async () => {
    if (!refreshEntitlement) return;
    try {
      await refreshEntitlement({ forceFresh: true });
    } catch {
      /* silent: next interval or reopen retries */
    }
  }, [refreshEntitlement]);
  useEffect(() => {
    refreshAccess();
    const interval = window.setInterval(() => { refreshAccess().catch(() => {}); }, 60_000);
    const handleVisible = () => {
      if (document.visibilityState === 'visible') refreshAccess().catch(() => {});
    };
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [refreshAccess]);
  const [dailyOpening, setDailyOpening] = useState(null);
  const [dailyLoading, setDailyLoading] = useState(canManagePos);
  const [setupComplete, setSetupComplete] = useState(false);
  const [setupSummary, setSetupSummary] = useState({ completed: 0, total: 0 });
  const [setupReadStatus, setSetupReadStatus] = useState(null);
  const activeAddonKeys = useMemo(
    () => new Set((Array.isArray(access?.entitlement?.enterprise_addons) ? access.entitlement.enterprise_addons : []).map(addonKey).filter(Boolean)),
    [access?.entitlement?.enterprise_addons],
  );
  const barAddonSummary = useMemo(
    () => BAR_POS_ADDON_CATALOG.map((addon) => ({
      ...addon,
      ...BAR_ADDON_VALUE[addon.addonKey],
      displayPrice: getBarAddonDisplayPrice(addon),
      enabled: activeAddonKeys.has(addon.addonKey),
    })),
    [activeAddonKeys],
  );
  const guideKeys = getBarPackageGuideKeys(access?.entitlement, {
    isOwner: user?.role === 'owner', canManage: canAccessCapability(access, 'settings.manage'),
  });
  const showBarPackageGuide = barOnly && localBarAuthority && guideKeys.length > 0;
  const items = useMemo(
    () =>
      withLocalBarRecoveryItems(getHposMoreItems(barOnly), barOnly && localBarAuthority).filter((item) => {
        if (!isAllowed(access, item.capability)) return false;
        if (!barOnly || !item.feature) return true;
        return isCommercialFeatureIncluded(
          access?.entitlement?.product_id || 'hospitality-pos',
          access?.entitlement?.commercial_package_key,
          item.feature,
          access?.entitlement?.enterprise_addons || [],
          access?.entitlement,
          access?.entitlement?.lodge_id || null
        );
      }),
    [access, barOnly, localBarAuthority],
  );

  const groups = GROUPS.map((group) => ({
    ...group,
    // Dedupe routes defensively so a repeated route can never emit a
    // duplicate React key within one group.
    items: [...new Set(group.routes)]
      .map((route) => items.find((item) => item.route === (route === '/data-management' && barOnly && localBarAuthority ? HPOS_LOCAL_RECOVERY_ROUTE : route)))
      .filter(Boolean),
  })).filter((group) => group.items.length);

  const loadDailyOpening = useCallback(async () => {
    if (!canManagePos) return;
    setDailyLoading(true);
    try {
      if (localBarAuthority) {
        const progress = await window.api?.barLocal?.refreshReadiness?.();
        const businessId = String(settings?.business_id || settings?.id || settings?.lodge_id || user?.business_id || '');
        const outletId = String(settings?.outlet_id || user?.outlet_id || '');
        const valid = progress && typeof progress === 'object' && !Array.isArray(progress)
          && typeof progress.ready === 'boolean'
          && Number.isSafeInteger(progress.authority_epoch) && progress.authority_epoch > 0
          && progress.business_id === businessId && Boolean(businessId)
          && progress.outlet_id === outletId && Boolean(outletId)
          && typeof progress.authority_id === 'string'
          && typeof progress.schema_version === 'string' && progress.schema_version.length > 0
          && Number.isSafeInteger(progress.commit_sequence) && progress.commit_sequence >= 0
          && Array.isArray(progress.blockers) && progress.blockers.every((blocker) => typeof blocker === 'string')
          && progress.ready === (progress.blockers.length === 0)
          && progress.cloud_export === 'integration_disabled';
        if (!valid) throw new Error('The local Bar service returned incomplete readiness evidence for this business and outlet.');
        setDailyOpening(null);
        setSetupReadStatus({ source: 'local_bar_readiness', complete: false, online: true, rows: [], ready: progress.ready, blockers: progress.blockers });
        setSetupSummary({ completed: 0, total: BAR_BASE_SETUP_STAGE_KEYS.length });
        // A core readiness response cannot certify each stage, especially
        // hardware, cash-up or a completed first shift. Keep Manage available
        // and let the original readiness route present each stage separately.
        setSetupComplete(false);
        return;
      }
      const [rows, progress, hardware] = await Promise.all([
        barOnly ? Promise.resolve([]) : window.api?.pos?.getChecklists?.() || [],
        (async () => {
          const readWithStatus = window.api?.pos?.getSetupProgressWithReadStatus;
          if (typeof readWithStatus === 'function') return readWithStatus();
          const legacyRows = await window.api?.pos?.getSetupProgress?.();
          return {
            source: 'legacy',
            complete: false,
            online: null,
            rows: Array.isArray(legacyRows) ? legacyRows : [],
            error: 'This desktop build cannot verify setup evidence freshness. Update the POS and reconnect before relying on readiness.'
          };
        })(),
        barOnly ? window.api?.pos?.getHardwareSettings?.() || {} : Promise.resolve(null),
      ]);
      const today = new Date().toLocaleDateString('en-CA');
      const opening = (Array.isArray(rows) ? rows : []).find((row) =>
        String(row.checklist_type || row.type || '') === 'daily_opening' &&
        new Date(row.checklist_date || row.created_at || 0).toLocaleDateString('en-CA') === today,
      ) || null;
      setDailyOpening(opening);
      const status = progress && typeof progress === 'object' && !Array.isArray(progress)
        ? { source: 'unavailable', complete: false, online: null, rows: [], error: 'Setup evidence could not be verified.', ...progress }
        : { source: 'legacy', complete: false, online: null, rows: Array.isArray(progress) ? progress : [], error: 'Setup evidence freshness could not be verified.' };
      setSetupReadStatus(status);
      const stages = Array.isArray(status.rows) ? status.rows : [];
      const requiredKeys = barOnly ? BAR_BASE_SETUP_STAGE_KEYS : stages.map((stage) => stage?.stage_key).filter(Boolean);
      const hardwareVerified = hardware?.hardware_last_test_success === true && Boolean(hardware?.hardware_last_test_at);
      const completedCount = requiredKeys.filter((key) => {
        if (barOnly && key === 'receipt_hardware') return hardwareVerified;
        return stages.find((stage) => stage?.stage_key === key)?.detected === true;
      }).length;
      setSetupSummary({ completed: completedCount, total: requiredKeys.length });
      setSetupComplete(status.complete === true && requiredKeys.length > 0 && completedCount === requiredKeys.length);
    } catch (loadError) {
      setDailyOpening(null);
      setSetupReadStatus({ source: 'unavailable', complete: false, online: null, rows: [], error: localBarAuthority
        ? 'Local Bar readiness could not be verified. Check the local service and refresh.'
        : (loadError?.message || 'Setup evidence could not be verified.') });
      setSetupSummary({ completed: 0, total: (barOnly || localBarAuthority) ? BAR_BASE_SETUP_STAGE_KEYS.length : 0 });
      setSetupComplete(false);
    }
    finally { setDailyLoading(false); }
  }, [barOnly, canManagePos, localBarAuthority, settings?.business_id, settings?.id, settings?.lodge_id, settings?.outlet_id, user?.business_id, user?.outlet_id]);

  useEffect(() => { loadDailyOpening(); }, [loadDailyOpening]);

  // Today (W14a): verified local reads only, per-section failure isolation.
  const todayScopeKey=[localBarAuthority?'local':'hosted',String(settings?.lodge_id||settings?.id||''),String(settings?.outlet_id||''),String(settings?.device_id||''),String(settings?.cash_model||''),String(user?.id||''),String(user?.role||''),canAccessCapability(access,'pos.view')?'pos':'',canAccessCapability(access,'inventory.view')?'stock':'',canAccessCapability(access,'pos.cashup')?'cashup':'',canAccessCapability(access,'pos.reports')?'reports':'',canAccessCapability(access,'staff.manage')&&access?.entitlement?.enterprise_addons?.includes?.('bar_accounting_workforce')?'attendance':'',canAccessCapability(access,'accounting.manage')?'accounting':'',canAccessCapability(access,'backup.manage')&&canAccessCapability(access,'system.health')?'protection':''].join('|');
  const [storedTodaySnapshot,setTodaySnapshot]=useState(null);
  const todaySnapshot=storedTodaySnapshot?.scope===todayScopeKey?storedTodaySnapshot:null;
  const [briefing,setBriefing]=useState(null);
  const [briefingOpen,setBriefingOpen]=useState(false);
  const [publishedBriefing,setPublishedBriefing]=useState(null);
  const [publicationNotice,setPublicationNotice]=useState('');
  const [publicationBusy,setPublicationBusy]=useState(false);
  const [publicationRevision,setPublicationRevision]=useState(0);
  const [accountingPublication,setAccountingPublication]=useState(null);
  const [accountingConsent,setAccountingConsent]=useState(false);
  const briefingGeneration=useRef(0);
  const canReadBriefing=canAccessCapability(access,'pos.reports');
  const canReadBriefingCash=canAccessCapability(access,'pos.cashup');
  const canReadExpenseBriefing=canAccessCapability(access,'accounting.read');
  const briefingScope=JSON.stringify([localBarAuthority,settings?.lodge_id||settings?.id,settings?.outlet_id,user?.id,user?.role,canReadBriefing,canReadExpenseBriefing,canReadBriefingCash]);
  const [currentSales,setCurrentSales]=useState(null);
  const currentSalesGeneration=useRef(0);
  const loadCurrentSales=useCallback(async()=>{
    const generation=++currentSalesGeneration.current;
    if(!localBarAuthority||!canReadBriefing||!window.api?.barLocal){setCurrentSales({scope:briefingScope,state:'denied'});return}
    setCurrentSales({scope:briefingScope,state:'loading'});
    try{
      const value=await loadCurrentDaySalesBriefing((n,f)=>window.api.barLocal.query(n,f),{
        businessId:String(settings?.lodge_id||settings?.id||''),outletId:String(settings?.outlet_id||''),actorStaffId:String(user?.id||'')
      },()=>generation===currentSalesGeneration.current);
      if(generation===currentSalesGeneration.current)setCurrentSales({scope:briefingScope,state:'ok',value});
    }catch{if(generation===currentSalesGeneration.current)setCurrentSales({scope:briefingScope,state:'failed'})}
  },[localBarAuthority,canReadBriefing,briefingScope,settings?.lodge_id,settings?.id,settings?.outlet_id,user?.id]);
  useEffect(()=>{void loadCurrentSales();return()=>{currentSalesGeneration.current++}},[loadCurrentSales]);
  const loadBriefing=useCallback(async()=>{
    const generation=++briefingGeneration.current;
    if(!localBarAuthority||!window.api?.barLocal||!canReadBriefing){setBriefing(null);return}
    try{
      const expected={businessId:String(settings?.lodge_id||settings?.id||''),outletId:String(settings?.outlet_id||''),actorStaffId:String(user?.id||'')};
      const value=typeof window.api.barLocal.dailyBriefing==='function'
        ?await window.api.barLocal.dailyBriefing()
        :await loadDailySalesBriefing((n,f)=>window.api.barLocal.query(n,f),expected,()=>generation===briefingGeneration.current);
      if(value?.scope?.business_id!==expected.businessId||value?.scope?.outlet_id!==expected.outletId
        ||value?.scope?.actor_staff_id!==expected.actorStaffId)throw new Error('The briefing session changed.');
      if(generation===briefingGeneration.current){
        setBriefing({scope:briefingScope,state:'ok',value,comparison:value.comparison??null});
        if(canReadBriefingCash){
          void loadReviewedBriefingCashDifference((n,f)=>window.api.barLocal.query(n,f),value,()=>generation===briefingGeneration.current)
            .then(cashDifference=>{if(generation===briefingGeneration.current&&cashDifference)setBriefing(s=>s?.scope===briefingScope&&s.state==='ok'?{...s,cashDifference}:s)})
            .catch(()=>{/* Cash review is optional and must not hide sales. */});
        }
        if(!Object.prototype.hasOwnProperty.call(value,'comparison')){
          void loadBriefingWeekdayComparison((n,f)=>window.api.barLocal.query(n,f),value,()=>generation===briefingGeneration.current)
            .then(comparison=>{if(generation===briefingGeneration.current&&comparison)setBriefing(s=>s?.scope===briefingScope&&s.state==='ok'?{...s,comparison}:s)})
            .catch(()=>{/* Optional historical coverage is unavailable. */});
        }
      }
    }catch(e){if(generation===briefingGeneration.current)setBriefing({scope:briefingScope,state:'failed'})}
  },[localBarAuthority,canReadBriefing,canReadBriefingCash,settings?.lodge_id,settings?.id,settings?.outlet_id,user?.id,user?.role,briefingScope]);
  useEffect(()=>{if(briefingOpen)void loadBriefing();return()=>{briefingGeneration.current+=1}},[loadBriefing,briefingOpen]);
  const canPublishBriefing=localBarAuthority&&user?.role==='owner'&&canAccessCapability(access,'settings.manage')&&canReadBriefing;
  useEffect(()=>{
    let current=true;
    setAccountingPublication(null);setAccountingConsent(false);
    if(canPublishBriefing&&briefingOpen&&window.api?.barLocal&&access?.entitlement?.enterprise_addons?.includes('bar_accounting_workforce')){
      const scope={business_id:settings?.lodge_id||settings?.id,outlet_id:settings?.outlet_id,
        authority_id:settings?.authority_id,authority_epoch:settings?.authority_epoch};
      void window.api.barLocal.refreshReadiness().then(readiness=>{
        if(current&&canOfferAccountingPublication(readiness,scope,access))setAccountingPublication(briefingScope);
      }).catch(()=>{/* Accounting remains unavailable until scope and schema are verified. */});
    }
    return()=>{current=false};
  },[canPublishBriefing,briefingOpen,briefingScope,access,settings?.authority_id,settings?.authority_epoch,settings?.lodge_id,settings?.id,settings?.outlet_id]);
  useEffect(()=>{
    let current=true;
    setPublishedBriefing(null);
    if(canReadBriefing&&briefing?.scope===briefingScope&&briefing.state==='ok'&&window.api?.barLocal){
      const day=briefing.value.businessDate;
      void Promise.all([window.api.barLocal.query('briefing.snapshot',{business_date:day}),window.api.barLocal.getStatus()]).then(([result,status])=>{
        const authority=verifiedBriefingAuthority(status,briefing.value.scope);
        if(current&&result?.complete===true&&result.scope?.business_id===briefing.value.scope.business_id
          &&result.scope?.outlet_id===briefing.value.scope.outlet_id&&result.scope?.actor_staff_id===briefing.value.scope.actor_staff_id
          &&authority?.business_id===result.scope.business_id&&authority?.active_outlet_id===result.scope.outlet_id
          &&result.data?.authority_id===authority.authority_id&&result.data?.authority_epoch===authority.authority_epoch
          &&result.data?.business_date===day)setPublishedBriefing({scope:briefingScope,snapshot:result.data});
      }).catch(()=>{/* A published snapshot is optional. */});
    }
    return()=>{current=false};
  },[briefing,briefingScope,canReadBriefing,publicationRevision]);
  useEffect(()=>{setPublicationNotice('')},[briefingScope]);
  const publishBriefing=async()=>{
    if(!canPublishBriefing||publicationBusy||briefing?.scope!==briefingScope||briefing.state!=='ok')return;
    const generation=briefingGeneration.current;
    setPublicationBusy(true);setPublicationNotice('');
    try{
      const status=await window.api.barLocal.getStatus();
      const authority=verifiedBriefingAuthority(status,briefing.value.scope);
      if(!authority||generation!==briefingGeneration.current)throw new Error('The local owner session changed. Refresh the briefing.');
      const publisher=createBriefingPublisher(window.api.barLocal,{businessId:authority.business_id,outletId:authority.active_outlet_id,
        staffId:briefing.value.scope.actor_staff_id,authorityId:authority.authority_id,epoch:authority.authority_epoch},localStorage);
      const pending=publisher.pending();
      const day=pending?.payload?.business_date||briefing.value.businessDate;
      const dates=briefing.comparison?.days?.map(d=>d.date)||[];
      const includeAccounting=accountingPublication===briefingScope&&accountingConsent;
      if(!window.confirm(briefingPublicationConfirmation(pending,day,dates.length,includeAccounting)))return;
      if(pending)await publisher.retry();else await publisher.publish(day,dates,{accountingConsent:includeAccounting});
      if(generation!==briefingGeneration.current)return;
      setPublicationNotice('Summary committed to the local Cloud Sync queue. Phone access depends on successful delivery.');
      setPublicationRevision(n=>n+1);
    }catch(e){setPublicationNotice(e?.message||'Publication could not be confirmed. Retry the saved operation.');}
    finally{setPublicationBusy(false);}
  };
  const [todayLoading,setTodayLoading]=useState(false);
  const [todayShowAll,setTodayShowAll]=useState({});
  const loadToday=useCallback(async()=>{
    // Generation fence (audit §3): every load bumps the generation and
    // pins the expected scope (authority/business/outlet/operator +
    // effective cashup/accounting access). A delayed old-actor response
    // can neither publish nor clear the newer load's state. The store
    // lives on globalThis because this surface mounts once per window.
    const todayFence=globalThis.__hposTodayFence??={generation:0,scopeKey:'',hasPublished:false};
    const todayGeneration=++todayFence.generation;
    if(todayFence.scopeKey!==todayScopeKey){todayFence.scopeKey=todayScopeKey;if(todayFence.hasPublished)setTodaySnapshot(null)}
    if(!localBarAuthority||!window.api?.barLocal){setTodaySnapshot(null);setTodayLoading(false);return}
    setTodayLoading(true);
    const bridge=window.api.barLocal;
    const sections={};
    const collect=async(name,fn)=>{try{sections[name]={state:'ok',value:await fn()}}catch(e){sections[name]={state:classifyTodaySectionError(e),message:String(e?.message||'').slice(0,160)}}};
    await Promise.all([
      collect('trading',()=>loadTodayTradingStatus(bridge,{
        businessId:String(settings?.lodge_id||settings?.id||''),outletId:String(settings?.outlet_id||''),actorId:String(user?.id||''),deviceId:String(settings?.device_id||'')
      },{canViewPos:canAccessCapability(access,'pos.view'),canViewStaff:canAccessCapability(access,'pos.cashup'),sharedDrawer:settings?.cash_model==='shared_drawer',
        actorName:user?.name||user?.email||'',canViewAttendance:canAccessCapability(access,'staff.manage')&&Array.isArray(access?.entitlement?.enterprise_addons)&&access.entitlement.enterprise_addons.includes('bar_accounting_workforce')})),
      collect('intents',async()=>{if(typeof bridge.getOpenIntents!=='function')throw new Error('unavailable');const rows=await bridge.getOpenIntents();if(!Array.isArray(rows))throw new Error('invalid');return rows}),
      collect('tabs',()=>loadCompleteBarList((n,f)=>bridge.query(n,f),'tabs.list',{status:'open'})),
      collect('lowStock',()=>loadCompleteBarList((n,f)=>bridge.query(n,f),'stock.list',{low_only:true})),
      (async()=>{
        if(!canAccessCapability(access,'backup.manage')||!canAccessCapability(access,'system.health')){sections.protection={state:'denied'};return}
        await collect('protection',async()=>{
          const [backupEnvelope,recoveryEnvelope]=await Promise.all([bridge.adminBackups(),bridge.adminRecoveryStatus()]);
          const backup=backupEnvelope?.data||backupEnvelope;
          const recovery=(recoveryEnvelope?.data||recoveryEnvelope)?.recovery;
          if(!Array.isArray(backup?.packages)||!Array.isArray(recovery?.packages))throw new Error('Incomplete local protection evidence');
          return buildProtectionSnapshot({statusState:'verified',status:recovery,backupState:'verified',backup}).nextAction;
        });
      })(),
      (async()=>{
        if(!canAccessCapability(access,'pos.cashup')){sections.cashups={state:'denied'};return}
        await collect('cashups',()=>loadCompleteBarList((n,f)=>bridge.query(n,f),'cashup.pending',{}));
      })(),
      (async()=>{
        if(!canAccessCapability(access,'accounting.manage')){sections.bills={state:'denied'};return}
        await collect('bills',async()=>{
          const api=createBarLocalAccountsPayableApi(bridge,{businessId:String(settings?.lodge_id||settings?.id||''),outletId:String(settings?.outlet_id||''),staffId:String(user?.id||'')});
          const loaded=await api.load();
          return loaded.summary;
        });
      })(),
      (async()=>{
        if(!canAccessCapability(access,'accounting.manage')){sections.accountingChecks={state:'denied'};return}
        await collect('accountingChecks',()=>loadTodayAccountingChecks((n,f)=>bridge.query(n,f),{
          businessId:String(settings?.lodge_id||settings?.id||''),outletId:String(settings?.outlet_id||''),actorStaffId:String(user?.id||'')
        }));
      })(),
    ]);
    if(todayGeneration!==todayFence.generation) return;
    todayFence.hasPublished=true;
    setTodaySnapshot({scope:todayScopeKey,sections,asOf:new Date().toISOString()});
    setTodayLoading(false);
  },[localBarAuthority,access,settings?.lodge_id,settings?.id,settings?.outlet_id,settings?.device_id,settings?.cash_model,user?.id,todayScopeKey]);
  useEffect(()=>{void loadToday()},[loadToday]);
  const todayTasks=useMemo(()=>buildTodayTasks({
    now:Date.now(),
    unresolvedIntents:todaySnapshot?.sections?.intents?.state==='ok'?todaySnapshot.sections.intents.value:[],
    openTabs:todaySnapshot?.sections?.tabs?.state==='ok'?todaySnapshot.sections.tabs.value:[],
    lowStockCount:todaySnapshot?.sections?.lowStock?.state==='ok'?todaySnapshot.sections.lowStock.value.length:0,
    cashupPendingCount:todaySnapshot?.sections?.cashups?.state==='ok'?todaySnapshot.sections.cashups.value.length:0,
    billsSummary:todaySnapshot?.sections?.bills?.state==='ok'?todaySnapshot.sections.bills.value:null,
    accountingChecks:todaySnapshot?.sections?.accountingChecks?.state==='ok'?todaySnapshot.sections.accountingChecks.value:null,
    protectionIssue:todaySnapshot?.sections?.protection?.state==='ok'?{label:todaySnapshot.sections.protection.value.label,reasonCode:todaySnapshot.sections.protection.value.kind}:null,
  }),[todaySnapshot]);
  const criticalTodayTasks=useMemo(()=>todayTasks.filter(t=>t.kind==='unresolved-payment'),[todayTasks]);
  const ordinaryTodayTasks=useMemo(()=>todayTasks.filter(t=>t.kind!=='unresolved-payment'),[todayTasks]);
  const todayGroups=useMemo(()=>groupTodayTasks(ordinaryTodayTasks,3),[ordinaryTodayTasks]);
  const TODAY_ROUTES={ 'till-recovery':'/hpos/pos', 'low-stock':'/hpos/stock', 'open-tabs':'/hpos/checks', cashups:'/hpos/cash', 'due-bills':'/restaurant/accounts-payable', 'local-protection':'/hpos/system-health?tab=recovery', bank:'/restaurant/bank-reconciliation',payroll:'/restaurant/payroll',documents:'/restaurant/accounts-payable',close:'/restaurant/balance-sheet' };
  const TODAY_LABELS={ 'before-opening':'Before opening', 'during-shift':'During shift', 'before-close':'Before close' };
  const TODAY_ACCOUNTING_LABELS={'bank-review':'Bank reconciliation checks','documents-review':'Draft supplier documents','payroll-review':'Unfinished payroll runs','close-review':'Journal close checks'};
  const TODAY_SECTION_LABELS={intents:'unresolved payments',tabs:'open tabs',lowStock:'low stock',bills:'supplier bills',cashups:'cash-up reviews',protection:'local protection',accountingChecks:'accounting checks'};
  const taskTitle=(task)=>task.kind==='protection-review'?task.label:task.kind==='unresolved-payment'?'Unresolved payment — check previous result':task.kind==='old-tab'?'Tab open over 3 hours':task.kind==='open-tabs'?'Open tabs remain':task.kind==='low-stock'?'Products below reorder level':task.kind==='due-bills'?'Supplier bills due':task.kind==='overdue-bills'?'Supplier bills overdue':task.kind==='cashup-review'?'Cash-ups awaiting review':TODAY_ACCOUNTING_LABELS[task.kind]||task.kind;
  const taskRoute=(task)=>task.actionKey==='close'?`${TODAY_ROUTES.close}?closePeriod=${encodeURIComponent(task.entityRef)}`:TODAY_ROUTES[task.actionKey]||'/hpos/pos';
  const trading=todaySnapshot?.sections?.trading?.state==='ok'?todaySnapshot.sections.trading.value:null;
  const nextTodayTask=[...todayTasks].sort((a,b)=>a.urgency-b.urgency)[0];
  const recommended=nextTodayTask?{label:taskTitle(nextTodayTask),reason:todayTaskReasonText(nextTodayTask),button:'Review',run:()=>navigate(taskRoute(nextTodayTask))}
    :trading?.shift?.state==='ok'?{label:trading.shift.value==='open'?'Continue selling':'Open your Till shift',button:trading.shift.value==='open'?'Open Sell':'Open My Shift',run:()=>navigate(trading.shift.value==='open'?'/hpos/pos':'/hpos/my-shift')}:null;
  const refreshToday=()=>{void loadToday();void loadCurrentSales();if(briefingOpen)void loadBriefing()};
  const todaySectionNotes=(stage)=>{
    const names=stage==='during-shift'?['intents','tabs','lowStock','bills','accountingChecks']:stage==='before-close'?['cashups']:['protection'];
    const denied=[];const failed=[];
    for(const name of names){const section=todaySnapshot?.sections?.[name];const s=section?.state;if(s==='denied')denied.push(TODAY_SECTION_LABELS[name]);else if(s==='failed'||(name==='accountingChecks'&&s==='ok'&&Object.values(section.value.groups).some(v=>v===null)))failed.push(TODAY_SECTION_LABELS[name])}
    return {denied,failed};
  };

  return (
    <div className="hpos-manage-hub">
      <header className={`hpos-manage-heading${localBarAuthority ? ' is-local-bar' : ''}`}>
        <div>
          <p>Manager workspace</p>
          <h1>{localBarAuthority ? 'Manage Bar' : `Run the ${barOnly ? 'bar' : 'restaurant'} beyond the till`}</h1>
          {!localBarAuthority && <span>Open the right control desk quickly. Tools remain filtered by your role and package.</span>}
          {showBarPackageGuide && (
            <button
              type="button"
              className="hpos-manage-guide-teaser"
              onClick={() => document.getElementById('bar-package-guide')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            >
              Need purchases &amp; P&amp;L? See add-ons below <ArrowDown size={12} />
            </button>
          )}
        </div>
        {!localBarAuthority && <div className="hpos-manage-heading-stat"><LayoutDashboard size={20} /><span><strong>{items.length}</strong> available workspaces</span></div>}
      </header>

      {canManagePos && !dailyLoading && (!localBarAuthority || setupReadStatus?.ready !== true) && (setupComplete ? (
        <section className="hpos-manage-readiness is-ready" aria-label="Setup completion">
          <span><CheckCircle2 size={20} /></span>
          <div><strong>{barOnly ? 'Bar setup readiness complete' : 'Restaurant setup readiness complete'}</strong><small>{setupSummary.completed} of {setupSummary.total || '—'} evidence stages detected. The readiness board can be reopened from the setup route if a manager needs to review the proof.</small></div>
        </section>
      ) : (
        <button type="button" className="hpos-manage-setup-link" onClick={() => navigate('/hpos/setup-readiness')}><ClipboardCheck size={18} /><span><strong>{localBarAuthority ? 'Bar setup readiness' : setupReadStatus?.complete === true ? (barOnly ? 'Bar setup readiness' : 'Restaurant setup readiness') : 'Setup readiness unavailable'}</strong><small>{localBarAuthority && setupReadStatus?.source === 'local_bar_readiness'
          ? (setupReadStatus.blockers?.includes('empty_catalogue')
            ? 'Local Bar service is connected. Add the first product before trading; device and cash-up proof are checked separately.'
            : setupReadStatus.ready === true
              ? 'Local Bar service reports trade readiness. Device, cash-up and commissioning proof remain separate.'
              : `Local Bar service is connected; trade readiness has blockers: ${(setupReadStatus.blockers || []).join(', ')}.`)
          : setupReadStatus?.complete === true
            ? `${setupSummary.completed} of ${setupSummary.total || '—'} evidence stages complete. ${barOnly ? 'Finish the focused staff, product, stock, payment and cash-control checks before the first live sale.' : 'Track the evidence-based launch controls that remain before a financially safe go-live.'}`
            : `${setupReadStatus?.error || 'Authoritative setup evidence is not available.'} Reconnect and refresh before relying on readiness.`}</small></span><ArrowUpRight size={17} /></button>
      ))}

      {canManagePos && !barOnly && !dailyLoading && (
        <section className={`hpos-manage-readiness ${dailyOpening?.status === 'completed' ? 'is-ready' : ''}`}>
          <span>{dailyOpening?.status === 'completed' ? <CheckCircle2 size={20} /> : <ClipboardList size={20} />}</span>
          <div><strong>{dailyOpening?.status === 'completed' ? 'Today’s opening checklist is complete' : dailyOpening ? 'Today’s opening checklist needs attention' : 'Today’s opening checklist has not been started'}</strong><small>{dailyOpening?.status === 'completed' ? 'Daily service readiness is recorded for this venue.' : 'Open the control board before service starts to create or finish the opening routine.'}</small></div>
          <button type="button" onClick={() => navigate('/hpos/control')}>{dailyOpening?.status === 'completed' ? 'Review' : 'Open checks'}</button>
        </section>
      )}

      {localBarAuthority&&<section className="hpos-manage-group" aria-label="Today">
        <BarTodayOverview sales={currentSales?.scope===briefingScope?currentSales:null} trading={trading}
          sharedDrawer={settings?.cash_model==='shared_drawer'} recommended={recommended} onRefresh={refreshToday} refreshing={todayLoading}
          onReviewSales={canReadBriefing&&currentSales?.scope===briefingScope&&currentSales.state==='ok'?()=>navigate(`/hpos/reports?briefingDate=${encodeURIComponent(currentSales.value.businessDate)}`):null}/>
        {criticalTodayTasks.length>1&&<div aria-label="Unresolved payments">
          <h3>Unresolved payments</h3>
          {criticalTodayTasks.map(task=><button key={task.id} type="button" className="hpos-manage-setup-link" onClick={()=>navigate('/hpos/pos')}>
            <span><strong>Unresolved payment — check previous result</strong><small>{todayTaskReasonText(task)}</small></span><ArrowUpRight size={17}/>
          </button>)}
        </div>}
        {canReadBriefing&&<details className="bar-today-details" onToggle={event=>setBriefingOpen(event.currentTarget.open)}><summary>Previous-day briefing</summary>
        {briefing?.scope===briefingScope&&briefing.state==='ok'&&(()=>{
          const b=briefing.value;
          const amount=(cents)=>`${b.currency} ${centsToMoney(cents)}`;
          return <div className="bar-previous-briefing"><div>
            <strong>Sales briefing · {b.businessDate}</strong>
            <small>Recorded sales after returns {amount(b.amounts.net_recorded_sales)} · {b.count} completed sale(s)</small>
            <small>Returns {amount(b.amounts.returns)} · Tax {amount(b.amounts.tax)} · Tips {amount(b.amounts.tips)}</small>
            <small>Average completed sale {b.averageCents===null?'Unavailable':amount(b.averageCents)}. Recorded totals include tax and tips.</small>
            {canReadBriefingCash&&<small>Reviewed cash difference {briefing.cashDifference
              ?`${amount(briefing.cashDifference.differenceCents)} · ${briefing.cashDifference.count} reviewed count(s)`
              :'Unavailable until all counts are independently reviewed.'}</small>}
            {briefing.comparison?<details className="text-sm">
              <summary>Four comparable weekdays · Median {amount(briefing.comparison.medianCents)}</summary>
              <small>{briefing.comparison.deltaCents===0?'No change':`${amount(Math.abs(briefing.comparison.deltaCents))} ${briefing.comparison.deltaCents<0?'below':'above'} median`}
                {briefing.comparison.percentBps!==null&&` · ${(Math.abs(briefing.comparison.percentBps)/100).toFixed(2)}%`}. Median rounded to the nearest cent. Closed-shift windows match. Opening hours are not recorded here.</small>
              {briefing.comparison.days.map(day=><button key={day.date} type="button" className="block underline"
                onClick={()=>navigate(`/hpos/reports?briefingDate=${encodeURIComponent(day.date)}`)}>{day.date} · {amount(day.netCents)}</button>)}
            </details>:<small>Weekday comparison unavailable without four verified comparable days and an unchanged reporting setup.</small>}
            {canReadExpenseBriefing&&Array.isArray(briefing.value.expenses)&&briefing.value.expenses.length===0&&
              <small>No posted expense account changes were found across the comparable weekdays.</small>}
            {canReadExpenseBriefing&&briefing.value.expenses?.length>0&&<details className="text-sm">
              <summary>Posted expense documents · Largest account changes</summary>
              <small className="block">Compares posting dates with the four matching weekdays. Payroll, COGS and manual journals are excluded.</small>
              {briefing.value.expenses.map(account=><div key={account.code} className="mt-2">
                <strong className="block">{account.code} · {account.name}{!account.active && ' · Inactive account'}</strong>
                <small className="block">Posted {amount(account.currentCents)} · Four-day mean {amount(account.meanCents)} · Change {amount(account.deltaCents)}
                  {account.percentBps!==null&&` (${account.percentBps<0?'−':'+'}${(Math.abs(account.percentBps)/100).toFixed(2)}%)`}</small>
                {account.sources.slice(0,6).map(source=><button key={source.journalId} type="button" className="block underline"
                  onClick={()=>navigate(`/restaurant/general-ledger?briefingDate=${encodeURIComponent(source.date)}&account=${encodeURIComponent(account.code)}&journal=${encodeURIComponent(source.journalId)}`)}>
                  {source.date} · {amount(source.amountCents)} · Review journal {source.journalId.slice(0,8)}
                </button>)}
                {account.sources.length>6&&<small>{account.sources.length} source postings. Open the ledger to review additional records.</small>}
              </div>)}
            </details>}
            {canReadExpenseBriefing&&(briefing.value.grossProfit?<details className="text-sm">
              <summary>Posted POS gross profit · {amount(briefing.value.grossProfit.currentProfit)}</summary>
              {(()=>{const p=briefing.value.grossProfit;return <>
                <small>Revenue after returns, excluding tax and tips {amount(p.currentRevenue)} · Posted COGS {amount(p.currentCost)}</small>
                <small>Four matching weekdays, average gross profit {amount(p.baselineProfit)}. Revenue change {amount(p.revenueDelta)} less cost change {amount(p.costDelta)} gives profit change {amount(p.profitDelta)}.</small>
                <small>Weekday totals are rounded to the nearest cent. Product breakdowns allocate rounding cents by largest remainder. Price and product mix contributions are unavailable.</small>
                {p.productBreakdown ? <details>
                  <summary>Reconciled product changes</summary>
                  {p.productBreakdown.slice(0,10).map(row=><small key={row.id} className="block">
                    {row.name} · Revenue {amount(row.revenue)} · Posted cost {amount(row.cost)} · Profit change {amount(row.change)}
                  </small>)}
                  {p.productBreakdown.length>10&&<small>Showing the ten lowest changes of {p.productBreakdown.length} products.</small>}
                </details>:<small>Product changes unavailable without complete direct-sale cost attribution.</small>}
                {p.days.map(day=><div key={day.date}><strong>{day.date}</strong>
                  {day.journals.slice(0,6).map(j=><button key={j.id} type="button" className="block underline"
                    onClick={()=>navigate(`/restaurant/general-ledger?briefingDate=${encodeURIComponent(day.date)}&account=${encodeURIComponent(j.account)}&journal=${encodeURIComponent(j.id)}`)}>Review journal {j.id.slice(0,8)}</button>)}
                  {day.journals.length>6&&<small>{day.journals.length} postings. Open the ledger for the remaining records.</small>}
                </div>)}
              </>})()}
            </details>:<small>Posted POS gross profit unavailable without complete reconciled revenue and cost postings.</small>)}
            <small>Local report checked {formatTodayCheckedAt(b.asOf,Date.now(),b.timezone)||'at the last refresh'} · {b.timezone}</small>
            {publishedBriefing?.scope===briefingScope&&<details className="text-sm">
              <summary>Published owner summary · Revision {publishedBriefing.snapshot.revision}</summary>
              {(()=>{const s=publishedBriefing.snapshot;const money=c=>`${s.currency} ${centsToMoney(c)}`;return <>
                <small>{s.business_date} · {s.timezone} · Published {s.published_at}</small>
                <small>{money(s.amounts.net_recorded_sales)} net recorded sales · {s.count} completed sales</small>
                <small>Returns {money(s.amounts.returns)} · Tax {money(s.amounts.tax)} · Tips {money(s.amounts.tips)}</small>
                <small>Average completed sale {s.average_cents===null?'Unavailable':money(s.average_cents)}</small>
                {s.comparison&&<small>Four comparable weekdays · Median {money(s.comparison.medianCents)} · Change {money(s.comparison.deltaCents)}</small>}
                {s.version===2?<small>Expenses {s.coverage?.expense?money(s.expense.expense_total_cents):'Unavailable'} · Gross profit {s.coverage?.profit?money(s.profit.gross_profit_cents):'Unavailable'}</small>:<small>Expenses and profit are excluded.</small>}
                <small>Phone access depends on successful Cloud Sync delivery.</small>
              </>})()}
            </details>}
            {canPublishBriefing&&<small>Publish a verified summary to the approved owner view through Cloud Sync.</small>}
            {canPublishBriefing&&accountingPublication===briefingScope&&<label><input type="checkbox" checked={accountingConsent} onChange={e=>setAccountingConsent(e.target.checked)} /> Include verified expense and profit figures</label>}
            {publicationNotice&&<small role="status">{publicationNotice}</small>}
          </div><div><button type="button" onClick={()=>navigate(`/hpos/reports?briefingDate=${encodeURIComponent(b.businessDate)}`)}>Review sales</button>
            {canPublishBriefing&&<button type="button" disabled={publicationBusy} onClick={()=>void publishBriefing()}>{publicationBusy?'Checking…':'Publish owner summary'}</button>}</div></div>;
        })()}
        {briefing?.scope===briefingScope&&briefing.state==='failed'&&<p className="text-sm text-slate-500">Previous-day briefing unavailable. <button type="button" className="underline" onClick={()=>void loadBriefing()}>Retry</button></p>}
        </details>}
        <details className="bar-today-details"><summary>Other priorities</summary>
        {todayLoading&&!todaySnapshot?<p className="text-sm text-slate-500">Checking today’s work…</p>:todaySnapshot&&(()=>{
          const stages=['before-opening','during-shift','before-close'];
          const notesByStage=Object.fromEntries(stages.map((s)=>[s,todaySectionNotes(s)]));
          const visibleStages=stages.filter((s)=>ordinaryTodayTasks.some((t)=>t.stage===s)||notesByStage[s].denied.length>0||notesByStage[s].failed.length>0);
          const footer=<p className="text-xs text-slate-500">Checked {formatTodayCheckedAt(todaySnapshot.asOf,Date.now())||'time unavailable'} · <button type="button" className="font-bold underline" onClick={()=>{void loadToday();void loadBriefing()}}>Refresh</button></p>;
          if(visibleStages.length===0)return <>{criticalTodayTasks.length===0&&<p className="text-sm text-slate-600 flex items-center gap-2"><CheckCircle2 size={16} /> Today’s checks are clear — nothing needs attention right now.</p>}{footer}</>;
          return <>{visibleStages.map((stage)=>(
            <div key={stage}>
              <h3>{TODAY_LABELS[stage]}</h3>
              {notesByStage[stage].denied.length>0&&<p className="text-sm text-slate-500">Not available here: {notesByStage[stage].denied.join(', ')} (package or role).</p>}
              {notesByStage[stage].failed.length>0&&<p className="text-sm font-semibold text-[#8b3027]">Couldn’t check: {notesByStage[stage].failed.join(', ')}. Refresh to retry.</p>}
              {(todayShowAll[stage]?ordinaryTodayTasks.filter(t=>t.stage===stage):todayGroups[stage].visible).map(task=>(
                <button key={task.id} type="button" className="hpos-manage-setup-link" onClick={()=>navigate(task.actionKey==='close'?`${TODAY_ROUTES.close}?closePeriod=${encodeURIComponent(task.entityRef)}`:TODAY_ROUTES[task.actionKey]||'/hpos/pos')}>
                  <span><strong>{task.kind==='protection-review'?task.label:task.kind==='unresolved-payment'?'Unresolved payment — check previous result':task.kind==='old-tab'?'Tab open over 3 hours':task.kind==='open-tabs'?`${todaySnapshot.sections.tabs?.value?.length||0} open tab(s) remain`:task.kind==='low-stock'?'Products below reorder level':task.kind==='due-bills'?'Supplier bills due':task.kind==='overdue-bills'?'Supplier bills overdue':task.kind==='cashup-review'?'Cash-ups awaiting review':TODAY_ACCOUNTING_LABELS[task.kind]||task.kind}</strong><small>{todayTaskReasonText(task)}</small></span>
                  <ArrowUpRight size={17} />
                </button>
              ))}
              {!todayShowAll[stage]&&todayGroups[stage].overflow>0&&<button type="button" className="text-sm font-bold underline" onClick={()=>setTodayShowAll(s=>({...s,[stage]:true}))}>View all ({todayGroups[stage].overflow} more)</button>}
              {todayShowAll[stage]&&ordinaryTodayTasks.filter(t=>t.stage===stage).length>todayGroups[stage].visible.length&&<button type="button" className="text-sm font-bold underline" onClick={()=>setTodayShowAll(s=>({...s,[stage]:false}))}>Show fewer</button>}
            </div>
          ))}{footer}</>;
        })()}
        </details>
      </section>}

      {groups.map((group) => (
        <section key={group.id} className="hpos-manage-group">
          <h2>{barOnly ? ({ run: 'Bar setup', oversight: 'Money & sales', accounting: 'Accounting & payroll', controls: 'Bar standards', admin: 'Devices & administration' }[group.id] || group.label) : group.label}</h2>
          <div className="hpos-manage-grid">
            {group.items.map((item) => {
              const [Icon = Settings, description = 'Open this workspace.'] =
                (barOnly ? BAR_META[item.route] : null) ||
                META[item.route] ||
                [];
              const owningAddon = barOnly && item.feature ? getBarAddonForFeature(item.feature) : null;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => navigate(item.route)}
                >
                  <span className="hpos-manage-icon">
                    <Icon size={20} />
                  </span>
                  <span>
                    <strong>{item.label}</strong>
                    {owningAddon && (
                      <BarAddonBadge addonName={owningAddon.displayName} featureKey={item.feature} />
                    )}
                    <small>{description}</small>
                  </span>
                  <ArrowUpRight className="hpos-manage-arrow" size={17} />
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {showBarPackageGuide && (
        <section className="hpos-bar-package-guide" aria-labelledby="bar-package-guide-title" id="bar-package-guide">
          <div className="hpos-bar-package-guide__heading">
            <div>
              <p>Plan your next control</p>
              <h2 id="bar-package-guide-title">Turn sales and stock into a fuller financial picture</h2>
              <span>Bar POS records sales, simple deliveries and physical counts. It does not create supplier bills, purchase history, cost-of-sales reporting or a profit-and-loss statement on its own.</span>
            </div>
            <button type="button" className="hpos-bar-package-guide__review" onClick={() => navigate('/settings?tab=license')}>
              Review package <ArrowUpRight size={16} />
            </button>
          </div>

          <div className="hpos-bar-package-guide__path">
            <CheckCircle2 size={17} />
            <span>Review available options in Subscription &amp; Access. Reviewing this page does not change access.</span>
          </div>

          <div className="hpos-bar-package-guide__cards">
            {barAddonSummary.filter(addon => guideKeys.includes(addon.addonKey)).map((addon) => (
              <article key={addon.addonKey} className={addon.enabled ? 'is-enabled' : ''}>
                <div className="hpos-bar-package-guide__card-topline">
                  <span>{addon.eyebrow}</span>
                  <em>{addon.enabled ? 'Enabled' : 'Optional add-on'}</em>
                </div>
                <h3>{addon.displayName}</h3>
                <p>{addon.summary}</p>
                <strong>{addon.displayPrice ? `${formatCommercialMoney(addon.displayPrice.amount)}/year` : 'Price unavailable'}</strong>
                <button
                  type="button"
                  className="hpos-bar-package-guide__card-cta"
                  onClick={() => navigate(`/settings?tab=license&feature=${encodeURIComponent(addon.addonKey)}`)}
                >
                  {addon.enabled ? 'View in Subscription' : 'Request this add-on'} <ArrowUpRight size={13} />
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      {items.length === 0 && (
        <div className="hpos-manage-empty" role="status">
          {barOnly && !hasCommercialPackageKey ? (
            <>
              <strong>Activating your Bar package…</strong>
              <span>Your workspaces are empty because no Bar package is attached to this device yet. If Command Central just activated it, wait a moment or reopen Manage — access refreshes on its own.</span>
            </>
          ) : (
            'Your role does not include manager workspaces.'
          )}
        </div>
      )}
    </div>
  );
}
