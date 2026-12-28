import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'
const start = (params: unknown) => parseClientMessage({ id: 1, method: 'workspace/session/start', params })
test('phone start accepts a worktree choice and keeps checkout controls at the desk', () => {
  assert.doesNotThrow(() => start({ text: 'Hello', project: 'acme', worktree: true }))
  for (const params of [{ worktree: 'true' }, { worktree: { branch: 'main' } }, { worktree: true, base: 'main' }, { worktree: true, root: '/tmp/project' }]) {
    assert.throws(() => start({ text: 'Hello', project: 'acme', ...params }), ValidationError)
  }
})
test('phone start validates optional model and effort while rejecting hidden controls', () => {
  assert.doesNotThrow(() => start({ text: 'Hello', model: 'model-one', effort: 'extra' }))
  assert.doesNotThrow(() => start({ text: 'Hello', effort: 'low' }))
  assert.doesNotThrow(() => start({ text: 'Hello', agent: 'fake-agent', model: 'model-one' }))
  for (const params of [{ agent: '' }, { agent: 2 }, { agent: 'x'.repeat(121) }, { model: '' }, { model: 1 }, { model: 'x'.repeat(301) }, { effort: 'xhigh' }, { effort: false }, { permissions: 'always' }]) {
    assert.throws(() => start({ text: 'Hello', ...params }), ValidationError)
  }
})
test('phone start takes permission picks as option ids to choice values, bounded', () => {
  assert.doesNotThrow(() => start({ text: 'Hello', permissions: { approvals: 'untrusted' } }))
  assert.doesNotThrow(() => start({ text: 'Hello', permissions: { approvals: 'untrusted', permissions: ':workspace' } }))
  const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`option-${i}`, 'ask']))
  for (const permissions of [{ approvals: '' }, { approvals: 1 }, { approvals: true }, { approvals: 'x'.repeat(121) }, { [' ']: 'ask' }, { ['x'.repeat(121)]: 'ask' }, nine, ['ask']]) {
    assert.throws(() => start({ text: 'Hello', permissions }), ValidationError)
  }
})

test('phone start refuses a permission pick keyed __proto__ rather than letting it vanish', () => {
  // The shape a phone's JSON arrives in: `__proto__` is an own key here, as JSON.parse leaves it.
  const permissions = JSON.parse('{"__proto__":"never","approvals":"untrusted"}')
  assert.throws(() => start({ text: 'Hello', permissions }), ValidationError)
  assert.throws(() => start({ text: 'Hello', permissions: JSON.parse('{"constructor":"never"}') }), ValidationError)
})
