import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RuntimeId, SessionId } from '@harnessdesk/protocol'

import { filesNow, headInFiles, SinceMessage } from '../src/since-message.js'
import { tempDir } from './scratch.js'

const who = { runtime: 'fake' as RuntimeId, sessionId: 'chat' as SessionId }
/** The files are what these tests are about, so a busy machine may take longer over them. */
const PATIENT = 30_000
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
const write = (cwd: string, file: string, text: string): void => writeFileSync(join(cwd, file), text)
const commit = (cwd: string, file: string, text: string, subject = `Write ${file}`): string => {
  write(cwd, file, text)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', subject)
  return git(cwd, 'rev-parse', 'HEAD')
}

/** A main checkout, a chat's own worktree cut from it, and one commit the chat made before the message. */
const rig = () => {
  const root = realpathSync(tempDir('hd-since-main-'))
  git(root, 'init', '-q', '-b', 'main')
  const start = commit(root, 'shared.txt', 'one\n')
  const tree = join(realpathSync(tempDir('hd-since-tree-')), 'work')
  git(root, 'worktree', 'add', '-q', '-b', 'harnessdesk/task', tree)
  const first = commit(tree, 'first.txt', 'first answer\n', 'First answer')
  const state = join(realpathSync(tempDir('hd-since-state-')), 'review-marks')
  const since = new SinceMessage(state)
  const send = async () => {
    // What was written in the very moment of the press counts as touched after it.
    await new Promise(resolve => setTimeout(resolve, 40))
    await (await since.take(who, tree, PATIENT)).keep()
  }
  const read = () => all(since, who, tree, { start, met: git(root, 'merge-base', 'main', 'harnessdesk/task'), alone: true })
  return { root, tree, start, first, state, since, send, read }
}
/** The two answers a review asks for, as one. */
const all = async (since: SinceMessage, address: typeof who, cwd: string, how: Parameters<SinceMessage['commits']>[1]) =>
  ({ ...await since.commits(cwd, how), ...await since.read(address, cwd) })
const files = (diff: string): string[] => [...diff.matchAll(/^diff --git a\/(.+) b\//gm)].map(found => found[1]!).sort()
type Parts = Awaited<ReturnType<typeof all>>
const fresh = (parts: Parts): { readonly diff: string; readonly unsure: boolean } => {
  if (parts.since?.state !== 'new') throw new assert.AssertionError({ message: `Nothing new: ${JSON.stringify(parts.since)}` })
  return parts.since
}
const subjects = (parts: Parts): string[] => parts.commits.map(one => one.subject)

test('what the answer committed and what it left uncommitted are one comparison, without what was there before', async () => {
  const { root, tree, send, read, state } = rig()
  write(tree, 'shared.txt', 'one\nmine from before\n')
  write(tree, 'loose.txt', 'was here\n')
  const objects = git(root, 'count-objects')
  await send()
  assert.equal(git(root, 'count-objects'), objects, 'nothing is written into the person’s repository')
  assert.equal(git(tree, 'status', '--porcelain'), ' M shared.txt\n?? loose.txt')
  assert.equal((await read()).since, null, 'nothing is new yet')

  // The answer commits everything, what lay there included, and leaves one more file.
  const second = commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  write(tree, 'open.txt', 'not committed\n')
  git(tree, 'add', 'open.txt')
  write(tree, 'new.txt', 'nor is this\n')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['new.txt', 'open.txt', 'second.txt'])
  assert.equal(fresh(parts).unsure, false)
  assert.deepEqual(subjects(parts), ['Second answer', 'First answer'])
  assert.equal(parts.commits[0]!.sha, second)
  assert.equal(git(tree, 'status', '--porcelain'), 'A  open.txt\n?? new.txt')
  assert.equal(readdirSync(join(state, readdirSync(state)[0]!)).filter(name => name !== 'mark.json').length, 1)
})

test('a file taken away and a file replaced by a folder are read as they are', async () => {
  const { tree, send, read } = rig()
  write(tree, 'loose.txt', 'was here\n')
  await send()
  rmSync(join(tree, 'loose.txt'))
  rmSync(join(tree, 'shared.txt'))
  mkdirSync(join(tree, 'shared.txt'))
  write(tree, 'shared.txt/inside.txt', 'a folder now\n')
  assert.deepEqual(files(fresh(await read()).diff), ['loose.txt', 'shared.txt', 'shared.txt/inside.txt'])
})

test('a commit that was amended shows what is new in it, not all of it', async () => {
  const { tree, send, read } = rig()
  await send()
  write(tree, 'more.txt', 'added on request\n')
  git(tree, 'add', '-A')
  git(tree, 'commit', '-q', '--amend', '-m', 'First answer, again')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['more.txt'])
  assert.deepEqual(subjects(parts), ['First answer, again'])
})

