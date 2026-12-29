import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { approvalId, runtimeId, sessionId, type Approval, type EvidenceRecord, type FlowEntry, type FlowExecution, type FlowPreview, type FlowStartedBy, type FlowStoppedVia, type PhoneTier, type PhoneWorkItem, type WireNotification } from '@harnessdesk/protocol'
import { assistantResult } from '../src/assistant-device.js'
import { browserDeskResult } from '../src/browser-desk.js'
import { CHANGED_CHECKOUT } from '../src/flow-preview.js'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { browserStarts, PhoneFlowDoor, phoneFlowRevision, type PhoneFlowDoorPorts } from '../src/phone-flow-door.js'
import { phoneLinkOff, PHONE_POLICY, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'
import { wireCodeOf } from '@harnessdesk/protocol'
import { PHONE_STARTS_HELD, PHONE_STOPS_HELD, PhoneStarts } from '../src/phone-starts.js'
import { newestDeviceRun } from '../src/flows.js'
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
const door = async (home?: string, withProject = false) => {
  const dir = home ?? await mkdtemp(join(tmpdir(), 'hd-phone-door-'))
  const root = withProject ? join(dir, PROJECT) : CWD
  if (withProject) await mkdir(root)
  const state = {
    now: Date.parse('2026-12-23T10:00:00'), source: SOURCE, flow: FLOW, saved: true, problem: null as string | null,
    previews: [] as { root: string; source: string; vars: Readonly<Record<string, string>> }[],
    starts: [] as { request: { root: string; source: string; token: string; sentence: string; vars: Readonly<Record<string, string>> }; by: FlowStartedBy }[],
    runs: [] as { id: string; goal: string; device: string; key: string; running: boolean; at?: number }[],
    /** How many of the next stops end the Run and then fail at what they still owe. */
    stopCleanupFails: 0,
    /** The scripted seating gives the first step an agent that only reviews. */
    writerReviews: false,
    /** What became of a Run the Team is no longer on, by its id; and Runs of other Teams, by the Team they are of. */
    runState: {} as Record<string, 'running' | 'stopped' | 'ended'>,
    otherRuns: {} as Record<string, string>,
    /** Runs that end by themselves once they have been looked at this many times. */
    endsAfterLook: {} as Record<string, number>,
    /** The catalogue layer the Flow's id resolves to. */
    origin: 'project' as FlowEntry['origin'],
    /** More saved Flows with the same text under other file names. */
    more: [] as string[],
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
    stopVia: undefined as FlowStoppedVia | undefined,
    /** Held by a test to keep a stop in flight. */
    stopGate: null as Promise<void> | null,
    pending: [] as Approval[],
    responded: [] as unknown[],
  }
  let attached: PhoneLinkControl | null = null
  const starts = new PhoneStarts(join(dir, 'phone-starts.json'), { now: () => state.now, localDay: ms => new Date(ms).toISOString().slice(0, 10) }, () => false,
    sameDay => state.runs.filter(run => sameDay(run.at ?? state.now)).length)
  const entry = (): FlowEntry => ({
    id: state.flow, origin: 'project', path: `.harnessdesk/flows/${state.flow}.yml`, name: 'Write, check and review', description: null,
    summary: 'One writes, the checks run, a fresh reviewer reads.', format: 'agents', problem: state.problem, policy: policyOf(state.source), shadows: [],
  })
  const ports: PhoneFlowDoorPorts = {
    starts, now: () => state.now, deskName: () => 'Studio',
    // One read: each entry with its own text. A hook runs in the read a start makes, before it answers.
    catalog: async () => {
      const hook = state.atStart
      state.atStart = null
      await hook?.()
      if (!state.saved) return []
      const one = { ...entry(), origin: state.origin }
      return [one, ...state.more.map(id => ({ ...one, id }))].map(each => ({ entry: each, source: state.source }))
    },
    preview: async (root, source, vars) => {
      state.previews.push({ root, source, vars })
      const policy = policyOf(source)
      return {
        token: `token-${state.previews.length}`,
        // As the compiler binds them: an agent that writes where its role may, and one that only reviews where it may not.
        compiled: { document: { format: 'agents', flow: policy }, problems: [], bindings: policy.roles.flatMap((role, index) => role.kind !== 'agent' ? [] : [{
          role: role.id, index, grant: role.grant, agent: { ceiling: 'edit', produces: role.grant === 'read' || (state.writerReviews && role.id === 'writer') ? ['review'] : ['diff'] } }]) },
        seats: [
          { role: 'writer', index: 0, agent: 'implementer', isolate: policy.roles.some(role => role.kind === 'agent' && role.id === 'writer' && role.isolate), reviews: state.writerReviews,
            plan: { id: 'implementer', from: 'prefer', candidates: [candidate('agent-a', 'Agent A · Model One')], winner: state.unseated ? null : 0, blocked: null, ceiling: null } },
          { role: 'reviewer', index: 0, agent: 'code-reviewer', isolate: false, reviews: true, ...(state.reviewerLane ? { atPredecessor: state.reviewerLane } : {}),
            plan: { id: 'code-reviewer', from: 'prefer', candidates: [candidate('agent-b', 'Agent B · Model Two')], winner: 0, blocked: null, ceiling: null } },
        ],
        commands: policy.roles.flatMap(role => role.kind === 'check' ? [{ role: role.id, run: role.check.run, cwd: '.', timeout: role.check.timeout }] : []),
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
      const run = { id: `run-${state.starts.length}`, goal: `goal-${state.starts.length}`, device: by.client, key: by.via === 'phone' ? by.request ?? '' : '', running: true, at: state.now }
      state.runs.push(run)
      return { id: run.id, goal: run.goal } as unknown as FlowExecution
    },
    runOfRequest: (device, key, since) => state.runs.findLast(run => run.device === device && run.key === key && (run.at ?? state.now) >= since) ?? null,
    // As the host asks it: still paired here, and still allowed to run things.
    paired: device => attached?.state().enabled === true && attached.state().devices.some(one => one.id === device && one.tiers.includes('run')),
    connected: () => attached?.state().enabled === true,
    brand: runtime => runtime === 'agent-a' ? 'codex' : null,
  }
  const flowDoor = new PhoneFlowDoor(ports)
  const browserDoor = new PhoneFlowDoor({ ...ports, via: 'browser', starts: browserStarts(starts, () => true, text => text), paired: () => true })
  const unused = async (): Promise<never> => { throw new Error('not part of this test') }
  const work = new PhoneWork({
    workspace: { workItems: async () => state.team ? [TEAM_ITEM] : [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    startTeam: async (_root, goal) => { state.plans.push(goal); return `plan-${state.plans.length}` },
    flowDoor,
    teamRun: async team => team === TEAM ? state.team : null,
    stopTeamRun: async (run, reason, via) => {
      state.stops.push([run, reason])
      state.stopVia = via
      await state.stopGate
      // As the engine does it: the Run is stopped, and then what the stop still owes (the person's cards) is cleaned
      // up, which is the part that can fail and be asked for again.
      state.runState[run] = 'stopped'
      if (state.stopCleanupFails > 0) {
        state.stopCleanupFails -= 1
        const held = state.team
        if (held?.facts.execution.id === run) state.team = { ...held, facts: { ...held.facts, execution: { ...held.facts.execution, state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason } } }
        throw new Error('Person card #4 could not be saved as abandoned. Retry stop to finish this run’s cleanup.')
      }
      const held = state.team
      if (held?.facts.execution.id === run) state.team = { ...held, facts: { ...held.facts, execution: { ...held.facts.execution, state: 'stopped', end: { kind: 'stopped', by: 'person', via }, reason } } }
    },
    // One Run by its id and the Team it is of: the Team's own while it is on it, what a test says became of an earlier
    // one, a Run of another Team, or nothing where the desk has no such Run.
    runOf: run => {
      // A Run that ends by itself after it was first looked at: what a stop finds when it looks again.
      if (state.endsAfterLook[run] !== undefined && (state.endsAfterLook[run] -= 1) < 0) return { team: TEAM, state: 'ended' }
      const execution = state.team?.facts.execution
      if (execution?.id === run) return { team: TEAM, state: execution.state === 'running' || execution.state === 'stalled' ? 'running' : execution.end?.kind === 'stopped' ? 'stopped' : 'ended' }
      if (state.runState[run]) return { team: TEAM, state: state.runState[run] }
      return state.otherRuns[run] ? { team: state.otherRuns[run], state: 'running' } : null
    },
    deskName: () => 'Studio', home: '/home/dev',
    seatName: runtime => runtime === RT ? 'Agent A' : null,
    isOwn: () => false, isSeat: (runtime, id) => runtime === RT && id === SEAT, summary: () => null, read: unused,
    live: (runtime, id) => ({ running: false, pending: runtime === RT && id === SEAT ? state.pending : [], cwd: CWD }),
    respond: async params => { state.responded.push(params); state.pending = state.pending.filter(one => one.id !== params.approvalId) }, defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => [root], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}),
    create: unused, send: unused, queue: unused, interrupt: unused,
    hasSecret: () => false, now: () => state.now,
  })
  const ctx = {
    phone: { state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a),
      deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d) },
    goals: { withListSnapshot: <T>(build: () => Promise<T>) => build() },
    evidence: { withOneRead: <T>(build: () => Promise<T>) => build() },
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
    dir, root, state, starts, pair, allowStarts, started, running, host, browserDoor,
    close: async () => { await running.close() },
    done: async () => { await running.close(); await rm(dir, { recursive: true, force: true }) },
  }
}

