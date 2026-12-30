import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runtimeId, sessionId, type Session, type SessionQueue, type SessionSummary } from '@harnessdesk/protocol'

import { openClientDoor } from '../src/client-door.js'
import { otherFolderIdentity } from '../src/folder-identity.js'
import { SessionIndex } from '../src/session-index.js'
import { holdRoots } from '../src/workspace.js'
import { writeAgent, until } from './fixtures/evidence-desk.js'
import { Peer } from './fixtures/door-peer.js'
import { silent } from './fixtures/harness.js'
import { CHANGED, replacedChat } from './fixtures/replaced-folder.js'
import { tempDir } from './scratch.js'

const words = (text: string) => [{ type: 'text' as const, text }]

test('a reply checks its folder is still the same one: sent straight, and queued on an idle conversation', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await assert.rejects(chat.say('sent'), CHANGED)
  await assert.rejects(chat.host.call('turn/queue', { ...chat.at, input: words('queued') }), CHANGED)
  assert.deepEqual(chat.heard, ['first'])
})

test('words added to a running turn are checked too', async t => {
  const chat = await replacedChat(t)
  await chat.say('running')
  await chat.replace()
  await assert.rejects(chat.host.call('turn/steer', { ...chat.at, input: words('and this') }), CHANGED)
  assert.equal(chat.live().steers.length, 0)
})

test('a queued message is checked when its turn comes, and stays in the queue with its words', async t => {
  const chat = await replacedChat(t)
  await chat.say('running')
  await chat.host.call('turn/queue', { ...chat.at, input: words('next') })
  await chat.replace()
  chat.live().finish()
  const queue = await until<SessionQueue>(() => {
    const held = chat.host.registry.get(chat.at.runtime, chat.at.sessionId)!.queue
    return held.status === 'paused' || chat.heard.length > 2 ? held : null
  }, 'the queue to be held')
  assert.deepEqual(chat.heard, ['first', 'running'])
  assert.match(queue.reason ?? '', CHANGED)
  assert.deepEqual(queue.messages.map(message => (message.input[0] as { text: string }).text), ['next'])
})

test('a phone’s reply is checked, and the phone is told it did not go', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await assert.rejects(chat.host.call('workspace/session/send', { id: `${chat.at.runtime}:${chat.at.sessionId}`, text: 'from the phone' }), CHANGED)
  assert.deepEqual(chat.heard, ['first'])
})

test('a task the command line continues is checked', async t => {
  const chat = await replacedChat(t)
  Object.assign(chat.runtime.info, { briefModes: { write: { settings: [], how: 'Asks first' } } })
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: chat.host, logger: silent, home: chat.home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const peer = await Peer.open(door.socketPath)
  t.after(() => peer.socket.close())
  await peer.hello()
  const task = await peer.call('brief/start', { brief: 'a task', cwd: chat.path })
  assert.equal(task.ok, true, JSON.stringify(task.error))
  chat.runtime.sessions.get(task.result.sessionId)!.finish()
  await chat.replace()
  const answer = await peer.call('brief/start', { brief: 'and more', continue: task.result.run })
  assert.equal(answer.ok, false)
  assert.match(answer.error.message, CHANGED)
  assert.ok(!chat.heard.includes('and more'))
})

test('with no saved folder identity a reply goes as before', async t => {
  const chat = await replacedChat(t)
  const db = new DatabaseSync(join(chat.stateDir, 'sessions.sqlite'))
  db.prepare('UPDATE session_folders SET identity=NULL').run()
  db.close()
  await chat.replace()
  await chat.say('sent')
  assert.deepEqual(chat.heard, ['first', 'sent'])
})

test('a volume that does not answer refuses nothing', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  let answered = (): void => {}
  holdRoots([chat.path], [new Promise<void>(resolve => { answered = resolve })])
  t.after(answered)
  await chat.say('sent')
  assert.deepEqual(chat.heard, ['first', 'sent'])
})

