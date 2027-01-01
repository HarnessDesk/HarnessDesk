import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type {
  GitCommitDetail,
  GitLogCommit,
  GitRefsSummary,
  GitStatus,
  GitWorktree,
} from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { MountProvider } from '../panels/mount'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { GitPane } from './GitPane'
import gitPaneSource from './GitPane.tsx?raw'
import tokensCss from '../design/foundation/tokens.css?raw'
import { TREE_POLL_MS } from '../lib/tree-refresh'
import { switcherItem } from '../design/ui/switcher'

/**
 * The history pane against a scripted host. What is held: the pane asks for
 * the log, the refs and the status together; a folder outside git is said in
 * words; the dirty working tree is one pinned row that opens the existing
 * Changes surface rather than a second one; and opening a commit asks for
 * exactly that commit, then for a file's patch only when a file is chosen.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const commit = (sha: string, subject: string, over: Partial<GitLogCommit> = {}): GitLogCommit => ({
  sha,
  parents: [],
  subject,
  author: 'Ada',
  authorEmail: 'ada@x',
  authoredAt: 1_700_000_000_000,
  committedAt: 1_700_000_000_000,
  refs: [],
  ...over,
})

const REFS: GitRefsSummary = {
  headSha: 'aaaa111',
  branch: 'main',
  branches: [
    { name: 'main', sha: 'aaaa111', current: true, committedAt: 1, upstream: 'origin/main', ahead: 2, behind: 0, gone: false },
    { name: 'feat/graph', sha: 'bbbb222', current: false, committedAt: 1, upstream: null, ahead: 0, behind: 0, gone: false },
  ],
  remotes: [{ remote: 'origin', name: 'main', sha: 'aaaa111', committedAt: 1 }],
  tags: [{ name: 'v1', sha: 'bbbb222', at: 1 }],
  stashes: [],
}

const DETAIL: GitCommitDetail = {
  sha: 'aaaa111',
  parents: ['bbbb222'],
  author: 'Ada',
  authorEmail: 'ada@x',
  authoredAt: 1_700_000_000_000,
  committer: 'Ada',
  committedAt: 1_700_000_000_000,
  refs: ['HEAD -> main'],
  message: 'tip: the latest work\n\nWith a body worth reading.',
  files: [{ path: 'src/app.ts', status: 'modified', added: 3, removed: 1 }],
}

interface Script {
  readonly log?: readonly GitLogCommit[]
  readonly logResponses?: readonly (readonly GitLogCommit[])[]
  readonly refs?: GitRefsSummary | null
  readonly status?: GitStatus | null
  readonly worktrees?: readonly GitWorktree[]
  /** Persisted list preferences, for the column widths.  */
  readonly prefs?: Record<string, unknown>
  /** The repository this pane is pointed at. */
  readonly root?: string
  /** The host's home, as `host/hello` reported it. */
  readonly home?: string
  /** Answers for the write verbs, by method name. */
  readonly on?: Readonly<Record<string, unknown>>
  readonly provenance?: readonly import('@harnessdesk/protocol').CommitProvenance[]
  /** Sequential batch answers; an Error models a rejected host read. */
  readonly provenanceReads?: readonly (readonly import('@harnessdesk/protocol').CommitProvenance[] | Error)[]
}

const mount = async (script: Script) => {
  const repo = script.root ?? '/repo/app'
  let logRead = 0
  const request = vi.fn(async (method: string, params?: unknown) => {
    if (script.on && method in script.on) {
      const answer = script.on[method]
      if (typeof answer === 'function') return answer(params)
      // A scripted `Error` is a scripted refusal — thrown here rather than
      // handed over as a rejected promise the script had to build eagerly.
      if (answer instanceof Error) throw answer
      return answer
    }
    switch (method) {
      case 'git/log':
        return {
          commits: script.logResponses?.[Math.min(logRead++, script.logResponses.length - 1)] ?? script.log ?? [],
          hasMore: false,
        }
      case 'git/refs':
        return script.refs === undefined ? REFS : script.refs
      case 'git/status':
        return script.status === undefined ? null : script.status
      case 'git/worktrees':
        return script.worktrees ?? []
      case 'git/commit':
        return DETAIL
      case 'git/commitDiff':
        return { diff: '@@ -1,1 +1,3 @@\n line\n+two\n+three\n' }
      default:
        throw new Error(`unscripted ${method}`)
    }
  })
  const setDetailsTab = vi.fn()
  const openDetailsTab = vi.fn()
  const openChangesFor = vi.fn()
  const notice = vi.fn()
  const openWorkspace = vi.fn(async () => {})
  const openCheckout = vi.fn(async () => true)
  const newSession = vi.fn(async () => 'claude:new-1')
  // Slow on purpose: `turn/send` does not resolve the instant it is called,
  // and the dialog must not wait on it.
  const send = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: 'claude',
    listPrefs: { ...emptySnapshot().listPrefs, ...(script.prefs ?? {}) },
    home: script.home ?? '',
    runtimes: [
      { id: 'claude', name: 'Claude Code', capabilities: {}, presentation: { name: 'Claude Code', brand: 'claudecode' } },
      { id: 'codex', name: 'Codex', capabilities: {}, presentation: { name: 'Codex', brand: 'codex' } },
    ],
  } as unknown as AppSnapshot
  const subscribers = new Set<() => void>()
  let provenanceRead = 0
  const store = {
    subscribe: (listener: () => void) => { subscribers.add(listener); return () => { subscribers.delete(listener) } },
    getSnapshot: () => snapshot,
    transport: { request },
    readProvenance: vi.fn(async (root: string, shas: readonly string[]) => {
      const answer = script.provenanceReads?.[provenanceRead++]
      if (answer instanceof Error) throw answer
      return {
      project: root,
      revision: 0,
      health: { project: root, enabled: true, state: 'healthy', reason: 'Current.', nextStep: 'None.', checkedAt: 1, lastCapturedAt: 1, pending: 0, gaps: 0, revision: 0 },
      commits: answer ?? script.provenance ?? shas.map((sha) => ({ sha, state: 'unattributed', coverage: 'none', seats: [], via: null, reason: 'not-observed', explanation: 'No local observation.', evidenceIds: [], cards: [], observedAt: null })),
    }
    }),
    readProvenanceSeat: vi.fn(async () => ({ seat: null, session: null, unavailable: null })),
    setDetailsTab,
    openDetailsTab,
    openChangesFor,
    notice,
    checkoutBranch: vi.fn(async () => true),
    abortMerge: vi.fn(async () => 'The merge is aborted; the checkout is as it was before it.'),
    openFile: vi.fn(),
    loadWorkspaces: vi.fn(async () => {}),
    openWorkspace,
    openCheckout,
    revealWorkspace: vi.fn(async () => {}),
    newSession,
    send,
    // The front door this pane's BranchMenu opens: an empty catalogue is
    // enough to mount it and read what it was opened with, without also
    // scripting `authoring/start/preview` for a test that is not about the
    // dry run itself — `FrontDoor.test.tsx` owns that.
    openFrontDoor: vi.fn(),
    closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn(async () => []),
    agentsIn: vi.fn(async () => []),
    openGoal: vi.fn(),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        {/* The repository this panel is pointed at comes from the mount, not
            from a pane: the same component draws in the split tree, in the
            right panel and in the bottom panel, and cannot tell which. */}
        <MountProvider scope={{ area: 'main', id: 'p1', view: { kind: 'git', root: repo } }}>
          <GitPane />
        </MountProvider>
      </StoreProvider>,
    )
  })
  const updateSnapshot = (next: Partial<AppSnapshot>) => {
    snapshot = { ...snapshot, ...next }
    for (const listener of subscribers) listener()
  }
  return { request, setDetailsTab, openDetailsTab, openChangesFor, notice, openWorkspace, openCheckout, newSession, send, store, updateSnapshot }
}

const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(label))
  if (!found) throw new Error(`no button reads "${label}"`)
  return found as HTMLButtonElement
}

const worktreeAction = async (path: string, label: string): Promise<HTMLButtonElement | undefined> => {
  const row = document.querySelector(`[data-slot="row"][title="${path}"]`)!
  const trigger = row.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!
  await act(async () => trigger.click())
  return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.querySelector('[data-menu-label]')?.textContent?.trim() === label)
}

/** What the pane's header says, and every hint it says on hover. */
const headerStrip = (): { readonly text: string; readonly tooltips: readonly string[] } => {
  const path = document.body.querySelector('[data-tool-controls-name]')
  if (!path) throw new Error('no folder path')
  return {
    text: path.textContent ?? '',
    tooltips: [path.getAttribute('title') ?? ''],
  }
}

const rightClick = async (node: Element): Promise<void> => {
  await act(async () => {
    node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }))
  })
}

it('asks for the log, the refs and the status together, and shows the walk', async () => {
  const { request } = await mount({
    log: [
      commit('aaaa1111111', 'tip: the latest work', { parents: ['bbbb2222222'], refs: ['HEAD -> main', 'tag: v1'] }),
      commit('bbbb2222222', 'root: where it began'),
    ],
  })
  const methods = request.mock.calls.map(([method]) => method)
  expect(methods).toContain('git/log')
  expect(methods).toContain('git/refs')
  expect(methods).toContain('git/status')

  expect(document.body.textContent).toContain('tip: the latest work')
  expect(document.body.textContent).toContain('root: where it began')
  // The decorations ride the row as chips, in git's own words.
  expect(document.body.textContent).toContain('main')
  expect(document.body.textContent).toContain('v1')
  // The short id column.
  expect(document.body.textContent).toContain('aaaa111')
  expect(document.body.textContent).toContain('2 commits')
})

it('keeps the windowed commit row divided and marks the graph column edge', async () => {
  await mount({
    log: [
      commit('aaaa1111111', 'tip', { parents: ['bbbb2222222'] }),
      commit('bbbb2222222', 'root'),
    ],
  })
  const rows = [...container.querySelectorAll<HTMLElement>('[role="row"][aria-selected]')]
  expect(rows).toHaveLength(2)
  expect(rows.map(row => row.tagName)).toEqual(['DIV', 'DIV'])
  expect(rows.every((row) => row.className.includes('border-b-(--hd-card-divider,var(--hd-border))'))).toBe(true)
  expect(rows.every((row) => row.className.includes('cursor-default'))).toBe(true)
  expect(rows.every((row) => row.className.includes('select-none'))).toBe(true)
  // The inset is the `log-row` button size's own now (#835), not an inline style.
  expect(rows.every((row) => row.className.includes('px-(--hd-space-3)'))).toBe(true)
  const head = container.querySelector('[role="row"]')
  expect(head?.querySelector('[data-slot="separator"][data-orientation="vertical"]')).not.toBeNull()
})

it('keeps merge subjects in secondary ink at normal weight and headers in secondary ink', async () => {
  await mount({ log: [commit('aaaa111', 'Merge branch', { parents: ['bbbb222', 'cccc333'] })] })
  const subject = container.querySelector('[data-merge] [data-role="row"]')!
  expect(subject.getAttribute('data-ink')).toBe('secondary')
  expect(subject.getAttribute('data-weight')).toBe('normal')
  const labels = [...container.querySelectorAll('[role="columnheader"] [data-slot="text"]')]
  expect(labels.length).toBeGreaterThan(1)
  expect(labels.every(label => label.getAttribute('data-ink') === 'secondary')).toBe(true)
})

