import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionKey, turnId, type Session } from '@harnessdesk/protocol'

import { StoreProvider, PaneProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { requestChangesReveal } from '../lib/changes-reveal'
import { lineNotes } from '../lib/line-notes'
import { ChangesView } from './Details'

/*
 * Blind test round 3, G4: the agent committed its edit in a new worktree, and
 * Changes said "No changes yet" while the merge card beside it offered to
 * merge the commit. Changes now reads what the conversation committed on its
 * branch since it started, names it apart from what is not committed, opens
 * there on Review, and takes line notes on it.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const KEY = sessionKey('fixture', 'worktree')
const BRANCH_DIFF = [
  'diff --git a/README.md b/README.md',
  'index 1111111..2222222 100644',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1,2 +1,2 @@',
  '-# Lantern Drift',
  '+# Lantern Drift — beta',
  ' ',
].join('\n')

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove(); lineNotes.clear(String(KEY)) })

const rig = async ({ base = BASE, files = [] as readonly { path: string; status: string; staged: boolean }[] } = {}) => {
  const session = { runtime: 'fixture', id: 'worktree', cwd: '/work/wt', status: { type: 'idle' }, turns: [{ id: turnId('t1'), status: 'completed', items: [] }] } as unknown as Session
  const snapshot = { ...emptySnapshot(), activeSessionKey: KEY, sessions: new Map([[KEY, session]]), workspace: { path: '/work/wt', name: 'wt', lastOpenedAt: 1 } } as AppSnapshot
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'git/status') return { root: '/work/wt', branch: 'harnessdesk/readme', headSha: HEAD, ahead: 1, behind: 0, files }
    if (method === 'session/reviewBase') return { sha: base, source: 'recorded' }
    if (method === 'git/diffRange') return { diff: params.from === BASE && params.to === HEAD ? BRANCH_DIFF : '' }
    return { diff: '' }
  })
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, notice: vi.fn(), transport: { request } } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'owner', view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><ChangesView /></PaneProvider></StoreProvider>))
  return request
}

const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label || one.getAttribute('aria-label') === label)

it('shows what the conversation committed on its branch, never "No changes yet"', async () => {
  const request = await rig()
  expect(host.textContent).not.toContain('No changes yet')
  expect(host.textContent).toContain('Committed on this branch · 1')
  expect(host.textContent).toContain('README.md')
  // The tree is clean, and says so under its own name.
  expect(host.textContent).toContain('Not committed · 0')
  expect(request).toHaveBeenCalledWith('git/diffRange', { root: '/work/wt', from: BASE, to: HEAD })
})

it('says "No changes yet" only when nothing is committed since the start either', async () => {
  await rig({ base: HEAD })
  expect(host.textContent).toContain('No changes yet')
  expect(host.textContent).not.toContain('Committed on this branch')
})

it('opens the committed file on Review, and takes a line note there', async () => {
  await rig()
  expect(host.querySelector('button[aria-label^="Add a note"]')).toBeNull()
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  // The file the turn edited is open at its diff, with the visible note button on each line.
  const plus = host.querySelector<HTMLButtonElement>('button[aria-label="Add a note on line 1"]')
  expect(plus).not.toBeNull()
  await act(async () => plus!.click())
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note for the agent"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Use a hyphen')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Add note')!.click())
  expect(lineNotes.of(String(KEY)).map(note => note.note)).toEqual(['Use a hyphen'])
  expect(lineNotes.of(String(KEY))[0]!.quoted).toContain('README.md:1')
  expect(host.textContent).toContain('Send note to agent')
})

it('lands on the file in the tree when the turn left it uncommitted', async () => {
  await rig({ files: [{ path: 'README.md', status: 'modified', staged: false }] })
  await act(async () => requestChangesReveal(KEY, ['README.md']))
  // The uncommitted file is the one open (Stage belongs to the tree), not its committed twin.
  expect(button('Stage')).toBeDefined()
  expect([...host.querySelectorAll('button')].filter(one => one.textContent === 'Revise…')).toHaveLength(1)
})
