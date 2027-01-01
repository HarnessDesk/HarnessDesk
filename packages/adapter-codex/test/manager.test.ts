import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ManagerError, sessionId, type ManagerCall, type ManagerFailure, type ManagerSession, type ManagerSessionOptions } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { MANAGER_OVERRIDES } from '../src/manager.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))
type Step = Record<string, unknown>
interface Logged { readonly event: string; readonly params?: Record<string, unknown>; readonly argv?: readonly string[]; readonly env?: readonly string[]; readonly text?: string; readonly result?: { readonly contentItems: readonly { readonly text: string }[]; readonly success: boolean } | null; readonly error?: unknown }

const TOOLS = [
  { name: 'desk_summary', description: 'What is on the desk.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'chat_start', description: 'Start a chat.', inputSchema: { type: 'object', properties: { task: { type: 'string' } }, additionalProperties: false } },
]

/** A runtime over the scripted agent, one manager session on it, and what the agent was told. */
const rig = async (t: TestContext, turns: readonly (readonly Step[])[], options: { readonly start?: Record<string, unknown>; readonly env?: Record<string, string>; readonly session?: Partial<ManagerSessionOptions>; readonly version?: string; readonly baseEnv?: Readonly<Record<string, string | undefined>>; readonly codexHome?: string } = {}) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-manager-')), script = join(home, 'script.json'), log = join(home, 'log.jsonl')
  await writeFile(script, JSON.stringify({ turns, ...(options.start ? { start: options.start } : {}) }))
  const version = options.version ?? '0.167.0'
  const lines: string[] = [], note = (text: string, details?: unknown) => { lines.push(`${text} ${JSON.stringify(details ?? null)}`) }
  const runtime = new CodexRuntime({ logger: { debug: note, info: note, warn: note, error: note }, ...(options.codexHome ? { codexHome: options.codexHome } : {}), binaryPath: FAKE, clientName: 'harnessdesk-test',
    discovery: { env: { ...process.env, FAKE_CODEX_VERSION: version } },
    ...(options.baseEnv ? { baseEnv: () => options.baseEnv! } : {}), env: testProcessEnv({ FAKE_CODEX_VERSION: version, FAKE_CODEX_MANAGER: script, FAKE_CODEX_MANAGER_LOG: log, ...options.env }) })
  t.after(async () => { await runtime.dispose(); await rm(home, { recursive: true, force: true }) })
  await runtime.start()
  const calls: ManagerCall[] = []
  const open = (): Promise<ManagerSession> => runtime.openManager({ instructions: 'You manage the desk.', cwd: home, tools: TOOLS,
    call: async call => { calls.push(call); return { ok: true, text: `ran ${call.tool}` } }, ...options.session })
  const logged = async (): Promise<Logged[]> => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Logged)
  return { runtime, open, calls, logged, lines }
}
const never = new AbortController().signal
const fails = (failure: ManagerFailure, what?: string) => (error: unknown): boolean => {
  assert.ok(error instanceof ManagerError, String(error))
  assert.equal(error.failure, failure)
  if (what !== undefined) assert.equal(error.what, what)
  return true
}

test('a manager session is opened with nothing but the desk’s tools, and nothing it could reach', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Nothing is waiting.' }]], { env: { FAKE_CODEX_NATIVE_SERVERS: '["mail","files.local"]' } })
  const session = await open()
  assert.deepEqual(await session.turn('What is waiting?', never), { text: 'Nothing is waiting.' })
  const [thread] = await logged()
  const params = thread!.params!
  assert.deepEqual(params['environments'], [])
  assert.equal(params['ephemeral'], true)
  assert.equal(params['sandbox'], 'read-only')
  assert.equal(params['approvalPolicy'], 'untrusted')
  assert.equal(params['approvalsReviewer'], 'user')
  assert.equal(params['developerInstructions'], 'You manage the desk.')
  const config = params['config'] as { readonly mcp_servers: Record<string, { readonly enabled: boolean }> }
  assert.deepEqual(Object.entries(config.mcp_servers).map(([name, server]) => [name, server.enabled]), [['mail', false], ['files.local', false]])
  const [namespace, ...others] = params['dynamicTools'] as readonly { readonly tools: readonly { readonly name: string }[] }[]
  assert.equal(others.length, 0)
  assert.deepEqual(namespace!.tools.map(tool => tool.name), ['desk_summary', 'chat_start'])
  // Every switch reaches the process itself, whatever the person's own configuration says.
  for (const override of MANAGER_OVERRIDES) assert.ok(thread!.argv!.some((word, at) => word === override && thread!.argv![at - 1] === '-c'), override)
})

