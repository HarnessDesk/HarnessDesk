import { normalizedRepoKey, repoKey, sessionKey, type SessionKey, type SessionSummary, type TeamState, type WorkspaceEntry } from '@harnessdesk/protocol'

import { isPathInside, relativeTo, shortPath } from './paths'

// One definition of "the same repository", shared with the host that reads each folder's remote.
export { repoKey }

/**
 * Sessions grouped by project, where a project is a repository rather than
 * a folder.
 *
 * A worktree is a checkout of a project, not a project. Codex gives every
 * thread started "in a worktree" its own checkout under
 * ~/.codex/worktrees/<id>/<name>; Claude Code puts its own under
 * <repo>/.claude/worktrees/<name>; HarnessDesk's live under
 * ~/.harnessdesk/worktrees. Grouped by folder, one project becomes a dozen
 * one-session groups. Grouped by repository they fold back in, the main
 * checkout is the group's home — where "new session here" starts — and the
 * row itself says which checkout it ran in.
 *
 * The repository comes from the host, which asks git per folder, because the
 * agents cannot answer it: one of them reports a git remote and the rest
 * report nothing at all, so a remote alone left every conversation an ACP
 * agent had in a worktree as a project of its own. The remote is still read
 * where it is the only thing on offer — a recorded wire, a session whose
 * folder has since been deleted — so the two signals are reconciled rather
 * than ranked: a folder, a remote and a repository root all resolve to one
 * key, and a project is never split because two of its rows knew different
 * things about it.
 *
 * A *clone* is not a worktree. It is a second full copy of the repository in
 * a folder of its own — the Team clones a desk makes, one per Team, were a
 * dozen rows for one project — and neither git nor the folders can say it is
 * the same project; only the remote can. So the host sends each folder's
 * `origin` (`RepoInfo.origin`, an `owner/name` on a host, no credentials) and
 * every folder with the same one is one project, whatever its root. A folder
 * with no remote keeps its own root. The project is homed at the checkout the
 * person opened — one of the folders they opened, if any is — and, among
 * those, the one worked in first; the clones a Team made never rename it.
 */

export interface ProjectGroup {
  /** The folder the group acts on: the main checkout when one is known. */
  readonly root: string
  readonly name: string
  readonly sessions: SessionSummary[]
  /** Missing-alias conversations kept with this project for archive and removal. */
  readonly hiddenSessions?: readonly SessionSummary[]
  readonly updatedAt: number
  /**
   * Every folder this project answers to: its home first, then each checkout
   * of the repository the list has met — the clones included — and every
   * folder a conversation of it ran in, by path.
   *
   * A pin or a fold saved under any of them is the project's, and the folder
   * the app has open belongs here even when it is not the home. This is for
   * *comparing*; where an action takes place is still `root`, or the folder
   * the person opened (`projectRootOf`).
   */
  readonly folders: readonly string[]
}

const WORKTREE_DIRS = ['/.codex/worktrees/', '/.harnessdesk/worktrees/', '/.worktrees/', '/worktrees/']

/**
 * A worktree by the shape of its path, for the rows the host could not ask
 * git about — a folder that has since been deleted, a recorded wire. The
 * host's own answer wins wherever there is one.
 */
export const isWorktreePath = (path: string): boolean => WORKTREE_DIRS.some((dir) => path.includes(dir))

/**
 * The checkout a worktree kept *inside* its repository hangs off.
 *
 * Claude Code puts its worktrees at `<repo>/.claude/worktrees/<name>`, which
 * means the path still names the project after the folder is gone and git
 * can no longer be asked. Codex's and HarnessDesk's own live outside the
 * repository and are not derivable this way, so they get no guess here.
 */
const checkoutOf = (path: string): string | null => {
  for (const dir of ['/.claude/worktrees/', '/.worktrees/']) {
    const at = path.indexOf(dir)
    if (at > 0) return path.slice(0, at)
  }
  return null
}

/** Whether a session ran in a checkout other than its project's main one. */
export const isWorktreeSession = (summary: SessionSummary): boolean =>
  summary.repo ? summary.repo.worktree : isWorktreePath(summary.cwd)

