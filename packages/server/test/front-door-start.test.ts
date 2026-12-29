import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CodexRuntime } from '@harnessdesk/adapter-codex'
import {
  NO_LIMITS, runtimeId, sessionId, OptionRefusedError, SeatRefusedError,
  type CapabilityGrant, type CeilingLevel, type FlowExecution, type FlowSeat, type FrontDoorPreview, type FlowPreview, type OptionValue, type SeatRecord, type Session, type SessionOptions,
} from '@harnessdesk/protocol'

import { Agents } from '../src/agents.js'
import { NOT_HELD } from '../src/ceilings/held-seat.js'
import type { SeatHold } from '../src/ceilings/hold.js'
import { sourceDigest } from '../src/flow-execution.js'
import { executionOf } from '../src/flow-recovery.js'
import { Host, StateStore } from '../src/index.js'
import { seatAgent } from '../src/methods/agents.js'
import type { HostContext } from '../src/methods/context.js'
import { MachineSeatingFile } from '../src/agent-seating-file.js'
import type { SeatedAs } from '../src/registry.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'
import { silent } from './fixtures/harness.js'
import { HoldFake, HoldSession } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

/*
 * A front-door start holds every Seat it ever opens to its ceiling: read back
 * as held, at exactly the previewed level, before it is kept and before any
 * brief, tool or card reaches it — its first round, every later round, and
 * every round after a restart. An ordinary start keeps phase 3's watched
 * behaviour exactly.
 */

const SHAPE = [
  'version: 2',
  'name: Read review',
  'roles:',
  '  reviewer: { kind: agent, uses: [reviewer], grant: read }',
  'seed: { role: reviewer, title: Review the change }',
  '',
].join('\n')

const desk = async (t: TestContext, prefer: string) => {
  const stateDir = tempDir('hd-front-door-state-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    builtinAgents: tempDir('hd-front-door-builtins-'),
    catalogRefreshMs: 0,
  })
  const holds = new HoldFake()
  const plain = new FakeRuntime()
  host.register(holds)
  host.register(plain)
  await host.start()
  t.after(() => host.dispose())
  const work = tempDir('hd-front-door-work-')
  await host.call('workspace/open', { path: work })
  await mkdir(join(stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'reviewer', 'AGENT.md'), `---\nname: Reviewer\nceiling: read\nanswers: [done]\nprefer: [${prefer}]\n---\nRead the diff.\n`, 'utf8')
  const sent: string[] = []
  holds.onSend = (session, text) => { sent.push(`holdfake ${session.id}: ${text.slice(0, 30)}`) }
  plain.onSend = (session, text) => { sent.push(`fake ${session.id}: ${text.slice(0, 30)}`) }
  return { host, holds, plain, work, sent }
}

test('asked never receives work', async (t) => {
  const { host, holds, work, sent } = await desk(t, 'holdfake')
  // The runtime declares it can hold read, so the dry run offers it and mints a strict token.
  const preview = (await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source: SHAPE, vars: {} })) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.flow.seats[0]?.plan.ceiling, { level: 'read', hold: 'held' })
  // …but once opened, its control reads back as something else: only asked.
  holds.habit = 'settlesElsewhere'
  const run = (await host.call('flow/start-goal', { root: work, source: SHAPE, token: preview.flow.token, sentence: preview.sentence })) as FlowExecution
  assert.equal(run.requireHeld, true)
  assert.equal(run.state, 'stalled')
  assert.match(run.reason ?? '', /could not be opened: [\s\S]*holdfake cannot enforce read-only access: Sandbox reads back as Full access, not Read only\. Choose another agent that supports this access\./)
  // Opened once, provisionally, and closed before anything was sent to it: no brief, no card, no Seat kept.
  assert.equal(holds.held.length, 1)
  assert.deepEqual(sent, [])
  assert.equal(host.registry.get(runtimeId('holdfake'), holds.held[0]!.id), undefined)
  const view = (await host.call('goal/read', { goal: run.goal })) as { members: readonly SeatRecord[] }
  assert.deepEqual(view.members, [])
})

test('ordinary start keeps watched semantics', async (t) => {
  const { host, plain, work, sent } = await desk(t, 'fake')
  // The front door refuses a runtime that can only ask: no start token, with the candidate named.
  const strict = (await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source: SHAPE, vars: {} })) as FrontDoorPreview
  assert.equal(strict.flow.token, null)
  assert.deepEqual(strict.flow.seats[0]?.plan.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: null, required: true }])
  assert.deepEqual(strict.flow.seats[0]?.plan.candidates[0]?.fix, { kind: 'seats' }, 'the fix is a seat that can hold, never this Mac’s setting')
  // The ordinary dry run on this Mac's watched default still seats it, and says asked — never held.
  const preview = (await host.call('flow/preview', { root: work, source: SHAPE })) as FlowPreview
  assert.ok(preview.token, JSON.stringify(preview.problems))
  assert.deepEqual(preview.seats[0]?.plan.ceiling, { level: 'read', hold: 'asked' })
  const run = (await host.call('flow/start-goal', { root: work, source: SHAPE, token: preview.token, sentence: 'Review' })) as FlowExecution
  assert.equal(run.requireHeld, undefined)
  assert.equal(run.state, 'running', run.reason ?? '')
  const view = (await host.call('goal/read', { goal: run.goal })) as { members: readonly SeatRecord[] }
  assert.equal(view.members.length, 1)
  assert.deepEqual(view.members[0]?.ceiling, { level: 'read', hold: 'asked' })
  assert.equal(plain.sessions.size, 1)
  assert.ok(sent.some((one) => one.startsWith('fake ')), 'the brief was handed over')
})

