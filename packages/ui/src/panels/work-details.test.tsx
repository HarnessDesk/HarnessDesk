import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { itemId, NO_LIMITS, sessionKey, turnId, type Session } from '@harnessdesk/protocol'
import { StoreProvider, PaneProvider } from '../state/context'
import { previewStore, PREVIEW_SESSION_KEY } from '../preview/harness'
import { ConversationDetails, NEW_WORKTREE_TITLE, WORKTREE_TITLE } from './work-details'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren() })

it('keeps conversation facts, plan and its background work beside a folded time summary', async () => {
  const seed = previewStore().getSnapshot()
  const session: Session = { ...seed.sessions.get(PREVIEW_SESSION_KEY)!, turns: [{
    id: turnId('timed'), status: 'completed' as const, durationMs: 6 * 60_000,
    plan: [{ step: 'Verify the result', status: 'pending' }],
    items: [{ id: itemId('command'), type: 'command', command: 'pnpm test', status: 'completed', durationMs: 60_000, actions: [], output: '', cwd: '/work/storefront', origin: 'agent' }],
  }] }
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]), tasks: new Map([
    [PREVIEW_SESSION_KEY, [{ id: 'own', label: 'Watch this project', kind: 'command', state: 'running', stoppable: true }]],
    [sessionKey('other', 'foreign'), [{ id: 'foreign', label: 'Foreign background work', kind: 'command', state: 'running', stoppable: true }]],
  ]) })
  const stopTask = vi.fn(), clearTasks = vi.fn()
  Object.assign(store, { stopTask, clearTasks })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: PREVIEW_SESSION_KEY }, sessionKey: PREVIEW_SESSION_KEY }}>
    <ConversationDetails session={session} placeAction={<button>Folder action</button>} />
  </PaneProvider></StoreProvider>))
  expect([...container.querySelectorAll('[data-slot="tool-section"]')].map(one => one.getAttribute('aria-label'))).toEqual(['Plan', 'Workspace', 'Conversation', 'Seat record', 'Background tasks', 'Trajectory'])
  expect(container.querySelector('[aria-label="Workspace facts"]')?.textContent).toContain('Folder action')
  expect(container.textContent).toContain('Watch this project')
  expect(container.textContent).not.toContain('Foreign background work')
  const trajectory = container.querySelector('[aria-label="Trajectory"]')!
  expect(trajectory.querySelector('[data-slot="tool-section-fold"]')?.getAttribute('aria-expanded')).toBe('false')
  expect(trajectory.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('6m')
  expect(trajectory.querySelector('[data-slot="tool-section-value"]')?.getAttribute('title')).toBe('6m · 1m in commands · 84K tokens · cost not reported')
  // The fold is described by the phrase in full, not by its short form.
  const described = trajectory.querySelector('[data-slot="tool-section-fold"]')?.getAttribute('aria-describedby')
  expect(described && trajectory.ownerDocument.getElementById(described)?.textContent).toBe('6m · 1m in commands · 84K tokens · cost not reported')
  const plan = container.querySelector('[aria-label="Plan"]')!
  expect(plan.querySelector('[data-slot="tool-section-value"]')?.textContent).toBe('0 of 1 done')
  const summary = plan.querySelector('button')!
  expect(summary.textContent).toBe('Verify the result')
  expect(summary.getAttribute('aria-expanded')).toBe('false')
  await act(async () => summary.click())
  expect(plan.querySelector('[data-slot="checklist-item"]')?.getAttribute('data-state')).toBe('pending')
  expect(container.querySelector('[aria-label="Events"]')).toBeNull()
  expect(container.querySelectorAll('[data-slot="tool-scroll"]')).toHaveLength(1)
  expect(container.querySelector('[data-slot="inspector-body"]')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Stop Watch this project"]')!.click())
  expect(stopTask).toHaveBeenCalledWith('own', PREVIEW_SESSION_KEY)
})

