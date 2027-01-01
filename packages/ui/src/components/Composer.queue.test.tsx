import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type HostMethodName, type RuntimeInfo, type Session, type SessionQueue } from '@harnessdesk/protocol'

import { Toaster, toast } from '../design'
import type { TransportEvents } from '../lib/transport'
import { StoreProvider } from '../state/context'
import { draftsOf, newSessionDraftKey } from '../state/drafts'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { Composer } from './Composer'
import { Notices } from './Notices'
import { escapeSurface } from '../lib/overlays'

/**
 * What Enter does, and when.
 *
 * The bug this replaced: mid-turn, Enter called `turn/steer`, which only one
 * of the four agents implements. For the rest the composer had already
 * cleared itself and the message was gone — replaced by an error toast. So
 * the tests below are about **where a typed message ends up**, in each of the
 * three states the composer can be in.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let mountedSnapshot: AppSnapshot
let mountedStore: AppStore
let mountedListeners = new Set<() => void>()
let mockRecoveries: AppSnapshot['recoverableDrafts'] = new Map()

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  container = document.createElement('div')
  mockRecoveries = new Map()
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
  sessionStorage.clear()
})

const KEY = sessionKey('alpha', 's1')

const runtime = (steer: boolean): RuntimeInfo =>
  ({
    id: 'alpha',
    name: 'Alpha Agent',
    capabilities: { steer, imageInput: true } as RuntimeInfo['capabilities'],
    presentation: { name: 'Alpha Agent' },
  }) as RuntimeInfo

const session = (busy: boolean, items: readonly unknown[] = [], id = 's1', outlasting = false): Session =>
  ({
    id,
    runtime: 'alpha',
    cwd: '/w',
    status: busy ? { type: 'active' } : outlasting ? { type: 'idle', subagentsRunning: true } : { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [
      {
        id: 't1',
        items,
        status: busy ? 'inProgress' : 'completed',
      },
    ],
    itemsLoaded: true,
  }) as unknown as Session

const calls = {
  queue: vi.fn(async (_input: unknown, _key?: unknown, _sendAt?: number, _refuse?: Parameters<AppStore['queue']>[3]) => true),
  steer: vi.fn(async (..._args: Parameters<AppStore['steer']>) => true),
  send: vi.fn(async () => {}),
  interrupt: vi.fn(async (): Promise<boolean> => true),
  stopTasks: vi.fn(async () => {}),
  notice: vi.fn(),
  runCommand: vi.fn(async () => true),
  addRecoverableDraft: vi.fn((key: ReturnType<typeof sessionKey>, draft: Parameters<AppStore['addRecoverableDraft']>[1]) => {
    const drafts = new Map(mountedSnapshot.recoverableDrafts)
    const items = drafts.get(key) ?? []
    draftsOf(mountedStore).addRecoverable(key, draft)
    drafts.set(key, draftsOf(mountedStore).recoverable(key))
    mockRecoveries = drafts
    mountedSnapshot = { ...mountedSnapshot, recoverableDrafts: drafts }
    mountedListeners.forEach((listener) => listener())
  }),
  removeRecoverableDraft: vi.fn((key: ReturnType<typeof sessionKey>, id: number) => {
    const drafts = new Map(mountedSnapshot.recoverableDrafts)
    drafts.set(key, (drafts.get(key) ?? []).filter((entry) => entry.id !== id))
    mockRecoveries = drafts
    mountedSnapshot = { ...mountedSnapshot, recoverableDrafts: drafts }
    mountedListeners.forEach((listener) => listener())
  }),
  restoreRecoverableDraft: vi.fn((key: ReturnType<typeof sessionKey>, id: number) => {
    const current = [...(mountedSnapshot.recoverableDrafts.get(key) ?? [])]
    const selected = current.find((entry) => entry.id === id)
    if (!selected) return null
    const live = draftsOf(mountedStore).live(key)
    draftsOf(mountedStore).setLive(key, {
      text: selected.text,
      attachments: selected.attachments.map((attachment, index) => ({
        ...attachment,
        id: attachment.id ?? `restored-${id}-${index}`,
      })),
    })
    if (live && (live.text.trim() || live.attachments.length)) {
      current.push({
        ...live,
        id: Date.now() + current.length,
        createdAt: Date.now(),
        reason: 'saved',
        detail: 'Restore it to swap with the current draft.',
      })
    }
    mountedSnapshot = {
      ...mountedSnapshot,
      recoverableDrafts: new Map(mountedSnapshot.recoverableDrafts).set(key, current.filter((entry) => entry.id !== id)),
    }
    mountedListeners.forEach((listener) => listener())
    return {
      text: selected.text,
      attachments: selected.attachments.map((attachment, index) => ({
        ...attachment,
        id: attachment.id ?? `restored-${id}-${index}`,
      })),
    }
  }),
}

const mount = ({
  busy,
  steer = false,
  queue = null,
  key = KEY,
  items = [],
  outlasting = false,
  tasks = [],
  merge = null,
}: {
  busy: boolean
  /** The merge asked for ahead here, as the host says it stands. */
  merge?: 'waiting' | 'merging' | null
  /** The conversation's background tasks, as the host relays them. */
  tasks?: readonly unknown[]
  /** The turn is over and sub-agents it started are still working. */
  outlasting?: boolean
  steer?: boolean
  queue?: SessionQueue | null
  key?: ReturnType<typeof sessionKey> | null
  /** What the running turn holds so far. */
  items?: readonly unknown[]
}): void => {
  mountedSnapshot = {
    ...emptySnapshot(),
    runtimes: [runtime(steer)],
    activeRuntime: runtime(steer).id,
    health: { state: 'ready' } as AppSnapshot['health'],
    workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    sessions: key ? new Map([[key, session(busy, items, key.split(':').slice(1).join(':'), outlasting)]]) : new Map(),
    activeSessionKey: key,
    queues: queue && key ? new Map([[key, queue]]) : new Map(),
    tasks: key && tasks.length ? new Map([[key, tasks]]) as AppSnapshot['tasks'] : new Map(),
    recoverableDrafts: mockRecoveries,
    merges: merge && key ? new Map([[key, { path: '/w', base: 'main', branch: 'topic', phase: merge, at: 1 }]]) : new Map(),
  }
  mountedStore = {
    reachFor: () => {},
    subscribe: (listener: () => void) => { mountedListeners.add(listener); return () => mountedListeners.delete(listener) },
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => mountedSnapshot,
    transport: { request: vi.fn() },
    ...calls,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={mountedStore}>
        <Composer onChooseProject={() => {}} />
      </StoreProvider>,
    )
  })
}

const textarea = (): HTMLTextAreaElement => {
  const element = container.querySelector('textarea')
  if (!element) throw new Error('no textarea')
  return element
}

