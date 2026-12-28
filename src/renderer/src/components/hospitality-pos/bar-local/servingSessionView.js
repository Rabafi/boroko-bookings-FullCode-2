// @ts-check

/** Project only the current verified serving staff into the local UI. The
 * base workspace remains mounted for PIN unlock while its rights stay hidden.
 * @param {any} baseSession @param {any} serving
 */
export function localBarServingSessionView(baseSession, serving) {
  if (!baseSession) return null
  const matches = serving && ['base', 'operator'].includes(serving.kind)
    && serving.business_id === baseSession.business_id && serving.outlet_id === baseSession.outlet_id
    && serving.device_id === baseSession.device_id && serving.authority_epoch === baseSession.authority_epoch
    && typeof serving.staff?.staff_id === 'string' && Boolean(serving.staff.staff_id)
    && typeof serving.staff.role === 'string' && Array.isArray(serving.staff.capabilities)
    && serving.staff.capabilities.every((/** @type {unknown} */ capability) => typeof capability === 'string')
  return { ...baseSession, staff: matches ? serving.staff : {
    staff_id: '', display_name: 'Till locked', role: 'cashier', capabilities: []
  } }
}
