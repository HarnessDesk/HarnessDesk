import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { reduceSession, type AgentEvent, type Session } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

test('a sign-in refused in the middle of a turn is one sentence, and its retries leave nothing behind', async (t) => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, env: testProcessEnv({ FAKE_CODEX_MODE: 'signedOut' }) })
  await runtime.start()
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'Fix the failing build.' }])
  const deadline = Date.now() + 8_000
  while (!events.some((event) => event.type === 'turn/completed')) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the turn to end')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  const errors = events.flatMap((event) => event.type === 'error' ? [event.error] : [])
  assert.deepEqual(errors.filter((error) => error.retrying).map((error) => error.retry), [1, 2, 3, 4, 5].map((attempt) => ({ attempt, of: 5 })))

  const start: Session = { id: session.id, runtime: runtime.info.id, cwd: '/w', createdAt: 0, updatedAt: 0, status: { type: 'idle' }, itemsLoaded: true, turns: [] } as never
  const shown = events.reduce(reduceSession, start)
  const turn = shown.turns.at(-1)!
  assert.equal(turn.error?.code, 'auth')
  assert.equal(turn.error?.message, 'Codex is signed out.')
  assert.deepEqual(turn.items.filter((item) => item.type === 'error'), [])
  assert.doesNotMatch(JSON.stringify(shown), /401|http:|Reconnecting/)
})

const refusedOn = async (t: TestContext, env: Record<string, string>) => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, env: testProcessEnv({ FAKE_CODEX_MODE: 'signedOut', ...env }) })
  await runtime.start()
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  // The desk reads the account when it connects, and the services with it.
  await runtime.getAccount()
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'Fix the failing build.' }])
  const deadline = Date.now() + 8_000
  for (;;) {
    const ended = events.find((event) => event.type === 'turn/completed')
    if (ended?.type === 'turn/completed') {
      assert.deepEqual((await runtime.readSession(session.id)).turns.at(-1)?.error, ended.turn.error, 'read back, it says the same')
      return ended.turn.error
    }
    if (Date.now() > deadline) throw new Error('timed out waiting for the turn to end')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

test('a 401 from a model service set up with its own key does not sign Codex out', async (t) => {
  const error = await refusedOn(t, { FAKE_CODEX_THREAD_PROVIDER: 'acme', FAKE_CODEX_PROVIDERS: JSON.stringify({ acme: { name: 'Acme', env_key: 'ACME_KEY' } }) })
  assert.equal(error?.code, 'unknown')
  assert.equal(error?.message, 'The model service Acme did not accept its key.')
})

test('a model service that uses the Codex account is signed out with it', async (t) => {
  const error = await refusedOn(t, { FAKE_CODEX_THREAD_PROVIDER: 'proxy', FAKE_CODEX_PROVIDERS: JSON.stringify({ proxy: { name: 'Proxy', requires_openai_auth: true } }) })
  assert.equal(error?.code, 'auth')
  assert.equal(error?.message, 'Codex is signed out.')
})
