import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId, type PluginJob } from '@harnessdesk/protocol'

import {
  ArtifactStore,
  ExtensionKernel,
  JOB_PROJECT_MOVED,
  JobBoard,
  PermissionDenied,
  PluginWorkHost,
  RESTARTED_WHILE_QUEUED,
  RESTARTED_WHILE_RUNNING,
  type HarnessContext,
  type JobHandle,
  type PluginRef,
} from '../src/index.js'

/**
 * Plugin jobs and artifacts: the host's board and store, the policy between
 * them and a plugin, and the plugin API through the real kernel.
 */

type Cleanup = (fn: () => Promise<unknown>) => void
const cleanups = new WeakMap<object, Cleanup>()

/** Cleanup in reverse order of setup: a board or a kernel goes before the folder it writes to. */
const later = (t: { after(fn: () => Promise<void>): void }): Cleanup => {
  let defer = cleanups.get(t)
  if (!defer) {
    const stack: (() => Promise<unknown>)[] = []
    t.after(async () => { for (const fn of stack.reverse()) await fn() })
    defer = (fn) => { stack.push(fn) }
    cleanups.set(t, defer)
  }
  return defer
}

const temporary = async (t: { after(fn: () => Promise<void>): void }, prefix: string): Promise<string> => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  later(t)(() => rm(folder, { recursive: true, force: true }))
  return folder
}

const until = async (check: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const readFileSyncOr = (path: string): string => { try { return readFileSync(path, 'utf8').trim() } catch { return '' } }

const reader: PluginRef = { id: 'acme.render', permissions: { workspace: { read: true, write: false }, shell: false, network: { hosts: [] }, agents: { invoke: false }, ui: { contribute: false } } as never }
const blind: PluginRef = { ...reader, permissions: { ...reader.permissions, workspace: { read: false, write: false } } as never }
const other: PluginRef = { ...reader, id: 'acme.other' }

// ------------------------------------------------------------------- the board

test('a job answers at once, runs in the background, and records how it went', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const changes: PluginJob[] = []
  const board = new JobBoard({ directory, onChange: (job) => changes.push(job) })
  await board.load()
  let finish: (() => void) | undefined
  board.setRunner(async ({ job, workDir }) => {
    board.progress(job.id, { fraction: 0.5, message: 'Halfway' })
    board.log(job.id, 'compiling')
    await writeFile(join(workDir, 'scratch.txt'), 'x')
    await new Promise<void>((resolve) => { finish = resolve })
    return { frames: 120 }
  })
  const started = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', input: { scene: 1 }, startedBy: 'agent', scope: { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: directory } })
  assert.notEqual(started.state, 'succeeded', 'start answers before the work is done')
  await until(() => board.get(started.id)?.progress?.fraction === 0.5)
  assert.equal(board.get(started.id)?.state, 'running')
  assert.deepEqual(board.get(started.id)?.conversation, { runtime: 'fixture', sessionId: 's1' })
  // Finished once the work is waiting to be: its progress arrives before it gets there.
  await until(() => finish !== undefined)
  finish!()
  const done = await board.settled(started.id)
  assert.equal(done.state, 'succeeded')
  assert.deepEqual(done.result, { frames: 120 })
  assert.equal(done.progress?.fraction, 1)
  assert.ok(done.startedAt && done.endedAt && done.endedAt >= done.startedAt)
  assert.match((await board.readLog(started.id)).text, /compiling/)
  await assert.rejects(readdir(board.workDir(started.id)), 'the job’s own folder goes when it ends')
  assert.deepEqual([...new Set(changes.map((job) => job.state))], ['queued', 'running', 'succeeded'])
  await board.dispose()
})

test('stop aborts the job’s signal and records it cancelled, not failed', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory })
  await board.load()
  let aborted = false
  board.setRunner(({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
  }))
  const job = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await until(() => board.get(job.id)?.state === 'running')
  assert.equal(board.stop(job.id), true)
  assert.equal(aborted, true)
  const ended = await board.settled(job.id)
  assert.equal(ended.state, 'cancelled')
  assert.equal(board.stop(job.id), false, 'a job already over has nothing to stop')
  await board.dispose()
})

test('a failing job is failed with its reason, and a huge result is not kept', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory })
  await board.load()
  board.setRunner(async ({ input }) => {
    if ((input as { fail?: boolean }).fail) throw new Error('xcodebuild exited 65')
    return 'x'.repeat(70 * 1024)
  })
  const failing = board.start({ plugin: 'p', kind: 'k', title: 'K', input: { fail: true }, startedBy: 'agent' })
  const big = board.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  assert.equal((await board.settled(failing.id)).error, 'xcodebuild exited 65')
  assert.equal((await board.settled(failing.id)).state, 'failed')
  const kept = await board.settled(big.id)
  assert.equal(kept.state, 'succeeded')
  assert.equal(kept.result, undefined)
  assert.match(kept.error ?? '', /larger than 64 KB/)
  assert.throws(() => board.start({ plugin: 'p', kind: 'k', title: 'K', input: [1], startedBy: 'agent' }), /JSON object/)
  await board.dispose()
})

test('a plugin runs at most its limit at once; the rest wait their turn in order', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory, concurrency: 2 })
  await board.load()
  const releases = new Map<string, () => void>()
  let peak = 0
  let running = 0
  board.setRunner(({ job }) => new Promise((resolve) => {
    running++
    peak = Math.max(peak, running)
    releases.set(job.id, () => { running--; resolve(null) })
  }))
  const jobs = [1, 2, 3, 4].map(() => board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'agent' }))
  const elsewhere = board.start({ plugin: 'acme.other', kind: 'render', title: 'Render', startedBy: 'agent' })
  await until(() => releases.size === 3)
  assert.deepEqual(jobs.map((job) => board.get(job.id)?.state), ['running', 'running', 'queued', 'queued'])
  assert.equal(board.get(elsewhere.id)?.state, 'running', 'another plugin’s limit is its own')
  releases.get(jobs[0]!.id)!()
  await until(() => board.get(jobs[2]!.id)?.state === 'running')
  assert.equal(board.get(jobs[3]!.id)?.state, 'queued')
  assert.equal(board.stop(jobs[3]!.id), true, 'a queued job can be stopped before it starts')
  for (const job of [...jobs, elsewhere]) releases.get(job.id)?.()
  await Promise.all([...jobs, elsewhere].map((job) => board.settled(job.id)))
  assert.equal(board.get(jobs[3]!.id)?.state, 'cancelled')
  assert.equal(peak, 3, 'two of one plugin and one of the other, never more')
  await board.dispose()
})

test('a job stopped before it ran keeps nothing of its input', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory, concurrency: 1 })
  await board.load()
  let release: (() => void) | null = null
  board.setRunner(() => new Promise((resolve) => { release = () => resolve(null) }))
  const first = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', input: { take: 1 }, startedBy: 'agent' })
  await until(() => release !== null)
  const waiting = Array.from({ length: 20 }, (_, take) =>
    board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', input: { take, notes: 'x'.repeat(1000) }, startedBy: 'agent' }))
  assert.equal(board.heldInputs, 21, 'the running job and the twenty waiting')
  for (const job of waiting) board.stop(job.id)
  assert.equal(board.forget(waiting.map((job) => job.id)), 20)
  assert.equal(board.heldInputs, 1, 'only the job that is running still holds its input')
  release!()
  await board.settled(first.id)
  assert.equal(board.heldInputs, 0)
  const last = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', input: { take: 2 }, startedBy: 'agent' })
  await until(() => board.get(last.id)?.state === 'running')
  board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', input: { take: 3 }, startedBy: 'agent' })
  await board.dispose()
  assert.equal(board.heldInputs, 1, 'a desk going away lets go of what was waiting at once')
  release!()
  await until(() => board.heldInputs === 0)
})