it('omits an empty plan and empty agent filters while keeping permission details and export reachable', async () => {
  const seed = previewStore().getSnapshot()
  const session: Session = { ...seed.sessions.get(PREVIEW_SESSION_KEY)!, turns: [], settings: { ...seed.sessions.get(PREVIEW_SESSION_KEY)!.settings!, ceiling: { level: 'edit', hold: 'asked' }, ceilingNote: 'A detailed runtime explanation that belongs behind Details.' } }
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={session} /></StoreProvider>))
  expect(container.querySelector('[aria-label="Plan"]')).toBeNull()
  expect(container.querySelector('[aria-label="Filter sub-agents"]')).toBeNull()
  const facts = container.querySelector('section[aria-label="Conversation"]')!
  expect(facts.textContent).toContain('Asked, not held')
  expect(facts.textContent).not.toContain('A detailed runtime explanation')
  const details = [...container.querySelectorAll('button')].find(one => one.textContent?.includes('Asked, not held'))!
  act(() => details.click())
  expect(container.textContent).toContain('A detailed runtime explanation')
  expect(container.querySelector('[aria-label="Conversation actions"]')).not.toBeNull()
})

it('summarizes the latest turn and each distinct child, and opens the existing Changes view', async () => {
  const store = previewStore(), saved = store.getSnapshot().sessions.get(PREVIEW_SESSION_KEY)!
  const openChanges = vi.spyOn(store, 'openDetailsTab').mockImplementation(() => {})
  const session: Session = { ...saved, status: { type: 'active' }, turns: [{
    id: turnId('latest'), status: 'inProgress',
    diff: ['diff --git a/a.ts b/a.ts', '@@ -1 +1,2 @@', '-old', '+new', '+next',
      'diff --git a/b.ts b/b.ts', '@@ -1 +1 @@', '-before', '+after'].join('\n'),
    plan: [{ step: 'Read checkout', status: 'completed' }, { step: 'Report back', status: 'pending' }, { step: 'Check retry', status: 'inProgress' }],
    items: [
      { id: itemId('spawn'), type: 'subagent', status: 'completed', action: 'spawn',
        members: [{ sessionId: 'review', state: 'running', nickname: 'Reviewer' }, { sessionId: 'test', state: 'running', nickname: 'Tester' }] },
      { id: itemId('wait'), type: 'subagent', status: 'completed', action: 'wait', members: [{ sessionId: 'review', state: 'completed' }] },
    ],
  }] }
  Object.assign(store.getSnapshot(), { sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const draw = async (subject: Session) => act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={subject} /></StoreProvider>))
  await draw(session)
  const sections = [...container.querySelectorAll('section[data-slot="tool-section"]')]
  expect(sections.slice(0, 3).map(one => one.getAttribute('aria-label'))).toEqual(['Changes', 'Plan', 'Sub-agents'])
  const changes = sections[0]!
  expect(changes.textContent).toContain('Latest turn · 2 files')
  expect(changes.querySelector('[data-slot="change-stats"]')?.textContent).toBe('+3−2')
  await act(async () => changes.querySelector('button')!.click())
  expect(openChanges).toHaveBeenCalledWith('changes')
  expect(sections[1]?.textContent).toContain('1 of 3 done')
  expect(sections[1]?.querySelector('button')?.textContent).toBe('Check retry')
  const agents = sections[2]!.querySelector('button')!
  expect(agents.textContent).toBe('1 working · 1 done')
  await act(async () => agents.click())
  expect(sections[2]?.textContent).toContain('Tester')
  expect(sections[2]?.textContent).toContain('Reviewer')
  await draw({ ...session, turns: [...session.turns, { id: turnId('next'), status: 'inProgress', items: [] }] })
  expect(container.querySelector('section[aria-label="Changes"]')).toBeNull()
})

