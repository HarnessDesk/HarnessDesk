import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, type Session, type SessionSummary, type Worktree } from '@harnessdesk/protocol'

import { previewStore, PREVIEW_SESSION_KEY } from '../preview/harness'
import { ConversationDetails } from '../panels/work-details'
import type { NeedsYouItem } from '../lib/team-overview'
import { StoreProvider } from '../state/context'
import { useNeedsYouAnswers } from '../state/needs-you'
import { AppStore, type AppSnapshot } from '../state/store'
import { PlaceControl } from './ComposerControls'
import { ConversationReview } from './ConversationReview'
import { NeedsYouRow } from './NeedsYouRow'
import { RemoveWorktree } from './RemoveWorktree'
import { SeatRecordView } from './SeatRecordBlock'
import { Sidebar } from './Sidebar'

/*
 * A worktree of a chat is named by that chat wherever a person meets it, and by its folder and branch only where they
 * are what is asked for: on hover, and in the details row that says the branch.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

const ROOT = '/work/storefront'
const AGENT = runtimeId('codex')
const id = 'session-b090c229-53ea-4c1e-9a77-0c5e2f7d1a10'
const other = 'session-4e1fa7c0-8f0d-4b6a-a2d9-5b7f60c3e211'
const at = (name: string) => ({ path: `/desk/worktrees/storefront-1a/${name}`, branch: `harnessdesk/${name}` })
const tree = (name: string, title: string): Worktree => ({ ...at(name), head: 'a'.repeat(40), isMain: false, managed: true,
  chat: { runtime: AGENT, sessionId: sessionId(`made-${name}`), title, preview: null, createdAt: 1 } })
const TREES: readonly Worktree[] = [{ path: ROOT, branch: 'main', head: 'a'.repeat(40), isMain: true, managed: false },
  tree(id, 'Try the payment again'), tree(other, 'Hold the summary upright')]
/** The only chat still listed in the first worktree is the one that came to review it. */
const REVIEWER: SessionSummary = { id: sessionId('reviewer'), runtime: AGENT, title: 'Look it over', preview: null, cwd: at(id).path,
  repo: { root: ROOT, worktree: true }, worktree: { ...at(id), state: 'present' }, status: { type: 'idle' }, createdAt: 5, updatedAt: 5 }

const seed = previewStore().getSnapshot()
const desk: Partial<AppSnapshot> = { worktrees: TREES, history: [REVIEWER], historyIdentity: [REVIEWER], sessions: new Map(), activeSessionKey: null,
  teams: new Map(), goals: new Map(), flowExecutions: new Map(), draftHandoff: null, workspaces: [{ path: ROOT, name: 'storefront', lastOpenedAt: 1 }] }
const inWorktree: Partial<AppSnapshot> = { workspace: { path: at(id).path, name: id, lastOpenedAt: 1,
  git: { branch: at(id).branch, sha: 'a'.repeat(40) }, repo: { root: ROOT, worktree: true } }, draftPlace: { kind: 'existing', ...at(id) } }

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren() })
const show = async (store: AppStore, children: ReactNode): Promise<HTMLElement> => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => root.render(<StoreProvider store={store}>{children}</StoreProvider>))
  return container
}
const press = (target: Element | null | undefined) => act(async () => {
  target!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  ;(target as HTMLElement).click()
})

it('names the composer’s worktree and the ones to continue for their chats, with the folder on hover', async () => {
  const container = await show(previewStore({ ...seed, ...desk, ...inWorktree } as AppSnapshot), <PlaceControl onChooseProject={() => {}} />)
  // The folder is the project; the place in it is the chat's worktree.
  expect(container.querySelector('[data-composer-folder-name]')?.textContent).toBe('storefront')
  const place = [...container.querySelectorAll('button')].find(one => one.textContent?.includes('worktree'))!
  expect(place.textContent).toContain('Try the payment again')
  expect(place.title).toContain(at(id).branch)
  await press(place)
  const rows = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  expect(document.body.textContent).not.toMatch(/session-[0-9a-f]{8}/)
  expect(rows.find(one => one.textContent?.includes('This worktree'))?.textContent).toContain('Try the payment again')
  expect(rows.find(one => one.textContent?.includes('Hold the summary upright'))?.title).toBe(`${at(other).branch} — ${at(other).path}`)
})

it('names the folder a draft starts in for its chat, and keeps the branch as the row that says it', async () => {
  const container = await show(previewStore({ ...seed, ...desk, ...inWorktree } as AppSnapshot), <ConversationDetails session={null} />)
  const facts = container.querySelector('[aria-label="Workspace facts"]')!
  const folder = [...facts.querySelectorAll('[title]')].find(one => one.getAttribute('title') === at(id).path)
  expect(folder?.textContent).toContain('Try the payment again')
  expect(facts.textContent).toContain(at(id).branch)
  expect(facts.textContent?.split(id)).toHaveLength(2)
})

it('names the worktree a review reads', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), desk)
  const answers: Record<string, unknown> = { 'git/status': { headSha: 'b'.repeat(40), branch: at(id).branch, files: [] },
    'session/reviewBase': { sha: 'a'.repeat(40), source: 'recorded' }, 'authoring/read': { source: 'read-only-review' }, 'flow/catalog': [], 'agent/list': [] }
  store.transport.request = (async (method: string) => answers[method] ?? null) as never
  const session = { cwd: at(id).path, id: 'reviewer', runtime: AGENT, title: 'Look it over', git: { branch: at(id).branch }, turns: [] } as unknown as Session
  await show(store, <ConversationReview session={session} title="Look it over" author="First seat" onClose={() => {}} />)
  const chip = document.querySelector('[role="dialog"] [title="' + at(id).path + '"]')
  expect(chip?.textContent).toBe('Try the payment again')
})