test('a job whose code ignores Stop keeps its slot until it returns: its plugin never runs more than its limit', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory, concurrency: 2 })
  await board.load()
  const returns = new Map<string, () => void>()
  let peak = 0
  let running = 0
  board.setRunner(({ job }) => new Promise((resolve) => {
    if (job.plugin === 'acme.render') peak = Math.max(peak, ++running)
    returns.set(job.id, () => { if (job.plugin === 'acme.render') running--; resolve(null) })
  }))
  const start = (plugin = 'acme.render') => board.start({ plugin, kind: 'render', title: 'Render', startedBy: 'person' })
  const [first, second, third] = [start(), start(), start()]
  await until(() => returns.has(first.id) && returns.has(second.id))
  assert.equal(board.stop(first.id), true)
  assert.equal(board.get(first.id)?.state, 'cancelled', 'recorded as stopped at once')
  // Long past any grace: the stopped job's code is still running, so its slot is still taken.
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(board.get(third.id)?.state, 'queued')
  const elsewhere = start('acme.other')
  await until(() => returns.has(elsewhere.id))
  assert.equal(board.get(elsewhere.id)?.state, 'running', 'another plugin is not held up')
  returns.get(first.id)!()
  await until(() => returns.has(third.id))
  assert.equal(peak, 2)
  for (const job of [second, third, elsewhere]) returns.get(job.id)!()
  await Promise.all([second, third, elsewhere].map((job) => board.settled(job.id)))
  await board.dispose()
})

test('a Clear that forgets a stopped job still hands its slot to the next one when its code returns', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory, concurrency: 1 })
  await board.load()
  const returns = new Map<string, () => void>()
  // Code that does not listen for Stop: it returns in its own time.
  board.setRunner(({ job }) => new Promise((resolve) => { returns.set(job.id, () => resolve(null)) }))
  const first = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  const next = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await until(() => returns.has(first.id))
  assert.equal(board.stop(first.id), true)
  assert.equal(board.get(next.id)?.state, 'queued', 'the stopped job’s code still holds the slot')
  assert.equal(board.forget([first.id]), 1)
  returns.get(first.id)!()
  await until(() => board.get(next.id)?.state === 'running')
  returns.get(next.id)!()
  assert.equal((await board.settled(next.id)).state, 'succeeded')
  await board.dispose()
})

test('a finished job the record no longer keeps is told to the listener, as a Clear is', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const forgotten: string[] = []
  let clock = 1_000
  const board = new JobBoard({ directory, keepFinished: 1, now: () => clock++, onForget: (jobs) => forgotten.push(...jobs.map((job) => job.id)) })
  await board.load()
  board.setRunner(async () => null)
  const older = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'agent', scope: { runtime: runtimeId('fixture'), sessionId: sessionId('a') } })
  await board.settled(older.id)
  const newer = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'agent', scope: { runtime: runtimeId('fixture'), sessionId: sessionId('b') } })
  await board.settled(newer.id)
  assert.equal(board.get(older.id), undefined)
  assert.deepEqual(forgotten, [older.id], 'the older conversation’s card can go with it')
  await board.dispose()
})

test('a record that cannot be written is reported, never left as an unhandled rejection, and written by the next change', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const unhandled: unknown[] = []
  const listen = (reason: unknown): void => { unhandled.push(reason) }
  process.on('unhandledRejection', listen)
  later(t)(async () => { process.off('unhandledRejection', listen) })
  const reported: string[] = []
  const board = new JobBoard({ directory, onError: (message) => reported.push(message) })
  await board.load()
  board.setRunner(async () => null)
  // A folder where the record goes: every write of it fails.
  await mkdir(join(directory, 'jobs.json', 'in-the-way'), { recursive: true })
  const first = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await board.settled(first.id)
  await until(() => reported.length > 0, 3000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
  assert.match(reported[0]!, /could not be written/)
  await rm(join(directory, 'jobs.json'), { recursive: true })
  const second = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await board.settled(second.id)
  await board.flush()
  const written = JSON.parse(await readFile(join(directory, 'jobs.json'), 'utf8')) as { jobs: { id: string }[] }
  assert.deepEqual(written.jobs.map((job) => job.id).sort(), [first.id, second.id].sort(), 'the whole record, the first job too')
  await board.dispose()
})

test('a forgotten job keeps no log: lines still on their way are dropped, and a log no job names goes at the next start', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory })
  await board.load()
  board.setRunner(async ({ job }) => {
    for (let index = 0; index < 300; index++) board.log(job.id, `line ${index}`)
    return null
  })
  const job = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await board.settled(job.id)
  assert.equal(board.forget([job.id]), 1)
  await board.flush()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(await readdir(join(directory, 'logs')), [], 'no line written after the Clear brings the log back')
  const kept = board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await board.settled(kept.id)
  await board.dispose()

  await writeFile(join(directory, 'logs', 'job_left_behind.log'), 'old lines\n')
  const next = new JobBoard({ directory })
  await next.load()
  assert.deepEqual(await readdir(join(directory, 'logs')), [`${kept.id}.log`])
  await next.dispose()
})

test('a jobs record that cannot be read is kept aside, and so are the logs it may name', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  await mkdir(join(directory, 'logs'), { recursive: true })
  await writeFile(join(directory, 'jobs.json'), 'not a record')
  await writeFile(join(directory, 'logs', 'job_from_before.log'), 'lines\n')
  const reported: string[] = []
  for (let start = 0; start < 2; start++) {
    const board = new JobBoard({ directory, onError: (message) => reported.push(message) })
    await board.load()
    board.setRunner(async () => null)
    await board.settled(board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' }).id)
    await board.dispose()
  }
  assert.match(reported[0]!, /could not be read; it was copied to/)
  const aside = (await readdir(directory)).filter((name) => name.startsWith('jobs.json.damaged-'))
  assert.equal(aside.length, 1)
  assert.equal(await readFile(join(directory, aside[0]!), 'utf8'), 'not a record')
  assert.ok((await readdir(join(directory, 'logs'))).includes('job_from_before.log'), 'the second start, over a good record, still keeps it')
})

test('a job in the record that cannot be read keeps the record aside and every log, and the rest of the record loads', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  await mkdir(join(directory, 'logs'), { recursive: true })
  const first = new JobBoard({ directory })
  await first.load()
  first.setRunner(async () => null)
  const kept = first.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  const damaged = first.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' })
  await Promise.all([first.settled(kept.id), first.settled(damaged.id)])
  await first.dispose()
  const record = JSON.parse(await readFile(join(directory, 'jobs.json'), 'utf8')) as { jobs: Record<string, unknown>[] }
  const original = JSON.stringify({ ...record, jobs: record.jobs.map((job) => job['id'] === damaged.id ? { ...job, title: null } : job) })
  await writeFile(join(directory, 'jobs.json'), original)
  await writeFile(join(directory, 'logs', `${damaged.id}.log`), 'damaged\n')

  const reported: string[] = []
  for (let start = 0; start < 2; start++) {
    const board = new JobBoard({ directory, onError: (message) => reported.push(message) })
    await board.load()
    assert.equal(board.get(kept.id)?.state, 'succeeded', 'the jobs that can be read load')
    assert.equal(board.get(damaged.id), undefined)
    await board.dispose()
  }
  assert.equal(reported.length, 1, 'kept aside once, then written back with what could be read')
  assert.match(reported[0]!, /could not be read; it was copied to/)
  const aside = (await readdir(directory)).filter((name) => name.startsWith('jobs.json.damaged-'))
  assert.equal(aside.length, 1)
  assert.equal(await readFile(join(directory, aside[0]!), 'utf8'), original, 'the record as it was')
  assert.ok((await readdir(join(directory, 'logs'))).includes(`${damaged.id}.log`), 'the log of the job that could not be read is kept')
})

