import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type GitStatus, type HostResult, type Session } from '@harnessdesk/protocol'

import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { StoreProvider } from '../state/context'
import { DestinationPageScope } from '../panels/destination-page'
import { TopBarOutlet, TopBarProvider } from '../panels/top-bar'
import { lineNotes } from '../lib/line-notes'
import { ChangesReview } from './ChangesReview'

/*
 * What the review page can be narrowed to (the person sent work back once and
 * wanted to read only what was new): everything, what is new since their last
 * message, one commit, what is not committed, what is staged.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}

const START = 'a'.repeat(40), FIRST = 'b'.repeat(40), HEAD = 'c'.repeat(40), OTHER = 'd'.repeat(40)
const key = sessionKey(runtimeId('agent'), sessionId('chat'))
const file = (path: string, line: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n kept\n+${line}\n`

type Parts = Partial<HostResult<'session/reviewParts'>> & Partial<HostResult<'session/reviewSince'>>
type Standing = HostResult<'session/reviewCommit'>['standing']
interface World { standing: Standing; /** Not answered yet. */ waits?: readonly string[];  files: GitStatus['files']; parts: Parts | Error; met?: { sha: string; into: string }; busy: boolean; turn: string; head: string }
let world: World
const COMMITS = [{ sha: HEAD, subject: 'Handle the empty cart' }, { sha: FIRST, subject: 'Add the cart' }]
const fresh = (): World => ({
  files: [], busy: false, turn: 'two', head: HEAD, standing: 'came-in',
  parts: { started: true, marked: true, commits: COMMITS, message: 1, since: { state: 'new', diff: file('src/empty.ts', 'new since then'), unsure: false } },
})

/** What a slow Git still owes; `answerAll` lets it have it. */
let answers: (() => Promise<void>)[] = []
const answerAll = async (): Promise<void> => { delete world.waits; const now = answers; answers = []; await act(async () => { for (const one of now) await one() }); await settle() }
const request = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
  if (world.waits?.includes(method)) return await new Promise(resolve => { answers.push(async () => resolve(await request(method, params))) })
  switch (method) {
    case 'git/status': return { root: '/w', branch: 'task', headSha: world.head, ahead: 0, behind: 0, files: world.files, concluding: null }
    case 'session/reviewBase': return { sha: START, source: 'recorded', ...(world.met ? { met: world.met } : {}) }
    case 'git/isAncestor': return { ancestor: world.parts instanceof Error || !world.parts.rewritten }
    case 'git/diffRange': return { diff: file('src/cart.ts', 'whole cart') + file('src/empty.ts', 'new since then') }
    case 'session/reviewParts': case 'session/reviewSince': if (world.parts instanceof Error) throw world.parts; return { head: world.head, message: 1, merged: [], ...world.parts }
    case 'session/reviewCommit': return { standing: world.standing }
    case 'git/commitPatches': return { commits: (params['shas'] as string[]).map(sha => ({ sha, subject: COMMITS.find(one => one.sha === sha)?.subject ?? 'Somebody else’s commit', diff: file('src/cart.ts', `in ${sha.slice(0, 7)}`) })) }
    case 'git/diff': return { diff: params['staged'] ? file('staged.txt', 'staged line') : params['uncommitted'] ? file('open.txt', 'open line') + file('staged.txt', 'staged line') : file('open.txt', 'open line') }
    case 'walkthrough/read': return { change: null, files: [], state: 'idle', result: null, uncovered: [] }
    default: return {}
  }
})

let container: HTMLDivElement, root: Root
beforeEach(() => {
  world = fresh()
  request.mockClear()
  answers = []
  lineNotes.clear(key)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(() => { act(() => root.unmount()); container.remove() })

const settle = async (): Promise<void> => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }
const show = async (props: { commit?: string; whole?: boolean; active?: boolean; conversation?: boolean } = {}): Promise<AppStore> => {
  const owned = props.conversation !== false
  const snapshot: AppSnapshot = { ...emptySnapshot(), workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    ...(owned ? { activeSessionKey: key, sessions: new Map([[key, { id: sessionId('chat'), runtime: runtimeId('agent'), cwd: '/w',
      turns: [{ id: world.turn, status: world.busy ? 'inProgress' : 'completed', items: [] }], status: { type: world.busy ? 'active' : 'idle' } } as unknown as Session]]) } : {}) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openFile: vi.fn(), notice: vi.fn(), focusView: vi.fn(), returnToWork: vi.fn(),
    selectWork: vi.fn(() => true), transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active={props.active ?? true}>
      <ChangesReview root="/w" returnTo={{ kind: 'conversation', session: owned ? key : null }} commit={props.commit} whole={props.whole} />
    </DestinationPageScope>
    <TopBarOutlet owner="destination:changes-review" fallback={{ place: null, more: () => null }} />
  </TopBarProvider></StoreProvider>))
  await settle()
  return store
}
const trigger = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('[title="Changes views"]')!
const items = async (): Promise<string[]> => {
  await act(async () => trigger().click())
  const labels = [...document.querySelectorAll('[role="menuitemradio"]')].map(node => node.textContent!)
  await act(async () => trigger().click())
  return labels
}
const pick = async (label: string): Promise<void> => {
  await act(async () => trigger().click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent === label)!.click())
  await settle()
}
const shown = (): string[] => [...container.querySelectorAll('[data-review-file]')].map(node => node.getAttribute('data-review-file')!)
const button = (label: string): HTMLButtonElement | undefined => [...container.querySelectorAll('button')].find(node => node.textContent === label)
const ALL = 'Everything since this conversation started', SINCE = 'New since your last message'

