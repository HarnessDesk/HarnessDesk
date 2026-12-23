import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { ArtifactStore, JobBoard, PluginWorkHost } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ExtensionEvent, type PluginInstance } from '@harnessdesk/protocol'

import { coalescedResident, DEFAULT_PLUGIN_LIMITS, Heartbeat, memorySize, systemResidentReader, type PluginLimits } from '../src/limits.js'
import { Hosts } from './hosts.js'

/**
 * The limits an installed plugin's process is held to: memory, as the system
 * counts it, and a heartbeat that only silence with nothing in flight can
 * fail. Both stop the process from the host's side, with a reason its jobs,
 * its log and its page carry, and the crash ladder brings it back.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const until = async (check: () => boolean, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const PLUGIN = `export const plugin = {
  name: 'strain', inject: ['tools'],
  apply(ctx) {
    const held = []
    const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* working */ } }
    ctx.tools.register({ name: 'heap', description: 'Its heap limit.', inputSchema: { type: 'object', properties: {} },
      execute: async () => String((await import('node:v8')).getHeapStatistics().heap_size_limit) })
    ctx.tools.register({ name: 'pid', description: 'Its process.', inputSchema: { type: 'object', properties: {} }, execute: () => String(process.pid) })
    ctx.tools.register({ name: 'wander', description: 'Answers, then never yields again.', inputSchema: { type: 'object', properties: {} },
      execute: () => { setTimeout(() => { for (;;) { /* lost */ } }, 50); return 'later' } })
    ctx.tools.register({ name: 'quit', description: 'Answers, then exits.', inputSchema: { type: 'object', properties: {} },
      execute: () => { setTimeout(() => process.exit(1), 20); return 'quitting' } })
    ctx.tools.register({ name: 'crunch', description: 'Works without yielding, then answers.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } },
      execute: (input) => { busy(input.ms); return 'crunched' } })
    ctx.tools.register({ name: 'pulse', description: 'Works in short pieces after it answers.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } },
      execute: (input) => { const end = Date.now() + input.ms; const timer = setInterval(() => { busy(30); if (Date.now() > end) clearInterval(timer) }, 40); return 'pulsing' } })
    ctx.tools.register({ name: 'spike', description: 'Reports one high reading of its memory, then works without yielding.', inputSchema: { type: 'object', properties: {} },
      execute: () => {
        const real = process.memoryUsage
        process.memoryUsage = Object.assign(() => { process.memoryUsage = real; setTimeout(() => busy(1_500), 20); return { ...real(), rss: 2 ** 31 } }, real)
        return 'spiked'
      } })
    ctx.tools.register({ name: 'swell', description: 'Reports a high reading of its memory every time.', inputSchema: { type: 'object', properties: {} },
      execute: () => {
        const real = process.memoryUsage
        process.memoryUsage = Object.assign(() => ({ ...real(), rss: 2 ** 31 }), real)
        return 'swelling'
      } })
    ctx.jobs.define('crunch', { title: 'Work without yielding', run: (input) => { busy(input.ms); return 'crunched' } })
    ctx.jobs.define('fill', { title: 'Fill memory and wait', run: (input, job) => new Promise(() => { held.push(Buffer.alloc(input.mb * 2 ** 20, 1)); job.log('filled') }) })
  },
}`

const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1') }

const setup = async (
  t: { after(fn: () => Promise<void>): void },
  limits: Partial<PluginLimits> | null,
  more: { readonly readResident?: null; readonly healthyRunMs?: number; readonly confine?: false } = {},
) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-limits-')))
  const store = join(base, 'plugins')
  const plugin = join(store, 'strain')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'strain', name: 'Strain', version: '1.0.0', main: './index.js', permissions: {}, proposedApi: ['jobs'],
  }))
  await writeFile(join(plugin, 'index.js'), PLUGIN)
  const board = new JobBoard({ directory: join(base, 'state', 'jobs') })
  await board.load()
  const host = hosts.make('limits', {
    env: { HARNESSDESK_PLUGINS: store },
    invokeTimeoutMs: 10_000,
    limits,
    proposedApiAllowed: () => true,
    ...more,
  })
  const work = new PluginWorkHost({
    board,
    store: new ArtifactStore({ directory: join(base, 'state', 'artifacts') }),
    describeKind: (id, kind) => host.definesJob(id, kind) ? { title: kind } : null,
  })
  host.setPluginWork(work)
  board.setRunner((run) => host.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  const events: ExtensionEvent[] = []
  const unsubscribe = host.subscribe((event) => events.push(event))
  t.after(async () => {
    unsubscribe()
    await board.dispose()
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const strain = (): PluginInstance | undefined => host.plugins().find((entry) => entry.identity.id === 'strain')
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const tool = host.list('tool').find((entry) => entry.name === name)
    assert.ok(tool, `the ${name} tool is offered`)
    const result = await host.invokeTool(tool.id, input, scope)
    return result.ok && result.content[0]?.type === 'text' ? result.content[0].text : `failed: ${JSON.stringify(result)}`
  }
  const startJob = async (kind: string, input: Record<string, unknown>) =>
    (await work.startJob({ id: 'strain', permissions: strain()!.permissions }, { kind, input, startedBy: 'plugin' })).id
  return { host, board, events, strain, call, startJob }
}

// ------------------------------------------------------------ the heartbeat

const at = (seconds: number, wallSeconds = seconds) => ({ mono: seconds * 1000, wall: 1_700_000_000_000 + wallSeconds * 1000 })

test('a question left unanswered on beats the host kept on time stops the process at the limit', () => {
  const beat = new Heartbeat(5_000, 3)
  assert.equal(beat.beat(at(0), false), 'ask')
  beat.asked()
  assert.equal(beat.beat(at(5), false), 'wait')
  assert.equal(beat.beat(at(10), false), 'wait')
  assert.equal(beat.beat(at(15), false), 'stop')
})

test('an answer, however late, a call in flight, sleep or a starved host each start the count again', () => {
  const beat = new Heartbeat(5_000, 3)
  beat.beat(at(0), false)
  beat.asked()
  beat.beat(at(5), false)
  beat.beat(at(10), false)
  assert.equal(beat.misses, 2)
  beat.answered()
  assert.equal(beat.misses, 0, 'a late answer clears the misses')
  assert.equal(beat.beat(at(15), false), 'ask')
  beat.asked()

  beat.beat(at(20), false)
  assert.equal(beat.beat(at(25), true), 'wait', 'a call in flight explains silence; the question stays out')
  assert.equal(beat.misses, 0)

  beat.beat(at(30), false)
  beat.beat(at(35), false)
  assert.equal(beat.misses, 2)
  // The machine slept for an hour: the monotonic clock stood still, the wall moved on.
  assert.equal(beat.beat(at(40, 3640), false), 'wait')
  assert.equal(beat.misses, 0, 'a beat after sleep says nothing about the process')

  beat.beat(at(45, 3645), false)
  beat.beat(at(50, 3650), false)
  assert.equal(beat.misses, 2)
  // The host was too loaded to run its own timer for 40 seconds: both clocks moved on.
  assert.equal(beat.beat(at(90, 3690), false), 'wait')
  assert.equal(beat.misses, 0, 'a beat the host itself was late for says nothing about the process')
  assert.equal(beat.beat(at(95, 3695), false), 'wait')
  assert.equal(beat.beat(at(100, 3700), false), 'wait')
  assert.equal(beat.beat(at(105, 3705), false), 'stop', 'on-time silence still stops it')
})

test('memory readings asked for together cost one reading', async () => {
  const asked: number[][] = []
  const read = coalescedResident(async (pids) => {
    asked.push([...pids])
    return new Map(pids.map((pid) => [pid, pid * 10]))
  })
  const [a, b] = await Promise.all([read(1), read(2)])
  assert.deepEqual([a, b], [10, 20])
  assert.deepEqual(asked, [[1, 2]])
})

test('stopped watches get no reading and only live pids reach the system reader', async () => {
  const asked: number[][] = []
  const read = coalescedResident(async (pids) => {
    asked.push([...pids])
    return new Map(pids.map((pid) => [pid, pid * 10]))
  })
  const lastWatch = new AbortController()
  const abandoned = read(1, lastWatch.signal)
  lastWatch.abort()
  assert.equal(await abandoned, undefined)

  const otherWatch = new AbortController()
  const canceled = read(2, otherWatch.signal)
  const kept = read(3)
  otherWatch.abort()
  assert.equal(await canceled, undefined)
  assert.equal(await kept, 30)
  assert.deepEqual(asked, [[3]])
})

test('the system reader counts a process’s memory from outside it', {
  skip: systemResidentReader() === null ? `no system reader on ${process.platform}: the process's own report is used there` : false,
}, async (t) => {
  const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await new Promise((resolve) => gone.once('exit', resolve))
  const child = spawn(process.execPath, ['-e', 'console.log("up"); setTimeout(() => {}, 10000)'], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { child.kill('SIGKILL') })
  // Read once it is running, not while it is still being loaded.
  await new Promise((resolve) => child.stdout.once('data', resolve))
  const readings = await systemResidentReader()!([child.pid!, gone.pid!])
  const bytes = readings.get(child.pid!)
  assert.ok(bytes !== undefined && bytes > 5 * 2 ** 20, `a running Node holds more than 5 MB; read ${bytes}`)
  assert.equal(readings.has(gone.pid!), false, 'a process that has ended is left out')
})

