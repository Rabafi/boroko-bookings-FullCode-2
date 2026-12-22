// @ts-check
/** Check installed cache coverage locally. Older workers cannot answer this message.
 * @param {ServiceWorker|null|undefined} worker @returns {Promise<boolean>} */
export function hasCompleteOfflineShell(worker) {
  if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(false)
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const finish = (/** @type {boolean} */ result) => { clearTimeout(timer); channel.port1.close(); resolve(result) }
    const timer = setTimeout(() => finish(false), 2000)
    channel.port1.onmessage = event => finish(event.data?.complete === true && Number(event.data?.assetCount) > 0)
    try { worker.postMessage({ type: 'GET_OFFLINE_SHELL_STATUS' }, [channel.port2]) } catch { finish(false) }
  })
}

/** Wait for the worker registered by an explicit installation to activate.
 * @param {ServiceWorkerRegistration} registration @returns {Promise<ServiceWorker|null>} */
export function activateInstalledShell(registration) {
  const worker = registration.installing || registration.waiting || registration.active
  if (!worker) return Promise.resolve(null)
  if (worker.state === 'activated') return Promise.resolve(worker)
  return new Promise(resolve => {
    const finish = (/** @type {ServiceWorker|null} */ result) => {
      clearTimeout(timer); worker.removeEventListener('statechange', changed); resolve(result)
    }
    const changed = () => {
      if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' })
      if (worker.state === 'activated') finish(worker)
      if (worker.state === 'redundant') finish(null)
    }
    const timer = setTimeout(() => finish(null), 30000)
    worker.addEventListener('statechange', changed); changed()
  })
}
