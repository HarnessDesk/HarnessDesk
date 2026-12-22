import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ArtifactStore, ExtensionKernel, type HarnessContext } from '@harnessdesk/cordis-host'
import {
  itemId,
  runtimeId,
  type ConsentRecordEntry,
  type RunRecordDelivered,
  type RunRecordEntry,
  type RunRecordJob,
  type RunRecordTurn,
  type SessionId,
  type TurnId,
} from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { DELIVERED_OWNER, DELIVER_FILES, DELIVERY_MAX_BYTES, DeliveryRegistry } from '../src/deliverables.js'
import type { GitRecordEntry } from '../src/git-gateway/record.js'
import type { HostContext } from '../src/methods/context.js'
import { PluginJobs } from '../src/plugin-jobs.js'
import { RunRecord } from '../src/run-record.js'
import { toolCeiling } from '../src/ceilings/tools.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A project's run record (`run-record.ts`) and the desk's `deliver_files`
 * tool (`deliverables.ts`): one turn of a scripted agent delivers a file and
 * changes others, and the record shows both for that turn; what the agent
 * names that is not a file in the project is refused, whole.
 */

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

/** A repository with one commit, a report to deliver and a source file the turn changes. */
const repository = (): { cwd: string; head: string } => {
  const cwd = realpathSync(tempDir('hd-run-record-project-'))
  git(cwd, 'init', '-q', '-b', 'main')
  mkdirSync(join(cwd, 'src'))
  writeFileSync(join(cwd, 'src', 'app.ts'), 'export const version = 1\n')
  git(cwd, 'add', '.')
  git(cwd, 'commit', '-q', '-m', 'Start')
  writeFileSync(join(cwd, 'report.md'), '# Release notes\n\nEverything that changed.\n')
  return { cwd, head: git(cwd, 'rev-parse', 'HEAD') }
}

const desk = async (t: TestContext, project: { cwd: string; head: string | null } = repository()) => {
  const { cwd, head } = project
  const runtime = new FakeRuntime({ capabilities: { pluginTools: true } })
  const quiet = new FakeRuntime({ id: runtimeId('fake-quiet'), name: 'Quiet' })
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  const stateDir = tempDir('hd-run-record-state-')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), extensions: kernel })
  host.register(runtime)
  host.register(quiet)
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()
  await host.call('workspace/open', { path: cwd })
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })
  const owner = { runtime: runtime.info.id, sessionId: created.id as SessionId }
  // The one registry every runtime is handed, as bootstrap builds it, around the kernel.
  const registry = new DeliveryRegistry(kernel, () => host.deliveries)
  const read = (query: Record<string, unknown> = {}) => host.call('runRecord/read', { root: cwd, ...query })
  return { cwd, head, runtime, quiet, kernel, host, owner, registry, read, stateDir }
}

const text = (result: { ok: boolean; content?: readonly { type: string; text?: string }[]; error?: string }): string =>
  result.ok ? String(result.content?.[0]?.text ?? '') : String(result.error)

