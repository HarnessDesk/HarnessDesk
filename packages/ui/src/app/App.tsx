import { openCustomizeSkills } from '../state/library-views'
import { MainPages, isMainPage } from './MainPages'
import { destinationForSettings, resolveSection, type Section } from './settings-destination'
import { leaveSkillDetail, type PageDestination } from '../state/destinations'
import { terminalShown, toggleTerminal } from '../components/TerminalToggle'
import { TopBarProvider } from '../panels/top-bar'
import { ShellHostsProvider, ShellOutlets } from '../panels/shell-hosts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { sessionKey, splitSessionKey, type RuntimeId, type SessionKey } from '@harnessdesk/protocol'

import { useLeadName } from '../components/use-lead-name'
import { useLeadPresence } from '../components/LeadAway'
import { usePersonHere } from '../lib/person-here'
import { afterPaint } from '../lib/after-paint'
import { guestPainter } from '../lib/guest-paint'
import { desktop, isDesktop, onOpenGoal, onOpenSession, onPromptLink, onShortcut, setWindowTitle } from '../lib/desktop'
import { useFrontBrowserHandoffs } from '../lib/browser-handoff-front'
import { onWindowReturn } from '../lib/window-return'
import { windowTitleOf } from '../lib/window-title'
import { startTrayUpdates } from '../lib/tray'
import { accountsOnRuntime, hasCompletedTurn } from '../lib/readiness'
import { conversationAt, nextNeedingYou, stepConversation } from '../lib/conversation-order'
import { beginWalk, recordRecent, stepWalk, type RecentWalk } from '../lib/recent-conversations'
import { answersAt, shortcutFor } from '../lib/shortcuts'
import { focusComposer } from '../lib/compose'
import { overlayOpen } from '../lib/overlays'
import { emptyEditor, textKeepsUndo, watchTyping } from '../lib/text-undo'
import { FIND_EVENT } from '../lib/transcript-find'
import { PROMPT_STEP_EVENT } from '../lib/prompt-outline'
import { effectiveWindowMode, requestAskInChat } from '../editor'
import { fixedSubject, rightPanelOverlays } from '../state/workbench'
import { requestChangesFocus } from '../lib/changes-reveal'
import { Workbench } from '../panels/Workbench'
import { ShellProvider } from '../panels/views'
import { DialogBoundary, FaultBoundary, Toaster } from '../design'
import { Notices } from '../components/Notices'
import { PluginReview } from '../components/PluginReview'
import { conversationAttention, useConversationOrder } from '../components/SessionTree'
import { ASSISTANT_INSTALL, AssistantAsk, AssistantProject, useAssistantPage } from '../components/Assistants'
import { InstallPlugin } from '../components/InstallPlugin'
import { RefreshHeldDialog } from '../components/RefreshHeldDialog'
import { PhoneAsk } from '../components/PhoneSettings'
import { CommandQuestion } from '../components/CommandQuestion'
import { CommandPalette } from '../components/CommandPalette'
import { FolderPicker } from '../components/FolderPicker'
import { chooseFolderWith } from '../lib/choose-folder'
import { FrontDoor } from '../components/FrontDoor'
import { CommitDialog } from '../components/GitDialogs'
import { RepositoriesFound } from '../components/RepositoriesFound'
import { NewWorktree } from '../components/NewWorktree'
import { RemoveWorktree } from '../components/RemoveWorktree'
import { SeatSheet } from '../components/SeatSheet'
import { RaceStart } from '../components/RaceStart'
import { projectRootOf } from '../lib/projects'
import { routeFor } from './seat-fixes'
import { closeFocused } from './close-focused'
import { Sidebar } from '../components/Sidebar'
import { SignIn } from '../components/SignIn'
import type { DashboardView } from '../components/Usage'
import { useActiveSession, useSnapshot, useStore } from '../state/context'
import { activeSegmentKey, rowSegmentKey, segmentKey } from '../state/conversation'
import { useTheme } from '../state/theme'

type FolderChoiceOptions = { readonly preserveDraft?: boolean; readonly keepPage?: PageDestination }

/**
 * Where an entry point that names one account lands on the Dashboard.
 *
 * `undefined` — ⌘U, the sidebar's own Dashboard row, ⌘K, the menu bar item —
 * opens across every account, on Overview, the whole story. A runtime named
 * — an account's own "Usage", a fix routed here — is "tell me about this one
 * account", which is what the rail's per-account row used to answer by
 * itself; now that is Plans, scoped. Exported and tested on its own: the
 * mapping is the one part of "every entry point opens the right view" worth
 * a unit rather than a render.
 */
export const dashboardRouteFor = (
  runtime?: RuntimeId,
): { view: DashboardView; scope: RuntimeId | null } =>
  runtime ? { view: 'plans', scope: runtime } : { view: 'overview', scope: null }

/** Control-Tab is the terminal's own while it has focus: the shell gets Tab. */
const inTerminal = (event: KeyboardEvent): boolean =>
  event.target instanceof Element && event.target.closest('.xterm') !== null

