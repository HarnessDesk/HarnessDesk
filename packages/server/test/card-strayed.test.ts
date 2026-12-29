import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { strayed, strayedAdvice, type Named } from '../src/card-commit.js'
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
  const look = (left: readonly string[] = [], named: readonly Named[] = []) => strayed(at, { project: repo.dir, lane: true, branches: [OWN] }, left, named)
  const told = async (left: readonly string[] = [], named: readonly Named[] = []) => {
    const found = await look(left, named)
    assert.ok(found, 'it is not right')
    return found
  }
  const follow = async (back: string): Promise<void> => {
    await promisify(execFile)('sh', ['-c', commandIn(back)], { cwd: repo.dir, timeout: 20_000 })
    assert.equal(await git(at, 'symbolic-ref', '--short', 'HEAD'), OWN)
    assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), main, 'the project’s own branch was left alone')
  }
  const files = async (): Promise<string[]> => (await repo.git('ls-tree', '--name-only', OWN)).split('\n')
  return { repo, at, commit, look, told, follow, files }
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
const on = (branch: string, ...commits: string[]): readonly Named[] => commits.map((commit) => ({ commit, branch }))

/** Two commits made on `other`, and the worktree back on its own branch. */
const leftBehind = async (t: TestContext) => {
  const x = await lane(t)
  await git(x.at, 'switch', '-q', '-c', 'other')
  await x.commit('one.md')
  const tip = await x.commit('two.md')
  assert.deepEqual((await x.told()).named, on('other', tip), 'another branch has them')
  await git(x.at, 'switch', '-q', OWN)
  /** What is changed on another branch, in a checkout of its own. */
  const away = async (...steps: string[][]): Promise<void> => {
    const tree = join(tempDir('hd-strayed-away-'), 'tree')
    await x.repo.git('worktree', 'add', '-q', '-f', tree, (await x.repo.git('branch', '--format=%(refname:short)', '--list', 'other', 'moved')).split('\n')[0]!)
    for (const step of steps) await git(tree, ...step)
    await x.repo.git('worktree', 'remove', '--force', tree)
  }
  return { ...x, tip, away }
}
const thrownAway = async (t: TestContext) => {
  const x = await leftBehind(t)
  await x.repo.git('branch', '-D', 'other')
  return x
}

test('commits that nothing has any more are said to be gone, with what brings them back all the same', LIMIT, async (t) => {
  const { told, follow, files, tip } = await thrownAway(t)
  const { why, back, gone } = await told([tip], on('other', tip))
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
    for (const to of [tip, OWN]) {
      await git(at, 'switch', '-q', '--detach', to)
      await writeFile(join(at, 'README.md'), `on ${to}\n`)
      await git(at, 'stash')
    }
    await x.repo.git('worktree', 'remove', '--force', at)
  }],
  ['a worktree on no branch', (x, tip) => x.repo.git('worktree', 'add', '-q', '--detach', join(tempDir('hd-strayed-away-'), 'tree'), tip)],
  // Git stops at a branch whose commit it does not have.
  ['nobody can say what', (x) => writeFile(join(x.repo.dir, '.git', 'refs', 'heads', 'broken'), `${'1'.repeat(40)}\n`)],
  // Read through it, the branch would seem to have them.
  ['a commit put in place of the branch’s own', (x, tip) => x.repo.git('replace', '--graft', OWN, `${OWN}^`, tip)],
] as readonly (readonly [string, (x: Awaited<ReturnType<typeof thrownAway>>, tip: string) => Promise<unknown>])[]) {
  test(`it is held to commits that are still somewhere: ${what}`, LIMIT, async (t) => {
    const x = await thrownAway(t)
    await x.commit('own.md')
    await keep(x, x.tip)
    const { why, gone } = await x.told([x.tip], on('other', x.tip))
    assert.match(why, /back on harnessdesk\/lane-1, without 2 commits it had when it was not$/)
    assert.equal(gone, undefined)
  })
}

/** The commit out of the repository, as a prune leaves it. */
const prune = (x: Awaited<ReturnType<typeof leftBehind>>, commit: string) =>
  rm(join(x.repo.dir, '.git', 'objects', commit.slice(0, 2), commit.slice(2)))