it('uses the carried folder for a handoff draft and leaves choosing an unplaced draft’s folder to the composer', async () => {
  const store = previewStore()
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const draw = async () => act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={null} /></StoreProvider>))
  Object.assign(store.getSnapshot(), { draftPlace: null, draftHandoff: { cwd: '/work/carried' } })
  await draw()
  expect(container.querySelector('[aria-label="Workspace facts"]')?.textContent).toContain('carried')
  expect(container.querySelector('section[aria-label="Worktree setup"]')).toBeNull()
  Object.assign(store.getSnapshot(), { draftHandoff: null, workspace: null })
  await draw()
  expect(container.querySelector('[aria-label="Workspace facts"]')?.textContent).toContain('Not chosen')
  expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Open folder…')).toBe(false)
})

it('says a draft the composer sends into a new worktree starts in one, as the composer’s chip does', async () => {
  const store = previewStore()
  const workspace = { path: '/work/storefront', name: 'storefront', repo: { root: '/work/storefront', worktree: false },
    git: { branch: 'main', sha: 'abc1234', dirty: false } }
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const draw = async () => act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={null} /></StoreProvider>))
  Object.assign(store.getSnapshot(), { workspace, draftPlace: null, draftHandoff: null, worktrees: [] })
  Object.assign(store, { worktreeStartingPoint: vi.fn(async () => ({ name: 'main', sha: 'abc1234'.padEnd(40, '0') })) })
  await draw()
  await act(async () => { await Promise.resolve() })
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  const chip = facts.querySelector<HTMLElement>('[data-slot="chip"]')
  expect(chip?.textContent).toBe('new worktree')
  expect(chip?.title).toBe(NEW_WORKTREE_TITLE)
  // Never the project's own branch, which is where it will not run.
  // A branch that does not exist yet, and the ref and commit it is cut from.
  expect(facts.textContent).toContain('New branch')
  expect(facts.textContent).toContain('From main · abc1234')
  expect(facts.textContent).toContain('Planned')
  // Local in the composer: the folder itself, on its branch, with no plan.
  Object.assign(store.getSnapshot(), { draftPlace: { kind: 'existing', path: '/work/storefront', branch: 'main' } })
  await draw()
  const local = container.querySelector('[aria-label="Workspace facts"]')!
  expect(local.querySelectorAll('[data-slot="chip"]')).toHaveLength(0)
  expect(local.textContent).toContain('main')
  expect(local.textContent).not.toContain('New branch')
})

it('says a conversation in a worktree runs in one, and leaves the project folder plain', async () => {
  const seed = previewStore().getSnapshot()
  const saved = seed.sessions.get(PREVIEW_SESSION_KEY)!
  const draw = async (cwd: string, worktree: boolean) => {
    const session: Session = { ...saved, cwd }
    const summary = { ...seed.history.find(one => one.id === saved.id) ?? { id: saved.id, runtime: saved.runtime }, cwd, repo: { root: '/work/storefront', worktree } }
    const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]), history: [summary as never], worktrees: [] })
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container); roots.push(root)
    await act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={session} /></StoreProvider>))
    return container.querySelector('[aria-label="Workspace facts"]')!
  }
  const worktree = await draw('/work/storefront-worktrees/readme-beta', true)
  expect(worktree.textContent).toContain('readme-beta')
  const chip = worktree.querySelector<HTMLElement>('[data-slot="chip"]')
  expect(chip?.textContent).toBe('worktree')
  expect(chip?.title).toBe(WORKTREE_TITLE)
  // The term stays Folder; the chip, in the value, says it is a worktree.
  expect(worktree.querySelector('dt')?.textContent).toBe('Folder')

  const local = await draw('/work/storefront', false)
  expect(local.textContent).toContain('storefront')
  // A positive check first, so the absence below is read on a drawn list.
  expect(local.querySelector('dt')?.textContent).toBe('Folder')
  expect(local.querySelectorAll('[data-slot="chip"]')).toHaveLength(0)
})