const key = (n: number): string => `6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a${String(n).padStart(2, '0')}`
const revision = phoneFlowRevision(SOURCE)
const look = (n: number, over: Record<string, unknown> = {}) => ({ project: PROJECT, flow: FLOW, revision, goal: GOAL, key: key(n), ...over })
const go = (n: number, over: Record<string, unknown> = {}) => ({ project: PROJECT, flow: FLOW, goal: GOAL, key: key(n), ...over })

const saved = (id: string, name: string, over: Partial<FlowEntry> = {}, source: string | null = SOURCE) => ({
  entry: { id, name, origin: 'project', path: `.harnessdesk/flows/${id}.yml`, description: null, format: 'agents',
    problem: null, policy: source === null ? null : policyOf(source), shadows: [], ...over } satisfies FlowEntry,
  source,
})
/** Ask the same catalogue through each door without opening a link. */
const list = async (entries: ReturnType<typeof saved>[], via: 'phone' | 'browser' | 'assistant' = 'phone') => {
  const r = await record(true)
  try {
    const unused = (): never => { throw new Error('listing only') }
    return await new PhoneFlowDoor({
      via, starts: r.open(), catalog: async () => entries, now: unused, deskName: unused, preview: unused,
      start: unused, runOfRequest: unused, paired: unused, connected: unused,
    }).flows(CWD)
  } finally { await r.done() }
}

test('only a phone learns which saved Flows start at the computer and why', async () => {
  const ready = saved(FLOW, 'Write, check and review')
  const entries = [
    saved('shared', 'Shared writer', {}, SOURCE.replace('isolate: true, ', '')),
    ready,
    saved('extension', 'Tidy for dev@example.com', { origin: 'plugin' }),
    saved('broken', 'Unavailable', { format: null, problem: 'Cannot read /home/dev/private/broken.yml.' }, null),
    saved('dev@example.com', 'Nightly tidy'),
    saved('private file '.repeat(10), 'private file '.repeat(10)),
    saved('the-staging-bucket-of-the-checkout-service-for-orders', 'Long file name'),
  ]
  const phone = await list(entries)
  assert.deepEqual(await list([ready]), { flows: phone.flows })
  assert.deepEqual(phone.flows.map(flow => flow.id), [FLOW])
  const file = 'This Flow’s file name cannot be sent to a phone in full.'
  assert.deepEqual(phone, { flows: phone.flows, atComputer: [
    { name: 'Shared writer', why: 'This Flow writes in the project’s own checkout. A phone starts only a Flow whose writing roles work in a checkout of their own (isolate: true).' },
    { name: 'Tidy for …', why: 'A Flow a plugin provides starts at the computer.' },
    { name: 'Unavailable', why: 'Cannot read ….' },
    { name: 'Nightly tidy', why: file },
    { name: 'A Flow', why: file },
    { name: 'Long file name', why: file },
  ] })
  const browser = await list(entries, 'browser')
  assert.deepEqual(browser, { flows: phone.flows })
  assert.deepEqual(browserDeskResult('workspace/team/flows', browser, ['read']), browser)
  const assistant = await list(entries, 'assistant')
  assert.deepEqual(Object.keys(assistant), ['flows'])
  const id = assistant.flows[0]!.id
  assert.notEqual(id, FLOW)
  assert.deepEqual(assistantResult('workspace/team/flows', assistant, ['read']), { flows: [{ id, revision, name: ready.entry.name }] })
})

test('each list has its own limit and catalogue errors never send a fragment of a Flow or a sentence', async () => {
  const ready = Array.from({ length: 51 }, (_, i) => saved(`ready-${i}`, 'Ready'))
  const broken = Array.from({ length: 51 }, (_, i) => saved(`broken-${i}`, `Broken ${i}`, {
    format: null, problem: i ? 'Cannot read this Flow. ' + 'More detail '.repeat(30) : 'line 2: "private instructions" is not "key: value"',
  }, null))
  for (const entries of [[...ready, ...broken], [...broken, ...ready]]) {
    const answer = await list(entries)
    assert.deepEqual(answer.flows.map(flow => flow.id), ready.slice(0, 50).map(one => one.entry.id))
    assert.ok('atComputer' in answer && Array.isArray(answer.atComputer))
    assert.equal(answer.atComputer.length, 50)
    assert.deepEqual(answer.atComputer[0], { name: 'Broken 0', why: 'The computer could not read this Flow.' })
    assert.deepEqual(answer.atComputer[49], { name: 'Broken 49', why: 'Cannot read this Flow.' })
  }
})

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
        { role: 'writer', kind: 'writer', grant: 'edit', agent: { name: 'Agent A', model: 'Model One', runs: 'Model One', brand: 'codex' } },
        { role: 'reviewer', kind: 'reviewer', independent: true, grant: 'read', agent: { name: 'Agent B', model: 'Model Two', runs: 'Model Two' } },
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

