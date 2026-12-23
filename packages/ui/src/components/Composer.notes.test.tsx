import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type RuntimeInfo, type Session } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { noteKey, wrapContext } from '../lib/context-envelope'
import { Drafts } from '../state/drafts'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { Composer } from './Composer'

/**
 * A block the desk composed for this message — the marks made on a page, on
 * their way over from the browser pane.
 *
 * The rule under test is whose the text box is: a person's. Context arrives
 * as a chip beside the box, travels in the same `<context source=…>`
 * envelope every other injection uses, and never appears as characters
 * someone has to scroll past or delete around.
 */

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
  // The reload-isolation regression below deliberately seeds the mirror.
  // Private Drafts keep it out of this file's composers, but the next file
  // in a shared worker can still read it unless the fixture removes it.
  sessionStorage.removeItem('harnessdesk:drafts:v1')
})

const KEY = sessionKey('alpha', 's1')
const BLOCK = wrapContext('Page annotations', '# Page annotations:\n\n## Comment 1\nmake this wider')

const queue = vi.fn(async (_content: unknown, _key?: unknown) => true)

const summariseSession = vi.fn(async () => wrapContext('Referenced conversation', 'Earlier request'))

const mount = (): void => {
  const runtime = {
    id: 'alpha',
    name: 'Alpha Agent',
    capabilities: { steer: false, imageInput: true } as RuntimeInfo['capabilities'],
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
    activeRuntime: runtime.id,
    health: { state: 'ready' } as AppSnapshot['health'],
    workspace: { path: '/w', name: 'w' } as AppSnapshot['workspace'],
    sessions: new Map([[KEY, session]]),
    activeSessionKey: KEY,
  }
  const store = {
    // These tests exercise composer behavior, not reload persistence. Give
    // each mount private, memory-only draft state instead of jsdom's shared
    // sessionStorage mirror.
    drafts: new Drafts(null),
    reachFor: () => {},
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request: vi.fn() },
    queue,
    summariseSession,
    steer: vi.fn(),
    send: vi.fn(),
    interrupt: vi.fn(),
    notice: vi.fn(),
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

/** What the browser pane hands over when the marks are added to a message. */
const handOver = (withImage = true): void => {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('harnessdesk:compose', {
        detail: {
          text: '',
          attachments: [
            {
              name: 'Page annotations — 1 comment',
              path: noteKey('Page annotations', BLOCK),
              kind: 'note',
              text: BLOCK,
            },
            ...(withImage
              ? [{ name: 'Example — annotated', path: 'data:image/png;base64,AAAA', kind: 'image' }]
              : []),
          ],
        },
      }),
    )
  })
}

const type = (words: string): void => {
  const textarea = container.querySelector('textarea')
  if (!textarea) throw new Error('no textarea')
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(textarea, words)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const send = async (): Promise<void> => {
  const textarea = container.querySelector('textarea')
  if (!textarea) throw new Error('no textarea')
  await act(async () => {
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await Promise.resolve()
  })
}

beforeEach(() => queue.mockClear())

/** Hands over one note chip, holding whatever the test wants it to hold. */
const handOverBlock = (name: string, block: string): void => {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('harnessdesk:compose', {
        detail: {
          text: '',
          attachments: [{ name, path: noteKey(name, block), kind: 'note', text: block }],
        },
      }),
    )
  })
}

/**
 * Takes the note `handOver` brought off the message, by its remove button's
 * exact name. A missing button fails here, naming what was missing, rather than
 * as a click that landed nowhere and a message that still carries the block.
 */
