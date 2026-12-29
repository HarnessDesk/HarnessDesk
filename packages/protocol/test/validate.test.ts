import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ValidationError,
  arrayOf,
  isKnownMethod,
  isString,
  knownMethods,
  literalUnion,
  nameChatsOf,
  optional,
  parseClientMessage,
  shape,
  tryParse,
  type ApprovalDecision,
} from '../src/index.js'

test('shape validates listed keys and passes unknown ones through', () => {
  const validator = shape({ a: isString, b: optional(isString) })
  const parsed = validator({ a: 'x', extra: 1 }) as Record<string, unknown>
  assert.equal(parsed['a'], 'x')
  assert.equal(parsed['extra'], 1, 'forward compatibility: unknown fields survive')
})

test('validation errors carry the failing path', () => {
  const validator = shape({ nested: shape({ value: isString }) })
  const result = tryParse(validator, { nested: { value: 5 } }, 'root')
  assert.equal(result.ok, false)
  assert.ok(result.ok === false && result.error instanceof ValidationError)
  assert.match(result.ok === false ? result.error.message : '', /root\.nested\.value/)
})

test('arrayOf reports the failing index', () => {
  const result = tryParse(arrayOf(isString), ['a', 2], 'items')
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.error.message : '', /items\[1\]/)
})

test('literalUnion rejects values outside the set', () => {
  const validator = literalUnion('a', 'b')
  assert.equal(validator('a'), 'a')
  assert.throws(() => validator('c'), ValidationError)
})

test('the method table is the allowlist', () => {
  assert.ok(knownMethods.length > 0)
  assert.equal(isKnownMethod('turn/send'), true)
  assert.equal(isKnownMethod('turn/definitely-not-real'), false)
})

test('git merge validates an optional destination branch', () => {
  const request = {id:1, method:'git/merge', params:{root:'/workspace/demo', ref:'main', expectedBranch:'main'}}
  assert.equal(parseClientMessage(request).method, 'git/merge')
  assert.throws(() => parseClientMessage({...request, params:{...request.params, expectedBranch:42}}), ValidationError)
})

test('a phone approval allows once or for the session only: any other scope is refused at the wire', () => {
  const request = { id: 1, method: 'workspace/approval/decide', params: { id: 'ap-1', session: 's1', allow: true } }
  assert.equal(parseClientMessage(request).method, 'workspace/approval/decide')
  for (const scope of ['once', 'session']) assert.equal(parseClientMessage({ ...request, params: { ...request.params, scope } }).method, 'workspace/approval/decide')
  // null reads as absent, which is Allow once, as before.
  for (const scope of ['always', 'forever', '', 'Session', 1, ['session'], { scope: 'session' }]) {
    assert.throws(() => parseClientMessage({ ...request, params: { ...request.params, scope } }), ValidationError, JSON.stringify(scope))
  }
})

test('a phone deny can carry a reason of typed text, never an empty or overlong one (#2702)', () => {
  const request = { id: 1, method: 'workspace/approval/decide', params: { id: 'ap-1', session: 's1', allow: false } }
  assert.equal(parseClientMessage({ ...request, params: { ...request.params, reason: 'Use the staging database instead.' } }).method, 'workspace/approval/decide')
  assert.equal(parseClientMessage({ ...request, params: { ...request.params, reason: 'x'.repeat(10_000) } }).method, 'workspace/approval/decide')
  for (const reason of ['', '   ', 'x'.repeat(10_001), 1, ['why'], { text: 'why' }]) {
    assert.throws(() => parseClientMessage({ ...request, params: { ...request.params, reason } }), ValidationError, JSON.stringify(reason).slice(0, 40))
  }
})

test('parseClientMessage accepts a well-formed request', () => {
  const message = parseClientMessage({
    id: 7,
    method: 'turn/send',
    params: { runtime: 'r', sessionId: 's1', input: [{ type: 'text', text: 'hi' }] },
  })
  assert.equal(message.method, 'turn/send')
  assert.equal(message.id, 7)
})

