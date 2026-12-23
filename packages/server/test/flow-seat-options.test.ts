import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

import { AcpRuntime, type AcpAgentConfig } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { findOption, type AgentRuntime } from '@harnessdesk/protocol'

import { Host, builtinFlowRoot } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { seatOptionsProblem } from '../src/seat-options.js'
import { openedOtherwise, runningOf } from '../src/agent-seating.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('the native rig refuses Independent review for want of another provider, and starts Alignment through the Task step', async (t) => {
  // The timeout may fire during seeding; register disposal before any await.
  let host: Host | undefined
  t.after(async () => { await host?.dispose() })
  const base = tempDir('hd-front-door-rig-')
  const home = join(base, 'home')
  const work = join(base, 'work')
  const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))
  await promisify(execFile)(process.execPath, [join(repoRoot, 'script/shots/seed.mjs')], {
    env: { ...process.env, HD_SHOTS_HOME: home, HD_SHOTS_WORK: work, HD_SHOTS_NATIVE_CODEX: '1' },
    signal: t.signal,
  })
  // A timed-out test can continue after an awaited operation settles.
  t.signal.throwIfAborted()
  host = new Host({ logger: silent, state: new StateStore(join(home, 'state.json')), catalogRefreshMs: 0 })
  const codex = new CodexRuntime({ binaryPath: join(repoRoot, 'packages/adapter-codex/test/fixtures/fake-codex.mjs'), codexHome: join(home, 'codex-home') })
  host.register(codex)
  const agents = JSON.parse(await readFile(join(home, 'agents.json'), 'utf8')) as { agents: AcpAgentConfig[] }
  t.signal.throwIfAborted()
  for (const config of agents.agents) host.register(new AcpRuntime(config))
  await host.start()
  t.signal.throwIfAborted()
  const root = join(work, 'storefront')
  await host.call('workspace/open', { path: root })
  t.signal.throwIfAborted()
  // Codex would build, and nobody else on this rig can be opened to review it.
  const review = await host.call('authoring/start/preview', { context: { kind: 'project', root }, source: await readFile(join(builtinFlowRoot(), 'independent-review.yml'), 'utf8'), vars: { task: 'Add 502 to the retryable status set' } })
  t.signal.throwIfAborted()
  assert.equal(review.flow.token, null)
  assert.ok(review.flow.problems.some(problem => problem.at.startsWith('roles.specialists.seat[') && problem.availability && problem.text.includes('alignment')), JSON.stringify(review.flow.problems))
  const source = await readFile(join(builtinFlowRoot(), 'alignment.yml'), 'utf8')
  t.signal.throwIfAborted()
  // The dialog first learns the shape's inputs with no values, then reads
  // again after Task is filled. A refusal still has to return those inputs.
  const learn = await host.call('authoring/start/preview', { context: { kind: 'project', root }, source, vars: {} })
  t.signal.throwIfAborted()
  assert.equal(learn.flow.compiled?.document.format, 'agents')
  if (learn.flow.compiled?.document.format === 'agents') assert.deepEqual(learn.flow.compiled.document.flow.inputs.map(({ id, label }) => ({ id, label })), [{ id: 'task', label: 'Task' }])
  const preview = await host.call('authoring/start/preview', { context: { kind: 'project', root }, source, vars: { task: 'Add 502 to the retryable status set' } })
  t.signal.throwIfAborted()
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.flow.seats.find((seat) => seat.role === 'build')?.plan.ceiling, { level: 'edit', hold: 'held' })
  const run = await host.call('flow/start-goal', { root, source, token: preview.flow.token, sentence: 'Build it once the plan is agreed', vars: preview.vars })
  t.signal.throwIfAborted()
  assert.notEqual(run.state, 'stopped', JSON.stringify(run))
  assert.equal(run.requireHeld, true)
  assert.equal((await host.call('goal/read', { goal: run.goal })).board.intents[0]?.state, 'claimed')
})

