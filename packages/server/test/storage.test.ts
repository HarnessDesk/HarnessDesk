import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, chmod, readFile, mkdtemp, realpath, rm, writeFile, mkdir, symlink, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { Logger } from '../src/log.js'
import { Worktrees } from '../src/worktree.js'
import { SessionIndex } from '../src/session-index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

if (process.platform === 'darwin') {
  const binary = execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  process.env.PATH = `${dirname(binary)}${delimiter}${process.env.PATH ?? ''}`
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' },
}).trim()
const exists = (path: string) => access(path).then(() => true, () => false)
const call = async <T>(host: Host, method: string, params: unknown = {}): Promise<T> => await host.call(method as never, params as never) as T
interface Candidate { path: string; clean: boolean; changes: { ignoredCount: number }; bytes: number }
interface Preview { candidates: Candidate[]; kept?: { title: string | null; path: string; reason: string }[]; inventoryToken: string; cleanBytes: number }
interface Result { removed: number; kept: number; freedBytes: number; refused: { path: string; reason: string }[] }
const days = 24 * 60 * 60 * 1000
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-storage-')))
  const repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'tracked.txt'), 'original\n')
  await writeFile(join(repo, '.gitignore'), '.env\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic initial commit')
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  const runtime = new FakeRuntime(); host.register(runtime); await host.start()
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  t.after(async () => { db.close(); await host.dispose(); await rm(root, { recursive: true, force: true }) })
  const worktrees = new Worktrees(home)
  const create = async (name: string, age = 100) => {
    const tree = await worktrees.create(repo, { name })
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: tree.path } })
    await host.call('session/close', { runtime: runtime.info.id, sessionId: session.id })
    await call(host, 'storage/kept')
    db.prepare('UPDATE sessions SET title=?,updated_at=? WHERE runtime=? AND id=?').run(name, Date.now() - age * days, runtime.info.id, session.id)
    return { tree, session, pointer: { runtime: runtime.info.id, sessionId: session.id } }
  }
  const preview = (exclude: unknown[] = [], olderThanDays = 30) => call<Preview>(host, 'storage/cleanupPreview', { olderThanDays, exclude })
  const cleanup = (p: Preview, includeDirty = false, exclude: unknown[] = [], olderThanDays = 30) => call<Result>(host, 'storage/cleanup', { olderThanDays, exclude, includeDirty, inventoryToken: p.inventoryToken })
  return { repo, home, host, runtime, db, create, preview, cleanup }
}

test('Storage selects inactive normal, archived, removed and deleted owners; excludes live, pinned and young owners', async t => {
  const { create, preview, host, db, runtime } = await fixture(t)
  const normal = await create('Normal'), archived = await create('Archived'), removed = await create('Removed'), deleted = await create('Deleted')
  db.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(archived.session.id)
  db.prepare('UPDATE sessions SET removed_at=? WHERE id=?').run(Date.now(), removed.session.id)
  db.prepare('DELETE FROM sessions WHERE id=?').run(deleted.session.id)
  await create('Young', 20)
  const pinned = await create('Pinned'), live = await create('Live')
  await host.call('session/resume', live.pointer)
  const p = await preview([pinned.pointer])
  assert.deepEqual(p.candidates.map(c => c.path).sort(), [normal, archived, removed, deleted].map(c => c.tree.path).sort())
  const shared = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: normal.tree.path } })
  assert.equal((await preview()).candidates.some(c => c.path === normal.tree.path), false)
  await host.call('session/close', { runtime: runtime.info.id, sessionId: shared.id })
  db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(Date.now(), shared.id)
  assert.equal((await preview()).candidates.some(c => c.path === normal.tree.path), false, 'young shared owner blocks cleanup')
})

test('clean cleanup keeps branches and conversations, records removal and recreates the checkout on reopen', async t => {
  const { create, preview, cleanup, host, db, repo } = await fixture(t)
  const { tree, pointer } = await create('Clean')
  const result = await cleanup(await preview())
  assert.equal(result.removed, 1); assert.ok(result.freedBytes > 0)
  assert.equal(await exists(tree.path), false)
  assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  assert.equal(db.prepare('SELECT worktree_state FROM sessions WHERE id=?').get(pointer.sessionId)?.worktree_state, 'removed')
  await host.call('session/resume', pointer)
  assert.equal(await exists(tree.path), true)
  assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
})

