import assert from 'node:assert/strict'
import { mkdir, open, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { FlowStepEvent, FlowStepIdentity, PluginJob } from '@harnessdesk/protocol'
import type { HostContext } from '../src/methods/context.js'
import { PluginJobs } from '../src/plugin-jobs.js'
import { tempDir } from './scratch.js'
import { flushesFolders } from '../src/directory-sync.js'
import { ExecutionFiles, sourceDigest } from '../src/flow-execution.js'
import { executionOf } from '../src/flow-recovery.js'
import { agent, goalRig, validateFixtureProvider } from './fixtures/flow-goal-rig.js'
import { compileFlowPolicy, parseFlowPolicy } from '../src/flow-policy.js'

const source = `version: 2
name: Archive
roles:
  archive: { kind: job, job: { plugin: release, kind: archive, input: {} } }
seed: { role: archive, title: Archive }
rules: []
complete: { archive: [succeeded] }
`

async function setup(t: TestContext, patch: Partial<PluginJob> = {}) {
  const events: FlowStepEvent[] = []
  const counts = { launch: 0, cancel: 0, missing: false, fail: false, changed: false, launchError: false }
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validateRun: async () => { if (counts.changed) throw new Error('provider changed') },
    validate: validateFixtureProvider,
    reserve: async () => ({
      jobId: 'job_12345678', terminal: new Promise<PluginJob>(() => {}),
      launch() { counts.launch++; if (counts.launchError) throw new Error('provider disconnected') }, cancel() { counts.cancel++ },
    }),
    recorder: { async append(event: FlowStepEvent) { events.push(event); if (counts.fail) throw new Error('observer unavailable') } },
    async lookup(flow: FlowStepIdentity) {
      return counts.missing ? null : { id: 'job_12345678', plugin: 'release', kind: 'archive', project: '/repo', state: 'succeeded', flow,
        startedBy: 'flow', title: 'Archive', createdAt: 1, endedAt: 2, artifacts: [], ...patch }
    },
    release() {},
  } } })
  return { rig, counts, events }
}

test('restart replays the persisted events before the recovered terminal and never launches twice', async t => {
  const { rig, counts, events } = await setup(t)
  const run = await rig.start(source, [])
  events.length = 0
  const next = await rig.restart()
  await next.executions.resume()
  await next.executions.resume()
  assert.deepEqual(events.map(event => event.phase), ['prepared', 'started', 'terminal'])
  assert.equal(counts.launch, 1)
  assert.equal(next.executions.stored(run.id)?.state, 'settled')
})

test('missing job and uncertain reservation have separate inspection reasons', async t => {
  for (const missing of [true, false]) {
    const { rig, counts } = await setup(t)
    const run = await rig.start(source, [])
    const stored = rig.executions.stored(run.id)!
    if (!missing) await rig.files.save({ ...stored, steps: stored.steps!.slice(0, 1) })
    counts.missing = missing
    const next = await rig.restart()
    await next.executions.resume()
    const saved = next.executions.stored(run.id)!
    assert.equal(saved.state, 'stopped')
    assert.match(saved.reason!, missing ? /missing/i : /launch/i)
    assert.equal(counts.launch, 1)
  }
})

test('provider loss cancels synchronously and stays stopped after reload', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.start(source, [])
  const stopped = rig.flows.providerLost('release')
  assert.equal(counts.cancel, 1)
  await stopped
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'stopped')
  assert.equal(counts.launch, 1)
})

test('only the explicitly selected template depends on its provider, even with only Agent roles', async t => {
  const { rig } = await setup(t)
  const text = 'version: 2\nname: Write\nroles:\n  writer: { kind: agent, uses: writer }\nseed: { role: writer, title: Write }\nrules: []\n'
  const agents = [agent('writer', ['done'])]
  const copy = await rig.start(text, agents)
  const selected = await rig.flows.startGoal({ root: '/repo', sentence: 'Write', source: text, sourcePath: null,
    compiled: { ...rig.compile(text, agents), pluginSource: { root: '/repo', id: 'write', plugin: 'release', contributionId: 'write', revision: 1 },
      sourceProjectDigest: sourceDigest('project') },
    authorization: { sourceDigest: sourceDigest(text), commandDigest: sourceDigest(''), approvedAt: 1 } })
  await rig.flows.providerLost('release')
  assert.equal(rig.executions.stored(selected.id)?.state, 'stopped')
  assert.equal(rig.executions.stored(copy.id)?.state, 'running')
})