const source = (seat: string) => `
version: 2
name: Compare
roles:
  competitor:
    kind: agent
    uses: writer
    seats: [${seat}, ${seat}]
    isolate: true
    grant: edit
seed: { role: competitor, title: Compare the change }
rules: []
`

const rig = async (t: TestContext, kind: 'codex' | 'acp' | 'variant' | 'controls', env: Record<string, string> | ((root: string) => Record<string, string>) = {}) => {
  const base = tempDir('hd-flow-options-')
  const root = join(base, 'project')
  const stateDir = join(base, 'state')
  await mkdir(root)
  // An isolated Seat needs a committed project before preview can offer Start.
  // Keep the option checks on the same valid checkout opening will use.
  const git = promisify(execFile)
  await git('git', ['init', '-q', '-b', 'main', root])
  await writeFile(join(root, 'README.md'), 'Synthetic project for Seat options.\n')
  await git('git', ['-C', root, 'add', 'README.md'])
  await git('git', ['-C', root, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-q', '-m', 'Initial project'])
  await mkdir(join(stateDir, 'agents', 'writer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'writer', 'AGENT.md'), '---\nname: Writer\nceiling: edit\nanswers: [done]\n---\nCompare the change.\n')
  const runtime: AgentRuntime = kind === 'codex'
    ? new CodexRuntime({ binaryPath: fileURLToPath(new URL('../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url)), codexHome: join(base, 'codex-home'), clientName: 'harnessdesk-test' })
    : new AcpRuntime({ id: 'claude-code', name: 'Claude', command: process.execPath, args: [fileURLToPath(new URL(kind === 'variant' ? '../../../adapter-acp/dist/test/fixtures/variant-acp-agent.mjs' : kind === 'controls' ? '../../../adapter-acp/dist/test/fixtures/option-controls-acp.mjs' : './fixtures/seat-options-acp.mjs', import.meta.url))], env: typeof env === 'function' ? env(root) : env,
      // The scripted agent opens sessions with no key. A secret nobody stored is
      // signed out once it is the agent's only way in (#1763), so this one is
      // marked as having another way in: it is here for `reloadSecrets`, not
      // to make the agent need a key.
      ...(kind === 'controls' ? { secrets: [{ env: 'EXAMPLE_API_KEY', label: 'Example API key', optional: true }] } : {}),
      toolServer: { name: 'harnessdesk', command: process.execPath, args: ['--version'], env: {} } })
  const releases: ReleaseTrace = { pending: new Set(), started: [] }
  if (kind === 'controls') {
    const acp = runtime as AcpRuntime, release = acp.releaseSession.bind(acp)
    t.mock.method(acp, 'releaseSession', (...args: Parameters<AcpRuntime['releaseSession']>) => {
      const work = release(...args)
      releases.pending.add(work)
      releases.started.push(work)
      // Observe both outcomes immediately without changing the promise the runtime receives.
      void work.then(() => { releases.pending.delete(work) }, () => { releases.pending.delete(work) })
      return work
    })
  }
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: join(base, 'builtins'), catalogRefreshMs: 0 })
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  // These tests also call the raw adapter directly. Join its background
  // launch before exercising those live option reads.
  await host.call('runtime/models', { runtime: runtime.info.id })
  await host.call('workspace/open', { path: root })
  return { host, root, runtime, stateDir, releases }
}

test('a later unregistered candidate with explicit options returns a preview problem', async (t) => {
  const { host, root, stateDir } = await rig(t, 'codex')
  await writeFile(join(stateDir, 'agents', 'writer', 'AGENT.md'), '---\nname: Writer\nceiling: edit\nanswers: [done]\nprefer: [codex, missing=model/high]\n---\nCompare the change.\n')
  const source = `
version: 2
name: Review
roles:
  build: { kind: agent, uses: writer, seats: [codex], grant: edit }
  review: { kind: agent, uses: writer, grant: read, independentOf: [build] }
seed: { role: build, title: Build the change }
rules: [{ id: review, on: build, then: { role: review, title: Review the change } }]
`
  const preview = await host.call('flow/preview', { root, source })
  assert.equal(preview.token, null)
  assert.ok(preview.problems.some((problem) => problem.at.startsWith('roles.review.seat[') && problem.availability && /missing is not a runtime on this desk/.test(problem.text)), JSON.stringify(preview.problems))
  assert.deepEqual(await host.call('flow/executions', {}), [])
})

test('ACP preview accepts thinking revealed by effort, as opening does', async (t) => {
  const { host, root, runtime } = await rig(t, 'controls')
  const seat = { runtime: 'claude-code', model: 'fam', effort: 'high', thinking: true }
  const opened = await runtime.createSession({ cwd: root, model: seat.model, options: { effort: seat.effort, thinking: seat.thinking } })
  assert.equal(openedOtherwise(seat, runningOf(opened.options(), opened.settings())), null)
  const preview = await host.call('flow/preview', { root, source: source('claude-code=fam/high+thinking') })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  assert.equal(await seatOptionsProblem(runtime, seat, root), null)
  assert.match((await seatOptionsProblem(runtime, { ...seat, effort: 'low' }, root))?.text ?? '', /has no thinking switch/)
})

/** Wait for the fake's actual blocked request, not just a deadline that may beat worker startup. */
const blockedOpen = async (t: TestContext, entered: string): Promise<{ pid: number; counter: number }> => {
  const end = performance.now() + 5_000
  for (;;) {
    t.signal.throwIfAborted()
    try { return JSON.parse(await readFile(entered, 'utf8')) as { pid: number; counter: number } }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (performance.now() >= end) throw new Error('The fake did not report a blocked session/new request.')
    await delay(10, undefined, { signal: t.signal })
  }
}

interface ReleaseTrace { readonly pending: Set<Promise<void>>; readonly started: Promise<void>[] }

/** A safe explicit refresh may first meet the owned draft's asynchronous close. */
const refreshAfterOwnedClose = async (runtime: AgentRuntime, releases: ReleaseTrace) => {
  const alreadyClosing = [...releases.pending], startedAt = releases.started.length
  const first = await runtime.refreshCatalog!()
  if (first.refreshed || first.reason !== 'A conversation is opening or closing.') return first
  // A close can settle before refresh returns; retain only those pending when
  // it began or started during this call, never an unrelated earlier close.
  const observed = [...alreadyClosing, ...releases.started.slice(startedAt)]
  assert.ok(observed.length, 'the transient close refusal must have an observed owned release')
  await Promise.all(observed)
  return runtime.refreshCatalog!()
}

test('refresh waits for its observed close before one retry and preserves other refusals', async () => {
  let finish!: () => void
  const closing = new Promise<void>(resolve => { finish = resolve })
  let calls = 0
  const runtime = { refreshCatalog: async () => ++calls === 1
    ? { refreshed: false as const, reason: 'A conversation is opening or closing.' }
    : { refreshed: true as const } } as AgentRuntime
  const pending = refreshAfterOwnedClose(runtime, { pending: new Set([closing]), started: [closing] })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls, 1, 'no second refresh before the owned close settles')
  finish()
  assert.deepEqual(await pending, { refreshed: true })
  assert.equal(calls, 2)
  let otherCalls = 0
  const other = { refreshCatalog: async () => { otherCalls++; return { refreshed: false as const, reason: 'A turn is in flight; it will re-read once that finishes.' } } } as AgentRuntime
  assert.deepEqual(await refreshAfterOwnedClose(other, { pending: new Set([new Promise<void>(() => {})]), started: [] }), { refreshed: false, reason: 'A turn is in flight; it will re-read once that finishes.' })
  assert.equal(otherCalls, 1, 'a different refusal is returned without waiting or retrying')
})

test('ACP timed-out fresh option reads recover through explicit refresh and retry', async (t) => {
  const directory = tempDir('hd-option-timeout-'), block = join(directory, 'block'), entered = join(directory, 'entered')
  const { runtime, root, releases } = await rig(t, 'controls', { OPTION_READ_BLOCK: block, OPTION_READ_ENTERED: entered })
  await runtime.defaultSessionOptions!(root)
  await writeFile(block, '')
  const read = seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'fam', effort: 'high' }, root, 20)
  const problem = await read
  assert.equal(problem?.availability, true, `actual problem: ${JSON.stringify(problem)}`)
  assert.match(problem?.text ?? '', /within 20 ms/)
  const request = await blockedOpen(t, entered)
  assert.equal(request.counter, 0, 'the marker holds even a fresh worker’s first session')
  await rm(block)
  assert.deepEqual(await refreshAfterOwnedClose(runtime, releases), { refreshed: true }, 'refresh rejects the unanswered probe before restarting')
  assert.equal(await seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'fam', effort: 'high' }, root), null)
  assert.equal(await runtime.reloadSecrets!(), 'restarted', 'the old read no longer holds the runtime busy')
  await runtime.defaultSessionOptions!(root)
  assert.equal(await runtime.stopForIdle!(), true)
})

test('ACP refresh of a timed-out option read never interrupts a real turn', async (t) => {
  const directory = tempDir('hd-option-busy-'), block = join(directory, 'block'), entered = join(directory, 'entered')
  const { runtime, root, releases } = await rig(t, 'controls', { OPTION_READ_BLOCK: block, OPTION_READ_ENTERED: entered })
  const cachedOptions = await runtime.defaultSessionOptions!(root)
  const personal = await runtime.createSession({ cwd: root })
  await personal.send([{ type: 'text', text: 'Hold this turn until interrupted.' }])
  assert.ok((await runtime.readSession(personal.id)).turns.some((turn) => turn.status === 'inProgress'))
  await writeFile(block, '')
  const read = seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'fam', effort: 'high' }, root, 20)
  const problem = await read
  assert.equal(problem?.availability, true, `actual problem: ${JSON.stringify(problem)}`)
  assert.match(problem?.text ?? '', /within 20 ms/)
  const request = await blockedOpen(t, entered)
  assert.equal(request.counter, 0, 'the marker holds even a fresh worker’s first session')
  assert.deepEqual(await runtime.defaultSessionOptions!(root), cachedOptions, 'the non-fresh option cache remains available while the fresh read waits')
  assert.deepEqual(await refreshAfterOwnedClose(runtime, releases), { refreshed: false, reason: 'A turn is in flight; it will re-read once that finishes.' })
  assert.ok((await runtime.readSession(personal.id)).turns.some((turn) => turn.status === 'inProgress'))
  assert.equal(await runtime.reloadSecrets!(), 'busy')
  assert.equal(await runtime.stopForIdle!(), false)
  const completed = new Promise<void>((resolve) => {
    const off = runtime.subscribe((event) => {
      if (event.type === 'turn/completed' && event.sessionId === personal.id) { off(); resolve() }
    })
  })
  await personal.interrupt()
  await completed
  await rm(block)
  assert.deepEqual(await runtime.refreshCatalog!(), { refreshed: true })
  assert.equal(await seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'fam', effort: 'high' }, root), null)
})