test('a settled room Seat with no live handle stays through renderer exclusions at preview and confirmation', async t => {
  const { create, preview, cleanup, host } = await fixture(t)
  const shown = await create('Shown Seat'), other = await create('Inactive task')
  const record = host.registry.get(shown.pointer.runtime, shown.pointer.sessionId)
  assert.ok(record, 'the host retains the settled conversation')
  assert.equal(record.live, null)
  assert.equal((await preview()).candidates.some(row => row.path === shown.tree.path), true, 'a released handle alone cannot protect a displayed transcript')
  assert.deepEqual((await preview([shown.pointer])).candidates.map(row => row.path), [other.tree.path])
  const beforeOpening = await preview()
  const result = await cleanup(beforeOpening, false, [shown.pointer])
  assert.equal(result.removed, 1)
  assert.equal(await exists(shown.tree.path), true, 'a tile opened during review is kept')
  assert.equal(await exists(other.tree.path), false)
})

test('ignored content needs confirmation and an unchanged inventory; clean trees becoming dirty stay', async t => {
  const { create, preview, cleanup } = await fixture(t)
  const dirty = await create('Ignored'), clean = await create('Clean')
  await writeFile(join(dirty.tree.path, '.env'), 'synthetic value')
  const p = await preview()
  assert.equal(p.candidates.find(c => c.path === dirty.tree.path)?.clean, false)
  assert.equal(p.candidates.find(c => c.path === dirty.tree.path)?.changes.ignoredCount, 1)
  await writeFile(join(clean.tree.path, 'new.txt'), 'new work')
  const first = await cleanup(p)
  assert.equal(first.removed, 0); assert.equal(first.kept, 2)
  assert.equal(await exists(dirty.tree.path), true)
  const shown = await preview()
  await writeFile(join(dirty.tree.path, 'another.txt'), 'new inventory')
  const changed = await cleanup(shown, true)
  assert.equal(changed.removed, 1)
  assert.match(changed.refused.find(r => r.path === dirty.tree.path)?.reason ?? '', /changed since you looked/)
  const confirmed = await cleanup(await preview(), true)
  assert.equal(confirmed.removed, 1)
})

test('reopened candidates are skipped and one removal failure leaves other worktrees removable', async t => {
  const { create, preview, cleanup, host } = await fixture(t)
  const locked = await create('Locked'), clean = await create('Other'), reopened = await create('Reopened')
  const p = await preview()
  git(locked.tree.path, 'worktree', 'lock', locked.tree.path)
  await host.call('session/resume', reopened.pointer)
  const result = await cleanup(p)
  assert.equal(result.removed, 1); assert.equal(result.refused.length, 1)
  assert.equal(result.refused[0]?.path, locked.tree.path)
  assert.equal(await exists(locked.tree.path), true)
  assert.equal(await exists(reopened.tree.path), true)
  assert.equal(await exists(clean.tree.path), false)
})

test('storage usage returns computing immediately then emits measured database, snapshot, cache and checkout sizes', async t => {
  const { create, host, home, db } = await fixture(t)
  await create('Sized')
  await writeFile(join(home, 'sessions-2026-10-08.sqlite'), 'snapshot')
  db.prepare("INSERT INTO sessions(runtime,id,origin,cwd,created_at,updated_at,body,body_bytes) VALUES('alpha','cached','imported','',0,0,'cached',123)").run()
  const event = new Promise<{ worktrees: { computing: boolean; bytes: number; count: number }; database: { bytes: number }; snapshots: { bytes: number; count: number }; cachedPreviews: { count: number; bytes: number } }>(resolve => {
    const off = host.addBroadcaster(n => { const { method, params } = n as unknown as { method: string; params: Awaited<typeof event> }; if (method === 'storage/usageChanged' && !params.worktrees.computing) { off(); resolve(params) } })
  })
  const initial = await call<{ worktrees: { computing: boolean } }>(host, 'storage/usage')
  assert.equal(initial.worktrees.computing, true)
  const measured = await event
  assert.equal(measured.worktrees.computing, false); assert.equal(measured.worktrees.count, 1); assert.ok(measured.worktrees.bytes > 0)
  assert.ok(measured.database.bytes > 0); assert.ok(measured.snapshots.count >= 1); assert.ok(measured.snapshots.bytes >= 8)
  assert.deepEqual(measured.cachedPreviews, { count: 1, bytes: 123 })
})