test('a folder that cannot be read refuses nothing', { skip: process.getuid?.() === 0 }, async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  await chmod(chat.home, 0o000)
  t.after(() => chmod(chat.home, 0o700))
  await chat.say('sent')
  assert.deepEqual(chat.heard, ['first', 'sent'])
})

test('a folder that is gone refuses nothing new', async t => {
  const chat = await replacedChat(t)
  await rm(chat.path, { recursive: true, force: true })
  await chat.say('sent')
  assert.deepEqual(chat.heard, ['first', 'sent'])
})

test('a disk’s new device number alone is the same folder', () => {
  assert.equal(otherFolderIdentity('16777231:42:0', '16777299:42:0'), false)
  assert.equal(otherFolderIdentity('16777231:42:1700000000', '16777299:42:1700000000'), false)
  assert.equal(otherFolderIdentity('16777231:42:1700000000', '16777231:43:1700000000'), true)
  assert.equal(otherFolderIdentity('16777231:42:1700000000', '16777231:42:1700000001'), true)
})

test('the list calls a folder replaced by the same rule as the reply does, where a disk keeps no birth time', t => {
  const index = new SessionIndex(join(tempDir('hd-replaced-index-'), 'sessions.sqlite'))
  t.after(() => index.close())
  const runtime = runtimeId('fake'), id = sessionId('s1'), cwd = '/work/storefront'
  index.upsert({ runtime, id, cwd, title: 'Cart', preview: null, createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' } }, { origin: 'desk', archived: false })
  index.captureFolder(runtime, id, cwd, { path: cwd, identity: '111:42:0' })
  const listedWith = (identity: string) => {
    index.putRepo(cwd, { repo: null, exists: true, folder: { path: cwd, identity }, checkedAt: 1 })
    const row = index.get(runtime, id)!
    return { gone: row.folderGone, replaced: row.folderReplaced, reply: otherFolderIdentity('111:42:0', identity) ? 'refused' : 'taken' }
  }
  assert.deepEqual(listedWith('222:42:0'), { gone: false, replaced: undefined, reply: 'taken' })
  assert.deepEqual(listedWith('222:43:0'), { gone: true, replaced: true, reply: 'refused' })
})

test('the row says another folder stands at its path, and stays under its project', async t => {
  const chat = await replacedChat(t)
  await chat.replace()
  const row = await chat.rowWhen(one => one.folderGone === true, 'the replaced folder to be measured')
  assert.equal(row.folderReplaced, true)
  assert.equal(row.repo?.root, chat.path)
})

test('a folder that is gone, or whose path now leads elsewhere through a link, is not called replaced', async t => {
  const chat = await replacedChat(t)
  await rm(chat.path, { recursive: true, force: true })
  const gone = await chat.rowWhen(one => one.folderGone === true, 'the gone folder to be measured')
  assert.equal(gone.folderReplaced, undefined)
  const elsewhere = join(chat.home, 'elsewhere')
  await mkdir(elsewhere)
  await symlink(elsewhere, chat.path, 'dir')
  await chat.host.call('session/index', {})
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal((await chat.row())?.folderReplaced, undefined)
})

test('a seat is listed as replaced but not as one that opening the folder brings along, and keeps its own check', async t => {
  const chat = await replacedChat(t)
  await writeAgent(chat.stateDir)
  const seat = await chat.host.call('agent/seat', { id: 'scout', cwd: chat.path }) as Session
  chat.runtime.sessions.get(seat.id)?.finish()
  await chat.replace()
  const found = await until<SessionSummary>(async () => {
    const page = await chat.host.call('session/index', {}) as { data: SessionSummary[] }
    return page.data.find(one => one.id === seat.id && one.folderGone === true) ?? null
  }, 'the seat’s row', 15_000)
  assert.equal(found.folderReplaced, false)
  await chat.host.call('turn/send', { runtime: chat.at.runtime, sessionId: seat.id, input: words('as before') })
})
