import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { browserProfileStorageName, sessionBrowserProfile } from '@harnessdesk/protocol'
import type { RuntimeId, SessionId, SessionSummary } from '@harnessdesk/protocol'

import { SessionIndex } from '../src/session-index.js'
import { tempDir } from './scratch.js'

const runtime = 'fake' as RuntimeId
const idOf = (id: string): SessionId => id as SessionId
const row = (id: string, updatedAt = 10, cwd = '/demo/project'): SessionSummary => ({
  runtime, id: idOf(id), title: `Conversation ${id}`, preview: 'Opening words', cwd,
  status: { type: 'notLoaded' }, createdAt: 1, updatedAt,
})
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

test('the session index keeps a saved folder present after a device renumbering', t => {
  const index = new SessionIndex(':memory:')
  t.after(() => index.close())
  const saved = row('saved')
  const folder = { path: saved.cwd, identity: '16777233:42:100' }
  index.upsert(saved, { origin: 'desk', archived: false })
  index.captureFolder(runtime, saved.id, saved.cwd, folder)

  const measure = (identity: string) => index.putRepo(saved.cwd, { folder: { ...folder, identity }, repo: { root: saved.cwd, worktree: false }, exists: true, checkedAt: 1 })
  measure('16777234:42:100')
  assert.equal(index.get(runtime, saved.id)?.folderGone, false)
  assert.equal(index.list().data[0]?.repo?.root, saved.cwd)

  measure('16777234:42:200')
  assert.equal(index.get(runtime, saved.id)?.folderGone, true)
})

test('seed gives old folderless conversations their first typed prompt as a preview', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-folderless-seed-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  const body = JSON.stringify({ version: 1, runtime, id: 'old', savedAt: 10, turns: [{ items: [
    { type: 'assistantMessage', text: 'x'.repeat(150_000) },
    { type: 'userMessage', content: [{ type: 'image', url: 'synthetic' }] },
    { type: 'userMessage', content: [{ type: 'text', text: 'Restore the project picker' }] },
    { type: 'userMessage', content: [{ type: 'text', text: 'A later request' }] },
  ] }] })
  await writeFile(join(folder, 'old.json'), body)
  const index = new SessionIndex(':memory:')
  try {
    const storage = browserProfileStorageName(sessionBrowserProfile(runtime, 'old'))
    assert.equal(index.browserProfileOwner(storage), null, 'warm the empty lookup before background seeding')
    await index.seed(home)
    assert.deepEqual(index.browserProfileOwner(storage), { runtime, id: idOf('old') })
    const seeded = index.list().data[0]!
    assert.equal(seeded.cwd, '')
    assert.equal(seeded.title, null)
    assert.equal(seeded.preview, 'Restore the project picker')
    assert.equal(await readFile(join(folder, 'old.json'), 'utf8'), body)
  } finally { index.close() }
})

