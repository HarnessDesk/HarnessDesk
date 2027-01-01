import { useMemo } from 'react'
import type { LeadWaiting, LeadWaitingChange, SessionQueue } from '@harnessdesk/protocol'
import { describeQueued, type QueueEdit } from '../lib/queue'
import { WaitingMessages } from './WaitingMessages'
import { REFUSALS, leadRefusalText } from './lead-refusals'

const heldWords = ({ held, refusal }: LeadWaiting, label: string): string => held === 'stopped' ? `${label} was stopped.`
  : held === 'restarted' ? 'Stopped when HarnessDesk quit.'
  : held === 'question' ? `${label} asked you something. Answer first, or press Continue.`
  : held === 'runner' ? `${label} runs on another agent or account now.`
  : held === 'refused' && refusal ? REFUSALS[refusal]
  : `${label} did not finish.`

/** What the person wrote while the Lead was at work, in the list a chat's waiting messages have. */
export const LeadWaitingMessages = ({ waiting, edits, label, working, goal, onChange, onEdit, onUnsaved }: {
  readonly waiting: LeadWaiting | undefined; readonly edits: Map<string, QueueEdit>; readonly label: string; readonly working: boolean
  /** An agreed goal is in hand, which a message does not end. */
  readonly goal: boolean
  readonly onChange: (change: LeadWaitingChange) => void
  readonly onEdit: (id: string, rev: number, text: string) => Promise<unknown>
  readonly onUnsaved: (text: string, why: string) => void
}) => {
  const queue = useMemo((): SessionQueue | null => waiting ? {
    messages: waiting.messages.map(({ id, text, at, rev }) => ({ id, input: [{ type: 'text', text }], queuedAt: at, state: 'queued', rev })),
    status: waiting.held ? 'paused' : 'waiting', reason: waiting.held ? heldWords(waiting, label) : null } : null, [waiting, label])
  const behindGoal = working && goal
  return <WaitingMessages queue={queue} owner="lead" edits={edits} until={`${label} is done`}
    sendNow={{ title: behindGoal ? `Goes when ${label} is done` : working ? 'Stop this reply and send this message' : 'Send this message now', disabled: behindGoal }}
    onEdit={async (id, input) => {
      const rev = waiting?.messages.find(message => message.id === id)?.rev ?? 0
      try { await onEdit(id, rev, describeQueued(input).text) } catch (error) { throw new Error(leadRefusalText(error, true)) }
    }}
    onMove={(id, to) => onChange({ action: 'move', id, to })} onDiscard={() => onChange({ action: 'clear' })}
    onSendNow={(id, rev) => onChange({ action: 'now', id, rev })} onRemove={(id, rev) => onChange({ action: 'remove', id, rev })}
    onUnsaved={(_owner, { text, detail }) => onUnsaved(text, detail)} onContinue={() => onChange({ action: 'continue' })} />
}
