import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync } from 'node:fs'
import { readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ComputerEngine, ScreenStreams, type ComputerControl as ComputerLease, type ComputerHelperTransport, type ScreenStream } from '@harnessdesk/cordis-host'
import type { LeadDeviceRef, PhoneTier, ScreenEvent, ScreenViewport } from '@harnessdesk/protocol'
import { Logger } from '../src/log.js'
import { PhoneScreen, PhoneScreenFits, SCREEN_FLOW, type PhoneScreenLink } from '../src/phone-screen.js'
import { tempDir } from './scratch.js'

/*
 * The phone screen end to end on the host's side, against the scripted stream-mode helper: a real ComputerEngine
 * for the lease, a fake phone link for the phone, an injected clock, and no timers (each test ticks by itself).
 */

const fake = fileURLToPath(new URL('../../../cordis-host/dist/test/fixtures/fake-screen-helper.mjs', import.meta.url))
const PHONE = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB'
const ref = (id = PHONE): LeadDeviceRef => ({ id: `phone:${id}`, label: 'Jane’s iPhone' })
const viewport: ScreenViewport = { width: 390, height: 700, pixelScale: 3, textScale: 1 }

class FakeLink implements PhoneScreenLink {
  readonly phones = new Map<string, { id: string; name: string; tiers: PhoneTier[] }>()
  readonly connections = new Map<string, { route: 'nearby' | 'account'; pressure: number }>()
  readonly media: Uint8Array[] = []
  readonly events: ScreenEvent[] = []
  readonly listeners = new Set<() => void>()
  /** A phone that acknowledges every frame as it arrives. */
  ack: ((stream: number, seq: number) => void) | null = null
  device(id: string) { return this.phones.get(id) ?? null }
  sendMedia(device: string, body: Uint8Array): boolean {
    if (!this.connections.has(device)) return false
    this.media.push(body)
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    const ack = this.ack
    // A session that has just ended answers noStream; a phone would drop that answer too.
    if (ack) queueMicrotask(() => { try { ack(view.getUint32(0), view.getUint32(8)) } catch { /* ended */ } })
    return true
  }
  connection(device: string) { return this.connections.get(device) ?? null }
  publish(event: ScreenEvent): void { this.events.push(event) }
  onDevicesChanged(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  paired(): number { return this.phones.size }
  changed(): void { for (const listener of this.listeners) listener() }
  ended() { return this.events.filter((event): event is Extract<ScreenEvent, { kind: 'ended' }> => event.kind === 'ended') }
}

interface RigOptions {
  readonly config?: Record<string, unknown>
  readonly enabled?: boolean
  readonly permissions?: { accessibility: boolean; screenRecording: boolean }
  readonly streams?: ScreenStreams
  readonly dir?: string
  readonly indicatorWindows?: () => readonly number[]
  /** False: the phone has no connection when the rig is built. */
  readonly connected?: boolean
}

async function rig(t: TestContext, options: RigOptions = {}) {
  const dir = options.dir ?? tempDir('hd-phone-screen-')
  const helperDir = join(dir, 'helper')
  mkdirSync(helperDir, { recursive: true })
  const real = options.streams ?? new ScreenStreams({ executable: process.execPath, args: [fake], env: {
    ...process.env, FAKE_SCREEN: JSON.stringify(options.config ?? {}), FAKE_SCREEN_DIR: helperDir, FAKE_SCREEN_FITS: join(dir, 'phone-screen', 'fits.json'),
  } })
  const opened: ScreenStream[] = []
  const streams = { supported: () => real.supported(), once: real.once.bind(real), open: (handlers: Parameters<ScreenStreams['open']>[0]) => { const s = real.open(handlers); opened.push(s); return s } }
  const permissions = { accessibility: true, screenRecording: true, ...options.permissions }
  const asked: string[] = []
  const transport: ComputerHelperTransport = { async request(request) { asked.push(String(request['operation'])); return request['operation'] === 'permissions' ? permissions : {} } }
  const controls: (ComputerLease | null)[] = []
  const engine = new ComputerEngine({ helper: transport, getSettings: () => ({ enabled: true, alwaysAllow: [], alwaysDeny: [] }), onControl: control => { controls.push(control) } })
  const clock = { now: 1_000_000 }
  const logFile = join(dir, 'host.log')
  const logger = new Logger('test', { level: 'debug', console: false, file: logFile })
  const takeOvers: string[] = []
  const screen = new PhoneScreen({
    stateDir: dir, streams, logger, now: () => clock.now, timers: false,
    lease: { holder: () => engine.holder(), claimExternal: (control, lost) => engine.claimExternal(control, lost), releaseExternal: id => engine.releaseExternal(id), permissions: () => engine.permissions() },
    takeOver: async id => { takeOvers.push(id); engine.stopOwner(id) },
    ...(options.indicatorWindows ? { indicatorWindows: options.indicatorWindows } : {}),
  })
  const link = new FakeLink()
  link.phones.set(PHONE, { id: PHONE, name: 'Jane’s iPhone', tiers: ['read', 'screen'] })
  if (options.connected !== false) link.connections.set(PHONE, { route: 'nearby', pressure: 0 })
  const detach = screen.attach(link)
  if (options.enabled !== false) await screen.setEnabled(true)
  t.after(async () => { await screen.dispose(); engine.dispose() })
  const lines = async (file: string): Promise<any[]> => {
    try { return (await readFile(join(helperDir, file), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { return [] }
  }
  const helper = () => opened.at(-1)!
  const start = (extra: Record<string, unknown> = { window: 11 }, device = ref()) => screen.start({ device, viewport, ...extra } as never)
  return { dir, screen, link, engine, controls, clock, logFile, takeOvers, opened, helper, lines, start, detach, permissions, asked }
}

const until = async (check: () => boolean | Promise<boolean>, ms = 5000, what = 'a condition') => {
  const end = Date.now() + ms
  while (!await check()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(resolve => setTimeout(resolve, 5)) }
}
const code = (expected: string) => (error: unknown) => (error as { wireCode?: string }).wireCode === expected
const flagsOf = (body: Uint8Array) => body[6]!

test('the switch is off by default, persisted, and a damaged file reads as off', async t => {
  const r = await rig(t, { enabled: false })
  const off = await r.screen.state()
  assert.deepEqual({ enabled: off.enabled, available: off.available, reason: off.reason, session: off.session }, { enabled: false, available: false, reason: 'off', session: null })
  for (const call of [
    () => r.screen.windows({ device: ref() }), () => r.screen.apps({ device: ref() }), () => r.start(),
    () => r.screen.viewport({ device: ref(), stream: 1, viewport }), () => r.screen.input({ device: ref(), stream: 1, events: [{ k: 'text', text: 'x' }] }),
    async () => r.screen.keyframe({ device: ref(), stream: 1 }), async () => r.screen.stats({ device: ref(), stream: 1, seq: 0 }), () => r.screen.stop({ device: ref(), stream: 1 }),
  ]) await assert.rejects(call, code('screenOff'))
  assert.equal((await r.screen.setEnabled(true)).enabled, true)
  assert.deepEqual(JSON.parse(await readFile(join(r.dir, 'phone-screen.json'), 'utf8')), { enabled: true })
  const again = await rig(t, { dir: r.dir, enabled: false })
  assert.equal((await again.screen.state()).enabled, true)
  await writeFile(join(r.dir, 'phone-screen.json'), '{ not json')
  const damaged = await rig(t, { dir: r.dir, enabled: false })
  assert.equal((await damaged.screen.state()).reason, 'off')
})

test('off, the state answers without asking macOS: the grants wait for the switch', async t => {
  const r = await rig(t, { enabled: false })
  assert.deepEqual((await r.screen.state()).permissions, { screenRecording: false, accessibility: false })
  assert.equal(r.asked.length, 0, 'the helper was not asked')
  await r.screen.setEnabled(true)
  assert.deepEqual((await r.screen.state()).permissions, { screenRecording: true, accessibility: true })
  assert.ok(r.asked.includes('permissions'))
})

test('reads of the grants at the same moment ask macOS once, and a later read asks again', async t => {
  let calls = 0
  let gate: Promise<void> = Promise.resolve()
  const screen = new PhoneScreen({
    stateDir: tempDir('hd-phone-screen-'), logger: new Logger('test', { console: false }), now: () => 0, timers: false,
    streams: { supported: () => true, once: async () => ({}), open: () => { throw new Error('not in this test') } } as never,
    lease: { holder: () => null, claimExternal: () => { throw new Error('not in this test') }, releaseExternal: () => {},
      permissions: async () => { calls++; await gate; return { accessibility: true, screenRecording: false } } } as never,
    takeOver: async () => {},
  })
  t.after(() => screen.dispose())
  await screen.setEnabled(true)
  let release!: () => void
  gate = new Promise(resolve => { release = resolve })
  const before = calls
  const reads = [screen.state(), screen.state(), screen.state()]
  await new Promise(resolve => setTimeout(resolve, 10))
  release()
  for (const state of await Promise.all(reads)) assert.equal(state.reason, 'permissions')
  assert.equal(calls, before + 1)
  await screen.state()
  assert.equal(calls, before + 2)
})

test('a computer that cannot share its apps says so with the switch off, and turning it on changes nothing it can do', async t => {
  for (const streams of [new ScreenStreams({ platform: 'win32' }), new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '22.6.0' })]) {
    const r = await rig(t, { enabled: false, streams })
    const off = await r.screen.state()
    assert.deepEqual({ enabled: off.enabled, available: off.available, reason: off.reason }, { enabled: false, available: false, reason: 'macos' })
    const on = await r.screen.setEnabled(true)
    assert.deepEqual({ enabled: on.enabled, available: on.available, reason: on.reason }, { enabled: true, available: false, reason: 'macos' })
    await assert.rejects(r.screen.windows({ device: ref() }), code('screenOff'))
  }
})

test('below macOS 14 and without both grants, the state says why and every call is refused', async t => {
  const old = await rig(t, { streams: new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '22.6.0' }) })
  const state = await old.screen.state()
  assert.equal(state.reason, 'macos')
  assert.deepEqual(state.permissions, { screenRecording: false, accessibility: false })
  await assert.rejects(old.screen.windows({ device: ref() }), (error: Error & { wireCode?: string }) => error.wireCode === 'screenOff' && /macOS 14/.test(error.message))
  const missing = await rig(t, { permissions: { accessibility: true, screenRecording: false } })
  assert.equal((await missing.screen.state()).reason, 'permissions')
  await assert.rejects(missing.screen.apps({ device: ref() }), code('permissions'))
  await assert.rejects(missing.start(), code('permissions'))
  missing.permissions.screenRecording = true
  const ready = await missing.screen.state({ device: ref() })
  assert.deepEqual({ available: ready.available, reason: ready.reason, allowed: ready.allowed }, { available: true, reason: undefined, allowed: true })
})

