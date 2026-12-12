import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ClaudeAcpAgent } from '@agentclientprotocol/claude-agent-acp'
import { HarnessDeskClaudeAgent } from '../src/bridge.js'
import { DELEGATION_LIST, DELEGATION_NOTIFICATION, type BridgeDelegation } from '../src/delegation-wire.js'
import { scratch } from './scratch.js'

for (const tool of ['Agent', 'Task']) {
  test(`process death settles running ${tool} delegations before failing the prompt (#2486)`, async (t) => {
    const id = 'delegation-process-death'
    t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) {
      this.sessions[id] = { configOptions: [], query: {} } as unknown as (typeof this.sessions)[string]
      return { sessionId: id, configOptions: [] }
    })
    t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async function (this: ClaudeAcpAgent) {
      if (tool === 'Agent') delete this.sessions[id]
      else this.sessions[id]!.queryClosed = true
      throw new Error('process exited with code 1')
    })
    const notifications: { method: string; params: Record<string, unknown> }[] = []
    const client = {
      sessionUpdate: async () => {},
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      extNotification: async (method: string, params: Record<string, unknown>) => {
        notifications.push({ method, params: structuredClone(params) })
      },
    }
    const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-dead-delegation-'), log: () => {} })
    await agent.newSession({ cwd: scratch('claude-work-'), mcpServers: [] })
    const observe = (message: unknown) => client.extNotification('_claude/sdkMessage', { sessionId: id, message })
    await observe({ type: 'assistant', message: { content: ['running', 'done', 'failed'].map(child => ({
      type: 'tool_use', id: child, name: tool, input: { subagent_type: 'Explore', prompt: `Read ${child}` },
    })) } })
    await observe({ type: 'assistant', parent_tool_use_id: 'running', message: { model: 'child-model', usage: { input_tokens: 10, output_tokens: 5 } } })
    await observe({ type: 'user', tool_use_result: { status: 'async_launched', agentId: 'background-child' }, message: { content: [{ type: 'tool_result', tool_use_id: 'running', content: 'Async agent launched successfully' }] } })
    await observe({ type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'done', content: 'done' },
      { type: 'tool_result', tool_use_id: 'failed', is_error: true, content: 'failed' },
    ] } })
    const before = await agent.extMethod(DELEGATION_LIST, { sessionId: id })
    notifications.length = 0
    await assert.rejects(agent.prompt({ sessionId: id, prompt: [{ type: 'text', text: 'continue' }] }), /stopped unexpectedly/)
    const terminal = notifications.find(notification => notification.method === DELEGATION_NOTIFICATION)
    assert.ok(terminal, 'publish the child end before the failed prompt returns')
    const rows = terminal.params['delegations'] as BridgeDelegation[]
    assert.deepEqual(rows.map(row => row.state), ['stopped', 'completed', 'failed'])
    const running = rows.find(row => row.id === 'running')!
    assert.equal(typeof running.endedAt, 'number')
    assert.equal(running.calls, 1)
    assert.deepEqual(running.models, ['child-model'])
    assert.equal(running.usage?.totalTokens, 15)
    assert.deepEqual(terminal.params['delegated'], before['delegated'], 'process death preserves observed usage')
    const after = await agent.extMethod(DELEGATION_LIST, { sessionId: id })
    assert.deepEqual(after['delegations'], rows, 'a later read cannot bring the spinner back')
    notifications.length = 0
    await observe({ type: 'system', subtype: 'task_notification', task_id: 'background-child', status: 'completed' })
    assert.equal(notifications.some(notification => notification.method === DELEGATION_NOTIFICATION), false, 'late task results cannot revive a stopped child')
  })
}
