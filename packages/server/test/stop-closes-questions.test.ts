import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, WireNotification } from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { silent, until } from './fixtures/harness.js'

/*
 * Stop in an ordinary chat whose agent waits on a question. The agent is told the question is cancelled, so the card
 * must go with the turn: one that stayed took an answer, said it was sent and reached nobody.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const STOPPED = { outcome: 'abandoned', reason: 'The turn was stopped before it was answered.' }

for (const [kind, words, heard, answer] of [
  ['a form', 'ask by form', /form \{"action":"cancel"\}/, { type: 'answers', answers: { q0: ['0'] } }],
  ['a question sent as a permission request', 'ask me', /you chose none/, { type: 'answers', answers: { 'ask-1': ['answer-0'] } }],
] as const) {
  for (const press of ['Stop', 'Stop for the turn it saw'] as const) {
    test(`${kind} closes with its turn: ${press}`, async t => {
      const dir = await mkdtemp(join(tmpdir(), 'hd-stop-questions-'))
      const runtime = new AcpRuntime({ id: 'fixture', name: 'Fixture', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
      const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), catalogRefreshMs: 0 })
      t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
      const told: AgentEvent[] = []
      t.after(host.addBroadcaster((one: WireNotification) => { if (one.method === 'event') told.push((one.params as { event: AgentEvent }).event) }))
      host.register(runtime)
      await host.start()
      const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
      const at = { runtime: runtime.info.id, sessionId: session.id as never }
      await host.call('turn/send', { ...at, input: [{ type: 'text', text: words }] })
      const record = host.registry.get(at.runtime, at.sessionId)!
      await until(() => record.approvals.size === 1 && record.running.size === 1, 10_000, 'the question on the desk')
      const [asked] = record.approvals.values(), [turn] = record.running

      await host.call('turn/interrupt', { ...at, ...(press === 'Stop' ? {} : { turn: turn! }) })

      assert.equal(record.approvals.size, 0, 'nobody is asked any more once Stop has answered')
      await until(() => record.running.size === 0, 10_000, 'the turn to end')
      const closed = () => told.flatMap(one => one.type === 'approval/resolved' ? [one.resolution] : [])
      assert.deepEqual(closed(), [STOPPED], 'every window is told once, and why')
      const said = record.session.turns.flatMap(one => one.items.flatMap(item => item.type === 'assistantMessage' ? [item.text] : [])).join('\n')
      assert.match(said, heard, 'the agent was told nobody answered')

      // Another window that still showed the card is told its answer went nowhere, never that it was sent.
      await assert.rejects(host.call('approval/respond', { ...at, approvalId: asked!.id, decision: answer as never }),
        (error: Error & { approvalNotDelivered?: boolean }) => error.approvalNotDelivered === true)
      assert.deepEqual(closed(), [STOPPED])

      // The chat goes on as after any Stop, and its next question is asked.
      await host.call('turn/send', { ...at, input: [{ type: 'text', text: words }] })
      await until(() => record.approvals.size === 1, 10_000, 'the next question')
      assert.notEqual([...record.approvals.values()][0]!.id, asked!.id)
      await host.call('turn/interrupt', at)
      assert.equal(record.approvals.size, 0)
    })
  }
}
