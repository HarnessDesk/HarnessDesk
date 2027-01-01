import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type Session, type SessionKey } from '@harnessdesk/protocol'
import type { WorkView } from '../state/destinations'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { ChangesReview } from './ChangesReview'
import { DestinationPageScope } from '../panels/destination-page'
import { TopBarProvider, TopBarOutlet } from '../panels/top-bar'

/**
 * The review workspace: the tree grouped by folder with its ± counts, and
 * the one hunk action — "revise this hunk" quotes the hunk into the composer
 * and hands the window back. Staging stays git's: nothing here writes.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let mountedStore: AppStore

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const TREE_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  '-old line',
  '+new line',
  ' kept',
  '@@ -10,1 +10,2 @@',
  ' context',
  '+another',
  'diff --git a/docs/guide.md b/docs/guide.md',
  '--- a/docs/guide.md',
  '+++ b/docs/guide.md',
  '@@ -1 +1,2 @@',
  ' hi',
  '+there',
].join('\n')

const STATUS = {
  root: '/w',
  branch: 'main',
  ahead: 0,
  behind: 0,
  files: [
    { path: 'src/a.ts', status: 'modified', staged: false },
    { path: 'docs/guide.md', status: 'modified', staged: false },
  ],
}

const answer = async (method: string): Promise<unknown> => {
  if (method === 'git/status') return STATUS
  return { diff: TREE_DIFF }
}
const request = vi.fn(answer)

const mount = (selectWork: () => boolean, active = true, reviewRoot = "/w", sessionCwd?: string, original = false): void => {
  const key = sessionKey(runtimeId('agent'), sessionId('chat'))
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    ...(sessionCwd ? { activeSessionKey: key, sessions: new Map([[key, { id: sessionId('chat'), runtime: runtimeId('agent'), cwd: sessionCwd, turns: [] } as unknown as Session]]) } : {}),
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request },
    openFile: vi.fn(),
    notice: vi.fn(),
    selectWork,
    focusView: vi.fn(),
    returnToWork: vi.fn(),
  } as unknown as AppStore
  mountedStore = store
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider>
          <DestinationPageScope owner="destination:changes-review" active={active}>
            <ChangesReview root={reviewRoot} returnTo={{ kind: 'conversation', session: original ? key : null }} />
          </DestinationPageScope>
          <TopBarOutlet owner="destination:changes-review" fallback={{ place: 'Fallback', more: () => null }} />
        </TopBarProvider>
      </StoreProvider>,
    )
  })
}

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

it("shows a Team member's own commits on the review page, and sends its words to that member", async () => {
  const key = sessionKey(runtimeId('agent'), sessionId('writer')), start = 'a'.repeat(40), head = 'b'.repeat(40)
  const snapshot: AppSnapshot = { ...emptySnapshot(), workspace: { path: '/project', name: 'project' } as AppSnapshot['workspace'], activeSessionKey: null,
    sessions: new Map([[key, { id: sessionId('writer'), runtime: runtimeId('agent'), cwd: '/w', turns: [], status: { type: 'idle' } } as unknown as Session]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openFile: vi.fn(), notice: vi.fn(), focusView: vi.fn(), returnToWork: vi.fn(),
    selectWork: vi.fn(() => true), openTeamMemberChat: vi.fn(),
    transport: { request: vi.fn(async (method: string) => method === 'git/status' ? { ...STATUS, headSha: head, files: [] }
      : method === 'session/reviewBase' ? { sha: start, source: 'recorded' } : method === 'git/isAncestor' ? { ancestor: true }
        : { diff: method === 'git/diffRange' ? TREE_DIFF : '' }) } } as unknown as AppStore
  const view = { kind: 'room' as const, room: 'team-demo', framePage: 'board' as const }
  await act(async () => root.render(<StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active><ChangesReview root="/w" returnTo={view} member={key} /></DestinationPageScope>
    <TopBarOutlet owner="destination:changes-review" fallback={{ place: null, more: () => null }} />
  </TopBarProvider></StoreProvider>))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(container.textContent).toContain('Committed since this conversation started')
  expect(container.textContent).toContain('Back to the Team')
  const revise = [...container.querySelectorAll('button')].find(one => one.textContent === 'Revise this hunk…')!
  const taken: unknown[] = []
  const take = (event: Event): void => { const { sessionKey: to, onReceived } = (event as CustomEvent<{ sessionKey?: string; onReceived: () => void }>).detail; taken.push(to); onReceived() }
  window.addEventListener('harnessdesk:compose', take)
  try { await act(async () => revise.click()) } finally { window.removeEventListener('harnessdesk:compose', take) }
  // Only that member's message box takes it, never the Team's while it is still on screen.
  expect(taken).toEqual([key])
  expect(store.selectWork).toHaveBeenCalledWith(view)
  expect(store.openTeamMemberChat).toHaveBeenCalledWith('team-demo', key)
})

it.each([false, true])('names what is not merged yet apart from this conversation’s own, and opens on it when it was asked for (%s)', async whole => {
  const key = sessionKey(runtimeId('agent'), sessionId('reviewer')), start = 'a'.repeat(40), met = 'c'.repeat(40), head = 'b'.repeat(40)
  const snapshot: AppSnapshot = { ...emptySnapshot(), workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'], activeSessionKey: key,
    sessions: new Map([[key, { id: sessionId('reviewer'), runtime: runtimeId('agent'), cwd: '/w', turns: [], status: { type: 'idle' } } as unknown as Session]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openFile: vi.fn(), notice: vi.fn(), focusView: vi.fn(), returnToWork: vi.fn(), selectWork: vi.fn(() => true),
    transport: { request: vi.fn(async (method: string, params: Record<string, unknown>) => method === 'git/status' ? { ...STATUS, headSha: head, files: [] }
      : method === 'session/reviewBase' ? { sha: start, source: 'recorded', met: { sha: met, into: 'main' } } : method === 'git/isAncestor' ? { ancestor: params.descendant === head }
        : { diff: method === 'git/diffRange' && params.from === met ? TREE_DIFF : '' }) } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><TopBarProvider>
    <DestinationPageScope owner="destination:changes-review" active><ChangesReview root="/w" returnTo={{ kind: 'conversation', session: key }} whole={whole} /></DestinationPageScope>
    <TopBarOutlet owner="destination:changes-review" fallback={{ place: null, more: () => null }} />
  </TopBarProvider></StoreProvider>))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(container.textContent).toContain('Not in main yet · 2')
  expect(container.querySelectorAll('[data-review-file]')).toHaveLength(whole ? 2 : 0)
  await act(async () => [...container.querySelectorAll('button')].find(one => one.textContent === (whole ? 'Hide' : 'Show'))!.click())
  expect(container.querySelectorAll('[data-review-file]')).toHaveLength(whole ? 0 : 2)
})

describe('the review workspace', () => {
  it('offers to clear an unmatched filter and clears it when returning to Review', async () => {
    const render = (active: boolean) => mount(() => true, active)
    const field = () => container.querySelector<HTMLInputElement>('[aria-label="Filter files"]')!
    const fill = () => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'no-such-file')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    render(true)
    await flush()
    fill()
    expect(container.textContent).toContain('No files match')
    expect(container.textContent).not.toContain('No uncommitted changes.')
    const clear = [...container.querySelectorAll('button')].find(button => button.textContent === 'Clear filter')!
    act(() => clear.click())
    expect(field().value).toBe('')
    expect(container.querySelectorAll('[data-review-file]')).toHaveLength(2)
    fill()
    render(false)
    render(true)
    await flush()
    expect(field().value).toBe('')
    expect(container.querySelectorAll('[data-review-file]')).toHaveLength(2)
  })

  it('offers line notes only for a diff of the conversation\u2019s own checkout', async () => {
    const offered = async (cwd: string, reviewRoot: string): Promise<boolean> => {
      mount(() => true, true, reviewRoot, cwd)
      await flush()
      act(() => { container.querySelector<HTMLButtonElement>('button[aria-label^="Quote"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      const found = [...container.querySelectorAll('button')].some(button => button.textContent === 'Add note…')
      act(() => root.render(null))
      return found
    }
    expect(await offered('/w', '/w')).toBe(true)
    expect(await offered('/w/sub', '/w')).toBe(true)
    expect(await offered('/elsewhere', '/w')).toBe(false)
  })

  it('replaces the filter, view tabs and file index when the tree has no changes', async () => {
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [] }
      : { diff: '' })
    try {
      mount(() => true)
      await flush()

      expect(container.textContent).toContain('No changes yet')
      // Never a dead end: the way back Escape takes is a button on the page too, once.
      const backs = [...container.querySelectorAll('button')].filter(button => button.textContent === 'Back to the conversation')
      expect(backs).toHaveLength(1)
      const back = backs[0]!
      expect(back).toBeTruthy()
      act(() => back.click())
      expect(mountedStore!.returnToWork).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[aria-label="Filter files"]')).toBeNull()
      expect(container.querySelector('[role="tab"]')).toBeNull()
      expect(container.querySelector('[data-slot="summary-list"]')).toBeNull()
      expect(container.querySelector('[data-slot="review-index"]')).toBeNull()
    } finally { request.mockImplementation(answer) }
  })

  it('says it is reading until Git answers, never that the folder is no repository (mara-46, kenji-48)', async () => {
    let answerStatus: (value: unknown) => void = () => {}
    request.mockImplementation((method: string) => method === 'git/status'
      ? new Promise(resolve => { answerStatus = resolve })
      : Promise.resolve({ diff: TREE_DIFF }))
    try {
      mount(() => true)
      await flush()
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Reading the working tree…')
      expect(container.textContent).not.toContain('not a git repository')
      expect(container.textContent).not.toContain('0 files')
      await act(async () => { answerStatus(STATUS) })
      await flush()
      expect(container.textContent).not.toContain('Reading the working tree')
      expect(container.textContent).toContain('2 files')
    } finally { request.mockImplementation(answer) }
  })

  it('still says a folder that is no repository is none, once Git has said so', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'git/status') throw new Error('not a git repository')
      return { diff: '' }
    })
    try {
      mount(() => true)
      await flush()
      expect(container.textContent).toContain('This folder is not a git repository')
      expect(container.textContent).not.toContain('Reading the working tree')
    } finally { request.mockImplementation(answer) }
  })

  it('says Git is not installed when the working tree cannot run Git', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'git/status') throw Object.assign(new Error('Git is not installed.'), { code: 'gitNotInstalled' })
      return { diff: '' }
    })
    try {
      mount(() => true)
      await flush()
      expect(container.textContent).toContain('Git is not installed')
    } finally { request.mockImplementation(answer) }
  })

  it('shows what the conversation committed on its branch when the tree is clean', async () => {
    // Blind test round 3, G4: the agent committed its edit and the review page said "No changes yet".
    const base = 'a'.repeat(40)
    const head = 'b'.repeat(40)
    request.mockImplementation(async (method: string) => {
      if (method === 'git/status') return { ...STATUS, headSha: head, files: [] }
      if (method === 'session/reviewBase') return { sha: base, source: 'recorded' }
      if (method === 'git/isAncestor') return { ancestor: true }
      if (method === 'git/diffRange') return { diff: 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# Old\n+# New' }
      return { diff: '' }
    })
    try {
      mount(() => true, true, '/w', '/w')
      await flush()
      await flush()
      expect(container.textContent).not.toContain('No changes yet')
      expect(container.textContent).toContain('Committed since this conversation started')
      expect(container.textContent).toContain('README.md')
      expect(request).toHaveBeenCalledWith('git/diffRange', { root: '/w', from: base, to: head })
      // A clean tree under committed work offers the way back too, at the page's head (M8).
      expect(container.textContent).toContain('No uncommitted changes.')
      // The count is the list's: one committed file, not "0 files" beside it (kenji-47).
      expect(container.querySelector('[data-slot="summary-list"]')?.textContent).toContain('1 file · 1 committed, 0 uncommitted')
      const back = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="page-options"] button, [data-bar-act] button')].find(button => button.textContent === 'Back to the conversation')
      expect(back).toBeTruthy()
      act(() => back!.click())
      expect(mountedStore!.returnToWork).toHaveBeenCalledTimes(1)
    } finally { request.mockImplementation(answer) }
  })

  it('says it could not read the committed changes instead of "No changes yet" when the diff fails', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'git/status') return { ...STATUS, headSha: 'b'.repeat(40), files: [] }
      if (method === 'session/reviewBase') return { sha: 'a'.repeat(40), source: 'recorded' }
      if (method === 'git/isAncestor') return { ancestor: true }
      if (method === 'git/diffRange') throw new Error('Could not diff: object not found')
      return { diff: '' }
    })
    try {
      mount(() => true, true, '/w', '/w')
      await flush()
      await flush()
      expect(container.textContent).toContain('Could not read the committed changes.')
      expect(container.textContent).not.toContain('No changes yet')
    } finally { request.mockImplementation(answer) }
  })

  it('groups the tree by folder and counts each file', async () => {
    mount(() => true)
    await flush()
    const text = container.textContent ?? ''
    expect(text).toContain('docs')
    expect(text).toContain('src')
    expect(text).toContain('a.ts')
    expect(text).toContain('guide.md')
    // src/a.ts gained two lines and lost one, across two hunks.
    expect(text).toContain('+2')
    expect(text).toContain('−1')
    // The header totals the whole read: 2 files, +3 −1, on the branch.
    expect(text).toContain('2 files')
    expect(text).toContain('+3 −1')
    expect(text).toContain('on main')
    expect(container.querySelector('[data-slot="toolbar-gap"]')).not.toBeNull()
  })

  it('starts the keyboard on the first file in the index, not on the window chrome (mara-40)', async () => {
    (document.activeElement as HTMLElement | null)?.blur()
    mount(() => true)
    await flush()
    const first = container.querySelector<HTMLElement>('[data-review-entry]')
    expect(first).not.toBeNull()
    expect(document.activeElement).toBe(first)
  })

  it('leaves the keyboard where the person put it if that is still on screen', async () => {
    const field = document.createElement('input')
    document.body.appendChild(field)
    field.focus()
    mount(() => true)
    await flush()
    expect(document.activeElement).toBe(field)
    field.remove()
  })

  it('takes the keyboard from a terminal input when Review opens', async () => {
    const terminal = document.createElement('div')
    terminal.dataset.terminalFrame = ''
    const field = terminal.appendChild(document.createElement('textarea'))
    document.body.appendChild(terminal)
    try {
      field.focus()
      mount(() => true)
      await flush()
      expect(document.activeElement).toBe(container.querySelector('[data-review-entry]'))
    } finally {
      terminal.remove()
    }
  })

  it('distinguishes an in-flight file diff from an empty response', async () => {
    let finish!: (result: { diff: string }) => void
    request.mockImplementationOnce(answer)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    mount(() => true)
    await flush()
    const file = container.querySelector('[data-review-file="src/a.ts"]')!
    expect(file.textContent).toContain('Reading diff…')
    expect(file.textContent).not.toContain('No diff to show.')
    await act(async () => finish({ diff: '' }))
    expect(file.textContent).toContain('No diff to show.')
  })

  it('shows a failed diff read separately from an empty diff', async () => {
    request.mockImplementationOnce(answer).mockRejectedValueOnce(new Error('Read failed'))
    mount(() => true)
    await flush()
    const file = container.querySelector('[data-review-file="src/a.ts"]')!
    expect(file.textContent).toContain('Could not read the diff.')
    expect(file.textContent).not.toContain('No diff to show.')
  })

  it('takes the keyboard off a sidebar row still on screen, and again on each visit to a kept page (mara-40)', async () => {
    const row = document.createElement('button')
    row.textContent = 'A conversation'
    document.body.appendChild(row)
    try {
      row.focus()
      mount(() => true)
      await flush()
      const first = container.querySelector<HTMLElement>('[data-review-entry]')
      expect(document.activeElement).toBe(first)
      // The person goes back to the conversation and opens the same review again.
      row.focus()
      mount(() => true, false)
      await flush()
      mount(() => true, true)
      await flush()
      expect(document.activeElement).toBe(container.querySelector<HTMLElement>('[data-review-entry]'))
    } finally { row.remove() }
  })

  it('says each hunk header once, beside its action, and a lone folder once (V2, mara-38)', async () => {
    mount(() => true)
    await flush()
    // src/a.ts's two hunks and docs/guide.md's one: one header each, on the action's line.
    const ranges = (container.textContent ?? '').match(/@@ -\d/g) ?? []
    expect(ranges).toHaveLength(3)
    const header = [...container.querySelectorAll('[data-review-file="src/a.ts"] button')].filter(button => button.textContent === 'Revise this hunk…').at(-1)!.parentElement!
    expect(header.textContent).toContain('@@ -10,1 +10,2 @@')
    expect(header.querySelector('[title="@@ -10,1 +10,2 @@"]')).not.toBeNull()

    // Every change in one folder: the index names it, and the diffs follow with no second heading.
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'README.md', status: 'modified', staged: false }, { path: 'tally.py', status: 'modified', staged: false }] }
      : { diff: ['diff --git a/README.md b/README.md', '--- a/README.md', '+++ b/README.md', '@@ -3 +3 @@', '-a', '+b',
        'diff --git a/tally.py b/tally.py', '--- a/tally.py', '+++ b/tally.py', '@@ -3 +3 @@', '-c', '+d'].join('\n') })
    try {
      act(() => root.unmount())
      root = createRoot(container)
      mount(() => true)
      await flush()
      expect(container.querySelectorAll('[data-review-file]')).toHaveLength(2)
      expect(container.textContent?.match(/in this folder/g) ?? []).toHaveLength(1)
    } finally { request.mockImplementation(answer) }
  })

  it('parts one hunk from the next with the app\u2019s hairline, and never above the first', async () => {
    mount(() => true)
    await flush()
    const hunks = [...container.querySelectorAll('section')].filter((node) => node.querySelector(':scope > [data-slot="patch-header"][data-level="hunk"]'))
    // docs/guide.md (listed first, by folder) has one hunk, src/a.ts two.
    expect(hunks).toHaveLength(3)
    const rules = hunks.map((hunk) => hunk.firstElementChild?.getAttribute('data-slot') === 'separator')
    expect(rules).toEqual([false, false, true])
  })

  it('revise selects its captured work before requesting an acknowledged composer handover', async () => {
    const order: string[] = [], composed: string[] = []
    const select = vi.fn(() => { order.push('select-work'); return true })
    const listen = (event: Event): void => {
      const detail = (event as CustomEvent<{text:string;onReceived:()=>void}>).detail
      order.push('compose'); composed.push(detail.text); detail.onReceived?.()
    }
    window.addEventListener('harnessdesk:compose', listen)
    try {
      mount(select)
      await flush()
      const revise = [...container.querySelectorAll('button')].filter(button => button.textContent?.includes('Revise this hunk'))
      expect(revise).toHaveLength(3)
      await act(async () => revise[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      expect(order).toEqual(['select-work', 'compose'])
      expect(select).toHaveBeenCalledTimes(1)
      expect(composed[0]).toContain('Please revise this hunk of docs/guide.md')
      expect(composed[0]).toContain('@@ -1 +1,2 @@')
      expect(composed[0]).toContain('+there')
      expect(composed[0]).not.toContain('diff --git')
      expect(request.mock.calls.every(([method]) => method === 'git/status' || method === 'git/diff')).toBe(true)
    } finally { window.removeEventListener('harnessdesk:compose', listen) }
  })

  it('uses its captured folder instead of the current workspace', async () => {
    request.mockClear()
    mount(() => true, true, '/captured')
    await flush()
    expect(request.mock.calls).toEqual([['git/status', { root: '/captured' }], ['git/diff', { root: '/captured', uncommitted: true }]])
  })

  it('an inactive review does not read its folder', async () => {
    request.mockClear()
    mount(() => true, false)
    await flush()
    expect(request).not.toHaveBeenCalled()
  })

  it('renders the canvas, body file index and shared section heads without a window or a redundant return action', async () => {
    mount(() => true)
    await flush()
    expect(container.querySelector('[data-slot="app-window"]')).toBeNull()
    expect(container.querySelector('[data-slot="page"][data-width="canvas"]')).not.toBeNull()
    expect(container.textContent).not.toContain(['Back', 'to', 'app'].join(' '))
    expect(container.querySelector('[data-slot="section-head"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-review-file]')).toHaveLength(2)
    // A long review keeps the way back at its head, after the view it chooses (mara-39).
    expect([...container.querySelectorAll('[data-slot="page-options"] button, [data-bar-act] button')].map(button => button.textContent).at(-1)).toBe('Back to the conversation')
    expect(container.querySelector('[data-slot="summary-list"]')?.textContent).toContain('2 files · +3 −1 since the last commit')
    // The scope, and why a turn's card can read the same file differently, on hover (UX round 12-15).
    const scope = container.querySelector('[data-slot="summary-list"] span[title]')?.getAttribute('title')
    expect(scope).toMatch(/^Each file against its last commit.*A turn’s card counts only that turn’s edits/)
    expect(container.querySelector('[data-slot="change-stats"]')?.getAttribute('title')).toBe(scope)
  })

  it('reports a missing composer receipt after selecting work without sending a turn', async () => {
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { queueMicrotask(() => callback(0)); return 1 })
    try {
      mount(() => true); await flush()
      const revise = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='Revise this hunk…')!
      await act(async()=>{ revise.click(); await new Promise(resolve=>setTimeout(resolve,0)) })
      expect(mountedStore.notice).toHaveBeenCalledWith('warning', 'The message box did not take it — click into the conversation and try again.')
      expect(request.mock.calls.every(([method])=>method==='git/status'||method==='git/diff')).toBe(true)
    } finally { frame.mockRestore() }
  })

  it('late failed reads from a hidden review do not clear its captured data', async () => {
    mount(() => true); await flush()
    const rejects: Array<(error: Error) => void> = []
    request.mockImplementation(() => new Promise((_resolve, reject) => rejects.push(reject)))
    const render = (active: boolean, reviewRoot: string) => <StoreProvider store={mountedStore}><TopBarProvider>
      <DestinationPageScope owner="destination:changes-review" active={active}>
        <ChangesReview root={reviewRoot} returnTo={{kind:'conversation',session:null}} />
      </DestinationPageScope>
      <TopBarOutlet owner="destination:changes-review" fallback={{place:'Fallback',more:()=>null}} />
    </TopBarProvider></StoreProvider>
    try {
      await act(async () => root.render(render(false, '/w')))
      await act(async () => root.render(render(true, '/w')))
      // Status is read first; the diff follows only when it changed.
      expect(rejects).toHaveLength(1)
      await act(async () => root.render(render(false, '/w')))
      await act(async () => rejects.forEach(reject => reject(new Error('Synthetic late read'))))
      expect(container.textContent).toContain('2 files · +3 −1')
      expect(container.querySelectorAll('[data-review-file]')).toHaveLength(2)
    } finally { request.mockImplementation(answer) }
  })

  it('never exposes an earlier folder’s file actions while a different folder is loading', async () => {
    mount(() => true); await flush()
    request.mockImplementation(() => new Promise(() => {}))
    try {
      await act(async () => root.render(<StoreProvider store={mountedStore}><TopBarProvider>
        <DestinationPageScope owner="destination:changes-review" active>
          <ChangesReview root="/other" returnTo={{kind:'conversation',session:null}} />
        </DestinationPageScope>
      </TopBarProvider></StoreProvider>))
      expect(container.querySelectorAll('[data-review-file]')).toHaveLength(0)
      expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Open')).toBe(false)
      expect(container.textContent).not.toContain('Revise this hunk')
    } finally { request.mockImplementation(answer) }
  })

  it('never offers a working-tree hunk as a staged hunk while the staged read is pending', async () => {
    request.mockImplementation(async (method:string)=>method==='git/status' ? {...STATUS, files:STATUS.files.map(file=>({...file,staged:true}))} : {diff:TREE_DIFF})
    try {
      mount(()=>true);await flush()
      request.mockImplementation((method:string)=>method==='git/status' ? Promise.resolve({...STATUS, files:STATUS.files.map(file=>({...file,staged:true}))}) : new Promise(()=>{}))
      const views=container.querySelector<HTMLButtonElement>('[title="Changes views"]')
      if(views) await act(async()=>views.click())
      const staged=[...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(node => node.textContent === 'Staged')!
      expect(staged).toBeTruthy();await act(async()=>staged.click())
      expect(container.querySelectorAll('[data-level="hunk"]')).toHaveLength(0)
      expect(container.textContent).not.toContain('Revise this hunk')
    } finally {request.mockImplementation(answer)}
  })

  it('a refused work selection leaves the quote in review', async () => {
    const select = vi.fn(() => false), compose = vi.fn()
    window.addEventListener('harnessdesk:compose', compose)
    try {
      mount(select); await flush()
      const revise = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Revise this hunk'))!
      await act(async () => revise.click())
      expect(select).toHaveBeenCalledTimes(1)
      expect(compose).not.toHaveBeenCalled()
    } finally { window.removeEventListener('harnessdesk:compose', compose) }
  })

})

describe('which view a file is in (#180)', () => {
  it('lists every uncommitted file once, and in the staged view only what is staged', async () => {
    request.mockImplementation(async (method: string) =>
      method === 'git/status'
        ? {
            ...STATUS,
            files: [
              { path: 'both.txt', status: 'modified', staged: true },
              { path: 'both.txt', status: 'modified', staged: false },
              { path: 'conflict.txt', status: 'conflicted', staged: false },
              // Staged and not changed since: not committed either.
              { path: 'ready.txt', status: 'added', staged: true },
              // Staged, then taken back altogether: no change is left.
              { path: 'undone.txt', status: 'added', staged: true },
              { path: 'undone.txt', status: 'deleted', staged: false },
            ],
          }
        : { diff: ['both.txt', 'conflict.txt', 'ready.txt'].map(path => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-one\n+two\n`).join('') },
    )
    try {
      mount(() => true)
      await flush()
      const listed = [...container.querySelectorAll('[data-review-file]')].map(node => node.getAttribute('data-review-file'))
      expect(listed).toEqual(['both.txt', 'conflict.txt', 'ready.txt'])

      const views = container.querySelector<HTMLButtonElement>('[title="Changes views"]')
      if (views) await act(async () => views.click())
      const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(node => node.textContent === 'Staged')
      expect(tab, 'the Staged tab').toBeTruthy()
      act(() => {
        tab?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
        tab?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
      })
      await flush()
      const stagedView = container.textContent ?? ''
      expect(stagedView).toContain('both.txt')
      expect(stagedView).toContain('ready.txt')
      expect(stagedView).not.toContain('conflict.txt')
    } finally {
      request.mockImplementation(answer)
    }
  })

  it('folds a file with more changed lines than the diff view shows, and unfolds on request', async () => {
    const lines = Array.from({ length: 450 }, (_, i) => `+line ${i}`)
    const big = ['diff --git a/package-lock.json b/package-lock.json', '--- a/package-lock.json', '+++ b/package-lock.json',
      '@@ -1,0 +1,225 @@', ...lines.slice(0, 225), '@@ -300,0 +301,225 @@', ...lines.slice(225)].join('\n')
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'package-lock.json', status: 'modified', staged: false }] }
      : { diff: big })
    try {
      mount(() => true)
      await flush()
      expect(container.textContent).toContain('450 changed lines, folded')
      expect(container.textContent).toContain('+450')
      expect(container.querySelector('table')).toBeNull()
      // The sentence stands in for the hunks inside the patch card, at the
      // file header's text edge, with Show all as the note's one action.
      const note = container.querySelector('[data-review-file="package-lock.json"] [data-slot="note"]')!
      expect(note.getAttribute('data-inset')).toBe('patch')
      // A folded file has no diff to set options for.
      expect(container.querySelector('[aria-label="Diff view options"]')).toBeNull()
      const show = note.querySelector('[data-slot="note-action"] button')!
      expect(show.textContent).toBe('Show all')
      act(() => (show as HTMLButtonElement).click())
      expect(container.querySelector('table')).not.toBeNull()
    } finally { request.mockImplementation(answer) }
  })

  it('opens a folded file in full, with no second Show all inside a hunk of its own (#2525)', async () => {
    const lines = Array.from({ length: 450 }, (_, i) => `+line ${i}`)
    const big = ['diff --git a/big.txt b/big.txt', '--- a/big.txt', '+++ b/big.txt', '@@ -1,0 +1,450 @@', ...lines].join('\n')
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'big.txt', status: 'modified', staged: false }] }
      : { diff: big })
    try {
      mount(() => true)
      await flush()
      const show = [...container.querySelectorAll('button')].find(button => button.textContent === 'Show all')!
      act(() => (show as HTMLButtonElement).click())
      expect([...container.querySelectorAll('button')].some(button => button.textContent === 'Show all')).toBe(false)
      expect(container.textContent).not.toContain('more lines')
      expect(container.textContent).toContain('line 449')
    } finally { request.mockImplementation(answer) }
  })

  it('folds by the rows a file draws, so many small hunks with context fold too (#2525)', async () => {
    const hunks = Array.from({ length: 60 }, (_, i) => [`@@ -${i * 20 + 1},6 +${i * 20 + 1},7 @@`, ' a', ' b', ' c', `+added ${i}`, ' d', ' e', ' f']).flat()
    const spread = ['diff --git a/spread.txt b/spread.txt', '--- a/spread.txt', '+++ b/spread.txt', ...hunks].join('\n')
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'spread.txt', status: 'modified', staged: false }] }
      : { diff: spread })
    try {
      mount(() => true)
      await flush()
      // 60 changed lines, but 480 rows to draw.
      expect(container.textContent).toContain('60 changed lines, folded')
      expect(container.querySelector('table')).toBeNull()
    } finally { request.mockImplementation(answer) }
  })

  it('marks a binary file as binary instead of +0 −0 (#2453)', async () => {
    const binary = ['diff --git a/logo.png b/logo.png', 'index 1111111..2222222 100644', 'Binary files a/logo.png and b/logo.png differ'].join('\n')
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'logo.png', status: 'modified', staged: false }] }
      : { diff: binary })
    try {
      mount(() => true)
      await flush()
      const card = container.querySelector('[data-review-file="logo.png"]')!
      expect(card.textContent).toContain('binary')
      expect(card.textContent).toContain('Binary file — open it to see it.')
      expect(container.textContent).not.toContain('+0')
    } finally { request.mockImplementation(answer) }
  })

  it('names where a renamed file came from (#2455)', async () => {
    const edited = ['diff --git a/src/shop-data.js b/src/shop-data.js', '--- a/src/shop-data.js', '+++ b/src/shop-data.js', '@@ -1 +1 @@', '-old', '+new'].join('\n')
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [
        { path: 'src/shop-data.js', status: 'renamed', staged: true, origin: 'src/data.js' },
        { path: 'src/shop-data.js', status: 'modified', staged: false, origin: 'src/data.js' },
      ] }
      : { diff: edited })
    try {
      mount(() => true)
      await flush()
      const card = container.querySelector('[data-review-file="src/shop-data.js"]')!
      expect(card.textContent).toContain('from src/data.js')
      expect(card.querySelector('[title="src/data.js → src/shop-data.js"]')).not.toBeNull()
    } finally { request.mockImplementation(answer) }
  })

  it('never calls the tree clean while a change is only staged (#2384)', async () => {
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'scratch.txt', status: 'deleted', staged: true }] }
      : { diff: '' })
    try {
      mount(() => true)
      await flush()
      expect(container.textContent).not.toContain('No uncommitted changes.')
      expect(container.querySelector('[data-review-file="scratch.txt"]')).not.toBeNull()
    } finally { request.mockImplementation(answer) }
  })

  it('sets the diff view options once in each file header, not in a bar above every hunk', async () => {
    mount(() => true)
    await flush()
    // src/a.ts has two hunks and docs/guide.md one: three diffs, two files.
    expect(container.querySelectorAll('table')).toHaveLength(3)
    const headers = [...container.querySelectorAll('[data-slot="patch-header"][data-level="file"]')]
    expect(headers).toHaveLength(2)
    for (const header of headers) expect(header.querySelectorAll('[aria-label="Diff view options"]')).toHaveLength(1)
    expect(container.querySelectorAll('[aria-label="Diff view options"]')).toHaveLength(2)
  })

  it('insets a file\'s sentence in place of its hunks to the file header\'s text edge', async () => {
    request.mockImplementation(async (method: string) => method === 'git/status'
      ? { ...STATUS, files: [{ path: 'notes.bin', status: 'modified', staged: false }] }
      : { diff: '' })
    try {
      mount(() => true)
      await flush()
      const note = container.querySelector('[data-review-file="notes.bin"] [data-slot="note"]')!
      expect(note.textContent).toBe('No diff to show.')
      expect(note.getAttribute('data-inset')).toBe('patch')
    } finally { request.mockImplementation(answer) }
  })

  describe('moving between files', () => {
    const scrolled: string[] = []
    const restore = Element.prototype.scrollIntoView
    beforeEach(() => {
      scrolled.length = 0
      Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this.getAttribute('data-review-file') ?? '?') }
    })
    afterEach(() => { Element.prototype.scrollIntoView = restore })

    /** Lays the files out one screen apart and puts the viewport's top at the named one. */
    const viewAt = (path: string): void => {
      const sections = [...container.querySelectorAll<HTMLElement>('[data-review-file]')]
      const at = sections.findIndex((section) => section.getAttribute('data-review-file') === path)
      sections.forEach((section, index) => {
        section.getBoundingClientRect = () => ({ top: (index - at) * 800, bottom: (index - at) * 800 + 800, left: 0, right: 0, width: 0, height: 800, x: 0, y: 0, toJSON: () => ({}) })
      })
    }
    const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      act(() => { target.dispatchEvent(event) })
      return event
    }

    it('keeps the file list in a stuck column beside the diffs', async () => {
      mount(() => true)
      await flush()
      const aside = container.querySelector('[data-slot="page-aside"]')
      expect(aside).not.toBeNull()
      expect(aside!.querySelector('[aria-label="Filter files"]')).not.toBeNull()
      expect(aside!.querySelector('[data-slot="summary-list"]')).not.toBeNull()
      expect(aside!.textContent).toContain('guide.md')
      expect(aside!.querySelector('[data-review-file]')).toBeNull()
      expect(container.querySelectorAll('[data-slot="page-columns"] > [data-review-file], [data-slot="page-columns"] [data-review-file]')).toHaveLength(2)
    })

    it('J goes to the next file and K to the previous one, and neither runs off the ends', async () => {
      mount(() => true)
      await flush()
      // Files read in folder order: docs/guide.md, then src/a.ts.
      viewAt('docs/guide.md')
      expect(press('j').defaultPrevented).toBe(true)
      expect(scrolled).toEqual(['src/a.ts'])
      viewAt('src/a.ts')
      press('j')
      expect(scrolled).toEqual(['src/a.ts'])
      press('k')
      expect(scrolled).toEqual(['src/a.ts', 'docs/guide.md'])
      viewAt('docs/guide.md')
      expect(press('k').defaultPrevented).toBe(false)
      expect(scrolled).toHaveLength(2)
    })

    /** Puts each file's top at the given offset, and the scroll box (the test's container) at the bottom or not. */
    const layout = (tops: readonly number[], atBottom = false): void => {
      const sections = [...container.querySelectorAll<HTMLElement>('[data-review-file]')]
      sections.forEach((section, index) => {
        section.getBoundingClientRect = () => ({ top: tops[index]!, bottom: tops[index]! + 800, left: 0, right: 0, width: 0, height: 800, x: 0, y: 0, toJSON: () => ({}) })
      })
      container.style.overflowY = 'auto'
      Object.defineProperty(container, 'clientHeight', { configurable: true, value: 600 })
      Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 2000 })
      Object.defineProperty(container, 'scrollTop', { configurable: true, writable: true, value: atBottom ? 1400 : 0 })
    }

    it('J from above the first file goes to the first, and K there goes nowhere', async () => {
      mount(() => true)
      await flush()
      layout([300, 1100])
      expect(press('k').defaultPrevented).toBe(false)
      expect(scrolled).toEqual([])
      expect(press('j').defaultPrevented).toBe(true)
      expect(scrolled).toEqual(['docs/guide.md'])
    })

    it('at the bottom of a short last file, K goes to the file before it and J stays', async () => {
      mount(() => true)
      await flush()
      // The last file is shorter than the box, so its top never reaches the box's top edge.
      layout([-500, 300], true)
      expect(press('j').defaultPrevented).toBe(false)
      expect(scrolled).toEqual([])
      expect(press('k').defaultPrevented).toBe(true)
      expect(scrolled).toEqual(['docs/guide.md'])
    })

    it('leaves J and K to whatever outside the review has the focus (#2561)', async () => {
      mount(() => true)
      await flush()
      viewAt('docs/guide.md')
      const row = document.createElement('button')
      row.textContent = 'A sidebar row'
      document.body.append(row)
      try {
        row.focus()
        expect(press('j', {}, row).defaultPrevented).toBe(false)
        expect(scrolled).toEqual([])
        // Focus inside the review still steps it.
        const header = container.querySelector<HTMLElement>('[data-review-file="docs/guide.md"]')!
        expect(press('j', {}, header).defaultPrevented).toBe(true)
        expect(scrolled).toEqual(['src/a.ts'])
      } finally { row.remove() }
    })

    it('leaves the key alone while typing, with a modifier, or when the page is not the one in view', async () => {
      mount(() => true)
      await flush()
      viewAt('docs/guide.md')
      const filter = container.querySelector<HTMLInputElement>('[aria-label="Filter files"]')!
      press('j', {}, filter)
      press('j', { metaKey: true })
      press('j', { ctrlKey: true })
      press('j', { altKey: true })
      const prevented = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })
      prevented.preventDefault()
      act(() => { document.body.dispatchEvent(prevented) })
      expect(scrolled).toEqual([])
      act(() => root.unmount())
      root = createRoot(container)
      mount(() => true, false)
      await flush()
      press('j')
      expect(scrolled).toEqual([])
    })
  })
})

