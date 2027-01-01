import type { LibraryViewSection } from './library-views'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

import {
  splitSessionKey,
  type AccountStatus,
  type RuntimeHealth,
  type RuntimeId,
  type RuntimeInfo,
  type Session,
  type SessionKey,
  type SessionQueue,
} from '@harnessdesk/protocol'

import { shownAccountLabel } from '../lib/accounts'
import { followAccountTurnProof, rememberAccountTurnProof } from '../lib/account-turn-proof'
import { alike, useKept } from '../lib/use-kept'
import { draftsOf, type Drafts } from './drafts'
import type { PaneId, PaneView } from './layout'
import { focusedMount, mountedView } from './workbench'
import type { AppSnapshot, AppStore } from './store'

/**
 * Store access.
 *
 * `useSyncExternalStore` rather than a reducer in context: the store is already
 * an external source of truth fed by a socket, and this is the API React
 * provides for exactly that shape.
 */

const StoreContext = createContext<AppStore | null>(null)

export const StoreProvider = ({
  store,
  children,
}: {
  store: AppStore
  children: ReactNode
}) => {
  rememberAccountTurnProof(store)
  useEffect(() => followAccountTurnProof(store), [store])
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>
}

/** Standalone editor specimens can render with defaults outside the application. */
export const useOptionalStore = (): AppStore | null => useContext(StoreContext)

export const useStore = (): AppStore => {
  const store = useContext(StoreContext)
  if (!store) throw new Error('useStore must be used inside a StoreProvider')
  return store
}

/** The store's drafts, and how often the desk's kept ones came in: a box drawn before they do reads its own again then. */
export const useDrafts = (): { readonly drafts: Drafts; readonly adopted: number } => {
  const drafts = draftsOf(useStore())
  return { drafts, adopted: useSyncExternalStore(drafts.onAdopted, () => drafts.adopted) }
}

type SnapshotSource = Pick<AppStore, 'subscribe' | 'getSnapshot'>
const StillContext = createContext<SnapshotSource | null>(null)
const noStillSubscription = () => () => {}

/**
 * While `still`, what is drawn below keeps the snapshot of the moment it was
 * set, and hears of no other. For what is in the document and out of sight: a
 * long chat's turns each read the snapshot in a dozen places, and every word of
 * an answer is a new one. Drawn again with the current snapshot once it is not.
 */
export const Still = ({ still, children }: { readonly still: boolean; readonly children: ReactNode }) => {
  const store = useStore()
  const source = useMemo<SnapshotSource | null>(() => {
    if (!still) return null
    const snapshot = store.getSnapshot()
    return { subscribe: noStillSubscription, getSnapshot: () => snapshot }
  }, [still, store])
  return <StillContext.Provider value={source}>{children}</StillContext.Provider>
}

const useSnapshotSource = (): SnapshotSource => {
  const store = useStore()
  return useContext(StillContext) ?? store
}

