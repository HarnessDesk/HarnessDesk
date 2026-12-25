import { expect, it, vi } from 'vitest'
import { runtimeId, type RuntimeHealth } from '@harnessdesk/protocol'
import { canBeFixedInATerminal } from '../lib/readiness'
import { AppStore } from './store'

const unavailable = (reason: Extract<RuntimeHealth, { state: 'unavailable' }>['reason']): RuntimeHealth => ({ state: 'unavailable', reason, message: 'It cannot run.' })

const desk = (health: RuntimeHealth) => {
  const store = new AppStore('ws://localhost:0/')
  const id = runtimeId('alpha')
  Object.assign(store.getSnapshot(), { runtimes: [{ id }], healthByRuntime: { [id]: health } })
  return store
}

it('only what a terminal can fix is looked for again', () => {
  expect((['notInstalled', 'unreadable', 'versionTooOld', 'spawnFailed', 'crashed', 'unknown'] as const).filter(reason => canBeFixedInATerminal(unavailable(reason))))
    .toEqual(['notInstalled', 'unreadable', 'versionTooOld'])
  expect([{ state: 'ready' } as const, { state: 'idle' } as const, null, undefined].some(canBeFixedInATerminal)).toBe(false)
})

it('several askers at once share one look, and a desk that cannot look is no error', async () => {
  const store = desk(unavailable('notInstalled'))
  const request = vi.spyOn(store.transport, 'request').mockRejectedValue(new Error('unknown method'))
  await Promise.all([store.lookAgain(), store.lookAgain()])
  expect(request.mock.calls).toEqual([['runtime/lookAgain', {}]])
  await store.lookAgain()
  expect(request).toHaveBeenCalledTimes(2)
})

it('a return asks only where something is missing', async () => {
  for (const [health, asked] of [[{ state: 'ready' }, 0], [unavailable('spawnFailed'), 0], [unavailable('notInstalled'), 1]] as const) {
    const store = desk(health)
    const request = vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
    await store.lookAgainIfMissing()
    expect(request).toHaveBeenCalledTimes(asked)
  }
})
