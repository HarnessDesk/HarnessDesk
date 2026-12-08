import { afterEach, expect, it, vi } from 'vitest'
import type { HostMethodName } from '@harnessdesk/protocol'
import { AppStore } from './store'

afterEach(() => localStorage.clear())

const storeWith = (preferences: () => Promise<Record<string, unknown>>) => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'app/state/get') return preferences()
    return null
  }) as never)
  return store
}

it('starts at the size the window last drew at, before preferences arrive', () => {
  localStorage.setItem('hd-text-size', '1.25')
  expect(storeWith(async () => ({})).getSnapshot().textSize).toBe(1.25)
})

it('ignores a cached size that is not one of the steps', () => {
  localStorage.setItem('hd-text-size', '3')
  expect(storeWith(async () => ({})).getSnapshot().textSize).toBe(1)
})

it('keeps a size stepped to before preferences load rather than the loaded one', async () => {
  let answer!: (value: Record<string, unknown>) => void
  const store = storeWith(() => new Promise(done => { answer = done }))
  const loading = store.loadPreferences()
  store.stepTextSize(1)
  answer({ textSize: 0.8 })
  await loading
  expect(store.getSnapshot().textSize).toBe(1.1)
  expect(localStorage.getItem('hd-text-size')).toBe('1.1')
})

it('takes the saved size when nothing was chosen first, and keeps it for the next launch', async () => {
  const store = storeWith(async () => ({ textSize: 1.5 }))
  await store.loadPreferences()
  expect(store.getSnapshot().textSize).toBe(1.5)
  expect(localStorage.getItem('hd-text-size')).toBe('1.5')
})
