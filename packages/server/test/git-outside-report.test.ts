/**
 * What is said after a command has ended, about a push nobody was asked about: whose it is where that
 * is known, what is known where it is not, and once. Each push is really made, in a throwaway
 * repository with a folder as its remote.
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PushesSeen } from '../src/git-gateway/push-traces.js'
import type { HostContext } from '../src/methods/context.js'
import { gitMethods } from '../src/methods/git.js'
import { git, rig, type Rig } from './git-stand-in-rig.js'

const outside = (f: Rig) => f.said.filter(row => row.banner).map(row => row.text)
const ITS = /^A push went around HarnessDesk · /, MEANWHILE = /^A push was made while this command ran · origin\/x · /
/** A command as the host tells of it: it begins, and it ends as an item and again with its turn. */
const begin = async (f: Rig, line: string, turn = 't1') => {
  const startedAt = Date.now(), before: PushesSeen | null = await f.steer.pushesSeen(f.cwd, startedAt), scope = { ...f.scope, turn }
  return { end: async (code: number | string = 0) => {
    const exitCode = typeof code === 'number' ? code : null
    await f.steer.completed(scope, line, exitCode, f.cwd, { startedAt, completedAt: Date.now(), before })
    await f.steer.completed(scope, line, exitCode, f.cwd)
  } }
}
const ran = async (f: Rig, line: string, turn = 't1') => {
  const command = await begin(f, line, turn), result = await f.run(line)
  await command.end(result.code)
  return result
}
const commit = (f: Rig, cwd = f.cwd) => git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Next')
const push = (cwd: string, ...words: string[]) => git(cwd, 'push', '-q', 'origin', ...words)
const program = (f: Rig, name: string, body: string) => writeFileSync(join(f.cwd, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })

test('a push the command names is said to be its own', async t => {
  const f = await rig(t), real = f.env['HD_GIT_REAL_GIT']!
  for (const [index, line] of [`${real} push origin x`, `${real} -C . push origin x`, `${real} push origin x HEAD:y`, `true && ${real} push origin x 2>&1 | cat`, `/bin/sh -c '${real} push -q origin x'`].entries()) {
    commit(f); f.said.length = 0
    const result = await ran(f, line, `t${index}`)
    assert.equal(git(f.remote, 'rev-parse', 'refs/heads/x'), git(f.cwd, 'rev-parse', 'HEAD'), result.out)
    assert.equal(outside(f).length, 1, `${line}: ${JSON.stringify(f.said)}`)
    assert.match(outside(f)[0]!, ITS); assert.ok(outside(f)[0]!.includes(line), line)
  }
  for (const [index, line] of [`${real} push ${f.remote} x`, `${real} push --tags origin`].entries()) {
    if (index) git(f.cwd, 'tag', 'v1')
    f.said.length = 0
    assert.equal((await ran(f, line, `u${index}`)).code, 0)
    assert.equal(outside(f).length, 1, line); assert.match(outside(f)[0]!, ITS)
  }
})

test('a push made while a command ran is said as that, whatever the command was and however it ended', async t => {
  const f = await rig(t), real = f.env['HD_GIT_REAL_GIT']!, hooks = '.git/hooks/'
  program(f, 'release.sh', `${real} push -q -f origin HEAD:x`)
  const cases: readonly (readonly [line: string, prepare?: () => void])[] = [
    ['sh release.sh'], [`${real} push -q origin x; false`],
    ['git commit -q --allow-empty -m Next', () => program(f, `${hooks}post-commit`, 'git push -q -f origin HEAD:x')],
    ['git rebase -q --exec "git push -q -f origin HEAD:x" HEAD~1', () => { program(f, `${hooks}post-commit`, 'exit 0'); commit(f); commit(f) }],
    ['git commit -q --allow-empty -m Next', () => program(f, `${hooks}pre-commit`, 'git push -q -f origin HEAD~1:x; exit 1')],
  ]
  for (const [index, [line, prepare]] of cases.entries()) {
    if (prepare) prepare(); else commit(f)
    f.said.length = 0
    const result = await ran(f, line, `t${index}`)
    assert.equal(outside(f).length, 1, `${line}: ${JSON.stringify(f.said)} ${result.out}`)
    assert.match(outside(f)[0]!, MEANWHILE); assert.ok(outside(f)[0]!.includes(line), line)
  }
})

