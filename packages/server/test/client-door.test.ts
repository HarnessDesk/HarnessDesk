import assert from 'node:assert/strict'
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import test from 'node:test'
import WebSocket from 'ws'
import { runtimeId, approvalId, type SeatActivity, type WireNotification } from '@harnessdesk/protocol'
import * as doorModule from '../src/client-door.js'
import { allowAssistant, askedPage, assistantHello, LOADED_MACHINE_MS, Peer } from './fixtures/door-peer.js'
import { Client, silent, start, stop } from './fixtures/harness.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { GoalStore } from '../src/goals/store.js'
import { runStopper, stoppedTitle } from '@harnessdesk/client/views'

const load = async () => doorModule
const rig = async (t: any) => {
  const directory = await mkdtemp('/tmp/hd-door-')
  const home = join(directory, 'home')
  await mkdir(home)
  const h = await start({ catalogRefreshMs: 0 }, home)
  let door: doorModule.ClientDoor | null = null
  // A stopped host can still be finishing a write under load, so removal retries rather than failing the test (#1289).
  t.after(async () => { await door?.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  const module = await load()
  door = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  return { directory, home, h, door, module }
}

test('paths, private socket and pointer, live refusal and shutdown cleanup', async t => {
  const { directory, home, h, door, module } = await rig(t)
  const paths = module.clientDoorPaths(await realpath(home), directory)
  assert.equal(door.socketPath, paths.socketPath)
  assert.match(paths.socketPath, /[a-f0-9]{16}\.sock$/)
  assert.equal((await lstat(paths.socketPath)).mode & 0o777, 0o600)
  assert.equal((await lstat(paths.pointerPath)).mode & 0o777, 0o600)
  const pointer = JSON.parse(await readFile(paths.pointerPath, 'utf8'))
  assert.equal(pointer.pid, process.pid)
  assert.equal(pointer.home, await realpath(home))
  assert.equal(await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' }), null)
  const peer = await Peer.open(door.socketPath)
  await peer.hello()
  await door.close()
  await peer.until(() => peer.messages.some(m => m.method === 'host/shutdown'))
  await assert.rejects(lstat(paths.pointerPath), { code: 'ENOENT' })
})

test('directory checks refuse wrong mode, links and another owner without changing them', async t => {
  const { directory, home, h, door, module } = await rig(t)
  await door.close()
  const options = { host: h.host, logger: silent, home, directory, hostVersion: 'test' }
  await chmod(directory, 0o755)
  assert.equal(await module.openClientDoor(options), null)
  assert.equal((await lstat(directory)).mode & 0o777, 0o755)
  await chmod(directory, 0o1700)
  const special = await module.openClientDoor(options)
  t.after(() => special?.close())
  assert.equal(special, null)
  await chmod(directory, 0o700)
  const alias = `${directory}-link`
  await symlink(directory, alias)
  t.after(() => rm(alias))
  assert.equal(await module.openClientDoor({ ...options, directory: alias }), null)
  const fs = await import('node:fs/promises')
  assert.equal(await module.openClientDoor(options, { ...fs, lstat: async (path: string) => {
    const stat = await fs.lstat(path)
    return Object.assign(stat, { uid: (process.getuid?.() ?? 0) + 1 })
  } }), null)
})

test('a stale socket is reclaimed', async t => {
  const { directory, home, h, door, module } = await rig(t)
  await door.close()
  const path = door.socketPath
  const child = spawn(process.execPath, ['--input-type=module', '-e', 'import net from "node:net"; net.createServer().listen(process.argv[1], () => process.stdout.write("ready"))', path], { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject) })
  child.kill('SIGKILL')
  await new Promise<void>(resolve => child.once('exit', () => resolve()))
  assert.ok((await lstat(path)).isSocket())
  const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' })
  assert.ok(reopened)
  await reopened.close()
})

test('refusal order and hello version are independent of off-surface params', async t => {
  const { h, door, module } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  assert.equal(peer.messages.length, 0)
  for (const params of [{ runtime: 'test', sessionId: 's', cwd: '/tmp', purpose: 'browser-run' }, null]) {
    assert.equal((await peer.call('terminal/open', params)).error.code, 'notOnClientSurface')
  }
  assert.equal((await peer.call('missing/method', null)).error.code, 'notOnClientSurface')
  assert.equal((await peer.call('goal/list', null)).error.code, 'helloFirst')
  assert.equal((await peer.hello()).result.tiers.join(), 'read,run')
  assert.equal((await peer.call('goal/list', null)).error.code, 'badRequest')
  assert.equal((await peer.call('goal/list', {})).ok, true)
  assert.equal(module.clientRefusal('goal/list', true, []), 'tierNotGranted')
  const old = await Peer.open(door.socketPath)
  const incompatible = await old.hello(99)
  assert.equal(incompatible.error.code, 'incompatible')
  assert.deepEqual(incompatible.error.data, { clientProtocol: 99, hostProtocol: 1 })
  const window = await Client.connect(h.server)
  t.after(() => window.close())
  await assert.rejects(window.call('client/hello', { client: { name: 'test', version: '1' }, protocol: 1 }), { code: 'clientDoorOnly' })
  await assert.rejects(window.call('client/subscribe', { topics: [] }), { code: 'clientDoorOnly' })
})

test('the client hello exposes library reads and the door refuses its write methods', async t => {
  const { door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await peer.hello()
  assert.equal(hello.ok, true)
  for (const method of ['library/read', 'library/definition', 'library/usage']) {
    assert.ok(hello.result.methods.includes(method), method)
  }
  for (const method of ['library/plan', 'library/apply']) {
    assert.equal(hello.result.methods.includes(method), false, method)
    const result = await peer.call(method, {})
    assert.equal(result.error.code, 'notOnClientSurface', method)
  }
})

test('an outside client reads what the desk offers plugins, and one plugin, but not the list they are built from', async t => {
  const { h, door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await allowAssistant(h.host, peer)
  assert.equal(hello.ok, true, JSON.stringify(hello))
  for (const method of ['plugin/api', 'plugin/describe']) assert.ok(hello.result.methods.includes(method), method)
  const offer = await peer.call('plugin/api', {})
  assert.match(offer.result?.apiVersion ?? '', /^\d+\.\d+\.\d+$/, JSON.stringify(offer))
  // This rig runs no extension kernel, so the answer is the handler's own; what matters here is that the door let it through.
  const described = await peer.call('plugin/describe', { pluginId: 'acme.missing' })
  assert.notEqual(described.error?.code, 'notOnClientSurface', JSON.stringify(described))
  assert.notEqual(described.error?.code, 'forbidden', JSON.stringify(described))
  assert.equal((await peer.call('plugin/describe', { pluginId: 'acme.missing', config: true })).error?.code, 'badRequest')
  for (const method of ['plugin/list', 'plugin/configure', 'plugin/log']) {
    assert.equal((await peer.call(method, {})).error?.code, 'notOnClientSurface', method)
  }
})

const source = `version: 2
name: Demo
roles:
  decide: { kind: person, outcomes: [done] }
seed: { role: decide, title: Decide }
rules: []
`

test('topic baselines, replacement, scope, filtered broadcasts and request audit', async t => {
  const { directory, home, h, door, module } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  assert.ok(preview.token)
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const acknowledged = await peer.call('client/subscribe', { topics: ['waiting', 'teams', 'notices'], scope: { team: run.goal } })
  await peer.until(() => peer.messages.some(m => m.method === 'goal/changed'))
  assert.deepEqual(acknowledged.result, { baseline: 3 })
  const baseline = () => peer.messages.slice(peer.messages.indexOf(acknowledged) + 1).filter(m => 'method' in m)
  await peer.until(() => baseline().length >= acknowledged.result.baseline)
  // Live updates may arrive immediately after the announced contiguous prefix.
  assert.deepEqual(baseline().slice(0, acknowledged.result.baseline).map(m => m.method).sort(), ['flow/execution-changed', 'goal/changed', 'team/changed'])
  assert.ok(peer.messages.some(m => m.method === 'team/changed'))
  assert.ok(peer.messages.some(m => m.method === 'flow/execution-changed'))
  assert.ok(!peer.messages.some(m => m.method === 'sync'))
  assert.deepEqual(module.topicsOf(h.host.syncPayload()), [])
  assert.deepEqual(module.topicsOf({ method: 'event', params: { event: { type: 'turn/started' } } } as WireNotification), [])
  assert.deepEqual(module.topicsOf({ method: 'session/cache-invalidated', params: { runtime: 'synthetic', sessionId: 'one', watermark: { epoch: 'e', generation: 'g', revision: 1, sequence: 1 } } } as WireNotification), [])
  assert.deepEqual(module.topicsOf({ method: 'event', params: { event: { type: 'approval/resolved' } } } as WireNotification), ['waiting'])
  for (const scope of [{ run: run.id }, { project: home }]) {
    const before = peer.messages.length
    await peer.call('client/subscribe', { topics: ['runs', 'cards', 'teams'], scope })
    await peer.until(() => peer.messages.slice(before).some(m => m.method === 'goal/changed'))
    assert.ok(peer.messages.slice(before).some(m => m.method === 'flow/execution-changed'))
  }
  const before = peer.messages.length
  await peer.call('client/subscribe', { topics: ['runs', 'cards', 'teams'], scope: { team: 'other' } })
  await new Promise(r => setTimeout(r, 25))
  assert.equal(peer.messages.slice(before).filter(m => 'method' in m).length, 0)
  await peer.call('client/subscribe', { topics: ['waiting'], scope: { run: run.id } })
  const changed = peer.messages.length
  const view = await h.host.call('goal/read', { goal: run.goal })
  await h.host.call('team/intent', { room: view.board.id, id: view.board.intents[0]!.id, action: 'done', outcome: 'done' })
  await peer.until(() => peer.messages.slice(changed).some(m => m.method === 'flow/execution-changed' && m.params.execution.state === 'settled'))
  await peer.call('flow/execution', { run: 'absent' })
  await peer.call('terminal/open', {})
  await peer.call('flow/executions', {})
  await door.close()
  await peer.until(() => peer.socket.readyState === WebSocket.CLOSED)
  await h.host.call('audit/query', {})
  let entries: any[]
  entries = (await readFile(join(home, 'audit.ndjson'), 'utf8')).trim().split('\n').map(s => JSON.parse(s)).filter(e => e.via === 'client')
  assert.ok(entries.some(e => e.kind === 'client/connected' && e.client === 'test@1' && e.statedPid === 42))
  assert.ok(entries.some(e => e.kind === 'client/call' && e.outcome === 'failed'))
  assert.ok(entries.some(e => e.kind === 'client/refused' && e.code === 'notOnClientSurface'))
  assert.ok(entries.some(e => e.kind === 'client/call' && e.outcome === 'ok'))
})

test("a Team scope's baseline carries the Team's newest Run after it ends; an unscoped baseline carries only active Runs", async t => {
  const { home, h, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const view = await h.host.call('goal/read', { goal: run.goal })
  let detach = () => {}
  const settled = new Promise<void>(resolve => {
    detach = h.host.addBroadcaster(message => {
      if (message.method === 'flow/execution-changed' && message.params.execution.id === run.id && message.params.execution.state === 'settled') resolve()
    })
  })
  t.after(() => detach())
  await h.host.call('team/intent', { room: view.board.id, id: view.board.intents[0]!.id, action: 'done', outcome: 'done' })
  await settled
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const unscoped = await peer.call('client/subscribe', { topics: ['runs'] })
  assert.deepEqual(unscoped.result, { baseline: 0 })
  const before = peer.messages.length
  const scoped = await peer.call('client/subscribe', { topics: ['runs'], scope: { team: run.goal } })
  assert.deepEqual(scoped.result, { baseline: 1 })
  await peer.until(() => peer.messages.slice(before).some(m => m.method === 'flow/execution-changed'))
  const baseline = peer.messages.slice(peer.messages.indexOf(scoped) + 1).filter(m => 'method' in m)
  assert.equal(baseline.length, scoped.result.baseline)
  assert.equal(baseline[0].params.execution.id, run.id)
  assert.equal(baseline[0].params.execution.state, 'settled')
})

test('unscoped notices include a loose session', async t => {
  const { home, h, door } = await rig(t)
  const session = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  await peer.call('client/subscribe', { topics: ['notices'] })
  await h.host.teamPlane.notify({ where: 'inbox', title: 'Synthetic notice' }, { runtime: h.runtime.info.id, sessionId: session.id })
  await peer.until(() => peer.messages.some(m => m.method === 'person/notice'))
})


test('waiting replays and resolves member approvals, without loose-session approvals', async t => {
  const { home, h, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const goal = await h.host.call('goal/create', { root: home, sentence: 'Synthetic Team' })
  const run = await h.host.call('flow/start', { room: goal.goal.id, source: 'name: Synthetic\nroles:\n  worker: { kind: agent, seat: fake, permission: read, outcomes: [done], order: Read the card. }\nseed: { role: worker, title: Read }\nrules: []\n' })
  const session = run.seats[0]!
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const live = h.runtime.sessions.get(session.sessionId)!
  const approval = live.askApproval(approvalId('member'))
  const acknowledged = await peer.call('client/subscribe', { topics: ['waiting'], scope: { team: goal.goal.id } })
  await peer.until(() => peer.messages.some(m => m.method === 'event' && m.params.event.type === 'approval/requested'))
  assert.deepEqual(acknowledged.result, { baseline: 2 })
  const baseline = () => peer.messages.slice(peer.messages.indexOf(acknowledged) + 1).filter(m => 'method' in m)
  await peer.until(() => baseline().length >= acknowledged.result.baseline)
  const frames = baseline().slice(0, acknowledged.result.baseline)
  assert.deepEqual(frames.map(m => m.method).sort(), ['event', 'team/changed'])
  assert.equal(frames.find(m => m.method === 'event')?.params.event.approval?.id, 'member')
  const call = h.host.call.bind(h.host)
  Object.defineProperty(h.host, 'call', { value: async (method: string, params: unknown) => {
    const result = await call(method as never, params as never)
    return method === 'goal/list' ? (result as unknown as { members: unknown[] }[]).map(view => ({ ...view, members: [] })) : result
  } })
  await h.host.call('approval/respond', { runtime: h.runtime.info.id, sessionId: session.sessionId as never, approvalId: approvalId('member'), decision: { type: 'option', optionId: 'opt-1' } })
  await approval
  await peer.until(() => peer.messages.some(m => m.method === 'event' && m.params.event.type === 'approval/resolved'))
  const loose = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
  const looseApproval = h.runtime.sessions.get(loose.id)!.askApproval(approvalId('loose'))
  const before = peer.messages.length
  await peer.call('client/subscribe', { topics: ['waiting'] })
  await new Promise(r => setTimeout(r, 30))
  assert.ok(!peer.messages.slice(before).some(m => m.method === 'event' && m.params.event.approval?.id === 'loose'))
  await h.host.call('approval/respond', { runtime: h.runtime.info.id, sessionId: loose.id, approvalId: approvalId('loose'), decision: { type: 'option', optionId: 'opt-1' } })
  await looseApproval
})

test('a failed hello stays unanswered as hello and records its failed result', async t => {
  const { h, door } = await rig(t)
  const call = h.host.call.bind(h.host)
  Object.defineProperty(h.host, 'call', { value: async (method: string, params: unknown) => {
    if (method === 'runtime/health') throw new Error('Synthetic health failure')
    return call(method as never, params as never)
  } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  let timer: ReturnType<typeof setTimeout> | undefined
  const result = await Promise.race([peer.hello(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LOADED_MACHINE_MS) })])
  clearTimeout(timer)
  assert.equal(result?.error.code, 'methodFailed')
  assert.equal((await peer.call('goal/list', {})).error.code, 'helloFirst')
})

test('a notice raised while subscribe reads its baseline is delivered', async t => {
  const { home, h, door } = await rig(t)
  const session = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const call = h.host.call.bind(h.host)
  let release!: () => void
  let reading!: () => void
  const entered = new Promise<void>(resolve => { reading = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  let first = true
  Object.defineProperty(h.host, 'call', { value: async (method: string, params: unknown) => {
    if (method === 'goal/list' && first) { first = false; reading(); await held }
    return call(method as never, params as never)
  } })
  const subscribed = peer.call('client/subscribe', { topics: ['notices'] })
  await entered
  await h.host.teamPlane.notify({ where: 'inbox', title: 'During baseline' }, { runtime: h.runtime.info.id, sessionId: session.id })
  release()
  await subscribed
  await peer.until(() => peer.messages.some(m => m.method === 'person/notice' && m.params.notice.title === 'During baseline'))
})

const holdNextRead = (host: Awaited<ReturnType<typeof start>>['host'], methodToHold = 'goal/list') => {
  const call = host.call.bind(host)
  let release!: () => void
  let reading!: () => void
  const entered = new Promise<void>(resolve => { reading = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  let first = true
  Object.defineProperty(host, 'call', { value: async (method: string, params: unknown) => {
    if (method === methodToHold && first) { first = false; reading(); await held }
    return call(method as never, params as never)
  } })
  return { entered, release }
}

test('an accepted replacement filters queued broadcasts by its final topics and scope', async t => {
  const { home, h, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const goal = await h.host.call('goal/create', { root: home, sentence: 'Synthetic Team' })
  const run = await h.host.call('flow/start', { room: goal.goal.id, source: 'name: Synthetic\nroles:\n  worker: { kind: agent, seat: fake, permission: read, outcomes: [done], order: Read the card. }\nseed: { role: worker, title: Read }\nrules: []\n' })
  const member = run.seats[0]!
  const loose = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  assert.equal((await peer.call('client/subscribe', { topics: ['teams'] })).ok, true)
  await peer.call('goal/list', {})
  // Only subscription collection reads this method; an older broadcast can
  // still read goal/list while the previous selection is active.
  const { entered, release } = holdNextRead(h.host, 'flow/executions')
  t.after(release)
  const replacement = peer.call('client/subscribe', { topics: ['notices'], scope: { team: goal.goal.id } })
  await entered
  await h.host.call('goal/create', { root: home, sentence: 'Other synthetic Team' })
  await h.host.teamPlane.notify({ where: 'inbox', title: 'Candidate in scope' }, { runtime: h.runtime.info.id, sessionId: member.sessionId as never })
  await h.host.teamPlane.notify({ where: 'inbox', title: 'Candidate outside scope' }, { runtime: h.runtime.info.id, sessionId: loose.id })
  release()
  const accepted = await replacement
  assert.equal(accepted.ok, true)
  await peer.call('goal/list', {})
  const boundary = peer.messages.findIndex(m => m.id === accepted.id)
  const notifications = peer.messages.slice(boundary + 1).filter(m => 'method' in m)
  assert.deepEqual(notifications.map(m => [m.method, m.params.notice?.title]), [['person/notice', 'Candidate in scope']])
})

test('a refused replacement retains notices raised during and after its baseline read', async t => {
  const { home, h, door } = await rig(t)
  const session = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  assert.equal((await peer.call('client/subscribe', { topics: ['notices'] })).ok, true)
  const { entered, release } = holdNextRead(h.host)
  t.after(release)
  const replacement = peer.call('client/subscribe', { topics: ['teams'], scope: { run: 'missing' } })
  await entered
  await h.host.teamPlane.notify({ where: 'inbox', title: 'During refused replacement' }, { runtime: h.runtime.info.id, sessionId: session.id })
  release()
  const refused = await replacement
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'runMissing')
  assert.equal(refused.error.message, 'There is no flow run missing.')
  await h.host.teamPlane.notify({ where: 'inbox', title: 'After refused replacement' }, { runtime: h.runtime.info.id, sessionId: session.id })
  // This reply follows all notifications already enqueued on the connection.
  assert.equal((await peer.call('goal/list', {})).ok, true)
  assert.deepEqual(peer.messages.filter(m => m.method === 'person/notice').map(m => m.params.notice.title), [
    'During refused replacement', 'After refused replacement',
  ])
})

test('a refused replacement retains a shown approval resolution and the waiting subscription', async t => {
  const { home, h, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const goal = await h.host.call('goal/create', { root: home, sentence: 'Synthetic Team' })
  const run = await h.host.call('flow/start', { room: goal.goal.id, source: 'name: Synthetic\nroles:\n  worker: { kind: agent, seat: fake, permission: read, outcomes: [done], order: Read the card. }\nseed: { role: worker, title: Read }\nrules: []\n' })
  const session = run.seats[0]!
  const live = h.runtime.sessions.get(session.sessionId)!
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const approval = live.askApproval(approvalId('during-refusal'))
  assert.equal((await peer.call('client/subscribe', { topics: ['waiting'], scope: { team: goal.goal.id } })).ok, true)
  await peer.call('goal/list', {})
  assert.ok(peer.messages.some(m => m.method === 'event' && m.params.event.type === 'approval/requested' && m.params.event.approval.id === 'during-refusal'))
  const { entered, release } = holdNextRead(h.host)
  t.after(release)
  const replacement = peer.call('client/subscribe', { topics: ['teams'], scope: { run: 'missing' } })
  await entered
  await h.host.call('approval/respond', { runtime: h.runtime.info.id, sessionId: session.sessionId as never, approvalId: approvalId('during-refusal'), decision: { type: 'option', optionId: 'opt-1' } })
  await approval
  release()
  const refused = await replacement
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'runMissing')
  assert.equal(refused.error.message, 'There is no flow run missing.')
  const following = live.askApproval(approvalId('after-refusal'))
  await peer.call('goal/list', {})
  assert.ok(peer.messages.some(m => m.method === 'event' && m.params.event.type === 'approval/requested' && m.params.event.approval.id === 'after-refusal'))
  await h.host.call('approval/respond', { runtime: h.runtime.info.id, sessionId: session.sessionId as never, approvalId: approvalId('after-refusal'), decision: { type: 'option', optionId: 'opt-1' } })
  await following
  await peer.call('goal/list', {})
  assert.deepEqual(peer.messages.filter(m => m.method === 'event' && m.params.event.type === 'approval/resolved').map(m => m.params.event.approvalId), [
    'during-refusal', 'after-refusal',
  ])
})

for (const phase of ['before run read', 'during run read'] as const) {
  test(`subscribe reconciles run snapshots received ${phase}`, async t => {
    const { home, directory, h, door, module } = await rig(t)
    await door.close()
    await h.host.call('workspace/open', { path: home })
    const preview = await h.host.call('flow/preview', { root: home, source })
    const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Synthetic run', token: preview.token! })
    let current = await h.host.call('flow/execution', { run: run.id })
    const view = await h.host.call('goal/read', { goal: run.goal })
    let broadcast!: (notification: WireNotification) => void
    const add = h.host.addBroadcaster.bind(h.host)
    Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
    const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' })
    assert.ok(reopened)
    t.after(() => reopened.close())
    const peer = await Peer.open(reopened.socketPath)
    t.after(() => peer.socket.close())
    await peer.hello()
    const call = h.host.call.bind(h.host)
    let reading!: () => void
    let release!: () => void
    const entered = new Promise<void>(resolve => { reading = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    t.after(release)
    let first = true
    Object.defineProperty(h.host, 'call', { value: async (method: string, params: unknown) => {
      const result = method === 'flow/execution' ? current : await call(method as never, params as never)
      if (first && method === (phase === 'before run read' ? 'goal/list' : 'flow/execution')) {
        first = false; reading(); await held
      }
      return result
    } })
    const subscribed = peer.call('client/subscribe', { topics: ['runs', 'cards', 'teams'], scope: { team: run.goal } })
    await entered
    for (const state of ['stalled', phase === 'before run read' ? 'running' : 'settled'] as const) {
      current = { ...current, state }
      broadcast({ method: 'flow/execution-changed', params: { execution: current } })
    }
    for (const title of ['Earlier card', 'Latest card']) {
      broadcast({ method: 'team/changed', params: { state: { ...view.board,
        intents: view.board.intents.map(card => ({ ...card, title })) } } })
    }
    broadcast({ method: 'goal/activity', params: { goal: run.goal, previous: 'needs-you',
      activity: 'working', sentence: 'Earlier Team' } })
    broadcast({ method: 'goal/activity', params: { goal: run.goal, previous: 'working',
      activity: 'needs-you', sentence: 'Latest Team' } })
    release()
    const acknowledged = await subscribed
    assert.equal(acknowledged.ok, true)
    assert.deepEqual(acknowledged.result, { baseline: 3 })
    await peer.call('goal/list', {})
    assert.deepEqual(peer.messages.filter(m => m.method === 'flow/execution-changed').map(m => m.params.execution.state), [current.state])
    assert.deepEqual(peer.messages.filter(m => m.method === 'team/changed').map(m => m.params.state.intents[0].title), ['Latest card'])
    assert.deepEqual(peer.messages.filter(m => m.method === 'goal/changed').map(m => m.params.view.goal.sentence), ['Latest Team'])
    assert.deepEqual(peer.messages.filter(m => m.method === 'goal/changed').map(m => m.params.view.board.intents[0].title), ['Latest card'])
    assert.equal(peer.messages.some(m => m.method === 'goal/activity'), false)
  })
}

for (const accepted of [true, false]) {
  test(`a ${accepted ? 'successful' : 'refused'} replacement queued behind a read preserves snapshot and notice ordering`, async t => {
    const { home, directory, h, door, module } = await rig(t)
    await door.close()
    await h.host.call('workspace/open', { path: home })
    const preview = await h.host.call('flow/preview', { root: home, source })
    const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Synthetic run', token: preview.token! })
    let current = await h.host.call('flow/execution', { run: run.id })
    const session = await h.host.call('session/create', { runtime: h.runtime.info.id, options: { cwd: home } })
    let broadcast!: (notification: WireNotification) => void
    const add = h.host.addBroadcaster.bind(h.host)
    Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
    const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' })
    assert.ok(reopened)
    t.after(() => reopened.close())
    const peer = await Peer.open(reopened.socketPath)
    t.after(() => peer.socket.close())
    const call = h.host.call.bind(h.host)
    Object.defineProperty(h.host, 'call', { configurable: true, value: async (method: string, params: unknown) =>
      method === 'flow/execution' ? current : call(method as never, params as never) })
    await peer.hello()
    assert.equal((await peer.call('client/subscribe', { topics: ['runs', 'notices'] })).ok, true)
    await peer.call('goal/list', {})
    const before = peer.messages.length
    const { entered, release } = holdNextRead(h.host)
    t.after(release)
    const preceding = peer.call('goal/list', {})
    await entered
    if (!accepted) Object.defineProperty(h.host, 'pendingApprovalEvents', { value: () => { throw new Error('Synthetic approval baseline failure') } })
    const replacement = peer.call('client/subscribe', { topics: ['waiting', 'notices'] })
    // A pong follows receipt of the subscription frame, even while the read is held.
    await new Promise<void>(resolve => { peer.socket.once('pong', () => resolve()); peer.socket.ping() })
    for (const state of ['stalled', 'running'] as const) {
      current = { ...current, state }
      broadcast({ method: 'flow/execution-changed', params: { execution: current } })
      await h.host.teamPlane.notify({ where: 'inbox', title: `During ${state}` }, { runtime: h.runtime.info.id, sessionId: session.id })
    }
    release()
    assert.equal((await preceding).ok, true)
    const result = await replacement
    assert.equal(result.ok, accepted)
    await peer.call('goal/list', {})
    const notifications = peer.messages.slice(before).filter(m => 'method' in m)
    assert.deepEqual(notifications.filter(m => m.method === 'flow/execution-changed').map(m => m.params.execution.state),
      accepted ? ['running'] : ['stalled', 'running'])
    assert.deepEqual(notifications.filter(m => m.method === 'person/notice').map(m => m.params.notice.title), ['During stalled', 'During running'])
    current = { ...current, state: 'settled' }
    broadcast({ method: 'flow/execution-changed', params: { execution: current } })
    await peer.call('goal/list', {})
    assert.equal(peer.messages.filter(m => m.method === 'flow/execution-changed').at(-1).params.execution.state, 'settled')
  })
}

for (const kind of ['symlink', 'hardlink'] as const) {
  test(`publishing a pointer replaces a ${kind} without changing its target`, async t => {
    const { home, directory, h, door, module } = await rig(t)
    await door.close()
    const { pointerPath } = module.clientDoorPaths(await realpath(home), directory)
    const target = join(directory, 'target')
    await writeFile(target, 'Synthetic target', { mode: 0o640 })
    await (kind === 'symlink' ? symlink : link)(target, pointerPath)
    const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' })
    t.after(() => reopened?.close())
    assert.ok(reopened)
    assert.equal(await readFile(target, 'utf8'), 'Synthetic target')
    assert.equal((await lstat(target)).mode & 0o777, 0o640)
    assert.equal((await lstat(pointerPath)).isSymbolicLink(), false)
    assert.equal((await lstat(pointerPath)).mode & 0o777, 0o600)
    assert.equal(JSON.parse(await readFile(pointerPath, 'utf8')).pid, process.pid)
  })
}

test('pointer publication failure closes upgraded peers and detaches their broadcaster before returning', async t => {
  const { home, directory, h, door, module } = await rig(t)
  await door.close()
  const fs = await import('node:fs/promises')
  let peer: Peer | undefined
  let detached = false
  const add = h.host.addBroadcaster.bind(h.host)
  Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: Parameters<typeof add>[0]) => {
    const detach = add(callback)
    return () => { detached = true; detach() }
  } })
  const failed = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' }, {
    ...fs,
    writeFile: async () => {
      peer = await Peer.open(door.socketPath)
      await peer.hello()
      throw Object.assign(new Error('Synthetic publication failure'), { code: 'EACCES' })
    },
  })
  t.after(() => peer?.socket.terminate())
  assert.equal(failed, null)
  assert.ok(peer)
  assert.equal(detached, true)
  await peer.until(() => peer!.socket.readyState === WebSocket.CLOSED)
  await assert.rejects(lstat(door.socketPath), { code: 'ENOENT' })
})

test('a failed pointer rename preserves the previous pointer and removes the temporary file', async t => {
  const { home, directory, h, door, module } = await rig(t)
  await door.close()
  const { pointerPath } = module.clientDoorPaths(await realpath(home), directory)
  await writeFile(pointerPath, 'Previous synthetic pointer', { mode: 0o640 })
  const fs = await import('node:fs/promises')
  const failed = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' }, {
    ...fs, rename: async () => { throw Object.assign(new Error('Synthetic rename failure'), { code: 'EACCES' }) },
  })
  assert.equal(failed, null)
  assert.equal(await readFile(pointerPath, 'utf8'), 'Previous synthetic pointer')
  assert.equal((await lstat(pointerPath)).mode & 0o777, 0o640)
  assert.equal((await readdir(directory)).some(name => name.endsWith('.tmp')), false)
  await assert.rejects(lstat(door.socketPath), { code: 'ENOENT' })
})

test('a replacement failing after snapshot collection retains the old selection and queued run state', async t => {
  const { home, h, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Synthetic run', token: preview.token! })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  assert.equal((await peer.call('client/subscribe', { topics: ['waiting'], scope: { team: run.goal } })).ok, true)
  const { entered, release } = holdNextRead(h.host, 'flow/executions')
  t.after(release)
  Object.defineProperty(h.host, 'pendingApprovalEvents', { value: () => { throw new Error('Synthetic approval baseline failure') } })
  const replacement = peer.call('client/subscribe', { topics: ['waiting'], scope: { team: run.goal } })
  await entered
  const before = peer.messages.length
  const settled = new Promise<void>(resolve => {
    const detach = h.host.addBroadcaster(notification => {
      if (notification.method === 'flow/execution-changed' && notification.params.execution.id === run.id && notification.params.execution.state === 'settled') {
        detach(); resolve()
      }
    })
    t.after(detach)
  })
  const view = await h.host.call('goal/read', { goal: run.goal })
  await h.host.call('team/intent', { room: view.board.id, id: view.board.intents[0]!.id, action: 'done', outcome: 'done' })
  await settled
  release()
  assert.equal((await replacement).ok, false)
  await peer.call('goal/list', {})
  assert.ok(peer.messages.slice(before).some(m => m.method === 'flow/execution-changed' && m.params.execution.state === 'settled'))
})

const activityRig = async (t: any) => {
  const { home, directory, h, door, module } = await rig(t)
  await door.close()
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Synthetic activity', token: preview.token! })
  let broadcast!: (notification: WireNotification) => void
  const add = h.host.addBroadcaster.bind(h.host)
  Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
  let current: SeatActivity = { goal: run.goal, seat: 'demo:seat', role: 'reviewer', card: null, state: 'idle', doing: null }
  Object.defineProperty(h.host, 'seatActivities', { configurable: true, value: () => [current, { ...current, goal: 'other' }] })
  const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test' })
  assert.ok(reopened)
  t.after(() => reopened.close())
  const peer = await Peer.open(reopened.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  return { h, home, run, peer, broadcast, get current() { return current }, change(state: SeatActivity['state']) {
    current = { ...current, state, doing: state === 'working' ? { kind: 'thinking' } : null }
    broadcast({ method: 'seat/activity', params: current })
  } }
}

test('seat baselines and review changes follow Team, run and project scope and topic selection', async t => {
  const r = await activityRig(t)
  const { peer, run, home, broadcast } = r
  const review = await peer.call('finding/run', { goal: run.goal, run: run.id })
  assert.equal(review.ok, true)
  assert.equal(review.result.goal, run.goal)
  assert.deepEqual(review.result.rounds, [])
  for (const scope of [{ team: run.goal }, { run: run.id }, { project: home }, { team: 'other-team' }]) {
    const before = peer.messages.length
    assert.equal((await peer.call('client/subscribe', { topics: ['seats', 'reviews'], scope })).ok, true)
    broadcast({ method: 'finding/changed', params: { goal: run.goal, revision: 1 } })
    broadcast({ method: 'finding/changed', params: { goal: 'other', revision: 2 } })
    r.change('working')
    broadcast({ method: 'seat/activity', params: { ...r.current, goal: 'other' } })
    await peer.call('goal/list', {})
    const notifications = peer.messages.slice(before).filter(m => 'method' in m)
    if ('team' in scope && scope.team === 'other-team') assert.deepEqual(notifications, [])
    else {
      assert.equal(notifications.filter(m => m.method === 'seat/activity').length, 2)
      assert.ok(notifications.every(m => m.params.goal === run.goal))
      assert.deepEqual(notifications.filter(m => m.method === 'finding/changed').map(m => m.params.revision), [1])
    }
  }
  for (const topics of [['seats'], ['reviews'], ['teams']]) {
    assert.equal((await peer.call('client/subscribe', { topics, scope: { team: run.goal } })).ok, true)
    await peer.call('goal/list', {})
    const before = peer.messages.length
    broadcast({ method: 'finding/changed', params: { goal: run.goal, revision: 3 } })
    r.change('idle')
    await peer.call('goal/list', {})
    const methods = peer.messages.slice(before).filter(m => 'method' in m).map(m => m.method)
    assert.deepEqual(methods, topics[0] === 'reviews' ? ['finding/changed'] : topics[0] === 'seats' ? ['seat/activity'] : [])
  }
})

for (const phase of ['before seat read', 'during seat read'] as const) {
  test(`subscribe reconciles seat snapshots received ${phase}`, async t => {
    const r = await activityRig(t)
    const { peer, h, run } = r
    const { entered, release } = holdNextRead(h.host)
    t.after(release)
    if (phase === 'during seat read') Object.defineProperty(h.host, 'seatActivities', { value: () => {
      const sampled = r.current
      r.change('waiting')
      r.change('working')
      return [sampled]
    } })
    const subscribing = peer.call('client/subscribe', { topics: ['seats'], scope: { team: run.goal } })
    await entered
    if (phase === 'before seat read') { r.change('waiting'); r.change('working') }
    release()
    const acknowledged = await subscribing
    assert.equal(acknowledged.ok, true)
    assert.deepEqual(acknowledged.result, { baseline: 1 })
    await peer.call('goal/list', {})
    assert.deepEqual(peer.messages.filter(m => m.method === 'seat/activity').map(m => m.params.state), ['working'])
    r.change('idle')
    await peer.call('goal/list', {})
    assert.deepEqual(peer.messages.filter(m => m.method === 'seat/activity').map(m => m.params.state), ['working', 'idle'])
  })
}

for (const accepted of [true, false]) {
  test(`a ${accepted ? 'successful' : 'refused'} replacement preserves queued seat snapshots and review invalidations`, async t => {
    const r = await activityRig(t)
    const { peer, h, run } = r
    assert.equal((await peer.call('client/subscribe', { topics: ['seats', 'reviews'], scope: { team: run.goal } })).ok, true)
    await peer.call('goal/list', {})
    const before = peer.messages.length
    const { entered, release } = holdNextRead(h.host)
    t.after(release)
    const preceding = peer.call('goal/list', {})
    await entered
    if (!accepted) Object.defineProperty(h.host, 'pendingApprovalEvents', { value: () => { throw new Error('Synthetic approval baseline failure') } })
    const replacing = peer.call('client/subscribe', { topics: ['seats', 'reviews', 'waiting'], scope: { team: run.goal } })
    await new Promise<void>(resolve => { peer.socket.once('pong', () => resolve()); peer.socket.ping() })
    r.change('waiting')
    r.broadcast({ method: 'finding/changed', params: { goal: run.goal, revision: 4 } })
    r.change('working')
    r.broadcast({ method: 'finding/changed', params: { goal: run.goal, revision: 5 } })
    release()
    assert.equal((await preceding).ok, true)
    assert.equal((await replacing).ok, accepted)
    await peer.call('goal/list', {})
    assert.deepEqual(peer.messages.slice(before).filter(m => m.method === 'seat/activity').map(m => m.params.state), accepted ? ['working'] : ['waiting', 'working'])
    assert.deepEqual(peer.messages.slice(before).filter(m => m.method === 'finding/changed').map(m => m.params.revision), [4, 5])
    r.change('idle')
    await peer.call('goal/list', {})
    assert.equal(peer.messages.filter(m => m.method === 'seat/activity').at(-1).params.state, 'idle')
  })
}

test('client hello reports metering and goal insight is admitted only to the read tier', async t => {
  const { h, door, module } = await rig(t)
  const metered = new FakeRuntime({ id: runtimeId('metered'), capabilities: { metered: true } })
  h.host.register(metered)
  const peer = await Peer.open(door.socketPath); t.after(() => peer.socket.close())
  assert.equal((await peer.call('insight/goal', { goal: 'missing' })).error.code, 'helloFirst')
  const hello = await peer.hello()
  assert.equal(hello.result.runtimes.find((one: any) => one.id === h.runtime.info.id).metered, false)
  assert.equal(hello.result.runtimes.find((one: any) => one.id === metered.info.id).metered, true)
  assert.ok(hello.result.methods.includes('insight/goal'))
  assert.equal(module.clientRefusal('insight/goal', true, []), 'tierNotGranted')
  await h.host.call('workspace/open', { path: h.stateDir })
  const goal = await h.host.call('goal/create', { root: h.stateDir, sentence: 'Measure the synthetic Team' }) as any
  const insight = await peer.call('insight/goal', { goal: goal.goal.id })
  assert.equal(insight.ok, true, JSON.stringify(insight))
  assert.equal(insight.result.goal, goal.goal.id)
})


test('the run surface answers and audits its actual tier, without admitting other verbs', async t => {
  const { home, h, door, module } = await rig(t)
  const peer = await Peer.open(door.socketPath); t.after(() => peer.socket.close())
  await peer.hello()
  assert.equal(module.clientRefusal('workspace/open', true, ['read']), 'tierNotGranted')
  assert.equal((await peer.call('workspace/open', { path: home })).ok, true)
  assert.equal((await peer.call('flow/catalog', { root: home })).ok, true)
  assert.equal((await peer.call('flow/source', { root: home, id: '/tmp/outside.yaml' })).ok, false)
  const preview = await peer.call('flow/preview', { root: home, source })
  assert.ok(preview.result.token)
  assert.equal((await peer.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.result.token })).ok, true)
  assert.equal((await peer.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.result.token })).error.code, 'refused')
  assert.equal((await peer.call('workspace/open', null)).error.code, 'badRequest')
  assert.equal((await peer.call('flow/execution/stop', { run: 'missing' })).error.code, 'badRequest')
  assert.equal((await peer.call('approval/respond', null)).error.code, 'notOnClientSurface')
  await door.close()
  await peer.until(() => peer.socket.readyState === WebSocket.CLOSED)
  await h.host.call('audit/query', {})
  const entries = (await readFile(join(home, 'audit.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(one => one.via === 'client')
  for (const method of ['workspace/open', 'flow/start-goal']) assert.ok(entries.some(one => one.method === method && one.tier === 'run' && one.outcome === 'ok'))
  assert.ok(entries.some(one => one.method === 'flow/source' && one.tier === 'read' && one.outcome === 'failed'))
  assert.ok(entries.some(one => one.method === 'workspace/open' && one.tier === 'run' && one.outcome === 'refused'))
})

test('stop wire validation bounds the reason and ended runs remain unchanged', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  for (const reason of ['', '  ', 'x'.repeat(4097)]) assert.equal((await peer.call('flow/execution/stop', { run: run.id, reason })).error.code, 'badRequest')
  const stopped = await peer.call('flow/execution/stop', { run: run.id, reason: 'Changed' })
  assert.equal(stopped.result.state, 'stopped')
  // The command line's own stop: still the person's to the engine, with the door it came through.
  assert.deepEqual(stopped.result.end, { kind: 'stopped', by: 'person', via: { via: 'cli', client: 'test@1' } })
  assert.deepEqual((await peer.call('flow/execution/stop', { run: run.id, reason: 'Again' })).result, stopped.result)
})

test('answer grants are off by default and read the desk preference and environment on every hello', async t => {
  const { h, door } = await rig(t)
  const env = process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']
  delete process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']
  t.after(() => { if (env === undefined) delete process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']; else process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = env })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  assert.deepEqual((await peer.hello()).result.tiers, ['read', 'run'])
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  assert.deepEqual((await peer.hello()).result.tiers, ['read', 'run', 'answer'])
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: 'true' } })
  assert.deepEqual((await peer.hello()).result.tiers, ['read', 'run'])
  process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = '1'
  assert.deepEqual((await peer.hello()).result.tiers, ['read', 'run', 'answer'])
})

test('intent actions have explicit tiers, and a live setting revokes an existing connection', async t => {
  const { h, home, door, module } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const params = { room: run.goal, id: 1, action: 'done', outcome: 'done' }
  assert.equal((await peer.call('team/intent', params)).error.code, 'tierNotGranted')
  for (const action of ['reopen', 'release', 'block', 'missing']) assert.equal((await peer.call('team/intent', { ...params, action })).error.code, 'notOnClientSurface')
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  assert.equal((await peer.call('team/intent', { ...params, outcome: 'unknown' })).error.code, 'refused')
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: false } })
  assert.equal((await peer.call('team/intent', params)).error.code, 'tierNotGranted')
  assert.equal((module.clientRefusal as (...args: unknown[]) => unknown)('team/intent', true, ['read', 'run'], { action: 'abandon' }), null)
  assert.equal((module.clientRefusal as (...args: unknown[]) => unknown)('team/intent', true, ['read', 'run'], { action: 'done' }), 'tierNotGranted')
})

test('concurrent person answers have one winner, preserve its handoff and converge every waiting subscriber', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const peers = await Promise.all([Peer.open(door.socketPath), Peer.open(door.socketPath)])
  t.after(() => peers.forEach(peer => peer.socket.close()))
  for (const peer of peers) { await peer.hello(); await peer.call('client/subscribe', { topics: ['waiting'], scope: { team: run.goal } }) }
  const results = await Promise.all(peers.map((peer, i) => peer.call('team/intent', { room: run.goal, id: 1, action: 'done', outcome: 'done', context: `Context ${i}` })))
  assert.equal(results.filter(result => result.ok).length, 1)
  assert.equal(results.find(result => !result.ok).error.code, 'alreadyAnswered')
  const view = await h.host.call('goal/read', { goal: run.goal })
  assert.equal(view.board.intents[0]!.handoff, `Context ${results.findIndex(result => result.ok)}`)
  const signals = view.board.channel.filter(entry => entry.kind === 'signal' && entry.signal === 'completed')
  assert.equal(signals.length, 1)
  assert.match(JSON.stringify(signals), /command line.*test@1/)
  for (const peer of peers) await peer.until(() => peer.messages.some(message => message.method === 'team/changed' && message.params.state.intents[0].state === 'done'))
  await assert.rejects(h.host.call('team/intent', { room: run.goal, id: 1, action: 'done', outcome: 'done', context: 'A later window answer' }), /already answered/i)
  await h.host.call('audit/query', {})
  const audit = (await readFile(join(home, 'audit.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.ok(audit.some(entry => entry.method === 'team/intent' && entry.tier === 'answer' && entry.outcome === 'ok'))
  assert.ok(audit.some(entry => entry.method === 'team/intent' && entry.tier === 'answer' && entry.code === 'alreadyAnswered'))
})

for (const action of ['done', 'abandon'] as const) {
  test(`a client ${action} refuses a failed board save and leaves the card answerable`, async t => {
    const { h, home, door } = await rig(t)
    await h.host.call('workspace/open', { path: home })
    await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
    const preview = await h.host.call('flow/preview', { root: home, source })
    const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Save proof', token: preview.token! })
    const before = (await h.host.call('goal/read', { goal: run.goal })).board
    const save = GoalStore.prototype.save
    GoalStore.prototype.save = async function(document, revision) {
      if (document.goal.id === run.goal && document.board.intents[0]?.state === (action === 'done' ? 'done' : 'abandoned')) throw new Error('Synthetic board save failure')
      return save.call(this, document, revision)
    }
    t.after(() => { GoalStore.prototype.save = save })
    const peer = await Peer.open(door.socketPath); t.after(() => peer.socket.close())
    await peer.hello()
    const answer = await peer.call('team/intent', { room: run.goal, id: 1, action, outcome: 'done', context: 'The refused handoff', reason: 'Replan' })
    assert.equal(answer.ok, false, 'a rolled-back mutation cannot be reported as accepted')
    assert.equal(answer.error.code, 'refused')
    assert.deepEqual((await h.host.call('goal/read', { goal: run.goal })).board.intents, before.intents)
    assert.equal((await h.host.call('goal/read', { goal: run.goal })).board.channel.filter(entry => entry.kind === 'signal' && ['completed', 'abandoned'].includes(entry.signal)).length, 0)
    await h.host.call('audit/query', {})
    const audit = (await readFile(join(home, 'audit.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.ok(audit.some(entry => entry.method === 'team/intent' && entry.code === 'refused' && entry.outcome !== 'ok'))
    GoalStore.prototype.save = save
    assert.equal((await peer.call('team/intent', { room: run.goal, id: 1, action, outcome: 'done', reason: 'Replan' })).ok, true, 'a retry can answer after persistence recovers')
  })
}

for (const second of ['done', 'abandon'] as const) {
  test(`a second client’s ${second} waits for the first answer to be saved, and takes the card when that save fails`, async t => {
    const { h, home, door } = await rig(t)
    await h.host.call('workspace/open', { path: home })
    await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
    const preview = await h.host.call('flow/preview', { root: home, source })
    const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'First answer proof', token: preview.token! })
    const save = GoalStore.prototype.save
    let reached!: () => void, release!: () => void
    const atSave = new Promise<void>(resolve => { reached = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    let failed = false
    // The first answer's save is held, then fails: the card was only ever answered in memory.
    GoalStore.prototype.save = async function(document, revision) {
      if (!failed && document.goal.id === run.goal && document.board.intents[0]?.state === 'done') {
        failed = true
        reached()
        await gate
        throw new Error('Synthetic board save failure')
      }
      return save.call(this, document, revision)
    }
    t.after(() => { release(); GoalStore.prototype.save = save })
    const peers = await Promise.all([Peer.open(door.socketPath), Peer.open(door.socketPath)])
    t.after(() => peers.forEach(peer => peer.socket.close()))
    for (const peer of peers) await peer.hello()
    // The held save is also let go inside the test, so a failed assertion cannot leave the host stopping behind it.
    try {
      const first = peers[0]!.call('team/intent', { room: run.goal, id: 1, action: 'done', outcome: 'done', context: 'First context' })
      await atSave
      let told = false
      const next = peers[1]!.call('team/intent', { room: run.goal, id: 1, action: second, outcome: 'done', context: 'Second context', reason: 'Replan' }).then(result => { told = true; return result })
      // An absence proof, so a short window: the first answer has not landed, so it has not won yet.
      await new Promise(resolve => setTimeout(resolve, 150))
      assert.equal(told, false, 'the second client is not told the card was answered while that answer is only in memory')
      release()
      const [one, two] = await Promise.all([first, next])
      assert.equal(one.ok, false, 'a rolled-back answer cannot be reported as accepted')
      assert.equal(one.error.code, 'refused')
      assert.equal(two.ok, true, JSON.stringify(two))
      const view = (await h.host.call('goal/read', { goal: run.goal })).board
      assert.equal(view.intents[0]!.state, second === 'done' ? 'done' : 'abandoned')
      if (second === 'done') assert.equal(view.intents[0]!.handoff, 'Second context')
      assert.equal(view.channel.filter(entry => entry.kind === 'signal' && ['completed', 'abandoned'].includes(entry.signal)).length, 1, 'only the answer that stood is signalled')
    } finally { release(); GoalStore.prototype.save = save }
  })
}

test('a second client answer is refused as late only once the first has landed', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'First answer proof', token: preview.token! })
  const save = GoalStore.prototype.save
  let reached!: () => void, release!: () => void
  const atSave = new Promise<void>(resolve => { reached = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  let held = false
  GoalStore.prototype.save = async function(document, revision) {
    if (!held && document.goal.id === run.goal && document.board.intents[0]?.state === 'done') { held = true; reached(); await gate }
    return save.call(this, document, revision)
  }
  t.after(() => { release(); GoalStore.prototype.save = save })
  const peers = await Promise.all([Peer.open(door.socketPath), Peer.open(door.socketPath)])
  t.after(() => peers.forEach(peer => peer.socket.close()))
  for (const peer of peers) await peer.hello()
  try {
    const first = peers[0]!.call('team/intent', { room: run.goal, id: 1, action: 'done', outcome: 'done', context: 'First context' })
    await atSave
    let told = false
    const next = peers[1]!.call('team/intent', { room: run.goal, id: 1, action: 'done', outcome: 'done', context: 'Second context' }).then(result => { told = true; return result })
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(told, false, 'the second client is not refused as late while the first answer is only in memory')
    release()
    const [one, two] = await Promise.all([first, next])
    assert.equal(one.ok, true, JSON.stringify(one))
    assert.equal(two.ok, false)
    assert.equal(two.error.code, 'alreadyAnswered')
    assert.equal((await h.host.call('goal/read', { goal: run.goal })).board.intents[0]!.handoff, 'First context')
  } finally { release(); GoalStore.prototype.save = save }
})

test('client abandon observes routing without invoking the disposer flush', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Routing proof', token: preview.token! })
  const flush = h.host.flowsPlane.flush.bind(h.host.flowsPlane)
  Object.defineProperty(h.host.flowsPlane, 'flush', { configurable: true, value: async () => { throw new Error('Disposer flush cancels unrelated attendance timers') } })
  const peer = await Peer.open(door.socketPath); t.after(() => peer.socket.close())
  await peer.hello()
  try {
    const answer = await peer.call('team/intent', { room: run.goal, id: 1, action: 'abandon', reason: 'Replan' })
    assert.equal(answer.ok, true, JSON.stringify(answer))
    assert.deepEqual(answer.result, { role: 'decide', nextRole: null })
  } finally { Object.defineProperty(h.host.flowsPlane, 'flush', { configurable: true, value: flush }) }
})

for (const successor of [false, true]) {
  test(`client abandon returns while a ${successor ? 'successor' : 'different run'} check is still held`, async t => {
    const { h, home, door } = await rig(t)
    await h.host.call('workspace/open', { path: home })
    const check = '  gate: { kind: check, run: "sleep 30", timeout: 60, exits: { "0": pass }, otherwise: fail }\n'
    const personSource = successor
      ? source.replace('seed:', `${check}seed:`).replace('rules: []', 'rules:\n  - { id: gate, on: decide, then: { role: gate, title: Check } }')
      : source
    const preview = await h.host.call('flow/preview', { root: home, source: personSource })
    const run = await h.host.call('flow/start-goal', { root: home, source: personSource, sentence: 'Routing proof', token: preview.token! })
    let checkingRun: string | undefined
    let starting: Promise<unknown> | undefined
    try {
      if (!successor) {
        const checkSource = `version: 2\nname: Held check\nroles:\n${check}seed: { role: gate, title: Check }\nrules: []\n`
        const preview = await h.host.call('flow/preview', { root: home, source: checkSource })
        starting = h.host.call('flow/start-goal', { root: home, source: checkSource, sentence: 'Other check', token: preview.token! })
      }
      const peer = await Peer.open(door.socketPath); t.after(() => peer.socket.close())
      await peer.hello()
      if (!successor) await peer.until(() => {
        const checking = h.host.flowsPlane.executionSummaries({ active: true }).find(one => one.id !== run.id && one.role === 'gate')
        checkingRun = checking?.id
        return checkingRun !== undefined
      })
      else checkingRun = run.id
      let timer: ReturnType<typeof setTimeout> | undefined
      t.after(() => { if (timer) clearTimeout(timer) })
      const answer = await Promise.race([
        peer.call('team/intent', { room: run.goal, id: 1, action: 'abandon', reason: 'Replan' }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Abandon waited for the held check')), 10_000) }),
      ])
      clearTimeout(timer)
      assert.equal(answer.ok, true, JSON.stringify(answer))
      assert.deepEqual(answer.result, { role: 'decide', nextRole: successor ? 'gate' : null })
      assert.equal((await h.host.call('flow/execution', { run: checkingRun! })).state, 'running', 'the check was not stopped to make abandon return')
    } finally {
      if (checkingRun) await h.host.call('flow/execution/stop', { run: checkingRun, reason: 'Test cleanup' })
      await starting
    }
  })
}


test('a missing card keeps its structured refusal through the client door', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Missing card proof', token: preview.token! })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const reply = await peer.call('team/intent', { room: run.goal, id: 999, action: 'abandon' })
  assert.equal(reply.ok, false)
  assert.equal(reply.error.code, 'cardMissing')
  assert.equal(reply.error.message, 'There is no card #999 on this board.')
})

test('a host-only connection maximum is immutable and intersects live grants after hello', async t => {
  const { h, home, directory, door, module } = await rig(t)
  await door.close()
  const maximum: import('@harnessdesk/protocol').ClientTier[] = ['read']
  const options = { host: h.host, logger: silent, home, directory, hostVersion: 'test',
    policy: { identity: 'synthetic-restricted', maximumTiers: maximum, authorize: async () => null } }
  const restricted = await module.openClientDoor(options)
  assert.ok(restricted)
  t.after(() => restricted.close())
  const peer = await Peer.open(restricted.socketPath)
  t.after(() => peer.socket.close())
  assert.deepEqual((await peer.hello()).result.tiers, ['read'])
  maximum.push('run', 'answer')
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  assert.deepEqual((await peer.hello()).result.tiers, ['read'])
  assert.equal((await peer.call('workspace/open', { path: home })).error.code, 'tierNotGranted')
  assert.equal((await peer.call('goal/list', {})).ok, true)
  h.host.clientTiers = () => []
  assert.equal((await peer.call('goal/list', {})).error.code, 'tierNotGranted')
})

test('a connected outside client cannot call any Lead window control even with answer tier', async t => {
  const { door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await peer.hello()
  for (const method of ['lead/action/perform', 'lead/approval/revoke', 'lead/thread/read', 'lead/thread/send', 'lead/card/decide', 'lead/settings/read', 'lead/settings/update', 'lead/resume',
    'lead/desk/summary', 'lead/usage/summary', 'lead/chat/list', 'lead/chat/read', 'lead/chat/start', 'lead/chat/send', 'lead/chat/stop']) {
    assert.equal(hello.result.methods.includes(method), false, method)
    const result = await peer.call(method, {})
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'notOnClientSurface')
  }
})

test('chat activity needs a canonical project scope and a live single-chat read grant', async t => {
  const { directory, home, h, door, module } = await rig(t)
  await door.close()
  let broadcast!: (notification: WireNotification) => void
  const add = h.host.addBroadcaster.bind(h.host)
  Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
  const checked: string[] = []
  let granted = true
  const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test', policy: {
    identity: 'lead', maximumTiers: ['read'], authorize: async request => {
      if (request.method === 'lead/chat/read') { checked.push(request.params.id); return granted ? null : 'leadScope' }
      return null
    },
  } })
  assert.ok(reopened)
  t.after(() => reopened.close())
  const peer = await Peer.open(reopened.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const projectDirectory = join(directory, 'project')
  await mkdir(projectDirectory)
  const project = await realpath(projectDirectory)
  const event = (root = project) => ({ method: 'lead/chat/changed', params: { id: 'demo:session-1', project: root, state: 'idle' } } as unknown as WireNotification)
  assert.deepEqual(module.topicsOf(event()), ['chats'])
  for (const scope of [undefined, { team: 'other' }, { project, team: 'other' }, { project: '/tmp/other' }, { project }]) {
    assert.equal((await peer.call('client/subscribe', { topics: ['chats'], ...(scope ? { scope } : {}) })).ok, true)
    const before = peer.messages.length
    broadcast(event())
    broadcast(event('/tmp/other'))
    await peer.call('goal/list', {})
    assert.deepEqual(peer.messages.slice(before).filter(m => m.method === 'lead/chat/changed'), scope?.project === project && !('team' in scope) ? [event()] : [])
  }
  assert.ok(checked.includes('demo:session-1'))
  granted = false
  const before = peer.messages.length
  broadcast(event())
  await peer.call('goal/list', {})
  assert.equal(peer.messages.slice(before).some(m => m.method === 'lead/chat/changed'), false)
  granted = true
  await rm(projectDirectory, { recursive: true, force: true })
  broadcast(event())
  await peer.call('goal/list', {})
  assert.equal(peer.messages.slice(before).some(m => m.method === 'lead/chat/changed'), false)
})

test('chat subscribe replays only admitted tracked states and reconciles completion during the read', async t => {
  const { directory, home, h, door, module } = await rig(t)
  await door.close()
  const projectDirectory = join(directory, 'project')
  await mkdir(projectDirectory)
  const project = await realpath(projectDirectory)
  let broadcast!: (notification: WireNotification) => void
  const add = h.host.addBroadcaster.bind(h.host)
  Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
  const chat = (id: string, state: string, root = project) => ({ id, project: root, state, stage: state === 'waiting' ? 'you-answer' : state === 'running' ? 'working' : 'idle' })
  Object.defineProperty(h.host, 'leadChatActivities', { value: async () => {
    broadcast({ method: 'lead/chat/changed', params: chat('demo:session-1', 'waiting') } as WireNotification)
    broadcast({ method: 'lead/chat/changed', params: chat('demo:session-1', 'idle') } as WireNotification)
    return [chat('demo:session-1', 'running'), chat('demo:refused', 'idle'), chat('demo:other', 'idle', '/tmp/other')]
  } })
  const reopened = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test', policy: {
    identity: 'lead', maximumTiers: ['read'], authorize: async request => request.method === 'lead/chat/read' && request.params.id !== 'demo:session-1' ? 'leadScope' : null,
  } })
  assert.ok(reopened)
  t.after(() => reopened.close())
  const peer = await Peer.open(reopened.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const result = await peer.call('client/subscribe', { topics: ['chats'], scope: { project } })
  assert.deepEqual(result.result, { baseline: 1 })
  await peer.call('goal/list', {})
  assert.deepEqual(peer.messages.filter(m => m.method === 'lead/chat/changed'), [{ method: 'lead/chat/changed', params: chat('demo:session-1', 'idle') }])
  const before = peer.messages.length
  await peer.call('client/subscribe', { topics: ['chats'] })
  await peer.call('goal/list', {})
  assert.deepEqual(peer.messages.slice(before).filter(m => m.method === 'lead/chat/changed'), [])
})

