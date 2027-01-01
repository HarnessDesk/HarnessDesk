import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, AppStore } from '../state/store'
import { groupByProject, type ProjectGroup } from '../lib/projects'
import { runtimeId, sessionId, sessionKey, type CaptureHealth, type HostMethodName, type HostParams, type SessionSummary, type WorkspaceEntry } from '@harnessdesk/protocol'
import { captureHealth } from '../preview/provenance-fixture'
import { ShellProvider } from '../panels/views'
import { SessionTree } from './SessionTree'
import { WorkspaceMenu } from './WorkspaceMenu'
import { ChevronIcon, MoveFolderIcon } from './Icons'

/**
 * A project's Move rows are the sidebar's keyboard route through its arranged
 * run: the sortable part's `move`, said out loud in the part's own words once
 * the store has answered, beside the menu rather than inside it.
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

const group = (root: string, name: string): ProjectGroup => ({ root, name, sessions: [], updatedAt: 0, folders: [root] })

/** What the host says of worktrees when it could read none of them. */
const noFacts = () => ({ clean: new Set<string>(), branched: new Set<string>(), detached: new Set<string>(), tests: new Set<string>(), changed: new Set<string>() })

/** A store that answers a move the way the real one does: the pinned run is the order. */
const mount = (pinned: string[], subject: ProjectGroup, overrides: Partial<AppSnapshot> = {}) => {
  let snapshot = { ...emptySnapshot(), home: '/home/dev', listPrefs: { ...emptySnapshot().listPrefs, pinned }, ...overrides } as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    askCommit: vi.fn(),
    readProjectSessions: vi.fn(async (project: ProjectGroup) => [...project.sessions, ...(project.hiddenSessions ?? [])]),
    readWorktreeFacts: vi.fn(async () => ({ mode: 'remove', ...noFacts() })),
    openWorkspace: vi.fn(),
    moveProject: vi.fn((root: string, to: number) => {
      const rest = snapshot.listPrefs.pinned.filter((entry) => entry !== root)
      const next = to < 0 || to > rest.length ? rest : [...rest.slice(0, to), root, ...rest.slice(to)]
      snapshot = { ...snapshot, listPrefs: { ...snapshot.listPrefs, pinned: next } }
      for (const listener of listeners) listener()
    }),
  } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <WorkspaceMenu
        group={subject}
        current={false}
        actualRoot={subject.root}
        at={{ x: 10, y: 10 }}
        onClose={() => {}}
        onNewWorktree={() => {}}
      />
    </StoreProvider>,
  ))
  return store
}

