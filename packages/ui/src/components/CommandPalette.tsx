import {
  Button,
  DialogRoot,
  PopoverGroupLabel,
  Tabs,
  TabsList,
  TabsTrigger,
  Text,
  CommandPalettePanel,
  CommandPaletteSearch,
  CommandPaletteControls,
  CommandPaletteDivider,
  CommandPaletteResults,
  CommandPaletteResult,
  CommandPaletteEmpty,
  CommandPaletteFooter,
  CommandPaletteKeyHint,
  AppMark,
} from '../design'
import { useEffect, useMemo, useRef, useState } from 'react'

import { sessionKey, type FileMatch, type SessionSummary, type TranscriptHit } from '@harnessdesk/protocol'

import { runtimeLabel } from '../lib/accounts'
import { workspaceForActions } from '../lib/chats'
import { folderName, newSessionRootOf, projectGroupRootOf } from '../lib/projects'
import { contributionsHere, scopeHere } from '../lib/contributions'
import { brandOf } from '../lib/identity'
import { firstReason, inForce, markFor, seatTaken } from '../lib/agents'
import { extractHit, highlightAll, type HighlightSpan } from '../lib/search-highlight'
import { askFindIn } from '../lib/transcript-find'
import { firstAsk, indexedSessionLabel } from '../lib/sessions'
import { projectNamer, seatProjectsOf } from '../lib/projects'
import { handOverToComposer } from '../lib/compose'
import { mergeBackOffer } from '../lib/merge-back-offer'
import { availableCommands } from '../state/commands'
import { installedApps } from '../state/app-pages'
import { useSnapshot, useStore } from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import { sidebarPlacement } from '../state/workbench'
import {
  AgentIcon,
  HookIcon,
  BellIcon,
  LeadIcon,
  ServerIcon,
  ArchiveIcon,
  FlowIcon,
  FolderIcon,
  BranchIcon,
  DiffIcon,
  FileIcon,
  FilterIcon,
  FolderOpenIcon,
  LibraryIcon,
  IssueIcon,
  ModelIcon,
  PluginIcon,
  PlusIcon,
  SessionIcon,
  SidebarIcon,
  SlashIcon,
  SlidersIcon,
  StashIcon,
  TeamIcon,
  UsageIcon,
  UserIcon,
  MobileIcon,
  MergeIcon,
  TrashIcon,
} from './Icons'
import { RuntimeMark } from './RuntimeBrandIcons'
import { summonable } from '../panels/views'
import { showTerminal, terminalShown, toggleTerminal } from './TerminalToggle'
import { workFolderGone } from '../lib/terminal-scope'
import { chordParts, SHORTCUTS } from '../lib/shortcuts'
import type { Section } from './Settings'
import { useProjectList } from './SessionTree'
import { hasEveryWord, meaningfulWords } from '../lib/search-words'

const TERMINAL_CHORD = chordParts(SHORTCUTS.find(one => one.action === 'toggle-terminal')!).map(key => key === '⌃' ? 'Ctrl' : key).join(' + ')

/**
 * Every settings page ⌘K can open, by the name on its nav row, except the
 * Archive, which the Actions group offers under its own name: people type what
 * they want back, not where it is filed. Profile's nav row carries your own
 * name rather than the page's, so here it is "Profile", found by the words
 * someone looking for their picture would type. The list used to hold four of
 * the fourteen, so "Appearance" typed into the palette found nothing while
 * "Settings › Preferences" opened a page nobody had called that. It is keyed by
 * section now, so a page added to Settings and left out here doesn't compile
 * (#104).
 */
const SETTINGS_PAGE: Record<Exclude<Section, 'archive'>, { label: string; icon: React.ReactNode; keywords: string }> = {
  lead: { label: 'Lead', icon: <LeadIcon size={14} />, keywords: 'lead dex lex provider key allowances' },
  machines: { label: 'Machines', icon: <StashIcon size={14} />, keywords: 'ssh remote machine server linux' },
  phone: { label: 'Mobile', icon: <MobileIcon size={14} />, keywords: 'phone iphone pair qr code mobile devices remove use apps' },
  runtimes: { label: 'Runtimes', icon: <ServerIcon size={14} />, keywords: 'runtimes installed agents accounts sign in' },
  profile: { label: 'Account', icon: <UserIcon size={14} />, keywords: 'profile account nickname display name account name picture photo identity' },
  general: { label: 'General', icon: <SlidersIcon size={14} />, keywords: 'general desk name rename this desk backup restore diagnostics data' },
  appearance: { label: 'Appearance', icon: <SlidersIcon size={14} />, keywords: 'appearance app icon dock icon artwork avatar theme dark light palette accent font code editor' },
  notifications: { label: 'Notifications', icon: <SlidersIcon size={14} />, keywords: 'notifications banners alerts mute' },
  shortcuts: { label: 'Keyboard shortcuts', icon: <SlidersIcon size={14} />, keywords: 'keyboard shortcuts keys bindings' },
  storage: { label: 'Storage', icon: <FolderIcon size={14} />, keywords: 'storage disk space clean up worktrees cache' },
  history: { label: 'Imported', icon: <ArchiveIcon size={14} />, keywords: 'history imported import other agents past conversations' },
  workspaces: { label: 'Workspaces', icon: <SlidersIcon size={14} />, keywords: 'workspaces folders projects worktrees' },
  models: { label: 'Models', icon: <SlidersIcon size={14} />, keywords: 'models endpoints presets routes' },
  skills: { label: 'Skills', icon: <SlidersIcon size={14} />, keywords: 'skills commands hooks' },
  extensions: { label: 'Extensions', icon: <SlidersIcon size={14} />, keywords: 'extensions mcp servers apps' },
  hooks: { label: 'Hooks', icon: <HookIcon size={14} />, keywords: 'hooks runtime events lifecycle' },
  library: { label: 'Customize', icon: <LibraryIcon size={14} />, keywords: 'library skills mcp servers import capabilities across agents' },
  plugins: { label: 'Customize · Plugins', icon: <PluginIcon size={14} />, keywords: 'plugins tools capabilities' },
  permissions: { label: 'Permissions', icon: <SlidersIcon size={14} />, keywords: 'permissions approvals sandbox rules deny allow' },
  computer: { label: 'Computer use', icon: <SlidersIcon size={14} />, keywords: 'computer native mac apps accessibility screen recording allow deny' },
  simulator: { label: 'Simulator', icon: <ModelIcon size={14} />, keywords: 'simulator ios iphone ipad xcode runtime devices default boot' },
  browser: { label: 'Browser', icon: <SlidersIcon size={14} />, keywords: 'browser pane window profile cookies' },
}
const SETTINGS_PAGES = (Object.keys(SETTINGS_PAGE) as Exclude<Section, 'archive'>[]).filter(section => section !== 'skills').map((section) => ({ section, ...SETTINGS_PAGE[section] }))

