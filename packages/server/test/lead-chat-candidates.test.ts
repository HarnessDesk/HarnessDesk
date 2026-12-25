import assert from 'node:assert/strict'
import test from 'node:test'
import type { RateLimits } from '@harnessdesk/protocol'
import { leadChatCandidates } from '../src/lead/chat-candidates.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

test('candidate reads refresh reached limits after reset and never expose backend ids', async () => {
  const runtime = new FakeRuntime()
  const choices = await leadChatCandidates([runtime], undefined, new Map([[runtime.info.id, { reached: 'Weekly' }]]))
  assert.equal(choices.length, 1, 'the provider now reports fresh available credit')
  assert.equal(choices[0]?.name, runtime.info.presentation.name)
  assert.match(choices[0]!.key, /^agent-[a-f0-9]{16}$/)
})

test('one model of an agent being out leaves the agent a candidate, and an account that is out does not', async () => {
  const lane = (id: string, usedPercent: number, scope?: string) => ({ id, label: id, usedPercent, windowMinutes: null, resetsAt: 9000, ...(scope ? { scope } : {}) })
  const offered = async (limits: RateLimits) => {
    const runtime = new FakeRuntime()
    runtime.getRateLimits = async () => limits
    return (await leadChatCandidates([runtime], undefined, new Map())).length
  }
  assert.equal(await offered({ reached: 'large', lanes: [lane('week', 40), lane('large', 100, 'Large')] }), 1)
  assert.equal(await offered({ reached: 'week', lanes: [lane('week', 100), lane('large', 10, 'Large')] }), 0)
  assert.equal(await offered({ reached: null, lanes: [lane('week', 100)] }), 0, 'spent, though its source names no limit')
})

test('other agents come first, and another account of the agent that ran out comes last', async () => {
  const account = (id: string, agent: string) => {
    const runtime = new FakeRuntime({ id: id as never, name: id })
    Object.assign(runtime.info, { slot: { agent, home: null, removable: true } })
    return runtime
  }
  const all = [account('alpha', 'alpha'), account('alpha-2', 'alpha'), account('beta', 'beta')]
  assert.deepEqual((await leadChatCandidates(all, 'alpha:chat-1', new Map())).map(one => one.agent), ['beta', 'alpha-2'])
})

test('an unresponsive sign-in read is bounded and cannot block another candidate', async () => {
  const unavailable = new FakeRuntime({ capabilities: { account: true } })
  unavailable.getAccount = () => new Promise(() => {})
  const choices = await leadChatCandidates([unavailable], undefined, new Map(), 5)
  assert.deepEqual(choices, [])
})

test('a silent quota snapshot falls back within the deadline instead of blocking recovery', async () => {
  const module = await import('../src/lead/' + 'chat-candidates.js')
  assert.equal(typeof module.readLeadChatLimits, 'function')
  const runtime = new FakeRuntime()
  runtime.getRateLimits = () => new Promise(() => {})
  assert.equal(await module.readLeadChatLimits(runtime, 5), null)
})
