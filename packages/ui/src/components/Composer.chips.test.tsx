import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  contributionId,
  pluginInstanceId,
  sessionKey,
  type CapabilityContribution,
  type RuntimeInfo,
  type Session,
} from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Composer } from './Composer'
import { CheckIcon } from './Icons'

/**
 * A context chip that resolves to an image — the screenshot chip. The
 * contract: the picture reaches an agent that accepts images as an `image`
 * part beside the provider's text, and an agent that cannot look gets the
 * text with the omission named — never a message silently missing what its
 * chip promised.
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

const KEY = sessionKey('alpha', 's1')

const SHOT: CapabilityContribution = {
  kind: 'context',
  id: contributionId('ctx-shot'),
  owner: pluginInstanceId('browser#1'),
  revision: 0,
  scope: { kind: 'global' },
  label: 'Current page screenshot',
  form: 'resource',
  chip: { description: 'What the browser shows right now, as an image.', icon: 'image' },
}

const NOTES: CapabilityContribution = {
  kind: 'context', id: contributionId('ctx-notes'), owner: pluginInstanceId('notes#1'), revision: 0,
  scope: { kind: 'global' }, label: 'Project notes', form: 'instructions',
  chip: { description: 'Instructions for this project.' },
}

const CHANGES: CapabilityContribution = {
  kind: 'context', id: contributionId('ctx-changes'), owner: pluginInstanceId('git#1'), revision: 0,
  scope: { kind: 'global' }, label: 'Uncommitted changes', form: 'resource',
  chip: { description: 'The current working tree.', icon: 'diff' },
}

const ISSUE: CapabilityContribution = {
  kind: 'context', id: contributionId('ctx-issue'), owner: pluginInstanceId('git#1'), revision: 0,
  scope: { kind: 'global' }, label: 'Git issue', form: 'resource',
  chip: { description: 'An issue reference.', icon: 'issue' },
}

const LAST_TEST_RUN: CapabilityContribution = {
  kind: 'context', id: contributionId('ctx-test-run'), owner: pluginInstanceId('tests#1'), revision: 0,
  scope: { kind: 'global' }, label: 'Last test run', form: 'resource',
  chip: { description: 'The most recent verdict and its failing file:lines.', icon: 'check' },
}

const RESOLVED = {
  label: 'Current page screenshot',
  text: 'The browser is on Example — https://example.test.',
  image: { dataUrl: 'data:image/png;base64,AAAA', name: 'Example' },
}

const queue = vi.fn(async (_content: unknown, _key?: unknown) => true)
const notice = vi.fn()
const request = vi.fn(async (): Promise<unknown> => RESOLVED)

const mount = (imageInput: boolean, activeRuntime?: string, contributions: readonly CapabilityContribution[] = [SHOT]): void => {
  const runtime = {
    id: 'alpha',
    name: 'Alpha Agent',
    capabilities: { steer: false, imageInput } as RuntimeInfo['capabilities'],
    presentation: { name: 'Alpha Agent' },
  } as RuntimeInfo
  const session = {
    id: 's1',
    runtime: 'alpha',
    cwd: '/w',
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
  } as unknown as Session
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    runtimes: [runtime],
    activeRuntime: (activeRuntime ?? runtime.id) as AppSnapshot['activeRuntime'],
    health: { state: 'ready' } as AppSnapshot['health'],
    workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    sessions: new Map([[KEY, session]]),
    activeSessionKey: KEY,
    contributions: [...contributions],
  }
  const store = {
    reachFor: () => {},
    subscribe: () => () => {},
    refreshWorkspaceGit: vi.fn(async () => {}),
    getSnapshot: () => snapshot,
    transport: { request },
    queue,
    steer: vi.fn(),
    send: vi.fn(),
    interrupt: vi.fn(),
    notice,
    runCommand: vi.fn(async () => true),
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <Composer onChooseProject={() => {}} />
      </StoreProvider>,
    )
  })
}

const click = (element: Element | null | undefined): void => {
  if (!element) throw new Error('nothing to click')
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const attachShot = (): void => {
  click(container.querySelector('button[title="Add"]'))
  // The popover portals to document.body, so the search must too.
  const item = [...document.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Current page screenshot'),
  )
  click(item)
}

it('uses source-specific marks for context actions in Add', () => {
  mount(true, undefined, [SHOT, CHANGES, ISSUE, NOTES, LAST_TEST_RUN])
  click(container.querySelector('button[title="Add"]'))
  const context = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(item => item.querySelector('[data-menu-label]')?.textContent?.includes(label))!
  const marks = ['Current page screenshot', 'Uncommitted changes', 'Git issue', 'Project notes', 'Last test run']
    .map(label => context(label).querySelector('[data-menu-icon] svg')?.outerHTML)
  expect(marks.every(Boolean)).toBe(true)
  expect(new Set(marks).size).toBe(marks.length)
  const attach = context('Attach images…').querySelector('[data-menu-icon] svg')
  expect(attach?.outerHTML).not.toBe(marks[0])
  expect(marks[4]).not.toBe(renderToStaticMarkup(<CheckIcon size={16} />))
})

const send = async (): Promise<void> => {
  const textarea = container.querySelector('textarea')
  if (!textarea) throw new Error('no textarea')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(textarea, 'why does it look like this')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await Promise.resolve()
  })
}

beforeEach(() => {
  queue.mockClear()
  notice.mockClear()
  request.mockReset()
})

describe('a chip that resolves to an image', () => {
  it('sends the picture beside the text to an agent that accepts images', async () => {
    mount(true)
    attachShot()
    await send()
    expect(request).toHaveBeenCalledWith('context/resolve', expect.objectContaining({ id: 'ctx-shot' }))
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string; url?: string; name?: string }[]
    expect(content.map((part) => part.type)).toEqual(['text', 'image', 'text'])
    expect(content[0]).toMatchObject({ deskContext: { prefixLength: content[0]!.text!.length } })
    expect(content[0]?.text).toContain('The browser is on Example')
    expect(content[1]?.url).toBe('data:image/png;base64,AAAA')
    expect(content[1]?.name).toBe('Example')
  })

  it('names the omission for an agent that cannot look, instead of dropping it silently', async () => {
    mount(false)
    attachShot()
    await send()
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string }[]
    expect(content.map((part) => part.type)).toEqual(['text', 'text'])
    // `brandOf` shortens "Alpha Agent" to its brand name in composer copy.
    expect(content[0]?.text).toContain('A screenshot was taken, but Alpha does not accept images')
  })
})

describe('which conversation a chip is resolved for', () => {
  it('pairs the runtime and the session id from the same conversation', async () => {
    mount(true)
    attachShot()
    await send()
    expect(request).toHaveBeenCalledWith(
      'context/resolve',
      expect.objectContaining({ id: 'ctx-shot', runtime: 'alpha', sessionId: 's1' }),
    )
  })

  it("does not pair the app's active runtime with another agent's conversation", async () => {
    // Opening a conversation from the sidebar does not change the app's active
    // runtime, so the two genuinely disagree — `Sidebar.tsx` derives the agent
    // from the focused key for exactly this reason. A provider that keys its
    // state by runtime and session would be asked about a conversation that
    // never existed: `beta\0s1` where the work was recorded under `alpha\0s1`.
    mount(true, 'beta')
    attachShot()
    await send()
    expect(request).toHaveBeenCalledWith(
      'context/resolve',
      expect.objectContaining({ runtime: 'alpha', sessionId: 's1' }),
    )
  })
})

describe('a composer in a pane of its own', () => {
  /**
   * A split, a docked conversation, a room column: this composer belongs to one
   * conversation and the app's focused one may be another. `activeSessionKey`
   * even falls back to a *different* pane's key when this pane holds a draft,
   * so a chip resolved against it describes a conversation the message is not
   * going to — and its text would be baked into the first turn of a new one.
   */
  const mountInPane = (paneSessionKey: ReturnType<typeof sessionKey> | null): void => {
    const runtimes = [
      { id: 'alpha', name: 'Alpha Agent', capabilities: { steer: false, imageInput: true }, presentation: { name: 'Alpha Agent' } },
      { id: 'beta', name: 'Beta Agent', capabilities: { steer: false, imageInput: true }, presentation: { name: 'Beta Agent' } },
    ] as unknown as RuntimeInfo[]
    const make = (id: string, runtime: string): Session =>
      ({ id, runtime, cwd: '/w', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true }) as unknown as Session
    const other = sessionKey('beta', 's2')
    const snapshot: AppSnapshot = {
      ...emptySnapshot(),
      runtimes,
      activeRuntime: 'alpha' as AppSnapshot['activeRuntime'],
      health: { state: 'ready' } as AppSnapshot['health'],
      workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
      sessions: new Map([
        [KEY, make('s1', 'alpha')],
        [other, make('s2', 'beta')],
      ]),
      activeSessionKey: KEY, // the app is focused on alpha/s1 …
      contributions: [SHOT],
    }
    const store = {
      reachFor: () => {},
      subscribe: () => () => {},
      refreshWorkspaceGit: vi.fn(async () => {}),
      getSnapshot: () => snapshot,
      transport: { request },
      queue,
      steer: vi.fn(),
      send: vi.fn(),
      interrupt: vi.fn(),
      notice,
      runCommand: vi.fn(async () => true),
    } as unknown as AppStore
    act(() => {
      root.render(
        <StoreProvider store={store}>
          {/* … while this composer's pane holds beta/s2 */}
          <PaneProvider scope={{ paneId: 'p2', view: { kind: 'conversation' }, sessionKey: paneSessionKey } as never}>
            <Composer onChooseProject={() => {}} />
          </PaneProvider>
        </StoreProvider>,
      )
    })
  }

  it("resolves a chip for its own pane's conversation, not the app's focused one", async () => {
    mountInPane(sessionKey('beta', 's2'))
    attachShot()
    await send()
    expect(request).toHaveBeenCalledWith(
      'context/resolve',
      expect.objectContaining({ runtime: 'beta', sessionId: 's2' }),
    )
  })

  it('sends no conversation at all when its pane holds a draft', async () => {
    // The dangerous case: `activeSessionKey` falls back to another pane's key,
    // so a draft would otherwise resolve against a conversation it is not.
    mountInPane(null)
    attachShot()
    await send()
    const [, params] = request.mock.lastCall as unknown as [string, Record<string, unknown>]
    expect(params['sessionId']).toBeUndefined()
  })
})

