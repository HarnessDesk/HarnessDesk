import { useMemo, useState, type ReactNode } from 'react'

import { type GitLogCommit, type GitRefsSummary, type GitWorktree, type Worktree } from '@harnessdesk/protocol'

import { BringHome } from '../components/BringHome'
import { GitControl } from '../components/Conversation'
import { GitPane } from '../components/GitPane'
import { WorktreeDialog } from '../components/GitWorktrees'
import { Notices } from '../components/Notices'
import { RemoveWorktree } from '../components/RemoveWorktree'
import { Text, Toaster } from '../design'
import { MountProvider } from '../panels/mount'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { useTheme } from '../state/theme'
import { GIT_COMMITS, gitCommit, gitRefs } from './git-fixture'
import { PREVIEW_SESSION_KEY, store as page } from './harness'
import { captureHealth, provenancePage } from './provenance-fixture'

/**
 * What is asked before a checkout moves or a worktree goes: the shipped
 * screens over the shipped store, with a scripted host that refuses in the
 * host's own words.
 *
 * `?place-questions=<scene>` shows one; `&theme=dark` the dark theme.
 * `&many` makes every list long, `&one` leaves one commit on no branch, and
 * `&clean` leaves nothing uncommitted in the worktree.
 *
 * - `history`: History on a checkout that has commits on no branch, and a
 *   stash another worktree dropped since. Any switch and any stash verb is
 *   refused until it is answered.
 * - `branches`: a conversation's Folder actions over the same checkout. It began
 *   on main, so the branches are behind that name.
 * - `bring-home`, `remove`: the two questions a conversation's worktree has.
 * - `worktrees`: History › Worktrees, where Remove names the same commits.
 */

const ROOT = '/work/storefront'
const TREE = '/state/worktrees/storefront-1a/checkout-retry'
const BRANCH = 'harnessdesk/checkout-retry'
const query = (): URLSearchParams => new URLSearchParams(window.location.search)

const sha = (digit: string): string => digit.repeat(40)
const TIP = sha('d')

/** Two commits made while the checkout stood on no branch, over the fixture's own history. */
const LOOSE: readonly GitLogCommit[] = [
  { ...GIT_COMMITS[1]!, sha: TIP, parents: [sha('c')], subject: 'Ask for the postcode before the price', refs: ['HEAD'] },
  { ...GIT_COMMITS[1]!, sha: sha('c'), parents: [GIT_COMMITS[1]!.sha], subject: 'Show the delivery date in the cart', refs: [] },
]
const refs = (): GitRefsSummary => {
  const held = gitRefs()
  return { ...held, branch: null, headSha: TIP, branches: held.branches.map(branch => ({ ...branch, current: false })) }
}

const MAIN_TREE: Worktree = { path: ROOT, branch: 'main', head: 'a', isMain: true, managed: false }
const SIDE_TREE: Worktree = { path: TREE, branch: BRANCH, head: 'b', isMain: false, managed: true }
const GIT_TREES: readonly GitWorktree[] = [
  { path: ROOT, head: TIP, branch: null, isCurrent: true, isMain: true, locked: null, prunable: null, managed: false, bare: false, detached: true, dirty: 0 },
  { path: TREE, head: sha('b'), branch: BRANCH, isCurrent: false, isMain: false, locked: null, prunable: null, managed: true, bare: false, detached: false, dirty: 1 },
]

const refused = (message: string, code: string, data?: unknown): Error => Object.assign(new Error(message), { code, data })

/** The host counts from the newest commit; a yes to leaving them names it. */
const assertKept = (kept: ReadonlySet<string>, leave: unknown): void => {
  if (kept.has(TIP) || leave === TIP) return
  const count = query().has('one') ? 1 : 2
  throw refused(count === 1 ? '1 commit here is on no branch. Name a branch to keep it before switching.'
    : `${count} commits here are on no branch. Name a branch to keep them before switching.`, 'commitsLeft', { count, at: TIP, leave: TIP })
}

const held = () => {
  const many = query().has('many')
  // The commit a stopped rebase set aside, and the index it was made from.
  const commits = ['3929aa7e28 On checkout-retry: autostash', 'b07c41d95e index on checkout-retry: 5e1f0a7 Retry the checkout call once']
  return {
    commits: many ? [...commits, ...Array.from({ length: 18 }, (_, at) => `${(0x4c1d9a2e70 + at * 7919).toString(16)} Try the checkout form with ${at + 2} columns, and keep the total beside the button on a narrow screen`)] : commits,
    files: many ? Array.from({ length: 40 }, (_, at) => `src/checkout/steps/step-${at + 1}/CheckoutStep.tsx`) : query().has('clean') ? [] : ['src/checkout/retry.ts'],
  }
}