for (const answer of ['announce', 'reply']) {
  test(`ACP ${answer}: preview refuses individually supported options that cannot settle together`, async (t) => {
    const { host, root } = await rig(t, 'variant', { VARIANT_ANSWER: answer })
    for (const [seat, reason] of [
      ['claude-code=fam/high+thinking', /without thinking, which was asked for/],
      ['claude-code=fam/medium', /with thinking on, which was not asked for and would not turn off/],
    ] as const) {
      const text = source(seat)
      const preview = await host.call('flow/preview', { root, source: text })
      assert.equal(preview.token, null, `${seat}: ${JSON.stringify(preview.problems)}`)
      for (const index of [0, 1]) assert.ok(preview.problems.some((problem) => problem.at === `roles.competitor.seat[${index}]` && reason.test(problem.text)), JSON.stringify(preview.problems))
      await assert.rejects(host.call('flow/start-goal', { root, source: text, token: 'not-authorized', sentence: 'Compare' }))
    }
    assert.deepEqual(await host.call('flow/executions', {}), [])
    assert.deepEqual(await host.call('goal/list', { root }), [])
    assert.deepEqual(await host.call('lane/list', {}), [])
    assert.deepEqual(await host.call('team/rooms', { root }), [])
  })
}

test('start rechecks the settled combination before creating a Run, Goal, lane or card', async (t) => {
  const { host, root, runtime } = await rig(t, 'variant')
  const read = runtime.defaultSessionOptions!.bind(runtime)
  // The controls initially accept high with thinking; by redemption the
  // runtime settles that same combination on its high, no-thinking variant.
  runtime.defaultSessionOptions = async (cwd, values) => (await read(cwd, values)).map((option) => option.id === 'thinking' ? { ...option, currentValue: true } as typeof option : option)
  const text = source('claude-code=fam/high+thinking')
  const preview = await host.call('flow/preview', { root, source: text })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  runtime.defaultSessionOptions = read
  await assert.rejects(host.call('flow/start-goal', { root, source: text, token: preview.token, sentence: 'Compare' }), /changed/)
  assert.deepEqual(await host.call('flow/executions', {}), [])
  assert.deepEqual(await host.call('goal/list', { root }), [])
  assert.deepEqual(await host.call('lane/list', {}), [])
  assert.deepEqual(await host.call('team/rooms', { root }), [])
})

