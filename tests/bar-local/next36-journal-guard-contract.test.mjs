import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('0298 reconciles posted cost against source before accumulating profit', async () => {
  const source = await readFile(new URL('../../services/bar-local/qualification/next36-briefing-v2/accounting.sql', import.meta.url), 'utf8')
  const migration = await readFile(new URL('../../services/bar-local/db/migrations/0298_published_briefing_accounting.sql', import.meta.url), 'utf8')
  const guard = 'IF bar_local.sale_source_cogs_amount(j.source_id,j.operation_id) IS DISTINCT FROM cost THEN RETURN NULL; END IF;'
  const accumulation = 'total_rev:=total_rev+rev; total_cost:=total_cost+cost;'
  for (const sql of [source, migration]) {
    assert.equal(sql.split(guard).length, 2)
    assert.ok(sql.indexOf(guard) < sql.indexOf(accumulation))
    assert.ok(sql.indexOf(guard) > sql.indexOf('IF valid IS DISTINCT FROM true OR balance IS DISTINCT FROM 0'))
  }
})
