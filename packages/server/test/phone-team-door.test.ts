import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { approvalId, runtimeId, sessionId, type Approval, type EvidenceRecord, type FlowEntry, type FlowExecution, type FlowPreview, type FlowStartedBy, type PhoneTier, type PhoneWorkItem, type WireNotification } from '@harnessdesk/protocol'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { PhoneFlowDoor, phoneFlowRevision } from '../src/phone-flow-door.js'
import { phoneLinkOff, PHONE_POLICY, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'
import { PhoneStarts } from '../src/phone-starts.js'
import { PhoneWork, type PhoneTeamRunSource } from '../src/phone-work.js'

/*
 * The phone's door to a saved Flow, asked the way a phone asks: the real link (tiers, the device it proved, removal),
 * the real wire methods and validators, the real door and its remembered keys. What the desk's Flow engine would do
 * is scripted through the door's ports, so every start here is one the test can count.
 */

const RT = runtimeId('agent-a')
const CWD = '/home/dev/acme-app'
const PROJECT = 'acme-app'
const FLOW = 'write-check-review'
const GOAL = 'Fix the reconnect banner'

const SOURCE = [
  'version: 2',
  'name: Write, check and review',
  'summary: One writes, the checks run, a fresh reviewer reads.',
  'inputs:',
  '  work: { label: Task }',
  'roles:',
  '  writer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  '  reviewer: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [writer] }',
  '  referee: { kind: person, outcomes: [merged, dropped], review: true }',
  'complete: { referee: [merged, dropped] }',
  'seed: { role: writer, title: "{{work}}" }',
  'rules:',
  '  - { id: to-verify, on: writer, when: { every: [committed] }, then: { role: verify, title: Check the change } }',
  '  - { id: to-review, on: verify, when: { every: [pass] }, then: { role: reviewer, title: Review the change } }',
  '  - { id: to-person, on: reviewer, when: { every: [approve] }, then: { role: referee, title: Merge the reviewed change } }',
  'messaging: board-only',
  'wait: 240',
  'budget: { rounds: 7, without-progress: 2 }',
  '',
].join('\n')

const TEAM = 'goal-1'
const SEAT = sessionId('seat-1')
const COMMIT = 'a'.repeat(40)
const TEAM_ITEM: PhoneWorkItem = { id: TEAM, kind: 'team', title: GOAL, stage: 'working', stageReason: 'running', phase: 'running', line: 'Building', updatedAt: 1,
  team: { stage: 'build', startedAt: 1, workers: [], reviewers: 1, spent: { micros: 0 }, roomId: TEAM } }

const policyOf = (source: string) => {
  const parsed = parseFlowPolicy(source)
  assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
  return parsed.document!.flow
}

const candidate = (runtime: string, label: string) => ({ seat: { runtime }, label, runtimeName: label.split(' · ')[0]!, state: 'taken' as const, reason: null, fix: null })

