import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TYPED_ANSWERS_MAX } from '@harnessdesk/protocol'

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
  // Its "Other" is the question's typed answer, sent back in the field the bridge reads.
  assert.equal(questions?.[0]?.textKey, 'question_0_custom')
  assert.deepEqual(elicitationResponse(questions!, {}, { question_0: 'luxon' }), { action: 'accept', content: { question_0_custom: 'luxon' } })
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
  // A required field that is neither choices nor text.
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] } }), null)
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { count: { type: 'integer' }, note: { type: 'string' } }, required: ['count'] } }), null)
  // Only an optional number: no question left to ask.
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { count: { type: 'number' } } } }), null)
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

test('the free-text field after a choice is that question’s typed answer, not a question of its own', () => {
  const questions = elicitedQuestions({
    message: 'Please answer the following questions.',
    requestedSchema: {
      type: 'object',
      properties: {
        q0: { type: 'string', title: 'Quantity', description: 'What should minus do at 1?', oneOf: [{ const: 'keep', title: 'Stop at 1' }, { const: 'remove', title: 'Remove' }] },
        q0_custom: { type: 'string', title: 'Quantity (other)', description: 'Type your own answer' },
        q1: { type: 'array', title: 'Checks', description: 'Which checks?', items: { anyOf: [{ const: 'unit' }, { const: 'browser' }] } },
        q1_custom: { type: 'string', title: 'Checks (other)', description: 'Add your own answer' },
        q2: { type: 'string', oneOf: [{ const: 'a' }] },
      },
    },
  })!
  assert.deepEqual(
    questions.map((question) => [question.key, question.text, question.textKey, question.options.length]),
    [['q0', true, 'q0_custom', 2], ['q1', true, 'q1_custom', 2], ['q2', false, undefined, 1]],
  )
  // One answer: typed instead of a choice, it goes in the free-text field and
  // the agent reads it as the answer.
  assert.deepEqual(elicitationResponse(questions, {}, { q0: 'Ask every time' }), { action: 'accept', content: { q0_custom: 'Ask every time' } })
  // Several: the typed answer travels beside the chosen ones, and the agent adds it to them.
  assert.deepEqual(
    elicitationResponse(questions, { q1: ['0'] }, { q1: '  Lint  ' }),
    { action: 'accept', content: { q1: ['unit'], q1_custom: 'Lint' } },
  )
  // Typed text for a question that takes none, or blank text, is no answer.
  assert.deepEqual(elicitationResponse(questions, {}, { q2: 'typed', q0: '   ' }), { action: 'decline' })
})

test('a free-text field that follows no choice is a question answered by typing, required if the form says so', () => {
  const questions = elicitedQuestions({
    message: 'Name the release',
    requestedSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean', title: 'Ship it?' },
        note: { type: 'string', title: 'Note', description: 'Anything to add?' },
        name: { type: 'string', title: 'Name', description: 'What should it be called?', minLength: 1 },
        count: { type: 'number', title: 'Count' },
      },
      required: ['name'],
    },
  })!
  // A yes-or-no is not followed by an "Other": the field after it stands
  // alone. The optional number is left out.
  assert.deepEqual(
    questions.map((question) => [question.key, question.question, question.text, question.required, question.options.length]),
    [['ok', 'Ship it?', false, false, 2], ['note', 'Anything to add?', true, false, 0], ['name', 'What should it be called?', true, true, 0]],
  )
  assert.deepEqual(elicitationResponse(questions, { ok: ['0'] }, { note: 'Jane Doe signs off' }), { action: 'decline' })
  assert.deepEqual(
    elicitationResponse(questions, { ok: ['0'] }, { name: 'Spring', note: 'Jane Doe signs off' }),
    { action: 'accept', content: { ok: true, note: 'Jane Doe signs off', name: 'Spring' } },
  )
  // A required free-text field is a question here now: the form is shown, not withdrawn.
  assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } })?.[0]?.text, true)
})

test('a required free-text field is never taken as another question’s "Other"', () => {
  const questions = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: { pick: { type: 'string', oneOf: [{ const: 'a' }] }, reason: { type: 'string', description: 'Why?' } },
      required: ['reason'],
    },
  })!
  assert.deepEqual(questions.map((question) => [question.key, question.textKey]), [['pick', undefined], ['reason', undefined]])
})

