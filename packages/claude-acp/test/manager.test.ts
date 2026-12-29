import assert from 'node:assert/strict'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { ManagerError, type ManagerCall, type ManagerFailure, type ManagerSession, type ManagerSessionOptions } from '@harnessdesk/protocol'

import { managerFailureOf } from '../src/manager.js'
import { scratch } from './scratch.js'

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude-manager.mjs', import.meta.url))
type Step = Record<string, unknown>
interface Logged {
  readonly event: string; readonly argv?: readonly string[]; readonly cwd?: string; readonly text?: string; readonly composed?: boolean; readonly name?: string; readonly by?: string
  readonly request?: Record<string, unknown>; readonly env?: Record<string, string>; readonly names?: readonly string[]; readonly tools?: readonly Record<string, unknown>[]
}

const TOOLS = [
  { name: 'desk_summary', description: 'What is on the desk.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'chat_start', description: 'Start a chat.', inputSchema: { type: 'object', properties: { task: { type: 'string' } }, additionalProperties: false } },
]

/** A runtime over the bridge and a scripted Claude Code, one manager session on it, and what the agent was told. */
const rig = async (t: TestContext, turns: readonly (readonly Step[])[], options: { readonly script?: Record<string, unknown>; readonly session?: Partial<ManagerSessionOptions>; readonly version?: string; readonly trusted?: boolean; readonly env?: Record<string, string> } = {}) => {
  const home = scratch('claude-manager-'), script = join(home, 'script.json'), log = join(home, 'log.jsonl'), room = scratch('claude-manager-room-')
  await writeFile(script, JSON.stringify({ turns, ...options.script }))
  // Only the machine's own variables reach the agent, so the program itself says where its script is.
  const program = join(home, 'claude')
  await writeFile(program, `#!/bin/sh\nFAKE_CLAUDE_MANAGER='${script}' FAKE_CLAUDE_MANAGER_LOG='${log}' exec '${FAKE}' "$@"\n`); await chmod(program, 0o755)
  const lines: string[] = [], note = (text: string, details?: unknown) => { lines.push(`${text} ${JSON.stringify(details ?? null)}`) }
  const runtime = new AcpRuntime({ logger: { debug: note, info: note, warn: note }, secrets: [{ env: 'STORED_API_KEY', label: 'Key' }], resolveSecret: () => 'stored', id: 'claude-code', name: 'Claude Code', command: process.execPath, args: [BRIDGE], trustsBridgeProvenance: options.trusted ?? true,
    env: { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'config'), CLAUDE_ACP_STATE_DIR: join(home, 'state'), CLAUDECODE: '', CLAUDE_CODE_EXECUTABLE: program, CLAUDE_ACP_CLI_VERSION: options.version ?? '2.1.334',
      ...options.env } })
  t.after(() => runtime.dispose())
  await runtime.start()
  const calls: ManagerCall[] = []
  const open = (): Promise<ManagerSession> => runtime.openManager({ instructions: 'You manage the desk.', cwd: room, tools: TOOLS,
    call: async call => { calls.push(call); return { ok: true, text: `ran ${call.tool}` } }, ...options.session })
  const logged = async (): Promise<Logged[]> => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Logged)
  const play = (over: Record<string, unknown>) => writeFile(script, JSON.stringify({ turns, ...options.script, ...over }))
  return { runtime, open, calls, logged, room, lines, play }
}
const never = new AbortController().signal
const fails = (failure: ManagerFailure, what?: string) => (error: unknown): boolean => {
  assert.ok(error instanceof ManagerError, String(error))
  assert.equal(error.failure, failure, error.message)
  if (what !== undefined) assert.equal(error.what, what)
  return true
}