test('one turn: the files it delivered and the files it changed are in the run record', async (t) => {
  const { cwd, head, runtime, quiet, host, owner, registry, read, stateDir } = await desk(t)

  // Offered by capability: the runtime whose sessions take the desk's tools sees it; the other does not.
  assert.equal(registry.list('tool', { runtime: runtime.info.id }).some((tool) => tool.id === DELIVER_FILES), true)
  assert.equal(registry.list('tool', { runtime: quiet.info.id }).some((tool) => tool.id === DELIVER_FILES), false)
  assert.equal(registry.list('tool', {}).some((tool) => tool.id === DELIVER_FILES), false)
  // Delivering copies a file into the desk's own store: a read seat may do it.
  assert.equal(toolCeiling(registry.list('tool', { runtime: runtime.info.id }).find((tool) => tool.id === DELIVER_FILES)!, undefined), 'read')

  await host.call('turn/send', { ...owner, input: [{ type: 'text', text: 'Write the release notes.' }] })
  const turnId = 'fake-turn-1' as TurnId
  await until(() => host.registry.get(owner.runtime, owner.sessionId)?.running.has(turnId) === true, 5_000, 'the turn to run')
  const scope = { ...owner, workspaceRoot: cwd, turnId }

  // The agent reports what it changed, as an agent does.
  writeFileSync(join(cwd, 'src', 'app.ts'), 'export const version = 2\n')
  runtime.emit({
    type: 'item/completed', sessionId: owner.sessionId, turnId,
    item: {
      id: itemId('fc-1'), type: 'fileChange', status: 'completed',
      changes: [
        { path: join(cwd, 'report.md'), kind: { type: 'add' }, diff: '' },
        { path: 'src/app.ts', kind: { type: 'update' }, diff: '-1\n+2' },
        { path: join(cwd, 'report.md'), kind: { type: 'update' }, diff: '' },
        { path: '/etc/hosts', kind: { type: 'update' }, diff: '' },
      ],
    },
  })
  runtime.emit({
    type: 'item/completed', sessionId: owner.sessionId, turnId,
    item: { id: itemId('fc-2'), type: 'fileChange', status: 'declined', changes: [{ path: 'src/never.ts', kind: { type: 'add' }, diff: '' }] },
  })

  // Refusals, each of the whole call: nothing is kept and nothing is recorded.
  writeFileSync(join(cwd, '..', `outside-${process.pid}.txt`), 'not the project\n')
  const outside = await registry.invokeTool(DELIVER_FILES, { files: [`../outside-${process.pid}.txt`] }, scope)
  assert.equal(outside.ok, false)
  assert.match(text(outside), /outside the project/)
  symlinkSync(join(cwd, '..', `outside-${process.pid}.txt`), join(cwd, 'looks-inside.txt'))
  const linked = await registry.invokeTool(DELIVER_FILES, { files: ['looks-inside.txt'] }, scope)
  assert.equal(linked.ok, false)
  assert.match(text(linked), /outside the project/)
  const missing = await registry.invokeTool(DELIVER_FILES, { files: ['report.md', 'missing.md'] }, scope)
  assert.equal(missing.ok, false)
  assert.match(text(missing), /No file at missing\.md/)
  const folder = await registry.invokeTool(DELIVER_FILES, { files: ['src'] }, scope)
  assert.match(text(folder), /is not a file/)
  if (process.platform !== 'win32') {
    // A named pipe is refused at once, rather than waiting for a writer that never comes.
    execFileSync('mkfifo', [join(cwd, 'pipe')])
    assert.match(text(await registry.invokeTool(DELIVER_FILES, { files: ['pipe'] }, scope)), /pipe is not a file/)
  }
  // A sparse file reads as large without taking the space, and the size is refused before anything is copied.
  writeFileSync(join(cwd, 'huge.bin'), '')
  truncateSync(join(cwd, 'huge.bin'), DELIVERY_MAX_BYTES + 1)
  const huge = await registry.invokeTool(DELIVER_FILES, { files: ['report.md', 'huge.bin'] }, scope)
  assert.match(text(huge), /more than 2 GB together/)
  for (const args of [{}, { files: [] }, { files: ['a\u0007b'] }, { files: ['report.md'], also: 1 }, { files: Array.from({ length: 21 }, (_, i) => `f${i}`) }]) {
    assert.equal((await registry.invokeTool(DELIVER_FILES, args, scope)).ok, false, JSON.stringify(args))
  }
  const noTurn = await registry.invokeTool(DELIVER_FILES, { files: ['report.md'] }, { ...owner, workspaceRoot: cwd })
  assert.match(text(noTurn), /from a running turn/)
  const otherTurn = await registry.invokeTool(DELIVER_FILES, { files: ['report.md'] }, { ...scope, turnId: 'fake-turn-9' as TurnId })
  assert.equal(otherTurn.ok, false, 'only the turn that is running delivers')
  assert.deepEqual((await read({ kinds: ['delivered'] })).entries, [], 'no refused call left a line')

  // The delivery, named twice by two spellings, is one file.
  const delivered = await registry.invokeTool(DELIVER_FILES, { files: ['report.md', join(cwd, 'report.md')] }, scope)
  assert.equal(delivered.ok, true, text(delivered))
  assert.match(text(delivered), /^Delivered one file: report\.md \(artifact:art_/)

  runtime.sessions.get(owner.sessionId)!.finish('Done.')
  await until(() => host.registry.get(owner.runtime, owner.sessionId)?.running.size === 0, 5_000, 'the turn to end')
  await host.runRecord.settled()
  let view = await read({ turnId })
  for (let i = 0; i < 100 && !view.entries.some((entry) => entry.kind === 'turn'); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await host.runRecord.settled()
    view = await read({ turnId })
  }

  assert.equal(view.project, cwd)
  assert.deepEqual(view.entries.map((entry) => entry.kind), ['turn', 'delivered'], 'newest first')
  const changed = view.entries[0] as RunRecordTurn
  assert.deepEqual(changed.turn, { runtime: String(owner.runtime), sessionId: String(owner.sessionId), turnId })
  assert.deepEqual(changed.changed, [
    { path: 'src/app.ts', change: 'update' },
    { path: 'report.md', change: 'add' },
  ], 'each file once, in the order last touched; a declined change is not a change')
  assert.equal(changed.outside, 1, 'a path outside the project is counted, never named')
  const files = view.entries[1] as RunRecordDelivered
  assert.equal(files.commit, head)
  assert.equal(files.files.length, 1)
  assert.equal(files.files[0]!.path, 'report.md')
  assert.match(files.files[0]!.artifact, /^artifact:art_[0-9a-f]{20}$/)
  assert.equal(files.files[0]!.size, Buffer.byteLength('# Release notes\n\nEverything that changed.\n'))
  assert.match(files.files[0]!.sha256, /^[0-9a-f]{64}$/)

  // Kept by the desk, by reference, under the desk's own owner rather than any plugin's: the bytes are the file's.
  const store = new ArtifactStore({ directory: join(stateDir, 'artifacts') })
  await store.load()
  const [kept, ...others] = store.list({ plugin: DELIVERED_OWNER })
  assert.equal(others.length, 0)
  assert.equal(kept!.reference, files.files[0]!.artifact)
  assert.equal(kept!.name, 'report.md')
  assert.equal(kept!.project, cwd)
  assert.equal(kept!.commit, head)
  assert.equal(Buffer.from(await store.read(kept!.id)).toString(), '# Release notes\n\nEverything that changed.\n')
  await assert.rejects(host.call('artifacts/read', { owner: DELIVERED_OWNER, reference: kept!.reference }), /No plugin/, 'no plugin reads it as its own')

  // The record reads the same from the command line's wire as from any checkout of the project, and refuses a folder no project holds.
  assert.deepEqual((await read()).entries.filter((entry) => entry.kind === 'delivered' || entry.kind === 'turn').length, 2)
  await assert.rejects(host.call('runRecord/read', { root: realpathSync(tempDir('hd-run-record-stray-')) }))
  await assert.rejects(host.call('runRecord/read', { root: cwd, limit: 0 }))
  await assert.rejects(host.call('runRecord/read', { root: cwd, project: '/elsewhere' } as never))
})

test('a conversation in a subfolder delivers and records its paths from that subfolder', async (t) => {
  const { cwd, runtime, host, registry, read } = await desk(t)
  writeFileSync(join(cwd, 'notes.md'), 'the project\'s notes\n')
  writeFileSync(join(cwd, 'src', 'notes.md'), 'the subfolder\'s notes\n')
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: join(cwd, 'src') } })
  const owner = { runtime: runtime.info.id, sessionId: created.id as SessionId }
  await host.call('turn/send', { ...owner, input: [{ type: 'text', text: 'Write the notes.' }] })
  const record = host.registry.get(owner.runtime, owner.sessionId)!
  await until(() => record.running.size === 1, 5_000, 'the turn to run')
  const turnId = [...record.running][0]! as TurnId
  const scope = { ...owner, workspaceRoot: cwd, turnId }

  const delivered = await registry.invokeTool(DELIVER_FILES, { files: ['notes.md'] }, scope)
  assert.match(text(delivered), /^Delivered one file: src\/notes\.md /, 'the subfolder\'s file, not the project\'s')
  runtime.emit({
    type: 'item/completed', sessionId: owner.sessionId, turnId,
    item: { id: itemId('fc-sub'), type: 'fileChange', status: 'completed', changes: [{ path: 'app.ts', kind: { type: 'update' }, diff: '' }] },
  })
  runtime.sessions.get(owner.sessionId)!.finish('Done.')
  await until(() => record.running.size === 0, 5_000, 'the turn to end')
  await host.runRecord.settled()
  let view = await read({ turnId })
  for (let i = 0; i < 100 && !view.entries.some((entry) => entry.kind === 'turn'); i++) {
    await new Promise((done) => setTimeout(done, 20))
    await host.runRecord.settled()
    view = await read({ turnId })
  }
  const turn = view.entries.find((entry) => entry.kind === 'turn') as RunRecordTurn | undefined
  assert.deepEqual(turn?.changed, [{ path: 'src/app.ts', change: 'update' }])
  assert.deepEqual((view.entries.find((entry) => entry.kind === 'delivered') as RunRecordDelivered).files.map((file) => file.path), ['src/notes.md'])
})