test('phone and browser show the project check and start the previewed Write and review policy', async () => {
  const d = await door(undefined, true)
  try {
    const manifest = join(d.root, 'package.json')
    const packageManager = (manager: string) => writeFile(manifest, JSON.stringify({ packageManager: manager, scripts: { test: 'node check.mjs' } }))
    const browser = { id: 'browser-1', name: 'Browser' }
    const source = await readFile(new URL('../../flows/fix-and-review.yml', import.meta.url), 'utf8')
    const choice = { flow: 'fix-and-review', revision: phoneFlowRevision(source) }
    d.state.flow = choice.flow
    d.state.origin = 'builtin'
    d.state.source = source
    await packageManager('pnpm@10.0.0')
    await d.allowStarts()
    const phone = await d.pair()
    const listed = (await phone.request('workspace/team/flows', { project: PROJECT })).result
    assert.deepEqual(listed.flows.map((flow: { id: string; checks: string[] }) => [flow.id, flow.checks]), [['fix-and-review', ['verify']]])
    const phonePreview = (await phone.request('workspace/team/preview', look(1, choice))).result
    assert.deepEqual(phonePreview.checks, [{ name: 'verify', command: 'pnpm test' }])
    const browserPreview = browserDeskResult('workspace/team/preview', await d.browserDoor.preview(browser, d.root, PROJECT, look(2, choice)), ['read', 'run'])
    assert.deepEqual(browserPreview && (browserPreview as { checks: unknown }).checks, phonePreview.checks)

    // A later suggestion is a new preview. Starting either already shown draft must use its original command.
    await packageManager('npm@11.0.0')
    assert.deepEqual((await phone.request('workspace/team/start', go(1, { flow: choice.flow }))).result, { id: 'goal-1', run: 'run-1' })
    assert.deepEqual(await d.browserDoor.start(browser, d.root, PROJECT, go(2, { flow: choice.flow })), { id: 'goal-2', run: 'run-2' })
    assert.deepEqual(d.state.starts.map(({ by }) => by.via), ['phone', 'browser'])
    for (const [index, { request }] of d.state.starts.entries()) {
      assert.equal(request.source, d.state.previews[index]?.source)
      const policy = policyOf(request.source)
      assert.ok(policy.roles.some(role => role.id === 'writer' && role.kind === 'agent' && role.isolate))
      assert.ok(policy.roles.some(role => role.id === 'verify' && role.kind === 'check' && role.check.run === 'pnpm test' && role.check.onRequest))
      assert.ok(policy.rules.some(rule => rule.on === 'verify' && rule.when?.every?.includes('fail') && rule.then.role === 'writer'))
    }
    // A Run this door made is run again with the check it was made with, and not once the project's is another. One made
    // of the saved text as it stands, as the window's are, is the same Flow too.
    const { source: made, vars } = d.state.starts[0]!.request, again = (text: string) => d.browserDoor.again(browser.id, d.root, { source: text, vars })
    assert.equal(await again(made), null)
    assert.deepEqual(await again(source), { flow: choice.flow, task: GOAL })
    // A task is offered again only when nothing in it could be hidden, a word as long as a key included.
    const long = 'read-the-orders-page-and-write-down-what-is-missing'
    assert.equal(await d.browserDoor.again(browser.id, d.root, { source, vars: Object.fromEntries(Object.entries(vars).map(([id, value]) => [id, value === GOAL ? long : value])) }), null)
    await packageManager('pnpm@10.0.0')
    assert.deepEqual(await again(made), { flow: choice.flow, task: GOAL })
    await packageManager('npm@11.0.0')
    assert.deepEqual((await phone.request('workspace/team/preview', look(3, choice))).result.checks, [{ name: 'verify', command: 'npm test' }])

    await writeFile(manifest, JSON.stringify({ scripts: {} }))
    assert.deepEqual((await phone.request('workspace/team/preview', look(4, choice))).result.checks, [])
    assert.ok(policyOf(d.state.previews.at(-1)!.source).rules.some(rule => rule.on === 'writer' && rule.then.role === 'reviewer'))

    d.state.flow = FLOW
    d.state.origin = 'project'
    await packageManager('npm@11.0.0')
    d.state.source = source.replace('    grant: edit', '    isolate: true\n    grant: edit')
    const copy = (await phone.request('workspace/team/preview', look(5, { revision: phoneFlowRevision(d.state.source) }))).result
    assert.deepEqual(copy.checks, [{ name: 'verify', command: 'npm test' }], 'a saved isolated copy also gets the project default')
    d.state.source = SOURCE
    assert.deepEqual((await phone.request('workspace/team/preview', look(6))).result.checks, [{ name: 'verify', command: 'pnpm test' }], 'the saved check wins')
    assert.equal(d.state.previews.at(-1)?.source, SOURCE)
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
    const onlyAtComputer = (why: string) => ({ flows: [], atComputer: [{ name: 'Write, check and review', why }] })
    assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result, onlyAtComputer(d.state.problem))
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'notStartable')
    d.state.problem = null
    // Work started away from the desk never writes in the project's own checkout: the Flow must say its writer has its own.
    d.state.source = SOURCE.replace('isolate: true, ', '')
    const writers = (await phone.request('workspace/team/flows', { project: PROJECT })).result
    const shared = (await phone.request('workspace/team/preview', look(1, { revision: phoneFlowRevision(d.state.source) }))).result
    assert.equal(shared.code, 'notStartable')
    assert.match(shared.problem, /checkout of their own/)
    assert.deepEqual(writers, onlyAtComputer(shared.problem))
    // Nothing of a phone's start runs in the project's own folder: not its first step, not a check, not a reading seat.
    for (const [what, source] of [
      ['a check told to run in a folder of the project', SOURCE.replace('timeout: 900 }', 'timeout: 900, cwd: packages/app }')],
      ['a first step that is not in a checkout of its own', SOURCE.replace('seed: { role: writer,', 'seed: { role: reviewer,')],
      ['a command that names a home folder', SOURCE.replace('pnpm test', '/home/jane/bin/verify')],
      ['a command that carries a key', SOURCE.replace('pnpm test', 'API_TOKEN=sk-abcdefghijklmnop pnpm test')],
    ] as const) {
      d.state.source = source
      const listed = (await phone.request('workspace/team/flows', { project: PROJECT })).result
      const answer = (await phone.request('workspace/team/preview', look(1, { revision: phoneFlowRevision(source) }))).result
      assert.equal(answer.code, 'notStartable', what)
      assert.deepEqual(listed, onlyAtComputer(answer.problem), what)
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
  // And one admitted the day before, whose place was in that day's count, not today's.
  kept.keys.push({ kind: 'start', device: id!, key: key(6), at: kept.keys[0].at - 25 * 60 * 60 * 1000, state: 'starting', flow: FLOW })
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
    // Nothing was started, so it costs nothing: its place in the day's count goes back, once, though the ticket of
    // that claim died with the desk.
    assert.equal(await second.started(), 4, 'five were counted; the one that made nothing is given back')
    assert.equal((await phone.request('workspace/team/start', go(3))).result.code, 'failed', 'and it never starts under that key')
    assert.equal((await phone.request('workspace/team/receipt', { key: key(3) })).result.state, 'failed')
    assert.equal(await second.started(), 4, 'asked again, it is not given back twice')
    assert.equal(await second.started(), 4, 'the key whose Run was made keeps its place')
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
    assert.equal(await second.started(), 3, 'given up with no Team: that one goes back too, and the two Runs that were made still count')
    // A start from another day that made nothing fails the same way, and gives nothing back to today.
    assert.equal((await phone.request('workspace/team/receipt', { key: key(6) })).result.state, 'failed')
    assert.equal(await second.started(), 3)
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
    // One still being made waits. One that ended with no Team started nothing, so its key is free again.
    assert.equal((await ask('workspace/team/start', go(2))).code, 'keyUsed')
    assert.deepEqual(await ask('workspace/team/receipt', { key: key(2) }), { state: 'starting' })
    assert.deepEqual(await ask('workspace/team/receipt', { key: key(3) }), { state: 'unknown' })
    assert.equal((await ask('workspace/team/preview', look(3))).key, key(3))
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
  seats: [{ id: 'seat-writer', runtime: RT, session: SEAT, name: 'writer' }],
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
    assert.deepEqual(item.team.run, { id: 'run-1', state: 'running', needs: 0, fromPhone: true,
      path: [{ name: 'Writer', state: 'working' }, { name: 'Verify', state: 'future' }, { name: 'Reviewer', state: 'future' }, { name: 'Merge the reviewed change', state: 'future' }] })
    // A read-only phone reads; it does not stop. A Team it names that has no Run is refused in a sentence.
    assert.equal((await reader.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(9) })).error.code, 'tierNotGranted')
    const missing = await reader.request('workspace/team/run/read', { id: 'goal-unknown' })
    assert.equal(missing.error.code, 'methodFailed')
    assert.match(missing.error.message, /no Flow run/)
    assert.equal((await reader.request('workspace/team/changes', { id: TEAM })).error.code, 'methodFailed', 'no writing checkout yet: said, not guessed')
    for (const params of [{}, { id: '' }, { id: TEAM, extra: 1 }]) assert.equal((await reader.request('workspace/team/run/read', params)).error.code, 'badRequest')
    reader.close()

    const phone = await d.pair(['read', 'run'])
    for (const params of [{ id: TEAM }, { id: TEAM, run: 'run-1' }, { id: TEAM, key: key(9) }, { id: TEAM, run: '', key: key(9) }]) {
      assert.equal((await phone.request('workspace/team/stop', params)).error.code, 'badRequest', 'a stop carries its key and the Run it stops')
    }
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(9), phone: 'someone-else' })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stops, [['run-1', 'Stopped from Jane’s phone']], 'the reason names the phone the link proved')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(9) })).result, { state: 'stopped' }, 'the same key answers the same')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(10) })).result, { state: 'not-running' }, 'a new key finds that Run already ended')
    // A Run of another Team, and one the desk does not have, are refused in a sentence, and their keys are still free.
    d.state.otherRuns['run-elsewhere'] = 'goal-other'
    for (const run of ['run-elsewhere', 'run-nowhere']) {
      const refused = await phone.request('workspace/team/stop', { id: TEAM, run, key: key(11) })
      assert.equal(refused.ok, false, run)
      assert.match(refused.error.message, /not a Run of this Team/, run)
    }
    assert.equal(await d.starts.record(d.running.control.state().devices.find(one => one.tiers.includes('run'))!.id, key(11)), null, 'nothing was claimed for a Run that was refused')
    // The new key found the Run stopped already. It is asked to stop all the same, so that anything an earlier stop
    // still owed is closed; no other Run is touched, and the answer says nothing changed.
    assert.deepEqual(d.state.stops.map(([run]) => run), ['run-1', 'run-1'])
    const after = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.deepEqual([after.state, after.reason, after.stoppedBy], ['stopped', 'Stopped from Jane’s phone', 'person'])
    const paired = d.running.control.state().devices.find(one => one.tiers.includes('run'))!.id
    assert.deepEqual(d.state.stopVia, { via: 'phone', client: paired, name: 'Jane’s phone' }, 'the Run keeps which phone it was')
    assert.equal(PHONE_POLICY.methods['workspace/team/run/read'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/changes'], 'read')
    assert.equal(PHONE_POLICY.methods['workspace/team/stop'], 'run')
    phone.close()
  } finally { await d.done() }
})

const STALLED = 'The Seat for card #1 could not be opened: The model is not available.', NEXT = 'Next: choose an available model, then choose Run again.'
/** That Run once it stalled, with what the host says it was made of. */
const stalledRun = (over: Partial<FlowExecution> = {}, ran: Partial<NonNullable<PhoneTeamRunSource['ran']>> = {}): PhoneTeamRunSource => {
  const held = teamRun()
  return { ...held, ran: { root: CWD, source: SOURCE, vars: { work: GOAL }, ...ran },
    facts: { ...held.facts, execution: { ...held.facts.execution, state: 'stalled', end: { kind: 'stalled' }, reason: `${STALLED}\n${NEXT}`, ...over } } }
}

