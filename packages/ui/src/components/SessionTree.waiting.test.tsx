import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type RuntimeInfo, type SessionSummary, type WorkspaceEntry } from '@harnessdesk/protocol'

import { FRAME, LeftColumnBody } from '../design'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { SessionTree, useConversationOrder } from './SessionTree'

/**
 * A chat that waited for the person in another project than the open one was
 * folded away under "Other projects" with no sign of it, and a project just
 * added was not in the list at all (found in use, 2026-12-29).
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
/** How many rows the column has room for; null where nothing is measured. */
let rowsHigh: number | null

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  rowsHigh = null
  missing = []
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const runtime = runtimeId('demo')
const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
const chat = (id: string, cwd: string, updatedAt = 5) =>
  ({ id: sessionId(id), runtime, title: id, preview: null, cwd, status: { type: 'idle' }, createdAt: 1, updatedAt, archived: false }) as SessionSummary
const folder = (path: string, extra: Partial<WorkspaceEntry> = {}) => ({ path, name: path.slice(1), lastOpenedAt: 1, ...extra }) as WorkspaceEntry
/** A folder the person added with Open Folder. */
const added = (path: string, extra: Partial<WorkspaceEntry> = {}) => folder(path, { added: true, ...extra })
const waitsIn = (...ids: string[]) => ids.map(id => ({ key: sessionKey(runtime, sessionId(id)), approval: { id: `ask-${id}`, type: 'command' } })) as unknown as AppSnapshot['approvals']
const THREE = [chat('note', '/notes', 9), chat('price', '/shop', 7), chat('snake', '/game', 5)]
const stateWith = (history: readonly SessionSummary[], extra: Partial<AppSnapshot> = {}): AppSnapshot => ({
  ...emptySnapshot(), status: 'open', activeRuntime: runtime, runtimes: [info], history, historyIdentity: history,
  workspace: folder('/notes'), workspaces: [folder('/notes')], ...extra,
}) as unknown as AppSnapshot
const prefs = (extra: Partial<AppSnapshot['listPrefs']>) => ({ listPrefs: { ...emptySnapshot().listPrefs, ...extra } })

/** Folders the disk no longer has. */
let missing: readonly string[] = []
let walked: readonly string[] = []
const Walk = () => { walked = useConversationOrder(); return null }

let drawn: AppStore
const draw = async (first: AppSnapshot) => {
  let state = first
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => state, setListPrefs: vi.fn(), forgetFolders: vi.fn(), renameSession: vi.fn(),
    transport: { request: async (method: string, params: { paths: readonly string[] }) => method === 'workspace/locate'
      ? params.paths.map(path => ({ path, state: missing.includes(path) ? 'missing' : 'present', message: '', found: null })) : null },
  } as unknown as AppStore
  drawn = store
  await act(async () => root.render(<StoreProvider store={store}><LeftColumnBody><SessionTree now={20} /></LeftColumnBody><Walk /></StoreProvider>))
  return (next: AppSnapshot) => act(() => { state = next; listeners.forEach(listener => listener()) })
}
const projects = () => [...container.querySelectorAll<HTMLElement>('[data-project-root]')].map(one => one.dataset.projectRoot)
const line = (label: string) => container.querySelector(`button[aria-label="${label}"]`)?.closest('[data-left-row]') ?? null
const mark = (label: string) => line(label)?.querySelector('[data-left-mark]')?.getAttribute('aria-label') ?? null

it('keeps a chat that waits for the person in sight, whatever its project', async () => {
  await draw(stateWith(THREE, { approvals: waitsIn('snake') }))
  expect(projects()).toEqual(['/notes', '/game'])
  expect(mark('snake')).toBe('Waiting for your approval')
  // The other one has nothing to say, so it stays where it was.
  expect(line('price')).toBeNull()
  expect(mark('Other projects')).toBe('1 other project')
  expect(walked).toEqual(['note', 'snake'].map(id => sessionKey(runtime, sessionId(id))))
})