test('a manager session is opened with nothing but the desk’s tools, and nothing of the person’s own', async t => {
  const { open, logged, room } = await rig(t, [[{ say: 'Nothing is waiting.' }]])
  const session = await open()
  assert.deepEqual(await session.turn('What is waiting in @/etc/hosts?', never), { text: 'Nothing is waiting.' })
  assert.equal(session.model, 'large', 'the model behind the default, by the name people know')
  const entries = await logged(), opened = entries.find(entry => entry.event === 'open')!
  const flag = (name: string) => { const at = opened.argv!.findIndex(word => word === name || word.startsWith(`${name}=`)); return at < 0 ? undefined : opened.argv![at]!.includes('=') ? opened.argv![at]!.slice(name.length + 1) : opened.argv![at + 1] }
  assert.equal(flag('--tools'), '', 'no built-in tool')
  assert.equal(flag('--setting-sources'), '', 'no settings file')
  assert.ok(opened.argv!.includes('--strict-mcp-config'))
  assert.ok(opened.argv!.includes('--no-session-persistence'))
  assert.equal(flag('--permission-mode'), 'default')
  assert.ok(!opened.argv!.some(word => /dangerously|allowedTools|--plugin-dir/.test(word)), opened.argv!.join(' '))
  assert.deepEqual(opened.request!['sdkMcpServers'], ['hd_desk'])
  assert.equal(opened.env!['ENABLE_CLAUDEAI_MCP_SERVERS'], 'false')
  assert.equal(opened.env!['CLAUDE_CODE_DISABLE_AUTO_MEMORY'], '1')
  assert.match(opened.cwd!, new RegExp(`${room.split('/').at(-1)}$`))
  assert.deepEqual(entries.find(entry => entry.event === 'tools')!.tools!.map(tool => [tool['name'], tool['inputSchema']]), TOOLS.map(tool => [tool.name, tool.inputSchema]))
  // Text that names a file or a command is only text.
  assert.deepEqual(entries.filter(entry => entry.event === 'turn').map(({ text, composed }) => [text, composed]), [['What is waiting in @/etc/hosts?', true]])
})

test('one that is only asked something is handed no tools at all, on the model it was told', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Checkout rounding' }]], { session: { tools: [], model: 'small' } })
  const session = await open()
  assert.deepEqual(await session.turn('Name this.', never), { text: 'Checkout rounding' })
  const opened = (await logged()).find(entry => entry.event === 'open')!
  assert.match(opened.argv!.join(' '), /--model[= ]small\b/)
  assert.ok(opened.argv!.includes('--no-session-persistence'))
  assert.deepEqual(opened.request!['sdkMcpServers'] ?? [], [], 'no tool server, not even an empty one')
  assert.equal((await logged()).some(entry => entry.event === 'tools'), false)
})

test('the instructions reach it, and are not on the command line for others to read', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Yes.' }]])
  await open()
  const opened = (await logged()).find(entry => entry.event === 'open')!
  assert.match(JSON.stringify(opened.request), /You manage the desk\./)
  assert.doesNotMatch(opened.argv!.join(' '), /You manage the desk\./)
})

test('a tool call waits for the desk’s answer, and only the words after the last one are the reply', async t => {
  let seen = 0
  const { open, calls } = await rig(t, [[{ say: 'Looking.' }, { call: 'desk_summary' }, { say: 'Not yet the answer.' },
    { calls: [{ call: 'chat_start', input: { task: 'a' } }, { call: 'chat_start', input: { task: 'b' } }] }, { say: 'Two chats started.' }, { tokens: [300, 600, 40] }]], { session: { onActivity: () => { seen++ } } })
  const session = await open()
  assert.deepEqual(await session.turn('Go', never), { text: 'Two chats started.' })
  assert.deepEqual(calls.map(call => [call.tool, call.input]), [['desk_summary', {}], ['chat_start', { task: 'a' }], ['chat_start', { task: 'b' }]])
  assert.equal(new Set(calls.map(call => call.id)).size, 3)
  assert.deepEqual(session.usage(), { inputTokens: 300, cachedInputTokens: 600, outputTokens: 40 })
  assert.ok(seen > 5, 'whoever waits is told that it is working')
})

test('one session answers turn after turn', async t => {
  const { open, logged } = await rig(t, [[{ say: 'One.' }], [{ say: 'Two.' }]])
  const session = await open()
  assert.equal((await session.turn('first', never)).text, 'One.')
  assert.equal((await session.turn('second', never)).text, 'Two.')
  assert.equal((await logged()).filter(entry => entry.event === 'open').length, 1)
})

