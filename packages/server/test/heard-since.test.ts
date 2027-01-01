import assert from 'node:assert/strict'
import { test } from 'node:test'

import { itemId, reduceSession, runtimeId, sessionId, turnId, type AgentEvent, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'

import { HeardSince } from '../src/heard-since.js'

/* What is set aside while a chat's saved copy cannot be read, and laid on it once it can. */

const ID = sessionId('chat')
const answer = (id: string, text: string): AgentItem => ({ id: itemId(id), type: 'assistantMessage', text })
const command = (id: string, output: string, status: 'inProgress' | 'completed'): AgentItem =>
  ({ id: itemId(id), type: 'command', command: 'make', cwd: '/synthetic', origin: 'agent', actions: [], output, status })
const chat = (...turns: Turn[]): Session => ({ runtime: runtimeId('fake'), id: ID, cwd: '/synthetic', createdAt: 1, updatedAt: 2, status: { type: 'idle' }, itemsLoaded: true, turns })
const saved = (): Session => chat({ id: turnId('saved'), status: 'completed', items: [answer('one', 'Saved'), command('two', 'whole output', 'completed')] })
const letGo = (session: Session): HeardSince => new HeardSince({ ...session, turns: [], itemsLoaded: false })
/** The same few numbers every time. */
const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648

test('what is said in new turns is what it would be if the copy had been there all the time', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed), pick = (count: number) => Math.floor(next() * count), body = saved(), heard = letGo(body)
    let expected = body, turns = 0, waits = 0
    const say = (event: AgentEvent) => { heard.hear(event); expected = reduceSession(expected, event) }
    for (let step = 0; step < 60; step++) {
      if (!turns || pick(12) === 0) say({ type: 'turn/started', sessionId: ID, turn: { id: turnId(`new-${++turns}`), status: 'inProgress', startedAt: step, items: [] } })
      const id = turnId(`new-${1 + pick(turns)}`), row = `row-${pick(4)}`, text = `${step} `
      switch (pick(10)) {
        case 0: say({ type: 'item/started', sessionId: ID, turnId: id, item: { ...answer(row, text), startedAt: step } as AgentItem }); break
        case 1: say({ type: 'item/completed', sessionId: ID, turnId: id, item: answer(row, text) }); break
        case 2: case 3: say({ type: 'item/delta', sessionId: ID, turnId: id, itemId: itemId(row), delta: { kind: 'assistantText', text } }); break
        case 4: say({ type: 'item/started', sessionId: ID, turnId: id, item: command(`run-${pick(2)}`, text, 'inProgress') }); break
        case 5: say({ type: 'item/delta', sessionId: ID, turnId: id, itemId: itemId(`run-${pick(2)}`), delta: { kind: 'commandOutput', stream: 'stdout', chunk: text } }); break
        case 6: say(pick(2) ? { type: 'turn/diff', sessionId: ID, turnId: id, diff: text } : { type: 'session/title', sessionId: ID, title: text }); break
        case 8: say({ type: 'turn/connection', sessionId: ID, turnId: id, gaps: Array.from({ length: ++waits }, (_, at) => ({ wentAt: at, backAt: at + 1 })) }); break
        case 7: say({ type: 'notice', class: 'conversation', level: 'warning', sessionId: ID, id: `notice-${step}`, at: step, message: `notice ${pick(3)}` }); break
        default: say({ type: 'turn/completed', sessionId: ID, turn: { id, status: 'completed', completedAt: step, items: [] } })
      }
    }
    assert.deepEqual(heard.on(body), expected, `seed ${seed}`)
  }
})

test('a row that is told again and again is kept twice at most', () => {
  const heard = letGo(saved()), id = turnId('new')
  heard.hear({ type: 'turn/started', sessionId: ID, turn: { id, status: 'inProgress', items: [] } })
  for (let n = 0; n < 500; n++) heard.hear({ type: 'item/completed', sessionId: ID, turnId: id, item: { ...answer('a', `version ${n}`), ...(n ? {} : { startedAt: 7 }) } as AgentItem })
  for (let n = 0; n < 500; n++) heard.hear({ type: 'item/delta', sessionId: ID, turnId: id, itemId: itemId('a'), delta: { kind: 'assistantText', text: '.' } })
  assert.equal(heard.size, 3)
  for (let n = 1; n < 500; n++) heard.hear({ type: 'turn/connection', sessionId: ID, turnId: id, gaps: [{ wentAt: n }] })
  assert.equal(heard.size, 4, 'and the waits of a turn once, as they were told last')
  assert.deepEqual(heard.on(saved()).turns.at(-1)!.items, [{ ...answer('a', `version 499${'.'.repeat(500)}`), startedAt: 7 }])
})

test('a saved row and the end of a saved turn stay, and what was heard late is behind them', () => {
  const heard = letGo(saved()), id = turnId('saved')
  heard.hear({ type: 'item/completed', sessionId: ID, turnId: id, item: command('two', '[cut]', 'completed') })
  heard.hear({ type: 'item/completed', sessionId: ID, turnId: id, item: answer('three', 'Late') })
  heard.hear({ type: 'turn/completed', sessionId: ID, turn: { id, status: 'failed', error: { message: 'told otherwise' }, durationMs: 5, items: [] } })
  const [turn] = heard.on(saved()).turns
  assert.deepEqual(turn!.items, [...saved().turns[0]!.items, answer('three', 'Late')])
  assert.equal(turn!.status, 'completed')
  assert.equal(turn!.durationMs, 5, 'only what the copy leaves out is taken')
})

test('the record that is told last before new words is the one that is weighed', () => {
  const heard = letGo(saved()), first = saved(), last = saved()
  heard.tell({ ...first, turns: [], itemsLoaded: false }, false)
  assert.equal(heard.told, null, 'a list row tells nothing of the past')
  heard.tell(first, false); heard.tell(last, true)
  assert.equal(heard.told!.session, last)
  heard.hear({ type: 'turn/started', sessionId: ID, turn: { id: turnId('new'), status: 'inProgress', items: [] } })
  heard.tell(first, false)
  assert.equal(heard.told!.session, last)
})