test('parseClientMessage rejects unknown methods and bad params', () => {
  assert.throws(
    () => parseClientMessage({ id: 1, method: 'evil/method', params: {} }),
    /unknown method/,
  )
  assert.throws(
    () => parseClientMessage({ id: 1, method: 'turn/send', params: { runtime: 'r', sessionId: 's1' } }),
    ValidationError,
  )
  // A session id alone does not name a conversation; the runtime is required.
  assert.throws(
    () =>
      parseClientMessage({
        id: 1,
        method: 'turn/send',
        params: { sessionId: 's1', input: [{ type: 'text', text: 'hi' }] },
      }),
    /runtime/,
  )
  assert.throws(() => parseClientMessage({ method: 'turn/interrupt', params: {} }), ValidationError)
})

/**
 * Every user verb the board has, at the wire.
 *
 * This table is a second copy of a union that already exists in `wire.ts`, and
 * nothing makes the two agree. `block` was added to the type, the host, the
 * store and the surface, and left out of here — so the app looked finished,
 * every test above the transport passed, and the running host refused the
 * request. The refusal arrived as "the board is as it was", which is true and
 * tells nobody anything. Only the app running against a real host found it.
 */
test('the board takes every verb the user has, and no others', () => {
  for (const action of ['reopen', 'abandon', 'done', 'release', 'block']) {
    const message = parseClientMessage({
      id: 1,
      method: 'team/intent',
      params: { room: 'room-1', id: 3, action },
    })
    assert.equal((message.params as { action: string }).action, action)
  }
  // The reason `block` carries, and the refusal for a verb nobody has.
  const withReason = parseClientMessage({
    id: 1,
    method: 'team/intent',
    params: { room: 'room-1', id: 3, action: 'block', reason: 'waiting on the rename' },
  })
  assert.equal((withReason.params as { reason?: string }).reason, 'waiting on the rename')
  assert.throws(
    () => parseClientMessage({ id: 1, method: 'team/intent', params: { room: 'room-1', id: 3, action: 'delete' } }),
    ValidationError,
  )
})

test('approval decisions validate their branch', () => {
  const message = parseClientMessage({
    id: 2,
    method: 'approval/respond',
    params: { runtime: 'r', sessionId: 's', approvalId: 'a', decision: { type: 'option', optionId: 'accept' } },
  })
  assert.equal(message.method, 'approval/respond')
  assert.throws(
    () =>
      parseClientMessage({
        id: 3,
        method: 'approval/respond',
        params: { runtime: 'r', sessionId: 's', approvalId: 'a', decision: { type: 'nope' } },
      }),
    /unknown type/,
  )
})

test('a typed answer travels beside the chosen ones: strings only, bounded, blanks dropped', () => {
  const respond = (decision: unknown) => (parseClientMessage({
    id: 4,
    method: 'approval/respond',
    params: { runtime: 'r', sessionId: 's', approvalId: 'a', decision },
  }).params as { decision: ApprovalDecision }).decision
  const decision = respond({ type: 'answers', answers: { q0: [] }, text: { q0: 'Use the staging bucket', q1: '   ' } })
  assert.deepEqual(decision.type === 'answers' ? decision.text : null, { q0: 'Use the staging bucket' })
  // Without it, as every older client sends, the decision is what it always was.
  const plain = respond({ type: 'answers', answers: { q0: ['1'] } })
  assert.equal(plain.type === 'answers' ? plain.text : 'missing', undefined)
  assert.throws(() => respond({ type: 'answers', answers: {}, text: { q0: 3 } }), /expected string/)
  assert.throws(() => respond({ type: 'answers', answers: {}, text: ['typed'] }), ValidationError)
  assert.throws(() => respond({ type: 'answers', answers: {}, text: { q0: 'x'.repeat(10_001) } }), /at most 10000 characters/)
  assert.throws(() => respond({ type: 'answers', answers: {}, text: { '': 'typed' } }), /question id/)
  assert.throws(
    () => respond({ type: 'answers', answers: {}, text: Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`q${index}`, 'typed'])) }),
    /at most 64 typed answers/,
  )
})

