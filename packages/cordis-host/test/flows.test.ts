import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionKernel, type HarnessContext } from '../src/index.js'

test('flow definitions belong to the plugin, are bounded and withdraw with their service', async t => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  let ctx!: HarnessContext
  await kernel.load({
    manifest: { id: 'demo', name: 'Demo', proposedApi: ['flows'] },
    plugin: { name: 'demo', apply(context: HarnessContext) { ctx = context } },
  })
  const flows = ctx.flows
  const spec = { source: 'é'.repeat(128 * 1024), owner: 'other#1' }
  const dispose = flows.define('check_1', spec)
  assert.equal(kernel.list('flow')[0]?.owner, kernel.plugins()[0]?.instanceId)
  assert.equal(kernel.list('flow')[0]?.source, spec.source)
  assert.throws(() => flows.define('check_1', spec), /already/)
  for (const id of ['../path', 'bad.yaml', '', 'A', '-a', 'a'.repeat(65)]) {
    assert.throws(() => flows.define(id, spec), /flow id/i)
  }
  for (const source of [null, {}, 5, spec.source + 'a']) {
    assert.throws(() => flows.define('bad', { source: source as string }), /source/i)
  }
  dispose()
  assert.deepEqual(kernel.list('flow'), [])
  for (let i = 0; i < 64; i++) flows.define('check_' + i, { source: 'version: 2' })
  dispose()
  assert.throws(() => flows.define('extra', spec), /64/)
  await kernel.setEnabled('demo', false)
  assert.deepEqual(kernel.list('flow'), [])
  assert.throws(() => flows.define('late', spec), /stopped/)
})

test('flows requires a named, enabled proposal and cannot be injected', async t => {
  for (const mode of ['unnamed', 'disabled', 'inject']) {
    const kernel = new ExtensionKernel({ proposedApiAllowed: () => mode !== 'disabled' })
    t.after(() => kernel.dispose())
    let seen: HarnessContext | undefined
    await kernel.load({
      manifest: { id: 'demo', name: 'Demo', proposedApi: mode === 'unnamed' ? [] : ['flows'] },
      plugin: { name: 'demo', inject: mode === 'inject' ? ['flows'] : [], apply(ctx: HarnessContext) { seen = ctx } },
    })
    if (mode === 'unnamed') assert.throws(() => seen!.flows, /proposedApi/)
    else {
      assert.equal(seen, undefined)
      assert.match(JSON.stringify(kernel.plugins()[0]?.state), mode === 'inject' ? /inject/ : /Allow proposed APIs/)
    }
  }
})

test('reconfiguration publishes provider loss before awaiting plugin disposal', async t => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'demo', name: 'Demo', proposedApi: ['flows'] },
    plugin: { name: 'demo', apply(ctx: HarnessContext) { ctx.flows.define('demo', { source: 'version: 2' }) } },
  })
  const states: string[] = []
  kernel.subscribe(event => { if (event.type === 'plugin/updated') states.push(event.plugin.state.type) })
  const change = kernel.reconfigure('demo', {})
  const during = states.slice()
  await change
  assert.ok(during.includes('disposed'))
})

test('proposal withdrawal fences every active Flow provider in the same turn', async t => {
  let allowed = true
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => allowed })
  t.after(() => kernel.dispose())
  for (const id of ['first', 'second']) await kernel.load({
    manifest: { id, name: id, proposedApi: ['flows'] },
    plugin: { name: id, apply(ctx: HarnessContext) { ctx.flows.define(id, { source: 'version: 2' }) } },
  })
  allowed = false
  const change = kernel.reconsiderProposedApis()
  const active = kernel.plugins().filter(row => row.state.type === 'active')
  await change
  assert.equal(active.length, 0)
})
