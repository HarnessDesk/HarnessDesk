import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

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
  const h = await start({ catalogRefreshMs: 0, noWindow: true }, home, new TunedFake())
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
  return { host: h.host, peer, run, project: await realpath(project) }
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

test('No to Read asks nothing else, and is remembered', async t => {
  const { host, peer, run } = await rig(t)
  const one = await peer()
  assert.equal((await one.call('client/hello', assistantHello([], 1, 'line\u001b[2Jbreaker'))).error?.code, 'assistantNoWindow')
  const said = await run([], ['n'])
  assert.doesNotMatch(said, /\u001b/)
  assert.match(said, /Not allowed: /)
  assert.equal((await one.call('client/hello', assistantHello([], 1, 'line\u001b[2Jbreaker'))).error?.code, 'assistantNotAllowed')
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
  assert.equal((await one.call('client/agent/signIn', { runtime: 'tuned' })).error?.code, 'assistantNotAllowed')
})