test('sizes read as the sentence says them', () => {
  assert.equal(memorySize(DEFAULT_PLUGIN_LIMITS.memoryBytes), '1 GB')
  assert.equal(memorySize(1.5 * 2 ** 30), '1.5 GB')
  assert.equal(memorySize(212 * 2 ** 20), '212 MB')
})

// ------------------------------------------------------------ in a process

test('disposing a host with one queued memory reading clears the gathering timer', {
  skip: systemResidentReader() === null ? 'no system memory reader on this platform' : false,
}, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { host } = await setup(t, { heartbeatMs: 100 }, { confine: false })
  const timeouts = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length
  const before = timeouts()
  t.mock.timers.tick(100)
  assert.equal(timeouts(), before + 1, 'the beat queued a system memory read')
  const stopped = host.dispose()
  try {
    assert.equal(timeouts(), before, 'the last watch left no timer to start a system memory read')
  } finally {
    await stopped
  }
})

test('a plugin’s JavaScript heap is given its memory limit from the start', async (t) => {
  const { call } = await setup(t, { memoryBytes: 256 * 2 ** 20 })
  const limit = Number(await call('heap'))
  assert.ok(limit > 200 * 2 ** 20 && limit < 512 * 2 ** 20, `the heap limit follows the memory limit; it is ${memorySize(limit)}`)
})