const row = (label: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent?.startsWith(label))
  if (!found) throw new Error(`no ${label} row`)
  return found
}
const moveRow = async (label: string): Promise<HTMLElement> => {
  const move = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((one) => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Move')
  if (!move) throw new Error('no Move submenu')
  act(() => move.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  return row(label)
}
const said = (): string => container.querySelector('[data-slot="sortable-announcer"]')?.textContent ?? ''

it('keeps folder actions unavailable on an unresolved recent even when an earlier Git read is cached', async () => {
  const path = '/projects/shortcut'
  const store = mount([], group(path, 'shortcut'), {
    health: { state: 'ready' },
    workspaces: [{ path, name: 'shortcut', lastOpenedAt: 1, requiresOpen: true }],
    workspaceGitFacts: new Map([[path, { branch: 'old-branch', sha: '1234567' }]]),
  })
  expect(store.refreshWorkspaceGit).not.toHaveBeenCalled()
  expect(document.querySelector('[role="menu"]')?.textContent?.match(/Open the workspace to confirm/g)).toHaveLength(1)
  for (const label of ['New session', 'New worktree…', 'Open terminal', 'Project settings']) {
    expect(row(label).getAttribute('aria-disabled')).toBe('true')
  }
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('History')
  expect(row('Copy path').getAttribute('aria-disabled')).not.toBe('true')
  await act(async () => row('Open workspace').click())
  expect(store.openWorkspace).toHaveBeenCalledExactlyOnceWith(path, { chosen: true })
})

describe('Open workspace on a recent project', () => {
  const main = '/projects/alpha'
  const ui = main + '/packages/ui'
  const otherPackage = main + '/packages/core'
  const checkout = '/checkouts/alpha-fix'
  const recent = (path: string, realPath?: string, root = main, checkoutRoot = root): WorkspaceEntry => ({
    path, realPath, name: 'workspace', lastOpenedAt: 1, checkoutRoot,
    repo: { root, worktree: checkoutRoot !== root, origin: 'example.com/demo/alpha' },
  })
  const linked = recent('/shortcut/packages/ui', ui)
  const direct = recent(otherPackage, otherPackage)
  const tree = recent('/shortcut/fix', checkout, main, checkout)
  const clone = recent('/clones/alpha', '/clones/alpha', '/clones/alpha')
  const legacy = recent('/old-shortcut/ui')

  it.each([
    { scenario: 'a package reached through a link', workspaces: [clone, linked], target: ui },
    { scenario: 'a directly opened package', workspaces: [direct], target: otherPackage },
    { scenario: 'two spellings of one package', workspaces: [linked, recent(ui, ui)], target: ui },
    { scenario: 'a single explicitly opened worktree', workspaces: [tree], target: checkout },
    { scenario: 'different packages on the same row', workspaces: [linked, direct], target: main },
    { scenario: 'the same packages in reverse order', workspaces: [direct, linked], target: main },
    { scenario: 'a package and a worktree', workspaces: [linked, tree], target: main },
    { scenario: 'a folder saved without a resolved path', workspaces: [legacy], target: main },
    { scenario: 'a package and an unresolved older entry', workspaces: [linked, legacy], target: main },
    { scenario: 'only another clone of the same origin', workspaces: [clone], target: main },
  ])('opens the expected folder for $scenario', async ({ workspaces, target }) => {
    const store = mount([], group(main, 'alpha'), { workspaces })
    await act(async () => row('Open workspace').click())
    expect(store.openWorkspace).toHaveBeenCalledExactlyOnceWith(target, { chosen: true })
  })
})

it('announces a move up as a place in the arranged run', async () => {
  const store = mount(['/a', '/b', '/c'], group('/b', 'billing'))
  const up = await moveRow('Move up')
  act(() => up.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(store.moveProject).toHaveBeenCalledWith('/b', 0)
  expect(said()).toBe('Moved billing to position 1 of 3')
  // The sentence is not a menu item: it sits beside the menu.
  expect(document.querySelector('[role="menu"] [data-slot="sortable-announcer"]')).toBeNull()
})

it('moves the last project back into automatic order from the Move flyout', async () => {
  const store = mount(['/a', '/b'], group('/b', 'billing'))
  const back = await moveRow('Restore automatic order')
  act(() => back.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(store.moveProject).toHaveBeenCalledWith('/b', -1)
  expect(said()).toBe('billing is back in automatic order')
})

it('says nothing when the store has not moved anything', async () => {
  const snapshot = { ...emptySnapshot(), listPrefs: { ...emptySnapshot().listPrefs, pinned: ['/a', '/b'] } } as AppSnapshot
  const store = { subscribe: () => () => {}, refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot, moveProject: vi.fn() } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <WorkspaceMenu
        group={group('/b', 'billing')}
        current={false}
        actualRoot="/b"
        at={{ x: 10, y: 10 }}
        onClose={() => {}}
        onNewWorktree={() => {}}
      />
    </StoreProvider>,
  ))
  const up = await moveRow('Move up')
  act(() => up.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(store.moveProject).toHaveBeenCalledWith('/b', 0)
  expect(said()).toBe('')
})

it('groups project choices by task and puts movement in the Move flyout', async () => {
  const project = {
    ...group('/home/dev/work/project', 'project'),
    sessions: [{ id: 's', runtime: 'agent', title: 'Conversation', status: { type: 'notLoaded' }, git: { branch: 'main' } } as unknown as SessionSummary],
  }
  mount(['/a', '/home/dev/work/project', '/other'], project)
  const menu = document.querySelector('[role="menu"]')!
  const labels = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.querySelector('[data-menu-label]')?.textContent?.trim())
  expect(labels).toEqual([
    'New session', 'New worktree…',
    'Open workspace', 'Open terminal', 'History', 'Copy path', 'Project settings',
    'Unpin', 'Move',
    'Archive conversations…', 'Remove project…',
  ])
  expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(3)
  const move = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === 'Move')!
  act(() => move.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  const allLabels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.querySelector('[data-menu-label]')?.textContent?.trim())
  expect(allLabels).toContain('Move up')
  expect(allLabels).toContain('Move down')
  expect(allLabels).toContain('Restore automatic order')
})

it('uses a move glyph before the Move flyout chevron', () => {
  mount(['/a', '/home/dev/work/project', '/other'], group('/home/dev/work/project', 'project'))
  const move = row('Move')
  const leading = move.querySelector('[data-menu-icon] svg')!
  const trailing = move.querySelector('[data-menu-trailing] svg')!
  expect(leading.outerHTML).toBe(renderToStaticMarkup(<MoveFolderIcon size={14} />))
  expect(trailing.outerHTML).toBe(renderToStaticMarkup(<ChevronIcon size={16} />))
  expect(leading.innerHTML).not.toBe(trailing.innerHTML)
})

it('keeps the first project Move up refusal reason in the flyout', async () => {
  const project = group('/first', 'first')
  mount(['/first', '/second'], project)
  const menu = document.querySelector('[role="menu"]')!
  const move = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((item) => item.querySelector('[data-menu-label]')?.textContent?.trim() === 'Move')!
  act(() => move.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  const up = row('Move up')
  expect(up.getAttribute('aria-disabled')).toBe('true')
  expect(up.getAttribute('title')).toBe('Already first.')
})

it('shows a one-line path hint, exposes its full value as a title, and copies the absolute path', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const absolute = '/preview/projects/storefront/packages/a-very-long-checkout-directory'
  mount([], group(absolute, 'project'))
  const path = row('Copy path')
  expect(path.getAttribute('title')).toBe(absolute)
  const shown = path.querySelector<HTMLElement>('[data-menu-hint] [data-slot="middle-truncate"]')
  expect(shown?.querySelector('.sr-only')?.textContent).toBe(absolute)
  expect([...shown!.querySelectorAll<HTMLElement>('[data-part]')].map(part => part.textContent).join('')).toBe(absolute)
  expect(shown?.className).toContain('whitespace-nowrap')
  act(() => path.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(writeText).toHaveBeenCalledWith(absolute)
})

describe('Copy path from a project’s row in the sidebar', () => {
  const main = '/projects/alpha'
  const checkout = '/checkouts/alpha-fix'
  const moved = '/moved/alpha'
  const link = '/shortcut/alpha'
  const entry = (path: string, realPath: string, root: string): WorkspaceEntry =>
    ({ path, realPath, checkoutRoot: realPath, repo: { root, worktree: realPath !== root }, name: 'alpha', lastOpenedAt: 1 })
  const chat = (id: string, cwd: string, root = cwd): SessionSummary => ({ id: sessionId(id), runtime: runtimeId('agent'), title: id,
    preview: null, cwd, git: null, repo: { root, worktree: cwd !== root }, status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1,
    archived: false }) as unknown as SessionSummary

  /** The project's one row in the sidebar, its menu opened, over a disk where `gone` answers as given. */
  const openProjectMenu = async (opened: WorkspaceEntry, history: SessionSummary[], gone: string | null,
    answer: { state: 'missing' | 'unreachable'; found: string | null } = { state: 'missing', found: moved }) => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const store = new AppStore('ws://localhost:0/')
    Object.assign(store.getSnapshot(), { ...emptySnapshot(), status: 'open', workspace: opened, workspaces: [opened], history })
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
      if (method !== 'workspace/locate') return method.endsWith('/list') ? [] : null
      return (params as HostParams<'workspace/locate'>).paths.map((path) => path === gone
        ? { path, message: 'alpha has moved.', ...answer }
        : { path, state: 'present' })
    }) as never)
    await act(async () => root.render(
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <SessionTree now={2} />
        </ShellProvider>
      </StoreProvider>,
    ))
    const heads = [...container.querySelectorAll<HTMLElement>('[draggable="true"]')]
    expect(heads).toHaveLength(1)
    act(() => heads[0]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
    // The host says where a folder is now a few turns after it is asked.
    for (let turn = 0; turn < 4; turn += 1) await act(async () => {})
    return { path: row('Copy path'), writeText }
  }

  it.each([
    { scenario: 'a chat’s worktree is open', opened: entry(checkout, checkout, main),
      history: [chat('main', main), chat('fix', checkout, main)], gone: null, folder: main },
    { scenario: 'the project was opened again through a link', opened: entry(link, moved, moved),
      history: [chat('before', link)], gone: null, folder: moved },
    { scenario: 'the project’s folder moved', opened: entry(main, main, main),
      history: [chat('main', main)], gone: main, folder: moved },
    { scenario: 'the project moved while a chat’s worktree is open', opened: entry(checkout, checkout, main),
      history: [chat('main', main), chat('fix', checkout, main)], gone: main, folder: moved },
  ])('shows and copies a folder that exists when $scenario', async ({ opened, history, gone, folder }) => {
    const { path, writeText } = await openProjectMenu(opened, history, gone)
    expect(path.getAttribute('title')).toBe(folder)
    expect(path.querySelector('[data-menu-hint] [data-slot="middle-truncate"] .sr-only')?.textContent).toBe(folder)
    act(() => path.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(folder)
  })

  it.each([
    { scenario: 'gone', state: 'missing' as const, opened: entry(main, main, main), history: [chat('main', main)] },
    { scenario: 'gone while a chat’s worktree is open', state: 'missing' as const, opened: entry(checkout, checkout, main),
      history: [chat('main', main), chat('fix', checkout, main)] },
    { scenario: 'not this account’s to enter', state: 'unreachable' as const, opened: entry(main, main, main),
      history: [chat('main', main)] },
  ])('offers no path when the project’s folder is $scenario and nowhere else is known', async ({ state, opened, history }) => {
    const { path, writeText } = await openProjectMenu(opened, history, main, { state, found: null })
    expect(path.hasAttribute('disabled') || path.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(path.textContent).toBe('Copy path')
    expect(path.getAttribute('title')).toBeNull()
    act(() => path.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(writeText).not.toHaveBeenCalled()
  })
})

/**
 * Capture's state is a fact about the project, said in the project's menu —
 * not on its row, which says which project it is. One item, naming the state
 * and offering the control the project's own page already has: retry while
 * capture is on, turn it on while it is off. Healthy says nothing.
 */
const PROJECT = '/home/dev/work/widgets'
const mountCapture = (subject: ProjectGroup, health: readonly CaptureHealth[]) => {
  const snapshot = { ...emptySnapshot(), home: '/home/dev', captureHealth: new Map(health.map((one) => [one.project, one])) } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    retryCapture: vi.fn(async () => captureHealth()),
    setCapture: vi.fn(async () => captureHealth()),
  } as unknown as AppStore
  act(() => root.render(
    <StoreProvider store={store}>
      <WorkspaceMenu group={subject} current={false} actualRoot={subject.root} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
    </StoreProvider>,
  ))
  return store
}
const captureItems = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter((item) => item.textContent?.startsWith('Capture'))

it('says a stopped capture in the menu and offers to retry it', () => {
  const store = mountCapture(group(PROJECT, 'widgets'), [
    captureHealth({ project: PROJECT, state: 'stopped', reason: 'Repository metadata is refused.', nextStep: 'Use a supported checkout.' }),
  ])
  const [item, ...more] = captureItems()
  expect(more).toHaveLength(0)
  expect(item?.querySelector('[data-menu-label]')?.textContent).toBe('Capture stopped')
  expect(item?.querySelector('[data-menu-trailing]')?.textContent).toBe('Retry')
  // The reason is on hover, in the host's own words; a menu row does not carry a sentence it did not earn.
  expect(item?.getAttribute('title')).toBe('Repository metadata is refused. Use a supported checkout.')
  expect(item?.querySelector('[data-menu-hint]')).toBeNull()
  act(() => item!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(store.retryCapture).toHaveBeenCalledWith(PROJECT)
  expect(store.setCapture).not.toHaveBeenCalled()
})

it('offers to turn capture on when it was turned off', () => {
  const store = mountCapture(group(PROJECT, 'widgets'), [
    captureHealth({ project: PROJECT, enabled: false, state: 'stopped', reason: 'Capture is off on this machine.', nextStep: 'Turn capture on.' }),
  ])
  const item = captureItems()[0]
  expect(item?.querySelector('[data-menu-label]')?.textContent).toBe('Capture stopped')
  expect(item?.querySelector('[data-menu-trailing]')?.textContent).toBe('Turn on')
  act(() => item!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(store.setCapture).toHaveBeenCalledWith(PROJECT, true)
  expect(store.retryCapture).not.toHaveBeenCalled()
})

it('says a degraded capture too, and nothing at all for a healthy one or one it knows nothing of', () => {
  mountCapture(group(PROJECT, 'widgets'), [captureHealth({ project: PROJECT, state: 'degraded', reason: 'Watching failed; polling continues.', nextStep: 'Retry capture.' })])
  expect(captureItems()[0]?.querySelector('[data-menu-label]')?.textContent).toBe('Capture degraded')
  mountCapture(group(PROJECT, 'widgets'), [captureHealth({ project: PROJECT })])
  expect(captureItems()).toHaveLength(0)
  mountCapture(group(PROJECT, 'widgets'), [])
  expect(captureItems()).toHaveLength(0)
})

it('reads the project’s own capture, wherever it is homed, and not a clone’s', () => {
  const clone = '/home/dev/work/widgets-team-plan-pr18'
  const subject: ProjectGroup = { ...group(`${PROJECT}/packages/ui`, 'ui'), folders: [`${PROJECT}/packages/ui`, PROJECT, clone] }
  // The repository the home folder lives in is stopped: the project says so.
  mountCapture(subject, [captureHealth({ project: PROJECT, state: 'stopped' })])
  expect(captureItems()).toHaveLength(1)
  // A clone's capture is a different repository's; it is not the project's.
  mountCapture(subject, [captureHealth({ project: clone, state: 'stopped' }), captureHealth({ project: PROJECT })])
  expect(captureItems()).toHaveLength(0)
})


it('distinguishes resetting order from moving a project down', async () => {
  mount(['/a', '/b', '/c'], group('/b', 'billing'))
  const back = await moveRow('Restore automatic order')
  expect(back.querySelector('[data-menu-label]')?.textContent).toBe('Restore automatic order')
  expect(row('Move down').querySelector('[data-menu-label]')?.textContent).toBe('Move down')
  expect(back.querySelector('[data-menu-icon]')).not.toBeNull()
  expect(row('Move down').querySelector('[data-menu-icon]')).not.toBeNull()
})


it.each([true, false])('keeps New worktree visible for a saved repository without sessions (current: %s)', async current => {
  const project = group('/saved', 'saved')
  const onNewWorktree = vi.fn()
  const entry = { path: '/saved', name: 'saved', lastOpenedAt: 1, repo: { root: '/saved', worktree: false } }
  const snapshot = { ...emptySnapshot(), health: { state: 'ready' }, workspace: current ? entry : null, workspaces: [entry] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, refreshWorkspaceGit: async () => {} } as unknown as AppStore
  await act(() => root.render(<StoreProvider store={store}><WorkspaceMenu group={project} current={current}
    actualRoot="/saved" at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={onNewWorktree} /></StoreProvider>))
  await act(() => row('New worktree…').click())
  expect(onNewWorktree).toHaveBeenCalledWith('/saved')
})

it('keeps New worktree visible with a reason for a non-repository folder', () => {
  mount([], group('/notes', 'notes'))
  expect(row('New worktree…').getAttribute('aria-disabled')).toBe('true')
  expect(row('New worktree…').textContent).toContain('Requires a Git repository.')
})

it('offers Commit for an open project before its first revision', () => {
  const path = '/work/storefront'
  const store = mount([], group(path, 'storefront'), {
    workspaces: [{ path, name: 'storefront', lastOpenedAt: 1, git: { branch: 'main', sha: null } }],
  })
  expect(document.body.textContent).toContain('Make a first commit to work in a worktree')
  const commit = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Commit')!
  act(() => commit.click())
  expect(store.askCommit).toHaveBeenCalledWith(path)
})

it('archives the sessions its question named, though they leave the list one by one meanwhile', async () => {
  const rows = ['one', 'two'].map((id, index) => ({ id, runtime: 'agent', cwd: '/projects/alpha', updatedAt: index, status: { type: 'notLoaded' },
    ...(id === 'one' ? { worktree: { path: '/w/one', branch: 'one', state: 'present' } } : {}) }) as unknown as SessionSummary)
  const show = (sessions: SessionSummary[]) => {
    act(() => root.render(<StoreProvider store={store}><WorkspaceMenu group={{ ...group('/projects/alpha', 'alpha'), sessions }} current={false}
      actualRoot="/projects/alpha" at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} /></StoreProvider>))
  }
  const store = mount([], group('/projects/alpha', 'alpha'))
  let finish = (): void => {}
  store.archiveSessions = vi.fn(() => new Promise<boolean>((resolve) => { finish = () => resolve(true) }))
  show(rows)
  await act(async () => row('Archive conversations…').click())
  const question = (): string => document.querySelector('[aria-label="Archive conversations"]')?.textContent ?? ''
  expect(question()).toContain('Archive 2 conversations?')
  expect(question()).toContain('They move to Archive. 1 worktree goes, unless it has uncommitted work or files that are only there. Its branch stays, with any commits not merged.')
  await act(async () => [...document.querySelectorAll<HTMLElement>('[aria-label="Archive conversations"] button')].find((one) => one.textContent === 'Archive')!.click())
  show([])
  expect(question()).toContain('Archive 2 conversations?')
  expect(store.archiveSessions).toHaveBeenCalledExactlyOnceWith(rows, expect.any(Function))
  await act(async () => finish())
})

const NO_EXCEPT = 'uncommitted work or files that are only there'
it.each([
  ['nothing looked at yet', 'remove', [], [], `3 worktrees go, except any with ${NO_EXCEPT}. Branches stay, with any commits not merged.`],
  ['all clean', 'remove', ['a', 'b', 'c'], [], '3 worktrees go, unless edited since their last turn or holding files that are only there. Branches stay, with any commits not merged.'],
  ['some clean', 'remove', ['a', 'b'], [], 'Of 3 worktrees, 2 go unless edited since their last turn or holding files that are only there, and 1 goes unless it has uncommitted work or such files. Branches stay, with any commits not merged.'],
  ['one on no branch', 'remove', [], ['c'], `Of 3 worktrees, 2 go unless they have ${NO_EXCEPT}, and 1 stays, on no branch. Branches stay, with any commits not merged.`],
  ['all on no branch', 'remove', ['a', 'b', 'c'], ['a', 'b', 'c'], 'All 3 worktrees stay: they are on no branch.'],
  ['merged branches too', 'removeAndDeleteMerged', ['a', 'b', 'c'], [], '3 worktrees go, unless edited since their last turn or holding files that are only there. Only merged branches are deleted.'],
  ['kept by Settings', 'keep', [], ['a'], 'All 3 worktrees stay, as Settings › Archive says.'],
] as const)('says how many worktrees go and stay: %s', async (_name, mode, clean, detached, said) => {
  const rows = ['a', 'b', 'c'].map((id, index) => ({ id, runtime: 'agent', cwd: `/w/${id}`, updatedAt: index, status: { type: 'notLoaded' },
    worktree: { path: `/w/${id}`, branch: id, state: 'present' } }) as unknown as SessionSummary)
  const store = mount([], { ...group('/projects/alpha', 'alpha'), sessions: rows })
  const paths = (ids: readonly string[]) => new Set(ids.map(id => `/w/${id}`))
  store.readWorktreeFacts = vi.fn(async () => ({ mode, ...noFacts(), clean: paths(clean), detached: paths(detached) }))
  await act(async () => row('Archive conversations…').click())
  expect(document.querySelector('[aria-label="Archive conversations"]')?.textContent).toContain(`They move to Archive. ${said}`)
})

it('names no branch of a single worktree that is on none', async () => {
  const one = { id: 'a', runtime: 'agent', cwd: '/w/a', updatedAt: 1, status: { type: 'notLoaded' }, worktree: { path: '/w/a', branch: null, state: 'present' } } as unknown as SessionSummary
  mount([], { ...group('/projects/alpha', 'alpha'), sessions: [one] })
  await act(async () => row('Archive conversations…').click())
  const said = document.querySelector('[aria-label="Archive conversations"]')?.textContent
  expect(said).toContain('It moves to Archive. Its worktree goes, unless it has uncommitted work or files that are only there.')
  expect(said).not.toContain('Its branch')
})

const noBranch = 'uncommitted work or files that are only there'
it.each([
  // The saved branch, what the host says now, and the sentence.
  ['a Test checkout goes, and no branch is named', null, { tests: true }, `Its worktree goes, unless it has ${noBranch}.`],
  ['a branch checked out since wins over the saved none', null, { branched: true }, `Its worktree goes, unless it has ${noBranch}. Its branch stays, with any commits not merged.`],
  ['on no branch since, whatever was saved', 'topic', { detached: true }, 'Its worktree stays: it is on no branch.'],
  ['a Test checkout that has changed stays', null, { changed: true }, 'Its worktree stays: its Test checkout has changed.'],
  ['nothing could be read: it is not said to stay', null, {}, `Its worktree goes, unless it has ${noBranch}.`],
] as const)('goes by where a worktree stands now: %s', async (_name, branch, now, said) => {
  const one = { id: 'a', runtime: 'agent', cwd: '/w/a', updatedAt: 1, status: { type: 'notLoaded' }, worktree: { path: '/w/a', branch, state: 'present' } } as unknown as SessionSummary
  const store = mount([], { ...group('/projects/alpha', 'alpha'), sessions: [one] })
  const facts = noFacts()
  for (const list of Object.keys(now) as (keyof typeof facts)[]) facts[list].add('/w/a')
  store.readWorktreeFacts = vi.fn(async () => ({ mode: 'remove' as const, ...facts }))
  await act(async () => row('Archive conversations…').click())
  expect(document.querySelector('[aria-label="Archive conversations"]')?.textContent).toBe(`Archive 1 conversation?It moves to Archive. ${said}CancelArchive`)
})

it('counts a worktree a staying conversation works in as staying, and one known done as going', async () => {
  const at = (id: string, path: string, more: object = {}) => ({ id, runtime: 'agent', cwd: path, updatedAt: 1, status: { type: 'notLoaded' },
    worktree: { path, branch: id, state: 'present', ...more } }) as unknown as SessionSummary
  const busy = { ...at('busy', '/w/shared'), status: { type: 'active' } } as unknown as SessionSummary
  mount([], { ...group('/projects/alpha', 'alpha'), sessions: [at('loose', '/w/shared'), at('done', '/w/done', { done: true }), busy] })
  await act(async () => row('Archive conversations…').click())
  expect(document.querySelector('[aria-label="Archive conversations"]')?.textContent)
    .toContain('Of 2 worktrees, 1 goes unless edited since its last turn or holding files that are only there, and 1 stays for a conversation that stays.')
})

it('says how many of the sessions it would archive are pinned', async () => {
  const sessions = ['one', 'two', 'three'].map((id, index) => ({ id, runtime: 'agent', cwd: '/projects/alpha', updatedAt: index, status: { type: 'notLoaded' } }) as unknown as SessionSummary)
  const store = mount([], group('/projects/alpha', 'alpha'))
  const ask = async (pinnedSessions: readonly string[]): Promise<string> => {
    Object.assign(store.getSnapshot(), { listPrefs: { ...store.getSnapshot().listPrefs, pinnedSessions } })
    act(() => root.render(<StoreProvider store={store}><WorkspaceMenu key={pinnedSessions.length} group={{ ...group('/projects/alpha', 'alpha'), sessions }} current={false}
      actualRoot="/projects/alpha" at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} /></StoreProvider>))
    await act(async () => row('Archive conversations…').click())
    return document.querySelector('[aria-label="Archive conversations"]')?.textContent ?? ''
  }
  const pin = (id: string) => sessionKey(runtimeId('agent'), sessionId(id))
  expect(await ask([])).not.toContain('pinned')
  expect(await ask([pin('one')])).toContain('They move to Archive. 1 of them is pinned.')
  expect(await ask([pin('one'), pin('three')])).toContain('2 of them are pinned.')
})

it('leaves a Team’s conversations and one that is working out of archiving a project, and says so', async () => {
  const rows = ['loose', 'seat', 'busy'].map((id, index) => ({ id, runtime: 'agent', cwd: '/projects/alpha', updatedAt: index,
    status: { type: id === 'busy' ? 'active' : 'notLoaded' } }) as unknown as SessionSummary)
  const team = { id: 'g', name: 'Fix the retry', members: [sessionKey(runtimeId('agent'), sessionId('seat'))] }
  const at = (state: string) => ({ teams: new Map([['g', team]]), goals: new Map([['g', { goal: { id: 'g', state, sentence: 'Fix the retry' }, seats: [] }]]) }) as unknown as Partial<AppSnapshot>
  const store = mount([], { ...group('/projects/alpha', 'alpha'), sessions: rows }, at('open'))
  store.archiveSessions = vi.fn(async () => true)
  await act(async () => row('Remove project').click())
  const removal = document.querySelector('[aria-label="Remove project"]')!
  expect(removal.textContent).toContain('2 in a Team or still working stay.')
  expect([...removal.querySelectorAll('button')].find(one => one.textContent === 'Remove')!.disabled).toBe(true)
  act(() => [...removal.querySelectorAll('button')].find(one => one.textContent === 'Cancel')!.click())
  await act(async () => row('Archive conversations…').click())
  expect(document.querySelector('[aria-label="Archive conversations"]')?.textContent).toContain('It moves to Archive. 2 in a Team or still working stay.')
  await act(async () => [...document.querySelectorAll<HTMLElement>('[aria-label="Archive conversations"] button')].find((one) => one.textContent === 'Archive')!.click())
  expect(store.archiveSessions).toHaveBeenCalledExactlyOnceWith([rows[0]], expect.any(Function))
})

it('removes no project while one of its conversations began to work after the question', async () => {
  const one = { id: 'one', runtime: 'agent', cwd: '/projects/alpha', updatedAt: 1, status: { type: 'notLoaded' } } as unknown as SessionSummary
  const show = (sessions: SessionSummary[]) => act(() => root.render(<StoreProvider store={store}><WorkspaceMenu group={{ ...group('/projects/alpha', 'alpha'), sessions }} current={false}
    actualRoot="/projects/alpha" at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} /></StoreProvider>))
  const store = mount([], group('/projects/alpha', 'alpha'))
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((found) => found.textContent === name)!
  show([one])
  await act(async () => row('Remove project').click())
  expect(button('Remove').disabled).toBe(false)
  Object.assign(store.getSnapshot(), {
    sessions: new Map([[sessionKey(one.runtime, one.id), { ...one, status: { type: 'active' }, turns: [] }]]),
  })
  show([one])
  expect(button('Remove').disabled).toBe(true)
})

