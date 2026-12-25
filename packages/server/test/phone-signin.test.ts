import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { runtimeId, type AccountStatus, type AgentEvent, type AuthMethod, type LoginStart, type PhoneSignInAnswer, type PhoneSignInAttempt, type PhoneTier } from '@harnessdesk/protocol'

import { finishesOnPhone, PhoneSignIns, type PhoneSignInRuntime } from '../src/phone-signin.js'
import { until } from './fixtures/harness.js'
import { collectGarbage } from './fixtures/garbage.js'

// The service's timers never hold the process open. Where a test waits on one alone, Node 22 ends the file there.
const hold = setInterval(() => {}, 1_000)
after(() => clearInterval(hold))

const ALPHA = runtimeId('alpha')
const DEVICE: AuthMethod = { id: 'device', label: 'Sign in with a device code', flow: 'deviceCode' }
const PASTE: AuthMethod = { id: 'page', label: 'Sign in in your browser', flow: 'browser', anyDevice: true }
const LOCAL: AuthMethod = { id: 'local', label: 'Sign in in your browser', flow: 'browser' }
const KEY: AuthMethod = { id: 'key', label: 'Use a key', flow: 'apiKey' }
const signedOut = (...signInMethods: AuthMethod[]): AccountStatus => ({ accounts: [], signInMethods })
const PAGE = 'https://auth.example.com/device?flow=1'

const agent = (over: Partial<PhoneSignInRuntime> = {}): PhoneSignInRuntime =>
  ({ runtime: ALPHA, name: 'Agent Alpha', tracked: true, drivable: true, unavailable: false, resting: false, ...over })

/** The service over a scripted agent: every answer is the test's, and `tiers` is what each phone holds now. */
const rig = (over: { agents?: PhoneSignInRuntime[]; status?: AccountStatus; startAnswerMs?: number; waitMs?: number; now?: () => number } = {}) => {
  const tiers = new Map<string, PhoneTier[]>([['jane', ['read', 'run', 'answer', 'signIn']], ['other', ['read', 'signIn']], ['plain', ['read', 'run', 'answer']]])
  const listeners = new Set<() => void>()
  const s = {
    agents: over.agents ?? [agent()], status: over.status ?? signedOut(DEVICE, PASTE), needs: false, started: 0, published: 0,
    asks: true, logins: [] as string[], cancelled: [] as string[], codes: [] as string[], logged: [] as string[],
    account: async (): Promise<AccountStatus> => s.status,
    prepare: async (): Promise<void> => {},
    deliver: async (): Promise<void> => {},
    login: async (method: string): Promise<LoginStart> => method === 'device'
      ? { type: 'deviceCode', loginId: `login-${s.logins.length}`, url: PAGE, code: 'ABCD-1234' }
      : { type: 'browser', loginId: `login-${s.logins.length}`, url: PAGE },
    submit: async (_code: string): Promise<void> => {},
  }
  const service = new PhoneSignIns({
    runtimes: () => s.agents, account: () => s.account(), needsSignIn: () => s.needs, ensureStarted: async () => { s.started++ },
    login: async (_runtime, method, check) => {
      await s.prepare()
      if (s.asks) check()
      s.logins.push(method)
      const start = await s.login(method)
      return { start, stop: async () => { s.cancelled.push(start.loginId) } }
    },
    submitCode: async (_runtime, id, code, check) => { await s.deliver(); check(); s.codes.push(`${id}:${code}`); return s.submit(code) },
    log: (message, fields) => { s.logged.push(`${message} ${JSON.stringify(fields)}`) },
    ...(over.startAnswerMs !== undefined ? { startAnswerMs: over.startAnswerMs } : {}), ...(over.waitMs !== undefined ? { waitMs: over.waitMs } : {}),
    ...(over.now ? { now: over.now } : {}),
  })
  const attach = () => service.attach({
    device: id => tiers.has(id) ? { id, tiers: tiers.get(id)! } : null,
    onDevicesChanged: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    publish: () => { s.published++ },
  })
  const detach = attach()
  const devices = (change: () => void) => { change(); for (const one of [...listeners]) one() }
  const says = (event: Partial<Extract<AgentEvent, { type: 'account/loginCompleted' }>> & { loginId: string | null; success: boolean }) =>
    service.observe(ALPHA, { type: 'account/loginCompleted', runtime: ALPHA, ...event })
  const start = (phone = 'jane', way = 'device') => service.start({ agent: 'alpha', way, phone })
  const row = async (phone = 'jane') => (await service.list({ phone })).agents[0]!
  return { s, service, tiers, devices, says, start, row, attach, detach }
}
/** `until`, for a condition that has to be asked for. */
const eventually = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('It never came to be.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const attemptOf = (answer: PhoneSignInAnswer): PhoneSignInAttempt => {
  assert.ok('attempt' in answer, JSON.stringify(answer))
  return answer.attempt
}
const refusal = (answer: PhoneSignInAnswer): string => 'code' in answer ? answer.code : `attempt ${answer.attempt.step}`

