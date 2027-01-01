import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, existsSync, mkdirSync, writeFileSync, rmSync, realpathSync, linkSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { GitGateway } from '../src/git-gateway/index.js'
import { whichOnPath } from '../src/installs/which.js'
import { GitSteering, type SteerScope } from '../src/git-gateway/steering.js'
import { ToolGateway } from '../src/tool-gateway.js'
import { ForgePlane } from '../src/forge.js'
import { StateStore } from '../src/state.js'
import type { HeldQuestion } from '../src/ceilings/gate.js'
import './fixtures/own-git.js'
const run = promisify(execFile)
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()
async function rig(t: { after(fn: () => void | Promise<void>): void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hd-git-steer-'))), cwd = join(home, 'checkout'), remote = join(home, 'remote.git'), state = join(home, 'state')
  mkdirSync(state)
  git(home, 'init', '-q', '-b', 'x', cwd); git(home, 'init', '-q', '--bare', remote)
  git(cwd, 'config', 'user.name', 'Jane Doe'); git(cwd, 'config', 'user.email', 'dev@example.com')
  writeFileSync(join(cwd, 'file'), 'widgets'); git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'Widgets')
  git(cwd, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git')
  const prefs: Record<string, unknown> = {}
  const gateway = new GitGateway({ directory: join(state, 'gateway'), stateDirectory: state, localRemote: () => remote, recordOutside: () => (prefs['gitWrites'] as { recordOutside?: boolean })?.recordOutside !== false,
    gh: async (_cwd, args) => ({ stdout: args.some(arg => arg.includes('/branches/')) ? '{"protected":false}' : '{"defaultBranchRef":{"name":"main"}}', stderr: '', exitCode: 0 }) })
  const scope: SteerScope = { runtime: 'fixture', sessionId: 's1', cwd, root: cwd, turn: 't1', name: 'Test Agent' }
  const questions: HeldQuestion[] = [], rows: string[] = [], folds: (string | undefined)[] = [], tools: { name: string; args: unknown }[] = []
  const audited: { runtime: string; sessionId: string; command: string; reason: string }[] = []
  let unasked: (caller?: string) => Promise<boolean> = async () => false
  let admitted = true
  let choice: 'allowed' | 'standing' | 'refused' | 'unanswered' = 'allowed'
  const plane = new ForgePlane({ gitGateway: gateway, checkoutOf: async () => ({ cwd, root: cwd }), admitWrite: async () => {}, askPerson: async (_scope, question) => { questions.push(question); return 'allowed' }, agentOf: () => ({ name: 'Test Agent', version: null }), optionsOf: () => [], toolsOffered: () => true, record: () => true })
  const steer = new GitSteering(state, gateway, { preferences: () => prefs, projectOf: async () => cwd, scope: async () => scope,
    admit: async () => { if (!admitted) throw new Error('Read ceiling refused') },
    ask: async (_scope, question) => { questions.push(question); return choice }, say: (_scope, text, _banner, fold) => { rows.push(text); folds.push(fold) },
    unasked: (_scope, caller) => unasked(caller), audit: (runtime, sessionId, refusal) => { audited.push({ runtime, sessionId, ...refusal }) },
    invoke: async (_scope, name, input) => {
      tools.push({ name, args: input })
      if (name !== 'git_push') return { ok: true, content: [{ type: 'text', text: 'Forge write' }] }
      try {
        const args = input as { branch: string }
        const sha = git(cwd, 'rev-parse', 'HEAD')
        const output = await plane.push({ branch: args.branch, sha, expect: 'create' }, { plugin: 'git', runtime: 'fixture', sessionId: 's1', signal: new AbortController().signal })
        return { ok: true, content: [{ type: 'text', text: output.output }] }
      } catch (error) { return { ok: false, error: String(error) } }
    } })
  const socket = join(home, 'tools.sock'), server = new ToolGateway(socket, { listTools: () => [], invokeByName: async () => ({ ok: false, error: 'unused' }), steerGit: (caller, params, signal) => caller === 'token' ? steer.handle('fixture', 's1', params, signal) : Promise.resolve({ action: 'done', ok: false, output: 'Unknown caller' }) })
  server.start()
  const env = { ...process.env, ...await steer.environment(cwd, 'token'), HD_TOOLS_SOCKET: socket }
  t.after(async () => { await server.stop(); rmSync(home, { recursive: true, force: true }) })
  const command = async (binary: string, args: string[], override: NodeJS.ProcessEnv = {}) => {
    try { const out = await run(join(steer.directory, binary), args, { cwd, env: { ...env, ...override } }); return { code: 0, ...out } }
    catch (error) { const failure = error as { code: number; stdout: string; stderr: string }; return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr } }
  }
  return { home, cwd, state, remote, gateway, plane, prefs, scope, steer, env, command, rows, folds, questions, tools, audited, unasked: (value: typeof unasked) => { unasked = value }, admit: (value: boolean) => { admitted = value }, choose: (value: typeof choice) => { choice = value } }
}