/** A drive (`C:\`, `C:/`) or a network share: the paths where a backslash separates folders. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/

/**
 * A folder's own name. Read by the shape of the path, not the computer the
 * window is on: elsewhere a backslash is an ordinary character in a name.
 */
export const folderName = (path: string): string => {
  const windows = WINDOWS_PATH.test(path)
  const name = path.split(windows ? /[\\/]/ : '/').filter(Boolean).at(-1)
  // A drive on its own has no folder to name.
  return name === undefined || (windows && /^[A-Za-z]:$/.test(name)) ? path : name
}

/**
 * The project a conversation belongs to, named the way a row beside other
 * projects needs it: the checkout git named (a worktree's main checkout), or
 * the checkout a worktree kept inside its repository hangs off, and only then
 * the folder it ran in. A worktree's own folder (`session-…`) names nothing a
 * person chose (#2357); it belongs on the row's hover.
 */
export const projectNameOf = (summary: Pick<SessionSummary, 'cwd' | 'repo'>): string =>
  folderName(summary.repo?.root ?? checkoutOf(summary.cwd) ?? summary.cwd)

/**
 * `projectNameOf` for a list of conversations: each is named after the project
 * the sidebar groups it under, so a worktree of a same-origin clone, or a
 * search hit that carries no repository of its own but ran in a folder another
 * row has placed, shows the project's name, not the clone's or the worktree's.
 * Anything the grouping cannot place falls back to `projectNameOf`.
 */
export const projectNamer = (
  history: readonly SessionSummary[],
  workspaces: readonly (string | WorkspaceEntry)[],
  current: WorkspaceEntry | null = null,
  options: Parameters<typeof groupByProject>[3] = {},
): ((summary: Pick<SessionSummary, 'cwd' | 'repo'> & Partial<Pick<SessionSummary, 'runtime' | 'id'>>) => string) => {
  const names = new Map<string, string>()
  for (const group of groupByProject(history, workspaces, current, options)) {
    for (const summary of group.sessions) names.set(String(sessionKey(summary.runtime, summary.id)), group.name)
  }
  return (summary) => (summary.runtime && summary.id ? names.get(String(sessionKey(summary.runtime, summary.id))) : undefined) ?? projectNameOf(summary)
}

/**
 * A folder, the way a person reads one beside the work it holds: the project's
 * own short name when it is the project (`widgets`), that name plus the way
 * down when it is inside it (`widgets/packages/ui`), and otherwise a
 * home-shortened path (`~/elsewhere`) — never the raw absolute one, which is
 * the hover's to carry.
 */
export const folderShown = (path: string, home: string | null | undefined, project?: string | null): string => {
  if (project && isPathInside(path, project)) {
    const below = relativeTo(path, project)
    return below === path ? folderName(project) : `${folderName(project)}/${below}`
  }
  return shortPath(path, home)
}

/** A command for reading, never execution: shorten only this home's path tokens. */
export const commandShown = (command: string, home: string | null | undefined): string => {
  const root = home?.replace(/\/+$/, '')
  if (!root) return command
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const token = new RegExp(`(^|[\\s"'=:;|&()<>])${escaped}(?=$|[/\\s"':;|&()<>])`, 'g')
  return command.replace(token, (_, before: string) => `${before}${shortPath(root, root)}`)
}

/** The folder a project is named after and acts on, when git named a checkout. */
const ROOT = 'root:'
/** A project known by its remote: every folder that shares one is one project. */
const ORIGIN = 'origin:'

/** The repository a conversation ran in, as the host read it or the agent reported it. */
const originOf = (summary: SessionSummary): string | null =>
  normalizedRepoKey(summary.repo?.origin) ?? repoKey(summary.git?.originUrl)

interface Entry {
  readonly sessions: SessionSummary[]
  /** Every folder a conversation ran in, with how many did. */
  readonly cwds: Map<string, number>
  /** Folders known only through visible search results; they do not choose the home. */
  readonly visibleFolders: Set<string>
  /** Each checkout git named, with when the oldest conversation worked in it began. */
  readonly roots: Map<string, number>
  /** The checkout git named for a folder, where it named one. */
  readonly rootOf: Map<string, string>
  /** The remote this project is known by, when it has one. */
  readonly origin: string | null
}

