// Preserve normal keyboard navigation and clear any partial wedge buffer when
// focus or a shortcut belongs to the operator. Shift alone is allowed because
// keyboard-wedge scanners use it to emit uppercase and punctuation.
export function passScannerKeyToPage(event, bufferedLength, minLength, prefix = '') {
  if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return true
  if (event.key === ' ') return true
  if (event.key === '/' && bufferedLength === 0 && !String(prefix).startsWith('/')) return true
  if (['Enter', 'NumpadEnter', 'Tab'].includes(event.key) && bufferedLength < minLength) return true
  return false
}
