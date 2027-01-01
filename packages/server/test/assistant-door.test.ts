import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { AssistantPageRequest } from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { GoalPlane } from '../src/goals/plane.js'
import { LibraryUpdates } from '../src/library-updates.js'
import { startedByAgent } from '../src/own-agents.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { allowAssistant, askedPage, assistantHello, Peer } from './fixtures/door-peer.js'
import { silent, start, stop } from './fixtures/harness.js'
import { TunedFake } from './fixtures/tuned-runtime.js'

/** Who a connection may say it is, and where an assistant that was let in may point a request. */

/** `saved`: the projects an earlier version left, before this desk starts. */
const rig = async (t: TestContext, saved?: (project: string, outside: string) => readonly object[]) => {
  const directory = await mkdtemp('/tmp/hd-reach-')
  const [home, project, outside] = ['home', 'project', 'outside'].map(name => join(directory, name)) as [string, string, string]
  for (const folder of [home, project, join(project, 'inside'), outside]) await mkdir(folder)
  const agent = new TunedFake()
  if (saved) await writeFile(join(home, 'state.json'), JSON.stringify({ version: 1, preferences: {}, workspaces: saved(await realpath(project), await realpath(outside)) }))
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
const gitIn = (cwd: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' })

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
  assert.equal(code(await one.call('brief/changes', { run })), 'folderNotOpen', 'what it changed is that project’s too')
})

test('the home folder is no project of an assistant when the computer reaches it through a link', async t => {
  const { host, assistant, outside } = await rig(t)
  const home = join(outside, 'jane'), link = join(outside, 'home'), before = process.env['HOME']
  await mkdir(join(home, 'notes'), { recursive: true }); await symlink(home, link)
  // One saved before it was the home folder: opening it now is refused for the person too.
  await host.call('workspace/open', { path: home })
  process.env['HOME'] = link
  t.after(() => { if (before === undefined) delete process.env['HOME']; else process.env['HOME'] = before })
  const one = await assistant({ start: true })
  for (const cwd of [link, home, join(home, 'notes')]) assert.equal(code(await one.call('brief/start', { brief: 'Look', cwd, mode: 'read' })), 'folderNotOpen', cwd)
  assert.deepEqual(host.assistantGround.projects(), [])
  assert.equal(code(await one.call('workspace/open', { path: home })), 'folderNotOpen')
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
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'addProject', folder: await readWorkspaceFolder(outside) })
  assert.deepEqual(ok(await one.call('client/projects', {})).map((each: any) => each.path), [project], 'nothing was added yet')
  await host.call('workspace/open', { path: outside })
  assert.equal(ok(await one.call('workspace/open', { path: outside })).path, outside)
  ok(await one.call('brief/start', { brief: 'Look', cwd: outside, mode: 'read' }))
  // Naming a project it may work in is no reason to move what the person has in front.
  ok(await one.call('workspace/open', { path: project }))
  assert.deepEqual((await host.call('workspace/recent', {})).map(each => each.path), [outside, project])
})

test('the folder a person adds is the one the assistant asked about, not another put in its place', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await assistant({ start: true })
  assert.equal(code(await one.call('workspace/open', { path: outside })), 'folderNotOpen')
  const asked = await page()
  assert.ok(asked?.page === 'addProject')
  await rename(outside, `${outside}-before`)
  await mkdir(outside)
  await assert.rejects(host.call('workspace/open', { path: asked.folder.path, expectedFolder: asked.folder }))
  assert.equal(code(await one.call('brief/start', { brief: 'Look', cwd: outside, mode: 'read' })), 'folderNotOpen')
  assert.deepEqual((await host.call('workspace/recent', {})).map(each => each.path), [project])
})

