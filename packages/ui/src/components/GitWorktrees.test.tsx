import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { GitWorktree } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { AddWorktreeDialog, WorktreeDialog } from './GitWorktrees'

/**
 * The Worktrees dialog reads the repository through the folder it was opened
 * from. Removing that very folder must not leave it asking git about a
 * directory that is gone: it reads on through the main checkout instead, or,
 * when the host will not read through that, keeps what it knows for Open and Reveal.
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

const MAIN = '/work/storefront'
const SESSION = '/state/worktrees/storefront-1a/session-1'
const OTHER = '/work/storefront-other'

const tree = (path: string, extra: Partial<GitWorktree>): GitWorktree => ({
  path,
  branch: null,
  head: 'a'.repeat(40),
  isMain: false,
  isCurrent: false,
  bare: false,
  detached: false,
  locked: null,
  prunable: null,
  managed: false,
  dirty: 0,
  ...extra,
})

const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent?.trim() === text)

/** A host whose `git/worktrees` fails from inside the removed folder, and from the main checkout when `refuseMain`. */
const mount = async (refuseMain: boolean, opened: string = SESSION, admitted: readonly string[] = refuseMain ? [] : [MAIN], link?: { readonly cwd: string; readonly hostOpen: string }) => {
  let removed = false
  const calls: { method: string; root: unknown }[] = []
  const request = vi.fn(async (method: string, params: { root?: unknown }) => {
    calls.push({ method, root: params.root })
    if (method === 'git/worktrees') {
      // git run from a deleted folder is a raw failure, the bug this guards.
      if (String(params.root).startsWith(SESSION) && removed) throw new Error(`Command failed: git -C ${SESSION} worktree list`)
      // The host admits only open folders; the main checkout need not be one.
      if (params.root === MAIN && refuseMain) throw new Error('That folder is not open.')
      const listed = [
        tree(MAIN, { branch: 'main', isMain: true, isCurrent: params.root === MAIN }),
        tree(OTHER, { branch: 'feature/other' }),
        ...(removed ? [] : [tree(SESSION, { branch: 'harnessdesk/session-1', managed: true, isCurrent: params.root === SESSION })]),
      ]
      // The host answers which checkouts something open stands on, by real path.
      return link ? listed.map((entry) => ({ ...entry, open: entry.path === link.hostOpen })) : listed
    }
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 's1' }
    if (method === 'git/worktreeRemove') {
      removed = true
      return { branch: 'harnessdesk/session-1' }
    }
    throw new Error(`unexpected ${method}`)
  })
  const notice = vi.fn()
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspaces: admitted.map(path => ({ path })),
    sessions: new Map(link ? [['s', { cwd: link.cwd }]] : []),
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    notice,
  } as unknown as AppStore
  const onDone = vi.fn()
  const onAdd = vi.fn()

  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <WorktreeDialog root={opened} onAdd={onAdd} onDone={onDone} />
      </StoreProvider>,
    )
  })
  // The host calls a checkout current only when opened on that very folder.
  if (opened === SESSION) expect(document.body.textContent).toContain('Here')

  await act(async () => (await openWorktreeActions(SESSION))('Remove…')!.click())
  await act(async () => button('Remove')!.click())
  return { calls, notice, onDone, onAdd }
}

const openWorktreeActions = async (path: string) => {
  const trigger = document.querySelector<HTMLButtonElement>(`[data-slot="row"][title="${path}"] button`)!
  await act(async () => trigger.click())
  return (label: string) => buttons(label).find(button => button.getAttribute('role') === 'menuitem')
}

const buttons = (text: string): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter((entry) => entry.textContent?.trim() === text)

it('reads on through the main checkout after removing the folder it was opened from', async () => {
  const { calls, notice, onDone } = await mount(false)

  const text = document.body.textContent ?? ''
  expect(text).not.toContain('Command failed')
  expect(text).not.toContain('harnessdesk/session-1')
  // The main checkout is listed, and is not called Here: the workspace was the folder removed.
  expect(text).toContain('Main checkout')
  expect(text).not.toContain('Here')
  expect(calls.at(-1)).toEqual({ method: 'git/worktrees', root: MAIN })
  expect(notice).toHaveBeenCalledWith('info', 'Removed session-1. The branch harnessdesk/session-1 is still here.')
  // Reading through the main checkout, the other worktree can still be changed.
  expect((await openWorktreeActions(OTHER))('Remove…')).toBeDefined()

  await act(async () => button('Done')!.click())
  expect(onDone).toHaveBeenCalledWith(true)
})

