import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { approvalId, runtimeId, sessionId, type Approval, type ConfigOption } from '@harnessdesk/protocol'
import { browserDeskResult, browserDeskSnapshot, browserRefusal } from '../src/browser-desk.js'
import { NOT_SETTLED, PhoneActs } from '../src/phone-acts.js'
import { PhoneWork, phoneSessionValues, phoneStartDefaults, type PhoneWorkPorts } from '../src/phone-work.js'

/*
 * What a browser starts and sends happens once for its key and only while the person lets it: the key's own rule, what
 * an answer that was lost comes to, a grant taken back while the desk was still getting ready, and the file of keys.
 */

const RT = runtimeId('agent-a')
const S1 = sessionId('s1')
const SESSION = `${RT}:${S1}`
const NEW = `${RT}:new-1`
const key = (n: number) => `0b9d4c1e-3a7f-4e2b-8c55-${String(n).padStart(12, '0')}`
const BROWSER = { device: { id: 'phone:browser-1', label: 'Jane’s browser' }, phone: 'browser-1' }
const PHONE = { device: { id: 'phone:phone-1', label: 'Jane’s phone' }, phone: 'phone-1' }
const GONE = /no longer allowed/

const scratch = async (t: TestContext): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-browser-once-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const approval: Approval = {
  id: approvalId('ap-1'), sessionId: S1, requestedAt: 1, type: 'command', command: 'pnpm test', cwd: '/home/dev/acme-app', actions: [],
  options: [{ id: 'allow', label: 'Yes', intent: 'approve' }, { id: 'deny', label: 'No', intent: 'deny' }],
}

const rig = async (t: TestContext, over: Partial<PhoneWorkPorts> = {}) => {
  const dir = await scratch(t)
  const state = {
    /** Whether the browser may still start work; what happens while the desk gets a thing ready. */
    may: true, meanwhile: () => {},
    problem: undefined as string | undefined, running: true, pending: [approval] as Approval[],
    /** When a session's creation fails: before anything is made, or once it may have been. */
    createFails: null as 'before' | 'after' | null, created: 0,
    sent: [] as string[], steered: [] as string[], denied: 0,
  }
  const ports: PhoneWorkPorts = {
    workspace: { workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    deskName: () => 'Studio', home: '/home/dev', seatName: () => 'Agent A',
    acts: new PhoneActs(join(dir, 'phone-acts.json')),
    deviceKind: device => device === 'browser-1' ? 'browser' : 'phone',
    heldDevice: device => device === 'browser-1' ? () => { if (!state.may) throw Object.assign(new Error('This browser is no longer allowed to start work on this computer.'), { wireCode: 'tierNotGranted' }) } : undefined,
    agentProblem: () => state.problem,
    isOwn: (_runtime, id) => id === S1, summary: () => null, read: async () => { throw new Error('not read here') },
    live: () => ({ running: state.running, pending: state.pending, cwd: '/home/dev/acme-app' }),
    respond: async () => { state.denied++; state.pending = []; state.meanwhile() },
    defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => ['/home/dev/acme-app'], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}), interrupt: async () => {},
    create: async (_params, began) => {
      state.meanwhile()
      if (state.createFails === 'before') throw new Error('the folder is not there')
      began?.()
      state.created++
      if (state.createFails === 'after') throw new Error('the link to the agent dropped')
      return { id: 'new-1' } as never
    },
    send: async ({ input }, _admit, began) => { began?.(); state.sent.push((input[0] as { text: string }).text) },
    queue: async ({ input }, _admit, began) => { state.meanwhile(); began?.(); state.sent.push((input[0] as { text: string }).text); return { queuedId: null, sent: true } },
    steers: () => true,
    steerTurn: async ({ text }, began) => { state.meanwhile(); began?.(); state.steered.push(text); return 'added' as const },
    hasSecret: () => false, now: () => 1_000,
    ...over,
  }
  return { work: new PhoneWork(ports), state, dir }
}

test('a start that was refused before anything was made frees its key, and says so with a code', async t => {
  const { work, state } = await rig(t)
  const start = (n: number) => work.sessionStart({ text: 'Fix the importer', key: key(n), ...BROWSER })
  state.problem = 'Sign in on the computer.'
  assert.deepEqual(await start(1), { id: '', problem: 'Sign in on the computer.', code: 'failed' })
  state.problem = undefined
  assert.deepEqual(await start(1), { id: NEW }, 'signed in, the same request goes')
  assert.deepEqual(await start(1), { id: NEW })
  assert.equal(state.created, 1)
  // A failure from before anything was made frees it too.
  state.createFails = 'before'
  await assert.rejects(start(2), /not there/)
  state.createFails = null
  assert.deepEqual(await start(2), { id: NEW })
})