test('an assistant that may only read shows the project it works in, and adding another folder stays the person’s', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await assistant()
  const show = async (folder: string) => ok(await one.call('client/project/show', { folder }))
  const listed = async () => (await host.call('workspace/recent', {})).map(each => each.path)
  // A folder in a project is that project, under the path the person opened it by.
  for (const folder of [project, join(project, 'inside')]) {
    const shown = await show(folder)
    assert.deepEqual([shown.project.path, shown.project.name, shown.note], [project, 'project', undefined], folder)
    assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'project', path: project })
    await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  }
  // One that is not is the question `open` brings up, and nothing about it but that it was asked.
  const asked = await show(outside)
  assert.equal(asked.project, null)
  assert.match(asked.note, /^HarnessDesk is asking the person whether to add this folder as a project\./)
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'addProject', folder: await readWorkspaceFolder(outside), show: true })
  assert.deepEqual(await listed(), [project], 'nothing was added')
  assert.equal(code(await one.call('library/read', { cwd: outside })), 'folderNotOpen', 'and it is no place to read')
  // The person has one question in front of them: a second is not put over it, and what it is about is not told.
  const question = await page()
  const busy = await show(project)
  assert.equal(busy.project.path, project)
  assert.match(busy.note, /already asking the person about a folder/)
  assert.doesNotMatch(busy.note, /outside/)
  // Nothing comes up for these, so one that is there and one that is not are answered alike.
  for (const folder of [join(project, '..', 'home'), join(outside, 'missing'), homedir()]) assert.deepEqual(await show(folder), { project: null, note: busy.note }, folder)
  assert.deepEqual(await page(), question)
  // Added, the same folder is a project like any other.
  await host.call('workspace/open', { path: outside })
  await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  assert.equal((await show(outside)).project.path, outside)
})

test('a folder the person did not add is not asked about again, and is told no differently from one that is not there', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  await symlink(outside, join(project, 'way-out'))
  const one = await assistant({ start: true })
  const show = async (folder: string) => ok(await one.call('client/project/show', { folder }))
  const { note } = await show(join(outside, 'missing'))
  assert.match(note, /did not go to this folder/)
  for (const folder of [homedir(), '/', 'inside', join(project, 'missing')]) assert.deepEqual(await show(folder), { project: null, note }, folder)
  assert.equal(await page(), null, 'none of it brought up a page')
  assert.match((await show(join(project, 'way-out'))).note, /asking the person/, 'a link that leads out is where it leads')
  await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  assert.deepEqual(await show(outside), { project: null, note })
  assert.equal(await page(), null)
  // Asking for the folder by name is another matter: that is the person's own word, passed on.
  assert.equal(code(await one.call('workspace/open', { path: outside })), 'folderNotOpen')
  assert.equal((await page())?.page, 'addProject')
  // While that is up, connecting on the same folder joins it: it says so, and Add project now goes there.
  assert.match((await show(outside)).note, /asking the person whether to add this folder/)
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'addProject', folder: await readWorkspaceFolder(outside), show: true })
})

test('a project an older version added is not gone to, and the assistant is told why and what the person does about it', async t => {
  // Another one is the newest: only that one does the desk look at again by itself.
  const { host, assistant, page, project, outside } = await rig(t, (path, newest) => [{ path: newest, name: 'Newest', lastOpenedAt: 2 }, { path, name: 'Shop', lastOpenedAt: 1 }])
  const one = await assistant()
  assert.ok(ok(await one.call('client/projects', {})).some((each: any) => each.path === project), 'it is on the list')
  const shown = ok(await one.call('client/project/show', { folder: join(project, 'inside') }))
  assert.deepEqual(shown, { project: { path: project, name: 'Shop' }, note: 'HarnessDesk did not go to Shop: the project was added by an older version, which did not keep which folder it is. Ask the person to open it in HarnessDesk once. After that you can go there, and the tools of its chats work.' })
  assert.equal(await page(), null)
  // They do, and look at something else: from then on the assistant goes there by itself.
  await host.call('workspace/open', { path: project })
  await host.call('workspace/open', { path: outside })
  assert.equal(ok(await one.call('client/project/show', { folder: project })).note, undefined)
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'project', path: project })
})

