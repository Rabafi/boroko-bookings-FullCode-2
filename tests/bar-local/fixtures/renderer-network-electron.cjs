const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

app.setPath('userData', process.argv[3])
app.disableHardwareAcceleration()
// The isolated Windows test runner cannot start Chromium's sandbox. Production
// BrowserWindows retain their configured sandbox settings.
for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync', 'no-first-run', 'no-sandbox']) app.commandLine.appendSwitch(flag)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * 127.0.0.1, EXCLUDE localhost, EXCLUDE 127.0.0.1')
app.commandLine.appendSwitch('no-proxy-server')

app.whenReady().then(async () => {
  const { installBarRendererNetworkGuard } = await import(pathToFileURL(process.argv[2]).href)
  let requests = 0, workspace = 'local_bar', generation = 1
  const server = http.createServer((_req, res) => { requests++; res.writeHead(200, { 'access-control-allow-origin': '*' }); res.end('fixture') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const target = `http://127.0.0.1:${server.address().port}/fixture`
  const page = http.createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: target }); res.end(); return }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><html><head><title>Fixture</title></head><body>Fixture</body></html>')
  })
  await new Promise(resolve => page.listen(0, '127.0.0.1', resolve))
  const document = `http://127.0.0.1:${page.address().port}/`
  const file = pathToFileURL(path.join(__dirname, 'renderer-network-page.html')).href
  const track = installBarRendererNetworkGuard(session.defaultSession.webRequest, () => workspace, document, () => generation, file)
  const window = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } })
  track(window.webContents)
  const fetchFromPage = () => window.webContents.executeJavaScript(`fetch(${JSON.stringify(target)}).then(r=>r.text()).catch(()=>null)`)
  try {
    await window.loadURL(file)
    assert.equal(await fetchFromPage(), null)
    assert.equal(requests, 0)
    await window.loadURL(document)
    assert.equal(await fetchFromPage(), null)
    const redirect = await window.webContents.executeJavaScript(`fetch(${JSON.stringify(document + 'redirect')}).then(r=>r.text()).catch(()=>null)`)
    assert.equal(redirect, null)
    assert.equal(requests, 0)
    workspace = 'cloud'; generation++
    assert.equal(await fetchFromPage(), null)
    assert.equal(requests, 0)
    await window.loadURL(file)
    assert.equal(await fetchFromPage(), 'fixture')
    assert.equal(requests, 1)
    workspace = 'local_bar'; generation++
    assert.equal(await fetchFromPage(), null)
    assert.equal(requests, 1)
    process.stdout.write(JSON.stringify({ electron: process.versions.electron, localRequests: 0, authorizedCloudFixtureRequests: 1, switchBackRequests: 0 }) + '\n')
  } finally { window.destroy(); server.close(); page.close() }
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
