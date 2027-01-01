import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import {
  checkoutCommit,
  cherryPick,
  commitAll,
  createTag,
  deleteBranch,
  deleteTag,
  diffRange,
  isAncestor,
  landedRevision,
  discardFiles,
  fetch,
  listRemotes,
  merge,
  mergeVerified,
  verifyMerge,
  patch,
  pull,
  pullRequestUrl,
  push,
  rebase,
  renameBranch,
  reset,
  revertCommit,
  stashApply,
  stashDrop,
  stageFiles,
  stashSave,
  setGitRunnerForTest,
  stoppedMerge,
  unstageFiles,
} from '../src/git-actions.js'
import { commentPrefixOf, concluding, concludingMessage, conflictMarkerSize, status } from '../src/git.js'
import { assertIgnoredFilesPreserved } from '../src/git-ignored.js'
import { withGitMutation } from '../src/git-mutation.js'
import { checkout } from '../src/git-ops.js'
import { trialMerge } from '../src/merge-back.js'
import { gitMethods } from '../src/methods/git.js'
import './fixtures/own-git.js'

/**
 * The write verbs against real repositories, one small repository per
 * property. The properties held are the module's own promises: partial
 * commits take exactly the named files, network verbs work against a local
 * bare remote and a first push sets upstream, a conflicted merge *stays*
 * with its files named while a conflicted rebase *aborts* leaving nothing,
 * hard reset erases and soft keeps, refusals arrive in words rather than
 * git's stderr, and a stash entry survives a conflicted apply.
 */

const run = promisify(execFile)
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Jane Doe',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Jane Doe',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
}
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', cwd, ...args], { env })).stdout

const sha = async (cwd: string, ref: string): Promise<string> => (await git(cwd, 'rev-parse', ref)).trim()

// Product verbs spawn git themselves, without the fixture helper's env.
// Give each repository its own synthetic identity, independent of the machine.
const configureIdentity = async (cwd: string): Promise<void> => {
  await git(cwd, 'config', 'user.name', 'Jane Doe')
  await git(cwd, 'config', 'user.email', 'dev@example.com')
}

const scratch: string[] = []
after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true })
})

const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-git-actions-'))
  scratch.push(dir)
  return dir
}

/** A one-commit repository on `main`, the floor every test builds on. */
const seedRepo = async (): Promise<string> => {
  const dir = await tempDir()
  await git(dir, 'init', '-q', '-b', 'main')
  await configureIdentity(dir)
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'root')
  return dir
}

/** A bare origin with one clone attached, for the network verbs. */
const seedRemote = async (): Promise<{ origin: string; work: string }> => {
  const origin = await tempDir()
  await git(origin, 'init', '-q', '--bare', '-b', 'main')
  const parent = await tempDir()
  const work = join(parent, 'work')
  await run('git', ['clone', '-q', origin, work], { env })
  await configureIdentity(work)
  await writeFile(join(work, 'a.txt'), 'one\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'root')
  await git(work, 'push', '-qu', 'origin', 'main')
  return { origin, work }
}

test('a change already on a branch is found whatever the branch is called, and never through a name that is not one', async () => {
  const dir = await seedRepo()
  const since = await sha(dir, 'HEAD')
  await writeFile(join(dir, 'a.txt'), 'the fix\n')
  await git(dir, 'commit', '-qam', 'the fix')
  const fix = await sha(dir, 'HEAD')
  for (const name of ['main', 'release+1', 'é/{{x}}']) {
    if (name !== 'main') await git(dir, 'branch', name)
    assert.equal(await landedRevision(dir, name, since, [{ from: since, to: fix }]), fix, name)
  }
  for (const name of ['gone', 'main~0', 'main^{commit}', '../heads/main', '-n1', '']) {
    assert.equal(await landedRevision(dir, name, since, [{ from: since, to: fix }]), null, name)
  }
})

// -------------------------------------------------------------- refusals

test('a merge over untracked files says which files and what to do, not just the colon', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  for (const name of ['one.txt', 'two.txt', 'three.txt']) await writeFile(join(dir, name), `${name} on side\n`)
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'side files')
  await git(dir, 'checkout', '-q', 'main')
  for (const name of ['one.txt', 'two.txt', 'three.txt']) await writeFile(join(dir, name), `${name} here, untracked\n`)
  await assert.rejects(merge(dir, 'side'), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /^Files in .* would be overwritten: one\.txt, three\.txt, two\.txt\. Move them before trying again\.$/)
    return true
  })
  // Refused, not half-done: the files are as they were.
  assert.equal(await readFile(join(dir, 'one.txt'), 'utf8'), 'one.txt here, untracked\n')
})

test('a merge over local changes names the file and what to do', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nside\n')
  await git(dir, 'commit', '-qam', 'side edit')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nmine, uncommitted\n')
  await assert.rejects(merge(dir, 'side'), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /Your local changes to the following files would be overwritten by merge: a\.txt\. Commit or stash those changes in the checkout being merged into, then merge again\.$/)
    return true
  })
})

// ------------------------------------------------------------------- commit

test('commitAll with paths commits exactly those files, untracked included', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(dir, 'new.txt'), 'fresh\n')
  await writeFile(join(dir, 'left-out.txt'), 'later\n')

  const { sha: committed } = await commitAll(dir, 'partial: a and new', ['a.txt', 'new.txt'])
  assert.equal(committed, await sha(dir, 'HEAD'))

  const shown = await git(dir, 'show', '--name-only', '--format=%s', 'HEAD')
  assert.ok(shown.includes('partial: a and new'))
  assert.ok(shown.includes('a.txt'))
  assert.ok(shown.includes('new.txt'))
  assert.ok(!shown.includes('left-out.txt'))
  // The file left out is still waiting, untracked.
  const status = await git(dir, 'status', '--porcelain')
  assert.ok(status.includes('left-out.txt'))
})

test('commitAll with paths handles Windows backslash paths (#460)', async () => {
  const dir = await seedRepo()
  const sub = join(dir, 'nested', 'deep')
  await mkdir(sub, { recursive: true })
  await writeFile(join(sub, 'file.txt'), 'content\n')
  await writeFile(join(dir, 'other.txt'), 'other\n')

  const backslashedPath = 'nested\\deep\\file.txt'
  const { sha: committed } = await commitAll(dir, 'commit with backslash path', [backslashedPath])
  assert.equal(committed, await sha(dir, 'HEAD'))

  const shown = await git(dir, 'show', '--name-only', '--format=%s', 'HEAD')
  assert.ok(shown.includes('commit with backslash path'))
  assert.ok(shown.includes('nested/deep/file.txt'))
  assert.ok(!shown.includes('other.txt'))

  // Also test committing a modified tracked file using backslash path:
  await writeFile(join(sub, 'file.txt'), 'modified content\n')
  await writeFile(join(dir, 'other.txt'), 'modified other\n')
  const { sha: secondCommit } = await commitAll(dir, 'commit modified backslash path', [backslashedPath])
  assert.equal(secondCommit, await sha(dir, 'HEAD'))

  const secondShown = await git(dir, 'show', '--name-only', '--format=%s', 'HEAD')
  assert.ok(secondShown.includes('commit modified backslash path'))
  assert.ok(secondShown.includes('nested/deep/file.txt'))
  assert.ok(!secondShown.includes('other.txt'))
})

test('commitAll without paths takes everything, and an empty tree refuses in words', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'b.txt'), 'b\n')
  await commitAll(dir, 'everything')
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')

  await assert.rejects(commitAll(dir, 'nothing here'), /Could not commit/)
  await assert.rejects(commitAll(dir, '   '), /needs a message/)
})

test('commitAll refuses an explicitly empty selection instead of widening to everything', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nedited\n')
  await assert.rejects(commitAll(dir, 'empty selection', []), /No files were chosen/)
  // Nothing moved: the edit is still waiting, uncommitted.
  assert.match(await git(dir, 'status', '--porcelain'), /a\.txt/)
})

/**
 * A repository mid-merge with its conflict resolved and staged — the state a
 * person is in when they press Commit — and an `AD` path beside it: added to
 * the index, then deleted from the working tree.
 */
const repoConcludingAMerge = async (): Promise<string> => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'a.txt'), 'side\n')
  await git(dir, 'commit', '-qam', 'side')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'commit', '-qam', 'main')
  await git(dir, 'merge', 'side').catch(() => {})
  await writeFile(join(dir, 'a.txt'), 'settled\n')
  await git(dir, 'add', 'a.txt')
  await writeFile(join(dir, 'ghost.txt'), 'x\n')
  await git(dir, 'add', 'ghost.txt')
  await rm(join(dir, 'ghost.txt'))
  return dir
}

test('status names what a commit here would conclude, and nothing when it would not (#248)', async () => {
  const plain = await seedRepo()
  assert.equal((await status(plain))?.concluding, null)

  assert.equal((await status(await repoConcludingAMerge()))?.concluding, 'merge')

  // A cherry-pick that conflicts: `CHERRY_PICK_HEAD`, and git refuses a
  // partial commit here too — "cannot do a partial commit during a cherry-pick".
  const picking = await seedRepo()
  await git(picking, 'checkout', '-qb', 'side')
  await writeFile(join(picking, 'a.txt'), 'side\n')
  await git(picking, 'commit', '-qam', 'side')
  await git(picking, 'checkout', '-q', 'main')
  await writeFile(join(picking, 'a.txt'), 'main\n')
  await git(picking, 'commit', '-qam', 'main')
  await git(picking, 'cherry-pick', 'side').catch(() => {})
  assert.equal((await status(picking))?.concluding, 'cherry-pick')

  /* A revert, which git would let a partial commit through — it never reads
     `REVERT_HEAD` — and which is reported all the same, because that commit
     clears the pseudo-ref and claims the whole revert while holding part. */
  const reverting = await seedRepo()
  await writeFile(join(reverting, 'a.txt'), 'second\n')
  await git(reverting, 'commit', '-qam', 'second')
  await git(reverting, 'revert', '--no-commit', 'HEAD')
  assert.equal((await status(reverting))?.concluding, 'revert')
})

test('status names the merge a checkout stopped in, so a pane that did not start it can abort it (#2442)', async () => {
  const merging = await repoConcludingAMerge()
  const read = await status(merging)
  assert.equal(read?.mergeHead, (await git(merging, 'rev-parse', 'MERGE_HEAD')).trim())
  // With the attempt, which tells this merge from the same one started again (#2558).
  assert.equal(typeof read?.mergeAttempt, 'string')
  assert.deepEqual(await stoppedMerge(merging), { branch: read?.branch ?? null, mergeHead: read?.mergeHead, attempt: read?.mergeAttempt })

  // Nothing underway, or something other than a merge: no merge to name.
  assert.equal((await status(await seedRepo()))?.mergeHead, null)
  assert.equal((await status(await seedRepo()))?.mergeAttempt, null)
  const reverting = await seedRepo()
  await writeFile(join(reverting, 'a.txt'), 'second\n')
  await git(reverting, 'commit', '-qam', 'second')
  await git(reverting, 'revert', '--no-commit', 'HEAD')
  assert.equal((await status(reverting))?.mergeHead, null)
})

test('a conclusion inside a linked worktree is found where git keeps it (#248)', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'a.txt'), 'side\n')
  await git(dir, 'commit', '-qam', 'side')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'commit', '-qam', 'main')

  const linked = join(await tempDir(), 'linked')
  await git(dir, 'worktree', 'add', '-q', '-b', 'work', linked, 'main')
  await git(linked, 'merge', 'side').catch(() => {})

  /* `.git` here is a *file*, and the merge's pseudo-ref lives under the main
     repository's `worktrees/<name>/` — so a check that opened
     `<root>/.git/MERGE_HEAD` would report an ordinary commit and send
     pathspecs into a merge. */
  assert.match(await readFile(join(linked, '.git'), 'utf8'), /^gitdir:/)
  assert.equal((await status(linked))?.concluding, 'merge')
})

test('a commit cannot be narrowed while a merge is being concluded (#248)', async () => {
  const dir = await repoConcludingAMerge()

  // The control, and the measurement the refusal stands on: git's own answer
  // to the shape the dialog used to send once an `AD` path was in the tree.
  await assert.rejects(
    run('git', ['-C', dir, 'commit', '-m', 'partial', '--', 'a.txt'], { env }),
    /cannot do a partial commit during a merge/,
  )
  await assert.rejects(commitAll(dir, 'partial', ['a.txt']), /cannot be narrowed to some files/)
  // Refused, not half-done: the merge is still there to conclude.
  assert.equal((await status(dir))?.concluding, 'merge')

  // The shape that concludes it, which is the one the dialog now sends.
  await commitAll(dir, 'settle the merge')
  assert.equal((await status(dir))?.concluding, null)
  assert.equal((await git(dir, 'rev-parse', 'HEAD^@')).trim().split('\n').length, 2)
})

