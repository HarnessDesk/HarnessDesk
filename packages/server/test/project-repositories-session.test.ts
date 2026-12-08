import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { runtimeId, type UserContent } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { saveProjectRepositories } from '../src/project-repositories.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

/**
 * A started host with two runtimes that differ only in whether they take extra folders, and `acme`, an ordinary
 * folder open as a project: two repositories inside it and one outside it, all three linked. `work` holds the
 * project, and is not itself one.
 */
const desk = async (t: { after: (fn: () => unknown) => void }) => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-session-'))
  const work = join(scratch, 'work')
  const anchor = join(work, 'acme')
  const web = join(anchor, 'web'), api = join(anchor, 'api')
  for (const repository of [web, api]) await mkdir(join(repository, '.git'), { recursive: true })
  const outside = await makeRepo()
  // Neither keeps the fixture's own id: every fake session claims it, so two fakes that both mint `fake-session-1` would
  // be one conversation to a host that is asked to carry a chat from one to the other.
  const takes = new FakeRuntime({ id: runtimeId('fake-roots'), capabilities: { workspaceRoots: true } })
  const refuses = new FakeRuntime({ id: runtimeId('fake-plain') })
  const host = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  host.register(takes)
  host.register(refuses)
  await host.start()
  // Hooks run in the order they were given: the host stops writing before its folder goes.
  t.after(() => host.dispose())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await host.call('workspace/open', { path: anchor })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside.dir] })
  return { host, work, anchor, web, api, outside: outside.dir, takes, refuses }
}

test('a conversation in a project gets its linked repositories as extra roots only where the runtime accepts them', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  // The repositories inside the folder are already reachable from it, so only the one outside it is added.
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
  await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  assert.equal(refuses.lastCreateOptions?.workspaceRoots, undefined)
})

test('a folder inside the project, or reached through a link to it, belongs to the project', async t => {
  const { host, work, anchor, web, api, outside, takes } = await desk(t)
  // Opened in one of its repositories, a conversation reaches the others, and does not list its own folder twice.
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: web } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [web, api, outside])
  // The project is judged where it really is, as it was recorded: a link to it is the same project, under the
  // spelling the caller gave.
  const alias = join(work, 'alias')
  await symlink(anchor, alias, 'dir')
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: alias } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [alias, outside])
})

test('a conversation in a folder that holds the project, or in one of its linked repositories, does not pick up its links', async t => {
  const { host, work, outside, takes } = await desk(t)
  // Only the project folder, and what is inside it, carries the project's links.
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: work } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: outside } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
})

test('links count only for a project the person has open, not a forgotten one and not a linked repository given links of its own', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  const stranger = await makeRepo()
  // A linked repository is an open root, so links can be recorded under it; it is still not a project the person opened.
  await host.call('workspace/repositories/set', { root: outside, paths: [stranger.dir] })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: outside } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
  // Forgetting the project closes its repositories, and a conversation in its folder is told of none of them.
  await host.call('workspace/forget', { path: anchor })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
})

test('folders a caller asks for stay between the working folder and the linked repositories, and nothing is listed twice', async t => {
  const { host, work, anchor, outside, takes, refuses } = await desk(t)
  const notes = join(work, 'notes')
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [notes, outside] } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, notes, outside])
  // Where nothing is added, what the caller asked for goes through as it came.
  await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  assert.deepEqual(refuses.lastCreateOptions?.workspaceRoots, [notes])
})

const typed = (text: string): UserContent[] => [{ type: 'text', text }]

test('a conversation holding its project\'s linked repositories can be switched to an agent that takes no extra folders', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  // Like Codex, it reports the folders it was given, so the host sees them on the live conversation.
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.sessions.get(original.id)?.settings().workspaceRoots, [anchor, outside])
  const line = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'out' })
  assert.equal(line.segments.length, 2)
  assert.equal(line.segments[1]?.runtime, refuses.info.id)
  // The agent that takes no extra folders is handed none.
  assert.equal(refuses.lastCreateOptions?.workspaceRoots, undefined)
})

test('a conversation switched to an agent that takes extra folders is given its project\'s linked repositories there, and can send', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  const line = await host.call('session/switchAgent', { runtime: refuses.info.id, sessionId: original.id, targetRuntime: takes.info.id, attemptId: 'into' })
  const active = line.segments[1]!
  // The new agent is told what a new conversation there would be: the folder it is in, then the repository outside it.
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [await realpath(anchor), outside])
  // Its first message is not refused for the folders it holds: they are the project's.
  const live = takes.sessions.get(active.sessionId)!
  const sent: (readonly UserContent[])[] = []
  const send = live.send.bind(live)
  live.send = input => { sent.push(input); return send(input) }
  await host.call('turn/send', { ...active, input: typed('Carry on') })
  assert.equal(sent.length, 1)
})

test('a conversation given folders by its caller still cannot be switched, whether or not the agent reports them', async t => {
  const { host, work, anchor, takes, refuses } = await desk(t)
  const notes = join(work, 'notes')
  // This one does not report what it was given: only what the host recorded when it was created can refuse it.
  const silent = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  await assert.rejects(host.call('session/switchAgent', { runtime: takes.info.id, sessionId: silent.id, targetRuntime: refuses.info.id, attemptId: 'silent' }), /ordinary, unarchived chat/)
  takes.echoesAtCreate = true
  const reporting = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  await assert.rejects(host.call('session/switchAgent', { runtime: takes.info.id, sessionId: reporting.id, targetRuntime: refuses.info.id, attemptId: 'reporting' }), /ordinary, unarchived chat/)
  assert.equal(refuses.sessions.size, 0)
})

