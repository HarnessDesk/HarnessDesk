import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CLI_ONLY_METHODS, CLIENT_METHODS, clientTierFor, parseClientMessage, ValidationError } from '../src/index.js'

/**
 * What `harnessdesk plugin inspect` reads. Both methods are reads on the
 * client surface, so an MCP client reaches them as the command line does; the
 * params take nothing beyond a plugin id, so nothing can ask for more than
 * the host chose to say.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('reading what the desk offers takes nothing', () => {
  assert.doesNotThrow(() => request('plugin/api', {}))
  for (const params of [{ pluginId: 'demo' }, { secrets: true }, null, 'plugin']) {
    assert.throws(() => request('plugin/api', params), ValidationError, JSON.stringify(params))
  }
})

test('describing a plugin takes its id and nothing else', () => {
  assert.doesNotThrow(() => request('plugin/describe', { pluginId: 'demo' }))
  for (const params of [
    {},
    { pluginId: '' },
    { pluginId: 'a'.repeat(65) },
    { pluginId: 7 },
    { pluginId: 'demo', config: true },
    { pluginId: 'demo', secrets: ['token'] },
  ]) {
    assert.throws(() => request('plugin/describe', params), ValidationError, JSON.stringify(params).slice(0, 80))
  }
})

test('both are reads on the client surface, not the command line\'s alone', () => {
  for (const method of ['plugin/api', 'plugin/describe']) {
    assert.equal(clientTierFor(method), 'read', method)
    assert.equal(Object.hasOwn(CLIENT_METHODS, method), true, method)
    assert.equal(Object.hasOwn(CLI_ONLY_METHODS, method), false, method)
  }
  // What they are built from stays the window's.
  assert.equal(clientTierFor('plugin/list'), null)
})
