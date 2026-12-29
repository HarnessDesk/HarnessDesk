import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { approvalId, HOST_APPROVALS_OPTION_ID, NoModelsAvailableError, refusedToOpen, runtimeId, sessionId, type AgentSession, type Approval, type ConfigOption } from '@harnessdesk/protocol'
import { CarefulChanges } from '../src/careful-change.js'
import { browserDeskResult, browserDeskSnapshot, browserRefusal, browserRefusalWords } from '../src/browser-desk.js'
import { NOT_SETTLED, PhoneActs, PhoneActUnsettled } from '../src/phone-acts.js'
import { scrub } from '../src/phone-redact.js'
import { leavesApproving } from '../src/switch-permissions.js'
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
    createFails: null as 'before' | 'after' | 'refused' | 'no models' | 'refused later' | null, created: 0,
    sent: [] as string[], steered: [] as string[], denied: 0,
  }
  const ports: PhoneWorkPorts = {
    workspace: { workItems: async () => [], workUsage: async () => undefined, workSessions: () => ({ items: [], nextCursor: null }) },
    deskName: () => 'Studio', home: '/home/dev', seatName: () => 'Agent A',
    acts: new PhoneActs(join(dir, 'phone-acts.json')),
    deviceKind: device => device === 'browser-1' ? 'browser' : 'phone',
    heldDevice: device => device === 'browser-1' ? () => { if (!state.may) throw Object.assign(new Error('This browser is no longer allowed to start work on this computer.'), { wireCode: 'tierNotGranted' }) } : undefined,
    heldSessionStart: device => ports.heldDevice?.(device),
    agentProblem: () => state.problem,
    isOwn: (_runtime, id) => id === S1, summary: () => null, read: async () => { throw new Error('not read here') },
    live: () => ({ running: state.running, pending: state.pending, cwd: '/home/dev/acme-app' }),
    // The desk queues a reason itself, once the answer went and only while its sender still may.
    respond: async ({ reason }, admitReason) => {
      state.denied++; state.pending = []; state.meanwhile()
      if (reason === undefined) return
      try { admitReason?.() } catch { return { outcome: 'reasonUnsent' } }
      state.sent.push(reason)
    },
    defaultRuntime: () => RT, readyRuntimes: () => [RT], projectRoots: () => ['/home/dev/acme-app'], canInterrupt: () => true,
    models: async () => [], knownModels: async () => null, newSessionValues: async () => ({}), interrupt: async () => {},
    create: async (_params, began) => {
      state.meanwhile()
      if (state.createFails === 'before') throw new Error('the folder is not there')
      began?.()
      state.created++
      // The agent's own answer: to the request that opens the session (its adapter says so), and to a later one.
      if (state.createFails === 'refused') throw refusedToOpen(Object.assign(new Error('Authentication required'), { code: -32000 }))
      if (state.createFails === 'no models') throw refusedToOpen(new NoModelsAvailableError('Agent A'))
      if (state.createFails === 'refused later') throw Object.assign(new Error('That effort is not offered'), { code: -32602 })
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

test('a start the agent itself refused says why and frees its key; one that refused only what came next keeps it', async t => {
  const { work, state } = await rig(t)
  const start = (n: number) => work.sessionStart({ text: 'Fix the importer', key: key(n), ...BROWSER })
  state.createFails = 'no models'
  await assert.rejects(start(1), { wireCode: 'noModelsAvailable', message: /Agent A has no models available/ })
  state.createFails = 'refused'
  await assert.rejects(start(1), /Authentication required/)
  state.createFails = null
  assert.deepEqual(await start(1), { id: NEW }, 'signed in, the same request goes')
  state.createFails = 'refused later'
  assert.deepEqual(await start(2), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  state.createFails = null
  assert.deepEqual(await start(2), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
})

test('once a worktree was made the browser start key keeps its answer: the reason when no session opened, else that it may have', async t => {
  let checkouts = 0
  const { work, state } = await rig(t, { worktrees: {
    available: async () => true,
    create: async (_root, _name, began) => {
      began?.()
      checkouts++
      return '/home/dev/worktrees/fix-importer'
    },
  } })
  const start = (n: number) => work.sessionStart({ text: 'Fix the importer', project: 'acme-app', worktree: true, key: key(n), ...BROWSER })
  const refused = { id: '', problem: 'Authentication required. The new worktree was left on the computer.' }
  state.createFails = 'refused'
  assert.deepEqual(await start(1), refused)
  state.createFails = null
  assert.deepEqual(await start(1), refused)
  assert.equal(checkouts, 1)
  state.createFails = 'after'
  assert.deepEqual(await start(2), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  state.createFails = null
  assert.deepEqual(await start(2), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  assert.equal(checkouts, 2)
})

test('what goes wrong in the worktree before a session is asked for is said as it is, and nothing else is made', async t => {
  let checkouts = 0
  const { work, state } = await rig(t, {
    worktrees: { available: async () => true, create: async (_root, _name, began) => { began?.(); checkouts++; return '/home/dev/worktrees/fix-importer' } },
    newSessionValues: async (_runtime, cwd) => { if (cwd?.includes('worktrees')) throw new Error('The agent stopped.'); return {} },
  })
  const start = () => work.sessionStart({ text: 'Fix the importer', project: 'acme-app', worktree: true, key: key(1), ...BROWSER })
  const said = { id: '', problem: 'The agent stopped. The new worktree was left on the computer.' }
  assert.deepEqual([await start(), await start(), checkouts, state.created], [said, said, 1, 0])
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
  const snapshot = { capabilities: { startSession: true, attach: false, chooseModel: true, chooseAgent: true, choosePermissions: true, denyWithReason: true, cancelWithReason: true } }
  for (const [tiers, may] of [[['read'], false], [['read', 'answer'], false], [['read', 'run'], false], [['read', 'run', 'answer'], true]] as const) {
    const { capabilities } = browserDeskSnapshot(snapshot, tiers)
    assert.deepEqual([capabilities.denyWithReason, capabilities.cancelWithReason], [may, may], tiers.join())
  }
  // Start work taken back while the refusal was being given: the refusal stands, and the words are not sent.
  const { work, state } = await rig(t)
  state.meanwhile = () => { state.may = false }
  assert.deepEqual(await work.approvalDecide({ ...withReason, ...BROWSER } as never), { unsentReason: true })
  assert.deepEqual([state.denied, state.sent], [1, []])
  // Still allowed, the words go.
  const allowed = await rig(t)
  assert.deepEqual(await allowed.work.approvalDecide({ ...withReason, ...BROWSER } as never), {})
  assert.deepEqual([allowed.state.denied, allowed.state.sent], [1, [withReason.reason]])
})

test('only a string that passes the key’s own rule is a key', () => {
  const keyed = (method: string, params: unknown) => (browserRefusal as (method: string, params: unknown, tiers: readonly string[]) => string | null)(method, params, ['read', 'run'])
  const calls = [
    ['workspace/session/start', { text: 'Hello' }], ['workspace/session/send', { id: SESSION, text: 'Hello' }], ['workspace/session/steer', { id: SESSION, text: 'Hello' }], ['workspace/session/continueInCopy', { id: SESSION, text: 'Hello' }],
    ['workspace/team/start', { project: 'p', goal: 'g', flow: 'f' }], ['workspace/team/stop', { id: 't', run: 'r' }], ['workspace/team/check/retry', { id: 't', check: 'verify' }], ['workspace/team/findings/decide', { id: 't', stamp: 'a'.repeat(64), back: [], dismiss: [] }],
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
  (phoneSessionValues as (...args: unknown[]) => Promise<Record<string, unknown>>)(RT, undefined, {}, resolve, { permissions: picks }, true, undefined, careful)

test('a browser starts a session no wider than it would open, by the rule a running session is changed by', async t => {
  assert.equal((await startValues({ mode: 'read' }, true))['mode'], 'read', 'more careful is the browser’s to pick')
  assert.equal((await startValues({ mode: 'ask' }, true))['mode'], 'ask', 'and so is what it opens on')
  for (const [why, picks] of [['wider', { mode: 'edits' }], ['elevated', { mode: 'reviewed' }], ['another approver', { approver: 'agent' }], ['one of two', { mode: 'read', approver: 'agent' }], ['high risk', { mode: 'all' }]] as const)
    await assert.rejects(startValues(picks, true), why === 'high risk' ? /not available/ : /Choose this on the desk/, why)
  // A phone keeps the picks it has had.
  assert.equal((await startValues({ mode: 'edits' }, false))['mode'], 'edits')
  assert.equal((await startValues({ approver: 'agent' }, false))['approver'], 'agent')
  // Nothing is made for a start that is refused, and its key is free.
  const { work, state } = await rig(t, { newSessionValues: ((...args: unknown[]) => (phoneSessionValues as (...of: unknown[]) => Promise<never>)(args[0], args[1], {}, resolve, args[2], args[3], args[4], args[5])) as never })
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

test('a damaged file that cannot be replaced is copied once, not for every request', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json'), acts = new PhoneActs(path)
  await writeFile(path, '7')
  await mkdir(`${path}.tmp`)
  for (const n of [1, 2, 3]) assert.ok('code' in await acts.once('browser-1', key(n), 'steer', SESSION, added))
  assert.equal((await readdir(dir)).filter(name => name.includes('.damaged-')).length, 1)
  await rm(`${path}.tmp`, { recursive: true })
  assert.deepEqual(await acts.once('browser-1', key(1), 'steer', SESSION, added), { state: 'added' })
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

test('what is read out of a damaged file holds after the next start of the desk too', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json')
  await writeFile(path, JSON.stringify({ version: 1, acts: [{ device: 'browser-1', key: key(1), kind: 'session-start', target: '', at: Date.now(), state: 'done', answer: { id: NEW } }, { key: 7 }] }))
  let made = 0
  for (const start of [1, 2, 3]) assert.deepEqual(await new PhoneActs(path).once('browser-1', key(1), 'session-start', '', async () => { made++; return { id: 'another' } }), { id: NEW }, `start ${start}`)
  assert.equal(made, 0)
})

test('an action that took long keeps its answer, however many others were answered meanwhile', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json'), acts = new PhoneActs(path)
  let made = 0, finish = () => {}
  const again = async () => { made++; return { id: 'another' } }
  const slow = async () => { made++; await new Promise<void>(resolve => { finish = resolve }); return { id: NEW } }
  const first = acts.once('browser-1', key(1), 'session-start', '', slow)
  for (let n = 2; n < 45; n++) await acts.once('browser-1', key(n), 'steer', SESSION, added)
  finish()
  assert.deepEqual(await first, { id: NEW })
  assert.deepEqual(await acts.once('browser-1', key(1), 'session-start', '', again), { id: NEW })
  assert.deepEqual(await new PhoneActs(path).once('browser-1', key(1), 'session-start', '', again), { id: NEW })
  assert.equal(made, 1)
})

test('a key that could not be written down is not on the disk through the write that followed it', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json'), acts = new PhoneActs(path)
  await acts.once('browser-1', key(9), 'steer', SESSION, added)
  // Two at the same moment: the first one's write fails, the second one's goes through.
  let looks = 0, finish = () => {}
  Object.defineProperty(acts, 'path', { get: () => looks++ === 0 ? join(path, 'not-a-folder', 'x.json') : path })
  const gate = new Promise<void>(resolve => { finish = resolve })
  const first = acts.once('browser-1', key(1), 'steer', SESSION, added), second = acts.once('browser-1', key(2), 'steer', SESSION, async () => { await gate; return { state: 'added' as const } })
  const said = await first
  assert.ok('code' in said && said.code === 'failed', JSON.stringify(said))
  while (!(await readFile(path, 'utf8')).includes(key(2))) await new Promise(resolve => setTimeout(resolve, 5))
  // The desk goes away before the second is answered: the first is as free in the file as it was said to be.
  assert.deepEqual(await new PhoneActs(path).once('browser-1', key(1), 'steer', SESSION, added), { state: 'added' })
  finish()
  await second
})

test('what words for a turn came to is answered from the record, whatever became of the session since', async t => {
  let mine = true
  const { work, state } = await rig(t, { isOwn: () => mine })
  const steer = (n: number) => work.sessionSteer({ id: SESSION, text: 'Tests first', key: key(n), ...BROWSER })
  assert.deepEqual(await steer(1), { state: 'added' })
  mine = false
  assert.deepEqual(await steer(1), { state: 'added' }, 'archived since')
  await assert.rejects(steer(2), /not a session/)
  assert.equal(state.steered.length, 1)
})

test('an account’s name is taken out of a sentence whatever it is, and a word of the sentence is left alone', () => {
  const said = (text: string, ...typed: string[]) => browserRefusalWords(text, typed.map((name, n) => ({ typed: name, agent: `Agent ${n + 1}` })))
  assert.equal(said('Jane Doe is signed out.', 'Jane Doe'), 'Agent 1 is signed out.')
  assert.equal(said('Jane D… is signed out, and Janet is not.', 'Jane Doe', 'Jane'), 'Agent 1 is signed out, and Janet is not.')
  assert.equal(said('Jane Doe and Jane', 'Jane', 'Jane Doe'), 'Agent 2 and Agent 1', 'the longest that stands there')
  assert.equal(said('a.b (work) said no', 'a.b', '(work)'), 'Agent 1 Agent 2 said no', 'never a pattern')
  // A name that begins with its agent's own is taken out whole, cut short too; an agent's name an account's begins stays.
  assert.equal(said('Agent 1 Jane is signed out, and Agent 1 J… too.', 'Agent 1 Jane'), 'Agent 1 is signed out, and Agent 1 too.')
  assert.equal(said('Agent 1 is signed out.', 'Agent'), 'Agent 1 is signed out.')
  // One with an address or a path in it is looked for as the phone's own scrub leaves it.
  for (const typed of ['Jane Doe dev@example.com', 'Jane Doe /Users/jane/work', 'Jane Doe (dev@example.com)']) assert.equal(said(scrub(`${typed} has no models available.`, 200), typed), 'Agent 1 has no models available.', typed)
  assert.equal(said('… is signed out', 'dev@example.com'), '… is signed out')
  const sentence = 'The session was created, but its first message did not start.'
  assert.equal(said(sentence, 'not', 'Session', ' ', '', 'the'), sentence)
  // One of any length costs next to nothing, and is still taken out where it stands, whole or cut.
  const long = 'Jane '.repeat(20_000), began = performance.now()
  assert.equal(said(`${long.slice(0, 200).trimEnd()}… is signed out.`, long, 'x'.repeat(100_000)), 'Agent 1 is signed out.')
  assert.ok(performance.now() - began < 200)
})

test('an answer kept under a key reaches a browser cut to its named fields, as a fresh one does', () => {
  const extra = { note: 'later-value', cost: { micros: 5 } }
  for (const [method, answer] of [
    ['workspace/session/start', { id: NEW }], ['workspace/session/start', { id: '', problem: 'Sign in on the computer.', code: 'failed' }],
    ['workspace/session/continueInCopy', { id: NEW }], ['workspace/session/continueInCopy', { id: NEW, problem: 'Check the chat.' }],
    ['workspace/session/send', {}], ['workspace/session/send', { queued: true }], ['workspace/session/send', { problem: NOT_SETTLED, code: 'keyUsed' }],
    ['workspace/session/steer', { state: 'added' }], ['workspace/session/steer', { problem: 'The turn has ended.', code: 'notRunning' }],
    ['workspace/team/findings/decide', { state: 'decided' }], ['workspace/team/findings/decide', { problem: 'Look again.', code: 'previewGone' }],
    ['workspace/team/check/retry', { key: key(1), state: 'started', run: 'run-1' }], ['workspace/team/check/retry', { key: key(1), problem: 'Look again.', code: 'previewGone' }],
    ['workspace/team/start', { id: 'goal-1', run: 'run-1' }], ['workspace/team/start', { id: '', problem: 'Look again.', code: 'previewGone' }], ['workspace/team/stop', { state: 'stopped' }],
    ['workspace/team/receipt', { state: 'started', id: 'goal-1', run: 'run-1' }], ['workspace/team/receipt', { state: 'failed', problem: 'Look again.', code: 'failed' }], ['workspace/team/receipt', { state: 'unknown' }], ['lead/thread/send', { messageId: 'message-1', revision: 4 }],
  ] as const) assert.deepEqual(browserDeskResult(method, { ...answer, ...extra }, ['read', 'run']), answer, method)
})

/** The permission lists an agent may stand on: its own, its mode, and the host's Approvals, which marks nothing. */
const standing = (id: string, category: '_permissions' | 'mode', value: string, risk?: 'elevated' | 'high'): ConfigOption => ({
  id, type: 'select', category, label: 'Permissions', currentValue: value, choices: [{ value: 'ask', label: 'Ask first' }, { value, label: 'Other', ...(risk ? { risk } : {}) }],
})
const ASKS = standing('approvals', '_permissions', 'ask-each')

test('a browser with Start work alone cannot have a command run that nobody approves, wherever the session already stands', async t => {
  let options: readonly ConfigOption[] = [ASKS], alone = true, released = 0
  const { work, state } = await rig(t, {
    asksFirst: device => device === 'browser-1' ? () => !alone || leavesApproving(options) : undefined, liveOptions: async () => options,
    queueControl: async () => { released++ },
  })
  let n = 100
  const each = (who: typeof BROWSER) => [
    () => work.sessionSendOnce({ id: SESSION, text: 'Run it', key: key(++n), ...who }),
    () => work.sessionSteer({ id: SESSION, text: 'Run it', key: key(++n), ...who }),
    () => work.sessionQueue({ id: SESSION, action: 'continue', ...who }),
    () => work.sessionQueue({ id: SESSION, action: 'now', reply: 'q-1', ...who }),
  ]
  const done = () => [state.sent.length, state.steered.length, released]
  // A session that asks: what the agent wants to run waits for the computer or the phone, so the words go.
  for (const act of each(BROWSER)) await act()
  assert.deepEqual(done(), [1, 1, 2])
  // One the person has set at the computer to run without asking, however its agent says so: nothing leaves.
  for (const widened of [
    standing('approvals', '_permissions', 'never', 'high'), standing('approvals', '_permissions', 'reviewer', 'elevated'), standing('mode', 'mode', 'bypass', 'high'),
    { ...ASKS, currentValue: 'gone' } as ConfigOption, standing(HOST_APPROVALS_OPTION_ID, '_permissions', 'allow'), { id: 'yolo', type: 'boolean', category: '_permissions', label: 'Approve everything', currentValue: true } as ConfigOption,
  ]) {
    options = [ASKS, widened]
    for (const act of each(BROWSER)) await assert.rejects(act(), /does not ask before it runs commands/, widened.id)
  }
  // Nor one that says nothing of permissions at all.
  options = [{ id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: 'one', choices: [{ value: 'one', label: 'One' }] }]
  for (const act of each(BROWSER)) await assert.rejects(act(), /does not ask before it runs commands/)
  assert.deepEqual(done(), [1, 1, 2])
  // Taking a waiting reply back sends nothing. The person's phone, and a browser that may answer too, are as they were.
  await work.sessionQueue({ id: SESSION, action: 'discard', ...BROWSER })
  for (const act of each(PHONE)) await act()
  alone = false
  for (const act of each(BROWSER)) await act()
  assert.deepEqual(done(), [3, 3, 7])
})

test('a session whose permissions cannot be read takes nothing from a browser with Start work alone, and its key stays free', async t => {
  let fails = true
  const { work, state } = await rig(t, { asksFirst: () => () => !fails, liveOptions: async () => { if (fails) throw new Error('The agent did not answer.'); return [ASKS] } })
  const send = () => work.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(1), ...BROWSER })
  await assert.rejects(send(), /did not answer/)
  assert.deepEqual(state.sent, [])
  fails = false
  await send()
  assert.deepEqual(state.sent, ['Tests first'])
  const { work: none } = await rig(t, { asksFirst: () => () => false })
  await assert.rejects(none.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(2), ...BROWSER }), /does not ask/)
})

test('a setting changed while the desk was getting ready stops the words that were let in before it', async t => {
  let asks = true
  const { work, state } = await rig(t, { asksFirst: () => () => asks, liveOptions: async () => [ASKS] })
  state.meanwhile = () => { asks = false }
  await assert.rejects(work.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(1), ...BROWSER }), /does not ask before it runs commands/)
  asks = true
  await assert.rejects(work.sessionSteer({ id: SESSION, text: 'Tests first', key: key(2), ...BROWSER }), /does not ask before it runs commands/)
  assert.deepEqual([state.sent, state.steered], [[], []])
  // Neither was begun, so the person can press again once the session asks.
  state.meanwhile = () => {}
  asks = true
  await work.sessionSendOnce({ id: SESSION, text: 'Tests first', key: key(1), ...BROWSER })
  await work.sessionSteer({ id: SESSION, text: 'Tests first', key: key(2), ...BROWSER })
  assert.deepEqual([state.sent, state.steered], [['Tests first'], ['Tests first']])
})


test('a browser copies and sends once, rechecking run and the copy’s permissions at dispatch', async t => {
  let mayWrite = true, copies = 0, uncertain = false
  let options: readonly ConfigOption[] = [ASKS]
  const { work, state } = await rig(t, { asksFirst: () => () => mayWrite })
  const run = (n: number, afterFork = () => {}) => work.sessionContinueInCopy({
    ...BROWSER, id: SESSION, key: key(n), text: 'Pick up here',
  }, async (_source, effectStarted) => {
    effectStarted()
    copies++
    if (uncertain) throw new Error('The agent lost its connection')
    afterFork()
    return { id: 'new-1' } as never
  }, () => options)
  const [first, repeated] = await Promise.all([run(1), run(1)])
  assert.deepEqual(first, { id: NEW })
  assert.deepEqual(repeated, first)
  assert.deepEqual(await run(1), first)
  assert.equal(copies, 1)
  assert.deepEqual(state.sent, ['Pick up here'])

  state.may = false
  await assert.rejects(run(2), GONE)
  assert.equal(copies, 1)
  state.may = true
  const revoked = await run(2, () => { state.may = false })
  assert.equal(revoked.id, NEW)
  assert.match(revoked.problem ?? '', /no longer allowed/)
  assert.deepEqual(await run(2), revoked)
  assert.equal(copies, 2)

  state.may = true
  const noApprover = await run(3, () => { mayWrite = false })
  assert.equal(noApprover.id, NEW)
  assert.match(noApprover.problem ?? '', /browser may not approve/)
  mayWrite = true
  options = [standing('approvals', '_permissions', 'never', 'high')]
  const elevated = await run(4)
  assert.equal(elevated.id, NEW)
  assert.match(elevated.problem ?? '', /Send from the desk to use these permission settings/)
  assert.deepEqual(state.sent, ['Pick up here'])

  uncertain = true
  assert.deepEqual(await run(5), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  assert.deepEqual(await run(5), { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  assert.equal(copies, 5)
})

test('a browser changes a session’s model only while it may start work, asked again right before the change', async t => {
  const options = (model: string): ConfigOption[] => [{ id: 'model', label: 'Model', category: 'model', type: 'select', currentValue: model, choices: [{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }] }]
  let model = 'one', opening = (): void => {}
  const live = { options: () => options(model), setOption: async (_id: string, value: string) => { model = value } } as unknown as AgentSession
  const careful = new CarefulChanges(() => live)
  const { work, state } = await rig(t, {
    options: () => options(model), liveOptions: async () => { opening(); return options(model) }, knownModels: async () => null,
    setOption: async ({ value }) => { model = String(value) }, holdCareful: (runtime, sessionId) => careful.hold({ runtime, sessionId }),
  })
  assert.deepEqual(await work.sessionModel({ id: SESSION, model: 'two', ...BROWSER }), {})
  assert.equal(model, 'two')
  // Start work is taken back while the desk opens the session.
  opening = () => { state.may = false }
  await assert.rejects(work.sessionModel({ id: SESSION, model: 'one', ...BROWSER }), GONE)
  assert.equal(model, 'two')
  assert.deepEqual(await work.sessionModel({ id: SESSION, model: 'one', ...PHONE }), {})

  const thread = { id: SESSION, title: 'Fix the importer', agent: { name: 'Agent A', model: 'One' }, status: 'done', turns: [],
    model: { value: 'one', effort: 'high', later: 'later-value', models: [{ id: 'one', name: 'One', hint: 'Everyday work', efforts: ['low', 'high', 'later-value'], fast: true, later: 'later-value' }] } }
  assert.deepEqual((browserDeskResult('workspace/thread/read', thread, ['read']) as { model: unknown }).model,
    { value: 'one', effort: 'high', models: [{ id: 'one', name: 'One', hint: 'Everyday work', efforts: ['low', 'high'], fast: true }] })
  const { model: _none, ...without } = thread
  assert.ok(!('model' in (browserDeskResult('workspace/thread/read', without, ['read']) as object)))
  assert.deepEqual(browserDeskResult('workspace/session/model', { later: 'later-value' }, ['read', 'run']), {})
  const able = { startSession: true, attach: false, chooseModel: true, chooseAgent: true, choosePermissions: true }
  assert.equal(browserDeskSnapshot({ capabilities: { ...able, changeModel: true } }, ['read', 'run']).capabilities.changeModel, true)
  assert.ok(!('changeModel' in browserDeskSnapshot({ capabilities: able }, ['read', 'run']).capabilities), 'an older desk says nothing of it')
})

test('what a key came to is looked up for the same device, action and target alone, and an action under way is waited for', async t => {
  const dir = await scratch(t), path = join(dir, 'phone-acts.json')
  let now = 1_000
  const acts = new PhoneActs(path, () => now)
  assert.equal(await acts.kept('browser-1', key(1), 'steer', SESSION, 0), null)
  await assert.rejects(readFile(path), /ENOENT/, 'looking writes nothing')
  await acts.once('browser-1', key(1), 'steer', SESSION, added)
  assert.deepEqual(await acts.kept('browser-1', key(1), 'steer', SESSION, 1_000), { state: 'added' })
  const others: readonly (readonly [why: string, ...asked: Parameters<PhoneActs['kept']>])[] = [
    ['another device', 'browser-2', key(1), 'steer', SESSION, 0], ['another key', 'browser-1', key(2), 'steer', SESSION, 0],
    ['another action', 'browser-1', key(1), 'session-send', SESSION, 0], ['another target', 'browser-1', key(1), 'steer', NEW, 0],
    ['let in again since', 'browser-1', key(1), 'steer', SESSION, 1_001],
  ]
  for (const [why, ...asked] of others) assert.equal(await acts.kept(...asked), null, why)

  // Under way: the answer once it is written down; nothing where it was refused after all; not settled where nobody can say.
  const underWay = async (n: number, end: () => Promise<{ readonly queued?: boolean } | { readonly problem: string; readonly code: 'failed' }>) => {
    let finish = () => {}
    const gate = new Promise<void>(resolve => { finish = resolve })
    const act = acts.once('browser-1', key(n), 'session-send', SESSION, async () => { await gate; return end() }).catch(() => {})
    let said = false
    const look = acts.kept('browser-1', key(n), 'session-send', SESSION, 0).finally(() => { said = true })
    assert.equal(await acts.kept('browser-1', key(n), 'steer', SESSION, 0), null, 'another action does not wait for it')
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(said, false)
    finish()
    await act
    return look
  }
  assert.deepEqual(await underWay(3, async () => ({ queued: true })), { queued: true })
  assert.equal(await underWay(4, async () => ({ problem: 'Sign in on the computer.', code: 'failed' })), null)
  assert.equal(await underWay(5, async () => { throw new Error('This browser is no longer allowed to start work on this computer.') }), null)
  assert.deepEqual(await underWay(6, async () => { throw new PhoneActUnsettled() }), { problem: NOT_SETTLED, code: 'keyUsed' })

  // After a restart as before it; gone with its two days; and nothing is said while the record cannot be read.
  assert.deepEqual(await new PhoneActs(path, () => now).kept('browser-1', key(3), 'session-send', SESSION, 0), { queued: true })
  await chmod(path, 0o000)
  assert.equal(await new PhoneActs(path, () => now).kept('browser-1', key(3), 'session-send', SESSION, 0), null)
  await chmod(path, 0o600)
  now += 48 * 60 * 60 * 1000
  assert.equal(await acts.kept('browser-1', key(3), 'session-send', SESSION, 0), null)
})

test('an action that stays under way is waited for a few seconds, and then said to be taken and not settled', async t => {
  const dir = await scratch(t), acts = new PhoneActs(join(dir, 'phone-acts.json'), () => 1_000)
  let begun = () => {}, finish = () => {}
  const began = new Promise<void>(resolve => { begun = resolve }), gate = new Promise<void>(resolve => { finish = resolve })
  const act = acts.once('browser-1', key(1), 'session-send', SESSION, async () => { begun(); await gate; return { queued: true } })
  await began
  t.mock.timers.enable({ apis: ['setTimeout'] })
  /** What a look says once `ms` have gone by, or `waits`. */
  const after = async (look: Promise<unknown>, ms: number) => {
    let said: unknown = 'waits'
    void look.then(answer => { said = answer })
    t.mock.timers.tick(ms)
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
    return said
  }
  const look = (since = 0) => acts.kept('browser-1', key(1), 'session-send', SESSION, since)
  assert.equal(await after(look(), 1_000), 'waits')
  assert.deepEqual(await after(look(), 5_000), { problem: NOT_SETTLED, code: 'keyUsed' })
  assert.equal(await after(look(1_001), 5_000), null, 'let in again since')
  finish()
  assert.deepEqual(await act, { queued: true })
  assert.deepEqual(await look(), { queued: true }, 'and what it came to once it is over')
})

test('an action whose key is still being written down is not said to be unknown', async t => {
  const dir = await scratch(t), acts = new PhoneActs(join(dir, 'phone-acts.json'))
  let finish = () => {}
  const gate = new Promise<void>(resolve => { finish = resolve })
  const first = acts.once('browser-1', key(1), 'steer', SESSION, async () => { await gate; return { state: 'added' as const } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  // Asked in the same turn, so that nothing of it is on the disk or in hand yet.
  const look = acts.kept('browser-1', key(1), 'steer', SESSION, 0)
  t.mock.timers.tick(5_000)
  assert.deepEqual(await look, { problem: NOT_SETTLED, code: 'keyUsed' })
  finish()
  assert.deepEqual(await first, { state: 'added' })
})

test('a copy, and a start that made its session and lost its answer, are told again as they were', async t => {
  const { work, state } = await rig(t)
  const copy = { id: SESSION, text: 'Pick up here', key: key(1) }, start = { text: 'Fix the importer', key: key(2) }
  const earlier = (method: string, params: unknown) => work.earlier('browser-1', 0, method, params)
  const made = await work.sessionContinueInCopy({ ...copy, ...BROWSER }, async (_source, began) => { began(); return { id: 'new-1' } as never }, () => [ASKS])
  assert.deepEqual(made, { id: NEW })
  assert.deepEqual(await earlier('workspace/session/continueInCopy', copy), { answer: made })
  state.createFails = 'after'
  const lost = await work.sessionStart({ ...start, ...BROWSER })
  assert.deepEqual(lost, { id: '', problem: NOT_SETTLED, code: 'keyUsed' })
  assert.deepEqual(await earlier('workspace/session/start', start), { answer: lost })
  assert.equal(await earlier('workspace/session/start', { ...start, project: 'acme-app' }), null)
  assert.equal(await earlier('toString', start), null)
  assert.deepEqual([state.created, state.sent.length], [1, 1])
})