test('a conversation whose agent reports a folder the project does not link is refused, and goes once it reports only the project\'s', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  const live = takes.sessions.get(original.id)!
  const request = { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'reported' }
  await live.updateSettings({ workspaceRoots: [anchor, outside, '/'] })
  await assert.rejects(host.call('session/switchAgent', request), /ordinary, unarchived chat/)
  assert.equal(refuses.sessions.size, 0)
  await live.updateSettings({ workspaceRoots: [anchor, outside] })
  assert.equal((await host.call('session/switchAgent', request)).segments.length, 2)
})

test('a repository unlinked after a conversation began is no longer the project\'s, and the conversation holding it is refused', async t => {
  const { host, anchor, web, api, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  await assert.rejects(host.call('session/switchAgent', { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'unlinked' }), /ordinary, unarchived chat/)
})

test('a switch is refused when the new agent holds a folder beyond its project\'s links, and nothing is linked', async t => {
  const { host, anchor, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  const allocate = takes.createSession.bind(takes)
  takes.createSession = async options => {
    const session = await allocate(options)
    await session.updateSettings({ workspaceRoots: [...(options.workspaceRoots ?? []), '/'] })
    return session
  }
  const source = { runtime: refuses.info.id, sessionId: original.id }
  await assert.rejects(host.call('session/switchAgent', { ...source, targetRuntime: takes.info.id, attemptId: 'beyond' }), /extra workspace folders/)
  assert.equal(await host.call('session/conversation', source), null)
})

test('a new agent that takes another folder after the switch cannot send until the project is opened again', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  const line = await host.call('session/switchAgent', { runtime: refuses.info.id, sessionId: original.id, targetRuntime: takes.info.id, attemptId: 'later' })
  const active = line.segments[1]!
  const live = takes.sessions.get(active.sessionId)!
  await live.updateSettings({ workspaceRoots: [...live.settings().workspaceRoots!, '/'] })
  await assert.rejects(host.call('turn/send', { ...active, input: typed('Carry on') }), /changed its working folder/)
  // Back to the project's own, the first message goes.
  await live.updateSettings({ workspaceRoots: [await realpath(anchor), outside] })
  await host.call('turn/send', { ...active, input: typed('Carry on') })
})

test('a linked repository that is no longer a folder is not handed to an agent', async t => {
  const { host, work, anchor, web, api, outside, takes } = await desk(t)
  const gone = join(work, 'gone'), swapped = join(work, 'swapped')
  for (const dir of [gone, swapped]) await mkdir(join(dir, '.git'), { recursive: true })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, gone, swapped] })
  await rm(gone, { recursive: true })
  await rm(swapped, { recursive: true })
  await writeFile(swapped, 'a file where the repository was')
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
})

test('a linked repository replaced by a link to its parent folder, or no longer a repository, is not handed to an agent', async t => {
  const { host, work, anchor, web, api, outside, takes } = await desk(t)
  const swapped = join(work, 'swapped'), emptied = join(work, 'emptied')
  for (const dir of [swapped, emptied]) await mkdir(join(dir, '.git'), { recursive: true })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, swapped, emptied] })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside, swapped, emptied])
  // One is replaced by a link to the folder that holds it, which is a repository too, so that only where the link now
  // leads tells it from the repository that was linked; and another stops being a repository.
  await mkdir(join(work, '.git'))
  await rm(swapped, { recursive: true })
  await symlink(dirname(swapped), swapped, 'dir')
  await rm(join(emptied, '.git'), { recursive: true })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
})

test('a project remembered only by its path carries its links, as it admits them as open folders', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-path-'))
  const anchor = join(scratch, 'acme'), other = join(scratch, 'other')
  await mkdir(anchor)
  await mkdir(other)
  const outside = await makeRepo()
  await outside.git('commit', '--allow-empty', '-m', 'Initial fixture')
  const state = new StateStore(join(scratch, 'state', 'state.json'))
  await state.load()
  // As a folder opened before the host noted where it really is is kept: its path, and nothing else. A later
  // folder takes the place at the top of the list, where the host would fill the physical folder in.
  const named = await realpath(anchor)
  await state.touchWorkspace({ path: named, name: 'acme', lastOpenedAt: 1 })
  await state.touchWorkspace({ path: other, name: 'other', lastOpenedAt: 2 })
  await saveProjectRepositories(state, named, [outside.dir])
  const takes = new FakeRuntime({ id: runtimeId('fake-roots'), capabilities: { workspaceRoots: true } })
  const host = new Host({ state, logger: silent, version: 'test' })
  host.register(takes)
  await host.start()
  t.after(() => host.dispose())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  assert.equal(state.state.workspaces.find(entry => entry.path === named)?.realPath, undefined)
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: named } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [named, outside.dir])
  // The host admits the linked repository as an open folder under the same record.
  assert.ok(await host.call('git/status', { root: outside.dir }))
})
