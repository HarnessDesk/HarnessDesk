import type { RuntimeId, SessionKey, WorkspaceEntry } from '@harnessdesk/protocol'
import type { DraftPlace } from '../state/snapshot'

/**
 * A worktree made for a draft that has no chat yet.
 *
 * It belongs to the draft's words, so it is filed under the box that keeps
 * them (`newSessionDraftKey`), not under the page that happens to show them:
 * the page forgets its choice as soon as another chat is shown, and the words
 * do not.
 *
 * And it belongs to one window. From the press of Send it is that start's
 * alone, filed under the message (`savedOwner`): the box is empty then, and
 * what is typed there next is another draft.
 */
export interface DraftWorktree {
  readonly path: string
  /** The branch and commit it was made on: the desk is asked about these before it is taken or removed. */
  readonly branch: string
  readonly head: string
  /** The choice it was made for: the box, the project folder, the name, the starting branch and the agent. */
  readonly box: SessionKey
  readonly root: string
  readonly name: string
  readonly base?: string
  readonly fromDefault?: boolean
  readonly runtime: RuntimeId
  /** The setup command run in it: the one thing that may still be at work there when it is taken. */
  readonly setup?: string
  /** What it held when its setup command ended. While it still holds that, only the setup has written in it. */
  readonly settled?: string
  /** Its draft has had words: emptied and left, the draft is thrown away. */
  readonly worded?: boolean
  /** Another place has been chosen for its draft since. */
  readonly passed?: boolean
}

/** Under which a message keeps the worktree made for it, from the press of Send until a chat has it. */
export const savedOwner = (id: string): string => `start:${id}`

/** Whether a record is a message's. That one goes where the desk says the message goes, not with a window. */
export const isMessageOwner = (owner: string): boolean => owner.startsWith('start:')

/** How a record is filed in the preferences every window shares. */
export const keptKey = (window: string, owner: string): string => JSON.stringify([window, owner])

export const keptOwner = (key: string): { readonly window: string; readonly owner: string } | null => {
  try {
    const [window, owner] = JSON.parse(key) as unknown[]
    return typeof window === 'string' && typeof owner === 'string' ? { window, owner } : null
  } catch { return null }
}

const WINDOW_KEY = 'harnessdesk:window'

/**
 * This window's name: its own storage keeps it over a reload, and it goes when
 * the window does. A duplicated tab copies that storage, so the desk says when
 * a name is a living page's already.
 */
export const windowName = (): string => {
  try {
    return sessionStorage.getItem(WINDOW_KEY) ?? newWindowName()
  } catch { return crypto.randomUUID() }
}

export const newWindowName = (): string => {
  const made = crypto.randomUUID()
  try { sessionStorage.setItem(WINDOW_KEY, made) } catch { /* It lasts as long as this page. */ }
  return made
}

/** Whether the window is in the folder the worktree was made from, or in the worktree itself. In another one, New session starts there. */
export const madeFrom = (workspace: WorkspaceEntry | null, tree: DraftWorktree): boolean =>
  workspace !== null && [workspace.path, workspace.realPath].some((folder) => folder === tree.root || folder === tree.path)

/** The page's place for a draft that starts in the worktree already made for it. */
export const madePlace = (tree: DraftWorktree): DraftPlace =>
  ({ kind: 'existing', path: tree.path, branch: tree.branch, made: true })

/** The same choice, while the worktree made for it cannot be the one: another agent is picked. */
export const askedAgain = (tree: DraftWorktree): DraftPlace =>
  ({ kind: 'worktree', root: tree.root, name: tree.name, ...(tree.base ? { base: tree.base } : {}), ...(tree.fromDefault ? { fromDefault: true } : {}), made: true })

/**
 * Whether a worktree asked for is the one already made: the same project and
 * starting branch. A name the app made up says nothing; one the person typed
 * is their choice of branch.
 */
export const sameChoice = (
  tree: DraftWorktree,
  asked: { readonly root: string; readonly name: string; readonly base?: string; readonly fromDefault?: boolean },
): boolean =>
  asked.root === tree.root && asked.base === tree.base && Boolean(asked.fromDefault) === Boolean(tree.fromDefault) &&
  (Boolean(tree.fromDefault) || asked.name === tree.name)

/** What the window's preferences hold, without whatever does not read as one. */
export const readDraftWorktrees = (value: unknown): Record<string, DraftWorktree> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, DraftWorktree] => {
    const tree = entry[1] as Partial<DraftWorktree> | null
    return !!tree && ['path', 'branch', 'head', 'box', 'root', 'name', 'runtime'].every((key) => typeof tree[key as keyof DraftWorktree] === 'string')
  }))
}
