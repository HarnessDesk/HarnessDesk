import { afterEach, expect, it } from 'vitest'

import { composeLineNotes, lineNotes } from './line-notes'

afterEach(() => lineNotes.clear('chat'))

it('composes every note into one message with its file, lines, quoted code and words', () => {
  lineNotes.add('chat', 'src/cart.js:2\n```diff\n+const b = 3\n```\n', 'Why 3? Name it.')
  lineNotes.add('chat', 'src/cart.js:10–11\n```diff\n-old\n+new\n```\n', '  Keep the old guard.  ')
  expect(composeLineNotes(lineNotes.of('chat'))).toBe([
    'Please address these notes on your changes.', '',
    '1. src/cart.js:2', '```diff', '+const b = 3', '```', 'Note: Why 3? Name it.', '',
    '2. src/cart.js:10–11', '```diff', '-old', '+new', '```', 'Note: Keep the old guard.', '',
  ].join('\n'))
})

it('says "this note" for one, ignores an empty note, and keeps each conversation’s notes apart', () => {
  lineNotes.add('chat', 'a.ts:1\n```diff\n+x\n```\n', '   ')
  expect(lineNotes.of('chat')).toHaveLength(0)
  lineNotes.add('chat', 'a.ts:1\n```diff\n+x\n```\n', 'Rename.')
  expect(composeLineNotes(lineNotes.of('chat'))).toMatch(/^Please address this note on your changes\./)
  expect(lineNotes.of('other')).toHaveLength(0)
  lineNotes.remove('chat', lineNotes.of('chat')[0]!.id)
  expect(lineNotes.of('chat')).toHaveLength(0)
})
