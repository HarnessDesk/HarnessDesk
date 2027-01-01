import assert from 'node:assert/strict'
import { test } from 'node:test'
import { itemId, runtimeId, sessionId, turnId, type Session } from '@harnessdesk/protocol'
import { DescriptorCache, recoveryDescriptor, renamedSince } from '../src/recovery-descriptor.js'

test('what is kept of a chat that was let go of knows its body and its name again, and holds no word of it', () => {
  const session: Session = { runtime: runtimeId('fake'), id: sessionId('s'), cwd: '/sensitive/path', createdAt: 1, updatedAt: 2, title: 'private name',
    status: { type: 'idle' }, itemsLoaded: true, turns: [{ id: turnId('t'), status: 'completed', items: [
      { id: itemId('u'), type: 'userMessage', content: [{ type: 'text', text: 'private prompt', deskContext: { prefixLength: 0 } }] },
      { id: itemId('c'), type: 'command', command: 'secret command', cwd: '/sensitive/path', origin: 'agent', actions: [], output: 'private output', status: 'completed' },
    ] }] }
  const descriptor = recoveryDescriptor(session, 'as-it-was-saved'), text = JSON.stringify(descriptor)
  assert.match(descriptor.identity, /^[a-f0-9]{64}$/)
  assert.equal(descriptor.durableIdentity, 'as-it-was-saved')
  for (const secret of ['private name', 'private prompt', 'private output', 'secret command', '/sensitive/path']) assert.ok(!text.includes(secret), secret)
  const turns = [{ ...session.turns[0]!, items: [session.turns[0]!.items[0]!] }]
  assert.notEqual(recoveryDescriptor({ ...session, turns }).identity, descriptor.identity)
  assert.equal(renamedSince(descriptor, session), false)
  assert.equal(renamedSince(descriptor, { ...session, title: 'another' }), true)
})

test('a descriptor that is kept is a copy, so no caller can change what was counted', () => {
  const cache = new DescriptorCache(1024), descriptor = { titleHint: 'name', identity: 'body' }
  assert.equal(cache.put('generation', descriptor), true)
  const before = cache.bytes
  descriptor.identity = 'changed'
  ;(cache.get('generation') as { identity: string }).identity = 'changed'
  assert.equal(cache.get('generation')!.identity, 'body')
  assert.equal(cache.bytes, before)
})

test('descriptor capacity refuses new or larger entries without discarding existing recovery facts', async () => {
  const module = await import('../src/recovery-descriptor.js') as unknown as { DescriptorCache?: new (maxBytes: number) => { put(key: string, descriptor: object): boolean; get(key: string): object | undefined; remove(key: string): void; readonly size: number; readonly bytes: number } }
  assert.equal(typeof module.DescriptorCache, 'function')
  const cache = new module.DescriptorCache!(100)
  const one = { id: 'first' }, two = { id: 'second' }
  assert.equal(cache.put('one', one), true)
  assert.equal(cache.put('two', two), true)
  assert.equal(cache.put('three', { id: 'third' }), false)
  assert.equal(cache.put('one', { id: 'x'.repeat(200) }), false)
  assert.deepEqual(cache.get('one'), one)
  assert.deepEqual(cache.get('two'), two)
  assert.equal(cache.size, 2)
  assert.equal(cache.bytes, Buffer.byteLength(JSON.stringify({ key: 'one', descriptor: one })) + Buffer.byteLength(JSON.stringify({ key: 'two', descriptor: two })))
  cache.remove('one')
  assert.equal(cache.put('three', { id: 'third' }), true)
})

test('descriptor replacement reserves capacity without discarding the prior descriptor until commit', async () => {
  const module = await import('../src/recovery-descriptor.js') as unknown as { DescriptorCache: new (maxBytes: number) => { put(key: string, value: object): boolean; get(key: string): object | undefined; reserve?: (key: string, value: object) => symbol | null; commit?: (token: symbol) => boolean; cancel?: (token: symbol) => void; readonly bytes: number } }
  const cache = new module.DescriptorCache(160), old = { id: 'old' }, next = { id: 'new'.repeat(12) }
  assert.equal(cache.put('one', old), true)
  assert.equal(typeof cache.reserve, 'function')
  const token = cache.reserve!('one', next)
  assert.ok(token)
  assert.deepEqual(cache.get('one'), old, 'an in-flight release must retain the old descriptor')
  assert.equal(cache.put('one', { id: 'competing' }), false, 'same-owner replacement is fenced while reserved')
  assert.equal(cache.commit!(token!), true)
  assert.deepEqual(cache.get('one'), next)
  const before = cache.bytes
  assert.equal(cache.reserve!('one', { id: 'x'.repeat(500) }), null)
  assert.equal(cache.bytes, before)
  assert.deepEqual(cache.get('one'), next)
  const cancel = cache.reserve!('one', old)
  assert.ok(cancel); cache.cancel!(cancel!)
  assert.deepEqual(cache.get('one'), next)
})
