import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AppStore, SCAN_REFRESH_MS } from './store'
import type { TransportEvents } from '../lib/transport'

let store: AppStore

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  store = new AppStore('ws://localhost:0/')
})
afterEach(() => { vi.useRealTimers() })

const progress = (filesDone: number, running = true) => {
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'usage/scanProgress', params: { progress: {
    running, filesDone, filesTotal: 7133, bytesDone: 0, bytesTotal: 0, startedAt: 0, finishedAt: running ? null : Date.now(), error: null,
  } } } as never)
}

it('ticks once for the window when a scan first counts something, then at most every five seconds', () => {
  expect(SCAN_REFRESH_MS).toBe(5_000)
  const tick = () => store.getSnapshot().scanRefresh
  const start = tick()
  progress(0)
  expect(tick()).toBe(start)
  progress(20)
  expect(tick()).toBe(start + 1)
  // Every file between ticks is the same read.
  progress(40); progress(60)
  expect(tick()).toBe(start + 1)
  vi.advanceTimersByTime(SCAN_REFRESH_MS - 1)
  expect(tick()).toBe(start + 1)
  vi.advanceTimersByTime(1)
  expect(tick()).toBe(start + 2)
  // Nothing new counted since: no tick.
  vi.advanceTimersByTime(SCAN_REFRESH_MS * 3)
  expect(tick()).toBe(start + 2)
  // Counting again after a quiet spell is read at once.
  progress(80)
  expect(tick()).toBe(start + 3)
  // A scan that ends drops its pending tick; the finished scan has its own read.
  progress(100)
  progress(7133, false)
  vi.advanceTimersByTime(SCAN_REFRESH_MS)
  expect(tick()).toBe(start + 3)
  // The next scan ticks at once on its first count.
  progress(1)
  expect(tick()).toBe(start + 4)
})