test('a phone is offered only the ways it can finish, and told where the rest are done', async () => {
  assert.deepEqual([DEVICE, PASTE, LOCAL, KEY, { ...DEVICE, flow: 'external' as const }].map(finishesOnPhone), [true, true, false, false, false])
  const { s, service, row } = rig({ status: signedOut(LOCAL, DEVICE, KEY) })
  assert.deepEqual(await row(), { agent: 'alpha', name: 'Agent Alpha', state: 'needed', ways: [{ id: 'device', label: 'Sign in with a device code' }] })

  s.agents = [agent({ command: 'alpha login' })]
  s.status = signedOut(LOCAL)
  const elsewhere = await row()
  assert.deepEqual(elsewhere.ways, [])
  assert.match(elsewhere.note!, /cannot be signed in from a phone/)
  assert.equal(elsewhere.command, 'alpha login')
  assert.equal(refusal(await service.start({ agent: 'alpha', way: 'local', phone: 'jane' })), 'notFromPhone')

  s.agents = [agent({ tracked: false }), agent({ unavailable: true }), agent({ drivable: false })]
  s.status = signedOut(DEVICE)
  assert.deepEqual((await service.list({ phone: 'jane' })).agents.map(one => [one.state, one.ways.length]), [['untracked', 0], ['unavailable', 0], ['needed', 0]])
  for (const [known, code] of [[agent({ tracked: false }), 'notFromPhone'], [agent({ unavailable: true }), 'agentUnavailable'], [agent({ drivable: false }), 'notFromPhone']] as const) {
    s.agents = [known]
    assert.equal(refusal(await service.start({ agent: 'alpha', way: 'device', phone: 'jane' })), code)
  }
  assert.equal(refusal(await service.start({ agent: 'gone', way: 'device', phone: 'jane' })), 'agentUnavailable')
  assert.deepEqual(s.logins, [], 'no refusal reached the agent’s sign-in')
})

test('the list says who needs a sign-in and never whose account an agent holds', async () => {
  const { s, row, start } = rig({ status: { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [DEVICE] } })
  const row1 = await row()
  assert.equal(row1.state, 'signedIn')
  assert.ok(!JSON.stringify(row1).includes('example.com'))
  assert.equal(refusal(await start()), 'signedIn')
  s.needs = true
  assert.equal((await row()).state, 'needed', 'an account its service no longer accepts')
  assert.equal(refusal(await start()), 'signedIn', 'an account the agent still lists is renewed on the computer')
  s.needs = false
  s.status = { accounts: [], signInMethods: [], unchecked: true }
  assert.equal((await row()).state, 'unknown')
  s.status = { ...signedOut(DEVICE), unasked: true }
  assert.equal((await row()).state, 'unknown', 'its command failed, which is not the word that nobody is signed in')
  s.status = { ...signedOut(DEVICE), unasked: true, refusal: 'Authentication required.' }
  assert.equal((await row()).state, 'needed', 'it refused a conversation for want of a sign-in')
  s.account = async () => { throw new Error('/Users/jane/secret') }
  const unread = await row()
  assert.deepEqual([unread.state, unread.note], ['unknown', undefined])
})

test('an agent that cannot say whether it is signed in is not signed in again', async () => {
  const { s, row, start } = rig({ status: { ...signedOut(DEVICE), unchecked: true } })
  assert.equal((await row()).state, 'unknown')
  assert.equal(refusal(await start()), 'agentUnavailable')
  assert.deepEqual(s.logins, [])
  s.needs = true
  assert.equal(refusal(await start()), 'agentUnavailable', 'what the host learned earlier does not say what holds now')
  assert.deepEqual(s.logins, [])
})

