import { leadActivityLabel } from './lead-permission-labels'
import { PullRequestRecord } from './GitRecord'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { LEAD_CONTINUE_WORDS, LEAD_REQUEST_FAILURE_TEXT, leadHasGoal, leadNoSpendLimit, leadStopLine, leadStoppedAtCeiling, leadWaitNeedsAgent, leadWaitNeedsChange, leadWaitNeedsKey, leadWaitUnsent, type LeadMemoryCandidate, type LeadName, type LeadSettingsProposal, type LeadWorkCard, type LeadMessageRef, type LeadWaitingChange, type LeadWindowProjection } from '@harnessdesk/protocol'
import { ActionError, Banner, BarAct, Button, Chip, ConfirmDialog, LeadSlot, LeadTurn, LeadWorking, ConversationComposerFrame, ComposerChip, ComposerChips, ComposerNoticeStack, ComposerStrip, ComposerText, ComposerTools, ComposerGap, ComposerSend, ComposerTrack, ConversationShell, ConversationThread, ConversationDock, ConversationEmptyState, scrollThreadToEnd, threadFollowsEnd, LeadAvatar, LeadGreeting, Menu, MenuItem, Page, Popover, Spinner, Text, Marker, MarkerContent, TurnWorkLive, useComposerHeightVar } from '../design'
import { openExternal } from '../lib/desktop'
import { leadWakeLine } from '../lib/lead-presence'
import { LeadNameAsk, LeadNameIntro } from './LeadNameIntro'
import { LeadOpening } from './LeadOpening'
import { leadOpeningJobs } from '../lib/lead-opening'
import { LeadAway, LeadRecap, useLeadAsks } from './LeadAway'
import { useDestinationPage, useDestinationActive } from '../panels/destination-page'
import { useDrafts, useSnapshot, useStore } from '../state/context'
import { useComposerPrompt, useComposerRest, useStopPress } from '../lib/use-composer-rest'
import { LEAD_DRAFT_KEY } from '../state/drafts'
import { LeadHostNotice, LeadMessage } from './LeadMessage'
import { activeLeadDecision, LeadCards } from './LeadCards'
import { leadRepeatTaskFor } from '../lib/lead-repeat'
import { leadOriginText } from '../lib/lead-time'
import { LEAD_HANDBACK_LIMIT, LEAD_REPAIR_RECOVERY_FAILED } from './lead-wait-copy'
import { REFUSALS, leadRefusalText } from './lead-refusals'
import { useConversationTopBar } from './use-conversation-top-bar'
import { BarPlacesScope, usePageRailHost, useWorkDetails } from '../panels/top-bar'
import { PageRailToggle } from '../panels/WorkTools'
import { LeadDetails, leadGoalInHand } from './LeadDetails'
import { useShell } from '../panels/views'
import { AtIcon, FolderIcon, FolderOpenIcon, PlusIcon, RouteIcon, SendIcon, SettingsIcon, SquareMenuIcon, StopIcon } from './Icons'
import { LeadStatusPanel, useLeadControls } from './LeadControls'
import { LeadStillRunning, leadLeftChats, leadRunningChats, leadStopConsequence } from './LeadStillRunning'
import { pageRailOpen, sidebarPlacement } from '../state/workbench'
import { focusWhenDrawn } from '../lib/focus-when-drawn'
import { folderName } from '../lib/projects'
import { LEAD_WORK_LANDING, leadVisibleReminders, useLeadHand } from './LeadWork'
import { formatLeadConsentTime } from './lead-consent-time'
import { LeadMemoryProposals, leadMemoryPlacement } from './LeadMemory'
import { LeadSettingsProposals } from './LeadSettingsProposals'
import { LeadPullRequestStatus, repairOnHead } from './LeadPullRequestStatus'
import { LeadRefs } from './LeadRefs'
import { LeadProofCard } from './LeadProofCard'
import { LeadAgentMark, LeadAwayQuestion, LeadRestFact, LeadRunsOn, LeadSignIns, useLeadAgents } from './LeadRunsOn'
import { leadBackAt, leadChosenAgent, leadCouldTakeOver, leadNeedsAgent, leadStandIn } from '../lib/lead-agents'
import { LeadJobs } from './LeadJobs'
import { LeadWaitingMessages } from './LeadWaitingMessages'
import { leadJobPlaces, leadProofPlaces } from '../lib/lead-proof'

