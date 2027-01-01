import assert from 'node:assert/strict'
import { test } from 'node:test'

import { carryOnFor, DEFAULT_CARRY_ON, type ModelInfo } from '@harnessdesk/protocol'

import {
  CARRY_ON_HOPS,
  chooseModel,
  decide,
  limitCauseOf,
  modelNameOf,
  type CarryOnCandidate,
  type DecideInput,
} from '../src/carry-on/decide.js'

/** The table of the design's §11.1, against the pure decision. Rows 18 and on are seats (piece D). */

const NOW = 1_000_000_000
const HOUR = 60 * 60 * 1000

const sibling = (over: Partial<CarryOnCandidate> = {}): CarryOnCandidate => ({
  runtime: 'codex-2', agent: 'codex', name: 'Codex', account: 'personal', tier: 0, resetsAt: NOW + 3 * HOUR,
  sameThread: true, gateway: false, signedIn: true, resume: true, ...over,
})
const other = (over: Partial<CarryOnCandidate> = {}): CarryOnCandidate => ({
  runtime: 'claude', agent: 'claude', name: 'Claude Code', tier: 0, resetsAt: NOW + 2 * HOUR,
  sameThread: false, gateway: false, signedIn: true, resume: true, ...over,
})
const third = (over: Partial<CarryOnCandidate> = {}): CarryOnCandidate => other({ runtime: 'cursor', agent: 'cursor', name: 'Third', ...over })
const input = (over: Partial<DecideInput> = {}): DecideInput => ({
  choice: 'handoff', from: 'desk', otherAgents: true, stuck: { runtime: 'codex', agent: 'codex' }, resetsAt: null,
  candidates: [], tried: [], hops: 0, mayWork: ['codex-2', 'codex-3', 'claude', 'claude-2', 'cursor'], ...over,
})
const pick = (target: string, over: Partial<DecideInput> = {}): DecideInput => input({ choice: 'switch', target, ...over })

test('1: ask offers another agent first, the same agent’s other account last, and the wait when a reset is known', () => {
  const second = other({ runtime: 'claude-2', resetsAt: NOW + 6 * HOUR })
  const action = decide(input({ choice: 'ask', candidates: [sibling(), other(), second], resetsAt: NOW + HOUR }), NOW)
  assert.equal(action.kind, 'ask')
  if (action.kind !== 'ask') return
  assert.equal(action.target?.runtime, 'claude')
  assert.equal(action.mode, 'handoff')
  assert.deepEqual(action.others.map(one => one.runtime), ['claude-2', 'codex-2'])
  assert.equal(action.wait, true)
  assert.equal(action.scope, 'desk')
  const alone = decide(input({ choice: 'ask', candidates: [sibling()] }), NOW)
  assert.ok(alone.kind === 'ask' && alone.target === null && alone.others[0]?.runtime === 'codex-2', 'on its own it is still only in the list')
})

test('2: another account over the same store, picked by the person, keeps the thread', () => {
  assert.deepEqual(decide(pick('codex-2', { candidates: [sibling()] }), NOW), { kind: 'move', target: sibling(), mode: 'sameThread', picked: true })
})

test('3: one with its own conversations is a handoff, even of the same agent', () => {
  const own = sibling({ tier: 1, sameThread: false, resetsAt: null })
  assert.deepEqual(decide(pick('codex-2', { candidates: [own] }), NOW), { kind: 'move', target: own, mode: 'handoff', picked: true })
})

test('no rule takes another account of the same agent: with room only there, it asks', () => {
  const far = NOW + 8 * HOUR
  for (const resetsAt of [null, far]) {
    const action = decide(input({ candidates: [sibling()], resetsAt }), NOW)
    assert.ok(action.kind === 'ask' && action.target === null && action.others[0]?.runtime === 'codex-2' && action.wait === (resetsAt !== null))
  }
  const both = decide(input({ candidates: [sibling(), other()], resetsAt: far }), NOW)
  assert.deepEqual(both, { kind: 'move', target: other(), mode: 'handoff' })
  // And an answer that names nobody takes what the card offered first, never the account.
  assert.ok(decide(input({ choice: 'switch', candidates: [sibling()] }), NOW).kind === 'stop')
  assert.deepEqual(decide(input({ choice: 'switch', candidates: [sibling(), other()] }), NOW), { kind: 'move', target: other(), mode: 'handoff', picked: true })
})

