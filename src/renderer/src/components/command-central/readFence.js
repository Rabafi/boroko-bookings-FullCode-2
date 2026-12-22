// @ts-check
/** A read can publish only while its scope and request generation are current. */
export function createCcReadFence() {
  let scope = ''
  let generation = 0
  return {
    /** @param {string} next */
    setScope(next) {
      if (scope !== next) { scope = next; generation++ }
    },
    begin() { return { scope, generation: ++generation } },
    /** @param {{scope:string,generation:number}} ticket */
    isCurrent(ticket) { return ticket.scope === scope && ticket.generation === generation },
    /** @param {string} expected */
    hasScope(expected) { return scope === expected },
    invalidate() { generation++ }
  }
}
