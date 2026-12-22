import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionKernel } from '../src/index.js'

/**
 * Hooks let a plugin observe or veto the agent's loop. The properties that
 * matter: order is deterministic, the first refusal wins, and a hook can never
 * hang a turn.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

const hookPlugin = (id: string, register: (ctx: any) => void) => ({
  manifest: { id, name: id },
  plugin: { name: id, inject: ['hooks'], apply: register },
})

test('hooks run in priority order and allow by default', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const seen: string[] = []

  await kernel.load(
    hookPlugin('late', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        priority: 200,
        handle: () => {
          seen.push('late')
        },
      }),
    ),
  )
  await kernel.load(
    hookPlugin('early', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        priority: 10,
        handle: () => {
          seen.push('early')
        },
      }),
    ),
  )
  await settle()

  const verdict = await kernel.runHooks({ event: 'preToolUse', toolName: 'shell', scope: {} })
  assert.deepEqual(seen, ['early', 'late'])
  assert.equal(verdict.decision, 'allow')
})

test('the first denial stops the chain', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  let laterRan = false

  await kernel.load(
    hookPlugin('guard', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        priority: 10,
        handle: () => ({ decision: 'deny', reason: 'blocked by policy' }),
      }),
    ),
  )
  await kernel.load(
    hookPlugin('after', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        priority: 20,
        handle: () => {
          laterRan = true
        },
      }),
    ),
  )
  await settle()

  const verdict = await kernel.runHooks({ event: 'preToolUse', toolName: 'shell', scope: {} })
  assert.equal(verdict.decision, 'deny')
  assert.equal(verdict.decision === 'deny' && verdict.reason, 'blocked by policy')
  assert.equal(laterRan, false, 'a refusal short-circuits')
})

test('a hook can escalate to asking the user', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(
    hookPlugin('escalate', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        handle: () => ({ decision: 'ask', reason: 'this touches production' }),
      }),
    ),
  )
  await settle()

  const verdict = await kernel.runHooks({ event: 'preToolUse', toolName: 'deploy', scope: {} })
  assert.equal(verdict.decision, 'ask')
})

test('match narrows a hook to specific tools', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(
    hookPlugin('shell-only', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        match: ['shell'],
        handle: () => ({ decision: 'deny', reason: 'no shell' }),
      }),
    ),
  )
  await settle()

  assert.equal((await kernel.runHooks({ event: 'preToolUse', toolName: 'shell', scope: {} })).decision, 'deny')
  assert.equal((await kernel.runHooks({ event: 'preToolUse', toolName: 'read', scope: {} })).decision, 'allow')
})

test('an overrunning hook is skipped and later hooks run', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  let laterRan = false
  await kernel.load(
    hookPlugin('slow', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        timeoutMs: 40,
        handle: () => new Promise(() => {}),
      }),
    ),
  )
  await kernel.load(hookPlugin('after-slow', (ctx) => ctx.hooks.register({
    event: 'preToolUse',
    priority: 200,
    handle: () => { laterRan = true },
  })))
  await settle()

  const started = Date.now()
  const verdict = await kernel.runHooks({ event: 'preToolUse', toolName: 'x', scope: {} })
  assert.deepEqual(verdict, { decision: 'allow' })
  assert.equal(laterRan, true)
  assert.ok(Date.now() - started < 1_000, 'the turn was not held up')
})

test('a throwing preToolUse hook denies without exposing its error, even if it sounds like a timeout', async (t) => {
  const error = 'timed out after 40ms'
  const warnings: unknown[] = []
  const kernel = new ExtensionKernel({ logger: { warn: (_message, details) => warnings.push(details) } })
  t.after(() => kernel.dispose())
  await kernel.load(
    hookPlugin('thrower', (ctx) =>
      ctx.hooks.register({
        event: 'preToolUse',
        timeoutMs: 40,
        handle: () => {
          throw new Error(error)
        },
      }),
    ),
  )
  await settle()
  assert.deepEqual(await kernel.runHooks({ event: 'preToolUse', scope: {} }), {
    decision: 'deny',
    reason: 'The thrower plugin’s preToolUse hook could not run, so this tool call was stopped.',
  })
  assert.equal(warnings.length, 1)
  assert.match(JSON.stringify(warnings[0]), /timed out after 40ms/)
})

test('plain and async hook throws both deny after synchronous preparation exceeds the budget', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const prepareThenThrow = (): never => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
    throw new Error('fixture preparation failed')
  }
  await kernel.load(hookPlugin('guard', (ctx) => {
    ctx.hooks.register({ event: 'preToolUse', match: ['plain'], timeoutMs: 100, handle: prepareThenThrow })
    ctx.hooks.register({ event: 'preToolUse', match: ['async'], timeoutMs: 100, handle: async () => prepareThenThrow() })
  }))
  await settle()

  for (const toolName of ['plain', 'async']) {
    const verdict = await kernel.runHooks({ event: 'preToolUse', toolName, scope: {} })
    assert.equal(verdict.decision, 'deny', toolName)
  }
})

test('a preToolUse hook that rethrows a context provider timeout denies the tool call', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  let start = (): void => {}
  const started = new Promise<void>((resolve) => { start = resolve })
  await kernel.load({
    manifest: { id: 'provider', name: 'Provider' },
    plugin: { name: 'provider', inject: ['context'], apply(ctx: any) {
      ctx.context.register({ label: 'Slow context', resolve: () => {
        start()
        return new Promise(() => {})
      } })
    } },
  })
  let providerTimeout: unknown
  await kernel.load(hookPlugin('guard', (ctx) => ctx.hooks.register({
    event: 'preToolUse',
    handle: async () => { throw providerTimeout },
  })))
  await settle()

  const provider = kernel.list('context')[0]!
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const resolution = kernel.resolveOne(provider.id, undefined, {})
  await started
  t.mock.timers.tick(30_000)
  await assert.rejects(resolution, (error: unknown) => {
    assert.ok(error instanceof Error)
    providerTimeout = error
    return true
  })
  t.mock.timers.reset()

  assert.equal((await kernel.runHooks({ event: 'preToolUse', scope: {} })).decision, 'deny')
})

for (const event of ['postToolUse', 'preTurn', 'postTurn'] as const) {
  test(`a throwing ${event} observer is logged and later observers run`, async (t) => {
    const warnings: unknown[] = []
    const kernel = new ExtensionKernel({ logger: { warn: (_message, details) => warnings.push(details) } })
    t.after(() => kernel.dispose())
    let laterRan = false
    await kernel.load(hookPlugin('observer', (ctx) => {
      ctx.hooks.register({ event, priority: 10, handle: () => { throw new Error('observer failed') } })
      ctx.hooks.register({ event, priority: 20, handle: () => { laterRan = true } })
    }))
    await settle()

    assert.deepEqual(await kernel.runHooks({ event, scope: {} }), { decision: 'allow' })
    assert.equal(laterRan, true)
    assert.equal(warnings.length, 1)
    assert.match(JSON.stringify(warnings[0]), /observer failed/)
  })
}

test('an observer still logs an aggregate with an unreadable error and runs the next observer', async (t) => {
  const warnings: unknown[] = []
  const kernel = new ExtensionKernel({ logger: { warn: (_message, details) => warnings.push(details) } })
  t.after(() => kernel.dispose())
  const unreadable = { toString() { throw new Error('formatting failed') } }
  let laterRan = false
  await kernel.load(hookPlugin('observer', (ctx) => {
    ctx.hooks.register({
      event: 'postToolUse',
      priority: 10,
      handle: () => { throw new AggregateError([new Error('readable cause'), unreadable], 'observer failed') },
    })
    ctx.hooks.register({ event: 'postToolUse', priority: 20, handle: () => { laterRan = true } })
  }))
  await settle()

  assert.deepEqual(await kernel.runHooks({ event: 'postToolUse', scope: {} }), { decision: 'allow' })
  assert.equal(laterRan, true)
  assert.deepEqual(warnings, [{
    plugin: 'observer', hook: kernel.list('hook')[0]?.id, event: 'postToolUse',
    error: 'observer failed: readable cause; The error could not be read.',
  }])
})

test('context contributions resolve into labelled text', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'ctx-plugin', name: 'Context' },
    plugin: {
      name: 'ctx-plugin',
      inject: ['context'],
      apply(ctx: any) {
        ctx.context.register({ label: 'Repo conventions', resolve: () => 'Use tabs.' })
        ctx.context.register({ label: 'Empty', resolve: () => '   ' })
      },
    },
  })
  await settle()

  const resolved = await kernel.resolveContext({})
  assert.deepEqual(resolved, [{ label: 'Repo conventions', text: 'Use tabs.' }])
})

test('commands dispatch by name', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  let received: string | null = null
  await kernel.load({
    manifest: { id: 'cmd', name: 'Commands' },
    plugin: {
      name: 'cmd',
      inject: ['commands'],
      apply(ctx: any) {
        ctx.commands.register({
          name: 'deploy',
          description: 'Deploy the app',
          run: (argument: string) => {
            received = argument
          },
        })
      },
    },
  })
  await settle()

  assert.equal(await kernel.runCommand('deploy', 'staging', {}), true)
  assert.equal(received, 'staging')
  assert.equal(await kernel.runCommand('nope', '', {}), false)
})

test('a later deny takes precedence over an ask', async t => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const seen: string[] = []
  await kernel.load(hookPlugin('guard', ctx => {
    ctx.hooks.register({ event: 'preToolUse', priority: 1, handle: () => {
      seen.push('ask')
      return { decision: 'ask', reason: 'Check first' }
    } })
    ctx.hooks.register({ event: 'preToolUse', priority: 2, handle: () => {
      seen.push('deny')
      return { decision: 'deny', reason: 'Stopped' }
    } })
  }))
  await settle()
  assert.deepEqual(await kernel.runHooks({ event: 'preToolUse', scope: {} }), { decision: 'deny', reason: 'Stopped' })
  assert.deepEqual(seen, ['ask', 'deny'])
})