test('a damaged run keeps cleanup disabled even when its Goal is known', async t => {
  const { rig } = await setup(t)
  await mkdir(rig.files.dir, { recursive: true })
  await writeFile(join(rig.files.dir, 'broken.json'), JSON.stringify({ goal: 'known' }))
  const next = await rig.restart()
  assert.equal(next.flows.cleanupReady(), false)
  const jobs = new PluginJobs(() => assert.fail('unexpected job error'), { directory: tempDir('damaged-'), extensions: () => null, admit: async () => undefined })
  t.after(() => jobs.dispose())
  await jobs.start()
  if (next.flows.cleanupReady()) jobs.startCleanup()
  const put = (job: string) => jobs.store.put({ plugin: 'release', project: '/repo', job, name: 'one.zip',
    source: { bytes: Buffer.from(job) }, retention: { keep: 1 } })
  const original = await put('original')
  await put('unrelated')
  assert.ok(jobs.store.get(original.id))
})

test('a recovered terminal write failure stalls without advancing or sending again', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.start(source, [])
  const next = await rig.restart()
  next.files.failOnce = saved => saved.steps?.at(-1)?.phase === 'terminal'
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'stalled')
  assert.equal(counts.launch, 1)
})

test('saved host journal rejects mismatched identities, duplicate phases and invalid ordering', async t => {
  const { rig } = await setup(t)
  const run = await rig.start(source, [])
  const saved = rig.executions.stored(run.id)!
  const [prepared, started] = saved.steps!
  for (const steps of [[prepared, prepared], [started, prepared], [prepared, { ...started, card: 99 }],
    [prepared, { ...started, role: 'other' }], [{ ...prepared, provider: {} }, started],
    [prepared, { ...started, consentId: 'wrong' }]]) {
    assert.throws(() => executionOf({ ...saved, steps }), /host step/)
  }
})

test('the parent links of new job and Flow directories are durable before admission', { skip: !flushesFolders() }, async t => {
  const { rig } = await setup(t)
  const run = await rig.start(source, [])
  const directory = tempDir('flow-link-')
  const handle = await open(directory, 'r')
  const prototype = Object.getPrototypeOf(handle) as FileHandle
  await handle.close()
  const original = prototype.sync
  const parent = (await stat(directory)).ino
  let synced = 0
  t.mock.method(prototype, 'sync', async function (this: FileHandle) {
    if ((await this.stat()).ino === parent) synced++
    return original.call(this)
  })
  const jobs = new PluginJobs(() => assert.fail('unexpected job error'), { directory, extensions: () => null, admit: async () => undefined })
  t.after(() => jobs.dispose())
  await jobs.start()
  assert.ok(synced > 0, 'jobs')
  synced = 0
  await new ExecutionFiles(join(directory, 'runs')).save(rig.executions.stored(run.id)!)
  assert.ok(synced > 0, 'runs')
})

test('provider replacement preserves confirmed job success but never orders its successor', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.start(source.replace('seed:', '  notes: { kind: agent, uses: writer }\nseed:')
    .replace('rules: []', 'rules: [{ on: archive, when: { every: [succeeded] }, then: { role: notes, title: Write notes } }]')
    .replace('complete: { archive: [succeeded] }', 'complete: { notes: [done] }'), [agent('writer', ['done'])])
  counts.changed = true
  const next = await rig.restart()
  await next.executions.resume()
  const saved = next.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.outcome, 'succeeded')
  assert.equal(rig.board(run.goal).intents[0]?.outcome, 'succeeded')
  assert.equal(rig.orderTexts.size, 0)
  assert.equal(counts.launch, 1)
})

test('recorder failure fences launch, leaves a durable prepared prefix and stalls explicitly', async t => {
  const { rig, counts } = await setup(t)
  counts.fail = true
  const run = await rig.start(source, [])
  assert.equal(rig.executions.stored(run.id)?.state, 'stalled')
  assert.equal(rig.executions.stored(run.id)?.steps?.at(-1)?.phase, 'prepared')
  assert.equal(counts.launch, 0)
})

test('a launch error cancels once and reports uncertainty without automatic retry', async t => {
  const { rig, counts } = await setup(t)
  counts.launchError = true
  const run = await rig.start(source, [])
  assert.equal(rig.executions.stored(run.id)?.state, 'stalled')
  assert.match(rig.executions.stored(run.id)?.reason ?? '', /launch.*inspect/i)
  assert.equal(counts.cancel, 1)
  await (await rig.restart()).executions.resume()
  assert.equal(counts.launch, 1)
})

