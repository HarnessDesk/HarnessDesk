import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { runtimeId, sessionId, turnId, type AgentItem, type FileChange, type Turn } from '@harnessdesk/protocol'

import { diff, status } from '../src/git.js'
import { SessionIndex } from '../src/session-index.js'
import { sessionMethods } from '../src/methods/sessions.js'
import type { HostContext } from '../src/methods/context.js'
import { DirtyTreeError, RevertError, applyTurn, checkout, listBranches, reapplyTurn, revertTurn, turnCommit, turnCommits, turnProof } from '../src/git-ops.js'
import { ConfinedTree } from '../src/confined-tree.js'
import { NEVER_ANSWERS, REFUSES, failingGit } from './fixtures/failing-git.js'

/**
 * Reverting a turn and switching branches against a real repository. The
 * properties: a revert puts back exactly the agent's edits and refuses when
 * the user has touched a file since; a redo writes exactly those edits again,
 * under the same refusal; a checkout never carries uncommitted work across.
 */

const run = promisify(execFile)
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' }
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', cwd, ...args], { env })).stdout

const repo = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-git-ops-'))
  await git(dir, 'init', '-q', '-b', 'main')
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(dir, 'gone.txt'), 'bye\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'init')
  return dir
}

const fileChange = (dir: string, changes: FileChange[]): AgentItem =>
  ({ id: `fc-${changes.length}`, type: 'fileChange', changes, status: 'completed', origin: 'agent' }) as unknown as AgentItem

const turnOf = (items: AgentItem[], diff?: string): Turn => ({ id: turnId('t1'), items, status: 'completed', diff: diff ?? null })

test('undoing a turn without Git on the computer says that Git is not installed', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hd-no-git-')))
  const path = process.env.PATH
  t.after(async () => {
    process.env.PATH = path
    await rm(dir, { recursive: true, force: true })
  })
  await writeFile(join(dir, 'notes.txt'), 'after\n')
  const patch = '@@ -1 +1 @@\n-before\n+after\n'
  const changed = fileChange(dir, [{ path: 'notes.txt', kind: { type: 'update', movePath: null }, diff: patch }])
  process.env.PATH = dir
  await assert.rejects(revertTurn(dir, turnOf([changed], `--- a/notes.txt\n+++ b/notes.txt\n${patch}`)),
    { message: 'Could not put the files back: Git is not installed. Nothing was changed.' })
  assert.equal(await readFile(join(dir, 'notes.txt'), 'utf8'), 'after\n')
})

test('unsupported per-file turn changes explain the workspace platform requirement', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const openTree = ConfinedTree.open.bind(ConfinedTree)
  t.mock.method(ConfinedTree, 'open', (root: string) => openTree(root, { platform: 'win32' }))
  const turn = turnOf([fileChange(dir, [{ path: 'restored.txt', kind: { type: 'delete' }, diff: 'recorded\n' }])])
  await assert.rejects(revertTurn(dir, turn), /Workspace file changes.*macOS and Linux/)
  await assert.rejects(stat(join(dir, 'restored.txt')), { code: 'ENOENT' })
})

test('turn operations accept a repository opened with a different letter case', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const alias = join(dirname(dir), basename(dir).toUpperCase())
  const exists = await stat(alias).then(() => true, (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  })
  if (!exists) return t.skip('this volume distinguishes path letter case')
  const content = 'recorded\n'
  await writeFile(join(dir, 'case.txt'), content)
  const turn = turnOf([fileChange(dir, [{ path: join(alias, 'case.txt'), kind: { type: 'add' }, diff: content }])])
  assert.deepEqual(await revertTurn(alias, turn), ['case.txt'])
  assert.deepEqual(await reapplyTurn(alias, turn), ['case.txt'])
  assert.equal(await readFile(join(dir, 'case.txt'), 'utf8'), content)
  await git(dir, 'add', 'case.txt')
  await git(dir, 'commit', '-qm', 'Record file contents')
  assert.equal(await turnCommit(alias, turn), (await git(dir, 'rev-parse', 'HEAD')).trim())
})

test('turn removal skips a missing path beneath a former directory and applies the rest', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'folder'), 'now a file')
  for (const direction of ['undo', 'redo'] as const) {
    await t.test(direction, async () => {
      await writeFile(join(dir, 'new.txt'), 'recorded\n')
      const kind = { type: direction === 'undo' ? 'add' : 'delete' } as const
      const turn = turnOf([fileChange(dir, [
        { path: 'folder/file.txt', kind, diff: 'recorded\n' },
        { path: 'new.txt', kind, diff: 'recorded\n' },
      ])])
      assert.deepEqual((await applyTurn(dir, turn, direction)).files, ['new.txt'])
      await assert.rejects(stat(join(dir, 'new.txt')), { code: 'ENOENT' })
      assert.equal(await readFile(join(dir, 'folder'), 'utf8'), 'now a file')
    })
  }
})

test('turn paths resolve a dangling relative link from its real parent', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'p', 'q'), { recursive: true })
  await mkdir(join(dir, 't'))
  await symlink('../../t', join(dir, 'p', 'q', 's'))
  const outsideName = `${basename(dir)}-outside.txt`
  await symlink(`../../${outsideName}`, join(dir, 't', 'new'))
  const turn = turnOf([fileChange(dir, [{ path: 'p/q/s/new', kind: { type: 'delete' }, diff: 'recorded\n' }])])
  await assert.rejects(revertTurn(dir, turn), RevertError)
  await assert.rejects(stat(join(dir, 'p', outsideName)), { code: 'ENOENT' })
})

test('turn changes outside the repository refuse the whole pass before any step', async (t) => {
  const dir = await repo()
  const outside = await mkdtemp(join(tmpdir(), 'hd-turn-outside-'))
  t.after(() => Promise.all([dir, outside].map((path) => rm(path, { recursive: true, force: true }))))
  await symlink(outside, join(dir, 'linked'))
  await symlink(join(outside, 'file.txt'), join(dir, 'linked-file'))
  for (const path of [join(outside, 'file.txt'), join('..', outside.split('/').at(-1)!, 'file.txt'), 'linked/file.txt', 'linked-file', 'linked/missing/deeper/file.txt']) {
    for (const direction of ['undo', 'redo'] as const) {
      await writeFile(join(outside, 'file.txt'), 'outside\n')
      await writeFile(join(dir, 'local.txt'), 'inside\n')
      const kind = { type: direction === 'undo' ? 'add' : 'delete' } as const
      const local: FileChange = { path: 'local.txt', kind, diff: 'inside\n' }
      const other: FileChange = { path, kind, diff: 'outside\n' }
      const changes = direction === 'undo' ? [other, local] : [local, other]
      await assert.rejects(applyTurn(dir, turnOf([fileChange(dir, changes)]), direction), RevertError)
      assert.equal(await readFile(join(outside, 'file.txt'), 'utf8'), 'outside\n')
      assert.equal(await readFile(join(dir, 'local.txt'), 'utf8'), 'inside\n')
    }
  }
})

test('turn creation refuses a dangling link and preserves its destination', async (t) => {
  const dir = await repo()
  const outside = await mkdtemp(join(tmpdir(), 'hd-turn-outside-'))
  t.after(() => Promise.all([dir, outside].map((path) => rm(path, { recursive: true, force: true }))))
  await mkdir(join(dir, 'nested'))
  await symlink(join(outside, 'missing.txt'), join(dir, 'nested', 'file.txt'))
  const turn = turnOf([fileChange(dir, [{ path: 'nested/file.txt', kind: { type: 'delete' }, diff: 'recorded\n' }])])
  await assert.rejects(revertTurn(dir, turn), RevertError)
  await assert.rejects(stat(join(outside, 'missing.txt')), { code: 'ENOENT' })
})