test('what an assistant asked for goes with it when the person removes it or takes Read away', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const first = await assistant({ start: true }), second = await assistant()
  const held = async (at: number) => (await host.call('assistants/state', {})).assistants[at]!.id
  const [one, two] = [await held(0), await held(1)]
  // Both asked for this folder, so it stays until neither may.
  assert.equal(code(await first.call('workspace/open', { path: outside })), 'folderNotOpen')
  ok(await second.call('client/project/show', { folder: outside }))
  await host.call('assistants/remove', { id: one })
  assert.equal((await page())?.page, 'addProject')
  await host.call('assistants/update', { id: two, permission: 'look', allowed: false })
  assert.equal(await page(), null)
  // Nobody answered it, so it is asked again. A project waiting for a window goes the same way.
  const third = await assistant()
  assert.match(ok(await third.call('client/project/show', { folder: outside })).note, /asking the person/)
  await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  ok(await third.call('client/project/show', { folder: project }))
  assert.equal((await page())?.page, 'project')
  await host.call('assistants/remove', { id: await held(1) })
  assert.equal(await page(), null)
})

test('a project is shown only while it is one: closed, or another folder by then, it is not added back', async t => {
  const { host, project, outside } = await rig(t)
  const listed = async () => (await host.call('workspace/recent', {})).map(one => one.path)
  await host.call('workspace/open', { path: project })
  await host.call('workspace/open', { path: outside })
  await host.call('workspace/open', { path: project, listed: true })
  assert.deepEqual(await listed(), [project, outside])
  await host.call('workspace/forget', { path: outside })
  await assert.rejects(host.call('workspace/open', { path: outside, expectedFolder: await readWorkspaceFolder(outside), listed: true }), /just closed/)
  await rename(project, `${project}-before`); await mkdir(project)
  await assert.rejects(host.call('workspace/open', { path: project, listed: true }), /just closed/)
  assert.deepEqual(await listed(), [project])
})

test('Read taken away while the folder is looked at brings up nothing', async t => {
  const { host, assistant, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await assistant({ start: true })
  // When it was last used is written down a moment after it was let in, and that is told to its connection: heard while Read reads as gone below, it would end it.
  while ((await host.call('assistants/state', {})).assistants[0]?.lastUsedAt == null) await new Promise(r => setTimeout(r, 5))
  await new Promise(r => setImmediate(r))
  const { may } = host.assistants
  // It holds as the request comes in, and is gone by the time there is something to show: `open` looks at the folder before the door asks again.
  for (const [method, params, held] of [['client/project/show', { folder: outside }, 2], ['workspace/open', { path: outside }, 1]] as const) {
    let looks = 0
    t.mock.method(host.assistants, 'may', (name: string) => ++looks > held ? { look: false, start: false, settings: false } : may.call(host.assistants, name))
    assert.equal(code(await one.call(method, params)), 'assistantNotAllowed', method)
    t.mock.restoreAll()
    assert.equal(await page(), null, method)
  }
})

test('the command line shows a project too, and is told how to add a folder instead of asking about it', async t => {
  const { host, peer, page, project, outside } = await rig(t)
  await host.call('workspace/open', { path: project })
  const line = await peer()
  assert.ok(ok(await line.hello()).methods.includes('client/project/show'))
  assert.equal(ok(await line.call('client/project/show', { folder: project })).project.path, project)
  assert.equal((await page())?.page, 'project')
  await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  // A worktree the person opened beside its repository is a project of its own here, though a phone lists only the repository.
  const git = gitIn(project), tree = `${project}-fix`
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'Start'); git('worktree', 'add', '-q', tree)
  await host.call('workspace/open', { path: project }); await host.call('workspace/open', { path: tree })
  assert.equal(ok(await line.call('client/project/show', { folder: tree })).project?.path, tree)
  await host.call('assistants/pageOpened', { id: (await host.call('assistants/state', {})).page!.id })
  const answer = ok(await line.call('client/project/show', { folder: outside }))
  assert.equal(answer.project, null)
  assert.match(answer.note, /harnessdesk open/)
  assert.equal(await page(), null)
})