test('an agent whose last word is a session’s refusal is asked itself before a phone signs it in', async () => {
  const held: AccountStatus = { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [DEVICE] }
  const refused: AccountStatus = { ...signedOut(DEVICE), refusal: 'Authentication required.', unasked: true }
  const answers = (...given: AccountStatus[]) => {
    const r = rig()
    r.s.account = async () => given.length > 1 ? given.shift()! : given[0]!
    return r
  }
  const listed = answers(refused, held)
  assert.equal(refusal(await listed.start()), 'signedIn', 'the agent still lists an account, so it is renewed on the computer')
  assert.deepEqual(listed.s.logins, [])

  const out = answers(refused, { ...signedOut(DEVICE), refusal: 'Authentication required.' })
  assert.equal(attemptOf(await out.start()).step, 'open', 'asked, it lists none')

  const never = answers(refused)
  assert.equal(refusal(await never.start()), 'agentUnavailable')
  assert.deepEqual(never.s.logins, [])
})

test('an ended sign-in keeps no code, even one its agent repeats as it gives up', async () => {
  const generic = 'The agent did not finish this sign-in.'
  // However it writes the code, and wherever the kept words are cut.
  for (const error of ['The code ABCD-1234 was not used in time.', 'abcd 1234 has expired', `${'x '.repeat(147)}ABCD-1234`]) {
    const { start, says, row } = rig()
    attemptOf(await start())
    says({ loginId: 'login-1', success: false, error })
    const ended = (await row()).attempt!
    assert.deepEqual([ended.step, ended.error, ended.code], ['failed', generic, undefined])
  }
  // And when it gives up before it has answered with the code.
  const { s, start, says } = rig()
  s.login = async () => {
    says({ loginId: 'login-1', success: false, error: 'The code ABCD-1234 was not used in time.' })
    return { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' }
  }
  const early = attemptOf(await start())
  assert.deepEqual([early.step, early.error, early.code], ['failed', generic, undefined])
})

test('what an agent says as a phone’s sign-in ends goes to that phone alone', async () => {
  const { s, service, start, devices, tiers } = rig()
  const end = (loginId: string | null) => ({ type: 'account/loginCompleted' as const, runtime: ALPHA, loginId, success: false, error: 'ABCD-1234' })
  const heard = (loginId: string | null) => service.forOthers(ALPHA, end(loginId)).error
  const first = attemptOf(await start())
  assert.deepEqual([heard('login-1'), heard('the computer’s own')], [undefined, 'ABCD-1234'])
  assert.equal(heard(null), undefined, 'an end that names no sign-in may be the phone’s')
  await service.cancel({ id: first.id, phone: 'jane' })
  // Nor when the phone was removed before the agent had named the flow, or before it said how it ended.
  let answer = (_: LoginStart) => {}
  s.login = () => new Promise(resolve => { answer = resolve })
  const asked = start('other').catch(() => {})
  await until(() => s.logins.length === 2)
  devices(() => tiers.delete('other'))
  assert.equal(heard('login-2'), undefined)
  answer({ type: 'deviceCode', loginId: 'login-2', url: PAGE, code: 'ABCD-1234' })
  await until(() => s.cancelled.includes('login-2'))
  assert.deepEqual([heard('login-2'), heard('the computer’s own')], [undefined, 'ABCD-1234'])
  await asked
})

test('an answer the account has moved since does not start a sign-in', async () => {
  const account: AccountStatus = { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [DEVICE] }
  // Signed in from the computer while the sign-in was being prepared.
  const { s, start, says } = rig()
  s.prepare = async () => { s.status = account; says({ loginId: 'the computer’s own', success: true }) }
  assert.equal(refusal(await start()), 'signedIn')
  assert.deepEqual(s.logins, [])

  // Moved, and still signed out: asked again, and started.
  const again = rig()
  let asked = 0
  again.s.account = async () => { asked++; return again.s.status }
  again.s.prepare = async () => { if (asked === 1) again.service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA }) }
  assert.equal(attemptOf(await again.start()).step, 'open')
  assert.deepEqual([asked, again.s.logins], [2, ['device']])

  // The change is told in the same breath as an answer from before it.
  const breath = rig()
  let reads = 0
  breath.s.account = async () => {
    if (++reads > 1) return account
    breath.service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA })
    return signedOut(DEVICE)
  }
  breath.s.prepare = async () => { assert.fail('prepared, which clears the usage history, before the agent had settled') }
  assert.equal(refusal(await breath.start()), 'signedIn')

  // An account that never rests is not one to sign in over.
  const restless = rig()
  restless.s.prepare = async () => { restless.service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA }) }
  assert.equal(refusal(await restless.start()), 'agentUnavailable')
  assert.deepEqual([breath.s.logins, restless.s.logins], [[], []])
})

