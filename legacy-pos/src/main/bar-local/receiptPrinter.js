import { normalizePosHardwareSettings } from '../hardware/posHardwareAdapter.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RECEIPT_SERIES_RE = /^[A-Za-z0-9_-]{1,8}$/;

/** @typedef {{name?: unknown, quantity?: unknown, unit_price?: unknown, line_total?: unknown, notes?: unknown, modifiers?: unknown, tax_included?: unknown, tax_config_version?: number, gross_subtotal?: unknown, gross_discount?: unknown}} LocalReceiptLineExpectedView */
/** @typedef {{option_name?: unknown, name?: unknown}} LocalReceiptModifierExpectedView */
/** @typedef {{method?: unknown, amount?: unknown, reference?: unknown}} LocalReceiptTenderExpectedView */
/** @typedef {{sale_id?: unknown, receipt_number?: number | string, receipt_series?: string, created_at?: unknown, tax_mode?: string | null, total?: unknown, subtotal?: unknown, tax?: unknown, discount?: unknown, tip?: unknown, gross_subtotal?: unknown, gross_discount?: unknown, lines: LocalReceiptLineExpectedView[], tenders: LocalReceiptTenderExpectedView[], receipt_footer_snapshot?: string | null, receipt_footer_version?: number | null}} LocalReceiptExpectedView */
/** @typedef {{receipt_print_mode?: string, receipt_paper_width?: string, receipt_printer_name?: string, [key: string]: unknown}} LocalReceiptPreferencesExpectedView */
/** @typedef {{id?: unknown, name: string, currency: string, profile?: Record<string, unknown>}} LocalBusinessProfileExpectedView */
/** @typedef {{version: number, preferences?: LocalReceiptPreferencesExpectedView}} LocalReceiptDeviceExpectedView */
/** @typedef {{company_name?: unknown, address?: unknown, city?: unknown, country?: unknown, phone?: unknown, email?: unknown, website?: unknown, vat_number?: unknown, logo_data_url?: unknown}} LocalBusinessIdentityExpectedView */
/** @typedef {{staff_id?: unknown, role?: unknown}} LocalReceiptStatusStaffExpectedView */
/** Fields consumed from LegacyBarLocalRuntime.status(); values stay unknown until the guards below. */
/** @typedef {{authority_mode: unknown, configured: unknown, session_active: unknown, business_id: unknown, outlet_id: unknown, device_id: unknown, staff?: LocalReceiptStatusStaffExpectedView | null}} LocalReceiptRuntimeStatusExpectedView */

/** @param {unknown} value */
function safeMoney(value) {
  if (value === null || value === undefined || value === '') return false;
  const amount = Number(value);
  return Number.isFinite(amount) && Number.isSafeInteger(Math.round(amount * 100));
}

/** @param {LocalBusinessIdentityExpectedView | null | undefined} profile */
async function verifiedLogo(profile) {
  const value = profile?.logo_data_url;
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 174786
    || !/^data:image\/png;base64,(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('The local business logo could not be verified. Correct Settings before printing.');
  }
  const encoded = value.slice('data:image/png;base64,'.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 33 || bytes.length > 131072 || bytes.toString('base64') !== encoded
    || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
    || bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] !== 0) {
    throw new Error('The local business logo could not be decoded safely. Correct Settings before printing.');
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (!width || !height || width > 1024 || height > 1024 || width * height > 1000000) {
    throw new Error('The local business logo exceeds the supported image size. Correct Settings before printing.');
  }
  // Electron's nativeImage is resolved lazily: this module must also load
  // under plain Node (unit tests), where the structural PNG checks above
  // have already validated the bytes. In the Electron main process the
  // decoded-image check runs exactly as before.
  let nativeImage = null;
  try { nativeImage = (await import('electron')).nativeImage || null; } catch { nativeImage = null; }
  if (nativeImage?.createFromDataURL) {
    const image = nativeImage.createFromDataURL(value);
    const size = image.getSize();
    if (image.isEmpty() || size.width !== width || size.height !== height) {
      throw new Error('The local business logo could not be decoded safely. Correct Settings before printing.');
    }
  }
  return value;
}

/**
 * @param {Record<string, unknown>} result The local client first checks the HTTP response as a plain object.
 * @param {LocalReceiptRuntimeStatusExpectedView} status Status already checked by the caller.
 * @param {string} label
 * @returns {unknown} Data is deliberately left unvalidated at this boundary.
 */
