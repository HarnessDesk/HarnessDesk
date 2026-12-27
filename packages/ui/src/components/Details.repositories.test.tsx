import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionKey, turnId } from '@harnessdesk/protocol'
import type { GitFileStatus, ProjectRepository, Session } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { MountProvider } from '../panels/mount'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { lineNotes } from '../lib/line-notes'
import { requestChangesFocus, requestChangesReveal } from '../lib/changes-reveal'
import { ChangesView } from './Details'

/**
 * The Changes view of a project that links several repositories: one group per
 * repository, each with its own header and Commit…, and one Commit all… that
 * commits every repository that has changes, one after another.
 */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mounted: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const undo of mounted.splice(0)) await undo()
  document.body.innerHTML = ''
  lineNotes.clear(sessionKey('fixture', 'one'))
})

const WEB: ProjectRepository = { path: '/acme/web', folder: 'web' }
const API: ProjectRepository = { path: '/acme/api', folder: 'api' }
const BILLING: ProjectRepository = { path: '/acme/billing', folder: 'billing' }

const changed = (...names: string[]): GitFileStatus[] => names.map(path => ({ path, status: 'modified', staged: false }))
const frame = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

interface Setup {
  members?: readonly ProjectRepository[]
  kind?: 'folder' | 'repository'
  /** What each repository's working tree holds, by root. A root that is not here is not a repository. */
  trees: Record<string, GitFileStatus[]>
  branches?: Record<string, string>
  aheadBehind?: Record<string, [number, number]>
  /** Roots whose commit is refused, with what git said. */
  refuse?: Record<string, string>
  /** Roots whose commit waits until the test lets it go. */
  hold?: readonly string[]
  /** Roots with a merge (or another operation) waiting for its commit. */
  concluding?: Record<string, 'merge' | 'cherry-pick' | 'revert'>
  /** The folder the person opened. */
  opened?: string
  /** Where the conversation works. */
  cwd?: string
  /** A Changes view pointed at one folder (History). */
  pinned?: string
  /** The conversation's turn diff. */
  turnDiff?: string
  /**
   * What the conversation committed since it started, as the diff from its start to HEAD, by root. Every repository then
   * reports a HEAD, and only the roots named here hold the start: git refuses it everywhere else, as for any commit a
   * repository does not have.
   */
  committed?: Record<string, string>
}

const START = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
/** One file's part of `git diff`, which is all the committed section reads. */
const diffOf = (path: string): string => [
  `diff --git a/${path} b/${path}`, 'index 1111111..2222222 100644', `--- a/${path}`, `+++ b/${path}`, '@@ -1 +1 @@', '-old', '+new',
].join('\n')

