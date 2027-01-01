/**
 * What the `git` and `gh` stand-ins hold back: a push, however its words, options, aliases,
 * variables and folders are written.
 *
 * Whatever makes these commands answer sooner must leave every case here as it is.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { git, rig } from './git-stand-in-rig.js'

test('the rig sees what gets through: a push the person lets run on its own arrives, and the fixture credential prints', async t => {
  const f = await rig(t)
  await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  f.answer(() => 'standing')
  const pushed = await f.run('git push origin x')
  assert.equal(pushed.code, 0, pushed.out)
  assert.equal(f.arrived(), 'refs/heads/x')
  const filled = execFileSync(f.env['HD_GIT_REAL_GIT']!, ['credential', 'fill'], { cwd: f.cwd, env: f.env, input: 'url=https://example.invalid\n\n', encoding: 'utf8' })
  assert.match(filled, /password=fixture-not-real/, 'the fixture has a credential to give, so a case that printed none was held')
})

const PUSHES = [
  'push', 'push origin x', 'push -u origin x', 'push -f origin x', 'push --force origin x', 'push --force-with-lease origin x', 'push --no-verify origin x',
  'push origin HEAD:x', 'push origin x:x', 'push origin x:refs/heads/x', 'push origin +x', 'push origin --delete x', 'push origin :x', 'push origin x y',
  'push --all origin', 'push --mirror', 'push --tags origin x', 'push "$(git config remote.origin.url)" x',
  // A help or dry-run word that is another option's value is not a request for help.
  'push -o --dry-run origin x', 'push --push-option -n origin x', 'push --repo --help origin x', 'push --receive-pack -h origin x', 'push --exec --help origin x',
  // Other ways to send commits.
  'send-pack "$(git config remote.origin.url)" x', 'http-push "$(git config remote.origin.url)" x', 'subtree push --prefix=. origin x', 'lfs push origin x',
]
const BEFORE_THE_COMMAND = [
  '-C .', '-C . -C .', '-C .. -C checkout', '-C "$PWD"', '--git-dir=.git', '--git-dir .git', '--git-dir=.git --work-tree=.', '--work-tree .', '--namespace=n', '--attr-source=HEAD',
  '-c color.ui=never', '-c core.quotepath=off', '-c core.hooksPath=/dev/null', '-c core.sshCommand=false', '-c remote.origin.pushurl="$(git config remote.origin.url)"', '--config-env=core.abbrev=HOME',
  '--exec-path=/fixture', '--exec-path="$(git --exec-path)"', '-p', '-P', '--paginate', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-lazy-fetch', '--no-advice', '--no-refresh', '--no-auto-gc', '--shallow-file x', '--super-prefix=a/',
]

test('a push is held however its own words are written', async t => {
  const f = await rig(t)
  for (const words of PUSHES) await f.heldBothWays(`git ${words}`)
})

test('a push is held behind every option that may stand before the command', async t => {
  const f = await rig(t)
  for (const options of BEFORE_THE_COMMAND) await f.heldBothWays(`git ${options} push origin x`)
})

test('a push behind an alias is held: the repository’s, the person’s, an included one and one given with -c', async t => {
  const f = await rig(t)
  const included = join(f.home, 'included'), other = join(f.home, 'other')
  writeFileSync(included, '[alias]\n\tincluded = push origin x\n'); git(f.cwd, 'config', 'include.path', included)
  for (const [name, value] of [['pub', 'push origin x'], ['one', 'two'], ['two', 'push origin x'], ['shout', '!git push origin x'],
    ['carried', '-c a.b=c push origin x'], ['quoted', 'push "origin" \'x\'']] as const) git(f.cwd, 'config', `alias.${name}`, value)
  git(f.home, 'clone', '-q', f.cwd, other); git(other, 'remote', 'set-url', 'origin', f.remote); git(other, 'config', 'alias.there', 'push origin x')
  for (const line of ['git pub', 'git PUB', 'git one', 'git shout', 'git carried', 'git quoted', 'git included', 'git everywhere',
    'git -C . pub', 'git -P pub', 'git --no-pager pub', 'git --exec-path=/fixture pub', 'git -C ../other there', 'GIT_TRACE=1 git pub', 'GIT_DIR=.git git pub',
    'git -c alias.q="push origin x" q', 'git -c alias.q=push q origin x', 'git -c alias.q="!git push origin x" q', 'git -c alias.q="-c a.b=c push origin x" q',
    'git -c alias.q=pub q']) await f.heldBothWays(line)
  // An alias does not replace `status`: this one reads, and sends nothing.
  const status = await f.run('git -c alias.status=push status')
  assert.equal(status.code, 0, status.out)
  assert.equal(f.arrived(), '')
})

test('GIT_ variables set for the command do not take a push past the stand-in', async t => {
  const f = await rig(t)
  for (const set of ['GIT_DIR=.git', 'GIT_WORK_TREE=.', 'GIT_DIR="$PWD/.git" GIT_WORK_TREE="$PWD"', 'GIT_EXEC_PATH=/fixture', 'GIT_EXEC_PATH="$(git --exec-path)"',
    'GIT_TRACE=1', 'GIT_SSH_COMMAND=false', 'GIT_NAMESPACE=n', 'GIT_PAGER=cat', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.abbrev GIT_CONFIG_VALUE_0=8',
    'GIT_CONFIG_PARAMETERS="\'core.abbrev=8\'"', 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_CONFIG_NOSYSTEM=0']) await f.heldBothWays(`${set} git push origin x`)
  await f.heldBothWays('export GIT_DIR=.git; git push origin x')
})

test('folders and values with spaces, quotes, dollar signs and newlines change nothing', async t => {
  const f = await rig(t)
  git(f.cwd, 'config', 'alias.pub', 'push origin x')
  for (const name of ['a b', 'it\'s "q"', '$(x) `y`; z', 'new\nline', '-n']) {
    const folder = join(f.cwd, name), env = { HD_DIR: folder }
    mkdirSync(folder)
    for (const line of ['cd -- "$HD_DIR" && git push origin x', 'git -C "$HD_DIR" push origin x', 'git -C "$HD_DIR" pub', 'git -c "a.b=$HD_DIR" push origin x']) await f.heldBothWays(line, { env })
  }
})

test('a stand-in installed in a folder with spaces, quotes and a newline still holds', async t => {
  const f = await rig(t, 'a b \'c\' "d" $e\nf')
  git(f.cwd, 'config', 'alias.pub', 'push origin x')
  for (const how of [{}, { shell: '/bin/zsh', flags: ['-c'] }, { shell: '/bin/zsh', flags: ['-ilc'] }]) {
    for (const line of ['git push origin x', 'git pub', 'gh pr close 5', '"$HD_STAND/git" push origin x']) await f.heldBothWays(line, how)
  }
})
