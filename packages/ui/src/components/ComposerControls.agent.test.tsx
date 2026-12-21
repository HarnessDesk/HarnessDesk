import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { sessionKey, type AgentEntry, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { seatAgentKey } from '../lib/agents'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { AgentControl, PENDING_ADD_MS } from './ComposerControls'

// AgentControl does not render either primitive, but ComposerControls imports
// them through the full design barrel. Keep this focused test from loading
// unrelated design-preview dependencies.
vi.mock('../design', async (importOriginal) => ({ ...(await importOriginal<typeof import('../design')>()), Button: () => null, Dialog: ({ title }: { title: string }) => <div data-test-dialog="">{title}</div> }))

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

const runtime = (id: string, name: string, tagline: string): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: {},
    presentation: { name, tagline },
  }) as unknown as RuntimeInfo

const click = (element: Element): void => {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

it('keeps an unavailable agent on one line with a hover explanation and does not warm it on hover', () => {
  const current = runtime('current', 'Current', 'The current agent.')
  const unavailable = runtime('down', 'Down', 'The unavailable agent.')
  const available = runtime('ready', 'Ready', 'The available agent.')
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [current, unavailable, available],
    activeRuntime: current.id,
    healthByRuntime: {
      down: {
        state: 'unavailable',
        reason: 'crashed',
        message: 'Down exited.',
        remediation: 'Restart it.',
      },
    },
  }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    selectRuntime: vi.fn(async () => {}),
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <AgentControl />
      </StoreProvider>,
    )
  })

  const trigger = document.querySelector<HTMLButtonElement>(
    'button[title$=" — Which runtime starts this conversation"]',
  )
  expect(trigger).not.toBeNull()
  click(trigger!)

  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  const down = rows.find((row) => row.textContent?.includes('Down'))
  const ready = rows.find((row) => row.textContent?.includes('Ready'))

  expect(down?.querySelector('[data-menu-label]')?.textContent).toBe('Down')
  expect(down?.querySelector('[data-menu-hint]')).toBeNull()
  expect(down?.querySelector('[data-slot="issue-mark"]')?.getAttribute('title')).toBe('This runtime cannot start right now. Select it to see what to fix.')
  expect(down?.title).toBe('')
  expect(ready?.textContent).not.toContain('The available agent.')
  expect(ready?.title).toBe('Start this chat with Ready. The available agent.')
  expect(ready?.querySelector('[data-menu-hint]')).toBeNull()
  expect(rows.every(row => row.querySelector('[data-menu-icon]') !== null)).toBe(true)
  act(() => down?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  expect(store.transport.request).not.toHaveBeenCalledWith('runtime/warm', { runtime: 'down' })
  act(() => ready?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  expect(store.transport.request).toHaveBeenCalledWith('runtime/warm', { runtime: 'ready' })
})

it('offers hand-off once as a submenu whose recipient rows keep their agent marks', () => {
  const current = runtime('current', 'Current', 'The current agent.')
  const target = runtime('target', 'Target', 'The target agent.')
  const key = sessionKey('current', 'handoff-session')
  const live = { id: 'handoff-session', runtime: 'current', cwd: '/preview/project', status: { type: 'idle' },
    createdAt: 1, updatedAt: 1, turns: [], itemsLoaded: true } as unknown as Session
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [current, target], activeRuntime: current.id,
    activeSessionKey: key, sessions: new Map([[key, live]]) }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request: vi.fn(async () => null) } } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  const trigger = document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!
  click(trigger)
  const handoff = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Bring this chat’s work to')
  expect(handoff).toBeDefined()
  expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1)
  // Start fresh with, Switch this chat to, Bring this chat’s work to, and the way to Settings › Runtimes —
  // the plain new conversation first, the hand-off after it.
  expect([...document.querySelectorAll('[role="menuitem"]')].map(one => one.querySelector('[data-menu-label]')?.textContent?.trim()))
    .toEqual(['Start fresh with', 'Switch this chat to', 'Bring this chat’s work to', 'Add a runtime…'])
  expect(document.body.textContent).toContain('Switch this chat to')
  const switchRow = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Switch this chat to')!
  // What switching shares is said on hover, as its siblings say theirs: the composer's menus carry no second line.
  expect(switchRow.querySelector('[data-menu-hint]')).toBeNull()
  expect(switchRow.title).toBe('This conversation goes on with the agent you choose, in the same sidebar entry. Your next message shares recent conversation context with it.')
  expect(document.body.textContent).not.toContain('Hand off to Target…')
  click(handoff!)
  const targetRow = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Target')
  expect(targetRow?.querySelector('[data-menu-icon]')).not.toBeNull()
  expect(targetRow?.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('all')
})

