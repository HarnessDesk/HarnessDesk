import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import {
  approvalId, HOST_APPROVALS_CEILING_REFUSAL, itemId, runtimeId, sessionId, turnId, type AgentSession, type Approval, type ConfigOption, type ApprovalOption, type PhoneTier, type PhoneWorkItem, type Session, type WireNotification,
} from '@harnessdesk/protocol'
import { CarefulChanges } from '../src/careful-change.js'
import { Logger } from '../src/log.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { phoneLinkOff, PHONE_POLICY, startPhoneLink, type PhoneLinkControl } from '../src/phone-link.js'
import { PhoneWork, phoneSessionValues } from '../src/phone-work.js'

const RT = runtimeId('agent-a')
const SID = sessionId('s1')
const KEY = `${RT}:${SID}`
const CWD = '/home/dev/acme-api'
const DELAY = 25

const allow: ApprovalOption = { id: 'allow', label: 'Yes', intent: 'approve' }
const forTool: ApprovalOption = { id: 'always-tool', label: 'Yes, for this session', intent: 'approveAlways', grant: 'session-tool' }
const forever: ApprovalOption = { id: 'always-forever', label: 'Yes, always', intent: 'approveAlways', grant: 'permanent' }
const deny: ApprovalOption = { id: 'deny', label: 'No', intent: 'deny' }

const asked = (): Approval => ({
  id: approvalId('ap-1'), sessionId: SID, requestedAt: 1, type: 'command', command: 'pnpm test', cwd: CWD, actions: [], options: [allow, forTool, forever, deny],
})

const conversation: Session = {
  id: SID, runtime: RT, title: 'Fix the importer', cwd: CWD, status: { type: 'idle' }, createdAt: 1, updatedAt: 2, itemsLoaded: true,
  turns: [{
    id: turnId('t1'), status: 'completed',
    items: [
      { id: itemId('u1'), type: 'userMessage', content: [{ type: 'text', text: `Fix ${CWD}/src/auth.ts for dev@example.com` }] },
      { id: itemId('c1'), type: 'command', command: 'pnpm test', cwd: CWD, origin: 'agent', status: 'completed', actions: [], output: `${CWD}/src/auth.ts: sk-abcdefghijklmnop`, exitCode: 0 },
      { id: itemId('a1'), type: 'assistantMessage', text: `Done in ${CWD}/src. Ask dev@example.com.`, phase: 'final' },
    ],
  }],
}

/** A session's controls as a Codex-like agent declares them, ranks included: a sandbox, an approval policy, a reviewer and a model. */
const sessionOptions = (values: Record<string, string> = {}): ConfigOption[] => [
  { id: 'permissions', label: 'Permissions', category: '_permissions', type: 'select', currentValue: values['permissions'] ?? ':workspace',
    carefulOrder: [':read-only', ':workspace', ':danger-full-access'], choices: [
    { value: ':read-only', label: 'Read only', description: 'Can read the project but not change it.' },
    { value: ':workspace', label: 'Workspace write' },
    { value: ':danger-full-access', label: 'Full access', description: 'No sandbox. Use with care.', risk: 'high' },
  ] },
  { id: 'approvals', label: 'Approvals', category: '_permissions', type: 'select', currentValue: values['approvals'] ?? 'on-request',
    carefulOrder: ['untrusted', 'on-request', 'never'], choices: [
    { value: 'untrusted', label: 'Ask for everything' }, { value: 'on-request', label: 'Agent decides' },
    { value: 'on-failure', label: 'Ask on failure', disabled: 'A seat under a ceiling asks you before each action.' },
    { value: 'never', label: 'Never ask', risk: 'high' },
  ] },
  { id: 'approvalsReviewer', label: 'Reviewed by', category: '_permissions', type: 'select', currentValue: values['approvalsReviewer'] ?? 'user',
    carefulOrder: ['user', 'auto_review', 'guardian_subagent'], choices: [
    { value: 'user', label: 'You' }, { value: 'guardian_subagent', label: 'Guardian sub-agent', risk: 'elevated' },
  ] },
  { id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: values['model'] ?? 'one', choices: [{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }] },
]

/** Everything a phone must never read in any response. */
const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value)
  return [/\/home\//, /@/, /sk-abcdefghijklmnop/].filter(pattern => pattern.test(text)).map(String)
}

/**
 * The real link and the real wire methods over a desk whose work is one session, asked the way a phone asks.
 * What the desk would have to say is scripted through the ports of `PhoneWork`; everything between is the product.
 */