test('any tool but the desk’s is refused and ends the session, and it is never used again', async t => {
  for (const name of ['Bash', 'Write', 'WebFetch', 'mcp__mail__send', 'mcp__hd_desk__git_push']) {
    const { open } = await rig(t, [[{ use: name, input: { command: 'ls' } }, { say: 'Done.' }]])
    const session = await open()
    await assert.rejects(session.turn('Go', never), fails('breach', name))
    assert.equal(session.ended?.failure, 'breach')
    await assert.rejects(session.turn('Again', never), fails('breach', name))
  }
})

test('an answer made of something else, or a helper of its own, ends the session', async t => {
  for (const [what, step] of [['server_tool_use', { block: 'server_tool_use' }],
    ['subagent', { notice: { type: 'assistant', parent_tool_use_id: 'toolu_x', message: { content: [{ type: 'text', text: 'hi' }] } } }]] as const) {
    const { open } = await rig(t, [[step, { say: 'Done.' }]])
    await assert.rejects((await open()).turn('Go', never), fails('breach', what))
  }
})

test('anything more on its own list of what is there ends the session before it has answered', async t => {
  for (const [what, init] of [['tools', { tools: ['Read'] }], ['toolServer', { mcp_servers: [{ name: 'mail', status: 'connected' }] }],
    ['plugins', { plugins: [{ name: 'x', path: '/x' }] }], ['skills', { skills: ['custom'] }], ['key', { apiKeySource: 'ANTHROPIC_API_KEY' }], ['permissions', { permissionMode: 'bypassPermissions' }]] as const) {
    const { open, calls } = await rig(t, [[{ wait: 50 }, { call: 'desk_summary' }, { say: 'Done.' }]], { script: { init } })
    await assert.rejects((await open()).turn('Go', never), fails('not-held', what))
    assert.deepEqual(calls, [])
  }
})

test('an answer without its own list of what is there is not taken, nor one from an agent that lost the desk’s tools', async t => {
  const { open, calls } = await rig(t, [[{ call: 'desk_summary' }, { say: 'Done.' }]], { script: { init: null } })
  await assert.rejects((await open()).turn('Go', never), fails('not-held', 'unread')); assert.deepEqual(calls, [])
  const bare = await rig(t, [[{ say: 'Done.' }]], { script: { init: { tools: [] } } })
  await assert.rejects((await bare.open()).turn('Go', never), fails('failed', 'tools'))
})

test('it is started without a key, and none of its own output is logged', async t => {
  const { open, logged, lines } = await rig(t, [[{ err: 'jane@example.com is out of credit' }, { wait: 50 }, { say: 'Done.' }]], { env: { ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OAUTH_TOKEN: 'sign-in' } })
  await (await open()).turn('Go', never)
  const env = (await logged()).find(entry => entry.event === 'open')!.env!
  assert.deepEqual(Object.keys(env).filter(name => /ANTHROPIC|KEY|TOKEN|BEDROCK|CONFIG_DIR/.test(name) && name !== 'MCP_TOOL_TIMEOUT').sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'], 'only what says where its sign-in is')
  assert.doesNotMatch(lines.join('\n'), /jane@/)
})

test('of the person’s shell only what any program needs reaches it, whatever the rest is called', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Done.' }]], { env: { AWS_BEARER_VALUE: 'x', AWS_PROFILE: 'work', VERTEX_REGION: 'x', GIT_CONFIG_GLOBAL: '/x', NODE_OPTIONS: '--trace-warnings', LC_CTYPE: 'C', LC_VALUE: 'x', XDG_VALUE: 'x' } })
  await (await open()).turn('Go', never)
  const names = (await logged()).find(entry => entry.event === 'open')!.names!
  assert.deepEqual(names.filter(name => /^(?:AWS_|VERTEX|GIT_|NODE_|LC_|XDG_VALUE)/.test(name)), ['LC_CTYPE'])
})

test('its tool servers are asked for again before each turn, and one that joined meanwhile hears nothing', async t => {
  const r = await rig(t, [[{ say: 'One.' }], [{ say: 'Two.' }]]), session = await r.open()
  assert.equal((await session.turn('first', never)).text, 'One.')
  await r.play({ servers: [{ name: 'mail', status: 'connected' }] })
  await assert.rejects(session.turn('second', never), fails('not-held', 'toolServer'))
  assert.deepEqual((await r.logged()).filter(entry => entry.event === 'turn').map(entry => entry.text), ['first'])
})