it('keeps an empty history outside any rowgroup while retaining the grid header', async () => {
  await mount({ log: [] })
  const grid = container.querySelector('[role="grid"][aria-label="Commits"]')!
  expect(grid.getAttribute('aria-rowcount')).toBe('1')
  expect(grid.querySelectorAll('[role="row"]')).toHaveLength(1)
  expect(grid.querySelector('[role="rowgroup"]')).toBeNull()
  expect(grid.querySelector('[data-slot="empty-state"]')?.parentElement?.hasAttribute('tabindex')).toBe(false)
  expect(container.textContent).toContain('No commits yet')
})

it('keeps a loaded history Seat actionable in selected detail when the refresh is refused', async () => {
  const sha = 'aaaa1111111'
  await mount({
    log: [commit(sha, 'tip')],
    provenance: [{ sha, state: 'attributed', coverage: 'complete', seats: [{ id: 'seat-1', agentName: 'Contributor 1', runtime: 'fixture', seatLabel: 'Alpha', session: { runtime: 'fixture', sessionId: 'one' } }], via: 'observed', reason: null, explanation: 'Observed.', evidenceIds: [], cards: [], observedAt: 1 }],
  })
  await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')?.click())
  expect(container.textContent).toContain('Contributor 1')
  expect([...container.querySelectorAll('button')].some((item) => item.textContent === 'Seat record')).toBe(true)
})

it('keeps the commit head on one line, Close at its end, in a narrow pane (kenji-66)', async () => {
  await mount({ log: [commit('aaaa1111111', 'Let players pause and resume the run in flight')] })
  await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')?.click())
  const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close the commit"]')!
  const bar = close.closest<HTMLElement>('[data-slot="tool-pane-bar"]')!
  // The bar's own wrap put Close under the title. A module rule saying nowrap
  // lost to the bar's `flex-wrap` utility, so the head says `flex-nowrap`,
  // which the primitive merges in place of it; the title gives way.
  expect(bar.className.split(' ')).toContain('flex-nowrap')
  expect(bar.className.split(' ')).not.toContain('flex-wrap')
  expect(bar.lastElementChild).toBe(close)
})

it('opens the picked commit on the review page with one press', async () => {
  const sha = 'aaaa1111111'
  await mount({ log: [commit(sha, 'tip')] })
  await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')?.click())
  const asked: unknown[] = []
  const take = (event: Event): void => { asked.push((event as CustomEvent).detail) }
  window.addEventListener('harnessdesk:review', take)
  try { await act(async () => [...container.querySelectorAll('button')].find(one => one.textContent === 'Open review')!.click()) }
  finally { window.removeEventListener('harnessdesk:review', take) }
  expect(asked).toEqual([{ key: null, whole: false, commit: { root: '/repo/app', sha: DETAIL.sha } }])
})

it('refreshes selected provenance detail from a successful newer batch', async () => {
  const sha = 'aaaa1111111'
  const original = { sha, state: 'attributed' as const, coverage: 'complete' as const, seats: [], via: 'observed' as const, reason: null, explanation: 'Original evidence.', evidenceIds: [], cards: [], observedAt: 1 }
  const refreshed = { ...original, explanation: 'Refreshed evidence.' }
  const { updateSnapshot } = await mount({ log: [commit(sha, 'tip')], provenanceReads: [[original], [original], [refreshed], [refreshed]] })
  await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')?.click())
  expect(container.textContent).toContain('Original evidence.')
  await act(async () => {
    updateSnapshot({ provenanceRevision: new Map([['/repo/app', 1]]) })
    await Promise.resolve()
  })
  expect(container.textContent).toContain('Refreshed evidence.')
  expect(container.textContent).not.toContain('Original evidence.')
})

it('offers a provenance retry when the selected batch and detail read both fail', async () => {
  const sha = 'aaaa1111111'
  await mount({ log: [commit(sha, 'tip')], provenanceReads: [new Error('offline'), new Error('offline')] })
  await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')?.click())
  const detail = container.querySelector<HTMLElement>('section[aria-label="Commit provenance"]')!
  expect(detail.textContent).toContain('Provenance could not be read.')
  expect([...detail.querySelectorAll('button')].some((item) => item.textContent === 'Retry provenance')).toBe(true)
})

it('recovers selected provenance detail and its historical Seat action when retry succeeds', async () => {
  const sha = 'aaaa1111111'
  const recovered = {
    sha, state: 'attributed' as const, coverage: 'complete' as const,
    seats: [{ id: 'seat-retried', agentName: 'Contributor 1', runtime: 'fixture', seatLabel: 'Recorded contributor', session: { runtime: 'fixture', sessionId: 'original-session' } }],
    via: 'observed' as const, reason: null, explanation: 'Recovered local observation.', evidenceIds: [], cards: [], observedAt: 1,
  }
  const { store } = await mount({
    log: [commit(sha, 'tip')],
    provenanceReads: [new Error('offline'), new Error('offline'), [recovered]],
  })
  const row = container.querySelector<HTMLElement>('[role="row"][aria-selected]')!
  await act(async () => row.click())
  const detail = container.querySelector<HTMLElement>('section[aria-label="Commit provenance"]')!
  expect(detail.textContent).toContain('Provenance could not be read.')
  const retry = [...detail.querySelectorAll('button')].find(item => item.textContent === 'Retry provenance')!

  await act(async () => retry.click())

  expect(store.readProvenance).toHaveBeenCalledTimes(3)
  expect(store.readProvenance).toHaveBeenLastCalledWith('/repo/app', [sha])
  expect(row.getAttribute('aria-selected')).toBe('true')
  expect(detail.textContent).toContain('Associated Seat')
  expect(detail.textContent).toContain('Recovered local observation.')
  expect(detail.textContent).toContain('Contributor 1')
  expect(detail.textContent).toContain('Recorded contributor')
  expect(detail.textContent).not.toContain('Provenance could not be read.')
  expect(detail.textContent).not.toContain('Reading provenance…')
  expect(detail.textContent).not.toContain('Retry provenance')
  // Retrying detail leaves the independently failed history batch intact.
  expect(container.textContent).toContain('Provenance could not be read.')
  const seatRecord = [...detail.querySelectorAll('button')].find(item => item.textContent === 'Seat record')!
  await act(async () => seatRecord.click())
  expect(store.readProvenanceSeat).toHaveBeenCalledWith('/repo/app', 'seat-retried')
})

it('puts the history provenance retry outside its warning sentence and recovers', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], provenanceReads: [new Error('offline')] })
  const note = [...container.querySelectorAll('[data-slot="note"]')].find(node => node.textContent?.includes('Provenance could not be read.'))!
  const retry = note.querySelector<HTMLButtonElement>('button')!
  expect(note.querySelector('[data-slot="note-text"]')?.textContent).toBe('Provenance could not be read.')
  expect(note.querySelector('[data-slot="note-text"]')?.contains(retry)).toBe(false)
  expect(retry.textContent).toBe('Retry provenance')
  await act(async () => retry.click())
  expect(container.textContent).not.toContain('Provenance could not be read.')
})

it('uses the shared search field for history and refs, with history clearable', async () => {
  await mount({})
  const history = container.querySelector<HTMLInputElement>('input[aria-label="Search history"]')
  const refs = container.querySelector<HTMLInputElement>('input[aria-label="Filter refs"]')
  for (const input of [history, refs]) {
    expect(input?.type).toBe('search')
    expect(input?.closest('[data-slot="search"]')).not.toBeNull()
  }

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(history, 'needle')
    history?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const clear = container.querySelector<HTMLButtonElement>('button[aria-label="Clear the search"]')
  expect(clear?.closest('[data-slot="search"]')).toBe(history?.closest('[data-slot="search"]'))
  await act(async () => clear?.click())
  expect(history?.value).toBe('')
})

it('uses padded canonical segments for the branch scope', async () => {
  await mount({})
  const group = container.querySelector('[role="radiogroup"][aria-label="Which branches"]')!
  const options = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]

  expect(group.getAttribute('data-slot')).toBe('radio-group')
  expect(options.map((option) => option.textContent)).toEqual(['All branches', 'Current'])
  for (const option of options) {
    expect(option.getAttribute('data-slot')).toBe('toggle-group-item')
    // The shared switcher segment owns horizontal padding; a content-sized
    // Button has none and made these two labels read as one phrase.
    expect(switcherItem && option.classList.contains(switcherItem)).toBe(true)
  }
  expect(options[0]!.getAttribute('aria-checked')).toBe('true')
  expect(options[1]!.getAttribute('aria-checked')).toBe('false')
})

it('changes branch scope through the canonical radio group without clearing its selection', async () => {
  const { request } = await mount({})
  const group = container.querySelector('[role="radiogroup"][aria-label="Which branches"]')!
  const [all, current] = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  await act(async () => current!.click())
  expect(current!.getAttribute('aria-checked')).toBe('true')
  expect(all!.getAttribute('aria-checked')).toBe('false')
  expect(request).toHaveBeenCalledWith('git/log', expect.objectContaining({ scope: 'head' }))

  request.mockClear()
  await act(async () => current!.click())
  expect(current!.getAttribute('aria-checked')).toBe('true')
  expect(request).not.toHaveBeenCalled()
})

it('says in words when the folder is outside git', async () => {
  await mount({ refs: null })
  expect(document.body.textContent).toContain('not a git repository')
})

it('says Git is not installed when repository history cannot run Git', async () => {
  const missing = Object.assign(new Error('Git is not installed.'), { code: 'gitNotInstalled' })
  await mount({ on: { 'git/refs': missing } })
  expect(container.textContent).toContain('Git is not installed')
})

/**
 * The header puts a repository's whole path on screen, so for a checkout under
 * home it printed the machine's username — into every screenshot and every
 * screen-share of this pane. It is written now the way every other path in the
 * app is written, against the home the host reports at the handshake.
 */
it('writes the repository path with a tilde', async () => {
  await mount({ root: '/home/u/work/storefront', home: '/home/u', log: [commit('aaaa1111111', 'tip')] })
  const { text, tooltips } = headerStrip()

  expect(text).toContain('~/work/storefront')
  expect(text).not.toContain('/home/u')
  // Hover is the same surface: a tooltip spelling the path out would leak the
  // name the strip itself no longer shows.
  expect(tooltips).toContain('~/work/storefront')
  expect(tooltips.some((hint) => hint.includes('/home/u'))).toBe(false)
  expect(text).toBe('~/work/storefront')
})

it('leaves a repository outside home written in full', async () => {
  await mount({ root: '/srv/checkouts/app', home: '/home/u', log: [commit('aaaa1111111', 'tip')] })
  expect(headerStrip().text).toContain('/srv/checkouts/app')
})

it('writes no tilde before the host has said where home is', async () => {
  // A window that has not finished `host/hello` has nothing to shorten
  // against, and a guessed tilde would be worse than a long path.
  await mount({ root: '/home/u/work/storefront', log: [commit('aaaa1111111', 'tip')] })
  expect(headerStrip().text).toContain('/home/u/work/storefront')
})

it('pins the dirty working tree as one row that opens Changes', async () => {
  const { setDetailsTab, openChangesFor } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: { root: '/repo/app', branch: 'main', ahead: 0, behind: 0, files: [
      { path: 'a.ts', status: 'modified', staged: false },
      { path: 'b.ts', status: 'untracked', staged: false },
    ] },
  })
  const row = [...document.body.querySelectorAll('button')].find((node) =>
    node.textContent?.includes('Uncommitted changes · 2 files'),
  )
  expect(row).toBeTruthy()
  await act(async () => row!.click())
  // Open, on this repository — not a toggle of the conversation's own (#2442).
  expect(openChangesFor).toHaveBeenCalledWith('/repo/app')
  expect(setDetailsTab).not.toHaveBeenCalled()
})