test('a merge settled to what was already committed is concluded by a plain commit (#248)', async () => {
  /* The state no file list can show: a conflict resolved to the content HEAD
     already holds. Measured rather than assumed, because a surface that counts
     rows to decide whether a commit exists gets this one exactly wrong — the
     rows are gone and the commit is still owed. */
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'a.txt'), 'side\n')
  await git(dir, 'commit', '-qam', 'side')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'commit', '-qam', 'main')
  await git(dir, 'merge', 'side').catch(() => {})
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'add', 'a.txt')

  // git prints nothing, and is still holding the merge in its pseudo-ref.
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')
  const settled = await status(dir)
  assert.deepEqual(settled?.files, [])
  assert.equal(settled?.concluding, 'merge')

  // The commit the dialog now sends from that state, and git takes it.
  await commitAll(dir, 'settle the merge')
  assert.equal((await status(dir))?.concluding, null)
  // Two parents: the merge itself, not an empty commit standing beside it.
  assert.equal((await git(dir, 'rev-parse', 'HEAD^@')).trim().split('\n').length, 2)
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')
})

test('a partial commit of a rename carries both of its paths', async () => {
  const dir = await seedRepo()
  await git(dir, 'mv', 'a.txt', 'moved.txt')
  await writeFile(join(dir, 'bystander.txt'), 'left out\n')

  await commitAll(dir, 'partial: the rename alone', ['moved.txt'])

  // Both sides landed in the one commit — a rename, not a copy.
  const shown = await git(dir, 'show', '--name-status', '--no-renames', '--format=', 'HEAD')
  assert.match(shown, /A\tmoved\.txt/)
  assert.match(shown, /D\ta\.txt/)
  // Nothing of the old path lingers staged, and the bystander stayed out.
  const status = await git(dir, 'status', '--porcelain')
  assert.ok(!status.includes('a.txt'), `a.txt still in status:\n${status}`)
  assert.ok(status.includes('bystander.txt'))
})

// ------------------------------------------------------------ pull and push

test('push sets upstream on the first push and counts commits after', async () => {
  const { work } = await seedRemote()
  await git(work, 'checkout', '-qb', 'feature')
  await writeFile(join(work, 'f.txt'), 'feature\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'feature work')

  const first = await push(work)
  assert.match(first.summary, /Pushed feature to origin and set it to track origin\/feature/)

  await writeFile(join(work, 'f.txt'), 'feature more\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'more feature work')
  const second = await push(work)
  assert.match(second.summary, /Pushed 1 commit to origin\/feature/)
})

test('push refuses a checkout that has moved off the branch it was asked to push', async () => {
  const { origin, work } = await seedRemote()
  await git(work, 'checkout', '-qb', 'feature')
  await writeFile(join(work, 'f.txt'), 'feature\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'feature work')

  await assert.rejects(push(work, { branch: 'main' }), /on feature now, not main/)
  // Nothing went out: the remote never heard of the branch that was checked out.
  assert.equal((await git(origin, 'branch', '--list', 'feature')).trim(), '')
})

test('push waits for a checkout already underway, and then refuses the branch it left', async () => {
  const { origin, work } = await seedRemote()
  await git(work, 'checkout', '-qb', 'feature')
  await writeFile(join(work, 'f.txt'), 'feature\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'feature work')
  // Another host verb holds the checkout and switches it back to main.
  let entered!: () => void
  const inside = new Promise<void>((done) => { entered = done })
  let release!: () => void
  const gate = new Promise<void>((done) => { release = done })
  const switching = withGitMutation(work, async () => {
    entered()
    await gate
    await git(work, 'checkout', '-q', 'main')
  })
  await inside

  const pushing = push(work, { branch: 'feature' })
  await new Promise((done) => setTimeout(done, 200))
  release()
  await switching

  await assert.rejects(pushing, /on main now, not feature/)
  assert.equal((await git(origin, 'branch', '--list', 'feature')).trim(), '')
})

/** A `feature` branch that tracks `origin/main`, one commit ahead of it. */
const featureTrackingMain = async (): Promise<{ origin: string; work: string }> => {
  const { origin, work } = await seedRemote()
  await git(work, 'checkout', '-qb', 'feature', '--track', 'origin/main')
  await writeFile(join(work, 'f.txt'), 'feature\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'feature work')
  return { origin, work }
}

test('push leaves the destination to push.default: current creates the branch under its own name', async () => {
  const { origin, work } = await featureTrackingMain()
  await git(work, 'config', 'push.default', 'current')
  const originMain = (await git(origin, 'rev-parse', 'main')).trim()

  const pushed = await push(work, { branch: 'feature' })

  assert.equal((await git(origin, 'rev-parse', 'feature')).trim(), (await git(work, 'rev-parse', 'feature')).trim())
  assert.equal((await git(origin, 'rev-parse', 'main')).trim(), originMain, 'the upstream main was advanced')
  assert.match(pushed.summary, /Pushed feature to origin\/feature/)
})

test('push under simple refuses an upstream of another name with git\'s own reason', async () => {
  const { origin, work } = await featureTrackingMain()
  await git(work, 'config', 'push.default', 'simple')
  const originMain = (await git(origin, 'rev-parse', 'main')).trim()

  await assert.rejects(push(work, { branch: 'feature' }), /Could not push: .*upstream branch of your current branch does not match/s)

  assert.equal((await git(origin, 'rev-parse', 'main')).trim(), originMain, 'main was pushed anyway')
  await assert.rejects(git(origin, 'rev-parse', '--verify', '-q', 'feature'), Error, 'feature was pushed anyway')
})

test('push goes to the remote git would push to, not the one the branch tracks', async () => {
  for (const setting of ['branch.feature.pushRemote', 'remote.pushDefault'] as const) {
    const { origin, work } = await seedRemote()
    const fork = await tempDir()
    await git(fork, 'init', '-q', '--bare', '-b', 'main')
    await git(work, 'remote', 'add', 'fork', fork)
    await git(work, 'checkout', '-qb', 'feature')
    await writeFile(join(work, 'f.txt'), 'feature\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-qm', 'feature work')
    await git(work, 'push', '-qu', 'origin', 'feature')
    await writeFile(join(work, 'f.txt'), 'feature more\n')
    await git(work, 'commit', '-qam', 'more feature work')
    await git(work, 'config', setting, 'fork')
    const originFeature = (await git(origin, 'rev-parse', 'feature')).trim()

    const pushed = await push(work, { branch: 'feature' })

    assert.equal((await git(fork, 'rev-parse', 'feature')).trim(), (await git(work, 'rev-parse', 'feature')).trim(), `${setting}: nothing reached the fork`)
    assert.equal((await git(origin, 'rev-parse', 'feature')).trim(), originFeature, `${setting}: the tracked remote was pushed instead`)
    assert.match(pushed.summary, /fork\/feature/)
    assert.equal((await git(work, 'config', '--get', 'branch.feature.remote')).trim(), 'origin', `${setting}: the branch stopped tracking origin`)
  }
})

test('a first push with only a push remote set goes there and starts tracking it', async () => {
  for (const setting of ['branch.feature.pushRemote', 'remote.pushDefault'] as const) {
    const { origin, work } = await seedRemote()
    const fork = await tempDir()
    await git(fork, 'init', '-q', '--bare', '-b', 'main')
    await git(work, 'remote', 'add', 'fork', fork)
    await git(work, 'checkout', '-qb', 'feature')
    await writeFile(join(work, 'f.txt'), 'feature\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '-qm', 'feature work')
    await git(work, 'config', 'push.default', 'simple')
    await git(work, 'config', setting, 'fork')

    const pushed = await push(work, { branch: 'feature' })

    assert.equal((await git(fork, 'rev-parse', 'feature')).trim(), (await git(work, 'rev-parse', 'feature')).trim(), `${setting}: nothing reached the fork`)
    await assert.rejects(git(origin, 'rev-parse', '--verify', '-q', 'feature'), Error, `${setting}: origin got the branch`)
    assert.match(pushed.summary, /Pushed feature to fork and set it to track fork\/feature/)
    assert.equal((await git(work, 'rev-parse', '--abbrev-ref', 'feature@{u}')).trim(), 'fork/feature')
  }
})

test('pull brings a clean fast-forward down, and fetch reads the remote', async () => {
  const { work, other } = await incomingPull()
  await writeFile(join(other, 'a.txt'), 'one\ntwo\nthree\n')
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'from the other clone')

  const fetched = await fetch(work)
  assert.match(fetched.summary, /Fetched origin/)

  await writeFile(join(work, '.git', 'upload-pack-probe'),
    '#!/bin/sh\nprintf "contact\\n" >> "$0.log"\nexec git upload-pack "$@"\n')
  await git(work, 'config', 'remote.origin.uploadpack', 'sh .git/upload-pack-probe')
  const pulled = await pull(work)
  assert.equal(await readFile(join(work, '.git', 'upload-pack-probe.log'), 'utf8'), 'contact\n')
  assert.match(pulled.summary, /Pulled 1 commit/)
  assert.deepEqual(pulled.conflicts, [])
  assert.equal(await sha(work, 'HEAD'), await sha(other, 'HEAD'))
  assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')

  const again = await pull(work)
  assert.equal(again.summary, 'Already up to date.')
})

test('pull uses Git’s usual merge message for the commits it fetched', async () => {
  const { work, other } = await incomingPull()
  await git(other, 'commit', '--allow-empty', '-qm', 'upstream work')
  await git(work, 'config', 'pull.ff', 'false')
  let subject = ''
  setGitRunnerForTest(async (root, args) => {
    // The formatter omits heads already reachable from HEAD after the merge.
    if (args[0] === 'merge') subject = (await git(root, 'fmt-merge-msg', '--no-log', '-F', '.git/FETCH_HEAD')).trim()
    return git(root, ...args)
  })
  const outcome = await pull(work).finally(() => setGitRunnerForTest(null))

  assert.deepEqual(outcome.conflicts, [])
  assert.equal(await sha(work, 'HEAD^2'), await sha(other, 'HEAD'))
  assert.match(subject, /^Merge branch 'main' of /)
  assert.equal((await git(work, 'log', '-1', '--format=%s')).trim(), subject)
})

test('pull reports a failed fetch without changing the checkout', async () => {
  const { work, other } = await incomingPull()
  await git(work, 'remote', 'set-url', 'origin', join(other, 'missing'))
  const before = await sha(work, 'HEAD')
  const index = await git(work, 'write-tree')

  await assert.rejects(pull(work), /does not appear to be a git repository/i)
  assert.equal(await sha(work, 'HEAD'), before)
  assert.equal(await git(work, 'write-tree'), index)
  assert.equal(await readFile(join(work, 'a.txt'), 'utf8'), 'one\ntwo\n')
  assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')
  assert.equal(await concluding(work), null)
})

test('a conflicted pull stays in the tree with its files named', async () => {
  const { work, other } = await incomingPull()
  await writeFile(join(other, 'a.txt'), 'theirs\n')
  await git(other, 'add', '.')
  await git(other, 'commit', '-qm', 'their line')

  await writeFile(join(work, 'a.txt'), 'ours\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-qm', 'our line')

  const outcome = await pull(work)
  assert.deepEqual(outcome.conflicts, ['a.txt'])
  assert.match(outcome.summary, /1 conflict/)
  // The merge it stopped, as an abort of it names it.
  assert.deepEqual(outcome.stopped, { branch: 'main', mergeHead: (await git(work, 'rev-parse', 'MERGE_HEAD')).trim(), attempt: (await status(work))?.mergeAttempt })
  const content = await readFile(join(work, 'a.txt'), 'utf8')
  assert.ok(content.includes('<<<<<<<'))
})

const ignoreLocalSettings = async (root: string): Promise<void> => {
  await writeFile(join(root, '.gitignore'), '.env\nprivate/\n')
  await git(root, 'add', '.gitignore')
  await git(root, 'commit', '-qm', 'ignore local settings')
  await writeFile(join(root, '.env'), 'local settings\n')
}

const trackSettings = async (root: string): Promise<void> => {
  await writeFile(join(root, '.env'), 'incoming settings\n')
  await git(root, 'add', '-f', '.env')
  await git(root, 'commit', '-qm', 'add settings')
}

const incomingPull = async (): Promise<{ work: string; other: string }> => {
  const work = await seedRepo()
  await ignoreLocalSettings(work)
  const other = join(await tempDir(), 'other')
  await run('git', ['clone', '-q', work, other], { env })
  await git(work, 'remote', 'add', 'origin', other)
  await git(work, 'config', 'branch.main.remote', 'origin')
  await git(work, 'config', 'branch.main.merge', 'refs/heads/main')
  return { work, other }
}

for (const autoStash of [true, false]) {
  test(`pull honors the person's ${autoStash ? 'opt-in to' : 'opt-out of'} stashing local edits`, async () => {
    const { work, other } = await incomingPull()
    await git(work, 'config', 'pull.autoStash', String(autoStash))
    await git(work, 'config', 'merge.autoStash', String(!autoStash))
    await writeFile(join(work, 'a.txt'), 'local edit\none\ntwo\n')
    await writeFile(join(other, 'a.txt'), 'one\ntwo\nupstream edit\n')
    await git(other, 'commit', '-qam', 'upstream work')
    const before = await sha(work, 'HEAD')

    if (autoStash) {
      const outcome = await pull(work)
      assert.deepEqual(outcome.conflicts, [])
      assert.equal(await sha(work, 'HEAD'), await sha(other, 'HEAD'))
      assert.equal(await readFile(join(work, 'a.txt'), 'utf8'), 'local edit\none\ntwo\nupstream edit\n')
    } else {
      await assert.rejects(pull(work), /local changes.*would be overwritten/i)
      assert.equal(await sha(work, 'HEAD'), before)
      assert.equal(await readFile(join(work, 'a.txt'), 'utf8'), 'local edit\none\ntwo\n')
    }
  })
}

for (const divergent of [false, true]) {
  test(`pull keeps ignored settings when ${divergent ? 'merging divergent work' : 'fast-forwarding'}`, async () => {
    const { work, other } = await incomingPull()
    await trackSettings(other)
    if (divergent) await git(work, 'commit', '--allow-empty', '-qm', 'local work')
    const previous = await sha(work, 'HEAD')

    const refusal = await pull(work).catch((error: unknown) => error)
    assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')
    assert.ok(refusal instanceof Error)
    assert.match(refusal.message, /\.env\b/)
    assert.equal(await sha(work, 'HEAD'), previous)
    assert.equal(await stoppedMerge(work), null)
  })
}

for (const [setting, value] of [['branch.main.mergeOptions', '--ff-only'], ['pull.ff', 'only']] as const) {
  test(`pull keeps local work and ignored settings when ${setting} requires a fast-forward`, async () => {
    const { work, other } = await incomingPull()
    await git(other, 'commit', '--allow-empty', '-qm', 'upstream work')
    await git(work, 'commit', '--allow-empty', '-qm', 'local work')
    await git(work, 'config', setting, value)
    const previous = await sha(work, 'HEAD')

    await assert.rejects(pull(work), /not possible to fast-forward/i)
    assert.equal(await sha(work, 'HEAD'), previous)
    assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')
  })
}

test('pull gives Git’s own reason when there is no upstream to merge', async () => {
  const { work, other } = await incomingPull()
  await trackSettings(other)
  await git(work, 'config', '--unset', 'branch.main.merge')
  const before = await sha(work, 'HEAD')

  await assert.rejects(pull(work), /no tracking information/i)
  assert.equal(await sha(work, 'HEAD'), before)
  assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')
})

test('pull gives Git’s own reason when the checkout is detached', async () => {
  const { work, other } = await incomingPull()
  await trackSettings(other)
  await git(work, 'checkout', '--detach')
  const before = await sha(work, 'HEAD')

  await assert.rejects(pull(work), /not currently on a branch/i)
  assert.equal(await sha(work, 'HEAD'), before)
  assert.equal(await readFile(join(work, '.env'), 'utf8'), 'local settings\n')
})

test('creating and checking out a branch from History keeps ignored settings and leaves the name available for retry', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-qb', 'side', side)
  await trackSettings(side)
  const previous = await sha(dir, 'HEAD')
  const at = await sha(side, 'HEAD')
  const createBranch = gitMethods['git/createBranch']
  const ctx = { workspaces: { confineGitRoot: async () => dir } } as unknown as Parameters<typeof createBranch>[0]
  const params = { root: dir, name: 'settings', at, checkout: true }

  await assert.rejects(createBranch(ctx, params), /\.env\b/)
  assert.equal(await sha(dir, 'HEAD'), previous)
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  await assert.rejects(sha(dir, 'refs/heads/settings'))

  await rm(join(dir, '.env'))
  assert.deepEqual(await createBranch(ctx, params), { branch: 'settings' })
  assert.equal(await sha(dir, 'HEAD'), at)
})

for (const [verb, act] of [
  ['switching branches', (dir: string) => checkout(dir, 'side')],
  ['checking out a commit from History', async (dir: string) => checkoutCommit(dir, await sha(dir, 'side'))],
  ['merging a divergent branch from History', (dir: string) => merge(dir, 'side')],
  ['rebasing onto another branch', (dir: string) => rebase(dir, 'side')],
] as const) {
  test(`${verb} keeps the checkout's ignored settings`, async () => {
    const dir = await seedRepo()
    await ignoreLocalSettings(dir)
    const side = join(await tempDir(), 'side')
    await git(dir, 'worktree', 'add', '-qb', 'side', side)
    await trackSettings(side)
    // Release the branch so the branch switch exercises checkout itself.
    await git(dir, 'worktree', 'remove', side)
    await git(dir, 'commit', '--allow-empty', '-qm', 'local work')
    const previous = await sha(dir, 'HEAD')

    const refusal = await act(dir).catch((error: unknown) => error)
    assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
    assert.ok(refusal instanceof Error)
    assert.match(refusal.message, /\.env\b/)
    assert.equal(await sha(dir, 'HEAD'), previous)
    assert.equal((await git(dir, 'branch', '--show-current')).trim(), 'main')
    assert.equal(await concluding(dir), null)
  })
}

test('switching branches keeps ignored settings beside untracked notes', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  await git(dir, 'checkout', '-qb', 'side')
  await mkdir(join(dir, 'local'))
  await writeFile(join(dir, 'local', '.env'), 'incoming settings\n')
  await git(dir, 'add', '-f', 'local/.env')
  await git(dir, 'commit', '-qm', 'add shared settings')
  await git(dir, 'checkout', '-q', 'main')
  await mkdir(join(dir, 'local'), { recursive: true })
  await writeFile(join(dir, 'local', '.env'), 'local settings\n')
  await writeFile(join(dir, 'local', 'notes.txt'), 'local notes\n')

  await assert.rejects(checkout(dir, 'side'), /local\/\.env/)
  assert.equal(await readFile(join(dir, 'local', '.env'), 'utf8'), 'local settings\n')
  assert.equal(await readFile(join(dir, 'local', 'notes.txt'), 'utf8'), 'local notes\n')
  assert.equal((await git(dir, 'branch', '--show-current')).trim(), 'main')
})

test('a divergent merge can leave previously tracked settings alone while a switch would replace them', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  await trackSettings(dir)
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'README'), 'incoming documentation\n')
  await git(dir, 'add', 'README')
  await git(dir, 'commit', '-qm', 'update documentation')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'rm', '.env')
  await git(dir, 'commit', '-qm', 'stop tracking settings')
  await writeFile(join(dir, '.env'), 'local settings\n')

  await assert.rejects(checkout(dir, 'side'), /\.env\b/)
  const outcome = await merge(dir, 'side')
  assert.deepEqual(outcome.conflicts, [])
  assert.equal(await readFile(join(dir, 'README'), 'utf8'), 'incoming documentation\n')
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  assert.equal(await git(dir, 'ls-files', '--', '.env'), '')
})