it('opens on what is new since the last message, says so, and has the whole one press away', async () => {
  await show()
  expect(trigger().textContent).toBe(SINCE)
  expect(shown()).toEqual(['src/empty.ts'])
  expect(container.textContent).toContain('Only what is new since your last message.')
  await act(async () => button('Show everything')!.click())
  await settle()
  expect(trigger().textContent).toBe(ALL)
  expect(shown()).toEqual(['src/cart.ts', 'src/empty.ts'])
  expect(container.textContent).not.toContain('Only what is new')
})

it('names each view in plain words and leaves out what would be empty', async () => {
  await show()
  expect(await items()).toEqual([ALL, SINCE, 'Handle the empty cart', 'Add the cart'])
  act(() => root.unmount()); root = createRoot(container)
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }, { path: 'staged.txt', status: 'added', staged: true }]
  world.parts = { started: true, commits: [], since: null }
  await show()
  expect(await items()).toEqual([ALL, 'Not committed', 'Staged'])
})

it('opens on everything when nothing is new, and while the agent still works', async () => {
  world.parts = { started: true, commits: COMMITS, since: null }
  await show()
  expect(trigger().textContent).toBe(ALL)
  act(() => root.unmount()); root = createRoot(container)
  world = { ...fresh(), busy: true }
  await show()
  expect(trigger().textContent).toBe(ALL)
  expect(await items()).toContain(SINCE)
})

it('shows a file that is staged with the rest, once, and each part on its own', async () => {
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }, { path: 'staged.txt', status: 'added', staged: true }, { path: 'staged.txt', status: 'modified', staged: false }]
  world.parts = { started: true, commits: COMMITS, since: null }
  await show()
  expect(shown()).toEqual(['src/cart.ts', 'src/empty.ts', 'open.txt', 'staged.txt'])
  await pick('Not committed')
  expect(shown()).toEqual(['open.txt', 'staged.txt'])
  await pick('Staged')
  expect(shown()).toEqual(['staged.txt'])
})

it('reads one commit, with notes and revisions that name it', async () => {
  await show()
  await pick('Add the cart')
  expect(shown()).toEqual(['src/cart.ts'])
  expect(container.textContent).toContain('in bbbbbbb')
  const composed: string[] = []
  const take = (event: Event): void => { const detail = (event as CustomEvent<{ text: string; onReceived: () => void }>).detail; composed.push(detail.text); detail.onReceived() }
  window.addEventListener('harnessdesk:compose', take)
  try { await act(async () => button('Revise this hunk…')!.click()) } finally { window.removeEventListener('harnessdesk:compose', take) }
  expect(composed[0]).toContain('src/cart.ts in commit bbbbbbb')
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Quote"]')!.click())
  expect(button('Add note…')).toBeTruthy()
})

it('opens on the commit it was asked for; one that is not this chat’s is there to read only', async () => {
  await show({ commit: FIRST })
  expect(trigger().textContent).toBe('Add the cart')
  expect(shown()).toEqual(['src/cart.ts'])
  act(() => root.unmount()); root = createRoot(container)
  await show({ commit: OTHER })
  expect(trigger().textContent).toBe('Somebody else’s commit')
  expect(shown()).toEqual(['src/cart.ts'])
  expect(button('Revise this hunk…')).toBeUndefined()
  expect(container.querySelector('button[aria-label^="Quote"]')).toBeNull()
  // It stays there to go back to.
  await pick(ALL)
  expect(await items()).toContain('Somebody else’s commit')
})

