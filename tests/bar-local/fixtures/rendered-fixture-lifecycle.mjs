// Close only resources owned by this fixture. A failed browser close must not
// prevent the HTTP listener from being closed, or hide the failure.
export function renderedFixtureLifecycle(t, server, { closeTimeoutMs = 5000 } = {}) {
  let browser = null
  let closing = null

  async function bounded(promise, resource) {
    let timer
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${resource} close timed out`)), closeTimeoutMs) })
      ])
    } finally { clearTimeout(timer) }
  }

  function close() {
    if (closing) return closing
    closing = (async () => {
      try {
        if (browser) await bounded(browser.close(), 'Browser')
      } finally {
        const stopped = new Promise((resolve, reject) => server.close(error => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error)
          else resolve()
        }))
        server.closeAllConnections?.()
        await bounded(stopped, 'HTTP server')
      }
    })()
    return closing
  }

  const onAbort = () => { void close().catch(() => {}) }
  t.signal.addEventListener('abort', onAbort, { once: true })
  t.after(async () => {
    t.signal.removeEventListener('abort', onAbort)
    await close()
  })
  if (t.signal.aborted) onAbort()

  return {
    async setBrowser(value) {
      if (closing || t.signal.aborted) {
        await bounded(value.close(), 'Late browser')
        throw new Error('Rendered fixture was cancelled during browser startup')
      }
      browser = value
    }
  }
}
