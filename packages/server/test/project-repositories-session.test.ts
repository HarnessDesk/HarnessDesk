import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fsPromises, { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { itemId, runtimeId, turnId, type AgentSession, type RuntimeId, type Session, type SessionId, type SessionSettings, type UserContent } from '@harnessdesk/protocol'
import { ConversationSegments } from '../src/conversation-segments.js'
import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Host } from '../src/host.js'
import { saveProjectRepositories } from '../src/project-repositories.js'
import { StateStore } from '../src/state.js'
import { TranscriptStore } from '../src/transcripts.js'
import { directFolderPath, holdRoots } from '../src/workspace.js'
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
  const state = new StateStore(join(scratch, 'state', 'state.json'))
  const host = new Host({ state, logger: silent, version: 'test' })
  host.register(takes)
  host.register(refuses)
  await host.start()
  // Hooks run in the order they were given: the host stops writing before its folder goes.
  t.after(() => host.dispose())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await host.call('workspace/open', { path: anchor })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside.dir] })
  return { host, state, scratch, work, anchor, web, api, outside: outside.dir, takes, refuses }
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

test('a conversation whose history was rebuilt from what was stored is still told the folders its agent was last stated, though the body it was rebuilt from names none', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  takes.echoesAtCreate = true
  const fresh = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  const started: Session[] = []
  host.addBroadcaster(notification => {
    if (notification.method === 'event' && notification.params.runtime === takes.info.id && notification.params.event.type === 'session/started') started.push(notification.params.event.session)
  })
  // A stored body that says nothing of its folders, as the body of a conversation opened by a handle that named none is, and
  // the body let go, so that what arrives next is held beside it until the body can be read.
  const body: Session = { runtime: takes.info.id, id: fresh.id, cwd: anchor, createdAt: 1, updatedAt: 1, status: { type: 'idle' }, itemsLoaded: true,
    settings: { cwd: anchor, model: 'm' },
    turns: [{ id: turnId('one'), status: 'completed', items: [{ id: itemId('i'), type: 'assistantMessage', text: 'saved' }] }] }
  const record = host.registry.upsert(body, null)
  await host.call('session/close', { runtime: body.runtime, sessionId: body.id })
  assert.equal(record.session.itemsLoaded, false)
  // The agent was last stated its project's folders, and holds only what it was stated: that is what the conversation holds.
  record.rootsStated = [anchor, outside]
  let unavailable = true
  const read = TranscriptStore.prototype.readRetainedTurnsAtBase
  t.mock.method(TranscriptStore.prototype, 'readRetainedTurnsAtBase', function(this: TranscriptStore, ...args: Parameters<typeof read>) {
    return unavailable ? null : read.apply(this, args)
  })
  const item = { id: itemId('late'), type: 'assistantMessage' as const, text: '' }
  takes.emit({ type: 'item/started', sessionId: body.id, turnId: turnId('one'), item })
  assert.equal(record.transcriptIncomplete, true)
  unavailable = false
  const before = started.length
  takes.emit({ type: 'item/completed', sessionId: body.id, turnId: turnId('one'), item: { ...item, text: 'later' } })
  assert.equal(record.transcriptIncomplete, false)
  assert.ok(record.session.itemsLoaded)
  // Held and told alike, as the conversation said them before its history was rebuilt: the body that was rebuilt is told to
  // the windows with the folders, not as the stored body said them.
  assert.deepEqual(record.session.settings?.workspaceRoots, [anchor, outside])
  const pushed = started.slice(before).filter(session => session.id === body.id)
  assert.ok(pushed.length > 0, 'the rebuilt body is told to the windows')
  for (const session of pushed) assert.deepEqual(session.settings?.workspaceRoots, [anchor, outside])
})

// A conversation that is opened again, or branched, is given its project's repositories as a new one is: the agent
// forgets the extra folders it was opened with when it restarts, and a reopen is all it is told them by.

/**
 * An agent that takes extra folders and reports the ones it was opened with, under the runtime id every fake session
 * announces itself by. A conversation it reopens is then the one the host already held, where an agent under an id of its
 * own would leave a window reading the copy that was left behind.
 */
const reporting = (host: Host): FakeRuntime => {
  const agent = new FakeRuntime({ capabilities: { workspaceRoots: true } })
  agent.echoesAtCreate = true
  host.register(agent)
  return agent
}

/** A repository outside the project, under a name of its own. */
const library = async (scratch: string): Promise<string> => {
  const path = join(scratch, 'shared-lib')
  await mkdir(join(path, '.git'), { recursive: true })
  return path
}

/**
 * What the agent's own restart does to a conversation: the desk no longer holds it open, and neither does the agent,
 * which keeps the conversation but none of the folders it was opened with. The next open of it is a reopen, and what
 * the agent is handed then is all it has.
 */
const restart = (host: Host, runtime: FakeRuntime, id: SessionId): void => {
  host.registry.detachAll(runtime.info.id, id)
  runtime.sessions.delete(id)
}

/** A runtime that answers a reopen with `resumeSession` alone, as one that keeps no ownership of an attempt does. */
const withoutAttempts = (runtime: FakeRuntime): void => {
  for (const verb of ['resumeOwner', 'beginResumeAttempt']) Object.defineProperty(runtime, verb, { value: undefined, configurable: true })
}

/** What a window counts against a switch: a folder beyond the working one that the host did not say is the project's. */
const heldBeyondProject = (settings: SessionSettings | undefined): string[] =>
  (settings?.workspaceRoots ?? []).filter(path => path !== settings?.cwd && !settings?.projectRoots?.includes(path))

/** A conversation's settings as the host holds them, which is what a window opening it is told. */
const settingsOf = (host: Host, runtime: RuntimeId, id: SessionId): SessionSettings | undefined => host.registry.get(runtime, id)?.session.settings

for (const mode of ['coordinated', 'direct'] as const) {
  test(`a conversation the agent no longer has open is reopened with its project's linked repositories, which it reports and the host attests (${mode})`, async t => {
    const { host, scratch, anchor, web, api, outside, refuses } = await desk(t)
    const agent = reporting(host)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    assert.deepEqual(agent.lastCreateOptions?.workspaceRoots, [anchor, outside])
    // A repository linked since the conversation began is the project's now, and tells a reopen from what the host held
    // of the conversation before.
    const added = await library(scratch)
    await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
    restart(host, agent, original.id)
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    // Handed what a new conversation in the project is: the folder it is in, then the repositories outside it.
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside, added])
    assert.deepEqual(agent.sessions.get(original.id)?.settings().workspaceRoots, [anchor, outside, added])
    assert.deepEqual(settingsOf(host, agent.info.id, original.id)?.workspaceRoots, [anchor, outside, added])
    await until(() => settingsOf(host, agent.info.id, original.id)?.projectRoots?.length === 2, 5_000, 'the host to judge the reopened conversation')
    assert.deepEqual(settingsOf(host, agent.info.id, original.id)?.projectRoots, [outside, added])
    // So a window counts nothing against a switch, and another agent can take the conversation over.
    assert.deepEqual(heldBeyondProject(settingsOf(host, agent.info.id, original.id)), [])
    await host.call('session/read', { runtime: agent.info.id, sessionId: original.id })
    const line = await host.call('session/switchAgent', { runtime: agent.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: `reopened-${mode}` })
    assert.equal(line.segments.length, 2)
  })
}

test('a conversation reopened after the host itself restarted is given its project\'s linked repositories', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const agent = reporting(host)
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.lastCreateOptions?.workspaceRoots, [anchor, outside])
  // Nothing of the conversation is held in memory, here or in the agent: the host knows it by what it wrote down.
  await host.dispose()
  agent.sessions.delete(original.id)
  const second = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  const plain = new FakeRuntime({ id: runtimeId('fake-plain') })
  second.register(agent)
  second.register(plain)
  await second.start()
  try {
    await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside])
    assert.deepEqual(settingsOf(second, agent.info.id, original.id)?.workspaceRoots, [anchor, outside])
    await until(() => settingsOf(second, agent.info.id, original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the reopened conversation')
    assert.deepEqual(heldBeyondProject(settingsOf(second, agent.info.id, original.id)), [])
    // Still an ordinary conversation: another agent that takes no extra folders can take it over.
    await second.call('session/read', { runtime: agent.info.id, sessionId: original.id })
    const line = await second.call('session/switchAgent', { runtime: agent.info.id, sessionId: original.id, targetRuntime: plain.info.id, attemptId: 'after-restart' })
    assert.equal(line.segments.length, 2)
  } finally { await second.dispose() }
})

test('a fork of a conversation in a project is given the project\'s linked repositories as a new conversation is, which it reports and the host attests', async t => {
  const { host, anchor, outside, refuses } = await desk(t)
  const agent = reporting(host)
  const source = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: source.id })
  assert.notEqual(fork.id, source.id)
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, outside])
  assert.deepEqual(agent.sessions.get(fork.id)?.settings().workspaceRoots, [anchor, outside])
  assert.deepEqual(settingsOf(host, agent.info.id, fork.id)?.workspaceRoots, [anchor, outside])
  await until(() => settingsOf(host, agent.info.id, fork.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the fork')
  assert.deepEqual(settingsOf(host, agent.info.id, fork.id)?.projectRoots, [outside])
  assert.deepEqual(heldBeyondProject(settingsOf(host, agent.info.id, fork.id)), [])
  await host.call('session/read', { runtime: agent.info.id, sessionId: fork.id })
  const line = await host.call('session/switchAgent', { runtime: agent.info.id, sessionId: fork.id, targetRuntime: refuses.info.id, attemptId: 'forked' })
  assert.equal(line.segments.length, 2)
})