test('a Team that stands still says what a phone may do about it, and Run again starts the same Flow on the same task after a look', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    d.state.team = stalledRun()
    const phone = await d.pair()
    const read = async (from = phone) => (await from.request('workspace/team/run/read', { id: TEAM })).result
    const run = await read()
    assert.deepEqual([run.why, run.canStop, run.canRunAgain, run.again], [`${STALLED}\n${NEXT}`, true, true, { project: PROJECT, flow: FLOW, task: GOAL }])
    // What `again` names is what the calls take, as it stands: the list for the revision, the look, the start.
    const { project, flow, task } = run.again
    const listed = (await phone.request('workspace/team/flows', { project })).result.flows.find((one: { id: string }) => one.id === flow)
    const shown = (await phone.request('workspace/team/preview', { project, flow, revision: listed.revision, goal: task, key: key(30) })).result
    assert.equal(shown.problem, undefined)
    assert.equal(d.state.starts.length, 0, 'a look starts nothing')
    assert.equal((await phone.request('workspace/team/start', { project, flow, goal: task, key: key(30) })).result.run, 'run-1')
    assert.deepEqual([d.state.starts[0]!.request.source, d.state.starts[0]!.request.vars], [SOURCE, { work: GOAL }])
    assert.deepEqual(d.state.stops, [], 'the one that stalled is left as it is')

    // One that ended short of its end may be run again too. One that goes on or got there may not.
    const may = async (team: PhoneTeamRunSource, from = phone) => { d.state.team = team; const said = await read(from); assert.equal(said.canRunAgain, said.again && true); return said.canRunAgain === true }
    assert.equal(await may(stalledRun({ state: 'stopped', end: { kind: 'stopped', by: 'person' } })), true)
    assert.equal(await may(stalledRun({ state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 } })), true)
    assert.equal(await may(stalledRun({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'blocked' } })), true)
    assert.equal(await may(stalledRun({ state: 'running', end: null, reason: null })), false)
    assert.equal(await may(stalledRun({ state: 'settled', end: { kind: 'complete' } })), false)
    // The host names nothing a start could be made of (a trigger's Run, the Lead's, one on a pull request).
    assert.equal(await may({ ...stalledRun(), ran: undefined }), false)

    // Only the same Flow, and only a task that reaches a phone whole and is all the Run was given.
    assert.equal(await may(stalledRun({}, { source: `${SOURCE}# changed since\n` })), false, 'the Flow was changed')
    d.state.saved = false
    assert.equal(await may(stalledRun()), false, 'the Flow is gone')
    d.state.saved = true
    d.state.origin = 'plugin'
    assert.equal(await may(stalledRun()), false, 'a phone cannot start it')
    d.state.origin = 'project'
    assert.equal(await may(stalledRun({}, { vars: { work: GOAL, brief: 'Read the ticket first.' } })), false)
    assert.equal(await may(stalledRun({}, { vars: { work: GOAL, brief: '' } })), true, 'an input left empty is none')
    for (const task of ['Fix /home/dev/acme-app/src/a.ts', 'Write to dev@example.com', 'x'.repeat(2001), '  ']) assert.equal(await may(stalledRun({}, { vars: { work: task } })), false, task.slice(0, 40))
    assert.equal(await may(stalledRun({}, { root: '/home/dev/elsewhere' })), false, 'the project is not open')

    // Only for a device a start would be taken from.
    const reader = await d.pair(['read'])
    d.state.team = stalledRun()
    assert.deepEqual([(await read(reader)).canStop, (await read(reader)).canRunAgain, (await read(reader)).why], [undefined, undefined, `${STALLED}\nNext: choose an available model.`], 'and nobody is sent to a button that is not there')
    await d.allowStarts(false)
    assert.deepEqual([(await read()).canStop, (await read()).canRunAgain, (await read()).why], [true, undefined, `${STALLED}\nNext: choose an available model.`], 'the switch is off')
    await d.allowStarts(true, 1)
    assert.equal((await read()).canRunAgain, undefined, 'the day’s starts are used')
    reader.close(); phone.close()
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
    const row = (await phone.request('workspace/read', {})).result.items[0].team.run
    assert.equal(row.state, 'needs-you', 'the list says the same')
    assert.deepEqual(row.path[0], { name: 'Writer', state: 'waiting' }, 'and the step that seat works on waits, as on the desk’s board')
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
    assert.deepEqual(run.checks[0], { name: 'verify', command: 'pnpm test', state: 'failed', exit: 1, outcome: 'fail', commit: COMMIT, at: 5 }, 'that it failed, and nothing it printed')
    const listed = (await phone.request('workspace/read', {})).result
    assert.deepEqual(listed.items[0].team.run, { id: 'run-1', state: 'checks-failed', needs: 0, fromPhone: true,
      path: [{ name: 'Writer', state: 'done' }, { name: 'Verify', state: 'done' }, { name: 'Reviewer', state: 'future' }, { name: 'Merge the reviewed change', state: 'future' }] })
    for (const sent of [run, listed]) assert.ok(!JSON.stringify(sent).includes('not ok 3') && !JSON.stringify(sent).includes('1 failed'))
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

test('a start the desk’s own quit cut off says so, and does not say the phone lost its permission', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The desktop closes its connections first when it quits, with the start still under way.
    d.state.atStart = async () => { await d.running.close() }
    const from = { phone: phone.id, device: { id: 'phone:quit', label: 'Jane’s phone' } }
    const answer = await d.host.call('workspace/team/start', { ...go(1), ...from }) as { id: string; code?: string; problem?: string }
    assert.deepEqual([answer.id, answer.code], ['', 'failed'])
    assert.equal(answer.problem, 'The computer closed its connections before this start finished. Nothing was started.')
    // What the key is told afterwards, which is what a page asks once the desktop is back.
    const receipt = await d.host.call('workspace/team/receipt', { key: key(1), ...from }) as { state: string; problem?: string }
    assert.deepEqual([receipt.state, receipt.problem], ['failed', answer.problem])
    assert.equal(d.state.starts.length, 0)
    assert.equal(await d.started(), 0, 'and the day’s count was given back')
  } finally { await d.done() }
})

test('a stop’s key is kept for its two days, never dropped to make room, and never pushes out the key of a Run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
  try {
    let now = Date.parse('2026-12-23T10:00:00')
    const starts = new PhoneStarts(join(dir, 'phone-starts.json'), { now: () => now, localDay: ms => new Date(ms).toISOString().slice(0, 10) })
    await starts.set(0, { mayStart: true })
    assert.equal((await starts.claim('device-1', key(1), FLOW)).state, 'claimed')
    await starts.settle('device-1', key(1), { id: 'goal-1', run: 'run-1' })
    const name = (n: number): string => `stop-key-${String(n).padStart(3, '0')}`
    for (let n = 0; n < PHONE_STOPS_HELD; n++) {
      now += 1000
      // Written with the Run it stops before anything is stopped, and then with what the stop came to.
      assert.deepEqual(await starts.claimStop('device-2', name(n), 'goal-1', `run-${n}`), { state: 'claimed' })
      await starts.stopped('device-2', name(n), 'stopped')
    }
    const first = await starts.record('device-2', name(0))
    assert.deepEqual(first?.kind === 'stop' && [first.team, first.run, first.result], ['goal-1', 'run-0', 'stopped'], 'the oldest stop key is still there, with its Run')
    assert.deepEqual(await starts.record('device-1', key(1)).then(record => record?.kind === 'start' && record.run), 'run-1', 'the Run’s key is still remembered')
    // One more than is kept: refused, and nothing is forgotten to make room for it.
    assert.deepEqual(await starts.claimStop('device-2', name(PHONE_STOPS_HELD), 'goal-1', 'run-x'), { state: 'full' })
    assert.equal(await starts.record('device-2', name(PHONE_STOPS_HELD)), null)
    assert.ok(await starts.record('device-2', name(0)))
    // Another phone's stops are its own count.
    assert.deepEqual(await starts.claimStop('device-3', name(0), 'goal-1', 'run-1'), { state: 'claimed' })
    // The same key again is the same record, whatever Run it names now.
    const again = await starts.claimStop('device-2', name(0), 'goal-1', 'run-later')
    assert.deepEqual(again.state === 'used' && again.record.kind === 'stop' && again.record.run, 'run-0')
    const kept = JSON.parse(await readFile(join(dir, 'phone-starts.json'), 'utf8')).keys as { kind: string }[]
    assert.equal(kept.filter(one => one.kind === 'stop').length, PHONE_STOPS_HELD + 1)
    // Keys are forgotten after two days, and not before; then there is room again.
    now += 47 * 60 * 60 * 1000
    assert.ok(await starts.record('device-2', name(0)))
    now += 2 * 60 * 60 * 1000
    assert.deepEqual(await starts.claimStop('device-2', 'stop-key-later', 'goal-1', 'run-9'), { state: 'claimed' })
    assert.equal(await starts.record('device-2', name(0)), null)
    assert.equal(await starts.record('device-1', key(1)), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a stop the desk claimed and never answered stops only the Run it named, after a restart too', async () => {
  const first = await door()
  let phoneKey: PhoneSim['key'], deskPub: string, id: string
  try {
    first.state.team = teamRun()
    const phone = await first.pair()
    phoneKey = phone.key; deskPub = phone.offer!.deskPub; id = phone.id
    // The desk wrote the key down for run-1 and went away before it stopped anything or answered.
    assert.deepEqual(await first.starts.claimStop(id, key(1), TEAM, 'run-1'), { state: 'claimed' })
    phone.close()
  } finally { await first.close() }

  const d = await door(first.dir)
  try {
    // By the time the phone sends the stop again the Team is on a later Run, and run-1 ended on its own.
    const next = teamRun()
    d.state.team = { ...next, facts: { ...next.facts, execution: { ...next.facts.execution, id: 'run-2' } } }
    d.state.runState['run-1'] = 'ended'
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(d.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' })
    assert.equal(d.state.stops.length, 0, 'the later Run was left alone')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' }, 'and the answer stands')
    // A key claimed for a Run that is still going stops that Run when it is sent again, and is refused for any other.
    assert.deepEqual(await d.starts.claimStop(id!, key(2), TEAM, 'run-0'), { state: 'claimed' })
    d.state.runState['run-0'] = 'running'
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-2', key: key(2) })).ok, false, 'the key is run-0’s')
    assert.equal(d.state.stops.length, 0)
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-0', key: key(2) })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stops.map(([run]) => run), ['run-0'])
    // A stop whose key cannot be written down stops nothing.
    await chmod(d.dir, 0o500)
    try {
      const unwritten = await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(3) })
      assert.equal(unwritten.ok, false)
      assert.deepEqual(d.state.stops.map(([run]) => run), ['run-0'], 'nothing was stopped under a key that could not be kept')
    } finally { await chmod(d.dir, 0o700) }
    phone.close()
  } finally { await d.done() }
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

test('a start refused because uncommitted files changed says that, not that the Flow did', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    d.state.failStart = Object.assign(new Error(CHANGED_CHECKOUT), { wireCode: 'refused' })
    const answer = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([answer.id, answer.code], ['', 'failed'])
    assert.match(answer.problem, /not committed/)
    assert.doesNotMatch(answer.problem, /seating/)
    assert.match(answer.problem, /new request/)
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
    const first = phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: stopKey })
    for (let i = 0; i < 200 && d.state.stops.length === 0; i++) await new Promise(r => setTimeout(r, 5))
    const second = phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: stopKey })
    d.state.otherRuns['run-elsewhere'] = 'goal-other'
    d.state.runState['run-0'] = 'running'
    const other = await phone.request('workspace/team/stop', { id: 'goal-other', run: 'run-elsewhere', key: stopKey })
    assert.equal(other.ok, false, 'the key is taken for the Team it was first sent with')
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-0', key: stopKey })).ok, false, 'and for the Run it was first sent with')
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(d.state.stops.length, 1, 'the second call waits; it does not stop again')
    open()
    assert.deepEqual((await first).result, { state: 'stopped' })
    assert.deepEqual((await second).result, { state: 'stopped' }, 'and is told what the first was told')
    assert.equal(d.state.stops.length, 1)
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: stopKey })).result, { state: 'stopped' }, 'as is every later call')
    // Two stops sent together under one key, before either has read anything, are one stop too.
    d.state.team = teamRun()
    d.state.stopGate = null
    const together = await Promise.all([1, 2, 3].map(() => phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(10) })))
    assert.deepEqual(together.map(answer => answer.result), [{ state: 'stopped' }, { state: 'stopped' }, { state: 'stopped' }])
    assert.equal(d.state.stops.length, 2, 'one more stop, not three')
    phone.close()
  } finally { await d.done() }
})

