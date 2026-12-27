import assert from 'node:assert/strict'
import test from 'node:test'
import { initialLeadState } from '@harnessdesk/lead'
import type { FlowExecutionEnd, LeadCard } from '@harnessdesk/protocol'
import { leadThreadStage } from '../src/lead/projection.js'
import { teamLeadStage } from '../src/work-stage.js'

test('thread stages read only active card kinds, live actions, state and accepted queue facts', () => {
  const state = initialLeadState(), thread = { cards: [] as LeadCard[] }
  assert.deepEqual(leadThreadStage(state, thread, [], null, false), { stage: 'idle', reason: 'idle' })
  assert.equal(leadThreadStage(state, thread, [], null, false, true).stage, 'queued')
  assert.equal(leadThreadStage(state, thread, [], null, true, true).stage, 'working')
  assert.equal(leadThreadStage(state, thread, [], 'lead-request-failed', true).stage, 'you-blocked')
  thread.cards = [{ type: 'plan' } as LeadCard]
  assert.deepEqual(leadThreadStage(state, thread, [], null, true), { stage: 'you-answer', reason: 'card-plan' })
  thread.cards = [{ type: 'result', outcome: 'reviewed' } as LeadCard]
  assert.equal(leadThreadStage(state, thread, [], null, true).stage, 'you-review')
  thread.cards = [{ type: 'result', outcome: 'accepted' } as LeadCard]
  assert.equal(leadThreadStage(state, thread, [], null, false).stage, 'idle')
  thread.cards = [{ type: 'waiting', kind: 'worker-approval' } as LeadCard]
  assert.equal(leadThreadStage(state, thread, [], null, false).reason, 'worker-approval')
})

test('a reserved Team is queued only before its execution exists', () => {
  const view = { goal: { state: 'open' }, activity: 'working', reservation: { run: 'reserved' } } as Parameters<typeof teamLeadStage>[0]
  assert.equal(teamLeadStage(view, null).stage, 'queued')
  assert.equal(teamLeadStage(view, { state: 'running' }).stage, 'working')
  assert.equal(teamLeadStage({ ...view, activity: 'needs-you' }, null).stage, 'you-answer')
})

test('only a stop the person made themselves leaves a stopped Team asking nothing', () => {
  const view = { goal: { state: 'open' }, activity: 'working' } as Parameters<typeof teamLeadStage>[0]
  const stage = (end: FlowExecutionEnd | null, state = 'stopped') => teamLeadStage(view, { state, end }).stage
  assert.deepEqual(teamLeadStage(view, { state: 'stopped', end: { kind: 'stopped', by: 'person' } }), { stage: 'idle', reason: 'stopped' })
  assert.equal(stage({ kind: 'stopped', by: 'person', via: { via: 'phone', client: 'device' } }), 'idle')
  assert.equal(stage({ kind: 'stopped', by: 'person', via: { via: 'cli', client: 'terminal' } }), 'idle')
  assert.equal(stage({ kind: 'stopped', by: 'person', via: { via: 'mcp', client: 'assistant' } }), 'you-blocked')
  assert.equal(stage({ kind: 'stopped', by: 'person', via: { via: 'lead' } }), 'you-blocked')
  assert.equal(stage({ kind: 'stopped', by: 'desk' }), 'you-blocked')
  assert.equal(stage({ kind: 'job', card: 1, outcome: 'failed' }), 'you-blocked')
  // An older record that kept no ending says nothing about who stopped it.
  assert.equal(stage(null), 'you-blocked')
  assert.equal(stage({ kind: 'stalled' }, 'stalled'), 'you-blocked')
  assert.equal(teamLeadStage({ ...view, activity: 'needs-you' }, { state: 'stopped', end: { kind: 'stopped', by: 'person' } }).stage, 'you-answer')
})

test('abandoned journal decisions cannot make a thread queued after restart', () => {
  const state = initialLeadState()
  const attempt = { id: 'abandoned', method: 'lead/chat/send', phase: 'decided', effect: 'allow', dispatched: false } as const
  const recovered = { ...state, attempts: new Map([[attempt.id, attempt]]) } as unknown as typeof state
  assert.equal(leadThreadStage(recovered, { cards: [] }, [], null, false).stage, 'idle')
})