const WAITS: Record<NonNullable<LeadWindowProjection['waitReason']>, string> = {
  ...LEAD_REQUEST_FAILURE_TEXT,
  'lead-predecessor-unavailable': "The previous step's result wasn't accepted, so the next step can't start. Message {label} to change the plan, or stop {stopped}.",
  'lead-predecessor-unverifiable': "HarnessDesk can't confirm what the previous step produced, so the next step won't start. Message {label} to change the plan, or stop {stopped}.",
  'lead-renewal-blocked': 'The plan could not be renewed because the pending request limit was reached.',
  'lead-disabled': '{label} was disabled.',
  'lead-key-changed': 'The provider key changed. Continue with the current key.',
  'lead-agent-changed': 'You changed what runs {label}. Continue when you are ready.',
  'lead-worker-completion-unconfirmed': 'A worker finished. The desk lost confirmation of the follow-up. Check the Team before resuming.',
  'lead-host-shutdown': 'The desk stopped while {label} was working.',
  'lead-ownership-withdrawn': '{label} no longer owns its previous run.',
  'lead-pr-branch-rewritten': 'The branch was rewritten outside this goal. Reclaim the branch to resume automatic repairs.',
  'lead-pr-head-changed': 'The pull request head changed outside this goal. Inspect the pull request before continuing.',
  'lead-handback-limit': LEAD_HANDBACK_LIMIT,
  'lead-repair-recovery-failed': LEAD_REPAIR_RECOVERY_FAILED,
  'lead-handback-pending': 'A repair is already running. The next event is waiting.',
  'lead-repair-failed': 'Checks failed on the repaired branch. Inspect the pull request before continuing.',
  'lead-repair-withdrawn': 'The repair was withdrawn when following was turned off. Inspect the pull request before continuing.',
  'lead-repair-abandoned': 'The repair ended after the branch changed. Inspect the current pull request before continuing.',
  'lead-repair-unverified': 'CI passed, but the current branch has no matching reviewed result. Inspect the work before continuing.',
  'lead-publication-needs-you': 'The branch or pull request could not be published. Inspect the work and try the approval again, or stop this goal.',
  'lead-result-awaiting-person': 'The result is waiting for your decision.',
  'lead-result-revisions-exhausted': 'The result reached its revision limit.',
  'lead-start-binding-failed': 'The run could not be linked to the approved plan.',
  'lead-plan-refused': 'The proposed plan could not be offered. Send a message to change it or use an ordinary chat.',
  'lead-plan-unseatable': "An agent in the reviewed plan can't work within its required permissions. Choose another agent on the desk, or ask for an ordinary chat for this task.",
  'lead-plan-not-independent': "The desk can't confirm that the plan's reviewer uses a different provider from the agent that writes. Add an agent from another provider and restart HarnessDesk so {label} sees it, or ask for an ordinary chat for this task.",
  'lead-activity-failed': '{label} could not read the latest run activity.',
  'lead-subscription-failed': '{label} lost its run activity updates.',
  'lead-chat-effect-uncertain': 'The chat operation may have started. Inspect that chat on the desk, then start a new request when ready.',
  'lead-tools-refused': 'The requested desk operation was refused.',
  'lead-card-too-large': 'The request is too large to display safely.',
  'lead-worker-audit-failed': 'A worker approval may have run. Inspect its changes and revoke the uncertain saved rule before resuming. Restart first if saving failed.',
  'lead-budget-unknown': "HarnessDesk needs to verify this goal before {label} can continue. Sending a message tries again.",
  'lead-run-not-started': 'The plan is approved, but no work has started. Sending a message also continues.',
  'lead-send-deadline': 'The request timed out. Sending a message also continues.',
  'lead-child-exited': '{label} stopped unexpectedly. Sending a message also continues.',
  'lead-child-exited-again': '{label} stopped again at the same step, so resuming would only repeat it. The desk log names the step. Sending a message tries again.',
  'lead-request-cancelled': 'The request was cancelled.',
}
const runsWords = (runs: number) => runs ? `${runs} ${runs === 1 ? 'run' : 'runs'}` : 'no runs yet'
/** An option's words as a typed answer matches them: case, spacing and end punctuation aside. */
const optionWords = (text: string) => text.normalize('NFKC').trim().replace(/[\s.!?。！？]+$/u, '').replace(/\s+/g, ' ').toLowerCase()
/** One empty list for every render, so a memo keyed on it holds (asks, a reply's refs). */
const NONE: readonly never[] = []
/** Elapsed time beside Stop: minutes under an hour, then hours and minutes. */
export const leadElapsed = (ms: number) => { const minutes = Math.max(0, Math.floor(ms / 60000)); return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m` }

/**
 * What sits under one reply: the chats, Teams and work it names, then any memory or settings proposals it carries. A
 * reply with no refs is read for the work its words name (`text`), as the phone reads it (#2149).
 */
const leadMessageNote = (refs: readonly LeadMessageRef[] | undefined, proposals: readonly LeadMemoryCandidate[] | undefined, settings?: readonly LeadSettingsProposal[], text?: string, work?: readonly LeadWorkCard[], onAsk?: (text: string) => void, jobs?: readonly LeadWorkCard[]) => {
  if (!refs?.length && !text?.trim() && !proposals?.length && !settings?.length && !work?.length && !jobs?.length) return undefined
  return <>{jobs?.length ? <LeadJobs cards={jobs} /> : null}{work?.map(card => <LeadProofCard key={card.id} card={card} onAsk={onAsk} />)}{refs?.length || text?.trim() ? <LeadRefs refs={refs ?? NONE} text={text} shown={jobs || work ? [...jobs ?? NONE, ...work ?? NONE] : undefined} /> : null}{proposals?.length ? <LeadMemoryProposals candidates={proposals} /> : null}{settings?.length ? <LeadSettingsProposals proposals={settings} /> : null}</>
}

export const LeadPage = ({ initialGoal = '', focus = null, nonce }: { readonly initialGoal?: string; readonly focus?: string | null; readonly nonce?: number }) => {
  const store = useStore(), snapshot = useSnapshot(), active = useDestinationActive()
  const state = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const unavailable = state.settings?.unavailable === 'runtime'
  // The box's words live with the store's drafts, so leaving the page and coming back finds
  // exactly what was left in it — and an emptied box is written as empty, never skipped (#2091).
  const { drafts, adopted } = useDrafts()
  const [goal, setGoal] = useState(() => initialGoal || drafts.live(LEAD_DRAFT_KEY)?.text || ''), [error, setError] = useState<string | null>(null)
  // Words from before a quit that came in after this page was drawn.
  useEffect(() => { if (adopted > 0) setGoal(now => now || drafts.live(LEAD_DRAFT_KEY)?.text || '') }, [adopted, drafts])
  useEffect(() => { drafts.setLive(LEAD_DRAFT_KEY, { text: goal, attachments: [] }) }, [drafts, goal])
  // A refusal of words the person sent is about those words: emptying the box takes the warning with them.
  const refusedDraft = useRef(false)
  const [draftQuestion, setDraftQuestion] = useState<string>()
  const [dismissedQuestion, setDismissedQuestion] = useState<string | null>(null)
  useEffect(() => { if (refusedDraft.current && !goal.trim()) { refusedDraft.current = false; setError(null) } }, [goal])
  const [confirmStop, setConfirmStop] = useState(false), [stopping, setStopping] = useState(false)
  const stoppingRef = useRef(false)
  const [choosingName, setChoosingName] = useState(false)
  const sendBaseline = useRef<string | null>(null)
  const [sending, setSending] = useState(false), [resuming, setResuming] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null), inFlight = useRef(false), thread = useRef<HTMLDivElement>(null)
  const decisionLock = useRef(false), [decisionPending, setDecisionPending] = useState<string | null>(null)
  const [selectedDecision, setSelectedDecision] = useState<string | null>(focus)
  const requestedDecisionFocus = useRef<string | null>(null)
  const focusDock = (id: string) => {
    const element = [...(shell.current?.querySelectorAll<HTMLElement>('[data-lead-decision]') ?? [])].find(node => node.dataset.leadDecision === id)?.querySelector<HTMLElement>('[data-slot="approval-card"]')
    if (element) { element.focus({ preventScroll: true }); requestedDecisionFocus.current = null }
  }
  // A missing folder is the store's state and the greeting's step, never a warning banner as well. A locked key is
  // the store's state too, so what is said of it goes once the Lead can be read.
  const refusal = (error: unknown, typed = false) => {
    refusedDraft.current = false
    const { projectMissing, keyLocked } = store.lead.state, said = leadRefusalText(error)
    if (projectMissing && said === REFUSALS['lead-project-missing'] || keyLocked && said === REFUSALS['lead-key-locked']) return
    setError(leadRefusalText(error, typed))
  }
  const { owner } = useDestinationPage(), controls = useLeadControls(), { name, face, label, presence } = controls
  const shellActions = useShell(), agents = useLeadAgents(active), needsAgent = leadNeedsAgent(agents), standIn = leadStandIn(agents)
  const shell = useRef<HTMLDivElement>(null), dock = useComposerHeightVar(shell)
  const budget = state.thread?.budget, limited = !!budget && !leadNoSpendLimit(budget.caps.usdMicros)
  const hasGoal = !!state.thread && leadHasGoal(state.thread), waitWords = (text: string | undefined) => text?.replaceAll('{label}', label).replace('{stopped}', hasGoal ? 'this goal' : label)
  const terminalWait = state.waitReason === 'lead-predecessor-unavailable' || state.waitReason === 'lead-predecessor-unverifiable'
  const auditWait = state.waitReason === 'lead-worker-audit-failed' && !state.savedApprovals?.some(rule => rule.uncertain)
    // A failed request is said in the host's own sentence, which may carry a fact this table cannot (how long the model service asked to wait).
    ? 'A worker approval may have run. Resume after reviewing the changes. Restart first if saving failed.' : state.failure && state.failure.reason === state.waitReason ? state.failure.detail
    // Under a spending limit this wait is about the workers' cost, and says so.
    : waitWords(state.waitReason === 'lead-budget-unknown' && limited ? "HarnessDesk can't confirm what the workers have spent, so {label} won't make another request. Sending a message tries again." : WAITS[state.waitReason!])
  // The Lead's own agent has used up its allowance: when it is back, and who could answer until then.
  const outOfRoom = state.waitReason === 'lead-request-agent-limit', chosen = agents && leadChosenAgent(agents), other = leadCouldTakeOver(agents)
  const backAt = state.failure?.retryAt ?? (chosen?.problem === 'limit' ? chosen.retryAt : undefined)
  const closedProject = state.waitReason === 'lead-request-project-closed' ? state.thread?.project?.path : undefined
  const setupWait = leadWaitNeedsChange(state.waitReason) || state.waitReason === 'lead-worker-audit-failed' && state.wayOut !== 'resume'
  const canStop = !!state.thread && !['stopped', 'accepted', 'declined'].includes(state.thread.state) &&
    (!!state.thread.contract || !!state.thread.pr || state.requestInFlight || terminalWait)
  const goalActive = canStop && hasGoal && !terminalWait
  // One name for what is stopped, in the wait, its button, the question and the line the thread keeps.
  const stopWord = hasGoal ? 'Stop goal' : `Stop ${label}`, stopQuestion = hasGoal ? 'Stop this goal?' : `Stop ${label}?`
  const stopAction = <Button variant="ghost" disabled={stopping || decisionPending !== null} onClick={() => setConfirmStop(true)}>{stopWord}</Button>
  const stop = async () => {
    if (stoppingRef.current || decisionLock.current) return
    stoppingRef.current = true; decisionLock.current = true; setStopping(true); setError(null)
    try { await store.lead.stop(); setConfirmStop(false) }
    catch (error) { refusal(error) }
    finally { stoppingRef.current = false; decisionLock.current = false; setStopping(false); input.current?.focus() }
  }
  // The rail lists what is in hand, so with nothing in hand there is no rail, and no button for one.
  const inHand = useLeadHand(leadGoalInHand(state)).any, railHosted = usePageRailHost() && inHand
  useWorkDetails(owner, inHand ? <LeadDetails /> : null, active)
  // The run strip's clock: a minute is its smallest step, so it ticks twice a minute while a goal runs.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (!goalActive) return; const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer) }, [goalActive])
  useEffect(() => { if (active) void store.lead.readThread().catch(refusal) }, [active, store])
  // The cards under replies come from the same board the rail draws.
  useEffect(() => { if (active && state.revision >= 0) void store.lead.readWork().catch(() => {}) }, [active, state.revision, store])
  // A desk without memory leaves the thread as it was; the notification keeps it current after this.
  useEffect(() => { if (active) void store.lead.readMemoryView().catch(() => {}) }, [active, store])
  useEffect(() => { if (active) void store.lead.readAutonomy().catch(() => {}) }, [active, store])
  // The host starts the Lead in the first folder opened, so a folder arriving is the cue to read again.
  const folders = snapshot.workspaces.length
  useEffect(() => { if (active && state.projectMissing && folders) void store.lead.readThread().catch(refusal) }, [active, store, state.projectMissing, folders])
  useEffect(() => { if (active) void store.lead.readWakes().catch(() => {}) }, [active, state.revision, store])
  // Expiry is host-owned; a read at its boundary obtains the renewed plan card.
  useEffect(() => {
    if (!active || state.planConsentExpiresAt === null || state.wayOut === 'decide-plan' || state.thread && ['stopped', 'accepted', 'declined'].includes(state.thread.state)) return
    let cancelled = false, timer: ReturnType<typeof setTimeout>, backoff = 1000
    const refresh = async (final = false) => {
      try { await store.lead.readThread() } catch (error) { refusal(error) }
      if (!final && !cancelled && store.lead.state.wayOut !== 'decide-plan' && store.lead.state.planConsentExpiresAt === state.planConsentExpiresAt) {
        const delay = backoff
        timer = setTimeout(() => void refresh(delay === 30000), delay); backoff = Math.min(backoff * 2, 30000)
      }
    }
    timer = setTimeout(refresh, Math.max(0, Math.min(state.planConsentExpiresAt - Date.now() + 50, 2147483647)))
    return () => { cancelled = true; clearTimeout(timer) }
  }, [active, state.planConsentExpiresAt, state.wayOut, state.thread?.state, store])
  /** What is typed now goes behind what waits already, unless Dex's question holds it: then it is the answer. */
  const behindOthers = !!state.waiting && state.waiting.held !== 'question'
  const send = async (text: string, ask?: string, key: string = crypto.randomUUID()) => {
    if (unavailable || inFlight.current || ask && state.requestInFlight || !text.trim()) return
    // Words behind what Dex is doing, or behind others, only wait: nothing in the thread changes for them yet.
    const waits = !ask && (state.requestInFlight || behindOthers)
    inFlight.current = true; setError(null)
    if (!waits) { sendBaseline.current = [...store.lead.state.thread?.messages ?? []].reverse().find(message => message.role === 'user')?.id ?? null; setSending(true) }
    // The person's own message is followed to the bottom, like a session thread, wherever they had scrolled.
    if (thread.current) scrollThreadToEnd(thread.current)
    try { await store.lead.send(text.trim(), key, ask); return true }
    catch (error) { refusal(error, !ask); refusedDraft.current = text === goal }
    finally { inFlight.current = false; setSending(false); input.current?.focus() }
  }
  const changeWaiting = (change: LeadWaitingChange) => { setError(null); void store.lead.changeWaiting(change).catch(error => refusal(error)) }
  /** Goes on with what is open; `first` is what has to change for that to work. */
  const resume = async (first?: () => Promise<unknown>) => {
    if (resuming) return
    setResuming(true); setError(null)
    try { await first?.(); await store.lead.resume() } catch (error) { refusal(error) } finally { setResuming(false); input.current?.focus() }
  }
  const steer = async () => {
    if (inFlight.current || !goal.trim()) return
    inFlight.current = true; setSending(true); setError(null)
    try { await store.lead.steer(goal.trim()); setGoal(''); setDismissedQuestion(current => current === dismissedQuestion ? null : current) }
    catch (error) { refusal(error) }
    finally { inFlight.current = false; setSending(false); input.current?.focus() }
  }
  const cards = state.thread?.cards ?? []
  const contract = state.thread?.contract ?? cards.find(card => card.type === 'plan')?.contract
  const renewal = state.planConsentExpiresAt !== null && cards.some(card => card.type === 'plan' && card.contractDigest === state.thread?.contract?.digest && JSON.stringify(card.contract) === JSON.stringify(state.thread?.contract))
  const requestPending = sending || state.requestInFlight
  const sendDisabled = unavailable || requestPending || !!state.error || state.revision < 0
  // With words in the box the button is theirs, also while Dex works.
  const sendPending = sending || state.requestInFlight && !goal.trim()
  const typedDisabled = unavailable || sending || !!state.error || state.revision < 0
  const messages = state.thread?.messages ?? NONE
  // The Lead's proposals to keep, each under the reply it came with; Keep, Edit or No go to the same store Settings shows.
  const proposals = leadMemoryPlacement(messages, state.memory?.inbox ?? [])
  // The Lead's proposals to change a mode or a rule section, placed the same way; Apply or No answers them here or on a phone.
  const settingsProposals = leadMemoryPlacement(messages, (state.autonomy?.proposals ?? []).filter(proposal => proposal.state === 'pending'))
  const latestAsk = [...messages].reverse().find(message => message.role === 'assistant' && (message.ask || message.proactive?.options))
  const asks = new Map(useLeadAsks(state.away?.asks ?? NONE).map(ask => [ask.id, ask] as const))
  // Match older replies before the desk supplies ask states. A known open question can sit beside ordinary words
  // that happen to match an option (#2173).
  const answers = useMemo(() => {
    const matched = new Map<string, string>()
    let nextUserText: string | null = null
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!
      const options = message.ask?.options ?? message.proactive?.options
      const answer = nextUserText === null ? undefined : options?.find(option => optionWords(option.label) === nextUserText)
      if (answer) matched.set(message.id, answer.label)
      if (message.role === 'user') nextUserText = optionWords(message.text)
    }
    return matched
  }, [messages])
  // Live while it is the latest question, not answered, and open by the desk's record; before the desk has said, a
  // message of the person's after it settles it, as it always did.
  const askLive = (message: { readonly id: string; readonly revision: number }) => {
    if (message.id !== latestAsk?.id) return false
    const settled = asks.get(message.id)
    return settled ? settled.status === 'open' : !answers.has(message.id) && !messages.some(one => one.role === 'user' && one.revision > message.revision)
  }
  const liveQuestion = latestAsk && askLive(latestAsk) ? latestAsk.id : undefined
  const spokeSince = latestAsk && messages.some(message => message.role === 'user' && !message.wake &&
    (message.source === undefined || message.source === 'person') && message.revision > latestAsk.revision)
  const draftFits = goal.trim() ? draftQuestion === liveQuestion : !spokeSince
  const answering = draftFits && liveQuestion !== dismissedQuestion ? liveQuestion : undefined
  useEffect(() => {
    if (draftQuestion && (!goal.trim() || draftQuestion !== liveQuestion)) setDraftQuestion(undefined)
  }, [draftQuestion, goal, liveQuestion])
  const typeDraft = (text: string) => {
    if (!text.trim()) setDraftQuestion(undefined)
    else if (!goal.trim()) setDraftQuestion(answering)
    setGoal(text)
  }
  const draftDisabled = typedDisabled || !!answering && state.requestInFlight
  const workingSendTitle = answering
    ? `Answer when ${label} is done, or close the question to send this as a message`
    : `Send when ${label} is done`
  const sendDraft = async () => {
    if (draftDisabled || !await send(goal, answering)) return
    setGoal(current => current === goal ? '' : current)
    sent()
    setDismissedQuestion(current => current === dismissedQuestion ? null : current)
  }
  // Finished work, line by line, under the last reply that reports it; with no such reply yet, at the end of the thread.
  const proofs = leadProofPlaces(state.work, messages), jobs = leadJobPlaces(state.work, messages, proofs.under)
  const ask = sendDisabled || needsAgent || outOfRoom ? undefined : (text: string) => { void send(text) }
  // What the Lead is doing this second, as one quiet line at the end of the thread. A window that cannot trust its
  // projection says nothing; a plan on the table or a wait for the person is not work, and a stopped card speaks for itself.
  const phase = state.thread?.state, progress = state.progress, pr = state.thread?.pr, origin = state.thread?.origin, handback = state.thread?.handback
  const repair = pr && !state.error ? repairOnHead(pr, handback) : null
  const repairActive = phase === 'running' && repair?.stage === 'running'
  const stopReason = budget?.stop?.reason ?? 'cancelled'
  // Without an agreed plan or a followed pull request no goal was stopped: the Lead was, by its name.
  const stopText = state.thread && state.settings && leadStopLine({ ...state.thread, name: state.settings.name }, stopReason, !!budget && leadStoppedAtCeiling(budget))
  const chatsRunning = leadRunningChats(state.work), chatsLeft = leadLeftChats(state.work)
  const live = state.error || repairActive ? null
    : phase === 'running' && progress ? <TurnWorkLive data-slot="lead-live-line" data-kind="running">{`Step ${progress.step} of ${progress.steps}${contract?.steps[progress.step - 1] ? ` · ${contract.steps[progress.step - 1]!.title}` : ''} · ${runsWords(progress.runs)}`}</TurnWorkLive>
    : phase === 'stopped' && !cards.some(card => card.type === 'stopped') ? hasGoal || state.waiting ? <TurnWorkLive settled data-slot="lead-live-line" data-kind="stopped">{stopText}</TurnWorkLive>
      : <ActionError tone="neutral" data-slot="lead-live-line" data-kind="stopped" action={{ label: 'Continue', onSelect: () => { void send(LEAD_CONTINUE_WORDS, undefined, `continue-${[...messages].reverse().find(message => message.role === 'user')?.revision ?? state.revision}`) } }}>{stopText}</ActionError>
    : null
  const lastUser = [...messages].reverse().find(message => message.role === 'user')
  const firstReply = lastUser ? messages.find(message => message.role === 'assistant' && message.revision > lastUser.revision) : undefined
  const replyKey = `reply:${lastUser?.id ?? 'pending'}`
  const replyArrived = !!firstReply && (!sending || lastUser?.id !== sendBaseline.current)
  const working = !state.error && requestPending && state.wayOut !== 'decide-plan' &&
    !replyArrived && <LeadMessage key={firstReply ? 'pending' : replyKey} role="assistant" name={label} lead={name} face
      text="" working={<LeadWorking label={state.activity?.step ?? leadActivityLabel(state.activity?.method)} since={state.activity?.since} stopping={stopping} onStop={() => { if (goalActive) setConfirmStop(true); else void stop() }} />} />
  // A goal a trigger opened says where it came from on its own line in the thread (#2183); the origin line would repeat it.
  const originShown = !!origin && (state.thread?.messages ?? []).some(message => message.trigger?.source === origin.source && message.trigger.event === origin.event && message.trigger.subject === origin.subject)
  const openingJobs = !state.error && state.thread && !state.thread.messages.length && !state.thread.olderMessages && !state.thread.cards.length ? leadOpeningJobs(snapshot, state.thread.project?.path ?? null, pr) : []
  const entries = [...(state.thread?.messages ?? []).map(message => ({ revision: message.revision, kind: 'message' as const, message })),
    ...cards.map(card => ({ revision: state.thread?.cardPositions?.[card.id] ?? card.revision, kind: 'card' as const, card })),
    ...(state.thread?.decisions ?? []).map(decision => ({ revision: decision.position, kind: 'decided' as const, decision })),
    // A steer sits just after what the thread held when it was sent; one without a revision stays at the end.
    ...(state.steers ?? []).map((steer, index) => ({ revision: steer.after === undefined ? Infinity : steer.after + 0.5, kind: 'steer' as const, steer, index }))].sort((a, b) => a.revision - b.revision)
  // A Lead turn shows its face once, on its first line; the person's message, or a desk wake, starts the next turn.
  const faces = new Set<string>()
  for (let at = 0, open = false; at < entries.length; at++) {
    const entry = entries[at]!
    if (entry.kind !== 'message') continue
    if (entry.message.role === 'user' || entry.message.role === 'system') open = false
    else if (!open) { faces.add(entry.message.id); open = true }
  }
  const actionablePlan = entries.filter(entry => entry.kind === 'card' && entry.card.type === 'plan').at(-1)
  const scrollToPlan = () => {
    if (actionablePlan?.kind !== 'card') return
    const element = [...(thread.current?.querySelectorAll<HTMLElement>('[data-lead-card]') ?? [])].find(node => node.dataset.leadCard === actionablePlan.card.id)
    element?.scrollIntoView?.({ block: 'end' })
  }
  // The thread follows its own end as it grows; a new revision is followed here too, for a change no resize reports.
  useEffect(() => { if (thread.current && threadFollowsEnd(thread.current)) scrollThreadToEnd(thread.current) }, [active, state.revision])
  useEffect(() => { if (state.wayOut === 'decide-plan') scrollToPlan() }, [state.wayOut, actionablePlan?.kind === 'card' ? `${actionablePlan.card.id}:${actionablePlan.card.revision}` : null])
  const focusedDecision = useRef<string | null>(null)
  useEffect(() => {
    if (!active) { focusedDecision.current = null; return }
    const door = `${focus}:${nonce ?? ''}`
    if (!focus || focusedDecision.current === door) return
    const element = [...(thread.current?.querySelectorAll<HTMLElement>('[data-lead-card]') ?? [])].find(node => node.dataset.leadCard === focus)
    if (!element) return
    focusedDecision.current = door
    requestedDecisionFocus.current = focus; setSelectedDecision(focus)
    element.scrollIntoView?.({ block: 'end' }); focusDock(focus)
  }, [active, focus, nonce, state.revision])
  // A reminder's door is the Work list: the rail comes back if it was put away, and the reminder's row comes into view.
  const focusedReminder = useRef<string | null>(null)
  useEffect(() => {
    if (!active) { focusedReminder.current = null; return }
    const door = `${focus}:${nonce ?? ''}`
    if (!focus || !/^remind-\d+$/.test(focus) || focusedReminder.current === door) return
    // Once per click: the rail opens, and the row is focused when the rail's contents arrive.
    focusedReminder.current = door
    if (!pageRailOpen(store.getSnapshot().workbench, 'lead')) store.togglePageRail('lead')
    // A reminder cancelled or cleared since the door was drawn: the person lands on the Work card instead.
    const gone = () => { const work = store.lead.state.work; return !!work && !leadVisibleReminders(work).some(entry => entry.id === focus) }
    return focusWhenDrawn(`[data-work-reminder="${focus}"]`, () => {}, { fallback: [LEAD_WORK_LANDING], gone })
  }, [active, focus, nonce, store])
  useEffect(() => {
    if (!active || !requestedDecisionFocus.current) return
    if (!cards.some(card => card.id === requestedDecisionFocus.current)) { requestedDecisionFocus.current = null; return }
    focusDock(requestedDecisionFocus.current)
  }, [active, selectedDecision, state.revision])
  const decision = activeLeadDecision(cards, selectedDecision)
  const inlineResultId = active && decision?.type === 'result' && !state.personActions.some(action => action.id === decision.id) ? decision.id : undefined
  const openChanges = () => store.openDestination({ kind: 'changes-review', root: state.thread?.project?.path ?? null, returnTo: { kind: 'conversation', session: null } })
  const review = inlineResultId && decision?.type === 'result' ? decision : undefined
  useConversationTopBar(owner, {
    placeAvatar: <LeadAvatar name={face} size="header" />, place: label, heading: true, placeTitle: `${label} · ${presence.word}`,
    placeMenu: close => <LeadStatusPanel close={close} controls={controls} result={review} onChanges={openChanges} />,
    state: review && !state.error && !unavailable ? <Chip tone="warning" data-slot="lead-presence">Needs you</Chip> : !presence.quiet && <Text role="muted" data-slot="lead-presence">{presence.word}</Text>,
    tools: <>{(state.thread?.messages.length ?? 0) > 0 && <LeadRecap />}{railHosted && <PageRailToggle page="lead" />}<Button variant="ghost" size="icon-sm" title="Lead settings" aria-label="Lead settings" onClick={controls.openSettings}><SettingsIcon /></Button></>,
    compact: { more: close => <>
      {Boolean(state.thread?.messages.length) && <LeadRecap closeMenu={close} />}
      {railHosted && <MenuItem icon={<SquareMenuIcon />} label="Toggle rail" onSelect={() => { close(); store.togglePageRail('lead') }} />}
      <MenuItem icon={<SettingsIcon />} label="Lead settings" onSelect={() => { close(); controls.openSettings() }} />
    </> },
    terminal: false, more: () => null, corner: sidebarPlacement(snapshot) !== 'column',
  }, active)
  const [offscreenResult, setOffscreenResult] = useState<string | null>(null)
  useEffect(() => {
    const region = thread.current
    if (!inlineResultId || !region) return
    const decisionNode = Array.from(region.querySelectorAll<HTMLElement>('[data-lead-decision]')).find(node => node.dataset.leadDecision === inlineResultId)
    if (!decisionNode || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setOffscreenResult(entry.isIntersecting ? null : inlineResultId)
    }, { root: region })
    observer.observe(decisionNode)
    return () => observer.disconnect()
  }, [inlineResultId])
  const cardProps = {
    inlineResultId, dockedDecisionId: active && !state.personActions.some(action => action.id === decision?.id) ? decision?.id : undefined, releasedBranch: pr,
    knownContracts: [...cards, ...(state.thread?.decisions ?? []).map(decision => decision.card)].flatMap(card => card.type === 'plan' ? [card.contract] : []),
    onRuns: (scope: NonNullable<typeof contract>) => {
      const open = (id?: string) => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'lead', focus: id ? `repeat:${id}` : 'lead-runs' } })
      void store.lead.readSchedule().then(schedule => {
        const task = leadRepeatTaskFor(schedule, scope, contract?.digest, origin)
        open(task?.id)
      }).catch(() => open())
    },
    onRaiseLimit: (logicalGoalId: string, caps: Parameters<typeof store.lead.raiseLimit>[1]) => store.lead.raiseLimit(logicalGoalId, caps),
    onPerform: (input: Parameters<typeof store.lead.perform>[0]) => store.lead.perform(input),
    focusCard: selectedDecision, decisionLock, decisionPending, setDecisionPending, expiry: state.planConsentExpiresAt, contract, budget: state.thread?.budget, goalClosed: phase === 'accepted' || phase === 'declined',
    onDecide: (decision: Parameters<typeof store.lead.decide>[0]) => { setError(null); return store.lead.decide(decision) }, onError: refusal, onSettled: () => input.current?.focus(),
    onChanges: openChanges,
    onApprovals: (runId: string) => { void (async () => { try { const run = snapshot.flowExecutions.get(runId) ?? await store.readFlowExecution(runId); store.openGoal(run.goal) } catch (error) { refusal(error) } })() },
  }
  const nameAsk = { pending: choosingName || !!state.error || state.revision < 0, onChoose: async (name: LeadName) => {
    if (choosingName) return
    setChoosingName(true)
    try { await store.lead.updateSettings({ name }) } catch (error) { refusal(error) } finally { setChoosingName(false) }
  } }
  /** The page holds something of the Lead's; until it does, its greeting stands there. */
  const started = Boolean(entries.length || working || live || pr || origin || state.thread?.olderMessages || state.savedApprovals?.length || state.revokedApprovals?.length || state.waitReason === 'lead-handback-limit' || state.waitReason === 'lead-repair-recovery-failed')
  const stopPress = useStopPress(state.requestInFlight && !goalActive, () => void stop())
  // Before the first word it is a new chat's box, which is open.
  const { resting, sent, shell: rest } = useComposerRest({ may: started && !unavailable, holds: goal.length > 0 || answering !== undefined, chat: LEAD_DRAFT_KEY })
  const prompt = useComposerPrompt(input, answering ? `Message ${label}…` : state.requestInFlight ? `Type the next message — it is sent when ${label} is done` : behindOthers ? `Adds to the ${state.waiting!.messages.length} message${state.waiting!.messages.length === 1 ? '' : 's'} already waiting` : `Message ${label}…`, resting)
  return <ConversationShell ref={shell}>
    {/* A result that waits takes the strip's place over the box, and its Stop with it: then Stop is in the bar, at every width. */}
    {active && review && goalActive && <BarPlacesScope owner={owner}><BarAct><Button variant="outline" size="sm" disabled={stopping || decisionPending !== null} onClick={() => setConfirmStop(true)}>{stopWord}</Button></BarAct></BarPlacesScope>}
    <ConversationThread ref={thread} keepEnd role="region" aria-label={`${label} thread`}>
      {started ? <Page width="reading" gutter="none">
        {name && <LeadNameIntro name={name} chosen={state.settings?.nameChosen === true} {...nameAsk} />}
        {state.thread?.olderMessages ? <Text as="p" role="muted">{state.thread.olderMessages} older messages remain in the journal.</Text> : null}
        {origin && !originShown && <Text as="p" role="meta" data-slot="lead-origin">{origin.url && /^https?:\/\//i.test(origin.url) ? <Button variant="link" size="inline-link" onClick={() => openExternal(origin.url!)}>{leadOriginText(origin)}</Button> : leadOriginText(origin)}</Text>}
        {entries.map(entry => entry.kind === 'message'
          ? entry.message.role === 'notice' || entry.message.role === 'system' ? <LeadHostNotice key={`message:${entry.message.id}`} message={entry.message} /> : <LeadMessage key={entry.message.id === firstReply?.id ? replyKey : `message:${entry.message.id}`} role={entry.message.role === 'user' ? 'user' : 'assistant'} name={label} lead={name} text={entry.message.text}
            ask={entry.message.ask} settled={asks.get(entry.message.id)} proactive={entry.message.proactive} disabled={sendDisabled} picked={asks.has(entry.message.id) ? undefined : answers.get(entry.message.id)}
            onAnswer={askLive(entry.message) ? label => { if (!sendDisabled) void send(label, entry.message.id) } : undefined} onAction={entry.message.proactive?.action === 'plan' && !actionablePlan || entry.message.proactive?.action === 'approvals' && !state.personActions.length ? undefined : action => { if (action === 'plan') scrollToPlan(); else if (action === 'changes') cardProps.onChanges(); else { const runId = state.personActions[0]?.runId; if (runId) cardProps.onApprovals(runId) } }} face={faces.has(entry.message.id)}
            note={leadMessageNote(entry.message.refs, proposals.get(entry.message.id), settingsProposals.get(entry.message.id), entry.message.role === 'user' ? undefined : entry.message.text, proofs.under.get(entry.message.id), ask, jobs.get(entry.message.id))} />
          : entry.kind === 'steer' ? <LeadMessage key={`steer:${entry.steer.id}`} role="user" text={entry.steer.text}
            note={<Chip variant="quiet" tone={entry.steer.state === 'acknowledged' ? 'neutral' : 'warning'} data-slot="lead-steer">{`Steer ${entry.index + 1} · ${entry.steer.state === 'acknowledged' ? 'Acknowledged' : 'Not taken'}`}</Chip>} />
          : entry.kind === 'decided' ? <LeadCards key={`decided:${entry.decision.card.id}:${entry.decision.card.revision}`} {...cardProps} cards={[]} decisions={[entry.decision]} placement="thread" />
          : review && entry.card.id === review.id ? <LeadTurn key={`card:${entry.card.id}`} face={<LeadAvatar name={face} size="turn" />}>
              <Text role="subject">{label}</Text>
              <LeadCards {...cardProps} cards={[entry.card]} placement="thread" />
            </LeadTurn>
          : <LeadCards key={`card:${entry.card.id}`} {...cardProps} cards={[entry.card]} placement="thread" />).concat(working ? [working] : [])}

        {(state.savedApprovals ?? []).filter(rule => rule.count > 0).map(rule => <LeadHostNotice key={`approval:${rule.id}`} message={{ version: 1, id: `approval:${rule.id}`, revision: state.revision, role: 'notice', text: `Allowed under your rule for this goal: ${rule.target} · ${rule.count} ${rule.count === 1 ? 'time' : 'times'}` }} />)}
        <LeadCards {...cardProps} cards={[]} savedApprovals={state.savedApprovals} revokedApprovals={state.revokedApprovals} onRevoke={input => store.lead.revokeApproval(input)} placement="thread" />
        {pr && phase && <LeadPullRequestStatus pr={pr} repair={repair} phase={phase} onOpenTeam={team => store.openGoal(team)} />}
        {(state.waitReason === 'lead-handback-limit' || state.waitReason === 'lead-repair-recovery-failed') && <LeadCards {...cardProps} cards={[]} waitReason={state.waitReason} placement="thread" />}
        {pr && state.thread?.project && <PullRequestRecord root={state.thread.project.path} reference={{ repo: pr.repository, number: pr.number }} branch={pr.branch} />}
        {proofs.end.map(card => <LeadProofCard key={card.id} card={card} onAsk={ask} />)}
        <LeadAwayQuestion state={state} label={label} working={requestPending} />
        {standIn && <Marker variant="separator" data-lead-stand-in={standIn.agent.id}><LeadAgentMark id={standIn.agent.id} />
          <MarkerContent>{`${label} now runs on ${standIn.agent.name}${standIn.until === undefined ? '' : ` until ${leadBackAt(standIn.until, Date.now())}`}`}</MarkerContent></Marker>}
        {working ? null : live}
      </Page> : <ConversationEmptyState><LeadGreeting avatar={<LeadAvatar name={face} size="picker" mood={presence.mood} />} title={needsAgent ? `${label} needs an agent` : face ? `Hi, I'm ${label}` : 'Hi there'}
        action={needsAgent ? <LeadSignIns agents={needsAgent} onSettings={controls.openSettings} />
          : state.projectMissing ? <Button variant="outline" onClick={() => shellActions.chooseProject()}><FolderOpenIcon size={16} />Open folder…</Button>
          : name && state.settings?.nameChosen !== true ? <LeadNameAsk {...nameAsk} /> : undefined}>
        {needsAgent ? needsAgent.length ? 'Sign in to one you already use.' : 'Add one you already use.'
          : state.projectMissing ? 'Open a folder first. Then tell me what you want done.' : unavailable ? "I can't start on this desk yet. The note below says why." : 'Tell me what you want done. I put your agents on it and tell you how it went.'}
      </LeadGreeting></ConversationEmptyState>}
    </ConversationThread>
    {active && <ConversationDock ref={dock}>
      <ConversationComposerFrame shell={{ inline: Boolean(review), ...rest, facts: <LeadRestFact view={agents && !needsAgent ? agents : undefined} /> }} before={<ComposerNoticeStack>
          <LeadOpening jobs={needsAgent ? [] : openingJobs} project={state.thread?.project ? folderName(state.thread.project.path) : undefined} pending={unavailable || requestPending || state.revision < 0} hasDraft={goal.length > 0} onUse={suggestion => {
            setDraftQuestion(undefined)
            setGoal(current => current ? `${current}\n\n${suggestion}` : suggestion)
            input.current?.focus()
          }} />
          {unavailable && <Banner>{REFUSALS['lead-runtime-unsupported']}{state.settings?.unavailableReason ? <Text as="span" role="muted">{` ${state.settings.unavailableReason.charAt(0).toUpperCase()}${state.settings.unavailableReason.slice(1)}.`}</Text> : null}</Banner>}
          <LeadAway active={active} state={state} label={label} />
          {!state.error && <LeadStillRunning chats={chatsLeft} moved={phase !== 'stopped'} />}
          {goalActive && !review && <LeadSlot slot="lead-run-strip"><ComposerStrip mark={<LeadAvatar name={name} size="navigation" />}
            name={phase === 'following' ? `Following #${pr?.number ?? ''}` : repairActive ? `Repairing ${repair.kind === 'checks' ? 'checks' : 'review comments'} · round ${repair.round}` : phase === 'running' ? `${label} is running 1 goal` : phase === 'awaiting-plan' ? 'A plan is waiting for you' : phase === 'waiting-for-user' ? leadWaitUnsent(state.waitReason) ? `${label}'s last request was not sent` : `${label} is waiting for you` : `${label} is planning`}
            words={[state.progress?.since !== undefined && leadElapsed(now - state.progress.since), phase === 'running' && leadWakeLine(state.presence)].filter(Boolean).join(' · ') || undefined}>{stopAction}</ComposerStrip></LeadSlot>}
          {state.keyLocked && <Banner role="alert" tone="warning">{REFUSALS['lead-key-locked']}</Banner>}
          {(error || state.error && !state.keyLocked) && !(closedProject && error === REFUSALS['lead-project-closed']) && <Banner role="alert" tone="warning">{error ?? REFUSALS['lead-projection-failed']}</Banner>}
          {terminalWait && <Banner actions={canStop ? stopAction : undefined}>{waitWords(WAITS[state.waitReason!])}</Banner>}
          {state.waitReason === 'lead-renewal-blocked' && <Banner>{WAITS[state.waitReason].replaceAll('{label}', label)}</Banner>}
          {setupWait && (state.wayOut !== 'decide-plan' || closedProject || state.waitReason === 'lead-chat-effect-uncertain') && <Banner actions={state.waitReason === 'lead-chat-effect-uncertain' ? <Button disabled={stopping || decisionPending !== null} aria-busy={stopping} onClick={() => void stop()}>Start new request</Button>
            : closedProject ? <Button onClick={() => { const page = snapshot.workbench.navigation.current; void store.openWorkspace(closedProject, { chosen: true, ...(page.kind === 'work' ? {} : { keepPage: page }) }) }}>Open folder</Button>
            // A key to enter, or an agent to sign in to, is fixed in Settings: that is the action, never a Resume that would fail the same way.
            : leadWaitNeedsAgent(state.waitReason) && needsAgent?.length ? <LeadSignIns agents={needsAgent} onSettings={controls.openSettings} />
            : leadWaitNeedsKey(state.waitReason) || leadWaitNeedsAgent(state.waitReason) ? <Button onClick={controls.openSettings}>Open Lead settings</Button> : undefined}>{auditWait}</Banner>}
          {/* The greeting offers the sign-in on an empty page, and a wait's own banner does while one stands. */}
          {!unavailable && needsAgent && started && !(setupWait && leadWaitNeedsAgent(state.waitReason)) && <Banner actions={<LeadSignIns agents={needsAgent} onSettings={controls.openSettings} />}>
            {chosen?.problem === 'signed-out' ? `${chosen.name} is signed out.` : `${label} needs an agent.`}</Banner>}
          {!unavailable && outOfRoom && <Banner actions={other ? <Button disabled={resuming} aria-busy={resuming} onClick={() => void resume(() => store.lead.chooseAgent({ next: { kind: 'agent', agent: other.id } }))}><LeadAgentMark id={other.id} />{`Use ${other.name}`}</Button>
            : <Button variant="outline" disabled={resuming} aria-busy={resuming} onClick={() => void resume()}>Try again</Button>}>
            {`${backAt === undefined ? `${label}'s agent has used up its limit.` : `${label} is back at ${leadBackAt(backAt, Date.now())}.`} Buttons still work.`}
          </Banner>}
          {!unavailable && !setupWait && !outOfRoom && state.wayOut === 'resume' && state.waitReason !== 'lead-predecessor-unavailable' && state.waitReason !== 'lead-predecessor-unverifiable' && <Banner actions={<Button disabled={resuming} aria-busy={resuming} onClick={() => void resume()}>Resume</Button>}>
            {state.waitReason ? auditWait ?? `${label} is waiting for you to continue.` : `${label} is waiting for you to continue.`}
          </Banner>}
          {state.wayOut === 'decide-plan' && (renewal
            ? <Banner>{`The earlier approval expired at ${formatLeadConsentTime(state.planConsentExpiresAt!)}.`}</Banner>
            : !cards.some(card => card.type === 'plan') && <Banner>The plan needs your decision before work continues.</Banner>)}
          {inlineResultId && offscreenResult === inlineResultId && <Button variant="outline" size="sm" onClick={() => {
            const node = Array.from(thread.current?.querySelectorAll<HTMLElement>('[data-lead-decision]') ?? []).find(node => node.dataset.leadDecision === inlineResultId)
            node?.scrollIntoView?.({ block: 'center' })
            focusDock(inlineResultId)
          }}>Review result</Button>}
          <LeadCards {...cardProps} cards={cards} personActions={state.personActions} placement="dock" />
          <LeadWaitingMessages waiting={state.error ? undefined : state.waiting} edits={store.queueEdits} label={label} working={state.requestInFlight} goal={hasGoal} onChange={changeWaiting}
            onEdit={(id, rev, text) => store.lead.changeWaiting({ action: 'edit', id, rev, text })}
            onUnsaved={(text, why) => { setDraftQuestion(undefined); setGoal(current => current.trim() ? `${current}\n\n${text}` : text); setError(why); input.current?.focus() }} />
        </ComposerNoticeStack>} form={{ 'aria-label': 'Lead composer', onSubmit: event => { event.preventDefault(); input.current?.focus({ preventScroll: true }); void sendDraft() } }}>
              {answering && <ComposerChips><ComposerChip removeLabel="Stop answering the question" onRemove={() => { setDraftQuestion(undefined); setDismissedQuestion(answering); input.current?.focus() }}>
                {`Answering ${label}’s question`}
              </ComposerChip></ComposerChips>}
              <ComposerText disabled={unavailable} rows={1} ref={input} aria-label="Goal or message" placeholder={prompt} value={goal} onChange={event => typeDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendDraft() } }} />
              <ComposerTools>
                <ComposerTrack name="add">
                  <Popover title="Add" fullWidth drop="up" align="left" icons="all" label={<PlusIcon size={14} />}>
                    {close => <Menu close={close}>
                      <MenuItem icon={<AtIcon size={16} />} label="Mention a session or goal" shortcut="@" onSelect={() => { setDraftQuestion(undefined); setGoal(goal.length > 0 && !goal.endsWith(' ') ? `${goal} @` : `${goal}@`); input.current?.focus() }} />
                      <MenuItem icon={<RouteIcon size={16} />} label="Steer the running worker" title="Sends your text to the worker mid-turn, without restarting it."
                        disabled={phase !== 'running' ? 'Only while a goal is running.' : !goal.trim() ? 'Type what to tell it first.' : requestPending}
                        onSelect={() => { close(); void steer() }} />
                      <MenuItem icon={<FolderIcon size={16} />} label={state.thread?.project ? `Project: ${folderName(state.thread.project.path)}` : 'Project'} title={state.thread?.project?.path} disabled="This desk works in one project." onSelect={() => {}} />
                    </Menu>}
                  </Popover>
                </ComposerTrack>
                <ComposerGap />{agents && !needsAgent && <LeadRunsOn view={agents} label={label} onSettings={controls.openSettings} onError={refusal} />}<ComposerTrack name="send">
                  {(!state.requestInFlight || goalActive || goal.trim() && !sending) && <ComposerSend type="submit" data-when={goal.trim() ? 'now' : 'nothing'} disabled={draftDisabled || !goal.trim()} aria-label={sendPending ? 'Sending…' : goalActive ? 'Send to the running goal' : 'Send'} title={sendPending ? 'Sending…' : state.projectMissing ? 'Open a folder first' : state.requestInFlight ? workingSendTitle : 'Send'} aria-busy={sendPending}>{sendPending ? <Spinner aria-hidden /> : <SendIcon />}</ComposerSend>}
                  {state.requestInFlight && !goalActive && <ComposerSend type="button" disabled={stopping} aria-label="Stop reply" title="Stop this reply" {...stopPress}><StopIcon size={12} /></ComposerSend>}
                </ComposerTrack>
              </ComposerTools>
      </ConversationComposerFrame>
    </ConversationDock>}
    {controls.dialog}
    {active && confirmStop && <ConfirmDialog title={stopQuestion} confirmLabel={stopWord} cancelLabel="Keep working" busy={stopping} onConfirm={() => void stop()} onCancel={() => setConfirmStop(false)}>
      <Text role="prose">{leadStopConsequence(chatsRunning, label, hasGoal)}</Text>
    </ConfirmDialog>}
  </ConversationShell>
}