test('taking Start work away stops a task at every point before it is sent, gives the start back and leaves no conversation', async t => {
  const { host, agent, project } = await rig(t)
  const conversations = async () => (await host.call('session/list', { runtime: agent.info.id })).data
  await host.call('workspace/open', { path: project })
  const started = async () => (await host.call('app/mcpStarts/get', {})).started
  let asked = 0
  /** The person takes it away after this many checks have passed. */
  const after = (checks: number) => () => { if (++asked > checks) throw Object.assign(new Error('The person has just changed what this assistant may do.'), { wireCode: 'assistantNotAllowed' }) }
  let refused = 0
  for (; ; refused++) {
    assert.ok(refused < 20, 'a start that is allowed throughout goes through')
    asked = 0
    const before = agent.opened.length
    const answer = await host.clientBriefStart({ brief: 'Look', cwd: project, mode: 'read' }, after(refused)).then(run => ({ run }), (error: Error & { wireCode?: string }) => ({ error }))
    if ('run' in answer) break
    assert.equal(answer.error.wireCode, 'assistantNotAllowed', `${refused}: ${answer.error.message}`)
    for (const { session } of agent.opened.slice(before)) assert.deepEqual(session.sent, [], 'nothing reached the agent')
    assert.deepEqual((await conversations()).map(one => one.id), [], `no conversation is left after ${refused}`)
    assert.equal(await started(), 0, `given back after ${refused}`)
    assert.deepEqual((await host.call('brief/list', {})).filter(one => one.state === 'running'), [])
  }
  // As it is admitted, right before the agent opens, once it has, and twice as the brief is sent.
  assert.equal(refused, 5, `asked ${refused} times`)
  assert.equal(await started(), 1)
  // A further turn that is refused leaves the task there was, under the name it had.
  const [task] = await host.call('brief/list', {}), named = (await conversations())[0]!.title
  agent.opened.at(-1)!.session.answer('Done.')
  asked = 0
  await assert.rejects(host.clientBriefStart({ brief: 'More', continue: task!.id, title: 'Another name' }, after(1)), { wireCode: 'assistantNotAllowed' })
  assert.deepEqual((await conversations()).map(one => one.title), [named])
  assert.equal(await started(), 1)
  // One the person has begun to write in is theirs, and stays with what they wrote: before the refusal, or while its folder is read to take it away.
  const write = () => host.registry.enqueue(host.registry.get(agent.info.id, agent.opened.at(-1)!.session.id)!, 'mine', [{ type: 'text', text: 'Mine' }])
  for (const when of ['before', 'while'] as const) {
    asked = 0
    const remember = SessionWorktrees.prototype.remember
    let looked = 0
    const reading = t.mock.method(SessionWorktrees.prototype, 'remember', async function (this: SessionWorktrees, ...given: Parameters<typeof remember>) {
      if (asked >= 5) looked++
      await remember.apply(this, given)
      if (when === 'while' && asked >= 5) write()
    })
    await assert.rejects(host.clientBriefStart({ brief: 'Look again', cwd: project, mode: 'read' }, () => {
      if (++asked < 5) return
      if (when === 'before') write()
      after(0)()
    }), { wireCode: 'assistantNotAllowed' })
    reading.mock.restore()
    // With their words already waiting, nothing sets out to take the conversation away: on their way, they show nowhere for a moment.
    assert.equal(looked, when === 'before' ? 0 : 1)
    const { session } = agent.opened.at(-1)!
    assert.ok((await conversations()).some(one => one.id === session.id), `it is still there, written in ${when}`)
    // Their words are still to come or have gone to the agent, since nothing else would send them; the task's never go.
    const queued = () => host.registry.get(agent.info.id, session.id)!.queue.messages.filter(message => message.state !== 'sending').length
    const mine = () => session.sent.filter(sent => JSON.stringify(sent).includes('Mine')).length
    for (let tries = 0; queued() + mine() === 0 && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(queued() + mine(), 1, when)
    assert.ok(!JSON.stringify(session.sent).includes('Look again'), `the task was not sent, written in ${when}`)
  }
})

test('the copy made to test a commit goes with a start that was refused, and comes back with its conversation', async t => {
  const { host, agent, project } = await rig(t), git = gitIn(project)
  await writeFile(join(project, 'notes.txt'), 'words\n')
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'First')
  await host.call('workspace/open', { path: project })
  const copies = () => git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length
  let asked = 0
  await assert.rejects(host.clientBriefStart({ brief: 'Test', cwd: project, mode: 'read', commit: git('rev-parse', 'HEAD').trim() }, () => {
    if (++asked === 5) throw Object.assign(new Error('Taken away.'), { wireCode: 'assistantNotAllowed' })
  }), { wireCode: 'assistantNotAllowed' })
  assert.equal(copies(), 1)
  await host.call('session/remove', { runtime: agent.info.id, sessionId: agent.opened.at(-1)!.session.id, removed: false })
  assert.equal(copies(), 2)
})

