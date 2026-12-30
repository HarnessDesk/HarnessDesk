import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { runtimeId, sessionId, type BackgroundTask, type FindingView, type FlowExecution, type PhoneTier, type WireNotification } from '@harnessdesk/protocol'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { KEY_USED_ELSEWHERE, NOT_SETTLED, PhoneActs, PhoneActUnsettled, steerRejection } from '../src/phone-acts.js'
import { phoneLinkOff, PHONE_POLICY, phoneResult, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'
import { scrub, scrubText } from '../src/phone-redact.js'
import { phoneFindingId, phoneFindings, phoneInbox, phoneTasks, phoneTaskToken, PhoneWork, phoneWorkBoard, type PhoneTeamRunSource } from '../src/phone-work.js'

/*
 * Six more things a paired phone may do with what it is already shown (docs/phone-actions.md), asked the way a phone
 * asks: the real link (tiers, the caller it proved), the real wire methods and validators, the real phone view and its
 * remembered keys. What the desk's own calls would do is scripted, so every action here is one the test can count.
 */

const RT = runtimeId('agent-a')
const S1 = sessionId('s1'), OTHER = sessionId('s2')
const SESSION = `${RT}:${S1}`
const TEAM = 'goal-1'
const RUN = 'flow-run-1'
const A = 'a'.repeat(40)
const DECISION_STAMP = 'b'.repeat(64)

const SOURCE = [
  'version: 2', 'name: Write and check', 'inputs:', '  work: { label: Task }', 'roles:',
  '  writer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  'seed: { role: writer, title: "{{work}}" }', 'rules:',
  '  - { id: to-verify, on: writer, when: { every: [committed] }, then: { role: verify, title: Check the change } }',
  'messaging: board-only', 'wait: 240', '',
].join('\n')

const teamSource = (): PhoneTeamRunSource => {
  const parsed = parseFlowPolicy(SOURCE)
  assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
  const execution = {
    version: 2, id: RUN, goal: TEAM, document: { format: 'agents', flow: parsed.document!.flow }, state: 'stalled',
    rounds: [{ n: 1, role: 'writer', cards: [1], seats: ['seat-writer'], evidence: [], state: 'closed', cause: 'seed' }, { n: 2, role: 'verify', cards: [2], seats: [], evidence: [], state: 'closed', cause: 'after:1:to-verify' }],
    operations: [], legacyRun: null, reason: 'The check failed.', startedAt: 1000,
  } as unknown as FlowExecution
  return {
    facts: { execution, cards: [{ id: 1, title: 'writer card', state: 'done', role: 'writer', outcome: 'committed' }, { id: 2, title: 'verify card', state: 'done', role: 'verify', outcome: 'fail' }] as never,
      records: [], subject: { commit: A, branch: 'hd/goal-1', candidates: 1 }, seat: () => null },
    seats: [], writer: null,
  }
}

const task = (over: Partial<BackgroundTask> = {}): BackgroundTask => ({ id: 'bash_3', label: 'Dev server', kind: 'command', state: 'running', command: 'pnpm dev', startedAt: 5000, stoppable: true, ...over })
const finding = (id: string, over: Partial<FindingView> = {}): FindingView => ({
  id, origin: { goal: TEAM, run: RUN, round: 3, card: 3 }, ownerGoal: TEAM, title: `Finding ${id}`, body: 'The retry never backs off.', category: 'ordinary', blocking: false, related: null,
  anchor: { path: 'src/Reconnect.tsx', line: 41, side: 'RIGHT' }, lifecycle: { state: 'open', confirmed: false, repairs: [] }, sequence: 1, evidence: [], posted: [], restored: false, problem: null, ...over,
} as unknown as FindingView)

const desk = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-actions-'))
  const state = {
    now: 1_798_000_000_000,
    running: true, steers: true, leadHolds: false,
    /** What the desk's steer answers next: the turn was over, the words were refused, or (an error) nobody can say whether they went. */
    steered: [] as string[], steerAnswers: null as 'ended' | { refused: string } | Error | null, steerCalls: 0,
    sends: [] as string[], sendFails: null as 'before' | 'after' | null, created: 0,
    queued: [] as unknown[], nowRefused: null as 'cannotSteer' | 'leadHolds' | null,
    unread: [] as string[],
    tasks: [task()] as BackgroundTask[], stopped: [] as string[], canStop: true,
    team: teamSource() as PhoneTeamRunSource | null,
    findings: [finding('f-1')] as FindingView[], sealed: false, sealFails: false, ledgerProblem: null as string | null, listed: [] as string[],
    pending: [] as FindingView[], decisions: [] as unknown[],
    command: 'pnpm test', looks: [] as [string, number][], lookFails: null as Error | null, retries: [] as [string, number, string][], retryFails: null as Error | null,
    worker: true, leadSteers: [] as string[],
    /** The worker took the words and the Lead could not say so: what its steer throws after they went. */
    leadUnsure: null as Error | null,
    /** For a browser: whether it may still start work, asked right before an effect. */
    held: undefined as (() => void) | undefined,
  }
  let attached: PhoneLinkControl | null = null
  const acts = new PhoneActs(join(dir, 'phone-acts.json'), () => state.now)
  const unused = async (): Promise<never> => { throw new Error('not part of this test') }
  const work = new PhoneWork({
    workspace: { workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    teamRun: async team => team === TEAM ? state.team : null,
    acts, heldDevice: () => state.held, steers: () => state.steers, leadHolds: () => state.leadHolds,
    steerTurn: async ({ text }) => {
      state.steerCalls++
      const answers = state.steerAnswers
      if (answers instanceof Error) throw answers
      if (answers) return answers
      state.steered.push(text)
      return 'added'
    },
    queueControl: async params => {
      if (state.nowRefused) throw Object.assign(new Error('refused at the desk'), { wireCode: state.nowRefused })
      state.queued.push(params)
    },
    deskName: () => 'Studio', home: '/home/dev',
    seatName: runtime => runtime === RT ? 'Agent A' : null,
    isOwn: (runtime, id) => runtime === RT && id === S1, isSeat: () => false, summary: () => null, read: unused,
    live: () => ({ running: state.running, pending: [], cwd: '/home/dev/acme-app' }),
    respond: unused, defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => ['/home/dev/acme-app'], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}),
    create: async () => { state.created++; return { id: OTHER } as never }, send: async ({ input }, _admit, began) => { began?.(); state.sends.push((input[0] as { text: string }).text) }, interrupt: unused,
    queue: async ({ input }, _admit, began) => {
      if (state.sendFails === 'before') throw new Error('the agent is not signed in')
      began?.()
      if (state.sendFails === 'after') throw new Error('the link to the agent dropped')
      state.sends.push((input[0] as { text: string }).text)
      return { sent: true } as never
    },
    hasSecret: text => text.includes('hunter2'), now: () => state.now,
  })
  const tokens = new Map<string, { run: string; card: number }>()
  const ctx = {
    phone: { state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a), deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d) },
    phoneWork: work,
    // The desk's own calls behind the phone's, scripted: what each was asked, and what it would answer.
    sessionIndex: { markUnread: (runtime: string, id: string) => { state.unread.push(`${runtime}:${id}`) } },
    runtimes: { resolve: () => ({ tasks: { list: async () => state.tasks, stop: async (_session: string, id: string) => {
      if (!state.canStop) return false
      state.stopped.push(id)
      state.tasks = state.tasks.map(one => one.id === id ? { ...one, state: 'stopped' as const } : one)
      return true
    } } }) },
    jobs: { readTails: async () => {}, merge: (_address: unknown, tasks: BackgroundTask[]) => tasks, hasTask: () => false },
    servers: { merge: (_address: unknown, tasks: BackgroundTask[]) => tasks, hasTask: () => false },
    registry: { get: () => undefined },
    logger: { info: () => {} },
    // The ledger as the desk answers it: oldest first, a hundred rows a page, by its own filters.
    findings: {
      run: async () => ({ run: RUN, goal: TEAM, round: 3, stamp: DECISION_STAMP, pendingExceptions: state.pending.map(one => one.id), waitingFindings: state.pending }),
      decide: async (choice: unknown, options?: { beforeWrite?: () => void }) => {
        options?.beforeWrite?.()
        state.decisions.push(choice)
        state.pending = []
      },
      list: async ({ filter = 'all', cursor }: { filter?: 'all' | 'open' | 'blocking'; cursor?: string }) => {
        state.listed.push(`${filter}:${cursor ?? ''}`)
        const of = state.findings.filter(one => filter === 'all' || (filter === 'open' ? one.lifecycle.state === 'open' : one.blocking && one.lifecycle.state === 'open'))
        const from = Number(cursor ?? 0)
        return { goal: TEAM, stamp: 's', rows: of.slice(from, from + 100), next: from + 100 < of.length ? String(from + 100) : null, problem: state.ledgerProblem,
          totals: state.ledgerProblem ? null : { all: state.findings.length, open: state.findings.filter(one => one.lifecycle.state === 'open').length, blocking: state.findings.filter(one => one.blocking).length } }
      },
    },
    flows: {
      // The rounds of the Goal that are still out, whichever of its runs opened them.
      embargoedRounds: () => { if (state.sealFails) throw new Error('the run store could not be read'); return state.sealed ? [{ run: 'an-earlier-run', round: 3 }] : [] },
      storedRun: (run: string) => run === RUN ? { source: SOURCE, vars: { work: 'Fix it' } } : null,
      executionsFor: () => state.team ? [state.team.facts.execution] : [],
      executionOf: (run: string) => run === RUN ? state.team?.facts.execution ?? null : null,
      retryCheck: async (run: string, card: number, _approved?: unknown, stillAllowed?: () => void) => { stillAllowed?.(); if (state.retryFails) throw state.retryFails; state.retries.push([run, card, 'ran']); return state.team!.facts.execution },
    },
    goals: { view: async () => ({ goal: { root: '/home/dev/acme-app' } }) },
    flowPreviews: {
      preview: async (_root: string, _source: string, _vars: unknown, retry: { run: string; card: number }) => {
        if (state.lookFails) throw state.lookFails
        state.looks.push([retry.run, retry.card])
        const token = `token-${state.looks.length}`
        tokens.set(token, retry)
        return { token, commands: [{ role: 'verify', run: state.command, cwd: '/home/dev/acme-app', timeout: 900 }], problems: [] }
      },
      retryCheck: (token: string) => tokens.has(token) ? { command: { role: 'verify', run: state.command, cwd: '/home/dev/acme-app', timeout: 900 }, at: A, stamp: 'x' } : undefined,
      retryTarget: (token: string) => tokens.get(token) ?? null,
      redeem: async (token: string) => tokens.delete(token),
    },
    leadSteer: async ({ text }: { text: string }) => {
      if (!state.worker) throw Object.assign(new Error('No worker is running on a goal.'), { wireCode: 'lead-steer-unavailable' })
      state.leadSteers.push(text)
      if (state.leadUnsure) throw state.leadUnsure
      return { phase: 'running', steers: state.leadSteers.map(one => ({ text: one })) }
    },
    leadThreadRead: async () => ({ phase: 'running', steers: state.leadSteers.map(one => ({ text: one })), readAgain: true }),
  } as unknown as HostContext
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (_listener: (notification: WireNotification) => void) => () => {},
    attachPhoneLink: (control: PhoneLinkControl) => { attached = control },
    earlierAnswer: (...asked: Parameters<PhoneWork['earlier']>) => work.earlier(...asked),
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
  return { dir, state, pair, host, acts, control: running.control, done: async () => { await running.close(); await rm(dir, { recursive: true, force: true }) } }
}

