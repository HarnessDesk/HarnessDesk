import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { contributionId, pluginInstanceId, deskContextContent, itemId, runtimeId, sessionId, sessionKey, turnId, wrapContext, type ContextSuggestion, type RuntimeInfo, type Session, type SessionKey, type UserContent } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider, useSnapshot } from '../state/context'
import { draftsOf, newSessionDraftKey, UNSCOPED_RECOVERY_KEY } from '../state/drafts'
import { FirstStart } from '../state/first-start'
import { only, panes, sessionOf } from '../state/layout'
import { emptyWorkbench, focusedMount } from '../state/workbench'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { destinationOf, visitDestination } from '../state/destinations'
import { CommandPalette } from './CommandPalette'
import { Composer } from './Composer'
import { FrontDoor } from './FrontDoor'
import { RaceStart } from './RaceStart'
import { RoomMessagesHeld } from './RoomMessaging'

/**
 * A typed message is never lost.
 *
 * The composer comes and goes for reasons that have nothing to do with the
 * words in it — a Side by side tile returned to the grid takes its composer
 * away, and expanding it again draws a new one. The draft is the
 * conversation's, so the new composer finds it waiting.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  sessionStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const runtime = {
  id: runtimeId('claude-code'),
  name: 'Claude Code',
  capabilities: {} as RuntimeInfo['capabilities'],
  presentation: { name: 'Claude Code' },
} as RuntimeInfo

const one = sessionKey(runtime.id, sessionId('s-1'))
const two = sessionKey(runtime.id, sessionId('s-2'))
const session = (id: string): Session => ({
  id: sessionId(id),
  runtime: runtime.id,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 1,
  updatedAt: 1,
  turns: [],
  itemsLoaded: true,
}) as unknown as Session

const snapshot: AppSnapshot = {
  ...emptySnapshot(),
  runtimes: [runtime],
  activeRuntime: runtime.id,
  health: { state: 'ready' } as AppSnapshot['health'],
  workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
  sessions: new Map([[one, session('s-1')], [two, session('s-2')]]),
}
/* A fresh store per test: the drafts are the store's, so one test's words
   can never be waiting in the next test's composer. */
let store: AppStore
let currentSnapshot: AppSnapshot
/** The send in flight: settled by the test, so a switch or an unmount can land first. */
let settle: (delivered: boolean) => void
beforeEach(() => {
  currentSnapshot = snapshot
  store = {
    reachFor: () => {},
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => currentSnapshot,
    transport: { request: vi.fn() },
    notice: vi.fn(),
    queue: vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve })),
    addRecoverableDraft: (key: SessionKey, draft: Parameters<AppStore['addRecoverableDraft']>[1]) => {
      draftsOf(store).addRecoverable(key, draft)
      currentSnapshot = { ...currentSnapshot, recoverableDrafts: draftsOf(store).recoverableSnapshot() }
    },
    restoreRecoverableDraft: (key: SessionKey, id: number, destination: Parameters<AppStore['restoreRecoverableDraft']>[2]) => {
      const restored = draftsOf(store).restore(key, id, destination)
      currentSnapshot = { ...currentSnapshot, recoverableDrafts: draftsOf(store).recoverableSnapshot() }
      return restored
    },
  } as unknown as AppStore
})

let strict = false
afterEach(() => { strict = false })
// One stable wrapper: a new component per draw would remount the composer on
// every draw, and a switch would no longer be a switch.
const Plain = ({ children }: { children: React.ReactNode }) => <>{children}</>
const draw = (key: SessionKey | null, held = false): void => {
  const Wrap = strict ? StrictMode : Plain
  act(() => {
    root.render(
      <Wrap><StoreProvider store={store}>
        {key ? (
          <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: key }, sessionKey: key }}>
            <RoomMessagesHeld.Provider value={held}><Composer onChooseProject={() => {}} /></RoomMessagesHeld.Provider>
          </PaneProvider>
        ) : null}
      </StoreProvider></Wrap>,
    )
  })
}

const drawNewSessionDraft = (onChooseProject: () => void | Promise<boolean> = () => {}, key: SessionKey | null = null): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <PaneProvider scope={{ paneId: focusedMount(currentSnapshot.workbench), view: { kind: 'conversation', session: key }, sessionKey: key }}>
          <Composer onChooseProject={onChooseProject} />
        </PaneProvider>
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

const restoreMessage = (text: string): void => {
  const restore = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Restore')
  if (!restore) throw new Error('no Restore action')
  act(() => restore.click())
  expect(textarea().value).toBe(text)
}

it('closes inline suggestions on a conversation switch and preserves each draft', () => {
  draw(two)
  type('Existing second draft')
  draw(one)
  type('/')
  expect(textarea().getAttribute('aria-controls')).toBeTruthy()

  draw(two)
  expect(textarea().value).toBe('Existing second draft')
  expect(textarea().hasAttribute('aria-activedescendant')).toBe(false)
  expect(container.querySelector('[role="listbox"]')).toBeNull()

  draw(one)
  expect(textarea().value).toBe('/')
  expect(textarea().hasAttribute('aria-controls')).toBe(false)
})

it('brings back the project’s New session draft after opening a conversation in the same pane', () => {
  drawNewSessionDraft()
  type('First project task')
  const composer = textarea()

  drawNewSessionDraft(undefined, one)
  expect(textarea()).toBe(composer)
  expect(textarea().value).toBe('')
  type('Reply to the open conversation')

  drawNewSessionDraft()
  expect(textarea().value).toBe('First project task')
  drawNewSessionDraft(undefined, one)
  expect(textarea().value).toBe('Reply to the open conversation')
})

it('keeps each project’s New session draft through project changes and remounts', () => {
  drawNewSessionDraft()
  type('First project task')

  currentSnapshot = { ...snapshot, workspace: { path: '/other', name: 'other', lastOpenedAt: 1 } }
  drawNewSessionDraft()
  expect(textarea().value).toBe('')
  type('Second project task')
  draw(null)
  drawNewSessionDraft()
  expect(textarea().value).toBe('Second project task')

  currentSnapshot = snapshot
  drawNewSessionDraft()
  expect(textarea().value).toBe('First project task')
})