function verifiedQueryData(result, status, label) {
  // Type-only views: the checks below continue to reject the same malformed
  // envelopes; no property value is treated as validated by these annotations.
  const scope = /** @type {Record<string, unknown> | null | undefined} */ (result?.scope);
  const staff = /** @type {LocalReceiptStatusStaffExpectedView | null | undefined} */ (status?.staff);
  if (result?.ok !== true || result?.complete !== true
    || (/** @type {Record<string, unknown> | null | undefined} */ (result?.pagination))?.has_more !== false
    || (/** @type {Record<string, unknown> | null | undefined} */ (result?.pagination))?.next_cursor !== null
    || !Number.isSafeInteger(result?.snapshot_watermark) || (/** @type {number} */ (result.snapshot_watermark)) < 0
    || !Array.isArray(result?.unavailable) || (/** @type {unknown[]} */ (result.unavailable)).length !== 0
    || !scope || scope.business_id !== status?.business_id || scope.outlet_id !== status?.outlet_id
    || scope.device_id !== status?.device_id || scope.actor_staff_id !== staff?.staff_id
    || typeof scope.role !== 'string' || scope.role !== staff?.role) {
    throw new Error(`The local authority could not verify the ${label} in the signed-in Bar outlet. Printing was not attempted.`);
  }
  return result.data;
}

/**
 * Re-read the sale and current Bar identity through the authenticated local
 * authority before sending anything to the printer. The renderer supplies
 * only the sale ID; amounts and receipt content come from scoped service reads.
 * @param {{runtime: {query: (name: string, filters: Record<string, unknown>) => Promise<Record<string, unknown>>, status: () => unknown}, saleId: string, printer: (request: Record<string, unknown>) => Promise<Record<string, unknown>>}} options
 */
