import assert from 'node:assert/strict'
import test from 'node:test'

import { tellingLine } from '../src/chat-name.js'
import { firstAsk, isBareCommand, isNamed, labelMatches, namingOpeningOf, sessionLabel, sessionOpening } from '../src/session-label.js'
import type { Session } from '../src/session.js'

/**
 * A conversation started by running a command — `/pence-check` — was titled with the bare command (#2416). A message
 * that is only a command says what to run, not what the conversation is about, so it names nothing, and the next
 * message that says something names the conversation.
 */

test('a bare command is told apart from words and paths', () => {
  for (const command of ['/compact', '/pence-check', '/review:pr', '/legal:compliance-check', '  /init  ']) assert.equal(isBareCommand(command), true, command)
  for (const words of ['/review fix the login', '/usr/local/bin', 'fix /compact', '/', '', null, undefined]) assert.equal(isBareCommand(words), false, String(words))
})

test('a message is bare only when the whole of it is a command', () => {
  assert.equal(namingOpeningOf([{ type: 'text', text: '/review\nCheck the login changes' }]), 'Check the login changes')
  assert.equal(namingOpeningOf([{ type: 'text', text: '  /review  \n\n' }]), '')
  // A preview is shown as given: the producers above decide what a conversation is called.
  assert.equal(sessionLabel('/about', null), '/about')
})

test('the first ask skips a message that is only a command', () => {
  const message = (text: string) => ({ type: 'userMessage', id: text, content: [{ type: 'text', text }] })
  const session = { turns: [{ items: [message('/pence-check')] }, { items: [message('Now round the totals')] }] } as unknown as Session
  assert.equal(firstAsk(session), 'Now round the totals')
  assert.equal(namingOpeningOf([{ type: 'text', text: '/pence-check' }]), '')
  assert.equal(namingOpeningOf([{ type: 'text', text: 'Round the totals' }]), 'Round the totals')
})

const ASKED = 'Hi! Can you please fix the checkout total, it rounds twice when a coupon and a gift card are used together?'

test('a chat nobody named has a short name, and keeps the whole line for its hover', () => {
  assert.equal(sessionLabel(null, ASKED), 'Fix the checkout total, it rounds twice')
  assert.equal(sessionOpening(null, ASKED), ASKED)
  assert.equal(sessionLabel(null, null), 'Untitled session')
  assert.equal(sessionOpening(null, null), null)
})

test('a given name stands whatever its length, and has no other line behind it', () => {
  const given = 'Everything about coupons, gift cards and the way they round together in the checkout'
  assert.equal(sessionLabel(given, ASKED), given)
  assert.equal(sessionOpening(given, ASKED), null)
})

test('an agent that lists a chat by its own first message has not named it', () => {
  for (const title of [ASKED, `${ASKED.slice(0, 80)}…`, `${ASKED.slice(0, 80)}...`]) {
    assert.equal(sessionLabel(title, ASKED), 'Fix the checkout total, it rounds twice')
    assert.equal(sessionOpening(title, ASKED), ASKED)
  }
  // The desk's own short name, written into the agent's list, still has the line behind it.
  assert.equal(sessionOpening('Fix the checkout total, it rounds twice', ASKED), ASKED)
})

test('a search finds a chat by a word its short name left out', () => {
  assert.equal(labelMatches(null, ASKED, 'Gift Card'), true)
  assert.equal(labelMatches(null, ASKED, 'checkout'), true)
  assert.equal(labelMatches(null, ASKED, 'refund'), false)
  // Also where it has a name: the person may remember only what they typed.
  assert.equal(labelMatches('Rounding', ASKED, 'gift card'), true)
  assert.equal(labelMatches('Rounding', null, 'gift card'), false)
})

test('a chat counts as named only when its title says something its first message and the short name of it do not', () => {
  const line = 'Hi, can you please fix the checkout total, it rounds twice and the receipt shows the wrong sum for every order'
  for (const title of [null, undefined, '', '  ', line, sessionLabel(null, line)]) assert.equal(isNamed(title, line), false, String(title))
  for (const title of ['Checkout total', 'Rounding of the checkout total']) assert.equal(isNamed(title, line), true, title)
  assert.equal(isNamed('Checkout total', null), true)
  assert.equal(isNamed(null, null), false)
})

test('a title that only repeats the message is no name, at any length', () => {
  for (const [title, line, name] of [
    ['can you fix the footer?', 'can you fix the footer?', 'Fix the footer'],
    ['Can you fix the footer?', 'can you fix the footer?', 'Fix the footer'],
    ['please fix the checkout…', 'please fix the checkout total', 'Fix the checkout total'],
  ] as const) {
    assert.equal(sessionLabel(title, line), name)
    assert.equal(isNamed(title, line), false)
    assert.equal(sessionOpening(title, line), line)
  }
  // The kept line can end in an ellipsis of the desk's own, which the agent's copy of it has not.
  const kept = tellingLine('Delete all old branches\n\nBut keep release/*')
  assert.equal(sessionLabel('Delete all old branches', kept), 'Delete all old branches…')
  assert.equal(isNamed('Delete all old branches', kept), false)
  // The first words of a message can be the name somebody chose.
  assert.equal(sessionLabel('Checkout total', 'Checkout total is wrong when a coupon is used'), 'Checkout total')
  assert.equal(isNamed('Checkout total', 'Checkout total is wrong when a coupon is used'), true)
})