// ------------------------------------------------------------------ what a second reader of the door found

const routed = (roles: string[], seed: string, rules: string[]): string => [
  'version: 2', 'name: Look and check', 'inputs:', '  work: { label: Task }', 'roles:', ...roles,
  '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  `seed: { role: ${seed}, title: "{{work}}" }`, 'rules:', ...rules, 'messaging: board-only', 'wait: 240', '',
].join('\n')
const SCOUT = '  scout: { kind: agent, uses: [implementer], isolate: true, grant: read, independentOf: [] }'
const WRITER = '  writer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }'

test('a Flow with a check that no writer comes before is not a phone’s to start: the check would have no checkout of its own to run in', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    for (const [what, source] of [
      // Isolated, and only reading: the engine counts no writer, so the check after it would run in the project's folder.
      ['a reader, then the check', routed([SCOUT], 'scout', ['  - { id: to-verify, on: scout, then: { role: verify, title: Check it } }'])],
      ['a reader, the check, and only then the writer', routed([SCOUT, WRITER], 'scout', [
        '  - { id: to-verify, on: scout, then: { role: verify, title: Check it } }', '  - { id: to-writer, on: verify, when: { every: [pass] }, then: { role: writer, title: Write it } }'])],
    ] as const) {
      assert.equal(parseFlowPolicy(source).document?.format, 'agents', `${what}: the Flow itself is a valid one`)
      d.state.source = source
      const listed = (await phone.request('workspace/team/flows', { project: PROJECT })).result
      assert.deepEqual(listed.flows, [], what)
      assert.match(listed.atComputer[0].why, /before any step has written/, what)
      assert.doesNotMatch(listed.atComputer[0].why, /verify/, what)
      const refused = (await phone.request('workspace/team/preview', { ...look(1), revision: phoneFlowRevision(source) })).result
      assert.equal(refused.code, 'notStartable', what)
      assert.match(refused.problem, /verify check .* before any step has written/, what)
    }
    assert.equal(d.state.previews.length, 0, 'refused before anything is weighed')
    // A reader first is no trouble while the check follows a writer: that Flow is offered, and its preview is given.
    const planned = routed([SCOUT, WRITER], 'scout', [
      '  - { id: to-writer, on: scout, then: { role: writer, title: Write it } }', '  - { id: to-verify, on: writer, when: { every: [committed] }, then: { role: verify, title: Check it } }'])
    assert.equal(parseFlowPolicy(planned).document?.format, 'agents')
    d.state.source = planned
    assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result.flows.map((flow: { id: string }) => flow.id), [FLOW])
    const offered = (await phone.request('workspace/team/preview', { ...look(2), revision: phoneFlowRevision(planned) })).result
    assert.equal(offered.code, undefined, offered.problem)
    assert.deepEqual(offered.checks, [{ name: 'verify', command: 'pnpm test' }])
  } finally { await d.done() }
})

test('a Flow whose file name would not reach a phone whole is not offered and cannot be named', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair(['read'])
    // File names are the catalogue's ids. An address and a key-shaped name are not sent to a phone that may only read.
    d.state.more = ['dev@example.com', 'sk-abcdefghijklmnop', 'nightly-tidy', 'Set-Cookie: sid="abc123def"; Path=x', 'cookie="sid=abc123def"', 'Authorization: Token abc123def', 'password="abc123def']
    const listed = (await phone.request('workspace/team/flows', { project: PROJECT })).result.flows.map((flow: { id: string }) => flow.id)
    assert.deepEqual(listed, [FLOW, 'nightly-tidy'])
    assert.ok(!JSON.stringify(listed).includes('abc123def'))
    assert.ok(!JSON.stringify(listed).includes('example.com') && !JSON.stringify(listed).includes('sk-'))
    const writer = await d.pair()
    const named = (await writer.request('workspace/team/preview', { ...look(1), flow: 'dev@example.com' })).result
    assert.equal(named.code, 'flowGone')
  } finally { await d.done() }
})

test('a key that is stopping a Run cannot start one, and a key that is starting one cannot stop one', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    d.state.team = teamRun()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    // The stop under this key is in flight when the previewed start arrives under the same key.
    let release = () => {}
    d.state.stopGate = new Promise<void>(resolve => { release = resolve })
    const stopping = phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })
    for (let i = 0; i < 200 && d.state.stops.length === 0; i++) await new Promise(r => setTimeout(r, 5))
    const start = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([start.id, start.code], ['', 'keyUsed'])
    assert.equal(d.state.starts.length, 0, 'nothing was started under a key that is stopping a Run')
    release()
    assert.deepEqual((await stopping).result, { state: 'stopped' })
    // And afterwards the key is the stop's: it never starts anything.
    assert.equal((await phone.request('workspace/team/start', go(1))).result.code, 'keyUsed')
    assert.equal(d.state.starts.length, 0)
    // The other way round: a start is under way under another key, and a stop arrives with that key.
    d.state.stopGate = null
    await phone.request('workspace/team/preview', look(2))
    let open = () => {}
    d.state.gate = new Promise<void>(resolve => { open = resolve })
    const starting = phone.request('workspace/team/start', go(2))
    for (let i = 0; i < 200 && d.state.starts.length === 0; i++) await new Promise(r => setTimeout(r, 5))
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(2) })).ok, false, 'a key that is starting a Run stops nothing')
    open()
    assert.deepEqual((await starting).result, { id: 'goal-1', run: 'run-1' })
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(2) })).ok, false, 'and afterwards the key is the start’s')
    assert.equal(d.state.stops.length, 1, 'only the first stop ever stopped anything')
  } finally { await d.done() }
})

test('a stop sent again never reaches a later Run, however many stops came between', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const phone = await d.pair()
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stops.map(([run]) => run), ['run-1'])
    // Many other stops from this phone follow, each with its own key.
    for (let n = 2; n <= 30; n++) assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(n) })).ok, true)
    // The Team goes on in a new Run. The first stop's answer was lost, and the phone sends it again.
    const next = teamRun()
    d.state.team = { ...next, facts: { ...next.facts, execution: { ...next.facts.execution, id: 'run-2' } } }
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'stopped' }, 'the first answer, for the Run it stopped')
    assert.ok(d.state.stops.every(([run]) => run === 'run-1'), 'the later Run was not stopped by an old request, or by any of the others')
  } finally { await d.done() }
})

