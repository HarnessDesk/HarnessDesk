import { useState, type ReactNode } from 'react'
import { LEAD_PULL_REQUEST_REF, sessionKey, type CheckUnseen, type LeadProofLine, type LeadWorkCard } from '@harnessdesk/protocol'
import { Button, DecisionActionGroup, DecisionCard, ListRow, ListRows, OutcomeMark, Spinner, Text } from '../design'
import { leadProofReading, leadProofWords, type LeadProofLook } from '../lib/lead-proof'
import { openExternal } from '../lib/desktop'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'
import { CommentIcon, NotSoIcon, TodoDoneIcon, UnknownIcon, UserIcon } from './Icons'
import { leadRefusalText } from './lead-refusals'
import { leadWorkChat } from './LeadWork'
import { RunCheck } from './RunCheck'
import { useLeadCalled } from './use-lead-name'

/** A tick is the desk's own finding or the person's word. Another agent's word is a speech bubble, never a tick. */
const MARKS: Readonly<Record<LeadProofLook, ReactNode>> = {
  shown: <OutcomeMark tone="success"><TodoDoneIcon size={16} /></OutcomeMark>,
  person: <OutcomeMark tone="success"><UserIcon size={16} /></OutcomeMark>,
  failed: <OutcomeMark tone="danger"><NotSoIcon size={16} /></OutcomeMark>,
  against: <OutcomeMark tone="warning"><CommentIcon size={16} /></OutcomeMark>,
  opinion: <CommentIcon size={16} />,
  missing: <OutcomeMark tone="warning"><UnknownIcon size={16} /></OutcomeMark>,
  waived: <OutcomeMark><TodoDoneIcon size={16} /></OutcomeMark>,
  running: <Spinner size="sm" aria-hidden />,
}

/**
 * Finished work, read back against what the person asked for: one row for each thing, and what shows it is done.
 *
 * Every mark is the desk's record, another agent's opinion under its name, or the person's own word; the Lead cannot
 * write one, so this card never says more than the desk knows. A line nothing shows says so, with the way to find out.
 */
export const LeadProofCard = ({ card, onAsk }: { readonly card: LeadWorkCard; /** Sends the Lead a message; left out while none can be sent. */ readonly onAsk?: (text: string) => void }) => {
  const store = useStore(), snapshot = useSnapshot(), called = useLeadCalled()
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState<{ readonly line: string; readonly unseen: CheckUnseen } | null>(null)
  const proof = card.proof
  const settle = async (line: string, work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(line); setError(null)
    try { await work() } catch (failure) { setAsking(null); setError(leadRefusalText(failure)) } finally { setBusy(null) }
  }
  /** Runs what the line names. A command this computer has not run before is shown first, and runs on the person's yes. */
  const approve = async (line: string, answer?: { readonly seen: string; readonly digest: string; readonly folder: string }) => {
    const result = await store.lead.approveWorkCheck(card.id, line, answer)
    if (result.kind === 'unseen') setAsking({ line, unseen: result.unseen })
    else { setAsking(null); if (result.proved.problem) setError(sanitizeText(result.proved.problem)) }
  }
  const check = (line: LeadProofLine) => settle(line.id, async () => {
    const proved = await store.lead.checkWork(card.id, line.id)
    if (proved.unapproved?.includes(line.id)) await approve(line.id)
    else if (proved.problem) setError(sanitizeText(proved.problem))
  })
  const chat = leadWorkChat(card), pr = card.links.prs.at(-1)?.match(LEAD_PULL_REQUEST_REF)
  const folder = chat ? snapshot.sessions.get(sessionKey(chat.runtime, chat.session))?.cwd : undefined
  const open = folder ? <Button variant="outline" onClick={() => store.openDestination({ kind: 'changes-review', root: folder, returnTo: { kind: 'conversation', session: null } })}>Open changes</Button>
    : chat && <Button variant="outline" onClick={() => { void store.openSession(chat.session, { runtime: chat.runtime }) }}>Open chat</Button>
  // Finished, and nobody wrote down what it was to show: that is said, with the way to have it looked at.
  if (!proof) return <DecisionCard heading={sanitizeText(card.title)} aside={<Text role="meta">Not checked</Text>} data-lead-proof={card.id}
    actions={<>{onAsk && <Button onClick={() => onAsk(`Check “${card.title}” against what I asked for, line by line.`)}>{`Ask ${called} to check it`}</Button>}{open}</>} />
  // One act is the loud one: the first line nothing shows yet. One another agent said yes to can wait.
  const first = proof.lines.find(line => { const read = leadProofReading(line, proof.version); return read.open && read.look !== 'opinion' })?.id
  return <DecisionCard heading={sanitizeText(card.title)} aside={<Text role="meta" numeric>{leadProofWords(proof)}</Text>} data-lead-proof={card.id}
    actions={<>
      {open}
      {pr && <Button variant="outline" title={`${pr[1]}/${pr[2]}#${pr[3]}`} onClick={() => openExternal(`https://github.com/${pr[1]}/${pr[2]}/pull/${pr[3]}`)}>Open pull request</Button>}
    </>}>
    <ListRows surface="decision" aria-label="What you asked for">{proof.lines.map(line => {
      const read = leadProofReading(line, proof.version), text = sanitizeText(line.text)
      return <ListRow key={line.id} size="sm" data-proof-line={line.id} data-proof={read.look} lead={MARKS[read.look]} title={text} wrapTitle
        subtitle={read.detail ? sanitizeText(read.detail) : undefined} wrapSubtitle
        trail={<Text role="meta">{sanitizeText(read.label)}</Text>}
        meta={read.open ? <DecisionActionGroup>
          {line.need !== 'look' && <Button size="sm" variant={line.id === first ? 'default' : 'outline'} disabled={busy !== null} aria-busy={busy === line.id} aria-label={`Check it: ${text}`} onClick={() => void check(line)}>Check it</Button>}
          <Button size="sm" variant={line.need === 'look' && line.id === first ? 'default' : 'outline'} disabled={busy !== null} aria-label={`I checked it: ${text}`} onClick={() => void settle(line.id, () => store.lead.judgeWork(card.id, line.id, 'checked', proof.version))}>I checked it</Button>
          <Button size="sm" variant="outline" disabled={busy !== null} aria-label={`Not needed: ${text}`} onClick={() => void settle(line.id, () => store.lead.judgeWork(card.id, line.id, 'not-needed', proof.version))}>Not needed</Button>
        </DecisionActionGroup> : undefined} />
    })}</ListRows>
    {error && <Text as="p" role="muted" tone="warning">{error}</Text>}
    {asking && <RunCheck unseen={asking.unseen} busy={busy !== null} record={false} onCancel={() => setAsking(null)}
      onRun={() => void settle(asking.line, () => approve(asking.line, { seen: asking.unseen.check.run, digest: asking.unseen.digest, folder: asking.unseen.cwd }))} />}
  </DecisionCard>
}
