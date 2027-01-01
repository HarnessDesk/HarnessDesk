import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { isFolderGone, type SessionId } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A chat the desk has had for long, from before its folder was kept beside
 * it. Its agent's own record can name another folder: one copied from
 * another account's home names that home in every line. Opening the chat is
 * not a move, and not a new start.
 */

const peer = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

const launch = async (root: string) => {
  const agent = new AcpRuntime({ id: 'agent', name: 'Test agent', command: process.execPath, args: [peer],
    env: { FAKE_ACP_STORE: join(root, 'peer.json'), FAKE_ACP_OPENS: join(root, 'opens.jsonl') } })
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  host.register(agent)
  await host.start()
  return { host, runtime: agent.info.id }
}
type Desk = Awaited<ReturnType<typeof launch>>

const send = async ({ host, runtime }: Desk, sessionId: SessionId, text: string) => {
  const { turnId } = await host.call('turn/send', { runtime, sessionId, input: [{ type: 'text', text }] })
  await until(() => host.registry.get(runtime, sessionId)?.session.turns.some(turn =>
    turn.id === turnId && turn.status === 'completed') === true, 10_000, 'the completed turn')
}

const inDatabase = <T>(root: string, use: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(root, 'sessions.sqlite'))
  try { return use(db) } finally { db.close() }
}
const rowOf = (root: string, id: SessionId) => inDatabase(root, db =>
  ({ ...db.prepare('SELECT cwd,repo_root,created_at,origin FROM sessions WHERE id=?').get(id) }))
/** Where the agent was opened for this chat, each folder once. */
const openedIn = async (root: string, id: SessionId): Promise<string[]> => [...new Set((await readFile(join(root, 'opens.jsonl'), 'utf8')).trim().split('\n')
  .map(line => JSON.parse(line) as { method: string; sessionId: string; cwd: string })
  .filter(call => call.method === 'session/load' && call.sessionId === id).map(call => call.cwd))]

const old = async (t: TestContext, change: (db: DatabaseSync, id: SessionId) => void = () => {}) => {
  const root = await realpath(tempDir('hd-old-chat-'))
  const shop = join(root, 'jane', 'shop'), other = join(root, 'dev', 'shop')
  await Promise.all([mkdir(shop, { recursive: true }), mkdir(other, { recursive: true })])
  execFileSync('git', ['init', '-q', shop])
  const first = await launch(root)
  const { id } = await first.host.call('session/create', { runtime: first.runtime, options: { cwd: shop } })
  await send(first, id, 'Make the shop build')
  await until(() => rowOf(root, id)['repo_root'] === shop, 10_000, 'the project of the chat')
  await first.host.dispose()
  inDatabase(root, db => {
    db.prepare('DELETE FROM session_folders WHERE id=?').run(id)
    // Long ago, in the row and in what is stored.
    db.prepare('UPDATE sessions SET created_at=1000 WHERE id=?').run(id)
    const payload = JSON.parse(String(db.prepare('SELECT payload FROM bodies WHERE id=?').get(id)!['payload'])) as object
    db.prepare('UPDATE bodies SET payload=? WHERE id=?').run(JSON.stringify({ ...payload, createdAt: 1000 }), id)
    change(db, id)
  })
  // The agent's record names the other home in every line.
  const record = await readFile(join(root, 'peer.json'), 'utf8')
  assert.ok(record.includes(JSON.stringify(shop)))
  await writeFile(join(root, 'peer.json'), record.replaceAll(JSON.stringify(shop), JSON.stringify(other)))
  let desk: Desk | undefined
  t.after(async () => { await desk?.host.dispose() })
  return { root, id, shop, other, before: rowOf(root, id), open: async () => desk = await launch(root) }
}

for (const route of ['read', 'resume', 'read then resume', 'send'] as const) {
  test(`an old chat stays in the desk's folder when it is opened by a ${route}, and is not made new`, async t => {
    const { root, id, shop, before, open } = await old(t)
    assert.deepEqual(before, { cwd: shop, repo_root: shop, created_at: 1000, origin: 'desk' })
    const desk = await open()
    const address = { runtime: desk.runtime, sessionId: id }
    if (route.startsWith('read')) {
      const read = await desk.host.call('session/read', address)
      assert.deepEqual([read.cwd, read.createdAt], [shop, 1000], 'as it is read')
    }
    if (route.endsWith('resume')) {
      const live = await desk.host.call('session/resume', address)
      assert.deepEqual([live.cwd, live.settings?.cwd, live.createdAt], [shop, shop, 1000], 'as it is opened')
    }
    if (route === 'send') await send(desk, id, 'Second turn')
    await desk.host.dispose()
    assert.deepEqual(rowOf(root, id), before, 'the row')
    assert.deepEqual(await openedIn(root, id), [shop], 'where its agent works')
  })
}

