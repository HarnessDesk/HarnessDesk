import assert from 'node:assert/strict'
import fsPromises, { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { itemId, runtimeId, turnId, type AgentSession, type RuntimeId, type Session, type SessionId, type SessionSettings, type UserContent } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { saveProjectRepositories } from '../src/project-repositories.js'
import { StateStore } from '../src/state.js'
import { TranscriptStore } from '../src/transcripts.js'
import { directFolderPath } from '../src/workspace.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

/**
 * A started host with two runtimes that differ only in whether they take extra folders, and `acme`, an ordinary
 * folder open as a project: two repositories inside it and one outside it, all three linked. `work` holds the
 * project, and is not itself one.
 */
const desk = async (t: { after: (fn: () => unknown) => void }, base?: string) => {
  const made = await mkdtemp(join(base ?? tmpdir(), 'hd-linked-session-'))
  // A linked repository is kept where it really is, so the desk's folders are, unless it is built to show a spelling that differs.
  const scratch = base === undefined ? await realpath(made) : made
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

const ACP_PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

/** The extra directories an ACP agent was sent when it opened a new conversation, off its own record. */
const sentOnNew = async (log: string, conversation: string) =>
  (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { method: string; sessionId: string; additionalDirectories: string[] | null })
    .filter(open => open.method === 'session/new' && open.sessionId === conversation)
    .map(open => open.additionalDirectories)

test('a conversation in a project is given its linked repositories as additional directories over ACP, which it reports, and moves between agents', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-acp-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const log = join(scratch, 'opens.jsonl')
  const acp = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [ACP_PEER],
    env: { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_STORE: join(scratch, 'peer.json'), FAKE_ACP_OPENS: log },
  })
  host.register(acp)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  // The agent is sent the repository outside the folder, and the folder it is in is not repeated.
  assert.deepEqual(await sentOnNew(log, original.id), [[outside]])
  // It reports what it was sent, its own folder first, and the host takes the repository to be its project's.
  const held = (id: SessionId) => host.registry.get(acp.info.id, id)?.session.settings
  assert.deepEqual(held(original.id)?.workspaceRoots, [anchor, outside])
  await until(() => held(original.id)?.projectRoots !== undefined, 5_000, 'the host to judge the conversation')
  assert.deepEqual(held(original.id)?.projectRoots, [outside])
  // So it is an ordinary conversation, which another agent that takes extra folders can take over, and is given the same
  // ones there...
  const toTakes = await host.call('session/switchAgent', { runtime: acp.info.id, sessionId: original.id, targetRuntime: takes.info.id, attemptId: 'acp-to-roots' })
  assert.equal(toTakes.segments.length, 2)
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
  // ...and back into the agent over ACP, which is sent the project's repository again and takes the first message.
  const back = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: toTakes.segments[1]!.sessionId, targetRuntime: acp.info.id, attemptId: 'roots-to-acp' })
  const active = back.segments[2]!
  assert.equal(active.runtime, acp.info.id)
  assert.deepEqual(await sentOnNew(log, active.sessionId), [[outside]])
  const { turnId: sentTurn } = await host.call('turn/send', { ...active, input: typed('Carry on') })
  await until(() => host.registry.get(active.runtime, active.sessionId)?.session.turns.some(turn => turn.id === sentTurn && turn.status === 'completed') === true, 10_000, 'the first message to be answered')
  // Another conversation over ACP goes to an agent that takes no extra folders as well, which is handed none.
  const other = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  const toPlain = await host.call('session/switchAgent', { runtime: acp.info.id, sessionId: other.id, targetRuntime: refuses.info.id, attemptId: 'acp-to-plain' })
  assert.equal(toPlain.segments.length, 2)
  assert.equal(refuses.lastCreateOptions?.workspaceRoots, undefined)
})

