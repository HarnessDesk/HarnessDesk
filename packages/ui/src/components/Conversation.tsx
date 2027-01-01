import { isSilenced, type NoticeIdentity } from '../lib/notice-policy'
import { loopbackUrl } from '../lib/loopback-url'
import { fileLink, filePathInRoot } from '../lib/file-link'
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { editorConversation, QuoteReply } from '../editor'
import { folderName } from '../lib/projects'
import { namedById, usePlaceName } from '../lib/session-branches'
import { sanitizeText } from '../lib/sanitize'
import { useWriting } from '../lib/use-writing'
import type { ConversationHistoryHandle } from '../lib/use-conversation-history'
import { selectOnFocus } from '../lib/select-on-focus'
import { focusOutset, transcriptKeyboardFocus, visibleInTranscript } from '../lib/transcript-focus'
import { sessionUnavailable } from '../lib/session-unavailable'
import { isChatFolder } from '../lib/chats'
import { addInstalledTitle, isFirstRun, needsDeskWorkedCheck, useInstalledAgents } from '../lib/first-run'
import { sessionKey, splitSessionKey, sessionBrowserProfile, allItems, currentTurn, isBusy, isNoticeTurn, openingOfContent, type RuntimeId, type Session, type SessionKey, type Turn, type UserMessageItem, titledAs } from '@harnessdesk/protocol'