test('a fork of a conversation in a folder that is no project is given no extra folders, nor is a runtime that takes none', async t => {
  const { host, work, anchor, takes, refuses } = await desk(t)
  takes.echoesAtCreate = true
  const outsideProject = await host.call('session/create', { runtime: takes.info.id, options: { cwd: work } })
  await host.call('session/fork', { runtime: takes.info.id, sessionId: outsideProject.id })
  assert.equal(takes.lastForkOptions?.workspaceRoots, undefined)
  const plain = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  await host.call('session/fork', { runtime: refuses.info.id, sessionId: plain.id })
  assert.equal(refuses.lastForkOptions?.workspaceRoots, undefined)
  restart(host, takes, outsideProject.id)
  await host.call('session/resume', { runtime: takes.info.id, sessionId: outsideProject.id })
  assert.equal(takes.lastResumeOptions?.workspaceRoots, undefined)
  restart(host, refuses, plain.id)
  await host.call('session/resume', { runtime: refuses.info.id, sessionId: plain.id })
  assert.equal(refuses.lastResumeOptions?.workspaceRoots, undefined)
})

test('a repository unlinked since a conversation was created is not handed to it when it is reopened, and with none left the agent is told its own folder alone', async t => {
  const { host, scratch, anchor, web, api, outside, takes } = await desk(t)
  const second = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, second] })
  // An agent that keeps the folders a conversation held keeps what it is not told otherwise: a reopen that said nothing
  // would leave it holding every repository that was ever given.
  takes.keepsFolders = true
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside, second])
  // What the host gave it is what it later takes back, so it is told which these were before they are unlinked.
  await until(() => settingsOf(host, takes.info.id, original.id)?.projectRoots?.length === 2, 5_000, 'the host to judge what the conversation was given')
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, second] })
  restart(host, takes, original.id)
  await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  assert.deepEqual(takes.lastResumeOptions?.workspaceRoots, [anchor, second])
  assert.deepEqual(takes.sessions.get(original.id)?.settings().workspaceRoots, [anchor, second])
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  restart(host, takes, original.id)
  await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  // None is linked now, so there is nothing to add; but the agent still holds the last it was given, and is told what it
  // holds is its own folder.
  assert.deepEqual(takes.lastResumeOptions?.workspaceRoots, [anchor])
  assert.deepEqual(takes.foldersOf(original.id), [anchor])
  assert.deepEqual(takes.sessions.get(original.id)?.settings().workspaceRoots, [anchor])
})

test('after the host itself restarted, a conversation whose project has none left keeps what its agent holds, for the host has nothing to take it back by', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.foldersOf(original.id), [anchor, outside])
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  // Nothing of what the conversation held, nor of what the host gave it, is in memory here, and the repository is
  // saved under no project now: it is the same as a folder the person added, and is left as one is.
  await host.dispose()
  agent.sessions.delete(original.id)
  const second = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  second.register(agent)
  await second.start()
  try {
    assert.equal(settingsOf(second, agent.info.id, original.id), undefined)
    for (const reopen of [1, 2]) {
      // Once the host has heard what the agent holds, it still cannot tell this repository from the person's own.
      if (reopen === 2) restart(second, agent, original.id)
      await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
      assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined, `reopened ${reopen} time(s)`)
      assert.deepEqual(agent.foldersOf(original.id), [anchor, outside], `reopened ${reopen} time(s)`)
    }
  } finally { await second.dispose() }
})

test('after the host itself restarted, a closed project\'s repositories are taken back from a conversation when it is opened a second time, which is when the host has heard what it holds', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.foldersOf(original.id), [anchor, outside])
  // Closing a project keeps its links, so they are known to be repositories the host could have given.
  await host.call('workspace/forget', { path: anchor })
  await host.dispose()
  agent.sessions.delete(original.id)
  const second = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  second.register(agent)
  await second.start()
  try {
    // Nothing is known of what the agent holds, so nothing is taken from it.
    await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
    assert.deepEqual(agent.foldersOf(original.id), [anchor, outside])
    assert.deepEqual(settingsOf(second, agent.info.id, original.id)?.workspaceRoots, [anchor, outside])
    // Now it is, and the repository is a link saved under the project that was closed.
    restart(second, agent, original.id)
    await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor])
    assert.deepEqual(agent.foldersOf(original.id), [anchor])
  } finally { await second.dispose() }
})

test('a project that was closed no longer reaches the repositories it gave a conversation, and the agent is told its own folder alone', async t => {
  const { host, anchor, outside } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.foldersOf(original.id), [anchor, outside])
  // Closing a project keeps its links, but nothing is reached through them while it is closed: the conversation is not
  // in a project, and what it held is known only from what it reported.
  await host.call('workspace/forget', { path: anchor })
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor])
  assert.deepEqual(agent.foldersOf(original.id), [anchor])
  assert.deepEqual(settingsOf(host, agent.info.id, original.id)?.workspaceRoots, [anchor])
})

test('a branch is told its own folder alone when its project no longer links what its source held, and when its project was closed', async t => {
  const { host, anchor, outside } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const source = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.foldersOf(source.id), [anchor, outside])
  await until(() => settingsOf(host, agent.info.id, source.id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the conversation was given')
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  const unlinked = await host.call('session/fork', { runtime: agent.info.id, sessionId: source.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor])
  assert.deepEqual(agent.foldersOf(unlinked.id), [anchor])
  await host.call('workspace/forget', { path: anchor })
  const closed = await host.call('session/fork', { runtime: agent.info.id, sessionId: source.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor])
  assert.deepEqual(agent.foldersOf(closed.id), [anchor])
})

/**
 * A conversation in the project that holds its two repositories outside the folder, to which the person has added `notes`
 * from outside the desk: the agent reports it with the rest, and the host never gave it. The host has judged all of it
 * before this answers, so that it knows which of what the agent holds it gave.
 */
const holdingAddedFolder = async (t: { after: (fn: () => unknown) => void }) => {
  const made = await desk(t)
  const { host, scratch, work, anchor, web, api, outside } = made
  const second = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, second] })
  const agent = reporting(host)
  agent.keepsFolders = true
  const notes = join(work, 'notes')
  await mkdir(notes)
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.foldersOf(original.id), [anchor, outside, second])
  await agent.addFolder(original.id, notes)
  await until(() => {
    const settings = settingsOf(host, agent.info.id, original.id)
    return settings?.workspaceRoots?.includes(notes) === true && settings.projectRoots?.length === 2
  }, 5_000, 'the host to judge what the conversation holds')
  return { ...made, agent, original, second, notes }
}

test('a folder the person added to a conversation that is in no project is kept, however often it is opened again, and by a branch', async t => {
  const { host, work } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const notes = join(work, 'notes')
  await mkdir(notes)
  // `work` holds the project and is not in it: the host gave this conversation nothing, so it has nothing to take back.
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: work } })
  await agent.addFolder(original.id, notes)
  await until(() => settingsOf(host, agent.info.id, original.id)?.workspaceRoots?.includes(notes) === true, 5_000, 'the host to hear of the folder')
  for (const reopen of [1, 2]) {
    restart(host, agent, original.id)
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined, `reopened ${reopen} time(s)`)
    assert.deepEqual(agent.foldersOf(original.id), [work, notes], `reopened ${reopen} time(s)`)
  }
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
  assert.deepEqual(agent.foldersOf(fork.id), [work, notes])
})

test('unlinking one of two repositories takes it back from a conversation that is opened again or branched, and keeps the other and the folder the person added', async t => {
  const { host, anchor, web, api, second, notes, agent, original } = await holdingAddedFolder(t)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, second] })
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, second, notes])
  assert.deepEqual(agent.foldersOf(original.id), [anchor, second, notes])
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, second, notes])
  assert.deepEqual(agent.foldersOf(fork.id), [anchor, second, notes])
})

test('unlinking every repository takes them back from a conversation that is branched or opened again, and keeps the folder the person added', async t => {
  const { host, anchor, notes, agent, original } = await holdingAddedFolder(t)
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  // Each is judged by what the conversation holds, which the first of them does not change.
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, notes])
  assert.deepEqual(agent.foldersOf(fork.id), [anchor, notes])
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, notes])
  assert.deepEqual(agent.foldersOf(original.id), [anchor, notes])
})

test('closing the project takes its repositories back from a conversation that is branched or opened again, and keeps the folder the person added', async t => {
  const { host, anchor, notes, agent, original } = await holdingAddedFolder(t)
  await host.call('workspace/forget', { path: anchor })
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, notes])
  assert.deepEqual(agent.foldersOf(fork.id), [anchor, notes])
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, notes])
  assert.deepEqual(agent.foldersOf(original.id), [anchor, notes])
})

test('a conversation is told its project\'s repositories with the folder the person added each time it is opened, even where that is all it held', async t => {
  const { host, anchor, outside, second, notes, agent, original } = await holdingAddedFolder(t)
  // Nothing was linked or unlinked since, so what the agent is told is what it holds: it is told all the same.
  for (const reopen of [1, 2]) {
    restart(host, agent, original.id)
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside, second, notes], `reopened ${reopen} time(s)`)
    assert.deepEqual(agent.foldersOf(original.id), [anchor, outside, second, notes], `reopened ${reopen} time(s)`)
  }
})