/** A desk whose catalogue, preview and start are scripted, behind the real door, wire and link. */
const door = async (home?: string) => {
  const dir = home ?? await mkdtemp(join(tmpdir(), 'hd-phone-door-'))
  const state = {
    now: Date.parse('2026-12-23T10:00:00'), source: SOURCE, saved: true, problem: null as string | null,
    previews: [] as { root: string; source: string; vars: Readonly<Record<string, string>> }[],
    starts: [] as { request: { root: string; source: string; token: string; sentence: string; vars: Readonly<Record<string, string>> }; by: FlowStartedBy }[],
    runs: [] as { id: string; goal: string; device: string; key: string; running: boolean }[],
    /** Called as the door reads the saved text again at a start: what a test does in that moment. */
    atStart: null as (() => Promise<void>) | null,
    /** Where the scripted preview seats the reviewer: in a checkout cut from the writer's work, unless a test says otherwise. */
    reviewerLane: 'always' as 'always' | 'may' | undefined,
    /** What the next start does instead of making a Run. */
    failStart: null as Error | null,
    /** The next start journals its Run and then fails before the Team is made, as a desk interrupted there would. */
    halfMade: null as Error | null,
    /** Held by a test to keep a start in flight. */
    gate: null as Promise<void> | null,
    plans: [] as string[],
    unseated: false,
    /** The Team a phone reads: its Run as the desk recorded it, and what stopping it was asked with. */
    team: null as PhoneTeamRunSource | null,
    stops: [] as [string, string][],
    /** Held by a test to keep a stop in flight. */
    stopGate: null as Promise<void> | null,
    pending: [] as Approval[],
    responded: [] as unknown[],
  }
  let attached: PhoneLinkControl | null = null
  const starts = new PhoneStarts(join(dir, 'phone-starts.json'), { now: () => state.now, localDay: ms => new Date(ms).toISOString().slice(0, 10) }, () => false)
  const entry = (): FlowEntry => ({
    id: FLOW, origin: 'project', path: `.harnessdesk/flows/${FLOW}.yml`, name: 'Write, check and review', description: null,
    summary: 'One writes, the checks run, a fresh reviewer reads.', format: 'agents', problem: state.problem, policy: policyOf(state.source), shadows: [],
  })
  const flowDoor = new PhoneFlowDoor({
    starts, now: () => state.now, deskName: () => 'Studio',
    catalog: async () => state.saved ? [entry()] : [],
    source: async (_root, id) => {
      if (!state.saved || id !== FLOW) throw new Error('no such flow')
      const hook = state.atStart
      state.atStart = null
      await hook?.()
      return state.source
    },
    preview: async (root, source, vars) => {
      state.previews.push({ root, source, vars })
      const policy = policyOf(source)
      return {
        token: `token-${state.previews.length}`,
        compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] },
        seats: [
          { role: 'writer', index: 0, agent: 'implementer', isolate: true, reviews: false,
            plan: { id: 'implementer', from: 'prefer', candidates: [candidate('agent-a', 'Agent A · Model One')], winner: state.unseated ? null : 0, blocked: null, ceiling: null } },
          { role: 'reviewer', index: 0, agent: 'code-reviewer', isolate: false, reviews: true, ...(state.reviewerLane ? { atPredecessor: state.reviewerLane } : {}),
            plan: { id: 'code-reviewer', from: 'prefer', candidates: [candidate('agent-b', 'Agent B · Model Two')], winner: 0, blocked: null, ceiling: null } },
        ],
        commands: [{ role: 'verify', run: 'pnpm test', cwd: '.', timeout: 900 }],
        guards: [], messaging: 'board-only', problems: [],
      } as unknown as FlowPreview
    },
    start: async (request, by) => {
      state.starts.push({ request, by })
      await state.gate
      if (state.halfMade) {
        const error = state.halfMade
        state.halfMade = null
        state.runs.push({ id: `run-${state.starts.length}`, goal: '', device: by.client, key: by.via === 'phone' ? by.request ?? '' : '', running: true })
        throw error
      }
      if (state.failStart) throw state.failStart
      const run = { id: `run-${state.starts.length}`, goal: `goal-${state.starts.length}`, device: by.client, key: by.via === 'phone' ? by.request ?? '' : '', running: true }
      state.runs.push(run)
      return { id: run.id, goal: run.goal } as unknown as FlowExecution
    },
    runOfRequest: (device, key) => state.runs.find(run => run.device === device && run.key === key) ?? null,
    // As the host asks it: still paired here, and still allowed to run things.
    paired: device => attached?.state().devices.some(one => one.id === device && one.tiers.includes('run')) ?? false,
    brand: runtime => runtime === 'agent-a' ? 'codex' : null,
  })
  const unused = async (): Promise<never> => { throw new Error('not part of this test') }
  const work = new PhoneWork({
    workspace: { workItems: async () => state.team ? [TEAM_ITEM] : [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    startTeam: async (_root, goal) => { state.plans.push(goal); return `plan-${state.plans.length}` },
    flowDoor,
    teamRun: async team => team === TEAM ? state.team : null,
    stopTeamRun: async (run, reason) => {
      state.stops.push([run, reason])
      await state.stopGate
      const held = state.team!
      state.team = { ...held, facts: { ...held.facts, execution: { ...held.facts.execution, state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason } } }
    },
    deskName: () => 'Studio', home: '/home/dev',
    seatName: runtime => runtime === RT ? 'Agent A' : null,
    isOwn: () => false, isSeat: (runtime, id) => runtime === RT && id === SEAT, summary: () => null, read: unused,
    live: (runtime, id) => ({ running: false, pending: runtime === RT && id === SEAT ? state.pending : [], cwd: CWD }),
    respond: async params => { state.responded.push(params); state.pending = state.pending.filter(one => one.id !== params.approvalId) }, defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => [CWD], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}),
    create: unused, send: unused, queue: unused, interrupt: unused,
    hasSecret: () => false, now: () => state.now,
  })
  const ctx = {
    phone: { state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a),
      deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d) },
    phoneWork: work,
    phoneStarts: { view: () => starts.view(), set: async (revision: number, patch: { mayStart?: boolean; dailyStarts?: number }) => { const view = await starts.set(revision, patch); attached?.refresh(); return view } },
  } as unknown as HostContext
  const broadcasters = new Set<(notification: WireNotification) => void>()
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcasters.add(listener); return () => { broadcasters.delete(listener) } },
    attachPhoneLink: (control: PhoneLinkControl) => { attached = control },
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home: dir, host: '127.0.0.1', includeLoopback: true, name: 'Studio', workspaceDelayMs: 25 })
  const pair = async (tiers?: readonly PhoneTier[], name = 'Jane’s phone') => {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, name)
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  /** The window's switch in Settings › Mobile. */
  const allowStarts = async (mayStart = true, dailyStarts?: number) => {
    const view = await host.call('phone/starts/get', {}) as { revision: number }
    return host.call('phone/starts/set', { revision: view.revision, mayStart, ...(dailyStarts === undefined ? {} : { dailyStarts }) })
  }
  const started = async () => (await host.call('phone/starts/get', {}) as { started: number }).started
  return {
    dir, state, pair, allowStarts, started, running, host,
    close: async () => { await running.close() },
    done: async () => { await running.close(); await rm(dir, { recursive: true, force: true }) },
  }
}

const key = (n: number): string => `6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a${String(n).padStart(2, '0')}`
const revision = phoneFlowRevision(SOURCE)
const look = (n: number, over: Record<string, unknown> = {}) => ({ project: PROJECT, flow: FLOW, revision, goal: GOAL, key: key(n), ...over })
const go = (n: number, over: Record<string, unknown> = {}) => ({ project: PROJECT, flow: FLOW, goal: GOAL, key: key(n), ...over })

test('the door is off until the person turns it on, and the plan path is untouched either way', async () => {
  const d = await door()
  try {
    const phone = await d.pair()
    assert.equal((await phone.request('workspace/read', {})).result.capabilities.startFlow, false, 'off is said, so the phone can say why')
    for (const [method, params] of [['workspace/team/flows', { project: PROJECT }], ['workspace/team/preview', look(1)], ['workspace/team/start', go(1)]] as const) {
      const answer = await phone.request(method, params)
      assert.equal(answer.ok, true, method)
      assert.equal(answer.result.code, 'off', method)
      assert.match(answer.result.problem, /Settings › Mobile/, method)
    }
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'unknown' })
    assert.equal(d.state.previews.length + d.state.starts.length, 0, 'nothing was read or started while off')
    // Today's plan path, with no key: exactly as before, switch off or on.
    assert.deepEqual((await phone.request('workspace/team/start', { project: PROJECT, goal: 'Plan the banner work', flow: 'plan' })).result, { id: 'plan-1' })
    await d.allowStarts()
    assert.deepEqual((await phone.request('workspace/team/start', { project: PROJECT, goal: 'Plan the next part', flow: 'plan' })).result, { id: 'plan-2' })
    assert.deepEqual(d.state.plans, ['Plan the banner work', 'Plan the next part'])
    assert.equal(await d.started(), 0, 'the plan path is not counted on the Flow door')
    assert.equal((await phone.request('workspace/read', {})).result.capabilities.startFlow, true)
    phone.close()
  } finally { await d.done() }
})

