import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { HostResult, RuntimeInfo, Worktree, WorktreeChanges } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { BringHome } from './BringHome'

/**
 * Bringing a worktree back to the main checkout.
 *
 * What it must never do is offer the move while the worktree holds work that
 * the move would destroy; what it must always do is say, before anything
 * moves, which branch the main checkout leaves and which it takes.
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

const MAIN: Worktree = { path: '/code/repo', branch: 'main', head: 'a', isMain: true, managed: false }
const TREE: Worktree = {
  path: '/state/worktrees/repo-1a/parser',
  branch: 'harnessdesk/parser',
  head: 'b',
  isMain: false,
  managed: true,
}
const CLEAN: WorktreeChanges = { modified: 0, untracked: 0, unpushedCommits: 2, files: [], ignored: [], ignoredCount: 0 }

const rig = async ({
  changes = CLEAN,
  refusal = null,
  unread = null,
  mainChanges = CLEAN,
  sessions = new Map(),
}: {
  changes?: HostResult<'worktree/changes'>
  refusal?: string | null
  unread?: string | null
  mainChanges?: WorktreeChanges
  sessions?: Map<string, unknown>
} = {}) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [{ id: 'codex', capabilities: {}, presentation: { name: 'Codex' } } as unknown as RuntimeInfo],
    activeRuntime: 'codex',
    worktrees: [MAIN, TREE],
    sessions,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: {
      request: vi.fn(async (_method: string, params: { path: string }) => {
        if (unread) throw new Error(unread)
        return params.path === MAIN.path ? mainChanges : { stateId: 'shown', ...changes }
      }),
    },
    bringWorktreeHome: vi.fn(async () => refusal),
  } as unknown as AppStore
  const onClose = vi.fn()
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <BringHome worktree={TREE} onClose={onClose} />
      </StoreProvider>,
    )
  })
  return { store, onClose }
}

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)

it('says which branch the main checkout leaves and which it takes, before anything moves', async () => {
  await rig()

  const text = document.body.textContent ?? ''
  expect(text).toContain('repo switches from main to harnessdesk/parser, with every commit made here.')
  expect(text).toContain(
    "The worktree's folder is removed, and with it anything git ignores there; the branch is not.",
  )
  expect(text).toContain('a new one opens in repo carrying what happened here')
  expect(button('Bring it back')).toBeDefined()
})

it('brings it back with one confirmation when the main checkout has unrelated ignored files', async () => {
  const { store, onClose } = await rig({ changes: CLEAN, mainChanges: { ...CLEAN, ignored: ['.env'], ignoredCount: 1 } })

  await act(async () => button('Bring it back')!.click())

  expect(store.bringWorktreeHome).toHaveBeenCalledWith(TREE.path, undefined, 'shown')
  expect(store.bringWorktreeHome).toHaveBeenCalledTimes(1)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('names the branch the worktree is on now, not the one in an older list', async () => {
  await rig({ changes: { ...CLEAN, branch: 'other' } })
  expect(document.body.textContent).toContain('repo switches from main to other, with every commit made here.')
})

it('asks again with what is there now when the worktree changed since', async () => {
  const { store, onClose } = await rig({ refusal: 'changed' })
  vi.mocked(store.transport.request).mockResolvedValue({ ...CLEAN, stateId: 'now', branch: 'other', ignored: ['.env'], ignoredCount: 1 } as never)
  await act(async () => button('Bring it back')!.click())
  expect(onClose).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('to other, with')
  expect(document.body.textContent).toContain('.env')
  await act(async () => button('Bring it back')!.click())
  expect(store.bringWorktreeHome).toHaveBeenLastCalledWith(TREE.path, undefined, 'now')
})

it('keeps the question open and names an ignored file the main checkout would lose', async () => {
  const said = 'Files in repo would be overwritten: .env. Move them before trying again.'
  const { onClose } = await rig({ refusal: said, mainChanges: { ...CLEAN, ignored: ['.env'], ignoredCount: 1 } })

  await act(async () => button('Bring it back')!.click())

  expect(document.querySelector('[role="alert"]')?.textContent).toBe(said)
  expect(button('Keep it there')).toBeDefined()
  expect(onClose).not.toHaveBeenCalled()
})

it("stays open with git's own words when the main checkout will not take the switch", async () => {
  const said =
    'repo could not switch to harnessdesk/parser, so the worktree was left where it was. ' +
    'error: Your local changes to the following files would be overwritten by checkout: shared.txt'
  const { onClose } = await rig({ refusal: said })

  await act(async () => button('Bring it back')!.click())

  expect(document.querySelector('[role="alert"]')?.textContent).toBe(said)
  expect(onClose).not.toHaveBeenCalled()
})

it('does not offer the move while work is uncommitted, and offers the commit instead', async () => {
  const heard: unknown[] = []
  const listen = (event: Event): void => {
    heard.push((event as CustomEvent).detail)
  }
  window.addEventListener('harnessdesk:compose', listen)
  const { store, onClose } = await rig({
    changes: { modified: 1, untracked: 1, unpushedCommits: 0, files: ['src/parser.ts', 'notes.md'], ignored: [], ignoredCount: 0 },
  })

  const text = document.body.textContent ?? ''
  expect(button('Bring it back')).toBeUndefined()
  expect(text).toContain('1 modified and 1 untracked files not committed')
  expect(text).toContain('src/parser.ts')
  expect(text).toContain('notes.md')

  await act(async () => button('Ask Codex to commit them')!.click())
  window.removeEventListener('harnessdesk:compose', listen)

  // Into the composer to be read, not sent — and nothing moved.
  expect(heard).toHaveLength(1)
  expect(String(heard[0])).toContain('Commit the work in this worktree')
  expect(store.bringWorktreeHome).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalled()
})

it('leaves it where it is when kept', async () => {
  const { store, onClose } = await rig()

  await act(async () => button('Keep it there')!.click())

  expect(onClose).toHaveBeenCalled()
  expect(store.bringWorktreeHome).not.toHaveBeenCalled()
})

it('says what it could not read, and offers no move it cannot back', async () => {
  await rig({ unread: 'fatal: not a git repository' })

  expect(document.body.textContent).toContain('fatal: not a git repository')
  expect(button('Bring it back')).toBeUndefined()
})

it.each([['the whole question', () => { throw new Error('fatal: not a git repository') }], ['only what goes along', () => ({ ...CLEAN, stateId: undefined })]])(
  'offers to look again when %s could not be read', async (_, answer) => {
    const { store } = await rig({ changes: { ...CLEAN, stateId: undefined } })
    vi.mocked(store.transport.request).mockImplementation(async () => answer() as never)
    expect(document.body.textContent).toContain('could not read all that goes with this worktree, so it stays where it is.')
    await act(async () => button('Look again')!.click())
    expect(button('Bring it back')).toBeUndefined()

    vi.mocked(store.transport.request).mockResolvedValue({ ...CLEAN, stateId: 'now' } as never)
    await act(async () => button('Look again')!.click())
    expect(document.body.textContent).not.toContain('could not')
    expect(document.body.textContent).not.toContain('fatal')
    expect(store.bringWorktreeHome).not.toHaveBeenCalled()
    await act(async () => button('Bring it back')!.click())
    expect(store.bringWorktreeHome).toHaveBeenCalledWith(TREE.path, undefined, 'now')
  })

it('says what the main checkout has not committed, since git carries it onto the branch', async () => {
  await rig({ mainChanges: { modified: 2, untracked: 0, unpushedCommits: 0, files: ['a.ts', 'b.ts'], ignored: [], ignoredCount: 0 } })

  expect(document.body.textContent).toContain(
    'repo has 2 modified files not committed. Git carries them onto harnessdesk/parser, or refuses the switch if they clash with it.',
  )
})

it('holds the move while a conversation in the worktree is still working', async () => {
  // The folder goes on the move, and whatever the turn writes after that with it.
  const working = { id: 's-1', runtime: 'codex', cwd: TREE.path, status: { type: 'active' }, turns: [] }
  await rig({ sessions: new Map([['codex:s-1', working]]) })

  expect(document.body.textContent).toContain('A conversation in this worktree is still working.')
  expect(button('Bring it back')?.disabled).toBe(true)
})

it('holds the move when a busy session is in a Windows child path of the worktree (#480)', async () => {
  const winTree: Worktree = {
    path: 'C:\\repo\\feature',
    branch: 'harnessdesk/feature',
    head: 'b',
    isMain: false,
    managed: true,
  }
  const working = {
    id: 's-win',
    runtime: 'codex',
    cwd: 'C:\\repo\\feature\\src',
    status: { type: 'active' },
    turns: [],
  }
  const onClose = vi.fn()
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [{ id: 'codex', capabilities: {}, presentation: { name: 'Codex' } } as unknown as RuntimeInfo],
    activeRuntime: 'codex',
    worktrees: [MAIN, winTree],
    sessions: new Map([['codex:s-win', working]]),
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: {
      request: vi.fn(async () => ({ ...CLEAN, stateId: 'shown' })),
    },
    bringWorktreeHome: vi.fn(async () => null),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <BringHome worktree={winTree} onClose={onClose} />
      </StoreProvider>,
    )
  })

  expect(document.body.textContent).toContain('A conversation in this worktree is still working.')
  expect(button('Bring it back')?.disabled).toBe(true)
})

it('names what git ignores there, rather than alluding to the category (#209)', async () => {
  /* The sentence used to offer "such as an .env file or node_modules", which
     is a warning about a class of file. Only the list tells a person whether
     there is an `.env` in *this* folder, and it is the last moment anything
     can be copied out of it. */
  await rig({ changes: { ...CLEAN, ignored: ['.env.local', 'node_modules/'], ignoredCount: 2, rebuildable: ['node_modules/'] } })

  const text = document.body.textContent ?? ''
  expect(text).toContain('This also deletes 1 file and 1 folder git ignores here')
  expect(text).toContain('.env.local')
  expect(text).toContain('.env.local is not in git, so nothing can put it back')
  // The control: ignored files are named, not a refusal — the move still goes.
  expect(button('Bring it back')).toBeDefined()
})