const type = (value: string): void => {
  const element = textarea()
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const enter = (modifiers: { meta?: boolean } = {}): void => {
  act(() => {
    textarea().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, metaKey: modifiers.meta ?? false }),
    )
  })
}

beforeEach(() => {
  mountedListeners = new Set()
  for (const call of Object.values(calls)) call.mockClear()
})

describe('the composer while a turn is running', () => {
  for (const reason of ['turn already ended', 'The connection to HarnessDesk was lost.', 'The request timed out.']) {
    it(`keeps the steer message and its failure reason together: ${reason}`, async () => {
      const store = new AppStore('ws://localhost:0/')
      let reject!: (error: Error) => void
      vi.spyOn(store.transport, 'request').mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
      mount({ busy: true, steer: true })
      mountedStore.steer = store.steer.bind(store)
      act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
        detail: { text: 'keep this steer', attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }] },
      })))
      enter({ meta: true })
      type('newer draft')
      await act(async () => reject(new Error(reason)))

      expect(textarea().value).toBe('newer draft')
      expect(container.textContent?.split(reason)).toHaveLength(2)
      expect(store.getSnapshot().notices).toHaveLength(0)
      expect(mockRecoveries.get(KEY)?.[0]).toMatchObject({
        text: 'keep this steer', attachments: [{ name: 'spec.md', path: '/w/spec.md' }],
      })
      act(() => root.unmount())
      root = createRoot(container)
      mount({ busy: true, steer: true })
      expect(container.textContent).toContain(reason)
      const restore = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Restore'))
      act(() => restore?.click())
      expect(textarea().value).toBe('keep this steer')
      expect(container.textContent).toContain('spec.md')
    })
  }

  const runtimeShapes = [
    { name: 'Codex fake', steer: true },
    { name: 'ACP fake', steer: false },
  ] as const

  for (const shape of runtimeShapes) {
    it(`uses only declared steer capability and recovers a refused ⌘↵ on ${shape.name}`, async () => {
      if (shape.steer) calls.steer.mockImplementationOnce(async () => false)
      else calls.queue.mockImplementationOnce(async () => false)
      mount({ busy: true, steer: shape.steer })
      expect(textarea().getAttribute('aria-label')).toBe(shape.steer
        ? 'Type the next message — ↵ queues it, ⌘↵ adds it to this turn'
        : 'Type the next message — it is sent when this turn ends')
      act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
        detail: { text: `typed for ${shape.name}`, attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }] },
      })))
      await act(async () => {
        enter({ meta: true })
        type('newer draft')
        await Promise.resolve()
      })

      expect(shape.steer ? calls.steer : calls.queue).toHaveBeenCalledTimes(1)
      expect(textarea().value).toBe('newer draft')
      expect(container.textContent).toContain('Message not sent')
      const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
      expect(restore).toBeDefined()
      act(() => restore?.click())
      expect(textarea().value).toBe(`typed for ${shape.name}`)
      expect(container.textContent).toContain('spec.md')
      const restoreNewer = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
      expect(restoreNewer).toBeDefined()
      act(() => restoreNewer?.click())
      expect(textarea().value).toBe('newer draft')
    })

    it(`keeps the 25-cap refusal recoverable alongside a newer draft on ${shape.name}`, async () => {
      calls.queue.mockImplementationOnce(async () => false)
      mount({ busy: true, steer: shape.steer })
      type(`the 25th queued refusal for ${shape.name}`)
      await act(async () => {
        enter()
        type('typed after the queue refusal')
        await Promise.resolve()
      })

      expect(calls.queue).toHaveBeenCalledTimes(1)
      expect(textarea().value).toBe('typed after the queue refusal')
      expect(container.textContent).toContain('Message not sent')
      const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
      expect(restore).toBeDefined()
      act(() => restore?.click())
      expect(textarea().value).toBe(`the 25th queued refusal for ${shape.name}`)
      const restoreNewer = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
      expect(restoreNewer).toBeDefined()
      act(() => restoreNewer?.click())
      expect(textarea().value).toBe('typed after the queue refusal')
    })
  }

  it('queues rather than steering, for an agent that cannot steer', () => {
    mount({ busy: true, steer: false })
    type('and then run the tests')
    enter()
    expect(calls.queue).toHaveBeenCalledTimes(1)
    expect(calls.queue.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: 'and then run the tests' }])
    expect(calls.steer).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  /** Steering did not go away — it stopped being what plain Enter means. */
  it('queues on Enter and steers on ⌘Enter, for an agent that can steer', () => {
    mount({ busy: true, steer: true })
    type('also check the types')
    enter()
    expect(calls.queue).toHaveBeenCalledTimes(1)
    expect(calls.steer).not.toHaveBeenCalled()

    type('while you are there')
    enter({ meta: true })
    expect(calls.steer).toHaveBeenCalledTimes(1)
    expect(calls.queue).toHaveBeenCalledTimes(1)
  })

  it('⌘Enter still queues where the agent cannot take it', () => {
    mount({ busy: true, steer: false })
    type('now please')
    enter({ meta: true })
    expect(calls.steer).not.toHaveBeenCalled()
    expect(calls.queue).toHaveBeenCalledTimes(1)
  })

  it('queues on ⌘Enter too while the turn is a review, which Codex will not let anything join', () => {
    mount({ busy: true, steer: true, items: [{ id: 'r', type: 'review', phase: 'entered', review: 'current changes' }] })
    expect(textarea().getAttribute('aria-label')).toBe('Type the next message — it is sent when this turn ends')
    type('then fix what it finds')
    enter({ meta: true })
    expect(calls.steer).not.toHaveBeenCalled()
    expect(calls.queue).toHaveBeenCalledTimes(1)
  })

  it('offers Stop and a queue button, and neither replaces the other', () => {
    mount({ busy: true })
    expect(container.querySelector('[aria-label="Stop"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Queue for after this turn"]')).toBeNull()
    type('something')
    expect(container.querySelector('[aria-label="Stop"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Queue for after this turn"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Send"]')).toBeNull()
  })

  it('says what Enter will do, in terms of what this agent can take', () => {
    mount({ busy: true, steer: false })
    expect(textarea().getAttribute('aria-label')).toBe('Type the next message — it is sent when this turn ends')
    mount({ busy: true, steer: true })
    expect(textarea().getAttribute('aria-label')).toBe('Type the next message — ↵ queues it, ⌘↵ adds it to this turn')
  })

  it('says before a message is written, and on Send once it is, that it calls off the merge that waits', () => {
    mount({ busy: true, steer: true, merge: 'waiting' })
    expect(textarea().placeholder).toBe('A message now calls off the merge')
    type('mind the tests')
    expect(container.querySelector('[aria-label="Queue for after this turn"]')!.getAttribute('title')).toContain('Calls off the merge.')
    expect(container.querySelector('[data-composer-steer]')!.getAttribute('title')).toContain('Calls off the merge.')
    type('')
    // The turn is over and what it left running still holds the merge up.
    mount({ busy: false, merge: 'waiting' })
    expect(textarea().placeholder).toBe('A message now calls off the merge')
    // Once Git is at it, a message calls nothing off.
    mount({ busy: false, merge: 'merging' })
    expect(textarea().placeholder).toBe('Type a reply — / for commands, @ for files')
  })

  it('uses reply wording for an idle conversation', () => {
    mount({ busy: false })
    expect(textarea().getAttribute('aria-label')).toBe('Type a reply — / for commands, @ for files')
  })

  it('puts the draft back when the message did not get anywhere', async () => {
    calls.queue.mockImplementationOnce(async () => false)
    mount({ busy: true })
    type('do not lose me')
    enter()
    await act(async () => {})
    expect(textarea().value).toBe('')
    expect(calls.addRecoverableDraft).toHaveBeenCalledWith(KEY, expect.objectContaining({ text: 'do not lose me' }))
    expect(container.textContent).toContain('Message not sent')
  })

  it('keeps an empty-composer refusal recoverable after the Composer remounts', async () => {
    calls.queue.mockImplementationOnce(async () => false)
    mount({ busy: true })
    type('recover me after reload')
    enter()
    await act(async () => {})
    expect(textarea().value).toBe('')
    expect(mockRecoveries.get(KEY)?.map((draft) => draft.text)).toContain('recover me after reload')

    act(() => root.unmount())
    root = createRoot(container)
    mount({ busy: false })
    expect(textarea().value).toBe('')
    expect(mockRecoveries.get(KEY)?.map((draft) => draft.text)).toContain('recover me after reload')
    expect(container.textContent).toContain('Restore')
  })

  it('keeps a refused steer recoverable without replacing a newer draft', async () => {
    calls.steer.mockImplementationOnce(async () => false)
    mount({ busy: true, steer: true })
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
      detail: { text: 'steer me', attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }] },
    })))
    await act(async () => {
      enter({ meta: true })
      type('newer draft')
      await Promise.resolve()
    })

    expect(textarea().value).toBe('newer draft')
    expect(container.textContent).toContain('Message not sent')
    const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restore).toBeDefined()
    act(() => restore?.click())
    expect(textarea().value).toBe('steer me')
    expect(container.textContent).toContain('spec.md')
    const restoreNewer = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restoreNewer).toBeDefined()
    act(() => restoreNewer?.click())
    expect(textarea().value).toBe('newer draft')
  })

  it('shows a refused draft only in the conversation that sent it', () => {
    mount({ busy: false, key: KEY })
    calls.addRecoverableDraft(KEY, {
      text: 'A private draft',
      attachments: [],
      detail: 'Message not sent. Restore it to the composer.',
    })
    mount({ busy: false, key: sessionKey('alpha', 's2') })
    expect(container.textContent).not.toContain('Message not sent')
    mount({ busy: false, key: KEY })
    expect(container.textContent).toContain('Message not sent')
    const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restore).toBeDefined()
    act(() => restore?.click())
    expect(textarea().value).toBe('A private draft')
  })

  it('shows when a refused draft could not be saved for a reload', () => {
    mockRecoveries = new Map([[KEY, [{
      id: 99,
      createdAt: 99,
      reason: 'refused',
      text: 'memory-only recovery',
      attachments: [],
      detail: "Restore it. Kept until you close this window's view — it could not be saved for a reload.",
    }]]])
    mount({ busy: false })
    expect(container.textContent).toContain('it could not be saved for a reload')
  })

  it('uses plain words for an unsaved queued edit instead of its internal row id', () => {
    const queueRowId = 'queue-internal-77'
    mockRecoveries = new Map([[KEY, [{
      id: 100,
      createdAt: 100,
      reason: 'edit',
      sourceId: queueRowId,
      text: 'recovered edit',
      attachments: [],
      detail: "Your edit wasn't saved — the original was already sent. Restore it to the composer.",
    }]]])
    mount({ busy: false })

    expect(container.textContent).toContain('Edit not saved.')
    expect(container.textContent).toContain("Your edit wasn't saved — the original was already sent.")
    expect(container.textContent).not.toContain(queueRowId)
  })

  it('keeps a refused steer and its chips in recovery when the composer is empty', async () => {
    calls.steer.mockImplementationOnce(async (_input, _key, onFailure) => {
      onFailure?.('The running turn has ended.', true)
      return false
    })
    mount({ busy: true, steer: true })
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
      detail: { text: 'steer me', attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }] },
    })))
    await act(async () => {
      enter({ meta: true })
      await Promise.resolve()
    })
    expect(textarea().value).toBe('')
    expect(mockRecoveries.get(KEY)?.[0]).toMatchObject({
      text: 'steer me',
      attachments: [{ name: 'spec.md', kind: 'file' }],
      detail: 'The running turn has ended.',
    })
    expect(container.textContent).toContain('Restore')
  })

  it('keeps a refused queue recoverable without replacing a newer draft', async () => {
    calls.queue.mockImplementationOnce(async () => false)
    mount({ busy: true })
    type('first message')
    await act(async () => {
      enter()
      type('second message')
      await Promise.resolve()
    })

    expect(textarea().value).toBe('second message')
    expect(container.textContent).toContain('Message not sent')
    const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restore).toBeDefined()
    act(() => restore?.click())
    expect(textarea().value).toBe('first message')
    const restoreNewer = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restoreNewer).toBeDefined()
    act(() => restoreNewer?.click())
    expect(textarea().value).toBe('second message')
  })

  it('returns a refused follow-up to its empty composer with the reason', async () => {
    calls.queue.mockImplementationOnce(async (_input, _key, _sendAt, onRefusal) => {
      onRefusal?.('The saved conversation could not be restored.')
      return false
    })
    mount({ busy: false })
    type('Keep this follow-up')
    await act(async () => { enter() })
    expect(textarea().value).toBe('Keep this follow-up')
    expect(container.textContent).toContain('The saved conversation could not be restored.')
    expect(mockRecoveries.get(KEY)).toBeUndefined()
  })

  it('offers to continue a held reply in a copy and retains words typed while it starts', async () => {
    let onSent: (() => void) | undefined
    const copy = vi.fn((accepted?: () => void) => { onSent = accepted })
    calls.queue.mockImplementationOnce(async (_input, _key, _sendAt, onRefusal) => {
      onRefusal?.('This conversation is open in another app.', copy)
      return false
    })
    mount({ busy: false })
    type('Send these words in a copy')
    await act(async () => { enter() })
    expect(textarea().value).toBe('Send these words in a copy')
    const action = [...container.querySelectorAll('button')].find(button => button.textContent === 'Continue in a copy')
    expect(action).toBeDefined()
    act(() => action?.click())
    expect(copy).toHaveBeenCalledOnce()
    type('Keep these newer words here')
    act(() => onSent?.())
    expect(textarea().value).toBe('Keep these newer words here')
  })

  it('keeps the words and path attachments in the box when the first send is refused before a session exists', async () => {
    calls.queue.mockImplementationOnce(async () => false)
    mount({ busy: false, key: null })
    const draftKey = newSessionDraftKey(mountedSnapshot)
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
      detail: {
        text: 'first message with a file',
        attachments: [{ name: 'spec.md', path: '/w/spec.md', kind: 'file' }],
      },
    })))

    await act(async () => {
      enter()
      await Promise.resolve()
    })

    expect(textarea().value).toBe('first message with a file')
    expect(container.textContent).toContain('spec.md')
    expect(draftsOf(mountedStore).live(draftKey)).toMatchObject({
      text: 'first message with a file',
      attachments: [{ name: 'spec.md', kind: 'file' }],
    })
    expect(mountedSnapshot.recoverableDrafts.get(draftKey) ?? []).toEqual([])
  })

  it('keeps a refused first send and its error with the conversation that refused it', async () => {
    const store = new AppStore('ws://localhost:0/')
    const agent = runtime(false)
    const first = session(false, [], 'first')
    const second = session(false, [], 'second')
    const workspace = { path: '/w', name: 'w', lastOpenedAt: 0 }
    const refusal = 'The agent refused the first message.'
    const send = vi.fn(async ({ sessionId }: { sessionId: string }) => {
      if (sessionId === first.id) throw new Error(refusal)
      return { queuedId: null, sent: true }
    })
    const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { sessionId: string }) => {
      switch (method) {
        case 'runtime/health': return { state: 'idle' }
        case 'runtime/account': return { accounts: [], signInMethods: [] }
        case 'workspace/open': return workspace
        case 'workspace/recent': return [workspace]
        case 'session/create': return create()
        case 'session/read':
        case 'session/resume': return first
        case 'turn/queue': return send(params)
        default: return []
      }
    }) as typeof store.transport.request)
    const { handlers } = store.transport as unknown as { handlers: TransportEvents }
    handlers.onNotification({ method: 'runtime/added', params: { info: agent } })
    await store.selectRuntime(agent.id, { remember: false })
    await store.openWorkspace(workspace.path)
    store.newDraft()
    store.startDraftIn(null)
    act(() => root.render(
      <StoreProvider store={store}>
        <Composer onChooseProject={() => {}} />
        <Notices />
        <Toaster />
      </StoreProvider>,
    ))

    const restoreButton = () => [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Restore')
    const paint = () => act(async () => { await vi.advanceTimersByTimeAsync(50) })
    const firstWords = 'Keep my first message'
    const secondWords = 'Send this in the new conversation'
    try {
      type(firstWords)
      await act(async () => { enter() })
      await paint()
      expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(agent.id, first.id))
      expect(textarea().value).toBe(firstWords)
      expect(restoreButton()).toBeUndefined()
      expect(container.textContent).toContain('Message not sent')
      expect(container.textContent).toContain(refusal)

      act(() => { store.newDraft(); store.startDraftIn(null) })
      await paint()
      const freshDraft = container.textContent
      expect(textarea().value).toBe('')
      type(secondWords)
      await act(async () => { enter() })
      await paint()
      expect(create).toHaveBeenCalledTimes(2)
      expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(agent.id, second.id))
      expect(send.mock.calls.map(([params]) => params)).toEqual([
        { runtime: agent.id, sessionId: first.id, input: [{ type: 'text', text: firstWords }], start: expect.any(String) },
        { runtime: agent.id, sessionId: second.id, input: [{ type: 'text', text: secondWords }], start: expect.any(String) },
      ])
      for (const text of [freshDraft, container.textContent]) {
        expect.soft(text).not.toContain('Message not sent')
        expect.soft(text).not.toContain(refusal)
      }

      await act(async () => { await store.openSession(first.id, { runtime: agent.id }) })
      await paint()
      expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(agent.id, first.id))
      expect(container.textContent).toContain('Message not sent')
      expect(container.textContent).toContain(refusal)
      expect(restoreButton()).toBeUndefined()
      expect(textarea().value).toBe(firstWords)
    } finally {
      act(() => { toast.dismiss() })
    }
  })

  it('recovers a refused first send only in the originating project draft', async () => {
    let refuse!: (delivered: boolean) => void
    calls.queue.mockImplementationOnce(() => new Promise<boolean>((resolve) => { refuse = resolve }))
    mount({ busy: false, key: null })
    const project = mountedSnapshot.workspace
    const draftKey = newSessionDraftKey(mountedSnapshot)
    const restoreButton = () => [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
      detail: { text: 'belongs to a new conversation', attachments: [] },
    })))

    await act(async () => {
      enter()
      await Promise.resolve()
    })
    act(() => {
      mountedSnapshot = {
        ...mountedSnapshot,
        activeSessionKey: KEY,
        sessions: new Map([[KEY, session(false)]]),
      }
      mountedListeners.forEach((listener) => listener())
    })
    expect(textarea().value).toBe('')

    await act(async () => { refuse(false) })

    expect(textarea().value).toBe('')
    expect(mountedSnapshot.recoverableDrafts.get(draftKey)?.[0]?.text)
      .toBe('belongs to a new conversation')
    expect(restoreButton()).toBeUndefined()

    act(() => {
      mountedSnapshot = {
        ...mountedSnapshot,
        activeSessionKey: null,
        workspace: { path: '/other', name: 'other', lastOpenedAt: 0 },
      }
      mountedListeners.forEach((listener) => listener())
    })
    expect(restoreButton()).toBeUndefined()

    act(() => {
      mountedSnapshot = { ...mountedSnapshot, workspace: project }
      mountedListeners.forEach((listener) => listener())
    })
    const restore = restoreButton()
    expect(restore).toBeDefined()
    act(() => restore?.click())
    expect(textarea().value).toBe('belongs to a new conversation')
  })

  it('sends a new draft’s first message while the last draft is still starting', async () => {
    let finish!: (delivered: boolean) => void
    calls.queue.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve }))
    mount({ busy: false, key: null })
    type('Say hello')
    await act(async () => {
      enter()
      await Promise.resolve()
    })
    expect(calls.queue).toHaveBeenCalledTimes(1)

    // "New session": another draft, while the first is still making its conversation.
    mountedSnapshot = { ...mountedSnapshot, draftIds: new Map([[mountedSnapshot.layout.focused, 1]]) }
    mountedListeners.forEach((listener) => listener())
    type('Say goodbye')
    await act(async () => {
      enter()
      await Promise.resolve()
    })

    expect(calls.queue).toHaveBeenCalledTimes(2)
    expect(calls.queue.mock.calls[1]?.[0]).toEqual([{ type: 'text', text: 'Say goodbye' }])
    await act(async () => { finish(true) })
  })

  it('shows an inline queue refusal as a recoverable draft without replacing the composer', () => {
    mount({ busy: false })
    type('my current composer draft')
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:recoverable-draft', {
      detail: {
        text: 'edited queued words',
        attachments: [{
          name: 'Issue 12', path: 'note:Issue 12', kind: 'note',
          text: '<context source="Issue 12">\nbody\n</context>',
        }],
        reason: 'It was delivered before the edit arrived.',
      },
    })))
    expect(textarea().value).toBe('my current composer draft')
    expect(container.textContent).toContain('Could not save the queued message: It was delivered before the edit arrived.')
    const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Restore'))
    expect(restore).toBeDefined()
    act(() => restore?.click())
    expect(textarea().value).toBe('edited queued words')
    expect(container.textContent).toContain('Issue 12')
  })

  it('keeps earlier refused messages when a later retry is refused too', async () => {
    calls.queue.mockImplementationOnce(async () => false).mockImplementationOnce(async () => false)
    mount({ busy: true })
    type('first refused')
    await act(async () => {
      enter()
      type('second refused')
      await Promise.resolve()
    })
    await act(async () => {
      enter()
      type('newest draft')
      await Promise.resolve()
    })

    expect(textarea().value).toBe('newest draft')
    expect(container.querySelectorAll('[data-slot="composer-notice"]')).toHaveLength(2)
    const restore = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="composer-notice"] button')]
    act(() => restore[1]?.click())
    expect(textarea().value).toBe('second refused')
    expect(container.querySelectorAll('[data-slot="composer-notice"]')).toHaveLength(2)
  })

  it('says a draft set aside was kept, and only the refused message was not sent', async () => {
    calls.queue.mockImplementationOnce(async () => false)
    mount({ busy: true })
    type('refused words')
    await act(async () => {
      enter()
      type('newer words')
      await Promise.resolve()
    })
    const notices = () => [...container.querySelectorAll('[data-slot="composer-notice"]')].map(node => node.textContent ?? '')
    expect(notices()).toHaveLength(1)
    expect(notices()[0]).toContain('Message not sent.')
    act(() => container.querySelector<HTMLButtonElement>('[data-slot="composer-notice"] button')!.click())
    expect(textarea().value).toBe('refused words')
    const kept = notices().filter(text => text.includes('Restore it to swap with the current draft.'))
    expect(kept).toHaveLength(1)
    expect(kept[0]).toContain('Draft kept.')
    expect(kept[0]).not.toContain('Message not sent.')
  })

  it('clears recovery after an accepted steer', async () => {
    calls.steer.mockImplementationOnce(async () => true)
    mount({ busy: true, steer: true })
    type('accepted steer')
    await act(async () => {
      enter({ meta: true })
      await Promise.resolve()
    })
    expect(container.textContent).not.toContain('Message not sent')
  })

  it('does not hold an accepted queue as recoverable', async () => {
    calls.queue.mockImplementationOnce(async () => true)
    mount({ busy: true })
    type('accepted queue')
    await act(async () => {
      enter()
      await Promise.resolve()
    })
    expect(textarea().value).toBe('')
    expect(container.textContent).not.toContain('Message not sent')
  })
})

