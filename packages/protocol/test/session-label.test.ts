import assert from 'node:assert/strict'
import test from 'node:test'

import { firstAsk, isBareCommand, namingOpeningOf, sessionLabel } from '../src/session-label.js'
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
  assert.equal(namingOpeningOf([{ type: 'text', text: '/review\nCheck the login changes' }]), '/review')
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
