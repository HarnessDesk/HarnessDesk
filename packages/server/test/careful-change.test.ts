import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { approvalId, hostApprovalsOption, runtimeId, sessionId, turnId, type AgentSession, type Approval, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'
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
  // Judged as the desk judges a permission it kept: by the order, then by the marks where they differ, and what cannot be told counts.
  const marked = (value: string) => ({ ...mode(value), choices: ['default', 'code', 'yolo'].map(one => ({ value: one, label: one, ...(one === 'default' ? {} : { risk: one === 'code' ? 'elevated' as const : 'high' as const }) })) }) as ConfigOption
  assert.deepEqual([named([marked('yolo')], [marked('code')]), named([marked('code')], [marked('yolo')]), named([marked('default')], [marked('code')])], [[], ['mode'], ['mode']])
  // The value it was on is not in the new list, or its mark is only in the old one.
  const other = list('mode', 'mode', 'auto', ['auto', 'yolo'])
  assert.deepEqual([named([mode('code')], [other]), named([mode('yolo')], [other])], [['mode'], []])
  // One of the two is in the other model's list only: that list's order and marks count for it.
  const of = (value: string, ids: readonly string[], ordered = true) => list('mode', 'mode', value, ids, ordered ? { carefulOrder: ids } : {
    choices: ids.map(one => ({ value: one, label: one, ...(one === 'never' ? { risk: 'high' as const } : one === 'auto' ? { risk: 'elevated' as const } : {}) })) })
  const all = ['ask', 'edits', 'auto'], few = ['ask', 'edits']
  assert.deepEqual([named([of('auto', all)], [of('edits', few)]), named([of('edits', few)], [of('auto', all)])], [[], ['mode']])
  assert.deepEqual([named([of('auto', all, false)], [of('never', ['ask', 'never'], false)]), named([of('auto', all, false)], [of('ask', ['ask', 'never'], false)])], [['mode'], []])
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
  const saved: string[] = [], disk = { holds: true }
  const careful: CarefulChanges = new CarefulChanges(() => live, () => state.now, async () => { saved.push(written()); return disk.holds })
  /** What the desk's file is given for the conversation's permissions. */
  const written = () => careful.kept(at)?.map(option => `${option.id}=${String(option.currentValue)}`).join(' ') ?? 'as it stands'
  const says = async (approvals: string) => { values['approvals'] = approvals; careful.heard(at.runtime, { type: 'session/options', sessionId: at.sessionId, options: live.options() }); await pause(1) }
  const turn = () => careful.heard(at.runtime, { type: 'turn/started', sessionId: at.sessionId, turn: { id: turnId('t1'), items: [], status: 'inProgress' } })
  const change = async () => { const hold = careful.hold(at)!; await hold.change('model', 'two', async () => { values['model'] = 'two' }); return hold }
  const done = () => careful.heard(at.runtime, { type: 'turn/completed', sessionId: at.sessionId, turn: { id: turnId('t1'), items: [], status: 'completed' } })
  /** The person chooses at the desk, and the agent takes it. */
  const choose = async (id: string, value: string) => { careful.choosing(at, id, value, Promise.resolve()); values[id] = value; await pause(1) }
  /** The agent asks, the person answers, and the agent has the answer. */
  const answer = (about: object, optionId: string) => {
    const approval = { id: approvalId('a-1'), sessionId: at.sessionId, requestedAt: 0, ...about } as unknown as Approval, decision = { type: 'option' as const, optionId }
    careful.answering(at, approval, decision)
    careful.heard(at.runtime, { type: 'approval/resolved', sessionId: at.sessionId, approvalId: approval.id, resolution: { outcome: 'decided', decision } })
  }
  return { answer, at, careful, change, choose, disk, done, live, saved, says, state, turn, values, written }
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
  const { at, careful, change, choose, says, state, values } = rig()
  await change()
  for (let i = 0; i < 9; i++) await says('never')
  assert.equal(state.set.length, 5)
  assert.equal(values['approvals'], 'never')
  await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  // The person sets it themselves: that is what it may do.
  await choose('approvals', 'never')
  assert.equal(careful.ready(at), undefined)
})

