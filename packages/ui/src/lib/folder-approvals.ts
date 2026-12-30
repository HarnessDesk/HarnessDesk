import { HOST_APPROVALS_OPTION_ID, refuseOptionValue, type ConfigOption, type RepoInfo, type Session, type SessionSummary, type WorkspaceEntry, type Worktree } from '@harnessdesk/protocol'

import { isChatFolder } from './chats'

/**
 * Approvals remembered per project.
 *
 * The host's own Approvals control (Ask me / Allow without asking) is offered
 * only for an agent with no permission control of its own. A choice made in
 * a window is remembered for the conversation's project, and the next
 * conversation the person starts from the composer there starts on it. A
 * default saved for the agent in Settings › New conversations wins over it.
 *
 * A worktree counts as the project it was cut from: new conversations start
 * in a fresh worktree by default, so a choice kept per worktree would never be
 * met again, and a worktree is the same repository the person chose to trust.
 */
export type HostApprovals = 'ask' | 'allow'

/** The host's own Approvals control in a list of options, never an agent's control under any other id. */
export const hostApprovalsIn = (options: readonly ConfigOption[] | null | undefined): ConfigOption | undefined =>
  options?.find((option) => option.id === HOST_APPROVALS_OPTION_ID && option.type === 'select' && option.category === '_permissions')

/**
 * The saved project a folder's Approvals choice is kept under, or null when it
 * has none: an exact saved project, or the saved project a linked worktree was
 * cut from. A subfolder, a chat folder, or a worktree of a project that is not
 * saved keeps no choice.
 */
export const approvalsProjectOf = (
  folder: string | null | undefined,
  repo: RepoInfo | null | undefined,
  workspaces: readonly WorkspaceEntry[],
  chatsFolderRoots: readonly string[],
): string | null => {
  if (!folder || isChatFolder(folder, chatsFolderRoots)) return null
  const saved = (path: string): WorkspaceEntry | undefined =>
    workspaces.find((entry) => entry.path === path) ?? workspaces.find((entry) => entry.realPath === path)
  const own = saved(folder)
  const read = own?.repo ?? repo
  if (read?.worktree) return saved(read.root)?.path ?? null
  return own?.path ?? null
}

/** The saved project a conversation's choices are kept for (`approvalsProjectOf`), or null. */
export const sessionProjectOf = (
  state: Pick<DraftApprovalsState, 'workspace' | 'workspaces' | 'history' | 'chatsFolderRoots'>,
  session: Pick<Session, 'runtime' | 'id' | 'cwd'>,
): string | null => {
  const summary = state.history.find((one) => one.runtime === session.runtime && one.id === session.id)
  const repo = summary?.repo ?? (state.workspace?.path === session.cwd ? state.workspace.repo : undefined)
  return approvalsProjectOf(session.cwd, repo, state.workspaces, state.chatsFolderRoots)
}

/** The value a folder's memory says a new conversation there starts on. */
export const rememberedApprovals = (project: string, allowed: ReadonlySet<string>): HostApprovals =>
  allowed.has(project) ? 'allow' : 'ask'

/**
 * The start options with the remembered Approvals value in place, when the
 * agent offers the host's control, nothing saved for the agent names it, and
 * the control takes the value now. Anything else is returned as it was.
 */
export const withStartingApprovals = <T>(
  values: Readonly<Record<string, T>>,
  options: readonly ConfigOption[],
  saved: Readonly<Record<string, unknown>>,
  value: HostApprovals | null,
): Readonly<Record<string, T | HostApprovals>> => {
  const control = hostApprovalsIn(options)
  if (value === null || !control || HOST_APPROVALS_OPTION_ID in saved || refuseOptionValue(control, value)) return values
  return { ...values, [HOST_APPROVALS_OPTION_ID]: value }
}

/** The draft's options as the composer shows them: the host's control on the remembered value. */
export const withDraftApprovals = (options: readonly ConfigOption[], value: HostApprovals | null): readonly ConfigOption[] => {
  const control = hostApprovalsIn(options)
  if (value === null || !control || control.currentValue === value || refuseOptionValue(control, value)) return options
  return options.map((option) => (option === control ? { ...option, currentValue: value } as ConfigOption : option))
}

/** Where the draft starts, as the composer's state says it. */
export interface DraftStartState {
  readonly draftPlace:
    | { readonly kind: 'chats' }
    | { readonly kind: 'worktree' | 'test'; readonly root: string }
    | { readonly kind: 'existing'; readonly path: string }
    | null
  readonly draftHandoff: { readonly runtime: string; readonly sessionId: string; readonly cwd?: string | null } | null
  readonly workspace: WorkspaceEntry | null
}

/**
 * The folder the composer's next conversation starts in, or null for a new
 * chat with no folder. A place the person chose comes first (a new worktree
 * is cut from its root), then the folder a hand-off carries, then the
 * window's project. The start itself and the Approvals value the composer
 * shows both read it here, so they cannot name different projects.
 */
export const draftStartFolder = (state: DraftStartState): string | null => {
  const place = state.draftPlace
  if (place?.kind === 'chats') return null
  if (place?.kind === 'existing') return place.path
  if (place?.kind === 'worktree' || place?.kind === 'test') return place.root
  return state.draftHandoff?.cwd || (state.workspace?.path ?? null)
}

/** What the draft composer's Approvals control reads, from the window's state. */
export interface DraftApprovalsState extends DraftStartState {
  readonly draftOptions: readonly ConfigOption[] | null
  readonly draftValues: Readonly<Record<string, unknown>>
  readonly workspaces: readonly WorkspaceEntry[]
  readonly worktrees: readonly Worktree[]
  readonly history: readonly SessionSummary[]
  readonly chatsFolderRoots: readonly string[]
  readonly approvalsAllowFolders: ReadonlySet<string>
  readonly draftApprovalsPick: HostApprovals | null
}

/**
 * The project the draft's choice is kept for: the project of the folder it
 * starts in (`draftStartFolder`). What is known of that folder's repository
 * comes from the window's project, a worktree of it, or the conversation a
 * hand-off came from.
 */
export const draftApprovalsProject = (
  state: Pick<DraftApprovalsState, keyof DraftStartState | 'workspaces' | 'worktrees' | 'history' | 'chatsFolderRoots'>,
): string | null => {
  const folder = draftStartFolder(state)
  if (!folder) return null
  const workspace = state.workspace
  const repo = (): RepoInfo | null | undefined => {
    if (workspace && folder === workspace.path) return workspace.repo
    if (workspace && state.worktrees.some((one) => one.path === folder && !one.isMain)) return { root: workspace.repo?.root ?? workspace.path, worktree: true }
    const handoff = state.draftHandoff
    if (handoff && folder === handoff.cwd) {
      return state.history.find((one) => one.runtime === handoff.runtime && one.id === handoff.sessionId)?.repo
    }
    return undefined
  }
  return approvalsProjectOf(folder, repo(), state.workspaces, state.chatsFolderRoots)
}

/**
 * The Approvals value the next conversation from the composer starts on, or
 * null when the draft's own options already say it: the agent does not offer
 * the host's control, or a default saved for the agent names it. A draft with
 * no project keeps the window's own pick, which is never written down.
 */
export const draftApprovalsOf = (state: DraftApprovalsState): HostApprovals | null => {
  if (!hostApprovalsIn(state.draftOptions) || HOST_APPROVALS_OPTION_ID in state.draftValues) return null
  const project = draftApprovalsProject(state)
  return project ? rememberedApprovals(project, state.approvalsAllowFolders) : state.draftApprovalsPick
}
