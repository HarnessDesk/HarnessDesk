import { useState } from 'react'
import { LEAD_PULL_REQUEST_REF, sessionKey, type CheckUnseen, type LeadWorkCard } from '@harnessdesk/protocol'
import { Button, LeadProof } from '../design'
import { leadProofReading, leadProofWords } from '../lib/lead-proof'
import { openExternal } from '../lib/desktop'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'
import { leadRefusalText } from './lead-refusals'
import { leadWorkChat } from './LeadWork'
import { RunCheck } from './RunCheck'
import { useLeadCalled } from './use-lead-name'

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
  const check = (line: string) => settle(line, async () => {
    const proved = await store.lead.checkWork(card.id, line)
    if (proved.unapproved?.includes(line)) await approve(line)
    else if (proved.problem) setError(sanitizeText(proved.problem))
  })
  const chat = leadWorkChat(card), pr = card.links.prs.at(-1)?.match(LEAD_PULL_REQUEST_REF)
  const folder = chat ? snapshot.sessions.get(sessionKey(chat.runtime, chat.session))?.cwd : undefined
  const open = folder ? <Button data-free="" variant="outline" onClick={() => store.openDestination({ kind: 'changes-review', root: folder, returnTo: { kind: 'conversation', session: null } })}>Open changes</Button>
    : chat && <Button data-free="" variant="outline" onClick={() => { void store.openSession(chat.session, { runtime: chat.runtime }) }}>Open chat</Button>
  // Finished, and nobody wrote down what it was to show: that is said, with the way to have it looked at.
  if (!proof) return <LeadProof id={card.id} title={sanitizeText(card.title)}
    actions={<>{onAsk && <Button onClick={() => onAsk(`Check “${card.title}” against what I asked for, line by line.`)}>{`Ask ${called} to check it`}</Button>}{open}</>} />
  return <LeadProof id={card.id} title={sanitizeText(card.title)} count={leadProofWords(proof)} busy={busy} error={error}
    rows={proof.lines.map(line => {
      const read = leadProofReading(line, proof.version)
      return { id: line.id, text: sanitizeText(line.text), look: read.look, label: sanitizeText(read.label), open: read.open, byLook: line.need === 'look', ...(read.detail ? { detail: sanitizeText(read.detail) } : {}) }
    })}
    onCheck={line => void check(line)}
    onChecked={line => void settle(line, () => store.lead.judgeWork(card.id, line, 'checked', proof.version))}
    onNotNeeded={line => void settle(line, () => store.lead.judgeWork(card.id, line, 'not-needed', proof.version))}
    actions={<>
      {open}
      {pr && <Button data-free="" variant="outline" title={`${pr[1]}/${pr[2]}#${pr[3]}`} onClick={() => openExternal(`https://github.com/${pr[1]}/${pr[2]}/pull/${pr[3]}`)}>Open pull request</Button>}
    </>}>
    {asking && <RunCheck unseen={asking.unseen} busy={busy !== null} record={false} onCancel={() => setAsking(null)}
      onRun={() => void settle(asking.line, () => approve(asking.line, { seen: asking.unseen.check.run, digest: asking.unseen.digest, folder: asking.unseen.cwd }))} />}
  </LeadProof>
}