// Blind test round 9, G4: the agent amended its commit, and the review went on
// showing the first commit's line. An amend moves HEAD and nothing else, and a
// window that is not in front never polls, so the end of the conversation's
// turn is what has to read the tree again.
it('follows an amended commit when the conversation’s turn ends', async () => {
  const key = sessionKey(runtimeId('agent'), sessionId('chat'))
  const base = 'a'.repeat(40), first = 'b'.repeat(40), amended = 'c'.repeat(40)
  const diffTo = (title: string) => `diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# Old\n+# ${title}`
  let head = first
  const turn = (id: string, status: string) => ({ id, status, items: [] })
  let session = { id: sessionId('chat'), runtime: runtimeId('agent'), cwd: '/w', status: { type: 'idle' }, turns: [turn('t1', 'completed')] } as unknown as Session
  let snapshot: AppSnapshot = { ...emptySnapshot(), workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'], activeSessionKey: key, sessions: new Map([[key, session]]) }
  const listeners = new Set<() => void>()
  let finishAmended!: (value: { diff: string }) => void
  const publish = (next: Partial<Session>): void => {
    session = { ...session, ...next } as Session
    snapshot = { ...snapshot, sessions: new Map([[key, session]]) }
    listeners.forEach(one => one())
  }
  const ask = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'git/status') return { ...STATUS, headSha: head, files: [] }
    if (method === 'session/reviewBase') return { sha: base, source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    if (method === 'git/diffRange') {
      if (params.to === amended) return new Promise(resolve => { finishAmended = resolve })
      return { diff: diffTo('New — beta') }
    }
    return { diff: '' }
  })
  const store = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot: () => snapshot, transport: { request: ask }, openFile: vi.fn(), notice: vi.fn(), selectWork: () => true, focusView: vi.fn(),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider>
          <DestinationPageScope owner="destination:changes-review" active>
            <ChangesReview root="/w" returnTo={{ kind: 'conversation', session: key }} />
          </DestinationPageScope>
          <TopBarOutlet owner="destination:changes-review" fallback={{ place: null, more: () => null }} />
        </TopBarProvider>
      </StoreProvider>,
    )
  })
  await flush(); await flush()
  expect(container.textContent).toContain('New — beta')
  expect(container.textContent).not.toContain('The agent is working')
  await act(async () => publish({ status: { type: 'active' }, turns: [turn('t1', 'completed'), turn('t2', 'inProgress')] } as unknown as Partial<Session>))
  await flush()
  // While it works the page says so, and that what it shows will move (mara-41).
  expect(container.querySelector('[role="status"]')?.textContent).toContain('The agent is working. Each edit it makes shows here as it lands.')
  head = amended
  await act(async () => publish({ status: { type: 'idle' }, turns: [turn('t1', 'completed'), turn('t2', 'completed')] } as unknown as Partial<Session>))
  await act(async () => new Promise(resolve => setTimeout(resolve, 250)))
  // The earlier answer stays in place, marked, until the amended one lands.
  expect(container.textContent).toContain('Updating…')
  expect(container.textContent).toContain('New — beta')
  await act(async () => finishAmended({ diff: diffTo('New - beta') }))
  await flush(); await flush()
  expect(container.textContent).toContain('New - beta')
  expect(container.textContent).not.toContain('New — beta')
  expect(container.textContent).not.toContain('The agent is working')
})

