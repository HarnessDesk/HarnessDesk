import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime, type AcpLaunchDecision } from '@harnessdesk/adapter-acp'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { runtimeId, type LoginStart, type PhoneSignInAnswer, type PhoneSignInAttempt, type PhoneSignInList, type PhoneTier, type PhoneWorkSnapshot } from '@harnessdesk/protocol'

import { Logger, type Host } from '../src/index.js'
import { PHONE_POLICY } from '../src/phone-link.js'
import { UsageService } from '../src/usage/service.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { collectGarbage } from './fixtures/garbage.js'
import { halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/** A paired phone signing a real ACP agent in: the encrypted link, the whole Host, and the agent's own command. */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const CLI = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-agent-cli.mjs', import.meta.url))
const CODE = 'right-code-7f3a#state-91c2'
const METHODS = ['phone/signin/list', 'phone/signin/start', 'phone/signin/code', 'phone/signin/cancel']

/** `until`, for a condition that has to be asked for. */
const eventually = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 10_000
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('It never came to be.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const rig = async (t: TestContext, options: object = {}, again?: { home: string; at: string }, lookup?: () => Promise<void>) => {
  const home = again?.home ?? tempDir('hd-phone-signin-')
  const file = join(home, 'host.log')
  const logger = new Logger('test', { level: 'debug', console: false, file })
  const runtime = new AcpRuntime({ id: 'rig-agent', name: 'Rig Agent', command: process.execPath, args: [PEER], logger,
    env: { FAKE_ACP_SPAWNS: join(home, 'spawns') },
    // Some agents look for their program again, on the disk, inside each sign-in.
    ...(lookup ? { accountDependsOnLaunch: true, resolveLaunch: async (): Promise<AcpLaunchDecision> => { await lookup(); return { command: process.execPath, args: [PEER], version: null } } } : {}),
    account: { status: { command: process.execPath, args: [CLI, 'status'], env: { FAKE_CLI_KEEP: join(home, 'signed-in') } },
      login: { command: process.execPath, args: [CLI, 'login'], env: { FAKE_CLI_LOGINS: join(home, 'logins'), FAKE_CLI_KEEP: join(home, 'signed-in'), FAKE_CLI_LOGIN: 'paste', FAKE_CLI_CODE: CODE },
      pasteCode: 'Paste code here if prompted', pasteCodeRejected: 'Invalid code. Please make sure the full code was copied.' } } })
  const harness = await start({ ...options, logger, mobileEnabled: true, phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true } } as never, again?.at, runtime as unknown as FakeRuntime)
  t.after(() => stop(harness))
  const { host } = harness
  const pair = async (name: string, tiers?: readonly PhoneTier[]): Promise<{ phone: PhoneSim; id: string }> => {
    const phone = await PhoneSim.fromCode((await host.call('phone/pairing', {})).url)
    await phone.open((await host.call('phone/state', {})).port!, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, name)
    await eventually(async () => (await host.call('phone/state', {})).pending.length === 1)
    await host.call('phone/allow', { id: (await host.call('phone/state', {})).pending[0]!.id, ...(tiers ? { tiers } : {}) })
    await phone.next(m => m.t === 'enroll.ok')
    return { phone, id: (await host.call('phone/state', {})).devices.find(device => device.name === name)!.id }
  }
  const rowOf = async (phone: PhoneSim, params: object = {}) => {
    const reply = await phone.request('phone/signin/list', params)
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return (reply.result as PhoneSignInList).agents.find(one => one.agent === 'rig-agent')!
  }
  const attempt = (reply: { ok: boolean; result?: unknown }): PhoneSignInAttempt => {
    assert.equal(reply.ok, true, JSON.stringify(reply))
    const answer = reply.result as PhoneSignInAnswer
    assert.ok('attempt' in answer, JSON.stringify(answer))
    return answer.attempt
  }
  /** How many sign-in commands were started, whoever asked. */
  const commands = async (): Promise<number> => (await readFile(join(home, 'logins'), 'utf8').catch(() => '')).split('\n').length - 1
  /** A phone with an open sign-in, and how each sign-in on this host ended. */
  const signingIn = async () => {
    const ended: (string | undefined)[] = []
    host.addBroadcaster(notification => {
      if (notification.method === 'event' && notification.params.event.type === 'account/loginCompleted') ended.push(notification.params.event.success ? 'done' : notification.params.event.error ?? 'failed')
    })
    const { phone, id } = await pair('Jane’s phone', ['read', 'signIn'])
    attempt(await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' }))
    await eventually(async () => (await rowOf(phone)).attempt?.step === 'open')
    return { phone, id, ended }
  }
  return { harness, host, home, runtime, logger, file, pair, rowOf, attempt, signingIn, commands }
}

test('signing agents in is a permission of its own that no paired phone has by default', async t => {
  assert.deepEqual(METHODS.map(method => PHONE_POLICY.methods[method]), METHODS.map(() => 'signIn'))
  assert.equal(PHONE_POLICY.topics['signIns'], 'signIn')
  assert.ok(!PHONE_POLICY.defaultTiers.includes('signIn'))
  const { host, pair, rowOf } = await rig(t)
  const { phone, id } = await pair('Jane’s phone')
  const params: Record<string, object> = { 'phone/signin/list': {}, 'phone/signin/start': { agent: 'rig-agent', way: 'cli-browser' }, 'phone/signin/code': { id: 'x', code: 'y' }, 'phone/signin/cancel': { id: 'x' } }
  for (const method of METHODS) assert.equal((await phone.request(method, params[method]!)).error.code, 'tierNotGranted', method)
  // The window's own sign-in stays the window's, whatever a phone holds.
  await host.call('phone/device/update', { device: id, tiers: ['read', 'run', 'answer', 'signIn'] })
  for (const method of ['runtime/login', 'runtime/login/code', 'runtime/login/cancel', 'runtime/logout', 'runtime/account']) {
    assert.equal((await phone.request(method, {})).error.code, 'notOnPhoneSurface', method)
  }
  const row = await rowOf(phone)
  assert.deepEqual([row.name, row.state, row.ways], ['Rig Agent', 'needed', [{ id: 'cli-browser', label: 'Sign in in your browser' }]])
  // The window holds no phone, so it cannot act as one.
  await assert.rejects(() => host.call('phone/signin/list', {}), /Only a paired phone/)
  const bad = await phone.request('phone/signin/code', { id: 'x', code: 'typed-secret', extra: 1 })
  assert.deepEqual([bad.error.code, bad.error.message], ['badRequest', 'The request is not valid.'])
  phone.close()
})

test('a phone signs an agent in with the vendor’s page and a pasted code, and nothing keeps either', { timeout: 60_000 }, async t => {
  const { logger, file, pair, rowOf, attempt } = await rig(t)
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  const { phone: plain } = await pair('Other phone')
  const { phone: second } = await pair('Third phone', ['read', 'signIn'])
  // A phone reads the list again on each `signIns` event, so reading it may not make one.
  const quietToRead = async (sim: PhoneSim, when: string) => {
    await rowOf(sim)
    await new Promise(resolve => setTimeout(resolve, 300))
    const heard = () => sim.inbox.filter(m => m.t === 'evt' && m.topic === 'signIns').length
    const before = heard()
    for (let reads = 0; reads < 3; reads++) { await rowOf(sim); await sim.request('phone/signin/list', {}) }
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(heard(), before, `reading the list ${when} announced a change`)
  }
  await quietToRead(phone, 'while signed out')
  // What the phone says of itself is overwritten by the link, so it cannot speak for another.
  const first = attempt(await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser', phone: 'someone-else' }))
  await eventually(async () => (await rowOf(phone)).attempt?.takesCode === true)
  const open = (await rowOf(phone)).attempt!
  assert.equal(open.id, first.id)
  assert.match(open.url!, /^https:\/\//)
  const told = await phone.next(m => m.t === 'evt' && m.topic === 'signIns')
  assert.deepEqual(told.data, { v: 1 }, 'a change is told without its page or code')
  const theirs = await rowOf(second)
  assert.deepEqual([theirs.busy, theirs.attempt], [true, undefined])

  const checking = attempt(await phone.request('phone/signin/code', { id: open.id, code: CODE }))
  assert.ok(['checking', 'done'].includes(checking.step), checking.step)
  await eventually(async () => (await rowOf(phone)).attempt?.step === 'done')
  await eventually(async () => (await rowOf(phone)).state === 'signedIn')
  const signedIn = await rowOf(phone)
  assert.deepEqual([signedIn.attempt!.url, JSON.stringify(signedIn).includes('tester')], [undefined, false], 'signed in, and not as whom')
  assert.deepEqual((await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })).result.code, 'signedIn')
  await quietToRead(phone, 'once signed in')
  await assert.rejects(() => plain.next(m => m.t === 'evt' && m.topic === 'signIns', 200), 'a phone without the permission hears nothing')

  await logger.flush()
  await eventually(async () => /phone sign-in ended/.test(await readFile(file, 'utf8')))
  const log = await readFile(file, 'utf8')
  for (const secret of [...CODE.split('#'), open.url!]) assert.ok(!log.includes(secret), 'the log holds the page or the code')
  for (const one of [phone, plain, second]) one.close()
})

test('removing the phone on the connection it holds stops the sign-in it started', { timeout: 60_000 }, async t => {
  const { host, pair, rowOf, attempt } = await rig(t)
  const ended: string[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.event.type === 'account/loginCompleted') ended.push(String(notification.params.event.success))
  })
  const { phone, id } = await pair('Jane’s phone', ['read', 'signIn'])
  attempt(await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' }))
  await eventually(async () => (await rowOf(phone)).attempt?.step === 'open')
  await host.call('phone/revoke', { device: id })
  assert.equal((await phone.closedWith()).code, 4423)
  await until(() => ended.length === 1)
  assert.deepEqual(ended, ['false'])
})

