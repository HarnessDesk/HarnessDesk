import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONTINUE_STOPPED_SOURCE, CONTINUE_STOPPED_WORD, STOPPED_TURN_LINE, continueStoppedTurnContent, continueStoppedTurnText, splitContextContent, stoppedTurnLine } from '../src/index.js'

test('a stopped turn is marked from how the host recorded it ending', () => {
  assert.equal(stoppedTurnLine({ status: 'interrupted' }), STOPPED_TURN_LINE)
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'interrupted', message: 'Stopped when the app quit.' } }), 'Stopped when the app quit.')
})

test('a finished, failed or running turn carries no stop marker', () => {
  assert.equal(stoppedTurnLine({ status: 'completed' }), null)
  assert.equal(stoppedTurnLine({ status: 'inProgress' }), null)
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'network', message: 'Offline.' } }), null)
})

test('an earlier stopped turn says only that it stopped; the latest says how to carry on', () => {
  assert.equal(stoppedTurnLine({ status: 'interrupted' }, false), 'Stopped.')
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'interrupted', message: 'Stopped when HarnessDesk quit. Send a message to continue.' } }, false), 'Stopped when HarnessDesk quit.')
  assert.equal(stoppedTurnLine({ status: 'completed' }, false), null)
})

test('Continue after a stop asks for the rest, not a fresh start, and quotes where the reply ended', () => {
  const bare = continueStoppedTurnText('')
  assert.match(bare, /stopped before it finished/)
  assert.match(bare, /do not start over/)
  assert.doesNotMatch(bare, /ended here/)

  const short = continueStoppedTurnText('1. Lanterns glow\n2. Over the bay')
  assert.match(short, /ended here:\n\n> 1\. Lanterns glow\n> 2\. Over the bay$/)

  const lines = Array.from({ length: 40 }, (_, n) => `${n + 1}. A lantern line that runs a little long`)
  const long = continueStoppedTurnText(lines.join('\n'))
  assert.match(long, /> …\n/)
  assert.match(long, /> 40\. A lantern line that runs a little long$/)
  assert.doesNotMatch(long, /> 1\. /)
  // The quote starts on a whole line.
  const firstQuoted = long.split('\n').find((line) => line.startsWith('> ') && line !== '> …')
  assert.match(firstQuoted ?? '', /^> \d+\. A lantern/)
})

test('the quote of a stopped reply never starts inside a surrogate pair', () => {
  // 'a' then 250 emoji: the 400-unit cut lands on the second half of one.
  const partial = `a${'\u{1F600}'.repeat(250)}b`
  const quoted = continueStoppedTurnText(partial)
  assert.doesNotMatch(quoted, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  assert.match(quoted, /> \u{1F600}/u)
})

test('Continue shows the person only "Continue"; the agent gets the resume request as a desk context block', () => {
  const content = continueStoppedTurnContent('1. Lanterns glow')
  const split = splitContextContent(content)
  assert.equal(split.text, CONTINUE_STOPPED_WORD)
  assert.equal(split.injections.length, 1)
  assert.equal(split.injections[0]?.label, CONTINUE_STOPPED_SOURCE)
  assert.equal(split.injections[0]?.text, continueStoppedTurnText('1. Lanterns glow'))
  // Everything the agent is sent, in order: the request, then the word.
  const sent = content.map((part) => part.type === 'text' ? part.text : '').join('\n')
  assert.match(sent, /do not start over[\s\S]*> 1\. Lanterns glow[\s\S]*\nContinue$/)
})
