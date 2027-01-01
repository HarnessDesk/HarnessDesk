import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionKey, type Approval, type ApprovalOption, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { PaneProvider, StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { BOARD_TOOL_FRAME_OPTIONS } from '../preview/approval-fixture'
import { settled } from '../test/press-layout'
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

const mount = (approval: Approval, runtimeInfo: RuntimeInfo = info, placement: 'conversation' | 'docked' = 'conversation') => {
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    contributions: [boardToolContribution, browserToolContribution],
    activeRuntime: RUNTIME,
    runtimes: [runtimeInfo],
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
          <Approvals placement={placement} />
        </PaneProvider>
      </StoreProvider>,
    )
  })
  return store
}

const geminiInfo = {
  ...info,
  capabilities: { perToolMcpApproval: true },
  presentation: { name: 'Gemini CLI', boardToolApproval: { permanentApprovalSetting: 'security.enablePermanentToolApproval', sessionOptionLabel: 'Allow for this session', onceOptionLabel: 'Allow once' } },
} as unknown as RuntimeInfo

const boardToolContribution = {
  kind: 'tool', namespace: 'harnessdesk', name: 'list_intents',
  description: 'The shared board for this workspace: every intent (piece of work), its state — open, claimed, blocked, done — who holds it, the files it owns, and what depends on what.',
  id: 'team/list_intents', owner: 'team', revision: 1, scope: 'session', inputSchema: {},
} as unknown as AppSnapshot['contributions'][number]

const browserToolContribution = {
  kind: 'tool', namespace: 'browser', name: 'browser_open', title: 'Open a page',
  description: 'Open a URL in the Browser pane and return a screenshot.',
  id: 'browser/browser_open', owner: 'browser', revision: 1, scope: 'session', inputSchema: {},
} as unknown as AppSnapshot['contributions'][number]

const boardApproval = (summary: string, options: readonly ApprovalOption[]): Extract<Approval, { type: 'permission' }> => ({
  id: 'approval-board-tool' as never,
  sessionId: SESSION as never,
  requestedAt: Date.now(),
  type: 'permission',
  summary,
  options,
})

// The choices Gemini 0.62 really sends for an MCP tool (one fixture, shared with the preview and the catalogue).
const SESSION_SET = BOARD_TOOL_FRAME_OPTIONS.session as unknown as readonly ApprovalOption[]
const PERMANENT_SET = BOARD_TOOL_FRAME_OPTIONS.permanent as unknown as readonly ApprovalOption[]
const NO_GRANT_SET = BOARD_TOOL_FRAME_OPTIONS.none as unknown as readonly ApprovalOption[]
const BOARD_TITLE = 'list_intents (harnessdesk MCP Server)'
const GUIDANCE = "To always allow, turn on permanent tool approval in Gemini CLI's settings."

/** The card's own: the one line it folds to, with its Review, is in the page and out of sight. */
const buttonsOf = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-slot="approval-card"] button'))
const labelsOf = () => buttonsOf().map((button) => button.textContent?.trim().replace(/\d+$/, ''))
const noteOf = () => Array.from(container.querySelectorAll('[data-slot="approval-reason"]')).at(-1)

it("says what the agent wants to do with the board in plain words, with Allow once primary and every other answer grey", () => {
  mount(boardApproval(BOARD_TITLE, SESSION_SET), geminiInfo)

  expect(container.textContent).toContain("Gemini CLI wants to use HarnessDesk's board to list the board's work items. HarnessDesk can't confirm which server is asking.")
  expect(container.textContent).not.toContain('list_intents')
  expect(container.textContent).not.toContain('you can choose')
  // The card draws refusal first and the plain yes last.
  expect(labelsOf()).toEqual(['Decline', 'Decline with a reason…', 'Allow all server tools for this session', 'Allow for this session', 'Allow once'])
  expect(buttonsOf().map((button) => button.getAttribute('data-variant'))).toEqual(['secondary', 'secondary', 'secondary', 'secondary', 'default'])
  const tool = buttonsOf().find((button) => button.textContent?.includes('Allow for this session'))
  expect(tool?.title).toBe('Allows this tool for the rest of this session.')
  expect(buttonsOf().filter((button) => button === document.activeElement)).toHaveLength(0)
})

