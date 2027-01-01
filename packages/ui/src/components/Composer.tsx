import { joinBlock } from '../lib/compose'
import { isRecordConversation, RECORD_REASON } from '../lib/team-record'
import { PromptLinkMarker } from './PromptLinkMarker'
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'

import { isBusy, isDueQueued, isStoppable, reviewRunning, runningTurnId, sessionKey, stoppableTurnId, type ContextChipIcon, type FileMatch, type RuntimeId, type UserContent } from '@harnessdesk/protocol'

import {
  Button,
  Chip,
  ComposerNotice,
  ComposerChip,
  ComposerChips,
  ComposerNoteChip,
  ConversationComposerFrame,
  ComposerGap,
  ComposerTrack,
  ComposerSend,
  ComposerText,
  ComposerTools,
  Dialog,
  ImageAttachmentDropHint,
  ImageAttachmentPreview,
  dismissToast,
  ImageAttachmentTiles,
  Input,
  Popover,
  Menu,
  MenuItem,
  MenuLabel,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '../design'
import { LeadChatNotice } from './LeadChatNotice'
import { CarryOnNotice } from './CarryOnNotice'
import { MergeBackNotice } from './MergeBackNotice'
import { ComposerNotices, NoticeStripOutlet } from './Notices'
import { SubagentStrip } from './SubagentFlow'
import { HoldingMessagesChip, RoomMessagesHeld } from './RoomMessaging'
import { ComposerNoticeStack } from '../design'
import { mainNoticeHost } from '../state/workbench'
import { draftIdOf } from '../state/snapshot'
import { heldConversationNotice } from '../state/store'
import { availableCommands, matchCommands, typedCommand, type CommandDefinition } from '../state/commands'
import { contributionsHere, scopeHere } from '../lib/contributions'
import { stepPromptHistory, type SentPrompt } from '../lib/composer-prompt-history'
import { answerEscape } from '../lib/overlays'
import { deskContextContent, opensEnvelope, splitContext, wrapContext } from '../lib/context-envelope'
import { CARRY_LABEL } from '../lib/handoff'
import { plainWords } from '../lib/health'
import { brandOf } from '../lib/identity'
import { READINESS_LABEL, unavailableReadiness } from '../lib/readiness'
import { sessionLabel } from '../lib/sessions'
import { PLAN_EDIT_SOURCE, planEditNote } from '../lib/plan-edits'
import { sessionPlan } from '../lib/todos'
import { cycle, detectTrigger, stripTrigger } from '../lib/triggers'
import {
  useActiveSession,
  useDrafts,
  useIsFocusedPane,
  useQueue,
  useRuntime,
  useSessionKey,
  usePane,
  useSnapshot,
  useStore,
} from '../state/context'
import { useMount } from '../panels/mount'
import { Slot } from '../slots/registry'
import {
  AtIcon,
  BriefIcon,
  CameraIcon,
  DiffIcon,
  FileIcon,
  FolderOpenIcon,
  HandoffIcon,
  ImageIcon,
  IssueIcon,
  HistoryIcon,
  PaperclipIcon,
  PlusIcon,
  ResourceIcon,
  SendIcon,
  AddToTurnIcon,
  SlashIcon,
  SparkIcon,
  StopIcon,
  TeamIcon,
  TerminalIcon,
} from './Icons'
import { useComposerPrompt, useComposerRest, useStopPress } from '../lib/use-composer-rest'
import { AgentControl, ComposerRestFacts, ModeControl, ModelControl, MoreControl, PermissionControl, PlaceControl, chooseProjectForDraft, type ProjectFolderChoice } from './ComposerControls'
import { ContextReferencePicker } from './ContextReferencePicker'
import { ContextUsage } from './ContextUsage'
import { SendLater } from './SendLater'
import { fileOrImageContent, ImageAttachmentPicker, nextAttachmentId, useImageAttachments, workspaceFileAttachment } from './ImageAttachments'
import { useWorkspaceFiles } from './use-workspace-files'
import { TriggerMenu, triggerOptionId, type TriggerItem } from './TriggerMenu'
import { newSessionDraftKey, UNSCOPED_RECOVERY_KEY, type DraftAttachment as Attachment, type Draft } from '../state/drafts'
import { MESSAGE_RETURNED, StartStopped, type FirstStart } from '../state/first-start'
import styles from './Composer.module.css'

const contextChipIcon = (icon: ContextChipIcon | undefined, form: 'instructions' | 'resource' | undefined): ReactNode => {
  switch (icon) {
    case 'image': return <CameraIcon size={16} />
    case 'diff': return <DiffIcon size={16} />
    case 'issue': return <IssueIcon size={16} />
    case 'check': return <HistoryIcon size={16} />
    case 'terminal': return <TerminalIcon size={16} />
    case 'team': return <TeamIcon size={16} />
    default: return form === 'instructions' ? <BriefIcon size={16} /> : <ResourceIcon size={16} />
  }
}

/**
 * The composer.
 *
 * Enter sends; Shift+Enter is a newline. While a turn is running, Enter
 * **queues**: the host holds the message and sends it when the turn ends
 * This used to steer instead, which only one of the four agents can
 * do — for the other three the message was destroyed and replaced by an error
 * toast, which is the worst thing a text box can do.
 *
 * Steering did not go away: ⌘↵ still adds to the running turn, for the agents
 * whose runtime declares `capabilities.steer`.
 *
 * `/` and `@` share one trigger pipeline: detect, filter, navigate, pick. They
 * differ only in what they search and what picking does.
 */

interface RecoverableDetail {
  readonly text: string
  readonly attachments?: readonly Omit<Attachment, 'id'>[]
  readonly reason: string
}

/** Reads the actual text that will be attached, including escaped markup. */
const noteBody = (raw: string): string => {
  /* Read back with the protocol's own reader rather than a fifth hand-rolled
     spelling of "does this open an envelope" (#289). The block is one the
     composer itself wrapped, so this could never produce #224's failure — but
     a fifth copy is a fifth thing to diverge, and `splitContext` also puts an
     escaped `</context>` in the body back the way the person typed it, which
     the regex left on screen as `<\/context>`. Text that is not an envelope
     is shown whole: it is somebody's words, not markup. */
  const blocks = opensEnvelope(raw) ? splitContext(raw).injections : []
  return blocks.length > 0 ? blocks.map((block) => block.text).join('\n') : raw
}

/** The chip shows a short excerpt on hover and opens the whole note on press. */
const notePreview = (body: string): string => {
  const lines = body.split('\n').filter((line) => line.trim().length > 0)
  const head = lines.slice(0, 6).join('\n')
  const rest = lines.length - 6
  return `Sent with your message.\n\n${head}${rest > 0 ? `\n… ${rest} more line${rest === 1 ? '' : 's'}` : ''}`
}

/** Images are inlined as data URLs: the browser has no filesystem path to send. See lib/images. */

/** What a `harnessdesk:compose` event may hand the focused composer. */
interface ComposeDetail {
  readonly text: string
  readonly paneId?: string
  readonly sessionKey?: string | null
  readonly replace?: boolean
  /** A block sits after a blank line and the caret ends after it — see `lib/compose`. */
  readonly block?: boolean
  /** Only a new chat's draft takes it, and it replaces the whole draft — see `lib/compose`. */
  readonly newDraft?: boolean
  readonly attachments?: readonly {
    readonly name: string
    readonly path: string
    readonly kind: Attachment['kind']
    /** Note chips only: the block this chip carries. */
    readonly text?: string
  }[]
  /** A sender that wants to know it landed — see `lib/compose`. */
  readonly onReceived?: () => void
}

type Trigger =
  | { readonly kind: 'none' }
  | { readonly kind: 'command'; readonly query: string }
  | { readonly kind: 'file'; readonly query: string }
  | { readonly kind: 'choose'; readonly command: CommandDefinition }

const sameDraft = (draft: Draft | null, text: string, attachments: readonly Attachment[]): boolean =>
  draft?.text === text && draft.attachments.length === attachments.length &&
  draft.attachments.every((one, index) => one === attachments[index])

// Isolate snapshot-dependent memo callbacks from Composer's retained event handlers.
const useComposerScope = (snapshot: ReturnType<typeof useSnapshot>, key: ReturnType<typeof useSessionKey>) =>
  useMemo(() => scopeHere(snapshot, key), [snapshot, key])

const useComposerCommands = (snapshot: ReturnType<typeof useSnapshot>) =>
  useMemo(() => availableCommands(snapshot), [snapshot])

const NO_FILES: readonly FileMatch[] = []

const useComposerItems = (
  snapshot: ReturnType<typeof useSnapshot>, trigger: Trigger,
  commands: readonly CommandDefinition[], files: readonly FileMatch[],
): TriggerItem[] => {
  return useMemo(() => {
    if (trigger.kind === 'command') {
      return matchCommands(commands, trigger.query).map((command) => ({
        id: command.name,
        name: `/${command.name}`,
        hint: command.argumentHint
          ? `${command.argumentHint} — ${command.description}`
          : command.description,
        mono: true,
        ...(command.source ? { badge: command.source } : {}),
      }))
    }
    if (trigger.kind === 'file') {
      // Skills and files share the `@` menu because they are the same gesture:
      // pointing the agent at something by name.
      const needle = trigger.query.toLowerCase()
      // Other sessions are referenceable too: "what did we decide over there" is
      // a question people ask constantly, and re-explaining it is the tax.
      const sessions = snapshot.history
        .filter(
          (entry) =>
            // By key, not id: `history` spans every agent, and two of them can
            // both hold a session called "1". Excluding by id alone would hide
            // someone else's conversation and offer this one.
            sessionKey(entry.runtime, entry.id) !== snapshot.activeSessionKey &&
            `${entry.title ?? ''} ${entry.preview ?? ''}`.toLowerCase().includes(needle),
        )
        .slice(0, 3)
        .map((entry) => ({
          // The runtime travels in the id: the menu hands back only the item,
          // and the id is the one place to put what picking it needs to know.
          id: `session:${entry.runtime}:${entry.id}`,
          name: sessionLabel(entry),
          hint: entry.cwd.split('/').pop() ?? entry.cwd,
          badge: 'session',
        }))
      const skills = snapshot.skills
        .filter((skill) => skill.enabled && skill.name.toLowerCase().includes(needle))
        .slice(0, 4)
        .map((skill) => ({
          id: `skill:${skill.name}`,
          name: skill.name,
          hint: skill.description,
          badge: 'skill',
        }))
      return [
        ...skills,
        ...sessions,
        ...files.map((file) => ({
          id: file.path,
          name: file.relativePath.split('/').pop() ?? file.relativePath,
          hint: file.relativePath,
          pathStyle: true,
        })),
      ]
    }
    if (trigger.kind === 'choose' && trigger.command.kind.type === 'choose') {
      return trigger.command.kind.choices(snapshot).map((choice) => ({
        id: choice.id,
        name: choice.label,
        ...(choice.hint ? { hint: choice.hint } : {}),
        ...(choice.selected ? { selected: true } : {}),
      }))
    }
    return []
  }, [trigger, commands, files, snapshot])
}

const usePendingPlan = (key: ReturnType<typeof useSessionKey>, session: ReturnType<typeof useActiveSession>, planEdits: ReturnType<typeof useSnapshot>['planEdits']) =>
  useMemo(() => {
    if (!key) return { currentPlan: null, pendingPlanNote: null }
    const currentPlan = sessionPlan(session)
    return { currentPlan, pendingPlanNote: planEditNote(currentPlan ?? [], planEdits[key] ?? []) }
  }, [key, session, planEdits])

/** A send in flight; a draft's names the draft it was typed in. */
type SendHold = { readonly draft: number | null; start?: FirstStart | null }
// Folder selection can replace the composer before its send has settled.
// Every incarnation of the new-session draft shares one submission hold.
const draftSubmissions = new WeakMap<ReturnType<typeof useStore>, SendHold>()

/** How long ⌘ is held alone before the corner shows what ⌘↵ would do. */
const CHORD_PREVIEW_MS = 150

/** A turn still running this long after its Stop gets the button back, for a second try. */
const STOP_RETRY_MS = 10_000

export const Composer = ({ onChooseProject, openModelRef }: { onChooseProject: ProjectFolderChoice; openModelRef?: Ref<() => void> }) => {
  const store = useStore()
  const messagesHeld = useContext(RoomMessagesHeld)
  const snapshot = useSnapshot()
  const { goals, teams, workbench, windowWidth, health, draftHandoff, contributions, planEdits, workspace, activeRuntime, history, skills, recoverableDrafts } = snapshot
  const session = useActiveSession()
  const sessionPresent = Boolean(session)
  const key = useSessionKey()
  const pane = usePane()
  // The draft this composer's pane holds; a fresh one gets a new id.
  const draftId = draftIdOf(snapshot, pane?.paneId.split(':')[0])
  const draftStarting = key === null && snapshot.draftsStarting.has(draftId)
  const record = isRecordConversation(goals.values(), key)
  const focused = useIsFocusedPane()
  const mount = useMount()
  const isNoticeHost = mount?.area === 'main' && mainNoticeHost(workbench, windowWidth) === mount.id
  const textarea = useRef<HTMLTextAreaElement>(null)

  const { drafts, adopted } = useDrafts()
  const first = key ? snapshot.conversationLineages.get(key)?.segments[0] : null
  const draftKey = first ? sessionKey(first.runtime, first.sessionId) : key ?? newSessionDraftKey(snapshot)
  const [text, setText] = useState(() => drafts.live(draftKey)?.text ?? '')
  // Why the words in the box were not sent, or may have been: it is part of the draft, so it is there again wherever they are.
  const [refusal, setRefusal] = useState(() => drafts.live(draftKey)?.refusal ?? null)
  const [copyOffer, setCopyOffer] = useState<{ draft: Draft; run: () => void } | null>(null)
  const recalled = useRef<SentPrompt | null>(null)
  const [trigger, setTrigger] = useState<Trigger>({ kind: 'none' })
  const [attachments, setAttachments] = useState<Attachment[]>(() => [...(drafts.live(draftKey)?.attachments ?? [])])
  const [imageReloadWarning, setImageReloadWarning] = useState(
    () => drafts.live(draftKey)?.imagesWillBeLostOnReload === true,
  )
  /* Which conversation's draft `text` holds, and whether this composer is
     still drawn: words are only ever saved to — or put back into — the
     conversation they were typed for. Layout effects, not passive ones: a
     failed send's continuation is a microtask, and it must never find these
     still naming the conversation the composer has just left — which a
     passive effect, run after paint, would leave it a frame to do. Saving is
     declared before loading, so on a switch nothing is saved until the new
     conversation's own draft has been read in. */
  const draftOf = useRef(key)
  const storedUnder = useRef(draftKey)
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useLayoutEffect(() => {
    const imagesWillBeLostOnReload =
      imageReloadWarning || attachments.some((attachment) => attachment.kind === 'image')
    if (draftOf.current !== key || storedUnder.current !== draftKey || attachments.length || recalled.current?.text !== text) recalled.current = null
    if (draftOf.current === key && storedUnder.current === draftKey) {
      // The message is gone from the box, and what is typed next is another one.
      if (refusal && text === '' && attachments.length === 0) setRefusal(null)
      drafts.setLive(draftKey, { text, attachments, imagesWillBeLostOnReload, ...(refusal ? { refusal } : {}) })
    }
  }, [drafts, key, draftKey, text, attachments, imageReloadWarning, refusal])
  const show = (held: Draft | null): void => {
    setText(held?.text ?? '')
    setAttachments(held ? [...held.attachments] : [])
    setImageReloadWarning(held?.imagesWillBeLostOnReload === true)
    setRefusal(held?.refusal ?? null)
  }
  useLayoutEffect(() => {
    if (draftOf.current === key && storedUnder.current === draftKey) return
    let held = drafts.live(draftKey)
    // A deep link can reveal its lineage after the person starts typing.
    // Keep those new words in the box and make an existing saved draft recoverable.
    if (key && draftOf.current === key && storedUnder.current !== draftKey) {
      const provisional = drafts.live(storedUnder.current)
      if (provisional) {
        if (held) drafts.addRecoverable(key, { ...held, reason: 'saved', detail: 'Saved before this conversation reopened.' })
        drafts.setLive(storedUnder.current, { text: '', attachments: [] })
        drafts.setLive(draftKey, provisional)
        held = provisional
      }
    }
    draftOf.current = key
    storedUnder.current = draftKey
    setTrigger({ kind: 'none' })
    show(held)
    setCopyOffer(null)
  }, [drafts, key, draftKey])
  // Drawn before the desk said what was left here before a quit: an empty box takes it now.
  useLayoutEffect(() => {
    const held = adopted > 0 && text === '' && attachments.length === 0 ? drafts.live(draftKey) : null
    if (held) show(held)
  }, [adopted])
  const [preview, setPreview] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const triggerMenuId = useId()

  const busy = session ? isBusy(session) : false
  /* Stop outlives the turn when sub-agents it started are still working: the
     host says so on the session's own status, and only Stop follows it —
     sending, queueing and the placeholder still read the turn as over. */
  // A first message on its way is stopped by the same button, and comes back into the box.
  const stoppable = session ? isStoppable(session) : draftStarting
  const asked = snapshot.approvals.some(entry => entry.key === key)
  /* One stop at a time: from the press until the turn has actually stopped,
     Stop says it is stopping and takes no second press. And Stop appears in the
     exact place Send just was, so the second click of a double-click on Send
     — or a click that was already on its way — lands on it; the turn that
     click started is not the person's to lose. */
  // Held by conversation: one composer serves every conversation its pane
  // opens, and another conversation's Stop is not this one's.
  // Each press holds a ticket, so a late timer from an earlier stop cannot end
  // a later one.
  const [stoppingKeys, setStoppingKeys] = useState<ReadonlyMap<NonNullable<typeof key>, number>>(() => new Map())
  const stopping = key !== null && stoppingKeys.has(key)
  const stopTicket = useRef(0)
  const settled = useCallback((done: NonNullable<typeof key>, ticket?: number) => setStoppingKeys((current) => {
    if (!current.has(done) || (ticket !== undefined && current.get(done) !== ticket)) return current
    const next = new Map(current)
    next.delete(done)
    return next
  }), [])
  useEffect(() => { if (!stoppable && key !== null) settled(key) }, [key, stoppable, settled])
  // Stop and words added now are for the turn on the screen, never for one that took its place meanwhile.
  const turn = runningTurnId(session), stopTurn = stoppableTurnId(session)
  const stop = useCallback(() => {
    if (!key) store.stopStart(draftId)
    if (!key || stopping) return
    const ticket = ++stopTicket.current
    setStoppingKeys((current) => new Map(current).set(key, ticket))
    // A runtime may answer as soon as it has sent the cancel, well before the
    // turn ends, so the answer is not the end: Stopping lasts until the turn
    // is no longer stoppable (the effect above). A refusal ends it at once,
    // and a turn that ignores the cancel gets its Stop back for another try.
    void store.interrupt(key, stopTurn).then(
      (accepted) => {
        if (accepted === false) settled(key, ticket)
        else window.setTimeout(() => settled(key, ticket), STOP_RETRY_MS)
      },
      () => settled(key, ticket),
    )
  }, [draftId, key, settled, stopping, store, stopTurn])
  const stopPress = useStopPress(stoppable, stop, key)
  /* ⌘ held on its own, past a beat, shows what ⌘↵ or ⌘-click would do: Send
     turns into "Add to this turn". The beat keeps ⌘C and ⌘V from flashing
     the corner; any other key, letting go, or leaving the box ends it. */
  const [chord, setChord] = useState(false)
  const chordTimer = useRef<number | undefined>(undefined)
  const endChord = useCallback(() => {
    window.clearTimeout(chordTimer.current)
    chordTimer.current = undefined
    setChord(false)
  }, [])
  useEffect(() => endChord, [endChord])
  // Messages already waiting change what Enter means even when nothing is
  // running: they go first, so this one joins the back of the line rather
  // than starting a turn. Saying so beats a keystroke that appears to do
  // nothing because the queue is held.
  const queue = useQueue()
  // A message timed for later is not in this one's way: Enter goes past it.
  const ahead = queue?.messages.filter((message) => isDueQueued(message, Date.now())) ?? []
  const waiting = ahead.length
  // No session yet is not a locked composer: typing is how a session starts.
  // A folder is chosen when sending; it never blocks typing.
  const ready = health?.state === 'ready' || health?.state === 'idle'
  const canType = !record
  // A revealed key is not a conversation until its read succeeds. Keep the
  // draft editable, but never clear and submit it to a handle not yet open.
  const switchingAgent = key !== null && snapshot.switchingConversations.has(key)
  const awaitingConversation = key !== null && (!session || switchingAgent)
  // A hand-off chip rides on the draft only; it leaves with the first message.
  const handoff = session ? null : draftHandoff
  /* What may be offered *here* — this conversation, its agent, this project.
     Asked once and used twice: the same scope decides which providers the +
     menu lists and which conversation a chip is then resolved for, so the
     composer cannot offer something it would go on to ask the wrong question
     about. A contribution scoped to one project or one conversation used to be
     offered in every one of them (`lib/contributions.ts`). */
  const scope = useComposerScope(snapshot, key)
  // Context providers that asked to be chips (docs/extending.md).
  const chipProviders = useMemo(
    () =>
      contributionsHere(contributions, scope).filter(
        (entry): entry is Extract<typeof entry, { kind: 'context' }> => entry.kind === 'context' && !!entry.chip,
      ),
    [contributions, scope],
  )
  const offeredChips = useMemo(() => {
    const onTeam = key !== null && [...teams.values()].some(team => team.members.includes(key))
    return onTeam ? chipProviders : chipProviders.filter(provider => !provider.chip?.requiresTeam)
  }, [chipProviders, key, teams])
  const [refPrompt, setRefPrompt] = useState<{ id: string; target: string; fromPalette: boolean } | null>(null)
  const { runtime: scopeRuntime, sessionId: scopeSession, workspaceRoot: scopeRoot } = scope
  const place = snapshot.draftPlace
  const draftProject = key || place?.kind === 'chats' ? undefined
    : place?.kind === 'existing' ? place.path
    : place?.kind === 'worktree' ? place.root
    : draftHandoff?.cwd ?? scopeRoot
  const promptTarget = JSON.stringify([key, key ? null : draftId, scopeRuntime, draftProject])
  const activePrompt = refPrompt?.target === promptTarget ? offeredChips.find(provider => provider.id === refPrompt.id) : undefined
  useLayoutEffect(() => {
    setRefPrompt(current => current?.target === promptTarget ? current : null)
  }, [promptTarget])
  const picker = snapshot.draftContextPicker
  useLayoutEffect(() => {
    if (key || !focused || !picker || picker.draftId !== draftId) return
    const provider = offeredChips.find(entry => entry.id === picker.id && entry.chip?.suggests)
    if (provider) setRefPrompt({ id: provider.id, target: promptTarget, fromPalette: true })
    store.clearDraftContextPicker(draftId)
  }, [offeredChips, draftId, focused, key, picker, promptTarget, store])
  const promptProviderId = activePrompt?.id
  const suggestReferences = useCallback((query: string) => store.transport.request('context/suggest', {
    id: promptProviderId ?? '', query,
    ...(scopeRuntime ? { runtime: scopeRuntime } : {}),
    ...(scopeSession ? { sessionId: scopeSession } : {}),
    ...(draftProject ? { workspaceRoot: draftProject } : {}),
  }), [promptProviderId, scopeRuntime, scopeSession, draftProject, store])
  // Whether the agent this draft will go to can look at an image at all. The
  // pane's runtime for an open session, the chosen one for a draft — so an
  // agent switch on the draft re-evaluates the tiles already attached.
  const runtime = useRuntime()
  const acceptsImages = runtime.capabilities.imageInput
  // Whether this agent can take a message into a turn already running. Only
  // some can; the ones that cannot say so by refusing, so the shortcut is
  // offered by capability rather than tried and apologised for. A review is
  // a turn nobody can add to — Codex refuses ("cannot steer a review turn"),
  // and a refused steer has already emptied the box — so while one runs, a
  // message waits for it like any other. And only into a turn that is running:
  // the agent is busy before a turn begins and just after one ends, with
  // nothing there to add to.
  const canSteer = runtime.capabilities.steer && turn !== undefined && !reviewRunning(session)
  const countTurnActions = !!session && runtime.capabilities.steer
  const agentName = brandOf(runtime.name)
  const { picker: filePicker, attach: attachImages, dragging, onPaste: pasteImages, dragHandlers } = useImageAttachments({
    acceptsImages,
    agentName,
    update: setAttachments,
    onDropImages: () => { wake(); textarea.current?.focus() },
    emptyDropMessage: 'Only images can be dropped here. Use @ to mention a file.',
  })
  const images = useMemo(() => attachments.filter((entry) => entry.kind === 'image'), [attachments])
  const addContext = useCallback((provider: (typeof chipProviders)[number], ref?: string, name?: string) => {
    const trimmed = ref?.trim()
    setAttachments((current) => {
      const path = `context:${provider.id}:${trimmed ?? ''}`
      if (current.some((entry) => entry.path === path)) return current
      return [
        ...current,
        {
          id: nextAttachmentId(),
          name: name || (trimmed ? `${provider.label}: ${trimmed}` : provider.label),
          path,
          kind: 'context',
          contextId: provider.id,
          ...(trimmed ? { ref: trimmed } : {}),
        },
      ]
    })
  }, [])
  /** A pasted text that a provider recognises becomes its chip, not a line of text. */
  const chipForPaste = useCallback(
    (pasted: string): boolean => {
      const candidate = pasted.trim()
      if (!candidate || candidate.includes('\n')) return false
      for (const provider of offeredChips) {
        if (!provider.chip?.match) continue
        try {
          if (new RegExp(`^(?:${provider.chip.match})$`).test(candidate)) {
            addContext(provider, candidate)
            return true
          }
        } catch {
          // A provider's bad pattern is its own bug, not a reason to lose the paste.
        }
      }
      return false
    },
    [addContext, offeredChips],
  )
  /*
   * A chip whose provider goes away comes off the draft. A Team board chip
   * stays on the draft after the conversation leaves the Team so sending it
   * can explain why the board is unavailable.
   *
   * A provider can leave while a draft sits there: its plugin is switched off
   * in Settings, uninstalled, or has not come back after a restart — and one
   * scoped to a conversation is not offered in another. The chip left behind
   * can never resolve, so it refused *every* send with "That context provider
   * is no longer available", and the only way out was to notice the chip and
   * take it off by hand. It takes itself off now, and says so, which is the
   * same rule as not offering it in the first place applied a moment later.
   */
  useEffect(() => {
    const withdrawn = attachments.filter(
      (entry) =>
        entry.kind === 'context'
        && !chipProviders.some((provider) => String(provider.id) === entry.contextId),
    )
    if (withdrawn.length === 0) return
    setAttachments((current) => current.filter((entry) => !withdrawn.includes(entry)))
    for (const entry of withdrawn) {
      store.notice(
        'warning',
        `${entry.name} is no longer offered for this conversation, so it came off the message.`,
      )
    }
  }, [attachments, chipProviders, store])
  /**
   * A task reworded in the Tasks panel is something to send in its own right.
   * The note is the whole message then — the agent is being told to use the
   * person's wording, which needs no sentence around it — and without this the
   * only way to deliver a correction was to type filler beside it.
   */
  const { currentPlan, pendingPlanNote } = usePendingPlan(key, session, planEdits)
  // An agent whose account has no model to start on refuses every new
  // conversation; the draft says so and keeps its words rather than send
  // them into a refusal. The sentence is the runtime's own, naming it.
  const noModels = !session && !awaitingConversation ? runtime.modelsUnavailable : undefined
  const canSend =
    canType &&
    (Boolean(session) || ready) &&
    !awaitingConversation &&
    !noModels &&
    // A draft whose first message is still making its conversation holds the
    // next one: sent now, it would make a second conversation beside it.
    !draftStarting &&
    (text.trim().length > 0 || attachments.length > 0 || handoff !== null || pendingPlanNote !== null)
  // The chat's own folder: with two chats side by side the window shows the project of one of them.
  const root = session?.cwd || workspace?.path

  const rest = useComposerRest({
    // A file held over it opens it, and carried on past it leaves it as it was.
    may: key !== null && canType && !dragging, chat: key,
    // A plan somebody reworded goes with the next message: that is something in it too.
    holds: text.length > 0 || attachments.length > 0 || pendingPlanNote !== null || trigger.kind !== 'none' || preview !== null || activePrompt !== undefined,
  })
  const { resting, wake, sent } = rest
  // The model's list opens over the open box: its button is out of sight at rest.
  const pickModel = useRef<(() => void) | null>(null)
  useImperativeHandle(openModelRef, () => () => { wake(); pickModel.current?.() }, [wake])

  useLayoutEffect(() => {
    const element = textarea.current
    if (!element) return
    // One line at rest, which the stylesheet says (`ComposerShell` takes the height off).
    if (resting) return
    const measure = (): void => {
      element.style.height = '0px'
      // The room round the text is border, which `scrollHeight` leaves out. The ceiling is the stylesheet's.
      element.style.height = `${element.scrollHeight + element.offsetHeight - element.clientHeight}px`
    }
    measure()
    // Only a width change can invalidate the measurement; reacting to height
    // would feed the observer its own output.
    let lastWidth = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === lastWidth) return
      lastWidth = element.clientWidth
      measure()
      // A narrower box wraps into more lines. Whoever was writing at the end still sees the end.
      if (element.value && element.selectionStart === element.value.length) element.scrollTop = element.scrollHeight
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, resting])

  const files = useWorkspaceFiles(root, trigger.kind === 'file' ? trigger.query : null, activeRuntime, true)?.files ?? NO_FILES

  const commands = useComposerCommands(snapshot)

  const items = useComposerItems(snapshot, trigger, commands, files)

  useEffect(() => {
    setActive(0)
  }, [trigger.kind, items.length])

  // Pressing anything here, or typing, is going to need the agent.
  const reach = useCallback(() => { if (key) store.reachFor(key) }, [store, key])
  const onChange = useCallback((value: string) => {
    reach()
    recalled.current = null
    setText(value)
    setTrigger(detectTrigger(value))
  }, [reach])

  const runCommand = useCallback(
    (command: CommandDefinition) => {
      // Everything up to the trigger is kept, so `/model` in the middle of a
      // draft does not throw away what was already typed.
      const remainder = stripTrigger(text, 'command')
      if (command.kind.type === 'choose') {
        setText(remainder)
        setTrigger({ kind: 'choose', command })
        return
      }
      const argument = remainder.trim()
      setText('')
      sent()
      setTrigger({ kind: 'none' })
      void command.kind.run(store, argument, `/${command.name}${argument ? ` ${argument}` : ''}`)
      textarea.current?.focus()
    },
    [store, text],
  )

  const pick = useCallback(
    (item: TriggerItem) => {
      if (trigger.kind === 'command') {
        const command = commands.find((entry) => entry.name === item.id)
        if (command) runCommand(command)
        return
      }
      if (trigger.kind === 'file') {
        if (item.id.startsWith('session:')) {
          // `session:<runtime>:<id>` — split at the first colon only, because a
          // runtime id is a registry slug while a session id is whatever the
          // agent calls it, colons included.
          const rest = item.id.slice('session:'.length)
          const divider = rest.indexOf(':')
          if (divider < 0) return
          const runtime = rest.slice(0, divider) as RuntimeId
          const id = rest.slice(divider + 1)
          setAttachments((current) =>
            current.some((entry) => entry.path === id && entry.runtime === runtime)
              ? current
              : [
                  ...current,
                  { id: nextAttachmentId(), name: item.name, path: id, kind: 'session', runtime },
                ],
          )
          setText((current) => stripTrigger(current, 'file'))
          setTrigger({ kind: 'none' })
          textarea.current?.focus()
          return
        }
        if (item.id.startsWith('skill:')) {
          const name = item.id.slice('skill:'.length)
          const skill = skills.find((entry) => entry.name === name)
          setAttachments((current) =>
            current.some((entry) => entry.path === (skill?.path ?? name))
              ? current
              : [...current, { id: nextAttachmentId(), name, path: skill?.path ?? name, kind: 'skill' }],
          )
          setText((current) => stripTrigger(current, 'file'))
          setTrigger({ kind: 'none' })
          textarea.current?.focus()
          return
        }
        const file = files.find((entry) => entry.path === item.id)
        if (!file) return
        setAttachments((current) =>
          current.some((entry) => entry.path === file.path)
            ? current
            : [...current, workspaceFileAttachment(file)],
        )
        setText((current) => stripTrigger(current, 'file'))
        setTrigger({ kind: 'none' })
        textarea.current?.focus()
        return
      }
      if (trigger.kind === 'choose' && trigger.command.kind.type === 'choose') {
        void trigger.command.kind.pick(store, item.id)
        setTrigger({ kind: 'none' })
        textarea.current?.focus()
      }
    },
    [commands, files, runCommand, history, skills, store, trigger],
  )

  const recoverDraft = useCallback((draft: Draft, originKey: ReturnType<typeof sessionKey> | null, failure?: string) => {
    // The originating conversation owns the failed message, even across a remount.
    if (originKey) store.addRecoverableDraft(originKey, {
      text: draft.text,
      attachments: draft.attachments,
      detail: failure ?? 'Restore the refused message to the composer; your current draft stays available.',
      ...(failure ? { refusal: failure } : {}),
      reason: 'refused',
    })
    else store.addRecoverableDraft(draftKey, {
      text: draft.text,
      attachments: draft.attachments,
      detail: failure ?? 'This message failed before a conversation was created. Restore it to try again.',
      reason: 'refused',
    })
  }, [store, draftKey])

  const recoverableKey = key ?? draftKey
  const storedRecoverable = [
    ...(recoverableDrafts.get(recoverableKey) ?? []).map((item) => ({ key: recoverableKey, item })),
    ...(recoverableDrafts.get(UNSCOPED_RECOVERY_KEY) ?? [])
      .map((item) => ({ key: UNSCOPED_RECOVERY_KEY, item })),
  ]
  const restoreStoredDraft = useCallback((ownerKey: ReturnType<typeof sessionKey>, id: number) => {
    const restored = store.restoreRecoverableDraft(ownerKey, id, {
      key: key ?? draftKey,
      draft: { text, attachments, imagesWillBeLostOnReload: imageReloadWarning, ...(refusal ? { refusal } : {}) },
    })
    if (!restored) return
    recalled.current = null
    setText(restored.text)
    setAttachments(restored.attachments.map((attachment) => ({ ...attachment, id: nextAttachmentId() })))
    setImageReloadWarning(
      restored.imagesWillBeLostOnReload === true || restored.attachments.some((attachment) => attachment.kind === 'image'),
    )
    setRefusal(restored.refusal ?? null)
    setCopyOffer(null)
  }, [store, key, draftKey, text, attachments, imageReloadWarning, refusal])

  const deliver = useCallback(async (mode: 'auto' | 'now' = 'auto', hold: SendHold, release: () => void, sendAt?: number) => {
    // `/open src/a.ts` is a command with an argument, not a message that
    // happens to start with a slash — and that holds however the draft is
    // submitted. The send button must not deliver to the agent what the
    // Enter key would have run locally.
    const inline = typedCommand(text, commands)
    if (inline) {
      setText('')
      sent()
      setTrigger({ kind: 'none' })
      void inline.run(store, inline.argument, text.trim())
      return
    }

    if (!canSend) return
    if (images.length > 0 && !acceptsImages) {
      store.notice(
        'warning',
        `${agentName} does not accept images. Remove ${images.length === 1 ? 'the image' : 'them'} or pick a runtime that does.`,
      )
      return
    }

    // The press. What the chat starts with is taken down here, before anything below is waited for: the person may
    // be in another project, on another agent or on another model by the time the message is put together.
    const start = key ? null : store.pressStart?.(text.trim()) ?? null
    hold.start = start
    const ready = <T,>(work: () => Promise<T>): Promise<T> => start ? start.step(work) : work()

    const content: UserContent[] = []
    // A handed-off conversation travels as its packet, first, so the
    // instruction below reads against it.
    if (handoff) {
      const packet = await ready(() => store.handoffPacket(handoff))
      // Same rule as a context chip that will not resolve, and for a stronger
      // reason: a hand-off whose packet went missing starts the new agent on
      // an instruction that refers to work it has never heard of.
      if (!packet) {
        store.notice(
          'warning',
          `Nothing could be carried over from “${handoff.title}”. Open it and copy what matters, or remove the hand-off to send this on its own.`,
        )
        return
      }
      content.push(deskContextContent(packet))
    }
    // Referenced sessions are resolved to context: the runtime has no notion of
    // one thread pointing at another, so the summary has to travel as text.
    const referenced = attachments.filter((entry) => entry.kind === 'session')
    for (const reference of referenced) {
      if (!reference.runtime) {
        // Same rule as a context chip that will not resolve: a message quietly
        // missing what its chip promised misleads the agent, and guessing the
        // runtime here is how the wrong conversation gets summarised.
        store.notice('warning', `${reference.name}: no runtime recorded for this conversation.`)
        return
      }
      const summary = await ready(() => store.summariseSession(reference.path, reference.runtime!))
      if (summary) content.push(deskContextContent(summary))
    }

    // Context chips resolve through their plugin now, with the workspace the
    // message is about. A chip that *fails* stops the send: a message silently
    // missing the context it promised would mislead the agent. A provider with
    // nothing to add for this conversation has broken no promise, and is
    // handled below rather than treated as a failure.
    /* `key`, not `snapshot.activeSessionKey`: this composer belongs to a pane,
       and in a split or a room column the app's focused conversation is a
       different one — `activeSessionKey` even falls back to *another* pane's
       when this pane holds a draft. Everything else here (`steer`, `queue`,
       `interrupt`, `retirePlanEdits`) is addressed with `key`; a chip resolved
       against anything else describes a conversation the message is not going
       to. */
    for (const chip of attachments.filter((entry) => entry.kind === 'context')) {
      try {
        const resolved = await ready(() => store.transport.request('context/resolve', {
          id: chip.contextId ?? '',
          ...(chip.ref ? { ref: chip.ref } : {}),
          // The same scope the chip was offered under. Runtime and conversation
          // have to come from one place: `activeRuntime` is the app's idea of
          // which agent a *new* conversation would run as, and the focused pane
          // may hold a conversation belonging to a different one — pairing the
          // two asks about a conversation that does not exist.
          ...scope,
        }))
        // An image provider (a screenshot chip) resolves to a picture where
        // the agent takes one, and to its text alone — with the omission
        // named — where it does not.
        const dropped = resolved.image && !acceptsImages
        const note = dropped
          ? `${resolved.text}\n\n(A screenshot was taken, but ${agentName} does not accept images.)`.trim()
          : resolved.text
        if (note.trim().length === 0 && !resolved.image) {
          /* The provider is here, working, and has nothing for this
             conversation — a fresh draft has no test run of its own to report.
             That is not a broken promise, so the message goes without it; what
             it went without is named, because a chip that vanished silently is
             the other half of the same problem. */
          store.notice('info', `${chip.name} had nothing to add, so it was left off this message.`)
          continue
        }
        if (note.trim().length > 0) content.push(deskContextContent(wrapContext(resolved.label, note)))
        if (resolved.image && acceptsImages) {
          content.push({ type: 'image', url: resolved.image.dataUrl, name: resolved.image.name ?? resolved.label })
        }
      } catch (error) {
        if (error instanceof StartStopped) return
        store.notice('warning', `${chip.name}: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
    }

    // Blocks the desk composed for this message — the marks made on a page —
    // are already whole. They go in the same envelope a plugin's context
    // travels in, so the transcript folds them the same way.
    for (const note of attachments.filter((entry) => entry.kind === 'note')) {
      if (note.text && note.text.trim().length > 0) content.push(deskContextContent(note.text))
    }

    for (const attachment of attachments) {
      if (attachment.kind === 'session' || attachment.kind === 'context') continue
      if (attachment.kind === 'note') continue
      if (attachment.kind === 'skill') {
        content.push({ type: 'skill', name: attachment.name, path: attachment.path })
      } else content.push(fileOrImageContent(attachment))
    }
    // A task the person reworded travels with the next thing they say. No
    // runtime lets the desk set its plan, so this is the whole of how an edit
    // reaches the agent — and the edit retires itself once the agent's own
    // plan comes back carrying the new wording.
    const plan = currentPlan
    if (plan && key) {
      if (pendingPlanNote) content.push(deskContextContent(wrapContext(PLAN_EDIT_SOURCE, pendingPlanNote)))
      store.retirePlanEdits(plan, key)
    }
    if (text.trim().length > 0) content.push({ type: 'text', text: text.trim() })

    const draft = { text, attachments }
    // Opening a folder can replace this composer. Consume its stored draft
    // as well as its state, but leave any newer words in that slot alone.
    const live = drafts.live(draftKey)
    if (sameDraft(live, text, attachments)) {
      drafts.setLive(draftKey, { text: '', attachments: [] })
      if (mounted.current && draftOf.current === key && storedUnder.current === draftKey) {
        setText('')
        setAttachments([])
        sent()
        // The image went with the message: nothing is left to lose on reload.
        setImageReloadWarning(false)
        setRefusal(null)
        setCopyOffer(null)
        setTrigger({ kind: 'none' })
      }
    }
    // The message has left the box, and what is typed now is another one — to
    // a conversation that exists. A draft's first send is still making one (a
    // worktree, an agent), and a second send would make a second, so a draft
    // holds until the first is through.
    if (key) release()

    // ⌘↵ steers the running turn. Keep a failed steer in recovery so the person
    // decides when to bring it back, including when the host's reply was lost.
    if (sendAt === undefined && mode === 'now' && busy && canSteer) {
      let failure: string | undefined
      const accepted = await store.steer(content, key, (message) => { failure = message }, turn)
      if (!accepted) recoverDraft(draft, key, failure)
      return
    }
    // The host sends a queued message at once when idle or holds it while busy.
    let failure: string | undefined
    let continueInCopy: ((onSent?: () => void) => void) | undefined
    let startSaved = false
    // A first message can make its conversation and still be refused by it: that conversation is on screen, so it holds the words.
    let started: ReturnType<typeof sessionKey> | null = null
    const onRefusal: NonNullable<Parameters<typeof store.queue>[3]> = (message, copy) => {
      failure = message
      continueInCopy = copy
    }
    // A first message that comes back on its own says so only where this box is still free to take it.
    if (!key && start) start.returnsToBox = () => mounted.current && draftOf.current === null && storedUnder.current === draftKey && !drafts.live(draftKey)
    const delivered = key
      ? await store.queue(content, key, sendAt, onRefusal)
      : await store.queue(content, null, sendAt, onRefusal, () => { startSaved = true }, (made) => { started = made }, ...(start ? [start] : []))
    if (delivered || startSaved) return
    // Back into the box it was written in, or into the box of the chat it made: where this composer still shows that
    // one, and nothing newer has been typed there.
    // A chat refuses at once, before this composer has turned to it: it then finds the words there as it does.
    const owner = key ?? started, drawn = draftOf.current === owner
    const box = started && !drawn ? started : storedUnder.current
    const here = mounted.current && (drawn || (started !== null && draftOf.current === null)) && (started !== null || box === draftKey) && !drafts.live(box)
    if (here && (failure || (drawn && !owner))) {
      const refusal = failure && !key ? `${failure} ${MESSAGE_RETURNED}` : failure
      drafts.setLive(box, { ...draft, ...(refusal ? { refusal } : {}) })
      if (!drawn) return
      setText(draft.text)
      setAttachments([...draft.attachments])
      setRefusal(refusal ?? null)
      const copy = continueInCopy
      if (copy && owner) dismissToast(heldConversationNotice(owner))
      setCopyOffer(copy ? { draft, run: () => {
        setRefusal(null)
        setCopyOffer(null)
        copy(() => {
          if (!sameDraft(drafts.live(box), draft.text, draft.attachments)) return
          drafts.setLive(box, { text: '', attachments: [] })
          if (mounted.current && draftOf.current === owner && storedUnder.current === box) {
            setText('')
            setAttachments([])
            setImageReloadWarning(false)
            setTrigger({ kind: 'none' })
          }
        })
      } } : null)
    } else {
      recoverDraft(draft, owner, failure)
      if (owner && failure && continueInCopy) {
        store.resultNotice('error', failure, { label: 'Continue in a copy', run: continueInCopy }, undefined, heldConversationNotice(owner))
      }
    }
  }, [
    acceptsImages,
    agentName,
    attachments,
    busy,
    drafts,
    draftKey,
    canSend,
    canSteer,
    commands,
    handoff,
    images.length,
    key,
    recoverDraft,
    onChooseProject,
    scope,
    store,
    text,
    turn,
  ])

  /* Each message is sent once. What has to be read before a message goes — a
     hand-off packet, a conversation's summary, a context chip — is awaited
     before the box is cleared, so a second Enter in that window sent the same
     message twice, and on a draft with a new worktree armed, cut two. The
     hold ends when the box is cleared: what is typed after that is a new
     message, and a steer on ⌘Enter behind a queued one must still go — in a
     conversation that exists. A draft holds until its first send has made one
     — that draft, not the next: "New session" while it is still starting
     opens another draft, whose first message must go, not vanish. */
  const sending = useRef<SendHold | null>(null)
  const submit = useCallback(
    async (mode: 'auto' | 'now' = 'auto', sendAt?: number) => {
      const epoch = draftIdOf(store.getSnapshot(), pane?.paneId.split(':')[0])
      const holds = (hold: SendHold | null | undefined): boolean => Boolean(hold) && (hold!.draft === null || hold!.draft === epoch)
      if (holds(sending.current) || (key === null && holds(draftSubmissions.get(store)))) return
      const mine: SendHold = { draft: key === null ? epoch : null }
      sending.current = mine
      if (key === null) draftSubmissions.set(store, mine)
      const release = (): void => {
        if (sending.current === mine) sending.current = null
        if (draftSubmissions.get(store) === mine) draftSubmissions.delete(store)
      }
      try {
        // While Stopping, ⌘↵ and ⌘-click queue like a plain send: a message
        // added to the turn being cancelled would go down with it, after the
        // box had already let go of it.
        await deliver(stopping ? 'auto' : mode, mine, release, sendAt)
      } catch (error) {
        // Stopped while it was being put together: the box still has it.
        if (!(error instanceof StartStopped)) throw error
      } finally {
        if (mine.start) store.endStart(mine.start)
        release()
      }
    },
    [deliver, key, pane?.paneId, stopping, store],
  )

  const menuOpen = trigger.kind !== 'none'

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.key === 'Meta' || event.key === 'Control') && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing) {
        if (chordTimer.current === undefined) chordTimer.current = window.setTimeout(() => setChord(true), CHORD_PREVIEW_MS)
        return
      }
      endChord()
      // ⌥⌘↵ is the window's (expand or return a Side by side tile), not a
      // send and not a completion pick: left untouched here, before either
      // reads Enter, it reaches the shortcut runner.
      if (event.key === 'Enter' && event.altKey && (event.metaKey || event.ctrlKey)) return
      if (menuOpen && items.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActive((value) => cycle(value, 1, items.length))
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActive((value) => cycle(value, -1, items.length))
          return
        }
        if (event.key === 'Enter' || (event.key === 'Tab' && trigger.kind !== 'choose')) {
          const item = items[active]
          if (item) {
            event.preventDefault()
            pick(item)
            return
          }
        }
      }
      if (menuOpen && event.key === 'Escape') {
        event.preventDefault()
        setTrigger({ kind: 'none' })
        return
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (!menuOpen && canType && session && attachments.length === 0 && !event.nativeEvent.isComposing
          && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          const step = stepPromptHistory(session.turns, event.currentTarget, recalled.current, event.key)
          if (step) {
            event.preventDefault()
            recalled.current = step.prompt
            setText(step.prompt?.text ?? '')
          }
        }
        return
      }
      // Escape stops the running turn, the key the agents' own terminals
      // stop on, so a hand never has to leave the keyboard for the corner.
      // The draft stays where it is: stopping is not discarding.
      // In an expanded side-by-side tile, Escape is how a person leaves the
      // tile; it never also ends the run they were reading.
      // A composer a page now covers is not the one being typed in: its Escape
      // leaves the page, as it does everywhere else, rather than stopping a
      // turn nobody can see (a Review opened mid-turn ignored Escape).
      // A surface still open over the conversation — the find bar — takes the
      // key first: one Escape closes one thing, the one on screen.
      // And Escape stops a turn only. Work the agent left running after its
      // turn — a dev server, a watcher — is ended by Stop itself, never by a
      // key pressed while typing (an Escape meant for Find killed a preview).
      // Nor while a request waits for an answer here: that Escape is meant for
      // its card, which stands over this box, and it answers nothing there.
      if (event.key === 'Escape' && !event.nativeEvent.isComposing
        && !event.currentTarget.closest('[inert], [hidden], [data-hidden]')) {
        if (answerEscape()) {
          event.preventDefault()
          return
        }
        if (stoppable && !asked
          && !event.currentTarget.closest('[data-slot="side-by-side-tile"][data-expanded]')) {
          event.preventDefault()
          stop()
          return
        }
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault()
        // ⌘↵ / Ctrl+↵ adds to the running turn where the agent can take it;
        // plain ↵ queues. Inline commands (`/open src/a.ts`) are intercepted
        // inside submit, so the keys and the buttons behave identically.
        void submit(event.metaKey || event.ctrlKey ? 'now' : 'auto')
      }
    },
    [active, attachments.length, asked, canType, endChord, items, key, menuOpen, pick, session, stop, submit, trigger.kind, stoppable],
  )

  // A review action elsewhere — "revise this file" in the changes panel, or
  // "edit" on a queued message — hands the focused composer a draft to finish.
  useEffect(() => {
    if (!focused) return
    const onRecoverable = (event: Event): void => {
      const detail = (event as CustomEvent<RecoverableDetail>).detail
      if (!detail || typeof detail.text !== 'string') return
      const draft: Draft = {
        text: detail.text,
        attachments: (detail.attachments ?? []).map((attachment) => ({
          ...attachment,
          id: nextAttachmentId(),
        })),
      }
      if (key) store.addRecoverableDraft(key, {
        text: draft.text,
        attachments: draft.attachments,
        detail: `Could not save the queued message: ${detail.reason} Your edited text is available to restore.`,
      })
    }
    const onCompose = (event: Event): void => {
      const raw = (event as CustomEvent<string | ComposeDetail>).detail
      const detail = typeof raw === 'string' ? { text: raw, replace: false } : raw
      if (!detail || typeof detail.text !== 'string') return
      if (detail.paneId !== undefined && detail.paneId !== pane?.paneId) return
      if (detail.sessionKey !== undefined && detail.sessionKey !== key) return
      // A conversation's composer still drawn while its pane turns into a
      // new draft must not take the draft's words: its switch to the draft
      // would then clear them.
      if (detail.newDraft === true && key !== null) return
      // The receipt, first: a sender retrying each frame stops the moment
      // this composer says it has the message.
      detail.onReceived?.()
      if (detail.newDraft === true) {
        // The whole draft, at once: chips left from before must not ride
        // along with words they were never attached to.
        setText(detail.text)
        setAttachments((detail.attachments ?? []).map((entry) => ({ id: nextAttachmentId(), ...entry })))
        setImageReloadWarning(false)
        textarea.current?.focus()
        return
      }
      // An empty detail is only a request for focus — a new draft pane
      // handing over the keyboard — and must not disturb a typed draft.
      // "Edit" on a sent message replaces the draft: that message is the draft.
      if (detail.text.length > 0) {
        recalled.current = null
        setText((current) =>
          detail.replace ? detail.text : detail.block ? joinBlock(current, detail.text)
            : current.length === 0 ? detail.text : `${current}\n${detail.text}`,
        )
        // Only reachable from a selection in the transcript, so the box is not mid-composition.
        if (detail.block) requestAnimationFrame(() => {
          const field = textarea.current
          if (!field) return
          field.setSelectionRange(field.value.length, field.value.length)
          field.scrollTop = field.scrollHeight
        })
      }
      // A message taken back out of the queue brings its chips with it;
      // otherwise editing one would silently drop what it carried.
      if (detail.attachments && detail.attachments.length > 0) {
        setAttachments((current) => {
          const existing = new Set(current.map((entry) => entry.path))
          const added = detail.attachments!
            .filter((entry) => !existing.has(entry.path))
            .map((entry) => ({ id: nextAttachmentId(), ...entry }))
          return [...current, ...added]
        })
      }
      textarea.current?.focus()
    }
    window.addEventListener('harnessdesk:recoverable-draft', onRecoverable)
    window.addEventListener('harnessdesk:compose', onCompose)
    return () => {
      window.removeEventListener('harnessdesk:compose', onCompose)
      window.removeEventListener('harnessdesk:recoverable-draft', onRecoverable)
    }
  }, [focused, key, pane?.paneId, store])

  // A message calls off the merge that waits here, so the box says so before one is written. Not as a hint behind a dash:
  // at rest and in a narrow box those are left out (`restingWords`).
  const mergeWaits = key !== null && snapshot.merges?.get(key)?.phase === 'waiting'
  const placeholder = useMemo(() => {
    if (record) return RECORD_REASON
    if (switchingAgent) return 'Switching agent. You can keep typing.'
    if (awaitingConversation) return 'Opening the conversation — you can keep typing'
    if (!sessionPresent && draftStarting) return 'Starting the session — you can keep typing'
    if (!sessionPresent) return 'Describe a task to start a session — / for commands, @ for files'
    if (busy && stopping) return 'Type the next message — it is sent once this turn has stopped'
    if (mergeWaits) return 'A message now calls off the merge'
    if (busy) {
      return canSteer
        ? 'Type the next message — ↵ queues it, ⌘↵ adds it to this turn'
        : 'Type the next message — it is sent when this turn ends'
    }
    if (waiting > 0) {
      return `Adds to the ${waiting} message${waiting === 1 ? '' : 's'} already waiting`
    }
    return 'Type a reply — / for commands, @ for files'
  }, [record, busy, canSteer, awaitingConversation, switchingAgent, session, stopping, waiting, draftStarting, mergeWaits])

  const prompt = useComposerPrompt(textarea, placeholder, resting)

  // ⌘ held over a message the running turn can take: the corner previews it.
  const steering = chord && busy && canSteer && canSend && !stopping
  /* The pointer's own way to add a message to the running turn. ⌘↵ and the
     ⌘-held coin were the only ones, so a person on the mouse queued first and
     found Send now only afterwards, on the queued row (priya-05). Offered
     only while the turn can take what is typed, and not while ⌘ already
     turns the coin itself into it. */
  const offerSteer = busy && canSteer && canSend && !stopping && !steering
  // Whether pressing send delivers now or hands the message to the queue.
  // A running turn is the usual reason; a queue held behind a stopped turn
  // is the other, and both put this message behind something.
  const deferred = busy || waiting > 0
  // Said on the button, since the placeholder is gone with the first letter. A
  // held queue stays held by a send from here, so that is said with it: this
  // press lets nothing go, the row's Send now does.
  const behind = `Queue after ${waiting} waiting`
  const queueHeld = queue?.status === 'paused' || ahead.some((message) => message.held)
  // Drafts keep their typing prompt. Runtime readiness earns a short fact
  // on the toolbar, with the full reason and remediation on Send.
  const draftReadiness = !session && !awaitingConversation
    ? health?.state === 'unavailable' ? unavailableReadiness(health)
      : health?.state === 'starting' ? 'starting' : null
    : null
  const readinessTitle = draftReadiness && health?.state === 'unavailable'
    ? plainWords([health.message, health.remediation].filter(Boolean).join(' '))
    : draftReadiness === 'starting' ? 'Waiting for the runtime to start' : undefined
  // And on the buttons, once the first letter has taken the placeholder away.
  const orMerge = (said: string): string => mergeWaits ? `${said.replace(/\.$/, '')}. Calls off the merge.` : said
  const sendTitle = readinessTitle ?? noModels ?? (awaitingConversation
    ? switchingAgent ? 'Waiting for the agent switch to finish' : 'Waiting for the conversation to open'
    : !canSend
      ? undefined
      : busy
        ? canSteer
          ? orMerge('Queue for after this turn. ⌘↵ adds it to this turn.')
          : orMerge('Queue for after this turn')
        : waiting > 0
          ? orMerge(queueHeld ? `${behind}. It waits until you press Send now.` : behind)
          : mergeWaits ? orMerge('Send') : undefined)

  const menuTitle =
    trigger.kind === 'choose' && trigger.command.kind.type === 'choose'
      ? trigger.command.kind.title
      : trigger.kind === 'command'
        ? 'Commands'
        : undefined

  return (
    <ConversationComposerFrame before={<>
      <Slot name="composer.row" />
      {/* What stops a turn here, and what an Agent in this conversation is
          waiting on you to decide — on the composer it is about, never over
          another pane. */}
      <ComposerNoticeStack>
        <NoticeStripOutlet host={isNoticeHost} area="main" hostId={`composer:${mount?.id ?? 'unmounted'}`} />
        <ComposerNotices />
        {session && key && <LeadChatNotice runtime={session.runtime} sessionId={session.id} />}
        {session && key && <CarryOnNotice runtime={session.runtime} sessionId={session.id} />}
        {session && key && <MergeBackNotice key={key} sessionKey={key} />}
        {session && key && <SubagentStrip />}
        {!key && <PromptLinkMarker text={text} />}
        {noModels && <ComposerNotice message={{
          id: 'composer-no-models',
          tone: 'warning',
          title: noModels,
          action: { label: 'Open Settings', onSelect: () => store.askSettings('runtimes', String(runtime.id)) },
        }} />}
        {refusal && <ComposerNotice message={{
          id: 'composer-send-refused',
          tone: 'warning',
          title: 'Message not sent.',
          body: refusal,
          ...(copyOffer && sameDraft(copyOffer.draft, text, attachments)
            ? { action: { label: 'Continue in a copy', onSelect: copyOffer.run } } : {}),
        }} onDismiss={() => setRefusal(null)} />}
        {storedRecoverable.map(({ key: ownerKey, item }) => (
          <ComposerNotice
            key={`stored-${ownerKey}-${item.id}`}
            message={{
              id: `composer-stored-recoverable-draft-${item.id}`,
              tone: 'warning',
              // Words that were only set aside were never sent, so nothing about them failed.
              title: item.reason === 'edit' ? 'Edit not saved.' : item.reason === 'saved' && !item.refusal ? 'Draft kept.' : 'Message not sent.',
              body: item.detail,
              action: { label: 'Restore', onSelect: () => restoreStoredDraft(ownerKey, item.id) },
            }}
          />
        ))}
        {/* An image waiting in the box goes with the next message; it is the
            restart in between that loses it. "Not saved for reload" left a
            reader unsure whether the agent would miss it now (UX round 12-15).
            Once a restart has lost it, the old sentence is the true one. */}
        {(imageReloadWarning || attachments.some((attachment) => attachment.kind === 'image')) && (
          <ComposerNotice
            message={attachments.some((attachment) => attachment.kind === 'image') ? {
              id: 'composer-image-reload-warning',
              tone: 'warning',
              title: 'Image goes with your next message.',
              body: 'Not kept if the app restarts before you send.',
            } : {
              id: 'composer-image-reload-warning',
              tone: 'warning',
              title: 'Image not saved for reload.',
              body: 'Attach it again after reopening HarnessDesk.',
            }}
          />
        )}
      </ComposerNoticeStack>
      </>} shell={{
        ...(dragging ? { 'data-dropping': '' } : {}),
        ...dragHandlers,
        onPointerDownCapture: reach,
        ...rest.shell,
        facts: <ComposerRestFacts held={messagesHeld} />, carries: String(messagesHeld),
      }} after={<>
      <ImageAttachmentPreview images={images} index={preview} onClose={() => setPreview(null)} />
      {activePrompt && (activePrompt.chip?.suggests
        ? <ContextReferencePicker
            key={`${activePrompt.id}:${promptTarget}`}
            label={activePrompt.label}
            placeholder={activePrompt.chip.prompt ?? 'Search or enter a reference'}
            {...(activePrompt.chip.icon === 'issue' ? { emptyLabel: 'No open issues or pull requests.' } : {})}
            suggest={suggestReferences}
            onClose={() => setRefPrompt(null)}
            returnFocus={() => textarea.current}
            onPick={(ref, title) => {
              addContext(activePrompt, ref, title)
              if (title && refPrompt?.fromPalette) {
                const message = /\/pull\/\d+$/.test(ref) ? 'Review this pull request.'
                  : /\/issues\/\d+$/.test(ref) ? 'Work on this issue.' : ''
                // The title leads: a conversation and its worktree are named from the first words sent.
                if (message) setText(words => words.trim() ? words : `${title.replace(/\s+/g, ' ').trim()}\n\n${message}`)
              }
              setRefPrompt(null)
            }}
          />
        : <RefPrompt
            label={activePrompt.label}
            placeholder={activePrompt.chip?.prompt ?? ''}
            hint={activePrompt.chip?.description}
            onCancel={() => setRefPrompt(null)}
            onConfirm={ref => {
              addContext(activePrompt, ref)
              setRefPrompt(null)
              textarea.current?.focus()
            }}
          />)}
      </>}>
        {dragging && <ImageAttachmentDropHint acceptsImages={acceptsImages} agentName={agentName} />}
        {menuOpen && (
          <TriggerMenu
            listId={triggerMenuId}
            {...(menuTitle ? { title: menuTitle } : {})}
            items={items}
            activeIndex={active}
            onHover={setActive}
            onPick={pick}
            emptyLabel={trigger.kind === 'file' ? 'No files match' : 'No commands match'}
          />
        )}

        <ImageAttachmentTiles
          images={images}
          acceptsImages={acceptsImages}
          agentName={agentName}
          onPreview={setPreview}
          onRemove={id => setAttachments(current => current.filter(entry => entry.id !== id))}
        />

        {(attachments.length > images.length || handoff) && (
          <ComposerChips>
            {handoff && (
              <ComposerChip
                title={`${CARRY_LABEL[handoff.carry]} of “${handoff.title}” will be sent first. Click to read the original — the hand-off waits for the next new conversation.`}
                removeLabel="Remove the hand-off"
                onRemove={() => store.clearDraftHandoff()}
              >
                <Button
                  type="button"
                  variant="link" size="content" className={styles.chipLink}
                  onClick={() => void store.openSession(handoff.sessionId, { runtime: handoff.runtime })}
                >
                  <HandoffIcon size={12} />
                  <span className={styles.chipText}>
                    From {brandOf(handoff.agentName)} — {handoff.title}
                  </span>
                  <Text role="meta">{CARRY_LABEL[handoff.carry]}</Text>
                </Button>
              </ComposerChip>
            )}
            {attachments.filter((entry) => entry.kind !== 'image').map((attachment) => {
              const remove = () => setAttachments((current) => current.filter((entry) => entry.id !== attachment.id))
              if (attachment.kind === 'note') {
                const body = noteBody(attachment.text ?? '')
                return <ComposerNoteChip key={attachment.id} label={attachment.name}
                  text={body} preview={notePreview(body)} onRemove={remove} />
              }
              return (
                <ComposerChip
                  key={attachment.id}
                  tone="brand"
                  removeLabel={`Remove ${attachment.name}`}
                  onRemove={remove}
                  title={attachment.kind === 'context' ? 'Resolved by its plugin when you send.' : attachment.path}
                >
                  {attachment.kind === 'context' ? (
                    <PaperclipIcon size={12} />
                  ) : attachment.kind === 'skill' ? (
                    <SparkIcon size={12} />
                  ) : (
                    <FileIcon size={12} />
                  )}
                  <span className={styles.chipText}>{attachment.name}</span>
                </ComposerChip>
              )
            })}
          </ComposerChips>
        )}

        {messagesHeld && <ComposerChips><HoldingMessagesChip /></ComposerChips>}

        <ComposerText
          ref={textarea}
          data-chat={key ?? undefined}
          value={text}
          rows={1}
          placeholder={prompt}
          aria-label={placeholder}
          aria-autocomplete={menuOpen ? 'list' : undefined}
          aria-controls={menuOpen ? triggerMenuId : undefined}
          aria-activedescendant={menuOpen && items[active] ? triggerOptionId(triggerMenuId, active) : undefined}
          title={canType && session?.turns.length && !text && !attachments.length ? 'Press ↑ to recall a message you sent in this conversation.' : undefined}
          disabled={!canType}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onKeyUp={(event) => { if (event.key === 'Meta' || event.key === 'Control') endChord() }}
          onBlur={endChord}
          onPaste={(event) => {
            // A screenshot on the clipboard, or image files copied from the
            // file browser, become tiles; text that a chip provider knows
            // becomes its chip; everything else is a paste.
            if (pasteImages(event)) return
            if (chipForPaste(event.clipboardData.getData('text/plain'))) event.preventDefault()
          }}
          autoFocus={!session && focused}
          spellCheck
        />

        <ComposerTools data-composer-layout={session ? 'live' : 'draft'}>
          <ImageAttachmentPicker picker={filePicker} attach={attachImages} />
          <ComposerTrack name="add">
          <Popover title="Add" fullWidth drop="up" align="left" icons="all" label={<PlusIcon size={14} />}>
            {close => <Menu close={close}>
              <MenuItem icon={<ImageIcon size={16} />} label="Attach images…" title="Or paste, or drop them here." disabled={acceptsImages ? false : `${runtime.presentation.name} does not accept images.`} onSelect={() => filePicker.current?.click()} />
              <MenuItem icon={<AtIcon size={16} />} label="Add a file" shortcut="@" onSelect={() => { onChange(text.length > 0 && !text.endsWith(' ') ? `${text} @` : `${text}@`); textarea.current?.focus() }} />
              <MenuItem icon={<SlashIcon size={16} />} label="Slash commands" shortcut="/" onSelect={() => { onChange('/'); textarea.current?.focus() }} />
              {offeredChips.length > 0 && <>
                <MenuLabel>Add context</MenuLabel>
                {offeredChips.map(provider => <MenuItem key={provider.id} icon={contextChipIcon(provider.chip?.icon, provider.form)} label={`${provider.label}${(provider.chip?.prompt || provider.chip?.suggests) ? '…' : ''}`} title={provider.chip?.description} onSelect={() => { if (provider.chip?.prompt || provider.chip?.suggests) setRefPrompt({ id: provider.id, target: promptTarget, fromPalette: false }); else addContext(provider) }} />)}
                <MenuLabel>Project</MenuLabel>
              </>}
              <MenuItem icon={<FolderOpenIcon size={16} />} label="Change project folder…" onSelect={() => chooseProjectForDraft(store, onChooseProject)} />
            </Menu>}
          </Popover>
          </ComposerTrack>
          {/* Where it runs, first: the one decision here that cannot be
              changed once the message has gone. Drafts only. */}
          <PlaceControl onChooseProject={onChooseProject} />
          <AgentControl />
          <PermissionControl />
          <ModeControl />
          <ComposerTrack name="extension" contentSized={Boolean(draftReadiness)}>
            <Slot name="composer.action" />
            {draftReadiness && (draftReadiness !== 'starting' ? (
              <Button type="button" variant="ghost" size="content" title={readinessTitle} aria-label="Open runtime Settings"
                onClick={() => store.askSettings('runtimes', String(runtime.id))}>
                <Chip state={draftReadiness}>{READINESS_LABEL[draftReadiness]}</Chip>
              </Button>
            ) : <Chip state={draftReadiness}>{READINESS_LABEL[draftReadiness]}</Chip>)}
          </ComposerTrack>
          <ComposerGap />
          <MoreControl />
          <ContextUsage />
          <ModelControl openRef={pickModel} />
          {/* Send and Stop share the trailing edge. Actions for the draft
              grow into the toolbar gap, with folds already counting their
              width. ComposerTools holds the corner under the pointer so
              a departing action cannot expose the model picker. */}
          <ComposerTrack name="send" countTurnActions={countTurnActions}>
          {/* A wrapped Team's conversation draws its refused send only while
              nothing is running: beside a running turn a dead coin would sit
              next to the Stop that works, and the placeholder already says
              why nothing can be sent. Two coins widen the corner
              (`ComposerTrack`), with Stop outboard. */}
          {/* Send later times the message rather than sending it: the host
              holds it in this conversation's queue until then. Offered for a
              conversation that exists, with something to send. */}
          {/* A draft that is one of the app's own commands runs here and
              now, so there is nothing to time. */}
          {key && canSend && !record && !steering && !typedCommand(text, commands) && (
            <span data-composer-later><SendLater onSchedule={(sendAt) => void submit('auto', sendAt)} /></span>
          )}
          {offerSteer && (
            <Tooltip>
              <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" data-composer-steer aria-label="Add to this turn"
                title={orMerge('Add to this turn (⌘↵)')} onClick={() => void submit('now')}>
                <AddToTurnIcon />
                <span data-slot="composer-steer-label">Add to this turn</span>
              </Button>} />
              <TooltipContent>{orMerge('Add to this turn · ⌘↵')}</TooltipContent>
            </Tooltip>
          )}
          {(!stoppable || canSend) && (
            <Tooltip disabled={!(deferred || mergeWaits) || !canSend}>
              <TooltipTrigger data-slot="composer-send" render={<ComposerSend
                type="button"
                data-when={!canSend ? 'nothing' : steering ? 'steer' : deferred ? 'later' : 'now'}
                disabled={!canSend}
                onClick={(event) => {
                  void submit(steering || event.metaKey || event.ctrlKey ? 'now' : 'auto')
                  // Pressed with the pointer it had taken the keyboard, and the next letters went nowhere.
                  textarea.current?.focus({ preventScroll: true })
                }}
                aria-label={steering ? 'Add to this turn' : busy ? 'Queue for after this turn' : deferred ? behind : 'Send'}
                {...(record ? { title: RECORD_REASON } : steering ? { title: orMerge('Add to this turn') } : sendTitle ? { title: sendTitle } : {})}
              >
                {steering ? <AddToTurnIcon size={15} /> : <SendIcon size={15} />}
              </ComposerSend>} />
              <TooltipContent>{orMerge(steering ? 'Add to this turn' : busy ? 'Queue for after this turn · ↵' : waiting > 0 ? `${behind} · ↵` : 'Send · ↵')}</TooltipContent>
            </Tooltip>
          )}
          {/* Stopping is not new work. A turn can still be running in a
              wrapped Team's conversation, and the host leaves
              `turn/interrupt` open for it, so Stop stays enabled whenever a
              turn is running; only what would add to the conversation is
              turned off — and it is not drawn beside Stop. Sub-agents
              still working after the turn ended are stopped the same way. */}
          {stoppable && (
            <ComposerSend
              type="button"
              disabled={stopping}
              {...stopPress}
              aria-label={stopping ? 'Stopping' : 'Stop'}
              title={stopping ? 'Stopping…' : !key ? 'Stop, and keep the message here (Esc)' : busy ? 'Stop this turn (Esc)' : 'Stop the sub-agents still working (Esc)'}
            >
              <StopIcon size={12} />
            </ComposerSend>
          )}
          </ComposerTrack>
        </ComposerTools>
    </ConversationComposerFrame>
  )
}

/** The one question a context chip may need: which one. */
const RefPrompt = ({
  label,
  placeholder,
  hint,
  onCancel,
  onConfirm,
}: {
  label: string
  placeholder: string
  hint?: string | undefined
  onCancel: () => void
  onConfirm: (ref: string) => void
}) => {
  const [value, setValue] = useState('')
  return (
    <Dialog
      title={label}
      icon={<PaperclipIcon size={16} />}
      onClose={onCancel}
      footer={
        <>
          <Button variant="default" disabled={!value.trim()} onClick={() => onConfirm(value)}>
            Attach
          </Button>
          <Button variant="secondary" onClick={onCancel}>Don&rsquo;t attach</Button>
        </>
      }
      footerAside="⏎ to attach"
    >
      {hint && <p>{hint}</p>}
      <Input
        autoFocus
        placeholder={placeholder}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && value.trim()) onConfirm(value)
        }}
      />
    </Dialog>
  )
}