test('ACP supported combinations still preview and a later Seat clears inherited thinking', async (t) => {
  const { host, root } = await rig(t, 'variant')
  for (const seat of ['claude-code=fam/medium+thinking', 'claude-code=fam/high']) {
    const preview = await host.call('flow/preview', { root, source: source(seat) })
    assert.ok(preview.token, `${seat}: ${JSON.stringify(preview.problems)}`)
  }
})

for (const answer of ['announce', 'reply']) {
  test(`ACP ${answer}: default effort refused by opening cannot authorize a start`, async (t) => {
    const { host, root, runtime } = await rig(t, 'variant', { VARIANT_ANSWER: answer })
    await assert.rejects(runtime.createSession({ cwd: root, model: 'fam', options: { effort: 'default' } }), /"default" is not one of the values/)
    const text = source('claude-code=fam/default')
    const preview = await host.call('flow/preview', { root, source: text })
    assert.equal(preview.token, null, JSON.stringify(preview.problems))
    assert.match(preview.problems[0]?.text ?? '', /"default" is not one of the values/)
    await assert.rejects(host.call('flow/start-goal', { root, source: text, token: 'not-authorized', sentence: 'Compare' }))
    assert.deepEqual(await host.call('flow/executions', {}), [])
    assert.deepEqual(await host.call('goal/list', { root }), [])
    assert.deepEqual(await host.call('lane/list', {}), [])
    assert.deepEqual(await host.call('team/rooms', { root }), [])
  })

  test(`ACP ${answer}: omitted effort cannot inherit an earlier draft's thinking variant`, async (t) => {
    const { host, root, runtime } = await rig(t, 'variant', { VARIANT_ANSWER: answer })
    // Reproduce a composer or preview leaving the shared probe on medium.
    await runtime.defaultSessionOptions!(root, { model: 'fam', effort: 'medium', thinking: true })
    assert.ok((await host.call('flow/preview', { root, source: source('claude-code=fam/medium+thinking') })).token)
    const seat = { runtime: 'claude-code', model: 'fam', thinking: true }
    const opened = await runtime.createSession({ cwd: root, model: seat.model, options: { thinking: true } })
    assert.match(openedOtherwise(seat, runningOf(opened.options(), opened.settings())) ?? '', /without thinking, which was asked for/)
    const text = source('claude-code=fam+thinking')
    const preview = await host.call('flow/preview', { root, source: text })
    assert.equal(preview.token, null, JSON.stringify(preview.problems))
    assert.match(preview.problems[0]?.text ?? '', /without thinking, which was asked for/)
    await assert.rejects(host.call('flow/start-goal', { root, source: text, token: 'not-authorized', sentence: 'Compare' }))
    assert.deepEqual(await host.call('flow/executions', {}), [])
    assert.deepEqual(await host.call('goal/list', { root }), [])
    assert.deepEqual(await host.call('lane/list', {}), [])
    assert.deepEqual(await host.call('team/rooms', { root }), [])
  })
}