test('a start that may have made its session keeps its key and never makes a second one', async t => {
  const { work, state } = await rig(t)
  const start = () => work.sessionStart({ text: 'Fix the importer', key: key(1), ...BROWSER })
  state.createFails = 'after'
  assert.deepEqual(await start(), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  state.createFails = null
  assert.deepEqual(await start(), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  assert.equal(state.created, 1)
})

test('what a browser may do is asked again right before a session is made, its first message, a message and words for a turn', async t => {
  const { work, state } = await rig(t)
  const lost = () => { state.may = false }
  state.meanwhile = lost
  await assert.rejects(work.sessionStart({ text: 'Fix the importer', key: key(1), ...BROWSER }), GONE)
  assert.equal(state.created, 0)
  // Taken back once the session is there: it stays, and nothing is said in it.
  state.may = true
  state.meanwhile = () => {}
  const { work: late, state: held } = await rig(t, { create: async (_params, began) => { began?.(); held.created++; held.may = false; return { id: 'new-1' } as never } })
  assert.match((await late.sessionStart({ text: 'Fix the importer', key: key(1), ...BROWSER })).problem!, /first message did not start/)
  assert.deepEqual([held.created, held.sent], [1, []])
  state.meanwhile = lost
  await assert.rejects(work.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(2), ...BROWSER }), GONE)
  state.may = true
  await assert.rejects(work.sessionSteer({ id: SESSION, text: 'Tests first', key: key(3), ...BROWSER }), GONE)
  assert.deepEqual([state.sent, state.steered], [[], []])
  // Nothing was done, so each key is free once the browser may again.
  state.meanwhile = () => {}
  state.may = true
  assert.deepEqual(await work.sessionSteer({ id: SESSION, text: 'Tests first', key: key(3), ...BROWSER }), { state: 'added' })
  assert.deepEqual(await work.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(2), ...BROWSER }), {})
  // A phone is asked nothing more than it was.
  state.may = false
  assert.deepEqual(await work.sessionSendOnce({ id: SESSION, text: 'From a phone', key: key(4), ...PHONE }), {})
})

test('a reason with a refusal is a message to the agent, so a browser needs Start work for it as well as Answer', async t => {
  const decline = { id: 'ap-1', session: SESSION, allow: false }
  const withReason = { ...decline, reason: 'Use the staging database.' }
  const refused = (browserRefusal as (method: string, params: unknown, tiers: readonly string[]) => string | null)
  assert.equal(refused('workspace/approval/decide', decline, ['read', 'answer']), null)
  assert.match(refused('workspace/approval/decide', withReason, ['read', 'answer']) ?? '', /Start work/)
  assert.equal(refused('workspace/approval/decide', withReason, ['read', 'run', 'answer']), null)
  const snapshot = { capabilities: { startSession: true, attach: false, chooseModel: true, chooseAgent: true, choosePermissions: true, denyWithReason: true } }
  for (const [tiers, may] of [[['read'], false], [['read', 'answer'], false], [['read', 'run'], false], [['read', 'run', 'answer'], true]] as const)
    assert.equal(browserDeskSnapshot(snapshot, tiers).capabilities.denyWithReason, may, tiers.join())
  // Start work taken back while the refusal was being given: the refusal stands, and the words are not sent.
  const { work, state } = await rig(t)
  state.meanwhile = () => { state.may = false }
  assert.deepEqual(await work.approvalDecide({ ...withReason, ...BROWSER } as never), { unsentReason: true })
  assert.deepEqual([state.denied, state.sent], [1, []])
})

test('only a string that passes the key’s own rule is a key', () => {
  const keyed = (method: string, params: unknown) => (browserRefusal as (method: string, params: unknown, tiers: readonly string[]) => string | null)(method, params, ['read', 'run'])
  const calls = [
    ['workspace/session/start', { text: 'Hello' }], ['workspace/session/send', { id: SESSION, text: 'Hello' }], ['workspace/session/steer', { id: SESSION, text: 'Hello' }],
    ['workspace/team/start', { project: 'p', goal: 'g', flow: 'f' }], ['workspace/team/stop', { id: 't', run: 'r' }], ['workspace/team/check/retry', { id: 't', check: 'verify' }],
  ] as const
  for (const [method, params] of calls) {
    for (const bad of [undefined, null, '', 'short', 'x'.repeat(65), 'has a space in', 7, {}, [key(1)]]) assert.equal(typeof keyed(method, { ...params, key: bad }), 'string', `${method} ${JSON.stringify(bad)}`)
    assert.equal(keyed(method, { ...params, key: key(1) }), null, method)
  }
})