// The same fake `packages/server/test/agent-seat.test.ts` runs the real Codex
// adapter against.
const CODEX_FAKE = fileURLToPath(new URL('../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url))

/*
 * `HoldFake` above proves the mechanism; this proves it against a real
 * adapter and its own fake process. Every shipped shape's `grant` is `read`
 * or `edit` (`packages/server/flows/*.yml`), both levels `CODEX_CEILINGS`
 * declares (`packages/adapter-codex/src/runtime.ts`), so a front-door start
 * seating Codex for either should hold — not just ask — exactly as it would
 * for the real binary.
 *
 * This is not, by itself, the fake-agent rig: `script/shots/seed.mjs`
 * registers every cast member, `codex` included, as the same uniform ACP
 * fixture (`script/shots/agent.mjs`), which — like every ACP adapter,
 * documented in `docs/agent-capabilities.md` — gives no reliable ceiling
 * read-back at all. `script/shots-front-door.test.mjs` is the test that
 * proves the rig itself: staged with the real `seed.mjs`, in the one existing
 * mode (`HD_SHOTS_NATIVE_CODEX=1`) where the reserved `codex` id is freed for
 * the real built-in adapter — over this same fixture — to answer instead.
 * Refs #927: making that the rig's own default, or building the front-door
 * scene the issue's routing comment also asks for, is screenshot-rig work
 * this lane leaves alone.
 */
test('a front-door start over the real Codex adapter and its fake seats every role held (#927)', async (t) => {
  const stateDir = tempDir('hd-front-door-codex-state-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    builtinAgents: tempDir('hd-front-door-codex-builtins-'),
    catalogRefreshMs: 0,
  })
  const runtime = new CodexRuntime({ binaryPath: CODEX_FAKE, clientName: 'harnessdesk-test' })
  host.register(runtime)
  await host.start()
  await runtime.start()
  t.after(async () => {
    await runtime.dispose()
    await host.dispose()
  })
  const work = tempDir('hd-front-door-codex-work-')
  await host.call('workspace/open', { path: work })
  await mkdir(join(stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(
    join(stateDir, 'agents', 'reviewer', 'AGENT.md'),
    '---\nname: Reviewer\nceiling: read\nanswers: [done]\nprefer: [codex]\n---\nRead the diff.\n',
    'utf8',
  )

  // The dry preview already reads back held — never merely asked — because
  // Codex's own control set (`permissions`, `approvalsReviewer`) is one the
  // fake's `thread/settings/update` genuinely applies and reports back.
  const preview = (await host.call('authoring/start/preview', {
    context: { kind: 'project', root: work },
    source: SHAPE,
    vars: {},
  })) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  assert.deepEqual(preview.flow.seats[0]?.plan.ceiling, { level: 'read', hold: 'held' })

  const run = (await host.call('flow/start-goal', {
    root: work,
    source: SHAPE,
    token: preview.flow.token,
    sentence: preview.sentence,
  })) as FlowExecution
  assert.equal(run.state, 'running', run.reason ?? '')
  const view = (await host.call('goal/read', { goal: run.goal })) as { members: readonly SeatRecord[] }
  assert.equal(view.members.length, 1)
  assert.deepEqual(view.members[0]?.ceiling, { level: 'read', hold: 'held' })
})

/** `seatAgent` itself, on the host's seating path, with the hold, the Seat record and the brief as ports a test drives. */
const seating = async (options: {
  readonly hold: (level: CeilingLevel) => SeatHold
  readonly recordFails?: string
  readonly prefer?: string
  /** The limits the seating is carried, and what holding them answers: why one is only asked, null when all are held, or an error. */
  readonly limits?: CapabilityGrant
  readonly holdLimits?: (grant: CapabilityGrant) => string | null | Error
}) => {
  const root = tempDir('hd-front-door-seat-')
  const user = join(root, 'user')
  await mkdir(join(user, 'reviewer'), { recursive: true })
  await writeFile(join(user, 'reviewer', 'AGENT.md'), `---\nname: Reviewer\nceiling: read\nprefer: [${options.prefer ?? 'holds'}]\n---\nRead the diff.\n`, 'utf8')
  const roster = new Agents({ user, builtin: join(root, 'builtin') })
  const steps: string[] = []
  const runtime = (id: string) => ({
    info: { id: runtimeId(id), capabilities: { account: true }, presentation: { name: id }, ceilings: { read: { settings: [], how: 'Read-only sandbox' } } },
    health: () => ({ state: 'ready' }),
    getAccount: async () => ({ accounts: [{ kind: 'apiKey', label: 'key' }], signInMethods: [] }),
    listModels: async () => [],
  })
  const runtimes = new Map([['holds', runtime('holds')], ['other', runtime('other')]])
  let opened = 0
  const carried: CapabilityGrant[] = []
  const ctx = {
    state: { state: { preferences: {} } },
    evidence: {
      seats: {
        opened: async (input: { session: { runtime: string; sessionId: string } }) => {
          steps.push(`record ${input.session.sessionId}`)
          if (options.recordFails) throw new Error(options.recordFails)
          return { id: `seat-${input.session.sessionId}` }
        },
      },
    },
    agents: { list: (project?: string) => roster.list(project), read: (id: string, project?: string) => roster.read(id, project) },
    seating: new MachineSeatingFile(join(root, 'seating.json')),
    runtimes: { get: (id: string) => runtimes.get(id), infoOf: (one: { info: unknown }) => one.info, metered: () => [...runtimes.values()] },
    // A Seat's folders are put as real paths before they are held (`limitsOf`); these have no links to follow.
    workspaces: { realPath: async (path: string) => path },
    options: { seatReadDeadlineMs: 1_000 },
    logger: { warn: () => {} },
    usage: () => ({ reports: async () => [], cached: () => null }),
    seats: {
      open: async (seat: FlowSeat) => {
        opened += 1
        steps.push(`open ${seat.runtime} s${opened}`)
        return { runtime: seat.runtime, sessionId: `s${opened}`, running: { model: 'm', effort: null, thinking: false, thinkingFixed: null }, label: seat.runtime }
      },
      hold: async (_runtime: string, id: string, level: CeilingLevel) => { steps.push(`hold ${id} ${level}`); return options.hold(level) },
      holdLimits: async (_runtime: string, id: string, grant: CapabilityGrant) => {
        steps.push(`limits ${id}`)
        carried.push(grant)
        const answer = options.holdLimits?.(grant) ?? null
        if (answer instanceof Error) throw answer
        return answer
      },
      // Asked once more before the Seat is kept: nothing here answers late.
      limitsUnsettled: () => null,
      order: async (_runtime: string, id: string) => { steps.push(`brief ${id}`) },
      retire: async (_runtime: string, id: string) => { steps.push(`retire ${id}`) },
      discard: async (_runtime: string, id: string) => { steps.push(`discard ${id}`); return null },
      recordAgent: (runtime: string, id: string, seated: SeatedAs): Session => {
        steps.push(`expose ${id}`)
        return { id: sessionId(id), runtime: runtimeId(runtime), cwd: '/tmp/x', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, settings: { cwd: '/tmp/x', ...seated }, turns: [], itemsLoaded: true } as unknown as Session
      },
    },
  } as unknown as HostContext
  const seat = () => seatAgent(ctx, { id: 'reviewer', cwd: '/tmp/x' }, { board: 'goal-1', role: null, grant: { kind: 'ceiling', level: 'read' }, requireHeld: true, ...(options.limits ? { limits: options.limits } : {}) })
  return { steps, seat, carried }
}

test('broader readback is refused', async () => {
  // Previewed at read; the runtime's readback says it holds merge. Held, but not what was shown: closed, never kept.
  const { steps, seat } = await seating({ hold: () => ({ ceiling: { level: 'merge', hold: 'held' }, how: 'Full access', why: null }) })
  await assert.rejects(seat(), (error: unknown) => {
    assert.ok(error instanceof SeatRefusedError)
    assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: 'it reads back holding merge, not read', required: true }])
    return true
  })
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'discard s1'])
  // Held at exactly the previewed level, it is kept, and only then briefed and exposed.
  const exact = await seating({ hold: (level) => ({ ceiling: { level, hold: 'held' }, how: 'Read-only sandbox', why: null }) })
  await exact.seat()
  assert.deepEqual(exact.steps, ['open holds s1', 'hold s1 read', 'record s1', 'brief s1', 'expose s1'])
})