export async function printVerifiedLocalBarReceipt({ runtime, saleId, printer }) {
  if (typeof saleId !== 'string' || !UUID_RE.test(saleId)) {
    throw new Error('A valid local sale ID is required to print a receipt.');
  }
  // Type-only consumer view; the guard below, not this assertion, decides whether printing may proceed.
  const status = /** @type {LocalReceiptRuntimeStatusExpectedView} */ (runtime.status());
  if (status?.authority_mode !== 'bar_local' || status.configured !== true
    || status.session_active !== true || !UUID_RE.test(String(status.business_id || ''))
    || !UUID_RE.test(String(status.outlet_id || '')) || !UUID_RE.test(String(status.device_id || ''))
    || !status.staff || !UUID_RE.test(String(status.staff.staff_id || ''))
    || typeof status.staff.role !== 'string') {
    throw new Error('Sign in to the local Bar before printing a receipt.');
  }

  const response = await runtime.query('sale.get', { sale_id: saleId });
  // This expected-data view follows `build_receipt`'s JSON row shape; the
  // validation immediately below remains authoritative for print eligibility.
  const receipt = /** @type {LocalReceiptExpectedView} */ (
    verifiedQueryData(response, status, 'saved receipt')
  );
  if (!receipt || receipt.sale_id !== saleId || !Number.isSafeInteger(Number(receipt.receipt_number))
    || Number(receipt.receipt_number) < 1 || typeof receipt.receipt_series !== 'string'
    || !RECEIPT_SERIES_RE.test(receipt.receipt_series) || !safeMoney(receipt.total)
    || !safeMoney(receipt.subtotal)
    || !safeMoney(receipt.tax) || !safeMoney(receipt.discount) || !safeMoney(receipt.tip)
    || (receipt.tax_mode != null && !['inclusive', 'exclusive'].includes(receipt.tax_mode))
    || !Array.isArray(receipt.lines) || receipt.lines.length > 500
    || !Array.isArray(receipt.tenders) || receipt.tenders.length > 50) {
    throw new Error('The local authority did not return a complete verified receipt. Printing was not attempted.');
  }
  if (receipt.tax_mode === 'inclusive'
    && (!safeMoney(receipt.gross_subtotal) || !safeMoney(receipt.gross_discount)
      || receipt.lines.some((line) => line?.tax_included !== true
        || !Number.isSafeInteger(line?.tax_config_version) || (/** @type {number} */ (line.tax_config_version)) < 1
        || !safeMoney(line?.gross_subtotal) || !safeMoney(line?.gross_discount) || !safeMoney(line?.line_total)))) {
    throw new Error('The saved receipt is missing its included-tax snapshots. Refresh Sales; do not ring the sale again.');
  }

  const profileResult = await runtime.query('business.profile', {});
  // Expected response view from the local business profile query. Its values
  // are still checked by the existing conditions before they are printed.
  const profileData = /** @type {LocalBusinessProfileExpectedView} */ (
    verifiedQueryData(profileResult, status, 'business receipt profile')
  );
  const profile = profileData?.profile;
  if (!profileData || profileData.id !== status.business_id || typeof profileData.name !== 'string'
    || !profileData.name.trim() || typeof profileData.currency !== 'string'
    || !/^[A-Z]{3}$/.test(profileData.currency) || !profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('The local Bar business identity could not be verified. Correct Settings before printing.');
  }
  const profileLimits = { company_name: 200, address: 240, city: 120, country: 120, phone: 80, email: 254, website: 240, vat_number: 80 };
  for (const [key, limit] of Object.entries(profileLimits)) {
    // ES2021's checked lib omits this existing Node builtin; the view is erased.
    if ((/** @type {typeof Object & { hasOwn(object: object, property: PropertyKey): boolean }} */ (Object)).hasOwn(profile, key)
      && (typeof profile[key] !== 'string' || profile[key].length > limit)) {
      throw new Error('A local Bar receipt identity field is malformed. Correct Settings before printing.');
    }
  }
  const footer = receipt.receipt_footer_snapshot;
  const footerVersion = receipt.receipt_footer_version;
  const footerIsCurrent = typeof footer === 'string' && footer.length <= 500
    && Number.isSafeInteger(footerVersion) && (/** @type {number} */ (footerVersion)) > 0;
  const footerIsHistoricallyUnknown = footer === null && footerVersion === null;
  if (!footerIsCurrent && !footerIsHistoricallyUnknown) {
    throw new Error('The saved receipt footer snapshot could not be verified. Refresh Sales; do not ring the sale again.');
  }

  const deviceResult = await runtime.query('device.receipt_profile', { outlet_id: status.outlet_id });
  // Expected response view from the local device settings query; the existing
  // guard below still validates the settings that affect printing.
  const deviceData = /** @type {LocalReceiptDeviceExpectedView} */ (
    verifiedQueryData(deviceResult, status, 'POS device receipt settings')
  );
  const preferences = deviceData?.preferences;
  if (!deviceData || !Number.isSafeInteger(deviceData.version) || deviceData.version < 0
    || !preferences || typeof preferences !== 'object' || Array.isArray(preferences)
    || (preferences.receipt_print_mode !== undefined && !['windows', 'escpos'].includes(preferences.receipt_print_mode))
    || (preferences.receipt_paper_width !== undefined && !['58mm', '80mm', 'A4'].includes(preferences.receipt_paper_width))
    || (preferences.receipt_printer_name !== undefined && typeof preferences.receipt_printer_name !== 'string')) {
    throw new Error('Receipt settings could not be verified for this POS computer. Open Manage > System Health > Devices and refresh before printing.');
  }
  const localDeviceSettings = normalizePosHardwareSettings(preferences);

  const legalName = typeof profile.company_name === 'string' ? profile.company_name.trim() : '';
  const operatingName = profileData.name.trim();
  const logoDataUrl = await verifiedLogo(profile);
  const order = {
    _authority_mode: 'bar_local',
    receipt_number: `${receipt.receipt_series}-${receipt.receipt_number}`,
    created_at: receipt.created_at,
    tax_mode: receipt.tax_mode,
    gross_total: receipt.tax_mode === 'inclusive' ? receipt.gross_subtotal : receipt.subtotal,
    discount_total: receipt.tax_mode === 'inclusive' ? receipt.gross_discount : receipt.discount,
    tax_total: receipt.tax,
    tip_total: receipt.tip,
    total: receipt.total,
    payment_method: receipt.tenders[0]?.method || 'Tender unavailable',
    payment_breakdown: receipt.tenders.map((tender) => ({ method: tender.method, amount: tender.amount, reference: tender.reference })),
    pos_order_items: receipt.lines.map((line) => ({
      item_name: line.name,
      quantity: line.quantity,
      unit_price: line.unit_price,
      line_total: line.line_total,
      modifiers: Array.isArray(line.modifiers) ? (/** @type {(LocalReceiptModifierExpectedView | null | undefined)[]} */ (line.modifiers)).map((modifier) => ({ name: modifier?.option_name || modifier?.name })).filter((modifier) => modifier.name) : [],
      item_notes: line.notes
    }))
  };
  const business = {
    lodge_name: legalName || operatingName,
    company_name: legalName && legalName !== operatingName ? operatingName : '',
    address: profile.address || '',
    city: profile.city || '',
    country: profile.country || '',
    phone: profile.phone || '',
    // This is printed as business contact information, not used to deliver a receipt.
    email: profile.email || '',
    website: profile.website || '',
    vat_number: profile.vat_number || '',
    currency: profileData.currency,
    logo_data_url: logoDataUrl,
    ...(footerIsCurrent ? { receipt_footer: footer } : {})
  };
  const receiptView = {
    ...receipt,
    display_receipt_number: `${receipt.receipt_series}-${receipt.receipt_number}`,
    receipt_currency: profileData.currency,
    business_identity: {
      name: operatingName,
      company_name: legalName,
      address: [profile.address, profile.city, profile.country].filter(Boolean).join(', '),
      phone: profile.phone || '', email: profile.email || '', website: profile.website || '',
      vat_number: profile.vat_number || '', logo_data_url: logoDataUrl,
      receipt_footer: footerIsCurrent ? footer : null
    }
  };

  if (localDeviceSettings.receipt_print_mode === 'windows') {
    return {
      success: true,
      message: 'Windows printer mode - use browser print',
      receipt: receiptView
    };
  }

  const result = await printer({ order, business, settings: localDeviceSettings, openDrawer: false, includeWebsite: true, defaultFooter: false });
  return result?.success === true ? { ...result, receipt: receiptView } : result;
}