test('age choices use 30, 60 and 90 days, candidates are ordered by path and a shared checkout is counted once', async t => {
  const { create, preview, host, runtime, db } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const a = await create('Forty', 40), b = await create('Seventy', 70), c = await create('Hundred', 100)
    const read = SessionIndex.prototype.storageWorktrees
    let inventory: ReturnType<typeof read> | undefined
    t.mock.method(SessionIndex.prototype, 'storageWorktrees', function (this: SessionIndex) {
      inventory ??= [...read.call(this)].sort((a, b) => a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
      return inventory
    })
    const expected = { 30: [a.tree.path, c.tree.path, b.tree.path], 60: [c.tree.path, b.tree.path], 90: [c.tree.path] }
    const activity = () => db.prepare('SELECT runtime,id,updated_at FROM sessions ORDER BY runtime,id').all()
    const before = activity()
    for (const order of [[30, 60, 90], [30, 90, 60], [60, 30, 90], [60, 90, 30], [90, 30, 60], [90, 60, 30]] as const) {
      for (const age of order) {
        assert.deepEqual((await preview([], age)).candidates.map(row => row.path), expected[age], `age ${age}, order ${order}`)
        assert.deepEqual(activity(), before, 'a preview does not change conversation activity')
      }
    }
    const shared = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: a.tree.path } })
    await host.call('session/close', { runtime: runtime.info.id, sessionId: shared.id })
    await call(host, 'storage/kept')
    db.prepare('UPDATE sessions SET updated_at=? WHERE id=?').run(Date.now() - 100 * days, shared.id)
    inventory = undefined
    assert.deepEqual((await preview()).candidates.map(row => row.path), [a.tree.path, c.tree.path, b.tree.path])
  } finally { t.mock.timers.reset() }
})

test('deferred close observations cannot make a 40-day-old conversation eligible at 90 days', async t => {
  const { create, preview, db } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const forty = await create('Forty', 40), hundred = await create('Hundred', 100)
    const activity = () => db.prepare('SELECT runtime,id,updated_at FROM sessions ORDER BY runtime,id').all()
    const before = activity()
    assert.deepEqual((await preview([], 30)).candidates.map(row => row.path), [forty.tree.path, hundred.tree.path])
    assert.deepEqual((await preview([], 60)).candidates.map(row => row.path), [hundred.tree.path])
    // Closing emits a metadata observation with updatedAt=0; force its settle
    // window between previews instead of relying on the machine's Git speed.
    t.mock.timers.tick(800)
    assert.deepEqual((await preview([], 90)).candidates.map(row => row.path), [hundred.tree.path])
    assert.deepEqual(activity(), before, 'a settled older observation cannot erase last activity')
  } finally { t.mock.timers.reset() }
})

test('kept worktrees are ordered by path, with every conversation that used one, also where the folder is gone', async t => {
  const { create, host, runtime, db } = await fixture(t)
  const a = await create('Apple'), z = await create('Zebra')
  const shared = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: a.tree.path } })
  await host.call('session/close', { runtime: runtime.info.id, sessionId: shared.id })
  await call(host, 'storage/kept')
  db.prepare("UPDATE session_worktrees SET state='kept'").run()
  db.prepare('UPDATE sessions SET removed_at=?').run(Date.now())
  const read = SessionIndex.prototype.storageWorktrees
  t.mock.method(SessionIndex.prototype, 'storageWorktrees', function (this: SessionIndex) {
    return [...read.call(this)].sort((a, b) => a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
  })
  await rm(z.tree.path, { recursive: true })
  const kept = await call<import('@harnessdesk/protocol').StorageKeptWorktree[]>(host, 'storage/kept')
  assert.deepEqual(kept.map(row => row.path), [a.tree.path, a.tree.path, z.tree.path])
  assert.deepEqual(kept.map(row => row.sessionId).sort(), [a.session.id, shared.id, z.session.id].sort())
})

