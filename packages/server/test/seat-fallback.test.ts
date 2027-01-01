import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { AGENT_WORD_NOTICE, runtimeId, seatRunsWords, type GoalView, type SeatRecord, type Session } from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { makeRepo, until } from './fixtures/evidence-desk.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * Claude Code does a turn its model declines again on another one, and the Team
 * says who did the work: the real bridge and the real adapter over the scripted
 * CLI, as far as the Seat's record.
 */

const BRIDGE = fileURLToPath(new URL('../../../claude-acp/dist/src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('../../../claude-acp/test/fixtures/fake-claude.mjs', import.meta.url))
const CLAUDE = runtimeId('claude-code')

/** A chat on Sonnet given a card, so that its Seat has had no turn yet. */
const seated = async (t: TestContext) => {
  const home = tempDir('hd-fallback-home-')
  const repo = await makeRepo()
  const runtime = new AcpRuntime({
    id: CLAUDE, name: 'Claude Code', command: process.execPath, args: [BRIDGE],
    env: { HOME: home, CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: join(home, 'config'), CLAUDE_ACP_STATE_DIR: join(home, 'state'), CLAUDECODE: '' },
  })
  const host = new Host({ logger: silent, state: new StateStore(join(tempDir('hd-fallback-desk-'), 'state.json')), builtinAgents: tempDir('hd-fallback-agents-'), catalogRefreshMs: 0 })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: repo.dir })
  const goal = ((await host.call('goal/create', { root: repo.dir, sentence: 'Review the change' })) as GoalView).goal.id
  const card = (await host.call('team/add', { room: goal, title: 'Review it' })) as { id: number }
  const session = (await host.call('session/create', { runtime: CLAUDE, options: { cwd: repo.dir } })) as Session
  const pointer = { runtime: CLAUDE, sessionId: session.id }
  await host.call('session/options/set', { ...pointer, optionId: 'model', value: 'sonnet' })
  await host.call('goal/assign', { goal, card: card.id, session: { runtime: CLAUDE, sessionId: session.id } })
  const record = () => host.registry.get(CLAUDE, session.id)!
  const turns = () => record().session.turns
  const send = async (script: object) => {
    const before = turns().length
    await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: `fallback ${JSON.stringify(script)}` }] })
    return async () => until(() => {
      const turn = turns()[before]
      return turn && turn.status !== 'inProgress' && record().running.size === 0 ? turn : null
    }, 'the turn to end', 15_000)
  }
  const play = async (script: object) => (await send(script))()
  /** The model's name alone: the effort is the chat's own and not what these are about. */
  const ran = async (): Promise<string[]> => ((await host.call('evidence/seat', pointer)) as SeatRecord).ran!.on.map((one) => one.model!)
  const words = async (): Promise<string> => seatRunsWords((await host.call('evidence/seat', pointer)) as SeatRecord)
  return { host, pointer, play, send, ran, words, record }
}

const lines = (turn: { items: readonly { type: string; text?: string; kind?: string }[] }) => ({
  answers: turn.items.flatMap((item) => item.type === 'assistantMessage' ? [item.text ?? ''] : []).join('\n'),
  // The kind the desk and the phone show: an ordinary notice is folded away on the phone.
  notices: turn.items.flatMap((item) => item.type === 'notice' && item.kind === AGENT_WORD_NOTICE ? [item.text ?? ''] : []).join('\n'),
})

test('declined at once, a member is named by the model that did the turn again, and its line is no one’s work', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  const turn = await play({})
  assert.deepEqual(await ran(), ['Haiku 4.5'])
  const { answers, notices } = lines(turn as never)
  assert.doesNotMatch(answers, /Model fallback/)
  assert.match(notices, /Model fallback:.*claude-sonnet-5-5 declined.*retried with claude-haiku-4-5/s)
  assert.doesNotMatch(notices, /^>|\*\*/m, 'the line reads as a line, not as markup')
})

test('what the declining model wrote of the reply it declined is taken back, and is not its work', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ partial: 'I will not review this.' })
  assert.deepEqual(await ran(), ['Haiku 4.5'])
})

test('work the declining model did before it declined is still its own, and the last is said first', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ kept: 'I read both files.', partial: 'Now I stop.' })
  assert.deepEqual(await ran(), ['Sonnet 5.5', 'Haiku 4.5'])
})