for (const collides of [false, true]) test(collides
  ? 'a large incoming path listing still protects ignored settings'
  : 'a large incoming path listing does not block unrelated local settings', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  const blob = await sha(dir, 'HEAD:a.txt')
  const treeOf = async (entry: string, extra = ''): Promise<string> => {
    const building = run('git', ['-C', dir, 'mktree'], { env })
    // Two levels give over 32 MiB of paths without materializing any of them.
    building.child.stdin!.end(Array.from({ length: 420 }, (_, i) => `${entry}\t${'!'.repeat(100)}${i}\n`).join('') + extra)
    return (await building).stdout.trim()
  }
  const subtree = await treeOf(`100644 blob ${blob}`)
  const incoming = await treeOf(`040000 tree ${subtree}`, collides ? `100644 blob ${blob}\t.env\n` : '')

  const checked = assertIgnoredFilesPreserved(dir, [incoming])
  if (collides) await assert.rejects(checked, /Files in .* would be overwritten: \.env\./)
  else await checked
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
})

test('a merge keeps ignored files when the incoming branch replaces their directory', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  await mkdir(join(dir, 'private'))
  await writeFile(join(dir, 'private', 'settings'), 'local settings\n')
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-qb', 'side', side)
  await writeFile(join(side, 'private'), 'incoming file\n')
  await git(side, 'add', 'private')
  await git(side, 'commit', '-qm', 'add a file')
  await git(dir, 'commit', '--allow-empty', '-qm', 'local work')

  const refusal = await merge(dir, 'side').catch((error: unknown) => error)
  assert.equal(await readFile(join(dir, 'private', 'settings'), 'utf8'), 'local settings\n')
  assert.ok(refusal instanceof Error)
  assert.match(refusal.message, /private/)
})

test('a merge keeps ignored settings at the destination of a directory rename', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  await mkdir(join(dir, 'old'))
  await writeFile(join(dir, 'old', 'shared.txt'), 'shared\n')
  await git(dir, 'add', 'old/shared.txt')
  await git(dir, 'commit', '-qm', 'add a shared folder')
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-qb', 'side', side)
  await writeFile(join(side, 'old', '.env'), 'incoming settings\n')
  await git(side, 'add', '-f', 'old/.env')
  await git(side, 'commit', '-qm', 'add settings to the shared folder')
  await git(dir, 'mv', 'old', 'new')
  await git(dir, 'commit', '-qm', 'rename the shared folder')
  await git(dir, 'config', 'merge.directoryRenames', 'true')
  await writeFile(join(dir, 'new', '.env'), 'local settings\n')

  const refusal = await merge(dir, 'side').catch((error: unknown) => error)
  assert.equal(await readFile(join(dir, 'new', '.env'), 'utf8'), 'local settings\n')
  assert.ok(refusal instanceof Error)
  assert.match(refusal.message, /new\/\.env/)
})

test('a failed merge preview leaves the checkout ready and explains the refusal', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  const baseTree = await sha(dir, 'HEAD^{tree}')
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-qb', 'side', side)
  await writeFile(join(side, 'incoming.txt'), 'worktree changes\n')
  await git(side, 'add', 'incoming.txt')
  await git(side, 'commit', '-qm', 'worktree changes')
  await writeFile(join(dir, 'a.txt'), 'main checkout changes\n')
  await git(dir, 'commit', '-qam', 'main checkout changes')
  // Both tips are readable. The missing base tree stops the three-way preview.
  await rm(join(dir, '.git', 'objects', baseTree.slice(0, 2), baseTree.slice(2)))
  const before = await sha(dir, 'HEAD')

  const message = 'Git could not preview the merge. No checkout files were changed.'
  await assert.rejects(merge(dir, 'side'), { message })
  await assert.rejects(trialMerge(dir, 'main', 'side'), { message })
  assert.equal(await sha(dir, 'HEAD'), before)
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  assert.equal(await concluding(dir), null)
})

for (const verb of ['cherry-pick', 'revert', 'apply stash'] as const) {
  test(`History's ${verb} keeps ignored settings when applying a change that writes them`, async () => {
    const dir = await seedRepo()
    await ignoreLocalSettings(dir)
    // Set aside the fixture's local file while making the commit to apply.
    await rm(join(dir, '.env'))
    await git(dir, 'checkout', '-qb', 'side')
    await trackSettings(dir)
    const added = await sha(dir, 'HEAD')
    if (verb === 'revert') {
      await git(dir, 'rm', '.env')
      await git(dir, 'commit', '-qm', 'remove settings')
    } else {
      if (verb === 'apply stash') {
        await writeFile(join(dir, '.env'), 'stashed settings\n')
        await git(dir, 'stash', 'save', 'settings')
      }
      await git(dir, 'checkout', '-q', 'main')
    }
    const before = await sha(dir, 'HEAD')
    await writeFile(join(dir, '.env'), 'local settings\n')
    const writing = verb === 'cherry-pick' ? cherryPick(dir, added)
      : verb === 'revert' ? revertCommit(dir, before) : stashApply(dir, 'stash@{0}')

    const refusal = await writing.catch((error: unknown) => error)
    assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
    assert.ok(refusal instanceof Error)
    assert.match(refusal.message, /\.env\b/)
    assert.equal(await sha(dir, 'HEAD'), before)
    assert.equal(await concluding(dir), null)
    if (verb === 'apply stash') assert.ok(await sha(dir, 'stash@{0}'))
  })
}