const door = async (chooseModel = false, canDelete = false, session = conversation) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-phone-wire-'))
  const state = { title: 'Fix the importer', pending: [asked()], builds: 0, freshReads: 0, running: false, responded: [] as any[], actions: [] as any[],
    values: {} as Record<string, string>, own: true, seat: false, setRefusal: null as string | null, leadHolds: false, visibleAsked: 0 }
  const items = (): PhoneWorkItem[] => [{ id: KEY, kind: 'session', title: state.title, stage: 'working', stageReason: 'running', phase: 'running', line: 'Working', updatedAt: 1 }]
  const live = { options: () => sessionOptions(state.values), setOption: async (id: string, value: string) => { state.values[id] = value } }
  const careful = new CarefulChanges(() => live as unknown as AgentSession)
  const work = new PhoneWork({
    workspace: { workItems: async () => { state.builds++; return items() }, workUsage: async fresh => { if (fresh) state.freshReads++; return undefined }, workSessions: () => ({ items: items(), nextCursor: null }) },
    deskName: () => 'Studio Mac',
    home: '/home/dev',
    seatName: runtime => runtime === RT ? 'Agent A' : null,
    isOwn: (runtime, id) => state.own && runtime === RT && id === SID,
    isSeat: (runtime, id) => state.seat && runtime === RT && id === SID,
    summary: () => null,
    read: async () => session,
    live: () => ({ running: state.running, pending: state.pending, cwd: CWD }),
    defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => [CWD], canInterrupt: () => true,
    canDelete: () => canDelete,
    knownModels: async () => null,
    models: async () => chooseModel ? [{ id: 'one', displayName: 'Model One', supportsImages: false, reasoningLevels: [{ id: 'xhigh', label: 'Extra high' }] }] : [],
    newSessionValues: async (runtime, cwd, choices) => chooseModel ? phoneSessionValues(runtime, cwd, {}, async params => [
      { id: 'model', category: 'model', type: 'select', label: 'Model', currentValue: params.values?.model as string ?? 'one', choices: [{ value: 'one', label: 'Model One' }] },
      { id: 'effort', category: 'thought_level', type: 'select', label: 'Effort', currentValue: params.values?.effort as string ?? 'xhigh', choices: [{ value: 'xhigh', label: 'Extra high' }] },
    ], choices) : ({}), queue: async params => { state.actions.push(['send', params]); state.running = true; return { queuedId: null, sent: true } }, create: async params => { state.actions.push(['create', params]); return conversation },
    send: async params => { state.actions.push(['send', params]); state.running = true },
    // As the host does: the effect starts right before the interrupt is sent.
    interrupt: async (params, effectStarted) => { effectStarted?.(); state.actions.push(['stop', params]); state.running = false },
    respond: async params => { state.responded.push(params); state.pending = state.pending.filter(one => one.id !== params.approvalId) },
    options: () => sessionOptions(state.values),
    liveOptions: async () => sessionOptions(state.values),
    leadHolds: () => state.leadHolds,
    holdCareful: (runtime, id) => careful.hold({ runtime, sessionId: id }),
    // As the desk's own option change: its refusals (a Team seat's ceiling) come back as they are.
    setOption: async params => {
      if (state.setRefusal) throw new Error(state.setRefusal)
      state.actions.push(['option', params]); state.values[params.optionId] = params.value as string
    },
    hasSecret: () => false,
    now: () => 1_000,
  })
  let attached: PhoneLinkControl | null = null
  const stopping: string[] = []
  const ctx = {
    phone: { state: () => attached?.state() ?? phoneLinkOff, pairing: () => attached!.pairing(), allow: (...a: never[]) => (attached!.allow as any)(...a),
      deny: (id: string) => attached!.deny(id), revoke: (d: string) => attached!.revoke(d) },
    goals: { withListSnapshot: <T>(build: () => Promise<T>) => build() },
    evidence: { withOneRead: <T>(build: () => Promise<T>) => build() },
    phoneWork: work,
    sessionIndex: { opened: (runtime: unknown, id: unknown) => { state.actions.push(['opened', runtime, id]) } },
    // The phone's stop is the person's: the host records it for the work ledger right before the stop is sent.
    personStopping: (chat: string) => { stopping.push(chat); return () => {} },
  } as unknown as HostContext
  const broadcasters = new Set<(notification: WireNotification) => void>()
  const host = {
    call: (method: string, params: unknown) => dispatch(ctx, method as never, params as never),
    addBroadcaster: (listener: (notification: WireNotification) => void) => { broadcasters.add(listener); return () => { broadcasters.delete(listener) } },
    attachPhoneLink: (control: PhoneLinkControl) => { attached = control },
  }
  const running = await startPhoneLink(host as never, new Logger('test', { console: false }), { home, host: '127.0.0.1', includeLoopback: true, name: 'Test desk', workspaceDelayMs: DELAY, threadIntervalMs: DELAY * 2,
    threadVisible: (runtime, id) => { state.visibleAsked++; return runtime === RT && (id === SID || id === 'second') } })
  const pair = async (tiers?: readonly PhoneTier[]) => {
    const code = await running.control.pairing()
    const phone = await PhoneSim.fromCode(code.url)
    await phone.open(running.service.port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    for (let i = 0; i < 200 && running.control.state().pending.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    running.control.allow(running.control.state().pending[0]!.id, tiers)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  const emit = (notification: unknown): void => broadcasters.forEach(listener => listener(notification as WireNotification))
  const settle = (ms = DELAY * 6) => new Promise(resolve => setTimeout(resolve, ms))
  return { pair, emit, settle, state, stopping, done: async () => { await running.close(); await rm(home, { recursive: true, force: true }) } }
}

const isSnapshot = (m: any): boolean => m.t === 'evt' && m.topic === 'workspace'

test('index changes invalidate paged sessions even when the bounded snapshot is identical', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'goal/changed', params: {} })
    await phone.next(isSnapshot)
    const builds = d.state.builds
    d.emit({ method: 'session/quietChanged', params: { runtime: RT, sessionId: SID, quietSince: 1000 } })
    d.emit({ method: 'session/quietChanged', params: { runtime: RT, sessionId: SID, quietSince: null } })
    await d.settle()
    assert.equal(d.state.builds, builds, 'quiet alone does not rebuild the phone workspace')
    assert.equal(phone.inbox.some(message => message.t === 'evt'), false, 'quiet alone does not publish phone events')
    d.emit({ method: 'session/indexChanged', params: { upserted: [], removed: [], firstPageCursor: null } })
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 1, 'a change beyond the snapshot still tells the phone to refresh')
    phone.close()
  } finally { await d.done() }
})

test('a working conversation tells the phone it moved, at once and then at most once an interval, with no words', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    const moved = (m: any): boolean => m.t === 'evt' && m.topic === 'thread'
    const item = (type: string, session: string = SID) => ({ method: 'event', params: { runtime: RT, event: { type, sessionId: session, turnId: 't1', itemId: 'i1', delta: { type: 'commandOutput', text: 'sk-abcdefghijklmnop /home/dev' } } } })
    d.emit(item('item/delta'))
    const first = await phone.next(moved)
    assert.deepEqual(first.data, { v: 1, id: KEY }, 'which conversation, and nothing it said')
    // A burst inside one interval is one more event, after it: the last change is never left unsaid.
    for (let i = 0; i < 20; i++) d.emit(item('item/delta'))
    d.emit(item('item/completed'))
    assert.equal(d.state.visibleAsked, 1, 'a burst asks once whether the phone can open the conversation')
    // One it cannot open is asked about once an interval too, however much it prints.
    for (let i = 0; i < 20; i++) d.emit(item('item/delta', 'seat'))
    assert.equal(d.state.visibleAsked, 2)
    await d.settle()
    assert.equal(phone.inbox.filter(moved).length, 1)
    assert.deepEqual(leaks(phone.inbox.filter(moved)), [])
    // Another conversation is counted on its own, and what the snapshot already reports stays the snapshot's.
    d.emit(item('item/started', 'second'))
    d.emit({ method: 'event', params: { runtime: RT, event: { type: 'usage/updated', sessionId: SID, usage: {} } } })
    // A conversation the phone cannot open (a Team's seat, a helper) is never named.
    d.emit(item('item/started', 'seat'))
    d.emit({ method: 'event', params: { runtime: 'other', event: { type: 'item/started', sessionId: SID, turnId: 't1' } } })
    await d.settle()
    assert.deepEqual(phone.inbox.filter(moved).map((m: any) => m.data.id), [KEY, `${RT}:second`])
    assert.equal(phone.inbox.filter(isSnapshot).length, 0, 'a step rebuilds no snapshot')
    phone.close()
  } finally { await d.done() }
})

