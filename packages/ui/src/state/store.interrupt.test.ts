import { beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A Stop button holds "Stopping" until the turn ends, and gives Stop back at
 * once when the agent refuses. That needs the store to say which happened:
 * it shows the refusal itself, so it answers rather than throws.
 */

const KEY = sessionKey(runtimeId('codex'), sessionId('01a04ec8-90f2-70b0'))

let store: AppStore
let refusal: Error | undefined

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  refusal = undefined
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'turn/interrupt' && refusal) throw refusal
    return null
  }) as never)
})

it('says a stop was accepted', async () => {
  await expect(store.interrupt(KEY)).resolves.toBe(true)
})

it('says a stop was refused, and shows why', async () => {
  refusal = new Error('The turn could not be stopped.')
  const notice = vi.spyOn(store, 'resultNotice')
  await expect(store.interrupt(KEY)).resolves.toBe(false)
  expect(notice).toHaveBeenCalledWith('warning', expect.stringContaining('could not be stopped'))
})