/**
 * Which of a project's checkouts leads it.
 *
 * One checkout leads on its own. Several are clones of one repository, and
 * the home must not depend on which of them an agent last ran in, or which a
 * Team made last: the person's own checkout leads. A folder the person opened
 * is theirs — the clones a Team made were never opened here — and among those
 * the one worked in first is the project's home, however many conversations
 * the others hold. With none of them opened, the oldest history leads.
 */
const leadRootOf = (entry: Entry, opened: ReadonlySet<string>, gone: ReadonlySet<string>): string | null => {
  const candidates = [...entry.roots.entries()].filter(([root]) => !gone.has(root))
  const only = candidates[0]
  if (only === undefined) return null
  if (candidates.length === 1) return only[0]
  const mine = candidates.filter(([root]) => [...opened].some((path) => isPathInside(path, root)))
  const first = (pool: [string, number][]): string =>
    [...pool].sort(
      ([a, since], [b, until]) =>
        (since === until ? 0 : since < until ? -1 : 1) || a.length - b.length || a.localeCompare(b),
    )[0]![0]
  return first(mine.length > 0 ? mine : candidates)
}

const homeOf = (
  entry: Entry,
  opened: ReadonlySet<string>,
  current: string | null,
  gone: ReadonlySet<string>,
): string => {
  const lead = leadRootOf(entry, opened, gone)
  // Only the leading checkout's own folders may be the home: the project is
  // not renamed after a clone because that clone is the folder in front of
  // you, any more than after a worktree.
  const own = new Map([...entry.cwds].filter(([cwd]) => !gone.has(cwd) && (lead === null || entry.rootOf.get(cwd) === lead)))
  const candidates = [...own.entries()]
  // Most sessions wins; shortest path breaks the tie. A project's home must
  // not depend on which of its folders was worked in last: `packages/desktop`
  // and the repo root are both open workspaces of the same project, and
  // taking whichever was touched most recently renames the project under the
  // developer every time an agent runs a session in a subfolder.
  const best = (pool: [string, number][]): string | undefined =>
    [...pool].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0]
  // The folder you have open is the home of its own project, whatever the
  // session counts say. `current` is null when that folder is a worktree:
  // opening a checkout to look at it must not rename the project after it.
  if (current !== null && own.has(current)) return current
  // The main checkout git named. Every worktree of the project folds into it,
  // so the project keeps one name however many checkouts are open — which is
  // the whole reason a worktree is not allowed to be a home below.
  if (lead !== null) return lead
  // A surviving worktree still belongs to the project its record names. A
  // missing main checkout changes the available actions, not the project's name.
  const worktree = entry.sessions.find(row => row.repo?.worktree && gone.has(row.repo.root))
  if (worktree?.repo) return worktree.repo.root
  const home = best(candidates.filter(([cwd]) => opened.has(cwd)))
  if (home !== undefined) return home
  const plain = candidates.filter(([cwd]) => !isWorktreePath(cwd))
  return best(plain.length > 0 ? plain : candidates) ?? ''
}

/**
 * The project each managed Team Seat belongs to, by conversation: a seat's
 * generated checkout names nothing a person chose, so every list that names a
 * project passes this to `groupByProject`, the sidebar and the search alike.
 */
export const seatProjectsOf = (
  goals: ReadonlyMap<unknown, { readonly members: readonly { readonly session: { readonly runtime: string; readonly sessionId: string }; readonly checkout?: { readonly project?: string | null } | null }[]; readonly pastMembers?: readonly { readonly session: { readonly runtime: string; readonly sessionId: string }; readonly checkout?: { readonly project?: string | null } | null }[] }>,
): ReadonlyMap<SessionKey, string> =>
  // A released or wrapped Seat moves to `pastMembers`; its conversation stays
  // searchable, so its recorded project must stay known too.
  new Map([...goals.values()].flatMap((goal) => [...goal.members, ...(goal.pastMembers ?? [])].flatMap((seat) =>
    seat.checkout?.project ? [[sessionKey(seat.session.runtime, seat.session.sessionId), seat.checkout.project] as const] : [])))

