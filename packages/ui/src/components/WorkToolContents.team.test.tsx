import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionKey, type SessionKey, type Worktree } from '@harnessdesk/protocol'

import { requestTaskChange, requestWorkReveal } from '../lib/changes-reveal'
import { teamChangesUnavailable } from '../lib/team-changes'
import { overviewRun, overviewTeamStore } from '../preview/team-overview-fixture'
import { previewStore } from '../preview/harness'
import { StoreProvider, PaneProvider } from '../state/context'
import type { PaneView } from '../state/layout'
import { WorkChangesView } from './WorkToolContents'

/*
 * A Team without a Flow has no branch and base of its own on record, and its
 * Changes was grey for that: a member that worked in its own checkout had
 * three commits nobody could read here, over a card that offered to merge
 * them. A member is a conversation, so its Changes reads what any
 * conversation's does.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren(); vi.restoreAllMocks() })

const ROOM = 'overview-team'
const PROJECT = '/work/storefront'
const WRITER = sessionKey(runtimeId('codex'), 'overview-0')
const REVIEWER = sessionKey(runtimeId('codex'), 'overview-1')
const TREES: Readonly<Record<string, string>> = { [WRITER]: '/state/worktrees/writer', [REVIEWER]: '/state/worktrees/reviewer' }
const START = 'a'.repeat(40)
const headOf = (root: string): string => (root.endsWith('writer') ? 'b' : root.endsWith('reviewer') ? 'c' : 'd').repeat(40)
const fileOf = (root: string): string => `${root.split('/').at(-1)}.ts`
const patch = (path: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`

const rig = async ({ folders = TREES, view = {}, recorded = false, goneFolder, uncommitted = false }: {
  /** Each checkout also holds a file of its own that is not committed. */
  uncommitted?: boolean
  folders?: Readonly<Record<string, string>>
  view?: Partial<Extract<PaneView, { kind: 'room' }>>
  recorded?: boolean
  goneFolder?: string
} = {}) => {
  const seed = overviewTeamStore('no-run').getSnapshot()
  const sessions = new Map([...seed.sessions].map(([key, session]) => [key, { ...session, cwd: folders[key] ?? PROJECT }]))
  const worktrees: Worktree[] = [
    { path: PROJECT, branch: 'main', head: 'd', isMain: true, managed: false },
    ...[...new Set(Object.values(folders))].filter(path => path !== PROJECT)
      .map(path => ({ path, branch: `harnessdesk/${path.split('/').at(-1)}`, head: 'b', isMain: false, managed: true })),
  ]
  const run = { ...overviewRun(), target: { kind: 'branch' as const, pr: null, label: 'Checkout', base: 'recorded-base', head: 'recorded-head', dirty: false, independence: 'unknown' as const } }
  const store = previewStore({ ...seed, sessions, worktrees, ...(recorded ? { flowExecutions: new Map([[run.id, run]]) } : {}) })
  const request = vi.spyOn(store.transport, 'request').mockImplementation(async (method: string, params?: unknown) => {
    const root = (params as { root?: string } | undefined)?.root ?? ''
    if (goneFolder && root === goneFolder) throw new Error('No such folder')
    if (method === 'git/status') return { root, branch: `harnessdesk/${root.split('/').at(-1)}`, headSha: headOf(root), ahead: 1, behind: 0, files: uncommitted ? [{ path: `${root.split('/').at(-1)}-draft.ts`, status: 'modified', staged: false }] : [] }
    if (method === 'git/commitPatches') return { commits: (params as { shas: string[] }).shas.map(sha => ({ sha, subject: `Change ${sha[0]}`, diff: patch(`task-${sha[0]}.ts`) })) }
    if (method === 'session/reviewBase') return { sha: START, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (method === 'git/diffRange') return { diff: patch(fileOf(root)) }
    if (method === 'git/diff') return { diff: '' }
    return null
  })
  Object.assign(store, { readWorkDiff: (root: string, from: string, to: string) => store.transport.request('git/diffRange', { root, from, to }) })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const show = async (next: Partial<Extract<PaneView, { kind: 'room' }>>) => {
    await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'team', view: { kind: 'room', room: ROOM, ...next }, sessionKey: null }}>
      <WorkChangesView />
    </PaneProvider></StoreProvider>))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
  await show(view)
  return { store, request, container, show }
}