it('says when what is new cannot be told apart, and when earlier edits may be among it', async () => {
  world.parts = { started: true, commits: COMMITS, since: { state: 'mixed' } }
  await show()
  expect(trigger().textContent).toBe(ALL)
  expect(await items()).not.toContain(SINCE)
  expect(container.textContent).toContain('What is new since your last message cannot be told apart')
  act(() => root.unmount()); root = createRoot(container)
  world = fresh()
  world.parts = { started: true, commits: COMMITS, since: { state: 'new', diff: file('src/empty.ts', 'x'), unsure: true } }
  await show()
  expect(container.textContent).toContain('Edits from before it may be among these.')
})

it('claims no start it does not know, and what is merged already', async () => {
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }]
  world.parts = { started: false, commits: [], since: null }
  await show({ conversation: false })
  expect(trigger().textContent).toBe('Not committed')
  act(() => root.unmount()); root = createRoot(container)
  world = { ...fresh(), met: { sha: FIRST, into: 'main' }, parts: { started: true, commits: COMMITS, since: null } }
  await show()
  expect(trigger().textContent).toBe('Everything not in main yet')
})

it('a walkthrough covers everything, so asking for one leaves the narrowed view', async () => {
  await show()
  await act(async () => button('Walkthrough')!.click())
  await settle()
  expect(trigger().textContent).toBe(ALL)
  expect(button('Walkthrough')!.getAttribute('aria-pressed')).toBe('true')
  await pick('Add the cart')
  expect(button('Files')!.getAttribute('aria-pressed')).toBe('true')
  expect(shown()).toEqual(['src/cart.ts'])
})

it('keeps the choice on the way to the chat and back, and opens on what is new after another answer', async () => {
  await show()
  await pick('Add the cart')
  await show({ active: false })
  await show()
  expect(trigger().textContent).toBe('Add the cart')
  await show({ active: false })
  world.turn = 'three'
  await show()
  expect(trigger().textContent).toBe(SINCE)
})

it('a failed read of the parts leaves the page as it was', async () => {
  world.parts = new Error('unknown method')
  await show()
  expect(trigger().textContent).toBe(ALL)
  expect(shown()).toEqual(['src/cart.ts', 'src/empty.ts'])
})

it('filters the narrowed views too', async () => {
  await show()
  const field = container.querySelector<HTMLInputElement>('[aria-label="Filter files"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'nothing'); field.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(shown()).toEqual([])
  expect(container.textContent).toContain('No files match')
})

/** Today, so the page names only the time. */
const at = (hour: number, minute: number, second = 0): number => new Date(new Date().setHours(hour, minute, second, 0)).getTime()
const after = (time: number, seconds = false): string => `New after your message at ${new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })}`
const ONE = at(9, 5), TWO = at(9, 20), THREE = at(9, 31), SAME = after(ONE)
const first = (): Parts => ({ ...world.parts as Parts, message: ONE })

it('a note sent from the page leaves what is being read, and the menu keeps it as long as the page is open', async () => {
  world.parts = first()
  await show()
  expect(trigger().textContent).toBe(SINCE)
  // The note is the last message now, and nothing is new since it.
  world.turn = 'three'; world.busy = true
  world.parts = { started: true, marked: true, commits: COMMITS, message: TWO, since: null }
  await show()
  expect(trigger().textContent).toBe(SAME)
  expect(shown()).toEqual(['src/empty.ts'])
  expect(button('Revise this hunk…')).toBeTruthy()
  // The agent's next edit is new, and does not take the page.
  world.parts = { ...world.parts, since: { state: 'new', diff: file('src/next.ts', 'after the note'), unsure: false } }
  world.files = [{ path: 'src/next.ts', status: 'modified', staged: false }]
  world.turn = 'three, one edit on'
  await show()
  expect(shown()).toEqual(['src/empty.ts'])
  expect(await items()).toEqual([ALL, SINCE, SAME, 'Handle the empty cart', 'Add the cart', 'Not committed'])
  // Another note from there: it is still the same answer that is read.
  world.turn = 'four'
  world.parts = { ...world.parts, message: THREE, since: null }
  await show()
  expect(shown()).toEqual(['src/empty.ts'])
  // What was done between the two notes has its own entry.
  expect(await items()).toEqual([ALL, after(TWO), SAME, 'Handle the empty cart', 'Add the cart', 'Not committed'])
  await pick(after(TWO))
  expect(shown()).toEqual(['src/next.ts'])
  await pick(ALL)
  await pick(SAME)
  expect(shown()).toEqual(['src/empty.ts'])
})

it('somebody reading everything stays there, and finds the answer before in the menu', async () => {
  world.parts = first()
  await show()
  await pick(ALL)
  world.turn = 'three'
  world.parts = { started: true, marked: true, commits: COMMITS, message: TWO, since: null }
  await show()
  expect(trigger().textContent).toBe(ALL)
  expect(await items()).toContain(SAME)
})

it('what is not committed stays the view when it is committed, and says there is nothing left', async () => {
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }]
  await show()
  await pick('Not committed')
  world.files = []; world.turn = 'three'; world.head = OTHER
  await show()
  expect(trigger().textContent).toBe('Not committed')
  expect(container.textContent).toContain('No uncommitted changes.')
})

