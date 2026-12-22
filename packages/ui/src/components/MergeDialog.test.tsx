import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type GitRefsSummary, type SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { MergeDialog } from './GitDialogs'

/** The merge picker names a session branch by its conversation and preselects the one in front (#2444). */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const AGENT = runtimeId('sample-agent')
const row = (id: string, title: string, branch: string): SessionSummary => ({
  id: sessionId(id), runtime: AGENT, title, preview: null, cwd: `/w/${id}`, status: { type: 'idle' }, createdAt: 1, updatedAt: 1,
  worktree: { path: `/w/${id}`, branch, state: 'present' },
})
const branch = (name: string, current = false) => ({ name, current, sha: 'a'.repeat(40), upstream: null, ahead: 0, behind: 0, gone: false })
const REFS = {
  branch: 'main',
  branches: [branch('main', true), branch('harnessdesk/session-aaa'), branch('harnessdesk/session-bbb')],
  remotes: [],
  tags: [],
} as unknown as GitRefsSummary

const mount = async (active: string | null, refs: GitRefsSummary = REFS, fixed: { fixedRef?: string; fixedLabel?: string } = {}) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    history: [row('a', 'Fix the parser', 'harnessdesk/session-aaa'), row('b', 'Add dark mode', 'harnessdesk/session-bbb')],
    activeSessionKey: active,
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request: vi.fn() },
  } as unknown as AppStore
  await act(async () => {
    root.render(<StoreProvider store={store}><MergeDialog root="/repo" refs={refs} {...fixed} onDone={() => {}} /></StoreProvider>)
  })
  return document.querySelector<HTMLSelectElement>('select[aria-label="What to merge"]')!
}

it('lists a session branch by its conversation, with the branch as the hover', async () => {
  const select = await mount(null)
  const option = [...select.options].find((entry) => entry.value === 'harnessdesk/session-aaa')!
  expect(option.textContent).toBe('Fix the parser')
  expect(option.title).toBe('harnessdesk/session-aaa')
})

it('names a fixed commit by what it is to the person, never by forty characters', async () => {
  const sha = 'b8ffb2483b81c2e96d7ecde01e7ac4923bd8b6fb'
  expect((await mount(null, REFS, { fixedRef: sha })).selectedOptions[0]!.textContent).toBe('b8ffb24')
  const select = await mount(null, REFS, { fixedRef: sha, fixedLabel: 'Attempt A · b8ffb24' })
  expect(select.selectedOptions[0]!.textContent).toBe('Attempt A · b8ffb24')
  expect(select.selectedOptions[0]!.title).toBe(`Commit ${sha}`)
  expect(select.value).toBe(sha)
  expect(document.body.textContent).toContain('Changes lists the files to settle')
})

it('preselects the focused conversation\'s branch', async () => {
  const select = await mount(sessionKey(AGENT, 'b'))
  expect(select.value).toBe('harnessdesk/session-bbb')
})

it('preselects nothing when no conversation with a branch is in front', async () => {
  const select = await mount(null)
  expect(select.value).toBe('')
  const merge = [...document.querySelectorAll<HTMLButtonElement>('button')].find((entry) => entry.textContent === 'Merge')!
  expect(merge.disabled).toBe(true)
})

it('in the focused conversation\'s own checkout, preselects the main line to bring in', async () => {
  const inSession = {
    branch: 'harnessdesk/session-bbb',
    branches: [branch('main'), branch('harnessdesk/session-aaa'), branch('harnessdesk/session-bbb', true)],
    remotes: [],
    tags: [],
  } as unknown as GitRefsSummary
  const select = await mount(sessionKey(AGENT, 'b'), inSession)
  expect(select.value).toBe('main')
})
