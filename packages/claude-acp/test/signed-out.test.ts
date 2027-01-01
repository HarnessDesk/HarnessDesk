import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scratch } from './scratch.js'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, Turn } from '@harnessdesk/protocol'

import { SignInRefusals } from '../src/api-retry.js'

/**
 * A model service that refuses the sign-in, or is busy, in the middle of a
 * turn: the real bridge and the real adapter against the fake CLI, which goes
 * on asking until it is told to stop.
 */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))

const open = async (t: TestContext) => {
  const runtime = new AcpRuntime({
    id: 'claude-code', name: 'Claude Code', command: process.execPath, args: [BRIDGE],
    env: {
      HOME: scratch('claude-out-home-'), CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: scratch('claude-out-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-out-state-'), CLAUDECODE: '',
    },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => { events.push(event) })
  await runtime.start()
  return { events, session: await runtime.createSession({ cwd: scratch('claude-out-') }) }
}
const ended = async (events: readonly AgentEvent[], nth = 0): Promise<Turn> => {
  for (let waited = 0; waited < 8_000; waited += 20) {
    const turn = events.filter((event) => event.type === 'turn/completed')[nth]
    if (turn?.type === 'turn/completed') return turn.turn
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Waited too long for the turn to end')
}
const said = (turn: Turn) => turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text] : [])
const retries = (events: readonly AgentEvent[]) => events.flatMap((event) => event.type === 'error' && event.error.retrying ? [event.error.retry] : [])
const retry = (script: object) => [{ type: 'text' as const, text: `retry ${JSON.stringify(script)}` }]

test('a refused sign-in ends the turn as signed out and keeps what was said', async (t) => {
  const { session, events } = await open(t)
  await session.send(retry({ said: 'I read the first file.', refusals: [{ status: 401 }, { status: 401 }] }))
  const turn = await ended(events)
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, { message: 'Claude Code is signed out.', code: 'auth' })
  assert.deepEqual(said(turn), ['I read the first file.'])
  await session.send([{ type: 'text', text: 'hello again' }])
  assert.equal((await ended(events, 1)).status, 'completed', 'the same conversation takes the next message')
})

const forbidden = [{ status: 403 }, { status: 403 }, { status: 403 }]

test('a 403 keeps its retries and ends with its own reason', async (t) => {
  const { session, events } = await open(t)
  const reason = 'Failed to authenticate. API Error: 403 Request not allowed from this network.'
  await session.send(retry({ refusals: forbidden, fails: reason }))
  const turn = await ended(events)
  assert.equal(retries(events).length, 3)
  assert.equal(turn.status, 'failed')
  assert.notEqual(turn.error?.code, 'auth')
  assert.match(turn.error?.message ?? '', /Request not allowed from this network/)
})

test('a 403 that Claude Code itself puts down to the sign-in is told as signed out, at its own end', async (t) => {
  const { session, events } = await open(t)
  await session.send(retry({ refusals: forbidden, fails: 'OAuth token revoked · Please run /login' }))
  const turn = await ended(events)
  assert.equal(retries(events).length, 3)
  assert.deepEqual(turn.error, { message: 'Claude Code is signed out.', code: 'auth' })
})

test('a retry that can help is left alone, and each one is told', async (t) => {
  const { session, events } = await open(t)
  await session.send(retry({ refusals: [{ status: 529, error: 'overloaded' }, { status: null, error: 'unknown' }, { status: 429, error: 'rate_limit' }], text: 'Done after all.' }))
  const turn = await ended(events)
  assert.equal(turn.status, 'completed')
  assert.deepEqual(said(turn), ['Done after all.'])
  assert.deepEqual(retries(events), [{ attempt: 1, of: 10 }, { attempt: 2, of: 10 }, { attempt: 3, of: 10 }])
})

test('one refused request that Claude Code gets past, with a sign-in it renewed, ends nothing', async (t) => {
  const { session, events } = await open(t)
  await session.send(retry({ refusals: [{ status: 401 }], text: 'Signed in again by itself.' }))
  const turn = await ended(events)
  assert.equal(turn.status, 'completed')
  assert.deepEqual(said(turn), ['Signed in again by itself.'])
})

test('a turn it started itself is told as signed out too', async (t) => {
  const { session, events } = await open(t)
  await session.send([{ type: 'text', text: `wake ${JSON.stringify({ rounds: [{ refused: 2, hang: true, text: 'Still at it.' }] })}` }])
  const turn = await ended(events, 1)
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, { message: 'Claude Code is signed out.', code: 'auth' })
  assert.ok(said(turn).includes('Still at it.'))
})

test('a turn it started itself ends within seconds when nothing comes back, and what comes later changes nothing', async (t) => {
  const { session, events } = await open(t)
  await session.send([{ type: 'text', text: `wake ${JSON.stringify({ rounds: [{ refused: 2, hang: true, late: 7_000, text: 'Still at it.' }] })}` }])
  const turn = await ended(events, 1)
  assert.deepEqual(turn.error, { message: 'Claude Code is signed out.', code: 'auth' })
  assert.ok(turn.completedAt! - turn.startedAt! < 7_000, 'it did not wait for the answer to the interrupt')
  assert.ok(said(turn).includes('Still at it.'))
  await session.send([{ type: 'text', text: 'hello again' }])
  const next = await ended(events, 2)
  assert.equal(next.status, 'completed', 'the same conversation takes the next message')
  assert.equal(events.filter((event) => event.type === 'turn/completed').length, 3)
})

test('a wait ends on the second refused sign-in in a row, and only for one a sign-in can fix', () => {
  const message = (error_status: number | null, error: string, attempt = 1) => ({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, error_status, error })
  const ends = (...messages: object[]) => { const seen = new SignInRefusals(); return messages.map((one) => seen.observe(one)) }
  assert.deepEqual(ends(message(401, 'authentication_failed'), message(401, 'authentication_failed')), [false, true])
  // Claude Code labels every 403 this way, whatever refused it.
  assert.deepEqual(ends(message(403, 'authentication_failed'), message(403, 'authentication_failed'), message(403, 'authentication_failed')), [false, false, false])
  assert.deepEqual(ends(message(401, 'authentication_failed'), message(403, 'authentication_failed'), message(401, 'authentication_failed')), [false, false, false])
  assert.deepEqual(ends(message(401, 'authentication_failed'), message(529, 'overloaded'), message(401, 'authentication_failed')), [false, false, false])
  assert.deepEqual(ends(message(401, 'authentication_failed'), { type: 'stream_event' }, message(401, 'authentication_failed')), [false, false, false])
  for (const kind of ['account_on_hold', 'verification_required', 'billing_error', 'cloud_credential_error'])
    assert.deepEqual(ends(message(401, kind), message(401, kind)), [false, false], kind)
})
