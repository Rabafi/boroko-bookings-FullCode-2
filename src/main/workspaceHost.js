// @ts-check

/**
 * Main-process owner of the single visible application window's workspace
 * lifecycle. The host never copies a cloud session, local Bar session, cache or
 * queue between workspaces: it only fences new work, drains in-flight work and
 * publishes one active workspace generation at a time.
 *
 * States:
 *   chooser   - neutral Welcome/business chooser; no cloud work may start
 *   cloud     - ordinary Restaurant workspace; cloud IPC and timers may run
 *   local_bar - local Bar authority; cloud IPC and timers stay suspended
 *
 * `switching` is a transient state that rejects new operations until the host
 * either completes the transition or restores the previous state.
 */

export const WORKSPACE_STATES = Object.freeze(['chooser', 'cloud', 'local_bar', 'switching'])

/**
 * A business switch waits for already-started work to finish. The bound keeps a
 * hung cloud call from trapping the operator in the chooser forever; the switch
 * is refused and the previous workspace stays authoritative.
 */
export const WORKSPACE_SWITCH_DRAIN_TIMEOUT_MS = 15_000

/** @param {string} code @param {string} message @param {Record<string, unknown>} [details] */
function workspaceError(code, message, details) {
  const error = /** @type {Error & {code: string, details?: Record<string, unknown>}} */ (new Error(message))
  error.code = code
  if (details) error.details = details
  return error
}

export class WorkspaceHost {
  /** @param {{state?: 'chooser'|'cloud'|'local_bar'}} [options] */
  constructor(options = {}) {
    const initial = options.state ?? 'chooser'
    if (!['chooser', 'cloud', 'local_bar'].includes(initial)) throw new TypeError('A supported initial workspace is required.')
    this.#state = initial
    this.#generation = 1
    this.#switching = false
    this.#pending = 0
    this.#cloudStarted = false
    /** @type {string|null} */
    this.#cloudStartupError = null
    /** @type {Array<() => void>} */
    this.#idleWaiters = []
    /** @type {'chooser'|'cloud'|'local_bar'|null} */
    this.#switchTarget = null
  }

  /** @type {'chooser'|'cloud'|'local_bar'} */
  #state
  #generation
  #switching
  #pending
  #cloudStarted
  /** @type {string|null} */
  #cloudStartupError
  /** @type {Array<() => void>} */
  #idleWaiters
  /** @type {'chooser'|'cloud'|'local_bar'|null} */
  #switchTarget

  get state() {
    return this.#switching ? 'switching' : this.#state
  }

  get previousState() {
    return this.#state
  }

  get generation() {
    return this.#generation
  }

  get switching() {
    return this.#switching
  }

  get cloudStarted() {
    return this.#cloudStarted
  }

  get pendingOperations() {
    return this.#pending
  }

  isChooser() {
    return !this.#switching && this.#state === 'chooser'
  }

  isCloudActive() {
    return !this.#switching && this.#state === 'cloud'
  }

  isLocalBarActive() {
    return !this.#switching && this.#state === 'local_bar'
  }

  /** Cloud initialization is complete; it remains suspended unless active. */
  markCloudStarted() {
    this.#cloudStarted = true
    this.#cloudStartupError = null
  }

  /**
   * Record a terminal cloud-start failure. A partially registered cloud surface
   * must never be retried inside the same process; the renderer shows this
   * reason and asks the operator to restart.
   * @param {string} message
   */
  markCloudStartupFailed(message) {
    this.#cloudStartupError = String(message || 'The Restaurant workspace could not start.')
  }

  get cloudStartupError() {
    return this.#cloudStartupError
  }

  /** @param {string} channel */
  static isLifecycleChannel(channel) {
    return [
      'barLocal:getStatus',
      'barLocal:getChooserEntry',
      'barLocal:selectLocalBarWorkspace',
      'barLocal:selectCloudWorkspace',
      'barLocal:showWorkspaceChooser',
      'barLocal:openLocalBarWorkspace',
      'barLocal:rendererReady'
    ].includes(channel)
  }

  /** @param {string} channel */
  static isLocalSetupChannel(channel) {
    return channel.startsWith('barLocal:serverSetup')
      || ['barLocal:setupOwner', 'barLocal:pairDevice', 'barLocal:resumeProvisioning'].includes(channel)
  }