it('archives what a wrapped Team left behind', async () => {
  const seat = { id: 'seat', runtime: 'agent', cwd: '/projects/alpha', updatedAt: 1, status: { type: 'notLoaded' } } as unknown as SessionSummary
  mount([], { ...group('/projects/alpha', 'alpha'), sessions: [seat] }, {
    teams: new Map([['g', { id: 'g', name: 'Done', members: [sessionKey(runtimeId('agent'), sessionId('seat'))] }]]),
    goals: new Map([['g', { goal: { id: 'g', state: 'wrapped', sentence: 'Done' }, seats: [] }]]),
  } as unknown as Partial<AppSnapshot>)
  await act(async () => row('Archive conversations…').click())
  expect(document.querySelector('[aria-label="Archive conversations"]')?.textContent).toContain('Archive 1 conversation?')
})

it('says what removing a project does with its files, and nothing of worktrees when it has none', async () => {
  mount([], group('/projects/alpha', 'alpha'))
  await act(async () => row('Remove project').click())
  expect(document.querySelector('[aria-label="Remove project"]')?.textContent).toContain('The folder leaves this list. Its files stay.')
  expect(document.body.textContent).not.toContain('worktrees')
  expect(document.body.textContent).not.toContain('Approvals')
})

it('says that removing a project forgets its Approvals choice, where it has one', async () => {
  const saved = { path: '/projects/alpha', name: 'alpha', lastOpenedAt: 1 } as AppSnapshot['workspaces'][number]
  mount([], group('/projects/alpha', 'alpha'), { workspaces: [saved], approvalsAllowFolders: new Set(['/projects/alpha']) })
  await act(async () => row('Remove project').click())
  expect(document.querySelector('[aria-label="Remove project"]')?.textContent).toContain('The folder leaves this list. Its files stay. Its Approvals choice goes too.')
})