test('an account the agent still lists is not replaced after a conversation was refused', { timeout: 60_000 }, async t => {
  const { host, home, runtime, pair, attempt } = await rig(t)
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  const start = () => phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })
  await writeFile(join(home, 'signed-in'), '')
  const asked = () => host.call('runtime/account', { runtime: runtimeId('rig-agent') })
  await eventually(async () => (await asked()).accounts.length === 1)
  const reads = t.mock.method(runtime, 'getAccount')
  const refuse = () => runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
  refuse()
  // The computer may read the account because of that. A second refusal in the same words tells nobody, so the phone's
  // read is the first after it.
  await new Promise(resolve => setTimeout(resolve, 300))
  if (reads.mock.callCount() === 0) await asked()
  refuse()
  assert.equal((await start()).result.code, 'signedIn', 'the command was asked, and still names an account')
  // Signed out for real, a phone may sign it in.
  await rm(join(home, 'signed-in'))
  refuse()
  assert.notEqual(attempt(await start()).step, 'failed')
  phone.close()
})

test('a refusal remembered from before a restart does not replace a listed account either', { timeout: 60_000 }, async t => {
  const before = await rig(t)
  await writeFile(join(before.home, 'signed-in'), '')
  const asked = () => before.host.call('runtime/account', { runtime: runtimeId('rig-agent') })
  await eventually(async () => (await asked()).accounts.length === 1)
  await halt(before.harness)
  // The computer asks again soon after a refusal, so the empty answer is on disk only when it stopped in between.
  const file = join(before.harness.stateDir, 'runtime-cache.json')
  const kept = JSON.parse(await readFile(file, 'utf8')) as { runtimes: Record<string, { account?: { accounts: unknown[] } }> }
  assert.equal(kept.runtimes['rig-agent']!.account!.accounts.length, 1)
  kept.runtimes['rig-agent']!.account!.accounts = []
  await writeFile(file, JSON.stringify(kept))

  const { pair, runtime } = await rig(t, {}, { home: before.home, at: before.harness.stateDir })
  const { phone } = await pair('Jane’s other phone', ['read', 'signIn'])
  const logins = t.mock.method(runtime, 'login')
  assert.equal((await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })).result.code, 'signedIn')
  assert.equal(logins.mock.callCount(), 0)
  phone.close()
})

