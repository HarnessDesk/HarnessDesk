import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { PhoneSim } from '@harnessdesk/phone-link/sim'

import { HostConnection, managedCommand, phoneCommand, phoneSummary, printable, type CommandIo } from '../src/managed-commands.js'
import { runningManagedHost } from '../src/managed-host.js'
import { until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const fixture = new URL('./fixtures/managed-phone-rig.js', import.meta.url).pathname
const PASSPHRASE = 'placeholder words for a test'

interface Said { readonly code: number; readonly out: string; readonly err: string }
const rig = (t: TestContext) => {
  const home = tempDir('hd-managed-phone-')
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, HARNESSDESK_HOME: home, HARNESSDESK_NO_UPDATE_CHECK: '1', HARNESSDESK_CLOUD_URL: 'https://cloud.example.com' }
  const cli = (args: readonly string[], input = ''): Promise<Said> => new Promise(resolve => {
    const child = execFile(process.execPath, [fixture, home, ...args], { env, timeout: 40_000 }, (error, out, err) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }))
    child.stdin?.end(input)
  })
  const ok = async (...args: string[]): Promise<string> => {
    const said = await cli(args)
    assert.equal(said.code, 0, `${args.join(' ')}: ${said.err}${said.out}`)
    return said.out
  }
  t.after(async () => { await cli(['stop']) })
  const phonePort = async () => Number(/port (\d+)/.exec(await ok('phone', 'list'))?.[1])
  const pair = async (): Promise<PhoneSim> => {
    const url = /harnessdesk:\/\/\S+/.exec(await ok('phone', 'pair'))![0]
    const phone = await PhoneSim.fromCode(url)
    await phone.open(await phonePort(), phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
    const waiting = /Waiting for your answer:\n {2}(\S+)/
    let id: string | undefined
    for (let tries = 0; !id && tries < 40; tries++) id = waiting.exec(await ok('phone', 'list'))?.[1]
    assert.match(await ok('phone', 'allow', id!), /Allowed: "Jane’s phone"/)
    await phone.next(m => m.t === 'enroll.ok')
    return phone
  }
  return { home, cli, ok, pair, phonePort }
}

test('phone access is off on a new background host, and only its person’s command turns it on', { timeout: 120_000 }, async t => {
  const { home, cli, ok, pair, phonePort } = rig(t)
  const early = await cli(['phone', 'on'])
  assert.equal(early.code, 1)
  assert.match(early.err, /The host is not running/)
  await ok('start')
  assert.match(await ok('phone'), /Phone access is off/)
  assert.match(await ok('assistants'), /No assistant/)
  assert.match(await ok('steps'), /No step of a Team waits/)
  assert.match((await cli(['steps', 'answer'])).err, /Run this in a terminal/)
  assert.ok(!(await readdir(home)).some(name => name.startsWith('phone')), 'nothing of the phone link exists yet')
  const refused = await cli(['phone', 'pair'])
  assert.equal(refused.code, 1)
  assert.match(refused.err, /Phone access is off/)

  assert.match(await ok('phone', 'on'), /Phone access is on, port \d+/)
  const phone = await pair()
  assert.equal((await phone.request('phone/sessions/list', {})).ok, true)
  assert.match(await ok('phone', 'list'), /Jane’s phone \(read, run, answer\), connected on this network/)
  // Signing agents in changes this machine's accounts, so it is never part of being paired.
  const port = await phonePort()

  // A restart keeps the choice, the port and the phone.
  await ok('stop')
  await ok('start')
  assert.equal(await phonePort(), port)
  const back = await PhoneSim.create(phone.key, phone.offer)
  await back.open(port, phone.offer!.deskPub)
  await back.auth()
  await back.next(m => m.t === 'auth.ok')
  assert.equal((await back.request('phone/sessions/list', {})).ok, true, 'the same phone needs no new code')

  // Removal ends the connection it already holds, and the phone cannot come back.
  const gone = /Paired phones:\n {2}(\S+)/.exec(await ok('phone', 'list'))![1]!
  assert.match(await ok('phone', 'remove', gone.slice(0, 8)), /Removed "Jane’s phone"/)
  assert.equal((await back.closedWith()).code, 4423)
  const again = await PhoneSim.create(phone.key, phone.offer)
  await again.open(port, phone.offer!.deskPub)
  await again.auth()
  assert.equal((await again.closedWith()).code, 4423)
  assert.match(await ok('phone', 'list'), /No phone is paired/)

  assert.match(await ok('phone', 'off'), /Phone access is off/)
  await ok('stop')
  await ok('start')
  assert.match(await ok('phone'), /Phone access is off/)
})

