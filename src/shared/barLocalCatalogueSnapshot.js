// @ts-check
/** Compare the watermark and full authenticated scope of local catalogue reads.
 * @param {{snapshot_watermark: number, scope?: Record<string, unknown> | null}} result
 */
export function localBarCatalogueSnapshotProof(result) {
  const { snapshot_watermark: watermark, scope } = result
  if (!Number.isSafeInteger(watermark) || watermark < 0 || !scope) {
    throw new Error('The local Bar catalogue read did not identify its snapshot.')
  }
  const { business_id: business, outlet_id: outlet, actor_staff_id: staff, device_id: device, role } = scope
  if (![business, outlet, staff, device, role].every((value) => typeof value === 'string' && value.trim())) {
    throw new Error('The local Bar catalogue read did not identify its authenticated scope.')
  }
  return [watermark, business, outlet, staff, device, role].join('|')
}