test('an agent whose command cannot say is not one that needs a sign-in, also after a restart', { timeout: 60_000 }, async t => {
  const before = await rig(t)
  await writeFile(join(before.home, 'signed-in'), 'unsure')
  const { phone } = await before.pair('Jane’s phone', ['read', 'signIn'])
  const asked = () => before.host.call('runtime/account', { runtime: runtimeId('rig-agent') })
  await eventually(async () => (await asked()).unasked === true)
  assert.equal((await before.rowOf(phone)).state, 'unknown')
  // Refused for want of a sign-in, it needs one for as long as its command cannot say otherwise.
  before.runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
  for (let reads = 0; reads < 3; reads++) { await asked(); assert.equal((await before.rowOf(phone)).state, 'needed', `read ${reads}`) }
  await writeFile(join(before.home, 'signed-in'), 'in')
  await eventually(async () => (await asked()).accounts.length === 1)
  assert.equal((await before.rowOf(phone)).state, 'signedIn')
  await writeFile(join(before.home, 'signed-in'), 'unsure')
  await eventually(async () => (await asked()).unasked === true)
  phone.close()
  await halt(before.harness)
  const kept = JSON.parse(await readFile(join(before.harness.stateDir, 'runtime-cache.json'), 'utf8')) as { runtimes: Record<string, { account?: { unchecked?: boolean } }> }
  assert.equal(kept.runtimes['rig-agent']!.account!.unchecked, true, 'what is kept says that nobody knows')

  const after = await rig(t, {}, { home: before.home, at: before.harness.stateDir })
  const { phone: again } = await after.pair('Jane’s other phone', ['read', 'signIn'])
  assert.equal((await after.rowOf(again)).state, 'unknown')
  // Its command can say again, and then the phone hears what it says.
  await writeFile(join(before.home, 'signed-in'), 'in')
  await eventually(async () => (await after.rowOf(again, { agent: 'rig-agent' })).state === 'signedIn')
  again.close()
})