test('rebasing keeps ignored settings even if a replayed commit tracks them only temporarily', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  await git(dir, 'branch', 'upstream')
  await trackSettings(dir)
  await git(dir, 'rm', '.env')
  await git(dir, 'commit', '-qm', 'stop tracking settings')
  const remote = join(await tempDir(), 'upstream')
  await git(dir, 'worktree', 'add', '-q', remote, 'upstream')
  await git(remote, 'commit', '--allow-empty', '-qm', 'upstream work')
  const before = await sha(dir, 'HEAD')
  await writeFile(join(dir, '.env'), 'local settings\n')

  const refusal = await rebase(dir, 'upstream').catch((error: unknown) => error)
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  assert.ok(refusal instanceof Error)
  assert.match(refusal.message, /\.env\b/)
  assert.equal(await sha(dir, 'HEAD'), before)
  assert.equal(await concluding(dir), null)
})

// --------------------------------------------------------- merge and rebase

test('rebase keeps ignored settings when the named upstream moves after the check', async () => {
  const dir = await seedRepo()
  await ignoreLocalSettings(dir)
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-qb', 'side', side)
  await git(side, 'commit', '--allow-empty', '-qm', 'checked upstream work')
  const checked = await sha(side, 'HEAD')
  await trackSettings(side)
  const moved = await sha(side, 'HEAD')
  const upstream = 'refs/remotes/origin/main'
  await git(dir, 'update-ref', upstream, checked)
  await writeFile(join(dir, 'local.txt'), 'local work\n')
  await git(dir, 'add', 'local.txt')
  await git(dir, 'commit', '-qm', 'local work')

  setGitRunnerForTest(async (root, args) => {
    if (args[0] === 'rebase' && args[1] !== '--abort') await git(root, 'update-ref', upstream, moved, checked)
    return git(root, ...args)
  })
  const outcome = await rebase(dir, 'origin/main').finally(() => setGitRunnerForTest(null))
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  assert.equal(await readFile(join(dir, 'local.txt'), 'utf8'), 'local work\n')
  assert.equal(await sha(dir, 'HEAD^'), checked)
  assert.equal(await sha(dir, upstream), moved)
  assert.equal(outcome.summary, 'Rebased onto origin/main.')
})

test('rebase onto an unchanged ancestor leaves previously tracked local settings alone', async () => {
  const dir = await seedRepo()
  await trackSettings(dir)
  await git(dir, 'checkout', '-qb', 'local')
  await git(dir, 'rm', '.env')
  await ignoreLocalSettings(dir)
  const before = await sha(dir, 'HEAD')

  const outcome = await rebase(dir, 'main')
  assert.equal(await readFile(join(dir, '.env'), 'utf8'), 'local settings\n')
  assert.equal(await sha(dir, 'HEAD'), before)
  assert.equal(outcome.summary, 'Rebased onto main.')
})

test('merge binds the expected destination in the host before changing Git', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'release')
  await assert.rejects(merge(dir, 'main', 'main'), /destination branch changed/)
})

test('a person can merge into a branch with a non-ASCII name and verify the result', async () => {
  const dir = await seedRepo()
  await git(dir, 'branch', '发布')
  await git(dir, 'branch', 'größe')
  await git(dir, 'checkout', '-qb', '試作')
  await git(dir, 'commit', '--allow-empty', '-qm', 'attempt')
  const commit = await sha(dir, 'HEAD')

  await git(dir, 'checkout', '-q', '发布')
  for (const branch of ['发布', 'größe']) {
    assert.deepEqual(await mergeVerified(dir, commit, branch, async () => () => {}), { branch, commit })
    assert.deepEqual(await verifyMerge(dir, '試作', branch), { branch, commit })
  }
  assert.equal((await git(dir, 'branch', '--show-current')).trim(), '发布')
})

test('a merge leaves the destination tip alone if the host cannot resolve its name', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'release+1')
  const before = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-qb', 'attempt')
  await git(dir, 'commit', '--allow-empty', '-qm', 'attempt')
  await git(dir, 'checkout', '-q', 'release+1')

  await assert.rejects(merge(dir, 'attempt', 'release+1'), /not a usable revision name/)
  assert.equal(await sha(dir, 'HEAD'), before)
})

test('merge returns the destination commit even when another checkout changes HEAD', async () => {
  const dir = await seedRepo()
  await git(dir, 'branch', 'release')
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'side.txt'), 'side\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'side work')
  const commit = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'main')
  setGitRunnerForTest(async (root, args) => {
    const output = await git(root, ...args)
    if (args[0] === 'merge') await git(root, 'checkout', '-q', 'release')
    return output
  })
  try {
    const result = await merge(dir, 'side')
    assert.deepEqual(result.merged, {branch:'main', commit})
    assert.notEqual(await sha(dir, 'HEAD'), commit)
  } finally { setGitRunnerForTest(null) }
})

for (const move of ['checkout before merge', 'reset after merge'] as const) {
  test(`merge captures its receipt before a competing ${move}`, async () => {
    const dir = await seedRepo()
    // Real commits with nothing in them to write: the look at the checkout is not scripted.
    const initial = await sha(dir, 'HEAD')
    const [merged, other] = await Promise.all(['merged', 'other'].map(async (name) => (await git(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', name)).trim())) as [string, string]
    let branch: string | null = 'main'
    let current = initial
    const refs = new Map([['main', initial]])
    const commands: string[] = []
    let competing: Promise<void> | undefined
    // Control the interleaving at the two gaps in the real host operation;
    // no clock, process load or live agent is involved.
    setGitRunnerForTest(async (root, args) => {
      commands.push(args.join(' '))
      if (args[0] === 'symbolic-ref') {
        const observed = branch
        if (move === 'checkout before merge') competing = checkoutCommit(root, other)
        return `${observed ?? ''}\n`
      }
      if (args[0] === 'rev-parse') {
        if (args[1] === 'HEAD') return `${current}\n`
        const ref = args.at(-1)!.replace(/\^\{commit\}$/, '')
        return `${ref === 'side' ? merged : ref === other ? other : refs.get(ref.replace('refs/heads/', ''))}\n`
      }
      if (args[0] === 'checkout') { branch = null; current = other; return '' }
      if (args[0] === 'reset') {
        current = other
        if (branch) refs.set(branch, current)
        return ''
      }
      if (args[0] === 'merge') {
        current = merged
        if (branch) refs.set(branch, current)
        if (move === 'reset after merge') {
          competing = reset(root, other, 'hard')
          // Let the reset's revision read settle before merge returns; a
          // serialized mutation must still wait for receipt capture.
          await Promise.resolve()
          await Promise.resolve()
        }
        return ''
      }
      // Nothing is configured here; Git says so with exit code 1.
      if (args[0] === 'config') throw Object.assign(new Error('unset'), { code: 1 })
      throw new Error(`Unexpected Git command: ${args.join(' ')}`)
    })
    try {
      const result = await merge(dir, 'side', 'main')
      await competing
      assert.deepEqual(result.merged, { branch: 'main', commit: merged })
      assert.equal(current, other, 'the competing mutation still completes')
      assert.ok(commands.findIndex(command => command.startsWith('merge ')) < commands.findIndex(command => /^(checkout|reset) /.test(command)))
    } finally { setGitRunnerForTest(null) }
  })
}

test('merge concludes cleanly or stays with named conflicts', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'side.txt'), 'side\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'side work')
  await git(dir, 'checkout', '-q', 'main')

  const clean = await merge(dir, 'side')
  assert.match(clean.summary, /Merged side/)
  assert.deepEqual(clean.conflicts, [])

  // Now a real conflict: both branches rewrite the same line.
  await git(dir, 'checkout', '-qb', 'clash', 'HEAD~1')
  await writeFile(join(dir, 'a.txt'), 'clash\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'clash line')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main line\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'main line')

  const conflicted = await merge(dir, 'clash')
  assert.deepEqual(conflicted.conflicts, ['a.txt'])
  assert.deepEqual(conflicted.stopped, { branch: 'main', mergeHead: (await git(dir, 'rev-parse', 'clash')).trim(), attempt: (await status(dir))?.mergeAttempt })
  // The merge is in progress, concluded by a commit — exactly what commitAll
  // without paths does.
  await writeFile(join(dir, 'a.txt'), 'settled\n')
  await commitAll(dir, 'settle the merge')
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')
})

test('a merge records the branch it was handed, not the commit it was pinned to', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'side.txt'), 'side\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'side work')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'main.txt'), 'main\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'main work')

  await merge(dir, 'side')
  assert.equal((await git(dir, 'log', '-1', '--format=%s')).trim(), "Merge branch 'side'")

  // Into any other branch git names the destination too.
  await git(dir, 'checkout', '-qb', 'topic', 'HEAD~1')
  await writeFile(join(dir, 'topic.txt'), 'topic\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'topic work')
  await merge(dir, 'side')
  assert.equal((await git(dir, 'log', '-1', '--format=%s')).trim(), "Merge branch 'side' into topic")

  // A commit id keeps git's own wording: there is no name to give it.
  const pinned = await sha(dir, 'main')
  await merge(dir, pinned)
  assert.equal((await git(dir, 'log', '-1', '--format=%s')).trim(), `Merge commit '${pinned}' into topic`)
})

test("a merge's destination follows the person's merge.suppressDest exactly as git does", async () => {
  const subjectAfterMerging = async (destination: string, config: [string, string][]): Promise<string> => {
    const dir = await seedRepo()
    for (const [key, value] of config) await git(dir, 'config', key, value)
    await git(dir, 'checkout', '-qb', 'side')
    await writeFile(join(dir, 'side.txt'), 'side\n')
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'side work')
    await git(dir, 'checkout', '-q', ...(destination === 'main' ? ['main'] : ['-b', destination, 'main']))
    await writeFile(join(dir, 'here.txt'), 'here\n')
    await git(dir, 'add', '.')
    await git(dir, 'commit', '-qm', 'destination work')
    await merge(dir, 'side')
    return (await git(dir, 'log', '-1', '--format=%s')).trim()
  }
  // An empty entry clears the default suppression, so even main is named.
  assert.equal(await subjectAfterMerging('main', [['merge.suppressDest', '']]), "Merge branch 'side' into main")
  // init.defaultBranch names new repositories' first branch; it suppresses nothing.
  assert.equal(await subjectAfterMerging('trunk', [['init.defaultBranch', 'trunk']]), "Merge branch 'side' into trunk")
  // git's own glob syntax, character classes included.
  assert.equal(await subjectAfterMerging('release/12', [['merge.suppressDest', 'release/[0-9]*']]), "Merge branch 'side'")
  // A destination's own merge options can rename it in the subject; the last one wins.
  assert.equal(
    await subjectAfterMerging('topic', [['branch.topic.mergeOptions', '--into-name=first --into-name custom']]),
    "Merge branch 'side' into custom",
  )
  // An explicitly empty override still names the destination: native Git
  // writes a subject ending in 'into', even on the normally suppressed main.
  for (const options of ['--into-name=', '--into-name ""', '--into-name=earlier --into-name ""']) {
    assert.equal(await subjectAfterMerging('main', [['branch.main.mergeOptions', options]]), "Merge branch 'side' into")
  }
  // Quoted as git quotes a config value of options; each subject is what git itself writes.
  for (const [options, subject] of [
    ["--into-name='my topic'", "Merge branch 'side' into my topic"],
    ['"--into-name" "a \\"b\\""', `Merge branch 'side' into a "b"`],
    ['--into-name=x\\ y', "Merge branch 'side' into x y"],
  ] as const) {
    assert.equal(await subjectAfterMerging('topic', [['branch.topic.mergeOptions', options]]), subject)
  }
})

test('a merge from a remote-tracking branch, and a conflicted one, keep the name', async () => {
  const { work } = await seedRemote()
  const other = join(await tempDir(), 'other')
  await run('git', ['clone', '-q', (await git(work, 'remote', 'get-url', 'origin')).trim(), other], { env })
  await configureIdentity(other)
  await writeFile(join(other, 'a.txt'), 'theirs\n')
  await git(other, 'commit', '-qam', 'theirs')
  await git(other, 'push', '-q')
  await writeFile(join(work, 'a.txt'), 'ours\n')
  await git(work, 'commit', '-qam', 'ours')
  await git(work, 'fetch', '-q')

  const outcome = await merge(work, 'origin/main')
  assert.deepEqual(outcome.conflicts, ['a.txt'])
  // The message waiting for the conclusion carries the name as well.
  const waiting = await readFile(join(work, '.git', 'MERGE_MSG'), 'utf8')
  assert.equal(waiting.split('\n')[0], "Merge remote-tracking branch 'origin/main'")
})