it('reads the branch from git for a conversation outside the project in front, not the one its agent started on', async () => {
  const seed = previewStore().getSnapshot()
  const saved = seed.sessions.get(PREVIEW_SESSION_KEY)!
  const cwd = '/work/other-project'
  expect(seed.workspace?.path).not.toBe(cwd)
  const session: Session = { ...saved, cwd, git: { ...(saved.git ?? {}), branch: 'card-1-word-count' } as Session['git'] }
  const summary = { ...seed.history.find(one => one.id === saved.id) ?? { id: saved.id, runtime: saved.runtime }, cwd, repo: { root: cwd, worktree: false } }
  const store = previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]), history: [summary as never], worktrees: [] })
  const asked: string[] = []
  const request = store.transport.request.bind(store.transport)
  vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: { root: string }) => {
    if (method === 'git/refs') { asked.push(params.root); return Promise.resolve({ branch: 'main' }) }
    return request(method as never, params as never)
  }) as never)
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={session} /></StoreProvider>))
  await act(async () => { await Promise.resolve() })
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  expect(asked).toEqual([cwd])
  expect(facts.textContent).toContain('main')
  expect(facts.textContent).not.toContain('card-1-word-count')
})

it('puts what the conversation may change beside its ceiling, only where the host holds limits for it', async () => {
  const seed = previewStore().getSnapshot()
  const saved = seed.sessions.get(PREVIEW_SESSION_KEY)!
  const held = (grant: NonNullable<Session['settings']>['grant']): Session => ({ ...saved, turns: [], settings: { ...saved.settings!, ceiling: { level: 'edit', hold: 'asked' }, ...(grant ? { grant } : {}) } })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  const draw = async (session: Session) => act(async () => root.render(<StoreProvider store={previewStore({ ...seed, sessions: new Map([[PREVIEW_SESSION_KEY, session]]) })}><ConversationDetails session={session} /></StoreProvider>))
  const folds = () => [...container.querySelectorAll('section[aria-label="Conversation"] [data-slot="tool-fold"] > div > button')].map(one => one.textContent)
  await draw(held(undefined))
  expect(folds().some(one => one?.startsWith('Access'))).toBe(false)
  await draw(held({ grant: { ...NO_LIMITS, write: [saved.cwd] }, source: 'person', editable: true, pending: false, dims: { write: { hold: 'asked', how: null, why: 'A permission profile is active.' } } }))
  const shown = folds()
  expect(shown.findIndex(one => one?.startsWith('Access'))).toBe(shown.findIndex(one => one?.includes('Asked, not held')) + 1)
  expect(shown.find(one => one?.startsWith('Access'))).toBe('Access · Can change files in one folder · Asked, not held')
})

it('names the project’s own checkout and the commit a planned worktree starts from, not the worktree open now', async () => {
  const seed = previewStore().getSnapshot()
  const open = '/work/storefront-worktrees/first-playable'
  const workspace = { path: open, name: 'first-playable', lastOpenedAt: 1, git: { branch: 'harnessdesk/first-playable', sha: 'f'.repeat(40) }, repo: { root: '/work/storefront', worktree: true } }
  const store = previewStore({ ...seed, sessions: new Map(), workspace: workspace as never, draftHandoff: null,
    draftPlace: { kind: 'worktree', root: open, name: 'smoke test', fromDefault: true },
    worktrees: [
      { path: '/work/storefront', branch: 'main', head: 'a'.repeat(40), isMain: true, managed: false },
      { path: open, branch: 'harnessdesk/first-playable', head: 'f'.repeat(40), isMain: false, managed: true },
    ] })
  const asked: unknown[] = []
  Object.assign(store, { worktreeStartingPoint: vi.fn(async (root: string, options: unknown) => {
    asked.push({ root, ...(options as object) })
    return { name: 'main', sha: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b' }
  }) })
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container); roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}><ConversationDetails session={null} /></StoreProvider>))
  await act(async () => { await Promise.resolve() })
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  expect(asked).toEqual([{ root: open, fromDefault: true }])
  expect(facts.textContent).toContain('storefront')
  expect(facts.textContent).not.toContain('first-playable')
  expect(facts.textContent).toContain('harnessdesk/smoke-test')
  expect(facts.textContent).toContain('From main · 1a2b3c4')
})