it('a conversation seated as an Agent shows the Agent and the seat it took — even with one runtime', () => {
  const only = runtime('claude-code', 'Claude Code', 'An agent.')
  const key = sessionKey('claude-code', 's1')
  const live = {
    id: 's1',
    runtime: 'claude-code',
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
    settings: { cwd: '/repo', agent: 'code-reviewer', briefDigest: 'd', ceiling: { level: 'edit', hold: 'asked' }, seatLabel: 'Claude · Opus 5 · High', passedOver: [] },
  } as unknown as Session
  const entry = { id: 'code-reviewer', origin: 'builtin', path: '/app/agents/code-reviewer/AGENT.md', digest: 'd', shadows: [], problems: [], definition: { id: 'code-reviewer', name: 'Code reviewer', ceiling: 'edit', ceilingFrom: 'permission', answers: [], produces: [], skills: [], mcp: [], prefer: [], brief: '' } } as AgentEntry
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [only],
    activeRuntime: only.id,
    sessions: new Map([[key, live]]),
    activeSessionKey: key,
    seatAgents: new Map([[seatAgentKey('/repo', 'code-reviewer'), entry]]),
  }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    readSeatAgent: vi.fn(),
    // Not recorded — this fixture never made this Seat declare an attachment.
    seatRecord: vi.fn(async () => null),
    readSeatAttachments: vi.fn(async () => null),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <AgentControl />
      </StoreProvider>,
    )
  })
  const trigger = document.querySelector<HTMLButtonElement>('button[title="Seated as Code reviewer on Claude · Opus 5 · High"]')
  expect(trigger?.textContent).toContain('Code reviewer')
  click(trigger!)
  expect(document.body.textContent).toContain('As Code reviewer, on Claude · Opus 5 · High')
})

const seatedFixture = () => {
  const only = runtime('claude-code', 'Claude Code', 'An agent.')
  const key = sessionKey('claude-code', 's1')
  const live = {
    id: 's1',
    runtime: 'claude-code',
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
    settings: { cwd: '/repo', agent: 'code-reviewer', briefDigest: 'd', ceiling: { level: 'edit', hold: 'asked' }, seatLabel: 'Claude · Opus 5 · High', passedOver: [] },
  } as unknown as Session
  const entry = { id: 'code-reviewer', origin: 'builtin', path: '/app/agents/code-reviewer/AGENT.md', digest: 'd', shadows: [], problems: [], definition: { id: 'code-reviewer', name: 'Code reviewer', ceiling: 'edit', ceilingFrom: 'permission', answers: [], produces: [], skills: [], mcp: [], prefer: [], brief: '' } } as AgentEntry
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [only],
    activeRuntime: only.id,
    sessions: new Map([[key, live]]),
    activeSessionKey: key,
    seatAgents: new Map([[seatAgentKey('/repo', 'code-reviewer'), entry]]),
  }
  return snapshot
}

const settle = () => act(async () => {})