describe('stopping a running turn', () => {
  it('stops, and adds words to, the turn on the screen', async () => {
    mount({ busy: true, steer: true })
    type('Not that file')
    await act(async () => { enter({ meta: true }); await Promise.resolve() })
    expect(calls.steer).toHaveBeenCalledWith([{ type: 'text', text: 'Not that file' }], KEY, expect.any(Function), 't1')
    // The next turn takes its place: a Stop pressed from now on is for that one.
    act(() => {
      const [one] = [...mountedSnapshot.sessions.values()]
      const next = { ...one!, turns: [{ ...one!.turns[0]!, status: 'completed' }, { ...one!.turns[0]!, id: 't2' }] } as unknown as Session
      mountedSnapshot = { ...mountedSnapshot, sessions: new Map([[KEY, next]]) }
      mountedListeners.forEach((listener) => listener())
    })
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't2')
  })

  it('stops on Escape from the composer, and keeps what was typed', () => {
    mount({ busy: true })
    type('half a thought')
    act(() => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't1')
    expect(textarea().value).toBe('half a thought')
  })

  it('leaves Escape alone when nothing is running', () => {
    mount({ busy: false })
    act(() => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(calls.interrupt).not.toHaveBeenCalled()
  })

  it('lets an open find bar take Escape first: it closes, and the turn runs on', () => {
    const closed = vi.fn()
    const leave = escapeSurface(() => { closed(); return true })
    try {
      mount({ busy: true })
      const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      act(() => { textarea().dispatchEvent(press) })
      expect(closed).toHaveBeenCalledTimes(1)
      expect(calls.interrupt).not.toHaveBeenCalled()
      expect(press.defaultPrevented).toBe(true)
    } finally { leave() }
  })

  it('never stops background work on Escape: a dev server outlives a key pressed while typing', () => {
    mount({ busy: false, tasks: [{ id: 't1', state: 'running', stoppable: true, kind: 'shell', command: 'npm run dev', title: 'npm run dev' }] })
    expect(container.querySelector('[aria-label="Stop"]')).toBeNull()
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { textarea().dispatchEvent(press) })
    expect(calls.stopTasks).not.toHaveBeenCalled()
    expect(calls.interrupt).not.toHaveBeenCalled()
    expect(press.defaultPrevented).toBe(false)
  })

  it('leaves Escape to an expanded side-by-side tile, which it closes', () => {
    container.setAttribute('data-slot', 'side-by-side-tile')
    container.setAttribute('data-expanded', '')
    mount({ busy: true })
    act(() => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(calls.interrupt).not.toHaveBeenCalled()
  })

  it('leaves Escape to the page that covers a hidden composer, never stopping a turn nobody can see', () => {
    // A Review opened mid-turn: the work layer is hidden under it, and its Escape leaves the page.
    container.setAttribute('data-hidden', '')
    mount({ busy: true })
    const press = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { textarea().dispatchEvent(press) })
    expect(calls.interrupt).not.toHaveBeenCalled()
    expect(press.defaultPrevented).toBe(false)
  })

  it('keeps one conversation’s Stopping out of the next, whose Stop is pressable at once', () => {
    // Neither host answers while the test runs: one pending stop each.
    const never = () => new Promise<boolean>(() => {})
    calls.interrupt.mockImplementationOnce(never).mockImplementationOnce(never)
    mount({ busy: true })
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    expect(container.querySelector('[aria-label="Stopping"]')).not.toBeNull()
    const other = sessionKey('alpha', 's2')
    act(() => {
      mountedSnapshot = { ...mountedSnapshot, activeSessionKey: other,
        sessions: new Map([...mountedSnapshot.sessions, [other, session(true, [], 's2', false)]]) }
      mountedListeners.forEach((listener) => listener())
    })
    const stop = container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')
    expect(stop?.disabled).toBe(false)
    act(() => stop!.click())
    expect(calls.interrupt).toHaveBeenLastCalledWith(other, 't1')
    // Back on the first, still waiting on its host: still Stopping.
    act(() => {
      mountedSnapshot = { ...mountedSnapshot, activeSessionKey: KEY }
      mountedListeners.forEach((listener) => listener())
    })
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Stopping"]')?.disabled).toBe(true)
    expect(calls.interrupt).toHaveBeenCalledTimes(2)
  })

  it('says it is stopping and takes no second press until the turn has stopped', async () => {
    vi.useFakeTimers()
    try {
      let settle = (): void => {}
      calls.interrupt.mockImplementationOnce(() => new Promise<boolean>((resolve) => { settle = () => resolve(true) }))
      mount({ busy: true })
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
      const stopping = container.querySelector<HTMLButtonElement>('[aria-label="Stopping"]')
      expect(stopping?.disabled).toBe(true)
      act(() => { textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      expect(calls.interrupt).toHaveBeenCalledTimes(1)
      // The host answering is not the turn ending: an ACP cancel answers at once.
      await act(async () => { settle(); await Promise.resolve() })
      expect(container.querySelector('[aria-label="Stopping"]')).not.toBeNull()
      // The turn ends: Stopping is over.
      act(() => {
        mountedSnapshot = { ...mountedSnapshot, sessions: new Map([[KEY, session(false, [], KEY.split(':').slice(1).join(':'), false)]]) }
        mountedListeners.forEach((listener) => listener())
      })
      expect(container.querySelector('[aria-label="Stopping"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives Stop back at once when the stop is refused, and after a while when the turn ignores it', async () => {
    vi.useFakeTimers()
    try {
      // The store shows the refusal itself and answers false; it does not throw.
      calls.interrupt.mockImplementationOnce(async () => false)
      mount({ busy: true })
      await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click(); await Promise.resolve() })
      expect(container.querySelector('[aria-label="Stop"]')).not.toBeNull()
      // Accepted, but the turn runs on: a second try opens after ten seconds.
      await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click(); await Promise.resolve() })
      expect(container.querySelector('[aria-label="Stopping"]')).not.toBeNull()
      act(() => { vi.advanceTimersByTime(9_000) })
      expect(container.querySelector('[aria-label="Stopping"]')).not.toBeNull()
      act(() => { vi.advanceTimersByTime(1_500) })
      expect(container.querySelector('[aria-label="Stop"]')).not.toBeNull()
      expect(calls.interrupt).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores the tail of the click that sent, when Stop appears under it', () => {
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      mount({ busy: false })
      // The turn starts: Stop takes the place Send just had.
      act(() => {
        mountedSnapshot = { ...mountedSnapshot, sessions: new Map([[KEY, session(true, [], KEY.split(':').slice(1).join(':'), false)]]) }
        mountedListeners.forEach((listener) => listener())
      })
      const button = () => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!
      act(() => button().click())
      expect(calls.interrupt).not.toHaveBeenCalled()
      // The second click of a double-click is never a stop.
      now += 1_000
      act(() => { button().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })) })
      expect(calls.interrupt).not.toHaveBeenCalled()
      act(() => { button().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) })
      expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't1')
    } finally {
      clock.mockRestore()
    }
  })
})

