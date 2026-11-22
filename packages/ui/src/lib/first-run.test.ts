import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, turnId, type Session, type SessionSummary } from '@harnessdesk/protocol'

import { emptySnapshot } from '../state/store'
import { hasWorkedHere } from './first-run'

const row: SessionSummary = { id: sessionId('imported'), runtime: runtimeId('alpha'), cwd: '/work/project', status: { type: 'idle' }, createdAt: 1, updatedAt: 2 }

it('imported completed transcript turns do not count as work on this desk', () => {
  const session: Session = { ...row, itemsLoaded: true, turns: [{ id: turnId('t1'), status: 'completed', items: [] }] }
  const snapshot = { ...emptySnapshot(), history: [row], sessions: new Map([[sessionKey(row.runtime, row.id), session]]) }
  expect(hasWorkedHere(snapshot)).toBe(false)
})

it('a completion recorded by this desk counts without an open transcript', () => {
  const snapshot = { ...emptySnapshot(), history: [{ ...row, lastCompletedAt: 1234 }] }
  expect(hasWorkedHere(snapshot)).toBe(true)
})