test("the commit that concludes a stopped merge starts from git's own message, without its comment lines (#2340)", async () => {
  const plain = await seedRepo()
  assert.equal(await concludingMessage(plain), null)

  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'clash')
  await writeFile(join(dir, 'a.txt'), 'clash\n')
  await git(dir, 'commit', '-qam', 'clash line')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main line\n')
  await git(dir, 'commit', '-qam', 'main line')
  assert.deepEqual((await merge(dir, 'clash')).conflicts, ['a.txt'])
  // What git left: the subject, then its list of conflicts as comment lines.
  assert.match(await readFile(join(dir, '.git', 'MERGE_MSG'), 'utf8'), /^# Conflicts:/m)
  assert.equal(await concludingMessage(dir), "Merge branch 'clash'")

  // A configured comment character is the one git strips.
  await git(dir, 'config', 'core.commentChar', ';')
  await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n; Conflicts:\n;\ta.txt\n# kept\n")
  assert.equal(await concludingMessage(dir), "Merge branch 'clash'\n\n# kept")

  // A comment string of more than one character (git 2.45+), under either name, is stripped whole.
  // An older git ignores `core.commentString`, which the next test covers against a stated version.
  const [major = 0, minor = 0] = ((await git(dir, '--version')).match(/(\d+)\.(\d+)/) ?? []).slice(1).map(Number)
  if (major > 2 || (major === 2 && minor >= 45)) {
    await git(dir, 'config', 'core.commentString', '//')
    await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n// Conflicts:\n//\ta.txt\n# kept\n/ kept too\n")
    assert.equal(await concludingMessage(dir), "Merge branch 'clash'\n\n# kept\n/ kept too")
    await git(dir, 'config', '--unset', 'core.commentString')
    await git(dir, 'config', 'core.commentChar', ';;')
    await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n;; Conflicts:\n;;\ta.txt\n; kept\n")
    assert.equal(await concludingMessage(dir), "Merge branch 'clash'\n\n; kept")
    // The two names are one setting to git, so the one set last is the one it uses.
    await git(dir, 'config', 'core.commentString', '%%')
    await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n%% Conflicts:\n;; kept\n")
    assert.equal(await concludingMessage(dir), "Merge branch 'clash'\n\n;; kept")
    // `auto` leaves the merge's comment lines in git's default `#`.
    await git(dir, 'config', '--unset', 'core.commentChar')
    await git(dir, 'config', 'core.commentString', 'auto')
    await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n# Conflicts:\n#\ta.txt\n")
    assert.equal(await concludingMessage(dir), "Merge branch 'clash'")
    await git(dir, 'config', '--unset', 'core.commentString')
  } else {
    // This git ignores the string and writes with the character set above.
    await git(dir, 'config', 'core.commentString', '//')
    await writeFile(join(dir, '.git', 'MERGE_MSG'), "Merge branch 'clash'\n\n; Conflicts:\n;\ta.txt\n// kept\n")
    assert.equal(await concludingMessage(dir), "Merge branch 'clash'\n\n// kept")
    await git(dir, 'config', '--unset', 'core.commentString')
  }

  // Concluded, there is nothing to start from.
  await writeFile(join(dir, 'a.txt'), 'settled\n')
  await commitAll(dir, 'settle the merge')
  assert.equal(await concludingMessage(dir), null)
})

test("a conflicted file's marker size is the one its attributes give git, from any folder of the repository (#2340)", async () => {
  const dir = await seedRepo()
  await mkdir(join(dir, 'docs'))
  await writeFile(join(dir, '.gitattributes'), '*.adoc conflict-marker-size=32\ndocs/odd.txt conflict-marker-size=lots\n')
  // The size the conflict was written at, which is what the parser has to read.
  await writeFile(join(dir, 'docs', 'guide.adoc'), 'base\n')
  await commitAll(dir, 'attributes')
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'docs', 'guide.adoc'), 'theirs\n')
  await git(dir, 'commit', '-qam', 'side')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'docs', 'guide.adoc'), 'mine\n')
  await git(dir, 'commit', '-qam', 'main')
  assert.deepEqual((await merge(dir, 'side')).conflicts, ['docs/guide.adoc'])
  assert.match(await readFile(join(dir, 'docs', 'guide.adoc'), 'utf8'), new RegExp(`^${'<'.repeat(32)} HEAD$`, 'm'))

  assert.equal(await conflictMarkerSize(dir, 'docs/guide.adoc'), 32)
  // The path is the one status gives, from the repository's top, wherever the session's folder is.
  assert.equal(await conflictMarkerSize(join(dir, 'docs'), 'docs/guide.adoc'), 32)
  // Unconfigured, or configured with something that is not a size: git's own seven.
  assert.equal(await conflictMarkerSize(dir, 'a.txt'), 7)
  assert.equal(await conflictMarkerSize(dir, 'docs/odd.txt'), 7)
  assert.equal(await conflictMarkerSize(await tempDir(), 'a.txt'), 7)
})

test('core.commentString counts only on a git that reads it, 2.45 and later (#2592)', () => {
  // As `git config -z --get-regexp` lists them: names lowercased, in the order they are set.
  const both = ['core.commentchar\n#', 'core.commentstring\n//']
  assert.equal(commentPrefixOf(both, [2, 45]), '//')
  assert.equal(commentPrefixOf(both, [3, 0]), '//')
  // Git 2.32–2.44 ignores the key, so the message it wrote used the character.
  assert.equal(commentPrefixOf(both, [2, 44]), '#')
  assert.equal(commentPrefixOf(both, [2, 32]), '#')
  assert.equal(commentPrefixOf(['core.commentchar\n;', 'core.commentstring\n//'], [2, 44]), ';')
  // With only the string set, an old git falls back to its default.
  assert.equal(commentPrefixOf(['core.commentstring\n//'], [2, 43]), '#')
  // A version that could not be read is taken to be a current one.
  assert.equal(commentPrefixOf(both, null), '//')
  assert.equal(commentPrefixOf([], [2, 50]), '#')
  assert.equal(commentPrefixOf(['core.commentstring\nauto'], [2, 50]), '#')
})

test('a stopped merge in a linked worktree has its message read where git keeps it (#2340)', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'side')
  await writeFile(join(dir, 'a.txt'), 'side\n')
  await git(dir, 'commit', '-qam', 'side')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'commit', '-qam', 'main')
  const linked = join(await tempDir(), 'linked')
  await git(dir, 'worktree', 'add', '-q', '-b', 'work', linked, 'main')
  await configureIdentity(linked)
  assert.deepEqual((await merge(linked, 'side')).conflicts, ['a.txt'])
  assert.equal(await concludingMessage(linked), "Merge branch 'side' into work")
})

test('a conflicted rebase aborts itself and leaves nothing changed', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'topic')
  await writeFile(join(dir, 'a.txt'), 'topic\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'topic line')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'mainline\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'main moves')
  await git(dir, 'checkout', '-q', 'topic')

  const before = await sha(dir, 'topic')
  await assert.rejects(rebase(dir, 'main'), (error: Error) => {
    assert.match(error.message, /aborted; nothing changed/)
    // The abort is what makes the verb safe and also what destroys the
    // evidence, so the files are read before it runs and named after.
    assert.match(error.message, /The file that clashed: a\.txt\./)
    // git draws progress over its own line — `Rebasing (1\/1)\rerror: …` —
    // so a reason parsed line-first falls back to the exec's own words and
    // reports the command instead of the failure.
    assert.match(error.message, /could not apply/)
    assert.doesNotMatch(error.message, /Command failed/)
    return true
  })
  assert.equal(await sha(dir, 'topic'), before)
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')

  // And a clean rebase goes through.
  const cleanDir = await seedRepo()
  await git(cleanDir, 'checkout', '-qb', 'quiet')
  await writeFile(join(cleanDir, 'quiet.txt'), 'quiet\n')
  await git(cleanDir, 'add', '.')
  await git(cleanDir, 'commit', '-qm', 'quiet work')
  await git(cleanDir, 'checkout', '-q', 'main')
  await writeFile(join(cleanDir, 'other.txt'), 'other\n')
  await git(cleanDir, 'add', '.')
  await git(cleanDir, 'commit', '-qm', 'main other')
  await git(cleanDir, 'checkout', '-q', 'quiet')
  const done = await rebase(cleanDir, 'main')
  assert.match(done.summary, /Rebased onto main/)
})

// ------------------------------------------------- revert and cherry-pick

test('revert makes the undoing commit; cherry-pick refuses merges and takes others', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'grow a.txt')

  const grown = await sha(dir, 'HEAD')
  const undone = await revertCommit(dir, grown)
  assert.match(undone.summary, /Reverted/)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')

  // A commit on a side branch cherry-picks onto main.
  await git(dir, 'checkout', '-qb', 'donor', 'HEAD~2')
  await writeFile(join(dir, 'donated.txt'), 'gift\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'the donated commit')
  const donated = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'main')
  const picked = await cherryPick(dir, donated)
  assert.match(picked.summary, /Cherry-picked/)
  assert.equal(await readFile(join(dir, 'donated.txt'), 'utf8'), 'gift\n')

  // A merge commit is refused with advice, not attempted.
  await git(dir, 'checkout', '-qb', 'wing', 'HEAD~1')
  await writeFile(join(dir, 'wing.txt'), 'wing\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'wing work')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'merge', '-q', '--no-ff', '-m', 'merge wing', 'wing')
  await assert.rejects(cherryPick(dir, await sha(dir, 'HEAD')), /merge commit/)
})

// -------------------------------------------------------------------- reset

test('reset soft keeps the work staged; hard erases it', async () => {
  const dir = await seedRepo()
  const root = await sha(dir, 'HEAD')
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'second')

  await reset(dir, root, 'soft')
  assert.equal(await sha(dir, 'HEAD'), root)
  const staged = await git(dir, 'diff', '--cached', '--name-only')
  assert.ok(staged.includes('a.txt'))

  await git(dir, 'commit', '-qm', 'second again')
  await reset(dir, root, 'hard')
  assert.equal(await sha(dir, 'HEAD'), root)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')

  await assert.rejects(reset(dir, root, 'onto-the-floor' as never), /not a reset mode/)
})

// ----------------------------------------------------------------- branches