describe('a review over a conversation waiting on the person', () => {
  const key = sessionKey(runtimeId('agent'), sessionId('chat'))
  const draw = (approvals: AppSnapshot['approvals'], returnTo: WorkView) => {
    const snapshot: AppSnapshot = {
      ...emptySnapshot(),
      workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
      runtimes: [{ id: runtimeId('agent'), presentation: { name: 'Agent One' } }] as unknown as AppSnapshot['runtimes'],
      approvals,
    }
    const returnToWork = vi.fn()
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request }, openFile: vi.fn(), notice: vi.fn(),
      selectWork: () => true, focusView: vi.fn(), returnToWork } as unknown as AppStore
    act(() => {
      root.render(
        <StoreProvider store={store}>
          <TopBarProvider>
            <DestinationPageScope owner="destination:changes-review" active>
              <ChangesReview root="/w" returnTo={returnTo} />
            </DestinationPageScope>
          </TopBarProvider>
        </StoreProvider>,
      )
    })
    return returnToWork
  }
  const pending = (forKey: SessionKey) => ({ key: forKey, approval: { id: 'a-1', type: 'permission' } }) as unknown as AppSnapshot['approvals'][number]

  it('says the conversation is waiting and goes back to answer it', async () => {
    const returnToWork = draw([pending(key)], { kind: 'conversation', session: key })
    await flush()
    const banner = container.querySelector('[role="alert"]')!
    expect(banner.textContent).toContain('Agent One is waiting for your answer')
    const answer = [...banner.querySelectorAll('button')].find(button => button.textContent === 'Answer it')!
    act(() => { answer.click() })
    expect(returnToWork).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when only another conversation is waiting', async () => {
    draw([pending(sessionKey(runtimeId('agent'), sessionId('other')))], { kind: 'conversation', session: key })
    await flush()
    expect(container.textContent).not.toContain('waiting for your answer')
  })
})