/** What a Seat is carried to hold beyond its level: a folder list a runtime only asks of its agent. */
const LIMITS: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
const heldAtLevel = (level: CeilingLevel): SeatHold => ({ ceiling: { level, hold: 'held' }, how: 'Read-only sandbox', why: null })

test('a Seat carried limits that are only asked is refused and closed before its brief, and the refusal says why', async () => {
  const { steps, seat, carried } = await seating({ hold: heldAtLevel, limits: LIMITS, holdLimits: () => 'It may also change /x.' })
  await assert.rejects(seat(), (error: unknown) => {
    assert.ok(error instanceof SeatRefusedError)
    assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: 'It may also change /x.', required: true }])
    return true
  })
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'discard s1'], 'closed before anything is recorded, ordered or exposed')
  assert.deepEqual(carried, [LIMITS], 'what was held is the grant it was carried, as it was')
})

test('a Seat carried limits that are held everywhere is kept, and one carried none is not asked to hold any', async () => {
  const held = await seating({ hold: heldAtLevel, limits: LIMITS })
  await held.seat()
  assert.deepEqual(held.steps, ['open holds s1', 'hold s1 read', 'limits s1', 'record s1', 'brief s1', 'expose s1'])
  const plain = await seating({ hold: heldAtLevel })
  await plain.seat()
  assert.deepEqual(plain.steps, ['open holds s1', 'hold s1 read', 'record s1', 'brief s1', 'expose s1'], 'a Seat with no limits to hold sets nothing more')
})