test('a conversation in a subfolder of a project with no Git repository keeps its turn in that project\'s record', async (t) => {
  const folder = realpathSync(tempDir('hd-run-record-plain-'))
  mkdirSync(join(folder, 'src'))
  writeFileSync(join(folder, 'src', 'notes.md'), 'the subfolder\'s notes\n')
  const { cwd, runtime, host, registry, read } = await desk(t, { cwd: folder, head: null })
  const created = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: join(cwd, 'src') } })
  const owner = { runtime: runtime.info.id, sessionId: created.id as SessionId }
  await host.call('turn/send', { ...owner, input: [{ type: 'text', text: 'Write the notes.' }] })
  const record = host.registry.get(owner.runtime, owner.sessionId)!
  await until(() => record.running.size === 1, 5_000, 'the turn to run')
  const turnId = [...record.running][0]! as TurnId

  const delivered = await registry.invokeTool(DELIVER_FILES, { files: ['notes.md'] }, { ...owner, workspaceRoot: cwd, turnId })
  assert.match(text(delivered), /^Delivered one file: src\/notes\.md /)
  runtime.emit({
    type: 'item/completed', sessionId: owner.sessionId, turnId,
    item: { id: itemId('fc-plain'), type: 'fileChange', status: 'completed', changes: [{ path: 'app.ts', kind: { type: 'add' }, diff: '' }] },
  })
  runtime.sessions.get(owner.sessionId)!.finish('Done.')
  await until(() => record.running.size === 0, 5_000, 'the turn to end')
  let view = await read({ turnId })
  for (let i = 0; i < 100 && !view.entries.some((entry) => entry.kind === 'turn'); i++) {
    await new Promise((done) => setTimeout(done, 20))
    await host.runRecord.settled()
    view = await read({ turnId })
  }
  // Both under the open project, read from its own folder: the turn's change and the turn's delivery.
  assert.deepEqual((view.entries.find((entry) => entry.kind === 'turn') as RunRecordTurn | undefined)?.changed, [{ path: 'src/app.ts', change: 'add' }])
  assert.deepEqual((view.entries.find((entry) => entry.kind === 'delivered') as RunRecordDelivered).files.map((file) => file.path), ['src/notes.md'])
})