test('branches rename, refuse deleting the checked-out or unmerged, and force through', async () => {
  const dir = await seedRepo()
  await git(dir, 'branch', 'old-name')
  await renameBranch(dir, 'old-name', 'new-name')
  const branches = await git(dir, 'branch', '--list')
  assert.ok(branches.includes('new-name'))
  assert.ok(!branches.includes('old-name'))

  await assert.rejects(deleteBranch(dir, 'main'), /checked out/)

  // Unmerged work refuses plainly, then goes when forced.
  await git(dir, 'checkout', '-qb', 'risky')
  await writeFile(join(dir, 'risk.txt'), 'risk\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'unmerged risk')
  await git(dir, 'checkout', '-q', 'main')
  await assert.rejects(deleteBranch(dir, 'risky'), /Could not delete risky/)
  await deleteBranch(dir, 'risky', true)
  assert.ok(!(await git(dir, 'branch', '--list')).includes('risky'))

  await deleteBranch(dir, 'new-name')
})

// --------------------------------------------------------------------- tags

test('tags are lightweight or annotated by the message, and delete by name', async () => {
  const dir = await seedRepo()
  const head = await sha(dir, 'HEAD')
  await createTag(dir, 'light', head)
  await createTag(dir, 'v1.0', head, 'the first release')

  assert.equal((await git(dir, 'cat-file', '-t', 'light')).trim(), 'commit')
  assert.equal((await git(dir, 'cat-file', '-t', 'v1.0')).trim(), 'tag')

  await assert.rejects(createTag(dir, 'no spaces allowed', head), /not a usable tag name/)
  await deleteTag(dir, 'light')
  assert.ok(!(await git(dir, 'tag', '--list')).includes('light'))
})

// --------------------------------------------- commits a switch would leave

/** A checkout on no branch with two commits only it has, and another branch to go to. */
const onNoBranch = async (): Promise<{ dir: string; at: string; other: string }> => {
  const dir = await seedRepo()
  await git(dir, 'branch', 'other')
  await git(dir, 'checkout', '-q', '--detach')
  for (const what of ['first', 'second']) {
    await writeFile(join(dir, 'a.txt'), `${what}\n`)
    await git(dir, 'commit', '-qam', what)
  }
  return { dir, at: await sha(dir, 'HEAD'), other: await sha(dir, 'other') }
}

/** What the refusal hands over for a yes. */
const asksFor = async (switching: Promise<unknown>, count: number): Promise<string> => {
  const error = await switching.then(() => assert.fail('it switched'), (refused: unknown) => refused as Error & { wireData: { count: number; at: string; leave: string } })
  assert.equal(error.name, 'CommitsLeftError', String(error))
  assert.equal(error.wireData.count, count)
  // A host from before `leave` went by the newest commit alone.
  return error.wireData.leave ?? error.wireData.at
}

const switches = {
  'a branch': (dir: string, _: string, leave?: string) => checkout(dir, 'other', leave ? { leave } : {}),
  'a commit': (dir: string, other: string, leave?: string) => checkoutCommit(dir, other, leave),
  'a new branch somewhere else': (dir: string, other: string, leave?: string) => checkout(dir, 'fresh', { create: true, at: other, ...(leave ? { leave } : {}) }),
} as const

for (const [to, go] of Object.entries(switches)) {
  test(`switching to ${to} says how many commits no branch has, and goes once they have one or the person leaves them`, async () => {
    const { dir, at, other } = await onNoBranch()
    await assert.rejects(go(dir, other), (error: Error & { wireCode?: string; wireData?: { count: number; at: string } }) => {
      assert.equal(error.message, '2 commits here are on no branch. Name a branch to keep them before switching.')
      assert.equal(error.wireCode, 'commitsLeft')
      assert.deepEqual([error.wireData?.count, error.wireData?.at], [2, at])
      return true
    })
    const both = await asksFor(go(dir, other), 2)
    assert.equal(await sha(dir, 'HEAD'), at, 'nothing moved')
    await assert.rejects(sha(dir, 'refs/heads/fresh'))

    // A yes is to the commits that were counted: one made since is asked about.
    await writeFile(join(dir, 'a.txt'), 'third\n')
    await git(dir, 'commit', '-qam', 'third')
    const three = await asksFor(go(dir, other, both), 3)
    const now = await sha(dir, 'HEAD')
    await go(dir, other, three)
    assert.equal(await sha(dir, 'HEAD'), other)

    await git(dir, 'checkout', '-q', '--detach', now)
    await git(dir, 'branch', 'kept')
    await git(dir, 'branch', '-q', '-D', 'fresh').catch(() => {})
    await go(dir, other)
    assert.equal(await sha(dir, 'HEAD'), other)
  })

  test(`a yes to one commit before switching to ${to} covers no other that is on no branch any more`, async () => {
    const { dir, at, other } = await onNoBranch()
    await git(dir, 'tag', 'first', 'HEAD~1')
    const one = await asksFor(go(dir, other), 1)
    // Somebody deletes the tag that had the other one. HEAD is where it was.
    await git(dir, 'tag', '-d', 'first')
    const two = await asksFor(go(dir, other, one), 2)
    assert.equal(await sha(dir, 'HEAD'), at)
    await go(dir, other, two)
    assert.equal(await sha(dir, 'HEAD'), other)
  })
}

test('a checkout on no branch is asked nothing when no commit is left behind', async () => {
  const { dir, at } = await onNoBranch()
  // A branch made where it stands takes them along.
  await checkout(dir, 'kept', { create: true })
  assert.equal(await sha(dir, 'kept'), at)
  // Reading old commits leaves nothing.
  await checkoutCommit(dir, await sha(dir, 'kept~1'))
  await checkoutCommit(dir, at)
  await checkout(dir, 'other')
  // And a newer commit has the older ones.
  await git(dir, 'checkout', '-q', '--detach', at)
  await git(dir, 'branch', '-q', '-D', 'kept')
  await git(dir, 'checkout', '-q', 'HEAD~1')
  await checkoutCommit(dir, at)
  assert.equal(await sha(dir, 'HEAD'), at)
})

// ------------------------------------------------------------------ stashes

test('stashes save with untracked files, apply, pop, and drop', async () => {
  const dir = await seedRepo()
  await assert.rejects(stashSave(dir), /nothing to stash/)

  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nchanged\n')
  await writeFile(join(dir, 'loose.txt'), 'untracked\n')
  await stashSave(dir, 'the work in flight')
  assert.equal((await git(dir, 'status', '--porcelain')).trim(), '')

  const applied = await stashApply(dir, 'stash@{0}')
  assert.deepEqual(applied.conflicts, [])
  assert.equal(await readFile(join(dir, 'loose.txt'), 'utf8'), 'untracked\n')
  // Applied, not popped: the entry is still there to drop.
  assert.ok((await git(dir, 'stash', 'list')).includes('the work in flight'))

  await git(dir, 'checkout', '-q', '--', '.')
  await rm(join(dir, 'loose.txt'))
  const popped = await stashApply(dir, 'stash@{0}', true)
  assert.match(popped.summary, /dropped/)
  assert.equal((await git(dir, 'stash', 'list')).trim(), '')

  await stashSave(dir, 'to drop')
  await stashDrop(dir, 'stash@{0}')
  assert.equal((await git(dir, 'stash', 'list')).trim(), '')
  await assert.rejects(stashDrop(dir, 'stash@{0}'), /Could not drop/)
  await assert.rejects(stashApply(dir, '--not-a-ref'), /not a stash reference/)
})

/** A repository with a stash the person was shown, and a second worktree that shares its list of stashes. */
const shownStash = async (): Promise<{ dir: string; side: string; shown: { ref: string; sha: string }; stashBeside: () => Promise<string>; list: () => Promise<string[]> }> => {
  const dir = await seedRepo()
  const side = join(await tempDir(), 'side')
  await git(dir, 'worktree', 'add', '-q', '-b', 'side', side)
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nshown\n')
  await git(dir, 'stash', 'push', '-q', '-m', 'the one shown')
  return {
    dir,
    side,
    shown: { ref: 'stash@{0}', sha: await sha(dir, 'stash@{0}') },
    stashBeside: async () => {
      await writeFile(join(side, 'a.txt'), 'one\ntwo\nbeside\n')
      await git(side, 'stash', 'push', '-q', '-m', 'made beside it')
      return sha(side, 'stash@{0}')
    },
    list: async () => (await git(dir, 'stash', 'list', '--format=%H')).split('\n').filter(Boolean),
  }
}

const stashMethod = (verb: 'drop' | 'pop' | 'apply', root: string, stash: { ref: string; sha: string }): Promise<unknown> => {
  const ctx = { workspaces: { confineGitRoot: async (path: string) => path } } as unknown as Parameters<typeof gitMethods['git/stashDrop']>[0]
  return verb === 'drop'
    ? Promise.resolve(gitMethods['git/stashDrop'](ctx, { root, ...stash }))
    : Promise.resolve(gitMethods['git/stashApply'](ctx, { root, ...stash, ...(verb === 'pop' ? { pop: true } : {}) }))
}

for (const verb of ['drop', 'pop', 'apply'] as const) {
  test(`${verb} takes the stash that was shown, when another worktree stashed since`, async () => {
    const { dir, shown, stashBeside, list } = await shownStash()
    const beside = await stashBeside()
    await stashMethod(verb, dir, shown)
    assert.deepEqual(await list(), verb === 'apply' ? [beside, shown.sha] : [beside])
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), verb === 'drop' ? 'one\ntwo\n' : 'one\ntwo\nshown\n')
  })

  test(`${verb} is refused when the stash that was shown is gone, and touches no other`, async () => {
    const { dir, side, shown, stashBeside, list } = await shownStash()
    await git(side, 'stash', 'drop', '-q', 'stash@{0}')
    const beside = await stashBeside()
    await assert.rejects(stashMethod(verb, dir, shown), { message: 'The stash list changed. Look again.' })
    assert.deepEqual(await list(), [beside])
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')
  })
}

for (const verb of ['drop', 'pop'] as const) {
  test(`a stash made while Git is asked to ${verb} the shown one is still there after it`, async () => {
    const { dir, shown, stashBeside, list } = await shownStash()
    let beside = ''
    setGitRunnerForTest(async (root, args) => {
      // Between the host's look at the list and Git's own.
      if (!beside && args[0] === 'stash' && args[1] === verb || !beside && args[0] === 'stash' && args[1] === 'drop') beside = await stashBeside()
      return git(root, ...args)
    })
    await stashMethod(verb, dir, shown).finally(() => setGitRunnerForTest(null))
    assert.ok(beside)
    assert.deepEqual(await list(), [beside])
    assert.match(await git(dir, 'stash', 'list'), /On side: made beside it/)
    assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), verb === 'drop' ? 'one\ntwo\n' : 'one\ntwo\nshown\n')
  })
}

for (const verb of ['drop', 'pop'] as const) {
  test(`a stash another window makes in a second worktree during the ${verb} is never out of the list`, async () => {
    const { dir, side, shown, list } = await shownStash()
    await writeFile(join(side, 'a.txt'), 'one\ntwo\nbeside\n')
    let beside: Promise<void> | undefined
    setGitRunnerForTest(async (root, args) => {
      if (args[0] === 'stash' && args[1] === 'drop' && !beside) {
        beside = stashSave(side, 'made beside it')
        // As long as it would need to get in between.
        for (let tries = 40; tries && (await list()).length < 2; tries--) await new Promise(resolve => setTimeout(resolve, 50))
      }
      // The desk quits before it can put back what it took by mistake.
      if (args[0] === 'stash' && args[1] === 'store') throw new Error('The desk quit.')
      return git(root, ...args)
    })
    try { await stashMethod(verb, dir, shown); await beside } finally { setGitRunnerForTest(null) }
    assert.match(await git(dir, 'stash', 'list'), /^stash@\{0\}: On side: made beside it\n$/)
  })
}

for (const verb of ['drop', 'pop'] as const) {
  test(`${verb} does not rest on words of Git it cannot read`, async () => {
    const { dir, shown, stashBeside, list } = await shownStash()
    let beside = '', asked = 0
    setGitRunnerForTest(async (root, args) => {
      if (args[0] !== 'stash' || args[1] !== 'drop') return git(root, ...args)
      if (!asked++) beside = await stashBeside()
      await git(root, ...args)
      return 'Weg ist er.\n'
    })
    // The stash made in between is dropped in its place, and nobody knows its commit. The one shown is still there.
    await (verb === 'drop'
      ? assert.rejects(stashMethod(verb, dir, shown), { message: 'The stash list changed. Look again.' })
      : stashMethod(verb, dir, shown).then(done => assert.match((done as { summary: string }).summary, /^Applied the stash\. The stash list changed\. Look again\.$/))
    ).finally(() => setGitRunnerForTest(null))
    assert.ok(beside)
    assert.deepEqual(await list(), [shown.sha])
  })
}

test('Git is asked to drop a stash in words that can be read', async t => {
  const { dir, shown, list } = await shownStash()
  const before = { ...process.env }, tools = await mkdtemp(join(tmpdir(), 'hd-said-')), said = join(tools, 'said')
  t.after(async () => { process.env = before; await rm(tools, { recursive: true, force: true }) })
  await writeFile(join(tools, 'git'), `#!/bin/sh\ncase "$*" in *"stash drop"*) echo "$LC_ALL" > "${said}" ;; esac\nPATH="${before['PATH']}" exec git "$@"\n`, { mode: 0o755 })
  Object.assign(process.env, { PATH: `${tools}:${before['PATH']}`, LC_ALL: 'de_DE.UTF-8' })
  await stashDrop(dir, shown.ref, shown.sha)
  assert.equal((await readFile(said, 'utf8')).trim(), 'C')
  assert.deepEqual(await list(), [])
})

// ---------------------------------------------------------- patch and diff

test('patch is mail-format text and diffRange compares two revisions', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'the patched change')

  const text = await patch(dir, await sha(dir, 'HEAD'))
  assert.ok(text.includes('Subject: [PATCH] the patched change'))
  assert.ok(text.includes('+three'))

  /* `HEAD~1`, passed as it is. This test used to make a branch called
     `marker` at `HEAD~1` and diff against that instead — a workaround for the
     very defect #28 reported, since `HEAD~1` was refused as "not a usable
     revision name". Found in review; the workaround was the evidence. */
  const diff = await diffRange(dir, 'HEAD~1', 'main')
  assert.ok(diff.includes('+three'))
  assert.equal(await diffRange(dir, 'HEAD^', 'main'), diff, 'HEAD^ names the same commit')
  await assert.rejects(diffRange(dir, 'no-such-ref', 'main'), /does not name a commit/)
})

test('diffRange can show what an attempt changed since it parted from the destination', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'attempt')
  await writeFile(join(dir, 'attempt.txt'), 'attempt work\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'attempt')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'destination.txt'), 'newer destination work\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'destination moved on')

  assert.match(await diffRange(dir, 'main', 'attempt'), /-newer destination work/)
  const diff = await diffRange(dir, 'main', 'attempt', false, true)
  assert.match(diff, /\+attempt work/)
  assert.doesNotMatch(diff, /destination\.txt/)

  const unrelated = (await git(dir, 'commit-tree', 'main^{tree}', '-m', 'unrelated root')).trim()
  assert.equal(await diffRange(dir, unrelated, 'attempt', false, true), await diffRange(dir, unrelated, 'attempt'))
})

