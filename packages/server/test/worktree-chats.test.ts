import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { runtimeId, sessionId, type SessionSummary } from '@harnessdesk/protocol'

import { SessionIndex } from '../src/session-index.js'
import { WorktreesWithChats } from '../src/worktree-chats.js'
import { markWorktree, worktreeHome } from '../src/worktree.js'
import { tempDir } from './scratch.js'

const runtime = runtimeId('fake')
const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args])).stdout

const desk = async (t: TestContext) => {
  const base = await realpath(await tempDir('worktree-chats-'))
  const repo = join(base, 'repo')
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
  // Merging back commits as whoever works here, with none of this file's own settings.
  await git(repo, 'config', 'user.name', 'Jane Doe')
  await git(repo, 'config', 'user.email', 'dev@example.com')
  await git(repo, 'commit', '--allow-empty', '-q', '-m', 'fixture')
  /** What the list was told, change by change. */
  const heard: (readonly SessionSummary[])[] = []
  const index = new SessionIndex(':memory:', change => heard.push(change.upserted))
  t.after(() => index.close())
  const worktrees = new WorktreesWithChats(join(base, 'state'), index)
  const chat = (id: string, path: string, branch: string | null, createdAt: number, title: string | null = `Chat ${id}`): void => {
    const summary: SessionSummary = { runtime, id: sessionId(id), title, preview: `Opening of ${id}`, cwd: path, status: { type: 'notLoaded' }, createdAt, updatedAt: createdAt }
    index.upsert(summary, { origin: 'desk', archived: false })
    index.rememberWorktree({ runtime, id: summary.id, path, branch, root: repo, state: 'present' })
  }
  const chatOf = async (path: string) => (await worktrees.list(repo)).find((tree) => tree.path === path)?.chat
  return { repo, index, worktrees, chat, chatOf, heard }
}
const name = (id: string) => JSON.stringify([runtime, id])

test('a worktree names the chat it was made for, not one that came to it later', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-one' })
  // The chat that came later is older than the worktree's own: only the worktree's mark says who was first.
  chat('maker', tree.path, tree.branch, 20)
  chat('reviewer', tree.path, tree.branch, 10)
  await markWorktree(tree.path, [name('maker'), name('reviewer')])
  const expected = { runtime, sessionId: 'maker', title: 'Chat maker', preview: 'Opening of maker', createdAt: 20 }
  assert.deepEqual(await chatOf(tree.path), expected)

  // Archiving it takes nothing away, and a rename shows.
  index.setArchived(runtime, sessionId('maker'), true)
  assert.deepEqual(await chatOf(tree.path), expected)
  index.setTitle(runtime, sessionId('maker'), 'Renamed since')
  assert.deepEqual(await chatOf(tree.path), { ...expected, title: 'Renamed since' })

  // So does deleting it: the title its worktree record kept is still the name.
  index.remove(runtime, sessionId('maker'))
  assert.equal((await chatOf(tree.path))?.title, 'Renamed since')
})

test('a worktree with no mark names the first chat recorded in it', async (t) => {
  const { repo, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-two' })
  chat('second', tree.path, tree.branch, 20)
  chat('first', tree.path, tree.branch, 10, null)
  assert.deepEqual(await chatOf(tree.path), { runtime, sessionId: 'first', title: null, preview: 'Opening of first', createdAt: 10 })
})

test('a worktree nobody chatted in, one whose chat has left it, and the main checkout name no chat', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const empty = await worktrees.create(repo, { name: 'session-three' })
  const reused = await worktrees.create(repo, { name: 'session-four' })
  chat('gone', reused.path, reused.branch, 10)
  index.worktreeState(reused.path, 'removed')
  assert.equal(await chatOf(empty.path), undefined)
  assert.equal(await chatOf(reused.path), undefined)
  assert.equal(await chatOf(repo), undefined)
})

const commit = async (path: string, file: string, text = `${file}\n`): Promise<void> => {
  await writeFile(join(path, file), text)
  await git(path, 'add', file)
  await git(path, 'commit', '-q', '-m', `Change ${file}`)
}

