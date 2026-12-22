import { Component, useEffect, useRef, useState, lazy, Suspense, createContext, useContext, useMemo } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router'
import { Bell, Download, Moon, RefreshCw, Sun, X } from 'lucide-react'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { FeaturesProvider, useFeatures } from './contexts/FeaturesContext'
import { InboxProvider, useInbox } from './contexts/InboxContext'
import { getSubscriptionPlan, normalizeSubscriptionPlan } from '@shared/subscriptionPlans'
import { supabase } from './lib/supabase'
import BottomNav from './components/BottomNav'
import BarLocalProjectionBoundary from './components/BarLocalProjectionBoundary'
import { flushOfflineQueue, getQueueStatus } from './lib/api'
import { dismissPwaNotification, getNotificationSettings, getPwaQueueHealth, getRuntimeMeta, getUnreadOperationalNotificationCount, listPwaNotifications, markPwaNotificationRead, publishPwaHealth, subscribeRuntimeEvent } from './lib/runtime'
import { shortDateTime } from './lib/format'
import { normalizeSupportMessages, supportMessageSide, supportSenderMeta, supportSenderName } from '@shared/supportThreads'
import { playNotificationSound, vibratePulse } from './lib/notificationSound'
import { serviceWorkerUrl, shortBuildId } from './lib/buildInfo'
import {
  applyAppUpdate,
  checkForAppUpdate,
  getAppUpdateSnapshot,
  markServiceWorkerUpdateAvailable,
  setServiceWorkerRegistration,
  subscribeToAppUpdate
} from './lib/appUpdate'


import Login from './pages/Login'
import ResetPassword from './pages/ResetPassword'
import { getPwaAuthenticatedShellConfig, isPwaRouteAllowed, isRestaurantProductFamily } from './lib/productShell'
import { getPwaProductLogo } from './lib/productLogos'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Rooms = lazy(() => import('./pages/Rooms'))
const Bookings = lazy(() => import('./pages/Bookings'))
const Reports = lazy(() => import('./pages/Reports'))
const Performance = lazy(() => import('./pages/Performance'))
const Alerts = lazy(() => import('./pages/Alerts'))
const Money = lazy(() => import('./pages/Money'))
const More = lazy(() => import('./pages/More'))
const Quotations = lazy(() => import('./pages/Quotations'))
const Invoices = lazy(() => import('./pages/Invoices'))
const Expenses = lazy(() => import('./pages/Expenses'))
const Audit = lazy(() => import('./pages/Audit'))
const Guests = lazy(() => import('./pages/Guests'))
const Staff = lazy(() => import('./pages/Staff'))
const Conference = lazy(() => import('./pages/Conference'))
const DayUse = lazy(() => import('./pages/DayUse'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Control = lazy(() => import('./pages/Control'))
const PosSales = lazy(() => import('./pages/PosSales'))
const RestaurantOwner = lazy(() => import('./pages/RestaurantOwner'))
const BarOwnerProjection = lazy(() => import('./components/BarOwnerProjection'))
const HotelFrontDesk = lazy(() => import('./pages/HotelFrontDesk'))
const HotelFolios = lazy(() => import('./pages/HotelFolios'))
const PropertyOperations = lazy(() => import('./pages/PropertyOperations'))
const RestaurantOperations = lazy(() => import('./pages/RestaurantOperations'))
const HotelStayWorkflow = lazy(() => import('./pages/HotelStayWorkflow'))
const HotelNightAudit = lazy(() => import('./pages/HotelNightAudit'))
const RestaurantFloorKitchen = lazy(() => import('./pages/RestaurantFloorKitchen'))
const RestaurantMenu = lazy(() => import('./pages/RestaurantMenu'))
const Prepayments = lazy(() => import('./pages/Prepayments'))
const HotelRevenue = lazy(() => import('./pages/HotelRevenue'))
const RoomSupplies = lazy(() => import('./pages/RoomSupplies'))

/** @typedef {{title: string, message?: string, tone?: 'success'|'queued'|'error', duration?: number}} ToastInput */
/** @typedef {{id: string, title: string, message: string, tone: 'success'|'queued'|'error'}} ToastNotification */
/** @typedef {{showToast: (toast: ToastInput) => void}} ToastContextValue */
/** @typedef {{id: string, title: string, message: string}} BroadcastBanner */
/** @typedef {Record<string, unknown> & {sentAt?: string|null, updatedAt?: string|null, requestBody?: string|null, deskResponse?: string|null, requestStatus?: string|null, requestCategory?: string|null, requestId?: string|null, messages?: unknown}} PwaNotificationMeta */
/** @typedef {{id: string, sourceKey: string, title: string, message: string, tone: string, category: string, href: string|null, meta: PwaNotificationMeta|null, createdAt: string, updatedAt: string, readAt: string|null, lodgeId?: unknown}} PwaNotification */
/** @typedef {{latest?: PwaNotification, isNew?: boolean, frontDeskUpdated?: boolean}} PwaNotificationEvent */
/** @typedef {{urgentOnly?: boolean, frontDeskReplies?: boolean, sound?: boolean, vibration?: boolean}} NotificationPreferences */
/** @typedef {Event & {prompt: () => Promise<unknown>}} BeforeInstallPromptEvent */
/** @typedef {{active: boolean, startX: number, startY: number, swiped: boolean, pointerId: number|null, offsetX?: number}} NotificationGesture */
/** @typedef {{updatedAt?: string}} LastSyncExpectedView */
/** @typedef {{id: unknown, current_stock: unknown, reorder_level: unknown}} InventoryStockExpectedView */
/** Expected message property view only; notification message values remain unvalidated. */
/** @typedef {Record<string, unknown> | (Function & Record<string, unknown>)} LastSupportMessageView */

const ToastContext = createContext(/** @type {ToastContextValue} */ ({ showToast: () => {} }))

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[300px]">
      <div className="w-8 h-8 border-2 border-[#174c3a] border-t-transparent rounded-full animate-spin" />
    </div>
  )
}

/** @type {ServiceWorkerRegistration|null} */
let swRegistration = null
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    // An installed shell opens locally. Explicit update checks remain in More.
    // Registration is needed once to provision a new device.
    navigator.serviceWorker.getRegistration()
      .then(existing => existing || navigator.serviceWorker.register(serviceWorkerUrl(), { updateViaCache: 'none' }))
      .then((registration) => {
        swRegistration = registration
        setServiceWorkerRegistration(registration)

        const notifyUpdate = (worker = registration.waiting) => {
          markServiceWorkerUpdateAvailable(registration, worker)
          window.dispatchEvent(new CustomEvent('boroko:pwa-update-ready', { detail: { registration } }))
        }

        if (registration.waiting && navigator.serviceWorker.controller) notifyUpdate()
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing
          if (!worker) return
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              notifyUpdate(worker)
            }
          })
        })
      })
      .catch(() => {})
  })

  let reloadingForUpdate = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadingForUpdate) return
    reloadingForUpdate = true
    window.location.reload()
  })
}