test('outside clients cannot subscribe to chat baselines or live changes', async t => {
  const { door, h, home } = await rig(t)
  let broadcast!: (notification: WireNotification) => void
  const add = h.host.addBroadcaster.bind(h.host)
  Object.defineProperty(h.host, 'addBroadcaster', { value: (callback: typeof broadcast) => { broadcast = callback; return add(callback) } })
  let reads = 0
  Object.defineProperty(h.host, 'leadChatActivities', { value: async () => { reads++; return [{ id: 'demo:chat', project: home, state: 'idle', stage: 'idle' }] } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await peer.hello()
  assert.equal(hello.result.methods.some((method: string) => method.startsWith('lead/chat/')), false)
  for (const scope of [undefined, { project: home }]) {
    const result = await peer.call('client/subscribe', { topics: ['chats'], ...(scope ? { scope } : {}) })
    assert.equal(result.error?.code, 'notOnClientSurface')
  }
  broadcast({ method: 'lead/chat/changed', params: { id: 'demo:chat', project: home, state: 'idle', stage: 'idle' } })
  await peer.call('goal/list', {})
  assert.equal(reads, 0)
  assert.equal(peer.messages.some(message => message.method === 'lead/chat/changed'), false)
})

test('private summaries, chat methods and subscriptions require host-policy access before dispatch', () => {
  for (const method of ['lead/desk/summary', 'lead/usage/summary', 'lead/chat/list', 'lead/chat/read', 'lead/chat/start', 'lead/chat/send', 'lead/chat/stop']) {
    assert.equal(doorModule.clientRefusal(method, true, ['read', 'run', 'answer'], {}), 'notOnClientSurface')
    assert.equal(doorModule.clientRefusal(method, true, ['read', 'run'], {}, true), null)
  }
  for (const scope of [undefined, { project: '/workspace/demo' }]) {
    const params = { topics: ['chats'], ...(scope ? { scope } : {}) }
    assert.equal(doorModule.clientRefusal('client/subscribe', true, ['read', 'run'], params), 'notOnClientSurface')
    assert.equal(doorModule.clientRefusal('client/subscribe', true, ['read'], params, true), null)
  }
  assert.equal(doorModule.clientRefusal('client/subscribe', true, ['read'], { topics: ['runs'] }), null)
})

test('an assistant cannot continue an earlier Run: Run again is work on an existing Team, refused and refunded', async t => {
  const { home, h, door } = await rig(t)
  // The Flow is saved in the project, so the only thing wrong with the start below is what it continues.
  await mkdir(join(home, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(home, '.harnessdesk', 'flows', 'demo.yml'), source)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const earlier = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const view = await h.host.call('goal/read', { goal: earlier.goal })
  await h.host.call('team/intent', { room: view.board.id, id: view.board.intents[0]!.id, action: 'done', outcome: 'done' })
  const settled = Date.now() + LOADED_MACHINE_MS
  while ((await h.host.call('flow/execution', { run: earlier.id })).state === 'running') {
    assert.ok(Date.now() < settled, 'the earlier Run settles'); await new Promise(r => setTimeout(r, 10))
  }
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await allowAssistant(h.host, peer, { start: true })
  assert.ok(hello.result, JSON.stringify(hello))
  const again = await peer.call('flow/preview', { root: home, source, continues: earlier.id })
  assert.ok(again.result?.token, JSON.stringify(again))
  const refused = await peer.call('flow/start-goal', { root: home, source, sentence: 'Demo again', token: again.result.token, continues: earlier.id })
  assert.equal(refused.error?.code, 'refused', JSON.stringify(refused))
  assert.match(refused.error.message, /existing Team/)
  assert.equal((await h.host.call('app/mcpStarts/get', {})).started, 0, 'the refused start is given back')
  const teams = (await h.host.call('flow/executions', { active: false })).filter(run => run.team === earlier.goal)
  assert.equal(teams.length, 1, 'nothing new ran in the earlier Team')

  // The same saved Flow, started fresh, is a start an assistant may make.
  const fresh = await peer.call('flow/preview', { root: home, source })
  const started = await peer.call('flow/start-goal', { root: home, source, sentence: 'Demo fresh', token: fresh.result.token })
  assert.ok(started.result?.id, JSON.stringify(started))
  assert.notEqual(started.result.goal, earlier.goal)
  assert.equal((await h.host.call('app/mcpStarts/get', {})).started, 1)
})

test('the plugin reload door answers the command line only, never an assistant', async t => {
  const { h, door } = await rig(t)
  const client = await Peer.open(door.socketPath)
  const tool = await Peer.open(door.socketPath)
  t.after(() => { client.socket.close(); tool.socket.close() })
  const hello = await client.hello()
  assert.ok(hello.result.methods.includes('plugin/reload'))
  await allowAssistant(h.host, tool, { start: true })
  const params = { folder: '/work/demo', fingerprint: 'a'.repeat(64) }
  assert.equal((await tool.call('plugin/reload', params)).error.code, 'notOnClientSurface')
  for (const method of ['plugin/reload/read', 'plugin/reload/allow']) {
    assert.equal((await client.call(method, { allowed: true })).error.code, 'notOnClientSurface', `${method} is the window's`)
  }
  // A released build, with the switch off: refused, saying nothing about the folder.
  const answer = await client.call('plugin/reload', params)
  assert.equal(answer.result.outcome, 'refused', JSON.stringify(answer))
  assert.match(answer.result.message, /Reload from the command line is off/)
})

test('what a person wrote and did not send is the window’s: the command line and an assistant are refused it', async t => {
  const { h, door } = await rig(t)
  await h.host.call('app/unsent/keep', { key: 'a', draft: { live: { text: 'half a sentence' }, recoverable: [] } })
  const client = await Peer.open(door.socketPath), tool = await Peer.open(door.socketPath)
  t.after(() => { client.socket.close(); tool.socket.close() })
  const hello = await client.hello()
  await allowAssistant(h.host, tool, { start: true })
  for (const [method, params] of [['app/unsent/get', {}], ['app/unsent/keep', { key: 'a', draft: null }]] as const) {
    assert.ok(!hello.result.methods.includes(method))
    for (const peer of [client, tool]) {
      const answer = await peer.call(method, params)
      assert.equal(answer.error.code, 'notOnClientSurface')
      assert.doesNotMatch(JSON.stringify(answer), /half a sentence/)
    }
  }
  assert.equal((await h.host.call('app/unsent/get', {})).length, 1)
})

test('a client cannot use a brief to bypass the start policy or send into an arbitrary chat', async t => {
  const { h, door, home } = await rig(t)
  const client = await Peer.open(door.socketPath)
  const tool = await Peer.open(door.socketPath)
  t.after(() => { client.socket.close(); tool.socket.close() })
  await client.hello()
  await allowAssistant(h.host, tool, { start: true })
  const params = { brief: 'Read', cwd: home, mode: 'full' }
  await h.host.call('workspace/open', { path: home })
  assert.match((await tool.call('brief/start', params)).error.message, /assistant cannot start work with full access/)
  assert.equal((await tool.call('brief/start', { brief: 'Read', continue: 'ordinary' })).error.code, 'refused')
  assert.equal((await client.call('brief/start', { ...params, mode: 'other' })).error.code, 'badRequest')
  assert.equal((await client.call('brief/start', { ...params, sessionId: 'ordinary' })).error.code, 'badRequest')
  assert.equal((await client.call('brief/start', { brief: 'Read', continue: 'ordinary' })).error.code, 'refused')
  const unsupported = await client.call('brief/start', params)
  assert.equal(unsupported.error.code, 'refused')
  assert.match(unsupported.error.message, /cannot hold --mode full/)
})

test('an assistant nobody has answered for learns nothing: not the desk, its agents or a refusal it could read past', async t => {
  const { h, door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  // A client that cannot ask is refused without a page.
  const { ask: _ask, ...silentHello } = assistantHello()
  const refused = await peer.call('client/hello', silentHello)
  assert.equal(refused.error?.code, 'assistantNotAllowed', JSON.stringify(refused))
  assert.equal(refused.result, undefined)
  assert.deepEqual((await h.host.call('assistants/state', {})).asking, [])
  assert.equal((await peer.call('goal/list', {})).error.code, 'helloFirst')
  // One that asks and cannot wait is told to come back; the page stays for the person.
  const waiting = await peer.call('client/hello', assistantHello(['start'], 1))
  assert.equal(waiting.error?.code, 'assistantWaiting', JSON.stringify(waiting))
  assert.deepEqual((await askedPage(h.host)).needs, ['look', 'start'])
  // The command line beside it is not an assistant, and is not asked about.
  const line = await Peer.open(door.socketPath)
  t.after(() => line.socket.close())
  assert.equal((await line.hello()).result.assistant, undefined)
})

/* A Run an MCP client stopped was recorded as the person's own stop, so its page read "By you" (#2902). */
test('a stop records who asked for it: an assistant by its name, the Lead, or the person in the window', async t => {
  const { h, home, directory, door, module } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const begin = async () => {
    const preview = await h.host.call('flow/preview', { root: home, source })
    return h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  }
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await allowAssistant(h.host, peer, { start: true })
  const run = await begin()
  const stopped = await peer.call('flow/execution/stop', { run: run.id, reason: 'Not needed now' })
  assert.equal(stopped.ok, true, JSON.stringify(stopped.error))
  assert.equal(stopped.result.end.by, 'person', 'the engine treats it as a stop somebody asked for')
  assert.deepEqual(stopped.result.end.via, { via: 'mcp', client: 'example-client@1.0.0' })
  assert.equal(stoppedTitle(runStopper(stopped.result.end)!), 'Stopped by an assistant')
  // A claim in the call itself is not read: the wire refuses it.
  assert.equal((await peer.call('flow/execution/stop', { run: run.id, reason: 'Again', via: { via: 'lead' } })).ok, false)

  await door.close()
  const lead = await module.openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: 'test',
    policy: { identity: 'the-lead', maximumTiers: ['read', 'run'], authorize: async () => null } })
  assert.ok(lead)
  t.after(() => lead.close())
  const manager = await Peer.open(lead.socketPath)
  t.after(() => manager.socket.close())
  await manager.hello()
  const second = await begin()
  assert.deepEqual((await manager.call('flow/execution/stop', { run: second.id, reason: 'Superseded' })).result.end, { kind: 'stopped', by: 'person', via: { via: 'lead' } })

  const third = await begin()
  assert.deepEqual((await h.host.call('flow/execution/stop', { run: third.id, reason: 'Mine' })).end, { kind: 'stopped', by: 'person' })
})

test('an assistant holds what the person ticked and nothing else, and a change reaches a connection already open', async t => {
  const { h, door } = await rig(t)
  await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  const hello = await allowAssistant(h.host, peer)
  assert.deepEqual(hello.result.tiers, ['read'])
  assert.deepEqual(hello.result.assistant, { may: { look: true, start: false, settings: false }, starts: { remaining: 20, daily: 20 } })
  assert.equal((await peer.call('goal/list', {})).ok, true)
  const start = await peer.call('flow/start-goal', { root: '/tmp', source, sentence: 'Demo', token: 'x' })
  assert.equal(start.error.code, 'assistantNotAllowed')
  assert.match(start.error.message, /Settings › Permissions › Assistants/)
  // "Let command-line clients answer for me" is about the command line. An assistant never answers for the person.
  const answer = await peer.call('team/intent', { room: 'x', id: 1, action: 'done', outcome: 'done' })
  assert.equal(answer.error.code, 'assistantNotAllowed')
  assert.match(answer.error.message, /cannot answer for the person/)

  const { id } = (await h.host.call('assistants/state', {})).assistants[0]!
  await h.host.call('assistants/update', { id, permission: 'start', allowed: true })
  const allowed = await peer.call('flow/start-goal', { root: '/tmp', source, sentence: 'Demo', token: 'x' })
  assert.notEqual(allowed.error?.code, 'assistantNotAllowed', 'the next request finds the new answer')

  // A second assistant is its own answer.
  const other = await Peer.open(door.socketPath)
  t.after(() => other.socket.close())
  assert.equal((await other.call('client/hello', assistantHello([], 1, 'another-client'))).error?.code, 'assistantWaiting')
})

test('an assistant cannot set aside a question that is the person’s to answer', async t => {
  const { h, home, door } = await rig(t)
  await h.host.call('workspace/open', { path: home })
  const preview = await h.host.call('flow/preview', { root: home, source })
  const run = await h.host.call('flow/start-goal', { root: home, source, sentence: 'Demo', token: preview.token! })
  const peer = await Peer.open(door.socketPath), line = await Peer.open(door.socketPath)
  t.after(() => { peer.socket.close(); line.socket.close() })
  await line.hello(); await allowAssistant(h.host, peer, { start: true })
  const { board } = await h.host.call('goal/read', { goal: run.goal })
  const card = board.intents[0]!.id, params = { room: board.id, id: card, action: 'abandon', reason: 'Not needed' }
  const refused = await peer.call('team/intent', params)
  assert.equal(refused.error?.code, 'refused', JSON.stringify(refused))
  assert.match(refused.error.message, /the person’s to answer/)
  assert.equal((await h.host.call('goal/read', { goal: run.goal })).board.intents.find(one => one.id === card)!.state, board.intents[0]!.state)
  assert.equal((await line.call('team/intent', params)).ok, true, 'the person’s own command line still can')
})

test('removing an assistant ends what it has open, and leaves the command line alone', async t => {
  const { h, door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  const line = await Peer.open(door.socketPath)
  t.after(() => { peer.socket.close(); line.socket.close() })
  await line.hello()
  await allowAssistant(h.host, peer)
  const closed = new Promise<[number, string]>(resolve => peer.socket.once('close', (code, reason) => resolve([code, reason.toString()])))
  await h.host.call('assistants/remove', { id: (await h.host.call('assistants/state', {})).assistants[0]!.id })
  assert.deepEqual(await closed, [1008, 'assistant-not-allowed'])
  assert.equal((await line.call('goal/list', {})).ok, true)
})

test('who may use the desk is decided in its window, never over the door', async t => {
  const { h, door } = await rig(t)
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await allowAssistant(h.host, peer, { start: true, settings: true })
  for (const [method, params] of [
    ['assistants/state', {}], ['assistants/answer', { id: 'x', allow: true, start: true, settings: true }],
    ['assistants/update', { id: 'x', permission: 'start', allowed: true }], ['assistants/remove', { id: 'x' }],
    ['app/mcpStarts/set', { revision: 0, dailyStarts: 50 }],
  ] as const) assert.equal((await peer.call(method, params)).error?.code, 'notOnClientSurface', method)
  assert.ok(!peer.messages.some(one => one.method === 'assistants/changed'), 'nor is it told about the others')
})