/** Every git started while `during` runs, as its arguments. */
const gitStarted = async (t: TestContext, during: () => Promise<unknown>, line = '$*'): Promise<readonly string[]> => {
  const bin = await realpath(await tempDir('worktree-chats-bin-')), log = join(bin, 'log')
  const path = process.env['PATH'] ?? ''
  const real = (await run('/bin/sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(log, '')
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "${line}" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
  const restore = () => { process.env['PATH'] = path }
  t.after(restore)
  process.env['PATH'] = `${bin}${delimiter}${path}`
  try { await during() } finally { restore() }
  return (await readFile(log, 'utf8')).split('\n').filter(Boolean)
}
const posix = { skip: process.platform === 'win32' ? 'counts through a shell script on PATH' : false }

test('a listing costs four git processes at most, however many worktrees there are', posix, async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  // What each listing asked about the work, to wait for without asking again.
  const settled = t.mock.method(worktrees, 'settled')
  const answered = () => Promise.all(settled.mock.calls.map(call => call.result))
  await git(repo, 'branch', 'next')
  await git(repo, 'branch', 'other')
  // Made by git itself, in the desk's folder: this counts a listing, not what making a worktree costs.
  const home = await worktreeHome(repo, join(repo, '..', 'state'))
  const tip = (await git(repo, 'commit-tree', '-p', 'HEAD', '-m', 'Ahead', 'HEAD^{tree}')).trim()
  for (let at = 0; at < 24; at += 1) {
    const path = join(home, `session-${at}`), branch = `harnessdesk/session-${at}`
    await git(repo, 'worktree', 'add', '-q', '-b', branch, path, at % 2 ? tip : 'main')
    chat(`chat-${at}`, path, branch, at)
    index.setWorktreeWork(path, { from: ['main', 'next', 'other'][at % 3]!, clean: (await git(path, 'rev-parse', 'HEAD')).trim() })
  }
  const one = await gitStarted(t, async () => {
    assert.equal((await worktrees.list(repo)).filter(tree => tree.chat).length, 24)
    await answered()
  })
  assert.ok(one.length <= 4, `${one.length} processes:\n${one.join('\n')}`)
  assert.ok(index.list({ pageSize: 50 }).data.some(row => row.worktree?.done), 'the listing asked what is merged')

  // Asked for eight times at once: the one that runs, and one more for everybody who asked meanwhile.
  const eight = await gitStarted(t, async () => {
    await Promise.all(Array.from({ length: 8 }, () => worktrees.list(repo)))
    await answered()
  })
  assert.ok(eight.length <= 8, `${eight.length} processes:\n${eight.join('\n')}`)
})

test('a listing answers with the names before anything is asked about the work', posix, async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-named' })
  chat('maker', tree.path, tree.branch, 1)
  index.setWorktreeWork(tree.path, { from: 'main', clean: tree.head! })
  // The question about the work never answers.
  let asked = false
  t.mock.method(worktrees, 'settled', () => { asked = true; return new Promise(() => {}) })
  assert.equal((await worktrees.list(repo)).find(one => one.path === tree.path)?.chat?.title, 'Chat maker')
  assert.equal(asked, true)
})

test('a listing and the look at a turn’s end read the repository the guarded way', posix, async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-guarded', base: 'main' })
  chat('maker', tree.path, tree.branch, 1)
  const started = await gitStarted(t, async () => {
    await worktrees.turnEnded({ path: tree.path, branch: tree.branch, root: repo })
    await worktrees.list(repo)
    await worktrees.settled(repo)
  }, '${GIT_NO_LAZY_FETCH:-0} $*')
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.done, true)
  // Settings and folder paths are read from files alone.
  const read = started.filter(line => !/ config | --path-format=absolute /.test(line))
  assert.ok(read.length >= 5, started.join('\n'))
  assert.deepEqual(read.filter(line => !line.startsWith('1 ')), [])
})

test('a listing compares no contents, so it starts no merge driver a repository sets up', posix, async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const started = join(repo, '..', 'started')
  await commit(repo, '.gitattributes', '*.txt merge=ours-only\n')
  await commit(repo, 'shared.txt', 'first\n')
  await git(repo, 'config', 'merge.ours-only.driver', `touch '${started}'`)
  const tree = await worktrees.create(repo, { name: 'session-driver' })
  chat('maker', tree.path, tree.branch, 1)
  await commit(tree.path, 'shared.txt', 'theirs\n')
  await commit(repo, 'shared.txt', 'ours\n')
  await worktrees.turnEnded({ path: tree.path, branch: tree.branch, root: repo })
  await worktrees.list(repo)
  await worktrees.settled(repo)
  await assert.rejects(access(started), 'the driver was started')
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.done, undefined)
})