test('a desk that restarts says the job was interrupted', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const first = new JobBoard({ directory, concurrency: 1 })
  await first.load()
  first.setRunner(() => new Promise(() => {}))
  const running = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  const queued = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  await until(() => first.get(running.id)?.state === 'running')
  await first.flush(true)
  // The process dies here: nothing settles the jobs or writes the record again.

  const second = new JobBoard({ directory })
  await second.load()
  assert.equal(second.get(running.id)?.state, 'interrupted')
  assert.equal(second.get(running.id)?.error, RESTARTED_WHILE_RUNNING)
  assert.equal(second.get(queued.id)?.state, 'interrupted')
  assert.equal(second.get(queued.id)?.error, RESTARTED_WHILE_QUEUED)
  const stored = JSON.parse(await readFile(join(directory, 'jobs.json'), 'utf8')) as { jobs: PluginJob[] }
  assert.ok(stored.jobs.every((job) => job.state === 'interrupted'), 'the record on disk says so too')
  await second.dispose()
})

test('a log is read from a byte and back to whole lines, so a reader’s next read starts where its last ended', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory })
  await board.load()
  let finish: (() => void) | undefined
  board.setRunner(async ({ job }) => {
    board.log(job.id, 'één')
    board.log(job.id, 'two')
    await new Promise<void>((resolve) => { finish = resolve })
    board.log(job.id, 'three')
    return null
  })
  const job = board.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  await until(() => finish !== undefined)
  const first = await board.readFor(job.id, 'agent', 4096)
  assert.deepEqual([first.text, first.since], ['één\ntwo\n', false])
  assert.equal(first.end, Buffer.byteLength('één\ntwo\n'), 'the end is counted in bytes, not characters')
  const none = await board.readFor(job.id, 'agent', 4096)
  assert.deepEqual([none.text, none.since], ['', true])
  finish!()
  await board.settled(job.id)
  assert.equal((await board.readFor(job.id, 'agent', 4096)).text, 'three\n')
  assert.equal((await board.readFor(job.id, 'someone else', 4096)).text, 'één\ntwo\nthree\n', 'each reader has its own place')
  assert.equal((await board.readFor(job.id, 'agent', 4096, true)).text, 'één\ntwo\nthree\n', 'and may ask for the whole end again')
  assert.equal((await board.readLog(job.id)).text, 'één\ntwo\nthree\n', 'a read with no reader moves nothing')
  // More than a read holds came since: the earliest is left out, at a line.
  const cut = await board.readLog(job.id, 9, 0)
  assert.deepEqual([cut.text, cut.truncated], ['three\n', true])
  await board.dispose()
})

test('a bounded wait answers with the record once the job ends, or as it is when the wait runs out', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const board = new JobBoard({ directory })
  await board.load()
  let finish: (() => void) | undefined
  board.setRunner(() => new Promise<null>((resolve) => { finish = () => resolve(null) }))
  const job = board.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  await until(() => finish !== undefined)
  const before = Date.now()
  assert.equal((await board.waitFor(job.id, 60)).state, 'running')
  assert.ok(Date.now() - before >= 50)
  const waiting = board.waitFor(job.id, 5_000)
  finish!()
  assert.equal((await waiting).state, 'succeeded')
  assert.equal((await board.waitFor(job.id, 5_000)).state, 'succeeded', 'an ended job answers at once')
  await board.dispose()
})

test('an agent is owed word of its job’s end until it is told, across a restart; a person’s or a plugin’s job is owed nothing', async (t) => {
  const directory = await temporary(t, 'hd-jobs-')
  const ends: [string, string | undefined][] = []
  const first = new JobBoard({ directory, onSettled: (job, by) => ends.push([job.id, by]) })
  await first.load()
  first.setRunner(() => new Promise(() => {}))
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1') }
  const told = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent', scope })
  const stopped = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent', scope })
  const left = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent', scope })
  const person = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'person', scope })
  const loose = first.start({ plugin: 'p', kind: 'k', title: 'K', startedBy: 'agent' })
  assert.equal(first.stop(told.id, 'Stopped by the agent.', 'agent'), true)
  assert.equal(first.stop(stopped.id), true)
  first.stop(person.id)
  first.stop(loose.id, 'Stopped by the plugin.', 'plugin')
  assert.deepEqual(ends, [[told.id, 'agent'], [stopped.id, 'person'], [person.id, 'person'], [loose.id, 'plugin']])
  assert.deepEqual(first.untold().map((job) => job.id), [told.id, stopped.id], 'only an agent’s job in a conversation')
  first.told([told.id])
  // Running before the desk dies: a job still making its folder would write
  // its start after the flush, over what the next desk records.
  await until(() => first.get(left.id)?.state === 'running')
  await first.flush(true)
  // The desk dies with one job running and one end untold.
  const second = new JobBoard({ directory })
  await second.load()
  assert.deepEqual(second.untold().map((job) => job.id).sort(), [stopped.id, left.id].sort(), 'what was owed, and the job the restart ended')
  second.told([stopped.id, left.id])
  await second.flush(true)
  const third = new JobBoard({ directory })
  await third.load()
  assert.deepEqual(third.untold(), [])
  await Promise.all([first.dispose(), second.dispose(), third.dispose()])
})

// ------------------------------------------------------------------- the store

test('artifacts are kept outside the checkout, by content, with their facts', async (t) => {
  const directory = await temporary(t, 'hd-artifacts-')
  const store = new ArtifactStore({ directory })
  const first = await store.put({ plugin: 'acme.render', project: '/work/app', job: 'job_1', name: 'shot.png', build: '42', commit: 'abc1234', source: { bytes: Buffer.from('png-bytes') } })
  assert.equal(first.kind, 'image')
  assert.equal(first.mimeType, 'image/png')
  assert.equal(first.size, 9)
  assert.match(first.sha256, /^[0-9a-f]{64}$/)
  assert.equal(first.reference, `artifact:${first.id}`)
  assert.deepEqual([first.build, first.commit, first.job], ['42', 'abc1234', 'job_1'])
  assert.deepEqual(first.retention, { keep: 10 })
  const again = await store.put({ plugin: 'acme.render', project: '/work/app', name: 'copy.png', source: { bytes: Buffer.from('png-bytes') } })
  const blobs = await readdir(join(directory, ArtifactStore.projectKey('/work/app'), 'blobs'))
  assert.deepEqual(blobs, [first.sha256], 'the same bytes are stored once')
  assert.equal(Buffer.from(await store.read(again.id, { offset: 4, length: 5 })).toString(), 'bytes')

  const reopened = new ArtifactStore({ directory })
  await reopened.load()
  assert.deepEqual(reopened.list({ plugin: 'acme.render' }).map((facts) => facts.id).sort(), [again.id, first.id].sort())
  assert.equal(reopened.get(first.id)?.name, 'shot.png')
})

test('retention keeps the newest N of a kind, or a number of days, and removes the bytes with the last record', async (t) => {
  const directory = await temporary(t, 'hd-artifacts-')
  let now = 1_000_000
  const store = new ArtifactStore({ directory, now: () => now })
  const kept = []
  for (let index = 0; index < 4; index++) {
    now += 1000
    kept.push(await store.put({ plugin: 'acme.render', project: '/p', name: `v${index}.mp4`, retention: { keep: 2 }, source: { bytes: Buffer.from(`video ${index}`) } }))
  }
  const audio = await store.put({ plugin: 'acme.render', project: '/p', name: 'a.mp3', retention: { days: 1 }, source: { bytes: Buffer.from('audio') } })
  const others = await store.put({ plugin: 'acme.other', project: '/p', name: 'v.mp4', retention: { keep: 1 }, source: { bytes: Buffer.from('theirs') } })
  assert.deepEqual(store.list({ plugin: 'acme.render', kind: 'video' }).map((facts) => facts.name), ['v3.mp4', 'v2.mp4'])
  assert.equal(store.get(others.id)?.name, 'v.mp4', 'another plugin’s artifacts are a group of their own')
  const blobs = join(directory, ArtifactStore.projectKey('/p'), 'blobs')
  assert.ok(!(await readdir(blobs)).includes(kept[0]!.sha256), 'a removed artifact’s bytes go with it')
  now += 2 * 24 * 60 * 60 * 1000
  assert.equal(await store.cleanup(), 1, 'the day-kept artifact expires at the next cleanup')
  assert.equal(store.get(audio.id), undefined)
  await assert.rejects(store.put({ plugin: 'p', name: 'x.bin', retention: { keep: 0 }, source: { bytes: Buffer.from('') } }), /Retention/)
})