test('a control that is gone stops the messages until the person sets one the agent has now', async () => {
  const { at, careful, change, choose, live, says } = rig()
  await change()
  const shown = [mode('default')]
  Object.assign(live, { options: () => shown })
  await says('some')
  await assert.rejects(careful.ready(at)!, /it has no Approvals setting|Mode is on “default”/)
  await choose('mode', 'default')
  assert.equal(careful.ready(at), undefined)
})

test('a second change is measured against what the chat asked before the first, while that one is still loosened', async () => {
  const { at, careful, change, says, state, values } = rig()
  state.takes = false
  await change()
  await says('never')
  state.takes = true
  const second = careful.hold(at)!
  await second.change('model', 'one', async () => { values['model'] = 'one' })
  assert.equal(await second.keep(), null)
  assert.equal(values['approvals'], 'some')
})

test('a change refused outright is over; one the desk stopped waiting for is watched until it lands', async () => {
  for (const [error, watched] of [[new Error('No.'), false], [new OptionUnconfirmed('It may still take effect.'), true]] as const) {
    const { at, careful, says, state, turn, values } = rig(), hold = careful.hold(at)!
    await assert.rejects(hold.change('model', 'two', async () => { throw error }))
    assert.equal(await hold.keep(), null)
    turn()
    state.now = 60_000
    values['model'] = watched ? 'two' : 'one'
    await says('never')
    assert.equal(values['approvals'], watched ? 'some' : 'never', error.message)
  }
})

test('what the agent never answers is waited for through one whole turn, and then watched into the next like any change', async () => {
  const { at, careful, done, says, state, turn, values } = rig(), hold = careful.hold(at)!
  await assert.rejects(hold.change('effort', 'high', async () => { throw new OptionUnconfirmed('It may still take effect.') }))
  await hold.keep()
  // The end of a turn that was already going says nothing of it.
  done()
  turn()
  state.now = 60_000
  await says('never')
  assert.equal(values['approvals'], 'some')
  done()
  turn()
  state.now += 60_000
  await says('never')
  assert.equal(values['approvals'], 'never')
})

test('a change that sends nothing leaves nothing behind, and one of the effort alone lands like one of the model', async () => {
  const { at, careful, says, state, turn, values } = rig()
  assert.equal(await careful.hold(at)!.keep(), null)
  await says('never')
  assert.equal(values['approvals'], 'never')
  values['approvals'] = 'some'
  const hold = careful.hold(at)!
  await hold.change('effort', 'high', async () => {})
  await hold.keep()
  turn()
  await says('never')
  assert.equal(values['approvals'], 'some')
  state.now = 60_000
  await says('never')
  assert.equal(values['approvals'], 'never')
})

const OPTIONS = [{ id: 'once', label: 'Yes', intent: 'approve' }, { id: 'always', label: 'Always', intent: 'approveAlways' }, { id: 'all', label: 'Yes, and ask for everything', intent: 'approve' },
  { id: 'never', label: 'Yes, and never ask', intent: 'approveAlways' }, { id: 'no', label: 'No', intent: 'deny' }]
