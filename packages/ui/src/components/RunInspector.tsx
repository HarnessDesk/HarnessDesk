import { RunComparison } from './RunComparison'
import { CommittedDocumentBlock } from './RunRoundCards'
import { mayBeDocument } from '../state/committed-document'
import { ToolProse, ToolSection, ToolFold, ToolBodyPinnedFoot, SectionHead, ListRows, ListRow } from '../design'
import { PluginIcon, ShieldIcon, AgentIcon, CheckIcon, UserIcon } from './Icons'
import { openExternal } from '../lib/desktop'
import { automaticRoundsClosed, checkoutWait, type FindingRoundPublication, type FindingView, type FlowCheckAttempt, type GoalState } from '@harnessdesk/protocol'
import { attemptWords, runTimeline, type RunTimelineInput } from '../lib/run-timeline'
import { costWords, runSeatCosts } from '../lib/run-cost'
import { runStateWord } from '../lib/run-state'
import type { SeatRow } from '../lib/team-overview'
export interface InspectorSeat {
  id: string
  name: string
  override?: string | null
  cost?: SeatRow['cost']
  onOpen?: () => void
}
export interface RunInspectorProps {
  readonly inspectionOnly?: boolean
  home?: string | null
  teamState?: GoalState | undefined
  input: RunTimelineInput
  /** The Team waits on the person for something this Run's record does not keep, such as a Seat's usage limit. */
  waiting?: boolean
  selectedRow: string | null
  /** Select another recorded card in the same step without dispatching work. */
  onSelect?: (row: string) => void
  doing?: ReadonlyMap<string, string | null>
  seats: readonly InspectorSeat[]
  faces?: ReadonlyMap<string, ReactNode>
  faceTints?: ReadonlyMap<string, Tint>
  pullRequest?: { number: number; url: string | null } | null
  flowFile?: ReactNode
  /** Abandons a card; rejects with the host's refusal. Without it a card offers no abandoning. */
  onAbandon?: (card: number) => Promise<void>
  onStop?: (() => void) | undefined
  /** Answers a person's step; rejects with the host's refusal. Without it the step's words are text. */
  onAnswer?: (card: number, outcome: string | null, note: string) => Promise<void>
  /** Opens the picker over a review step's attempts. */
  onPickAttempt?: (card: number) => void
  onSendBack?: (card: number, feedback: string) => Promise<void>
  publication?: FindingRoundPublication | null
  reviewActions?: ReviewActionsTarget
  /**
   * Why a finding that is not here may still exist: the read of them is still `reading`, or it `failed`.
   * Unset once every finding has been read. With no `input.findings` at all nothing has landed, so `reading`.
   */
  findingsRead?: 'reading' | 'failed'
  /** What this run still leaves open, for a person's step that is waiting: the same list its question shows. */
  findingsLeft?: FindingsLeft | null
  /**
   * Why this check's attempts are not in `input.attempts`: they are still being `read`, or the read `failed`. Incomplete
   * histories are card-scoped on `input.incompleteAttempts` so another check's damaged record does not taint this one.
   */
  attemptsRead?: 'reading' | 'failed'
}

import { FlowConsentFacts, FlowOutputFacts, Button, SummaryList, SummaryItem, Chip, CodeText, MiddleTruncate, Note, FormStack, ChangeStats, PanelBody, SectionBody, PanelFooter, PanelFrame, PanelRow, ToolBodyControls, ToolEntries, Progress, RunStateChip, stateTone, Text, type Tint } from '../design'
import { commandShown } from '../lib/projects'
import { sanitizeText } from '../lib/sanitize'
import { wordOf } from '../lib/agents'
import { recordedRoundLimit, runStopper, shownOutcome, stoppedWords } from '@harnessdesk/client/views'
import { flowModel } from '../lib/flow-model'
import { shownRow } from '../lib/flow-overlay'
import { ROLE_KIND_WORDS } from '../lib/shapes'
import { lifecycleWords, moreLeft } from '../lib/findings'
import type { FindingsLeft } from '../state/findings-left'
import { reviewPublication } from '../lib/review-publication'
import { ReviewPublicationActions, type ReviewActionsTarget } from './ReviewPublicationActions'
import { commitDate } from '../lib/git-refs'
import { formatDuration } from '../lib/duration'
import { useState, type ReactNode } from 'react'
import { RunAgain } from './RetryCheck'
import { isRecordState, RECORD_REASON } from '../lib/team-record'
import { stepDoor } from '../lib/needs-you'
import { roundWords } from '../lib/team-run-facts'
import { AbandonCard } from './AbandonCard'
import { StepAnswer } from './StepAnswer'
import { comparisonMergeOf } from '../lib/comparison-merge'