test('a turn the quit cuts still puts the files it changed in the run record before the desk is gone', async (t) => {
  const { cwd, runtime, host, owner, stateDir } = await desk(t)
  await host.call('turn/send', { ...owner, input: [{ type: 'text', text: 'Change the app.' }] })
  const record = host.registry.get(owner.runtime, owner.sessionId)!
  await until(() => record.running.size === 1, 5_000, 'the turn to run')
  const turnId = [...record.running][0]! as TurnId
  runtime.emit({
    type: 'item/completed', sessionId: owner.sessionId, turnId,
    item: { id: itemId('fc-quit'), type: 'fileChange', status: 'completed', changes: [{ path: 'src/app.ts', kind: { type: 'update' }, diff: '' }] },
  })
  await until(() => record.session.turns.some((turn) => turn.items.some((item) => item.id === 'fc-quit')), 5_000, 'the change to be folded in')

  await host.dispose()
  const after = new RunRecord({ directory: join(stateDir, 'run-record'), consent: async () => [], published: async () => [] })
  const view = await after.read(cwd, { turnId })
  assert.deepEqual(view.entries.map((entry) => entry.kind === 'turn' ? entry.changed : entry.kind), [[{ path: 'src/app.ts', change: 'update' }]])
})

test('a plugin job ends in the run record with the commit it ran at and what it made', async (t) => {
  const { cwd, head, kernel, owner, read, host } = await desk(t)
  await kernel.load({
    manifest: { id: 'acme-builds', name: 'Builds', proposedApi: ['jobs', 'artifacts'] },
    plugin: {
      name: 'builds',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('build', {
          title: 'Build the app',
          async run(_input, job) {
            await job.artifacts.put({ name: 'app.zip', bytes: Buffer.from('zip bytes') })
            return { built: true }
          },
        })
      },
    },
  })
  const start = kernel.list('tool').find((tool) => tool.name === 'start_build')!
  const started = await kernel.invokeTool(start.id, {}, { ...owner, workspaceRoot: cwd })
  assert.equal(started.ok, true, text(started))
  let jobs: readonly RunRecordEntry[] = []
  for (let i = 0; i < 250 && jobs.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await host.runRecord.settled()
    jobs = (await read({ kinds: ['job'] })).entries
  }
  assert.equal(jobs.length, 1)
  const job = jobs[0] as RunRecordJob
  assert.equal(job.plugin, 'acme-builds')
  assert.equal(job.jobKind, 'build')
  assert.equal(job.state, 'succeeded')
  assert.equal(job.startedBy, 'agent')
  assert.equal(job.commit, head)
  assert.equal(job.artifacts.length, 1)
  assert.match(job.artifacts[0]!, /^artifact:art_/)
  assert.deepEqual(job.conversation, { runtime: String(owner.runtime), sessionId: String(owner.sessionId) })
})