const PICKER = {
  ...ISSUE, chip: { ...ISSUE.chip, prompt: 'Enter a reference', suggests: true },
} as const
const PICKED = { ref: 'https://example.test/acme/widgets/issues/42', title: '#42 \x1b[31mFix <b>drawer</b>', detail: 'Issue' }
const PAUSE = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
const pickerInput = () => document.querySelector<HTMLInputElement>('input[placeholder="Enter a reference"]')!
const changePicker = (value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pickerInput(), value)
  pickerInput().dispatchEvent(new Event('input', { bubbles: true }))
})
const pickerKey = (key: string) => act(() => {
  pickerInput().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
})
const openPicker = () => {
  click(container.querySelector('button[title="Add"]'))
  click([...document.querySelectorAll('[role="menuitem"]')].find(node => node.textContent?.includes('Git issue')))
}

it('picks the current search result with the keyboard and drops a late answer', async () => {
  let deliver!: (rows: unknown) => void
  request.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
  request.mockResolvedValueOnce([PICKED])
  mount(true, undefined, [PICKER])
  openPicker()
  await PAUSE()
  expect(request).toHaveBeenCalledWith('context/suggest', expect.objectContaining({ id: 'ctx-issue', query: '', sessionId: 's1' }))
  changePicker('drawer')
  await PAUSE()
  await act(async () => { deliver([{ ref: '#9', title: 'Old answer' }]) })
  expect(document.body.textContent).not.toContain('Old answer')
  const row = document.querySelector('[role="option"]')!
  expect(row.textContent).toContain('#42 Fix <b>drawer</b>')
  expect(row.querySelector('b')).toBeNull()
  pickerKey('ArrowDown')
  expect(row.getAttribute('aria-selected')).toBe('true')
  pickerKey('Enter')
  expect(container.textContent).toContain('#42 Fix <b>drawer</b>')
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
  expect(document.activeElement).toBe(container.querySelector('textarea'))
  expect(request).not.toHaveBeenCalledWith('context/resolve', expect.anything())
})