const answers = (): ((method: string, params?: unknown) => Promise<unknown>) => {
  const kept = new Set<string>()
  return async (method, params) => {
    const asked = (params ?? {}) as { leave?: string; at?: string; checkout?: boolean; path?: string; sha?: string }
    const { commits, files } = held()
    switch (method) {
      case 'git/log': return { commits: [...LOOSE, ...GIT_COMMITS.map(commit => ({ ...commit, refs: commit.refs.map(ref => ref.replace('HEAD -> ', '')) }))], hasMore: false }
      case 'git/refs': return refs()
      case 'git/status': return { root: ROOT, branch: null, ahead: 0, behind: 0, files: [], concluding: null }
      case 'git/commit': return gitCommit(asked.sha ?? '')
      case 'git/branches': return refs().branches.map(({ name, committedAt }) => ({ name, current: false, committedAt }))
      case 'git/checkout':
      case 'git/checkoutCommit': assertKept(kept, asked.leave); return null
      case 'git/createBranch':
        if (asked.checkout) assertKept(kept, asked.leave)
        if (asked.at) kept.add(asked.at)
        return null
      case 'git/stashApply':
      case 'git/stashDrop': throw refused('The stash list changed. Look again.', 'failed')
      case 'git/worktrees': return GIT_TREES
      case 'git/worktreeInventory': return {
        changes: files.map(path => ({ path, status: ' M' })), changeCount: files.length, ignored: [], ignoredCount: 0, commits, stateId: 'reviewed',
      }
      case 'worktree/list': return [MAIN_TREE, SIDE_TREE]
      case 'worktree/changes': {
        const none = { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0, stateId: 'reviewed' }
        if (asked.path === ROOT) return { ...none, modified: 2, files: ['src/cart.ts', 'src/checkout/retry.ts'] }
        return query().get('place-questions') === 'bring-home' ? { ...none, ignored: ['.env'], ignoredCount: 1 }
          : { ...none, modified: files.length, files, commits }
      }
      case 'worktree/bringHome': throw refused(`storefront has uncommitted changes in ${query().has('many')
        ? 'src/checkout/steps/address/CheckoutAddress.tsx, src/checkout/steps/delivery/CheckoutDelivery.tsx, src/checkout/steps/payment/CheckoutPayment.tsx, src/checkout/steps/review/CheckoutReview.tsx, src/checkout/steps/summary/CheckoutSummary.tsx and 7 more'
        : 'src/cart.ts, src/checkout/retry.ts'}, which ${BRANCH} changed too, so nothing moved. Commit or stash them there first.`, 'failed')
      case 'provenance/commits': return provenancePage([], captureHealth({ project: ROOT }))
      case 'workspace/recent': return []
      default: return null
    }
  }
}

const SCENES: Record<string, (close: () => void) => ReactNode> = {
  history: () => (
    <MountProvider scope={{ area: 'main', id: 'place-history', view: { kind: 'git', root: ROOT } }}>
      <div className="flex h-screen flex-col"><GitPane /></div>
    </MountProvider>
  ),
  branches: close => <div className="flex justify-end p-4"><GitControl onRemoveWorktree={close} onBringHome={close} /></div>,
  'bring-home': close => <BringHome worktree={SIDE_TREE} onClose={close} />,
  remove: close => <RemoveWorktree worktree={SIDE_TREE} onClose={close} />,
  worktrees: close => <WorktreeDialog root={ROOT} onAdd={close} onDone={close} />,
}

export const PlaceQuestionFrames = () => {
  const scene = SCENES[query().get('place-questions') ?? ''] ?? SCENES['history']!
  const [open, setOpen] = useState(true)
  const store = useMemo(() => {
    const own = new AppStore('ws://localhost:0/')
    const base = page.getSnapshot()
    const chat = base.sessions.get(PREVIEW_SESSION_KEY)!
    Object.assign(own.getSnapshot(), {
      ...base, theme: query().get('theme') === 'dark' ? 'dark' : 'light', home: '/work', notices: [], inbox: [], agentNotices: [],
      sessions: new Map([[PREVIEW_SESSION_KEY, { ...chat, cwd: ROOT, git: { ...chat.git, branch: 'main' } }]]), activeSessionKey: PREVIEW_SESSION_KEY,
      workspace: { path: ROOT, name: 'storefront', lastOpenedAt: 1, repo: { root: ROOT, worktree: false } }, workspaces: [], worktrees: [MAIN_TREE, SIDE_TREE],
      preferencesLoaded: true,
    })
    own.transport.request = answers() as typeof own.transport.request
    return own
  }, [])
  return (
    <StoreProvider store={store}>
      <Surface>{open ? scene(() => setOpen(false)) : <Text role="meta">Closed</Text>}</Surface>
    </StoreProvider>
  )
}

const Surface = ({ children }: { children: ReactNode }) => {
  const theme = useTheme()
  return (
    <div data-frame-id="place-questions" className="min-h-screen bg-background text-foreground">
      {children}
      <Notices />
      <Toaster theme={theme} />
    </div>
  )
}
