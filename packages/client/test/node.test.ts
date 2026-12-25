import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import { findDesks, openDesk, ownVersion, packagedApp, resolveDesk, localTransport, canonicalProject, versionOrder, type DeskPointer } from '../src/node.js'
import { WireCallError } from '../src/index.js'

const rig = async () => {
  const directory = await fs.mkdtemp('/tmp/hd-door-')
  await fs.chmod(directory, 0o700)
  await fs.mkdir(join(directory, 'home'))
  const home = await fs.realpath(join(directory, 'home'))
  const hash = createHash('sha256').update(await fs.realpath(home)).digest('hex').slice(0, 16)
  const socketPath = join(directory, `${hash}.sock`)
  const pointerPath = join(directory, `${hash}.json`)
  const desk: DeskPointer = { home, pid: process.pid, startedAt: 1, hostVersion: '0.1.0', protocolVersion: 1, socketPath }
  const server = createServer()
  const sockets = new WebSocketServer({ noServer: true })
  const urls: (string | undefined)[] = []
  const params: unknown[] = []
  server.on('upgrade', (request, socket, head) => {
    urls.push(request.url)
    sockets.handleUpgrade(request, socket, head, ws => {
      ws.on('message', raw => {
        const request = JSON.parse(raw.toString())
        params.push(request.params)
        ws.send(JSON.stringify({ id: request.id, ok: true, result: [] }))
      })
    })
  })
  await new Promise<void>(resolve => server.listen(socketPath, resolve))
  await fs.chmod(socketPath, 0o600)
  const write = async (patch: Record<string, unknown> = {}) => fs.writeFile(pointerPath, JSON.stringify({ ...desk, socketPath: undefined, ...patch }), { mode: 0o600 })
  await write()
  return { directory, home, socketPath, pointerPath, desk, urls, params, write, env: { HARNESSDESK_CLIENT_DIR: directory },
    cleanup: async () => { for (const ws of sockets.clients) ws.terminate(); await new Promise<void>(resolve => sockets.close(() => server.close(() => resolve()))); await fs.rm(directory, { recursive: true, force: true }) } }
}

test('canonicalProject matches host realpath and resolve fallback for relative aliases', async t => {
  const directory = await fs.mkdtemp('/tmp/hd-door-'); t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const { relative, resolve } = await import('node:path')
  const project = join(directory, 'project'); await fs.mkdir(project)
  const alias = join(directory, 'alias'); await fs.symlink(project, alias)
  assert.equal(await canonicalProject(relative(process.cwd(), alias)), await fs.realpath(project))
  const absent = relative(process.cwd(), join(directory, 'missing'))
  assert.equal(await canonicalProject(absent), resolve(absent))
})

test('findDesks reads live pointers without modifying them', async t => {
  const r = await rig(); t.after(r.cleanup)
  assert.deepEqual(await findDesks({ env: r.env }), [r.desk])
  assert.equal(await fs.readFile(r.pointerPath, 'utf8'), JSON.stringify({ ...r.desk, socketPath: undefined }))
})

test('dead pid and refused socket pointers are excluded, never deleted', async t => {
  const r = await rig(); t.after(r.cleanup)
  await r.write({ pid: 2_147_483_647 })
  assert.deepEqual(await findDesks({ env: r.env }), [])
  await r.write()
  await fs.rename(r.socketPath, `${r.socketPath}.moved`)
  assert.deepEqual(await findDesks({ env: r.env }), [])
  assert.ok(await fs.lstat(r.pointerPath))
  assert.ok(await fs.lstat(`${r.socketPath}.moved`))
})

test('resolveDesk respects explicit home, environment home and canonical aliases', async t => {
  const r = await rig(); t.after(r.cleanup)
  const alias = join(r.directory, 'home-alias')
  await fs.symlink(r.home, alias)
  assert.deepEqual(await resolveDesk({ home: alias, env: { ...r.env, HARNESSDESK_HOME: '/tmp/absent-demo-home' } }), r.desk)
  assert.deepEqual(await resolveDesk({ env: { ...r.env, HARNESSDESK_HOME: r.home } }), r.desk)
})

test('authoritative absent home errors name other live desks', async t => {
  const r = await rig(); t.after(r.cleanup)
  await assert.rejects(resolveDesk({ home: join(r.directory, 'absent'), env: r.env }), e => e instanceof WireCallError && e.code === 'noDesk' && e.message.includes(r.home))
})