test('a damaged record of the door reads as off, refuses starts and is kept, until the person sets the switch again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
  try {
    const path = join(dir, 'phone-starts.json')
    const clock = { now: () => Date.parse('2026-12-23T10:00:00'), localDay: (ms: number) => new Date(ms).toISOString().slice(0, 10) }
    const good = { version: 1, revision: 3, mayStart: true, chosen: true, dailyStarts: 10, day: '2026-12-23', started: 2,
      keys: [{ kind: 'start', device: 'phone-1', key: key(1), at: clock.now(), state: 'started', flow: FLOW, id: 'goal-1', run: 'run-1' }] }
    for (const [what, damaged] of [
      ['not JSON at all', '{"version":1,"revision":3,"mayStart":tr'],
      ['a number out of range', JSON.stringify({ ...good, dailyStarts: 0 })],
      ['one key it cannot read', JSON.stringify({ ...good, keys: [...good.keys, { kind: 'start', device: 'phone-1', key: key(2), at: clock.now(), state: 'unknown', flow: FLOW }] })],
    ] as const) {
      await writeFile(path, damaged)
      // Launched with the rig's default on: a record that cannot be read is no reason to open the door.
      const starts = new PhoneStarts(path, clock, () => true)
      assert.equal(await starts.enabled(), false, what)
      assert.equal((await starts.view()).mayStart, false, what)
      assert.deepEqual(await starts.claim('phone-1', key(3), FLOW), { state: 'refused', code: 'off', problem: (await starts.claim('phone-1', key(4), FLOW) as { problem: string }).problem }, what)
      assert.equal(await readFile(path, 'utf8'), damaged, `${what}: the file is left exactly as it was`)
      // A restart finds the same.
      assert.equal(await new PhoneStarts(path, clock, () => true).enabled(), false, what)
      // The person sets the switch: the damaged file is kept beside the new one, and the door works again.
      const view = await starts.view()
      assert.equal((await starts.set(view.revision, { mayStart: true })).mayStart, true, what)
      assert.equal((await starts.claim('phone-1', key(5), FLOW)).state, 'claimed', what)
      const kept = (await readdir(dir)).filter(name => name.startsWith('phone-starts.json.damaged'))
      assert.equal(kept.length, 1, what)
      assert.equal(await readFile(join(dir, kept[0]!), 'utf8'), damaged, what)
      await rm(join(dir, kept[0]!))
      await rm(path)
    }
    // No file at all is a new desk, not a damaged one: the launch default applies, as before.
    assert.equal(await new PhoneStarts(path, clock, () => true).enabled(), true)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a Flow whose check command holds a credential is not offered, and is refused by name', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    for (const command of [
      'curl -H \\"Cookie: sid=abc123\\" https://example.com/health',
      'upload --profile ci AKIAIOSFODNN7EXAMPLE', // hd-secrets-ok: a made-up lookalike the cleaning must take out
      'deploy the-staging-bucket-of-the-checkout-service-for-orders',
      'curl -H \\"X-Auth: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVlLTEyMw\\" https://example.com', // hd-secrets-ok: a made-up lookalike the cleaning must take out
    ]) {
      const source = SOURCE.replace('run: "pnpm test"', `run: "${command}"`)
      assert.equal(parseFlowPolicy(source).document?.format, 'agents', command)
      d.state.source = source
      assert.deepEqual((await phone.request('workspace/team/flows', { project: PROJECT })).result.flows, [], command)
      const refused = (await phone.request('workspace/team/preview', { ...look(1), revision: phoneFlowRevision(source) })).result
      assert.equal(refused.code, 'notStartable', command)
      assert.match(refused.problem, /not shown in full/, command)
    }
    assert.equal(d.state.previews.length, 0)
    // A step that may write by its grant, seated with an agent that only reviews, is no writer to the engine: the
    // check after it has none before it, which only the seating can tell, and the preview refuses.
    d.state.source = SOURCE
    d.state.writerReviews = true
    const reviewing = (await phone.request('workspace/team/preview', look(2))).result
    assert.equal(reviewing.code, 'notStartable')
    assert.match(reviewing.problem, /verify check .* before any step has written/)
  } finally { await d.done() }
})

test('the Flow a start runs is the entry the person looked at: another entry under the id, with the same text, is refused', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    // The project's copy is removed between the look and the start, and a plugin's Flow with the same text takes the id.
    await phone.request('workspace/team/preview', look(1))
    d.state.atStart = async () => { d.state.origin = 'plugin' }
    const swapped = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([swapped.id, swapped.code], ['', 'flowChanged'])
    // Another layer of the person's own with the same text is another entry too.
    d.state.origin = 'project'
    await phone.request('workspace/team/preview', look(2))
    d.state.atStart = async () => { d.state.origin = 'user' }
    assert.equal((await phone.request('workspace/team/start', go(2))).result.code, 'flowChanged')
    // And a Flow that stopped being one a phone may start, with its text unchanged where the phone can see.
    d.state.origin = 'project'
    await phone.request('workspace/team/preview', look(3))
    d.state.atStart = async () => { d.state.problem = 'A role names an agent this desk does not have.' }
    assert.equal((await phone.request('workspace/team/start', go(3))).result.code, 'flowChanged')
    assert.equal(d.state.starts.length, 0, 'nothing started')
    assert.equal((await d.starts.view()).remaining, 10, 'and nothing was counted')
  } finally { await d.done() }
})

test('a key used again after its two days answers for its own request, never with the Run the old one made', async () => {
  const d = await door()
  try {
    await d.allowStarts()
    const phone = await d.pair()
    await phone.request('workspace/team/preview', look(1))
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' })
    // Two days on, the next thing the desk writes forgets the key, and the phone may use it again.
    d.state.now += 49 * 60 * 60 * 1000
    await phone.request('workspace/team/preview', look(2))
    assert.deepEqual((await phone.request('workspace/team/start', go(2))).result, { id: 'goal-2', run: 'run-2' })
    // The old key's new start fails before any Run is made.
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, undefined, 'the key is free again')
    d.state.failStart = new Error('The agent could not be started.')
    const failed = (await phone.request('workspace/team/start', go(1))).result
    assert.deepEqual([failed.id, failed.code], ['', 'failed'], 'not the old Run under the same stamp')
    assert.equal((await phone.request('workspace/team/receipt', { key: key(1) })).result.state, 'failed')
    // The lookup itself: the newest Run under the stamp, and only one from this admission on.
    const stamped = (id: string, startedAt: number, request = key(1), client = 'device-1') => ({ id, startedAt, startedBy: { via: 'phone' as const, client, name: 'Jane’s phone', request } })
    const runs = [stamped('run-old', 100), stamped('run-other', 150, key(2)), stamped('run-new', 200), stamped('run-elsewhere', 250, key(1), 'device-2')]
    assert.equal(newestDeviceRun(runs, 'phone', 'device-1', key(1))?.id, 'run-new')
    assert.equal(newestDeviceRun(runs, 'phone', 'device-1', key(1), 150)?.id, 'run-new')
    assert.equal(newestDeviceRun(runs, 'phone', 'device-1', key(1), 201), undefined, 'a Run from before this admission is not its answer')
    assert.equal(newestDeviceRun(runs.slice(0, 2), 'phone', 'device-1', key(1), 150), undefined)
  } finally { await d.done() }
})

test('a key whose record was lost with a damaged file still answers with the Run it made, and the day keeps its count', async () => {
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
  const file = join(first.dir, 'phone-starts.json')
  await writeFile(file, (await readFile(file, 'utf8')).slice(0, 40))

  const d = await door(first.dir)
  try {
    // The Run is still there, with the phone's stamp on it; the desk's record of the key is not.
    d.state.runs.push({ id: 'run-1', goal: 'goal-1', device: id!, key: key(1), running: true, at: d.state.now })
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(d.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    assert.equal((await phone.request('workspace/team/flows', { project: PROJECT })).result.code, 'off', 'a record that cannot be read opens nothing')
    assert.deepEqual((await phone.request('workspace/team/receipt', { key: key(1) })).result, { state: 'started', id: 'goal-1', run: 'run-1' })
    assert.equal((await phone.request('workspace/team/preview', look(2))).result.code, 'off')
    // The person sets the switch again at the computer.
    await d.allowStarts()
    assert.equal(await d.started(), 1, 'the Run a phone started today is still counted')
    assert.equal((await phone.request('workspace/team/preview', look(1))).result.code, 'keyUsed')
    assert.deepEqual((await phone.request('workspace/team/start', go(1))).result, { id: 'goal-1', run: 'run-1' }, 'the key answers with its Run')
    assert.equal(d.state.starts.length, 0, 'and starts nothing again')
    assert.equal((await readdir(first.dir)).filter(name => name.startsWith('phone-starts.json.damaged')).length, 1, 'the damaged file is kept')
    phone.close()
  } finally { await d.done() }
})

test('a Run the Lead started reaches the phone as somebody else’s, not as started at this computer', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    const held = teamRun()
    const { startedBy: _phone, ...execution } = held.facts.execution
    // Started at the desk by its person: no stamp, no intake, no Lead.
    d.state.team = { ...held, facts: { ...held.facts, execution } }
    assert.equal((await phone.request('workspace/team/run/read', { id: TEAM })).result.startedBy, 'desk')
    // The same Run, which the host says the Lead manages.
    d.state.team = { ...held, facts: { ...held.facts, execution, lead: true } }
    const read = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.equal(read.startedBy, 'other')
    assert.equal(read.startedByName, undefined)
    const item = (await phone.request('workspace/read', {})).result.items.find((one: PhoneWorkItem) => one.id === TEAM)
    assert.equal(item.team.run.fromPhone, undefined)
  } finally { await d.done() }
})

// ------------------------------------------------------------------ the record itself

const HOUR = 60 * 60 * 1000
const record = async (launchDefault = false) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-starts-'))
  const path = join(dir, 'phone-starts.json')
  const clock = { at: Date.parse('2026-12-23T10:00:00'), now() { return this.at }, localDay: (ms: number) => new Date(ms).toISOString().slice(0, 10) }
  const good = { version: 1, revision: 3, mayStart: false, chosen: true, dailyStarts: 10, day: '2026-12-23', started: 2, keys: [] as unknown[] }
  return { dir, path, clock, good, open: (startedToday = 0, replace?: ConstructorParameters<typeof PhoneStarts>[4], flush?: ConstructorParameters<typeof PhoneStarts>[5]) => new PhoneStarts(path, clock, () => launchDefault, () => startedToday, replace, flush), done: () => rm(dir, { recursive: true, force: true }) }
}

test('a saved choice that is there and is neither yes nor no is a damaged record, not a missing choice', async () => {
  const r = await record(true)
  try {
    // The person had turned it off. Launched with the door on by default, a choice that cannot be read must not read as none.
    for (const chosen of ['true', null, 1, 'false']) {
      const damaged = JSON.stringify({ ...r.good, chosen })
      await writeFile(r.path, damaged)
      const starts = r.open()
      assert.equal(await starts.enabled(), false, JSON.stringify(chosen))
      assert.equal((await starts.claim('phone-1', key(1), FLOW)).state, 'refused', JSON.stringify(chosen))
      assert.equal(await readFile(r.path, 'utf8'), damaged)
    }
    // A file from before the choice was kept has no such field at all, and is read as it always was.
    const { chosen: _none, ...older } = r.good
    await writeFile(r.path, JSON.stringify({ ...older, mayStart: true }))
    assert.equal(await r.open().enabled(), true)
  } finally { await r.done() }
})

