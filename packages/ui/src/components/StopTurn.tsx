import { isStoppable, stoppableTurnId, type SessionKey } from '@harnessdesk/protocol'

import { Button } from '../design'
import { usePane, useSessionKey, useSnapshot, useStore } from '../state/context'
import { draftIdOf } from '../state/snapshot'
import { StopIcon } from './Icons'

/** Stop, for where the composer that carries it could not be drawn: this conversation's, or that of every one named. */
export const StopTurn = ({ keys }: { readonly keys?: readonly SessionKey[] }) => {
  const store = useStore(), snapshot = useSnapshot(), own = useSessionKey(), pane = usePane()
  const draft = draftIdOf(snapshot, pane?.paneId.split(':')[0])
  const running = (keys ?? (own ? [own] : [])).filter(key => {
    const session = snapshot.sessions.get(key)
    return session !== undefined && isStoppable(session)
  })
  const starting = !keys && own === null && snapshot.draftsStarting.has(draft)
  if (!starting && running.length === 0) return null
  return <Button type="button" variant="outline" size="sm" onClick={() => {
    if (starting) store.stopStart(draft)
    for (const key of running) void store.interrupt(key, stoppableTurnId(snapshot.sessions.get(key))).catch(() => undefined)
  }}><StopIcon size={12} />Stop</Button>
}
