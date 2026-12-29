import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { hostApprovalsOption, runtimeId, sessionId, turnId, type AgentSession, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'
import { CarefulChanges, loosened, OptionUnconfirmed } from '../src/careful-change.js'

const list = (id: string, category: ConfigOption['category'], currentValue: string, choices: readonly string[], more: object = {}): ConfigOption => ({
  id, label: id[0]!.toUpperCase() + id.slice(1), category, type: 'select', currentValue, choices: choices.map(value => ({ value, label: value, ...(value === 'never' || value === 'yolo' ? { risk: 'high' as const } : {}) })), ...more } as ConfigOption)
const asks = (value: string, more: object = {}) => list('approvals', '_permissions', value, ['plan', 'all', 'some', 'never'], { carefulOrder: ['all', 'some', 'never'], collaboration: { planValue: 'plan', actValue: 'all' }, ...more })
const mode = (value: string) => list('mode', 'mode', value, ['default', 'code', 'yolo'])
const named = (before: readonly ConfigOption[], now: readonly ConfigOption[]) => loosened(before, now).map(option => option.id)

test('what counts as more without asking', () => {
  assert.deepEqual(named([asks('some')], [asks('never')]), ['approvals'])
  assert.deepEqual(named([asks('some')], [asks('all')]), [], 'asking more')
  assert.deepEqual(named([asks('some')], [asks('plan')]), [], 'planning')
  assert.deepEqual(named([asks('plan')], [asks('all')]), ['approvals'], 'planning no longer')
  // A list whose agent does not say which choice asks more: any other one may ask less.
  assert.deepEqual(named([mode('default')], [mode('code')]), ['mode'])
  // The control is gone, or another came: nothing says how the agent asks now.
  assert.deepEqual(named([asks('some')], []), ['approvals'])
  assert.deepEqual(named([asks('never')], []), [], 'it could not do more than it did')
  assert.deepEqual(named([], [mode('default')]), ['mode'])
  assert.deepEqual(named([], [asks('some')]), ['approvals'])
  assert.deepEqual(named([], [asks('all')]), [])
  const free = (on: boolean): ConfigOption => ({ id: 'free', label: 'Free', category: '_permissions', type: 'boolean', currentValue: on })
  assert.deepEqual([named([free(false)], [free(true)]), named([free(true)], [free(false)]), named([], [free(true)]), named([], [free(false)])], [['free'], [], ['free'], []])
  // The desk's own Approvals, once the agent says it has permissions of its own.
  const own = hostApprovalsOption('ask')
  assert.deepEqual([named([own], [mode('default')]), named([own], [mode('yolo')]), named([mode('default')], [own])], [[], ['mode'], ['mode']])
  // How well and how fast it works is not what it may do.
  const effort = (value: string) => list('effort', 'thought_level', value, ['low', 'never'])
  assert.deepEqual(named([effort('low')], [effort('never')]), [])
})

const rig = (own: Record<string, OptionValue> = {}) => {
  const values: Record<string, OptionValue> = { model: 'one', approvals: 'some', ...own }
  const state = { now: 0, set: [] as string[], takes: true }
  const at = { runtime: runtimeId('tuned'), sessionId: sessionId('s1') }
  const live = { options: () => [list('model', 'model', String(values['model']), ['one', 'two']), asks(String(values['approvals']))],
    setOption: async (id: string, value: OptionValue) => { state.set.push(`${id}=${String(value)}`); if (state.takes) values[id] = value } } as unknown as AgentSession
  const careful = new CarefulChanges(() => live, () => state.now)
  const says = async (approvals: string) => { values['approvals'] = approvals; careful.heard(at.runtime, { type: 'session/options', sessionId: at.sessionId, options: live.options() }); await pause(1) }
  const turn = () => careful.heard(at.runtime, { type: 'turn/started', sessionId: at.sessionId, turn: { id: turnId('t1'), items: [], status: 'inProgress' } })
  const change = async () => { const hold = careful.hold(at)!; await hold.change(async () => { values['model'] = 'two' }); return hold }
  return { at, careful, change, live, says, state, turn, values }
}

test('what the agent loosens with the first turn on the new model is put back; what it changes long after is its own', async () => {
  const { change, says, state, turn, values } = rig()
  assert.equal(await (await change()).keep(), null)
  state.now = 60 * 60 * 1000
  turn()
  state.now += 1_000
  await says('never')
  assert.equal(values['approvals'], 'some')
  state.now += 60_000
  await says('never')
  assert.equal(values['approvals'], 'never')
  assert.deepEqual(state.set, ['approvals=some'])
})

test('an agent that loosens it again each time is asked a few times, and then gets no message', async () => {
  const { at, careful, change, says, state, values } = rig()
  await change()
  for (let i = 0; i < 9; i++) await says('never')
  assert.equal(state.set.length, 5)
  assert.equal(values['approvals'], 'never')
  await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  // The person sets it themselves: that is what it may do.
  careful.chosen(at, 'approvals', 'never')
  assert.equal(careful.ready(at), undefined)
})

test('a control that is gone stops the messages until the person sets one the agent has now', async () => {
  const { at, careful, change, live, says } = rig()
  await change()
  const shown = [mode('default')]
  Object.assign(live, { options: () => shown })
  await says('some')
  await assert.rejects(careful.ready(at)!, /it has no Approvals setting|Mode is on “default”/)
  careful.chosen(at, 'mode', 'default')
  assert.equal(careful.ready(at), undefined)
})

test('a second change is measured against what the chat asked before the first, while that one is still loosened', async () => {
  const { at, careful, change, says, state, values } = rig()
  state.takes = false
  await change()
  await says('never')
  state.takes = true
  const second = careful.hold(at)!
  assert.equal(await second.keep(), null)
  assert.equal(values['approvals'], 'some')
})

test('a change refused outright is over; one the desk stopped waiting for is watched until it lands', async () => {
  for (const [error, watched] of [[new Error('No.'), false], [new OptionUnconfirmed('It may still take effect.'), true]] as const) {
    const { at, careful, says, state, turn, values } = rig()
    await assert.rejects(careful.hold(at)!.change(async () => { throw error }))
    turn()
    state.now = 60_000
    values['model'] = watched ? 'two' : 'one'
    await says('never')
    assert.equal(values['approvals'], watched ? 'some' : 'never', error.message)
  }
})