test('a plugin job the quit ends is in the run record, with the commit it started at, before the desk is gone', async (t) => {
  const { cwd, head, kernel, owner, host, stateDir } = await desk(t)
  let entered!: () => void
  const running = new Promise<void>((resolve) => { entered = resolve })
  await kernel.load({
    manifest: { id: 'acme-watch', name: 'Watch', proposedApi: ['jobs'] },
    plugin: {
      name: 'watch',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('watch', {
          title: 'Watch the app',
          run: (_input, job) => new Promise((_resolve, reject) => {
            entered()
            job.signal.addEventListener('abort', () => reject(job.signal.reason))
          }),
        })
      },
    },
  })
  const start = kernel.list('tool').find((tool) => tool.name === 'start_watch')!
  const started = await kernel.invokeTool(start.id, {}, { ...owner, workspaceRoot: cwd })
  assert.equal(started.ok, true, text(started))
  await running
  // The quit comes while the commit the job started at may still be being read: the record waits for it either way.
  await host.dispose()
  const after = new RunRecord({ directory: join(stateDir, 'run-record'), consent: async () => [], published: async () => [] })
  const jobs = (await after.read(cwd, { kinds: ['job'] })).entries as RunRecordJob[]
  assert.deepEqual(jobs.map((job) => [job.jobKind, job.state, job.commit]), [['watch', 'interrupted', head]])
})