test('ACP explicit thinking off is checked against the settled combination', async (t) => {
  const { runtime, root } = await rig(t, 'variant')
  assert.match((await seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'fam', effort: 'medium', thinking: false }, root))?.text ?? '', /with thinking on, which was asked to be off/)
})

test('ACP default effort offered by the controls previews and actually opens', async (t) => {
  const { host, root, runtime } = await rig(t, 'acp', { SEAT_DEFAULT_EFFORT: '1' })
  const preview = await host.call('flow/preview', { root, source: source('claude-code=opus/default') })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const opened = await runtime.createSession({ cwd: root, model: 'opus', options: { effort: 'default' } })
  assert.equal(openedOtherwise({ runtime: 'claude-code', model: 'opus', effort: 'default' }, runningOf(opened.options(), opened.settings())), null)
})

test('ACP default effort offered but settled elsewhere fails the opening read-back and preview', async (t) => {
  const { host, root, runtime } = await rig(t, 'acp', { SEAT_DEFAULT_EFFORT: 'offer' })
  const opened = await runtime.createSession({ cwd: root, model: 'opus', options: { effort: 'default' } })
  assert.match(openedOtherwise({ runtime: 'claude-code', model: 'opus', effort: 'default' }, runningOf(opened.options(), opened.settings())) ?? '', /at high effort, not default/)
  const preview = await host.call('flow/preview', { root, source: source('claude-code=opus/default') })
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /at high effort, not default/)
})

