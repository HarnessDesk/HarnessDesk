import type { ReactNode, Ref } from 'react'
import { Markdown } from '../../components/Markdown'
import { TranscriptAssistantMessage } from './ConversationShell'
import { Text } from './Settings'

/** A decision's evidence uses the shared assistant transcript. An active result keeps its controls beside it.
 * Explicit navigation scrolls these details and focuses the decision. An absent plan
 * offers only a needed-decision sentence, with no action that cannot reach it. */
export const LeadContract = ({ summary, children, cardId, cardType, focusRef, state }: {
  readonly summary?: string
  readonly children?: ReactNode
  readonly cardType?: string
  readonly cardId?: string
  readonly focusRef?: Ref<HTMLElement>
  readonly state?: string
}) => <TranscriptAssistantMessage><section ref={focusRef} tabIndex={-1} data-slot="lead-contract" data-lead-card={cardId} data-lead-card-type={cardType} aria-label="Lead decision" className="min-w-0 break-words">
  {summary !== undefined && <div data-lead-prose><Markdown text={summary} /></div>}
  {children}
  {state && <Text as="p" role="meta" data-lead-state>{state}</Text>}
</section></TranscriptAssistantMessage>