import {
  KeyboardHereContext,
  useIsFocusedPane,
  useActiveSession,
  usePane, PaneProvider,
  useRuntime,
  useRuntimeAccount,
  useRuntimeHealth,
  useSessionKey,
  useSnapshot,
  useStore,
} from '../state/context'
import { findPane } from '../state/layout'
import { draftIdOf, type FirstSend } from '../state/snapshot'
import { shownView, sidebarPlacement } from '../state/workbench'
import { summonable } from '../panels/views'
import { toolOf } from '../state/frame-tools'
import { useTopBarMore, useWorkDetails } from '../panels/top-bar'
import { WorkTools } from '../panels/WorkTools'
import { ConversationDetails } from '../panels/work-details'
import { handOverToComposer } from '../lib/compose'
import { dismissOverlays } from '../lib/overlays'
import { ConversationFindings } from './PlayFindings'
import { Composer } from './Composer'
import { chooseProjectForDraft, type ProjectFolderChoice } from './ComposerControls'
import { Approvals } from './Approvals'
import { useConversationTopBar } from './use-conversation-top-bar'
import {
  BranchIcon,
  BrainIcon,
  PencilIcon, ForkIcon, ArchiveIcon,
  UndoIcon,
  AgentIcon,
  CheckIcon,
  CommitIcon,
  CompactIcon,
  CrossIcon,
  DiffIcon,
  HistoryIcon,
  HomeIcon,
  LocalIcon,
  FolderIcon,
  FolderOpenIcon,
  MoreIcon,
  ReviewIcon,
  TrashIcon,
  NewWorktreeIcon,
  PlusIcon,
} from './Icons'
import { worktreeBranch } from '../lib/worktree-branch'
import { isRecordConversation, RECORD_REASON } from '../lib/team-record'
import { onOwnMessage } from '../lib/own-message'
import { scriptedScrollBehavior } from '../lib/scripted-scroll'
import {
  Banner,
  Button,
  Chip,
  Dot, Dialog, FaultBoundary, Field, FormStack, Input, ActionError,
  ConfirmDialog,
  ConversationComposerFrame, ConversationShell, ConversationThread, ConversationDock,
  ConversationEmptyState, ConversationEmptyAside,
  InlineParts,
  Menu,
  MenuItem,
  MenuLabel,
  MenuToggle,
  PaneColumn, ReadingMeasure, Page,
  Popover,
  Separator,
  Spinner,
  Submenu,
  Text,
  type Tone,
} from '../design'
import { STATUS_LABEL, paneStatus, type PaneStatus } from '../lib/pane-status'
import { ItemView } from './Items'
import { activeLineage, ConversationHistory } from './ConversationHistory'
import { clearFlash, flashHighlight, useTranscriptFind } from './ConversationFind'
import { PromptOutline, usePromptSteps } from './PromptOutline'
import { FindQueryContext } from '../lib/transcript-find'
import { useTurnFacts } from '../lib/turn-facts'
import { BranchSwitcher } from './BranchSwitcher'
import { BranchCreateDialog } from './BranchCreateDialog'
import { GoalBar, JobsBar } from './SessionBars'
import { ConversationMap } from './ConversationMap'
import { MessageQueue } from './MessageQueue'
import { StopTurn } from './StopTurn'
import { MissingFromCopyStatus } from './MissingFromCopy'
import { RemoveWorktree } from './RemoveWorktree'
import { BringHome } from './BringHome'
import { folderRefusal, folderToOpenAgain, measuredSessionFolder, missingSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import { FolderGone } from './FolderGone'
import { FrontDoor } from './FrontDoor'
import { ConversationReview } from './ConversationReview'
import { Prose } from './Prose'
import { SetupDesk } from './SetupDesk'
import { FirstRunWelcome } from './FirstRunWelcome'
import { TranscriptTurns } from './TranscriptTurns'
import { OpenedWork } from './TurnWork'
import { describeLimits } from '../lib/limits'
import { firstAsk, sessionLabel, sessionOpening } from '../lib/sessions'
import { activeSegmentKey } from '../state/conversation'
import { ledBy } from '../lib/agents'
import { useSeatAgent } from '../state/seat-agent'
import { SaveAsAgentDialog } from './SaveAsAgent'
import styles from './Conversation.module.css'

/** An empty-state title, taking the page role's size and weight together. */
const EmptyTitle = ({ children }: { children: ReactNode }) => (
  <Text as="div" role="page">
    {children}
  </Text>
)
/** An empty-state sentence, in the reading role. */
const EmptyBody = ({ children }: { children: ReactNode }) => (
  <Text as="p" role="prose" align="center">
    {children}
  </Text>
)

/**
 * The pill's own ground — its own judgement, not the dot's.
 *
 * Running and idle stay neutral. A waiting approval or a failure keeps its
 * tone while it needs the person.
 */
const STATUS_PILL_TONE: Record<PaneStatus, Tone> = {
  running: 'neutral',
  waiting: 'warning',
  failed: 'danger',
  idle: 'neutral',
}

/**
 * The transcript.
 *
 * Auto-scroll follows the tail only while the user is already at the bottom;
 * scrolling up to read must not be yanked away by a streaming token, which is
 * the single most irritating failure mode in a chat UI.
 */

const BOTTOM_TOLERANCE_PX = 1

// Tabbing to a visible row need not scroll at all. Follow small updates,
// but stop before the next automatic scroll would clip the focused control.
const focusAtRisk = (scroller: HTMLElement): Element | null => {
  const focused = transcriptKeyboardFocus(scroller)
  if (!focused) return null
  const distance = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  if (distance <= 0) return null
  const view = scroller.getBoundingClientRect(), box = focused.getBoundingClientRect()
  const columns = focused.closest('[data-table-scroll]')?.getBoundingClientRect()
  return visibleInTranscript(box, view, columns) && box.top - distance - focusOutset(focused) < view.top ? focused : null
}

/**
 * A first message on its way: the message as sent, and that the session is
 * starting. A new conversation can take seconds before its agent takes the
 * first prompt — a worktree cut, an agent started — and an empty pane in that
 * time reads as a message lost.
 */
const START_STEP_LABEL = {
  git: 'Checking the project…',
  worktree: 'Writing the worktree’s files…',
  agent: 'Starting the agent…',
  workspace: 'Opening the project…',
  send: 'Sending your message…',
}

const FirstMessageStarting = ({ stage, ...sent }: FirstSend) => {
  const [named, setNamed] = useState<FirstSend['stage']>()
  const namedAt = useRef(-Infinity)
  useEffect(() => {
    // Only name a wait that lasts. Once shown, a name gets time to be read
    // even when its step finishes just after the label appears.
    const clear = setTimeout(() => setNamed(undefined), Math.max(0, 500 - (performance.now() - namedAt.current)))
    const show = stage && setTimeout(() => {
      namedAt.current = performance.now()
      setNamed(stage)
    }, 1_000)
    return () => { clearTimeout(clear); clearTimeout(show) }
  }, [stage])
  return (
    <Page width="reading" gutter="none" role="status" aria-label="Starting the session">
      <MessageSent {...sent} />
      <ConversationEmptyState row height="content">
        <Spinner size="sm" tone="brand" />
        <Text role="prose" ink="muted">{named ? START_STEP_LABEL[named] : 'Starting the session…'}</Text>
      </ConversationEmptyState>
    </Page>
  )
}

const MessageSent = ({ text, attached = [] }: FirstSend) => (
  <>
    {(text.trim() !== '' || attached.length > 0) && (
      <ItemView item={{ id: 'first-message' as UserMessageItem['id'], type: 'userMessage', content: [...(text.trim() !== '' ? [{ type: 'text' as const, text }] : []), ...attached] }} />
    )}
  </>
)

/**
 * A message to a conversation whose folder was replaced, while its agent ends
 * the session from before: that one may have been told to allow things in the
 * other folder. It takes up to a minute and nothing turns meanwhile, since
 * nothing here says how far it is.
 */
const MessageWaiting = ({ ending, agent, ...sent }: FirstSend & { ending: boolean; agent: string }) => (
  <div role="status" aria-label="Message waiting">
    <MessageSent {...sent} />
    <ReadingMeasure><Text as="div" role="prose" ink="secondary">{ending
      ? `Waiting for ${agent} to end its session from before the folder changed. Your message goes then, within about a minute.`
      : 'Starting the session…'}</Text></ReadingMeasure>
  </div>
)

const RemovedAgentNotice = ({ session, linked, onOpenRuntimes }: {
  session: Session
  linked: boolean
  onOpenRuntimes: () => void
}) => {
  const store = useStore()
  const { runtimes } = useSnapshot()
  const installed = useInstalledAgents(store, runtimes)
  const offer = installed.offers.find(entry => entry.key === session.runtime)
  const subject = offer?.name ?? installed.nameOf(session.runtime) ?? (linked ? 'The current agent' : 'This agent')
  const addBack = async () => {
    if (!offer) return
    const runtime = await installed.add(offer.key)
    // Registration may finish after the person has moved to a different pane.
    if (runtime === session.runtime) await store.openSession(session.id, { runtime, reveal: false })
  }
  return (
    <Banner actions={offer ? (
      <Button size="sm" disabled={installed.busy !== null} onClick={() => void addBack()}>
        {installed.busy ? 'Adding…' : `Add ${offer.name} back`}
      </Button>
    ) : <Button size="sm" onClick={onOpenRuntimes}>Settings › Runtimes</Button>}>
      {subject} was removed from HarnessDesk. Add it back to continue this conversation.
    </Banner>
  )
}

const installedOfferIdentity = (key: string): NoticeIdentity => {
  const identity = `installed-runtime:${key}`
  return { key: identity, kind: identity, lifetime: 'once' }
}

/** A sign-in made outside the app is seen when the agent is asked. Not each time the window comes back: some open a page when asked. */
const CheckSignIn = ({ runtime }: { runtime: RuntimeId }) => {
  const store = useStore()
  const [checking, setChecking] = useState(false)
  return (
    <Button type="button" variant="outline" disabled={checking}
      onClick={() => { setChecking(true); void store.checkSignIn(runtime).finally(() => setChecking(false)) }}>
      {checking ? 'Checking…' : 'Check again'}
    </Button>
  )
}

const ConversationEmpty = ({
  height,
  onSignIn,
  onOpenRuntimes,
}: {
  height?: 'pane' | 'content'
  onSignIn: (runtime?: RuntimeId) => void
  onOpenRuntimes: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const pane = usePane()
  const runtime = useRuntime()
  // This pane's agent's own health and account. The singular slots are the
  // default agent's, and a member column on another agent read them under
  // its own name once the default could differ from the pane's.
  const health = useRuntimeHealth()
  const account = useRuntimeAccount()
  const words = runtime.presentation
  /* A conversation that exists already has its folder. Telling its reader to
     pick one — which a room column did for a member with no turns yet — is a
     draft's sentence in the wrong pane. */
  const session = useActiveSession()
  const key = useSessionKey()
  const unavailableSessionMessage = sessionUnavailable(snapshot, session)
  const folderPath = session?.cwd || snapshot.workspace?.path || null
  const folder = folderPath && !/^\/+$/.test(folderPath) ? folderName(folderPath) : null
  const [startingTeam, setStartingTeam] = useState(false)
  const installed = useInstalledAgents(store, snapshot.runtimes, { readAgain: !session })
  const offers = installed.offers.filter(offer => !isSilenced(snapshot.noticePolicy, installedOfferIdentity(offer.key)))
  // The sidebar index leaves archived conversations out, so a new draft on a
  // desk whose index shows no finished turn asks about those before it can
  // open on the welcome; the plain pane stands meanwhile.
  const askDeskWorked = !session && needsDeskWorkedCheck(snapshot)
  useEffect(() => {
    if (askDeskWorked) void store.checkDeskWorked()
  }, [askDeskWorked, store])
  /* The answer can land seconds after first paint, so the strip takes no
     height of its own: it hangs in the pane's bottom padding, and the words
     above it stay where they were drawn. */
  const installedOffer = offers.length > 0 ? (
    <ConversationEmptyAside role="group" aria-label="Installed on this Mac">
      <InlineParts>
        <Text as="span" role="meta">Installed on this Mac, not added yet</Text>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Dismiss installed runtimes" title="Dismiss installed runtimes"
          onClick={() => offers.forEach(offer => store.dismissStanding(installedOfferIdentity(offer.key)))}>
          <CrossIcon size={14} />
        </Button>
      </InlineParts>
      {/* One button an agent, its name on it: a name and an Add apart read as a run of loose words once they wrap. */}
      <InlineParts>
        {offers.map(template => (
          <Button key={template.key} type="button" variant="secondary" size="sm"
            aria-label={`Add ${template.name}`} disabled={installed.busy !== null}
            title={addInstalledTitle(template.name)}
            onClick={() => void installed.add(template.key, { selectForDraft: !session })}>
            <PlusIcon size={13} />{installed.busy === template.key ? `Adding ${template.name}…` : template.name}
          </Button>
        ))}
      </InlineParts>
    </ConversationEmptyAside>
  ) : null

  if (session && unavailableSessionMessage) {
    return (
      <ConversationEmptyState height={height}>
        <EmptyBody><Prose text={unavailableSessionMessage} /></EmptyBody>
      </ConversationEmptyState>
    )
  }

  // The draft's first message has gone and its conversation is being made —
  // a worktree cut, an agent started, the window moved to its folder — or the
  // conversation is made and its agent has not taken the message yet. The
  // pitch below would read as if nothing had been sent; this shows what was.
  const starting = session
    ? (key ? snapshot.firstSends.get(key) : undefined)
    : snapshot.draftsStarting.get(draftIdOf(snapshot, pane?.paneId.split(':')[0]))
  if (starting && !starting.preparing) return <FirstMessageStarting {...starting} />

  // A new draft on a desk that has never finished a turn opens on the
  // welcome (#2346): it lists every runtime with its one next move, so it
  // stands in for the sign-in, plan-window and broken-runtime panes below.
  if (!session && isFirstRun(snapshot)) {
    return <FirstRunWelcome height={height} onSignIn={onSignIn} onOpenRuntimes={onOpenRuntimes} />
  }

  if (health && health.state === 'unavailable') {
    // Not just this agent's bad news: the whole desk, surveyed, with the one
    // next move per agent. A dead agent's empty pane is exactly where the
    // user is standing when they need to know what else would work.
    return (
      <ConversationEmptyState height={height}>
        <EmptyTitle>{words.name} {health.reason === 'notInstalled' ? 'isn’t installed' : 'isn’t available'}</EmptyTitle>
        {/* Why, and what to do about it, is on its row in the survey. */}
        <SetupDesk onSignIn={onSignIn} onOpenRuntimes={onOpenRuntimes} />
        {installedOffer}
      </ConversationEmptyState>
    )
  }

  // Only meaningful for a runtime that has an account at all. A local model has
  // nothing to sign in to, and saying otherwise would be nonsense.
  // And only once the agent has said so: one not checked yet may well be
  // signed in, and its first conversation is what asks it.
  if (runtime.capabilities.account && account && account.accounts.length === 0 && !account.unchecked && !account.signInNotRequired) {
    const driveable = account.signInMethods.some((method) => method.flow !== 'external')
    const external = account.signInMethods.find((method) => method.flow === 'external')
    // A sign-in is the runtime's own; a pasted key is the one thing kept here.
    const takesKey = account.signInMethods.some((method) => method.flow === 'apiKey')
    return (
      <ConversationEmptyState height={height}>
        <EmptyTitle>Sign in to {words.name}</EmptyTitle>
        <EmptyBody>
          HarnessDesk uses your existing {words.name} installation, and your sign-in stays with it.
          {takesKey ? ' A key you paste is kept by HarnessDesk on this Mac.' : ''}
        </EmptyBody>
        {driveable ? (
          /* This pane's agent, by name: an empty member column on another
             agent must not open the default's sign-in. */
          <Button type="button" onClick={() => onSignIn(runtime.id)}>
            Sign in
          </Button>
        ) : (
          <>
            <EmptyBody>
              {external?.description ??
                (words.signIn?.command ? `Run ${words.signIn.command} in a terminal, then check again.` : `Sign in to ${words.name}, then check again.`)}
            </EmptyBody>
            <CheckSignIn runtime={runtime.id} />
          </>
        )}
        {installedOffer}
      </ConversationEmptyState>
    )
  }

  // Plan windows are read for the default agent only, so a pane on another
  // agent says nothing here rather than the wrong agent's allowance.
  const blocked =
    runtime.capabilities.metered && runtime.id === snapshot.activeRuntime
      ? describeLimits(snapshot.limits)?.blocked
      : null
  if (blocked) {
    return (
      <ConversationEmptyState height={height}>
        <EmptyTitle>{blocked.title}</EmptyTitle>
        <EmptyBody>
          {words.name} is signed in and healthy. {blocked.detail}
        </EmptyBody>
        {installedOffer}
      </ConversationEmptyState>
    )
  }

  return (
    <ConversationEmptyState height={height}>
      <EmptyTitle>What should we build?</EmptyTitle>
      <EmptyBody>
        {session ? `Describe what you want done in ${namedById(folder) ? 'this worktree' : folder}.` : 'Describe a task.'}
      </EmptyBody>
      {/* This pane already knows its folder — the front door reads the same
          root. With none chosen yet there is no catalogue to read, so the
          text above stays the whole of the pitch; opening a folder is what
          the composer, ⌘O and the palette already offer. */}
      {session?.cwd && (
        <EmptyBody>
          <Button type="button" variant="link" size="content" onClick={() => setStartingTeam(true)}>
            Start with a team…
          </Button>{' '}
          to choose a shape this project ships instead.
        </EmptyBody>
      )}
      {session && snapshot.runtimes.length === 1 && (
        /* The one-agent desk is the first-run desk. Said here rather than
           left for settings to reveal: the other agents on this machine can
           join without anyone hand-editing a file. */
        <EmptyBody>
          {snapshot.runtimes[0]!.presentation.name} is the only runtime here.{' '}
          <Button type="button" variant="link" size="content" onClick={onOpenRuntimes}>
            Add another runtime…
          </Button>
        </EmptyBody>
      )}
      {installedOffer}
      {startingTeam && session?.cwd && (
        <FrontDoor
          context={{ kind: 'project', root: session.cwd }}
          onClose={() => setStartingTeam(false)}
          onStarted={(execution) => {
            store.openGoal(execution.goal)
            setStartingTeam(false)
          }}
        />
      )}
    </ConversationEmptyState>
  )
}

/**
 * The conversation-level actions a runtime offers beyond a turn: memory, undo,
 * compaction, review. Each item appears only when the runtime declares the
 * capability, so a backend without one shows a shorter menu rather than a
 * disabled row — and no item is keyed to a runtime id.
 */
const ConversationMenuBody = ({
  close, store, runtime, sessionKey, refusal, folderGone, memoryOn, several, pane, folderActions, setConfirmUndo, setSaving, onReview,
}: {
  close: () => void
  store: ReturnType<typeof useStore>
  runtime: ReturnType<typeof useRuntime>
  sessionKey: ReturnType<typeof useSessionKey>
  refusal: string | null
  /** Why nothing can be undone or reviewed here: the conversation's folder is not there. */
  folderGone: string | null
  memoryOn: boolean
  several: boolean
  pane: ReturnType<typeof usePane>
  folderActions?: (close: () => void) => ReactNode
  setConfirmUndo: React.Dispatch<React.SetStateAction<boolean>>
  onReview?: () => void
  setSaving: React.Dispatch<React.SetStateAction<boolean>>
}) => {
  const snapshot = useSnapshot()
  const capabilities = runtime.capabilities
  return <>
    {capabilities.memory && <MenuToggle icon={<BrainIcon size={16} />} label="Remember this conversation"
      title={refusal ?? `Let ${runtime.presentation.name} carry what it learns here into new ones.`} disabled={refusal ?? false} checked={memoryOn}
      onChange={() => { void store.setMemoryMode(!memoryOn, sessionKey); close() }} />}
    {capabilities.compaction && <MenuItem icon={<CompactIcon size={16} />} label="Compact now"
      title="Summarise older turns to free up context." disabled={refusal ?? false}
      onSelect={() => void store.compact(sessionKey)} />}
    {capabilities.undo && <MenuItem icon={<UndoIcon size={16} />} label="Undo the last turn"
      hint="Files are left as they are." disabled={refusal ?? folderGone ?? false} onSelect={() => setConfirmUndo(true)} />}
    {onReview && <MenuItem icon={<ReviewIcon size={16} />} label="Request independent review…"
      title="Preview a read-only Team review of the committed changes." disabled={folderGone ?? false} onSelect={onReview} />}
    <MenuItem icon={<AgentIcon size={16} />} label="Save as an Agent…"
      title="This seat, a brief and a ceiling, under a name to start again." onSelect={() => setSaving(true)} />
    {folderActions?.(close)}
    {summonable().filter(definition => definition.menu === true && toolOf(definition.kind) === null && definition.kind !== 'run-steps' && definition.kind !== 'terminal').map(definition => {
      const Glyph = definition.icon
      return <MenuItem key={definition.kind} icon={<Glyph size={16} />} label={definition.label} title={definition.hint}
        selected={shownView(snapshot.workbench, definition.kind)} badge={definition.live?.(snapshot) === true ? 'Live' : undefined}
        onSelect={() => store.showView(definition.kind)} />
    })}
    {pane && several && <MenuItem icon={<CrossIcon size={16} />} label="Close this pane" shortcut="⌘W"
      hint="The conversation stays in the sidebar." onSelect={() => store.closePane(pane.paneId)} />}
  </>
}

const ConversationMenu = ({ owner, folderActions }: { owner?: string; folderActions?: (close: () => void) => ReactNode }) => {
  const store = useStore()
  const runtime = useRuntime()
  const snapshot = useSnapshot()
  const { goals, runtimes, healthByRuntime, activeRuntime, health, layout, chatsFolderRoots } = snapshot
  const session = useActiveSession()
  // This menu's own conversation, which is also the one its verbs act on: a
  // wrapped Team's record is refused by the host, so the row says so up front.
  const key = useSessionKey()
  const record = isRecordConversation(goals.values(), key)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reviewing, setReviewing] = useState<Session | null>(null)
  const pane = usePane()
  const unavailable = sessionUnavailable({ runtimes, healthByRuntime, activeRuntime, health }, session)
  const refusal = record ? RECORD_REASON : unavailable
  const memoryOn = session?.memory === true
  const several = layout.root.kind === 'split'
  const menuBody = (close: () => void) => <ConversationMenuBody
    close={close} store={store} runtime={runtime} sessionKey={key} refusal={refusal} folderGone={folderRefusal(snapshot, session)} memoryOn={memoryOn}
    onReview={!owner && !record && session && session.turns.length > 0 && !isChatFolder(measuredSessionFolder(sessionFolderRecord(snapshot, session)), chatsFolderRoots)
      ? () => setReviewing(session) : undefined}
    several={several} pane={pane} folderActions={folderActions} setConfirmUndo={setConfirmUndo} setSaving={setSaving} />
  useTopBarMore(owner ?? pane?.paneId ?? '', menuBody, Boolean(session && pane))
  return <>
    {confirmUndo && <ConfirmDialog title="Undo the last turn?" confirmLabel="Undo turn" cancelLabel="Keep" onCancel={() => setConfirmUndo(false)}
      onConfirm={() => { void store.rollback(1, key); setConfirmUndo(false) }}>
      Drops it from history. Files it changed on disk are not reverted.
    </ConfirmDialog>}
    {reviewing && <ConversationReview session={reviewing} title={titleOf(reviewing)} author={runtime.presentation.name} onClose={() => setReviewing(null)} />}
    {saving && session && <SaveAsAgentDialog session={session} onClose={() => setSaving(false)} />}
  </>
}


/* The transcript the pointer last touched, shared by every mounted
   conversation: one pair of window listeners, not one pair per transcript. */
let lastPointerTranscript: Element | null = null
let trackingPointer = false
const trackPointerTranscript = () => {
  if (trackingPointer || typeof window === 'undefined') return
  trackingPointer = true
  const onPointer = (event: PointerEvent) => {
    const scroller = event.target instanceof Element ? event.target.closest('[data-live-transcript]') : null
    if (scroller) lastPointerTranscript = scroller
  }
  window.addEventListener('pointermove', onPointer, true)
  window.addEventListener('pointerdown', onPointer, true)
}
const pointerTranscript = (): Element | null =>
  lastPointerTranscript?.isConnected ? lastPointerTranscript : null

const NO_TURNS: readonly Turn[] = []
const transcriptTurnSelector = '[data-conversation-segment][data-turn]'
const linksWithHref = (turn: Element, href: string): Element[] =>
  [...turn.querySelectorAll('a[href]')].filter(link => link.getAttribute('href') === href)

export const Conversation = ({
  onChooseProject,
  onSignIn,
  onOpenUsage,
  onOpenRuntimes,
  header = true,
  composer = true,
  teamMenuOwner,
  mainContent,
  showRequests = true,
}: {
  onChooseProject: ProjectFolderChoice
  onSignIn: (runtime?: RuntimeId) => void
  onOpenUsage: (runtime: RuntimeId) => void
  onOpenRuntimes: () => void
  /** False where something else already heads this conversation — a Side
      by side tile's own bar names the member, its state and its ⋯, and a
      second header under it would repeat the title and the plan meters in
      every tile. */
  header?: boolean
  /** False where one composer elsewhere speaks for several conversations — a
      Side by side grid of two or more tiles — so this one draws none. */
  composer?: boolean
  /** Selected member actions augment its Team bar, retaining the conversation scope. */
  teamMenuOwner?: string
  /** Main can read files while this conversation continues owning its frame slots. */
  mainContent?: ReactNode
  /** A second mount of the same chat (Editor or adjacent conversation) leaves the request with its main pane. */
  showRequests?: boolean
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const { goals, runtimes, approvals, worktrees, loadingSessions, healthByRuntime, activeRuntime, health, editorState, workbench, narrowWindow, sidebarCollapsed, sidebarFloating } = snapshot
  const session = useActiveSession()
  const sessionPresent = Boolean(session)
  const sessionCwd = session?.cwd
  const key = useSessionKey()
  const awaitingSession = key !== null && !session
  const matchesSelection = (row: Pick<Session, 'id' | 'runtime'>): boolean => {
    const listed = sessionKey(row.runtime, row.id)
    return listed === key || activeSegmentKey(snapshot.conversationLineages, listed) === key
  }
  const indexed = key ? snapshot.history.find(matchesSelection) ?? snapshot.historyIdentity.find(matchesSelection) : undefined
  const held = indexed?.simulator
  const pendingTitle = awaitingSession ? sanitizeText(sessionLabel(indexed ?? {}, 'Conversation')) : undefined
  const lineage = activeLineage(key ? snapshot.conversationLineages?.get(key) : undefined, session)
  const pane = usePane()
  const first = key ? snapshot.firstSends.get(key) : snapshot.draftsStarting.get(draftIdOf(snapshot, pane?.paneId.split(':')[0]))
  const opening = indexed?.preview || session?.preview || first?.text || (session && firstAsk(session))
  const called = titledAs({ preview: opening }, indexed?.title == null ? session ?? {} : indexed)
  const label = sessionLabel(called, '')
  const scroll = useRef<HTMLDivElement>(null)
  const openModel = useRef<(() => void) | null>(null)
  const chooseModel = useCallback(() => openModel.current?.(), [])
  const readingBeforeFile = useRef<{
    key: SessionKey
    top: number
    anchor?: {
      turn: string; segment: string; href: string; index: number; offset: number
      /** Where the turn itself stood, and whether the link was in its unfolded work. */
      turnTop: number; inWork: boolean
    }
  } | null>(null)
  const transcriptContent = useRef<HTMLDivElement>(null)
  const [pinned, renderPinned] = useState(true)
  // Native scrollend can arrive before React commits the scroll's pin update.
  const pinnedNow = useRef(true)
  const setPinned = useCallback((value: boolean) => { pinnedNow.current = value; renderPinned(value) }, [])
  const keyboardHere = useContext(KeyboardHereContext)
  const focusedPane = useIsFocusedPane()
  const focusedPaneNow = useRef(focusedPane)
  focusedPaneNow.current = focusedPane || keyboardHere === true
  const followTranscript = useRef<() => void>(() => {})
  const keepInView = useRef<{ focused: Element; bottom: number } | null>(null)
  const lastTop = useRef(0)
  const scrollIntent = useRef(false)
  const scrollIntentTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearScrollIntent = useCallback(() => {
    scrollIntent.current = false
    clearTimeout(scrollIntentTimer.current)
    followTranscript.current()
  }, [])
  const markScrollIntent = useCallback(() => {
    scrollIntent.current = true
    clearTimeout(scrollIntentTimer.current)
    scrollIntentTimer.current = setTimeout(clearScrollIntent, 150)
  }, [clearScrollIntent])
  useEffect(() => () => clearTimeout(scrollIntentTimer.current), [])
  useEffect(() => {
    trackPointerTranscript()
    const onKey = (event: KeyboardEvent) => {
      if (keyboardHere === false || !scroll.current?.hasAttribute('data-live-transcript')) return
      // The transcript the pointer last touched wins; with none, the focused pane's.
      const touched = pointerTranscript()
      if (touched ? touched !== scroll.current : !focusedPaneNow.current) return
      if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return
      const focused = document.activeElement
      if (focused instanceof Element && focused.closest('input, textarea, [contenteditable]:not([contenteditable="false"]), [data-slot="conversation-dock"]')) return
      markScrollIntent()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [markScrollIntent, keyboardHere])
  const status = paneStatus(session, approvals, key)
  const worktree = session
    ? worktrees.find((entry) => entry.managed && entry.path === session.cwd)
    : undefined
  const [removingWorktree, setRemovingWorktree] = useState(false)
  const [bringingHome, setBringingHome] = useState(false)
  const [creatingBranchRoot, setCreatingBranchRoot] = useState<string | null>(null)
  const loading = key ? loadingSessions.has(key) : false
  const waiting = key ? snapshot.waitingSends.get(key) : undefined
  const sessionRuntime = session ? runtimes.find((entry) => entry.id === session.runtime) : undefined
  const unavailableSessionMessage = sessionUnavailable(snapshot, session)
  // Removed, or present but unable to run: either way the composer cannot send.
  const sessionCannotRun = Boolean(unavailableSessionMessage)
  const removed = session && !sessionRuntime
    ? <RemovedAgentNotice session={session} linked={Boolean(lineage)} onOpenRuntimes={onOpenRuntimes} />
    : null
  // A directory recreated at the same path has its own availability.
  const folderRow = session && sessionFolderRecord(snapshot, session)
  const folderGone = folderRow && missingSessionFolder(folderRow, snapshot)

  const items = useMemo(() => (session ? allItems(session) : []), [session])
  const hasRealTurn = session?.turns.some(turn => !isNoticeTurn(turn)) ?? false
  const emptyHeight = !hasRealTurn && items.length > 0 ? 'content' : 'pane'
  const emptyState = session && unavailableSessionMessage && items.length === 0 ? (
    <ConversationEmptyState height={emptyHeight}>
      {removed ?? <EmptyBody>{unavailableSessionMessage}</EmptyBody>}
    </ConversationEmptyState>
  ) : session && session.itemsLoaded && session.updatedAt > session.createdAt ? (
    <ConversationEmptyState height={emptyHeight}>
      <EmptyTitle>Nothing to show</EmptyTitle>
      <EmptyBody>
        {runtimes.find((entry) => entry.id === session.runtime)?.presentation.name ?? 'The runtime'}{' '}
        couldn’t restore this conversation’s messages. Sending a message continues the same session.
      </EmptyBody>
    </ConversationEmptyState>
  ) : <ConversationEmpty height={emptyHeight} onSignIn={onSignIn} onOpenRuntimes={onOpenRuntimes} />
  const busy = session ? isBusy(session) : false
  const live = session ? currentTurn(session) : undefined
  // The caret and the live line ask the same question; a finished sentence
  // followed by a silent think wears neither a caret nor more writing.
  const writing = useWriting(busy ? live?.items[live.items.length - 1] : undefined)

  // A native scroll event is not proof of user input: late layout and scroll
  // anchoring can deliver it after a programmatic scroll's frame has ended.
  // Follow stays engaged until a gesture moves this transcript.
  const onScroll = useCallback(() => {
    const element = scroll.current
    if (!element) return
    const top = element.scrollTop
    const movedUp = top < lastTop.current
    lastTop.current = top
    // Scroll anchoring and late transcript layout also emit scroll. Only an
    // input gesture can release follow; opening a long history never does.
    if (!scrollIntent.current) return
    markScrollIntent()
    delete element.dataset.autoscrolling
    // Showing Jump to latest can itself change the scroll range. Allow
    // only rounding at the bottom so successive small gestures add up.
    const distance = element.scrollHeight - element.clientHeight - top
    if (distance <= BOTTOM_TOLERANCE_PX) setPinned(true)
    // A downward gesture can trail a growing reply. Keep the current
    // follow state until the reader reaches the end or scrolls up.
    else if (movedUp) setPinned(false)
  }, [markScrollIntent, setPinned])

  // A reader who is selecting a word out of a streaming answer must not have
  // it yanked out from under the cursor by the next token — release follow
  // the moment the selection lands inside this transcript, the same way
  // scrolling away from the bottom already does. Scoped to the transcript's
  // own content: the empty-state pitches share this ref while they are what
  // is mounted, and a selection made in "Nothing to show" is not a reason to
  // stop following a conversation that has not started streaming anything.
  useEffect(() => {
    const onSelectionChange = () => {
      const element = scroll.current
      const selection = document.getSelection()
      if (!element || !element.hasAttribute('data-live-transcript')) return
      if (!selection || selection.isCollapsed) return
      if (selection.anchorNode && element.contains(selection.anchorNode)) setPinned(false)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [])

  // A link's own click does not move the scroll position, so `onScroll`
  // never sees it — but opening one is exactly the kind of thing a streamed
  // token should not scroll out from under. `element.contains` (real DOM
  // ancestry, not React's tree) keeps this from firing on a portalled hover
  // card's own link — its node lives outside this box no matter which
  // component rendered it — and `a[href]` skips a row's own clickable
  // wrapper, which is an anchor with nowhere to go.
  const onScrollClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const element = scroll.current
    const link = (event.target as HTMLElement).closest?.('a[href]')
    if (element && link && element.contains(link)) {
      setPinned(false)
      if (event.defaultPrevented) return
      const href = link.getAttribute('href') ?? ''
      const target = fileLink(href)
      const path = target && sessionCwd ? filePathInRoot(target.path, sessionCwd) : null
      if (!path && (target || /^file:/i.test(href))) {
        event.preventDefault()
        return
      }
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !key || !sessionPresent) return
      const localUrl = loopbackUrl(href)
      if (localUrl) {
        event.preventDefault()
        const owner = splitSessionKey(key)
        store.openBrowser(localUrl, { profile: sessionBrowserProfile(owner.runtime, owner.id) })
        return
      }
      if (path && target) {
        event.preventDefault()
        const top = element.scrollTop
        const turn = link.closest<HTMLElement>(transcriptTurnSelector)
        const anchor = turn?.dataset.turn && turn.dataset.conversationSegment ? {
          turn: turn.dataset.turn, segment: turn.dataset.conversationSegment, href,
          index: linksWithHref(turn, href).indexOf(link),
          offset: link.getBoundingClientRect().top - element.getBoundingClientRect().top,
          turnTop: turn.getBoundingClientRect().top - element.getBoundingClientRect().top,
          inWork: link.closest('[data-testid="turn-work"]') !== null,
        } : undefined
        // A whole-file link asks for the top, even of a file already open and scrolled.
        if (store.enterEditorFile(key, path, { view: 'source', line: target.line ?? 1 })) {
          readingBeforeFile.current = { key, top, anchor }
        }
      }
    }
  }, [store, key, sessionPresent, sessionCwd])

  const history = useRef<ConversationHistoryHandle>(null)
  useLayoutEffect(() => {
    const held = readingBeforeFile.current
    if (!held) return
    if (held.key !== key) {
      readingBeforeFile.current = null
      return
    }
    const element = scroll.current
    if (mainContent || !element?.hasAttribute('data-live-transcript')) return
    // The file may have been read at another window width. Find the same
    // link again so reflow above it does not move the reader to another reply.
    const { anchor } = held
    const turn = anchor && [...element.querySelectorAll<HTMLElement>(transcriptTurnSelector)]
      .find(row => row.dataset.turn === anchor.turn && row.dataset.conversationSegment === anchor.segment)
    readingBeforeFile.current = null
    setPinned(false)
    const link = anchor && turn && linksWithHref(turn, anchor.href)[anchor.index]
    const view = element.getBoundingClientRect().top
    if (link) element.scrollTop += link.getBoundingClientRect().top - view - anchor.offset
    else if (anchor && turn) {
      // The link is not drawn any more: the turn it stood in is, and the reader goes back to that.
      const { top, height } = turn.getBoundingClientRect()
      element.scrollTop += top - view - (anchor.turnTop + height > 0 ? anchor.turnTop : 0)
    } else element.scrollTop = held.top
  }, [key, Boolean(mainContent), items, setPinned])

  // Jump to latest takes space from the transcript. After it mounts, move
  // only enough to reveal the control that stopped automatic following.
  useLayoutEffect(() => {
    const held = keepInView.current
    keepInView.current = null
    const element = scroll.current
    if (pinned || !held || !element?.contains(held.focused) || held.focused !== element.ownerDocument.activeElement) return
    const box = held.focused.getBoundingClientRect(), view = element.getBoundingClientRect()
    const ring = focusOutset(held.focused)
    // The dock can cover only the previously visible lines. Never chase
    // the end of a growing snippet or push its first line off the top.
    const clipped = Math.min(Math.min(held.bottom, box.bottom + ring) - view.bottom, box.top - ring - view.top)
    if (clipped > 0) element.scrollTop += Math.ceil(clipped)
  }, [pinned])

  // Layout effect so the jump happens in the same frame the content grows,
  // rather than as a visible lurch afterwards.
  const hasTranscript = items.length > 0 || Boolean(lineage || mainContent)
  useLayoutEffect(() => {
    if (!pinned || !hasTranscript) return
    const element = scroll.current
    if (!element) return
    let frame = 0
    const follow = () => {
      if (scrollIntent.current || !pinnedNow.current) return
      const focused = focusAtRisk(element)
      if (focused) {
        keepInView.current = { focused, bottom: element.getBoundingClientRect().bottom }
        setPinned(false)
        return
      }
      element.dataset.autoscrolling = 'true'
      element.scrollTop = element.scrollHeight
      lastTop.current = element.scrollTop
      // A no-op assignment fires no event; do not swallow the reader's next scroll.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => delete element.dataset.autoscrolling)
    }
    followTranscript.current = follow
    follow()
    // A tile can finish laying out after its transcript mounts. Dock padding,
    // viewport changes and late text layout also change the bottom without a
    // new item. Observe both boxes while following; a reader's release stops it.
    const observer = new ResizeObserver(follow)
    observer.observe(element)
    if (transcriptContent.current) observer.observe(transcriptContent.current)
    return () => {followTranscript.current = () => {}; observer.disconnect(); cancelAnimationFrame(frame)}
  }, [items, pinned, key, hasTranscript, Boolean(lineage), Boolean(mainContent), setPinned])

  // Switching sessions always starts at the bottom of the new transcript.
  useEffect(() => {
    clearScrollIntent()
    setPinned(true)
  }, [key, clearScrollIntent])

  const jumpToBottom = useCallback(() => {
    clearScrollIntent()
    // From far up a long chat the view would pass everything between, and draw it on the way.
    const last = history.current?.lastTurn()
    const clear = last === undefined || history.current!.isClearTo(last)
    if (!clear) history.current?.reveal(last)
    const element = scroll.current
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: clear ? scriptedScrollBehavior() : 'instant' })
    setPinned(true)
  }, [clearScrollIntent])
  // What the person sends takes them to where it is answered. Nothing else moves a reader.
  useEffect(() => onOwnMessage(keys => { if (key && keys.includes(key)) jumpToBottom() }), [jumpToBottom, key])
  const jumpShown = !pinned && (items.length > 0 || !!lineage)
  const jump = <Button type="button" variant="floating" size="sm" onClick={jumpToBottom}>Jump to latest</Button>
  const docked = workbench.navigation.current.kind === 'work'
  const showComposerDock = !mainContent && !awaitingSession && docked
  const hasRequest = showRequests && approvals.some(entry => entry.key === key)
  const model = session?.options?.find(option => option.category === 'model')
  const canChooseModel = composer && docked && !folderGone && !session?.continueFromCopy && !sessionCannotRun &&
    model?.type === 'select' && !model.disabled

  // ⌘F: the find bar for the conversation the keyboard is in. `release` stops
  // the transcript following its end, which would otherwise carry the reader
  // off the match they walked to.
  const facts = useTurnFacts(snapshot, session, Boolean(canChooseModel))
  const find = useTranscriptFind({
    content: transcriptContent, scroll, sessionKey: key, turns: session?.turns ?? NO_TURNS, facts, history,
    segmentKeys: lineage?.segments.map(segment => sessionKey(segment.runtime, segment.sessionId)),
    active: () => focusedPaneNow.current,
    release: useCallback(() => { clearScrollIntent(); setPinned(false) }, [clearScrollIntent, setPinned]),
  })

  // Your messages: taken to one, which is then the top of what is read — so
  // the streaming tail stops following, exactly as a scroll up would.
  const flashOwner = useRef({}).current
  const jumpToPart = useCallback((turn: string, part: 'prompt' | 'answer', fromMap: boolean) => {
    // A turn that is not drawn, or rests far away, is there before the view goes to it.
    const clear = history.current?.isClearTo(turn) ?? true
    history.current?.reveal(turn)
    const id = CSS.escape(turn)
    const target = scroll.current?.querySelector<HTMLElement>(`[data-turn="${id}"][data-part="${part}"]`) ??
      scroll.current?.querySelector<HTMLElement>(`[data-turn="${id}"][data-conversation-segment]`)
    if (!target) return
    if (fromMap) markScrollIntent()
    else {
      setPinned(false)
      clearScrollIntent()
    }
    target.scrollIntoView({ block: 'start', behavior: clear ? scriptedScrollBehavior() : 'instant' })
    if (!fromMap) flashHighlight(target, flashOwner)
  }, [clearScrollIntent, markScrollIntent, setPinned, flashOwner])
  const jumpToPrompt = useCallback((turn: string) => jumpToPart(turn, 'prompt', false), [jumpToPart])
  const jumpFromMap = useCallback((turn: string, part: 'prompt' | 'answer') => jumpToPart(turn, part, true), [jumpToPart])
  useEffect(() => () => clearFlash(flashOwner), [flashOwner])
  usePromptSteps({ scroll, turns: session?.turns ?? [], active: () => focusedPaneNow.current, jump: jumpToPrompt,
    restingTops: () => history.current?.restingTops() })

  const streamingTurn = busy && writing ? live?.id : undefined
  const [renaming, setRenaming] = useState(false)
  const [rename, setRename] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  /* The text Rename opened with: the title, or the opening message a conversation is named by until it has one.
     Saving it unchanged closes the dialog without calling renameSession, which would pin that message as the title. */
  const renameOffered = useRef('')
  const renameSubject = async () => {
    if (!rename.trim() || !key) return
    if (rename.trim() === renameOffered.current) { setRenaming(false); return }
    try { await store.renameSession(rename.trim(), key); setRenaming(false) }
    catch (cause) { setRenameError(cause instanceof Error ? cause.message : String(cause)) }
  }

  const activeFile = mainContent && key ? editorConversation(editorState, `session:${key}`).active : null
  const filePlace = activeFile && session?.cwd && activeFile.startsWith(`${session.cwd}/`)
    ? activeFile.slice(session.cwd.length + 1) : activeFile
  useConversationTopBar(pane?.paneId ?? '', {
    compact: { more: close => !awaitingSession && <WorkTools menu close={close} draft={!key} /> },
    place: filePlace ? sanitizeText(filePlace) : pendingTitle ?? <HeaderTitle session={session} label={label} />,
    // A name the desk made short says the person's whole line on hover, and one the head has no room for says itself.
    placeTitle: filePlace ? undefined : sanitizeText(sessionOpening(called) ?? (label.length > HEAD_NAME ? label : '')) || undefined,
    titleAside: (held || session?.testCommit) && <>
      {session?.testCommit && <Chip tone="neutral" title={`${session.testCommit.hash} · ${sanitizeText(session.testCommit.subject)}`}>
        Testing {session.testCommit.hash.slice(0, 8)}
      </Chip>}
      {held && <Chip tone="neutral" title={`Reserved simulator · ${held.managed ? 'Created by HarnessDesk' : 'Requires an explicit device ID'} · ${sanitizeText(held.name)} · ${held.udid}`}>
        {sanitizeText(held.name)}{held.count > 1 ? ` +${held.count - 1}` : ''}
      </Chip>}
    </>,
    parent: filePlace ? { label: label || 'New session', run: () => store.setWindowMode('conversation') } : undefined,
    state: session ? <Dot tone={STATUS_PILL_TONE[status]} pulse={status === 'running'} title={STATUS_LABEL[status]} aria-label={STATUS_LABEL[status]} /> : undefined,
    placeMenu: session ? close => <>
      <MenuItem icon={<PencilIcon />} label="Rename" onSelect={() => { renameOffered.current = label; setRename(renameOffered.current); setRenameError(null); setRenaming(true); close() }} />
      <MenuItem icon={<ForkIcon />} label="Fork" title={sessionRuntime && !sessionRuntime.capabilities.fork ? 'This agent cannot branch a conversation, so Fork starts a new one that carries the full transcript.' : undefined} disabled={session.testCommit ? 'Start a new conversation to work outside this read-only test.' : isRecordConversation(goals.values(), key) ? RECORD_REASON : sessionUnavailable({ runtimes, healthByRuntime, activeRuntime, health }, session) ?? false} onSelect={() => { void store.forkSession(key); close() }} />
      <MenuItem icon={<ArchiveIcon />} label="Archive" title="Hide it from the sidebar; restore it from Archive" disabled={lineage ? 'A chat that changed agents can’t be archived yet.' : false} onSelect={() => { void store.archiveSession(session.id, session.runtime, label || 'New session'); close() }} />
    </> : undefined,
    tools: awaitingSession ? undefined : <>{session && <PromptOutline turns={session.turns} onJump={jumpToPrompt} />}<WorkTools draft={!key} /></>,
    terminal: true,
    more: key ? () => null : () => <MenuItem icon={<FolderOpenIcon size={16} />} label="Choose a project folder…" onSelect={() => chooseProjectForDraft(store, onChooseProject)} />,
    corner: sidebarPlacement({ narrowWindow, sidebarCollapsed, sidebarFloating, workbench }) !== 'column',
  }, header && pane !== null)
  useWorkDetails(pane?.paneId ?? '', <ConversationDetails session={session}
    placeAction={<GitControl onCreateBranch={setCreatingBranchRoot} onRemoveWorktree={() => setRemovingWorktree(true)} onBringHome={() => setBringingHome(true)} />} />,
    header && pane !== null && !awaitingSession)

  return (
    <ConversationShell dockInFlow data-asks={hasRequest ? '' : undefined}>
      <MissingFromCopyStatus sessionKey={key} />
      {renaming && <Dialog title="Rename conversation" onClose={() => setRenaming(false)} footer={<>
        <Button disabled={!rename.trim()} onClick={() => void renameSubject()}>Rename</Button>
        <Button variant="secondary" onClick={() => setRenaming(false)}>Cancel</Button>
      </>}><FormStack><Field label="Name">{control => <Input {...control} value={rename} onChange={event => setRename(event.target.value)} autoFocus onFocus={selectOnFocus}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void renameSubject() } }} />}</Field></FormStack>
        {renameError && <ActionError>{renameError}</ActionError>}
      </Dialog>}
      {(header || teamMenuOwner) && session && <ConversationMenu key={`menu:${key}`} owner={teamMenuOwner} folderActions={teamMenuOwner
        ? close => pane && <PaneProvider scope={pane}><GitControl menu menuClose={close} onCreateBranch={setCreatingBranchRoot} onRemoveWorktree={() => setRemovingWorktree(true)} onBringHome={() => setBringingHome(true)} /></PaneProvider> : undefined} />}

      {mainContent ?? <>
      {find.bar}
      <div className={styles.body} data-conversation-body="">
        {/* Only the transcript is held here, so the composer under it keeps its words and its Stop. */}
        <FaultBoundary part="transcript" size="area" subject={key} content={session?.turns}>{() => <>
        {/* Beside the transcript, not in it: the rail is a picture of the
            scroller and must not scroll with what it pictures. */}
        {session && <ConversationMap turns={session.turns} scroll={scroll} onNavigate={jumpFromMap} />}
        {awaitingSession || (loading && items.length === 0 && !lineage) ? (
          // In the same column as every other empty state here, clear of the
          // composer. Pane-filling empty states keep the word in place;
          // notice-only restores move the explanation up beside their notice.
          <ConversationThread ref={scroll} onScroll={onScroll}>
            <ConversationEmptyState row>
              {loading && <Spinner size="sm" tone="brand" />}
              <Text role="prose" ink="muted">{loading ? 'Loading transcript…' : 'Transcript unavailable'}</Text>
            </ConversationEmptyState>
          </ConversationThread>
        ) : session && (items.length > 0 || lineage || waiting) ? (
          <ConversationThread
            ref={scroll}
            onScroll={onScroll}
            onScrollEnd={clearScrollIntent}
            onFocusCapture={event => {
              // Tabbing from the composer can scroll an earlier control into view
              // without a wheel or scroll key. Only actual movement releases follow.
              if (transcriptKeyboardFocus(event.currentTarget)) markScrollIntent()
            }}
            onWheelCapture={markScrollIntent}
            onTouchMoveCapture={markScrollIntent}
            onPointerDownCapture={event => { if (event.target === event.currentTarget) markScrollIntent() }}
            onPointerMoveCapture={event => { if (event.buttons === 1) markScrollIntent() }}
            onClick={onScrollClick}
            onAuxClick={onScrollClick}
            data-transcript
            data-live-transcript
            data-following-end={pinned ? '' : undefined}
          >
            {session.worktreeWarning && <ReadingMeasure><Banner tone="neutral" compact>{session.worktreeWarning}</Banner></ReadingMeasure>}
            {!hasRealTurn && !lineage && !removed && !waiting && emptyState}
            <OpenedWork.Provider value={readingBeforeFile.current?.anchor?.inWork ? readingBeforeFile.current.anchor.turn : undefined}>
            <div ref={transcriptContent} data-transcript-content><Page key={key} width="reading" gutter="none">
            {/* The turns are handed what is looked for, and each has it from its own list. Given to all of the chat
                as a context, it would have every fold of two thousand turns drawn again with each letter. */}
            {lineage && <FindQueryContext.Provider value={find.query}><ConversationHistory lineage={lineage} destination={find.destination} onRevealEarlier={() => setPinned(false)} /></FindQueryContext.Provider>}
            {session.deskCopy && !removed && <ReadingMeasure><Text as="div" role="prose" ink="secondary">HarnessDesk’s copy — {runtimes.find(entry => entry.id === session.runtime)?.presentation.name ?? 'The runtime'}’s own record is unavailable.</Text></ReadingMeasure>}
            {session.historyPending && <ReadingMeasure><Text as="div" role="prose" ink="secondary">Recent activity is still being saved.</Text></ReadingMeasure>}
            <TranscriptTurns ref={history} session={session} facts={facts!} query={find.query} sessionKey={key} streamingTurn={streamingTurn} docked={docked}
              onChooseModel={canChooseModel ? chooseModel : undefined} scroll={scroll} pinned={pinnedNow} follow={followTranscript}
              busy={busy} start={readingBeforeFile.current?.anchor?.turn} />
            <FindQueryContext.Provider value={find.query}>
            {waiting && <MessageWaiting {...waiting} ending={session.status.type === 'idle' && session.status.endingEarlier === true} agent={sessionRuntime?.presentation.name ?? 'the agent'} />}
            <ConversationFindings key={key} session={session} />
            </FindQueryContext.Provider>
            </Page></div>
            </OpenedWork.Provider>
            {pane && key && keyboardHere !== false && <QuoteReply transcript={scroll} paneId={pane.paneId} sessionKey={key} />}
          </ConversationThread>
        ) : session && session.itemsLoaded && session.updatedAt > session.createdAt ? (
          // An existing conversation whose messages could not be restored —
          // an agent that keeps no serving store, with no host copy either.
          // The "what should we build?" pitch here would claim the
          // conversation never happened; a plain sentence tells the truth.
          //
          // A conversation that has never been *used* is the other case, and
          // it used to land here too: start a session and the first thing it
          // said was that the agent could not restore its messages, of which
          // there were none. Nothing failed — nothing has happened yet — so
          // the pitch below is the honest answer, and `updatedAt` moving past
          // `createdAt` is what separates the two.
          <ConversationThread ref={scroll} onScroll={onScroll}>
            {emptyState}
          </ConversationThread>
        ) : (
          <ConversationThread ref={scroll} onScroll={onScroll}>
            {emptyState}
          </ConversationThread>
        )}
        </>}</FaultBoundary>

        {jumpShown && !docked && <span className={styles.jumpButton}>{jump}</span>}
      </div>

      </>}
      {(showComposerDock || hasRequest) && <ConversationDock lead={showComposerDock && jumpShown && jump} data-asks={hasRequest ? '' : undefined}>
        {/* A request comes and goes over everything else here, so what stood over the box stays where it was. */}
        {showRequests && <PaneColumn inset="docked"><ReadingMeasure><Approvals key={key} /></ReadingMeasure></PaneColumn>}
        {/* Stacked by lifetime, shortest first: the jobs strip goes when this
            turn does, the queue happens after it. That order puts the thing
            you can act on nearest the composer and the transcript's own
            narration nearest the transcript. Background tasks — the work that
            outlives the turn — are not a strip any more: they have a panel,
            summoned from the ⋯ menu, and the header wears a chip while any
            are listed. */}
        {showComposerDock && <PaneColumn inset="bars" className={styles.bars}>
          <FaultBoundary part="bars" subject={key} content={session}>
            <JobsBar />
            <GoalBar />
            <MessageQueue />
          </FaultBoundary>
        </PaneColumn>}
        {/* The composer, or the reason there is not one. A conversation whose
            folder has been deleted cannot be added to by anybody — so the box
            that implies it can is replaced by the note saying so, rather than
            left sitting there to be typed into and refused. */}
        {!showComposerDock || !composer ? null : folderGone && folderRow ? (
          <ConversationComposerFrame replacement={<FolderGone folder={measuredSessionFolder(folderRow)} said={folderGone} binding={folderRow.folderBinding} replaced={folderRow.folderReplaced} project={folderToOpenAgain(folderRow, snapshot.workspaces)} />} />
        ) : removed ? (
          (items.length > 0 || lineage) && <ConversationComposerFrame replacement={removed} />
        ) : session?.continueFromCopy && key ? (
          <ConversationComposerFrame replacement={<Button onClick={() => void store.handOff(session.runtime, 'transcript', key)}>Continue in a new chat</Button>} />
        ) : sessionCannotRun ? ((items.length > 0 || lineage) && <ConversationComposerFrame replacement={<Text as="div" role="prose" ink="secondary">{unavailableSessionMessage}</Text>} />) : (
          // The question and the bars above are not the composer's to take along, and Stop stays in its place.
          <FaultBoundary part="composer" subject={key} content={session} frame={notice => <ConversationComposerFrame replacement={<>{notice}<StopTurn /></>} />}>
            <Composer onChooseProject={onChooseProject} openModelRef={openModel} />
          </FaultBoundary>
        )}
      </ConversationDock>}
      {removingWorktree && worktree && (
        <RemoveWorktree worktree={worktree} onClose={() => setRemovingWorktree(false)} />
      )}
      {bringingHome && worktree && <BringHome worktree={worktree} onClose={() => setBringingHome(false)} />}
      {creatingBranchRoot && <BranchCreateDialog root={creatingBranchRoot} onDone={() => {}} onClose={() => setCreatingBranchRoot(null)} />}
    </ConversationShell>
  )
}

