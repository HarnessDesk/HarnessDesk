import { expect, it } from 'vitest'
import { itemId, type AgentItem } from '@harnessdesk/protocol'

import { findRanges, itemSearchText, textMatches } from './transcript-find'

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