it('never says that nothing changed over commits it cannot measure', async () => {
  world.parts = { started: true, marked: false, commits: [], rewritten: true, message: null, since: null }
  await show()
  expect(container.textContent).not.toContain('No changes')
  expect(container.textContent).toContain('The commit this conversation started from is not behind this branch any more')
  expect(container.textContent).toContain('Every commit is in History.')
  act(() => root.unmount()); root = createRoot(container)
  world.parts = { ...world.parts, commits: COMMITS }
  await show()
  expect(container.textContent).not.toContain('No changes')
  expect(container.textContent).toContain('Each commit is in the menu above.')
})

it('says of a commit only what is known of it', async () => {
  const line = async (standing: Standing): Promise<string> => {
    world.standing = standing
    act(() => root.unmount()); root = createRoot(container)
    await show({ commit: OTHER })
    expect(shown()).toEqual(['src/cart.ts'])
    return container.textContent!
  }
  // Merged by now, a merge of its own, or past the end of the list.
  expect(await line('own')).not.toContain('to read only')
  expect(button('Revise this hunk…')).toBeTruthy()
  expect(await line(null)).not.toContain('to read only')
  expect(await line('gone')).toContain('This commit is not on this branch now')
  expect(button('Revise this hunk…')).toBeUndefined()
  expect(await line('came-in')).toContain('This commit was made elsewhere and brought in')
  expect(await line('before')).toContain('This commit is from before this conversation started')
})

it('says in one line that the commits are the folder’s, where it cannot tell whose they are', async () => {
  world.parts = { ...world.parts as Parts, shared: true }
  await show()
  expect(trigger().textContent).toBe(SINCE)
  expect(container.textContent).toContain('Commits made in this folder')
  await pick(ALL)
  expect(container.textContent).toContain('Commits made in this folder')
  await pick('Add the cart')
  expect(container.textContent).toContain('Commits made in this folder')
})

it('says what was merged in and is left out, and opens it', async () => {
  const merged = [{ sha: OTHER, name: 'helper/parser' }]
  world.parts = { ...world.parts as Parts, merged }
  await show()
  expect(container.textContent).toContain('helper/parser was merged in and is not among these.')
  expect(await items()).toContain('Merge of helper/parser')
  world.standing = 'own'
  await act(async () => button('Show what came in')!.click()); await settle()
  expect(shown()).toEqual(['src/cart.ts'])
  act(() => root.unmount()); root = createRoot(container)
  world = { ...fresh(), parts: { started: true, marked: true, commits: COMMITS, message: 1, since: null, merged: [{ sha: null, name: null }] } }
  await show()
  expect(container.textContent).toContain('Since your last message other work was brought in.')
  expect(container.textContent).toContain('Its commits are in History.')
})

it('in a slow folder it opens with what is known, fills in, and does not move what is read', async () => {
  world.waits = ['session/reviewSince', 'git/status']
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }]
  await show()
  expect(shown()).toEqual([])
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_600)) })
  await settle()
  // The commits are known without the files.
  expect(trigger().textContent).toBe(ALL)
  expect(shown()).toEqual(['src/cart.ts', 'src/empty.ts'])
  expect(container.textContent).toContain('Reading what is not committed')
  expect(container.textContent).toContain('2 committed')
  expect(container.textContent).not.toContain('uncommitted')
  expect(container.textContent).not.toMatch(/\d+ files?/)
  expect(container.textContent).toContain('Reading what is new since your last message')
  expect(container.textContent).not.toContain('not a git repository')
  await answerAll()
  expect(trigger().textContent).toBe(ALL)
  expect(shown()).toEqual(['src/cart.ts', 'src/empty.ts', 'open.txt'])
  await act(async () => button('Show what is new')!.click()); await settle()
  expect(trigger().textContent).toBe(SINCE)
})

