import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelInfo } from '@harnessdesk/protocol'

import { resolveSeatModel } from '../src/seat-options.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

const model = (id: string, isDefault = false): ModelInfo => ({
  id, displayName: id, isDefault, reasoningLevels: [], supportsImages: false,
})

test('an explicit seat model wins without reading the catalogue', async (t) => {
  const runtime = new FakeRuntime()
  const read = t.mock.method(runtime, 'listModels', async () => { throw new Error('should not read') })
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake', model: 'provider/chosen' }), 'provider/chosen')
  assert.equal(read.mock.callCount(), 0)
})

test('a runtime must declare a default; the first listed model is no substitute', async (t) => {
  const runtime = new FakeRuntime()
  t.mock.method(runtime, 'listModels', async () => [model('first'), model('provider/default', true)])
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake' }), 'provider/default')
  t.mock.method(runtime, 'listModels', async () => [model('first')])
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake' }), undefined)
  t.mock.method(runtime, 'listModels', async () => [])
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake' }), undefined)
})

test('an unreadable or silent model catalogue leaves a bare seat to the runtime', async (t) => {
  const runtime = new FakeRuntime()
  t.mock.method(runtime, 'listModels', async () => { throw new Error('unavailable') })
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake' }), undefined)
  t.mock.method(runtime, 'listModels', () => new Promise<readonly ModelInfo[]>(() => {}))
  assert.equal(await resolveSeatModel(runtime, { runtime: 'fake' }, 10), undefined)
})