describe('holding ⌘ over a message the running turn can take', () => {
  const key = (type: 'keydown' | 'keyup', name: string): void => {
    act(() => { textarea().dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, metaKey: name === 'Meta' })) })
  }

  it('turns Send into "Add to this turn" after a beat, and back on letting go', () => {
    vi.useFakeTimers()
    try {
      mount({ busy: true, steer: true })
      type('also check the cart')
      const coin = '[data-slot="composer-send"][aria-label="Add to this turn"]'
      key('keydown', 'Meta')
      // A quick ⌘C never flashes the corner.
      expect(container.querySelector(coin)).toBeNull()
      act(() => { vi.advanceTimersByTime(200) })
      expect(container.querySelector(coin)).not.toBeNull()
      // The coin says it now, so the pointer's own button beside it steps aside.
      expect(container.querySelectorAll('[aria-label="Add to this turn"]')).toHaveLength(1)
      key('keyup', 'Meta')
      expect(container.querySelector(coin)).toBeNull()
      expect(container.querySelector('[aria-label="Queue for after this turn"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('never previews a steer the agent cannot take', () => {
    vi.useFakeTimers()
    try {
      mount({ busy: true, steer: false })
      type('later then')
      key('keydown', 'Meta')
      act(() => { vi.advanceTimersByTime(200) })
      expect(container.querySelector('[aria-label="Add to this turn"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers the pointer "Add to this turn" beside Queue, without ⌘ (priya-05)', async () => {
    mount({ busy: true, steer: true })
    // Nothing typed, nothing to add.
    expect(container.querySelector('[aria-label="Add to this turn"]')).toBeNull()
    type('what does the entry file do?')
    const add = container.querySelector<HTMLButtonElement>('[aria-label="Add to this turn"]')
    expect(add).not.toBeNull()
    expect(add?.getAttribute('data-slot')).not.toBe('composer-send')
    expect(add?.title).toContain('Add to this turn')
    const queue = container.querySelector<HTMLButtonElement>('[aria-label="Queue for after this turn"]')
    expect(queue?.title).toContain('Queue for after this turn')
    await act(async () => { add!.click(); await Promise.resolve() })
    expect(calls.steer).toHaveBeenCalledTimes(1)
    expect(calls.queue).not.toHaveBeenCalled()
  })

  it('offers no "Add to this turn" where the turn cannot take it, or while it is stopping', () => {
    mount({ busy: true, steer: false })
    type('later then')
    expect(container.querySelector('[aria-label="Add to this turn"]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(container)
    calls.interrupt.mockImplementationOnce(() => new Promise<boolean>(() => {}))
    mount({ busy: true, steer: true })
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    type('after the stop')
    expect(container.querySelector('[aria-label="Add to this turn"]')).toBeNull()
  })

  it('offers nothing to add to while the agent is busy and no turn is running, and ⌘↵ queues', async () => {
    // The second between a turn's end and the next one's beginning: still `active`, the last turn over.
    mount({ busy: true, steer: true })
    act(() => {
      mountedSnapshot = { ...mountedSnapshot, sessions: new Map([[KEY, { ...session(false), status: { type: 'active' } } as Session]]) }
      mountedListeners.forEach((listener) => listener())
    })
    type('one more thing')
    expect(container.querySelector('[aria-label="Add to this turn"]')).toBeNull()
    expect(textarea().placeholder).not.toContain('adds it to this turn')
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
      await Promise.resolve()
    })
    expect(calls.steer).not.toHaveBeenCalled()
    expect(calls.queue).toHaveBeenCalled()
  })

  it('adds to the turn on ⌘-click, as ⌘↵ does', async () => {
    mount({ busy: true, steer: true })
    type('one more thing')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Queue for after this turn"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
      await Promise.resolve()
    })
    expect(calls.steer).toHaveBeenCalled()
    expect(calls.queue).not.toHaveBeenCalled()
  })

  it('queues ⌘↵ and ⌘-click while Stopping, rather than adding to the turn being cancelled', async () => {
    calls.interrupt.mockImplementationOnce(() => new Promise<boolean>(() => {}))
    mount({ busy: true, steer: true })
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    expect(container.querySelector('[aria-label="Stopping"]')).not.toBeNull()
    type('after the stop')
    await act(async () => { enter({ meta: true }); await Promise.resolve() })
    type('and this too')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Queue for after this turn"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))
      await Promise.resolve()
    })
    expect(calls.steer).not.toHaveBeenCalled()
    expect(calls.queue).toHaveBeenCalledTimes(2)
  })
})

describe('the composer when the turn is over and its sub-agents are not', () => {
  it('offers Stop for the sub-agents, and pressing it asks the host to stop without sending anything', () => {
    mount({ busy: false, outlasting: true })
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')
    expect(button).not.toBeNull()
    expect(button!.disabled).toBe(false)
    expect(button!.title).toBe('Stop the sub-agents still working (Esc)')
    // Nothing typed: the corner is Stop's alone, as beside a running turn.
    expect(container.querySelector('[aria-label="Send"]')).toBeNull()
    act(() => button!.click())
    // For the turn that left them: one that began meanwhile is not what was pressed.
    expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't1')
    expect(calls.send).not.toHaveBeenCalled()
    expect(calls.queue).not.toHaveBeenCalled()
  })

  it('still sends now, not later, with Stop kept in the corner', () => {
    mount({ busy: false, outlasting: true })
    expect(textarea().placeholder).not.toMatch(/sent when this turn ends/)
    type('meanwhile')
    const send = container.querySelector<HTMLButtonElement>('[aria-label="Send"]')
    expect(send).not.toBeNull()
    expect(send!.dataset.when).toBe('now')
    const corner = container.querySelector('[data-composer-track="send"]')
    expect(corner?.lastElementChild).toBe(container.querySelector('[aria-label="Stop"]'))
  })
})