test('a required choice is never paired: its "Other" is a question of its own, so a typed answer never leaves the required key out', () => {
  const questions = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: {
        pick: { type: 'string', title: 'Region', description: 'Which region?', oneOf: [{ const: 'eu', title: 'Europe' }, { const: 'us', title: 'Americas' }] },
        pick_other: { type: 'string', title: 'Other', description: 'Somewhere else?' },
      },
      required: ['pick'],
    },
  })!
  assert.deepEqual(
    questions.map((question) => [question.key, question.question, question.required, question.text, question.textKey]),
    [['pick', 'Which region?', true, false, undefined], ['pick_other', 'Somewhere else?', false, true, undefined]],
  )
  // Typed alone, the required choice is still unanswered: a decline, never an accept that breaks the schema.
  assert.deepEqual(elicitationResponse(questions, {}, { pick: 'Antarctica', pick_other: 'Antarctica' }), { action: 'decline' })
  assert.deepEqual(
    elicitationResponse(questions, { pick: ['0'] }, { pick_other: 'and Asia' }),
    { action: 'accept', content: { pick: 'eu', pick_other: 'and Asia' } },
  )
})

test('a text field is the choice’s "Other" only when it reads as one; any other is a question of its own, with its own words', () => {
  const comment = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: {
        severity: { type: 'string', title: 'Severity', enum: ['low', 'high'] },
        comment: { type: 'string', title: 'Comment', description: 'Anything to add?' },
      },
    },
  })!
  assert.deepEqual(
    comment.map((question) => [question.key, question.question, question.header, question.text, question.textKey]),
    [['severity', 'Severity', undefined, false, undefined], ['comment', 'Anything to add?', 'Comment', true, undefined]],
  )
  assert.deepEqual(
    elicitationResponse(comment, { severity: ['1'] }, { comment: 'Jane Doe saw it twice' }),
    { action: 'accept', content: { severity: 'high', comment: 'Jane Doe saw it twice' } },
  )
  // Choices that include an "Other" claim the text field after them, whatever it is called.
  const offered = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: {
        size: { type: 'string', enum: ['small', 'large', 'other'] },
        details: { type: 'string', title: 'Details' },
      },
    },
  })!
  assert.deepEqual(offered.map((question) => [question.key, question.textKey]), [['size', 'details']])
  // So does a field whose title asks the person to specify.
  const specify = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: { size: { type: 'string', enum: ['small', 'large'] }, extra: { type: 'string', title: 'Please specify' } },
    },
  })!
  assert.deepEqual(specify.map((question) => [question.key, question.textKey]), [['size', 'extra']])
})

test('a secret field is never asked on the card: an optional one is left out, a required one withdraws the form', () => {
  const questions = elicitedQuestions({
    requestedSchema: {
      type: 'object',
      properties: {
        pick: { type: 'string', oneOf: [{ const: 'a', title: 'A' }] },
        pick_other: { type: 'string', title: 'Other', format: 'password' },
        token: { type: 'string', title: 'Token', writeOnly: true },
        name: { type: 'string', title: 'Name' },
      },
    },
  })!
  assert.deepEqual(questions.map((question) => [question.key, question.text, question.textKey]), [['pick', false, undefined], ['name', true, undefined]])
  // Nothing typed for a secret reaches the agent, even under its key.
  assert.deepEqual(elicitationResponse(questions, { pick: ['0'] }, { pick_other: 'typed-secret', token: 'typed-secret' }), { action: 'accept', content: { pick: 'a' } })
  for (const secret of [{ type: 'string', format: 'password' }, { type: 'string', writeOnly: true }]) {
    assert.equal(elicitedQuestions({ requestedSchema: { type: 'object', properties: { name: { type: 'string' }, secret }, required: ['secret'] } }), null)
  }
})

test('a form with more typed answers than one decision carries is withdrawn, never shown and then refused on send', () => {
  const form = (count: number, required: boolean) => {
    const keys = Array.from({ length: count }, (_, at) => `field_${at}`)
    return elicitedQuestions({
      requestedSchema: {
        type: 'object',
        properties: Object.fromEntries([['pick', { type: 'string', enum: ['a', 'b'] }], ...keys.map((key) => [key, { type: 'string', title: `Field ${key}` }])]),
        ...(required ? { required: keys } : {}),
      },
    })
  }
  for (const required of [true, false]) {
    const fits = form(TYPED_ANSWERS_MAX, required)
    assert.equal(fits?.filter((question) => question.text).length, TYPED_ANSWERS_MAX, 'as many as a decision carries: asked')
    assert.equal(form(TYPED_ANSWERS_MAX + 1, required), null, 'one more: the form is withdrawn')
  }
})


test('null multi-select bounds are unconstrained for required and optional fields (#2484)', () => {
  for (const required of [[], ['checks']]) {
    for (const bounds of [{ minItems: null }, { maxItems: null }, { minItems: null, maxItems: null }]) {
      const questions = elicitedQuestions({ requestedSchema: {
        type: 'object', properties: { checks: { type: 'array', items: { enum: ['unit', 'browser'] }, ...bounds } }, required,
      } })
      assert.equal(questions?.[0]?.key, 'checks', JSON.stringify({ required, bounds }))
      assert.deepEqual(elicitationResponse(questions!, { checks: ['0', '1'] }), { action: 'accept', content: { checks: ['unit', 'browser'] } })
    }
  }
})
