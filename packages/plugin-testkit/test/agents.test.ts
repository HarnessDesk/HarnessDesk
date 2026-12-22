import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contributionId } from '@harnessdesk/protocol'
import { KitAgent, type ToolPath } from '../src/agents.js'

test('a scripted agent checks an unmanaged call once and leaves managed checks to dispatch', async () => {
  let checks = 0, calls = 0
  const path: ToolPath = {
    list: () => [{ name: 'inspect', id: contributionId('inspect') }],
    runHooks: async () => { checks++; return { decision: 'ask', reason: 'Check first' } },
    invokeTool: async () => { calls++; return { ok: true, content: [] } },
  }
  const scope = { runtime: 'fixture', session: 'chat', workspaceRoot: '/work/demo' }
  const unmanaged = new KitAgent(path, scope)
  assert.deepEqual(await unmanaged.call('inspect'), { ok: false, error: 'The person did not allow inspect.' })
  assert.deepEqual([checks, calls], [1, 0])
  const managed = new KitAgent({ ...path, handlesToolHooks: true }, scope)
  assert.equal((await managed.call('inspect')).ok, true)
  assert.deepEqual([checks, calls], [1, 1])
})