it.each(['failure', 'no match'])('keeps a typed reference usable after %s', async result => {
  request.mockResolvedValueOnce([])
  if (result === 'failure') request.mockRejectedValueOnce(new Error('The repository could not be read.'))
  else request.mockResolvedValueOnce([{ ...PICKED, ref: '#99' }])
  mount(true, undefined, [PICKER])
  openPicker()
  await PAUSE()
  changePicker('#123')
  pickerKey('Enter')
  expect(pickerInput()).not.toBeNull()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Reading')
  await PAUSE()
  expect(container.textContent).toContain('Git issue: #123')
})

it.each(['Enter', 'Attach'])('waits for the exact number after confirming with %s', async action => {
  let deliver!: (rows: unknown) => void
  request.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(resolve => { deliver = resolve }))
  mount(true, undefined, [PICKER])
  openPicker()
  await PAUSE()
  changePicker('#42')
  if (action === 'Enter') pickerKey('Enter')
  else {
    await PAUSE()
    click([...document.querySelectorAll('button')].find(button => button.textContent === 'Attach'))
  }
  expect(pickerInput()).not.toBeNull()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Reading')
  if (action === 'Enter') await PAUSE()
  await act(async () => deliver([{ ...PICKED, ref: '#99' }, PICKED]))
  expect(container.textContent).toContain('#42 Fix <b>drawer</b>')
})

