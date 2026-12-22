import { test } from 'node:test'
import assert from 'node:assert/strict'

import { copyToolArguments } from '../src/index.js'

test('a copy of a call\'s arguments shares nothing with the original', () => {
  const original = { order: { item: 'A', sizes: [1, { n: 2 }] }, note: null, when: new Date(5) }
  const copy = copyToolArguments(original)
  assert.deepEqual(copy, original)
  original.order.item = 'B'
  ;(original.order.sizes[1] as { n: number }).n = 9
  original.when.setTime(6)
  assert.deepEqual(copy, { order: { item: 'A', sizes: [1, { n: 2 }] }, note: null, when: new Date(5) })
})

test('arguments nested deeper than a recursive copy can go are copied', () => {
  const deep: unknown = JSON.parse('['.repeat(20_000) + '0' + ']'.repeat(20_000))
  let depth = 0
  for (let at = copyToolArguments(deep); Array.isArray(at); at = at[0]) depth++
  assert.equal(depth, 20_000)
})

test('a key named __proto__ stays a key, and a repeated value stays one value', () => {
  const copy = copyToolArguments(JSON.parse('{"__proto__":{"admin":true},"a":1}')) as Record<string, unknown>
  assert.equal(Object.getPrototypeOf(copy), Object.prototype)
  assert.deepEqual(Object.keys(copy), ['__proto__', 'a'])
  assert.equal(copy['admin'], undefined)
  const shared = { n: 1 }, twice = copyToolArguments({ a: shared, b: shared })
  assert.equal(twice.a, twice.b)
  assert.notEqual(twice.a, shared)
})
