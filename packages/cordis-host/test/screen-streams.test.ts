import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ScreenHelperError, ScreenRecordReader, ScreenStreams, SCREEN_RECORD_MAX, type ScreenStream, type ScreenStreamHandlers } from '../src/screen-streams.js'
import { ComputerBusyError, ComputerEngine, computerNeverAllowed } from '../src/computer-engine.js'
import { withComputerInvocation } from '../src/computer-invocation.js'

const fake = fileURLToPath(new URL('./fixtures/fake-screen-helper.mjs', import.meta.url))
const viewport = { width: 390, height: 700, pixelScale: 3, textScale: 1 }

const record = (type: number, payload: Buffer) => {
  const out = Buffer.alloc(5 + payload.length)
  out.writeUInt32BE(1 + payload.length, 0); out[4] = type; payload.copy(out, 5)
  return out
}

/** Keeps the stream it opened last, so a test can play the host's part: answering each `fit` as saved. */
class AnsweringStreams extends ScreenStreams {
  last: ScreenStream | null = null
  override open(handlers: ScreenStreamHandlers): ScreenStream { return this.last = super.open(handlers) }
}

async function rig(t: { after(fn: () => Promise<void> | void): void }, config: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hd-screen-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const streams = new AnsweringStreams({ executable: process.execPath, args: [fake], env: { ...process.env, FAKE_SCREEN: JSON.stringify(config), FAKE_SCREEN_DIR: dir } })
  const events: Record<string, unknown>[] = [], frames: Uint8Array[] = [], exits: boolean[] = []
  const handlers: ScreenStreamHandlers = {
    // The helper moves a fitted window only once the host says its record is saved.
    onEvent: e => { events.push(e); if (e.event === 'fit') streams.last?.send('recorded', { seq: e.seq, saved: true }) },
    onFrame: f => { frames.push(f) }, onExit: expected => { exits.push(expected) },
  }
  const lines = async (file: string) => { try { return (await readFile(join(dir, file), 'utf8')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) } catch { return [] } }
  return { dir, streams, events, frames, exits, handlers, lines }
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) { if (Date.now() > end) throw new Error('timed out'); await new Promise(resolve => setTimeout(resolve, 5)) }
}

test('the record reader takes records split anywhere and refuses an impossible length', () => {
  const reader = new ScreenRecordReader()
  const one = record(1, Buffer.from('{"event":"gone"}')), two = record(2, Buffer.from([1, 2, 3]))
  const joined = Buffer.concat([one, two])
  const out = []
  for (let at = 0; at < joined.length; at += 3) out.push(...reader.push(joined.subarray(at, at + 3)))
  assert.deepEqual(out.map(r => [r.type, r.payload.toString('hex')]), [[1, Buffer.from('{"event":"gone"}').toString('hex')], [2, '010203']])
  const big = Buffer.alloc(4); big.writeUInt32BE(SCREEN_RECORD_MAX + 1, 0)
  assert.throws(() => new ScreenRecordReader().push(big))
  assert.throws(() => new ScreenRecordReader().push(Buffer.alloc(4)))
})

test('a stream answers, fits before it replies, and sends video only while it holds credit', async t => {
  const r = await rig(t)
  const stream = r.streams.open(r.handlers)
  t.after(() => stream.kill())
  const list = await stream.request('windows')
  assert.equal((list.windows as unknown[]).length, 4)
  const started = await stream.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  assert.equal(started.fitted, true)
  assert.deepEqual(started.size, { width: 390, height: 700 })
  // The fit event is written before the reply, so the host can record it first.
  assert.equal(r.events[0]?.event, 'fit')
  assert.equal(r.events[0]?.seq, 1)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(r.frames.length, 0)
  assert.equal(stream.send('credit', { n: 2 }), true)
  await until(() => r.frames.length === 2)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(r.frames.length, 2)
  // The body without its stream id: version, codec, flags (the first is a keyframe), reserved, seq.
  assert.deepEqual([...r.frames[0]!.subarray(0, 4)], [1, 1, 1, 0])
  assert.equal(r.frames[1]![2], 0)
  assert.equal(Buffer.from(r.frames[1]!).readUInt32BE(4), 2)
  stream.send('rate', { fps: 15, bitrate: 1_000_000 })
  const inspect = await stream.request('inspect')
  assert.deepEqual(inspect.rate, { fps: 15, bitrate: 1_000_000 })
  const stopped = await stream.request('stop', { restore: true })
  assert.equal(stopped.restored, true)
  await stream.exited
  assert.deepEqual(r.exits, [true])
  assert.equal((await r.lines('restores.ndjson')).length, 1)
})