test('retention keeps the one just put when several are kept in the same millisecond', async (t) => {
  const directory = await temporary(t, 'hd-artifacts-')
  const store = new ArtifactStore({ directory, now: () => 5_000 })
  for (let index = 0; index < 20; index++) {
    const put = await store.put({ plugin: 'acme.render', project: '/p', name: `v${index}.mp4`, retention: { keep: 1 }, source: { bytes: Buffer.from(`video ${index}`) } })
    assert.equal(store.get(put.id)?.name, `v${index}.mp4`, `put ${index} answers with an artifact that is still kept`)
  }
  assert.deepEqual(store.list({ plugin: 'acme.render' }).map((facts) => facts.name), ['v19.mp4'])
  const reopened = new ArtifactStore({ directory, now: () => 5_000 })
  await reopened.load()
  await reopened.put({ plugin: 'acme.render', project: '/p', name: 'v20.mp4', retention: { keep: 1 }, source: { bytes: Buffer.from('video 20') } })
  assert.deepEqual(reopened.list({ plugin: 'acme.render' }).map((facts) => facts.name), ['v20.mp4'], 'the order survives a restart')
})

test('a put racing a cleanup never leaves a record whose bytes were swept', async (t) => {
  const directory = await temporary(t, 'hd-artifacts-')
  const store = new ArtifactStore({ directory })
  const puts: Promise<unknown>[] = []
  for (let index = 0; index < 40; index++) {
    // Keep one: every put after the first removes another's record and sweeps the folder.
    puts.push(store.put({ plugin: 'acme.render', project: '/p', name: `v${index}.mp4`, retention: { keep: 1 }, source: { bytes: Buffer.from(`video ${index}`) } }))
    puts.push(store.cleanup())
  }
  await Promise.all(puts)
  const kept = store.list({ plugin: 'acme.render' })
  assert.equal(kept.length, 1)
  for (const facts of kept) assert.equal(Buffer.from(await store.read(facts.id)).toString().startsWith('video '), true, `${facts.name} can be read`)
  const blobs = (await readdir(join(directory, ArtifactStore.projectKey('/p'), 'blobs'))).filter((entry) => !entry.startsWith('.incoming-'))
  assert.deepEqual(blobs, kept.map((facts) => facts.sha256))
})

test('a record that cannot be read is kept aside, and nothing in its folder is swept', async (t) => {
  const directory = await temporary(t, 'hd-artifacts-')
  const folder = join(directory, ArtifactStore.projectKey('/p'))
  const sha = 'a'.repeat(64)
  await mkdir(join(folder, 'blobs'), { recursive: true })
  await writeFile(join(folder, 'blobs', sha), 'the only copy of a build')
  await writeFile(join(folder, 'artifacts.json'), '{"version":1,"artifacts":[{"id":"art_0123')
  // A missing record is still an empty project, swept as before.
  const empty = join(directory, ArtifactStore.projectKey('/q'))
  await mkdir(join(empty, 'blobs'), { recursive: true })
  await writeFile(join(empty, 'blobs', sha), 'left behind')

  const told: { folder: string; reason: string; saved?: string }[] = []
  const store = new ArtifactStore({ directory, onDamaged: (report) => told.push(report) })
  await store.cleanup()
  await store.put({ plugin: 'acme.render', project: '/p', name: 'next.mp4', retention: { keep: 1 }, source: { bytes: Buffer.from('next') } })
  await store.put({ plugin: 'acme.render', project: '/p', name: 'last.mp4', retention: { keep: 1 }, source: { bytes: Buffer.from('last') } })
  await store.cleanup()
  assert.equal(await readFile(join(folder, 'blobs', sha), 'utf8'), 'the only copy of a build')
  assert.equal(told.length, 1)
  assert.equal(told[0]!.folder, folder)
  assert.match(told[0]!.reason, /not whole/)
  assert.equal(await readFile(told[0]!.saved!, 'utf8'), '{"version":1,"artifacts":[{"id":"art_0123', 'the record is copied aside before a put writes over it')
  assert.deepEqual(await readdir(join(empty, 'blobs')), [])

  // The record a put wrote reads again, but the copy beside it keeps the folder unswept.
  const reopened = new ArtifactStore({ directory })
  await reopened.cleanup()
  assert.equal(await readFile(join(folder, 'blobs', sha), 'utf8'), 'the only copy of a build')
  assert.deepEqual(reopened.list({ project: '/p' }).map((facts) => facts.name), ['last.mp4'])
})

test('a record of jobs or artifacts that can be neither read nor copied is not written over', async (t) => {
  const directory = await temporary(t, 'hd-unkept-')
  const jobs = join(directory, 'jobs.json'), folder = join(directory, ArtifactStore.projectKey('/p')), artifacts = join(folder, 'artifacts.json')
  await mkdir(folder, { recursive: true })
  for (const file of [jobs, artifacts]) { await writeFile(file, '{"saved":true}'); await chmod(file, 0) }
  const reported: string[] = []
  const board = new JobBoard({ directory, onError: (message) => reported.push(message) })
  await board.load()
  board.setRunner(async () => null)
  await board.settled(board.start({ plugin: 'acme.render', kind: 'render', title: 'Render', startedBy: 'person' }).id)
  await board.dispose()
  const store = new ArtifactStore({ directory })
  await assert.rejects(store.put({ plugin: 'acme.render', project: '/p', name: 'next.mp4', source: { bytes: Buffer.from('next') } }), /could not be read or copied.*artifacts\.json, then start HarnessDesk again/)
  for (const file of [jobs, artifacts]) { await chmod(file, 0o600); assert.equal(await readFile(file, 'utf8'), '{"saved":true}') }
  assert.equal(reported.length, 1, 'said once')
  assert.match(reported[0]!, /left as it is.*jobs\.json/)
})

// ------------------------------------------------------- the policy between

const workHost = async (t: { after(fn: () => Promise<void>): void }) => {
  const state = await temporary(t, 'hd-work-')
  const project = await temporary(t, 'hd-project-')
  const board = new JobBoard({ directory: join(state, 'jobs') })
  const store = new ArtifactStore({ directory: join(state, 'artifacts') })
  await board.load()
  const work = new PluginWorkHost({
    board,
    store,
    describeKind: (plugin, kind) => plugin === 'acme.render' && kind === 'render' ? { title: 'Render a clip' } : null,
    commitOf: async () => 'abcdef1234567',
  })
  later(t)(() => board.dispose())
  return { board, store, work, project, state }
}