test('a phone lists the saved Flow, looks at it, and starts one Run stamped with the phone the link proved', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    const listed = (await phone.request('workspace/team/flows', { project: PROJECT })).result
    assert.deepEqual(listed, { flows: [{
      id: FLOW, revision, name: 'Write, check and review', summary: 'One writes, the checks run, a fresh reviewer reads.',
      seats: [{ role: 'writer', kind: 'writer', grant: 'edit' }, { role: 'reviewer', kind: 'reviewer', independent: true, grant: 'read' }],
      checks: ['verify'], person: ['referee'],
    }] })
    // The phone claims to be another device and another name: the link's own answer replaces both.
    const preview = (await phone.request('workspace/team/preview', { ...look(1), phone: 'someone-else', device: { id: 'phone:someone-else', label: 'Not this phone' } })).result
    assert.equal(preview.code, undefined, JSON.stringify(preview))
    assert.deepEqual({ ...preview, notes: preview.notes.length > 0 }, {
      key: key(1), expiresAt: d.state.now + 10 * 60_000, machine: 'Studio', project: PROJECT, goal: GOAL,
      flow: { id: FLOW, revision, name: 'Write, check and review' },
      seats: [
        { role: 'writer', kind: 'writer', grant: 'edit', agent: { name: 'Agent A', model: 'Model One', brand: 'codex' } },
        { role: 'reviewer', kind: 'reviewer', independent: true, grant: 'read', agent: { name: 'Agent B', model: 'Model Two' } },
      ],
      checks: [{ name: 'verify', command: 'pnpm test' }], person: ['referee'],
      budget: { rounds: 7, withoutProgress: 2 }, startsLeft: 10, notes: true,
    })
    assert.ok(!JSON.stringify(preview).includes('token-'), 'the token stays on the desk')
    assert.deepEqual(d.state.previews, [{ root: CWD, source: SOURCE, vars: { work: GOAL } }])
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'previewed' })

    const answer = (await phone.request('workspace/team/start', { ...go(1), phone: 'someone-else' })).result
    assert.deepEqual(answer, { id: 'goal-1', run: 'run-1' })
    assert.deepEqual(d.state.starts, [{
      request: { root: CWD, source: SOURCE, token: 'token-1', sentence: GOAL, vars: { work: GOAL } },
      by: { via: 'phone', client: phone.id, name: 'Jane’s phone', request: key(1) },
    }])
    assert.equal(await d.started(), 1)
    phone.close()
  } finally { await d.done() }
})

test('the same key twice makes one Run, and a lost answer is recovered through receipt', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The first start is still under way when the phone, having heard nothing, asks and then sends it again.
    let open!: () => void
    d.state.gate = new Promise<void>(resolve => { open = resolve })
    const first = phone.request('workspace/team/start', go(1))
    for (let i = 0; i < 200 && d.state.starts.length === 0; i++) await new Promise(r => setTimeout(r, 5))
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'starting' })
    const second = phone.request('workspace/team/start', go(1))
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'keyUsed', 'a key that is starting cannot be looked at again')
    open()
    assert.deepEqual((await first).result, { id: 'goal-1', run: 'run-1' })
    assert.deepEqual((await second).result, { id: 'goal-1', run: 'run-1' }, 'the second answer is the first one')
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' }, 'and so is every later one')
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'started', id: 'goal-1', run: 'run-1' })
    assert.equal(d.state.starts.length, 1, 'one request, one Run')
    assert.equal(await d.started(), 1, 'and one count')
    // The receipt is the asking phone's own: another phone's same key is unknown to it.
    const other = await d.pair(undefined, 'Another phone')
    assert.deepEqual((await other.request('workspace/team/receipt', { key: key(1) })).result, { state: 'unknown' })
    assert.equal((await other.request('workspace/team/start', go(1))).result.code, 'previewGone', 'and it cannot start on the first phone’s look')
    assert.equal(d.state.starts.length, 1)
    other.close(); phone.close()
  } finally { await d.done() }
})

test('a read-only phone lists and reads, and cannot preview or start', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const reader = await d.pair(['read'])
    assert.equal((await reader.request('workspace/team/flows', { project: PROJECT })).result.flows.length, 1)
    assert.deepEqual((await reader.request('workspace/team/receipt', { key: key(1) })).result, { state: 'unknown' })
    for (const [method, params] of [['workspace/team/preview', look(1)], ['workspace/team/start', go(1)]] as const) {
      assert.equal((await reader.request(method, params)).error.code, 'tierNotGranted', method)
    }
    // Answer alone is not Run either.
    const answerer = await d.pair(['read', 'answer'])
    assert.equal((await answerer.request('workspace/team/preview', look(2))).error.code, 'tierNotGranted')
    assert.equal(d.state.previews.length + d.state.starts.length, 0)
    assert.equal(PHONE_POLICY.methods['workspace/team/flows'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/receipt'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/preview'], 'run')
    assert.equal(PHONE_POLICY.methods['workspace/team/start'], 'run')
    assert.equal(PHONE_POLICY.methods['phone/starts/get'], undefined, 'the switch is never a phone’s to read')
    assert.equal(PHONE_POLICY.methods['phone/starts/set'], undefined, 'or to set')
    assert.equal((await reader.request('phone/starts/set', { revision: 0, mayStart: true })).error.code, 'notOnPhoneSurface')
    reader.close(); answerer.close()
  } finally { await d.done() }
})

test('a removed phone is refused on the connection it held and on a new one', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.key, key(1))
    await d.running.control.revoke(phone.id)
    assert.equal((await phone.closedWith()).code, 4423, 'the link it held is closed at once')
    await assert.rejects(phone.request('workspace/team/start', go(1)), 'nothing more is carried on it')
    const back = await PhoneSim.create(phone.key)
    await back.open(d.running.service.port, phone.offer!.deskPub)
    await back.auth()
    assert.equal((await back.next(m => m.t === 'error')).code, 4423, 'and a new link is refused before any method runs')
    assert.equal(d.state.starts.length, 0, 'the look it took while paired started nothing')
    assert.equal(await d.started(), 0)
  } finally { await d.done() }
})