test('the window and a phone are told apart: a call without a device is refused, and an unknown phone is off', async t => {
  const r = await rig(t)
  await assert.rejects(r.screen.windows({}), code('badInput'))
  await assert.rejects(r.screen.start({ viewport, window: 11 }), code('badInput'))
  await assert.rejects(r.screen.windows({ device: ref(OTHER) }), code('screenOff'))
  assert.equal((await r.screen.state({ device: ref(OTHER) })).allowed, false)
  assert.equal((await r.screen.state()).allowed, undefined)
})

test('windows and apps leave never-allowed apps out, HarnessDesk included, and list running apps first', async t => {
  const apps = [
    { bundleId: 'com.example.Idle', name: 'Idle', running: false },
    { bundleId: 'com.apple.Safari', name: 'Safari', running: true },
    { bundleId: 'com.1password.1password', name: 'Vault', running: true },
    { bundleId: 'app.harnessdesk.desktop', name: 'HarnessDesk', running: true },
    { bundleId: 'com.apple.TextEdit', name: 'TextEdit', running: true },
    { bundleId: 'not a bundle id', name: 'Broken', running: true },
  ]
  const r = await rig(t, { config: { apps } })
  const listed = await r.screen.windows({ device: ref(), icons: true })
  assert.deepEqual(listed.windows.map(w => w.id), [11, 12])
  assert.deepEqual(Object.keys(listed.icons ?? {}).sort(), ['com.apple.Safari', 'com.apple.TextEdit'])
  assert.deepEqual((await r.screen.apps({ device: ref() })).apps.map(a => a.bundleId), ['com.apple.Safari', 'com.apple.TextEdit', 'com.example.Idle'])
  // The Dock place and the last use pass through when the helper gives them, and only when they are sound.
  const placed = await rig(t, { config: { apps: [
    { bundleId: 'com.apple.Safari', name: 'Safari', running: true, dock: 1, lastUsed: 1_765_000_000_000.6 },
    { bundleId: 'com.apple.TextEdit', name: 'TextEdit', running: false, dock: 0 },
    { bundleId: 'com.example.Odd', name: 'Odd', running: false, dock: -1, lastUsed: 'yesterday' },
    { bundleId: 'com.example.Later', name: 'Later', running: false, dock: 1.5, lastUsed: 9e15 },
  ] } })
  assert.deepEqual((await placed.screen.apps({ device: ref() })).apps, [
    { bundleId: 'com.apple.Safari', name: 'Safari', running: true, dock: 1, lastUsed: 1_765_000_000_001 },
    { bundleId: 'com.apple.TextEdit', name: 'TextEdit', running: false, dock: 0 },
    { bundleId: 'com.example.Odd', name: 'Odd', running: false },
    { bundleId: 'com.example.Later', name: 'Later', running: false },
  ])
  const many = await rig(t, { config: { apps: Array.from({ length: 600 }, (_, i) => ({ bundleId: `com.example.App${i}`, name: `App ${i}`, running: i >= 550 })) } })
  const capped = (await many.screen.apps({ device: ref() })).apps
  assert.equal(capped.length, 500)
  assert.equal(capped[0]!.bundleId, 'com.example.App550')
})

test('a start fits the window, keeps the fit on disk before it answers, and holds the lease in the phone’s name', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  assert.equal(started.window.id, 11)
  assert.deepEqual(started.size, { width: 390, height: 700 })
  assert.deepEqual(started.pixels, { width: 780, height: 1400 })
  assert.equal(started.fitted, true)
  const fits = JSON.parse(await readFile(join(r.dir, 'phone-screen', 'fits.json'), 'utf8')).fits
  assert.deepEqual(fits.map((fit: { pid: number; window: number }) => [fit.pid, fit.window]), [[501, 11]])
  assert.deepEqual(r.engine.holder(), { conversationId: `phone:${PHONE}`, agentName: 'Jane’s iPhone' })
  assert.deepEqual(r.controls.at(-1), { conversationId: `phone:${PHONE}`, agentName: 'Jane’s iPhone' })
  const state = await r.screen.state()
  assert.deepEqual(state.session, { device: PHONE, deviceName: 'Jane’s iPhone', app: 'TextEdit', title: 'Notes.txt' })
  await until(async () => (await r.lines('ops.ndjson')).some(o => o.op === 'credit'), 5000, 'the first credit')
  const ops = (await r.lines('ops.ndjson')).map(o => o.op)
  assert.deepEqual(ops.slice(0, 2), ['start', 'credit'], 'credit only once the start has answered')
})

test('credit returns only while the phone keeps up: eight unacknowledged frames hold it, a stat releases it', async t => {
  const r = await rig(t)
  const started = await r.start()
  await until(() => r.screen.flow()?.stalled === true, 5000, 'a stall')
  await new Promise(resolve => setTimeout(resolve, 60))
  // Two credits in flight: the eighth unacknowledged frame holds one back, the frame already paid for is the ninth.
  assert.equal(r.link.media.length, 9)
  assert.deepEqual(r.screen.flow(), { bitrate: SCREEN_FLOW.startBitrate, owed: 2, unacknowledged: 9, stalled: true })
  const first = r.link.media[0]!
  const view = new DataView(first.buffer, first.byteOffset, first.byteLength)
  assert.equal(view.getUint32(0), started.stream)
  assert.equal(first[4], 1)
  assert.equal(flagsOf(first), 1, 'the first frame is a keyframe')
  assert.equal(first.length, 4 + 20 + 512)
  r.screen.stats({ device: ref(), stream: started.stream, seq: 9 })
  await until(() => r.link.media.length > 9, 5000, 'more frames')
})

test('acknowledgements count across the wrap of the frame number: after 4294967295 comes 1', async t => {
  const r = await rig(t, { config: { seqBefore: 0xffff_fffd } })
  const started = await r.start()
  await until(() => r.screen.flow()?.stalled === true, 5000, 'a stall')
  await new Promise(resolve => setTimeout(resolve, 60))
  const seqs = r.link.media.map(body => new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(8))
  assert.deepEqual(seqs.slice(0, 4), [0xffff_fffe, 0xffff_ffff, 1, 2], 'the helper skips 0')
  assert.equal(r.screen.flow()!.unacknowledged, seqs.length)
  r.screen.stats({ device: ref(), stream: started.stream, seq: 0 })
  assert.equal(r.screen.flow()!.unacknowledged, seqs.length, '0 acknowledges no frame')
  r.screen.stats({ device: ref(), stream: started.stream, seq: 0xffff_ffff })
  assert.equal(r.screen.flow()!.unacknowledged, seqs.length - 2, 'the frames numbered after the wrap still wait')
  r.screen.stats({ device: ref(), stream: started.stream, seq: 2 })
  assert.equal(r.screen.flow()!.unacknowledged, seqs.length - 4)
  r.screen.stats({ device: ref(), stream: started.stream, seq: 0xffff_fffe })
  assert.equal(r.screen.flow()!.unacknowledged, seqs.length - 4, 'an older acknowledgement takes nothing back')
})

test('transport pressure and a missing connection hold credit; the session waits for the phone to come back', async t => {
  const r = await rig(t)
  r.link.connections.set(PHONE, { route: 'nearby', pressure: SCREEN_FLOW.pressureBytes })
  const started = await r.start()
  await until(() => r.screen.flow()?.owed === 2, 5000, 'both credits owed')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(r.link.media.length, 2)
  r.link.connections.set(PHONE, { route: 'nearby', pressure: SCREEN_FLOW.pressureBytes - 1 })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  r.screen.tick()
  await until(() => r.link.media.length > 6, 5000, 'frames after the pressure drops')

  // The phone goes to the background: no connection, no credit, the session stays.
  r.link.ack = null
  r.link.connections.delete(PHONE)
  await until(() => r.screen.flow()?.owed === 2, 5000, 'credit held while away')
  const before = r.link.media.length
  r.clock.now += SCREEN_FLOW.awayMs - 1000
  r.screen.tick()
  assert.equal(r.link.ended().length, 0)
  assert.ok((await r.screen.state()).session)

  // Back within the five minutes: it asks for a keyframe and its viewport, and the picture resumes from a keyframe.
  r.link.connections.set(PHONE, { route: 'account', pressure: 0 })
  await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...viewport, width: 400 } })
  r.screen.keyframe({ device: ref(), stream: started.stream })
  r.screen.stats({ device: ref(), stream: started.stream, seq: 0 })
  await until(() => r.link.media.length > before, 5000, 'frames after the return')
  assert.equal(flagsOf(r.link.media[before]!), 1)
  assert.equal(r.screen.flow()!.bitrate <= SCREEN_FLOW.relayCeiling, true)

  // Five minutes with no stats ends it as phoneAway.
  r.clock.now += SCREEN_FLOW.awayMs
  r.screen.tick()
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.deepEqual(r.link.ended()[0], { kind: 'ended', device: PHONE, stream: started.stream, reason: 'phoneAway' })
  assert.equal(r.engine.holder(), null)
})