it('does not attach an unmatched title with Enter or Attach', async () => {
  request.mockResolvedValueOnce([]).mockResolvedValueOnce([])
  mount(true, undefined, [PICKER])
  openPicker()
  await PAUSE()
  changePicker('missing title')
  await PAUSE()
  pickerKey('Enter')
  expect(pickerInput()).not.toBeNull()
  const attach = [...document.querySelectorAll('button')].find(button => button.textContent === 'Attach')!
  click(attach)
  expect(attach.disabled).toBe(true)
  expect(pickerInput()).not.toBeNull()
})

it('attaches a direct URL with Attach during debounce', async () => {
  const ref = 'https://github.com/acme/widgets/pull/51'
  request.mockRejectedValueOnce(new Error('The repository could not be read.'))
  mount(true, undefined, [PICKER])
  openPicker()
  await PAUSE()
  changePicker(ref)
  click([...document.querySelectorAll('button')].find(button => button.textContent === 'Attach'))
  expect(container.textContent).toContain(`Git issue: ${ref}`)
  expect(pickerInput()).toBeNull()
})

it('distinguishes an empty repository from an unmatched search and closes on Escape', async () => {
  request.mockResolvedValueOnce([]).mockResolvedValueOnce([])
  mount(true, undefined, [PICKER])
  openPicker()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('Reading')
  await PAUSE()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('No open issues or pull requests.')
  changePicker('drawer')
  await PAUSE()
  expect(document.querySelector('[role="status"]')?.textContent).toContain('No matches.')
  pickerKey('Escape')
  expect(pickerInput()).toBeNull()
  expect(container.textContent).not.toContain('Git issue: drawer')
})
