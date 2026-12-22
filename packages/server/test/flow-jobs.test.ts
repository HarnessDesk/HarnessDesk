import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CapabilityContribution, FlowArtifactFact, FlowStepOutput, PluginJob } from '@harnessdesk/protocol'
import type { HostContext } from '../src/methods/context.js'
import { PluginJobs } from '../src/plugin-jobs.js'
import { executionOf } from '../src/flow-recovery.js'
import { tempDir } from './scratch.js'
import { agent, goalRig, validateFixtureProvider } from './fixtures/flow-goal-rig.js'
import { frozenStepInput, stepHandoff, type FlowJobRequest } from '../src/flow-host-steps.js'

import { until } from './fixtures/harness.js'

const source = `
version: 2
name: Archive
roles:
  archive: { kind: job, job: { plugin: release, kind: archive, input: {} } }
seed: { role: archive, title: Archive }
rules: []
complete: { archive: [succeeded] }
`

test('a Flow job has a host card, no seat, and observes an instant result after saving its association', async t => {
  let launches = 0
  const hostSteps = {
    validate: validateFixtureProvider,
    reserve: async () => ({
      jobId: 'job_12345678', cancel() {},
      launch() { launches++ },
      terminal: Promise.resolve({ id: 'job_12345678', state: 'succeeded', artifacts: [], result: { ok: true } }),
    }),
    release() {},
  }
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  const held = rig.executions.stored(run.id)!
  assert.equal(launches, 1)
  assert.deepEqual(held.steps?.map(step => step.phase), ['prepared', 'started', 'terminal'])
  assert.equal(held.end?.kind, 'complete')
  assert.equal(rig.seats.size, 0)
  assert.equal(rig.team.stateFor(run.goal).intents[0]?.hostStep, 'job')
  await assert.rejects(rig.team.intentAction(run.goal, 1, 'abandon'), /host/)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const validate = validateFixtureProvider
const pendingJob = () => {
  const result = deferred<PluginJob>()
  const calls = { launch: 0, cancel: 0 }
  const hostSteps = {
    validate, release() {},
    reserve: async () => ({
      jobId: 'job_12345678', terminal: result.promise,
      launch() { calls.launch++ }, cancel() { calls.cancel++ },
    }),
  }
  return { hostSteps, calls, end: (state: PluginJob['state']) => result.resolve({
    id: 'job_12345678', state, artifacts: ['artifact:partial'], plugin: 'release', kind: 'archive',
    title: 'Archive', startedBy: 'flow', createdAt: Date.now(), endedAt: Date.now(),
  }) }
}

test('a failed association write prevents launch even when the board has reserved the job', async t => {
  const { hostSteps, calls } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  rig.files.failOnce = run => run.steps?.at(-1)?.phase === 'started'
  const run = await rig.start(source, [])
  assert.equal(calls.launch, 0)
  assert.equal(calls.cancel, 1)
  assert.equal(rig.executions.stored(run.id)?.steps?.at(-1)?.phase, 'prepared')
  assert.equal(rig.executions.stored(run.id)?.state, 'stalled')
  await rig.executions.resume()
  assert.equal(calls.launch, 0)
})

test('Stop fences a late result while the job is running and closes its host card', async t => {
  const { hostSteps, calls, end } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source, [])
  assert.equal(calls.launch, 1)
  const stop = rig.executions.stop(run.id)
  assert.equal(calls.cancel, 1)
  end('succeeded')
  await stop
  await rig.executions.idle()
  assert.equal(rig.executions.stored(run.id)?.state, 'stopped')
  assert.equal(rig.team.stateFor(run.goal).intents[0]?.state, 'abandoned')
})

test('Stop during reservation never launches external work', async t => {
  const { hostSteps, calls } = pendingJob()
  const entered = deferred<string>()
  const gate = deferred<void>()
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async reserve(request: FlowJobRequest) {
      entered.resolve(request.identity.run)
      await gate.promise
      return hostSteps.reserve()
    },
  } } })
  const starting = rig.start(source, [])
  const stopping = rig.executions.stop(await entered.promise)
  gate.resolve()
  await Promise.all([starting, stopping])
  assert.equal(calls.launch, 0)
  assert.equal(calls.cancel, 1)
})

