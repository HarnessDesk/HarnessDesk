import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { runtimeId, sessionId, turnId, type AgentItem, type FileChange, type Turn } from '@harnessdesk/protocol'

import { diff, status } from '../src/git.js'
import { SessionIndex } from '../src/session-index.js'
import { TranscriptStore } from '../src/transcripts.js'
import { sessionMethods } from '../src/methods/sessions.js'
import type { HostContext } from '../src/methods/context.js'
import { DirtyTreeError, RevertError, applyTurn, checkout, listBranches, reapplyTurn, revertTurn, turnCommit } from '../src/git-ops.js'
import { ConfinedTree } from '../src/confined-tree.js'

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
      sessionIndex: { turnReverted: () => false },
      audit: { append: () => {} },
    } as unknown as HostContext
    const params = { runtime, sessionId: id, turnId: turn.id }
    await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
    assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha: null, reverted: false })
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'record turn')
    const sha = (await git(dir, 'rev-parse', 'HEAD')).trim()
    assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha, reverted: false })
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

for (const released of [false, true]) {
  test(`turn commit reads durable evidence without reopening a runtime (released=${released})`, async () => {
    const dir = await repo()
    const home = await mkdtemp(join(tmpdir(), 'hd-commit-stored-'))
    const transcripts = new TranscriptStore(join(home, 'transcripts'))
    try {
      const runtime = runtimeId('demo')
      const id = sessionId('stored-turn')
      const turn = turnOf([fileChange(dir, [
        { path: join(dir, 'a.txt'), kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three\n' },
      ])])
      transcripts.record({ id, runtime, cwd: dir, status: { type: 'idle' }, createdAt: 1, updatedAt: 2, itemsLoaded: true, turns: [turn] })
      const ctx = {
        runtimes: { resolve: () => ({ info: { id: runtime } }) },
        registry: { get: () => released ? undefined : { session: { cwd: dir, turns: [] } } },
        transcripts,
        sessionIndex: { turnReverted: () => false },
      } as unknown as HostContext
      const params = { runtime, sessionId: id, turnId: turn.id }
      await writeFile(join(dir, 'a.txt'), 'one\n2\nthree\n')
      assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha: null, reverted: false })
      await git(dir, 'add', '.')
      await git(dir, 'commit', '-qm', 'record stored turn')
      assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, params), { sha: (await git(dir, 'rev-parse', 'HEAD')).trim(), reverted: false })
      assert.deepEqual(await sessionMethods['session/turnCommit'](ctx, { ...params, turnId: turnId('unknown') }), { sha: null, reverted: false })
    } finally {
      await transcripts.close()
      await rm(home, { recursive: true, force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })
}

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