test('a commit the repository has no more is held, and no command names it', LIMIT, async (t) => {
  const x = await thrownAway(t)
  await prune(x, x.tip)
  const found = await x.told([x.tip], on('other', x.tip))
  assert.match(found.why, /back on harnessdesk\/lane-1, and Git could not read 1 commit it had when it was not: it is no longer in the repository$/)
  assert.deepEqual([found.lacks, found.gone], [[x.tip], undefined])
  assert.equal(found.back, 'Make it again there if it is still needed, and choose Mark done on the card')
  assert.equal(strayedAdvice(found), 'End your turn and say so: the card then waits for the person.', 'the agent cannot put it right')
  assert.notEqual(await x.look([x.tip]), null, 'whoever had it')

  // From another branch, only what is there is brought back.
  await git(x.at, 'switch', '-q', '-c', 'third')
  const more = await x.commit('three.md')
  const { back, lacks } = await x.told([x.tip], on('other', x.tip))
  assert.match(back, /^2 commits there are not on harnessdesk\/lane-1\. Git could not read 1 of them: it is no longer in the repository\. Switch back, and bring the other: /)
  assert.ok(!back.includes(x.tip), back)
  assert.deepEqual(lacks, [more, x.tip])
  await x.follow(back)
})

test('a commit that is there and cannot be read is not said to be gone from the repository', LIMIT, async (t) => {
  const x = await thrownAway(t)
  await prune(x, await x.repo.git('rev-parse', `${x.tip}~1`))
  const { why, back, instead } = await x.told([x.tip], on('other', x.tip))
  assert.match(why, /and Git could not read 1 commit it had when it was not$/)
  assert.ok(!back.includes('git -C'), back)
  assert.equal(instead, 'If it is not needed, choose Mark done on the card')
})

test('a folder and a project Git cannot read hold a card that lacked commits', LIMIT, async () => {
  const made = { project: tempDir('hd-strayed-none-'), lane: true, branches: [OWN] }, folder = tempDir('hd-strayed-none-')
  assert.equal(await strayed(folder, made), null, 'what is refused then has its own words')
  const found = await strayed(folder, made, ['1'.repeat(40)])
  assert.match(found?.why ?? '', /^Git could not read this Seat’s folder$/)
  assert.deepEqual(found?.lacks, ['1'.repeat(40)])
})

/* A branch that still stands did not go: what counts is what it has now, never a version it no longer has. */
for (const [what, change] of [
  ['amended', (x) => x.away(['commit', '-q', '--amend', '--allow-empty', '-m', 'Better words'])],
  ['renamed and amended', async (x) => { await x.repo.git('branch', '-m', 'other', 'moved'); await x.away(['commit', '-q', '--amend', '--allow-empty', '-m', 'Better words']) }],
  ['rebased', async (x) => {
    await x.repo.git('commit', '-q', '--allow-empty', '-m', 'The next change')
    await x.away(['rebase', '-q', await x.repo.git('symbolic-ref', '--short', 'HEAD')])
  }],
  ['amended and then rebased', async (x) => {
    await x.repo.git('commit', '-q', '--allow-empty', '-m', 'The next change')
    await x.away(['rm', '-q', 'one.md'], ['commit', '-q', '--amend', '-m', 'Less'], ['rebase', '-q', await x.repo.git('symbolic-ref', '--short', 'HEAD')])
  }],
  // The change itself is another one then, so nothing says by its content that it is the same.
  ['committed to again, and rebased over a conflict', async (x) => {
    await writeFile(join(x.repo.dir, 'two.md'), 'main\n')
    await x.repo.git('add', '.')
    await x.repo.git('commit', '-q', '-m', 'The next change')
    await x.away(['commit', '-q', '--allow-empty', '-m', 'Part three'], ['rebase', '-q', '-X', 'theirs', await x.repo.git('symbolic-ref', '--short', 'HEAD')])
  }],
] as readonly (readonly [string, (x: Awaited<ReturnType<typeof leftBehind>>) => Promise<unknown>])[]) {
  test(`a branch that was ${what} is asked for as it is now`, LIMIT, async (t) => {
    const x = await leftBehind(t)
    await change(x)
    const name = what.startsWith('renamed') ? 'moved' : 'other', now = await x.repo.git('rev-parse', name)
    assert.equal(await x.repo.git('for-each-ref', `--contains=${x.tip}`), '', 'nothing has the version from before')
    const found = await x.told([x.tip], on('other', x.tip))
    assert.match(found.why, /without \d commits it had when it was not$/)
    assert.deepEqual([found.gone, found.lacks, found.named], [undefined, [now], on(name, now)])
    await x.follow(found.back)
    const then = await x.look([x.tip, now], [...on('other', x.tip), ...on(name, now)])
    // A rebase over a conflict may as well have left it out: that is said once.
    if (what.includes('conflict')) assert.match(then?.gone ? then.why : '', /and 1 commit it had when it was not was left out or changed by a rebase: it will not be part of the result as it was$/)
    else assert.equal(then, null)
  })
}