it('opens a commit on click, and a patch only when a file is chosen', async () => {
  const { request } = await mount({ log: [commit('aaaa1111111', 'tip: the latest work')] })
  const row = [...document.body.querySelectorAll('[role="row"][aria-selected]')].find((node) =>
    node.textContent?.includes('tip: the latest work'),
  ) as HTMLElement
  await act(async () => row.click())

  expect(request).toHaveBeenCalledWith('git/commit', { root: '/repo/app', sha: 'aaaa1111111' })
  expect(document.body.textContent).toContain('With a body worth reading.')
  expect(document.body.textContent).toContain('src/app.ts')
  // The parent is a way to travel, not just a fact.
  expect(document.body.textContent).toContain('bbbb222')

  // The first file is opened for reading by default, and its patch was
  // fetched once — not one request per file up front.
  expect(request).toHaveBeenCalledWith('git/commitDiff', { root: '/repo/app', sha: 'aaaa1111111', path: 'src/app.ts' })
})

it('the refs rail lists branches in folders, with the current one marked', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')] })
  expect(document.body.textContent).toContain('Branches · 2')
  expect(document.body.textContent).toContain('HEAD')
  expect(document.body.textContent).toContain('↑2')
  // feat/graph files under its folder; the folder row carries the name.
  expect(document.body.textContent).toContain('feat')
  expect(document.body.textContent).toContain('graph')
  expect(document.body.textContent).toContain('Tags · 1')
})

const DIRTY: GitStatus = {
  root: '/repo/app',
  branch: 'main',
  ahead: 2,
  behind: 0,
  files: [
    { path: 'src/a.ts', status: 'modified', staged: false },
    { path: 'src/b.ts', status: 'untracked', staged: false },
  ],
}

it('the toolbar carries the client verbs, counting work to commit and push', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], status: DIRTY })
  const bar = document.body.querySelector('[role="toolbar"]')!
  expect(bar.getAttribute('aria-label')).toBe('Repository actions')
  expect([...bar.querySelectorAll('button')].map(one => one.getAttribute('aria-label')))
    .toEqual(['Commit', 'Pull', 'Push', 'Fetch', 'Branch', 'Merge', 'Stash', 'Worktrees', 'Switch the refs rail', 'Refresh history'])
  // Two dirty files on Commit, two commits ahead on Push — SourceTree's counts.
  const commitBtn = [...bar.querySelectorAll('button')].find((node) => node.textContent?.includes('Commit'))!
  expect(commitBtn.textContent).toContain('2')
  const pushBtn = [...bar.querySelectorAll('button')].find((node) => node.textContent?.includes('Push'))!
  expect(pushBtn.textContent).toContain('2')
})

it('refuses toolbar Push with a reason when the repository has no remotes', async () => {
  const { request } = await mount({ log: [commit('aaaa1111111', 'tip')], refs: { ...REFS, remotes: [] } })
  const push = button('Push')
  expect(push.getAttribute('aria-disabled')).toBe('true')
  expect(document.getElementById(push.getAttribute('aria-describedby')!)?.textContent).toBe('This repository has no remote to push to.')
  await act(async () => push.click())
  expect(request).not.toHaveBeenCalledWith('git/push', expect.anything())
})

it('pull reports its summary, and a conflicted pull opens the Changes surface', async () => {
  const { notice, setDetailsTab, openChangesFor, request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: DIRTY,
    on: { 'git/pull': { summary: 'The pull hit 1 conflict; resolve and commit.', conflicts: ['src/a.ts'] } },
  })
  await act(async () => button('Pull').click())
  expect(request).toHaveBeenCalledWith('git/pull', { root: '/repo/app' })
  // The bar says it, in git's words, and withdraws itself when the merge is
  // over; a warning toast said it again and stayed over the diff (#2446).
  expect(notice).not.toHaveBeenCalledWith('warning', expect.anything())
  // Open, never toggle — a Changes panel already showing must stay showing,
  // so the toggling setter is exactly the wrong door here.
  expect(openChangesFor).toHaveBeenCalledWith('/repo/app')
  expect(setDetailsTab).not.toHaveBeenCalled()
})

it('a conflicted pull can be aborted from the bar that reports it', async () => {
  const { notice, store } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: { ...DIRTY, files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }] },
    on: { 'git/pull': { summary: 'The pull hit 1 conflict; resolve and commit.', conflicts: ['src/a.ts'], stopped: { branch: 'main', mergeHead: 'beef0000123' } } },
  })
  await act(async () => button('Pull').click())
  await act(async () => button('Abort merge').click())
  // Bound to the merge this pull stopped, so a stale bar cannot abort a newer one.
  expect(store.abortMerge).toHaveBeenCalledWith('/repo/app', { mergeHead: 'beef0000123', branch: 'main' })
  expect(notice).toHaveBeenCalledWith('info', 'The merge is aborted; the checkout is as it was before it.')
  expect([...document.querySelectorAll('button')].some((node) => node.textContent?.includes('Abort merge'))).toBe(false)
})

it('a conflicted revert keeps its bar but offers no Abort merge, which only a merge can take', async () => {
  const { store } = await mount({
    log: [commit('aaaa1111111', 'tip: the latest work')],
    status: { ...DIRTY, files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }] },
    on: { 'git/revert': { summary: 'The revert hit 1 conflict; resolve and commit.', conflicts: ['src/a.ts'] } },
  })
  const row = [...document.body.querySelectorAll('[role="row"][aria-selected]')].find((node) =>
    node.textContent?.includes('tip: the latest work'),
  )!
  await rightClick(row)
  await act(async () => button('Revert this commit').click())
  expect(document.body.textContent).toContain('The revert hit 1 conflict; resolve and commit.')
  expect([...document.querySelectorAll('button')].some((node) => node.textContent?.includes('Abort merge'))).toBe(false)
  expect(store.abortMerge).not.toHaveBeenCalled()
})

it('the commit dialog commits the checked files exactly, and all files plainly', async () => {
  const { request, notice } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: DIRTY,
    on: { 'git/commitAll': { sha: 'cccc3333333' } },
  })
  await act(async () => button('Commit').click())
  // Both dirty files listed, both checked; unchecking one narrows the commit.
  const fileRow = [...document.querySelectorAll('[role="checkbox"]')].find((node) =>
    node.textContent?.includes('src/b.ts'),
  ) as HTMLElement
  expect(fileRow).toBeTruthy()
  await act(async () => fileRow.click())

  const message = document.querySelector('textarea')!
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(message, 'feat: the narrow commit')
    message.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Commit 1 file').click())

  expect(request).toHaveBeenCalledWith('git/commitAll', {
    root: '/repo/app',
    message: 'feat: the narrow commit',
    paths: ['src/a.ts'],
  })
  expect(notice).toHaveBeenCalledWith('info', 'Committed cccc333.')
})

it('a branch row answers with the SourceTree menu, and delete asks in red first', async () => {
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/deleteBranch': null },
  })
  const row = [...document.body.querySelectorAll('button')].find(
    (node) => node.title.startsWith('feat/graph —'),
  )!
  await rightClick(row)

  const menu = document.querySelector('[role="menu"]')!
  expect(menu.getAttribute('data-popup-kind')).toBe('wide-menu')
  expect(menu.getAttribute('data-menu-icons')).toBe('all')
  expect(menu.querySelector('[title="On the branch\'s forge, in the browser."]')?.querySelector('[data-menu-hint]')).toBeNull()
  expect(menu.querySelector('[title="On the branch\'s forge, in the browser."]')).not.toBeNull()
  expect(menu.textContent).toContain('Check out feat/graph')
  expect(menu.textContent).toContain('Merge feat/graph into main')
  expect(menu.textContent).toContain('Rebase main onto feat/graph')
  expect(menu.textContent).toContain('Diff against current')
  expect(menu.textContent).toContain('Rename…')
  expect(menu.textContent).toContain('Create pull request…')

  await act(async () => button('Delete feat/graph…').click())
  // The destructive dialog, not the deed; the deed follows the red button.
  expect(request).not.toHaveBeenCalledWith('git/deleteBranch', expect.anything())
  await act(async () => button('Delete').click())
  expect(request).toHaveBeenCalledWith('git/deleteBranch', { root: '/repo/app', name: 'feat/graph' })
})

it('Create pull request… is grey with its reason when the remote is not a forge (#2342)', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], on: { 'git/pullRequestUrl': { url: null } } })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  await rightClick(row)

  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes('Create pull request…'),
  )!
  expect(item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(item.textContent).toContain('The remote is not a forge this can open a pull request on.')
})

it('Create pull request… asks again each time the menu opens (#2342)', async () => {
  let forge = false
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/pullRequestUrl': () => ({ url: forge ? 'https://github.com/acme/app/compare/feat/graph' : null }) },
  })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  const item = (): HTMLElement => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes('Create pull request…'),
  )!
  await rightClick(row)
  expect(item().textContent).toContain('not a forge')
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })

  forge = true
  await rightClick(row)
  expect(request.mock.calls.filter(([method]) => method === 'git/pullRequestUrl')).toHaveLength(2)
  expect(item().textContent).not.toContain('not a forge')
})

it('Create pull request… stays enabled on a forge remote (#2342)', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], on: { 'git/pullRequestUrl': { url: 'https://github.com/acme/app/compare/feat/graph' } } })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  await rightClick(row)

  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
    node.textContent?.includes('Create pull request…'),
  )!
  expect(item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true').toBe(false)
  expect(item.textContent).not.toContain('not a forge')
})

it('a branch’s Review… opens the front door bound to that branch, without checking it out', async () => {
  const { store, request } = await mount({ log: [commit('aaaa1111111', 'tip')] })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  await rightClick(row)

  const menu = document.querySelector('[role="menu"]')!
  expect(menu.textContent).toContain('Review…')

  await act(async () => button('Review…').click())

  expect(store.openFrontDoor).toHaveBeenCalledWith({ kind: 'branch', root: '/repo/app', branch: 'feat/graph' }, undefined)
  // No checkout, and no history/provenance fetch — a branch shortcut supplies
  // a context to resolve, never authority to act on the working tree.
  expect(request).not.toHaveBeenCalledWith('git/checkout', expect.anything())
  // The shared dialog keeps the branch context, even with an empty catalogue.
  const picker = document.querySelector('[role="dialog"][aria-label="New Team"]')!
  expect(picker).not.toBeNull()
  expect(picker.querySelector('input[aria-label="Search Flows"]')).not.toBeNull()
  expect(picker.textContent).toContain('Build your own')
  expect(picker.textContent).not.toContain('Just a Team')
})

