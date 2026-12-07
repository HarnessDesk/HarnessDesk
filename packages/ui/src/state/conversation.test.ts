import { describe, expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, turnId, type CarryOnIncidentView, type Session } from '@harnessdesk/protocol'
import { canSwitchConversation } from './conversation'
import { emptySnapshot } from './snapshot'

const session: Session = { runtime: runtimeId('first'), id: sessionId('same'), cwd: '/repo/work', status: { type: 'idle' },
  createdAt: 1, updatedAt: 1, turns: [], itemsLoaded: true }
const key = sessionKey(session.runtime, session.id)

describe('switch admission from host snapshot facts', () => {
  it.each(['deciding', 'asked', 'waiting-reset', 'sending'] as const)('withholds switching during %s carry-on', state => {
    const snapshot = { ...emptySnapshot(), carryOnIncidents: new Map([[key, { runtime: session.runtime, sessionId: session.id, state } as CarryOnIncidentView]]) }
    expect(canSwitchConversation(snapshot, session)).toBe(false)
  })

  it.each(['cleared', 'stopped', 'moved'] as const)('allows switching after carry-on is %s', state => {
    const snapshot = { ...emptySnapshot(), carryOnIncidents: new Map([[key, { runtime: session.runtime, sessionId: session.id, state } as CarryOnIncidentView]]) }
    expect(canSwitchConversation(snapshot, session)).toBe(true)
  })

  it.each(['/repo/work', '/repo/work/nested'])('withholds switching in a known managed worktree at %s', cwd => {
    const snapshot = { ...emptySnapshot(), worktrees: [{ path: '/repo/work', managed: true, isMain: false, branch: 'work', head: null }] }
    expect(canSwitchConversation(snapshot, { ...session, cwd })).toBe(false)
  })

  it('preserves normal chats and distinguishes neighboring paths and native identities', () => {
    const snapshot = { ...emptySnapshot(), worktrees: [{ path: '/repo/worker', managed: true, isMain: false, branch: 'work', head: null }],
      carryOnIncidents: new Map([['other', { runtime: runtimeId('second'), sessionId: session.id, state: 'asked' } as CarryOnIncidentView]]) }
    expect(canSwitchConversation(snapshot, session)).toBe(true)
  })

  it('offers switching after a failed turn, when the status reads error, and not while it runs', () => {
    const failed: Session = { ...session, status: { type: 'error', message: 'Invalid API key' },
      turns: [{ id: turnId('t'), status: 'failed', items: [] }] }
    expect(canSwitchConversation(emptySnapshot(), failed)).toBe(true)
    expect(canSwitchConversation(emptySnapshot(), { ...session, status: { type: 'active' } })).toBe(false)
  })
})
