import assert from 'node:assert/strict'
import test from 'node:test'

import { itemId, runtimeId, turnId, type AssistantMessageItem, type Intent, type Turn } from '@harnessdesk/protocol'

import type { HostContext } from '../src/methods/context.js'
import { teamMethods } from '../src/methods/team.js'

const worker = { runtime: runtimeId('codex'), sessionId: 'worker' }

const doneCard = (id: number, createdAt: number, updatedAt: number): Intent => ({
  id, createdAt, updatedAt, title: `Card ${id}`, state: 'done', files: [], dependsOn: [],
  previousClaim: { ...worker, at: createdAt }, workerCompletion: `completion-${id}`, note: `Note for card ${id}`,
})

const answer = (text: string, completedAt: number): AssistantMessageItem => ({
  id: itemId(text), type: 'assistantMessage', phase: 'final', text, completedAt,
})

const cardResult = (cards: readonly Intent[], turns: readonly Turn[], id = 1) => {
  const ctx = {
    goals: { view: async () => ({ board: { intents: cards } }) },
    flows: { executionsFor: () => [] },
    registry: { get: () => ({ session: { itemsLoaded: true, turns } }) },
  } as unknown as HostContext
  return teamMethods['team/card-result'](ctx, { room: 'demo-team', id })
}

test('card result finds a turn rounded down to the same second as card creation', async () => {
  const card = doneCard(1, 10_123, 10_789)
  const turn: Turn = {
    id: turnId('worker-turn'), status: 'completed', startedAt: 10_000, completedAt: 10_000,
    items: [answer('Card answer', 10_890)],
  }
  assert.equal(await cardResult([card], [turn]), 'Card answer')
})

test('card result finds the answer when the card is created during an ongoing turn', async () => {
  const card = doneCard(1, 15_123, 17_000)
  const turn: Turn = {
    id: turnId('worker-turn'), status: 'inProgress', startedAt: 10_000, completedAt: null,
    items: [answer('Mid-turn card answer', 17_500)],
  }
  assert.equal(await cardResult([card], [turn]), 'Mid-turn card answer')
})

test('a second card in the same turn uses its own note until its answer arrives', async () => {
  const first = doneCard(1, 9_900, 12_000)
  const second = doneCard(2, 15_123, 17_000)
  const turn: Turn = {
    id: turnId('worker-turn'), status: 'inProgress', startedAt: 10_000, completedAt: null,
    items: [answer('First card answer', 12_500)],
  }
  assert.equal(await cardResult([first, second], [turn]), 'First card answer')
  assert.equal(await cardResult([first, second], [turn], second.id), 'Note for card 2')

  const finished: Turn = {
    ...turn, status: 'completed', completedAt: 18_000,
    items: [...turn.items, answer('Second card answer', 17_500)],
  }
  assert.equal(await cardResult([first, second], [finished], second.id), 'Second card answer')
})
