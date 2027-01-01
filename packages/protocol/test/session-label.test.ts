import assert from 'node:assert/strict'
import test from 'node:test'

import { tellingLine } from '../src/chat-name.js'
import { firstAsk, isBareCommand, isNamed, isNamedApart, labelLines, labelMatches, namingOpeningOf, sessionLabel, sessionOpening, titledAs } from '../src/session-label.js'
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
  assert.equal(sessionLabel({ title: '/about' }), '/about')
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
  assert.equal(sessionLabel({ preview: ASKED }), 'Fix the checkout total, it rounds twice')
  assert.equal(sessionOpening({ preview: ASKED }), ASKED)
  assert.equal(sessionLabel({ title: null }), 'Untitled session')
  assert.equal(sessionOpening({ title: null }), null)
})

test('a given name stands whatever its length, and has no other line behind it', () => {
  const given = 'Everything about coupons, gift cards and the way they round together in the checkout'
  assert.equal(sessionLabel({ title: given, preview: ASKED }), given)
  assert.equal(sessionOpening({ title: given, preview: ASKED }), null)
})

test('an agent that lists a chat by its own first message has not named it', () => {
  for (const title of [ASKED, `${ASKED.slice(0, 80)}…`, `${ASKED.slice(0, 80)}...`]) {
    assert.equal(sessionLabel({ title, preview: ASKED }), 'Fix the checkout total, it rounds twice')
    assert.equal(sessionOpening({ title, preview: ASKED }), ASKED)
  }
  // The desk's own short name, written into the agent's list, still has the line behind it.
  assert.equal(sessionOpening({ title: 'Fix the checkout total, it rounds twice', preview: ASKED }), ASKED)
})

test('a search finds a chat by a word its short name left out', () => {
  assert.equal(labelMatches({ preview: ASKED }, 'Gift Card'), true)
  assert.equal(labelMatches({ preview: ASKED }, 'checkout'), true)
  assert.equal(labelMatches({ preview: ASKED }, 'refund'), false)
  // Also where it has a name: the person may remember only what they typed.
  assert.equal(labelMatches({ title: 'Rounding', preview: ASKED }, 'gift card'), true)
  assert.equal(labelMatches({ title: 'Rounding' }, 'gift card'), false)
})

test('a chat counts as named only when its title says something its first message and the short name of it do not', () => {
  const line = 'Hi, can you please fix the checkout total, it rounds twice and the receipt shows the wrong sum for every order'
  for (const title of [null, undefined, '', '  ', line, sessionLabel({ preview: line })]) assert.equal(isNamed({ title, preview: line }), false, String(title))
  for (const title of ['Checkout total', 'Rounding of the checkout total']) assert.equal(isNamed({ title, preview: line }), true, title)
  assert.equal(isNamed({ title: 'Checkout total' }), true)
  assert.equal(isNamed({ title: null }), false)
})

test('a title that only repeats the message is no name, at any length', () => {
  for (const [title, line, name] of [
    ['can you fix the footer?', 'can you fix the footer?', 'Fix the footer'],
    ['Can you fix the footer?', 'can you fix the footer?', 'Fix the footer'],
    ['please fix the checkout…', 'please fix the checkout total', 'Fix the checkout total'],
  ] as const) {
    assert.equal(sessionLabel({ title, preview: line }), name)
    assert.equal(isNamed({ title, preview: line }), false)
    assert.equal(sessionOpening({ title, preview: line }), line)
  }
  // The kept line can end in an ellipsis of the desk's own, which the agent's copy of it has not.
  const kept = tellingLine('Delete all old branches\n\nBut keep release/*')
  assert.equal(sessionLabel({ title: 'Delete all old branches', preview: kept }), 'Delete all old branches…')
  assert.equal(isNamed({ title: 'Delete all old branches', preview: kept }), false)
  // The first words of a message can be the name somebody chose.
  assert.equal(sessionLabel({ title: 'Checkout total', preview: 'Checkout total is wrong when a coupon is used' }), 'Checkout total')
  assert.equal(isNamed({ title: 'Checkout total', preview: 'Checkout total is wrong when a coupon is used' }), true)
})

test('a name somebody gave stands however it begins, and an agent that says the whole message again names nothing', () => {
  const preview = 'Release note for 2.14', title = 'Release note for 2.14 with every fix since the last one and the names of those who helped'
  // The same words either way: only the mark tells the two apart, and a row without it is read as before.
  assert.equal(sessionLabel({ title, preview }), preview)
  assert.equal(isNamed({ title, preview }), false)
  assert.equal(sessionLabel({ title, preview, named: true }), title)
  assert.equal(isNamed({ title, preview, named: true }), true)
  assert.equal(sessionOpening({ title, preview, named: true }), null)
  assert.deepEqual(labelLines({ title, preview, named: true }), [title, preview])
  assert.equal(labelMatches({ title, preview, named: true }, 'who helped'), true)
  // Also the first words of the line, or the short name the desk would make, once somebody chose them.
  for (const chosen of [ASKED.slice(0, 60), ASKED, sessionLabel({ preview: ASKED })]) {
    assert.equal(sessionLabel({ title: chosen, preview: ASKED, named: true }), chosen)
    assert.equal(isNamed({ title: chosen, preview: ASKED, named: true }), true)
    assert.equal(sessionOpening({ title: chosen, preview: ASKED, named: true }), null)
  }
  // The mark is no name by itself.
  assert.equal(sessionLabel({ title: null, preview, named: true }), preview)
  assert.equal(isNamed({ title: '', preview, named: true }), false)
})

test('a title kept apart from the messages is a name where it is more than their beginning', () => {
  const preview = 'Release note for 2.14'
  for (const title of ['Release note for 2.14 with every fix since the last one', 'Checkout total']) assert.equal(isNamedApart({ title, preview }), true, title)
  // What a desk writes there itself: the whole line, its beginning, cut or not, and the short name.
  for (const title of [null, '', ASKED, ASKED.slice(0, 60), `${ASKED.slice(0, 60)}…`, sessionLabel({ preview: ASKED })]) assert.equal(isNamedApart({ title, preview: ASKED }), false, String(title))
  // A task's first line can be longer than what is kept of it, and then goes on past it as well.
  const line = `${ASKED} It is the same in the cart, in the mail that confirms the order, and in the copy that the shop keeps.`
  for (const kept of [line.slice(0, 120), line.slice(0, 120).trim(), `${line.slice(0, 80)}…`]) assert.equal(isNamedApart({ title: line, preview: kept }), false, kept)
  assert.equal(isNamedApart({ title: 'Checkout total', preview: line.slice(0, 120) }), true)
  const gap = `${'a word '.repeat(16)}ended   and more`
  assert.equal(gap.slice(0, 120).trim().length < 119, true)
  assert.equal(isNamedApart({ title: gap, preview: gap.slice(0, 120) }), false)
  // Before the first message is known nothing tells the two apart. A name is shown either way.
  assert.equal(isNamedApart({ title: ASKED, preview: null }), false)
  assert.equal(sessionLabel({ title: 'Checkout total', preview: null }), 'Checkout total')
})

test('a title that moves to another row takes the mark with it, and leaves none behind', () => {
  const row = { title: 'Mine', named: true as const, preview: 'fix it' }
  assert.deepEqual(titledAs(row, { title: 'Theirs' }), { title: 'Theirs', preview: 'fix it' })
  assert.deepEqual(titledAs({ preview: 'fix it' }, row), { title: 'Mine', named: true, preview: 'fix it' })
})