test('an agent signed in another way meanwhile ends a phone’s sign-in, before or after it has a name', async () => {
  for (const loginId of ['the computer’s own', null]) {
    const { s, start, says, row } = rig()
    attemptOf(await start())
    says({ loginId, success: true })
    assert.deepEqual([(await row()).attempt!.step, s.cancelled], ['done', ['login-1']])

    const early = rig()
    early.s.login = async () => { early.says({ loginId, success: true }); return { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' } }
    assert.equal(attemptOf(await early.start()).step, 'done')
    assert.deepEqual(early.s.cancelled, ['login-1'])
  }
})

test('an account that moves while a phone’s sign-in is open is asked about before anything more goes in', async () => {
  const held: AccountStatus = { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [PASTE] }
  const changed = (r: ReturnType<typeof rig>) => r.service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA })
  const open = async () => {
    let passed = 0
    const r = rig({ status: signedOut(PASTE), startAnswerMs: 100, now: () => Date.now() + passed })
    r.s.login = async () => ({ type: 'browser', loginId: 'login-1', url: PAGE, pasteCode: true })
    const attempt = attemptOf(await r.start('jane', 'page'))
    assert.deepEqual([attempt.step, attempt.takesCode], ['open', true])
    return { ...r, later: (ms: number) => { passed += ms }, code: () => r.service.code({ id: attempt.id, code: 'right', phone: 'jane' }) }
  }

  // Signed in some way that names no sign-in: this one is over, and its code does not go in even if it was on its way.
  const taken = await open()
  taken.s.status = held
  changed(taken)
  assert.equal(attemptOf(await taken.code()).step, 'done')
  assert.deepEqual([taken.s.codes, taken.s.cancelled], [[], ['login-1']])

  // Signed in at a terminal, by an agent that says nothing of it: it is asked before the code all the same.
  const quiet = await open()
  quiet.s.status = held
  assert.equal(attemptOf(await quiet.code()).step, 'done')
  assert.deepEqual([quiet.s.codes, quiet.s.cancelled], [[], ['login-1']])

  // Still signed out: it goes on where it was, and the code that waited is delivered.
  const same = await open()
  changed(same)
  const waiting = same.code()
  assert.deepEqual(same.s.codes, [], 'not before the agent has answered')
  assert.equal(attemptOf(await waiting).url, PAGE)
  assert.deepEqual([same.s.codes, same.s.cancelled], [['login-1:right'], []])

  // Still being asked: the code can be sent again, and is not lost on an agent that is slow.
  const slow = await open()
  let answer = (_status: AccountStatus) => {}
  slow.s.account = () => new Promise(resolve => { answer = resolve })
  changed(slow)
  const notNow = await slow.code()
  assert.ok('problem' in notNow && notNow.code === 'codeNotTaken' && /is checking whether/.test(notNow.problem), JSON.stringify(notNow))
  assert.equal((await slow.service.cancel({ id: 'x', phone: 'jane' }) as { code: string }).code, 'ended')
  await until(() => answer.length === 1)
  answer(signedOut(PASTE))
  await eventually(async () => refusal(await slow.code()) === 'attempt checking')
  assert.deepEqual(slow.s.codes, ['login-1:right'])

  // Slow every time, and with nothing to say: the code sent again goes by the answer that came since, not by a new one.
  const slower = await open()
  let asked = 0
  slower.s.account = () => new Promise(resolve => { asked++; answer = resolve })
  assert.equal(refusal(await slower.code()), 'codeNotTaken')
  answer(signedOut(PASTE))
  await eventually(async () => refusal(await slower.code()) === 'attempt checking')
  assert.deepEqual([slower.s.codes, asked], [['login-1:right'], 1])

  // But not by one from minutes ago: the person may have signed in at the terminal since, and nobody said so.
  const stale = await open()
  stale.s.account = () => new Promise(resolve => { answer = resolve })
  assert.equal(refusal(await stale.code()), 'codeNotTaken')
  answer(signedOut(PASTE))
  await new Promise(resolve => setImmediate(resolve))
  stale.later(5 * 60_000)
  stale.s.account = async () => held
  assert.equal(attemptOf(await stale.code()).step, 'done')
  assert.deepEqual(stale.s.codes, [])

  // On its way when the account moves: the last look before the agent keeps it out.
  const late = await open()
  late.s.deliver = async () => { late.s.status = held; changed(late) }
  assert.equal(refusal(await late.code()), 'codeNotTaken')
  await until(() => late.s.cancelled.length === 1)
  assert.deepEqual([(await late.row()).attempt!.step, late.s.codes], ['done', []])

  // It cannot say, or its account never rests: a sign-in that works may be there.
  for (const never of ['unchecked', 'moving'] as const) {
    const lost = await open()
    lost.s.account = async () => {
      if (never === 'moving') changed(lost)
      return { ...signedOut(PASTE), ...(never === 'unchecked' ? { unchecked: true as const } : {}) }
    }
    changed(lost)
    await until(() => lost.s.cancelled.length === 1)
    const over = attemptOf(await lost.code())
    assert.equal(over.step, 'failed')
    assert.match(over.error!, /did not say whether it is signed in/)
    assert.deepEqual(lost.s.codes, [], never)
  }
})