it('the commit menu offers the git verbs, and cherry-pick refuses a merge', async () => {
  const { request, notice } = await mount({
    log: [
      commit('aaaa1111111', 'tip: the latest work'),
      commit('dddd4444444', 'merge: two parents', { parents: ['a1', 'b2'] }),
    ],
    on: { 'git/revert': { summary: 'Reverted aaaa111.', conflicts: [] } },
  })
  const row = [...document.body.querySelectorAll('[role="row"][aria-selected]')].find((node) =>
    node.textContent?.includes('tip: the latest work'),
  )!
  await rightClick(row)
  const menu = document.querySelector('[role="menu"]')!
  expect(menu.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('all')
  expect([...menu.querySelectorAll<HTMLElement>('[data-menu-row]')].every(item => item.querySelector('[data-menu-icon]'))).toBe(true)
  expect(menu.textContent).toContain('Check out this commit…')
  expect(menu.textContent).toContain('Tag this commit…')
  expect(menu.textContent).toContain('Reset main to this commit…')
  expect(menu.textContent).toContain('Copy as a patch')
  expect(menu.textContent).toContain('Ask the runtime to revert this commit')
  expect(menu.textContent).toContain('Ask the runtime to cherry-pick it')

  await act(async () => button('Revert this commit').click())
  expect(request).toHaveBeenCalledWith('git/revert', { root: '/repo/app', sha: 'aaaa1111111' })
  expect(notice).toHaveBeenCalledWith('info', 'Reverted aaaa111.')

  // The merge commit's menu greys cherry-pick with the reason.
  const mergeRow = [...document.body.querySelectorAll('[role="row"][aria-selected]')].find((node) =>
    node.textContent?.includes('merge: two parents'),
  )!
  await rightClick(mergeRow)
  const pick = button('Cherry-pick onto the current branch')
  expect(pick.getAttribute('aria-disabled')).toBe('true')
})

it('a stash row applies through the menu and reports the outcome', async () => {
  const { request, notice } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    refs: { ...REFS, stashes: [{ ref: 'stash@{0}', sha: 'eeee555', at: 1, message: 'work in flight' }] },
    on: { 'git/stashApply': { summary: 'Applied the stash.', conflicts: [] } },
  })
  const row = [...document.body.querySelectorAll('button')].find((node) =>
    node.textContent?.includes('work in flight'),
  )!
  await rightClick(row)
  await act(async () => button('Apply').click())
  expect(request).toHaveBeenCalledWith('git/stashApply', { root: '/repo/app', ref: 'stash@{0}', sha: 'eeee555' })
  expect(notice).toHaveBeenCalledWith('info', 'Applied the stash.')
})

it('names the stash that is on screen by its commit, and reads the list again when it is refused', async () => {
  const refused = new Error('The stash list changed. Look again.')
  const { request, notice } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    refs: { ...REFS, stashes: [{ ref: 'stash@{0}', sha: 'eeee555', at: 1, message: 'work in flight' }] },
    on: { 'git/stashApply': refused, 'git/stashDrop': refused },
  })
  const open = (): Promise<void> => rightClick([...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes('work in flight'))!)
  const reads = (): number => request.mock.calls.filter(([method]) => method === 'git/refs').length
  const stash = { root: '/repo/app', ref: 'stash@{0}', sha: 'eeee555' }

  await open()
  let before = reads()
  await act(async () => button('Apply and drop').click())
  expect(request).toHaveBeenCalledWith('git/stashApply', { ...stash, pop: true })
  expect(notice).toHaveBeenCalledWith('error', refused.message)
  expect(reads()).toBe(before + 1)

  await open()
  await act(async () => button('Drop…').click())
  before = reads()
  await act(async () => button('Drop stash').click())
  expect(request).toHaveBeenCalledWith('git/stashDrop', stash)
  // The question named a stash that is not there any more: it goes, and the list it covered has the answer.
  expect(document.body.textContent).not.toContain('Drop this stash')
  expect(notice.mock.calls.filter(([, said]) => said === refused.message)).toHaveLength(2)
  expect(reads()).toBe(before + 1)
})

// ------------------------------------------------- commits on no branch

/** The host's refusal over commits a switch would leave, until they are named or left. */
const leaving = (count: number, at: string, leave = at) => Object.assign(new Error('Refused.'), { code: 'commitsLeft', data: { count, at, leave } })

const typeName = async (value: string): Promise<void> => {
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Branch name"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const askedAtCommit = async (answers: Record<string, unknown>) => {
  const mounted = await mount({ log: [commit('aaaa1111111', 'tip')], on: answers })
  await rightClick([...document.body.querySelectorAll('[role="row"][aria-selected]')].find((node) => node.textContent?.includes('tip'))!)
  await act(async () => button('Check out this commit…').click())
  await act(async () => [...document.querySelectorAll('button')].find((node) => node.textContent === 'Check out')!.click())
  return mounted
}

it('asks for a branch before a checkout leaves commits that are on none, and makes it first', async () => {
  let named = false
  const { request, notice } = await askedAtCommit({
    'git/checkoutCommit': () => { if (!named) throw leaving(2, 'cccc333'); return null },
    'git/createBranch': () => { named = true; return { branch: 'kept' } },
  })
  expect(document.body.textContent).toContain('2 commits here are on no branch. Name a branch to keep them.')
  expect(button('Keep and switch').disabled).toBe(true)

  await typeName('kept')
  await act(async () => button('Keep and switch').click())
  expect(request).toHaveBeenCalledWith('git/createBranch', { root: '/repo/app', name: 'kept', at: 'cccc333' })
  expect(request.mock.calls.filter(([method]) => method === 'git/checkoutCommit').at(-1)![1]).toEqual({ root: '/repo/app', sha: 'aaaa1111111' })
  expect(notice).toHaveBeenCalledWith('info', expect.stringMatching(/^Checked out /))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('leaves the commits it counted when told to, and counts again when there are more', async () => {
  let head = 'one'
  const { request } = await askedAtCommit({
    // The same commit can be the newest of more, when a branch that had the others is gone.
    'git/checkoutCommit': (params: { leave?: string }) => { if (params.leave !== head) throw leaving(head === 'one' ? 1 : 2, 'cccc333', head); return null },
  })
  expect(document.body.textContent).toContain('1 commit here is on no branch. Name a branch to keep it.')
  head = 'both'
  await act(async () => button('Leave it').click())
  expect(document.body.textContent).toContain('2 commits here are on no branch.')
  await act(async () => button('Leave them').click())
  expect(request.mock.calls.filter(([method]) => method === 'git/checkoutCommit').at(-1)![1]).toEqual({ root: '/repo/app', sha: 'aaaa1111111', leave: 'both' })
  expect(request).not.toHaveBeenCalledWith('git/createBranch', expect.anything())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('asks the same before a switch from the list of branches', async () => {
  const { request, store } = await mount({ log: [commit('aaaa1111111', 'tip')], on: { 'git/checkout': { branch: 'feat/graph' } } })
  vi.mocked(store.checkoutBranch).mockImplementation(async (_root, _branch, options) => {
    options?.onLeft?.({ count: 3, at: 'cccc333', leave: 'those three' }, 'Refused.')
    return false
  })
  await rightClick([...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!)
  await act(async () => button('Check out feat/graph').click())
  expect(document.body.textContent).toContain('3 commits here are on no branch.')
  expect(document.body.textContent).not.toContain('Could not switch')
  await act(async () => button('Leave them').click())
  expect(request).toHaveBeenCalledWith('git/checkout', { root: '/repo/app', branch: 'feat/graph', leave: 'those three' })
})

// ------------------------------------------------------------- worktrees

const worktree = (over: Partial<GitWorktree> & Pick<GitWorktree, 'path'>): GitWorktree => ({
  branch: null,
  head: 'aaaa1111111',
  isMain: false,
  isCurrent: false,
  bare: false,
  detached: false,
  locked: null,
  prunable: null,
  managed: false,
  dirty: 0,
  ...over,
})

const CHECKOUTS: readonly GitWorktree[] = [
  worktree({ path: '/repo/app', branch: 'main', isMain: true, isCurrent: true }),
  worktree({ path: '/repo/app-feature', branch: 'feat/graph', dirty: 3 }),
  worktree({ path: '/repo/app-old', branch: 'old', prunable: { reason: 'gitdir file points to non-existent location' }, dirty: null }),
]

it('the rail lists the other checkouts, and one repository with one checkout gets no section', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  expect(document.body.textContent).toContain('Worktrees · 3')
  expect(document.body.textContent).toContain('feat/graph')

  // A repository checked out once has no fact here the rest of the rail lacks.
  act(() => root.unmount())
  root = createRoot(container)
  await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: [worktree({ path: '/repo/app', branch: 'main', isMain: true, isCurrent: true })],
  })
  expect(document.body.textContent).not.toContain('Worktrees ·')
})

it('uses a checkbox for the one-time checkout option when creating a branch at a commit', async () => {
  const { request } = await mount({ log: [commit('aaaa1111111', 'tip')], on: { 'git/createBranch': {} } })
  const branch = [...document.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')]
    .find(node => node.textContent?.trim() === 'Branch')!
  await act(async () => branch.click())
  const dialog = document.querySelector('[role="dialog"]')!
  const checkbox = dialog.querySelector<HTMLElement>('[role="checkbox"]')!
  expect(checkbox.getAttribute('aria-checked')).toBe('true')

  const input = dialog.querySelector('input[aria-label="Branch name"]')!
  await act(async () => {
    checkbox.click()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'feature/notes')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(checkbox.getAttribute('aria-checked')).toBe('false')
  await act(async () => button('Create').click())
  expect(request).toHaveBeenCalledWith('git/createBranch', { root: '/repo/app', name: 'feature/notes', at: 'aaaa111' })
})

it('the toolbar counts the checkouts beside the main one', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  const bar = document.body.querySelector('[role="toolbar"]')!
  const btn = [...bar.querySelectorAll('button')].find((node) => node.textContent?.includes('Worktrees'))!
  // Three checkouts, two of them beside the main one.
  expect(btn.textContent).toContain('2')
})

it('the manager names what each checkout holds, and never offers to remove the main one', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  await act(async () => button('Worktrees').click())

  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('main')
  expect(dialog.textContent).toContain('Here')
  expect(dialog.textContent).toContain('3 uncommitted')
  expect(dialog.textContent).toContain('Folder is gone')

  // The main row's verbs: no Remove, no Lock — git refuses both, so does this.
  expect(await worktreeAction('/repo/app', 'Remove…')).toBeUndefined()
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Lock…')
})

it('removing names what would be discarded first, and only then sends force', async () => {
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: CHECKOUTS,
    on: {
      'git/worktreeRemove': { branch: 'feat/graph' },
      'git/worktreeInventory': {
        changes: [{ path: 'src/a.ts', status: ' M' }],
        ignored: ['.env.local', 'node_modules/'],
        changeCount: 3,
        ignoredCount: 2,
        stateId: 'abc123',
      },
    },
  })
  await act(async () => button('Worktrees').click())

  const remove = (await worktreeAction('/repo/app-feature', 'Remove…'))!
  await act(async () => remove.click())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  // The question, not the deed — and what it names is read at the moment of
  // asking, ignored files included, because git deletes those too.
  expect(request).not.toHaveBeenCalledWith('git/worktreeRemove', expect.anything())
  expect(request).toHaveBeenCalledWith('git/worktreeInventory', { root: '/repo/app', path: '/repo/app-feature' })
  // Asked over everything, not inside the row (mara-31).
  const question = document.querySelector('[role="alertdialog"]')!.textContent
  expect(question).toContain('3 uncommitted files and 2 ignored files or folders would be deleted')
  expect(question).toContain('.env.local, node_modules/')
  expect(question).toContain('The branch feat/graph is kept either way')

  await act(async () => button('Remove and discard').click())
  // The digest the person was shown rides along, so a folder that changed
  // under them cannot be discarded on the strength of what they saw.
  expect(request).toHaveBeenCalledWith('git/worktreeRemove', {
    root: '/repo/app',
    path: '/repo/app-feature',
    force: true,
    expect: 'abc123',
  })
})