test('a fit the host does not save, or does not answer before the stream stops, moves nothing', async t => {
  const r = await rig(t, { receiptMs: 200 })
  const unanswered: ScreenStreamHandlers = { ...r.handlers, onEvent: e => { r.events.push(e) } }
  const stream = r.streams.open(unanswered)
  t.after(() => stream.kill())
  const waited = await stream.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  assert.deepEqual([waited.fitted, waited.size], [false, { width: 900, height: 700 }], 'no answer in time: the window stays')
  const refused: ScreenStreamHandlers = { ...r.handlers, onEvent: e => { r.events.push(e); if (e.event === 'fit') second.send('recorded', { seq: e.seq, saved: false }) } }
  const second = r.streams.open(refused)
  t.after(() => second.kill())
  const declined = await second.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  assert.deepEqual([declined.fitted, declined.size], [false, { width: 900, height: 700 }], 'not saved: the window stays')
  assert.deepEqual(await second.request('stop', { restore: true }), { restored: false })
})

test('a refusal carries its code; a command after the stream ends is refused without writing', async t => {
  const r = await rig(t)
  const stream = r.streams.open(r.handlers)
  await assert.rejects(stream.request('start', { open: { bundleId: 'com.example.Missing' }, viewport, fps: 30, bitrate: 2_000_000 }), (error: unknown) => error instanceof ScreenHelperError && error.code === 'appNotFound')
  await assert.rejects(stream.request('start', { open: { bundleId: 'com.example.NoWindow' }, viewport, fps: 30, bitrate: 2_000_000 }), { code: 'noWindow' })
  stream.end()
  await stream.exited
  assert.deepEqual(r.exits, [true])
  await assert.rejects(stream.request('windows'), { code: 'failed' })
  assert.equal(stream.send('credit', { n: 1 }), false)
})

test('a refused command with no reply is reported and the stream goes on; a refusal of an id never sent breaks it', async t => {
  const r = await rig(t)
  const refused: string[] = []
  const stream = r.streams.open({ ...r.handlers, onRefused: code => { refused.push(code) } })
  await stream.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  assert.equal(stream.send('credit', { n: 0 }), true)
  assert.equal(stream.send('rate', { fps: 0, bitrate: 0 }), true)
  await stream.request('simulate', { idless: true })
  await until(() => refused.length === 3)
  assert.deepEqual(refused, ['badInput', 'badInput', 'badInput'])
  assert.equal(stream.running, true)
  assert.deepEqual(await stream.request('windows').then(reply => Array.isArray(reply.windows)), true)
  void stream.request('simulate', { unsent: true }).catch(() => {})
  await stream.exited
  assert.deepEqual(r.exits, [false])
})

test('a helper that crashes is reported as gone by itself, and what it was asked is refused', async t => {
  const r = await rig(t)
  const stream = r.streams.open(r.handlers)
  await stream.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  const pending = stream.request('simulate', { crash: true })
  await assert.rejects(pending, { code: 'failed' })
  await stream.exited
  assert.deepEqual(r.exits, [false])
  // It restored nothing: the fit it made is the host's to put back.
  assert.deepEqual(await r.lines('restores.ndjson'), [])
})

