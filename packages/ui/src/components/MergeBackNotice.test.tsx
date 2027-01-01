import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Worktree, WorktreeMergeAsked, WorktreeMergeBack, WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'

import { resolvePrompt } from '../lib/merge-back'
import { mergeBackOffer } from '../lib/merge-back-offer'
import { TREE_POLL_MS } from '../lib/tree-refresh'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { MergeBackNotice } from './MergeBackNotice'

/**
 * The merge-back notice over a worktree conversation. What it must do: ask
 * only when a turn has ended and there is work to bring back, carry the
 * person's one answer through the agent's turn to the merge, and keep a
 * conflict where an abort is safe.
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

const KEY = 'codex:thread-1'
const MAIN: Worktree = { path: '/code/repo', branch: 'main', head: 'a', isMain: true, managed: false }
const TREE: Worktree = { path: '/state/worktrees/repo-1a/parser', branch: 'harnessdesk/parser', head: 'b', isMain: false, managed: true }
const STATE: WorktreeMergeState = { base: 'main', branch: 'harnessdesk/parser', tip: 'b1b1b1b', baseTip: 'a0a0a0a', ahead: 1, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [] }
const UNCOMMITTED: WorktreeMergeState = { ...STATE, ahead: 0, uncommitted: ['src/parser.ts', 'test/parser.ts'] }
const CONFLICT: WorktreeMergeState = { ...STATE, merging: true, mergeHead: 'f00dfeed12', mergeAttempt: 'attempt-1', conflicts: ['src/parser.ts'], uncommitted: ['src/parser.ts'] }
/** What a press goes with: the work the card was read for, and main's commit where it counted against it. */
const SHOWN: WorktreeMergeSeen = { branch: 'harnessdesk/parser', tip: 'b1b1b1b', mergeHead: null }
const COUNTED: WorktreeMergeSeen = { ...SHOWN, baseTip: 'a0a0a0a' }
/** The agent resolved the conflict and committed. */
const RESOLVED: Partial<WorktreeMergeState> = { ahead: 1, merging: false, mergeHead: null, mergeAttempt: null, conflicts: [], uncommitted: [] }
const MERGED: WorktreeMergeBack = { kind: 'merged', base: 'main', commit: 'c0ffee1234', root: MAIN.path, upToDate: false, summary: 'Merged harnessdesk/parser into main in repo.' }

/** The merge the person asked for with the conflict, as the host keeps it, and what can become of it. */
const ASKED: WorktreeMergeAsked = { path: TREE.path, base: 'main', branch: TREE.branch!, phase: 'waiting', at: 1 }
const MADE: WorktreeMergeAsked = { ...ASKED, phase: 'merged', at: 2, merged: MERGED as Extract<WorktreeMergeBack, { kind: 'merged' }> }
const stoppedFor = (reason: string): WorktreeMergeAsked => ({ ...ASKED, phase: 'stopped', at: 2, reason })
const IN: Partial<WorktreeMergeState> = { ahead: 0, merging: false, mergeHead: null, mergeAttempt: null, conflicts: [], uncommitted: [] }

const sessionAt = (cwd: string, busy = false, title?: string) => ({
  ...(title ? { title } : {}),
  id: 'thread-1',
  runtime: 'codex',
  cwd,
  status: { type: busy ? 'active' : 'idle' },
  turns: [],
})