const Section = ({ title, children }: { title: string; children: ReactNode }) => <section aria-label={title}><SectionBody spacing="inline"><SectionHead name={title} level="label" />{children}</SectionBody></section>
const Words = ({ children, fold = false }: { children: string; fold?: boolean }) => {
  const text = <Text as="div" role="prose" className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{sanitizeText(children)}</Text>
  return fold && children.length > 180 ? <ToolFold label="Read full text">{text}</ToolFold> : text
}
/**
 * One recorded result of a check: how it ended, when, and the commit it ran at. Its output is the command's own text, which
 * can hold anything a repository or a tool printed, so it goes through the sanitiser like every other agent-reachable text
 * here; it stays behind a link because an earlier attempt's output is there to be read, not to lengthen every inspector.
 */
const Attempt = ({ attempt, incomplete }: { attempt: FlowCheckAttempt; incomplete: boolean }) => {
  const [open, setOpen] = useState(false)
  return <div data-attempt={incomplete || attempt.n === null ? 'unknown' : attempt.n} className="flex min-w-0 flex-col items-start gap-1">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Text role="row">{incomplete || attempt.n === null ? 'Recorded result' : `Attempt ${attempt.n}`}</Text>
      <Chip tone="neutral">{sanitizeText(attemptWords(attempt))}</Chip>
      <Text role="meta" numeric>{commitDate(attempt.at, Date.now())}</Text>
    </div>
    <Text role="meta" as="div" title={sanitizeText(attempt.commit)}>{attempt.timedOut ? 'Timed out' : attempt.exit === null ? 'No exit recorded' : `Exit ${attempt.exit}`} · {sanitizeText(attempt.commit.slice(0, 12))}</Text>
    <Button variant="link" size="inline-link" aria-expanded={open} onClick={() => setOpen(was => !was)}>{open ? 'Hide output' : 'Show output'}</Button>
    {open && <CodeText block wrap className="self-stretch">{sanitizeText(attempt.tail || 'No output was printed')}</CodeText>}
  </div>
}

/** flow-execution appends these tool instructions after the rendered sentence.
 * Remove only those complete trailing paragraphs, keeping authored text.
 * The host joins paragraphs with a blank line, but a sentence written as a
 * YAML `|` block ends in a newline of its own, so more than one blank line can
 * come before them. The breaks are kept as they were written. */
const detailWords = (detail: string | null | undefined): string | null => {
  const parts = detail?.trim().split(/(\n{2,})/) ?? [] // paragraph, break, paragraph, ...
  const completion = /^Finish this with complete_claim and an outcome of exactly one of: [^\n]+\.$/
  const split = /^Finish this with complete_claim's split as well: the agreed split of files for the "[^"\n]+" round, one list of path patterns for each of its \d+ cards?, in card order, no two overlapping\. Each of those cards will own only its own list\.$/
  while (parts.length && (completion.test(parts.at(-1)!) || split.test(parts.at(-1)!))) parts.splice(-2) // the paragraph and the break before it
  return parts.join('') || null
}