/* A clean tree while the agent works said only "No changes yet", and the word
   that the agent was working came only once an edit row existed (mara-41, round 3). */
it('says the agent is working over a clean tree while a turn runs', async () => {
  const key = sessionKey(runtimeId('agent'), sessionId('chat'))
  const session = { id: sessionId('chat'), runtime: runtimeId('agent'), cwd: '/w', status: { type: 'active' }, turns: [{ id: 't1', status: 'inProgress', items: [] }] } as unknown as Session
  const snapshot: AppSnapshot = { ...emptySnapshot(), workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'], activeSessionKey: key, sessions: new Map([[key, session]]) }
  const ask = vi.fn(async (method: string) => {
    if (method === 'git/status') return { ...STATUS, headSha: 'b'.repeat(40), files: [] }
    if (method === 'session/reviewBase') return { sha: 'b'.repeat(40), source: 'recorded' }
    if (method === 'git/isAncestor') return { ancestor: true }
    return { diff: '' }
  })
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request: ask }, openFile: vi.fn(), notice: vi.fn(), selectWork: () => true, focusView: vi.fn(),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider>
          <DestinationPageScope owner="destination:changes-review" active>
            <ChangesReview root="/w" returnTo={{ kind: 'conversation', session: key }} />
          </DestinationPageScope>
        </TopBarProvider>
      </StoreProvider>,
    )
  })
  await flush(); await flush()
  expect(container.textContent).toContain('No changes yet')
  expect(container.querySelector('[role="status"]')?.textContent).toContain('The agent is working. Each edit it makes shows here as it lands.')
})

