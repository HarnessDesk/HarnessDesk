import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, type SessionSummary, type TranscriptHit } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { CommandPalette } from './CommandPalette'

/**
 * Among entries of one kind, the title typed in full comes first, then the
 * titles that begin with it, then the rest, whatever a match inside the
 * transcript adds. Enter runs the first row, so an exact title in third place
 * opened another chat.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const openSession = vi.fn(async (_id: string, _options?: unknown) => {})

beforeEach(() => {
  localStorage.clear()
  openSession.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const chat = (id: string, title: string, updatedAt: number): SessionSummary => ({
  id: sessionId(id),
  runtime: runtimeId('fake'),
  title,
  preview: 'a first message',
  cwd: '/repo/app',
  status: { type: 'notLoaded' },
  createdAt: 1,
  updatedAt,
})

/** Mounts over `history`; the chats named in `matched` also match inside their transcript. */
const search = async (query: string, history: readonly SessionSummary[], matched: readonly string[] = [], skills: readonly { name: string }[] = []): Promise<void> => {
  const hits = history.filter(one => matched.includes(one.id))
    .map(summary => ({ summary, line: `we said ${query} here`, start: 8, end: 8 + query.length }) as unknown as TranscriptHit)
  const request = vi.fn(async (method: string) =>
    method === 'transcripts/searchPage' ? { hits, complete: true } : { data: [], nextCursor: null })
  const snapshot = { ...emptySnapshot(), status: 'open', runtimes: [], history, skills } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAgents: async () => {},
    transport: { request },
    openSession,
  } as unknown as AppStore
  const host = { close: () => {}, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  await act(async () => {
    root.render(<StoreProvider store={store}><CommandPalette host={host} /></StoreProvider>)
  })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), query)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
  // Past the 120ms debounce, then let the answers land.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 160)) })
}

const field = (): HTMLInputElement => document.body.querySelector<HTMLInputElement>('[aria-label="Command palette"] input')!
const rows = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
/** The titles of the listed chats, in order. */
const chats = (titles: readonly string[]): (string | undefined)[] => {
  const longestFirst = [...titles].sort((a, b) => b.length - a.length)
  return rows().map(row => longestFirst.find(title => row.textContent?.startsWith(title.trim()))).filter(Boolean)
}
const enter = (): void => act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })

it('puts the exact title first, and Enter opens it, though longer titles are newer and match in their transcripts', async () => {
  const history = [
    chat('page', 'Fix the login page', 30),
    chat('form', 'Fix the login form', 20),
    chat('exact', 'Fix the login', 10),
  ]
  await search('fix the login', history, ['page', 'form'])
  expect(chats(history.map(one => one.title!))).toEqual(['Fix the login', 'Fix the login page', 'Fix the login form'])
  enter()
  expect(openSession.mock.calls[0]?.[0]).toBe('exact')
})

it('ignores case and the spaces at either end, of the words typed and of the title', async () => {
  const history = [chat('page', 'Fix the login page', 30), chat('exact', ' Fix the Login ', 10)]
  await search('  FIX the login ', history, ['page'])
  enter()
  expect(openSession.mock.calls[0]?.[0]).toBe('exact')
})

it('puts titles that begin with the words before titles that only hold them', async () => {
  const history = [chat('inside', 'I fix the login', 30), chat('begins', 'Fix the login page', 20), chat('exact', 'Fix the login', 10)]
  await search('fix the login', history, ['inside'])
  expect(chats(history.map(one => one.title!))).toEqual(['Fix the login', 'Fix the login page', 'I fix the login'])
})

it('lists chats of the same exact title newest first, also when only the older one matches in its transcript', async () => {
  const history = [chat('older', 'Fix the login', 10), chat('newer', 'Fix the login', 20)]
  await search('fix the login', history, ['older'])
  // The top row itself: the highlight stays on the row that led before the transcript answer came.
  act(() => rows()[0]!.click())
  expect(openSession.mock.calls[0]?.[0]).toBe('newer')
})

it('does not lose the exact title behind more longer ones than the list holds', async () => {
  const longer = Array.from({ length: 45 }, (_, at) => chat(`long-${at}`, `Fix the login ${at}`, 100 + at))
  await search('fix the login', [...longer, chat('exact', 'Fix the login', 10)], longer.map(one => one.id))
  expect(rows()).toHaveLength(40)
  enter()
  expect(openSession.mock.calls[0]?.[0]).toBe('exact')
})

it('leaves the order of the kinds alone: an exact action does not move above chats that led', async () => {
  const history = [chat('redesign', 'Dashboard redesign', 10)]
  await search('dashboard', history, ['redesign'])
  expect(rows()[0]?.textContent).toContain('Dashboard redesign')
})

it('leaves slash commands in the order they had', async () => {
  await search('/review', [], [], [{ name: 'review-notes' }, { name: 'review' }])
  expect(rows().slice(0, 2).map(row => /^\/[a-z-]+/.exec(row.textContent ?? '')?.[0])).toEqual(['/review-notes', '/review'])
})

it('opens a chat found by its title as it was left, and one found only inside on the words typed', async () => {
  const history = [chat('exact', 'Fix the login', 10), chat('inside', 'Dashboard redesign', 20)]
  await search('fix the login', history, ['exact', 'inside'])
  enter()
  expect(openSession.mock.calls[0]).toEqual(['exact', expect.objectContaining({ onTranscriptReady: undefined })])
  act(() => rows().find(row => row.textContent?.startsWith('Dashboard redesign'))!.click())
  expect(openSession.mock.calls[1]).toEqual(['inside', expect.objectContaining({ onTranscriptReady: expect.any(Function) })])
})
