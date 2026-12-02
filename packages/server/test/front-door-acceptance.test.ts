import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import {
  runtimeId,
  type FlowExecution, type FlowPolicy, type FrontDoorPreview, type GoalView, type Intent, type RuntimeInfo, type SeatRecord,
  type TriggerArmPreview, type TriggerView,
} from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { builtinFlowRoot } from '../src/host.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { writeShape } from '../src/authoring/model.js'
import { silent } from './fixtures/harness.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

/*
 * The complete front door, on a real Host: a fresh desk with one runtime that
 * can hold a ceiling gets independent-review's three specialists as actual
 * held Seats, an asked-only runtime is refused truthfully with nothing
 * opened, a custom shape saved through authoring survives being re-read and
 * started, and a trigger's Save is disarmed until the same file is committed.
 *
 * A real temp git repository stands in for the project — real commits, so
 * every revision a round hands to the next is one git actually reports —
 * but nothing here reaches a real vendor: both runtimes are fakes, and the
 * "forge" a trigger reads is never asked to poll anything live.
 */

const exec = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await exec('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()

/** One Agent's file, and which fake runtime id it prefers. */
interface AgentSpec {
  readonly ceiling: string
  readonly runtime: string
}

const REVIEW_AGENTS: Readonly<Record<string, AgentSpec>> = {
  implementer: { ceiling: 'edit', runtime: 'hold-a' },
  'security-reviewer': { ceiling: 'read', runtime: 'hold-b' },
  'performance-reviewer': { ceiling: 'read', runtime: 'hold-b' },
  'api-reviewer': { ceiling: 'read', runtime: 'hold-b' },
}

// Measured 3.7s for all three claims under load; seats open one after another.
const SPECIALIST_CLAIM_TIMEOUT_MS = 30_000

const repo = async (): Promise<string> => {
  const dir = tempDir('hd-front-door-accept-repo-')
  await git(dir, 'init', '-q', '-b', 'main')
  await writeFile(join(dir, 'README.md'), 'hello\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-q', '-m', 'first')
  return dir
}

/** A held-capable fake with its own id and vendor — `independentOf` reads the vendor, not the id, so two seats "holding the same runtime" still need to differ here to count as independent. */
const heldRuntime = (id: string, provider: string): HoldFake => {
  const runtime = new HoldFake(id)
  ;(runtime as { info: RuntimeInfo }).info = { ...runtime.info, provider }
  return runtime
}

const desk = async (t: TestContext, runtimes: readonly (HoldFake | FakeRuntime)[], agents: Readonly<Record<string, AgentSpec>>) => {
  const stateDir = tempDir('hd-front-door-accept-state-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    builtinAgents: tempDir('hd-front-door-accept-builtins-'),
    catalogRefreshMs: 0,
  })
  for (const runtime of runtimes) host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  for (const [id, spec] of Object.entries(agents)) {
    await mkdir(join(stateDir, 'agents', id), { recursive: true })
    await writeFile(
      join(stateDir, 'agents', id, 'AGENT.md'),
      `---\nname: ${id}\nceiling: ${spec.ceiling}\nanswers: [approve, request-changes]\nprefer: [${spec.runtime}]\n---\nDo the ${id} part.\n`,
      'utf8',
    )
  }
  const work = await repo()
  await host.call('workspace/open', { path: work })
  return { host, work }
}

/** The common single-runtime case the other three tests use. */
const soloDesk = async (t: TestContext, runtimeName: 'holdfake' | 'fake', agents: Readonly<Record<string, string>>) => {
  const runtime = runtimeName === 'holdfake' ? new HoldFake('holdfake') : new FakeRuntime({ id: runtimeId('fake') })
  const specs = Object.fromEntries(Object.entries(agents).map(([id, ceiling]) => [id, { ceiling, runtime: runtimeName }]))
  const { host, work } = await desk(t, [runtime], specs)
  return { host, runtime, work }
}