test('a phone in the background keeps its session and the computer for five minutes: agents are busy, the desk still shows it, and Esc ends it at once', async t => {
  assert.equal(SCREEN_FLOW.awayMs, 5 * 60_000)
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  // The start says how long, so the phone can word the end from the desk it is on rather than from its own guess.
  assert.equal(started.awayMs, SCREEN_FLOW.awayMs)
  // The phone goes to the background: no connection and no stats, well past the minute that used to end it.
  r.link.connections.delete(PHONE)
  r.clock.now += SCREEN_FLOW.awayMs - 1000
  r.screen.tick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(r.link.ended().length, 0)
  // It still holds the lease: an agent that wants the computer is busy, the indicator stays up, and the desk's
  // Settings › Mobile names the phone holding it.
  assert.equal(r.engine.holder()?.conversationId, `phone:${PHONE}`)
  await assert.rejects(r.engine.claimExternal({ conversationId: JSON.stringify(['fixture', 'session-1']), agentName: 'An agent' }, () => {}), (error: unknown) => (error as { wireCode?: string }).wireCode === 'busy')
  assert.deepEqual(r.controls.at(-1), { conversationId: `phone:${PHONE}`, agentName: 'Jane’s iPhone' })
  assert.equal((await r.screen.state()).session?.deviceName, 'Jane’s iPhone')
  // Esc at the desk ends it at once, away or not, and takes the indicator down.
  assert.equal(r.engine.stopOwner(`phone:${PHONE}`), true)
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.deepEqual(r.link.ended()[0], { kind: 'ended', device: PHONE, stream: started.stream, reason: 'stoppedAtDesk' })
  assert.equal(r.engine.holder(), null)
  assert.equal(r.controls.at(-1), null)
})

test('the bitrate halves after a two-second stall down to the floor, and rises by a quarter after two calm seconds up to the route’s ceiling', async t => {
  const r = await rig(t)
  const started = await r.start()
  await until(() => r.screen.flow()?.stalled === true, 5000, 'a stall')
  const seen: number[] = []
  for (let i = 0; i < 4; i++) {
    r.clock.now += SCREEN_FLOW.stallMs
    r.screen.tick()
    seen.push(r.screen.flow()!.bitrate)
  }
  assert.deepEqual(seen, [1_000_000, 500_000, SCREEN_FLOW.floorBitrate, SCREEN_FLOW.floorBitrate])
  await until(async () => (await r.lines('ops.ndjson')).filter(o => o.op === 'rate').length === 3, 5000, 'three rate commands')

  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  r.screen.stats({ device: ref(), stream: started.stream, seq: 1_000 })
  const rising: number[] = []
  for (let i = 0; i < 18; i++) {
    r.clock.now += SCREEN_FLOW.calmMs
    const count = r.link.media.length
    await until(() => r.link.media.length > count, 5000, 'a frame in the calm')
    r.screen.tick()
    rising.push(r.screen.flow()!.bitrate)
  }
  assert.equal(rising[0], Math.round(SCREEN_FLOW.floorBitrate * 1.25))
  assert.equal(rising.at(-1), SCREEN_FLOW.nearbyCeiling)
  assert.ok(rising.every((value, i) => i === 0 || value >= rising[i - 1]!))
  r.link.connections.set(PHONE, { route: 'account', pressure: 0 })
  r.screen.tick()
  assert.equal(r.screen.flow()!.bitrate, SCREEN_FLOW.relayCeiling)
  // The frame rate follows the route too: a phone's own pace on the local network, half of it through the relay.
  const rate = async () => (await r.helper().request('inspect')).rate as { fps: number; bitrate: number }
  assert.deepEqual(await rate(), { fps: SCREEN_FLOW.relayFps, bitrate: SCREEN_FLOW.relayCeiling })
  r.link.connections.set(PHONE, { route: 'nearby', pressure: 0 })
  r.screen.tick()
  assert.equal((await rate()).fps, SCREEN_FLOW.nearbyFps)
  // A phone with no connection is not known to be on the local network: the rate does not stay at the local one.
  r.link.connections.delete(PHONE)
  r.screen.tick()
  assert.equal((await rate()).fps, SCREEN_FLOW.relayFps)
  assert.equal(SCREEN_FLOW.nearbyFps, 60)
  assert.equal(SCREEN_FLOW.relayFps, 30)
})

test('a session starts at the local frame rate only when the phone is known to be on the local network', async t => {
  const fps = async (r: Awaited<ReturnType<typeof rig>>) => ((await r.helper().request('inspect')).rate as { fps: number }).fps
  const nearby = await rig(t, { config: { frameMs: 1000 } })
  await nearby.start()
  assert.equal(await fps(nearby), SCREEN_FLOW.nearbyFps)
  const relay = await rig(t, { config: { frameMs: 1000 } })
  relay.link.connections.set(PHONE, { route: 'account', pressure: 0 })
  await relay.start()
  assert.equal(await fps(relay), SCREEN_FLOW.relayFps)
  // The route is not known yet (the phone's connection is between two): the relay's rate, never the local one.
  const unknown = await rig(t, { config: { frameMs: 1000 }, connected: false })
  await unknown.start()
  assert.equal(await fps(unknown), SCREEN_FLOW.relayFps)
})

test('a frame the link cannot send, or one over a megabyte, is dropped for a keyframe and never stops the session', async t => {
  const r = await rig(t, { config: { frameBytes: 1024 * 1024, frameMs: 20 } })
  const started = await r.start()
  await until(async () => (await r.lines('ops.ndjson')).filter(o => o.op === 'keyframe').length >= 3, 5000, 'keyframes for dropped frames')
  assert.equal(r.link.media.length, 0)
  assert.ok((await r.screen.state()).session)
  assert.deepEqual(r.screen.flow(), { ...r.screen.flow()!, unacknowledged: 0, stalled: false })
  await r.screen.stop({ device: ref(), stream: started.stream })
})

test('an agent holding the computer makes a start busy until the phone takes over; a second phone is phoneBusy, take over or not; Esc ends the session', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const agent = JSON.stringify(['fixture', 'session-1'])
  let agentLost = false
  await r.engine.claimExternal({ conversationId: agent, agentName: 'An agent' }, () => { agentLost = true })
  await assert.rejects(r.start(), code('busy'))
  const started = await r.start({ window: 11, takeOver: true })
  assert.deepEqual(r.takeOvers, [agent])
  assert.equal(agentLost, true)
  assert.equal(r.engine.holder()?.conversationId, `phone:${PHONE}`)

  r.link.phones.set(OTHER, { id: OTHER, name: 'Jane’s iPad', tiers: ['read', 'screen'] })
  await assert.rejects(r.start({ window: 12 }, ref(OTHER)), code('phoneBusy'))
  await assert.rejects(r.start({ window: 12, takeOver: true }, ref(OTHER)), code('phoneBusy'))
  assert.equal(r.engine.holder()?.conversationId, `phone:${PHONE}`)

  // Esc at the desk: the engine takes control back, and the phone's session ends with its windows back.
  assert.equal(r.engine.stopOwner(`phone:${PHONE}`), true)
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.deepEqual(r.link.ended()[0], { kind: 'ended', device: PHONE, stream: started.stream, reason: 'stoppedAtDesk' })
  assert.equal((await r.screen.state()).session, null)
  await until(async () => (await r.lines('restores.ndjson')).length === 1, 5000, 'the restore')
  assert.deepEqual((await r.lines('restores.ndjson'))[0].fits.map((fit: { window: number }) => fit.window), [11])
})

test('the same phone starting again replaces its own session', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const first = await r.start()
  const second = await r.start({ window: 12 })
  assert.notEqual(second.stream, first.stream)
  assert.deepEqual(r.link.ended(), [{ kind: 'ended', device: PHONE, stream: first.stream, reason: 'stopped' }])
  await assert.rejects(async () => r.screen.keyframe({ device: ref(), stream: first.stream }), code('noStream'))
  assert.equal((await r.screen.state()).session?.app, 'Safari')
})

test('the running session is told to the desk, to its phone and to a phone that may use apps, never to one that may only read', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  await r.start()
  r.link.phones.set(OTHER, { id: OTHER, name: 'Jane’s iPad', tiers: ['read'] })
  assert.equal((await r.screen.state({ device: ref(OTHER) })).session, null)
  assert.equal((await r.screen.state({ device: ref() })).session?.device, PHONE)
  assert.equal((await r.screen.state()).session?.device, PHONE)
  r.link.phones.set(OTHER, { id: OTHER, name: 'Jane’s iPad', tiers: ['read', 'screen'] })
  assert.equal((await r.screen.state({ device: ref(OTHER) })).session?.device, PHONE)
})

test('a start while the same phone’s last session is still ending waits for it, and keeps its own lease', async t => {
  const r = await rig(t, { config: { frameMs: 1000, stopDelayMs: 300 } })
  await r.start()
  // Five minutes without stats: the end runs in the background while the phone, back in front, opens a window again.
  r.clock.now += SCREEN_FLOW.awayMs
  r.screen.tick()
  const second = await r.start({ window: 12 })
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.equal(r.link.ended()[0]!.reason, 'phoneAway')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(r.link.ended().length, 1)
  assert.equal(r.engine.holder()?.conversationId, `phone:${PHONE}`)
  assert.equal((await r.screen.state()).session?.device, PHONE)
  await r.screen.keyframe({ device: ref(), stream: second.stream })
})

