import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Worktree, WorktreeMergeBack, WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'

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

const sessionAt = (cwd: string, busy = false, title?: string) => ({
  ...(title ? { title } : {}),
  id: 'thread-1',
  runtime: 'codex',
  cwd,
  status: { type: busy ? 'active' : 'idle' },
  turns: [],
})

const rig = async ({ state = STATE, cwd = TREE.path, busy = false, armed = false, listed = true, title }: { state?: WorktreeMergeState; cwd?: string; busy?: boolean; armed?: boolean; listed?: boolean; title?: string } = {}) => {
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    worktrees: listed ? [MAIN, TREE] : [],
    sessions: new Map([[KEY, sessionAt(cwd, busy, title)]]),
    history: [{ ...sessionAt(cwd, busy, title), worktree: { path: TREE.path, branch: TREE.branch, state: 'present' } }],
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  let current = state
  let isArmed: { base: string; branch: string } | null = armed ? { base: 'main', branch: TREE.branch! } : null
  const dismissed = new Map<string, string>()
  const seen = new Map<string, unknown>()
  const store = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    transport: { request: vi.fn(async () => ({ summary: 'Pushed main.' })) },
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
    armMergeBack: vi.fn((_key: string, base: string, branch: string) => {
      isArmed = { base, branch }
    }),
    mergeBackArmedFor: () => isArmed?.base ?? null,
    takeMergeBack: vi.fn(() => {
      const was = isArmed
      isArmed = null
      return was
    }),
    dismissMergeBack: vi.fn((key: string, at: string) => dismissed.set(key, at)),
    mergeBackDismissed: vi.fn((key: string, at: string) => dismissed.get(key) === at),
    mergeBackSeen: (key: string) => seen.get(key) ?? null,
    rememberMergeBack: (key: string, value: unknown) => { if (value) seen.set(key, value); else seen.delete(key) },
    openDetailsTab: vi.fn(),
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
  return { store, settle, background, subagents, byHand, leaveAndReturn }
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

it('does not carry an armed merge to another branch the worktree was switched to during the turn', async () => {
  const { store, settle } = await rig({ state: CONFLICT, busy: true, armed: true })
  await settle({ ...RESOLVED, branch: 'other', tip: 'c2c2c2c' }, false)
  expect(store.takeMergeBack).toHaveBeenCalled()
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(button('Merge into main')).toBeUndefined()
  expect(button('Look again')).toBeDefined()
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
  expect(store.openDetailsTab).toHaveBeenCalledWith('changes')
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
})

it('does not run a merge already asked for once the work changes the project’s Git hooks', async () => {
  const { store, settle } = await rig({ state: CONFLICT, busy: true, armed: true })
  await settle({ ...RESOLVED, changesHooks: ['.hooks/post-merge'] }, false)
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(text()).toContain("This work changes the project's Git hooks")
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

it('does not offer the conflict again while the read after the agent’s commit is on its way (M21)', async () => {
  const { store, settle } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  expect(text()).toContain('Merging into main when this turn ends.')
  let answer!: (state: WorktreeMergeState) => void
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<WorktreeMergeState>((resolve) => { answer = resolve }))
  await settle({}, false)
  expect(text()).not.toContain('conflicts')
  expect(button('Let the agent resolve it')).toBeUndefined()
  expect(text()).toContain('Merging into main when this turn ends.')
  await act(async () => answer({ ...STATE, ahead: 1 }))
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', COUNTED, undefined)
  expect(text()).toContain('Merged into main.')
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
  expect(store.openDetailsTab).toHaveBeenCalledWith('changes')

  await act(async () => button('Let the agent resolve it')!.click())
  expect(store.queue).toHaveBeenCalledWith([{ type: 'text', text: resolvePrompt('main', ['src/parser.ts', 'src/lexer.ts', 'README.md']) }], KEY)
  expect(store.armMergeBack).toHaveBeenCalledWith(KEY, 'main', TREE.branch)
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

it('drops an armed merge when the turn end cannot be read', async () => {
  const { store, settle } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  ;(store.mergeState as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('git is gone'))
  await settle({}, true)
  await settle(RESOLVED, false)
  expect(store.takeMergeBack).toHaveBeenCalled()
  // The next turn ends with work to merge, and the notice asks rather than merging.
  await settle({}, true)
  await settle({}, false)
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(text()).toContain('1 commit is not in main yet.')
})

it('does not carry an armed merge to a branch the main checkout switched to during the turn', async () => {
  const { store, settle } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  // The agent committed, and meanwhile the main checkout moved to another branch.
  await settle({ ...RESOLVED, base: 'release' }, false)
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(text()).toContain('1 commit is not in release yet.')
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
    expect(store.openDetailsTab).toHaveBeenCalledWith('changes')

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

it('a refresh while the turn-end read is on its way does not drop the armed merge', async () => {
  const { store, settle } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  // The turn ends; its read is slow, and the window comes back meanwhile.
  let answer!: () => void
  const mergeState = store.mergeState as unknown as { mockImplementationOnce: (fn: () => Promise<WorktreeMergeState>) => void }
  mergeState.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({ ...STATE, ahead: 1 }) }))
  await settle(RESOLVED, false)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  await act(async () => answer())
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', COUNTED, undefined)
  expect(text()).toContain('Merged into main.')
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
  expect(store.transport.request).not.toHaveBeenCalled()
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

it('does not run a merge already asked for until what the turn left running has ended', async () => {
  const { store, settle, background } = await rig({ state: CONFLICT })
  await act(async () => button('Let the agent resolve it')!.click())
  await settle({}, true)
  // The agent committed and left its tests running.
  await background(true)
  await settle(RESOLVED, false)
  expect(store.mergeWorktreeBack).not.toHaveBeenCalled()
  expect(text()).toContain('Merging into main when the running work ends.')

  await background(false)
  expect(store.mergeWorktreeBack).toHaveBeenCalledWith(TREE.path, 'main', COUNTED, undefined)
  expect(text()).toContain('Merged into main.')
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