const PLAN = { type: 'permission', asks: 'plan', summary: 'Leave planning?', options: OPTIONS }, EDIT = { type: 'permission', summary: 'Edit a.ts', changes: [{ path: 'a.ts', kind: { type: 'update' }, diff: '' }], options: OPTIONS }
const COMMAND = { type: 'command', command: 'ls', options: OPTIONS }
for (const [what, stood, about, said, goes, stays] of [
  ['one command', 'all', COMMAND, 'once', 'some', false], ['a command for good', 'all', COMMAND, 'always', 'some', false], ['a site for good', 'all', { type: 'permission', summary: 'a.example', networkAccess: { host: 'a.example' }, options: OPTIONS }, 'always', 'some', false],
  ['one edit', 'all', EDIT, 'once', 'some', false], ['no', 'all', EDIT, 'no', 'some', false], ['edits for good', 'all', EDIT, 'always', 'some', true],
  ['edits for good, which is not everything', 'some', EDIT, 'always', 'never', false], ['edits for good, by more than a step', 'all', EDIT, 'always', 'never', false],
  ['a plan', 'plan', PLAN, 'once', 'some', true], ['a plan, on the mode it named', 'plan', PLAN, 'all', 'all', true], ['a plan, on another mode than it named', 'plan', PLAN, 'all', 'some', false],
  ['a plan, which said nothing of the widest mode', 'plan', PLAN, 'once', 'never', false], ['a plan, on the widest mode by its name', 'plan', PLAN, 'never', 'never', true],
] as const) test(`a yes to ${what}: the agent's move from ${stood} to ${goes} ${stays ? 'is what the person granted' : 'is put back'}`, async () => {
  const { answer, change, says, state, values } = rig({ approvals: stood })
  await change()
  answer(about, said)
  await says(goes)
  assert.equal(values['approvals'], stays ? goes : stood)
  if (!stays) return
  // Once, and for a while.
  if (goes !== 'never') { await says('never'); assert.equal(values['approvals'], goes) }
  values['approvals'] = goes
  state.now += 11_000
  answer(about, 'no')
  if (goes !== 'never') { await says('never'); assert.equal(values['approvals'], goes) }
})

test('a yes counts from when the agent has it, for what moves after it, and not for long', async () => {
  const { answer, at, careful, change, says, state, values } = rig({ approvals: 'all' })
  state.takes = false
  await change()
  await says('some')
  // It stood there before the person said anything.
  answer(EDIT, 'always')
  await says('some')
  await assert.rejects(careful.ready(at)!, /Approvals is on “some”/)
  const second = rig({ approvals: 'all' })
  await second.change()
  second.answer(EDIT, 'always')
  second.state.now = 11_000
  await second.says('some')
  assert.equal(second.values['approvals'], 'all')
  assert.equal(values['approvals'], 'some')
})

test('a choice at the desk is measured with what it brings, and what the phone had loosened before it stays that one’s', async () => {
  // The desk's model loosens at once, and the phone's change is over with it.
  const one = rig()
  await one.change()
  let took = (): void => {}
  one.careful.choosing(one.at, 'model', 'one', new Promise<void>(resolve => { took = resolve }))
  one.values['model'] = 'one'
  await one.says('never')
  assert.equal(one.values['approvals'], 'never', 'nothing is put back while the agent answers the desk')
  took()
  await pause(1)
  assert.equal(one.careful.ready(one.at), undefined)
  assert.deepEqual([one.values['approvals'], ...one.state.set], ['never'])
  // One the agent would not let back is held by another model at the desk too, until it goes back or is chosen.
  const two = rig()
  two.state.takes = false
  await two.change()
  await two.says('never')
  await two.choose('model', 'one')
  await assert.rejects(two.careful.ready(two.at)!, /Approvals is on “never”/)
  two.state.takes = true
  await two.careful.ready(two.at)
  assert.equal(two.values['approvals'], 'some')
  // One the agent refused was no choice.
  const three = rig()
  await three.change()
  three.careful.choosing(three.at, 'approvals', 'never', Promise.reject(new Error('No.')))
  await pause(1)
  await three.says('never')
  assert.equal(three.values['approvals'], 'some')
})

test('a message waits for a choice on its way, and the last look asks without waiting', async () => {
  const { at, careful, change, says, values } = rig()
  await change()
  let took = (): void => {}
  careful.choosing(at, 'approvals', 'never', new Promise<void>(resolve => { took = resolve }))
  await says('never')
  assert.doesNotThrow(() => careful.assertReady(at))
  const ready = careful.ready(at)
  took()
  await ready
  assert.equal(values['approvals'], 'never')
  const second = rig()
  await second.change()
  second.values['approvals'] = 'never'
  assert.throws(() => second.careful.assertReady(second.at), /since its model changed: Approvals is on “never”/)
  await second.careful.ready(second.at)
  assert.doesNotThrow(() => second.careful.assertReady(second.at))
})