test('a plugin puts files from its job’s folder or, with workspace.read, from the project — nowhere else', async (t) => {
  const { board, work, project, state } = await workHost(t)
  const outside = await temporary(t, 'hd-outside-')
  await writeFile(join(project, 'notes.md'), '# notes')
  await writeFile(join(outside, 'secret.txt'), 'not yours')
  await symlink(join(outside, 'secret.txt'), join(project, 'link.txt'))
  let handle: { id: string; workDir: string } | undefined
  let release = (): void => {}
  board.setRunner(({ job, workDir }) => new Promise((resolve) => { handle = { id: job.id, workDir }; release = () => resolve(null) }))
  const job = await work.startJob(blind, { kind: 'render', startedBy: 'agent', scope: { workspaceRoot: project } })
  await until(() => handle !== undefined)
  await writeFile(join(handle!.workDir, 'clip.mp4'), 'mp4')

  const fromJob = await work.putArtifact(blind, { name: 'clip.mp4', path: 'clip.mp4', job: job.id })
  assert.equal(fromJob.kind, 'video')
  assert.equal(fromJob.commit, 'abcdef1234567')
  assert.equal(fromJob.project, project)
  await assert.rejects(work.putArtifact(blind, { name: 'notes.md', path: join(project, 'notes.md'), job: job.id }), /workspace\.read/,
    'without workspace.read the project is not the plugin’s to copy from')
  await assert.rejects(work.putArtifact(other, { name: 'notes.md', bytes: Buffer.from('x'), job: job.id }), /No job/,
    'a job is its own plugin’s: another plugin naming it is refused')
  assert.equal((await work.putArtifact(reader, { name: 'notes.md', path: join(project, 'notes.md') }, project, project)).kind, 'document')
  await assert.rejects(work.putArtifact(reader, { name: 's.txt', path: join(outside, 'secret.txt') }, project, project), /outside the project/)
  await assert.rejects(work.putArtifact(reader, { name: 's.txt', path: join(project, 'link.txt') }, project, project), /outside the project/,
    'a link inside the project that leads out is outside it')
  await assert.rejects(work.putArtifact(reader, { name: 'x', path: join(state, 'jobs', 'jobs.json') }, project, project), /outside the project/,
    'the desk’s own data is not a plugin’s to copy')
  await assert.rejects(work.putArtifact(reader, { name: 'x' }, project, project), /one of the two/)

  const status = await work.jobStatus(blind, job.id)
  assert.deepEqual(status.job.artifacts, [fromJob.reference])
  assert.equal(status.artifacts[0]?.sha256, fromJob.sha256)
  release()
  await board.settled(job.id)
  await assert.rejects(work.putArtifact(blind, { name: 'late.txt', bytes: Buffer.from('late'), job: job.id }), /has ended/)
})

test('a pipe is no file to put, and is refused without waiting for something to write to it', { skip: process.platform === 'win32', timeout: 10_000 }, async (t) => {
  const { work, project } = await workHost(t)
  const pipe = join(project, 'pipe')
  execFileSync('mkfifo', [pipe])
  // Were it waited for, this would let the open go and the file end.
  later(t)(async () => { execFileSync(process.execPath, ['-e', 'const fs = require("fs"); try { fs.closeSync(fs.openSync(process.argv[1], fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)) } catch {}', pipe]) })
  const put = work.putArtifact(reader, { name: 'x', path: pipe }, project, project)
  await assert.rejects(Promise.race([put, new Promise((_resolve, reject) => setTimeout(reject, 3000, new Error('still waiting')).unref())]), /is not a file/)
})

test('a file swapped for a link while it is being put is not what gets kept', async (t) => {
  const state = await temporary(t, 'hd-work-')
  const project = await temporary(t, 'hd-project-')
  const outside = await temporary(t, 'hd-outside-')
  await writeFile(join(outside, 'secret.txt'), 'not yours')
  const board = new JobBoard({ directory: join(state, 'jobs') })
  const store = new ArtifactStore({ directory: join(state, 'artifacts') })
  await board.load()
  later(t)(() => board.dispose())
  let swap = async (): Promise<void> => {}
  const work = new PluginWorkHost({
    board,
    store,
    describeKind: () => ({ title: 'Render a clip' }),
    // Runs after the path was checked and before the bytes are copied: the window a plugin's own program could use.
    commitOf: async () => { await swap(); return undefined },
  })
  let handle: { id: string; workDir: string } | undefined
  let release = (): void => {}
  board.setRunner(({ job, workDir }) => new Promise((resolve) => { handle = { id: job.id, workDir }; release = () => resolve(null) }))
  const job = await work.startJob(blind, { kind: 'render', startedBy: 'agent', scope: { workspaceRoot: project } })
  await until(() => handle !== undefined)
  const file = join(handle!.workDir, 'out.bin')
  await writeFile(file, 'the build')
  swap = async () => {
    await rm(file)
    await symlink(join(outside, 'secret.txt'), file)
  }
  const kept = await work.putArtifact(blind, { name: 'out.bin', path: 'out.bin', job: job.id })
  assert.equal(Buffer.from(await store.read(kept.id)).toString(), 'the build', 'the bytes are the ones that were checked')
  // A link already there when the put opens it is refused, not followed.
  swap = async () => {}
  await assert.rejects(work.putArtifact(blind, { name: 'out.bin', path: 'out.bin', job: job.id }), PermissionDenied)
  release()
  await board.settled(job.id)
})

test('a plugin lists and opens only its own artifacts, and reads only its own jobs', async (t) => {
  const { board, work } = await workHost(t)
  board.setRunner(async () => null)
  const mine = await work.putArtifact(reader, { name: 'a.png', bytes: Buffer.from('mine') })
  await work.putArtifact(other, { name: 'b.png', bytes: Buffer.from('theirs') })
  assert.deepEqual((await work.listArtifacts(reader)).map((facts) => facts.id), [mine.id])
  assert.equal(Buffer.from(await work.openArtifact(reader, mine.reference)).toString(), 'mine')
  await assert.rejects(work.openArtifact(other, mine.reference), /No artifact/, 'another plugin cannot read it, nor learn it exists')
  await assert.rejects(work.openArtifact(reader, 'artifact:../../etc'), /No artifact/)
  await assert.rejects(work.startJob(reader, { kind: 'export', startedBy: 'agent' }), /no job kind export/)
  const job = await work.startJob(reader, { kind: 'render', startedBy: 'agent' })
  await assert.rejects(work.jobStatus(other, job.id), /No job/)
  await assert.rejects(work.stopJob(other, job.id), /No job/)
  await board.settled(job.id)
})

// ------------------------------------------------------- through the kernel

test('ctx.jobs: an agent’s start tool answers with an id at once, and status gives references, never bytes', async (t) => {
  const { board, store } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  const work = new PluginWorkHost({
    board,
    store,
    describeKind: (plugin, kind) => kernel.definesJob(plugin, kind) ? { title: kernel.list('job').find((entry) => entry.name === kind)?.title ?? kind } : null,
  })
  kernel.setPluginWork(work)
  board.setRunner((run) => kernel.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  let release = (): void => {}
  const seen: { handle?: JobHandle; input?: unknown } = {}
  await kernel.load({
    manifest: { id: 'acme.render', name: 'Render', proposedApi: ['jobs', 'artifacts'], permissions: { workspace: { read: false, write: false } } },
    plugin: {
      name: 'acme-render',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('render', {
          title: 'Render a clip',
          description: 'Renders the scene to an MP4.',
          inputSchema: { type: 'object', properties: { scene: { type: 'number' } } },
          async run(input, job) {
            seen.handle = job
            seen.input = input
            job.progress(0.25, 'Encoding')
            job.log('frame 1')
            await ctx.artifacts.put({ name: 'poster.png', bytes: Buffer.from('a poster') })
            await new Promise<void>((resolve) => { release = resolve })
            return { seconds: 12 }
          },
        })
      },
    },
  })
  const tools = kernel.list('tool')
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['job_status', 'job_stop', 'start_render'])
  assert.equal(kernel.list('job')[0]?.title, 'Render a clip')
  const start = tools.find((tool) => tool.name === 'start_render')!
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1') }
  const begun = Date.now()
  const answer = await kernel.invokeTool(start.id, { scene: 3 }, scope)
  assert.ok(Date.now() - begun < 1000, 'the tool did not wait for the job')
  assert.equal(answer.ok, true)
  const started = JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }
  assert.match(started.job, /^job_/)
  assert.equal(board.get(started.job)?.startedBy, 'agent')
  assert.deepEqual(board.get(started.job)?.conversation, { runtime: 'fixture', sessionId: 's1' })
  await until(() => (board.get(started.job)?.artifacts.length ?? 0) === 1)
  assert.deepEqual(seen.input, { scene: 3 })

  const status = await kernel.invokeTool(tools.find((tool) => tool.name === 'job_status')!.id, { job: started.job }, scope)
  assert.equal(status.ok, true)
  const body = status.ok && status.content[0]?.type === 'text' ? status.content[0].text : ''
  const read = JSON.parse(body) as { state: string; progress: { fraction: number }; log: string; artifacts: { reference: string; sha256: string }[] }
  assert.equal(read.state, 'running')
  assert.equal(read.progress.fraction, 0.25)
  assert.match(read.log, /frame 1/)
  assert.match(read.artifacts[0]!.reference, /^artifact:art_/)
  assert.equal(status.ok && status.content.length, 1, 'one text part: no image or file bytes')
  assert.ok(!body.includes(Buffer.from('a poster').toString('base64')) && !body.includes('a poster'), 'the artifact’s bytes are not in what the agent reads')

  release()
  const done = await board.settled(started.job)
  assert.equal(done.state, 'succeeded')
  assert.deepEqual(done.result, { seconds: 12 })

  await kernel.unload('acme.render')
  assert.equal(kernel.list('tool').length, 0, 'the start and status tools go with the plugin')
  assert.equal(kernel.definesJob('acme.render', 'render'), false)
})