describe('the composer when the turn is over and background work is not', () => {
  const running = (id: string, stoppable = true) => ({ id, state: 'running', stoppable, kind: 'shell', command: 'sleep 60', title: 'sleep 60' })

  it('returns Send while a background task is still running', () => {
    mount({ busy: false, tasks: [running('t1')] })
    type('A follow-up')
    expect(container.querySelector('[aria-label="Stop"]')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled).toBe(false)
  })

  it('offers no Stop for background work the agent cannot stop', () => {
    mount({ busy: false, tasks: [running('t1', false)] })
    expect(container.querySelector('[aria-label="Stop"]')).toBeNull()
  })

  it('stops the turn while background work is also running', () => {
    mount({ busy: true, tasks: [running('t1')] })
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!.click())
    expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't1')
    expect(calls.stopTasks).not.toHaveBeenCalled()
  })
})

describe('the composer when nothing is running', () => {
  it('sends through the same call, and lets the host decide it need not wait', () => {
    mount({ busy: false })
    type('start here')
    enter()
    // One path to the host, so the renderer and the host cannot disagree
    // about whether a turn was running at the moment Enter was pressed.
    expect(calls.queue).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[aria-label="Send"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Stop"]')).toBeNull()
  })

  /**
   * A held queue makes Enter mean "join the line", and the composer has to
   * say so — otherwise the key looks broken while the strip quietly grows.
   */
  it('says a message joins a held queue rather than starting a turn', () => {
    mount({
      busy: false,
      queue: {
        status: 'paused',
        reason: 'The turn was stopped.',
        messages: [
          { id: 'q0', input: [{ type: 'text', text: 'earlier' }], queuedAt: 0, state: 'queued' },
        ],
      },
    })
    expect(textarea().placeholder).toBe('Adds to the 1 message already waiting')
    expect(container.querySelector('[aria-label="Queue after 1 waiting"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Send"]')).toBeNull()
  })

  it('times the message with Send later, and leaves the box empty', async () => {
    const now = new Date(2026, 11, 15, 23, 10).getTime()
    vi.setSystemTime(now)
    mount({ busy: false })
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send later"]')).toBeNull()
    type('summarise what changed today')
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Send later"]')!.click())
    const later = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent?.includes('In 1 hour'))!
    await act(async () => later.click())
    expect(calls.queue).toHaveBeenCalledWith([{ type: 'text', text: 'summarise what changed today' }], KEY, now + 60 * 60_000, expect.any(Function))
    expect(textarea().value).toBe('')
  })

  it('offers no Send later for a local command with an argument, which runs now', () => {
    mount({ busy: false })
    type('/run ls -la')
    expect(container.querySelector('[aria-label="Send later"]')).toBeNull()
    type('list the files')
    expect(container.querySelector('[aria-label="Send later"]')).not.toBeNull()
  })

  it('goes straight out past a message timed for later, and says nothing about joining a line', () => {
    vi.setSystemTime(new Date(2026, 11, 15, 23, 10))
    mount({
      busy: false,
      queue: {
        status: 'waiting',
        reason: null,
        messages: [{ id: 'q0', input: [{ type: 'text', text: 'at nine' }], queuedAt: 0, state: 'queued', sendAt: new Date(2026, 11, 16, 9).getTime() }],
      },
    })
    expect(textarea().placeholder).not.toContain('already waiting')
    expect(container.querySelector('[aria-label="Send"]')).not.toBeNull()
  })
})