type Live = Awaited<ReturnType<typeof rig>> & { started: { stream: number } }
const endings: [string, string, (r: Live) => Promise<void>][] = [
  ['the phone’s Stop', 'stopped', async r => { assert.deepEqual(await r.screen.stop({ device: ref(), stream: r.started.stream }), { restored: true }) }],
  ['Stop in Settings › Mobile', 'stoppedAtDesk', async r => { assert.deepEqual(await r.screen.stop({}), { restored: true }) }],
  ['the app’s last window closing', 'windowClosed', async r => { await r.helper().request('simulate', { close: 11 }) }],
  ['Use apps taken back', 'revoked', async r => { r.link.phones.set(PHONE, { id: PHONE, name: 'Jane’s iPhone', tiers: ['read'] }); r.link.changed() }],
  ['the phone unpaired', 'revoked', async r => { r.link.phones.delete(PHONE); r.link.changed() }],
  ['the switch turned off', 'turnedOff', async r => { await r.screen.setEnabled(false) }],
  ['five minutes without stats', 'phoneAway', async r => { r.clock.now += SCREEN_FLOW.awayMs; r.screen.tick() }],
  ['the helper reporting an error', 'failed', async r => { await r.helper().request('simulate', { error: 'captureFailed' }) }],
  ['a followed window of a never-allowed app', 'failed', async r => { await r.helper().request('simulate', { follow: 13 }) }],
  ['the screen locking', 'stoppedAtDesk', async r => { await r.helper().request('simulate', { locked: true }) }],
]
for (const [what, reason, end] of endings) {
  test(`${what} ends the session as ${reason}, with the lease back and the windows restored`, async t => {
    const r = await rig(t, { config: { frameMs: 1000 } })
    const started = await r.start()
    await end({ ...r, started })
    await until(() => r.link.ended().length === 1, 5000, 'the end')
    assert.deepEqual(r.link.ended()[0], { kind: 'ended', device: PHONE, stream: started.stream, reason })
    assert.equal((await r.screen.state()).session, null)
    assert.equal(r.engine.holder(), null)
    await until(async () => (await r.lines('restores.ndjson')).length >= 1, 5000, 'the restore')
    await assert.rejects(async () => r.screen.stats({ device: ref(), stream: started.stream, seq: 1 }), (error: { wireCode?: string }) => error.wireCode === (reason === 'turnedOff' || what === 'the phone unpaired' ? 'screenOff' : 'noStream'))
    if (reason === 'stoppedAtDesk' && what.includes('lock')) assert.equal((await r.screen.state()).reason, 'locked')
  })
}

test('removing the last paired phone turns the switch off; removing one of two, or a desk with none, leaves it', async t => {
  const r = await rig(t)
  r.link.phones.set('phone-2', { id: 'phone-2', name: 'Phone B', tiers: ['read'] })
  r.link.changed()
  r.link.phones.delete('phone-2')
  r.link.changed()
  assert.equal((await r.screen.state()).enabled, true, 'one phone is still paired')
  assert.equal((await r.screen.state()).offWithLastPhone, undefined)
  r.link.phones.delete(PHONE)
  r.link.changed()
  const off = await r.screen.state()
  assert.equal(off.enabled, false, 'off at once')
  assert.equal(off.offWithLastPhone, true, 'and the desk can say why')
  await until(async () => JSON.parse(await readFile(join(r.dir, 'phone-screen.json'), 'utf8')).enabled === false, 5000, 'the file off')
  assert.equal((await r.screen.state()).offWithLastPhone, true, 'still why, once written')
  // Turned on again with no phone paired, it stays on until a phone comes and goes.
  await r.screen.setEnabled(true)
  r.link.changed()
  assert.equal((await r.screen.state()).enabled, true)
  assert.equal((await r.screen.state()).offWithLastPhone, undefined, 'the person set it since')
})

test('the reason the switch went off with the last phone is dropped once a phone pairs, or the person turns it off', async t => {
  const r = await rig(t)
  r.link.phones.delete(PHONE)
  r.link.changed()
  assert.equal((await r.screen.state()).offWithLastPhone, true)
  r.link.phones.set('phone-2', { id: 'phone-2', name: 'Phone B', tiers: ['read'] })
  r.link.changed()
  assert.equal((await r.screen.state()).offWithLastPhone, undefined, 'a newly paired phone')
  r.link.phones.delete('phone-2')
  r.link.changed()
  assert.equal((await r.screen.state()).offWithLastPhone, undefined, 'the switch was already off, so this removal turned nothing off')
  await r.screen.setEnabled(false)
  assert.equal((await r.screen.state()).offWithLastPhone, undefined)
})

test('a turn-off for the last phone that cannot be written reads as off at once, and is written once the file can be', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  // The file cannot be replaced while its path is a folder.
  const file = join(r.dir, 'phone-screen.json')
  await rm(file)
  mkdirSync(file)
  r.link.phones.delete(PHONE)
  r.link.changed()
  const off = await r.screen.state()
  assert.equal(off.enabled, false, 'off from the moment the last phone went')
  await assert.rejects(r.start(), code('screenOff'))
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.equal(r.link.ended()[0]!.stream, started.stream)
  await until(async () => (await readFile(r.logFile, 'utf8').catch(() => '')).includes('phone screen switch not yet written off'), 5000, 'the failed write')
  await rmdir(file)
  // The next read tries again.
  assert.equal((await r.screen.state()).enabled, false)
  await until(async () => { try { return JSON.parse(await readFile(file, 'utf8')).enabled === false } catch { return false } }, 5000, 'the file off')
})

test('Mobile turning off ends the session as turnedOff, though no phone can hear it', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  await r.start()
  r.detach()
  await until(async () => /"reason":"turnedOff"/.test(await readFile(r.logFile, 'utf8').catch(() => '')), 5000, 'the log')
  assert.equal((await r.lines('restores.ndjson')).length, 1)
  assert.equal((await r.screen.state()).session, null)
  assert.equal(r.engine.holder(), null)
  assert.deepEqual(r.link.ended(), [])
})

test('a locked screen is refused at start, reported in the state, and cleared by the next answer', async t => {
  const r = await rig(t, { config: { startError: { code: 'locked', message: 'The screen is locked.' } } })
  await assert.rejects(r.start(), code('locked'))
  assert.equal((await r.screen.state()).reason, 'locked')
  assert.equal(r.engine.holder(), null)
  await r.screen.windows({ device: ref() })
  assert.equal((await r.screen.state()).available, true)
})

test('a window moves only once the host has its record on disk: at a start, a refit and a followed window', async t => {
  const windows = [
    { id: 11, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes.txt', size: { width: 900, height: 700 }, frontmost: true, fullScreen: false },
    { id: 21, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Untitled', size: { width: 800, height: 600 }, frontmost: false, fullScreen: false },
  ]
  const r = await rig(t, { config: { windows, frameMs: 1000 } })
  const started = await r.start()
  assert.equal(started.fitted, true)
  await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...viewport, width: 420 } })
  await r.helper().request('simulate', { follow: 21 })
  await until(() => r.link.events.some(e => e.kind === 'resized'), 5000, 'the follow')
  const moves = await r.lines('moves.ndjson')
  assert.deepEqual(moves.map(move => [move.window, move.after.width, move.onDisk]), [[11, 390, true], [11, 420, true], [21, 420, true]],
    'every move found its record already in fits.json')
})

test('a window whose record cannot be saved is not moved: the start answers unfitted and the session goes on', async t => {
  const dir = tempDir('hd-phone-screen-unsaved-')
  // A folder where the record file goes, so every save of fits.json fails.
  mkdirSync(join(dir, 'phone-screen', 'fits.json'), { recursive: true })
  const r = await rig(t, { dir, config: { frameMs: 1000 } })
  const started = await r.start()
  assert.equal(started.fitted, false)
  assert.deepEqual(started.size, { width: 900, height: 700 }, 'the window kept its size')
  assert.deepEqual(await r.lines('moves.ndjson'), [])
  assert.equal((await r.screen.state()).session?.device, PHONE, 'the phone uses the window as it is')
  assert.deepEqual(await r.screen.stop({ device: ref(), stream: started.stream }), { restored: false })
  assert.deepEqual(await r.lines('restores.ndjson'), [], 'nothing was moved, so nothing goes back')
})

test('a refit whose helper stops before the window moves still puts the window back: the record holds every frame it was fitted to', async t => {
  const r = await rig(t, { config: { frameMs: 1000, crashBeforeMove: 2 } })
  const started = await r.start()
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...viewport, width: 420 } }), code('failed'))
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.equal(r.link.ended()[0]!.reason, 'failed')
  assert.deepEqual((await r.lines('moves.ndjson')).map(move => move.after.width), [390], 'the window never took the refit')
  await until(async () => (await r.lines('restores.ndjson')).length === 1, 5000, 'the restore')
  const frame = (width: number) => ({ x: 40, y: 60, width, height: 700 })
  assert.deepEqual((await r.lines('restores.ndjson'))[0], { from: 'restore', fits: [{ pid: 501, window: 11, before: frame(900), afters: [frame(390), frame(420)] }] },
    'the first frame, and the frame the window still sits at beside the one it never took')
  assert.deepEqual(JSON.parse(await readFile(join(r.dir, 'phone-screen', 'fits.json'), 'utf8')), { fits: [] })
})