it.each([
  { action: 'Archive', partial: false },
  { action: 'Remove', partial: false },
  { action: 'Remove', partial: true },
] as const)('$action covers a second page of project sessions (partial failure: $partial)', async ({ action, partial }) => {
  const project = '/projects/alpha'
  const rows: SessionSummary[] = Array.from({ length: 53 }, (_, index) => ({
    id: sessionId(`session-${index}`), runtime: runtimeId(index < 50 ? 'agent' : 'other-agent'),
    cwd: index === 50 ? '/checkouts/alpha-fix' : project, title: `Session ${index}`,
    repo: { root: project, worktree: index === 50 },
    preview: null, createdAt: 1, updatedAt: 100 - index, status: { type: 'notLoaded' },
  }))
  const unrelated = { ...rows[0]!, id: sessionId('elsewhere'), cwd: '/projects/other', repo: null }
  const workspace = { path: project, name: 'alpha', lastOpenedAt: 1 }
  const store = new AppStore('ws://localhost:0/')
  const failed = rows[51]!
  let forgotten = false
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
    if (method === 'session/index') return params.cursor
      ? { data: [...rows.slice(50), unrelated], nextCursor: null }
      : { data: rows.slice(0, 50), nextCursor: 'next' }
    if (method === 'workspace/forget') forgotten = true
    if (method === 'workspace/recent') return forgotten ? [] : [workspace]
    if (method === 'session/archive' && partial && params.sessionId === failed.id && params.archived) throw new Error('Fixture archive failed')
    return undefined
  }) as never)
  await store.loadWorkspaces()
  await store.loadHistory()
  expect(store.getSnapshot().history).toHaveLength(50)
  await act(() => root.render(<StoreProvider store={store}>
    <WorkspaceMenu group={{ ...group(project, 'alpha'), sessions: [...store.getSnapshot().history] }} current={false}
      actualRoot={project} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
  </StoreProvider>))
  await act(async () => row(action).click())
  const question = document.querySelector('[aria-label="Archive conversations"], [aria-label="Remove project"]')!
  expect(question.textContent).toContain('53 conversations')
  await act(async () => [...question.querySelectorAll('button')].find(one => one.textContent === action)!.click())
  const requests = (archived: boolean) => request.mock.calls
    .filter(([method]) => method === 'session/archive')
    .map(([, params]) => params as HostParams<'session/archive'>)
    .filter(params => params.archived === archived)
    .map(({ runtime, sessionId }) => sessionKey(runtime, sessionId)).sort()
  const keys = (sessions: SessionSummary[]) => sessions.map(one => sessionKey(one.runtime, one.id)).sort()
  expect(requests(true)).toEqual(keys(rows))
  expect(request.mock.calls.filter(([method]) => method === 'workspace/forget')).toEqual(action === 'Remove' && !partial
    ? [['workspace/forget', { path: project }]] : [])
  expect(store.getSnapshot().workspace?.path ?? null).toBe(action === 'Remove' && !partial ? null : project)
  const notice = store.getSnapshot().notices.find(one => one.action?.label === 'Undo')!
  expect(notice.message).toBe(partial ? 'Archived 52 conversations. 1 could not be archived.' : 'Archived 53 conversations.')
  await act(async () => notice.action!.run())
  expect(requests(false)).toEqual(keys(partial ? rows.filter(one => one !== failed) : rows))
})