for (const [what, leave] of [
  ['skipped after a conflict', async (x) => {
    await x.commit('one.md', 'lane\n')
    await git(x.at, 'switch', '-q', 'other')
    await assert.rejects(git(x.at, 'rebase', OWN))
    await git(x.at, 'rebase', '--skip')
    // What is left of it goes the same way.
    await git(x.at, 'rebase', '-q', '--onto', OWN, 'other')
  }],
  ['dropped', async (x) => {
    await git(x.at, 'switch', '-q', 'other')
    await git(x.at, '-c', 'sequence.editor=sed -i.bak s/^pick/drop/', 'rebase', '-q', '-i', 'HEAD~2')
  }],
] as readonly (readonly [string, (x: Awaited<ReturnType<typeof leftBehind>>) => Promise<unknown>])[]) {
  test(`commits a rebase ${what} are said once, though their branch still stands`, LIMIT, async (t) => {
    const x = await leftBehind(t)
    await leave(x)
    assert.equal(await x.repo.git('rev-parse', 'other'), await x.repo.git('rev-parse', OWN), 'the branch has nothing of its own')
    const away = await x.told([x.tip], on('other', x.tip))
    assert.deepEqual([away.lacks, away.gone], [[x.tip], undefined], 'and holds the card from there too')
    assert.ok(!away.back.includes(x.tip), away.back)
    await x.follow(away.back)
    const { why, gone, lacks } = await x.told([x.tip], on('other', x.tip))
    assert.match(why, /and 2 commits it had when it was not were left out or changed by a rebase: they will not be part of the result as they were$/)
    assert.deepEqual([gone, lacks], [true, [x.tip]])
  })
}

test('commits thrown away hold the card from another branch too, and are not brought back', LIMIT, async (t) => {
  const x = await thrownAway(t)
  await git(x.at, 'switch', '-q', '-c', 'third')
  const { back, lacks } = await x.told([x.tip], on('other', x.tip))
  assert.deepEqual(lacks, [x.tip])
  assert.ok(!back.includes(x.tip), back)
})

test('a commit taken back on a branch that still stands is asked for as before', LIMIT, async (t) => {
  const x = await leftBehind(t)
  await x.away(['reset', '-q', '--hard', 'HEAD~2'])
  const { why, gone, lacks } = await x.told([x.tip], on('other', x.tip))
  assert.match(why, /without 2 commits it had when it was not$/)
  assert.deepEqual([gone, lacks], [undefined, [x.tip]])
})

test('a branch whose log is gone is asked for beside the commit', LIMIT, async (t) => {
  const x = await leftBehind(t)
  await x.away(['commit', '-q', '--amend', '--allow-empty', '-m', 'Better words'])
  await rm(join(x.repo.dir, '.git', 'logs', 'refs', 'heads', 'other'))
  const now = await x.repo.git('rev-parse', 'other')
  const { gone, lacks, named } = await x.told([x.tip], on('other', x.tip))
  assert.deepEqual([gone, lacks, named], [undefined, [now, x.tip], on('other', now)])
})

test('another branch that got the name later is not asked for, and the commits are said to be gone', LIMIT, async (t) => {
  const x = await thrownAway(t)
  await x.repo.git('commit', '-q', '--allow-empty', '-m', 'Not of this card')
  await x.repo.git('branch', 'other')
  const now = await x.repo.git('rev-parse', 'other')
  const { why, back, gone, lacks, named } = await x.told([x.tip], on('other', x.tip))
  assert.match(why, /and 2 commits it had when it was not are on no branch any more: they will not be part of the result$/)
  assert.deepEqual([gone, lacks, named], [true, [x.tip], undefined])
  assert.ok(!back.includes(now), back)
})

test('one look asks Git once for the names branches were given', LIMIT, async (t) => {
  const x = await leftBehind(t)
  const first = await x.repo.git('rev-parse', `${x.tip}~1`), at = tempDir('hd-strayed-git-'), log = join(at, 'log'), path = process.env['PATH']
  await x.repo.git('branch', '-D', 'other')
  await writeFile(join(at, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nPATH='${path}' exec git "$@"\n`, { mode: 0o755 })
  t.after(() => { process.env['PATH'] = path })
  process.env['PATH'] = `${at}:${path}`
  const { gone } = await x.told([first, x.tip], [...on('other', first), ...on('more', first), ...on('other', x.tip)])
  assert.equal(gone, true)
  assert.equal((await readFile(log, 'utf8')).split('\n').filter((line) => line.includes('--grep-reflog=')).length, 1)
})
