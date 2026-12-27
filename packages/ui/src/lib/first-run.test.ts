import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, turnId, type Session, type SessionSummary, type TeamState } from '@harnessdesk/protocol'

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

it('a Team with a member counts as a desk already in use before history catches up', () => {
  const known = { ...emptySnapshot(), historyLoaded: true, deskWorked: false }
  const team: TeamState = { id: 'team', root: row.cwd, name: 'Checkout', updatedAt: 1, messaging: true,
    members: [sessionKey(row.runtime, row.id)], intents: [], channel: [] }
  expect(isFirstRun({ ...known, teams: new Map([['team', team]]) })).toBe(false)
  expect(needsDeskWorkedCheck({ ...known, deskWorked: null, teams: new Map([['team', team]]) })).toBe(false)
})