const removeHandedOverNote = (): void => {
  const remove = [...container.querySelectorAll('button')].find(
    (node) => node.getAttribute('aria-label') === 'Remove Page annotations — 1 comment',
  )
  expect(remove, 'the handed-over note is on the message, with a button to take it off').toBeDefined()
  act(() => remove!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
}

/** The hover text of the chip whose name contains `name`. */
const chipTitle = (name: string): string => {
  const chip = [...container.querySelectorAll('span')].find((node) =>
    node.textContent?.includes(name),
  )
  return chip?.getAttribute('title') ?? ''
}

describe('the hover text of a note chip', () => {
  it('reads the block back with the reader that owns the envelope (#289)', () => {
    /* `notePreview` trimmed the envelope with a fifth hand-rolled spelling of
       "does this open a context block". It cannot produce #224's failure — the
       composer wrote the block itself moments earlier — but a fifth copy is a
       fifth thing to drift, and the regex left `wrapContext`'s escaping on
       screen: a page comment that mentions the closing tag was previewed with
       a backslash in it that the person never typed. */
    mount()
    handOverBlock('Page annotations', wrapContext('Page annotations', 'the tag is </context> here'))
    const title = chipTitle('Page annotations')
    expect(title).toContain('Sent with your message')
    expect(title).toContain('the tag is </context> here')
    // The envelope's own markup is never the preview.
    expect(title).not.toContain('<context source=')
  })

  it('shows a chip that holds no envelope exactly as it is', () => {
    // The control: `opensEnvelope` says no, so nothing is trimmed off it.
    mount()
    handOverBlock('Scratch', 'just words, and no envelope around them')
    expect(chipTitle('Scratch')).toContain('just words, and no envelope around them')
  })
})

it('opens the full attached page comment and returns focus to the chip', async () => {
  mount()
  const lastLine = 'Keep the original instruction visible through its final line.'
  handOverBlock('Page comment: Check the preview', wrapContext('Page annotations',
    `# Page annotations:\nPage: Checkout preview\n\n## Comment 1\nTarget: Retry button\n\nCheck the preview.\nFirst detail.\nSecond detail.\n${lastLine}`))
  const chip = container.querySelector<HTMLButtonElement>('[data-slot="composer-chip"] button[aria-haspopup="dialog"]')!
  expect(chip).not.toBeNull()
  chip.focus()
  await act(async () => chip.click())
  const dialog = document.querySelector('[role="dialog"][aria-label="Attached note"]')!
  expect(dialog.textContent).toContain(lastLine)
  expect(dialog.textContent).not.toContain('<context source=')
  const done = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Done')!
  await act(async () => done.click())
  expect(document.querySelector('[role="dialog"][aria-label="Attached note"]')).toBeNull()
  await vi.waitFor(() => expect(document.activeElement).toBe(chip))
})

describe('a block the desk composed', () => {
  it('does not inherit a draft left in the reload mirror by another mount', () => {
    sessionStorage.setItem('harnessdesk:drafts:v1', JSON.stringify({
      [KEY]: {
        live: {
          text: '',
          attachments: [{
            id: 'stale-note',
            name: 'Page annotations — 1 comment',
            path: noteKey('Page annotations', BLOCK),
            kind: 'note',
            text: BLOCK,
          }],
        },
        recoverable: [],
      },
    }))

    mount()

    expect(container.textContent).not.toContain('Page annotations')
  })

  it('becomes a chip, and leaves the text box empty', () => {
    mount()
    handOver()
    const textarea = container.querySelector('textarea')
    expect(textarea?.value).toBe('')
    const chip = [...container.querySelectorAll('span')].find((node) =>
      node.textContent?.includes('Page annotations'),
    )
    expect(chip).toBeTruthy()
    // The block is a few thousand characters of envelope; the chip shows its
    // name and offers the first lines on hover, not the whole thing.
    expect(chip?.getAttribute('title')).toContain('Sent with your message')
    expect(chip?.getAttribute('title')).toContain('make this wider')
  })

  it('travels in the context envelope, ahead of its picture and the words', async () => {
    mount()
    handOver()
    type('have a look at this')
    await send()
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string; url?: string }[]
    expect(content.map((part) => part.type)).toEqual(['text', 'image', 'text'])
    expect(content[0]).toEqual({ type: 'text', text: BLOCK, deskContext: { prefixLength: BLOCK.length } })
    expect(content[1]?.url).toBe('data:image/png;base64,AAAA')
    expect(content[2]?.text).toBe('have a look at this')
  })

  it('is enough to send on its own — a page can be the whole message', async () => {
    mount()
    handOver(false)
    await send()
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string }[]
    expect(content.map((part) => part.type)).toEqual(['text'])
    expect(content[0]?.text).toBe(BLOCK)
  })

  it('can be taken back off the message, like anything else riding along', async () => {
    mount()
    handOver(false)
    type('never mind')
    removeHandedOverNote()
    await send()
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string }[]
    expect(content).toEqual([{ type: 'text', text: 'never mind' }])
  })

  it('sends only what this mount handed over, whatever an earlier mount left in the reload mirror (#1251)', async () => {
    /* The failure CI reported in #1251, without the clock. These composers once
       shared the reload mirror, so a note an earlier test left in it came back as
       a second chip when a later composer opened (the hover tests' chip is also
       named "Page annotations"), and "take it off" took the wrong one. Whether it
       came back depended on the runner being slow enough for that earlier draft's
       debounced write to land before the next test mounted: never on a fast
       machine, every time on a slow one. Seeding the mirror makes it certain. */
    const earlier = wrapContext('Page annotations', 'the tag is </context> here')
    sessionStorage.setItem('harnessdesk:drafts:v1', JSON.stringify({
      [KEY]: {
        live: {
          text: '',
          attachments: [{ id: 'earlier-note', name: 'Page annotations', path: noteKey('Page annotations', earlier), kind: 'note', text: earlier }],
        },
        recoverable: [],
      },
    }))
    mount()
    handOver(false)
    type('never mind')
    removeHandedOverNote()
    await send()
    expect(queue).toHaveBeenCalledTimes(1)
    const content = queue.mock.calls[0]?.[0] as unknown as { type: string; text?: string }[]
    expect(content).toEqual([{ type: 'text', text: 'never mind' }])
  })

  it('acknowledges a hand-over, so the sender knows the chip landed', () => {
    mount()
    let received = 0
    act(() => {
      window.dispatchEvent(
        new CustomEvent('harnessdesk:compose', {
          detail: {
            text: '',
            attachments: [{ name: 'Page annotations — 1 comment', path: noteKey('Page annotations', BLOCK), kind: 'note', text: BLOCK }],
            onReceived: () => {
              received += 1
            },
          },
        }),
      )
    })
    expect(received).toBe(1)
    expect(container.textContent).toContain('Page annotations')
  })

})


it('records the composed prefix when a referenced session is sent', async () => {
  mount()
  act(() => window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: {
    text: 'Continue here',
    attachments: [{ name: 'Earlier conversation', path: 's2', kind: 'session', runtime: 'alpha' }],
  } })))
  await send()
  const text = wrapContext('Referenced conversation', 'Earlier request')
  expect(summariseSession).toHaveBeenCalledWith('s2', 'alpha')
  expect(queue.mock.calls[0]?.[0]).toEqual([
    { type: 'text', text, deskContext: { prefixLength: text.length } },
    { type: 'text', text: 'Continue here' },
  ])
})