it('gives only the plain Allow action primary weight and numbers the answers for this once in the order drawn (#2388)', () => {
  const request = {
    id: 'command-approval',
    sessionId: SESSION,
    requestedAt: Date.now(),
    type: 'command',
    command: 'ls -la',
    cwd: '/work/storefront',
    options: [
      { id: 'allow', label: 'Allow', intent: 'approve' },
      { id: 'session', label: 'Allow for this session', intent: 'approveAlways' },
      { id: 'deny', label: 'Deny', intent: 'deny' },
    ],
  } as unknown as Approval
  mount(request)

  expect(labelsOf()).toEqual(['Decline', 'Decline with a reason…', 'Allow for this session', 'Allow once'])
  expect(buttonsOf().map((button) => button.getAttribute('data-variant'))).toEqual([
    'secondary', 'secondary', 'secondary', 'default',
  ])
  // Neither the reason action nor the answer that lasts has a number key.
  expect(buttonsOf().map((button) => button.querySelector('[data-slot="keycap"]')?.textContent)).toEqual([
    '1', undefined, undefined, '2',
  ])
  expect(buttonsOf().every((button) => (button.querySelector('[data-slot="keycap"]')?.getAttribute('aria-hidden') ?? 'true') === 'true')).toBe(true)
})

it('shows complete permission details for every file and keeps the command verbatim', () => {
  const files = ['rename-plan-old.md', 'rename-plan-approved.md'].map(file => `/sample/work/long-checkout-name/reviews/${file}`)
  mount({ ...boardApproval('Move files', SESSION_SET), facts: [
    ...files.map((value, index) => ({ label: `File ${index + 1}`, value })),
    { label: 'Command', value: 'git status' },
  ] })
  const rows = [...container.querySelectorAll('[data-slot="approval-meta"][data-wrap]')]
  expect(rows.map(row => row.getAttribute('title'))).toEqual(files)
  expect(rows.map(row => row.lastElementChild?.textContent)).toEqual(files)
  expect(container.querySelector('[data-slot="approval-code"]')?.textContent).toBe('git status')
})

it('opens a command too long to show at once', () => {
  mount({ ...boardApproval('Edit src/a.ts', SESSION_SET), facts: [
    { label: 'File', value: '/sample/work/src/a.ts' },
    { label: 'Command', value: 'node tool.js \u2026', full: 'node tool.js --to the-end' },
  ] })
  const toggle = [...container.querySelectorAll('button')].find(button => button.textContent === 'Show the full value')!
  act(() => toggle.click())
  expect(container.querySelector('[data-slot="approval-code"]')?.textContent).toBe('node tool.js --to the-end')
})

it('keeps a server-wide grant under its own explicit label, so it never reads like the one-tool grant', () => {
  mount(boardApproval(BOARD_TITLE, SESSION_SET), geminiInfo)
  const labels = labelsOf()
  expect(labels).toContain('Allow all server tools for this session')
  expect(labels.filter((label) => label === 'Allow for this session')).toHaveLength(1)
  expect(buttonsOf().find((button) => button.textContent?.includes('Allow all server tools'))?.title).toBe('Allows every tool from this server for this session.')
})

it('says how to turn on a lasting grant when every grant on offer ends with the session, with the key only in a title', () => {
  mount(boardApproval(BOARD_TITLE, SESSION_SET), geminiInfo)
  expect(noteOf()?.textContent).toContain(GUIDANCE)
  expect(noteOf()?.getAttribute('title')).toBe('security.enablePermanentToolApproval')
  expect(container.textContent).not.toContain('security.enablePermanentToolApproval')
})

it('does not say that when the agent offers a grant that outlives the session, and keeps that grant grey and labelled as the agent has it', () => {
  mount(boardApproval(BOARD_TITLE, PERMANENT_SET), geminiInfo)
  expect(container.textContent).not.toContain('To always allow')
  expect(labelsOf()).toEqual(['Decline', 'Decline with a reason…', 'Allow all server tools for this session', 'Allow for this session', 'Allow tool for all future sessions', 'Allow once'])
  expect(buttonsOf().map((button) => button.getAttribute('data-variant'))).toEqual(['secondary', 'secondary', 'secondary', 'secondary', 'secondary', 'default'])
  expect(buttonsOf().find((button) => button.textContent?.includes('future sessions'))?.title).toBe('Saves approval for this tool in future sessions.')
})