test('closing the project while its task is opening stops the task', async t => {
  const { host, agent, assistant, project } = await rig(t)
  await host.call('workspace/open', { path: project })
  const one = await assistant({ start: true })
  const create = agent.createSession.bind(agent)
  agent.createSession = async options => { const session = await create(options); await host.call('workspace/forget', { path: project }); return session }
  assert.equal(code(await one.call('brief/start', { brief: 'Look', cwd: project, mode: 'read' })), 'folderNotOpen')
  assert.equal(agent.opened.length, 1)
  assert.deepEqual(agent.opened[0]!.session.sent, [])
  assert.deepEqual(await host.call('workspace/recent', {}), [], 'and it does not come back')
  assert.equal((await host.call('app/mcpStarts/get', {})).started, 0)
})

const FLOW = 'version: 2\nname: Demo\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship it }\n'

test('taking Start work away, or closing the project, stops a Flow before its Team is made', async t => {
  const { host, project, outside } = await rig(t)
  await mkdir(join(project, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(project, '.harnessdesk', 'flows', 'demo.yml'), FLOW)
  gitIn(project)('init', '-q', '-b', 'main'); gitIn(project)('add', '.'); gitIn(project)('commit', '-qm', 'Demo')
  await host.call('workspace/open', { path: project })
  const start = async (stillAllowed: () => void, source = FLOW) => {
    const { token } = await host.call('flow/preview', { root: project, source })
    return await host.clientStart({ root: project, source, sentence: 'Demo', token: token! }, 'example-client', stillAllowed)
      .then(run => ({ run }), (error: Error & { wireCode?: string }) => ({ error }))
  }
  const nothing = async (why: string) => {
    assert.deepEqual(await host.call('goal/list', {}), [], why)
    assert.equal((await host.call('app/mcpStarts/get', {})).started, 0, why)
  }
  const edited = await start(() => {}, FLOW.replace('Ship it', 'Something else'))
  assert.equal('error' in edited && edited.error.wireCode, 'mcpUnsavedFlow')
  await nothing('an edited copy')
  let refused = 0
  for (; ; refused++) {
    assert.ok(refused < 20)
    let asked = 0
    const answer = await start(() => { if (++asked > refused) throw Object.assign(new Error('Taken away.'), { wireCode: 'assistantNotAllowed' }) })
    if ('run' in answer) break
    assert.equal(answer.error.wireCode, 'assistantNotAllowed', answer.error.message)
    await nothing(`taken away after ${refused}`)
  }
  // As it is admitted, and in the queue that keeps the Team, right before it is kept.
  assert.equal(refused, 2, `asked ${refused} times`)
  assert.equal((await host.call('goal/list', {})).length, 1)
  // What the person has in front stays there.
  await host.call('workspace/open', { path: outside })
  assert.ok('run' in await start(() => {}))
  assert.deepEqual((await host.call('workspace/recent', {})).map(each => each.path), [outside, project])
  // Closed at the last moment, it is not started, and starting it does not open it again.
  let asked = 0
  let closing: Promise<unknown> | undefined
  const closed = await start(() => { if (++asked === 1) closing = host.call('workspace/forget', { path: project }) })
  await closing
  assert.equal('error' in closed && closed.error.wireCode, 'folderNotOpen', JSON.stringify(closed))
  assert.deepEqual((await host.call('workspace/recent', {})).map(each => each.path), [outside])
  // Closed while it waits to make its Team, it fails on the folder before anyone is asked again, and stops all the same.
  await host.call('workspace/open', { path: project })
  const { create } = GoalPlane.prototype
  t.mock.method(GoalPlane.prototype, 'create', async function (this: GoalPlane, ...given: Parameters<typeof create>) {
    await host.call('workspace/forget', { path: project })
    return await create.apply(this, given)
  })
  const teams = (await host.call('goal/list', {})).length
  const late = await start(() => {})
  assert.equal('error' in late && late.error.wireCode, 'folderNotOpen', JSON.stringify(late))
  assert.equal((await host.call('goal/list', {})).length, teams)
  for (const run of await host.call('flow/executions', {})) assert.ok(run.team || run.state === 'stopped', JSON.stringify(run))
})

test('a task’s changes are shown for the folder that is open, not for the rest of its repository', async t => {
  const { host, agent, assistant, peer, project } = await rig(t)
  const inside = join(project, 'inside'), git = gitIn(project)
  await writeFile(join(inside, 'own.txt'), 'one\n'); await writeFile(join(project, 'private.txt'), 'the rest\n'); await writeFile(join(project, 'moving.txt'), 'moved words\nand more of them\n')
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'First')
  await host.call('workspace/open', { path: inside })
  const one = await assistant({ start: true }), line = await peer()
  ok(await line.hello())
  const run = ok(await one.call('brief/start', { brief: 'Change', cwd: inside, mode: 'read' })).run
  await writeFile(join(inside, 'own.txt'), 'two\n'); await writeFile(join(project, 'private.txt'), 'the rest, changed\n')
  await writeFile(join(inside, 'config.yaml'), 'colour: blue\n\n\n\n\n\n\n\npassword: swordfish\n')
  git('mv', 'moving.txt', 'inside/moved.txt'); await writeFile(join(inside, 'moved.txt'), 'moved words\nand more of them\nand one more\n')
  agent.opened.at(-1)!.session.answer('Done.')
  const shown = ok(await one.call('brief/changes', { run }))
  const said = JSON.stringify(shown)
  assert.match(said, /own\.txt/); assert.doesNotMatch(said, /private\.txt|the rest|moving|moved words|swordfish/)
  assert.equal(shown.truncated, true)
  // The command line is the person's own, and leaves out no more than it did before there were assistants.
  const own = JSON.stringify(ok(await line.call('brief/changes', { run })))
  for (const each of [/private\.txt/, /moved\.txt/, /\+password: /]) assert.match(own, each)
  // The whole repository opened, all of it is a project's.
  await host.call('workspace/open', { path: project })
  assert.match(JSON.stringify(ok(await one.call('brief/changes', { run }))), /private\.txt/)
})