test('PATH reads preserve stdout and exit code without a socket round trip', async t => {
  const f = await rig(t)
  const expected = await run('git', ['status', '--short'], { cwd: f.cwd })
  assert.equal((await f.command('git', ['status', '--short'], { HD_TOOLS_SOCKET: '/missing/socket' })).stdout, expected.stdout)
  const fake = join(f.home, 'fake-gh'); writeFileSync(fake, '#!/bin/sh\necho "fixture view"\nexit 17\n', { mode: 0o700 })
  const result = await f.command('gh', ['pr', 'view'], { HD_GIT_REAL_GH: fake, HD_TOOLS_SOCKET: '/missing/socket' })
  assert.equal(result.code, 17); assert.equal(result.stdout, 'fixture view\n')
})
test('ask sends a push through R2, pins with the same approval, and records the original command', async t => {
  const f = await rig(t), result = await f.command('git', ['push', '-u', 'origin', 'x'])
  assert.equal(result.code, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /HarnessDesk: pushed x to acme\/widgets \([a-f0-9]{7}\), recorded\./)
  assert.equal(git(f.remote, 'rev-parse', 'refs/heads/x'), git(f.cwd, 'rev-parse', 'HEAD'))
  assert.equal(f.questions.length, 1)
  assert.deepEqual(f.questions[0]?.options?.map(option => option.label), ['Push through HarnessDesk', 'Let it use its own git', "Don't push"])
  assert.equal(f.questions[0]?.options?.[0]?.lasts, 'project', 'the repository stays pinned for the project')
  const entries = await f.gateway.record({ repository: 'acme/widgets', limit: 10 })
  assert.equal(entries[0]?.steeredFrom, 'git push -u origin x')
})
test('decline and unreachable socket refuse with visible output and exit 1', async t => {
  const f = await rig(t); f.choose('refused')
  const declined = await f.command('git', ['push', 'origin', 'x'])
  assert.equal(declined.code, 1); assert.match(declined.stdout, /not pushed — the person declined/)
  // A declined forge change is not called a push.
  const declinedForge = await f.command('gh', ['pr', 'comment', '5', '--body', 'hi'])
  assert.equal(declinedForge.code, 1); assert.match(declinedForge.stdout, /forge change not made — the person declined/)
  const unreachable = await f.command('git', ['push'], { HD_TOOLS_SOCKET: join(f.home, 'absent.sock') })
  assert.equal(unreachable.code, 1); assert.match(unreachable.stderr, /go through the git_push tool; use it instead/)
  const unsupported = await f.command('git', ['push', '--tags'])
  assert.equal(unsupported.code, 1); assert.match(unsupported.stdout, /Unsupported push option/)
})
test('own git executes the real binary and is recorded as outside with no attribution', async t => {
  const f = await rig(t); f.choose('standing')
  await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  // Own git deliberately follows the checkout; the local bare remote is the fixture destination.
  git(f.cwd, 'remote', 'set-url', 'origin', f.remote)
  const result = await f.command('git', ['push', 'origin', 'x'])
  assert.equal(result.code, 0, result.stdout + result.stderr)
  const row = (await f.gateway.record({ repository: 'acme/widgets', limit: 10 }))[0]!
  assert.equal(row.reason, 'own-git-allowed'); assert.equal(row.requester.kind, 'outside'); assert.equal(row.approval?.by, 'person'); assert.equal(row.steeredFrom, 'git push origin x')
  assert.equal(await f.gateway.attribute('acme/widgets', 'x', git(f.cwd, 'rev-parse', 'HEAD')), 'outside')
})
test('redirect skips the steer question but still asks R2; successful bypass gets one banner per turn', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }
  const pushed = await f.command('git', ['push', 'origin', 'x'])
  assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr); assert.equal(f.questions.length, 1)
  assert.ok(f.rows.some(row => row.includes('your choice for this project')))
  await f.steer.completed(f.scope, 'git push origin x', 0)
  assert.equal(f.rows.filter(row => row.startsWith('A push went around')).length, 0)
  await f.steer.completed(f.scope, '/usr/bin/git push origin x', 0)
  // An absolute binary bypass is outside even when a PATH call used the same argv.
  await f.steer.completed({ ...f.scope, turn: 't2' }, '/usr/bin/git push origin x', 0)
  assert.equal(f.rows.filter(row => row.startsWith('A push went around')).length, 2)
})
test('global and project off install nothing; recordOutside independently controls observed heads', async t => {
  const f = await rig(t)
  const state = new StateStore(join(f.state, 'settings.json')); await state.load()
  await state.setPreferences({ gitWrites: { steer: 'ask', recordOutside: false, projects: { [f.cwd]: 'off' } } })
  f.prefs['gitWrites'] = state.state.preferences['gitWrites']
  assert.equal(f.steer.steerFor(f.cwd), 'off'); assert.equal(await f.steer.environment(f.cwd, 'another'), undefined)
  assert.equal(f.steer.recordOutside, false)
  git(f.cwd, 'push', f.remote, 'HEAD:x')
  await f.gateway.remoteHead('acme/widgets', 'x')
  assert.deepEqual(await f.gateway.record({ repository: 'acme/widgets', limit: 10 }), [])
  f.prefs['gitWrites'] = { steer: 'off', recordOutside: true }
  const disabled = new GitSteering(join(f.home, 'disabled'), f.gateway, { preferences: () => f.prefs, projectOf: async () => f.cwd,
    scope: async () => null, admit: async () => {}, ask: async () => 'refused', invoke: async () => ({ ok: false, error: 'unused' }), say: () => {} })
  assert.equal(await disabled.environment(f.cwd, 'disabled'), undefined)
  assert.equal(existsSync(disabled.directory), false)
  assert.equal(await f.steer.environment(f.cwd, 'another'), undefined)
  await f.gateway.remoteHead('acme/widgets', 'x')
  assert.equal((await f.gateway.record({ repository: 'acme/widgets', limit: 10 }))[0]?.requester.kind, 'outside')
})
test('forge translation reads body files, fill text and head-bound merge arguments', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }
  writeFileSync(join(f.cwd, 'body.txt'), 'A body from a file.')
  assert.equal((await f.command('gh', ['issue', 'comment', '42', '--body-file', 'body.txt'])).code, 0)
  assert.deepEqual(f.tools[0], { name: 'issue_comment', args: { number: 42, body: 'A body from a file.' } })
  git(f.cwd, 'branch', 'main'); git(f.cwd, 'commit', '--allow-empty', '-qm', 'First feature\n\nFeature body')
  assert.equal((await f.command('gh', ['pr', 'create', '--fill'])).code, 0)
  assert.deepEqual(f.tools[1], { name: 'pr_create', args: { title: 'First feature', body: 'Feature body' } })
  const head = git(f.cwd, 'rev-parse', 'HEAD')
  assert.equal((await f.command('gh', ['pr', 'merge', '42', '--rebase', '--match-head-commit', head])).code, 0)
  assert.deepEqual(f.tools[2], { name: 'pr_merge', args: { number: 42, method: 'rebase', head } })
})