test('a conversation that holds exactly what its project gives is told it again when it is opened again, as an agent that keeps none of its own needs', async t => {
  const { host, anchor, outside } = await desk(t)
  const agent = reporting(host)
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(settingsOf(host, agent.info.id, original.id)?.workspaceRoots, [anchor, outside])
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside])
  assert.deepEqual(agent.sessions.get(original.id)?.settings().workspaceRoots, [anchor, outside])
})

test('nothing is taken from a conversation that is in no project, however it is opened', async t => {
  const { host, work } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  // `work` holds the project and is not in it; nobody decided links for `elsewhere`, which is open as a folder.
  const elsewhere = join(work, 'elsewhere')
  await mkdir(elsewhere)
  await host.call('workspace/open', { path: elsewhere })
  for (const cwd of [work, elsewhere]) {
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd } })
    restart(host, agent, original.id)
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined, `reopened in ${cwd}`)
    await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastForkOptions?.workspaceRoots, undefined, `branched in ${cwd}`)
  }
})

test('a conversation a caller asked folders for has nothing taken from it when its project has none left, nor does a branch of it', async t => {
  const { host, work, anchor, outside } = await desk(t)
  const agent = reporting(host)
  agent.keepsFolders = true
  const notes = join(work, 'notes')
  const asked = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  assert.deepEqual(agent.foldersOf(asked.id), [anchor, notes, outside])
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  restart(host, agent, asked.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: asked.id })
  // Which of what it holds is the caller's is not known, and what a caller asked for is not the host's to take.
  assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
  assert.deepEqual(agent.foldersOf(asked.id), [anchor, notes, outside])
  await host.call('session/fork', { runtime: agent.info.id, sessionId: asked.id })
  assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
})

test('an agent that takes no extra folders is told nothing when its project has none left', async t => {
  const { host, anchor, refuses } = await desk(t)
  const original = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  restart(host, refuses, original.id)
  await host.call('session/resume', { runtime: refuses.info.id, sessionId: original.id })
  assert.equal(refuses.lastResumeOptions?.workspaceRoots, undefined)
  await host.call('session/fork', { runtime: refuses.info.id, sessionId: original.id })
  assert.equal(refuses.lastForkOptions?.workspaceRoots, undefined)
})

test('nothing is taken from a conversation because the disk failed for its project\'s repository, and it still opens', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  takes.keepsFolders = true
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  restart(host, takes, original.id)
  // The repository is linked still, and the disk fails for it as a volume can while it is busy: it is not known to be gone.
  const lstat = fsPromises.lstat
  const hook = t.mock.method(fsPromises, 'lstat', async (...args: Parameters<typeof lstat>) => {
    if (String(args[0]) === join(outside, '.git')) throw Object.assign(new Error('input/output error'), { code: 'EIO' })
    return lstat(...args)
  })
  syncBuiltinESMExports()
  t.after(() => { hook.mock.restore(); syncBuiltinESMExports() })
  const reopened = await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  assert.equal(reopened.id, original.id)
  assert.equal(takes.lastResumeOptions?.workspaceRoots, undefined)
  assert.deepEqual(takes.foldersOf(original.id), [anchor, outside])
})

test('a conversation a caller asked folders for is reopened as it was, with none added, and stays one that cannot be switched', async t => {
  const { host, work, anchor, refuses } = await desk(t)
  const agent = reporting(host)
  const notes = join(work, 'notes')
  const asked = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  restart(host, agent, asked.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: asked.id })
  // What the agent holds is what it has: the reopen names none, so it is not the host that widens it.
  assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
  assert.equal(agent.sessions.get(asked.id)?.settings().workspaceRoots, undefined)
  await host.call('session/read', { runtime: agent.info.id, sessionId: asked.id })
  // Nothing the agent reports now holds it, so it is the host's own memory that it was asked for folders that does.
  await assert.rejects(host.call('session/switchAgent', { runtime: agent.info.id, sessionId: asked.id, targetRuntime: refuses.info.id, attemptId: 'asked' }), /ordinary, unarchived chat/)
})

for (const mode of ['coordinated', 'direct'] as const) {
  test(`folders a caller names on a reopen go through as it named them, with none of the project's added (${mode})`, async t => {
    const { host, work, anchor, refuses } = await desk(t)
    const agent = reporting(host)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    restart(host, agent, original.id)
    const notes = join(work, 'notes')
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id, options: { workspaceRoots: [notes] } })
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [notes])
    assert.deepEqual(agent.sessions.get(original.id)?.settings().workspaceRoots, [notes])
    await host.call('session/read', { runtime: agent.info.id, sessionId: original.id })
    // Held beyond the project's, it cannot be switched, whether or not the host remembered that it was asked for.
    await assert.rejects(host.call('session/switchAgent', { runtime: agent.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: `named-${mode}` }), /ordinary, unarchived chat/)
  })
}

test('a fork of a conversation a caller asked folders for is given its project\'s linked repositories, and cannot be switched, as its source cannot', async t => {
  const { host, work, anchor, outside, refuses } = await desk(t)
  const agent = reporting(host)
  const asked = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor, workspaceRoots: [join(work, 'notes')] } })
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: asked.id })
  // It is told what a new conversation in the project is told, which replaces what its source held where the agent lets it.
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, outside])
  await until(() => settingsOf(host, agent.info.id, fork.id)?.projectRoots?.length === 1, 5_000, 'the host to judge the fork')
  assert.deepEqual(heldBeyondProject(settingsOf(host, agent.info.id, fork.id)), [])
  await host.call('session/read', { runtime: agent.info.id, sessionId: fork.id })
  // What the agent reports holds nothing beyond the project's; it is the source's restriction that holds the branch.
  await assert.rejects(host.call('session/switchAgent', { runtime: agent.info.id, sessionId: fork.id, targetRuntime: refuses.info.id, attemptId: 'asked-fork' }), /ordinary, unarchived chat/)
  assert.equal(refuses.sessions.size, 0)
})

test('a branch of a conversation a caller asked folders for is restricted whether or not the agent reports what the branch holds, and one of an ordinary conversation is not', async t => {
  const { host, work, anchor, takes, refuses } = await desk(t)
  // This one reports nothing of what it holds: only what the host recorded can refuse the branch.
  const asked = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [join(work, 'notes')] } })
  const fork = await host.call('session/fork', { runtime: takes.info.id, sessionId: asked.id })
  assert.notEqual(fork.id, asked.id)
  await assert.rejects(host.call('session/switchAgent', { runtime: takes.info.id, sessionId: fork.id, targetRuntime: refuses.info.id, attemptId: 'silent-fork' }), /ordinary, unarchived chat/)
  // A branch of one that was not restricted is an ordinary conversation, whatever its folders.
  const plain = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  const branch = await host.call('session/fork', { runtime: takes.info.id, sessionId: plain.id })
  const line = await host.call('session/switchAgent', { runtime: takes.info.id, sessionId: branch.id, targetRuntime: refuses.info.id, attemptId: 'plain-fork' })
  assert.equal(line.segments.length, 2)
})

test('a Seat is given nothing of its project\'s linked repositories, and has none taken from it, by being opened again or branched', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const agent = reporting(host)
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.lastCreateOptions?.workspaceRoots, [anchor, outside])
  await host.dispose()
  agent.sessions.delete(original.id)
  // The desk it comes back to has the conversation down as a Seat's: a Team's work is not carried across repositories.
  await new SeatBook(new EvidenceStore(join(scratch, 'state', 'evidence'))).opened({
    agent: null, briefDigest: null, seat: { runtime: String(agent.info.id) }, seatLabel: 'Jane Doe', passedOver: [],
    standing: { kind: 'permission', permission: 'read' }, ceiling: null, cwd: anchor, project: anchor,
    session: { runtime: String(agent.info.id), sessionId: String(original.id) }, board: null, role: null,
  })
  const second = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  second.register(agent)
  await second.start()
  try {
    await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
    assert.equal(agent.sessions.get(original.id)?.settings().workspaceRoots, undefined)
    // A branch of a Seat is still the Seat's: it keeps the ceilings and the one folder its work was given, and is not
    // carried across repositories either.
    const fork = await second.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
    assert.equal(agent.sessions.get(fork.id)?.settings().workspaceRoots, undefined)
    // With no repository left to give, nothing is taken from it either: the Seat is opened as it was started.
    await second.call('workspace/repositories/set', { root: anchor, paths: [] })
    restart(second, agent, original.id)
    await second.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
    await second.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
    assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
  } finally { await second.dispose() }
})

test('a conversation of a Team is given nothing of its project\'s linked repositories, and has none taken from it, by being opened again or branched', async t => {
  const { host, anchor, outside } = await desk(t)
  const agent = reporting(host)
  const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
  assert.deepEqual(agent.lastCreateOptions?.workspaceRoots, [anchor, outside])
  // It is a member of a Team, and not a Seat: only the Team's own record says so.
  const room = await host.teamPlane.createRoom(anchor, 'Jane Doe\'s team')
  await host.teamPlane.joinRoom(room.id, agent.info.id, String(original.id))
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
  assert.equal(agent.sessions.get(fork.id)?.settings().workspaceRoots, undefined)
  // With no repository left to give, nothing is taken from it either.
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  assert.equal(agent.lastResumeOptions?.workspaceRoots, undefined)
  await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.equal(agent.lastForkOptions?.workspaceRoots, undefined)
})