test('a rule hands over only to an agent that may work now, and asks about one that may not', () => {
  const resetsAt = NOW + 8 * HOUR
  const asked = decide(input({ candidates: [other()], resetsAt, mayWork: [] }), NOW)
  assert.ok(asked.kind === 'ask' && asked.target?.runtime === 'claude' && asked.wait)
  const unread = decide({ ...input({ candidates: [other()] }), mayWork: undefined }, NOW)
  assert.equal(unread.kind, 'ask', 'not knowing is not a yes')
  const action = decide(input({ candidates: [other(), third({ resetsAt: NOW + 3 * HOUR })], resetsAt, mayWork: ['cursor'] }), NOW)
  assert.ok(action.kind === 'move' && action.target.runtime === 'cursor')
  // The person's own answer is its yes.
  assert.equal(decide(pick('claude', { candidates: [other()], mayWork: [] }), NOW).kind, 'move')
})

test('4 and 5: the rule does what it says, however soon the reset', () => {
  for (const hours of [1, 8]) assert.deepEqual(decide(input({ candidates: [sibling(), other()], resetsAt: NOW + hours * HOUR }), NOW),
    { kind: 'move', target: other(), mode: 'handoff' })
  // With nobody to hand it to, a known reset is waited for.
  assert.deepEqual(decide(input({ candidates: [other({ tier: 3 })], resetsAt: NOW + HOUR }), NOW), { kind: 'wait', resetsAt: NOW + HOUR })
})

test('6: with other agents off, none is offered, and a rule that needs one asks', () => {
  assert.deepEqual(carryOnFor({ onLimit: 'handoff', otherAgents: false }, {}), { choice: 'ask', from: 'desk' })
  assert.deepEqual(carryOnFor({ onLimit: 'stop', otherAgents: false }, { whenOut: 'handoff' }), { choice: 'ask', from: 'agent' })
  const action = decide(input({ choice: 'ask', otherAgents: false, candidates: [other(), sibling()], resetsAt: NOW + 8 * HOUR }), NOW)
  assert.ok(action.kind === 'ask' && action.target === null && action.others.map(one => one.runtime).join() === 'codex-2')
})

test('7: nothing with room and no reset is exhausted', () => {
  const action = decide(input(), NOW)
  assert.equal(action.kind, 'stop')
  if (action.kind === 'stop') { assert.equal(action.phase, 'exhausted'); assert.match(action.note, /no other account or agent has room/) }
})

test('8: an API-key account is never taken automatically, though the card lists it', () => {
  const gateway = other({ gateway: true })
  for (const choice of ['handoff', 'ask'] as const) {
    const asked = decide(input({ choice, candidates: [gateway] }), NOW)
    assert.ok(asked.kind === 'ask' && asked.target === null && asked.others.some(one => one.runtime === gateway.runtime))
  }
})

test('9: with no other agent at all, a far reset is waited for; a signed-out one is asked about', () => {
  assert.deepEqual(decide(input({ resetsAt: NOW + 8 * HOUR }), NOW), { kind: 'wait', resetsAt: NOW + 8 * HOUR })
  const action = decide(input({ candidates: [other({ signedIn: false })], resetsAt: NOW + 8 * HOUR }), NOW)
  assert.ok(action.kind === 'ask' && action.target === null)
})

test('10: wait with no reset known stops, and says why', () => {
  const action = decide(input({ choice: 'wait' }), NOW)
  assert.equal(action.kind, 'stop')
  if (action.kind === 'stop') { assert.equal(action.phase, 'stopped'); assert.match(action.note, /no reset time/) }
})

test('11: stop stops, whatever has room', () => {
  const action = decide(input({ choice: 'stop', candidates: [sibling(), other()], resetsAt: NOW + HOUR }), NOW)
  assert.equal(action.kind, 'stop')
  if (action.kind === 'stop') assert.equal(action.phase, 'stopped')
})

test('12: an agent set to continue with another one does, even under a desk-wide ask', () => {
  const rule = carryOnFor({ ...DEFAULT_CARRY_ON, onLimit: 'ask' }, { whenOut: 'handoff' })
  assert.deepEqual(rule, { choice: 'handoff', from: 'agent' })
  assert.deepEqual(decide(input({ ...rule, candidates: [other()] }), NOW), { kind: 'move', target: other(), mode: 'handoff' })
})

