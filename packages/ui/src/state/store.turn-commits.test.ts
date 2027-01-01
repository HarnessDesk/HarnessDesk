import { expect, it } from 'vitest'

import { runtimeId, sessionId, sessionKey } from '@harnessdesk/protocol'

import { closedTurnFilesKey } from './snapshot'
import { AppStore } from './store'

/** The host works a turn's commits out after it has ended, and says when; a card on screen reads the answer then. */

const at = { runtime: runtimeId('codex'), sessionId: sessionId('s1') }

it('counts each time the host says a turn’s answer changed, so a card reads it again', () => {
  const store = new AppStore('ws://localhost:0/')
  const hear = (notification: unknown) =>
    (store.transport as unknown as { handlers: { onNotification(notification: unknown): void } }).handlers.onNotification(notification)
  const key = closedTurnFilesKey(sessionKey(at.runtime, at.sessionId), 't1')
  expect(store.getSnapshot().answeredTurns.get(key)).toBeUndefined()
  hear({ method: 'session/turnCommitted', params: { ...at, turnId: 't1' } })
  expect(store.getSnapshot().answeredTurns.get(key)).toBe(1)
  // A reset or an amend changes an answer a second time.
  hear({ method: 'session/turnCommitted', params: { ...at, turnId: 't1' } })
  expect(store.getSnapshot().answeredTurns.get(key)).toBe(2)
})