test('a failed job can open one diagnostic Agent without converting the job failure to success', async t => {
  const { hostSteps, end } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  const run = await rig.start(source.replace('seed:', '  diagnose: { kind: agent, uses: reviewer }\nseed:')
    .replace('rules: []', 'rules: [{ on: archive, when: { every: [failed] }, then: { role: diagnose, title: Diagnose } }]'),
  [agent('reviewer', ['done'])])
  end('failed')
  await until(() => rig.seats.size === 1)
  await rig.executions.idle()
  assert.match(rig.orderTexts.get('seat-1')![0]!, /artifact:partial/)
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  const held = rig.executions.stored(run.id)!
  assert.deepEqual(held.end, { kind: 'job', card: 1, outcome: 'failed' })
  const event = held.steps?.at(-1)
  assert.ok(event?.phase === 'terminal')
  assert.deepEqual(event.output.artifacts, ['artifact:partial'])
})

for (const changed of [false, true]) test(`dequeue revalidates the frozen project and provider (changed=${changed})`, async t => {
  const gate = deferred<void>()
  let enabled = true
  const roots: string[] = []
  const ctx = {
    push() {}, logger: { warn() {} },
    flowSteps: { validate: async (project: string) => {
      assert.equal(project, '/frozen')
      if (!enabled) throw new Error('Provider changed')
      return { plugin: 'release', version: '1', digest: 'pin' }
    } },
  } as unknown as HostContext
  const jobs = new PluginJobs(() => ctx, {
    directory: tempDir('hd-flow-jobs-'), concurrency: 1,
    admit: async () => '/current',
    extensions: () => ({
      plugins: () => [],
      list: () => [{ owner: 'release#1', kind: 'job', name: 'archive', title: 'Archive' } as CapabilityContribution],
      async runJob(request) {
        if (request.startedBy !== 'flow') return gate.promise
        assert.equal(jobs.flowWorkspace({ ...request.scope }), undefined)
        roots.push((await jobs.flowWorkspace(request.scope))!)
        return { ok: true }
      },
    }),
  })
  t.after(() => jobs.dispose())
  await jobs.start()
  jobs.board.start({ startedBy: 'person', plugin: 'release', kind: 'archive', title: 'Hold' })
  const held = await jobs.reserveFlow({
    project: '/frozen', input: {}, deadline: Date.now() + 10000, signal: new AbortController().signal, pins: {},
    identity: { run: 'run', role: 'build', card: 1, kind: 'job', operation: 'run:1:build:1' },
    role: { kind: 'job', id: 'build', job: { plugin: 'release', kind: 'archive', timeout: 10, input: {} } },
  })
  held.launch()
  assert.equal(jobs.board.get(held.jobId)?.state, 'queued')
  enabled = !changed
  gate.resolve()
  const job = await held.terminal
  assert.equal(job.state, changed ? 'cancelled' : 'succeeded')
  assert.equal(job.conversation, undefined)
  assert.deepEqual(roots, changed ? [] : ['/frozen'])
})

test('a restart reads the associated interrupted job and never submits it again', async t => {
  const { hostSteps, calls } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async lookup(identity: FlowJobRequest['identity']) {
      return { id: 'job_12345678', plugin: 'release', kind: 'archive', project: '/repo', state: 'interrupted', flow: identity,
        startedBy: 'flow', title: 'Archive', createdAt: 1, endedAt: 2, artifacts: [] }
    },
  } } })
  const run = await rig.start(source, [])
  const resumed = await rig.restart()
  await resumed.executions.resume()
  assert.deepEqual(resumed.executions.stored(run.id)?.end, { kind: 'job', card: 1, outcome: 'interrupted' })
  assert.equal(calls.launch, 1)
})

test('time spent queued counts toward expiry and no following job launches', async t => {
  const { hostSteps, calls, end } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async reserve() {
      const held = await hostSteps.reserve()
      return { ...held, cancel() { held.cancel(); end('cancelled') } }
    },
  } } })
  const run = await rig.start(source.replace('input: {}', 'input: {}, timeout: 1'), [])
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.equal(calls.cancel, 1)
  assert.deepEqual(rig.executions.stored(run.id)?.end, { kind: 'job', card: 1, outcome: 'expired' })
})

