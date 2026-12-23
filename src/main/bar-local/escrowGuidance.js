/** Report only whether the saved escrow selection is usable in this process.
 * No key material or passphrase crosses the IPC boundary.
 * @param {{workflow?:string,replacement_cloud_key_source?:string,replacement_cloud_package_id?:string}|null} state
 * @param {{key_source?:string,cloud_package_id?:string}|null} selection
 * @returns {'available'|'unavailable'|null}
 */
export function describeReplacementEscrowSession(state, selection) {
  if (state?.workflow !== 'replacement_restore' || state.replacement_cloud_key_source !== 'vendor_escrow') return null
  return selection?.key_source === 'vendor_escrow'
    && (!state.replacement_cloud_package_id || state.replacement_cloud_package_id === selection.cloud_package_id)
    ? 'available' : 'unavailable'
}
