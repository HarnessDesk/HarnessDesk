import type { LeadWorkCard } from '@harnessdesk/protocol'
import { Card, ListRow, ListRows } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { leadWorkShown } from '../lib/lead-proof'
import { useStore } from '../state/context'
import { LeadWorkFace, LeadWorkMark, leadWorkChat } from './LeadWork'

/** The jobs a reply handed out, under it: who has each one, in which project, and where it stands now. */
export const LeadJobs = ({ cards }: { readonly cards: readonly LeadWorkCard[] }) => {
  const store = useStore()
  return <Card variant="plate" spacing="flush" data-slot="lead-jobs"><ListRows aria-label="Jobs">{cards.map(card => {
    const chat = leadWorkChat(card), shown = leadWorkShown(card)
    return <ListRow key={card.id} as={chat ? 'button' : 'div'} data-lead-job={card.id} lead={<LeadWorkFace card={card} />} title={sanitizeText(card.title)} wrapTitle
      subtitle={[card.project, card.blocker, shown].filter((part): part is string => !!part).map(sanitizeText).join(' · ') || undefined} wrapSubtitle
      trail={<LeadWorkMark group={card.group} card={card} />} interactive={!!chat} onClick={chat ? () => { void store.openSession(chat.session, { runtime: chat.runtime }) } : undefined} />
  })}</ListRows></Card>
}
