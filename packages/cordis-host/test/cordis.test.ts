import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { Service, type Context } from '@deepseek-ai/cordis'

import { ExtensionKernel, type HarnessContext, type KernelLogger } from '../src/index.js'

/**
 * What this package relies on Cordis for, held to the version installed: whose
 * name a service call runs under, the order things are torn down in, and what
 * a failing listener's reason looks like by the time the kernel reports it.
 * A Cordis upgrade that changes one of these fails here first.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

/** A service one plugin provides and others call, tracked the way the host's own services are. */
class Desk extends Service {
  static [Service.tracker] = { associate: 'desk', property: 'ctx' }
  static inject = ['tools', 'fs']

  constructor(ctx: Context) {
    super(ctx, 'desk')
  }

  /** Registers a tool for whoever calls. */
  offer(name: string): void {
    const { tools } = this.ctx as unknown as HarnessContext
    tools.register({ name, description: '', inputSchema: {}, execute: () => name })
  }

  /** Reads a file for whoever calls. */
  read(path: string): Promise<string> {
    return (this.ctx as unknown as HarnessContext).fs.read(path)
  }
}

interface DeskCaller extends HarnessContext {
  readonly desk: Desk
}

test('a call through another plugin’s service is the calling plugin’s, in name, in grants and in cleanup', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-cordis-'))
  await writeFile(join(root, 'note.txt'), 'hello')
  const kernel = new ExtensionKernel()
  t.after(async () => { await kernel.dispose(); await rm(root, { recursive: true, force: true }) })
  kernel.setWorkspace({ root, branch: null })

  // The provider may read the workspace; what it may do is never lent out.
  await kernel.load({
    manifest: { id: 'desk', name: 'Desk', permissions: { workspace: { read: true, write: false } } },
    plugin: Desk as never,
  })
  const reads = new Map<string, string>()
  const caller = (id: string, read: boolean) => kernel.load({
    manifest: { id, name: id, permissions: { workspace: { read, write: false } } },
    plugin: {
      name: id, inject: ['desk', 'tools', 'fs'],
      async apply(ctx: HarnessContext) {
        const { desk } = ctx as DeskCaller
        desk.offer(`${id}_through_desk`)
        ctx.tools.register({ name: `${id}_direct`, description: '', inputSchema: {}, execute: () => id })
        reads.set(id, await desk.read('note.txt').catch((error: Error) => error.message))
      },
    },
  })
  const granted = await caller('granted', true)
  const refused = await caller('refused', false)
  await settle()

  const owners = () => Object.fromEntries(kernel.list('tool').map((tool) => [tool.name, String(tool.owner)]))
  assert.deepEqual(owners(), {
    granted_through_desk: String(granted), granted_direct: String(granted),
    refused_through_desk: String(refused), refused_direct: String(refused),
  })
  assert.equal(reads.get('granted'), 'hello')
  assert.match(reads.get('refused')!, /Permission denied/, 'the caller’s own grants are asked, not the provider’s')

  // Unloading one caller withdraws what it registered through the service, and nothing else.
  await kernel.unload('granted')
  await settle()
  assert.deepEqual(owners(), { refused_through_desk: String(refused), refused_direct: String(refused) })
})

test('a provider is torn down only after the plugins using it have let go', async (t) => {
  const kernel = new ExtensionKernel()
  const order: string[] = []
  let release = (): void => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  t.after(() => { release(); return kernel.dispose() })

  await kernel.load({
    manifest: { id: 'ledger', name: 'Ledger' },
    plugin: {
      name: 'ledger',
      apply(ctx: HarnessContext) {
        ctx.effect(() => () => { order.push('provider resource closed') })
        ctx.provide('ledger', { flush: () => { order.push('flushed through the provider') } })
      },
    },
  })
  await kernel.load({
    manifest: { id: 'writer', name: 'Writer' },
    plugin: {
      name: 'writer', inject: ['ledger'],
      apply(ctx: HarnessContext) {
        ctx.effect(() => (async () => {
          order.push('dependent stopping')
          await held
          ;(ctx as unknown as { ledger: { flush(): void } }).ledger.flush()
          order.push('dependent stopped')
        }) as () => void)
      },
    },
  })
  await settle()

  const unloading = kernel.unload('ledger')
  await settle()
  assert.deepEqual(order, ['dependent stopping'], 'the provider waits while its dependent is still stopping')
  release()
  await unloading
  assert.deepEqual(order, ['dependent stopping', 'flushed through the provider', 'dependent stopped', 'provider resource closed'])
})

test('a plugin’s own teardown still reaches the host’s services', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hd-cordis-'))
  await writeFile(join(root, 'note.txt'), 'last words')
  const kernel = new ExtensionKernel()
  kernel.setWorkspace({ root, branch: null })
  let read: string | null = null
  await kernel.load({
    manifest: { id: 'late', name: 'Late', permissions: { workspace: { read: true, write: false } } },
    plugin: {
      name: 'late', inject: ['fs'],
      apply(ctx: HarnessContext) {
        ctx.effect(() => (async () => {
          await new Promise((resolve) => setTimeout(resolve, 20))
          read = await ctx.fs.read('note.txt').catch((error: Error) => error.message)
        }) as () => void)
      },
    },
  })
  await settle()
  await kernel.dispose()
  await rm(root, { recursive: true, force: true })
  assert.equal(read, 'last words')
})

test('when several listeners of an event fail, the agent reads every reason', async (t) => {
  const warnings: unknown[] = []
  const logger: KernelLogger = { warn: (_message, details) => { warnings.push(details) } }
  const kernel = new ExtensionKernel({ logger })
  t.after(() => kernel.dispose())
  const heard: string[] = []
  await kernel.load({
    manifest: { id: 'noisy', name: 'Noisy' },
    plugin: {
      name: 'noisy', inject: ['tools'],
      apply(ctx: HarnessContext) {
        const events = ctx as unknown as { emit(name: string): void }
        ctx.on('noisy/ping', () => { heard.push('first'); throw new Error('the cache is gone') })
        ctx.on('noisy/ping', () => { heard.push('second') })
        ctx.on('noisy/ping', () => { heard.push('third'); throw new Error('the index is stale') })
        ctx.tools.register({ name: 'ping', description: '', inputSchema: {}, execute: () => { events.emit('noisy/ping'); return 'ok' } })
      },
    },
  })
  await settle()
  const result = await kernel.invokeTool(kernel.list('tool')[0]!.id, {}, {})
  assert.deepEqual(heard, ['first', 'second', 'third'], 'one failing listener does not keep the others from hearing the event')
  assert.equal(result.ok, false)
  const error = result.ok ? '' : result.error
  assert.match(error, /the cache is gone/)
  assert.match(error, /the index is stale/)
  assert.deepEqual(warnings, [{ id: String(kernel.list('tool')[0]!.id), error }])
})
