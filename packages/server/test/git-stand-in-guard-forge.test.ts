/**
 * What the `git` and `gh` stand-ins hold back: credential reads and forge writes, and what
 * runs when the answer is not a yes.
 *
 * Whatever makes these commands answer sooner must leave every case here as it is.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { BY_NAME, FILL, git, rig, UNREACHABLE } from './git-stand-in-rig.js'

test('a credential read is held behind options and aliases', async t => {
  const f = await rig(t)
  git(f.cwd, 'config', 'alias.cf', 'credential fill'); git(f.cwd, 'config', 'alias.cr', 'credential')
  for (const words of ['credential fill', '-C . credential fill', '-c a.b=c credential fill', '--git-dir=.git credential fill', '--no-pager credential fill',
    '-P credential fill', '--exec-path=/fixture credential fill', 'cf', 'cr fill', '-C . cf', '-c alias.q="credential fill" q', '-c alias.q=credential q fill']) {
    await f.heldBothWays(`echo url=https://example.invalid | git ${words}`)
  }
  for (const set of ['GIT_DIR=.git', 'GIT_TRACE=1', 'GIT_EXEC_PATH=/fixture']) await f.heldBothWays(`echo url=https://example.invalid | ${set} git credential fill`)
})

const FORGE = [
  'auth token', 'auth token --hostname github.com', 'auth token -u jane', 'auth git-credential get', 'auth status -t', 'auth status --show-token', 'auth status -at',
  'auth status -h github.com -t', 'auth login', 'auth logout', 'auth refresh', 'auth setup-git',
  'api -X POST repos/acme/widgets/pulls', 'api -XPOST repos/acme/widgets/pulls', 'api --method DELETE x', 'api --method=DELETE x', 'api -f a=b x', 'api -fa=b x', 'api -F a=b x',
  'api --field a=b x', 'api --field=a=b x', 'api --raw-field=a=b x', 'api --input file x', 'api graphql -f query=q', 'api -X get -X POST x', 'api -X DELETE x -p -h',
  'pr create --title t --body b', 'pr new --title t --body b', 'pr edit 5 --title t', 'pr merge 5', 'pr merge 5 --admin', 'pr merge 5 --subject -h --squash',
  'pr comment 5 --body b', 'pr comment 5 -R other/repo --body -h', 'pr comment 5 --body-file -h', 'pr review 5 --approve', 'pr close 5', 'pr reopen 5',
  'pr ready 5', 'pr lock 5', 'pr update-branch 5', 'pr checkout 5', 'pr revert 5',
  'issue comment 5 --body b', 'issue create --title t', 'issue close 5', 'issue edit 5', 'issue delete 5',
  'release create v1', 'release delete v1', 'release upload v1 file', 'repo delete acme/widgets', 'repo create x', 'repo edit', 'repo sync', 'secret set X', 'variable set X',
  'workflow run w', 'run cancel 1', 'run rerun 1', 'label create x', 'gist create file', 'ssh-key add file', 'cache delete x', 'extension install acme/x', 'alias set pc x',
  'config set git_protocol ssh', 'co 5', 'ruleset check', '-R acme/widgets pr merge 5', '--repo acme/widgets pr create', 'pr -R acme/widgets merge 5',
]

test('forge writes and credential reads through gh are held', async t => {
  const f = await rig(t)
  for (const words of FORGE) await f.heldBothWays(`gh ${words}`)
})

test('gh is held in the shells that find it, by the stand-in’s path, and with its own variables set', async t => {
  const f = await rig(t)
  for (const [shell, flags] of BY_NAME) await f.heldBothWays('gh pr close 5', { shell, flags })
  for (const [shell, flags] of [['/bin/sh', ['-lc']], ['/bin/bash', ['-lc']]] as const) await f.heldBothWays('"$HD_STAND/gh" pr close 5', { shell, flags })
  for (const line of ['GH_REPO=acme/widgets gh pr close 5', 'GH_DEBUG=1 gh pr close 5', 'GH_FORCE_TTY=1 gh pr close 5', 'env gh pr close 5', 'command gh pr close 5']) await f.heldBothWays(line)
})

test('a caller from before a restart, a conversation that has gone and a question left unanswered run nothing', async t => {
  const f = await rig(t)
  for (const line of ['git push origin x', FILL, 'gh pr close 5']) {
    for (const caller of ['', 'from-before-a-restart']) await f.held(line, { env: { HD_GIT_CALLER: caller } }, /this git write has no conversation caller/)
    await f.held(line, { env: { HD_TOOLS_SOCKET: '' } }, UNREACHABLE)
  }
  f.live(false)
  for (const line of ['git push origin x', FILL, 'gh pr close 5']) await f.held(line, {}, /no live conversation/)
  f.live(true)
  f.answer(() => 'unanswered')
  await f.held('git push origin x')
  // What the command's own environment says about steering is not asked.
  await f.held('HD_GIT_STEER=off git push origin x')
})

test('a reply that is not a yes runs nothing', async t => {
  const f = await rig(t), socket = join(f.home, 'other.sock')
  let reply: string | null = null
  const server = createServer(connection => connection.once('data', () => { connection.end(reply ?? '') }))
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(() => { server.close() })
  for (const sent of [null, 'not json\n', '{"id":1}\n', '{"id":1,"error":{"message":"no"}}\n', '{"id":1,"result":{}}\n', '{"id":1,"result":{"action":"something-else"}}\n', '{"id":1,"result":{"action":"done"}}\n']) {
    reply = sent
    for (const line of ['git push origin x', FILL, 'gh pr close 5']) {
      const result = await f.run(line, { env: { HD_TOOLS_SOCKET: socket } }), which = `${JSON.stringify(sent)} ${line}: ${result.out}`
      assert.notEqual(result.code, 0, which)
      assert.equal(f.arrived(), '', which)
      assert.equal(existsSync(f.ghRan), false, which)
      assert.doesNotMatch(result.out, /fixture-not-real/, which)
    }
  }
})

test('pushes asked about at the same time are each answered for themselves, and a yes does not carry over', async t => {
  const f = await rig(t)
  await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  f.answer(question => question.facts?.some(fact => fact.label === 'Command' && fact.value.endsWith(':chosen')) ? 'standing' : 'refused')
  const names = ['one', 'two', 'chosen', 'three', 'four']
  const results = await Promise.all(names.map(name => f.run(`git push origin HEAD:${name}`)))
  for (const [index, result] of results.entries()) assert.equal(result.code === 0, names[index] === 'chosen', `${names[index]}: ${result.out}`)
  assert.equal(f.arrived(), 'refs/heads/chosen')
  git(f.cwd, 'commit', '-q', '--allow-empty', '-m', 'Next')
  const before = git(f.remote, 'rev-parse', 'refs/heads/chosen')
  f.answer(() => 'refused')
  const again = await f.run('git push origin HEAD:chosen')
  assert.notEqual(again.code, 0, again.out)
  assert.equal(git(f.remote, 'rev-parse', 'refs/heads/chosen'), before)
})