test('isAncestor says whether a start is behind HEAD, so a diff from it is work done since', async () => {
  const dir = await seedRepo()
  const start = await sha(dir, 'HEAD')
  await writeFile(join(dir, 'a.txt'), 'on main\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'work since the start')
  assert.equal(await isAncestor(dir, start, 'HEAD'), true)
  assert.equal(await isAncestor(dir, 'HEAD', start), false)
  assert.equal(await isAncestor(dir, start, start), true)
  // A branch that left before the start: checking it out puts HEAD beside the start, not after it.
  await git(dir, 'checkout', '-q', '-b', 'aside', `${start}`)
  await writeFile(join(dir, 'b.txt'), 'aside\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'another line of work')
  const main = await sha(dir, 'main')
  assert.equal(await isAncestor(dir, main, 'HEAD'), false)
  await assert.rejects(isAncestor(dir, 'no-such-ref', 'HEAD'), /does not name a commit/)
})

// ------------------------------------------------------------- pull request

test('pullRequestUrl knows the forges and says null for the rest', async () => {
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'git@github.com:openma/harnessdesk.git')
  /* `feat/thing`, not `feat%2Fthing`. This assertion used to expect the
     escaped form and so pinned the defect: GitHub's compare route does not
     decode `%2F` back to a separator, and the page 404s or shows an empty
     diff. The branch is a path segment here and the slash is part of the
     path. */
  assert.equal(
    await pullRequestUrl(dir, 'feat/thing'),
    'https://github.com/openma/harnessdesk/compare/feat/thing?expand=1',
  )

  await git(dir, 'remote', 'set-url', 'origin', 'https://gitlab.com/openma/harnessdesk.git')
  /* A query parameter keeps full encoding — `%2F` is right here, unlike in
     GitHub's path. Pinned exactly, because a refactor that applied GitHub's
     per-segment rule to every forge would still match `merge_requests/new`.
     Raised in review, as was Bitbucket having no assertion at all. */
  assert.equal(
    await pullRequestUrl(dir, 'feat/thing'),
    'https://gitlab.com/openma/harnessdesk/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fthing',
  )

  await git(dir, 'remote', 'set-url', 'origin', 'git@bitbucket.org:openma/harnessdesk.git')
  assert.equal(
    await pullRequestUrl(dir, 'feat/thing'),
    'https://bitbucket.org/openma/harnessdesk/pull-requests/new?source=feat%2Fthing',
  )

  await git(dir, 'remote', 'set-url', 'origin', 'ssh://git@code.internal/team/repo.git')
  assert.equal(await pullRequestUrl(dir, 'feat/thing'), null)
})

test('pullRequestUrl strips embedded credentials and matches forge hosts exactly', async () => {
  const dir = await seedRepo()
  // A token in the https remote must never reach the browser's history.
  await git(dir, 'remote', 'add', 'origin', 'https://review-user:fake-secret@github.com/openma/harnessdesk.git')
  assert.equal(
    await pullRequestUrl(dir, 'feat/thing'),
    'https://github.com/openma/harnessdesk/compare/feat/thing?expand=1',
  )

  // A hostname that merely contains a forge's name is not that forge.
  await git(dir, 'remote', 'set-url', 'origin', 'https://github.com.evil.example/openma/harnessdesk.git')
  assert.equal(await pullRequestUrl(dir, 'feat/thing'), null)
  await git(dir, 'remote', 'set-url', 'origin', 'https://gitlab.internal.example/team/repo.git')
  assert.equal(await pullRequestUrl(dir, 'feat/thing'), null)
})

/**
 * A remote whose colon is a port, and one whose colon is a path.
 *
 * `ssh://git@host:22/owner/repo` is a URL and its colon introduces a port;
 * `git@host:owner/repo` is scp-like syntax and its colon separates the path.
 * One regex read both, so a remote carrying an explicit port produced
 * `https://github.com/22/owner/repo` — a pull-request link to a repository
 * nobody owns.
 */
test('an ssh remote with a port does not put the port in the path', async () => {
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'ssh://git@github.com:22/openma/harnessdesk.git')
  assert.equal(
    await pullRequestUrl(dir, 'main'),
    'https://github.com/openma/harnessdesk/compare/main?expand=1',
  )

  // A non-standard port is the shape a self-hosted forge actually uses.
  await git(dir, 'remote', 'set-url', 'origin', 'ssh://git@gitlab.com:2222/openma/harnessdesk.git')
  assert.match((await pullRequestUrl(dir, 'main')) ?? '', /^https:\/\/gitlab\.com\/openma\/harnessdesk\//)
})

test('the scp-like and portless ssh spellings still resolve the same way', async () => {
  // The control: both of these worked before and must go on working, because
  // they are what almost every remote actually looks like.
  const dir = await seedRepo()
  for (const remote of ['git@github.com:openma/harnessdesk.git', 'ssh://git@github.com/openma/harnessdesk.git']) {
    await git(dir, 'remote', 'remove', 'origin').catch(() => {})
    await git(dir, 'remote', 'add', 'origin', remote)
    assert.equal(
      await pullRequestUrl(dir, 'main'),
      'https://github.com/openma/harnessdesk/compare/main?expand=1',
      remote,
    )
  }
})

test('a branch segment is still escaped, even though the separator is not', async () => {
  /* Keeping the slashes must not turn off escaping: a `#` inside a segment
     would end the path and turn the rest into a fragment. A space would too,
     but git refuses a branch name containing one, so `#` is the character
     that is both legal to git and dangerous in a URL. */
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'git@github.com:openma/harnessdesk.git')
  await git(dir, 'branch', 'feat/a#c')
  assert.equal(
    await pullRequestUrl(dir, 'feat/a#c'),
    'https://github.com/openma/harnessdesk/compare/feat/a%23c?expand=1',
  )
})

test('an ssh remote under any user name resolves, not only git@', async () => {
  /* The old pattern required `git@`. Parsing `ssh://` as a URL takes any user,
     which is what deploy keys and self-hosted forges use — a widening, and
     pinned as one. Raised in review as correct and untested. */
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'ssh://deploy@github.com/openma/harnessdesk.git')
  assert.equal(await pullRequestUrl(dir, 'main'), 'https://github.com/openma/harnessdesk/compare/main?expand=1')
})

test('an ssh remote that names no repository, or cannot be parsed, has no pull-request page', async () => {
  /* `https://github.com/compare/main` is a page that does not exist — the same
     kind of wrong link #65 was about. Raised in review. */
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'ssh://git@github.com')
  assert.equal(await pullRequestUrl(dir, 'main'), null)
  await git(dir, 'remote', 'set-url', 'origin', 'ssh://git@github.com:22')
  assert.equal(await pullRequestUrl(dir, 'main'), null)
  // One `new URL` refuses outright, which is the catch path.
  await git(dir, 'remote', 'set-url', 'origin', 'ssh://git@[not-a-host/openma/harnessdesk.git')
  assert.equal(await pullRequestUrl(dir, 'main'), null)
})

test('the write verbs take a SHA-256 commit by its full id', async (t) => {
  // #67 let 64-character ids through one check for every verb; these are the verbs that write with one.
  const dir = await tempDir()
  const made = await git(dir, 'init', '-q', '--object-format=sha256', '-b', 'main').then(() => true, () => false)
  if (made) await configureIdentity(dir)
  if (!made) return t.skip('this git cannot make a SHA-256 repository')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'one')
  const first = await sha(dir, 'HEAD')
  await writeFile(join(dir, 'a.txt'), 'a\nb\n')
  await git(dir, 'commit', '-qam', 'two')
  const second = await sha(dir, 'HEAD')
  assert.equal(second.length, 64, 'the control: this repository really is SHA-256')

  assert.match(await patch(dir, second), /^\+b$/m)
  await createTag(dir, 'v1', first)
  assert.equal(await sha(dir, 'v1^{commit}'), first)
  assert.deepEqual((await revertCommit(dir, second)).conflicts, [])
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a\n')
  assert.deepEqual((await cherryPick(dir, second)).conflicts, [])
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'a\nb\n')
  // Review of #150: and checking one out, detached.
  await checkoutCommit(dir, first)
  assert.equal(await sha(dir, 'HEAD'), first)
})

test('diffRange names files a/ and b/, whatever the repository\'s diff settings say (#171)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-noprefix-range-'))
  try {
    const git = (...args: string[]) => promisify(execFile)('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd: dir })
    await git('init', '-q', '-b', 'main')
    await writeFile(join(dir, 'f.txt'), 'one\n')
    await git('add', '.')
    await git('commit', '-qm', 'one')
    await writeFile(join(dir, 'f.txt'), 'two\n')
    await git('commit', '-qam', 'two')
    await git('config', 'diff.noprefix', 'true')
    const { stdout: plain } = await git('diff', 'HEAD~1', 'HEAD')
    assert.ok(!plain.includes('a/f.txt'), 'the control: the setting took')
    assert.ok((await diffRange(dir, 'HEAD~1', 'HEAD')).includes('diff --git a/f.txt b/f.txt'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('git remote parsing strips carriage returns from Windows git output (#468)', async () => {
  const dir = await seedRepo()
  await git(dir, 'remote', 'add', 'origin', 'https://github.com/openma/harnessdesk.git')
  await git(dir, 'remote', 'add', 'upstream', 'https://github.com/openma/harnessdesk-fork.git')

  // Calling listRemotes strips CRLF cleanly
  const remotes = await listRemotes(dir)
  assert.ok(remotes.includes('origin'))
  assert.ok(remotes.includes('upstream'))
  for (const r of remotes) {
    assert.ok(!r.includes('\r'), `remote ${JSON.stringify(r)} should not contain \\r`)
  }

  // Inject CRLF into git runner to simulate Windows git remote output and verify discrimination
  const realGit = promisify(execFile)
  setGitRunnerForTest(async (root, args, timeout) => {
    if (args[0] === 'remote' && args.length === 1) {
      return 'origin\r\nupstream\r\n'
    }
    const { stdout } = await realGit('git', ['-C', root, ...args], { timeout })
    return stdout
  })

  try {
    const crlfRemotes = await listRemotes(dir)
    assert.ok(crlfRemotes.includes('origin'), 'includes origin without carriage return')
    assert.ok(crlfRemotes.includes('upstream'), 'includes upstream without carriage return')
    assert.equal(crlfRemotes[0], 'origin')
    assert.equal(crlfRemotes[1], 'upstream')

    // pullRequestUrl should resolve origin correctly instead of erroring with origin\r
    const url = await pullRequestUrl(dir, 'feat/test')
    assert.equal(url, 'https://github.com/openma/harnessdesk/compare/feat/test?expand=1')
  } finally {
    setGitRunnerForTest(null)
  }
})

test('diffRange reads recorded trees without text conversion or replacement objects', async () => {
  const dir = await seedRepo(); const from = await sha(dir, 'HEAD')
  await writeFile(join(dir, '.gitattributes'), '*.md diff=prose\n')
  await writeFile(join(dir, 'answer.md'), 'raw committed answer\n')
  await git(dir, 'add', '.'); await git(dir, 'commit', '-qm', 'Recorded answer'); const to = await sha(dir, 'HEAD')
  await writeFile(join(dir, 'answer.md'), 'replacement answer\n')
  await git(dir, 'add', '.'); await git(dir, 'commit', '-qm', 'Different answer'); const replacement = await sha(dir, 'HEAD')
  await git(dir, 'replace', to, replacement)
  await git(dir, 'config', 'diff.prose.textconv', 'echo converted')
  const diff = await diffRange(dir, from, to)
  assert.ok(diff.includes('+raw committed answer'))
  assert.ok(!diff.includes('replacement answer'))
  assert.ok(!diff.includes('converted'))
})

test('a stopped person merge is refused after Git preflight without moving HEAD', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'attempt')
  await writeFile(join(dir, 'attempt.txt'), 'chosen attempt\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'attempt')
  const picked = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'main')
  const before = await sha(dir, 'HEAD')
  // The person state can change during the queued Git operation's preflight.
  await assert.rejects(mergeVerified(dir, picked, 'main', async () => () => {
    throw new Error('This person merge step is no longer waiting for an answer.')
  }), /no longer waiting/)
  assert.equal(await sha(dir, 'HEAD'), before)
})

test('a person merge into the base branch moves it forward when the Team works on its own branch here', async () => {
  // The Team's own work sits on the branch checked out here; merging into that would change nothing.
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'team-branch')
  await writeFile(join(dir, 'attempt.txt'), 'chosen attempt\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'attempt')
  const picked = await sha(dir, 'HEAD')
  let checked = 0
  const merged = await mergeVerified(dir, picked, 'main', async () => () => { checked += 1 })
  assert.deepEqual(merged, { branch: 'main', commit: picked })
  assert.equal(checked, 1)
  assert.equal(await sha(dir, 'refs/heads/main'), picked)
  // The checkout is left on the Team's branch, its tree untouched.
  assert.equal((await git(dir, 'branch', '--show-current')).trim(), 'team-branch')
  assert.deepEqual(await verifyMerge(dir, picked, 'main'), { branch: 'main', commit: picked })
})

test('a base branch that moved on, or is checked out elsewhere, is refused and left as it was', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'team-branch')
  await writeFile(join(dir, 'attempt.txt'), 'chosen attempt\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'attempt')
  const picked = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'other.txt'), 'someone else\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'moved on')
  const moved = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'team-branch')
  await assert.rejects(mergeVerified(dir, picked, 'main', async () => () => {}), /main has commits the picked attempt does not have/)
  assert.equal(await sha(dir, 'refs/heads/main'), moved)
  await assert.rejects(verifyMerge(dir, picked, 'main'), /not reachable from main/)

  const linked = join(await tempDir(), 'linked')
  await git(dir, 'branch', 'release', 'main~1')
  await git(dir, 'worktree', 'add', '-q', linked, 'release')
  await assert.rejects(mergeVerified(dir, picked, 'release', async () => () => {}), /release is checked out in linked/)
  await assert.rejects(mergeVerified(dir, picked, 'no-such-branch', async () => () => {}), /There is no branch no-such-branch/)
})

