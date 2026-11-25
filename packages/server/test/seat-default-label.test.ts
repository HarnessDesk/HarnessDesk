import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentRuntime, ConfigOption } from '@harnessdesk/protocol'

import { seatDefaultLabel } from '../src/seat-options.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

test('a bare Seat label reads fresh checkout defaults with no model pick', async () => {
  const calls: unknown[][] = []
  const runtime = Object.assign(new FakeRuntime(), {
    defaultSessionOptions: async (...args: unknown[]): Promise<readonly ConfigOption[]> => {
      calls.push(args)
      return [{ id: 'model', category: 'model', label: 'Model', type: 'select', currentValue: 'project/model', choices: [{ value: 'project/model', label: 'Project Model' }] }]
    },
  })
  assert.equal(await seatDefaultLabel(runtime, { runtime: 'fake' }, '/project'), `${runtime.info.presentation.name} · Project Model`)
  assert.deepEqual(calls, [['/project', {}, { fresh: true }]])
  assert.equal(await seatDefaultLabel(runtime, { runtime: 'fake', model: 'explicit' }, '/project'), null)
  assert.equal(calls.length, 1, 'an explicit model is never replaced by default observations')
})

test('no model control or no defaults capability makes no default claim', async () => {
  const runtime = new FakeRuntime()
  Object.defineProperty(runtime, 'defaultSessionOptions', { value: undefined, writable: true })
  assert.equal(await seatDefaultLabel(runtime, { runtime: 'fake' }, '/project'), null)
  const withDefaults = Object.assign(runtime, { defaultSessionOptions: async () => [] })
  assert.equal(await seatDefaultLabel(withDefaults, { runtime: 'fake' }, '/project'), null)
})

test('failed and silent default reads are bounded and never invent a model', async () => {
  const runtime: AgentRuntime = Object.assign(new FakeRuntime(), {
    defaultSessionOptions: async (): Promise<readonly ConfigOption[]> => { throw new Error('unavailable') },
  })
  assert.equal(await seatDefaultLabel(runtime, { runtime: 'fake' }, '/project'), null)
  runtime.defaultSessionOptions = () => new Promise(() => {})
  assert.equal(await seatDefaultLabel(runtime, { runtime: 'fake' }, '/project', 10), null)
})
