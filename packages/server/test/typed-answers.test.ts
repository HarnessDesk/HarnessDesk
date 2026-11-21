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
  await host.call('approval/respond', { ...params, approvalId: approval.id, decision: { type: 'answers', answers: {}, text: { q0: 'Ask Jane Doe first' } } })
  await waitFor(() => said.length > 0, 'the agent answers once it has the form back')
  assert.ok(said.some(text => text.includes('form {"action":"accept","content":{"q0_other":"Ask Jane Doe first"}}')), said.join('\n'))
})