test('the file keeps what the chat asked before the change until its first turn is under way, never what the change loosened', async () => {
  const { change, saved, says, state, turn, values, written } = rig()
  assert.equal(written(), 'as it stands')
  const hold = await change()
  assert.deepEqual(saved, ['approvals=some'], 'written before the model is sent')
  state.takes = false
  await says('never')
  await hold.keep()
  assert.deepEqual([values['approvals'], written()], ['never', 'approvals=some'], 'it would not go back')
  state.takes = true
  await says('all')
  assert.equal(written(), 'approvals=all', 'one that asks more is kept as it stands')
  await hold.keep()
  turn()
  state.now = 60_000
  assert.equal(written(), 'as it stands')
  assert.ok(saved.every(one => one !== 'approvals=never'))
})

test('the file follows what the person chose or granted meanwhile, once the agent took it', async () => {
  const { answer, change, choose, saved, says, written } = rig({ approvals: 'all' })
  await (await change()).keep()
  answer({ type: 'fileChange', changes: [{ path: 'a', kind: { type: 'update' }, diff: '' }], options: [{ id: 'always', label: 'Always', intent: 'approveAlways' }] }, 'always')
  await says('some')
  assert.deepEqual([written(), saved.at(-1)], ['approvals=some', 'approvals=some'])
  await choose('approvals', 'never')
  assert.deepEqual([written(), saved.at(-1)], ['approvals=never', 'approvals=never'])
})

test('a permission that went with the model is kept, and one that came with it is kept as careful as it goes, or not at all', async () => {
  const { change, live, says, written } = rig()
  await change()
  for (const [shown, kept] of [
    [[], 'approvals=some'],
    [[asks('some'), list('sandbox', '_permissions', 'open', ['shut', 'open'], { carefulOrder: ['shut', 'open'] })], 'approvals=some sandbox=shut'],
    [[asks('some'), { id: 'free', label: 'Free', category: '_permissions', type: 'boolean', currentValue: true } as ConfigOption], 'approvals=some free=false'],
    [[asks('some'), mode('code')], 'approvals=some'],
  ] as const) {
    Object.assign(live, { options: () => shown, setOption: async () => {} })
    await says('some')
    assert.equal(written(), kept)
  }
})

test('a model from away from the desk is watched again each time the desk opens the chat, until one is chosen at the desk', async () => {
  const { at, careful, change, choose, live, says, state, turn, values } = rig()
  careful.opened(at, live, false)
  await says('never')
  assert.deepEqual([values['approvals'], careful.away(at)], ['never', false], 'nothing was changed away from the desk')
  values['approvals'] = 'some'
  await (await change()).keep()
  for (let i = 0; i < 2; i++) {
    turn()
    state.now += 60_000
    careful.opened(at, live, false)
    await says('never')
    assert.equal(values['approvals'], 'some', 'its first turn was over, and the chat is opened again')
  }
  // Not over yet, and what the agent loosened as it was opened is no measure.
  values['approvals'] = 'never'
  careful.opened(at, live, false)
  await careful.ready(at)
  assert.equal(values['approvals'], 'some')
  await choose('model', 'one')
  careful.opened(at, live, false)
  await says('never')
  assert.deepEqual([values['approvals'], careful.away(at)], ['never', false])
  // As the file says it after a restart.
  values['approvals'] = 'some'
  careful.opened(at, live, true)
  await says('never')
  assert.deepEqual([values['approvals'], careful.away(at)], ['some', true])
})

test('what the agent would not take back as the chat was opened again stops every message until a choice at the desk', async () => {
  const { at, careful, choose, live, state, values, written } = rig({ approvals: 'never' })
  state.takes = false
  assert.deepEqual(careful.opened(at, live, true, new Map([['approvals', { value: 'some', label: 'Agent decides' }]])), ['approvals'])
  for (let i = 0; i < 2; i++) await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  assert.throws(() => careful.assertReady(at), /Approvals is on “never”/)
  assert.equal(written(), 'approvals=some')
  await choose('model', 'one')
  await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  await choose('approvals', 'never')
  assert.equal(careful.ready(at), undefined)
  assert.equal(values['approvals'], 'never')
  // The same of a chat whose model was not changed away from the desk is not this guard's, and neither is one that asks as much as it did.
  const other = rig({ approvals: 'never' }), asks = rig({ approvals: 'all' })
  assert.deepEqual(other.careful.opened(other.at, other.live, false, new Map([['approvals', { value: 'some' }]])), [])
  assert.deepEqual(asks.careful.opened(asks.at, asks.live, true, new Map([['approvals', { value: 'some' }]])), [])
})

