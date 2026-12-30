import assert from 'node:assert/strict'
import { mkdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { sessionId, type SessionId, type SessionOptions, type SessionReopenFolder, type SessionSummary, type WorkspaceEntry } from '@harnessdesk/protocol'
import { evidenceDesk, makeRepo, until } from './fixtures/evidence-desk.js'
import { Host, StateStore } from '../src/index.js'
import { AgentWatch } from '../src/agent-watch.js'
import { ProvenancePlane } from '../src/provenance/plane.js'
import { readWorkspaceFolder, sameWorkspaceFolder } from '../src/workspace.js'
import { SessionIndex } from '../src/session-index.js'
import { SessionIndexRepos } from '../src/session-index-repos.js'
import { create as createWorktree } from '../src/worktree.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'
import { silent } from './fixtures/harness.js'

async function previousBootFolder(path: string) {
  const info = await stat(path, { bigint: true })
  return { path, identity: `${info.dev + 1n}:${info.ino}:${info.birthtimeNs}` }
}

class FolderReopeningRuntime extends FakeRuntime {
  #folderFor?: (id: SessionId) => SessionReopenFolder | undefined
  override echoesAtCreate = true

  setReopenFolderResolver(resolve: (id: SessionId) => SessionReopenFolder | undefined) {
    this.#folderFor = resolve
  }

  override async resumeSession(id: SessionId, options?: Partial<SessionOptions>) {
    const folder = this.#folderFor?.(id)
    assert.ok(folder)
    await folder.verify()
    return super.resumeSession(id, { ...options, cwd: folder.path, workspaceRoots: [] })
  }
}

async function reopenAndSend(host: Host, runtime: FakeRuntime, id: SessionId, cwd: string) {
  const address = { runtime: runtime.info.id, sessionId: id }
  const resumed = await host.call('session/resume', address)
  assert.equal(resumed.id, id)
  assert.equal(resumed.cwd, cwd)
  assert.notEqual(resumed.folderGone, true)
  const input = [{ type: 'text' as const, text: 'Continue the saved conversation.' }]
  await host.call('turn/send', { ...address, input })
  await until(() => host.registry.get(runtime.info.id, id)?.session.turns.flatMap(turn => turn.items)
    .find(item => item.type === 'userMessage' && item.content.some(part => part.type === 'text' && part.text === input[0]!.text)) ?? null,
  'the original conversation to receive a new message')
}

test('a project opened again by hand after its device number changed takes messages in its old conversation', async t => {
  const home = tempDir('hd-duplicate-project-restart-'), path = await realpath((await makeRepo()).dir)
  const previous = await previousBootFolder(path), current = await readWorkspaceFolder(path)
  const file = join(home, 'state.json')
  await writeFile(file, JSON.stringify({ version: 1, installId: 'test-desk', preferences: {}, workspaces: [
    { path, realPath: path, folderIdentity: current.identity, name: 'Project', id: 'new-project', lastOpenedAt: 2 },
  ] }))
  const id = sessionId('existing-conversation'), runtime = new FolderReopeningRuntime()
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  index.upsert({ runtime: runtime.info.id, id, cwd: path, title: 'Existing conversation', createdAt: 1, updatedAt: 1,
    status: { type: 'notLoaded' } }, { origin: 'desk', archived: false })
  index.captureFolder(runtime.info.id, id, path, previous)
  index.putRepo(path, { folder: current, repo: { root: path, worktree: false }, exists: true, checkedAt: 2 })
  index.close()

  const host = new Host({ state: new StateStore(file), libraryHome: home, logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  host.register(runtime)
  await host.start()
  const { data } = await host.call('session/index', {})
  assert.deepEqual(data.map(row => [row.id, row.repo?.root, row.folderGone]), [[id, path, false]])
  await reopenAndSend(host, runtime, id, path)
})

for (const worktree of [false, true]) test(`a cached gone ${worktree ? 'worktree' : 'project'} recovers on the first sidebar refresh`, async t => {
  const home = await realpath(tempDir('hd-gone-cache-restart-')), project = await realpath((await makeRepo()).dir)
  const tree = worktree ? await createWorktree(project, { name: 'retained-branch', stateDir: home }) : null
  const cwd = tree ? await realpath(tree.path) : project
  const file = join(home, 'state.json'), state = new StateStore(file)
  await state.load()
  const savedProject = await previousBootFolder(project)
  await state.touchWorkspace({ path: project, realPath: project, folderIdentity: savedProject.identity,
    name: 'Project', lastOpenedAt: 1 })

  const runtime = new FolderReopeningRuntime(), id = sessionId('marked-gone')
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  const repos = new SessionIndexRepos(index, { savedFolder: path => path === project ? savedProject : undefined })
  repos.read(cwd)
  await repos.flush()
  await repos.close()
  const cached = index.repo(cwd)
  assert.ok(cached?.exists && cached.identity)
  assert.equal(cached.repo?.root, project)
  // The older desk has measured the checkout on the new volume number, but
  // retained a negative availability answer for its saved conversation.
  index.putRepo(cwd, { ...cached, exists: false, repo: null })
  index.upsert({ runtime: runtime.info.id, id, cwd, title: 'Marked gone', createdAt: 1, updatedAt: 1,
    status: { type: 'notLoaded' } }, { origin: 'desk', archived: false })
  index.captureFolder(runtime.info.id, id, cwd, await previousBootFolder(cwd))
  if (tree) index.rememberWorktree({ runtime: runtime.info.id, id, path: cwd, branch: tree.branch, root: project, state: 'present' })
  assert.equal(index.get(runtime.info.id, id)?.folderGone, true)
  index.close()

  const host = new Host({ state: new StateStore(file), libraryHome: home, logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  host.register(runtime)
  let recovered: SessionSummary | undefined
  host.addBroadcaster(event => {
    if (event.method === 'session/indexChanged') recovered ??= event.params.upserted.find(row => row.id === id && row.folderGone === false)
  })
  await host.start()
  assert.equal((await host.call('workspace/recent', {}))[0]?.realPath, project)
  await host.call('session/index', {})
  const row = await until(() => recovered ?? null, 'the sidebar to restore the saved folder without opening it')
  assert.deepEqual(row.repo, { root: project, worktree })
  // Whether its work is done is measured on its own time, before this row or after it.
  const { done: _, ...worktreeNow } = row.worktree ?? {}
  if (tree) assert.deepEqual(worktreeNow, { path: cwd, branch: tree.branch, state: 'present' })
  await reopenAndSend(host, runtime, id, cwd)
})

test('a folder identity without birth time still requires the same device and inode', () => {
  const folder = { path: '/work/project', identity: '16777233:42:0' }
  assert.equal(sameWorkspaceFolder(folder, { ...folder }), true)
  assert.equal(sameWorkspaceFolder({ ...folder, identity: '16777234:42:0' }, folder), false)
  assert.equal(sameWorkspaceFolder({ ...folder, identity: '16777233:43:0' }, folder), false)
  // A damaged state file can hold anything there: it is another folder, not a crash.
  for (const identity of [42, {}, null]) assert.equal(sameWorkspaceFolder(folder, { ...folder, identity: identity as never }), false)
})

test('New session opens a saved project after a device renumbering and keeps its grants', async t => {
  const home = tempDir('hd-project-restart-')
  const path = await realpath((await makeRepo()).dir)
  const folder = await previousBootFolder(path)
  const file = join(home, 'state.json'), seed = new StateStore(file)
  await seed.load()
  await seed.touchWorkspace({ path, realPath: path, folderIdentity: folder.identity, name: 'Project', lastOpenedAt: 1 })
  const { id } = seed.state.workspaces[0]!
  await seed.rememberApprovalsFolder(path, true)

  const state = new StateStore(file), runtime = new FakeRuntime()
  const host = new Host({ state, logger: silent, catalogRefreshMs: 0 })
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: path }, expectedFolder: folder })
  assert.equal(session.cwd, path)
  const info = await stat(path, { bigint: true })
  assert.equal(session.folderBinding?.identity, `${info.dev}:${info.ino}:${info.birthtimeNs}`)
  assert.equal(await host.call('workspace/verifyFolder', { folder }), true)
  // The window restores its saved binding and a later explicit open updates the recent entry.
  await host.call('workspace/open', { path, expectedFolder: folder, restore: true })
  assert.equal(state.state.workspaces[0]?.id, id)
  assert.deepEqual(state.approvalsSnapshot().folders, [path])
})

test('a saved conversation reopens after a device renumbering', async t => {
  const home = tempDir('hd-conversation-restart-')
  const cwd = await realpath(tempDir('hd-conversation-folder-'))
  const folder = await previousBootFolder(cwd), id = sessionId('saved-conversation')
  const runtime = new FolderReopeningRuntime()
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  index.upsert({ runtime: runtime.info.id, id, cwd, createdAt: 1, updatedAt: 1, status: { type: 'idle' }, title: 'Saved conversation', preview: null }, { origin: 'desk', archived: false })
  index.captureFolder(runtime.info.id, id, cwd, folder)
  index.close()

  const host = new Host({ state: new StateStore(join(home, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const resumed = await host.call('session/resume', { runtime: runtime.info.id, sessionId: id })
  assert.equal(resumed.id, id)
  assert.equal(resumed.cwd, cwd)
  assert.notEqual(resumed.folderGone, true)
})

test('a saved binding still refuses a replacement folder and a retargeted link after a device renumbering', async t => {
  const home = await realpath(tempDir('hd-replaced-after-restart-'))
  const path = join(home, 'project'), alias = join(home, 'selected'), other = join(home, 'other')
  await mkdir(path)
  await mkdir(other)
  await symlink(path, alias)
  const folder = await previousBootFolder(path)
  const host = new Host({ state: new StateStore(join(home, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  await host.start()
  await rm(alias)
  await symlink(other, alias)
  await assert.rejects(host.call('workspace/open', { path: alias, expectedFolder: folder }), /project folder changed/)
  await rename(path, join(home, 'old'))
  await mkdir(path)
  await assert.rejects(host.call('workspace/open', { path, expectedFolder: folder }), /project folder changed/)
})

test('a project action verifies the exact opened package after the alias or its physical target changes', async t => {
  const { host, repo } = await evidenceDesk(t)
  const root = await realpath(repo.dir), target = join(root, 'package'), alias = join(root, 'current'), other = join(root, 'other')
  await mkdir(target)
  await mkdir(other)
  await symlink(target, alias, 'dir')
  const opened = await host.call('workspace/open', { path: alias }) as WorkspaceEntry
  assert.equal(opened.path, alias)
  assert.equal(opened.realPath, target)
  assert.ok(opened.folderIdentity)
  const expectedFolder = { path: target, identity: opened.folderIdentity }
  const verified = () => host.call('workspace/verifyFolder', { folder: expectedFolder })
  const restore = () => host.call('workspace/open', { path: target, expectedFolder })
  assert.equal(await verified(), true)
  await writeFile(join(target, 'project.txt'), 'alpha')
  await writeFile(join(other, 'project.txt'), 'beta')
  const readSpelling = () => host.call('workspace/readFile', { path: join(alias, 'project.txt') })
  assert.equal((await readSpelling() as { content: string }).content, 'alpha')
  await rm(alias)
  assert.equal(await verified(), true)
  await symlink(other, alias, 'dir')
  assert.equal(await verified(), true)
  assert.equal((await readSpelling() as { kind: string }).kind, 'unreadable')
  assert.equal((await restore() as WorkspaceEntry).realPath, target)
  const now = await host.call('workspace/open', { path: alias }) as WorkspaceEntry
  assert.equal(now.realPath, other)
  assert.equal((await readSpelling() as { content: string }).content, 'beta')
  assert.notEqual(now.folderIdentity, expectedFolder.identity)

  await rename(target, join(root, 'retained'))
  assert.equal(await verified(), false)
  await assert.rejects(restore())
  for (const change of [
    () => symlink(other, target, 'dir'),
    () => writeFile(target, 'replaced by a file'),
    () => mkdir(target),
  ]) {
    await change()
    assert.equal(await verified(), false)
    await assert.rejects(restore())
    await assert.rejects(host.call('git/status', { root: target, expectedFolder }))
    await assert.rejects(host.call('git/branches', { root: target, expectedFolder }))
    await assert.rejects(host.call('worktree/list', { root: target, expectedFolder }))
    await assert.rejects(host.call('worktree/create', { root: target, name: 'wrong-owner', expectedFolder }))
    await rm(target, { recursive: true })
  }
  await rename(join(root, 'retained'), target)
  assert.equal(await verified(), true)
})

test('a restored workspace without a recorded real path can still verify its original physical spelling', async t => {
  const root = await realpath(tempDir('hd-legacy-workspace-'))
  const physical = join(root, 'package'), alias = join(root, 'link'), other = join(root, 'other')
  await mkdir(physical)
  await mkdir(other)
  await symlink(other, alias, 'dir')
  const file = join(root, 'state.json'), seed = new StateStore(file)
  await seed.load()
  await seed.touchWorkspace({ path: alias, name: 'link', lastOpenedAt: 1 })
  await seed.touchWorkspace({ path: physical, name: 'package', lastOpenedAt: 2 })
  const state = new StateStore(file)
  const host = new Host({ state, logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  await host.start()
  const [latest] = await host.call('workspace/recent', {}) as WorkspaceEntry[]
  assert.equal(latest?.realPath, physical)
  assert.equal(latest?.requiresOpen, undefined)
  assert.equal(await host.call('workspace/verifyFolder', { folder: { path: physical } }), true)
  assert.equal(await host.call('workspace/verifyFolder', { folder: { path: other } }), false)
  await rename(physical, join(root, 'retained'))
  await symlink(other, physical, 'dir')
  assert.equal(await host.call('workspace/verifyFolder', { folder: { path: physical } }), false)
  await state.touchWorkspace({ path: alias, name: 'link', lastOpenedAt: 3 })
  const [legacyAlias] = await host.call('workspace/recent', {}) as WorkspaceEntry[]
  assert.equal(legacyAlias?.path, alias)
  assert.equal(legacyAlias?.requiresOpen, true)
  assert.equal(legacyAlias?.realPath, undefined)
  assert.equal(legacyAlias?.git, null)
  const rebound = await host.call('workspace/open', { path: alias }) as WorkspaceEntry
  assert.equal(rebound.requiresOpen, undefined)
  assert.equal(rebound.realPath, other)
  assert.ok(rebound.folderIdentity)
  assert.equal(await host.call('workspace/verifyFolder', { folder: { path: other, identity: rebound.folderIdentity } }), true)
})

for (const savedPath of [false, true]) test(`restored physical directories keep their identity across windows and restarts (saved path: ${savedPath})`, async t => {
  const repo = await makeRepo('hd-restored-folder-'), root = await realpath(repo.dir)
  const replacement = await makeRepo('hd-replacement-folder-'), old = root + '-retained'
  const file = join(tempDir('hd-restored-folder-state-'), 'state.json'), seed = new StateStore(file)
  await seed.load()
  await seed.touchWorkspace({ path: root, name: 'Alpha', lastOpenedAt: 7, ...(savedPath ? { realPath: root } : {}) })
  const original = seed.state.workspaces[0]!
  const state = new StateStore(file), host = new Host({ state, logger: silent, catalogRefreshMs: 0 })
  let disposed = false
  t.after(async () => { if (!disposed) await host.dispose(); await rm(old, { recursive: true, force: true }) })
  await host.start()
  const recent = async () => (await host.call('workspace/recent', {}))[0]!
  const [first, second] = await Promise.all([recent(), recent()])
  const expectedFolder = { path: root, identity: first!.folderIdentity }
  assert.ok(expectedFolder.identity)
  assert.equal(second!.folderIdentity, expectedFolder.identity)
  assert.deepEqual(state.state.workspaces[0], { ...original, realPath: root, folderIdentity: expectedFolder.identity })
  await rename(root, old)
  await rename(replacement.dir, root)
  assert.equal(await host.call('workspace/verifyFolder', { folder: expectedFolder }), false)
  assert.equal(await host.call('workspace/verifyFolder', { folder: { path: root } }), false)
  assert.equal((await recent()).folderIdentity, expectedFolder.identity)
  await assert.rejects(host.call('goal/start', { root, expectedFolder, sentence: 'Inspect Alpha' }))
  await assert.rejects(host.call('worktree/create', { root, expectedFolder, name: 'inspect-alpha' }))
  assert.deepEqual(await host.call('goal/list', {}), [])
  assert.equal(await repo.git('branch', '--list', 'harnessdesk/inspect-alpha'), '')
  await host.dispose()
  disposed = true
  const reopened = new Host({ state: new StateStore(file), logger: silent, catalogRefreshMs: 0 })
  t.after(() => reopened.dispose())
  await reopened.start()
  assert.equal((await reopened.call('workspace/recent', {}))[0]?.folderIdentity, expectedFolder.identity)
  assert.equal(await reopened.call('workspace/verifyFolder', { folder: expectedFolder }), false)
  const beta = await reopened.call('workspace/open', { path: root })
  assert.notEqual(beta.folderIdentity, expectedFolder.identity)
  assert.equal(await reopened.call('workspace/verifyFolder', { folder: { path: root, identity: beta.folderIdentity } }), true)
  assert.equal(await reopened.call('workspace/verifyFolder', { folder: expectedFolder }), false)
})


test('startup observers skip a legacy alias and include an explicitly opened or recovered physical directory', { timeout: 10_000 }, async t => {
  const root = await realpath(tempDir('hd-restored-observers-'))
  const beta = await realpath((await makeRepo('hd-settings-beta-')).dir), other = join(root, 'other'), direct = join(root, 'direct')
  const alias = join(root, 'saved')
  await mkdir(other)
  await mkdir(direct)
  await symlink(beta, alias, 'dir')
  const watch: string[][] = [], captured: string[][] = []
  t.mock.method(AgentWatch.prototype, 'watchProjects', async (paths: readonly string[]) => { watch.push([...paths]) })
  t.mock.method(ProvenancePlane.prototype, 'setProjects', (paths: readonly string[]) => { captured.push([...paths]) })
  const state = new StateStore(join(root, 'state.json'))
  await state.load()
  await state.touchWorkspace({ path: other, realPath: other, folderIdentity: (await readWorkspaceFolder(other)).identity, name: 'other', lastOpenedAt: 1 })
  await state.touchWorkspace({ path: alias, name: 'saved', lastOpenedAt: 2 })
  const host = new Host({ state, logger: silent, catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  await host.start()
  const observed = async (path: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (watch.some(paths => paths.includes(path)) && captured.some(paths => paths.includes(path))) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail('The Agent watch and provenance did not observe ' + path)
  }
  await observed(other)
  assert.ok([...watch, ...captured].every(paths => !paths.includes(alias) && !paths.includes(beta)))
  await state.touchWorkspace({ path: direct, name: 'direct', lastOpenedAt: 3 })
  assert.ok((await host.call('workspace/recent', {}))[0]?.folderIdentity)
  await observed(direct)
  await host.call('workspace/open', { path: alias })
  await observed(beta)
  assert.ok(watch.every(paths => !paths.includes(alias)), 'watch the selected physical project across later alias changes')
})