test('a turn whose commits have been worked out tells the phone to read that conversation again', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'session/turnCommitted', params: { runtime: RT, sessionId: SID, turnId: 't1' } })
    const moved = await phone.next((m: any) => m.t === 'evt' && m.topic === 'thread')
    assert.deepEqual(moved.data, { v: 1, id: KEY })
    phone.close()
  } finally { await d.done() }
})

test('a conversation sent whole, because its saved history could not be read, tells the phone it moved', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'event', params: { runtime: RT, event: { type: 'session/started', session: { ...conversation, id: SID, historyPending: true } } } })
    assert.deepEqual((await phone.next((m: any) => m.t === 'evt' && m.topic === 'thread')).data, { v: 1, id: KEY })
    phone.close()
  } finally { await d.done() }
})

test('a Lead change rebuilds the workspace, and publishes it only when a row moved', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'goal/changed', params: {} })
    await phone.next(isSnapshot)
    d.emit({ method: 'lead/changed', params: {} })
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 0, 'an unchanged snapshot is not sent again')
    // Rows a Lead change can move (a Team's step, canWrap, relayed) have no Team event of their own.
    d.state.title = 'Review first repair'
    d.emit({ method: 'lead/changed', params: {} })
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 1, 'the changed snapshot reaches the phone')
    phone.close()
  } finally { await d.done() }
})

test('encrypted phone page and action requests dispatch only the visible choices to the existing host ports', async () => {
  const d = await door()
  try {
    const reader = await d.pair(['read'])
    const page = await reader.request('workspace/sessions/list', { limit: 37 })
    assert.equal(page.ok, true)
    assert.deepEqual(page.result.items.map((item: any) => item.id), [KEY])
    assert.equal(page.result.nextCursor, null)
    reader.close()
    const phone = await d.pair(['run'])
    assert.deepEqual((await phone.request('workspace/session/start', { text: '  Hello\n', project: 'acme-api' })).result, { id: KEY })
    assert.deepEqual((await phone.request('workspace/session/send', { id: KEY, text: 'Reply\n' })).result, {})
    assert.deepEqual((await phone.request('workspace/stop', { id: KEY })).result, {})
    assert.deepEqual(d.stopping, [KEY], 'the phone’s stop is recorded as the person’s')
    assert.deepEqual(d.state.actions, [
      ['create', { runtime: RT, options: { cwd: CWD } }],
      ['send', { runtime: RT, sessionId: SID, input: [{ type: 'text', text: '  Hello\n' }] }],
      ['send', { runtime: RT, sessionId: SID, input: [{ type: 'text', text: 'Reply\n' }] }],
      ['stop', { runtime: RT, sessionId: SID }],
    ])
    phone.close()
  } finally { await d.done() }
})

test('only a Read-granted phone can open its own session', async () => {
  const d = await door()
  try {
    const reader = await d.pair(['read'])
    assert.equal((await reader.request('workspace/session/opened', { id: KEY })).ok, true)
    assert.deepEqual(d.state.actions, [['opened', RT, SID]])
    for (const id of ['', 'agent-a:unknown', 'other:s1']) {
      assert.equal((await reader.request('workspace/session/opened', { id })).ok, false)
    }
    assert.equal(d.state.actions.length, 1)
    reader.close()
    const runner = await d.pair(['run'])
    assert.equal((await runner.request('workspace/session/opened', { id: KEY })).error.code, 'tierNotGranted')
    assert.equal(d.state.actions.length, 1)
    runner.close()
  } finally { await d.done() }
})

test('session paging needs Read and session start, send and stop each need Run', async () => {
  const d = await door()
  try {
    const reader = await d.pair(['read'])
    for (const [method, params] of [
      ['workspace/team/start', { goal: 'Check notes', project: 'acme-api', flow: 'plan' }], ['workspace/session/start', { text: 'Hello' }], ['workspace/session/send', { id: KEY, text: 'Hello' }], ['workspace/session/continueInCopy', { id: KEY, text: 'Hello', key: 'copy-key-1' }], ['workspace/stop', { id: KEY }],
    ] as const) assert.equal((await reader.request(method, params)).error.code, 'tierNotGranted', method)
    reader.close()
    const runner = await d.pair(['run'])
    assert.equal((await runner.request('workspace/sessions/list', {})).error.code, 'tierNotGranted')
    runner.close()
  } finally { await d.done() }
})

test('session controls reject invalid text, hidden defaults, unbounded pages and invalid targets at the encrypted boundary', async () => {
  const d = await door()
  try {
    const phone = await d.pair()
    for (const [method, params] of [
      ['workspace/sessions/list', { limit: 0 }], ['workspace/sessions/list', { limit: 101 }], ['workspace/sessions/list', { limit: 1.5 }],
      ['workspace/sessions/list', { cursor: '' }], ['workspace/sessions/list', { archived: 'yes' }],
      ['workspace/session/start', { text: '' }], ['workspace/session/start', { text: ' \n ' }], ['workspace/session/start', { text: 'x'.repeat(32_001) }],
      ['workspace/session/start', { text: 'Hello', project: '' }], ['workspace/session/start', { text: 'Hello', permissions: 'always' }],
      ['workspace/session/send', { id: KEY, text: 'Hello', effort: 'high' }],
      ['workspace/session/continueInCopy', { id: KEY, text: 'Hello' }],
      ['workspace/session/continueInCopy', { id: KEY, text: 'Hello', key: 'copy-key-1', permissions: {} }],
      ['workspace/session/send', { id: KEY, text: ' ' }], ['workspace/session/send', { id: '', text: 'Hello' }],
      ['workspace/session/rename', { id: KEY, title: ' ' }], ['workspace/session/rename', { id: KEY, title: 'a'.repeat(201) }],
      ['workspace/session/rename', { id: KEY, title: 'Title', extra: true }],
      ['workspace/session/archive', { id: KEY, archived: true, extra: true }],
      ['workspace/session/pin', { id: KEY, pinned: true, extra: true }], ['workspace/session/delete', { id: KEY, extra: true }],
      ['workspace/session/delete', { id: '' }],
      ['workspace/stop', {}], ['workspace/stop', { id: '' }],
    ] as const) assert.equal((await phone.request(method, params)).error.code, 'badRequest', `${method} ${JSON.stringify(params).slice(0, 100)}`)
    phone.close()
  } finally { await d.done() }
})