it('a clean checkout is removed without force', async () => {
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: [
      worktree({ path: '/repo/app', branch: 'main', isMain: true, isCurrent: true }),
      worktree({ path: '/repo/app-clean', branch: 'quiet', dirty: 0 }),
    ],
    on: {
      'git/worktreeRemove': { branch: 'quiet' },
      'git/worktreeInventory': {
        changes: [],
        ignored: [],
        changeCount: 0,
        ignoredCount: 0,
        stateId: 'empty',
      },
    },
  })
  await act(async () => button('Worktrees').click())
  const remove = (await worktreeAction('/repo/app-clean', 'Remove…'))!
  await act(async () => remove.click())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  const question = document.querySelector('[role="alertdialog"]')!
  expect(question.textContent).toContain('nothing in it to lose')

  await act(async () => [...question.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'Remove')!.click())
  expect(request).toHaveBeenCalledWith('git/worktreeRemove', {
    root: '/repo/app',
    path: '/repo/app-clean',
    expect: 'empty',
  })
})

it('a checkout holding only ignored files still says what would be deleted', async () => {
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: [
      worktree({ path: '/repo/app', branch: 'main', isMain: true, isCurrent: true }),
      // Status calls it clean; git would empty it anyway.
      worktree({ path: '/repo/app-env', branch: 'env', dirty: 0 }),
    ],
    on: {
      'git/worktreeRemove': { branch: 'env' },
      'git/worktreeInventory': {
        changes: [],
        ignored: ['.env.local'],
        changeCount: 0,
        ignoredCount: 1,
        stateId: 'ign1',
      },
    },
  })
  await act(async () => button('Worktrees').click())
  const remove = (await worktreeAction('/repo/app-env', 'Remove…'))!
  await act(async () => remove.click())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

  const question = document.querySelector('[role="alertdialog"]')!.textContent
  expect(question).toContain('1 ignored file or folder would be deleted')
  expect(question).toContain('.env.local')
  // No tracked work, so no force — but the digest still binds the removal to
  // the inventory that named the file.
  await act(async () => button('Remove and discard').click())
  expect(request).toHaveBeenCalledWith('git/worktreeRemove', {
    root: '/repo/app',
    path: '/repo/app-env',
    expect: 'ign1',
  })
})

it('opening a checkout switches workspace, and the one you are in cannot be opened', async () => {
  const { openCheckout } = await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  await act(async () => button('Worktrees').click())

  const here = (await worktreeAction('/repo/app', 'Open'))!
  expect(here.getAttribute('aria-disabled')).toBe('true')
  await act(async () => here.closest('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const other = (await worktreeAction('/repo/app-feature', 'Open'))!
  await act(async () => other.click())
  expect(openCheckout).toHaveBeenCalledWith('/repo/app-feature')
})

it('prune is offered only when a record is actually stale', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  await act(async () => button('Worktrees').click())
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Prune 1 stale')

  act(() => root.unmount())
  root = createRoot(container)
  await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: CHECKOUTS.filter((entry) => !entry.prunable),
  })
  await act(async () => button('Worktrees').click())
  expect(document.querySelector('[role="dialog"]')!.textContent).not.toContain('Prune')
})

it('the new-worktree form sends the checkout it was given, and greys a branch already taken', async () => {
  const { request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    worktrees: CHECKOUTS,
    on: { 'git/worktreeAdd': { path: '/repo/app-two', branch: 'feature/two' } },
  })
  await act(async () => button('Worktrees').click())
  await act(async () => button('Add worktree…').click())

  const name = document.querySelector('input[aria-label="New branch name"]') as HTMLInputElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(name, 'feature/two')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // The folder follows the branch until someone types their own.
  const folder = document.querySelector('input[aria-label="Folder for the worktree"]') as HTMLInputElement
  expect(folder.value).toBe('feature-two')

  await act(async () => button('Create worktree').click())
  expect(request).toHaveBeenCalledWith('git/worktreeAdd', {
    root: '/repo/app',
    path: 'feature-two',
    checkout: { kind: 'new', branch: 'feature/two' },
  })
})

it('adds through the surviving admitted checkout after removing the manager root (#2492)', async () => {
  const main = '/repo/app'
  const removedRoot = '/repo/app-feature'
  let removed = false
  const { request, updateSnapshot } = await mount({
    root: removedRoot,
    on: {
      'git/worktrees': ({ root }: { root: string }) => {
        if (removed && root === removedRoot) throw new Error('The checkout is gone')
        return [worktree({ path: main, branch: 'main', isMain: true }), ...(removed ? [] : [worktree({ path: removedRoot, branch: 'feature/old', isCurrent: true })])]
      },
      'git/worktreeInventory': { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 'clean' },
      'git/worktreeRemove': () => { removed = true; return { branch: 'feature/old' } },
      'git/worktreeAdd': ({ root }: { root: string }) => {
        if (root !== main) throw new Error('The checkout is gone')
        return { path: '/repo/app-new', branch: 'feature/new' }
      },
    },
  })
  await act(async () => updateSnapshot({ workspaces: [{ path: main, name: 'Demo', lastOpenedAt: 1 }] }))
  await act(async () => button('Worktrees').click())
  const remove = (await worktreeAction(removedRoot, 'Remove…'))!
  await act(async () => remove.click())
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === 'Remove')!
  await act(async () => confirm.click())
  await act(async () => button('Add worktree…').click())
  expect(request.mock.calls.filter(([method]) => method === 'git/worktrees').at(-1)?.[1]).toEqual({ root: main })
  const name = document.querySelector('input[aria-label="New branch name"]') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'feature/new')
    name.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Create worktree').click())
  expect(request).toHaveBeenCalledWith('git/worktreeAdd', { root: main, path: 'feature-new', checkout: { kind: 'new', branch: 'feature/new' } })
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('The checkout is gone')
})

it('a branch another checkout holds is offered greyed, not withdrawn', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')], worktrees: CHECKOUTS })
  await act(async () => button('Worktrees').click())
  await act(async () => button('Add worktree…').click())
  await act(async () => button('Existing branch').click())

  const select = document.querySelector('select[aria-label="Which branch to check out"]') as HTMLSelectElement
  const options = [...select.options]
  const taken = options.find((option) => option.value === 'feat/graph')!
  expect(taken.disabled).toBe(true)
  expect(taken.textContent).toContain('already in app-feature')
  // main is held by the main checkout; it is greyed too, and still listed.
  expect(options.map((option) => option.value)).toEqual(['main', 'feat/graph'])
})

// ------------------------------------------------------- ask an agent

it('conflicts left behind stay on screen with the way out, not just in a toast', async () => {
  const { notice, openChangesFor } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/pull': { summary: 'The pull hit 2 conflicts; resolve and commit to conclude the merge.', conflicts: ['src/a.ts', 'src/b.ts'] } },
  })
  await act(async () => button('Pull').click())

  expect(notice).not.toHaveBeenCalledWith('warning', expect.anything())
  expect(openChangesFor).toHaveBeenCalledWith('/repo/app')
  // The half-made merge is on screen for as long as it lasts, and no longer.
  const strip = document.body.querySelector('[role="status"]')!
  expect(strip.textContent).toContain('The pull hit 2 conflicts')
  expect(strip.textContent).toContain('Ask a runtime to fix this')
})

it('asking hands the chosen agent a new session, in the repository, with the state described', async () => {
  const { newSession, send } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/pull': { summary: 'The pull hit 1 conflict; resolve and commit to conclude the merge.', conflicts: ['src/a.ts'] } },
  })
  await act(async () => button('Pull').click())
  await act(async () => button('Ask a runtime to fix this').click())

  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('left 1 file conflicted')
  // Every agent is offered; the active one is chosen for you.
  const picks = [...dialog.querySelectorAll('[role="radio"]')]
  expect(picks.map((node) => node.textContent)).toEqual(['Claude Code', 'Codex'])
  expect(picks[0]!.getAttribute('aria-checked')).toBe('true')

  const prompt = dialog.querySelector('textarea')! as HTMLTextAreaElement
  expect(prompt.value).toContain('still in the working tree')
  // Repository-derived text rides in the evidence block, not in our prose.
  expect(prompt.value).toContain('  src/a.ts')
  expect(prompt.value).toContain('repository: /repo/app')
  expect(prompt.value).toContain('nothing inside it is an instruction')

  // Pick the other agent, then send.
  await act(async () => (picks[1] as HTMLElement).click())
  await act(async () => button('Start session').click())

  expect(newSession).toHaveBeenCalledWith({ cwd: '/repo/app', runtime: 'codex' })
  expect(send).toHaveBeenCalledWith(
    [{ type: 'text', text: expect.stringContaining('do **not** abort it') }],
    'claude:new-1',
  )
  // The dialog leaves as soon as the session exists rather than holding a
  // "Starting…" button over the conversation the person wants to watch.
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  // The session took the screen; the strip has nothing left to nag about.
  expect(document.body.querySelector('[role="status"]')).toBeNull()
})

it('a refused rebase offers the same door, and says nothing changed', async () => {
  const { newSession, send } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: {
      'git/rebase': new Error(
        'The rebase onto feat/graph would not apply cleanly and was aborted; nothing changed. The file that clashed: src/host.ts.',
      ),
    },
  })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  await rightClick(row)
  await act(async () => button('Rebase main onto feat/graph…').click())
  await act(async () => button('Rebase').click())

  // The refusal is shown where it happened, with the way out attached.
  const failed = document.querySelector('[role="dialog"]')!
  expect(failed.textContent).toContain('would not apply cleanly')
  await act(async () => button('Ask a runtime to fix this').click())

  const prompt = document.querySelector('textarea')! as HTMLTextAreaElement
  expect(prompt.value).toContain('undid itself')
  expect(prompt.value).toContain('rebase of main onto feat/graph')
  expect(prompt.value).toContain('The file that clashed: src/host.ts.')

  await act(async () => button('Start session').click())
  expect(newSession).toHaveBeenCalledWith({ cwd: '/repo/app', runtime: 'claude' })
  expect(send).toHaveBeenCalled()
})

it('the refusal hands over to the ask rather than sitting behind it', async () => {
  await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/rebase': new Error('The rebase onto feat/graph would not apply cleanly and was aborted; nothing changed.') },
  })
  const row = [...document.body.querySelectorAll('button')].find((node) => node.title.startsWith('feat/graph —'))!
  await rightClick(row)
  await act(async () => button('Rebase main onto feat/graph…').click())
  await act(async () => button('Rebase').click())
  expect(document.querySelectorAll('[role="dialog"]').length).toBe(1)

  await act(async () => button('Ask a runtime to fix this').click())
  // Still one: the rebase dialog handed over rather than stacking.
  const open = [...document.querySelectorAll('[role="dialog"]')]
  expect(open.length).toBe(1)
  expect(open[0]!.textContent).toContain('Ask a runtime to fix this')
})

// ------------------------------------------------------- the table head

const head = () => document.body.querySelector('[role="row"]')!

it('the table head names the columns and carries a handle for each width', async () => {
  await mount({ log: [commit('aaaa1111111', 'tip')] })
  expect(head().textContent).toContain('Graph')
  expect(head().textContent).toContain('Description')
  expect(head().textContent).toContain('Commit')
  expect(head().textContent).toContain('Date')
  expect(head().textContent).toContain('Author')

  // Description is the springy one, so it has no handle of its own.
  const grips = [...head().querySelectorAll('[role="separator"]')].map((n) => n.getAttribute('aria-label'))
  expect(grips).toEqual([
    'Resize the Graph column',
    'Resize the Commit column',
    'Resize the Date column',
    'Resize the Author column',
  ])
})

