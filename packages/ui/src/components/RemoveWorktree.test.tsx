import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { HostResult, Worktree } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { RemoveWorktree } from './RemoveWorktree'

/**
 * Removing a worktree — the one dialog that ever sends `force`. What it must
 * never do is send it without first having named every file it would discard,
 * and what it must never offer is a removal it could not read the cost of.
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

const TREE: Worktree = {
  path: '/state/worktrees/repo-1a/parser',
  branch: 'harnessdesk/parser',
  head: 'b',
  isMain: false,
  managed: true,
}

const rig = async (
  changes: HostResult<'worktree/changes'> | Error,
  options: { sessions?: AppSnapshot['sessions']; tree?: Worktree } = {},
) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    ...(options.sessions ? { sessions: options.sessions } : {}),
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: {
      request: vi.fn(async () => {
        if (changes instanceof Error) throw changes
        return { stateId: 'reviewed', ...changes }
      }),
    },
    removeWorktree: vi.fn(async () => true),
  } as unknown as AppStore
  const onClose = vi.fn()
  const worktree = options.tree ?? TREE
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <RemoveWorktree worktree={worktree} onClose={onClose} />
      </StoreProvider>,
    )
  })
  return { store, onClose }
}

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === text)

it('removes a clean worktree without asking to discard anything', async () => {
  const { store, onClose } = await rig({ modified: 0, untracked: 0, unpushedCommits: 1, files: [], ignored: [], ignoredCount: 0 })

  const text = document.body.textContent ?? ''
  expect(text).toContain('Nothing uncommitted. 1 commit on the branch has not been pushed; the branch keeps it.')
  await act(async () => button('Remove worktree')!.click())

  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, false, 'reviewed')
  expect(onClose).toHaveBeenCalled()
})

it('keeps a detached commit when its worktree is the only checkout holding it', async () => {
  const removalBlocked = 'Create a branch at abcdef123456 to keep this worktree’s commits before removing it.'
  const { store } = await rig({ modified: 0, untracked: 0, unpushedCommits: 1, files: [], ignored: [], ignoredCount: 0, removalBlocked },
    { tree: { ...TREE, branch: null } })

  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain(removalBlocked)
  expect(dialog.textContent).not.toContain('the branch keeps it')
  expect(button('Remove worktree')?.disabled).toBe(true)
  expect(store.removeWorktree).not.toHaveBeenCalled()
})

it('removes a detached checkout of a retained commit with one answer', async () => {
  const { store, onClose } = await rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 },
    { tree: { ...TREE, branch: null } })

  await act(async () => button('Remove worktree')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, false, 'reviewed')
  expect(onClose).toHaveBeenCalledOnce()
})

it('names every file a removal would discard before it offers to discard them', async () => {
  const { store } = await rig({ modified: 1, untracked: 1, unpushedCommits: 0, files: ['src/parser.ts', 'notes.md'], ignored: [], ignoredCount: 0 })

  const text = document.body.textContent ?? ''
  expect(text).toContain('This would discard 1 modified and 1 untracked files')
  expect(text).toContain('src/parser.ts')
  expect(text).toContain('notes.md')
  expect(button('Remove worktree')).toBeUndefined()

  await act(async () => button('Discard changes and remove')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, true, 'reviewed')
})

it('shows a newly saved document in the same question before discarding it', async () => {
  const before = { modified: 1, untracked: 0, unpushedCommits: 0, files: ['draft.txt'], ignored: [], ignoredCount: 0, stateId: 'before' }
  const { store, onClose } = await rig(before)
  vi.mocked(store.removeWorktree).mockResolvedValueOnce('changed')
  vi.mocked(store.transport.request).mockResolvedValueOnce({
    ...before, untracked: 1, files: ['draft.txt', 'notes.txt'], stateId: 'after',
  })
  const dialog = document.querySelector('[role="alertdialog"]')

  await act(async () => button('Discard changes and remove')!.click())
  expect(document.body.textContent).toContain('notes.txt')
  expect(dialog).not.toBeNull()
  expect(document.querySelector('[role="alertdialog"]')).toBe(dialog)
  expect(document.activeElement).toBe(button('Keep'))
  expect(onClose).not.toHaveBeenCalled()
  expect(store.removeWorktree).toHaveBeenCalledTimes(1)
  expect(store.removeWorktree).toHaveBeenNthCalledWith(1, TREE.path, true, 'before')

  await act(async () => button('Discard changes and remove')!.click())
  expect(store.removeWorktree).toHaveBeenNthCalledWith(2, TREE.path, true, 'after')
  expect(onClose).toHaveBeenCalledOnce()
})

it('says what it could not read, and offers nothing it cannot back', async () => {
  const { store } = await rig(new Error('not a git repository'))

  expect(document.body.textContent).toContain('not a git repository')
  expect(button('Remove worktree')?.disabled).toBe(true)
  expect(store.removeWorktree).not.toHaveBeenCalled()
})

it('keeps the reviewed file list when removal fails for another reason', async () => {
  const { store, onClose } = await rig({
    modified: 1, untracked: 0, unpushedCommits: 0, files: ['draft.txt'], ignored: [], ignoredCount: 0,
  })
  vi.mocked(store.removeWorktree).mockResolvedValueOnce(false)
  await act(async () => button('Discard changes and remove')!.click())
  expect(store.transport.request).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).toContain('draft.txt')
  expect(button('Discard changes and remove')?.disabled).toBe(false)
  expect(onClose).not.toHaveBeenCalled()
})

it('names what git ignores before it deletes the folder, and tells a file from a rebuildable folder', async () => {
  /* #209: `git status` counts none of this, so the dialog said "only the
     checkout goes" over a folder holding an `.env` that was never in git —
     which `git worktree remove` deletes without being forced. */
  const { store } = await rig({
    modified: 0,
    untracked: 0,
    unpushedCommits: 0,
    files: [],
    ignored: ['.env', 'node_modules/'],
    ignoredCount: 2,
    rebuildable: ['node_modules/'],
  })

  const text = document.body.textContent ?? ''
  expect(text).toContain('The folder goes, with anything git ignores in it')
  expect(text).toContain('This also deletes 1 file and 1 folder git ignores here')
  expect(text).toContain('.env')
  expect(text).toContain('node_modules/')
  expect(text).toContain('.env is not in git, so nothing can put it back')
  expect(text).toContain('can be built again')
  // The controls: nothing is uncommitted, so this is still the plain removal
  // with no force — ignored files are named, not treated as a refusal.
  expect(text).toContain('Nothing uncommitted.')
  await act(async () => button('Remove worktree')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, false, 'reviewed')
})

