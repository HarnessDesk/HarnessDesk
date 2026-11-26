import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ExtensionKernel, type HarnessContext } from '@harnessdesk/cordis-host'
import { ToolProjection } from '../src/capabilities.js'

test('a manifest can claim the native-app tool namespace without changing another plugin description', async t => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const description = 'Use these tools for native Mac apps only. Use browser tools for web pages.'
  for (const [id, namespaceDescription] of [['native-demo', description], ['other-demo', undefined]] as const) {
    await kernel.load({ manifest: { id, name: 'Demo', ...(namespaceDescription ? { namespaceDescription } : {}) }, plugin: {
      name: id, inject: ['tools'], apply(ctx: HarnessContext) { ctx.tools.register({ name: 'look', description: 'Look.', inputSchema: { type: 'object', properties: {} }, execute: () => 'seen' }) },
    } })
  }
  const tools = new ToolProjection().build(kernel, {})
  assert.equal(tools.find(t => t.type === 'namespace' && t.name === 'hd_native-demo')?.description, description)
  assert.match(tools.find(t => t.type === 'namespace' && t.name === 'hd_other-demo')?.description ?? '', /^Tools contributed by the other-demo#\d+ plugin\.$/)
})