test('a conversation whose project\'s repositories cannot be read in time is reopened with none of them, and still opens', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  restart(host, takes, original.id)
  // The volume the repository is on has stopped answering: held, as a folder confinement gave up on is.
  let release = () => {}
  holdRoots([outside], [new Promise<void>(resolve => { release = resolve })])
  t.after(() => release())
  const reopened = await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  assert.equal(reopened.id, original.id)
  assert.equal(takes.lastResumeOptions?.workspaceRoots, undefined)
  assert.ok(takes.sessions.get(original.id), 'the agent opened the conversation')
})

test('a conversation whose project\'s repositories are read in part is told those that answered, and keeps the folder the person added', async t => {
  const { host, anchor, outside, second, notes, agent, original } = await holdingAddedFolder(t)
  // The volume one of the two repositories is on has stopped answering, so the host holds it and does not ask again.
  let release = () => {}
  holdRoots([second], [new Promise<void>(resolve => { release = resolve })])
  t.after(() => release())
  restart(host, agent, original.id)
  await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  // What was not read is not told, and nothing is taken from the conversation for it: the folder the host did not give stays.
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside, notes])
  assert.deepEqual(agent.foldersOf(original.id), [anchor, outside, notes])
  const fork = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
  assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, outside, notes])
  assert.deepEqual(agent.foldersOf(fork.id), [anchor, outside, notes])
})

test('what a reopen finds of the folders a conversation holds is asked while its project is read, so that the disk is waited for once', async t => {
  const { host, anchor, outside, second, notes, agent, original } = await holdingAddedFolder(t)
  restart(host, agent, original.id)
  // The disk is silent about one repository until it is told to answer, and is asked where each folder leads meanwhile.
  const placed: string[] = []
  const silent: string[] = []
  let answer = () => {}
  const answered = new Promise<void>(resolve => { answer = resolve })
  const lstat = fsPromises.lstat
  const realpath = fsPromises.realpath
  const hooks = [
    t.mock.method(fsPromises, 'lstat', async (...args: Parameters<typeof lstat>) => {
      if (String(args[0]) === join(second, '.git')) { silent.push(String(args[0])); await answered }
      return lstat(...args)
    }),
    t.mock.method(fsPromises, 'realpath', async (...args: Parameters<typeof realpath>) => {
      placed.push(String(args[0]))
      return realpath(...args)
    }),
  ]
  syncBuiltinESMExports()
  t.after(() => { for (const hook of hooks) hook.mock.restore(); syncBuiltinESMExports() })
  const reopened = host.call('session/resume', { runtime: agent.info.id, sessionId: original.id })
  reopened.catch(() => {})
  try {
    await until(() => silent.length > 0, 5_000, 'the host to read the repository the disk is silent about')
    assert.ok(placed.includes(notes), 'the folder the person added was looked up while the project was still being read')
  } finally {
    // Whether or not it was, the disk answers now: a host that is waiting for it cannot stop until it has.
    answer()
  }
  await reopened
  assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside, second, notes])
})

test('a conversation whose project\'s links cannot be derived at all is reopened with no extra folders, and still opens', async t => {
  const { host, anchor, takes } = await desk(t)
  takes.echoesAtCreate = true
  const original = await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  restart(host, takes, original.id)
  // What the host reads about a conversation before it is told its project's repositories cannot be read, as a store
  // that is damaged cannot. Only the reopen reads it, and the count says that it did.
  const asked = t.mock.method(ConversationSegments.prototype, 'restricted', () => { throw new Error('the conversation store could not be read') })
  t.after(() => asked.mock.restore())
  const reopened = await host.call('session/resume', { runtime: takes.info.id, sessionId: original.id })
  assert.equal(reopened.id, original.id)
  assert.equal(takes.lastResumeOptions?.workspaceRoots, undefined)
  assert.ok(takes.sessions.get(original.id), 'the agent opened the conversation')
  assert.ok(asked.mock.callCount() > 0, 'the host asked, and could not be answered')
})

/** What an ACP agent was sent when it opened one conversation, by the verb it came by, off its own record. */
const openedWith = async (log: string, conversation: string) =>
  (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { method: string; sessionId: string; additionalDirectories: string[] | null })
    .filter(open => open.sessionId === conversation)
    .map(open => [open.method, open.additionalDirectories])

test('a conversation over ACP is given its project\'s linked repositories when it is reopened and when it is forked, and reports them', async t => {
  const { host, scratch, anchor, web, api, outside, refuses } = await desk(t)
  const folder = await mkdtemp(join(tmpdir(), 'hd-linked-acp-reopen-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const log = join(folder, 'opens.jsonl')
  const acp = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [ACP_PEER],
    env: { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1', FAKE_ACP_STORE: join(folder, 'peer.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log },
  })
  host.register(acp)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: acp.info.id, sessionId: original.id })
  // The agent forgot the folders when the conversation was let go, and is told them again by the reopen.
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]], ['session/load', [outside, added]]])
  assert.deepEqual(settingsOf(host, acp.info.id, original.id)?.workspaceRoots, [anchor, outside, added])
  await until(() => settingsOf(host, acp.info.id, original.id)?.projectRoots?.length === 2, 5_000, 'the host to judge the reopened conversation')
  assert.deepEqual(heldBeyondProject(settingsOf(host, acp.info.id, original.id)), [])
  const fork = await host.call('session/fork', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual(await openedWith(log, fork.id), [['session/fork', [outside, added]]])
  assert.deepEqual(settingsOf(host, acp.info.id, fork.id)?.workspaceRoots, [anchor, outside, added])
  await until(() => settingsOf(host, acp.info.id, fork.id)?.projectRoots?.length === 2, 5_000, 'the host to judge the fork')
  assert.deepEqual(heldBeyondProject(settingsOf(host, acp.info.id, fork.id)), [])
  // Both are ordinary conversations: another agent that takes no extra folders can take either over.
  for (const [conversation, attemptId] of [[original, 'acp-reopened'], [fork, 'acp-fork']] as const) {
    await host.call('session/read', { runtime: acp.info.id, sessionId: conversation.id })
    const line = await host.call('session/switchAgent', { runtime: acp.info.id, sessionId: conversation.id, targetRuntime: refuses.info.id, attemptId })
    assert.equal(line.segments.length, 2)
  }
})

test('a conversation over ACP that a window reads and then opens is told what its project links, or that it holds none, as one opened alone is', async t => {
  const { host, scratch, anchor, web, api, outside } = await desk(t)
  const folder = await mkdtemp(join(tmpdir(), 'hd-linked-acp-read-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const log = join(folder, 'opens.jsonl')
  const acp = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [ACP_PEER],
    env: { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_STORE: join(folder, 'peer.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log },
  })
  host.register(acp)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  // A window opens a conversation by reading it and then resuming it. The read names no folders; the resume is handed the
  // handle the read loaded, which would hold what the agent kept while the conversation said it held none.
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  await host.call('session/read', { runtime: acp.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]], ['session/load', null], ['session/load', [outside, added]]])
  assert.deepEqual(settingsOf(host, acp.info.id, original.id)?.workspaceRoots, [anchor, outside, added])
  // Unlinked, and opened the same way: the agent is told it holds nothing beyond the folder it is in.
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  await host.call('session/read', { runtime: acp.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual((await openedWith(log, original.id)).slice(-2), [['session/load', null], ['session/load', []]])
  assert.equal(settingsOf(host, acp.info.id, original.id)?.workspaceRoots, undefined)
})

/**
 * The desk, with an agent over the real adapter and the fake peer: it keeps its conversations in a store of its own, takes
 * folders, and records what each open carried. `restarted` is the desk started again over the same state and the same
 * agent store: a host that has heard of no conversation, with an agent that has. `before` runs while neither is up.
 */
const acpDesk = async (t: { after: (fn: () => unknown) => void }) => {
  const rig = await desk(t)
  const folder = await mkdtemp(join(tmpdir(), 'hd-linked-acp-restart-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const log = join(folder, 'opens.jsonl')
  const config = {
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [ACP_PEER],
    env: { FAKE_ACP_ADDITIONAL_DIRECTORIES: '1', FAKE_ACP_FORK: '1', FAKE_ACP_STORE: join(folder, 'peer.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: log },
  }
  const acp = new AcpRuntime(config)
  rig.host.register(acp)
  const restarted = async (before?: () => Promise<void>) => {
    await rig.host.dispose()
    await before?.()
    const host = new Host({ state: new StateStore(join(rig.scratch, 'state', 'state.json')), logger: silent, version: 'test' })
    const agent = new AcpRuntime(config)
    host.register(agent)
    await host.start()
    return { host, agent }
  }
  return { ...rig, acp, log, restarted }
}

/** What a window does to open a conversation: reads it, then resumes it. */
const windowOpens = async (host: Host, runtime: RuntimeId, id: SessionId): Promise<void> => {
  await host.call('session/read', { runtime, sessionId: id })
  await host.call('session/resume', { runtime, sessionId: id })
}

test('a conversation over ACP whose project had its last link removed before the host restarted is told it holds nothing beyond its folder, once', async t => {
  const { host, anchor, outside, acp, log, restarted } = await acpDesk(t)
  const read = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  const alone = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  const branched = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, read.id), [['session/new', [outside]]])
  // The person unlinks every repository, and the host is started again: it has heard of none of these conversations, nor of
  // what the agent was told of them, and the agent still holds the repository.
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  const { host: second, agent } = await restarted()
  try {
    // A window opens a conversation by reading it and then resuming it: the agent is told, by the resume.
    await windowOpens(second, agent.info.id, read.id)
    assert.deepEqual(await openedWith(log, read.id), [['session/new', [outside]], ['session/load', null], ['session/load', []]])
    assert.equal(settingsOf(second, agent.info.id, read.id)?.workspaceRoots, undefined)
    // One opened with no read before it is told as it is opened, and a branch of one the host has not opened since it started.
    await second.call('session/resume', { runtime: agent.info.id, sessionId: alone.id })
    assert.deepEqual(await openedWith(log, alone.id), [['session/new', [outside]], ['session/load', []]])
    const fork = await second.call('session/fork', { runtime: agent.info.id, sessionId: branched.id })
    assert.deepEqual(await openedWith(log, fork.id), [['session/fork', []]])
    // Having opened the conversation, the host knows what the agent holds, and has nothing more to tell it: opened as a
    // window opens it again, it is loaded the once, by the read.
    await second.call('session/close', { runtime: agent.info.id, sessionId: read.id })
    await windowOpens(second, agent.info.id, read.id)
    assert.deepEqual((await openedWith(log, read.id)).slice(3), [['session/load', null]])
  } finally { await second.dispose() }
})

test('a window opens a conversation over ACP that its project says nothing of with one load, whether the host has opened it before or has just started', async t => {
  const { host, work, acp, log, restarted } = await acpDesk(t)
  // A folder the project does not hold: the host gave nothing there, and has nothing to take back.
  const plain = join(work, 'plain')
  await mkdir(plain)
  const made = await host.call('session/create', { runtime: acp.info.id, options: { cwd: plain } })
  const later = await host.call('session/create', { runtime: acp.info.id, options: { cwd: plain } })
  assert.deepEqual(await openedWith(log, made.id), [['session/new', null]])
  await host.call('session/close', { runtime: acp.info.id, sessionId: made.id })
  await windowOpens(host, acp.info.id, made.id)
  assert.deepEqual(await openedWith(log, made.id), [['session/new', null], ['session/load', null]])
  const { host: second, agent } = await restarted()
  try {
    await windowOpens(second, agent.info.id, later.id)
    assert.deepEqual(await openedWith(log, later.id), [['session/new', null], ['session/load', null]])
  } finally { await second.dispose() }
})

/**
 * Closes a conversation the host holds and opens it again as a window does, and answers what that asked of the agent, off
 * its own record: the load the read makes, and the one the resume makes where it states folders, which loads the
 * conversation again.
 */
const reopened = async (host: Host, runtime: RuntimeId, id: SessionId, log: string) => {
  const before = (await openedWith(log, id)).length
  await host.call('session/close', { runtime, sessionId: id })
  await windowOpens(host, runtime, id)
  return (await openedWith(log, id)).slice(before)
}

test('a conversation over ACP in a project that links repositories is loaded once when a window opens it again, while what the agent would be told is what it was told', async t => {
  const { host, anchor, outside, acp, log } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]]])
  // The host has not stated folders to this agent since it started: the read loads the conversation with none, and the
  // resume states them, which loads it again.
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside]]])
  // Nothing was linked or unlinked since, and the agent holds what it was told: the load the read made is the open.
  for (const again of [2, 3]) assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]], `opened ${again} times`)
})

