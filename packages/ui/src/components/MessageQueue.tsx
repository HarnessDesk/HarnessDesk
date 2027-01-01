import { QUEUE_REVIEWING, reviewRunning, runningTurnId } from '@harnessdesk/protocol'

import { useActiveSession, useQueue, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { describeQueued, queuedChips } from '../lib/queue'
import { isRecordConversation, RECORD_REASON } from '../lib/team-record'
import { WaitingMessages } from './WaitingMessages'

/**
 * What the user has waiting for this conversation.
 *
 * Above the composer rather than at the tail of the transcript: the queue is
 * *the draft's* future, not the conversation's past, and a strip that scrolls
 * away is a strip that gets forgotten with three messages in it. It sits with
 * the goal and the running jobs for the same reason — ambient state about the
 * conversation. An unconfirmed send keeps a warning here until it is resolved.
 *
 * The host owns the order and the delivery; every control here is a request,
 * and the rows redraw from the `session/queue` event that answers it. That is
 * what keeps two windows on the same conversation from disagreeing.
 */
export const MessageQueue = () => {
  const store = useStore()
  const key = useSessionKey()
  const snapshot = useSnapshot()
  const record = isRecordConversation(snapshot.goals.values(), key)
  const queue = useQueue()
  const session = useActiveSession()
  const runtime = useRuntime()
  // A turn to act on, not only a busy agent: between two turns there is none.
  const turnRunning = runningTurnId(session) !== undefined
  // Where "Send now" would add the message to a review, it is off, as the composer's own adding is.
  const reviewing = runtime.capabilities.steer && reviewRunning(session)
  // What "Send now" does depends on the turn and the agent, so its hover says which.
  const sendNowTitle = record ? RECORD_REASON
    : reviewing ? QUEUE_REVIEWING
    : !turnRunning ? 'Send this message now'
      : runtime.capabilities.steer ? 'Add this message to the running turn'
        : 'Stop the running turn and send this message'
  return <WaitingMessages
    queue={queue} owner={key} edits={store.queueEdits} until="this turn ends" sendNow={{ title: sendNowTitle, disabled: record || reviewing }}
    onEdit={(id, input, owner) => store.updateQueued(id, input, owner ?? undefined)}
    onMove={(id, to) => void store.moveQueued(id, to, key ?? undefined)}
    onDiscard={(dismiss) => void (dismiss ? store.clearQueue(key ?? undefined, true) : store.clearQueue(key ?? undefined))}
    onSendNow={(id, rev) => void store.sendQueuedNow(id, key ?? undefined, rev)}
    onRemove={(id, rev) => void store.unqueue(id, key ?? undefined, rev)}
    onUnsaved={(owner, { id, text, input, detail }) => store.addRecoverableDraft(owner, {
      sourceId: id, originQueueRowId: id, text, attachments: queuedChips(describeQueued(input)), detail: `${detail} Restore it to the composer.` })}
  />
}