test('one that is only asked something is handed no tools at all, on the model it was told', async t => {
  const { open, logged } = await rig(t, [[{ say: 'Checkout rounding' }]], { session: { tools: [], model: 'gpt-small' } })
  const session = await open()
  assert.deepEqual(await session.turn('Name this.', never), { text: 'Checkout rounding' })
  const params = (await logged())[0]!.params!
  assert.equal('dynamicTools' in params, false, 'a group with nothing in it is not a tool')
  assert.equal(params['model'], 'gpt-small')
  assert.deepEqual(params['environments'], [])
})

test('a tool call waits for the desk’s answer, and only the words after the last one are the reply', async t => {
  const { open, calls, logged } = await rig(t, [[{ comment: 'Looking.' }, { say: 'Not yet the answer.' }, { call: 'desk_summary' },
    { calls: [{ call: 'chat_start', input: { task: 'a' } }, { call: 'chat_start', input: { task: 'b' } }] }, { comment: 'Nearly.' }, { say: 'Two chats started.' }, { tokens: [900, 600, 40] }]])
  const session = await open()
  assert.deepEqual(await session.turn('Go', never), { text: 'Two chats started.' })
  assert.deepEqual(calls.map(call => [call.tool, call.input]), [['desk_summary', {}], ['chat_start', { task: 'a' }], ['chat_start', { task: 'b' }]])
  assert.equal(new Set(calls.map(call => call.id)).size, 3)
  assert.deepEqual((await logged()).filter(entry => entry.event === 'answer').map(entry => entry.result?.contentItems[0]?.text), ['ran desk_summary', 'ran chat_start', 'ran chat_start'])
  assert.deepEqual(session.usage(), { inputTokens: 300, cachedInputTokens: 600, outputTokens: 40 })
})

test('one session answers turn after turn', async t => {
  const { open, logged } = await rig(t, [[{ say: 'One.' }], [{ say: 'Two.' }]])
  const session = await open()
  assert.equal((await session.turn('first', never)).text, 'One.')
  assert.equal((await session.turn('second', never)).text, 'Two.')
  assert.deepEqual((await logged()).filter(entry => entry.event === 'turn').map(entry => entry.text), ['first', 'second'])
})

for (const [what, item] of [
  ['commandExecution', { type: 'commandExecution', id: 'x', command: 'ls', cwd: '/', processId: null, source: 'agent', status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null }],
  ['fileChange', { type: 'fileChange', id: 'x', changes: [], status: 'inProgress' }],
  ['webSearch', { type: 'webSearch', id: 'x', query: 'q', action: null, results: null }],
  ['mcpToolCall', { type: 'mcpToolCall', id: 'x', server: 'mail', tool: 'send', status: 'inProgress', arguments: {}, result: null, error: null, durationMs: null }],
  ['dynamicToolCall', { type: 'dynamicToolCall', id: 'x', namespace: 'hd_git', tool: 'push', arguments: {}, status: 'inProgress', contentItems: null, success: null, durationMs: null }],
  ['somethingNew', { type: 'somethingNew', id: 'x' }],
] as const) test(`${what} ends the session, and it is never used again`, async t => {
  const { open } = await rig(t, [[{ item }, { say: 'Done.' }]])
  const session = await open()
  await assert.rejects(session.turn('Go', never), fails('breach', what))
  assert.equal(session.ended?.failure, 'breach')
  await assert.rejects(session.turn('Again', never), fails('breach', what))
})

test('a wait does nothing, so the agent goes on after it', async t => {
  // Seen with Codex 0.173, whose wait is on by default: the Lead stopped for good while it waited for a chat it had started.
  const { open } = await rig(t, [[{ item: { type: 'sleep', id: 'x', durationMs: 5000 } }, { say: 'Done.' }]])
  const session = await open()
  assert.equal((await session.turn('Go', never)).text, 'Done.')
  assert.ok(!session.ended)
  assert.ok(MANAGER_OVERRIDES.includes('features.sleep_tool=false'))
  // Switched off once with the wait, on a real Codex: the model then reached none of the desk's tools and said its access was off.
  assert.ok(!MANAGER_OVERRIDES.some(override => override.includes('code_mode_host')))
})