describe('recalling sent messages in the composer', () => {
  const words = (text: string): UserContent[] => [{ type: 'text', text }]
  const setMessages = (key: SessionKey, ...messages: UserContent[][]): void => {
    const sessions = new Map(currentSnapshot.sessions)
    const original = sessions.get(key)!
    sessions.set(key, { ...original, turns: [{
      id: turnId('turn'), status: 'completed',
      items: messages.map((content, index) => ({ id: itemId(String(index)), type: 'userMessage', content })),
    }] })
    currentSnapshot = { ...currentSnapshot, sessions }
  }
  const arrow = (key: 'ArrowUp' | 'ArrowDown', options: KeyboardEventInit = {}): boolean => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    act(() => { textarea().dispatchEvent(event) })
    return event.defaultPrevented
  }

  it('walks the current conversation in both directions, recalling only the sent text', () => {
    const context = deskContextContent(wrapContext('Review', 'Background note'))
    const pasted = wrapContext('Example', 'I typed this literally')
    setMessages(one, words('First question'), [context, { type: 'text', text: pasted, deskContext: { prefixLength: 0 } }],
      [context, ...words('Follow-up')], words('Follow-up'), [context], [{ type: 'image', url: 'data:image/png;base64,AAAA' }])
    setMessages(two, words('Another conversation'))
    draw(one)
    expect(arrow('ArrowDown')).toBe(false)
    expect(arrow('ArrowUp')).toBe(true)
    expect(textarea().value).toBe('Follow-up')
    arrow('ArrowUp')
    expect(textarea().value).toBe(pasted)
    textarea().setSelectionRange(0, 0)
    arrow('ArrowUp')
    expect(textarea().value).toBe('First question')
    expect(arrow('ArrowUp')).toBe(false)
    arrow('ArrowDown')
    expect(textarea().value).toBe(pasted)
    arrow('ArrowDown')
    expect(textarea().value).toBe('Follow-up')
    arrow('ArrowDown')
    expect(textarea().value).toBe('')
    expect(store.queue).not.toHaveBeenCalled()
  })

  it('leaves typed drafts, text selections, composition and modified arrow keys to the editor', () => {
    setMessages(one, words('Previous'), words('Latest'))
    draw(one)
    type('My draft')
    expect(arrow('ArrowUp')).toBe(false)
    expect(textarea().value).toBe('My draft')
    type('')
    for (const options of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }]) {
      expect(arrow('ArrowUp', options)).toBe(false)
      expect(textarea().value).toBe('')
    }
    arrow('ArrowUp')
    expect(textarea().value).toBe('Latest')
    textarea().setSelectionRange(0, 3)
    expect(arrow('ArrowDown')).toBe(false)
    type('I edited the recalled message')
    type('Latest')
    expect(arrow('ArrowDown')).toBe(false)
    expect(textarea().value).toBe('Latest')
  })

  it('keeps an attachment-only draft and drops the history position on a conversation switch', () => {
    setMessages(one, words('Latest'))
    setMessages(two, words('Latest'))
    draftsOf(store).setLive(two, { text: '', attachments: [{ id: 'file', kind: 'file', name: 'todo.md', path: '/work/todo.md' }] })
    draw(one)
    arrow('ArrowUp')
    expect(textarea().value).toBe('Latest')
    draw(two)
    expect(arrow('ArrowUp')).toBe(false)
    expect(textarea().value).toBe('')
    expect(container.textContent).toContain('todo.md')
    draw(one)
    expect(textarea().value).toBe('Latest')
    expect(arrow('ArrowDown')).toBe(false)
  })

  it.each(['Edit', 'Restore'])('keeps an explicit %s draft even when its text matches the recalled prompt', (action) => {
    setMessages(one, words('Latest question'))
    if (action === 'Restore') store.addRecoverableDraft(one, { text: 'Latest question', attachments: [], detail: 'Message was refused.' })
    currentSnapshot = { ...currentSnapshot, activeSessionKey: one }
    act(() => root.render(<StoreProvider store={store}><Composer onChooseProject={() => {}} /></StoreProvider>))
    expect(arrow('ArrowUp')).toBe(true)
    if (action === 'Restore') {
      restoreMessage('Latest question')
    } else {
      const received = vi.fn()
      act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
        detail: { text: 'Latest question', replace: true, onReceived: received },
      })))
      expect(received).toHaveBeenCalledOnce()
    }
    expect(arrow('ArrowDown')).toBe(false)
    expect(textarea().value).toBe('Latest question')
  })

  it.each(['A message\nwith several lines', 'A paragraph that wraps in this narrow pane'])('preserves caret movement inside a recalled multiline message', (message) => {
    setMessages(one, words('Older'), words(message))
    draw(one)
    const field = textarea()
    let height = 44
    Object.defineProperty(field, 'scrollHeight', { get: () => height })
    arrow('ArrowUp')
    expect(field.value).toBe(message)
    height = 64
    field.setSelectionRange(6, 6)
    expect(arrow('ArrowUp')).toBe(false)
    expect(arrow('ArrowDown')).toBe(false)
    field.setSelectionRange(0, 0)
    arrow('ArrowUp')
    expect(field.value).toBe('Older')
  })
})