/**
 * ⌘K: everything the app can do, one keystroke away.
 *
 * Sessions, files, agents, commands, and the actions that otherwise live in
 * menus — found by typing, run with Enter. The point is speed without
 * chrome: nothing here is new capability, it is every existing one reachable
 * without hunting. Files come through the runtime's own search, the way `@`
 * in the composer does, so the palette ranks them as the agent would.
 */

export interface PaletteHost {
  readonly openSettings: (section: Section, focus?: string) => void
  readonly openUsage: () => void
  readonly chooseFolder: () => void
  /** Opens the Agents window — the left-menu screen, never Settings — on one Agent, or the overview. */
  readonly openAgents: (agent?: string) => void
  /** Opens the Teams destination. */
  readonly openTeams?: () => void
  /** Opens the Flows library, the sidebar's Flows. */
  readonly openFlows?: () => void
  /** Opens the front door on the given project — the same chooser `NewSessionChoice` opens, one call up. */
  readonly openFrontDoor: (root: string) => void
  /** Goes to the next conversation waiting on you, or says nothing is. */
  readonly nextNeedsYou?: () => void
  readonly close: () => void
}

type PaletteFilter = 'All' | 'Sessions' | 'Projects' | 'Teams' | 'Agents' | 'Files' | 'Commands'
type EntryFilter = Exclude<PaletteFilter, 'All'>
const PALETTE_FILTERS: readonly PaletteFilter[] = ['All', 'Sessions', 'Projects', 'Teams', 'Agents', 'Files', 'Commands']

interface Entry {
  readonly id: string
  readonly group: 'Actions' | 'Agents' | 'Runtimes' | 'Sessions' | 'Recents' | 'Projects' | 'Teams' | 'Files' | 'Commands' | 'Messages'
  readonly filter?: EntryFilter
  readonly label: string
  /** Query matches in the visible label, rather than a secondary transcript line. */
  readonly labelMatches?: readonly HighlightSpan[]
  readonly title?: string
  /** Shown on hover like `title`, but never matched: a full path would match nearly any query. */
  readonly where?: string
  readonly disabled?: string
  readonly hint?: string
  readonly shortcut?: string
  readonly related?: boolean
  /** Transcript match ranking remains useful when a title hit suppresses its duplicate snippet. */
  readonly contentMatch?: boolean
  /** A line from the content where the query matched, for inline display. */
  readonly matchLine?: string
  /** Start offset of the match within `matchLine`. */
  readonly matchStart?: number
  /** End offset of the match within `matchLine`. */
  readonly matchEnd?: number
  readonly icon: React.ReactNode
  readonly keywords?: string
  readonly run: () => void
}

const GROUP_FILTER: Record<Entry['group'], EntryFilter | null> = {
  Actions: null,
  Agents: 'Agents',
  Runtimes: 'Agents',
  Sessions: 'Sessions',
  Recents: 'Sessions',
  Projects: 'Projects',
  Teams: 'Teams',
  Files: 'Files',
  Commands: 'Commands',
  Messages: 'Commands',
}

const filterOf = (entry: Entry): EntryFilter | null => entry.filter ?? GROUP_FILTER[entry.group]

/**
 * How well an entry answers the query. A substring anywhere in the label,
 * keywords or hint counts, earliest best. A query of several words — a
 * sentence describing what the person wants, such as "have another agent
 * review the work" — also counts when each word that means something appears
 * somewhere in them, below any whole-phrase match. A scattered subsequence
 * counts only in the label, and only when at least two letters sit together —
 * "pong" must not surface "Start with OPeNAI" by letters alone.
 */
/** Slash commands come below the app's own entries unless the query asks for one. */
const agentTier = (entry: { readonly group: string }, needle: string): number =>
  (entry.group === 'Commands' || entry.group === 'Messages') && !needle.startsWith('/') ? 1 : 0

/** A group whose name alone does not say what choosing one of its rows does. */
const GROUP_HEADER: Partial<Record<string, string>> = {
  /* An agent's slash command goes to it as a message: under "Commands" it read as the app's own (mara-48). */
  Messages: 'Messages to the agent',
}

const score = (query: string, label: string, extra: string, fuzzy: boolean): number => {
  if (!query) return 1
  const needle = query.toLowerCase()
  const inLabel = label.toLowerCase().indexOf(needle)
  if (inLabel === 0) return 100
  if (inLabel > 0) return 80 - Math.min(inLabel, 40)
  const inExtra = extra.toLowerCase().indexOf(needle)
  if (inExtra >= 0) return 30
  const words = meaningfulWords(needle)
  if (words.length > 1 && hasEveryWord(`${label} ${extra}`, words)) return 25
  if (!fuzzy) return 0
  const haystack = label.toLowerCase()
  let at = 0
  let last = -2
  let pairs = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, at)
    if (found === -1) return 0
    if (found === last + 1) pairs += 1
    last = found
    at = found + 1
  }
  return pairs > 0 ? 5 + pairs : 0
}

/**
 * Where an entry's title puts it among its own kind: 0 for the title typed in
 * full, 1 for one that begins with the words, 2 for the rest. It outranks the
 * score there, so nothing a transcript match adds can lift another chat over
 * the one named. Slash commands all answer 2 and keep the order they have.
 */