it('keeps a failed or pending count out of the question and lets the person retry', async () => {
  const store = mount([], group('/projects/alpha', 'alpha'))
  const read = vi.mocked(store.readProjectSessions)
  let fail!: (reason: Error) => void
  read.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  act(() => row('Archive conversations…').click())
  const question = document.querySelector('[aria-label="Archive conversations"]')!
  const button = (label: string) => [...question.querySelectorAll('button')].find(one => one.textContent === label)!
  expect(question.textContent).toContain('Counting project conversations…')
  expect(question.textContent).not.toContain('Archive 0 conversations?')
  expect(button('Archive').disabled).toBe(true)
  await act(async () => fail(new Error('Fixture index read failed')))
  expect(question.textContent).toContain('The project’s conversations could not be counted.')
  await act(async () => button('Retry').click())
  expect(question.textContent).toContain('No conversations are available to archive.')
  expect(button('Archive').disabled).toBe(true)
})

const reviewProject = '/projects/alpha'
const reviewRow = (id: string, fields: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sessionId(id), runtime: runtimeId('agent'), cwd: reviewProject, title: id,
  status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, ...fields,
})
const reviewMenu = (shown: SessionSummary[], read: (cursor?: string) => unknown) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: HostParams<'session/index'>) =>
    method === 'session/index' ? read(params.cursor) : null) as never)
  act(() => root.render(<StoreProvider store={store}>
    <WorkspaceMenu group={{ ...group(reviewProject, 'alpha'), sessions: shown }} current={false}
      actualRoot={reviewProject} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
  </StoreProvider>))
  return request
}
const archiveQuestion = () => document.querySelector('[aria-label="Archive conversations"]')!
const questionButton = (label: string, question = archiveQuestion()) =>
  [...question.querySelectorAll('button')].find(one => one.textContent === label)!