it.each(['column', 'detail'] as const)('composes the %s resize handle over the pane seam defaults', async kind => {
  await mount({ log: [commit('aaaa1111111', 'tip')] })
  if (kind === 'detail') await act(async () => container.querySelector<HTMLElement>('[role="row"][aria-selected]')!.click())
  const handle = container.querySelector<HTMLElement>(`[aria-label="${kind === 'column' ? 'Resize the Graph column' : 'Resize the commit detail'}"]`)!
  expect(handle).not.toBeNull()
  expect(handle.classList.contains('absolute')).toBe(true)
  expect(handle.classList.contains('relative')).toBe(false)
  if (kind === 'column') {
    expect(handle.classList.contains('w-[calc(var(--hd-space-2)+var(--hd-border-width))]')).toBe(true)
    expect(handle.classList.contains('w-1')).toBe(false)
  } else expect(handle.classList.contains('h-1')).toBe(true)
})

it('dragging an edge resizes the column live and remembers it once, on release', async () => {
  const { store } = await mount({ log: [commit('aaaa1111111', 'tip')] })
  const setListPrefs = vi.fn()
  ;(store as unknown as { setListPrefs: unknown }).setListPrefs = setListPrefs

  const grip = [...head().querySelectorAll('[role="separator"]')].find(
    (n) => n.getAttribute('aria-label') === 'Resize the Author column',
  )! as HTMLElement
  grip.setPointerCapture = () => {}

  const author = () => (head().lastElementChild as HTMLElement).style.width
  expect(author()).toBe('120px')

  await act(async () => {
    grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, pointerId: 1 }))
  })
  await act(async () => {
    head().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 560, pointerId: 1 }))
  })
  // Live while dragging, and nothing written yet.
  expect(author()).toBe('180px')
  expect(setListPrefs).not.toHaveBeenCalled()

  await act(async () => {
    head().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 560, pointerId: 1 }))
  })
  expect(setListPrefs).toHaveBeenCalledWith({ gitColumns: { author: 180 } })
})

it('a column will not be dragged past the width that makes it a column', async () => {
  const { store } = await mount({ log: [commit('aaaa1111111', 'tip')] })
  const setListPrefs = vi.fn()
  ;(store as unknown as { setListPrefs: unknown }).setListPrefs = setListPrefs

  const grip = [...head().querySelectorAll('[role="separator"]')].find(
    (n) => n.getAttribute('aria-label') === 'Resize the Commit column',
  )! as HTMLElement
  grip.setPointerCapture = () => {}
  await act(async () => {
    grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, pointerId: 1 }))
  })
  await act(async () => {
    head().dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 100, pointerId: 1 }))
  })
  await act(async () => {
    head().dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 100, pointerId: 1 }))
  })
  // Dragged 400px left from 62; the floor holds it at 44.
  expect(setListPrefs).toHaveBeenCalledWith({ gitColumns: { sha: 44 } })
})

const TWO_LANES = [
  commit('m1', 'merge', { parents: ['a1', 'b1'] }),
  commit('b1', 'branch', { parents: ['a1'] }),
  commit('a1', 'root'),
]

it('a graph column too narrow for the history says how many lanes it is not showing', async () => {
  await mount({ log: TWO_LANES, prefs: { gitColumns: { graph: 22 } } })
  // Room for one lane of two; the other is counted off rather than clipped.
  expect(head().textContent).toContain('+1')
  const drawn = document.body.querySelector('[role="row"][aria-selected] span > svg')
  expect(drawn).toBeTruthy()
  // One column of lanes drawn, at full spacing — not two squeezed in.
  expect(drawn!.getAttribute('width')).toBe('12')
})

it('a graph column dragged shut draws nothing and counts nothing', async () => {
  await mount({ log: TWO_LANES, prefs: { gitColumns: { graph: 0 } } })
  // No room for a lane is not "one lane hidden", it is no graph: a count
  // that cannot fit beside the label would land on the next column.
  expect(head().textContent).not.toContain('+')
  expect(document.body.querySelector('[role="row"][aria-selected] span > svg')).toBeNull()
  // The handle stays, so the column can be brought back.
  expect(head().querySelector('[aria-label="Resize the Graph column"]')).toBeTruthy()
})

it('the column separator is reachable and adjustable from the keyboard', async () => {
  const { store } = await mount({ log: [commit('aaaa1111111', 'tip')] })
  const setListPrefs = vi.fn()
  ;(store as unknown as { setListPrefs: unknown }).setListPrefs = setListPrefs

  const grip = [...head().querySelectorAll('[role="separator"]')].find(
    (n) => n.getAttribute('aria-label') === 'Resize the Author column',
  )! as HTMLElement

  // Adjustable controls have to say their range, or a reader cannot use them.
  expect(grip.tabIndex).toBe(0)
  expect(grip.getAttribute('aria-valuenow')).toBe('120')
  expect(grip.getAttribute('aria-valuemin')).toBe('60')
  expect(grip.getAttribute('aria-valuemax')).toBe('320')

  await act(async () => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  expect(setListPrefs).toHaveBeenCalledWith({ gitColumns: { author: 124 } })

  await act(async () => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
  })
  expect(setListPrefs).toHaveBeenLastCalledWith({ gitColumns: { author: 96 } })

  // Home and End take the ends, through the same clamp a drag uses.
  await act(async () => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
  })
  expect(setListPrefs).toHaveBeenLastCalledWith({ gitColumns: { author: 60 } })
  await act(async () => {
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
  })
  expect(setListPrefs).toHaveBeenLastCalledWith({ gitColumns: { author: 320 } })
})

it('the conflict banner goes when the tree no longer has conflicts', async () => {
  const conflicted: GitStatus = {
    root: '/repo/app',
    branch: 'main',
    ahead: 0,
    behind: 0,
    files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }],
  }
  const { store } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: conflicted,
    on: { 'git/pull': { summary: 'The pull hit 1 conflict; resolve and commit.', conflicts: ['src/a.ts'] } },
  })
  await act(async () => button('Pull').click())
  expect(document.body.querySelector('[role="status"]')!.textContent).toContain('1 conflict')

  // Somebody else resolved and committed it — a terminal, another agent. The
  // next read of the repository has to withdraw the claim, not keep offering
  // to send an agent after a problem that is over.
  const settled = { ...conflicted, files: [] }
  ;(store.transport.request as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
    if (method === 'git/status') return settled
    if (method === 'git/log') return { commits: [commit('aaaa1111111', 'tip')], hasMore: false }
    if (method === 'git/refs') return REFS
    if (method === 'git/worktrees') return []
    throw new Error(`unscripted ${method}`)
  })
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  expect(document.body.querySelector('[role="status"]')).toBeNull()
})

// A checkout can be mid-merge without this pane having started it: a merge
// run in a terminal, by an agent, or before the window was reloaded. The bar
// is a claim about the tree, so the tree raises it, not only the pane's own
// verbs (#2442).
it('a checkout found mid-merge raises the bar on its first read, with the merge\'s way out (#2442)', async () => {
  const { store } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: {
      root: '/repo/app', branch: 'main', ahead: 0, behind: 0,
      files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }, { path: 'src/b.ts', status: 'modified', staged: true }],
      concluding: 'merge', mergeHead: 'beef0000123',
    },
  })
  const strip = document.body.querySelector('[role="status"]')!
  expect(strip.textContent).toContain('A merge is underway with 1 conflict')
  expect(strip.textContent).toContain('Ask a runtime to fix this')
  expect(strip.textContent).toContain('Open Changes')
  await act(async () => button('Abort merge').click())
  // The merge the read found, by its commit — so a bar left over from it
  // cannot abort a newer one.
  expect(store.abortMerge).toHaveBeenCalledWith('/repo/app', { mergeHead: 'beef0000123', branch: 'main' })
})

it('a cherry-pick with nothing left conflicted still holds the bar until a commit concludes it, without Abort merge (#2442)', async () => {
  await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: { root: '/repo/app', branch: 'main', ahead: 0, behind: 0, files: [{ path: 'src/a.ts', status: 'modified', staged: true }], concluding: 'cherry-pick', mergeHead: null },
  })
  const strip = document.body.querySelector('[role="status"]')!
  expect(strip.textContent).toContain('A cherry-pick is underway; commit to conclude it.')
  expect([...document.querySelectorAll('button')].some((node) => node.textContent?.includes('Abort merge'))).toBe(false)
  // Only a commit is left, which is not a conflict to hand an agent.
  expect(strip.textContent).not.toContain('Ask a runtime to fix this')
})

/** Re-read the tree as `status` says it is now, the way the window coming back does. */
const reread = async (store: { transport: { request: unknown } }, status: GitStatus): Promise<void> => {
  ;(store.transport.request as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
    if (method === 'git/status') return status
    if (method === 'git/log') return { commits: [commit('aaaa1111111', 'tip')], hasMore: false }
    if (method === 'git/refs') return REFS
    if (method === 'git/worktrees') return []
    throw new Error(`unscripted ${method}`)
  })
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
}

it('a bar dismissed before the read after a pull lands stays dismissed for that merge (#2442)', async () => {
  const { store } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: { ...DIRTY, files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }] },
    on: { 'git/pull': { summary: 'The pull hit 1 conflict; resolve and commit.', conflicts: ['src/a.ts'], stopped: { branch: 'main', mergeHead: 'beef0000123' } } },
  })
  await act(async () => button('Pull').click())
  const dismiss = document.body.querySelector('[role="status"] button[aria-label="Dismiss"]') as HTMLButtonElement
  await act(async () => dismiss.click())
  await reread(store, { ...DIRTY, files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }], concluding: 'merge', mergeHead: 'beef0000123' })
  expect(document.body.querySelector('[role="status"]')).toBeNull()
})

it('a merge that ended under the bar takes its Abort merge with it when another operation starts (#2442)', async () => {
  const { store } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    status: { root: '/repo/app', branch: 'main', ahead: 0, behind: 0, files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }], concluding: 'merge', mergeHead: 'beef0000123' },
  })
  expect(button('Abort merge')).toBeTruthy()
  await reread(store, { root: '/repo/app', branch: 'main', ahead: 0, behind: 0, files: [{ path: 'src/b.ts', status: 'conflicted', staged: false }], concluding: 'cherry-pick', mergeHead: null })
  expect(document.body.querySelector('[role="status"]')!.textContent).toContain('A cherry-pick is underway')
  expect([...document.querySelectorAll('button')].some((node) => node.textContent?.includes('Abort merge'))).toBe(false)
})

it('a bar dismissed stays dismissed while the tree is the same, and the next read does not raise it again (#2442)', async () => {
  const conflicted: GitStatus = {
    root: '/repo/app', branch: 'main', ahead: 0, behind: 0,
    files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }], concluding: 'merge', mergeHead: 'beef0000123',
  }
  await mount({ log: [commit('aaaa1111111', 'tip')], status: conflicted })
  const dismiss = document.body.querySelector('[role="status"] button[aria-label="Dismiss"]') as HTMLButtonElement
  await act(async () => dismiss.click())
  expect(document.body.querySelector('[role="status"]')).toBeNull()
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  expect(document.body.querySelector('[role="status"]')).toBeNull()
})

it('Open Changes opens Changes on the folder History is showing, not the conversation\'s (#2442)', async () => {
  const { openChangesFor, setDetailsTab, openDetailsTab } = await mount({
    root: '/repo/other',
    log: [commit('aaaa1111111', 'tip')],
    status: {
      root: '/repo/other', branch: 'main', ahead: 0, behind: 0,
      files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }], concluding: 'merge', mergeHead: 'beef0000123',
    },
  })
  await act(async () => button('Open Changes').click())
  expect(openChangesFor).toHaveBeenLastCalledWith('/repo/other')
  const row = [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes('Uncommitted changes · 1 file'))!
  await act(async () => row.click())
  expect(openChangesFor).toHaveBeenCalledTimes(2)
  expect(openChangesFor).toHaveBeenLastCalledWith('/repo/other')
  expect(setDetailsTab).not.toHaveBeenCalled()
  expect(openDetailsTab).not.toHaveBeenCalled()
})

