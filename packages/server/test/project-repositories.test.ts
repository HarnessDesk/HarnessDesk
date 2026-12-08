import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StateStore } from '../src/state.js'
import { discoverRepositories, linkedMembers, readProjectRepositories, saveProjectRepositories } from '../src/project-repositories.js'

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
