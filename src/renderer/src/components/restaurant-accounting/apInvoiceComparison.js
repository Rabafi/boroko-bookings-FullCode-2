import { calculateApLine } from './apExactAmounts.js'

// Comparison never changes the submitted invoice number. Leading zeroes and
// punctuation are significant. The server remains the uniqueness authority.
export function invoiceComparisonKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function moneyCents(value) {
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(String(value ?? ''))
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0')) : null
}

export function compareLocalApInvoice({ supplierId, invoiceNumber, invoiceDate, lines, bills }) {
  if (!supplierId || !Array.isArray(bills)) return { exact: [], similar: [] }
  const key = invoiceComparisonKey(invoiceNumber)
  let total = null
  try {
    if (Array.isArray(lines) && lines.length) {
      total = lines.reduce((sum, line) => {
        const amount = calculateApLine(line)
        return sum + amount.subtotal + amount.tax
      }, 0n)
    }
  } catch { /* An incomplete draft cannot establish an amount match. */ }
  const exact = [], similar = []
  for (const bill of bills) {
    if (!bill || bill.supplier_id !== supplierId || typeof bill.id !== 'string') continue
    if (key && invoiceComparisonKey(bill.bill_number) === key) {
      exact.push(bill)
    } else if (key && total !== null && /^\d{4}-\d{2}-\d{2}$/.test(String(invoiceDate))
      && bill.bill_date === invoiceDate && bill.currency === 'BWP' && moneyCents(bill.total) === total) {
      similar.push(bill)
    }
  }
  return { exact, similar }
}

// Match the storage key used by runIdempotent. A retained key may represent
// a committed operation whose reply was lost, so it must remain retryable.
export function hasPendingLocalInvoiceRetry(storage, sessionStorage, supplierId, rawNumber) {
  const key = `restaurant-accounting:pending:bill:${supplierId}:${rawNumber}`
  return Boolean(storage.getItem(key) || sessionStorage.getItem(key))
}
