import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { AssistantPageRequest } from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { startedByAgent } from '../src/own-agents.js'
import { allowAssistant, askedPage, assistantHello, Peer } from './fixtures/door-peer.js'
import { silent, start, stop } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'

/** Who a connection may say it is, and where an assistant that was let in may point a request. */

const rig = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-reach-')
  const [home, project, outside] = ['home', 'project', 'outside'].map(name => join(directory, name)) as [string, string, string]
  for (const folder of [home, project, join(project, 'inside'), outside]) await mkdir(folder)
  const agent = new TunedFake()
  const h = await start({ catalogRefreshMs: 0 }, home, agent)
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peers: Peer[] = []
  t.after(async () => {
    for (const peer of peers) peer.socket.close()
    await door.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const peer = async () => { const one = await Peer.open(door.socketPath); peers.push(one); return one }
  const assistant = async (may: { start?: boolean; settings?: boolean } = {}) => {
    const one = await peer(); await allowAssistant(h.host, one, may, `example-client-${peers.length}`); return one
  }
  const page = async (): Promise<AssistantPageRequest | null> => (await h.host.call('assistants/state', {})).page
  return { host: h.host, agent, peer, assistant, page, project: await realpath(project), outside: await realpath(outside) }
}
const ok = (answer: any) => { assert.equal(answer.error, undefined, JSON.stringify(answer)); return answer.result }
const code = (answer: any): string | undefined => answer.error?.code

test('a greeting that was refused leaves nothing to build on', async t => {
  const { peer, project, host } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await peer()
  const { ask: _ask, ...silentHello } = assistantHello()
  const refused = await one.call('client/hello', silentHello)
  assert.equal(code(refused), 'assistantNotAllowed')
  assert.deepEqual(refused.error.data, { protocolVersion: 1, hostVersion: '9.9.9' }, 'which software this is, and nothing on it')
  assert.match(refused.error.message, /Do not use the command line instead/)
  assert.doesNotMatch(JSON.stringify(refused), /Tuned|project/)
  assert.equal(code(await one.call('client/subscribe', { topics: ['runs'] })), 'helloFirst')
  // The same connection saying it is the command line instead is the command line, with none of what is an assistant's alone.
  const line = ok(await one.hello())
  assert.equal(line.assistant, undefined)
  assert.equal(line.methods.includes('client/plugin/use'), false)
  assert.equal(code(await one.call('client/plugin/use', { plugin: 'files', tool: 'read_file', arguments: {} })), 'tierNotGranted')
  assert.equal(code(await one.call('client/agent/set', { runtime: 'tuned', set: { model: 'large' } })), 'tierNotGranted')
  assert.equal(code(await one.call('client/plugin/set', { plugin: 'files', enabled: false })), 'tierNotGranted')
})

test('a connection is one client for as long as it is open', async t => {
  const { host, peer } = await rig(t)
  const one = await peer(), line = await peer()
  await allowAssistant(host, one, { start: true })
  assert.equal(ok(await one.call('client/hello', assistantHello())).assistant.may.start, true, 'it may greet again as itself')
  for (const other of [assistantHello([], 1, 'another-client'), { client: { name: 'example-client', version: '1.0.0' }, protocol: 1 }]) {
    assert.match((await one.call('client/hello', other)).error?.message ?? '', /already said who it is/)
  }
  assert.equal(code(await one.call('client/plugin/set', { plugin: 'files', enabled: false })), 'assistantNotAllowed', 'and is still the assistant it was')
  ok(await line.hello())
  assert.match((await line.call('client/hello', assistantHello())).error?.message ?? '', /already said who it is/)
  assert.deepEqual((await host.call('assistants/state', {})).asking, [], 'and nobody was asked')
})

test('a process one of the desk’s agents started is found through its parents, and one in a terminal is not', () => {
  const table = ['  1  0 ??', ' 100 1 ??', ' 200 100 ??', ' 300 200 ??', ' 400 200 ttys004', ' 500 400 ttys004', ' 600 1 ttys001', ' 700 701 ??', ' 701 700 ??', 'not a row'].join('\n')
  const started = (pid: number, agents: number[] = [200]) => startedByAgent(table, pid, agents)
  assert.deepEqual([started(300), started(200)], [true, true])
  assert.deepEqual([started(400), started(500)], [false, false], 'a terminal in the window can run under the agent’s process')
  assert.deepEqual([started(100), started(600), started(999), started(300, []), started(700, [1])], [false, false, false, false, false])
  // An agent that itself runs in a terminal still owns what it starts there.
  assert.equal(started(500, [400]), true)
  assert.equal(startedByAgent(' 9 8 ?\n 8 1 ?', 9, [8]), true, 'Linux writes one question mark')
})

test('one of the desk’s own agents that loads an assistant’s package is refused, and nobody is asked', async t => {
  const { host, agent, peer } = await rig(t)
  agent.running = [process.pid]
  const hello = { ...assistantHello([], 1), pid: process.pid }
  const refused = await (await peer()).call('client/hello', hello)
  assert.equal(code(refused), 'assistantOwnAgent', JSON.stringify(refused))
  assert.deepEqual((await host.call('assistants/state', {})).asking, [])
  agent.running = [2 ** 30]
  assert.equal(code(await (await peer()).call('client/hello', hello)), 'assistantWaiting')
  assert.equal((await askedPage(host)).name, 'example-client')
})

test('an assistant works in the projects that are open: not in another folder, the home folder, or where a link leads out', async t => {
  const { host, agent, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  await symlink(outside, join(project, 'way-out'))
  await symlink(join(project, 'inside'), join(outside, 'way-in'))
  const one = await assistant({ start: true })
  const at = (cwd: string) => one.call('brief/start', { brief: 'Look', cwd, mode: 'read' })
  for (const cwd of [outside, homedir(), '/', join(project, 'way-out'), join(project, '..'), join(project, 'missing'), 'inside']) {
    const answer = await at(cwd)
    assert.equal(code(answer), 'folderNotOpen', `${cwd}: ${JSON.stringify(answer)}`)
  }
  assert.equal(agent.opened.length, 0)
  assert.equal((await host.call('app/mcpStarts/get', {})).started, 0)
  for (const [method, params] of [
    ['flow/catalog', { root: outside }], ['flow/source', { root: outside, id: 'demo' }], ['flow/preview', { root: join(project, 'way-out'), source: 'name: Demo' }],
    ['flow/start-goal', { root: outside, source: 'name: Demo', sentence: 'Demo', token: 'x' }], ['library/read', { cwd: outside }],
  ] as const) assert.equal(code(await one.call(method, params)), 'folderNotOpen', method)
  // A folder in a project is fine, by its own path or by a link that leads there, and works at its real one.
  for (const cwd of [project, join(project, 'inside'), join(outside, 'way-in')]) ok(await at(cwd))
  assert.deepEqual(agent.opened.map(one => one.options.cwd), [project, join(project, 'inside'), join(project, 'inside')])
  assert.equal(await page(), null, 'and none of it brought up a page')
  // Closing the project counts at once, for its tasks too.
  const run = ok(await at(project)).run
  agent.opened.at(-1)!.session.answer('Done.')
  await host.call('workspace/forget', { path: project })
  assert.equal(code(await at(project)), 'folderNotOpen')
  assert.equal(code(await one.call('brief/start', { brief: 'More', continue: run })), 'folderNotOpen')
})

test('an assistant asks for a folder and the person adds it', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await assistant({ start: true })
  assert.deepEqual(ok(await one.call('workspace/open', { path: join(project, 'inside') })).path, project, 'a folder in a project is that project')
  for (const path of [homedir(), '/', join(outside, 'missing')]) assert.equal(code(await one.call('workspace/open', { path })), 'folderNotOpen')
  assert.equal(await page(), null)
  const asked = await one.call('workspace/open', { path: outside })
  assert.equal(code(asked), 'folderNotOpen')
  assert.match(asked.error.message, /asking the person whether to add this folder/)
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'addProject', path: outside })
  assert.deepEqual(ok(await one.call('client/projects', {})).map((each: any) => each.path), [project], 'nothing was added yet')
  await host.call('workspace/open', { path: outside })
  assert.equal(ok(await one.call('workspace/open', { path: outside })).path, outside)
  ok(await one.call('brief/start', { brief: 'Look', cwd: outside, mode: 'read' }))
})