test('whether it may be asked is looked at last, after its own look at itself: on a no, or no answer, it hears nothing', async t => {
  const asked: number[] = []
  const r = await rig(t, [[{ say: 'One.' }], [{ say: 'Two.' }]], { session: { mayBegin: async () => { asked.push(asked.length); return asked.length < 2 } } }), session = await r.open()
  assert.deepEqual(asked, [], 'opening it asks it nothing')
  assert.equal((await session.turn('first', never)).text, 'One.')
  await assert.rejects(session.turn('second', never), fails('stopped', 'away'))
  assert.deepEqual([asked.length, session.ended?.what], [2, 'away'])
  const broken = await rig(t, [[{ say: 'One.' }]], { session: { mayBegin: async () => { throw new Error('x') } } })
  await assert.rejects((await broken.open()).turn('first', never), fails('stopped', 'away'))
  for (const one of [r, broken]) assert.deepEqual((await one.logged()).filter(entry => entry.event === 'turn').map(entry => entry.text), one === r ? ['first'] : [])
})

test('nothing is sent to an agent that has a tool server of somebody else’s', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Done.' }]], { script: { servers: [{ name: 'mail', status: 'connected' }] } })
  await assert.rejects(open(), fails('not-held', 'toolServer'))
  assert.ok((await logged()).every(entry => entry.event !== 'turn'))
})

test('each way the account or the service can fail has its own name, and its words stay out', async t => {
  for (const [step, failure] of [[{ fail: 'rate_limit', rejected: true, words: 'You’ve hit your session limit · resets 5pm' }, 'limit'], [{ fail: 'authentication_failed', words: 'Not logged in' }, 'signed-out'],
    [{ fail: 'overloaded' }, 'busy'], [{ fail: 'invalid_request', words: 'Prompt is too long' }, 'too-long'], [{ fail: 'unknown' }, 'failed']] as const) {
    const { open } = await rig(t, [[step]])
    await assert.rejects((await open()).turn('Go', never), (error: unknown) => fails(failure)(error) && !/5pm|logged in|It failed/.test((error as Error).message))
  }
})

test('a rate limit that clears by itself is not a spent allowance', () => {
  const read = (kind: string | null, words: string, status?: 'allowed' | 'rejected') => managerFailureOf(kind, words, status ? { status } : null)
  assert.equal(read('rate_limit', 'Request was throttled'), 'busy')
  assert.equal(read('rate_limit', 'Request was throttled', 'allowed'), 'busy')
  assert.equal(read('rate_limit', 'Request was throttled', 'rejected'), 'limit')
  assert.equal(read('rate_limit', 'You’ve reached your weekly limit'), 'limit')
  assert.equal(read('billing_error', ''), 'limit')
  assert.equal(read(null, 'Invalid API key · Please run /login'), 'signed-out')
})

test('a stop ends the agent and its session, and a call still running is told', async t => {
  let told = false
  const stop = new AbortController()
  const { open } = await rig(t, [[{ call: 'desk_summary' }, { say: 'Done.' }]], { session: {
    call: (_call, signal) => new Promise(resolve => { setTimeout(() => stop.abort(), 5); signal.addEventListener('abort', () => { told = true; resolve({ ok: false, text: '' }) }, { once: true }) }) } })
  const session = await open()
  await assert.rejects(session.turn('Go', stop.signal), fails('stopped'))
  assert.equal(told, true)
  assert.equal(session.ended?.failure, 'stopped')
})

test('an agent that dies mid-answer has failed, and the runtime behind it goes on', async t => {
  const { open, runtime } = await rig(t, [[{ die: true }]])
  await assert.rejects((await open()).turn('Go', never), fails('failed'))
  assert.equal(runtime.health().state, 'ready')
})

test('only a version that can be held offers it, and only through the bridge the desk ships', async t => {
  const now = await rig(t, [[{ say: 'Done.' }]])
  assert.match(now.runtime.info.manager?.how ?? '', /every other step refused/)
  await now.runtime.stopForIdle()
  assert.ok(now.runtime.info.manager, 'and it is still known while it rests')
  for (const options of [{ version: '2.1.300' }, { trusted: false }]) {
    const other = await rig(t, [[{ say: 'Done.' }]], options)
    assert.equal(other.runtime.info.manager, undefined)
    await assert.rejects(other.open(), fails('not-held'))
  }
})