test('cleanup refusals are ordered by path with reversed inventory input', async t => {
  const { create, preview, cleanup, db } = await fixture(t)
  const a = await create('Apple'), z = await create('Zebra')
  const read = SessionIndex.prototype.storageWorktrees
  t.mock.method(SessionIndex.prototype, 'storageWorktrees', function (this: SessionIndex) {
    return [...read.call(this)].sort((a, b) => a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
  })
  const shown = await preview()
  git(a.tree.path, 'worktree', 'lock', a.tree.path)
  git(z.tree.path, 'worktree', 'lock', z.tree.path)
  const result = await cleanup(shown)
  assert.equal(result.removed, 0)
  assert.equal(result.kept, 2)
  assert.deepEqual(result.refused.map(row => row.path), [a.tree.path, z.tree.path])
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM session_worktrees WHERE state='present'").get()?.count, 2)
})

test('a worktree that cannot be told is listed as kept with its reason, and holds up no other', { skip: process.platform === 'win32' ? 'its filter is a shell command' : false }, async t => {
  const { create, preview, cleanup, repo } = await fixture(t)
  // In the person's own Git settings, where Git LFS puts its filter too.
  const settings = join(dirname(repo), 'person'), before = process.env['GIT_CONFIG_GLOBAL']
  await writeFile(settings, '[filter "turn"]\n\tclean = tr a-m n-z\n\tsmudge = tr n-z a-m\n')
  process.env['GIT_CONFIG_GLOBAL'] = settings
  t.after(async () => { if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL']; else process.env['GIT_CONFIG_GLOBAL'] = before })
  const plain = await create('Plain')
  await writeFile(join(repo, '.gitattributes'), '*.bin filter=turn\n'); await writeFile(join(repo, 'logo.bin'), 'abc\n')
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Synthetic filtered file')
  const filtered = await create('Filtered'), unread = await create('No history'), closed = await create('Closed folder')
  const inner = join(closed.tree.path, 'node_modules', 'some', 'inner')
  await mkdir(inner, { recursive: true }); await writeFile(join(closed.tree.path, 'package.json'), '{}'); git(closed.tree.path, 'add', 'package.json'); git(closed.tree.path, 'commit', '-qm', 'Synthetic package')
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'node_modules/\n')
  await chmod(inner, 0)
  // As a build that kept no note of its checkout left it, and one whose own history of commits is gone.
  const entry = (path: string) => git(path, 'rev-parse', '--absolute-git-dir')
  await rm(join(entry(filtered.tree.path), 'harnessdesk-written'))
  await rm(join(entry(unread.tree.path), 'logs'), { recursive: true })

  const shown = await preview()
  await chmod(inner, 0o755)
  assert.deepEqual(shown.candidates.map(row => row.path), [plain.tree.path])
  assert.deepEqual(shown.kept?.map(({ title, path, reason }) => ({ title, path, reason })).find(row => row.title === 'Filtered'), {
    title: 'Filtered', path: filtered.tree.path, reason: 'It could not be checked, because only the Git filter of logo.bin can tell whether it holds more than the commit.' })
  assert.match(shown.kept?.find(row => row.title === 'No history')?.reason ?? '', /^It could not be checked, because .+\.$/)
  assert.equal(shown.kept?.find(row => row.title === 'Closed folder')?.reason, 'It could not be checked, because node_modules/some/inner could not be read.')
  assert.deepEqual(Object.keys(shown.kept![0]!).sort(), ['path', 'reason', 'runtime', 'sessionId', 'title'])

  const result = await cleanup(shown, true)
  assert.deepEqual([result.removed, result.kept, result.refused], [1, 0, []])
  assert.deepEqual(await Promise.all([plain, filtered, unread, closed].map(one => exists(one.tree.path))), [false, true, true, true])
})

test('the removal spy sees force only after Discard or confirmed dirty cleanup; unmanaged paths are refused', async t => {
  const { create, home, db, repo } = await fixture(t)
  const { SessionIndex } = await import('../src/session-index.js')
  const { SessionWorktrees } = await import('../src/session-worktrees.js')
  const { remove } = await import('../src/worktree.js')
  const index = new SessionIndex(join(home, 'sessions.sqlite')); t.after(() => index.close())
  const calls: Parameters<typeof remove>[1][] = []
  const manager = new SessionWorktrees(index, home, () => [], () => false, (path, options) => { calls.push(options); return remove(path, options) })
  const clean = await create('Automatic')
  db.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(clean.session.id)
  await manager.cleanup(clean.pointer.runtime, clean.pointer.sessionId)
  assert.equal(calls.at(-1)?.force, undefined)
  const discard = await create('Discard')
  await writeFile(join(discard.tree.path, '.env'), 'synthetic value')
  db.prepare('UPDATE sessions SET archived=1 WHERE id=?').run(discard.session.id)
  await manager.cleanup(discard.pointer.runtime, discard.pointer.sessionId)
  assert.equal(calls.at(-1)?.force, undefined)
  const approval = await manager.preview(discard.pointer.runtime, discard.pointer.sessionId)
  await manager.discard(discard.pointer.runtime, discard.pointer.sessionId, approval.stamp)
  assert.equal(calls.at(-1)?.force, true)
  assert.ok(calls.at(-1)?.verifyRemoval)
  const dirty = await create('Dirty bulk')
  await writeFile(join(dirty.tree.path, '.env'), 'synthetic value')
  const params = { olderThanDays: 30 as const, exclude: [] }
  const shown = await manager.cleanupPreview(params)
  const before = calls.length
  await manager.cleanupInactive({ ...params, includeDirty: false, inventoryToken: shown.inventoryToken })
  assert.equal(calls.length, before)
  const confirmed = await manager.cleanupPreview(params)
  await manager.cleanupInactive({ ...params, includeDirty: true, inventoryToken: confirmed.inventoryToken })
  assert.equal(calls.at(-1)?.force, true)
  assert.ok(calls.at(-1)?.verifyRemoval)
  const own = join(home, 'person-checkout')
  git(repo, 'worktree', 'add', '-b', 'person-branch', own)
  index.rememberWorktree({ runtime: dirty.pointer.runtime, id: dirty.pointer.sessionId, root: repo, path: own, branch: 'person-branch', state: 'present' })
  db.prepare('UPDATE sessions SET cwd=? WHERE id=?').run(own, dirty.session.id)
  const unmanaged = await manager.cleanupPreview(params)
  const refused = await manager.cleanupInactive({ ...params, includeDirty: true, inventoryToken: unmanaged.inventoryToken })
  assert.match(refused.refused[0]?.reason ?? '', /not created by HarnessDesk/)
  assert.equal(await exists(own), true)
})

test('a file edited again after the review keeps its worktree, whatever kind of file it is', async t => {
  const { create, preview, cleanup, repo } = await fixture(t)
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'output/\nnode_modules/\n')
  const edits = { 'tracked.txt': 'changed!\n', 'draft.txt': 'a draft', 'notes/deep/page.txt': 'a page', '.env': 'KEY=one', 'output/run.log': 'line one' }
  const trees = new Map<string, string>()
  for (const [file, text] of Object.entries(edits)) {
    const { tree } = await create(`Edits ${file.replace(/\W+/g, ' ')}`)
    await mkdir(dirname(join(tree.path, file)), { recursive: true })
    await writeFile(join(tree.path, file), text)
    trees.set(file, tree.path)
  }
  const { tree: staged } = await create('Staged twice')
  await writeFile(join(staged.path, 'tracked.txt'), 'staged 1\n'); git(staged.path, 'add', '-A')
  const { tree: same } = await create('Left alone')
  await writeFile(join(same.path, 'draft.txt'), 'a draft')
  await mkdir(join(same.path, 'node_modules', 'some'), { recursive: true }); await writeFile(join(same.path, 'package.json'), '{}')
  await writeFile(join(same.path, 'node_modules', 'some', 'cache.js'), 'one')

  const shown = await preview()
  assert.equal(shown.candidates.length, 7)
  // The same name, state and length: only what is in it is new.
  for (const [file, text] of Object.entries(edits)) await writeFile(join(trees.get(file)!, file), text.replace(/.$/m, '#'))
  const blob = execFileSync('git', ['-C', staged.path, 'hash-object', '-w', '--stdin'], { input: 'staged 2\n', encoding: 'utf8' }).trim()
  git(staged.path, 'update-index', '--cacheinfo', `100644,${blob},tracked.txt`)
  await writeFile(join(same.path, 'node_modules', 'some', 'cache.js'), 'two')

  const result = await cleanup(shown, true)
  for (const [file, path] of trees) assert.equal(await exists(join(path, file)), true, `${file} was edited again`)
  assert.equal(await exists(staged.path), true, 'what is staged is new')
  assert.equal(await exists(same.path), false, 'a package rewritten by a tool is not the person’s edit')
  assert.equal(result.removed, 1)
  assert.deepEqual(result.refused.map(row => row.path).sort(), [...trees.values(), staged.path].sort())
  for (const row of result.refused) assert.match(row.reason, /changed since you looked/)
  // Shown again, it goes.
  assert.equal((await cleanup(await preview(), true)).removed, 6)
})

test('a file put in the build output after the review keeps the worktree', async t => {
  const { create, preview, cleanup, repo } = await fixture(t)
  await writeFile(join(repo, '.git', 'info', 'exclude'), 'dist/\n')
  const paths = new Map<string, string>()
  for (const what of ['new', 'edited', 'left alone']) {
    const { tree } = await create(`Output ${what}`)
    await writeFile(join(tree.path, 'package.json'), '{}')
    await mkdir(join(tree.path, 'dist', 'deep'), { recursive: true }); await writeFile(join(tree.path, 'dist', 'deep', 'index.js'), 'one')
    paths.set(what, tree.path)
  }
  const shown = await preview()
  await writeFile(join(paths.get('new')!, 'dist', 'deep', 'report.md'), 'mine')
  await writeFile(join(paths.get('edited')!, 'dist', 'deep', 'index.js'), 'two')
  const result = await cleanup(shown, true)
  assert.deepEqual([await exists(paths.get('new')!), await exists(paths.get('edited')!), await exists(paths.get('left alone')!)], [true, true, false])
  assert.equal(await readFile(join(paths.get('new')!, 'dist', 'deep', 'report.md'), 'utf8'), 'mine')
  assert.equal(result.removed, 1)
  for (const row of result.refused) assert.match(row.reason, /changed since you looked/)
})

test('a shown non-clean checkout is not selected without discard even if it becomes clean', async t => {
  const { create, preview, cleanup } = await fixture(t)
  const { tree } = await create('Becomes clean')
  await writeFile(join(tree.path, '.env'), 'synthetic value')
  const shown = await preview()
  await rm(join(tree.path, '.env'))
  assert.equal((await cleanup(shown)).removed, 0)
  assert.equal(await exists(tree.path), true)
})

test('a live registry owner keeps a shared checkout even before its index row is recorded', async t => {
  const { create, preview, host, runtime, db } = await fixture(t)
  const owner = await create('Closed indexed owner')
  const live = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: owner.tree.path } })
  await call(host, 'storage/kept')
  // Model the boundary while registry admission has happened but indexing has not.
  db.prepare('DELETE FROM sessions WHERE id=?').run(live.id)
  db.prepare('DELETE FROM session_worktrees WHERE id=?').run(live.id)
  assert.equal((await preview()).candidates.some(row => row.path === owner.tree.path), false)
})

