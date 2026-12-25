import assert from 'node:assert/strict'
import test from 'node:test'
import type { RateLimits } from '@harnessdesk/protocol'
import { leadChatCandidates } from '../src/lead/chat-candidates.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

const alone = (runtime: string): string => runtime

test('candidate reads refresh reached limits after reset and never expose backend ids', async () => {
  const runtime = new FakeRuntime()
  const choices = await leadChatCandidates([runtime], undefined, new Map([[runtime.info.id, { reached: 'Weekly' }]]), alone)
  assert.equal(choices.length, 1, 'the provider now reports fresh available credit')
  assert.equal(choices[0]?.name, runtime.info.presentation.name)
  assert.match(choices[0]!.key, /^agent-[a-f0-9]{16}$/)
})

test('one model of an agent being out leaves the agent a candidate, and an account that is out does not', async () => {
  const lane = (id: string, usedPercent: number, scope?: string) => ({ id, label: id, usedPercent, windowMinutes: null, resetsAt: 9000, ...(scope ? { scope } : {}) })
  const offered = async (limits: RateLimits) => {
    const runtime = new FakeRuntime()
    runtime.getRateLimits = async () => limits
    return (await leadChatCandidates([runtime], undefined, new Map(), alone)).length
  }
  assert.equal(await offered({ reached: 'large', lanes: [lane('week', 40), lane('large', 100, 'Large')] }), 1)
  assert.equal(await offered({ reached: 'week', lanes: [lane('week', 100), lane('large', 10, 'Large')] }), 0)
  assert.equal(await offered({ reached: null, lanes: [lane('week', 100)] }), 0, 'spent, though its source names no limit')
})

test('other agents come first, and another account of the agent that ran out comes last', async () => {
  // Which agent an account belongs to is the host's to say: a runtime carries no slot of its own.
  const all = ['alpha', 'alpha-2', 'beta'].map(id => new FakeRuntime({ id: id as never, name: id }))
  const agentOf = (runtime: string) => runtime.replace(/-2$/, '')
  assert.deepEqual((await leadChatCandidates(all, 'alpha:chat-1', new Map(), agentOf)).map(one => one.agent), ['beta', 'alpha-2'])
  // The one that ran out may have signed out since, and is not among them any more.
  assert.deepEqual((await leadChatCandidates(all.slice(1), 'alpha:chat-1', new Map(), agentOf)).map(one => one.agent), ['beta', 'alpha-2'])
})

test('an unresponsive sign-in read is bounded and cannot block another candidate', async () => {
  const unavailable = new FakeRuntime({ capabilities: { account: true } })
  unavailable.getAccount = () => new Promise(() => {})
  const choices = await leadChatCandidates([unavailable], undefined, new Map(), alone, 5)
  assert.deepEqual(choices, [])
})

test('a silent quota snapshot falls back within the deadline instead of blocking recovery', async () => {
  const module = await import('../src/lead/' + 'chat-candidates.js')
  assert.equal(typeof module.readLeadChatLimits, 'function')
  const runtime = new FakeRuntime()
  runtime.getRateLimits = () => new Promise(() => {})
  assert.equal(await module.readLeadChatLimits(runtime, 5), null)
})