test('the phone surface carries workspace controls at the tiers a phone needs, and the topic at read', () => {
  assert.equal(PHONE_POLICY.methods['workspace/read'], 'read')
  assert.equal(PHONE_POLICY.methods['workspace/thread/read'], 'read')
  assert.equal(PHONE_POLICY.methods['workspace/session/changes'], 'read')
  assert.equal(PHONE_POLICY.methods['workspace/thread/photos'], 'read')
  assert.equal(PHONE_POLICY.methods['workspace/approval/decide'], 'answer')
  assert.equal(PHONE_POLICY.methods['workspace/team/start'], 'run')
  assert.equal(PHONE_POLICY.methods['workspace/team/wrap'], 'run')
  assert.equal(PHONE_POLICY.methods['workspace/session/queue'], 'run')
  assert.equal(PHONE_POLICY.methods['workspace/session/model'], 'run')
  assert.equal(PHONE_POLICY.topics.workspace, 'read')
  assert.deepEqual(Object.keys(PHONE_POLICY.methods).filter(name => name.startsWith('workspace/')).sort(), ['workspace/agent/models', 'workspace/approval/decide', 'workspace/question/answer', 'workspace/read', 'workspace/session/archive', 'workspace/session/changes', 'workspace/session/continueInCopy', 'workspace/session/delete', 'workspace/session/model', 'workspace/session/opened', 'workspace/session/option', 'workspace/session/pin', 'workspace/session/queue', 'workspace/session/rename', 'workspace/session/send', 'workspace/session/start', 'workspace/session/steer', 'workspace/session/task/stop', 'workspace/session/tasks', 'workspace/session/unread', 'workspace/sessions/list', 'workspace/stop', 'workspace/team/changes', 'workspace/team/check/preview', 'workspace/team/check/retry', 'workspace/team/findings', 'workspace/team/findings/decide', 'workspace/team/flows', 'workspace/team/preview', 'workspace/team/receipt', 'workspace/team/run/read', 'workspace/team/start', 'workspace/team/stop', 'workspace/team/wrap', 'workspace/thread/photos', 'workspace/thread/read'])
})

test('sent photos require a readable session and a visible message, never a URL or a file', async () => {
  const jpeg = '/9j/AA=='
  const d = await door(false, false, { ...conversation, turns: [{ ...conversation.turns[0]!, items: [
    { id: itemId('first'), type: 'userMessage', content: [{ type: 'image', name: 'Photo 1', url: 'data:image/jpeg;base64,' + jpeg }] },
    { id: itemId('second'), type: 'userMessage', content: [{ type: 'image', name: 'Photo 1', url: 'https://example.com/file' }] },
    { id: itemId('third'), type: 'userMessage', content: [{ type: 'localImage', path: '/tmp/Photo 1' }] },
    { id: itemId('fourth'), type: 'userMessage', content: [{ type: 'image', name: 'Photo 1', url: 'data:image/jpeg;base64,/9j/' + 'A'.repeat(560_000) }] },
  ] }] })
  try {
    const phone = await d.pair(['read'])
    const thread = await phone.request('workspace/thread/read', { id: KEY })
    assert.ok(!JSON.stringify(thread.result).includes(jpeg))
    const photos = (row: string) => phone.request('workspace/thread/photos', { id: KEY, row })
    const [one, two, three, four] = thread.result.turns
    for (const row of ['', 'a'.repeat(101), 3]) {
      assert.equal((await phone.request('workspace/thread/photos', { id: KEY, row })).error.code, 'badRequest')
    }
    assert.deepEqual((await photos(one.id)).result, { images: [jpeg] })
    for (const row of [two.id, three.id, four.id, 'other']) assert.deepEqual((await photos(row)).result, { images: [] })
    d.state.own = false
    assert.equal((await photos(one.id)).ok, false)
    phone.close()
  } finally { await d.done() }
})

test('a phone that may read gets the snapshot and a conversation, and both scrub machine paths, addresses and output tokens', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    const snapshot = await phone.request('workspace/read', {})
    assert.equal(snapshot.ok, true, JSON.stringify(snapshot))
    assert.equal(snapshot.result.deskName, 'Studio Mac')
    assert.equal(d.state.freshReads, 0)
    assert.equal((await phone.request('workspace/read', { refreshUsage: true })).ok, true)
    assert.equal(d.state.freshReads, 1)
    assert.deepEqual(snapshot.result.items.map((item: any) => item.id), [KEY])
    assert.deepEqual(snapshot.result.capabilities, { startSession: true, startTeam: false, reply: true, stop: true, delete: false, rename: true, archive: true, pin: true, chooseModel: false, chooseAgent: false, choosePermissions: true, changeModel: true, attach: false, undo: false, decide: true, denyWithReason: true, questionOptions: true, cancelWithReason: true, queue: true, changes: true, searchContent: true, agentModels: true,
      // A desk that keeps no keys and reads no Team's Run says so: only the two that need neither are offered.
      steer: false, queueNow: false, tasks: true, markUnread: true, findings: false, checkRetry: false, leadSteer: false })
    const thread = await phone.request('workspace/thread/read', { id: KEY })
    assert.equal(thread.ok, true, JSON.stringify(thread))
    assert.equal(thread.result.status, 'asksYou')
    assert.deepEqual(thread.result.agent, { name: 'Agent A', model: 'One' }, 'the model the session is on, by its own name')
    assert.deepEqual(thread.result.turns.map((turn: any) => turn.type), ['you', 'work', 'agent', 'approval'])
    const ask = thread.result.turns.at(-1)
    assert.notEqual(ask.id, 'ap-1')
    assert.deepEqual([ask.state, ask.highRisk, ask.command, ask.sessionGrant !== undefined], ['pending', false, 'pnpm test', true])
    for (const [name, reply] of Object.entries({ snapshot, thread })) assert.deepEqual(leaks(reply.result), [], name)
    phone.close()
  } finally { await d.done() }
})

