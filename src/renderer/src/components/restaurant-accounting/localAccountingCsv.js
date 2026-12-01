// @ts-check

const SAFE_NUMERIC = /^-?\d+(?:\.\d+)?$/
const FORMULA_PREFIX = /^[\s\u0000-\u001f]*[=+@]/

function csvCell(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('The local export contains a non-finite number.')
    return String(value)
  }
  let text = String(value)
  if (FORMULA_PREFIX.test(text) || (/^[\s\u0000-\u001f]*-/.test(text) && !SAFE_NUMERIC.test(text.trim()))) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}

/** Download a locally verified, flat CSV without sending accounting data to a hosted exporter. */
export function downloadLocalAccountingCsv({ fileName, headers, rows }) {
  if (!Array.isArray(headers) || headers.length === 0 || !Array.isArray(rows)) {
    throw new Error('The local export data is incomplete.')
  }
  if (rows.length > 100000 || rows.some((row) => !Array.isArray(row) || row.length !== headers.length)) {
    throw new Error('The local export exceeds the safe row limit or has an invalid row.')
  }
  const safeName = String(fileName || 'accounting-export').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'accounting-export'
  const content = '\uFEFF' + [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${safeName}.csv`
  link.style.display = 'none'
  document.body.appendChild(link)
  try { link.click() } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}