test('a completed old seed fills missing previews without changing existing metadata or reviving removed rows', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-preview-upgrade-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  for (const id of ['old', 'removed', 'unseen']) await writeFile(join(folder, `${id}.json`), JSON.stringify({ version: 1, runtime, id, savedAt: 1,
    turns: [{ items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Recover this opening' }] }] }] }))
  const file = join(home, 'sessions.sqlite')
  const initial = new SessionIndex(file)
  initial.upsert({ ...row('old', 50, '/synthetic/kept'), title: null, preview: null })
  initial.upsert({ ...row('removed'), title: null, preview: null })
  initial.remove(runtime, idOf('removed'))
  initial.close()
  const db = new DatabaseSync(file)
  db.prepare("INSERT INTO meta(key,value) VALUES('seed:transcripts:v1','1')").run()
  db.close()
  const index = new SessionIndex(file)
  try {
    await index.seed(home)
    const old = index.get(runtime, idOf('old'))!
    assert.equal(old.preview, 'Recover this opening')
    assert.equal(old.cwd, '/synthetic/kept')
    assert.equal(old.updatedAt, 50)
    assert.equal(old.title, null)
    assert.equal(index.list().data.length, 1)
  } finally { index.close() }
})

test('first page of 5,000 rows across 450 folders is an indexed query under 50 ms', () => {
  const index = new SessionIndex(':memory:')
  try {
    for (let i = 0; i < 5_000; i++) index.upsert(row(`session-${i}`, i, `/demo/project-${i % 450}`))
    const start = performance.now()
    const page = index.list()
    const elapsed = performance.now() - start
    console.log(`SessionIndex first page: ${elapsed.toFixed(2)} ms; 5,000 rows / 450 folders; ${page.data.length} rows`)
    assert.equal(page.data.length, 50)
    assert.equal(page.data[0]?.id, 'session-4999')
    assert.ok(elapsed < 50, `first page took ${elapsed.toFixed(2)} ms`)
    assert.ok(page.nextCursor)
  } finally { index.close() }
})

test('keyset pages tied timestamps without duplicates and filters imported, Team, removed and archive rows', () => {
  const index = new SessionIndex(':memory:')
  try {
    for (const id of ['c', 'a', 'b']) index.upsert(row(id))
    index.upsert({ ...row('a'), runtime: 'other' as RuntimeId })
    index.upsert(row('imported'), { origin: 'imported' })
    index.upsert(row('team'), { teamId: 'team-one' })
    index.upsert(row('archived'), { archived: true })
    index.upsert(row('removed'))
    index.remove(runtime, idOf('removed'))
    const keys: string[] = []
    let cursor: string | undefined
    do {
      const page = index.list({ pageSize: 2, ...(cursor ? { cursor } : {}) })
      keys.push(...page.data.map((item) => `${item.runtime}:${item.id}`))
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    assert.deepEqual(keys, ['fake:a', 'fake:b', 'fake:c', 'other:a'])
    const projectPage = index.list({ pageSize: 3, includeTeamSeats: true })
    const lastPage = index.list({ cursor: projectPage.nextCursor!, includeTeamSeats: true })
    assert.deepEqual(lastPage.data.map(({ id, teamId }) => [id, teamId]), [['team', 'team-one'], ['a', undefined]])
    assert.deepEqual(index.list({ archived: 'only' }).data.map((item) => item.id), ['archived'])
    assert.throws(() => index.list({ cursor: 'broken' }), /cursor/i)
  } finally { index.close() }
})

test('project pages mark only the rows whose folders have not been measured', () => {
  const index = new SessionIndex(':memory:')
  try {
    const project = '/demo/project', nested = project + '/nested'
    index.upsert(row('root', 2, project))
    index.upsert(row('nested', 1, nested))
    index.putRepo(project, { repo: null, exists: true, checkedAt: 1 })
    const projectRows = () => index.list({ includeTeamSeats: true }).data
    const pending = () => projectRows().filter(row => row.folderPending).map(row => row.id)
    assert.deepEqual(pending(), ['nested'])
    assert.ok(index.list().data.every(row => !row.folderPending))
    index.putRepo(nested, { repo: { root: project, worktree: false }, exists: true, checkedAt: 2 })
    assert.deepEqual(pending(), [])
    assert.equal(projectRows().find(row => row.id === 'nested')?.repo?.root, project)
  } finally { index.close() }
})

test('the desk has worked once any own conversation finished a turn, archived or on a runtime no longer registered (#2553)', () => {
  const index = new SessionIndex(':memory:')
  try {
    assert.equal(index.worked(), false)
    // Finished turns that are not the person's own work do not count.
    index.upsert(row('imported'), { origin: 'imported' })
    index.completed(runtime, idOf('imported'), 5, 'turn-1')
    index.upsert(row('team'), { teamId: 'team-one' })
    index.completed(runtime, idOf('team'), 5, 'turn-1')
    index.upsert(row('removed'))
    index.completed(runtime, idOf('removed'), 5, 'turn-1')
    index.remove(runtime, idOf('removed'))
    index.upsert(row('opened-only'))
    assert.equal(index.worked(), false)
    // A conversation on a runtime the host no longer registers is still retained, and still counts.
    index.upsert({ ...row('gone'), runtime: 'unregistered' as RuntimeId })
    index.completed('unregistered' as RuntimeId, idOf('gone'), 7, 'turn-1')
    assert.equal(index.worked(), true)
  } finally { index.close() }
  const archived = new SessionIndex(':memory:')
  try {
    archived.upsert(row('done'), { archived: true })
    archived.completed(runtime, idOf('done'), 7, 'turn-1')
    assert.equal(archived.worked(), true)
  } finally { archived.close() }
})

test('writes preserve archive and Team membership and coalesce change events', async () => {
  const changes: { upserted: readonly SessionSummary[]; removed: readonly { runtime: RuntimeId; id: SessionId }[] }[] = []
  const index = new SessionIndex(':memory:', (change) => changes.push(change))
  try {
    index.upsert(row('one'))
    index.upsert(row('one', 20))
    index.setTitle(runtime, idOf('one'), 'New name')
    await tick()
    assert.equal(changes.length, 1)
    assert.equal(changes[0]?.upserted.length, 1)
    assert.equal(changes[0]?.upserted[0]?.title, 'New name')
    index.setArchived(runtime, idOf('one'), true)
    index.upsert(row('one', 30))
    assert.equal(index.list().data.length, 0)
    assert.equal(index.list({ archived: 'only' }).data[0]?.archived, true)
    index.setArchived(runtime, idOf('one'), false)
    index.setTeam(runtime, idOf('one'), 'team-one')
    index.upsert(row('one', 40))
    assert.equal(index.list().data.length, 0)
    index.setTeam(runtime, idOf('one'), null)
    assert.equal(index.list().data.length, 1)
    await tick()
    assert.equal(changes.at(-1)?.upserted[0]?.updatedAt, 40)
    index.remove(runtime, idOf('one'))
    await tick()
    assert.deepEqual(changes.at(-1)?.removed, [{ runtime, id: 'one' }])
    index.setTitle(runtime, idOf('one'), 'Do not revive')
    assert.equal(index.list().data.length, 0)
  } finally { index.close() }
})

test('older metadata observations preserve last activity for sessions and retained worktree owners', () => {
  const index = new SessionIndex(':memory:')
  const id = idOf('active-owner'), path = '/demo/worktrees/task'
  try {
    index.upsert(row(id, 40, path))
    index.rememberWorktree({ runtime, id, path, root: '/demo', branch: 'task', state: 'present' })
    index.upsert({ ...row(id, 0, path), preview: 'Refreshed metadata' })
    assert.equal(index.get(runtime, id)?.updatedAt, 40)
    assert.equal(index.get(runtime, id)?.preview, 'Refreshed metadata')
    assert.equal(index.storageWorktrees()[0]?.updatedAt, 40)
    assert.equal(index.storageOwners(path)[0]?.updatedAt, 40)
    index.upsert(row(id, 70, path))
    assert.equal(index.get(runtime, id)?.updatedAt, 70, 'new activity still advances the age')
    assert.equal(index.storageWorktrees()[0]?.updatedAt, 70)
    index.remove(runtime, id)
    assert.equal(index.storageWorktrees()[0]?.updatedAt, 70, 'removed owners retain their last activity')
  } finally { index.close() }
})

test('renames survive imported pages and ordinary metadata refreshes without changing origin', async t => {
  for (const initial of ['unseen', 'imported', 'desk'] as const) await t.test(initial, () => {
    const index = new SessionIndex(':memory:')
    const id = idOf('renamed')
    const title = 'Review the startup policy'
    try {
      if (initial !== 'unseen') index.upsert(row(id), { origin: initial })
      index.setTitle(runtime, id, title)
      index.importPage([row(id, 20)], () => false)
      const list = () => initial === 'desk' ? index.list() : index.history()
      assert.equal(list().data[0]?.title, title, 'the imported title cannot replace the rename')
      index.importPage([{ ...row(id, 30), title: null }], () => false)
      assert.equal(list().data[0]?.title, title, 'a listing without a title keeps the rename')
      index.upsert(row(id, 40), { origin: 'imported' })
      assert.equal(list().data[0]?.title, title, 'an ordinary write cannot replace the rename')
      index.setTitle(runtime, id, 'A later choice')
      index.upsert(row(id, 50), { origin: 'imported' })
      assert.equal(list().data[0]?.title, 'A later choice', 'an explicit later rename still wins')
      assert.equal(list().data[0]?.updatedAt, 50, 'other metadata still refreshes')
      assert.equal(index.isImported(runtime, id), initial !== 'desk')
    } finally { index.close() }
  })
})

test('an unmeasured bound folder cannot inherit availability from its original alias', () => {
  const index = new SessionIndex(':memory:'), alias = '/demo/chosen', folder = { path: '/demo/first', identity: 'first' }
  const session = row('bound', 1, alias)
  try {
    index.captureFolder(runtime, session.id, alias, folder)
    index.upsert(session)
    for (const exists of [true, false]) {
      index.putRepo(alias, { repo: null, exists, checkedAt: 1 })
      assert.equal(index.get(runtime, session.id)?.folderGone, undefined)
    }
    index.putRepo(folder.path, { repo: null, exists: true, folder, checkedAt: 2 })
    assert.equal(index.get(runtime, session.id)?.folderGone, false)
  } finally { index.close() }
})

test('repository answers persist, enrich rows and notify only eligible rows', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-index-'))
  const file = join(home, 'sessions.sqlite')
  const changes: SessionSummary[][] = []
  const index = new SessionIndex(file, ({ upserted }) => changes.push([...upserted]))
  const repo = { root: '/demo', worktree: true, origin: 'example.com/acme/project' }
  try {
    index.upsert(row('one'))
    index.upsert(row('team'), { teamId: 'team-one' })
    await tick()
    assert.equal(index.repo('/demo/project'), null)
    index.putRepo('/demo/project', { repo, exists: false, checkedAt: 123 })
    await tick()
    assert.equal(changes.at(-1)?.length, 1)
    assert.deepEqual(index.list().data[0]?.repo, repo)
    assert.equal(index.list().data[0]?.folderGone, true)
    const count = changes.length
    index.putRepo('/demo/project', { repo, exists: false, checkedAt: 124 })
    await tick()
    assert.equal(changes.length, count, 'a cache timestamp refresh changes no summary')
  } finally { index.close() }
  const reopened = new SessionIndex(file)
  try {
    assert.deepEqual(reopened.repo('/demo/project'), { repo, exists: false, checkedAt: 124 })
    assert.deepEqual(reopened.list().data[0]?.repo, repo)
  } finally { reopened.close() }
  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 18)
    assert.equal(db.prepare('SELECT repo_root FROM sessions WHERE id = ?').get('one')?.repo_root, '/demo')
  } finally { db.close() }
})

test('upgrade is asynchronous, batched, once-only and leaves large transcript files unchanged', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-seed-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  const files = new Map<string, string>()
  for (let i = 0; i < 65; i++) {
    const body = JSON.stringify({ version: 1, runtime, id: `seed-${i}`, savedAt: i,
      turns: [{ items: [{ text: i === 5 ? 'x'.repeat(2_000_000) : 'hello', title: 'Nested title', cwd: '/wrong' }] }],
      title: `Seed ${i}`, preview: 'Opening words', cwd: '/demo/project', updatedAt: i + 10 })
    const file = join(folder, `seed-${i}.json`)
    files.set(file, body)
    await writeFile(file, body)
  }
  const archive = JSON.stringify({ version: 1, entries: [{ runtime, sessionId: 'seed-2', archivedAt: 20 }] })
  await writeFile(join(home, 'archive.json'), archive)
  const batches: number[] = []
  const index = new SessionIndex(join(home, 'sessions.sqlite'), ({ upserted }) => batches.push(upserted.length))
  try {
    let finished = false
    const seeding = index.seed(home, { teamOf: (_, id) => id === 'seed-3' ? 'team-one' : null,
      titleOf: (_, id) => id === 'seed-4' ? 'Person chose this' : null }).then(() => { finished = true })
    assert.equal(index.list().data.length, 0)
    assert.equal(finished, false)
    // Live updates and deletions win over an in-flight upgrade.
    index.upsert(row('seed-0', 1_000))
    index.remove(runtime, idOf('seed-1'))
    await seeding
    await tick()
    assert.equal(index.list({ pageSize: 100 }).data.length, 62)
    assert.deepEqual(index.list({ archived: 'only' }).data.map((item) => item.id), ['seed-2'])
    assert.equal(index.list().data[0]?.title, 'Conversation seed-0')
    assert.equal(index.list({ pageSize: 100 }).data.find((item) => item.id === 'seed-4')?.title, 'Person chose this')
    const large = index.list({ pageSize: 100 }).data.find((item) => item.id === 'seed-5')
    assert.equal(large?.title, 'Seed 5')
    assert.equal(large?.cwd, '/demo/project')
    assert.ok(batches.length > 1)
    for (const [file, body] of files) assert.equal(await readFile(file, 'utf8'), body)
    assert.equal(await readFile(join(home, 'archive.json'), 'utf8'), archive)
    index.remove(runtime, idOf('seed-4'))
    await index.seed(home)
    assert.equal(index.list({ pageSize: 100 }).data.length, 61)
  } finally { index.close() }
  const reopened = new SessionIndex(join(home, 'sessions.sqlite'))
  try {
    await reopened.seed(home)
    assert.equal(reopened.list({ pageSize: 100 }).data.length, 61)
  } finally { reopened.close() }
})

test('seed reads root metadata around oversized turns, handles escapes and validates malformed fields', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-metadata-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  const title = 'A \\"quoted\\" title { with braces } and \\ slashes'
  await writeFile(join(folder, 'header.json'), JSON.stringify({ version: 1, runtime, id: 'header', savedAt: 7,
    title, cwd: '/demo/header', turns: [{ text: 'x'.repeat(150_000), title: 'Do not use nested', cwd: '/wrong' }] }))
  await writeFile(join(folder, 'tail.json'), JSON.stringify({ version: 1, runtime, id: 'tail', savedAt: 8,
    turns: [{ text: 'x'.repeat(150_000), title: 'Do not use nested', cwd: '/wrong' }], title, cwd: '/demo/tail' }))
  await writeFile(join(folder, 'old.json'), JSON.stringify({ version: 1, runtime, id: 'old', savedAt: 9,
    turns: [{ title: 'Nested old title', cwd: '/wrong' }] }))
  await writeFile(join(folder, 'invalid-fields.json'), JSON.stringify({ version: 1, runtime, id: 'invalid-fields', savedAt: 10,
    title: 4, preview: {}, cwd: false, updatedAt: 'bad', turns: [] }))
  await writeFile(join(folder, 'mismatch.json'), JSON.stringify({ version: 1, runtime: 'other', id: 'mismatch', savedAt: 10, turns: [] }))
  await writeFile(join(folder, 'future.json'), JSON.stringify({ version: 2, runtime, id: 'future', savedAt: 10, turns: [] }))
  const index = new SessionIndex(':memory:')
  try {
    await index.seed(home)
    const rows = index.list().data
    assert.equal(rows.length, 4)
    assert.deepEqual(rows.filter((item) => item.id === 'header' || item.id === 'tail').map((item) => item.title), [title, title])
    assert.equal(rows.find((item) => item.id === 'header')?.cwd, '/demo/header')
    assert.equal(rows.find((item) => item.id === 'tail')?.cwd, '/demo/tail')
    assert.equal(rows.find((item) => item.id === 'old')?.title, null)
    assert.equal(rows.find((item) => item.id === 'old')?.cwd, '')
    assert.equal(rows.find((item) => item.id === 'invalid-fields')?.updatedAt, 10)
  } finally { index.close() }
})