it('a not-loaded declaration rides on the seat row’s hover, read by the Seat’s own immutable id', async () => {
  const snapshot = seatedFixture()
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    readSeatAgent: vi.fn(),
    seatRecord: vi.fn(async (runtime: string, sessionId: string) => {
      expect([runtime, sessionId]).toEqual(['claude-code', 's1'])
      return { id: 'seat-77' }
    }),
    readSeatAttachments: vi.fn(async (seat: string) => {
      expect(seat).toEqual('seat-77')
      return {
        version: 1, seat, agentDigest: 'd'.repeat(64), runtime: 'claude-code', build: '1.0.0',
        epoch: 0, observedAt: 1, skillsMode: 'allowlist', mcpMode: 'runtime-defaults',
        declarations: [
          { kind: 'skill', name: 'review', identity: { kind: 'skill', name: 'review', digest: 'a'.repeat(64), source: 'library', pathLabel: 'p' }, problem: null },
          { kind: 'skill', name: 'lint', identity: null, problem: 'Could not resolve this name.' },
        ],
        results: [{ identity: { kind: 'skill', name: 'review', digest: 'a'.repeat(64), source: 'library', pathLabel: 'p' }, status: 'loaded', reason: null }],
        restored: false,
      }
    }),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <AgentControl />
      </StoreProvider>,
    )
  })
  await settle()
  const trigger = document.querySelector<HTMLButtonElement>('button[title="Seated as Code reviewer on Claude · Opus 5 · High"]')
  click(trigger!)
  const seat = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(one => one.title.includes('1 attachment did not load'))
  expect(seat).toBeDefined()
  expect(seat!.querySelector('[data-menu-hint]')).toBeNull()
})

it('a fully loaded seat earns no hint — silence is not "nothing to say", it is nothing wrong', async () => {
  const snapshot = seatedFixture()
  const identity = { kind: 'skill' as const, name: 'review', digest: 'a'.repeat(64), source: 'library' as const, pathLabel: 'p' }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    readSeatAgent: vi.fn(),
    seatRecord: vi.fn(async () => ({ id: 'seat-77' })),
    readSeatAttachments: vi.fn(async (seat: string) => ({
      version: 1, seat, agentDigest: 'd'.repeat(64), runtime: 'claude-code', build: '1.0.0',
      epoch: 0, observedAt: 1, skillsMode: 'allowlist', mcpMode: 'runtime-defaults',
      declarations: [{ kind: 'skill', name: 'review', identity, problem: null }],
      results: [{ identity, status: 'loaded', reason: null }],
      restored: false,
    })),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <AgentControl />
      </StoreProvider>,
    )
  })
  await settle()
  const trigger = document.querySelector<HTMLButtonElement>('button[title="Seated as Code reviewer on Claude · Opus 5 · High"]')
  click(trigger!)
  expect(document.body.textContent).not.toContain('did not load')
})

it('a plain conversation on a one-runtime desk names its runtime, and reads nothing about an Agent', () => {
  const only = runtime('claude-code', 'Claude Code', 'An agent.')
  const key = sessionKey('claude-code', 's1')
  const live = {
    id: 's1',
    runtime: 'claude-code',
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
    settings: { cwd: '/repo', model: 'opus-5' },
  } as unknown as Session
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [only],
    activeRuntime: only.id,
    sessions: new Map([[key, live]]),
    activeSessionKey: key,
  }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readSeatAgent: vi.fn() } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <AgentControl />
      </StoreProvider>,
    )
  })
  expect(container.querySelector('button[title="This conversation is with Claude Code"]')).not.toBeNull()
  expect(store.readSeatAgent).not.toHaveBeenCalled()
})

it('offers an agent installed on this Mac in the draft picker, and one Add starts the draft with it', async () => {
  const only = runtime('current', 'Current', 'The current agent.')
  const added = runtime('other', 'Other', 'The other agent.')
  let snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [only], activeRuntime: only.id }
  const listeners = new Set<() => void>()
  const publish = (next: AppSnapshot) => { snapshot = next; act(() => listeners.forEach(listener => listener())) }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
    agentCatalog: vi.fn(async () => [{ key: 'other', name: 'Other', available: true, requires: { found: true }, registered: false }]),
    acpRegistry: vi.fn(async () => ({ agents: [] })),
    checkRuntime: vi.fn(async () => {}),
    addAgent: vi.fn(async () => {
      publish({ ...snapshot, runtimes: [only, added] })
      return 'other'
    }),
    selectRuntime: vi.fn(async () => {}),
  } as unknown as AppStore

  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title$=" — Which runtime starts this conversation"]')!)
  await act(async () => { await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)) })

  expect(document.body.textContent).toContain('Installed on this Mac')
  // A draft's agents sit under the title a conversation's menu uses (blind test round 26).
  expect(document.body.textContent).toContain('Switch agent')
  expect(document.body.textContent).not.toContain('Start with')
  const offer = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(row => row.querySelector('[data-menu-label]')?.textContent === 'Other')
  expect(offer).toBeDefined()
  expect(offer?.title).toBe('Adds Other to your agents here, using its own sign-in, and starts this conversation with it. Nothing is installed.')
  // The verb is the value, not a second line (rule 9).
  expect(offer?.querySelector('[data-menu-hint]')).toBeNull()
  expect(offer?.textContent).toContain('Add')

  await act(async () => { offer!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'other' })
  expect(store.selectRuntime).toHaveBeenCalledWith('other', { thisChat: true })
  // The menu stayed open, and the offer became a runtime to start with.
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map(row => row.querySelector('[data-menu-label]')?.textContent)
  expect(rows).toEqual(['Current', 'Other'])
  expect(document.body.textContent).not.toContain('Installed on this Mac')
})