it('counts a switched conversation once as staying and archives only the ordinary session', async () => {
  const original = reviewRow('original')
  const newest = reviewRow('newest', { runtime: runtimeId('other-agent') })
  const conversation = { conversationId: 'switched', segments: [original, newest].map(({ runtime, id }) => ({ runtime, sessionId: id })) }
  const loose = reviewRow('loose')
  const request = reviewMenu([{ ...original, conversation }, loose], cursor => cursor
    ? { data: [{ ...newest, conversation }], nextCursor: null }
    : { data: [{ ...original, conversation }, loose], nextCursor: 'next' })
  await act(async () => row('Remove project…').click())
  const removal = document.querySelector('[aria-label="Remove project"]')!
  expect(removal.textContent).toContain('Files stay. 1 conversation moves to Archive. 1 conversation that changed agents stays, under Other projects.')
  expect(questionButton('Remove', removal).disabled).toBe(false)
  act(() => questionButton('Cancel', removal).click())
  await act(async () => row('Archive conversations…').click())
  expect(archiveQuestion().textContent).toContain('Archive 1 conversation?')
  expect(archiveQuestion().textContent).toContain('1 conversation that changed agents stays.')
  await act(async () => questionButton('Archive').click())
  expect(request.mock.calls.filter(([method]) => method === 'session/archive'))
    .toEqual([['session/archive', { sessionId: loose.id, runtime: loose.runtime, archived: true }]])
})