test('a helper that breaks the framing is stopped and reported as gone by itself', async t => {
  const r = await rig(t)
  const stream = r.streams.open(r.handlers)
  void stream.request('simulate', { garbage: true }).catch(() => {})
  await stream.exited
  assert.deepEqual(r.exits, [false])
})

test('end of input restores every fitted window, most recent first, and exits as expected', async t => {
  const r = await rig(t)
  const stream = r.streams.open(r.handlers)
  await stream.request('start', { window: 11, viewport, fps: 30, bitrate: 2_000_000 })
  await stream.request('simulate', { follow: 12 })
  await until(() => r.events.some(e => e.event === 'resized'))
  stream.end()
  await stream.exited
  assert.deepEqual(r.exits, [true])
  const [restore] = await r.lines('restores.ndjson')
  assert.deepEqual(restore.fits.map((f: { window: number }) => f.window), [12, 11])
  const resized = r.events.find(e => e.event === 'resized') as { window: { id: number } }
  assert.equal(resized.window.id, 12)
})

test('a one-shot command runs on a helper of its own that then exits', async t => {
  const r = await rig(t)
  const fits = [{ pid: 501, window: 11, before: { x: 0, y: 0, width: 800, height: 600 }, afters: [{ x: 40, y: 60, width: 390, height: 700 }] }]
  assert.deepEqual(await r.streams.once('restore', { fits }), { restored: 1 })
  assert.deepEqual((await r.lines('restores.ndjson'))[0], { from: 'restore', fits })
})

test('the stream helper keeps the floor computer use has', () => {
  assert.equal(new ScreenStreams({ platform: 'linux' }).supported(), false)
  assert.equal(new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '22.6.0' }).supported(), false)
  assert.equal(new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '23.0.0' }).supported(), true)
  assert.equal(new ScreenStreams({ executable: join(tmpdir(), 'no-such-helper'), platform: 'darwin', release: '24.0.0' }).supported(), false)
  assert.throws(() => new ScreenStreams({ platform: 'linux' }).open({ onEvent() {}, onFrame() {}, onExit() {} }), ScreenHelperError)
})

test('the synthetic desk reaches the helper only through the option, never through an inherited variable', () => {
  const started = (options: { env?: NodeJS.ProcessEnv; synthetic?: boolean }) => {
    let env: NodeJS.ProcessEnv | undefined
    const spawn = ((_command: string, _args: readonly string[], spawnOptions: { env?: NodeJS.ProcessEnv }) => {
      env = spawnOptions.env
      throw new Error('not started')
    }) as unknown as NonNullable<ConstructorParameters<typeof ScreenStreams>[0]>['spawn']
    assert.throws(() => new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '24.0.0', spawn, ...options })
      .open({ onEvent() {}, onFrame() {}, onExit() {} }), /not started/)
    return env
  }
  const inherited = { PATH: '/usr/bin', HD_SCREEN_SYNTHETIC: '1' }
  assert.deepEqual(started({ env: inherited }), { PATH: '/usr/bin' })
  assert.deepEqual(started({ env: inherited, synthetic: false }), { PATH: '/usr/bin' })
  assert.deepEqual(started({ env: { PATH: '/usr/bin' }, synthetic: true }), { PATH: '/usr/bin', HD_SCREEN_SYNTHETIC: '1' })
  const previous = process.env['HD_SCREEN_SYNTHETIC']
  process.env['HD_SCREEN_SYNTHETIC'] = '1'
  try { assert.equal(started({})?.['HD_SCREEN_SYNTHETIC'], undefined, 'this process\'s own variable is not passed on') }
  finally { if (previous === undefined) delete process.env['HD_SCREEN_SYNTHETIC']; else process.env['HD_SCREEN_SYNTHETIC'] = previous }
})

test('never-allowed apps are the policy table\'s blocked entries, HarnessDesk itself included', () => {
  assert.ok(computerNeverAllowed('app.harnessdesk.desktop'))
  assert.ok(computerNeverAllowed('com.apple.keychainaccess'))
  assert.ok(computerNeverAllowed('COM.1PASSWORD.mac'))
  assert.equal(computerNeverAllowed('com.apple.Safari'), null)
  // Agents' view-only and click-only tiers fence agents, not the person.
  assert.equal(computerNeverAllowed('com.apple.Terminal'), null)
})

