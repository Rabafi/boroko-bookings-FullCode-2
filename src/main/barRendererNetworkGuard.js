// Chromium's default session is shared by the main and display windows. Read
// the live workspace state for every request, including redirects and sockets.
/** @param {unknown} value @returns {{http: string, socket: string} | null} */
export function barRendererDevOrigins(value) {
  if (typeof value !== 'string' || !value) return null
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const loopback = host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
    if (!loopback || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return { http: url.origin, socket: `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}` }
  } catch { return null }
}

/** @param {string} url @param {string} workspace @param {{http: string, socket: string} | null} dev */
export function allowBarRendererRequest(url, workspace, dev) {
  if (workspace === 'cloud') return true
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:') return parsed.hostname === '' || parsed.hostname === 'localhost'
    if (parsed.protocol === 'data:' || parsed.protocol === 'about:') return true
    if (parsed.protocol === 'blob:') return parsed.origin === 'null' || Boolean(dev && parsed.origin === dev.http)
    if (parsed.username || parsed.password || !dev) return false
    return (['http:', 'https:'].includes(parsed.protocol) && parsed.origin === dev.http)
      || (['ws:', 'wss:'].includes(parsed.protocol) && parsed.origin === dev.socket)
  } catch { return false }
}

/** @param {{http: string, socket: string} | null} dev */
export function barRendererCsp(dev) {
  // Vite's React plugin injects an inline module preamble during development.
  // Only the exact loopback dev origin receives 'unsafe-inline'; packaged
  // documents remain on the strict script-src 'self' policy.
  const scriptSrc = dev ? "'self' 'unsafe-inline'" : "'self'"
  return `default-src 'self'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${dev ? ` ${dev.socket}` : ''}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
}

/** @param {string} value @param {string} documentUrl @param {{http: string, socket: string} | null} dev */
export function isBarRendererDocument(value, documentUrl, dev) {
  try {
    const url = new URL(value)
    const expected = new URL(documentUrl)
    return (url.protocol === 'file:' && url.href.split(/[?#]/)[0] === expected.href.split(/[?#]/)[0])
      || Boolean(dev && url.origin === dev.http && ['/', '/index.html'].includes(url.pathname))
  } catch { return false }
}

/**
 * Install once on the Bar app's default session before loading any renderer.
 * Main-process IPC to the authenticated local service is unaffected.
 * @param {import('electron').WebRequest} webRequest
 * @param {() => string} workspace
 * @param {unknown} devUrl
 * @param {() => number} generation
 * @param {string} documentUrl
 */
export function installBarRendererNetworkGuard(webRequest, workspace, devUrl, generation, documentUrl) {
  const dev = barRendererDevOrigins(devUrl)
  /** @type {Map<number, number | null>} */
  const windows = new Map()
  const cloudWindow = (/** @type {number | undefined} */ id) => id !== undefined
    && workspace() === 'cloud' && windows.get(id) === generation()
  const filter = { urls: ['<all_urls>'] }
  webRequest.onBeforeRequest(filter, (details, callback) => {
    let allowed = false
    try { allowed = allowBarRendererRequest(details.url, cloudWindow(details.webContentsId) ? 'cloud' : 'unverified', dev) } catch { /* Unknown state fails closed. */ }
    callback({ cancel: !allowed })
  })
  webRequest.onHeadersReceived(filter, (details, callback) => {
    // Chromium cannot amend file:// response headers on Windows. The
    // packaged document receives the same policy through the dom-ready meta.
    if (!/^https?:/i.test(details.url)) { callback({}); return }
    let cloud = false
    try {
      // The new cloud document needs its normal CSP when it loads. Its old
      // predecessor remains fenced until did-navigate commits that document.
      cloud = details.webContentsId !== undefined && windows.has(details.webContentsId)
        && workspace() === 'cloud' && isBarRendererDocument(details.url, documentUrl, dev)
    } catch { /* Unknown state gets the restrictive policy. */ }
    if (cloud || details.resourceType !== 'mainFrame') { callback({}); return }
    const headers = { ...details.responseHeaders }
    // Keep any existing CSP as well. Chromium enforces every policy supplied.
    const existing = Object.keys(headers).find((key) => key.toLowerCase() === 'content-security-policy')
    if (existing) headers[existing] = [...(headers[existing] || []), barRendererCsp(dev)]
    else headers['Content-Security-Policy'] = [barRendererCsp(dev)]
    callback({ responseHeaders: headers })
  })
  /** @param {import('electron').WebContents} contents */
  return (contents) => {
    windows.set(contents.id, null)
    contents.on('did-navigate', (_event, url) => {
      let authorized = false
      try { authorized = workspace() === 'cloud' && isBarRendererDocument(url, documentUrl, dev) } catch { /* Fail closed. */ }
      windows.set(contents.id, authorized ? generation() : null)
    })
    contents.on('dom-ready', () => {
      // Packaged file:// documents may not receive response headers. Apply the
      // same policy as a document policy too; request interception is already
      // active before any script or resource loads.
      let authorized = false
      try { authorized = cloudWindow(contents.id) } catch { /* Fail closed. */ }
      if (authorized) return
      const policy = JSON.stringify(barRendererCsp(dev))
      const script = `(() => { const m = document.createElement('meta'); m.httpEquiv = 'Content-Security-Policy'; m.content = ${policy}; document.head.appendChild(m); })()`
      void contents.executeJavaScript(script).catch(() => undefined)
    })
    contents.once('destroyed', () => { windows.delete(contents.id) })
  }
}