it('keeps the list for Open and Reveal when the host will not read through another checkout', async () => {
  const { calls, notice, onDone } = await mount(true)

  const text = document.body.textContent ?? ''
  // The removal happened and is said; the refused re-read is not an error.
  expect(notice).toHaveBeenCalledWith('info', 'Removed session-1. The branch harnessdesk/session-1 is still here.')
  expect(text).not.toContain('Command failed')
  expect(text).not.toContain('not open')
  expect(text).not.toContain('harnessdesk/session-1')
  expect(text).not.toContain('Here')
  expect(text).toContain('The folder this list was read from is gone')
  // Nothing is sent through the folder that is gone.
  expect(calls.filter((call) => call.root === SESSION && call.method === 'git/worktrees')).toHaveLength(1)
  expect(calls.filter((call) => call.root === MAIN && call.method === 'git/worktrees')).toHaveLength(0)
  // Open and Reveal stay; nothing that would ask git through a refused folder.
  const action = await openWorktreeActions(OTHER)
  expect(action('Open')).toBeDefined()
  expect(action('Reveal')).toBeDefined()
  expect(action('Remove…')).toBeUndefined()
  expect(action('Lock…')).toBeUndefined()
  expect(button('Add worktree…')!.disabled).toBe(true)

  await act(async () => button('Done')!.click())
  expect(onDone).toHaveBeenCalledWith(true)
})

it('hands the admitted surviving root to Add worktree (#2492)', async () => {
  const { onAdd } = await mount(false)
  await act(async () => button('Add worktree…')!.click())
  expect(onAdd).toHaveBeenCalledWith(MAIN)
})

it('continues through an open linked checkout when the main checkout is unopened (#2492)', async () => {
  const { calls, onAdd } = await mount(true, SESSION, [OTHER])
  expect(calls.at(-1)).toEqual({ method: 'git/worktrees', root: OTHER })
  expect(calls.some(call => call.root === MAIN)).toBe(false)
  await act(async () => button('Add worktree…')!.click())
  expect(onAdd).toHaveBeenCalledWith(OTHER)
})

it('notices the removal took its folder when it was opened on a folder inside that checkout', async () => {
  // A conversation can open the dialog on its own working folder, below the
  // checkout's top: the paths differ, and the removal still deletes it.
  const { calls, notice } = await mount(false, `${SESSION}/src`)

  const text = document.body.textContent ?? ''
  expect(notice).toHaveBeenCalledWith('info', 'Removed session-1. The branch harnessdesk/session-1 is still here.')
  expect(text).not.toContain('Command failed')
  expect(text).not.toContain('harnessdesk/session-1')
  expect(text).toContain('Main checkout')
  expect(calls.at(-1)).toEqual({ method: 'git/worktrees', root: MAIN })
  expect((await openWorktreeActions(OTHER))('Remove…')).toBeDefined()
})

it('continues through a surviving checkout a conversation holds under a symlinked spelling (#2571)', async () => {
  // The conversation was opened at the link; git lists the real folder. The
  // host says that folder is open, and the dialog believes it.
  const { calls, onAdd } = await mount(false, SESSION, [], { cwd: '/tmp/storefront', hostOpen: MAIN })
  expect(calls.at(-1)).toEqual({ method: 'git/worktrees', root: MAIN })
  expect(document.body.textContent).not.toContain('The folder this list was read from is gone')
  await act(async () => button('Add worktree…')!.click())
  expect(onAdd).toHaveBeenCalledWith(MAIN)
})

it('Add worktree opens what it made through openCheckout, so a conversation does not stay in front (#2342)', async () => {
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') return []
    if (method === 'git/worktreeAdd') return { path: '/work/storefront-new', branch: 'feature/new' }
    throw new Error(`unexpected ${method}`)
  })
  const openCheckout = vi.fn(async () => true)
  const openWorkspace = vi.fn(async () => true)
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    notice: vi.fn(),
    openCheckout,
    openWorkspace,
  } as unknown as AppStore
  const onDone = vi.fn()
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <AddWorktreeDialog root={MAIN} refs={null} onDone={onDone} />
      </StoreProvider>,
    )
  })
  const field = document.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'feature/new')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => /^(Add|Make|Create)/.test(entry.textContent?.trim() ?? ''))!.click()
  })
  expect(openCheckout).toHaveBeenCalledWith('/work/storefront-new')
  expect(openWorkspace).not.toHaveBeenCalled()
  expect(onDone).toHaveBeenCalledWith(true)
})

it('lists a session worktree by its conversation, with the branch as the hover (#2444)', async () => {
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') return [
      tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }),
      tree(SESSION, { branch: 'harnessdesk/session-1', managed: true }),
    ]
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    history: [{
      id: 's1', runtime: 'sample-agent', title: 'Fix the parser', preview: null, cwd: SESSION,
      status: { type: 'idle' }, createdAt: 1, updatedAt: 1,
      worktree: { path: SESSION, branch: 'harnessdesk/session-1', state: 'present' },
    }],
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const text = document.body.textContent ?? ''
  expect(text).toContain('Fix the parser')
  expect(text).not.toContain('harnessdesk/session-1')
  const title = document.querySelector('[title="harnessdesk/session-1"]')!
  expect(title.closest('[data-slot="row"]')?.querySelector('svg')).not.toBeNull()
})