/** @param {string} base64String */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  return Uint8Array.from([...rawData].map((char) => char.charCodeAt(0)))
}

/** @param {NonNullable<ReturnType<typeof useAuth>['user']>} user */
async function subscribeToPush(user) {
  try {
    if (!swRegistration || !import.meta.env.VITE_VAPID_PUBLIC_KEY) return
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') return
    const subscription = await swRegistration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(import.meta.env.VITE_VAPID_PUBLIC_KEY)
    })
    // The subscription is produced by the VAPID-backed subscribe call above.
    // This expected JSON view adds no runtime guard; missing keys still fail
    // through these direct reads into the existing best-effort catch.
    const json = /** @type {PushSubscriptionJSON & {keys: {p256dh: string, auth: string}}} */ (subscription.toJSON())
    await supabase.from('push_subscriptions').upsert({
      lodge_id: user.lodge_id,
      user_id: user.id,
      endpoint: json.endpoint,
      p256dh: json.keys.p256dh,
      auth: json.keys.auth
    }, { onConflict: 'lodge_id,endpoint' })
  } catch {
    // Best-effort only.
  }
}

/** @param {NonNullable<ReturnType<typeof useAuth>['user']>} user */
async function unsubscribeFromPush(user) {
  try {
    if (!swRegistration) return
    const subscription = await swRegistration.pushManager.getSubscription()
    if (!subscription) return
    await supabase.from('push_subscriptions').delete().eq('lodge_id', user.lodge_id).eq('endpoint', subscription.endpoint)
    await subscription.unsubscribe()
  } catch {
    // Best-effort only.
  }
}

/** @returns {[boolean, import('react').Dispatch<import('react').SetStateAction<boolean>>]} */
function useDarkMode() {
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('boroko_pwa_theme')
      if (saved) return saved === 'dark'
      return !window.matchMedia?.('(prefers-color-scheme: light)').matches
    } catch {
      return true
    }
  })

  useEffect(() => {
    document.documentElement.classList.toggle('light-mode', !dark)
    document.documentElement.classList.toggle('dark-mode', dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#174c3a' : '#f8f4ed')
    document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute('content', dark ? 'black-translucent' : 'default')
    try {
      localStorage.setItem('boroko_pwa_theme', dark ? 'dark' : 'light')
    } catch {
      // Theme still applies for the current session when storage is restricted.
    }
  }, [dark])

  return [dark, setDark]
}