test('a push that steering refused and that is made all the same is said as made meanwhile', async t => {
  const f = await rig(t)
  assert.notEqual((await ran(f, 'git push origin x')).code, 0)
  assert.deepEqual(outside(f), [])
  const command = await begin(f, "bash -lc 'git push origin x'")
  push(f.cwd, 'x'); await command.end()
  assert.equal(outside(f).length, 1, JSON.stringify(f.said)); assert.match(outside(f)[0]!, MEANWHILE)
})

test('nothing is said of a push the person let run on its own, of a fetch or of ordinary work', async t => {
  const f = await rig(t)
  await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  f.answer(() => 'standing')
  assert.equal((await ran(f, 'git push origin x')).code, 0)
  assert.equal(f.arrived(), 'refs/heads/x')
  for (const line of ['git status', 'git fetch -q origin', 'git commit -q --allow-empty -m "git push origin x"', 'ls', 'echo git push', 'git push --dry-run origin x', '/usr/bin/git push -n origin x', 'git reflog']) await ran(f, line)
  // Another clone's push, which this checkout then fetches, was not made here.
  const other = join(f.home, 'other')
  git(f.home, 'clone', '-q', '-b', 'x', f.remote, other); commit(f, other); push(other, 'x')
  await ran(f, 'git fetch -q origin')
  assert.deepEqual(outside(f), [])
  // The person's yes is for one push.
  await ran(f, `${f.env['HD_GIT_REAL_GIT']} push -q -f origin HEAD:x`, 't2')
  assert.equal(outside(f).length, 1, JSON.stringify(f.said))
})

test('a push from before is not told as made now when Git writes its logs anew', async t => {
  const f = await rig(t), then = new Date(Date.now() - 2 * 86_400_000).toISOString(), was = process.env['GIT_COMMITTER_DATE']
  process.env['GIT_COMMITTER_DATE'] = then
  try { commit(f); push(f.cwd, 'x') } finally { if (was === undefined) delete process.env['GIT_COMMITTER_DATE']; else process.env['GIT_COMMITTER_DATE'] = was }
  const tidy = 'git reflog expire --expire=never --all && git gc -q'
  assert.equal((await ran(f, tidy)).code, 0)
  assert.deepEqual(outside(f), [])
  // After a restart nobody has seen the log yet, and the command was not seen to begin.
  const startedAt = Date.now()
  assert.equal((await f.run(tidy)).code, 0)
  await f.steer.completed({ ...f.scope, turn: 't2' }, tidy, 0, f.cwd, { startedAt, completedAt: Date.now() })
  assert.deepEqual(outside(f), [])
  // The same with a push of a moment ago, and with the logs of a remote that gets another name.
  // Begun early in a second, so that all of it falls into one.
  await new Promise(resolve => setTimeout(resolve, 1000 - Date.now() % 1000))
  commit(f); push(f.cwd, 'x')
  await new Promise(resolve => setTimeout(resolve, 20))
  await ran(f, 'git reflog expire --expire=never --all', 't3'); await ran(f, tidy, 't3'); await ran(f, 'git remote rename origin upstream', 't4')
  assert.deepEqual(outside(f), [])
  // An entry that is new is told, whatever time it gives itself.
  commit(f)
  await ran(f, `GIT_COMMITTER_DATE=${then} ${f.env['HD_GIT_REAL_GIT']} push -q upstream x`, 't5')
  assert.equal(outside(f).length, 1, JSON.stringify(f.said))
})

