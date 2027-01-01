import { readPluginFlow, providerChanged, seatChoices, withSeats, type RunSeats } from '../lib/plugin-flow'
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { DEFAULT_FLOW_BUDGET, runtimeId } from '@harnessdesk/protocol'
import type { AgentEntry, AgentEntrySelection, FlowEntry, FlowExecution, FlowPolicy, FlowSeat, GoalView, SeatPlan, StartContext, WorkspaceFolderBinding } from '@harnessdesk/protocol'

import { ActionError, Banner, Button, CheckRow, Chip, Dialog, DisclosureChevron, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Field, Fieldset, FlowCard, FlowCardGrid, FormStack, Input, Note, Row, Rows, SectionHead, Search, SelectedFlow, SubRows, Text, Textarea } from '../design'
import { folderName } from '../lib/projects'
import { usePlaceName } from '../lib/session-branches'
import { ANSWER_FIRST, firstUseDefaults, pickerSections, quickFlowChoices, readShapeStarts, recordShapeStart, refusalAtSeat, roleCeiling, shapeSummary, sharedAttemptRuntime, startingModel, varySharedAttempts } from '../lib/team-start'
import { agentName, firstReason, fixWords, inForce, matchesAgentDefinition, passedOver, reasonWords, refusalOf, seatGap, seatNeeds, seatTaken } from '../lib/agents'
import styles from './FrontDoor.module.css'
import { shortSha } from '../lib/evidence'
import { boundInputValues } from '../lib/shapes'
import { workspaceFolderAt } from '../lib/chats'
import { projectNeedsOpening } from '../lib/workspace-recovery'
import { absentFolder, folderWayBack, takeFolderWayBack, type AbsentFolder } from '../lib/folder-whereabouts'
import { useSnapshot, useStore } from '../state/context'
import { draftsOf, newTeamDraftKey } from '../state/drafts'
import type { AppStore } from '../state/store'
import { automaticOf, FlowPreviewReport, FlowStart, IndependentAnswers, previewAgentName, TeamPlanPending, TeamSeatControls, type AutomaticSeat, type IndependentAsk, type SeatMemories } from './FlowStart'
import { TriggerCreate } from './TriggerCreate'
import { CaretIcon } from './Icons'

/**
 * Every New Team door fills this same form: task, Flow, agents and Done when.
 * A Flow's populated dry run authorizes Start Team; Just a Team retains its
 * partial-create recovery without replacing the dialog or losing the task.
 *
 * The dry run itself is store state (`snapshot.frontDoor.preview`), not a
 * value this component keeps: `AppStore.previewFrontDoor` owns the one live
 * generation, so a reply for a shape or a variable this dialog has already
 * moved past can never land here and light Start on a stale token.
 */
export interface FrontDoorProps {
  readonly context: StartContext
  readonly goal?: { readonly id: string; readonly revision: number }
  /** Preselects one catalogue entry — a context action that already knows which shape it means. */
  readonly initial?: { readonly id: string; readonly origin?: FlowEntry['origin']; readonly provider?: FlowEntry['provider']; readonly pluginSource?: import('@harnessdesk/protocol').PluginFlowSource }
  /** Prefills the board-only Team without borrowing a legal Flow file id. */
  readonly initialPlain?: boolean
  readonly initialTask?: string
  /** A conversation handoff opens the built-in read-only Review against a committed target. */
  readonly conversationReview?: { readonly author: string; readonly title: string; readonly folder?: WorkspaceFolderBinding; readonly localFiles: number }
  /** The current editor bytes, including a Flow that has not been saved. */
  readonly initialSource?: string
  readonly initialDone?: string
  readonly onTaskChange?: (value: string) => void
  readonly onDoneChange?: (value: string) => void
  readonly projectProblem?: string
  /** A parent can suspend starting while its project is rechecked, retaining this draft. */
  readonly startBlocked?: string | null
  readonly onProjectOpened?: () => void
  /** Open the project again without leaving the page: for a host the form closes with, such as Flows. */
  readonly reopenInPlace?: boolean
  /** The projects this Team may start on, for a caller not tied to one: the project beside the title becomes a menu of them. */
  readonly projects?: { readonly roots: readonly string[]; readonly choose: (root: string) => void }
  /** Closing puts the command this was opened from back in the message box, so New session takes no words along. */
  readonly commandReturns?: boolean
  readonly onClose: () => void
  readonly onStarted: (execution: FlowExecution) => void
}

/**
 * What a Team's sentence may hold, which the host enforces: the sentence names the Team everywhere, and with Done when
 * left empty it is the task. Words over it are counted rather than only refused.
 */
const SENTENCE_LIMIT = 2000
const overLimit = (text: string): string | null => {
  const over = text.trim().length - SENTENCE_LIMIT
  return over > 0 ? `${over.toLocaleString('en-US')} ${over === 1 ? 'character' : 'characters'} over the 2,000 limit` : null
}

type Chosen = { readonly kind: 'saved' | 'draft'; readonly id: string; readonly origin: FlowEntry['origin']; readonly name: string }
type PlainAgentChoice = { readonly name: string; readonly project: string; readonly expected: AgentEntrySelection; readonly seat?: FlowSeat; readonly changed?: true }
const EMPTY_ROSTER: ReadonlyMap<string, AgentEntry> = new Map()
/* Each project's check command as the host's first dry run last reported it, so a plan drawn before this
   open's dry run answers can already show the check step the form will hold. */
const knownCheckCommands = new Map<string, string | null>()

type ShapeDrafts = Map<string, { source: string; vars: Readonly<Record<string, string>>; template: FlowPolicy | null; seats?: RunSeats }>
/**
 * What a New Team closed without starting held for its project: the task, Done when, and each shape's edits, kept
 * in the window's store. Reopened for that project, the dialog comes back as it was. Closing it once erased the task
 * the person had written, by Escape, Cancel or the X alike (UX round 12-15); a start clears it.
 */
type KeptDraft = { readonly task: string; readonly sentence: string; readonly drafts: ShapeDrafts; readonly wrote: boolean }
/** Why an Agent could not be seated, by the names on screen: the host's own sentence quotes the seat as its file writes it. */
const seatFailure = (agent: string, error: unknown): string => {
  const refused = refusalOf(error)?.find(one => one.reason)
  if (!refused?.reason) return error instanceof Error ? error.message : String(error)
  const why = reasonWords(refused.reason, refused.runtimeName).replace(/[.!?]$/, '')
  return `${agent} was not added: ${why}.${refused.fix?.kind === 'install' || refused.fix?.kind === 'signIn' ? ` ${fixWords(refused.fix, refused.runtimeName)} in Settings › Runtimes.` : ''}`
}

// A stand-in store (the preview's, a test's) may answer with something else: it keeps nothing.
const keptDraftsOf = (store: { readonly keptTeamDrafts?: Map<string, unknown> }) => store.keptTeamDrafts instanceof Map ? store.keptTeamDrafts as Map<string, KeptDraft> : undefined

/** The words are the desk's to keep as well, over a quit; each shape's edits stay in the window. */
const keepDraft = (store: AppStore, root: string, draft: KeptDraft | null): void => {
  if (draft) keptDraftsOf(store)?.set(root, draft)
  else keptDraftsOf(store)?.delete(root)
  draftsOf(store).setLive(newTeamDraftKey(root), { text: draft?.wrote ? draft.task : '', attachments: [], ...(draft?.sentence ? { done: draft.sentence } : {}) })
}
const keptDraft = (store: AppStore, root: string): KeptDraft | undefined => {
  const here = keptDraftsOf(store)?.get(root), words = here ? null : draftsOf(store).live(newTeamDraftKey(root))
  return here ?? (words ? { task: words.text, sentence: words.done ?? '', drafts: new Map(), wrote: words.text !== '' } : undefined)
}

const choiceKey = (entry: Chosen): string => JSON.stringify([entry.kind, entry.origin, entry.id])

/**
 * A shape whose own `layout.frontDoor.contexts` names starts and excludes
 * this one refuses it the moment it is chosen (`previewStart`'s own check) —
 * so it is left off a context-specific list rather than shown only to error
 * out. A shape that names no `contexts` at all, or has none declared,
 * accepts every start; absence is never read as a refusal. `project` (the
 * plain "Start with a team" chooser) is a context like any other here.
 */
export const acceptsContext = (entry: FlowEntry, kind: StartContext['kind']): boolean =>
  !entry.frontDoor?.contexts || entry.frontDoor.contexts.includes(kind)

/**
 * Order first, when a shape's own layout names one — the validated ordering
 * this front door offers as its only editorial control — then name/id, the
 * same stable tie-break for everything else. A shape with no declared order
 * has no opinion about its place, so it sorts after every shape that does;
 * unordered shapes and equal orders both fall back to name/id together.
 */
const sortShapes = (entries: readonly FlowEntry[]): readonly FlowEntry[] =>
  [...entries].sort((a, b) => {
    const orderA = a.frontDoor?.order ?? null
    const orderB = b.frontDoor?.order ?? null
    if (orderA !== null && orderB !== null && orderA !== orderB) return orderA - orderB
    if ((orderA === null) !== (orderB === null)) return orderA === null ? 1 : -1
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  })