test('an account that moves before a sign-in has its name keeps the page back until the agent has said more', async () => {
  for (const now of ['in', 'out'] as const) {
    const { s, service, start, says, row } = rig()
    let asked = 0
    s.account = async () => { asked++; return asked > 1 && now === 'in' ? { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [DEVICE] } : signedOut(DEVICE) }
    s.login = async () => {
      service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA })
      return { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' }
    }
    const attempt = attemptOf(await start())
    assert.deepEqual([attempt.step, attempt.url, asked], now === 'in' ? ['done', undefined, 2] : ['open', PAGE, 2])
    assert.deepEqual(s.cancelled, now === 'in' ? ['login-1'] : [])
    if (now === 'in') continue
    says({ loginId: 'login-1', success: true })
    assert.equal((await row()).attempt!.step, 'done')
  }
})

test('neither the page nor the code to type is shown while an agent is asked again', async () => {
  const { s, service, start, row } = rig({ startAnswerMs: 20 })
  let answer = (_status: AccountStatus) => {}
  s.login = async () => {
    service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA })
    s.account = () => new Promise(resolve => { answer = resolve })
    return { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' }
  }
  const attempt = attemptOf(await start())
  assert.deepEqual([attempt.step, attempt.url, attempt.code], ['starting', undefined, undefined])
  s.account = async () => s.status
  answer(s.status)
  await eventually(async () => (await row()).attempt!.step === 'open')
  const open = (await row()).attempt!
  assert.deepEqual([open.url, open.code], [PAGE, 'ABCD-1234'])
})

test('a sign-in an agent started without asking whether it still may is stopped', async () => {
  const { s, start } = rig()
  s.asks = false
  assert.equal(attemptOf(await start()).step, 'failed')
  assert.deepEqual([s.logins, s.cancelled], [['device'], ['login-1']])

  // Also when the phone may no longer ask by the time that agent answers.
  const gone = rig()
  gone.s.asks = false
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  gone.s.login = async () => { await held; return { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' } }
  const asked = gone.start()
  await until(() => gone.s.logins.length === 1)
  gone.devices(() => gone.tiers.set('jane', ['read']))
  release()
  await assert.rejects(asked)
  await until(() => gone.s.cancelled.length === 1)
})

test('asking an agent again comes to an end, whenever its account moves', async () => {
  // So many turns after each answer: while it is read, before anything is done with it, or right after.
  for (let late = 0; late < 10; late++) {
    const { s, service, start, row } = rig()
    await start()
    let reads = 0
    s.account = () => {
      let turn = 0
      const later = () => { if (turn++ === late) service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA }); else queueMicrotask(later) }
      if (++reads < 100) queueMicrotask(later)
      return Promise.resolve(s.status)
    }
    service.observe(ALPHA, { type: 'account/changed', runtime: ALPHA })
    await until(() => reads >= 100 || s.cancelled.length === 1)
    assert.ok(reads <= 30, `${reads} reads, ${late} turns late`)
    assert.equal((await row()).attempt!.step, 'failed')
  }
})