test('a rebase onto a branch that moved on leaves that branch’s work out', async () => {
  const { root, tree, send, read } = rig()
  await send()
  commit(root, 'theirs.txt', 'somebody else\n', 'Their work')
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  git(tree, 'rebase', '-q', 'main')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['second.txt'])
  assert.deepEqual(subjects(parts), ['Second answer', 'First answer'])
})

test('a rebase that was given up, and a look at another branch, change nothing of it', async () => {
  const { root, tree, send, read } = rig()
  await send()
  commit(root, 'shared.txt', 'theirs\n', 'Their work')
  commit(tree, 'shared.txt', 'mine\n', 'Second answer')
  assert.throws(() => git(tree, 'rebase', '-q', 'main'))
  assert.deepEqual((await read()).since, { state: 'mixed' }, 'half a rebase is neither')
  git(tree, 'rebase', '--abort')
  git(tree, 'checkout', '-q', '--detach', 'main')
  git(tree, 'checkout', '-q', 'harnessdesk/task')
  assert.deepEqual(files(fresh(await read()).diff), ['shared.txt'])
})

test('the branch it goes to, merged in, leaves its work out, before and after that merge is committed', async () => {
  const { root, tree, send, read } = rig()
  await send()
  commit(root, 'theirs.txt', 'somebody else\n', 'Their work')
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  git(tree, 'merge', '-q', '--no-commit', '--no-ff', 'main')
  assert.deepEqual(files(fresh(await read()).diff), ['second.txt'])
  git(tree, 'commit', '-q', '-m', 'Bring main in')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['second.txt'])
  assert.deepEqual(subjects(parts), ['Second answer', 'First answer'])
})

test('a merge that had to be settled by hand cannot be told apart, and is not claimed', async () => {
  const { root, tree, send, read } = rig()
  commit(tree, 'shared.txt', 'mine\n', 'Mine')
  await send()
  commit(root, 'shared.txt', 'theirs\n', 'Their work')
  assert.throws(() => git(tree, 'merge', '-q', 'main'))
  commit(tree, 'shared.txt', 'both\n', 'Bring main in')
  const parts = await read()
  assert.deepEqual(parts.since, { state: 'mixed' })
  assert.deepEqual(subjects(parts), ['Mine', 'First answer'])
})

test('a fast-forward to work that came in is that work, not this chat’s', async () => {
  const root = realpathSync(tempDir('hd-since-shared-'))
  git(root, 'init', '-q', '-b', 'main')
  const start = commit(root, 'a.txt', 'one\n')
  const since = new SinceMessage(join(realpathSync(tempDir('hd-since-state-')), 'review-marks'))
  const other = join(realpathSync(tempDir('hd-since-other-')), 'other')
  git(root, 'worktree', 'add', '-q', '-b', 'theirs', other)
  await (await since.take(who, root, PATIENT)).keep()
  commit(other, 'theirs.txt', 'somebody else\n', 'Their work')
  git(root, 'merge', '-q', '--ff-only', 'theirs')
  const only = await all(since, who, root, { start })
  assert.deepEqual([only.commits, only.since, only.merged], [[], null, [{ sha: null, name: 'theirs' }]])
  commit(root, 'mine.txt', 'mine\n', 'Mine')
  const parts = await all(since, who, root, { start })
  assert.deepEqual(files(fresh(parts).diff), ['mine.txt'])
  assert.deepEqual(subjects(parts), ['Mine'])
})