test('Stop retains job artifacts through a delayed terminal save, then releases without advancing', async t => {
  const jobs = new PluginJobs(() => assert.fail('unexpected job error'), {
    directory: tempDir('flow-artifact-stop-'), extensions: () => null, admit: async () => undefined,
  })
  t.after(() => jobs.dispose())
  await jobs.start()
  jobs.startCleanup()
  const jobId = 'job_abcdef12'
  let resolve!: (job: PluginJob) => void
  const terminal = new Promise<PluginJob>(done => { resolve = done })
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate: validateFixtureProvider,
    reserve: async ({ identity }: { identity: FlowStepIdentity }) => {
      jobs.board.retainFlow(identity.run, jobId)
      return { jobId, launch() {}, cancel() {}, terminal }
    },
    release: (run: string) => jobs.board.releaseFlow(run),
    artifactFacts: (job: PluginJob) => jobs.flowArtifactFacts(job),
  } } })
  const run = await rig.start(source, [])
  const put = (job: string) => jobs.store.put({ plugin: 'release', project: '/repo', job, name: 'archive.zip',
    source: { bytes: Buffer.from(job) }, retention: { keep: 1 } })
  const first = await put(jobId)
  await rig.executions.stop(run.id)
  await put('next')
  await jobs.store.cleanup()
  assert.ok(jobs.store.get(first.id))
  resolve({ id: jobId, plugin: 'release', kind: 'archive', project: '/repo', state: 'cancelled', title: 'Archive',
    startedBy: 'flow', createdAt: 1, endedAt: 2, artifacts: [first.reference] })
  await terminal
  await rig.executions.idle()
  const saved = rig.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.artifactFacts?.[0]?.sha256, first.sha256)
  assert.equal(jobs.board.pinned(jobId), false)
  await jobs.store.cleanup()
  assert.equal(jobs.store.get(first.id), undefined)
})

test('a stopped run closes its outstanding job history on restart without advancing', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.start(source, [])
  await rig.executions.stop(run.id)
  const next = await rig.restart()
  await next.executions.resume()
  const saved = next.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.outcome, 'succeeded')
  assert.equal(rig.board(run.goal).intents[0]?.state, 'abandoned')
  assert.equal(counts.launch, 1)
})

test('provider loss while reserving records the later cancellation and releases pins', async t => {
  let enter!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { resume = resolve })
  let released = 0
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate: validateFixtureProvider,
    reserve: async () => {
      enter()
      await waiting
      return { jobId: 'job_abcdef12', launch() { assert.fail('launched') }, cancel() {},
        terminal: Promise.resolve({ id: 'job_abcdef12', state: 'cancelled', artifacts: [] }) }
    },
    release() { released++ },
  } } })
  const starting = rig.start(source, [])
  await entered
  const stopped = rig.flows.providerLost('release')
  resume()
  const run = await starting
  await stopped
  await rig.executions.idle()
  const saved = rig.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.outcome, 'cancelled')
  assert.equal(released, 1)
})

test('restart recovers an owed terminal on a stalled run without advancing', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.start(source, [])
  const first = await rig.restart()
  first.files.failOnce = saved => saved.steps?.at(-1)?.phase === 'terminal'
  await first.executions.resume()
  const second = await rig.restart()
  const saved = second.executions.stored(run.id)!
  assert.equal(saved.state, 'stalled')
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.outcome, 'succeeded')
  assert.equal(counts.launch, 1)
})

for (const changedAtRestore of [true, false]) test(`stalled selected sources revalidate before another answer (changed at restore=${changedAtRestore})`, async t => {
  const { rig, counts } = await setup(t)
  const text = 'version: 2\nname: Write\nroles:\n  writer: { kind: agent, uses: writer }\nseed: { role: writer, title: Write }\nrules: []\n'
  const run = await rig.flows.startGoal({ root: '/repo', sentence: 'Write', source: text, sourcePath: null,
    compiled: { ...rig.compile(text, [agent('writer', ['done'])]), pluginSource: { root: '/repo', id: 'write', plugin: 'release', contributionId: 'write', revision: 1 },
      sourceProjectDigest: sourceDigest('project') },
    authorization: { sourceDigest: sourceDigest(text), commandDigest: sourceDigest(''), approvedAt: 1 } })
  const saved = rig.executions.stored(run.id)!
  await rig.files.save({ ...saved, state: 'stalled', keptAnswer: { at: 1, seat: 'seat-1', card: 1, question: 'Which?', answer: 'First', canContinue: true, refusal: null } })
  counts.changed = changedAtRestore
  const next = await rig.restart()
  assert.equal(next.executions.stored(run.id)?.state, changedAtRestore ? 'stopped' : 'stalled')
  counts.changed = true
  await assert.rejects(next.flows.continueAnswer(run.id))
  assert.equal(next.executions.stored(run.id)?.state, 'stopped')
  assert.equal(rig.orderTexts.get('seat-1')?.length, 1)
})