test('a task’s changes close with the worktree it works in, though the project beside it stays open', async t => {
  const { host, agent, assistant, project } = await rig(t)
  const git = gitIn(project), beside = `${project}-beside`
  await writeFile(join(project, 'own.txt'), 'one\n')
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'First'); git('worktree', 'add', '-q', '-b', 'beside', beside)
  await host.call('workspace/open', { path: project }); await host.call('workspace/open', { path: beside })
  const one = await assistant({ start: true })
  const run = ok(await one.call('brief/start', { brief: 'Change', cwd: beside, mode: 'read' })).run
  await writeFile(join(beside, 'own.txt'), 'two\n')
  agent.opened.at(-1)!.session.answer('Done.')
  assert.match(JSON.stringify(ok(await one.call('brief/changes', { run }))), /own\.txt/)
  await host.call('workspace/forget', { path: beside })
  for (const [method, params] of [['brief/changes', { run }], ['brief/start', { brief: 'More', continue: run }]] as const) assert.equal(code(await one.call(method, params)), 'folderNotOpen', method)
  // A test of a commit works in a copy the desk made of the project, so the project is what counts.
  const test = ok(await one.call('brief/start', { brief: 'Test', cwd: project, mode: 'read', commit: git('rev-parse', 'HEAD').trim() })).run
  agent.opened.at(-1)!.session.answer('Fine.')
  ok(await one.call('brief/changes', { run: test }))
  await host.call('workspace/forget', { path: project })
  assert.equal(code(await one.call('brief/changes', { run: test })), 'folderNotOpen')
})