test('13: an agent with no rule of its own follows the desk', () => {
  const rule = carryOnFor({ ...DEFAULT_CARRY_ON, onLimit: 'handoff' }, {})
  assert.deepEqual(rule, { choice: 'handoff', from: 'desk' })
  assert.equal(carryOnFor({ ...DEFAULT_CARRY_ON, onLimit: 'handoff' }, { whenOut: 'sometimes' }).from, 'desk')
  assert.deepEqual(decide(input({ ...rule, candidates: [other()] }), NOW), { kind: 'move', target: other(), mode: 'handoff' })
})

test('14: a model the sibling does not list becomes its default, and the marker says so', () => {
  const models = [
    { id: 'gpt-small', displayName: 'Small', isDefault: true },
    { id: 'gpt-secret', displayName: 'Secret', hidden: true },
  ] as unknown as ModelInfo[]
  assert.deepEqual(chooseModel('gpt-large', models, true), { model: 'gpt-small', note: 'gpt-large is not on this account; using Small' })
  assert.equal(chooseModel('gpt-large', models, true, 'Large').note, 'Large is not on this account; using Small')
  assert.deepEqual(chooseModel('gpt-small', models, true), { model: 'gpt-small' })
  // Never a hidden one, even when it is the id the conversation was on.
  assert.equal(chooseModel('gpt-secret', models, true).model, 'gpt-small')
  // Across agents, ids do not carry: the target's default, without a note.
  assert.deepEqual(chooseModel('gpt-small', models, false), { model: 'gpt-small' })
})

test('a model is said by its name, an alias by the model it stands for, and a bare default not at all', () => {
  const models = [
    { id: 'default', displayName: 'Default (recommended)', isDefault: true, aliasOf: 'opus' },
    { id: 'opus', displayName: 'Opus 5' },
  ] as unknown as ModelInfo[]
  assert.equal(modelNameOf(models, 'opus'), 'Opus 5')
  assert.equal(modelNameOf(models, 'default'), 'Opus 5')
  assert.equal(modelNameOf([{ ...models[0]!, aliasOf: undefined } as unknown as ModelInfo], 'default'), undefined)
  assert.equal(modelNameOf([], 'default'), undefined)
  assert.equal(modelNameOf(models, 'opus-next'), 'opus-next', 'one the desk has no name for keeps its own')
  assert.equal(modelNameOf(models, undefined), undefined)
})

test('15: three hops is the cap for a rule, not for the person', () => {
  const action = decide(input({ candidates: [other()], hops: CARRY_ON_HOPS }), NOW)
  assert.equal(action.kind, 'stop')
  if (action.kind === 'stop') assert.equal(action.phase, 'exhausted')
  assert.equal(decide(pick('claude', { candidates: [other()], hops: CARRY_ON_HOPS }), NOW).kind, 'move')
  // And a candidate already tried is not taken again, by either.
  assert.equal(decide(input({ candidates: [other()], tried: ['claude'] }), NOW).kind, 'stop')
  assert.equal(decide(pick('claude', { candidates: [other()], tried: ['claude'] }), NOW).kind, 'stop')
})

test('16: a rate limit the meter does not confirm is a throttle, not an incident', () => {
  assert.equal(limitCauseOf({ code: 'rateLimit' }, { reached: false, blocked: false }), 'throttle')
  assert.equal(limitCauseOf({ code: 'rateLimit' }, null), 'throttle')
  // A refusal the adapter read as the account's billing is its own cause: no reset to wait for (blind test sam-26).
  assert.equal(limitCauseOf({ code: 'credits', billing: true }, null), 'billing')
  assert.equal(limitCauseOf({ code: 'credits' }, null), 'credits')
  assert.equal(limitCauseOf({ code: 'rateLimit' }, { reached: true, blocked: false }), 'rateLimit')
  // A reset further off than a throttle lasts is a window's, with no retries first; one of minutes is the throttle's own.
  assert.equal(limitCauseOf({ code: 'rateLimit', resetsAt: NOW + 3 * HOUR }, null, NOW), 'rateLimit')
  assert.equal(limitCauseOf({ code: 'rateLimit', resetsAt: NOW + 45_000 }, null, NOW), 'throttle')
  assert.equal(limitCauseOf({ code: 'credits' }, null), 'credits')
  assert.equal(limitCauseOf({ code: 'credits', retrying: true }, null), null)
  assert.equal(limitCauseOf({ code: 'network' }, { reached: true, blocked: true }), null)
})

test('17: no code at all is a limit only when a fresh meter reads blocked', () => {
  assert.equal(limitCauseOf({}, { reached: true, blocked: true }), 'blocked')
  assert.equal(limitCauseOf({}, { reached: false, blocked: false }), null)
  assert.equal(limitCauseOf({}, null), null)
  // And a limit read that way is carried on like any other.
  assert.equal(decide(input({ candidates: [other()] }), NOW).kind, 'move')
})

