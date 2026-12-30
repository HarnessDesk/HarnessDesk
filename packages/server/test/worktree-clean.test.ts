import { beforeDeletion } from './fixtures/git-starts.js'

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'

import { gitMethods } from '../src/methods/git.js'
import type { HostContext } from '../src/methods/context.js'
import { worktreeMethods } from '../src/methods/worktrees.js'
import { StillRunning } from '../src/still-running.js'
import { cutOffContents, worktreeContents, worktreeKey } from '../src/worktree-contents.js'
import { finishRemovals, removalsSettled } from '../src/worktree-removal.js'
import { bringHome, createDetached, deleteSessionBranch, sessionBranchFacts, remove, removeCheckoutsLeftBehind, restore, Worktrees } from '../src/worktree.js'
import { tempDir } from './scratch.js'

/*
 * Clean, for a removal nobody is asked about: what is on the disk is what a
 * checkout would write again, and every commit made there has a name that stays.
 */
const real = process.platform === 'darwin' ? execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  : execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
process.env['PATH'] = `${dirname(real)}${delimiter}${process.env['PATH'] ?? ''}`
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com', GIT_CONFIG_NOSYSTEM: '1' })
const git = (cwd: string, ...args: string[]): string => execFileSync(real, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (root: string, files: Readonly<Record<string, string | Uint8Array>>): void => {
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text) }
}
type T = { after(fn: () => Promise<void> | void): void }