/**
 * Where this conversation works — the repository's folder and branch — and
 * what git has to say about it, in one control, the way Codex puts it. The
 * label is the branch; the menu opens the Changes panel, shows the folder,
 * and offers the git actions a turn tends to end with. A draft shows the
 * workspace it will start in; *choosing* somewhere else — a worktree — is
 * the composer's Work in control, because that is a decision about the
 * message being written, not a fact about a conversation that exists.
 *
 * Exported for its own test (`Conversation.git.test.tsx`); nothing else
 * mounts it.
 */
export const GitControl = ({
  onRemoveWorktree,
  onBringHome,
  menu = false,
  menuClose,
  onCreateBranch,
}: {
  onRemoveWorktree: () => void
  onBringHome: () => void
} & ({ menu: true; menuClose: () => void; onCreateBranch: (root: string) => void } | { menu?: false; menuClose?: never; onCreateBranch?: (root: string) => void })) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const placeName = usePlaceName()
  const session = useActiveSession()
  // This control's own conversation — a room column's member, not whichever
  // one the window has focused — so a review is of the changes it names.
  const key = useSessionKey()
  const pane = usePane()
  const record = isRecordConversation(snapshot.goals.values(), key)
  const runtime = useRuntime()
  const [creatingBranch, setCreatingBranch] = useState(false)
  // A draft pointed at a worktree will start there, and one armed with a new
  // worktree will start in the one it cuts — so that is where this says it
  // works: this chip and the composer's Work in control must never name two
  // places for one draft.
  const carried = !session && snapshot.draftPlace === null ? snapshot.draftHandoff?.cwd : undefined
  const pointed = !session && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.path : carried ?? null
  const armed = !session && snapshot.draftPlace?.kind === 'worktree' ? snapshot.draftPlace : null
  // A draft pointed at a worktree, or armed to cut one, names a folder the
  // host will not read until a conversation runs there — or, armed, one that
  // does not exist yet. Git verbs from here would act on some other folder,
  // so the menu has none: where the draft starts is chosen in the composer.
  const pointedAway = pointed !== null && pointed !== snapshot.workspace?.path
  const elsewhere = pointedAway || armed !== null
  const cwd = session?.cwd ?? pointed ?? armed?.root ?? snapshot.workspace?.path ?? null
  if (!cwd) return null
  const folder = folderName(cwd)
  // The workspace's branch is read fresh by the host and follows a switch;
  // the session's is what the runtime recorded when the thread began. ACP
  // agents report no git at all, so the workspace is the usual source —
  // and for a conversation in a worktree, the repository's own list of its
  // checkouts, without which that chip named the folder rather than the
  // branch the worktree is on.
  const checkout = snapshot.worktrees.find((entry) => entry.path === cwd)
  const branch =
    (armed ? worktreeBranch(armed.name) : null) ??
    // A pointed draft carries its worktree's branch. The list it was chosen
    // from is emptied by any failed read, and the chip must not lose it then.
    (pointedAway && snapshot.draftPlace?.kind === 'existing' ? snapshot.draftPlace.branch : null) ??
    (cwd === snapshot.workspace?.path ? snapshot.workspace?.git?.branch ?? null : null) ??
    checkout?.branch ??
    session?.git?.branch ??
    null
  const worktree = session ? snapshot.worktrees.find((entry) => entry.managed && entry.path === session.cwd) : undefined
  // The tag says what the folder *is*, and a linked checkout the person made
  // themselves is as much a worktree as one HarnessDesk cut — only the verbs
  // below (bring it back, remove it) are limited to HarnessDesk's own.
  const summary = session
    ? snapshot.history.find((entry) => entry.runtime === session.runtime && entry.id === session.id)
    : undefined
  // Repository rows go only where the folder is known not to be a repository:
  // a managed chat, or the open workspace once the host has read it as none
  // (`repo: null`; absent means unread). A folder this window has no read for
  // (a Team member's clone, a runtime that reports no git) keeps them.
  const here = cwd === snapshot.workspace?.path ? snapshot.workspace : null
  const managedChat = isChatFolder(cwd, snapshot.chatsFolderRoots)
  const knownNotRepository = here?.repo === null && !here.git
  const hasRepository = !managedChat && (Boolean(branch || checkout || session?.git || summary?.repo) || !knownNotRepository)
  const linked =
    armed !== null ||
    pointedAway ||
    Boolean(worktree) ||
    (checkout !== undefined && !checkout.isMain) ||
    (cwd === snapshot.workspace?.path ? snapshot.workspace?.repo?.worktree === true : summary?.repo?.worktree === true)
  const touched = session
    ? new Set(
        session.turns
          .flatMap((turn) => turn.items)
          .flatMap((item) =>
            item.type === 'fileChange'
              ? item.changes.map((change) => change.path)
              : item.type === 'toolCall' && typeof item.args === 'object' && item.args !== null
                ? [(item.args as Record<string, unknown>)['file_path']].filter((value): value is string => typeof value === 'string')
                : [],
          ),
      ).size
    : 0

  // An armed draft's path is its source folder, not a worktree made yet.
  // The accessible name and the grouped card must describe the same place.
  const placeTitle = armed
    ? `${branch} · new worktree off ${cwd}`
    : `${branch ?? folder}${linked ? ' · worktree' : ''} — ${cwd}`

  const menuBody = (close: () => void) => <>
            <MenuLabel><span title={cwd}>{placeName({ path: cwd, branch }) ?? folder}</span></MenuLabel>
            {session && (
              <MenuItem
                icon={<DiffIcon size={16} />}
                label={`Changes${touched > 0 ? ` · ${touched} file${touched === 1 ? '' : 's'}` : ''}`}
                title="What this conversation edited, as diffs."
                onSelect={() => store.setDetailsTab('changes')}
              />
            )}
            {elsewhere ? (
              <MenuItem
                icon={armed ? <NewWorktreeIcon size={16} /> : <BranchIcon size={16} />}
                label={armed ? 'The worktree is made when the message goes' : carried ? 'Starts in this folder when the message goes' : 'Starts in this worktree when the message goes'}
                title="Where it starts is chosen in the composer, under Work in."
                disabled
                onSelect={() => {}}
              />
            ) : hasRepository && (
              <>
                <MenuItem
                  icon={<HistoryIcon size={16} />}
                  label="History"
                  title="The repository's commits, branches and tags, in a pane."
                  onSelect={() => store.openGitHistory(cwd)}
                />
                {/* The branch is one row, and the branches are behind it — Codex
                    hangs its list off the branch rather than repeating it as a
                    heading over a second list of the same names. */}
                {branch ? (
                  <Submenu icon={<BranchIcon size={16} />} label={<span data-git-branch-row="">{branch}</span>} wide icons="all">
                    <BranchSwitcher root={cwd} onDone={close} onCreate={() => onCreateBranch ? onCreateBranch(cwd) : setCreatingBranch(true)} />
                  </Submenu>
                ) : (
                  <MenuItem icon={<BranchIcon size={16} />} label="Not a git branch" disabled={cwd} onSelect={() => {}} />
                )}
              </>
            )}
            {worktree?.branch && (
              <MenuItem
                icon={<HomeIcon size={16} />}
                label="Bring it back to the main checkout…"
                title="Checks its branch out in the main checkout; the worktree's folder goes."
                onSelect={onBringHome}
              />
            )}
            {worktree && (
              <MenuItem
                icon={<TrashIcon size={16} />}
                label="Remove this worktree…"
                title="Lists what would be lost first. The branch stays."
                onSelect={onRemoveWorktree}
              />
            )}
            {hasRepository && session && key && runtime.capabilities.review && (
              <MenuItem
                icon={<ReviewIcon size={16} />}
                label="Review uncommitted changes"
                title="On a side thread, leaving this one as it is."
                disabled={record ? RECORD_REASON : sessionUnavailable(snapshot, session) ?? folderRefusal(snapshot, session) ?? false}
                onSelect={() => void store.review({ type: 'uncommitted', delivery: 'detached' }, key)}
              />
            )}
            {hasRepository && session && !sessionUnavailable(snapshot, session) && !folderRefusal(snapshot, session) && (
              <MenuItem
                icon={<CommitIcon size={16} />}
                label="Commit the changes"
                title="Asks the runtime, in this conversation; you send it."
                onSelect={() => {
                  dismissOverlays({ returnFocus: false })
                  if (pane) store.focusPane(pane.paneId.split(':')[0]!)
                  void handOverToComposer({
                    paneId: pane?.paneId,
                    text: 'Commit the changes from this conversation with a clear message, then tell me the commit hash.',
                  }).then(taken => {
                    if (!taken) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
                  })
                }}
              />
            )}
          </>
  return menu ? <Submenu label="Folder actions" icon={<FolderIcon size={16} />} icons="all">{menuBody(menuClose!)}</Submenu>
    : <>
    <Popover title="Folder actions" icons="all" align="right" label={<MoreIcon />} triggerVariant={{ variant: 'ghost', size: 'icon-sm' }} triggerEdge="end">
      {close => <Menu close={close}>{menuBody(close)}</Menu>}
    </Popover>
    {creatingBranch && <BranchCreateDialog root={cwd} onDone={() => {}} onClose={() => setCreatingBranch(false)} />}
    </>
}

/** A chat's name can be of any length; a head has one line for it. */
const HEAD_NAME = 72
const headName = (label: string): string => label.length > HEAD_NAME ? `${label.slice(0, HEAD_NAME - 1).trimEnd()}…` : label

const titleOf = (session: Session | null): string => {
  if (!session) return 'New session'
  const firstMessage = session.turns
    .flatMap((turn) => turn.items)
    .find((item) => item.type === 'userMessage')
  const spoken =
    firstMessage?.type === 'userMessage'
      ? openingOfContent(firstMessage.content)
      : null
  const label = sessionLabel(session.preview ? session : { ...session, preview: spoken }, 'New session')
  return headName(label)
}

/** The header's title: the conversation's own, led by the Agent it was seated as. */
const HeaderTitle = ({ session, label }: { readonly session: Session | null; readonly label: string }) => {
  const seated = useSeatAgent(session)
  return <>{ledBy(seated?.name ?? null, sanitizeText(headName(label) || 'New session'))}</>
}
