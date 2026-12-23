import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'

// Dynamic imports let the red run report the absent implementations independently.
const transport = () => import('./machines-ssh.mjs')
const version = '1.2.3'
const token = 'a'.repeat(64)

test('SSH destinations are argument-safe and preserve aliases, usernames and ports', async () => {
  const { parseSshDestination } = await transport()
  assert.deepEqual(parseSshDestination('work-box'), { target: 'work-box', port: null })
  assert.deepEqual(parseSshDestination('jane@example.com:2222'), { target: 'jane@example.com', port: 2222 })
  assert.deepEqual(parseSshDestination('jane@[2001:db8::1]:22'), { target: 'jane@2001:db8::1', port: 22 })
  for (const value of ['-oProxyCommand=x', 'jane@-x', 'jane@', 'work box', 'work;id', 'work:0', 'work:65536', 'work:22:11', 'work\n', 'ssh://work', '%h', 'jane@a@b', '[::invalid]']) {
    assert.throws(() => parseSshDestination(value), /SSH destination/)
  }
})

const rig = async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-ssh-test-'))
  const ssh = join(directory, 'ssh')
  const calls = join(directory, 'calls')
  const mode = join(directory, 'mode')
  const statusData = join(directory, 'status')
  const pidFile = join(directory, 'tunnel')
  await writeFile(ssh, '#!' + process.execPath + '\n' + await readFile(new URL('../test/fixtures/fake-machines-ssh.cjs', import.meta.url), 'utf8'))
  await chmod(ssh, 0o700)
  await writeFile(mode, 'ready')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const options = { version, protocolVersion: 1, env: { ...process.env, PATH: directory, HD_SSH_CALLS: calls,
    HD_SSH_MODE: mode, HD_SSH_STATUS: statusData, HD_SSH_TUNNEL: pidFile }, retryMs: 25 }
  return { options, mode, statusData, pidFile, calls }
}

test('fake SSH reports installation, status, compatibility, key trust and authentication failures', async t => {
  const { checkMachine } = await transport()
  const { options, mode, statusData, calls } = await rig(t)
  await writeFile(statusData, JSON.stringify({ version, port: 43111, token, protocolVersion: 1 }))
  const check = () => checkMachine('jane@work:2222', options)
  assert.equal((await check()).state, 'ready')
  for (const [failure, state] of [['missing', 'not-installed'], ['stopped', 'not-running'], ['key', 'not-connected'], ['auth', 'not-connected'], ['network', 'not-connected'], ['bad-status', 'not-connected']]) {
    await writeFile(mode, failure)
    const reply = await check()
    assert.equal(reply.state, state, failure)
    if (failure === 'missing') assert.equal(reply.command, 'sh ./harnessdesk-host/install.sh')
    if (failure === 'key' || failure === 'auth') {
      assert.match(reply.detail, /Connect once in Terminal, then try again/)
      assert.equal(reply.command, 'ssh -p 2222 -- jane@work')
    }
  }
  await writeFile(mode, 'ready')
  for (const mismatched of [{ version: '1.2.4', protocolVersion: 1 }, { version, protocolVersion: 2 }]) {
    await writeFile(statusData, JSON.stringify({ ...mismatched, port: 43111, token }))
    assert.equal((await check()).state, 'different-version')
  }
  assert.match((await checkMachine('work', { ...options, env: { PATH: '' } })).detail, /SSH is unavailable/)
  const args = JSON.parse((await readFile(calls, 'utf8')).split('\n')[0])
  assert.ok(args.includes('BatchMode=yes'))
  assert.deepEqual(args.slice(-3, -1), ['--', 'jane@work'])
})

const until = async predicate => {
  for (let n = 0; n < 160; n++) {
    if (await predicate()) return
    await wait(25)
  }
  assert.fail('Timed out waiting for the tunnel')
}