test('a repository unlinked since the agent was told its folders is taken back from it by one more load, and the opens after that are one load each', async t => {
  const { host, scratch, anchor, web, api, outside, acp, log } = await acpDesk(t)
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside, added]]])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside, added]]])
  // What the host remembers giving the conversation is what it judged the conversation to hold.
  const given = () => host.registry.get(acp.info.id, original.id)?.rootsGiven
  await until(() => given()?.length === 2, 5_000, 'the host to judge what the conversation holds')
  // One of two is unlinked: the agent is told the one left, which is not what it was told.
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside] })
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside]]])
  // It holds the one that is left, and the host no longer counts the other among what it gave.
  assert.deepEqual(given(), [outside])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]])
  // The last is unlinked: the agent is told it holds nothing beyond its folder, once.
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', []]])
  assert.deepEqual(given(), [])
  for (const again of [2, 3]) assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]], `opened ${again} times after none was linked`)
})

test('a repository linked since the agent was told its folders is given to it by one more load, and the opens after that are one load each', async t => {
  const { host, scratch, anchor, web, api, outside, acp, log } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside]]])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]])
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside, added]]])
  for (const again of [2, 3]) assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]], `opened ${again} times after it was linked`)
})

test('after the host restarted, a conversation over ACP in a project that links repositories is told them by the first window open that reaches it, and by none after', async t => {
  const { host, anchor, outside, acp, log, restarted } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  // The host that made the conversation has the agent told, and states nothing more to it.
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside]]])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]])
  const { host: second, agent } = await restarted()
  try {
    // The one that started again has nothing of that, and states the folders as the first did.
    const before = (await openedWith(log, original.id)).length
    await windowOpens(second, agent.info.id, original.id)
    assert.deepEqual((await openedWith(log, original.id)).slice(before), [['session/load', null], ['session/load', [outside]]])
    for (const again of [2, 3]) assert.deepEqual(await reopened(second, agent.info.id, original.id, log), [['session/load', null]], `opened ${again} times since it started`)
  } finally { await second.dispose() }
})

test('folders a caller names on a reopen are what the agent holds from then on, so the next window open states the project\'s again', async t => {
  const { host, scratch, anchor, web, api, outside, acp, log } = await acpDesk(t)
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside, added]]])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]])
  // A caller names one of the project's repositories and not the other: both are the project's, so the conversation is no
  // restricted one, and the agent holds the one that was named alone.
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: acp.info.id, sessionId: original.id, options: { cwd: anchor, workspaceRoots: [anchor, added] } })
  assert.deepEqual((await openedWith(log, original.id)).slice(-1), [['session/load', [added]]])
  // What the host last stated is no longer what the agent holds, and it is stated again.
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null], ['session/load', [outside, added]]])
  assert.deepEqual(await reopened(host, acp.info.id, original.id, log), [['session/load', null]])
})

