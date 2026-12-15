import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NdjsonDecoder, encodeLine } from '../src/index.js'

test('decodes several messages from one chunk', () => {
  const decoder = new NdjsonDecoder()
  const out = decoder.push('{"a":1}\n{"a":2}\n')
  assert.deepEqual(out, [{ a: 1 }, { a: 2 }])
  assert.equal(decoder.pending, 0)
})

test('holds a partial line until its newline arrives', () => {
  const decoder = new NdjsonDecoder()
  assert.deepEqual(decoder.push('{"a":'), [])
  assert.ok(decoder.pending > 0)
  assert.deepEqual(decoder.push('1}\n'), [{ a: 1 }])
  assert.equal(decoder.pending, 0)
})

test('a message split across many chunks survives', () => {
  const decoder = new NdjsonDecoder()
  const line = encodeLine({ big: 'y'.repeat(5000) })
  const collected: unknown[] = []
  for (let i = 0; i < line.length; i += 97) {
    collected.push(...decoder.push(line.slice(i, i + 97)))
  }
  assert.equal(collected.length, 1)
  assert.equal((collected[0] as { big: string }).big.length, 5000)
})

test('a malformed line is reported and skipped without losing the stream', () => {
  const malformed: string[] = []
  const decoder = new NdjsonDecoder({ onMalformedLine: (line) => malformed.push(line) })
  const out = decoder.push('not json\n{"a":1}\n')
  assert.deepEqual(out, [{ a: 1 }])
  assert.deepEqual(malformed, ['not json'])
})

test('blank lines are ignored', () => {
  const decoder = new NdjsonDecoder()
  assert.deepEqual(decoder.push('\n\n{"a":1}\n\n'), [{ a: 1 }])
})

test('a line past the limit is skipped to its newline, reported once, and the stream goes on', () => {
  const seen: [string, number][] = []
  const decoder = new NdjsonDecoder({ maxLineBytes: 64, onOversizedLine: (head, size) => seen.push([head, size]) })
  assert.deepEqual(decoder.push(`{"id":7,"result":"${'z'.repeat(80)}`), [])
  assert.deepEqual(decoder.push('z'.repeat(40)), [], 'the rest of the long line is dropped, not buffered')
  assert.deepEqual(decoder.push('"}\n{"a":1}\n'), [{ a: 1 }])
  assert.equal(seen.length, 1)
  assert.match(seen[0]![0], /^\{"id":7,"result":/)
  assert.equal(seen[0]![1], 18 + 80 + 40 + 2)
})

test('complete lines arriving together never count as one long line', () => {
  const decoder = new NdjsonDecoder({ maxLineBytes: 64, onOversizedLine: () => assert.fail('no line was long') })
  const line = `{"a":"${'x'.repeat(40)}"}\n`
  assert.equal(decoder.push(line.repeat(4)).length, 4)
})

test('encodeLine round-trips through the decoder', () => {
  const decoder = new NdjsonDecoder()
  const value = { method: 'thread/started', params: { nested: { text: 'has\nnewline' } } }
  assert.deepEqual(decoder.push(encodeLine(value)), [value])
})