test('a Flow that is not saved, or was edited since the phone listed it, is refused', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    assert.equal((await phone.request('workspace/team/preview', look(1, { flow: 'made-up' }))).result.code, 'flowGone')
    assert.equal((await phone.request('workspace/team/flows', { project: 'not-open' })).result.code, 'projectGone')
    assert.equal((await phone.request('workspace/team/preview', look(1, { project: 'not-open' }))).result.code, 'projectGone')
    // Edited on the desk after the phone listed it: the revision the phone holds no longer names the saved text.
    d.state.source = SOURCE.replace('pnpm test', 'pnpm test && ./deploy.sh')
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'flowChanged')
    // A phone sends no Flow text at all: the wire refuses the field.
    assert.equal((await phone.request('workspace/team/preview', { ...look(1), source: SOURCE })).error.code, 'badRequest')
    assert.equal((await phone.request('workspace/team/start', { ...go(1), source: SOURCE })).error.code, 'badRequest')
    assert.equal((await phone.request('workspace/team/start', { ...go(1), seats: {} })).error.code, 'badRequest')
    // A Flow with an error, and one no agent can be seated for, are refused with their own codes.
    d.state.source = SOURCE
    d.state.problem = 'roles.writer names no agent'
    assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result, { flows: [] })
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'notStartable')
    d.state.problem = null
    // Work started away from the desk never writes in the project's own checkout: the Flow must say its writer has its own.
    d.state.source = SOURCE.replace('isolate: true, ', '')
    assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result, { flows: [] })
    const shared = (await phone.request('workspace/team/preview', look(1, { revision: phoneFlowRevision(d.state.source) }))).result
    assert.equal(shared.code, 'notStartable')
    assert.match(shared.problem, /checkout of their own/)
    // Nothing of a phone's start runs in the project's own folder: not its first step, not a check, not a reading seat.
    for (const [what, source] of [
      ['a check told to run in a folder of the project', SOURCE.replace('timeout: 900 }', 'timeout: 900, cwd: packages/app }')],
      ['a first step that is not in a checkout of its own', SOURCE.replace('seed: { role: writer,', 'seed: { role: reviewer,')],
      ['a command that names a home folder', SOURCE.replace('pnpm test', '/home/jane/bin/verify')],
      ['a command that carries a key', SOURCE.replace('pnpm test', 'API_TOKEN=sk-abcdefghijklmnop pnpm test')],
    ] as const) {
      d.state.source = source
      assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result, { flows: [] }, what)
      const answer = (await phone.request('workspace/team/preview', look(1, { revision: phoneFlowRevision(source) }))).result
      assert.equal(answer.code, 'notStartable', what)
      assert.ok(!/\/home\/|sk-abcdefghijkl/.test(JSON.stringify(answer)), what)
    }
    d.state.source = SOURCE
    // What only the seating knows: a reading seat that some route would open in the project's folder.
    for (const lane of ['may', undefined] as const) {
      d.state.reviewerLane = lane
      const answer = (await phone.request('workspace/team/preview', look(1))).result
      assert.equal(answer.code, 'notStartable', String(lane))
      assert.match(answer.problem, /reviewer seat/)
    }
    d.state.reviewerLane = 'always'
    d.state.unseated = true
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'agentUnavailable')
    assert.equal(d.state.starts.length, 0)
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'unknown' }, 'a refused look holds nothing')
    phone.close()
  } finally { await d.done() }
})

test('a Flow changed after its preview refuses with flowChanged, starts nothing and counts nothing', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.key, key(1))
    d.state.source = SOURCE.replace('pnpm test', 'pnpm test && ./deploy.sh')
    const refused = (await phone.request('workspace/team/start', go(1))).result
    assert.equal(refused.id, '')
    assert.equal(refused.code, 'flowChanged')
    assert.equal(d.state.starts.length, 0)
    assert.equal(await d.started(), 0)
    // The key was never admitted, so the same draft can be looked at again as the Flow is now, and then started.
    const changed = phoneFlowRevision(d.state.source)
    const again = (await phone.request('workspace/team/preview', look(1, { revision: changed }))).result
    assert.equal(again.code, undefined, JSON.stringify(again))
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    assert.match(d.state.starts[0]!.request.source, /deploy\.sh/, 'what starts is the text the person looked at last')
    // A start must name what was looked at: another goal under the same key is not it.
    assert.equal((await phone.request('workspace/team/preview', look(2))).result.key, key(2))
    assert.equal((await phone.request('workspace/team/start', go(2, { goal: 'Something else entirely' }))).result.code, 'previewGone')
    // A look goes stale after ten minutes.
    d.state.now += 10 * 60_000 + 1
    assert.equal((await phone.request('workspace/team/start', go(2))).result.code, 'previewGone')
    assert.equal(d.state.starts.length, 1)
    phone.close()
  } finally { await d.done() }
})

test('the daily count is the door’s own, refunds a failed start, and refuses past its number', async () => {
  const d = await door()
  try {
    await d.allowStarts(true, 2)
    const phone = await d.pair()
    // A start that fails costs nothing, and its key is used: the answer it got is the answer it keeps.
    await phone.request('workspace/team/preview', look(1))
    d.state.failStart = new Error(`The checkout at ${CWD} could not be made.`)
    const failed = (await phone.request('workspace/team/start', go(1))).result
    assert.equal(failed.id, '')
    assert.equal(failed.code, 'failed')
    assert.ok(!failed.problem.includes('/home/'), 'the desk’s own error is said without its paths')
    assert.equal(await d.started(), 0, 'refunded')
    d.state.failStart = null
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, failed, 'the same key gets the first answer, not a second try')
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'failed', problem: failed.problem, code: 'failed' })
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'keyUsed')
    assert.equal(d.state.starts.length, 1)
    // Two starts are today's number.
    for (const n of [2, 3]) {
      await phone.request('workspace/team/preview', look(n))
      assert.equal((await phone.request('workspace/team/start', go(n))).result.code, undefined)
    }
    assert.equal(await d.started(), 2)
    assert.equal((await phone.request('workspace/team/preview', look(4))).result.startsLeft, 0)
    const over = (await phone.request('workspace/team/start', go(4))).result
    assert.equal(over.code, 'limitReached')
    assert.equal(d.state.starts.length, 3, 'nothing started past the number')
    // Refused before it was admitted, so the key is still free tomorrow.
    d.state.now += 24 * 60 * 60 * 1000
    await phone.request('workspace/team/preview', look(4))
    assert.equal((await phone.request('workspace/team/start', go(4))).result.run, 'run-4')
    assert.equal(await d.started(), 1, 'a new day starts the count again')
    phone.close()
  } finally { await d.done() }
})