export const useSnapshot = (): AppSnapshot => {
  const source = useSnapshotSource()
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

const noStoreSubscription = () => () => {}
/**
 * How to write an account a row names (`shownAccountLabel`): as written, or
 * by name only while Hide account addresses is on. Outside a store — a design
 * board — nothing is hidden.
 */
export const useAccountLabel = (): ((runtime: RuntimeId, label: string) => string) => {
  const store = useOptionalStore()
  const read = useCallback(() => store?.getSnapshot() ?? null, [store])
  const snapshot = useSyncExternalStore(store?.subscribe ?? noStoreSubscription, read, read)
  return useCallback((runtime, label) => (snapshot ? shownAccountLabel(runtime, label, snapshot) : label), [snapshot])
}

const noLibraryViewSubscription = () => () => {}
/** Library choices change independently of sessions, inbox reconciliation and chrome. */
export const useLibraryView = (section: LibraryViewSection) => {
  const store = useStore()
  const getView = useCallback(() => {
    const view = store.libraryView?.(section)
    return view && typeof view.query === 'string' ? view : null
  }, [store, section])
  return useSyncExternalStore(store.subscribeLibraryViews ?? noLibraryViewSubscription, getView, getView)
}

/** Selects a slice, re-rendering only when the selected value changes identity. */
export const useSelect = <T,>(select: (snapshot: AppSnapshot) => T): T => {
  const snapshot = useSnapshot()
  return useMemo(() => select(snapshot), [snapshot, select])
}

/** Selects an external-store slice and keeps its previous identity while equal. */
export const useSnapshotSelector = <T,>(
  select: (snapshot: AppSnapshot) => T,
  equal: (left: T, right: T) => boolean = Object.is,
  // A subscription may read a new snapshot before the parent passes its new props.
  input?: unknown,
): T => {
  const source = useSnapshotSource()
  const selectRef = useRef(select)
  const equalRef = useRef(equal)
  const cached = useRef<{ snapshot: AppSnapshot; input: unknown; value: T } | null>(null)
  selectRef.current = select
  equalRef.current = equal

  const getSelection = useCallback(() => {
    const snapshot = source.getSnapshot()
    const previous = cached.current
    if (previous && Object.is(previous.snapshot, snapshot) && Object.is(previous.input, input)) return previous.value

    const next = selectRef.current(snapshot)
    if (previous && equalRef.current(previous.value, next)) {
      cached.current = { snapshot, input, value: previous.value }
      return previous.value
    }
    cached.current = { snapshot, input, value: next }
    return next
  }, [source, input])

  return useSyncExternalStore(source.subscribe, getSelection, getSelection)
}

/**
 * The selected runtime's own description of itself.
 *
 * Every string the interface says *about* the runtime comes from here. A
 * fallback exists only so the shell renders during the moment before the host
 * has answered; it is deliberately generic rather than Codex-flavoured, because
 * a plausible-looking wrong default is worse than an obviously empty one.
 */
/**
 * The runtime the surrounding code should describe. Inside a pane that shows
 * a conversation, that is the conversation's own runtime — a Claude Code
 * session sitting beside a Codex one must render Claude Code's
 * words, capabilities and sign-in story, not the active runtime's. Outside a
 * pane, or in an empty one, it is the active runtime.
 */
export const useRuntime = (): RuntimeInfo => {
  const snapshot = useSnapshot()
  const pane = useContext(PaneContext)
  const paneRuntime =
    pane?.sessionKey != null ? splitSessionKey(pane.sessionKey).runtime : null
  return useMemo(() => {
    const wanted = paneRuntime ?? snapshot.activeRuntime
    const found = snapshot.runtimes.find((entry) => entry.id === wanted)
    return found ?? snapshot.runtimes[0] ?? FALLBACK_RUNTIME
  }, [snapshot.runtimes, snapshot.activeRuntime, paneRuntime])
}

/**
 * The health of the runtime `useRuntime()` names — the pane's own, not the
 * default agent's.
 *
 * `snapshot.health` is the default agent's alone, and a pane on another
 * agent that read it drew the wrong agent's state under its own name: a
 * member column for a healthy Codex said "Codex isn't available" because the
 * default, Gemini, had exited. Every runtime's health is kept by id; this
 * reads that, and falls back to the singular slot only for the default,
 * which is the one runtime the slot is about.
 */
export const useRuntimeHealth = (): RuntimeHealth | null => {
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  return (
    snapshot.healthByRuntime[runtime.id] ??
    (runtime.id === snapshot.activeRuntime ? snapshot.health : null)
  )
}

/** The same, for the account status: the pane's runtime, never the default's. */
export const useRuntimeAccount = (): AccountStatus | null => {
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  return (
    snapshot.accountsByRuntime[runtime.id] ??
    (runtime.id === snapshot.activeRuntime ? snapshot.account : null)
  )
}

const FALLBACK_RUNTIME: RuntimeInfo = {
  id: '' as RuntimeInfo['id'],
  name: 'No runtime',
  capabilities: {
    sessionEnvironment: false,
    resume: false,
    fork: false,
    steer: false,
    interrupt: false,
    listHistory: false,
    searchHistory: false,
    imageInput: false,
    mcp: false,
    skills: false,
    plans: false,
    reasoning: false,
    metered: false,
    account: false,
    goals: false,
    undo: false,
    compaction: false,
    memory: false,
    review: false,
    extensionStore: false,
    hooks: false,
    pluginTools: false,
    instructions: false,
    backgroundTasks: false,
    perToolMcpApproval: false,
    archiveHistory: false,
  nameHistory: false,
    deleteHistory: false,
  },
  presentation: { name: 'No runtime' },
}

/**
 * Which pane a component is rendered in, and which conversation that pane
 * shows. Components inside a pane — the transcript, the composer, the
 * approval card — read their own pane's conversation; components outside
 * one — the details column, the commands — read the focused pane's.
 */
export interface PaneScope {
  readonly paneId: PaneId
  /** Keyboard target may be a retained tool while provenance stays with its original pane. */
  readonly keyboardMountId?: string
  readonly view: PaneView
  readonly sessionKey: SessionKey | null
}

const PaneContext = createContext<PaneScope | null>(null)

/**
 * Whether the keyboard is in this part of a focused mount. A mount that
 * holds several conversations at once — Side by side's tiles — is one
 * focused pane to the app, so each tile says here whether it is the one the
 * keys go to; a tile that is not (or is hidden) reads as unfocused to every
 * consumer of `useIsFocusedPane`: its composer takes no compose events and
 * its approvals answer no keys and take no focus. Unset is "no opinion".
 */
export const KeyboardHereContext = createContext<boolean | null>(null)

const sameScope = (one: PaneScope, other: PaneScope): boolean =>
  one === other || (alike(one.view, other.view) && alike({ ...one, view: null }, { ...other, view: null }))

export const PaneProvider = ({ scope, children }: { scope: PaneScope; children: ReactNode }) => (
  <PaneContext.Provider value={useKept(scope, sameScope)}>{children}</PaneContext.Provider>
)

export const usePane = (): PaneScope | null => useContext(PaneContext)

/** The conversation this component is about: its pane's, or the focused pane's. */
export const useSessionKey = (): SessionKey | null => {
  const pane = useContext(PaneContext)
  const snapshot = useSnapshot()
  return pane ? pane.sessionKey : snapshot.activeSessionKey
}

export const useActiveSession = (): Session | null => {
  const key = useSessionKey()
  const snapshot = useSnapshot()
  return key ? (snapshot.sessions.get(key) ?? null) : null
}

/** What this component's conversation has waiting, or null when nothing is. */
export const useQueue = (): SessionQueue | null => {
  const key = useSessionKey()
  const snapshot = useSnapshot()
  return key ? (snapshot.queues.get(key) ?? null) : null
}

/**
 * Whether this component's mount is the one shortcuts and the composer target.
 *
 * `layout.focused` alone was wrong for half the app the moment a panel could
 * hold a conversation: docked focus lives in `workbench.focus`, so a docked
 * transcript read as permanently unfocused and its composer quietly ignored
 * every `harnessdesk:compose` event. One helper answers for both.
 *
 * TeamRoomPane member columns mount with a synthetic paneId formatted as
 * `${mount.id}:${key}` (or `team-room:${key}`). Stripping the session key
 * suffix maps the column back to its enclosing mount so shortcuts, auto-focus
 * and compose events work within room columns (#381). Standalone room mounts
 * without an enclosing workbench mount evaluate as focused by default.
 */
export const isFocusedPane = (pane: PaneScope | null, workbench: AppSnapshot['workbench']): boolean => {
  if (!pane) return true
  if (workbench.navigation.current.kind !== 'work'
    && (pane.view.kind === 'conversation' || pane.view.kind === 'room')) return false
  const focused = focusedMount(workbench)
  const rootId = pane.paneId.includes(':') ? pane.paneId.split(':')[0] : pane.paneId
  return focused === pane.keyboardMountId || focused === rootId || focused === pane.paneId || rootId === 'team-room'
}

export const useIsFocusedPane = (): boolean => {
  const pane = useContext(PaneContext)
  const snapshot = useSnapshot()
  if (useContext(KeyboardHereContext) === false) return false
  return isFocusedPane(pane, snapshot.workbench)
}

/**
 * Whether an approval asked in this mount answers to the keyboard (#2382).
 *
 * The focused mount, as for every shortcut — and also the main area's focused
 * pane while a docked panel that holds no conversation (Changes, a terminal, a
 * browser) has the focus. A side panel is a tool beside the conversation, not
 * another agent asking, so it must not leave the conversation's request
 * with no keyboard at all. A docked conversation or room keeps the keys to
 * itself, so two agents asking at once still never share one Escape.
 */
export const answersApprovalKeys = (pane: PaneScope | null, workbench: AppSnapshot['workbench']): boolean => {
  if (isFocusedPane(pane, workbench)) return true
  if (!pane || workbench.focus === null) return false
  const docked = mountedView(workbench, workbench.focus)
  if (!docked || docked.view.kind === 'conversation' || docked.view.kind === 'room') return false
  return isFocusedPane(pane, { ...workbench, focus: null })
}

export const useAnswersApprovalKeys = (): boolean => {
  const pane = useContext(PaneContext)
  const snapshot = useSnapshot()
  if (useContext(KeyboardHereContext) === false) return false
  return answersApprovalKeys(pane, snapshot.workbench)
}
