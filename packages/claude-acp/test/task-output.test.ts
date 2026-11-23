import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { readTaskOutput } from '../src/task-output.js'
import { scratch } from './scratch.js'

const dir = scratch('claude-task-output-')

test('snapshots see appends, empty files and truncation of the same log', () => {
  const file = join(dir, 'growing.output')
  assert.equal(readTaskOutput(file), null)
  writeFileSync(file, '')
  assert.deepEqual(readTaskOutput(file), { text: '', truncated: false })
  appendFileSync(file, 'ready\n')
  assert.deepEqual(readTaskOutput(file), { text: 'ready\n', truncated: false })
  appendFileSync(file, 'reload\n')
  assert.equal(readTaskOutput(file)?.text, 'ready\nreload\n')
  writeFileSync(file, 'restarted\n')
  assert.equal(readTaskOutput(file)?.text, 'restarted\n')
})

test('large logs carry at most 64 KiB, beginning on a whole line', () => {
  const file = join(dir, 'large.output')
  writeFileSync(file, 'old line\n'.repeat(20_000) + 'last line\n')
  const output = readTaskOutput(file)!
  assert.equal(output.truncated, true)
  assert.ok(Buffer.byteLength(output.text) <= 64 * 1024)
  assert.ok(output.text.startsWith('old line\n'))
  assert.ok(output.text.endsWith('last line\n'))
})

test('a single long line keeps its tail without splitting a UTF-8 character', () => {
  const file = join(dir, 'single-line.output')
  writeFileSync(file, '界'.repeat(30_000))
  const output = readTaskOutput(file)!
  assert.equal(output.truncated, true)
  assert.ok(output.text.length > 0)
  assert.ok(!output.text.includes('�'))
  assert.ok(Buffer.byteLength(output.text) <= 64 * 1024)
})

test('a directory is not task output', () => {
  const folder = join(dir, 'not-a-log')
  mkdirSync(folder)
  assert.equal(readTaskOutput(folder), null)
})
