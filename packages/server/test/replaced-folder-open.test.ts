import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import {
  HOST_APPROVALS_OPTION_ID, itemId, runtimeId, sessionId,
  type CapabilityGrant, type Session, type SessionSummary, type TurnId,
} from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { Host } from '../src/host.js'
import { PHONE_POLICY } from '../src/phone-link.js'
import { StateStore } from '../src/state.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { writeAgent, until } from './fixtures/evidence-desk.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { CHANGED, gitIn, makeProject, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

type Chat = Awaited<ReturnType<typeof replacedChat>>

const words = (text: string) => [{ type: 'text' as const, text }]
/** The person's own press in the window. */
const press = (chat: Chat, path = chat.path) => chat.host.call('workspace/open', { path, chosen: true })

const sql = <T>(chat: Chat, run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(chat.stateDir, 'sessions.sqlite'))
  db.exec('PRAGMA busy_timeout = 2000')
  try { return run(db) } finally { db.close() }
}
const savedIdentity = (chat: Chat, id: string): string =>
  sql(chat, db => String(db.prepare('SELECT identity FROM session_folders WHERE id=?').get(id)!.identity))

/** Another chat of the same desk, in a folder, with one finished reply. */
const chatIn = async (chat: Chat, cwd: string): Promise<Session> => {
  const made = await chat.host.call('session/create', { runtime: chat.at.runtime, options: { cwd } }) as Session
  await chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: made.id, input: words('hello') })
  chat.runtime.sessions.get(made.id)!.finish()
  return made
}
const replyTo = (chat: Chat, id: string, text = 'after') =>
  chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: sessionId(id), input: words(text) })

const cameAlong = async (chat: Chat, id: string = chat.made.id, path = chat.path): Promise<void> => {
  assert.equal(savedIdentity(chat, id), (await readWorkspaceFolder(path)).identity)
  await replyTo(chat, id)
  chat.runtime.sessions.get(sessionId(id))!.finish()
}

test('opening the folder brings its chat along, open and all, and it takes a reply', async t => {
  const chat = await replacedChat(t)
  let closed = 0
  const live = chat.live()
  const close = live.close.bind(live)
  live.close = async () => { closed += 1; await close() }
  await chat.replace()
  await chat.rowWhen(one => one.folderReplaced === true, 'the replaced folder to be measured')
  await press(chat)
  const row = await chat.rowWhen(one => one.folderGone === false, 'the row to be listed again')
  assert.equal(row.folderReplaced, undefined)
  assert.equal(row.folderBinding?.identity, (await readWorkspaceFolder(chat.path)).identity)
  assert.equal(row.repo?.root, chat.path)
  assert.ok(row.folderSince)
  assert.equal(closed, 1, 'the agent’s session, and what it was allowing, was let go')
  await chat.say('after')
  assert.deepEqual(chat.heard, ['first', 'after'])
})

test('nothing comes along without the press, or with a folder expected, a listed project or a restore', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await chat.host.call('workspace/open', { path: chat.path })
  const expectedFolder = await readWorkspaceFolder(chat.path)
  for (const params of [{ expectedFolder }, { listed: true as const }, { restore: true as const }]) {
    await chat.host.call('workspace/open', { path: chat.path, ...params })
    await chat.host.call('workspace/open', { path: chat.path, ...params, chosen: true })
  }
  await assert.rejects(chat.say('after'), CHANGED)
})

test('the folder picker counts as the press', async t => {
  let picked = ''
  const chat = await replacedChat(t, { pickDirectory: async () => picked })
  picked = chat.path
  await chat.replace()
  await chat.host.call('workspace/pick', {})
  await cameAlong(chat)
})

test('a chat from an earlier folder than the last one comes along', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await chat.host.call('workspace/open', { path: chat.path })
  await chat.replace()
  await press(chat)
  await cameAlong(chat)
})

test('Forget, then opening the folder again: the chat is back under its project and takes a reply', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await chat.host.call('workspace/forget', { path: chat.path })
  await press(chat)
  const row = await chat.rowWhen(one => one.folderGone === false, 'the row to be listed again')
  assert.equal(row.repo?.root, chat.path)
  await cameAlong(chat)
})