test('keys are remembered across a restart, and a start the restart cut short is answered by the Run’s own stamp', async () => {
  const first = await door()
  let phoneKey: PhoneSim['key'], deskPub: string, id: string
  try {
    await first.allowStarts()
    const phone = await first.pair()
    phoneKey = phone.key; deskPub = phone.offer!.deskPub; id = phone.id
    await phone.request('workspace/team/preview', look(1))
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    phone.close()
  } finally { await first.close() }
  // What a desk that stopped mid-start leaves behind: two keys admitted and never settled.
  const file = join(first.dir, 'phone-starts.json')
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(kept.mayStart, true, 'the switch is kept with the keys')
  kept.keys.push({ kind: 'start', device: id!, key: key(2), at: kept.keys[0].at, state: 'starting', flow: FLOW })
  kept.keys.push({ kind: 'start', device: id!, key: key(3), at: kept.keys[0].at, state: 'starting', flow: FLOW })
  kept.keys.push({ kind: 'start', device: id!, key: key(4), at: kept.keys[0].at, state: 'starting', flow: FLOW })
  kept.keys.push({ kind: 'start', device: id!, key: key(5), at: kept.keys[0].at, state: 'starting', flow: FLOW })
  kept.started = 5
  await writeFile(file, JSON.stringify(kept))

  const second = await door(first.dir)
  try {
    // The Run the second key made before the desk stopped carries the phone's stamp; the third key made none.
    second.state.runs.push({ id: 'run-7', goal: 'goal-7', device: id!, key: key(2), running: true })
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(second.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'started', id: 'goal-1', run: 'run-1' })
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    assert.deepEqual((await phone.request('workspace/team/start', go(2))).result, { id: 'goal-7', run: 'run-7' }, 'a Run was made: the key answers with it')
    const cut = (await phone.request('workspace/team/receipt', { key: key(3) })).result
    assert.equal(cut.state, 'failed')
    assert.equal(cut.code, 'failed')
    assert.match(cut.problem, /restarted/)
    assert.equal((await phone.request('workspace/team/start', go(3))).result.code, 'failed', 'and it never starts under that key')
    // A Run the desk journaled and is still making has no Team yet: the key waits, and nothing starts in its place.
    second.state.runs.push({ id: 'run-8', goal: '', device: id!, key: key(4), running: true })
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(4) })).result, { state: 'starting' })
    const waiting = (await phone.request('workspace/team/start', go(4))).result
    assert.deepEqual([waiting.id, waiting.code], ['', 'keyUsed'], 'not settled is not failed: a phone told it failed would start the work again')
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(4) })).result, { state: 'starting' }, 'asking changed nothing')
    // The desk finishes making the Team: the same key now answers with that Run, from the receipt and from a start.
    second.state.runs[second.state.runs.length - 1] = { id: 'run-8', goal: 'goal-8', device: id!, key: key(4), running: true }
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(4) })).result, { state: 'started', id: 'goal-8', run: 'run-8' })
    assert.deepEqual((await phone.request('workspace/team/start', go(4))).result, { id: 'goal-8', run: 'run-8' })
    // One the desk gave up on, with no Team, started nothing: the key says so and stops waiting.
    second.state.runs.push({ id: 'run-9', goal: '', device: id!, key: key(5), running: false })
    assert.equal((await phone.request('workspace/team/receipt', { key: key(5) })).result.state, 'failed')
    assert.equal(second.state.starts.length, 0, 'nothing was started again after the restart')
    phone.close()
  } finally { await second.done() }
})

test('a key whose record is gone never makes a second Run: the Run it made answers for it', async () => {
  const first = await door()
  let phoneKey: PhoneSim['key'], deskPub: string, id: string
  try {
    await first.allowStarts()
    const phone = await first.pair()
    phoneKey = phone.key; deskPub = phone.offer!.deskPub; id = phone.id
    await phone.request('workspace/team/preview', look(1))
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    phone.close()
  } finally { await first.close() }
  // The keys go: kept long enough, or in a file that could not be read. The Runs do not.
  const file = join(first.dir, 'phone-starts.json')
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), keys: [], started: 0 }))
  const second = await door(first.dir)
  try {
    second.state.runs.push({ id: 'run-1', goal: 'goal-1', device: id!, key: key(1), running: false }, { id: 'run-2', goal: '', device: id!, key: key(2), running: true },
      { id: 'run-3', goal: '', device: id!, key: key(3), running: false }, { id: 'run-4', goal: 'goal-4', device: 'another-device', key: key(4), running: true })
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(second.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    const ask = async (method: string, params: unknown) => (await phone.request(method, params)).result
    assert.equal((await ask('workspace/team/preview', look(1))).code, 'keyUsed')
    assert.deepEqual(await ask('workspace/team/start', go(1)), { id: 'goal-1', run: 'run-1' })
    assert.deepEqual(await ask('workspace/team/receipt', { key: key(1) }), { state: 'started', id: 'goal-1', run: 'run-1' })
    // One still being made waits, and one that ended with no Team started nothing.
    assert.equal((await ask('workspace/team/start', go(2))).code, 'keyUsed')
    assert.deepEqual(await ask('workspace/team/receipt', { key: key(2) }), { state: 'starting' })
    assert.equal((await ask('workspace/team/preview', look(3))).code, 'keyUsed')
    assert.equal((await ask('workspace/team/receipt', { key: key(3) })).state, 'failed')
    // Another device's Run is not this one's, whatever the key: this start is its own.
    assert.deepEqual(await ask('workspace/team/receipt', { key: key(4) }), { state: 'unknown' })
    assert.equal(second.state.starts.length, 0, 'nothing was started again')
    assert.equal((await ask('workspace/team/preview', look(4))).key, key(4))
    assert.equal((await ask('workspace/team/start', go(4))).code, undefined)
    assert.equal(second.state.starts.length, 1)
    phone.close()
  } finally { await second.done() }
})

