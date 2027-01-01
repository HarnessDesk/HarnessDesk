import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { nothingTyped, settled } from '../test/press-layout'
import { Approvals } from './Approvals'
import { AgentIcon } from './Icons'

/**
 * Where the caret goes when an agent stops to ask.
 *
 * An approval interrupts, so the card takes focus: until it did, Tab started at
 * the top of the window rather than at the question, a screen reader never
 * entered the dialog, and the caret stayed in a composer the user had stopped
 * looking at — where the next digit typed would have answered the approval,
 * because the number keys are handled on `document`. It waits for a sentence
 * being written, whose words are not the card's (`Approvals.typed.test.tsx`).
 *
 * The other half is the restraint. An approval renders in its own pane whether
 * or not you are looking at that pane, and the shortcuts have always been gated
 * on the focused pane for the same reason: an agent asking over there must not
 * reach into what you are doing over here. Focus is now gated the same way,
 * which is the part that cannot be checked by opening the app and looking.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  nothingTyped()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

// Branded ids: the app's own types, so the stub cannot drift from the shapes
// the component actually reads.
const RUNTIME = 'agent-a' as unknown as RuntimeId
const SESSION = 'session-1'
const KEY = sessionKey(RUNTIME, SESSION)

const info = {
  id: RUNTIME,
  name: 'Agent A',
  capabilities: {},
  presentation: { name: 'Agent A' },
} as unknown as RuntimeInfo

const approval = {
  id: 'ask-1',
  sessionId: SESSION,
  requestedAt: Date.now(),
  type: 'command',
  command: 'rm -rf dist',
  cwd: '/tmp',
  actions: [],
  options: [
    { id: 'yes', label: 'Run it', intent: 'approve' },
    { id: 'no', label: "Don't run it", intent: 'deny' },
  ],
} as unknown as Approval

const PANE = 'pane-1' as never

/** Render the card in `pane-1`, with the layout focused wherever the test says. */
const mount = (focusedPane: string, asking: Approval | null = approval, requester?: { name: string; mark?: React.ReactNode; open: () => void }) => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals: asking ? [{ key: KEY, approval: asking }] : [],
    /* The approval card lives in a pane here, so the main area's focus is the
       one that decides — but it is read through `focusedMount`, which prefers
       a docked panel when one holds the focus. Both halves are set so the
       shape is one the app can actually be in. */
    layout: { ...emptySnapshot().layout, focused: focusedPane as never },
    workbench: { ...emptySnapshot().workbench, main: { ...emptySnapshot().workbench.main, focused: focusedPane as never }, focus: null },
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
          <Approvals requester={requester} />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return store
}

const card = (): HTMLElement | null =>
  container.querySelector<HTMLElement>('[data-slot="approval-card"]')

it('names the requester relationship even when its visible label is a decorative agent mark', () => {
  const open = vi.fn()
  mount('pane-1', approval, { name: 'Implementer 1', mark: <AgentIcon />, open })
  const row = container.querySelector('[data-slot="approval-meta"][data-kind="person"]')!
  expect(row.textContent).toContain('From')
  expect(row.textContent).toContain('Implementer 1')
  act(() => (row.querySelector('button') as HTMLButtonElement).click())
  expect(open).toHaveBeenCalledOnce()
})

it('takes focus when the approval is in the pane you are looking at', () => {
  const elsewhere = document.createElement('textarea')
  document.body.appendChild(elsewhere)
  elsewhere.focus()
  expect(document.activeElement).toBe(elsewhere)

  mount('pane-1')

  expect(card()).not.toBeNull()
  expect(document.activeElement).toBe(card())
  elsewhere.remove()
})

it('takes no digit of a sentence being typed when it opens as its answer', () => {
  vi.useFakeTimers()
  nothingTyped()
  const composer = document.createElement('textarea')
  document.body.appendChild(composer)
  const press = (key: string, at: Element): void => {
    act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  }
  try {
    mount('pane-1', null)
    composer.focus()
    press('p', composer)
    vi.advanceTimersByTime(100)
    const store = mount('pane-1')
    // The card waits for the sentence to pause.
    expect(document.activeElement).toBe(composer)
    // The rest of "step 1 and 2", typed at the pace of the words before it, well past the first half second.
    for (const key of [' ', '1', ' ', 'a', 'n', 'd', ' ', '2']) { press(key, card()!); vi.advanceTimersByTime(120) }
    expect(store.respondToApproval).not.toHaveBeenCalled()
    // After a pause the card has the keyboard, and a moment later the key is an answer.
    vi.advanceTimersByTime(1_100)
    expect(document.activeElement).toBe(card())
    vi.advanceTimersByTime(600)
    press('1', card()!)
    vi.advanceTimersByTime(400)
    expect(store.respondToApproval).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    composer.remove()
  }
})

