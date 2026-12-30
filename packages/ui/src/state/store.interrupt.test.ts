import { beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, turnId, type HostMethodName } from '@harnessdesk/protocol'

import { AppStore } from './store'

/**
 * A Stop button holds "Stopping" until the turn ends, and gives Stop back at
 * once when the agent refuses. That needs the store to say which happened:
 * it shows the refusal itself, so it answers rather than throws.
 */

const KEY = sessionKey(runtimeId('codex'), sessionId('01a04ec8-90f2-70b0'))

let store: AppStore
let refusal: Error | undefined
let answer: unknown

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  refusal = undefined
  answer = null
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'turn/interrupt' && refusal) throw refusal
    return answer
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

it('stops the turn it was pressed for, and says when that one had already ended', async () => {
  const notice = vi.spyOn(store, 'resultNotice')
  const address = { runtime: 'codex', sessionId: '01a04ec8-90f2-70b0' }
  await expect(store.interrupt(KEY, turnId('t-1'))).resolves.toBe(true)
  expect(store.transport.request).toHaveBeenLastCalledWith('turn/interrupt', { ...address, turn: 't-1' })
  expect(notice).not.toHaveBeenCalled()
  // Nothing was stopped, so Stop is given back at once for the turn that runs now.
  answer = { ended: true }
  await expect(store.interrupt(KEY, turnId('t-1'))).resolves.toBe(false)
  expect(notice).toHaveBeenCalledWith('info', 'That turn had already ended.')
  answer = null
  await store.interrupt(KEY)
  expect(store.transport.request).toHaveBeenLastCalledWith('turn/interrupt', address)
})

it('adds words to the turn they were written for', async () => {
  await store.steer([{ type: 'text', text: 'Not that file' }], KEY, undefined, turnId('t-1'))
  expect(store.transport.request).toHaveBeenLastCalledWith('turn/steer', {
    runtime: 'codex', sessionId: '01a04ec8-90f2-70b0', input: [{ type: 'text', text: 'Not that file' }], turn: 't-1',
  })
})