it('names the worktree to remove, with its folder on hover', async () => {
  const store = previewStore({ ...seed, ...desk } as AppSnapshot)
  Object.assign(store, { worktreeChanges: async () => ({ modified: 0, untracked: 0, unpushedCommits: 0, ignored: [], ignoredCount: 0 }) })
  await show(store, <RemoveWorktree worktree={TREES[1]!} onClose={() => {}} />)
  const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
  expect(dialog.textContent).toContain('Try the payment again')
  expect(dialog.querySelector(`[title="${at(id).path}"]`)).not.toBeNull()
})

it('names the sidebar’s existing worktrees for their chats', async () => {
  const container = await show(previewStore({ ...seed, ...desk, workspace: { path: ROOT, name: 'storefront', lastOpenedAt: 1,
    git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: ROOT, worktree: false } } } as AppSnapshot), <Sidebar onOpenSettings={() => {}} onOpenTeams={() => {}} onOpenAgents={() => {}}
    onOpenUsage={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onSearch={() => {}} />)
  await press(container.querySelector('button[aria-label="More ways to start"], button[title="More ways to start"]'))
  const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(rows.find(one => one.textContent?.includes('Try the payment again'))?.title).toBe(`${at(id).branch} — ${at(id).path}`)
  expect(rows.some(one => /session-[0-9a-f]{8}/.test(one.textContent ?? ''))).toBe(false)
})

it('follows a rename of an archived chat’s worktree, and an archive after a rename', () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), desk)
  const made: SessionSummary = { ...REVIEWER, id: sessionId(`made-${id}`), title: 'Try the payment twice', archived: true }
  ;(store.transport as unknown as { handlers: { onNotification(value: unknown): void } }).handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [made], removed: [] } })
  expect(store.getSnapshot().worktrees.find(one => one.path === at(id).path)?.chat?.title).toBe('Try the payment twice')
  expect(store.getSnapshot().worktrees.find(one => one.path === at(other).path)?.chat?.title).toBe('Hold the summary upright')
  expect(sessionKey(AGENT, made.id)).not.toBe(PREVIEW_SESSION_KEY)
})

it('keeps the newest list of worktrees when an older one answers last', async () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), desk, { worktrees: [], workspace: { path: ROOT, name: 'storefront', lastOpenedAt: 1 } })
  const answers: ((trees: readonly Worktree[]) => void)[] = []
  store.transport.request = (() => new Promise((resolve) => { answers.push(resolve) })) as never
  const older = store.loadWorktrees(), newer = store.loadWorktrees()
  answers[1]!(TREES)
  await newer
  answers[0]!(TREES.slice(0, 1))
  await older
  expect(store.getSnapshot().worktrees).toEqual(TREES)
})

const lane = 'lane-0c5e2f7d-53ea-4c1e-9a77-1a10b090c229'
it('names the folder a request is about for its chat, with the folder on hover', async () => {
  const approval = { id: 'a', type: 'command', command: 'pnpm test', cwd: at(id).path, options: [] } as unknown as AppSnapshot['approvals'][number]['approval']
  const Asked = () => {
    const answers = useNeedsYouAnswers({ room: 'room', execution: null, cards: [], pickAttempt: () => {} })
    return <NeedsYouRow item={{ kind: 'approval', summary: 'Run a command', card: null, seat: null, approval: approval.id, sessionKey: PREVIEW_SESSION_KEY } as unknown as NeedsYouItem} name="Reviewer" answers={answers} />
  }
  const container = await show(previewStore({ ...seed, ...desk, approvals: [{ key: PREVIEW_SESSION_KEY, approval }] } as unknown as AppSnapshot), <Asked />)
  const folder = container.querySelector(`[title="${at(id).path}"]`)
  expect(folder?.textContent).toContain('Try the payment again')
  expect(container.textContent).not.toMatch(/session-[0-9a-f]{8}/)
})

it('names a seat’s folder and branch for its chat or Team, with their own names on hover', async () => {
  const seat = { id: 'seat', agent: null, role: null, seatLabel: 'Sample', board: null, passedOver: [], standing: { kind: 'unknown' }, ceiling: null, openedAt: 1, closed: null, restored: null, attachments: [],
    session: { runtime: AGENT, sessionId: 's' }, checkout: { ...at(id), cwd: at(id).path, project: ROOT, head: 'b'.repeat(40) } } as unknown as Parameters<typeof SeatRecordView>[0]['seat']
  const container = await show(previewStore({ ...seed, ...desk } as AppSnapshot), <SeatRecordView seat={seat} presentation="content" />)
  expect(container.textContent).toContain('Try the payment again')
  expect(container.textContent).not.toMatch(/session-[0-9a-f]{8}/)
  expect(container.querySelector(`[title*="${at(id).branch}"]`)).not.toBeNull()
  // A lane nothing names is a worktree, not an id.
  const nameless = { ...seat, checkout: { ...seat.checkout, cwd: `/desk/worktrees/storefront-1a/${lane}`, branch: `harnessdesk/${lane}` } }
  const other = await show(previewStore({ ...seed, ...desk } as AppSnapshot), <SeatRecordView seat={nameless} presentation="content" />)
  expect(other.textContent).not.toMatch(/lane-[0-9a-f]{8}/)
})
