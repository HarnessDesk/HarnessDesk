import { useMemo } from 'react'
import { itemId, sessionId, sessionKey, turnId, type Session, type Turn } from '@harnessdesk/protocol'

import { SessionTree } from '../components/SessionTree'
import { TurnWork } from '../components/TurnWork'
import { StoreProvider, useSnapshot } from '../state/context'
import { useTheme } from '../state/theme'
import { previewStore } from './harness'
import { previewSession } from './sidebar-fixture'
import { Frame } from './main'

const key = sessionKey(previewSession.runtime, sessionId('quiet-conversation'))

const QuietPreview = () => {
  useTheme()
  const snapshot = useSnapshot()
  const turn = snapshot.sessions.get(key)!.turns[0]!
  return <main className="grid gap-4 p-4">
    <Frame id="quiet-conversation" title="Quiet conversation">
      <div className="grid gap-4 sm:grid-cols-[var(--hd-sidebar-width)_1fr]">
        <SessionTree now={Date.now()} />
        <TurnWork turn={turn} work={turn.items} root={previewSession.cwd} />
      </div>
    </Frame>
  </main>
}

export const QuietRunFrames = () => {
  const store = useMemo(() => {
    const now = Date.now()
    const turn: Turn = { id: turnId('quiet-turn'), startedAt: now - 14 * 60_000, status: 'inProgress',
      items: [{ id: itemId('thought'), type: 'reasoning', summary: [], content: [] }] }
    const session: Session = {
      ...previewSession, id: sessionId('quiet-conversation'), title: 'Check the checkout retry', status: { type: 'active' },
      quietSince: now - 12 * 60_000, turns: [turn], itemsLoaded: true,
    }
    const frame = previewStore({ sessions: new Map([[key, session]]), history: [session], activeSessionKey: key,
      teams: new Map(), goals: new Map(),
      theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' })
    const update = (session: Session) => frame.patch({ sessions: new Map([[key, session]]), history: [session] })
    Object.assign(frame, {
      keepWaiting: () => update({ ...session, quietSince: undefined }),
      interrupt: () => { update({ ...session, quietSince: undefined, status: { type: 'idle' }, turns: [{ ...turn, status: 'interrupted' }] }); return true },
    })
    return frame
  }, [])
  return <StoreProvider store={store}><QuietPreview /></StoreProvider>
}