it('takes no digit of the sentence when the next card opens a moment after the first has gone', () => {
  vi.useFakeTimers()
  nothingTyped()
  const composer = document.createElement('textarea')
  document.body.appendChild(composer)
  const press = (key: string, at: Element): void => {
    act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  }
  try {
    mount('pane-1', null)
    composer.focus()
    press('p', composer)
    mount('pane-1')
    for (let at = 0; at < 12; at += 1) { press('a', card()!); vi.advanceTimersByTime(120) }
    mount('pane-1', null)
    for (let at = 0; at < 6; at += 1) { press('b', document.body); vi.advanceTimersByTime(120) }
    const store = mount('pane-1', { ...approval, id: 'ask-2' } as unknown as Approval)
    press('1', card()!)
    expect(store.respondToApproval).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_700)
    press('1', card()!)
    vi.advanceTimersByTime(400)
    expect(store.respondToApproval).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    composer.remove()
  }
})

it('takes no digit of the sentence for the next card either, nor from a key held down', () => {
  vi.useFakeTimers()
  nothingTyped()
  const composer = document.createElement('textarea')
  document.body.appendChild(composer)
  const press = (key: string, at: Element, repeat = false): void => {
    act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })) })
  }
  try {
    mount('pane-1', null)
    composer.focus()
    press('p', composer)
    mount('pane-1')
    for (let at = 0; at < 12; at += 1) { press('a', card()!); vi.advanceTimersByTime(120) }
    const store = mount('pane-1', { ...approval, id: 'ask-2' } as unknown as Approval)
    press('1', card()!)
    expect(store.respondToApproval).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_700)
    press('1', card()!, true)
    expect(store.respondToApproval).not.toHaveBeenCalled()
    press('1', card()!)
    vi.advanceTimersByTime(400)
    expect(store.respondToApproval).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    composer.remove()
  }
})

it('leaves the keys alone while something covers the card', async () => {
  /* A sidebar floating over a narrow window makes the pane under it inert.
     The keys are the sidebar's then: Escape is how it is put away, and a
     digit typed into its filter is only a digit, never an answer to a command
     nobody can see. */
  const store = mount('pane-1')
  await settled()
  container.setAttribute('inert', '')
  for (const key of ['1', 'Escape']) {
    const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => {
      document.dispatchEvent(press)
    })
    expect(press.defaultPrevented).toBe(false)
  }
  expect(store.respondToApproval).not.toHaveBeenCalled()

  // Uncovered, no is one key away again.
  container.removeAttribute('inert')
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
  })
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

it('leaves a key alone that something else has already spent', async () => {
  /* A menu open elsewhere — the sidebar's account menu, beside a pending
     approval in a wide window — takes a key for itself and says so. On the
     document, whichever listener came first answered, and the press meant for
     the menu denied the command as well; measured in a real engine. */
  const store = mount('pane-1')
  await settled()
  const digit = () => act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
  })
  // Registered after the card's, as a menu opened later would be.
  const spend = (event: KeyboardEvent): void => event.preventDefault()
  document.addEventListener('keydown', spend)
  digit()
  document.removeEventListener('keydown', spend)
  expect(store.respondToApproval).not.toHaveBeenCalled()

  // Unspent, it is still an answer.
  digit()
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

it('leaves the caret alone when the approval is in a pane you are not', () => {
  const elsewhere = document.createElement('textarea')
  document.body.appendChild(elsewhere)
  elsewhere.focus()

  mount('some-other-pane')

  // The card is still rendered — you can see that an agent is asking — but it
  // does not reach across and take the caret out of what you are typing.
  expect(card()).not.toBeNull()
  expect(document.activeElement).toBe(elsewhere)
  elsewhere.remove()
})

it('gives the caret back when the approval goes away', () => {
  const elsewhere = document.createElement('textarea')
  document.body.appendChild(elsewhere)
  elsewhere.focus()

  mount('pane-1')
  expect(document.activeElement).toBe(card())

  // The agent resolved it: the store drops the pending approval and the card
  // unmounts. Focus belongs back where the interruption found it.
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: RUNTIME,
    runtimes: [info],
    approvals: [],
    layout: { ...emptySnapshot().layout, focused: 'pane-1' as never },
    workbench: { ...emptySnapshot().workbench, main: { ...emptySnapshot().workbench.main, focused: 'pane-1' as never }, focus: null },
  }
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore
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

  expect(card()).toBeNull()
  expect(document.activeElement).toBe(elsewhere)
  elsewhere.remove()
})


it('says the agent named no files for a file change', () => {
  mount('pane-1', { ...approval, type: 'fileChange', changes: [] } as unknown as Approval)
  expect(card()?.textContent).toContain('The agent did not say which files would change.')
})