const open = async (setup: Setup) => {
  const trees = new Map(Object.entries(setup.trees))
  const concludes = new Map(Object.entries(setup.concluding ?? {}))
  const opened = setup.opened ?? '/acme'
  const members = setup.members ?? []
  const key = sessionKey('fixture', 'one')
  const session = {
    cwd: setup.cwd ?? opened,
    status: { type: 'idle' },
    turns: setup.turnDiff ? [{ id: turnId('one'), status: 'completed', items: [], diff: setup.turnDiff }] : [],
  } as unknown as Session
  let snapshot = {
    ...emptySnapshot(),
    activeSessionKey: key,
    sessions: new Map([[key, session]]),
    workspace: { path: opened, name: 'acme', lastOpenedAt: 1 },
  } as AppSnapshot
  const listeners = new Set<() => void>()
  /** The store's commit dialog opening on a folder, and closing again. */
  const commitFor = async (path: string | null) => {
    snapshot = { ...snapshot, commitFor: path }
    await act(async () => { for (const listener of [...listeners]) listener() })
  }
  const releases = new Map<string, () => void>()
  const request = vi.fn(async (method: string, params: { root: string; message?: string }) => {
    switch (method) {
      case 'workspace/repositories/read':
        return { anchor: opened, kind: setup.kind ?? 'folder', members, found: [], decided: true }
      case 'git/status': {
        const files = trees.get(params.root)
        if (!files) throw new Error('This folder is not a git repository.')
        const [ahead, behind] = setup.aheadBehind?.[params.root] ?? [0, 0]
        const concluding = concludes.get(params.root)
        return { root: params.root, branch: setup.branches?.[params.root] ?? 'main', ahead, behind, files, ...(concluding ? { concluding } : {}), ...(setup.committed ? { headSha: HEAD } : {}) }
      }
      case 'session/reviewBase':
        return { sha: START, source: 'recorded' }
      case 'git/isAncestor':
        if (!setup.committed || !(params.root in setup.committed)) throw new Error('Could not read the commit: not a valid object name')
        return { ancestor: true }
      case 'git/diffRange':
        return { diff: setup.committed?.[params.root] ?? '' }
      case 'git/commitAll': {
        if (setup.hold?.includes(params.root)) await new Promise<void>(resolve => releases.set(params.root, resolve))
        const refusal = setup.refuse?.[params.root]
        if (refusal) throw new Error(refusal)
        trees.set(params.root, [])
        return { sha: 'abc1234' }
      }
      default:
        return { diff: '' }
    }
  })
  const askCommit = vi.fn()
  const store = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot, focusPane: vi.fn(), notice: vi.fn(), openFile: vi.fn(), askCommit, transport: { request } } as unknown as AppStore
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const view = <ChangesView />
  await act(async () => root.render(
    <StoreProvider store={store}>
      <PaneProvider scope={{ paneId: 'owner', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        {setup.pinned
          ? <MountProvider scope={{ area: 'right', id: 'changes-1', view: { kind: 'changes', root: setup.pinned }, fixed: true }}>{view}</MountProvider>
          : view}
      </PaneProvider>
    </StoreProvider>,
  ))
  mounted.push(async () => { await act(async () => root.unmount()); host.remove() })
  await frame()
  await frame()
  const group = (folder: string) => host.querySelector<HTMLElement>(`[role="group"][aria-label="${folder}"]`)
  const header = (folder: string) => group(folder)?.querySelector<HTMLElement>('[data-slot="row"]') ?? null
  const calls = (method: string) => request.mock.calls.filter(call => call[0] === method).map(call => call[1])
  const strip = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Commit all…')
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  const inDialog = (label: string) => [...(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(item => item.textContent === label)
  const typeMessage = async (text: string) => {
    const field = dialog()!.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const escape = () => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  return { host, group, header, calls, strip, dialog, inDialog, typeMessage, escape, store, askCommit, request, trees, concludes, releases, root, commitFor }
}

describe('Changes grouped by repository', () => {
  it.each(['working tree', 'committed'])('opens a folded repository and focuses its %s file for Review', async (kind) => {
    const path = 'src/review.ts'
    const view = await open({
      members: [WEB, API], cwd: API.path,
      trees: { [WEB.path]: changed('other.ts'), [API.path]: kind === 'working tree' ? changed(path) : [] },
      ...(kind === 'committed' ? { committed: { [API.path]: diffOf(path) } } : {}),
    })
    const group = view.group('api')!
    const fold = group.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    if (kind === 'working tree') await act(async () => fold.click())
    expect(fold.getAttribute('aria-expanded')).toBe('false')

    await act(async () => requestChangesReveal(sessionKey('fixture', 'one'), [path]))

    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(group.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.textContent).toContain('review.ts')
  })

  it('renders one group per linked repository with its own header', async () => {
    const view = await open({
      members: [WEB, API],
      trees: { '/acme/web': changed('src/login.ts', 'src/session.ts'), '/acme/api': [] },
      branches: { '/acme/web': 'main', '/acme/api': 'develop' },
    })
    expect(view.group('web')).toBeTruthy()
    expect(view.group('api')).toBeTruthy()
    // Saved order, and each repository is read at its own root.
    expect([...view.host.querySelectorAll('[role="group"]')].map(item => item.getAttribute('aria-label'))).toEqual(['web', 'api'])
    const roots = view.calls('git/status').map(params => (params as { root: string }).root)
    expect(roots).toContain('/acme/web')
    expect(roots).toContain('/acme/api')
    const web = view.header('web')!
    expect(web.textContent).toContain('web')
    expect(web.textContent).toContain('2 changed')
    expect(view.header('api')!.textContent).toContain('api')
    expect(view.header('api')!.textContent).not.toMatch(/\d changed/)
    // The changed repository lists its files; the clean one is folded and says nothing under its header.
    expect(view.group('web')!.textContent).toContain('login.ts')
    expect(view.group('web')!.textContent).toContain('session.ts')
    expect(view.group('api')!.textContent).not.toContain('No uncommitted changes.')
    expect(view.group('api')!.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('false')
  })

  it('lands ⇧⌘D on the first file once its repository unfolds, past a clean one read first (#2398)', async () => {
    const composer = document.createElement('textarea')
    document.body.append(composer)
    composer.focus()
    requestChangesFocus(sessionKey('fixture', 'one'), composer)
    const view = await open({ members: [API, WEB], trees: { '/acme/api': [], '/acme/web': changed('src/login.ts') } })
    const row = [...view.group('web')!.querySelectorAll<HTMLElement>('[data-slot="inspector-row"]')].find(one => one.textContent?.includes('login.ts'))
    expect(row).toBeTruthy()
    expect(document.activeElement).toBe(row)
  })

  it('puts the branch, the change count and ahead and behind on the header\'s own line', async () => {
    const view = await open({
      members: [WEB],
      trees: { '/acme/web': changed('a.ts', 'b.ts', 'c.ts') },
      branches: { '/acme/web': 'release' },
      aheadBehind: { '/acme/web': [2, 1] },
    })
    const web = view.header('web')!
    expect(web.querySelector('[data-slot="row-desc"]')).toBeNull()
    const line = web.querySelector('[data-slot="row-title"]')!.textContent!
    expect(line).toContain('web')
    expect(line).toContain('release')
    expect(line).toContain('3 changed')
    expect(line).toContain('↑2')
    expect(line).toContain('↓1')
  })

  it('opens a clean repository when its header is clicked, and folds it again', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts'), '/acme/api': [] } })
    const toggle = view.group('api')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(view.group('api')!.textContent).toContain('No uncommitted changes.')
    await act(async () => toggle.click())
    expect(view.group('api')!.textContent).not.toContain('No uncommitted changes.')
  })

  it('asks to commit one repository from its own header', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') } })
    const commit = view.header('api')!.querySelector<HTMLButtonElement>('button[aria-label="Commit api…"]')!
    expect(commit.textContent).toBe('Commit…')
    await act(async () => commit.click())
    expect(view.askCommit).toHaveBeenCalledWith('/acme/api')
    expect(view.askCommit).toHaveBeenCalledTimes(1)
  })

  it('offers no Commit… on a repository with nothing to commit', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts'), '/acme/api': [] } })
    expect(view.header('web')!.querySelector<HTMLButtonElement>('button[aria-label="Commit web…"]')!.disabled).toBe(false)
    expect(view.header('api')!.querySelector<HTMLButtonElement>('button[aria-label="Commit api…"]')!.disabled).toBe(true)
  })

  it('reads a repository again when its commit dialog closes', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') } })
    expect(view.header('web')!.textContent).toContain('1 changed')
    // The dialog the header's Commit… raises commits web outside this view's own reads.
    await view.commitFor('/acme/web')
    view.trees.set('/acme/web', [])
    await view.commitFor(null)
    await frame()
    expect(view.header('web')!.textContent).not.toMatch(/\d changed/)
    expect(view.header('api')!.textContent).toContain('1 changed')
  })

  it('says so on the header of a repository that git cannot read, and keeps its list open', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts') } })
    expect(view.header('api')!.textContent).toContain('Unavailable')
    expect(view.group('api')!.textContent).toContain('This folder is not a git repository')
    expect(view.header('web')!.textContent).not.toContain('Unavailable')
  })

  it('shows the turn once, in the first group, and the working tree of every group', async () => {
    const diff = ['diff --git a/src/a.ts b/src/a.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')
    const view = await open({
      members: [WEB, API],
      trees: { '/acme/web': changed('src/a.ts'), '/acme/api': changed('src/b.ts') },
      turnDiff: diff,
    })
    expect(view.host.textContent!.match(/This turn/g)).toHaveLength(1)
    expect(view.group('web')!.textContent).toContain('a.ts')
    expect(view.group('api')!.textContent).toContain('b.ts')
    expect(view.group('api')!.textContent).not.toContain('This turn')
  })

  it('lists the conversation\'s notes once, not once for every group', async () => {
    lineNotes.add(sessionKey('fixture', 'one'), 'src/a.ts\n+b', 'Check this one')
    const view = await open({ members: [WEB, API], trees: { '/acme/web': changed('src/a.ts'), '/acme/api': changed('src/b.ts') } })
    expect(view.host.textContent!.match(/1 note on this diff/g)).toHaveLength(1)
  })

  it('counts a path once when it is staged and then changed again, in the header and in the footer', async () => {
    const view = await open({
      members: [WEB, API],
      trees: {
        // git lists a path twice when it is staged and has changed since: one file, two lines.
        '/acme/web': [{ path: 'a.ts', status: 'modified', staged: true }, { path: 'a.ts', status: 'modified', staged: false }, ...changed('b.ts')],
        '/acme/api': changed('c.ts'),
      },
    })
    expect(view.header('web')!.textContent).toContain('2 changed')
    expect(view.header('web')!.textContent).not.toContain('3 changed')
    expect(view.host.textContent).toContain('3 working tree files')
    expect(view.host.textContent).not.toContain('4 working tree files')
  })

  it('names one repository in the singular in the footer', async () => {
    const view = await open({ members: [WEB], trees: { '/acme/web': changed('a.ts') } })
    expect(view.host.textContent).toContain('1 repository')
    expect(view.host.textContent).not.toContain('1 repositories')
    const two = await open({ members: [WEB, API], trees: { '/acme/web': changed('a.ts'), '/acme/api': [] } })
    expect(two.host.textContent).toContain('2 repositories')
  })

  it('still offers Commit… on a repository whose merge waits for its commit with no file listed', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': [], '/acme/api': [] }, concluding: { '/acme/web': 'merge' } })
    expect(view.header('web')!.querySelector<HTMLButtonElement>('button[aria-label="Commit web…"]')!.disabled).toBe(false)
    expect(view.header('api')!.querySelector<HTMLButtonElement>('button[aria-label="Commit api…"]')!.disabled).toBe(true)
  })

  it('starts the groups after the eighth with changes folded, and opens one on click', async () => {
    const members = Array.from({ length: 10 }, (_, index): ProjectRepository => ({ path: `/acme/r${index}`, folder: `r${index}` }))
    const trees = Object.fromEntries(members.map((member, index) => [member.path, changed(`file${index}.ts`)]))
    const view = await open({ members, trees })
    expect(view.group('r7')!.textContent).toContain('file7.ts')
    expect(view.group('r8')!.textContent).not.toContain('file8.ts')
    expect(view.group('r9')!.textContent).not.toContain('file9.ts')
    // Their headers still say what is there.
    expect(view.header('r9')!.textContent).toContain('1 changed')
    await act(async () => view.group('r9')!.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect(view.group('r9')!.textContent).toContain('file9.ts')
  })

  it('counts only the repositories that have changes when they come after the eighth', async () => {
    // Two clean repositories first: the ninth and tenth members are only the seventh and eighth with changes.
    const members = Array.from({ length: 10 }, (_, index): ProjectRepository => ({ path: `/acme/r${index}`, folder: `r${index}` }))
    const trees = Object.fromEntries(members.map((member, index) => [member.path, index < 2 ? [] : changed(`file${index}.ts`)]))
    const view = await open({ members, trees })
    expect(view.group('r9')!.textContent).toContain('file9.ts')
    expect(view.group('r1')!.querySelector('button[aria-expanded]')!.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('Changes for one repository, or a folder that is not the project', () => {
  it('renders exactly as before for a single repository', async () => {
    const view = await open({ kind: 'repository', members: [], trees: { '/acme': changed('src/a.ts') } })
    expect(view.host.querySelector('[role="group"]')).toBeNull()
    expect(view.strip()).toBeUndefined()
    expect(view.host.textContent).toContain('Not committed · 1')
    expect(view.host.textContent).toContain('a.ts')
    expect(view.calls('git/status')).toEqual([{ root: '/acme' }])
  })

  it('renders exactly as before for a folder with no linked repository', async () => {
    const view = await open({ kind: 'folder', members: [], trees: { '/acme': changed('src/a.ts') } })
    expect(view.host.querySelector('[role="group"]')).toBeNull()
    expect(view.strip()).toBeUndefined()
    expect(view.host.textContent).toContain('Not committed · 1')
  })

  it('still groups when the conversation works inside one of the repositories', async () => {
    const view = await open({
      members: [WEB, API],
      cwd: '/acme/web',
      trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') },
    })
    expect(view.group('web')).toBeTruthy()
    expect(view.group('api')).toBeTruthy()
    expect(view.strip()).toBeTruthy()
    // The project's repositories are read from the folder that was opened, not from the conversation's.
    expect(view.calls('workspace/repositories/read')).toEqual([{ root: '/acme', discover: false }])
  })

  it('does not group a conversation that works in an unrelated folder', async () => {
    const view = await open({
      members: [WEB, API],
      cwd: '/elsewhere/tool',
      trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts'), '/elsewhere/tool': changed('c.ts') },
    })
    expect(view.host.querySelector('[role="group"]')).toBeNull()
    expect(view.strip()).toBeUndefined()
    expect(view.host.textContent).toContain('Not committed · 1')
    expect(view.calls('git/status')).toEqual([{ root: '/elsewhere/tool' }])
  })

  it('shows only the repository a Changes view was pointed at', async () => {
    const view = await open({
      members: [WEB, API],
      pinned: '/acme/web',
      trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') },
    })
    expect(view.host.querySelector('[role="group"]')).toBeNull()
    expect(view.host.textContent).toContain('a.ts')
    expect(view.host.textContent).not.toContain('b.ts')
  })
})

describe('Changes grouped by repository, with what the conversation committed', () => {
  const askedOf = (view: Awaited<ReturnType<typeof open>>, method: string) => view.calls(method).map(params => (params as { root: string }).root)

  it('reads the committed work only in the repository the conversation works in', async () => {
    const view = await open({
      members: [WEB, API],
      cwd: '/acme/web',
      trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') },
      committed: { '/acme/web': diffOf('src/done.ts') },
    })
    expect(view.group('web')!.textContent).toContain('Committed since this conversation started · 1')
    expect(view.group('web')!.textContent).toContain('done.ts')
    // Its start is a commit of that repository alone: asking another one about it is what would fail, and say so.
    expect(view.group('api')!.textContent).not.toContain('Committed since')
    expect(view.host.textContent).not.toContain('Could not read the committed changes.')
    expect(askedOf(view, 'git/isAncestor')).toEqual(['/acme/web'])
    expect(askedOf(view, 'git/diffRange')).toEqual(['/acme/web'])
  })

  it('reads none of it for a conversation that works in the project\'s own folder, outside every repository', async () => {
    const view = await open({
      members: [WEB, API],
      cwd: '/acme',
      trees: { '/acme/web': changed('a.ts'), '/acme/api': changed('b.ts') },
      committed: { '/acme/web': diffOf('src/done.ts') },
    })
    expect(view.group('web')).toBeTruthy()
    expect(view.calls('git/isAncestor')).toEqual([])
    expect(view.calls('git/diffRange')).toEqual([])
    expect(view.host.textContent).not.toContain('Committed since')
    expect(view.host.textContent).not.toContain('Could not read the committed changes.')
  })
})

describe('Commit all…', () => {
  const threeWithTwoDirty = (extra: Partial<Setup> = {}) => open({
    members: [WEB, API, BILLING],
    trees: { '/acme/web': changed('a.ts', 'b.ts'), '/acme/api': changed('c.ts'), '/acme/billing': [] },
    ...extra,
  })

  it('is above the groups and disabled while no repository has changes', async () => {
    const view = await open({ members: [WEB, API], trees: { '/acme/web': [], '/acme/api': [] } })
    expect(view.strip()).toBeTruthy()
    expect(view.strip()!.disabled).toBe(true)
    const dirty = await threeWithTwoDirty()
    expect(dirty.strip()!.disabled).toBe(false)
    expect(dirty.strip()!.compareDocumentPosition(dirty.group('web')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('commits every repository that has changes, one by one, and reports each', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    expect(view.dialog()!.textContent).toContain('Commit 2 repositories')
    expect(view.inDialog('Commit all')!.disabled).toBe(true)
    await view.typeMessage('Ship login')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([
      { root: '/acme/web', message: 'Ship login' },
      { root: '/acme/api', message: 'Ship login' },
    ])
    const text = view.dialog()!.textContent!
    expect(text).toContain('web')
    expect(text).toContain('api')
    expect(text.match(/Committed/g)).toHaveLength(2)
    expect(text).not.toContain('billing')
    expect(view.dialog()!.querySelector('textarea')).toBeNull()
  })

  it('reports a repository whose commit is refused and still commits the others', async () => {
    const view = await threeWithTwoDirty({ refuse: { '/acme/api': 'The pre-commit hook failed.' } })
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows.map(row => row.querySelector('[data-slot="row-title-name"]')?.textContent)).toEqual(['web', 'api'])
    expect(rows[0]!.textContent).toContain('Committed')
    expect(rows[0]!.textContent).not.toContain('Not committed')
    expect(rows[1]!.textContent).toContain('Not committed')
    expect(rows[1]!.textContent).toContain('The pre-commit hook failed.')
    // The first refusal does not stop the run, and nothing is undone.
    expect(view.calls('git/commitAll')).toHaveLength(2)
  })

  it('goes on to the next repository when one cannot be read', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    // The first repository stops being a repository between the dialog opening and the confirm.
    view.trees.delete('/acme/web')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/api', message: 'Ship login' }])
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[0]!.textContent).toContain('web')
    expect(rows[0]!.textContent).toContain('Not committed')
    expect(rows[0]!.textContent).toContain('This folder is not a git repository.')
    expect(rows[1]!.textContent).toContain('Committed')
  })

  it('checks each repository again when it is confirmed, and skips one that has nothing left', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    // api was committed some other way while the dialog was open; the groups have not polled yet.
    view.trees.set('/acme/api', [])
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/web', message: 'Ship login' }])
    expect(view.dialog()!.textContent).not.toContain('Not committed')
  })

  it('says so when nothing is left to commit by the time it is confirmed', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    view.trees.set('/acme/web', [])
    view.trees.set('/acme/api', [])
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([])
    expect(view.dialog()!.textContent).toContain('Nothing was left to commit.')
  })

  it('commits only the repositories the dialog counted, even when another has changed since', async () => {
    const view = await open({
      members: [WEB, API, BILLING],
      trees: { '/acme/web': changed('a.ts'), '/acme/api': [], '/acme/billing': [] },
    })
    await act(async () => view.strip()!.click())
    expect(view.dialog()!.textContent).toContain('Commit 1 repository')
    await view.typeMessage('Ship login')
    // billing picks up a change after the dialog said one repository: it was not part of what was agreed to.
    view.trees.set('/acme/billing', changed('z.ts'))
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/web', message: 'Ship login' }])
    expect(view.dialog()!.textContent).not.toContain('billing')
    expect(view.trees.get('/acme/billing')).toEqual(changed('z.ts'))
  })

  it('does not commit a repository that has files in conflict, and says how many', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    // web runs into a conflict between the dialog opening and the confirm.
    view.trees.set('/acme/web', [
      { path: 'a.ts', status: 'conflicted', staged: false },
      { path: 'b.ts', status: 'conflicted', staged: false },
      ...changed('c.ts'),
    ])
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/api', message: 'Ship login' }])
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[0]!.textContent).toContain('web')
    expect(rows[0]!.textContent).toContain('Not committed')
    expect(rows[0]!.textContent).toContain('2 files in conflict')
    expect(rows[1]!.textContent).toContain('api')
    expect(rows[1]!.textContent).toContain('Committed')
    expect(rows[1]!.textContent).not.toContain('Not committed')
  })

  it('names one file in conflict in the singular', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    view.trees.set('/acme/api', [{ path: 'c.ts', status: 'conflicted', staged: false }])
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[1]!.textContent).toContain('1 file in conflict')
    expect(rows[1]!.textContent).not.toContain('1 files')
  })

  it('skips a merge that waits for its commit with no file listed, and says so', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    // The last conflict in web was settled to what is already committed: nothing is listed, the merge still waits.
    view.trees.set('/acme/web', [])
    view.concludes.set('/acme/web', 'merge')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/api', message: 'Ship login' }])
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[0]!.textContent).toContain('web')
    expect(rows[0]!.textContent).toContain('Not committed')
    expect(rows[0]!.textContent).toContain('merge')
    expect(rows[0]!.textContent).toContain('Commit… instead')
    expect(rows[1]!.textContent).toContain('Committed')
  })

  it.each(['merge', 'cherry-pick', 'revert'] as const)('does not finish a %s with the shared message, and sends the person to that repository\'s own Commit…', async (conclusion) => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    // web is partway through it with every conflict settled: files are listed, and the commit that finishes it is still owed.
    view.concludes.set('/acme/web', conclusion)
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/api', message: 'Ship login' }])
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[0]!.textContent).toContain('web')
    expect(rows[0]!.textContent).toContain('Not committed')
    expect(rows[0]!.textContent).toContain(`A ${conclusion} waits for its commit`)
    // The way out is named once, and its label is not left with a second stop after its own ellipsis.
    expect(rows[0]!.textContent).toContain('this repository\'s Commit… instead.')
    expect(rows[0]!.textContent).not.toContain('….')
    expect(rows[1]!.textContent).toContain('api')
    expect(rows[1]!.textContent).toContain('Committed')
    expect(rows[1]!.textContent).not.toContain('Not committed')
    // Nothing was done to web, and the other repository's commit stands.
    expect(view.trees.get('/acme/web')).toEqual(changed('a.ts', 'b.ts'))
  })

  it('names the conflicts first when a merge that waits has files in conflict', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    view.trees.set('/acme/web', [{ path: 'a.ts', status: 'conflicted', staged: false }, ...changed('b.ts')])
    view.concludes.set('/acme/web', 'merge')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([{ root: '/acme/api', message: 'Ship login' }])
    const rows = [...view.dialog()!.querySelectorAll<HTMLElement>('[data-slot="row"]')]
    expect(rows[0]!.textContent).toContain('Not committed')
    expect(rows[0]!.textContent).toContain('1 file in conflict')
    expect(rows[0]!.textContent).not.toContain('waits for its commit')
  })

  it('refreshes every group afterwards: a committed repository shows clean', async () => {
    const view = await threeWithTwoDirty({ refuse: { '/acme/api': 'The pre-commit hook failed.' } })
    expect(view.header('web')!.textContent).toContain('2 changed')
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    await act(async () => view.inDialog('Done')!.click())
    await frame()
    expect(view.dialog()).toBeNull()
    // web was committed and reads clean (folded, no count); api was refused and still has its change.
    expect(view.header('web')!.textContent).not.toMatch(/\d changed/)
    expect(view.group('web')!.textContent).not.toContain('a.ts')
    expect(view.header('api')!.textContent).toContain('1 changed')
    expect(view.group('api')!.textContent).toContain('c.ts')
    // Only api has anything left, so the one count in the strip's dialog would now be one.
    await act(async () => view.strip()!.click())
    expect(view.dialog()!.textContent).toContain('Commit 1 repository')
  })

  it('does nothing on Escape and disables the buttons while it commits', async () => {
    const view = await threeWithTwoDirty({ hold: ['/acme/web'] })
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.inDialog('Committing…')!.disabled).toBe(true)
    expect(view.inDialog('Cancel')!.disabled).toBe(true)
    expect(view.strip()!.disabled).toBe(true)
    await view.escape()
    expect(view.dialog()).not.toBeNull()
    await act(async () => view.releases.get('/acme/web')!())
    await frame()
    expect(view.calls('git/commitAll')).toEqual([
      { root: '/acme/web', message: 'Ship login' },
      { root: '/acme/api', message: 'Ship login' },
    ])
    expect(view.inDialog('Done')).toBeTruthy()
    await act(async () => view.inDialog('Done')!.click())
    expect(view.dialog()).toBeNull()
  })

  it('runs once when it is confirmed twice before the first confirm has started', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    const confirm = view.inDialog('Commit all')!
    // Both land in one batch, before the first one's first await has resolved and before the button is disabled.
    await act(async () => { confirm.click(); confirm.click() })
    await frame()
    expect(view.calls('git/commitAll')).toEqual([
      { root: '/acme/web', message: 'Ship login' },
      { root: '/acme/api', message: 'Ship login' },
    ])
  })

  it('closes on Escape and Cancel before it has run, and commits nothing', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    await view.escape()
    expect(view.dialog()).toBeNull()
    await act(async () => view.strip()!.click())
    await act(async () => view.inDialog('Cancel')!.click())
    expect(view.dialog()).toBeNull()
    expect(view.calls('git/commitAll')).toEqual([])
  })

  it('starts each time with an empty message', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('Ship login')
    await view.escape()
    await act(async () => view.strip()!.click())
    expect(view.dialog()!.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('')
  })

  it('trims the message, which must not be blank', async () => {
    const view = await threeWithTwoDirty()
    await act(async () => view.strip()!.click())
    await view.typeMessage('   ')
    expect(view.inDialog('Commit all')!.disabled).toBe(true)
    await view.typeMessage('  Ship login \n')
    await act(async () => view.inDialog('Commit all')!.click())
    await frame()
    expect(view.calls('git/commitAll')[0]).toEqual({ root: '/acme/web', message: 'Ship login' })
  })
})