it('says that not every ignored folder could be looked through', async () => {
  await rig({ changes: { ...CLEAN, ignored: ['data/'], ignoredCount: 1, ignoredUnread: true } })
  expect(document.body.textContent).toContain('could not look through all of these folders')
  expect(button('Bring it back')?.disabled).toBe(false)
})

it('names a file Git has only in part, and asks again when another one has come since', async () => {
  const { store, onClose } = await rig({ changes: { ...CLEAN, partlyInGit: { files: ['run.ipynb'], id: 'one' } } })
  expect(document.body.textContent).toContain('Git has run.ipynb, but not all that is in it')
  expect(button('Bring it back')).toBeUndefined()

  vi.mocked(store.bringWorktreeHome).mockResolvedValueOnce('changed')
  vi.mocked(store.transport.request).mockResolvedValueOnce({ ...CLEAN, stateId: 'now', partlyInGit: { files: ['more.ipynb', 'run.ipynb'], id: 'two' } })
  await act(async () => button('Bring it back and lose that part')!.click())
  expect(store.bringWorktreeHome).toHaveBeenLastCalledWith(TREE.path, 'one', 'shown')
  expect(document.body.textContent).toContain('more.ipynb')
  expect(document.activeElement).toBe(button('Keep it there'))
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => button('Bring it back and lose that part')!.click())
  expect(store.bringWorktreeHome).toHaveBeenLastCalledWith(TREE.path, 'two', 'now')
  expect(onClose).toHaveBeenCalledOnce()
})

it('takes down what a refused move said when the dialog closes: there is nothing left to review', async () => {
  const { store } = await rig()
  const withdrawn = vi.fn()
  store.withdrawNotice = withdrawn
  expect(withdrawn).not.toHaveBeenCalled()

  await act(async () => root.render(null))

  expect(withdrawn.mock.calls).toEqual([[`worktree-review:${TREE.path}`]])
})
