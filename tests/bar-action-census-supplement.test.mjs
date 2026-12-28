import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { parse } = require('@babel/parser')
const traverse = require('@babel/traverse').default
const review = JSON.parse(fs.readFileSync('tests/fixtures/bar-action-census-followup-2026-12-22.json', 'utf8'))

test('newly reachable sources retain their reviewed control and listener boundaries', () => {
  for (const entry of review.files) {
    const source = fs.readFileSync(entry.file)
    const normalized = source.toString('utf8').replace(/\r\n/g, '\n')
    assert.equal(crypto.createHash('sha256').update(normalized).digest('hex').toUpperCase(), entry.sha256_lf,
      `${entry.file} changed; repeat the semantic review`)
    assert.ok(fs.existsSync(entry.behavior_test), `Missing behavior coverage ${entry.behavior_test}`)
    const ast = parse(source.toString('utf8'), { sourceType: 'module', plugins: ['jsx', 'typescript'] })
    let controls = 0
    const listeners = []
    traverse(ast, {
      JSXOpeningElement({ node }) {
        const tag = node.name.name
        const events = node.attributes.filter(a => a.type === 'JSXAttribute' && /^on[A-Z]/.test(a.name.name))
        const isTillDialog = entry.file.endsWith('/HposTillOperatorDialog.jsx')
        const isDialogSection = isTillDialog && tag === 'section' && node.attributes.some(a =>
          a.type === 'JSXAttribute' && a.name.name === 'role' && a.value?.value === 'dialog')
        if (['button', 'input', 'select', 'textarea', 'a', 'form'].includes(tag) || events.length || isDialogSection) controls++
        if (isDialogSection) {
          assert.ok(node.attributes.some(a => a.type === 'JSXAttribute' && a.name.name === 'tabIndex' &&
            source.toString('utf8').slice(a.start, a.end) === 'tabIndex={-1}'))
        }
        if (entry.file.endsWith('/LocalSlowMoverReview.jsx') && tag === 'select') {
          assert.ok(events.some(a => a.name.name === 'onChange' &&
            /setDays\(Number\(event\.target\.value\)\)/.test(source.toString('utf8').slice(a.start, a.end))))
        }
        if (entry.file.endsWith('/LocalSlowMoverReview.jsx') && tag === 'button') {
          assert.ok(events.some(a => a.name.name === 'onClick' &&
            /setRefresh\(value => value \+ 1\)/.test(source.toString('utf8').slice(a.start, a.end))))
          assert.ok(node.attributes.some(a => a.type === 'JSXAttribute' && a.name.name === 'disabled' &&
            source.toString('utf8').slice(a.start, a.end) === 'disabled={loading}'))
        } else if (entry.file.endsWith('/CataloguePriceBatch.jsx') && tag === 'button') {
          assert.ok(events.some(a => a.name.name === 'onClick'), 'Price review actions need an explicit handler')
        } else if (isTillDialog && tag === 'button') {
          assert.ok(events.some(a => a.name.name === 'onClick' &&
            /onClose|onStaff|append|onPin|onConfirm/.test(source.toString('utf8').slice(a.start, a.end))))
        } else if (tag === 'button') {
          assert.equal(entry.file.endsWith('/StockMovementReview.jsx'), true)
          assert.ok(events.some(a => a.name.name === 'onClick' &&
            /review\(\)/.test(source.toString('utf8').slice(a.start, a.end))))
          assert.ok(node.attributes.some(a => a.type === 'JSXAttribute' && a.name.name === 'disabled' &&
            /!businessId.*!outletId.*!actorStaffId.*!productId/.test(source.toString('utf8').slice(a.start, a.end))))
        }
      },
      CallExpression({ node }) {
        const callee = node.callee
        if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
          if (['addEventListener', 'removeEventListener'].includes(callee.property.name)) {
            assert.ok(entry.file.endsWith('/useBarDialogKeyboard.js'), `New listener in ${entry.file} requires review`)
            assert.equal(callee.object.type, 'Identifier')
            assert.equal(callee.object.name, 'document')
            assert.deepEqual(node.arguments.map(arg => arg.type === 'StringLiteral' ? arg.value :
              arg.type === 'Identifier' ? arg.name : arg.type === 'BooleanLiteral' ? arg.value : arg.type),
            ['keydown', 'handleKey', true])
            listeners.push(callee.property.name)
          }
        }
      }
    })
    assert.equal(controls, entry.jsx_controls, entry.file)
    if (entry.file.endsWith('/CataloguePriceBatch.jsx')) {
      assert.doesNotMatch(normalized, /<input[^>]*type=["']date["']/)
      assert.match(normalized, /effective_date: null/)
      assert.match(normalized, /effective_date: result\.data\.effective_date/)
      assert.match(normalized, /Future dates cannot be scheduled here/)
      assert.ok(normalized.includes('!catalogueVerified') && normalized.includes('generation.current !== started'))
      assert.ok(normalized.includes('requestApprovalForCommand') && normalized.includes('retryOperation'))
      const menu = fs.readFileSync('src/renderer/src/components/hospitality-pos/HposMenu.jsx', 'utf8')
      const reversal = fs.readFileSync('src/renderer/src/components/hospitality-pos/bar-local/CataloguePriceReversal.jsx', 'utf8')
      assert.ok(menu.includes('showModal()') && menu.includes('if (!busy) onDismiss()'))
      assert.ok(reversal.includes('loadVerifiedPriceHistory') && reversal.includes('Confirmed price batch <select'))
      assert.ok(reversal.includes('if (generation.current !== started) return') && reversal.includes('requestApprovalForCommand'))
    }
    if (entry.file.endsWith('/HposTillOperatorDialog.jsx')) {
      assert.ok(normalized.includes('requireAttendance = true'))
      assert.ok(normalized.includes('requireAttendance && Array.isArray(activeStaffIds)'))
      assert.ok(normalized.includes('.slice(0, 12)'))
      assert.ok(normalized.includes('if (busy || !effectiveStaffId) return'))
      assert.ok(normalized.includes('if (error && !busy && barKeyboard) dialogRef.current?.focus()'))
    }
    if (entry.file.endsWith('/useBarDialogKeyboard.js')) {
      assert.deepEqual(listeners, ['addEventListener', 'removeEventListener'])
      assert.ok(normalized.includes(`.closest('.hpos-app-shell[data-bar-only="true"]')`))
      assert.ok(normalized.includes('if (!latest.current.busy) latest.current.onClose?.()'))
    }
  }
})
