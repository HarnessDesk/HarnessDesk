import { afterEach, expect, it } from 'vitest'
import { itemId, turnId, type AgentItem, type Turn } from '@harnessdesk/protocol'

import { emptySnapshot } from '../state/store'
import * as words from './turn-words'

const turn = (...items: object[]): Turn => ({ id: turnId('t'), status: 'completed', items: items.map((item, index) => ({ id: itemId(`i-${index}`), ...item }) as unknown as AgentItem) })
const facts = (more: object = {}): words.TurnFacts =>
  ({ desk: { ...emptySnapshot(), ...more }, session: { id: 's', runtime: 'codex', cwd: '/repo', turns: [] }, chat: null, leadSent: new Set(), canChooseModel: false }) as unknown as words.TurnFacts
const here = facts()
const countInTurn = (one: Turn, query: string) => words.countInTurn(one, query, here)
const spokenTurn = (one: Turn) => words.spokenTurn(one, here)
const said = (text: string) => ({ type: 'assistantMessage', text })
afterEach(words.forgetTurnWords)

it('counts the words of an answer, not its markup', () => {
  const answer = turn(said('Read `cart.total`, **total** and [total](https://example.com/total).\n\n| total |\n| --- |\n| a total |\n\n```ts\nconst total = 1\n```\n\n- one total'))
  expect(countInTurn(answer, 'TOTAL')).toBe(7)
  expect(countInTurn(answer, '**')).toBe(0)
  expect(countInTurn(answer, 'const total')).toBe(1)
  // On screen these are two texts, and a find goes through one at a time.
  expect(countInTurn(answer, 'total and total')).toBe(0)
  expect(countInTurn(turn(said('a &lt;b&gt; and 1 < 2')), '<b>')).toBe(1)
})

it('counts what was asked, a command with its output, a file\'s lines and a tool\'s arguments and result', () => {
  expect(countInTurn(turn({ type: 'userMessage', content: [{ type: 'text', text: 'zebra **zebra**' }] }), 'zebra')).toBe(2)
  expect(countInTurn(turn({ type: 'command', command: 'cat zebra', cwd: '/zebra', actions: [{ type: 'read', command: 'cat zebra', name: 'zebra', path: 'zebra' }], output: '\u001b[31mzebra\u001b[0m' }), 'zebra')).toBe(3)
  // The row names the file, and so does the card of what the turn left on disk.
  expect(countInTurn(turn({ type: 'fileChange', status: 'completed', changes: [{ path: 'src/zebra.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-zebra\n+a zebra' }] }), 'zebra')).toBe(4)
  // A search is titled with what it looked for.
  expect(countInTurn(turn({ type: 'toolCall', tool: 'search', source: { kind: 'builtin' }, status: 'completed', args: { query: 'zebra' }, result: [{ type: 'text', text: 'one zebra' }] }), 'zebra')).toBe(3)
})

it('counts nothing for nothing', () => {
  expect(countInTurn(turn(said('anything')), '')).toBe(0)
})

it('says what was asked and answered, and leaves the work out', () => {
  expect(spokenTurn(turn(
    { type: 'userMessage', content: [{ type: 'text', text: 'Why does it retry?' }] },
    { type: 'command', command: 'cat zebra', cwd: '/', actions: [], output: 'zebra' },
    said('It **waits** for `cart.total`.'),
  ))).toBe('Why does it retry? It waits for cart.total .')
})