it('with no grant on offer, shows only Allow once and the two ways to refuse, and says how to turn one on', () => {
  mount(boardApproval(BOARD_TITLE, NO_GRANT_SET), geminiInfo)
  expect(labelsOf()).toEqual(['Decline', 'Decline with a reason…', 'Allow once'])
  expect(noteOf()?.textContent).toContain(GUIDANCE)
})

it('never relabels when the agent offers two tool-scoped session grants: the names would collide', () => {
  const twin = { ...SESSION_SET[1]!, id: 'proceed_always_tool_2' }
  mount(boardApproval(BOARD_TITLE, [SESSION_SET[1]!, twin, SESSION_SET[2]!, SESSION_SET[3]!]), geminiInfo)
  expect(labelsOf().filter((label) => label === 'Allow for this session')).toHaveLength(0)
  expect(labelsOf().filter((label) => label === 'Allow tool for this session')).toHaveLength(2)
})

it('uses the plain approval label even when the runtime does not ask per tool', () => {
  mount(boardApproval(BOARD_TITLE, SESSION_SET), info)
  expect(container.textContent).not.toContain('wants to use HarnessDesk')
  expect(labelsOf()).toContain('Allow once')
})

it.each([
  'edit_file (harnessdesk MCP Server)',
  'list_intents (other MCP Server)',
  'list_intents (harnessdesk mcp server)',
])('does not explain a title that is not an exact desk board tool title: %s', (summary) => {
  mount(boardApproval(summary, SESSION_SET), geminiInfo)
  expect(container.textContent).not.toContain('wants to use HarnessDesk')
})

it.each([
  ['mcp__harnessdesk__git_log', "Use the harnessdesk server's Git log tool"],
  // A tool whose own title is known reads the way its transcript row does, in every spelling agents send.
  ['harnessdesk__browser_open', 'Use the harnessdesk server to open a page'],
  ['mcp__harnessdesk__browser_open', 'Use the harnessdesk server to open a page'],
  // A single underscore cannot tell a server's name from its tool's: a server named `harnessdesk_git` is not the desk.
  ['harnessdesk_browser_open', 'harnessdesk_browser_open'],
  ['harnessdesk_git_log', 'harnessdesk_git_log'],
  ['harnessdesk__not_a_desk_tool', 'harnessdesk__not_a_desk_tool'],
  ['find_files (harnessdesk MCP Server)', "Use the harnessdesk server's Find files tool"],
  // Another server's tool is worded too, under its own server's name (blind test K28).
  ['mcp__other__git_log', "Use the other server's Git log tool"],
  ['mcp__harnessdesk__edit_file', 'mcp__harnessdesk__edit_file'],
])('words a tool the agent names by its wire name, and leaves an unknown desk name as sent: %s', (summary, shown) => {
  mount(boardApproval(summary, SESSION_SET), info)
  expect(container.textContent).toContain(shown)
  if (shown !== summary) expect(container.textContent).not.toContain(summary)
})

