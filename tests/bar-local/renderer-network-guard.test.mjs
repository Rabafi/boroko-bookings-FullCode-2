import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { allowBarRendererRequest, barRendererDevOrigins, barRendererCsp, installBarRendererNetworkGuard } from '../../src/main/barRendererNetworkGuard.js'

test('local and unknown workspaces accept only packaged resources and the exact loopback development origin', () => {
  const dev = barRendererDevOrigins('http://127.0.0.1:5173/')
  assert.deepEqual(dev, { http: 'http://127.0.0.1:5173', socket: 'ws://127.0.0.1:5173' })
  for (const value of ['https://example.com', 'http://localhost.evil:5173', 'http://user@localhost:5173', 'file:///tmp/a']) {
    assert.equal(barRendererDevOrigins(value), null, value)
  }
  for (const url of ['file:///C:/app/index.html', 'data:text/plain,ok', 'blob:null/123', 'http://127.0.0.1:5173/a', 'ws://127.0.0.1:5173/hmr']) {
    assert.equal(allowBarRendererRequest(url, 'local_bar', dev), true, url)
  }
  for (const url of ['https://example.com/a', 'wss://example.com/socket', 'http://127.0.0.1:5174',
    'http://192.168.1.3:5173', 'file://server/share', 'blob:https://example.com/id', 'ftp://example.com']) {
    assert.equal(allowBarRendererRequest(url, 'unverified', dev), false, url)
    assert.equal(allowBarRendererRequest(url, 'cloud', dev), true, url)
  }
  assert.match(barRendererCsp(dev), /connect-src 'self' ws:\/\/127\.0\.0\.1:5173/)
  assert.match(barRendererCsp(dev), /script-src 'self' 'unsafe-inline'/)
  assert.match(barRendererCsp(null), /script-src 'self'(?! 'unsafe-inline')/)
  assert.doesNotMatch(barRendererCsp(null), /https:|wss:|ws:/)
})

test('workspace switches fence old documents until the new cloud document commits', () => {
  let state = 'chooser'
  let generation = 1
  let before, headers
  const requests = {
    onBeforeRequest: (_filter, listener) => { before = listener },
    onHeadersReceived: (_filter, listener) => { headers = listener }
  }
  const track = installBarRendererNetworkGuard(requests, () => state, undefined, () => generation, 'file:///C:/app/index.html')
  const scripts = []
  const window = new EventEmitter(); window.id = 7
  window.executeJavaScript = async script => { scripts.push(script) }
  track(window)
  const cancel = (url, id = 7) => { let result; before({ url, webContentsId: id }, (v) => { result = v.cancel }); return result }
  const csp = (url) => { let result; headers({ url, webContentsId: 7, resourceType: 'mainFrame', responseHeaders: { 'content-security-policy': ['existing'] } }, (v) => { result = v }); return result }
  assert.equal(cancel('https://example.com'), true)
  state = 'local_bar'; generation++
  window.emit('did-navigate', {}, 'file:///C:/app/index.html')
  // Windows Chromium does not amend file:// response headers. The packaged
  // document receives its policy at dom-ready, with interception active first.
  assert.deepEqual(csp('file:///C:/app/index.html'), {})
  window.emit('dom-ready')
  assert.equal(scripts.length, 1)
  const metas = []
  runInNewContext(scripts[0], { document: {
    createElement: () => ({}), head: { appendChild: meta => metas.push(meta) }
  } })
  assert.equal(metas[0].httpEquiv, 'Content-Security-Policy')
  assert.equal(metas[0].content, barRendererCsp(null))
  assert.equal(cancel('https://example.com/early'), true)
  state = 'cloud'; generation++
  assert.equal(cancel('https://example.com'), true)
  window.emit('did-navigate', {}, 'https://example.com')
  assert.equal(cancel('https://example.com'), true)
  window.emit('did-navigate', {}, 'file:///C:/app/index.html#home')
  assert.equal(cancel('https://example.com'), false)
  window.emit('dom-ready')
  assert.equal(scripts.length, 1, 'a committed cloud document keeps its normal policy')
  assert.equal(cancel('https://example.com', 8), true)
  assert.deepEqual(csp('file:///C:/app/index.html'), {})
  state = 'switching'
  assert.equal(cancel('https://example.com'), true)
  state = 'cloud'; generation++
  assert.equal(cancel('https://example.com'), true)
  window.emit('destroyed')
  assert.equal(cancel('https://example.com'), true)
})

test('development documents retain existing CSP headers and receive the local policy', () => {
  let state = 'local_bar', before, headers
  const requests = {
    onBeforeRequest: (_filter, listener) => { before = listener },
    onHeadersReceived: (_filter, listener) => { headers = listener }
  }
  const devUrl = 'http://127.0.0.1:5173/'
  const track = installBarRendererNetworkGuard(requests, () => state, devUrl, () => 1, devUrl)
  const window = new EventEmitter(); window.id = 9; track(window)
  let response
  headers({ url: devUrl, webContentsId: 9, resourceType: 'mainFrame',
    responseHeaders: { 'content-security-policy': ['existing'] } }, result => { response = result })
  assert.deepEqual(response.responseHeaders['content-security-policy'], ['existing', barRendererCsp(barRendererDevOrigins(devUrl))])
  assert.match(response.responseHeaders['content-security-policy'][1], /script-src 'self' 'unsafe-inline'/)
  let cancelled
  before({ url: 'https://example.com', webContentsId: 9 }, result => { cancelled = result.cancel })
  assert.equal(cancelled, true)
  state = 'cloud'
  window.emit('did-navigate', {}, devUrl)
  headers({ url: devUrl, webContentsId: 9, resourceType: 'mainFrame', responseHeaders: {} }, result => { response = result })
  assert.deepEqual(response, {})
})