// ------------------------------------------------------------------- permissions at a start

const permissions = (value: string, reviewer = 'person'): ConfigOption[] => [
  { id: 'mode', label: 'Permissions', type: 'select', category: '_permissions', currentValue: value, carefulOrder: ['read', 'ask', 'edits'],
    choices: [{ value: 'read', label: 'Read only' }, { value: 'ask', label: 'Ask first' }, { value: 'edits', label: 'Accept edits' }, { value: 'reviewed', label: 'Reviewed', risk: 'elevated' }, { value: 'all', label: 'Everything', risk: 'high' }] },
  { id: 'approver', label: 'Approver', type: 'select', category: '_permissions', currentValue: reviewer, carefulOrder: ['person', 'agent'],
    choices: [{ value: 'person', label: 'You' }, { value: 'agent', label: 'A reviewer agent', risk: 'elevated' }] },
] as ConfigOption[]
const resolve = async ({ values = {} }: { values?: Readonly<Record<string, unknown>> }) => permissions(String(values['mode'] ?? 'ask'), String(values['approver'] ?? 'person'))
/** A start from a browser, by its flag; without it a phone's. */
const startValues = (picks: Record<string, string>, careful: boolean) =>
  (phoneSessionValues as (...args: unknown[]) => Promise<Record<string, unknown>>)(RT, undefined, {}, resolve, { permissions: picks }, true, careful)

test('a browser starts a session no wider than it would open, by the rule a running session is changed by', async t => {
  assert.equal((await startValues({ mode: 'read' }, true))['mode'], 'read', 'more careful is the browser’s to pick')
  assert.equal((await startValues({ mode: 'ask' }, true))['mode'], 'ask', 'and so is what it opens on')
  for (const [why, picks] of [['wider', { mode: 'edits' }], ['elevated', { mode: 'reviewed' }], ['another approver', { approver: 'agent' }], ['one of two', { mode: 'read', approver: 'agent' }], ['high risk', { mode: 'all' }]] as const)
    await assert.rejects(startValues(picks, true), why === 'high risk' ? /not available/ : /Choose this on the desk/, why)
  // A phone keeps the picks it has had.
  assert.equal((await startValues({ mode: 'edits' }, false))['mode'], 'edits')
  assert.equal((await startValues({ approver: 'agent' }, false))['approver'], 'agent')
  // Nothing is made for a start that is refused, and its key is free.
  const { work, state } = await rig(t, { newSessionValues: ((...args: unknown[]) => (phoneSessionValues as (...of: unknown[]) => Promise<never>)(args[0], args[1], {}, resolve, args[2], args[3], args[4])) as never })
  const start = (from: object, picks: Record<string, string>, n: number) => work.sessionStart({ text: 'Hello', permissions: picks, key: key(n), ...from })
  const no = await start(BROWSER, { mode: 'edits' }, 1)
  assert.deepEqual([no.id, no.code, state.created], ['', 'failed', 0])
  assert.match(no.problem!, /more careful/)
  assert.deepEqual(await start(BROWSER, { mode: 'read' }, 1), { id: NEW })
  assert.deepEqual(await start(PHONE, { mode: 'edits' }, 2), { id: NEW })
})

test('a browser is offered only the choices it may pick at a start', async () => {
  const defaults = await phoneStartDefaults(RT, {}, resolve as never)
  assert.deepEqual(defaults.permissions?.map(control => control.choices.map(choice => choice.value)), [['read', 'ask', 'edits', 'reviewed'], ['person', 'agent']], 'a phone’s are as they were')
  const seen = browserDeskSnapshot({ startDefaults: defaults }, ['read', 'run']).startDefaults?.permissions
  assert.deepEqual(seen, [{ id: 'mode', name: 'Permissions', value: 'ask', choices: [{ value: 'read', name: 'Read only' }, { value: 'ask', name: 'Ask first' }] }])
})

// ------------------------------------------------------------------- the file of keys

const added = async () => ({ state: 'added' as const })