test('tier 0 is ranked by the soonest reset', () => {
  const later = third({ resetsAt: NOW + 4 * HOUR })
  const sooner = other({ runtime: 'claude', resetsAt: NOW + HOUR })
  const action = decide(input({ candidates: [later, sooner] }), NOW)
  assert.ok(action.kind === 'move' && action.target.runtime === 'claude')
})

test('a person’s pick on the card may spend a nearly-out or API-key account, never a signed-out one', () => {
  const nearly = sibling({ tier: 2 })
  assert.deepEqual(decide(pick('codex-2', { candidates: [nearly] }), NOW), { kind: 'move', target: nearly, mode: 'sameThread', picked: true })
  assert.equal(decide(pick('codex-2', { candidates: [sibling({ signedIn: false })] }), NOW).kind, 'stop')
})

test('an agent stands for one account, the first signed in, and one that ran out before takes no second', () => {
  const second = other({ runtime: 'claude-2', resetsAt: NOW + HOUR })
  const both = decide(input({ candidates: [other(), second] }), NOW)
  assert.ok(both.kind === 'move' && both.target.runtime === 'claude', 'not the one that resets sooner')
  const out = decide(input({ candidates: [other({ tier: 3 }), second] }), NOW)
  assert.ok(out.kind === 'ask' && out.target === null && out.others.map(one => one.runtime).join() === 'claude-2', 'its first is out, so the agent is')
  const signedOut = decide(input({ candidates: [other({ signedIn: false }), second] }), NOW)
  assert.ok(signedOut.kind === 'move' && signedOut.target.runtime === 'claude-2', 'the only one of the two that is signed in')
  // It ran out on the first agent, went to the second and ran out there: the first agent's other account is the person's.
  const later = { stuck: { runtime: 'claude', agent: 'claude' }, tried: ['codex', 'claude'], candidates: [other({ runtime: 'codex', agent: 'codex', tier: 3 }), sibling()] }
  const back = decide(input(later), NOW)
  assert.ok(back.kind === 'ask' && back.target === null && back.others.map(one => one.runtime).join() === 'codex-2')
  assert.equal(decide(input({ ...later, choice: 'switch' }), NOW).kind, 'stop', 'nor by an answer that names nobody')
  // Also when the account it ran out on is gone since, and only the agent's name is left.
  const gone = decide(input({ ...later, candidates: [sibling()], before: ['codex'] }), NOW)
  assert.ok(gone.kind === 'ask' && gone.target === null && gone.others.map(one => one.runtime).join() === 'codex-2')
  const on = decide(input({ ...later, candidates: [...later.candidates, third()] }), NOW)
  assert.ok(on.kind === 'move' && on.target.runtime === 'cursor')
})

test('a person’s pick that has since run out is not taken', () => {
  const out = sibling({ tier: 3 })
  assert.equal(decide(pick('codex-2', { candidates: [out] }), NOW).kind, 'stop')
  // And the card does not offer it.
  const asked = decide(input({ choice: 'ask', candidates: [out, other()] }), NOW)
  assert.ok(asked.kind === 'ask' && !asked.others.some(one => one.runtime === 'codex-2') && asked.target?.runtime !== 'codex-2')
})

test('18: a seat skips a candidate its run refuses for independence, and takes the next', () => {
  const clash = other({ refused: 'it shares a provider with the work this seat must be independent of' })
  const next = third()
  const action = decide(input({ candidates: [clash, next] }), NOW)
  assert.ok(action.kind === 'move' && action.target.runtime === next.runtime, 'the refused one is passed over')
  // A card never offers a refused candidate either.
  const asked = decide(input({ choice: 'ask', candidates: [clash, next] }), NOW)
  assert.ok(asked.kind === 'ask' && asked.target?.runtime === next.runtime && !asked.others.some(one => one.runtime === clash.runtime))
  // Nobody left: the seat stays stopped.
  assert.equal(decide(input({ candidates: [clash] }), NOW).kind, 'stop')
})

test('19: a seat whose run is at its budget gets no switch, whatever the rule', () => {
  for (const choice of ['handoff', 'switch', 'ask', 'wait'] as const) {
    assert.deepEqual(decide(input({ choice, overBudget: true, candidates: [sibling()], resetsAt: NOW + HOUR }), NOW),
      { kind: 'stop', phase: 'stopped', note: 'Run budget reached' })
  }
})