test('the wire holds a key and a goal to their form', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    for (const [method, params] of [
      ['workspace/team/preview', look(1, { key: 'short' })], ['workspace/team/preview', look(1, { key: 'has spaces in the key' })],
      ['workspace/team/preview', look(1, { goal: ' ' })], ['workspace/team/preview', look(1, { goal: 'x'.repeat(2001) })],
      ['workspace/team/preview', { project: PROJECT, flow: FLOW, goal: GOAL, key: key(1) }],
      ['workspace/team/start', go(1, { key: '../../etc' })], ['workspace/team/receipt', {}], ['workspace/team/receipt', { key: 7 }],
      ['workspace/team/flows', {}], ['workspace/team/flows', { project: PROJECT, root: CWD }],
    ] as const) assert.equal((await phone.request(method, params)).error.code, 'badRequest', `${method} ${JSON.stringify(params).slice(0, 80)}`)
    // A saved Flow never starts without the key it was looked at with.
    const bare = await phone.request('workspace/team/start', { project: PROJECT, flow: FLOW, goal: GOAL })
    assert.equal(bare.ok, false)
    assert.equal(d.state.starts.length, 0)
    phone.close()
  } finally { await d.done() }
})

/** A Run a phone started, with its writer at work: what the desk would hold of it. */
const teamRun = (records: EvidenceRecord[] = [], commit: string | null = null): PhoneTeamRunSource => ({
  facts: {
    execution: {
      version: 2, id: 'run-1', goal: TEAM, document: { format: 'agents', flow: policyOf(SOURCE) }, state: 'running', operations: [], legacyRun: null, reason: null,
      rounds: [{ n: 1, role: 'writer', cards: [1], seats: ['seat-writer'], evidence: [], state: commit ? 'closed' : 'running', cause: 'seed' },
        ...(commit ? [{ n: 2, role: 'verify', cards: [2], seats: [], evidence: [], state: 'closed' as const, cause: 'r2' }] : [])],
      startedAt: 1, startedBy: { via: 'phone', client: 'device-1', name: 'Jane’s phone', request: key(1) },
    },
    cards: [{ id: 1, title: GOAL, state: commit ? 'done' : 'claimed', role: 'writer', ...(commit ? { outcome: 'committed' } : {}) },
      ...(commit ? [{ id: 2, title: 'Check the change', state: 'done' as const, role: 'verify', outcome: 'fail' }] : [])],
    records, subject: { commit, branch: commit ? 'hd/goal-1' : null, candidates: 1 },
    seat: () => ({ role: 'writer', agent: { name: 'Agent A', model: 'Model One' } }),
  },
  seats: [{ runtime: RT, session: SEAT, name: 'writer' }],
  writer: null,
})

test('a phone reads a Team’s Run at Read and stops it at Run, once per key, with its name as the reason', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const reader = await d.pair(['read'])
    const read = (await reader.request('workspace/team/run/read', { id: TEAM })).result
    assert.deepEqual({ run: read.run, team: read.team, state: read.state, startedBy: read.startedBy, startedByName: read.startedByName, landing: read.landing, checks: read.checks },
      { run: 'run-1', team: TEAM, state: 'running', startedBy: 'phone', startedByName: 'Jane’s phone', landing: 'not-ready',
        checks: [{ name: 'verify', command: 'pnpm test', state: 'not-run', exit: null, commit: null }] })
    // The list carries the same Run in its light form, so the list and the page agree.
    const item = (await reader.request('workspace/read', {})).result.items.find((one: PhoneWorkItem) => one.id === TEAM)
    assert.deepEqual(item.team.run, { id: 'run-1', state: 'running', needs: 0, fromPhone: true })
    // A read-only phone reads; it does not stop. A Team it names that has no Run is refused in a sentence.
    assert.equal((await reader.request('workspace/team/stop', { id: TEAM, key: key(9) })).error.code, 'tierNotGranted')
    const missing = await reader.request('workspace/team/run/read', { id: 'goal-unknown' })
    assert.equal(missing.error.code, 'methodFailed')
    assert.match(missing.error.message, /no Flow run/)
    assert.equal((await reader.request('workspace/team/changes', { id: TEAM })).error.code, 'methodFailed', 'no writing checkout yet: said, not guessed')
    for (const params of [{}, { id: '' }, { id: TEAM, extra: 1 }]) assert.equal((await reader.request('workspace/team/run/read', params)).error.code, 'badRequest')
    reader.close()

    const phone = await d.pair(['read', 'run'])
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM })).error.code, 'badRequest', 'a stop carries its key')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, key: key(9), phone: 'someone-else' })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stops, [['run-1', 'Stopped from Jane’s phone']], 'the reason names the phone the link proved')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, key: key(9) })).result, { state: 'stopped' }, 'the same key answers the same')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, key: key(10) })).result, { state: 'not-running' }, 'a new key finds nothing left to stop')
    assert.equal(d.state.stops.length, 1)
    const after = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.deepEqual([after.state, after.reason], ['stopped', 'Stopped from Jane’s phone'])
    assert.equal(PHONE_POLICY.methods['workspace/team/run/read'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/changes'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/stop'], 'run')
    phone.close()
  } finally { await d.done() }
})

