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
    traverse(ast, {
      JSXOpeningElement({ node }) {
        const tag = node.name.name
        const events = node.attributes.filter(a => a.type === 'JSXAttribute' && /^on[A-Z]/.test(a.name.name))
        if (['button', 'input', 'select', 'textarea', 'a', 'form'].includes(tag) || events.length) controls++
        if (entry.file.endsWith('/LocalSlowMoverReview.jsx') && tag === 'select') {
          assert.ok(events.some(a => a.name.name === 'onChange' &&
            /setDays\(Number\(event\.target\.value\)\)/.test(source.toString('utf8').slice(a.start, a.end))))
        }
        if (entry.file.endsWith('/LocalSlowMoverReview.jsx') && tag === 'button') {
          assert.ok(events.some(a => a.name.name === 'onClick' &&
            /setRefresh\(value => value \+ 1\)/.test(source.toString('utf8').slice(a.start, a.end))))
          assert.ok(node.attributes.some(a => a.type === 'JSXAttribute' && a.name.name === 'disabled' &&
            source.toString('utf8').slice(a.start, a.end) === 'disabled={loading}'))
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
          assert.ok(!['addEventListener', 'removeEventListener'].includes(callee.property.name),
            `New listener in ${entry.file} requires review`)
        }
      }
    })
    assert.equal(controls, entry.jsx_controls, entry.file)
  }
})