test('an old chat with nothing stored but its row keeps its folder and its date', async t => {
  const { root, id, before, open } = await old(t, (db, id) => {
    for (const table of ['items', 'turns', 'bodies']) db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
    db.prepare("UPDATE sessions SET body='none',saved_at=NULL WHERE id=?").run(id)
  })
  const desk = await open()
  await desk.host.call('session/resume', { runtime: desk.runtime, sessionId: id })
  await desk.host.dispose()
  assert.deepEqual(rowOf(root, id), before)
})

test('an old chat whose folder is gone says so by its name, and is not opened in the one its agent names', async t => {
  const { root, id, shop, before, open } = await old(t)
  await rename(shop, join(root, 'jane', 'kept'))
  const desk = await open()
  await assert.rejects(desk.host.call('session/resume', { runtime: desk.runtime, sessionId: id }), (error: Error) => {
    assert.ok(isFolderGone(error))
    assert.match(error.message, new RegExp(shop))
    return true
  })
  await desk.host.dispose()
  assert.equal(rowOf(root, id)['cwd'], before['cwd'])
  assert.deepEqual(await openedIn(root, id), [])
})

test("a chat that is only in the agent's list is opened where the agent says", async t => {
  const { root, id, other, open } = await old(t, (db, id) => {
    for (const table of ['items', 'turns', 'bodies']) db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
    db.prepare("UPDATE sessions SET origin='imported',body='none',saved_at=NULL WHERE id=?").run(id)
  })
  const desk = await open()
  await desk.host.call('session/resume', { runtime: desk.runtime, sessionId: id })
  assert.deepEqual(await openedIn(root, id), [other])
})

for (const [what, stored] of [['no date', undefined], ['a date of nought', 0]] as const) for (const route of ['session/read', 'session/resume'] as const) {
  test(`an old chat stored with ${what} is dated by its row: ${route}`, async t => {
    const { root, id, before, open } = await old(t, (db, id) => {
      const payload = JSON.parse(String(db.prepare('SELECT payload FROM bodies WHERE id=?').get(id)!['payload'])) as object
      db.prepare('UPDATE bodies SET payload=? WHERE id=?').run(JSON.stringify({ ...payload, createdAt: stored, updatedAt: 5000 }), id)
    })
    const desk = await open()
    assert.equal((await desk.host.call(route, { runtime: desk.runtime, sessionId: id })).createdAt, 1000)
    assert.equal((await desk.host.call('session/read', { runtime: desk.runtime, sessionId: id })).createdAt, 1000, 'as it is read next')
    await desk.host.dispose()
    assert.deepEqual(rowOf(root, id), before)
  })
}

test('an agent that gives a chat no date does not take away the one it has', async t => {
  const root = tempDir('hd-undated-')
  const runtime = new FakeRuntime(), host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  host.register(runtime)
  await host.start()
  const chat = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: root } })
  const at = () => host.registry.get(runtime.info.id, chat.id)!.session.createdAt
  runtime.emit({ type: 'session/started', session: { ...chat, itemsLoaded: true, createdAt: 1000 } })
  assert.equal(at(), 1000)
  runtime.emit({ type: 'session/started', session: { ...chat, itemsLoaded: true, createdAt: 0 } })
  assert.equal(at(), 1000)
})

test("an old chat that was removed and is opened again without an Undo is back in the desk's folder", async t => {
  const { root, id, shop } = await old(t)
  const desk = await launch(root)
  // Only where it is opened is asked here: a chat brought back this way has no write authority yet, and the desk says so as it closes.
  t.after(() => desk.host.dispose().catch(() => {}))
  const address = { runtime: desk.runtime, sessionId: id }
  await desk.host.call('session/remove', { ...address, removed: true })
  assert.equal(rowOf(root, id)['origin'], 'imported', 'removed')
  assert.equal((await desk.host.call('session/resume', address)).cwd, shop)
  assert.deepEqual(await openedIn(root, id), [shop])
})

test("a chat only in the agent's list that was removed and is opened again is the agent's to place", async t => {
  const { root, id, other, open } = await old(t, (db, id) => {
    for (const table of ['items', 'turns', 'bodies']) db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
    db.prepare("UPDATE sessions SET origin='imported',body='none',saved_at=NULL WHERE id=?").run(id)
  })
  const desk = await open()
  const address = { runtime: desk.runtime, sessionId: id }
  await desk.host.call('session/remove', { ...address, removed: true })
  await desk.host.call('session/resume', address)
  assert.deepEqual(await openedIn(root, id), [other])
})