test('a kept permission nobody can compare with the one the chat came back on is put back by nobody, and stops the messages', async () => {
  const { at, careful, choose, live, state, written } = rig()
  let on = 'default'
  Object.assign(live, { options: () => [mode(on)], setOption: async (id: string, value: string) => { state.set.push(`${id}=${value}`); on = value } })
  assert.deepEqual(careful.opened(at, live, true, new Map([['mode', { value: 'code' }]])), ['mode'])
  await assert.rejects(careful.ready(at)!, /Mode is on “default”/)
  assert.deepEqual([on, state.set, written()], ['default', [], 'mode=code'])
  await choose('mode', 'default')
  assert.equal(careful.ready(at), undefined)
  // One whose control is gone.
  const gone = rig()
  Object.assign(gone.live, { options: () => [] })
  assert.deepEqual(gone.careful.opened(gone.at, gone.live, true, new Map([['approvals', { value: 'some' }]])), ['approvals'])
  await assert.rejects(gone.careful.ready(gone.at)!, /it has no permission setting/)
})

test('a chat of the desk’s own is held to what an open put back until its first message has gone, and what will not go back is told once', async () => {
  const { at, careful, choose, live, says, state, turn, values, written } = rig(), told: string[] = []
  const open = () => careful.reopened(at, [asks('some')], (was, now) => told.push(`${String(was.currentValue)} ${String(now?.currentValue)}`))
  open()
  assert.deepEqual([careful.ready(at), written()], [undefined, 'as it stands'])
  await says('never')
  assert.deepEqual([values['approvals'], state.set, told], ['some', ['approvals=some'], []])
  // One the agent will not give back is told, refuses nothing here, and is told once.
  state.takes = false
  values['approvals'] = 'never'
  assert.equal(written(), 'approvals=some', 'the file keeps the careful one until it is told')
  await careful.ready(at)
  careful.assertReady(at)
  await says('never')
  assert.deepEqual(told, ['some never'])
  // At the last look nothing is waited for: it is told, and whoever sends looks at that next.
  open()
  careful.assertReady(at)
  assert.deepEqual(told, ['some never', 'some never'])
  // Its first message has gone, the person chose another, the limits of the chat are set, or another open found nothing to put back.
  state.takes = true
  for (const over of [turn, () => choose('approvals', 'never'), () => careful.reopened(at, [])]) {
    values['approvals'] = 'some'
    open()
    await over()
    await says('never')
    assert.deepEqual([values['approvals'], told.length], ['never', 2])
  }
  // A permission that goes away is told; one that only comes later took nothing back.
  values['approvals'] = 'some'
  open()
  const shown = live.options.bind(live)
  Object.assign(live, { options: () => [...shown(), mode('default')] })
  assert.equal(careful.ready(at), undefined)
  Object.assign(live, { options: () => [] })
  await careful.ready(at)
  assert.equal(told.at(-1), 'some undefined')
})

test('what an earlier open still has on its way says nothing once the chat is opened again', async () => {
  const { at, careful, live, says } = rig(), told: string[] = []
  let answer = (): void => {}
  Object.assign(live, { setOption: () => new Promise<void>(resolve => { answer = resolve }) })
  careful.reopened(at, [asks('some')], () => told.push('told'))
  await says('never')
  careful.reopened(at, [])
  answer()
  await pause(5)
  assert.deepEqual(told, [])
})

test('a change from a phone takes the watch of an open over, and an open never loosens the phone’s', async () => {
  const { at, careful, change, live, state, values } = rig()
  careful.reopened(at, [asks('some')], () => assert.fail('it is the phone’s now'))
  values['approvals'] = 'never'
  const hold = await change()
  assert.equal(await hold.keep(), null)
  assert.equal(values['approvals'], 'some')
  careful.reopened(at, [asks('never')], () => assert.fail('it is the phone’s'))
  state.takes = false
  values['approvals'] = 'never'
  await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  assert.throws(() => careful.assertReady(at), /Approvals is on “never”/)
  assert.equal(careful.opened(at, live, true).length, 0)
})

