import {
  runtimeId,
  sessionId,
  sessionKey,
  type RuntimeId,
  type SessionStatus,
  type SessionSummary,
  type WorkspaceEntry,
  type Worktree, type WorktreeChat,
} from '@harnessdesk/protocol'

import type { AppStore } from '../state/store'
import { PREVIEW_SESSION_KEY } from './harness'

/**
 * A project with more chats than a person can hold in their head, most of them
 * in a worktree the desk named by an id.
 *
 * Everything a name can get wrong is here at once: a worktree a second chat
 * came to review, one whose own chat is archived, one whose chat never had a
 * title, two chats whose names start with the same words, and more chats than
 * the list shows by itself. Every name, folder and id is a placeholder.
 */
const ROOT = '/work/storefront'
const HOME = '/work/desk/worktrees/storefront-1a'
const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude')

const DAY = 24 * 60
const ago = (minutes: number): number => Date.now() - minutes * 60_000
const place = (id: string) => ({ path: `${HOME}/session-${id}`, branch: `harnessdesk/session-${id}` })

const RETRY = place('b090c229-53ea-4c1e-9a77-0c5e2f7d1a10')
const PORTRAIT = place('4e1fa7c0-8f0d-4b6a-a2d9-5b7f60c3e211')
const LANDSCAPE = place('92d6b3aa-17c5-4f49-8b1e-3a9d04e8c612')
const DISCOUNT = place('c7058e14-6b2f-49d3-b5a0-e81c9f24d713')
const CART = place('1a3cd9f6-e04b-4d87-93f2-7d50b6a8e914')
const EMPTY = place('f86b2e05-a9d1-42c7-8e3c-14b7d9c05f15')
const GIFT = place('605d9b7e-3c84-4ae6-b7f1-d2a86e130c16')

interface Seed {
  readonly id: string
  readonly runtime?: RuntimeId
  readonly title: string | null
  readonly preview?: string
  readonly at?: { readonly path: string; readonly branch: string }
  /** Minutes since it was made, and since it last did anything. */
  readonly made: number
  readonly used: number
  readonly status?: SessionStatus
}

const ARCHIVED: readonly Seed[] = [
  { id: 'names-discount', title: 'Explain the discount rules on the receipt', at: DISCOUNT, made: 5 * DAY, used: 4 * DAY },
  { id: 'names-cart', title: null, preview: 'why is the cart count wrong after I sign in again', at: CART, made: 6 * DAY, used: 6 * DAY },
  { id: 'names-empty', title: null, at: EMPTY, made: 8 * DAY, used: 8 * DAY },
]

const CHATS: readonly Seed[] = [
  { id: 'names-review', runtime: CLAUDE, title: 'Look over the retry before it goes out', at: RETRY, made: 30, used: 4 },
  { id: 'names-portrait', title: 'Checkout summary on small phones held upright', at: PORTRAIT, made: 200, used: 12 },
  { id: 'names-landscape', title: 'Checkout summary on small phones held sideways', at: LANDSCAPE, made: 190, used: 25 },
  { id: 'names-total', title: 'Round the order total once', made: 300, used: 60 },
  { id: 'names-second', runtime: CLAUDE, title: 'Second look at the receipt', at: DISCOUNT, made: 3 * DAY, used: 95 },
  { id: 'names-retry', title: 'Try the payment again after a timeout', at: RETRY, made: 2 * DAY, used: 140 },
  { id: 'names-address', title: 'Keep the address when the card is declined', made: DAY, used: 400 },
  { id: 'names-search', title: 'Search the catalogue by size', made: 2 * DAY, used: 1.5 * DAY },
  { id: 'names-images', title: 'Load product images later', made: 3 * DAY, used: 2 * DAY },
  { id: 'names-stock', title: 'Show how many are left in stock', made: 4 * DAY, used: 3 * DAY },
  { id: 'names-gift', title: 'Add a gift card field', at: GIFT, made: 6 * DAY, used: 5 * DAY },
  { id: 'names-email', title: 'Shorten the order email', made: 8 * DAY, used: 7 * DAY },
]

/** The chats their worktrees were made for, by path. */
const MAKERS = new Map([[RETRY, 'names-retry'], [PORTRAIT, 'names-portrait'], [LANDSCAPE, 'names-landscape'], [DISCOUNT, 'names-discount'],
  [CART, 'names-cart'], [EMPTY, 'names-empty'], [GIFT, 'names-gift']].map(([at, id]) => [(at as typeof RETRY).path, [...CHATS, ...ARCHIVED].find((one) => one.id === id)!]))