test('unsafe directory mode and symlink are refused before any connection', async t => {
  const r = await rig(); t.after(r.cleanup)
  await fs.chmod(r.directory, 0o755)
  await assert.rejects(resolveDesk({ home: r.home, env: r.env }), e => e instanceof WireCallError && e.code === 'unsafeDirectory')
  await fs.chmod(r.directory, 0o700)
  const link = `${r.directory}-link`
  await fs.symlink(r.directory, link); t.after(() => fs.unlink(link))
  await assert.rejects(findDesks({ env: { HARNESSDESK_CLIENT_DIR: link } }), e => e instanceof WireCallError && e.code === 'unsafeDirectory')
  assert.equal(r.urls.length, 0)
})

test('unsafe socket mode, socket symlink and pointer modes are refused', async t => {
  const r = await rig(); t.after(r.cleanup)
  await fs.chmod(r.socketPath, 0o666)
  await assert.rejects(localTransport(r.desk), e => e instanceof WireCallError && e.code === 'unsafeSocket')
  await fs.chmod(r.socketPath, 0o600)
  await fs.chmod(r.pointerPath, 0o644)
  await assert.rejects(resolveDesk({ home: r.home, env: r.env }), e => e instanceof WireCallError && e.code === 'unsafePointer')
  await fs.chmod(r.pointerPath, 0o600)
  await fs.rename(r.socketPath, `${r.socketPath}.moved`)
  await fs.symlink(`${r.socketPath}.moved`, r.socketPath)
  await assert.rejects(localTransport(r.desk), e => e instanceof WireCallError && e.code === 'unsafeSocket')
})

test('localTransport uses the client WebSocket path on the unix socket', async t => {
  const r = await rig(); t.after(r.cleanup)
  const transport = await localTransport(r.desk)
  const response = new Promise(resolve => transport.onMessage(resolve))
  transport.send({ id: 1, method: 'goal/list', params: {} })
  assert.deepEqual(await response, { id: 1, ok: true, result: [] })
  assert.deepEqual(r.urls, ['/client'])
  const closed = new Promise<void>(resolve => transport.onClose(resolve))
  transport.close()
  await closed
})


for (const marker of ['HARNESSDESK_GOAL_ID', 'HARNESSDESK_LANE_ID']) {
  test(`the Node transport refuses spending from its own Seat (${marker}) before sending`, async t => {
    const r = await rig(); t.after(r.cleanup)
    const transport = await localTransport(r.desk, { env: { [marker]: 'demo' } })
    const response = new Promise(resolve => transport.onMessage(resolve))
    transport.send({ id: 1, method: 'flow/catalog', params: { root: '/tmp/demo' } })
    await response
    assert.throws(() => transport.send({ id: 2, method: 'workspace/open', params: { path: '/tmp/demo' } }), e => e instanceof WireCallError && e.code === 'refused')
    transport.close()
  })
}

test('the Node transport says which process an assistant’s server is, and never lets a Seat pass for one', async t => {
  const r = await rig(); t.after(r.cleanup)
  const ask = { needs: ['start'], waitMs: 1000 } as const
  const hello = { client: { name: 'example-client', version: '1' }, protocol: 1, surface: 'mcp' } as const
  const { surface: _surface, ...terminal } = hello
  for (const [env, params, expected] of [
    [{}, { ...hello, ask }, { ...hello, ask, pid: process.pid }], [{}, terminal, terminal], [{ HARNESSDESK_GOAL_ID: 'demo' }, terminal, terminal],
  ] as const) {
    const transport = await localTransport(r.desk, { env })
    const response = new Promise(resolve => transport.onMessage(resolve))
    transport.send({ id: 1, method: 'client/hello', params })
    await response
    assert.deepEqual(r.params.at(-1), expected)
    transport.close()
  }
  const heard = r.params.length
  for (const marker of ['HARNESSDESK_GOAL_ID', 'HARNESSDESK_LANE_ID']) {
    const transport = await localTransport(r.desk, { env: { [marker]: 'demo' } })
    assert.throws(() => transport.send({ id: 1, method: 'client/hello', params: { ...hello, ask } }), e => e instanceof WireCallError && e.code === 'assistantOwnAgent')
    transport.close()
  }
  assert.equal(r.params.length, heard)
})

test('only the app this program ships inside can be opened, and only on macOS', () => {
  assert.equal(packagedApp('/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk', 'darwin'), '/Applications/HarnessDesk.app')
  for (const path of ['/opt/homebrew/bin/node', '/Applications/HarnessDesk.app/Contents/node', '/x/Demo.app/Other/MacOS/Demo']) assert.equal(packagedApp(path, 'darwin'), null, path)
  assert.equal(packagedApp('/Applications/HarnessDesk.app/Contents/MacOS/HarnessDesk', 'linux'), null)
})