test('turning phone access off ends sign-ins at once, whatever else is still finishing', { timeout: 60_000 }, async t => {
  const { host, runtime, pair, rowOf, attempt } = await rig(t)
  const ended: string[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.event.type === 'account/loginCompleted') ended.push(String(notification.params.event.success))
  })
  const logins = t.mock.method(runtime, 'login')
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  attempt(await phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' }))
  await eventually(async () => (await rowOf(phone)).attempt?.step === 'open')

  // A request the host is still answering keeps the link from closing at once.
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const reads = t.mock.method(runtime, 'getAccount', async () => { await held; return { accounts: [], signInMethods: [] } })
  void phone.request('phone/signin/list', { agent: 'rig-agent' }).catch(() => {})
  await until(() => reads.mock.callCount() > 0)
  // The phone is on the vendor's page and no longer connected, so nothing about its connection is left to change.
  phone.close()
  await eventually(async () => (await host.call('phone/state', {})).devices[0]!.route === null)
  const off = host.call('app/features/set', { feature: 'mobile', enabled: false })
  await until(() => ended.length === 1)
  assert.deepEqual(ended, ['false'], 'stopped while the link was still closing')
  release()
  await off
  assert.equal(logins.mock.callCount(), 1)
})

test('a sign-in still starting when phone access goes off never reaches the agent', { timeout: 60_000 }, async t => {
  const { host, runtime, pair } = await rig(t)
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  const logins = t.mock.method(runtime, 'login')
  const answer = await host.call('runtime/account', { runtime: runtimeId('rig-agent') })
  assert.deepEqual([answer.accounts.length, answer.unchecked, answer.signInMethods.length > 0], [0, undefined, true], 'nothing but phone access is in the way')
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const reads = t.mock.method(runtime, 'getAccount', async () => { await held; return answer })
  void phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' }).catch(() => {})
  await until(() => reads.mock.callCount() > 0)
  const off = host.call('app/features/set', { feature: 'mobile', enabled: false })
  await phone.closedWith()
  release()
  await off
  assert.equal(logins.mock.callCount(), 0)
})

test('a sign-in ends with its phone’s permission also when its agent is gone and will not start again', { timeout: 60_000 }, async t => {
  const { host, home, runtime, signingIn } = await rig(t)
  const { id, ended } = await signingIn()
  const starts = t.mock.method(runtime, 'start', async () => { throw new Error('It will not start.') })
  process.kill(Number((await readFile(join(home, 'spawns'), 'utf8')).trim().split('\n').at(-1)), 'SIGKILL')
  await until(() => runtime.health().state === 'unavailable')
  const before = starts.mock.callCount()
  await host.call('phone/device/update', { device: id, tiers: ['read'] })
  await until(() => ended.length === 1)
  assert.deepEqual(ended, ['failed'], 'its command was stopped, and a window hears that without the agent’s words')
  assert.equal(starts.mock.callCount(), before, 'ending it starts nothing')
})

test('a sign-in ends where it was started, also when that agent was removed or the host stops', { timeout: 60_000 }, async t => {
  for (const goes of ['removed', 'stopped'] as const) {
    const { host, runtime, signingIn } = await rig(t)
    await signingIn()
    const completed: boolean[] = []
    runtime.subscribe(event => { if (event.type === 'account/loginCompleted') completed.push(event.success) })
    if (goes === 'stopped') await host.dispose()
    else await host.unregister(runtimeId('rig-agent'))
    await until(() => completed.length === 1)
    assert.deepEqual(completed, [false], goes)
  }
})