test('a repair that cannot be written leaves the damaged record where it was, and the door closed, until one can', async () => {
  const r = await record(true)
  try {
    const damaged = '{"version":1,"revision":3,"mayStart":tr'
    await writeFile(r.path, damaged)
    let fail = 2
    const starts = r.open(4, async (path, text) => { if (fail-- > 0) throw new Error('no space left on device'); await writeFile(path, text) })
    for (const attempt of [1, 2]) {
      await assert.rejects(starts.set(0, { mayStart: true }), /no space/, `attempt ${attempt}`)
      // The record is still the damaged one, in place: there is no moment with no file, and nothing reads it as new.
      assert.equal(await readFile(r.path, 'utf8'), damaged, `attempt ${attempt}`)
      assert.equal(await starts.enabled(), false, `attempt ${attempt}`)
      assert.equal(await r.open().enabled(), false, `attempt ${attempt}: a restart finds it damaged, not missing`)
      assert.equal((await starts.claim('phone-1', key(attempt), FLOW)).state, 'refused')
    }
    // The damaged bytes were kept aside once, however many times the repair was tried.
    const aside = (await readdir(r.dir)).filter(name => name.startsWith('phone-starts.json.damaged'))
    assert.equal(aside.length, 1)
    assert.equal(await readFile(join(r.dir, aside[0]!), 'utf8'), damaged)
    // The write goes through: the answer is the record as saved, with today's count from the Runs themselves.
    const saved = await starts.set(0, { mayStart: true })
    assert.deepEqual([saved.mayStart, saved.started, saved.remaining, saved.revision], [true, 4, 6, 1])
    assert.deepEqual(saved, await starts.view(), 'what the switch answered is what a read answers')
    assert.deepEqual(saved, await r.open().view(), 'and what a restart reads')
    // A save against an older revision is refused by a name a window can read, not by its sentence.
    await assert.rejects(starts.set(0, { mayStart: false }), (error: unknown) => wireCodeOf(error) === 'phoneStartsStale')
    assert.equal((await readdir(r.dir)).filter(name => name.startsWith('phone-starts.json.damaged')).length, 1)
  } finally { await r.done() }
})

test('a copy of the damaged record that was cut short is made whole before the record is replaced', async () => {
  const r = await record()
  try {
    const damaged = `{"version":1,"revision":3,"mayStart":tr${'x'.repeat(500)}`
    await writeFile(r.path, damaged)
    // An earlier repair wrote part of the copy and failed there: a file under the copy's own name, holding less than the record.
    const aside = `${r.path}.damaged-${createHash('sha256').update(damaged).digest('hex').slice(0, 16)}`
    await writeFile(aside, damaged.slice(0, 20))
    const starts = r.open()
    assert.equal((await starts.set(0, { mayStart: true })).mayStart, true)
    assert.equal(await readFile(aside, 'utf8'), damaged, 'the whole of the damaged record is kept')
    assert.equal(JSON.parse(await readFile(r.path, 'utf8')).mayStart, true)
    assert.deepEqual((await readdir(r.dir)).sort(), ['phone-starts.json', aside.split('/').at(-1)!].sort(), 'and nothing else is left behind')
    // A whole copy that is already there is left as it is.
    await writeFile(r.path, damaged)
    const before = (await stat(aside)).mtimeMs
    assert.equal((await r.open().set(0, { mayStart: true })).mayStart, true)
    assert.equal((await stat(aside)).mtimeMs, before)
  } finally { await r.done() }
})

test('the copy’s place in its folder is made lasting before the record is replaced, and a folder that cannot be flushed keeps the door closed', async () => {
  const r = await record(true)
  try {
    const damaged = '{"version":1,"revision":3,"mayStart":tr'
    await writeFile(r.path, damaged)
    const did: string[] = []
    let fail = 1
    const starts = r.open(0,
      async (path, text) => { did.push('replace'); await writeFile(path, text) },
      async folder => { did.push(`flush ${folder === r.dir ? 'the record’s folder' : folder}`); if (fail-- > 0) throw new Error('the folder could not be flushed') })
    await assert.rejects(starts.set(0, { mayStart: true }), /could not be flushed/)
    // The copy is whole, the record is still the damaged one, and nothing reads it as a new desk's.
    assert.deepEqual(did, ['flush the record’s folder'], 'the record was not replaced')
    assert.equal(await readFile(r.path, 'utf8'), damaged)
    assert.equal(await starts.enabled(), false)
    const [aside] = (await readdir(r.dir)).filter(name => name.startsWith('phone-starts.json.damaged'))
    assert.equal(await readFile(join(r.dir, aside!), 'utf8'), damaged)
    // The flush goes through: first the folder, then the record.
    assert.equal((await starts.set(0, { mayStart: true })).mayStart, true)
    assert.deepEqual(did, ['flush the record’s folder', 'flush the record’s folder', 'replace'])
  } finally { await r.done() }
})

test('a start that is settled after its key ran out writes nothing in the key’s place', async () => {
  const r = await record()
  try {
    const starts = r.open()
    await starts.set(0, { mayStart: true })
    const claim = await starts.claim('phone-1', key(1), FLOW)
    assert.equal(claim.state, 'claimed')
    // The desk sleeps for more than two days with the start still out, and it settles afterwards.
    r.clock.at += 49 * HOUR
    assert.equal(await starts.settle('phone-1', key(1), { id: 'goal-1', run: 'run-1' }), null)
    assert.equal(await starts.settle('phone-1', key(2), { problem: 'The agent could not be started.', code: 'failed' }, claim.state === 'claimed' ? claim.ticket : undefined), null, 'nor for a key that was never admitted')
    assert.equal(await starts.record('phone-1', key(1)), null)
    await starts.set((await starts.view()).revision, { dailyStarts: 9 })
    assert.deepEqual(JSON.parse(await readFile(r.path, 'utf8')).keys, [], 'no record with an empty Flow was written')
    // A restart reads the record as a good one: the door is still on, and the key is free.
    const again = r.open()
    assert.equal(await again.enabled(), true)
    assert.equal((await again.claim('phone-1', key(1), FLOW)).state, 'claimed')
  } finally { await r.done() }
})

test('why a browser’s start failed is written down without the account’s name, which may be gone when it is read', async () => {
  const r = await record()
  try {
    const starts = browserStarts(r.open(), () => true, text => text.replace('Private Client', 'Agent A 2'))
    assert.equal((await starts.claim('browser-1', key(1), FLOW)).state, 'claimed')
    await starts.settle('browser-1', key(1), { problem: 'Private Client has no models available.', code: 'failed' })
    const kept = await r.open().record('browser-1', key(1))
    assert.equal(kept?.kind === 'start' && kept.problem, 'Agent A 2 has no models available.')
  } finally { await r.done() }
})

test('a key past its two days is not found, whether or not anything was written since', async () => {
  const r = await record()
  try {
    const starts = r.open()
    await starts.set(0, { mayStart: true })
    assert.equal((await starts.claim('phone-1', key(1), FLOW)).state, 'claimed')
    await starts.settle('phone-1', key(1), { id: 'goal-1', run: 'run-1' })
    assert.deepEqual(await starts.claimStop('phone-1', key(2), 'goal-1', 'run-1'), { state: 'claimed' })
    await starts.stopped('phone-1', key(2), 'stopped')
    r.clock.at += 47 * HOUR
    assert.equal((await starts.record('phone-1', key(1)))?.kind, 'start')
    assert.equal((await starts.record('phone-1', key(2)))?.kind, 'stop')
    // Nothing is written between here and the reads below.
    r.clock.at += 2 * HOUR
    assert.equal(await starts.record('phone-1', key(1)), null)
    assert.equal(await starts.record('phone-1', key(2)), null)
    assert.equal(await r.open().record('phone-1', key(1)), null, 'nor by a desk that has just started')
    // Forgotten, each may be used again, for either purpose.
    assert.deepEqual(await starts.claimStop('phone-1', key(1), 'goal-1', 'run-2'), { state: 'claimed' })
    assert.equal((await starts.claim('phone-1', key(2), FLOW)).state, 'claimed')
  } finally { await r.done() }
})

test('a key inside its two days is never forgotten to make room: past what one phone may hold, a new start is refused', async () => {
  const r = await record()
  try {
    const starts = r.open()
    await starts.set(0, { mayStart: true })
    const name = (n: number): string => `start-key-${String(n).padStart(4, '0')}`
    // Starts that failed give their place in the day back, so the day's count never stops them. Their keys are kept.
    for (let n = 0; n < PHONE_STARTS_HELD; n++) {
      const claim = await starts.claim('phone-1', name(n), FLOW)
      assert.equal(claim.state, 'claimed', String(n))
      if (claim.state === 'claimed') await starts.settle('phone-1', name(n), { problem: 'The agent could not be started.', code: 'failed' }, claim.ticket)
    }
    const refused = await starts.claim('phone-1', name(PHONE_STARTS_HELD), FLOW)
    assert.equal(refused.state, 'refused')
    assert.match(refused.state === 'refused' ? refused.problem : '', /two days/)
    assert.equal(await starts.record('phone-1', name(PHONE_STARTS_HELD)), null, 'the refused key is still free')
    // The first failed key is still held, so it cannot be used to start again, and another phone is not held up.
    assert.equal((await starts.claim('phone-1', name(0), FLOW)).state, 'used')
    assert.equal((await starts.claim('phone-2', name(0), FLOW)).state, 'claimed')
    assert.equal((await starts.view()).started, 1)
  } finally { await r.done() }
})