const ignoredHere = (more: Partial<HostResult<'worktree/changes'>>) =>
  rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0, ...more })

it('never says that a folder can be built again only because it is one', async () => {
  await ignoredHere({ ignored: ['data/', 'uploads/', 'node_modules/'], ignoredCount: 3, rebuildable: ['node_modules/'] })
  const text = document.body.textContent ?? ''
  expect(text).toContain('data/, uploads/ are not in git, so nothing can put them back')
  expect(text).toContain('node_modules/ can be built again')
  expect(text.indexOf('are not in git')).toBeLessThan(text.indexOf('can be built again'))
})

it('names a file of the person’s own inside a build folder, and does not call that folder rebuildable', async () => {
  await ignoredHere({ ignored: ['dist/', 'node_modules/'], ignoredCount: 2, rebuildable: ['node_modules/'], ownInside: ['dist/notes.txt'] })
  const text = document.body.textContent ?? ''
  expect(text).toContain('This also deletes 1 file and 2 folders git ignores here')
  expect(text).toContain('dist/notes.txt, dist/ are not in git')
  expect(text).toMatch(/\. node_modules\/ can be built again/)
})

it('counts what the list leaves out, on the side it belongs to', async () => {
  const forty = Array.from({ length: 40 }, (_, at) => `dist/note-${at}.txt`)
  await ignoredHere({ ignored: ['dist/', 'node_modules/', 'web/dist/'], ignoredCount: 63, rebuildable: ['node_modules/', 'web/dist/'], rebuildableCount: 62, ownInside: forty, ownInsideCount: 60 })
  const text = document.body.textContent ?? ''
  expect(text).toContain('This also deletes 40 files and 3 folders and 80 more git ignores here')
  expect(text).toContain('and 80 more')
  expect(text).toContain('dist/note-0.txt, dist/note-1.txt, dist/note-2.txt and 58 more are not in git')
  expect(text).toContain('node_modules/, web/dist/ and 60 more can be built again')
})

it('does not promise that a file somebody put into a build folder comes back', async () => {
  await ignoredHere({ ignored: ['node_modules/'], ignoredCount: 1, rebuildable: ['node_modules/'], rebuildableCount: 1 })
  expect(document.body.textContent).toContain('node_modules/ can be built again, except for files you put there yourself.')
})

it('calls nothing rebuildable when the computer did not tell', async () => {
  await ignoredHere({ ignored: ['.env', 'node_modules/', 'uploads/'], ignoredCount: 3, rebuildableCount: 1 })
  const text = document.body.textContent ?? ''
  expect(text).toContain('.env, node_modules/, uploads/ are not in git')
  expect(text).toContain('could not tell')
  expect(text).not.toContain('can be built again')
  expect(button('Remove worktree')?.disabled).toBe(false)
})