test('another branch checked out is not what the answer changed', async () => {
  const { root, tree, send, read } = rig()
  await send()
  commit(root, 'theirs.txt', 'somebody else\n', 'Their work')
  git(tree, 'checkout', '-q', '--detach', 'main')
  const parts = await read()
  assert.deepEqual(parts.since, { state: 'mixed' })
  assert.deepEqual(parts.commits, [])
})

test('commits that were in the branch before the chat began are not listed after a rebase', async () => {
  const { root, tree, first, since } = rig()
  // Another chat takes the worktree over: it starts on what the first one committed.
  const later = { runtime: who.runtime, sessionId: 'later' as SessionId }
  await (await since.take(later, tree, PATIENT)).keep()
  commit(root, 'theirs.txt', 'somebody else\n', 'Their work')
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  git(tree, 'rebase', '-q', 'main')
  const parts = await all(since, later, tree, { start: first, met: git(root, 'rev-parse', 'main') })
  assert.deepEqual(subjects(parts), ['Second answer'])
  assert.deepEqual(files(fresh(parts).diff), ['second.txt'])
})

test('without the files of that moment it says that earlier edits may be among these', async () => {
  const { tree, since, read } = rig()
  write(tree, 'shared.txt', 'one\nmine from before\n')
  await (await since.take(who, tree, 0)).keep()
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['second.txt', 'shared.txt'])
  assert.equal(fresh(parts).unsure, true)
})

test('a message that was refused moves nothing, and a chat that is forgotten leaves nothing behind', async () => {
  const { tree, since, state, send, read } = rig()
  await send()
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  await (await since.take(who, tree)).drop()
  assert.deepEqual(files(fresh(await read()).diff), ['second.txt'])
  await since.forget(who)
  assert.deepEqual(readdirSync(state), [])
  const parts = await read()
  assert.equal(parts.since, null)
  assert.equal(parts.commits.length, 2)
})

test('a folder that is no repository has no mark, and an older one goes', async () => {
  const { tree, since, send, read } = rig()
  await send()
  commit(tree, 'second.txt', 'second answer\n')
  const plain = tempDir('hd-since-plain-')
  await (await since.take(who, plain)).keep()
  assert.equal((await read()).since, null)
  assert.equal(existsSync(join(plain, '.git')), false)
})

/** A desk whose look at the files waits until it is let go: what happens meanwhile happened before it was done. */
const held = (state: string) => {
  let go = (): void => {}
  const gate = new Promise<void>(resolve => { go = resolve })
  return { go: () => go(), since: new SinceMessage(state, async (...asked) => { await gate; return filesNow(...asked) }) }
}

test('the message does not wait for the files, and only what was touched meanwhile is in doubt', async () => {
  const { tree, state, start } = rig()
  write(tree, 'shared.txt', 'one\nmine from before\n')
  write(tree, 'loose.txt', 'was here\n')
  write(tree, 'touched.txt', 'was here too\n')
  await new Promise(resolve => setTimeout(resolve, 40))
  const { go, since } = held(state)
  const mark = await since.take(who, tree, PATIENT)
  // The agent has the message, and is quicker than the look at the files.
  write(tree, 'touched.txt', 'was here too\nand the agent’s line\n')
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  go()
  await mark.keep()
  const parts = await all(since, who, tree, { start })
  assert.deepEqual(files(fresh(parts).diff), ['second.txt', 'touched.txt'])
  assert.match(fresh(parts).diff, /and the agent’s line/)
  assert.equal(fresh(parts).unsure, true)
})

test('a second message does not wait for the first one’s files either, and a quit does not wait at all', async () => {
  const { tree, state, start } = rig()
  const { since } = held(state)
  void (await since.take(who, tree, PATIENT)).keep()
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  void (await since.take(who, tree, PATIENT)).keep()
  await since.close()
  commit(tree, 'third.txt', 'third answer\n', 'Third answer')
  const parts = await all(new SinceMessage(state), who, tree, { start })
  assert.deepEqual(files(fresh(parts).diff), ['third.txt'])
  assert.equal(fresh(parts).unsure, true)
})

