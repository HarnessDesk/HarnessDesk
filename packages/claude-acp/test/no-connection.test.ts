import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scratch } from './scratch.js'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { sessionId, setReasonCleaner, type AgentEvent, type Turn } from '@harnessdesk/protocol'

import { isConnectionLost } from '../src/api-retry.js'

/**
 * A network that goes away in the middle of a turn: the real bridge and the
 * real adapter against the fake CLI, which says each retry and then, as Claude
 * Code does, gives up with its own words in the answer's place.
 */

// The desk hands the adapter its cleaner (`server/src/reason-cleaner.ts`); what it takes out is tried there.
setReasonCleaner((words) => words)

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))
const REFUSED = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'
const RAW = /ECONNREFUSED|API Error|Internal error|errorKind|[{}]/

const open = async (t: TestContext, env: Record<string, string> = {}) => {
  const runtime = new AcpRuntime({
    id: 'claude-code', name: 'Claude Code', command: process.execPath, args: [BRIDGE],
    env: {
      HOME: scratch('claude-net-home-'), CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: scratch('claude-net-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-net-state-'), CLAUDECODE: '', ...env,
    },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => { events.push(event) })
  await runtime.start()
  return { runtime, events }
}
const ended = async (events: readonly AgentEvent[], nth = 0): Promise<Turn> => {
  for (let waited = 0; waited < 15_000; waited += 20) {
    const turn = events.filter((event) => event.type === 'turn/completed')[nth]
    if (turn?.type === 'turn/completed') return turn.turn
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Waited too long for the turn to end')
}
const said = (turn: Turn) => turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text] : [])
const retries = (events: readonly AgentEvent[]) => events.flatMap((event) => event.type === 'error' && event.error.retrying ? [event.error.retry] : [])
const retry = (script: object) => [{ type: 'text' as const, text: `retry ${JSON.stringify(script)}` }]
/** A request nothing answered, as Claude Code's retry says it: no status, and no reason. */
const lost = { status: null, error: 'unknown' }
/** Every sentence the desk was given to show in the turn: its answers, its errors and the lines beside them. */
const told = (events: readonly AgentEvent[]) => events.flatMap((event) =>
  event.type === 'error' ? [event.error.message]
    : event.type === 'item/delta' && event.delta.kind === 'assistantText' ? [event.delta.text]
      : event.type === 'turn/completed' ? [event.turn.error?.message ?? '', ...said(event.turn)] : []).join('\n')

test('giving up on a lost connection is one sentence by the agent’s name, and no answer of its own', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ said: 'I read the first file.', refusals: [lost, lost, lost], fails: REFUSED }))
  const turn = await ended(events)
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, {
    message: 'No connection. Claude Code stopped trying.', code: 'network',
    providerReason: 'Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
  })
  assert.deepEqual(said(turn), ['I read the first file.'])
  // Its retry does not say there was no connection, so the line does not either.
  assert.deepEqual(retries(events), [1, 2, 3].map((attempt) => ({ attempt, of: 10 })))
  assert.doesNotMatch(told(events), RAW)
  await session.send([{ type: 'text', text: 'hello again' }])
  assert.equal((await ended(events, 1)).status, 'completed', 'the same conversation takes the next message')
})

test('a connection that comes back ends as any turn does', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ refusals: [lost, lost], text: 'Done after all.' }))
  const turn = await ended(events)
  assert.equal(turn.status, 'completed')
  assert.equal(turn.error ?? null, null)
  assert.deepEqual(said(turn), ['Done after all.'])
})

test('a busy service is not a lost connection', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ refusals: [{ status: 529, error: 'overloaded' }], text: 'Done after all.' }))
  await ended(events)
  assert.deepEqual(retries(events), [{ attempt: 1, of: 10 }])
})

test('a turn it started itself gives up in the same words', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send([{ type: 'text', text: `wake ${JSON.stringify({ rounds: [{ lost: REFUSED, text: 'Still at it.' }] })}` }])
  const turn = await ended(events, 1)
  assert.equal(turn.status, 'failed')
  assert.equal(turn.error?.message, 'No connection. Claude Code stopped trying.')
  assert.equal(turn.error?.code, 'network')
  assert.deepEqual(said(turn), ['Still at it.'])
})