it('leaves the draft on its agent and offers Add again when adding fails', async () => {
  const only = runtime('current', 'Current', 'The current agent.')
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [only], activeRuntime: only.id }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    agentCatalog: vi.fn(async () => [{ key: 'other', name: 'Other', available: true, requires: { found: true }, registered: false }]),
    acpRegistry: vi.fn(async () => ({ agents: [] })),
    checkRuntime: vi.fn(async () => {}),
    addAgent: vi.fn(async () => { throw new Error('Could not add Other') }),
    selectRuntime: vi.fn(async () => {}),
  } as unknown as AppStore

  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title$=" — Which runtime starts this conversation"]')!)
  await act(async () => { await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)) })
  const offer = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(row => row.querySelector('[data-menu-label]')?.textContent === 'Other')
  await act(async () => { offer()!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise(resolve => setTimeout(resolve, 0)) })

  expect(store.addAgent).toHaveBeenCalledWith({ template: 'other' })
  expect(store.selectRuntime).not.toHaveBeenCalled()
  expect(offer()?.textContent).toContain('Add')
  expect(offer()?.textContent).not.toContain('Adding')
})

it('starts a new chat with another agent, carrying nothing, from a conversation that already has turns', () => {
  const current = runtime('current', 'Current', 'The current agent.')
  const target = runtime('target', 'Target', 'The target agent.')
  const key = sessionKey('current', 'chat-session')
  const live = { id: 'chat-session', runtime: 'current', cwd: '/preview/project', status: { type: 'idle' },
    createdAt: 1, updatedAt: 1, turns: [{ id: 't1', items: [] }], itemsLoaded: true } as unknown as Session
  const snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [current, target], activeRuntime: current.id,
    activeSessionKey: key, sessions: new Map([[key, live]]) }
  const newChatWith = vi.fn(async () => {})
  const handOff = vi.fn(async () => {})
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, transport: { request: vi.fn(async () => null) }, newChatWith, handOff } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!)
  const newChat = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Start fresh with')!
  expect(newChat.title).toBe('Starts an empty conversation in this project. Nothing from this chat goes with it, and this chat stays as it is.')
  click(newChat)
  const targetRow = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === 'Target')!
  click(targetRow)
  expect(newChatWith).toHaveBeenCalledWith('target')
  expect(handOff).not.toHaveBeenCalled()
})

const conversationWithOffer = ({ holdRow = false }: { holdRow?: boolean } = {}) => {
  const current = runtime('current', 'Current', 'The current agent.')
  const added = runtime('other', 'Other', 'The other agent.')
  const key = sessionKey('current', 'chat-session')
  const live = { id: 'chat-session', runtime: 'current', cwd: '/preview/project', status: { type: 'idle' },
    createdAt: 1, updatedAt: 1, turns: [{ id: 't1', items: [] }], itemsLoaded: true } as unknown as Session
  let snapshot: AppSnapshot = { ...emptySnapshot(), status: 'open', runtimes: [current], activeRuntime: current.id,
    activeSessionKey: key, sessions: new Map([[key, live]]) }
  const listeners = new Set<() => void>()
  const publish = (next: AppSnapshot) => { snapshot = next; act(() => listeners.forEach(listener => listener())) }
  const store = {
    transport: { request: vi.fn(async () => null) },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
    agentCatalog: vi.fn(async () => [{ key: 'other', name: 'Other', available: true, requires: { found: true }, registered: false }]),
    acpRegistry: vi.fn(async () => ({ agents: [] })),
    checkRuntime: vi.fn(async () => {}),
    // The host answers the register first; the new row arrives after, as runtime/added.
    addAgent: vi.fn(async () => { if (!holdRow) setTimeout(() => publish({ ...snapshot, runtimes: [current, added] }), 0); return 'other' }),
    selectRuntime: vi.fn(async () => {}),
    newChatWith: vi.fn(async () => {}),
    handOff: vi.fn(async () => {}),
  } as unknown as AppStore
  const otherKey = sessionKey('current', 'other-chat')
  const other = { ...live, id: 'other-chat' } as unknown as Session
  return Object.assign(store, {
    /** The added agent's row arrives, as `runtime/added`. */
    arrive: () => publish({ ...snapshot, runtimes: [current, added] }),
    /** The user moves to another conversation. */
    switchChat: () => publish({ ...snapshot, activeSessionKey: otherKey, sessions: new Map([[key, live], [otherKey, other]]) }),
  })
}