test('turn creation leaves a file that appears just before the exclusive open untouched', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(await realpath(dir), 'gone.txt')
  await rm(path)
  const fsp = createRequire(import.meta.url)('node:fs/promises') as { open: typeof open }
  const original = fsp.open
  let appeared = false
  fsp.open = async (file, flags, mode) => {
    if (!appeared && String(file) === path && (Number(flags) & constants.O_CREAT) !== 0) {
      appeared = true
      await writeFile(path, 'newer contents\n')
    }
    return original(file, flags, mode)
  }
  syncBuiltinESMExports()
  t.after(() => { fsp.open = original; syncBuiltinESMExports() })
  const turn = turnOf([fileChange(dir, [{ path: 'gone.txt', kind: { type: 'delete' }, diff: 'bye\n' }])])
  await assert.rejects(revertTurn(dir, turn), RevertError)
  assert.equal(appeared, true)
  assert.equal(await readFile(path, 'utf8'), 'newer contents\n')
})

test('turn paths are checked before applying an aggregated diff', async (t) => {
  const dir = await repo()
  const outside = await mkdtemp(join(tmpdir(), 'hd-turn-outside-'))
  t.after(() => Promise.all([dir, outside].map((path) => rm(path, { recursive: true, force: true }))))
  await writeFile(join(dir, 'a.txt'), 'one\nchanged\nthree\n')
  const diff = await git(dir, 'diff')
  const turn = turnOf([fileChange(dir, [{ path: join(outside, 'file.txt'), kind: { type: 'update' }, diff: '' }])], diff)
  await assert.rejects(revertTurn(dir, turn), RevertError)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\nchanged\nthree\n')
})

test('a turn outside the repository remains unproven by commit lookup', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const turn = turnOf([fileChange(dir, [{ path: join(dir, '..', 'outside.txt'), kind: { type: 'add' }, diff: 'recorded\n' }])])
  assert.equal(await turnCommit(dir, turn), null)
})

test('undo and redo preserve a recorded UTF-8 BOM in file contents', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'bom.txt')
  const content = '\uFEFFtext\n'
  await writeFile(path, content)
  const turn = turnOf([fileChange(dir, [{ path: 'bom.txt', kind: { type: 'add' }, diff: content }])])

  assert.deepEqual(await revertTurn(dir, turn), ['bom.txt'])
  await assert.rejects(stat(path), { code: 'ENOENT' })
  assert.deepEqual(await reapplyTurn(dir, turn), ['bom.txt'])
  assert.deepEqual(await readFile(path), Buffer.from(content))
  assert.deepEqual(await revertTurn(dir, turn), ['bom.txt'])
  await assert.rejects(stat(path), { code: 'ENOENT' })
})

test('a refused undo removes the BOM file it restored before the refusal', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const restored = join(dir, 'bom.txt')
  await writeFile(join(dir, 'new.txt'), 'changed since the turn\n')
  const turn = turnOf([fileChange(dir, [
    { path: 'new.txt', kind: { type: 'add' }, diff: 'recorded\n' },
    { path: 'bom.txt', kind: { type: 'delete' }, diff: '\uFEFFtext\n' },
  ])])
  let refusal: RevertError | undefined
  await assert.rejects(revertTurn(dir, turn), (error: unknown) => {
    assert.ok(error instanceof RevertError)
    refusal = error
    return true
  })

  await assert.rejects(stat(restored), { code: 'ENOENT' })
  assert.deepEqual(refusal!.reverted, [])
  assert.equal(refusal!.wireData, undefined)
  assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'changed since the turn\n')
})

test('reverts an update, an add and a delete from the reported changes', async () => {
  const dir = await repo()
  try {
    // The agent's edits, as it reported them.
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
        { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: 'bye\n' },
      ]),
    ])
    const reverted = await revertTurn(dir, turn)
    assert.deepEqual(reverted.sort(), ['a.txt', 'gone.txt', 'new.txt'])
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n')
    assert.equal(await readFile(join(dir, 'gone.txt'), 'utf8'), 'bye\n')
    await assert.rejects(stat(join(dir, 'new.txt')))
    assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('uses the aggregated diff when the turn has one, all or nothing', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await git(dir, 'add', '-N', 'new.txt')
    const diff = await git(dir, 'diff')
    await git(dir, 'reset', '-q')
    const turn = turnOf(
      [fileChange(dir, [{ path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '' }, { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' }])],
      diff,
    )
    await revertTurn(dir, turn)
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n')
    await assert.rejects(stat(join(dir, 'new.txt')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('refuses when the user edited the file since, and takes back what it had already put back', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh, then edited by hand\n')
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
      ]),
    ])
    await assert.rejects(revertTurn(dir, turn), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.match(error.message, /Stopped at new\.txt: it has been edited since.*Nothing was changed\./)
      assert.deepEqual(error.reverted, [])
      assert.equal((error as { wireData?: unknown }).wireData, undefined)
      return true
    })
    // The hand edit is untouched, and so is the agent's update: the pass put
    // a.txt back first, then took that back when it stopped at new.txt, so the
    // turn is whole and the card can still offer Undo.
    assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'fresh, then edited by hand\n')
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a refusal that left files changed says which on the wire, and one that left none says nothing', () => {
  // Only a pass whose own take-back failed leaves files changed; the card
  // reads this list to keep itself on screen for a half-changed turn.
  assert.deepEqual(new RevertError('Stopped.', ['a.txt']).wireData, { reverted: ['a.txt'] })
  assert.equal(new RevertError('Stopped. Nothing was changed.', []).wireData, undefined)
})