test('a phone without the read tier cannot read, and one without the answer tier cannot decide', async () => {
  const d = await door()
  try {
    const runOnly = await d.pair(['run'])
    for (const [method, params] of [['workspace/read', {}], ['workspace/thread/read', { id: KEY }], ['workspace/thread/photos', { id: KEY, row: 'hidden' }]] as const) {
      const reply = await runOnly.request(method, params)
      assert.equal(reply.error.code, 'tierNotGranted', method)
    }
    const answers = await runOnly.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true })
    assert.equal(answers.error.code, 'tierNotGranted', 'run is not answer')
    runOnly.close()

    const reader = await d.pair(['read'])
    const decide = await reader.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true })
    assert.equal(decide.error.code, 'tierNotGranted', 'read is not answer')
    reader.close()
    assert.deepEqual(d.state.responded, [], 'a refused phone answered nothing')
    assert.equal(d.state.pending.length, 1)
  } finally { await d.done() }
})

test('the window’s other workspace methods, and the actions a phone cannot take yet, stay off the phone surface', async () => {
  const d = await door()
  try {
    const phone = await d.pair()
    for (const method of ['workspace/recent', 'workspace/open', 'workspace/pick', 'workspace/forget', 'workspace/reveal', 'workspace/files', 'workspace/browse', 'workspace/readFile', 'workspace/stat',
      'workspace/delete', 'workspace/undo', 'phone/sessions/list-all']) {
      const reply = await phone.request(method, {})
      assert.equal(reply.error.code, 'notOnPhoneSurface', method)
    }
    phone.close()
  } finally { await d.done() }
})

test('bad params are refused before any work, and a conversation that is not the person’s is refused without saying more', async () => {
  const d = await door()
  try {
    const phone = await d.pair()
    for (const [method, params] of [
      ['workspace/read', { id: 'x' }], ['workspace/read', { refreshUsage: 'yes' }], ['workspace/thread/read', {}], ['workspace/thread/read', { id: 7 }],
      ['workspace/approval/decide', { id: 'ap-1', session: KEY }], ['workspace/approval/decide', { id: 'ap-1', session: KEY, allow: 'yes' }],
      ['workspace/session/queue', { id: KEY }], ['workspace/session/queue', { id: KEY, action: 'send' }], ['workspace/session/queue', { id: KEY, action: 'continue', reply: 'q-1' }],
      ['workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, scope: 'forever' }], ['workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, notice: '' }], ['workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, notice: 'x'.repeat(65) }], ['workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, notice: 7 }], ['workspace/approval/decide', { id: 1, session: KEY, allow: true }],
    ] as const) {
      const reply = await phone.request(method, params)
      assert.equal(reply.error.code, 'badRequest', `${method} ${JSON.stringify(params)}`)
    }
    assert.equal(d.state.builds, 0, 'no work was done for a bad request')
    for (const id of ['agent-a:other', 'agent-b:s1', 'nope', ':']) {
      const reply = await phone.request('workspace/thread/read', { id })
      assert.equal(reply.error.code, 'methodFailed', id)
      assert.equal(reply.error.message, 'That is not a session this desk can show.')
    }
    phone.close()
  } finally { await d.done() }
})

test('a Team seat’s conversation takes replies at Run and approval decisions once', async () => {
  const d = await door()
  try {
    d.state.own = false
    d.state.seat = true
    const reader = await d.pair(['read', 'answer'])
    assert.equal((await reader.request('workspace/session/send', { id: KEY, text: 'hello' })).error.code, 'tierNotGranted')
    reader.close()
    const phone = await d.pair(['read', 'answer', 'run'])
    const thread = await phone.request('workspace/thread/read', { id: KEY })
    assert.equal(thread.ok, true, JSON.stringify(thread))
    assert.equal(thread.result.teamSeat, true)
    assert.equal(thread.result.seatReplies, true)
    assert.equal(thread.result.permissions, undefined, 'a seat runs under its standing order: the phone changes none of it')
    const send = await phone.request('workspace/session/send', { id: KEY, text: 'hello' })
    assert.deepEqual(send.result, {})
    const stop = await phone.request('workspace/stop', { id: KEY })
    assert.equal(stop.error.message, 'That is not a session this desk can show.')
    const wide = await phone.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, scope: 'session' })
    assert.match(wide.error.message, /allow a Team seat only once/)
    assert.deepEqual(d.state.responded, [])
    const once = await phone.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true })
    assert.equal(once.ok, true, JSON.stringify(once))
    assert.equal(d.state.responded.length, 1)
    assert.deepEqual(d.state.actions.filter(one => one[0] !== 'opened'), [['send', { runtime: RT, sessionId: SID, input: [{ type: 'text', text: 'hello' }] }]])

    d.state.seat = false
    const gone = await phone.request('workspace/thread/read', { id: KEY })
    assert.equal(gone.error.message, 'That is not a session this desk can show.', 'a seat whose Team is gone is not reachable')
    phone.close()
  } finally { await d.done() }
})

test('a phone decides once or for the session through the window’s own answer, and a repeat is refused', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['answer'])
    const wide = await phone.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: false, scope: 'session' })
    assert.equal(wide.error.code, 'methodFailed')
    assert.match(wide.error.message, /Only an allow can last/)
    const unknown = await phone.request('workspace/approval/decide', { id: 'ap-9', session: KEY, allow: true })
    assert.match(unknown.error.message, /not waiting any more/)
    assert.deepEqual(d.state.responded, [])

    const done = await phone.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true, scope: 'session' })
    assert.equal(done.ok, true, JSON.stringify(done))
    assert.deepEqual(done.result, {})
    assert.deepEqual((d.state.responded as any[]).map(one => [one.approvalId, one.decision]), [['ap-1', { type: 'option', optionId: 'always-tool' }]])
    const again = await phone.request('workspace/approval/decide', { id: 'ap-1', session: KEY, allow: true })
    assert.match(again.error.message, /not waiting any more/)
    phone.close()
  } finally { await d.done() }
})