test('the tunnel keeps its origin on recovery, refuses foreign origins and releases only its SSH process', async t => {
  const { connectMachine } = await transport()
  const { options, statusData, pidFile, calls } = await rig(t)
  const upstream = createServer((req, res) => {
    assert.equal(req.headers.host, '127.0.0.1:' + upstream.address().port)
    res.end('remote')
  })
  upstream.on('upgrade', (req, socket) => {
    assert.equal(req.headers.origin, 'http://127.0.0.1:' + upstream.address().port)
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => upstream.close())
  await writeFile(statusData, JSON.stringify({ version, port: upstream.address().port, token, protocolVersion: 1 }))
  const changes = []
  const connection = await connectMachine('work', options, event => changes.push(event))
  t.after(() => connection.close())
  await until(() => changes.at(-1)?.state === 'connected')
  const origin = connection.origin
  assert.equal(await (await fetch(origin)).text(), 'remote')
  const upgrade = selectedOrigin => new Promise((resolve, reject) => {
    const req = request(origin, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', Origin: selectedOrigin,
      'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64') } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end()
  })
  assert.equal(await upgrade(origin), 101)
  await assert.rejects(upgrade('http://example.com'), /socket hang up/)
  const pid = Number(await readFile(pidFile, 'utf8'))
  process.kill(pid, 'SIGKILL')
  await until(() => changes.some(change => change.state === 'reconnecting') && changes.at(-1)?.state === 'connected')
  assert.equal(connection.origin, origin)
  assert.equal(await (await fetch(origin)).text(), 'remote')
  const nextPid = Number(await readFile(pidFile, 'utf8'))
  assert.notEqual(nextPid, pid)
  await connection.close()
  await until(() => { try { process.kill(nextPid, 0); return false } catch { return true } })
  assert.equal(await (await fetch('http://127.0.0.1:' + upstream.address().port)).text(), 'remote')
  assert.doesNotMatch(await readFile(calls, 'utf8'), / stop/)
})

test('remote window has its own ephemeral partition and no shell bridge or webview', async () => {
  const { remoteWindowOptions } = await import('./machines-window.mjs')
  const first = remoteWindowOptions('Work box')
  const next = remoteWindowOptions('Work box')
  const { webPreferences } = first
  assert.equal(webPreferences.preload, undefined)
  assert.equal(webPreferences.preloadURL, undefined)
  assert.equal(webPreferences.nodeIntegration, false)
  assert.equal(webPreferences.nodeIntegrationInSubFrames, false)
  assert.equal(webPreferences.contextIsolation, true)
  assert.equal(webPreferences.sandbox, true)
  assert.equal(webPreferences.webviewTag, false)
  assert.ok(!webPreferences.partition.startsWith('persist:'))
  assert.notEqual(webPreferences.partition, next.webPreferences.partition)
})