test('a deadline timer that rings before the clock reaches it still records an expiry', async t => {
  let behind = 0
  const now = () => Date.now() - behind
  const { hostSteps } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { now, hostSteps: { ...hostSteps,
    async reserve() {
      const ended = deferred<PluginJob>()
      return { jobId: 'job_12345678', terminal: ended.promise,
        // The clock is read a little behind the timer that was set by it.
        launch() { behind = 30 },
        cancel() { ended.resolve({ id: 'job_12345678', state: 'cancelled', artifacts: [], plugin: 'release', kind: 'archive',
          title: 'Archive', startedBy: 'flow', createdAt: now(), endedAt: now() }) } }
    },
  } } })
  const run = await rig.start(source.replace('input: {}', 'input: {}, timeout: 1'), [])
  await until(() => rig.executions.stored(run.id)?.state === 'stopped')
  assert.deepEqual(rig.executions.stored(run.id)?.end, { kind: 'job', card: 1, outcome: 'expired' })
})

test('the resolved job input is a deep frozen copy of its exact dependency result', async t => {
  const { hostSteps } = pendingJob()
  const seen: FlowJobRequest[] = []
  const result = { archive: { file: 'artifact:a' } }
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async reserve(request: FlowJobRequest) {
      seen.push(request)
      return { jobId: request.role.id === 'archive' ? 'job_12345678' : 'job_abcdef12', launch() {}, cancel() {},
        terminal: Promise.resolve({ id: request.role.id === 'archive' ? 'job_12345678' : 'job_abcdef12', state: 'succeeded', result, artifacts: [] }) }
    },
  } } })
  const run = await rig.start(source.replace('seed:', '  copy: { kind: job, job: { plugin: release, kind: copy, input: { ref: { $ref: steps.archive.result.archive } } } }\nseed:')
    .replace('rules: []', 'rules: [{ on: archive, when: { every: [succeeded] }, then: { role: copy, title: Copy } }]').replace('complete: { archive:', 'complete: { copy:'), [])
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  result.archive.file = 'artifact:b'
  const input = seen[1]!.input as { ref: unknown }
  assert.ok(Object.isFrozen(input) && Object.isFrozen(input.ref))
  assert.deepEqual(input, { ref: { file: 'artifact:a' } })
})

test('a successor Agent receives structured results and references from both predecessor jobs', async t => {
  const { hostSteps } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async reserve(request: FlowJobRequest) {
      const id = request.role.id
      return { jobId: id === 'archive' ? 'job_12345678' : 'job_abcdef12', launch() {}, cancel() {},
        terminal: Promise.resolve({ id: id === 'archive' ? 'job_12345678' : 'job_abcdef12', state: 'succeeded', result: { built: id }, artifacts: ['artifact:result_' + id] }) }
    },
  } } })
  await rig.start(source.replace('seed:', '  copy: { kind: job, job: { plugin: release, kind: copy, input: {} } }\n  notes: { kind: agent, uses: writer }\nseed:')
    .replace('rules: []', 'rules:\n  - { on: archive, when: { every: [succeeded] }, then: { role: copy, title: Copy } }\n  - { on: copy, when: { every: [succeeded] }, then: { role: notes, title: Notes } }')
    .replace('complete: { archive: [succeeded] }', 'complete: { notes: [done] }'), [agent('writer', ['done'])])
  await until(() => !!rig.orderTexts.get('seat-1')?.length)
  const order = rig.orderTexts.get('seat-1')![0]!
  for (const role of ['archive', 'copy']) {
    assert.ok(order.includes('artifact:result_' + role))
    assert.ok(order.includes(JSON.stringify({ built: role })))
  }
})

test('consent preserves the archive dependency and bounded context excludes unrelated cards', () => {
  const cards = [{ id: 1, dependsOn: [] }, { id: 2, hostStep: 'consent', dependsOn: [1] },
    { id: 3, dependsOn: [2] }, { id: 4, dependsOn: [] }]
  const outputs: FlowStepOutput[] = [1, 3, 4].map(card => ({
    card, run: 'r', operation: String(card), kind: 'job', role: 'job' + card, outcome: 'succeeded',
    result: { ref: 'artifact:' + card, info: card === 3 ? 'é'.repeat(32700) : '' }, artifacts: ['artifact:' + card], endedAt: 1,
  }))
  const input = frozenStepInput({ kind: 'job', id: 'job3', job: { plugin: 'release', kind: 'upload', timeout: 60,
    input: { ref: { $ref: 'steps.job1.result.ref' } } } }, {}, cards, [2], outputs)
  assert.deepEqual(input, { ref: 'artifact:1' })
  const context = stepHandoff(cards, 3, outputs)
  assert.ok(Buffer.byteLength(context) <= 65536)
  assert.match(context, /artifact:1/)
  assert.match(context, /artifact:3/)
  assert.doesNotMatch(context, /artifact:4/)
  assert.ok(Array.isArray(JSON.parse(context.split('\n')[1]!)))
})