/**
 * The action button's *weight*, which is the only thing that tells you when a
 * message will go. Enter's behaviour is covered above; this is whether the
 * button agrees with it — the two drifted apart once already, when a running
 * turn drew a second saturated coin that looked exactly as immediate as the
 * one that starts a turn.
 */
describe('what the action button says about when the message goes', () => {
  const action = (label: 'Send' | `Queue after ${number} waiting` | 'Queue for after this turn'): HTMLButtonElement => {
    const element = container.querySelector(`[aria-label="${label}"]`)
    if (!element) throw new Error(`no ${label} button`)
    return element as HTMLButtonElement
  }

  const held = { status: 'paused', reason: 'stopped', messages: [
    { id: 'q0', input: [{ type: 'text', text: 'earlier' }], queuedAt: 0, state: 'queued' },
  ] } as unknown as SessionQueue

  it('draws nothing to act on when the box is empty', () => {
    mount({ busy: false })
    expect(action('Send').dataset.when).toBe('nothing')
    expect(action('Send').disabled).toBe(true)
  })

  it('draws the immediate weight only when pressing it starts the turn', () => {
    mount({ busy: false })
    type('go')
    expect(action('Send').dataset.when).toBe('now')
  })

  it('draws the deferred weight while a turn is running', () => {
    mount({ busy: true })
    type('go')
    expect(action('Queue for after this turn').dataset.when).toBe('later')
  })

  it('draws the deferred weight when a held queue is ahead of it', () => {
    mount({ busy: false, queue: held })
    type('go')
    expect(action('Queue after 1 waiting').dataset.when).toBe('later')
  })

  /**
   * The placeholder says how many are ahead, and is gone with the first letter typed. So the button says it too, and
   * for a held queue the other half: this press lets none of them go (`queue.test.ts` in the server has that).
   */
  it('says how many go first once there is something to send, and that a held queue sends nothing yet', () => {
    const row = (id: string, more: object = {}) => ({ id, input: [{ type: 'text', text: id }], queuedAt: 0, state: 'queued', ...more })
    const later = { sendAt: Date.now() + 3_600_000 }
    const three = [row('q0'), row('q1'), row('q2'), row('q3', later)]
    const paused = { status: 'paused', reason: 'stopped', messages: three } as unknown as SessionQueue
    mount({ busy: false, queue: paused })
    type('go')
    expect(action('Queue after 3 waiting').title).toBe('Queue after 3 waiting. It waits until you press Send now.')
    act(() => action('Queue after 3 waiting').focus())
    act(() => vi.advanceTimersByTime(1_000))
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe('Queue after 3 waiting · ↵')
    act(() => action('Queue after 3 waiting').click())
    expect(calls.queue).toHaveBeenCalledTimes(1)
    // One reply held by the agent's refusal, ahead of others that are not: this one is held behind it.
    mount({ busy: false, queue: { status: 'waiting', reason: null, messages: [row('q0', { held: 'Refused.' }), row('q1')] } as unknown as SessionQueue })
    type('go')
    expect(action('Queue after 2 waiting').title).toBe('Queue after 2 waiting. It waits until you press Send now.')
    // Not held: they go by themselves, and this one after them.
    mount({ busy: false, queue: { status: 'waiting', reason: null, messages: [row('q0')] } as unknown as SessionQueue })
    type('go')
    expect(action('Queue after 1 waiting').title).toBe('Queue after 1 waiting')
    // While a turn runs, the turn is what it waits for, as before.
    mount({ busy: true, queue: paused })
    type('go')
    expect(action('Queue for after this turn').title).toBe('Queue for after this turn')
  })

  /**
   * The corner is whatever acts on the turn. Stop takes the place the send
   * button just occupied — the pointer that started a turn is already on the
   * control that ends it — and it does not move again once a draft appears
   * beside it. Both are position claims, so both are asserted as position.
   */
  const corner = (): Element | null =>
    container.querySelector('[data-composer-track="send"]')

  it('gives the corner to whatever acts on the turn right now', () => {
    mount({ busy: false })
    type('go')
    expect(corner()?.lastElementChild).toBe(action('Send'))
    mount({ busy: true })
    expect(corner()?.lastElementChild).toBe(container.querySelector('[aria-label="Stop"]'))
  })

  it('keeps Stop in the corner when the next message appears beside it', () => {
    mount({ busy: true })
    type('go')
    expect(corner()?.lastElementChild).toBe(container.querySelector('[aria-label="Stop"]'))
    expect(action('Queue for after this turn').nextElementSibling).toBe(container.querySelector('[aria-label="Stop"]'))
  })
})