test('the quit waits for a job\'s run record line while the commit the job started at is still being read', async () => {
  const directory = realpathSync(tempDir('hd-run-record-jobs-'))
  let read!: (commit: string) => void
  const commit = new Promise<string>((resolve) => { read = resolve })
  let entered!: () => void
  const running = new Promise<void>((resolve) => { entered = resolve })
  const told: (readonly [string, string | null])[] = []
  const jobs = new PluginJobs(() => ({ logger: silent }) as unknown as HostContext, {
    directory,
    extensions: () => ({
      list: () => [],
      plugins: () => [],
      runJob: (_request, signal) => new Promise((_resolve, reject) => {
        entered()
        signal.addEventListener('abort', () => reject(signal.reason))
      }),
    }),
    admit: async () => undefined,
    commitOf: () => commit,
    record: (job, at) => { told.push([job.state, at] as const) },
  })
  await jobs.start()
  jobs.board.start({ plugin: 'acme-watch', kind: 'watch', title: 'Watch the app', scope: { workspaceRoot: directory }, startedBy: 'person' })
  await running
  const quit = jobs.dispose()
  setTimeout(() => read('0123456789abcdef0123456789abcdef01234567'), 50)
  await quit
  assert.deepEqual(told, [['interrupted', '0123456789abcdef0123456789abcdef01234567']])
})

test('the view joins the consent record and the git record, for this project only, and pages without losing a tie', async () => {
  const directory = tempDir('hd-run-record-unit-')
  const answer = (at: number, project: string | null, answer: ConsentRecordEntry['answer'] = 'yes'): ConsentRecordEntry => ({
    at, project, plugin: 'acme-release', action: 'upload-testing', sentence: 'Upload build 42 to testing', details: [],
    mode: 'ask', answer, by: 'person', runtime: 'fake', sessionId: 's1',
  })
  const row = (at: number, op: GitRecordEntry['op'], outcome: GitRecordEntry['outcome'], kind: 'person' | 'session' | 'outside' = 'session'): GitRecordEntry => ({
    id: `r${at}`, prev: null, op, repository: 'acme/notes', branch: 'main', at, outcome, approval: null,
    requester: kind === 'outside' ? { kind } : { kind, id: 'x', ...(kind === 'session' ? { conversation: { runtime: 'fake', sessionId: 's1' } } : {}) },
  })
  const record = new RunRecord({
    directory,
    projectOf: async (folder) => folder,
    consent: async () => [answer(10, '/work/notes'), answer(11, '/work/other'), answer(30, '/work/notes', 'no')],
    // Newest first, as the git record answers.
    published: async (project, limit) => project === '/work/notes' ? [
      row(50, 'push', 'intent'), row(40, 'observed', 'ok', 'outside'), row(30, 'pr.create', 'ok'), row(20, 'push', 'refused'), row(15, 'push', 'ok', 'person'),
    ].slice(0, limit) : [],
  })
  await record.delivered({ runtime: 'fake', sessionId: 's1', turnId: 't1' }, '/work/notes', null, [{ path: 'a\u0007.txt', artifact: 'artifact:art_00000000000000000000', size: 1, sha256: '0'.repeat(64) }])
  await record.delivered({ runtime: 'fake', sessionId: 's2', turnId: 't2' }, '/work/other', null, [])

  const view = await record.read('/work/notes', {})
  const kinds = view.entries.map((entry) => `${entry.kind}@${entry.kind === 'delivered' ? 'now' : entry.at}`)
  assert.deepEqual(kinds.slice(1), ['consent@30', 'publication@30', 'publication@15', 'consent@10'],
    'answers and outcomes that left the machine, for this project; no intent, refusal or outside observation')
  assert.equal(view.entries[0]!.kind, 'delivered', 'its own lines join in')
  assert.equal((view.entries[0] as RunRecordDelivered).files[0]!.path, 'a.txt', 'a delivered path is kept printable')
  assert.deepEqual(view.entries.find((entry) => entry.kind === 'publication' && entry.at === 15), {
    kind: 'publication', at: 15, op: 'push', repository: 'acme/notes', branch: 'main', outcome: 'ok', by: 'person', approval: null,
  })

  // Two entries share at 30: a page of one runs to two rather than split them, and the next page starts below them.
  const first = await record.read('/work/notes', { kinds: ['consent', 'publication'], limit: 1 })
  assert.deepEqual(first.entries.map((entry) => entry.at), [30, 30])
  assert.equal(first.more, true)
  const second = await record.read('/work/notes', { kinds: ['consent', 'publication'], limit: 1, before: 30 })
  assert.deepEqual(second.entries.map((entry) => entry.at), [15])
  assert.equal((await record.read('/work/notes', { sessionId: 's2' })).entries.length, 0, 'a filter narrows')
  assert.equal((await record.read('/work/other', {})).entries.filter((entry) => entry.kind === 'delivered').length, 1)
})