test('cleanup checks current pins for the target at the point of removal', async t => {
  const { create, home } = await fixture(t)
  const { SessionWorktrees } = await import('../src/session-worktrees.js')
  const { remove } = await import('../src/worktree.js')
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  t.after(() => index.close())
  const inventory = t.mock.method(index, 'storageWorktrees')
  const candidate = await create('Pinned while removal was preparing')
  const manager = new SessionWorktrees(index, home, () => [], () => false, (path, options) => {
    index.setPinned(candidate.pointer.runtime, candidate.pointer.sessionId, true)
    return remove(path, options)
  })
  const params = { olderThanDays: 30 as const, exclude: [] }
  const shown = await manager.cleanupPreview(params)
  assert.equal(shown.candidates.length, 1)
  assert.equal(inventory.mock.callCount(), 1)
  const result = await manager.cleanupInactive({ ...params, includeDirty: false, inventoryToken: shown.inventoryToken })
  assert.equal(result.removed, 0)
  assert.match(result.refused[0]?.reason ?? '', /conversation now uses/)
  assert.equal(await exists(candidate.tree.path), true)
  assert.deepEqual(inventory.mock.calls.map(call => call.arguments[0]), [undefined, undefined, candidate.tree.path])
})

type Usage = import('@harnessdesk/protocol').StorageUsage
/** A home with worktrees and a scripted walk: each folder's size arrives when the test says so. */
const measured = async (t: import('node:test').TestContext, trees: readonly string[], kept: readonly string[] = []) => {
  const { Storage } = await import('../src/storage.js')
  const { runtimeId, sessionId } = await import('@harnessdesk/protocol')
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hd-storage-sizes-')))
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  const pathOf = (name: string) => join(home, 'worktrees', 'repo', name)
  for (const name of trees) await mkdir(pathOf(name), { recursive: true })
  for (const name of kept) {
    index.upsert({ runtime: runtimeId('alpha'), id: sessionId(name), title: name, cwd: pathOf(name), createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' } })
    index.rememberWorktree({ runtime: runtimeId('alpha'), id: sessionId(name), path: pathOf(name), branch: name, root: home, state: 'kept' })
  }
  const walks: { readonly name: string; readonly end: (bytes: number) => void; readonly fail: (error: Error) => void }[] = []
  const shown: Usage[] = [], open: InstanceType<typeof Storage>[] = []
  const start = () => {
    const storage = new Storage(index, home, usage => { shown.push(usage) }, path => new Promise<number>((end, fail) => { walks.push({ name: basename(path), end, fail }) }))
    open.push(storage)
    return storage
  }
  t.after(async () => {
    const closing = open.map(storage => storage.close())
    for (const walk of walks) walk.end(0)
    await Promise.all(closing); index.close(); await rm(home, { recursive: true, force: true })
  })
  const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(done()) }
  return { home, index, pathOf, walks, shown, start, until }
}

test('usage answers with the database, every daily copy by name and the count of worktrees, and never follows a symlink', async t => {
  const { SessionIndex } = await import('../src/session-index.js')
  const { Storage } = await import('../src/storage.js')
  const { runtimeId, sessionId } = await import('@harnessdesk/protocol')
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hd-storage-usage-')))
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  const runtime = runtimeId('alpha'), id = sessionId('synthetic')
  const path = join(home, 'worktrees', 'repo-container', 'task')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'data.txt'), 'payload')
  const outside = join(home, 'outside.txt')
  await writeFile(outside, 'content outside the worktree must not be followed')
  await symlink(outside, join(path, 'link'))
  await writeFile(join(home, 'sessions-2026-10-08.sqlite'), 'snapshot')
  await writeFile(join(home, 'sessions-2026-10-09.sqlite'), 'one more copy')
  index.upsert({ runtime, id, title: 'Synthetic', cwd: path, createdAt: 1, updatedAt: 1, status: { type: 'notLoaded' } })
  index.rememberWorktree({ runtime, id, path, branch: 'synthetic', root: home, state: 'kept' })
  let deliver!: (usage: Usage) => void
  const reading = new Promise<Usage>(resolve => { deliver = resolve })
  const storage = new Storage(index, home, usage => { if (!usage.worktrees.computing) deliver(usage) })
  t.after(async () => { await storage.close(); index.close(); await rm(home, { recursive: true, force: true }) })
  let databaseBytes = 0
  for (const suffix of ['', '-wal', '-shm']) databaseBytes += await lstat(join(home, `sessions.sqlite${suffix}`)).then(stat => stat.size, () => 0)
  const first = await storage.usage()
  assert.equal(first.database.bytes, databaseBytes)
  assert.deepEqual(first.snapshots, { count: 2, bytes: 21, files: [{ name: 'sessions-2026-10-09.sqlite', bytes: 13 }, { name: 'sessions-2026-10-08.sqlite', bytes: 8 }] })
  assert.deepEqual(first.worktrees, { count: 1, kept: 1, bytes: 0, computing: true, unmeasured: 1, sizes: [] })
  const bytes = 7 + (await lstat(join(path, 'link'))).size
  assert.deepEqual((await reading).worktrees, { count: 1, kept: 1, bytes, computing: false, unmeasured: 0, sizes: [{ path, bytes }] })
})