test('a Run that needs its person says so first, and the phone answers the seat with the calls it has', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    d.state.pending = [{ id: approvalId('ap-1'), sessionId: SEAT, requestedAt: 1, type: 'command', command: 'pnpm install', cwd: CWD, actions: [],
      options: [{ id: 'allow', label: 'Yes', intent: 'approve' }, { id: 'always', label: 'Yes, for this session', intent: 'approveAlways', grant: 'session-tool' }, { id: 'deny', label: 'No', intent: 'deny' }] }]
    const phone = await d.pair()
    const run = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.equal(run.state, 'needs-you')
    assert.equal(run.needs.length, 1)
    const need = run.needs[0]
    assert.deepEqual({ kind: need.kind, title: need.title, session: need.session, risk: need.risk }, { kind: 'approval', title: 'writer: Run a command', session: `${RT}:${SEAT}`, risk: 'high' })
    assert.match(need.detail, /pnpm install/)
    assert.ok(!JSON.stringify(run).includes('/home/'), 'nothing of the desk’s paths')
    assert.equal((await phone.request('workspace/read', {})).result.items[0].team.run.state, 'needs-you', 'the list says the same')
    // A Team seat takes allow once or deny from a phone, never a grant for the session.
    const grant = await phone.request('workspace/approval/decide', { id: need.request, session: need.session, allow: true, scope: 'session' })
    assert.equal(grant.ok, false)
    assert.deepEqual((await phone.request('workspace/approval/decide', { id: need.request, session: need.session, allow: true })).result, {})
    assert.deepEqual(d.state.responded, [{ runtime: RT, sessionId: SEAT, approvalId: 'ap-1', decision: { type: 'option', optionId: 'allow' } }])
    const after = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.deepEqual([after.state, after.needs.length], ['running', 0])
    phone.close()
  } finally { await d.done() }
})

test('a check that failed on the commit the change is on is said as failed, with the command and its exit, and is never ready', async () => {
  const d = await door()
  try {
    const failed: EvidenceRecord = { id: 'e1', fact: { kind: 'check', name: 'verify', run: 'pnpm test', exit: 1, timedOut: false, at: COMMIT, counted: true, dirty: false, tail: `not ok 3 in ${CWD}/src/a.ts\n1 failed` },
      card: { board: TEAM, id: 2 }, round: 2, seat: null, observedAt: 5 }
    const held = teamRun([failed], COMMIT)
    d.state.team = { ...held, facts: { ...held.facts, execution: { ...held.facts.execution, state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 3 }, reason: 'The run used its 3 rounds.' } } }
    const phone = await d.pair(['read'])
    const run = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.deepEqual([run.state, run.landing, run.subject.commit], ['checks-failed', 'not-ready', COMMIT])
    assert.deepEqual({ ...run.checks[0], tail: undefined }, { name: 'verify', command: 'pnpm test', state: 'failed', exit: 1, outcome: 'fail', commit: COMMIT, at: 5, tail: undefined })
    assert.match(run.checks[0].tail, /1 failed/)
    assert.ok(!run.checks[0].tail.includes('/home/'), run.checks[0].tail)
    assert.deepEqual((await phone.request('workspace/read', {})).result.items[0].team.run, { id: 'run-1', state: 'checks-failed', needs: 0, fromPhone: true })
    phone.close()
  } finally { await d.done() }
})

test('the goal fills the input a Flow leaves open, never one that has a default of its own', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    // A Flow whose first input has a default and whose second is the one left open.
    d.state.source = SOURCE.replace('  work: { label: Task }', '  pr: { label: Pull request, default: none }\n  work: { label: Task }')
    const answer = (await phone.request('workspace/team/preview', look(1, { revision: phoneFlowRevision(d.state.source) }))).result
    assert.equal(answer.code, undefined, JSON.stringify(answer))
    assert.deepEqual(d.state.previews.at(-1)!.vars, { pr: 'none', work: GOAL })
    phone.close()
  } finally { await d.done() }
})

test('a phone removed while its start is being admitted starts nothing, and the count goes back', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The person removes the phone at the desk while the door is reading the saved Flow for the start.
    d.state.atStart = async () => { await d.running.control.revoke(phone.id) }
    // Asked as the link hands it on, with the device it proved when the call arrived.
    const answer = await d.host.call('workspace/team/start', { ...go(1), phone: phone.id, device: { id: 'phone:removed', label: 'Jane’s phone' } }) as { id: string; code?: string; problem?: string }
    assert.deepEqual([answer.id, answer.code], ['', 'failed'])
    assert.match(answer.problem ?? '', /no longer allowed/)
    assert.equal(d.state.starts.length, 0, 'no Team was made for a phone that is gone')
    assert.equal(await d.started(), 0, 'and the day’s count was given back')
    // A phone that kept its pairing and lost Run is the same.
    const reader = await d.pair(['read', 'run'], 'Second phone')
    await reader.request('workspace/team/preview', look(2))
    d.state.atStart = async () => { await d.running.control.setTiers(reader.id, ['read']) }
    const narrowed = await d.host.call('workspace/team/start', { ...go(2), phone: reader.id, device: { id: 'phone:second', label: 'Second phone' } }) as { code?: string }
    assert.equal(narrowed.code, 'failed')
    assert.equal(d.state.starts.length, 0)
    reader.close()
  } finally { await d.done() }
})

test('stop keys are a phone’s own few, and never push out the key of a Run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
  try {
    let now = Date.parse('2026-12-23T10:00:00')
    const starts = new PhoneStarts(join(dir, 'phone-starts.json'), { now: () => now, localDay: ms => new Date(ms).toISOString().slice(0, 10) })
    await starts.set(0, { mayStart: true })
    assert.equal((await starts.claim('device-1', key(1), FLOW)).state, 'claimed')
    await starts.settle('device-1', key(1), { id: 'goal-1', run: 'run-1' })
    for (let n = 0; n < 60; n++) { now += 1000; await starts.stopped('device-2', `stop-key-${String(n).padStart(3, '0')}`, 'goal-1', 'not-running') }
    assert.deepEqual(await starts.record('device-1', key(1)).then(record => record?.kind === 'start' && record.run), 'run-1', 'the Run’s key is still remembered')
    assert.equal(await starts.record('device-2', 'stop-key-000'), null, 'the oldest stop keys went')
    assert.equal((await starts.record('device-2', 'stop-key-059'))?.kind, 'stop')
    const kept = JSON.parse(await readFile(join(dir, 'phone-starts.json'), 'utf8')).keys as { kind: string }[]
    assert.equal(kept.filter(one => one.kind === 'stop').length, 20)
    // Keys are forgotten after two days, and not before.
    now += 47 * 60 * 60 * 1000
    await starts.stopped('device-2', 'stop-key-late', 'goal-1', 'not-running')
    assert.ok(await starts.record('device-1', key(1)))
    now += 2 * 60 * 60 * 1000
    await starts.stopped('device-2', 'stop-key-later', 'goal-1', 'not-running')
    assert.equal(await starts.record('device-1', key(1)), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a start the desk refuses after admitting it is failed for good, whatever the cause', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The window's own start refuses a token whose Flow or seating moved since the look was taken.
    d.state.failStart = Object.assign(new Error('This flow or its seating changed. Review the dry run again before starting.'), { wireCode: 'refused' })
    const answer = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([answer.id, answer.code], ['', 'failed'], 'never a code that says to look again under a key that is spent')
    assert.match(answer.problem, /new request/)
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'failed', problem: answer.problem, code: 'failed' })
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'keyUsed')
    assert.equal(await d.started(), 0)
    phone.close()
  } finally { await d.done() }
})

