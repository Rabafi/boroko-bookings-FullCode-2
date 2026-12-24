import ts from 'typescript'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

// Inspect real JSX syntax so unrelated edits and line moves do not invalidate
// the historical census. Each reviewed effect is pinned separately.
export function inspectTillListeners(text) {
  const source = ts.createSourceFile('HposTerminal.jsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  if (source.parseDiagnostics.length) throw new Error('Till source could not be parsed for listener review.')
  const listeners = []
  function visit(node, effect = null) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useEffect') effect = node
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && ['window', 'document'].includes(node.expression.expression.text)
      && node.expression.name.text === 'addEventListener') {
      const [event, callback, capture] = node.arguments
      const effectText = effect?.getText(source).replaceAll('\r\n', '\n') ?? ''
      listeners.push({ target: node.expression.expression.text, event: event && ts.isStringLiteral(event) ? event.text : '',
        callback: callback?.getText(source) ?? '', capture: capture?.getText(source) ?? '',
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        effectHash: createHash('sha256').update(effectText).digest('hex').toUpperCase(),
        effectText })
    }
    ts.forEachChild(node, child => visit(child, effect))
  }
  visit(source)
  return listeners
}

// Other components also register on media queries and inside imperative
// functions. Pin the enclosing effect or function, including cleanup.
export function inspectGlobalListeners(text, filename) {
  const source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  if (source.parseDiagnostics.length) throw new Error(`Cannot parse ${filename} for listener review.`)
  const result = []
  function visit(node, effect = null, enclosing = null) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useEffect') effect = node
    if (ts.isFunctionLike(node)) enclosing = node
    // The Bar dialog hook is independently inventoried by the census as a
    // keyboard hook call. Pin the call itself without treating its containing
    // component as proof of the caller-specific effects.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useBarDialogKeyboard') {
      const effectText = node.getText(source).replaceAll('\r\n', '\n')
      result.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        target: 'hook/call', event: 'useBarDialogKeyboard', callback: '', capture: '', effectText,
        effectHash: createHash('sha256').update(effectText).digest('hex').toUpperCase() })
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'addEventListener') {
      const [event, callback, capture] = node.arguments
      const effectText = (effect || enclosing)?.getText(source).replaceAll('\r\n', '\n') ?? ''
      result.push({ line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        target: node.expression.expression.getText(source), event: event && ts.isStringLiteral(event) ? event.text : '',
        callback: callback?.getText(source) ?? '', capture: capture?.getText(source) ?? '', effectText,
        effectHash: createHash('sha256').update(effectText).digest('hex').toUpperCase() })
    }
    ts.forEachChild(node, child => visit(child, effect, enclosing))
  }
  visit(source)
  return result
}

// Reviewed against the current Till effects. The full registration inventory
// catches new global listeners, while effect hashes cover the six census
// mappings and their cleanup, conditions and dependencies.
const registrations = [
  'window:pointerdown:onActivity:true', 'window:touchstart:onActivity:true',
  'window:keydown:onActivity:true', 'document:visibilitychange:onVisibilityChange:',
  'document:visibilitychange:handleVisible:', 'document:visibilitychange:handleVisible:',
  'document:visibilitychange:retrigger:', 'window:focus:retrigger:',
  'window:keydown:escape:', 'window:keydown:onKeyDown:true', 'window:keydown:handler:',
  'document:pointerdown:onPointerDown:true', 'document:keydown:trapTab:true'
]
const reviewed = [
  [1858, 'document', 'visibilitychange', 'handleVisible', 'refreshOpenTabs', '2E2D8772DDFE3A988C78570706690D91228A1DE8F33B215EF4BF83FBDF7B4F79'],
  [1901, 'document', 'visibilitychange', 'handleVisible', 'refreshDrawerGate', '74D65EE6505DC4EB72EF5576CA01EAA3E4C168E6ECDF65C3A2CF7640A48E18E0'],
  [2639, 'window', 'keydown', 'onKeyDown', 'handleCompletedScan', '78EBB54518D12BB83C2019B18C744A4D15842E21BCB332067393C60D99120D49'],
  [3433, 'window', 'keydown', 'handler', 'requestPaymentDismiss', '0DBC86CE809A9898C51DE742FD51F2C369872CED0B6DFD995638FB7433C002D8'],
  [3481, 'document', 'pointerdown', 'onPointerDown', 'setShowSearchKeyboard', '1DF0F2FE2EC293BB4D96CA9E55C302908E7DB8E31074C85BFD9C966577481B4A'],
  [3524, 'document', 'keydown', 'trapTab', 'returnFocusTo', '81900F6B2A66A5C6E5C50F9ACE4404235E88191652534E375E84644EB52C7530']
]

export function reviewedTillListenerMappings(text) {
  const listeners = inspectTillListeners(text)
  assert.deepEqual(listeners.map(x => [x.target, x.event, x.callback, x.capture].join(':')), registrations,
    'Till global listener inventory changed; review the census.')
  return reviewed.map(([oldLine, target, event, callback, marker, hash]) => {
    const matches = listeners.filter(x => x.target === target && x.event === event && x.callback === callback && x.effectText.includes(marker))
    assert.equal(matches.length, 1, `Expected one reviewed ${callback} effect for ${marker}.`)
    assert.equal(matches[0].effectHash, hash, `The ${marker} effect changed; review its behavior and cleanup.`)
    return { oldLine, currentLine: matches[0].line }
  })
}