describe('a failed conversation read preserves typing in the fresh composer (#800)', () => {
  const mountPendingRead = async (lateSendRefusal = false) => {
    store = new AppStore('ws://localhost:0/')
    let refuse!: (error: Error) => void
    let accept!: (value: Session) => void
    let readAccepted = false
    let refuseSend: (() => void) | undefined
    const read = new Promise<Session>((resolve, reject) => { accept = resolve; refuse = reject })
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params?: { sessionId?: string }) => {
      if (method === 'session/read') return read
      if (method === 'session/resume') return session('missing')
      if (method === 'runtime/health') return { state: 'ready' }
      if (method === 'workspace/recent') return [{ path: '/w', name: 'project', lastOpenedAt: 0 }]
      if (method === 'session/create') return session('fresh')
      if (method === 'session/list') return { data: [], cursor: null }
      if (method === 'turn/queue' && params?.sessionId === 'missing' && !readAccepted) {
        return new Promise((_, reject) => {
          refuseSend = () => reject(new Error('No conversation missing is open.'))
          if (!lateSendRefusal) refuseSend()
        })
      }
      return []
    }) as never)
    await store.selectRuntime(runtime.id)
    await store.loadWorkspaces()
    const pending = store.openSession(sessionId('missing'), { runtime: runtime.id })
    const LiveComposer = () => {
      const state = useSnapshot()
      const pane = panes(state.layout.root)[0]!
      return <PaneProvider scope={{ paneId: pane.id, view: pane.view, sessionKey: sessionOf(pane) }}>
        <Composer onChooseProject={() => {}} />
      </PaneProvider>
    }
    act(() => root.render(<StoreProvider store={store}><LiveComposer /></StoreProvider>))
    return { request, pending, refuse, refuseSend: () => refuseSend?.(), accept: (value: Session) => {
      readAccepted = true
      accept(value)
    } }
  }

  const attachFile = (name: string) => act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
    detail: { text: '', attachments: [{ name, path: `/w/${name}`, kind: 'file' }] },
  })))
  const painted = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  const enter = async (metaKey = false) => act(async () => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey, bubbles: true, cancelable: true }))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })

  it.each(['fresh draft', 'another conversation'])('Restore keeps newer input in %s available to swap back', async (destination) => {
    const { pending, refuse } = await mountPendingRead()
    type('Typed while opening.')
    attachFile('old.md')
    await act(async () => { refuse(new Error('No stored conversation missing.')); await pending; await painted() })
    if (destination === 'another conversation') {
      await act(async () => { await store.newSession(); await painted() })
    }
    type('Newer input.')
    attachFile('new.md')

    restoreMessage('Typed while opening.')
    expect(container.textContent).toContain('old.md')
    expect([...store.getSnapshot().recoverableDrafts.values()].flat().map((draft) => draft.text)).toEqual(['Newer input.'])
    restoreMessage('Newer input.')
    expect(container.textContent).toContain('new.md')
    expect([...store.getSnapshot().recoverableDrafts.values()].flat().map((draft) => draft.text)).toEqual(['Typed while opening.'])
    restoreMessage('Typed while opening.')
    expect(container.textContent).toContain('old.md')
    // An unscoped recovery must not keep a phantom live draft that a later
    // Restore swaps instead of the text actually in the destination.
    expect(store.drafts.live(UNSCOPED_RECOVERY_KEY)).toBeNull()
  })

  it.each([
    { meta: false, lateRefusal: false }, { meta: true, lateRefusal: false },
    { meta: false, lateRefusal: true }, { meta: true, lateRefusal: true },
  ])('keeps pending input with meta=$meta and refusal after cleanup=$lateRefusal', async ({ meta, lateRefusal }) => {
    const { request, pending, refuse, refuseSend } = await mountPendingRead(lateRefusal)
    type('Keep this pending message.')
    attachFile('pending.md')
    await enter(meta)
    expect(textarea().value).toBe('Keep this pending message.')
    expect(request.mock.calls.filter(([method]) => method === 'turn/queue')).toEqual([])
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
    expect(send.disabled).toBe(true)
    expect(send.title).toBe('Waiting for the conversation to open')
    await act(async () => { refuse(new Error('No stored conversation missing.')); await pending; await painted() })
    await act(async () => { refuseSend(); await painted() })
    expect(store.drafts.recoverable(sessionKey(runtime.id, sessionId('missing')))).toEqual([])
    restoreMessage('Keep this pending message.')
    expect(container.textContent).toContain('pending.md')
    await enter()
    expect(request.mock.calls.filter(([method]) => method === 'turn/queue').map(([, params]) => params))
      .toEqual([expect.objectContaining({ sessionId: sessionId('fresh') })])
  })

  it('enables sending the waiting draft once the conversation loads', async () => {
    const { request, pending, accept } = await mountPendingRead()
    type('Send after opening.')
    attachFile('pending.md')
    await enter()
    expect(request.mock.calls.filter(([method]) => method === 'turn/queue')).toEqual([])
    await act(async () => { accept(session('missing')); await pending; await painted() })
    expect(textarea().value).toBe('Send after opening.')
    await enter()
    expect(request.mock.calls.filter(([method]) => method === 'turn/queue').map(([, params]) => params))
      .toEqual([expect.objectContaining({ sessionId: sessionId('missing'), input: [
        { type: 'mention', name: 'pending.md', path: '/w/pending.md' },
        { type: 'text', text: 'Send after opening.' },
      ] })])
  })

  it('restores text and a file typed during the read, then sends to a new conversation', async () => {
    store = new AppStore('ws://localhost:0/')
    let refuse!: (error: Error) => void
    const read = new Promise((_, reject) => { refuse = reject })
    const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
      if (method === 'session/read') return read
      if (method === 'runtime/health') return { state: 'ready' }
      if (method === 'workspace/recent') return [{ path: '/w', name: 'project', lastOpenedAt: 0 }]
      if (method === 'session/create') return session('fresh')
      if (method === 'session/list') return { data: [], cursor: null }
      return []
    }) as never)
    await store.selectRuntime(runtime.id)
    await store.loadWorkspaces()
    const pending = store.openSession(sessionId('missing'), { runtime: runtime.id })
    const LiveComposer = () => {
      const state = useSnapshot()
      const pane = panes(state.layout.root)[0]!
      return <PaneProvider scope={{ paneId: pane.id, view: pane.view, sessionKey: sessionOf(pane) }}>
        <Composer onChooseProject={() => {}} />
      </PaneProvider>
    }
    act(() => root.render(<StoreProvider store={store}><LiveComposer /></StoreProvider>))
    type('Keep the message I am writing.')
    act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', {
      detail: { text: '', attachments: [{ name: 'plan.md', path: '/w/plan.md', kind: 'file' }] },
    })))
    expect(container.textContent).toContain('plan.md')
    expect(store.drafts.live(sessionKey(runtime.id, sessionId('missing')))?.text).toBe('Keep the message I am writing.')

    await act(async () => {
      refuse(new Error('No stored conversation missing.'))
      await pending
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })

    expect(sessionOf(panes(store.getSnapshot().layout.root)[0]!)).toBeNull()
    expect([...store.getSnapshot().recoverableDrafts.values()].flat().map((draft) => draft.text)).toContain('Keep the message I am writing.')
    restoreMessage('Keep the message I am writing.')
    expect(container.textContent).toContain('plan.md')
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    expect(request.mock.calls.filter(([method]) => method === 'session/create')).toHaveLength(1)
    expect(request.mock.calls.filter(([method]) => method === 'turn/queue').map(([, params]) => params))
      .toEqual([expect.objectContaining({
        runtime: runtime.id, sessionId: sessionId('fresh'),
        input: [
          { type: 'mention', name: 'plan.md', path: '/w/plan.md' },
          { type: 'text', text: 'Keep the message I am writing.' },
        ],
      })])
  })
})

