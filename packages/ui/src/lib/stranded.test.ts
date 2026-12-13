import { expect, it } from 'vitest'
import type { Intent, RuntimeInfo } from '@harnessdesk/protocol'
import { strandedCards, strandedSentence, strandedTag } from './stranded'

const runtimes = [{ id: 'made-up-agent', presentation: { name: 'Example Agent' }, capabilities: {} }] as unknown as RuntimeInfo[]
const card = (id: number, runtime: string, sessionId: string, leaseUntil: number): Intent =>
  ({ id, title: `Card ${id}`, state: 'claimed', claim: { runtime, sessionId, at: 1, leaseUntil } }) as unknown as Intent
const NOW = 1_000_000

it('reads the cause the window can see, most particular first, and names the agent as the desk presents it', () => {
  const seats = [{ session: { runtime: 'made-up-agent', sessionId: 'closed-one' }, closed: { at: 1 } }] as never
  const view = (state: 'ready' | 'signin' | 'limit' | 'broken') => ({ runtimes, readiness: () => state, seats })
  const cards = [card(1, 'made-up-agent', 'closed-one', NOW - 1), card(2, 'gone-agent', 's', NOW - 1), card(3, 'made-up-agent', 'open-one', NOW - 1)]
  expect(strandedCards(cards, NOW, view('signin'), null).map(one => [one.card, one.cause, one.agent])).toEqual([
    [1, 'seat-closed', 'Example Agent'], [2, 'missing', null], [3, 'signed-out', 'Example Agent'],
  ])
  // Without the host's peer answer, an overdue lease on a ready agent may be an agent still thinking.
  expect(strandedCards([cards[2]!], NOW, view('ready'), null)).toEqual([])
  // With it, the host's own rule: lease out and holder not here.
  expect(strandedCards([cards[2]!], NOW, view('ready'), () => false).map(one => one.cause)).toEqual(['not-open'])
  expect(strandedCards([cards[2]!], NOW, view('ready'), () => true)).toEqual([])
  // A lease still running is nobody's business.
  expect(strandedCards([card(4, 'made-up-agent', 'x', NOW + 1)], NOW, view('signin'), () => false)).toEqual([])
})

it('says the cause in a chip and why plus what to do in a sentence', () => {
  expect(strandedTag('signed-out', '23h')).toBe('Signed out · 23h')
  expect(strandedSentence('limit', 'Example Agent')).toBe('Example Agent has used up its plan window, so nobody is working on it. Take it back to give it to another agent.')
  expect(strandedSentence('not-open', null, '5h')).toBe('The conversation holding it is not open, so nobody has worked on it for 5h. Take it back to give it to another agent.')
})