test('failed prepared save leaves a visible stalled run and no submission', async t => {
  const { hostSteps, calls } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps } })
  rig.files.failOnce = run => run.steps?.at(-1)?.phase === 'prepared'
  const run = await rig.start(source, [])
  assert.equal(rig.executions.stored(run.id)?.state, 'stalled')
  assert.match(rig.executions.stored(run.id)?.reason ?? '', /journal|record/)
  assert.equal(calls.launch, 0)
})

for (const point of ['reservation', 'association']) test(`deadline crossed during ${point} stops before launch and releases retention`, async t => {
  const { hostSteps, calls, end } = pendingJob()
  let now = 1000
  let released = 0
  const rig = await goalRig(t, { executionOptions: { now: () => now, hostSteps: { ...hostSteps,
    release() { released++ },
    async reserve() {
      if (point === 'reservation') now += 2000
      const held = await hostSteps.reserve()
      return { ...held, cancel() { held.cancel(); end('cancelled') } }
    },
  } } })
  rig.files.failOnce = run => {
    if (point === 'association' && run.steps?.at(-1)?.phase === 'started') now += 2000
    return false
  }
  const run = await rig.start(source.replace('input: {}', 'input: {}, timeout: 1'), [])
  await rig.executions.idle()
  const saved = rig.executions.stored(run.id)!
  assert.equal(calls.launch, 0)
  assert.equal(calls.cancel, 1)
  assert.equal(saved.state, 'stopped')
  assert.equal(released, 1)
  const event = saved.steps?.at(-1)
  assert.ok(event?.phase === 'terminal')
  assert.equal(event.output.outcome, 'expired')
  assert.equal(event.output.jobId, 'job_12345678')
})

test('resume sends the newly opened successor Agent exactly one order after recovering success', async t => {
  const { hostSteps, calls } = pendingJob()
  const rig = await goalRig(t, { executionOptions: { hostSteps: { ...hostSteps,
    async lookup(identity: FlowJobRequest['identity']) {
      return { id: 'job_12345678', plugin: 'release', kind: 'archive', project: '/repo', state: 'succeeded', flow: identity,
        startedBy: 'flow', title: 'Archive', createdAt: 1, endedAt: 2, artifacts: [] }
    },
  } } })
  await rig.start(source.replace('seed:', '  notes: { kind: agent, uses: writer }\nseed:')
    .replace('rules: []', 'rules: [{ on: archive, when: { every: [succeeded] }, then: { role: notes, title: Write notes } }]')
    .replace('complete: { archive: [succeeded] }', 'complete: { notes: [done] }'), [agent('writer', ['done'])])
  const resumed = await rig.restart()
  await resumed.executions.resume()
  await resumed.executions.idle()
  assert.equal(rig.orderTexts.get('seat-1')?.length, 1)
  assert.equal(calls.launch, 1)
})

test('a near-limit latest result cannot displace an earlier job reference or outcome', () => {
  const cards = [{ id: 1, dependsOn: [] }, { id: 2, dependsOn: [1] }]
  const outputs: FlowStepOutput[] = [1, 2].map(card => ({
    card, run: 'r', operation: String(card), kind: 'job', role: 'job' + card, outcome: 'succeeded',
    result: card === 2 ? 'x'.repeat(65232) : 'ok', artifacts: ['artifact:' + card], endedAt: 1,
  }))
  const context = stepHandoff(cards, 2, outputs)
  assert.ok(Buffer.byteLength(context) <= 65536)
  assert.match(context, /artifact:1/)
  assert.match(context, /artifact:2/)
  assert.equal(context.match(/"outcome":"succeeded"/g)?.length, 2)
})

