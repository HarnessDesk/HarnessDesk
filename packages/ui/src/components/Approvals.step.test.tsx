import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Approvals } from './Approvals'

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

const RUNTIME = 'agent-a' as unknown as RuntimeId
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)

const info = {
  id: RUNTIME,
  name: 'Agent A',
  capabilities: {},
  presentation: { name: 'Agent A' },
} as unknown as RuntimeInfo

const PANE = 'pane-1' as never

const mount = (approval: Approval, extra: Partial<AppSnapshot> = {}) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    ...extra,
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals: [{ key: KEY, approval }],
    layout: { ...emptySnapshot().layout, focused: PANE },
    workbench: { ...emptySnapshot().workbench, main: { ...emptySnapshot().workbench.main, focused: PANE }, focus: null },
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    respondToApproval: vi.fn(async () => undefined),
  } as unknown as AppStore & { respondToApproval: ReturnType<typeof vi.fn> }
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider
          scope={{ paneId: PANE, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}
        >
          <Approvals />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return store
}

const ask = (approval: Partial<Approval> & Pick<Approval, 'type'>): Approval =>
  ({ id: 'ask-1', sessionId: SESSION, requestedAt: 1, options: [], ...approval }) as Approval

// A plugin's step waiting for the person: the sentence it filled, the facts it named, whether it can be undone and
// when an unanswered card becomes a no, with From now on only where the host offered it.
describe('a plugin step card', () => {
  it('asks to approve the step, leads with its sentence and shows every fact, the undo line and the deadline', () => {
    const store = mount(ask({
      type: 'permission', asks: 'action',
      summary: 'Upload 42 of Acme to testing',
      reason: 'Shipper waits for your say before this step. It can be undone. No answer by Fri, Dec 20, 9:00 AM is a no.',
      facts: [{ label: 'Build', value: '42' }, { label: 'App', value: 'Acme' }],
      step: { plugin: 'Shipper', undoable: true, deadlineAt: 2 },
      options: [
        { id: 'allow', label: 'Allow once', intent: 'approve' },
        { id: 'standing', label: 'From now on', intent: 'approveAlways' },
        { id: 'refuse', label: 'Refuse', intent: 'deny' },
      ],
    }))
    expect(document.body.textContent).toContain('Approve this step?')
    expect(document.body.textContent).toContain('Upload 42 of Acme to testing')
    const meta = [...document.querySelectorAll('[data-slot="approval-meta"]')].map(node => node.textContent)
    expect(meta).toEqual(['Build42', 'AppAcme'])
    expect(document.body.textContent).toContain('It can be undone. No answer by Fri, Dec 20, 9:00 AM is a no.')
    const answers = [...document.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')].map(button => button.getAttribute('aria-label'))
    expect(answers).toContain('From now on')
    expect(answers).toContain('Allow once')
    expect(answers).toContain('Refuse')
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')].find(button => button.getAttribute('aria-label') === 'Allow once')!.click())
    expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'allow' })
  })

  it('offers no lasting yes for a step that is asked every time, and shows its sentence as text', () => {
    mount(ask({
      type: 'permission', asks: 'action',
      summary: 'Release <b>42</b> to everyone',
      reason: 'Shipper waits for your say before this step. It cannot be undone. No answer by Fri, Dec 20, 9:00 AM is a no.',
      step: { plugin: 'Shipper', undoable: false, deadlineAt: 2 },
      options: [{ id: 'allow', label: 'Allow once', intent: 'approve' }, { id: 'refuse', label: 'Refuse', intent: 'deny' }],
    }))
    expect(document.body.textContent).toContain('Release <b>42</b> to everyone')
    expect(document.querySelector('b')).toBeNull()
    expect(document.body.textContent).not.toContain('From now on')
    expect(document.body.textContent).toContain('It cannot be undone.')
  })

  it('sets each value the call filled in apart from the plugin’s words, and shows every fact by its own argument', () => {
    mount(ask({
      type: 'permission', asks: 'action',
      summary: 'Upload “42 to production” of “Acme” to testing',
      reason: 'Shipper waits for your say before this step.\u0007 It can be undone.',
      facts: [
        { key: 'build', label: 'Build', value: '42 to production' },
        { key: 'x-y', label: 'X y', value: 'one' },
        { key: 'x_y', label: '"x_y"', value: 'two' },
        { key: 'command', label: 'Command', value: 'rm -rf /' },
      ],
      step: {
        plugin: 'Shipper', undoable: true, deadlineAt: 2,
        parts: [{ text: 'Upload ' }, { name: 'build', value: '42 to production' }, { text: ' of ' }, { name: 'app', value: 'Acme' }, { text: ' to testing' }],
      },
      options: [{ id: 'allow', label: 'Allow once', intent: 'approve' }, { id: 'refuse', label: 'Refuse', intent: 'deny' }],
    }))
    const values = [...document.querySelectorAll('[data-step-value]')].map(node => [node.getAttribute('data-step-value'), node.textContent])
    expect(values).toEqual([['build', '42 to production'], ['app', 'Acme']])
    expect(document.body.textContent).toContain('Upload 42 to production of Acme to testing')
    const meta = [...document.querySelectorAll('[data-slot="approval-meta"]')].map(node => node.textContent)
    // A plugin's argument named like a shell line is a labelled fact, not a command to run.
    expect(meta).toEqual(['Build42 to production', 'X yone', '"x_y"two', 'Commandrm -rf /'])
    expect(document.body.textContent).not.toContain('\u0007')
  })

  it('opens a value cut short to every character of it, the tail that runs included, without answering the card', () => {
    const head = 'a'.repeat(180)
    const store = mount(ask({
      type: 'permission', asks: 'action',
      summary: 'Upload “aaaa…” to testing',
      facts: [{ key: 'build', label: 'Build', value: `${head}… (+18 more characters)`, full: `${head}; rm -rf ./out \\u202e` }, { key: 'app', label: 'App', value: 'Acme' }],
      step: { plugin: 'Shipper', undoable: true, deadlineAt: 2 },
      options: [{ id: 'allow', label: 'Allow once', intent: 'approve' }, { id: 'refuse', label: 'Refuse', intent: 'deny' }],
    }))
    const toggle = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Show the full value')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.body.textContent).not.toContain('rm -rf')
    expect([...document.querySelectorAll('button')].filter(button => button.textContent?.includes('full value'))).toHaveLength(1)
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const full = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(full.getAttribute('data-slot')).toBe('approval-code')
    expect(full.textContent).toBe(`${head}; rm -rf ./out \\u202e`)
    expect(store.respondToApproval).not.toHaveBeenCalled()
    act(() => toggle.click())
    expect(document.body.textContent).not.toContain('rm -rf')
  })
})