const rig = async ({ state = STATE, cwd = TREE.path, busy = false, armed = false, listed = true, title, unreadable = false }: { unreadable?: boolean;  state?: WorktreeMergeState; cwd?: string; busy?: boolean; armed?: boolean; listed?: boolean; title?: string } = {}) => {
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    worktrees: listed ? [MAIN, TREE] : [],
    sessions: new Map([[KEY, sessionAt(cwd, busy, title)]]),
    history: [{ ...sessionAt(cwd, busy, title), worktree: { path: TREE.path, branch: TREE.branch, state: 'present' } }],
    merges: new Map(armed ? [[KEY, ASKED]] : []),
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  let current = state
  /** What the host says of the merge asked for, as its broadcast reaches this window. */
  const tell = (merge: WorktreeMergeAsked | null) => {
    snapshot = { ...snapshot, merges: new Map(merge ? [[KEY, merge]] : []) } as unknown as AppSnapshot
    listeners.forEach((listener) => listener())
  }
  /** The host is through with it, and the worktree is as it left it. */
  const hostSays = async (merge: WorktreeMergeAsked, next: Partial<WorktreeMergeState> = {}) => {
    current = { ...current, ...next }
    await act(async () => tell(merge))
  }
  const dismissed = new Map<string, string>()
  /** How the commits a merge would take answer when they are read. */
  const work: { unreadable: boolean; pending: Promise<void> | null } = { unreadable, pending: null }
  const seen = new Map<string, unknown>()
  const store = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    transport: { request: vi.fn(async (method: string) => {
      if (method === 'session/reviewBase') return { sha: null, source: 'none', met: { sha: 'a'.repeat(40), into: current.base } }
      if (method === 'git/diffRange') {
        if (work.unreadable) throw new Error('Could not diff: bad object')
        if (work.pending) await work.pending
        return { diff: 'diff --git a/src/parser.ts b/src/parser.ts\n--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1 +1 @@\n-a\n+b\n' }
      }
      return { summary: 'Pushed main.' }
    }) },
    mergeState: vi.fn(async () => current),
    mergeWorktreeBack: vi.fn(async (): Promise<WorktreeMergeBack> => {
      current = { ...current, ahead: 0, uncommitted: [] }
      return MERGED
    }),
    abortMerge: vi.fn(async () => {
      current = { ...current, merging: false, mergeHead: null, conflicts: [] }
      return 'The merge is aborted.'
    }),
    queue: vi.fn(async () => true),
    queueAndMerge: vi.fn(async () => { tell(ASKED); return true }),
    callOffMerge: vi.fn(async () => tell({ ...ASKED, phase: 'off', at: 2, reason: 'Not merged into main: you called it off.',
      ...(snapshot.sessions.get(KEY as never)?.status.type === 'active' ? { work: 'on' as const } : {}) })),
    askMergeAgain: vi.fn(async () => tell({ ...ASKED, at: 3 })),
    answerMerge: vi.fn(() => tell(null)),
    dismissMergeBack: vi.fn((key: string, at: string) => dismissed.set(key, at)),
    mergeBackDismissed: vi.fn((key: string, at: string) => dismissed.get(key) === at),
    mergeBackSeen: (key: string) => seen.get(key) ?? null,
    rememberMergeBack: (key: string, value: unknown) => { if (value) seen.set(key, value); else seen.delete(key) },
    openDetailsTab: vi.fn(),
    reviewWork: vi.fn(),
    openGitHistory: vi.fn(),
    revealWorkspace: vi.fn(async () => {}),
    archiveSession: vi.fn(async () => {}),
    resultNotice: vi.fn(),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <MergeBackNotice sessionKey={KEY as never} />
      </StoreProvider>,
    )
  })
  /** A background task of this chat starts or ends, with no turn in it. */
  const background = async (running: boolean) => {
    snapshot = { ...snapshot, tasks: new Map([[KEY, [{ id: 'bg-1', label: 'Test run', kind: 'command', state: running ? 'running' : 'completed' }]]]) } as unknown as AppSnapshot
    await act(async () => listeners.forEach((listener) => listener()))
  }
  /** The turn is over and the sub-agents it started are still working, or have finished. */
  const subagents = async (running: boolean) => {
    const session = { ...sessionAt(cwd), status: { type: 'idle', ...(running ? { subagentsRunning: true } : {}) } }
    snapshot = { ...snapshot, sessions: new Map([[KEY, session]]) } as unknown as AppSnapshot
    await act(async () => listeners.forEach((listener) => listener()))
  }
  const settle = async (next: Partial<WorktreeMergeState>, turnBusy: boolean) => {
    current = { ...current, ...next }
    snapshot = { ...snapshot, sessions: new Map([[KEY, sessionAt(cwd, turnBusy)]]) } as unknown as AppSnapshot
    await act(async () => listeners.forEach((listener) => listener()))
  }
  /** The worktree changes with no turn in it: a commit or an abort made by hand. */
  const byHand = (next: Partial<WorktreeMergeState>) => {
    current = { ...current, ...next }
  }
  /**
   * The person goes to another page and comes back: the notice mounts afresh, the worktree list is being read
   * again, and the merge state has not answered yet.
   */
  const leaveAndReturn = async ({ lateConversation = false }: { lateConversation?: boolean } = {}) => {
    act(() => root.unmount())
    const sessions = snapshot.sessions
    snapshot = { ...snapshot, worktrees: [MAIN], ...(lateConversation ? { sessions: new Map() } : {}) } as unknown as AppSnapshot
    ;(store.mergeState as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}))
    root = createRoot(container)
    await act(async () => {
      root.render(
        <StoreProvider store={store}>
          <MergeBackNotice sessionKey={KEY as never} />
        </StoreProvider>,
      )
    })
    if (!lateConversation) return
    // The conversation arrives after the notice has mounted.
    snapshot = { ...snapshot, sessions } as unknown as AppSnapshot
    await act(async () => listeners.forEach((listener) => listener()))
  }
  return { store, settle, background, subagents, byHand, leaveAndReturn, hostSays, work }
}

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)

const text = (): string => document.body.textContent ?? ''

const messageField = (): HTMLInputElement | null => document.querySelector('input[aria-label="Commit message"]')
const write = async (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(messageField(), value)
  messageField()!.dispatchEvent(new Event('input', { bubbles: true }))
})

it('says committed work is not in main yet, merges it on the button, then offers the push', async () => {
  const { store } = await rig()
  expect(text()).toContain('1 commit is not in main yet.')
  // What merging changes for the next session, which neither the count nor the button says.
  expect(text()).toContain('To use this worktree in a new conversation, choose it under Continue earlier work in the Work in menu.')
  expect(button('Merge into main')!.title).toMatch(/^Brings .+ into main, so new sessions in this project start with this work$/)

  await act(async () => button('Merge into main')!.click())

  // The branch the button named goes with the request, so a main checkout
  // that has switched since is refused rather than merged into.
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', COUNTED, undefined)
  expect(text()).toContain('Merged into main.')
  expect(text()).toContain('As c0ffee1, not pushed')

  await act(async () => button('Push main')!.click())
  // And the push names the branch the merge recorded, not whatever is checked out by then.
  expect(store.transport.request).toHaveBeenCalledWith('git/push', { root: MAIN.path, branch: 'main' })
  expect(store.resultNotice).toHaveBeenCalledWith('info', 'Pushed main.')
})

it('keeps the notice and the reason a merge failed when the person looks away and comes back (U12)', async () => {
  const { store, leaveAndReturn } = await rig()
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Git refused: untracked files would be overwritten by the merge.'))
  await act(async () => button('Merge into main')!.click())
  expect(text()).toContain('untracked files would be overwritten')

  await leaveAndReturn()
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('untracked files would be overwritten')
  expect(button('Merge into main')).toBeDefined()
})

it('keeps the notice when the conversation itself loads after the notice does (U12)', async () => {
  const { store, leaveAndReturn } = await rig()
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Git refused: untracked files would be overwritten by the merge.'))
  await act(async () => button('Merge into main')!.click())

  await leaveAndReturn({ lateConversation: true })
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('untracked files would be overwritten')
})