test('recorded artifact facts survive run release and actual artifact cleanup without project or bytes', async t => {
  const ctx = { push() {}, logger: { warn() {} }, flowSteps: { validate } } as unknown as HostContext
  let artifactId = ''
  let reference = ''
  let hash = ''
  const jobs = new PluginJobs(() => ctx, {
    directory: tempDir('hd-flow-retention-'), admit: async () => '/current',
    extensions: () => ({
      plugins: () => [],
      list: () => [{ owner: 'release#1', kind: 'job', name: 'archive', title: 'Archive' } as CapabilityContribution],
      async runJob(request) {
        const facts = await jobs.store.put({ plugin: 'release', project: '/repo', job: request.jobId, name: 'archive.zip',
          source: { bytes: Buffer.from('private bytes') }, retention: { keep: 1 } })
        artifactId = facts.id
        reference = facts.reference
        hash = facts.sha256
        jobs.board.addArtifact(request.jobId, reference)
        return {}
      },
    }),
  })
  t.after(() => jobs.dispose())
  await jobs.start()
  jobs.startCleanup()
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate, reserve: (request: FlowJobRequest) => jobs.reserveFlow(request),
    artifactFacts: (job: PluginJob) => jobs.flowArtifactFacts(job),
    available: (fact: FlowArtifactFact) => jobs.flowArtifactAvailable(fact),
    release: (run: string) => jobs.board.releaseFlow(run),
  } } })
  const run = await rig.start(source, [])
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.ok(jobs.store.get(artifactId))
  await jobs.store.put({ plugin: 'release', project: '/repo', job: 'other', name: 'next.zip', source: { bytes: Buffer.from('next') } })
  await jobs.store.cleanup()
  assert.equal(jobs.store.get(artifactId), undefined)
  const restarted = await rig.restart()
  const terminal = restarted.executions.stored(run.id)?.steps?.at(-1)
  assert.ok(terminal?.phase === 'terminal')
  const facts = terminal.output.artifactFacts?.[0]
  const view = restarted.executions.runs(run.goal)[0]?.steps?.at(-1)
  assert.ok(view?.phase === 'terminal')
  assert.equal(view.output.artifactFacts?.[0]?.available, false)
  assert.equal(facts?.available, undefined)
  assert.equal(facts?.reference, reference)
  assert.equal(facts?.name, 'archive.zip')
  assert.equal(facts?.size, 13)
  assert.equal(facts?.sha256, hash)
  assert.doesNotMatch(JSON.stringify(facts), /private bytes|\/repo|project/)
  const raw = restarted.executions.stored(run.id)!
  for (const change of [{ project: '/private' }, { available: true }, { sha256: 'invalid' }, { size: -1 }]) {
    assert.throws(() => executionOf({ ...raw, steps: raw.steps?.map(step => step.phase !== 'terminal' ? step :
      { ...step, output: { ...step.output, artifactFacts: [{ ...facts, ...change }] } }) }), /host step/)
  }
})

test('two trigger firings resolve job results only from their own chain on restart', async t => {
  const seen: FlowJobRequest[] = []
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate, release() {},
    async reserve(request: FlowJobRequest) {
      seen.push(request)
      const id = 'job_' + String(seen.length).padStart(8, '0')
      return { jobId: id, launch() {}, cancel() {},
        terminal: Promise.resolve({ id, state: 'succeeded', result: { build: seen.length }, artifacts: [] }) }
    },
  } } })
  const text = source.replace('roles:', 'budget: { rounds: 5, without-progress: 2 }\nroles:').replace('seed:', '  publish: { kind: job, job: { plugin: release, kind: publish, input: { build: { $ref: steps.archive.result.build } } } }\nseed:')
    .replace('rules: []', 'rules: [{ on: archive, when: { every: [succeeded] }, then: { role: publish, title: Publish } }]').replace('complete: { archive:', 'complete: { publish:')
  const run = await rig.startTriggered(text, [], { again: 'archive', budget: { rounds: 5, withoutProgress: 2, usd: 5, hours: 4 } })
  await rig.flows.resumeTriggered(run.id)
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  const key = 'b'.repeat(64)
  await rig.flows.supersedeTriggered(run.id, 'New head', 'round', key)
  await rig.flows.againTriggered(run.id, key, [])
  await rig.flows.resumeTriggered(run.id)
  await until(() => rig.executions.stored(run.id)?.state === 'settled')
  assert.deepEqual(seen.map(request => request.input), [{}, { build: 1 }, {}, { build: 3 }])
  const saved = rig.executions.stored(run.id)!
  const first = saved.steps?.find(event => event.phase === 'prepared' && event.role === 'publish')
  assert.ok(first?.phase === 'prepared')
  const steps = saved.steps?.map(event => event.phase === 'prepared' && event.role === 'publish'
    ? { ...event, inputDigest: first.inputDigest } : event)
  assert.throws(() => executionOf({ ...saved, steps }), /host step/)
  const next = await rig.restart()
  await next.executions.resume()
  assert.equal(next.executions.stored(run.id)?.state, 'settled')
  assert.equal(next.flows.cleanupReady(), true)
  assert.equal(seen.length, 4)
})

