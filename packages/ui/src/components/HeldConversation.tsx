import type { ComponentProps } from 'react'

import { ConversationComposerFrame, ConversationDock, ConversationShell, FaultBoundary, PaneColumn, ReadingMeasure } from '../design'
import { useSessionKey, useSnapshot } from '../state/context'
import { Approvals } from './Approvals'
import { Conversation } from './Conversation'
import { StopTurn } from './StopTurn'

/** The fault frame uses the same request slot when the conversation itself cannot draw. */
export const HeldConversation = (props: ComponentProps<typeof Conversation>) => {
  const key = useSessionKey()
  const session = useSnapshot().sessions.get(key!)
  return <FaultBoundary part="conversation" size="area" subject={key} content={session} frame={notice => <ConversationShell dockInFlow>
    {notice}
    <ConversationDock>
      {props.showRequests !== false && <PaneColumn inset="docked"><ReadingMeasure><Approvals key={key} /></ReadingMeasure></PaneColumn>}
      <ConversationComposerFrame replacement={<StopTurn />} />
    </ConversationDock>
  </ConversationShell>}><Conversation {...props} /></FaultBoundary>
}