test('a chat’s work is done only when it is known to be: committed, and in the branch it was made from', async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  await git(repo, 'branch', 'next')
  const made = async (id: string, base?: string) => {
    const tree = await worktrees.create(repo, { name: `session-${id}`, ...(base ? { base } : {}) })
    chat(id, tree.path, tree.branch, 1)
    return { ...tree, root: repo }
  }
  const done = () => index.list().data.filter(row => row.worktree?.done).map(row => String(row.id)).sort()
  const fresh = await made('fresh'), ahead = await made('ahead'), merged = await made('merged'), squashed = await made('squashed')
  const unsaved = await made('unsaved'), elsewhere = await made('elsewhere', 'next'), quiet = await made('quiet')
  await Promise.all([ahead, merged, squashed, elsewhere, quiet].map(tree => commit(tree.path, `${tree.branch!.split('/').at(-1)}.txt`)))
  await writeFile(join(unsaved.path, 'draft.txt'), 'not committed\n')
  for (const tree of [merged, elsewhere, quiet]) await git(repo, 'merge', '-q', '--no-edit', tree.branch!)
  await git(repo, 'merge', '-q', '--squash', squashed.branch!)
  await git(repo, 'commit', '-q', '-m', 'Both at once')

  // Nobody has asked yet: nothing is known, a listing included.
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), [])

  // `quiet` never ended a turn, and `elsewhere` was made from a branch that does not have it.
  await Promise.all([fresh, ahead, merged, squashed, unsaved, elsewhere].map(tree => worktrees.turnEnded(tree)))
  assert.deepEqual(done(), ['fresh', 'merged'])

  // What the main checkout is on now changes nothing.
  await git(repo, 'checkout', '-q', 'next')
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['fresh', 'merged'])

  // Merged outside the desk: the next listing hears it. Merged by the desk: at once.
  await git(repo, 'merge', '-q', '--no-edit', elsewhere.branch!)
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['elsewhere', 'fresh', 'merged'])

  // A turn that begins, and a commit made by hand, take it back.
  worktrees.turnStarted(merged)
  assert.deepEqual(done(), ['elsewhere', 'fresh'])
  await commit(fresh.path, 'by-hand.txt')
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['elsewhere'])

  // The branch it was made from is gone: not known, so not done.
  await git(repo, 'checkout', '-q', 'main')
  await git(repo, 'branch', '-D', 'next')
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), [])
})

test('worktrees from before any of this was kept are looked at once, and what cannot be told stays in view', async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  // As an older build left them: made by git itself, with nothing on record but where some were cut from.
  const home = await worktreeHome(repo, join(repo, '..', 'state'))
  const made = async (id: string, start: string | null = 'main') => {
    const path = join(home, `session-${id}`), branch = `harnessdesk/session-${id}`
    await git(repo, 'worktree', 'add', '-q', '-b', branch, path, 'main')
    if (start) await git(repo, 'config', `branch.${branch}.harnessdeskStartBranch`, start)
    chat(id, path, branch, 1)
    return { path, branch, root: repo }
  }
  const done = () => index.list().data.filter(row => row.worktree?.done).map(row => String(row.id)).sort()
  const [merged, ahead, unsaved, unrecorded, gone, working, archived] = [await made('merged'), await made('ahead'), await made('unsaved'), await made('unrecorded', null), await made('gone'), await made('working'), await made('archived')]
  for (const tree of [merged, ahead, unrecorded]) await commit(tree.path, `${tree.branch.split('/').at(-1)}.txt`)
  await writeFile(join(unsaved.path, 'draft.txt'), 'not committed\n')
  for (const tree of [merged, unrecorded]) await git(repo, 'merge', '-q', '--no-edit', tree.branch)
  await rm(gone.path, { recursive: true })
  index.setArchived(runtime, sessionId('archived'), true)
  await worktrees.list(repo)
  await worktrees.settled(repo)
  assert.deepEqual(done(), [], 'a listing does not look inside them')

  worktrees.turnStarted(working)
  await worktrees.lookAtOlder(() => false)
  assert.deepEqual(done(), ['merged', 'unrecorded'], 'with no start on record it is the branch the project has checked out')
  assert.equal(index.worktreeWork(archived.path).clean, null, 'one in the archive takes no room in the list')
  const again = await gitStarted(t, () => worktrees.lookAtOlder(() => false))
  assert.deepEqual(again.filter(line => line.includes('status')), [], 'each is looked at once')

  // The project is on another branch by now: work that is in its default branch is done, work that is in neither is not.
  const [usual, later] = [await made('usual', null), await made('later', null)]
  for (const tree of [usual, later]) await commit(tree.path, `${tree.branch.split('/').at(-1)}.txt`)
  await git(repo, 'branch', 'topic')
  await git(repo, 'merge', '-q', '--no-edit', usual.branch)
  await git(repo, 'switch', '-q', 'topic')
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  await worktrees.lookAtOlder(() => false)
  assert.deepEqual(done(), ['merged', 'unrecorded', 'usual'])
  // Merged after it was looked at, and with a tag in the way of the short name.
  await git(repo, 'symbolic-ref', '-d', 'refs/remotes/origin/HEAD')
  await git(repo, 'switch', '-q', 'main')
  await git(repo, 'tag', 'main')
  await git(repo, 'merge', '-q', '--no-edit', later.branch)
  await worktrees.settled(repo)
  await git(repo, 'tag', '-d', 'main')
  assert.deepEqual(done(), ['later', 'merged', 'unrecorded', 'usual'])
  await git(repo, 'switch', '-q', 'topic')
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['later', 'merged', 'unrecorded', 'usual'], 'what the project is on afterwards changes nothing')
  await commit(later.path, 'by-hand.txt')
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['merged', 'unrecorded', 'usual'])

  // A quit in between leaves the rest for the next start: before the look, and before the question about merges.
  await made('late')
  await worktrees.lookAtOlder(() => true)
  assert.deepEqual(done(), ['merged', 'unrecorded', 'usual'])
  let asked = 0
  await worktrees.lookAtOlder(() => ++asked > 2)
  assert.deepEqual(done(), ['merged', 'unrecorded', 'usual'])
  await worktrees.lookAtOlder(() => false)
  assert.deepEqual(done(), ['late', 'merged', 'unrecorded', 'usual'])
})