test('a repository linked through a link to its parent folder is given to a conversation where it really is, and does not hold it from another agent', async t => {
  const { host, work, anchor, outside, takes, refuses } = await desk(t)
  // As a person's own `code` folder can lead to another volume: the repository is spelled through a link to its parent.
  const code = join(work, 'code'); await symlink(dirname(outside), code, 'dir')
  const saved = await host.call('workspace/repositories/set', { root: anchor, paths: [join(code, basename(outside))] })
  assert.deepEqual(saved.members, [{ path: outside, folder: basename(outside) }])
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
  assert.deepEqual(takes.sessions.get(original.id)?.settings().workspaceRoots, [anchor, outside])
  // The folder it holds is the project's, so the conversation is still an ordinary one that another agent can take over.
  const line = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'through-a-link' })
  assert.equal(line.segments.length, 2)
  assert.equal(refuses.lastCreateOptions?.workspaceRoots, undefined)
})

test('a conversation is not held from other agents because the disk was silent the second time the host looked at its project', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  // The host reads the project's links to hand the agent its folders, and is then handed the agent's `createSession`
  // to call: from that moment the disk fails for a moment, as a volume can while it is busy, and anything it is asked
  // is told the linked repository is not one.
  let failing = false
  const create = takes.createSession.bind(takes)
  Object.defineProperty(takes, 'createSession', { configurable: true, get: () => { failing = true; return create } })
  t.after(() => { Reflect.deleteProperty(takes, 'createSession') })
  const lstat = fsPromises.lstat
  const linked = join(outside, '.git')
  const hook = t.mock.method(fsPromises, 'lstat', async (...args: Parameters<typeof lstat>) => {
    if (failing && String(args[0]) === linked) throw Object.assign(new Error('input/output error'), { code: 'EIO' })
    return lstat(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  failing = false
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
  // Which of its folders the project gave it was read when they were given. What a second reading of the disk says
  // does not change it: the folder is the project's, so another agent may take the conversation over.
  const line = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'silent-disk' })
  assert.equal(line.segments.length, 2)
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

/**
 * What the host told every window of a conversation's settings, in order. Only what it said of this runtime's
 * conversations: the fake claims one runtime id on every session it announces, so the host also holds each
 * conversation under that id, and says as much of that copy as of the one a window would be holding.
 */
const heardSettings = (host: Host, runtime: RuntimeId) => {
  const all: { id: string; settings: SessionSettings }[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.runtime === runtime && notification.params.event.type === 'session/settings') {
      all.push({ id: String(notification.params.event.sessionId), settings: notification.params.event.settings })
    }
  })
  const latest = (id: string) => all.findLast(heard => heard.id === id)?.settings
  return { all, latest }
}

test('a conversation is told which of its extra folders its project gave it, and a folder a caller asked for is not among them', async t => {
  const { host, work, anchor, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const notes = join(work, 'notes')
  const own = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  // A caller that names a folder, and says it is the project's own, has said nothing the host believes.
  const asked = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [notes], projectRoots: [notes] } })
  await until(() => Boolean(heard.latest(own.id)?.projectRoots && heard.latest(asked.id)?.projectRoots), 5_000, 'the host to judge both conversations')
  assert.deepEqual(heard.latest(own.id)?.workspaceRoots, [anchor, outside])
  assert.deepEqual(heard.latest(own.id)?.projectRoots, [outside])
  assert.deepEqual(heard.latest(asked.id)?.workspaceRoots, [anchor, notes, outside])
  assert.deepEqual(heard.latest(asked.id)?.projectRoots, [outside])
  // A window that opens either later is given what the host holds, which is the same.
  for (const id of [own.id, asked.id]) assert.deepEqual(host.registry.get(takes.info.id, id)?.session.settings?.projectRoots, [outside])
  assert.ok(heard.all.every(({ settings }) => !settings.projectRoots?.includes(notes)))
})

