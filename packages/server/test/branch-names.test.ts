import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { BranchNames, type BranchNamesPort } from '../src/branch-names.js'
import { atomicJson } from '../src/goals/store.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

/* The record of a branch renamed on the desk, over real git: it and the branch move together, or neither does. */

const LIMIT = { timeout: 30_000 }

const rig = async (options: { readonly refuse?: (value: string) => boolean; readonly port?: Partial<BranchNamesPort> } = {}) => {
  const repo = await makeRepo('hd-branch-names-')
  await repo.git('branch', 'work')
  const file = join(tempDir('hd-branch-names-state-'), 'lanes', 'renames.json')
  const carried: string[] = []
  const port: BranchNamesPort = {
    holding: (branch) => (branch === 'work' ? [repo.dir] : []),
    projects: async () => [repo.dir],
    busy: () => null,
    still: (work) => work(),
    opened: async () => {},
    carry: (_root, from, to) => { carried.push(`${from}>${to}`); return () => carried.push(`${to}>${from}`) },
    log: () => {},
    ...options.port,
  }
  const names = new BranchNames(file, port, async (path, value) => {
    if (options.refuse?.(JSON.stringify(value))) throw new Error('the disk is full')
    await atomicJson(path, value)
  })
  await names.load()
  const rename = (from: string, to: string) => names.rename(repo.dir, from, to, async () => { await repo.git('branch', '-m', from, to) })
  const branches = async () => (await repo.git('for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n')
  return { repo, file, port, names, rename, branches, carried }
}

test('a record that cannot be written after Git renamed the branch gives the branch its name back', LIMIT, async () => {
  const { repo, names, rename, branches, carried } = await rig({ refuse: (value) => value.includes('"at":') })
  await assert.rejects(rename('work', 'done'), /^Error: work was not renamed: .*the disk is full/)
  assert.deepEqual(await branches(), ['main', 'work'])
  assert.equal(names.now(repo.dir, 'work', 0), 'work')
  assert.deepEqual(carried, ['work>done', 'done>work'])
})

test('a rename Git refuses leaves no record, and one that a check stands in the way of never reaches Git', LIMIT, async () => {
  const taken = await rig()
  await assert.rejects(taken.rename('work', 'main'), /already exists/)
  assert.equal(taken.names.now(taken.repo.dir, 'work', 0), 'work')
  assert.deepEqual(JSON.parse(await readFile(taken.file, 'utf8')), { version: 1, renames: [], asked: [] })
  const busy = await rig({ port: { busy: () => 'a check runs on it' } })
  await assert.rejects(busy.rename('work', 'done'), /work was not renamed: a check runs on it/)
  assert.deepEqual(await busy.branches(), ['main', 'work'])
})

test('the new name is for what was recorded before the rename, in this repository only', LIMIT, async () => {
  const { repo, file, port, names, rename } = await rig()
  const stranger = await makeRepo('hd-branch-names-other-')
  await rename('work', 'done')
  const after = Date.now() + 1_000
  assert.equal(names.now(repo.dir, 'work', 0), 'done')
  assert.equal(names.now(repo.dir, 'work', after), 'work', 'a later branch of the old name is another branch')
  assert.equal(names.now(stranger.dir, 'work', 0), 'work')
  assert.equal(names.now(repo.dir, null, 0), null)
  // Renamed there and back: what was recorded under either name is called what the branch is called.
  const back = new BranchNames(file, { ...port, holding: () => [repo.dir] })
  await back.load()
  await back.rename(repo.dir, 'done', 'work', async () => { await repo.git('branch', '-m', 'done', 'work') })
  assert.equal(back.now(repo.dir, 'work', 0), 'work')
  assert.equal(back.now(repo.dir, 'done', 0), 'work')
})

test('a commit waits for a rename under way, and a rename for the commit', LIMIT, async () => {
  let inLine!: () => void
  const waiting = new Promise<void>((resolve) => { inLine = resolve })
  const { repo, names } = await rig({ port: { still: (work) => { const done = work(); inLine(); return done } } })
  const order: string[] = []
  let end!: () => void
  const committing = names.using(() => new Promise<void>((resolve) => { order.push('commit'); end = () => { order.push('committed'); resolve() } }))
  const renaming = names.rename(repo.dir, 'work', 'done', async () => { order.push('rename'); await repo.git('branch', '-m', 'work', 'done') })
  await waiting
  const next = names.using(async () => { order.push(names.now(repo.dir, 'work', 0)) })
  end()
  await Promise.all([committing, renaming, next])
  assert.deepEqual(order, ['commit', 'committed', 'rename', 'done'])
})

test('a damaged record is kept as it is: names read as recorded, and only a branch of no Seat is renamed', LIMIT, async () => {
  const { repo, file, names, rename, branches } = await rig()
  await rename('work', 'done')
  await repo.git('branch', '-m', 'done', 'work')
  await writeFile(file, '{"version":1,"renames":[{}],"asked":[]}')
  await names.load()
  assert.equal(names.now(repo.dir, 'work', 0), 'work')
  await assert.rejects(rename('work', 'done'), /work was not renamed: .*cannot read its record/)
  await rename('main', 'trunk')
  assert.deepEqual(await branches(), ['trunk', 'work'])
  assert.equal(await readFile(file, 'utf8'), '{"version":1,"renames":[{}],"asked":[]}')
})
