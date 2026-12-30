import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { rendererLogEntry } from './renderer-log.mjs'

test('a part that could not be drawn is logged by its part and the kind of error, and nothing else', () => {
  assert.deepEqual(
    rendererLogEntry({ level: 'error', message: '[fault] message TypeError', lineNumber: 12, sourceId: 'http://127.0.0.1:4100/assets/index.js' }),
    ['renderer fault', { part: 'message', kind: 'TypeError' }],
  )
})

test('any other warning or error is logged as before, cut to size', () => {
  assert.deepEqual(
    rendererLogEntry({ level: 'warning', message: 'x'.repeat(600), lineNumber: 3, sourceId: 'index.js' }),
    ['renderer console', { message: 'x'.repeat(500), line: 3, source: 'index.js' }],
  )
  // Only our own line is read as a fault, not a sentence that starts like one.
  assert.equal(rendererLogEntry({ level: 'error', message: '[fault] message TypeError: more words', lineNumber: 1, sourceId: '' })[0], 'renderer console')
})

test('what is not a warning or an error is not logged', () => {
  assert.equal(rendererLogEntry({ level: 'info', message: '[fault] message TypeError' }), null)
})

test('the window logs through it', () => {
  const main = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
  assert.match(main, /on\('console-message', \(event\) => \{\s*const entry = rendererLogEntry\(event\)/)
})
