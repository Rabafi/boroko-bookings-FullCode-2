import { array, dateString, enumeration, fail, integer, keys, longText, money, object, optionalUuid, string, uuid } from './validation.js'
import type { Payload } from './validation.js'

const REQUEST_KEYS = ['ids','method','amount','effective_date','tax_basis','rounding']

function request(payload: Payload, preview: boolean) {
  const ids = array(payload.ids, 'ids', { min: 1, max: 200 }).map((id, index) => uuid(id, `ids[${index}]`))
  if (new Set(ids).size !== ids.length) fail('ids', 'must contain distinct products')
  const method = enumeration(payload.method, 'method', ['fixed','percent'])
  const amount = string(payload.amount, 'amount', { min: 1, max: 12, pattern: /^-?(?:0|[1-9]\d{0,5})(?:\.\d{1,4})?$/ })
  if (Number(amount) === 0 || Math.abs(Number(amount)) > 100000 || (method === 'percent' && Number(amount) <= -100)) {
    fail('amount', 'must be a nonzero supported change')
  }
  return { ids, method, amount, effective_date: preview && payload.effective_date == null ? null : dateString(payload.effective_date, 'effective_date'),
    tax_basis: enumeration(payload.tax_basis, 'tax_basis', ['inclusive','exclusive']), rounding: enumeration(payload.rounding, 'rounding', ['half_up']) }
}

export function validateCataloguePricePreview(payload: Payload) {
  object(payload, 'filters'); keys(payload, 'filters', REQUEST_KEYS)
  return request(payload, true)
}

export function validateCataloguePriceBatch(payload: Payload) {
  object(payload, 'payload'); keys(payload, 'payload', [...REQUEST_KEYS, 'rows','tax_version','preview_hash','reason','approval_id'])
  const basis = request(payload, false)
  const rows = array(payload.rows, 'rows', { min: 1, max: 200 }).map((value, index) => {
    const row = object(value, `rows[${index}]`)
    keys(row, `rows[${index}]`, ['product_id','expected_version','old_price','new_price'])
    return { product_id: uuid(row.product_id, 'product_id'), expected_version: integer(row.expected_version, 'expected_version', { min: 1 }),
      old_price: money(row.old_price, 'old_price', { allowZero: true }), new_price: money(row.new_price, 'new_price') }
  })
  if (rows.length !== basis.ids.length || new Set(rows.map((row) => row.product_id)).size !== rows.length
    || rows.some((row) => !basis.ids.includes(row.product_id))) fail('rows', 'must match the selected product IDs exactly')
  return { ...basis, rows, tax_version: integer(payload.tax_version, 'tax_version', { min: 1 }),
    preview_hash: string(payload.preview_hash, 'preview_hash', { pattern: /^[0-9a-f]{64}$/, max: 64 }),
    reason: longText(payload.reason, 'reason', 500), approval_id: optionalUuid(payload.approval_id, 'approval_id') }
}

export function validateCataloguePriceReversalPreview(payload: Payload) {
  object(payload, 'filters'); keys(payload, 'filters', ['source_operation_id'])
  return { source_operation_id: uuid(payload.source_operation_id, 'source_operation_id') }
}

export function validateCataloguePriceReversal(payload: Payload) {
  object(payload, 'payload'); keys(payload, 'payload', ['source_operation_id','preview_hash','reason','approval_id'])
  return { source_operation_id: uuid(payload.source_operation_id, 'source_operation_id'),
    preview_hash: string(payload.preview_hash, 'preview_hash', { pattern: /^[0-9a-f]{64}$/, max: 64 }),
    reason: longText(payload.reason, 'reason', 500), approval_id: optionalUuid(payload.approval_id, 'approval_id') }
}