test('a refusal is worded by what the command was: a push, a forge change or a credential read', async t => {
  const f = await rig(t)
  const credential = await f.command('gh', ['auth', 'token', '--hostname', 'github.com'])
  assert.equal(credential.code, 1)
  assert.match(credential.stdout, /^HarnessDesk: refused — HarnessDesk does not hand out forge credentials; use the pr_\* tools for forge work\.$/m)
  assert.ok(f.rows.includes('Refused · gh auth token --hostname github.com · HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.'), JSON.stringify(f.rows))
  assert.equal(f.tools.length, 0); assert.equal(f.questions.length, 0)
  const helper = await f.command('gh', ['auth', 'git-credential', 'get'])
  assert.equal(helper.code, 1); assert.match(helper.stdout, /^HarnessDesk: refused — /m)
  assert.equal(f.tools.length, 0)
  // A seat that may only read still hears the credential refusal, not a refusal to publish.
  f.admit(false)
  const ceiling = await f.command('gh', ['auth', 'token'])
  assert.equal(ceiling.code, 1)
  assert.match(ceiling.stdout, /^HarnessDesk: refused — HarnessDesk does not hand out forge credentials/m)
  assert.doesNotMatch(ceiling.stdout, /Read ceiling refused/)
  f.admit(true)
  const forge = await f.command('gh', ['release', 'create', 'v1'])
  assert.equal(forge.code, 1); assert.match(forge.stdout, /HarnessDesk: forge change refused — This forge mutation cannot be translated safely\./)
  assert.ok(f.rows.some(row => row.startsWith('Forge change refused · gh release create v1 · This forge mutation cannot be translated safely.')), JSON.stringify(f.rows))
  const push = await f.command('git', ['push', '--tags'])
  assert.equal(push.code, 1); assert.match(push.stdout, /HarnessDesk: not pushed — Unsupported push option/)
  assert.ok(f.rows.some(row => row.startsWith('Not pushed · git push --tags · Unsupported push option')), JSON.stringify(f.rows))
  assert.equal(f.tools.length, 0)
})
test('a forge change that was invoked and failed is a failure, not a refusal', async t => {
  const f = await rig(t), said: string[] = []
  const failing = new GitSteering(join(f.home, 'failing'), f.gateway, { preferences: () => ({ gitWrites: { steer: 'redirect' } }), projectOf: async () => f.cwd, scope: async () => f.scope,
    admit: async () => {}, ask: async () => 'allowed', invoke: async () => ({ ok: false, error: 'The forge said no.' }), say: (_scope, row) => { said.push(row) } })
  const reply = await failing.steer(f.scope, 'gh issue comment 42 --body hi')
  assert.equal(reply.action, 'done'); assert.equal(reply.ok, false)
  assert.equal(reply.output, 'HarnessDesk: forge change failed — The forge said no.')
  assert.ok(said.includes('Forge change failed · gh issue comment 42 --body [body omitted] · The forge said no.'), JSON.stringify(said))
})
test('the ceiling refuses own git before a steering choice is offered', async t => {
  const f = await rig(t); f.admit(false); f.choose('standing')
  const result = await f.command('git', ['push', 'origin', 'x'])
  assert.equal(result.code, 1); assert.match(result.stdout, /Read ceiling refused/)
  assert.equal(f.questions.length, 0)
})

test('a pinned declined steer is recorded; off still records HarnessDesk writes', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' }); f.choose('refused')
  await f.command('git', ['push', 'origin', 'x'])
  const refusal = (await f.gateway.record({ repository: 'acme/widgets', limit: 10 }))[0]!
  assert.equal(refusal.outcome, 'refused'); assert.equal(refusal.steeredFrom, 'git push origin x')
  f.prefs['gitWrites'] = { steer: 'off', recordOutside: false }
  await f.plane.push({ branch: 'x', sha: git(f.cwd, 'rev-parse', 'HEAD'), expect: 'create' }, { plugin: 'git', runtime: 'fixture', sessionId: 's1', signal: new AbortController().signal })
  assert.equal((await f.gateway.record({ repository: 'acme/widgets', limit: 10 }))[0]?.outcome, 'ok')
})

test('HEAD:branch keeps the reviewed checkout head while writing the requested remote branch', async t => {
  const f = await rig(t), result = await f.command('git', ['push', 'origin', 'HEAD:feature/widgets'])
  assert.equal(result.code, 0, result.stdout + result.stderr)
  assert.equal(git(f.remote, 'rev-parse', 'refs/heads/feature/widgets'), git(f.cwd, 'rev-parse', 'HEAD'))
  assert.equal(git(f.cwd, 'branch', '--show-current'), 'x')
  assert.deepEqual(f.tools[0], { name: 'git_push', args: { branch: 'feature/widgets', set_upstream: false } })
})

test('an unsupported forge command is refused under its own operation', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  const result = await f.command('gh', ['pr', 'create', '--web'])
  assert.equal(result.code, 1)
  assert.equal((await f.gateway.record({ repository: 'acme/widgets', limit: 10 }))[0]?.op, 'pr.create')
})

test('R3 mode changes apply to installed stand-ins and environment cannot opt out', async t => {
  const f = await rig(t); f.choose('refused')
  assert.equal((await f.command('git', ['push'], { HD_GIT_STEER: 'off' })).code, 1)
  f.prefs['gitWrites'] = { steer: 'off' }
  git(f.cwd, 'remote', 'set-url', 'origin', f.remote)
  assert.equal((await f.command('git', ['push', 'origin', 'x'])).code, 0)
})
test('R3 body files are confined regular bounded files and admission precedes reads', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }
  const outside = join(f.home, 'secret'); writeFileSync(outside, 'must not post')
  execFileSync('mkfifo', [join(f.cwd, 'fifo')]); writeFileSync(join(f.cwd, 'large'), 'x'.repeat(65537))
  for (const file of [outside, '../secret', '/dev/zero', 'fifo', 'large']) {
    const reply = await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['pr', 'comment', '5', '-F', file], cwd: f.cwd })
    assert.equal(reply.ok, false, file)
  }
  assert.equal(f.tools.length, 0)
  f.admit(false)
  const reply = await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['pr', 'comment', '5', '-F', 'missing'], cwd: f.cwd })
  assert.match(reply.output!, /Read ceiling refused/)
})
test('R3 fill validates base before git log can treat it as an option', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }
  assert.equal((await f.command('gh', ['pr', 'create', '--base=--output=../pwned', '--fill'])).code, 1)
  assert.equal(existsSync(join(f.home, 'pwned..HEAD')), false)
})
test('R3 nested hosts skip stand-ins when resolving real executables', async t => {
  const f = await rig(t)
  const nested = new GitSteering(join(f.home, 'nested'), f.gateway, { preferences: () => ({}), projectOf: async () => f.cwd, scope: async () => null, admit: async () => {}, ask: async () => 'refused', invoke: async () => ({ ok: false, error: 'unused' }), say: () => {} }, `${f.steer.directory}:${process.env['PATH']}`)
  const env = await nested.environment(f.cwd, 'nested')
  assert.notEqual(env?.['HD_GIT_REAL_GIT'], join(f.steer.directory, 'git'))
  const result = await f.command('git', ['--version'], { HD_GIT_REAL_GIT: join(f.steer.directory, 'git') })
  assert.equal(result.code, 1)
})
test('R3 completed commands ignore prose and match the embedded steered write', async t => {
  const f = await rig(t); f.choose('refused'); await f.command('git', ['push', 'origin', 'x'])
  for (const command of ['echo git push', 'man git push', '/usr/bin/git push --help', "zsh -lc 'cd /repo && git push origin x'", "/bin/zsh -lc 'git push origin x'"]) await f.steer.completed(f.scope, command, 0)
  assert.equal(f.rows.filter(row => row.includes('went around')).length, 0)
})
test('R3 cwd accepts subdirectories and rejects observation of other checkouts', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }; mkdirSync(join(f.cwd, 'sub'))
  const reply = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['push', 'origin', 'x'], cwd: join(f.cwd, 'sub') })
  assert.equal(reply.ok, true, reply.output ?? '')
  await f.steer.completed(f.scope, '/usr/bin/git push origin x', 0, f.home)
  assert.equal(f.rows.filter(row => row.includes('went around')).length, 0)
})
test('R3 partial preferences retain outside setting and project overrides', async t => {
  const f = await rig(t), state = new StateStore(join(f.state, 'partial.json')); await state.load()
  await state.setPreferences({ gitWrites: { recordOutside: false, projects: { [f.cwd]: 'off' } } })
  await state.setPreferences({ gitWrites: { steer: 'redirect' } })
  assert.deepEqual(state.state.preferences['gitWrites'], { steer: 'redirect', recordOutside: false, projects: { [f.cwd]: 'off' } })
})
test('R3 commands redact URL credentials and multiline bodies in durable output', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  await f.command('git', ['push', 'https://x-access-token:secret@github.com/acme/widgets.git', 'HEAD'])
  assert.ok(!JSON.stringify(await f.gateway.record({ repository: 'acme/widgets', limit: 100 })).includes('secret'))
  assert.ok(!f.rows.join('').includes('secret'))
})