/** A short, bounded poll — every runtime here is a fake with no real I/O delay. */
const waitUntil = async <T>(read: () => Promise<T | null>, what: string, timeoutMs = 10_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  const timeout = () => new Error(`nothing became ${what} in time`)
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw timeout()
    let timer: ReturnType<typeof setTimeout> | undefined
    let value: T | null
    try {
      value = await Promise.race([
        read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout()), remaining) }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    if (Date.now() >= deadline) throw timeout()
    if (value !== null) return value
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const board = async (host: Host, goal: string): Promise<readonly Intent[]> => (await host.call('goal/read', { goal }) as GoalView).board.intents

const claimedOf = async (host: Host, goal: string, role: string, count: number, timeoutMs?: number): Promise<readonly Intent[]> =>
  waitUntil(async () => {
    const cards = (await board(host, goal)).filter((one) => one.role === role && one.state !== 'done')
    return cards.length === count && cards.every((one) => one.state === 'claimed') ? cards : null
  }, `${count} claimed ${role} card(s)`, timeoutMs)

/** A person step's card: never claimed by a Seat, so it waits for "open", not "claimed". */
const personCardOf = async (host: Host, goal: string, role: string): Promise<Intent> =>
  waitUntil(async () => (await board(host, goal)).find((one) => one.role === role && one.state !== 'done') ?? null, `the ${role} card`)

const REVIEW_SOURCE = async (): Promise<string> => readFile(join(builtinFlowRoot(), 'independent-review.yml'), 'utf8')

test('a fresh desk with held-capable runtimes gives independent-review its build Seat and all three specialist Seats, actually held', async (t) => {
  const holdA = heldRuntime('hold-a', 'vendor-a')
  const holdB = heldRuntime('hold-b', 'vendor-b')
  const { host, work } = await desk(t, [holdA, holdB], REVIEW_AGENTS)
  const source = await REVIEW_SOURCE()

  const preview = await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source, vars: { task: 'Ship the thing' } }) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  const build = preview.flow.seats.find((one) => one.role === 'build')
  const specialists = preview.flow.seats.filter((one) => one.role === 'specialists')
  assert.equal(specialists.length, 3, 'three specialist slots — security, performance and API — each its own seat')
  assert.deepEqual(build?.plan.ceiling, { level: 'edit', hold: 'held' })
  for (const one of specialists) assert.deepEqual(one.plan.ceiling, { level: 'read', hold: 'held' })

  const run = await host.call('flow/start-goal', { root: work, source, token: preview.flow.token!, sentence: 'Ship the thing', vars: { task: 'Ship the thing' } }) as FlowExecution
  assert.equal(run.requireHeld, true)
  assert.deepEqual(holdA.createOptions.map((one) => one.requestedCeiling), ['edit'])

  const [buildCard] = await claimedOf(host, run.goal, 'build', 1)
  await git(work, 'checkout', '-q', '-b', 'work')
  await writeFile(join(work, 'attempt.txt'), 'built\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'built')
  await host.call('team/intent', { room: run.goal, id: buildCard!.id, action: 'done', outcome: 'approve' } as never)

  const specialistCards = await claimedOf(host, run.goal, 'specialists', 3, SPECIALIST_CLAIM_TIMEOUT_MS)
  assert.deepEqual(holdB.createOptions.map((one) => one.requestedCeiling), ['read', 'read', 'read'])
  assert.ok(holdB.createOptions.every((one) => one.options?.['requestedCeiling'] === undefined), 'the read ceiling is a session request, not a Claude option pick')
  for (const card of specialistCards) await host.call('team/intent', { room: run.goal, id: card.id, action: 'done', outcome: 'approve' } as never)

  const shipCard = await personCardOf(host, run.goal, 'ship')
  await host.call('team/intent', { room: run.goal, id: shipCard.id, action: 'done', outcome: 'shipped' } as never)

  const settled = await waitUntil(async () => {
    const now = await host.call('flow/execution', { run: run.id }) as FlowExecution
    return now.state === 'settled' ? now : null
  }, 'settled')
  assert.equal(settled.rounds.map((one) => one.role).filter((one) => one === 'specialists').length, 1, 'one round of three, not three rounds')

  const view = await host.call('goal/read', { goal: run.goal }) as { members: readonly SeatRecord[] }
  const heldMembers = view.members.filter((one) => one.ceiling?.hold === 'held')
  assert.equal(heldMembers.length, 4, 'build plus three specialists — every Seat this run opened held its ceiling')
})

test('the same shape on a runtime that can only be asked is refused truthfully, and nothing is opened', async (t) => {
  const { host, work } = await soloDesk(t, 'fake', {
    implementer: 'edit', 'security-reviewer': 'read', 'performance-reviewer': 'read', 'api-reviewer': 'read',
  })
  const source = await REVIEW_SOURCE()

  const preview = await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source, vars: { task: 'Ship the thing' } }) as FrontDoorPreview
  assert.equal(preview.flow.token, null, 'a runtime that cannot hold mints no start token')
  const specialists = preview.flow.seats.filter((one) => one.role === 'specialists')
  assert.equal(specialists.length, 3)
  for (const one of specialists) {
    assert.deepEqual(one.plan.candidates.map((c) => c.reason), [{ kind: 'unheld', level: 'read', detail: null, required: true }])
  }

  // The ordinary (non-front-door) dry run still seats it, asked — proving the
  // refusal above is the front door's own policy, not a runtime failure.
  const ordinary = await host.call('flow/preview', { root: work, source, vars: { task: 'Ship the thing' } }) as { token: string | null; seats: readonly { role: string; plan: { ceiling: { hold: string } | null } }[] }
  assert.ok(ordinary.token)
  assert.equal(ordinary.seats.find((one) => one.role === 'specialists')?.plan.ceiling?.hold, 'asked')
})

