import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { itemId, type AgentItem, type AssistantMessageItem, type NoticeItem, type ToolCallItem, type UserMessageItem } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import noteCss from '../design/patterns/Settings.module.css?raw'
import { ItemView } from './Items'
import itemsCss from './Items.module.css?raw'
import markdownCss from './Markdown.module.css?raw'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const token = 'x'.repeat(600)
const snapshot = emptySnapshot()

const renderItem = (item: AgentItem, open = false) => {
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ItemView item={item} /></StoreProvider>))
  if (open) act(() => container.querySelector<HTMLButtonElement>('button')?.click())
}

describe('long transcript content stays inside the conversation column', () => {
  it('wraps a 600-character user message token', () => {
    const item: UserMessageItem = { id: itemId('long-user'), type: 'userMessage', content: [{ type: 'text', text: token }] }
    renderItem(item)
    expect(container.textContent).toContain(token)
    expect(container.querySelector('[data-slot="bubble-content"]')?.className).toContain('[overflow-wrap:anywhere]')
  })

  it('leaves an address typed as code as it was typed, and opens one written in the sentence', () => {
    const typed = 'Run `curl -sI https://example.com/a?b=1` and read https://example.com/docs.'
    renderItem({ id: itemId('code-address'), type: 'userMessage', content: [{ type: 'text', text: typed }] } as UserMessageItem)
    const body = container.querySelector('[data-slot="bubble-content"]')!
    expect(body.textContent).toContain('`curl -sI https://example.com/a?b=1`')
    expect([...body.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual(['https://example.com/docs'])
  })

  it('wraps a 600-character assistant prose token', () => {
    const item: AssistantMessageItem = { id: itemId('long-answer'), type: 'assistantMessage', text: token }
    renderItem(item)
    expect(container.textContent).toContain(token)
    expect(markdownCss).toMatch(/\.markdown\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  })

  it('wraps the complete 600-character notice token when its details open', () => {
    const item: NoticeItem = { id: itemId('long-notice'), type: 'notice', text: token }
    renderItem(item)
    expect(container.textContent).not.toContain(token)
    act(() => container.querySelector<HTMLButtonElement>('button')!.click())
    expect(container.querySelector('[data-slot="note"]')?.textContent).toBe(token)
    expect(noteCss).toMatch(/\.note\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  })

  it('wraps a 600-character Markdown heading token', () => {
    const item: AssistantMessageItem = { id: itemId('long-heading'), type: 'assistantMessage', text: `# ${token}` }
    renderItem(item)
    expect(container.querySelector('h1')?.textContent).toBe(token)
    expect(markdownCss).toMatch(/\.markdown\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  })

  it('keeps a 600-character tool result inside its code plate', () => {
    const item = {
      id: 'long-tool', type: 'toolCall', tool: 'read', source: { kind: 'builtin' }, status: 'completed',
      args: {}, result: [{ type: 'text', text: token }],
    } as unknown as ToolCallItem
    renderItem(item, true)
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe(token)
    expect(markdownCss).toMatch(/\.markdown pre\s*\{[^}]*overflow-x:\s*auto/s)
    expect(markdownCss).toMatch(/\.markdown pre code\s*\{[^}]*min-width:\s*max-content/s)
  })

  it.each(["rg needle src", "/usr/bin/grep needle README.md", "/bin/zsh -lc 'rg needle src'"])('keeps a search with no matches quiet and folded (%s)', command => {
    renderItem({ id: itemId('empty-search'), type: 'command', command, cwd: '/workspace',
      origin: 'agent', actions: [], status: 'failed', exitCode: 1 })
    const row = container.querySelector('button[aria-expanded]')!
    expect(row.textContent).toContain('No matches')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[title="Failed"]')).toBeNull()
  })

  it.each([['rg needle src', 2], ['pnpm test', 1], ['rg needle src; exit 1', 1]])('keeps actual shell failures visible (%s, exit %s)', (command, exitCode) => {
    renderItem({ id: itemId('shell-failure'), type: 'command', command, cwd: '/workspace',
      origin: 'agent', actions: [], status: 'failed', exitCode })
    expect(container.textContent).toContain('failed')
    expect(container.textContent).not.toContain('No matches')
  })

  it('keeps a structured shell search result quiet and its output folded', () => {
    renderItem({
      id: itemId('shell-search'), type: 'toolCall', tool: 'Bash', source: { kind: 'builtin' }, status: 'failed',
      args: {}, result: [{ type: 'json', value: { commandLine: "rg 'a|b'", exitCode: 1, combinedOutput: '' } }],
    })
    const row = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(row.textContent).toContain('No matches')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    act(() => row.click())
    expect(container.textContent).not.toContain('Exit code 1')
  })

  it('shows five lines of live output and lets the reader open the full log', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `Output line ${i + 1}`)
    const output = `${lines.join('\n')}\n`
    const item = { id: itemId('live-command'), type: 'command', command: 'pnpm test', cwd: '/workspace',
      origin: 'agent', actions: [], status: 'inProgress', output } as const
    renderItem(item)
    const body = () => container.querySelector('[data-slot="code-block-body"]')
    expect(body()?.textContent).toContain(lines.slice(-5).join('\n'))
    expect(body()?.textContent).not.toContain('Output line 15')
    act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect(body()?.textContent).toBe(output)
    act(() => container.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    expect(body()?.textContent).not.toContain('Output line 15')
    renderItem({ ...item, status: 'completed', exitCode: 0 })
    expect(body()).toBeNull()
  })

  it('leads a failed test report with the assertion and keeps the full report', () => {
    const summary = '✖ compares the title\nℹ tests 1\nℹ fail 1'
    const failure = '✖ failing tests:\n\n✖ compares the title\nAssertionError: expected two, received one'
    const item: AgentItem = {
      id: itemId('failed-test'), type: 'command', command: 'node --test', cwd: '/workspace',
      origin: 'agent', actions: [], status: 'failed', exitCode: 1, output: `${summary}\n\n${failure}\n`,
    }
    renderItem(item, true)
    expect(container.querySelector('[data-slot="code-block-body"]')?.textContent).toBe(`${failure}\n\n${summary}`)
  })

  it('keeps code blocks and tables horizontally contained by their own boxes', () => {
    expect(markdownCss).toMatch(/\.markdown pre\s*\{[^}]*overflow-x:\s*auto/s)
    expect(markdownCss).toMatch(/\.markdown pre code\s*\{[^}]*min-width:\s*max-content/s)
    expect(markdownCss).toMatch(/\.tableScroll\s*\{[^}]*overflow-x:\s*auto/s)
    expect(itemsCss).toMatch(/\.wire\s*\{[^}]*overflow-wrap:\s*anywhere/s)
    expect(itemsCss).toMatch(/\.argValue\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  })
})