test('a process over its memory limit is stopped by the host: its job fails with the reason, its page keeps it, and it comes back', async (t) => {
  const { board, events, strain, call, startJob, host } = await setup(t, { memoryBytes: 160 * 2 ** 20, heartbeatMs: 100 })
  const before = await call('pid')
  const id = await startJob('fill', { mb: 160 })
  const ended = await board.settled(id)
  assert.equal(ended.state, 'failed')
  assert.match(ended.error ?? '', /^Strain used \d+ MB of memory, more than its limit of 160 MB, so HarnessDesk stopped it\.$/)

  await until(() => strain()?.lastStop !== undefined)
  assert.equal(strain()?.lastStop?.cause, 'memory')
  assert.equal(strain()?.lastStop?.reason, ended.error)
  assert.ok(events.some((event) => event.type === 'extension/log' && event.level === 'error' && event.message === ended.error), 'the person is told as it happens')
  assert.ok(host.pluginLog('strain').some((line) => line.endsWith(ended.error!)), 'and its log keeps the line')

  // Restarted on the crash ladder, and the reason stays on its page.
  await until(() => strain()?.state.type === 'active')
  const after = await call('pid')
  assert.notEqual(after, before, 'a new process answers')
  assert.equal(strain()?.lastStop?.cause, 'memory')
})

test('a process that stops answering with nothing in flight is stopped by the host, and comes back', async (t) => {
  const { strain, call, events } = await setup(t, { heartbeatMs: 100, missedHeartbeats: 5 })
  const before = await call('pid')
  assert.equal(await call('wander'), 'later')
  await until(() => strain()?.lastStop !== undefined)
  assert.equal(strain()?.lastStop?.cause, 'unresponsive')
  assert.equal(strain()?.lastStop?.reason, 'Strain stopped answering for 1 second while it was doing nothing it had been asked to, so HarnessDesk stopped it.')
  assert.ok(events.some((event) => event.type === 'extension/log' && event.level === 'error' && /stopped answering/.test(event.message)))
  await until(() => strain()?.state.type === 'active')
  assert.notEqual(await call('pid'), before)
})