test('a Seat whose limits cannot be held at all is refused and closed too, with what went wrong said', async () => {
  const { steps, seat } = await seating({ hold: heldAtLevel, limits: LIMITS, holdLimits: () => new Error('the agent went away') })
  await assert.rejects(seat(), (error: unknown) => {
    assert.ok(error instanceof SeatRefusedError)
    assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: 'Its limits could not be held: the agent went away', required: true }])
    return true
  })
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'limits s1', 'discard s1'])
})

test('a Seat whose level is not held is refused for its level before its limits are asked of it again', async () => {
  const { steps, seat } = await seating({ hold: (level) => ({ ceiling: { level, hold: 'asked' }, how: null, why: 'Sandbox reads back as Full access, not Read only' }), limits: LIMITS, holdLimits: () => 'It may also change /x.' })
  await assert.rejects(seat(), (error: unknown) => {
    assert.ok(error instanceof SeatRefusedError)
    assert.deepEqual(error.wireData.candidates.map((one) => one.reason), [{ kind: 'unheld', level: 'read', detail: 'Sandbox reads back as Full access, not Read only', required: true }])
    return true
  })
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'discard s1'], 'its limits are not asked of a seat that is already refused for its level')
})

test('durability failure closes provisional seat', async () => {
  const { steps, seat } = await seating({
    hold: (level) => ({ ceiling: { level, hold: 'held' }, how: 'Read-only sandbox', why: null }),
    recordFails: 'the evidence store is full',
  })
  await assert.rejects(seat(), /its Seat record could not be written, so the conversation was closed: the evidence store is full/)
  // The record was awaited before anything else: no brief, no exposure to the desk's tools, and the conversation let go.
  assert.deepEqual(steps, ['open holds s1', 'hold s1 read', 'record s1', 'retire s1'])
})

/** `HoldFake` with an effort control, and the ways an agent can fail to take what nobody chose. */
/**
 * How a thinking switch goes with the model: `second-cannot`, only the agent's own model can think; `second-stuck`, the
 * other model comes up thinking and will not stop.
 */
type Thinking = 'second-cannot' | 'second-stuck'

const thinkingSwitch = (mode: Thinking, model: string, on: boolean) => ({
  type: 'boolean' as const, id: 'thinking', category: 'other' as const, label: 'Thinking',
  currentValue: model === 'fake-2' ? mode === 'second-stuck' : on,
  ...(model === 'fake-2' && mode === 'second-cannot' ? { disabled: 'This model cannot think' } : {}),
})

class EffortSession extends HoldSession {
  effort = 'max'
  control = 'effort'
  thinks: Thinking | null = null
  thinking = false
  model = 'fake-1'

  override options() {
    return [...super.options(), {
      type: 'select' as const, id: this.control, category: 'thought_level' as const, label: 'Effort', currentValue: this.effort,
      choices: ['low', 'max'].map((value) => ({ value, label: value })),
    }, ...(this.thinks ? [thinkingSwitch(this.thinks, this.model, this.thinking)] : [])]
  }

  override async setOption(id: string, value: OptionValue): Promise<void> {
    if (id === this.control) this.effort = String(value)
    else if (id === 'thinking') {
      if (this.model === 'fake-2') throw new Error('this model always thinks')
      this.thinking = value === true
    } else await super.setOption(id, value)
  }
}

class EffortFake extends HoldFake {
  /** The name the agent gives its effort control. */
  control = 'effort'
  /** A model it lists and then will not open a conversation on. */
  wontOpen: string | null = null
  /** Asked what a new conversation would offer, it never answers. */
  silentOptions = false
  /** Asked for its models, it fails: the desk then holds no list for it. */
  unlisted = false
  /** What every conversation it is asked to open fails with. */
  opensWith: Error | null = null
  thinks: Thinking | null = null