test('R3 caller disconnect cancels a held steer before invoking the gateway', async t => {
  const f = await rig(t), controller = new AbortController()
  const steering = new GitSteering(join(f.home, 'cancel'), f.gateway, { preferences: () => ({}), projectOf: async () => f.cwd, scope: async () => f.scope, admit: async () => {},
    ask: async (_scope, _question, signal) => { controller.abort(); assert.equal(signal?.aborted, true); return 'allowed' },
    invoke: async () => { assert.fail('A disconnected caller must not invoke'); }, say: () => {} })
  const result = await steering.handle('fixture', 's1', { binary: 'git', argv: ['push'], cwd: f.cwd }, controller.signal)
  assert.equal(result.ok, false)
})
test('R3 own-git recording obeys recordOutside and never trusts a receipt for the pushed SHA', async t => {
  const f = await rig(t); f.choose('standing'); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  const result = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['push'], cwd: f.cwd })
  assert.equal(result.action, 'own')
  await f.steer.handle('fixture', 's1', { ticket: result.ticket, exitCode: 0 })
  assert.equal((await f.gateway.record({ repository: 'acme/widgets', limit: 10 })).length, 0, 'exit 0 alone proves no remote head')
  f.prefs['gitWrites'] = { recordOutside: false }
  git(f.cwd, 'remote', 'set-url', 'origin', f.remote)
  await f.command('git', ['push', 'origin', 'x'])
  assert.equal((await f.gateway.record({ repository: 'acme/widgets', limit: 10 })).length, 0)
})
test('R3 pass-through git children receive no desk tool or steering credential', async t => {
  const f = await rig(t), executable = join(f.home, 'show-env')
  writeFileSync(executable, '#!/bin/sh\nenv\n', { mode: 0o700 })
  const result = await f.command('git', ['status'], { HD_GIT_REAL_GIT: executable, HD_TOOLS_CALLER: 'general-secret' })
  assert.equal(result.code, 0)
  assert.ok(!result.stdout.includes('HD_TOOLS_'))
  assert.ok(!result.stdout.includes('HD_GIT_CALLER='))
})

test('R3 read fast path does not start Node', async t => {
  const f = await rig(t)
  const result = await f.command('git', ['status', '--short'], { NODE_OPTIONS: '--this-option-must-not-be-read' })
  assert.equal(result.code, 0, result.stderr)
})