test('a rig opens the door with a launch default, and a choice saved in Settings stands over it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
  try {
    const clock = { now: () => Date.parse('2026-12-23T10:00:00'), localDay: (ms: number) => new Date(ms).toISOString().slice(0, 10) }
    const file = join(dir, 'phone-starts.json')
    // Launched with the default (HARNESSDESK_PHONE_STARTS=1) and no saved choice: on, with nobody clicking.
    const rig = new PhoneStarts(file, clock, () => true)
    assert.deepEqual([(await rig.view()).mayStart, await rig.enabled()], [true, true])
    assert.equal((await rig.claim('device-1', key(1), FLOW)).state, 'claimed')
    // Admitting a start writes the file; that is not the person choosing. The same home without the default is off.
    assert.equal(await new PhoneStarts(file, clock, () => false).enabled(), false)
    assert.equal((await new PhoneStarts(file, clock, () => false).claim('device-1', key(2), FLOW)).state, 'refused')
    // The person turns it off in Settings: it stays off, whatever the desk is launched with.
    const view = await rig.view()
    assert.equal((await rig.set(view.revision, { mayStart: false })).mayStart, false)
    assert.equal(await new PhoneStarts(file, clock, () => true).enabled(), false)
    // And a choice saved on stays on without the default.
    const again = new PhoneStarts(file, clock, () => false)
    await again.set((await again.view()).revision, { mayStart: true })
    assert.equal(await new PhoneStarts(file, clock, () => false).enabled(), true)
    // A shipped desk, launched plainly, with no saved choice: off.
    const plain = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
    try { assert.equal(await new PhoneStarts(join(plain, 'phone-starts.json'), clock, () => false).enabled(), false) }
    finally { await rm(plain, { recursive: true, force: true }) }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a start that fails with its Run journaled and no Team yet is still starting, never failed, and makes one Run', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The desk journals the Run and then the start throws before the Team exists; it may still finish making it.
    d.state.halfMade = new Error('The desk was interrupted while it made the Team.')
    const answer = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([answer.id, answer.code], ['', 'keyUsed'], 'the phone keeps the request as sent and asks its receipt')
    assert.match(answer.problem, /still finishing/)
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'starting' })
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, answer, 'sent again, it is told the same and starts nothing')
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'keyUsed', 'and the key cannot be looked at again')
    assert.equal(await d.started(), 1, 'its count is kept: a Run may yet come of it')
    // The desk finishes making the Team. The key's answer is that Run, and it stays so.
    d.state.runs[0] = { ...d.state.runs[0]!, goal: 'goal-1' }
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'started', id: 'goal-1', run: 'run-1' })
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    assert.equal(d.state.starts.length, 1, 'one request, one Run')
    assert.equal(d.state.runs.length, 1)
    // Had the desk given the Run up instead, the receipt would say failed, and only then is a new key in order.
    await phone.request('workspace/team/preview', look(2))
    d.state.halfMade = new Error('The desk was interrupted while it made the Team.')
    assert.equal((await phone.request('workspace/team/start', go(2))).result.code, 'keyUsed')
    d.state.runs[1] = { ...d.state.runs[1]!, running: false }
    const gone = (await phone.request('workspace/team/receipt', { key: key(2) })).result
    assert.deepEqual([gone.state, gone.code], ['failed', 'failed'])
    assert.equal((await phone.request('workspace/team/start', go(2))).result.code, 'failed', 'settled now, and the same from every later call')
    phone.close()
  } finally { await d.done() }
})

test('a stop sent again while the first is still stopping stops once, and its key cannot stop another Team meanwhile', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const phone = await d.pair(['read', 'run'])
    let open!: () => void
    d.state.stopGate = new Promise<void>(resolve => { open = resolve })
    const stopKey = key(9)
    // The phone hears nothing and sends the stop again; and, with the same key, a stop for another Team.
    const first = phone.request('workspace/team/stop', { id: TEAM, key: stopKey })
    for (let i = 0; i < 200 && d.state.stops.length === 0; i++) await new Promise(r => setTimeout(r, 5))
    const second = phone.request('workspace/team/stop', { id: TEAM, key: stopKey })
    const other = await phone.request('workspace/team/stop', { id: 'goal-other', key: stopKey })
    assert.equal(other.ok, false, 'the key is taken for the Team it was first sent with')
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(d.state.stops.length, 1, 'the second call waits; it does not stop again')
    open()
    assert.deepEqual((await first).result, { state: 'stopped' })
    assert.deepEqual((await second).result, { state: 'stopped' }, 'and is told what the first was told')
    assert.equal(d.state.stops.length, 1)
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, key: stopKey })).result, { state: 'stopped' }, 'as is every later call')
    // Two stops sent together under one key, before either has read anything, are one stop too.
    d.state.team = teamRun()
    d.state.stopGate = null
    const together = await Promise.all([1, 2, 3].map(() => phone.request('workspace/team/stop', { id: TEAM, key: key(10) })))
    assert.deepEqual(together.map(answer => answer.result), [{ state: 'stopped' }, { state: 'stopped' }, { state: 'stopped' }])
    assert.equal(d.state.stops.length, 2, 'one more stop, not three')
    phone.close()
  } finally { await d.done() }
})
