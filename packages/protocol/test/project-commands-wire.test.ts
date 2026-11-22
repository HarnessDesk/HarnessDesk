import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLIENT_METHODS, clientTierFor, parseClientMessage, ValidationError } from '../src/index.js'
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
test('saved commands validate their root and bounded text and remain on the renderer door', () => {
  for (const run of ['pnpm dev', null, '']) assert.doesNotThrow(() => request('workspace/commands/set', { root: '/project', run }))
  for (const run of [42, [], 'x\0y', 'x'.repeat(16_385)]) assert.throws(() => request('workspace/commands/set', { root: '/project', run }), ValidationError)
  for (const setup of [42, 'bad\0command', 'x'.repeat(16_385)]) assert.throws(() => request('workspace/commands/set', { root: '/project', run: null, setup }), ValidationError)
  assert.throws(() => request('workspace/commands/read', { root: 42 }), ValidationError)
  for (const method of ['workspace/commands/read', 'workspace/commands/set', 'terminal/stop']) {
    assert.equal(clientTierFor(method), null)
    assert.equal(Object.hasOwn(CLIENT_METHODS, method), false)
  }
  assert.throws(() => request('terminal/stop', { terminalId: 42 }), ValidationError)
})