const finalSpellings: [string, string[]][] = [
  ...[['-P'], ['-p'], ['--exec-path=/fixture'], ['--no-replace-objects'], ['-c', 'color.ui=never']].map(prefix => ['git', [...prefix, 'push', 'origin', 'x']] as [string, string[]]),
  ...[['-o', '--dry-run'], ['--push-option', '-n'], ['--repo', '--help'], ['--receive-pack', '-h'], ['--exec', '--help']].map(options => ['git', ['push', ...options, 'origin', 'x']] as [string, string[]]),
  ['gh', ['pr', 'merge', '5', '--subject', '-h', '--squash']],
  ['gh', ['pr', 'comment', '5', '-R', 'other/repo', '--body', '-h']],
  ['gh', ['api', '-X', 'DELETE', 'repos/acme/widgets/git/refs/heads/x', '-p', '-h']],
]
test('final stand-ins never pass through reproduced writes without a socket', async t => {
  const f = await rig(t), fake = join(f.home, 'must-not-run')
  writeFileSync(fake, '#!/bin/sh\necho BYPASSED\n', { mode: 0o700 })
  for (const [binary, argv] of finalSpellings) {
    const result = await f.command(binary, argv, { HD_TOOLS_SOCKET: join(f.home, 'absent.sock'), HD_GIT_REAL_GIT: fake, HD_GIT_REAL_GH: fake })
    assert.equal(result.code, 1, `${binary} ${argv.join(' ')}: ${result.stdout}`)
    assert.doesNotMatch(result.stdout, /BYPASSED/)
  }
})
test('final local commands pass through with no record entry', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  for (const args of [['mv', 'file', 'moved'], ['rm', '--cached', 'moved'], ['merge-base', 'HEAD', 'HEAD'], ['show-ref'], ['-c', 'color.ui=never', 'status'], ['-c', 'alias.status=push', 'status']]) {
    const result = await f.command('git', args, { HD_TOOLS_SOCKET: join(f.home, 'absent.sock') })
    assert.equal(result.code, 0, args.join(' ') + result.stdout + result.stderr)
  }
  assert.deepEqual(await f.gateway.record({ repository: 'acme/widgets', limit: 100 }), [])
  assert.equal(f.questions.length, 0)
})
test('final real-git aliases resolve only remote writes and shell aliases never forge push records', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  git(f.cwd, 'config', 'alias.local', 'status --short'); git(f.cwd, 'config', 'alias.publish', 'push origin x'); git(f.cwd, 'config', 'alias.shell', '!echo fixture')
  assert.equal((await f.command('git', ['local'], { HD_TOOLS_SOCKET: join(f.home, 'absent.sock') })).code, 0)
  assert.equal((await f.command('git', ['publish'], { HD_TOOLS_SOCKET: join(f.home, 'absent.sock') })).code, 1)
  assert.equal((await f.command('git', ['shell'])).code, 1)
  assert.deepEqual(await f.gateway.record({ repository: 'acme/widgets', limit: 100 }), [])
})
test('final steering card discloses first-push pin and forge own-command choice', async t => {
  const f = await rig(t); await f.command('git', ['push', 'origin', 'x'])
  assert.match(f.questions[0]!.reason, /pin this repository/)
  assert.match(f.questions[0]!.facts!.find(fact => fact.label === 'Repository')!.value, /pinned on approval/)
  await f.command('gh', ['pr', 'comment', '5', '--body', 'fixture'])
  assert.ok(f.questions[1]!.options!.some(option => option.label === 'Let it use its own gh'))
  assert.equal(f.questions[1]!.options![0]!.lasts, undefined, 'one write')
  // Pinned now, and the branch is one the desk has pushed: a push of it is this push.
  git(f.cwd, 'commit', '--allow-empty', '-qm', 'Next'); await f.command('git', ['push', 'origin', 'x'])
  assert.equal(f.questions[2]!.options![0]!.lasts, undefined)
  git(f.cwd, 'switch', '-qc', 'y'); await f.command('git', ['push', 'origin', 'y'])
  assert.equal(f.questions[3]!.options![0]!.lasts, 'conversation', 'a new branch goes on from there')
  assert.match(f.questions[3]!.reason, /later pushes to it from this conversation go through without asking/i)
})
test('final completed absolute compound pushes warn and observe one embedded write', async t => {
  const f = await rig(t); await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' }); git(f.cwd, 'push', f.remote, 'HEAD:x')
  for (const [index, command] of ["/bin/zsh -lc '/usr/bin/git push origin x 2>&1'", "/bin/bash -l -c '/usr/bin/git push origin x && echo ok'"].entries()) await f.steer.completed({ ...f.scope, turn: `compound-${index}` }, command, 0)
  assert.equal(f.rows.filter(row => row.includes('went around')).length, 2)
  assert.ok((await f.gateway.record({ repository: 'acme/widgets', limit: 100 })).some(row => row.requester.kind === 'outside'))
})
test('final body files use the command cwd and refuse hard links', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }; const sub = join(f.cwd, 'docs'); mkdirSync(sub)
  writeFileSync(join(f.cwd, 'body.md'), 'wrong root body'); writeFileSync(join(sub, 'body.md'), 'subdirectory body')
  const reply = await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['pr', 'comment', '5', '-F', 'body.md'], cwd: sub })
  assert.equal(reply.ok, true, reply.output ?? ''); assert.deepEqual(f.tools[0]?.args, { number: 5, body: 'subdirectory body' })
  const secret = join(f.home, 'secret'); writeFileSync(secret, 'not for posting'); linkSync(secret, join(f.cwd, 'linked.md'))
  const linked = await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['pr', 'comment', '5', '-F', 'linked.md'], cwd: f.cwd })
  assert.equal(linked.ok, false); assert.equal(f.tools.length, 1)
})
test('final nested repositories never steer or observe the outer checkout', async t => {
  const f = await rig(t); f.prefs['gitWrites'] = { steer: 'redirect' }; const nested = join(f.cwd, 'vendor')
  git(f.cwd, 'init', '-q', '-b', 'nested', nested)
  const reply = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['push'], cwd: nested })
  assert.equal(reply.ok, false); assert.equal(f.tools.length, 0)
  await f.steer.completed(f.scope, '/usr/bin/git push origin nested', 0, nested)
  assert.equal(f.rows.filter(row => row.includes('went around')).length, 0)
})
test('final own-git tickets expire after the held-question window', async t => {
  const f = await rig(t); f.choose('standing'); const start = Date.now
  try {
    const result = await f.steer.handle('fixture', 's1', { binary: 'git', argv: ['push'], cwd: f.cwd })
    Date.now = () => start() + 11 * 60_000
    const receipt = await f.steer.handle('fixture', 's1', { ticket: result.ticket, exitCode: 0 })
    assert.equal(receipt.ok, false); assert.match(receipt.output!, /invalid own-git receipt/)
  } finally { Date.now = start }
})

test('final -P push fails closed with the real git executable and no socket', async t => {
  const f = await rig(t); git(f.cwd, 'remote', 'set-url', 'origin', f.remote)
  const result = await f.command('git', ['-P', 'push', 'origin', 'x'], { HD_TOOLS_SOCKET: join(f.home, 'absent.sock') })
  assert.equal(result.code, 1); assert.match(result.stderr, /go through the git_push tool/)
  assert.throws(() => git(f.remote, 'rev-parse', '--verify', 'refs/heads/x'))
})
test('final split shell flags reach the stand-in refusal without a socket', async t => {
  const f = await rig(t)
  for (const [shell, flags] of [['/bin/bash', ['-l', '-c']], ['/bin/bash', ['--login', '-c']], ['/bin/bash', ['-i', '-c']], ['/bin/zsh', ['-l', '-c']], ['/bin/zsh', ['-ilc']], ['/bin/sh', ['-c']]] as const) {
    await assert.rejects(run(shell, [...flags, `'${join(f.steer.directory, 'git')}' push origin x`], { cwd: f.cwd, env: { ...f.env, HD_TOOLS_SOCKET: join(f.home, 'absent.sock') } }), error => {
      assert.match((error as { stderr: string }).stderr, /go through the git_push tool/); return true
    })
  }
})

test('final zsh profiles see their original ZDOTDIR and keep history outside the shim', async t => {
  const f = await rig(t), user = join(f.home, 'profiles'); mkdirSync(user)
  writeFileSync(join(user, 'profile-fragment'), 'export HD_FIXTURE_PROFILE=loaded\n')
  writeFileSync(join(user, '.zshenv'), '. "$ZDOTDIR/profile-fragment"\n')
  const result = await run('/bin/zsh', ['-ilc', 'printf "%s\\n%s\\n" "$HD_FIXTURE_PROFILE" "$HISTFILE"'], { cwd: f.cwd, env: { ...f.env, HD_GIT_USER_ZDOTDIR: user } })
  assert.equal(result.stdout, `loaded\n${user}/.zsh_history\n`)
  const original = process.env['HD_GIT_USER_ZDOTDIR']
  try {
    process.env['HD_GIT_USER_ZDOTDIR'] = user
    assert.equal((await f.steer.environment(f.cwd, 'nested'))?.['HD_GIT_USER_ZDOTDIR'], user)
  } finally { if (original === undefined) delete process.env['HD_GIT_USER_ZDOTDIR']; else process.env['HD_GIT_USER_ZDOTDIR'] = original }
})

const CREDENTIAL = 'HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.'
/** A stand-in for the real gh that would print a token, were anything let through to it. */
const tokenPrinter = (home: string): string => {
  const path = join(home, 'real-gh'); writeFileSync(path, '#!/bin/sh\necho fixture-token-not-real\n', { mode: 0o700 }); return path
}