test('a folder inside the same checkout comes along; a repository of its own and a link stay', async t => {
  const chat = await replacedChat(t)
  const inside = join(chat.path, 'packages', 'app'), nested = join(chat.path, 'vendor'), linked = join(chat.path, 'linked')
  await mkdir(inside, { recursive: true })
  await makeProject(nested, 'lib.txt', 'vendored\n')
  await mkdir(linked)
  const chats = { inside: await chatIn(chat, inside), nested: await chatIn(chat, nested), linked: await chatIn(chat, linked) }
  const before = { nested: savedIdentity(chat, chats.nested.id), linked: savedIdentity(chat, chats.linked.id) }
  await chat.replace()
  await mkdir(inside, { recursive: true })
  await makeProject(nested, 'lib.txt', 'vendored\n')
  await mkdir(join(chat.path, 'real'))
  await symlink(join(chat.path, 'real'), linked, 'dir')
  await press(chat)
  await cameAlong(chat, chats.inside.id, inside)
  assert.equal(savedIdentity(chat, chats.nested.id), before.nested)
  assert.equal(savedIdentity(chat, chats.linked.id), before.linked)
  await assert.rejects(replyTo(chat, chats.nested.id), CHANGED)
})

test('a path that now leads elsewhere through a link takes nothing along', async t => {
  const chat = await replacedChat(t)
  const before = savedIdentity(chat, chat.made.id)
  const elsewhere = join(chat.home, 'elsewhere')
  await makeProject(elsewhere, 'other.txt', 'elsewhere\n')
  await rm(chat.path, { recursive: true, force: true })
  await symlink(elsewhere, chat.path, 'dir')
  await press(chat)
  assert.equal(savedIdentity(chat, chat.made.id), before)
  await assert.rejects(chat.say('after'), CHANGED)
})

test('a folder swapped again between the reading and the saving takes nothing along', async t => {
  const state = new StateStore(join(tempDir('hd-replaced-state-'), 'state.json'))
  // The desk keeps its index beside its state file, which is where `sql` reads it from.
  const made = await replacedChat(t, { state })
  const chat = { ...made, stateDir: state.directory }
  const before = savedIdentity(chat, chat.made.id)
  await chat.replace()
  const touch = state.touchWorkspace.bind(state)
  state.touchWorkspace = async record => { const list = await touch(record); await chat.replace(); return list }
  await press(chat)
  state.touchWorkspace = touch
  assert.equal(sql(chat, db => String(db.prepare('SELECT identity FROM session_folders WHERE id=?').get(chat.made.id)!.identity)), before)
})

test('a chat with a turn running is left alone, and comes along when the folder is opened again', async t => {
  const chat = await replacedChat(t)
  const before = savedIdentity(chat, chat.made.id)
  await chat.say('a long one')
  await chat.replace()
  await press(chat)
  assert.equal(savedIdentity(chat, chat.made.id), before)
  chat.live().finish()
  await press(chat)
  await cameAlong(chat)
})