it.each(['the only copy', 'already retained'] as const)('handles a detached commit that is %s in the removal question', async (retention) => {
  const removalBlocked = retention === 'the only copy'
    ? 'Create a branch at abcdef123456 to keep this worktree’s commits before removing it.'
    : undefined
  const request = vi.fn(async (method: string, _params: unknown) => {
    if (method === 'git/worktrees') return [tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }), tree(OTHER, { detached: true })]
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 'reviewed', removalBlocked }
    if (method === 'git/worktreeRemove') return { branch: null }
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const action = await openWorktreeActions(OTHER)
  await act(async () => action('Remove…')!.click())

  const dialog = document.querySelector('[role="alertdialog"]')!
  const confirm = button('Remove')!
  if (removalBlocked) {
    expect(dialog.textContent).toContain(removalBlocked)
    expect(dialog.textContent).not.toContain('nothing in it to lose')
    expect(confirm.disabled).toBe(true)
    expect(request.mock.calls.some(([method]) => method === 'git/worktreeRemove')).toBe(false)
  } else {
    await act(async () => confirm.click())
    expect(request.mock.calls.filter(([method]) => method === 'git/worktreeRemove')).toEqual([
      ['git/worktreeRemove', { root: MAIN, path: OTHER, expect: 'reviewed' }],
    ])
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  }
})

it('names a file Git has only in part, and asks again with the one that has come since', async () => {
  const asked = [{ files: ['run.ipynb'], id: 'one' }, { files: ['more.ipynb', 'run.ipynb'], id: 'two' }]
  let looks = 0
  const request = vi.fn(async (method: string, params: { partlyInGit?: string }) => {
    if (method === 'git/worktrees') return [tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }), tree(OTHER, { branch: 'draft' })]
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 'reviewed', partlyInGit: asked[looks++] }
    if (method === 'git/worktreeRemove') {
      if (params.partlyInGit !== 'two') throw Object.assign(new Error('Git has more.ipynb, run.ipynb, but not all that is in them, so nothing was deleted.'), { code: 'worktreeChanged' })
      return { branch: 'draft' }
    }
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const action = await openWorktreeActions(OTHER)
  await act(async () => action('Remove…')!.click())
  const question = () => document.querySelector('[role="alertdialog"]')
  expect(question()?.textContent).toContain('Git has run.ipynb, but not all that is in it')
  expect(question()?.textContent).not.toContain('nothing in it to lose')

  await act(async () => button('Remove and lose that part')!.click())
  expect(question()?.textContent).toContain('Git has these 2 files, but not all that is in them')
  expect(question()?.textContent).toContain('so nothing was deleted')
  await act(async () => button('Remove and lose that part')!.click())
  expect(request.mock.calls.filter(([method]) => method === 'git/worktreeRemove').map(([, params]) => params.partlyInGit)).toEqual(['one', 'two'])
  expect(question()).toBeNull()
})

it.each([
  [{ commits: ['1a2b3c4d5e On draft: autostash', '2b3c4d5e6f index on draft'] }, ['This also deletes 2 commits that are on no branch', '1a2b3c4d5e On draft: autostash']],
  [{ commits: ['1a2b3c4d5e On draft: autostash', '2b3c4d5e6f index on draft'], commitCount: 23 }, ['This also deletes 23 commits that are on no branch', '2b3c4d5e6f index on draft', 'and 21 more']],
  [{ submoduleCommits: { named: ['1a2b3c4d5e in lib: Not pushed'], count: 1 } }, ['This also deletes 1 commit of a submodule that was not pushed', '1a2b3c4d5e in lib: Not pushed', 'Push it from the submodule first']],
  [{ submoduleCommits: { named: ['1a2b3c4d5e in lib: Not pushed'], count: 23 } }, ['This also deletes 23 commits of submodules that were not pushed', 'and 22 more']],
  [{ commitsUnread: 'the record is damaged' }, ['There may be commits here that are on no branch', 'because the record is damaged']],
])('names the commits only the worktree has before it goes: %j', async (held, said) => {
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') return [tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }), tree(OTHER, { branch: 'draft' })]
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 'reviewed', ...held }
    if (method === 'git/worktreeRemove') return { branch: 'draft' }
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const action = await openWorktreeActions(OTHER)
  await act(async () => action('Remove…')!.click())
  const question = document.querySelector('[role="alertdialog"]')!
  for (const words of said) expect(question.textContent).toContain(words)
  expect(question.textContent).not.toContain('nothing in it to lose')
  await act(async () => button('Remove')!.click())
  expect(request).toHaveBeenCalledWith('git/worktreeRemove', { root: MAIN, path: OTHER, force: true, expect: 'reviewed' })
})

