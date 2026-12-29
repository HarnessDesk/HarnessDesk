import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { strayed } from '../src/card-commit.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { commandIn, git, LIMIT } from './fixtures/held-card.js'
import { tempDir } from './scratch.js'

/*
 * What a Seat on another branch is told: one thing, the one that is true of the repository now, as a command that does it
 * from any folder. Each is run here word for word, in the project's folder.
 */

const OWN = 'harnessdesk/lane-1'
const lane = async (_t: TestContext) => {
  const repo = await makeRepo('hd-strayed-')
  await repo.git('config', 'user.name', 'Jane Doe')
  await repo.git('config', 'user.email', 'dev@example.com')
  const at = join(tempDir('hd-strayed-lane-'), "it's a lane")
  await repo.git('worktree', 'add', '-q', '-b', OWN, at)
  const main = await repo.git('symbolic-ref', '--short', 'HEAD')
  const commit = async (name: string, text = `${name}\n`): Promise<string> => {
    await writeFile(join(at, name), text)
    await git(at, 'add', '--', name)
    await git(at, 'commit', '-q', '-m', name)
    return git(at, 'rev-parse', 'HEAD')
  }
  const told = async (left: readonly string[] = [], named: readonly string[] = []) => {
    const found = await strayed(at, { project: repo.dir, lane: true, branches: [OWN] }, left, named)
    assert.ok(found, 'it is on another branch')
    return found
  }
  const follow = async (back: string): Promise<void> => {
    await promisify(execFile)('sh', ['-c', commandIn(back)], { cwd: repo.dir, timeout: 20_000 })
    assert.equal(await git(at, 'symbolic-ref', '--short', 'HEAD'), OWN)
    assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), main, 'the project’s own branch was left alone')
  }
  const files = async (): Promise<string[]> => (await repo.git('ls-tree', '--name-only', OWN)).split('\n')
  return { repo, at, commit, told, follow, files }
}

test('a renamed branch is given its name back, with the folder and both names in the command', LIMIT, async (t) => {
  const { at, told, follow } = await lane(t)
  const odd = "it's;$(touch${IFS}pwned)`x`&-m"
  await git(at, 'branch', '-m', odd)
  const { back } = await told()
  assert.ok(commandIn(back).endsWith(` branch -m 'it'\\''s;$(touch\${IFS}pwned)\`x\`&-m' ${OWN}`), back)
  await follow(back)
  await assert.rejects(access(join(at, 'pwned')))
})

test('a renamed branch the worktree has left is named, not the one it stands on', LIMIT, async (t) => {
  const { repo, at, commit, told, follow, files } = await lane(t)
  await commit('one.md')
  await git(at, 'branch', '-m', 'mine')
  await git(at, 'switch', '-q', '-c', 'other', 'HEAD~1')
  await commit('two.md')
  await follow((await told()).back)
  assert.deepEqual((await files()).filter((name) => name !== 'README.md').filter((name) => /^(one|two)\.md$/.test(name)), ['one.md', 'two.md'])
  assert.notEqual(await repo.git('branch', '--list', 'other'), '', 'the branch that was never the Seat’s keeps its name')
})

test('a branch that is gone is made again where the worktree stands, and no other is renamed', LIMIT, async (t) => {
  const { repo, at, commit, told, follow, files } = await lane(t)
  await git(at, 'switch', '-q', '-c', 'other')
  await commit('one.md')
  await repo.git('branch', '-D', OWN)
  const { back } = await told()
  assert.doesNotMatch(back, /renamed/)
  await follow(back)
  assert.ok((await files()).includes('one.md'))
  assert.notEqual(await repo.git('branch', '--list', 'other'), '')
})

test('with no commit there that the branch lacks it only switches back', LIMIT, async (t) => {
  const { at, commit, told, follow } = await lane(t)
  const picked = await commit('one.md')
  await git(at, 'switch', '-q', '-c', 'other', 'HEAD~1')
  await git(at, 'cherry-pick', '--allow-empty', picked)
  const { back, lacks } = await told()
  assert.deepEqual(lacks, [])
  assert.match(commandIn(back), /^git -C '[^`]*' switch harnessdesk\/lane-1$/)
  await follow(back)
})

test('commits the branch lacks are counted and brought, from the branch there and not a tag of its name', LIMIT, async (t) => {
  const { at, commit, told, follow, files } = await lane(t)
  await git(at, 'switch', '-q', '-c', 'other')
  await git(at, 'tag', 'other')
  await commit('one.md')
  const tip = await commit('two.md')
  const { back, lacks } = await told()
  assert.match(back, /^2 commits there are not on harnessdesk\/lane-1\./)
  assert.deepEqual(lacks, [tip])
  await follow(back)
  assert.ok((await files()).includes('two.md'))
})

test('they are brought when a file they changed is changed again and not committed', LIMIT, async (t) => {
  const { at, commit, told, follow, files } = await lane(t)
  await git(at, 'switch', '-q', '--detach')
  await commit('one.md')
  await writeFile(join(at, 'one.md'), 'more\n')
  await follow((await told()).back)
  assert.ok((await files()).includes('one.md'))
  assert.match(await git(at, 'status', '--porcelain'), /M one\.md/, 'what was not committed is still there')
})