test('a credential read is quiet only when the agent says it has asked for nothing, and is refused the same either way', async t => {
  const f = await rig(t), real = tokenPrinter(f.home), replies: string[] = []
  const states: [string, () => Promise<boolean>, number][] = [
    ['the agent cannot say', async () => false, 1],
    ['the model has asked for nothing', async () => true, 0],
    ['no answer', async () => { throw new Error('The agent exited.') }, 1],
  ]
  for (const [state, unasked, rows] of states) {
    f.unasked(unasked); f.rows.length = 0; f.audited.length = 0
    for (const args of [['auth', 'token', '--hostname', 'github.com', 'not-a-token-123'], ['auth', 'git-credential', 'get']]) {
      const result = await f.command('gh', args, { HD_GIT_REAL_GH: real })
      assert.equal(result.code, 1, state); assert.doesNotMatch(result.stdout + result.stderr, /fixture-token/, state)
      replies.push(result.stdout)
    }
    assert.equal(f.rows.length, rows * 2, `${state}: ${JSON.stringify(f.rows)}`)
    // The command's own words, never its arguments: whatever was typed after it could be anything.
    assert.deepEqual(f.audited, [
      { runtime: 'fixture', sessionId: 's1', command: 'gh auth token', reason: CREDENTIAL },
      { runtime: 'fixture', sessionId: 's1', command: 'gh auth git-credential', reason: CREDENTIAL },
    ], state)
  }
  assert.equal(new Set(replies).size, 1, JSON.stringify(replies))
  assert.match(replies[0]!, /^HarnessDesk: refused — /)
})

test('only a credential read is ever quiet: every other refusal stays a row, and none of them writes this audit line', async t => {
  const f = await rig(t); f.unasked(async () => true)
  await f.command('git', ['push', '--tags']); await f.command('gh', ['release', 'create', 'v1'])
  f.admit(false); await f.command('git', ['push', 'origin', 'x']); f.admit(true)
  assert.deepEqual(f.rows.map(row => row.split(' · ')[0]), ['Not pushed', 'Forge change refused', 'Not pushed'])
  assert.deepEqual(f.audited, [])
})

test('only a push refused in a throwaway folder may fold with others: one aimed at the project never does', async t => {
  const f = await rig(t), other = join(f.home, 'throwaway'), copy = join(f.home, 'copy'), linked = join(f.home, 'linked')
  git(f.home, 'init', '-q', '-b', 'main', other)
  // A clone of the project in a temporary folder, and a linked worktree of it: both push the person's own work.
  git(f.home, 'init', '-q', '-b', 'main', copy); git(copy, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
  git(f.cwd, 'worktree', 'add', '-q', '-b', 'side', linked)
  for (const args of [['-C', other, 'push', 'origin', 'main'], ['push', '--tags'], ['-C', f.cwd, 'push', 'origin', 'x'],
    ['-C', copy, 'push', 'origin', 'main'], ['-C', linked, 'push', 'origin', 'side'], [`--git-dir=${join(other, '.git')}`, 'push']]) {
    assert.equal((await f.command('git', args)).code, 1, args.join(' '))
  }
  assert.deepEqual(f.rows.map(row => row.split(' · ')[0]), Array(6).fill('Not pushed'), JSON.stringify(f.rows))
  const throwaway = 'Not pushed in temporary folders'
  assert.deepEqual(f.folds, [throwaway, undefined, undefined, undefined, undefined, throwaway], JSON.stringify(f.rows))
  // Other notes of the desk's fold with their own kind.
  await f.command('gh', ['release', 'create', 'v1'])
  assert.equal(f.folds.at(-1), 'Forge change refused')
})

test('every refused credential read is audited, also the ones that never had a row', async t => {
  const f = await rig(t); f.unasked(async () => true)
  const outside = await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['auth', 'token'], cwd: f.home })
  assert.equal(outside.ok, false); assert.match(outside.output!, /outside the conversation checkout/)
  assert.deepEqual(f.audited.at(-1), { runtime: 'fixture', sessionId: 's1', command: 'gh auth token', reason: CREDENTIAL })
  // The bridge's hook denied one the model typed, before it ran: it names which.
  const told = await f.steer.handle('fixture', 's1', { modeOnly: true, credential: 'gh auth git-credential' })
  assert.deepEqual(told, { action: 'done' })
  assert.deepEqual(f.audited.at(-1), { runtime: 'fixture', sessionId: 's1', command: 'gh auth git-credential', reason: CREDENTIAL })
  const count = f.audited.length
  await f.steer.handle('fixture', 's1', { modeOnly: true, credential: 'anything else' })
  await f.steer.handle('fixture', 's1', { modeOnly: true })
  f.prefs['gitWrites'] = { steer: 'off' }
  assert.deepEqual(await f.steer.handle('fixture', 's1', { modeOnly: true, credential: 'gh auth token' }), { action: 'own' })
  assert.equal(f.audited.length, count); assert.equal(f.rows.length, 0)
})

test('the agent is asked about the very caller that asked', async t => {
  const f = await rig(t), asked: unknown[] = []
  f.unasked(async (...args: unknown[]) => { asked.push(args.at(-1)); return true })
  await f.command('gh', ['auth', 'token'])
  assert.deepEqual(asked, ['token'])
  // A call that names no caller is nobody's process: it cannot be quiet.
  await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['auth', 'token'], cwd: f.cwd })
  assert.deepEqual(asked, ['token']); assert.equal(f.rows.length, 1)
})

test('the audit line is written before anything that can fail, and what fails still fails', async t => {
  const f = await rig(t), audited: string[] = []
  const steering = (scope: () => Promise<SteerScope | null>, mode = 'ask') => new GitSteering(f.state, f.gateway, {
    preferences: () => ({ gitWrites: { steer: mode } }), projectOf: async () => f.cwd, scope, admit: async () => {}, ask: async () => 'refused',
    invoke: async () => ({ ok: false, error: 'unused' }), say: () => {}, audit: (_runtime, _sessionId, refusal) => { audited.push(refusal.command) } })
  const read = { binary: 'gh', argv: ['auth', 'token'], cwd: f.cwd }, hook = { modeOnly: true, credential: 'gh auth token' }
  const changed = async (): Promise<SteerScope | null> => { throw new Error('The project checkout changed.') }
  for (const params of [read, hook]) await assert.rejects(steering(changed).handle('fixture', 's1', params), /checkout changed/)
  assert.equal(audited.length, 2, 'a checkout that changed')
  for (const params of [read, hook]) assert.equal((await steering(async () => null).handle('fixture', 's1', params)).ok, false)
  assert.equal(audited.length, 4, 'no live conversation')
  writeFileSync(join(f.state, 'git-pins.json'), '[{"root":')
  await assert.rejects(steering(async () => f.scope).handle('fixture', 's1', read))
  assert.equal(audited.length, 5, 'a damaged pin file')
})

