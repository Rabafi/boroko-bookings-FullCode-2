/** A receiver pin is provisioned by the server administrator, never by the UI. */
export function cloudSyncReceiverOrigin(value: string | null): string | null {
  if (!value) return null
  let url: URL
  try { url = new URL(value) } catch { throw new Error('BAR_LOCAL_CLOUD_SYNC_RECEIVER_ORIGIN must be an HTTPS origin.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || !/^https:\/\/[^/?#]+\/?$/i.test(value)) {
    throw new Error('BAR_LOCAL_CLOUD_SYNC_RECEIVER_ORIGIN must be an HTTPS origin without credentials, path, query or fragment.')
  }
  return url.origin
}

/** Return the sole allowed reporting endpoint, or fail closed if unprovisioned. */
export function approvedCloudSyncReceiverUrl(origin: string | null | undefined): string {
  const pin = cloudSyncReceiverOrigin(origin ?? null)
  if (!pin) throw Object.assign(new Error('The server has no approved Cloud Sync receiver origin. Ask the server administrator to provision it.'), { code: 'CLOUD_SYNC_RECEIVER_NOT_PINNED' })
  return new URL('/v1/cloud/batches', pin).toString()
}

export function matchesApprovedCloudSyncReceiver(value: string, origin: string | null | undefined): boolean {
  try { return value === approvedCloudSyncReceiverUrl(origin) } catch { return false }
}