test('a refusal before changing any file has no reverted wire data', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'new.txt'), 'edited by hand\n')
    const turn = turnOf([
      fileChange(dir, [{ path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' }]),
    ])
    await assert.rejects(applyTurn(dir, turn, 'undo'), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.equal(error.reverted.length, 0)
      assert.equal((error as { wireData?: unknown }).wireData, undefined)
      return true
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('redo writes the same edits again, from the reported changes', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
        { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: 'bye\n' },
      ]),
    ])
    await revertTurn(dir, turn)
    const redone = await reapplyTurn(dir, turn)
    assert.deepEqual(redone.sort(), ['a.txt', 'gone.txt', 'new.txt'])
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
    assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'fresh\n')
    await assert.rejects(stat(join(dir, 'gone.txt')))
    // And back again: undo and redo are the same diff, either way round.
    await revertTurn(dir, turn)
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('redo uses the aggregated diff when the turn has one, all or nothing', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await git(dir, 'add', '-N', 'new.txt')
    const diff = await git(dir, 'diff')
    await git(dir, 'reset', '-q')
    const turn = turnOf(
      [fileChange(dir, [{ path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '' }, { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' }])],
      diff,
    )
    await revertTurn(dir, turn)
    await reapplyTurn(dir, turn)
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
    assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'fresh\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('redo refuses to overwrite what the user put in the way, and takes back what it had written', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
      ]),
    ])
    await revertTurn(dir, turn)
    // The user writes their own file where the agent's used to be.
    await writeFile(join(dir, 'new.txt'), 'mine now\n')
    await assert.rejects(reapplyTurn(dir, turn), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.match(error.message, /Stopped at new\.txt: it exists again.*Nothing was changed\./)
      assert.deepEqual(error.reverted, [])
      return true
    })
    // The user's file is untouched, and the update that went first is taken
    // back: the turn stays put back whole, so Redo is still on offer.
    assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'mine now\n')
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a turn without file changes cannot be reverted', async () => {
  const dir = await repo()
  try {
    await assert.rejects(revertTurn(dir, turnOf([])), RevertError)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('counts commits beyond origin/HEAD only when asked, and says null when it is unset', async () => {
  const dir = await repo()
  try {
    await checkout(dir, 'feature/x', { create: true })
    await writeFile(join(dir, 'b.txt'), 'b\n')
    await git(dir, 'add', 'b.txt')
    await git(dir, 'commit', '-q', '-m', 'work')
    await checkout(dir, 'main')
    await checkout(dir, 'feat/--x', { create: true })
    await checkout(dir, 'main')
    assert.equal((await listBranches(dir))[0]!.aheadOfBase, undefined)
    // No origin/HEAD: the base is unknown, whatever a local main says.
    const unset = await listBranches(dir, { withBase: true })
    assert.deepEqual(unset.map((branch) => branch.aheadOfBase), unset.map(() => null))
    await git(dir, 'update-ref', 'refs/remotes/origin/main', 'main')
    await git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    const counted = Object.fromEntries((await listBranches(dir, { withBase: true })).map((branch) => [branch.name, branch.aheadOfBase]))
    assert.deepEqual(counted, { main: 0, 'feat/--x': 0, 'feature/x': 1 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('lists branches with the current one marked, and checks out only on a clean tree', async () => {
  const dir = await repo()
  try {
    await checkout(dir, 'feature/x', { create: true })
    assert.equal((await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'feature/x')
    const branches = await listBranches(dir)
    assert.deepEqual(branches.map((branch) => [branch.name, branch.current]).sort(), [['feature/x', true], ['main', false]])

    await writeFile(join(dir, 'a.txt'), 'dirty\n')
    /* The refusal names what it is refusing over. It carried only a count,
       and the surface above it could then say no more than "the working tree
       may have uncommitted changes" — a guess about something this error
       already knew exactly. Removing a worktree has named the work it would
       discard since it was written. */
    await assert.rejects(checkout(dir, 'main'), (error: unknown) => {
      assert.ok(error instanceof DirtyTreeError)
      assert.match(error.message, /1 uncommitted change — a\.txt;/)
      assert.deepEqual(error.files, ['a.txt'])
      return true
    })
    assert.equal((await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'feature/x')
    await git(dir, 'checkout', '-q', '--', 'a.txt')
    await checkout(dir, 'main')
    assert.equal((await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main')
    await assert.rejects(checkout(dir, '--evil'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a deletion recorded with no content is not put back as an empty file', async () => {
  // #29: Codex reports a deleted file with an empty diff, and the undo wrote that back.
  const dir = await repo()
  try {
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
        { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: '' },
      ]),
    ])
    await assert.rejects(
      revertTurn(dir, turn),
      (error: unknown) => error instanceof RevertError && /gone\.txt: the agent recorded no content/.test(error.message),
    )
    // Refused before anything was touched: no empty gone.txt, and the added file still there.
    await assert.rejects(stat(join(dir, 'gone.txt')))
    assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'fresh\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a blank deletion refuses the whole undo, beside an update and a deletion that could be put back', async () => {
  // Round 2 of #153: the refusal was pinned beside an add; an update and a recorded deletion go no further either.
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: 'bye\n' },
        { path: join(dir, 'empty.txt'), kind: { type: 'delete' }, diff: '' },
      ]),
    ])
    await assert.rejects(revertTurn(dir, turn), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.match(error.message, /Cannot put back empty\.txt: the agent recorded no content for it/)
      assert.doesNotMatch(error.message, /gone\.txt/, 'only the deletion with nothing recorded is named')
      return true
    })
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n', 'the update was not undone')
    await assert.rejects(stat(join(dir, 'gone.txt')), 'nor the recorded deletion put back')
    await assert.rejects(stat(join(dir, 'empty.txt')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("redo leaves alone a file a blank deletion recorded nothing of, and says why (review of #153)", async () => {
  // Undo refuses a blank deletion up front; redo's side was not pinned.
  const dir = await repo()
  try {
    await writeFile(join(dir, 'kept.txt'), 'somebody wrote this\n')
    const turn = turnOf([fileChange(dir, [{ path: join(dir, 'kept.txt'), kind: { type: 'delete' }, diff: '' }])])
    await assert.rejects(reapplyTurn(dir, turn), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.match(error.message, /Stopped at kept\.txt: it can't be deleted again: the agent recorded nothing of it/)
      return true
    })
    assert.equal(await readFile(join(dir, 'kept.txt'), 'utf8'), 'somebody wrote this\n', 'nothing was deleted')
    // Review of #238, round 1: an empty file there matched the nothing recorded, and went.
    await writeFile(join(dir, 'kept.txt'), '')
    await assert.rejects(reapplyTurn(dir, turn), /can't be deleted again/)
    assert.equal(await readFile(join(dir, 'kept.txt'), 'utf8'), '', 'an empty file is left too')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('redo refuses a recorded deletion whose file was edited since, and deletes one that was not (review of #238, round 1)', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'kept.txt'), 'changed since\n')
    const turn = turnOf([fileChange(dir, [{ path: join(dir, 'kept.txt'), kind: { type: 'delete' }, diff: 'as the agent saw it\n' }])])
    await assert.rejects(reapplyTurn(dir, turn), /Stopped at kept\.txt: it has been edited since the agent wrote it/)
    assert.equal(await readFile(join(dir, 'kept.txt'), 'utf8'), 'changed since\n')
    // The control: the file as the agent saw it is deleted again.
    await writeFile(join(dir, 'kept.txt'), 'as the agent saw it\n')
    await reapplyTurn(dir, turn)
    await assert.rejects(stat(join(dir, 'kept.txt')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the recoverable half of a turn goes back when asked, and the blank deletion is left alone (#237)', async () => {
  /* The refusal is right and stays the default. What it lacked was a second
     door: the updates and the recorded deletions in the same turn can still be
     put back, and the refusal already knew exactly what it would leave out. */
  const dir = await repo()
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([
      fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: 'bye\n' },
        { path: join(dir, 'empty.txt'), kind: { type: 'delete' }, diff: '' },
      ]),
    ])

    // The refusal names the file structurally, and says a way out exists
    // without the interface having to read English for it.
    await assert.rejects(applyTurn(dir, turn, 'undo'), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.deepEqual(error.unrecoverable, ['empty.txt'])
      assert.equal((error as { wireCode?: string }).wireCode, 'turnPartlyUnrecoverable')
      return true
    })
    // The control: the refusal moved nothing, as it always did.
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
    await assert.rejects(stat(join(dir, 'gone.txt')))

    const applied = await applyTurn(dir, turn, 'undo', { skipUnrecoverable: true })
    assert.deepEqual([...applied.files].sort(), ['a.txt', 'gone.txt'])
    assert.deepEqual(applied.skipped, ['empty.txt'], 'and it reports what it left out')
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n', 'the update went back')
    assert.equal(await readFile(join(dir, 'gone.txt'), 'utf8'), 'bye\n', 'and the recorded deletion')
    await assert.rejects(stat(join(dir, 'empty.txt')), 'the blank deletion was left, not written back empty')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a turn with nothing but a blank deletion has no recoverable half, and says so rather than reporting success', async () => {
  const dir = await repo()
  try {
    await rm(join(dir, 'gone.txt'))
    const turn = turnOf([fileChange(dir, [{ path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: '' }])])
    await assert.rejects(applyTurn(dir, turn, 'undo', { skipUnrecoverable: true }), (error: unknown) => {
      assert.ok(error instanceof RevertError)
      assert.match(error.message, /changed nothing else/)
      // No second door to offer, so no code inviting the interface to draw one.
      assert.equal((error as { wireCode?: string }).wireCode, undefined)
      return true
    })
    await assert.rejects(stat(join(dir, 'gone.txt')), 'and still nothing was written')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('patch headers normalize Windows backslashes so git apply succeeds (#461)', async () => {
  const dir = await repo()
  try {
    const subDir = join(dir, 'sub')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(subDir, { recursive: true })
    await writeFile(join(subDir, 'nested.txt'), 'first\nsecond\n')
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'add nested')

    await writeFile(join(subDir, 'nested.txt'), 'first\n2nd\n')

    // Simulate Windows relative path with backslashes
    const backslashPath = 'sub\\nested.txt'
    const turn = turnOf([
      fileChange(dir, [
        {
          path: backslashPath,
          kind: { type: 'update' },
          diff: '@@ -1,2 +1,2 @@\n first\n-second\n+2nd\n',
        },
      ]),
    ])

    const reverted = await revertTurn(dir, turn)
    assert.deepEqual(reverted, ['sub/nested.txt'])
    assert.equal(await readFile(join(subDir, 'nested.txt'), 'utf8'), 'first\nsecond\n')

    const redone = await reapplyTurn(dir, turn)
    assert.deepEqual(redone, ['sub/nested.txt'])
    assert.equal(await readFile(join(subDir, 'nested.txt'), 'utf8'), 'first\n2nd\n')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('turnCommit proves all edits in history without changing either index or working files', async () => {
  const dir = await repo()
  try {
    const turn = { ...turnOf([fileChange(dir, [
      { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
      { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
      { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: 'bye\n' },
    ])]), startedAt: Date.now() }
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    await rm(join(dir, 'gone.txt'))
    assert.equal(await turnCommit(dir, turn), null)
    await git(dir, 'add', 'a.txt')
    await git(dir, 'commit', '-qm', 'partial')
    assert.equal(await turnCommit(dir, turn), null)
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'complete')
    const sha = (await git(dir, 'rev-parse', 'HEAD')).trim()
    assert.equal(await turnCommit(dir, turn), sha)
    await writeFile(join(dir, 'a.txt'), 'later\n')
    await git(dir, 'add', 'a.txt')
    const before = await git(dir, 'diff', '--cached')
    assert.equal(await turnCommit(dir, turn), sha)
    assert.equal(await git(dir, 'diff', '--cached'), before)
    await git(dir, 'commit', '-qm', 'later')
    assert.equal(await turnCommit(dir, turn), sha)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

/** Commits everything at a minute of its own, so what came before a turn is older than the turn. */
const commitAt = async (dir: string, minute: number, message: string, ...more: string[]): Promise<{ sha: string; printed: string }> => {
  const date = `2026-01-01T00:0${minute}:00Z`
  await git(dir, 'add', '.')
  const { stdout } = await run('git', ['-C', dir, 'commit', '-m', message, ...more], { env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  return { sha: (await git(dir, 'rev-parse', 'HEAD')).trim(), printed: stdout }
}
const ran = (id: string, output: string): AgentItem =>
  ({ id, type: 'command', command: 'sh record.sh', cwd: '/', origin: 'agent', status: 'completed', actions: [], output, exitCode: 0, durationMs: 1 }) as unknown as AgentItem

test('a turn committed in parts names the commit that holds its edits and those Git printed in it', async () => {
  const dir = await repo()
  try {
    await commitAt(dir, 0, 'init', '--amend')
    // The commit just before the turn touched the same file, and is not the turn's.
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\nbefore\n')
    await commitAt(dir, 1, 'before the turn')
    const startedAt = Date.parse('2026-01-01T00:02:00Z')
    const edits = fileChange(dir, [
      { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,4 +1,4 @@\n one\n-two\n+2\n three\n before\n' },
      { path: join(dir, 'new.txt'), kind: { type: 'add' }, diff: 'fresh\n' },
    ])
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\nbefore\n')
    const first = await commitAt(dir, 3, 'the edit')
    // Somebody else's commit between them holds none of the turn's files.
    await writeFile(join(dir, 'theirs.txt'), 'theirs\n')
    await commitAt(dir, 4, 'somebody else')
    await writeFile(join(dir, 'new.txt'), 'fresh\n')
    const second = await commitAt(dir, 5, 'the new file')
    const alone = { sha: second.sha, commits: [second.sha], uncommitted: [] }
    assert.deepEqual(await turnCommits(dir, { ...turnOf([edits]), startedAt }), alone)
    assert.deepEqual(await turnCommits(dir, turnOf([edits])), alone)

    // A commit of files a command wrote holds no recorded edit; what Git printed during the turn names it.
    await writeFile(join(dir, 'a.test.txt'), 'checks\n')
    const third = await commitAt(dir, 6, 'the tests')
    await writeFile(join(dir, 'later.txt'), 'later\n')
    await commitAt(dir, 7, 'after the turn')
    const turn = { ...turnOf([edits, step('c1', 3, 'sh record.sh', first.printed), step('c2', 6, 'sh record.sh', third.printed)]), startedAt }
    assert.deepEqual(await turnCommits(dir, turn), { sha: second.sha, commits: [first.sha, second.sha, third.sha], uncommitted: [] })
    assert.equal(await turnCommit(dir, turn), second.sha)

    // Amended, the commit Git printed is in the history no more, and is not named.
    await git(dir, 'reset', '-q', '--hard', third.sha)
    await commitAt(dir, 8, 'the tests, again', '--amend')
    assert.deepEqual(await turnCommits(dir, turn), { sha: second.sha, commits: [first.sha, second.sha], uncommitted: [] })
    // With the commit of its edits gone, a commit of other files claims nothing.
    await git(dir, 'reset', '-q', '--hard', first.sha)
    assert.equal(await turnCommits(dir, { ...turn, items: [edits, step('c2', 6, 'sh record.sh', third.printed)] }), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

const at = (minute: number, second = 0): number => Date.parse(`2026-01-01T00:0${minute}:00Z`) + second * 1000
/** A step that ran a command at a minute of its own, and what it said. */
const step = (id: string, minute: number, command: string, output = ''): AgentItem =>
  ({ ...ran(id, output), command, startedAt: at(minute, -1), completedAt: at(minute, 2) }) as unknown as AgentItem

test('two quiet commits hold the work of a turn whose new file a command changed before the first', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await commitAt(dir, 0, 'init', '--amend')
  const created = fileChange(dir, [{ path: join(dir, 'order.test.txt'), kind: { type: 'add' }, diff: 'as written\n' }])
  // A formatter ran on it since, so the text the edit recorded is in no commit.
  await writeFile(join(dir, 'order.test.txt'), 'as formatted\nand longer\n')
  await writeFile(join(dir, 'a.txt'), 'by a command\n')
  const first = await commitAt(dir, 3, 'Search puts the title first')
  await writeFile(join(dir, 'gone.txt'), 'by a command\n')
  const second = await commitAt(dir, 4, 'Read only what came back')
  await writeFile(join(dir, 'later.txt'), 'the person\n')
  await commitAt(dir, 6, 'the person, after the turn')
  const turn = {
    ...turnOf([created, step('c1', 3, 'git add . && git commit -q -F message.txt; git log --oneline -1', `${first.sha.slice(0, 9)} Search puts the title first\n`), step('c2', 4, 'git commit -qam "Read only what came back"')]),
    startedAt: at(2), completedAt: at(5),
  }
  assert.deepEqual(await turnCommits(dir, turn), { sha: first.sha, commits: [first.sha, second.sha], uncommitted: [] })

  // The same history without a step that commits proves nothing.
  assert.equal(await turnCommits(dir, { ...turn, items: [created, step('c1', 3, 'npm test')] }), null)
  // Nor does a commit of other files: the turn's own edit is not in it.
  assert.equal(await turnCommits(dir, { ...turn, items: [created, step('c2', 4, 'git commit -qam "Read only what came back"')] }), null)
  // An edit made after the commit that touched the file is not in that commit.
  assert.equal(await turnCommits(dir, { ...turn, items: [step('c1', 3, 'git commit -qam "Search puts the title first"'), created] }), null)
  // A conversation in a folder below the root, and an agent whose shell is a tool call, read the same.
  await mkdir(join(dir, 'sub'))
  const call = { id: 'c1', type: 'toolCall', tool: 'shell', source: { kind: 'builtin' }, status: 'completed', args: { command: 'git commit -qam "Search puts the title first"' }, startedAt: at(3), completedAt: at(3, 2) } as unknown as AgentItem
  assert.deepEqual((await turnCommits(join(dir, 'sub'), { ...turn, items: [created, call] }))?.commits, [first.sha])
})

test('a step names only its own commit when somebody else commits in the same moment', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await commitAt(dir, 0, 'init', '--amend')
  await writeFile(join(dir, 'theirs.txt'), 'theirs\n')
  await commitAt(dir, 3, 'somebody else')
  await writeFile(join(dir, 'mine.txt'), 'formatted\n')
  const mine = await commitAt(dir, 3, 'my own work')
  const created = fileChange(dir, [{ path: join(dir, 'mine.txt'), kind: { type: 'add' }, diff: 'as written\n' }])
  const turn = { ...turnOf([created, step('c1', 3, 'git commit -qam "my own work"')]), startedAt: at(2), completedAt: at(5) }
  assert.deepEqual((await turnCommits(dir, turn))?.commits, [mine.sha])
  // Showing both, it asked for one: neither is proven.
  const log = (await git(dir, 'log', '--oneline', '-2'))
  assert.equal(await turnCommits(dir, { ...turn, items: [created, step('c1', 3, 'git commit -q -F message.txt; git log --oneline -2', log)] }), null)
})

/** A step as an agent's own replay gives it back: the command, and no times. */
const replayed = (id: string, command: string): AgentItem => ({ ...ran(id, ''), command }) as unknown as AgentItem
/** A repository in which a turn's new file was formatted before it was committed, so only a step can prove the commit. */
const formatted = async (t: { after: (fn: () => Promise<void>) => void }): Promise<{ dir: string; created: AgentItem }> => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await commitAt(dir, 0, 'init', '--amend')
  await writeFile(join(dir, 'order.test.txt'), 'as formatted\nand longer\n')
  return { dir, created: fileChange(dir, [{ path: join(dir, 'order.test.txt'), kind: { type: 'add' }, diff: 'as written\n' }]) }
}

test('a turn replayed without the times of its steps finds both commits by the subjects its commands name', async (t) => {
  const { dir, created } = await formatted(t)
  // The same subject before the turn is not the turn's.
  await git(dir, 'reset', '-q')
  await writeFile(join(dir, 'a.txt'), 'earlier\n')
  await git(dir, 'add', 'a.txt')
  await run('git', ['-C', dir, 'commit', '-qm', 'Read only what came back'], { env: { ...env, GIT_AUTHOR_DATE: '2026-01-01T00:01:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:01:00Z' } })
  const first = await commitAt(dir, 3, 'Search puts the title first')
  await writeFile(join(dir, 'gone.txt'), 'by a command\n')
  const second = await commitAt(dir, 4, 'Read only what came back')
  await writeFile(join(dir, 'later.txt'), 'the person\n')
  await commitAt(dir, 6, 'the person, after the turn')
  const heredoc = replayed('c1', "git add order.test.txt && git commit -q -F - <<'E'\nSearch puts the title first\n\nAn exact title and one that only begins with it scored the same.\nE\ngit status --short")
  const quoted = replayed('c2', 'git add gone.txt && git commit -q -m "Read only what came back"')
  const turn = { ...turnOf([created, heredoc, quoted]), startedAt: at(2), completedAt: at(5) }
  assert.deepEqual(await turnCommits(dir, turn), { sha: first.sha, commits: [first.sha, second.sha], uncommitted: [] })
  // A command that names no subject, or asks for no commit, proves nothing.
  assert.equal(await turnCommits(dir, { ...turn, items: [created, replayed('c1', 'git commit -q --amend -F "$M"')] }), null)
  assert.equal(await turnCommits(dir, { ...turn, items: [created, replayed('c1', 'echo "Search puts the title first"')] }), null)
  // Nor does a commit made outside the turn's own time.
  assert.equal(await turnCommits(dir, { ...turn, startedAt: at(4), completedAt: at(5) }), null)
})

test('a step that names its commit is not cost it by a log that shows an earlier one as well', async (t) => {
  const { dir, created } = await formatted(t)
  const first = await commitAt(dir, 3, 'Search puts the title first')
  await writeFile(join(dir, 'gone.txt'), 'by a command\n')
  const second = await commitAt(dir, 4, 'Read only what came back')
  const log = `${second.sha.slice(0, 9)} Read only what came back\n${first.sha.slice(0, 9)} Search puts the title first\n`
  const steps = [
    { ...replayed('c1', 'git commit -qm "Search puts the title first"'), output: '' },
    { ...replayed('c2', 'git commit -qm "Read only what came back" && git log --oneline -2'), output: log },
  ] as AgentItem[]
  const turn = { ...turnOf([created, ...steps]), startedAt: at(2), completedAt: at(5) }
  assert.deepEqual(await turnCommits(dir, turn), { sha: first.sha, commits: [first.sha, second.sha], uncommitted: [] })
  // With no subject named, two ids for one commit asked still prove nothing.
  const unnamed = { ...steps[1], command: 'git commit -qF msg && git log --oneline -2' } as AgentItem
  assert.equal(await turnCommits(dir, { ...turn, items: [created, unnamed] }), null)
})

test('a turn without any time finds its commit when one commit in the history has the subject', async (t) => {
  const { dir, created } = await formatted(t)
  const made = await commitAt(dir, 3, 'Search puts the title first')
  const turn = turnOf([created, replayed('c1', "git commit -q -F - <<'E'\nSearch puts the title first\n\nWhy.\nE")])
  assert.deepEqual(await turnCommits(dir, turn), { sha: made.sha, commits: [made.sha], uncommitted: [] })
})

test('a subject two commits share proves nothing for a turn without any time', async (t) => {
  const { dir, created } = await formatted(t)
  await commitAt(dir, 3, 'Update')
  await writeFile(join(dir, 'a.txt'), 'other work\n')
  await commitAt(dir, 4, 'Update')
  assert.equal(await turnCommits(dir, turnOf([created, replayed('c1', 'git commit -qm "Update"')])), null)
  // Not even when the command asks for two, nor when the other one came in on a merged branch.
  assert.equal(await turnCommits(dir, turnOf([created, replayed('c1', 'git commit -qm "Update"; git commit -qm "Update"')])), null)
  await git(dir, 'reset', '-q', '--hard', 'HEAD~1')
  await git(dir, 'checkout', '-q', '-b', 'side', 'HEAD~1')
  await writeFile(join(dir, 'side.txt'), 'side\n')
  await commitAt(dir, 5, 'Update')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge side', 'side')
  assert.equal(await turnCommits(dir, turnOf([created, replayed('c1', 'git commit -qm "Update"')])), null)
})

test('a subject that is only part of a longer one proves nothing', async (t) => {
  const { dir, created } = await formatted(t)
  await commitAt(dir, 3, 'Fix')
  const times = { startedAt: at(2), completedAt: at(5) }
  for (const command of [
    'git commit -qm "Fix the login"', "git commit -qm 'Login: Fix'", 'git commit -qm "Fix\' the login"',
    "git commit -q -F - <<'E'\nFix the login\n\nThe Fix\nE", 'echo "Fix"; git commit -qm "Repair the login"',
  ]) {
    assert.equal(await turnCommits(dir, turnOf([created, replayed('c1', command)])), null, command)
    assert.equal(await turnCommits(dir, { ...turnOf([created, replayed('c1', command)]), ...times }), null, command)
  }
  assert.notEqual(await turnCommits(dir, turnOf([created, replayed('c1', 'git commit -qm "Fix"')])), null)
})

test('a step without times never proves more commits than its command asks for', async (t) => {
  const { dir, created } = await formatted(t)
  await commitAt(dir, 3, 'Update')
  await writeFile(join(dir, 'a.txt'), 'somebody else\n')
  await commitAt(dir, 4, 'Update')
  assert.equal(await turnCommits(dir, { ...turnOf([created, replayed('c1', 'git commit -qm "Update"')]), startedAt: at(2), completedAt: at(5) }), null)
})

test('what a partly committed turn left uncommitted is named, and Undo refuses to touch the commit', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await commitAt(dir, 0, 'init', '--amend')
  await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
  const first = await commitAt(dir, 3, 'the edit')
  await writeFile(join(dir, 'gone.txt'), 'edited, not committed\n')
  const edit = (path: string, diff: string): AgentItem => fileChange(dir, [{ path, kind: { type: 'update' }, diff }])
  const turn = {
    ...turnOf([
      edit(join(dir, 'a.txt'), '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n'),
      // Made and removed again before the commit: nothing of it is left to commit.
      fileChange(dir, [{ path: join(dir, 'scratch.txt'), kind: { type: 'add' }, diff: 'scratch\n' }]),
      step('c1', 3, 'git commit -qam "the edit"'),
      edit(join(dir, 'gone.txt'), '@@ -1 +1 @@\n-bye\n+edited, not committed\n'),
      edit('/elsewhere/notes.txt', '@@ -1 +1 @@\n-a\n+b\n'),
    ]),
    startedAt: at(2), completedAt: at(5),
  }
  // The file outside the repository could never have been in the commit, so it is not named.
  const held = { sha: first.sha, commits: [first.sha], uncommitted: ['gone.txt'] }
  assert.deepEqual(await turnCommits(dir, turn), held)
  const runtime = runtimeId('demo')
  const id = sessionId('partly')
  const ctx = {
    runtimes: { resolve: () => ({ info: { id: runtime } }) },
    registry: { get: () => ({ runtime, session: { id, cwd: dir, turns: [turn] } }) },
    sessionIndex: { turnReverted: () => false, folderSince: () => undefined, folder: () => undefined },
  } as unknown as HostContext
  const params = { runtime, sessionId: id, turnId: turn.id }
  await assert.rejects(sessionMethods['session/revertTurn'](ctx, params), /Part of these edits is committed.*Changes/)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
})

test('a status Git cannot give costs the names left out, never the proof, and Undo still refuses', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, created } = await formatted(t)
  const made = await commitAt(dir, 3, 'Search puts the title first')
  const turn = { ...turnOf([created, step('c1', 3, 'git commit -qm "Search puts the title first"')]), startedAt: at(2), completedAt: at(5) }
  // A Git that reads everything but a status, as one that fails on a huge tree or does not answer in time does.
  await failingGit(t, 'status', REFUSES)
  // Not through `git`, whose environment was read before the PATH changed.
  await assert.rejects(run('git', ['-C', dir, 'status']))
  assert.deepEqual(await turnCommits(dir, turn), { sha: made.sha, commits: [made.sha], uncommitted: [], unread: true })
  await assert.rejects(undo(dir, turn), /These edits are committed/)
})

/** A press of Undo on this turn, in a chat of this folder. */
const undo = (dir: string, turn: Turn): Promise<unknown> => {
  const runtime = runtimeId('demo')
  const id = sessionId('pressed')
  const ctx = {
    runtimes: { resolve: () => ({ info: { id: runtime } }) },
    registry: { get: () => ({ runtime, session: { id, cwd: dir, turns: [turn] } }) },
    sessionIndex: { turnReverted: () => false, setTurnReverted: () => {}, folderSince: () => undefined, folder: () => undefined },
    audit: { append: () => {} },
  } as unknown as HostContext
  return sessionMethods['session/revertTurn'](ctx, { runtime, sessionId: id, turnId: turn.id })
}

test('a Git that never says what a commit holds is not taken for no commit', { skip: process.platform === 'win32' }, async (t) => {
  // Only a step proves this commit, so what it holds has to be read.
  const { dir, created } = await formatted(t)
  const made = await commitAt(dir, 3, 'Search puts the title first')
  const turn = { ...turnOf([created, step('c1', 3, 'git commit -qm "Search puts the title first"')]), startedAt: at(2), completedAt: at(5) }
  const restore = await failingGit(t, 'diff-tree', NEVER_ANSWERS)
  await assert.rejects(turnProof(dir, turn))
  await assert.rejects(undo(dir, turn), /Git did not answer/)
  await restore()
  assert.equal((await turnProof(dir, turn))?.sha, made.sha)
})

for (const [command, ends, how] of [
  ['log', REFUSES, 'refuses to read the history'],
  ['rev-parse', NEVER_ANSWERS, 'never says where the repository is'],
  ['apply', NEVER_ANSWERS, 'never says whether the edits are in a commit'],
] as const) {
  test(`a Git that ${how} is not taken for no commit, and Undo writes nothing`, { skip: process.platform === 'win32' }, async (t) => {
    const { dir, write, edit } = await shared(t)
    await write({ 2: 'two' })
    const made = await commitAt(dir, 3, 'the turn')
    const turn = { ...turnOf([edit, step('c1', 3, 'git commit -qam "the turn"')]), startedAt: at(2), completedAt: at(5) }
    const restore = await failingGit(t, command, ends)
    await assert.rejects(turnProof(dir, turn))
    await assert.rejects(undo(dir, turn), /Git did not answer/)
    assert.match(await readFile(join(dir, 'a.txt'), 'utf8'), /two/)
    await restore()
    assert.equal((await turnProof(dir, turn))?.sha, made.sha)
  })
}

test('a Git too old for the history search proves nothing, as before, and does not stop Undo', { skip: process.platform === 'win32' }, async (t) => {
  const { dir, write, edit } = await shared(t)
  await write({ 2: 'two' })
  await commitAt(dir, 3, 'the turn')
  const turn = { ...turnOf([edit]), startedAt: at(2), completedAt: at(5) }
  await failingGit(t, 'log', 'echo "fatal: unrecognized argument: --since-as-filter=@1" >&2; exit 128')
  assert.equal(await turnProof(dir, turn), null)
  await undo(dir, turn)
  assert.doesNotMatch(await readFile(join(dir, 'a.txt'), 'utf8'), /two/)
})

test('a commit is searched for only from where HEAD was, when that is told, and a search stops when asked', async (t) => {
  const { dir, write, edit } = await shared(t)
  const start = (await git(dir, 'rev-parse', 'HEAD')).trim()
  await write({ 2: 'two' })
  const made = await commitAt(dir, 3, 'the turn')
  await writeFile(join(dir, 'other.txt'), 'other\n')
  const later = await commitAt(dir, 4, 'other work')
  const turn = { ...turnOf([edit]), startedAt: at(2), completedAt: at(5) }
  assert.equal((await turnProof(dir, turn))?.sha, made.sha)
  assert.equal((await turnProof(dir, turn, { from: start }))?.sha, made.sha)
  // Already looked at with that commit in HEAD: nothing after it holds the edits for the first time.
  assert.equal(await turnProof(dir, turn, { from: later.sha }), null)
  await assert.rejects(turnProof(dir, turn, { stopped: () => true }))
})

/** A file long enough for two edits that leave each other alone, and the turn that changed its second line. */
const shared = async (t: { after: (fn: () => Promise<void>) => void }) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const lines = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
  const write = (changed: Record<number, string>) => writeFile(join(dir, 'a.txt'), lines.map((line, index) => `${changed[index + 1] ?? line}\n`).join(''))
  await write({})
  await commitAt(dir, 0, 'init', '--amend')
  const edit = fileChange(dir, [{ path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n 1\n-2\n+two\n 3\n' }])
  return { dir, write, edit }
}

test("an older turn without a start never claims a later turn's commit of its file", async (t) => {
  const { dir, write, edit } = await shared(t)
  await write({ 2: 'two' })
  const own = await commitAt(dir, 3, 'the turn')
  await write({ 2: 'two', 9: 'nine' })
  await commitAt(dir, 5, 'a later turn')
  assert.deepEqual(await turnCommits(dir, turnOf([edit])), { sha: own.sha, commits: [own.sha], uncommitted: [] })
})

test("another agent's commit of the same file in the turn's time is not the turn's", async (t) => {
  const { dir, write, edit } = await shared(t)
  await write({ 9: 'nine' })
  await commitAt(dir, 3, 'the other agent, before the edit')
  await write({ 2: 'two', 9: 'nine' })
  const own = await commitAt(dir, 4, 'the turn')
  assert.deepEqual(await turnCommits(dir, { ...turnOf([edit]), startedAt: at(2), completedAt: at(5) }), { sha: own.sha, commits: [own.sha], uncommitted: [] })
})

test('a step that failed, or only reads the log, claims no commit somebody else made in its seconds', async (t) => {
  const { dir, created } = await formatted(t)
  const theirs = await commitAt(dir, 3, 'my work')
  const shown = `${theirs.sha.slice(0, 7)} my work\n`
  const times = { startedAt: at(2), completedAt: at(5) }
  const committing = step('c1', 3, 'pnpm test && git commit -qm "my work"', shown)
  for (const item of [
    { ...committing, status: 'failed' }, { ...committing, exitCode: 1 }, { ...committing, status: 'inProgress' },
    step('c1', 3, 'git log --oneline --grep commit', shown), step('c1', 3, 'echo "git commit"; git show --stat', shown),
  ] as AgentItem[]) assert.equal(await turnCommits(dir, { ...turnOf([created, item]), ...times }), null)
  // The verb is what follows git and its own options.
  for (const git of ['git', 'git -C . ', 'git -c "user.name=Jane Doe" --no-pager', 'cd . && GIT_EDITOR=true /usr/bin/git']) {
    assert.deepEqual((await turnCommits(dir, { ...turnOf([created, step('c1', 3, `${git} commit -qm "my work"`)]), ...times }))?.commits, [theirs.sha], git)
  }
})

test('a long command on one line is looked through at once', async (t) => {
  const { dir, created } = await formatted(t)
  const own = await commitAt(dir, 3, 'my work')
  const command = `printf %s '${';A=1;b=/git('.repeat(40_000)}' > lib.min.js; git commit -qm "my work"`
  const began = performance.now()
  const found = await turnCommits(dir, { ...turnOf([created, step('c1', 3, command)]), startedAt: at(2), completedAt: at(5) })
  assert.deepEqual(found?.commits, [own.sha])
  // Read again from every separator, half a megabyte takes far more than a minute.
  assert.ok(performance.now() - began < 15_000)
})

test('a log a step printed claims none of the commits it holds', async (t) => {
  const { dir, created } = await formatted(t)
  const theirs = await commitAt(dir, 3, 'their work')
  const times = { startedAt: at(2), completedAt: at(6) }
  const reads = step('c1', 5, 'tail agent.log', theirs.printed)
  assert.equal(await turnCommits(dir, { ...turnOf([created, reads]), ...times }), null)
  // Without the times of its steps, one that does not ask for a commit proves none, and an id shown is only a log's.
  const { startedAt: _start, completedAt: _end, ...untimed } = reads
  assert.equal(await turnCommits(dir, { ...turnOf([created, untimed as AgentItem]), ...times }), null)
  const nothing = { ...ran('c2', `${theirs.sha.slice(0, 7)} their work\n`), command: 'git commit -m "my work"; git log --oneline -1' } as AgentItem
  assert.equal(await turnCommits(dir, { ...turnOf([created, nothing]), ...times }), null)
  // What Git printed for a commit the step asked for does, also from two lines in a shell's quotes.
  for (const command of ['git commit -F msg', "/bin/zsh -lc 'git add order.test.txt\ngit commit -F msg'"]) {
    const own = { ...ran('c3', theirs.printed), command } as AgentItem
    assert.deepEqual((await turnCommits(dir, { ...turnOf([created, own]), ...times }))?.commits, [theirs.sha], command)
  }
  // Without `git commit` printing anything, the subject does.
  const quiet = replayed('c4', "/bin/zsh -lc 'git add order.test.txt\ngit commit -qm \"their work\"'")
  assert.deepEqual((await turnCommits(dir, { ...turnOf([created, quiet]), ...times }))?.commits, [theirs.sha])
})

test('what the turn edited again after it was staged is not committed, and what came after the turn is not its own', async (t) => {
  const { dir, created } = await formatted(t)
  await commitAt(dir, 3, 'my work')
  const file = join(dir, 'order.test.txt')
  await writeFile(file, 'edited again, never staged\n')
  const again = fileChange(dir, [{ path: file, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-as formatted\n+edited again, never staged\n' }])
  const turn = { ...turnOf([created, again, step('c1', 3, 'git commit -qm "my work"')]), startedAt: at(2), completedAt: at(5) }
  await utimes(file, at(2, 50) / 1000, at(2, 50) / 1000)
  assert.deepEqual((await turnCommits(dir, turn, { until: at(5) }))?.uncommitted, ['order.test.txt'])
  await writeFile(file, 'the next day\n')
  await utimes(file, at(9) / 1000, at(9) / 1000)
  assert.deepEqual((await turnCommits(dir, turn, { until: at(5) }))?.uncommitted, [])
})

test('a step that names no commit claims none of those made in its seconds', async (t) => {
  const { dir, created } = await formatted(t)
  await commitAt(dir, 3, 'from upstream')
  const turn = { ...turnOf([created, step('c1', 3, 'git commit -q -F msg && git rebase -q up')]), startedAt: at(2), completedAt: at(5) }
  assert.equal(await turnCommits(dir, turn), null)
  // Without any time, an id shown can be of any older commit.
  const { startedAt: _start, completedAt: _end, ...untimed } = turn
  const sha = (await git(dir, 'rev-parse', 'HEAD')).trim()
  assert.equal(await turnCommits(dir, { ...untimed, items: [created, { ...replayed('c1', 'git commit -q -F msg; git log --oneline -1'), output: `${sha.slice(0, 7)} from upstream\n` } as AgentItem] }), null)
})

test('a merge that brought the turn in proves it committed, and its files are not named as the turn\'s', async (t) => {
  const { dir, write, edit } = await shared(t)
  await git(dir, 'checkout', '-q', '-b', 'side')
  await writeFile(join(dir, 'theirs.txt'), 'theirs\n')
  await commitAt(dir, 3, 'other work of the branch')
  await write({ 2: 'two' })
  const own = await commitAt(dir, 4, 'the turn')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge side', 'side')
  const merge = (await git(dir, 'rev-parse', 'HEAD')).trim()
  const turn = { ...turnOf([edit]), startedAt: at(2), completedAt: at(5) }
  assert.deepEqual(await turnCommits(dir, turn), { sha: merge, commits: [], uncommitted: [] })
  // The step that made the commit still names it, on the branch it was made on.
  assert.deepEqual(await turnCommits(dir, { ...turn, items: [edit, step('c1', 4, 'git commit -qam "the turn"')] }), { sha: merge, commits: [own.sha], uncommitted: [] })
})

test('status distinguishes a repository before and after its first commit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-unborn-'))
  try {
    await git(dir, 'init', '-q', '-b', 'main')
    assert.equal((await status(dir))?.branch, 'main')
    assert.equal((await status(dir))?.headSha, null)
    await writeFile(join(dir, 'first.txt'), 'first\n')
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'first')
    assert.equal((await status(dir))?.headSha, (await git(dir, 'rev-parse', 'HEAD')).trim())
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('status names where a renamed file came from, on its staged entry and on the edit made after the move (#2455)', async () => {
  const dir = await repo()
  try {
    await git(dir, 'mv', 'a.txt', 'moved.txt')
    await writeFile(join(dir, 'moved.txt'), 'one\ntwo\nthree\nfour\n')
    const files = (await status(dir))?.files ?? []
    assert.deepEqual(files.filter((file) => file.path === 'moved.txt'), [
      { path: 'moved.txt', status: 'renamed', staged: true, origin: 'a.txt' },
      { path: 'moved.txt', status: 'modified', staged: false, origin: 'a.txt' },
    ])
    // Everything else carries no origin.
    await writeFile(join(dir, 'gone.txt'), 'changed\n')
    assert.equal((await status(dir))?.files.find((file) => file.path === 'gone.txt')?.origin, undefined)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('an untracked binary file reads as binary in the working tree diff, not as an empty file (#2453)', async () => {
  const dir = await repo()
  try {
    await writeFile(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]))
    const patch = await diff(dir)
    assert.match(patch, /^Binary files \/dev\/null and b\/logo\.png differ$/m)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a matching historical tree from before the turn is not proof of a new commit', async () => {
  const dir = await repo()
  try {
    await run('git', ['-C', dir, 'commit', '--amend', '--no-edit', '--date=2000-01-01T00:00:00Z'], {
      env: { ...env, GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' },
    })
    const turn = { ...turnOf([fileChange(dir, [
      { path: join(dir, 'a.txt'), kind: { type: 'add' }, diff: 'one\ntwo\nthree\n' },
    ])]), startedAt: Date.now() }
    assert.equal(await turnCommit(dir, turn), null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('proves a committed deletion without recorded contents and an empty added file', async () => {
  const dir = await repo()
  try {
    const turn = { ...turnOf([fileChange(dir, [
      { path: join(dir, 'gone.txt'), kind: { type: 'delete' }, diff: '' },
      { path: join(dir, 'empty.txt'), kind: { type: 'add' }, diff: '' },
    ])]), startedAt: Date.now() }
    await rm(join(dir, 'gone.txt'))
    await writeFile(join(dir, 'empty.txt'), '')
    assert.equal(await turnCommit(dir, turn), null)
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'record deletion and empty file')
    assert.equal(await turnCommit(dir, turn), (await git(dir, 'rev-parse', 'HEAD')).trim())
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the turn endpoint refuses committed Undo even from a card that has not refreshed', async () => {
  const dir = await repo()
  try {
    const turn = turnOf([fileChange(dir, [
      { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
    ])])
    const runtime = runtimeId('demo')
    const id = sessionId('committed-turn')
    const ctx = {
      runtimes: { resolve: () => ({ info: { id: runtime } }) },
      registry: { get: () => ({ runtime, session: { id, cwd: dir, turns: [turn] } }) },
      sessionIndex: { turnReverted: () => false, turnWork: () => [], folderSince: () => undefined, folder: () => undefined },
      lookForCommits: () => {},
      audit: { append: () => {} },
    } as unknown as HostContext
    const params = { runtime, sessionId: id, turnId: turn.id }
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha: null, reverted: false })
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'record turn')
    // Committed after the turn: nothing was kept of it, so the card still offers Undo, and Undo looks.
    assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha: null, reverted: false })
    await assert.rejects(sessionMethods['session/revertTurn'](ctx, params), /committed.*Repository/)
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
    assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

for (const aggregated of [false, true]) {
  test(`an untracked deletion cannot prove a partial commit (aggregated=${aggregated})`, async () => {
    const dir = await repo()
    try {
      const changes: FileChange[] = [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
        { path: join(dir, 'never-tracked.txt'), kind: { type: 'delete' }, diff: 'local contents\n' },
      ]
      const patch = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\ndiff --git a/never-tracked.txt b/never-tracked.txt\ndeleted file mode 100644\n--- a/never-tracked.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-local contents\n'
      const turn = { ...turnOf([fileChange(dir, changes)], aggregated ? patch : undefined), startedAt: Date.now() }
      await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
      await git(dir, 'add', 'a.txt')
      await git(dir, 'commit', '-qm', 'commit only tracked edit')
      await writeFile(join(dir, 'staged.txt'), 'leave staged\n')
      await git(dir, 'add', 'staged.txt')
      const index = await readFile(join(dir, '.git', 'index'))
      assert.equal(await turnCommit(dir, turn), null)
      assert.deepEqual(await readFile(join(dir, '.git', 'index')), index)
      assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\n2\nthree\n')
      await assert.rejects(stat(join(dir, 'never-tracked.txt')))
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
}

test('the kept answer of a turn is read with no agent, no chat loaded and no repository', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-commit-kept-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const runtime = runtimeId('demo')
  const id = sessionId('kept-turn')
  const index = new SessionIndex(join(home, 'sessions.sqlite'))
  t.after(() => index.close())
  const session = { runtime, id, cwd: join(home, 'gone'), turns: [], createdAt: 1, updatedAt: 2, status: { type: 'idle' as const } }
  index.upsert(session, { origin: 'desk' })
  const ctx = { runtimes: { resolve: () => ({ info: { id: runtime } }) }, sessionIndex: index, lookForCommits: () => {} } as unknown as HostContext
  const read = () => sessionMethods['session/turnCommit'](ctx, { runtime, sessionId: id, turnId: turnId('t1') })
  assert.deepEqual(await read(), { sha: null, reverted: false })
  assert.equal(index.turnBegan(runtime, id, 't1', 10), true)
  assert.equal(index.turnBegan(runtime, id, 't1', 20), false)
  assert.deepEqual(await read(), { sha: null, reverted: false })
  index.keepTurnCommits(runtime, id, 't1', { sha: 'abc1234', commits: ['abc1234'], before: ['notes.md'], head: 'def5678', said: { sha: 'abc1234' } })
  assert.deepEqual(await read(), { sha: 'abc1234', commits: ['abc1234'], before: ['notes.md'], reverted: false })
})

test('turn Undo survives reopening the session index and Redo clears it', async (t) => {
  const dir = await repo()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'a.txt')
  const runtime = runtimeId('demo')
  const id = sessionId('edited-chat')
  const turn = turnOf([fileChange(dir, [
    { path, kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
  ])])
  const session = { runtime, id, cwd: dir, turns: [turn], createdAt: 1, updatedAt: 2, status: { type: 'idle' as const } }
  const file = join(dir, '.git', 'sessions.sqlite')
  let index = new SessionIndex(file)
  t.after(() => index.close())
  index.upsert(session, { origin: 'desk' })
  let open = true
  const context = () => ({
    runtimes: { resolve: () => ({ info: { id: runtime } }) },
    registry: { get: () => open ? { runtime, session } : undefined },
    lookForCommits: () => {},
    transcripts: { recover: async () => session },
    sessionIndex: index,
    audit: { append: () => {} },
  }) as unknown as HostContext
  const params = { runtime, sessionId: id, turnId: turn.id }

  await writeFile(path, 'one\n2\nthree\n')
  await sessionMethods['session/revertTurn'](context(), params)
  assert.equal(await readFile(path, 'utf8'), 'one\ntwo\nthree\n')
  open = false
  index.close()
  index = new SessionIndex(file)
  assert.deepEqual(await sessionMethods['session/turnCommit'](context(), params), { sha: null, reverted: true })

  open = true
  await sessionMethods['session/revertTurn'](context(), { ...params, direction: 'redo' })
  assert.equal(await readFile(path, 'utf8'), 'one\n2\nthree\n')
  assert.deepEqual(await sessionMethods['session/turnCommit'](context(), params), { sha: null, reverted: false })
})