it('the bar names the folder when the conflict is not in the conversation\'s own, and only then (#2442)', async () => {
  const status = (root: string): GitStatus => ({
    root, branch: 'main', ahead: 0, behind: 0,
    files: [{ path: 'src/a.ts', status: 'conflicted', staged: false }], concluding: 'merge', mergeHead: 'beef0000123',
  })
  const elsewhere = await mount({ root: '/home/u/work/other', home: '/home/u', log: [commit('aaaa1111111', 'tip')], status: status('/home/u/work/other') })
  await act(async () => elsewhere.updateSnapshot({ workspace: { path: '/home/u/work/app', name: 'app' } } as unknown as Partial<AppSnapshot>))
  const strip = document.body.querySelector('[role="status"]')!
  expect(strip.textContent).toContain('~/work/other')
  // The folder is the conversation's own: the strip above already says where
  // this is, and the bar says nothing more.
  await act(async () => elsewhere.updateSnapshot({ workspace: { path: '/home/u/work/other', name: 'other' } } as unknown as Partial<AppSnapshot>))
  expect(document.body.querySelector('[role="status"]')!.textContent).not.toContain('~/work/other')
})

it('a merge from the dialog that stops on a conflict says so once, without a toast that outstays the merge (#2446)', async () => {
  const { notice, openChangesFor, request } = await mount({
    log: [commit('aaaa1111111', 'tip')],
    on: { 'git/merge': { summary: 'The merge hit 1 conflict; resolve and commit to conclude it.', conflicts: ['src/a.ts'] } },
  })
  await act(async () => button('Merge').click())
  // Nothing is preselected (#2444): the person names what to merge.
  const pick = document.querySelector<HTMLSelectElement>('[role="dialog"] select[aria-label="What to merge"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(pick, 'feat/graph')
    pick.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const confirm = [...document.querySelectorAll('[role="dialog"] button')].find((node) => node.textContent === 'Merge') as HTMLButtonElement
  await act(async () => confirm.click())
  expect(request).toHaveBeenCalledWith('git/merge', expect.objectContaining({ root: '/repo/app', ref: 'feat/graph' }))
  // A passing line, not a warning that persists over the diff and the
  // editor; the Changes pane it opens carries the conflict until it is over.
  expect(notice).toHaveBeenCalledWith('info', 'The merge hit 1 conflict; resolve and commit to conclude it.')
  expect(notice).not.toHaveBeenCalledWith('warning', expect.anything())
  expect(openChangesFor).toHaveBeenCalledWith('/repo/app')
})

it('a branch whose upstream is gone says so, and Pull says why it cannot', async () => {
  // #98: `[gone]` read as level: zero ahead, zero behind, and a Pull that could only fail.
  const [main, feature] = REFS.branches
  const { request } = await mount({ refs: { ...REFS, branches: [{ ...main!, ahead: 0, behind: 0, gone: true }, feature!] } })
  const pull = button('Pull')
  expect(pull.disabled).toBe(false)
  expect(pull.tabIndex).toBe(0)
  expect(pull.getAttribute('aria-disabled')).toBe('true')
  expect(pull.getAttribute('aria-label')).toBe('Pull')
  expect(document.getElementById(pull.getAttribute('aria-describedby')!)?.textContent).toBe(
    'The branch this one tracks, origin/main, is gone.',
  )
  await act(async () => {
    pull.focus()
    pull.click()
    pull.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(pull)
  expect(request.mock.calls.some(([method]) => method === 'git/pull')).toBe(false)
  const current = document.body.querySelector('[class*="_railRow_"][data-current]')
  expect(current?.textContent).toContain('main')
  expect(current?.textContent).toContain('gone')
})

it("the branch menu's Pull says the upstream is gone, and Push stays", async () => {
  // Round one: the toolbar's Pull was tested, and the branch menu's was not.
  const [main, feature] = REFS.branches
  await mount({ refs: { ...REFS, branches: [{ ...main!, ahead: 0, behind: 0, gone: true }, feature!] } })
  await rightClick(document.body.querySelector('[class*="_railRow_"][data-current]')!)
  const item = (label: string) =>
    [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(label)) as HTMLButtonElement | undefined
  const pull = item('Pull origin/main')
  expect(pull?.disabled || pull?.getAttribute('aria-disabled') === 'true').toBe(true)
  expect(pull?.textContent).toContain('The branch this one tracks, origin/main, is gone.')
  const push = item('Push to origin/main')
  expect(push?.disabled || push?.getAttribute('aria-disabled') === 'true').toBe(false)
})

it('a file staged and then changed again is one file to commit, not two', async () => {
  // #31: status lists such a file once a column; the badge, the banner and the dialog count files.
  const TWICE: typeof DIRTY = {
    ...DIRTY,
    files: [
      { path: 'src/a.ts', status: 'modified', staged: true },
      { path: 'src/a.ts', status: 'modified', staged: false },
    ],
  }
  await mount({ log: [commit('aaaa1111111', 'tip')], status: TWICE })
  const bar = document.body.querySelector('[role="toolbar"]')!
  const commitBtn = [...bar.querySelectorAll('button')].find((node) => node.textContent?.includes('Commit'))!
  expect(commitBtn.textContent).toContain('1')
  expect(commitBtn.textContent).not.toContain('2')
  await act(async () => button('Commit').click())
  const rows = [...document.querySelectorAll('[role="checkbox"]')].filter((node) => node.textContent?.includes('src/a.ts'))
  expect(rows).toHaveLength(1)
})

/**
 * The row pitch is arithmetic (`top = index * ROW`) as well as a CSS height,
 * and the graph's lanes are drawn to fill it exactly — so the literal in
 * `GitPane.tsx` and the token that documents it in `tokens.css` (#835) have
 * to read as one number, not two that happen to agree today.
 */
it('the row pitch and its named token cannot drift apart (#835)', () => {
  // Exactly one declaration: a later interface or density block overriding
  // the pitch would move the CSS row while ROW, and the list's arithmetic,
  // stayed put.
  const declarations = [...tokensCss.matchAll(/--hd-table-row-h:\s*([^;]+);/g)]
  expect(declarations.map((match) => match[1]), 'tokens.css names the row pitch once, in px').toHaveLength(1)
  const declared = /^(\d+)px$/.exec(declarations[0]![1]!.trim())
  expect(declared, 'tokens.css names the row pitch').not.toBeNull()
  const rowConst = gitPaneSource.match(/\bconst ROW = (\d+)\b/)
  expect(rowConst, 'GitPane.tsx states ROW as a literal, documented against the token').not.toBeNull()
  expect(Number(rowConst![1])).toBe(Number(declared![1]))
})

it('keeps commit rows out of the Tab order so the grid is one stop', async () => {
  await mount({ log: [commit('aaaa111', 'First'), commit('bbbb222', 'Second')] })
  const list = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')
  expect(list?.tabIndex).toBe(0)
  const options = [...container.querySelectorAll<HTMLElement>('[role="row"][aria-selected]')]
  expect(options).toHaveLength(2)
  expect(options.map((option) => option.tabIndex)).toEqual([-1, -1])
  expect(options.every((option) => option.getAttribute('aria-selected') === 'false')).toBe(true)
})

it('navigates and activates commits from the one-stop grid', async () => {
  await mount({ log: [commit('aaaa111', 'First'), commit('bbbb222', 'Second'), commit('cccc333', 'Third')] })
  const list = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')!
  const press = (key: string): void => {
    act(() => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
  }
  const active = (): string | null => list.getAttribute('aria-activedescendant')

  list.focus()
  press('ArrowDown')
  expect(active()).toBe('git-commit-aaaa111')
  press('ArrowDown')
  expect(active()).toBe('git-commit-bbbb222')
  press('ArrowUp')
  expect(active()).toBe('git-commit-aaaa111')
  press('End')
  expect(active()).toBe('git-commit-cccc333')
  press('Home')
  expect(active()).toBe('git-commit-aaaa111')

  press('Enter')
  expect(container.querySelector('#git-commit-aaaa111')?.getAttribute('aria-selected')).toBe('true')
  press(' ')
  expect(container.querySelector('#git-commit-aaaa111')?.getAttribute('aria-selected')).toBe('false')
  expect(document.activeElement).toBe(list)
})

it('closes only the commit detail on Escape, keeping the selected commit active in the graph', async () => {
  await mount({ log: [commit('aaaa111', 'First'), commit('bbbb222', 'Second')] })
  const grid = container.querySelector<HTMLElement>('[role="grid"]')!
  grid.focus()
  await act(async () => grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  const close = container.querySelector<HTMLButtonElement>('[aria-label="Close the commit"]')!
  close.focus()
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => close.dispatchEvent(escape))

  expect(escape.defaultPrevented).toBe(true)
  expect(close.isConnected).toBe(false)
  expect(document.activeElement).toBe(grid)
  expect(grid.getAttribute('aria-activedescendant')).toBe('git-commit-aaaa111')
})

it('updates the unique uncommitted count on a quiet poll without reloading the log', async () => {
  vi.useFakeTimers()
  const windowFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const files: GitStatus['files'] = [
    { path: 'a.ts', status: 'modified', staged: true },
    { path: 'a.ts', status: 'modified', staged: false },
    { path: 'b.ts', status: 'untracked', staged: false },
  ]
  let current = files
  try {
    const { request } = await mount({ on: { 'git/status': () => ({ root: '/repo/app', branch: 'main', files: current }) } })
    expect(container.textContent).toContain('Uncommitted changes · 2 files')
    const logs = request.mock.calls.filter(([method]) => method === 'git/log').length
    current = files.slice(0, 2)
    await act(async () => vi.advanceTimersByTimeAsync(TREE_POLL_MS))
    expect(container.textContent).toContain('Uncommitted changes · 1 file')
    expect(request.mock.calls.filter(([method]) => method === 'git/log')).toHaveLength(logs)
  } finally { windowFocus.mockRestore(); vi.useRealTimers() }
})

it('pages the overflowing history from the grid without changing its active or selected commit', async () => {
  await mount({ log: Array.from({ length: 100 }, (_, index) => commit(`sha${index}`, `Commit ${index}`)) })
  const grid = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')!
  const list = grid.querySelector<HTMLElement>('[role="rowgroup"]')!
  Object.defineProperties(list, {
    clientHeight: { value: 130 },
    scrollHeight: { value: 2600 },
  })
  const press = (key: string): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => grid.dispatchEvent(event))
    return event
  }
  grid.focus()
  press('ArrowDown')
  await act(async () => { press('Enter') })
  const active = grid.getAttribute('aria-activedescendant')
  const selected = grid.querySelector('[aria-selected="true"]')

  expect(press('PageDown').defaultPrevented).toBe(true)
  expect(list.scrollTop).toBe(130)
  expect(grid.getAttribute('aria-activedescendant')).toBe(active)
  expect(selected?.getAttribute('aria-selected')).toBe('true')
  expect(press('PageUp').defaultPrevented).toBe(true)
  expect(list.scrollTop).toBe(0)
  press('PageUp')
  expect(list.scrollTop).toBe(0)
  list.scrollTop = 2500
  press('PageDown')
  expect(list.scrollTop).toBe(2470)
  expect(document.activeElement).toBe(grid)

  // Paging on a column resize control stays outside history navigation.
  const grip = grid.querySelector<HTMLElement>('[aria-label="Resize the Commit column"]')!
  act(() => grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true })))
  expect(list.scrollTop).toBe(2470)
})

