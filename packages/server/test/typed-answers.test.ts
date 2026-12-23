import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent } from '@harnessdesk/protocol'
import { Host, Logger, StateStore } from '../src/index.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const waitFor = async (check: () => boolean, what: string) => {
  const deadline = Date.now() + 5000
  while (!check()) { assert.ok(Date.now() < deadline, what); await new Promise(resolve => setTimeout(resolve, 10)) }
}

test('typed text for a held or stopped question is checked against the question the host stored, before either path takes it', async () => {
  const { turnMethods } = await import('../src/methods/turns.js')
  const stored = {
    id: 'q-held', sessionId: 'session', requestedAt: 1, type: 'userInput', tool: 'question',
    questions: [
      { id: 'pick', question: 'Which one?', multiSelect: false, options: [{ id: '0', label: 'A' }] },
      { id: 'name', question: 'Called?', multiSelect: false, text: true, options: [] },
    ],
  }
  const taken: string[] = []
  const ctx: any = {
    registry: { get: () => ({ approvals: new Map([['q-held', stored]]) }), approvalExpired: () => false, hasApproval: () => true },
    ceilings: { answerHeld: () => { taken.push('held'); return true } },
    questions: { answerStopped: async () => { taken.push('stopped'); return true } },
  }
  const respond = (text: Record<string, string>) => turnMethods['approval/respond'](ctx, {
    runtime: 'fixture', sessionId: 'session', approvalId: 'q-held', decision: { type: 'answers', answers: { pick: ['0'] }, text },
  } as any)
  await assert.rejects(respond({ pick: 'typed anyway' }),
    (error: Error & { approvalNotDelivered?: boolean }) => /Question pick does not take a typed answer/.test(error.message) && error.approvalNotDelivered === true)
  assert.deepEqual(taken, [], 'neither the held nor the stopped path saw it')
  await respond({ name: 'Jane Doe' })
  assert.deepEqual(taken, ['held'], 'text for the question that takes it goes on to the held path')
  ctx.ceilings.answerHeld = () => false
  await respond({ name: 'Jane Doe' })
  assert.deepEqual(taken, ['held', 'stopped'])
})

test('a typed answer reaches the agent through the host, and one for a question that takes none is refused undelivered', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-typed-answers-'))
  const runtime = new AcpRuntime({ id: 'fixture', name: 'Fixture', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')), catalogRefreshMs: 0 })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  const said: string[] = []
  runtime.subscribe((event: AgentEvent) => {
    if (event.type !== 'turn/completed') return
    for (const item of event.turn.items) if (item.type === 'assistantMessage') said.push(item.text)
  })
  host.register(runtime); await host.start()
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  const params = { runtime: runtime.info.id, sessionId: session.id as never }
  await host.call('turn/send', { ...params, input: [{ type: 'text', text: 'ask by form' }] })
  const record = host.registry.get(runtime.info.id, params.sessionId)!
  await waitFor(() => record.approvals.size === 1, 'the form question reaches the host')
  const approval = [...record.approvals.values()][0]!
  // q1 (several checks) has no free-text field of its own: nothing typed for it may pass.
  await assert.rejects(
    host.call('approval/respond', { ...params, approvalId: approval.id, decision: { type: 'answers', answers: {}, text: { q1: 'Lint' } } }),
    (error: Error & { approvalNotDelivered?: boolean }) => /does not take a typed answer/.test(error.message) && error.approvalNotDelivered === true,
  )
  assert.equal(record.approvals.size, 1, 'the question is still open')
  await host.call('approval/respond', { ...params, approvalId: approval.id, decision: { type: 'answers', answers: { q0: ['1'] }, text: { q0_other: 'Ask Jane Doe first' } } })
  await waitFor(() => said.length > 0, 'the agent answers once it has the form back')
  assert.ok(said.some(text => text.includes('form {"action":"accept","content":{"q0":"remove","q0_other":"Ask Jane Doe first"}}')), said.join('\n'))
})