const chooser = (container: HTMLElement): HTMLSelectElement | null => container.querySelector('select[aria-label="Whose changes"]')
const choose = async (container: HTMLElement, key: SessionKey) => {
  const select = chooser(container)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, key)
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}
const member = (key: SessionKey) => ({ framePage: 'room' as const, chatLayout: 'thread' as const, chatMember: key })

it("shows on a member's page what that member committed in its own checkout, and its history", async () => {
  const { store, container, request } = await rig({ view: member(WRITER) })
  expect(teamChangesUnavailable(store.getSnapshot(), ROOM)).toBeUndefined()
  expect(container.textContent).not.toContain('not recorded')
  expect(container.textContent).toContain('Committed since this conversation started · 1')
  expect(container.textContent).toContain('writer.ts')
  expect(container.textContent).toContain('Not committed · 0')
  expect(container.querySelector('[aria-label="Open review"]')).not.toBeNull()

  const history = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(one => one.textContent === 'History')!
  await act(async () => history.click())
  expect(request).toHaveBeenCalledWith('git/log', expect.objectContaining({ root: TREES[WRITER] }))
})

it('follows the member the person looks at, and names whose changes are on show', async () => {
  const { container, show } = await rig({ view: member(WRITER) })
  expect(chooser(container)?.value).toBe(WRITER)
  expect(container.textContent).toContain('writer.ts')

  await show(member(REVIEWER))
  expect(chooser(container)?.value).toBe(REVIEWER)
  expect(chooser(container)?.selectedOptions[0]?.textContent).toContain('harnessdesk/reviewer')
  expect(container.textContent).toContain('reviewer.ts')
  expect(container.textContent).not.toContain('writer.ts')
})

it("lets the person choose on the Team's own pages, where no member is open", async () => {
  const { container } = await rig({ view: { framePage: 'board' } })
  expect([...chooser(container)!.options]).toHaveLength(2)
  await choose(container, REVIEWER)
  expect(container.textContent).toContain('reviewer.ts')
})

it('shows the one checkout a Team shares, with nothing to choose', async () => {
  const { container } = await rig({ folders: {}, view: { framePage: 'board' } })
  expect(chooser(container)).toBeNull()
  expect(container.textContent).toContain('storefront.ts')
})

it('leaves a Team with a recorded Flow target on that range, on a member’s page too', async () => {
  const { container, request } = await rig({ recorded: true, view: member(WRITER) })
  expect(request).toHaveBeenCalledWith('git/diffRange', { root: PROJECT, from: 'recorded-base', to: 'recorded-head' })
  expect(chooser(container)).toBeNull()
  expect(container.textContent).toContain('recorded-head')
})

