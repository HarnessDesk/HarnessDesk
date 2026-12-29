import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
const mount = (focusedPane: string, asking: Approval | null = approval, requester?: { name: string; mark?: React.ReactNode; open: () => void }, gatewayOnly = false) => {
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
          <Approvals requester={requester} {...(gatewayOnly ? { placement: 'docked', gatewayOnly: true } : {})} />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return store
}

const card = (): HTMLElement | null =>
  container.querySelector<HTMLElement>('[role="dialog"][tabindex="-1"]')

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
    expect(store.respondToApproval).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    composer.remove()
  }
})

it('holds Escape up for no longer than the sentence, however often it is pressed', () => {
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
    const store = mount('pane-1')
    for (let at = 0; at < 8; at += 1) { press('Escape', card()!); vi.advanceTimersByTime(200) }
    expect(store.respondToApproval).not.toHaveBeenCalled()
    press('Escape', card()!)
    expect(store.respondToApproval).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    composer.remove()
  }
})

it('leaves the keys alone while something covers the card', async () => {
  /* A sidebar floating over a narrow window makes the pane under it inert.
     The keys are the sidebar's then: Escape is how it is put away, and denying
     a command nobody can see with the same press would be the worst answer
     that key could give. A digit typed into its filter is only a digit. */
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

  // Uncovered, the fastest safe answer is one key away again.
  container.removeAttribute('inert')
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'ask-1', { type: 'option', optionId: 'no' })
})

it('leaves an Escape alone that something else has already spent', async () => {
  /* A menu open elsewhere — the sidebar's account menu, beside a pending
     approval in a wide window — takes Escape to close itself and says so. On
     the document, whichever listener came first answered, and the press that
     closed the menu denied the command as well; measured in a real engine. A
     denial cannot be taken back. */
  const store = mount('pane-1')
  await settled()
  // Registered after the card's, as a menu opened later would be.
  const spend = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') event.preventDefault()
  }
  document.addEventListener('keydown', spend)
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  document.removeEventListener('keydown', spend)
  expect(store.respondToApproval).not.toHaveBeenCalled()

  // Unspent, the fastest safe answer is still one key away.
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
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


it('names the runtime when an ordinary conversation asks to write files', () => {
  mount('pane-1', { ...approval, type: 'fileChange', changes: [] } as unknown as Approval)
  expect(card()?.textContent).toContain('The runtime wants to write changes to disk.')
})

it('gateway approvals belong only to the docked conversation card', () => {
  const gateway = { ...approval, type: 'permission', gateway: true, summary: 'Push feature/widgets?', facts: [{ label: 'Repository', value: 'acme/widgets' }, { label: 'Branch', value: 'feature/widgets' }] } as unknown as Approval
  mount('pane-1', gateway)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  mount('pane-1', gateway, undefined, true)
  expect(container.querySelector('[data-slot="approval-card"]')?.textContent).toContain('acme/widgets')
  expect(container.querySelector('[role="dialog"]')).toBeNull()
})

it('fact labels alone never move a permission question into the gateway dock', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: 'Inspect repository', facts: [{ label: 'Repository', value: 'acme/widgets' }] } as unknown as Approval)
  expect(container.querySelector('[role="dialog"]')).not.toBeNull()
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
  expect(card()?.textContent).not.toContain('shown as escapes')
})

it('makes control and invisible characters in a command permission\'s line visible rather than dropping them', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: 'Run it', asks: 'command', command: 'echo ok\u001b]0;hidden\u0007 && rm -rf ~\u202e', cwd: '/tmp' } as unknown as Approval)
  const code = card()?.querySelector('[data-slot="approval-code"]')
  expect(code?.textContent).toBe('echo ok\\u001b]0;hidden\\u0007 && rm -rf ~\\u202e')
  expect(card()?.textContent).toContain('Control and invisible characters are shown as escapes.')
})

it('does not repeat a command permission\'s line when its summary is only the line in backticks', () => {
  mount('pane-1', { ...approval, type: 'permission', summary: '`npm test`', asks: 'command', command: 'npm test', cwd: '/tmp' } as unknown as Approval)
  expect(card()?.textContent?.split('npm test').length).toBe(2)
  expect(card()?.querySelector('[data-slot="approval-code"]')?.textContent).toBe('npm test')
})

it('makes control characters in a command\'s folder visible', () => {
  mount('pane-1', { ...approval, cwd: '/tmp/a\u202eb' } as unknown as Approval)
  expect(card()?.textContent).toContain('a\\u202eb')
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
  expect(card()?.textContent).toContain('Reject')
})
