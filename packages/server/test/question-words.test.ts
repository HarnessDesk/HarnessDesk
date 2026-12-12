import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Approval } from '@harnessdesk/protocol'

import { questionWords } from '../src/host.js'

/**
 * A late answer to an unattended Seat's question reaches it as words in a
 * turn of its own. A typed answer is part of those words, where the question
 * took one; a question with no choices at all is answered only by typing.
 */
const approval = {
  id: 'q-late',
  sessionId: 's',
  requestedAt: 1,
  type: 'userInput',
  tool: 'question',
  questions: [
    { id: 'env', question: 'Which environment?', multiSelect: true, text: true, options: [{ id: '0', label: 'Staging' }] },
    { id: 'name', question: 'What should the branch be called?', multiSelect: false, text: true, options: [] },
    { id: 'plain', question: 'Proceed?', multiSelect: false, options: [{ id: '0', label: 'Yes' }] },
  ],
} as unknown as Extract<Approval, { type: 'userInput' }>

test('a typed answer is in the words a late answer is delivered as, after any chosen', () => {
  assert.deepEqual(questionWords(approval, { type: 'answers', answers: { env: ['0'] }, text: { env: 'Preview', name: ' jane/typed ' } }), {
    question: 'Which environment?\nWhat should the branch be called?\nProceed?',
    answer: 'Which environment? Staging, Preview\nWhat should the branch be called? jane/typed\nProceed? (no answer)',
  })
})

test('a question answered only by typing has an answer, and text for a question that takes none is not one', () => {
  const only = { ...approval, questions: [approval.questions[1]!] }
  assert.deepEqual(questionWords(only, { type: 'answers', answers: {}, text: { name: 'jane/typed' } }), {
    question: 'What should the branch be called?',
    answer: 'jane/typed',
  })
  assert.equal(questionWords(only, { type: 'answers', answers: {} }), null)
  const plain = { ...approval, questions: [approval.questions[2]!] }
  assert.equal(questionWords(plain, { type: 'answers', answers: {}, text: { plain: 'typed anyway' } }), null)
})