it('allows selecting multiple options and toggling selections when multiSelect is true (#380)', () => {
  const approval: Approval = {
    id: 'user-input-1',
    sessionId: SESSION,
    requestedAt: Date.now(),
    type: 'userInput',
    tool: 'ask_user',
    questions: [
      {
        id: 'q1',
        question: 'Which packages should `install()` use?',
        multiSelect: true,
        options: [
          { id: 'pkg1', label: 'Package 1' },
          { id: 'pkg2', label: 'Package 2' },
        ],
      },
    ],
  } as unknown as Approval

  const store = mount(approval)

  const buttons = container.querySelectorAll<HTMLButtonElement>('button')
  const opt1 = Array.from(buttons).find((b) => b.textContent?.includes('Package 1'))
  const opt2 = Array.from(buttons).find((b) => b.textContent?.includes('Package 2'))
  const submit = Array.from(buttons).find((b) => b.textContent?.includes('Send'))

  expect(opt1).toBeDefined()
  expect(opt2).toBeDefined()
  expect(submit).toBeDefined()

  const question = container.querySelector('[data-slot="approval-question"]')!
  expect.soft(question.querySelector('code')?.textContent).toBe('install()')
  expect.soft(container.querySelector('[data-part="decision"] > span')).toBeNull()
  expect.soft(opt1!.textContent).toContain('1. Package 1')
  expect.soft(opt2!.textContent).toContain('2. Package 2')
  expect.soft(submit!.disabled).toBe(true)
  act(() => submit!.click())
  expect.soft(store.respondToApproval).not.toHaveBeenCalled()

  // Select pkg1
  act(() => {
    opt1!.click()
  })
  expect(opt1!.hasAttribute('data-selected')).toBe(true)
  expect.soft(opt1!.getAttribute('aria-pressed')).toBe('true')
  expect.soft(opt1!.querySelector('svg')).not.toBeNull()
  expect.soft(submit!.disabled).toBe(false)
  expect(opt2!.hasAttribute('data-selected')).toBe(false)

  // Select pkg2 (both should be selected now)
  act(() => {
    opt2!.click()
  })
  expect(opt1!.hasAttribute('data-selected')).toBe(true)
  expect(opt2!.hasAttribute('data-selected')).toBe(true)

  // Click pkg1 again to deselect it
  act(() => {
    opt1!.click()
  })
  expect(opt1!.hasAttribute('data-selected')).toBe(false)
  expect(opt2!.hasAttribute('data-selected')).toBe(true)

  // Submit and verify answers
  act(() => {
    submit!.click()
  })
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-1', {
    type: 'answers',
    answers: { q1: ['pkg2'] },
  })
})

it('selects only one option at a time when multiSelect is false', () => {
  const approval: Approval = {
    id: 'user-input-2',
    sessionId: SESSION,
    requestedAt: Date.now(),
    type: 'userInput',
    tool: 'ask_user',
    questions: [
      {
        id: 'q1',
        question: 'Which environment?',
        multiSelect: false,
        options: [
          { id: 'dev', label: 'Development' },
          { id: 'prod', label: 'Production' },
        ],
      },
    ],
  } as unknown as Approval

  const store = mount(approval)

  const buttons = container.querySelectorAll<HTMLButtonElement>('button')
  const dev = Array.from(buttons).find((b) => b.textContent?.includes('Development'))
  const prod = Array.from(buttons).find((b) => b.textContent?.includes('Production'))
  const submit = Array.from(buttons).find((b) => b.textContent?.includes('Send'))

  // Select dev
  act(() => {
    dev!.click()
  })
  expect(dev!.hasAttribute('data-selected')).toBe(true)
  expect(prod!.hasAttribute('data-selected')).toBe(false)

  // Select prod
  act(() => {
    prod!.click()
  })
  expect(dev!.hasAttribute('data-selected')).toBe(false)
  expect(prod!.hasAttribute('data-selected')).toBe(true)

  // Submit and verify answers
  act(() => {
    submit!.click()
  })
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-2', {
    type: 'answers',
    answers: { q1: ['prod'] },
  })
})

const typedQuestion = (multiSelect: boolean): Approval => ({
  id: 'user-input-typed',
  sessionId: SESSION,
  requestedAt: Date.now(),
  type: 'userInput',
  tool: 'question',
  questions: [
    {
      id: 'env',
      question: 'Which environment?',
      multiSelect,
      text: true,
      options: [
        { id: 'dev', label: 'Development' },
        { id: 'prod', label: 'Production' },
      ],
    },
    { id: 'name', question: 'What should the branch be called?', multiSelect: false, text: true, options: [] },
    { id: 'plain', question: 'Proceed?', multiSelect: false, options: [{ id: 'yes', label: 'Yes' }] },
  ],
}) as unknown as Approval

