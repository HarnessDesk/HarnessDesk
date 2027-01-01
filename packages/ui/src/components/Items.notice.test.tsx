import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_WORD_NOTICE, APPROVAL_EXPIRED, QUEUED_SEND_UNCONFIRMED, SERVER_PERMISSION_ENDED, itemId, turnId, type AgentItem, type NoticeItem } from '@harnessdesk/protocol'
import { splitTurn } from '../lib/turn-view'
import { emptyNoticePolicy, withSurface } from '../lib/notice-policy'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { ItemView } from './Items'
import { commitPrompt } from '../lib/merge-back'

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
const render = (item: AgentItem, noticePolicy = emptyNoticePolicy()) => {
  const snapshot = { ...emptySnapshot(), noticePolicy }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ItemView item={item} /></StoreProvider>))
}
const brief = {
  id: itemId('brief'), type: 'notice', kind: 'agentBrief',
  text: '## Before you write code\n\n- Read the task.\n- Run the tests.\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))',
} satisfies NoticeItem

it('an Agent brief starts as one folded line and opens as sanitized Markdown', () => {
  render(brief)
  const toggle = container.querySelector<HTMLButtonElement>('button')
  expect(toggle?.textContent).toBe('Agent brief')
  expect(toggle?.getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('Read the task.')
  act(() => toggle!.click())
  expect(toggle?.getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelector('h2')?.textContent).toBe('Before you write code')
  expect([...container.querySelectorAll('li')].map(item => item.textContent)).toEqual(['Read the task.', 'Run the tests.'])
  expect(container.querySelector('script')).toBeNull()
  expect(container.querySelector('a[href^="javascript:"]')).toBeNull()
  act(() => toggle!.click())
  expect(container.querySelector('h2')).toBeNull()
})

it('does not infer an Agent brief from another notice’s brief-like text', () => {
  const { kind: _kind, ...notice } = brief
  render(notice)
  const toggle = container.querySelector<HTMLButtonElement>('button')!
  expect(toggle.textContent).toBe('Recorded note')
  expect(container.textContent).not.toContain('Agent brief')
  act(() => toggle.click())
  expect(container.textContent).toContain(brief.text)
  expect(container.querySelector('h2')).toBeNull()
})


it('folds long neutral recorded notes without guessing their text and preserves sanitized full content', () => {
  const text = 'Recorded setup information. '.repeat(30) + '<script>literal</script>\u001b[31mred\u001b[0m'
  render({ id: itemId('long-note'), type: 'notice', text, count: 2 })
  const toggle = container.querySelector<HTMLButtonElement>('button')!
  expect(toggle.textContent).toContain('Recorded note')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(container.textContent).not.toContain('Recorded setup information.')
  act(() => toggle.click())
  expect(container.textContent).toContain('Recorded setup information. '.repeat(30))
  expect(container.textContent).toContain('<script>literal</script>red')
  expect(container.textContent).not.toContain('\u001b')
  expect(container.querySelector('script')).toBeNull()
  expect(container.textContent).toContain('×2')
})

it('keeps long warnings visibly identified with a complete short summary and explicit full details', () => {
  const summary = 'A runtime setting needs attention.'
  const detail = 'Full diagnostic detail. '.repeat(100)
  render({ id: itemId('long-warning'), type: 'notice', kind: 'conversation:warning', text: `${summary}\n${detail}` })
  expect(container.querySelector('[data-slot="note"][data-tone="warn"]')?.textContent).toContain('Runtime warning')
  expect(container.textContent).toContain(summary)
  expect(container.textContent).not.toContain(detail)
  const toggle = [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Show details')!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle.click())
  expect(container.textContent).toContain(detail)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
})

it('keeps a short warning and a long error fully visible', () => {
  render({ id: itemId('short-warning'), type: 'notice', kind: 'conversation:warning', text: 'The operation needs attention.' })
  expect(container.textContent).toContain('The operation needs attention.')
  expect(container.querySelector('button')).toBeNull()
  const message = 'This command failed and must be repaired. '.repeat(40)
  render({ id: itemId('long-error'), type: 'error', message })
  expect(container.textContent).toContain(message)
  expect(container.querySelector('button')).toBeNull()
})

it('keeps the unconfirmed queued message readable even when that notice kind is off', () => {
  const summary = 'The queued message could not be confirmed. Check the conversation before retrying.'
  const words = 'Keep  these exact words.\nAnd this line.'
  const detail = `${words}\n\nAttachments: sketch.png, requirements.md`
  render({ id: itemId('queued-send'), type: 'notice', kind: QUEUED_SEND_UNCONFIRMED, text: `${summary}\n\n${detail}` },
    withSurface(emptyNoticePolicy(), QUEUED_SEND_UNCONFIRMED, null))
  const warning = container.querySelector('[data-slot="note"][data-tone="warn"]')
  expect(warning?.textContent).toContain(summary)
  const toggle = warning?.querySelector('button')
  expect(toggle?.getAttribute('aria-expanded')).toBe('false')
  act(() => toggle!.click())
  const expanded = document.getElementById(toggle!.getAttribute('aria-controls')!)
  expect(expanded?.textContent).toBe(detail)
  expect(expanded?.classList.contains('whitespace-pre-wrap')).toBe(true)
})

it('shows the fallback model in the conversation until that kind is turned off', () => {
  const kind = 'conversation:model-unavailable'
  const text = 'This conversation last ran on Model A, which the agent no longer offers. It is on Model B now. Choose a model to change it.'
  const item = { id: itemId('unavailable-model'), type: 'notice', kind, text } satisfies NoticeItem
  render(item)
  expect(container.textContent).toContain(text)
  render(item, withSurface(emptyNoticePolicy(), kind, null))
  expect(container.textContent).not.toContain(text)
})

it('does not fold a long normal reply or a person’s brief-like message', () => {
  const text = 'Card #1, Goal and lane are words a person can also write. '.repeat(20)
  render({ id: itemId('person-message'), type: 'userMessage', content: [{ type: 'text', text }] })
  expect(container.textContent).toContain(text)
  expect(container.textContent).not.toContain('Recorded note')
  render({ id: itemId('normal-reply'), type: 'assistantMessage', text })
  expect(container.textContent).toContain(text)
  expect(container.textContent).not.toContain('Recorded note')
})

// The prompt the commit button sends read as the person's own message.
it('says a prompt a button sent as the act, not as the person’s bubble', () => {
  render({ id: itemId('commit-ask'), type: 'userMessage', content: [{ type: 'text', text: commitPrompt('main') }] })
  const marker = container.querySelector<HTMLElement>('[data-app-action]')
  expect(marker?.textContent).toBe('Asked the agent to commit')
  // The words the agent was given stay on hover.
  expect(marker?.title).toBe(commitPrompt('main'))
  expect(container.textContent).not.toContain('Do not push')
})

it('drops a raw PascalCase identifier below its humanized label even in an open tool row', () => {
  render({ id: itemId('tool'), type: 'toolCall', tool: 'InspectWorkspace', args: { detail: 'all' }, source: { kind: 'builtin' }, status: 'inProgress' })
  expect(container.textContent).toContain('Inspect workspace')
  expect(container.textContent).not.toContain('InspectWorkspace')
})

it.each([['completed', 'Accessed example.com'], ['declined', 'Access to example.com denied']] as const)('reads a %s site request as a sentence', (status, title) => {
  render({ id: itemId('site'), type: 'toolCall', tool: 'SandboxNetworkAccess', args: { host: 'example.com' },
    networkAccess: { host: 'example.com' }, source: { kind: 'builtin' }, status })
  expect(container.textContent).toBe(title)
  expect(container.textContent).not.toMatch(/SandboxNetworkAccess|host/)
})

it('keeps the expiry visible outside folded work', () => {
  const { trailing } = splitTurn({ id: turnId('expired'), status: 'completed', items: [
    { id: itemId('site'), type: 'toolCall', tool: 'Access example.com', source: { kind: 'builtin' }, args: null, status: 'failed' },
    { id: itemId('expiry'), type: 'notice', kind: 'conversation:warning', text: APPROVAL_EXPIRED },
  ] })
  expect(trailing).toHaveLength(1)
  render(trailing[0]!)
  expect(container.textContent).toContain('Expired — the agent stopped waiting for an answer.')
})

it('shows the line left by a withdrawn server permission outside folded work', () => {
  const text = 'Server permission was no longer needed.'
  const { trailing } = splitTurn({ id: turnId('closed-server'), status: 'completed', items: [
    { id: itemId('start'), type: 'toolCall', tool: 'server_start', source: { kind: 'builtin' }, args: null, status: 'failed' },
    { id: itemId('withdrawn'), type: 'notice', kind: SERVER_PERMISSION_ENDED, text },
  ] })
  expect(trailing).toHaveLength(1)
  render(trailing[0]!)
  expect(container.textContent).toContain(text)
})

it('shows what the agent’s program says about a turn, whole, in a line outside folded work', () => {
  // Longer than a notice is let run before it is folded away.
  const text = `Model fallback: ${'the request was declined and done again on another model. '.repeat(4)}Nothing else changed.`
  const { trailing } = splitTurn({ id: turnId('declined'), status: 'completed', items: [
    { id: itemId('read'), type: 'toolCall', tool: 'Read', source: { kind: 'builtin' }, args: null, status: 'completed' },
    { id: itemId('word'), type: 'notice', kind: AGENT_WORD_NOTICE, text },
  ] })
  expect(trailing).toHaveLength(1)
  render(trailing[0]!)
  expect(container.textContent).toContain(text)
})

it('draws the lines a sent message quotes as code, and keeps the rest as it was typed', () => {
  const text = 'Please address this note on your changes.\n\n1. web/style.css:55–56\n```diff\n+.new { color: red }\n-.old {}\n```\nNote: **Mix** these.\nNot closed: ```js'
  render({ id: itemId('note'), type: 'userMessage', content: [{ type: 'text', text }] } as AgentItem)
  const code = container.querySelector('[data-slot="code-block-body"]')!
  expect([...code.querySelectorAll('[data-line]')].map(line => [line.getAttribute('data-line'), line.textContent])).toEqual([
    ['add', '+.new { color: red }\n'], ['remove', '-.old {}\n'],
  ])
  const shown = container.textContent!
  expect(shown).not.toContain('```diff')
  expect(shown).toContain('1. web/style.css:55–56')
  expect(shown).toContain('Note: **Mix** these.')
  expect(shown).toContain('Not closed: ```js')
})
