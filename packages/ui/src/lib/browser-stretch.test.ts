import { describe, expect, test } from 'vitest'

import type { AgentItem } from '@harnessdesk/protocol'

import { browserDoing, isBrowserCall, readBrowserStretch, stepCount } from './browser-stretch'
import { groupItems } from './group-items'

/**
 * A stretch of browser work, read off its calls: the card says the page, the
 * latest picture, how many steps, and once it is over a short headline.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const call = (id: string, tool: string, args: Record<string, unknown> = {}, status = 'completed', result?: unknown[]): AgentItem =>
  ({ id, type: 'toolCall', tool, source: { kind: 'mcp', server: 'harnessdesk' }, args, status, ...(result ? { result } : {}) }) as unknown as AgentItem

const prose = (id: string): AgentItem => ({ id, type: 'assistantMessage', text: 'Done.' }) as unknown as AgentItem
const command = (id: string): AgentItem =>
  ({ id, type: 'command', command: 'ls', cwd: '/', origin: 'agent', actions: [], status: 'completed' }) as unknown as AgentItem
const thought = (id: string): AgentItem => ({ id, type: 'reasoning', summary: [], content: [] }) as unknown as AgentItem

const look = (title: string, url: string, picture = PNG) => [
  { type: 'text', text: `Opened — ${title} — ${url}` },
  { type: 'image', url: picture, mimeType: 'image/png' },
]

describe('readBrowserStretch', () => {
  test('a finished stretch reads as the page it opened and its steps', () => {
    const stretch = readBrowserStretch([
      call('1', 'mcp__harnessdesk__browser_open', { url: 'http://localhost:5173/' }, 'completed', look('Snake', 'http://localhost:5173/')),
      call('2', 'browser_click', { ref: 'e3' }),
      call('3', 'browser_screenshot', {}, 'completed', [{ type: 'text', text: 'Snake — http://localhost:5173/play' }, { type: 'image', url: PNG }]),
    ])
    expect(stretch).toMatchObject({ steps: 3, running: false, title: 'Snake', host: 'localhost:5173', doing: null, headline: 'Opened localhost:5173', failed: 0 })
    expect(stretch.picture).toBe(PNG)
    expect(stepCount(stretch.steps)).toBe('3 steps')
    expect(stepCount(1)).toBe('1 step')
  })

  test('while a step runs, the card says what it is doing', () => {
    const stretch = readBrowserStretch([
      call('1', 'browser_screenshot', {}, 'completed', look('Example', 'https://example.com/')),
      call('2', 'browser_type', { text: 'hello' }, 'inProgress'),
    ])
    expect(stretch.running).toBe(true)
    expect(stretch.doing).toBe('Typing')
    expect(stretch.headline).toBe('Used example.com')
    expect(browserDoing(call('3', 'browser_page', { action: 'reload' }) as never)).toBe('Reloading')
    expect(browserDoing(call('5', 'mcp__harnessdesk__browser_steps') as never)).toBe('Running browser steps')
    expect(browserDoing(call('4', 'browser_handoff', { reason: 'Sign in' }) as never)).toBe('Waiting for you')
  })

  test('only a picture the result carried inline is drawn; a link is never fetched', () => {
    const stretch = readBrowserStretch([
      call('1', 'browser_screenshot', {}, 'completed', look('Example', 'https://example.com/', 'https://example.com/shot.png')),
    ])
    expect(stretch.picture).toBeNull()
  })

  test('failed and declined steps are counted apart, and a stretch with no page says the browser', () => {
    const stretch = readBrowserStretch([call('1', 'browser_click', {}, 'failed'), call('2', 'browser_key', {}, 'declined')])
    expect(stretch).toMatchObject({ failed: 1, declined: 1 })
    expect(stretch.headline).toBe('Used the browser')
  })

  test('a file names no host', () => {
    const stretch = readBrowserStretch([call('1', 'browser_open', { url: 'file:///tmp/report.html' })])
    expect(stretch.headline).toBe('Opened a file')
  })

  test('a browser tool is one by its bare name, under any agent', () => {
    expect(isBrowserCall(call('1', 'mcp__harnessdesk__browser_click'))).toBe(true)
    expect(isBrowserCall(call('2', 'browser_open'))).toBe(true)
    expect(isBrowserCall(call('3', 'read_file'))).toBe(false)
    expect(isBrowserCall(command('4'))).toBe(false)
  })
})

describe('groupItems, for browser work', () => {
  test('consecutive browser calls fold into one card, placed where the first was made', () => {
    const nodes = groupItems([
      prose('a'),
      call('1', 'browser_open', { url: 'https://example.com/' }),
      call('2', 'browser_click'),
      thought('r'),
      call('3', 'browser_screenshot'),
      prose('b'),
    ])
    expect(nodes.map((node) => node.kind)).toEqual(['item', 'browser', 'item'])
    const card = nodes[1]
    expect(card?.kind === 'browser' && card.id).toBe('browser-1')
    expect(card?.kind === 'browser' && card.items.map((item) => String(item.id))).toEqual(['1', '2', 'r', '3'])
  })

  test('anything else between browser calls starts a new card', () => {
    const nodes = groupItems([call('1', 'browser_open'), command('c'), call('2', 'browser_click')])
    expect(nodes.map((node) => node.kind)).toEqual(['browser', 'item', 'browser'])
  })

  test('a card is running while any of its calls is', () => {
    const nodes = groupItems([call('1', 'browser_open'), call('2', 'browser_click', {}, 'inProgress')])
    expect(nodes[0]?.kind === 'browser' && nodes[0].running).toBe(true)
  })
})

describe('isBrowserCall', () => {
  const tool = (name: string, source: unknown): AgentItem =>
    ({ id: name, type: 'toolCall', tool: name, source, args: {}, status: 'completed' }) as unknown as AgentItem

  test("the desk's own browser tools, however an agent spells them", () => {
    expect(isBrowserCall(tool('browser_click', { kind: 'mcp', server: 'harnessdesk' }))).toBe(true)
    expect(isBrowserCall(tool('browser_click', { kind: 'dynamic', namespace: 'hd_browser' }))).toBe(true)
    expect(isBrowserCall(tool('mcp__harnessdesk__browser_click', { kind: 'builtin' }))).toBe(true)
    expect(isBrowserCall(tool('browser_click', { kind: 'builtin' }))).toBe(true)
  })

  test("another server's browser tools stay ordinary rows", () => {
    expect(isBrowserCall(tool('mcp__playwright__browser_click', { kind: 'builtin' }))).toBe(false)
    expect(isBrowserCall(tool('browser_click (playwright MCP Server)', { kind: 'builtin' }))).toBe(false)
    expect(isBrowserCall(tool('browser_click', { kind: 'mcp', server: 'playwright' }))).toBe(false)
    expect(isBrowserCall(tool('browser_click', { kind: 'dynamic', namespace: 'hd_acme' }))).toBe(false)
    expect(isBrowserCall(tool('mcp__playwright__browser_click', { kind: 'mcp', server: 'harnessdesk' }))).toBe(false)
  })

  test('a run of another server\'s browser calls is not folded into a browser card', () => {
    const items = [
      tool('mcp__playwright__browser_navigate', { kind: 'builtin' }),
      tool('mcp__playwright__browser_click', { kind: 'builtin' }),
    ]
    const folded = (list: AgentItem[]) => JSON.stringify(groupItems(list)).includes('"kind":"browser"')
    expect(folded(items)).toBe(false)
    expect(folded([
      tool('mcp__harnessdesk__browser_navigate', { kind: 'builtin' }),
      tool('mcp__harnessdesk__browser_click', { kind: 'builtin' }),
    ])).toBe(true)
  })
})
