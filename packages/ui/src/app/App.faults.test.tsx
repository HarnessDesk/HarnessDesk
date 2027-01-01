import { act, lazy } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { itemId, turnId, type Approval, type Session } from '@harnessdesk/protocol'

/**
 * One thing that cannot be drawn costs that thing, never the window.
 *
 * The whole app is mounted, and one part of it is made to throw: a message, a
 * card that asks, the sidebar, a tool, a page, a dialog.
 */
const SECRET = 'UNDRAWABLE words of a message, at /work/demo and https://example.com/private'
const broken = vi.hoisted(() => ({ parts: new Set<string>() }))
const breaks = vi.hoisted(() => (part: string) => { if (broken.parts.has(part)) throw new TypeError('UNDRAWABLE words of a message, at /work/demo and https://example.com/private') })

vi.mock('../components/Markdown', async original => {
  const own = await original<typeof import('../components/Markdown')>()
  return { ...own, Markdown: (props: Parameters<typeof own.Markdown>[0]) => {
    if (props.text.includes('UNDRAWABLE')) throw new TypeError(props.text)
    return <own.Markdown {...props} />
  } }
})
vi.mock('../components/ConversationMap', () => ({ ConversationMap: () => { breaks('transcript'); return null } }))
vi.mock('../components/Composer', async original => {
  const own = await original<typeof import('../components/Composer')>()
  return { ...own, Composer: (props: Parameters<typeof own.Composer>[0]) => { breaks('composer'); return <own.Composer {...props} /> } }
})
vi.mock('../components/SessionBars', async original => {
  const own = await original<typeof import('../components/SessionBars')>()
  return { ...own, JobsBar: () => { breaks('bars'); return <own.JobsBar /> } }
})
vi.mock('../components/use-conversation-top-bar', async original => {
  const own = await original<typeof import('../components/use-conversation-top-bar')>()
  return { ...own, useConversationTopBar: (...words: Parameters<typeof own.useConversationTopBar>) => { breaks('conversation'); return own.useConversationTopBar(...words) } }
})
vi.mock('../components/Sidebar', async original => {
  const own = await original<typeof import('../components/Sidebar')>()
  return { ...own, Sidebar: () => { breaks('sidebar'); return <nav>Every conversation</nav> } }
})
vi.mock('../components/Settings', async original => ({ ...await original<object>(), Settings: () => { breaks('settings'); return <p>Settings page</p> } }))
vi.mock('../components/NewWorktree', async original => {
  const { Dialog } = await import('../design')
  const Inside = () => { breaks('dialog content'); return <p>Name the worktree</p> }
  return { ...await original<object>(), NewWorktree: ({ onClose }: { onClose: () => void }) => {
    breaks('dialog')
    return <Dialog title="New worktree" onClose={onClose} footer={<button>Create</button>}><Inside /></Dialog>
  } }
})
vi.mock('../design', async original => ({ ...await original<object>(), Toaster: () => null }))
import { StoreProvider } from '../state/context'
import { previewStore, PREVIEW_SESSION_KEY as KEY } from '../preview/harness'
import { show } from '../state/layout'
import { App } from './App'
import { MAIN_PAGE_ENTRIES } from './main-page-entries'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLDivElement, root: Root
beforeEach(() => {
  broken.parts.clear()
  sessionStorage.clear()
  // Reading one custom property costs jsdom a walk of every sheet; nothing here is about size.
  const bare = document.createElement('div').style
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => bare)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box, { onUncaughtError: () => {}, onCaughtError: () => {} })
})
afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks() })

const settle = () => act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 30)) })
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLButtonElement>('button')]
  .find(one => (one.getAttribute('aria-label') ?? one.textContent) === name)
const said = () => [...document.querySelectorAll('[data-slot="fault"]')].map(one => one.textContent)
const message = () => box.querySelector<HTMLTextAreaElement>('[data-slot="workbench-main"] textarea')!
const type = (words: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(message(), words)
  message().dispatchEvent(new Event('input', { bubbles: true }))
})

