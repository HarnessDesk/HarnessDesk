// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { RefreshHeldDialog } from './RefreshHeldDialog'

const AGENT = runtimeId('test-runtime')
const REASON = 'Agent still runs “npm run dev”; it will re-read once that finishes.'
let root: Root, box: HTMLElement, store: AppStore
/** The store tells its readers a moment after it has changed. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const button = (label: string) => [...document.querySelectorAll('button')].find(one => one.textContent === label)

beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { activeRuntime: AGENT, runtimes: [{ id: AGENT, presentation: { name: 'Agent' } }] })
})
afterEach(async () => { await act(async () => root.unmount()); box.remove() })

const press = async (answer: object) => {
  const request = vi.spyOn(store.transport, 'request').mockResolvedValue({ checkedAt: 1, installation: null, refreshed: false, ...answer } as never)
  await act(async () => root.render(<StoreProvider store={store}><RefreshHeldDialog /></StoreProvider>))
  await act(async () => { await store.refreshCatalog(undefined, { pressed: true }); await settle() })
  return () => request.mock.calls.filter(([method]) => method === 'runtime/refreshCatalog').map(([, params]) => params)
}

it('a pressed refresh over background work names it, and restarts only when the person says so', async () => {
  const asked = await press({ reason: REASON, anyway: true })
  expect(document.body.textContent).toContain(REASON)
  await act(async () => { button('Keep it running')!.click(); await settle() })
  expect(button('Restart anyway')).toBeUndefined()
  expect(asked()).toEqual([{ runtime: AGENT }])
  await act(async () => { await store.refreshCatalog(undefined, { pressed: true }); await settle() })
  await act(async () => { button('Restart anyway')!.click(); await settle() })
  expect(asked()).toEqual([{ runtime: AGENT }, { runtime: AGENT }, { runtime: AGENT, anyway: true }])
})

it('a pressed refresh that anything else stands in the way of says why, and offers nothing', async () => {
  await press({ reason: 'A turn is in flight; it will re-read once that finishes.' })
  expect(button('Restart anyway')).toBeUndefined()
  expect(store.getSnapshot().notices.at(-1)?.message).toBe('A turn is in flight; it will re-read once that finishes.')
})

it('one nobody pressed says nothing', async () => {
  await press({ refreshed: true })
  vi.spyOn(store.transport, 'request').mockResolvedValue({ checkedAt: 1, installation: null, refreshed: false, reason: REASON, anyway: true } as never)
  await act(async () => { await store.refreshCatalog() })
  expect([store.getSnapshot().refreshHeld, store.getSnapshot().notices.length]).toEqual([null, 0])
})
