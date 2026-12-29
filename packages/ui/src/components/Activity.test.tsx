import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey } from '@harnessdesk/protocol'

import { runtimeTint } from '../lib/accounts'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore, type AuditRow } from '../state/store'
import { Activity } from './Activity'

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

const DAY = 86_400_000
const noon = new Date(2026, 8, 25, 12).getTime()
const ROWS: readonly AuditRow[] = [
  { at: noon, runtime: 'codex', sessionId: 's1', kind: 'turn/completed' },
  { at: noon - DAY, runtime: 'codex', sessionId: 's2', kind: 'turn/completed' },
]

it('says a refused credential read in words, not by the record’s own kind', async () => {
  const snapshot = emptySnapshot()
  const refused: AuditRow = { at: noon, runtime: 'codex', sessionId: 's1', kind: 'git/refused', name: 'gh auth token', detail: 'No forge credentials are handed out.' }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadAudit: async () => [refused] } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}>
    <Activity query="" onFoot={() => {}} />
  </StoreProvider>))
  expect(container.textContent).toContain('Refused gh auth token — No forge credentials are handed out.')
  expect(container.textContent).not.toContain('git/refused')
})

it('leaves empty audit counts and the workspace name out of the footer', async () => {
  const snapshot = { ...emptySnapshot(), workspace: { name: 'Sample workspace' } } as unknown as ReturnType<typeof emptySnapshot>
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadAudit: async () => [] } as unknown as AppStore
  const onFoot = vi.fn()
  await act(async () => root.render(<StoreProvider store={store}>
    <Activity query="" onFoot={onFoot} />
  </StoreProvider>))
  expect(onFoot).toHaveBeenLastCalledWith('', '')
})

it('keeps an unmatched Events filter empty instead of drawing an empty card', async () => {
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadAudit: async () => ROWS } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}>
    <Activity query="no matching event" onFoot={() => {}} hideEmpty />
  </StoreProvider>))
  expect(container.textContent).toBe('')
})

it('heads each day of the log with the inspector’s one group line', async () => {
  const snapshot = emptySnapshot()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAudit: async () => ROWS,
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <Activity query="" onFoot={() => {}} />
      </StoreProvider>,
    )
  })

  const days = [...container.querySelectorAll('[data-slot="inspector-group"]')]
  expect(days).toHaveLength(2)
  // Compact group labels use the 12px facts role, with medium secondary ink.
  const label = days[0]?.querySelector('[data-slot="text"]')
  expect(label?.getAttribute('data-role')).toBe('meta')
  expect(label?.getAttribute('data-weight')).toBe('medium')
  expect(label?.getAttribute('data-ink')).toBe('secondary')
  expect(label?.textContent).toContain('25')
})

const mountWith = async (runtimes: unknown[]): Promise<void> => {
  const snapshot = { ...emptySnapshot(), runtimes } as unknown as ReturnType<typeof emptySnapshot>
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAudit: async () => ROWS.slice(0, 1),
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <Activity query="" onFoot={() => {}} />
      </StoreProvider>,
    )
  })
}

it('draws the agent that acted as a face, which follows the shape chosen for faces', async () => {
  await mountWith([{ id: 'codex', presentation: { name: 'Agent runtime' }, capabilities: {} }])
  const tile = container.querySelector('[data-slot="icon-tile"]')
  expect(tile?.className).toContain('rounded-(--hd-face-radius)')
  expect(tile?.getAttribute('data-tint')).toBe(runtimeTint({ id: 'codex', presentation: { name: 'Agent runtime' } }))
})

it('keeps the event glyph a plain square when the agent cannot be named, so it is never taken for someone', async () => {
  await mountWith([])
  const tile = container.querySelector('[data-slot="icon-tile"]')
  expect(tile).not.toBeNull()
  expect(tile?.className).not.toContain('rounded-(--hd-face-radius)')
  expect(tile?.className).toContain('rounded-(--hd-radius-sm)')
})


it('filters the mounted session, sorts newest first and sanitizes agent text', async () => {
  const snapshot = emptySnapshot()
  const rows: readonly AuditRow[] = [
    { at: noon - 1000, runtime: 'fixture-agent', sessionId: 'one', kind: 'library/write', name: 'Older', op: 'skill/update' },
    { at: noon, runtime: 'fixture-agent', sessionId: 'two', kind: 'library/write', name: 'Other session', op: 'skill/update' },
    { at: noon + 1000, runtime: 'fixture-agent', sessionId: 'one', kind: 'library/write', name: '\u001b[31mNewest\u001b[0m', op: 'skill/update' },
  ]
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, loadAudit: async () => rows } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}>
    <Activity query="" sessionKeys={[sessionKey(runtimeId('fixture-agent'), sessionId('one'))]} onFoot={() => {}} />
  </StoreProvider>))
  const text = container.textContent!
  expect(text).not.toContain('Other session')
  expect(text.indexOf('Newest')).toBeLessThan(text.indexOf('Older'))
  expect(text).not.toContain('\u001b')
  expect(text).not.toContain('fixture-agent')
  expect(text).toContain('Runtime')
})