const key = (n: number): string => `6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a${String(n).padStart(2, '0')}`
const READ: readonly PhoneTier[] = ['read']

test('each of the six is on the phone’s table at its tier: reads are Read, and what makes an agent or a process act is Run', () => {
  const tiers = Object.fromEntries(['workspace/session/steer', 'workspace/session/queue', 'workspace/session/tasks', 'workspace/session/task/stop', 'workspace/session/unread',
    'workspace/team/findings', 'workspace/team/check/preview', 'workspace/team/check/retry', 'lead/steer'].map(method => [method, PHONE_POLICY.methods[method]]))
  assert.deepEqual(tiers, {
    'workspace/session/steer': 'run', 'workspace/session/queue': 'run', 'workspace/session/tasks': 'read', 'workspace/session/task/stop': 'run', 'workspace/session/unread': 'read',
    'workspace/team/findings': 'read', 'workspace/team/check/preview': 'run', 'workspace/team/check/retry': 'run', 'lead/steer': 'run',
  })
  // Unread follows opened.
  assert.equal(PHONE_POLICY.methods['workspace/session/unread'], PHONE_POLICY.methods['workspace/session/opened'])
})

test('a phone that may only read is refused every action at the desk, and reads the lists', async () => {
  const d = await desk()
  try {
    const phone = await d.pair(READ)
    for (const [method, params] of [
      ['workspace/session/steer', { id: SESSION, text: 'Not that file', key: key(1) }], ['workspace/session/queue', { id: SESSION, action: 'now', reply: 'q-1' }],
      ['workspace/session/task/stop', { id: SESSION, task: 'bash_3', token: 't-x' }], ['workspace/team/check/preview', { id: TEAM, check: 'verify', key: key(2) }],
      ['workspace/team/check/retry', { id: TEAM, check: 'verify', key: key(2) }], ['lead/steer', { text: 'Tests first', key: key(3) }],
    ] as const) assert.equal((await phone.request(method, params)).error.code, 'tierNotGranted', method)
    assert.deepEqual([d.state.steered, d.state.queued, d.state.stopped, d.state.looks, d.state.retries, d.state.leadSteers], [[], [], [], [], [], []], 'nothing reached the desk')
    assert.equal((await phone.request('workspace/session/tasks', { id: SESSION })).result.tasks.length, 1)
    assert.equal((await phone.request('workspace/team/findings', { id: TEAM })).result.findings.length, 1)
    assert.equal((await phone.request('workspace/session/unread', { id: SESSION })).ok, true)
  } finally { await d.done() }
})