test('fits.json: a window fitted again keeps its first frame and its latest four, and a save that fails changes neither memory nor disk', async () => {
  const path = join(tempDir('hd-phone-screen-fits-'), 'phone-screen', 'fits.json')
  const at = (width: number) => ({ x: 40, y: 60, width, height: 700 })
  const fits = new PhoneScreenFits(path)
  await fits.record({ pid: 501, window: 11, before: at(900), afters: [at(390)] })
  // A helper that reports the phone-sized frame as `before` does not replace the first one.
  await fits.record({ pid: 501, window: 11, before: at(390), afters: [at(420)] })
  await fits.record({ pid: 501, window: 11, before: at(900), afters: [at(390)] })
  assert.deepEqual(fits.list(), [{ pid: 501, window: 11, before: at(900), afters: [at(420), at(390)] }])
  for (const width of [440, 460, 480]) await fits.record({ pid: 501, window: 11, before: at(900), afters: [at(width)] })
  const kept = [{ pid: 501, window: 11, before: at(900), afters: [at(390), at(440), at(460), at(480)] }]
  assert.deepEqual(fits.list(), kept)
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { fits: kept })
  const saved = await readFile(path, 'utf8')

  // A folder where the file goes: the next save cannot replace it.
  await rename(path, `${path}.kept`)
  mkdirSync(path)
  await assert.rejects(fits.record({ pid: 501, window: 11, before: at(900), afters: [at(500)] }))
  await assert.rejects(fits.forget(new Set(['501:11'])))
  assert.deepEqual(fits.list(), kept, 'memory as it was')
  assert.deepEqual(readdirSync(dirname(path)).sort(), ['fits.json', 'fits.json.kept'], 'nothing written beside it')
  await rmdir(path)
  await rename(`${path}.kept`, path)
  assert.equal(await readFile(path, 'utf8'), saved)
  // The next save that works writes what memory holds, without the change that failed.
  await fits.record({ pid: 502, window: 12, before: at(800), afters: [at(390)] })
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { fits: [...kept, { pid: 502, window: 12, before: at(800), afters: [at(390)] }] })
  assert.deepEqual(new PhoneScreenFits(path).list(), fits.list(), 'read back as written')
})

test('a helper crash ends the session as failed and the host puts every fitted window back from fits.json', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.helper().request('simulate', { crash: true }).catch(() => {})
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.equal(r.link.ended()[0]!.reason, 'failed')
  await until(async () => (await r.lines('restores.ndjson')).length === 1, 5000, 'the restore')
  const restore = (await r.lines('restores.ndjson'))[0]
  assert.equal(restore.from, 'restore')
  assert.deepEqual(restore.fits.map((fit: { pid: number; window: number }) => [fit.pid, fit.window]), [[501, 11]])
  assert.deepEqual(JSON.parse(await readFile(join(r.dir, 'phone-screen', 'fits.json'), 'utf8')), { fits: [] })
  assert.ok(started.stream > 0)
})

test('a host that stopped mid-session puts the windows back at its next start, and keeps them when no helper can run', async t => {
  const dir = tempDir('hd-phone-screen-restart-')
  const fit = (window: number, at: number) => ({ pid: 501, window, before: { x: at, y: 60, width: 900, height: 700 }, after: { x: at, y: 60, width: 390, height: 700 } })
  mkdirSync(join(dir, 'phone-screen'), { recursive: true })
  await writeFile(join(dir, 'phone-screen', 'fits.json'), JSON.stringify({ fits: [fit(11, 40), fit(21, 80), { pid: 'nope' }] }))
  const unable = await rig(t, { dir, streams: new ScreenStreams({ executable: process.execPath, platform: 'darwin', release: '22.6.0' }) })
  assert.equal(await unable.screen.restoreLeftovers(), false)
  assert.equal(JSON.parse(await readFile(join(dir, 'phone-screen', 'fits.json'), 'utf8')).fits.length, 3, 'kept as it was')
  const r = await rig(t, { dir })
  assert.equal(await r.screen.restoreLeftovers(), true)
  const restore = (await r.lines('restores.ndjson'))[0]
  // Oldest first, in fit order: the helper walks the list backwards, so the most recently fitted goes back first.
  assert.deepEqual(restore.fits.map((one: { window: number }) => one.window), [11, 21], 'in fit order')
  // A file written with one `after` per window reads as a list of one.
  assert.deepEqual(restore.fits[0], { pid: 501, window: 11, before: fit(11, 40).before, afters: [fit(11, 40).after] })
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'phone-screen', 'fits.json'), 'utf8')), { fits: [] })
})

test('the stream follows the app’s key window, returns to the previous one, and ends only when none is left', async t => {
  const windows = [
    { id: 11, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Notes.txt', size: { width: 900, height: 700 }, frontmost: true, fullScreen: false },
    { id: 21, pid: 501, app: 'TextEdit', bundleId: 'com.apple.TextEdit', title: 'Untitled', size: { width: 800, height: 600 }, frontmost: false, fullScreen: false },
  ]
  const r = await rig(t, { config: { windows, frameMs: 1000 } })
  const started = await r.start()
  const changes: number[] = []
  r.screen.onChange(() => changes.push(1))
  await r.helper().request('simulate', { follow: 21 })
  await until(() => r.link.events.some(e => e.kind === 'resized'), 5000, 'the follow')
  const followed = r.link.events.find(e => e.kind === 'resized') as Extract<ScreenEvent, { kind: 'resized' }>
  assert.equal(followed.stream, started.stream, 'the stream id stays')
  assert.equal(followed.window.id, 21)
  assert.equal((await r.screen.state()).session?.title, 'Untitled')
  assert.ok(changes.length >= 1)
  await until(async () => JSON.parse(await readFile(join(r.dir, 'phone-screen', 'fits.json'), 'utf8')).fits.length === 2, 5000, 'both fits on disk')

  await r.helper().request('simulate', { close: 21 })
  await until(() => r.link.events.filter(e => e.kind === 'resized').length === 2, 5000, 'the return')
  assert.equal((r.link.events.at(-1) as Extract<ScreenEvent, { kind: 'resized' }>).window.id, 11)
  assert.equal(r.link.ended().length, 0)

  await r.helper().request('simulate', { close: 11 })
  await until(() => r.link.ended().length === 1, 5000, 'the end')
  assert.equal(r.link.ended()[0]!.reason, 'windowClosed')
  await until(async () => (await r.lines('restores.ndjson')).length === 1, 5000, 'the restore')
  assert.deepEqual((await r.lines('restores.ndjson'))[0].fits.map((fit: { window: number }) => fit.window).sort(), [11, 21], 'every fitted window goes back')
})

// Blind review, round 28: the apps list had no pictures to draw, so every app was a letter tile.
test('icons: the apps a phone names get their icons, never a never-allowed app, and nothing the phone did not ask for', async t => {
  const r = await rig(t)
  const asked = ['com.apple.calculator', 'com.apple.TextEdit', 'com.example.NoIcon', 'com.1password.1password', 'app.harnessdesk.desktop', 'com.apple.calculator']
  const { icons } = await r.screen.icons({ device: ref(), bundleIds: asked })
  assert.deepEqual(Object.keys(icons).sort(), ['com.apple.TextEdit', 'com.apple.calculator'])
  assert.equal(icons['com.apple.calculator'], 'iVBORw0KGgo=')
  assert.deepEqual((await r.lines('icons.ndjson')).map(o => o.bundleIds), [['com.apple.calculator', 'com.apple.TextEdit', 'com.example.NoIcon']], 'the helper is asked once, for allowed apps, each once')
  // Only never-allowed apps asked for: the helper is not asked at all.
  assert.deepEqual(await r.screen.icons({ device: ref(), bundleIds: ['com.1password.1password'] }), { icons: {} })
  assert.equal((await r.lines('ops.ndjson')).filter(o => o.op === 'icons').length, 1)
  await assert.rejects(r.screen.icons({ device: ref(OTHER), bundleIds: ['com.apple.calculator'] }), code('screenOff'))
})

test('icons are kept by app and stamp: a read within a minute asks nothing, a later one draws only what changed, and a phone is held to 30 calls a minute', async t => {
  const r = await rig(t)
  const ids = ['com.apple.calculator', 'com.apple.TextEdit']
  const first = await r.screen.icons({ device: ref(), bundleIds: ids })
  assert.deepEqual(await r.screen.icons({ device: ref(), bundleIds: ids }), first)
  assert.equal((await r.lines('icons.ndjson')).length, 1, 'the second read is answered from what is kept')
  // A minute on the helper is told the stamps held; both apps are the same on disk, so nothing is drawn again.
  r.clock.now += 61_000
  assert.deepEqual(await r.screen.icons({ device: ref(), bundleIds: ids }), first)
  assert.deepEqual((await r.lines('icons.ndjson')).at(-1), { bundleIds: ids, have: { 'com.apple.calculator': 7, 'com.apple.TextEdit': 7 } })
  // The bound: 30 calls a minute for one phone, counted whether or not the helper was asked.
  r.clock.now += 61_000
  for (let call = 0; call < 30; call++) await r.screen.icons({ device: ref(), bundleIds: ['com.apple.calculator'] })
  await assert.rejects(r.screen.icons({ device: ref(), bundleIds: ['com.apple.calculator'] }), (error: Error & { wireCode?: string }) => error.wireCode === 'badInput' && /Too many icon requests/.test(error.message))
  r.clock.now += 61_000
  assert.deepEqual(Object.keys((await r.screen.icons({ device: ref(), bundleIds: ['com.apple.calculator'] })).icons), ['com.apple.calculator'])
})

test('the window list is read from the helper once a second however often a phone asks', async t => {
  const r = await rig(t)
  const reads = async () => (await r.lines('ops.ndjson')).filter(o => o.op === 'windows').length
  const before = await reads()
  const first = await r.screen.windows({ device: ref() })
  assert.deepEqual(await r.screen.windows({ device: ref() }), first)
  assert.equal(await reads(), before + 1)
  // A read that wants icons is not answered from one that carried none.
  assert.ok((await r.screen.windows({ device: ref(), icons: true })).icons)
  assert.equal(await reads(), before + 2)
  r.clock.now += 1_001
  await r.screen.windows({ device: ref() })
  assert.equal(await reads(), before + 3)
})

test('open: a link in the default browser, an app, and every refusal', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const link = await r.start({ open: { url: 'https://accounts.example.com/sign-in?next=%2F' } })
  assert.equal(link.window.bundleId, 'com.apple.Safari')
  assert.equal(link.window.title, 'Sign in')
  assert.ok(link.window.id >= 100)
  await r.screen.stop({ device: ref(), stream: link.stream })
  await assert.rejects(r.start({ open: { bundleId: 'com.example.Missing' } }), code('appNotFound'))
  await assert.rejects(r.start({ open: { bundleId: 'com.example.NoWindow' } }), code('noWindow'))
  // An app whose only window is its Open or Save panel: refused in the host's own sentence, which an older phone shows.
  await assert.rejects(r.start({ open: { bundleId: 'com.example.FilePanel' } }), (error: Error & { wireCode?: string }) =>
    error.wireCode === 'fileChoice' && error.message === 'That app is waiting for a file to be chosen on this computer. Choose one there, or open another app.')
  const asked = (await r.lines('ops.ndjson')).filter(o => o.op === 'start').length
  await assert.rejects(r.start({ open: { bundleId: 'com.apple.keychainaccess' } }), code('appNotAllowed'))
  await assert.rejects(r.start({ open: { bundleId: 'app.harnessdesk.desktop', url: 'https://example.com' } }), code('appNotAllowed'))
  await assert.rejects(r.start({ window: 14 }), code('appNotAllowed'))
  assert.equal((await r.lines('ops.ndjson')).filter(o => o.op === 'start').length, asked + 1, 'a named never-allowed app never reaches the helper')
  assert.equal(r.engine.holder(), null)
  // A browser the policy blocks that the helper let through is still refused by the host.
  const vault = await rig(t, { config: { defaultBrowser: 'com.1password.1password', apps: [{ bundleId: 'com.1password.1password', name: 'Vault', running: true }] } })
  await assert.rejects(vault.start({ open: { url: 'https://example.com' } }), code('appNotAllowed'))
  assert.equal(vault.engine.holder(), null)
  assert.equal(vault.link.ended().length, 0)
})