test('reading on through a long git record reaches its oldest publication, past rows that are not publications', async () => {
  // Newest first, as the git record answers: 4,500 rows written one a millisecond, every third an intent the record
  // leaves out. One merge's three rows share an id and straddle the first window's edge, with publications between.
  const rows: GitRecordEntry[] = []
  for (let at = 4_500; at >= 1; at--) {
    const merge = at === 2_501 || at === 2_400 || at === 2_399
    rows.push({
      id: merge ? 'merge-7' : `r${at}`, prev: `p${at}`, op: merge ? 'pr.merge' : 'push', repository: 'acme/notes', branch: 'main', at, approval: null,
      outcome: at === 2_501 ? 'observed-merged' : at === 2_400 ? 'unknown' : at % 3 === 0 || at === 2_399 ? 'intent' : 'ok',
      requester: { kind: 'person', id: 'x' },
    })
  }
  assert.equal(rows[1_999]!.at, 2_501, 'the first window ends on the merge\'s last row')
  const publications = rows.filter((row) => row.outcome !== 'intent').length
  const windows: number[] = []
  let written = 0
  const record = new RunRecord({
    directory: tempDir('hd-run-record-long-'),
    projectOf: async (folder) => folder,
    consent: async () => [],
    published: async (_project, limit) => {
      windows.push(limit)
      // Rows written between two reads come in at the top; the read carries on below where it was.
      const fresh: GitRecordEntry[] = Array.from({ length: written }, (_, i) => ({
        id: `n${i}`, prev: `n${i}`, op: 'push', repository: 'acme/notes', branch: 'main', at: 10_000 + i, outcome: 'ok', approval: null, requester: { kind: 'person', id: 'x' },
      }))
      written += 3
      return [...fresh.reverse(), ...rows].slice(0, limit)
    },
  })
  const seen: number[] = []
  let before: number | undefined = 5_000
  for (let pages = 0; pages < 20; pages++) {
    const page = await record.read('/work/notes', { kinds: ['publication'], limit: 500, before })
    seen.push(...page.entries.map((entry) => entry.at))
    if (!page.more) break
    before = page.entries[page.entries.length - 1]!.at
  }
  assert.equal(seen.length, publications, 'every publication, once')
  assert.equal(new Set(seen).size, publications)
  assert.ok(seen.includes(2_450) && seen.includes(2_400), 'including the ones between the merge\'s rows')
  assert.equal(seen[seen.length - 1], 1, 'down to the oldest')
  assert.equal(windows[0], 2_000, 'the git record is read a window at a time')
})