const asked0 = { sessionId: 's1', requestedAt: 1, actions: [], options: [
  { id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Reject', intent: 'deny' },
] }

/** A chat still running, with one answer that cannot be drawn beside one that can. */
const open = async (over: Parameters<typeof previewStore>[0] = {}) => {
  const store = previewStore({ approvals: [], ...over })
  const now = store.getSnapshot()
  const session = {
    ...now.sessions.get(KEY)!, status: { type: 'running' },
    turns: [{ id: turnId('t-1'), status: 'inProgress', startedAt: 1, items: [
      { id: itemId('u-1'), type: 'userMessage', content: [{ type: 'text', text: 'Look at the build' }] },
      { id: itemId('a-1'), type: 'assistantMessage', text: 'The build is green.' },
    ] }],
  } as unknown as Session
  const main = show(now.workbench.main, now.workbench.main.focused, { kind: 'conversation', session: KEY })
  store.patch({ layout: main, workbench: { ...now.workbench, main }, sessions: new Map(now.sessions).set(KEY, session) })
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  await settle()
  const answer = (text: string) => act(() => store.patch({ sessions: new Map(store.getSnapshot().sessions).set(KEY, {
    ...session, turns: [{ ...session.turns[0]!, items: [...session.turns[0]!.items.slice(0, 1), { id: itemId('a-1'), type: 'assistantMessage', text }] }],
  } as Session) }))
  return { store, answer }
}

it('keeps the rest of the chat, and what was typed, when one message cannot be drawn', async () => {
  const { answer } = await open()
  type('Half a sentence I')
  const field = message()
  answer(SECRET)
  expect(said()).toEqual(['This part couldn’t be shown.Try again'])
  expect(box.textContent).toContain('Look at the build')
  expect(box.textContent).toContain('Every conversation')
  expect(message()).toBe(field)
  expect(field.value).toBe('Half a sentence I')
})

it('keeps the composer when the transcript around the messages cannot be drawn', async () => {
  const { store } = await open()
  type('Half a sentence I')
  const field = message()
  broken.parts.add('transcript')
  act(() => store.patch({}))
  expect(said()).toEqual(['This part couldn’t be shown.Try again'])
  expect(message()).toBe(field)
  expect(field.value).toBe('Half a sentence I')
  broken.parts.clear()
  act(() => button('Try again')!.click())
  expect(said()).toEqual([])
  expect(box.textContent).toContain('The build is green.')
})

it('leaves the chat when the sidebar cannot be drawn, and draws it again on Try again', async () => {
  const { store } = await open()
  broken.parts.add('sidebar')
  act(() => store.patch({}))
  expect(said()).toEqual(['This part couldn’t be shown.Try again'])
  expect(box.textContent).toContain('The build is green.')
  broken.parts.clear()
  act(() => button('Try again')!.click())
  expect(box.textContent).toContain('Every conversation')
})

it('leaves the window when a Settings page cannot be drawn, and another page tries again by itself', async () => {
  const { store } = await open()
  const work = store.getSnapshot().workbench.navigation.current
  type('Half a sentence I')
  broken.parts.add('settings')
  await act(async () => store.patch({ workbench: { ...store.getSnapshot().workbench, navigation: { ...store.getSnapshot().workbench.navigation,
    current: { kind: 'settings', route: { kind: 'section', section: 'general', focus: null } } } } }))
  await settle()
  expect(said()).toEqual(['This part couldn’t be shown.Try again'])
  broken.parts.clear()
  await act(async () => store.patch({ workbench: { ...store.getSnapshot().workbench, navigation: { ...store.getSnapshot().workbench.navigation,
    current: { kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } } } } }))
  await settle()
  expect(said()).toEqual([])
  expect(box.textContent).toContain('Settings page')
  await act(async () => store.patch({ workbench: { ...store.getSnapshot().workbench, navigation: { ...store.getSnapshot().workbench.navigation, current: work } } }))
  await settle()
  expect(message().value).toBe('Half a sentence I')
})

/** The desk's own question, which stands in the dock over the composer. */
const push = { ...asked0, id: 'gw', type: 'permission', gateway: true, summary: 'Push the branch' } as unknown as Approval

for (const part of ['composer', 'bars', 'conversation']) it(`keeps the desk’s question and Stop when the ${part} cannot be drawn`, async () => {
  const { store } = await open()
  const respond = vi.fn(async () => undefined), interrupt = vi.fn(async () => undefined)
  store.respondToApproval = respond as unknown as typeof store.respondToApproval
  store.interrupt = interrupt as unknown as typeof store.interrupt
  type('Half a sentence I')
  await act(async () => store.patch({ approvals: [{ key: KEY, approval: push }] }))
  broken.parts.add(part)
  act(() => store.patch({}))
  await settle()
  expect(said()).toEqual(['This part couldn’t be shown.Try again'])
  const cards = [...document.querySelectorAll<HTMLElement>('[data-slot="approval-card"]')]
  expect(cards).toHaveLength(1)
  expect(cards[0]!.textContent).toContain('Push the branch')
  if (part !== 'conversation') expect(box.textContent).toContain('The build is green.')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  const stop = [...box.querySelectorAll<HTMLButtonElement>('[data-slot="workbench-main"] button')].filter(one => /^Stop/.test(one.getAttribute('aria-label') ?? one.textContent ?? ''))
  expect(stop).toHaveLength(1)
  await act(async () => stop[0]!.click())
  expect(interrupt).toHaveBeenCalledWith(KEY, 't-1')
  await act(async () => [...cards[0]!.querySelectorAll('button')].find(one => one.textContent!.startsWith('Allow'))!.click())
  expect(respond).toHaveBeenCalled()
  broken.parts.clear()
  act(() => button('Try again')!.click())
  expect(message().value).toBe('Half a sentence I')
})

it('offers a reload for a page whose file is gone after an update', async () => {
  const { store } = await open()
  const own = MAIN_PAGE_ENTRIES.dashboard!
  const Gone = lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/page.js')))
  MAIN_PAGE_ENTRIES.dashboard = () => <Gone />
  try {
    await act(async () => store.patch({ workbench: { ...store.getSnapshot().workbench, navigation: { ...store.getSnapshot().workbench.navigation,
      current: { kind: 'dashboard', view: 'overview', scope: null } } } }))
    await settle()
    expect(said()).toEqual(['This part couldn’t be shown.Reload'])
    expect(box.textContent).toContain('Every conversation')
  } finally { MAIN_PAGE_ENTRIES.dashboard = own }
})