  /**
   * Reject an IPC channel that does not belong to the active workspace. The
   * runtime still performs its own authority/session validation; this fence
   * prevents a stale renderer from reaching the other workspace at all.
   * @param {string} channel
   */
  assertChannelAllowed(channel) {
    if (WorkspaceHost.isLifecycleChannel(channel)) return
    // Updates and offline manuals are application-level, not business-data
    // operations, and remain available from every workspace. Product identity
    // and application version reads are likewise safe metadata.
    if (channel.startsWith('barGuides:') || channel.startsWith('update:') || channel.startsWith('app:')) return
    if (this.#switching) {
      throw workspaceError('WORKSPACE_SWITCHING', 'The selected business is changing. Wait for the normal app to reopen before continuing.')
    }
    if (channel.startsWith('barLocal:')) {
      if (WorkspaceHost.isLocalSetupChannel(channel)) {
        if (this.#state !== 'chooser' && this.#state !== 'local_bar') {
          throw workspaceError('LOCAL_SETUP_NOT_ROUTED', 'Local Bar setup is available only from the neutral business chooser or the local Bar workspace.')
        }
        return
      }
      if (this.#state === 'cloud') {
        throw workspaceError('LOCAL_WORKSPACE_NOT_ROUTED', 'This Bar installation is showing the Restaurant workspace. Return to the business chooser before using local Bar controls.')
      }
      return
    }
    if (this.#state !== 'cloud') {
      throw workspaceError('LOCAL_WORKSPACE_NOT_ROUTED', 'This Bar installation is committed to its local authority. Cloud-backed actions are blocked until Restaurant is explicitly selected.')
    }
  }

  /**
   * Fence a new operation and track it for the departure drain. Returns a
   * release function that must be called in a finally block.
   * @param {string} channel
   */
  beginOperation(channel) {
    this.assertChannelAllowed(channel)
    if (WorkspaceHost.isLifecycleChannel(channel) || channel.startsWith('barGuides:') || channel.startsWith('update:') || channel.startsWith('app:')) {
      return () => {}
    }
    this.#pending += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.#pending = Math.max(0, this.#pending - 1)
      if (this.#pending === 0) {
        const waiters = this.#idleWaiters.splice(0)
        for (const resolve of waiters) resolve()
      }
    }
  }

  /** @param {number} timeoutMs */
  async waitForIdle(timeoutMs = 15000) {
    if (this.#pending === 0) return true
    return await new Promise((resolve) => {
      let settled = false
      const finish = (/** @type {boolean} */ idle) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const index = this.#idleWaiters.indexOf(onIdle)
        if (index >= 0) this.#idleWaiters.splice(index, 1)
        resolve(idle)
      }
      const onIdle = () => finish(true)
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      this.#idleWaiters.push(onIdle)
    })
  }

  /** @param {'chooser'|'cloud'|'local_bar'} target */
  beginSwitch(target) {
    if (!['chooser', 'cloud', 'local_bar'].includes(target)) throw new TypeError('A supported target workspace is required.')
    if (this.#switching) {
      throw workspaceError('WORKSPACE_SWITCHING', 'A business change is already in progress. Wait for it to finish.')
    }
    if (this.#state === target) return { from: this.#state, generation: this.#generation, unchanged: true }
    this.#switching = true
    this.#switchTarget = target
    return { from: this.#state, generation: this.#generation, unchanged: false }
  }

  completeSwitch() {
    const target = this.#switchTarget
    if (!this.#switching || !target) throw workspaceError('WORKSPACE_SWITCH_FAILED', 'No business switch is in progress.')
    this.#state = target
    this.#switchTarget = null
    this.#switching = false
    this.#generation += 1
    return { state: this.#state, generation: this.#generation }
  }

  cancelSwitch() {
    if (!this.#switching) return false
    this.#switchTarget = null
    this.#switching = false
    return true
  }

  /** @param {number} generation */
  isCurrentGeneration(generation) {
    return Number.isInteger(generation) && generation === this.#generation && !this.#switching
  }

  status() {
    return Object.freeze({
      state: this.state,
      previous_state: this.#state,
      generation: this.#generation,
      switching: this.#switching,
      pending_operations: this.#pending,
      cloud_started: this.#cloudStarted,
      cloud_startup_error: this.#cloudStartupError
    })
  }
}