test('a waiting phone can be refused, and a mistyped command changes nothing', { timeout: 60_000 }, async t => {
  const { cli, ok, phonePort } = rig(t)
  await ok('start')
  await ok('phone', 'on')
  const phone = await PhoneSim.fromCode(/harnessdesk:\/\/\S+/.exec(await ok('phone', 'pair'))![0])
  await phone.open(await phonePort(), phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  let id: string | undefined
  for (let tries = 0; !id && tries < 40; tries++) id = /Waiting for your answer:\n {2}(\S+)/.exec(await ok('phone', 'list'))?.[1]
  for (const args of [['phone', 'allow'], ['phone', 'allow', 'nothing-like-it'], ['phone', 'allow', id!, 'more'], ['phone', 'sign-ins', id!, 'maybe'], ['phone', 'unknown']]) {
    assert.equal((await cli(args)).code, 1, args.join(' '))
  }
  assert.match(await ok('phone', 'deny', id!), /Not allowed/)
  await phone.closedWith()
  assert.match(await ok('phone', 'list'), /No phone is paired/)
})

test('pairing from a terminal shows the code, asks before it lets the phone in, and offers sign-in apart', { timeout: 60_000 }, async t => {
  const { home, ok, phonePort } = rig(t)
  await ok('start')
  await ok('phone', 'on')
  const port = await phonePort()
  const attempt = async (answers: string[], again?: PhoneSim) => {
    const asked: string[] = []
    let said = ''
    const io: CommandIo = { interactive: true, write: text => { said += text }, ask: async question => { asked.push(question); return answers.shift() ?? '' } }
    const done = managedCommand({ host: await runningManagedHost(home), command: 'phone', args: ['pair'], io })
    await until(() => /harnessdesk:\/\/\S+/.test(said))
    const fresh = await PhoneSim.fromCode(/harnessdesk:\/\/\S+/.exec(said)![0])
    const phone = again ? await PhoneSim.create(again.key, fresh.offer) : fresh
    await phone.open(port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, 'Jane\u001b[2J’s \u202ephone')
    return { code: await done, asked, said: () => said, phone }
  }
  const no = await attempt([''])
  assert.equal(no.code, 1)
  assert.match(no.said(), /Not allowed/)
  assert.match(await ok('phone', 'list'), /No phone is paired/)

  const plain = await attempt(['y', 'n'])
  assert.equal(plain.code, 0)
  assert.match(plain.said(), /█|▀|▄/)
  assert.ok(plain.asked[0]!.includes(`Its screen shows ${plain.phone.id.slice(0, 4)} ${plain.phone.id.slice(4, 8)}.`), 'the characters the phone shows are there to compare')
  assert.equal(plain.asked.length, 2)
  assert.ok(!plain.asked.join('').includes('\u001b') && !plain.asked.join('').includes('\u202e'), 'a phone’s name cannot steer the terminal')
  assert.match(await ok('phone', 'list'), /\(read, run, answer\)/)

  const more = await attempt(['yes', 'y'])
  assert.equal(more.code, 0)
  assert.match(await ok('phone', 'list'), /\(read, run, answer, sign agents in\)/)

  // The same phone again: it gets what is granted now, and nothing it held under its earlier pairing comes back.
  const link = await HostConnection.open((await runningManagedHost(home))!)
  try { await link.call('phone/device/update', { device: more.phone.id, tiers: ['read', 'screen'] }) } finally { link.close() }
  const again = await attempt(['y', 'y'], more.phone)
  assert.equal(again.code, 0)
  assert.match(again.asked[0]!, /again\?/)
  const listed = await ok('phone', 'list')
  assert.match(listed.slice(listed.indexOf(more.phone.id)).split('\n').slice(0, 2).join(' '), /\(read, run, answer, sign agents in\)/)
})

test('pairing asks only about the phone that used the code it shows', { timeout: 60_000 }, async t => {
  const { home, ok, phonePort } = rig(t)
  await ok('start')
  await ok('phone', 'on')
  const port = await phonePort()
  const enroll = async (text: string, name: string): Promise<PhoneSim> => {
    const phone = await PhoneSim.fromCode(/harnessdesk:\/\/\S+/.exec(text)![0])
    await phone.open(port, phone.offer!.deskPub)
    await phone.enroll(phone.offer!.enroll, name)
    return phone
  }
  const listed = async (name: string): Promise<string> => {
    for (let tries = 0; tries < 40; tries++) {
      const lines = (await ok('phone', 'list')).split('\n')
      const at = lines.findIndex(one => one.includes(name))
      if (at > 0) return lines[at - 1]!.trim()
    }
    throw new Error(`${name} never asked.`)
  }
  const terminal = async (answers: string[]) => {
    const heard = { said: '', asked: [] as string[] }
    const io: CommandIo = { interactive: true, write: text => { heard.said += text }, ask: async question => { heard.asked.push(question); return answers.shift() ?? '' } }
    const done = managedCommand({ host: await runningManagedHost(home), command: 'phone', args: ['pair'], io })
    done.catch(() => {})
    await until(() => /harnessdesk:\/\/\S+/.test(heard.said))
    return { heard, done }
  }
  // A phone from an earlier code is still waiting when the person makes a new one for theirs.
  await enroll(await ok('phone', 'pair'), 'Earlier phone')
  const earlier = await listed('Earlier phone')
  const mine = await terminal(['y', 'n'])
  assert.match(mine.heard.said, /phone list/, 'it says that another phone is waiting')
  await enroll(mine.heard.said, 'Jane’s phone')
  assert.equal(await mine.done, 0)
  assert.equal(mine.heard.asked.length, 2)
  assert.match(mine.heard.asked[0]!, /Jane’s phone/)
  const after = await ok('phone', 'list')
  assert.ok(after.indexOf('Earlier phone') < after.indexOf('Paired phones'), 'the earlier phone was let in by nobody')
  await ok('phone', 'deny', earlier)

  // A host with all the phones it allows turns the next one away, and the command says so instead of waiting for ever.
  const link = await HostConnection.open((await runningManagedHost(home))!)
  try {
    while ((await link.call('phone/state', {})).devices.length < 8) {
      const phone = await enroll((await link.call('phone/pairing', {})).url, 'One more phone')
      let asking: string | undefined
      while (!asking) asking = (await link.call('phone/state', {})).pending[0]?.id
      await link.call('phone/allow', { id: asking })
      await phone.next(m => m.t === 'enroll.ok')
    }
  } finally { link.close() }
  const full = await terminal(['y'])
  const extra = await enroll(full.heard.said, 'Ninth phone')
  await extra.closedWith()
  await assert.rejects(full.done, /most phones/)
  assert.deepEqual(full.heard.asked, [])
})

test('the passphrase opens encrypted storage for one run, and a host without it refuses an account sign-in', { timeout: 120_000 }, async t => {
  const { home, cli, ok } = rig(t)
  await ok('start')
  const never = await cli(['account', 'sign-in'])
  assert.equal(never.code, 1)
  assert.match(never.err, /no passphrase for encrypted storage/)
  assert.ok(!(await readdir(home)).some(name => name.endsWith('.sealed')), 'no account key was made')
  await ok('stop')

  assert.equal((await cli(['--unlock', 'start'], 'short\n')).code, 1)
  const started = await cli(['--unlock', 'start'], `${PASSPHRASE}\n`)
  assert.equal(started.code, 0, started.err)
  const running = await cli(['--unlock', 'start'], `${PASSPHRASE}\n`)
  assert.match(running.err, /already running/)
  await ok('stop')

  const wrong = await cli(['--unlock', 'start'], 'some other placeholder words\n')
  assert.equal(wrong.code, 1)
  assert.match(wrong.err, /not the passphrase of this host/)
  assert.equal((await cli(['status'])).code, 3, 'a wrong passphrase starts nothing')

  await ok('start')
  const locked = await cli(['account', 'sign-in'])
  assert.equal(locked.code, 1)
  assert.match(locked.err, /This host is locked/)
  const again = await cli(['account', 'sign-in'])
  assert.match(again.err, /This host is locked/, 'asking twice is refused twice')
  assert.ok(!(await readdir(home)).some(name => name.endsWith('.sealed')))
  // Local pairing needs no encrypted storage.
  assert.match(await ok('phone', 'on'), /Phone access is on/)
  for (const name of await readdir(home)) {
    const text = await readFile(join(home, name), 'utf8').catch(() => '')
    assert.ok(!text.includes(PASSPHRASE), `${name} holds the passphrase`)
  }
})

test('text from elsewhere is made safe for a terminal', () => {
  assert.equal(printable('Jane\u001b]0;x\u0007 \u202eDoe\n'), 'Jane ]0;x Doe')
})

test('a browser and an assistant are listed as what they are, and only a phone may sign agents in', async () => {
  const device = (id: string, name: string, kind?: 'browser' | 'assistant') => ({
    id, name, ...(kind ? { kind } : {}), tiers: ['read'] as const, createdAt: 1, lastSeenAt: null, route: null,
  })
  const state = {
    enabled: true, port: 4100, relay: 'off', usedCodes: [], replacedCodes: [], refusals: [],
    pending: [{ id: 'ask-1', deviceId: 'x', name: '', kind: 'assistant', requestedAt: 1 },
      { id: 'ask-2', deviceId: 'aB3dEf9hIjK', name: 'Jane’s other phone', requestedAt: 1 },
      { id: 'ask-3', deviceId: 'cD4eFg0iJkL', name: 'Jane Doe’s laptop', kind: 'browser', requestedAt: 1 }],
    devices: [device('browser-1', 'Jane Doe’s browser', 'browser'), device('phone-1', 'Jane’s phone'), device('assistant-1', '', 'assistant')],
  } as unknown as Parameters<typeof phoneSummary>[0]
  const listed = phoneSummary(state)
  assert.match(listed, /Waiting for your answer:\n {2}ask-1\n {4}Assistant \(assistant\)\n/, 'an assistant shows nothing to compare')
  assert.match(listed, /ask-3\n {4}Jane Doe’s laptop \(browser\)\. Its screen shows cD4e Fg0i\./)
  assert.match(listed, /ask-2\n {4}Jane’s other phone\. Its screen shows aB3d Ef9h\./)
  assert.match(listed, /Paired phones:\n {2}phone-1\n {4}Jane’s phone \(read\)/)
  assert.match(listed, /Browsers:\n {2}browser-1\n {4}Jane Doe’s browser \(read\)/)
  assert.match(listed, /Assistants:\n {2}assistant-1\n {4}Assistant \(read\)/)
  assert.match(phoneSummary({ ...state, devices: [device('browser-1', 'Jane Doe’s browser', 'browser')] }), /No phone is paired\.\nBrowsers:/)

  const called: string[] = []
  const host = { call: async (method: string) => { called.push(method); return state } } as unknown as HostConnection
  const io: CommandIo = { interactive: false, write: () => {}, ask: async () => '' }
  await assert.rejects(phoneCommand(host, ['sign-ins', 'browser-1', 'on'], io), /Only a phone can sign agents in\. "Jane Doe’s browser" is a browser\./)
  await assert.rejects(phoneCommand(host, ['sign-ins', 'assistant-1', 'on'], io), /"Assistant" is an assistant\./)
  assert.ok(!called.includes('phone/device/update'), 'nothing was changed')
  assert.equal(await phoneCommand(host, ['sign-ins', 'phone-1', 'on'], io), 0)
  assert.ok(called.includes('phone/device/update'))
})

test('a phone that is away is not said to be allowed, and one that is gone is not listed as waiting', async () => {
  const pending = [{ id: 'ask-1', deviceId: 'aB3dEf9hIjK', name: 'Jane Doe’s phone', requestedAt: 1, code: 'code-1', left: 'away' },
    { id: 'gone-1', deviceId: 'cD4eFg0iJkL', name: 'Jane Doe’s tablet', requestedAt: 1, code: 'code-0', left: 'gone' }]
  const state = { enabled: true, port: 4100, relay: 'off', usedCodes: ['code-1'], replacedCodes: [], refusals: [], devices: [], pending } as unknown as Parameters<typeof phoneSummary>[0]
  const listed = phoneSummary(state)
  assert.match(listed, /ask-1\n {4}Jane Doe’s phone\. It is not connected now\.\n/, 'and its screen shows nothing to compare')
  assert.doesNotMatch(listed, /tablet/)
  const called: string[] = []
  let said = ''
  // The desk answers an Allow for a phone that is away with the question still there.
  const host = { onNotification: () => () => {}, call: async (method: string) => {
    called.push(method)
    return method === 'phone/pairing' ? { id: 'code-1', url: 'harnessdesk://pair?c=example', expiresAt: Date.now() + 60_000, addresses: [], away: false } : state
  } } as unknown as HostConnection
  const io = (answer: string): CommandIo => ({ interactive: true, write: text => { said += text }, ask: async () => answer })
  await assert.rejects(phoneCommand(host, ['allow', 'ask-1'], io('')), /not connected now, so it was not allowed/)
  assert.doesNotMatch(said, /Allowed/)
  await assert.rejects(phoneCommand(host, ['allow', 'gone-1'], io('')), /No phone with that id is waiting/)
})

test('pairing from a terminal says what is so about a phone whose link is down', async () => {
  const ask = (id: string, code: string, left?: 'away' | 'full' | 'gone') => ({ id, deviceId: 'aB3dEf9hIjK', name: 'Jane Doe’s phone', requestedAt: 1, code, ...(left ? { left } : {}) })
  const base = { enabled: true, port: 4100, relay: 'off', usedCodes: ['code-1'], replacedCodes: [], refusals: [], devices: [] }
  /** `states`: what the desk answers in turn, the last one from then on. */
  const pairing = async (answer: string, ...states: ReturnType<typeof ask>[][]) => {
    let said = '', at = 0, clock = Date.now()
    const called: string[] = []
    const host = { onNotification: () => () => {}, call: async (method: string) => {
      called.push(method)
      return method === 'phone/pairing' ? { id: 'code-1', url: 'harnessdesk://pair?c=example', expiresAt: Date.now() + 60_000, addresses: [], away: false } : { ...base, pending: states[Math.min(at++, states.length - 1)] }
    } } as unknown as HostConnection
    // A clock that runs, so a command that waits for a phone that is not coming gives up here at once.
    const io: CommandIo = { interactive: true, write: text => { said += text }, ask: async () => answer, now: () => (clock += 9_000) }
    const code = await phoneCommand(host, ['pair'], io).catch((error: Error) => { said += error.message; return 1 })
    return { said, called, code }
  }
  const away = /not connected now, so it was not allowed\. Open HarnessDesk on it and try the same code again, then run "harnessdesk-host phone allow ask-1", or make a new code\./
  // Away as the person says yes: it can still come back.
  const left = await pairing('y', [ask('ask-1', 'code-1', 'away')])
  assert.match(left.said, away); assert.doesNotMatch(left.said, /stopped waiting/)
  assert.deepEqual([left.code, left.called.includes('phone/allow')], [1, false])
  // Its link drops as the yes is on its way, so the desk answers with the question still there.
  const dropped = await pairing('y', [ask('ask-1', 'code-1')], [ask('ask-1', 'code-1', 'away')])
  assert.match(dropped.said, away); assert.doesNotMatch(dropped.said, /went away/)
  // It cannot come back, or there is no room for it.
  assert.match((await pairing('y', [ask('ask-1', 'code-1')], [ask('ask-1', 'code-1', 'gone')])).said, /That phone stopped waiting\. Make a new code/)
  assert.match((await pairing('y', [ask('ask-1', 'code-1', 'full')])).said, /already has the most phones it allows\. Remove one/)
  assert.ok((await pairing('n', [ask('ask-1', 'code-1', 'away')])).called.includes('phone/deny'))
  // A phone from an earlier code: one that is away may be the very phone in the person's hand.
  const earlier = await pairing('n', [ask('ask-0', 'code-0', 'away'), ask('ask-1', 'code-1')])
  assert.match(earlier.said, /A phone that showed an earlier code is not connected now\./)
  assert.doesNotMatch(earlier.said, /[Aa]nother phone|waiting for an answer/)
  const waits = await pairing('n', [ask('ask-0', 'code-0'), ask('ask-2', 'code-0', 'away'), ask('ask-1', 'code-1')])
  assert.match(waits.said, /Another phone is waiting for an answer from an earlier code/)
})

test('a person with no window lets paired phones start a saved Flow, and takes it back', { timeout: 60_000 }, async t => {
  const { home, cli, ok } = rig(t)
  await ok('start')
  await ok('phone', 'on')
  const kept = async () => {
    const link = await HostConnection.open((await runningManagedHost(home))!)
    try { return await link.call('phone/starts/get', {}) } finally { link.close() }
  }
  assert.equal((await kept()).mayStart, false)
  assert.match(await ok('phone', 'list'), /Starting a saved Flow from a phone: off\./)
  for (const args of [['phone', 'flows'], ['phone', 'flows', 'maybe'], ['phone', 'flows', 'on', 'more']]) assert.equal((await cli(args)).code, 1, args.join(' '))
  assert.equal((await kept()).mayStart, false)

  assert.match(await ok('phone', 'flows', 'on'), /can start a saved Flow here.*\d+ of \d+ starts left today/s)
  assert.equal((await kept()).mayStart, true)
  assert.match(await ok('phone', 'list'), /Starting a saved Flow from a phone: on, \d+ of \d+ starts left today\./)
  await ok('stop')
  await ok('start')
  assert.equal((await kept()).mayStart, true, 'it stays when the host starts again')

  assert.match(await ok('phone', 'flows', 'off'), /can no longer start a saved Flow here/)
  assert.equal((await kept()).mayStart, false)
})
