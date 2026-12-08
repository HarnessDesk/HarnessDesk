import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { clientTierFor, parseClientMessage, ValidationError } from '@harnessdesk/protocol'
import { StateStore } from '../src/state.js'
import { discoverRepositories, linkedMembers, readProjectRepositories, saveProjectRepositories } from '../src/project-repositories.js'
import { workspaceMethods } from '../src/methods/workspace.js'
import type { HostContext } from '../src/methods/context.js'
import { confine } from '../src/workspace.js'

// Dynamic access lets the regression fail as an assertion on the old table.
const methods = workspaceMethods as unknown as Record<string, (ctx: HostContext, params: Record<string, unknown>) => Promise<unknown>>

const repo = async (path: string, head = 'ref: refs/heads/main\n') => {
  await mkdir(join(path, '.git'), { recursive: true })
  await writeFile(join(path, '.git', 'HEAD'), head)
}

const fixture = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-repos-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const anchor = join(root, 'acme')
  await repo(join(anchor, 'web'))
  await repo(join(anchor, 'api'), 'ref: refs/heads/feature/login\n')
  await repo(join(anchor, 'services', 'billing'), '0123456789abcdef0123456789abcdef01234567\n')
  await mkdir(join(anchor, 'docs'))
  await repo(join(anchor, '.hidden'))
  await repo(join(anchor, 'node_modules', 'pkg'))
  await mkdir(join(anchor, 'linked'), { recursive: true })
  await writeFile(join(anchor, 'linked', '.git'), 'gitdir: /elsewhere\n')
  const state = new StateStore(join(root, 'state.json')); await state.load()
  return { root, anchor, state }
}

test('discovery finds child repositories one level deep inside plain folders, sorted by folder', async t => {
  const { anchor } = await fixture(t)
  assert.deepEqual(await discoverRepositories(anchor), [
    { path: join(anchor, 'api'), folder: 'api', branch: 'feature/login' },
    { path: join(anchor, 'services', 'billing'), folder: 'services/billing', branch: null },
    { path: join(anchor, 'web'), folder: 'web', branch: 'main' },
  ])
})

test('an anchor that is itself a repository has kind repository and no members', async t => {
  const { anchor, state } = await fixture(t)
  await repo(anchor)
  const read = await readProjectRepositories(state, anchor)
  assert.equal(read.kind, 'repository')
  assert.deepEqual(read.members, [])
  assert.deepEqual(read.found, [])
})

test('saving links members, survives a reload, and an empty save still counts as decided', async t => {
  const { root, anchor, state } = await fixture(t)
  assert.equal((await readProjectRepositories(state, anchor)).decided, false)
  await saveProjectRepositories(state, anchor, [join(anchor, 'web'), join(anchor, 'api')])
  const reloaded = new StateStore(join(root, 'state.json')); await reloaded.load()
  const read = await readProjectRepositories(reloaded, anchor)
  assert.equal(read.decided, true)
  assert.deepEqual(read.members, [{ path: join(anchor, 'web'), folder: 'web' }, { path: join(anchor, 'api'), folder: 'api' }])
  assert.deepEqual(linkedMembers(reloaded), [{ anchor, path: join(anchor, 'web') }, { anchor, path: join(anchor, 'api') }])
  await saveProjectRepositories(reloaded, anchor, [])
  const cleared = await readProjectRepositories(reloaded, anchor)
  assert.equal(cleared.decided, true)
  assert.deepEqual(cleared.members, [])
})

test('a linked repository outside the anchor keeps its own folder name', async t => {
  const { root, anchor, state } = await fixture(t)
  const outside = join(root, 'shared-ui'); await repo(outside)
  const saved = await saveProjectRepositories(state, anchor, [outside])
  assert.deepEqual(saved.members, [{ path: outside, folder: 'shared-ui' }])
})

test('saving refuses relative paths, non-repositories, worktree files, duplicate names and too many members', async t => {
  const { root, anchor, state } = await fixture(t)
  await assert.rejects(saveProjectRepositories(state, anchor, ['web']), /absolute/)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'docs')]), /not a git repository/)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'linked')]), /not a git repository/)
  const other = join(root, 'other', 'web'); await repo(other)
  await assert.rejects(saveProjectRepositories(state, anchor, [join(anchor, 'web'), other]), /same name/)
  await assert.rejects(saveProjectRepositories(state, anchor, Array.from({ length: 65 }, (_, i) => join(anchor, `r${i}`))), /at most 64/)
})

test('the wire reads and saves repositories for an open anchor and refuses an unopened one', async t => {
  const { anchor, state } = await fixture(t)
  let refreshed = 0
  const refreshRoots = () => { refreshed += 1 }
  const ctx = { state, workspaces: { confineProjectRoot: async (path: string) => { await confine(path, [anchor]); return anchor }, openRoots: () => [anchor], realPath: async (path: string) => path, refreshRoots } } as unknown as HostContext
  const read = await methods['workspace/repositories/read']!(ctx, { root: anchor }) as { found: unknown[]; decided: boolean }
  assert.equal(read.found.length, 3)
  assert.equal(read.decided, false)
  assert.equal(refreshed, 0)
  const saved = await methods['workspace/repositories/set']!(ctx, { root: anchor, paths: [join(anchor, 'web')] }) as { members: unknown[] }
  assert.deepEqual(saved.members, [{ path: join(anchor, 'web'), folder: 'web' }])
  assert.equal(refreshed, 1)
  const closed = { state, workspaces: { confineProjectRoot: async (path: string) => confine(path, []), openRoots: () => [], realPath: async (path: string) => path, refreshRoots } } as unknown as HostContext
  await assert.rejects(methods['workspace/repositories/read']!(closed, { root: '/closed' }), /outside every open workspace/)
  await assert.rejects(methods['workspace/repositories/set']!(closed, { root: '/closed', paths: [join(anchor, 'api')] }), /outside every open workspace/)
  assert.deepEqual(linkedMembers(state), [{ anchor, path: join(anchor, 'web') }])
  assert.equal(refreshed, 1)
})

test('the wire checks the root and the list of paths before a handler sees them, and keeps both methods off the client door', () => {
  const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
  assert.doesNotThrow(() => request('workspace/repositories/read', { root: '/project' }))
  assert.doesNotThrow(() => request('workspace/repositories/set', { root: '/project', paths: [] }))
  assert.doesNotThrow(() => request('workspace/repositories/set', { root: '/project', paths: ['/project/web', '/project/api'] }))
  for (const params of [{}, { root: 42 }, { root: null }]) assert.throws(() => request('workspace/repositories/read', params), ValidationError)
  assert.throws(() => request('workspace/repositories/set', { paths: [] }), ValidationError)
  for (const paths of [undefined, null, 'web', [42], [null], {}, { length: 0 }]) assert.throws(() => request('workspace/repositories/set', { root: '/project', paths }), ValidationError)
  for (const method of ['workspace/repositories/read', 'workspace/repositories/set']) assert.equal(clientTierFor(method), null)
})

test('stored links read back only absolute paths, at most 64, whatever a backup wrote', async t => {
  const { anchor, state } = await fixture(t)
  const members = [{ path: 'relative/web', folder: 'web' }, ...Array.from({ length: 70 }, (_, i) => ({ path: join(anchor, `r${i}`), folder: `r${i}` }))]
  await state.setPreferences({ projectRepositories: { [anchor]: { members } } })
  const read = await readProjectRepositories(state, anchor)
  assert.equal(read.members.length, 64)
  assert.ok(read.members.every(member => member.path.startsWith(anchor)))
  assert.equal(linkedMembers(state).length, 64)
})