it('keeps a Team that waits in sight too, and needs no second place for a pinned chat', async () => {
  const seat = { ...chat('seat', '/game'), title: 'Seat' }
  const team = { id: 'build', name: 'Build the game', root: '/game', updatedAt: 5, messaging: true, intents: [], channel: [],
    members: [sessionKey(runtime, sessionId('seat'))] }
  await draw(stateWith([...THREE.slice(0, 2), seat, chat('tax', '/tax')], {
    teams: new Map([['build', team]]) as unknown as AppSnapshot['teams'], approvals: waitsIn('seat', 'price'),
    ...prefs({ pinnedSessions: [sessionKey(runtime, sessionId('price'))] }),
  }))
  expect(projects()).toEqual(['/notes', '/game'])
  expect(mark('Room Build the game')).toBe('Needs you')
  expect(line('price')?.closest('[data-sidebar-band="pinned"]')).toBeTruthy()
  expect(mark('Other projects')).toBe('2 other projects')
})

it('says on the folded group that something in it waits while the pointer holds the list, and shows it after', async () => {
  const publish = await draw(stateWith(THREE))
  const tree = container.querySelector<HTMLElement>('[data-region="session-tree"]')!
  act(() => { tree.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: null })) })
  publish(stateWith(THREE, { approvals: waitsIn('snake') }))
  expect(projects()).toEqual(['/notes'])
  expect(mark('Other projects')).toBe('Needs you')
  expect(line('Other projects')?.textContent).toContain('2')
  act(() => { tree.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })
  expect(projects()).toEqual(['/notes', '/game'])
  expect(mark('Other projects')).toBe('1 other project')
})

it('says it on a project the person folded, and on Chats', async () => {
  const history = [...THREE, chat('loose', '/chats/one')]
  await draw(stateWith(history, { approvals: waitsIn('snake', 'loose'), chatsFolderRoots: ['/chats'], ...prefs({ collapsed: ['/game', '/notes'] }) }))
  expect(line('snake')).toBeNull()
  expect(mark('game')).toBe('Needs you')
  expect(mark('notes')).toBeNull()
  expect(mark('Chats')).toBe('Needs you')
})

it('stays as quiet as it was with one project and nothing waiting', async () => {
  await draw(stateWith([chat('note', '/notes')]))
  expect(projects()).toEqual(['/notes'])
  expect(container.querySelector('[data-left-mark]')).toBeNull()
  expect(line('Other projects')).toBeNull()
})

it('lists a project the person added until they remove it, though it has no chat', async () => {
  const saved = ['/notes', '/big', '/bookings', '/labels'].map(path => added(path))
  const publish = await draw(stateWith([chat('note', '/notes')], { workspaces: saved, ...prefs({ othersOpen: true }) }))
  expect(projects().sort()).toEqual(['/big', '/bookings', '/labels', '/notes'])
  expect(mark('Other projects')).toBe('3 other projects')
  // ⌘N starts one in the open project, so only that one may say so.
  expect(container.textContent).not.toContain('No conversations yet')
  publish(stateWith([chat('note', '/notes')], { workspaces: saved.slice(0, 3), ...prefs({ othersOpen: true }) }))
  expect(projects().sort()).toEqual(['/big', '/bookings', '/notes'])
})

it('lists a project with chats once, and no checkout, missing folder, chat folder or folder a chat opened as an added one', async () => {
  const repo = { root: '/shop', worktree: false }
  const saved = [folder('/notes'), added('/shop', { repo }), added('/shop-wt', { repo: { root: '/far', worktree: true } }), added('/gone'),
    added('/old', { requiresOpen: true }), added('/chats/one'), folder('/opened-with-a-chat')]
  await draw(stateWith([chat('note', '/notes'), { ...chat('price', '/shop'), repo }], {
    workspaces: saved, foldersGone: new Map([['/gone', 'gone']]), chatsFolderRoots: ['/chats'], ...prefs({ othersOpen: true }),
  }))
  expect(projects()).toEqual(['/notes', '/shop'])
  expect(line('Other projects')).toBeNull()
})

it('counts an added folder the disk no longer has among the gone ones, where it can be forgotten', async () => {
  missing = ['/gone', '/old']
  await draw(stateWith([chat('note', '/notes'), chat('price', '/shop')], { workspaces: ['/notes', '/gone', '/old', '/big'].map(path => added(path)), ...prefs({ othersOpen: true }) }))
  expect(projects()).toEqual(['/notes', '/shop', '/big'])
  expect(mark('Other projects')).toBe('1 other project')
  await act(async () => { container.querySelector<HTMLElement>('[data-region="gone-folders"] button[aria-label="2 folders are gone"]')!.click() })
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.textContent?.includes('Forget 2 folders'))!.click() })
  expect(drawn.forgetFolders).toHaveBeenCalledWith(['/gone', '/old'])
})

