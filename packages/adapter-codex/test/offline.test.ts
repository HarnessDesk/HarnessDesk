import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { reduceSession, setReasonCleaner, type AgentEvent, type Session, type SessionOptions } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { mapTurnError } from '../src/mapping/errors.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

// The desk hands the adapters its cleaner (`server/src/reason-cleaner.ts`); what it takes out is tried there.
setReasonCleaner((words) => words)

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))
const RAW = /Reconnecting|error sending request|http:|stream disconnected|Falling back/

const play = async (t: TestContext, env: Record<string, string> = {}, options: Partial<SessionOptions> = {}) => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, env: testProcessEnv({ FAKE_CODEX_MODE: 'offline', ...env }) })
  await runtime.start()
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  // The desk reads the account when it connects, and the services with it.
  await runtime.getAccount()
  const session = await runtime.createSession({ cwd: '/w', ...options })
  await session.send([{ type: 'text', text: 'Fix the failing build.' }])
  const deadline = Date.now() + 8_000
  while (!events.some((event) => event.type === 'turn/completed')) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the turn to end')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  const start: Session = { id: session.id, runtime: runtime.info.id, cwd: '/w', createdAt: 0, updatedAt: 0, status: { type: 'idle' }, itemsLoaded: true, turns: [] } as never
  const retries = events.flatMap((event) => event.type === 'error' && event.error.retrying ? [event.error.retry] : [])
  const shown = events.reduce(reduceSession, start)
  // The fake says which tools it was handed as a warning of its own, which is no part of this.
  const items = shown.turns.at(-1)!.items.filter((item) => !(item.type === 'notice' && item.text.startsWith('TOOLS_DECLARED')))
  return { retries, shown, events, items: items.map((item) => item.type) }
}

test('a network that comes back leaves nothing under the answer', async (t) => {
  const { retries, shown, items } = await play(t)
  assert.deepEqual(retries, [{ attempt: 1, of: 5, offline: true }, { offline: true }])
  const turn = shown.turns.at(-1)!
  assert.equal(turn.status, 'completed')
  assert.deepEqual(items, ['userMessage', 'assistantMessage'])
  assert.doesNotMatch(JSON.stringify(shown), RAW)
})

test('giving up on a lost connection is one sentence by the agent’s name', async (t) => {
  const { shown, items } = await play(t, { FAKE_CODEX_OFFLINE: 'gaveUp' })
  const turn = shown.turns.at(-1)!
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, {
    message: 'No connection. Codex stopped trying.', code: 'network', retrying: false, details: null,
    providerReason: 'stream disconnected before completion: error sending request for url (http://127.0.0.1:9/v1/responses)',
  })
  assert.deepEqual(items, ['userMessage'])
  // The reason is kept to be asked for, and is nowhere in what is shown unasked.
  assert.doesNotMatch(JSON.stringify(shown, (key, value: unknown) => key === 'providerReason' ? undefined : value), RAW)
})

const TOKEN = 'ab12'.repeat(12)
const GATEWAY = `http://127.0.0.1:52011/t/${TOKEN}`
const ROUTE = { id: 'acme', name: 'Acme', endpoint: GATEWAY, wireProtocol: 'responses', token: TOKEN }
/** The desk's gateway, by any of its parts. */
const OWN = new RegExp(`52011|/t/|${TOKEN}`)

test('a service the person set up is named, and the reason says which port answered nothing', async (t) => {
  const { shown } = await play(t, { FAKE_CODEX_OFFLINE: 'gateway', FAKE_CODEX_THREAD_PROVIDER: 'harnessdesk_route' }, { route: ROUTE })
  const error = shown.turns.at(-1)!.error
  assert.equal(error?.message, 'No connection to the model service Acme. Codex stopped trying.')
  assert.equal(error?.code, 'network')
  assert.equal(error?.providerReason, 'unexpected status 502 Bad Gateway: gateway: connect ECONNREFUSED ::1:1234, connect ECONNREFUSED 127.0.0.1:1234')
  assert.doesNotMatch(JSON.stringify(shown), OWN)
})

for (const [name, env, options] of [
  ['a routed chat', { FAKE_CODEX_THREAD_PROVIDER: 'harnessdesk_route' }, { route: ROUTE }],
  ['a gateway account', { FAKE_CODEX_THREAD_PROVIDER: 'harnessdesk_gateway', FAKE_CODEX_PROVIDERS: JSON.stringify({ harnessdesk_gateway: { name: 'Acme', base_url: GATEWAY } }) }, {}],
] as const) test(`whatever the gateway answers, its address and token are never shown, in ${name}`, async (t) => {
  const { shown, events } = await play(t, { FAKE_CODEX_OFFLINE: 'answered', ...env }, options)
  assert.match(shown.turns.at(-1)!.error!.message, /the service fell over/)
  assert.doesNotMatch(JSON.stringify([shown, events]), OWN)
})

test('a service of the person’s own in Codex’s configuration is named too', async (t) => {
  const { shown } = await play(t, { FAKE_CODEX_OFFLINE: 'gaveUp', FAKE_CODEX_THREAD_PROVIDER: 'acme', FAKE_CODEX_PROVIDERS: JSON.stringify({ acme: { name: 'Acme', env_key: 'ACME_KEY' } }) })
  assert.equal(shown.turns.at(-1)!.error?.message, 'No connection to the model service Acme. Codex stopped trying.')
})

test('a proxy’s reason is kept to be asked for', async (t) => {
  const { shown } = await play(t, { FAKE_CODEX_OFFLINE: 'proxy' })
  assert.match(shown.turns.at(-1)!.error!.providerReason!, /proxy authentication required/)
})

test('only a request that got no answer is a lost connection', () => {
  const stream = (status: number | null, additionalDetails: string, message = 'Reconnecting... 1/5') =>
    mapTurnError({ message, additionalDetails, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: status } } }, true).retry?.offline ?? false
  assert.equal(stream(null, 'stream disconnected before completion: IO error: Connection refused (os error 61)'), true)
  assert.equal(stream(null, 'stream disconnected before completion: failed to lookup address information'), true)
  assert.equal(stream(null, 'stream disconnected before completion: The server had an error while processing your request.'), false)
  assert.equal(stream(503, 'unexpected status 503 Service Unavailable: error sending request'), false)
  assert.equal(mapTurnError({ message: 'Connection failed: error sending request for url (http://127.0.0.1:9/v1)', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } } }).message, 'No connection. Codex stopped trying.')
  assert.equal(mapTurnError({ message: 'exceeded retry limit, last status: 429 Too Many Requests', codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }).message, 'exceeded retry limit, last status: 429 Too Many Requests')
})