export const groupByProject = (
  history: readonly SessionSummary[],
  workspaces: readonly (string | WorkspaceEntry)[],
  /** The folder the app has open, if any: it may claim its project's home. */
  current: WorkspaceEntry | null = null,
  options: { identityHistory?: readonly SessionSummary[]; goneFolders?: ReadonlySet<string>; seatProjects?: ReadonlyMap<SessionKey, string> } = {},
): ProjectGroup[] => {
  const knownWorkspaces = workspaces.filter((workspace): workspace is WorkspaceEntry => typeof workspace !== 'string')
  if (current && !knownWorkspaces.includes(current)) knownWorkspaces.push(current)
  const workspacesByPath = new Map(knownWorkspaces.map(workspace => [workspace.path, workspace]))
  const folderOf = (summary: SessionSummary) => summary.folderBinding?.path ?? summary.cwd
  const ownerOf = (summary: SessionSummary): SessionSummary => {
    const root = options.seatProjects?.get(sessionKey(summary.runtime, summary.id))
    if (root) return { ...summary, repo: { ...summary.repo, root, worktree: summary.cwd !== root } }
    if (summary.folderBinding === null) return { ...summary, repo: null, git: null }
    if (summary.folderBinding) return summary
    // The index reads the repository at the session's cwd today. For an
    // explicitly opened alias, a different root belongs to the new target.
    const workspace = workspacesByPath.get(summary.cwd)
    const physical = workspace?.realPath ?? summary.availableProjectFolder
    if (!physical || physical === summary.cwd) return summary
    const saved = workspace?.repo
    if (saved?.root === summary.repo?.root) return summary
    // Older records know the physical folder alone. Only a repository
    // containing that folder can be associated with it here.
    if (saved === undefined && summary.repo && isPathInside(physical, summary.repo.root)) return summary
    return { ...summary, repo: saved ?? null, ...(summary.repo ? { git: null } : {}) }
  }
  history = history.map(ownerOf)
  // Visibility never decides repository identity, aliases or the home. Opened
  // checkouts also supply facts before their first history page arrives.
  const facts = options.identityHistory?.map(ownerOf) ?? history
  const visible = new Map(
    history.map((summary) => [String(sessionKey(summary.runtime, summary.id)), summary]),
  )
  const gone = options.goneFolders ?? new Set<string>()
  const paths = workspaces.map((workspace) => typeof workspace === 'string' ? workspace : workspace.path)
  const opened = new Set(paths.filter((path) => !gone.has(path)))
  // What each signal resolves to, learned from the rows that carry two of
  // them. A repository root is the strongest — it is one path per project,
  // whether or not the project has a remote at all — so a remote and a
  // folder are both taught which root they belong to before anything is
  // grouped, and rows that know only one of the three still land together.
  const rootByFolder = new Map<string, string>()
  const originByFolder = new Map<string, string>()
  const originByRoot = new Map<string, string>()
  for (const workspace of knownWorkspaces) {
    // A new conversation can keep the opened spelling while history reports the resolved one.
    const resolved = workspace.realPath !== workspace.path ? workspace.realPath : undefined
    const root = workspace.repo?.root ?? (resolved ? projectGroupRootOf(workspace) : null)
    const origin = normalizedRepoKey(workspace.repo?.origin)
    if (root !== null) {
      rootByFolder.set(workspace.path, root)
      if (resolved) rootByFolder.set(resolved, root)
    }
    if (origin !== null) {
      originByFolder.set(workspace.path, origin)
      if (root !== null) originByRoot.set(root, origin)
    }
  }
  for (const summary of facts) {
    const origin = originOf(summary)
    const root = summary.repo?.root
    if (origin !== null) {
      if (!originByFolder.has(folderOf(summary))) originByFolder.set(folderOf(summary), origin)
      if (root !== undefined && !originByRoot.has(root)) originByRoot.set(root, origin)
    }
    if (root !== undefined) rootByFolder.set(folderOf(summary), root)
  }

  // Search may return uncached rows outside full-history identity. Let their
  // explicit origin teach matching visible rows which clone they belong to,
  // while keeping their dates and folder counts out of home selection.
  for (const summary of history) {
    const origin = originOf(summary)
    if (origin === null) continue
    const root = summary.repo?.root
    if (!originByFolder.has(folderOf(summary))) originByFolder.set(folderOf(summary), origin)
    if (root !== undefined && !originByRoot.has(root)) originByRoot.set(root, origin)
  }

  // Only checkouts something else in the list has vouched for. A guess read
  // off a path may name a project, never invent one.
  const vouched = new Set([...rootByFolder.values(), ...paths])

  const rootOfRow = (summary: SessionSummary): string | undefined => {
    if (summary.folderBinding === null) return undefined
    const root = summary.repo?.root ?? rootByFolder.get(folderOf(summary)) ?? summary.folderBinding?.path ?? summary.availableProjectFolder
    if (root !== undefined) return root
    // A worktree whose folder has since been removed: git has nothing left to
    // answer with, but a checkout kept inside its repository still says in its
    // path which repository that was.
    const checkout = checkoutOf(folderOf(summary))
    return checkout !== null && vouched.has(checkout) ? checkout : undefined
  }

  const byKey = new Map<string, Entry>()
  const identityKeys = new Set<string>()
  for (const summary of facts) {
    const session = String(sessionKey(summary.runtime, summary.id))
    identityKeys.add(session)
    const root = rootOfRow(summary)
    // Not every agent reports git; a session that knows only its folder joins
    // whatever another session placed that folder, or its checkout, in.
    const origin = summary.folderBinding === null ? null :
      originOf(summary) ?? (root !== undefined ? originByRoot.get(root) : undefined) ?? originByFolder.get(folderOf(summary)) ?? null
    const key = summary.folderBinding === null ? `unverified:${summary.cwd}` :
      origin !== null ? `${ORIGIN}${origin}` : root !== undefined ? `${ROOT}${root}` : `path:${folderOf(summary)}`
    let entry = byKey.get(key)
    if (!entry) {
      entry = { sessions: [], cwds: new Map(), visibleFolders: new Set(), roots: new Map(), rootOf: new Map(), origin }
      byKey.set(key, entry)
    }
    const shown = visible.get(String(sessionKey(summary.runtime, summary.id)))
    if (shown) entry.sessions.push(shown)
    entry.cwds.set(folderOf(summary), (entry.cwds.get(folderOf(summary)) ?? 0) + 1)
    if (root !== undefined) {
      entry.rootOf.set(folderOf(summary), root)
      // A conversation with no date says nothing about when a folder was first worked in.
      const began = Number.isFinite(summary.createdAt) && summary.createdAt > 0 ? summary.createdAt : Number.POSITIVE_INFINITY
      entry.roots.set(root, Math.min(entry.roots.get(root) ?? Number.POSITIVE_INFINITY, began))
    }
  }

  // Search can return conversations beyond the loaded history pages. Show
  // those rows and remember their folders, while keeping them out of the
  // facts that decide which clone is the project's home.
  for (const summary of history) {
    if (identityKeys.has(String(sessionKey(summary.runtime, summary.id)))) continue
    const root = rootOfRow(summary)
    const origin = summary.folderBinding === null ? null :
      originOf(summary) ?? (root !== undefined ? originByRoot.get(root) : undefined) ?? originByFolder.get(folderOf(summary)) ?? null
    const key = summary.folderBinding === null ? `unverified:${summary.cwd}` :
      origin !== null ? `${ORIGIN}${origin}` : root !== undefined ? `${ROOT}${root}` : `path:${folderOf(summary)}`
    let entry = byKey.get(key)
    if (!entry) {
      entry = { sessions: [], cwds: new Map(), visibleFolders: new Set(), roots: new Map(), rootOf: new Map(), origin }
      byKey.set(key, entry)
      entry.cwds.set(folderOf(summary), 1)
      if (root !== undefined) {
        entry.rootOf.set(folderOf(summary), root)
        const began = Number.isFinite(summary.createdAt) && summary.createdAt > 0 ? summary.createdAt : Number.POSITIVE_INFINITY
        entry.roots.set(root, began)
      }
    } else {
      entry.visibleFolders.add(folderOf(summary))
      if (root !== undefined) entry.visibleFolders.add(root)
    }
    entry.sessions.push(summary)
  }

  for (const workspace of knownWorkspaces) {
    const root = workspace.repo?.root ?? rootByFolder.get(workspace.path)
    const origin = normalizedRepoKey(workspace.repo?.origin) ?? originByFolder.get(workspace.path) ?? (root === undefined ? null : originByRoot.get(root))
    const key = origin ? `${ORIGIN}${origin}` : root ? `${ROOT}${root}` : `path:${workspace.path}`
    const entry = byKey.get(key)
    if (!entry) continue
    if (!entry.cwds.has(workspace.path)) entry.cwds.set(workspace.path, 0)
    if (root !== undefined) {
      entry.rootOf.set(workspace.path, root)
      if (!entry.roots.has(root)) entry.roots.set(root, Number.POSITIVE_INFINITY)
    }
  }

  // A worktree is a checkout to work in, not a project to be homed at.
  const claimant = current === null || currentIsWorktree(current) ? null : ownPathOf(current)
  // The folder you have open has no conversations of its own yet when it is a
  // fresh clone, but its remote still says which project it is a copy of.
  const openedOrigin = normalizedRepoKey(current?.repo?.origin)
  const openedFolder = current === null ? null : projectGroupRootOf(current)
  return [...byKey.values()].filter((entry) => entry.sessions.length > 0).map((entry) => {
    const root = homeOf(entry, opened, claimant, gone)
    const others = [...new Set([...entry.cwds.keys(), ...entry.roots.keys(), ...entry.visibleFolders])].filter((folder) => folder !== root).sort()
    const holdsOpenFolder = openedFolder !== null && openedOrigin !== null && entry.origin === openedOrigin
    return {
      root,
      name: folderName(root),
      sessions: [...entry.sessions].sort((a, b) => b.updatedAt - a.updatedAt),
      updatedAt: Math.max(...entry.sessions.map((one) => one.updatedAt)),
      folders: [root, ...others, ...(holdsOpenFolder && openedFolder !== root && !others.includes(openedFolder) ? [openedFolder] : [])],
    }
  })
}

