import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, unsentPrint, unsentText, type RuntimeInfo, type Session, type SessionKey, type UnsentMessage } from '@harnessdesk/protocol'

import { Composer } from '../components/Composer'
import { FrontDoor } from '../components/FrontDoor'
import { PaneProvider, StoreProvider } from './context'
import { LEAD_DRAFT_KEY, newSessionDraftKey, teamDraftKey } from './drafts'
import { AppStore } from './store'
import { focusedMount } from './workbench'

/**
 * What a person wrote and did not send, over a quit. A window's own storage
 * goes with the window, so the desk has it: the desk here outlives its windows.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AGENT = runtimeId('test-agent')
const PROJECT = { path: '/project-a', name: 'Project A', lastOpenedAt: 1 }
const one = sessionKey(AGENT, sessionId('one')), two = sessionKey(AGENT, sessionId('two'))
const runtime = { id: AGENT, name: 'Test agent', capabilities: {}, presentation: { name: 'Test agent' } } as unknown as RuntimeInfo
const chat = (id: string) => ({ id: sessionId(id), runtime: AGENT, cwd: PROJECT.path, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, turns: [], itemsLoaded: true }) as unknown as Session

let desk: Map<string, UnsentMessage['draft']>
/** Holds the desk's answer about what it kept back until it is let go. */
let slow: Promise<void> | null
let down: boolean | 'on the way'
/** The desk takes what it is told, and its answer never comes. */
let unheard: boolean
/** The boxes the desk let go of, as the host remembers them. */
let gone: Set<string>
let windows: Root[]

beforeEach(() => {
  sessionStorage.clear()
  desk = new Map(); slow = null; down = false; unheard = false; gone = new Set(); windows = []
})
afterEach(() => {
  for (const root of windows) act(() => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

type Handlers = { onStatus(status: string): void }
const handlers = (store: AppStore) => (store.transport as unknown as { handlers: Handlers }).handlers
const settle = (ms = 0) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })

/** A window as the app opens one: nothing of its own in storage. */
const open = async (before = () => {}): Promise<AppStore> => {
  sessionStorage.clear()
  before()
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { key: string; draft: UnsentMessage['draft'] | null; again?: true; over?: readonly string[] }) => {
    if (down) throw Object.assign(new Error('The connection closed.'), down === 'on the way' ? { unanswered: true } : {})
    if (method === 'app/unsent/get') { const kept = [...desk].map(([key, draft]) => ({ key, draft })); await slow; return kept }
    const held = desk.get(params.key), print = (one: object | null) => one && unsentPrint(unsentText(one))
    if (method === 'app/unsent/keep' && (held ? (params.again || !params.draft) && !params.over!.includes(print(held)!) : params.again && gone.has(params.key) && params.over![0] === print(params.draft))) return { kept: false, gone: true }
    if (method === 'app/unsent/keep') { gone[params.draft ? 'delete' : 'add'](params.key); if (params.draft) desk.set(params.key, JSON.parse(JSON.stringify(params.draft))); else desk.delete(params.key); if (unheard) throw Object.assign(new Error('The connection closed.'), { unanswered: true }); return { kept: true } }
    return []
  }) as never)
  Object.assign(store.getSnapshot(), {
    runtimes: [runtime], activeRuntime: AGENT, health: { state: 'ready' }, workspace: PROJECT, workspaces: [PROJECT],
    sessions: new Map([[one, chat('one')], [two, chat('two')]]),
  })
  handlers(store).onStatus('open')
  if (!slow) await settle()
  return store
}

const show = (store: AppStore, page: ReactNode): { field(): HTMLTextAreaElement; type(words: string, label?: string): void } => {
  const container = document.body.appendChild(document.createElement('div')), root = createRoot(container)
  windows.push(root)
  act(() => root.render(<StoreProvider store={store}>{page}</StoreProvider>))
  const field = (label?: string) => document.querySelector<HTMLTextAreaElement>(label ? `[aria-label="${label}"]` : 'textarea')!
  return {
    field,
    type: (words, label) => act(() => {
      const target = field(label)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target) as object, 'value')!.set!.call(target, words)
      target.dispatchEvent(new Event('input', { bubbles: true }))
    }),
  }
}
const box = (store: AppStore, key: SessionKey | null) =>
  <PaneProvider scope={{ paneId: focusedMount(store.getSnapshot().workbench), view: { kind: 'conversation', session: key }, sessionKey: key }}><Composer onChooseProject={() => {}} /></PaneProvider>