test('a phone that loses its permission while the computer prepares starts no sign-in', { timeout: 60_000 }, async t => {
  const { host, pair, commands } = await rig(t)
  const { phone, id } = await pair('Jane’s phone', ['read', 'signIn'])
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const preparing = t.mock.method(UsageService.prototype, 'forgetHistory', () => held)
  const asked = phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })
  await until(() => preparing.mock.callCount() > 0)
  await host.call('phone/device/update', { device: id, tiers: ['read'] })
  release()
  assert.equal((await asked).ok, false)
  assert.equal(await commands(), 0)
  phone.close()
})

test('an agent removed while the computer prepares starts no sign-in', { timeout: 60_000 }, async t => {
  const { host, runtime, pair, commands } = await rig(t)
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const preparing = t.mock.method(UsageService.prototype, 'forgetHistory', () => held)
  const asked = phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })
  await until(() => preparing.mock.callCount() > 0)
  const starts = t.mock.method(runtime, 'start', async () => {})
  const removed = host.unregister(runtimeId('rig-agent'))
  // Not every agent goes on saying it is ready once it was stopped.
  t.mock.method(runtime, 'health', () => ({ state: 'idle' }))
  release()
  await removed
  const answer = (await asked).result as PhoneSignInAnswer
  assert.ok('attempt' in answer && answer.attempt.step === 'failed', JSON.stringify(answer))
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual([starts.mock.callCount(), await commands()], [0, 0], 'nor is the agent started again')
  phone.close()
})

test('an agent signed in at the computer while a phone’s sign-in is prepared is left as it is', { timeout: 60_000 }, async t => {
  const { host, pair, commands } = await rig(t)
  const { phone } = await pair('Jane’s phone', ['read', 'signIn'])
  let waits = false
  host.addBroadcaster(notification => { if (notification.method === 'event' && notification.params.event.type === 'account/loginAwaitsCode') waits = true })
  const own = await host.call('runtime/login', { runtime: runtimeId('rig-agent'), method: 'cli-browser' })
  // It says that it takes a code in its answer, or in an event when it asks after that.
  await until(() => waits || (own.type === 'browser' && own.pasteCode === true))
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const preparing = t.mock.method(UsageService.prototype, 'forgetHistory', () => held)
  const asked = phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })
  await until(() => preparing.mock.callCount() > 0)
  await host.call('runtime/login/code', { runtime: runtimeId('rig-agent'), loginId: own.loginId, code: CODE })
  await eventually(async () => (await host.call('runtime/account', { runtime: runtimeId('rig-agent') })).accounts.length === 1)
  release()
  assert.equal((await asked).result.code, 'signedIn')
  assert.equal(await commands(), 1, 'only the computer’s own')
  phone.close()
})

test('nothing is started when a phone’s right or the account goes while the agent itself prepares', { timeout: 60_000 }, async t => {
  for (const goes of ['permission', 'agent', 'account'] as const) {
    let lookups = 0
    let holds = false
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const { host, home, runtime, pair, rowOf, commands } = await rig(t, {}, undefined, async () => { lookups++; if (holds) await held })
    const { phone, id } = await pair('Jane’s phone', ['read', 'signIn'])
    await eventually(async () => (await rowOf(phone)).ways.length === 1)
    const login = runtime.login.bind(runtime)
    let entered = false
    runtime.login = (method, beforeStart) => { entered = holds = true; lookups = 0; return login(method, beforeStart) }
    const asked = phone.request('phone/signin/start', { agent: 'rig-agent', way: 'cli-browser' })
    await until(() => entered && lookups > 0)
    let removed: Promise<unknown> | undefined
    if (goes === 'permission') await host.call('phone/device/update', { device: id, tiers: ['read'] })
    if (goes === 'agent') removed = host.unregister(runtimeId('rig-agent'))
    if (goes === 'account') {
      await writeFile(join(home, 'signed-in'), 'in')
      runtime.emit({ type: 'account/changed', runtime: runtimeId('rig-agent') })
    }
    holds = false
    release()
    const answer = await asked
    if (goes === 'account') assert.equal(answer.result.code, 'signedIn')
    await removed
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(await commands(), 0, goes)
    phone.close()
  }
})