test('a change is not sent while the disk does not hold what the chat asked before it', async () => {
  const { at, careful, disk, says, state, values } = rig(), hold = careful.hold(at)!
  disk.holds = false
  await assert.rejects(hold.change('model', 'two', async () => { values['model'] = 'two' }), /^Error: This change could not be saved on the computer, so nothing was changed\. Try again\.$/)
  await hold.keep()
  assert.deepEqual([values['model'], careful.away(at)], ['one', false])
  await says('never')
  assert.equal(values['approvals'], 'never', 'nothing was sent, so nothing is watched')
  values['approvals'] = 'some'
  // Once it was written the careful values are on the disk: what goes back is not stopped by it.
  disk.holds = true
  const second = careful.hold(at)!
  await second.change('model', 'two', async () => { values['model'] = 'two' })
  disk.holds = false
  await second.change('model', 'one', async () => { values['model'] = 'one' })
  assert.deepEqual([values['model'], state.set], ['one', []])
})

test('a setting other than the model, chosen at the desk, is that one alone', async () => {
  for (const [id, value] of [['effort', 'high'], ['approvals', 'all']] as const) {
    const { at, careful, change, live, state, values } = rig()
    const sandbox = () => list('sandbox', '_permissions', String(values['sandbox'] ?? 'shut'), ['shut', 'open'], { carefulOrder: ['shut', 'open'] }), shown = live.options.bind(live)
    Object.assign(live, { options: () => [...shown(), sandbox()] })
    await change()
    careful.choosing(at, id, value, Promise.resolve())
    values['sandbox'] = 'open'
    values[id] = value
    await pause(1)
    assert.deepEqual([values['sandbox'], state.set], ['shut', ['sandbox=shut']], id)
    assert.equal(careful.ready(at), undefined)
  }
})

test('a choice the agent never answers is not waited for, or let pass, for ever', async () => {
  const { at, careful, change, says, state, turn, values } = rig()
  await (await change()).keep()
  careful.choosing(at, 'approvals', 'never', new Promise(() => {}))
  await says('never')
  assert.equal(values['approvals'], 'never', 'it is the desk’s, and still on its way')
  state.now = 10_000
  await careful.ready(at)
  assert.equal(values['approvals'], 'some')
  turn()
  state.now = 60_000
  await says('never')
  assert.equal(values['approvals'], 'never', 'and the change is over with its first turn')
})

test('a yes to edits moves a list that says nothing of its choices only to the one it names', async () => {
  for (const [said, stays] of [['always', false], ['code', true]] as const) {
    const { answer, change, live, says, state } = rig()
    let on = 'default'
    const plain = () => list('mode', 'mode', on, ['default', 'code', 'other'])
    Object.assign(live, { options: () => [plain()], setOption: async (id: string, value: string) => { state.set.push(`${id}=${value}`); on = value } })
    await change()
    answer({ ...EDIT, options: [...OPTIONS, { id: 'code', label: 'Yes, and code', intent: 'approveAlways' }] }, said)
    on = 'code'
    await says('some')
    assert.equal(on, stays ? 'code' : 'default', said)
  }
})

test('a model chosen at the desk while the chat is held leaves it held after the app starts again too, until its permission is chosen', async () => {
  const { at, careful, change, choose, says, state } = rig()
  state.takes = false
  await (await change()).keep()
  await says('never')
  await choose('model', 'one')
  await assert.rejects(careful.ready(at)!, /Approvals is on “never”/)
  assert.equal(careful.away(at), true)
  await choose('approvals', 'never')
  assert.deepEqual([careful.ready(at), careful.away(at)], [undefined, false])
  // With nothing loosened the model is the desk's at once.
  const other = rig()
  await other.change()
  await other.choose('model', 'one')
  assert.equal(other.careful.away(other.at), false)
})
