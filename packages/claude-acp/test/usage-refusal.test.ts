import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scratch } from './scratch.js'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, Turn } from '@harnessdesk/protocol'

import { spentLimit } from '../src/spent-limit.js'

/** An account out of its window, and a short throttle: the real bridge and the real adapter against the fake CLI. */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))
const REFUSED = "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later."

const refusedTurn = async (t: TestContext, script: object): Promise<Turn> => {
  const runtime = new AcpRuntime({
    id: 'claude-code', name: 'Claude', command: process.execPath, args: [BRIDGE],
    env: {
      HOME: scratch('claude-limit-home-'), CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: scratch('claude-limit-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-limit-state-'), CLAUDECODE: '',
    },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => { events.push(event) })
  await runtime.start()
  const session = await runtime.createSession({ cwd: scratch('claude-limit-') })
  await session.send([{ type: 'text', text: `retry ${JSON.stringify({ refusals: [], kind: 'rate_limit', ...script })}` }])
  for (let waited = 0; waited < 20_000; waited += 20) {
    const ended = events.find((event) => event.type === 'turn/completed')
    if (ended?.type === 'turn/completed') return ended.turn
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Waited too long for the turn to end')
}
const said = (turn: Turn) => turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text] : [])

test('an account out of its window ends the turn as a usage limit, in the desk’s words alone', async (t) => {
  const turn = await refusedTurn(t, { said: 'I read the first file.', fails: REFUSED })
  assert.equal(turn.status, 'failed')
  assert.deepEqual(turn.error, { message: 'Claude reached its usage limit.', code: 'credits' })
  assert.deepEqual(said(turn), ['I read the first file.'], 'what it had said stays, and its refusal is not a reply')
})

test('a window Claude Code says is spent carries its reset', async (t) => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3_600
  const turn = await refusedTurn(t, { limit: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' }, fails: 'API Error: Request rejected (429) · Try again later.' })
  assert.deepEqual(turn.error, { message: 'Claude reached its session limit.', code: 'credits', resetsAt: resetsAt * 1000, limit: { window: 'session' } })
  assert.deepEqual(said(turn), [])
})

test('one model’s window, and a budget a group shares, are told as what they are', async (t) => {
  const opus = await refusedTurn(t, { limit: { status: 'rejected', rateLimitType: 'seven_day_opus' }, fails: "You've hit your Opus limit · resets 5pm" })
  assert.deepEqual(opus.error, { message: 'Claude reached its weekly limit for Opus. Another model may still have room.', code: 'credits', limit: { window: 'week', model: 'Opus' } })
  assert.deepEqual(said(opus), [])
  const group = await refusedTurn(t, { limit: { status: 'rejected', rateLimitType: 'overage', limitScope: 'group_pool' }, fails: "You've hit your monthly spend limit · contact your admin" })
  assert.deepEqual(group.error, { message: 'Claude used up the budget its group shares. An admin can allow more.', code: 'credits', limit: { budget: 'group', askAdmin: true } })
  assert.deepEqual(said(group), [])
})

test('a reason the desk has no words for stays as Claude Code wrote it', async (t) => {
  const why = 'API Error: Request rejected (429) · Extra usage is required for long context requests.'
  const turn = await refusedTurn(t, { fails: why })
  assert.deepEqual(said(turn), [why])
})

test('the window Claude Code names decides, and only while it is the one that refused', () => {
  const REFUSED_429 = 'API Error: Request rejected (429) · Try again later.'
  assert.deepEqual(spentLimit({ status: 'rejected', rateLimitType: 'seven_day_sonnet' }, REFUSED_429), { window: 'week', model: 'Sonnet' })
  assert.deepEqual(spentLimit({ status: 'rejected', rateLimitType: 'seven_day', limitScope: 'channel' }, REFUSED_429), { budget: 'channel' })
  assert.deepEqual(spentLimit({ status: 'rejected', rateLimitType: 'seven_day_overage_included' }, REFUSED_429), { window: 'week', model: 'Fable' })
  assert.equal(spentLimit({ status: 'rejected', rateLimitType: 'five_hour', isUsingOverage: true, overageStatus: 'allowed' }, REFUSED_429), null, 'extra usage carries on past it')
  assert.equal(spentLimit({ status: 'allowed', rateLimitType: 'seven_day_opus' }, REFUSED), null, 'a window still open')
  assert.deepEqual(spentLimit(undefined, REFUSED), {})
  assert.deepEqual(spentLimit({ status: 'rejected', rateLimitType: 'constructor' }, "You've hit your weekly limit"), { window: 'week' })
})

test('a short throttle is not a usage limit', async (t) => {
  const turn = await refusedTurn(t, { fails: 'API Error: Request rejected (429) · Too many requests' })
  assert.deepEqual(turn.error, { message: 'Claude is getting too many requests. Try again in a moment.', code: 'rateLimit' })
  assert.deepEqual(said(turn), [])
})