test('a process that goes silent each time it starts runs out of restarts, however long each silence lasts', async (t) => {
  // Each silence outlasts a healthy run, but the process was healthy only until it went silent.
  const { strain, call } = await setup(t, { heartbeatMs: 100, missedHeartbeats: 15 }, { healthyRunMs: 1_000 })
  for (let stop = 1; stop <= 4; stop += 1) {
    await until(() => strain()?.state.type === 'active', 10_000)
    const before = strain()?.lastStop?.at
    assert.equal(await call('wander'), 'later')
    await until(() => strain()?.state.type === 'failed' || (strain()?.lastStop !== undefined && strain()?.lastStop?.at !== before), 10_000)
    if (strain()?.state.type === 'failed') break
  }
  await until(() => strain()?.state.type === 'failed', 20_000)
  const state = strain()?.state
  assert.match(state?.type === 'failed' ? state.message : '', /^Strain stopped answering for 2 seconds .* It happened again after it was restarted, so it waits for you\./)
})

test('a run that lasted clears the limit stops before it, however it ended', async (t) => {
  const { strain, call } = await setup(t, { heartbeatMs: 100, missedHeartbeats: 15 }, { healthyRunMs: 1_000 })
  const silence = async () => {
    await until(() => strain()?.state.type === 'active', 10_000)
    const before = strain()?.lastStop?.at
    assert.equal(await call('wander'), 'later')
    await until(() => strain()?.state.type === 'failed' || (strain()?.lastStop !== undefined && strain()?.lastStop?.at !== before), 10_000)
  }
  await silence()
  await silence()
  // A run that lasts, then an ordinary crash: a fresh start for both counts.
  await until(() => strain()?.state.type === 'active', 10_000)
  const pid = await call('pid')
  await new Promise((resolve) => setTimeout(resolve, 1_300))
  assert.equal(await call('pid'), pid)
  assert.equal(await call('quit'), 'quitting')
  for (let tries = 0; ; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const now = strain()?.state.type === 'active' ? await call('pid') : ''
    if (/^\d+$/.test(now) && now !== pid) break
    assert.ok(tries < 100, 'it comes back after the crash')
  }
  await silence()
  await silence()
  await until(() => strain()?.state.type === 'active', 10_000)
  assert.equal(strain()?.state.type, 'active', 'two limit stops after a run that lasted are two, not four')
})

test('the process’s own report of its memory counts once, so one high reading and a busy loop do not stop it', async (t) => {
  const { strain, call } = await setup(t, { memoryBytes: 512 * 2 ** 20, heartbeatMs: 100, missedHeartbeats: 100 }, { readResident: null })
  const pid = await call('pid')
  assert.equal(await call('spike'), 'spiked')
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.equal(strain()?.lastStop, undefined, 'one high reading is one reading')
  assert.equal(await call('pid'), pid)
  // Two fresh high readings are two, and stop it.
  assert.equal(await call('swell'), 'swelling')
  await until(() => strain()?.lastStop !== undefined)
  assert.equal(strain()?.lastStop?.cause, 'memory')
})

test('a long call, a long job and a plugin that is slow but answers are left running', async (t) => {
  // A second of silence would stop it; each of these is longer than that.
  const { board, strain, call, startJob } = await setup(t, { heartbeatMs: 100, missedHeartbeats: 10 })
  const pid = await call('pid')
  assert.equal(await call('crunch', { ms: 2_000 }), 'crunched', 'a call that holds the process explains its silence')
  const job = await board.settled(await startJob('crunch', { ms: 2_000 }))
  assert.equal(job.state, 'succeeded', job.error ?? 'the job failed')
  assert.equal(await call('pulse', { ms: 2_000 }), 'pulsing')
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  assert.equal(strain()?.lastStop, undefined, 'none of them was stopped')
  assert.equal(await call('pid'), pid, 'the same process ran all three')
})

test('no limits applies none: the heap keeps the runtime’s own limit', async (t) => {
  const { call } = await setup(t, null)
  assert.ok(Number(await call('heap')) > 512 * 2 ** 20)
})