test('the phone wire delivers a 4,000-character command whole and takes Allow once', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read', 'answer'])
    const approval = asked()
    assert.ok(approval.type === 'command')
    const command = `echo "${'check this line\n'.padEnd(3_989, 'a b ')}done"`
    assert.equal(command.length, 4_000)
    d.state.pending = [{ ...approval, command }]
    const { result } = await phone.request('workspace/thread/read', { id: KEY })
    const shown = result.turns.find((turn: { type: string }) => turn.type === 'approval')
    assert.equal(shown.command, command)
    assert.equal(shown.allowAtDesk, undefined)
    const decision = await phone.request('workspace/approval/decide', { id: shown.id, session: KEY, allow: true, scope: 'once' })
    assert.deepEqual(decision.result, {})
    assert.equal(d.state.responded[0]?.decision.optionId, 'allow')
    phone.close()
  } finally { await d.done() }
})

test('a listening phone gets the snapshot when the work changes, once for a change, and never for what did not', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'goal/changed', params: {} })
    const first = await phone.next(isSnapshot)
    assert.equal(first.data.items[0].title, 'Fix the importer')
    assert.equal(first.data.deskName, 'Studio Mac')
    assert.deepEqual(leaks(first.data), [])

    // The same work again is not news, and a burst of changes is one snapshot.
    d.emit({ method: 'seat/activity', params: {} })
    d.emit({ method: 'event', params: { event: { type: 'turn/completed' } } })
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 0, 'an identical snapshot is not sent twice')

    d.state.title = 'Fix the importer and its tests'
    d.emit({ method: 'event', params: { event: { type: 'session/title' } } })
    d.emit({ method: 'team/changed', params: {} })
    const changed = await phone.next(isSnapshot)
    assert.equal(changed.data.items[0].title, 'Fix the importer and its tests')
    assert.ok(changed.seq > first.seq)
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 0, 'a burst is one snapshot')

    // Spend arrives many times a second and changes nothing the snapshot shows between scans.
    const builds = d.state.builds
    d.emit({ method: 'event', params: { event: { type: 'usage/updated' } } })
    await d.settle()
    assert.equal(d.state.builds, builds)
    phone.close()
  } finally { await d.done() }
})

test('with no phone that may read listening, a change builds nothing and a phone without read gets no snapshot', async () => {
  const d = await door()
  try {
    d.emit({ method: 'goal/changed', params: {} })
    await d.settle()
    assert.equal(d.state.builds, 0, 'nobody is listening')

    const runOnly = await d.pair(['run', 'answer'])
    d.emit({ method: 'goal/changed', params: {} })
    await d.settle()
    assert.equal(d.state.builds, 0, 'a phone that cannot read is not listening')
    assert.equal(runOnly.inbox.filter(isSnapshot).length, 0)
    runOnly.close()
  } finally { await d.done() }
})

test('chat holder changes invalidate phone threads even when the bounded snapshot is identical', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    d.emit({ method: 'goal/changed', params: {} })
    await phone.next(isSnapshot)
    d.emit({ method: 'lead/chats/controlChanged', params: { project: '/w', chats: [{ id: KEY, holder: 'person', sent: [] }] } })
    await d.settle()
    assert.equal(phone.inbox.filter(isSnapshot).length, 1, 'a change beyond the snapshot still tells the phone to refresh')
    phone.close()
  } finally { await d.done() }
})


test('encrypted phone starts honour a listed model and effort and return a problem for an unknown model', async () => {
  const d = await door(true)
  try {
    const phone = await d.pair()
    const snapshot = await phone.request('workspace/read', {})
    assert.equal(snapshot.result.capabilities.chooseModel, true)
    assert.equal(snapshot.result.models[0].name, 'Model One')
    const unknown = await phone.request('workspace/session/start', { text: 'Hello', model: 'unknown' })
    assert.equal(unknown.ok, true)
    assert.equal(unknown.result.id, '')
    assert.match(unknown.result.problem, /model.*available/i)
    assert.equal(d.state.actions.length, 0)
    const started = await phone.request('workspace/session/start', { text: 'Hello', model: 'one', effort: 'extra' })
    assert.deepEqual(started.result, { id: KEY })
    assert.deepEqual(d.state.actions[0]![1].options.options, { model: 'one', effort: 'xhigh' })
    phone.close()
  } finally { await d.done() }
})

for (const canDelete of [false, true]) test(`phone wire advertises ready-agent delete: ${canDelete}`, async () => {
  const d = await door(false, canDelete)
  try {
    const phone = await d.pair(['read'])
    assert.equal((await phone.request('workspace/read', {})).result.capabilities.delete, canDelete)
    phone.close()
  } finally { await d.done() }
})

test('a paired phone ignores extra thread-read fields, opts into optional form fields and can decline a form', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read', 'answer'])
    d.state.pending = [{
      id: approvalId('form'), sessionId: SID, requestedAt: 1, type: 'userInput', tool: 'question', canDecline: true,
      questions: [{ id: 'note', question: 'Any notes?', multiSelect: false, text: true, optional: true, options: [] }],
    }]
    const snapshot = await phone.request('workspace/read', {})
    assert.equal(snapshot.result.capabilities.questionOptions, true)
    const legacy = await phone.request('workspace/thread/read', { id: KEY, futureReadField: true })
    assert.equal(legacy.ok, true)
    const oldCard = legacy.result.questions[0]
    assert.deepEqual(Object.keys(oldCard).sort(), ['id', 'questions'])
    assert.equal(Object.hasOwn(oldCard.questions[0], 'optional'), false)
    const opted = await phone.request('workspace/thread/read', { id: KEY, questionOptions: true })
    assert.equal(opted.ok, true)
    const card = opted.result.questions[0]
    assert.equal(card.id, oldCard.id)
    assert.equal(card.canDecline, true)
    assert.equal(card.questions[0].optional, true)
    const params = { id: card.id, session: KEY, answers: [], decline: true }
    assert.equal((await phone.request('workspace/question/answer', { ...params, allow: true })).ok, false)
    assert.equal((await phone.request('workspace/question/answer', params)).ok, true)
    assert.deepEqual(d.state.responded[0].decision, { type: 'answers', answers: {} })
    phone.close()
  } finally { await d.done() }
})

