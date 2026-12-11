import assert from 'node:assert/strict'
import { test } from 'node:test'

import { allowedAgents, withheldFor } from '../src/grants/delegate.js'

test('a role\'s ask list met with a grant\'s delegate: any keeps the role, a list narrows it, never widens it', () => {
  assert.deepEqual(allowedAgents(['b', 'c'], 'any'), ['b', 'c'])
  assert.deepEqual(allowedAgents(['b', 'c'], ['c', 'd']), ['c'])
  assert.deepEqual(allowedAgents(['b'], []), [])
})

test('ask_agent stays withheld wherever it is today, and is also withheld when the meet is empty', () => {
  assert.deepEqual(withheldFor(['ask_agent'], 'any', null), ['ask_agent'])
  assert.deepEqual(withheldFor(['ask_agent'], ['b'], null), ['ask_agent'], 'a grant never offers what a chat lacks')
  assert.deepEqual(withheldFor([], 'any', ['b']), [])
  assert.deepEqual(withheldFor([], ['b'], ['b']), [])
  assert.deepEqual(withheldFor([], ['c'], ['b']), ['ask_agent'])
  assert.deepEqual(withheldFor([], [], ['b']), ['ask_agent'])
})