it('includes a search result already under the project even when it is absent from the desk index', async () => {
  const indexed = reviewRow('indexed')
  const found = reviewRow('search-result', { cwd: '/checkouts/alpha-search', repo: { root: reviewProject, worktree: true } })
  const request = reviewMenu([indexed, found], () => ({ data: [indexed], nextCursor: null }))
  await act(async () => row('Archive conversations…').click())
  expect(archiveQuestion().textContent).toContain('Archive 2 conversations?')
  await act(async () => questionButton('Archive').click())
  expect(request.mock.calls.filter(([method]) => method === 'session/archive').map(([, params]) => (params as HostParams<'session/archive'>).sessionId))
    .toEqual([indexed.id, found.id])
})

it('confirms without waiting for an unmeasured folder in another project', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    const indexed = reviewRow('indexed')
    const elsewhere = { ...reviewRow('elsewhere', { cwd: reviewProject + '-remote/nested' }), folderPending: true }
    const request = reviewMenu([indexed], cursor => cursor
      ? { data: [indexed] }
      : { data: [elsewhere], nextCursor: 'next' })
    await act(async () => row('Archive conversations…').click())
    expect(archiveQuestion().textContent).toContain('Archive 1 conversation?')
    await act(async () => questionButton('Archive').click())
    expect(request.mock.calls.filter(([method]) => method === 'session/archive'))
      .toEqual([['session/archive', { sessionId: indexed.id, runtime: indexed.runtime, archived: true }]])
  } finally { vi.useRealTimers() }
})

it.each([true, false])('waits for subfolder metadata before counting (settles: %s)', async settles => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    const indexed = reviewRow('indexed')
    const nested = reviewRow('nested', { cwd: reviewProject + '/nested' })
    let pending = true
    const request = reviewMenu([indexed], cursor => cursor
      ? { data: [pending ? { ...nested, folderPending: true } : { ...nested, repo: { root: reviewProject, worktree: false } }] }
      : { data: [indexed], nextCursor: 'next' })
    await act(async () => row('Archive conversations…').click())
    expect(archiveQuestion().textContent).toContain('Counting project conversations…')
    expect(questionButton('Archive').disabled).toBe(true)
    pending = !settles
    if (!settles) {
      await act(async () => vi.advanceTimersByTimeAsync(1_499))
      expect(questionButton('Archive').disabled).toBe(true)
    }
    await act(async () => vi.advanceTimersByTimeAsync(settles ? 100 : 1))
    expect(archiveQuestion().textContent).toContain('Archive 2 conversations?')
    await act(async () => questionButton('Archive').click())
    expect(request.mock.calls.filter(([method]) => method === 'session/archive').map(([, params]) => (params as HostParams<'session/archive'>).sessionId))
      .toEqual([indexed.id, nested.id])
  } finally { vi.useRealTimers() }
})