describe('a walkthrough of the original conversation’s change', () => {
  const place = { part: 'working', path: 'src/a.ts', side: 'after', start: 1, end: 1, available: true }
  const other = { ...place, path: 'docs/guide.md', start: 2, end: 2 }
  const markup = '<img src=x onerror=alert(1)>'
  const files = [
    { part: 'working', path: 'src/a.ts', diff: TREE_DIFF.split('diff --git a/docs')[0], status: 'modified' },
    { part: 'working', path: 'docs/guide.md', diff: 'diff --git a/docs' + TREE_DIFF.split('diff --git a/docs')[1], status: 'modified' },
    { part: 'working', path: markup, diff: '', status: 'untracked' },
  ]
  const stops = [{ title: 'Start with the code', text: markup, places: [place] },
    { title: 'Then read the guide', text: 'The guide explains the change.', places: [other] }]
  const idle = { change: 'change', files, state: 'idle', result: null, uncovered: [] }
  const button = (text: string) => [...container.querySelectorAll('button')].find(node => node.textContent?.trim() === text)
  const click = async (text: string) => {
    expect(button(text), text).toBeDefined()
    await act(async () => button(text)!.click())
  }
  const setup = async (initial: unknown = idle, written: unknown = { ...idle, state: 'queued', queuedId: 'wait' }) => {
    let view = initial
    request.mockClear()
    request.mockImplementation(async (method: string) => {
      if (method === 'walkthrough/read') return view
      if (method === 'walkthrough/write') { view = written; return view }
      if (method === 'walkthrough/cancel') { view = idle; return view }
      return answer(method)
    })
    mount(() => true, true, '/w', '/w', true)
    await flush()
    await click('Walkthrough')
  }

  it('has no view for an unowned change and queues only on click, with a way to cancel', async () => {
    mount(() => true, true, '/w', '/w')
    await flush()
    expect(button('Walkthrough')).toBeUndefined()
    await setup()
    expect(container.textContent).toContain('Adds a message to this conversation')
    expect(request.mock.calls.some(([method]) => method === 'walkthrough/write')).toBe(false)
    await click('Write a walkthrough')
    expect(request).toHaveBeenCalledWith('walkthrough/write', expect.objectContaining({ sessionId: 'chat', change: 'change' }))
    expect(container.textContent).toContain('Waits until the agent is done')
    await click('Cancel')
    expect(request).toHaveBeenCalledWith('walkthrough/cancel', expect.objectContaining({ sessionId: 'chat', id: 'wait' }))
    expect(button('Write a walkthrough')).toBeDefined()
  })

  it('keeps the agent’s order, steps with J/K, highlights a diff and lists uncovered changes as plain text', async () => {
    await setup({ ...idle, result: { stops, omitted: 2, outOfDate: false }, uncovered: [
      { part: 'working', path: 'src/a.ts', side: 'after', start: 11, end: 11 },
      { part: 'working', path: 'src/a.ts', side: 'before', start: 5, end: 5 }, { part: 'working', path: markup },
    ] })
    expect(container.textContent!.indexOf(stops[0]!.title)).toBeLessThan(container.textContent!.indexOf(stops[1]!.title))
    expect(container.querySelector('[data-picked]')?.textContent).toContain('new line')
    expect(container.textContent).toContain('2 locations could not be matched to the change')
    expect(container.textContent).toContain('Not in the walkthrough')
    // A place says which comparison or side it belongs to only when that could be in doubt.
    const uncovered = container.querySelector('[aria-label="Changes not in the walkthrough"]')!
    expect([...uncovered.querySelectorAll('button')].map(row => row.textContent)).toEqual(['src/a.ts:11', 'src/a.ts:5 · Before', markup])
    expect(container.textContent).toContain(markup)
    expect(container.querySelector('img')).toBeNull()
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })))
    expect(container.querySelector('[data-picked]')?.textContent).toContain('there')
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })))
    expect(container.querySelector('[data-picked]')?.textContent).toContain('new line')
    const note = container.querySelector<HTMLButtonElement>('[aria-label="Add a note on line 1"]')!
    await act(async () => note.click())
    expect(button('Add to notes')).toBeDefined()
  })

  it('offers a retry for a failed answer and keeps stale text readable without dead locations', async () => {
    await setup({ ...idle, state: 'failed' })
    expect(container.textContent).toContain('Could not write the walkthrough')
    expect(button('Try again')).toBeDefined()
    expect(button(stops[0]!.title)).toBeUndefined()
    await setup({ ...idle, result: { stops: [{ ...stops[0], places: [{ ...place, available: false }] }], omitted: 0, outOfDate: true } })
    expect(document.body.textContent).toContain('The lines this step explains have changed since it was written.')
    expect(container.textContent).toContain('Out of date')
    expect(container.textContent).toContain('src/a.ts')
    expect(button('Write it again')).toBeDefined()
    expect([...container.querySelectorAll('button')].some(node => node.textContent?.includes('src/a.ts'))).toBe(false)
  })
})