const fields = () => Array.from(container.querySelectorAll<HTMLInputElement>('[data-slot="approval-typed-answer"]'))
const button = (label: string) => buttonsOf().find((candidate) => candidate.textContent?.includes(label))!
const typeInto = (field: HTMLInputElement, value: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('offers a field for a typed answer only where the agent takes one, worded for whether there are choices', () => {
  mount(typedQuestion(false))
  expect(fields().map((field) => [field.getAttribute('aria-label'), field.placeholder])).toEqual([
    ['Which environment? — your own answer', 'Type your own answer'],
    ['What should the branch be called? — your answer', 'Type your answer'],
  ])
})

it('for one answer, typing clears the choice and choosing clears the typing; Send carries what is left', () => {
  const store = mount(typedQuestion(false))
  act(() => button('Production').click())
  expect(button('Production').hasAttribute('data-selected')).toBe(true)

  typeInto(fields()[0]!, 'A fresh sandbox')
  expect(button('Production').hasAttribute('data-selected')).toBe(false)
  expect(fields()[0]!.value).toBe('A fresh sandbox')

  act(() => button('Development').click())
  expect(fields()[0]!.value).toBe('')

  typeInto(fields()[0]!, 'Staging, then production')
  typeInto(fields()[1]!, '  jane/typed-answers ')
  act(() => button('Yes').click())
  act(() => button('Send').click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-typed', {
    type: 'answers',
    answers: { plain: ['yes'] },
    text: { env: 'Staging, then production', name: 'jane/typed-answers' },
  })
})

it('for several answers, the typed one is kept beside the chosen ones', () => {
  const store = mount(typedQuestion(true))
  act(() => button('Development').click())
  typeInto(fields()[0]!, 'Preview')
  act(() => button('Production').click())
  expect(button('Development').hasAttribute('data-selected')).toBe(true)
  expect(fields()[0]!.value).toBe('Preview')
  act(() => button('Send').click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-typed', {
    type: 'answers',
    answers: { env: ['dev', 'prod'] },
    text: { env: 'Preview' },
  })
})

it('leaves out a blank typed answer, so Send without typing is what it always was', () => {
  const store = mount(typedQuestion(false))
  act(() => button('Development').click())
  typeInto(fields()[1]!, '   ')
  act(() => button('Send').click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-typed', { type: 'answers', answers: { env: ['dev'] } })
  expect(store.respondToApproval.mock.calls[0]![2]).not.toHaveProperty('text')
})

it('a digit, or Enter on a card of several questions, typed into the field is part of the answer, never a shortcut', async () => {
  const store = mount(typedQuestion(false))
  const field = fields()[1]!
  act(() => field.focus())
  for (const key of ['1', '2', 'Enter']) {
    const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => {
      field.dispatchEvent(press)
    })
    expect(press.defaultPrevented).toBe(false)
  }
  expect(store.respondToApproval).not.toHaveBeenCalled()
  // Nor outside it: Send and Cancel are not a yes and a no.
  act(() => field.blur())
  await settled(1_100)
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
  })
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

const oneTyped = (): Approval => {
  const asked = typedQuestion(false) as Extract<Approval, { type: 'userInput' }>
  return { ...asked, questions: [asked.questions[1]!] } as Approval
}
const press = (target: EventTarget, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => { target.dispatchEvent(event) })
  return event
}

it('Enter in the field sends a card of one question, once something is typed', () => {
  const store = mount(oneTyped())
  const field = fields()[0]!
  act(() => field.focus())
  expect(press(field, 'Enter').defaultPrevented).toBe(false)
  expect(store.respondToApproval).not.toHaveBeenCalled()
  typeInto(field, ' jane/typed ')
  expect(press(field, 'Enter').defaultPrevented).toBe(true)
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-typed', {
    type: 'answers', answers: {}, text: { name: 'jane/typed' },
  })
})

