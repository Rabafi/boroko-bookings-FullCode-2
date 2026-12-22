// The retry helper must retain the original key for an unknown result.
// A confirmed refusal is terminal, so it can clear the key before the
// operator is shown the refusal and retains the form for correction.
export async function runConfirmedLocalApOperation(runIdempotent, scope, action) {
  const result = await runIdempotent(scope, async (operationId) => {
    const response = await action(operationId)
    if (!['committed_local', 'refused'].includes(response?.outcome)) {
      throw new Error('The local Accounts Payable result is unresolved. Retry the same saved operation.')
    }
    return response
  })
  if (result.outcome === 'refused') {
    throw new Error(result.error?.message || 'The local authority refused this Accounts Payable operation. No change was posted.')
  }
  return result
}
// A prompt may remain open while the operator, outlet or permissions change.
export function isCurrentLocalApScope(current, expectedScope, permission) {
  return Boolean(current && typeof expectedScope === 'string' && expectedScope
    && current.scopeKey === expectedScope && current.loadedScope === expectedScope
    && current.verified === true && current[permission] === true)
}
