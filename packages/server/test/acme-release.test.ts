import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import type { PluginJob } from '@harnessdesk/protocol'
import { ConsentGate } from '../src/consent/gate.js'
import { PendingConsent } from '../src/consent/pending.js'
import type { FlowJobRequest } from '../src/flow-host-steps.js'
import type { HostContext } from '../src/methods/context.js'
import { PluginJobs } from '../src/plugin-jobs.js'
import { agent, goalRig, validateFixtureProvider as validate } from './fixtures/flow-goal-rig.js'
import { releaseDesk, releaseDirectory as directory } from './fixtures/release-desk.js'
import { until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

// Real installed child, durable board, artifacts and consent. The project,
// provider pins and Agent are supplied by the listener-free Goal rig.
for (const answer of ['refuse', 'allow'] as const) test(`Acme Release archives before ${answer}`, async t => {
  const root = tempDir('hd-release-')
  const host = new SupervisedExtensionHost(new ExtensionKernel(), {
    env: { HARNESSDESK_PLUGINS: join(root, 'plugins') }, proposedApiAllowed: () => true,
  })
  const ctx = { push() {}, logger: { warn() {} }, flowSteps: { validate } } as unknown as HostContext
  const jobs = new PluginJobs(() => ctx, { directory: root, extensions: () => host, admit: async () => '/repo' })
  t.after(async () => { await jobs.dispose(); await host.dispose() })
  await jobs.start()
  host.setPluginWork(jobs.work)
  await host.loadInstalledPlugins()
  await host.installPlugin(directory, (await host.inspectPlugin(directory)).manifestDigest)
  const flow = host.list('flow').find(row => row.name === 'test-release')
  assert.ok(flow, 'the installed plugin offers Test release')
  const plugin = host.plugins().find(row => row.identity.id === 'acme-release')!
  const action = plugin.actions!.find(row => row.id === 'upload-testing')
  assert.ok(action)
  const records: string[] = []
  const gate = new ConsentGate({
    projectOf: async scope => scope.workspaceRoot ?? null,
    policy: { modeFor: async () => 'ask', standing: async () => assert.fail('once only') },
    record: { append: async entry => { records.push(entry.answer) } },
    ask: async () => assert.fail('no conversation'),
  })
  const consent = new PendingConsent({ directory: join(root, 'pending'), gate, validate, changed() {},
    provider: () => ({ name: plugin.identity.name, revision: plugin.revision, action }) })
  const rig = await goalRig(t, { executionOptions: { hostSteps: {
    validate, consent, reserve: (request: FlowJobRequest) => jobs.reserveFlow(request),
    artifactFacts: (job: PluginJob) => jobs.flowArtifactFacts(job),
    release: (run: string) => jobs.board.releaseFlow(run),
  } } })
  const run = await rig.start(flow.source, [agent('researcher', ['gathered'])])
  await until(() => consent.read().length === 1 || rig.executions.stored(run.id)?.state !== 'running')
  const archive = jobs.board.list()[0]!
  assert.equal(archive.state, 'succeeded', archive.error ?? 'archive failed')
  assert.equal(archive.artifacts.length, 1)
  assert.deepEqual(archive.progress, { fraction: 1, message: 'Archived build 42' })
  const [question] = consent.read(run.id)
  assert.ok(question)
  assert.deepEqual(question.input, { build: 42, archive: archive.artifacts[0] })
  await consent.answer({ id: question.id, expectedRevision: question.revision, answer })
  if (answer === 'refuse') {
    await until(() => rig.executions.stored(run.id)?.state === 'stopped')
    assert.deepEqual(jobs.board.list().map(job => job.kind), ['archive'])
    assert.equal(rig.seats.size, 0)
    assert.equal(records.length, 1)
    return
  }
  await until(() => !!rig.orderTexts.get('seat-1')?.length)
  const order = rig.orderTexts.get('seat-1')![0]!
  assert.ok(order.includes(archive.artifacts[0]!))
  assert.match(order, /acme-42.zip/)
  assert.match(order, /testing-42/)
  assert.equal(records.at(-1), 'spent')
  assert.equal(jobs.board.list().filter(job => job.kind === 'upload' && job.state === 'succeeded').length, 1)
})

for (const scenario of ['refuse', 'allow', 'timeout', 'failure', 'stop', 'crash', 'restart'] as const) test(`desktop host runs Test release through ${scenario}`, async t => {
  const home = tempDir('hd-release-desk-')
  let desk = await releaseDesk(home, scenario)
  t.after(() => desk.dispose())
  const { host, root } = desk
  const catalogue = await host.call('flow/catalog', { root })
  const entry = catalogue.find(row => row.id === 'test-release')
  assert.ok(entry?.provider, JSON.stringify(entry) ?? 'missing release')
  const { contributionId, revision, id: plugin } = entry.provider
  const pluginSource = { root, id: entry.id, plugin, contributionId, revision }
  const { source, pluginSource: selected } = await host.call('authoring/read', { target: { kind: 'flow', root, id: entry.id, origin: 'plugin' } })
  assert.deepEqual(selected, pluginSource)
  const preview = await host.call('authoring/start/preview', { context: { kind: 'project', root }, source, pluginSource: selected, vars: {}, independent: [] })
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.flow.seats[0]?.plan.ceiling, { level: 'read', hold: 'held' })
  const run = await host.call('flow/start-goal', { root, source: preview.source, token: preview.flow.token, sentence: 'Report the receipt', vars: preview.vars, returnAfterCreate: true })
  assert.equal(run.requireHeld, true)
  const jobs = () => desk.host.call('jobs/list', {})
  const read = () => desk.host.call('flow/execution', { run: run.id })
  const waitFor = async (condition: () => Promise<boolean>) => {
    const end = Date.now() + 20_000
    while (!await condition()) {
      if (Date.now() > end) assert.fail(JSON.stringify({ run: await read(), jobs: await jobs() }))
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  await waitFor(async () => (await jobs()).length > 0)
  assert.deepEqual((await read()).pluginSource, pluginSource)
  assert.deepEqual(preview.flow.compiled.pluginSource, pluginSource)
  if (scenario === 'refuse' || scenario === 'allow') {
    const pending = () => host.call('consent/pending/read', { run: run.id })
    await waitFor(async () => (await pending()).length === 1)
    const [question] = await pending()
    assert.ok(question)
    await host.call('consent/pending/answer', { id: question.id, expectedRevision: question.revision, answer: scenario })
    if (scenario === 'allow') {
      await until(() => desk.orders.some(order => order.includes('testing-42')), 20_000)
      assert.equal((await jobs()).filter(job => job.kind === 'upload' && job.state === 'succeeded').length, 1)
      return
    }
  } else if (scenario === 'stop' || scenario === 'restart') {
    await waitFor(async () => (await jobs())[0]?.state === 'running')
    if (scenario === 'stop') await host.call('flow/execution/stop', { run: run.id, reason: 'Stop the archive' })
    else {
      const before = (await jobs())[0]!.id
      await desk.dispose()
      desk = await releaseDesk(home, scenario, true)
      assert.deepEqual((await jobs()).map(job => job.id), [before])
    }
  }
  await waitFor(async () => ['stopped', 'stalled'].includes((await read()).state))
  await waitFor(async () => !['queued', 'running'].includes((await jobs())[0]?.state ?? 'queued'))
  assert.deepEqual((await jobs()).map(row => row.kind), ['archive'])
  assert.equal((await desk.host.call('consent/pending/read', { run: run.id })).length, 0)
  assert.equal(desk.orders.length, 0)
  if (scenario === 'timeout' || scenario === 'refuse') assert.equal((await read()).steps?.some(event =>
    event.phase === 'terminal' && event.output.outcome === (scenario === 'timeout' ? 'expired' : 'no')), true)
  const [archive] = await jobs()
  assert.ok(archive)
  // A graceful shutdown can cancel the job before the board marks it interrupted.
  if (scenario === 'restart') assert.ok(['cancelled', 'interrupted'].includes(archive.state), archive.state)
  if (scenario === 'stop') assert.equal(archive.state, 'cancelled')
  if (scenario === 'crash') assert.ok(['cancelled', 'failed'].includes(archive.state), archive.state)
  if (scenario === 'failure') assert.match(archive.error ?? '', /Fixture archive failed/)
})

test('New Team previews the current consent policy and date of a standing answer', async t => {
  const desk = await releaseDesk(tempDir('hd-release-policy-'), 'allow')
  t.after(() => desk.dispose())
  const { host, root } = desk
  const { source, pluginSource } = await host.call('authoring/read', { target: { kind: 'flow', root, id: 'test-release', origin: 'plugin' } })
  for (const mode of ['off', 'observe', 'ask', 'act'] as const) {
    const before = Date.now()
    await host.call('consent/policy/set', { project: root, plugin: 'acme-release', action: 'upload-testing', mode })
    const preview = await host.call('authoring/start/preview', { context: { kind: 'project', root }, source, pluginSource, vars: {} })
    assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
    const step = preview.flow.hostSteps!.find(item => item.kind === 'consent')!
    assert.equal(step.mode, mode)
    const at = step.standingAt
    if (mode === 'act') assert.ok(at !== undefined && at >= before && at <= Date.now())
    else assert.equal(at, undefined)
  }
})
