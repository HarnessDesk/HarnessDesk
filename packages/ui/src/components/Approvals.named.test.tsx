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

const BROWSER_OPTIONS = [
  { id: 'browser-turn', label: 'Allow for this turn', intent: 'approve', lasts: 'turn' },
  { id: 'browser-conversation', label: 'Allow in this conversation', intent: 'approveAlways' },
  { id: 'browser-refuse', label: "Don't allow", intent: 'deny' },
] as const

it.each([
  ['\x03', '^C'], ['\x04', '^D'], ['\x1b', 'Esc'], ['\r', 'Enter'], ['\n', 'Enter'], ['\t', 'Tab'],
])('names terminal input %j before asking to send it', (input, label) => {
  mount(ask({ type: 'command', kind: 'stdin', command: 'xcrun simctl io booted recordVideo', input, cwd: '/work', actions: [], options: BROWSER_OPTIONS }))
  expect(document.body.textContent).toContain('Send this input to the running command?')
  expect(document.querySelector('[data-slot="approval-code"]')?.textContent).toBe(label)
})

// Blind tests K13 and S22: an access card named neither the page nor the
// file, and a bright one-time Allow outweighed Don't allow.
describe('an access card names what it lets in', () => {
  it('reveals the full page address on demand and hides it again', () => {
    const address = 'https://example.com/settings?key=placeholder#activity'
    mount(ask({
      type: 'permission',
      summary: "Allow Agent A full developer access to this conversation's browser?",
      facts: [{ label: 'Page', value: 'https://example.com/settings', full: address }],
      browser: { kind: 'browser' },
      options: BROWSER_OPTIONS,
    }))
    const toggle = [...document.querySelectorAll('button')].find(button => button.textContent === 'Show the full address')
    expect(document.body.textContent).toContain('https://example.com/settings')
    expect(document.body.innerHTML).not.toContain('key=placeholder')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    act(() => toggle!.click())
    expect(document.body.textContent).toContain(address)
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    act(() => toggle!.click())
    expect(document.body.innerHTML).not.toContain('key=placeholder')
  })

  it('shows the page and the call of a full-access question, with every answer drawn alike', () => {
    mount(ask({
      type: 'permission',
      summary: "Allow Agent A full developer access to this conversation's browser?",
      reason: 'It can read and change every site open in it, including sign-ins.',
      facts: [{ label: 'Page', value: 'http://127.0.0.1:8000/' }, { label: 'Call', value: 'Target.createTarget' }],
      browser: { kind: 'browser' },
      options: BROWSER_OPTIONS,
    }))
    const meta = [...document.querySelectorAll('[data-slot="approval-meta"]')].map(node => node.textContent)
    expect(meta).toEqual(['Pagehttp://127.0.0.1:8000/', 'CallTarget.createTarget'])
    const answers = [...document.querySelectorAll<HTMLButtonElement>('[data-part="decision-actions"] button')]
    expect(answers.map(button => button.getAttribute('aria-label'))).toEqual(['Decline', 'Decline with a reason…', 'Allow in this conversation', 'Allow for this turn'])
    expect(answers.every(button => button.dataset.variant === 'secondary')).toBe(true)
  })

  it('names the file a file request opens', () => {
    mount(ask({
      type: 'permission',
      summary: 'Allow Agent A to open files on this computer?',
      reason: 'It will be able to open and read files in the browser, this one and any other.',
      facts: [{ label: 'File', value: 'dist/index.html' }],
      browser: { kind: 'site', site: 'Files on this computer' },
      options: [...BROWSER_OPTIONS, { id: 'browser-always', label: 'Always allow files on this computer', intent: 'approveAlways', grant: 'permanent' }],
    }))
    expect(document.querySelector('[data-slot="approval-meta"]')?.textContent).toBe('Filedist/index.html')
    expect(document.body.textContent).toContain('Always allow files on this computer')
  })

  it('keeps one filled answer on a command, which has a default', () => {
    mount(ask({ type: 'command', command: 'ls', cwd: '/work', actions: [], options: [
      { id: 'deny', label: 'Cancel', intent: 'deny' },
      { id: 'yes', label: 'Allow', intent: 'approve' },
    ] }))
    const filled = [...document.querySelectorAll('[data-part="decision-actions"] button[data-filled]')]
    expect(filled.map(button => button.getAttribute('aria-label'))).toEqual(['Allow once'])
  })
})