test('a custom shape saved through authoring survives a fresh read, a fresh preview and a start — byte and semantic identity, no hardcoded shape', async (t) => {
  const { host, work } = await soloDesk(t, 'holdfake', { implementer: 'edit' })
  const policy: FlowPolicy = {
    version: 2,
    name: 'My own shape',
    inputs: [{ id: 'task', label: 'Task' }],
    messaging: 'board-only',
    wait: 240,
    roles: [
      { id: 'writer', kind: 'agent', uses: ['implementer'], seats: [], isolate: false, grant: 'edit', independentOf: [] },
      { id: 'done', kind: 'person', outcomes: ['shipped'] },
    ],
    rules: [{ id: 'to-done', on: 'writer', then: { role: 'done', title: 'Ship it' } }],
    seed: { role: 'writer', title: '{{task}}' },
  }
  // The one host call the ordered editor and its graph both render through.
  const rendered = await host.call('authoring/shape/render', { policy }) as { source: string; issues: readonly unknown[] }
  assert.deepEqual(rendered.issues, [])
  // A save always writes the budget a run would stop at, the default included.
  const expectedPolicy = { ...policy, budget: { rounds: 3, withoutProgress: 2 } }
  assert.deepEqual(parseFlowPolicy(rendered.source).document?.flow, expectedPolicy, 'the rendered YAML parses back to the exact policy')
  assert.equal(rendered.source, writeShape(policy), 'the wire call and the model function agree')

  const target = { kind: 'flow' as const, origin: 'project' as const, id: 'my-shape', root: work }
  const preview = await host.call('authoring/save/preview', { target, expected: null, source: rendered.source }) as { token: string | null; issues: readonly unknown[] }
  assert.ok(preview.token, JSON.stringify(preview.issues))
  const saved = await host.call('authoring/save/apply', { token: preview.token! }) as { state: string; written: readonly string[] }
  assert.equal(saved.state, 'applied')
  assert.deepEqual(saved.written, ['.harnessdesk/flows/my-shape.yml'])

  // Reopen it exactly as the front door would: the catalogue, then its source.
  const catalogue = await host.call('flow/catalog', { root: work }) as readonly { id: string; origin: string }[]
  const entry = catalogue.find((one) => one.id === 'my-shape' && one.origin === 'project')
  assert.ok(entry, 'the saved shape joins the project catalogue')
  const reopened = await host.call('flow/source', { root: work, id: 'my-shape' }) as string
  assert.equal(reopened, rendered.source, 'reading it back is the exact bytes that were saved')

  const started = await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source: reopened, vars: { task: 'Write it' } }) as FrontDoorPreview
  assert.ok(started.flow.token, JSON.stringify(started.flow.problems))
  const run = await host.call('flow/start-goal', { root: work, source: reopened, token: started.flow.token!, sentence: 'Write it', vars: { task: 'Write it' } }) as FlowExecution
  assert.deepEqual(run.document.format === 'agents' ? run.document.flow : null, expectedPolicy, 'the run itself carries the exact original policy')
})

test('Every time saves disarmed; the identical file, once committed, is what the existing Arm preview consents to', async (t) => {
  const { host, work } = await soloDesk(t, 'holdfake', { reviewer: 'read' })
  const draft = await host.call('authoring/triggers/draft', { id: 'nightly', on: 'schedule', opens: { agent: 'reviewer' } })
  const rendered = await host.call('authoring/triggers/render', { definitions: [draft] }) as { source: string; issues: readonly unknown[] }
  assert.deepEqual(rendered.issues, [])
  assert.match(rendered.source, /every: 60/, 'a fresh schedule draft starts disarmed at 60 minutes')

  const target = { kind: 'triggers' as const, origin: 'project' as const, root: work }
  const preview = await host.call('authoring/save/preview', { target, expected: null, source: rendered.source }) as { token: string | null; issues: readonly unknown[] }
  assert.ok(preview.token, JSON.stringify(preview.issues))
  const saved = await host.call('authoring/save/apply', { token: preview.token! }) as { state: string }
  assert.equal(saved.state, 'applied')

  // Uncommitted: Intake's own arming preview refuses, because only the
  // committed bytes are ever a candidate for consent.
  const beforeCommit = await host.call('trigger/preview', { root: work, id: 'nightly' }) as TriggerArmPreview
  assert.equal(beforeCommit.token, null)
  assert.equal(beforeCommit.workingCopyChanged, true)

  await git(work, 'add', '.harnessdesk/triggers.yml')
  await git(work, 'commit', '-q', '-m', 'declare the nightly trigger')

  const afterCommit = await host.call('trigger/preview', { root: work, id: 'nightly' }) as TriggerArmPreview
  assert.ok(afterCommit.token, JSON.stringify(afterCommit.problems))
  assert.equal(afterCommit.workingCopyChanged, false)
  const armed = await host.call('trigger/arm', { root: work, id: 'nightly', token: afterCommit.token! }) as TriggerView
  assert.equal(armed.state, 'armed')
})

