import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import type { PhoneSignInAnswer, PhoneSignInAttempt, PhoneSignInList, PhoneTier } from '@harnessdesk/protocol'

import { Logger } from '../src/index.js'
import { PHONE_POLICY } from '../src/phone-link.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop, until } from './fixtures/harness.js'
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

const rig = async (t: TestContext) => {
  const home = tempDir('hd-phone-signin-')
  const file = join(home, 'host.log')
  const logger = new Logger('test', { level: 'debug', console: false, file })
  const runtime = new AcpRuntime({ id: 'rig-agent', name: 'Rig Agent', command: process.execPath, args: [PEER], logger,
    account: { status: { command: process.execPath, args: [CLI, 'status'], env: { FAKE_CLI_KEEP: join(home, 'signed-in') } },
      login: { command: process.execPath, args: [CLI, 'login'], env: { FAKE_CLI_KEEP: join(home, 'signed-in'), FAKE_CLI_LOGIN: 'paste', FAKE_CLI_CODE: CODE },
      pasteCode: 'Paste code here if prompted', pasteCodeRejected: 'Invalid code. Please make sure the full code was copied.' } } })
  const harness = await start({ logger, mobileEnabled: true, phoneLink: { host: '127.0.0.1', port: 0, includeLoopback: true } } as never, undefined, runtime as unknown as FakeRuntime)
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
  return { host, logger, file, pair, rowOf, attempt }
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