test('a thinking switch revealed by effort is cleared after that effort settles', async (t) => {
  const { host, root, runtime } = await rig(t, 'codex')
  const read = runtime.defaultSessionOptions!.bind(runtime)
  // Preserve the real model and effort controls; this runtime reveals a
  // movable thinking switch only after the effort pick has been applied.
  runtime.defaultSessionOptions = async (cwd, values) => {
    const { thinking: _thinking, ...ordinary } = values ?? {}
    const options = await read(cwd, ordinary)
    return values?.['effort'] ? [...options, { id: 'thinking', label: 'Thinking', scope: 'session', type: 'boolean', currentValue: values['thinking'] !== false }] : options
  }
  const preview = await host.call('flow/preview', { root, source: source('codex=gpt-6.2-sol/high') })
  assert.ok(preview.token, JSON.stringify(preview.problems))
})

for (const [kind, seat, reason] of [
  ['codex', 'codex=gpt-6.2-sol/xhigh', /effort/i],
  ['codex', 'codex=gpt-6.2-sol+thinking', /thinking/i],
  ['acp', 'claude-code=haiku/xhigh', /Haiku 4.5 has no effort levels/i],
  ['acp', 'claude-code=haiku+thinking', /thinking/i],
] as const) {
  test(`${kind}: preview refuses ${seat} and start creates no run, Goal, lane or card`, async (t) => {
    const { host, root, runtime } = await rig(t, kind)
    const text = source(seat)
    const preview = await host.call('flow/preview', { root, source: text })
    assert.equal(preview.token, null, JSON.stringify(preview.problems))
    const optionProblem = await seatOptionsProblem(runtime, preview.seats[0]!.plan.candidates[0]!.seat, root)
    assert.ok(optionProblem)
    assert.equal(optionProblem.availability, undefined, 'unsupported option picks are content defects')
    assert.ok(preview.problems.some((problem) => problem.at.startsWith('roles.competitor') && reason.test(problem.text)), JSON.stringify(preview.problems))
    for (const index of [0, 1]) assert.ok(preview.problems.some((problem) => problem.at === `roles.competitor.seat[${index}]` && reason.test(problem.text)), 'each competitor has its own problem')
    await assert.rejects(host.call('flow/start-goal', { root, source: text, token: preview.token ?? 'not-authorized', sentence: 'Compare' }))
    assert.deepEqual(await host.call('flow/executions', {}), [])
    assert.deepEqual(await host.call('goal/list', { root }), [])
    assert.deepEqual(await host.call('lane/list', {}), [])
    assert.deepEqual(await host.call('team/rooms', { root }), [])
  })
}