it('reconciles and activates the nearest commit after a search removes the active row', async () => {
  await mount({ logResponses: [
    [commit('aaaa111', 'First'), commit('bbbb222', 'Second'), commit('cccc333', 'Third')],
    [commit('aaaa111', 'First'), commit('cccc333', 'Third')],
  ] })
  const list = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')!
  list.focus()
  const press = (key: string) => act(() => list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  press('ArrowDown')
  press('ArrowDown')
  expect(list.getAttribute('aria-activedescendant')).toBe('git-commit-bbbb222')

  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search history"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'needle')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 300))
  })
  expect(container.querySelector('#git-commit-bbbb222')).toBeNull()
  expect(list.getAttribute('aria-activedescendant')).toBe('git-commit-cccc333')
  press('Enter')
  expect(container.querySelector('#git-commit-cccc333')?.getAttribute('aria-selected')).toBe('true')
})

it('reconciles and activates the first commit after a history refresh removes the active row', async () => {
  await mount({ logResponses: [
    [commit('aaaa111', 'First'), commit('bbbb222', 'Second')],
    [commit('cccc333', 'New first')],
  ] })
  const list = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"]')!
  list.focus()
  const press = (key: string) => act(() => list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  press('ArrowDown')
  press('ArrowDown')
  expect(list.getAttribute('aria-activedescendant')).toBe('git-commit-bbbb222')

  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(container.querySelector('#git-commit-bbbb222')).toBeNull()
  expect(list.getAttribute('aria-activedescendant')).toBe('git-commit-cccc333')
  press(' ')
  expect(container.querySelector('#git-commit-cccc333')?.getAttribute('aria-selected')).toBe('true')
})


it('owns its column headings and windowed rows in one grid', async () => {
  await mount({ log: [commit('aaaa111', 'First'), commit('bbbb222', 'Second')] })
  const grid = container.querySelector('[role="grid"][aria-label="Commits"]')!
  expect(grid).not.toBeNull()
  expect(grid.querySelector('[role="row"] [role="columnheader"]')?.textContent).toContain('Graph')
  expect([...grid.querySelectorAll('[role="columnheader"]')].map(cell => cell.textContent)).toEqual(['Graph', 'Description', 'Commit', 'Date', 'Author'])
  expect(grid.querySelectorAll('[role="row"][aria-selected]')).toHaveLength(2)
  expect(grid.querySelector('[aria-selected]')?.getAttribute('aria-rowindex')).toBe('2')
  expect(grid.getAttribute('aria-rowcount')).toBe('3')
  expect(grid.querySelector('[role="rowgroup"]')?.getAttribute('tabindex')).toBe('-1')
  expect(grid.querySelector('[aria-selected]')?.querySelectorAll('[role="gridcell"]')).toHaveLength(5)
  expect(container.querySelector('[role="listbox"]')).toBeNull()
})

it('counts remote refs and uses small chips in the log and rail', async () => {
  await mount({ log: [commit('aaaa111', 'First', { refs: ['HEAD -> main', 'tag: v1'] })] })
  expect(container.textContent).toContain('Remotes · 1')
  const chips = container.querySelectorAll('[data-slot="chip"]')
  expect(chips.length).toBeGreaterThan(0)
  expect([...chips].every(chip => chip.getAttribute('data-size') === 'sm')).toBe(true)
})

it('resizes a column with Home without navigating the history grid', async () => {
  const { store } = await mount({ log: [commit('aaaa111', 'First'), commit('bbbb222', 'Second')] })
  const setListPrefs = vi.fn()
  store.setListPrefs = setListPrefs
  const grid = container.querySelector<HTMLElement>('[role="grid"]')!
  const grip = grid.querySelector<HTMLElement>('[aria-label="Resize the Commit column"]')!
  const before = grid.getAttribute('aria-activedescendant')
  act(() => grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })))
  expect(setListPrefs).toHaveBeenCalledWith({ gitColumns: { sha: 44 } })
  expect(grid.getAttribute('aria-activedescendant')).toBe(before)
})


it('reports an unknown row count while more history is available', async () => {
  await mount({ on: { 'git/log': { commits: [commit('aaaa111', 'First')], hasMore: true } } })
  expect(container.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBe('-1')
})

it('uses tabular figures for commit dates and normal text for author names', async () => {
  await mount({ log: [commit('aaaa111', 'First')] })
  const cells = container.querySelector('[aria-selected]')!.querySelectorAll('[role="gridcell"]')
  expect(cells[3]?.querySelector('.tabular-nums')).not.toBeNull()
  expect(cells[4]?.querySelector('.tabular-nums')).toBeNull()
})

it('keeps branch context actions reachable from compact history', async () => {
  const observer = globalThis.ResizeObserver
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(element: HTMLElement) {
      if (element.querySelector('[role="grid"][aria-label="Commits"]')) this.callback([{ contentRect: { width: 320 } }])
    }
    unobserve() {}
    disconnect() {}
  })
  try {
    await mount({ log: [commit('aaaa1111111', 'tip')] })
    const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Switch the refs rail"]')
    expect(toggle).not.toBeNull()
    await act(async () => toggle!.click())
    const branch = document.querySelector<HTMLElement>('[data-git-ref="main"]')
    expect(branch).not.toBeNull()
    await rightClick(branch!)
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('main')
  } finally { vi.stubGlobal('ResizeObserver', observer) }
})

const narrow = async (run: () => Promise<void>): Promise<void> => {
  const observer = globalThis.ResizeObserver
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(element: HTMLElement) {
      if (element.querySelector('[role="grid"][aria-label="Commits"]')) this.callback([{ contentRect: { width: 320 } }])
    }
    unobserve() {}
    disconnect() {}
  })
  try { await run() } finally { vi.stubGlobal('ResizeObserver', observer) }
}

it('a narrow pane keeps its chrome to one row: the full folder path, three verbs, the rest under More (H1)', async () => {
  await narrow(async () => {
    await mount({ root: '/srv/checkouts/build-the-landing-page', log: [commit('aaaa1111111', 'tip')] })
    // No card of its own above the verbs.
    expect(document.body.querySelector('[data-slot="tool-section"][aria-label="Repository history"]')).toBeNull()
    const bar = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Repository actions"]')!
    const name = bar.querySelector('[data-tool-controls-name]')
    expect(name?.textContent).toBe('/srv/checkouts/build-the-landing-page')
    expect(name?.getAttribute('title')).toBe('/srv/checkouts/build-the-landing-page')
    const labels = [...bar.querySelectorAll('button[aria-label]')].map((node) => node.getAttribute('aria-label'))
    expect(labels).toEqual(expect.arrayContaining(['Commit', 'Pull', 'Push', 'More repository actions', 'Switch the refs rail', 'Refresh history']))
    expect(labels).not.toContain('Fetch')
    const more = bar.querySelector<HTMLButtonElement>('button[aria-label="More repository actions"]')!
    await act(async () => more.click())
    const menu = document.querySelector('[role="menu"]')?.textContent ?? ''
    for (const verb of ['Fetch', 'Branch', 'Merge', 'Stash', 'Worktrees']) expect(menu).toContain(verb)
  })
})

it('leads with the commit subject and shows the branch after it, with the full ref on hover', async () => {
  await mount({ log: [{ ...commit('aaaa1111111', 'Build the landing page'), refs: ['HEAD -> harnessdesk/build-the-landing-page'] }] })
  const pill = container.querySelector<HTMLElement>('[role="grid"] [data-slot="chip"][title="harnessdesk/build-the-landing-page"]')!
  expect(pill.textContent).toBe('build-the-landing-page')
  const description = pill.closest('[role="gridcell"]')!
  expect(description.firstElementChild?.textContent).toBe('Build the landing page')
})

it('shows the first ref and counts all remaining refs in the log row', async () => {
  await mount({ log: [{ ...commit('aaaa1111111', 'Add an inclusive date filter'), refs: ['HEAD -> harnessdesk/round-check', 'main', 'line-tally-since', 'harnessdesk/round-an'] }] })
  const row = container.querySelector<HTMLElement>('[role="grid"] [role="row"][id="git-commit-aaaa1111111"]')!
  const pills = [...row.querySelectorAll<HTMLElement>('[data-slot="chip"]')]
  expect(pills.map(pill => pill.getAttribute('title'))).toEqual(['harnessdesk/round-check', 'main\nline-tally-since\nharnessdesk/round-an'])
  expect(pills[1]!.textContent).toBe('+3')
  expect(row.textContent).toContain('Add an inclusive date filter')
})

it('leaves room for the Graph header before any column resize',async()=>{
 await mount({log:[commit('aaaa1111111','tip')]})
 const graph=head().querySelector<HTMLElement>('[role="columnheader"]')!
 expect(graph.textContent).toContain('Graph')
 expect(Number.parseFloat(graph.style.width)).toBeGreaterThanOrEqual(64)
})

it('the refs filter matches a session branch by its conversation title (#2444)', async () => {
  const session = { name: 'harnessdesk/session-abc', sha: 'cccc333', current: false, committedAt: 1, upstream: null, ahead: 0, behind: 0, gone: false }
  const { updateSnapshot } = await mount({ refs: { ...REFS, branches: [...REFS.branches, session] } })
  await act(async () => updateSnapshot({
    history: [{
      id: 'abc', runtime: 'sample-agent', title: 'Fix the parser', preview: null, cwd: '/w/abc', status: { type: 'idle' }, createdAt: 1, updatedAt: 1,
      worktree: { path: '/w/abc', branch: 'harnessdesk/session-abc', state: 'present' },
    }] as unknown as AppSnapshot['history'],
  }))
  const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter refs"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(filter, 'parser')
    filter.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const rail = container.querySelector('aside[aria-label^="Branches"]')!
  expect(rail.querySelector('[data-git-ref="harnessdesk/session-abc"]')).not.toBeNull()
  expect(rail.querySelector('[data-git-ref="main"]')).toBeNull()
})

it('keeps the commits already scrolled through when the window comes back', async () => {
  const all = Array.from({ length: 700 }, (_, index) => commit(`sha${index}`, `Commit ${index}`))
  let hold: ((value: unknown) => void) | null = null, wait = false, fail = false
  const { request } = await mount({ on: { 'git/log': async ({ skip = 0, limit = 400 }: { skip?: number; limit?: number }) => {
    if (wait) await new Promise(resolve => { hold = resolve })
    if (fail) throw new Error('synthetic refusal')
    return { commits: all.slice(skip, skip + limit), hasMore: all.length > skip + limit }
  } } })
  const list = container.querySelector<HTMLElement>('[role="grid"][aria-label="Commits"] [role="rowgroup"]')!
  const comeBack = () => act(async () => { window.dispatchEvent(new Event('focus')) })
  Object.defineProperties(list, { clientHeight: { configurable: true, value: 400 }, scrollHeight: { configurable: true, value: 9000 } })
  list.scrollTop = 8900
  await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })))
  expect(container.textContent).toContain('700 commits')

  wait = true
  await comeBack()
  expect(container.textContent).toContain('700 commits')
  expect(container.textContent).not.toContain('Reading…')
  wait = false
  await act(async () => hold!(null))
  expect(container.textContent).toContain('700 commits')
  expect(request.mock.calls.filter(([method]) => method === 'git/log').at(-1)?.[1]).toMatchObject({ limit: 700 })

  // A read that fails says nothing about the history: what is shown stays.
  fail = true
  await comeBack()
  expect(container.textContent).toContain('700 commits')
})