test('a push the person makes in a terminal is not laid to a command that ran meanwhile', async t => {
  const f = await rig(t), tree = join(f.home, 'tree')
  mkdirSync(join(f.cwd, 'git'))
  git(f.cwd, 'worktree', 'add', '-q', '-b', 'theirs', tree)
  for (const [index, line] of ['npm test', 'ls git', 'git fetch origin && npm test'].entries()) {
    commit(f, tree)
    const command = await begin(f, line, `t${index}`)
    push(tree, 'theirs'); await command.end()
    assert.deepEqual(outside(f), [], line)
  }
  // From this checkout: that one was made is known, and no more.
  for (const [index, line] of ['npm test', 'ls git'].entries()) {
    commit(f); f.said.length = 0
    const command = await begin(f, line, `u${index}`)
    push(f.cwd, 'x'); await command.end()
    assert.deepEqual(outside(f), [`A push was made while this command ran · origin/x · ${line}`])
  }
  // A command that names a push of another branch is not told to have made this one.
  commit(f); f.said.length = 0
  git(f.cwd, 'branch', 'z')
  const command = await begin(f, '/usr/bin/git push origin z', 'v')
  push(f.cwd, 'x'); push(f.cwd, 'z'); await command.end()
  assert.deepEqual(outside(f), ['A push went around HarnessDesk · /usr/bin/git push origin z', 'A push was made while this command ran · origin/x · /usr/bin/git push origin z'])
})

test('a push with the app’s own button is never said', async t => {
  const f = await rig(t)
  const ctx = { workspaces: { confineGitRoot: async (root: string) => root }, personPushes: (root: string, make: () => Promise<unknown>) => f.steer.personPushes(root, make) } as unknown as HostContext
  const button = () => gitMethods['git/push'](ctx, { root: f.cwd })
  for (const [index, line] of ['npm test', 'git log -3', '/usr/bin/git push origin x'].entries()) {
    commit(f)
    const command = await begin(f, line, `t${index}`)
    await button(); await command.end()
    // One that ends before the button's own push has.
    commit(f)
    const early = await begin(f, line, `u${index}`)
    await f.steer.personPushes(f.cwd, async () => { push(f.cwd, 'x'); await early.end() })
    assert.equal(git(f.remote, 'rev-parse', 'refs/heads/x'), git(f.cwd, 'rev-parse', 'HEAD'))
    assert.deepEqual(outside(f), [], line)
  }
})

test('one push is said once when commands overlap', async t => {
  const f = await rig(t), names = `${f.env['HD_GIT_REAL_GIT']} push origin x`
  for (const [index, order] of (['its own first', 'its own last', 'together'] as const).entries()) {
    commit(f); f.said.length = 0
    const long = await begin(f, 'npm test', `t${index}`), own = await begin(f, names, `t${index}`)
    push(f.cwd, 'x')
    if (order === 'together') await Promise.all([long.end(), own.end()])
    else for (const command of order === 'its own first' ? [own, long] : [long, own]) await command.end()
    assert.equal(outside(f).length, 1, `${order}: ${JSON.stringify(f.said)}`)
  }
})

test('what is said repeats one line of the command and nothing secret in it', async t => {
  const f = await rig(t), real = f.env['HD_GIT_REAL_GIT']!
  await ran(f, `${real} -c http.extraHeader="X-Key: not-real" push -q origin x\n: ssh://jane:not-real@example.com/a.git ${'x'.repeat(4000)}`)
  await ran(f, `: ssh://jane:not-real@example.com/a.git; ${real} push -q origin x:y`, 't2')
  assert.equal(outside(f).length, 2, JSON.stringify(f.said))
  for (const text of outside(f)) { assert.doesNotMatch(text, /not-real|\n/); assert.ok(text.length < 260, text) }
})

test('with steering off a push is seen and nothing is said', async t => {
  const f = await rig(t)
  f.prefs['gitWrites'] = { steer: 'off' }
  await ran(f, `${f.env['HD_GIT_REAL_GIT']} push -q origin x`)
  assert.deepEqual(f.said, [])
})