it('gives back what was typed after a reload', async () => {
  await open()
  type('Half a sentence I')
  act(() => root.unmount())
  window.dispatchEvent(new Event('pagehide'))
  root = createRoot(box)
  await open()
  expect(message().value).toBe('Half a sentence I')
})

for (const part of ['dialog', 'dialog content']) it(`closes a ${part} that cannot be drawn, and gives the keyboard back`, async () => {
  const { store } = await open()
  const close = vi.fn(() => store.patch({ newWorktreeFor: null }))
  store.askNewWorktree = close as typeof store.askNewWorktree
  message().focus()
  expect(document.activeElement).toBe(message())
  broken.parts.add(part)
  await act(async () => store.patch({ newWorktreeFor: '/work/demo' }))
  await settle()
  const dialog = document.querySelector<HTMLElement>('[role="dialog"][data-slot="dialog-content"]')!
  expect(dialog.textContent).toContain('This part couldn’t be shown.')
  // Nothing is answered from a dialog nobody could read.
  expect(button('Create', dialog)).toBeUndefined()
  expect(box.textContent).toContain('The build is green.')
  act(() => button('Close', dialog)!.click())
  await settle()
  expect(close).toHaveBeenCalledWith(null)
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull()
  expect(document.activeElement).toBe(message())
})

/** The change list is missing, so the card's own body throws. */
const asked = { ...asked0, id: 'ask-1', type: 'fileChange', changes: null } as unknown as Approval

it('keeps a request that cannot be drawn in its place, with no way to allow it, and Stop working', async () => {
  const { store } = await open()
  const respond = vi.fn(async () => undefined), interrupt = vi.fn(async () => undefined)
  store.respondToApproval = respond as unknown as typeof store.respondToApproval
  store.interrupt = interrupt as unknown as typeof store.interrupt
  type('Half a sentence I')
  await act(async () => store.patch({ approvals: [{ key: KEY, approval: asked }] }))
  await settle()
  const card = document.querySelector<HTMLElement>('[data-slot="conversation-dock"] [data-slot="approval-card"]')!
  expect(card.textContent).toContain('This request couldn’t be shown.')
  expect([...card.querySelectorAll('button')].map(one => one.textContent)).toEqual(['Try again'])
  // Its keys answer nothing either.
  for (const key of ['1', '2', 'Enter', 'Escape']) act(() => { card.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  expect(respond).not.toHaveBeenCalled()
  expect(card.isConnected).toBe(true)
  expect(store.getSnapshot().approvals).toHaveLength(1)
  expect(message().value).toBe('Half a sentence I')
  const stop = [...box.querySelectorAll<HTMLButtonElement>('[data-slot="workbench-main"] button')].find(one => /^Stop/.test(one.getAttribute('aria-label') ?? one.textContent ?? ''))!
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  await act(async () => stop.click())
  expect(interrupt).toHaveBeenCalled()
  // The next request is a new question, and is asked.
  await act(async () => store.patch({ approvals: [{ key: KEY, approval: { ...asked, id: 'ask-2', type: 'command', command: 'make test', cwd: '/work/demo' } as unknown as Approval }] }))
  await settle()
  expect(document.querySelector('[data-slot="conversation-dock"] [data-slot="approval-card"]')?.textContent).toContain('make test')
})

it.each(['loading', 'conversation', 'composer', 'copy', 'missing folder'] as const)('has exactly one answerable dock when the chat is %s', async state => {
  const { store } = await open()
  const respond = vi.fn(async () => ({ ok: true }))
  store.respondToApproval = respond as unknown as typeof store.respondToApproval
  const snapshot = store.getSnapshot()
  const sessions = new Map(snapshot.sessions)
  if (state === 'loading') sessions.delete(KEY)
  else if (state === 'copy') sessions.set(KEY, { ...sessions.get(KEY)!, continueFromCopy: true })
  else if (state !== 'missing folder') broken.parts.add(state)
  const foldersGone = state === 'missing folder' ? new Map([[sessions.get(KEY)!.cwd, 'This folder is gone.']]) : snapshot.foldersGone
  const approval = { ...asked0, id: 'still-asking', type: 'command', command: 'make test', cwd: '/work/demo' } as unknown as Approval
  await act(async () => store.patch({ sessions, foldersGone, approvals: [{ key: KEY, approval }] }))
  await settle()
  const cards = box.querySelectorAll<HTMLElement>('[data-slot="conversation-dock"] [data-slot="approval-card"]')
  expect(cards).toHaveLength(1)
  expect(box.querySelectorAll('[data-slot="approval-card"]')).toHaveLength(1)
  expect(message()).toBeNull()
  act(() => button('Allow once', cards[0])!.click())
  expect(respond).toHaveBeenCalledExactlyOnceWith(KEY, 'still-asking', { type: 'option', optionId: 'yes' })
})
