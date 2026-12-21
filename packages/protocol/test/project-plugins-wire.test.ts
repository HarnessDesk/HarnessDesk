import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, ValidationError } from '../src/index.js'

/**
 * The open project's plugins over the wire. The window names no folder: the
 * host answers for the project it has open, so neither method takes a path,
 * and an install the project started says so with a yes or no.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('reading the project takes nothing, and a pin takes a plugin id', () => {
  assert.doesNotThrow(() => request('plugin/project/read', {}))
  assert.doesNotThrow(() => request('plugin/project/pin', { pluginId: 'release' }))
  for (const pluginId of ['', 7, null, undefined, 'x'.repeat(65)]) {
    assert.throws(() => request('plugin/project/pin', { pluginId }), ValidationError, `${JSON.stringify(pluginId)} is refused`)
  }
})

test('inspect and install take the project flag as a yes or no, and still pass without it', () => {
  assert.doesNotThrow(() => request('plugin/inspect', { specifier: '@acme/notes' }))
  assert.doesNotThrow(() => request('plugin/inspect', { specifier: '@acme/notes', project: true }))
  assert.doesNotThrow(() => request('plugin/install', { specifier: '@acme/notes', manifestDigest: 'a'.repeat(64), project: false }))
  assert.throws(() => request('plugin/inspect', { specifier: '@acme/notes', project: 'yes' }), ValidationError)
  assert.throws(() => request('plugin/install', { specifier: '@acme/notes', manifestDigest: 'a'.repeat(64), project: 1 }), ValidationError)
})