describe('a draft belongs to its conversation, not to the composer drawing it', () => {
  it('keeps new-session text when another conversation replaces the draft', () => {
    drawNewSessionDraft()
    type('Keep this new-session text.')
    draw(one)
    drawNewSessionDraft()
    expect(textarea().value).toBe('Keep this new-session text.')
  })

  it('is waiting when the composer is taken away and drawn again', () => {
    draw(one)
    type('keep me')
    draw(null)
    expect(container.querySelector('textarea')).toBeNull()
    draw(one)
    expect(textarea().value).toBe('keep me')
  })

  it('stays with its own conversation when the composer is moved to another', () => {
    draw(one)
    type('for the first')
    draw(two)
    expect(textarea().value).toBe('')
    type('for the second')
    draw(one)
    expect(textarea().value).toBe('for the first')
    draw(two)
    expect(textarea().value).toBe('for the second')
  })

  it('warns that a restored image stays only in this window', () => {
    draftsOf(store).addRecoverable(one, {
      text: 'restore the image edit',
      attachments: [{ name: 'paste.png', path: 'data:image/png;base64,abc123', kind: 'image' }],
      detail: 'Restore the refused edit.',
      reason: 'edit',
    })
    currentSnapshot = { ...snapshot, recoverableDrafts: draftsOf(store).recoverableSnapshot() }
    draw(one)

    restoreMessage('restore the image edit')

    // The image is back in the box: it goes with the next message, unless the app restarts first.
    expect(container.textContent).toContain('Image goes with your next message.')
    expect(container.textContent).toContain('Not kept if the app restarts before you send.')
  })
})