describe('several questions on one card', () => {
  const progress = () => container.querySelector('[data-slot="approval-progress"]')?.textContent
  const seen: string[] = []
  beforeEach(() => {
    seen.length = 0
    Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.querySelector('[data-slot="approval-question"]')?.textContent ?? '?') }
  })
  afterEach(() => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })
  const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(() => resolve(undefined))) })

  it('says beside Send how many are answered, and can be sent with some left open', async () => {
    const store = mount(typedQuestion(false))
    expect(progress()).toBe('0 of 3 answered')
    expect(button('Send').disabled).toBe(true)
    act(() => button('Production').click())
    expect(progress()).toBe('1 of 3 answered')
    typeInto(fields()[1]!, 'jane/cart')
    expect(progress()).toBe('2 of 3 answered')
    typeInto(fields()[1]!, '  ')
    expect(progress()).toBe('1 of 3 answered')
    expect(button('Send').disabled).toBe(false)
    // It stands in the row of answers, not in what is asked.
    expect(container.querySelector('[data-part="decision-actions"] [data-slot="approval-progress"]')).not.toBeNull()
    act(() => button('Send').click())
    expect(store.respondToApproval).toHaveBeenCalledWith(KEY, 'user-input-typed', { type: 'answers', answers: { env: ['prod'] } })
  })

  it('brings the next open one into view once one is answered, and not when an answer is changed', async () => {
    mount(typedQuestion(false))
    act(() => button('Production').click())
    await frame()
    expect(seen).toEqual(['What should the branch be called?'])
    act(() => button('Development').click())
    await frame()
    expect(seen).toHaveLength(1)
    // From the last one back to the first still open.
    act(() => button('Yes').click())
    await frame()
    expect(seen).toEqual(['What should the branch be called?', 'What should the branch be called?'])
    typeInto(fields()[1]!, 'jane/cart')
    press(fields()[1]!, 'Enter')
    await frame()
    expect(seen).toHaveLength(2)
  })

  it('says nothing of the kind on a card with one question', () => {
    mount(oneTyped())
    expect(progress()).toBeUndefined()
  })
})

/* Enter takes the candidate an input method offers. Some send it with `isComposing`, some with key code 229 alone. */
it.each([['isComposing', { isComposing: true }], ['key code 229', { keyCode: 229 }]] as const)('takes no key of an input method for an answer (%s)', async (_what, how) => {
  const store = mount(oneTyped())
  await settled()
  const field = fields()[0]!
  act(() => field.focus())
  typeInto(field, 'ごみ')
  for (const key of ['Enter', 'Escape']) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...how })
    act(() => { field.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(field)
  }
  // Nor on the button that sends it.
  const send = button('Send')
  act(() => send.focus())
  for (const key of ['Enter', ' ']) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...how })
    act(() => { send.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  expect(store.respondToApproval).not.toHaveBeenCalled()
  expect(press(field, 'Enter').defaultPrevented).toBe(true)
  expect(store.respondToApproval).toHaveBeenCalledOnce()
})

it.each([['conversation', 'jane/typed'], ['conversation', ''], ['docked', 'jane/typed'], ['docked', '']] as const)('Escape in the field leaves it for the card and answers nothing (%s, "%s")', async (placement, words) => {
  const store = mount(oneTyped(), info, placement)
  await settled()
  const field = fields()[0]!
  act(() => field.focus())
  if (words) typeInto(field, words)
  expect(press(field, 'Escape').defaultPrevented).toBe(true)
  const card = document.querySelector<HTMLElement>('[data-slot="approval-card"]')!
  expect(document.activeElement).toBe(card)
  expect(field.value).toBe(words)
  await settled()
  press(card, 'Escape')
  expect(store.respondToApproval).not.toHaveBeenCalled()
})

it.each(['Yes', 'Allow', 'Approve', 'Accept'])('calls the plain one-time %s “Allow once”', label => {
  mount({
    ...boardApproval('Run the build', [
      { id: 'yes', label, intent: 'approve' },
      { id: 'session', label: 'Yes, allow all edits during this session', intent: 'approveAlways' },
      { id: 'no', label: 'Deny', intent: 'deny' },
    ]),
  }, info, 'docked')
  expect(labelsOf()).toEqual(['Decline', 'Decline with a reason…', 'Yes, allow all edits during this session', 'Allow once'])
})

it('keeps the words of a specific one-time yes and of a generic lasting grant', () => {
  mount(boardApproval('Run the build', [
    { id: 'once', label: 'Run it', intent: 'approve' },
    { id: 'turn', label: 'Approve', intent: 'approve', lasts: 'turn' },
  ]))
  expect(labelsOf()).toEqual(['Run it', 'Approve'])
})

it('keeps Send disabled for a blank form and offers a separate Decline', () => {
  const approval = typedQuestion(false)
  if (approval.type !== 'userInput') throw new Error('Expected a question fixture')
  const store = mount({ ...approval, canDecline: true })
  expect(button('Send').disabled).toBe(true)
  typeInto(fields()[1]!, '   ')
  expect(button('Send').disabled).toBe(true)
  act(() => button('Decline').click())
  expect(store.respondToApproval).toHaveBeenCalledWith(KEY, approval.id, { type: 'answers', answers: {} })
})