  override async listModels() {
    if (this.unlisted) throw new Error('the model list did not answer')
    return super.listModels()
  }

  override async defaultSessionOptions(cwd?: string, values: Readonly<Record<string, OptionValue>> = {}) {
    if (this.silentOptions) return new Promise<never>(() => {})
    const { [this.control]: effort, thinking, ...others } = values
    return [...await super.defaultSessionOptions(cwd, others), {
      type: 'select' as const, id: this.control, category: 'thought_level' as const, label: 'Effort', currentValue: String(effort ?? 'max'),
      choices: ['low', 'max'].map((value) => ({ value, label: value })),
    }, ...(this.thinks ? [thinkingSwitch(this.thinks, String(values['model'] ?? 'fake-1'), thinking === true)] : [])]
  }

  override async createSession(options: SessionOptions) {
    this.createOptions.push(options)
    if (this.opensWith !== null) throw this.opensWith
    if (this.wontOpen !== null && options.model === this.wontOpen) throw new Error(`${this.wontOpen} is not available to this account`)
    const id = sessionId(`effort-session-${this.createOptions.length}`)
    const model = options.model ?? 'fake-1'
    const session = new EffortSession(this, id, { cwd: options.cwd, model }, { model, tone: 'plain', uppercase: false }, this)
    session.control = this.control
    session.thinks = this.thinks
    session.model = model
    session.thinking = options.options?.['thinking'] === true
    session.effort = String(options.options?.[this.control] ?? 'max')
    this.sessions.set(String(id), session)
    this.minted.set(String(id), options.cwd)
    this.held.push(session)
    this.emit({ type: 'session/started', session: session.snapshot() })
    return session
  }
}

const STARTS = { holdfake: { model: 'fake-2', effort: 'low' } }