test('an approval it asks for is refused, and ends the session', async t => {
  const { open } = await rig(t, [[{ ask: 'item/commandExecution/requestApproval' }, { say: 'Done.' }]])
  await assert.rejects((await open()).turn('Go', never), fails('breach', 'commandExecution'))
})

test('a question it asks some other way is refused, and the turn goes on', async t => {
  const { open, logged } = await rig(t, [[{ ask: 'item/tool/requestUserInput' }, { say: 'I will ask in words.' }]])
  assert.equal((await (await open()).turn('Go', never)).text, 'I will ask in words.')
  assert.ok((await logged()).some(entry => entry.event === 'answer' && entry.error))
})

test('a tool server that starts beside it ends the session, and one that is only stopped does not', async t => {
  const started = (status: string) => ({ notice: { method: 'mcpServer/startupStatus/updated', params: { threadId: null, name: 'mail', status, error: null, failureReason: null } } })
  for (const status of ['starting', 'ready']) {
    const { open } = await rig(t, [[started(status), { say: 'Done.' }]])
    await assert.rejects((await open()).turn('Go', never), fails('not-held', 'toolServer'))
  }
  const { open } = await rig(t, [[started('cancelled'), { say: 'Done.' }]])
  assert.equal((await (await open()).turn('Go', never)).text, 'Done.')
})

test('a sub-agent, or an environment given back to it, ends the session', async t => {
  for (const [what, notice] of [['subagent', { method: 'thread/started', params: { thread: { id: 'child', parentThreadId: 'parent' } } }],
    ['environment', { method: 'thread/settings/updated', params: { threadId: 'x', threadSettings: { environments: [{ environmentId: 'local', cwd: '/', runtimeWorkspaceRoots: [] }], sandboxPolicy: { type: 'readOnly' } } } }]] as const) {
    const { open } = await rig(t, [[{ notice }, { say: 'Done.' }]])
    await assert.rejects((await open()).turn('Go', never), fails('breach', what))
  }
})

test('nothing is sent to an agent that does not confirm its limits', async t => {
  for (const [what, start] of [['sandbox', { sandbox: { type: 'dangerFullAccess' } }], ['network', { sandbox: { type: 'readOnly', networkAccess: true } }],
    ['approvals', { approvalPolicy: 'never' }], ['reviewer', { approvalsReviewer: 'auto_review' }],
    // An answer that leaves one out has not confirmed it.
    ['approvals', { approvalPolicy: 'on-request' }], ['approvals', { approvalPolicy: null }], ['network', { sandbox: { type: 'readOnly' } }], ['instructions', { instructionSources: ['/work/shop/AGENTS.md'] }], ['instructions', { instructionSources: null }]] as const) {
    const { open, logged } = await rig(t, [[{ say: 'Done.' }]], { start })
    await assert.rejects(open(), fails('not-held', what))
    assert.deepEqual((await logged()).map(entry => entry.event), ['thread'])
  }
})

test('what the person wrote for the agent everywhere may be read; nothing else of theirs', async t => {
  const codexHome = await mkdtemp(join(tmpdir(), 'hd-manager-home-'))
  t.after(() => rm(codexHome, { recursive: true, force: true }))
  const { open } = await rig(t, [[{ say: 'Done.' }]], { codexHome, start: { instructionSources: [join(codexHome, 'AGENTS.md')] } })
  assert.equal((await (await open()).turn('Go', never)).text, 'Done.')
  // The one Codex reads in its place counts as it; a file that only looks like it does not.
  const instead = await rig(t, [[{ say: 'Done.' }]], { codexHome, start: { instructionSources: [join(codexHome, 'AGENTS.override.md')] } })
  assert.equal((await (await instead.open()).turn('Go', never)).text, 'Done.')
  const below = await rig(t, [[{ say: 'Done.' }]], { codexHome, start: { instructionSources: [join(codexHome, 'memories', 'AGENTS.md')] } })
  await assert.rejects(below.open(), fails('not-held', 'instructions'))
})

test('a folder of the agent’s own that is a link is the folder it points to', async t => {
  const real = await realpath(await mkdtemp(join(tmpdir(), 'hd-manager-home-'))), codexHome = `${real}-link`
  t.after(async () => { await rm(codexHome, { force: true }); await rm(real, { recursive: true, force: true }) })
  await symlink(real, codexHome)
  for (const folder of [real, codexHome]) {
    const { open } = await rig(t, [[{ say: 'Done.' }]], { codexHome, start: { instructionSources: [join(folder, 'AGENTS.md')] } })
    assert.equal((await (await open()).turn('Go', never)).text, 'Done.')
  }
})

