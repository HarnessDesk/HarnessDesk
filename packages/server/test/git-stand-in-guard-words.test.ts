/**
 * What the `git` stand-in holds back when a word in the command can be taken for something it is
 * not: a dry run that is taken back, an alias only the command's own settings know, a name Git
 * would correct.
 *
 * What cannot be told is held and asked about, never let through on a guess.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { git, rig } from './git-stand-in-rig.js'

const CREDENTIAL = /refused — HarnessDesk does not hand out forge credentials/

test('a dry run that a later word takes back is a push', async t => {
  const f = await rig(t)
  for (const words of ['--dry-run --no-dry-run origin x', '-n --no-dry-run origin x', '-n origin x --no-dry-run', '--dry-run origin --no-dry-r x', '--no-dry-run --dry-run --no-dry-run origin x',
    '--push-opt -n origin x', '--push-option=a --push-o --dry-run origin x', '-vo -n origin x', 'origin x -- -n', 'origin x -- --dry-run']) await f.heldBothWays(`git push ${words}`)
  git(f.cwd, 'config', 'alias.try', 'push --dry-run')
  await f.heldBothWays('git try --no-dry-run origin x')
})

test('an alias is held wherever the command’s own settings bring it from', async t => {
  const f = await rig(t)
  const settings = (value: string) => [
    `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.q GIT_CONFIG_VALUE_0="${value}" git q`,
    `export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.q GIT_CONFIG_VALUE_0="${value}"; git q`,
    `GIT_CONFIG_PARAMETERS="'alias.q'='${value}'" git q`,
    `Q="${value}" git --config-env=alias.q=Q q`, `Q="${value}" git --config-env alias.q=Q q`, `Q="${value}" git -C . --config-env=alias.q=Q q`,
  ]
  for (const line of settings('push origin x')) await f.heldBothWays(line)
  // A credential read is refused as what it is.
  for (const line of settings('credential fill')) await f.held(`echo url=https://example.invalid | { ${line}; }`, {}, CREDENTIAL)
  // The variable that points `git config` elsewhere does not move the aliases Git itself uses.
  git(f.cwd, 'config', 'alias.pub', 'push origin x')
  await f.heldBothWays('GIT_CONFIG=/dev/null git pub')
})

test('an alias is held in both forms Git has for one', async t => {
  const f = await rig(t)
  for (const [key, value] of [['under.command', 'push origin x'], ['a.b.command', 'push origin x'], ['Mixed.command', 'push origin x'],
    ['either.command', 'status'], ['either', 'push origin x'], ['or', 'status'], ['or.command', 'push origin x']] as const) git(f.cwd, 'config', `alias.${key}`, value)
  for (const line of ['git under', 'git a.b', 'git Mixed', 'git either', 'git or', 'git -c alias.q.command="push origin x" q', 'git -C . under',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.q.command GIT_CONFIG_VALUE_0="push origin x" git q']) await f.heldBothWays(line)
})

test('an alias with the name of a command Git lets an alias replace is held', async t => {
  const f = await rig(t)
  for (const name of ['whatchanged', 'pack-redundant']) {
    await f.heldBothWays(`git -c alias.${name}="push origin x" ${name}`)
    git(f.cwd, 'config', `alias.${name}`, 'push origin x')
    await f.heldBothWays(`git ${name}`)
  }
})

test('an alias of an alias is held with options before the command', async t => {
  const f = await rig(t), other = join(f.home, 'other')
  git(f.home, 'clone', '-q', f.cwd, other); git(other, 'remote', 'set-url', 'origin', f.remote)
  git(other, 'config', 'alias.first', 'second'); git(other, 'config', 'alias.second', 'third origin'); git(other, 'config', 'alias.third', 'push')
  for (const line of ['git -C ../other first x', 'git -C ../other -P first x', 'git --git-dir=../other/.git first x', 'git -c alias.a=b -c alias.b="push origin x" a',
    'git -c alias.a="-c c.d=e b" -c alias.b="push origin x" a', 'Q="push origin x" git -c alias.a=b --config-env=alias.b=Q a']) await f.heldBothWays(line)
})

test('a mistyped name that Git would correct to a push is held', async t => {
  const f = await rig(t)
  git(f.cwd, 'config', 'alias.publicate', 'push origin x')
  for (const value of ['immediate', '1', '-1', 'true', 'prompt']) await f.heldBothWays(`git -c help.autocorrect=${value} psuh origin x`)
  git(f.cwd, 'config', 'help.autocorrect', 'immediate')
  for (const line of ['git psuh origin x', 'git -C . pussh origin x', 'git publicat', 'git subtre push --prefix=. origin x', 'git -c alias.q="psuh origin x" q']) await f.heldBothWays(line)
  await f.heldBothWays('echo url=https://example.invalid | git credentail fill')
  git(f.cwd, 'config', '--unset', 'help.autocorrect')
  await f.heldBothWays('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=help.autocorrect GIT_CONFIG_VALUE_0=immediate git psuh origin x')
})

test('a subtree push is held whatever stands before the word', async t => {
  const f = await rig(t)
  mkdirSync(join(f.cwd, 'sub'))
  for (const words of ['--prefix=sub push origin x', '--prefix sub push origin x', '-P sub push origin x', '-Psub push origin x', '-q -P sub push origin x', '-qP sub push origin x', '-d --prefix=sub push origin x',
    '--rejoin --squash -P sub push origin x', '-b push -P sub push origin x', '--pre sub push origin x', '-S -P sub push origin x', '-P sub -- push origin x']) await f.heldBothWays(`git subtree ${words}`)
  // Where the disk does not tell capitals apart, Git finds the program under either name.
  await f.heldBothWays('git Subtree -P sub push origin x')
})

test('a command the stand-in took for a write is never run because the host reads it otherwise', async t => {
  const f = await rig(t)
  const reply = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['q'], cwd: f.cwd, aliases: {} })
  assert.equal(reply.action, 'done', JSON.stringify(reply)); assert.equal(reply.ok, false)
  // The question would show one branch and the command push another.
  git(f.cwd, 'config', 'alias.q', 'push origin x')
  let asked = 0
  f.answer(() => { asked++; return 'allowed' })
  const other = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['q'], cwd: f.cwd, aliases: { q: 'push origin y' } })
  assert.equal(other.action, 'done', JSON.stringify(other)); assert.equal(other.ok, false); assert.equal(asked, 0)
})