test('sizes known from before are there at once, and a new one does not hide them', async t => {
  const { walks, start, until, shown, pathOf } = await measured(t, ['one', 'two'], ['one', 'two'])
  const before = start()
  assert.deepEqual((await before.usage()).worktrees, { count: 2, kept: 2, bytes: 0, computing: true, unmeasured: 2, sizes: [] })
  await until(() => walks.length === 1)
  walks[0]!.end(40)
  // One after the other, and each is shown when it is ready.
  await until(() => shown.length === 1 && walks.length === 2)
  assert.deepEqual(shown[0]!.worktrees, { count: 2, kept: 2, bytes: 40, computing: true, unmeasured: 1, sizes: [{ path: pathOf('one'), bytes: 40 }] })
  walks[1]!.end(2)
  await until(() => shown.at(-1)?.worktrees.computing === false)
  await before.close()

  await mkdir(pathOf('three'))
  const after = start()
  const first = (await after.usage()).worktrees
  assert.deepEqual([first.count, first.bytes, first.unmeasured, first.sizes.length], [3, 42, 1, 2])
  await until(() => walks.length === 3)
  assert.equal(walks[2]!.name, 'three', 'only the new one is measured')
})

test('one worktree that cannot be measured does not hold up the others', async t => {
  const { walks, start, until, shown } = await measured(t, ['one', 'two'])
  const storage = start()
  await storage.usage()
  await until(() => walks.length === 1)
  walks[0]!.fail(new Error('synthetic refusal'))
  await until(() => walks.length === 2)
  walks[1]!.end(5)
  await until(() => shown.at(-1)?.worktrees.computing === false)
  assert.deepEqual([shown.at(-1)!.worktrees.bytes, shown.at(-1)!.worktrees.unmeasured], [5, 1])
})

