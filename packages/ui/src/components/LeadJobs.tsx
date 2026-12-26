import type { LeadWorkCard } from '@harnessdesk/protocol'
import { LeadJobList } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { leadWorkLook, leadWorkShown } from '../lib/lead-proof'
import { useStore } from '../state/context'
import { LeadWorkFace, leadWorkChat } from './LeadWork'

/** The jobs a reply handed out, under it: a press opens the chat that has one. */
export const LeadJobs = ({ cards }: { readonly cards: readonly LeadWorkCard[] }) => {
  const store = useStore()
  return <LeadJobList jobs={cards.map(card => {
    const chat = leadWorkChat(card), look = leadWorkLook(card.group, card)
    return { id: card.id, title: sanitizeText(card.title), mark: <LeadWorkFace card={card} />, ...(look ? { look } : {}),
      facts: [card.project, card.blocker, leadWorkShown(card)].filter((part): part is string => !!part).map(sanitizeText),
      ...(chat ? { onOpen: () => { void store.openSession(chat.session, { runtime: chat.runtime }) } } : {}) }
  })} />
}