test('limits loosened later, or a hook that runs, end the session', async t => {
  const settings = (over: object) => ({ method: 'thread/settings/updated', params: { threadId: '$', threadSettings: { environments: [], sandboxPolicy: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'untrusted', approvalsReviewer: 'user', ...over } } })
  // An environment Codex does not say is not one that is none.
  for (const [what, notice] of [['environment', settings({ environments: null })], ['environment', settings({ environments: undefined })], ['network', settings({ sandboxPolicy: { type: 'readOnly', networkAccess: true } })], ['approvals', settings({ approvalPolicy: 'never' })], ['hook', { method: 'hook/started', params: { threadId: '$', turnId: null, run: { id: 'x' } } }]] as const) {
    const { open } = await rig(t, [[{ notice }, { say: 'Done.' }]])
    await assert.rejects((await open()).turn('Go', never), fails('breach', what))
  }
  const { open } = await rig(t, [[{ notice: settings({}) }, { say: 'Done.' }]])
  assert.equal((await (await open()).turn('Go', never)).text, 'Done.')
})

test('what it still says of an earlier turn is not the answer to this one', async t => {
  const late = { type: 'agentMessage', id: 'late', text: 'Old words.', phase: 'final_answer', memoryCitation: null, moderation: null, delivery: null, questions: null }
  const { open } = await rig(t, [[{ say: 'One.' }], [{ notice: { method: 'item/completed', params: { threadId: '$', turnId: 'turn-manager-1', item: late } } },
    { notice: { method: 'turn/completed', params: { threadId: '$', turn: { id: 'turn-manager-1', items: [], itemsView: 'full', status: 'completed', error: null } } } }, { say: 'Two.' }]])
  const session = await open()
  await session.turn('first', never)
  assert.deepEqual(await session.turn('second', never), { text: 'Two.' })
})

test('nothing said of another thread is taken for this turn', async t => {
  const words = { type: 'agentMessage', id: 'other', text: 'Not yours.', phase: 'final_answer', memoryCitation: null, moderation: null, delivery: null, questions: null }
  const turn = { id: 'turn-other', items: [], itemsView: 'full', status: 'completed', error: null }
  const { open } = await rig(t, [[{ notice: { method: 'item/completed', params: { threadId: 'another', turnId: 'turn-other', item: words } } }, { notice: { method: 'turn/completed', params: { threadId: 'another', turn } } }, { say: 'Mine.' }]])
  assert.deepEqual(await (await open()).turn('Go', never), { text: 'Mine.' })
  // On its own thread, but not the turn Codex says was started: nobody knows whose answer it is.
  const mixed = await rig(t, [[{ notice: { method: 'item/completed', params: { threadId: '$', turnId: 'turn-other', item: words } } }, { wait: 200 }, { say: 'Mine.' }]])
  await assert.rejects((await mixed.open()).turn('Go', never), fails('failed'))
  // The same when that other turn had ended before Codex said which one it started, or said that it started none.
  const early = [{ method: 'item/completed', params: { threadId: '$', turnId: 'turn-other', item: words } }, { method: 'turn/completed', params: { threadId: '$', turn } }]
  for (const steps of [[{ early }, { say: 'Mine.' }], [{ early, refuse: 'Not now.' }]]) {
    const session = await (await rig(t, [steps])).open()
    await assert.rejects(session.turn('Go', never), fails('failed'))
    assert.equal(session.ended?.failure, 'failed')
  }
  // A start that was only refused leaves the session as it was.
  const refused = await (await rig(t, [[{ refuse: 'Not now.' }], [{ say: 'Mine.' }]])).open()
  await assert.rejects(refused.turn('Go', never), fails('failed'))
  assert.deepEqual([refused.ended, await refused.turn('Go on', never)], [null, { text: 'Mine.' }])
})