function engine() {
  const controls: unknown[] = []
  const helper = { request: async (request: Record<string, unknown>) => {
    if (request.operation === 'resolve') return { app: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 42, frontmost: true } }
    if (request.operation === 'permissions') return { accessibility: true, screenRecording: true }
    if (request.operation === 'preflight') return { roles: ['AXWindow'] }
    return { outline: 'window' }
  } }
  const e = new ComputerEngine({ helper, getSettings: () => ({ enabled: true, alwaysAllow: ['com.apple.TextEdit'], alwaysDeny: [] }), approve: async () => true, onControl: control => { controls.push(control) } })
  const run = <T>(fn: () => T, conversationId = 'conversation-a') => withComputerInvocation({ conversationId, agentName: 'Assistant' }, fn)
  return { engine: e, controls, run }
}

test('a phone holds the lease with the indicator; agents are busy; Esc takes it back and tells the phone', async () => {
  const f = engine()
  const lost: string[] = []
  await f.engine.claimExternal({ conversationId: 'phone:abc', agentName: 'Jane\'s iPhone' }, () => lost.push('abc'))
  assert.deepEqual(f.controls, [{ conversationId: 'phone:abc', agentName: 'Jane\'s iPhone' }])
  assert.deepEqual(f.engine.holder(), { conversationId: 'phone:abc', agentName: 'Jane\'s iPhone' })
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /busy/)
  await assert.rejects(f.engine.claimExternal({ conversationId: 'phone:other', agentName: 'Phone' }, () => {}), ComputerBusyError)
  // Changing computer-use settings stops agents only; the phone answers to its own switch.
  f.engine.stopAgents()
  assert.equal(lost.length, 0)
  // Esc at the desk.
  assert.equal(f.engine.stopOwner('phone:abc'), true)
  assert.deepEqual(lost, ['abc'])
  assert.equal(f.engine.holder(), null)
  assert.equal(f.controls.at(-1), null)
  // An agent can use the computer again, and the phone id is not left refused.
  await f.run(() => f.engine.read('TextEdit'))
  f.engine.release('conversation-a')
  await f.engine.claimExternal({ conversationId: 'phone:abc', agentName: 'Jane\'s iPhone' }, () => lost.push('again'))
  f.engine.releaseExternal('phone:abc')
  assert.deepEqual(lost, ['abc'])
  assert.equal(f.engine.holder(), null)
})

test('an agent holding the lease makes a phone busy until it is stopped', async () => {
  const f = engine()
  await f.run(() => f.engine.read('TextEdit'))
  assert.equal(f.engine.holder()?.conversationId, 'conversation-a')
  await assert.rejects(f.engine.claimExternal({ conversationId: 'phone:abc', agentName: 'Phone' }, () => {}), { message: 'The computer is busy.' })
  // Take over: the agent's control stops as Esc would.
  assert.equal(f.engine.stopOwner('conversation-a'), true)
  await f.engine.claimExternal({ conversationId: 'phone:abc', agentName: 'Phone' }, () => {})
  assert.equal(f.engine.holder()?.conversationId, 'phone:abc')
  await assert.rejects(f.run(() => f.engine.read('TextEdit')), /Stopped by the person|busy/)
})

test('an indicator that cannot go up refuses the phone without telling it control was lost', async () => {
  const lost: string[] = []
  const e = new ComputerEngine({ helper: { request: async () => ({}) }, onControl: control => { if (control) throw new Error('No indicator.') } })
  await assert.rejects(e.claimExternal({ conversationId: 'phone:abc', agentName: 'Phone' }, () => lost.push('x')), /No indicator/)
  assert.equal(e.holder(), null)
  assert.equal(lost.length, 0)
})