describe('the image reload warning belongs to the draft, not to the message sent', () => {
  it('goes once the message carrying the image has been sent', async () => {
    const seeing = { ...runtime, capabilities: { imageInput: true } as RuntimeInfo['capabilities'] }
    currentSnapshot = { ...snapshot, runtimes: [seeing] }
    draftsOf(store).setLive(one, {
      text: 'the HUD overlaps here',
      attachments: [{ id: 'shot', name: 'page.png', path: 'data:image/png;base64,abc123', kind: 'image' }],
    })
    draw(one)
    expect(container.textContent).toContain('Image goes with your next message.')

    act(() => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await act(async () => {})
    expect(store.queue).toHaveBeenCalledTimes(1)
    await act(async () => { settle(true) })

    expect(textarea().value).toBe('')
    expect(container.textContent).not.toContain('Image goes with your next message.')
    expect(container.textContent).not.toContain('Image not saved for reload.')
    // Nor is the empty draft left marked, which a reload would warn about again.
    expect(draftsOf(store).live(one)?.imagesWillBeLostOnReload).not.toBe(true)
  })

  it('says to attach it again once a restart has lost it', () => {
    draftsOf(store).setLive(one, { text: 'the HUD overlaps here', attachments: [], imagesWillBeLostOnReload: true })
    draw(one)
    expect(container.textContent).toContain('Image not saved for reload.')
    expect(container.textContent).toContain('Attach it again after reopening HarnessDesk.')
    expect(container.textContent).not.toContain('Image goes with your next message.')
  })
})

describe('a message whose send fails goes back to the conversation it was written for', () => {
  const send = (): void => {
    act(() => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
  }

  it('when the composer has moved to another conversation meanwhile', async () => {
    draw(one)
    type('meant for the first')
    send()
    await act(async () => {})
    expect(store.queue).toHaveBeenCalledTimes(1)
    draw(two)
    await act(async () => { settle(false) })
    // Not into the conversation now showing…
    expect(textarea().value).toBe('')
    // …but back where it was written.
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('meant for the first')
  })

  it('when the composer was taken away meanwhile', async () => {
    draw(one)
    type('still mine')
    send()
    await act(async () => {})
    draw(null)
    await act(async () => { settle(false) })
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('still mine')
  })

  it('into the composer again when it has come back to that conversation', async () => {
    draw(one)
    type('round trip')
    send()
    await act(async () => {})
    draw(two)
    draw(one)
    await act(async () => { settle(false) })
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('round trip')
    draw(two)
    expect(textarea().value).toBe('')
  })

  it('the same way under StrictMode, whose replayed effects must not reset where it belongs', async () => {
    strict = true
    draw(one)
    type('strict')
    send()
    await act(async () => {})
    draw(two)
    await act(async () => { settle(false) })
    expect(textarea().value).toBe('')
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('strict')
  })

  it('into a new composer already showing that conversation, which must not overwrite it', async () => {
    draw(one)
    type('sent from the old one')
    send()
    await act(async () => {})
    draw(null)
    draw(one)
    expect(textarea().value).toBe('')
    await act(async () => { settle(false) })
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('sent from the old one')
  })

  it('back into the same composer when it is still showing that conversation', async () => {
    draw(one)
    type('try again')
    send()
    await act(async () => {})
    expect(textarea().value).toBe('')
    await act(async () => { settle(false) })
    draw(one)
    expect(textarea().value).toBe('')
    restoreMessage('try again')
  })
})

it('shows room Board-only on the own composer and retains its individual draft when released', () => {
  draw(one)
  type('Review the retry budget')
  draw(one, true)
  const chip = container.querySelector('[data-slot="composer-chip"]')
  expect(chip?.textContent).toBe('Board-only')
  expect(chip?.getAttribute('title')).toBe('Agents cannot message each other. Change Board-only in Send to.')
  expect(textarea().value).toBe('Review the retry budget')
  expect(textarea().disabled).toBe(false)
  expect(container.querySelector('[aria-label="Send to"]')).toBeNull()
  draw(one)
  expect(container.textContent).not.toContain('Board-only')
  expect(textarea().value).toBe('Review the retry budget')
})

describe('folderless drafts (#1727)', () => {
  const send = () => container.querySelector<HTMLButtonElement>('[data-slot="composer-send"]')!
  it('keeps an enabled focused text box and names the host chats folder on hover', () => {
    currentSnapshot = { ...snapshot, workspace: null, chatsFolder: '/data/chats' }
    drawNewSessionDraft()
    expect(textarea().disabled).toBe(false)
    expect(document.activeElement).toBe(textarea())
    const folder = container.querySelector<HTMLButtonElement>('[data-composer-track="work-in"] button')!
    expect(folder.textContent).toContain('No folder')
    expect(folder.title).toBe('Starts in /data/chats')
  })
  // iOS hands-on 12-17: an agent with no usable model took the message and failed with "Internal error".
  it('refuses a start up front, keeping the words, when the agent has no models available', () => {
    const said = 'Claude Code has no models available. Check its sign-in or plan, then try again.'
    currentSnapshot = { ...snapshot, workspace: null, runtimes: [{ ...runtime, modelsUnavailable: said }] }
    store.askSettings = vi.fn()
    drawNewSessionDraft()
    type('Build the task')
    expect(send().disabled).toBe(true)
    const notice = [...container.querySelectorAll('[data-slot="composer-notice"]')].find((one) => one.textContent?.includes(said))
    expect(notice).toBeDefined()
    const open = [...notice!.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Open Settings')!
    act(() => open.click())
    expect(store.askSettings).toHaveBeenCalledWith('runtimes', String(runtime.id))
    act(() => { send().click() })
    expect(store.queue).not.toHaveBeenCalled()
    expect(textarea().value).toBe('Build the task')
  })
  it('sends the unchanged draft once without opening a folder picker', async () => {
    currentSnapshot = { ...snapshot, workspace: null }
    const choose = vi.fn()
    drawNewSessionDraft(choose)
    type('Build the task')
    expect(send().disabled).toBe(false)
    act(() => { send().click(); send().click() })
    expect(choose).not.toHaveBeenCalled()
    expect(store.queue).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: 'Build the task' }], null, undefined, expect.any(Function), expect.any(Function), expect.any(Function))
    await act(async () => settle(true))
    expect(textarea().value).toBe('')
  })
  it('consumes a sent draft when session creation replaces its composer', async () => {
    currentSnapshot = { ...snapshot, workspace: null }
    drawNewSessionDraft()
    type('Send this task exactly once')
    act(() => send().click())
    draw(null)
    await act(async () => settle(true))
    drawNewSessionDraft()
    expect(store.queue).toHaveBeenCalledOnce()
    expect(textarea().value).toBe('')
  })
  it('holds one pending send across a composer replacement while creation settles', async () => {
    currentSnapshot = { ...snapshot, workspace: null }
    drawNewSessionDraft()
    type('Send one task')
    act(() => send().click())
    draw(null)
    drawNewSessionDraft()
    await act(async () => send().click())
    await act(async () => settle(true))
    expect(store.queue).toHaveBeenCalledOnce()
    draw(null)
    drawNewSessionDraft()
    expect(textarea().value).toBe('')
  })
  it('leaves a newer draft intact when its predecessor finishes starting', async () => {
    currentSnapshot = { ...snapshot, workspace: null }
    drawNewSessionDraft()
    type('Send the first task')
    act(() => send().click())
    draw(null)
    drawNewSessionDraft()
    type('Keep the next task')
    await act(async () => settle(true))
    expect(textarea().value).toBe('Keep the next task')
    draw(null)
    drawNewSessionDraft()
    expect(textarea().value).toBe('Keep the next task')
  })
  it('keeps the text in the box when creation fails', async () => {
    currentSnapshot = { ...snapshot, workspace: null }
    drawNewSessionDraft()
    type('Keep this task')
    act(() => send().click())
    await act(async () => settle(false))
    drawNewSessionDraft()
    expect(textarea().value).toBe('Keep this task')
  })

  it('offers a refused first message only when back in its project', async () => {
    drawNewSessionDraft()
    type('Keep the first project’s task')
    act(() => send().click())

    currentSnapshot = { ...currentSnapshot, workspace: { path: '/other', name: 'other', lastOpenedAt: 1 } }
    drawNewSessionDraft()
    await act(async () => settle(false))
    drawNewSessionDraft()
    expect([...container.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Restore')).toBe(false)

    currentSnapshot = { ...currentSnapshot, workspace: snapshot.workspace }
    drawNewSessionDraft()
    restoreMessage('Keep the first project’s task')
  })

  it('offers a first message its own conversation refused there, where the person is now looking', async () => {
    drawNewSessionDraft()
    type('Start with the parser')
    act(() => send().click())
    // The conversation was made and is on screen before its agent refuses the words.
    act(() => vi.mocked(store.queue).mock.calls[0]![5]!(one))
    draw(one)
    await act(async () => settle(false))
    draw(one)
    restoreMessage('Start with the parser')
  })

  it('sends a task from the project it was sent in if the composer changes projects while it is prepared', async () => {
    currentSnapshot = { ...snapshot, contributions: [{
      kind: 'context', id: contributionId('issue-picker'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
      form: 'resource', label: 'Issues', chip: { icon: 'issue', prompt: 'Find a reference', suggests: true },
    }] }
    draftsOf(store).setLive(newSessionDraftKey(currentSnapshot), {
      text: 'Use the reference from this project',
      attachments: [{ id: 'ref', name: 'Reference', path: 'reference', kind: 'context', contextId: 'issue-picker', ref: 'issue:1' }],
    })
    drawNewSessionDraft()
    // As the store does it: the page is taken down as it is at the call.
    Object.assign(store, { pressStart: () => new FirstStart({ place: { workspace: currentSnapshot.workspace } } as never), endStart: () => {} })
    let finish!: (context: { text: string; label: string }) => void
    const pending = new Promise(resolve => { finish = resolve })
    vi.mocked(store.transport.request).mockImplementationOnce(() => pending as never)
    act(() => send().click())
    expect(store.transport.request).toHaveBeenCalledWith('context/resolve', expect.objectContaining({ ref: 'issue:1' }))

    currentSnapshot = { ...currentSnapshot, workspace: { path: '/other', name: 'other', lastOpenedAt: 1 } }
    drawNewSessionDraft()
    await act(async () => finish({ text: 'Issue details', label: 'Issues' }))
    // Where it starts was settled by the press (`pressStart`), so nothing more is asked of the person.
    expect(store.queue).toHaveBeenCalledOnce()
    const start = vi.mocked(store.queue).mock.calls[0]![6]
    expect(start?.page.place.workspace?.path, 'the project it was sent in').toBe(snapshot.workspace?.path)
    expect(JSON.stringify(vi.mocked(store.queue).mock.calls[0]![0])).toContain('Issue details')
    expect(textarea().value).toBe('')
    await act(async () => settle(true))

    currentSnapshot = { ...currentSnapshot, workspace: snapshot.workspace }
    drawNewSessionDraft()
    expect(textarea().value).toBe('')
  })
})

it.each([
  ['', 'issues', 'Issue', '#42 Fix the drawer\n\nWork on this issue.'],
  ['', 'pull', 'Pull request', '#42 Fix the drawer\n\nReview this pull request.'],
  ['Use these exact words', 'issues', 'Issue', 'Use these exact words'],
])('picking a reference from the palette drafts editable text and does not send (%s, %s)', async (written, path, detail, expected) => {
  const pane = currentSnapshot.layout.focused
  currentSnapshot = {
    ...currentSnapshot,
    contributions: [{
      kind: 'context', id: contributionId('issue-picker'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
      form: 'resource', label: 'Issues', chip: { icon: 'issue', prompt: 'Find a reference', suggests: true },
    }],
    draftIds: new Map([[pane, 1]]),
    draftContextPicker: { draftId: 1, id: 'issue-picker' },
  }
  const request = vi.mocked(store.transport.request)
  request.mockResolvedValueOnce([] as never)
  request.mockResolvedValueOnce([{ ref: `https://example.test/acme/widgets/${path}/42`, title: '#42 Fix the drawer', detail }] as never)
  Object.assign(store, { clearDraftContextPicker: vi.fn() })
  draftsOf(store).setLive(newSessionDraftKey(currentSnapshot), { text: written, attachments: [] })
  drawNewSessionDraft()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Find a reference"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '#42')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
  const row = document.querySelector<HTMLElement>('[role="option"]')
  expect(row?.textContent).toContain('#42 Fix the drawer')
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(textarea().value).toBe(expected)
  expect(container.textContent).toContain('#42 Fix the drawer')
  expect(store.queue).not.toHaveBeenCalled()
  expect(request.mock.calls.some(([method]) => method === 'context/resolve' || method === 'session/create')).toBe(false)
  request.mockResolvedValueOnce({ label: 'Issues', text: 'The drawer closes too soon.' } as never)
  vi.mocked(store.queue).mockResolvedValueOnce(true)
  await act(async () => textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(request).toHaveBeenCalledWith('context/resolve', expect.objectContaining({ ref: `https://example.test/acme/widgets/${path}/42` }))
  const sent = vi.mocked(store.queue).mock.calls[0]?.[0]
  expect(sent).toEqual(expect.arrayContaining([
    { type: 'text', text: expected },
    expect.objectContaining({ type: 'text', text: expect.stringContaining('The drawer closes too soon.') }),
  ]))
})

it.each(['new draft', 'linked conversation'])('starts from the real palette without losing draft words when showing a %s', async from => {
  store = new AppStore('ws://localhost:0/')
  const project = { path: '/w', name: 'Project', lastOpenedAt: 1 }
  const linked = { path: '/linked', name: 'Linked', lastOpenedAt: 2, repo: { root: project.path, worktree: true } }
  const mainLayout = emptyWorkbench()
  const mainView = { kind: 'conversation', session: one } as const
  const savedLayout = { ...mainLayout, main: only(mainLayout.main, mainView), navigation: visitDestination(mainLayout.navigation, destinationOf(mainView)) }
  const linkedView = { kind: 'conversation', session: two } as const
  const linkedLayout = { ...mainLayout, main: only(mainLayout.main, linkedView), navigation: visitDestination(mainLayout.navigation, destinationOf(linkedView)) }
  const selected = { ref: 'https://github.com/acme/widgets/issues/42', title: '#42 Fix the drawer', detail: 'Issue' }
  let finishRecent!: (workspaces: readonly unknown[]) => void
  const recent = new Promise(resolve => { finishRecent = resolve })
  let switchingFromPalette = false
  const requests = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params?: { path: string; sessionId: string }) => {
    if (method === 'app/state/get') return { layouts: {
      [project.path]: savedLayout, ...(from === 'linked conversation' ? { [linked.path]: linkedLayout } : {}),
    } }
    if (method === 'workspace/open') return params?.path === project.path ? project : linked
    if (method === 'workspace/recent') return switchingFromPalette ? recent : [project, linked]
    if (method === 'session/read' || method === 'session/resume') {
      if (switchingFromPalette && params?.sessionId === 's-1') throw new Error('The saved conversation could not load.')
      return params?.sessionId === 's-2' ? { ...session('s-2'), cwd: linked.path } : session('s-1')
    }
    if (method === 'context/suggest') return [selected]
    return []
  }) as never)
  Object.assign(store.getSnapshot(), {
    workspace: project, workspaces: [project, linked], runtimes: [runtime], activeRuntime: runtime.id, health: snapshot.health,
    sessions: new Map([[one, session('s-1')], [two, { ...session('s-2'), cwd: linked.path }]]),
    contributions: [{
      kind: 'context', id: contributionId('issue-picker'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
      form: 'resource', label: 'Issues', chip: { icon: 'issue', prompt: 'Find a reference', suggests: true },
    }],
  })
  await store.loadPreferences()
  expect(sessionOf(panes(store.getSnapshot().layout.root)[0]!)).toBe(one)
  await store.openWorkspace(linked.path)
  expect(store.getSnapshot().workspace?.path).toBe(linked.path)
  store.drafts.setLive(one, { text: 'Words in the saved conversation', attachments: [] })
  if (from === 'linked conversation') {
    expect(sessionOf(panes(store.getSnapshot().layout.root)[0]!)).toBe(two)
    store.drafts.setLive(two, { text: 'Words in the linked conversation', attachments: [] })
    store.drafts.setLive(newSessionDraftKey(store.getSnapshot()), { text: 'Words in the new draft', attachments: [] })
  }
  const shown: (SessionKey | null)[] = []
  const unsubscribe = store.subscribe(() => { shown.push(sessionOf(panes(store.getSnapshot().layout.root)[0]!)) })
  const LiveComposer = () => {
    const state = useSnapshot()
    const pane = panes(state.layout.root)[0]!
    return <PaneProvider scope={{ paneId: pane.id, view: pane.view, sessionKey: sessionOf(pane) }}>
      <Composer onChooseProject={() => {}} />
    </PaneProvider>
  }
  const close = vi.fn()
  const host = { close, chooseFolder: () => {}, openSettings: () => {}, openUsage: () => {}, openAgents: () => {}, openFrontDoor: () => {} }
  act(() => root.render(<StoreProvider store={store}><LiveComposer /><CommandPalette host={host} /></StoreProvider>))
  if (from === 'new draft') type('Words in the new draft')
  const action = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(node => node.textContent?.includes('Start from an issue or pull request'))!
  switchingFromPalette = true
  await act(async () => {
    action.click()
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  expect(close).toHaveBeenCalledOnce()
  expect(store.getSnapshot().workspace?.path).toBe(project.path)
  const selectedAtDestination = textarea().value
  await act(async () => finishRecent([project, linked]))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
  expect(requests).toHaveBeenCalledWith('context/suggest', expect.objectContaining({ workspaceRoot: project.path }))
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent?.includes(selected.title))!
  act(() => row.click())
  expect(textarea().value).toBe('Words in the new draft')
  expect(store.drafts.live(one)?.text).toBe('Words in the saved conversation')
  if (from === 'linked conversation') expect(store.drafts.live(two)?.text).toBe('Words in the linked conversation')
  expect(selectedAtDestination).toBe('Words in the new draft')
  expect(shown).not.toContain(one)
  expect(store.drafts.live(newSessionDraftKey(store.getSnapshot()))?.attachments).toEqual([
    expect.objectContaining({ kind: 'context', ref: selected.ref, name: selected.title }),
  ])
  expect(requests.mock.calls.some(([method]) => method === 'session/create' || method === 'context/resolve')).toBe(false)
  unsubscribe()
})

it('discards the open reference picker and its pending read on a conversation switch', async () => {
  currentSnapshot = {
    ...currentSnapshot,
    contributions: [{
      kind: 'context', id: contributionId('reference-list'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
      form: 'resource', label: 'References', chip: { suggests: true, prompt: 'Find a reference' },
    }],
  }
  let finish!: (rows: readonly ContextSuggestion[]) => void
  const request = vi.mocked(store.transport.request)
  request.mockImplementationOnce(() => new Promise<readonly ContextSuggestion[]>(resolve => { finish = resolve }))
  draw(one)
  act(() => container.querySelector<HTMLButtonElement>('button[title="Add"]')!.click())
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(row => row.textContent?.includes('References'))!
  act(() => item.click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  expect(request).toHaveBeenCalledWith('context/suggest', expect.objectContaining({ sessionId: 's-1' }))
  draw(two)
  await act(async () => finish([{ ref: '#7', title: 'A result for the previous conversation' }]))
  expect(document.querySelector('[role="combobox"][placeholder="Find a reference"]')).toBeNull()
  expect(document.body.textContent).not.toContain('A result for the previous conversation')
})

it.each([
  [{ kind: 'existing', path: '/linked', branch: 'fixture' }, '/linked'],
  [{ kind: 'chats' }, undefined],
] as const)('binds a draft picker to the place shown for %s', async (draftPlace, workspaceRoot) => {
  const pane = currentSnapshot.layout.focused
  currentSnapshot = {
    ...currentSnapshot, draftPlace,
    contributions: [{
      kind: 'context', id: contributionId('reference-list'), owner: pluginInstanceId('fixture'), revision: 0, scope: { kind: 'global' },
      form: 'resource', label: 'References', chip: { suggests: true, prompt: 'Find a reference' },
    }],
    draftIds: new Map([[pane, 1]]),
    draftContextPicker: { draftId: 1, id: 'reference-list' },
  }
  const request = vi.mocked(store.transport.request)
  request.mockResolvedValueOnce([])
  Object.assign(store, { clearDraftContextPicker: vi.fn() })
  drawNewSessionDraft()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  const [, params] = request.mock.calls.find(([method]) => method === 'context/suggest')!
  expect(params).toEqual({
    id: 'reference-list', runtime: runtime.id, query: '', ...(workspaceRoot ? { workspaceRoot } : {}),
  })
})

describe('reaching for the composer', () => {
  it('says so when something in it is pressed, and when the person types', async () => {
    const reachFor = vi.fn()
    Object.assign(store, { reachFor })
    await act(async () => { root.render(<StoreProvider store={store}><PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: one }, sessionKey: one }}><Composer onChooseProject={() => {}} /></PaneProvider></StoreProvider>) })
    expect(reachFor).not.toHaveBeenCalled()
    const box = container.querySelector('textarea')!
    act(() => { box.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(reachFor).toHaveBeenLastCalledWith(one)
    reachFor.mockClear()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'and the tests')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(reachFor).toHaveBeenCalledWith(one)
  })
})

it('shows a New Team task after what was already typed in the new-session box behind it', async () => {
  store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async () => []) as never)
  Object.assign(store.getSnapshot(), {
    workspace: { path: '/w', name: 'Project', lastOpenedAt: 1 }, runtimes: [runtime], activeRuntime: runtime.id, health: snapshot.health,
  })
  const Page = ({ team }: { readonly team: boolean }) => {
    const state = useSnapshot()
    const pane = panes(state.layout.root)[0]!
    return <>
      <PaneProvider scope={{ paneId: pane.id, view: pane.view, sessionKey: sessionOf(pane) }}>
        <Composer onChooseProject={() => {}} />
      </PaneProvider>
      {team && <FrontDoor context={{ kind: 'project', root: '/w' }} onClose={() => {}} onStarted={() => {}} />}
    </>
  }
  const show = (team: boolean) => act(async () => root.render(<StoreProvider store={store}><Page team={team} /></StoreProvider>))
  await show(false)
  type('Half a thought')
  await show(true)
  const task = document.querySelector<HTMLTextAreaElement>('[aria-label="What should they do?"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(task, 'Fix the cart')
    task.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    [...document.body.querySelectorAll('button')].find(one => one.textContent === 'New session ⌘N')!.click()
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  await show(false)
  expect(textarea().value).toBe('Half a thought\n\nFix the cart')
})

const NEW_SESSION = 'New session ⌘N'
it.each([
  { case: 'typed in the new-session box, left as it was', from: 'new-session', task: 'Fix the cart', written: null, press: NEW_SESSION, box: '/race Fix the cart' },
  { case: 'typed in a worktree chat, left as it was', from: 'chat', task: 'Fix the cart', written: null, press: NEW_SESSION, box: '/race Fix the cart' },
  { case: 'whose task was changed, then New session', from: 'chat', task: 'Fix the cart', written: 'Fix the cart and the tax', press: NEW_SESSION, box: 'Fix the cart and the tax' },
  { case: 'whose task was changed, then Cancel', from: 'new-session', task: 'Fix the cart', written: 'Fix the cart and the tax', press: 'Cancel', box: 'Fix the cart and the tax' },
  { case: 'with no task, first written in the dialog', from: 'new-session', task: '', written: 'Fix the cart', press: NEW_SESSION, box: 'Fix the cart' },
])('gives back what a /race $case leaves, once', async ({ from, task, written, press, box }) => {
  store = new AppStore('ws://localhost:0/')
  const project = { path: '/w', name: 'Project', lastOpenedAt: 1 }
  const tree = { path: '/trees/w/fix', name: 'fix', lastOpenedAt: 2, repo: { root: project.path, origin: 'example.com/acme/w', worktree: true } }
  const here = from === 'chat' ? tree : project
  const command = task ? `/race ${task}` : '/race'
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params?: { path: string }) => {
    if (method === 'workspace/open') return params?.path === project.path ? project : tree
    if (method === 'session/read' || method === 'session/resume') return { ...session('s-1'), cwd: tree.path }
    if (method === 'app/state/get') return { layouts: {} }
    return []
  }) as never)
  Object.assign(store.getSnapshot(), {
    workspace: here, workspaces: [here, project], runtimes: [runtime], activeRuntime: runtime.id, health: snapshot.health,
  })
  if (from === 'chat') await store.openSession(sessionId('s-1'), { runtime: runtime.id })
  const Page = () => {
    const state = useSnapshot()
    const pane = panes(state.layout.root)[0]!
    return <>
      <PaneProvider scope={{ paneId: pane.id, view: pane.view, sessionKey: sessionOf(pane) }}>
        <Composer onChooseProject={() => {}} />
      </PaneProvider>
      {state.raceStart && <RaceStart root={project.path} task={state.raceStart.task}
        onClose={(cancelled, words) => store.closeRaceStart(cancelled, words)} />}
    </>
  }
  await act(async () => root.render(<StoreProvider store={store}><Page /></StoreProvider>))
  const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  await act(async () => { await store.raceAgents(task, command) })
  await frame()
  if (written !== null) await act(async () => {
    const field = document.querySelector<HTMLTextAreaElement>('[aria-label="What should both try?"], [aria-label="What should they do?"]')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, written)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    [...document.body.querySelectorAll('button')].find(one => one.textContent === press)!.click()
  })
  // The hand-over asks again each frame until the box in front takes it.
  await frame()
  await frame()
  expect(store.getSnapshot().raceStart).toBeNull()
  expect(textarea().value).toBe(box)
  // The command's dialog leaves New Team nothing of its own to take along a second time.
  expect(store.keptTeamDrafts.size).toBe(0)
  if (press === NEW_SESSION) {
    expect(store.getSnapshot().workspace?.path).toBe(project.path)
    if (from === 'chat') expect(store.drafts.live(one)?.text ?? '').toBe('')
  }
})