test('words are added to the running turn once per key, and a refusal sends nothing and leaves the phone its words', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    const steer = (n: number, over: Record<string, unknown> = {}) => phone.request('workspace/session/steer', { id: SESSION, text: 'Not that file: the banner is in Reconnect.tsx', key: key(n), ...over })
    assert.deepEqual((await steer(1)).result, { state: 'added' })
    assert.deepEqual(d.state.steered, ['Not that file: the banner is in Reconnect.tsx'], 'the person’s words, as they were')
    // The answer was lost and the phone asks again with the same key: the same answer, and the words are not added twice.
    assert.deepEqual((await steer(1)).result, { state: 'added' })
    assert.deepEqual((await Promise.all([steer(2), steer(2), steer(2)])).map(one => one.result.state), ['added', 'added', 'added'])
    assert.equal(d.state.steered.length, 2, 'one for each key, however often it was asked')
    // The same key for another conversation is not that request.
    assert.deepEqual((await phone.request('workspace/session/steer', { id: SESSION, text: 'x', key: key(1) })).result, { state: 'added' }, 'same key, same session: the first answer')
    // An agent that cannot take words while it works: nothing is sent, the turn is not stopped, and the key is free.
    d.state.steers = false
    const cannot = (await steer(3)).result
    assert.equal(cannot.code, 'cannotSteer')
    assert.match(cannot.problem, /Send them as a reply/)
    d.state.steers = true
    assert.deepEqual((await steer(3)).result, { state: 'added' }, 'a refusal did nothing, so the same key may be sent again')
    // No turn running: nothing is sent and nothing is started.
    d.state.running = false
    assert.equal((await steer(4)).result.code, 'notRunning')
    // The turn ended between the look and the words: the agent says it was over before it could take them. Known, so the key is free.
    d.state.running = true
    d.state.steerAnswers = 'ended'
    assert.equal((await steer(5)).result.code, 'notRunning')
    d.state.steerAnswers = null
    assert.deepEqual((await steer(5)).result, { state: 'added' }, 'known not to have gone: the same key may carry them')
    // A conversation the Lead is managing is not added to from a phone.
    d.state.leadHolds = true
    assert.equal((await steer(6)).result.code, 'leadHolds')
    d.state.leadHolds = false
    // The words were refused, by the desk before it sent them or by the agent: said in a sentence with no path in it.
    d.state.steerAnswers = { refused: 'ENOENT: /home/dev/acme-app/.agent/socket' }
    const failed = (await steer(7)).result
    assert.equal(failed.code, 'failed')
    assert.ok(!failed.problem.includes('/home/dev'), failed.problem)
    d.state.steerAnswers = null
    assert.deepEqual((await steer(7)).result, { state: 'added' }, 'a refusal is known, and frees its key too')
    assert.equal(d.state.steered.length, 5, 'five keys added words; every refusal added none')
    // A session this phone is not shown, and params that are not the call's, never reach the desk.
    assert.equal((await phone.request('workspace/session/steer', { id: `${RT}:${OTHER}`, text: 'x', key: key(8) })).error.code, 'methodFailed')
    assert.equal((await phone.request('workspace/session/steer', { id: SESSION, text: 'x', key: 'short' })).error.code, 'badRequest')
    assert.equal((await phone.request('workspace/session/steer', { id: SESSION, text: 'x', key: key(9), images: ['a'] })).error.code, 'badRequest')
    assert.equal((await phone.request('workspace/session/steer', { id: SESSION, text: 'x', key: key(9), relayed: true })).error.code, 'badRequest')
    assert.equal((await phone.request('workspace/session/steer', { id: SESSION, text: 'x', key: key(9), phone: 'someone-else' })).result.state, 'added', 'the caller is the phone the link proved, whatever the request says')

    // Nobody can say whether the words went: the agent did not confirm, or it went away after taking them. That is
    // not "not sent". The key stays taken, the phone is told to look first, and the same key never sends them again.
    for (const [n, unclear] of [[20, new Error('The agent did not confirm steering the running turn.')], [21, Object.assign(new Error('The agent exited.'), { code: -32000, exitCode: 1 })]] as const) {
      d.state.steerAnswers = unclear
      const calls = d.state.steerCalls
      assert.deepEqual((await steer(n)).result, { problem: NOT_SETTLED, code: 'keyUsed' })
      d.state.steerAnswers = null
      assert.deepEqual((await steer(n)).result, { problem: NOT_SETTLED, code: 'keyUsed' }, 'still not settled, with the agent well again')
      assert.equal(d.state.steerCalls, calls + 1, 'asked of the agent once, and never again under that key')
    }
    // The person looked, and sends them as a new request: a new key.
    assert.deepEqual((await steer(22)).result, { state: 'added' })
    // The file keeps keys and answers, and never the words.
    const kept = await readFile(join(d.dir, 'phone-acts.json'), 'utf8')
    assert.ok(kept.includes(key(1)) && !kept.includes('Reconnect.tsx') && !kept.includes('someone-else'), kept)
  } finally { await d.done() }
})

test('a start and a message sent with a key happen once, and one that may have gone is looked for, not sent again', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    const send = (n: number, over: Record<string, unknown> = {}) => phone.request('workspace/session/send', { id: SESSION, text: 'Tests first', key: key(n), ...over })
    assert.deepEqual((await Promise.all([send(1), send(1)])).map(one => one.result), [{}, {}])
    assert.deepEqual((await send(1)).result, {})
    assert.deepEqual(d.state.sends, ['Tests first'])
    // The key is for that conversation's message and nothing else.
    assert.equal((await phone.request('workspace/session/start', { text: 'Tests first', key: key(1) })).result.code, 'keyUsed')
    // Refused before it left: said as before, and the key is free.
    d.state.sendFails = 'before'
    assert.ok((await send(2)).error)
    d.state.sendFails = null
    assert.deepEqual((await send(2)).result, {})
    // It began and nobody can say it stayed here: the key is taken, now and after the link comes back.
    d.state.sendFails = 'after'
    assert.deepEqual((await send(3)).result, { problem: NOT_SETTLED, code: 'keyUsed' })
    d.state.sendFails = null
    assert.deepEqual((await send(3)).result, { problem: NOT_SETTLED, code: 'keyUsed' })
    assert.equal(d.state.sends.length, 2)
    // A start: one session, however often it is asked for.
    const start = (n: number) => phone.request('workspace/session/start', { text: 'Fix the importer', key: key(n) })
    const [one, two] = await Promise.all([start(5), start(5)])
    assert.deepEqual([one.result, two.result, (await start(5)).result], Array(3).fill({ id: `${RT}:${OTHER}` }))
    assert.equal(d.state.created, 1)
    // A phone from before sends no key, and every request of its is its own.
    await phone.request('workspace/session/start', { text: 'Fix the importer' })
    await phone.request('workspace/session/start', { text: 'Fix the importer' })
    assert.equal(d.state.created, 3)
  } finally { await d.done() }
})

