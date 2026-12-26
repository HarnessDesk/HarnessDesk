import { expect, it } from 'vitest'
import type { LeadAgentChoice, LeadAgentView, LeadWorkBoard } from '@harnessdesk/protocol'
import { leadAwayQuestion, leadBackAt, leadCouldTakeOver, leadNeedsAgent, leadStandIn } from './lead-agents'

const one = (extra: Partial<LeadAgentChoice> = {}): LeadAgentChoice => ({ id: 'alpha', name: 'Alpha', manages: true, away: 'off', ...extra })
const two = (extra: Partial<LeadAgentChoice> = {}): LeadAgentChoice => ({ id: 'beta', name: 'Beta', manages: true, away: 'off', ...extra })
const view = (extra: Partial<LeadAgentView> = {}): LeadAgentView => ({ version: 1, use: { kind: 'agent', agent: 'alpha' }, next: { kind: 'auto' }, runs: 'agent', keyStored: false, current: 'alpha', model: null, agents: [one(), two()], ...extra })
const work = (stage: 'working' | 'in-review'): LeadWorkBoard => ({ version: 1, more: 0, items: [{ id: 'work-1', title: 'A job', project: 'storefront', stage, group: stage === 'working' ? 'working' : 'in-review', links: { chats: ['alpha:chat-1'], teams: [], prs: [], issues: [] }, createdAt: 1, updatedAt: 1 }] })

it('names who stands in, and until when, only when the chosen one ran out', () => {
  expect(leadStandIn(view())).toBeNull()
  expect(leadStandIn(view({ current: 'beta', agents: [one({ problem: 'limit', retryAt: 9 }), two()] }))).toEqual({ agent: two(), until: 9 })
  expect(leadStandIn(view({ current: 'beta', agents: [one({ problem: 'signed-out' }), two()] }))).toBeNull()
  expect(leadStandIn(view({ runs: 'key' }))).toBeNull()
})

it('asks for a sign-in only while nobody can answer, and offers only agents that could', () => {
  expect(leadNeedsAgent(view())).toBeNull()
  expect(leadNeedsAgent(view({ runs: 'key', current: null }))).toBeNull()
  const out = view({ current: 'alpha', agents: [one({ problem: 'signed-out' }), two({ manages: false, problem: 'signed-out' })] })
  expect(leadNeedsAgent(out)?.map(agent => agent.id)).toEqual(['alpha'])
  // Used up is not signed out: it comes back by itself.
  expect(leadNeedsAgent(view({ agents: [one({ problem: 'limit' }), two({ problem: 'limit' })] }))).toBeNull()
})

it('offers another agent only if it can take over now', () => {
  expect(leadCouldTakeOver(view())?.id).toBe('beta')
  for (const beta of [two({ manages: false }), two({ problem: 'limit' }), two({ problem: 'signed-out' }), two({ same: true })]) expect(leadCouldTakeOver(view({ agents: [one(), beta] }))).toBeNull()
})

it('asks about working alone once, when work is first under way, and never about an agent the desk does not offer for it', () => {
  expect(leadAwayQuestion(view(), work('working'))?.id).toBe('alpha')
  expect(leadAwayQuestion(view(), work('in-review'))).toBeNull()
  expect(leadAwayQuestion(view(), null)).toBeNull()
  for (const agent of [one({ asked: true }), one({ away: 'on' }), one({ away: 'never' }), one({ problem: 'limit' })]) expect(leadAwayQuestion(view({ agents: [agent, two()] }), work('working'))).toBeNull()
})

it('says a time today and a day with any other', () => {
  const now = new Date(2026, 11, 24, 12, 0).getTime()
  expect(leadBackAt(new Date(2026, 11, 24, 15, 40).getTime(), now)).toMatch(/^3:40\sPM$/)
  expect(leadBackAt(new Date(2026, 11, 26, 15, 40).getTime(), now)).toMatch(/^Dec 26, 3:40\sPM$/)
})