it('stays dismissed when the person comes back to a notice they closed', async () => {
  const { leaveAndReturn } = await rig()
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click() ?? button('Not now')?.click())
  expect(text()).toBe('')
  await leaveAndReturn()
  expect(text()).toBe('')
})

it('lets a merge it reported go once a later turn leaves new work', async () => {
  const { settle } = await rig()
  await act(async () => button('Merge into main')!.click())
  expect(text()).toContain('Merged into main.')

  // Before Push or Done, the agent's next turn commits more.
  await settle({ ahead: 1 }, true)
  await settle({}, false)
  expect(text()).not.toContain('Merged into main.')
  expect(text()).toContain('1 commit is not in main yet.')
})

it('commits and merges what the card names, with an agent that may not write the repository (B19)', async () => {
  const { store, settle } = await rig({ state: UNCOMMITTED, title: 'Retry the parser once' })
  expect(text()).toContain('This work is not in main yet.')
  expect(text()).toContain('2 files not committed.')
  expect(text()).not.toContain('Continue earlier work')
  // Everything the press commits is on the card: each file by its whole name, and the message.
  expect([...document.querySelectorAll('ul[aria-label="Files to commit"] li')].map((entry) => entry.textContent)).toEqual(['src/parser.ts', 'test/parser.ts'])
  expect(messageField()!.value).toBe('Retry the parser once')
  // Review first says where it leads, so it is not taken for the edit card's Review.
  expect(button('Review first')!.title).toContain('Open the Changes panel')

  await act(async () => button('Commit and merge to main')!.click())
  // An agent held to its folder cannot commit: whatever it is asked, its turn ends with the files as they were.
  if ((store.queue as ReturnType<typeof vi.fn>).mock.calls.length > 0) {
    await settle({}, true)
    await settle({}, false)
  }
  expect(text()).toContain('Merged into main.')
  expect(store.queue).not.toHaveBeenCalled()
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', SHOWN, { files: ['src/parser.ts', 'test/parser.ts'], message: 'Retry the parser once' })
})

it('commits under the message the person wrote, and not without one', async () => {
  const { store } = await rig({ state: UNCOMMITTED })
  // No name to take it from: the files give it.
  expect(messageField()!.value).toBe('Change parser.ts, parser.ts')
  await write('  ')
  expect(button('Commit and merge to main')!.disabled).toBe(true)
  await write('Parse once more ')
  await act(async () => button('Commit and merge to main')!.click())
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', SHOWN, { files: UNCOMMITTED.uncommitted, message: 'Parse once more' })
})

it('says why nothing was committed, and keeps the message the person wrote (B19)', async () => {
  const { store } = await rig({ state: UNCOMMITTED })
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Nothing was committed: Git has no name and email for you here.'))
  await write('Parse once more')
  await act(async () => button('Commit and merge to main')!.click())
  expect(text()).toContain('Nothing was committed: Git has no name and email for you here.')
  expect(button('Commit and merge to main')).toBeDefined()
  expect(messageField()!.value).toBe('Parse once more')
})

it('sends what the card was read for, though the worktree has moved on, and then shows what is there with the reason', async () => {
  const { store, byHand } = await rig({ state: UNCOMMITTED })
  // Switched in a terminal, with the edit carried along: the card is not read again yet.
  byHand({ branch: 'other', tip: 'c2c2c2c', ahead: 3 })
  const why = 'Nothing was committed or merged: this worktree is on other now, not harnessdesk/parser.'
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error(why))
  await act(async () => button('Commit and merge to main')!.click())
  expect(vi.mocked(store.mergeWorktreeBack).mock.calls[0]![2]).toEqual(SHOWN)
  expect(text()).toContain(why)
  await act(async () => button('Look again')!.click())
  expect(vi.mocked(store.mergeWorktreeBack)).toHaveBeenCalledTimes(1)
  await act(async () => button('Commit and merge to main')!.click())
  expect(vi.mocked(store.mergeWorktreeBack).mock.calls[1]![2]).toEqual({ branch: 'other', tip: 'c2c2c2c', mergeHead: null, baseTip: 'a0a0a0a' })
})

it('says why a merge asked for was not made, over what there is to do now, and makes none itself', async () => {
  const { store, settle, hostSays } = await rig({ state: CONFLICT, busy: true, armed: true })
  await settle({ ...RESOLVED, branch: 'other', tip: 'c2c2c2c' }, false)
  await hostSays(stoppedFor('Not merged into main: this worktree is on other now, not harnessdesk/parser.'))
  expect(text()).toContain('Not merged into main: this worktree is on other now, not harnessdesk/parser.')
  expect(button('Merge into main')).toBeUndefined()
  // Looking at it is no answer: the reason stays until the person does something about it.
  await act(async () => button('Look again')!.click())
  expect(text()).toContain('Not merged into main:')
  expect(store.answerMerge).not.toHaveBeenCalled()
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  await act(async () => button('Merge into main')!.click())
  expect(store.answerMerge).toHaveBeenCalledWith(KEY)
  expect(store.mergeWorktreeBack).toHaveBeenCalledTimes(1)
  expect(text()).not.toContain('Not merged into main:')
})

it('says what is left when the work is committed and its merge is refused', async () => {
  const { store, byHand } = await rig({ state: UNCOMMITTED })
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
    byHand({ ahead: 1, uncommitted: [] })
    throw new Error('Committed as c0ffee1, not merged into main. Your local changes to parser.ts are in the way.')
  })
  await act(async () => button('Commit and merge to main')!.click())
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('Committed as c0ffee1, not merged into main.')
  expect(text()).not.toContain('not committed')
  expect(button('Merge into main')).toBeDefined()
})

it('commits no file it cannot name: with too many it offers the review instead', async () => {
  await rig({ state: { ...UNCOMMITTED, uncommitted: Array.from({ length: 101 }, (_, at) => `src/file-${at}.ts`) } })
  expect(text()).toContain('101 files not committed, too many to name here.')
  expect(button('Commit and merge to main')).toBeUndefined()
  expect(button('Review first')!.getAttribute('data-variant')).toBe('default')
})