it('names what was staged in a worktree whose folder is gone, since only Git’s record has it', async () => {
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') return [tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }), tree(OTHER, { branch: 'draft', prunable: { reason: 'gone' } })]
    if (method === 'git/worktreeInventory') return { changes: ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((path) => ({ path, status: 'M ' })), ignored: [], changeCount: 4, ignoredCount: 0, stateId: 'reviewed' }
    if (method === 'git/worktreeRemove') return { branch: 'draft' }
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const action = await openWorktreeActions(OTHER)
  await act(async () => action('Remove…')!.click())
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('this drops git’s record of it, and with it what was staged there: a.txt, b.txt, c.txt and 1 more. The branch draft is kept either way.')
  await act(async () => button('Remove and discard')!.click())
  expect(request).toHaveBeenCalledWith('git/worktreeRemove', { root: MAIN, path: OTHER, force: true, expect: 'reviewed' })
})

it.each(['a failed prune', 'a partial prune'] as const)('shows the next checkout’s files after %s', async outcome => {
  const stale = '/work/storefront-stale'
  const safe = '/work/storefront-safe'
  const warning = `Kept ${stale}. Search History for ${'a'.repeat(40)} and choose Create branch here…`
  let pruned = false
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') {
      const missing = { prunable: { reason: 'Folder is gone' } }
      return [
        tree(MAIN, { branch: 'main', isMain: true }),
        tree(OTHER, { branch: 'draft' }),
        tree(stale, missing),
        ...(pruned ? [] : [tree(safe, missing)]),
      ]
    }
    if (method === 'git/worktreePrune') {
      if (outcome === 'a failed prune') throw new Error(warning)
      pruned = true
      return { summary: 'Pruned 1 stale worktree record.', removed: [safe], warning }
    }
    if (method === 'git/worktreeInventory') return { changes: ['draft.txt'], ignored: [], changeCount: 1, ignoredCount: 0, stateId: 'reviewed' }
    if (method === 'git/worktreeRemove') throw new Error('The checkout changed.')
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, notice: vi.fn() } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  await act(async () => button('Prune 2 stale')!.click())
  expect(document.body.textContent).toContain(warning)
  if (pruned) expect(button('Prune 1 stale')).toBeDefined()
  const action = await openWorktreeActions(OTHER)
  await act(async () => action('Remove…')!.click())

  const question = document.querySelector('[role="alertdialog"]')!
  expect(document.body.textContent).not.toContain(warning)
  expect(question.textContent).toContain('1 uncommitted file would be deleted.')
  await act(async () => button('Remove and discard')!.click())
  expect(question.textContent).toContain('The checkout changed.')
  expect(question.textContent).toContain('1 uncommitted file would be deleted.')
})

it('asks Remove over the Worktrees dialog, and Tab stays in the question: Keep, Remove, Close (mara-31)', async () => {
  const request = vi.fn(async (method: string) => {
    if (method === 'git/worktrees') return [tree(MAIN, { branch: 'main', isMain: true, isCurrent: true }), tree(SESSION, { branch: 'harnessdesk/session-1', managed: true })]
    if (method === 'git/worktreeInventory') return { changes: [], ignored: [], changeCount: 0, ignoredCount: 0, stateId: 's1' }
    throw new Error(`unexpected ${method}`)
  })
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    notice: vi.fn(),
  } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><WorktreeDialog root={MAIN} onAdd={vi.fn()} onDone={vi.fn()} /></StoreProvider>)
  })
  const action = await openWorktreeActions(SESSION)
  await act(async () => action('Remove…')!.click())
  // Base UI places the initial focus a frame after opening.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })

  const confirm = document.querySelector<HTMLElement>('[role="alertdialog"]')!
  // The question holds the focus, not the Worktrees dialog behind it.
  expect(document.activeElement).toBe(confirm)
  expect(confirm.textContent).toContain('Remove worktree')
  expect(confirm.textContent).toContain('The folder goes, and there is nothing in it to lose.')
  const names: string[] = []
  let at: HTMLElement = document.activeElement as HTMLElement
  for (let step = 0; step < 4; step++) {
    await act(async () => { at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
    at = document.activeElement as HTMLElement
    expect(confirm.contains(at)).toBe(true)
    names.push(at.getAttribute('aria-label') ?? at.textContent?.trim() ?? '')
  }
  expect(names).toEqual(['Keep', 'Remove', 'Close', 'Keep'])

  await act(async () => button('Keep')!.click())
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(request.mock.calls.some(([method]) => method === 'git/worktreeRemove')).toBe(false)
})