test('ctx.jobs and ctx.artifacts go only to a plugin that names them; a job keeps what it made under jobs alone', async (t) => {
  const { board, store } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({
    board,
    store,
    describeKind: (plugin, kind) => kernel.definesJob(plugin, kind) ? { title: kind } : null,
  }))
  board.setRunner((run) => kernel.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  let plain: HarnessContext | undefined
  let jobsOnly: HarnessContext | undefined
  await kernel.load({ manifest: { id: 'acme.plain', name: 'Plain' }, plugin: { name: 'plain', apply(ctx: HarnessContext) { plain = ctx } } })
  await kernel.load({
    manifest: { id: 'acme.film', name: 'Film', proposedApi: ['jobs'] },
    plugin: {
      name: 'film',
      apply(ctx: HarnessContext) {
        jobsOnly = ctx
        ctx.jobs.define('cut', { title: 'Cut', run: async (_input, job) => (await job.artifacts.put({ name: 'cut.mp4', bytes: Buffer.from('frames') })).reference })
      },
    },
  })
  assert.throws(() => plain!.jobs, /ctx\.jobs is a proposed API\. Add "jobs" to proposedApi/)
  assert.throws(() => plain!.artifacts, /Add "artifacts" to proposedApi/)
  assert.throws(() => jobsOnly!.artifacts, /Add "artifacts" to proposedApi/)
  const job = await jobsOnly!.jobs.start('cut')
  const done = await board.settled(job.id)
  assert.equal(done.state, 'succeeded')
  assert.match(String(done.result), /^artifact:art_/)
  assert.equal(done.artifacts.length, 1)
  await kernel.unload('acme.film')
  assert.equal(kernel.definesJob('acme.film', 'cut'), false, 'its kinds go when it stops')
  assert.equal(kernel.list('job').length, 0)
})

test('ctx.jobs: stopping a job aborts the signal the plugin’s run holds', async (t) => {
  const { board, store } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Long' }) }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  let started = false
  let aborted = false
  let context: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'acme.long', name: 'Long', proposedApi: ['jobs'] },
    plugin: {
      name: 'acme-long',
      apply(ctx: HarnessContext) {
        context = ctx
        ctx.jobs.define('wait', {
          title: 'Wait',
          run: (_input, job) => new Promise((_, reject) => {
            started = true
            job.signal.addEventListener('abort', () => { aborted = true; reject(job.signal.reason) })
          }),
        })
      },
    },
  })
  const job = await context!.jobs.start('wait')
  assert.equal(job.startedBy, 'plugin')
  await until(() => started)
  assert.equal(await context!.jobs.stop(job.id), true)
  assert.equal(aborted, true)
  assert.equal((await board.settled(job.id)).state, 'cancelled')
  assert.deepEqual((await context!.jobs.list()).map((entry) => entry.id), [job.id])
})

test('ctx.jobs: a job’s Stop ends the program it is running, rather than leaving it to its timeout', async (t) => {
  const { board, store } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Build' }) }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  let started = false
  let answer: { exitCode: number; stderr: string } | undefined
  let context: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'acme.build', name: 'Build', proposedApi: ['jobs'], permissions: { shell: true } },
    plugin: {
      name: 'acme-build',
      inject: ['shell'],
      apply(ctx: HarnessContext) {
        context = ctx
        ctx.jobs.define('build', {
          title: 'Build',
          run: async () => {
            started = true
            answer = await ctx.shell.run(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 120_000 })
          },
        })
      },
    },
  })
  const job = await context!.jobs.start('build')
  await until(() => started)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const stopped = Date.now()
  assert.equal(await context!.jobs.stop(job.id), true)
  await until(() => answer !== undefined, 5000)
  assert.ok(Date.now() - stopped < 5000)
  assert.equal(answer!.exitCode, -1)
  assert.match(answer!.stderr, /was stopped with its job/)
})

test('ctx.jobs: a job’s Stop ends what its program started, not only the program', { skip: process.platform === 'win32' }, async (t) => {
  const { board, store, project } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Build' }) }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  const pidFile = join(project, 'sleep.pid')
  let answer: { exitCode: number; stderr: string } | undefined
  let context: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'acme.build', name: 'Build', proposedApi: ['jobs'], permissions: { shell: true } },
    plugin: {
      name: 'acme-build',
      inject: ['shell'],
      apply(ctx: HarnessContext) {
        context = ctx
        ctx.jobs.define('build', {
          title: 'Build',
          run: async () => {
            // A shell that starts the real work as its own child, as `sh -c "xcodebuild …"` does.
            answer = await ctx.shell.run('/bin/sh', ['-c', `sleep 60 & echo $! > '${pidFile}'; wait`], { timeoutMs: 120_000 })
          },
        })
      },
    },
  })
  const job = await context!.jobs.start('build')
  let pid = 0
  await until(() => {
    pid = Number(readFileSyncOr(pidFile))
    return pid > 0
  }, 5000)
  const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
  assert.equal(alive(), true)
  assert.equal(await context!.jobs.stop(job.id), true)
  await until(() => answer !== undefined, 5000)
  await until(() => !alive(), 5000)
  assert.equal(answer!.exitCode, -1)
  assert.match(answer!.stderr, /was stopped with its job/)
})

test('ctx.jobs: a program a job started and did not wait for ends with the job, and none is started after it', { skip: process.platform === 'win32' }, async (t) => {
  const { board, store, project } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Build' }) }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  const pidFile = join(project, 'left.pid')
  const mark = join(project, 'after.txt')
  const answers: { exitCode: number; stderr: string }[] = []
  let context: HarnessContext | undefined
  await kernel.load({
    manifest: { id: 'acme.build', name: 'Build', proposedApi: ['jobs'], permissions: { shell: true } },
    plugin: {
      name: 'acme-build',
      inject: ['shell'],
      apply(ctx: HarnessContext) {
        context = ctx
        ctx.jobs.define('build', {
          title: 'Build',
          run: async () => {
            void ctx.shell.run('/bin/sh', ['-c', `sleep 60 & echo $! > '${pidFile}'; wait`], { timeoutMs: 120_000 })
              .then((left) => { answers.push(left); return ctx.shell.run('/usr/bin/touch', [mark]) })
              .then((after) => { answers.push(after) })
            await until(() => Number(readFileSyncOr(pidFile)) > 0, 5000)
          },
        })
      },
    },
  })
  const job = await context!.jobs.start('build')
  assert.equal((await board.settled(job.id)).state, 'succeeded')
  const pid = Number(readFileSyncOr(pidFile))
  const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
  await until(() => !alive() && answers.length === 2, 5000)
  assert.deepEqual(answers.map((one) => one.exitCode), [-1, -1])
  for (const one of answers) assert.match(one.stderr, /was stopped with its job/)
  assert.equal(existsSync(mark), false)
})