test('typed text reaches the helper as text input and is never written to the log; input is held to 240 events a second', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  const secret = 'correct horse battery staple 914270'
  await r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 }, { k: 'text', text: secret }] })
  const inspected = await r.helper().request('inspect')
  assert.deepEqual((inspected.inputs as { k: string; text?: string }[]).map(e => e.text ?? e.k), ['click', secret])
  const burst = Array.from({ length: 60 }, () => ({ k: 'text' as const, text: secret }))
  for (let i = 0; i < 3; i++) await r.screen.input({ device: ref(), stream: started.stream, events: burst })
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: burst }), (error: Error & { wireCode?: string }) => error.wireCode === 'badInput' && !error.message.includes(secret))
  r.clock.now += 1000
  await r.screen.input({ device: ref(), stream: started.stream, events: burst })
  await r.screen.stop({ device: ref(), stream: started.stream })
  await until(async () => (await readFile(r.logFile, 'utf8')).includes('phone screen ended'), 5000, 'the log')
  const log = await readFile(r.logFile, 'utf8')
  assert.match(log, /phone screen started/)
  assert.match(log, /phone screen ended/)
  assert.equal(log.includes(secret), false)
  assert.equal(log.includes('correct horse'), false)
  assert.equal(JSON.stringify(r.link.events).includes('correct horse'), false)
})

test('input where another app is in front is refused as covered, in the host’s words, and the session goes on', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  const tap = (x: number, y: number) => ({ k: 'click' as const, x, y, button: 'left' as const, count: 1 as const })
  await assert.rejects(
    r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.5), tap(0.9, 0.1), { k: 'text', text: 'never sent' }] }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === 'Something else is in front of that on this computer.',
  )
  await r.screen.windows({ device: ref() })
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.88, 0.1)] }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === 'Blocked by Safari. Switch apps or move it on the Mac.')
  // What came before the refused point went in; nothing after it did.
  assert.deepEqual(((await r.helper().request('inspect')).inputs as { k: string; x?: number }[]).map(e => [e.k, e.x]), [['click', 0.5]])
  assert.equal(r.link.ended().length, 0)
  assert.equal((await r.screen.state()).session?.device, PHONE)
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.2, 0.8)] })
  assert.equal(((await r.helper().request('inspect')).inputs as unknown[]).length, 2)
})

test('a password manager or security prompt in front refuses the explicit raise and keys as covered, described and never named, and nothing is raised', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.screen.windows({ device: ref() })
  const viewport = { width: 480, height: 700, pixelScale: 2, textScale: 1 }
  const covered = (message: string) => (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === message
  const prompt = 'A password or security prompt is open on this computer. Answer it there first.'
  // A tap or a key is told in the one form the phone reads a cover from; anything else becomes "Couldn't verify the window" there.
  const promptOverTouch = 'Blocked by macOS\'s own prompt. Switch apps or move it on the Mac.'
  const protectedApp = 'Blocked by an app this phone cannot show. Switch apps or move it on the Mac.'
  await r.helper().request('simulate', { guarded: 'com.apple.SecurityAgent' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }), covered(prompt))
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'text', text: 'x' }] }), covered(promptOverTouch))
  // System Settings is on every Mac: it is named, so the person knows what to close. Still nothing is raised over it.
  const settings = 'Blocked by System Settings. Switch apps or move it on the Mac.'
  await r.helper().request('simulate', { guarded: 'com.apple.systempreferences' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }), covered(settings))
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'text', text: 'x' }] }), covered(settings))
  await r.helper().request('simulate', { guarded: 'com.1password.1password' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }), covered(protectedApp))
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'key', key: 'a', modifiers: [] }] }), covered(protectedApp))
  // An app the phone has not seen is not named; the contract's own sentence stands.
  await r.helper().request('simulate', { guarded: 'com.example.Unlisted' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }), covered('Something else is in front of that on this computer.'))
  assert.deepEqual((await r.helper().request('inspect')).inputs, [])
  // Gone again, the raise and the keys go through, and the session never ended.
  await r.helper().request('simulate', { guarded: null })
  assert.equal((await r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true })).fitted, true)
  await r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'text', text: 'x' }] })
  assert.equal(r.link.ended().length, 0)
})

test('a window that would not come in front is cannotRaise, naming both apps, and the session goes on', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.screen.windows({ device: ref() })
  const tap = (x: number, y: number) => ({ k: 'click' as const, x, y, button: 'left' as const, count: 1 as const })
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.86, 0.1)] }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'cannotRaise' && error.message === 'TextEdit would not come in front of Safari on this computer. Switch to it there.')
  assert.equal(r.link.ended().length, 0)
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.5)] })
})

test('viewport with raise brings the window in front first, and one that stays behind is cannotRaise naming what is in front', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.screen.windows({ device: ref() })
  const viewport = { width: 480, height: 700, pixelScale: 2, textScale: 1 }
  const raised = await r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true })
  assert.equal(raised.fitted, true)
  await r.helper().request('simulate', { keepsFront: 'com.apple.Safari' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'cannotRaise' && error.message === 'TextEdit would not come in front of Safari on this computer. Switch to it there.')
  await r.helper().request('simulate', { keepsFront: 'com.example.Unlisted' })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport, raise: true }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'cannotRaise' && error.message === 'TextEdit would not come to the front on this computer. Switch to it there.')
  // Without raise, nothing is asked of the front, and the session goes on.
  assert.equal((await r.screen.viewport({ device: ref(), stream: started.stream, viewport })).fitted, true)
  assert.equal(r.link.ended().length, 0)
})

test('a fit short of the pane says why; a zoomed region is passed on and answered with the part the video is of', async t => {
  const r = await rig(t, { config: { frameMs: 1000, minimumSize: { width: 480, height: 658 } } })
  const started = await r.start()
  assert.deepEqual([started.fitted, started.fitReason, started.size], [false, 'minimumSize', { width: 480, height: 700 }])
  const whole = await r.screen.viewport({ device: ref(), stream: started.stream, viewport })
  assert.deepEqual(whole, { size: { width: 480, height: 700 }, pixels: { width: 960, height: 1400 }, fitted: false, fitReason: 'minimumSize' })
  const zoomed = await r.screen.viewport({ device: ref(), stream: started.stream, viewport, region: { x: 0.25, y: 0.5, width: 0.3, height: 0.3 } })
  assert.deepEqual(zoomed, { size: { width: 480, height: 700 }, pixels: { width: 288, height: 420 }, fitted: false, fitReason: 'minimumSize', region: { x: 0.25, y: 0.5, width: 0.3, height: 0.3 } })
  const roomy = await rig(t, { config: { frameMs: 1000 } })
  const fits = await roomy.start()
  assert.deepEqual([fits.fitted, fits.fitReason], [true, undefined])
})

test('a renamed window is told to the phone as a title, once per change, and the desk’s session line follows', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.helper().request('simulate', { title: 'Picnic Shopping List' })
  await until(() => r.link.events.some(event => event.kind === 'title'), 3000, 'the title')
  assert.deepEqual(r.link.events.filter(event => event.kind === 'title'),
    [{ kind: 'title', device: PHONE, stream: started.stream, window: started.window.id, title: 'Picnic Shopping List' }])
  assert.equal((await r.screen.state()).session?.title, 'Picnic Shopping List')
})