test('team/handout carries a template and per-member values, and is refused without its list', () => {
  const message = parseClientMessage({
    id: 7,
    method: 'team/handout',
    params: {
      room: 'room-1',
      template: 'Take card #{{card}} — {{title}}.',
      recipients: [
        { runtime: 'cursor', sessionId: 's1', vars: { card: '1', title: 'Audit /about' } },
        { runtime: 'cursor', sessionId: 's2' },
      ],
    },
  })
  assert.equal(message.method, 'team/handout')
  assert.throws(
    () => parseClientMessage({ id: 8, method: 'team/handout', params: { room: 'room-1', template: 'x' } }),
    ValidationError,
  )
  assert.throws(
    () =>
      parseClientMessage({
        id: 9,
        method: 'team/handout',
        params: { room: 'room-1', template: 'x', recipients: [{ runtime: 'cursor', sessionId: 's1', vars: { card: 1 } }] },
      }),
    ValidationError,
  )
})

test('session/goal carries a null objective through, which is how a goal is cleared', () => {
  // #25: optional(isString) turned null into undefined, and the Codex adapter clears only on null.
  const goal = (objective: unknown) =>
    (parseClientMessage({ id: 1, method: 'session/goal', params: { runtime: 'codex', sessionId: 's-1', objective } }).params as {
      objective: unknown
    }).objective
  assert.equal(goal(null), null)
  assert.equal(goal('ship the retry change'), 'ship the retry change')
})

test('session/goal without an objective is refused rather than read as one', () => {
  // Round 1 of #158: `undefined` is not `null`, so an omitted objective reached the adapter as a goal to set with none.
  assert.throws(
    () => parseClientMessage({ id: 1, method: 'session/goal', params: { runtime: 'codex', sessionId: 's-1' } }),
    /objective/,
  )
})


test('runtime Inbox occurrences validate their count, tone and structured details', () => {
  const entry = { id: 'content:config', contentKey: 'content:config', kind: 'runtime:config', title: 'Ignored settings', tone: 'warning', at: 1, count: 2, settings: ['features.demo'] }
  assert.equal(parseClientMessage({ id: 1, method: 'app/inbox/keepInfo', params: { entry } }).method, 'app/inbox/keepInfo')
  for (const invalid of [{ count: Number.NaN }, { count: 0 }, { count: -1 }, { count: 1.5 }, { tone: 'red' }, { settings: [1] }]) {
    assert.throws(() => parseClientMessage({ id: 1, method: 'app/inbox/keepInfo', params: { entry: { ...entry, ...invalid } } }), ValidationError)
  }
})


test('cached notice writes validate the prior Inbox and policy snapshots', () => {
  const params = { patch: { inbox: [] }, noticeBase: { inbox: [{ id: 'old' }], noticePolicy: { muted: [] } } }
  assert.deepEqual(parseClientMessage({ id: 1, method: 'app/state/set', params }).params, params)
  for (const noticeBase of [{ inbox: {} }, { inbox: [null] }, { noticePolicy: [] }]) {
    assert.throws(() => parseClientMessage({ id: 1, method: 'app/state/set', params: { ...params, noticeBase } }), ValidationError)
  }
})

test('phone photos accept bounded JPEG data only and questions do not carry approval grants', () => {
  const request = (images: string[]) => ({ id: 1, method: 'workspace/session/start', params: { text: 'Describe', images } })
  assert.doesNotThrow(() => parseClientMessage(request(['/9j/AA=='])))
  for (const input of [[], ['file:///tmp/example'], ['https://example.com/test'], Array(5).fill('/9j/AA=='), ['/9j/' + 'a'.repeat(560_000)]])
    assert.throws(() => parseClientMessage(request(input)))
  const params = { id: 'ask', session: 'agent:session', answers: [{ choices: ['1'] }] }
  assert.doesNotThrow(() => parseClientMessage({ id: 2, method: 'workspace/question/answer', params }))
  assert.throws(() => parseClientMessage({ id: 2, method: 'workspace/question/answer', params: { ...params, allow: true } }))
})

test('whether chats are named automatically is on or off, and on where nobody chose', () => {
  assert.deepEqual([{}, { nameChats: true }, { nameChats: false }].map(nameChatsOf), [true, true, false])
  for (const nameChats of [true, false]) parseClientMessage({ id: 1, method: 'app/state/set', params: { patch: { nameChats } } })
  assert.throws(() => parseClientMessage({ id: 1, method: 'app/state/set', params: { patch: { nameChats: 'no' } } }), ValidationError)
})