test('ctx.jobs: a job that waited its turn runs in the project it was started in, or fails rather than run in another', async (t) => {
  const { board, store, project } = await workHost(t)
  const elsewhere = await temporary(t, 'hd-elsewhere-')
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Build' }) }))
  // The open project, as the host admits a scope with no conversation: it can change while a job waits.
  let open = project
  kernel.setShellWorkspaceResolver(async () => ({ root: open, enterCheckout: false }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  const ran: string[] = []
  await kernel.load({
    manifest: { id: 'acme.build', name: 'Build', proposedApi: ['jobs'] },
    plugin: {
      name: 'acme-build',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('build', { title: 'Build', run: async (_input, job) => { ran.push(job.id); return null } })
      },
    },
  })
  const there = board.start({ plugin: 'acme.build', kind: 'build', title: 'Build', startedBy: 'person', scope: { workspaceRoot: project } })
  assert.equal((await board.settled(there.id)).state, 'succeeded')
  open = elsewhere
  const moved = board.start({ plugin: 'acme.build', kind: 'build', title: 'Build', startedBy: 'person', scope: { workspaceRoot: project } })
  const ended = await board.settled(moved.id)
  assert.equal(ended.state, 'failed')
  assert.equal(ended.error, JOB_PROJECT_MOVED)
  assert.deepEqual(ran, [there.id], 'its code never ran in the other project')
})

test('ctx.jobs: a job puts a project file only from where its plugin reads, which a subfolder opened in a larger checkout narrows', async (t) => {
  const { board, store, project } = await workHost(t)
  const app = join(project, 'app')
  await mkdir(app)
  await writeFile(join(project, 'above.txt'), 'the checkout above the folder opened')
  await writeFile(join(app, 'notes.md'), '# app')
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: () => ({ title: 'Collect' }) }))
  // Opened at a subfolder: a run is admitted to the repository, and reads stay in the subfolder.
  kernel.setWorkspace({ root: app, branch: 'main', admitted: [project] })
  kernel.setShellWorkspaceResolver(async () => ({ root: project, enterCheckout: false }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  const outcomes: Record<string, string> = {}
  const attempt = async (label: string, body: () => Promise<unknown>): Promise<void> => {
    try { await body(); outcomes[label] = 'kept' } catch (error) { outcomes[label] = error instanceof Error ? error.message : String(error) }
  }
  await kernel.load({
    manifest: { id: 'acme.collect', name: 'Collect', proposedApi: ['jobs', 'artifacts'], permissions: { workspace: { read: true, write: false } } },
    plugin: {
      name: 'acme-collect',
      inject: ['fs'],
      apply(ctx: HarnessContext) {
        ctx.jobs.define('collect', {
          title: 'Collect',
          run: async (_input, job) => {
            await attempt('fs', () => ctx.fs.read(join(project, 'above.txt')))
            await attempt('job', () => job.artifacts.put({ name: 'above.txt', path: join(project, 'above.txt') }))
            await attempt('ctx', () => ctx.artifacts.put({ name: 'above.txt', path: join(project, 'above.txt') }))
            await attempt('app', () => job.artifacts.put({ name: 'notes.md', path: join(app, 'notes.md') }))
            return null
          },
        })
      },
    },
  })
  const job = board.start({ plugin: 'acme.collect', kind: 'collect', title: 'Collect', startedBy: 'person', scope: { workspaceRoot: project } })
  const done = await board.settled(job.id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.equal(done.project, project, 'the job is the repository’s')
  assert.match(outcomes['fs'] ?? '', /outside/, 'ctx.fs reads only the folder opened')
  assert.match(outcomes['job'] ?? '', /outside the project/, 'nor does a put copy from above it')
  assert.match(outcomes['ctx'] ?? '', /outside the project/)
  assert.equal(outcomes['app'], 'kept', 'a file in the folder opened is put')
  assert.deepEqual(store.list({ plugin: 'acme.collect' }).map((facts) => facts.name), ['notes.md'])
})

test('ctx.jobs: a job its code starts belongs to the same conversation and project', async (t) => {
  const { board, store, project } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: (_plugin, kind) => ({ title: kind }) }))
  kernel.setShellWorkspaceResolver(async (scope) => scope.workspaceRoot === undefined ? undefined : { root: scope.workspaceRoot, enterCheckout: false })
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  let child: PluginJob | undefined
  await kernel.load({
    manifest: { id: 'acme.release', name: 'Release', proposedApi: ['jobs'] },
    plugin: {
      name: 'acme-release',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('notes', { title: 'Write the notes', run: async () => null })
        ctx.jobs.define('release', { title: 'Release', run: async () => { child = await ctx.jobs.start('notes'); return null } })
      },
    },
  })
  const parent = board.start({ plugin: 'acme.release', kind: 'release', title: 'Release', startedBy: 'agent', scope: { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project } })
  assert.equal((await board.settled(parent.id)).state, 'succeeded')
  assert.ok(child)
  assert.deepEqual(child.conversation, { runtime: 'fixture', sessionId: 's1' })
  assert.equal(child.project, project)
  assert.equal((await board.settled(child.id)).state, 'succeeded')
})