/** What makes an open or saved folder the same project as another, by the rule the conversations are grouped by: its remote, else its repository, else itself. */
export const repositoryOf = (workspace: WorkspaceEntry, own: string): string => {
  const origin = normalizedRepoKey(workspace.repo?.origin)
  return origin !== null ? `${ORIGIN}${origin}` : `${ROOT}${workspace.repo?.root ?? own}`
}

export const currentIsWorktree = (workspace: WorkspaceEntry): boolean =>
  workspace.repo ? workspace.repo.worktree : isWorktreePath(workspace.path)

/**
 * `workspace.path`, corrected for the one case a plain string cannot answer.
 *
 * The host keeps `workspace.path` at the spelling it was opened at,
 * deliberately not `realpath`'d (`describeWorkspace`) — a session with no
 * git repository is matched against the open list by that same raw spelling,
 * and resolving links there would strand that case. But git's own root for
 * this folder (`checkoutRoot`, or `repo.root` outside a worktree) is computed
 * by resolving them, so when the folder was reached through one — macOS keeps
 * its own temporary folders behind `/var` → `/private/var` — that root is not
 * a textual ancestor of the path that produced it. That disagreement can
 * only be a spelling difference, never a real subfolder: an ordinary
 * subfolder of an ordinary checkout always passes the lexical check, so this
 * never touches the "home where you are standing" rule below, and resolves
 * only the spelling a link introduced. Grouping sessions by `repo.root`
 * while the workspace list kept the open folder's own spelling filed the same
 * project under two keys, and it showed up twice in the sidebar (#898).
 *
 * Outside git there is no `repo.root` to disagree with — `checkout` is
 * `null` — but the same link can still be in the opened spelling, and the
 * folder's own sessions still report their real `cwd` (an agent process
 * started at a link answers `getcwd` resolved, same as git does). `path`
 * itself is not the answer there either, so this reads `workspace.realPath`
 * — the host's own resolution of the same folder, kept separate from `path`
 * for exactly this reason. It identifies the exact folder even when a link
 * inside that folder points back to it (#907).
 */
