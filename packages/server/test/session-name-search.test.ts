import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { runtimeId, sessionId, type SessionSummary } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { SessionIndex } from '../src/session-index.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const WANTED = 'Worktree removal safety'
const row = (id: string, updatedAt: number, title: string | null, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  runtime: runtimeId('fake'), id: sessionId(id), cwd: '/synthetic/project', title, preview: null,
  createdAt: 1, updatedAt, status: { type: 'notLoaded' }, ...extra,
})

type Named = { named?: readonly SessionSummary[]; hits: readonly unknown[]; complete: boolean }

/** A desk of 120 newer conversations, so whatever `seed` adds as older is past the first page. */
const desk = async (t: TestContext, seed: (index: SessionIndex) => void, after?: (db: DatabaseSync) => void) => {
  const root = tempDir('hd-name-search-')
  const file = join(root, 'sessions.sqlite')
  const index = new SessionIndex(file)
  for (let i = 0; i < 120; i++) index.upsert(row(`newer-${i}`, 1_000 + i, `Synthetic task ${i}`), { archived: false })
  seed(index)
  index.close()
  if (after) {
    const db = new DatabaseSync(file)
    after(db)
    db.close()
  }
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state.json')),
    builtinAgents: join(root, 'agents'), libraryHome: join(root, 'library') })
  t.after(() => host.dispose())
  const agent = new FakeRuntime()
  host.register(agent)
  host.register(new FakeRuntime({ id: runtimeId('other'), capabilities: { nameHistory: false } }))
  const search = async (query: string, more: Record<string, unknown> = {}): Promise<Named> =>
    await host.call('transcripts/searchPage', { query, ...more } as never) as Named
  return { host, search, agent }
}

const names = (page: Named): string[] => (page.named ?? []).map(one => `${one.runtime}/${one.id}`)

test('a conversation older than the first page is found by its name, exact name first', async t => {
  const { host, search } = await desk(t, index => {
    index.upsert(row('wanted', 10, WANTED), { archived: false })
    index.upsert(row('longer', 900, `Notes on ${WANTED.toLowerCase()} for later`), { archived: false })
    index.upsert(row('begins', 20, `${WANTED} follow-up`), { archived: false })
    index.upsert(row('words', 950, 'Safety of a worktree at its removal'), { archived: false })
    index.upsert(row('elsewhere', 5, WANTED, { runtime: runtimeId('other') }), { archived: false })
    index.upsert(row('asked', 4, null, { preview: `${WANTED}\nand the rest of the first ask` }), { archived: false })
  })
  const first = await host.call('session/index', {})
  assert.ok(!first.data.some(one => one.id === 'wanted'), 'the wanted one is on a later page')

  const page = await search(`  ${WANTED.toUpperCase()} `)
  assert.deepEqual(names(page), ['fake/wanted', 'other/elsewhere', 'fake/asked', 'fake/begins', 'fake/longer', 'fake/words'])
  assert.equal(page.named?.[0]?.title, WANTED)
  assert.deepEqual(page.hits, [], 'none of them says it in its text')
  assert.equal(page.complete, true)
})

test('a conversation nobody named is found by a word its short name leaves out', async t => {
  const { search } = await desk(t, index => {
    index.upsert(row('asked', 10, null, { preview: 'Can you please fix the checkout total, it rounds twice when a coupon and a gift card meet' }), { archived: false })
    index.upsert(row('other', 11, null, { preview: 'Can you please fix the footer' }), { archived: false })
  })
  assert.deepEqual(names(await search('gift card')), ['fake/asked'])
  assert.deepEqual(names(await search('fix the checkout total')), ['fake/asked'])
  assert.deepEqual(names(await search('please')), ['fake/other', 'fake/asked'])
})

test('a name search lists what the sidebar would: nothing archived, removed, in a Team or of an agent that is gone', async t => {
  const { search } = await desk(t, index => {
    index.upsert(row('kept', 10, WANTED), { archived: false })
    index.upsert(row('archived', 11, WANTED), { archived: true })
    index.upsert(row('unknown', 12, WANTED), { archived: null })
    index.upsert(row('member', 13, WANTED), { archived: false, teamId: 'team-1' })
    index.upsert(row('removed', 14, WANTED), { archived: false })
    index.remove(runtimeId('fake'), sessionId('removed'))
    index.upsert(row('imported', 15, WANTED), { origin: 'imported', archived: false })
    index.upsert(row('gone-agent', 16, WANTED, { runtime: runtimeId('unregistered') }), { archived: false })
  })
  assert.deepEqual(names(await search(WANTED)), ['fake/kept'])
})