it("opens the change of one task on its own, from the Team's folder when the checkout is gone", async () => {
  const { container, request } = await rig({ view: { framePage: 'board' }, goneFolder: TREES[WRITER] })
  const from = '1'.repeat(40), to = '2'.repeat(40)
  await act(async () => requestTaskChange({ room: ROOM, task: 3, title: 'Retry the checkout call', folders: [TREES[WRITER]!, PROJECT], branch: 'harnessdesk/writer', from, to, counted: { files: 1, added: 1, removed: 1 } }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect([...container.querySelectorAll('[role="tab"]')].find(one => one.getAttribute('aria-selected') === 'true')?.textContent).toBe('Task #3')
  expect(request).toHaveBeenCalledWith('git/diffRange', { root: PROJECT, from, to })
  expect(container.textContent).toContain('storefront.ts')
  expect(container.textContent).toContain('Retry the checkout call')
})

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const tab = (container: HTMLElement): string | null | undefined => [...container.querySelectorAll('[role="tab"]')].find(one => one.getAttribute('aria-selected') === 'true')?.textContent
const TASK = { room: ROOM, task: 3, title: 'Retry the checkout call', folders: [TREES[WRITER]!, PROJECT], branch: 'harnessdesk/writer', from: '1'.repeat(40), to: '2'.repeat(40), counted: { files: 1, added: 1, removed: 1 } }

it('shows the commits a card counts, each under its own name', async () => {
  const { container, request } = await rig({ view: { framePage: 'board' } })
  const commits = ['3'.repeat(40), '4'.repeat(40)]
  await act(async () => requestTaskChange({ ...TASK, commits }))
  await settle()
  expect(request).toHaveBeenCalledWith('git/commitPatches', { root: TREES[WRITER], shas: commits })
  expect(request).not.toHaveBeenCalledWith('git/diffRange', { root: TREES[WRITER], from: TASK.from, to: TASK.to })
  for (const words of ['3333333 Change 3', '4444444 Change 4', 'task-3.ts', 'task-4.ts']) expect(container.textContent).toContain(words)
  expect(container.textContent).not.toContain('among them')
})

it('says so when all it can show is the range, and that holds more than the card counts', async () => {
  const { container } = await rig({ view: { framePage: 'board' } })
  await act(async () => requestTaskChange({ ...TASK, counted: { files: 1, added: 20, removed: 3 } }))
  await settle()
  // It can also be the card's own commits that touched a line twice, so it is not claimed.
  expect(container.textContent).toContain('Other commits may be among them: the card counts +20 −3 in 1 file.')
  await act(async () => requestTaskChange(TASK))
  await settle()
  expect(container.textContent).not.toContain('among them')
})

it('leaves a task for the member the person opens', async () => {
  const { container, show } = await rig({ view: { framePage: 'board' } })
  await act(async () => requestTaskChange(TASK))
  await settle()
  expect(tab(container)).toBe('Task #3')
  await show(member(REVIEWER))
  expect(tab(container)).toBe('Changes')
  expect(chooser(container)?.value).toBe(REVIEWER)
  expect(container.textContent).toContain('reviewer.ts')
  expect(container.textContent).not.toContain('Task #3')
})

it.each(['a task', 'History', 'another member chosen in the list'])('shows whose card was pressed, whatever stood there before: %s', async before => {
  for (const part of ['uncommitted', 'commits'] as const) {
    const { container } = await rig({ view: member(WRITER), uncommitted: true })
    if (before === 'a task') await act(async () => requestTaskChange(TASK))
    else if (before === 'History') await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(one => one.textContent === 'History')!.click())
    else await choose(container, REVIEWER)
    await settle()
    if (before.startsWith('another')) expect(container.textContent).toContain('reviewer.ts')
    await act(async () => requestWorkReveal(WRITER, part))
    await settle()
    expect(tab(container)).toBe('Changes')
    expect(chooser(container)?.value).toBe(WRITER)
    expect(container.textContent).toContain('writer-draft.ts')
    for (const theirs of ['reviewer.ts', 'reviewer-draft.ts']) expect(container.textContent).not.toContain(theirs)
  }
})

it('forgets a choice once another page is opened, also on the way back', async () => {
  const { container, show } = await rig({ view: member(WRITER) })
  await choose(container, REVIEWER)
  expect(chooser(container)?.value).toBe(REVIEWER)
  await show({ framePage: 'board' })
  await show(member(WRITER))
  expect(chooser(container)?.value).toBe(WRITER)
})

it('says plainly when no member has a folder to read', () => {
  const store = overviewTeamStore('no-run')
  const snapshot = { ...store.getSnapshot(), sessions: new Map(), history: [] }
  expect(teamChangesUnavailable(snapshot, ROOM)).toBe('No member of this Team has a folder to show changes from')
})