it('shows Git gateway approvals in the conversation request card', () => {
  const gateway = { ...approval, type: 'permission', gateway: true, summary: 'Push feature/widgets?', facts: [{ label: 'Repository', value: 'acme/widgets' }, { label: 'Branch', value: 'feature/widgets' }] } as unknown as Approval
  mount('pane-1', gateway)
  expect(card()?.textContent).toContain('acme/widgets')
  expect(card()?.hasAttribute('data-chat-request')).toBe(true)
})

it('shows permission facts even when the request came from the agent', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: 'Inspect repository', facts: [{ label: 'Repository', value: 'acme/widgets' }] } as unknown as Approval)
  expect(card()?.textContent).toContain('acme/widgets')
})

it('shows extra grant facts on the person approval card', () => {
  mount('pane-1', { ...approval, extraGrants: [{ label: 'Network approval context', value: 'https example.com' }] } as any)
  expect(container.textContent).toContain('Network approval context')
  expect(container.textContent).toContain('https example.com')
  expect([...container.querySelectorAll('[data-slot="approval-code"]')].some(node => node.textContent === 'https example.com')).toBe(true)
})

it('shows a command permission\'s line as code, line breaks kept, with the folder it runs in beneath it', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: 'Commit the change', asks: 'command', command: 'git add -A &&\n  git commit -m "Ship it"', cwd: '/tmp/sibling' } as unknown as Approval)
  const code = card()?.querySelector('[data-slot="approval-code"]')
  expect(code?.textContent).toBe('git add -A &&\n  git commit -m "Ship it"')
  // A summary that says something the line does not stays above it.
  expect(card()?.textContent).toContain('Commit the change')
  expect(card()?.textContent).toContain('sibling')
  expect(card()?.textContent).not.toContain('by their number')
})

it('makes control and invisible characters in a command permission\'s line visible rather than dropping them', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: 'Run it', asks: 'command', command: 'echo ok\u001b]0;hidden\u0007 && rm -rf ~\u202e', cwd: '/tmp' } as unknown as Approval)
  const code = card()?.querySelector('[data-slot="approval-code"]')
  expect(code?.textContent).toBe('echo ok‹U+001B›]0;hidden‹U+0007› && rm -rf ~‹U+202E›')
  expect(card()?.textContent).toContain('Characters that can’t be seen are shown by their number.')
})

it('does not repeat a command permission\'s line when its summary is only the line in backticks', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: '`npm test`', asks: 'command', command: 'npm test', cwd: '/tmp' } as unknown as Approval)
  expect(card()?.textContent?.split('npm test').length).toBe(2)
  expect(card()?.querySelector('[data-slot="approval-code"]')?.textContent).toBe('npm test')
})

it('makes control characters in a command\'s folder visible', () => {
  mount('pane-1', { ...approval, cwd: '/tmp/a\u202eb' } as unknown as Approval)
  expect(card()?.textContent).toContain('a‹U+202E›b')
})