const titleRank = (entry: { readonly group: string; readonly label: string }, needle: string): 0 | 1 | 2 => {
  if (entry.group === 'Commands' || entry.group === 'Messages') return 2
  const title = entry.label.trim().toLowerCase()
  const words = needle.toLowerCase()
  return title === words ? 0 : title.startsWith(words) ? 1 : 2
}

const highlightLabel = (text: string, spans: readonly HighlightSpan[], offset = 0) => {
  const visible = spans.filter(span => span.end > offset && span.start < offset + text.length)
  if (!visible.length) return text
  let end = 0
  const marked = visible.map(span => {
    const before = text.slice(end, Math.max(0, span.start - offset))
    const match = text.slice(Math.max(0, span.start - offset), span.end - offset)
    end = span.end - offset
    return <span key={span.start}>{before}<Text as="b" role="subject" weight="semibold">{match}</Text></span>
  })
  return <>{marked}{text.slice(end)}</>
}

/**
 * A picked command goes to the conversation's message box. The palette opens
 * over any page, and the composer ignores a bare compose event while a page
 * (the Library, Settings) rather than the conversation is showing — so from a
 * page the command was dropped without a word. Go back to the work first, hand
 * it over until a composer takes it, and say so when none does.
 */
const compose = (store: AppStore, snapshot: AppSnapshot, text: string): void => {
  if (snapshot.workbench.navigation.current.kind !== 'work') store.returnToWork()
  void handOverToComposer({ text }).then((received) => {
    if (!received) store.notice('warning', 'The message box did not take it — click into the conversation and try again.')
  })
}

/** An asynchronous search result and the search it answers. */
type Answer<T> = { readonly search: string; readonly value: T }
const NO_FILES: Answer<readonly FileMatch[]> = { search: '', value: [] }
const NO_SESSIONS: Answer<readonly SessionSummary[]> = { search: '', value: [] }
type ContentAnswer = Answer<ReadonlyMap<string, TranscriptHit>> & { readonly named: readonly SessionSummary[]; readonly complete: boolean }
const NO_CONTENT: ContentAnswer = { search: '', value: new Map(), named: [], complete: true }
/** Content search also answers to whether tool output was included. */
const contentSearch = (needle: string, includeTools: boolean): string => `${includeTools ? 'tools' : 'text'}:${needle}`