test('ctx.jobs: a job started outside any call names the open project and no conversation, and puts that project’s files', async (t) => {
  const { board, store, project } = await workHost(t)
  await writeFile(join(project, 'notes.md'), '# notes')
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  kernel.setPluginWork(new PluginWorkHost({ board, store, describeKind: (_plugin, kind) => ({ title: kind }) }))
  board.setRunner((run) => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  let jobs: HarnessContext['jobs'] | undefined
  await kernel.load({
    manifest: { id: 'acme.keep', name: 'Keep', proposedApi: ['jobs', 'artifacts'], permissions: { workspace: { read: true, write: false } } },
    plugin: {
      name: 'acme-keep',
      apply(ctx: HarnessContext) {
        jobs = ctx.jobs
        ctx.jobs.define('keep', {
          title: 'Keep the notes',
          run: async (_input, job) => (await job.artifacts.put({ name: 'notes.md', path: join(project, 'notes.md') })).name,
        })
      },
    },
  })
  // Nothing open: the job names no project, and the project's file is not its to put.
  const alone = await jobs!.start('keep')
  assert.equal(alone.project, undefined)
  assert.match((await board.settled(alone.id)).error ?? '', /outside the project/)

  // The host admits the open project for no conversation, as the desk does.
  kernel.setWorkspace({ root: project, branch: 'main' })
  kernel.setShellWorkspaceResolver(async (scope) => scope.runtime === undefined ? { root: project, enterCheckout: false } : undefined)
  const job = await jobs!.start('keep')
  assert.equal(job.project, project, 'the record names the project it was started in')
  assert.equal(job.conversation, undefined)
  assert.equal(job.startedBy, 'plugin')
  const done = await board.settled(job.id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.deepEqual(store.list({ plugin: 'acme.keep' }).map((facts) => facts.project), [project])
})

test('ctx.jobs refuses before the host is there, and refuses a kind with a bad name', async (t) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  let context: HarnessContext | undefined
  await kernel.load({ manifest: { id: 'acme.early', name: 'Early', proposedApi: ['jobs', 'artifacts'] }, plugin: { name: 'early', apply(ctx: HarnessContext) { context = ctx } } })
  assert.throws(() => context!.jobs.define('Render Clip', { title: 'X', run: () => null }), /lowercase name/)
  assert.throws(() => context!.jobs.start('render'), /need a running host/)
  assert.throws(() => context!.artifacts.put({ name: 'x', bytes: Buffer.from('x') }), /need a running host/)
})

test('a relative path in a job resolves inside its own folder, never above it', async (t) => {
  const { board, work } = await workHost(t)
  let handle: { id: string } | undefined
  let release = (): void => {}
  board.setRunner(({ job }) => new Promise((resolve) => { handle = { id: job.id }; release = () => resolve(null) }))
  const job = await work.startJob(blind, { kind: 'render', startedBy: 'agent' })
  await until(() => handle !== undefined)
  await assert.rejects(work.putArtifact(blind, { name: 'x', path: '../../jobs.json', job: job.id }), /workspace\.read|outside/)
  release()
  await board.settled(job.id)
})

const flowRequest = {
  plugin: 'acme', kind: 'archive', title: 'Archive', startedBy: 'flow', scope: { workspaceRoot: '/repo' },
  flow: { run: 'run', operation: 'run:1:archive:1', card: 1, role: 'archive', kind: 'job' },
} as const

test('Flow reservations persist once before launch and survive retention while the run waits', async t => {
  const directory = await temporary(t, 'hd-flow-job-')
  const board = new JobBoard({ directory, keepFinished: 1 })
  later(t)(() => board.dispose())
  await board.load()
  let calls = 0
  board.setRunner(async () => ++calls)
  const [first, duplicate] = await Promise.all([board.reserveFlow(flowRequest), board.reserveFlow(flowRequest)])
  assert.equal(first.job.id, duplicate.job.id)
  assert.equal(calls, 0)
  const record = () => JSON.parse(readFileSync(join(directory, 'jobs.json'), 'utf8')).jobs[0]
  assert.deepEqual(record().flow, flowRequest.flow)
  first.launch()
  duplicate.launch()
  assert.equal((await board.durableTerminal(first.job.id)).state, 'succeeded')
  assert.equal(record().state, 'succeeded')
  assert.equal(calls, 1)
  assert.equal(board.forget([first.job.id]), 0)
  const store = new ArtifactStore({ directory: join(directory, 'artifacts'), pinned: id => board.pinned(id) })
  const put = (job: string) => store.put({ plugin: 'acme', name: 'a', job, retention: { keep: 1 }, source: { bytes: Buffer.from(job) } })
  const artifact = await put(first.job.id)
  await new Promise(resolve => setTimeout(resolve, 5))
  await put('other')
  assert.ok(store.get(artifact.id))
  board.releaseFlow('run')
  await store.cleanup()
  assert.equal(store.get(artifact.id), undefined)
  assert.equal(board.forget([first.job.id]), 1)
})

test('Flow reservation refuses a failed write before any code can run', async t => {
  const directory = await temporary(t, 'hd-flow-job-')
  const board = new JobBoard({ directory })
  later(t)(() => board.dispose())
  await board.load()
  await mkdir(join(directory, 'jobs.json'))
  let calls = 0
  board.setRunner(async () => ++calls)
  await assert.rejects(board.reserveFlow(flowRequest))
  assert.equal(calls, 0)
  assert.equal(board.heldInputs, 0)
})

test('Flow terminal write failure rejects the durability barrier', async t => {
  const directory = await temporary(t, 'hd-flow-job-')
  const board = new JobBoard({ directory })
  later(t)(() => board.dispose())
  await board.load()
  board.setRunner(async () => 1)
  const held = await board.reserveFlow(flowRequest)
  await rm(join(directory, 'jobs.json'))
  await mkdir(join(directory, 'jobs.json'))
  held.launch()
  await assert.rejects(board.durableTerminal(held.job.id))
})

test('a restored Flow job keeps its operation and artifacts pinned until the waiting run ends', async t => {
  const directory = await temporary(t, 'hd-flow-restored-')
  const board = new JobBoard({ directory })
  await board.load()
  board.setRunner(async () => ({ ok: true }))
  const original = await board.reserveFlow(flowRequest)
  original.launch()
  await board.durableTerminal(original.job.id)
  await board.dispose()
  const restored = new JobBoard({ directory, keepFinished: 1 })
  later(t)(() => restored.dispose())
  await restored.load()
  let calls = 0
  restored.setRunner(async () => ++calls)
  const again = await restored.reserveFlow(flowRequest)
  again.launch()
  assert.equal(again.job.id, original.job.id)
  assert.equal(calls, 0)
  assert.ok(restored.pinned(original.job.id))
  const other = restored.start({ plugin: 'acme', kind: 'archive', title: 'Other', startedBy: 'person' })
  await restored.settled(other.id)
  assert.equal((await restored.lookupFlow(flowRequest.flow.operation))?.id, original.job.id)
  restored.releaseFlow('run')
  assert.equal(restored.pinned(original.job.id), false)
})

test('a Flow job cannot start an undeclared child while ordinary plugin jobs still can', async t => {
  const { board, store } = await workHost(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  later(t)(() => kernel.dispose())
  let admission = 0
  const work = new PluginWorkHost({ board, store, describeKind: () => { admission++; return { title: 'Child' } } })
  kernel.setPluginWork(work)
  board.setRunner(run => kernel.runJob({ plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input,
    scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy }, run.signal))
  await kernel.load({
    manifest: { id: 'acme.flow', name: 'Archive', proposedApi: ['jobs'] },
    plugin: { name: 'archive', apply(ctx: HarnessContext) {
      ctx.jobs.define('archive', { title: 'Archive', run: async () => (await ctx.jobs.start('child')).id })
      ctx.jobs.define('child', { title: 'Child', run: async () => 'done' })
    } },
  })
  const held = await board.reserveFlow({ ...flowRequest, plugin: 'acme.flow' })
  held.launch()
  const terminal = await board.settled(held.job.id)
  assert.match(terminal.error ?? '', /declared Flow steps/)
  assert.equal(admission, 0)
  assert.equal(board.list().length, 1)
  const normal = board.start({ plugin: 'acme.flow', kind: 'archive', title: 'Archive', startedBy: 'plugin' })
  const child = (await board.settled(normal.id)).result
  assert.equal((await board.settled(String(child))).result, 'done')
})

test('malformed persisted Flow success cannot reach terminal reconciliation', async t => {
  const directory = await temporary(t, 'flow-malformed-')
  const job = { ...flowRequest, id: 'job_12345678', project: '/repo', state: 'succeeded', createdAt: 1, endedAt: 2, artifacts: [] }
  const changes = [{ endedAt: null }, { artifacts: ['wrong'] }, { result: 'é'.repeat(32769) }, { flow: null },
    { flow: { ...job.flow, card: 0 } }, { flow: { ...job.flow, kind: 'consent' } }]
  await writeFile(join(directory, 'jobs.json'), JSON.stringify({ jobs: changes.map((patch, i) => ({ ...job, ...patch, id: 'job_1234567' + i })) }))
  const board = new JobBoard({ directory })
  later(t)(() => board.dispose())
  await board.load()
  assert.equal(board.list().length, 0)
})

test('job kinds may guard Flow starts only with an action the provider declares', async t => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  let rejected = false
  await kernel.load({
    manifest: { id: 'acme.release', name: 'Release', proposedApi: ['jobs'],
      actions: [{ id: 'testing', sentence: 'Upload {build}', undoable: true }] },
    plugin: { name: 'release', apply(ctx: HarnessContext) {
      const spec = { title: 'Upload', flowAction: 'testing', run() {} }
      ctx.jobs.define('upload', spec)
      const invalid = { ...spec, flowAction: 'missing' }
      try { ctx.jobs.define('publish', invalid) } catch { rejected = true }
    } },
  })
  assert.equal(rejected, true)
  assert.equal(kernel.list('job')[0]?.flowAction, 'testing')
  assert.equal(kernel.list('job').length, 1)
})