test('with steering switched off the read runs and leaves no line; refused there for another reason, it does', async t => {
  const f = await rig(t)
  f.prefs['gitWrites'] = { steer: 'off' }
  assert.deepEqual(await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['auth', 'token'], cwd: f.cwd }), { action: 'own' })
  assert.deepEqual(f.audited, [])
  assert.equal((await f.steer.handle('fixture', 's1', { binary: 'gh', argv: ['auth', 'token'], cwd: f.home })).ok, false)
  assert.equal(f.audited.length, 1)
})

/**
 * Fixture binaries behind the stand-ins, so no test here can reach a real
 * credential, whatever the rule decides: they answer `ran` and run nothing.
 * Git's configuration is still read, for aliases.
 */
const harmless = (home: string): NodeJS.ProcessEnv => {
  const real = whichOnPath('git')!
  const fakeGit = join(home, 'fixture-git'), fakeGh = join(home, 'fixture-gh'), config = join(home, 'fixture-gitconfig')
  writeFileSync(fakeGit, `#!/bin/sh\nfor word in "$@"; do case "$word" in config|--list-cmds=*) exec ${real} "$@";; esac; done\necho "ran $*"\n`, { mode: 0o700 })
  writeFileSync(fakeGh, '#!/bin/sh\necho "ran $*"\n', { mode: 0o700 })
  writeFileSync(config, '')
  return { HD_GIT_REAL_GIT: fakeGit, HD_GIT_REAL_GH: fakeGh, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0' }
}

test('the token flag of gh auth status and git credential fill are refused, said and audited as credential reads', async t => {
  const f = await rig(t), safe = harmless(f.home)
  git(f.cwd, 'config', 'alias.cf', 'credential fill')
  const reads: [string, string[], string][] = [
    ['gh', ['auth', 'status', '--show-token'], 'gh auth status --show-token'],
    ['gh', ['auth', 'status', '-h', 'github.com', '-at'], 'gh auth status --show-token'],
    ['git', ['credential', 'fill'], 'git credential fill'],
    ['git', ['-C', f.cwd, '-c', 'core.quotepath=false', 'credential', 'fill'], 'git credential fill'],
    ['git', ['cf'], 'git credential fill'],
  ]
  for (const [binary, args, command] of reads) {
    f.rows.length = 0; f.audited.length = 0
    const result = await f.command(binary, args, safe), said = `${binary} ${args.join(' ')}`
    assert.equal(result.code, 1, said); assert.doesNotMatch(result.stdout + result.stderr, /^ran /m, said)
    assert.match(result.stdout, /^HarnessDesk: refused — HarnessDesk does not hand out forge credentials/m, said)
    assert.equal(f.rows.length, 1, said); assert.ok(f.rows[0]!.startsWith(`Refused · ${binary} `), f.rows[0]!)
    assert.deepEqual(f.audited, [{ runtime: 'fixture', sessionId: 's1', command, reason: CREDENTIAL }], said)
  }
  // The way a program writes the request: piped in.
  f.rows.length = 0; f.audited.length = 0
  const piped = await run('/bin/sh', ['-c', "printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill"], { cwd: f.cwd, env: { ...f.env, ...safe } })
    .then(out => ({ code: 0, ...out }), (failure: { code: number; stdout: string; stderr: string }) => failure)
  assert.equal(piped.code, 1); assert.doesNotMatch(piped.stdout, /^ran /m); assert.equal(f.rows.length, 1); assert.equal(f.audited[0]?.command, 'git credential fill')
})

test('before the model has asked for anything the two further reads are audited and not said, and the hook’s word of one is audited', async t => {
  const f = await rig(t), safe = harmless(f.home); f.unasked(async () => true)
  assert.equal((await f.command('gh', ['auth', 'status', '-t'], safe)).code, 1)
  assert.equal((await f.command('git', ['credential', 'fill'], safe)).code, 1)
  assert.deepEqual(f.rows, [])
  for (const credential of ['gh auth status --show-token', 'git credential fill']) assert.deepEqual(await f.steer.handle('fixture', 's1', { modeOnly: true, credential }), { action: 'done' })
  assert.deepEqual(f.audited.map(line => line.command), ['gh auth status --show-token', 'git credential fill', 'gh auth status --show-token', 'git credential fill'])
})

test('gh auth status without the flag, git credential approve and reject, and a fetch run as before', async t => {
  const f = await rig(t), safe = harmless(f.home)
  for (const [binary, args] of [['gh', ['auth', 'status']], ['gh', ['auth', 'status', '--hostname', 'github.com']], ['gh', ['auth', 'status', '-h', 'github.com']],
    ['gh', ['auth', 'status', '--json', 'hosts']], ['gh', ['auth', 'status', '--show-token=false']], ['git', ['credential', 'approve']], ['git', ['credential', 'reject']],
    ['git', ['fetch', 'origin']]] as [string, string[]][]) {
    const result = await f.command(binary, args, safe), said = `${binary} ${args.join(' ')}`
    assert.equal(result.code, 0, said + result.stdout + result.stderr); assert.equal(result.stdout.trim(), `ran ${args.join(' ')}`, said)
  }
  assert.deepEqual(f.rows, []); assert.deepEqual(f.audited, [])
})

/** A fixture Git server: `git http-backend` over https, behind a name and password. */
async function httpsRemote(root: string): Promise<{ url: string; close(): void }> {
  const key = join(root, 'tls.key'), cert = join(root, 'tls.crt')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    if (request.headers.authorization !== `Basic ${Buffer.from('jane:fixture-not-real').toString('base64')}`) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="fixture"' }).end(); return
    }
    const address = new URL(request.url!, 'https://127.0.0.1')
    const backend = spawn('git', ['http-backend'], { env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: address.pathname,
      QUERY_STRING: address.search.slice(1), REQUEST_METHOD: request.method!, CONTENT_TYPE: request.headers['content-type'] ?? '', REMOTE_USER: 'jane',
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '', HTTP_GIT_PROTOCOL: String(request.headers['git-protocol'] ?? '') } })
    const chunks: Buffer[] = []
    backend.stdout.on('data', chunk => chunks.push(chunk))
    backend.on('close', () => {
      const all = Buffer.concat(chunks), at = all.indexOf('\r\n\r\n'), headers: Record<string, string> = {}
      for (const line of all.subarray(0, at).toString().split('\r\n')) { const colon = line.indexOf(':'); headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim() }
      response.writeHead(Number.parseInt(headers['status'] ?? '200', 10), headers).end(all.subarray(at + 4))
    })
    request.pipe(backend.stdin)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `https://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => { server.closeAllConnections(); server.close() } }
}

test('a fetch and a push over https ask their credential helper as before, and so does a hook that Git runs', async t => {
  const f = await rig(t), server = await httpsRemote(f.home); t.after(() => server.close())
  const asked = join(f.home, 'asked'), helper = join(f.home, 'helper.sh'), hooked = join(f.home, 'hooked'), config = join(f.home, 'fixture-gitconfig')
  writeFileSync(config, '')
  writeFileSync(helper, `echo "$1" >> '${asked}'\n[ "$1" = get ] || exit 0\necho username=jane\necho password=fixture-not-real\n`)
  // A program Git itself starts that asks for a credential, as some tools' hooks do. Nobody typed it.
  writeFileSync(join(f.cwd, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ncommand -v git > '${hooked}'\nprintf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill >> '${hooked}'\n`, { mode: 0o700 })
  git(f.cwd, 'config', 'credential.helper', `!sh '${helper}'`); git(f.cwd, 'config', 'http.sslVerify', 'false')
  git(f.remote, 'config', 'http.receivepack', 'true')
  await f.gateway.pins.pin(f.cwd, 'acme/widgets', { kind: 'person', id: 'person' })
  git(f.cwd, 'remote', 'set-url', 'origin', `${server.url}/remote.git`)
  f.prefs['gitWrites'] = { recordOutside: false }; f.choose('standing')
  const own = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }

  const pushed = await f.command('git', ['push', 'origin', 'x'], own)
  assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr)
  assert.equal(git(f.remote, 'rev-parse', 'refs/heads/x'), git(f.cwd, 'rev-parse', 'HEAD'))
  assert.match(readFileSync(asked, 'utf8'), /^get$/m)
  const [which, ...filled] = readFileSync(hooked, 'utf8').split('\n')
  assert.doesNotMatch(which!, /git-steer-bin/); assert.ok(filled.includes('password=fixture-not-real'), 'the hook was answered')

  writeFileSync(asked, '')
  const fetched = await f.command('git', ['fetch', 'origin'], own)
  assert.equal(fetched.code, 0, fetched.stdout + fetched.stderr)
  assert.match(readFileSync(asked, 'utf8'), /^get$/m)
  assert.deepEqual(f.rows.filter(row => row.startsWith('Refused')), []); assert.deepEqual(f.audited, [])
})