test('an account signed in without saying so ends a phone’s open sign-in, and its code does not go in', { timeout: 60_000 }, async t => {
  const { home, runtime, signingIn, rowOf } = await rig(t)
  const { phone, ended } = await signingIn()
  const { id } = (await rowOf(phone)).attempt!
  await writeFile(join(home, 'signed-in'), 'another')
  // What the adapter says when a sign-in that was given up is finished after all.
  runtime.emit({ type: 'account/changed', runtime: runtimeId('rig-agent') })
  const answer = (await phone.request('phone/signin/code', { id, code: CODE })).result as PhoneSignInAnswer
  assert.ok('attempt' in answer && answer.attempt.step === 'done', JSON.stringify(answer))
  await until(() => ended.length === 1)
  assert.deepEqual(ended, ['failed'], 'the phone’s own command was stopped')
  assert.equal(await readFile(join(home, 'signed-in'), 'utf8'), 'another', 'and the account there is left as it is')
  phone.close()
})

test('a pasted code is looked at once more where it is handed over', { timeout: 60_000 }, async t => {
  const { home, runtime, signingIn, rowOf } = await rig(t)
  const { phone, ended } = await signingIn()
  const { id } = (await rowOf(phone)).attempt!
  const submit = runtime.submitLoginCode.bind(runtime)
  // The last moment before the adapter has it: everything the host waits for is over.
  runtime.submitLoginCode = async (...given: Parameters<typeof submit>) => {
    await writeFile(join(home, 'signed-in'), 'another')
    runtime.emit({ type: 'account/changed', runtime: runtimeId('rig-agent') })
    return submit(...given)
  }
  assert.equal((await phone.request('phone/signin/code', { id, code: CODE })).result.code, 'codeNotTaken')
  await until(() => ended.length === 1)
  assert.equal((await rowOf(phone)).attempt!.step, 'done')
  assert.equal(await readFile(join(home, 'signed-in'), 'utf8'), 'another', 'the code did not reach the command, which would have written here')
  phone.close()
})

test('the computer keeps neither the page nor the agent’s answer once a phone’s sign-in is over', { timeout: 60_000 }, async t => {
  const { runtime, signingIn, rowOf } = await rig(t)
  const login = runtime.login.bind(runtime)
  let given: WeakRef<LoginStart> | undefined
  runtime.login = async (method, beforeStart) => { const flow = await login(method, beforeStart); given = new WeakRef(flow); return flow }
  const { phone } = await signingIn()
  await phone.request('phone/signin/cancel', { id: (await rowOf(phone)).attempt!.id })
  assert.equal((await rowOf(phone)).attempt!.step, 'failed')
  await collectGarbage()
  assert.equal(given!.deref(), undefined)
  phone.close()
})

test('an agent is not put to rest while a phone is signing it in', { timeout: 60_000 }, async t => {
  const { runtime, signingIn, host } = await rig(t, { idleStopMs: 25 })
  const { phone, id } = await signingIn()
  const rests = t.mock.method(runtime, 'stopForIdle')
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.deepEqual([rests.mock.callCount(), runtime.health().state], [0, 'ready'])
  await host.call('phone/device/update', { device: id, tiers: ['read'] })
  await until(() => rests.mock.callCount() > 0)
  phone.close()
})