test('the computer’s own sign-in keeps its words while a phone’s is only being prepared', async () => {
  const { s, service, start } = rig()
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let preparing = false
  s.prepare = () => { preparing = true; return held }
  const asked = start()
  await until(() => preparing)
  assert.equal(service.forOthers(ALPHA, { type: 'account/loginCompleted', runtime: ALPHA, loginId: 'the computer’s own', success: false, error: 'It said why.' }).error, 'It said why.')
  release()
  attemptOf(await asked)
})

test('an ended sign-in holds on to nothing the agent gave, however it ended', async () => {
  for (const how of ['done', 'failed', 'cancelled', 'removed'] as const) {
    const { s, service, start, says, row } = rig()
    let given: WeakRef<LoginStart> | undefined
    s.login = async () => { const flow: LoginStart = { type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' }; given = new WeakRef(flow); return flow }
    const { id } = attemptOf(await start())
    if (how === 'done') says({ loginId: 'login-1', success: true })
    if (how === 'failed') says({ loginId: 'login-1', success: false })
    if (how === 'cancelled') await service.cancel({ id, phone: 'jane' })
    if (how === 'removed') service.agentRemoved(ALPHA)
    assert.equal((await row()).attempt!.step, how === 'done' ? 'done' : 'failed')
    await collectGarbage()
    assert.equal(given!.deref(), undefined, how)
    assert.deepEqual(s.cancelled, how === 'cancelled' || how === 'removed' ? ['login-1'] : [], 'and an agent that is through is told nothing')
  }
})

test('a phone that may no longer ask starts nothing, however late the agent is told', async () => {
  const { s, start, tiers, devices } = rig({ startAnswerMs: 20 })
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  let preparing = false
  s.prepare = () => { preparing = true; return held }
  const asked = start().catch((error: { wireCode?: string }) => error.wireCode)
  await until(() => preparing)
  devices(() => tiers.set('jane', ['read']))
  release()
  assert.equal(await asked, 'tierNotGranted')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual([s.logins, s.cancelled], [[], []])
})

test('a resting agent is woken before it is signed in, so a sign-in made at a terminal since is not replaced', async () => {
  const { s, row, start } = rig({ agents: [agent({ resting: true })] })
  s.account = async () => s.started ? { accounts: [{ kind: 'agent', label: 'Signed in' }], signInMethods: [DEVICE] } : s.status
  assert.equal((await row()).state, 'needed')
  assert.equal(refusal(await start()), 'signedIn')
  assert.deepEqual([s.started, s.logins], [1, []])
})

test('an agent that has not run is started only when it is asked about alone', async () => {
  const { s, service } = rig({ agents: [agent({ resting: true })] })
  s.account = async () => { if (!s.started) throw new Error('Start the agent first.'); return s.status }
  assert.equal((await service.list({ phone: 'jane' })).agents[0]!.state, 'unknown')
  assert.equal(s.started, 0)
  const asked = (await service.list({ phone: 'jane', agent: 'alpha' })).agents
  assert.equal(asked.length, 1)
  assert.deepEqual([asked[0]!.state, asked[0]!.ways.length, s.started], ['needed', 2, 1])
  // One that rests on an answer that says neither is started and asked too.
  const quiet = rig({ agents: [agent({ resting: true })] })
  quiet.s.account = async () => quiet.s.started ? quiet.s.status : { ...quiet.s.status, unasked: true }
  assert.equal((await quiet.row()).state, 'unknown')
  assert.deepEqual([(await quiet.service.list({ phone: 'jane', agent: 'alpha' })).agents[0]!.state, quiet.s.started], ['needed', 1])
})

test('a sign-in gives its page and code to the phone that started it, and to no other', async () => {
  const { s, service, says, start, row } = rig()
  const open = attemptOf(await start())
  assert.deepEqual([open.step, open.url, open.code, open.takesCode], ['open', PAGE, 'ABCD-1234', undefined])
  assert.equal((await row()).attempt!.code, 'ABCD-1234')
  const theirs = await row('other')
  assert.deepEqual([theirs.attempt, theirs.busy], [undefined, true])
  assert.equal(refusal(await start('other')), 'busy')
  assert.equal(refusal(await service.cancel({ id: open.id, phone: 'other' })), 'ended')
  assert.equal(refusal(await service.code({ id: open.id, code: 'x', phone: 'other' })), 'ended')
  assert.equal(attemptOf(await start()).id, open.id, 'asking again answers with the open one')
  assert.equal(s.logins.length, 1)

  says({ loginId: 'someone-elses', success: false })
  assert.equal((await row()).attempt!.step, 'open')
  says({ loginId: 'login-1', success: true })
  const done = (await row()).attempt!
  assert.deepEqual([done.step, done.url, done.code, done.error], ['done', undefined, undefined, undefined])
  assert.equal((await row('other')).busy, undefined)
  assert.ok(!s.logged.some(line => line.includes('ABCD') || line.includes('auth.example.com')), 'no page or code in the log')
  assert.ok(s.logged.some(line => line.includes('"device":"jane"')), 'who signed the agent in is')
})

test('a failure, a time limit and a cancel each end it with a sentence', async t => {
  const { s, service, says, start, row } = rig()
  await start()
  says({ loginId: 'login-1', success: false, error: 'Refused for dev@example.com at /home/jane/.agent/auth.json' })
  const failed = (await row()).attempt!
  assert.equal(failed.step, 'failed')
  assert.match(String(failed.error), /^Refused for/)
  assert.doesNotMatch(String(failed.error), /example\.com|\/home\/jane/)

  const second = attemptOf(await start())
  const cancelled = attemptOf(await service.cancel({ id: second.id, phone: 'jane' }))
  assert.deepEqual([cancelled.step, cancelled.error, cancelled.url], ['failed', 'You cancelled this sign-in.', undefined])
  assert.deepEqual(s.cancelled, ['login-2'])
  says({ loginId: 'login-2', success: false, error: 'cancelled' })
  assert.equal((await row()).attempt!.error, 'You cancelled this sign-in.')
  assert.equal(attemptOf(await service.cancel({ id: second.id, phone: 'jane' })).step, 'failed', 'cancelling twice says the same')

  const brief = rig({ waitMs: 20 })
  t.after(() => brief.service.close())
  await brief.start()
  await until(() => brief.s.cancelled.length === 1)
  assert.match((await brief.row()).attempt!.error ?? '', /ran out of time/)
})

test('a second way replaces the first', async () => {
  const { s, start } = rig()
  const first = attemptOf(await start('jane', 'device'))
  const second = attemptOf(await start('jane', 'page'))
  assert.notEqual(second.id, first.id)
  assert.deepEqual(s.cancelled, ['login-1'])
  assert.deepEqual(s.logins, ['device', 'page'])
})

test('two phones asking at once start one sign-in', async () => {
  const { s, start } = rig()
  const answers = await Promise.all([start('jane'), start('other'), start('jane')])
  assert.deepEqual(answers.map(refusal), ['attempt open', 'busy', 'attempt open'])
  assert.equal(s.logins.length, 1)
})

test('a pasted code goes to the agent, and a refused one is asked for again', async () => {
  const { s, service, says, start, row } = rig()
  const open = attemptOf(await start('jane', 'page'))
  assert.equal(refusal(await service.code({ id: open.id, code: 'early', phone: 'jane' })), 'codeNotTaken')
  service.observe(ALPHA, { type: 'account/loginAwaitsCode', runtime: ALPHA, loginId: 'login-1' })
  assert.equal((await row()).attempt!.takesCode, true)
  assert.equal(attemptOf(await service.code({ id: open.id, code: '  right#code \n', phone: 'jane' })).step, 'checking')
  assert.deepEqual(s.codes, ['login-1:right#code'])
  assert.equal(refusal(await service.code({ id: open.id, code: 'twice', phone: 'jane' })), 'codeNotTaken', 'one at a time')
  service.observe(ALPHA, { type: 'account/loginAwaitsCode', runtime: ALPHA, loginId: 'login-1', refused: true })
  const again = (await row()).attempt!
  assert.deepEqual([again.step, again.takesCode, again.codeRefused], ['open', true, true])

  s.submit = async code => { throw new Error(`cannot use ${code}`) }
  const refused = await service.code({ id: open.id, code: 'secret-one', phone: 'jane' })
  assert.equal(refusal(refused), 'codeNotTaken')
  assert.ok(!JSON.stringify(refused).includes('secret-one'), 'what was typed is never said back')
  s.submit = async () => {}
  await service.code({ id: open.id, code: 'last', phone: 'jane' })
  says({ loginId: 'login-1', success: true })
  assert.equal((await row()).attempt!.step, 'done')
  assert.ok(!s.logged.join().includes('right#code') && !s.logged.join().includes('secret-one'))
})

test('a slow agent is answered as starting, and its page follows', async () => {
  const { s, start, row, says } = rig({ startAnswerMs: 10 })
  let give = (_: LoginStart) => {}
  s.login = () => new Promise(resolve => { give = resolve })
  const starting = attemptOf(await start())
  assert.deepEqual([starting.step, starting.url], ['starting', undefined])
  give({ type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' })
  await eventually(async () => (await row()).attempt!.step === 'open')
  says({ loginId: null, success: true })
  assert.equal((await row()).attempt!.step, 'done', 'the agent is signed in, whichever flow it was')
})

test('an outcome that comes before the agent named its flow is kept', async () => {
  const { s, start, says } = rig()
  s.login = async () => { says({ loginId: 'login-1', success: true }); return { type: 'browser', loginId: 'login-1', url: PAGE } }
  assert.equal(attemptOf(await start('jane', 'page')).step, 'done')
})

test('a page a phone should not open is not passed on, and the agent is stopped', async () => {
  for (const url of [undefined, 'http://auth.example.com/', 'http://localhost:1455/callback', 'javascript:alert(1)', 'https://jane:word@auth.example.com/', 'not a page']) {
    const { s, start } = rig()
    s.login = async () => ({ type: 'browser', loginId: 'login-1', ...(url ? { url } : {}) })
    const answer = attemptOf(await start('jane', 'page'))
    assert.deepEqual([answer.step, answer.url], ['failed', undefined], String(url))
    assert.deepEqual(s.cancelled, ['login-1'], String(url))
  }
})

test('a phone that is removed or loses the permission loses its sign-in, even one still starting', async () => {
  for (const change of [(r: ReturnType<typeof rig>) => r.tiers.delete('jane'), (r: ReturnType<typeof rig>) => r.tiers.set('jane', ['read', 'run', 'answer'])]) {
    const r = rig()
    const open = attemptOf(await r.start())
    r.devices(() => change(r))
    assert.deepEqual(r.s.cancelled, ['login-1'])
    await assert.rejects(() => r.row(), { wireCode: 'tierNotGranted' })
    r.tiers.set('jane', ['signIn'])
    assert.equal(refusal(await r.service.cancel({ id: open.id, phone: 'jane' })), 'ended', 'allowed again, it starts afresh')

    const slow = rig({ startAnswerMs: 5_000 })
    let give = (_: LoginStart) => {}
    slow.s.login = () => new Promise(resolve => { give = resolve })
    const answer = slow.start()
    await until(() => slow.s.logins.length === 1)
    slow.devices(() => change(slow))
    await assert.rejects(answer, { wireCode: 'tierNotGranted' })
    give({ type: 'deviceCode', loginId: 'login-1', url: PAGE, code: 'ABCD-1234' })
    await until(() => slow.s.cancelled.length === 1)
  }
  const { service } = rig()
  for (const phone of [undefined, 'plain', 'stranger']) {
    await assert.rejects(() => service.list({ ...(phone ? { phone } : {}) }), { wireCode: phone ? 'tierNotGranted' : 'badInput' })
    await assert.rejects(() => service.start({ agent: 'alpha', way: 'device', ...(phone ? { phone } : {}) }))
    await assert.rejects(() => service.code({ id: 'x', code: 'y', ...(phone ? { phone } : {}) }))
    await assert.rejects(() => service.cancel({ id: 'x', ...(phone ? { phone } : {}) }))
  }
})

test('turning Mobile off ends an open sign-in', async () => {
  const { s, start, service, detach, attach } = rig()
  const open = attemptOf(await start())
  detach()
  assert.deepEqual(s.cancelled, ['login-1'])
  await assert.rejects(() => service.list({ phone: 'jane' }), { wireCode: 'badInput' })
  attach()
  assert.equal(refusal(await service.cancel({ id: open.id, phone: 'jane' })), 'ended')
})