test('a window that opens a conversation over ACP again is told the folders its agent holds though the load it takes over names none, and a switch is judged by them as at the first open', async t => {
  const { host, anchor, outside, acp, log, refuses } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  const sibling = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  // The first window states the project's folders to the agent, which holds them from then on.
  for (const id of [original.id, sibling.id]) {
    assert.deepEqual(await reopened(host, acp.info.id, id, log), [['session/load', null], ['session/load', [outside]]])
    await until(() => settingsOf(host, acp.info.id, id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the agent was told')
  }
  const first = settingsOf(host, acp.info.id, original.id)
  assert.deepEqual(first?.workspaceRoots, [anchor, outside])
  assert.deepEqual(first?.projectRoots, [outside])
  // Another agent takes a conversation over from the first open, which is what the second must be judged as.
  const atFirst = await host.call('session/switchAgent', { runtime: acp.info.id, sessionId: sibling.id, targetRuntime: refuses.info.id, attemptId: 'first-window' })
  assert.equal(atFirst.segments.length, 2)
  // The second window reads the conversation, which names no folders, and resumes it, which has nothing to state: the
  // conversation is the handle the read loaded, and that says it holds none. It is told what the first window was.
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  const before = (await openedWith(log, original.id)).length
  const read = await host.call('session/read', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual(read.settings?.workspaceRoots, first?.workspaceRoots)
  assert.deepEqual(read.settings?.projectRoots, first?.projectRoots)
  const resumed = await host.call('session/resume', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual((await openedWith(log, original.id)).slice(before), [['session/load', null]])
  assert.deepEqual(resumed.settings?.workspaceRoots, first?.workspaceRoots)
  assert.deepEqual(resumed.settings?.projectRoots, first?.projectRoots)
  assert.deepEqual(heldBeyondProject(resumed.settings), [])
  assert.equal(acp.info.capabilities.workspaceRootsOnlyTold, true)
  // And another agent takes it over, as it did the other.
  const line = await host.call('session/switchAgent', { runtime: acp.info.id, sessionId: original.id, targetRuntime: refuses.info.id, attemptId: 'second-window' })
  assert.equal(line.segments.length, atFirst.segments.length)
})

test('the first message after a switch into an agent over ACP is judged by the folders the agent holds, whether the window that opened the conversation is the first or the second', async t => {
  const { host, scratch, anchor, web, api, outside, acp, log, refuses } = await acpDesk(t)
  // Two conversations are carried into the agent over ACP, which is sent the repository the project links outside its
  // folder: the switch shows that to be the project's.
  const switched = async (attemptId: string) => {
    const source = await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
    const line = await host.call('session/switchAgent', { runtime: refuses.info.id, sessionId: source.id, targetRuntime: acp.info.id, attemptId })
    const active = line.segments[1]!
    assert.deepEqual(await sentOnNew(log, active.sessionId), [[outside]])
    return active
  }
  const refused = await switched('into-acp-refused')
  const accepted = await switched('into-acp-accepted')
  // Opened by one window and then another, a conversation that holds only what the switch showed still goes: the second
  // window takes over a handle that names no folders, and the agent holds the project's.
  assert.deepEqual(await reopened(host, acp.info.id, accepted.sessionId, log), [['session/load', null], ['session/load', [outside]]])
  assert.deepEqual(await reopened(host, acp.info.id, accepted.sessionId, log), [['session/load', null]])
  const { turnId } = await host.call('turn/send', { ...accepted, input: typed('Carry on') })
  await until(() => host.registry.get(accepted.runtime, accepted.sessionId)?.session.turns.some(turn => turn.id === turnId && turn.status === 'completed') === true, 10_000, 'the first message to be answered')
  // A repository is linked after the switch. The first window to open the other conversation states it to the agent, which
  // holds it from then on: the switch did not show it, and the first message is refused.
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  assert.deepEqual(await reopened(host, acp.info.id, refused.sessionId, log), [['session/load', null], ['session/load', [outside, added]]])
  await assert.rejects(host.call('turn/send', { ...refused, input: typed('Carry on') }), /changed its working folder/)
  // The second window reads the conversation, which names no folders, and resumes it, which has nothing to state: it takes
  // over a handle that says the agent holds none, and the agent holds the repository still. It is refused as at the first.
  assert.deepEqual(await reopened(host, acp.info.id, refused.sessionId, log), [['session/load', null]])
  await assert.rejects(host.call('turn/send', { ...refused, input: typed('Carry on') }), /changed its working folder/)
})

/**
 * An agent that holds only the folders it is told, as the ACP adapter says of any that takes a list, and keeps them across
 * its own restart as one that persists its conversations does, reporting them as `reporting` does. One that does not
 * `report` them answers a reopen with a handle that names no folders beyond its own, whatever it was handed: a runtime that
 * says something other than what the host asked of it.
 */
const told = (host: Host, report: boolean): FakeRuntime => {
  const agent = new FakeRuntime({ capabilities: { workspaceRoots: true, workspaceRootsOnlyTold: true } })
  agent.echoesAtCreate = true
  agent.keepsFolders = true
  host.register(agent)
  if (report) return agent
  const resume = agent.resumeSession.bind(agent)
  agent.resumeSession = async (id, options) => {
    const live = await resume(id, options)
    const settings = live.settings.bind(live)
    live.settings = () => { const { workspaceRoots: _held, ...rest } = settings(); return rest }
    return live
  }
  return agent
}

/** The agent restarts without the conversation, and it is opened again in its folder: what the host stated of folders, if it did. */
const reopenedTold = async (host: Host, agent: FakeRuntime, id: SessionId, cwd: string): Promise<readonly string[] | undefined> => {
  restart(host, agent, id)
  agent.lastResumeOptions = null
  await host.call('session/resume', { runtime: agent.info.id, sessionId: id, options: { cwd } })
  // Read as the agent now holds it: what the resume handed it was set by the call above, which the compiler cannot see.
  return (agent.lastResumeOptions as { workspaceRoots?: readonly string[] } | null)?.workspaceRoots
}

/** The desk lets go of the conversation, and the agent is not restarted: it keeps the conversation and the folders it holds. */
const closedKept = async (host: Host, agent: FakeRuntime, id: SessionId): Promise<void> => {
  await host.call('session/close', { runtime: agent.info.id, sessionId: id })
  agent.sessions.delete(id)
}

/**
 * The conversation is closed on the desk and opened again in its folder, as a window opens it while the agent that holds
 * it keeps running (`closedKept`): what the host stated of folders, if it did.
 */
const reopenedKept = async (host: Host, agent: FakeRuntime, id: SessionId, cwd: string): Promise<readonly string[] | undefined> => {
  await closedKept(host, agent, id)
  agent.lastResumeOptions = null
  await host.call('session/resume', { runtime: agent.info.id, sessionId: id, options: { cwd } })
  return (agent.lastResumeOptions as { workspaceRoots?: readonly string[] } | null)?.workspaceRoots
}

/**
 * An agent as `told` makes one that reports, except that it reports the folders it holds only for a load that was handed a
 * list, as the ACP adapter's handle does (`heldFolders`): a load handed none is answered with a handle that names none, whatever
 * the agent kept. The fake announces a conversation it has just loaded with its own settings, which it is not made to withhold,
 * so what the host holds of the folders is what it makes of the handle it is given.
 */
const namesNoneUnlessHanded = (host: Host): FakeRuntime => {
  const agent = told(host, true)
  const resume = agent.resumeSession.bind(agent)
  agent.resumeSession = async (id, options) => {
    const live = await resume(id, options)
    if (options?.workspaceRoots) return live
    const settings = live.settings.bind(live)
    live.settings = () => { const { workspaceRoots: _kept, ...rest } = settings(); return rest }
    return live
  }
  return agent
}

for (const mode of ['coordinated', 'direct'] as const) {
  for (const reports of [true, false]) {
    test(`an agent that holds only the folders it is told is not told them again by a reopen unless its handle fails to say it holds them (${mode}, ${reports ? 'it says so' : 'it does not'})`, async t => {
      const { host, anchor, outside } = await desk(t)
      const agent = told(host, reports)
      if (mode === 'direct') withoutAttempts(agent)
      const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
      // Nothing has been stated to it since it began: the host states what the project links.
      assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside])
      for (const again of [2, 3]) {
        const stated = await reopenedKept(host, agent, original.id, anchor)
        // What it says it holds is what the host stated, and there is nothing to state; where it does not say so, the host cannot tell.
        if (reports) assert.equal(stated, undefined, `reopened ${again} times`)
        else assert.deepEqual(stated, [anchor, outside], `reopened ${again} times`)
      }
    })
  }

  test(`an agent that keeps the folders it holds is stated them at every reopen, as it always was, with none recorded of it (${mode})`, async t => {
    const { host, anchor, outside } = await desk(t)
    const agent = reporting(host)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    for (const again of [1, 2, 3]) assert.deepEqual(await reopenedTold(host, agent, original.id, anchor), [anchor, outside], `reopened ${again} times`)
    assert.equal(host.registry.get(agent.info.id, original.id)?.rootsStated, undefined)
  })

  test(`a branch of a conversation is stated the project's folders however its source was last told them (${mode})`, async t => {
    const { host, anchor, outside } = await desk(t)
    const agent = told(host, true)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    assert.deepEqual(await reopenedTold(host, agent, original.id, anchor), [anchor, outside])
    assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
    const branch = await host.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
    assert.notEqual(branch.id, original.id)
    assert.deepEqual(agent.lastForkOptions?.workspaceRoots, [anchor, outside])
    // The branch is no conversation anything was stated to, and its source's record is as it was.
    assert.equal(host.registry.get(agent.info.id, branch.id)?.rootsStated, undefined)
    assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
  })

  test(`folders a caller names on a reopen are what the agent was last told, so the next reopen that would state the same states nothing (${mode})`, async t => {
    const { host, anchor, outside } = await desk(t)
    const agent = told(host, true)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    // A caller names what the project links itself: the conversation is no restricted one, and nothing is added to what it named.
    restart(host, agent, original.id)
    await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id, options: { cwd: anchor, workspaceRoots: [anchor, outside] } })
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside])
    assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
    // What the host would state is what that named, and the agent holds it.
    assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
  })

  test(`an open the agent refused is no word to it, so the host states what the project links at the next one (${mode})`, async t => {
    const { host, scratch, anchor, web, api, outside } = await desk(t)
    const agent = told(host, true)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside])
    assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
    // A repository is linked since, and the agent refuses the open that would state it.
    const added = await library(scratch)
    await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
    agent.resumeFailure = new Error('the agent cannot open the conversation')
    await closedKept(host, agent, original.id)
    await assert.rejects(host.call('session/resume', { runtime: agent.info.id, sessionId: original.id, options: { cwd: anchor } }))
    assert.deepEqual(agent.lastResumeOptions?.workspaceRoots, [anchor, outside, added])
    agent.resumeFailure = null
    // It has been told nothing, so the next open states the list again, and only then does the host have nothing to say.
    assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside, added])
    assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
  })

  test(`an open that states folders is the last word to the agent whether or not it attaches, so the project's coming back to what was recorded does not stop the next open stating them (${mode})`, async t => {
    const { host, scratch, anchor, web, api, outside } = await desk(t)
    const agent = told(host, true)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside])
    assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
    // A repository is linked, and the open that states it is refused: the agent was handed the list, and what it holds of
    // it is not known, for it may have taken the list before it refused the open.
    const added = await library(scratch)
    await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
    agent.resumeFailure = new Error('the agent cannot open the conversation')
    await closedKept(host, agent, original.id)
    agent.lastResumeOptions = null
    await assert.rejects(host.call('session/resume', { runtime: agent.info.id, sessionId: original.id, options: { cwd: anchor } }))
    // Read as the agent now holds it: what the resume handed it was set by the call above, which the compiler cannot see.
    assert.deepEqual((agent.lastResumeOptions as { workspaceRoots?: readonly string[] } | null)?.workspaceRoots, [anchor, outside, added])
    agent.resumeFailure = null
    // Unlinked again, the project links what the host recorded of the agent. The record does not say what it holds now.
    assert.equal(host.registry.get(agent.info.id, original.id)?.rootsStated, undefined)
    await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside] })
    assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside])
    // Handed to it and attached, the list is what it holds, and there is nothing more to state.
    assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
    assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
  })

  test(`a window that opens a conversation again is told the folders the agent holds though the load it takes over names none, and is refused a switch for the folder a person added as at the first open (${mode})`, async t => {
    const { host, scratch, anchor, outside, refuses } = await desk(t)
    const agent = namesNoneUnlessHanded(host)
    if (mode === 'direct') withoutAttempts(agent)
    const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
    // A person adds a folder of their own to the conversation, which the agent holds with the project's.
    const notes = join(scratch, 'notes')
    await mkdir(notes)
    await agent.addFolder(original.id, notes)
    await until(() => settingsOf(host, agent.info.id, original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the conversation holds')
    // The first window states what the agent holds, which is the project's folders and the person's.
    assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside, notes])
    await until(() => settingsOf(host, agent.info.id, original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the agent was told')
    const first = settingsOf(host, agent.info.id, original.id)
    assert.deepEqual(first?.workspaceRoots, [anchor, outside, notes])
    assert.deepEqual(first?.projectRoots, [outside])
    assert.deepEqual(heldBeyondProject(first), [notes])
    const refusal = { runtime: agent.info.id, sessionId: original.id, targetRuntime: refuses.info.id }
    await assert.rejects(host.call('session/switchAgent', { ...refusal, attemptId: `first-${mode}` }), /ordinary, unarchived chat/)
    // The second states nothing, and the handle it takes over names none: the conversation is told what it was, and the same
    // folder still keeps it from another agent.
    assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
    const second = settingsOf(host, agent.info.id, original.id)
    assert.deepEqual(second?.workspaceRoots, first?.workspaceRoots)
    assert.deepEqual(second?.projectRoots, first?.projectRoots)
    assert.deepEqual(heldBeyondProject(second), [notes])
    assert.deepEqual(agent.sessions.get(original.id)?.settings().workspaceRoots, undefined)
    // What the agent says of its settings after that, which names no folders, is told to every window as the conversation holds
    // them.
    const heard = heardSettings(host, agent.info.id)
    agent.emit({ type: 'session/settings', sessionId: original.id, settings: { cwd: second!.cwd, model: 'later' } })
    assert.equal(heard.latest(String(original.id))?.model, 'later')
    assert.deepEqual(heard.latest(String(original.id))?.workspaceRoots, first?.workspaceRoots)
    assert.deepEqual(heard.latest(String(original.id))?.projectRoots, first?.projectRoots)
    await assert.rejects(host.call('session/switchAgent', { ...refusal, attemptId: `second-${mode}` }), /ordinary, unarchived chat/)
  })

  for (const how of ['the host is told the agent restarted', 'the agent says it no longer has the conversation'] as const) {
    test(`an agent that lost the conversation is stated its folders at the next open, though they are what it was last told, and not at the open after it (${mode}, ${how})`, async t => {
      const { host, anchor, outside } = await desk(t)
      const agent = told(host, true)
      if (mode === 'direct') withoutAttempts(agent)
      const original = await host.call('session/create', { runtime: agent.info.id, options: { cwd: anchor } })
      assert.deepEqual(await reopenedKept(host, agent, original.id, anchor), [anchor, outside])
      assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
      assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
      // Its process went away, and whatever it persists, nothing says it holds the folders it was told when it is back.
      if (how === 'the agent says it no longer has the conversation') {
        agent.emit({ type: 'session/detached', sessionId: original.id })
        agent.sessions.delete(original.id)
      } else restart(host, agent, original.id)
      assert.equal(host.registry.get(agent.info.id, original.id)?.rootsStated, undefined)
      agent.lastResumeOptions = null
      await host.call('session/resume', { runtime: agent.info.id, sessionId: original.id, options: { cwd: anchor } })
      assert.deepEqual((agent.lastResumeOptions as { workspaceRoots?: readonly string[] } | null)?.workspaceRoots, [anchor, outside])
      // What that open stated is what it holds now, and the opens after it have nothing to say again.
      assert.deepEqual(host.registry.get(agent.info.id, original.id)?.rootsStated, [anchor, outside])
      assert.equal(await reopenedKept(host, agent, original.id, anchor), undefined)
    })
  }
}

test('a Seat over ACP is sent no list when it is opened after the host restarted, whether or not its project links anything, so the agent keeps what it holds', async t => {
  const { host, scratch, anchor, outside, acp, log, restarted } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]]])
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  // The desk it comes back to has the conversation down as a Seat's: a Team's work is not carried across repositories.
  const { host: second, agent } = await restarted(async () => {
    await new SeatBook(new EvidenceStore(join(scratch, 'state', 'evidence'))).opened({
      agent: null, briefDigest: null, seat: { runtime: String(acp.info.id) }, seatLabel: 'Jane Doe', passedOver: [],
      standing: { kind: 'permission', permission: 'read' }, ceiling: null, cwd: anchor, project: anchor,
      session: { runtime: String(acp.info.id), sessionId: String(original.id) }, board: null, role: null,
    })
  })
  try {
    await windowOpens(second, agent.info.id, original.id)
    assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]], ['session/load', null]])
    // Nor is a branch of it told a list.
    const fork = await second.call('session/fork', { runtime: agent.info.id, sessionId: original.id })
    assert.deepEqual(await openedWith(log, fork.id), [['session/fork', null]])
  } finally { await second.dispose() }
})