export const FrontDoor = ({ context, goal, initial, initialPlain = false, initialTask = '', conversationReview, initialSource, initialDone = '', onTaskChange, onDoneChange, projectProblem, startBlocked = null, onProjectOpened, reopenInPlace = false, projects, commandReturns = false, onClose, onStarted }: FrontDoorProps) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const placeName = usePlaceName()
  const root = context.root
  const pin = useRef<import('@harnessdesk/protocol').PluginFlowSource | undefined>(undefined)
  /* Who sits, for this Run, on a plugin's Flow: its text is pinned, so the choice travels beside it. */
  const [runSeats, setRunSeats] = useState<RunSeats>({})
  const seats = useRef<RunSeats>(runSeats)
  const seat = useCallback((next: RunSeats): void => { seats.current = next; setRunSeats(next) }, [])
  const chosenSeats = (): { seats?: RunSeats } => Object.keys(seats.current).length ? { seats: seats.current } : {}
  const epoch = useRef(snapshot.flowCatalogEpoch)
  const refreshChoice = useRef<Chosen | null>(null)
  const [catalogEntries, setCatalogEntries] = useState<readonly FlowEntry[] | null>(null)
  const [catalogRevision, setCatalogRevision] = useState(0)
  // Keep the open dialog's folder through recent-list refreshes in other windows.
  const projectRoot = context.kind === 'project' && !goal ? root : null
  const [projectBinding, setProjectBinding] = useState(() => ({ root: projectRoot, folder: workspaceFolderAt(snapshot.workspace, projectRoot) }))
  if (projectBinding.root !== projectRoot) setProjectBinding({ root: projectRoot, folder: workspaceFolderAt(snapshot.workspace, projectRoot) })
  const expectedFolder = conversationReview?.folder ?? projectBinding.folder
  const [openingProject, setOpeningProject] = useState(false)
  // The project's folder, when Open found it gone: the refusal is said as that, and Open becomes the way back.
  const [absent, setAbsent] = useState<{ readonly root: string; readonly where: AbsentFolder } | null>(null)
  const absentHere = absent?.root === root ? absent.where : null
  const [catalogProblem, setCatalogProblem] = useState<string | null>(null)
  const [callerProblem, setCallerProblem] = useState(projectProblem ?? null)
  const [scopedRoster, setScopedRoster] = useState<{ project: string; entries: ReadonlyMap<string, AgentEntry> | null } | null>(null)
  const roster = scopedRoster?.project === root ? scopedRoster.entries ?? EMPTY_ROSTER : EMPTY_ROSTER
  const rosterRead = useRef(0)
  // Read when a shape is first set up, without making every roster read a new `choose`.
  const rosterNow = useRef(roster)
  rosterNow.current = roster
  const [query, setQuery] = useState('')
  const [pickerOpen, setPickerOpen] = useState(!conversationReview && (!initialPlain || initialSource !== undefined))
  const [press, setPress] = useState<{ pointerId: number; root: string; entries: readonly FlowEntry[] | null; problem: string | null } | null>(null)
  const held = pickerOpen && press?.root === root ? press : null
  const entries = held ? held.entries : catalogEntries
  const unlisted = held ? held.problem : catalogProblem
  useLayoutEffect(() => {
    if (!press) return
    let frame = 0
    const clear = () => setPress(null)
    const end = (event: PointerEvent) => {
      if (event.pointerId !== press.pointerId) return
      // The browser sends click after pointerup. Keep the hit target in place through both.
      if (event.type === 'pointerup') frame = window.requestAnimationFrame(clear)
      else clear()
    }
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    window.addEventListener('blur', clear)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      window.removeEventListener('blur', clear)
    }
  }, [press])
  const [allFlows, setAllFlows] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(!!initialDone)
  const advancedId = useId()
  const [activeCard, setActiveCard] = useState(0)
  const pickerRef = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLDivElement>(null)
  const selectionRequested = useRef(false)
  // Choosing can render defaults and preflight again after folding the picker.
  // Keep that whole focus handoff separate from the preview's edit generation.
  const choiceGeneration = useRef(0)
  const [initializingChoice, setInitializingChoice] = useState(false)
  const [starts] = useState(readShapeStarts)
  // Only a project's own New Team keeps a draft: a caller that hands in a task or a Goal owns what it holds.
  const keeps = context.kind === 'project' && !goal && !conversationReview && !commandReturns && !initialTask && !initialDone && initialSource === undefined
  const [kept] = useState(() => keeps ? keptDraft(store, root) : undefined)
  const [task, setTask] = useState(kept?.task ?? initialTask)
  const taskRef = useRef(kept?.task ?? initialTask)
  // Whether the task in the box is the person's: a shape's own default is not theirs to take to a session.
  const wroteTask = useRef(kept ? kept.wrote : Boolean(initialTask))
  const [plainTeam, setPlainTeam] = useState(initialPlain && initialSource === undefined && !goal)
  const [isolated, setIsolated] = useState(false)
  const [selectedAgents, setSelectedAgents] = useState<ReadonlyMap<string, PlainAgentChoice>>(new Map())
  // What each seat's dry run held, for as long as this dialog is open: its pickers say so after a choice.
  const seatMemories = useRef<SeatMemories>(new Map())
  const [created, setCreated] = useState<GoalView | null>(null)
  const [taskAdded, setTaskAdded] = useState(false)
  // The task's card, and whether a Seat already holds it, so a retry neither adds it again nor hands it twice.
  const [taskCard, setTaskCard] = useState<number | null>(null)
  const [cardGiven, setCardGiven] = useState(false)
  const [seated, setSeated] = useState<ReadonlySet<string>>(new Set())
  const [plainDryRun, setPlainDryRun] = useState(false)
  const [dryRunOpen, setDryRunOpen] = useState(false)
  const [briefReading, setBriefReading] = useState(false)
  const [policyPending, setPolicyPending] = useState(false)
  const [readingAccounts, setReadingAccounts] = useState(false)
  const policySequence = useRef(0)
  const [displayPreview, setDisplayPreview] = useState<import('@harnessdesk/protocol').FrontDoorPreview | null>(null)
  const templates = useRef<FlowPolicy | null>(null)
  const drafts = useRef<ShapeDrafts>(kept?.drafts ?? new Map())
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [everyTime, setEveryTime] = useState(false)
  const [source, setSource] = useState('')
  const [vars, setVars] = useState<Readonly<Record<string, string>>>({})
  const [sentence, setSentence] = useState(kept?.sentence ?? initialDone)
  // Kept as it is written, so whichever way the dialog closes it is already held; a start lets it go.
  const startedHere = useRef(false)
  // Only what the person wrote is kept: a shape's own default task is not a draft of theirs.
  const typed = useRef(Boolean(kept))
  useEffect(() => {
    if (!keeps || startedHere.current || !typed.current) return
    keepDraft(store, root, task.trim() || sentence.trim() ? { task, sentence, drafts: drafts.current, wrote: wroteTask.current } : null)
  }, [keeps, root, task, sentence, store])
  const released = (): void => { startedHere.current = true; keepDraft(store, root, null) }
  const [problem, setProblem] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [startProblem, setStartProblem] = useState<string | null>(null)
  // A single session is being opened instead: locked as for a start, without saying a Team is starting.
  const [leaving, setLeaving] = useState(false)
  const startFailureRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!startProblem) return
    startFailureRef.current?.focus({ preventScroll: true })
    startFailureRef.current?.scrollIntoView({ block: 'nearest' })
  }, [startProblem])
  const sequence = useRef(0)
  const initialTried = useRef(false)
  /** Set once this form is gone. An answer still being saved then is kept all the same, and is nobody's to check. */
  const closed = useRef(false)
  /** The questions whose answer is being saved and checked, by id. */
  const [saying, setSaying] = useState<readonly string[]>([])
  /** Checks what the form holds now, which an answer being saved may have been overtaken by. */
  const recheck = useRef(async () => {})

  // The one open request this dialog is for. Closing — an unmount, same as
  // choosing a different shape mid-flight elsewhere — retires whatever
  // `previewFrontDoor` call is still in the air.
  useEffect(() => {
    // A lifecycle replay retires the first read too; allow its replacement
    // to select the initial source while the sequence rejects the old reply.
    initialTried.current = false
    closed.current = false
    store.openFrontDoor(context, goal)
    return () => { closed.current = true; sequence.current += 1; store.closeFrontDoor() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const readProjectAgents = useCallback(async (): Promise<void> => {
    const generation = ++rosterRead.current
    try {
      const list = await store.agentsIn(root)
      if (generation === rosterRead.current) setScopedRoster({ project: root, entries: new Map(list.map(entry => [entry.id, entry])) })
    } catch {
      if (generation === rosterRead.current) setScopedRoster({ project: root, entries: null })
    }
  }, [root, store])

  useEffect(() => {
    let live = true
    if (epoch.current !== snapshot.flowCatalogEpoch) {
      epoch.current = snapshot.flowCatalogEpoch
      setPress(null)
      setCatalogEntries(null)
      if (chosen?.origin === 'plugin') {
        sequence.current++
        choiceGeneration.current++
        setInitializingChoice(false)
        policySequence.current++
        drafts.current.delete(choiceKey(chosen))
        pin.current = undefined
        seat({})
        setChosen(null)
        setSource('')
        setDisplayPreview(null)
        setPolicyPending(false)
        setReadingAccounts(false)
        setPickerOpen(true)
        setStartProblem(providerChanged)
        setAllFlows(true)
      } else refreshChoice.current = chosen
    }
    void store.flowCatalog(root).then(
      (found) => {
        if (live) {
          setCatalogProblem(null)
          setCatalogEntries(found)
        }
      },
      (error: unknown) => {
        if (live) setCatalogProblem(error instanceof Error ? error.message : String(error))
      },
    )
    void readProjectAgents()
    return () => {
      live = false
      rosterRead.current++
    }
  }, [root, store, catalogRevision, readProjectAgents, snapshot.flowCatalogEpoch])

  const runPreview = useCallback(
    async (text: string, nextVars: Readonly<Record<string, string>>): Promise<void> => {
      // The store holds one open form, so a check asked for by a closed one would land in the next.
      if (closed.current) return
      const mine = ++sequence.current
      setProblem(null)
      try {
        const dry = await store.previewFrontDoor({ context, ...(pin.current ? { pluginSource: pin.current } : {}), ...chosenSeats(), source: text, vars: nextVars, ...(goal ? { goal } : {}) })
        if (mine !== sequence.current) return
        setDisplayPreview(dry)
        // Done when is optional; the host's suggestion remains the fallback, never text the person typed.
      } catch (error) {
        if (mine !== sequence.current) return
        setProblem(error instanceof Error ? error.message : 'That shape could not be checked.')
      }
    },
    [context, goal, store],
  )

  // An edit or initial read can outlive a catalogue refresh. Recheck its final
  // source and inputs only if the same choice is still open.
  useEffect(() => {
    if (!refreshChoice.current || initializingChoice || policyPending || starting) return
    const same = refreshChoice.current === chosen
    refreshChoice.current = null
    if (same && source && !problem && !store.getSnapshot().frontDoor?.preview) void runPreview(source, vars)
  }, [chosen, initializingChoice, policyPending, starting, source, vars, problem, runPreview, store, snapshot.flowCatalogEpoch])

  const choose = useCallback(
    async (next: FlowEntry | Chosen, suppliedSource?: string): Promise<void> => {
      const entry: Chosen = 'kind' in next ? next : { kind: 'saved', id: next.id, origin: next.origin, name: next.name }
      if (created || starting) return
      const choice = ++choiceGeneration.current
      setInitializingChoice(true)
      if (chosen && source) drafts.current.set(choiceKey(chosen), { source, vars, template: templates.current, seats: seats.current })
      setPlainTeam(false)
      setPickerOpen(false)
      sequence.current += 1
      const mine = sequence.current
      // Retires the shape just left behind before its own file is even
      // asked for: `openFrontDoor` bumps `previewFrontDoor`'s generation and
      // clears `frontDoor.preview` synchronously, so the token and dry run
      // Start still reads cannot be the one just left behind while this
      // shape's `flow/source` is still in flight — the gap a plain
      // `previewFrontDoor` call (which only clears on its own call) leaves
      // open until this shape's request is actually sent.
      store.openFrontDoor(context, goal)
      pin.current = undefined
      seat({})
      setChosen(entry)
      setSource('')
      setVars({})
      templates.current = null
      setDisplayPreview(null)
      setBriefReading(false)
      setPolicyPending(false)
      setReadingAccounts(false)
      setProblem(null)
      setStartProblem(null)
      try {
        const draft = drafts.current.get(choiceKey(entry))
        const firstUse = !draft && suppliedSource === undefined
        // Discovery can trail the workspace. Its existing bounded read must
        // settle before an automatic comparison can redeem its preview.
        if (firstUse && entry.id === 'comparison' && store.getSnapshot().runtimes.some(one => !store.getSnapshot().accountsByRuntime[one.id])) {
          setReadingAccounts(true)
          await store.loadAccounts()
          if (mine !== sequence.current) return
          setReadingAccounts(false)
        }
        if (entry.kind === 'draft' && suppliedSource === undefined && !draft) throw new Error('This draft Flow has no source to check.')
        if ('problem' in next && next.problem) throw new Error(next.problem)
        const plugin = entry.origin === 'plugin' ? await readPluginFlow(store, root, { id: entry.id,
          provider: 'provider' in next ? next.provider : initial?.provider }, suppliedSource !== undefined ? initial?.pluginSource : undefined) : null
        if (mine !== sequence.current) return
        if (plugin && suppliedSource !== undefined && suppliedSource !== plugin.source) throw new Error(providerChanged)
        pin.current = plugin?.pluginSource
        let text = plugin?.source ?? suppliedSource ?? draft?.source ?? await store.flowSource(root, entry.id, entry.origin)
        if (mine !== sequence.current) return
        setSource(text)
        // A first, throwaway dry run with no variables typed — only to learn
        // what this shape asks for and which of that the chosen context
        // already answers, so its real defaults can be previewed for real.
        const learn = await store.previewFrontDoor({ context, ...(pin.current ? { pluginSource: pin.current } : {}), source: text, vars: {}, ...(goal ? { goal } : {}) })
        if (mine !== sequence.current) return
        const policy = learn.flow.compiled.document.format === 'agents' ? learn.flow.compiled.document.flow : null
        templates.current = draft?.template ?? policy
        // A choice made before is for the same shipped steps only.
        if (plugin && draft?.source === text && draft.seats) seat(draft.seats)
        setDisplayPreview(learn)
        if (entry.kind === 'draft' && policy) setChosen({ ...entry, name: policy.name })
        // The suggestion is a first-use default. A saved check or a draft
        // the person cleared remains theirs, including an empty command.
        if (learn.projectCheckCommand !== undefined) knownCheckCommands.set(root, learn.projectCheckCommand ?? null)
        const current = store.getSnapshot()
        let defaultsPolicy = !plugin && firstUse && policy ? firstUseDefaults(policy, {
          runtimes: current.runtimes,
          signedIn: id => !!current.accountsByRuntime[id]?.accounts.length || !!current.accountsByRuntime[id]?.signInNotRequired,
          roster: rosterNow.current,
          checkCommand: learn.projectCheckCommand ?? null,
        }) : policy
        // Only one agent can take the attempts: the last one runs another of its models, so the race is not one
        // setup sampled twice without a word (UX round 12-15).
        const shared = !plugin && firstUse && defaultsPolicy ? sharedAttemptRuntime(defaultsPolicy) : null
        if (shared && defaultsPolicy) {
          // The first attempt names no model, so it runs what a new conversation would: the other is varied from that.
          const [models, starts] = await Promise.all([store.modelsFor(runtimeId(shared)).catch(() => []), store.startsFor([shared], root)])
          if (mine !== sequence.current) return
          defaultsPolicy = varySharedAttempts(defaultsPolicy, models, starts[shared]?.model ?? startingModel(null, models))
        }
        const inputs = learn.flow.compiled.document.format === 'agents' ? learn.flow.compiled.document.flow.inputs : []
        const primary = inputs.find(input => input.id !== 'brief' && (!policy || !boundInputValues(policy).has(input.id)))
        if (!plugin && !primary && context.kind === 'project' && taskRef.current && defaultsPolicy && defaultsPolicy.seed.title !== taskRef.current) {
          defaultsPolicy = { ...defaultsPolicy, seed: { ...defaultsPolicy.seed, title: taskRef.current } }
        }
        const defaults = { ...Object.fromEntries(inputs.map((input) => [input.id, learn.vars[input.id] ?? input.default ?? ''])), ...draft?.vars }
        if (primary && taskRef.current) defaults[primary.id] = taskRef.current
        else if (primary) { wroteTask.current = false; taskRef.current = defaults[primary.id] ?? ''; setTask(taskRef.current) }
        else if (context.kind === 'project' && !taskRef.current) { wroteTask.current = false; taskRef.current = policy?.seed.title ?? learn.sentence; setTask(taskRef.current) }
        setVars(defaults)
        if (defaultsPolicy && defaultsPolicy !== policy) {
          // Expose the pending policy and inputs together so continued task
          // typing preserves both the suggested options and other defaults.
          setDisplayPreview({ ...learn, flow: { ...learn.flow, compiled: { ...learn.flow.compiled, document: { format: 'agents', flow: defaultsPolicy } } } })
          setPolicyPending(true)
          const rendered = await store.renderShape(defaultsPolicy)
          if (mine !== sequence.current) return
          if (rendered.issues.length > 0 || !rendered.source) throw new Error(rendered.issues.map(issue => issue.text).join(' ') || 'That check could not be prepared.')
          text = rendered.source
          setSource(text)
          setPolicyPending(false)
        }
        if (inputs.length > 0 || text !== learn.source || Object.keys(seats.current).length > 0) await runPreview(text, defaults)
      } catch (error) {
        if (mine !== sequence.current) return
        setPolicyPending(false)
        setReadingAccounts(false)
        setProblem(error instanceof Error ? error.message : 'That shape could not be read.')
      } finally { if (choice === choiceGeneration.current) setInitializingChoice(false) }
    },
    [context, goal, root, runPreview, store, chosen, source, vars, created, starting, initial],
  )

  useEffect(() => {
    if (initialTried.current || plainTeam) return
    if (initialSource !== undefined) {
      initialTried.current = true
      const match = entries?.find(one => one.id === initial?.id && (initial?.origin === undefined || one.origin === initial.origin))
      void choose(match ?? { kind: initial ? 'saved' : 'draft', id: initial?.id ?? '', origin: initial?.origin ?? 'project', name: 'Draft Flow' }, initialSource)
    } else if (initial && entries && !chosen) {
      initialTried.current = true
      const match = entries.find(one => one.id === initial.id && (initial.origin === undefined || one.origin === initial.origin))
      if (match && initial.provider && (match.provider?.revision !== initial.provider.revision || match.provider.id !== initial.provider.id || match.provider.contributionId !== initial.provider.contributionId)) setCatalogProblem(providerChanged)
      else if (match) void choose(match)
      else setCatalogProblem('That Flow is not available in this project.')
    }
  }, [initial, initialSource, entries, chosen, choose, plainTeam])

  const usesWindowRoster = root === snapshot.workspace?.path || root === snapshot.workspace?.checkoutRoot
  useEffect(() => { if (plainTeam && usesWindowRoster) void store.loadAgents() }, [plainTeam, root, store, usesWindowRoster])

  const setVar = useCallback(
    (varId: string, value: string): void => {
      const next = { ...vars, [varId]: value }
      setVars(next)
      void runPreview(source, next)
    },
    [runPreview, source, vars],
  )

  const eligible = entries === null ? [] : sortShapes(entries.filter((entry) => acceptsContext(entry, context.kind)))
  const sections = pickerSections(eligible, starts, query)
  const completeCatalog = allFlows || !!query.trim()
  const cards = completeCatalog ? [...sections.project, ...sections.most, ...sections.more] : quickFlowChoices(eligible, starts)
  const showPlain = context.kind === 'project' && !goal && (!query.trim() || 'Just a Team A shared board for several agents; no fixed steps.'.toLowerCase().includes(query.toLowerCase()))
  const draftCard = chosen && (chosen.kind === 'draft' || !eligible.some(entry => entry.id === chosen.id && entry.origin === chosen.origin)) ? chosen : null
  const pickerCards = (): HTMLButtonElement[] => [...pickerRef.current?.querySelectorAll<HTMLButtonElement>('[data-slot="flow-card"]') ?? []]
  const changeFlow = (): void => { setAllFlows(true); setQuery(''); setPickerOpen(true) }
  useEffect(() => {
    if (pickerOpen && (chosen || plainTeam)) pickerRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
  }, [pickerOpen])
  useEffect(() => {
    if (!pickerOpen && !initializingChoice && !policyPending && !readingAccounts && selectionRequested.current) {
      const change = selectedRef.current?.querySelector<HTMLButtonElement>('button')
      if (!change || change.disabled) return
      const restore = (): void => {
        const active = document.activeElement
        // A removed/disabled picker can leave focus on the document or dialog.
        // Any other focused element belongs to the person's current interaction.
        const abandoned = !active || active === document.body || active === document.documentElement ||
          active.getAttribute('role') === 'dialog' || active.hasAttribute('data-base-ui-focus-guard')
        if (abandoned || active === change) change.focus()
        else selectionRequested.current = false
      }
      restore()
      if (!selectionRequested.current) return
      // The dialog can restore its fallback after this effect when the picker
      // disappears. Repair that deferred fallback before paint, checking again
      // that the person has not moved into another control in the meantime.
      const frame = window.requestAnimationFrame(() => { restore(); selectionRequested.current = false })
      return () => window.cancelAnimationFrame(frame)
    }
  }, [pickerOpen, initializingChoice, policyPending, readingAccounts])

  const preview = snapshot.frontDoor?.preview ?? null
  const choosingRace = chosen?.id === 'comparison' && initializingChoice
  const flow = choosingRace ? null : (preview ?? displayPreview)?.flow ?? null
  const written = flow?.compiled.document ?? null
  const compiled = useMemo(() => written?.format === 'agents' ? { ...written, flow: withSeats(written.flow, runSeats) } : written, [written, runSeats])
  const inputs = compiled?.format === 'agents' ? compiled.flow.inputs : []
  /** Which of `inputs` the shape's own layout fills from the resolved target — head, base, a pull request — rather than from a person typing. */
  const bound = compiled?.format === 'agents' ? boundInputValues(compiled.flow) : new Map<string, never>()
  /* A question answered here leaves at once, not when the check that takes the answer comes back: it went seconds
     later, and everything under it moved up under the pointer, so a click aimed at a seat's Model opened its Effort
     (UX round 12-15). Start stays held until that check answers. */
  const answeredHere = new Set([...(snapshot.frontDoor?.independent ?? []), ...saying])
  const awaitingAnswer = (flow?.problems ?? []).some(one => one.level === 'error' && one.confirm?.kind === 'independent' && answeredHere.has(one.confirm.id))
  const errors = (flow?.problems ?? []).filter((one) => one.level === 'error' && !(one.confirm?.kind === 'independent' && answeredHere.has(one.confirm.id)))
  /* A seat no runtime can take now says why on its own row, with the way out beside it; the banner over the roles
     and the footer do not say it again (UX round 12-15: one refusal read three times). */
  const atSeat = compiled?.format === 'agents' && flow ? errors.flatMap(one => {
    const seat = refusalAtSeat(one, compiled.flow, flow.seats)
    return seat ? [{ problem: one, seat }] : []
  }) : []
  const seatsRefused = [...new Set(atSeat.map(entry => entry.seat.label))].join(' and ')
  /* Seats none of the desk's agents can take: choosing among them leads nowhere, so the footer says what is missing. */
  const gaps = compiled?.format === 'agents' && flow ? atSeat.flatMap(({ seat }) => {
    const plan = flow.seats.find(one => one.role === seat.role && one.index === seat.index)?.plan
    const role = compiled.flow.roles.find(one => one.id === seat.role)
    const gap = plan && role?.kind === 'agent' ? seatGap(passedOver(plan, flow.seats.map(one => one.plan)), seatNeeds(plan) ?? roleCeiling(role, roster), snapshot.runtimes) : null
    return gap ? [{ label: seat.label, mend: gap.mend }] : []
  }) : []
  const listed = errors.filter(one => !atSeat.some(entry => entry.problem === one))
  const refusals = listed.filter(one => one.confirm?.kind !== 'independent')
  /** Each unreadable role gets its own confirmation. */
  const asks = errors.flatMap(one => one.confirm ? [one.confirm] : [])
  /** Every refusal is a question the person can answer here, so it reads as one, not as a failure. */
  const onlyAsks = errors.length > 0 && errors.every(one => one.confirm?.kind === 'independent')
  // A Flow or an edit still being read is checked with this answer once it is in; checking here would stop that reading.
  recheck.current = async () => { if (source && !initializingChoice && !policyPending) await runPreview(source, vars) }
  /** An answer about two agents is the desk's to keep; one about a single agent on both steps is this Team's alone. */
  const say = (ask: IndependentAsk, different: boolean): void => {
    if (ask.pair) {
      setSaying(ids => [...ids, ask.id])
      void store.sayIndependent(ask.pair, ask.setup ?? '', different).then(saved => saved ? recheck.current() : undefined)
        .finally(() => setSaying(ids => ids.filter(id => id !== ask.id)))
    } else if (different) {
      store.confirmFrontDoorIndependent(ask.id)
      void recheck.current()
    }
  }
  /* The question is about the agents on the two sides of a review, so its answer stands while they do: a model
     or effort change on the same agents kept bringing it back, disabling Start and moving the roles below
     (2026-12-15). It is not asked while a shape is first being set up, before its defaults are in. */
  const asksShown = !initializingChoice
  /* The catalogue already holds a saved Flow's steps, so its graph shows at
     once; the host's preview, which reads every agent's account and models,
     replaces it when it answers (blind test, round 10: seconds of "Reading Flow…"). */
  const catalogPolicy = chosen?.kind === 'saved' ? entries?.find(one => one.id === chosen.id && one.origin === chosen.origin)?.policy ?? null : null
  // A known plan, still being checked: its drawing holds the place the checked form takes.
  const pendingPlan = !plainTeam && chosen && !choosingRace && !flow && !problem && catalogPolicy
    // Drawn from the defaults the form will start with, not the catalogue's raw steps, so the plan does not redraw
    // into a different graph when the check finishes. A Flow reopened from a draft keeps the person's own choices.
    ? drafts.current.has(choiceKey(chosen)) ? catalogPolicy : firstUseDefaults(catalogPolicy, {
      runtimes: snapshot.runtimes,
      signedIn: id => !!snapshot.accountsByRuntime[id]?.accounts.length || !!snapshot.accountsByRuntime[id]?.signInNotRequired,
      roster,
      checkCommand: knownCheckCommands.get(root) ?? null,
    })
    : null
  const sharedBriefChecked = !conversationReview || (!initializingChoice && preview?.vars['focus'] === task)
  const startable = !awaitingAnswer && sharedBriefChecked && preview !== null && !readingAccounts && !openingProject && !problem && flow !== null && flow.token !== null && compiled?.format === 'agents' && errors.length === 0
  const primary = inputs.find(input => !bound.has(input.id) && input.id !== 'brief')
  const sentenceValid = !overLimit(sentence) && (primary || context.kind === 'project' ? task.trim().length > 0 : true)
  const startReason = starting ? null
    : openingProject ? 'Opening the project…'
    : problem ? 'Fix the Flow’s error first.'
    : readingAccounts ? 'Checking which agents are signed in…'
    : !flow ? source ? 'Checking which agents can take each step…' : 'Reading the Flow…'
    : conversationReview && compiled?.format === 'agents' && !inputs.some(input => input.id === 'focus') ? 'The Review Flow does not accept a shared brief.'
    : conversationReview && !sharedBriefChecked && !errors.length ? 'Checking the shared brief…'
    : asksShown && onlyAsks ? ANSWER_FIRST
    : !sentenceValid ? overLimit(sentence) ? `Done when is ${overLimit(sentence)}.` : 'Add a task first.'
    : briefReading ? 'Reading the attached brief…'
    : policyPending || !preview || awaitingAnswer ? 'Checking the agents and inputs…'
    // The refusal itself, not a pointer to it: the list can sit out of view
    // under a tall plan, and a footer that says "above" sent people looking.
    // Several refusals: the first, and a count of the rest the list holds.
    // A refusal its seat's row already says is named by that seat, in a line that fits beside Start. The question,
    // beside a refusal, is named after it, never repeated here (UX round 12-15).
    : refusals.length ? `${refusals[0]!.text.split('\n').join(' ')}${refusals.length > 1 ? ` (and ${refusals.length - 1} more above)` : ''}`
    // With one agent on the desk there is no other to choose, so it says where one comes from and what else works (#2852).
    : gaps.length ? `No agent you have can take ${[...new Set(gaps.map(one => one.label))].join(' and ')} yet. ${gaps[0]!.mend?.fix ? fixWords(gaps[0]!.mend.fix, gaps[0]!.mend.runtimeName) : 'Add one that can'} in Settings › Runtimes.`
    : atSeat.length ? snapshot.runtimes.length === 1
      ? `This Flow needs another agent for ${seatsRefused}. Add one in Settings › Runtimes, or change the Flow.`
      : `Choose another agent for ${seatsRefused}.`
    : asks.length ? ANSWER_FIRST
    : !startable ? 'Resolve the dry-run requirements first.' : null
  const choosePlainTeam = (): void => {
    if (created || starting) return
    choiceGeneration.current += 1
    setInitializingChoice(false)
    if (chosen && source) drafts.current.set(choiceKey(chosen), { source, vars, template: templates.current, seats: seats.current })
    sequence.current += 1
    policySequence.current += 1
    store.openFrontDoor(context, goal)
    pin.current = undefined
    seat({})
    setChosen(null)
    setPlainTeam(true)
    setPickerOpen(false)
    setBriefReading(false)
    setPolicyPending(false)
    setReadingAccounts(false)
    setProblem(null)
    setStartProblem(null)
  }
  const editPolicy = async (policy: FlowPolicy, nextVars = vars): Promise<void> => {
    const mine = ++sequence.current
    // A plugin's steps are pinned. Who sits is not one of them: it goes beside the unchanged text.
    const sitting = pin.current && compiled?.format === 'agents' ? seatChoices(compiled.flow, policy) : null
    if (pin.current && !sitting) { setProblem('Customize a copy to change the plugin’s steps.'); return }
    const renderMine = ++policySequence.current
    // The answers go along: each is to one question, which the desk asks again once the edit makes it another.
    store.openFrontDoor(context, goal, store.getSnapshot().frontDoor?.independent)
    if (sitting) {
      seat({ ...seats.current, ...sitting })
      setProblem(null)
      setDisplayPreview(preview ?? displayPreview)
      await runPreview(source, nextVars)
      return
    }
    setPolicyPending(true)
    setProblem(null)
    if (flow) setDisplayPreview({ ...(preview ?? displayPreview)!, flow: { ...flow, compiled: { ...flow.compiled, document: { format: 'agents', flow: policy } } } })
    try {
      const rendered = await store.renderShape(policy)
      if (mine !== sequence.current) return
      if (!rendered.source || rendered.issues.length > 0) throw new Error(rendered.issues.map(issue => issue.text).join(' ') || 'That change could not be checked.')
      setSource(rendered.source)
      await runPreview(rendered.source, nextVars)
    } catch (error) {
      if (mine === sequence.current) setProblem(error instanceof Error ? error.message : 'That change could not be checked.')
    } finally { if (renderMine === policySequence.current) setPolicyPending(false) }
  }

  const start = async (): Promise<void> => {
    if (epoch.current !== store.getSnapshot().flowCatalogEpoch || startBlocked || !preview?.flow.token || !startable || !sentenceValid || briefReading || policyPending || starting) return
    setStarting(true)
    setStartProblem(null)
    try {
      const defaultReview = chosen?.origin === 'builtin' && chosen.id === 'review' && primary?.id === 'focus' && task === primary.default
      const teamSentence = conversationReview ? `Review · ${conversationReview.title}` : defaultReview ? preview.sentence : task.trim()
      const execution = await store.startFlowGoal({
        root,
        ...(preview.goal ? {} : { returnAfterCreate: true }),
        ...(expectedFolder ? { expectedFolder } : {}),
        // The seats the dry run was made with, as it reports them: the token covers exactly these.
        ...(preview.flow.overrides ? { seats: Object.fromEntries(Object.entries(preview.flow.overrides).map(([role, one]) => [role, one.run])) } : {}),
        source: preview.source,
        token: preview.flow.token,
        sentence: sentence.trim() || teamSentence.slice(0, 2000) || preview.sentence,
        vars: preview.vars,
        ...(preview.goal ? { goal: preview.goal } : {}),
      })
      if (chosen?.kind === 'saved') recordShapeStart(chosen.id)
      released()
      onStarted(execution)
    } catch (error) {
      setStarting(false)
      setStartProblem(error instanceof Error ? error.message : 'The desk did not start this.')
      // Refresh a possibly redeemed token while keeping this door's role confirmations.
      await runPreview(source, vars)
    }
  }

  const plainWords = sentence.trim() || task.trim()
  const taskOver = plainTeam && !sentence.trim() ? overLimit(task) : null
  const doneOver = overLimit(sentence)
  const plainValid = plainWords.length > 0 && plainWords.length <= SENTENCE_LIMIT
  const plainRoster = useMemo(() => {
    if (usesWindowRoster) {
      if (snapshot.agentsStale) return null
      if (snapshot.agents && snapshot.agentsProject === snapshot.workspace?.path) return new Map(snapshot.agents.map(entry => [entry.id, entry]))
    }
    return scopedRoster?.project === root ? scopedRoster.entries : null
  }, [usesWindowRoster, snapshot.agentsStale, snapshot.agents, snapshot.agentsProject, snapshot.workspace?.path, scopedRoster, root])
  /* What each Agent's Automatic would take here, dry-run for this project: asked again when its Agents or the
     runtimes on the desk change. */
  const [plainPlans, setPlainPlans] = useState<{ project: string; plans: ReadonlyMap<string, SeatPlan> | null; problem: string | null } | null>(null)
  // A runtime added, or signed in or out of, changes what Automatic takes.
  const desk = snapshot.runtimes.map(one => `${one.id}:${snapshot.accountsByRuntime[one.id]?.accounts.length ?? ''}`).join(' ')
  useEffect(() => {
    if (!plainTeam) return
    let live = true
    void store.plansIn(root).then(list => new Map(list.map(plan => [plan.id, plan]))).then(
      plans => { if (live) setPlainPlans({ project: root, plans, problem: null }) },
      (error: unknown) => { if (live) setPlainPlans({ project: root, plans: null, problem: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { live = false }
  }, [plainTeam, root, store, plainRoster, desk])
  /** What Automatic takes for one Agent, and, where it takes nothing or that is not known, why. */
  const automaticFor = (agent: AgentEntry): { readonly automatic: AutomaticSeat; readonly why?: string } => {
    const planned = plainPlans?.project === root ? plainPlans : null
    const plan = planned?.plans?.get(agent.id)
    if (plan && matchesAgentDefinition(agent, plan.identity)) return { automatic: automaticOf(plan), why: firstReason(plan, snapshot.runtimes) ?? undefined }
    if (!planned) return { automatic: { state: 'checking' } }
    return { automatic: { state: 'unknown' }, why: planned.problem
      ? `Could not check what Automatic takes: ${planned.problem}`
      : 'The check has no answer for this agent as it is now.' }
  }
  // Seated Agents stay in their place, checked: a row that left the list as it was seated read as a glitch.
  const plainAgents = inForce([...(plainRoster?.values() ?? [])])
  const pendingAgents = useMemo(() => [...selectedAgents].filter(([id]) => !seated.has(id)), [selectedAgents, seated])
  const changedAgents = useMemo(() => pendingAgents.filter(([id, choice]) => {
    const current = plainRoster?.get(id)
    return choice.changed || choice.project !== root || (plainRoster !== null && (!current?.definition || !matchesAgentDefinition(current, choice.expected)))
  }), [pendingAgents, plainRoster, root])
  // Once an observed replacement lost its check, the original file returning cannot reselect it.
  useEffect(() => {
    const newlyChanged = changedAgents.filter(([, choice]) => !choice.changed)
    if (!newlyChanged.length) return
    setSelectedAgents(previous => {
      const next = new Map(previous)
      for (const [id, choice] of newlyChanged) if (previous.get(id) === choice) next.set(id, { ...choice, changed: true })
      return next
    })
  }, [changedAgents])
  const selectionProblem = changedAgents.length ? 'Review the changed Agent selections.'
    : pendingAgents.length && !plainRoster ? 'Read this project’s Agents again before starting.' : null
  const refreshPlainAgents = () => usesWindowRoster ? store.loadAgents('roster') : readProjectAgents()
  const rosterFailed = usesWindowRoster ? snapshot.agentsProblem !== null : scopedRoster?.project === root && scopedRoster.entries === null
  // What failed stands under the list, which goes away while it is read again and takes the scroll with it.
  useEffect(() => {
    if (plainRoster && startProblem && document.activeElement === startFailureRef.current) startFailureRef.current?.scrollIntoView({ block: 'nearest' })
  }, [plainRoster, startProblem])
  const choosePlainAgent = (agent: AgentEntry, checked: boolean): void => {
    setSelectedAgents(previous => {
      const next = new Map(previous)
      if (checked && agent.digest) next.set(agent.id, { name: agentName(agent), project: root, expected: { path: agent.path, origin: agent.origin, digest: agent.digest } })
      else next.delete(agent.id)
      return next
    })
    setStartProblem(null)
    setPlainDryRun(false)
  }
  const removeChangedAgents = (): void => {
    setSelectedAgents(previous => {
      const next = new Map(previous)
      for (const [id] of changedAgents) next.delete(id)
      return next
    })
    setStartProblem(null)
    setPlainDryRun(false)
  }
  const configurePlainAgent = (agent: AgentEntry, seat: FlowSeat | undefined): void => {
    setSelectedAgents(previous => {
      const choice = previous.get(agent.id)
      if (!choice || choice.changed || choice.project !== root || !matchesAgentDefinition(agent, choice.expected)) return previous
      return new Map(previous).set(agent.id, { ...choice, seat })
    })
    setStartProblem(null)
    setPlainDryRun(false)
  }
  const submitPlain = async (): Promise<void> => {
    if (startBlocked || selectionProblem || !plainValid || starting || openingProject || goal) return
    setStarting(true)
    setStartProblem(null)
    let team = created
    try {
      if (!team) {
        team = await store.startTeam({ root, ...(expectedFolder ? { expectedFolder } : {}), sentence: plainWords, checkout: isolated ? 'isolated' : 'shared' })
        setCreated(team)
      }
      let card = taskCard
      if (task.trim() && !taskAdded) {
        card = (await store.teamAdd(team.goal.id, { title: task.trim() })).id
        setTaskCard(card)
        setTaskAdded(true)
      }
      const done = new Set(seated)
      const failures: string[] = []
      // The task goes to the chosen Agent that builds (it produces a diff), else
      // the first that may change files, and it is seated first. Without a
      // holder the card sat in To do and nobody started it.
      const candidates = [...selectedAgents.keys()].filter(id => !done.has(id) && (plainRoster?.get(id)?.definition?.ceiling ?? 'read') !== 'read')
      const writer = card === null || cardGiven ? null
        : candidates.find(id => plainRoster?.get(id)?.definition?.produces.includes('diff')) ?? candidates[0] ?? null
      const order = [...selectedAgents].sort(([a], [b]) => Number(b === writer) - Number(a === writer))
      for (const [agent, choice] of order) {
        if (done.has(agent)) continue
        try {
          await store.seatGoal({ goal: team.goal.id, agent, expected: choice.expected,
            ...(choice.seat ? { seats: [choice.seat] } : {}), ...(agent === writer && card !== null ? { card } : {}) })
          if (agent === writer) setCardGiven(true)
          done.add(agent)
          setSeated(new Set(done))
        } catch (error) { failures.push(seatFailure(choice.name, error)) }
      }
      if (failures.length) {
        setStartProblem(failures.join(' '))
        await refreshPlainAgents()
        return
      }
      released()
      store.openGoal(team.goal.id)
      onClose()
    } catch (error) {
      setStartProblem(error instanceof Error ? error.message : 'The desk did not create this Team.')
    } finally { setStarting(false) }
  }
  // One agent instead. The dialog closes only once that session is open, so a folder that cannot be opened leaves the words here.
  const newSession = async (): Promise<void> => {
    const carried = !commandReturns && wroteTask.current ? task.trim() : ''
    setStarting(true)
    setLeaving(true)
    if (!await store.newSessionWith(root, carried)) {
      setStarting(false)
      setLeaving(false)
      return
    }
    // Carried words are the message box's now: kept here too, they would be taken along a second time.
    if (keeps && carried) {
      released()
      // The shapes' edits hold the task as well. Done when stayed behind, so it is still kept.
      if (sentence.trim()) keepDraft(store, root, { task: '', sentence, drafts: new Map(), wrote: false })
    }
    onClose()
  }
  /* A worktree a chat was made in is of that chat; the project's own words stay the project's. Its chat's title is
     already the review's first row when that chat is the one reviewed, so the chip then says the project. */
  const named = (path: string): string => placeName({ path }) ?? folderName(path)
  const place = placeName({ path: root })
  const mainFolder = place === null ? root : snapshot.history.find(row => row.cwd === root)?.repo?.root ?? snapshot.worktrees.find(one => one.isMain)?.path
  const project = mainFolder && mainFolder !== root ? folderName(mainFolder) : place ?? folderName(root)
  const openProject = async (): Promise<void> => {
    if (openingProject) return
    const mine = ++sequence.current
    setOpeningProject(true)
    try {
      // Opening a folder that is gone would fail out of sight; ask the disk first, never Git.
      const located: unknown = await store.transport.request('workspace/locate', { paths: [root] }).catch(() => null)
      const where = Array.isArray(located) ? absentFolder(located.find(one => one?.path === root)) : null
      if (mine !== sequence.current) return
      // One that changed is there: this press is the person opening it again.
      if (where && where.state !== 'changed') { setAbsent({ root, where }); return }
      if (!await (reopenInPlace ? store.reopenWorkspaceInPlace(root, undefined, true) : store.openWorkspace(root, { chosen: true })) || mine !== sequence.current) return
      setProjectBinding({ root: projectRoot, folder: workspaceFolderAt(store.getSnapshot().workspace, projectRoot) })
      setStartProblem(null)
      setCallerProblem(null)
      onProjectOpened?.()
      // Relearn the shape with a fresh token; keep edits, including its policy.
      if (chosen) {
        if (source) drafts.current.set(choiceKey(chosen), { source, vars, template: templates.current, seats: seats.current })
        await choose(chosen)
      }
      setCatalogRevision(value => value + 1)
    } finally { setOpeningProject(false) }
  }
  const wayBack = absentHere && folderWayBack(absentHere, snapshot.home)
  // This sheet belongs to the folder that is gone, so taking the way back closes it; the project opens in its place.
  const recovery = (text: string) => !projectNeedsOpening(text) ? undefined
    : wayBack ? <Button variant="secondary" title={wayBack.kind === 'use' ? wayBack.path : undefined}
        onClick={() => { takeFolderWayBack(store, wayBack); onClose() }}>{wayBack.label}</Button>
    : <Button variant="secondary" disabled={openingProject} onClick={() => void openProject()}>{openingProject ? 'Opening…' : `Open ${project}`}</Button>
  const said = (text: string) => absentHere && projectNeedsOpening(text) ? absentHere.message : text
  const failure = (text: string) => recovery(text)
    ? <Banner measure="container" tone="danger" role="alert" actions={recovery(text)}>{said(text)}</Banner>
    : <ActionError>{text}</ActionError>
  const flowCard = (entry: FlowEntry) => <FlowCard key={`${entry.origin}-${entry.id}`} name={entry.name}
      aria-label={entry.name} title={entry.description ?? entry.name}
      origin={entry.origin === 'plugin' ? `Plugin · ${entry.provider?.name ?? entry.provider?.id ?? entry.id}` : entry.origin === 'project' ? project : entry.origin === 'builtin' ? 'Built in' : 'Personal'}
      policy={chosen?.kind === 'saved' && chosen.id === entry.id && chosen.origin === entry.origin && compiled?.format === 'agents' ? compiled.flow : entry.policy}
      summary={entry.problem ?? (entry.format === 'legacy' ? 'Update this Flow before starting a Team.' : shapeSummary(entry))}
      selected={chosen?.kind === 'saved' && chosen.id === entry.id && chosen.origin === entry.origin}
      disabled={!!entry.problem || starting || policyPending || readingAccounts || !!created} onClick={() => { selectionRequested.current = true; void choose(entry) }} />
  const plainCard = <FlowCard empty name="Just a Team" aria-label="Just a Team" origin="Built in" summary="A shared board for several agents; no fixed steps." selected={plainTeam} disabled={starting || !!created || policyPending || readingAccounts} onClick={() => { selectionRequested.current = true; choosePlainTeam() }} />
  const group = (name: string, list: readonly FlowEntry[]) => list.length > 0 && <section className={styles.section} aria-label={name}>
    <SectionHead level="label" name={name} />
    <FlowCardGrid>{list.map(flowCard)}</FlowCardGrid>
  </section>
  const locked = starting || !!created
  const reason = startBlocked ?? (plainTeam
    ? starting ? null : openingProject ? 'Opening the project…' : selectionProblem ?? (!plainValid ? taskOver ? `The task is ${taskOver}.` : doneOver ? `Done when is ${doneOver}.` : 'Add a task first.' : null)
    : chosen ? startReason : conversationReview ? 'Waiting for the built-in Review Flow.' : 'Choose a Flow first.')
  const canStart = !startBlocked && (plainTeam ? plainValid && !selectionProblem && !openingProject && !starting : !!chosen && startable && sentenceValid && !briefReading && !policyPending && !starting)
  const dryRun = (): void => {
    if (plainTeam) setPlainDryRun(true)
    else if (source) { setDryRunOpen(true); void runPreview(source, vars) }
  }

  const taskLabel = conversationReview ? 'Shared review brief' : chosen?.id === 'comparison' ? 'What should both try?' : 'What should they do?'
  const budget = compiled?.format === 'agents' ? compiled.flow.budget ?? DEFAULT_FLOW_BUDGET : null
  return (
    <Dialog title={conversationReview ? 'Request independent review' : 'New Team'} titleAside={projects && projects.roots.some(one => one !== root)
      ? <DropdownMenu icons="none">
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={locked} title={root} aria-label={`Project: ${named(root)}`}>{named(root)}<CaretIcon size={14} /></Button>} />
          <DropdownMenuContent>
            <DropdownMenuRadioGroup value={root} onValueChange={(next: string) => { if (next !== root) projects.choose(next) }}>
              {[...new Set([root, ...projects.roots])].map(one => <DropdownMenuRadioItem key={one} value={one} closeOnClick title={one}>{named(one)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      : <Chip tone="neutral" title={root}>{place !== null && place !== conversationReview?.title ? place : project}</Chip>}
      // A chosen Flow ends in its plan: let the dialog reach the window's
      // bound, so a short window still shows who does what (round 8). Its
      // question, cost line and agents arrive after the check, so the bound
      // is taken from the start and the dialog's top never moves (round 22).
      size="wide" tall="window-reserved" onClose={onClose}
      footerReadingOrder
      footer={<>
        <Button variant="secondary" disabled={starting} onClick={onClose}>Cancel</Button>
        <Button variant="default" aria-describedby={reason ? 'team-start-reason' : undefined} disabled={!canStart} onClick={() => void (plainTeam ? submitPlain() : start())}>{starting && !leaving ? 'Starting…' : created ? 'Retry unfinished' : conversationReview ? 'Start review' : 'Start Team'}</Button>
      </>}
      footerAside={reason && <Note id="team-start-reason" role="status">{`${reason}`}</Note>}
      footerNavigation={!conversationReview && <><Text as="span" role="muted">Only need one agent?</Text><Button variant="quiet" size="inline-link" disabled={locked} onClick={() => void newSession()}>New session ⌘N</Button></>}
    >
      <FormStack>
        {conversationReview && <Rows>
          <Row title={conversationReview.title} desc={root} control={preview?.target.head && <Chip tone="neutral" title={preview.target.base ? `${preview.target.base} → ${preview.target.head}` : preview.target.head}>
            {preview.target.base ? `${shortSha(preview.target.base)} → ` : ''}{shortSha(preview.target.head)}
          </Chip>} />
          {preview && <Row title="Read-only reviewers" desc={preview.flow.seats.map(seat =>
            `${previewAgentName(preview.flow, seat, roster) ?? seat.role} · ${seatTaken(seat.plan)?.label ?? 'No agent available'}`).join(' / ') || 'No reviewers reported'} />}
          {budget && <Row title="Review limits" desc={`${budget.rounds} rounds maximum · ${budget.withoutProgress} without new evidence. You decide after the reviews. Cost estimate unavailable.`} />}
        </Rows>}
        {conversationReview && preview && <Note>{conversationReview.localFiles > 0 && `${conversationReview.localFiles} uncommitted file${conversationReview.localFiles === 1 ? '' : 's'} excluded. `}
          {preview.target.independence === 'unknown' && `The conversation used ${conversationReview.author}. Reviewer independence from the author is unverified.`}
        </Note>}
        <Field label={taskLabel} error={taskOver ? `${taskOver}.` : undefined}>
          {control => <Textarea {...control} aria-label={taskLabel} maxLength={conversationReview ? 4096 : undefined} autoFocus value={task} disabled={locked || readingAccounts} onChange={event => {
            const next = event.target.value
            typed.current = true; wroteTask.current = true; taskRef.current = next; setTask(next); onTaskChange?.(next); setPlainDryRun(false)
            if (primary && !plainTeam) {
              if (policyPending && !pin.current && compiled?.format === 'agents') {
                const nextVars = { ...vars, [primary.id]: next }
                setVars(nextVars)
                // Carry the in-flight policy edit forward with this task;
                // previewing the old source would otherwise discard it.
                void editPolicy(compiled.flow, nextVars)
              } else setVar(primary.id, next)
            }
            else if (!plainTeam && !pin.current && compiled?.format === 'agents') void editPolicy({ ...compiled.flow, seed: { ...compiled.flow.seed, title: next } })
          }} />}
        </Field>
        {!conversationReview && !pickerOpen && (chosen || plainTeam) && <div ref={selectedRef}><SelectedFlow name={plainTeam ? 'Just a Team' : chosen!.name}
          origin={chosen?.origin === 'plugin' ? `Plugin · ${entries?.find(one => one.origin === 'plugin' && one.id === chosen.id)?.provider?.name ?? pin.current?.plugin ?? chosen.id}` : plainTeam || chosen?.origin === 'builtin' ? 'Built in' : chosen?.kind === 'draft' ? 'Draft' : chosen?.origin === 'project' ? project : 'Personal'}
          policy={compiled?.format === 'agents' ? compiled.flow : catalogPolicy ?? undefined} empty={plainTeam}
          showGraph={plainTeam || (!choosingRace && !flow && !pendingPlan)}
          loading={!plainTeam && initializingChoice && !compiled && !catalogPolicy && !problem}
          disabled={locked || policyPending || readingAccounts} onChange={changeFlow} /></div>}
        {!pickerOpen && unlisted !== null && <Banner measure="container" tone="danger" title="These Flows could not be read" actions={recovery(unlisted)}>{said(unlisted)}</Banner>}
        {pickerOpen && <section className={styles.picker} aria-label="Flow" ref={pickerRef} onPointerDownCapture={event => {
          if (event.button === 0 && event.isPrimary && (event.target as Element).closest('[data-slot="flow-card"]')) {
            setPress({ pointerId: event.pointerId, root, entries, problem: unlisted })
          }
        }} onClickCapture={() => setPress(null)} onFocusCapture={event => {
          const index = pickerCards().indexOf(event.target as HTMLButtonElement)
          if (index >= 0) setActiveCard(index)
        }} onKeyDown={event => {
          if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) {
            event.preventDefault()
            const options = pickerCards()
            if (!options.length) return
            const delta = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1
            const index = options.indexOf(event.target as HTMLButtonElement)
            const from = index < 0 ? activeCard : index
            const next = event.target instanceof HTMLInputElement ? 0 : (from + delta + options.length) % options.length
            setActiveCard(next); options[next]?.focus()
          } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            const options = pickerCards()
            event.preventDefault(); options[Math.min(activeCard, options.length - 1)]?.click()
          } else if (event.key === 'Enter' && event.target instanceof HTMLButtonElement && event.target.dataset.slot === 'flow-card') {
            event.preventDefault(); event.target.click()
          }
        }}>
          <SectionHead level="label" name="Flow" action={<>
            {(chosen || plainTeam) && <Button variant="outline" size="sm" onClick={() => { selectionRequested.current = true; setPickerOpen(false) }}>Keep selected Flow</Button>}
            <Button variant="outline" size="sm" disabled={locked || policyPending || readingAccounts} onClick={() => { store.openDestination({ kind: 'flows', root, id: null, origin: null, start: { context, ...(goal ? { goal } : {}), task, done: sentence } }); onClose() }}>Build your own</Button>
          </>} />
          <Search label="Search Flows" placeholder="Search Flows…" value={query} onChange={value => { setQuery(value); setActiveCard(0) }} />
          {completeCatalog && showPlain && <FlowCardGrid>{plainCard}</FlowCardGrid>}
          {completeCatalog ? <>{group('This project', sections.project)}{group('Most used', sections.most)}{group('More Flows', sections.more)}</> : <FlowCardGrid>
            {cards.filter(entry => entry.origin !== 'builtin').map(flowCard)}
            {showPlain && plainCard}
            {cards.filter(entry => entry.origin === 'builtin').map(flowCard)}
          </FlowCardGrid>}
          {unlisted !== null && <Banner measure="container" tone="danger" title="These Flows could not be read" actions={recovery(unlisted)}>{said(unlisted)}</Banner>}
          {entries === null && !unlisted && <div aria-label="Loading Flows" aria-busy="true"><Rows><Row title="Reading Flows…" /><Row title="Reading project choices…" /></Rows></div>}
          {draftCard && <FlowCardGrid><FlowCard name={draftCard.name} aria-label={draftCard.name} origin="Draft" policy={compiled?.format === 'agents' ? compiled.flow : undefined} summary={compiled?.format === 'agents' ? compiled.flow.summary ?? compiled.flow.description ?? '' : ''} selected disabled={locked || policyPending || readingAccounts} onClick={() => {}} /></FlowCardGrid>}
          {!completeCatalog && eligible.length > cards.length && <div><Button variant="quiet" size="sm" onClick={() => setAllFlows(true)}>All Flows</Button></div>}
          {query && cards.length === 0 && !showPlain && <Note>No matching Flows.</Note>}
        </section>}
        {chosen && <>
          {pendingPlan && <TeamPlanPending policy={pendingPlan} />}
          {!flow && !problem && !pendingPlan && <section aria-label="Loading Team form" aria-busy="true"><Rows>
            {(chosen.id === 'comparison' ? ['Attempt A', 'Attempt B'] : ['Agents', 'Options']).map(label => <Row key={label} title={label} control={<Input aria-label={`${label} loading`} disabled placeholder="…" />} />)}
          </Rows></section>}
          {problem && failure(problem)}
          {compiled?.format === 'legacy' && <Banner measure="container" tone="warning">Update this Flow from its Flows page before it can start a Team here.</Banner>}
          {compiled?.format === 'agents' && flow && <FlowStart root={root} onChange={() => {}} team={{ flow: compiled.flow, memories: seatMemories.current, template: templates.current ?? compiled.flow, preview: flow, roster, vars, primary: primary?.id, disabled: starting || policyPending, onChangeAnswer: say, editingDisabled: starting || !!pin.current, onVar: setVar, onReadingChange: setBriefReading, onPolicy: policy => void editPolicy(policy),
            validation: listed.length > 0 && (!onlyAsks || asksShown) && <Banner measure="container" layout="stack" tone={onlyAsks ? 'warning' : 'danger'}
              title={onlyAsks ? 'One question before it starts' : 'This will not run yet'}
              actions={recovery(listed.map(one => one.text).join(' ')) ?? (asks.length > 0 ? <IndependentAnswers asks={asks} disabled={starting} onAnswer={say} /> : undefined)}>
              <ul>{listed.map(one => <li key={`${one.at}-${one.text}`} className="whitespace-pre-line">{said(one.text)}</li>)}</ul>
            </Banner>,
            details: <>
              {preview && context.kind !== 'project' && <Row title={preview.target.head ? <span title={preview.target.head}>{`${preview.target.label} at ${shortSha(preview.target.head)}`}</span> : preview.target.label} desc={[preview.target.dirty ? 'Not committed — a working-tree snapshot, never a committed head.' : null, preview.target.independence === 'unknown' ? 'Independence from the author is unknown.' : null].filter(Boolean).join(' ') || undefined} />}
              {inputs.filter(input => bound.has(input.id)).map(input => { const value = vars[input.id] ?? ''; const kind = bound.get(input.id); return <Row key={input.id} title={input.label} desc={(kind === 'head' || kind === 'base') && value ? <span title={value}>{shortSha(value)}</span> : value || '—'} /> })}
              {!conversationReview && initialSource === undefined && <Rows><Row title="Automatic starts" control={<Button variant="quiet" disabled={starting} onClick={() => setEveryTime(true)}>Every time…</Button>} /></Rows>}
            </>,
          }} />}
        </>}
        {plainTeam && <>
          <Fieldset legend="Who does what"><Rows>
            {[...seated].filter(id => !plainAgents.some(agent => agent.id === id)).map(id => {
              const name = selectedAgents.get(id)?.name ?? id
              return <CheckRow key={id} title={name} label={`Include ${name}`} checked disabled />
            })}
            {plainAgents.map(agent => {
              const name = agentName(agent)
              if (seated.has(agent.id)) return <CheckRow key={agent.id} title={name} label={`Include ${name}`} checked disabled />
              const choice = selectedAgents.get(agent.id)
              const checked = !!choice && !choice.changed && choice.project === root && matchesAgentDefinition(agent, choice.expected)
              const { automatic, why } = automaticFor(agent)
              return <Fragment key={agent.id}>
                <CheckRow title={name} label={`Include ${name}`} checked={checked} disabled={starting || !agent.digest}
                  onCheckedChange={value => choosePlainAgent(agent, value)} />
                {checked && <SubRows label={`Seat setup for ${name}`}><Row layout="aligned-control" title="Seat setup" desc={choice.seat ? undefined : why}
                  control={<TeamSeatControls manual label={name} root={root} seat={choice.seat} automatic={automatic} disabled={starting}
                    onChange={seat => configurePlainAgent(agent, seat)} />} /></SubRows>}
              </Fragment>
            })}
          </Rows>
          {changedAgents.length > 0 && <Note tone="warn">Choose again for {changedAgents.map(([, choice]) => choice.name).join(', ')} or remove the selection.{' '}
            <Button variant="ghost" size="sm" disabled={starting} onClick={removeChangedAgents}>Remove changed selections</Button></Note>}
          {!plainRoster && <Note>{rosterFailed ? 'Could not read this project’s Agents.' : 'Reading this project’s Agents…'}{' '}
            {rosterFailed && <Button variant="ghost" size="sm" disabled={starting} onClick={() => void refreshPlainAgents()}>Refresh Agents</Button>}</Note>}
          {plainRoster && !plainAgents.length && !pendingAgents.length && !seated.size && <Note>Add work or add an agent after this Team is created.</Note>}</Fieldset>
          <Rows><CheckRow title="Use an isolated checkout" desc="Each agent added gets its own worktree, ports and browser profile, kept after the Team ends." label="Use an isolated checkout" checked={isolated} disabled={locked} onCheckedChange={next => { setIsolated(next); setPlainDryRun(false) }} /></Rows>
        </>}
        {(chosen || plainTeam) && <section className={styles.section} aria-label="Completion and dry run">
        {/* What the fold holds is said on hover, not on a second line: it is
            one click away (AGENTS.md rule 9; blind test round 23). */}
        <div><Button variant="quiet" size="fold" title="Say when the Team is done, and check the agents and inputs before anything starts." aria-expanded={advancedOpen} aria-controls={advancedId} onClick={() => setAdvancedOpen(open => !open)}><DisclosureChevron open={advancedOpen} size="sm" />Completion and dry run</Button></div>
        <div id={advancedId} className={advancedOpen ? styles.section : undefined} hidden={!advancedOpen}>
        <Field label="Done when · optional" error={doneOver ? `${doneOver}.` : undefined}>
          {control => <Input {...control} aria-label="Done when · optional" value={sentence} disabled={locked} onChange={event => { typed.current = true; setSentence(event.target.value); onDoneChange?.(event.target.value); setPlainDryRun(false) }} />}
        </Field>
        <div><Button variant="secondary" size="sm" disabled={starting || openingProject || policyPending || readingAccounts || (!plainTeam && !source)} onClick={dryRun}>Dry run</Button></div>
        {!plainTeam && dryRunOpen && compiled?.format === 'agents' && flow && <section aria-label="Dry run"><SectionHead level="label" name="Dry run" />{!preview && <Note role="status">Checking the agents and inputs…</Note>}<FlowPreviewReport preview={flow} flow={compiled.flow} roster={roster} vars={vars} warnings={flow.problems.filter(one => one.level === 'warning')} includeNotices={false} /></section>}
        {plainTeam && plainDryRun && !selectionProblem && <Note role="status">
          {created
            ? `${seated.size} already added · ${pendingAgents.length} left to add.`
            : `No fixed steps. The Team opens with a board and chat${selectedAgents.size ? ` and ${selectedAgents.size} selected Agent${selectedAgents.size === 1 ? '' : 's'}` : ''}.`}{' '}
          {isolated ? 'Each agent works in its own checkout.' : 'The agents share the project checkout.'}
        </Note>}
        </div></section>}
        {plainTeam && callerProblem && !startProblem && callerProblem !== unlisted && failure(callerProblem)}
        {startProblem && <div ref={startFailureRef} tabIndex={-1}>{failure(startProblem)}</div>}
      </FormStack>
      {everyTime && chosen && <TriggerCreate root={root} opens={{ flow: chosen.id }} onClose={() => setEveryTime(false)} onSaved={() => setEveryTime(false)} />}
    </Dialog>
  )
}