test('desktop saves a checked machine locally, and app quit ends its tunnel without stopping the host', async t => {
  const { createMachines } = await import('./machines.mjs')
  const { options, mode, statusData, pidFile, calls } = await rig(t)
  const path = await mkdtemp(join(tmpdir(), 'hd-machine-list-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  const upstream = createServer((_req, res) => res.end('remote'))
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => upstream.close())
  await writeFile(statusData, JSON.stringify({ version, port: upstream.address().port, token, protocolVersion: 1 }))
  const view = { update() {}, close() {}, focus() {} }
  const changes = []
  const manager = createMachines({ directory: path, sshOptions: options, windowFor: () => view,
    changed: rows => changes.push(rows) })
  t.after(() => manager.close())
  await assert.rejects(manager.invoke('add', 'Work', 'work'), /Check the connection/)
  const result = await manager.invoke('check', 'work')
  assert.deepEqual(result, { state: 'ready' })
  const [saved] = await manager.invoke('add', 'Work', 'work')
  assert.equal(saved.destination, 'work')
  assert.doesNotMatch(await readFile(join(path, 'machines.json'), 'utf8'), new RegExp(token))
  await manager.invoke('open', saved.id)
  await until(() => changes.at(-1)?.[0]?.state === 'connected')
  assert.ok(!changes.some(rows => rows[0]?.state === 'reconnecting'), 'a first connection is not a reconnection')
  // While the machine cannot be reached the row says it is retrying, and why.
  const before = changes.length
  await writeFile(mode, 'network')
  process.kill(Number(await readFile(pidFile, 'utf8')), 'SIGTERM')
  await until(() => changes.at(-1)?.[0]?.detail)
  assert.deepEqual([...new Set(changes.slice(before).map(rows => rows[0].state))], ['reconnecting'])
  await writeFile(mode, 'ready')
  await until(() => changes.at(-1)?.[0]?.state === 'connected')
  assert.equal(changes.at(-1)[0].detail, undefined)
  const pid = Number(await readFile(pidFile, 'utf8'))
  await manager.close()
  await until(() => { try { process.kill(pid, 0); return false } catch { return true } })
  assert.equal(await (await fetch('http://127.0.0.1:' + upstream.address().port)).text(), 'remote')
  assert.doesNotMatch(await readFile(calls, 'utf8'), / stop/)
  const reopened = createMachines({ directory: path, sshOptions: options, windowFor: () => view, changed() {} })
  t.after(() => reopened.close())
  const [remembered] = await reopened.invoke('list')
  assert.deepEqual(remembered, { ...saved, state: 'not-connected' })
  await reopened.invoke('remove', saved.id)
  assert.deepEqual(await reopened.invoke('list'), [])
})

test('a remote window may copy text from its own page, and nothing else', async () => {
  const { createRemoteWindow } = await import('./machines-window.mjs')
  const origin = 'http://127.0.0.1:4100'
  const handlers = {}
  const isolated = {
    setPermissionCheckHandler: handler => { handlers.check = handler },
    setPermissionRequestHandler: handler => { handlers.request = handler },
    setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {}, on() {},
    webRequest: { onBeforeRequest() {}, onCompleted() {}, onErrorOccurred() {} },
  }
  class BrowserWindow {
    webContents = { session: isolated, setWindowOpenHandler() {}, on() {} }
    on() {}
    loadURL() { return Promise.resolve() }
  }
  createRemoteWindow({ BrowserWindow, name: 'Work box', origin, openExternal() {}, onClose() {} })
  const asked = (permission, details) => {
    let answer
    handlers.request(null, permission, value => { answer = value }, details)
    return answer
  }
  const own = { isMainFrame: true, requestingUrl: `${origin}/?token=x` }
  assert.equal(asked('clipboard-sanitized-write', own), true)
  assert.equal(handlers.check(null, 'clipboard-sanitized-write', `${origin}/`, own), true)
  for (const permission of ['clipboard-read', 'media', 'notifications', 'geolocation', 'openExternal']) {
    assert.equal(asked(permission, own), false, permission)
    assert.equal(handlers.check(null, permission, `${origin}/`, own), false, permission)
  }
  const elsewhere = { isMainFrame: true, requestingUrl: 'http://127.0.0.1:4101/' }
  assert.equal(asked('clipboard-sanitized-write', elsewhere), false)
  assert.equal(handlers.check(null, 'clipboard-sanitized-write', 'http://127.0.0.1:4101/', elsewhere), false)
  const framed = { isMainFrame: false, requestingUrl: `${origin}/` }
  assert.equal(asked('clipboard-sanitized-write', framed), false)
})

test('a remote page whose scripts failed while the tunnel dropped loads again when it reconnects', async t => {
  const { createRemoteWindow } = await import('./machines-window.mjs')
  const origin = 'http://127.0.0.1:4100'
  const url = `${origin}/?token=x`
  const request = {}
  const isolated = {
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {}, on() {},
    webRequest: { onBeforeRequest() {}, onCompleted: handler => { request.completed = handler }, onErrorOccurred: handler => { request.failed = handler } },
  }
  const loads = []
  let failNext = null
  class BrowserWindow {
    webContents = { session: isolated, setWindowOpenHandler() {}, on() {} }
    on() {}
    isDestroyed() { return false }
    isMinimized() { return false }
    setTitle() {}
    async loadURL(target) {
      loads.push(target)
      if (target === url && failNext) { failNext(); failNext = null }
    }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const remote = createRemoteWindow({ BrowserWindow, name: 'Work box', origin, openExternal() {}, onClose() {} })
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  // The document arrives, then the tunnel drops and the app's script fails.
  failNext = () => request.completed({ url: `${origin}/assets/app.js`, resourceType: 'script', statusCode: 503 })
  remote.update({ state: 'connected', url })
  await settle()
  remote.update({ state: 'reconnecting' })
  remote.update({ state: 'connected', url })
  await settle()
  assert.deepEqual(loads.filter(one => one === url).length, 2, 'the same address loads again after the reconnect')
  // A page that loaded whole is not reloaded by a later reconnect to the same address.
  remote.update({ state: 'reconnecting' })
  remote.update({ state: 'connected', url })
  await settle()
  assert.equal(loads.filter(one => one === url).length, 2)
  // An aborted request (the page navigating on) is not a failure.
  request.failed({ url: `${origin}/assets/chunk.js`, resourceType: 'script', error: 'net::ERR_ABORTED' })
  remote.update({ state: 'connected', url })
  await settle()
  assert.equal(loads.filter(one => one === url).length, 2)
})