test('title, archive and Team changes before seed reaches a transcript survive the upgrade and restart', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-pending-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  for (const id of ['renamed', 'archived', 'team', 'live']) await writeFile(join(folder, `${id}.json`),
    JSON.stringify({ version: 1, runtime, id, savedAt: 10, turns: [], title: 'Old title', cwd: '/demo/project' }))
  const file = join(home, 'sessions.sqlite')
  const first = new SessionIndex(file)
  first.setTitle(runtime, idOf('renamed'), 'Person renamed this')
  first.setArchived(runtime, idOf('archived'), true)
  first.setTeam(runtime, idOf('team'), 'team-one')
  first.setTitle(runtime, idOf('live'), 'Latest title')
  first.setArchived(runtime, idOf('live'), true)
  first.close()
  const index = new SessionIndex(file)
  try {
    index.upsert(row('live'))
    await index.seed(home)
    assert.deepEqual(index.list().data.map((item) => item.id), ['renamed'])
    assert.equal(index.list().data[0]?.title, 'Person renamed this')
    assert.deepEqual(index.list({ archived: 'only' }).data.map((item) => item.id), ['archived', 'live'])
    assert.equal(index.list({ archived: 'only' }).data.find((item) => item.id === 'live')?.title, 'Latest title')
  } finally { index.close() }
})


