import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, ValidationError } from '../src/index.js'

/**
 * The open project's plugins over the wire. The window names no folder: the
 * host answers for the project it has open, so neither method takes a path,
 * and an install a project's row started names that row's plugin.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('reading the project takes nothing, and a pin takes a plugin id', () => {
  assert.doesNotThrow(() => request('plugin/project/read', {}))
  assert.doesNotThrow(() => request('plugin/project/pin', { pluginId: 'release' }))
  for (const pluginId of ['', 7, null, undefined, 'x'.repeat(65)]) {
    assert.throws(() => request('plugin/project/pin', { pluginId }), ValidationError, `${JSON.stringify(pluginId)} is refused`)
  }
})

test('inspect and install name the project row’s plugin by id, and still pass without it', () => {
  assert.doesNotThrow(() => request('plugin/inspect', { specifier: '@acme/notes' }))
  assert.doesNotThrow(() => request('plugin/inspect', { specifier: '@acme/notes', projectPlugin: 'notes' }))
  assert.doesNotThrow(() => request('plugin/install', { specifier: '@acme/notes', manifestDigest: 'a'.repeat(64), projectPlugin: 'notes' }))
  for (const projectPlugin of [true, '', 7, 'x'.repeat(65)]) {
    assert.throws(() => request('plugin/inspect', { specifier: '@acme/notes', projectPlugin }), ValidationError, `${JSON.stringify(projectPlugin)} is refused`)
    assert.throws(() => request('plugin/install', { specifier: '@acme/notes', manifestDigest: 'a'.repeat(64), projectPlugin }), ValidationError)
  }
})