for (const pause of ['dequeue', 'workspace admission', 'restart', 'failed stopped write on resume'] as const)
test(`a queued trigger job ends with the pause reason and cannot be replayed on resume (${pause})`, async t => {
  const gate = deferred<void>()
  const checking = deferred<void>(), release = deferred<void>()
  let starts = 0, checks = 0
  const ctx = { push() {}, logger: { warn() {} }, flowSteps: {
    validate: async (...args: Parameters<typeof validate>) => {
      if (++checks === 2 && pause === 'workspace admission') {
        checking.resolve()
        await release.promise
      }
      return validate(...args)
    },
  } } as unknown as HostContext
  const jobs = new PluginJobs(() => ctx, {
    directory: tempDir('hd-flow-pause-'), concurrency: 1, admit: async () => '/repo',
    extensions: () => ({
      plugins: () => [],
      list: () => [{ owner: 'release#1', kind: 'job', name: 'archive', title: 'Archive' } as CapabilityContribution],
      async runJob(request) {
        if (request.startedBy !== 'flow') return gate.promise
        await jobs.flowWorkspace(request.scope)
        starts++
        return {}
      },
    }),
  })
  t.after(() => jobs.dispose())
  await jobs.start()
  jobs.board.start({ startedBy: 'person', plugin: 'release', kind: 'archive', title: 'Hold' })
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate, reserve: (request: FlowJobRequest) => jobs.reserveFlow(request), release() {},
    lookup: (identity: FlowJobRequest['identity']) => jobs.board.lookupFlow(identity.operation),
  } } })
  const run = await rig.startTriggered(source, [])
  await rig.flows.resumeTriggered(run.id)
  assert.equal(jobs.board.list().find(job => job.startedBy === 'flow')?.state, 'queued')
  const reason = 'Every trigger is paused. Resume triggers to continue.'
  if (pause === 'workspace admission') {
    gate.resolve()
    await checking.promise
  }
  rig.triggerGate = () => ({ transient: true, reason })
  if (pause === 'workspace admission') release.resolve()
  else gate.resolve()
  const held = () => rig.executions.stored(run.id)?.intake
  await until(() => rig.executions.stored(run.id)?.steps?.at(-1)?.phase === 'terminal' || starts > 0)
  assert.equal(starts, 0)
  assert.equal(held()?.heldFor, reason)
  const job = jobs.board.list().find(job => job.startedBy === 'flow')!
  assert.equal(job.state, 'cancelled')
  assert.equal(job.error, reason)
  const terminal = rig.executions.stored(run.id)?.steps?.at(-1)
  assert.ok(terminal?.phase === 'terminal')
  assert.equal(terminal.output.reason, reason)
  assert.equal(rig.executions.stored(run.id)?.state, 'running')
  assert.equal(held()?.dispatchHeld, true)
  if (pause === 'restart') {
    await rig.restart()
    await rig.executions.resume('triggered')
    assert.equal(rig.executions.stored(run.id)?.state, 'running')
    assert.equal(held()?.dispatchHeld, true)
    assert.equal(held()?.heldFor, reason)
    assert.equal(rig.executions.stored(run.id)?.steps?.filter(event => event.phase === 'terminal').length, 1)
  }
  rig.triggerGate = null
  if (pause === 'failed stopped write on resume') {
    rig.files.failOnce = next => next.state === 'stopped'
    await assert.rejects(rig.flows.resumeTriggered(run.id), /journal write failed/)
    assert.equal(rig.executions.stored(run.id)?.state, 'running')
    assert.equal(held()?.heldFor, reason, 'intake can still find the run to retry it')
  }
  await rig.flows.resumeTriggered(run.id)
  assert.equal(rig.executions.stored(run.id)?.state, 'stopped')
  assert.equal(held()?.heldFor, null)
  assert.equal(rig.team.stateFor(run.goal).intents[0]?.state, 'done')
  assert.deepEqual(rig.executions.stored(run.id)?.rounds.map(round => round.state), ['closed'])
  assert.equal(starts, 0)
})
