import assert from 'node:assert/strict'
import { mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { WorkspaceEntry } from '@harnessdesk/protocol'
import { evidenceDesk, makeRepo } from './fixtures/evidence-desk.js'
import { Host, StateStore } from '../src/index.js'
import { AgentWatch } from '../src/agent-watch.js'
import { ProvenancePlane } from '../src/provenance/plane.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { tempDir } from './scratch.js'
import { silent } from './fixtures/harness.js'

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