test('seed retains metadata between oversized turns and trailing insight', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-insight-'))
  const folder = join(home, 'transcripts', runtime)
  await mkdir(folder, { recursive: true })
  const body = JSON.stringify({ version: 1, runtime, id: 'insight', savedAt: 7,
    turns: [{ items: [{ text: 'x'.repeat(150_000), title: 'Nested title' }] }],
    title: 'Review \"quoted\" retries', cwd: '/demo/retries', createdAt: 2, updatedAt: 20,
    insight: [{ text: 'y'.repeat(150_000), cwd: '/wrong' }] })
  const file = join(folder, 'insight.json')
  await writeFile(file, body)
  const index = new SessionIndex(':memory:')
  try {
    await index.seed(home)
    const summary = index.list().data[0]!
    assert.equal(summary.title, 'Review \"quoted\" retries')
    assert.equal(summary.cwd, '/demo/retries')
    assert.equal(summary.createdAt, 2)
    assert.equal(summary.updatedAt, 20)
    assert.equal(await readFile(file, 'utf8'), body)
  } finally { index.close() }
})

test('runtime-scoped pages find older matches and exclude removed registrations', () => {
  const index = new SessionIndex(':memory:')
  try {
    for (let i = 0; i < 60; i++) index.upsert({ ...row(`other-${i}`, 100-i), runtime: 'other' as RuntimeId })
    index.upsert(row('match', 1))
    assert.deepEqual(index.list({ runtimes: [runtime] }).data.map(one => one.id), ['match'])
    assert.deepEqual(index.list({ runtimes: [] }).data, [])
  } finally { index.close() }
})

test('native and unknown archive seeds stay withheld until an indexed id is confirmed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-native-'))
  for (const agent of ['native', 'local', 'unknown']) {
    const folder = join(home, 'transcripts', agent)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'seed.json'), JSON.stringify({ version: 1, runtime: agent, id: 'seed',
      savedAt: 10, title: 'Synthetic seed', cwd: '/demo', turns: [] }))
  }
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  try {
    await index.seed(home, { archiveCapability: (id: RuntimeId) => id === 'native' ? true : id === 'local' ? false : undefined } as never)
    assert.deepEqual(index.list().data.map(row => row.runtime), ['local'])
    assert.deepEqual(index.list({ archived: 'only' }).data, [])
    index.confirmArchived('native' as RuntimeId, idOf('unindexed'), false)
    index.confirmArchived('native' as RuntimeId, idOf('seed'), true)
    assert.deepEqual(index.list({ archived: 'only' }).data.map(row => row.runtime), ['native'])
    assert.deepEqual(index.unresolvedArchive('unknown' as RuntimeId), ['seed'])
  } finally { index.close() }
})

