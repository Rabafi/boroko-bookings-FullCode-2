/* global self, clients */

// Production builds emit the exact asset list, including every lazy route.
// A missing manifest prevents installation of an incomplete offline shell.
importScripts('/offline-assets.js')
const SHELL = self.__MANAGER_OFFLINE_SHELL__
if (!SHELL || typeof SHELL.buildId !== 'string' || !Array.isArray(SHELL.assets)) throw new Error('Offline shell manifest is unavailable')
const CACHE = `boroko-manager-shell-${SHELL.buildId}`
const STATIC = new Set(SHELL.assets.filter(path => typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')))
const DEFAULT_NOTIFICATION_URL = '/#/alerts'
const PUSH_DEDUPE_CACHE = 'boroko-manager-push-dedupe-v1'
// Keep accepting the pre-rename default tag so queued push payloads dedupe safely.
const LEGACY_PUSH_TAG = 'boroko'
const DEFAULT_PUSH_TAG = 'tsa-bonno'
const PERSISTENT_CACHES = new Set([CACHE, PUSH_DEDUPE_CACHE])

function stablePart(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

function hashText(value) {
  let hash = 0
  const text = String(value || '')
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(36)
}

function pushDedupeKey(data = {}) {
  const explicitKey = stablePart(data.dedupeKey || data.tag)
  const version = stablePart(data.version || data.updatedAt || data.createdAt)
  if (explicitKey && ![LEGACY_PUSH_TAG, DEFAULT_PUSH_TAG].includes(explicitKey)) {
    return `${explicitKey}:${version || hashText(`${data.title}|${data.body}|${data.url}`)}`
  }
  if (!data.dedupeKey && !data.version) return ''
  return hashText([
    stablePart(data.title),
    stablePart(data.body),
    stablePart(data.url),
    version
  ].join('|'))
}

async function hasSeenPush(data) {
  const key = pushDedupeKey(data)
  if (!key) return false
  const cache = await caches.open(PUSH_DEDUPE_CACHE)
  const request = new Request(`/__boroko_push_seen__/${encodeURIComponent(key)}`)
  const seen = await cache.match(request)
  if (seen) return true
  await cache.put(request, new Response('', {
    headers: { 'x-seen-at': new Date().toISOString() }
  }))
  return false
}

function sanitizeNotificationUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return DEFAULT_NOTIFICATION_URL
  try {
    const url = new URL(value, self.location.origin)
    if (!/^https?:$/i.test(url.protocol)) return DEFAULT_NOTIFICATION_URL
    if (url.origin !== self.location.origin) return DEFAULT_NOTIFICATION_URL
    return `${url.pathname}${url.search}${url.hash}` || DEFAULT_NOTIFICATION_URL
  } catch {
    return DEFAULT_NOTIFICATION_URL
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([...STATIC])))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((key) => (key.startsWith('boroko-manager-shell-') || key.startsWith('boroko-manager-v'))
      && !PERSISTENT_CACHES.has(key)).map((key) => caches.delete(key)))
  ))
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) {
    // Preserve the Manager's explicit API failure contract without caching
    // authenticated responses or retrying a request in the worker.
    if (url.hostname === 'supabase.co' || url.hostname.endsWith('.supabase.co')) {
      event.respondWith(fetch(event.request).catch(() => new Response('{"error":"offline"}', {
        status: 503, statusText: 'Offline', headers: { 'Content-Type': 'application/json' }
      })))
    }
    return
  }
  if (event.request.method !== 'GET') return
  const missingShell = () => new Response('Offline shell unavailable. Reinstall it when connected.', { status: 503 })
  if (event.request.mode === 'navigate') {
    // Never contact a public host just to open the installed shell.
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match('/index.html')) || missingShell()))
    return
  }
  // Only immutable build assets enter the cache. API responses, owner data,
  // tokens and requests to other origins are never stored by this worker.
  if (STATIC.has(url.pathname) && !url.search) {
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(url.pathname)) || missingShell()))
  }
})

self.addEventListener('push', (event) => {
  const data = event.data?.json() || { title: 'Tsa Bonno Manager', body: 'You have a new notification' }
  event.waitUntil((async () => {
    if (await hasSeenPush(data)) return
    await self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: data.tag || data.dedupeKey || DEFAULT_PUSH_TAG,
      renotify: false,
      data: { url: sanitizeNotificationUrl(data.url) }
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(clients.openWindow(sanitizeNotificationUrl(event.notification.data?.url || event.notification.data)))
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
  if (event.data?.type === 'GET_OFFLINE_SHELL_STATUS' && event.ports?.[0]) {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE)
      const matches = await Promise.all([...STATIC].map(path => cache.match(path)))
      event.ports[0].postMessage({ complete: matches.every(Boolean), buildId: SHELL.buildId, assetCount: STATIC.size })
    })())
  }
})