test('a removal is answered while sizes are still being measured, and measures nothing again', async t => {
  const { walks, start, until, shown, pathOf } = await measured(t, ['one', 'two'])
  const storage = start()
  await storage.usage()
  await until(() => walks.length === 1)
  walks[0]!.end(41)
  await until(() => walks.length === 2)
  await rm(pathOf('one'), { recursive: true })
  storage.refresh()
  await until(() => shown.at(-1)?.worktrees.count === 1)
  assert.equal(shown.at(-1)!.worktrees.bytes, 0, 'what went is not counted')
  walks[1]!.end(29)
  await until(() => shown.at(-1)?.worktrees.computing === false)
  assert.equal(shown.at(-1)!.worktrees.bytes, 29)
  assert.equal(walks.length, 2)
  // Another folder at the old path is another folder: the old size is not its size.
  await mkdir(pathOf('one'))
  const next = (await storage.usage()).worktrees
  assert.deepEqual([next.bytes, next.unmeasured], [29, 1])
})

test('closing during a walk starts no other and shows nothing more', async t => {
  const { Storage } = await import('../src/storage.js')
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hd-storage-close-')))
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  t.after(async () => { index.close(); await rm(home, { recursive: true, force: true }) })
  const walks: ((bytes: number) => void)[] = []
  const storage = new Storage(index, home, () => assert.fail('a closed desk shows no figure'), () => new Promise<number>(resolve => { walks.push(resolve) }))
  await mkdir(join(home, 'worktrees', 'repo', 'one'), { recursive: true })
  await mkdir(join(home, 'worktrees', 'repo', 'two'), { recursive: true })
  await storage.usage()
  for (let i = 0; i < 200 && !walks.length; i++) await new Promise(resolve => setTimeout(resolve, 5))
  const closing = storage.close()
  storage.refresh()
  walks[0]!(1)
  await closing
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(walks.length, 1)
})
