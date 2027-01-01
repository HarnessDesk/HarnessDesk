import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitSteeringHook, withOptions } from '../src/bridge.js'
import { FirstToolWatch } from '../src/first-tool.js'

test('SDK PreToolUse receives a model-readable steering denial at every ceiling; off adds nothing', async () => {
  for (const ceiling of ['read', 'edit', 'publish', 'merge']) for (const mode of ['ask', 'redirect', 'off']) {
    const result = withOptions({ claudeCode: { options: { env: { HD_GIT_STEER: mode } } } }, { ceiling }, new AbortController())
    const options = (result['claudeCode'] as { options: Record<string, unknown> }).options
    const hooks = (options['hooks'] as { PreToolUse?: { hooks: ((input: unknown) => Promise<unknown>)[] }[] } | undefined)?.PreToolUse ?? []
    if (mode === 'off') { assert.equal(hooks.length, ceiling === 'read' ? 1 : 0); continue }
    const sdkHook = hooks.at(-1)!.hooks[0]!
    const denied = await sdkHook({ tool_name: 'Bash', tool_input: { command: '/usr/bin/git push origin x' } }) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, /Use git_push/)
    assert.deepEqual(await sdkHook({ tool_name: 'Bash', tool_input: { command: 'git status' } }), {})
  }
})

test('final Claude steering hook passes ordinary local git commands', async () => {
  const result = withOptions({ claudeCode: { options: { env: { HD_GIT_STEER: 'ask' } } } }, { ceiling: 'edit' }, new AbortController())
  const hooks = (result['claudeCode'] as { options: { hooks: { PreToolUse: { hooks: ((input: unknown) => Promise<unknown>)[] }[] } } }).options.hooks.PreToolUse
  const hook = hooks.at(-1)!.hooks[0]!
  for (const command of ['git rm f', 'git mv f g', 'git merge-base HEAD HEAD', 'git show-ref', 'git -c color.ui=never status']) assert.deepEqual(await hook({ tool_name: 'Bash', tool_input: { command } }), {}, command)
})

type Hooks = Record<string, { hooks: ((input: unknown) => Promise<unknown>)[] }[] | undefined>
const steeredHooks = (watch?: FirstToolWatch, mode = 'ask', skillShell?: () => Promise<Record<string, never>>): Hooks => {
  const result = withOptions({ claudeCode: { options: { env: { HD_GIT_STEER: mode } } } }, { ceiling: 'edit' }, new AbortController(), undefined, skillShell, watch)
  return (result['claudeCode'] as { options: { hooks?: Hooks } }).options.hooks ?? {}
}

test('the model has asked for nothing only while the hooks are known to run and no tool has been about to', async () => {
  for (const proof of ['SessionStart', 'UserPromptSubmit']) {
    const watch = new FirstToolWatch(), hooks = steeredHooks(watch)
    // Installed is not the same as running: an administrator can switch every hook off.
    assert.equal(watch.beforeFirstTool, false)
    assert.deepEqual(await hooks[proof]!.at(-1)!.hooks[0]!({}), {})
    assert.equal(watch.beforeFirstTool, true, proof)
    assert.deepEqual(await hooks['PreToolUse']!.at(-1)!.hooks[0]!({ tool_name: 'Read', tool_input: {} }), {})
    assert.equal(watch.beforeFirstTool, false, proof)
    await hooks[proof]!.at(-1)!.hooks[0]!({})
    assert.equal(watch.beforeFirstTool, false, proof)
  }
})

test('watching for the first tool adds no call before a tool, and nothing where steering is off', () => {
  const calls = (hooks: Hooks) => (hooks['PreToolUse'] ?? []).flatMap(entry => entry.hooks).length
  assert.equal(calls(steeredHooks(new FirstToolWatch())), calls(steeredHooks()))
  assert.deepEqual(Object.keys(steeredHooks(new FirstToolWatch(), 'off')), [])
})

test("a skill's shell line counts as something asked for", async () => {
  const watch = new FirstToolWatch(), hooks = steeredHooks(watch, 'ask', async () => ({}))
  await hooks['UserPromptSubmit']!.at(-1)!.hooks[0]!({})
  assert.deepEqual(await hooks['PreSkillShellCommand']!.at(-1)!.hooks[0]!({}), {})
  assert.equal(watch.beforeFirstTool, false)
})

test('a credential read the model typed is denied as before, and the desk is told which one', async t => {
  const home = mkdtempSync(join(tmpdir(), 'hd-hook-')), socket = join(home, 's')
  const heard: unknown[] = []
  const server = createServer(connection => connection.on('data', data => {
    heard.push((JSON.parse(String(data)) as { params: unknown }).params)
    connection.write(JSON.stringify({ id: 1, result: { action: 'done' } }) + '\n')
  }))
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }) })
  const env = { HD_TOOLS_SOCKET: socket, HD_GIT_CALLER: 'token' }
  const ask = async (command: string) => (await gitSteeringHook({ tool_name: 'Bash', tool_input: { command } }, env)) as { hookSpecificOutput?: { permissionDecision: string } }
  assert.equal((await ask('gh auth token --hostname github.com not-a-token-123')).hookSpecificOutput?.permissionDecision, 'deny')
  assert.equal((await ask('git push origin x')).hookSpecificOutput?.permissionDecision, 'deny')
  assert.deepEqual(heard, [{ caller: 'token', modeOnly: true, credential: 'gh auth token' }, { caller: 'token', modeOnly: true }])
})

test('the hook denies the token flag of gh auth status and git credential fill, names which, and lets the rest of both through', async t => {
  const home = mkdtempSync(join(tmpdir(), 'hd-hook-')), socket = join(home, 's')
  const heard: string[] = []
  const server = createServer(connection => connection.on('data', data => {
    heard.push(String((JSON.parse(String(data)) as { params: { credential?: string } }).params.credential))
    connection.write(JSON.stringify({ id: 1, result: { action: 'done' } }) + '\n')
  }))
  await new Promise<void>(resolve => server.listen(socket, resolve))
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }) })
  const env = { HD_TOOLS_SOCKET: socket, HD_GIT_CALLER: 'token' }
  const ask = async (command: string) => (await gitSteeringHook({ tool_name: 'Bash', tool_input: { command } }, env)) as { hookSpecificOutput?: { permissionDecision: string } }
  for (const command of ['gh auth status -t', 'git -c a.b=c credential fill']) assert.equal((await ask(command)).hookSpecificOutput?.permissionDecision, 'deny', command)
  assert.deepEqual(heard, ['gh auth status --show-token', 'git credential fill'])
  for (const command of ['gh auth status', 'gh auth status --hostname github.com', 'gh auth status && ls -lt', 'git credential approve', 'git credential reject', 'git fetch origin'])
    assert.deepEqual(await ask(command), {}, command)
  assert.equal(heard.length, 2)
})

test('git and gh the model names by a path are denied', async () => {
  for (const command of ['/usr/bin/git push origin x', '"/Applications/A B/bin/git" push origin x', "bash -lc '/usr/bin/git push origin x'",
    'GIT_DIR=.git /usr/bin/git push', 'env -i /usr/bin/git push origin x', '/usr/bin/git -c alias.q=push q',
    '/opt/homebrew/bin/gh pr merge 5', '/opt/homebrew/bin/gh auth token']) {
    const answer = await gitSteeringHook({ tool_name: 'Bash', tool_input: { command } }, {}) as { hookSpecificOutput?: { permissionDecision: string } }
    assert.equal(answer.hookSpecificOutput?.permissionDecision, 'deny', command)
  }
})