/** One account's row: a scripted agent under the name the desk shows for it. */
const accountRow = (id: string, name: string, capabilities: object = {}): FakeRuntime => {
  const runtime = new FakeRuntime({ id: runtimeId(id), name, capabilities })
  Object.assign(runtime.info, { presentation: { ...runtime.info.presentation, name } })
  return runtime
}
const LINKED = { mobileEnabled: true, phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true } }
const phoneOn = async (host: Host, tiers: readonly PhoneTier[]): Promise<PhoneSim> => {
  const phone = await PhoneSim.fromCode((await host.call('phone/pairing', {})).url)
  await phone.open((await host.call('phone/state', {})).port!, phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  await eventually(async () => (await host.call('phone/state', {})).pending.length === 1)
  await host.call('phone/allow', { id: (await host.call('phone/state', {})).pending[0]!.id, tiers })
  await phone.next(m => m.t === 'enroll.ok')
  return phone
}
const namesOn = async (phone: PhoneSim): Promise<string[][]> =>
  ((await phone.request('phone/signin/list', {})).result as PhoneSignInList).agents.map(one => [one.agent, one.name])

test('an account a person named reaches a phone by its number, not by that name', { timeout: 60_000 }, async t => {
  // The last one's own record cannot be read: what it is an account of is not known, and its name is still a typed one.
  const harness = await start({ ...LINKED, accounts: { canAdd: () => true, isAccountRow: (info: { id: string }) => info.id !== 'alpha',
    slotOf: (info: { id: string }) => info.id === 'alpha-7a8b9c' ? null : { agent: runtimeId('alpha'), home: null, removable: info.id !== 'alpha', asksName: true } } } as never, undefined, accountRow('alpha', 'Agent Alpha'))
  t.after(() => stop(harness))
  const { host } = harness
  host.register(accountRow('alpha-1a2b3c', 'Acme payroll'))
  // It looks like a name the desk gives, and nothing tells that a person typed it.
  host.register(accountRow('alpha-4d5e6f', 'Agent Alpha 4155550100'))
  host.register(accountRow('alpha-7a8b9c', 'Acme travel'))
  const phone = await phoneOn(host, ['signIn'])
  assert.deepEqual(await namesOn(phone), [['alpha', 'Agent Alpha'], ['alpha-1a2b3c', 'Agent Alpha (account 2)'], ['alpha-4d5e6f', 'Agent Alpha (account 3)'], ['alpha-7a8b9c', 'Agent']])
  phone.close()
})

/** Accounts nobody names: every one of them is shown by the agent's own name. */
const UNNAMED = { canAdd: () => true, slotOf: (info: { id: string }) => ({ agent: runtimeId(info.id.split('-')[0]!), home: null, removable: info.id.includes('-') }) }

test('an account keeps its number wherever it is told, signed out or in, until one before it is removed', { timeout: 60_000 }, async t => {
  const at = tempDir('hd-phone-signin-')
  // The prices the ledger would otherwise ask the network for: cached, fresh and empty.
  await mkdir(join(at, 'cache'), { recursive: true })
  await writeFile(join(at, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const own = (id: string, name = 'Agent Alpha'): FakeRuntime => {
    const runtime = accountRow(id, name, { account: true, metered: true })
    runtime.signInDriveable = true
    runtime.setHealth({ state: 'ready' })
    // Signed out, it has no allowance to say.
    runtime.getRateLimits = async () => runtime.loggedOut ? null : { hasCredits: true, unlimited: false, balance: 42 }
    return runtime
  }
  const harness = await start({ ...LINKED, accounts: UNNAMED } as never, at, own('alpha'))
  t.after(() => stop(harness))
  const { host } = harness
  const second = own('alpha-1a2b3c')
  for (const one of [second, own('alpha-4d5e6f'), own('alpha-7a8b9c'), own('beta', 'Agent Beta')]) host.register(one)
  const phone = await phoneOn(host, ['read', 'signIn'])

  /** What every place that tells an account by a number calls it, by the account's own id. */
  const told = async () => {
    let desk: PhoneWorkSnapshot | undefined
    // Usage is left out until the desk's first scan is done.
    await eventually(async () => (desk = (await phone.request('workspace/read', { refreshUsage: true })).result as PhoneWorkSnapshot).usage !== undefined)
    const usage = desk!.usage!.runtimes, by = (rows: readonly (readonly [string, string | undefined])[]) => Object.fromEntries([...rows].sort(([a], [b]) => a < b ? -1 : 1))
    const lead = (await host.call('lead/usage/summary', {})).accounts
    return {
      signIns: by((await namesOn(phone)).map(([id, name]) => [id!, name])),
      usage: by(usage.map(row => [row.id, row.name])),
      newChat: by(desk!.agents!.map(one => [one.id, one.name])),
      browser: by(desk!.agents!.map(one => [one.id, one.agent])),
      // The Lead is given no id, so its rows are read beside Usage's: both list what `trackedUsage` answers, in its order.
      lead: by(lead.map((account, n) => [usage[n]!.id, account.label])),
      order: usage.map(row => row.id),
    }
  }
  const numbered = (say: (n: number) => string, beta: string, ids: readonly string[]) =>
    ({ ...Object.fromEntries(ids.map((id, n) => [id, say(n + 1)])), beta })
  const all = (ids: readonly string[]) => ({
    signIns: numbered(n => `Agent Alpha (account ${n})`, 'Agent Beta', ids),
    usage: numbered(n => `Agent Alpha ${n}`, 'Agent Beta', ids),
    newChat: numbered(n => `Agent Alpha (account ${n})`, 'Agent Beta', ids),
    browser: numbered(n => n === 1 ? 'Agent Alpha' : `Agent Alpha ${n}`, 'Agent Beta', ids),
    lead: numbered(n => `Agent Alpha · account ${n}`, 'Agent Beta', ids),
  })
  const four = ['alpha', 'alpha-1a2b3c', 'alpha-4d5e6f', 'alpha-7a8b9c']
  // Before anything is read the sign-in page already says the same numbers.
  assert.deepEqual(Object.fromEntries(await namesOn(phone)), all(four).signIns)
  await host.call('usage/refresh', {})
  assert.deepEqual(await told(), { ...all(four), order: [...four, 'beta'] })

  await host.call('runtime/logout', { runtime: second.info.id })
  await host.call('usage/refresh', {})
  // Usage lists one it cannot read last, as before. Its number goes with it.
  assert.deepEqual(await told(), { ...all(four), order: ['alpha', 'alpha-4d5e6f', 'alpha-7a8b9c', 'beta', 'alpha-1a2b3c'] })

  second.loggedOut = false
  second.emit({ type: 'account/loginCompleted', runtime: second.info.id, loginId: null, success: true })
  await host.call('usage/refresh', {})
  assert.deepEqual(await told(), { ...all(four), order: [...four, 'beta'] })

  // What an older desk sent while the second was signed out: numbers by the order of the list, and in the ids. A phone
  // keeps these rows until this desk's first reading, and takes a row by the agent's id, else the only one of its name.
  const kept = [['alpha', 'Agent Alpha 1'], ['alpha-4d5e6f:2', 'Agent Alpha 2'], ['alpha-7a8b9c:3', 'Agent Alpha 3'], ['beta', 'Agent Beta'], ['alpha-1a2b3c:4', 'Agent Alpha 4']] as const
  for (const [id, name] of Object.entries((await told()).newChat)) {
    const named = kept.filter(row => row[1] === name), row = kept.find(one => one[0] === id) ?? (named.length === 1 ? named[0] : undefined)
    assert.ok(row === undefined || row[0].replace(/:\d+$/, '') === id, `${id} is given the figures of ${row?.[0]}`)
  }

  // One the person takes off Usage is not on it, and moves no other's number.
  await host.call('app/state/set', { patch: { usageOff: [second.info.id] } })
  const without = await told(), { 'alpha-1a2b3c': _off, ...listed } = all(four).usage as Record<string, string>
  assert.deepEqual([without.usage, without.signIns, without.newChat], [listed, all(four).signIns, all(four).newChat])
  await host.call('app/state/set', { patch: { usageOff: [] } })

  // Removing one is all that moves a number, and only those after it.
  await host.unregister(second.info.id)
  await host.call('usage/refresh', {})
  const three = ['alpha', 'alpha-4d5e6f', 'alpha-7a8b9c']
  assert.deepEqual(await told(), { ...all(three), order: [...three, 'beta'] })
  phone.close()
})

test('a sign-in from a phone reaches the account its row is of', { timeout: 60_000 }, async t => {
  const rows = ['alpha', 'alpha-1a2b3c', 'alpha-4d5e6f'].map(id => {
    const runtime = accountRow(id, 'Agent Alpha', { account: true })
    runtime.loggedOut = id !== 'alpha'
    runtime.getAccount = async () => ({ accounts: runtime.loggedOut ? [] : [{ kind: 'chatgpt', label: `${id}@example.com` }],
      signInMethods: [{ id: 'device', label: 'Sign in with a device code', flow: 'deviceCode' }] })
    runtime.login = async (method, beforeStart) => {
      beforeStart?.()
      runtime.logins.push(method)
      return { type: 'deviceCode', loginId: `login-${id}`, url: 'https://auth.example.com/device', code: 'ABCD-1234' }
    }
    return runtime
  })
  const harness = await start({ ...LINKED, accounts: UNNAMED } as never, undefined, rows[0])
  t.after(() => stop(harness))
  const { host } = harness
  for (const one of rows.slice(1)) host.register(one)
  const phone = await phoneOn(host, ['signIn'])
  const list = (await phone.request('phone/signin/list', {})).result as PhoneSignInList
  assert.deepEqual(list.agents.map(one => [one.agent, one.name, one.state]), [['alpha', 'Agent Alpha (account 1)', 'signedIn'],
    ['alpha-1a2b3c', 'Agent Alpha (account 2)', 'needed'], ['alpha-4d5e6f', 'Agent Alpha (account 3)', 'needed']])
  assert.ok(!JSON.stringify(list).includes('example.com'), 'never whose account it is')
  const chosen = list.agents.find(one => one.name === 'Agent Alpha (account 3)')!
  const answer = (await phone.request('phone/signin/start', { agent: chosen.agent, way: chosen.ways[0]!.id })).result as PhoneSignInAnswer
  assert.ok('attempt' in answer, JSON.stringify(answer))
  assert.deepEqual(rows.map(one => one.logins.length), [0, 0, 1])
  phone.close()
})