test('schema v1 upgrade retains row state, tombstones, repo answers and seed completion', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hd-index-v1-'))
  const file = join(home, 'sessions.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE sessions(runtime TEXT, id TEXT, origin TEXT, title TEXT, preview TEXT, cwd TEXT, repo_root TEXT,
    created_at REAL, updated_at REAL, archived INTEGER NOT NULL DEFAULT 0, removed_at REAL, team_id TEXT, status TEXT, git TEXT, PRIMARY KEY(runtime,id));
    CREATE INDEX sessions_sidebar ON sessions(origin); CREATE INDEX sessions_page ON sessions(updated_at);
    CREATE INDEX sessions_repo ON sessions(repo_root); CREATE INDEX sessions_cwd ON sessions(cwd);
    CREATE TABLE repos(cwd TEXT PRIMARY KEY, repo_root TEXT, origin_url TEXT, worktree INTEGER, "exists" INTEGER, checked_at REAL);
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO sessions VALUES('fake','kept','desk','Retained title',NULL,'/demo',NULL,1,2,1,NULL,NULL,'{"type":"idle"}',NULL);
    INSERT INTO sessions VALUES('fake','removed','desk',NULL,NULL,'/demo',NULL,1,2,0,3,NULL,'{"type":"idle"}',NULL);
    INSERT INTO repos VALUES('/demo','/demo',NULL,0,1,4);
    INSERT INTO meta VALUES('seed:transcripts:v1','1'); PRAGMA user_version=1;`)
  db.close()
  const index = new SessionIndex(file)
  try {
    await index.seed(home)
    assert.deepEqual(index.list().data, [])
    assert.equal(index.list({ archived: 'only' }).data[0]?.title, 'Retained title')
    assert.deepEqual(index.repo('/demo'), { repo: { root: '/demo', worktree: false }, exists: true, checkedAt: 4 })
    index.confirmArchived(runtime, idOf('removed'), false)
    assert.deepEqual(index.list().data, [])
  } finally { index.close() }
})

test('import consumes pending archive marks without discarding pending names or Team membership', () => {
  const index = new SessionIndex(':memory:')
  try {
    for (const archived of [true, false]) {
      const summary = row(`pending-${archived}`)
      index.setTitle(runtime, summary.id, 'Person chose this name')
      index.setTeam(runtime, summary.id, 'synthetic-team')
      index.setArchived(runtime, summary.id, archived)
      index.importPage([summary], () => null)
      assert.equal(index.history().data.find(row => row.id === summary.id)?.archived, archived)
      index.setArchived(runtime, summary.id, !archived)
      index.upsert({ ...summary, updatedAt: 20 })
      const imported = index.history().data.find(row => row.id === summary.id)!
      assert.equal(imported.archived, !archived, 'a later ordinary write must not replay the consumed mark')
      assert.equal(imported.title, 'Person chose this name', 'import must retain pending names')
      index.promote(runtime, summary.id)
      assert.ok(!index.list().data.some(row => row.id === summary.id), 'pending Team membership stays out of loose sidebar rows')
      assert.equal(index.teamMembers('synthetic-team').length, 1, 'pending Team membership survives import')
      index.setTeam(runtime, summary.id, null)
      assert.equal(index.list({ archived: !archived ? 'only' : 'exclude' }).data[0]?.id, summary.id)
    }
  } finally { index.close() }
})

test('ordinary writes preserve origin; promotion alone adopts an imported conversation', async () => {
  const changes: SessionSummary[][] = []
  const index = new SessionIndex(':memory:', ({ upserted }) => changes.push([...upserted]))
  try {
    index.upsert(row('preview'), { origin: 'imported' })
    index.upsert(row('preview', 20))
    assert.deepEqual(index.list().data, [], 'a read or event must not adopt a preview')
    index.upsert(row('desk'))
    index.upsert(row('desk', 20), { origin: 'imported' })
    assert.deepEqual(index.list().data.map(row => row.id), ['desk'], 'an existing desk row keeps its origin')
  } finally { index.close() }
})

test('browser partition lookup caches identities while rechecking membership and tracking later sessions', () => {
  const index = new SessionIndex(':memory:')
  try {
    const first = row('first')
    index.upsert(first)
    const name = browserProfileStorageName(sessionBrowserProfile(first.runtime, first.id))
    assert.deepEqual(index.browserProfileOwner(name), { runtime, id: first.id })
    const later = row('later')
    index.upsert(later)
    assert.deepEqual(index.browserProfileOwner(browserProfileStorageName(sessionBrowserProfile(runtime, later.id))), { runtime, id: later.id })
    index.remove(runtime, first.id)
    assert.equal(index.browserProfileOwner(name), null, 'a cached identity cannot admit a removed session')
    assert.equal(index.browserProfileOwner(`session-${'a'.repeat(64)}`), null)
  } finally { index.close() }
})


test('host pins retain their order and migrate renderer pins only once', async () => {
  const index = new SessionIndex(':memory:')
  try {
    index.upsert(row('one')); index.upsert(row('two'))
    index.migratePins(['fake:two', 'fake:one'])
    assert.deepEqual(index.pins(), ['fake:two', 'fake:one'])
    assert.equal(index.get(runtime, idOf('two'))?.pinned, true)
    index.setPinned(runtime, idOf('two'), false)
    index.migratePins(['fake:two'])
    assert.deepEqual(index.pins(), ['fake:one'])
    index.setPinned(runtime, idOf('two'), true)
    assert.deepEqual(index.pins(), ['fake:one', 'fake:two'])
    index.upsert(row('two', 20))
    assert.equal(index.list().data[0]?.pinned, true)
    assert.equal(index.get(runtime, idOf('two'))?.updatedAt, 20)
  } finally { index.close() }
})


test('opening and completing a session publish unread facts; only the turn moves it on, and the runtime\'s own time stays', async () => {
  const changed: any[] = []
  const index = new SessionIndex(':memory:', change => changed.push(change))
  try {
    index.upsert(row('one', 10))
    index.completed(runtime, idOf('one'), 20, 'first')
    await tick()
    assert.equal(index.get(runtime, idOf('one'))?.lastCompletedAt, 20)
    index.opened(runtime, idOf('one'))
    await tick()
    const latest = changed.at(-1).upserted[0]
    assert.ok(latest.lastOpenedAt >= latest.lastCompletedAt)
    assert.equal(latest.updatedAt, 20, 'dated by its last turn, not by the open')
    assert.equal(index.get(runtime, idOf('one'))?.updatedAt, 10)
    index.completed(runtime, idOf('one'), latest.lastOpenedAt + 100, 'first')
    assert.equal(index.get(runtime, idOf('one'))?.lastCompletedAt, 20, 'a duplicate completion never restores unread')
    index.completed(runtime, idOf('one'), latest.lastOpenedAt, 'second')
    assert.ok(index.get(runtime, idOf('one'))!.lastCompletedAt! > latest.lastOpenedAt, 'same-clock-tick completion follows the open')
    assert.equal(index.get(runtime, idOf('one'))?.updatedAt, 10)
  } finally { index.close() }
})

test('marking a conversation unread stores an open time below its last finished turn, and opening clears it', async () => {
  const changed: any[] = []
  const index = new SessionIndex(':memory:', change => changed.push(change))
  try {
    index.upsert(row('one', 10))
    index.upsert(row('fresh', 10))
    index.completed(runtime, idOf('one'), 20, 'first')
    index.opened(runtime, idOf('one'))
    await tick()
    changed.length = 0
    index.markUnread(runtime, idOf('one'))
    await tick()
    const marked = index.get(runtime, idOf('one'))!
    assert.equal(marked.lastOpenedAt, marked.lastCompletedAt! - 1)
    assert.equal(marked.updatedAt, 10, 'the mark never touches activity')
    assert.equal(changed.at(-1).upserted[0].lastOpenedAt, marked.lastOpenedAt, 'the summary goes out')
    index.markUnread(runtime, idOf('one'))
    assert.equal(index.get(runtime, idOf('one'))!.lastOpenedAt, marked.lastOpenedAt, 'marking twice changes nothing')
    index.opened(runtime, idOf('one'))
    const cleared = index.get(runtime, idOf('one'))!
    assert.ok(cleared.lastOpenedAt! >= cleared.lastCompletedAt!)
    assert.throws(() => index.markUnread(runtime, idOf('fresh')), /no finished turn/i)
    assert.throws(() => index.markUnread(runtime, idOf('missing')), /not found|unknown/i)
    assert.equal(index.get(runtime, idOf('missing')), null, 'nothing is written for an unknown conversation')
    index.upsert(row('gone', 10)); index.completed(runtime, idOf('gone'), 20, 't'); index.remove(runtime, idOf('gone'))
    assert.throws(() => index.markUnread(runtime, idOf('gone')), /not found/i)
  } finally { index.close() }
})

test('the sidebar lists, pages, finds and publishes by the later of the runtime\'s time and the last turn the desk saw end', async () => {
  const changed: any[] = []
  const index = new SessionIndex(':memory:', change => changed.push(change))
  try {
    for (const [id, at] of [['a', 20], ['b', 30], ['c', 10], ['d', 25]] as const) index.upsert(row(id, at), { origin: 'desk', archived: false })
    // Opened long ago, gone on with now: its agent still gives the time it was opened.
    index.completed(runtime, idOf('a'), 50, 'turn-a')
    await tick()
    assert.deepEqual(changed.at(-1).upserted.map((one: SessionSummary) => [one.id, one.updatedAt]).find(([id]: [string]) => id === 'a'), ['a', 50], 'a window is told the same')
    assert.equal(index.get(runtime, idOf('a'))?.updatedAt, 20, 'the runtime\'s own time is left alone')
    const first = index.list({ pageSize: 2 })
    assert.deepEqual(first.data.map(one => [one.id, one.updatedAt]), [['a', 50], ['b', 30]])
    const second = index.list({ pageSize: 2, cursor: first.nextCursor! })
    assert.deepEqual(second.data.map(one => one.id), ['d', 'c'], 'none skipped and none twice')
    assert.equal(second.nextCursor, null)
    assert.deepEqual(index.named('Conversation', [runtime], 3).data.map(one => one.id), ['a', 'b', 'd'])
    index.opened(runtime, idOf('c'))
    assert.deepEqual(index.list().data.map(one => one.id), ['a', 'b', 'd', 'c'], 'reading one does not move it')
  } finally { index.close() }
})

test('the phone lists by the later of the runtime\'s time and the last turn the desk saw end, and pages that way', () => {
  const index = new SessionIndex(':memory:')
  try {
    // The runtime's own times put b before a before c; a's last turn ended on the desk after all of them (#2747).
    for (const [id, at] of [['a', 20], ['b', 30], ['c', 10]] as const) index.upsert(row(id, at), { origin: 'desk' })
    index.completed(runtime, idOf('a'), 50, 'turn-a')
    assert.equal(index.get(runtime, idOf('a'))?.updatedAt, 20, 'the runtime\'s own time is left alone')
    const first = index.phoneList({ archived: false, pageSize: 2 })
    assert.deepEqual(first.rows.map(one => one.summary.id), ['a', 'b'])
    assert.ok(first.nextCursor)
    const second = index.phoneList({ archived: false, pageSize: 2, cursor: first.nextCursor })
    assert.deepEqual(second.rows.map(one => one.summary.id), ['c'], 'the next page starts after the last row by activity, skipping none and repeating none')
    assert.equal(second.nextCursor, null)
    assert.equal(index.touchedSince(40), 1, 'a conversation worked since then counts as touched')
    assert.equal(index.touchedSince(25), 2)
    // A turn ending again moves it on; a replay of the same turn does not.
    index.completed(runtime, idOf('c'), 60, 'turn-c')
    index.completed(runtime, idOf('a'), 70, 'turn-a')
    assert.deepEqual(index.phoneList({ archived: false, pageSize: 5 }).rows.map(one => one.summary.id), ['c', 'a', 'b'])
  } finally { index.close() }
})

test('pin migration accepts the window\'s NUL-separated legacy keys as well as runtime:id', () => {
  const index = new SessionIndex(':memory:')
  try {
    index.upsert(row('one')); index.upsert(row('two')); index.upsert(row('three:part'))
    index.migratePins(['fake\u0000two', 'fake:one', 'fake\u0000three:part', '\u0000two', 'fake\u0000'])
    assert.deepEqual(index.pins(), ['fake:two', 'fake:one', 'fake:three:part'])
  } finally { index.close() }
})

test('pin migration ignores missing and removed sessions and removing imports drops their pins', () => {
  const index = new SessionIndex(':memory:')
  try {
    index.upsert(row('kept'))
    index.upsert(row('removed')); index.remove(runtime, idOf('removed'))
    index.upsert(row('imported'), { origin: 'imported' })
    index.migratePins(['fake:missing', 'fake:removed', 'fake:kept', 'fake:imported'])
    assert.deepEqual(index.pins(), ['fake:kept', 'fake:imported'])
    index.removeImported(runtime)
    assert.deepEqual(index.pins(), ['fake:kept'])
  } finally { index.close() }
})

test('two-pass pin migration reserves legacy order while respecting later pin edits', () => {
  const index = new SessionIndex(':memory:')
  try {
    for (const id of ['existing', 'repin', 'unpin', 'new']) index.upsert(row(id))
    const pending = index.migratePins(['fake:late', 'fake:existing', 'fake:repin', 'fake:unpin', 'fake:late2'], false)
    index.setPinned(runtime, idOf('unpin'), false)
    index.setPinned(runtime, idOf('repin'), false)
    index.setPinned(runtime, idOf('new'), true)
    index.setPinned(runtime, idOf('repin'), true)
    index.upsert(row('late')); index.upsert(row('late2'))
    index.migratePins(pending)
    assert.deepEqual(index.pins(), ['fake:late', 'fake:existing', 'fake:late2', 'fake:new', 'fake:repin'])
  } finally { index.close() }
})

test('interrupted pin migration resumes reserved order without replaying edits', () => {
  const file = join(tempDir('hd-pin-resume-'), 'sessions.sqlite')
  let index = new SessionIndex(file)
  try {
    for (const id of ['existing', 'repin', 'unpin', 'new']) index.upsert(row(id))
    index.migratePins(['fake\u0000late', 'fake:existing', 'fake:repin', 'fake:unpin', 'fake:pending-unpin', 'fake:pending-repin'], false)
    index.setPinned(runtime, idOf('unpin'), false)
    index.setPinned(runtime, idOf('repin'), false)
    index.setPinned(runtime, idOf('new'), true)
    index.setPinned(runtime, idOf('repin'), true)
    index.setPinned(runtime, idOf('pending-unpin'), false)
    index.setPinned(runtime, idOf('pending-repin'), true)
    index.close()
    index = new SessionIndex(file)
    const pending = index.migratePins(['fake:unpin', 'fake:pending-unpin'], false)
    index.upsert(row('late')); index.upsert(row('pending-unpin')); index.upsert(row('pending-repin'))
    index.migratePins(pending)
    assert.deepEqual(index.pins(), ['fake:late', 'fake:existing', 'fake:new', 'fake:repin', 'fake:pending-repin'])
  } finally { index.close() }
})

test('pin migration and reservation changes roll back with failed pin writes', () => {
  const file = join(tempDir('hd-pin-atomic-'), 'sessions.sqlite')
  let index = new SessionIndex(file)
  try {
    index.upsert(row('one')); index.upsert(row('two'))
    const db = new DatabaseSync(file)
    try {
      db.exec("CREATE TRIGGER fail_pin BEFORE INSERT ON session_pins WHEN NEW.id='two' BEGIN SELECT RAISE(ABORT,'scripted pin failure'); END")
      assert.throws(() => index.migratePins(['fake:one', 'fake:two', 'fake:late'], false), /scripted pin failure/)
      assert.deepEqual(index.pins(), [])
      assert.equal(db.prepare("SELECT value FROM meta WHERE key='session-pins:plan:v1'").get(), undefined)
      db.exec('DROP TRIGGER fail_pin')
      index.migratePins(['fake:late', 'fake:one'], false)
      db.exec("CREATE TRIGGER fail_pin BEFORE INSERT ON session_pins WHEN NEW.id='late' BEGIN SELECT RAISE(ABORT,'scripted pin failure'); END")
      assert.throws(() => index.setPinned(runtime, idOf('late'), true), /scripted pin failure/)
      db.exec('DROP TRIGGER fail_pin')
    } finally { db.close() }
    index.close()
    index = new SessionIndex(file)
    const pending = index.migratePins([], false)
    index.upsert(row('late'))
    index.migratePins(pending)
    assert.deepEqual(index.pins(), ['fake:late', 'fake:one'])
  } finally { index.close() }
})

test('resumed migration immediately pins rows discovered by a partial seed', () => {
  const file = join(tempDir('hd-pin-partial-seed-'), 'sessions.sqlite')
  let index = new SessionIndex(file)
  try {
    index.upsert(row('existing'))
    index.migratePins(['fake:early', 'fake:existing', 'fake:later'], false)
    index.upsert(row('early'))
    index.close()
    index = new SessionIndex(file)
    const pending = index.migratePins([], false)
    assert.deepEqual(index.pins(), ['fake:early', 'fake:existing'])
    index.setPinned(runtime, idOf('early'), false)
    index.upsert(row('later'))
    index.migratePins(pending)
    assert.deepEqual(index.pins(), ['fake:existing', 'fake:later'])
  } finally { index.close() }
})

test('cold stopped counts use only the latest retained status of own touched chats', () => {
  const file = join(tempDir('hd-index-cold-stop-'), 'sessions.sqlite')
  const index = new SessionIndex(file), db = new DatabaseSync(file)
  try {
    for (const name of ['stopped', 'resumed', 'live', 'old', 'unknown', 'broken', 'archived', 'team', 'removed'])
      index.upsert(row(name, name === 'old' ? 49 : 100), { archived: name === 'archived', ...(name === 'team' ? { teamId: 'team' } : {}) })
    index.remove(runtime, idOf('removed'))
    const put = db.prepare("INSERT INTO turns(runtime,id,turn_id,seq,payload,fingerprint) VALUES(?,?,?,?,?,'synthetic')")
    const turn = (id: string, seq: number, payload: string) => put.run(runtime, id, `t${seq}`, seq, payload)
    for (const id of ['stopped', 'resumed', 'live', 'old', 'archived', 'team', 'removed'])
      turn(id, 1, JSON.stringify({ turn: { status: 'interrupted' } }))
    turn('resumed', 2, JSON.stringify({ turn: { status: 'completed' } }))
    turn('broken', 1, '{invalid')
    assert.equal(index.coldStoppedSince(50, [{ runtime, id: idOf('live') }]), 1)
    assert.equal(index.coldStoppedSince(101, []), 0)
    assert.equal(index.coldStoppedSince(0, []), 3, 'an older stop is included only in a wider window')
  } finally { db.close(); index.close() }
})


test('history filters include a removed managed worktree and a direct recorded root before a cache refresh', async () => {
  const file = join(tempDir('hd-history-folders-'), 'history.sqlite')
  const index = new SessionIndex(file)
  try {
    const direct = row('direct'), tree = row('tree', 5, '/work/widgets/.worktrees/pr/package')
    index.upsert(direct, { origin: 'imported' }); index.upsert(tree, { origin: 'imported' })
    index.rememberWorktree({ runtime, id: tree.id, state: 'removed', root: '/work/widgets', path: '/work/widgets/.worktrees/pr', branch: 'feature/pr' })
    const persistent = new DatabaseSync(file)
    try { persistent.prepare('UPDATE sessions SET repo_root=? WHERE runtime=? AND id=?').run('/recorded', runtime, direct.id) }
    finally { persistent.close() }
    assert.deepEqual(index.history({ repoRoot: '/work/widgets' }).data.map(entry => entry.id), [tree.id])
    assert.deepEqual(index.history({ repoRoot: '/recorded' }).data.map(entry => entry.id), [direct.id])
  } finally { index.close() }
})

test('simulator claims survive restart, reject competing claims, and release on archive and deletion', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'hd-claims-')), 'sessions.sqlite')
  let index = new SessionIndex(file)
  const a = row('a'), b = row('b')
  index.upsert(a)
  index.upsert(b)
  const device = { udid: '00000000-0000-0000-0000-000000000001', name: 'Small' }
  const claims = (id: SessionId) => index.simulators(runtime, id)
  claims(a.id).hold(device)
  claims(a.id).hold(device)
  assert.deepEqual(index.get(runtime, a.id)?.simulator, { ...device, managed: false, count: 1 })
  index.close()
  index = new SessionIndex(file)
  try {
    assert.deepEqual(claims(a.id).held(), [device.udid])
    assert.throws(() => claims(b.id).hold(device), /another conversation/)
    index.setArchived(runtime, a.id, true)
    assert.deepEqual(claims(a.id).held(), [])
    assert.throws(() => claims(a.id).hold(device), /closed/)
    claims(b.id).hold(device)
    index.deleted(runtime, b.id)
    assert.deepEqual(claims(b.id).held(), [])
  } finally { index.close() }
})

test('what a person answered is kept with its conversation over a restart, and goes when the conversation is deleted', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'hd-answers-')), 'sessions.sqlite')
  let index = new SessionIndex(file)
  const a = row('a'), b = row('b')
  const answer = (at: number) => ({ itemId: `call-${at}`, requestedAt: at, decidedAt: at + 1, asked: [{ question: 'Which color?', answer: 'You chose: Blue' }] })
  index.upsert(a)
  index.upsert(b)
  index.addAnswer(runtime, a.id, answer(1))
  index.addAnswer(runtime, a.id, answer(2))
  index.close()
  index = new SessionIndex(file)
  try {
    assert.deepEqual(index.answers(runtime, a.id), [answer(1), answer(2)])
    assert.deepEqual(index.answers(runtime, b.id), [])
    for (let at = 3; at < 120; at++) index.addAnswer(runtime, a.id, answer(at))
    assert.equal(index.answers(runtime, a.id).length, 100)
    assert.equal(index.answers(runtime, a.id).at(-1)?.requestedAt, 119)
    index.deleted(runtime, a.id)
    assert.deepEqual(index.answers(runtime, a.id), [])
  } finally { index.close() }
})

test('only a person-approved transfer can displace an active simulator owner', async () => {
  const index = new SessionIndex(':memory:')
  const a = row('a'), b = row('b')
  const d = { udid: '00000000-0000-0000-0000-000000000002', name: 'Phone' }
  try {
    index.upsert(a)
    index.upsert(b)
    const first = index.simulators(runtime, a.id)
    first.hold(d)
    await assert.rejects(index.simulators(runtime, b.id, async () => false).request(d), /another conversation/)
    assert.deepEqual(first.held(), [d.udid])
    await index.simulators(runtime, b.id, async () => true).request(d)
    assert.deepEqual(first.held(), [])
    assert.deepEqual(index.simulators(runtime, b.id).held(), [d.udid])
  } finally { index.close() }
})

test('a late approval cannot transfer a simulator after its invocation expires', async () => {
  const index = new SessionIndex(':memory:')
  const a = row('a'), b = row('b')
  const d = { udid: '00000000-0000-0000-0000-000000000003', name: 'Phone' }
  const controller = new AbortController()
  try {
    index.upsert(a)
    index.upsert(b)
    const first = index.simulators(runtime, a.id)
    first.hold(d)
    const second = index.simulators(runtime, b.id, async () => { controller.abort(); return true })
    await assert.rejects(second.request(d, controller.signal), /abort/i)
    assert.deepEqual(first.held(), [d.udid])
  } finally { index.close() }
})

test('creation records outlive claims, protect deletion during a hold and survive failed removal', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'hd-managed-')), 'sessions.sqlite')
  let index = new SessionIndex(file)
  const a = row('a'), b = row('b')
  const phone = { name: 'HarnessDesk iPhone 1', udid: '00000000-0000-0000-0000-000000000001' }
  const other = { ...phone, udid: '00000000-0000-0000-0000-000000000002' }
  index.upsert(a)
  index.upsert(b)
  const claims = index.simulators(runtime, a.id)
  claims.hold(other)
  claims.recordCreated(phone.udid)
  claims.hold(phone)
  assert.deepEqual(index.get(runtime, a.id)?.simulator, { ...phone, managed: true, count: 2 })
  index.close()
  index = new SessionIndex(file)
  try {
    const next = index.simulators(runtime, b.id)
    assert.equal(next.created(phone.udid), true)
    assert.equal(next.created(other.udid), false)
    let calls = 0
    const remove = async () => { calls++ }
    await assert.rejects(index.removeSimulator(phone.udid, remove), /reserved/i)
    index.setArchived(runtime, a.id, true)
    await assert.rejects(index.removeSimulator(other.udid, remove), /created/i)
    assert.equal(calls, 0)
    await assert.rejects(index.removeSimulator(phone.udid, async () => {
      assert.throws(() => next.hold(phone), /remov/i)
      await assert.rejects(index.removeSimulator(phone.udid, remove), /remov/i)
      throw new Error('simctl failed')
    }), /simctl failed/)
    assert.equal(next.created(phone.udid), true)
    next.hold(phone)
    index.deleted(runtime, b.id)
    await index.removeSimulator(phone.udid, remove)
    assert.equal(calls, 1)
    assert.equal(next.created(phone.udid), false)
  } finally { index.close() }
})

test('the last chat sender survives reopening and a desktop message replaces a phone message', t => {
  const file = join(tempDir('hd-chat-push-'), 'sessions.sqlite')
  const saved = row('chat')
  let index = new SessionIndex(file)
  t.after(() => index.close())
  index.upsert(saved, { origin: 'desk', archived: false })
  const note = (from: 'phone' | 'desktop') => index.noteChatSender(runtime, saved.id, from)
  const source = () => index.chatSender(runtime, saved.id)
  const restart = () => { index.close(); index = new SessionIndex(file) }
  assert.equal(source(), null)
  note('phone')
  restart()
  assert.equal(source(), 'phone')
  note('desktop')
  restart()
  assert.equal(source(), 'desktop')
})