test('a checkout switched while a person merge is prepared is neither merged into nor moved under its files', async () => {
  const dir = await seedRepo()
  await git(dir, 'checkout', '-qb', 'team-branch')
  await writeFile(join(dir, 'attempt.txt'), 'chosen attempt\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'attempt')
  const picked = await sha(dir, 'HEAD')
  await git(dir, 'checkout', '-q', 'main')
  const before = await sha(dir, 'main')
  await assert.rejects(mergeVerified(dir, picked, 'main', async () => { await git(dir, 'checkout', '-qb', 'other'); return () => {} }), /destination branch changed/)
  assert.deepEqual([await sha(dir, 'main'), await sha(dir, 'other')], [before, before])
  // Git has this one beside `main`: its name ends in a no-break space.
  await git(dir, 'checkout', '-q', 'main')
  await assert.rejects(mergeVerified(dir, picked, 'main', async () => { await git(dir, 'checkout', '-qb', 'main\u00a0'); return () => {} }), /destination branch changed/)
  assert.equal(await sha(dir, 'HEAD'), before)

  const linked = join(await tempDir(), 'linked')
  await assert.rejects(mergeVerified(dir, picked, 'main', async () => { await git(dir, 'worktree', 'add', '-q', linked, 'main'); return () => {} }), /main is checked out in linked/)
  assert.equal(await sha(dir, 'main'), before)
})

// ------------------------------------------------------- stage and discard

/** A trash that records what it was asked to move and takes it out of the tree. */
const fakeTrash = (): { trashed: string[]; trash: (path: string) => Promise<void> } => {
  const trashed: string[] = []
  return {
    trashed,
    trash: async (path) => {
      trashed.push(path)
      await rm(path, { recursive: true })
    },
  }
}

const porcelain = async (dir: string): Promise<string> => (await git(dir, 'status', '--porcelain')).trimEnd()

test('stageFiles stages exactly the named files, a new one and a deletion included', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(dir, 'new.txt'), 'fresh\n')
  await writeFile(join(dir, 'left-out.txt'), 'later\n')
  await stageFiles(dir, ['a.txt', 'new.txt'])
  assert.equal(await porcelain(dir), 'M  a.txt\nA  new.txt\n?? left-out.txt')
  await rm(join(dir, 'a.txt'))
  await stageFiles(dir, ['a.txt'])
  assert.equal(await porcelain(dir), 'D  a.txt\nA  new.txt\n?? left-out.txt')
})

test('unstageFiles takes a file out of the index and leaves the work in the tree', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(dir, 'new.txt'), 'fresh\n')
  await git(dir, 'add', '.')
  await unstageFiles(dir, ['new.txt'])
  assert.equal(await porcelain(dir), 'M  a.txt\n?? new.txt')
  assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'fresh\n')
})

test('unstageFiles carries a staged rename back whole, origin included', async () => {
  const dir = await seedRepo()
  await git(dir, 'mv', 'a.txt', 'b.txt')
  assert.match(await porcelain(dir), /^R {2}a\.txt -> b\.txt$/)
  await unstageFiles(dir, ['b.txt'])
  assert.equal(await porcelain(dir), ' D a.txt\n?? b.txt')
})

test('unstageFiles works before the first commit, where there is no HEAD to restore from', async () => {
  const dir = await tempDir()
  await git(dir, 'init', '-q', '-b', 'main')
  await writeFile(join(dir, 'first.txt'), 'hello\n')
  await git(dir, 'add', '.')
  await unstageFiles(dir, ['first.txt'])
  assert.equal(await porcelain(dir), '?? first.txt')
})

test('discardFiles puts a tracked file back to what is staged and keeps the staged work', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'staged\n')
  await git(dir, 'add', 'a.txt')
  await writeFile(join(dir, 'a.txt'), 'staged\nthen more\n')
  await writeFile(join(dir, 'other.txt'), 'x\n')
  await git(dir, 'add', 'other.txt')
  await writeFile(join(dir, 'other.txt'), 'x\nedited\n')
  const { trash } = fakeTrash()
  const outcome = await discardFiles(dir, ['a.txt'], trash)
  assert.deepEqual(outcome, { restored: ['a.txt'], trashed: [] })
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'staged\n')
  assert.equal(await readFile(join(dir, 'other.txt'), 'utf8'), 'x\nedited\n')
  assert.equal(await porcelain(dir), 'M  a.txt\nAM other.txt')
})

test('discardFiles brings a deleted file back', async () => {
  const dir = await seedRepo()
  await rm(join(dir, 'a.txt'))
  await discardFiles(dir, ['a.txt'], fakeTrash().trash)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')
})

test('discardFiles moves an untracked file to the Trash rather than deleting it', async () => {
  const dir = await seedRepo()
  await mkdir(join(dir, 'src'))
  await writeFile(join(dir, 'src', 'scratch.txt'), 'mine\n')
  const { trashed, trash } = fakeTrash()
  const outcome = await discardFiles(dir, ['src/scratch.txt'], trash)
  assert.deepEqual(outcome, { restored: [], trashed: ['src/scratch.txt'] })
  assert.equal(trashed.length, 1)
  assert.ok(trashed[0]!.endsWith(join('src', 'scratch.txt')))
  assert.equal(await porcelain(dir), '')
})

test('discardFiles on an untracked file without a Trash refuses and keeps the file', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'scratch.txt'), 'mine\n')
  await assert.rejects(discardFiles(dir, ['scratch.txt'], undefined), /Trash/)
  assert.equal(await readFile(join(dir, 'scratch.txt'), 'utf8'), 'mine\n')
})

test('discardFiles leaves every tracked edit when the Trash refuses a new file', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a.txt'), 'edited\n')
  await writeFile(join(dir, 'scratch.txt'), 'mine\n')
  const refuse = async (): Promise<void> => { throw new Error('Trash is unavailable') }
  await assert.rejects(discardFiles(dir, ['a.txt', 'scratch.txt'], refuse), /Trash is unavailable/)
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'edited\n')
  assert.equal(await readFile(join(dir, 'scratch.txt'), 'utf8'), 'mine\n')
})

test('a backslash is part of a file name where it is not a separator', { skip: process.platform === 'win32' }, async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'a\\b.txt'), 'odd\n')
  await stageFiles(dir, ['a\\b.txt'])
  assert.match(await porcelain(dir), /^A {2}"a\\\\b\.txt"$/)
  await unstageFiles(dir, ['a\\b.txt'])
  assert.match(await porcelain(dir), /^\?\? "a\\\\b\.txt"$/)
})

test('discardFiles on an intent-to-add file drops the entry and trashes the file', async () => {
  const dir = await seedRepo()
  await writeFile(join(dir, 'planned.txt'), 'mine\n')
  await git(dir, 'add', '--intent-to-add', 'planned.txt')
  const { trashed, trash } = fakeTrash()
  await discardFiles(dir, ['planned.txt'], trash)
  assert.equal(trashed.length, 1)
  assert.equal(await porcelain(dir), '')
})

test('discardFiles leaves a file that has nothing to discard, and refuses a conflicted one', async () => {
  const dir = await seedRepo()
  assert.deepEqual(await discardFiles(dir, ['a.txt'], fakeTrash().trash), { restored: [], trashed: [] })
  await git(dir, 'checkout', '-qb', 'other')
  await writeFile(join(dir, 'a.txt'), 'other\n')
  await git(dir, 'commit', '-qam', 'other')
  await git(dir, 'checkout', '-q', 'main')
  await writeFile(join(dir, 'a.txt'), 'main\n')
  await git(dir, 'commit', '-qam', 'main')
  assert.deepEqual((await merge(dir, 'other')).conflicts, ['a.txt'])
  assert.match(await porcelain(dir), /^UU a\.txt$/)
  await assert.rejects(discardFiles(dir, ['a.txt'], fakeTrash().trash), /conflict/i)
})

test('stage, unstage and discard refuse a path that leaves the checkout', async () => {
  const dir = await seedRepo()
  const outside = await tempDir()
  await writeFile(join(outside, 'secret.txt'), 'not yours\n')
  await symlink(outside, join(dir, 'link'))
  const { trash } = fakeTrash()
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', '', 'link/secret.txt']) {
    await assert.rejects(stageFiles(dir, [bad]), /./, bad)
    await assert.rejects(unstageFiles(dir, [bad]), /./, bad)
    await assert.rejects(discardFiles(dir, [bad], trash), /./, bad)
  }
  assert.equal((await stat(join(outside, 'secret.txt'))).isFile(), true)
  await assert.rejects(stageFiles(dir, []), /No files/)
})

test('discardFiles refuses a nested repository folder instead of trashing it', async () => {
  const dir = await seedRepo()
  const nested = join(dir, 'vendor')
  await mkdir(nested)
  await git(nested, 'init', '-q', '-b', 'main')
  await writeFile(join(nested, 'f.txt'), 'x\n')
  await git(nested, 'add', '.')
  await git(nested, 'commit', '-qm', 'inner')
  const { trashed, trash } = fakeTrash()
  await assert.rejects(discardFiles(dir, ['vendor/'], trash), /folder|repository/i)
  assert.equal(trashed.length, 0)
})

test('discardFiles refuses a new folder named as one path, and leaves everything in it', async () => {
  const dir = await seedRepo()
  await mkdir(join(dir, 'fresh'))
  await writeFile(join(dir, 'fresh', 'one.txt'), '1\n')
  await writeFile(join(dir, 'fresh', 'two.txt'), '2\n')
  // Status names each new file, so a folder is never a row of its own.
  assert.deepEqual((await status(dir))!.files.map(file => file.path), ['fresh/one.txt', 'fresh/two.txt'])
  const { trashed, trash } = fakeTrash()
  await assert.rejects(discardFiles(dir, ['fresh/'], trash), /folder/i)
  // The same folder named without its slash is not a path git lists as changed, so nothing happens to it.
  assert.deepEqual(await discardFiles(dir, ['fresh'], trash), { restored: [], trashed: [] })
  assert.equal(trashed.length, 0)
  assert.equal(await readFile(join(dir, 'fresh', 'one.txt'), 'utf8'), '1\n')
})

/** A repository with a gitlink at `sub` whose own tracked file has been edited. */
const seedDirtySubmodule = async (): Promise<string> => {
  const dir = await seedRepo()
  const sub = join(dir, 'sub')
  await mkdir(sub)
  await git(sub, 'init', '-q', '-b', 'main')
  await configureIdentity(sub)
  await writeFile(join(sub, 'inner.txt'), 'inside\n')
  await git(sub, 'add', '.')
  await git(sub, 'commit', '-qm', 'inner')
  await git(dir, 'update-index', '--add', '--cacheinfo', `160000,${await sha(sub, 'HEAD')},sub`)
  await git(dir, 'commit', '-qm', 'add sub')
  await writeFile(join(sub, 'inner.txt'), 'inside, edited\n')
  return dir
}

test('status marks a submodule, and discardFiles refuses it instead of reporting it restored', async () => {
  const dir = await seedDirtySubmodule()
  assert.deepEqual((await status(dir))!.files, [{ path: 'sub', status: 'modified', staged: false, submodule: true }])
  const { trashed, trash } = fakeTrash()
  await assert.rejects(discardFiles(dir, ['sub'], trash), /own repository/i)
  assert.equal(trashed.length, 0)
  assert.equal(await readFile(join(dir, 'sub', 'inner.txt'), 'utf8'), 'inside, edited\n')
})

test('a file is not marked a submodule, and the dirty submodule does not stop discarding its neighbours', async () => {
  const dir = await seedDirtySubmodule()
  await writeFile(join(dir, 'a.txt'), 'changed\n')
  const files = (await status(dir))!.files
  assert.deepEqual(files.find((file) => file.path === 'a.txt'), { path: 'a.txt', status: 'modified', staged: false })
  assert.deepEqual(await discardFiles(dir, ['a.txt'], fakeTrash().trash), { restored: ['a.txt'], trashed: [] })
})