test('what has the keyboard is told to the phone as a flag and a place, and nothing else of it', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  const focus = () => r.link.events.filter((event): event is Extract<ScreenEvent, { kind: 'focus' }> => event.kind === 'focus')
  await r.helper().request('simulate', { focus: { text: true, secure: true, rect: { x: 0.1, y: 0.8, width: 0.8, height: 0.07 }, value: 'never forwarded' } })
  await until(() => focus().length === 1, 5000, 'the focus')
  assert.deepEqual(focus()[0], { kind: 'focus', device: PHONE, stream: started.stream, text: true, secure: true, rect: { x: 0.1, y: 0.8, width: 0.8, height: 0.07 } })
  // A place that is not on the picture is no place; a field that is not text carries neither.
  await r.helper().request('simulate', { focus: { text: true, rect: { x: 0.5, y: 1.4, width: 0.2, height: 0.1 } } })
  await r.helper().request('simulate', { focus: { text: false, secure: true, rect: { x: 0.1, y: 0.8, width: 0.8, height: 0.07 } } })
  await r.helper().request('simulate', { focus: { text: 'yes' } })
  await until(() => focus().length === 3, 5000, 'the later focus events')
  assert.deepEqual(focus().slice(1), [
    { kind: 'focus', device: PHONE, stream: started.stream, text: true, secure: false },
    { kind: 'focus', device: PHONE, stream: started.stream, text: false },
  ])
  assert.equal(JSON.stringify(r.link.events).includes('never forwarded'), false)
})

test('a helper that died holding a button for the phone is followed by one that lets go of that button, and no other', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const press = (phase: 'down' | 'up', button: 'left' | 'right' = 'left') => ({ k: 'pointer' as const, phase, x: 0.5, y: 0.5, button })
  const crash = async () => { const before = r.link.ended().length; await r.helper().request('simulate', { crash: true }).catch(() => {}); await until(() => r.link.ended().length === before + 1, 5000, 'the end') }
  const releases = () => r.lines('releases.ndjson')
  // Nothing held: a dead helper is not followed by a mouse-up, which could cut a drag the person has going.
  let started = await r.start()
  await r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 }, press('down'), press('up')] })
  await crash()
  await until(async () => (await r.lines('restores.ndjson')).length === 1, 5000, 'the restore')
  assert.deepEqual(await releases(), [])
  // The right button held when it died: that button is let go.
  started = await r.start()
  await r.screen.input({ device: ref(), stream: started.stream, events: [press('down', 'right')] })
  await crash()
  await until(async () => (await releases()).length === 1, 5000, 'the release')
  assert.deepEqual(await releases(), [{ from: 'release', button: 'right' }])
  // A press the helper refused (and let go of itself) is not held; a clean stop needs no release either.
  started = await r.start()
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [press('down'), { k: 'pointer', phase: 'move', x: 0.9, y: 0.1, button: 'left' }, { k: 'click', x: 0.9, y: 0.1, button: 'left', count: 1 }] }), code('covered'))
  await crash()
  started = await r.start()
  await r.screen.input({ device: ref(), stream: started.stream, events: [press('down')] })
  await r.screen.stop({ device: ref(), stream: started.stream })
  assert.equal((await releases()).length, 1)
})

test('every input names the indicator’s windows, which are the only ones the helper looks through', async t => {
  let windows: number[] = [41, 42]
  const r = await rig(t, { config: { frameMs: 1000 }, indicatorWindows: () => windows })
  const started = await r.start()
  const tap = { k: 'click' as const, x: 0.5, y: 0.5, button: 'left' as const, count: 1 as const }
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap] })
  assert.deepEqual((await r.helper().request('inspect')).lookThrough, [41, 42])
  // The indicator was drawn again for a new display: the next input names the windows shown now.
  windows = [43]
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap] })
  assert.deepEqual((await r.helper().request('inspect')).lookThrough, [43])
  // Anything that is not a window number is not passed on.
  windows = [0, -1, 1.5, 44, Number.NaN, 2 ** 40]
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap] })
  assert.deepEqual((await r.helper().request('inspect')).lookThrough, [44])
  // A host with no shell names none.
  const bare = await rig(t, { config: { frameMs: 1000 } })
  const other = await bare.start()
  await bare.screen.input({ device: ref(), stream: other.stream, events: [tap] })
  assert.deepEqual((await bare.helper().request('inspect')).lookThrough, [])
})

test('viewport refits the window; a stale or foreign stream is noStream', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  const refit = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 600, height: 800, pixelScale: 2, textScale: 2 } })
  assert.deepEqual(refit, { size: { width: 300, height: 400 }, pixels: { width: 600, height: 800 }, fitted: true })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream + 1, viewport }), code('noStream'))
  r.link.phones.set(OTHER, { id: OTHER, name: 'Jane’s iPad', tiers: ['read', 'screen'] })
  await assert.rejects(r.screen.stop({ device: ref(OTHER), stream: started.stream }), code('noStream'))
  assert.deepEqual(r.link.ended(), [])
})

test('quitting the desk ends a session at the desk and puts its windows back', async t => {
  const r = await rig(t, { config: { frameMs: 1000 } })
  const started = await r.start()
  await r.screen.dispose()
  assert.deepEqual(r.link.ended(), [{ kind: 'ended', device: PHONE, stream: started.stream, reason: 'stoppedAtDesk' }])
  assert.equal((await r.lines('restores.ndjson')).length, 1)
  assert.equal(r.engine.holder(), null)
})

/*
 * The host against the real helper's synthetic desk (docs/phone-screen.md, "The helper's stream mode"): a drawn test
 * pattern through the real encoder, no macOS grants. Runs when HD_SCREEN_HELPER names a built `hd-mac-control`; the
 * scripted helper above stands in for it everywhere else.
 */
const realHelper = process.env.HD_SCREEN_HELPER
const synthetic = () => new ScreenStreams({ executable: realHelper!, synthetic: true })
const skipReal = realHelper ? false : 'set HD_SCREEN_HELPER to a built hd-mac-control to run against the real helper'
const key = (name: string) => ({ k: 'key' as const, key: name, modifiers: ['command' as const] })

test('the real helper, synthetic desk: lists, open refusals, a fitted stream with credit, follow and return, refit, stop', { skip: skipReal, timeout: 60_000 }, async t => {
  const r = await rig(t, { streams: synthetic() })
  const listed = await r.screen.windows({ device: ref(), icons: true })
  assert.deepEqual(listed.windows.map(window => [window.id, window.bundleId]), [[1, 'com.example.TestPattern']])
  assert.ok((await r.screen.apps({ device: ref() })).apps.some(app => app.bundleId === 'com.example.TestPattern'))
  await assert.rejects(r.start({ open: { bundleId: 'com.example.missing' } }), code('appNotFound'))
  await assert.rejects(r.start({ open: { bundleId: 'com.example.nowindow' } }), code('noWindow'))
  assert.equal(r.engine.holder(), null, 'a refused start gives the lease back')

  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const started = await r.start({ window: 1 })
  assert.equal(started.window.bundleId, 'com.example.TestPattern')
  const fitsFile = join(r.dir, 'phone-screen', 'fits.json')
  const fits = async () => (JSON.parse(await readFile(fitsFile, 'utf8')) as { fits: { pid: number; window: number }[] }).fits
  assert.deepEqual((await fits()).map(fit => fit.window), [1], 'the fit is on disk before the phone hears of the window')
  await until(() => r.link.media.length >= 10, 10_000, 'ten frames')
  const first = new DataView(r.link.media[0]!.buffer, r.link.media[0]!.byteOffset)
  assert.equal(flagsOf(r.link.media[0]!) & 1, 1, 'the first frame is a keyframe')
  assert.equal(first.getUint32(8), 1, 'seq starts at 1')
  const seqs = r.link.media.slice(0, 10).map(body => new DataView(body.buffer, body.byteOffset).getUint32(8))
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1), 'gapless')

  await r.screen.input({ device: ref(), stream: started.stream, events: [key('n')] })
  await until(() => r.link.events.some(event => event.kind === 'resized' && event.window.id === 2), 10_000, 'the follow to window 2')
  await until(async () => (await fits()).some(fit => fit.window === 2), 5000, 'the fit of window 2')
  assert.equal((await r.screen.state()).session?.device, PHONE)
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('w')] })
  await until(() => r.link.events.at(-1)?.kind === 'resized' && (r.link.events.at(-1) as { window: { id: number } }).window.id === 1, 10_000, 'the return to window 1')

  const refit = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 600, height: 750, pixelScale: 1, textScale: 1 } })
  assert.ok(refit.size.width >= 320 && refit.pixels.width > 0)
  const before = r.link.media.length
  await until(() => r.link.media.length > before + 3, 10_000, 'frames after the refit')

  assert.deepEqual(await r.screen.stop({ device: ref(), stream: started.stream }), { restored: true })
  assert.deepEqual(r.link.ended(), [{ kind: 'ended', device: PHONE, stream: started.stream, reason: 'stopped' }])
  assert.deepEqual(await fits(), [])
  assert.equal(r.engine.holder(), null)
})

test('the real helper, synthetic desk: a lock ends the session at the desk and refuses until it lifts', { skip: skipReal, timeout: 60_000 }, async t => {
  const r = await rig(t, { streams: synthetic() })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const started = await r.start({ window: 1 })
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('l')] })
  await until(() => r.link.ended().length === 1, 10_000, 'the end')
  assert.deepEqual(r.link.ended()[0], { kind: 'ended', device: PHONE, stream: started.stream, reason: 'stoppedAtDesk' })
  assert.equal((await r.screen.state()).reason, 'locked')
  await until(async () => { try { await r.screen.windows({ device: ref() }); return true } catch { return false } }, 15_000, 'the lock to lift')
  assert.equal((await r.screen.state()).reason, undefined)
})