/**
 * A stand-in for Git's own program directory, which Git puts first on the PATH
 * of everything it starts. Its `git` answers `FILL-RAN` to `credential fill`
 * instead of running it, and is the real Git for the rest. A login shell moves
 * PATH past it; the real Git then has one helper to ask, the fixture's, since
 * the system's configuration is off. Either way no real credential is reached.
 */
const fixtureCore = (home: string): { env: NodeJS.ProcessEnv; git: string; core: string } => {
  const real = whichOnPath('git')!
  const actual = execFileSync(real, ['--exec-path'], { encoding: 'utf8' }).trim()
  const core = join(home, 'git-core'), user = join(home, 'user'), config = join(home, 'fixture-gitconfig')
  mkdirSync(core); mkdirSync(user)
  writeFileSync(config, '[credential]\n\thelper = "!f() { echo username=jane; echo password=fixture-not-real; }; f"\n')
  for (const name of readdirSync(actual)) if (name !== 'git') symlinkSync(join(actual, name), join(core, name))
  writeFileSync(join(core, 'git'), `#!/bin/sh\nlast=\nfor word in "$@"; do if [ "$last" = credential ] && [ "$word" = fill ]; then echo FILL-RAN; exit 0; fi; last="$word"; done\nexec ${real} "$@"\n`, { mode: 0o700 })
  // No profile of whoever runs the test, and no configuration but the fixture's.
  return { env: { HOME: user, HD_GIT_USER_ZDOTDIR: user, GIT_EXEC_PATH: core, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0' }, git: real, core }
}

test('a zsh hook Git starts keeps the Git it was given, whatever the hook starts in turn', async t => {
  const f = await rig(t), fixture = fixtureCore(f.home), said = join(f.home, 'said')
  const ask = 'command -v git; echo url=https://example.invalid | git credential fill'
  const hooks: [string, string][] = [
    ['#!/bin/zsh', ask],
    ['#!/bin/zsh -l', ask],
    ['#!/bin/zsh', `zsh -c '${ask}'`],
    ['#!/bin/zsh', `zsh -lc 'zsh -c "${ask}"'`],
    ['#!/bin/sh', `zsh -ilc '${ask}'`],
  ]
  for (const [shebang, body] of hooks) {
    writeFileSync(join(f.cwd, '.git', 'hooks', 'pre-commit'), `${shebang}\n{ ${body}; } > '${said}' 2>&1\nexit 0\n`, { mode: 0o700 })
    // Git reached through the stand-in, and Git called by its full path with the conversation's caller still set.
    for (const [route, binary] of [['the stand-in', join(f.steer.directory, 'git')], ['its full path', fixture.git]] as const) {
      rmSync(said, { force: true })
      await run(binary, ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: f.cwd, env: { ...f.env, ...fixture.env } })
      const lines = readFileSync(said, 'utf8').trim().split('\n'), which = `${shebang} ${body}, Git by ${route}: ${JSON.stringify(lines)}`
      assert.ok(lines.includes('FILL-RAN') || lines.includes('password=fixture-not-real'), which)
      assert.ok(!lines.some(line => line.includes('git-steer-bin') || line.startsWith('HarnessDesk')), which)
    }
  }
  assert.deepEqual(f.rows, []); assert.deepEqual(f.audited, [])
})

test('a zsh the agent starts is steered as before: plain, login, interactive and nested', async t => {
  const f = await rig(t), fixture = fixtureCore(f.home)
  const ask = 'command -v git; echo url=https://example.invalid | git credential fill'
  // Git's variable alone, as a person's environment might export it, says nothing about who started the shell.
  for (const env of [{ ...f.env, ...fixture.env }, { ...f.env, ...fixture.env, GIT_EXEC_PATH: '' }]) {
    for (const args of [['-c', ask], ['-lc', ask], ['-ilc', ask], ['-c', `zsh -c '${ask}'`], ['-lc', `zsh -lc 'zsh -c "${ask}"'`]]) {
      f.rows.length = 0
      const result = await run('/bin/zsh', args, { cwd: f.cwd, env }).then(out => ({ code: 0, ...out }), (failure: { code: number; stdout: string; stderr: string }) => failure)
      const which = `zsh ${args.join(' ')}: ${result.stdout}${result.stderr}`
      assert.equal(result.stdout.split('\n')[0], join(f.steer.directory, 'git'), which)
      assert.doesNotMatch(result.stdout, /FILL-RAN|fixture-not-real/, which)
      assert.match(result.stdout, /^HarnessDesk: refused — /m, which)
      assert.equal(f.rows.length, 1, which)
    }
  }
})