/** The window goes with the app: what it wrote a moment ago has had its beat. */
const quit = async (): Promise<void> => {
  await settle(300)
  for (const root of windows.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
}

it.each([['a chat', one], ['New session', null]])('words written in %s are in its box after a quit, and gone from the desk once cleared', async (_where, key) => {
  show(await open(), box(await open(), key)).type('half a sentence')
  await quit()
  const again = await open(), page = show(again, box(again, key))
  expect(page.field().value).toBe('half a sentence')
  expect(again.drafts.live(two)).toBeNull()
  page.type('')
  await settle()
  expect(desk.size).toBe(0)
  await quit()
  const third = await open()
  expect(show(third, box(third, key)).field().value).toBe('')
})

it('a box drawn before the desk has answered gets its words then, and never over what is typed meanwhile', async () => {
  desk.set(one, { live: { text: 'from before', attachments: [] }, recoverable: [] })
  desk.set(two, { live: { text: 'from before', attachments: [] }, recoverable: [] })
  let answer!: () => void
  slow = new Promise(resolve => { answer = resolve })
  const store = await open(), first = show(store, box(store, one))
  expect(first.field().value).toBe('')
  store.drafts.setLive(two, { text: 'typed at once', attachments: [] })
  await act(async () => { answer(); await slow })
  await settle(300)
  expect(first.field().value).toBe('from before')
  expect(store.drafts.live(two)?.text).toBe('typed at once')
  expect(store.drafts.recoverable(two).map(entry => entry.text)).toEqual(['from before'])
  expect(desk.get(two)).toMatchObject({ live: { text: 'typed at once' }, recoverable: [{ text: 'from before' }] })
})

it('the Lead’s box, a Team’s and a message that was refused are kept as well', async () => {
  const store = await open()
  store.drafts.setLive(LEAD_DRAFT_KEY, { text: 'to the Lead', attachments: [] })
  store.drafts.setLive(teamDraftKey('room'), { text: 'to one of you', attachments: [], to: [one], names: { [one]: 'Ada' } })
  store.drafts.addRecoverable(two, { text: 'refused', attachments: [{ name: 'a.ts', path: '/project-a/a.ts', kind: 'file' }], detail: 'The agent refused it.' })
  await quit()
  const again = await open()
  expect(again.drafts.live(LEAD_DRAFT_KEY)?.text).toBe('to the Lead')
  expect(again.drafts.live(teamDraftKey('room'))).toMatchObject({ text: 'to one of you', to: [one], names: { [one]: 'Ada' } })
  expect(again.getSnapshot().recoverableDrafts.get(two)?.map(entry => entry.text)).toEqual(['refused'])
})

it('words sent while the desk was away do not come back', async () => {
  const store = await open()
  store.drafts.setLive(one, { text: 'sent meanwhile', attachments: [] })
  await settle(300)
  expect(desk.size).toBe(1)
  down = true
  handlers(store).onStatus('reconnecting')
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  down = false
  handlers(store).onStatus('open')
  await settle()
  expect([store.drafts.live(one), desk.size]).toEqual([null, 0])
})

it('words another window sent do not come back from this one, and what is written here next is kept', async () => {
  const first = await open()
  first.drafts.setLive(one, { text: 'sent there', attachments: [] })
  await settle(300)
  const store = await open(), notice = vi.spyOn(store, 'infoNotice')
  expect(store.drafts.live(one)?.text).toBe('sent there')
  first.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  for (let times = 0; times < 2; times += 1) {
    handlers(store).onStatus('reconnecting')
    handlers(store).onStatus('open')
    await settle()
    expect(desk.size).toBe(0)
  }
  expect(notice).not.toHaveBeenCalled()
  store.drafts.setLive(one, { text: 'sent there, and more', attachments: [] })
  await settle(300)
  expect(desk.get(one)).toMatchObject({ live: { text: 'sent there, and more' } })
})

/** This window's own storage as it is now: what the same window finds when it is loaded again. */
const stored = (): (() => void) => {
  const kept = Object.entries({ ...sessionStorage }) as [string, string][]
  return () => { for (const [name, value] of kept) sessionStorage.setItem(name, value) }
}

it('a window that was loaded again does not bring back what another one sent', async () => {
  const first = await open()
  first.drafts.setLive(one, { text: 'sent there', attachments: [] })
  await settle(300)
  const other = stored()
  first.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  const store = await open(other)
  expect([store.drafts.live(one)?.text, desk.size]).toEqual(['sent there', 0])
  store.drafts.setLive(one, { text: '', attachments: [] })
  store.drafts.setLive(one, { text: 'sent there', attachments: [] })
  await settle(300)
  expect(desk.get(one)).toMatchObject({ live: { text: 'sent there' } })
})

it.each(['connects again', 'is loaded again'])('a window that %s with its old words leaves the newer ones another window wrote', async (how) => {
  const first = await open()
  first.drafts.setLive(one, { text: 'old words', attachments: [] })
  await settle(300)
  let store = await open()
  expect(store.drafts.live(one)?.text).toBe('old words')
  const other = stored()
  first.drafts.setLive(one, { text: 'old words, and newer ones', attachments: [] })
  await settle(300)
  if (how === 'is loaded again') store = await open(other)
  for (let times = 0; times < 2; times += 1) {
    handlers(store).onStatus('reconnecting')
    handlers(store).onStatus('open')
    await settle()
    expect(desk.get(one)).toMatchObject({ live: { text: 'old words, and newer ones' } })
  }
  store.drafts.setLive(one, { text: 'written here since', attachments: [] })
  await settle(300)
  expect(desk.get(one)).toMatchObject({ live: { text: 'written here since' } })
})

it.each(['with a refused message beside it', 'whose last answer from the desk was lost'])('an old draft %s leaves the newer words of another window after a reload', async (kind) => {
  const store = await open()
  if (kind.includes('refused')) {
    store.drafts.addRecoverable(one, { text: 'refused', attachments: [{ name: 'a.ts', path: '/project-a/a.ts', kind: 'file' }], detail: 'The agent refused it.' })
    await settle(300)
  } else unheard = true
  store.drafts.setLive(one, { text: 'old words', attachments: [] })
  await settle(300)
  const own = stored()
  unheard = false
  const other = await open()
  other.drafts.setLive(one, { text: 'old words, and newer ones', attachments: [] })
  await settle(300)
  const again = await open(own)
  expect(again.drafts.live(one)?.text).toBe('old words')
  expect(desk.get(one)).toMatchObject({ live: { text: 'old words, and newer ones' } })
})

it('words written after a send and lost on the way are on the desk once it is back', async () => {
  const store = await open()
  store.drafts.setLive(one, { text: 'sent', attachments: [] })
  await settle(300)
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  down = 'on the way'
  store.drafts.setLive(one, { text: 'the next message', attachments: [] })
  await settle(300)
  down = false
  handlers(store).onStatus('reconnecting')
  handlers(store).onStatus('open')
  await settle()
  expect(desk.get(one)).toMatchObject({ live: { text: 'the next message' } })
})

it('words put back to what they were after an answer was lost leave what another window wrote since', async () => {
  const store = await open()
  store.drafts.setLive(one, { text: 'go', attachments: [] })
  await settle(300)
  unheard = true
  store.drafts.setLive(one, { text: 'go now', attachments: [] })
  await settle(300)
  unheard = false
  handlers(store).onStatus('reconnecting')
  store.drafts.setLive(one, { text: 'go', attachments: [] })
  handlers(store).onStatus('open')
  await settle(300)
  expect(desk.get(one)).toMatchObject({ live: { text: 'go' } })
  const other = await open()
  other.drafts.setLive(one, { text: 'go now', attachments: [] })
  await settle(300)
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  expect(desk.get(one)).toMatchObject({ live: { text: 'go now' } })
})

it('the same words told twice, with others between, leave what another window wrote before the last answer came', async () => {
  const store = await open(), answers: (() => void)[] = [], request = store.transport.request
  store.transport.request = (async (...asked: Parameters<typeof request>) => {
    const answer = await request.apply(store.transport, asked)
    if (asked[0] === 'app/unsent/keep') await new Promise<void>(go => answers.push(go))
    return answer
  }) as never
  for (const text of ['go', 'go now', 'go later', 'go']) {
    store.drafts.setLive(one, { text, attachments: [] })
    await settle(300)
  }
  expect(answers).toHaveLength(4)
  for (const answered of answers.slice(0, 3)) { answered(); await settle() }
  const other = await open()
  other.drafts.setLive(one, { text: 'go now', attachments: [] })
  await settle(300)
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  expect(desk.get(one)).toMatchObject({ live: { text: 'go now' } })
})

it('a message sent beside one under Restore is gone from the desk, whatever number another window gave that one', async () => {
  const store = await open(), refused = (text: string) => store.drafts.addRecoverable(one, { text, attachments: [], detail: 'The agent refused it.' })
  store.drafts.removeRecoverable(one, refused('an earlier one')!.id)
  refused('refused')
  store.drafts.setLive(one, { text: 'hello', attachments: [] })
  await settle(300)
  const other = await open()
  expect(other.drafts.live(one)?.text).toBe('hello')
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  expect(desk.get(one)?.['live']).toBeUndefined()
  expect(desk.get(one)).toMatchObject({ recoverable: [{ text: 'refused' }] })
})

it.each(['', ' while another waits under Restore'])('a message sent in one window%s leaves the paragraph another one added to it', async (waits) => {
  const store = await open()
  if (waits) store.drafts.addRecoverable(one, { text: 'refused', attachments: [], detail: 'The agent refused it.' })
  store.drafts.setLive(one, { text: 'the same words', attachments: [] })
  await settle(300)
  const other = await open()
  other.drafts.setLive(one, { text: 'the same words, and a paragraph', attachments: [] })
  await settle(300)
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  handlers(store).onStatus('reconnecting')
  handlers(store).onStatus('open')
  await settle()
  expect(desk.get(one)).toMatchObject({ live: { text: 'the same words, and a paragraph' } })
  expect([store, other].map(window => window.drafts.live(one)?.text)).toEqual([undefined, 'the same words, and a paragraph'])
  other.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  expect(desk.get(one)?.['live']).toBeUndefined()
  expect(desk.size).toBe(waits ? 1 : 0)
})

it('words sent before the desk has answered for them are gone from it all the same', async () => {
  const store = await open()
  store.drafts.setLive(one, { text: 'half', attachments: [] })
  await settle(300)
  unheard = true
  store.drafts.setLive(one, { text: 'half a sentence', attachments: [] })
  await settle(300)
  expect(desk.get(one)).toMatchObject({ live: { text: 'half a sentence' } })
  unheard = false
  store.drafts.setLive(one, { text: 'half a sentence, whole', attachments: [] })
  store.drafts.setLive(one, { text: '', attachments: [] })
  await settle()
  expect(desk.size).toBe(0)
})

it('what was typed while the desk was away is kept after the window is loaded again', async () => {
  const store = await open()
  store.drafts.setLive(one, { text: 'before', attachments: [] })
  await settle(300)
  down = true
  handlers(store).onStatus('reconnecting')
  store.drafts.setLive(one, { text: 'before, and a paragraph more', attachments: [] })
  await settle(300)
  const own = stored()
  down = false
  await open(own)
  expect(desk.get(one)).toMatchObject({ live: { text: 'before, and a paragraph more' } })
})

it('what was written in New Team is there after a quit, and gone once New Team lets it go', async () => {
  const task = 'What should they do?', store = await open()
  const page = <FrontDoor context={{ kind: 'project', root: PROJECT.path }} onClose={() => {}} onStarted={() => {}} />
  show(store, page)
  await settle()
  act(() => [...document.querySelectorAll('button')].find(each => /Just a Team/.test(each.textContent ?? ''))?.click())
  await settle()
  const written = show(store, <></>)
  written.type('Fix the cart', task)
  await quit()
  const again = await open(), reopened = show(again, page)
  await settle()
  act(() => [...document.querySelectorAll('button')].find(each => /Just a Team/.test(each.textContent ?? ''))?.click())
  await settle()
  expect(document.querySelector<HTMLTextAreaElement>(`[aria-label="${task}"]`)!.value).toBe('Fix the cart')
  reopened.type('', task)
  await settle()
  expect(desk.size).toBe(0)
})

it('a new session draft is kept by its project', async () => {
  const store = await open()
  store.drafts.setLive(newSessionDraftKey(store.getSnapshot()), { text: 'for project A', attachments: [] })
  await quit()
  expect([...desk.keys()]).toEqual([expect.stringContaining('/project-a')])
})