it('opens the review, and merges nothing, for work that changes the project’s Git hooks', async () => {
  const { store } = await rig({ state: { ...UNCOMMITTED, changesHooks: ['.hooks/post-merge'] } })
  expect(text()).toContain("This work changes the project's Git hooks (post-merge), which run at the merge. Review it first.")
  expect(button('Commit and merge to main')).toBeUndefined()
  await act(async () => button('Review first')!.click())
  expect(store.reviewWork).toHaveBeenCalledWith(KEY, 'uncommitted')
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('offers the review where the merge asked for stopped at the project’s Git hooks', async () => {
  const { settle, hostSays } = await rig({ state: CONFLICT, busy: true, armed: true })
  await settle({ ...RESOLVED, changesHooks: ['.hooks/post-merge'] }, false)
  await hostSays(stoppedFor('Not merged into main: this work changes the project’s Git hooks, which run at the merge.'))
  expect(text()).toContain("This work changes the project's Git hooks")
  expect(button('Review first')).toBeDefined()
})

it('says how many commits already on the branch the press takes along', async () => {
  const { store } = await rig({ state: { ...UNCOMMITTED, ahead: 2 } })
  expect(text()).toContain('2 files not committed, and 2 commits go in with them.')
  await act(async () => button('Commit and merge to main')!.click())
  expect(vi.mocked(store.mergeWorktreeBack).mock.calls[0]![2]).toEqual(COUNTED)
})

it('says what this commit leaves out that the person’s own would not', async () => {
  await rig({ state: { ...UNCOMMITTED, leavesOut: ['hooks', 'signature'] } })
  expect(text()).toContain('Commit hooks do not run, and the commit is not signed.')
})

it('says it is merging while it merges, not that the work is still to be committed', async () => {
  const { store } = await rig({ state: UNCOMMITTED })
  let finish!: () => void
  const merge = (store.mergeWorktreeBack as ReturnType<typeof vi.fn>).getMockImplementation() as (...args: unknown[]) => Promise<unknown>
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockImplementationOnce(async (...args: unknown[]) => {
    await new Promise<void>((resolve) => { finish = resolve })
    return merge(...args)
  })
  await act(async () => button('Commit and merge to main')!.click())
  expect(text()).toContain('Merging into main…')
  expect(text()).not.toContain('is not in main yet')
  await act(async () => finish())
  expect(text()).toContain('Merged into main.')
})

it('does not offer the conflict again between the turn’s end and the host’s merge (M21), and never merges itself', async () => {
  const { store, settle, hostSays } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  expect(text()).toContain('Merging into main when this turn ends.')
  await settle(RESOLVED, false)
  expect(text()).not.toContain('conflicts')
  expect(button('Let the agent resolve it')).toBeUndefined()
  expect(text()).toContain('Merging into main when this turn ends.')
  await hostSays({ ...ASKED, phase: 'merging', at: 2 })
  expect(text()).toContain('Merging into main…')
  await hostSays({ ...MADE, at: 3 }, IN)
  expect(text()).toContain('Merged into main.')
  expect(text()).toContain('As c0ffee1, not pushed')
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('says what was merged while the person was elsewhere, until they have read it', async () => {
  // The conversation is opened after the host made the merge.
  const { store, hostSays, settle } = await rig({ state: { ...STATE, ...IN } })
  await hostSays(MADE)
  expect(text()).toContain('Merged into main.')
  await act(async () => button('Push main')!.click())
  expect(store.transport.request).toHaveBeenCalledWith('git/push', { root: MAIN.path, branch: 'main' })
  expect(store.answerMerge).toHaveBeenCalledWith(KEY)
  expect(text()).toBe('')

  // And it gives way to work found since.
  await hostSays({ ...MADE, at: 5 })
  expect(text()).toContain('Merged into main.')
  await settle({ ahead: 1 }, true)
  await settle({}, false)
  expect(text()).not.toContain('Merged into main.')
  expect(text()).toContain('1 commit is not in main yet.')
})

it('can always be put away: a merge that stopped where nothing is left to offer still says why', async () => {
  const { store, hostSays } = await rig({ state: CONFLICT, armed: true })
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('git is gone'))
  await hostSays(stoppedFor('Not merged into main: HarnessDesk restarted before the turn was over.'))
  expect(text()).toContain('Not merged into main: HarnessDesk restarted before the turn was over.')
  await act(async () => button('Not now')!.click())
  expect(store.answerMerge).toHaveBeenCalledWith(KEY)
  expect(text()).toBe('')
})

it('says that main has the work by now, where a merge that stopped was made by hand', async () => {
  const { store, hostSays } = await rig({ state: { ...STATE, ...IN } })
  await hostSays(stoppedFor('HarnessDesk closed while it was merging into main.'))
  expect(text()).toContain('main already has this work.')
  await act(async () => button('Done')!.click())
  expect(store.answerMerge).toHaveBeenCalledWith(KEY)
  expect(text()).toBe('')
})

const GONE: WorktreeMergeState = { base: null, branch: null, tip: null, baseTip: null, ahead: 0, behind: 0, uncommitted: [], merging: false, mergeHead: null, conflicts: [], projectGone: '/work/doomed' }

it('says that the project is gone in place of a merge that cannot be, and where the files are (B24)', async () => {
  const { store, byHand } = await rig({ state: UNCOMMITTED, title: 'Retry the parser once' })
  ;(store.mergeWorktreeBack as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
    byHand(GONE)
    throw new Error('Nothing was committed or merged: the project is no longer at /work/doomed.')
  })
  await act(async () => button('Commit and merge to main')!.click())
  expect(text()).toContain("This project's folder is gone.")
  expect(text()).toContain(`This chat's files are still in ${TREE.path}. To merge them, put the project back at /work/doomed.`)
  // Said once, and nothing offers a merge.
  expect(text()).not.toContain('Nothing was committed or merged')
  expect(button('Commit and merge to main')).toBeUndefined()
  await act(async () => button('Show files')!.click())
  expect(store.revealWorkspace).toHaveBeenCalledWith(TREE.path)
  await act(async () => button('Archive')!.click())
  expect(store.archiveSession).toHaveBeenCalledWith('thread-1', 'codex', 'Retry the parser once')
})

it('says so too when the worktree is in no list any more, as after a restart, and offers the merge once the project is back', async () => {
  const { store, byHand, settle } = await rig({ state: GONE, listed: false })
  expect(text()).toContain("This project's folder is gone.")
  byHand({ ...UNCOMMITTED, projectGone: undefined } as Partial<WorktreeMergeState>)
  await settle({}, true)
  await settle({}, false)
  expect(text()).not.toContain("This project's folder is gone.")
  expect(button('Commit and merge to main')).toBeDefined()
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('is not a merge offer for a worktree this window does not list', async () => {
  await rig({ state: UNCOMMITTED, listed: false })
  expect(text()).toBe('')
})

it('offers the agent, the person or an abort for a conflict in the worktree', async () => {
  const { store } = await rig({ state: { ...STATE, merging: true, mergeHead: 'f00dfeed12', mergeAttempt: 'attempt-1', conflicts: ['src/parser.ts', 'src/lexer.ts', 'README.md'] } })
  expect(text()).toContain('The merge into main stopped: 3 files conflict.')
  expect(text()).toContain('parser.ts, lexer.ts and 1 more')

  await act(async () => button('Resolve myself')!.click())
  expect(store.reviewWork).toHaveBeenCalledWith(KEY, 'uncommitted')

  await act(async () => button('Let the agent resolve it')!.click())
  // One request, so that nothing done after this press can come before the merge it asks for.
  expect(store.queueAndMerge).toHaveBeenCalledWith([{ type: 'text', text: resolvePrompt('main', ['src/parser.ts', 'src/lexer.ts', 'README.md']) }], KEY, { path: TREE.path, base: 'main', branch: TREE.branch })
  // Handed to the agent: the notice says what happens next instead of asking again.
  expect(text()).toContain('Merging into main when this turn ends.')
  expect(button('Abort merge')).toBeUndefined()
})

it('aborts the conflicted merge it read', async () => {
  const { store } = await rig({ state: { ...STATE, merging: true, mergeHead: 'f00dfeed12', mergeAttempt: 'attempt-1', conflicts: ['src/parser.ts', 'src/lexer.ts', 'README.md'] } })
  await act(async () => button('Abort merge')!.click())
  // Bound to the merge the notice read, so a stale button cannot abort a newer
  // one — not even the same commit merged into the same branch again (#2558).
  expect(store.abortMerge).toHaveBeenCalledWith(TREE.path, { mergeHead: 'f00dfeed12', branch: 'harnessdesk/parser', attempt: 'attempt-1' })
  expect(text()).toContain('1 commit is not in main yet.')
})

it('says nothing in the main checkout, while a turn runs, or with nothing to merge', async () => {
  await rig({ cwd: MAIN.path })
  expect(text()).toBe('')
  act(() => root.unmount())
  root = createRoot(container)
  await rig({ busy: true })
  expect(text()).toBe('')
  act(() => root.unmount())
  root = createRoot(container)
  await rig({ state: { ...STATE, ahead: 0 } })
  expect(text()).toBe('')
})

it('stays dismissed until there is new work', async () => {
  const { settle } = await rig()
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click())
  expect(text()).toBe('')

  await settle({}, true)
  await settle({}, false)
  expect(text()).toBe('')

  await settle({ ahead: 2 }, true)
  await settle({}, false)
  expect(text()).toContain('2 commits are not in main yet.')
})

it('goes on offering the conflict when it could not be handed to the agent', async () => {
  const { store } = await rig({ state: CONFLICT })
  ;(store.queueAndMerge as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
  await act(async () => button('Let the agent resolve it')!.click())
  expect(button('Let the agent resolve it')).toBeDefined()
})

it('offers to bring main in first when it has moved', async () => {
  const { store } = await rig({ state: { ...STATE, behind: 2 } })
  await act(async () => button('Bring main in first')!.click())
  // Into the branch the notice read, so a worktree switched since is refused.
  expect(store.transport.request).toHaveBeenCalledWith('git/merge', { root: TREE.path, ref: 'main', expectedBranch: 'harnessdesk/parser' })
})

it('reads the merge again after the person concludes it by hand, rather than offering its steps still (#2557)', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  try {
    const { store, byHand } = await rig({ state: { ...STATE, ahead: 0, merging: true, mergeHead: 'f00dfeed12', conflicts: ['src/parser.ts'] } })
    expect(text()).toContain('The merge into main stopped')
    await act(async () => button('Resolve myself')!.click())
    expect(store.reviewWork).toHaveBeenCalledWith(KEY, 'uncommitted')

    // Resolved and committed in Changes: no turn ends, nothing remounts.
    byHand({ ahead: 1, merging: false, mergeHead: null, conflicts: [] })
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect(text()).not.toContain('The merge into main stopped')
    expect(button('Abort merge')).toBeUndefined()
    expect(text()).toContain('1 commit is not in main yet.')
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it('reads the merge again when the window comes back from an abort in a terminal (#2557)', async () => {
  const { byHand } = await rig({ state: { ...STATE, merging: true, mergeHead: 'f00dfeed12', conflicts: ['src/parser.ts'] } })
  expect(button('Abort merge')).toBeDefined()
  byHand({ merging: false, mergeHead: null, conflicts: [] })
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(button('Abort merge')).toBeUndefined()
  expect(text()).toContain('1 commit is not in main yet.')
})

it('stops following the worktree while the notice is dismissed', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  try {
    const { store } = await rig()
    const reads = (store.mergeState as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS) })
    expect((store.mergeState as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(reads + 1)
    await act(async () => (document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]') ?? button('×'))?.click())
    expect(text()).toBe('')
    await act(async () => { await vi.advanceTimersByTimeAsync(TREE_POLL_MS * 3) })
    expect((store.mergeState as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(reads + 1)
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it('offers nothing when the window comes back while the host still has the merge to make', async () => {
  const { store, settle } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  await settle(RESOLVED, false)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(text()).toContain('Merging into main when this turn ends.')
  expect(button('Merge into main')).toBeUndefined()
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('keeps Done the filled answer after a merge, so Push is never the one pressed by reflex', async () => {
  const { store } = await rig()
  await act(async () => button('Merge into main')!.click())

  const answers = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="decision-notice"] button')]
  expect(answers.map((entry) => entry.textContent)).toEqual(['Done', 'Push main', 'Remove the worktree…'])
  expect(button('Done')!.getAttribute('data-variant')).toBe('default')
  expect(button('Push main')!.getAttribute('data-variant')).toBe('outline')
  // ⌘K still reaches the push by its name, and offers no command called "Done".
  expect(mergeBackOffer(KEY as never)?.label).toBe('Push main')
  expect(store.transport.request).not.toHaveBeenCalledWith('git/push', expect.anything())
})

it('waits to offer the merge while a background task of this chat still runs', async () => {
  const { background } = await rig({ state: { ...STATE, ahead: 0, uncommitted: ['src/parser.ts'] } })
  await background(true)
  expect(text()).not.toContain('This work is not in main yet.')
  expect(button('Commit and merge to main')).toBeUndefined()
  expect(mergeBackOffer(KEY as never)).toBeNull()

  await background(false)
  expect(text()).toContain('This work is not in main yet.')
  expect(button('Commit and merge to main')).toBeDefined()
})

it('waits to offer committed work too, while sub-agents outlast the turn', async () => {
  const { subagents } = await rig()
  await subagents(true)
  expect(button('Merge into main')).toBeUndefined()

  await subagents(false)
  expect(button('Merge into main')).toBeDefined()
})

it('says what a merge already asked for still waits on once the turn is over', async () => {
  const { store, settle, background } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  // The agent committed and left its tests running.
  await background(true)
  await settle(RESOLVED, false)
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(text()).toContain('Merging into main when the running work ends.')
})

/** Somebody switched the worktree to another branch, which has commits of its own. */
const SWITCHED: Partial<WorktreeMergeState> = { branch: 'park', tip: 'c2c2c2c', ahead: 2, commits: ['Half a fair page', 'Try the lake'] }

it('asks again when the worktree went to another branch, and names it and its commits before any press takes them', async () => {
  const { store, byHand } = await rig({ state: { ...STATE, ahead: 0, uncommitted: ['src/parser.ts'] } })
  expect(button('Commit and merge to main')).toBeDefined()
  byHand(SWITCHED)
  await act(async () => { window.dispatchEvent(new Event('focus')) })

  expect(text()).toContain('This worktree is on park now, not harnessdesk/parser.')
  expect(text()).toContain('1 file not committed, and 2 commits on park go in with it: “Half a fair page”, “Try the lake”.')
  expect(button('Commit and merge to main')).toBeUndefined()
  // Nor from the command menu, which offers what the notice does.
  expect(mergeBackOffer(KEY as never)?.label).toBe('Look again')

  await act(async () => button('Look again')!.click())
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  // Looked at, it is offered as what it is.
  expect(text()).toContain('1 file not committed, and 2 commits on park go in with it: “Half a fair page”, “Try the lake”.')
  await act(async () => button('Commit and merge to main')!.click())
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', { branch: 'park', tip: 'c2c2c2c', mergeHead: null, baseTip: 'a0a0a0a' },
    { files: ['src/parser.ts'], message: 'Change parser.ts' })
})

it('asks again for committed work too, and once more when the branch changes while it is looked at', async () => {
  const { store, byHand } = await rig()
  byHand(SWITCHED)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(button('Merge into main')).toBeUndefined()
  // Yet another branch by the time of the press: what is shown is what is there now.
  byHand({ branch: 'lake', commits: ['The lake'], ahead: 1 })
  await act(async () => button('Look again')!.click())
  expect(text()).toContain('1 commit on lake is not in main yet.')
  expect(text()).toContain('“The lake”')
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  byHand(SWITCHED)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(text()).toContain('This worktree is on park now, not lake.')
  expect(button('Merge into main')).toBeUndefined()
})

it('asks again when the worktree was already on another branch as the conversation opened', async () => {
  await rig({ state: { ...STATE, ...SWITCHED } })
  expect(text()).toContain('This worktree is on park now, not harnessdesk/parser.')
  expect(button('Merge into main')).toBeUndefined()
})

it('remembers that the other branch was looked at when the person leaves and comes back', async () => {
  const { leaveAndReturn } = await rig({ state: { ...STATE, ...SWITCHED } })
  await act(async () => button('Look again')!.click())
  expect(button('Merge into main')).toBeDefined()
  await leaveAndReturn()
  expect(button('Merge into main')).toBeDefined()
})

/*
 * The rule: no merge of a change that cannot be opened first. A Team member's
 * three commits were offered for a merge while its page had no way to read
 * them, so they were read in a terminal.
 */
it('opens what the merge would bring from the card, every file of it', async () => {
  const { store } = await rig()
  await act(async () => button('See changes')!.click())
  expect(store.reviewWork).toHaveBeenCalledWith(KEY, 'commits')
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('opens this conversation’s commits from Review first when the hooks it changes are committed', async () => {
  const { store } = await rig({ state: { ...STATE, changesHooks: ['.hooks/post-merge'] } })
  await act(async () => button('Review first')!.click())
  expect(store.reviewWork).toHaveBeenCalledWith(KEY, 'commits')
})

it('says in one line that the folder is gone when the chat is opened, and offers no merge', async () => {
  await rig({ listed: false, state: { ...STATE, base: null, branch: null, tip: null, baseTip: null, ahead: 0, folderGone: true } })
  expect(text()).toBe("This chat's folder is gone, so its changes cannot be shown or merged here.")
  expect([...document.querySelectorAll('button')].map((entry) => entry.getAttribute('aria-label'))).toEqual(['Dismiss'])
  expect(mergeBackOffer(KEY as never)).toBeNull()
})

it('keeps See changes beside the merge when main has moved, with bringing it in said by its words', async () => {
  await rig({ state: { ...STATE, behind: 2 } })
  for (const label of ['Merge into main', 'See changes', 'Bring main in first']) expect(button(label), label).toBeDefined()
})

it('offers no merge of commits that cannot be read, says why, and opens History instead', async () => {
  const { store } = await rig({ unreadable: true, state: { ...STATE, ahead: 3 } })
  expect(text()).toContain('3 commits are not in main yet.')
  expect(text()).toContain('What they change could not be read, so no merge is offered here.')
  expect(button('Merge into main')).toBeUndefined()
  expect(mergeBackOffer(KEY as never)?.label).toBe('Open History')
  await act(async () => button('Open History')!.click())
  expect(store.openGitHistory).toHaveBeenCalledWith(TREE.path)
})

it('commits nothing onto commits that cannot be read', async () => {
  await rig({ unreadable: true, state: { ...UNCOMMITTED, ahead: 1 } })
  expect(button('Commit and merge to main')).toBeUndefined()
  expect(text()).toContain('What it changes could not be read')
})

it('still commits and merges files that are only in the working tree, which Changes lists itself', async () => {
  await rig({ unreadable: true, state: UNCOMMITTED })
  expect(button('Commit and merge to main')).toBeDefined()
})

it('does not take a merge before its changes have been read, from the card or from the palette', async () => {
  const { work, settle } = await rig()
  let answer!: () => void
  work.pending = new Promise(resolve => { answer = resolve })
  await settle({ tip: 'c2c2c2c', ahead: 2 }, true)
  await settle({}, false)
  expect(text()).toContain('2 commits are not in main yet.')
  expect(button('Merge into main')).toBeUndefined()
  expect(mergeBackOffer(KEY as never)).toBeNull()
  await act(async () => answer())
  expect(button('Merge into main')).toBeDefined()
})

it('asks for no merge ahead of a conflict whose branch cannot be read, and leaves the ways that ask for none', async () => {
  const { store } = await rig({ unreadable: true, state: CONFLICT })
  expect(text()).toContain('What this branch changes could not be read, so its merge into main cannot be asked for ahead.')
  expect(button('Let the agent resolve it')).toBeUndefined()
  expect(mergeBackOffer(KEY as never)?.label).toBe('Resolve myself')
  expect(button('Abort merge')).toBeDefined()
  expect(store.queueAndMerge).not.toHaveBeenCalled()
})

it('says why the host made no merge of what cannot be read, and offers none either', async () => {
  const { store, settle, hostSays, work } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  work.unreadable = true
  await settle({ ...RESOLVED, tip: 'c2c2c2c' }, false)
  await hostSays(stoppedFor('Not merged into main: what its commits change could not be read.'))
  expect(text()).toContain('What it changes could not be read, so no merge is offered here.')
  expect(button('Merge into main')).toBeUndefined()
  // Looking at History is no answer to it.
  await act(async () => button('Open History')!.click())
  expect(store.answerMerge).not.toHaveBeenCalled()
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('takes the merge back when the folder stops answering, says so, and offers it again once it is back', async () => {
  const { store } = await rig()
  expect(button('Merge into main')).toBeDefined()
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('is not a git worktree'))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(text()).toContain("This chat's folder could not be read, so its changes cannot be merged here.")
  expect(text()).toContain(`It was at ${TREE.path}.`)
  expect(button('Merge into main')).toBeUndefined()
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(button('Merge into main')).toBeDefined()
})

it('has a way back out for as long as the merge waits, and then offers it again', async () => {
  const { store, settle, background, hostSays } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  expect(button("Don't merge")).toBeDefined()
  // It is no notice to put away: only the button ends it.
  expect(document.querySelector('button[aria-label="Dismiss"]')).toBeNull()
  // The turn is over, and a server it left running keeps the merge waiting.
  await background(true)
  await settle(RESOLVED, false)
  expect(text()).toContain('Merging into main when the running work ends.')
  await act(async () => button("Don't merge")!.click())
  expect(store.callOffMerge).toHaveBeenCalledWith(KEY)
  // Offered at once, though the server still runs.
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('Not merged into main: you called it off.')
  await act(async () => button('Merge into main')!.click())
  expect(store.mergeWorktreeBack).toHaveBeenCalledTimes(1)

  // Once Git is at it, there is no way back out to offer.
  await hostSays({ ...ASKED, phase: 'merging', at: 5 })
  expect(text()).toContain('Merging into main…')
  expect(button("Don't merge")).toBeUndefined()
})

it('says nothing of a merge the person called off once there is nothing left to merge', async () => {
  const { hostSays } = await rig({ state: { ...STATE, ...IN } })
  await hostSays({ ...ASKED, phase: 'off', at: 2, reason: 'Not merged into main: you wrote since.' })
  expect(text()).toBe('')
})

/** Called off, and its work goes on; and once that is over. */
const OVER: WorktreeMergeAsked = { ...ASKED, phase: 'off', at: 2, reason: 'Not merged into main: you wrote since.' }
const OFF: WorktreeMergeAsked = { ...OVER, work: 'on' }
const RESTARTED: WorktreeMergeAsked = { ...stoppedFor('Not merged into main: HarnessDesk closed before it was made.'), restarted: true }
const cards = (): number => document.querySelectorAll('[data-slot="composer-notice"], [data-slot="decision-notice"]').length
const failed = (): string => document.querySelector('[role="alert"]')?.textContent ?? ''

it('says at once, while the agent works on, that the merge is called off, and asks for it again', async () => {
  const { store, hostSays, settle } = await rig({ state: CONFLICT, busy: true, armed: true })
  expect(text()).toContain('Merging into main when this turn ends.')
  await hostSays(OFF)
  expect(text()).toContain('Not merged into main: you wrote since.')
  // Quiet: it is what the person did, not a failure. And it is the only card.
  expect(document.querySelector('[data-slot="composer-notice"]')!.getAttribute('data-tone')).toBe('neutral')
  expect(failed()).toBe('')
  expect(cards()).toBe(1)
  expect(button("Don't merge")).toBeUndefined()

  // The keyboard's press: the pointer's waits, since this button comes up where "Don't merge" was.
  await act(async () => button('Merge when this turn ends')!.click())
  expect(store.askMergeAgain).toHaveBeenCalledWith(KEY)
  expect(text()).toContain('Merging into main when this turn ends.')
  expect(text()).not.toContain('Not merged')
  expect(button("Don't merge")).toBeDefined()

  // Called off for good, the ordinary card takes the line's place when the turn ends, with the reason as quiet.
  await hostSays({ ...OFF, at: 4 })
  await settle(RESOLVED, false)
  await hostSays({ ...OVER, at: 4 })
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('Not merged into main: you wrote since.')
  expect(failed()).toBe('')
  expect(cards()).toBe(1)
  expect(button('Merge when this turn ends')).toBeUndefined()
  expect(button('Merge into main')).toBeDefined()
})

it('holds a double press on "Don\'t merge", or on its way back, off the button that comes up in its place', async () => {
  const { store } = await rig({ state: CONFLICT, busy: true, armed: true })
  await act(async () => button("Don't merge")!.click())
  const again = button('Merge when this turn ends')!
  const second = (on: HTMLButtonElement) => act(async () => { on.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 })) })
  await second(again)
  expect(store.askMergeAgain).not.toHaveBeenCalled()
  await act(async () => again.click())
  await second(button("Don't merge")!)
  expect(store.callOffMerge).toHaveBeenCalledTimes(1)
})

it('says that a merge stopped with the desk before the worktree has answered, and then what there is to do', async () => {
  const { store, hostSays } = await rig()
  let answer!: () => void
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(resolve => { answer = () => resolve(STATE) }))
  await hostSays(RESTARTED)
  expect(text()).toContain('Not merged into main: HarnessDesk closed before it was made.')
  // Nothing of the worktree is offered before it is known.
  expect(document.querySelectorAll('button')).toHaveLength(0)
  expect(cards()).toBe(1)
  await act(async () => answer())
  expect(text()).toContain('1 commit is not in main yet.')
  expect(text()).toContain('Not merged into main: HarnessDesk closed before it was made.')
  expect(button('Merge into main')).toBeDefined()
  expect(cards()).toBe(1)
})

it('says that a restart stopped the merge from the first look, through Continue, into the turn', async () => {
  const { store, hostSays, settle } = await rig()
  const said = 'Not merged into main: HarnessDesk closed before it was made.'
  await hostSays(RESTARTED)
  expect(text()).toContain(said)
  // Continue is pressed and the agent has not begun: the chat is not busy, and the worktree has been read.
  await hostSays({ ...RESTARTED, phase: 'off', work: 'on' })
  const line = (): void => {
    expect(text()).toContain(said)
    expect(cards()).toBe(1)
    expect(button('Merge into main')).toBeUndefined()
    expect(button('Merge when this turn ends')).toBeDefined()
  }
  line()
  await settle({}, true)
  line()
  await act(async () => button('Merge when this turn ends')!.click())
  expect(store.askMergeAgain).toHaveBeenCalledWith(KEY)
})

it('stands there too in a chat that is opened in the moment between Continue and the turn', async () => {
  const { store, hostSays } = await rig()
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}))
  await hostSays({ ...RESTARTED, phase: 'off', work: 'on' })
  expect(text()).toContain('Not merged into main: HarnessDesk closed before it was made.')
})

it('only says why while a turn the person stopped winds down, and offers it by no button', async () => {
  const { hostSays } = await rig({ state: CONFLICT, busy: true, armed: true })
  await hostSays({ ...OFF, work: 'stopped', reason: 'Not merged into main: you pressed Stop.' })
  expect(text()).toBe('Not merged into main: you pressed Stop.')
  expect(document.querySelectorAll('button')).toHaveLength(0)
})

it('says nothing on a later turn of a merge whose own work is over', async () => {
  const { hostSays, settle } = await rig({ state: CONFLICT, busy: true, armed: true })
  await hostSays(OFF)
  await settle(RESOLVED, false)
  await hostSays(OVER)
  await settle({}, true)
  expect(text()).toBe('')
})

it('says nothing beside a turn of a merge that stopped for another reason', async () => {
  const { hostSays, settle } = await rig()
  await hostSays(stoppedFor('Not merged into main: 1 file still had conflicts.'))
  await settle({}, true)
  expect(text()).toBe('')
})

it('does not come up and go again in a chat opened after the merge was called off with nothing left to merge', async () => {
  const { store, hostSays } = await rig({ state: { ...STATE, ...IN } })
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}))
  await hostSays(OVER)
  expect(text()).toBe('')
})