test('a file of keys that cannot be read is no empty one: nothing is done under a key, and it is read again', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json')
  await new PhoneActs(path).once('browser-1', key(1), 'steer', SESSION, added)
  const kept = await readFile(path, 'utf8')
  await chmod(path, 0o000)
  let done = 0
  const act = async () => { done++; return { state: 'added' as const } }
  const acts = new PhoneActs(path)
  const said = await acts.once('browser-1', key(1), 'steer', SESSION, act)
  assert.ok('code' in said && said.code === 'failed' && !said.problem.includes(dir), JSON.stringify(said))
  await acts.once('browser-1', key(2), 'steer', SESSION, act)
  assert.equal(done, 0)
  await chmod(path, 0o600)
  assert.equal(await readFile(path, 'utf8'), kept, 'nothing was written over it')
  assert.deepEqual(await acts.once('browser-1', key(1), 'steer', SESSION, act), { state: 'added' })
  assert.equal(done, 0, 'answered from the record')
  assert.deepEqual(await acts.once('browser-1', key(2), 'steer', SESSION, act), { state: 'added' })
  assert.equal(done, 1)
})

test('a damaged file of keys is set aside, never deleted, and a new one begun with what of it can be read', async t => {
  const dir = await scratch(t)
  const row = { device: 'browser-1', key: key(1), kind: 'steer', target: SESSION, at: Date.now(), state: 'pending' }
  for (const [n, text] of ['{"version":1,"acts":[', '7', '{"version":9,"acts":[]}', JSON.stringify({ version: 1, acts: [row, { key: 7 }] })].entries()) {
    const at = join(dir, `case-${n}`), path = join(at, 'phone-acts.json')
    await mkdir(at)
    await writeFile(path, text)
    const lines: string[] = []
    const acts = new (PhoneActs as unknown as new (path: string, now: () => number, warn: (line: string) => void) => PhoneActs)(path, Date.now, line => { lines.push(line) })
    assert.deepEqual(await acts.once('browser-1', key(2), 'steer', SESSION, added), { state: 'added' })
    const aside = (await readdir(at)).filter(name => name !== 'phone-acts.json')
    assert.equal(aside.length, 1, text)
    assert.equal(await readFile(join(at, aside[0]!), 'utf8'), text, 'as it was')
    assert.equal(lines.length, 1)
    assert.ok(JSON.parse(await readFile(path, 'utf8')).acts.some((act: { key: string }) => act.key === key(2)))
    if (n === 3) assert.deepEqual(await acts.once('browser-1', key(1), 'steer', SESSION, added), { problem: NOT_SETTLED, code: 'keyUsed' }, 'a row that can be read still holds')
  }
})

test('a key that cannot be written down does nothing, says so plainly, and is free', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json')
  await chmod(dir, 0o500)
  let done = 0
  const acts = new PhoneActs(path), act = async () => { done++; return { state: 'added' as const } }
  const said = await acts.once('browser-1', key(1), 'steer', SESSION, act)
  await chmod(dir, 0o700)
  assert.ok('code' in said && said.code === 'failed' && !said.problem.includes(dir), JSON.stringify(said))
  assert.equal(done, 0)
  assert.deepEqual(await acts.once('browser-1', key(1), 'steer', SESSION, act), { state: 'added' })
})

test('an answer kept under a key reaches a browser cut to its named fields, as a fresh one does', () => {
  const extra = { note: 'later-value', cost: { micros: 5 } }
  for (const [method, answer] of [
    ['workspace/session/start', { id: NEW }], ['workspace/session/start', { id: '', problem: 'Sign in on the computer.', code: 'failed' }],
    ['workspace/session/send', {}], ['workspace/session/send', { queued: true }], ['workspace/session/send', { problem: NOT_SETTLED, code: 'keyUsed' }],
    ['workspace/session/steer', { state: 'added' }], ['workspace/session/steer', { problem: 'The turn has ended.', code: 'notRunning' }],
    ['workspace/team/check/retry', { key: key(1), state: 'started', run: 'run-1' }], ['workspace/team/check/retry', { key: key(1), problem: 'Look again.', code: 'previewGone' }],
    ['workspace/team/start', { id: 'goal-1', run: 'run-1' }], ['workspace/team/start', { id: '', problem: 'Look again.', code: 'previewGone' }], ['workspace/team/stop', { state: 'stopped' }],
    ['workspace/team/receipt', { state: 'started', id: 'goal-1', run: 'run-1' }], ['workspace/team/receipt', { state: 'failed', problem: 'Look again.', code: 'failed' }], ['workspace/team/receipt', { state: 'unknown' }], ['lead/thread/send', { messageId: 'message-1', revision: 4 }],
  ] as const) assert.deepEqual(browserDeskResult(method, { ...answer, ...extra }, ['read', 'run']), answer, method)
})