const SID = '7b2c9d4e-1f3a-4b5c-8d6e-0a1b2c3d4e5f'
const usage = { input_tokens: 1, output_tokens: 1 }
const asked = (content: string) => ({ type: 'user', message: { role: 'user', content } })
const answered = (id: string, text: string) => ({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }], usage } })
const failed = (id: string, text: string) => ({ type: 'assistant', isApiErrorMessage: true, error: 'server_error', message: { id, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], usage } })
/** The turns of a stored conversation, opened again: what was asked in each, and what was answered. */
const reread = async (t: TestContext, entries: readonly object[]) => {
  const config = scratch('claude-net-config-'), cwd = scratch('claude-net-')
  const path = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${SID}.jsonl`)
  mkdirSync(join(path, '..'), { recursive: true })
  let parentUuid: string | null = null
  writeFileSync(path, entries.map((entry, index) => {
    const uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
    const line = JSON.stringify({ parentUuid, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.334', uuid, timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(), ...entry })
    parentUuid = uuid
    return line
  }).join('\n') + '\n')
  const { runtime } = await open(t, { CLAUDE_CONFIG_DIR: config })
  const live = await runtime.resumeSession(sessionId(SID), { cwd })
  const read = await runtime.readSession(live.id)
  return read.turns.map((turn) => [
    turn.items.flatMap((item) => item.type === 'userMessage' ? item.content.flatMap((part) => part.type === 'text' ? [part.text] : []) : []).join(' + '),
    ...said(turn),
  ])
}
const LINE = 'No connection. Claude Code stopped trying.'

test('read back after a restart, the desk’s sentence stands where its error stood', async (t) => {
  assert.deepEqual(await reread(t, [asked('fix the build'), answered('m1', 'I read the first file.'), failed('m2', REFUSED)]),
    [['fix the build', 'I read the first file.', LINE]])
})

test('a turn that gave up before it said anything is still a turn of its own', async (t) => {
  assert.deepEqual(await reread(t, [asked('fix the build'), failed('m1', REFUSED), asked('try the tests'), answered('m2', 'They pass.')]),
    [['fix the build', LINE], ['try the tests', 'They pass.']])
})

test('an answer that quotes the error’s words stays the answer, wherever it stands', async (t) => {
  assert.deepEqual(await reread(t, [asked('what does it say'), answered('m1', REFUSED), asked('now do it'), failed('m2', REFUSED), asked('what did you say'), answered('m3', REFUSED)]),
    [['what does it say', REFUSED], ['now do it', LINE], ['what did you say', REFUSED]])
})

const SLOW = 'API Error: Request timed out (waited 30s, then 60s on the retry)'
const CERT = 'API Error: Unable to connect to API: SSL certificate has expired'

for (const [name, words, category] of [
  ['whose answer never started', SLOW, 'no_response'],
  ['that ran past its time', 'Request timed out. If the API is slow to answer, set API_TIMEOUT_MS above 600000.', 'request_timeout'],
] as const) test(`a slow service ${name} is said once, in plain words`, async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ said: 'I read the first file.', refusals: [{ ...lost, slow: true }], fails: words, category }))
  const turn = await ended(events)
  assert.deepEqual(retries(events), [{ attempt: 1, of: 10 }])
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, { message: 'No answer in time. Claude Code stopped trying.', code: 'network', providerReason: words.replace('API Error: ', '') })
  assert.deepEqual(said(turn), ['I read the first file.'])
  assert.doesNotMatch(told(events), /API Error|Internal error|errorKind|[{}]/)
})

test('a certificate it will not accept is said once, in Claude Code’s own words and nothing around them', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ refusals: [lost], fails: CERT }))
  const turn = await ended(events)
  assert.equal(turn.error?.message, 'Unable to connect to API: SSL certificate has expired')
  assert.deepEqual(said(turn), [])
  assert.doesNotMatch(told(events), /API Error|Internal error|errorKind|[{}]/)
})

test('read back after a restart, a slow turn has the desk’s sentence where the error stood', async (t) => {
  const slow = { ...failed('m1', SLOW), apiError: 'no_response' }
  assert.deepEqual(await reread(t, [asked('fix the build'), slow, asked('try the tests'), answered('m2', 'They pass.')]),
    [['fix the build', 'No answer in time. Claude Code stopped trying.'], ['try the tests', 'They pass.']])
})

for (const [name, script] of [
  ['a turn you asked for', (words: object) => `retry ${JSON.stringify({ refusals: [lost], dies: true, ...words })}`],
  ['a turn it started itself', (words: object) => `wake ${JSON.stringify({ rounds: [{ dies: true, text: 'Still at it.', ...('fails' in words ? { lost: words.fails } : {}) }] })}`],
] as const) test(`Claude Code dying right after it wrote that line is said as its dying, in ${name}`, async (t) => {
  const own = name === 'a turn it started itself'
  const dies = async (words: object) => {
    const { runtime, events } = await open(t)
    const session = await runtime.createSession({ cwd: scratch('claude-net-') })
    await session.send([{ type: 'text', text: script(words) }])
    const turn = await ended(events, own ? 1 : 0)
    return { message: turn.error?.message, said: said(turn) }
  }
  const before = await dies({}), after = await dies({ fails: REFUSED })
  assert.deepEqual(after, before)
  assert.doesNotMatch(JSON.stringify(after), /stopped trying|API Error/)
})

test('a proxy’s reason is one press away', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-net-') })
  await session.send(retry({ refusals: [lost], fails: 'API Error: Couldn’t connect through your proxy (ERR_PROXY_TUNNEL) — the proxy refused the tunnel: check http://proxy.acme.dev:8080' }))
  const turn = await ended(events)
  assert.equal(turn.error?.message, 'No connection. Claude Code stopped trying.')
  assert.equal(turn.error?.providerReason, 'Couldn’t connect through your proxy (ERR_PROXY_TUNNEL) — the proxy refused the tunnel: check http://proxy.acme.dev:8080')
})

test('which of Claude Code’s errors are a lost connection', () => {
  for (const words of [
    REFUSED,
    'API Error: Connection dropped (ECONNRESET)',
    'API Error: Can’t reach the API server — check your internet or DNS (ENOTFOUND)',
    "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)",
    'API Error: No internet route — check your connection or VPN (ENETUNREACH)',
    'API Error: Unable to connect to API. Check your internet connection',
    'API Error: Connection lost mid-response. The response above may be incomplete.',
  ]) assert.equal(isConnectionLost(words), true, words)
  // Each of these has a remedy of its own that its words give.
  for (const words of [
    'API Error: 500 Internal server error',
    'API Error: Request timed out. If the API is slow to answer, or a proxy or gateway holds responses, set API_TIMEOUT_MS above 600000.',
    'API Error: Unable to connect to API: SSL certificate has expired',
    'API Error: Unable to connect to API: sign in to network or proxy. The request was redirected (RedirectRefused)',
    'API Error: Server error mid-response. The response above may be incomplete.',
    'Connection refused is what the test expects.',
  ]) assert.equal(isConnectionLost(words), false, words)
})