/** Frozen step declarations and recorded detail; no transcript copies or guessed results. */
export const RunInspector = ({ inspectionOnly = false, home, teamState, input, waiting, selectedRow, onSelect, doing, seats, onAbandon, onStop, onAnswer, onPickAttempt, onSendBack, publication, reviewActions, findingsRead, findingsLeft, attemptsRead, faces, faceTints, pullRequest, flowFile }: RunInspectorProps) => {
  const { execution, cards, evidence } = input
  const model = runTimeline(input)
  const stepId = selectedRow?.startsWith('step:') ? selectedRow.slice(5) : null
  const declaredRole = execution.document.flow.roles.find(one => one.id === stepId)
  const selected = shownRow(execution, model.rows, selectedRow)
  const round = execution.rounds.find(one => one.n === selected?.round)
  const card = cards.find(one => one.id === selected?.card)
  const duration = selected?.durationMs ?? (selected?.working && selected.since !== null ? Math.max(0, Date.now() - selected.since) : null)
  const role = execution.document.flow.roles.find(one => one.id === round?.role)
  const seat = seats.find(one => one.id === selected?.seat)
  const findings = (input.findings ?? []).filter(one => one.origin.run === execution.id && one.origin.round === selected?.round
    && (selected?.kind === 'findings' || one.origin.card === selected?.card))
  // None is only said of a read that is whole: until then, say what is happening to it instead.
  const unread = findingsRead ?? (input.findings ? undefined : 'reading')
  const listOf = (all: readonly FindingView[]): ReactNode => <ToolEntries entries={all.map(finding => ({ key: finding.id, content: <>
    <Words>{finding.title}</Words><Text role="meta">{lifecycleWords(finding)}{finding.inactiveReason ? ' · Not published' : ''}</Text><Words fold>{finding.body}</Words>{finding.problem && <Words>{finding.problem}</Words>}
  </> }))} />
  const showFindings = <Section title="Findings">{findings.length ? listOf(findings) : unread === 'reading' ? <Text role="meta" as="div">Reading findings…</Text>
    : <Words>{unread === 'failed' ? 'Findings could not be read' : 'No findings recorded'}</Words>}</Section>
  const title = card ? `#${card.id} · ${card.title}` : selected?.kind === 'findings' ? 'Findings' : 'Run details'
  const abandon = !input.continued && onAbandon && card
    ? <SectionBody spacing="inline"><AbandonCard key={JSON.stringify([execution.id, card.id])} execution={execution} cards={cards} card={card} holder={seat?.name} onAbandon={onAbandon} onStop={onStop} /></SectionBody>
    : null
  // Until a selected step has a recorded card, inspect its frozen declaration
  // without presenting planned answers as live actions.
  if (declaredRole && !selected) {
    const hasRound = execution.rounds.some(round => round.role === declaredRole.id)
    const step = flowModel(execution.document.flow, { home }).steps.find(one => one.id === declaredRole.id)!
    return <div data-slot="run-inspector">
      <ToolSection key={selectedRow} label={sanitizeText(step.name)} wrapLabel fold value={hasRound ? 'No card recorded' : 'Not reached'}><FormStack spacing="section">
        <ToolProse>{hasRound ? 'This round has no recorded card yet.' : 'This step has not opened a round.'}</ToolProse>
        <SummaryList surface="panel">
          <SummaryItem label="Kind">{ROLE_KIND_WORDS[step.kind]}</SummaryItem>
          {declaredRole.kind === 'person' && declaredRole.outcomes.length > 0 && <SummaryItem label="Outcomes">{declaredRole.outcomes.map(wordOf).map(sanitizeText).join(' · ')}</SummaryItem>}
          {declaredRole.kind === 'agent' && <SummaryItem label="Requested ceiling">{sanitizeText(step.line)}</SummaryItem>}
          {declaredRole.kind === 'check' && declaredRole.check && <SummaryItem label="Limit">{declaredRole.check.timeout} seconds</SummaryItem>}
        </SummaryList>
        {declaredRole.kind === 'check' && declaredRole.check && <Section title="Command"><CodeText block wrap title={sanitizeText(declaredRole.check.run)}>{sanitizeText(commandShown(declaredRole.check.run, home))}</CodeText></Section>}
      </FormStack></ToolSection>
    </div>
  }
  let body: ReactNode
  if (selected?.kind === 'job' || selected?.kind === 'consent') {
    body = <Section title={selected.kind === 'job' ? 'Job' : 'Consent'}>
      {execution.steps?.filter(event => event.card === selected.card).map(event =>
        event.phase === 'terminal' ? <FlowOutputFacts key={event.operation} output={event.output} />
          : event.phase === 'started' && event.consent ? <FlowConsentFacts key={event.operation + '-facts'} fact={event.consent} /> : null)}
    </Section>
  } else if (selected?.kind === 'check' && card && role?.kind === 'check' && role.check) {
    const check = role.check
    const results = input.attempts?.get(card.id)
    const incomplete = input.incompleteAttempts?.has(card.id) ?? false
    const record = evidence?.cards.find(one => one.card === card.id)?.facts.map(one => one.record)
      .filter(one => one.round === round?.n && one.fact.kind === 'check' && one.fact.name === role.id && one.fact.run === check.run)
      .sort((a, b) => b.observedAt - a.observedAt)[0]
    const fact = record?.fact.kind === 'check' ? record.fact : null
    body = <>
      <Section title="Command"><CodeText block wrap title={sanitizeText(check.run)}>{sanitizeText(commandShown(check.run, home))}</CodeText></Section>
      <Section title="Where">{record?.checkout?.cwd ? <MiddleTruncate>{sanitizeText(record.checkout.cwd)}</MiddleTruncate>
        : check.cwd ? <><Text as="div" role="meta">Declared folder</Text><MiddleTruncate>{sanitizeText(check.cwd)}</MiddleTruncate><Text as="div" role="meta">Run location not recorded</Text></>
        : <Words>Run location not recorded</Words>}</Section>
      <Section title="Limit"><Words>{`${check.timeout} seconds`}</Words></Section>
      <Section title="Exit mapping"><Words>{[...Object.entries(check.exits).map(([exit, outcome]) => `Exit ${exit} → ${wordOf(outcome)}`), `Other exits and timeout → ${wordOf(check.otherwise)}`].join('\n')}</Words></Section>
      <Section title="Latest result"><Words>{selected.status ?? 'Result unavailable'}</Words>{fact && <Text role="meta">{fact.timedOut ? 'Timed out' : fact.exit === null ? 'No exit recorded' : `Exit ${fact.exit}`} · {sanitizeText(fact.at)}</Text>}</Section>
      <Section title="Output">{fact ? <CodeText block wrap>{sanitizeText(fact.tail || 'No output was printed')}</CodeText> : <Words>Output is not kept for this check</Words>}</Section>
      {/* Once it has run more than once, each result the desk recorded — the latest above is the last of them. */}
      {incomplete || (results && results.length > 1) ? <Section title="Attempts">
        {incomplete && <Words>Attempt history could not be read completely.</Words>}
        {[...(results ?? [])].reverse().map(one => <Attempt key={one.id} attempt={one} incomplete={incomplete} />)}
      </Section> : !results && attemptsRead ? <Section title="Attempts">{attemptsRead === 'failed' ? <Words>Earlier attempts could not be read</Words>
        : <Text role="meta" as="div">Reading attempts…</Text>}</Section> : null}
      {abandon}
      {!input.continued && <SectionBody spacing="inline"><RunAgain run={execution.id} card={card.id} refusal={isRecordState(teamState) ? RECORD_REASON : selected.retryRefusal} terminal={isRecordState(teamState) || execution.state === 'settled' || execution.state === 'stopped'} /></SectionBody>}
    </>
  } else if (selected?.kind === 'person' && card) {
    // A card recorded without its role is still its round's: the round is what opened it.
    const door = !input.continued && onAnswer && onPickAttempt && round ? stepDoor({ ...card, role: card.role ?? round.role }, execution) : null
    /* What the person is answering: the handoff of the cards this one waits on, else of the round just before it
       (a plan's approval reads the proposal). The answer was asked with nothing to read but the step's name
       (UX round 12-15, fresh Alignment run). */
    const earlier = round ? execution.rounds.filter(one => one.n < round.n).sort((a, b) => b.n - a.n)[0] : undefined
    const waitedOn = cards.filter(one => one.id !== card.id && card.dependsOn.includes(one.id) && (one.handoff || one.note))
    const answering = waitedOn.length > 0 ? waitedOn : cards.filter(one => earlier?.cards.includes(one.id) && (one.handoff || one.note))
    // The step's sentence only counts them, and which they are is what the answer turns on. Once answered, the count is history and today's list is not it.
    const left = door ? findingsLeft : null
    body = <>{detailWords(card.detail) && <Section title="Step"><Words>{detailWords(card.detail)!}</Words></Section>}
      {left && (left.read === 'failed' || left.page === null || left.page.rows.length > 0 || left.page.problem) && <Section title="Findings still open">
        {left.read === 'failed' && <Note tone="warn" action={<Button variant="secondary" size="sm" onClick={left.again}>Try again</Button>}>{left.page ? 'They could not be read again, so this list may be out of date.' : 'They could not be read.'}</Note>}
        {left.page === null && left.read === 'reading' && <Text role="meta" as="div">Reading findings…</Text>}
        {left.page?.problem && <Words>{left.page.problem}</Words>}
        {left.page && left.page.rows.length > 0 && listOf(left.page.rows)}
        {left.page?.next && <Text role="meta" as="div">{moreLeft(left.page)}</Text>}
      </Section>}
      {answering.length > 0 && <Section title="What you are answering">{answering.map(one => answering.length === 1
        ? <Words key={one.id} fold>{(one.handoff || one.note)!}</Words>
        : <div key={one.id}><Text role="meta">From #{one.id}</Text><Words fold>{(one.handoff || one.note)!}</Words></div>)}</Section>}
      {door && onAnswer && onPickAttempt
        // The answer, its note and Abandon stay in view while a long proposal scrolls above them (sam-52).
        ? <ToolBodyPinnedFoot><Section title="Your answer"><StepAnswer key={JSON.stringify([execution.id, card.id])} door={door} waiting={left?.page === null && left.read === 'reading'} onAnswer={onAnswer} onPickAttempt={onPickAttempt} onSendBack={onSendBack} /></Section>
          {abandon}</ToolBodyPinnedFoot>
        // A step that was given up can take no answer any more.
        : card.state !== 'abandoned' && <Section title="Outcomes"><Words>{role?.kind === 'person' ? role.outcomes.map(one => wordOf(one === card.outcome ? shownOutcome(card, true) ?? one : one)).join(' · ') : 'Not recorded'}</Words></Section>}
      {card.outcome && <Section title="Answer"><Words>{wordOf(shownOutcome(card, true)!)}</Words>
        {/* Beside a merge that landed: the person's own edits did not go back, and where they are. */}
        {comparisonMergeOf(execution.id, [card])?.note && <Words>{comparisonMergeOf(execution.id, [card])!.note!}</Words>}
        {/* The note given with the answer, which the next step reads; a merge's receipt is not a note (sam-57). */}
        {card.handoff && !comparisonMergeOf(execution.id, [card]) && <Words fold>{`${card.outcome === 'revise' ? 'You asked for a revision' : 'Your note'}: ${card.handoff}`}</Words>}</Section>}
      {!(door && onAnswer && onPickAttempt) && abandon}
    </>
  } else if (selected?.kind === 'findings') {
    body = showFindings
  } else if (selected?.kind === 'card' && card) {
    // Round order is not a handoff edge: independently opened rounds have none.
    const predecessors = cards.filter(one => one.id !== card.id && card.dependsOn.includes(one.id) && one.handoff)
    const runReview = input.findingRun?.run === execution.id && input.findingRun.goal === execution.goal ? input.findingRun : null
    const review = runReview ? runReview.rounds.find(one => one.round === round?.n && one.cards.includes(card.id))
      : publication && publication.round === round?.n && publication.cards.includes(card.id) ? publication : null
    const chip = review ? reviewPublication({ state: review.state,
      pr: review.state === 'local' && runReview ? runReview.boundPr?.pr ?? null : review.pr,
      postingOn: input.publicationOn !== false, hasFindings: review.state !== 'none' }) : null
    const reviewText = [card.handoff, card.note, findings.map(one => `${one.title}\n${one.body}`).join('\n\n')]
      .find(one => one && sanitizeText(one).trim()) ?? ''
    const completeReview = card.state === 'done' && review && review.state !== 'none' && sanitizeText(reviewText).trim() !== ''
    const reviewReason = review?.reason ?? runReview?.reason
    body = <>
      {(detailWords(card.detail) || predecessors.length > 0) && <Section title="Input">{detailWords(card.detail) && <Words fold>{detailWords(card.detail)!}</Words>}{predecessors.map(one => <div key={one.id}><Text role="meta">From #{one.id}</Text><Words fold>{one.handoff!}</Words></div>)}</Section>}
      {(card.handoff || card.note) && <Section title="Handoff"><Words fold>{(card.handoff || card.note)!}</Words></Section>}
      {(findings.length > 0 || unread) && showFindings}
      {(chip || reviewReason) && <Section title="Review">{chip ? <span><Chip tone={chip.tone}>{chip.label}</Chip></span> : <Words>No review recorded</Words>}
        {reviewReason && <Words fold>{reviewReason}</Words>}
        {completeReview && reviewActions && round && <ReviewPublicationActions key={JSON.stringify([reviewActions.goal,reviewActions.run,round.n])} {...reviewActions} round={round.n} review={reviewText} alreadyShownReason={reviewReason} />}
      </Section>}
      <SummaryList surface="panel"><SummaryItem label="Cost">{costWords(seat?.cost)}</SummaryItem></SummaryList>
      {abandon}
      <ToolProse variant="note">{seat?.onOpen ? <Button variant="link" size="inline-link" onClick={seat.onOpen}>Open the conversation</Button> : 'Conversation not kept'}</ToolProse>
    </>
  } else {
    if (inspectionOnly) return null
    return <RunSummary input={input} waiting={waiting} selectedRow={null} seats={seats} faces={faces} faceTints={faceTints} pullRequest={pullRequest} flowFile={flowFile} />
  }
  return <div data-slot="run-inspector" className="min-h-0 min-w-0 flex-1">
    <ToolSection key={selected?.id ?? selectedRow} label={sanitizeText(title)} wrapLabel fold value={selected?.status ? sanitizeText(selected.status) : undefined}><FormStack spacing="section">
      {/* The head carries a state whole; only a sentence, which it cuts, is said again in full. */}
      {card && selected?.status && selected.status.length > HEAD_STATUS && <ToolProse>{sanitizeText(selected.status)}</ToolProse>}
      {round && <Section title={roundWords(execution, round.n)}><Words>{model.rows.find(row => row.kind === 'round' && row.round === round.n)?.detail ?? 'Progress not recorded'}</Words></Section>}
      {round && onSelect && round.cards.length > 1 && <Section title="Recorded cards"><ListRows>
        {model.rows.filter(row => row.round === round.n && ['card', 'check', 'person', 'job', 'consent'].includes(row.kind)).map(row => <ListRow key={row.id}
          as="button" size="sm" density="compact" interactive selected={row.id === selected?.id} onClick={() => onSelect(row.id)}
          lead={row.kind === 'job' ? <PluginIcon /> : row.kind === 'consent' ? <ShieldIcon /> : row.kind === 'person' ? <UserIcon /> : row.kind === 'check' ? <CheckIcon /> : row.seat ? faces?.get(row.seat) ?? <AgentIcon /> : <AgentIcon />}
          title={sanitizeText(row.attempt ?? row.title)} wrapTitle
          subtitle={row.on ? `on ${sanitizeText(row.on)}` : row.change ? <CodeText>{sanitizeText(row.change.revision.slice(0, 12))}</CodeText> : undefined} wrapSubtitle
          trail={<>{row.keep && <Chip tone={row.keep === 'kept' ? 'success' : 'neutral'}>{row.keep === 'kept' ? 'Picked' : 'Not kept'}</Chip>}{row.status && <RunStateChip state={sanitizeText(row.status)} />}</>} />)}
      </ListRows></Section>}
      {selected?.pick && <Section title="Compared attempts"><ListRows>
        {selected.pick.attempts.map(attempt => {
          const candidate = model.rows.find(row => row.card === attempt.card && ['card', 'check', 'person', 'job', 'consent'].includes(row.kind))
          const choose = onSelect && candidate ? () => onSelect(candidate.id) : undefined
          return <ListRow key={attempt.card} as={choose ? 'button' : 'div'} size="sm" density="compact" interactive={Boolean(choose)} onClick={choose}
            lead={candidate?.seat ? faces?.get(candidate.seat) ?? <AgentIcon /> : <AgentIcon />}
            title={sanitizeText(attempt.label)}
            subtitle={attempt.revision ? <MiddleTruncate>{sanitizeText(attempt.revision)}</MiddleTruncate> : 'No change recorded'} wrapSubtitle
            trail={attempt.keep ? <Chip tone={attempt.keep === 'kept' ? 'success' : 'neutral'}>{attempt.keep === 'kept' ? 'Picked' : 'Not kept'}</Chip> : undefined} />
        })}
      </ListRows></Section>}
      {selected?.working && selected.seat && doing?.get(selected.seat) && <Section title="Activity"><Words>{doing.get(selected.seat)!}</Words></Section>}
      {selected && mayBeDocument(selected.change) && <Section title="Committed document"><CommittedDocumentBlock change={selected.change} /></Section>}
      {selected?.kind !== 'person' && (selected?.change || duration !== null || selected?.publication) && <ToolFold label="Recorded facts"><SummaryList surface="panel" aria-label="Selected card facts">
        {selected?.change && <SummaryItem label="Revision" kind="path">{sanitizeText(selected.change.revision)}</SummaryItem>}
        {selected?.change?.branch && <SummaryItem label="Branch" kind="path">{sanitizeText(selected.change.branch)}</SummaryItem>}
        {selected?.change && (selected.change.added > 0 || selected.change.removed > 0) && <SummaryItem label="Changes"><ChangeStats added={selected.change.added} removed={selected.change.removed} /></SummaryItem>}
        {duration !== null && <SummaryItem label="Elapsed">{formatDuration(duration)}{selected?.working ? ' so far' : ''}</SummaryItem>}
        {selected?.publication && <SummaryItem label="Publication"><Chip tone={selected.publication.tone}>{selected.publication.label}</Chip></SummaryItem>}
      </SummaryList></ToolFold>}
      {body}
    </FormStack></ToolSection>
  </div>
}

/** How much of a status the panel's head shows before it cuts it. */
const HEAD_STATUS = 20

/** The Run's summary keeps recorded facts and states an unknown cost explicitly. */
const RunSummary = ({ input, waiting = false, seats, faces, faceTints, pullRequest, flowFile }: RunInspectorProps) => {
  const { execution } = input
  const checkout = checkoutWait(execution)
  const stopper = runStopper(execution.end)
  const reason = checkout?.summary ?? (stopper ? stoppedWords(stopper, execution.reason) : execution.reason || null)
  const { header, rows } = runTimeline(input)
  const budget = execution.findings?.budget
  const extra = execution.findings?.extraRound
  const limit = recordedRoundLimit(execution)
  const { ids, recorded, summary: costSummary } = runSeatCosts(execution, seats)
  // Evidence is scoped to the cards this Run actually opened; another Run's PR is not this one's.
  const cardIds = new Set(execution.rounds.flatMap(one => one.cards))
  const facts = (input.evidence?.cards ?? []).filter(one => cardIds.has(one.card)).flatMap(one => one.facts)
    .filter(one => !one.record.restored).sort((a, b) => b.record.observedAt - a.record.observedAt)
  const prRecord = facts.find(one => one.record.fact.kind === 'pr')
  const pr = prRecord?.record.fact.kind === 'pr' ? prRecord.record.fact : null
  const request = pr ?? pullRequest
  const branch = prRecord?.record.checkout?.branch
  const ci = facts.find(one => one.record.fact.kind === 'ci' && one.record.fact.at === pr?.head && one.freshness.state === 'fresh')?.record.fact
  const diff = facts.find(one => one.record.fact.kind === 'diff' && one.record.fact.to === pr?.head && !one.record.fact.dirty && one.freshness.state === 'fresh')?.record.fact
  const closed = automaticRoundsClosed(execution.findings?.closedRounds ?? [], execution.rounds)
  const idle = execution.findings?.idleRounds ?? 0
  return <div data-slot="run-inspector" className="min-h-0 min-w-0 flex-1">
    <PanelFrame>
      <PanelBody><div className="flex min-w-0 flex-col gap-(--hd-inset-dense)">
        {execution.brief && <ToolSection label="Brief" fold defaultOpen={false} value="Recorded"><ToolProse><Words>{execution.brief}</Words></ToolProse></ToolSection>}
        {recorded.length > 0 && <ToolSection label="Seats" fold value={ids.length}>
            {recorded.map(one => {
              const keep = rows.find(row => row.seat === one.id && row.attempt)?.keep
              const state = keep === 'kept' ? 'Picked' : keep === 'not-kept' ? 'Not kept' : [...rows].reverse().find(row => row.seat === one.id && row.status)?.status
              return <PanelRow key={one.id} mark={faces?.get(one.id) ?? <AgentIcon />}
                title={sanitizeText(rows.find(row => row.seat === one.id && row.attempt)?.attempt ?? one.name)} sub={one.override ? sanitizeText(one.override) : undefined}
                trail={state ? <RunStateChip state={state} /> : undefined} onClick={one.onOpen} />
            })}
        </ToolSection>}
        {request && <ToolSection label={`Pull request #${request.number}`} fold defaultOpen={false} value={pr ? <Chip tone={stateTone(pr.state).tone} stale={prRecord?.freshness.state !== 'fresh'}>{wordOf(pr.state)}</Chip> : undefined} action={<>
          {request.url && <Button variant="link" size="inline-link" onClick={() => openExternal(request.url!)}>Open</Button>}
        </>}><SummaryList surface="panel">
            {branch && <SummaryItem label="Branch" kind="path">{sanitizeText(branch)}</SummaryItem>}
            {pr && prRecord?.freshness.state !== 'fresh' && <SummaryItem label="Observation">Earlier observation</SummaryItem>}
            {ci?.kind === 'ci' && <SummaryItem label="Checks"><span className="inline-flex flex-wrap items-center gap-1">
              {[...new Set(ci.checks.map(one => one.state))].map((state, index) => <span key={state} className="inline-flex items-center gap-1">
                {index > 0 && <Text role="meta">·</Text>}
                <Text role="meta" numeric tone={state === 'pending' ? 'info' : state === 'cancelled' ? 'neutral' : stateTone(state).tone}>{`${ci.checks.filter(one => one.state === state).length} ${state}`}</Text>
              </span>)}
              {ci.checks.length === 0 && <Text role="meta">No checks</Text>}
            </span></SummaryItem>}
            {diff?.kind === 'diff' && <SummaryItem label="Changes"><ChangeStats added={diff.added} removed={diff.removed} /></SummaryItem>}
          </SummaryList></ToolSection>}
        <ToolSection label="Run" fold value={checkout && !input.continued ? 'Needs you' : runStateWord(execution, waiting || header.needsYou || rows.some(one => one.attention), input.continued)} action={flowFile}><SummaryList surface="panel" aria-label="Team Run facts">
            <SummaryItem label="Flow">{sanitizeText(execution.document.flow.name)}{execution.revision ? ` · ${sanitizeText(execution.revision)}` : ''}</SummaryItem>
            {execution.continues && <SummaryItem label="Continues" action={<RunComparison key={execution.id} execution={execution} />}>Earlier Run</SummaryItem>}
            {execution.base && <SummaryItem label="Base" kind="path">{sanitizeText(`${execution.base.remote} · ${execution.base.branch ?? 'Default branch'} · ${execution.base.at}`)}</SummaryItem>}
            {input.origin && <SummaryItem label="Started by">{sanitizeText(input.origin)}</SummaryItem>}
            {limit !== null && <SummaryItem label="Budget"><Progress size="sm" value={closed} max={limit} label={`${closed} of ${limit} rounds`} aria-label="Budget" /></SummaryItem>}
            {budget && <SummaryItem label="Without progress"><Progress size="sm" value={idle} max={budget.withoutProgress} label={`${idle} of ${budget.withoutProgress} rounds`} aria-label="Without progress" /></SummaryItem>}
            <SummaryItem label="Cost">{costSummary ?? 'Not recorded'}</SummaryItem>
          </SummaryList>
          {reason && <ToolProse variant="note"><Words fold>{reason}</Words></ToolProse>}
          {extra && <SectionBody spacing="inline" className="mt-2"><Words>{`Authorized after round ${extra.after}: ${extra.count ?? 1} more ${(extra.count ?? 1) === 1 ? 'round' : 'rounds'}\n${extra.reason}`}</Words></SectionBody>}
        </ToolSection>

      </div></PanelBody>
      <PanelFooter left="Recorded for this Run" right={`${execution.rounds.length} ${execution.rounds.length === 1 ? 'round' : 'rounds'}`} />
    </PanelFrame>
  </div>
}