test('a switch for the rest of one turn only counts too', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ direction: 'revert' })
  assert.deepEqual(await ran(), ['Haiku 4.5'])
})

test('a model the list has no row of its own for is said by its id, never as the default', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ to: 'claude-opus-5' })
  assert.deepEqual(await ran(), ['claude-opus-5'])
})

test('a sub-agent’s own switch does not move the member', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ kept: 'I asked a sub-agent.', scope: 'local' })
  assert.deepEqual(await ran(), ['Sonnet 5.5'])
})

test('a person’s pick in the middle of a turn is the next turn’s', { timeout: 60_000 }, async (t) => {
  const { host, pointer, send, ran, record } = await seated(t)
  const done = await send({ kept: 'Reading.', direction: 'none', wait: 1500 })
  await until(() => record().session.turns.at(-1)?.items.some((item) => item.type === 'assistantMessage') ? true : null, 'the turn to be working')
  await host.call('session/options/set', { ...pointer, optionId: 'model', value: 'haiku' })
  await done()
  assert.deepEqual(await ran(), ['Sonnet 5.5'])
})

test('declined with nothing to fall back to, a turn that did nothing names no model', { timeout: 60_000 }, async (t) => {
  const { play, words } = await seated(t)
  const turn = await play({ refused: 'This request was declined by the safety system.' })
  assert.match(await words(), /^Claude Code · seated on Sonnet 5\.5/)
  assert.match(lines(turn as never).notices, /declined by the safety system/)
})

/*
 * One turn on the desk can hold several of Claude Code's results, and what the
 * model did before one of them is still that turn's.
 */

test('work stays the model’s when it declines after a word sent into the same turn', { timeout: 60_000 }, async (t) => {
  const { host, pointer, ran, record } = await seated(t)
  await host.call('turn/send', { ...pointer, input: [{ type: 'text', text: 'bridge wait for steer' }] })
  await until(() => record().session.turns.at(-1)?.items.some((item) => item.type === 'assistantMessage') ? true : null, 'the turn to be working')
  await host.call('turn/steer', { ...pointer, input: [{ type: 'text', text: `fallback ${JSON.stringify({ between: 'result', partial: 'Now I stop.' })}` }] })
  await until(() => record().session.turns.at(-1)?.status !== 'inProgress' && record().running.size === 0 ? true : null, 'the turn to end', 15_000)
  assert.equal(record().session.turns.length, 1, 'it was all one turn')
  assert.deepEqual(await ran(), ['Sonnet 5.5', 'Haiku 4.5'])
})

test('work stays the model’s when it declines in a turn held open for a sub-agent', { timeout: 60_000 }, async (t) => {
  const { play, ran, record } = await seated(t)
  await play({ kept: 'I asked a sub-agent to look.', between: 'subagent', partial: 'Now I stop.' })
  assert.equal(record().session.turns.length, 1, 'it was all one turn')
  assert.deepEqual(await ran(), ['Sonnet 5.5', 'Haiku 4.5'])
})

test('declined as the very first thing in the next turn, the model did no work there', { timeout: 60_000 }, async (t) => {
  const { play, ran } = await seated(t)
  await play({ quiet: true })
  await play({ partial: 'I will not review this.' })
  assert.deepEqual(await ran(), ['Haiku 4.5'])
})

test('nor in a next turn that Claude Code starts itself', { timeout: 60_000 }, async (t) => {
  const { play, ran, record } = await seated(t)
  await play({ own: true, partial: 'I will not review this.' })
  await until(() => record().session.turns.length === 2 && record().session.turns[1]!.status !== 'inProgress' && record().running.size === 0 ? true : null, 'its own turn to end', 15_000)
  assert.deepEqual(await ran(), ['Haiku 4.5'])
})

test('what it did first in a turn of its own stays its own, where that came with no stream before it', { timeout: 60_000 }, async (t) => {
  const { play, ran, record } = await seated(t)
  await play({ own: true, kept: '/tmp/report', whole: true, partial: 'Now I stop.' })
  await until(() => record().session.turns.length === 2 && record().session.turns[1]!.status !== 'inProgress' && record().running.size === 0 ? true : null, 'its own turn to end', 15_000)
  assert.deepEqual(await ran(), ['Sonnet 5.5', 'Haiku 4.5'])
})