it('what is new does not wait for the rest of the folder', async () => {
  world.waits = ['git/status']
  await show()
  expect(trigger().textContent).toBe(SINCE)
  expect(shown()).toEqual(['src/empty.ts'])
})

it('what the page never saw between two messages comes from the desk, and each entry names its message', async () => {
  world.parts = first()
  await show()
  const answer = (message: number, until: number, name: string) => ({ message, until, whole: true, merged: [], since: { state: 'new' as const, diff: file(name, 'line'), unsure: false } })
  const later = TWO + 7_000
  world.turn = 'four'
  world.parts = { ...world.parts as Parts, message: THREE, since: null, answers: [answer(ONE, TWO, 'src/empty.ts'), answer(TWO, later, 'src/between.ts'), answer(later, THREE, 'src/later.ts')] }
  await show()
  expect(request.mock.calls.filter(([method]) => method === 'session/reviewSince').at(-1)![1]).toMatchObject({ after: ONE })
  expect(trigger().textContent).toBe(SAME)
  // Two in one minute are told apart by the second.
  expect((await items()).slice(0, 4)).toEqual([ALL, after(later, true), after(TWO, true), SAME])
  await pick(after(TWO, true))
  expect(shown()).toEqual(['src/between.ts'])
  expect(container.textContent).toContain('as it was when you wrote again at')
})

it('an answer that cannot be told apart has its entry too, and says so', async () => {
  world.parts = first()
  await show()
  world.turn = 'four'
  world.parts = { ...world.parts as Parts, message: THREE, since: null, answers: [{ message: TWO, until: THREE, whole: true, merged: [], since: { state: 'mixed' } }] }
  await show()
  await pick(after(TWO))
  expect(container.textContent).toContain('cannot be told apart from other work that came in here')
  expect(container.textContent).not.toMatch(/\d+ files?/)
  expect(button('Show everything')).toBeTruthy()
})

it('everything is one press away from every narrowed answer', async () => {
  world.parts = first()
  await show()
  world.turn = 'three'
  world.parts = { ...world.parts, message: TWO, since: { state: 'new', diff: file('src/next.ts', 'after the note'), unsure: false } }
  await show()
  expect(trigger().textContent).toBe(SAME)
  expect(button('Show what is new')).toBeTruthy()
  expect(button('Show everything')).toBeTruthy()
  await act(async () => button('Show what is new')!.click()); await settle()
  // What is new cannot be told any more while it is read.
  world.turn = 'three, rebased'
  world.parts = { ...world.parts, since: { state: 'mixed' } }
  await show()
  expect(trigger().textContent).toBe(SINCE)
  expect(container.textContent).toContain('cannot be told apart')
  await act(async () => button('Show everything')!.click()); await settle()
  expect(trigger().textContent).toBe(ALL)
})

it('what is sent from an earlier answer says which version its lines are of', async () => {
  world.parts = first()
  await show()
  world.turn = 'three'
  world.parts = { ...world.parts, message: TWO, since: null }
  await show()
  const time = new Date(TWO).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const composed: string[] = []
  const take = (event: Event): void => { const detail = (event as CustomEvent<{ text: string; onReceived: () => void }>).detail; composed.push(detail.text); detail.onReceived() }
  window.addEventListener('harnessdesk:compose', take)
  try { await act(async () => button('Revise this hunk…')!.click()) } finally { window.removeEventListener('harnessdesk:compose', take) }
  expect(composed[0]).toContain(`src/empty.ts as it was at ${time} (it may have changed since):`)
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label^="Quote"]')!.click())
  await act(async () => button('Add note…')!.click())
  const field = container.querySelector<HTMLTextAreaElement>('textarea')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Say why'); field.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => [...container.querySelectorAll('button')].find(node => node.textContent === 'Add to notes')!.click())
  expect(lineNotes.of(key)[0]!.quoted.split('\n')[0]).toContain(`as it was at ${time} (it may have changed since)`)
})

it('counts nothing it has not read', async () => {
  world.files = [{ path: 'open.txt', status: 'modified', staged: false }]
  world.waits = ['git/diffRange']
  world.parts = { ...world.parts as Parts, since: null }
  await show()
  expect(container.textContent).toContain('1 uncommitted')
  expect(container.textContent).not.toMatch(/\d+ (files?|committed)/)
  await answerAll()
  expect(container.textContent).toContain('3 files · 2 committed, 1 uncommitted')
  world.waits = ['git/commitPatches']
  await pick('Add the cart')
  expect(container.textContent).toContain('Reading the commit…')
  expect(container.textContent).not.toMatch(/\d+ files?/)
})