test('a message that waits is measured from the press, also after a restart, and never takes the mark back', async () => {
  const { tree, state, since, send, start } = rig()
  await send()
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  await since.take(who, tree, PATIENT, 'q-1')
  assert.deepEqual(files(fresh(await all(since, who, tree, { start })).diff), ['second.txt'], 'it has not gone yet')
  commit(tree, 'after.txt', 'after the press\n', 'After the press')
  await since.close()
  const again = new SinceMessage(state)
  await again.waiting(who, 'q-1').keep()
  assert.deepEqual(files(fresh(await all(again, who, tree, { start })).diff), ['after.txt'])

  // One set for later, and another that went before it.
  await again.take(who, tree, PATIENT, 'q-2')
  commit(tree, 'fourth.txt', 'fourth\n', 'Fourth')
  await (await again.take(who, tree, PATIENT)).keep()
  commit(tree, 'fifth.txt', 'fifth\n', 'Fifth')
  await again.waiting(who, 'q-2').keep()
  assert.deepEqual(files(fresh(await all(again, who, tree, { start })).diff), ['fifth.txt'])
  const home = join(state, readdirSync(state)[0]!)
  const { objects, earlier } = JSON.parse(readFileSync(join(home, 'mark.json'), 'utf8')) as { objects: string; earlier: { objects: string }[] }
  assert.deepEqual(readdirSync(home).filter(name => name !== 'mark.json').sort(), [objects, ...earlier.map(one => one.objects)].sort())
})

test('each message has a name of its own, so a page knows when there is another', async () => {
  const { send, read, since } = rig()
  assert.equal((await read()).message, null)
  assert.equal(await since.marked(who), false)
  await send()
  const { message } = await read()
  assert.equal(typeof message, 'number')
  assert.equal((await read()).message, message)
  assert.equal(await since.marked(who), true)
  await send()
  assert.notEqual((await read()).message, message)
})

test('a helper’s branch that the answer merged is left out, and named with the commit that shows it', async () => {
  const { root, tree, send, read } = rig()
  const helper = join(realpathSync(tempDir('hd-since-helper-')), 'helper')
  git(root, 'worktree', 'add', '-q', '-b', 'helper/parser', helper, 'harnessdesk/task')
  await send()
  assert.deepEqual((await read()).merged, [])
  commit(helper, 'helped.txt', 'from the helper\n', 'Helped')
  git(tree, 'merge', '-q', '--no-ff', '-m', 'Take the parser in', 'helper/parser')
  const merge = git(tree, 'rev-parse', 'HEAD')
  const only = await read()
  assert.equal(only.since, null)
  assert.deepEqual(only.merged, [{ sha: merge, name: 'helper/parser' }])
  commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  const parts = await read()
  assert.deepEqual(files(fresh(parts).diff), ['second.txt'])
  assert.deepEqual(parts.merged, [{ sha: merge, name: 'helper/parser' }])
})

test('a start that was rewritten is said to be', async () => {
  const { root, start, since } = rig()
  assert.equal((await since.commits(root, { start })).rewritten, false)
  write(root, 'shared.txt', 'one\nand more\n')
  git(root, 'commit', '-q', '-a', '--amend', '-m', 'Write shared.txt again')
  assert.equal((await since.commits(root, { start })).rewritten, true)
})

test('of a commit it says only what the folder’s record knows', async () => {
  const { root, tree, start, first, since } = rig()
  const of = (sha: string, from: string | null = start) => since.standing(tree, { start: from, sha })
  assert.equal(await of(first), 'own')
  assert.equal(await of(start), 'before')
  assert.equal(await of(first, null), null, 'without a start nothing is known')

  const theirs = commit(root, 'theirs.txt', 'somebody else\n', 'Their work')
  assert.equal(await of(theirs), 'gone', 'on another branch')
  git(tree, 'merge', '-q', '--no-ff', '-m', 'Bring main in', 'main')
  const merge = git(tree, 'rev-parse', 'HEAD')
  assert.equal(await of(theirs), 'came-in')
  assert.equal(await of(merge), 'own')
  git(root, 'merge', '-q', '--ff-only', 'harnessdesk/task')
  assert.equal(await of(first), 'own', 'merged by now, and its own all the same')

  const second = commit(tree, 'second.txt', 'second answer\n', 'Second answer')
  git(tree, 'commit', '-q', '--amend', '-m', 'Second answer, better')
  assert.equal(await of(second), 'gone')
  git(tree, 'reflog', 'expire', '--expire=all', '--all')
  assert.equal(await of(first), null, 'the record is gone')
})