// Blind tests K27 and K28: an edit card's title and body both carried the
// whole path, and an external tool's card read as its wire name alone.
describe('a permission card is titled in words', () => {
  it('names the file relative to the conversation folder in the title, with the whole path on hover', () => {
    mount(ask({
      type: 'permission',
      summary: 'Edit `/work/app/src/scenery/sky.ts`',
      facts: [{ label: 'File', value: '/work/app/src/scenery/sky.ts' }],
      options: [{ id: 'no', label: 'No', intent: 'deny' }, { id: 'yes', label: 'Yes', intent: 'approve' }],
    }), { workspace: { path: '/work/app' } as AppSnapshot['workspace'] })
    expect(document.body.textContent).toContain('Edit `src/scenery/sky.ts`')
    const path = document.querySelector('[data-slot="approval-meta"]')
    expect(path?.textContent).toBe('Filesrc/scenery/sky.ts')
    expect(path?.getAttribute('title')).toBe('/work/app/src/scenery/sky.ts')
    expect.soft(document.body.textContent).toContain('The agent did not send every file change.')
    expect(document.querySelector('button[aria-label="Allow once"]')?.getAttribute('data-variant')).toBe('secondary')
  })

  it('shows a file-reading permission with its usual answer and no missing edit notice', () => {
    mount(ask({
      type: 'permission',
      summary: 'Read /work/app/notes.md',
      facts: [{ label: 'File', value: '/work/app/notes.md' }],
      options: [{ id: 'yes', label: 'Yes', intent: 'approve' }],
    }), { workspace: { path: '/work/app' } as AppSnapshot['workspace'] })
    expect.soft(document.body.textContent).not.toContain('The agent did not send every file change.')
    const yes = document.querySelector('button[aria-label="Allow once"]')
    expect(yes?.querySelector('[data-slot="keycap"]')?.textContent).toBe('2')
  })

  it('reads another server\'s tool as words, with what it was asked to open', () => {
    mount(ask({
      type: 'permission',
      summary: 'page-tools__new_page',
      facts: [{ label: 'Address', value: 'http://127.0.0.1:5173/' }],
      options: [{ id: 'deny', label: 'Deny', intent: 'deny' }, { id: 'allow', label: 'Allow', intent: 'approve' }],
    }))
    expect(document.body.textContent).toContain("Use the page-tools server's New page tool")
    expect(document.body.textContent).not.toContain('page-tools__new_page')
    expect(document.querySelector('[data-slot="approval-meta"]')?.textContent).toBe('Addresshttp://127.0.0.1:5173/')
  })

  it('keeps a tool\'s own sentence above what it was given', () => {
    mount(ask({
      type: 'permission',
      summary: 'Save an issue',
      facts: [{ label: 'Title', value: 'Fix the cart' }],
      options: [{ id: 'deny', label: 'Deny', intent: 'deny' }, { id: 'allow', label: 'Allow', intent: 'approve' }],
    }))
    // The line the card folds to says it as well, out of sight.
    const said = document.querySelector('[data-slot="approval-card"]')?.textContent
    expect(said).toMatch(/Save an issue[^]*TitleFix the cart/)
    expect(said?.split('Save an issue').length).toBe(2)
  })

  it('says how many of a tool\'s inputs are not on the card, opens them, and can still be allowed', () => {
    mount(ask({
      type: 'permission',
      summary: 'tracker__save_issue',
      facts: [{ label: 'Title', value: 'Fix the cart' }, { label: 'Also', value: '3 more inputs are not shown here', full: 'Step 13: a\nStep 14: b\nStep 15: c' }],
      options: [{ id: 'deny', label: 'Deny', intent: 'deny' }, { id: 'allow', label: 'Allow', intent: 'approve' }],
    }))
    expect(document.body.textContent).toContain('3 more inputs are not shown here')
    expect(document.body.textContent).not.toContain('Step 14')
    act(() => document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click())
    expect(document.body.textContent).toContain('Step 14: b')
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Allow once"]')?.disabled).toBe(false)
  })
})

it('names the saved account and offers a one-use grant, a conversation grant and both ways to deny', () => {
  const summary = 'Sign in to staging.acme.dev as jane@acme.dev?'
  mount(ask({
    type: 'permission', summary,
    browser: { kind: 'signIn', site: 'staging.acme.dev', username: 'jane@acme.dev' },
    options: [{ id: 'browser-turn', label: 'Allow once', intent: 'approve', once: true }, { ...BROWSER_OPTIONS[1], label: 'Allow for this conversation' }, { ...BROWSER_OPTIONS[2], label: 'Deny' }],
  }))
  expect(document.body.textContent).toContain(summary)
  expect([...document.querySelectorAll('[data-part="decision-actions"] button')].map(node => node.getAttribute('aria-label')))
    .toEqual(['Decline', 'Decline with a reason…', 'Allow for this conversation', 'Allow once'])
})