const ownPathOf = (workspace: WorkspaceEntry): string => {
  const checkout = workspace.checkoutRoot ?? workspace.repo?.root ?? null
  if (checkout) return isPathInside(workspace.path, checkout) ? workspace.path : checkout
  return workspace.realPath ?? workspace.path
}

/**
 * The folder a Goal, a flow or a race actually starts in.
 *
 * The physical directory captured at open keeps a redirected alias from
 * changing the project. A package keeps its exact subfolder (#905). A linked
 * worktree takes its Team home from the main checkout.
 */
export const projectRootOf = (workspace: WorkspaceEntry | null | undefined): string | null => {
  if (!workspace || workspace.requiresOpen) return null
  const folder = workspace.realPath ?? workspace.path
  return currentIsWorktree(workspace) ? (workspace.repo?.root ?? folder) : folder
}

/**
 * Where a project's "New session" starts when `workspace` is the folder open
 * in its row: the project itself. Opening a conversation that ran in a
 * worktree leaves the window in that worktree, and a new session from the
 * project inheriting it was a choice nobody made.
 */
export const newSessionRootOf = (workspace: WorkspaceEntry | null | undefined, folder: string): string =>
  workspace && !workspace.requiresOpen && workspace.repo?.worktree ? workspace.repo.root : folder