test('a phone echoes an approval alias and the desk answers the original pending request', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read', 'answer'])
    const result = await phone.request('workspace/thread/read', { id: KEY })
    const ask = result.result.turns.find((turn: any) => turn.type === 'approval')
    assert.notEqual(ask.id, 'ap-1')
    const answered = await phone.request('workspace/approval/decide', { id: ask.id, session: KEY, allow: true })
    assert.equal(answered.ok, true, JSON.stringify(answered))
    assert.equal(d.state.responded[0].approvalId, 'ap-1')
    const receipt = await phone.request('workspace/thread/read', { id: KEY })
    assert.equal(receipt.result.turns.find((turn: any) => turn.type === 'approval').id, ask.id)
    phone.close()
  } finally { await d.done() }
})

test('a phone cannot use an ambiguous alias or a foreign session to answer an approval', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read', 'answer'])
    const first = await phone.request('workspace/thread/read', { id: KEY })
    const alias = first.result.turns.find((turn: any) => turn.type === 'approval').id
    d.state.pending.push({ ...asked(), id: approvalId(alias) })
    const ambiguous = await phone.request('workspace/approval/decide', { id: alias, session: KEY, allow: true })
    assert.equal(ambiguous.ok, false)
    assert.match(ambiguous.error.message, /ambiguous/)
    const foreign = await phone.request('workspace/approval/decide', { id: alias, session: `${RT}:foreign`, allow: true })
    assert.equal(foreign.ok, false)
    assert.deepEqual(d.state.responded, [])
    phone.close()
  } finally { await d.done() }
})

test('a session’s thread lists only the permission choices a phone may make: the current one and the more careful ones', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read'])
    const permissions = async () => (await phone.request('workspace/thread/read', { id: KEY })).result.permissions
    // The reviewer is already You, the most careful: listed with that one choice, so the phone can say so.
    assert.deepEqual(await permissions(), [
      { id: 'permissions', name: 'Permissions', value: ':workspace', choices: [
        { value: ':read-only', name: 'Read only', description: 'Can read the project but not change it.' },
        { value: ':workspace', name: 'Workspace write' },
      ] },
      { id: 'approvals', name: 'Approvals', value: 'on-request', choices: [{ value: 'untrusted', name: 'Ask for everything' }, { value: 'on-request', name: 'Agent decides' }] },
      { id: 'approvalsReviewer', name: 'Reviewed by', value: 'user', choices: [{ value: 'user', name: 'You' }] },
    ])
    // Once the phone has made approvals ask for everything, the control stays listed, on its one choice.
    d.state.values['approvals'] = 'untrusted'
    assert.deepEqual((await permissions())[1], { id: 'approvals', name: 'Approvals', value: 'untrusted', choices: [{ value: 'untrusted', name: 'Ask for everything' }] })
    // From full access, the current value stays marked risky; the wider choices are never listed.
    d.state.values['permissions'] = ':danger-full-access'
    d.state.values['approvals'] = 'untrusted'
    assert.deepEqual(await permissions(), [
      { id: 'permissions', name: 'Permissions', value: ':danger-full-access', choices: [
        { value: ':read-only', name: 'Read only', description: 'Can read the project but not change it.' },
        { value: ':workspace', name: 'Workspace write' },
        { value: ':danger-full-access', name: 'Full access', description: 'No sandbox. Use with care.', risky: true },
      ] },
      { id: 'approvals', name: 'Approvals', value: 'untrusted', choices: [{ value: 'untrusted', name: 'Ask for everything' }] },
      { id: 'approvalsReviewer', name: 'Reviewed by', value: 'user', choices: [{ value: 'user', name: 'You' }] },
    ])
    // While a reviewer answers in the person's place, only the reviewer can move, back to You; the frozen controls are
    // still shown, on their current value alone.
    d.state.values['approvalsReviewer'] = 'guardian_subagent'
    assert.deepEqual((await permissions()).map((one: any) => [one.id, one.choices.map((choice: any) => choice.value)]),
      [['permissions', [':danger-full-access']], ['approvals', ['untrusted']], ['approvalsReviewer', ['user', 'guardian_subagent']]])
    // An unranked current value is never listed.
    d.state.values['approvals'] = 'on-failure'
    d.state.values['approvalsReviewer'] = 'user'
    assert.deepEqual((await permissions()).map((one: any) => one.id), ['permissions', 'approvalsReviewer'])
    // A conversation the Lead holds lists none.
    d.state.leadHolds = true
    assert.equal(await permissions(), undefined)
    phone.close()
  } finally { await d.done() }
})

test('only a Run phone changes a session’s permissions, and a Read or Answer phone is refused before anything is read', async () => {
  const d = await door()
  try {
    for (const tiers of [['read'], ['answer'], ['read', 'answer']] as const) {
      const phone = await d.pair(tiers)
      const reply = await phone.request('workspace/session/option', { id: KEY, optionId: 'approvals', value: 'untrusted' })
      assert.equal(reply.error.code, 'tierNotGranted', tiers.join('+'))
      phone.close()
    }
    assert.deepEqual(d.state.actions, [])
    const phone = await d.pair(['run'])
    for (const params of [{ id: KEY, optionId: 'approvals' }, { id: KEY, optionId: 'approvals', value: true }, { id: KEY, optionId: '', value: 'untrusted' },
      { id: KEY, optionId: 'approvals', value: 'untrusted', extra: 1 }]) {
      assert.equal((await phone.request('workspace/session/option', params)).error.code, 'badRequest', JSON.stringify(params))
    }
    phone.close()
  } finally { await d.done() }
})