test('a stop that ended the Run and failed at what it still owed is finished by sending it again, and is not answered as done before', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const phone = await d.pair()
    // The Run is stopped for good, and saving what the stop still owes fails. Twice.
    d.state.stopCleanupFails = 2
    for (const attempt of [1, 2]) {
      const failed = await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })
      assert.equal(failed.ok, false, `attempt ${attempt}: not answered as stopped`)
      assert.match(failed.error.message, /Retry stop/)
      assert.equal(d.state.stops.length, attempt, 'the stop was asked for again, not taken as done because the Run reads stopped')
    }
    assert.deepEqual((await phone.request('workspace/team/run/read', { id: TEAM })).result.state, 'stopped')
    // The third time the cleanup goes through, and only now is the key answered.
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stops.map(([run]) => run), ['run-1', 'run-1', 'run-1'])
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'stopped' })
    assert.equal(d.state.stops.length, 3, 'answered from the record from here on')
  } finally { await d.done() }
})

test('a Run that had stopped before a key was taken is not said to have been stopped by it, though the answer was lost', async () => {
  const d = await door()
  try {
    // The Team has gone on to a later Run, and run-1 was stopped before this phone asked.
    const next = teamRun()
    d.state.team = { ...next, facts: { ...next.facts, execution: { ...next.facts.execution, id: 'run-2' } } }
    d.state.runState['run-1'] = 'stopped'
    const phone = await d.pair()
    const { stopped } = PhoneStarts.prototype
    PhoneStarts.prototype.stopped = async () => { throw new Error('the disk is full') }
    try { assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' }) } finally { PhoneStarts.prototype.stopped = stopped }
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' }, 'the same answer')
    phone.close()
  } finally { await d.done() }
})

test('a Run somebody else stops while a stop’s key is being written gets one answer from that key', async () => {
  const d = await door()
  try {
    // Run 1 of the Team, which has gone on to a later one.
    const later = teamRun()
    d.state.team = { ...later, facts: { ...later.facts, execution: { ...later.facts.execution, id: 'run-2' } } }
    d.state.runState['run-1'] = 'running'
    const phone = await d.pair(), stop = () => phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })
    const { claimStop, stopped } = PhoneStarts.prototype
    PhoneStarts.prototype.claimStop = async function (...args) { const claim = await claimStop.apply(this, args); d.state.runState['run-1'] = 'stopped'; return claim }
    PhoneStarts.prototype.stopped = async () => { throw new Error('the disk is full') }
    // It was not this key's doing, and that cannot be written down: nothing is said that a later call would take back.
    try { assert.equal((await stop()).ok, false) } finally { Object.assign(PhoneStarts.prototype, { claimStop, stopped }) }
    const answer = (await stop()).result
    assert.deepEqual((await stop()).result, answer)
    // Where it can be, that is the key's answer from then on.
    d.state.runState['run-1'] = 'running'
    PhoneStarts.prototype.claimStop = async function (...args) { const claim = await claimStop.apply(this, args); d.state.runState['run-1'] = 'stopped'; return claim }
    const other = () => phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(2) })
    try { assert.deepEqual((await other()).result, { state: 'not-running' }) } finally { PhoneStarts.prototype.claimStop = claimStop }
    assert.deepEqual((await other()).result, { state: 'not-running' })
    phone.close()
  } finally { await d.done() }
})

test('with the record lost and set again, a stop reaches only the Run it names: two keys for one Run, and a later Run untouched', async () => {
  const first = await door()
  let phoneKey: PhoneSim['key'], deskPub: string
  try {
    await first.allowStarts()
    first.state.team = teamRun()
    const phone = await first.pair()
    phoneKey = phone.key; deskPub = phone.offer!.deskPub
    // Two stops for the same Run under two keys, sent together. Both answers are about that Run.
    const both = await Promise.all([1, 2].map(n => phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(n) })))
    assert.ok(both.every(answer => answer.ok && (answer.result.state === 'stopped' || answer.result.state === 'not-running')), JSON.stringify(both))
    assert.ok(both.some(answer => answer.result.state === 'stopped'))
    assert.ok(first.state.stops.length >= 1 && first.state.stops.every(([run]) => run === 'run-1'))
    phone.close()
  } finally { await first.close() }
  const file = join(first.dir, 'phone-starts.json')
  await writeFile(file, (await readFile(file, 'utf8')).slice(0, 40))

  const d = await door(first.dir)
  try {
    // The desk's record of both keys is gone. The Team has gone on in a later Run, and the person sets the switch again.
    d.state.runState['run-1'] = 'stopped'
    const next = teamRun()
    d.state.team = { ...next, facts: { ...next.facts, execution: { ...next.facts.execution, id: 'run-2' } } }
    await d.allowStarts()
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(d.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    // Neither answer had arrived, so both stops are sent again. Each names its Run, and that Run has ended.
    for (const n of [1, 2]) {
      assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(n) })).result, { state: 'not-running' }, `key ${n}`)
    }
    assert.ok(d.state.stops.every(([run]) => run === 'run-1'), 'only the Run they name is ever asked, and the later one is left alone')
    assert.deepEqual((await phone.request('workspace/team/run/read', { id: TEAM })).result.state, 'running')
    // The later Run is stopped by a stop that names it.
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-2', key: key(3) })).result, { state: 'stopped' })
    assert.equal(d.state.stops.at(-1)?.[0], 'run-2')
    assert.equal(d.state.stops.filter(([run]) => run === 'run-2').length, 1)
    phone.close()
  } finally { await d.done() }
})

test('a Run that ended by itself while its stop was being written down is answered as not running, and nothing is stopped', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const phone = await d.pair()
    // The door finds the Run running, writes the key down, and the Run settles in that moment.
    d.state.endsAfterLook['run-1'] = 1
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' })
    assert.equal(d.state.stops.length, 0, 'a Run that ended by itself is not told to stop, and is not said to have been stopped')
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' }, 'the answer stands')
    // And one that ends by itself between that look and the stop: the stop did nothing, and the answer says so.
    d.state.team = teamRun()
    d.state.endsAfterLook['run-1'] = 2
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(2) })).result, { state: 'not-running' })
  } finally { await d.done() }
})

test('a stop whose key the desk lost still closes what the first try left owing', async () => {
  const first = await door()
  let phoneKey: PhoneSim['key'], deskPub: string
  try {
    await first.allowStarts()
    first.state.team = teamRun()
    const phone = await first.pair()
    phoneKey = phone.key; deskPub = phone.offer!.deskPub
    // The stop ends the Run and fails at the person's card it still had to close.
    first.state.stopCleanupFails = 1
    assert.equal((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).ok, false)
    phone.close()
  } finally { await first.close() }
  const file = join(first.dir, 'phone-starts.json')
  await writeFile(file, (await readFile(file, 'utf8')).slice(0, 40))

  const d = await door(first.dir)
  try {
    d.state.runState['run-1'] = 'stopped'
    await d.allowStarts()
    const phone = await PhoneSim.create(phoneKey!)
    await phone.open(d.running.service.port, deskPub!)
    await phone.auth()
    await phone.next(m => m.t === 'auth.ok')
    // The desk no longer has the key. The Run it names reads stopped, and is asked to stop again all the same.
    assert.deepEqual((await phone.request('workspace/team/stop', { id: TEAM, run: 'run-1', key: key(1) })).result, { state: 'not-running' })
    assert.deepEqual(d.state.stops.map(([run]) => run), ['run-1'], 'the cleanup the first try owed was asked for')
    phone.close()
  } finally { await d.done() }
})

test('the list’s row follows what an open page reads, when nothing told the phone the Run had changed', async () => {
  const d = await door()
  try {
    d.state.team = teamRun()
    const phone = await d.pair()
    const rowOf = (snapshot: { items: PhoneWorkItem[] }) => snapshot.items.find(one => one.id === TEAM)!.team!.run!
    const events = (): any[] => phone.inbox.filter(m => m.t === 'evt' && m.topic === 'workspace')
    const quiet = () => new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(rowOf((await phone.request('workspace/read', {})).result).state, 'running')
    // The page says what the list says: nothing is sent for it beyond the list's first copy.
    assert.equal((await phone.request('workspace/team/run/read', { id: TEAM })).result.state, 'running')
    await quiet()
    for (const sent of events()) assert.equal(rowOf(sent.data).state, 'running')
    phone.inbox.length = 0
    // Somebody commits by hand in the writer's lane: the Run reads differently now, and the desk recorded nothing
    // that would tell a phone so. The list is not sent again by itself.
    const moved = teamRun([], COMMIT)
    d.state.team = { ...moved, facts: { ...moved.facts, execution: { ...moved.facts.execution, state: 'stopped', reason: 'Stopped.' } } }
    await quiet()
    assert.deepEqual(events(), [])
    // The open page asks again, and reads the Run as it is. The list's row is sent again, and says the same.
    const page = (await phone.request('workspace/team/run/read', { id: TEAM })).result
    assert.notEqual(page.state, 'running')
    const sent = await phone.next(m => m.t === 'evt' && m.topic === 'workspace')
    assert.deepEqual(rowOf(sent.data), { id: page.run, state: page.state, needs: page.needs.length, path: page.path, fromPhone: true })
    // And only once: the same page read again finds the list agreeing, and sends nothing.
    await quiet()
    phone.inbox.length = 0
    assert.equal((await phone.request('workspace/team/run/read', { id: TEAM })).result.state, page.state)
    await quiet()
    assert.deepEqual(events(), [])
    phone.close()
  } finally { await d.done() }
})

