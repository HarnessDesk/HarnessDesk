import assert from 'node:assert/strict'
import test from 'node:test'
import { LEAD_REQUEST_FAILURE_TEXT, LEAD_STOP_RECORD, leadFailureRecord, leadStopLine, parseLeadMessage, type LeadMessage } from '@harnessdesk/protocol'
import { leadPlacedMessages } from '../src/lead/projection.js'

const line = (revision: number, role: LeadMessage['role'], text: string, under?: number): LeadMessage =>
  ({ version: 1, id: `m-${revision}`, revision, role, text, ...(under === undefined ? {} : { under }) })

test('a receipt that answers a proposal is placed under the reply its card sat under', () => {
  const thread = [line(1, 'user', 'Show me a card.'), line(3, 'assistant', 'Here is a card.'), line(4, 'assistant', 'It is yours to keep or decline.'),
    line(5, 'user', 'Thanks.'), line(6, 'assistant', 'Sure.'), line(7, 'system', 'Kept · Preference: short replies.', 2)]
  const placed = leadPlacedMessages(thread)
  assert.deepEqual(placed.map(message => message.text), ['Show me a card.', 'Here is a card.', 'Kept · Preference: short replies.', 'It is yours to keep or decline.', 'Thanks.', 'Sure.'])
  const receipt = placed[2]!
  assert.equal(receipt.revision, 3, 'it takes that reply\'s revision, so sorting by revision keeps it there')
  assert.equal(receipt.id, 'm-7')
  assert.equal(Object.hasOwn(receipt, 'under'), false)
})

test('two receipts under one reply keep the order they were written in, and one with no reply to sit under stays put', () => {
  const two = leadPlacedMessages([line(2, 'assistant', 'Two cards.'), line(3, 'user', 'Ok.'), line(4, 'system', 'Kept · A.', 1), line(5, 'system', 'Kept · B.', 1)])
  assert.deepEqual(two.map(message => message.text), ['Two cards.', 'Kept · A.', 'Kept · B.', 'Ok.'])
  // No reply past the proposal yet: under the latest reply, as the card is drawn.
  const latest = leadPlacedMessages([line(1, 'assistant', 'Earlier.'), line(2, 'user', 'Hm.'), line(4, 'system', 'Kept · C.', 3)])
  assert.deepEqual(latest.map(message => message.text), ['Earlier.', 'Kept · C.', 'Hm.'])
  const none = [line(1, 'user', 'Hello.'), line(2, 'system', 'Kept · D.', 0)]
  assert.deepEqual(leadPlacedMessages(none).map(message => message.text), ['Hello.', 'Kept · D.'])
  const plain = [line(1, 'user', 'Hello.'), line(2, 'system', 'Applied.')]
  assert.equal(leadPlacedMessages(plain), plain, 'a thread with nothing to place is returned as it is')
})

test('the journal\'s message shape takes the proposal position; the kept lines say what happened and nothing to do', () => {
  assert.equal(parseLeadMessage(line(7, 'system', 'Kept · Fact: x.', 2)).under, 2)
  assert.equal(LEAD_STOP_RECORD.cancelled, 'This goal was stopped.')
  assert.equal(leadFailureRecord(LEAD_REQUEST_FAILURE_TEXT['lead-request-failed']), 'The request was interrupted.')
  assert.equal(leadFailureRecord(LEAD_REQUEST_FAILURE_TEXT['lead-request-provider-error']), 'The model service had an error.')
  assert.equal(leadFailureRecord(LEAD_REQUEST_FAILURE_TEXT['lead-request-key-missing'].replace('{label}', 'Dex')), 'Dex has no model key, so nothing was sent.')
  for (const text of Object.values(LEAD_REQUEST_FAILURE_TEXT)) {
    assert.doesNotMatch(text, /amount held|counts against this goal/, 'no ledger wording in a sentence a phone shows')
    assert.doesNotMatch(leadFailureRecord(text), /Try again|Sending a message|Settings ›/, text)
  }
})

test('#2982: a stop names the goal only when there was one; before that it names the Lead, live and kept alike', () => {
  const dex = { name: 'dex', contract: null, pr: null } as const, goal = { ...dex, contract: {} }
  assert.equal(leadStopLine(dex, 'cancelled'), 'Dex was stopped.')
  assert.equal(leadStopLine({ ...dex, name: 'lex' }, 'cancelled'), 'Lex was stopped.')
  assert.equal(leadStopLine(goal, 'cancelled'), 'This goal was stopped.')
  assert.equal(leadStopLine({ ...dex, pr: {} }, 'cancelled'), 'This goal was stopped.', 'a followed pull request is a goal')
  assert.equal(leadStopLine(dex, 'budget'), 'Dex was stopped at its spending allowance.')
  assert.equal(leadStopLine(dex, 'budget', true), 'Dex was stopped by a spending safeguard.')
  for (const reason of Object.keys(LEAD_STOP_RECORD) as (keyof typeof LEAD_STOP_RECORD)[]) assert.doesNotMatch(leadStopLine(dex, reason), /goal/, reason)
})