test('a Team’s conversation, a Seat’s and one with a worktree of its own stay', async t => {
  const chat = await replacedChat(t)
  const team = await chatIn(chat, chat.path), worktree = await chatIn(chat, chat.path)
  await writeAgent(chat.stateDir)
  const seat = await chat.host.call('agent/seat', { id: 'scout', cwd: chat.path }) as Session
  chat.runtime.sessions.get(seat.id)?.finish()
  sql(chat, db => {
    db.prepare('UPDATE sessions SET team_id=? WHERE id=?').run('team-1', team.id)
    db.prepare('INSERT INTO session_worktrees(runtime,id,path,branch,root,state,title,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(chat.at.runtime, worktree.id, join(chat.home, 'tree'), 'wt', chat.path, 'removed', null, 1)
  })
  const before = [team.id, worktree.id, seat.id].map(id => savedIdentity(chat, id))
  await chat.replace()
  await press(chat)
  assert.deepEqual([team.id, worktree.id, seat.id].map(id => savedIdentity(chat, id)), before)
  await cameAlong(chat)
})

const door = async (t: TestContext, chat: Chat, policy?: Parameters<typeof openClientDoor>[0]['policy']) => {
  const directory = await mkdtemp('/tmp/hd-door-')
  const opened = await openClientDoor({ host: chat.host, logger: silent, home: chat.home, directory, hostVersion: '9.9.9', ...(policy ? { policy } : {}) })
  assert.ok(opened)
  const peer = await Peer.open(opened.socketPath)
  t.after(async () => { peer.socket.close(); await opened.close(); await rm(directory, { recursive: true, force: true }) })
  return peer
}

test('from the command line the mark does nothing, and the picker is not reachable', async t => {
  const chat = await replacedChat(t)
  const peer = await door(t, chat)
  await peer.hello()
  await chat.replace()
  const answer = await peer.call('workspace/open', { path: chat.path, chosen: true })
  assert.equal(answer.ok, true, JSON.stringify(answer.error))
  assert.equal((await peer.call('workspace/pick', {})).error.code, 'notOnClientSurface')
  await assert.rejects(chat.say('after'), CHANGED)
})

test('from the Lead the mark does nothing', async t => {
  const chat = await replacedChat(t)
  const peer = await door(t, chat, { identity: 'lead', maximumTiers: ['read', 'run'], authorize: async () => null })
  await peer.hello()
  await chat.replace()
  const answer = await peer.call('workspace/open', { path: chat.path, chosen: true })
  assert.equal(answer.ok, true, JSON.stringify(answer.error))
  await assert.rejects(chat.say('after'), CHANGED)
})

test('from an assistant the mark does nothing', async t => {
  const chat = await replacedChat(t)
  const peer = await door(t, chat)
  await allowAssistant(chat.host, peer, { start: true })
  await chat.replace()
  // The person opens it plainly first, so that there is a project for the assistant to ask for.
  await chat.host.call('workspace/open', { path: chat.path })
  const answer = await peer.call('workspace/open', { path: chat.path, chosen: true })
  assert.equal(answer.ok, true, JSON.stringify(answer.error))
  await assert.rejects(chat.say('after'), CHANGED)
})

test('a phone has no way to send it', () => {
  assert.equal(Object.hasOwn(PHONE_POLICY.methods, 'workspace/open'), false)
  assert.equal(Object.hasOwn(PHONE_POLICY.methods, 'workspace/pick'), false)
})

test('“always” answers given for the other folder end: the servers allowance, Approvals and computer use', async t => {
  const closed: string[] = []
  const engine = new Proxy({}, { get: (_, name) => name === 'then' ? undefined : (id: string) => { if (name === 'close') closed.push(id); return false } })
  const chat = await replacedChat(t, { computer: { engine } as never })
  chat.runtime.hostApprovalsOffered = true
  const other = await chatIn(chat, chat.path)
  await chat.host.call('session/options/set', { runtime: chat.at.runtime, sessionId: other.id, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  sql(chat, db => db.prepare('INSERT INTO server_permissions VALUES(?,?)').run(chat.at.runtime, other.id))
  await chat.replace()
  closed.length = 0
  await press(chat)
  assert.equal(sql(chat, db => db.prepare('SELECT COUNT(*) AS n FROM server_permissions WHERE id=?').get(other.id)!.n), 0)
  assert.ok(closed.includes(JSON.stringify([chat.at.runtime, other.id])), 'computer use allowed in this conversation ends')
  await replyTo(chat, other.id)
  const approvals = chat.runtime.sessions.get(other.id)!.options().find(option => option.id === HOST_APPROVALS_OPTION_ID)
  assert.equal(approvals?.currentValue, 'ask')
})

test('a limit keeps its level, and loses only the other folders it could write under the replaced one', async t => {
  const chat = await replacedChat(t)
  const sub = join(chat.path, 'sub'), outside = join(chat.home, 'outside')
  // A saved list holds no folder inside another it holds, so the folder inside stands without the chat's own.
  const grant: CapabilityGrant = { v: 1, level: 'edit', write: [sub, outside], read: 'any', delegate: 'any', approvers: ['person'] }
  sql(chat, db => db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)')
    .run(chat.at.runtime, chat.made.id, JSON.stringify(grant), 'person', 1))
  await chat.replace()
  await press(chat)
  const saved = sql(chat, db => db.prepare('SELECT body,source FROM conversation_grants WHERE id=?').get(chat.made.id)!)
  assert.deepEqual(JSON.parse(String(saved.body)), { ...grant, write: [outside] })
  assert.equal(saved.source, 'person')
})

test('a limit that names the chat’s own folder keeps it', async t => {
  const chat = await replacedChat(t)
  const grant: CapabilityGrant = { v: 1, level: 'edit', write: [chat.path], read: 'any', delegate: 'any', approvers: ['person'] }
  sql(chat, db => db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)')
    .run(chat.at.runtime, chat.made.id, JSON.stringify(grant), 'person', 1))
  await chat.replace()
  await press(chat)
  await cameAlong(chat)
  const saved = sql(chat, db => db.prepare('SELECT body FROM conversation_grants WHERE id=?').get(chat.made.id)!)
  assert.deepEqual(JSON.parse(String(saved.body)), grant)
})

test('a message queued for later before the press waits for the person', async t => {
  const chat = await replacedChat(t)
  await chat.host.call('turn/queue', { ...chat.at, input: words('later'), sendAt: Date.now() + 60_000 })
  await chat.replace()
  await press(chat)
  const queue = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!.queue
  assert.equal(queue.messages.length, 1)
  assert.match(queue.messages[0]!.held ?? '', /folder changed/i)
})

test('a chat that changed agents comes along after a restart, with its own record of the folder', async t => {
  const chat = await replacedChat(t)
  const target = new FakeRuntime({ id: runtimeId('second') })
  chat.host.register(target)
  await chat.host.call('session/switchAgent', { ...chat.at, targetRuntime: target.info.id, attemptId: 'switch-one' })
  const now = (await chat.host.call('session/conversation', chat.at))!.segments.at(-1)!
  const at = { runtime: runtimeId(now.runtime), sessionId: sessionId(now.sessionId) }
  await chat.host.call('turn/send', { ...at, input: words('before') })
  target.sessions.get(at.sessionId)!.finish()

  // While its session is open it is left where it was: the desk cannot yet end that session and open it again.
  await chat.replace()
  await press(chat)
  await assert.rejects(chat.host.call('turn/send', { ...at, input: words('too soon') }), CHANGED)

  // After a restart, as after a restore or a move to a new computer.
  await chat.stop()
  const host = new Host({ logger: silent, state: new StateStore(join(chat.stateDir, 'state.json')), builtinAgents: tempDir('hd-replaced-builtins-'), catalogRefreshMs: 0 })
  const again = new FakeRuntime({ id: target.info.id })
  again.minted.set(String(at.sessionId), chat.path)
  host.register(new FakeRuntime())
  host.register(again)
  await host.start()
  // Shutting a desk down after a switched chat was reopened cannot flush its transcript, with or without a change of
  // folder. That is not what this test is about.
  t.after(() => host.dispose().catch(() => {}))
  await host.call('workspace/open', { path: chat.path, chosen: true })
  await host.call('session/read', { ...at, reopen: true })
  await host.call('session/resume', at)
  await host.call('turn/send', { ...at, input: words('after') })
})

/** A turn that wrote `report.txt`, and then a really different repository at the path that holds the same file. */
const wroteThenReplaced = async (chat: Chat, different = chat.replace): Promise<TurnId> => {
  const report = join(chat.path, 'report.txt')
  await chat.say('write the report')
  const record = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!
  const turn = record.session.turns.at(-1)!.id
  await writeFile(report, 'totals\n')
  chat.runtime.emit({ type: 'item/completed', sessionId: chat.at.sessionId, turnId: turn,
    item: { id: itemId('f-1'), type: 'fileChange', status: 'completed', changes: [{ path: report, kind: { type: 'add' }, diff: 'totals\n' }] } })
  chat.live().finish()
  await different()
  await writeFile(report, 'totals\n')
  return turn
}
const revert = (chat: Chat, turnId: TurnId, over: { direction?: 'undo' | 'redo'; skipUnrecoverable?: true } = {}) =>
  chat.host.call('session/revertTurn', { ...chat.at, turnId: String(turnId), ...over })

test('Undo, Redo and “Undo the rest” of a turn from the other folder write nothing, before the press and after', async t => {
  const chat = await replacedChat(t)
  const turn = await wroteThenReplaced(chat)
  const report = join(chat.path, 'report.txt')
  await assert.rejects(revert(chat, turn), CHANGED)
  assert.equal(await readFile(report, 'utf8'), 'totals\n')
  await press(chat)
  // As the window opens a conversation: read, then resumed.
  await chat.host.call('session/read', chat.at)
  await chat.host.call('session/resume', chat.at)
  for (const over of [{}, { direction: 'redo' as const }, { skipUnrecoverable: true as const }]) {
    await assert.rejects(revert(chat, turn, over), /folder that was here before/)
  }
  assert.equal(await readFile(report, 'utf8'), 'totals\n')
})

test('a turn from the other folder is not said to be committed here, and there is no review base from it', async t => {
  const chat = await replacedChat(t)
  const turn = await wroteThenReplaced(chat)
  gitIn(chat.path, 'add', '.')
  gitIn(chat.path, 'commit', '-q', '-m', 'the same report')
  await press(chat)
  const session = await chat.host.call('session/read', chat.at) as Session
  assert.ok(session.folderSince)
  assert.equal(session.turns.find(one => one.id === turn)?.items.some(item => item.type === 'fileChange'), true, 'still there to read')
  assert.equal((await chat.host.call('session/turnCommit', { ...chat.at, turnId: String(turn) })).sha, null)
  // What the agent says it began on is of the folder before, even where this one has that commit.
  const record = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!
  record.session = { ...record.session, git: { branch: 'main', sha: gitIn(chat.path, 'rev-parse', 'HEAD') } }
  assert.equal((await chat.host.call('session/reviewBase', chat.at)).sha, null)
})

test('the first turn after the press has a review base of its own and its own Undo', async t => {
  const chat = await replacedChat(t)
  await wroteThenReplaced(chat)
  await press(chat)
  const head = gitIn(chat.path, 'rev-parse', 'HEAD')
  await chat.say('write notes')
  assert.equal((await chat.host.call('session/reviewBase', chat.at)).sha, head)
  const record = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!
  const turn = record.session.turns.at(-1)!.id
  const notes = join(chat.path, 'fresh.txt')
  await writeFile(notes, 'new\n')
  chat.runtime.emit({ type: 'item/completed', sessionId: chat.at.sessionId, turnId: turn,
    item: { id: itemId('f-2'), type: 'fileChange', status: 'completed', changes: [{ path: notes, kind: { type: 'add' }, diff: 'new\n' }] } })
  chat.live().finish()
  await revert(chat, turn)
  await assert.rejects(readFile(notes, 'utf8'), /ENOENT/)
})

test('a saved walkthrough of the other folder is dropped', async t => {
  const chat = await replacedChat(t)
  const directory = join(chat.stateDir, 'walkthroughs')
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const file = join(directory, `${hash([JSON.stringify([chat.at.runtime, chat.at.sessionId]), false])}.json`)
  await mkdir(directory, { recursive: true })
  await writeFile(file, JSON.stringify({ change: 'old', omitted: 0, stops: [{ title: 'Old', text: 'Old words', places: [] }] }))
  await chat.replace()
  await press(chat)
  await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
})

test('going back a turn drops it from the chat and leaves the folder as it is', async t => {
  const chat = await replacedChat(t)
  await wroteThenReplaced(chat)
  await press(chat)
  const before = gitIn(chat.path, 'status', '--porcelain')
  await chat.host.call('session/resume', chat.at)
  Object.assign(chat.live(), { rollback: async () => {} })
  await chat.host.call('session/rollback', { ...chat.at, turns: 1 })
  assert.equal(gitIn(chat.path, 'status', '--porcelain'), before)
})

test('a copy of the chat keeps the line between the two folders', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await press(chat)
  const fork = await chat.host.call('session/fork', chat.at) as Session
  const page = await chat.host.call('session/index', {}) as { data: SessionSummary[] }
  const rows = await until(async () => {
    const now = (await chat.host.call('session/index', {}) as { data: SessionSummary[] }).data
    return now.find(one => one.id === fork.id) ? now : null
  }, 'the copy’s row')
  assert.ok(page)
  assert.equal(rows.find(one => one.id === fork.id)!.folderSince, rows.find(one => one.id === chat.made.id)!.folderSince)
})

test('a worktree cut from the other folder cannot be merged back, brought home or recreated into this one', async t => {
  const chat = await replacedChat(t)
  const tree = await chat.host.call('worktree/create', { root: chat.path, name: 'feature' })
  const inTree = await chatIn(chat, tree.path)
  await writeFile(join(tree.path, 'work.txt'), 'on the branch\n')
  gitIn(tree.path, 'add', '.')
  gitIn(tree.path, 'commit', '-q', '-m', 'work')
  await chat.replace()
  await press(chat)
  const head = gitIn(chat.path, 'rev-parse', 'HEAD')
  await assert.rejects(chat.host.call('worktree/mergeBack', { path: tree.path, base: 'main' }))
  await assert.rejects(chat.host.call('worktree/bringHome', { path: tree.path }))
  await rm(tree.path, { recursive: true, force: true })
  await assert.rejects(chat.host.call('session/restoreWorktree', { runtime: chat.at.runtime, sessionId: inTree.id }))
  assert.equal(gitIn(chat.path, 'rev-parse', 'HEAD'), head)
  assert.equal(gitIn(chat.path, 'status', '--porcelain'), '')
  assert.equal(gitIn(chat.path, 'worktree', 'list').split('\n').length, 1)
})
