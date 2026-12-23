import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { archivePath, parseListing, compareInventory, directoryInventory, verifyArchive } from '../../scripts/verify-bar-app-archive-inventory.mjs'

const listing = (...blocks) => `7-Zip\n----------\n${blocks.join('\n\n')}\n`
const file = (name, size = 3, crc = '352441C2') => `Path = ${name}\nSize = ${size}\nCRC = ${crc}\nAttributes = A`

test('listing rejects traversal, case collisions, links and missing CRC', () => {
  for (const name of ['../x', 'C:\\x', '/x', 'a//b', 'a/./b', 'a/../b', 'a. /b']) assert.throws(() => archivePath(name))
  assert.throws(() => parseListing(listing(file('A'), file('a'))), /Duplicate/)
  assert.throws(() => parseListing(listing(`${file('a')}\nSymbolic Link = target`)), /Linked/)
  assert.throws(() => parseListing(listing(file('a', 3, ''))), /CRC/)
  assert.equal(parseListing(listing(file('empty', 0, ''))).get('empty').crc, '00000000')
  assert.equal(parseListing(listing('Path = $PLUGINSDIR/System.dll\nSize = \nAttributes = '), { requireCrc: false }).get('$pluginsdir/system.dll').size, null)
})

test('inventory catches extra, missing, mismatched and differently cased files', () => {
  const archive = parseListing(listing(file('A'), file('missing'), file('bad')))
  const local = new Map([
    ['a', { name: 'a', size: 3, crc: '352441C2', directory: false }],
    ['bad', { name: 'bad', size: 4, crc: '00000000', directory: false }],
    ['extra', { name: 'extra', size: 0, crc: '00000000', directory: false }],
    ['implicit', { name: 'implicit', directory: true }]
  ])
  assert.deepEqual(compareInventory(archive, local), ['Path casing mismatch: A', 'Only in archive: missing', 'Size/CRC mismatch: bad', 'Only in directory: extra'])
})

const sevenZip = process.env.BAR_TEST_7ZIP || 'C:/Program Files/7-Zip/7z.exe'
test('real 7-Zip verifies a small app archive and detects drift', { skip: !existsSync(sevenZip) }, async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'bar-inventory-test-'))
  try {
    const root = path.join(temporary, 'win-unpacked'), archive = path.join(temporary, 'app-64.7z')
    const names = ['resources/app.asar', 'resources/product.json', 'resources/bar-local-server/manifest.json',
      'resources/bar-local-server/server/dist/server.js', 'resources/bar-desktop-update-trust/trust.json', 'fixture.exe']
    for (const name of names) {
      const dest = path.join(root, ...name.split('/'))
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, `fixture ${name}`)
    }
    execFileSync(sevenZip, ['a', archive, '*'], { cwd: root, windowsHide: true, stdio: 'pipe' })
    const proof = await verifyArchive(archive, root, sevenZip)
    assert.equal(proof.files_size_and_crc_checked, names.length)
    assert.equal(Object.keys(proof.key_archive_and_directory_sha256).length, names.length)
    assert.equal((await directoryInventory(root)).get('fixture.exe').sha256, proof.key_archive_and_directory_sha256['fixture.exe'])
    writeFileSync(path.join(root, 'fixture.exe'), 'changed')
    await assert.rejects(verifyArchive(archive, root, sevenZip), /Size\/CRC mismatch/)
  } finally { rmSync(temporary, { recursive: true, force: true }) }
})