/** A fresh desk: the Agents and flows that ship, one runtime, no configuration file anywhere, and a project with a branch. */
const freshDesk = async (t: TestContext, runtime: HoldFake | FakeRuntime) => {
  const stateDir = tempDir('hd-front-door-fresh-state-')
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), catalogRefreshMs: 0 })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  const work = await repo()
  const main = await git(work, 'rev-parse', 'HEAD')
  await git(work, 'checkout', '-q', '-b', 'feature')
  await writeFile(join(work, 'feature.txt'), 'the change under review\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'the change')
  const feature = await git(work, 'rev-parse', 'HEAD')
  // The person is back on main: the review must not care what is checked out.
  await git(work, 'checkout', '-q', 'main')
  await host.call('workspace/open', { path: work })
  return { host, work, main, feature }
}

test('one held-read runtime runs a fresh branch review: three held Seats, every one working at the branch’s head while main stays checked out, and the policy it ran saves exactly', async (t) => {
  // The shipped specialists prefer this runtime first; it holds read.
  const runtime = new HoldFake('claude-code')
  const { host, work, main, feature } = await freshDesk(t, runtime)
  const catalogue = await host.call('flow/catalog', { root: work }) as readonly { id: string; frontDoor?: { contexts?: readonly string[] } }[]
  const offered = catalogue.filter((one) => !one.frontDoor?.contexts || one.frontDoor.contexts.includes('branch')).map((one) => one.id)
  assert.ok(offered.includes('review'))
  assert.ok(!offered.includes('independent-review') && !offered.includes('fan-out'), 'no shape that opens with an edit step is offered for a branch')
  const source = await host.call('flow/source', { root: work, id: 'review' }) as string

  const context = { kind: 'branch' as const, root: work, branch: 'feature' }
  const focus = 'Double check fulfillment retries. Recorded test: pnpm test, exit 0.'
  const preview = await host.call('authoring/start/preview', { context, source, vars: { focus } }) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.equal(preview.target.head, feature)
  assert.equal(preview.target.independence, 'unknown', 'the branch’s author is not a Seat of this run')
  assert.equal(preview.vars['head'], feature)
  const seats = preview.flow.seats
  assert.equal(seats.length, 3)
  for (const one of seats) assert.deepEqual(one.plan.ceiling, { level: 'read', hold: 'held' })

  const run = await host.call('flow/start-goal', { root: work, source, token: preview.flow.token!, sentence: preview.sentence, vars: preview.vars }) as FlowExecution
  assert.equal(run.requireHeld, true)
  assert.deepEqual(run.target, { kind: 'branch', label: 'branch feature', base: null, head: feature, pr: null, dirty: false })
  const cards = await claimedOf(host, run.goal, 'specialists', 3, SPECIALIST_CLAIM_TIMEOUT_MS)
  for (const card of cards) {
    assert.match(card.title, new RegExp(feature), 'the card names the commit it reviews')
    assert.ok(card.detail?.includes(focus), 'each reviewer receives the shared brief')
  }

  const view = await host.call('goal/read', { goal: run.goal }) as GoalView
  assert.equal(view.goal.at, feature, 'the Goal is pinned to the reviewed commit')
  assert.equal(view.members.length, 3)
  for (const member of view.members) {
    assert.deepEqual(member.ceiling, { level: 'read', hold: 'held' })
    assert.notEqual(member.checkout.cwd, work, 'no Seat works in the project’s own checkout')
    assert.equal(await git(member.checkout.cwd, 'rev-parse', 'HEAD'), feature, `${member.checkout.cwd} is at the branch’s head`)
  }
  assert.equal(new Set(view.members.map((one) => one.checkout.cwd)).size, 3, 'each Seat has a checkout of its own')
  // The person's own checkout is exactly where they left it.
  assert.equal(await git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.equal(await git(work, 'rev-parse', 'HEAD'), main)

  // Three blind reviews on a board-only run: no reviewer reads another's before the round closes, and none can message another.
  const ran0 = run.document.format === 'agents' ? run.document.flow : null
  assert.equal(ran0?.messaging, 'board-only')
  const specialists = ran0?.roles.find((one) => one.id === 'specialists')
  assert.ok(specialists?.kind === 'agent' && specialists.blind !== false)
  // The round closes as any review round does, and hands the person their step.
  for (const card of cards) await host.call('team/intent', { room: run.goal, id: card.id, action: 'done', outcome: 'approve' } as never)
  const decide = await personCardOf(host, run.goal, 'decide')
  await host.call('team/intent', { room: run.goal, id: decide.id, action: 'done', outcome: 'done' } as never)
  await waitUntil(async () => ((await host.call('flow/execution', { run: run.id })) as FlowExecution).state === 'settled' ? true : null, 'settled')

  // "The flow this wrote": what ran saves byte for byte as the project's own file.
  const ran = await host.call('flow/execution/source', { run: run.id }) as { source: string }
  assert.equal(ran.source, source)
  const target = { kind: 'flow' as const, origin: 'project' as const, id: 'review', root: work }
  const save = await host.call('authoring/save/preview', { target, expected: null, source: ran.source }) as { token: string | null; issues: readonly unknown[] }
  assert.ok(save.token, JSON.stringify(save.issues))
  assert.equal((await host.call('authoring/save/apply', { token: save.token! }) as { state: string }).state, 'applied')
  assert.equal(await readFile(join(work, '.harnessdesk', 'flows', 'review.yml'), 'utf8'), source)
})

test('an asked fresh runtime refuses the same branch review truthfully: no token, every candidate’s reason, nothing opened', async (t) => {
  const runtime = new FakeRuntime({ id: runtimeId('claude-code') })
  const { host, work } = await freshDesk(t, runtime)
  const source = await host.call('flow/source', { root: work, id: 'review' }) as string
  const preview = await host.call('authoring/start/preview', { context: { kind: 'branch', root: work, branch: 'feature' }, source, vars: {} }) as FrontDoorPreview
  assert.equal(preview.flow.token, null)
  assert.equal(preview.flow.seats.length, 3)
  for (const one of preview.flow.seats) {
    assert.equal(one.plan.winner, null)
    assert.ok(one.plan.candidates.length > 0)
    // The runtime that is here is refused for not holding; every other preferred one says why it is not here.
    const here = one.plan.candidates.find((candidate) => candidate.seat.runtime === 'claude-code')
    assert.deepEqual(here?.reason, { kind: 'unheld', level: 'read', detail: null, required: true })
    for (const candidate of one.plan.candidates) assert.notEqual(candidate.reason, null, JSON.stringify(candidate))
  }
  assert.equal(runtime.sessions.size, 0, 'no conversation was opened')
  assert.deepEqual((await host.call('goal/list', {}) as readonly unknown[]).length, 0, 'no Goal was made')
})


test('a chat review refuses a replacement checkout containing the identical commits', async t => {
  const runtime = new HoldFake('codex')
  const { host, work, main, feature } = await freshDesk(t, runtime)
  const folder = await readWorkspaceFolder(work)
  if (!folder.identity) { t.skip('filesystem does not report folder identity'); return }
  const { source } = await host.call('authoring/read', { target: { kind: 'flow', root: work, origin: 'builtin', id: 'review' } }) as { source: string }
  const preview = await host.call('authoring/start/preview', { context: { kind: 'diff', root: work, from: main, to: feature }, source, vars: { focus: 'Check retry behavior' } }) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  const original = join(tempDir('hd-chat-original-'), 'checkout')
  await rename(work, original)
  try {
    await git(original, 'clone', '-q', '--no-local', original, work)
    assert.equal(await git(work, 'rev-parse', feature), feature)
    await assert.rejects(host.call('git/status', { root: work, expectedFolder: folder }), /folder changed|original folder/i)
    await assert.rejects(host.call('flow/start-goal', { root: work, expectedFolder: folder, source, vars: preview.vars, sentence: preview.sentence, token: preview.flow.token }), /folder changed|original folder/i)
    assert.equal(runtime.createOptions.length, 0, 'a replacement never opens a reviewer')
  } finally {
    await rm(work, { recursive: true, force: true })
    await rename(original, work)
  }
})