it('says nothing about ignored files when git ignores nothing here', async () => {
  await rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 })

  expect(document.body.textContent).not.toContain('git ignores here')
})

it('disables removal and explains when a conversation in the worktree is mid-turn', async () => {
  const busySessions = new Map([
    [
      'sess-1',
      {
        key: 'sess-1',
        cwd: TREE.path,
        status: { type: 'active' },
      },
    ],
  ])

  await rig(
    { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 },
    { sessions: busySessions as never },
  )

  const text = document.body.textContent ?? ''
  expect(text).toContain('A conversation in this worktree is still working')
  expect(button('Remove worktree')?.disabled).toBe(true)
})

it('disables removal when a busy conversation is in a Windows child path of the worktree', async () => {
  const winTree: Worktree = {
    path: 'C:\\repo\\feature',
    branch: 'harnessdesk/feature',
    head: 'b',
    isMain: false,
    managed: true,
  }
  const busySessions = new Map([
    [
      'sess-win',
      {
        key: 'sess-win',
        cwd: 'C:\\repo\\feature\\src',
        status: { type: 'active' },
      },
    ],
  ])

  await rig(
    { modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 },
    { sessions: busySessions as never, tree: winTree },
  )

  const text = document.body.textContent ?? ''
  expect(text).toContain('A conversation in this worktree is still working')
  expect(button('Remove worktree')?.disabled).toBe(true)
})



const PARTLY = { files: ['run.ipynb'], id: 'part-1' }

it('names a file Git has only in part, and the verb is the yes to losing the rest', async () => {
  const { store } = await rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0, partlyInGit: PARTLY })
  const text = document.body.textContent ?? ''
  expect(text).toContain('Git has run.ipynb, but not all that is in it')
  expect(text).not.toContain('Nothing uncommitted')
  expect(text).not.toContain('Commit or stash')
  expect(button('Remove worktree')).toBeUndefined()
  await act(async () => button('Remove and lose that part')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, false, 'reviewed', 'part-1')
})

it('names those files beside uncommitted work, and sends both answers', async () => {
  const { store } = await rig({ modified: 1, untracked: 0, unpushedCommits: 0, files: ['draft.txt'], ignored: [], ignoredCount: 0, partlyInGit: { files: ['a.ipynb', 'b.ipynb'], id: 'part-2' } })
  const text = document.body.textContent ?? ''
  expect(text).toContain('draft.txt')
  expect(text).toContain('Git has these 2 files, but not all that is in them')
  expect(text).toContain('b.ipynb')
  await act(async () => button('Discard changes and remove')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, true, 'reviewed', 'part-2')
})

it('names the commits only a submodule has beside a changed file', async () => {
  const { store } = await rig({ modified: 1, untracked: 0, unpushedCommits: 0, files: ['a.txt'], ignored: [], ignoredCount: 0, submoduleCommits: { named: ['1a2b3c4d5e in lib: Not pushed'], count: 1 } })
  const text = document.body.textContent ?? ''
  expect(text).toContain('a.txt')
  expect(text).toContain('This also deletes 1 commit of a submodule that was not pushed')
  expect(text).toContain('1a2b3c4d5e in lib: Not pushed')
  await act(async () => button('Discard changes and remove')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, true, 'reviewed')
})

it('names the commits no branch has, and the answer covers them', async () => {
  const { store } = await rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0, commits: ['1a2b3c4d5e On task: autostash'] })
  const text = document.body.textContent ?? ''
  expect(text).toContain('This also deletes 1 commit that is on no branch')
  expect(text).toContain('1a2b3c4d5e On task: autostash')
  await act(async () => button('Remove worktree')!.click())
  expect(store.removeWorktree).toHaveBeenCalledExactlyOnceWith(TREE.path, true, 'reviewed')
})

it('shows why a removal was refused, and closing takes down only what was about the review', async () => {
  const { store, onClose } = await rig({ modified: 0, untracked: 0, unpushedCommits: 0, files: [], ignored: [], ignoredCount: 0 })
  const refused = 'The worktree has 2 commits that no branch has, so nothing was deleted. Make a branch or a tag for them first.'
  const withdrawn = vi.fn()
  store.withdrawNotice = withdrawn
  store.removeWorktree = vi.fn(async () => ({ refused }))

  await act(async () => button('Remove worktree')!.click())
  expect(document.body.textContent).toContain(refused)
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => root.render(null))
  expect(withdrawn.mock.calls).toEqual([[`worktree-review:${TREE.path}`]])
})