/** A front-door dry run that was told `starts`, then Start. */
const chosen = async (
  t: TestContext, source: string,
  given: {
    readonly starts?: Readonly<Record<string, { model: string; effort?: string }>>
    readonly agent?: Partial<Pick<EffortFake, 'control' | 'wontOpen' | 'silentOptions' | 'opensWith' | 'thinks'>>
    readonly deadline?: number
    /** Between the dry run and Start. */
    readonly meanwhile?: (agent: EffortFake) => void
    readonly ends?: 'running' | 'stalled'
    /** A step that commits needs a Git project with a first commit. */
    readonly git?: boolean
  } = {},
) => {
  const stateDir = tempDir('hd-front-door-starts-state-')
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    builtinAgents: tempDir('hd-front-door-starts-builtins-'),
    catalogRefreshMs: 0,
    ...(given.deadline ? { seatReadDeadlineMs: given.deadline } : {}),
  })
  const holds = Object.assign(new EffortFake(), given.agent)
  host.register(holds)
  await host.start()
  t.after(() => host.dispose())
  const work = tempDir('hd-front-door-starts-work-')
  if (given.git) {
    for (const args of [['init', '-q'], ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-q', '--allow-empty', '-m', 'first']]) execFileSync('git', args, { cwd: work })
  }
  await host.call('workspace/open', { path: work })
  await mkdir(join(stateDir, 'agents', 'reviewer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'reviewer', 'AGENT.md'), '---\nname: Reviewer\nceiling: read\nanswers: [done]\nprefer: [holdfake]\n---\nRead the diff.\n', 'utf8')
  await mkdir(join(stateDir, 'agents', 'builder'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'builder', 'AGENT.md'), '---\nname: Builder\nceiling: edit\nanswers: [done]\nprefer: [holdfake]\n---\nBuild it.\n', 'utf8')
  const starts = given.starts ?? STARTS
  const preview = (await host.call('authoring/start/preview', { context: { kind: 'project', root: work }, source, vars: {}, starts })) as FrontDoorPreview
  assert.ok(preview.flow.token, JSON.stringify(preview.flow.problems))
  given.meanwhile?.(holds)
  const run = (await host.call('flow/start-goal', { root: work, source, token: preview.flow.token, sentence: preview.sentence })) as FlowExecution
  assert.equal(run.state, given.ends ?? 'running', run.reason ?? '')
  const view = (await host.call('goal/read', { goal: run.goal })) as { members: readonly SeatRecord[] }
  const plan = preview.flow.seats[0]!.plan
  const opened = holds.createOptions.at(-1)!
  return { host, holds, run, members: view.members, winner: plan.candidates[plan.winner!]!, opened: { model: opened.model, options: opened.options }, seat: view.members[0]?.seat }
}

test('a role nobody chose a model for starts on what the dialog said it would', async (t) => {
  const { winner, opened, seat } = await chosen(t, SHAPE)
  // The dry run holds it, and still says nobody chose it.
  assert.deepEqual(winner.seat, { runtime: 'holdfake' })
  assert.deepEqual({ model: winner.starts?.model, effort: winner.starts?.effort }, { model: 'fake-2', effort: 'low' })
  assert.match(winner.label, /Fake Two/)
  assert.deepEqual(opened, { model: 'fake-2', options: { effort: 'low' } })
  assert.deepEqual(seat, { runtime: 'holdfake', model: 'fake-2', effort: 'low' })
})

test('a model the Flow names for a role stays as it is', async (t) => {
  const named = SHAPE.replace('grant: read }', 'grant: read, seats: [{ runtime: holdfake, model: fake-1 }] }')
  const { opened, seat } = await chosen(t, named)
  assert.deepEqual(opened, { model: 'fake-1', options: {} })
  assert.deepEqual(seat, { runtime: 'holdfake', model: 'fake-1' })
})

test('an agent whose effort control has another name opens on the model alone', async (t) => {
  const { opened, seat } = await chosen(t, SHAPE, { agent: { control: 'thinking_level' } })
  assert.deepEqual(opened, { model: 'fake-2', options: {} })
  assert.deepEqual(seat, { runtime: 'holdfake', model: 'fake-2' })
})

test('an agent slow to say what it offers does not hold up Start for a model nobody chose', async (t) => {
  const { opened } = await chosen(t, SHAPE, { agent: { silentOptions: true }, deadline: 250 })
  assert.equal(opened.model, 'fake-2')
})

test('a role whose Flow names only an effort opens as before', async (t) => {
  const effortOnly = SHAPE.replace('grant: read }', 'grant: read, seats: [{ runtime: holdfake, effort: low }] }')
  const { winner, opened, seat } = await chosen(t, effortOnly)
  assert.equal(winner.starts, undefined)
  assert.deepEqual(opened, { model: undefined, options: { effort: 'low' } })
  assert.deepEqual(seat, { runtime: 'holdfake', effort: 'low' })
})

test('a model the desk cannot check is left out, and the seat opens as before', async (t) => {
  const { winner, opened, seat } = await chosen(t, SHAPE, { starts: { holdfake: { model: 'gone', effort: 'low' } } })
  // Offered and not usable, which a surface says apart from never offered.
  assert.equal(winner.starts, null)
  assert.deepEqual(opened, { model: undefined, options: {} })
  assert.deepEqual(seat, { runtime: 'holdfake' })
})

test('a model nobody chose that will not open never keeps the seat shut', async (t) => {
  const { opened, seat } = await chosen(t, SHAPE, { agent: { wontOpen: 'fake-2' } })
  assert.deepEqual(opened, { model: undefined, options: {} })
  assert.deepEqual(seat, { runtime: 'holdfake' })
})

test('a seat that asks for thinking and names no model holds nothing, and opens at once on the agent’s own', async (t) => {
  const thinks = SHAPE.replace('grant: read }', 'grant: read, seats: [{ runtime: holdfake, thinking: true }] }')
  const { holds, winner, opened, seat } = await chosen(t, thinks, { agent: { thinks: 'second-cannot' } })
  assert.equal(winner.starts, undefined)
  assert.equal(holds.createOptions.length, 1)
  assert.deepEqual(opened, { model: undefined, options: { thinking: true } })
  assert.deepEqual(seat, { runtime: 'holdfake', thinking: true })
})

test('a held model that will not stop thinking does not keep the seat shut', async (t) => {
  const { opened, seat } = await chosen(t, SHAPE, { agent: { thinks: 'second-stuck' } })
  assert.equal(opened.model, undefined)
  assert.deepEqual(seat, { runtime: 'holdfake' })
})

test('a held model is tried when the list does not answer as the seat opens', async (t) => {
  const { opened, seat } = await chosen(t, SHAPE, { meanwhile: (agent) => { agent.unlisted = true } })
  assert.deepEqual(opened, { model: 'fake-2', options: { effort: 'low' } })
  assert.deepEqual(seat, { runtime: 'holdfake', model: 'fake-2', effort: 'low' })
})

test('a later round opens on the held model when the list does not answer at that moment', async (t) => {
  const { host, holds, run, members } = await chosen(t, BUILD_THEN_REVIEW, { git: true })
  assert.equal(holds.createOptions.length, 1)
  holds.unlisted = true
  const builder = members[0]!.session
  await host.teamPlane.complete(1, { outcome: 'done' }, { runtime: builder.runtime, sessionId: sessionId(builder.sessionId) })
  for (let waited = 0; holds.createOptions.length < 2 && waited < 10_000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
  const reviewer = holds.createOptions[1]
  assert.ok(reviewer, `no later round opened for ${run.goal}`)
  assert.deepEqual({ model: reviewer.model, options: reviewer.options }, { model: 'fake-2', options: { effort: 'low' } })
})

for (const [why, failure, tries] of [
  ['a sign-in it wants', Object.assign(new Error('Sign in first.'), { signInRefused: true }), 1],
  ['another control it refuses', new OptionRefusedError('No sandbox here.', 'sandbox', 'read-only', true), 1],
  ['the model it refuses', new OptionRefusedError('No such model.', 'model', 'fake-2', false), 2],
] as const) {
  test(`an agent that cannot open because of ${why} is not asked again for what could not change it`, async (t) => {
    const { holds } = await chosen(t, SHAPE, { agent: { opensWith: failure }, ends: 'stalled' })
    assert.equal(holds.createOptions.length, tries)
  })
}

const BUILD_THEN_REVIEW = `
version: 2
name: Build then review
roles:
  builder: { kind: agent, uses: [builder], grant: edit }
  reviewer: { kind: agent, uses: [reviewer], grant: read }
seed: { role: builder, title: Build it }
rules:
  - { id: review, on: builder, then: { role: reviewer, title: Review it } }
`

test('later and recovered rounds keep strict admission', async (t) => {
  const rig = await goalRig(t)
  const agents = [agent('builder', ['done']), agent('reviewer', ['done'])]
  const started = await rig.flows.startGoal({
    root: '/repo', sentence: 'Build and review', source: BUILD_THEN_REVIEW, sourcePath: null, compiled: rig.compile(BUILD_THEN_REVIEW, agents),
    requireHeld: true,
    starts: { alpha: { model: 'usual', effort: 'medium' } },
    authorization: { sourceDigest: sourceDigest(BUILD_THEN_REVIEW), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' },
  })
  assert.equal(started.requireHeld, true)
  assert.deepEqual(rig.strictAsks, [true], 'the seed Seat was opened held-only')
  const [build] = rig.board(started.goal).intents
  assert.equal(build?.state, 'claimed')
  // A fresh process: the engine reads the run back from disk alone.
  const restarted = await rig.restart()
  assert.equal(restarted.flows.executionOf(started.id)?.requireHeld, true)
  // The reviewer's runtime can no longer hold: its round refuses rather than seating asked.
  rig.holdsCeilings = false
  await rig.team.complete(build!.id, { outcome: 'done', note: 'BUILT-IT' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.deepEqual(rig.strictAsks, [true, true], 'the later round asked for held Seats too')
  // What the dialog showed is kept with the run, so a later round, after a restart too, is told the same.
  assert.deepEqual(rig.startsAsked, [{ alpha: { model: 'usual', effort: 'medium' } }, { alpha: { model: 'usual', effort: 'medium' } }])
  const run = restarted.flows.executionOf(started.id)!
  assert.equal(run.state, 'stalled')
  assert.match(run.reason ?? '', new RegExp(NOT_HELD.replace(/[.]/g, '\\.')))
  // What the first round did is kept: its card, its outcome, its note, its Seat.
  const kept = rig.board(started.goal).intents.find((one) => one.id === build!.id)
  assert.equal(kept?.state, 'done')
  assert.equal(kept?.note, 'BUILT-IT')
  assert.equal(rig.seats.get('seat-1')?.closed, null)
  assert.deepEqual([...rig.orderTexts.keys()], ['seat-1'], 'nothing was ordered to a Seat the later round could not hold')
})

test('a reused empty Goal is reserved before dispatch, and a lost race starts nothing', async (t) => {
  const rig = await goalRig(t)
  const agents = [agent('builder', ['done']), agent('reviewer', ['done'])]
  const existing = await rig.team.createRoom('/repo', 'An empty Goal')
  const request = (revision: number) => ({
    root: '/repo', sentence: 'Build and review', source: BUILD_THEN_REVIEW, sourcePath: null, compiled: rig.compile(BUILD_THEN_REVIEW, agents),
    requireHeld: true as const, goal: { id: existing.id, revision },
    authorization: { sourceDigest: sourceDigest(BUILD_THEN_REVIEW), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' as const },
  })
  // The Goal took work since the preview: the reservation refuses, and nothing outside the desk happened.
  rig.reserve = async () => { throw new Error('This Goal changed or already has work. Open it before starting a shape.') }
  await assert.rejects(rig.flows.startGoal(request(0)), /already has work/)
  assert.equal(rig.events.length, 0, 'no Goal was made, no Seat opened, no lane')
  assert.equal(rig.strictAsks.length, 0)
  // Reserved: the run lands on that Goal — no second Goal — and seats held-only.
  rig.reserve = async () => {}
  const run = await rig.flows.startGoal(request(0))
  assert.equal(run.goal, existing.id)
  assert.deepEqual(rig.events.slice(0, 2), [`reserve:${existing.id}:${run.id}`, 'open:seat-1'])
  assert.equal(rig.events.some((one) => one.startsWith('goal:')), false)
  assert.deepEqual(rig.strictAsks, [true])
  // An ordinary start cannot name a Goal to land on, and a held one must say where it came from.
  await assert.rejects(rig.flows.startGoal({ ...request(1), requireHeld: undefined as never, authorization: { ...request(1).authorization, start: undefined as never } }), /Only a front-door start reuses an existing Goal/)
  await assert.rejects(rig.flows.startGoal({ ...request(1), authorization: { ...request(1).authorization, start: undefined as never } }), /does not match where it came from/)
})

test('a reserved run that stops before its first round lets its Goal go, so a later start can reserve it again', async (t) => {
  const rig = await goalRig(t)
  const agents = [agent('builder', ['done']), agent('reviewer', ['done'])]
  const existing = await rig.team.createRoom('/repo', 'An empty Goal')
  const request = (revision: number) => ({
    root: '/repo', sentence: 'Build and review', source: BUILD_THEN_REVIEW, sourcePath: null, compiled: rig.compile(BUILD_THEN_REVIEW, agents),
    requireHeld: true as const, goal: { id: existing.id, revision },
    authorization: { sourceDigest: sourceDigest(BUILD_THEN_REVIEW), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' as const },
  })
  rig.reserve = async () => {}
  // Reserved, then refused before any round opens: nothing seeded, the run waits for a person.
  rig.dispatch = { ok: false, reason: 'This Goal is not ready for work yet.' }
  const run = await rig.flows.startGoal(request(0))
  assert.equal(run.goal, existing.id)
  assert.equal(run.state, 'stalled')
  assert.deepEqual(run.rounds, [])
  assert.equal(rig.goals.get(existing.id), run.id, 'still reserved while the run waits to be looked at')
  // In a fresh process the stalled run is read back, still holding its Goal; the person's Stop lets it go.
  const restarted = await rig.restart()
  await restarted.flows.stopRun(run.id)
  assert.ok(rig.events.includes(`unreserve:${existing.id}:${run.id}`), rig.events.join(', '))
  assert.equal(rig.goals.has(existing.id), false)
  // A reservation that throws after it may have landed is let go too, and the run records why.
  rig.dispatch = { ok: true }
  rig.reserve = async (input) => {
    rig.goals.set(input.goal, input.run)
    throw new Error('The Goal view could not be read after it was reserved.')
  }
  await assert.rejects(rig.flows.startGoal(request(1)), /could not be read after it was reserved/)
  assert.equal(rig.goals.has(existing.id), false, 'no reservation outlives a start that did not take')
})

test('a run pinned to one commit hands no work to a Seat whose checkout is anywhere else', async (t) => {
  const rig = await goalRig(t)
  const agents = [agent('builder', ['done']), agent('reviewer', ['done'])]
  const head = 'a'.repeat(40)
  const request = {
    root: '/repo', sentence: 'Review the branch', source: BUILD_THEN_REVIEW, sourcePath: null, compiled: rig.compile(BUILD_THEN_REVIEW, agents),
    requireHeld: true as const,
    target: { kind: 'branch' as const, label: 'branch feature', base: null, head, pr: null, dirty: false },
    authorization: { sourceDigest: sourceDigest(BUILD_THEN_REVIEW), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' as const },
  }
  // The Seat opens on what the project has checked out, not on the branch.
  rig.heads.set('/repo', { at: 'b'.repeat(40), dirty: false })
  const run = await rig.flows.startGoal(request)
  assert.equal(run.state, 'stalled')
  assert.match(run.reason ?? '', /did not open at the commit this run reviews, so it was given no work/)
  assert.deepEqual([...rig.orderTexts.keys()], [], 'no card, brief or order reached it')
  assert.ok(rig.events.includes('release:seat-1'), 'the Seat it opened was let go')
  // At the reviewed commit, the same start hands the card over.
  rig.heads.set('/repo', { at: head, dirty: false })
  const second = await rig.flows.startGoal(request)
  assert.equal(second.state, 'running', second.reason ?? '')
  assert.deepEqual(second.target, request.target)
  assert.deepEqual([...rig.orderTexts.keys()], ['seat-2'])
  // Read back in a fresh process with its target; a record whose target cannot be described is not read at all.
  const restarted = await rig.restart()
  assert.deepEqual(restarted.flows.executionOf(second.id)?.target, request.target)
  const stored = JSON.parse(JSON.stringify(restarted.executions.stored(second.id)))
  assert.doesNotThrow(() => executionOf(stored))
  for (const target of [{ ...request.target, head: 'HEAD' }, { ...request.target, kind: 'working-diff' }, { ...request.target, pr: '7' }]) {
    assert.throws(() => executionOf({ ...stored, target }), /names a start target it cannot describe/, JSON.stringify(target))
  }
  assert.throws(() => executionOf({ ...stored, authorization: { ...stored.authorization, start: undefined }, requireHeld: undefined }), /start target/)
  // A person's own Goal was never pinned: a review of a commit refuses to land on one.
  const existing = await rig.team.createRoom('/repo', 'An empty Goal')
  rig.reserve = async () => {}
  await assert.rejects(rig.flows.startGoal({ ...request, goal: { id: existing.id, revision: 0 } }), /starts a Goal of its own/)
})
