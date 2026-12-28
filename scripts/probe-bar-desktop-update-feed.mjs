// Read-only opt-in probe of the actual desktop updater transport. No download
// or installation is possible from this probe. It does not prove a manager
// session or a signed upgrade.
import { createLocalDesktopReleaseController } from '../src/main/bar-local/desktopReleaseTransport.js'
import { readFile } from 'node:fs/promises'

if (!process.argv.includes('--run')) {
  console.error('Use --run to query the hospitality POS public release metadata.')
  process.exit(2)
}
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
const requests = []
const transport = createLocalDesktopReleaseController({
  productId: 'hospitality-pos', currentVersion: () => version, trust: () => null,
  stagingDir: () => { throw Error('Read-only probe cannot stage files') },
  authorize: async () => false, authorizeCheck: async () => true,
  fetchImpl: async (url, options) => {
    if (url !== 'https://api.github.com/repos/Rabafi/boroko-hospitality-pos-releases/releases/latest') {
      throw Error('Read-only probe permits release metadata only')
    }
    const response = await fetch(url, { ...options, signal: AbortSignal.any([options.signal, AbortSignal.timeout(20000)]) })
    requests.push({ host: new URL(url).host, status: response.status })
    return response
  }
})
const result = await transport.check()
console.log(JSON.stringify({ recorded_at: new Date().toISOString(), version, channel: 'Rabafi/boroko-hospitality-pos-releases',
  requests, result, signed_upgrade_proved: false, installed: false }, null, 2))
if (!requests.some(request => request.status === 200)) process.exitCode = 1