const chatOf = (seed: Seed): WorktreeChat => ({ runtime: seed.runtime ?? CODEX, sessionId: sessionId(seed.id), title: seed.title, preview: seed.preview ?? null, createdAt: ago(seed.made) })
/** The payment retry and the gift card are still being worked on; everything else is merged. */
const worktreeOf = (seed: Seed, at: NonNullable<Seed['at']>): NonNullable<SessionSummary['worktree']> => {
  const maker = MAKERS.get(at.path)!
  return { ...at, state: 'present', ...(at === RETRY || at === GIFT ? {} : { done: true }), ...(maker.id === seed.id ? {} : { madeFor: chatOf(maker) }) }
}

const row = (seed: Seed): SessionSummary => ({
  id: sessionId(seed.id),
  runtime: seed.runtime ?? CODEX,
  title: seed.title,
  preview: seed.preview ?? null,
  cwd: seed.at?.path ?? ROOT,
  repo: { root: ROOT, worktree: !!seed.at },
  git: { branch: seed.at?.branch ?? 'main' },
  ...(seed.at ? { worktree: worktreeOf(seed, seed.at) } : {}),
  status: seed.status ?? { type: 'idle' },
  createdAt: ago(seed.made),
  updatedAt: ago(seed.used),
})

/** What the host says of each worktree: the chat it was made for. */
const worktrees = (): readonly Worktree[] => {
  const made = (at: { readonly path: string; readonly branch: string }): Worktree => ({
    ...at, head: 'a'.repeat(40), isMain: false, managed: true, chat: chatOf(MAKERS.get(at.path)!),
  })
  return [
    { path: ROOT, branch: 'main', head: 'a'.repeat(40), isMain: true, managed: false },
    ...[RETRY, PORTRAIT, LANDSCAPE, DISCOUNT, CART, EMPTY, GIFT].map(made),
  ]
}

const folder = (path: string, name: string): WorkspaceEntry => ({ path, name, lastOpenedAt: 1 })

/** `frame-names=draft` starts in the retry's worktree; `chat` has that worktree's own chat in front; any other value is the list alone. */
export const installNamesFixture = (store: AppStore, scene: string): void => {
  const snapshot = store.getSnapshot()
  const front = snapshot.sessions.get(PREVIEW_SESSION_KEY)
  const history = CHATS.map(row)
  const trees = worktrees()
  const retry = history.find((one) => one.id === 'names-retry')!
  // The one conversation the preview has a transcript for stands in for the chat in front.
  const inFront = scene === 'chat' && front ? { ...front, ...retry, id: front.id, runtime: front.runtime } : null
  const list = inFront ? history.map((one) => one === retry ? { ...retry, id: inFront.id, runtime: inFront.runtime } : one) : history
  const listed = inFront ? trees.map((tree) => tree.chat?.sessionId === retry.id
    ? { ...tree, chat: { ...tree.chat, sessionId: inFront.id, runtime: inFront.runtime } } : tree) : trees
  const workspace = scene === 'draft'
    ? { ...folder(RETRY.path, RETRY.path.split('/').at(-1)!), git: { branch: RETRY.branch, sha: 'a'.repeat(40) }, repo: { root: ROOT, worktree: true } }
    : { ...folder(ROOT, 'storefront'), git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: ROOT, worktree: false } }
  Object.assign(snapshot, {
    workspace, workspaces: [folder(ROOT, 'storefront')], worktrees: listed, history: list, historyIdentity: list,
    draftPlace: scene === 'draft' ? { kind: 'existing', ...RETRY } : null,
    sessions: inFront ? new Map([[PREVIEW_SESSION_KEY, inFront]]) : new Map(),
    activeSessionKey: inFront ? sessionKey(inFront.runtime, inFront.id) : null,
    teams: new Map(), goals: new Map(), flowExecutions: new Map(), foldersGone: new Map(), tasks: new Map(), queues: new Map(),
    inbox: [], approvals: [],
    listPrefs: { ...snapshot.listPrefs, pinned: [], pinnedSessions: [], collapsed: [] },
  })
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method, params) => {
    if (method === 'session/index') return { data: list, nextCursor: null }
    if (method === 'session/search') return { data: [], nextCursor: null }
    if (method === 'worktree/list') return listed
    if (method === 'git/status') {
      const at = trees.find((tree) => tree.path === (params as { root: string }).root)
      if (at) return { root: at.path, branch: at.branch, headSha: at.head, files: [], ahead: 0, behind: 0 }
    }
    return request(method, params as never)
  }) as typeof store.transport.request
}
