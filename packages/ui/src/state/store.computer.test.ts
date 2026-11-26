import { expect, it, vi } from 'vitest'
import { AppStore } from './store'
it('uses the local computer settings wire without exposing it as a runtime tool', async () => {
  const store = new AppStore('ws://localhost:0/')
  const settings = { enabled: true, alwaysAllow: ['com.apple.TextEdit'], alwaysDeny: [] }
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue(undefined as never)
  await store.readComputer()
  await store.configureComputer(settings)
  await store.requestComputerPermissions()
  await store.openComputerPermissionSettings('accessibility')
  expect(request.mock.calls).toEqual([
    ['computer/state', {}], ['computer/configure', { settings }], ['computer/requestPermissions', {}], ['computer/openPermissionSettings', { permission: 'accessibility' }],
  ])
})