const RECENT_ACTIONS: ReadonlySet<string> = new Set(['recent-conversation', 'recent-conversation-forward'])
/** How long a landing is waited for before the next conversation is recorded regardless. */
const LANDING_MS = 3000

/**
 * The application shell.
 *
 * Global shortcuts live here rather than in individual views so they work no
 * matter what has focus. The request card claims its own keys while open.
 */

export const App = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const session = useActiveSession()
  // Callbacks keep only the values they use from this render, not the full
  // session map or active transcript owned by the external store.
  const { workspace, workbench, layout, settingsFor, settingsFocus, leadAvailable, seatFix,
    status, preferencesLoaded, runtimes, usage, accountsByRuntime, accountPrefs, health,
    activeRuntime, hideAccountAddresses, commitFor, newWorktreeFor, removeWorktreeFor, raceStart, seatRefusal } = snapshot
  const { commandQuestion, activeSessionKey } = snapshot
  useEffect(() => {
    if (commandQuestion && commandQuestion.at !== activeSessionKey) store.dismissCommandQuestion(commandQuestion.ask.ask)
  }, [store, commandQuestion, activeSessionKey])
  // Joined to a string, so the menu bar is re-sent when an agent first proves
  // itself, not on every streamed token that changes the session map.
  const provenKey = runtimes.filter(info => hasCompletedTurn(snapshot.sessions, info.id, accountsOnRuntime(accountsByRuntime[info.id], usage, info.id))).map(info => info.id).join('\n')
  const provenRuntimes = useMemo(() => (provenKey ? provenKey.split('\n') as RuntimeId[] : []), [provenKey])
  // The sidebar's order, for the keys that walk it. Read from the model rather
  // than the drawn list, so the keys work with the sidebar folded away.
  const order = useConversationOrder()
  const titleSession = session ? { title: session.title, named: session.named, preview: session.preview } : null
  // A worktree gone from the list since ⌘K asked has nothing left to confirm.
  const removingWorktree = removeWorktreeFor ? snapshot.worktrees.find(entry => entry.path === removeWorktreeFor) ?? null : null
  const leadName = useLeadName()
  // The window's presence follows the person on every page, not only while the Lead is showing.
  useLeadPresence(leadAvailable)
  usePersonHere()
  const editorAvailable = effectiveWindowMode('editor', workbench) === 'editor'
  const editorSubject = editorAvailable ? fixedSubject(workbench.main) : null
  useEffect(() => {
    if (editorSubject) store.touchEditorConversation(editorSubject)
  }, [store, editorSubject])
  // Each explicit import request is consumed once by the retained Library body.
  const projectKey = workspace?.path ?? 'unscoped'
  const [libraryImport, setLibraryImport] = useState({ project: projectKey, intent: 0 })
  if (libraryImport.project !== projectKey) setLibraryImport({ project: projectKey, intent: 0 })
  const libraryImportIntent = libraryImport.project === projectKey ? libraryImport.intent : 0
  const [foldersOpen, setFoldersOpen] = useState(false)
  const folderChoice = useRef<{ readonly resolve: (chosen: boolean) => void; readonly options: FolderChoiceOptions } | null>(null)
  // The front door, opened on one project at a time — from the palette today,
  // and from any other place-scoped entry point that hands over its own
  // resolved `root` rather than opening a chooser of its own. `null` is
  // closed; this is the one instance the app renders for it.
  const [frontDoorRoot, setFrontDoorRoot] = useState<string | null>(null)
  const openFrontDoor = useCallback((root: string) => { setFrontDoorRoot(root) }, [])
  // `true` opens the sign-in page where it thinks best; a runtime id pins it.
  const [signInOpen, setSignInOpen] = useState<boolean | RuntimeId | { readonly again: RuntimeId }>(false)
  const [installAsked, setInstallAsked] = useState<{ readonly id: string; readonly source: string } | null>(null)
  useAssistantPage(useCallback(page => {
    if (page.page === 'signIn') setSignInOpen(page.runtime)
    else if (page.page === 'project') void store.showProject(page.path)
    else setInstallAsked(page)
  }, [store]))
  const [paletteOpen, setPaletteOpen] = useState(false)
  const openPage = useCallback((target: PageDestination) => store.openDestination(target), [store])
  const openSettingsAt = useCallback((section: Section, focus: string | null) => {
    if (section === 'skills') {
      openCustomizeSkills(store, store.getSnapshot().activeRuntime ?? '')
      return
    }
    const target=destinationForSettings(section,focus,store.getSnapshot().leadAvailable)
    openPage(target)
  },[openPage,store])
  const openAgents = useCallback((focus?:string)=>openPage({kind:'agents',id:focus??null}),[openPage])
  const openTeams = useCallback(()=>openPage({kind:'teams',filter:'active'}),[openPage])
  const openUsage = useCallback((runtime?:RuntimeId)=>openPage({kind:'dashboard',...dashboardRouteFor(runtime)}),[openPage])
  useEffect(()=>{
    const open=(event: Event):void=>{ const asked = (event as CustomEvent<{ readonly key: SessionKey | null; readonly whole: boolean; readonly commit?: { readonly root: string; readonly sha: string } } | null>).detail; store.openReview(asked?.key, asked?.whole, asked?.commit) }
    window.addEventListener('harnessdesk:review',open)
    return ()=>window.removeEventListener('harnessdesk:review',open)
  },[store])
  useEffect(() => {
    const open = (): void => setPaletteOpen(true)
    window.addEventListener('harnessdesk:search', open)
    return () => window.removeEventListener('harnessdesk:search', open)
  }, [])
  // The resolved face, for anything that needs telling rather than styling —
  // Sonner paints its own surface and takes the theme as a value.
  const theme = useTheme()
  // The system dialog on the desktop, the in-app picker in the browser build
  // and wherever the system dialog is missing (`chooseFolderWith`). Every way
  // in — the empty page, the composer, ⌘O, the File menu, the palette — comes
  // through here, so the desktop never shows the in-app listing beside it.
  const chooseFolder = useCallback((options: FolderChoiceOptions = {}): Promise<boolean> => chooseFolderWith({
    desktop: isDesktop(),
    pick: () => store.pickWorkspace(options),
    browse: () => new Promise<boolean>(resolve => {
      folderChoice.current?.resolve(false)
      folderChoice.current = { resolve, options }
      setFoldersOpen(true)
    }),
    refuse: message => store.resultNotice('error', message),
  }), [store])

  // The conversations this window has been in, newest first, for Control-Tab.
  // In memory and per window: it is what this window did, not a preference. A
  // walk (Control held, Tab pressed) freezes its own copy, so the conversations
  // it opens on the way do not reorder the list it is stepping through.
  const recent = useRef<readonly string[]>([])
  const walk = useRef<RecentWalk | null>(null)
  // Where a finished walk is going. Each Tab's open is asynchronous, so the
  // conversation it passed through can become the open one after Control is
  // let go; until the one it stopped on arrives, nothing else is recorded.
  const landing = useRef<{ readonly key: string; readonly until: number } | null>(null)
  const activeKey = snapshot.activeSessionKey
  useEffect(() => {
    if (!activeKey || walk.current) return
    const pending = landing.current
    if (pending && Date.now() < pending.until) {
      if (activeSegmentKey(store.getSnapshot().conversationLineages, activeKey) === pending.key) landing.current = null
      return
    }
    landing.current = null
    recent.current = recordRecent(recent.current, activeKey)
  }, [activeKey, store])
  // Letting go of Control ends the walk, and the stop it ended on becomes the
  // most recent, so the next press goes back to where it began.
  useEffect(() => {
    const finish = (): void => {
      const ended = walk.current
      if (!ended) return
      walk.current = null
      const stop = ended.stops[ended.at]!
      recent.current = recordRecent(recent.current, stop)
      if (store.getSnapshot().activeSessionKey !== stop) landing.current = { key: stop, until: Date.now() + LANDING_MS }
    }
    const onKeyUp = (event: KeyboardEvent): void => { if (event.key === 'Control') finish() }
    // A key without Control means Control is up, whatever swallowed its keyup.
    const onKeyDown = (event: KeyboardEvent): void => { if (!event.ctrlKey) finish() }
    const onHidden = (): void => { if (document.visibilityState === 'hidden') finish() }
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('blur', finish)
    return () => {
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('blur', finish)
    }
  }, [store])
  const stepRecent = useCallback((delta: 1 | -1): void => {
    const exists = (key: string): boolean => {
      const held = store.getSnapshot()
      const session = held.sessions.get(key as SessionKey)
      if (session) return session.archived !== true
      // The loaded page of history may hold only an earlier segment of a conversation that changed agents.
      const keys = new Set<string>([key, ...(held.conversationLineages.get(key as SessionKey)?.segments.map(segmentKey) ?? [])])
      return held.history.some(row => keys.has(sessionKey(row.runtime, row.id)))
    }
    const { activeSessionKey, conversationLineages } = store.getSnapshot()
    walk.current ??= beginWalk(recent.current, activeSessionKey, exists, key => activeSegmentKey(conversationLineages, key as SessionKey))
    if (!walk.current) return
    const step = stepWalk(walk.current, delta)
    walk.current = step.walk
    const { runtime, id } = splitSessionKey(step.key as SessionKey)
    void store.openSession(id, { runtime, browsing: true })
  }, [store])

  // Menu commands and in-page shortcuts run the same handlers, so there is one
  // implementation of each action rather than two that can drift.
  const run = useCallback(
    (action: string) => {
      // A menu item may name what it acts on — `sign-in:codex` is the panel's
      // row for one agent, `sign-in` the app menu's item for whichever needs it.
      const [name, subject] = action.split(':')
      if (name?.startsWith('tile-')) {
        window.dispatchEvent(new CustomEvent('hd-side-by-side', { detail: name }))
        return
      }
      const openConversation = (key: string | null): void => {
        if (!key) return
        const { runtime, id } = splitSessionKey(key as SessionKey)
        void store.openSession(id, { runtime, browsing: true })
      }
      const jump = /^conversation-(\d)$/.exec(name ?? '')
      if (jump) {
        openConversation(conversationAt(order, Number(jump[1])))
        return
      }
      // The order lists rows, and a conversation that changed agents keeps its first segment's row.
      const openRow = (): SessionKey | null => {
        const { activeSessionKey, conversationLineages } = store.getSnapshot()
        return activeSessionKey && rowSegmentKey(conversationLineages, activeSessionKey)
      }
      const goToNeedsYou = (): void => {
        const current = store.getSnapshot()
        const next = nextNeedingYou(order, conversationAttention(current, order), openRow())
        if (next) openConversation(next)
        else store.notice('info', 'Nothing needs you right now.')
      }
      // Read as the key is pressed: this handler can be a render behind, and a
      // Forward straight after Back was dropped as if Settings were still open.
      const page = store.getSnapshot().workbench.navigation.current.kind
      switch (name) {
        case 'conversation-needs-you':
          goToNeedsYou()
          return
        case 'conversation-previous':
          openConversation(stepConversation(order, openRow(), -1))
          return
        case 'conversation-next':
          openConversation(stepConversation(order, openRow(), 1))
          return
        case 'recent-conversation':
          stepRecent(1)
          return
        case 'recent-conversation-forward':
          stepRecent(-1)
          return
        case 'new-team': {
          const root = projectRootOf(workspace)
          if (root) openFrontDoor(root)
          else store.notice('warning', 'Open a folder to start one.')
          return
        }
        case 'take-back':
          store.takeBackLast()
          return
        case 'new-session':
          store.newProjectDraft()
          return
        case 'open-folder':
          void chooseFolder()
          return
        case 'toggle-terminal':
          toggleTerminal(store)
          return
        case 'focus-composer': {
          const current = store.getSnapshot()
          if (terminalShown(current) && rightPanelOverlays(current.workbench, current.windowWidth)) {
            // Like Back to Chat, keep the shell and its tabs. The composer
            // becomes focusable once the workbench has removed its inert layer.
            store.toggleWorkPanel()
            requestAnimationFrame(() => {
              const shown = store.getSnapshot()
              if (shown.workbench.navigation.current === current.workbench.navigation.current &&
                  shown.layout.focused === current.layout.focused && shown.activeSessionKey === current.activeSessionKey) {
                focusComposer(shown.layout.focused)
              }
            })
          } else focusComposer(current.layout.focused)
          return
        }
        case 'ask-in-chat':
          requestAskInChat()
          return
        case 'toggle-editor-mode': {
          const current = store.getSnapshot()
          if (effectiveWindowMode('editor', current.workbench) === 'editor') {
            store.setWindowMode(effectiveWindowMode(current.windowMode, current.workbench) === 'editor' ? 'conversation' : 'editor')
          }
          return
        }
        case 'toggle-sidebar':
          store.toggleSidebar()
          return
        case 'nav-back':
          if (page === 'settings') void store.leaveSettings()
          else void store.navigateBack()
          return
        case 'nav-forward':
          if (page !== 'settings') void store.navigateForward()
          return
        case 'show-changes': {
          // Opening Changes by its key takes the keyboard to the file list; Escape there gives it back (#2398).
          const held = document.activeElement
          const returnTo = held instanceof HTMLElement && held !== document.body ? held : null
          store.setDetailsTab('changes')
          const after = store.getSnapshot().workbench
          const subject = fixedSubject(after.main)
          const tool = subject ? after.frameTools[subject] : undefined
          if (subject?.startsWith('session:') && tool?.open && tool.tool === 'changes') requestChangesFocus(subject.slice('session:'.length) as SessionKey, returnTo)
          return
        }
        case 'settings':
          openSettingsAt('general', null)
          return
        case 'zoom-in':
          store.stepTextSize(1)
          return
        case 'zoom-out':
          store.stepTextSize(-1)
          return
        case 'zoom-reset':
          store.stepTextSize(0)
          return
        case 'shortcuts':
          // Help › Keyboard Shortcuts: the page that prints the table above.
          openSettingsAt('shortcuts', null)
          return
        case 'sign-in':
          setSignInOpen((subject as RuntimeId | undefined) ?? true)
          return
        case 'open-usage':
          openUsage(subject as RuntimeId | undefined)
          return
        case 'usage':
          // ⌘U toggles, and always across every agent on Overview — a scoped
          // view is something you ask for by pointing at one.
          if (page === 'dashboard') store.returnToWork()
          else openUsage()
          return
        case 'close-pane':
          if (page !== 'work') store.returnToWork()
          else closeFocused(store, document.activeElement, () => toggleTerminal(store))
          return
        case 'go-to-file': {
          // Editor mode's sidebar tree claims it first; otherwise a Files pane on screen answers, as its button says.
          const editor = effectiveWindowMode(store.getSnapshot().windowMode, store.getSnapshot().workbench) === 'editor'
          const claimed = editor && !window.dispatchEvent(new CustomEvent('harnessdesk:go-to-file', { cancelable: true }))
          if (!claimed) window.dispatchEvent(new CustomEvent('harnessdesk:go-to-file-pane', { cancelable: true }))
          return
        }
        case 'palette':
          setPaletteOpen((value) => !value)
          return
        case 'prompt-previous':
        case 'prompt-next':
          // The conversation the keyboard is in steps to its own message.
          window.dispatchEvent(new CustomEvent(PROMPT_STEP_EVENT, { detail: name === 'prompt-next' ? 'next' : 'previous' }))
          return
        case 'find':
          // The conversation the keyboard is in opens its own bar; where there
          // is none, nothing answers and the key is spent harmlessly.
          window.dispatchEvent(new CustomEvent(FIND_EVENT))
          return
      }
    },
    [store, layout.focused, workspace, order, openFrontDoor, openSettingsAt, openUsage, chooseFolder, stepRecent],
  )

  useEffect(() => onShortcut(run), [run])

  // Menus and dialogs consume Escape first. The former window destinations
  // keep their departure key after those controls have released it.
  useEffect(() => {
    const leavePage = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const target = event.target
      const editing = target instanceof HTMLElement && !target.closest('[inert], [hidden], [data-hidden]')
      if (editing && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value) return
      if (editing && target.closest('[contenteditable="true"]')?.textContent) return
      const current = store.getSnapshot().workbench.navigation.current
      const { kind } = current
      if (kind !== 'settings' && kind !== 'library' && kind !== 'plugins' && kind !== 'dashboard' && kind !== 'changes-review') return
      event.preventDefault()
      if (kind === 'settings') void store.leaveSettings()
      else if (kind === 'library' && current.id !== undefined) leaveSkillDetail(store)
      else store.returnToWork()
    }
    window.addEventListener('keydown', leavePage)
    return () => window.removeEventListener('keydown', leavePage)
  }, [store])

  // A settings page asked for from somewhere deep — the composer's model menu
  // — opens here, where the window state lives, and the request is cleared so
  // closing the window does not reopen it.
  useEffect(() => {
    if (!settingsFor) return
    openSettingsAt(resolveSection(settingsFor, 'runtimes', leadAvailable), settingsFocus)
    store.askSettings(null)
  }, [settingsFor, settingsFocus, store, openSettingsAt])

  // A fix asked for from anywhere — the refusal sheet, an Agent's page, a
  // name card — goes where it is fixed, from here, where the sign-in, the
  // usage window and Settings live (and, once Task 13 lands, the Agents
  // window).
  useEffect(() => {
    const asked = seatFix
    if (!asked) return
    store.askSeatFix(null)
    const route = routeFor(asked.fix, asked.agent)
    if (route.kind === 'signIn') setSignInOpen({ again: route.runtime })
    else if (route.kind === 'usage') openUsage(route.runtime)
    else if (route.kind === 'agent') openAgents(route.agent)
    else openSettingsAt(route.section, route.focus)
  }, [seatFix, store, openSettingsAt, openAgents, openUsage])

  // A clicked macOS notification lands on the conversation it was about.
  useEffect(
    () =>
      onOpenSession(({ runtime, sessionId }) => {
        void store.openSession(sessionId as Parameters<typeof store.openSession>[0], {
          runtime: runtime as RuntimeId,
        })
      }),
    [store],
  )
  useEffect(() => onOpenGoal(({ goal }) => {store.openGoal(goal)}), [store])

  // A prompt link the OS opened fills a new chat's draft, and nothing else.
  // Taken only once the desk can say which projects it has, so a link that
  // started the app waits in the shell rather than resolving against nothing.
  const linksReady = status === 'open' && preferencesLoaded
  useEffect(() => {
    if (!linksReady) return
    return onPromptLink((link) => { void store.fillFromPromptLink(link) })
  }, [linksReady, store])

  /**
   * The menu bar's status item.
   *
   * Sent from here rather than computed in the shell: the renderer already
   * knows what every plan has left and whether an agent has an account, and
   * a second source for the same number is a second number. What it says is
   * decided in `lib/tray.ts`; the shell only draws it.
   */
  useEffect(startTrayUpdates.bind(null, {
    runtimes: runtimes,
    usage: usage,
    accountsByRuntime: accountsByRuntime,
    accountPrefs: accountPrefs,
    health: health,
    activeRuntime: activeRuntime,
    hideAddresses: hideAccountAddresses,
    provenRuntimes,
  }), [
    runtimes,
    usage,
    accountsByRuntime,
    accountPrefs,
    health,
    activeRuntime,
    hideAccountAddresses,
    provenRuntimes,
  ])

  useEffect(() => {
    const open = (): void => { void chooseFolder() }
    window.addEventListener('harnessdesk:browse-folders', open)
    return () => window.removeEventListener('harnessdesk:browse-folders', open)
  }, [chooseFolder])

  // A hand-off brings its page to the front, in the in-app pane only.
  useFrontBrowserHandoffs(snapshot.approvals, snapshot.browserPrefs.placement, store)

  // The desktop shell prepares the named guest before fronted commands.
  // Captures separately ask for the page to be laid out to draw.
  useEffect(() => {
    const bridge = desktop()
    const offShow = bridge?.onBrowserShow?.(({ url, profile }) =>
      store.openBrowser(url === 'about:blank' ? undefined : url, { profile, driven: true })) ?? (() => {})
    const offClose = bridge?.onBrowserClose?.(({ profile }) => store.closeBrowser(profile, { agent: true })) ?? (() => {})
    const painter = guestPainter()
    const offFocus = bridge?.onBrowserFocus?.(({ profile, request, webContentsId, requiresVisible }) => {
      const placement = painter.placement(webContentsId)
      if (placement === 'closed') {
        bridge.browserFocused?.(request, 'The browser page is closed. Open this conversation’s Browser pane and try again.')
        return
      }
      if (placement === 'parked' && requiresVisible) {
        bridge.browserFocused?.(request, 'This conversation’s browser is out of view. Select the conversation and open its Browser pane, then try again.')
        return
      }
      store.focusDrivenBrowserTab(profile)
      // The command targets the guest we just checked. A frame here would be
      // of the desk, and can stop arriving while the guest still takes input.
      bridge.browserFocused?.(request)
    }) ?? (() => {})
    const offPaint = bridge?.onBrowserPaint?.(({ request, webContentsId, on }) => {
      const moved = painter.hold(webContentsId, on)
      if (!on) return
      if (moved) afterPaint(() => bridge.browserPainting?.(request, true))
      else bridge.browserPainting?.(request, false)
    }) ?? (() => {})
    // A download a page started lands in the Downloads folder; the notice
    // says so, and offers the file. Listened for here rather than in the
    // pane, because a download outlives the tab that began it.
    const offDownload =
      bridge?.onBrowserDownload?.((outcome) =>
        store.notice(
          outcome.ok ? 'info' : 'warning',
          outcome.message,
          outcome.ok && bridge.revealDownload
            ? { label: 'Show in Finder', run: () => bridge.revealDownload?.(outcome.path) }
            : undefined,
        ),
      ) ?? (() => {})
    return () => {
      offShow()
      offClose()
      offFocus()
      offPaint()
      painter.releaseAll()
      offDownload()
    }
  }, [store])

  // A window coming back after a while re-asks the agent what it offers —
  // the user may have upgraded it in the meantime, or the vendor added a
  // model — but only when the last answer is old enough to doubt. A runtime
  // that was missing is looked for on every return: the page sent the person
  // to a terminal to install it, and this is them coming back.
  useEffect(() => onWindowReturn(() => {
    void store.refreshCatalogIfStale()
    void store.lookAgainIfMissing()
    void store.loadWaitingDraftOptions()
  }), [store])

  // The window title tracks the session so it is meaningful in Mission Control
  // and the Window menu. Those places cannot ellipsize, and an untitled
  // conversation's label is the user's whole opening message, so it is
  // shortened here rather than left to overrun the menu.
  useEffect(() => {
    setWindowTitle(windowTitleOf(workbench.navigation.current, leadName, titleSession))
  }, [titleSession?.title, titleSession?.named, titleSession?.preview, workbench.navigation.current, leadName])

  // Watched from the start: ⌘Z has to know what was typed before it was pressed.
  useEffect(() => watchTyping(), [])

  // One table decides which chords exist; this dispatches from it, and the
  // Keyboard shortcuts page prints the same rows. Two lists is the
  // arrangement where a page documents a key that stopped working.
  //
  // The whole event goes to `shortcutFor`, not its key and modifiers, because
  // part of the answer is whether anything has already handled it. ⌘[ in the
  // file editor outdents; without that check it would outdent *and* navigate
  // away from the file being edited.
  useEffect(() => {
    // ⌘Z is taken only when there is something to take back. Under a dialog or menu that is only one still on
    // its way: archiving a whole project keeps its menu open until it is done.
    const takeBack = (event: KeyboardEvent): boolean => {
      if (event.repeat || event.isComposing || !store.takeBackLast(overlayOpen())) return false
      event.preventDefault()
      return true
    }
    // The shell keeps Ctrl+J. Take Command+J before xterm can consume it.
    const beforeFocusedControl = (event: KeyboardEvent): void => {
      const action = shortcutFor(event)?.action
      if (action === 'focus-composer' && event.metaKey && inTerminal(event)) {
        event.preventDefault()
        event.stopPropagation()
        run(action)
        return
      }
      if (action === 'take-back' && emptyEditor(event.target) && takeBack(event)) {
        event.stopPropagation()
        return
      }
      // Reset the window before a focused editor or terminal claims the key.
      if (action !== 'zoom-reset') return
      event.preventDefault()
      run(action)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = shortcutFor(event)
      if (!shortcut) return
      if (!answersAt(shortcut, event.target)) return
      if (shortcut.action === 'focus-composer' && !event.metaKey && inTerminal(event)) return
      // Control-Tab is focus traversal wherever a dialog or menu is open, and
      // the terminal's own Tab. Neither is ours to take. A held key does not
      // spin through the list: one press is one step.
      if (RECENT_ACTIONS.has(shortcut.action)) {
        if (!walk.current && (inTerminal(event) || overlayOpen())) return
        if (event.repeat) { event.preventDefault(); return }
      }
      // Text with something to undo keeps the key, and so does a press with nothing to take back.
      if (shortcut.action === 'take-back') {
        if (!textKeepsUndo(event.target)) takeBack(event)
        return
      }
      if (shortcut.action === 'ask-in-chat') {
        if (requestAskInChat()) event.preventDefault()
        return
      }
      event.preventDefault()
      run(shortcut.action)
    }
    window.addEventListener('keydown', beforeFocusedControl, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', beforeFocusedControl, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [run, store])

  const [leftFilter, setLeftFilter] = useState('')
  const current=workbench.navigation.current
  const pageActive=current.kind!=='work' && isMainPage(current.kind, leadAvailable)
  const settingsSection:Section|null=current.kind!=='settings'?null:current.route.kind==='section'?current.route.section
    :current.route.kind==='project'?'workspaces':current.route.kind==='skill'?'skills':'runtimes'
  const renderLeftColumn=()=><FaultBoundary part="sidebar" size="area" subject={settingsSection===null?'work':'settings'} content={snapshot.history}><Sidebar active
    listFilter={{value:leftFilter,onChange:setLeftFilter}} sessionsOwner
    onOpenSettings={section=>openSettingsAt(section??'runtimes',null)} onOpenLibrary={()=>openSettingsAt('library',null)}
    onOpenAgents={()=>openAgents()} onOpenTeams={openTeams} onOpenFlows={()=>openPage({kind:'flows',root:null,id:null,origin:null})} onOpenUsage={openUsage} onBrowseFolders={chooseFolder}
    onSignIn={runtime=>setSignInOpen(runtime??true)} onSearch={()=>setPaletteOpen(true)}
    activeDestination={pageActive && current.kind!=='settings' && current.kind!=='changes-review' && current.kind!=='app'?current.kind
      :null}
    activeApp={pageActive && current.kind==='app'?current.id:null}
    settings={pageActive && settingsSection?{section:settingsSection,onSection:section=>openSettingsAt(section,null),
      onBack:()=>{void store.leaveSettings()}}:undefined}/></FaultBoundary>
  // One boundary for the dialogs the window opens: they come one at a time, and which are open says what it is about.
  const dialogsOpen = JSON.stringify([foldersOpen, commitFor, newWorktreeFor, removingWorktree?.path, raceStart !== null, snapshot.pluginReview?.manifestDigest,
    seatRefusal !== null, paletteOpen, frontDoorRoot, signInOpen, installAsked?.id])
  const closeFolders = (chosen = false): void => {
    setFoldersOpen(false)
    folderChoice.current?.resolve(chosen)
    folderChoice.current = null
  }
  const closeDialogs = (): void => {
    closeFolders()
    if (commitFor) store.askCommit(null)
    if (newWorktreeFor) store.askNewWorktree(null)
    if (removeWorktreeFor) store.askRemoveWorktree(null)
    if (raceStart) store.closeRaceStart(true)
    if (snapshot.pluginReview) store.closePluginReview()
    if (seatRefusal) store.dismissSeatRefusal()
    setPaletteOpen(false)
    setFrontDoorRoot(null)
    setSignInOpen(false)
    setInstallAsked(null)
  }
  const frameOwner=(pageActive?`destination:${current.kind}`:null)
  return (
    /* One shell, one set of actions — including retained main pages. A project page lives in Settings, and its Agent
       rows must reach the same window as the left menu rather than falling
       outside the provider into its inert default. */
    <ShellProvider
      actions={{
        chooseProject: chooseFolder,
        signIn: (runtime) => setSignInOpen(runtime ?? true),
        openUsage,
        openRuntimes: () => openSettingsAt('runtimes', null),
        openAddRuntime: () => openPage({ kind: 'settings', route: { kind: 'add-runtime' } }),
        openAgents,
        reviewImports: () => {
          setLibraryImport(current => ({project:projectKey,intent:(current.project===projectKey?current.intent:0)+1}))
          openSettingsAt('library', null)
        },
      }}
    >
    <TopBarProvider><ShellHostsProvider><div className="hd-shell">
      <div className="hd-shellBody">
          <Workbench sidebar={renderLeftColumn()} pageActive={pageActive}
            pages={<MainPages key={workspace?.path??'unscoped'}
              onSignIn={runtime=>setSignInOpen(runtime)} onNewTeam={chosen=>{const root=chosen??projectRootOf(workspace);if(root)openFrontDoor(root)}} onChooseFolder={()=>{void chooseFolder(current.kind === 'teams' ? { keepPage: current } : {})}} libraryImportIntent={libraryImportIntent}/>} />
      </div>
      {/* Results, and failures the store could not say in place, as toasts:
          `Notices` hands the store's queue to the one toaster. Standing
          notices are drawn where they are about — the composer, the strip
          above the panes, the sidebar's foot — never floated over a pane. */}
      <Notices />
      {commandQuestion && commandQuestion.at === activeSessionKey && (
        <DialogBoundary subject={commandQuestion.ask.ask} onClose={() => { void store.answerCommand(commandQuestion.ask.ask, false) }}><CommandQuestion ask={commandQuestion.ask} label={commandQuestion.label} answer={yes => {
          if (commandQuestion.at === store.getSnapshot().activeSessionKey) void store.answerCommand(commandQuestion.ask.ask, yes)
        }} /></DialogBoundary>
      )}
      <RefreshHeldDialog />
      <PhoneAsk />
      <AssistantAsk />
      <AssistantProject />
      <Toaster theme={theme} />
      <DialogBoundary subject={dialogsOpen} onClose={closeDialogs}>
      {foldersOpen && <FolderPicker onChoose={path => store.openWorkspace(path, { ...folderChoice.current?.options, chosen: true, added: true })} onClose={closeFolders} />}
      {/* One mount for a dialog three places raise: the sidebar's worktree
          menu, a project's context menu, and ⌘K. */}
      {commitFor && <CommitDialog root={commitFor} onDone={(done) => {
        store.askCommit(null)
        if (done) void store.loadWorkspaces()
      }} />}
      {/* The first time a folder that holds several repositories opens: which of them make up the project. It asks about
          the folder that was opened, not about a repository found inside it. */}
      <DialogBoundary subject={projectRootOf(workspace)}><RepositoriesFound root={projectRootOf(workspace)} /></DialogBoundary>
      {newWorktreeFor && (
        <NewWorktree
          root={newWorktreeFor}
          onClose={() => store.askNewWorktree(null)}
        />
      )}
      {removingWorktree && <RemoveWorktree worktree={removingWorktree} onClose={() => store.askRemoveWorktree(null)} />}
      {/* /race opens dialog state only; the store no longer picks a second
          runtime or creates two drafts itself — see AppStore.raceAgents. */}
      {raceStart && projectRootOf(workspace) && (
        <RaceStart
          root={projectRootOf(workspace)!}
          task={raceStart.task}
          onClose={(cancelled, words) => store.closeRaceStart(cancelled, words)}
        />
      )}
      {/* A save from the command line whose plugin now asks for something new: the same dialog as any update. */}
      <PluginReview />
      {/* One mount for the sheet every door that starts an Agent can raise. */}
      {seatRefusal && (
        <SeatSheet
          refusal={seatRefusal}
          onClose={() => store.dismissSeatRefusal()}
          onFix={(fix) => {
            const agent = seatRefusal?.agent ?? ''
            store.dismissSeatRefusal()
            store.askSeatFix(fix, agent)
          }}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          host={{
            close: () => setPaletteOpen(false),
            chooseFolder,
            openSettings: (section, focus) => openSettingsAt(section, focus ?? null),
            openUsage: () => openUsage(),
            openAgents,
            openTeams,
            openFlows: () => openPage({ kind: 'flows', root: null, id: null, origin: null }),
            openFrontDoor,
            nextNeedsYou: () => run('conversation-needs-you'),
          }}
        />
      )}
      {frontDoorRoot && (
        <FrontDoor
          context={{ kind: 'project', root: frontDoorRoot }}
          onClose={() => setFrontDoorRoot(null)}
          onStarted={(execution) => {
            store.openGoal(execution.goal)
            setFrontDoorRoot(null)
          }}
        />
      )}
      {signInOpen && (
        <SignIn
          {...(typeof signInOpen === 'string' ? { runtime: signInOpen } : typeof signInOpen === 'object' ? { runtime: signInOpen.again, again: true } : {})}
          onClose={() => setSignInOpen(false)}
        />
      )}
      {installAsked && <InstallPlugin key={installAsked.id} suggested={installAsked.source} reason={ASSISTANT_INSTALL} onClose={() => setInstallAsked(null)} />}
      </DialogBoundary>
      <ShellOutlets activeOwner={frameOwner} hostOwner={pageActive?'work':undefined} />
    </div></ShellHostsProvider></TopBarProvider>
    </ShellProvider>
  )
}