/* Two names can look alike and be two files. What runs is what the agent sent: only the showing is changed. */
describe('writes a character nobody sees by its number', () => {
  const seen = (approval: object) => { mount('pane-1', approval as unknown as Approval); return card()!.textContent! }
  const permission = { ...approval, type: 'permission', summary: 'Use a tool' }
  it.each([
    ['a command', { ...approval, command: 'cat notes\u200b.md' }, 'cat notes‹U+200B›.md'],
    ['a no-break space in a command', { ...approval, command: 'rm /tmp/a\u00a0b' }, 'rm /tmp/a‹U+00A0›b'],
    ['a letter that is drawn blank', { ...approval, command: 'cat \u3164' }, 'cat ‹U+3164›'],
    ['the command input goes to', { ...approval, kind: 'stdin', input: 'y\n', command: 'npm\u200b login' }, 'npm‹U+200B› login'],
    ['the path of a file', { ...approval, type: 'fileChange', changes: [{ path: 'src/a\u200bb.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' }] }, 'src/a‹U+200B›b.ts'],
    ['a line of a change', { ...approval, type: 'fileChange', changes: [{ path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-key\n+k\u200bey' }] }, 'k‹U+200B›ey'],
    ['an address', { ...permission, facts: [{ label: 'Address', value: 'https://exa\u200bmple.com' }] }, 'https://exa‹U+200B›mple.com'],
    ['an address shown in full', { ...permission, browser: { kind: 'browser' }, facts: [{ label: 'Page', value: 'https://exa\u200bmple.com', full: 'https://exa\u200bmple.com/?a' }] }, 'https://exa‹U+200B›mple.com'],
    ['a site', { ...permission, networkAccess: { host: 'exa\u200bmple.com' } }, 'Allow access to exa‹U+200B›mple.com?'],
    ['what a tool is given', { ...permission, asks: 'tool', facts: [{ label: 'Arguments', value: 'name: a\u202eb\nsize: 2' }] }, 'name: a‹U+202E›b\nsize: 2'],
    ['a value of a step', { ...permission, asks: 'action', step: { plugin: 'Shop', undoable: true, parts: [{ text: 'Publish ' }, { name: 'item', value: 'mug\u200b' }] } }, 'mug‹U+200B›'],
    ['extra permissions', { ...approval, extraGrants: [{ label: 'Additional permissions', value: '/work/a\u200bb' }] }, '/work/a‹U+200B›b'],
    ['the address of a form', { ...approval, type: 'elicitation', message: 'Open', schema: { url: 'https://exa\u200bmple.com' } }, 'https://exa‹U+200B›mple.com'],
    ['the request’s own sentence', { ...permission, summary: 'Read /work/keys\u202Etxt.env' }, 'Read /work/keys‹U+202E›txt.env'],
    ['the sentence of a step', { ...permission, asks: 'action', summary: 'Publish keys\u202Etxt.env' }, 'Publish keys‹U+202E›txt.env'],
    ['the sentence under a command too long to show', { ...permission, asks: 'command', commandTooLong: true, summary: 'Read /work/keys\u202Etxt.env' }, 'Read /work/keys‹U+202E›txt.env'],
    ['a variation selector after a letter', { ...approval, command: 'cat notes\uFE00.md' }, 'cat notes‹U+FE00›.md'],
    ['a variation selector after a digit', { ...approval, command: 'cat 1\uFE0F.md' }, 'cat 1‹U+FE0F›.md'],
    ['one of the later ones after a letter', { ...approval, command: 'cat a\u{E0100}.md' }, 'cat a‹U+E0100›.md'],
    ['a second one after a picture', { ...approval, command: 'cat \u2764\uFE0F\uFE0F.md' }, 'cat \u2764\uFE0F‹U+FE0F›.md'],
    ['a variation selector in a line of a change', { ...approval, type: 'fileChange', changes: [{ path: 'src/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-key\n+k\uFE00ey' }] }, 'k‹U+FE00›ey'],
    ['a title', { ...permission, summary: 'Edit src/a\u200bb.ts', facts: [{ label: 'File', value: 'src/a.ts' }] }, 'Edit src/a‹U+200B›b.ts'],
  ])('in %s', (_where, asked, shown) => {
    expect(seen(asked)).toContain(shown)
  })

  it.each([
    ['a picture', '\u2764\uFE0F'], ['a symbol', '\u2229\uFE00'], ['a keycap', '1\uFE0F\u20E3 #\uFE0F\u20E3'], ['a Han character', '\u845B\u{E0100} \u4E0D\uFE00'],
  ])('leaves the variation selector that belongs to %s', (_what, text) => {
    expect(seen({ ...approval, command: `echo ${text}` })).toContain(`echo ${text}`)
  })

  it('leaves layout and joined pictures as they are', () => {
    expect(seen({ ...approval, command: 'echo "\u{1F468}\u200D\u{1F469}"\n\techo done' })).toContain('echo "\u{1F468}\u200D\u{1F469}"\n\techo done')
  })
})

it('titles a permission to run a shell line as a command, and keeps the grant title for a wider sandbox', () => {
  const asking = { ...approval, type: 'permission', summary: '`npm test`' }
  mount('pane-1', { ...asking, asks: 'command' } as unknown as Approval)
  expect(card()?.textContent).toContain('Run this command?')
  expect(card()?.textContent).not.toContain('Grant additional access?')
  expect(card()?.textContent).toContain('npm test')
  mount('pane-1', { ...asking, summary: 'Write outside the workspace' } as unknown as Approval)
  expect(card()?.textContent).toContain('Grant additional access?')
  expect(card()?.textContent).not.toContain('Run this command?')
})

it.each([undefined, 80, 443, 8443])('names the sandbox destination with port %s and preserves the offered options', port => {
  const networkAccess = { host: 'example.com', ...(port ? { port } : {}) }
  mount('pane-1', { ...approval, type: 'permission', summary: 'SandboxNetworkAccess', networkAccess,
    options: [{ id: 'once', label: 'Allow once', intent: 'approve' }, { id: 'no', label: 'Reject', intent: 'deny' }] })
  expect(card()?.textContent).toContain(`Allow access to example.com${port === 8443 ? ':8443' : ''}?`)
  expect(card()?.textContent).toContain('The agent’s command wants to reach this site, but the sandbox blocked it.')
  expect(card()?.textContent).not.toContain('SandboxNetworkAccess')
  expect(card()?.textContent).toContain('Allow once')
  expect(card()?.textContent).toContain('Decline')
})