test('an ordinary conversation has no folder to be told of, and one holding only a caller\'s folder is told none is the project\'s', async t => {
  const { host, work, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const notes = join(work, 'notes'), elsewhere = join(work, 'elsewhere')
  await mkdir(elsewhere)
  const plain = await host.call('session/create', { runtime: takes.info.id, options: { cwd: elsewhere } })
  // Outside the project, a folder that is asked for is the only one beyond the working folder.
  const asked = await host.call('session/create', { runtime: takes.info.id, options: { cwd: elsewhere, workspaceRoots: [notes] } })
  await until(() => Boolean(heard.latest(asked.id)?.projectRoots), 5_000, 'the host to judge the conversation')
  assert.deepEqual(heard.latest(asked.id)?.projectRoots, [])
  assert.equal(heard.latest(plain.id)?.projectRoots, undefined)
  assert.equal(host.registry.get(takes.info.id, plain.id)?.session.settings?.projectRoots, undefined)
})

// The system's own spelling of a temporary folder differs from the one it is reached by (`/tmp` and `/private/tmp`).
test('the working folder under its other spelling is told with the project\'s folders, as a window counts it as an extra folder', { skip: process.platform !== 'darwin' }, async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t, '/tmp')
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const other = directFolderPath(anchor)
  assert.notEqual(other, anchor)
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [other] } })
  await until(() => Boolean(heard.latest(original.id)?.projectRoots), 5_000, 'the host to judge the conversation')
  assert.deepEqual(heard.latest(original.id)?.workspaceRoots, [anchor, other, outside])
  // A window compares spellings as text, so the folder it would count beyond the working one is told as the host's;
  // the host does not hold it against the conversation either, and carries it to an agent that takes no extra folders.
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [other, outside])
  const line = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'alias' })
  assert.equal(line.segments.length, 2)
})

test('a repository unlinked after a conversation began is no longer told as the project\'s, and is again once it is linked', async t => {
  const { host, anchor, web, api, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 0, 5_000, 'the host to judge again once a repository was unlinked')
  assert.deepEqual(host.registry.get(takes.info.id, original.id)?.session.settings?.projectRoots, [])
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside] })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge again once it was linked')
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [outside])
})

test('a conversation says nothing of its project\'s folders from when the links change until the host has judged them again', async t => {
  const { host, anchor, web, api, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 0, 5_000, 'the host to judge again once a repository was unlinked')
  // What the project had given it is taken off as the links change, not left standing until the disk has said it no longer holds.
  const said = heard.all.filter(({ id }) => id === original.id).map(({ settings }) => settings.projectRoots)
  assert.deepEqual(said.slice(-3), [[outside], undefined, []])
})

test('a project admitted by starting a Team in it is judged again, as one opened is', async t => {
  const { host, anchor, web, api, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  // A repository linked into the project is an open folder, not a project the person opened, so links recorded under
  // its own path do not count.
  const team = await makeRepo(), stranger = await makeRepo()
  await team.git('commit', '--allow-empty', '-m', 'Initial fixture')
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, team.dir] })
  await host.call('workspace/repositories/set', { root: team.dir, paths: [stranger.dir] })
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: team.dir, workspaceRoots: [stranger.dir] } })
  await until(() => Boolean(heard.latest(original.id)?.projectRoots), 5_000, 'the host to judge the conversation')
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [])
  // Starting a Team in it makes it one the person has open, and the links recorded under it count from then on.
  await host.call('goal/start', { root: team.dir, sentence: 'Inspect the repository' })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge again once the project was admitted')
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [stranger.dir])
})