test('this program knows which build it came with: the app, the background host’s archive, or a checkout', async t => {
  const root = await fs.mkdtemp('/tmp/hd-own-'); t.after(() => fs.rm(root, { recursive: true, force: true }))
  const module = join(root, 'packages/client/dist/src/node.js')
  const write = async (path: string, text: string) => { await fs.mkdir(join(root, path, '..'), { recursive: true }); await fs.writeFile(join(root, path), text) }
  assert.equal(await ownVersion({ module, resources: undefined }), null)
  await write('packages/desktop/package.json', '{ "version": "0.8.0-beta.9" }')
  assert.equal(await ownVersion({ module, resources: undefined }), '0.8.0-beta.9')
  await write('packages/server/host-version', '0.8.0\n')
  assert.equal(await ownVersion({ module, resources: undefined }), '0.8.0')
  assert.equal(await ownVersion({ module, resources: join(root, 'Resources') }), '0.8.0', 'a development Electron has no packed app')
  await write('Resources/app.asar/package.json', '{ "version": "0.8.1" }')
  assert.equal(await ownVersion({ module, resources: join(root, 'Resources') }), '0.8.1')
  assert.equal(await ownVersion(), (JSON.parse(await fs.readFile(new URL('../../../desktop/package.json', import.meta.url), 'utf8')) as { version: string }).version)
})

test('versions are ordered as released, a beta before its release, and an unreadable one is not ordered', () => {
  const released = ['0.7.3', '0.8.0-beta.1', '0.8.0-beta.3', '0.8.0-beta.4', '0.8.0-beta.10', '0.8.0', '0.8.1-beta.1', '0.10.0']
  released.forEach((a, i) => released.forEach((b, j) => assert.equal(versionOrder(a, b), Math.sign(i - j), `${a} and ${b}`)))
  assert.equal(versionOrder('fixture', '0.8.0'), null)
  assert.equal(versionOrder('0.8.0', ''), null)
})

test('openDesk finds a running desk without opening anything, and opens the app for the home it was given', async t => {
  const r = await rig(); t.after(r.cleanup)
  const launched: { app: string; args: readonly string[] }[] = []
  const options = { home: r.home, env: r.env, withinMs: 5_000, app: '/Applications/Demo.app' }
  const running = await openDesk({ ...options, launch: async (app, args) => { launched.push({ app, args }) } })
  assert.equal(running.opened, false)
  assert.equal(running.desk.home, r.home)
  assert.equal(launched.length, 0)

  await fs.rename(r.pointerPath, `${r.pointerPath}.away`)
  const opened = await openDesk({ ...options, launch: async (app, args) => { launched.push({ app, args }); setTimeout(() => void fs.rename(`${r.pointerPath}.away`, r.pointerPath), 300) } })
  assert.equal(opened.opened, true)
  assert.deepEqual(launched, [{ app: '/Applications/Demo.app', args: ['--env', `HARNESSDESK_HOME=${r.home}`] }])
})

test('openDesk says plainly when there is no app to open, it cannot be opened, or it is not ready in time', async t => {
  const r = await rig(); t.after(r.cleanup)
  await fs.rm(r.pointerPath)
  const noDesk = (words: RegExp) => (error: unknown) => error instanceof WireCallError && error.code === 'noDesk' && words.test(error.message)
  const options = { home: r.home, env: r.env, withinMs: 300 }
  await assert.rejects(openDesk({ ...options, app: null }), noDesk(/cannot open it\. Open HarnessDesk, then run this again\.$/))
  await assert.rejects(openDesk({ ...options, app: null, assistant: true }), noDesk(/cannot open it\. Ask the person to open HarnessDesk, then call again\.$/))
  await assert.rejects(openDesk({ ...options, env: { ...r.env, HARNESSDESK_LANE_ID: 'demo' }, app: '/x.app', launch: async () => { throw new Error('opened') } }), noDesk(/own agents does not open it/))
  await assert.rejects(openDesk({ ...options, app: '/x.app', launch: async () => { throw new Error('no such app') } }), noDesk(/^HarnessDesk could not be opened\. Open HarnessDesk, then run this again\. \(no such app\)$/))
  await assert.rejects(openDesk({ ...options, app: '/x.app', launch: async () => {} }), noDesk(/still opening/))
  const cancelled = new AbortController(); cancelled.abort()
  const started = Date.now()
  await assert.rejects(openDesk({ ...options, withinMs: 60_000, app: '/x.app', launch: async () => {}, signal: cancelled.signal }), noDesk(/still opening/))
  assert.ok(Date.now() - started < 5_000, 'a cancelled call stops waiting')
})
