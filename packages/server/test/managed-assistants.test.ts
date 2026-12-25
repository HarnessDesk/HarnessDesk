import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { ASSISTANT_PLACES, asSignInRefusal } from '@harnessdesk/protocol'

import { createDefaultHost } from '../src/bootstrap.js'
import { openClientDoor } from '../src/client-door.js'
import { assistantsCommand, type AssistantsIo } from '../src/managed-assistants.js'
import { assistantHello, Peer } from './fixtures/door-peer.js'
import { silent, start, stop } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'

/** A host with no window: an assistant asks through the door, and the person answers in a terminal beside the host. */
const rig = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-nowin-')
  const [home, project] = ['home', 'project'].map(name => join(directory, name)) as [string, string]
  await mkdir(home); await mkdir(project)
  const agent = new TunedFake()
  const h = await start({ catalogRefreshMs: 0, noWindow: true }, home, agent)
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peers: Peer[] = []
  t.after(async () => {
    for (const peer of peers) peer.socket.close()
    await door.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const peer = async () => { const one = await Peer.open(door.socketPath); peers.push(one); return one }
  /** Runs the command as a person would, with these answers, or as a program would, with none. */
  const run = async (args: readonly string[], answers: readonly string[] | null = null) => {
    let out = ''
    const left = [...answers ?? []]
    const io: AssistantsIo = {
      write: text => { out += text }, interactive: answers !== null,
      ask: async question => { out += question; assert.ok(left.length > 0, `an answer for: ${question}`); return left.shift()! },
    }
    await assistantsCommand({ host: h.host, io, args })
    assert.equal(left.length, 0, 'every answer was asked for')
    return out
  }
  return { host: h.host, agent, peer, run, project: await realpath(project) }
}

test('the person allows an assistant in a terminal, and only there', async t => {
  const { host, peer, run } = await rig(t)
  const one = await peer()
  const told = await one.call('client/hello', assistantHello(['start']))
  assert.equal(told.error?.code, 'assistantNoWindow')
  assert.deepEqual(told.error?.data, { protocolVersion: 1, hostVersion: '9.9.9' })

  // A program that runs the command, the assistant itself for one, sees that it waits and answers nothing.
  const read = await run([])
  assert.match(read, /Waiting for your answer: "example-client"[\s\S]*Run this in a terminal to answer/)
  assert.equal((await host.call('assistants/state', {})).asking.length, 1)

  const said = await run([], ['y', '', 'no'])
  assert.match(said, /HarnessDesk can’t check that name/)
  assert.match(said, /Read: Agents, projects/)
  assert.match(said, /Start work \(it asks for this\): .*Up to 20 a day/)
  assert.match(said, /Allowed "example-client": Read\./)
  assert.equal((await one.call('client/hello', assistantHello(['start']))).result.assistant.may.start, false)

  const { assistants } = await host.call('assistants/state', {})
  await assert.rejects(run(['remove', 'nobody']), /No assistant has that id/)
  assert.match(await run(['remove', assistants[0]!.id.slice(0, 8)]), /Removed "example-client"/)
  assert.deepEqual((await host.call('assistants/state', {})).assistants, [])
})

test('with no window, an assistant is not promised a page to sign an agent in on', async t => {
  const { agent, peer, run } = await rig(t)
  const one = await peer()
  await one.call('client/hello', assistantHello())
  await run([], ['y', 'no', 'no'])
  assert.equal((await one.call('client/hello', assistantHello())).error, undefined)
  agent.reading = async () => { throw asSignInRefusal(new Error('Authentication required')) }
  assert.equal((await one.call('client/agent', { runtime: 'tuned' })).error?.message,
    'Tuned Agent is signed out. Ask the person to sign in to it on that computer. Then call again.')
})

test('one that connects through the account is asked about in its own words, and never offered Change settings', async () => {
  const calls: [string, unknown][] = []
  const held = { id: 'device-1', name: 'Example Assistant', where: 'account' as const, account: null, look: true, start: true, settings: false, asked: ['look' as const], decidedAt: 1, lastUsedAt: null }
  const host = {
    call: async (method: string, params: unknown) => {
      calls.push([method, params])
      if (method === 'app/mcpStarts/get') return { revision: 0, dailyStarts: 20, day: '', started: 0, remaining: 20 }
      return { everyone: false, page: null, assistants: calls.some(([called]) => called === 'assistants/answer') ? [held] : [],
        asking: [{ id: 'pending-1', name: 'Example Assistant', where: 'account', needs: ['look'], may: null, askedAt: 1 }] }
    },
  } as unknown as Parameters<typeof assistantsCommand>[0]['host']
  let out = ''
  const answers = ['y', 'y']
  await assistantsCommand({ host, args: [], io: { interactive: true, write: text => { out += text }, ask: async question => { out += question; return answers.shift()! } } })
  assert.deepEqual(answers, [], 'two questions, Read and Start work')
  assert.match(out, /through your HarnessDesk account\. HarnessDesk can’t check that name/)
  assert.ok(out.includes(ASSISTANT_PLACES.account.reads!), 'and who can read what passes')
  assert.ok(!out.includes('Change settings'))
  assert.match(out, /"Example Assistant" \(Read, Start work\) through your account/)
  assert.deepEqual(calls.find(([method]) => method === 'assistants/answer')![1], { id: 'pending-1', allow: true, start: true, settings: false })
})

test('No to Read asks nothing else, and is remembered', async t => {
  const { host, peer, run } = await rig(t)
  const one = await peer()
  assert.equal((await one.call('client/hello', assistantHello([], 1, 'line\u001b[2Jbreaker'))).error?.code, 'assistantNoWindow')
  const said = await run([], ['n'])
  assert.doesNotMatch(said, /\u001b/)
  assert.match(said, /Not allowed: /)
  assert.equal((await one.call('client/hello', assistantHello([], 1, 'line\u001b[2Jbreaker'))).error?.code, 'assistantNotAllowed')
  assert.match((await one.call('client/hello', assistantHello([], 1, 'line\u001b[2Jbreaker'))).error!.message, /in a terminal, with: harnessdesk-host assistants remove\./, 'there is no Settings page to send them to')
  assert.equal((await host.call('assistants/state', {})).asking.length, 0)
  await assert.rejects(run(['allow']), /Usage: harnessdesk-host/)
})

test('a folder an assistant asked for is added in the terminal, or stays out', async t => {
  const { host, peer, run, project } = await rig(t)
  const one = await peer()
  await one.call('client/hello', assistantHello(['start']))
  await run([], ['y', 'y', 'n'])
  assert.ok((await one.call('client/hello', assistantHello(['start']))).result.assistant.may.start)
  const asked = await one.call('workspace/open', { path: project })
  assert.equal(asked.error?.code, 'folderNotOpen')
  assert.match(asked.error!.message, /in a terminal, with: harnessdesk-host assistants, then call open again/)
  assert.match(await run([], ['']), /Not added/)
  assert.deepEqual(await host.call('workspace/recent', {}), [])
  assert.equal((await host.call('assistants/state', {})).page, null)
  await one.call('workspace/open', { path: project })
  assert.match(await run([], ['yes']), /Added/)
  assert.equal((await one.call('workspace/open', { path: project })).error, undefined)
  const refused = (await one.call('client/agent/signIn', { runtime: 'tuned' })).error
  assert.equal(refused?.code, 'assistantNotAllowed')
  assert.match(refused!.message, /in a terminal, with: harnessdesk-host assistants remove\./)
})

test('the switch a shell carries allows nobody on a host with no window, which says so in its log', async t => {
  const root = await mkdtemp('/tmp/hd-switch-')
  const set = { HARNESSDESK_ASSISTANTS: '1', HARNESSDESK_HOME: root, HARNESSDESK_NO_UPDATE_CHECK: '1' }
  const before = Object.keys(set).map(name => [name, process.env[name]] as const)
  Object.assign(process.env, set)
  t.after(async () => {
    for (const [name, value] of before) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const { host, extensions } = createDefaultHost({
    stateDir: root, codexHome: join(root, 'codex'), codexBinaryPath: join(root, 'missing-codex'), console: false, headlessMachine: true,
  })
  t.after(async () => { await host.dispose(); await extensions.dispose() })
  assert.deepEqual(host.assistants.may('example-client'), { look: false, start: false, settings: false })
  assert.equal((await host.call('assistants/state', {})).everyone, false)
  const log = async (): Promise<string> => readFile(join(root, 'logs', 'host.ndjson'), 'utf8').catch(() => '')
  for (let tries = 0; tries < 100 && !(await log()).includes('HARNESSDESK_ASSISTANTS'); tries++) await new Promise(wake => setTimeout(wake, 20))
  assert.match(await log(), /HARNESSDESK_ASSISTANTS does nothing on a host with no window[^\n]*harnessdesk-host assistants/)
})
