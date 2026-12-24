import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ASSISTANT_TIERS, ASSISTANT_UNNAMED, ASSISTANT_WAIT_MAX_MS, CLIENT_METHODS, CLIENT_TIERS_GRANTED_BY_DEFAULT,
  assistantName, isLeadTier, parseClientMessage, ValidationError,
} from '../src/index.js'

/** What an assistant may put on the wire about itself, and what only the window may decide about it. */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const hello = { client: { name: 'example-client', version: '1.0.0' }, protocol: 1, surface: 'mcp' }

test('a hello asks for each permission at most once, and waits no longer than a call can', () => {
  assert.doesNotThrow(() => request('client/hello', { ...hello, ask: { needs: [], waitMs: 0 } }))
  assert.doesNotThrow(() => request('client/hello', { ...hello, ask: { needs: ['look', 'start', 'settings'], waitMs: ASSISTANT_WAIT_MAX_MS } }))
  for (const ask of [
    {}, { needs: [] }, { waitMs: 0 }, { needs: ['answer'], waitMs: 0 }, { needs: ['start', 'start'], waitMs: 0 },
    { needs: [], waitMs: ASSISTANT_WAIT_MAX_MS + 1 }, { needs: [], waitMs: -1 }, { needs: [], waitMs: 1.5 }, { needs: [], waitMs: 0, allow: true },
  ]) assert.throws(() => request('client/hello', { ...hello, ask }), ValidationError, JSON.stringify(ask))
})

test('an answer that allows says every choice, and one that refuses carries none', () => {
  assert.deepEqual(request('assistants/answer', { id: 'a', allow: true, start: true, settings: false }).params, { id: 'a', allow: true, start: true, settings: false })
  assert.deepEqual(request('assistants/answer', { id: 'a', allow: false }).params, { id: 'a', allow: false })
  for (const params of [
    { id: 'a', allow: true }, { id: 'a', allow: true, start: true }, { id: 'a', allow: false, start: true }, { id: 'a' },
    { allow: false }, { id: '', allow: false }, { id: 'a', allow: 'yes', start: true, settings: true },
  ]) assert.throws(() => request('assistants/answer', params), ValidationError, JSON.stringify(params))
  assert.throws(() => request('assistants/update', { id: 'a', permission: 'answer', allowed: true }), ValidationError)
})

test('no client outside the window reads or decides who is allowed, and nobody holds settings by default', () => {
  assert.deepEqual(Object.keys(CLIENT_METHODS).filter(method => method.startsWith('assistants/') || method.startsWith('app/mcpStarts')), [])
  assert.deepEqual([...CLIENT_TIERS_GRANTED_BY_DEFAULT], ['read', 'run'])
  assert.ok(!Object.values(ASSISTANT_TIERS).includes('answer'), 'no permission lets an assistant answer for the person')
  assert.deepEqual((['read', 'run', 'answer', 'settings', null] as const).filter(isLeadTier), ['read', 'run'])
})

test('a stated name is shown as one plain line that hides nothing', () => {
  assert.equal(assistantName('example-client'), 'example-client')
  assert.equal(assistantName('  two\n  words\t '), 'two words')
  assert.equal(assistantName('safe\u202Etxt\u200B\u2066'), 'safetxt', 'no reordering, no invisible characters')
  assert.equal(assistantName('e\u0301'), '\u00e9', 'one spelling of one name')
  for (const nothing of ['', '   ', '\u200B', '\u0007']) assert.equal(assistantName(nothing), ASSISTANT_UNNAMED)
  assert.equal(Array.from(assistantName('\u{1F40B}'.repeat(80))).length, 64)
  assert.equal(assistantName(assistantName('  A \u200B B  ')), assistantName('  A \u200B B  '), 'cleaning a clean name changes nothing')
})