test('a conversation of a Team over ACP is sent no list when a window opens it or it is branched, so the agent keeps what it holds', async t => {
  const { host, anchor, outside, acp, log } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]]])
  // It is a member of a Team, and not a Seat: only the Team's own record says so. A Team's work is not carried across
  // repositories, nor taken from them: with none left to give, what the agent holds is left as it is.
  const room = await host.teamPlane.createRoom(anchor, 'Jane Doe\'s team')
  await host.teamPlane.joinRoom(room.id, acp.info.id, String(original.id))
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
  await windowOpens(host, acp.info.id, original.id)
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]], ['session/load', null]])
  const fork = await host.call('session/fork', { runtime: acp.info.id, sessionId: original.id })
  assert.deepEqual(await openedWith(log, fork.id), [['session/fork', null]])
})

for (const kind of ['marked restricted by an option the host keeps for it', 'given a folder by its caller'] as const) {
  test(`a conversation over ACP ${kind} is sent no list when it is opened or branched, with its project's links unchanged or removed, and after the host restarted`, async t => {
    const { host, work, anchor, outside, acp, log, restarted } = await acpDesk(t)
    const notes = join(work, 'notes')
    const options = kind === 'given a folder by its caller' ? { cwd: anchor, workspaceRoots: [notes] } : { cwd: anchor, ephemeral: true }
    const original = await host.call('session/create', { runtime: acp.info.id, options })
    // One the host will be asked to branch, and nothing else, after it has started again.
    const kept = await host.call('session/create', { runtime: acp.info.id, options })
    const given = kind === 'given a folder by its caller' ? [notes, outside] : [outside]
    assert.deepEqual(await openedWith(log, original.id), [['session/new', given]])
    // Closed and opened as a window opens it, the project's links gone: the host cannot say which of the folders the
    // agent holds are the project's, so it takes none and states none. A branch is no different.
    await host.call('workspace/repositories/set', { root: anchor, paths: [] })
    await host.call('session/close', { runtime: acp.info.id, sessionId: original.id })
    await windowOpens(host, acp.info.id, original.id)
    assert.deepEqual(await openedWith(log, original.id), [['session/new', given], ['session/load', null]])
    const fork = await host.call('session/fork', { runtime: acp.info.id, sessionId: original.id })
    assert.deepEqual(await openedWith(log, fork.id), [['session/fork', null]])
    // And in a host that has just started, which has not even the conversation to ask.
    const { host: second, agent } = await restarted()
    try {
      await windowOpens(second, agent.info.id, original.id)
      assert.deepEqual((await openedWith(log, original.id)).slice(2), [['session/load', null]])
      // A branch of one that the host has not opened since it started is told none either.
      const branch = await second.call('session/fork', { runtime: agent.info.id, sessionId: kept.id })
      assert.deepEqual(await openedWith(log, branch.id), [['session/fork', null]])
    } finally { await second.dispose() }
  })
}

test('a conversation over ACP is sent no list when the volume holding a repository of its project does not answer, so nothing is taken for it', async t => {
  const { host, anchor, outside, acp, log, restarted } = await acpDesk(t)
  const original = await host.call('session/create', { runtime: acp.info.id, options: { cwd: anchor } })
  assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]]])
  const { host: second, agent } = await restarted()
  try {
    // The volume the repository is on has stopped answering: the host cannot say whether it is still linked and a
    // repository, and does not take it away.
    let release = () => {}
    holdRoots([outside], [new Promise<void>(resolve => { release = resolve })])
    t.after(() => release())
    await windowOpens(second, agent.info.id, original.id)
    assert.deepEqual(await openedWith(log, original.id), [['session/new', [outside]], ['session/load', null]])
  } finally { await second.dispose() }
})

const THREAD_PEER = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))

test('a conversation over the thread adapter is given its project\'s linked repositories when it is reopened and when it is forked, and reports them', async t => {
  const { host, scratch, work, anchor, web, api, outside } = await desk(t)
  const home = join(scratch, 'thread-home')
  await mkdir(home, { recursive: true })
  const threads = new CodexRuntime({ id: runtimeId('thread-roots'), codexHome: home, binaryPath: THREAD_PEER })
  host.register(threads)
  const original = await host.call('session/create', { runtime: threads.info.id, options: { cwd: anchor } })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, outside])
  const added = await library(scratch)
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside, added] })
  // Another thread started since has taken the scripted agent back to its configured folders, which a thread reopened
  // with none would find.
  await host.call('session/create', { runtime: threads.info.id, options: { cwd: work } })
  await host.call('session/close', { runtime: threads.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, outside, added])
  await until(() => settingsOf(host, threads.info.id, original.id)?.projectRoots?.length === 2, 5_000, 'the host to judge the reopened conversation')
  assert.deepEqual(heldBeyondProject(settingsOf(host, threads.info.id, original.id)), [])
  await host.call('session/create', { runtime: threads.info.id, options: { cwd: work } })
  const fork = await host.call('session/fork', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, fork.id)?.workspaceRoots, [anchor, outside, added])
  await until(() => settingsOf(host, threads.info.id, fork.id)?.projectRoots?.length === 2, 5_000, 'the host to judge the fork')
  assert.deepEqual(heldBeyondProject(settingsOf(host, threads.info.id, fork.id)), [])
})