it('folds no project with chats because of added ones without any', async () => {
  await draw(stateWith(THREE.slice(0, 2), { workspaces: ['/notes', '/big', '/labels'].map(path => added(path)) }))
  expect(projects()).toEqual(['/notes', '/shop'])
  expect(mark('Other projects')).toBe('2 other projects')
})

it('lists two clones of one repository once, before either has a chat and after', async () => {
  const clone = (path: string) => ({ repo: { root: path, worktree: false, origin: 'github.com/acme/site' } })
  const workspaces = [folder('/notes'), added('/site', clone('/site')), added('/site-2', clone('/site-2')), added('/other', { repo: { root: '/other', worktree: false, origin: 'github.com/acme/other' } })]
  const publish = await draw(stateWith([chat('note', '/notes')], { workspaces, ...prefs({ othersOpen: true }) }))
  expect(projects()).toEqual(['/notes', '/site', '/other'])
  expect(mark('Other projects')).toBe('2 other projects')
  publish(stateWith([chat('note', '/notes'), { ...chat('banner', '/site-2'), ...clone('/site-2') }], { workspaces, ...prefs({ othersOpen: true }) }))
  expect(projects()).toHaveLength(3)
  // The open one too, while it has no chat.
  publish(stateWith([chat('note', '/notes')], { workspaces, workspace: workspaces[2]!, ...prefs({ othersOpen: true }) }))
  expect(projects()).toEqual(['/site-2', '/notes', '/other'])
})

/** A column `rowsHigh` rows high, whose content is as high as the rows drawn in it. */
const measureColumn = () => {
  const isBody = (element: Element) => element.getAttribute('data-region') === 'sidebar-content'
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) { return isBody(this) && rowsHigh !== null ? rowsHigh * FRAME.rail.rowPitch : 0 })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const bottom = this.parentElement && isBody(this.parentElement) ? this.parentElement.querySelectorAll('[data-left-row]').length * FRAME.rail.rowPitch : 0
    return { top: 0, left: 0, right: 0, width: 0, bottom, height: bottom, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
}
const place = (label: string) => [...container.querySelectorAll('[data-left-row]')].indexOf(line(label)!) + 1

it('makes room for a project that comes up when the open one fills the list', async () => {
  measureColumn(); rowsHigh = 20
  const history = [...Array.from({ length: 40 }, (_, index) => chat(`note ${index}`, '/notes', 100 - index)), chat('price', '/shop', 7), chat('snake', '/game', 5)]
  const publish = await draw(stateWith(history))
  expect(container.querySelectorAll('[data-left-row]')).toHaveLength(20)
  publish(stateWith(history, { approvals: waitsIn('snake') }))
  expect(place('snake')).toBeGreaterThan(0)
  expect(place('Other projects')).toBeLessThanOrEqual(20)
  // It takes what it needs once: what the person opens after that stays open.
  const shown = container.querySelectorAll('[data-left-row]').length
  publish(stateWith([...history], { approvals: waitsIn('snake') }))
  expect(container.querySelectorAll('[data-left-row]')).toHaveLength(shown)
})

it('makes room for one that comes up as another goes, though there are as many as before', async () => {
  measureColumn(); rowsHigh = 20
  const history = [...Array.from({ length: 40 }, (_, index) => chat(`note ${index}`, '/notes', 100 - index)), chat('price', '/shop', 7), chat('snake', '/game', 5),
    ...['rent', 'fuel', 'food', 'fees'].map((id, index) => chat(id, '/tax', 4 - index))]
  const workspaces = ['/notes', '/tax'].map(path => folder(path))
  const publish = await draw(stateWith(history, { workspaces, approvals: waitsIn('price', 'snake') }))
  expect(projects()).toEqual(['/notes', '/shop', '/game'])
  publish(stateWith(history, { workspaces, approvals: waitsIn('snake') }))
  // The one answered goes with the change of project, and the one left behind, with all its rows, stays.
  publish(stateWith(history, { workspace: folder('/tax'), workspaces, approvals: waitsIn('snake') }))
  expect(projects()).toEqual(['/tax', '/notes', '/game'])
  expect(place('snake')).toBeGreaterThan(0)
  expect(place('snake')).toBeLessThanOrEqual(20)
  expect(place('Other projects')).toBeLessThanOrEqual(20)
})