describe('Remove project where a chat changed agents', () => {
  const project = '/projects/alpha'
  const repo = { root: project, worktree: false }
  const chat = (name: string) => {
    const before = reviewRow(`${name}-before`, { repo, title: name })
    const now = reviewRow(`${name}-now`, { repo, runtime: runtimeId('other-agent'), title: name })
    const conversation = { conversationId: name, segments: [before, now].map(({ runtime, id }) => ({ runtime, sessionId: id })) }
    return { before: { ...before, conversation }, now: { ...now, conversation } }
  }
  const first = chat('first')
  const saved = (path: string): WorkspaceEntry => ({ path, name: path.split('/').at(-1)!, lastOpenedAt: 1, repo: { root: path.startsWith(project) ? project : path, worktree: false } })

  const remove = async ({ rows = [first.before, first.now], folders = [saved(project)], pinned = [] as string[],
    pinnedSessions = [] as string[], live = [] as SessionSummary[], teamHere = false } = {}) => {
    const store = new AppStore('ws://localhost:0/')
    const forgotten = new Set<string>()
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { path: string }) => {
      if (method === 'session/index') return { data: rows, nextCursor: null }
      if (method === 'workspace/recent') return folders.filter(folder => !forgotten.has(folder.path))
      if (method === 'workspace/forget') forgotten.add(params.path)
      if (method === 'workspace/open') { forgotten.delete(params.path); return folders.find(folder => folder.path === params.path) }
      return undefined
    }) as never)
    await store.loadWorkspaces()
    await store.loadHistory()
    store.setListPrefs({ pinned })
    Object.assign(store.getSnapshot(), {
      listPrefs: { ...store.getSnapshot().listPrefs, pinnedSessions },
      sessions: new Map(live.map(one => [sessionKey(one.runtime, one.id), { ...one, turns: [] }])),
    })
    const current = store.getSnapshot().workspace
    const subject = groupByProject(rows.filter(row => row.id === row.conversation?.segments[0]?.sessionId || !row.conversation),
      folders, current)[0]!
    await act(async () => root.render(<StoreProvider store={store}>
      <WorkspaceMenu group={subject} current actualRoot={project} teamHere={teamHere} at={{ x: 10, y: 10 }} onClose={() => {}} onNewWorktree={() => {}} />
    </StoreProvider>))
    await act(async () => row('Remove project…').click())
    const question = () => document.querySelector('[aria-label="Remove project"]')!
    const called = (name: HostMethodName) => request.mock.calls.filter(([method]) => method === name).map(([, params]) => params)
    return { store, question, called, button: () => questionButton('Remove', question()) }
  }

  it('forgets the folder of a project whose only row is such a chat, and leaves the chat', async () => {
    const { store, question, called, button } = await remove()
    expect(store.getSnapshot().workspace?.path).toBe(project)
    expect(question().textContent).toContain('Files stay. 1 conversation that changed agents stays, under Other projects.')
    expect(button().disabled).toBe(false)
    await act(async () => button().click())
    expect(called('workspace/forget')).toEqual([{ path: project }])
    for (const method of ['session/archive', 'session/delete', 'session/remove'] as const) expect(called(method)).toEqual([])
    expect(store.getSnapshot().history.map(one => one.id)).toEqual(expect.arrayContaining([first.before.id, first.now.id]))
    // It was the project in front: now no folder is.
    expect(store.getSnapshot().workspace).toBeNull()
  })

  it('has the folder back once the kept chat is opened', async () => {
    const { store, called, button } = await remove()
    await act(async () => button().click())
    await act(async () => { void store.openSession(first.before.id, { runtime: first.before.runtime }) })
    expect(called('workspace/open')[0]).toMatchObject({ path: project })
  })

  it.each([
    { where: 'in the desk’s index', rows: [first.before, { ...first.now, status: { type: 'active' as const } }], live: [] },
    { where: 'in this window', rows: [first.before, first.now], live: [{ ...first.now, status: { type: 'active' as const } }] },
  ])('waits while the newest part of such a chat is working, as said $where', async ({ rows, live }) => {
    const { question, button } = await remove({ rows, live })
    expect(question().textContent).toContain('Finish the work in this project before removing it. 1 in a Team or still working stays.')
    expect(question().textContent).not.toContain('Other projects')
    expect(button().disabled).toBe(true)
  })

  it('forgets every saved folder that names the project, and takes its pin off', async () => {
    const inside = `${project}/packages/app`, other = '/projects/other'
    const { store, called, button } = await remove({ folders: [saved(project), saved(inside), saved(other)], pinned: [other, project] })
    await act(async () => button().click())
    expect(called('workspace/forget')).toEqual([{ path: project }, { path: inside }])
    expect(store.getSnapshot().workspaces.map(one => one.path)).toEqual([other])
    expect(store.getSnapshot().listPrefs.pinned).toEqual([other])
  })

  const second = chat('second')
  it.each([
    { case: 'it is pinned', rows: [first.before, first.now], pins: [first.before], words: '1 conversation that changed agents stays, under Pinned.' },
    { case: 'one of two is pinned', rows: [first.before, first.now, second.before, second.now], pins: [second.before],
      words: '2 conversations that changed agents stay, under Pinned and Other projects.' },
    { case: 'its folder is gone', rows: [{ ...first.before, folderGone: true }, { ...first.now, folderGone: true }], pins: [],
      words: '1 conversation that changed agents stays; search finds it.' },
  ])('says where the chat is found when $case', async ({ rows, pins, words }) => {
    const { question, button } = await remove({ rows, pinnedSessions: pins.map(one => String(sessionKey(one.runtime, one.id))) })
    expect(question().textContent).toContain(`Files stay. ${words}`)
    expect(button().disabled).toBe(false)
  })

  it('waits while an open Team draws a row in the project', async () => {
    const { question, button } = await remove({ teamHere: true })
    expect(question().textContent).toContain('Finish the work in this project before removing it.')
    expect(button().disabled).toBe(true)
  })
})
