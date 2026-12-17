import assert from 'node:assert/strict'
import test from 'node:test'
import { dispatch, type HostContext } from '../src/methods/index.js'

test('computer settings use only the host capability and preserve failures', async () => {
  const settings = { enabled: false, alwaysAllow: [], alwaysDeny: [] }
  const state = { settings, available: true, permissions: { accessibility: false, screenRecording: false } }
  const calls: unknown[] = []
  const ctx = { computer: {
    state: async () => state,
    configure: async (value: unknown) => { calls.push(value); return state },
    requestPermissions: async () => { calls.push('request'); return state },
    openPermissionSettings: async (permission: string) => { calls.push(permission) },
  } } as unknown as HostContext
  assert.equal(await dispatch(ctx, 'computer/state', {}), state)
  assert.equal(await dispatch(ctx, 'computer/configure', { settings }), state)
  assert.equal(await dispatch(ctx, 'computer/requestPermissions', {}), state)
  await dispatch(ctx, 'computer/openPermissionSettings', { permission: 'accessibility' })
  assert.deepEqual(calls, [settings, 'request', 'accessibility'])
  await assert.rejects(dispatch({} as HostContext, 'computer/state', {}), /Computer use is not available on this machine\./)
})