test('back on its branch, it is held to the commits that were left behind until they are there', LIMIT, async (t) => {
  const { repo, at, commit, told, follow, files } = await lane(t)
  await git(at, 'switch', '-q', '--detach')
  const tip = await commit('one.md')
  assert.equal((await told()).named, undefined, 'no branch ever had it, so going back does not throw it away')
  await git(at, 'switch', '-q', OWN)
  const { why, back } = await told([tip])
  assert.match(why, /back on harnessdesk\/lane-1, without 1 commit/)
  await follow(back)
  assert.ok((await files()).includes('one.md'))
  assert.equal(await strayed(at, { project: repo.dir, lane: true, branches: [OWN] }, [tip]), null)
})

test('in the middle of a rebase it says so, and keeps no commit of it', LIMIT, async (t) => {
  const { repo, at, commit, told, follow } = await lane(t)
  await commit('one.md', 'lane\n')
  await writeFile(join(repo.dir, 'one.md'), 'main\n')
  await repo.git('add', '.')
  await repo.git('commit', '-q', '-m', 'main')
  await assert.rejects(git(at, 'rebase', await repo.git('symbolic-ref', '--short', 'HEAD')))
  const { back, lacks } = await told()
  assert.match(back, /in the middle of a rebase/)
  assert.deepEqual(lacks, [])
  await follow(back)
})

/* A person may throw those commits away on purpose. That is only so when nothing has them any more, whoever's it is. */
const thrownAway = async (t: TestContext) => {
  const x = await lane(t)
  await git(x.at, 'switch', '-q', '-c', 'other')
  await x.commit('one.md')
  const tip = await x.commit('two.md')
  assert.equal((await x.told()).named, tip, 'another branch has them')
  await git(x.at, 'switch', '-q', OWN)
  await x.repo.git('branch', '-D', 'other')
  return { ...x, tip }
}

test('commits that nothing has any more are said to be gone, with what brings them back all the same', LIMIT, async (t) => {
  const { told, follow, files, tip } = await thrownAway(t)
  const { why, back, gone } = await told([tip], [tip])
  assert.match(why, /back on harnessdesk\/lane-1, and 2 commits it had when it was not are on no branch any more: they will not be part of the result$/)
  assert.equal(gone, true)
  await follow(back)
  assert.ok((await files()).includes('one.md'))
})

for (const [what, keep] of [
  ['a branch further on', (x, tip) => x.repo.git('branch', 'later', tip)],
  ['a branch with a part of them', (x, tip) => x.repo.git('branch', 'part', `${tip}~1`)],
  ['a tag', (x, tip) => x.repo.git('tag', '-a', '-m', 'Kept', 'kept', tip)],
  ['a remote branch', (x, tip) => x.repo.git('update-ref', 'refs/remotes/origin/other', tip)],
  ['a stash that is not the latest', async (x, tip) => {
    const at = join(tempDir('hd-strayed-stash-'), 'tree')
    await x.repo.git('worktree', 'add', '-q', '--detach', at, tip)
    for (const on of [tip, OWN]) {
      await git(at, 'switch', '-q', '--detach', on)
      await writeFile(join(at, 'README.md'), `on ${on}\n`)
      await git(at, 'stash')
    }
    await x.repo.git('worktree', 'remove', '--force', at)
  }],
  ['a worktree on no branch', (x, tip) => x.repo.git('worktree', 'add', '-q', '--detach', join(tempDir('hd-strayed-away-'), 'tree'), tip)],
  // Git stops at a branch whose commit it does not have.
  ['nobody can say what', (x) => writeFile(join(x.repo.dir, '.git', 'refs', 'heads', 'broken'), `${'1'.repeat(40)}\n`)],
] as readonly (readonly [string, (x: Awaited<ReturnType<typeof thrownAway>>, tip: string) => Promise<unknown>])[]) {
  test(`it is held to commits that are still somewhere: ${what}`, LIMIT, async (t) => {
    const x = await thrownAway(t)
    await keep(x, x.tip)
    const { why, gone } = await x.told([x.tip], [x.tip])
    assert.match(why, /back on harnessdesk\/lane-1, without 2 commits it had when it was not$/)
    assert.equal(gone, undefined)
  })
}

test('one commit made again is only asked for as it is now', LIMIT, async (t) => {
  const { at, commit, told, follow } = await lane(t)
  await git(at, 'switch', '-q', '-c', 'other')
  const first = await commit('one.md', 'first\n')
  await writeFile(join(at, 'one.md'), 'better\n')
  await git(at, 'commit', '-q', '-a', '--amend', '-m', 'one.md')
  const now = await git(at, 'rev-parse', 'HEAD')
  await git(at, 'switch', '-q', OWN)
  const { why, back, lacks } = await told([first, now], [first, now])
  assert.match(why, /without 1 commit it had/)
  assert.deepEqual(lacks, [now])
  await follow(back)
  assert.match((await told([first, now], [first, now])).why, /1 commit it had when it was not is on no branch any more: it will not be part of the result$/)
})