/** The mounted conversation is one a wrapped Team kept. */
const wrapIt=():void=>{
 mountedSnapshot={...mountedSnapshot,goals:new Map([['wrapped',{goal:{id:'wrapped',state:'wrapped'},members:[],receipt:{seats:['seat'],members:[{seat:'seat',session:{runtime:'alpha',sessionId:'s1'}}],answers:[]}} as never]])}
 act(()=>mountedListeners.forEach(listener=>listener()))
}
const stop=():HTMLButtonElement|null=>container.querySelector<HTMLButtonElement>('[aria-label="Stop"]')
const sends=():HTMLButtonElement[]=>[...container.querySelectorAll<HTMLButtonElement>('[data-slot="composer-send"]')]

it('a wrapped Seat cannot type or send, and has nothing to stop when no turn is running',()=>{
 mount({busy:false,steer:true})
 wrapIt()
 expect(textarea().disabled).toBe(true)
 expect(textarea().placeholder).toBe('This Team is wrapped')
 expect(sends()).toHaveLength(1)
 expect(sends().every(one=>one.disabled)).toBe(true)
 expect(stop()).toBeNull()
})

// A turn already going in a conversation a wrap kept is not new work, and the host leaves `turn/interrupt` open: the
// one control that can end it stays, and everything that would put more into the conversation stays off.
it('a wrapped Seat cannot type, send or queue while a turn runs, but can still stop it',()=>{
 mount({busy:true,steer:true})
 wrapIt()
 expect(textarea().disabled).toBe(true)
 expect(textarea().placeholder).toBe('This Team is wrapped')
 const button=stop()
 expect(button).not.toBeNull()
 expect(button!.disabled).toBe(false)
 expect(button!.title).toBe('Stop this turn (Esc)')
 // The placeholder explains why sending is unavailable. Stop is the only action in the corner.
 expect(sends()).toHaveLength(1)
 expect(sends()[0]).toBe(button)
 expect(button!.parentElement).toBe(container.querySelector('[data-composer-track="send"]'))
 expect(button!.parentElement!.children).toHaveLength(1)
 act(()=>button!.click())
 expect(calls.interrupt).toHaveBeenCalledTimes(1)
 expect(calls.interrupt).toHaveBeenCalledWith(KEY, 't1')
 expect(calls.send).not.toHaveBeenCalled()
 expect(calls.queue).not.toHaveBeenCalled()
 expect(calls.steer).not.toHaveBeenCalled()
})