test('a worktree nothing can be said of is looked at once too', async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const home = await worktreeHome(repo, join(repo, '..', 'state')), path = join(home, 'session-loose')
  await git(repo, 'worktree', 'add', '-q', '--detach', path, 'main')
  chat('loose', path, null, 1)
  await git(repo, 'checkout', '-q', '--detach')
  assert.ok((await gitStarted(t, () => worktrees.lookAtOlder(() => false))).some(line => line.includes('status')))
  assert.deepEqual(await gitStarted(t, () => worktrees.lookAtOlder(() => false)), [])
  assert.ok(!index.list().data[0]!.worktree?.done)
})

test('a start branch that is gone takes no other chat’s place in the question', posix, async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const clean = (await git(repo, 'rev-parse', 'HEAD')).trim()
  // The ones that are gone come first: as many worktrees as the others, and recorded before them.
  for (const [at, from] of ['gone', 'gone-too', 'topic/deep', 'main'].entries()) {
    const branch = `harnessdesk/session-${at}`, path = join(repo, '..', `session-${at}`)
    await git(repo, 'branch', branch)
    chat(from, path, branch, at)
    index.setWorktreeWork(path, { from, clean })
  }
  const done = () => index.list({ pageSize: 50 }).data.filter(row => row.worktree?.done).map(row => String(row.id)).sort()
  await git(repo, 'branch', 'topic/deep')
  const started = await gitStarted(t, () => worktrees.settled(repo))
  assert.ok(started.length <= 2, started.join('\n'))
  assert.deepEqual(done(), ['main', 'topic/deep'])

  // The same when git keeps its branches in one file.
  for (const from of ['main', 'topic/deep']) index.setWorktreeWork(join(repo, '..', `session-${from === 'main' ? 3 : 2}`), { done: false })
  await git(repo, 'pack-refs', '--all')
  await worktrees.settled(repo)
  assert.deepEqual(done(), ['main', 'topic/deep'])
})

test('a worktree that was moved keeps the name of the chat it was made for, archived too', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-moved' })
  chat('maker', tree.path, tree.branch, 1)
  chat('reviewer', tree.path, tree.branch, 2)
  await markWorktree(tree.path, [name('maker'), name('reviewer')])
  const to = join(repo, '..', 'moved-here')
  await git(repo, 'worktree', 'move', tree.path, to)
  assert.equal((await chatOf(to))?.title, 'Chat maker')
  // Archived after the move, its old folder is not there any more.
  index.setArchived(runtime, sessionId('maker'), true)
  index.worktreeState(tree.path, 'removed')
  assert.equal((await chatOf(to))?.title, 'Chat maker')
  // One nobody made a chat for, beside it, has no name to give.
  await git(repo, 'worktree', 'add', '-q', '-b', 'by-hand', join(repo, '..', 'by-hand'))
  assert.equal(await chatOf(join(repo, '..', 'by-hand')), undefined)
})