test('the real helper, synthetic desk: another app over a point is raised over once, a raise refused is cannotRaise, a security prompt in front is never raised over, and a text field taking the keyboard is told with its place', { skip: skipReal, timeout: 60_000 }, async t => {
  const r = await rig(t, { streams: synthetic() })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const started = await r.start({ window: 1 })
  const tap = (x: number, y: number) => ({ k: 'click' as const, x, y, button: 'left' as const, count: 1 as const })
  const hover = (x: number, y: number) => ({ k: 'pointer' as const, phase: 'move' as const, x, y, button: 'left' as const })
  const focus = () => r.link.events.filter((event): event is Extract<ScreenEvent, { kind: 'focus' }> => event.kind === 'focus')
  // The synthetic desk's top right corner is another app's window. The start raised the pattern over it; ⌘K puts it
  // back in front. A hover never raises, a tap brings the pattern over it again.
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('k')] })
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [hover(0.9, 0.15)] }), code('covered'))
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.9, 0.15)] })
  await r.screen.input({ device: ref(), stream: started.stream, events: [hover(0.9, 0.15)] })
  // The phone's explicit raise brings it back over the other app (⌘K put that one in front again).
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('k')] })
  await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 390, height: 700, pixelScale: 3, textScale: 1 }, raise: true })
  await r.screen.input({ device: ref(), stream: started.stream, events: [hover(0.9, 0.15)] })
  // The other app back in front, and keeping it: the explicit raise and the tap are refused as cannotRaise, in the host's words.
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('k'), key('j')] })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 390, height: 700, pixelScale: 3, textScale: 1 }, raise: true }), code('cannotRaise'))
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.9, 0.15)] }),
    (error: Error & { wireCode?: string }) => error.wireCode === 'cannotRaise' && error.message === 'Test Pattern would not come to the front on this computer. Switch to it there.')
  assert.equal(r.link.ended().length, 0)
  // A press held when a later point is refused is let go, and the session takes input again.
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [
    { k: 'pointer', phase: 'down', x: 0.5, y: 0.5, button: 'left' }, { k: 'pointer', phase: 'up', x: 0.5, y: 0.5, button: 'left' }, tap(0.95, 0.12),
  ] }), code('cannotRaise'))
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('j')] })
  // A security prompt in front (⌘P), over nothing of the pattern's: the explicit raise, a tap and a key are refused
  // as covered in the host's words, and nothing is raised over it; gone again (⌘P), all of them go through.
  const prompt = (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === 'A password or security prompt is open on this computer. Answer it there first.'
  const overTouch = (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === 'Blocked by macOS\'s own prompt. Switch apps or move it on the Mac.'
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('p')] })
  await assert.rejects(r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 390, height: 700, pixelScale: 3, textScale: 1 }, raise: true }), prompt)
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.3, 0.4)] }), overTouch)
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [{ k: 'text', text: 'x' }] }), overTouch)
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('p')] })
  await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { width: 390, height: 700, pixelScale: 3, textScale: 1 }, raise: true })
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.83)] })
  await until(() => focus().length === 1, 10_000, 'the text field taking the keyboard')
  assert.deepEqual(focus()[0], { kind: 'focus', device: PHONE, stream: started.stream, text: true, secure: false, rect: { x: 0.1, y: 0.8, width: 0.8, height: 0.07 } })
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.3, 0.4)] })
  await until(() => focus().length === 2, 10_000, 'the text field giving the keyboard up')
  assert.deepEqual(focus()[1], { kind: 'focus', device: PHONE, stream: started.stream, text: false })
  await r.screen.stop({ device: ref(), stream: started.stream })
})

test('the real helper, synthetic desk: a press that would bring the app forward on its own, after the call has raised, is refused where a security prompt has come up since', { skip: skipReal, timeout: 60_000 }, async t => {
  const r = await rig(t, { streams: synthetic() })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const started = await r.start({ window: 1 })
  const tap = (x: number, y: number) => ({ k: 'click' as const, x, y, button: 'left' as const, count: 1 as const })
  const prompt = (error: Error & { wireCode?: string }) => error.wireCode === 'covered' && error.message === 'Blocked by macOS\'s own prompt. Switch apps or move it on the Mac.'
  // The other app in front (⌘K). One call: a tap over it raises the pattern (the one raise of the call), a security
  // prompt comes up (⌘P), and the next tap, on the pattern, would bring it forward all the same, over the prompt:
  // it is refused as covered, in the host's words.
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('k')] })
  await assert.rejects(r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.9, 0.15), key('p'), tap(0.3, 0.4)] }), prompt)
  assert.equal(r.link.ended().length, 0, 'the session goes on')
  // The prompt answered (⌘P) and the other app in front again (⌘K): the same taps go through whole.
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('p'), key('k')] })
  await r.screen.input({ device: ref(), stream: started.stream, events: [tap(0.9, 0.15), tap(0.3, 0.4)] })
  await r.screen.stop({ device: ref(), stream: started.stream })
})

test('the real helper, synthetic desk: only the indicator the host names is looked through; the desk app’s own menu covers', { skip: skipReal, timeout: 60_000 }, async t => {
  const tap = (x: number, y: number) => ({ k: 'click' as const, x, y, button: 'left' as const, count: 1 as const })
  // The synthetic desk's indicator is window 9001 along the top, and its own menu window 9002 on the left.
  const named = await rig(t, { streams: synthetic(), indicatorWindows: () => [9001] })
  named.link.ack = (stream, seq) => named.screen.stats({ device: ref(), stream, seq })
  let started = await named.start({ window: 1 })
  await named.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.05)] })
  await assert.rejects(named.screen.input({ device: ref(), stream: started.stream, events: [tap(0.1, 0.35)] }), code('covered'))
  await named.screen.stop({ device: ref(), stream: started.stream })
  // Naming the menu too would look through it; naming nothing looks through nothing, the indicator included.
  const bare = await rig(t, { streams: synthetic() })
  bare.link.ack = (stream, seq) => bare.screen.stats({ device: ref(), stream, seq })
  started = await bare.start({ window: 1 })
  await assert.rejects(bare.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.05)] }), code('covered'))
  await assert.rejects(bare.screen.input({ device: ref(), stream: started.stream, events: [tap(0.1, 0.35)] }), code('covered'))
  await bare.screen.input({ device: ref(), stream: started.stream, events: [tap(0.5, 0.5)] })
  await bare.screen.stop({ device: ref(), stream: started.stream })
})

test('the real helper, synthetic desk: a fit short of the pane says minimumSize, a zoomed region is captured at the display’s pixels, and a rename is told', { skip: skipReal, timeout: 60_000 }, async t => {
  const r = await rig(t, { streams: synthetic() })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const small = { width: 200, height: 150, pixelScale: 3, textScale: 1 }
  const started = await r.start({ window: 1, viewport: small })
  // The synthetic window goes no smaller than 320 × 240.
  assert.deepEqual([started.fitted, started.fitReason, started.size], [false, 'minimumSize', { width: 320, height: 240 }])
  assert.deepEqual(started.pixels, { width: 600, height: 450 }, 'the whole window, no more than the pane’s pixels')
  const zoomed = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: small, region: { x: 0.25, y: 0.25, width: 0.3, height: 0.3 } })
  assert.deepEqual(zoomed.region, { x: 0.25, y: 0.25, width: 0.3, height: 0.3 }, 'a share of the window, as asked')
  assert.deepEqual(zoomed.pixels, { width: 192, height: 144 }, 'the region (96 × 72 points) at the display’s own pixels (2×)')
  assert.equal(zoomed.fitReason, 'minimumSize')
  const before = r.link.media.length
  await until(() => r.link.media.length > before + 3, 10_000, 'frames of the region')
  const whole = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: small })
  assert.equal(whole.region, undefined)
  assert.deepEqual(whole.pixels, { width: 600, height: 450 })
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('t')] })
  await until(() => r.link.events.some(event => event.kind === 'title'), 10_000, 'the title')
  assert.deepEqual(r.link.events.find(event => event.kind === 'title'), { kind: 'title', device: PHONE, stream: started.stream, window: 1, title: 'Renamed 1' })
  // A minimum wider than an upright pane: the window takes the pane's shape at that width, not a strip.
  const narrow = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...small, width: 150, height: 300 } })
  assert.deepEqual([narrow.fitted, narrow.fitReason, narrow.size], [false, 'minimumSize', { width: 320, height: 640 }])
  await r.screen.viewport({ device: ref(), stream: started.stream, viewport: small })
  // A window that cannot be resized (⌘F) is fitted when it has the pane's shape, and says fixedSize when it has not.
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('f')] })
  const shaped = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...small, width: 400, height: 300 } })
  assert.deepEqual([shaped.fitted, shaped.fitReason, shaped.size], [true, undefined, { width: 320, height: 240 }])
  const upright = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...small, width: 300, height: 500 } })
  assert.deepEqual([upright.fitted, upright.fitReason, upright.size], [false, 'fixedSize', { width: 320, height: 240 }])
  await r.screen.input({ device: ref(), stream: started.stream, events: [key('f')] })
  // Resizable again, a tall pane the window can take: fitted to it.
  const tall = await r.screen.viewport({ device: ref(), stream: started.stream, viewport: { ...small, width: 330, height: 500 } })
  assert.deepEqual([tall.fitted, tall.size], [true, { width: 330, height: 500 }])
  await r.screen.stop({ device: ref(), stream: started.stream })
})

test('the real helper, synthetic desk: a window whose record cannot be saved is streamed where it is', { skip: skipReal, timeout: 60_000 }, async t => {
  const dir = tempDir('hd-phone-screen-real-unsaved-')
  // A folder where the record file goes, so every save of fits.json fails.
  mkdirSync(join(dir, 'phone-screen', 'fits.json'), { recursive: true })
  const r = await rig(t, { dir, streams: synthetic() })
  r.link.ack = (stream, seq) => r.screen.stats({ device: ref(), stream, seq })
  const started = await r.start({ window: 1 })
  assert.equal(started.fitted, false)
  assert.deepEqual(started.size, { width: 1280, height: 800 }, 'the synthetic window kept its frame')
  await until(() => r.link.media.length >= 3, 10_000, 'frames of the window as it is')
  assert.deepEqual(await r.screen.stop({ device: ref(), stream: started.stream }), { restored: false })
})