test('the person’s own chats are not an assistant’s to read, nor what is said in them', async t => {
  const { host, agent, assistant, peer, project } = await rig(t)
  await host.call('workspace/open', { path: project })
  const chat = await host.call('session/create', { runtime: agent.info.id, options: { cwd: project } })
  const one = await assistant({ start: true }), line = await peer()
  ok(await line.hello())
  const run = ok(await one.call('brief/start', { brief: 'Look', cwd: project, mode: 'read' }))
  const task = agent.opened.at(-1)!.session
  for (const [method, params] of [
    ['session/loadout', { session: chat.id }], ['session/loadout', { session: 'nobody', runtime: 'tuned' }],
    ['evidence/seat', { runtime: 'tuned', sessionId: chat.id }], ['attachment/seat', { seat: 'nobody' }],
  ] as const) {
    const answer = await one.call(method, params)
    assert.match(answer.error?.message ?? '', /the person’s own/, `${method}: ${JSON.stringify(answer)}`)
  }
  ok(await line.call('session/loadout', { session: chat.id }))
  ok(await one.call('session/loadout', { session: String(task.id) }))
  assert.ok(run.run)
  await one.call('client/subscribe', { topics: ['notices'] })
  const said = (title: string, sessionId: typeof chat.id) => host.teamPlane.notify({ where: 'inbox', title }, { runtime: agent.info.id, sessionId })
  await said('From the chat', chat.id); await said('From the task', task.id)
  await one.until(() => one.messages.some(message => message.method === 'person/notice'))
  assert.deepEqual(one.messages.filter(message => message.method === 'person/notice').map(message => message.params.notice.title), ['From the task'])
})

test('who was allowed stays on this computer: a backup does not carry it', async t => {
  const { host, assistant } = await rig(t)
  await assistant({ start: true })
  assert.ok((await host.call('assistants/state', {})).assistants.some(one => one.name.startsWith('example-client')))
  assert.doesNotMatch(JSON.stringify(await host.call('backup/export', {})), /example-client/)
})
