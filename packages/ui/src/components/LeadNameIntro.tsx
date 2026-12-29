import type { LeadName } from '@harnessdesk/protocol'
import { Button, InlineParts, LeadAvatar, LeadTurn, Text } from '../design'
import { LEAD_NAME_CHOICES } from './use-lead-name'

interface NameAsk { readonly pending: boolean; readonly onChoose: (name: LeadName) => void }

/** What the Lead is called, asked until it is answered. Pressing the name it has keeps it. */
export const LeadNameAsk = ({ pending, onChoose }: NameAsk) => <InlineParts role="group" aria-label="Name">
  <Text role="muted">Call me</Text>
  {LEAD_NAME_CHOICES.map(choice => <Button key={choice.name} variant="outline" size="sm" disabled={pending} onClick={() => onChoose(choice.name)}>{choice.label}</Button>)}
</InlineParts>

/** The same in the Lead's own line, at the head of a thread that began before it was answered. */
export const LeadNameIntro = ({ name, chosen, ...ask }: NameAsk & { readonly name: LeadName; readonly chosen: boolean }) => chosen ? null : <LeadTurn face={<LeadAvatar name={name} size="turn" />}>
  <LeadNameAsk {...ask} />
</LeadTurn>