test('a Team\'s conversations are named when asked for, each with its Team, and take no other\'s place', async t => {
  const { search } = await desk(t, index => {
    index.upsert(row('kept', 10, WANTED), { archived: false })
    index.upsert(row('member', 13, WANTED), { archived: false, teamId: 'team-1' })
    index.upsert(row('archived-member', 14, WANTED), { archived: true, teamId: 'team-1' })
    for (let i = 0; i < 120; i++) index.upsert(row(`seat-${i}`, 5_000 + i, `Synthetic task of a Seat ${i}`), { archived: false, teamId: 'team-2' })
  })
  const page = await search(WANTED, { includeTeamSeats: true })
  assert.deepEqual(names(page), ['fake/member', 'fake/kept'])
  assert.deepEqual(page.named?.map(one => one.teamId), ['team-1', undefined])

  const alone = await search('Synthetic task', { namesOnly: true })
  const both = await search('Synthetic task', { namesOnly: true, includeTeamSeats: true })
  assert.deepEqual(names(both).filter(one => one.includes('/newer-')), names(alone), 'the same hundred as without the Seats')
  assert.equal(names(both).filter(one => one.includes('/seat-')).length, 100)
  assert.equal(both.complete, false)
})

test('a Seat whose Team is gone from the desk is named, opens and can be removed', async t => {
  const orphan = row('orphan', 10, WANTED)
  const { host, search, agent } = await desk(t, index => { index.upsert(orphan, { archived: false, teamId: 'no-such-team' }) })
  agent.history.push(orphan)
  const at = { runtime: orphan.runtime, sessionId: orphan.id }
  assert.deepEqual(names(await search(WANTED, { includeTeamSeats: true })), ['fake/orphan'])
  assert.equal((await host.call('session/read', at)).id, orphan.id)
  await host.call('session/remove', { ...at, removed: true })
  assert.deepEqual(names(await search(WANTED, { includeTeamSeats: true })), [])
})

test('a name given by renaming counts, and names alone can be asked for', async t => {
  const { host, search } = await desk(t, index => {
    index.upsert(row('renamed', 10, 'Before the rename', { runtime: runtimeId('other') }), { archived: false })
  })
  await host.call('session/setTitle', { runtime: runtimeId('other'), sessionId: sessionId('renamed'), title: WANTED })
  assert.deepEqual(names(await search(WANTED, { namesOnly: true })), ['other/renamed'])
  assert.deepEqual(names(await search('Before the rename', { namesOnly: true })), [])
})

test('a conversation that changed agents answers to the name its first part was given', async t => {
  const { search } = await desk(t, index => {
    index.upsert(row('root', 10, WANTED), { archived: false })
    index.upsert(row('later', 11, 'Carried on', { runtime: runtimeId('other') }), { archived: false })
  }, db => {
    const insert = db.prepare('INSERT INTO conversation_segments(conversation_id,position,runtime,id) VALUES(?,?,?,?)')
    insert.run('line', 0, 'fake', 'root')
    insert.run('line', 1, 'other', 'later')
  })
  const page = await search(WANTED)
  assert.deepEqual(names(page), ['other/later', 'fake/root'])
  assert.equal(page.named?.[0]?.title, WANTED)
  assert.deepEqual(names(await search('Carried on')), [])
})

test('more names than a page holds says so, and never at the cost of the exact one', async t => {
  const { search } = await desk(t, index => {
    index.upsert(row('wanted', 1, 'Synthetic task'), { archived: false })
  })
  const page = await search('Synthetic task')
  assert.equal(page.named?.[0]?.id, 'wanted')
  assert.equal(page.named?.length, 40)
  assert.equal(page.complete, false)
  assert.equal((await search('Synthetic task', { namesOnly: true })).named?.length, 100)
})