test('it is started without a key, and none of its own output is logged', async t => {
  const { open, logged, lines } = await rig(t, [[{ raw: 'jane@example.com said hello' }, { say: 'Done.' }]], { env: { OPENAI_API_KEY: 'x', CODEX_ACCESS_TOKEN: 'x', OPENAI_BASE_URL: 'http://127.0.0.1:1', SOME_TOKEN: 'x', PLAIN: 'kept' } })
  await (await open()).turn('Go', never)
  const names = (await logged())[0]!.env!
  assert.deepEqual(names.filter(name => /^(?:OPENAI_|CODEX_ACCESS|SOME_TOKEN|PLAIN)/.test(name)), ['PLAIN'])
  assert.doesNotMatch(lines.join('\n'), /jane@/)
  // Of the person's own shell only what any program needs reaches it, whatever the rest is called.
  const shell = await rig(t, [[{ say: 'Done.' }]], { baseEnv: { ...process.env, CODEX_HOME: '/tmp/none', CODEX_ACCESS_TOKEN: 'x', AZURE_OPENAI_ENDPOINT: 'x', MY_GATEWAY: 'x', GIT_CONFIG_GLOBAL: '/x', LC_CTYPE: 'C', https_proxy: 'http://127.0.0.1:1' } })
  await (await shell.open()).turn('Go', never)
  assert.deepEqual((await shell.logged())[0]!.env!.filter(name => /^(?:CODEX_|AZURE_|MY_|GIT_|LC_CTYPE|https_proxy)/.test(name) && name !== 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE').sort(), ['CODEX_HOME', 'LC_CTYPE', 'https_proxy'])
})

test('each way the account or the service can fail has its own name', async t => {
  for (const [cause, failure] of [['usageLimitExceeded', 'limit'], ['unauthorized', 'signed-out'], ['serverOverloaded', 'busy'], ['contextWindowExceeded', 'too-long'], ['badRequest', 'failed']] as const) {
    const { open } = await rig(t, [[{ fail: cause }]])
    await assert.rejects((await open()).turn('Go', never), fails(failure))
  }
  const keyed = await rig(t, [[{ fail: 'unauthorized' }]], { start: { modelProvider: 'acme' } })
  await assert.rejects((await keyed.open()).turn('Go', never), fails('failed'), 'a service with a key of its own is not the account')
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

test('a version that cannot be held does not offer it, and one that can does', async t => {
  const old = await rig(t, [[{ say: 'Done.' }]], { version: '0.149.0' })
  assert.equal(old.runtime.info.manager, undefined)
  await assert.rejects(old.open(), fails('not-held'))
  const now = await rig(t, [[{ say: 'Done.' }]])
})

test('a question is on the chat’s own account only when nothing but the sign-in could answer for it', async t => {
  const home = await mkdtemp(join(tmpdir(), 'hd-manager-account-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const shares = async (options: Parameters<typeof rig>[2] = {}, cwd: string | null = home) => {
    const { runtime } = await rig(t, [], { codexHome: home, ...options })
    const chat = await runtime.createSession({ cwd: home })
    return runtime.managerSharesAccount({ id: chat.id, cwd })
  }
  assert.equal(await shares(), true)
  assert.equal(await shares({ env: { OPENAI_API_KEY: 'key-1' } }), true, 'a chat signed in with ChatGPT does not use it')
  assert.equal(await shares({ env: { CODEX_ACCESS_TOKEN: 'token-1' } }), false)
  assert.equal(await shares({ env: { CODEX_API_KEY: 'key-1' } }), false)
  assert.equal(await shares({ env: { FAKE_CODEX_ACCOUNT: 'signedOut' } }), false)
  assert.equal(await shares({ env: { FAKE_CODEX_ACCOUNT: 'apiKey' } }), false, 'a key is money, whoever it belongs to')
  assert.equal(await shares({ env: { OPENAI_BASE_URL: 'https://proxy.example.com' } }), false)
  const { runtime } = await rig(t, [], { codexHome: home })
  assert.equal(await runtime.managerSharesAccount({ id: sessionId('nobody-opened'), cwd: home }), false)
})

test('a manager session that must be on the agent’s own account ends before a word when it is on another', async t => {
  const same = await rig(t, [[{ say: 'A name' }]], { session: { sameAccount: true } })
  assert.deepEqual(await (await same.open()).turn('Name it', never), { text: 'A name' })
  const other = await rig(t, [[{ say: 'A name' }]], { session: { sameAccount: true }, env: { FAKE_CODEX_MANAGER_EMAIL: 'other@example.com' } })
  await assert.rejects(other.open(), fails('not-held', 'account'))
})

test('how hard the agent should think goes with the words', async t => {
  const low = await rig(t, [[{ say: 'A name' }]], { session: { effort: 'low' } })
  await (await low.open()).turn('Name it', never)
  assert.equal((await low.logged()).find(one => one.event === 'turn')?.params?.['effort'], 'low')
})
