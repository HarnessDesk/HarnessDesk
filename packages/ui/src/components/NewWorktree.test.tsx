import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { NewWorktree } from './NewWorktree'
import { handOverToComposer } from '../lib/compose'

vi.mock('../lib/compose', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/compose')>()),
  handOverToComposer: vi.fn(async () => true),
}))

/**
 * The dialog behind "New worktree…".
 *
 * The two things it exists to carry are the name and the branch it starts
 * from; the button it replaced could carry neither. So the tests are about
 * exactly those two reaching the draft, about the name never promising a
 * branch git would not accept — and about the dialog making nothing on disk:
 * it points the draft, and the host cuts the worktree when the message goes.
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

const PROJECT = { path: '/repos/harness-desk', name: 'harness-desk', lastOpenedAt: 1 }

const rig = ({ here = true, armed = true, manyBranches = false }: { here?: boolean; armed?: boolean; manyBranches?: boolean } = {}) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    // Recent either way: "open" now means the folder the window is in, not
    // one the list remembers.
    workspaces: [PROJECT],
    workspace: here ? PROJECT : null,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    armWorktree: vi.fn().mockResolvedValue(armed),
    newSession: vi.fn().mockResolvedValue('agent:new'),
    openWorkspace: vi.fn().mockResolvedValue(undefined),
    listBranches: vi.fn().mockResolvedValue([
      { name: 'main', current: true, committedAt: 2 },
      { name: 'feat/docs', current: false, committedAt: 1 },
      ...(manyBranches ? [
        { name: 'feat/search', current: false, committedAt: 3 },
        { name: 'fix/dialogs', current: false, committedAt: 4 },
        { name: 'release/next', current: false, committedAt: 5 },
        { name: 'topic/preview', current: false, committedAt: 6 },
      ] : []),
    ]),
  } as unknown as AppStore
  return { store }
}

const render = async (store: AppStore, onClose: () => void = () => {}): Promise<void> => {
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <NewWorktree root="/repos/harness-desk" onClose={onClose} />
      </StoreProvider>,
    )
  })
}

const button = (text: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((entry) => entry.textContent === text)
  if (!found) throw new Error(`no button labelled ${text}`)
  return found
}

const type = async (text: string): Promise<void> => {
  const field = document.querySelector('input')
  if (!field) throw new Error('no name field')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('starts from the branch you are on unless you pick another', async () => {
  const { store } = rig()
  await render(store)
  await type('parser fix')

  await act(async () => button('Use a new worktree').click())

  expect(store.armWorktree).toHaveBeenCalledWith('/repos/harness-desk', 'parser fix', 'main', undefined)
})

it('from inside a worktree, starts from the project checkout’s branch, not the worktree’s', async () => {
  const { store } = rig()
  const worktree = { path: '/repos/worktrees/session-one', name: 'session-one', lastOpenedAt: 1, repo: { root: PROJECT.path, worktree: true } }
  Object.assign(store.getSnapshot(), {
    workspace: worktree,
    worktrees: [
      { path: PROJECT.path, branch: 'main', isMain: true, managed: false },
      { path: worktree.path, branch: 'harnessdesk/session-one', isMain: false, managed: true },
    ],
  })
  ;(store.listBranches as ReturnType<typeof vi.fn>).mockResolvedValue([
    { name: 'harnessdesk/session-one', current: true, committedAt: 3 },
    { name: 'main', current: false, committedAt: 2 },
  ])
  await act(async () => {
    root.render(<StoreProvider store={store}><NewWorktree root={worktree.path} onClose={() => {}} /></StoreProvider>)
  })
  await type('parser fix')
  await act(async () => button('Use a new worktree').click())
  expect(store.armWorktree).toHaveBeenCalledWith(worktree.path, 'parser fix', 'main', undefined)
})

it('uses the originally displayed checkout for the branch list and for submitting a changed recent', async () => {
  const { store } = rig()
  const workspace = { ...PROJECT, path: '/selected', realPath: PROJECT.path, folderIdentity: 'alpha' }
  Object.assign(store.getSnapshot(), { workspace })
  await render(store)
  expect(store.listBranches).toHaveBeenCalledWith(PROJECT.path, { path: PROJECT.path, identity: 'alpha' })
  expect(document.body.textContent).not.toContain('Switches to this folder first')
  Object.assign(store.getSnapshot(), { workspace: { ...workspace, folderIdentity: 'replacement' } })
  await type('parser fix')
  await act(async () => button('Use a new worktree').click())
  expect(store.armWorktree).toHaveBeenCalledWith(PROJECT.path, 'parser fix', 'main', { path: PROJECT.path, identity: 'alpha' })
})

it('sends the branch that was picked', async () => {
  const { store } = rig()
  await render(store)
  await type('parser fix')

  await act(async () => button('feat/docs').click())
  await act(async () => button('Use a new worktree').click())

  expect(store.armWorktree).toHaveBeenCalledWith('/repos/harness-desk', 'parser fix', 'feat/docs', undefined)
})

it('makes nothing on disk: the draft is pointed, and the host cuts it on send', async () => {
  const { store } = rig()
  const onClose = vi.fn()
  await render(store, onClose)
  await type('parser fix')

  await act(async () => button('Use a new worktree').click())

  expect(store.newSession).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalled()
})

it('stays open when the draft could not be pointed', async () => {
  // The project would not open, and the store has said why; closing would
  // throw the name and the branch away with it.
  const { store } = rig({ armed: false })
  const onClose = vi.fn()
  await render(store, onClose)
  await type('parser fix')

  await act(async () => button('Use a new worktree').click())

  expect(onClose).not.toHaveBeenCalled()
})

it('shows the branch the name will really become', async () => {
  const { store } = rig()
  await render(store)

  await type('Fix The Thing!')

  expect(document.body.textContent).toContain('harnessdesk/fix-the-thing')
})

it('names the project in a header context chip with the full path on hover', async () => {
  const { store } = rig()
  const path = '/projects/checkouts/harness-desk/parser'
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <NewWorktree root={path} onClose={() => {}} />
      </StoreProvider>,
    )
  })

  const header = document.querySelector<HTMLElement>('[data-slot="dialog-head"]')
  const chip = header?.querySelector<HTMLElement>('[data-slot="chip"]')
  expect(chip?.textContent).toBe('parser')
  expect(chip?.getAttribute('title')).toBe(path)
  expect(header?.querySelector('[data-slot="dialog-description"]')?.textContent).toBe('Switches to this folder first')
})

it('keeps the complete source path in the project chip title', async () => {
  const { store } = rig({ here: false })
  const path = '/work/checkouts/storefront'
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <NewWorktree root={path} onClose={() => {}} />
      </StoreProvider>,
    )
  })

  const header = document.querySelector<HTMLElement>('[data-slot="dialog-head"]')
  const chip = header?.querySelector<HTMLElement>('[data-slot="chip"]')
  expect(chip?.textContent).toBe('storefront')
  expect(chip?.getAttribute('title')).toBe(path)
  expect(header?.querySelector('[data-slot="dialog-description"]')?.textContent).toBe('Switches to this folder first')
})

it('uses the shared search glyph and a plain Search placeholder for branches', async () => {
  const { store } = rig({ manyBranches: true })
  await render(store)

  const search = document.querySelector<HTMLElement>('[data-slot="search"]')
  expect(search?.querySelector('svg')).not.toBeNull()
  expect(search?.querySelector<HTMLInputElement>('input[type="search"]')?.placeholder).toBe('Search branches…')
})

it('says it will switch to a project that is not the one open, before you commit', async () => {
  // Remembered in the recent list, but not the folder the window is in.
  const { store } = rig({ here: false })
  await render(store)

  expect(document.body.textContent).toContain('Switches to this folder first')
})

it('says nothing about switching when the project is the one open', async () => {
  const { store } = rig()
  await render(store)

  expect(document.body.textContent).not.toContain('switches to this folder first')
})

it('waits to be typed in before it says anything is wrong', async () => {
  const { store } = rig()
  await render(store)

  expect(button('Use a new worktree').disabled).toBe(true)
  expect(document.body.textContent).not.toContain('Give it a name.')

  await type('///')

  expect(button('Use a new worktree').disabled).toBe(true)
  expect(document.body.textContent).toContain('Give it a name.')
})

// UX round 12-15: typed straight after Use a new worktree, the first words went nowhere until the composer was
// clicked, because the keyboard went back to what had opened the dialog.
it('hands the keyboard to the draft composer once the worktree is chosen, and only then', async () => {
  const handOver = vi.mocked(handOverToComposer)
  handOver.mockClear()
  const refused = rig({ armed: false })
  await render(refused.store)
  await type('parser fix')
  await act(async () => button('Use a new worktree').click())
  expect(handOver).not.toHaveBeenCalled()

  const { store } = rig()
  const onClose = vi.fn()
  await render(store, onClose)
  await type('parser fix')
  await act(async () => button('Use a new worktree').click())
  expect(onClose).toHaveBeenCalled()
  expect(handOver).toHaveBeenCalledWith({ text: '', paneId: store.getSnapshot().layout.focused, sessionKey: null })
})