test('merging a worktree back says its work is done', async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-back' })
  chat('maker', tree.path, tree.branch, 1)
  await commit(tree.path, 'work.txt')
  // Main has moved on, so merging back first merges it into the worktree.
  await commit(repo, 'meanwhile.txt')
  await worktrees.turnEnded({ path: tree.path, branch: tree.branch, root: repo })
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.done, undefined)
  const { branch, tip } = await worktrees.mergeState(tree.path)
  await worktrees.mergeBack(tree.path, 'main', undefined, { branch: branch!, tip: tip!, mergeHead: null })
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.done, true)
})

test('a turn that began while the last one was looked at leaves the work unknown', async (t) => {
  const { repo, index, worktrees, chat } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-again' })
  chat('maker', tree.path, tree.branch, 1)
  const looking = worktrees.turnEnded({ path: tree.path, branch: tree.branch, root: repo })
  worktrees.turnStarted(tree)
  await looking
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.done, undefined)
})

test('a chat that came to a worktree later says whose it is, archived or not', async (t) => {
  const { repo, index, worktrees, chat, heard } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-shared' })
  // The reviewer's chat is the older one: only the worktree's names say who was first.
  chat('maker', tree.path, tree.branch, 20)
  chat('reviewer', tree.path, tree.branch, 10)
  index.nameWorktree(tree.path, [name('maker'), name('reviewer')])
  index.setArchived(runtime, sessionId('maker'), true)
  assert.deepEqual(index.get(runtime, sessionId('reviewer'))?.worktree?.madeFor, { runtime, sessionId: 'maker', title: 'Chat maker', preview: 'Opening of maker', createdAt: 20 })
  assert.equal(index.get(runtime, sessionId('maker'))?.worktree?.madeFor, undefined)
  // A rename reaches the rows that show the name.
  heard.length = 0
  index.setTitle(runtime, sessionId('maker'), 'Renamed since')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(heard.flat().find(row => String(row.id) === 'reviewer')?.worktree?.madeFor?.title, 'Renamed since')
})

/** A conversation recorded and signed in a worktree, as one started there is: its mark and the index both add it at the end. */
const joins = async (index: SessionIndex, path: string, id: string): Promise<void> => {
  await markWorktree(path, [name(id)])
  index.nameWorktree(path, [...index.worktreeNames(path), name(id)])
}

test('the first chat keeps the name when its record there has ended and the folder still stands, archived too', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-ended' })
  chat('worker', tree.path, tree.branch, 1)
  await joins(index, tree.path, 'worker')
  // The folder was not found for a while, so the record says it went; it is here again.
  index.worktreeState(tree.path, 'removed')
  index.setArchived(runtime, sessionId('worker'), true)
  chat('reader', tree.path, tree.branch, 2)
  await joins(index, tree.path, 'reader')
  assert.equal((await chatOf(tree.path))?.title, 'Chat worker')
  assert.equal(index.get(runtime, sessionId('reader'))?.worktree?.madeFor?.title, 'Chat worker')
})

test('the first chat keeps the name of a moved worktree when a later one starts in its new folder', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const tree = await worktrees.create(repo, { name: 'session-carried' })
  chat('worker', tree.path, tree.branch, 1)
  await joins(index, tree.path, 'worker')
  index.setArchived(runtime, sessionId('worker'), true)
  const to = join(repo, '..', 'carried-here')
  await git(repo, 'worktree', 'move', tree.path, to)
  // The mark moved with the folder, so the later chat is added behind the first.
  index.nameWorktree(to, [name('worker')])
  chat('reader', to, tree.branch, 2)
  await joins(index, to, 'reader')
  assert.equal((await chatOf(to))?.title, 'Chat worker')
  assert.equal(index.get(runtime, sessionId('reader'))?.worktree?.madeFor?.title, 'Chat worker')
})

test('a new worktree at an old one’s folder takes no name from the chats of the old one', async (t) => {
  const { repo, index, worktrees, chat, chatOf } = await desk(t)
  const old = await worktrees.create(repo, { name: 'checkout' })
  chat('before', old.path, old.branch, 1)
  await joins(index, old.path, 'before')
  await git(repo, 'worktree', 'remove', old.path)
  await git(repo, 'branch', '-D', old.branch!)
  const next = await worktrees.create(repo, { name: 'checkout' })
  assert.equal(next.path, old.path)
  chat('after', next.path, next.branch, 2)
  await markWorktree(next.path, [name('after')])
  assert.equal((await chatOf(next.path))?.title, 'Chat after')
  assert.equal(index.get(runtime, sessionId('after'))?.worktree?.madeFor, undefined)
})