export const CommandPalette = ({ host }: { host: PaletteHost }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PaletteFilter>('All')
  // The highlight is an entry, not an index. File and content results land
  // asynchronously and re-sort the list between the render the user read and
  // the Enter they pressed; an index would then run whatever slid under it —
  // which is how Enter on "Open settings" used to land "/settings " in the
  // composer. Keyed by id, the highlight follows the entry through every
  // reshuffle, and Enter runs the row that is actually highlighted.
  const [activeId, setActiveId] = useState<string | null>(null)
  // Each asynchronous answer carries the search it answers. Typing moves the
  // query at once while its answers are still a debounce and a round trip
  // away; an answer to an earlier search is not shown, or the palette ranks
  // rows that matched words no longer typed above the ones that match now.
  const [foundFiles, setFiles] = useState<Answer<readonly FileMatch[]>>(NO_FILES)
  const [foundSessions, setSearchResults] = useState<Answer<readonly SessionSummary[]>>(NO_SESSIONS)
  // Transcript-content matches keyed by `${runtime}-${id}`: the backend's own
  // matching line, which beats re-deriving one from title and preview.
  const [foundContent, setContentHits] = useState<ContentAnswer>(NO_CONTENT)
  const [includeTools, setIncludeTools] = useState(() => {
    try { return localStorage.getItem('hd-palette-tools-v1') === 'true' } catch { return false }
  })
  const searched = query.trim()
  // The projects the sidebar lists, in the sidebar's order: the palette finds
  // a project by the same name the sidebar draws it under.
  const projects = useProjectList().groups
  const files = foundFiles.search === searched ? foundFiles.value : NO_FILES.value
  const searchResults = foundSessions.search === searched ? foundSessions.value : NO_SESSIONS.value
  const content = foundContent.search === contentSearch(searched, includeTools) ? foundContent : NO_CONTENT
  const contentHits = content.value
  const contentNotice = !content.complete && (filter === 'All' || filter === 'Sessions')
    ? <span role="status">There may be more conversation matches.</span> : null
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const workspacePath = snapshot.workspace?.path
  useEffect(() => { if (workspacePath) void store.refreshWorkspaceGit(workspacePath) }, [store, workspacePath])

  // The roster, for "Start as" — read once if nothing has read it yet.
  useEffect(() => {
    if (store.getSnapshot().agents === null) void store.loadAgents()
  }, [store])

  // Content search, from both places content lives. The host's transcript
  // store covers every agent the same way — it is what the host watched — and
  // runtimes that search their own history (Codex greps its rollouts) cover
  // the conversations HarnessDesk never opened. The host's reply also names
  // conversations the loaded page does not reach. Debounced the same way as
  // file search; either side failing leaves the other's results standing.
  useEffect(() => {
    const needle = query.trim()
    if (needle.length < 2) {
      setSearchResults(NO_SESSIONS)
      setContentHits(NO_CONTENT)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      const runtimes = snapshot.runtimes.filter((entry) => entry.capabilities.searchHistory)
      void Promise.all(
        runtimes.map((entry) =>
          store.transport
            .request('session/search', { runtime: entry.id, query: needle })
            .then((result) => Array.isArray(result?.data) ? result.data : [])
            .catch(() => [] as SessionSummary[]),
        ),
      ).then((pages) => {
        if (!cancelled) {
          setSearchResults({ search: needle, value: pages.flat().sort((a, b) => b.updatedAt - a.updatedAt) })
        }
      })
      const params = { query: needle, ...(includeTools ? { includeTools: true } : {}) }
      void store.transport.request('transcripts/searchPage', params)
        .catch(async (error: unknown) => {
          // An older host only knows the array reply. These parameters are valid on both versions.
          if (cancelled || !(error instanceof Error && 'code' in error && error.code === 'badRequest')) throw error
          return { hits: await store.transport.request('transcripts/search', params), complete: true }
        })
        .then((page) => {
          if (cancelled) return
          const matches = Array.isArray(page?.hits) ? page.hits : []
          setContentHits({
            search: contentSearch(needle, includeTools),
            value: new Map(matches.map((hit) => [`${hit.summary.runtime}-${hit.summary.id}`, hit])),
            // A host without the name search sends none, and the loaded rows stand as they did.
            named: page && 'named' in page && Array.isArray(page.named) ? page.named : [],
            complete: page?.complete !== false,
          })
        })
        .catch(() => {
          if (!cancelled) setContentHits(NO_CONTENT)
        })
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, includeTools, snapshot.runtimes, store])

  // Files only when there is something to look for; the runtime's search
  // is a round trip and an empty query would list the world.
  useEffect(() => {
    const root = snapshot.workspace?.path
    const needle = query.trim()
    if (!root || needle.length < 2) {
      setFiles(NO_FILES)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void store.transport
        .request('workspace/files', {
          root,
          query: needle,
          limit: 6,
          ...(snapshot.activeRuntime ? { runtime: snapshot.activeRuntime } : {}),
        })
        .then((found) => {
          if (!cancelled) setFiles({ search: needle, value: Array.isArray(found) ? found : [] })
        })
        .catch(() => {
          if (!cancelled) setFiles(NO_FILES)
        })
    }, 80)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, snapshot.workspace?.path, snapshot.activeRuntime, store])

  const entries = useMemo((): Entry[] => {
    const terminalOn = terminalShown(snapshot)
    /* The Skills page is headed with the runtime's own word for it, "Skills &
       commands" on an ACP agent, and so is its row in the Settings nav. Offered
       under the fixed word alone, typing what the nav says found nothing (#219). */
    const skillsLabel = snapshot.runtimes.find((one) => one.id === snapshot.activeRuntime)?.presentation.skillsLabel ?? null
    const close = host.close
    const workspace = workspaceForActions(snapshot)
    const issueProvider = workspace && contributionsHere(snapshot.contributions, {
      ...scopeHere({ ...snapshot, activeRuntime: snapshot.defaultRuntime ?? snapshot.activeRuntime }, null),
      workspaceRoot: newSessionRootOf(workspace, workspace.path),
    }).find(entry => entry.kind === 'context' && entry.chip?.icon === 'issue' && entry.chip.suggests)
    const inFront = snapshot.activeSessionKey ? snapshot.sessions.get(snapshot.activeSessionKey) : undefined
    const here = inFront ? snapshot.worktrees.find((entry) => entry.managed && !entry.isMain && entry.path === inFront.cwd) : undefined
    const mergeBack = mergeBackOffer(snapshot.activeSessionKey)
    const actions: Entry[] = [
      {
        id: 'new',
        group: 'Actions',
        label: 'New session',
        hint: '⌘N',
        icon: <PlusIcon size={14} />,
        run: () => {
          close()
          store.newProjectDraft()
        },
      },
      ...(issueProvider ? [{
        id: 'new-from-issue',
        group: 'Actions',
        label: 'Start from an issue or pull request…',
        icon: <IssueIcon size={14} />,
        run: () => {
          close()
          store.newProjectDraft({ contextPicker: issueProvider.id })
        },
      } satisfies Entry] : []),
      {
        id: 'worktree',
        group: 'Actions',
        label: snapshot.workspace?.git?.sha === null ? 'Make a first commit to work in a worktree' : 'New worktree…',
        title: 'Its own checkout, on its own branch',
        icon: <BranchIcon size={14} />,
        run: () => {
          close()
          if (workspace?.git?.sha === null) store.askCommit(workspace.path)
          else store.askNewWorktree(workspace?.path ?? null)
        },
      },
      /*
       * The two worktree steps the conversation in front already offers —
       * its git menu's "Remove this worktree…" and the merge-back notice's
       * primary button, "Commit and merge to main" — reachable by name. Each
       * is the same act as its button: the same confirm, the same prompt.
       */
      ...(here ? [{
        id: 'remove-worktree',
        group: 'Actions' as const,
        label: 'Remove this worktree…',
        title: 'Lists what would be lost first. The branch stays.',
        keywords: 'delete worktree clean up discard',
        icon: <TrashIcon size={14} />,
        run: () => {
          close()
          store.askRemoveWorktree(here.path)
        },
      }] : []),
      ...(mergeBack ? [{
        id: 'merge-back',
        group: 'Actions' as const,
        label: mergeBack.label,
        ...(mergeBack.title ? { title: mergeBack.title } : {}),
        keywords: 'merge worktree commit main branch bring back',
        icon: <MergeIcon size={14} />,
        run: () => {
          close()
          mergeBack.run()
        },
      }] : []),
      /*
       * A project is what the front door reads a catalogue from, so this row
       * has nothing to open without one — left out entirely rather than
       * shown to refuse, since typing "team" with no project open should
       * find nothing rather than a row this dispatch cannot honour.
       */
      ...(workspace
        ? [
            {
              id: 'start-team',
              group: 'Actions' as const,
              label: 'Start with a team',
              title: 'Choose a shape this project ships',
              // What a Team is for, in the words of someone who does not know the noun yet.
              keywords: 'new team flow flows another agent second agent reviewer review the work review my changes second opinion write and review several agents',
              icon: <TeamIcon size={14} />,
              run: () => {
                close()
                host.openFrontDoor(workspace.path)
              },
            },
          ]
        : []),
      {
        id: 'folder',
        group: 'Actions',
        label: 'Open a project folder…',
        keywords: 'add project new project',
        hint: '⌘O',
        icon: <FolderOpenIcon size={14} />,
        run: () => {
          close()
          host.chooseFolder()
        },
      },
      /*
       * Every view a person can summon, from the registry that already knows
       * which those are — the same list the conversation header's View group
       * is built from.
       *
       * It was a hand-written list of five taken from `Details`, plus a
       * hand-written row each for the browser and the terminal, and it had
       * drifted exactly the way such a list does: the repository had no row at
       * all, and the five ran `openDetailsTab` while every other door to the
       * same view — the View menu's checkbox, ⇧⌘D, the slash command — runs
       * `showView`. So ⌘K listed *two* rows reading "Show trajectory" and
       * "/trajectory · Show Trajectory", and only one of them answered a second
       * press by putting the panel away. One door, one verb.
       */
      ...summonable().filter((definition) => definition.kind !== 'tasks'
        // No terminal where there is no folder for one: a removed worktree's conversation.
        && (definition.kind !== 'terminal' || terminalOn || !workFolderGone(snapshot))).map(
        (definition): Entry => ({
          id: definition.kind,
          group: 'Actions',
          ...(definition.kind === 'room' ? { filter: 'Teams' as const } : {}),
          /* The terminal's row names what it will do, as Show or hide sidebar does: with the terminal
             showing it is "Hide Terminal", so the palette is a way to put it away as well as a way in. */
          label: definition.kind === 'terminal' && terminalOn ? 'Hide Terminal'
            : `Show ${definition.kind === 'room' ? 'Teams' : definition.kind === 'trajectory' ? 'Details' : definition.label}`,
          shortcut: definition.kind === 'changes' ? '⇧⌘D' : definition.kind === 'terminal' ? TERMINAL_CHORD : undefined,
          /* The view's own sentence, so "tokens" still finds Trajectory, and its command word,
             so "history" finds the Repository the agent's /history command was taking (mara-48). */
          keywords: [definition.hint, definition.command].filter(Boolean).join(' '),
          icon: definition.kind === 'agents' ? <AgentIcon size={14} /> : <definition.icon size={14} />,
          run: () => {
            close()
            if (definition.kind === 'room') host.openTeams?.()
            else if (definition.kind === 'terminal') { if (terminalOn) toggleTerminal(store); else showTerminal(store) }
            else store.showView(definition.kind)
          },
        }),
      ),
      ...(host.nextNeedsYou ? [{
        id: 'needs-you',
        group: 'Actions' as const,
        label: 'Next conversation that needs you',
        hint: '⇧⌘U',
        icon: <BellIcon size={14} />,
        keywords: 'waiting approval question unread attention jump',
        run: () => {
          close()
          host.nextNeedsYou?.()
        },
      }] : []),
      {
        id: 'sidebar',
        group: 'Actions',
        label: sidebarPlacement(snapshot) === 'away' ? 'Show sidebar' : 'Hide sidebar',
        hint: '⌘B',
        icon: <SidebarIcon size={14} />,
        run: () => {
          close()
          store.toggleSidebar()
        },
      },
      {
        // The full-window review of the working tree — folder groups, hunks,
        // and revise-this-hunk. "Show changes" above opens the side panel;
        // this is the workspace.
        id: 'review',
        group: 'Actions',
        label: 'Review changes',
        icon: <DiffIcon size={14} />,
        keywords: 'review diff hunks working tree staged full window workspace',
        run: () => {
          close()
          window.dispatchEvent(new CustomEvent('harnessdesk:review'))
        },
      },
      {
        id: 'usage',
        group: 'Actions',
        label: 'Dashboard',
        hint: '\u2318U',
        icon: <UsageIcon size={14} />,
        keywords: 'usage limits quota spend cost plan remaining dashboard',
        run: () => {
          close()
          host.openUsage()
        },
      },
      {
        id: 'agents-window',
        group: 'Actions',
        label: 'Agents',
        icon: <AgentIcon size={14} />,
        keywords: 'agents who roster brief reviewer implementer judge researcher seats ceiling',
        run: () => {
          close()
          host.openAgents()
        },
      },
      /* Every sidebar destination answers to its sidebar word (mara-69): "Flows"
         found only Start with a team, which opens New Team, not the library. */
      ...(host.openFlows ? [{
        id: 'flows-library',
        group: 'Actions' as const,
        label: 'Flows',
        title: 'The Flows library, as the sidebar opens it',
        icon: <FlowIcon size={14} />,
        keywords: 'flows library shapes workflows team recipes',
        run: () => {
          close()
          host.openFlows?.()
        },
      }] : []),
      /* A plugin's own screen, by the verb and its name: hidden from the
         sidebar or not, an installed app is always found here. */
      ...installedApps(snapshot.plugins).map((app): Entry => ({
        id: `app-${app.id}`,
        group: 'Actions',
        label: `Open ${app.name}`,
        icon: <AppMark icon={app.icon} size={14} fallback={<PluginIcon size={14} />} />,
        keywords: `app plugin screen ${app.name} ${app.id}`,
        run: () => {
          close()
          store.openDestination({ kind: 'app', id: app.id })
        },
      })),
      {
        // Kept under its own name rather than as "Settings › Archive": people
        // type what they want back, not where it is filed.
        id: 'archive',
        group: 'Actions',
        label: 'Archive',
        title: 'Archived conversations; restore one from here',
        icon: <ArchiveIcon size={14} />,
        keywords: 'archived sessions old deleted restore settings',
        run: () => {
          close()
          host.openSettings('archive')
        },
      },
      {
        // Under the words someone holding a phone types; Settings › Mobile is where it is filed.
        id: 'connect-phone',
        group: 'Actions',
        label: 'Connect a phone',
        icon: <MobileIcon size={14} />,
        keywords: 'connect add pair phone iphone mobile qr code link settings',
        run: () => {
          close()
          host.openSettings('phone')
        },
      },
      ...SETTINGS_PAGES.map(
        (entry): Entry => ({
          id: `settings-${entry.section}`,
          group: 'Actions',
          label: entry.section === 'library' || entry.section === 'plugins' ? entry.label : `Settings › ${entry.label}`,
          hint: entry.section === 'runtimes' ? '⌘,' : undefined,
          icon: entry.icon,
          keywords: `settings ${entry.keywords}${entry.section === 'library' && skillsLabel ? ` ${skillsLabel}` : ''}`,
          run: () => {
            close()
            host.openSettings(entry.section)
          },
        }),
      ),
    ]

    // Named by account where an agent has more than one, or two accounts of
    // one Codex would offer the same sentence twice.
    const runtimeEntries: Entry[] = snapshot.runtimes.map((runtime) => ({
      id: `agent-${runtime.id}`,
      group: 'Runtimes',
      label: `Start with ${runtimeLabel(runtime, snapshot.runtimes, snapshot.accountsByRuntime, snapshot.accountPrefs, snapshot.hideAccountAddresses)}`,
      hint: runtime.id === snapshot.activeRuntime ? 'current' : runtime.presentation.tagline,
      icon: <RuntimeMark runtime={runtime} />,
      keywords: `switch runtime ${brandOf(runtime.presentation.name)}`,
      // "Start with" promises a conversation. Choosing the agent is a
      // preference that leaves the screen alone, so the draft is opened
      // here, on purpose, after the pick. The pick goes through even for the
      // agent already chosen: the store makes that a no-op unless the agent
      // has crashed, in which case it is the restart its health asks for.
      // The draft can follow synchronously because `selectRuntime` patches
      // the default before its first await — pinned by the store's
      // "same frame" test.
      run: () => {
        close()
        void store.selectRuntime(runtime.id)
        store.newProjectDraft()
      },
    }))

    /* Open is the default door to each Agent; starting one is an explicit query. */
    const offerAgentStarts = /\bstart\b/i.test(query) && !snapshot.agentsStale &&
      snapshot.agentsProject === (snapshot.workspace?.path ?? null)
    const roster: Entry[] = inForce(snapshot.agents ?? []).flatMap((entry) => {
      const definition = entry.definition
      if (!definition) return []
      const plan = snapshot.agentPlans.get(entry.id)
      const seat = seatTaken(plan)
      return [
        ...(offerAgentStarts ? [{
          id: `start-as-${entry.id}`,
          group: 'Agents' as const,
          label: `Start as ${definition.name}`,
          hint: seat?.label,
          disabled: !plan ? (snapshot.agentPlansFailed ? 'Seats could not be checked' : 'Reading where this Agent can start')
            : !seat ? firstReason(plan) ?? 'No available seat here' : undefined,
          icon: seat ? <RuntimeMark runtime={markFor(seat, snapshot.runtimes)} /> : <AgentIcon size={14} />,
          keywords: `agent new conversation ${definition.description ?? ''}`,
          run: () => {
            close()
            void store.startAsAgent(entry)
          },
        }] : []),
        {
          id: `open-agent-${entry.id}`,
          group: 'Agents' as const,
          label: `Open ${definition.name}`,
          icon: <AgentIcon size={14} />,
          keywords: 'agent brief seats ceiling this mac',
          run: () => {
            close()
            host.openAgents(entry.id)
          },
        },
      ]
    })

    const teams: Entry[] = [...snapshot.teams.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((team) => ({
        id: `team-${team.id}`,
        group: 'Teams',
        filter: 'Teams',
        label: team.name,
        hint: folderName(team.root),
        icon: <TeamIcon size={14} />,
        keywords: `${team.root} ${team.name} team project`,
        run: () => {
          close()
          store.openTeamRoom(team.id)
        },
      }))

    const projectEntries: Entry[] = projects.map((project) => ({
      id: `project-${project.root}`,
      group: 'Projects',
      filter: 'Projects',
      label: project.name,
      hint: project.sessions.length === 0 ? 'No conversations' : `${project.sessions.length} ${project.sessions.length === 1 ? 'conversation' : 'conversations'}`,
      icon: <FolderIcon size={14} />,
      keywords: `${project.folders.join(' ')} project folder`,
      run: () => {
        close()
        const openEntry = snapshot.workspaces.find(workspace => projectGroupRootOf(workspace) === project.root)
        void store.openWorkspace(openEntry?.path ?? project.root, { chosen: true })
      },
    }))

    const needle = query.trim()
    // Merge local history and both content searches, deduplicating by id.
    // History rows come last so a transcript hit for a listed session keeps
    // the listing's fresher summary — the map above still supplies its line.
    const seen = new Set<string>()
    const combined: SessionSummary[] = []
    for (const summary of [
      ...searchResults,
      ...snapshot.history.slice(0, 400),
      // Found by name on a page the window has not loaded.
      ...content.named,
      ...[...contentHits.values()].map((hit) => hit.summary),
    ]) {
      const key = `${summary.runtime}-${summary.id}`
      if (seen.has(key)) continue
      seen.add(key)
      combined.push(summary)
    }
    // Name each by the project the sidebar groups it under. A hit from the
    // transcript store alone has a folder and no repository; the grouping
    // places it through the folder, or the indexed row of the same
    // conversation, rather than naming the worktree's own folder.
    const indexedBy = new Map(snapshot.historyIdentity.map((row) => [`${row.runtime}-${row.id}`, row]))
    const enriched = combined.map((summary) => {
      const indexed = summary.repo ? undefined : indexedBy.get(`${summary.runtime}-${summary.id}`)
      return indexed?.repo ? { ...summary, repo: indexed.repo } : summary
    })
    const projectOf = projectNamer(enriched, snapshot.workspaces, snapshot.workspace, { identityHistory: snapshot.historyIdentity, goneFolders: new Set(snapshot.foldersGone.keys()), seatProjects: seatProjectsOf(snapshot.goals) })

    const sessionEntryFrom = (summary: SessionSummary): Entry => {
      const agent = snapshot.runtimes.find((entry) => entry.id === summary.runtime)?.presentation.name ?? summary.runtime
      const folder = projectOf(summary)
      const live = snapshot.sessions.get(sessionKey(summary.runtime, summary.id))
      // Share the sidebar's indexed title authority, with a live title or
      // first ask filling in metadata the index has not received yet.
      const livePreview = live ? live.preview ?? firstAsk(live) : undefined
      const label = indexedSessionLabel(summary, { title: live?.title, preview: livePreview })
      const labelMatches = needle ? highlightAll(needle, label) : []
      // The transcript store's own matching line wins over one re-derived
      // from the preview: it is from the conversation's content. A title hit
      // is shown in the title itself, never repeated as a second line.
      const content = contentHits.get(`${summary.runtime}-${summary.id}`)
      const hit = needle && labelMatches.length === 0 ? extractHit(needle, summary.preview ?? '') : null
      return {
        id: `session-${summary.runtime}-${summary.id}`,
        group: 'Sessions',
        filter: 'Sessions',
        label,
        ...(labelMatches.length > 0 ? { labelMatches } : {}),
        ...(content ? { contentMatch: true } : {}),
        hint: `${brandOf(agent)} · ${folder}`,
        where: `Folder: ${summary.cwd}`,
        icon: <SessionIcon size={14} />,
        keywords: `${folder} ${summary.cwd.split('/').filter(Boolean).at(-1) ?? ''} ${agent} ${summary.preview ?? ''}`,
        ...(content && labelMatches.length === 0
          ? { matchLine: content.line, matchStart: content.start, matchEnd: content.end }
          : hit
            ? { matchLine: hit.line, matchStart: hit.spans[0]?.start, matchEnd: hit.spans[0]?.end }
            : {}),
        run: () => {
          close()
          // A hit found by the words typed opens on those words. A chat found
          // by its title opens as it was left: its row names no line of it.
          void store.openSession(summary.id, {
            runtime: summary.runtime,
            browsing: true,
            onTranscriptReady: labelMatches.length === 0 && (content || hit)
              ? pane => askFindIn(sessionKey(summary.runtime, summary.id), needle, pane)
              : undefined,
          })
        },
      }
    }

    const sessions: Entry[] = enriched.sort((a, b) => b.updatedAt - a.updatedAt).map(sessionEntryFrom)

    const fileEntries: Entry[] = files.map((file) => ({
      id: `file-${file.path}`,
      group: 'Files',
      label: file.relativePath,
      hint: file.kind === 'directory' ? 'folder' : undefined,
      icon: file.kind === 'directory' ? <FolderIcon size={14} /> : <FileIcon size={14} />,
      run: () => {
        close()
        store.openFile(file.path)
      },
    }))

    const commands: Entry[] = availableCommands(snapshot).map((command) => ({
      id: `command-${command.name}`,
      /* An agent's own command is a message to it, and is grouped as one (mara-48). */
      group: command.toAgent ? 'Messages' : 'Commands',
      filter: 'Commands',
      label: `/${command.name}`,
      hint: command.name === 'history' ? undefined : command.description,
      ...(command.name === 'history' ? { title: 'Commits, branches, and working tree.' } : {}),
      // The row shows one line of the description; hover has all of it.
      ...(command.toAgent ? { title: [command.description, `Puts /${command.name} in the message box, to send to the agent.`].filter(Boolean).join('\n\n') } : {}),
      icon: <SlashIcon size={14} />,
      run: () => {
        close()
        compose(store, snapshot, `/${command.name} `)
      },
    }))

    return [...actions, ...projectEntries, ...teams, ...roster, ...runtimeEntries, ...sessions, ...fileEntries, ...commands]
  }, [content, contentHits, files, host, projects, query, searchResults, snapshot, store])

  const shown = useMemo(() => {
    const needle = query.trim()
    const candidates = filter === 'All'
      ? entries
      : entries.filter((entry) => filterOf(entry) === filter)
    if (!needle) {
      if (filter === 'All') {
        return [
          ...entries.filter((entry) => entry.group === 'Sessions').slice(0, 6).map((entry) => ({ ...entry, group: 'Recents' as const })),
          ...entries.filter((entry) => entry.group === 'Actions'),
        ]
      }
      if (filter === 'Sessions') {
        return candidates.filter((entry) => entry.group === 'Sessions').slice(0, 6).map((entry) => ({ ...entry, group: 'Recents' as const }))
      }
      return candidates
    }
    // Score everything and pick the best matches without per-group caps.
    // Sessions with a content match from the search backend get a boost.
    const scored = candidates
      .map((entry, at) => ({
        entry,
        at,
        rank: titleRank(entry, needle),
        labelMatches: entry.labelMatches ?? highlightAll(needle, entry.label),
        score: score(needle, entry.label, `${entry.keywords ?? ''} ${entry.hint ?? ''} ${entry.group === 'Messages' ? '' : entry.title ?? ''}`, entry.group !== 'Messages')
          + (entry.matchLine || entry.contentMatch ? 20 : 0),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => Number(b.labelMatches.length > 0) - Number(a.labelMatches.length > 0)
        || agentTier(a.entry, needle) - agentTier(b.entry, needle) || b.score - a.score)

    // Group results by group so headers are contiguous and never repeated,
    // ordering groups by their best-matching entry. The best 40 say which
    // groups show and how many rows each gets; the title then says which of a
    // group's entries take them, so an exact one is never cut off below them.
    // Entries with the same exact title keep the order they came in, newest first.
    const groupOf = (item: (typeof scored)[number]): string => `${item.labelMatches.length > 0}:${item.entry.group}`
    const best = scored.slice(0, 40)
    const matchedGroups = new Set(best.filter(item => item.labelMatches.length).map(item => item.entry.group))
    return [...new Set(best.map(groupOf))].flatMap((group) =>
      scored
        .filter((item) => groupOf(item) === group)
        .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? a.at - b.at : 0))
        .slice(0, best.filter((item) => groupOf(item) === group).length)
        .map((item) => ({
          ...item.entry,
          labelMatches: item.labelMatches,
          related: item.labelMatches.length === 0 && matchedGroups.has(item.entry.group),
        })))
  }, [entries, filter, query])

  // A fresh query starts back at the top, and the highlight then locks to
  // whichever entry leads that first paint: results that arrive later may
  // insert rows above it, but they cannot move the highlight off the row the
  // user is looking at.
  useEffect(() => setActiveId(null), [filter, query])
  useEffect(() => {
    if (activeId === null && shown.length > 0) setActiveId(shown[0]?.id ?? null)
  }, [activeId, shown])
  const active = (() => {
    if (activeId === null) return 0
    const index = shown.findIndex((entry) => entry.id === activeId)
    return index === -1 ? 0 : index
  })()
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  /*
   * The highlight follows the pointer only once the pointer moves. Following
   * it on entering a row meant a pointer parked where the palette opens, or
   * one a list re-drawn under it lands on, took the highlight off the first
   * result without anyone touching the mouse, and Enter ran whatever row it
   * happened to rest on (M16). The browser also sends a move with no
   * movement when the rows shift under a still pointer; the first position
   * seen is where it was parked, and only a different one is a move.
   */
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const follow = (event: React.MouseEvent, id: string): void => {
    const at = { x: event.screenX, y: event.screenY }
    const before = pointer.current
    pointer.current = at
    if (before === null || (before.x === at.x && before.y === at.y)) return
    if (id !== activeId) setActiveId(id)
  }

  const moveActive = (delta: number): void => {
    const next = Math.max(0, Math.min(active + delta, shown.length - 1))
    setActiveId(shown[next]?.id ?? null)
  }

  const selectFilter = (value: string): void => {
    const next = PALETTE_FILTERS.find((candidate) => candidate === value)
    if (!next) return
    setFilter(next)
    setActiveId(null)
  }

  const moveFilter = (delta: number): void => {
    const current = PALETTE_FILTERS.indexOf(filter)
    const next = (current + delta + PALETTE_FILTERS.length) % PALETTE_FILTERS.length
    selectFilter(PALETTE_FILTERS[next]!)
  }

  const run = (index: number): void => {
    const entry = shown[index]
    if (entry && !entry.disabled) entry.run()
  }

  let lastGroup: string | null = null

  return (
    <DialogRoot open onOpenChange={(open) => { if (!open) host.close() }}>
      <CommandPalettePanel
        aria-label="Command palette"
        initialFocus={input}
        showCloseButton={false}
      >
        <CommandPaletteSearch
          inputRef={input}
          autoFocus
          placeholder="Search sessions, files, teams, agents, commands…"
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              moveActive(1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              moveActive(-1)
            } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              const field = event.currentTarget
              const atStart = field.selectionStart === 0 && field.selectionEnd === 0
              const atEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length
              if ((event.key === 'ArrowLeft' && atStart) || (event.key === 'ArrowRight' && atEnd)) {
                event.preventDefault()
                moveFilter(event.key === 'ArrowLeft' ? -1 : 1)
              }
            } else if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
              // Select the query, said here rather than left to the app menu's
              // Select All, which a key sent past the menu never reaches (M11).
              event.preventDefault()
              event.currentTarget.select()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              run(active)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              host.close()
            }
          }}
        />
        <CommandPaletteControls>
          <Tabs value={filter} onValueChange={selectFilter}>
            <TabsList aria-label="Search type" variant="line" wrap>
              {PALETTE_FILTERS.map((value) => (
                <TabsTrigger key={value} value={value} data-palette-tab={value}>{value}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Button
            type="button"
            variant="quiet"
            size="sm"
            aria-label="Include tool output"
            aria-pressed={includeTools}
            title="Also search what commands and tools printed inside conversations, not only the messages"
            {...(includeTools ? { 'data-active': '' } : {})}
            onClick={() => {
              const checked = !includeTools
              // Content answers carry whether tool output was included, so the
              // old answer stops showing as soon as the choice changes.
              setIncludeTools(checked)
              try { localStorage.setItem('hd-palette-tools-v1', String(checked)) } catch { /* Viewer storage can be unavailable. */ }
            }}
          >
            <FilterIcon size={14} />
            Tool output
          </Button>
        </CommandPaletteControls>
        <CommandPaletteDivider />
        <CommandPaletteResults ref={list} role="listbox" aria-label={`${filter} results`}>
          {shown.length === 0 && <CommandPaletteEmpty>{contentNotice ?? <>Nothing matches “{query}”.</>}</CommandPaletteEmpty>}
          {shown.map((entry, index) => {
            const groupName = GROUP_HEADER[entry.group] ?? entry.group
            const group = entry.related ? `Related ${groupName.toLowerCase()}` : groupName
            const header = group !== lastGroup ? group : null
            const session = entry.group === 'Sessions' || entry.group === 'Recents'
            lastGroup = group
            return (
              <div key={entry.id}>
                {header && <PopoverGroupLabel inset={false}>{header}</PopoverGroupLabel>}
                <CommandPaletteResult
                  role="option"
                  aria-selected={index === active}
                  {...(index === active ? { 'data-active': '' } : {})}
                  onMouseMove={(event) => follow(event, entry.id)}
                  onClick={() => run(index)}
                  icon={entry.icon}
                  title={entry.disabled ?? entry.title ?? entry.where}
                  disabled={Boolean(entry.disabled)}
                  aria-disabled={entry.disabled ? true : undefined}
                  label={highlightLabel(entry.label, entry.labelMatches ?? [])}
                  meta={entry.hint}
                  described={entry.filter === 'Commands'}
                  shortcut={entry.shortcut}
                  metaInk={session ? 'secondary' : 'muted'}
                  match={entry.matchLine && (
                    <>
                      {entry.matchStart != null && entry.matchEnd != null ? (
                        <>
                          {entry.matchLine.slice(0, entry.matchStart)}
                          <Text as="b" role="meta" ink="primary" weight="semibold">{entry.matchLine.slice(entry.matchStart, entry.matchEnd)}</Text>
                          {entry.matchLine.slice(entry.matchEnd)}
                        </>
                      ) : entry.matchLine}
                    </>
                  )}
                />
              </div>
            )
          })}
        </CommandPaletteResults>
        {contentNotice && shown.length > 0 && <CommandPaletteEmpty>{contentNotice}</CommandPaletteEmpty>}
        <CommandPaletteDivider />
        <CommandPaletteFooter>
          <CommandPaletteKeyHint label="Close" keyName="Esc" />
          <CommandPaletteKeyHint label="Change type" keyName="←→" />
          <CommandPaletteKeyHint label="Open" keyName="↵" />
        </CommandPaletteFooter>
      </CommandPalettePanel>
    </DialogRoot>
  )
}