/** A worktree of ours. `person` is the text of the person's own Git settings, given the folder everything is in. */
const fixture = async (t: T, files: Readonly<Record<string, string | Uint8Array>> = {}, person: (base: string) => string = () => '') => {
  const base = realpathSync(tempDir('hd-clean-')), repo = join(base, 'repo'), state = join(base, 'state'), before = process.env['GIT_CONFIG_GLOBAL']
  writeFileSync(join(base, 'person'), person(base))
  process.env['GIT_CONFIG_GLOBAL'] = join(base, 'person')
  t.after(async () => { await removalsSettled(); if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL']; else process.env['GIT_CONFIG_GLOBAL'] = before })
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  put(repo, { 'package.json': '{}', 'tracked.txt': 'original\n', '.gitignore': 'dist\n', ...files })
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Start')
  const tree = await new Worktrees(state).create(repo, { name: 'Task' })
  return { base, repo, state, tree, path: tree.path, entry: join(repo, '.git', 'worktrees', 'task'),
    commit: (next: Readonly<Record<string, string | Uint8Array>>) => { put(tree.path, next); git(tree.path, 'commit', '-qam', 'Work') },
    automatic: () => remove(tree.path, { stateDir: state, onlyOutput: true, keepDetached: true }) }
}
const STRIP = `[filter "strip"]\n\tclean = sed -e 's/OUTPUT:.*/OUTPUT:/'\n\tsmudge = cat\n`

test('a part of a file that the person’s own filter keeps out of the commits is work, and Git calls the file clean', async t => {
  const { path, state, commit, automatic } = await fixture(t, { '.gitattributes': '*.ipynb filter=strip\n', 'run.ipynb': 'code\nOUTPUT:\n' }, () => STRIP)
  assert.equal((await worktreeContents(path)).holds, 'output')
  commit({ 'run.ipynb': 'better code\nOUTPUT: six hours of results\n' })
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.deepEqual((await worktreeContents(path)).changed, ['run.ipynb'])
  await assert.rejects(automatic(), /changes that are not committed: run\.ipynb/)
  for (const refused of [() => remove(path, { stateDir: state }), () => bringHome(path, { stateDir: state })]) {
    await assert.rejects(refused(), (error: Error) => /Git has run\.ipynb, but not all that is in it, so nothing was deleted\./.test(error.message) && !/[Cc]ommit|stash/.test(error.message))
  }
  assert.match(readFileSync(join(path, 'run.ipynb'), 'utf8'), /six hours/)
  // Without the results it is what a checkout writes, whenever it was saved.
  commit({ 'run.ipynb': 'even better code\nOUTPUT:\n' })
  assert.equal((await worktreeContents(path)).holds, 'output')
})

/** A chat's worktree with results that a filter keeps out of the commits, and the host's own answers about it. */
type Held = { readonly stateId?: string; readonly partlyInGit?: { readonly files: readonly string[]; readonly id: string } }
const stripped = async (t: T, files: Readonly<Record<string, string>> = {}, person = '') => {
  const fixed = await fixture(t, { '.gitattributes': '*.ipynb filter=strip\n', 'run.ipynb': 'code\nOUTPUT:\n', 'more.ipynb': 'code\nOUTPUT:\n', ...files }, () => STRIP + person)
  const { base, repo, state, path } = fixed, own = join(base, 'own')
  git(repo, 'worktree', 'add', '-q', '-b', 'mine', own)
  fixed.commit({ 'run.ipynb': 'better code\nOUTPUT: six hours of results\n' })
  const ctx = {
    state: { directory: state }, workspaces: { confineGitRoot: async () => repo, openRoots: async () => [repo] }, worktrees: new Worktrees(state),
    registry: { snapshot: () => [] }, sessionWorktrees: { removedByHand: async () => {}, namesAt: async () => [] },
    stillRunning: new StillRunning(() => [], { openedIn: () => [], activity: async () => ({ ids: [] }) }),
  } as unknown as HostContext
  const history = (path: string) => ({ look: () => gitMethods['git/worktreeInventory'](ctx, { root: repo, path }),
    go: (expect?: string, partlyInGit?: string, force = false) => gitMethods['git/worktreeRemove'](ctx, { root: repo, path, force, ...(expect ? { expect } : {}), ...(partlyInGit ? { partlyInGit } : {}) }) })
  const ways = {
    Remove: { look: () => worktreeMethods['worktree/changes'](ctx, { path, forRemoval: true }),
      go: (expect?: string, partlyInGit?: string, force = false) => worktreeMethods['worktree/remove'](ctx, { path, force, ...(expect ? { expect } : {}), ...(partlyInGit ? { partlyInGit } : {}) }) },
    History: history(path),
    'History, own': history(own),
    'Bring back': { look: () => worktreeMethods['worktree/changes'](ctx, { path }),
      go: (expect?: string, partlyInGit?: string) => worktreeMethods['worktree/bringHome'](ctx, { path, ...(expect ? { expect } : {}), ...(partlyInGit ? { partlyInGit } : {}) }) },
  }
  // Until it is added again, Git calls a file whose size changed modified, though it would commit nothing of it.
  const save = (next: Readonly<Record<string, string>>): void => { put(path, next); git(path, 'add', '-A') }
  return { ...fixed, ways, save, own }
}
const NOT_ALL = (...files: string[]) => (error: Error & { wireCode?: string }): boolean => {
  assert.match(error.message, new RegExp(`Git has ${files.join(', ').replaceAll('.', '\\.')}, but not all that is in ${files.length > 1 ? 'them' : 'it'}`))
  assert.doesNotMatch(error.message, /[Cc]ommit or stash/)
  assert.equal(error.wireCode, 'worktreeChanged', 'the window asks again')
  return true
}

for (const way of ['Remove', 'History', 'Bring back'] as const) test(`${way}: a file Git has only in part is named beforehand, and goes with a yes that names it and no other`, async t => {
  const { path, ways, commit, save } = await stripped(t), { look, go } = ways[way], held = await look() as { stateId?: string; partlyInGit?: { files: readonly string[]; id: string } }
  assert.deepEqual(held.partlyInGit?.files, ['run.ipynb'])
  await assert.rejects(go(held.stateId), NOT_ALL('run.ipynb'))
  // Another one has come since, and then the same one with other results.
  commit({ 'more.ipynb': 'code too\nOUTPUT: a second run\n' })
  if (way === 'Bring back') await assert.rejects(go(held.stateId, held.partlyInGit!.id), /changed, so nothing moved/)
  await assert.rejects(go(way === 'Bring back' ? (await look() as Held).stateId : held.stateId, held.partlyInGit!.id), NOT_ALL('more.ipynb', 'run.ipynb'))
  save({ 'more.ipynb': 'code too\nOUTPUT:\n' })
  const again = await look() as typeof held
  assert.deepEqual(again.partlyInGit?.files, ['run.ipynb'])
  save({ 'run.ipynb': 'better code\nOUTPUT: twelve hours of results\n' })
  await assert.rejects(go(again.stateId, again.partlyInGit!.id), NOT_ALL('run.ipynb'))
  assert.match(readFileSync(join(path, 'run.ipynb'), 'utf8'), /twelve hours/)
  const last = await look() as typeof held
  await go(last.stateId, last.partlyInGit!.id)
  assert.equal(existsSync(path), false)
})

/** The same worktree with every file whole in Git, an `.env` and a folder that Git ignores, and the question of Bring it back read. */
const asked = async (t: T) => {
  const fixed = await stripped(t, { '.gitignore': 'dist\n.env*\ndata/\nlocal/\n' }), { look, go } = fixed.ways['Bring back']
  fixed.save({ 'run.ipynb': 'better code\nOUTPUT:\n' })
  put(fixed.path, { '.env': 'TOKEN=one\n', 'data/cache.txt': 'one\n' })
  const held = await look() as Held
  return { ...fixed, look, press: () => go(held.stateId), go }
}
const SINCE: Readonly<Record<string, (at: Awaited<ReturnType<typeof asked>>) => unknown>> = {
  'an ignored file': ({ path }) => put(path, { '.env.local': 'TOKEN=mine\n' }),
  'an ignored folder': ({ path }) => put(path, { 'local/notes.txt': 'mine\n' }),
  'a database in a folder that was named': ({ path }) => put(path, { 'data/deep/app.sqlite': 'rows\n' }),
  'another branch': ({ path }) => git(path, 'switch', '-qc', 'other'),
  'another commit': ({ commit }) => commit({ 'tracked.txt': 'more\n' }),
}
for (const [what, since] of Object.entries(SINCE)) test(`Bring it back, with ${what} since the question: nothing moves, and it asks again`, async t => {
  const at = await asked(t), { repo, path, press, look, go } = at
  since(at)
  const now = git(path, 'branch', '--show-current')
  await assert.rejects(press(), (error: Error & { wireCode?: string }) => error.wireCode === 'worktreeChanged' && /The worktree changed, so nothing moved\./.test(error.message))
  assert.equal(git(repo, 'branch', '--show-current'), 'main')
  assert.equal(git(path, 'branch', '--show-current'), now)
  assert.equal(readFileSync(join(path, '.env'), 'utf8'), 'TOKEN=one\n')
  const again = await look() as Held & { readonly branch?: string }
  assert.equal(again.branch, now, 'the question names the branch it is on now')
  assert.equal((await go(again.stateId)).branch, now)
  assert.equal(existsSync(path), false)
})

test('Bring it back counts every database in an ignored folder, not only the first twenty', async t => {
  const { path, look, go } = await asked(t)
  put(path, Object.fromEntries(Array.from({ length: 20 }, (_, at) => [`data/a${at}.sqlite`, 'rows\n'])))
  const held = await look() as Held & { readonly ignoredUnread?: true }
  assert.equal(held.ignoredUnread, undefined)
  put(path, { 'data/z.sqlite': 'mine\n' })
  await assert.rejects(go(held.stateId), /changed, so nothing moved/)
  await go((await look() as Held).stateId)
  assert.equal(existsSync(path), false)
})

test('Bring it back says that an ignored folder was not looked through, and asks again once it can be', { skip: process.platform === 'win32' }, async t => {
  const { path, look, go } = await asked(t), shut = join(path, 'data', 'shut'), looked = async () => await look() as Held & { readonly ignoredUnread?: true }
  put(path, { 'data/shut/app.sqlite': 'rows\n' }); chmodSync(shut, 0)
  const held = await looked()
  chmodSync(shut, 0o755)
  assert.equal(held.ignoredUnread, true)
  await assert.rejects(go(held.stateId), /changed, so nothing moved/)
  const again = await looked()
  assert.equal(again.ignoredUnread, undefined)
  // More files than it looks through.
  put(path, Object.fromEntries(Array.from({ length: 5_001 }, (_, at) => [`local/first/${at}`, ''])))
  put(path, { 'local/second/notes.txt': '' })
  const many = await looked()
  assert.equal(many.ignoredUnread, true)
  await go(many.stateId)
  assert.equal(existsSync(path), false)
})

test('Bring it back moves nothing for a press that does not say what was shown', async t => {
  const { repo, path, tree, go } = await asked(t)
  for (const expect of [undefined, '']) {
    await assert.rejects(go(expect), (error: Error & { wireCode?: string }) => error.wireCode === 'worktreeChanged' && error.message === 'Look again before you bring it back.')
  }
  assert.equal(git(repo, 'branch', '--show-current'), 'main')
  assert.equal(git(path, 'branch', '--show-current'), tree.branch)
  assert.equal(readFileSync(join(path, '.env'), 'utf8'), 'TOKEN=one\n')
})

test('Bring it back asks only once while what was named is written to, and packages and a database in use change', async t => {
  const { path, press } = await asked(t)
  put(path, { '.env': 'TOKEN=two\n', 'data/cache.txt': 'two\n', 'data/next.txt': 'new\n' })
  await press()
  assert.equal(existsSync(path), false)
  const other = await stripped(t, { '.gitignore': '*.db*\nnode_modules\n' }), { look, go } = other.ways['Bring back']
  other.save({ 'run.ipynb': 'better code\nOUTPUT:\n' })
  put(other.path, { 'app.db': 'rows\n', 'app.db-journal': 'row\n', 'node_modules/one/index.js': '' })
  const held = await look() as Held
  rmSync(join(other.path, 'app.db-journal')); put(other.path, { 'app.db-wal': 'row\n', 'node_modules/two/local.db': '' })
  await go(held.stateId)
  assert.equal(existsSync(other.path), false)
})

test('an ignored file saved while the main checkout switches keeps the worktree, and is named', async t => {
  const { repo, path, press, tree } = await asked(t), hook = join(repo, '.git', 'hooks', 'post-checkout')
  put(repo, { '.git/hooks/post-checkout': `#!/bin/sh\nfor folder in '${dirname(path)}'/.hd-checking-*; do echo mine > "$folder/.env.local"; done\n` }); chmodSync(hook, 0o755)
  const done = await press()
  assert.equal(git(repo, 'branch', '--show-current'), tree.branch)
  assert.equal(done.stays, true)
  assert.match(done.warning ?? '', /its worktree stays .*Something was saved there meanwhile: \.env\.local\./)
  assert.equal(readFileSync(join(path, '.env.local'), 'utf8'), 'mine\n')
  assert.equal(readFileSync(join(path, '.env'), 'utf8'), 'TOKEN=one\n')
})

test('a yes to discarding what is not committed does not cover a file Git has only in part', async t => {
  for (const way of ['Remove', 'History'] as const) {
    const { path, ways } = await stripped(t), { look, go } = ways[way]
    put(path, { 'draft.txt': 'not committed\n' })
    const held = await look() as { stateId?: string; partlyInGit?: { files: readonly string[]; id: string } }
    assert.deepEqual(held.partlyInGit?.files, ['run.ipynb'], way)
    await assert.rejects(go(held.stateId, undefined, true), NOT_ALL('run.ipynb'))
    assert.equal(existsSync(join(path, 'draft.txt')), true)
    await go(held.stateId, held.partlyInGit!.id, true)
    assert.equal(existsSync(path), false)
  }
})

test('a file bigger than Node reads at once stops no question and no removal', async t => {
  // What a clean filter such as LFS commits is small, whatever stands on the disk.
  const { path, ways, entry } = await stripped(t, { '.gitattributes': '*.ipynb filter=strip\n*.model filter=small\n' }, `[filter "small"]\n\tclean = echo small\n\tsmudge = cat\n`)
  put(path, { 'big.model': '' }); truncateSync(join(path, 'big.model'), 2 ** 31 + 1)
  git(path, 'add', '-A'); git(path, 'commit', '-qm', 'Model')
  rmSync(join(entry, 'harnessdesk-written'), { force: true })
  for (const way of ['History', 'Bring back', 'Remove'] as const) {
    const { look, go } = ways[way], held = await look() as Held
    assert.deepEqual(held.partlyInGit?.files, ['big.model', 'run.ipynb'], way)
    await assert.rejects(go(held.stateId), NOT_ALL('big.model', 'run.ipynb'))
    if (way === 'Remove') await go(held.stateId, held.partlyInGit!.id)
  }
  assert.equal(existsSync(path), false)
})

test('what is saved in a person’s own worktree while its files are compared is seen before it goes', async t => {
  const { base, repo, ways, own } = await stripped(t), draft = join(own, 'draft.txt'), { look, go } = ways['History, own']
  put(own, { 'draft.txt': 'one\n' })
  const held = await look() as Held, bin = join(base, 'bin'), before = process.env['PATH']
  // The files are compared by `cat-file`: that is when the person saves.
  put(bin, { git: `#!/bin/sh\ncase " $* " in *" cat-file "*) printf 'an hour of writing\\n' > '${draft}';; esac\nexec '${real}' "$@"\n` }); chmodSync(join(bin, 'git'), 0o755)
  process.env['PATH'] = `${bin}${delimiter}${before}`
  try { await assert.rejects(go(held.stateId, held.partlyInGit?.id, true), /changed since you looked/) } finally { process.env['PATH'] = before }
  assert.equal(readFileSync(draft, 'utf8'), 'an hour of writing\n')
  assert.match(git(repo, 'worktree', 'list'), /own/)
})

for (const [what, clean] of [['is missing', 'a-program-that-is-not-here'], ['says something of its own', `echo looking >&2; sed -e 's/OUTPUT:.*/OUTPUT:/'`]] as const) test(`a filter that ${what} does not put Git’s words in place of the question`, async t => {
  const { base, path, ways } = await stripped(t), { look, go } = ways['Bring back']
  writeFileSync(join(base, 'person'), `[filter "strip"]\n\tclean = "${clean}"\n\tsmudge = cat\n`)
  put(path, { 'more.ipynb': 'new code\nOUTPUT:\n' }); utimesSync(join(path, 'more.ipynb'), 1, 1)
  const held = await look() as { stateId?: string; files: readonly string[] }
  assert.ok(held.files.includes('more.ipynb'))
  await assert.rejects(go(held.stateId), /modified file/)
  assert.ok(existsSync(join(path, 'more.ipynb')))
})

test('a worktree with nothing of the kind says nothing about it', async t => {
  const { path, state } = await fixture(t)
  assert.equal('partlyInGit' in await new Worktrees(state).changes(path, undefined, { toAsk: true }), false)
})

test('a filter the repository brings itself hides nothing either', async t => {
  const { repo, path, commit } = await fixture(t, { 'run.ipynb': 'code\nOUTPUT:\n' })
  put(repo, { '.git/info/attributes': '*.ipynb filter=strip\n' })
  git(repo, 'config', 'filter.strip.clean', `sed -e 's/OUTPUT:.*/OUTPUT:/'`); git(repo, 'config', 'filter.strip.smudge', 'cat')
  commit({ 'run.ipynb': 'better code\nOUTPUT: six hours of results\n' })
  assert.deepEqual((await worktreeContents(path)).changed, ['run.ipynb'])
})

test('where only a program could tell what a checkout writes, it is not run, and the answer is that it cannot be told', async t => {
  const { base, path, state, repo, tree, commit } = await fixture(t, { '.gitattributes': '*.bin filter=turn\n', 'a.bin': 'abc\n' }, base =>
    `[filter "turn"]\n\tclean = tr a-m n-z\n\tsmudge = "echo ran >> '${join(base, 'ran')}'; tr n-z a-m"\n`)
  const ran = (): boolean => { const yes = existsSync(join(base, 'ran')); rmSync(join(base, 'ran'), { force: true }); return yes }
  assert.equal(ran(), true, 'the checkout itself runs it')
  assert.equal(readFileSync(join(path, 'a.bin'), 'utf8'), 'abc\n')
  assert.equal((await worktreeContents(path)).holds, 'output', 'nobody has written the file since the checkout did')
  commit({ 'a.bin': 'abd\n' })
  const read = await worktreeContents(path)
  assert.deepEqual([read.holds, read.reason], ['unknown', 'only the Git filter of a.bin can tell whether it holds more than the commit'])
  put(path, { 'dist/.env': 'mine' })
  assert.deepEqual((await worktreeContents(path)).own, ['a.bin', 'dist/.env'], 'beside something of the person’s own it is named with it')
  assert.equal(ran(), false)
  // Put back, the files are the checkout’s own again.
  await remove(path, { stateDir: state, force: true })
  await restore(repo, path, tree.branch!, state)
  assert.equal((await worktreeContents(path)).holds, 'output')
})

test('line ends, an expanded id and another encoding count when a checkout would write them another way', async t => {
  const { path, commit } = await fixture(t, { '.gitattributes': '*.txt text eol=lf\n*.id ident\n*.wide text working-tree-encoding=UTF-16LE\n', 'ends.txt': 'one\n', 'my.id': '$Id$\n', 'my.wide': Buffer.from('one\n', 'utf16le') })
  commit({ 'ends.txt': 'one\r\ntwo\r\n' })
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.deepEqual((await worktreeContents(path)).changed, ['ends.txt'])
  commit({ 'ends.txt': 'one\ntwo\nthree\n', 'my.id': '$Id: my own note $\nmore\n' })
  assert.deepEqual((await worktreeContents(path)).changed, ['my.id'])
  git(path, 'rm', '-q', 'my.id'); commit({ 'my.wide': Buffer.from('one\ntwo\n', 'utf16le') })
  assert.equal((await worktreeContents(path)).holds, 'output')
})

test('in a worktree with many files made before there was a note of its checkout, the ones Git converts are still compared', async t => {
  const { repo, path, entry, commit } = await fixture(t, { ...Object.fromEntries(Array.from({ length: 150 }, (_, at) => [`many/${at}.md`, `${at}\n`])), '.gitattributes': '*.txt text eol=lf\n', 'a b/ends é.txt': 'one\n' })
  rmSync(join(entry, 'harnessdesk-written'))
  assert.equal((await worktreeContents(path)).holds, 'output')
  commit({ 'a b/ends é.txt': 'one\r\ntwo\r\n' })
  assert.deepEqual((await worktreeContents(path)).changed, ['a b/ends é.txt'])
  commit({ 'a b/ends é.txt': 'one\nmore\n', 'many/1.md': 'by another program\r\n' })
  assert.equal((await worktreeContents(path)).holds, 'output')
  git(repo, 'config', 'core.autocrlf', 'input'); commit({ 'many/2.md': 'ends\r\n' })
  assert.deepEqual((await worktreeContents(path)).changed, ['many/2.md'])
})

test('a commit only the worktree’s own history names keeps it; one a branch, a tag, a remote or the branch’s history has does not', async t => {
  const { repo, path, automatic, state, tree } = await fixture(t)
  const alone = (text: string): string => {
    git(path, 'checkout', '-q', '--detach'); put(path, { 'tracked.txt': text }); git(path, 'commit', '-qam', 'Experiment')
    const sha = git(path, 'rev-parse', 'HEAD')
    git(path, 'checkout', '-q', tree.branch!)
    return sha
  }
  const sha = alone('an experiment\n'), name = `commit ${sha.slice(0, 10)}`
  assert.deepEqual((await worktreeContents(path)).own, [name])
  await assert.rejects(automatic(), new RegExp(`it holds ${name}`))
  await assert.rejects(bringHome(path, { stateDir: state }), new RegExp(sha.slice(0, 10)))
  await assert.rejects(remove(path, { stateDir: state }), new RegExp(sha.slice(0, 10)))
  for (const ref of ['refs/heads/kept', 'refs/tags/kept', 'refs/remotes/origin/kept']) {
    git(repo, 'update-ref', ref, sha)
    assert.equal((await worktreeContents(path)).holds, 'output', ref)
    git(repo, 'update-ref', '-d', ref)
  }
  git(repo, 'branch', 'kept', sha)
  // Ordinary work: a commit made again and one taken back. The branch stays, and its history names both.
  put(path, { 'tracked.txt': 'work\n' }); git(path, 'commit', '-qam', 'Work'); git(path, 'commit', '-q', '--amend', '-m', 'Better words')
  put(path, { 'tracked.txt': 'more\n' }); git(path, 'commit', '-qam', 'More'); git(path, 'reset', '-q', '--hard', 'HEAD~1')
  assert.equal((await worktreeContents(path)).holds, 'output')
  await automatic()
  assert.equal(existsSync(path), false)
})

test('when the merged branch goes too, a commit only its history has keeps the folder and the branch', async t => {
  const { repo, path, commit, state, tree } = await fixture(t)
  const both = () => remove(path, { stateDir: state, onlyOutput: true, keepDetached: true, dropsMerged: true })
  const dropped = () => deleteSessionBranch(repo, { name: tree.branch! }, { stateDir: state, isSession: () => true, keepsCommits: true })
  commit({ 'tracked.txt': 'taken back\n' })
  const sha = git(path, 'rev-parse', 'HEAD')
  git(path, 'reset', '-q', '--hard', 'HEAD~1')
  assert.equal((await worktreeContents(path)).holds, 'output', 'the branch’s own history has it')
  await assert.rejects(both(), new RegExp(`it holds commit ${sha.slice(0, 10)}`))
  assert.equal(existsSync(path), true)
  // Its folder can have gone another way. The branch still stays.
  git(repo, 'worktree', 'remove', '--force', path)
  await assert.rejects(dropped(), new RegExp(`still has ${sha.slice(0, 10)}`))
  assert.equal(git(repo, 'branch', '--list', tree.branch!), tree.branch)
  rmSync(join(repo, '.git', 'logs', 'refs', 'heads', tree.branch!))
  await assert.rejects(dropped(), /no record of the commits/)
  git(repo, 'update-ref', '--create-reflog', '-m', 'again', `refs/heads/${tree.branch}`, tree.head!)
  await deleteSessionBranch(repo, { name: tree.branch! }, { stateDir: state, isSession: () => true })
})

test('Archive and the list of branches hold a deletion to what it was decided on', async t => {
  const { repo, path, commit, state, tree } = await fixture(t), name = tree.branch!, ref = `refs/heads/${name}`
  commit({ 'tracked.txt': 'merged\n' })
  const tip = git(path, 'rev-parse', 'HEAD'), main = git(repo, 'branch', '--show-current')
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merged', name)
  git(repo, 'worktree', 'remove', path)
  const archive = () => deleteSessionBranch(repo, { name }, { stateDir: state, isSession: () => true, keepsCommits: true })
  const listed = () => deleteSessionBranch(repo, { name, tip }, { stateDir: state, isSession: () => true })
  for (const drop of [archive, listed]) {
    beforeDeletion(() => { git(repo, 'reset', '-q', '--hard', 'HEAD~1') })
    await assert.rejects(drop(), new RegExp(`has commits ${main} does not have`))
    assert.equal(git(repo, 'rev-parse', ref), tip)
    git(repo, 'merge', '-q', '--no-ff', '-m', 'Merged', name)
  }
  // Only its own history has this one, and Archive asks nobody.
  let made = ''
  beforeDeletion(() => {
    made = git(repo, 'commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'Taken back')
    git(repo, 'update-ref', ref, made); git(repo, 'update-ref', ref, tip)
  })
  await assert.rejects(archive(), (error: Error) => error.message.includes(`still has ${made.slice(0, 10)}`))
  // Another branch that has it is held as well.
  git(repo, 'branch', 'spare', made)
  beforeDeletion(() => { git(repo, 'branch', '-D', 'spare') })
  await assert.rejects(archive(), (error: Error) => error.message.includes(`still has ${made.slice(0, 10)}`))
  assert.equal(git(repo, 'rev-parse', ref), tip)
  git(repo, 'branch', 'spare', made)
  // One that only went on still has the work: it is decided anew, and the branch goes.
  beforeDeletion(() => { git(repo, 'commit', '-q', '--allow-empty', '-m', 'Next') })
  await archive()
  assert.equal(git(repo, 'branch', '--list', name), '')
})

test('a branch a rebase or a bisect goes back to is not deleted, nor is an alias', async t => {
  const { repo, path, commit, state, tree } = await fixture(t), name = tree.branch!
  for (const text of ['one\n', 'two\n']) commit({ 'tracked.txt': text })
  git(repo, 'merge', '-q', '--ff-only', name)
  const drop = () => deleteSessionBranch(repo, { name }, { stateDir: state, isSession: () => true, force: true })
  for (const [doing, begin, end] of [
    ['rebase', ['-c', 'sequence.editor=sed -i.bak 1s/pick/edit/', 'rebase', '-q', '-i', 'HEAD~1'], ['rebase', '--abort']],
    ['bisect', ['bisect', 'start', 'HEAD', 'HEAD~2'], ['bisect', 'reset']],
  ] as const) {
    git(path, ...begin)
    assert.deepEqual((await sessionBranchFacts(repo, [name], state)).branches, [], 'and it is not offered')
    await assert.rejects(drop(), new RegExp(`${name} is in the middle of a ${doing} in .*, so it stays`))
    git(path, ...end)
  }
  git(repo, 'worktree', 'remove', path)
  git(repo, 'branch', 'theirs', name)
  git(repo, 'symbolic-ref', `refs/heads/${name}`, 'refs/heads/theirs')
  await assert.rejects(drop(), /is another name for a branch, so it stays/)
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'theirs', name).split('\n').length, 2)
})

test('a merged branch whose history is all in the main one goes with its worktree', async t => {
  const { repo, path, commit, state } = await fixture(t)
  commit({ 'tracked.txt': 'work\n' })
  git(repo, 'merge', '-q', '--ff-only', git(path, 'rev-parse', 'HEAD'))
  await remove(path, { stateDir: state, onlyOutput: true, keepDetached: true, dropsMerged: true })
  assert.equal(existsSync(path), false)
})

test('a worktree whose own history of commits cannot be read stays', async t => {
  const { path, entry, state, automatic } = await fixture(t)
  const gone = readFileSync(join(entry, 'logs', 'HEAD'))
  for (const without of [() => writeFileSync(join(entry, 'logs', 'HEAD'), ''), () => rmSync(join(entry, 'logs', 'HEAD'))]) {
    without()
    const read = await worktreeContents(path)
    assert.deepEqual([read.holds, read.reason], ['unknown', 'Git has no record of the commits it was at'])
    await assert.rejects(automatic(), /because Git has no record of the commits it was at/)
    await assert.rejects(remove(path, { stateDir: state }), /because Git has no record of the commits it was at/)
    await assert.rejects(bringHome(path, { stateDir: state }), /because Git has no record of the commits it was at/)
  }
  assert.equal(existsSync(path), true)
  writeFileSync(join(entry, 'logs', 'HEAD'), gone)
  await automatic()
})

test('a worktree of a repository that keeps its history in another form stays', async t => {
  const base = realpathSync(tempDir('hd-clean-')), repo = join(base, 'repo'), state = join(base, 'state')
  try { execFileSync(real, ['init', '-q', '-b', 'main', '--ref-format=reftable', repo], { stdio: 'ignore' }) } catch { return t.skip('This Git has no such form') }
  put(repo, { 'package.json': '{}' }); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Start')
  const { path } = await new Worktrees(state).create(repo, { name: 'Task' })
  const read = await worktreeContents(path)
  assert.deepEqual([read.holds, read.reason], ['unknown', 'its repository keeps its history in a form that HarnessDesk does not read'])
  await assert.rejects(remove(path, { stateDir: state, onlyOutput: true, keepDetached: true }), /in a form that HarnessDesk does not read/)
  assert.equal(existsSync(path), true)
})

test('what a reset, a stopped merge or a ref of its own still names keeps it, and so does a changed executable bit', async t => {
  const { repo, path, entry, automatic } = await fixture(t, { 'run.sh': '#!/bin/sh\n' })
  const made = git(repo, 'commit-tree', '-m', 'Set aside', 'HEAD^{tree}'), name = `commit ${made.slice(0, 10)}`
  for (const file of ['ORIG_HEAD', 'MERGE_AUTOSTASH', 'refs/worktree/mine']) {
    const before = existsSync(join(entry, file)) ? readFileSync(join(entry, file)) : null
    put(entry, { [file]: `${made}\n` })
    assert.deepEqual((await worktreeContents(path)).own, [name], file)
    if (before) writeFileSync(join(entry, file), before); else rmSync(join(entry, file))
  }
  if (process.platform !== 'win32') {
    git(repo, 'config', 'core.fileMode', 'false')
    chmodSync(join(path, 'run.sh'), 0o755)
    assert.equal(git(path, 'status', '--porcelain'), '')
    assert.deepEqual((await worktreeContents(path)).changed, ['run.sh'])
    chmodSync(join(path, 'run.sh'), 0o644)
  }
  await automatic()
})

test('a merge or a cherry-pick that stopped without changing a file keeps the worktree while only it names the other commit', async t => {
  const { repo, path, entry, automatic } = await fixture(t), tree = 'HEAD^{tree}', named = (...ids: string[]) => ids.map(id => `commit ${id.slice(0, 10)}`).sort()
  /** Made elsewhere, and on no branch. */
  const made = (name: string): string => git(repo, 'commit-tree', '-p', 'HEAD', '-m', name, tree)
  const [one, two, three] = [made('One'), made('Two'), made('Three')] as const
  git(path, 'merge', '-q', '--no-commit', '--no-ff', '-s', 'ours', one, two)
  assert.equal(readFileSync(join(entry, 'MERGE_HEAD'), 'utf8').trim().split('\n').length, 2)
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.deepEqual((await worktreeContents(path)).own, named(one, two))
  await assert.rejects(automatic(), /it holds commit/)
  git(repo, 'branch', 'keeps-one', one); git(repo, 'branch', 'keeps-two', two)
  assert.deepEqual((await worktreeContents(path)).own, [])
  git(path, 'merge', '--abort')
  // What it would bring is there already, so Git stops and asks.
  assert.throws(() => git(path, 'cherry-pick', three))
  assert.equal(existsSync(join(entry, 'CHERRY_PICK_HEAD')), true)
  assert.equal(git(path, 'status', '--porcelain'), '')
  assert.deepEqual((await worktreeContents(path)).own, named(three))
  await assert.rejects(automatic(), /it holds commit/)
  git(path, 'cherry-pick', '--abort')
  await automatic()
})

test('the repository’s settings cannot make an edit or a new name invisible', async t => {
  for (const [key, value] of [['core.trustctime', 'false'], ['core.checkStat', 'minimal']] as const) {
    const { repo, path } = await fixture(t), file = join(path, 'tracked.txt')
    git(repo, 'config', key, value)
    // A time in the past, so that Git does not look again only because the file is as new as its list.
    utimesSync(file, 1_700_000_000, 1_700_000_000); git(path, 'add', 'tracked.txt'); git(path, 'status')
    const before = await worktreeKey(path)
    writeFileSync(file, 'ORIGINAL\n'); utimesSync(file, 1_700_000_000, 1_700_000_000)
    assert.equal(lstatSync(file).size, 9)
    assert.deepEqual((await worktreeContents(path)).changed, ['tracked.txt'], key)
    assert.notEqual(await worktreeKey(path), before, key)
  }
  const { repo, path } = await fixture(t)
  git(repo, 'config', 'core.ignorecase', 'true')
  renameSync(join(path, 'tracked.txt'), join(path, 'TRACKED.txt'))
  assert.ok((await worktreeContents(path)).changed.includes('TRACKED.txt'))
})

test('reads, removals and the start leave the repository’s own commands alone', async t => {
  const { base, repo, path, state, tree, entry, automatic } = await fixture(t)
  const ran = (): string => { const text = existsSync(join(base, 'ran')) ? readFileSync(join(base, 'ran'), 'utf8') : ''; rmSync(join(base, 'ran'), { force: true }); return text }
  const quiet = (what: string): void => assert.equal(ran(), '', what)
  writeFileSync(join(base, 'own.sh'), `#!/bin/sh\necho "$1" >> '${join(base, 'ran')}'\n`, { mode: 0o755 })
  for (const event of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-commit']) for (const [key, value] of [['event', event], ['command', `${join(base, 'own.sh')} ${event}`]]) git(repo, 'config', `hook.own-${event}.${key}`, value!)
  git(repo, 'update-ref', 'refs/heads/try', 'HEAD')
  if (!ran()) return t.skip('this Git has no commands of that kind')
  await worktreeContents(path); await worktreeKey(path); quiet('the check')
  const at = git(repo, 'rev-parse', 'HEAD'), check = () => createDetached(repo, { name: `check-${at.slice(0, 12)}`, at, stateDir: state, runCheck: true })
  await check(); quiet('a checkout for a check is made')
  assert.equal((await removeCheckoutsLeftBehind(state)).length, 1); quiet('and cleared away at the start')
  writeFileSync(join(entry, 'locked'), 'initializing'); renameSync(join(entry, 'index'), join(base, 'index'))
  assert.equal((await cutOffContents({ folder: path, entry })).holds, 'output'); quiet('a half restored folder is looked at')
  renameSync(join(base, 'index'), join(entry, 'index')); rmSync(join(entry, 'locked'))
  await automatic(); await finishRemovals(state); quiet('the removal')
  await deleteSessionBranch(repo, { name: tree.branch! }, { stateDir: state, isSession: () => true }); quiet('the branch goes')
  assert.equal(git(repo, 'branch', '--list', tree.branch!), '')
})