/**
 * The scripted thread agent as the real one is for folders: it keeps each thread's in a store of its own, and a thread
 * opened or branched with none named finds the ones it held. Under a name of its own, so that its threads are the
 * ones the host holds under it.
 */
const keepingThreads = async (t: { after: (fn: () => unknown) => void }, host: Host, scratch: string): Promise<CodexRuntime> => {
  const home = join(scratch, 'thread-keeps-home')
  await mkdir(home, { recursive: true })
  const group = randomUUID()
  t.after(() => rm(join(tmpdir(), `hd-fake-codex-${group}`), { recursive: true, force: true }))
  const threads = new CodexRuntime({
    id: runtimeId('thread-keeps'), codexHome: home, binaryPath: THREAD_PEER,
    env: { HARNESSDESK_CODEX_PROCESS_GROUP: group, HARNESSDESK_CODEX_GENERATION: '0' },
  })
  host.register(threads)
  return threads
}

test('a thread that held its project\'s repositories is told its own folder alone when it is opened again or branched after they were unlinked', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const threads = await keepingThreads(t, host, scratch)
  const original = await host.call('session/create', { runtime: threads.info.id, options: { cwd: anchor } })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, outside])
  await until(() => settingsOf(host, threads.info.id, original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the thread was given')
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  await host.call('session/close', { runtime: threads.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: threads.info.id, sessionId: original.id })
  // Told nothing, it would hold the repository still: it keeps what it was given.
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor])
  // It holds nothing beyond its own folder, so there is nothing for a window to count against a switch.
  assert.deepEqual(heldBeyondProject(settingsOf(host, threads.info.id, original.id)), [])
  const fork = await host.call('session/fork', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, fork.id)?.workspaceRoots, [anchor])
})

test('a thread that held its project\'s repositories is told its own folder alone when it is opened again or branched after the project was closed', async t => {
  const { host, scratch, anchor, outside } = await desk(t)
  const threads = await keepingThreads(t, host, scratch)
  const original = await host.call('session/create', { runtime: threads.info.id, options: { cwd: anchor } })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, outside])
  // The links are kept with the project, which reaches none of them while it is closed.
  await host.call('workspace/forget', { path: anchor })
  await host.call('session/close', { runtime: threads.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor])
  const fork = await host.call('session/fork', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, fork.id)?.workspaceRoots, [anchor])
})

test('a folder the person added to a thread is kept when it is opened again or branched, as the project\'s repositories are taken back', async t => {
  const { host, scratch, work, anchor, outside } = await desk(t)
  const threads = await keepingThreads(t, host, scratch)
  const notes = join(work, 'notes')
  await mkdir(notes)
  const original = await host.call('session/create', { runtime: threads.info.id, options: { cwd: anchor } })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, outside])
  // The person adds a folder to the thread, and the agent reports what it holds with it.
  await host.call('session/settings', { runtime: threads.info.id, sessionId: original.id, patch: { workspaceRoots: [anchor, outside, notes] } })
  await until(() => {
    const settings = settingsOf(host, threads.info.id, original.id)
    return settings?.workspaceRoots?.includes(notes) === true && settings.projectRoots?.length === 1
  }, 5_000, 'the host to judge what the thread holds')
  await host.call('workspace/repositories/set', { root: anchor, paths: [] })
  await host.call('session/close', { runtime: threads.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, original.id)?.workspaceRoots, [anchor, notes])
  const fork = await host.call('session/fork', { runtime: threads.info.id, sessionId: original.id })
  assert.deepEqual(settingsOf(host, threads.info.id, fork.id)?.workspaceRoots, [anchor, notes])
})

const CURSOR_BRIDGE = fileURLToPath(new URL('../../../cursor-acp/dist/src/main.js', import.meta.url))
const CURSOR_CLI = fileURLToPath(new URL('../../../cursor-acp/test/fixtures/fake-cursor-agent.mjs', import.meta.url))

/** The folders the bridge's CLI was given for each turn it ran, off the CLI's own record of how it was started. */
const foldersPerTurn = async (log: string): Promise<string[][]> =>
  (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as string[])
    .filter(args => args.includes('--print'))
    .map(args => {
      const flags = args.slice(0, args.indexOf('--'))
      return flags.flatMap((arg, index) => arg === '--add-dir' ? [flags[index + 1]!] : [])
    })

test('a conversation on the Cursor bridge is given its project\'s linked repositories as --add-dir, keeps them when reopened, and has them taken back when they are unlinked', async t => {
  const { host, anchor, web, api, outside } = await desk(t)
  const folder = await mkdtemp(join(tmpdir(), 'hd-linked-cursor-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const log = join(folder, 'cli-args.jsonl')
  const cursor = new AcpRuntime({
    id: 'fake-cursor', name: 'Fake Cursor', command: process.execPath, args: [CURSOR_BRIDGE],
    env: { HOME: folder, CURSOR_CONFIG_DIR: join(folder, 'config'), CURSOR_ACP_STATE_DIR: join(folder, 'state'), CURSOR_ACP_COMMAND: CURSOR_CLI, FAKE_CURSOR_ARGS_LOG: log },
  })
  host.register(cursor)
  const original = await host.call('session/create', { runtime: cursor.info.id, options: { cwd: anchor } })
  const say = async (text: string) => {
    const { turnId: sent } = await host.call('turn/send', { runtime: cursor.info.id, sessionId: original.id, input: typed(text) })
    await until(() => host.registry.get(cursor.info.id, original.id)?.session.turns.some(turn => turn.id === sent && turn.status === 'completed') === true, 10_000, 'the message to be answered')
  }
  // The repository outside the folder is told to the CLI, and the folder it is in is not repeated; the two inside it are reached already.
  assert.deepEqual(settingsOf(host, cursor.info.id, original.id)?.workspaceRoots, [anchor, outside])
  await say('first')
  assert.deepEqual(await foldersPerTurn(log), [[outside]])
  // What the host gave the conversation is what it can later take back, so it is told which that was before it is unlinked.
  await until(() => settingsOf(host, cursor.info.id, original.id)?.projectRoots?.length === 1, 5_000, 'the host to judge what the conversation was given')
  // Opened again, it is told its project's repositories again: the bridge keeps what it was told, and the host does not rely on it.
  await host.call('session/close', { runtime: cursor.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: cursor.info.id, sessionId: original.id })
  await say('second')
  assert.deepEqual(await foldersPerTurn(log), [[outside], [outside]])
  // Unlinked, the repository is taken back by naming the conversation's own folder alone, and the bridge lets it go: the next
  // turn, and any after a reopen that names nothing, does not reach it.
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  await host.call('session/close', { runtime: cursor.info.id, sessionId: original.id })
  await host.call('session/resume', { runtime: cursor.info.id, sessionId: original.id })
  assert.equal(settingsOf(host, cursor.info.id, original.id)?.workspaceRoots, undefined, 'it holds none beyond its own folder, and says nothing of any')
  await say('third')
  assert.deepEqual(await foldersPerTurn(log), [[outside], [outside], []])
})

test('a conversation on the Cursor bridge whose project had its last link removed before the host restarted no longer reaches the repository when it is opened again', async t => {
  const { host, scratch, anchor, web, api, outside } = await desk(t)
  const folder = await mkdtemp(join(tmpdir(), 'hd-linked-cursor-restart-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const log = join(folder, 'cli-args.jsonl')
  const config = {
    id: 'fake-cursor', name: 'Fake Cursor', command: process.execPath, args: [CURSOR_BRIDGE],
    env: { HOME: folder, CURSOR_CONFIG_DIR: join(folder, 'config'), CURSOR_ACP_STATE_DIR: join(folder, 'state'), CURSOR_ACP_COMMAND: CURSOR_CLI, FAKE_CURSOR_ARGS_LOG: log },
  }
  const cursor = new AcpRuntime(config)
  host.register(cursor)
  const original = await host.call('session/create', { runtime: cursor.info.id, options: { cwd: anchor } })
  const say = async (on: Host, runtime: RuntimeId, text: string) => {
    const { turnId: sent } = await on.call('turn/send', { runtime, sessionId: original.id, input: typed(text) })
    await until(() => on.registry.get(runtime, original.id)?.session.turns.some(turn => turn.id === sent && turn.status === 'completed') === true, 10_000, 'the message to be answered')
  }
  await say(host, cursor.info.id, 'first')
  assert.deepEqual(await foldersPerTurn(log), [[outside]])
  // The last repository outside the project is unlinked, and the host is started again: it has heard of this conversation
  // no more than of what the bridge kept for it, which still names the repository.
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api] })
  await host.dispose()
  const second = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  const agent = new AcpRuntime(config)
  second.register(agent)
  await second.start()
  try {
    // Opened as a window opens it, by reading it and then resuming it: the host says the conversation holds nothing
    // beyond its folder, and the bridge lets the repository go.
    await windowOpens(second, agent.info.id, original.id)
    assert.equal(settingsOf(second, agent.info.id, original.id)?.workspaceRoots, undefined)
    await say(second, agent.info.id, 'after the restart')
    assert.deepEqual(await foldersPerTurn(log), [[outside], []])
  } finally { await second.dispose() }
})