test('an unread catalogue is a problem even for +thinking with no named model', async (t) => {
  const { host, root, runtime } = await rig(t, 'acp')
  runtime.knownModels = async () => null
  const preview = await host.call('flow/preview', { root, source: source('claude-code+thinking') })
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /model catalogue could not be read/)
  assert.equal(preview.problems[0]?.availability, true)
  assert.deepEqual(await host.call('lane/list', {}), [])
})

test('start rechecks the runtime controls before creating a Run or lane', async (t) => {
  const { host, root, runtime } = await rig(t, 'codex')
  const text = source('codex=gpt-6.2-sol/high')
  const preview = await host.call('flow/preview', { root, source: text })
  assert.ok(preview.token)
  runtime.defaultSessionOptions = async () => { throw new Error('session options are no longer readable') }
  await assert.rejects(host.call('flow/start-goal', { root, source: text, token: preview.token, sentence: 'Compare' }), /changed/)
  assert.deepEqual(await host.call('flow/executions', {}), [])
  assert.deepEqual(await host.call('goal/list', { root }), [])
  assert.deepEqual(await host.call('lane/list', {}), [])
})

test('a bare effort uses the default model after another preview changed the ACP probe', async (t) => {
  const { host, root } = await rig(t, 'acp')
  assert.ok((await host.call('flow/preview', { root, source: source('claude-code=opus/high') })).token)
  const preview = await host.call('flow/preview', { root, source: source('claude-code/high') })
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /Haiku 4.5 has no effort levels/)
})

test('idle cached controls cannot authorize a different model', async (t) => {
  const { host, root, runtime } = await rig(t, 'acp')
  assert.ok((await host.call('flow/preview', { root, source: source('claude-code=opus/high') })).token)
  assert.equal(await runtime.stopForIdle?.(), true)
  const text = source('claude-code=haiku/high')
  const preview = await host.call('flow/preview', { root, source: text })
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /session options.*idle/)
  await assert.rejects(host.call('flow/start-goal', { root, source: text, token: preview.token ?? 'not-authorized', sentence: 'Compare' }))
  assert.deepEqual(await host.call('flow/executions', {}), [])
  assert.deepEqual(await host.call('goal/list', { root }), [])
  assert.deepEqual(await host.call('lane/list', {}), [])
})

test('a bare effort honors the project model instead of overriding it with the catalogue default', async (t) => {
  const { host, root, runtime } = await rig(t, 'codex')
  const read = runtime.defaultSessionOptions!.bind(runtime)
  // A project pins a model with only Low effort. Preserve the real adapter's
  // option mapping; emulate only the project configuration readback.
  runtime.defaultSessionOptions = async (cwd, values) => {
    const options = await read(cwd, values)
    return values?.['model'] ? options : options.map((option) => option.id === 'effort' && option.type === 'select'
      ? { ...option, currentValue: 'low', choices: option.choices.filter((choice) => choice.value === 'low') }
      : option)
  }
  const preview = await host.call('flow/preview', { root, source: source('codex/high') })
  assert.equal(preview.token, null)
  assert.match(preview.problems[0]?.text ?? '', /"high" is not one of the values Reasoning effort offers/)
  assert.deepEqual(await host.call('goal/list', { root }), [])
  assert.deepEqual(await host.call('lane/list', {}), [])
})

