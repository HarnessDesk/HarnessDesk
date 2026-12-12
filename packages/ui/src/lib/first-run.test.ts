import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, turnId, type Session, type SessionSummary } from '@harnessdesk/protocol'

import { emptySnapshot } from '../state/store'
import { hasWorkedHere, isFirstRun, needsDeskWorkedCheck } from './first-run'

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

it('a first run waits for the index and ends with the first finished turn anywhere it has read', () => {
  const done = { ...row, lastCompletedAt: 1234 }
  const known = { ...emptySnapshot(), historyLoaded: true, deskWorked: false }
  expect(isFirstRun({ ...emptySnapshot() })).toBe(false)
  expect(isFirstRun(known)).toBe(true)
  expect(isFirstRun({ ...known, history: [row] })).toBe(true)
  expect(isFirstRun({ ...known, history: [done] })).toBe(false)
  expect(isFirstRun({ ...known, historyIdentity: [done] })).toBe(false)
})

it('the sidebar index alone cannot say a desk is new: archived work counts too', () => {
  // The index answered with nothing unarchived, but whether an archived
  // conversation finished a turn is not known yet.
  expect(isFirstRun({ ...emptySnapshot(), historyLoaded: true })).toBe(false)
  expect(needsDeskWorkedCheck({ ...emptySnapshot(), historyLoaded: true })).toBe(true)
  expect(isFirstRun({ ...emptySnapshot(), historyLoaded: true, deskWorked: true })).toBe(false)
  expect(needsDeskWorkedCheck({ ...emptySnapshot(), historyLoaded: true, deskWorked: true })).toBe(false)
  expect(needsDeskWorkedCheck({ ...emptySnapshot() })).toBe(false)
  expect(needsDeskWorkedCheck({ ...emptySnapshot(), historyLoaded: true, history: [{ ...row, lastCompletedAt: 1 }] })).toBe(false)
})
