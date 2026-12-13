import { expect, it } from 'vitest'
import { itemId, type AgentItem } from '@harnessdesk/protocol'

import { findRanges, itemSearchText, itemsMatch, textMatches } from './transcript-find'

const id = itemId('i-1')

it('reads the words an item can show, collapsed or not', () => {
  const command = { id, type: 'command', command: 'pnpm test', cwd: '/repo', origin: 'agent', status: 'completed', actions: [], output: 'zebra passed' } as AgentItem
  const tool = { id, type: 'toolCall', tool: 'search', source: { kind: 'builtin' }, status: 'completed', args: { query: 'giraffe' }, result: [{ type: 'text', text: 'okapi found' }] } as AgentItem
  const reasoning = { id, type: 'reasoning', summary: ['thinking about llamas'], content: ['and alpacas'] } as AgentItem
  expect(itemSearchText(command)).toContain('zebra passed')
  expect(itemSearchText(command)).toContain('pnpm test')
  expect(itemSearchText(tool)).toContain('giraffe')
  expect(itemSearchText(tool)).toContain('okapi found')
  expect(itemSearchText(reasoning)).toContain('alpacas')
})

it('matches without regard to case, and never on an empty query', () => {
  expect(textMatches('Hello World', 'WORLD')).toBe(true)
  expect(textMatches('Hello World', 'xyz')).toBe(false)
  expect(textMatches('Hello World', '')).toBe(false)
})

it('finds every occurrence in the rendered text, in reading order, skipping what is hidden', () => {
  const root = document.createElement('div')
  root.innerHTML = '<p>one Needle and a needle</p><div hidden>needle hidden</div><pre>NEEDLE</pre>'
  const ranges = findRanges(root, 'needle')
  expect(ranges).toHaveLength(3)
  expect(ranges.map(range => range.toString())).toEqual(['Needle', 'needle', 'NEEDLE'])
})

it('reveals folded tool output containing JSON numbers, booleans and null', () => {
  const tool = { id, type: 'toolCall', tool: 'fetch', source: { kind: 'builtin' }, status: 'completed', args: {},
    result: [{ type: 'json', value: { statusCode: 404, success: false, empty: null, nested: [200, true] } }],
  } as AgentItem
  for (const query of ['404', 'false', 'null', '200', 'true']) {
    expect(itemsMatch([tool], query), query).toBe(true)
  }
})

it('maps lowercase expansions back to the original UTF-16 text offsets', () => {
  const root = document.createElement('div')
  root.textContent = 'İ after İ'
  const ranges = findRanges(root, 'İ')
  expect(ranges.map(range => range.toString())).toEqual(['İ', 'İ'])
  expect(ranges.map(range => [range.startOffset, range.endOffset])).toEqual([[0, 1], [8, 9]])
  expect(findRanges(root, 'after').map(range => range.toString())).toEqual(['after'])
  expect(findRanges(root, 'i').map(range => range.toString())).toEqual(['İ', 'İ'])
})

it('keeps source offsets after supplementary characters and contextual lowercase', () => {
  const root = document.createElement('div')
  root.textContent = '😀İ ΟΣ after'
  expect(findRanges(root, 'İ').map(range => range.toString())).toEqual(['İ'])
  expect(findRanges(root, 'ος').map(range => range.toString())).toEqual(['ΟΣ'])
  expect(findRanges(root, 'after').map(range => range.toString())).toEqual(['after'])
})

it('reveals a folded tool row for the keys its arguments and structured result draw, not for item bookkeeping (#2551)', () => {
  const tool = { id, type: 'toolCall', tool: 'fetch', source: { kind: 'builtin' }, status: 'completed',
    args: { endpoint: '/health', options: { retryBudget: 3 } },
    result: [{ type: 'json', value: { statusCode: 404, headers: { contentType: 'text/plain' } } }],
  } as AgentItem
  for (const query of ['endpoint', 'retryBudget', 'statusCode', 'contentType', '"statusCode": 404']) {
    expect(itemsMatch([tool], query), query).toBe(true)
  }
  // The item's own fields stay out: its status, source kind and tool name key.
  for (const query of ['completed', 'builtin', 'source']) expect(itemsMatch([tool], query), query).toBe(false)
})