test('the library is names, except for what is in an open project, and no key in either', async t => {
  const { host, assistant, peer, project, outside } = await rig(t)
  const skill = async (root: string, name: string, words: string) => {
    await mkdir(join(root, '.agents', 'skills', name), { recursive: true })
    await writeFile(join(root, '.agents', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} it\n---\n${words}\n`)
    return join(root, '.agents', 'skills', name)
  }
  const own = await skill(project, 'tidy', 'Fold everything.\nDB_PASSWORD=swordfish\nThen stop.')
  const other = await skill(outside, 'elsewhere', 'The person’s own words.')
  await writeFile(join(project, 'README.md'), 'Not a skill.\n')
  await symlink(other, join(project, '.agents', 'skills', 'led-out'))
  await writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { command: 'notes', env: { NOTES_KEY: 'swordfish' } } } }))
  await host.call('workspace/open', { path: project })
  const one = await assistant(), line = await peer()
  ok(await line.hello())
  const library = ok(await one.call('library/read', { cwd: project })), whole = ok(await line.call('library/read', { cwd: project }))
  assert.deepEqual(library.entries.map((each: any) => each.name), whole.entries.map((each: any) => each.name))
  for (const each of library.entries) {
    for (const copy of each.copies) assert.ok(copy.path.startsWith(project), copy.path)
    // The library reads these from whichever copy it comes to first, in an open project or not.
    assert.deepEqual([each.title, each.description], [null, null], each.name)
  }
  assert.ok(whole.entries.some((each: any) => each.description === 'tidy it'), 'the command line has them')
  for (const gap of library.gaps) assert.equal(gap.reason, 'HarnessDesk could not read all of it.')
  assert.doesNotMatch(JSON.stringify(library), /swordfish/)
  const definition = (path: string, kind = 'skill', name = 'tidy') => one.call('library/definition', { kind, name, path, cwd: project })
  const read = ok(await definition(own))
  assert.match(read.text, /Fold everything[\s\S]*Then stop/); assert.doesNotMatch(read.text, /swordfish/); assert.equal(read.truncated, true)
  assert.match(ok(await line.call('library/definition', { kind: 'skill', name: 'tidy', path: own, cwd: project })).text, /swordfish/, 'the person’s own command line reads it whole')
  assert.equal(ok(await definition(join(project, '.agents', 'skills', 'led-out'), 'skill', 'led-out')), null)
  assert.equal(ok(await definition(join(project, '.mcp.json'), 'mcp', 'notes')), null)
  assert.equal(ok(await definition(other, 'skill', 'elsewhere')), null)
  // Calling something a skill does not make it one, nor does naming one skill and pointing at another file.
  for (const [path, name] of [[join(project, '.mcp.json'), 'notes'], [join(project, 'README.md'), 'tidy'], [join(project, 'README.md'), 'README'], [own, 'notes']] as const) {
    assert.equal(ok(await definition(path, 'skill', name)), null, `${name} at ${path}`)
  }
  // The project closes while the library is read for it.
  const { read: readAll } = LibraryUpdates.prototype
  t.mock.method(LibraryUpdates.prototype, 'read', async function (this: LibraryUpdates, ...given: Parameters<typeof readAll>) {
    const found = await readAll.apply(this, given)
    await host.call('workspace/forget', { path: project })
    return found
  })
  assert.equal(ok(await definition(own)), null)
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
