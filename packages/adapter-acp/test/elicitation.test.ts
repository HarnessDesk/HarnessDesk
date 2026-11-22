import assert from 'node:assert/strict'
import { test } from 'node:test'

import { elicitationResponse, elicitedQuestions } from '../src/elicitation.js'

test('the Claude bridge’s one question takes its sentence from the message and its header from the title', () => {
  const questions = elicitedQuestions({
    mode: 'form',
    sessionId: 's',
    message: 'Which library should we use?',
    requestedSchema: {
      type: 'object',
      properties: {
        question_0: { type: 'string', title: 'Library', oneOf: [{ const: 'date-fns', title: 'date-fns', description: 'Small.' }, { const: 'dayjs', title: 'dayjs' }] },
        question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer (optional).' },
      },
    },
  })
  assert.deepEqual(questions?.map((question) => [question.key, question.question, question.header]), [['question_0', 'Which library should we use?', 'Library']])
  assert.deepEqual(elicitationResponse(questions!, { question_0: ['1'] }), { action: 'accept', content: { question_0: 'dayjs' } })
})

test('several questions each keep their own sentence, and the shared message is not one', () => {
  const questions = elicitedQuestions({
    message: 'Please answer the following questions.',
    requestedSchema: {
      type: 'object',
      properties: {
        question_0: { type: 'string', title: 'A', description: 'First?', oneOf: [{ const: 'x' }] },
        question_1: { type: 'array', title: 'B', description: 'Second?', items: { anyOf: [{ const: 'y' }, { const: 'z' }] } },
      },
    },
  })
  assert.deepEqual(questions?.map((question) => question.question), ['First?', 'Second?'])
  assert.deepEqual(questions?.[1]?.options.map((option) => option.label), ['y', 'z'])
})

test('a plain enum names its choices from enumNames', () => {
  const questions = elicitedQuestions({
    message: 'Pick one',
    requestedSchema: { type: 'object', properties: { size: { type: 'string', enum: ['s', 'l'], enumNames: ['Small', 'Large'] } } },
  })
  assert.deepEqual(questions?.[0]?.options.map((option) => [option.label, option.value]), [['Small', 's'], ['Large', 'l']])
})

test('a form the card cannot answer is refused whole', () => {
  // A required field with no choices.
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }), null)
  // Only optional free text: no question left to ask.
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { note: { type: 'string' } } } }), null)
  // A page to visit is not a form.
  assert.equal(elicitedQuestions({ mode: 'url', requestedSchema: { type: 'object', properties: { a: { type: 'boolean' } } } }), null)
  // Not a schema at all.
  assert.equal(elicitedQuestions({ requestedSchema: 'nope' }), null)
})

test('several answers bounded tighter than the card can keep are a field it cannot fill', () => {
  const items = { anyOf: [{ const: 'unit', title: 'Unit' }, { const: 'lint', title: 'Lint' }, { const: 'e2e', title: 'Browser' }] }
  const form = (checks: Record<string, unknown>, required: string[] = []) => elicitedQuestions({
    requestedSchema: { type: 'object', properties: { checks: { type: 'array', items, ...checks }, ship: { type: 'boolean' } }, required },
  })?.map((question) => question.key) ?? null
  // Bounds the card keeps anyway: at least one (a required question needs an answer), at most all of them.
  assert.deepEqual(form({ minItems: 1, maxItems: 3 }, ['checks']), ['checks', 'ship'])
  // Tighter bounds: required, the form is withdrawn; optional, the field is left out.
  for (const bounds of [{ minItems: 2 }, { maxItems: 2 }, { minItems: '1' }]) {
    assert.equal(form(bounds, ['checks']), null, JSON.stringify(bounds))
    assert.deepEqual(form(bounds), ['ship'], JSON.stringify(bounds))
  }
})

test('an unanswered required question, or no answer at all, declines', () => {
  const questions = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: { a: { type: 'string', oneOf: [{ const: 'x' }] }, b: { type: 'boolean' } },
      required: ['a'],
    },
  })!
  assert.deepEqual(elicitationResponse(questions, {}), { action: 'decline' })
  assert.deepEqual(elicitationResponse(questions, { b: ['1'] }), { action: 'decline' })
  assert.deepEqual(elicitationResponse(questions, { a: ['0'] }), { action: 'accept', content: { a: 'x' } })
  // An id the card never offered is no answer.
  assert.deepEqual(elicitationResponse(questions, { a: ['9'] }), { action: 'decline' })
})