it('makes room for the folded Chats when the first chat without a folder asks', async () => {
  measureColumn(); rowsHigh = 20
  const history = Array.from({ length: 40 }, (_, index) => chat(`note ${index}`, '/notes', 100 - index)), chatsFolderRoots = ['/chats']
  const publish = await draw(stateWith(history, { chatsFolderRoots }))
  expect(container.querySelectorAll('[data-left-row]')).toHaveLength(20)
  publish(stateWith([...history, chat('loose', '/chats/one')], { chatsFolderRoots, approvals: waitsIn('loose') }))
  expect(mark('Chats')).toBe('Needs you')
  expect(line('loose')).toBeNull()
  expect(place('Chats')).toBeLessThanOrEqual(20)
})

const press = (element: Element, type: string) => act(async () => { element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })) })

it('leaves a project where it is while the person types in it or has the keyboard there', async () => {
  const history = [...THREE, chat('apple', '/game', 4)], open = prefs({ othersOpen: true })
  const publish = await draw(stateWith(history, open))
  expect(projects()).toEqual(['/notes', '/shop', '/game'])
  await press(container.querySelector('button[aria-label="apple"]')!, 'contextmenu')
  await press([...document.querySelectorAll('[role^="menuitem"]')].find(one => one.textContent?.startsWith('Rename'))!, 'click')
  await act(async () => { await new Promise(done => setTimeout(done, 60)) })
  const box = container.querySelector('input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'Apples'); box.dispatchEvent(new Event('input', { bubbles: true })) })
  act(() => box.focus())
  publish(stateWith(history, { ...open, approvals: waitsIn('snake') }))
  expect(container.querySelector('input')).toBe(box)
  expect(box.value).toBe('Apples')
  expect(document.activeElement).toBe(box)
  expect(mark('snake')).toBe('Waiting for your approval')
  // Once the keyboard is somewhere else it comes up, without waiting for anything else to happen.
  expect(projects()).toEqual(['/notes', '/shop', '/game'])
  const elsewhere = document.body.appendChild(document.createElement('button'))
  act(() => elsewhere.focus())
  expect(projects()).toEqual(['/notes', '/game', '/shop'])
  elsewhere.remove()
})

it('keeps the project the person came from, and one that came up, until they change project again', async () => {
  const at = (path: string, extra: Partial<AppSnapshot> = {}) => stateWith(THREE, { workspace: folder(path), workspaces: ['/notes', '/shop', '/game'].map(one => folder(one)), ...extra })
  const publish = await draw(at('/notes', { approvals: waitsIn('snake') }))
  expect(projects()).toEqual(['/notes', '/game'])
  // Answered: it does not go under the person's eyes, nor come and go with each request.
  publish(at('/notes'))
  expect(projects()).toEqual(['/notes', '/game'])
  expect(walked).toEqual(['note', 'snake'].map(id => sessionKey(runtime, sessionId(id))))
  publish(at('/game', { activeSessionKey: sessionKey(runtime, sessionId('snake')) }))
  expect(projects()).toEqual(['/game', '/notes'])
  expect(walked).toEqual(['snake', 'note'].map(id => sessionKey(runtime, sessionId(id))))
  publish(at('/shop'))
  expect(projects()).toEqual(['/shop', '/game'])
  expect(mark('Other projects')).toBe('1 other project')
})

it('says on the row whether it is an answer or an approval that is waited for', async () => {
  const asks = (id: string, ...types: string[]) => types.map(type => ({ key: sessionKey(runtime, sessionId(id)), approval: { id: `${id}-${type}`, type } })) as unknown as AppSnapshot['approvals']
  await draw(stateWith([...THREE, chat('apple', '/notes')], { approvals: [...asks('note', 'userInput'), ...asks('snake', 'elicitation', 'command')] }))
  expect(mark('note')).toBe('Waiting for your answer')
  expect(mark('snake')).toBe('Waiting for your approval')
})

it('says on a folded project that something waits before it says that its history has stopped', async () => {
  const captureHealth = new Map([['/game', { project: '/game', state: 'stopped', reason: 'Its history is refused.', nextStep: 'Open it again.' }]]) as unknown as AppSnapshot['captureHealth']
  const folded = prefs({ collapsed: ['/game'], pinned: ['/game'] })
  const publish = await draw(stateWith(THREE, { captureHealth, ...folded }))
  expect(mark('game')).toContain('Its history is refused.')
  publish(stateWith(THREE, { captureHealth, ...folded, approvals: waitsIn('snake') }))
  expect(mark('game')).toBe('Needs you')
})