test('whose commits they are is known only where the chat works alone, and while it worked', async () => {
  const { tree, start, since } = rig()
  const now = Date.now()
  const shared = async (alone: boolean, turns: readonly { readonly from: number; readonly to: number | null }[]) => (await since.commits(tree, { start, alone, turns })).shared
  assert.equal(await shared(true, [{ from: now - 60_000, to: null }]), false)
  assert.equal(await shared(true, []), false, 'nothing speaks against it')
  assert.equal(await shared(true, [{ from: now - 120_000, to: now - 60_000 }]), true, 'made while the agent was not at work')
  assert.equal(await shared(false, [{ from: now - 60_000, to: null }]), true)
})

test('the commit is read from Git’s own files wherever they say it, and from Git where they do not', async () => {
  const { root, tree } = rig()
  const same = async (cwd: string) => assert.equal(await headInFiles(cwd), git(cwd, 'rev-parse', 'HEAD'))
  mkdirSync(join(tree, 'deep', 'er'), { recursive: true })
  await same(root)
  await same(join(tree, 'deep', 'er'))
  git(root, 'pack-refs', '--all')
  await same(root)
  await same(tree)
  git(tree, 'checkout', '-q', '--detach')
  await same(tree)
  assert.equal(await headInFiles(tempDir('hd-since-none-')), null)
  const fresh = tempDir('hd-since-unborn-')
  git(fresh, 'init', '-q')
  assert.equal(await headInFiles(fresh), null)
})

test('what was done between two messages is kept for a page that saw the first of them, each on its own', async () => {
  const { tree, since, send } = rig()
  await send()
  const first = (await since.read(who, tree)).message!
  commit(tree, 'one.txt', 'one\n', 'One')
  await send()
  // Nobody asks while this one is the last.
  write(tree, 'two.txt', 'two, not committed\n')
  await send()
  commit(tree, 'three.txt', 'three\n', 'Three')
  const { message, since: now, answers } = await since.read(who, tree, { after: first })
  assert.equal(now?.state === 'new' && files(now.diff).join(), 'three.txt')
  assert.deepEqual(answers.map(one => [one.since?.state === 'new' && files(one.since.diff), one.whole]), [[['one.txt'], true], [['two.txt'], true]])
  assert.equal(answers[0]!.message, first)
  assert.equal(answers[0]!.until, answers[1]!.message)
  assert.equal(answers[1]!.until, message)
  assert.deepEqual((await since.read(who, tree)).answers, [], 'only for whoever saw an earlier one')
  assert.deepEqual((await since.read(who, tree, { after: message! })).answers, [])
})

test('between two messages, too, a merged branch is left out and named, and a file in doubt is not shown as taken back', async () => {
  const { root, tree, state, send, since } = rig()
  const helper = join(realpathSync(tempDir('hd-since-helper-')), 'helper')
  git(root, 'worktree', 'add', '-q', '-b', 'helper/parser', helper, 'harnessdesk/task')
  write(tree, 'mine.txt', 'was here\n')
  await send()
  const first = (await since.read(who, tree)).message!
  commit(helper, 'helped.txt', 'from the helper\n', 'Helped')
  git(tree, 'merge', '-q', '--no-ff', '-m', 'Take the parser in', 'helper/parser')
  write(tree, 'answer.txt', 'an answer\n')
  await new Promise(resolve => setTimeout(resolve, 40))
  const { go, since: slow } = held(state)
  const mark = await slow.take(who, tree, PATIENT)
  write(tree, 'mine.txt', 'was here\nand more after the note\n')
  go()
  await mark.keep()
  const { answers, since: now } = await since.read(who, tree, { after: first })
  assert.deepEqual(answers.map(one => one.since?.state === 'new' && files(one.since.diff)), [['answer.txt']])
  assert.equal(answers[0]!.whole, false)
  assert.deepEqual(answers[0]!.merged, [{ sha: git(tree, 'rev-parse', 'HEAD'), name: 'helper/parser' }])
  assert.deepEqual(now?.state === 'new' && files(now.diff), ['mine.txt'], 'it is new after the note instead')
})
