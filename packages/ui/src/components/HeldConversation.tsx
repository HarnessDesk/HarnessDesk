import type { ComponentProps } from 'react'

import { ConversationComposerFrame, ConversationDock, ConversationShell, FaultBoundary, PaneColumn, ReadingMeasure } from '../design'
import { useSessionKey, useSnapshot } from '../state/context'
import { Approvals } from './Approvals'
import { Conversation } from './Conversation'
import { StopTurn } from './StopTurn'

/**
 * A conversation wherever one is mounted, held to its own place.
 *
 * The desk's own question and Stop live inside `Conversation`, over its
 * composer. When the whole of it cannot be drawn they are drawn here instead:
 * a request never goes away because something beside it failed. The agent's own
 * request is mounted next to this, not in it.
 */
export const HeldConversation = (props: ComponentProps<typeof Conversation>) => {
  const key = useSessionKey()
  const session = useSnapshot().sessions.get(key!)
  return <FaultBoundary part="conversation" size="area" subject={key} content={session} frame={notice => <ConversationShell>
    {notice}
    <ConversationDock>
      <PaneColumn inset="docked"><ReadingMeasure><Approvals placement="docked" gatewayOnly /></ReadingMeasure></PaneColumn>
      <ConversationComposerFrame replacement={<StopTurn />} />
    </ConversationDock>
  </ConversationShell>}><Conversation {...props} /></FaultBoundary>
}