for (const previous of [true, false]) test(`artifact cleanup stays paused for damaged job records (previous=${previous})`, async t => {
  const directory = tempDir('flow-board-damage-')
  const jobs = new PluginJobs(() => ({ logger: { warn() {} } }) as unknown as HostContext, { directory, extensions: () => null, admit: async () => undefined })
  t.after(() => jobs.dispose())
  await mkdir(join(directory, 'jobs'))
  await writeFile(join(directory, 'jobs', previous ? 'jobs.json.damaged-1' : 'jobs.json'), '{')
  await jobs.start()
  jobs.startCleanup()
  const put = (job: string) => jobs.store.put({ plugin: 'release', project: '/repo', job, name: 'one.zip',
    source: { bytes: Buffer.from(job) }, retention: { keep: 1 } })
  const saved = await put('before')
  await put('after')
  assert.ok(jobs.store.get(saved.id))
})

for (const [name, patch] of Object.entries({
  time: { endedAt: Number.NaN }, reference: { artifacts: ['wrong'] }, size: { result: 'é'.repeat(32769) },
  number: { result: { answer: Infinity } }, job: { id: 'bad' },
})) test(`invalid durable job ${name} cannot finish a Flow card`, async t => {
  const { rig, counts } = await setup(t, patch)
  const run = await rig.start(source, [])
  const next = await rig.restart()
  await next.executions.resume()
  const saved = next.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.steps?.some(event => event.phase === 'terminal'), false)
  assert.equal(counts.launch, 1)
})

for (const entry of ['supersede', 'again', 'direct'] as const) test(`a later firing via ${entry} cannot replace an active job controller`, async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.startTriggered(source, [], { again: 'archive' })
  await rig.flows.resumeTriggered(run.id)
  assert.equal(counts.launch, 1)
  const key = 'b'.repeat(64)
  const later = entry === 'again' ? rig.flows.againTriggered(run.id, key, [])
    : entry === 'supersede' ? rig.flows.supersedeTriggered(run.id, 'New head', 'round', key)
      : rig.flows.openRound(run.id, { role: 'archive', title: 'Archive' }, { key, evidence: [] })
  await assert.rejects(later, /inspect/i)
  assert.equal(counts.cancel, 1)
  await rig.executions.stop(run.id)
  const next = await rig.restart()
  await next.executions.resume()
  const saved = next.executions.stored(run.id)!
  assert.equal(saved.state, 'stopped')
  assert.equal(saved.rounds.length, 1)
  assert.equal(saved.steps?.find(event => event.phase === 'terminal')?.output.outcome, 'succeeded')
  assert.equal(counts.launch, 1)
  assert.equal(counts.cancel, 1)
  assert.equal(next.flows.cleanupReady(), true)
})

test('a failed supersession stop save stalls the host round without handing work to the later firing', async t => {
  const { rig, counts } = await setup(t)
  const run = await rig.startTriggered(source, [], { again: 'archive' })
  await rig.flows.resumeTriggered(run.id)
  rig.files.failOnce = saved => saved.state === 'stopped'
  await assert.rejects(rig.flows.supersedeTriggered(run.id, 'New head', 'round', 'b'.repeat(64)))
  const saved = rig.executions.stored(run.id)!
  assert.equal(saved.state, 'stalled')
  assert.equal(saved.rounds.length, 1)
  assert.equal(counts.cancel, 1)
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'stalled')
  assert.equal(counts.launch, 1)
})

test('a plugin Flow’s seat choice is recorded with the Run and survives a restart', async t => {
  const { rig } = await setup(t)
  const text = 'version: 2\nname: Write\nroles:\n  writer: { kind: agent, uses: writer }\nseed: { role: writer, title: Write }\nrules: []\n'
  const agents = [agent('writer', ['done'])]
  const seats = { writer: [{ runtime: 'fake', model: 'chosen', effort: 'high' }] }
  const parsed = parseFlowPolicy(text).document!
  const run = await rig.flows.startGoal({ root: '/repo', sentence: 'Write', source: text, sourcePath: null, overrides: seats,
    compiled: { ...compileFlowPolicy(parsed, agents, [], seats), pluginSource: { root: '/repo', id: 'write', plugin: 'release', contributionId: 'write', revision: 1 },
      sourceProjectDigest: sourceDigest('project') },
    authorization: { sourceDigest: sourceDigest(text), commandDigest: sourceDigest(''), approvedAt: 1 } })
  const next = await rig.restart()
  await next.executions.resume()
  const saved = next.executions.stored(run.id)!
  assert.deepEqual(saved.overrides, seats)
  assert.deepEqual(saved.compiled.bindings.map(one => one.seats), [seats.writer])
  assert.equal(saved.source, text)
})
