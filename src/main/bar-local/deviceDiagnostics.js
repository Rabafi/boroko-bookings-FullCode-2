// Local diagnostics never create sales, send payments or open a cash drawer.
const PAPER_WIDTHS = new Set(['58mm', '80mm', 'A4'])

export function createLocalBarDeviceDiagnostics({ BrowserWindow, screen, localMode, setTimer = setTimeout }) {
  let identifyWindow = null
  return async (status, request) => {
    if (status?.authority_mode !== localMode || status?.session_active !== true
      || !status?.session?.business_id || !status.session.outlet_id || !status.session.device_id
      || !(status.session.staff?.staff_id || status.session.staff?.id)) {
      throw new Error('Sign in to the local Bar before using device diagnostics.')
    }
    if (!Array.isArray(status.session.staff.capabilities)
      || !status.session.staff.capabilities.includes('settings.manage')) {
      throw new Error('Device diagnostics require local settings permission.')
    }
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new Error('Choose a supported device diagnostic.')
    }
    if (request.kind === 'receipt-preview') {
      if (Object.keys(request).some((key) => !['kind', 'paperWidth'].includes(key)) || !PAPER_WIDTHS.has(request.paperWidth)) {
        throw new Error('Choose a supported receipt paper width.')
      }
      return {
        success: true, kind: 'receipt-preview', paperWidth: request.paperWidth,
        lines: ['RECEIPT SAMPLE', 'NOT A SALE', '------------------------', 'Sample item', 'Quantity: 1', '------------------------', 'Preview only · No printer output']
      }
    }
    if (request.kind === 'identify-display') {
      if (Object.keys(request).some((key) => !['kind', 'displayId'].includes(key)) || typeof request.displayId !== 'string') {
        throw new Error('Choose a connected display to identify.')
      }
      const displays = screen.getAllDisplays()
      const index = displays.findIndex((display) => String(display.id) === request.displayId)
      if (index < 0) throw new Error('That display is no longer connected. Refresh the display list.')
      const display = displays[index]
      const bounds = display.workArea || display.bounds
      if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)
        || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
        throw new Error('The selected display could not be identified.')
      }
      if (identifyWindow && !identifyWindow.isDestroyed()) identifyWindow.destroy()
      const width = Math.min(360, bounds.width)
      const height = Math.min(160, bounds.height)
      const overlay = new BrowserWindow({
        x: Math.round(bounds.x + (bounds.width - width) / 2),
        y: Math.round(bounds.y + (bounds.height - height) / 2),
        width, height, show: false, frame: false, resizable: false, movable: false,
        focusable: false, skipTaskbar: true, alwaysOnTop: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      })
      identifyWindow = overlay
      try {
        // The display number comes from the OS list. No renderer-supplied HTML is used.
        const html = `<!doctype html><html><body style="margin:0;background:#233342;color:white;display:grid;place-items:center;height:100vh;font: bold 32px sans-serif">Display ${index + 1}</body></html>`
        await overlay.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        if (!overlay.isDestroyed()) overlay.showInactive()
        const timer = setTimer(() => { if (!overlay.isDestroyed()) overlay.destroy() }, 4000)
        timer?.unref?.()
      } catch {
        if (!overlay.isDestroyed()) overlay.destroy()
        throw new Error('The display identification window could not be opened.')
      }
      return { success: true, kind: 'identify-display', displayId: request.displayId }
    }
    throw new Error('Choose a supported device diagnostic.')
  }
}