/**
 * The row the folder you have open belongs to.
 *
 * The same answer `homeOf` gives, and it has to be: everything the list does
 * with "the project you have open" — lighting its row, leading with it,
 * keeping it out of "Other projects", and deciding whether it needs an empty
 * row of its own — compares this against a group's `root`, and a second
 * opinion here shows up as a duplicate project rather than as a wrong
 * highlight. So an open subfolder still claims its project's home, exactly as
 * grouping lets it, and only a worktree defers to the checkout it was cut
 * from.
 *
 * Grouping and comparison only. Never read this where a folder is about to be
 * acted on — `projectRootOf` is that answer, and it is deliberately a
 * different function: the day these two were one, creating a Goal in a
 * subfolder reached through a link created it at the repository's own top
 * instead (a review of #905 caught it).
 */
export const projectGroupRootOf = (workspace: WorkspaceEntry | null | undefined): string | null => {
  if (!workspace) return null
  return currentIsWorktree(workspace) ? (workspace.repo?.root ?? workspace.realPath ?? workspace.path) : ownPathOf(workspace)
}

/** Reopen the exact remembered folder when all entries for this checkout agree. */
export const workspaceToReopen = (root: string, workspaces: readonly WorkspaceEntry[]): string => {
  let folder: string | undefined
  for (const workspace of workspaces) {
    if (workspace.repo?.root !== root && projectGroupRootOf(workspace) !== root) continue
    // An opened spelling can now lead elsewhere. Only the saved physical folder
    // distinguishes a package or linked worktree from the repository's home.
    if (!workspace.realPath || (folder !== undefined && folder !== workspace.realPath)) return root
    folder = workspace.realPath
  }
  return folder ?? root
}

/**
 * The row a room is filed under.
 *
 * A room keeps the folder its work started in, as that folder was opened
 * (`projectRootOf`), because that is where the work is cut from — a folder
 * reached through a link keeps the link's spelling. The list homes the same
 * folder at its canonical root (`projectGroupRootOf`). Filed under its own
 * spelling, the room earned the project a second row, under "Other
 * projects", and went missing from the row it belongs to. A link's spelling
 * must never change where a room is filed. The open folder at the room's own
 * spelling knows both spellings. Once that folder has left the list, the
 * host's resolved root (`realRoot`) stands in for it, and it is looked up in
 * the list as well: a worktree open at the resolved spelling files there
 * under its checkout, just as the same room at that spelling would be
 * (#998).
 */