const menuRow = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  .find(one => one.querySelector('[data-menu-label]')?.textContent?.trim() === text)

const settleMenu = () => act(async () => { await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)) })

it('offers an agent installed but not added inside a conversation’s Bring this chat’s work to, adding it on the way', async () => {
  const store = conversationWithOffer()
  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!)
  await settleMenu()
  // No separate Add section saying this chat keeps its agent: the way on is the choice itself.
  expect(document.body.textContent).not.toContain('this chat keeps its agent')
  click(menuRow('Bring this chat’s work to')!)
  expect(document.body.textContent).toContain('Installed on this Mac, not added yet')
  const offer = menuRow('Other')!
  expect(offer.title).toBe('Adds Other to your agents here, using its own sign-in, then asks what to bring from this chat. Nothing is installed.')
  expect(offer.querySelector('[data-menu-hint]')).toBeNull()
  click(offer)
  await settleMenu()
  await settleMenu()
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'other' })
  // The conversation keeps its agent: adding never switches a chat in place.
  expect(store.selectRuntime).not.toHaveBeenCalled()
  // The hand-off still asks what to carry; nothing is handed off unasked.
  expect(document.querySelector('[data-test-dialog]')?.textContent).toBe('Hand off to Other')
  expect(store.handOff).not.toHaveBeenCalled()
  // Warmed on the way, as the empty-chat path warms it.
  expect(store.transport.request).toHaveBeenCalledWith('runtime/warm', { runtime: 'other' })
})

it('starts an empty chat with an agent installed but not added, once its row has arrived', async () => {
  const store = conversationWithOffer()
  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!)
  await settleMenu()
  click(menuRow('Start fresh with')!)
  click(menuRow('Other')!)
  await settleMenu()
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'other' })
  await settleMenu()
  expect(store.newChatWith).toHaveBeenCalledWith('other')
  expect(store.selectRuntime).not.toHaveBeenCalled()
})

const pickOffer = async (store: AppStore, submenu: string) => {
  act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
  click(document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!)
  await settleMenu()
  click(menuRow(submenu)!)
  click(menuRow('Other')!)
  await settleMenu()
  expect(store.addAgent).toHaveBeenCalledWith({ template: 'other' })
}

it.each(['Start fresh with', 'Bring this chat’s work to'])('drops an added agent picked from %s when the user leaves that chat before it arrives', async (submenu) => {
  const store = conversationWithOffer({ holdRow: true })
  await pickOffer(store, submenu)
  store.switchChat()
  store.arrive()
  await settleMenu()
  expect(store.newChatWith).not.toHaveBeenCalled()
  expect(document.querySelector('[data-test-dialog]')).toBeNull()
  expect(store.handOff).not.toHaveBeenCalled()
})

it('drops an added agent whose row never arrives, so a late row acts on nothing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const store = conversationWithOffer({ holdRow: true })
    act(() => root.render(<StoreProvider store={store}><AgentControl /></StoreProvider>))
    click(document.querySelector<HTMLButtonElement>('button[title="This conversation is with Current"]')!)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    click(menuRow('Start fresh with')!)
    click(menuRow('Other')!)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(store.addAgent).toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(PENDING_ADD_MS) })
    store.arrive()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(store.newChatWith).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