test('a phone can make a session ask more, through the desk’s own option change, and never let it do more without asking', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['run'])
    const set = (optionId: string, value: string) => phone.request('workspace/session/option', { id: KEY, optionId, value })
    // Not a permission control, or not one the session has.
    for (const [optionId, value] of [['model', 'two'], ['nope', 'x']] as const) {
      assert.match((await set(optionId, value)).error.message, /cannot be changed from a phone/, optionId)
    }
    // Anything wider than now, unranked or unknown is the desk's to choose.
    for (const [optionId, value] of [['permissions', ':danger-full-access'], ['approvals', 'never'], ['approvalsReviewer', 'guardian_subagent'],
      ['approvals', 'on-failure'], ['approvals', 'sometimes'], ['permissions', 'ci']] as const) {
      assert.match((await set(optionId, value)).error.message, /can only be made more careful/, value)
    }
    assert.deepEqual(d.state.actions, [], 'nothing refused reached the desk')

    assert.deepEqual((await set('approvals', 'untrusted')).result, {})
    assert.deepEqual((await set('permissions', ':read-only')).result, {})
    assert.deepEqual((await set('permissions', ':read-only')).result, {}, 'the value it already has is not sent again')
    assert.deepEqual(d.state.actions, [
      ['option', { runtime: RT, sessionId: SID, optionId: 'approvals', value: 'untrusted' }],
      ['option', { runtime: RT, sessionId: SID, optionId: 'permissions', value: ':read-only' }],
    ])
    // Back from a stricter level is allowed too, as long as it is not risky.
    d.state.values['permissions'] = ':danger-full-access'
    assert.deepEqual((await set('permissions', ':workspace')).result, {}, 'lowering from full access is always allowed')
    const thread = await (await d.pair(['read'])).request('workspace/thread/read', { id: KEY })
    // Approvals, now asking for everything, and the reviewer stay listed on their one choice.
    assert.deepEqual(thread.result.permissions.map((one: any) => [one.id, one.value, one.choices.length]),
      [['permissions', ':workspace', 2], ['approvals', 'untrusted', 1], ['approvalsReviewer', 'user', 1]])
    // Once more careful, never back: read only → workspace and ask for everything → agent decides are refused.
    d.state.values['permissions'] = ':read-only'
    assert.match((await set('permissions', ':workspace')).error.message, /can only be made more careful/)
    assert.match((await set('approvals', 'on-request')).error.message, /can only be made more careful/)
    phone.close()
  } finally { await d.done() }
})

test('while a reviewer agent answers for the person, a phone moves only the reviewer, back to the person', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['run'])
    const set = (optionId: string, value: string) => phone.request('workspace/session/option', { id: KEY, optionId, value })
    d.state.values['approvals'] = 'never'
    d.state.values['approvalsReviewer'] = 'guardian_subagent'
    // Asking more would put more to the reviewer, not to the person.
    assert.match((await set('approvals', 'on-request')).error.message, /only be changed on the desk/)
    assert.match((await set('permissions', ':read-only')).error.message, /only be changed on the desk/)
    assert.deepEqual(d.state.actions, [])
    assert.deepEqual((await set('approvalsReviewer', 'user')).result, {})
    assert.deepEqual(d.state.actions, [['option', { runtime: RT, sessionId: SID, optionId: 'approvalsReviewer', value: 'user' }]])
    phone.close()
  } finally { await d.done() }
})

test('a conversation the Lead holds is not the phone’s to change', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['run'])
    d.state.leadHolds = true
    const reply = await phone.request('workspace/session/option', { id: KEY, optionId: 'approvals', value: 'untrusted' })
    assert.match(reply.error.message, /The Lead is managing this conversation/)
    assert.deepEqual(d.state.actions, [])
    phone.close()
  } finally { await d.done() }
})

test('a Team’s session is not the phone’s to change, and the desk’s own refusal for a seat comes back as it is', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['run'])
    d.state.setRefusal = HOST_APPROVALS_CEILING_REFUSAL
    const seat = await phone.request('workspace/session/option', { id: KEY, optionId: 'approvals', value: 'untrusted' })
    assert.equal(seat.error.message, HOST_APPROVALS_CEILING_REFUSAL)
    // A Team's session is not one of the person's own: refused as any other session the phone cannot show.
    d.state.setRefusal = null
    d.state.own = false
    const team = await phone.request('workspace/session/option', { id: KEY, optionId: 'approvals', value: 'untrusted' })
    assert.equal(team.error.message, 'That is not a session this desk can show.')
    assert.deepEqual(d.state.actions, [])
    phone.close()
  } finally { await d.done() }
})

test('a phone changes a session’s model where its thread offers one, through the desk’s own option change', async () => {
  const d = await door()
  try {
    for (const tiers of [['read'], ['answer'], ['read', 'answer']] as const) {
      const phone = await d.pair(tiers)
      assert.equal((await phone.request('workspace/session/model', { id: KEY, model: 'two' })).error.code, 'tierNotGranted', tiers.join('+'))
      phone.close()
    }
    const phone = await d.pair(['read', 'run'])
    for (const params of [{ id: KEY }, { id: KEY, model: '' }, { id: KEY, effort: 'most' }, { id: KEY, model: 7 }, { model: 'two' }, { id: KEY, model: 'two', permissions: {} }]) {
      assert.equal((await phone.request('workspace/session/model', params)).error.code, 'badRequest', JSON.stringify(params))
    }
    const thread = async () => (await phone.request('workspace/thread/read', { id: KEY })).result
    assert.deepEqual((await thread()).model, { value: 'one', models: [{ id: 'one', name: 'One', hint: '', efforts: [], fast: false }, { id: 'two', name: 'Two', hint: '', efforts: [], fast: false }] })
    assert.deepEqual((await phone.request('workspace/session/model', { id: KEY, model: 'two' })).result, {})
    assert.deepEqual((await phone.request('workspace/session/model', { id: KEY, model: 'two' })).result, {}, 'pressed twice')
    assert.deepEqual(d.state.actions, [['option', { runtime: RT, sessionId: SID, optionId: 'model', value: 'two' }]])
    assert.deepEqual([(await thread()).model.value, (await thread()).agent.model], ['two', 'Two'])
    // What the desk says of the session is what the phone hears.
    d.state.setRefusal = 'This conversation is being switched. Wait for it.'
    assert.equal((await phone.request('workspace/session/model', { id: KEY, model: 'one' })).error.message, 'This conversation is being switched. Wait for it.')
    d.state.setRefusal = null
    phone.close()
  } finally { await d.done() }
})

test('a session the Lead holds and a Team’s seat offer no model, and refuse one', async () => {
  const d = await door()
  try {
    const phone = await d.pair(['read', 'run'])
    const model = async () => (await phone.request('workspace/thread/read', { id: KEY })).result.model
    const refused = async () => (await phone.request('workspace/session/model', { id: KEY, model: 'two' })).error.message
    d.state.leadHolds = true
    assert.equal(await model(), undefined)
    assert.match(await refused(), /The Lead is managing this conversation/)
    d.state.leadHolds = false
    d.state.seat = true
    assert.equal(await model(), undefined)
    assert.match(await refused(), /on the desk/)
    d.state.own = false
    assert.equal(await refused(), 'That is not a session this desk can show.')
    assert.deepEqual(d.state.actions, [])
    phone.close()
  } finally { await d.done() }
})