function BroadcastBanners() {
  const [banners, setBanners] = useState(/** @type {BroadcastBanner[]} */ ([]))

  useEffect(() => {
    let interval
    async function load() {
      const dismissed = /** @type {unknown[]} */ (JSON.parse(sessionStorage.getItem('boroko_pwa_dismissed_broadcasts') || '[]'))
      const now = new Date().toISOString()
      const { data } = await supabase
        .from('broadcasts')
        .select('id, title, message')
        .eq('is_active', true)
        .or(`expires_at.is.null,expires_at.gt.${now}`)
      // The query selects these exact columns. This describes expected rows;
      // it does not validate data returned by Supabase.
      const rows = /** @type {BroadcastBanner[]|null} */ (data)
      if (rows) setBanners(rows.filter((item) => !dismissed.includes(item.id)))
    }
    load()
    interval = setInterval(() => {
      if (document.visibilityState !== 'hidden') load()
    }, 15 * 60 * 1000)
    return () => clearInterval(interval)
  }, [])

  if (banners.length === 0) return null

  return (
    <div className="flex flex-col gap-1 px-3 pt-2">
      {banners.map((banner) => (
        <div key={banner.id} className="flex items-start gap-2 bg-green-900/80 border border-green-700 rounded-lg px-3 py-2 text-sm">
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-green-200 truncate">{banner.title}</p>
            <p className="text-green-300 text-xs mt-0.5">{banner.message}</p>
          </div>
          <button
            onClick={() => {
              const dismissed = JSON.parse(sessionStorage.getItem('boroko_pwa_dismissed_broadcasts') || '[]')
              sessionStorage.setItem('boroko_pwa_dismissed_broadcasts', JSON.stringify([...dismissed, banner.id]))
              setBanners((current) => current.filter((item) => item.id !== banner.id))
            }}
            className="text-green-400 hover:text-white shrink-0 mt-0.5"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}

function PwaLifecyclePrompts() {
  const [installPrompt, setInstallPrompt] = useState(/** @type {BeforeInstallPromptEvent | null} */ (null))
  const [updateState, setUpdateState] = useState(() => getAppUpdateSnapshot())
  const [dismissedInstall, setDismissedInstall] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    const unsubscribeUpdateState = subscribeToAppUpdate(setUpdateState)
    /** @param {Event} event */
    const handleInstallPrompt = (event) => {
      event.preventDefault()
      // `beforeinstallprompt` is a browser-specific event with `prompt()`;
      // the event is not transformed or validated here.
      setInstallPrompt(/** @type {BeforeInstallPromptEvent} */ (event))
      setDismissedInstall(false)
    }
    const handleInstalled = () => {
      setInstallPrompt(null)
      setDismissedInstall(true)
    }
    window.addEventListener('beforeinstallprompt', handleInstallPrompt)
    window.addEventListener('appinstalled', handleInstalled)
    return () => {
      unsubscribeUpdateState?.()
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt)
      window.removeEventListener('appinstalled', handleInstalled)
    }
  }, [])

  const install = async () => {
    if (!installPrompt) return
    await installPrompt.prompt()
    setInstallPrompt(null)
  }

  const update = () => {
    if (!applyAppUpdate()) {
      void checkForAppUpdate()
      return
    }
    setRefreshing(true)
  }

  if (!installPrompt && updateState.phase !== 'available') return null

  return (
    <div className="mx-3 mt-2 space-y-2">
      {updateState.phase === 'available' && (
        <div className="rounded-2xl border border-emerald-900 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-100">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">New build ready</p>
              <p className="mt-1 text-xs text-emerald-200/80">
                v{updateState.version} · build {shortBuildId(updateState.buildId)} is ready. Refresh Tsa Bonno Manager to use it.
              </p>
            </div>
            <button
              type="button"
              onClick={update}
              disabled={refreshing}
              className="shrink-0 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-70"
            >
              {refreshing ? 'Updating' : 'Update'}
            </button>
          </div>
        </div>
      )}
      {installPrompt && !dismissedInstall && (
        <div className="rounded-2xl border border-blue-900 bg-blue-950/40 px-4 py-3 text-sm text-blue-100">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="font-semibold">Install Tsa Bonno Manager</p>
              <p className="mt-1 text-xs text-blue-200/80">Add it to this device for faster opening and offline access.</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => setDismissedInstall(true)} className="rounded-xl bg-white/5 p-2 text-blue-200">
                <X size={15} />
              </button>
              <button
                type="button"
                onClick={install}
                className="rounded-xl bg-blue-600 p-2 text-white"
                title="Install"
              >
                <Download size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function SyncBanner() {
  const { user } = useAuth()
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  // A well-formed offline queue is an array, so its length is numeric. The
  // runtime intentionally leaves persisted queue JSON unvalidated.
  /** @type {[number, import('react').Dispatch<import('react').SetStateAction<number>>]} */
  const [queueCount, setQueueCount] = useState(() => user?.lodge_id ? /** @type {number} */ (getQueueStatus(user.lodge_id).count) : 0)
  const [unresolvedCount, setUnresolvedCount] = useState(() => {
    try {
      const health = user?.lodge_id ? getPwaQueueHealth(user.lodge_id) : null
      return (health?.blockedCount || 0) + (health?.deadLetterCount || 0)
    } catch {
      return 0
    }
  })
  const [syncing, setSyncing] = useState(false)

  useEffect(() => {
    if (!user?.lodge_id) return undefined

    const refresh = () => {
      setOnline(navigator.onLine)
      setQueueCount(/** @type {number} */ (getQueueStatus(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id).count))
      try {
        const health = getPwaQueueHealth(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id)
        setUnresolvedCount((health?.blockedCount || 0) + (health?.deadLetterCount || 0))
      } catch {
        // Health is best effort; the count above is the source of truth.
      }
    }

    const pushQueue = async () => {
      refresh()
      setSyncing(true)
      await flushOfflineQueue(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id).catch(() => {})
      setSyncing(false)
      refresh()
    }

    window.addEventListener('online', pushQueue)
    window.addEventListener('offline', refresh)
    const unsubscribe = subscribeRuntimeEvent('boroko:pwa-queue', refresh)
    refresh()
    // Startup flush: the app can open already online with a waiting queue
    // from a previous offline session. Push once on mount.
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      pushQueue()
    }

    return () => {
      window.removeEventListener('online', pushQueue)
      window.removeEventListener('offline', refresh)
      unsubscribe?.()
    }
  }, [user?.lodge_id])

  if (online && queueCount === 0 && !syncing) return null

  return (
    <div className={`mx-3 mt-2 rounded-2xl px-4 py-3 text-sm ${online ? 'bg-blue-950/40 border border-blue-900 text-blue-200' : 'bg-amber-950/40 border border-amber-900 text-amber-200'}`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-semibold">{online ? 'Sync in progress' : 'Offline mode'}</p>
          <p className="text-xs mt-1 opacity-80">
            {online
              ? `${syncing ? 'Pushing' : 'Ready to push'} ${queueCount} queued change${queueCount === 1 ? '' : 's'}`
              : `${queueCount} change${queueCount === 1 ? '' : 's'} waiting to sync when the internet returns`}
            {unresolvedCount > 0 ? ` · ${unresolvedCount} need${unresolvedCount === 1 ? 's' : ''} review in Support inbox` : ''}
          </p>
        </div>
        {online && queueCount > 0 && (
          <RefreshCw size={16} className={syncing ? 'animate-spin' : ''} />
        )}
      </div>
    </div>
  )
}

/** @param {{side?: 'desk'|'manager', label: string, meta?: string|null, time?: string|null, children: import('react').ReactNode, muted?: boolean}} props */
function ConversationBubble({ side = 'desk', label, meta, time, children, muted = false }) {
  const isManager = side === 'manager'
  return (
    <div className={`flex ${isManager ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[86%] rounded-2xl px-4 py-3 ${isManager ? 'rounded-br-md bg-emerald-700 text-white' : muted ? 'rounded-bl-md bg-gray-900 text-gray-400 border border-gray-800' : 'rounded-bl-md bg-sky-950/35 text-sky-50 border border-sky-900/60'}`}>
        <div className="mb-1 flex items-center justify-between gap-3">
          <p className={`text-[11px] font-semibold uppercase tracking-[0.16em] ${isManager ? 'text-emerald-100' : muted ? 'text-gray-500' : 'text-sky-300'}`}>{label}</p>
          {time && <span className="text-[10px] opacity-70">{shortDateTime(time)}</span>}
        </div>
        {meta && <p className={`mb-1 text-[10px] ${isManager ? 'text-emerald-100/75' : muted ? 'text-gray-500' : 'text-sky-200/75'}`}>{meta}</p>}
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{children}</p>
      </div>
    </div>
  )
}

/** @param {{item: PwaNotification|null, onClose: () => void, onClear: (item: PwaNotification) => void}} props */
function NotificationDetailSheet({ item, onClose, onClear }) {
  if (!item) return null

  /** @param {unknown} value */
  const prettify = (value) => String(value || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .trim() || 'general'
  const sentAt = item.meta?.sentAt || item.createdAt || null
  const updatedAt = item.meta?.updatedAt || item.updatedAt || null
  const requestBody = item.meta?.requestBody || item.message || ''
  const deskResponse = item.meta?.deskResponse || ''
  const requestStatus = prettify(item.meta?.requestStatus || (item.category === 'frontDeskRequest' ? 'open' : 'info'))
  const requestCategory = prettify(item.meta?.requestCategory || item.category || 'general')
  const isFrontDeskThread = Boolean(item.meta?.requestBody || item.meta?.deskResponse || item.category === 'frontDeskRequest')
  const threadMessages = isFrontDeskThread
    ? normalizeSupportMessages({
      id: item.meta?.requestId || item.id,
      lodge_id: item.lodgeId,
      description: requestBody,
      admin_notes: deskResponse,
      messages: item.meta?.messages,
      created_at: sentAt,
      updated_at: updatedAt
    })
    : []
  const relatedHref = item.href || (isFrontDeskThread ? '/control' : '')

  // Support-message IDs are strings in normal rows; this type-only key view
  // keeps an unexpected runtime value unchanged instead of coercing it.
  return (
    <div className="fixed inset-0 z-[80] flex items-end bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-h-[88vh] overflow-y-auto overscroll-contain rounded-t-[28px] border border-white/10 bg-gray-950 px-4 pb-8 pt-4 shadow-[0_-24px_90px_rgba(0,0,0,0.45)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-gray-700" />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-emerald-300">{isFrontDeskThread ? 'Request thread' : 'Notification'}</p>
            <h2 className="mt-1 text-lg font-bold text-white">{item.title}</h2>
            <p className="mt-1 text-xs text-gray-400">{requestCategory} • {requestStatus}</p>
          </div>
          <button onClick={onClose} className="rounded-full bg-white/5 p-2 text-gray-300">
            <X size={18} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {threadMessages.length > 0 ? (
            threadMessages.map((message) => (
              <ConversationBubble
                key={/** @type {string | number} */ (message.id)}
                side={supportMessageSide(message)}
                label={supportSenderName(message)}
                meta={supportSenderMeta(message)}
                time={/** @type {string | null | undefined} */ (message.created_at)}
              >
                {message.body}
              </ConversationBubble>
            ))
          ) : (
            <ConversationBubble side="desk" label="Front desk" muted>
              Waiting for front desk to reply or update the request status.
            </ConversationBubble>
          )}

          {item.message && item.message !== requestBody && (
            <div className="rounded-2xl border border-gray-800 bg-gray-900 px-4 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-400">Summary</p>
              <p className="mt-2 whitespace-pre-wrap text-sm text-gray-200">{item.message}</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-gray-800 bg-gray-900 px-4 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-400">Sent</p>
              <p className="mt-1 text-sm text-white">{sentAt ? shortDateTime(sentAt) : 'Just now'}</p>
            </div>
            <div className="rounded-2xl border border-gray-800 bg-gray-900 px-4 py-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gray-400">Updated</p>
              <p className="mt-1 text-sm text-white">{updatedAt ? shortDateTime(updatedAt) : 'Waiting'}</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {relatedHref && (
              <button
                type="button"
                onClick={() => {
                  window.location.hash = `#${relatedHref}`
                  onClose()
                }}
                className="rounded-2xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white"
              >
                {isFrontDeskThread ? 'Open Inbox' : 'Open related screen'}
              </button>
            )}
            <button
              type="button"
              onClick={() => onClear(item)}
              className="rounded-2xl border border-red-900/60 bg-red-950/40 px-4 py-2 text-sm font-semibold text-red-200"
            >
              Clear from inbox
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** @param {{item: PwaNotification, onOpen: (item: PwaNotification) => void, onClear: (item: PwaNotification) => void}} props */
function NotificationCard({ item, onOpen, onClear }) {
  const [dragX, setDragX] = useState(0)
  const gestureRef = useRef(/** @type {NotificationGesture} */ ({ active: false, startX: 0, startY: 0, swiped: false, pointerId: null }))
  const isRead = Boolean(item.readAt)
  const toneClasses = item.tone === 'error'
    ? 'border-red-900 bg-red-950/45 text-red-100'
    : item.tone === 'warn'
      ? 'border-amber-900 bg-amber-950/45 text-amber-100'
      : 'border-blue-900 bg-blue-950/45 text-blue-100'

  /** @param {import('react').PointerEvent<HTMLButtonElement>} event */
  const handlePointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    gestureRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      swiped: false,
      pointerId: event.pointerId,
      offsetX: 0
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  /** @param {import('react').PointerEvent<HTMLButtonElement>} event */
  const handlePointerMove = (event) => {
    if (!gestureRef.current.active) return
    const deltaX = event.clientX - gestureRef.current.startX
    const deltaY = event.clientY - gestureRef.current.startY
    if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 12) {
      gestureRef.current.active = false
      gestureRef.current.offsetX = 0
      setDragX(0)
      return
    }
    if (deltaX < 0) {
      const next = Math.max(deltaX, -120)
      gestureRef.current.offsetX = next
      setDragX(next)
    } else {
      const next = Math.min(deltaX * 0.15, 24)
      gestureRef.current.offsetX = next
      setDragX(next)
    }
  }

  const finishGesture = () => {
    if (!gestureRef.current.active) {
      setDragX(0)
      return
    }
    const shouldDismiss = Number(gestureRef.current.offsetX || dragX || 0) <= -88
    gestureRef.current.active = false
    gestureRef.current.swiped = shouldDismiss
    gestureRef.current.offsetX = 0
    setDragX(0)
    if (shouldDismiss) {
      onClear(item)
    }
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        if (gestureRef.current.swiped) {
          gestureRef.current.swiped = false
          event.preventDefault()
          return
        }
        onOpen(item)
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishGesture}
      onPointerCancel={finishGesture}
      style={{
        transform: `translateX(${dragX}px)`,
        touchAction: 'pan-y'
      }}
      className={`w-full rounded-2xl border px-4 py-3 text-left shadow-sm transition-transform duration-150 ${toneClasses} ${isRead ? 'opacity-80' : 'shadow-lg'}`}
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 rounded-xl bg-white/10 p-2">
          <Bell size={15} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold">{item.title}</p>
            <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] ${isRead ? 'bg-white/10 text-white/70' : 'bg-white/15 text-white'}`}>
              {isRead ? 'Read' : 'New'}
            </span>
          </div>
          {item.message ? <p className="mt-1 text-xs opacity-90">{item.message}</p> : null}
          <div className="mt-2 flex items-center justify-between gap-3 text-[11px] font-medium uppercase tracking-[0.16em] opacity-70">
            <span>Tap to open</span>
            <span>Swipe left to clear</span>
          </div>
        </div>
      </div>
    </button>
  )
}

/** @param {{notificationCount: number, setNotificationCount: import('react').Dispatch<import('react').SetStateAction<number>>}} props */
function NotificationCenter({ notificationCount, setNotificationCount }) {
  const { user } = useAuth()
  // AuthenticatedApp is reachable only after AppShell has confirmed the session.
  const authenticatedUser = /** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)
  const { showToast } = useToast()
  const [notifications, setNotifications] = useState(/** @type {PwaNotification[]} */ ([]))
  const lastAnnouncedRef = useRef(/** @type {string|null} */ (null))
  const readyRef = useRef(false)
  const [activeNotification, setActiveNotification] = useState(/** @type {PwaNotification | null} */ (null))
  const [sheetOpen, setSheetOpen] = useState(false)

  useEffect(() => {
    if (!user?.lodge_id) return undefined
    // `upsertPwaNotification` stores this canonical record shape. This expected
    // view does not validate the browser-persisted notification cache.
    const current = /** @type {PwaNotification[]} */ (listPwaNotifications(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id, 6))
    const latestUnread = current.find((n) => !n.readAt && n.category !== 'frontDeskRequest')
    if (latestUnread) {
      lastAnnouncedRef.current = `${latestUnread.id}:${latestUnread.updatedAt || latestUnread.createdAt || ''}`
    }
    readyRef.current = true
  }, [user?.lodge_id])

  useEffect(() => {
    if (!user?.lodge_id) return undefined
    /** @param {unknown} detail */
    const refresh = (detail) => {
      const next = /** @type {PwaNotification[]} */ (listPwaNotifications(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id, 6))
      setNotifications(next)
      setNotificationCount(getUnreadOperationalNotificationCount(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id))
      if (!readyRef.current) return
      // The runtime event producer emits this shape; this assertion leaves
      // arbitrary custom-event detail unvalidated.
      const event = /** @type {PwaNotificationEvent|null|undefined} */ (detail)
      const latest = event?.latest
      const announcementId = latest ? `${latest.id}:${latest.updatedAt || latest.createdAt || ''}` : ''
      const isNewEvent = event?.isNew || event?.frontDeskUpdated
      if (
        latest &&
        isNewEvent &&
        announcementId !== lastAnnouncedRef.current &&
        !latest.readAt
      ) {
        const isFrontDesk = latest.category === 'frontDeskRequest'
        if (isFrontDesk) {
          const messages = latest.meta?.messages
          if (Array.isArray(messages) && messages.length > 0) {
            const lastMsg = /** @type {unknown[]} */ (messages)[messages.length - 1]
            const lastMessageRecord = /** @type {LastSupportMessageView | null | undefined} */ (lastMsg)
            if (lastMessageRecord?.sender_user_id && lastMessageRecord.sender_user_id === /** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).id) return
            if (supportMessageSide(lastMessageRecord) === 'manager') return
          }
        }
        // The settings defaults describe boolean preferences; the setter stores
        // caller data as-is. This expected view does not validate stored JSON.
        const prefs = /** @type {NotificationPreferences} */ (getNotificationSettings())
        if (isFrontDesk && !prefs.frontDeskReplies) return
        const isUrgent = latest.tone === 'error' || latest.tone === 'warn'
        const vibrateType = isFrontDesk ? 'reply' : isUrgent ? 'urgent' : 'ordinary'
        if (!prefs.urgentOnly || isUrgent) {
          lastAnnouncedRef.current = announcementId
          playNotificationSound(prefs)
          vibratePulse(vibrateType, prefs)
        }
        showToast({
          title: latest.title,
          message: latest.message,
          tone: latest.tone === 'error' ? 'error' : latest.tone === 'warn' ? 'queued' : 'success',
          duration: 4200
        })
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(latest.title, { body: latest.message || 'Open Tsa Bonno Manager for details.' })
        }
      }
    }
    refresh({})
    const unsubscribe = subscribeRuntimeEvent('boroko:pwa-notifications', refresh)
    return () => unsubscribe?.()
  }, [setNotificationCount, showToast, user?.lodge_id, user?.id])

  useEffect(() => {
    if (!activeNotification) return
    const latest = notifications.find((item) => item.id === activeNotification.id)
    if (latest && latest.updatedAt !== activeNotification.updatedAt) {
      setActiveNotification(latest)
    }
  }, [activeNotification, notifications])

  /** @param {PwaNotification} item */
  const clearNotification = (item) => {
    dismissPwaNotification(authenticatedUser.lodge_id, item.sourceKey || item.id)
    if (activeNotification?.id === item.id) {
      setActiveNotification(null)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setSheetOpen(true)}
        className="relative p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
        aria-label="Notifications"
      >
        <Bell size={17} />
        {notificationCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-red-500 px-1 text-[8px] font-bold text-white">
            {notificationCount > 9 ? '9+' : notificationCount}
          </span>
        )}
      </button>

      {sheetOpen && (
        <div className="fixed inset-0 z-[70] flex items-end bg-black/55 backdrop-blur-sm" onClick={() => setSheetOpen(false)}>
          <div
            className="w-full max-h-[82vh] overflow-y-auto overscroll-contain rounded-t-[28px] border border-white/10 bg-gray-950 px-4 pb-8 pt-4 shadow-[0_-24px_90px_rgba(0,0,0,0.45)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-gray-700" />
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <p className="text-lg font-bold text-white">Notifications</p>
                <p className="mt-1 text-xs text-gray-400">Lodge alerts and operational updates. Swipe left to clear.</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-white/10 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/80">
                  {notificationCount} unread
                </span>
                <button onClick={() => setSheetOpen(false)} className="rounded-full bg-white/5 p-2 text-gray-300">
                  <X size={18} />
                </button>
              </div>
            </div>

            {notifications.length === 0 ? (
              <div className="py-8 text-center text-sm text-gray-500">No notifications right now.</div>
            ) : (
              <div className="space-y-2">
                {notifications.filter((item) => item.category !== 'frontDeskRequest').slice(0, 8).map((item) => (
                  <NotificationCard
                    key={item.id}
                    item={item}
                    onOpen={(notification) => {
                      markPwaNotificationRead(authenticatedUser.lodge_id, notification.id)
                      setActiveNotification(notification)
                    }}
                    onClear={clearNotification}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <NotificationDetailSheet
        item={activeNotification}
        onClose={() => setActiveNotification(null)}
        onClear={clearNotification}
      />
    </>
  )
}

/** @param {{title?: string}} props */
function LockedView({ title = 'Access Restricted' }) {
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center px-6 text-center">
      <p className="text-lg font-bold text-white">{title}</p>
      <p className="text-sm text-gray-400 mt-2">This area is not included in your current access level.</p>
    </div>
  )
}

/** @param {{toasts: ToastNotification[]}} props */
function ToastViewport({ toasts }) {
  if (!toasts.length) return null

  return (
    <div className="fixed left-3 right-3 top-3 z-[90] flex flex-col gap-2 pointer-events-none">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`rounded-2xl border px-4 py-3 shadow-xl backdrop-blur-sm ${
            toast.tone === 'error'
              ? 'border-red-800 bg-red-950/95 text-red-100'
              : toast.tone === 'queued'
                ? 'border-amber-800 bg-amber-950/95 text-amber-100'
                : 'border-emerald-800 bg-emerald-950/95 text-emerald-100'
          }`}
        >
          <p className="text-sm font-semibold">{toast.title}</p>
          {toast.message ? <p className="mt-1 text-xs opacity-90">{toast.message}</p> : null}
        </div>
      ))}
    </div>
  )
}

/** @param {{children: import('react').ReactNode}} props */
function ToastProvider({ children }) {
  const [toasts, setToasts] = useState(/** @type {ToastNotification[]} */ ([]))

  const showToast = useMemo(() => (
    /** @param {ToastInput} param0 */
    ({ title, message = '', tone = 'success', duration = 2600 }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      setToasts((current) => [...current, { id, title, message, tone }])
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id))
      }, duration)
    }
  ), [])

  return (
    <ToastContext.Provider value={{ showToast }}>
      <ToastViewport toasts={toasts} />
      {children}
    </ToastContext.Provider>
  )
}

export function useToast() {
  return useContext(ToastContext)
}

function GlobalStatusFooter() {
  const { user } = useAuth()
  const location = useLocation()
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  // This metadata is written by the queue flusher as an object with a numeric
  // count and ISO timestamp; persisted cache metadata remains unvalidated.
  /** @type {[number, import('react').Dispatch<import('react').SetStateAction<number>>]} */
  const [queueCount, setQueueCount] = useState(() => user?.lodge_id ? /** @type {number} */ (getQueueStatus(user.lodge_id).count) : 0)
  /** @type {[LastSyncExpectedView|null, import('react').Dispatch<import('react').SetStateAction<LastSyncExpectedView|null>>]} */
  const [lastSync, setLastSync] = useState(() => user?.lodge_id ? /** @type {LastSyncExpectedView|null} */ (getRuntimeMeta(user.lodge_id, 'last-sync', null)) : null)

  useEffect(() => {
    if (!user?.lodge_id) return undefined
    const refresh = () => {
      setOnline(typeof navigator === 'undefined' ? true : navigator.onLine)
      setQueueCount(/** @type {number} */ (getQueueStatus(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id).count))
      setLastSync(/** @type {LastSyncExpectedView|null} */ (getRuntimeMeta(/** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user).lodge_id, 'last-sync', null)))
    }
    const unsubscribeQueue = subscribeRuntimeEvent('boroko:pwa-queue', refresh)
    const unsubscribeCache = subscribeRuntimeEvent('boroko:pwa-cache', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('offline', refresh)
    refresh()
    return () => {
      unsubscribeQueue?.()
      unsubscribeCache?.()
      window.removeEventListener('online', refresh)
      window.removeEventListener('offline', refresh)
    }
  }, [user?.lodge_id])

  /** @type {Record<string, string|undefined>} */
  const pageLabels = {
    '/': 'Home',
    '/bookings': 'Bookings',
    '/rooms': 'Rooms',
    '/money': 'Money',
    '/alerts': 'Alerts',
    '/more': 'Menu',
    '/control': 'Inbox'
  }
  const pageLabel = pageLabels[location.pathname] || location.pathname.replace('/', '').replace('-', ' ')
  const syncLabel = !online
    ? 'Offline mode'
    : queueCount > 0
      ? `${queueCount} request${queueCount === 1 ? '' : 's'} waiting`
      : lastSync?.updatedAt
        ? `Synced ${shortDateTime(lastSync.updatedAt)}`
        : 'Synced'

  return (
    <div className="px-4 pb-20 pt-2 text-[11px] text-gray-500 flex items-center justify-between gap-3">
      <span className="truncate capitalize">{pageLabel}</span>
      <span className={`shrink-0 rounded-full px-2 py-1 ${!online ? 'bg-amber-950/40 text-amber-300' : queueCount > 0 ? 'bg-blue-950/40 text-blue-300' : 'bg-green-950/30 text-green-300'}`}>
        {syncLabel}
      </span>
    </div>
  )
}

/** @param {{capability?: string, children: import('react').ReactNode}} props */
function Guard({ capability, children }) {
  const { access, can } = useFeatures()
  if (capability && access && !can(capability)) return <LockedView />
  return children
}

function ManagerPwaPlanLocked() {
  const { user, logout } = useAuth()
  const { entitlement } = useFeatures()
  const proPlan = getSubscriptionPlan('Pro')

  return (
    <div className="min-h-screen bg-gray-950 flex items-center justify-center px-6">
      <div className="w-full max-w-md rounded-3xl border border-purple-900/60 bg-gray-900/90 p-6 text-center shadow-2xl">
        <div className="text-5xl mb-4">🔒</div>
        <p className="text-xs uppercase tracking-[0.25em] text-purple-300">Pro Feature</p>
        <h1 className="text-2xl font-bold text-white mt-3">Manager mobile app locked</h1>
        <p className="text-sm text-gray-300 mt-3">
          {/** @type {string} */ (user?.lodge_display_name || entitlement?.lodge_name || 'This lodge')} is not currently entitled to the manager mobile app.
        </p>
        <p className="text-sm text-gray-400 mt-2">
          The manager mobile app sits inside the {proPlan.name} plan because {proPlan.pitch.toLowerCase()}.
        </p>
        <div className="rounded-2xl bg-purple-950/40 border border-purple-900/60 px-4 py-3 mt-5 text-sm text-purple-200">
          Current plan: {normalizeSubscriptionPlan(/** @type {string} */ (entitlement?.plan || 'Starter'))}
        </div>
        <button
          onClick={logout}
          className="w-full mt-5 bg-purple-600 hover:bg-purple-500 text-white py-3 rounded-2xl font-semibold transition-colors"
        >
          Sign Out
        </button>
      </div>
    </div>
  )
}

/** @param {{alertCount: number, dark: boolean, setAlertCount: import('react').Dispatch<import('react').SetStateAction<number>>, notificationCount: number, setNotificationCount: import('react').Dispatch<import('react').SetStateAction<number>>}} props */
function AuthenticatedShell({ alertCount, dark, setAlertCount, notificationCount, setNotificationCount }) {
  const { user } = useAuth()
  const { entitlement, features, loading: entitlementLoading } = useFeatures()
  const lastUserRef = useRef(/** @type {ReturnType<typeof useAuth>['user']} */ (null))

  useEffect(() => {
    if (user) {
      lastUserRef.current = user
      subscribeToPush(user)
    } else if (lastUserRef.current) {
      unsubscribeFromPush(lastUserRef.current)
      lastUserRef.current = null
    }
  }, [user?.id])

  useEffect(() => {
    if (!user?.lodge_id) {
      setAlertCount(0)
      return undefined
    }

    let cancelled = false
    const inventoryEnabled = Object.keys(features || {}).length === 0 || features?.inventory !== false
    const restaurantMode = isRestaurantProductFamily(user?.product_family)

    /** @param {PromiseLike<{data: unknown, error: unknown}>} query @returns {Promise<InventoryStockExpectedView[]>} */
    const safeRows = async (query) => {
      try {
        const { data, error } = await query
        if (error) return []
        // Callers select these exact inventory columns. This view leaves
        // Supabase data unvalidated while avoiding a broad SDK `any`.
        return Array.isArray(data) ? /** @type {InventoryStockExpectedView[]} */ (data) : []
      } catch {
        return []
      }
    }

    /** @param {PromiseLike<{count: number|null, error: unknown}>} query */
    const safeCount = async (query) => {
      try {
        const { count, error } = await query
        if (error) return 0
        return Number(count || 0)
      } catch {
        return 0
      }
    }

    const refreshAlertCount = async () => {
      const today = new Date().toISOString().slice(0, 10)
      const blockedSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
      const lodgeId = user.lodge_id

      if (restaurantMode) {
        const stock = inventoryEnabled
          ? await safeRows(supabase.from('inventory_items').select('id, current_stock, reorder_level').eq('lodge_id', lodgeId).limit(500))
          : []
        if (cancelled) return
        setAlertCount(stock.filter((item) => {
          const reorder = Number(item.reorder_level ?? 0)
          return reorder > 0 && Number(item.current_stock ?? 0) <= reorder
        }).length)
        return
      }

      const [overdue, unpaid, maintenance, stock, blockedDemand] = await Promise.all([
        safeCount(supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('lodge_id', lodgeId).eq('status', 'checked_in').lt('check_out', today)),
        safeCount(supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('lodge_id', lodgeId).in('payment_status', ['unpaid', 'partial']).neq('status', 'cancelled')),
        safeCount(supabase.from('maintenance_tickets').select('id', { count: 'exact', head: true }).eq('lodge_id', lodgeId).eq('status', 'open')),
        inventoryEnabled
          ? safeRows(supabase.from('inventory_items').select('id, current_stock, reorder_level').eq('lodge_id', lodgeId).limit(500))
          : Promise.resolve([]),
        safeCount(
          supabase
            .from('rejected_online_bookings')
            .select('id', { count: 'exact', head: true })
            .eq('lodge_id', lodgeId)
            .eq('rejection_reason', 'maintenance')
            .gte('attempted_at', blockedSince)
        )
      ])

      if (cancelled) return

      const lowStock = stock.filter((item) => {
        const reorder = Number(item.reorder_level ?? 0)
        const current = Number(item.current_stock ?? 0)
        return reorder > 0 && current <= reorder
      })

      setAlertCount(overdue + unpaid + maintenance + lowStock.length + blockedDemand)
    }

    refreshAlertCount()
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') refreshAlertCount()
    }, 5 * 60_000)
    const handleVisible = () => {
      if (document.visibilityState === 'visible') refreshAlertCount()
    }
    document.addEventListener('visibilitychange', handleVisible)

    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisible)
    }
  }, [features, setAlertCount, user?.lodge_id, user?.product_family])

  if (entitlementLoading) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="w-10 h-10 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!entitlement || entitlement.entitlement_unverified === true || entitlement?.effective_features?.pwa !== true) {
    return <ManagerPwaPlanLocked />
  }

  return <AuthenticatedApp alertCount={alertCount} dark={dark} setAlertCount={setAlertCount} notificationCount={notificationCount} setNotificationCount={setNotificationCount} />
}

/** @param {{alertCount: number, dark: boolean, setAlertCount: import('react').Dispatch<import('react').SetStateAction<number>>, notificationCount: number, setNotificationCount: import('react').Dispatch<import('react').SetStateAction<number>>}} props */
function AuthenticatedApp({ alertCount, dark, setAlertCount, notificationCount, setNotificationCount }) {
  const { user } = useAuth()
  const { features } = /** @type {{features: Record<string, unknown>}} */ (useFeatures())
  const { unreadCount: inboxUnreadCount } = useInbox()
  // AppShell renders authenticated routes only after confirming a session user.
  const authenticatedUser = /** @type {NonNullable<ReturnType<typeof useAuth>['user']>} */ (user)
  const shell = getPwaAuthenticatedShellConfig(authenticatedUser.product_family, authenticatedUser.hospitality_mode)
  const logoSrc = getPwaProductLogo(shell.productFamily, { light: dark })

  useEffect(() => {
    document.documentElement.classList.remove('pwa-product-lodge', 'pwa-product-hotel', 'pwa-product-pos')
    document.documentElement.classList.add(shell.rootClass)
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      dark ? shell.themeColor : '#f8f4ed'
    )
    return () => {
      document.documentElement.classList.remove(shell.rootClass)
    }
  }, [shell.rootClass, shell.themeColor, dark])

  return (
    <div className={`flex flex-col min-h-screen bg-gray-950 app-bg ${shell.rootClass}`}>
      <div className="flex items-center justify-between gap-3 px-3 pt-2 pb-1">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-10 w-36 items-center shrink-0">
            <img src={logoSrc} alt={shell.brandTitle} className="max-h-full max-w-full object-contain" draggable="false" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-white">{/** @type {string} */ (authenticatedUser.lodge_display_name || 'Manager')}</p>
            <p className="truncate text-[10px] text-gray-400">
              {/** @type {string} */ (shell.productFamilyLabel || authenticatedUser.product_family_label)}
              {authenticatedUser.package_label ? ` · ${authenticatedUser.package_label}` : ''}
            </p>
          </div>
        </div>
        <NotificationCenter notificationCount={notificationCount} setNotificationCount={setNotificationCount} />
      </div>

      <PwaLifecyclePrompts />
      <SyncBanner />
      <BroadcastBanners />

      <div className="flex-1 pwa-page-shell">
        <Routes>
          <Route path="/" element={<Suspense fallback={<PageLoader />}><Dashboard /></Suspense>} />
          <Route path="/rooms" element={<ProductRouteGuard path="/rooms" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Rooms /></Suspense></ProductRouteGuard>} />
          <Route path="/bookings" element={<ProductRouteGuard path="/bookings" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Bookings /></Suspense></ProductRouteGuard>} />
          <Route path="/reports" element={<Suspense fallback={<PageLoader />}><Guard capability="reports.view"><Reports /></Guard></Suspense>} />
          <Route path="/performance" element={<Suspense fallback={<PageLoader />}><Guard capability="dashboard.view"><Performance /></Guard></Suspense>} />
          <Route path="/alerts" element={<Suspense fallback={<PageLoader />}><Alerts onCountChange={setAlertCount} /></Suspense>} />
          <Route path="/money" element={<Suspense fallback={<PageLoader />}><Money /></Suspense>} />
          <Route path="/more" element={<Suspense fallback={<PageLoader />}><More /></Suspense>} />
          <Route path="/quotations" element={<ProductRouteGuard path="/quotations" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="quotations.view"><Quotations /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/invoices" element={<ProductRouteGuard path="/invoices" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="invoices.view"><Invoices /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/expenses" element={<Suspense fallback={<PageLoader />}><Guard capability="expenses.view"><Expenses /></Guard></Suspense>} />
          <Route path="/audit" element={<ProductRouteGuard path="/audit" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="audit.view"><Audit /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/guests" element={<ProductRouteGuard path="/guests" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="guests.view"><Guests /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/staff" element={<Suspense fallback={<PageLoader />}><Guard capability="staff.view"><Staff /></Guard></Suspense>} />
          <Route path="/conference" element={<ProductRouteGuard path="/conference" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="conference.view"><Conference /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/day-use" element={<ProductRouteGuard path="/day-use" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="pool.view"><DayUse /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/inventory" element={<Suspense fallback={<PageLoader />}><Guard capability="inventory.view"><Inventory /></Guard></Suspense>} />
          <Route path="/pos" element={<Suspense fallback={<PageLoader />}><Guard capability="pos.reports"><PosSales /></Guard></Suspense>} />
          <Route path="/restaurant-owner" element={<ProductRouteGuard path="/restaurant-owner" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantOwner /></Suspense></ProductRouteGuard>} />
          <Route path="/bar-owner" element={<ProductRouteGuard path="/bar-owner" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><BarOwnerProjection /></Suspense></ProductRouteGuard>} />
          <Route path="/hotel-dashboard" element={<ProductRouteGuard path="/hotel-dashboard" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><HotelFrontDesk /></Suspense></ProductRouteGuard>} />
          <Route path="/folios" element={<ProductRouteGuard path="/folios" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="folios.view"><HotelFolios /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/calendar" element={<ProductRouteGuard path="/calendar" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><PropertyOperations mode="calendar" /></Suspense></ProductRouteGuard>} />
          <Route path="/roomgrid" element={<ProductRouteGuard path="/roomgrid" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><PropertyOperations mode="roomgrid" /></Suspense></ProductRouteGuard>} />
          <Route path="/housekeeping" element={<ProductRouteGuard path="/housekeeping" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><PropertyOperations mode="housekeeping" /></Suspense></ProductRouteGuard>} />
          <Route path="/maintenance" element={<ProductRouteGuard path="/maintenance" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><PropertyOperations mode="maintenance" /></Suspense></ProductRouteGuard>} />
          <Route path="/restaurant/service" element={<ProductRouteGuard path="/restaurant/service" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantOperations mode="service" /></Suspense></ProductRouteGuard>} />
          <Route path="/restaurant/cash-close" element={<ProductRouteGuard path="/restaurant/cash-close" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantOperations mode="cash-close" /></Suspense></ProductRouteGuard>} />
          <Route path="/checkin-workflow" element={<ProductRouteGuard path="/checkin-workflow" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="checkin.manage"><HotelStayWorkflow /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/night-audit-enterprise" element={<ProductRouteGuard path="/night-audit-enterprise" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="night_audit.checks"><HotelNightAudit /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/restaurant/floor" element={<ProductRouteGuard path="/restaurant/floor" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantFloorKitchen mode="floor" /></Suspense></ProductRouteGuard>} />
          <Route path="/restaurant/kitchen-workspace" element={<ProductRouteGuard path="/restaurant/kitchen-workspace" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantFloorKitchen mode="kitchen" /></Suspense></ProductRouteGuard>} />
          <Route path="/restaurant/menu-production" element={<ProductRouteGuard path="/restaurant/menu-production" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><RestaurantMenu /></Suspense></ProductRouteGuard>} />
          <Route path="/prepayments" element={<ProductRouteGuard path="/prepayments" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="prepayments.view"><Prepayments /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/hotel-revenue" element={<ProductRouteGuard path="/hotel-revenue" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><HotelRevenue /></Suspense></ProductRouteGuard>} />
          <Route path="/supplies" element={<ProductRouteGuard path="/supplies" productFamily={user?.product_family}><Suspense fallback={<PageLoader />}><Guard capability="supplies.view"><RoomSupplies /></Guard></Suspense></ProductRouteGuard>} />
          <Route path="/control" element={<Suspense fallback={<PageLoader />}><Control /></Suspense>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      <GlobalStatusFooter />
      <BottomNav alertCount={alertCount} inboxUnreadCount={inboxUnreadCount} inboxEnabled={Object.keys(features).length > 0 && features.pwa === true} />
    </div>
  )
}

/** @param {{path: string, productFamily: string|null|undefined, children: import('react').ReactNode}} props */
function ProductRouteGuard({ path, productFamily, children }) {
  const { user } = useAuth()
  const { features, loading } = /** @type {{features: Record<string, unknown>, loading: boolean}} */ (useFeatures())
  if (loading) return <PageLoader />
  if (!isPwaRouteAllowed(path, productFamily, /** @type {string | null | undefined} */ (user?.hospitality_mode), features)) {
    return <Navigate to="/" replace />
  }
  return children
}

function AppShell() {
  const { user, loading } = useAuth()
  const location = useLocation()
  const [alertCount, setAlertCount] = useState(0)
  const [notificationCount, setNotificationCount] = useState(0)
  const [dark, setDark] = useDarkMode()
  const browserPath = typeof window === 'undefined' ? '' : window.location.pathname
  const browserHash = typeof window === 'undefined' ? '' : window.location.hash
  const storedRecoveryMode = typeof window !== 'undefined' && sessionStorage.getItem('boroko_password_recovery') === '1'
  const isPasswordRecoveryLink =
    location.pathname === '/reset-password' ||
    browserPath === '/reset-password' ||
    browserHash.startsWith('#/reset-password') ||
    /(?:^|[&#])type=recovery(?:&|$)/.test(browserHash) ||
    /(?:^|[&#])access_token=/.test(browserHash)
  const showPasswordRecovery = storedRecoveryMode || isPasswordRecoveryLink

  if (isPasswordRecoveryLink && typeof window !== 'undefined') {
    sessionStorage.setItem('boroko_password_recovery', '1')
  }

  if (showPasswordRecovery) return <ResetPassword />

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="w-10 h-10 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!user) return <Login dark={dark} setDark={setDark} />

  return (
    <FeaturesProvider key={user.lodge_id}>
      <InboxProvider key={user.lodge_id}>
        <DeviceHealthHeartbeat lodgeId={user.lodge_id} />
        <AuthenticatedShell
          key={`${user.lodge_id}:${user.session_token || ''}`}
          alertCount={alertCount}
          dark={dark}
          notificationCount={notificationCount}
          setAlertCount={setAlertCount}
          setNotificationCount={setNotificationCount}
        />
      </InboxProvider>
    </FeaturesProvider>
  )
}

/** @param {{lodgeId: string}} props */
function DeviceHealthHeartbeat({ lodgeId }) {
  useEffect(() => {
    if (!lodgeId) return undefined

    const publish = () => {
      if (navigator.onLine === false || document.visibilityState === 'hidden') return
      publishPwaHealth(lodgeId, supabase, getPwaQueueHealth(lodgeId))
    }

    publish()
    const interval = window.setInterval(publish, 5 * 60_000)
    document.addEventListener('visibilitychange', publish)
    window.addEventListener('online', publish)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', publish)
      window.removeEventListener('online', publish)
    }
  }, [lodgeId])

  return null
}

export default function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <ToastProvider>
          <AppShell />
        </ToastProvider>
      </AuthProvider>
    </HashRouter>
  )
}