export const roomGroupRootOf = (
  room: string | Pick<TeamState, 'root' | 'realRoot' | 'folderGone'>,
  open: readonly (WorkspaceEntry | null | undefined)[],
): string => {
  const { root, realRoot } = typeof room === 'string' ? { root: room, realRoot: undefined } : room
  if (typeof room !== 'string' && room.folderGone) return root
  for (const spelling of [root, realRoot]) {
    if (spelling === undefined) continue
    const opened = open.find((one) => one?.path === spelling)
    if (opened) return projectGroupRootOf(opened) ?? spelling
  }
  return realRoot ?? root
}

/**
 * The project that holds the folder the app has open, if the list has one.
 *
 * Its home when the open folder is the home, and otherwise the project the
 * open folder is one of the folders of: a clone of the repository, or a
 * checkout the person opened that is not the one the project is homed at.
 * Everything the list does with "the project you are in" — leading with it,
 * lighting its row, keeping it out of "Other projects", and deciding whether
 * the folder needs an empty row of its own — asks this, because comparing the
 * open folder with a group's home alone draws a clone's project twice.
 *
 * Comparison only. A new session, a worktree or a Goal still starts in the
 * folder that was opened (`projectRootOf`), never in the project's home.
 */
export const groupHolding = (
  groups: readonly ProjectGroup[],
  workspace: WorkspaceEntry | null | undefined,
): ProjectGroup | undefined => {
  const own = projectGroupRootOf(workspace)
  if (own === null) return undefined
  return groups.find((group) => group.root === own) ?? groups.find((group) => group.folders.includes(own))
}

/**
 * Whether only chats that changed agents still hold this project: every
 * conversation listed under it is one, which cannot be archived or removed,
 * and no saved folder names it. Remove leaves a project like this, and it
 * reads the same after a restart: the history and the saved folders say it.
 */
export const onlyChangedAgentsHold = (
  group: ProjectGroup,
  saved: readonly (WorkspaceEntry | null | undefined)[],
): boolean =>
  group.sessions.length > 0 && group.sessions.every((row) => row.conversation !== undefined) &&
  !saved.some((workspace) => groupHolding([group], workspace) !== undefined)

/**
 * `listPrefs.pinned`/`.collapsed`, corrected for the spellings a project's
 * pin or fold could have been recorded under.
 *
 * A pin or a fold names a project by its group's `root`. Two things move
 * that name without the person doing anything. A project reached through a
 * link — macOS's own `/var` → `/private/var` — was homed at the raw,
 * unresolved path before #898's fix and at the canonical one now. And a
 * project that was a dozen rows — one per clone of the repository — is one
 * row homed at one of them, so what was recorded under another clone is the
 * project's now, and two spellings of one project are one entry.
 *
 * The open workspace is the only entry that knows both spellings of a link,
 * and only the groups know which folders were folded together; anything
 * recorded under a project neither can place is unaffected either way. A
 * room's id never collides with a folder, so it passes through untouched.
 */
export const migratedRoots = (
  roots: readonly string[],
  workspace: WorkspaceEntry | null | undefined,
  groups: readonly ProjectGroup[] = [],
): readonly string[] => {
  const canonical = workspace ? projectGroupRootOf(workspace) : null
  const spelled =
    workspace && canonical && canonical !== workspace.path
      ? roots.map((root) => (root === workspace.path ? canonical : root))
      : roots
  if (groups.length === 0) return spelled
  const homeOfFolder = new Map<string, string>()
  for (const group of groups) {
    for (const folder of group.folders) if (!homeOfFolder.has(folder)) homeOfFolder.set(folder, group.root)
  }
  return [...new Set(spelled.map((root) => homeOfFolder.get(root) ?? root))]
}

/** Preserve path direction in an RTL truncation box. */
export const ltr = (text: string): string => `\u200e${text}\u200e`