test('a conversation reopened is told what is the host\'s to say of it as the host holds it, whatever its agent reports', async t => {
  const { host, work, anchor, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  // The agent's own handle goes on saying a folder nobody linked is the project's, and that it was seated as an Agent.
  const notes = join(work, 'notes')
  await takes.sessions.get(original.id)!.updateSettings({ projectRoots: [notes], agent: 'forged' })
  // What the host tells windows when it reopens a conversation is the registry's record of its settings, or, where the
  // registry holds none, the handle's own: here a record that holds none.
  const upsert = host.registry.upsert.bind(host.registry)
  const hook = t.mock.method(host.registry, 'upsert', (session: Session, live: AgentSession | null) => {
    const record = upsert(session, live)
    const { settings: _held, ...without } = record.session
    record.session = without
    return record
  })
  t.after(() => hook.mock.restore())
  host.registry.detachAll(takes.info.id, original.id)
  const before = heard.all.length
  await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  hook.mock.restore()
  const told = heard.all.slice(before).filter(({ id }) => id === String(original.id))
  assert.ok(told.length > 0, 'the host tells windows the settings of what it reopened')
  assert.ok(told.every(({ settings }) => !settings.projectRoots?.includes(notes)))
  assert.deepEqual(told.at(-1)?.settings.projectRoots, [outside])
  assert.ok(told.every(({ settings }) => settings.agent === undefined))
})

test('a folder an agent reports as the project\'s is not told as the project\'s unless the project links it', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  // The agent now holds a folder nobody linked, and says that it is the project's.
  await takes.sessions.get(original.id)!.updateSettings({ workspaceRoots: [anchor, outside, '/'], projectRoots: [outside, '/'] })
  await until(() => heard.latest(original.id)?.workspaceRoots?.includes('/') === true && heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the folders as they now are')
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [outside])
  assert.ok(heard.all.every(({ settings }) => !settings.projectRoots?.includes('/')))
})

test('a project forgotten and then opened again is told as the project\'s of the folders it linked, as it was before', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  await host.call('workspace/forget', { path: anchor })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 0, 5_000, 'the host to judge again once the project was forgotten')
  // The links were kept with the project, and count again when the person opens it.
  await host.call('workspace/open', { path: anchor })
  await until(() => heard.latest(original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge again once the project was opened')
  assert.deepEqual(heard.latest(original.id)?.projectRoots, [outside])
})

test('a conversation whose history was rebuilt from what was stored is still told which of its folders its project gave it', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  const heard = heardSettings(host, takes.info.id)
  takes.echoesAtCreate = true
  const fresh = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  await until(() => heard.latest(fresh.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the conversation')
  const started: Session[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.runtime === takes.info.id && notification.params.event.type === 'session/started') started.push(notification.params.event.session)
  })
  // A stored body for it, then the body let go, so that what arrives next is held beside it until the body can be read.
  const body: Session = { runtime: takes.info.id, id: fresh.id, cwd: anchor, createdAt: 1, updatedAt: 1, status: { type: 'idle' }, itemsLoaded: true,
    settings: { cwd: anchor, model: 'm', workspaceRoots: [anchor, outside] },
    turns: [{ id: turnId('one'), status: 'completed', items: [{ id: itemId('i'), type: 'assistantMessage', text: 'saved' }] }] }
  const record = host.registry.upsert(body, null)
  await host.call('session/close', { runtime: body.runtime, sessionId: body.id })
  assert.equal(record.session.itemsLoaded, false)
  let unavailable = true
  const read = TranscriptStore.prototype.readRetainedTurnsAtBase
  t.mock.method(TranscriptStore.prototype, 'readRetainedTurnsAtBase', function(this: TranscriptStore, ...args: Parameters<typeof read>) {
    return unavailable ? null : read.apply(this, args)
  })
  const item = { id: itemId('late'), type: 'assistantMessage' as const, text: '' }
  takes.emit({ type: 'item/started', sessionId: body.id, turnId: turnId('one'), item })
  assert.equal(record.transcriptIncomplete, true)
  unavailable = false
  takes.emit({ type: 'item/completed', sessionId: body.id, turnId: turnId('one'), item: { ...item, text: 'later' } })
  assert.equal(record.transcriptIncomplete, false)
  assert.ok(record.session.itemsLoaded)
  // Held and told alike, for the folders it still names.
  assert.deepEqual(record.session.settings?.projectRoots, [outside])
  assert.deepEqual(started.findLast(session => session.id === body.id)?.settings?.projectRoots, [outside])
})