test('a bare Flow preview and Seat record report the checkout default without imposing a model (#2315)', async (t) => {
  const { host, root, runtime } = await rig(t, 'variant', root => ({
    VARIANT_MODEL_OPTION: 'model', VARIANT_PROJECT: root, VARIANT_TRUTH: join(root, 'truth.jsonl'),
  }))
  assert.equal((await runtime.listModels()).find(model => model.isDefault)?.id, 'fam')
  assert.equal(findOption(await runtime.defaultSessionOptions!(root, {}, { fresh: true }), 'model')?.currentValue, 'fam-next')
  const create = t.mock.method(runtime, 'createSession', runtime.createSession.bind(runtime))
  const acp = runtime as AcpRuntime
  const defaults = t.mock.method(acp, 'defaultSessionOptions', acp.defaultSessionOptions.bind(acp))
  const text = `
version: 2
name: Project default
roles:
  worker: { kind: agent, uses: writer, seats: [claude-code], grant: edit }
seed: { role: worker, title: Work on this project }
rules: []
`
  const preview = await host.call('flow/preview', { root, source: text })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  assert.equal(preview.seats[0]?.plan.candidates[0]?.label, 'Claude · Fam (next)')
  assert.deepEqual(preview.seats[0]?.plan.candidates[0]?.seat, { runtime: 'claude-code' })
  assert.ok(defaults.mock.calls.some(call => call.arguments[0] === root &&
    Object.keys(call.arguments[1] ?? {}).length === 0 && call.arguments[2]?.fresh === true))
  assert.equal(create.mock.callCount(), 0, 'preview only reads a silent draft')
  await host.call('flow/start-goal', { root, source: text, token: preview.token, sentence: 'Use the project model' })
  assert.equal(create.mock.callCount(), 1)
  const opened = await create.mock.calls[0]!.result
  assert.ok(opened)
  assert.equal(create.mock.calls[0]!.arguments[0].model, undefined)
  assert.equal(create.mock.calls[0]!.arguments[0].options?.['model'], undefined)
  assert.equal(findOption(opened.options(), 'model')?.currentValue, 'fam-next')
  const record = await host.call('evidence/seat', { runtime: runtime.info.id, sessionId: opened.id })
  assert.equal(record?.seatLabel, 'Claude · Fam (next) · High')
  assert.deepEqual(record?.seat, { runtime: 'claude-code' })
  for (let n = 0; n < 100 && !await readFile(join(root, 'truth.jsonl'), 'utf8').catch(() => ''); n++) await delay(20)
  const truth = (await readFile(join(root, 'truth.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { model: string })
  assert.ok(truth.length > 0)
  assert.deepEqual([...new Set(truth.map(line => line.model))], ['fam-next'])
})

test('a runtime that never answers the option read leaves a bounded problem', async (t) => {
  const { runtime, root } = await rig(t, 'acp')
  runtime.defaultSessionOptions = () => new Promise(() => {})
  assert.match((await seatOptionsProblem(runtime, { runtime: 'claude-code', model: 'opus', effort: 'high' }, root, 10))?.text ?? '', /session options could not be read within 10 ms/)
})

for (const [kind, seat] of [['codex', 'codex=gpt-6.2-sol/high'], ['acp', 'claude-code=opus/high']] as const) {
  test(`${kind}: supported model and effort still receive a start token`, async (t) => {
    const { host, root } = await rig(t, kind)
    const preview = await host.call('flow/preview', { root, source: source(seat) })
    assert.ok(preview.token, JSON.stringify(preview.problems))
    assert.equal(preview.problems.filter((problem) => problem.level === 'error').length, 0)
  })
}