test('a key is remembered across a restart, a key whose action never recorded an answer is not settled, and a key is for one thing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-acts-'))
  try {
    const path = join(dir, 'phone-acts.json')
    let now = 1_798_000_000_000, done = 0
    const first = new PhoneActs(path, () => now)
    assert.deepEqual(await first.once('phone-1', key(1), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { state: 'added' })
    // The desk restarts. The phone, which heard no answer, asks again: answered from the record, and nothing is done.
    const second = new PhoneActs(path, () => now)
    assert.deepEqual(await second.once('phone-1', key(1), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { state: 'added' })
    assert.equal(done, 1)
    // The same key for another thing, or from another phone's point of view, is not that request.
    assert.deepEqual(await second.once('phone-1', key(1), 'steer', 'agent-a:s2', async () => { done++; return { state: 'added' } }), { problem: KEY_USED_ELSEWHERE, code: 'keyUsed' })
    assert.deepEqual(await second.once('phone-1', key(1), 'check-retry', 'agent-a:s1', async () => { done++; return { state: 'started' } }), { problem: KEY_USED_ELSEWHERE, code: 'keyUsed' })
    assert.deepEqual(await second.once('phone-2', key(1), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { state: 'added' }, 'another phone’s key is its own')
    assert.equal(done, 2)
    // The desk stopped after the action began and before its answer was written.
    const stored = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...stored, acts: [...stored.acts, { device: 'phone-1', key: key(2), kind: 'steer', target: 'agent-a:s1', at: now, state: 'pending' }] }))
    const third = new PhoneActs(path, () => now)
    assert.deepEqual(await third.once('phone-1', key(2), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { problem: NOT_SETTLED, code: 'keyUsed' })
    assert.equal(done, 2, 'not done again, and never called failed')
    // A refusal did nothing and frees its key; so does a desk that could not begin.
    assert.deepEqual(await third.once('phone-1', key(3), 'steer', 'agent-a:s1', async () => ({ problem: 'No.', code: 'notRunning' as const })), { problem: 'No.', code: 'notRunning' })
    await assert.rejects(third.once('phone-1', key(3), 'steer', 'agent-a:s1', async () => { throw new Error('could not begin') }), /could not begin/)
    assert.deepEqual(await third.once('phone-1', key(3), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { state: 'added' })
    // An action that cannot say whether it happened keeps its key: not settled, now and after a restart, and never run again.
    assert.deepEqual(await third.once('phone-1', key(4), 'steer', 'agent-a:s1', async () => { done++; throw new PhoneActUnsettled() }), { problem: NOT_SETTLED, code: 'keyUsed' })
    const after = done
    assert.deepEqual(await new PhoneActs(path, () => now).once('phone-1', key(4), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added' } }), { problem: NOT_SETTLED, code: 'keyUsed' })
    assert.equal(done, after)
    // However many keys come after it inside the two days, a key that is not settled is not the one forgotten.
    for (let n = 30; n < 80; n++) await third.once('phone-1', key(n), 'steer', 'agent-a:s1', async () => ({ state: 'added' }))
    now += 2 * 60 * 60 * 1000
    await third.once('phone-1', key(80), 'steer', 'agent-a:s1', async () => ({ state: 'added' }))
    const kept = JSON.parse(await readFile(path, 'utf8')).acts.filter((act: { device: string }) => act.device === 'phone-1')
    assert.deepEqual([kept.filter((act: { state: string }) => act.state === 'pending').map((act: { key: string }) => act.key).sort(), kept.filter((act: { state: string }) => act.state === 'done').length], [[key(2), key(4)], 40])
    assert.deepEqual(await third.once('phone-1', key(4), 'steer', 'agent-a:s1', async () => ({ state: 'added' })), { problem: NOT_SETTLED, code: 'keyUsed' })
    // Two days on, the key is forgotten.
    now += 49 * 60 * 60 * 1000
    assert.deepEqual(await third.once('phone-1', key(1), 'steer', 'agent-a:s2', async () => ({ state: 'added' })), { state: 'added' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a key younger than two hours is remembered, however many came after it, and a phone that never stops is refused, not forgotten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-acts-many-'))
  try {
    const path = join(dir, 'phone-acts.json'), started = 1_798_000_000_000
    let now = started, done = 0
    let acts = new PhoneActs(path, () => now)
    const long = (n: number): string => `6f1c2f0e-8d0a-4c57-9a43-${String(n).padStart(12, '0')}`
    const act = async () => ({ state: 'added', n: ++done })
    const once = (n: number, device = 'phone-1') => acts.once<{ state: string; n: number }>(device, long(n), 'steer', 'agent-a:s1', act)
    // A busy hour. The answer to the first was lost, and the phone asks for it again.
    for (let n = 1; n <= 60; n++) { now += 60_000; await once(n) }
    assert.deepEqual(await once(1), { state: 'added', n: 1 })
    assert.equal(done, 60, 'not done a second time')
    // Past two hours only the newest 40 of the answered ones are kept, as before.
    now = started + 61 * 60_000 + 2 * 60 * 60_000
    await once(61)
    const kept = () => readFile(path, 'utf8').then(text => (JSON.parse(text).acts as { device: string; key: string }[]).filter(one => one.device === 'phone-1').map(one => one.key))
    assert.deepEqual(await kept(), Array.from({ length: 40 }, (_, n) => long(n + 22)))
    // A phone that never stops asking. What it already did is still answered for; a new request is refused and not done.
    const row = (n: number) => ({ device: 'phone-1', key: long(n), kind: 'steer', target: 'agent-a:s1', at: now, state: 'done', answer: { state: 'added', n } })
    await writeFile(path, JSON.stringify({ version: 1, acts: Array.from({ length: 499 }, (_, n) => row(n + 1001)) }))
    acts = new PhoneActs(path, () => now)
    await once(1500)
    assert.equal((await kept()).length, 500)
    const before = done, refused = await once(9_000)
    assert.deepEqual([(refused as { code?: string }).code, done], ['failed', before])
    assert.match((refused as { problem: string }).problem, /Nothing was done/)
    assert.deepEqual((await Promise.all([9_001, 9_002].map(n => once(n)))).map(one => (one as { code?: string }).code), ['failed', 'failed'])
    assert.deepEqual([await once(1001), done], [{ state: 'added', n: 1001 }, before], 'the oldest of them still has its answer')
    assert.equal(((await once(1, 'phone-2')) as { state: string }).state, 'added', 'another phone is not held up')
    // Two hours on there is room again, and the refused key was never taken.
    now += 2 * 60 * 60_000 + 1
    assert.equal(((await once(9_000)) as { state: string }).state, 'added')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('two keys that arrive together are both remembered, whichever is written last', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-phone-acts-together-'))
  try {
    const path = join(dir, 'phone-acts.json')
    const acts = new PhoneActs(path)
    let done = 0
    const send = (over: PhoneActs, n: number) => over.once('phone-1', key(n), 'steer', 'agent-a:s1', async () => { done++; return { state: 'added', n } })
    // The record is already in hand, so both keys look at it before either has written its own.
    await send(acts, 1)
    assert.deepEqual(await Promise.all([send(acts, 2), send(acts, 3), send(acts, 4)]), [2, 3, 4].map(n => ({ state: 'added', n })))
    assert.equal(done, 4)
    // The phone heard no answer and asks again, now and after a restart: nothing is done twice.
    for (const over of [acts, new PhoneActs(path)]) {
      for (const n of [1, 2, 3, 4]) assert.deepEqual(await send(over, n), { state: 'added', n })
    }
    assert.equal(done, 4)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a waiting reply is sent now without ever stopping a turn to make room', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    const now = () => phone.request('workspace/session/queue', { id: SESSION, action: 'now', reply: 'q-7' })
    assert.deepEqual((await now()).result, {})
    assert.deepEqual(d.state.queued, [{ runtime: RT, sessionId: S1, action: 'now', reply: 'q-7' }])
    // A turn is running and this agent cannot take words: the desk's own "send now" would stop the turn. A phone's does not.
    d.state.steers = false
    const waits = (await now()).result
    assert.equal(waits.code, 'cannotSteer')
    assert.equal(d.state.queued.length, 1, 'the desk was not asked')
    // With no turn running it goes first, whatever the agent can take.
    d.state.running = false
    assert.deepEqual((await now()).result, {})
    // A turn that began between the look and the send is not stopped either: the desk refuses, and the phone is told.
    d.state.nowRefused = 'cannotSteer'
    assert.equal((await now()).result.code, 'cannotSteer')
    d.state.nowRefused = null
    // A conversation the Lead is managing: its replies wait for their turn, whatever the agent can take. Said as it is for added words.
    d.state.running = true
    d.state.steers = true
    d.state.leadHolds = true
    const before = d.state.queued.length
    const held = (await now()).result
    assert.equal(held.code, 'leadHolds')
    assert.match(held.problem, /Lead is managing/)
    assert.equal(d.state.queued.length, before, 'the desk was not asked')
    d.state.leadHolds = false
    // The desk finds the same with the queue in hand, before it touches it.
    d.state.nowRefused = 'leadHolds'
    assert.equal((await now()).result.code, 'leadHolds')
    d.state.running = false
    // Now names one reply; continue and discard are as they were.
    assert.equal((await phone.request('workspace/session/queue', { id: SESSION, action: 'now' })).error.code, 'badRequest')
    d.state.nowRefused = null
    assert.deepEqual((await phone.request('workspace/session/queue', { id: SESSION, action: 'continue' })).result, {})
  } finally { await d.done() }
})

test('a session’s background tasks are listed by name with no output, and a stop reaches only the task that was listed', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    d.state.tasks = [
      task({ id: 'done_1', label: 'Unit tests', state: 'completed', command: 'pnpm test', startedAt: 1000, endedAt: 2000, summary: 'ok 12 tests', output: 'SECRET OUTPUT hunter2' }),
      task({ output: 'listening on 5173', cwd: '/home/dev/acme-app', command: 'cd /home/dev/acme-app && TOKEN=hunter2 pnpm dev', server: { name: 'web', url: 'http://localhost:5173' } }),
    ]
    const listed = (await phone.request('workspace/session/tasks', { id: SESSION })).result
    assert.equal(listed.more, 0)
    assert.deepEqual(listed.tasks.map((one: { id: string; state: string; kind: string; canStop: boolean }) => [one.id, one.state, one.kind, one.canStop]), [['bash_3', 'running', 'server', true], ['done_1', 'completed', 'command', false]], 'running first')
    assert.deepEqual(Object.keys(listed.tasks[1]).sort(), ['canStop', 'command', 'endedAt', 'id', 'kind', 'label', 'startedAt', 'state', 'summary', 'token'])
    const said = JSON.stringify(listed)
    for (const leak of ['SECRET OUTPUT', 'hunter2', '/home/dev', 'listening on', 'localhost']) assert.ok(!said.includes(leak), leak)
    const running = listed.tasks[0]
    // The id now names another task (an agent can use an id again): nothing is stopped.
    d.state.tasks = [task({ startedAt: 9999, command: 'rm -rf build' })]
    const changed = (await phone.request('workspace/session/task/stop', { id: SESSION, task: running.id, token: running.token })).result
    assert.equal(changed.code, 'taskChanged')
    assert.deepEqual(d.state.stopped, [])
    // The task that was listed, by its own token.
    const fresh = (await phone.request('workspace/session/tasks', { id: SESSION })).result.tasks[0]
    assert.deepEqual((await phone.request('workspace/session/task/stop', { id: SESSION, task: fresh.id, token: fresh.token })).result, { state: 'stopped' })
    assert.deepEqual(d.state.stopped, ['bash_3'])
    // Again: it has ended, and nothing changes. A task no longer listed reads the same.
    assert.deepEqual((await phone.request('workspace/session/task/stop', { id: SESSION, task: fresh.id, token: fresh.token })).result, { state: 'gone' })
    assert.deepEqual((await phone.request('workspace/session/task/stop', { id: SESSION, task: 'never', token: 't-x' })).result, { state: 'gone' })
    assert.equal(d.state.stopped.length, 1)
    // An agent that cannot stop one says so.
    d.state.tasks = [task()]
    d.state.canStop = false
    const stuck = (await phone.request('workspace/session/tasks', { id: SESSION })).result.tasks[0]
    assert.equal((await phone.request('workspace/session/task/stop', { id: SESSION, task: stuck.id, token: stuck.token })).result.code, 'cannotStop')
    // More than a phone lists: the first thirty, and how many were left out.
    d.state.tasks = Array.from({ length: 34 }, (_, n) => task({ id: `t${n}`, startedAt: n }))
    const many = (await phone.request('workspace/session/tasks', { id: SESSION })).result
    assert.deepEqual([many.tasks.length, many.more], [30, 4])
    assert.equal((await phone.request('workspace/session/tasks', { id: `${RT}:${OTHER}` })).error.code, 'methodFailed')
    // The token is the task's own, and moves when the task is another.
    assert.equal(phoneTaskToken(task()), phoneTaskToken(task({ state: 'completed', output: 'x' })))
    assert.notEqual(phoneTaskToken(task()), phoneTaskToken(task({ startedAt: 6000 })))
    assert.deepEqual(phoneTasks([task({ label: '' })])[0]!.label, 'Task')
  } finally { await d.done() }
})

test('a session is marked unread through the desk’s own call, for a session this phone is shown', async () => {
  const d = await desk()
  try {
    const phone = await d.pair(READ)
    assert.equal((await phone.request('workspace/session/unread', { id: SESSION })).result, null)
    assert.deepEqual(d.state.unread, [SESSION])
    assert.equal((await phone.request('workspace/session/unread', { id: `${RT}:${OTHER}` })).error.code, 'methodFailed')
    assert.equal((await phone.request('workspace/session/unread', { id: SESSION, runtime: 'x' })).error.code, 'badRequest')
    assert.deepEqual(d.state.unread, [SESSION])
  } finally { await d.done() }
})

test('a review’s findings are read as named fields, what holds the round first, and stay unseen while a round is still out', async () => {
  const d = await desk()
  try {
    const phone = await d.pair(READ)
    d.state.findings = [
      finding('f-1', { lifecycle: { state: 'repaired', confirmed: true, repairs: ['r1'] } as never }),
      finding('f-2', { title: 'Token logged in /home/dev/acme-app/server.log', body: 'The handler prints password=hunter2 to the log.\n'.repeat(60), category: 'security', anchor: null }),
      finding('f-3', { blocking: true, activeBlocking: true, problem: 'Its details are missing.' } as never),
    ]
    const read = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual([read.run, read.open, read.blocking, read.sealed, read.more], [RUN, 2, 1, false, 0])
    assert.deepEqual(read.findings.map((one: { id: string }) => one.id), ['f-3', 'f-2', 'f-1'].map(phoneFindingId), 'what holds the round, then what is open, then the rest')
    assert.deepEqual(read.findings[0], { id: phoneFindingId('f-3'), title: 'Finding f-3', body: 'The retry never backs off.', category: 'ordinary', blocking: true, state: 'open', confirmed: false, round: 3, file: 'src/Reconnect.tsx', line: 41, problem: 'Its details are missing.' })
    assert.deepEqual([read.findings[2].state, read.findings[2].confirmed], ['repaired', true])
    const security = read.findings[1]
    assert.ok(security.body.length <= 1200 && !('file' in security))
    for (const leak of ['hunter2', '/home/dev', 'evidence', 'posted', 'ownerGoal', 'sequence']) assert.ok(!JSON.stringify(read).includes(leak), leak)
    // A review round is still out: its reviewers must not see one another's findings, and neither does a phone.
    d.state.sealed = true
    const sealed = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual([sealed.sealed, sealed.findings, sealed.open], [true, [], 2])
    d.state.sealed = false
    // Whether a round is still out could not be read. That is not an open round: no finding is sent, and the page says why.
    d.state.sealFails = true
    const unread = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual([unread.findings, unread.sealed, unread.open, unread.blocking], [[], false, null, null])
    assert.match(unread.problem, /could not tell whether a review round is still out/)
    d.state.sealFails = false
    // A ledger the desk could not read whole says so, with no reassuring zero.
    d.state.ledgerProblem = 'A finding record is damaged.'
    const damaged = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual([damaged.open, damaged.blocking, damaged.problem], [null, null, 'A finding record is damaged.'])
    d.state.ledgerProblem = null
    // More than a phone lists.
    d.state.findings = Array.from({ length: 53 }, (_, n) => finding(`f-${n}`))
    const many = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual([many.findings.length, many.more], [50, 3])
    // A long Goal. The ledger answers a hundred rows a page, oldest first, and the two that hold the round now are its
    // newest: they are read by the ledger's own filter, and lead the list, with the newest open ones after them.
    d.state.findings = [...Array.from({ length: 128 }, (_, n) => finding(`old-${n}`, n < 120 ? { lifecycle: { state: 'repaired', confirmed: true, repairs: ['r'] } as never } : {})),
      finding('late-1', { blocking: true, activeBlocking: true } as never), finding('late-2', { blocking: true, activeBlocking: true } as never)]
    d.state.listed.length = 0
    const long = (await phone.request('workspace/team/findings', { id: TEAM })).result
    assert.deepEqual(long.findings.slice(0, 4).map((one: { title: string }) => one.title), ['Finding late-2', 'Finding late-1', 'Finding old-127', 'Finding old-126'])
    assert.deepEqual([long.findings.length, long.more, long.open, long.blocking], [50, 80, 10, 2])
    assert.deepEqual(d.state.listed, ['blocking:', 'open:', 'all:', 'all:100'], 'the filters first, then the pages of the rest')
    // A Team with no Run of the current format has none; a Team this phone cannot name is refused.
    d.state.team = null
    assert.deepEqual((await phone.request('workspace/team/findings', { id: TEAM })).result, { run: null, open: 0, blocking: 0, sealed: false, findings: [], more: 0 })
    assert.equal((await phone.request('workspace/team/findings', { id: '../etc' })).error.code, 'methodFailed')
    assert.deepEqual(phoneFindings([finding('f-9', { title: '' })])[0]!.title, 'Finding')
    // The ledger's own id is long enough to read as a key, and was sent as "…" for every finding. The phone gets a
    // short one the desk makes from it: the same at every read, one per finding, and whole after cleaning.
    const ledger = ['finding-3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b', 'finding-3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5c', 'finding-00000000-0000-4000-8000-000000000001']
    const sent = phoneFindings(ledger.map(id => finding(id))).map(one => one.id)
    assert.ok(sent.every(id => /^f-[0-9a-f]{16}$/.test(id)), JSON.stringify(sent))
    assert.equal(new Set(sent).size, ledger.length)
    assert.deepEqual(phoneFindings(ledger.map(id => finding(id, { title: 'Read again', sequence: 9 }))).map(one => one.id), sent, 'the same finding keeps its id')
    assert.deepEqual(sent.map(id => [scrub(id, 128), scrubText(id)]), sent.map(id => [id, id]))
    assert.ok(!JSON.stringify(sent).includes('finding-'), 'the ledger’s id is not sent')
  } finally { await d.done() }
})

test('a check is not run again for a browser that may no longer start work, and its key stays free', async () => {
  const d = await desk()
  try {
    const phone = await d.pair(), ask = (method: string) => phone.request(method, { id: TEAM, check: 'verify', key: key(1) })
    let may = true
    d.state.held = () => { if (!may) throw Object.assign(new Error('This browser is no longer allowed to start work on this computer.'), { wireCode: 'tierNotGranted' }) }
    await ask('workspace/team/check/preview')
    may = false
    const no = await ask('workspace/team/check/retry')
    assert.equal(no.error?.code, 'tierNotGranted', JSON.stringify(no))
    assert.deepEqual(d.state.retries, [])
    may = true
    await ask('workspace/team/check/preview')
    assert.equal((await ask('workspace/team/check/retry')).result.state, 'started')
    assert.equal(d.state.retries.length, 1)
  } finally { await d.done() }
})

test('a check is run again only after a look at the exact command, once per key, and the phone never sends a command', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    const look = (n: number, over: Record<string, unknown> = {}) => phone.request('workspace/team/check/preview', { id: TEAM, check: 'verify', key: key(n), ...over })
    const again = (n: number, over: Record<string, unknown> = {}) => phone.request('workspace/team/check/retry', { id: TEAM, check: 'verify', key: key(n), ...over })
    // Without a look there is nothing to run.
    assert.equal((await again(1)).result.code, 'previewGone')
    assert.deepEqual(d.state.retries, [])
    const seen = (await look(1)).result
    assert.deepEqual({ key: seen.key, check: seen.check, command: seen.command, commit: seen.commit, timeout: seen.timeout }, { key: key(1), check: 'verify', command: 'pnpm test', commit: A, timeout: 900 })
    assert.equal(seen.expiresAt, d.state.now + 10 * 60 * 1000)
    assert.ok(!('token' in seen), 'the desk’s token stays at the desk')
    assert.deepEqual(d.state.looks, [[RUN, 2]], 'the check’s own card, found by the desk from its name')
    // Another key has not looked.
    assert.equal((await again(2)).result.code, 'previewGone')
    const started = (await again(1)).result
    assert.deepEqual(started, { key: key(1), state: 'started', run: RUN })
    assert.deepEqual(d.state.retries, [[RUN, 2, 'ran']])
    // The answer was lost: the same key answers the same, and the check is not run a second time.
    assert.deepEqual((await again(1)).result, started)
    assert.equal(d.state.retries.length, 1)
    // A look that ran out is looked at again.
    await look(3)
    d.state.now += 11 * 60 * 1000
    assert.equal((await again(3)).result.code, 'previewGone')
    // What the desk itself refuses is said in its words: a Run that ended, a check that is running.
    d.state.lookFails = new Error('This run is stopped. Start a new run to run this check again.')
    const ended = (await look(4)).result
    assert.deepEqual([ended.code, ended.problem], ['checkBusy', 'This run is stopped. Start a new run to run this check again.'])
    d.state.lookFails = null
    await look(5)
    d.state.retryFails = new Error('This check or its checkout changed. Review the check again.')
    assert.equal((await again(5)).result.code, 'previewGone', 'the checkout moved since the look')
    d.state.retryFails = null
    assert.equal((await again(5)).result.code, 'previewGone', 'and that look is spent: look again')
    // A command a phone cannot be shown whole is not run from a phone.
    d.state.command = 'cd /home/dev/acme-app && pnpm test'
    const hidden = (await look(6)).result
    assert.equal(hidden.code, 'commandHidden')
    assert.ok(!JSON.stringify(hidden).includes('/home/dev'))
    // Nor is one with a run of 40 characters in it, whatever it reads as.
    d.state.command = 'pnpm test the-staging-bucket-of-the-checkout-service-for-orders'
    assert.equal((await look(9)).result.code, 'commandHidden')
    d.state.command = 'pnpm test'
    // Only a check the Flow already has; nothing the phone sends is a command.
    assert.equal((await look(7, { check: 'writer' })).result.code, 'noCheck')
    assert.equal((await look(7, { check: 'rm -rf /' })).result.code, 'noCheck')
    assert.equal((await look(8, { command: 'rm -rf /' })).error.code, 'badRequest')
    assert.equal((await again(8, { token: 'token-1' })).error.code, 'badRequest')
    assert.equal((await look(9, { id: 'goal-2' })).error.code, 'methodFailed')
    assert.equal(d.state.retries.length, 1, 'one check was run again, once')
  } finally { await d.done() }
})

test('words for the Lead’s worker are sent once per key, and the Lead’s own refusal reaches the phone with its code', async () => {
  const d = await desk()
  try {
    const phone = await d.pair()
    const steer = (n: number, text = 'Skip the docs for now, tests first') => phone.request('lead/steer', { text, key: key(n) })
    const sent = (await steer(1)).result
    assert.deepEqual(sent.steers, [{ text: 'Skip the docs for now, tests first' }])
    // The same key again: nothing more is sent, and the answer is the Lead's window as it is now.
    const again = (await steer(1)).result
    assert.deepEqual([d.state.leadSteers.length, again.readAgain], [1, true])
    // No worker is running: the Lead's own code, nothing sent, and the key is free for when one is.
    d.state.worker = false
    const refused = await steer(2)
    assert.deepEqual([refused.ok, refused.error.code], [false, 'lead-steer-unavailable'])
    d.state.worker = true
    assert.equal((await steer(2)).ok, true)
    assert.equal(d.state.leadSteers.length, 2)
    // A phone's words carry a key; the window's own call is as it was.
    assert.equal((await phone.request('lead/steer', { text: 'No key' })).ok, false)
    assert.deepEqual((await d.host.call('lead/steer', { text: 'From the window' }) as { steers: unknown[] }).steers.length, 3)
    assert.equal(d.state.leadSteers.length, 3)
    // The worker may have taken the words, and the Lead cannot say: an error that is not one of its own refusals. The
    // key stays taken, the phone is told to look first, and the same key never sends the words a second time.
    for (const unsure of [new Error('The worker may already have these words.'), Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })]) {
      const before: number = d.state.leadSteers.length, n: number = 10 + before
      d.state.leadUnsure = unsure
      const first = await steer(n, 'Keep the public API as it is')
      assert.deepEqual([first.ok, first.error.code, first.error.message], [false, 'keyUsed', NOT_SETTLED])
      d.state.leadUnsure = null
      const again = await steer(n, 'Keep the public API as it is')
      assert.deepEqual([again.ok, again.error.code, again.error.message], [false, 'keyUsed', NOT_SETTLED], 'still not settled, with the worker well again')
      assert.equal(d.state.leadSteers.length, before + 1, 'sent once')
      // And after a restart: the record on disk still holds the key as begun, and a desk that reads it does nothing.
      const path = join(d.dir, 'phone-acts.json')
      const held = JSON.parse(await readFile(path, 'utf8')).acts.find((act: { key: string }) => act.key === key(n))
      assert.deepEqual([held.kind, held.target, held.state], ['lead-steer', 'lead', 'pending'])
      let ran = 0
      assert.deepEqual(await new PhoneActs(path, () => d.state.now).once(held.device, key(n), 'lead-steer', 'lead', async () => { ran++; return { state: 'sent' } }), { problem: NOT_SETTLED, code: 'keyUsed' })
      assert.equal(ran, 0)
    }
  } finally { await d.done() }
})

test('a Flow step’s question in the inbox is pointed at the desk only when this phone cannot answer it', () => {
  const inbox = { items: [
    { kind: 'consent', id: 'i-1', at: 1, team: TEAM, target: 'consent-1' }, { kind: 'consent', id: 'i-2', at: 2, team: TEAM, target: 'consent-2' },
    { kind: 'notice', id: 'i-3', at: 3, title: 'A notice', detail: 'As it was', read: false },
  ] } as never
  const lines = (answerable?: ReadonlySet<string>) => phoneInbox(inbox, answerable).items.map(item => [item.id, item.title, item.detail])
  // Nothing says which it can answer: every question is the desk's, as before.
  assert.deepEqual(lines(), [['i-1', 'Review a Flow step', 'Continue on desktop'], ['i-2', 'Review a Flow step', 'Continue on desktop'], ['i-3', 'A notice', 'As it was']])
  // One reaches this phone whole, and the phone may answer: that one is not sent to the desk.
  assert.deepEqual(lines(new Set(['consent-1'])).map(([, , detail]) => detail), ['Waiting for your answer', 'Continue on desktop', 'As it was'])
  assert.deepEqual((phoneResult('lead/inbox/read', inbox, new Set(['consent-2'])) as { items: { detail: string }[] }).items.map(item => item.detail), ['Continue on desktop', 'Waiting for your answer', 'As it was'])
})

test('the Lead’s timetable names each task’s project on a phone, never its folder’s path', () => {
  const schedule = { version: 1, quiet: null, tasks: [
    { id: 't-1', title: 'Nightly tidy', goal: 'Tidy the docs', every: 'day', at: '02:00', enabled: true, lastRunAt: null, project: '/home/dev/acme-app',
      approved: { contractDigest: 'digest-1', contract: { goal: 'Tidy the docs', project: { id: 'p-1', path: '/home/dev/acme-app' } } } },
    { id: 't-2', title: 'No project', goal: 'Read the news', every: 'day', at: '08:00', enabled: false, lastRunAt: 5 },
  ] } as never
  for (const method of ['lead/schedule/read', 'lead/repeat/control']) {
    const sent = phoneResult(method, schedule) as { tasks: { project?: string; approved?: { contractDigest: string; contract: { goal: string; project: { id: string; path: string } } } }[] }
    assert.deepEqual([sent.tasks[0]!.project, sent.tasks[0]!.approved!.contract.project, sent.tasks[0]!.approved!.contractDigest], ['acme-app', { id: 'p-1', path: 'acme-app' }, 'digest-1'], method)
    assert.ok(!('project' in sent.tasks[1]!), 'a task with no project gains none')
    assert.ok(!JSON.stringify(sent).includes('/home/dev'), method)
  }
  // The desk's own record is not touched: the window reads it as it is.
  assert.equal((schedule as { tasks: { project: string }[] }).tasks[0]!.project, '/home/dev/acme-app')
})

test('the Lead’s window names its project on a phone, never the folder’s path, in every answer that carries it', () => {
  const project = { id: 'p-1', path: '/home/dev/acme-app' }
  const contract = { digest: 'digest-1', goal: 'Tidy the docs', project }
  const plan = { version: 1, id: 'plan-1', revision: 2, type: 'plan', contractDigest: 'digest-1', contract }
  const waiting = { version: 1, id: 'wait-1', revision: 1, type: 'waiting', contractDigest: 'digest-1', summary: 'Look at the page' }
  const view = { version: 1, revision: 7, recordedStepInFlight: false, requestInFlight: false, settings: { name: 'dex' },
    thread: { id: 'lead', revision: 7, state: 'running', project, contract, messages: [], cards: [plan, waiting], decisions: [{ card: plan, choice: 'approve', position: 3 }, { card: waiting, position: 4 }] } }
  const kept = JSON.stringify(view)
  const named = { id: 'p-1', path: 'acme-app' }
  for (const method of ['lead/thread/read', 'lead/settings/read', 'lead/card/decide', 'lead/approval/revoke', 'lead/action/perform', 'lead/stop', 'lead/resume', 'lead/steer', 'lead/budget/raise', 'lead/spendLimit/set', 'lead/changed']) {
    const { thread, ...sent } = phoneResult(method, view) as Omit<typeof view, 'recordedStepInFlight'>
    assert.deepEqual([thread.project, thread.contract], [named, { ...contract, project: named }], method)
    // A plan waiting for its answer and one already answered each carry the contract again; nothing else of them changes.
    const shown = { ...plan, contract: { ...contract, project: named } }
    assert.deepEqual([thread.cards, thread.decisions], [[shown, waiting], [{ card: shown, choice: 'approve', position: 3 }, { card: waiting, position: 4 }]], method)
    assert.deepEqual(sent, { version: 1, revision: 7, requestInFlight: false, settings: { name: 'dex' } }, method)
    assert.ok(!JSON.stringify(thread).includes('/home/dev'), method)
  }
  // The desk's own record is not touched: the window reads it as it is.
  assert.equal(JSON.stringify(view), kept)
  // A Lead with no project yet, a folder with no name of its own, and a window that could not be read.
  const without = { ...view, thread: { id: 'lead', project: null, contract: null, cards: [] } }
  assert.deepEqual((phoneResult('lead/thread/read', without) as typeof without).thread, without.thread)
  assert.equal((phoneResult('lead/steer', { ...view, thread: { ...view.thread, project: { id: 'p-1', path: '/' } } }) as typeof view).thread.project.path, 'Project')
  const failed = { version: 1, revision: 7, error: 'lead-projection-failed' }
  assert.deepEqual(phoneResult('lead/changed', failed), failed)
})

test('the work board answers a phone in the words the workspace sends it', () => {
  const card = { id: 'work-1', title: 'Tidy the docs', project: 'acme-app', stage: 'blocked', group: 'working', fact: 'Could not open /home/dev/acme-app/notes.md', links: { chats: [], teams: [], prs: [], issues: [] }, createdAt: 1, updatedAt: 2 } as const
  const board = { version: 1, items: [card], more: 0 } as const
  const said = phoneWorkBoard(board)
  assert.ok(!JSON.stringify(said).includes('/home/dev'))
  for (const method of ['lead/work/close', 'lead/reminder/cancel', 'lead/reminder/clear']) assert.deepEqual(phoneResult(method, board), said, method)
  assert.deepEqual(phoneResult('lead/work/judge', card), said.items[0])
  assert.deepEqual(phoneResult('lead/work/check', { card, unapproved: ['line-1'] }), { card: said.items[0], unapproved: ['line-1'] })
  assert.equal(card.fact, 'Could not open /home/dev/acme-app/notes.md', 'the desk’s own card is not touched')
})

test('a rejected steer frees its key only when the rejection says the words did not go', () => {
  // Known: the agent had no turn when asked, or the turn was over before it could take the message (the agents' own words).
  for (const said of ['The turn ended before it could take the message.', 'There is no running turn to steer.', 'Cannot steer: no turn is currently running in this session.', 'no turn is currently running'])
    assert.equal(steerRejection(new Error(said)), 'ended', said)
  // The agent's own refusal: it answered the request with an error, by number, however its adapter names the field.
  assert.deepEqual(steerRejection(Object.assign(new Error('turn/steer: expected turn moved on'), { code: 'rpc', rpcCode: -32600 })), { refused: 'turn/steer: expected turn moved on' })
  assert.deepEqual(steerRejection(Object.assign(new Error('Invalid params'), { code: -32602 })), { refused: 'Invalid params' })
  // Not known. The agent answered without confirming; it exited, perhaps after taking the words; the request timed
  // out; the link dropped; or something else threw. None of these says the words did not go.
  for (const unclear of [
    new Error('The agent did not confirm steering the running turn.'),
    Object.assign(new Error('The agent exited.'), { code: -32000, exitCode: 1 }),
    Object.assign(new Error('request timed out'), { code: 'timeout' }),
    Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
    new Error('something else'), 'a string', null,
  ]) assert.equal(steerRejection(unclear), null, String(unclear instanceof Error ? unclear.message : unclear))
})


test('a phone reads waiting findings and can send them back or dismiss a non-security finding once per key', async () => {
  const d = await desk()
  try {
    const reader = await d.pair(READ)
    const phone = await d.pair(['read', 'run'])
    d.state.pending = [
      finding('sec', { category: 'security', title: 'Check who can read the report' }),
      finding('reg', { category: 'regression', title: 'Retry loses its place' }),
    ]
    d.state.findings.push(...d.state.pending)
    const read = (await reader.request('workspace/team/findings', { id: TEAM })).result
    assert.equal(read.stamp, DECISION_STAMP)
    assert.deepEqual(read.findings.filter((one: { waits?: boolean }) => one.waits).map((one: { id: string }) => one.id).sort(), ['sec', 'reg'].map(phoneFindingId).sort())
    const ask = (caller: typeof phone, n: number, back: string[], dismiss: string[], stamp = DECISION_STAMP) =>
      caller.request('workspace/team/findings/decide', { id: TEAM, stamp, key: key(n), back: back.map(phoneFindingId), dismiss: dismiss.map(phoneFindingId) })
    assert.ok((await ask(reader, 1, ['sec'], [])).error)
    assert.ok((await ask(phone, 1, ['reg'], ['sec'])).result.problem)
    assert.ok((await ask(phone, 1, ['sec'], ['reg'], 'c'.repeat(64))).result.problem)
    assert.deepEqual(d.state.decisions, [])
    assert.equal((await ask(phone, 1, ['sec'], ['reg'])).result.state, 'decided')
    assert.equal((await ask(phone, 1, ['sec'], ['reg'])).result.state, 'decided')
    assert.ok((await ask(phone, 1, ['sec'], [])).result.problem)
    assert.equal(d.state.decisions.length, 1)
    assert.equal((await reader.request('workspace/team/findings', { id: TEAM })).result.stamp, undefined)
  } finally { await d.done() }
})

test('what a request came to is said again to the device that sent it once it may no longer start work, and nothing else is', async () => {
  const d = await desk()
  try {
    const phone = await d.pair(), other = await d.pair(undefined, 'Another phone')
    // One clock, as on a desk: the keys are written down after the phone was let in.
    d.state.now = Date.now()
    const decide = { id: TEAM, stamp: DECISION_STAMP, back: [phoneFindingId('f-2')], dismiss: [], key: key(4) }
    d.state.pending = [finding('f-2', { blocking: true })]
    const asks = [
      ['workspace/session/send', { id: SESSION, text: 'Tests first', key: key(1) }],
      ['workspace/session/steer', { id: SESSION, text: 'Not that file', key: key(2) }],
      ['workspace/session/start', { project: 'acme-app', text: 'Fix the importer', key: key(3) }],
      ['workspace/team/findings/decide', decide],
      ['workspace/team/check/retry', { id: TEAM, check: 'verify', key: key(5) }],
    ] as const
    await phone.request('workspace/team/check/preview', { id: TEAM, check: 'verify', key: key(5) })
    const told: unknown[] = []
    for (const [method, params] of asks) {
      const { result } = await phone.request(method, params)
      assert.ok(result && !('code' in result), `${method} ${JSON.stringify(result)}`)
      told.push(result)
    }
    // One refused before it did anything, one that may have gone, and one the Lead's worker was given.
    d.state.sendFails = 'before'
    assert.equal((await phone.request('workspace/session/send', { id: SESSION, text: 'Refused', key: key(6) })).ok, false)
    d.state.sendFails = 'after'
    const unsettled = { problem: NOT_SETTLED, code: 'keyUsed' }
    assert.deepEqual((await phone.request('workspace/session/send', { id: SESSION, text: 'It may have gone', key: key(7) })).result, unsettled)
    d.state.sendFails = null
    assert.ok((await phone.request('lead/steer', { text: 'Tests first', key: key(8) })).result)

    await d.control.setTiers(phone.id, ['read', 'answer'])
    await d.control.setTiers(other.id, ['read', 'answer'])
    const counted = () => JSON.stringify([d.state.sends, d.state.steered, d.state.created, d.state.decisions, d.state.retries, d.state.leadSteers, d.state.queued, d.state.looks])
    const file = join(d.dir, 'phone-acts.json'), done = counted(), kept = await readFile(file, 'utf8')
    for (const [n, [method, params]] of asks.entries()) assert.deepEqual((await phone.request(method, params)).result, told[n], method)
    assert.deepEqual((await phone.request('workspace/session/send', { id: SESSION, text: 'It may have gone', key: key(7) })).result, unsettled)

    // Everything else is refused in the words it always was, and says nothing of what the desk holds.
    const refused = { code: 'tierNotGranted', message: 'This phone was not allowed to do that.' }
    for (const [why, who, method, params] of [
      ['a key it never used', phone, 'workspace/session/send', { id: SESSION, text: 'Tests first', key: key(20) }],
      ['no key', phone, 'workspace/session/send', { id: SESSION, text: 'Tests first' }],
      ['a key that a refusal freed', phone, 'workspace/session/send', { id: SESSION, text: 'Refused', key: key(6) }],
      ['its key for another conversation', phone, 'workspace/session/send', { id: `${RT}:${OTHER}`, text: 'Tests first', key: key(1) }],
      ['its key for another action', phone, 'workspace/session/steer', { id: SESSION, text: 'Tests first', key: key(1) }],
      ['its key for another project', phone, 'workspace/session/start', { project: 'another-app', text: 'Fix the importer', key: key(3) }],
      ['its key for another choice', phone, 'workspace/team/findings/decide', { ...decide, back: [], dismiss: decide.back }],
      ['its key for another check', phone, 'workspace/team/check/retry', { id: TEAM, check: 'lint', key: key(5) }],
      ['words that name another phone', other, 'workspace/session/send', { id: SESSION, text: 'Tests first', key: key(1), phone: phone.id }],
      ['a form the call does not take', phone, 'workspace/session/send', { id: SESSION, text: 'Tests first', key: key(1), more: 1 }],
      ['the Lead’s window', phone, 'lead/steer', { text: 'Tests first', key: key(8) }],
      ['a look before a check', phone, 'workspace/team/check/preview', { id: TEAM, check: 'verify', key: key(5) }],
      ['a stop', phone, 'workspace/stop', { id: SESSION }],
      ...asks.map(([method, params]) => ['another phone’s key', other, method, params] as const),
    ] as const) assert.deepEqual((await who.request(method, params)).error, refused, `${why}: ${method}`)
    assert.equal(counted(), done, 'nothing was done')
    assert.equal(await readFile(file, 'utf8'), kept, 'no key was taken or changed')

    // One that may not read is told nothing: an answer can name a conversation.
    await d.control.setTiers(phone.id, ['answer'])
    for (const [method, params] of asks) assert.deepEqual((await phone.request(method, params)).error, refused, method)
    // Allowed again, the same key still does nothing a second time.
    await d.control.setTiers(phone.id, ['read', 'run'])
    for (const [n, [method, params]] of asks.entries()) assert.deepEqual((await phone.request(method, params)).result, told[n], method)
    assert.equal(counted(), done)
  } finally { await d.done() }
})
