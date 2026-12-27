import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ExtensionKernel, type PluginManifest } from '@harnessdesk/cordis-host'
import type { AgentEvent, CapabilityRegistry } from '@harnessdesk/protocol'

import { ToolProjection } from '../src/capabilities.js'
import { CodexRuntime } from '../src/index.js'
import { testProcessEnv } from './fixtures/test-process-env.js'

/**
 * The extension plane meeting the agent plane.
 *
 * End-to-end evidence for the kernel decision: a Cordis plugin's tool reaches Codex and its
 * result comes back, with no Codex fork and nothing Cordis-shaped crossing into
 * the runtime. The fixture reports what it observed through `warning`
 * notifications, which the adapter maps to `notice` events.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))
const settle = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const notices = (events: readonly AgentEvent[]): string[] =>
  events.filter((event) => event.type === 'notice').map((event) => event.message)

const waitFor = async (
  check: () => boolean,
  label: string,
  timeoutMs = 8_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await settle(15)
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Ctx = any

const loadPlugin = async (
  kernel: ExtensionKernel,
  id: string,
  apply: (ctx: Ctx) => void,
  permissions?: PluginManifest['permissions'],
): Promise<void> => {
  await kernel.load({
    manifest: { id, name: id, ...(permissions ? { permissions } : {}) },
    plugin: { name: id, inject: ['tools', 'hooks', 'context'], apply },
  })
  await settle()
}

const start = async (
  kernel: CapabilityRegistry,
  mode = 'dynamic-tools',
): Promise<{ runtime: CodexRuntime; events: AgentEvent[] }> => {
  const runtime = new CodexRuntime({
    binaryPath: FAKE,
    capabilities: kernel,
    env: testProcessEnv({ FAKE_CODEX_MODE: mode }),
  })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return { runtime, events }
}

test('plugin tools are declared to Codex when a thread starts', async (t) => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({
      name: 'shout',
      description: 'Uppercases its input.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      execute: (args: { text: string }) => args.text.toUpperCase(),
    })
  })

  const { runtime, events } = await start(kernel)
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })

  await runtime.createSession({ cwd: '/w' })
  await waitFor(() => notices(events).some((m) => m.startsWith('TOOLS_DECLARED')), 'the declaration')

  const declared = notices(events).find((m) => m.startsWith('TOOLS_DECLARED'))
  assert.match(declared ?? '', /hd_demo\/shout/, 'namespaced by plugin, with the instance suffix stripped')
})

test('a namespace is described by its plugin’s toolsDescription, or says whose tools they are', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const said = "This conversation's browser. Use these tools for any task that opens, reads, tests or operates a web page, including localhost."
  const tool = (name: string) => (ctx: Ctx) => ctx.tools.register({
    name, description: `${name} does one thing.`, inputSchema: { type: 'object' }, execute: () => 'done',
  })
  await kernel.load({ manifest: { id: 'pages', name: 'Pages', toolsDescription: said }, plugin: { name: 'pages', inject: ['tools'], apply: (ctx: Ctx) => { tool('pages_open')(ctx); tool('pages_read')(ctx) } } })
  await kernel.load({ manifest: { id: 'quiet', name: 'Quiet' }, plugin: { name: 'quiet', inject: ['tools'], apply: tool('hush') } })
  await settle()

  const declared = new ToolProjection().build(kernel, {})
  const described = Object.fromEntries(declared.map((spec) => [spec.name, spec.type === 'namespace' ? spec.description : null]))
  assert.deepEqual(described, {
    hd_pages: said,
    hd_quiet: 'Tools contributed by the quiet#2 plugin.',
  })
})

test('a plugin whose id is a namespace Codex reserves still gets its tools declared', async (t) => {
  // Codex refuses thread/start when a dynamic tool namespace lands on `web`,
  // `computer`, `container` or `browser` — verified against 0.149.0. The
  // built-in web plugin is exactly this case, and the fake refuses the same way.
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'web', (ctx) => {
    ctx.tools.register({
      name: 'fetch_url',
      description: 'Fetches a page.',
      inputSchema: { type: 'object' },
      execute: () => 'ok',
    })
  })
  const { runtime, events } = await start(kernel)
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })
  await runtime.createSession({ cwd: '/w' })
  await waitFor(() => notices(events).some((m) => m.startsWith('TOOLS_DECLARED')), 'the declaration')
  assert.match(notices(events).find((m) => m.startsWith('TOOLS_DECLARED')) ?? '', /hd_web\/fetch_url/)
})

test('Codex calls a plugin tool and gets its result back', async (t) => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({
      name: 'shout',
      description: 'Uppercases its input.',
      inputSchema: { type: 'object' },
      execute: (args: { text: string }) => args.text.toUpperCase(),
    })
  })

  const { runtime, events } = await start(kernel)
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })

  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'use the tool' }])

  await waitFor(() => notices(events).some((m) => m.startsWith('TOOL_ANSWER')), 'the tool answer')
  const answer = notices(events).find((m) => m.startsWith('TOOL_ANSWER'))
  assert.match(answer ?? '', /success=true/)
  assert.match(answer ?? '', /FROM CODEX/, 'the plugin actually ran and uppercased the argument')
})

for (const end of ['request', 'item'] as const) {
  test(`Codex ending the dynamic tool ${end} ends the call while its turn is still live`, async t => {
    const kernel = new ExtensionKernel()
    await loadPlugin(kernel, 'demo', ctx => {
      ctx.tools.register({ name: 'inspect_fixture', description: 'Inspect', inputSchema: {}, execute: () => 'ordinary call' })
    })
    let calls = 0
    let life: AbortSignal | undefined
    const managed = Object.assign(kernel, {
      handlesToolHooks: true as const,
      async invokeToolWithSignal(_id: unknown, _args: unknown, _scope: unknown, signal: AbortSignal) {
        calls++
        life = signal
        if (signal && !signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        return { ok: false as const, error: 'Call ended.' }
      },
    })
    const { runtime, events } = await start(managed, `dynamic-tools-end-${end}`)
    t.after(async () => { await runtime.dispose(); await kernel.dispose() })
    const session = await runtime.createSession({ cwd: '/w' })
    await session.send([{ type: 'text', text: 'use the tool' }])
    await waitFor(() => calls === 1 || notices(events).some(message => message.startsWith('TOOL_ANSWER')), 'the dynamic call')
    assert.ok(life, 'the dynamic tool received a call-specific signal')
    assert.equal(life.aborted, false)
    await runtime.readSession(session.id)
    assert.equal(life.aborted, true)
    assert.ok(!events.some(event => event.type === 'turn/completed'))
    await runtime.readSession(session.id)
    assert.ok(!notices(events).some(message => message.startsWith('TOOL_ANSWER')))
  })
}

for (const [mode, errorField] of [
  ['dynamic-tools', 'body'],
  ['dynamic-tools-structured', 'errorMessage'],
] as const) {
  test(`a preToolUse veto uses the error format advertised by ${mode}`, async (t) => {
    const kernel = new ExtensionKernel()
    let executed = false
    await loadPlugin(kernel, 'demo', (ctx) => {
      ctx.tools.register({
        name: 'shout',
        description: '',
        inputSchema: {},
        execute: () => {
          executed = true
          return 'ran'
        },
      })
      ctx.hooks.register({
        event: 'preToolUse',
        handle: () => ({ decision: 'deny', reason: 'blocked by policy' }),
      })
    })

    const { runtime, events } = await start(kernel, mode)
    t.after(async () => {
      await runtime.dispose()
      await kernel.dispose()
    })

    const session = await runtime.createSession({ cwd: '/w' })
    await session.send([{ type: 'text', text: 'go' }])

    await waitFor(() => notices(events).some((m) => m.startsWith('TOOL_ANSWER')), 'the refusal')
    const answer = notices(events).find((m) => m.startsWith('TOOL_ANSWER'))
    assert.equal(answer, `TOOL_ANSWER success=false ${errorField}=blocked by policy`)
    assert.equal(executed, false, 'the tool body never ran')
  })
}

test('the adapter leaves pre-tool and post-tool checks to a managing registry', async t => {
  const kernel = new ExtensionKernel()
  let pre = 0, post = 0, calls = 0, explicitChecks = 0
  await loadPlugin(kernel, 'demo', ctx => {
    ctx.tools.register({ name: 'shout', description: '', inputSchema: {}, execute: () => { calls++; return 'checked' } })
  })
  const registry: CapabilityRegistry = {
    handlesToolHooks: true,
    list: kernel.list.bind(kernel),
    plugins: kernel.plugins.bind(kernel),
    resolveContext: kernel.resolveContext.bind(kernel),
    subscribe: kernel.subscribe.bind(kernel),
    runHooks: async () => { explicitChecks++; return { decision: 'allow' } },
    invokeTool: async (id, args, scope) => {
      pre++
      const result = await kernel.invokeTool(id, args, scope)
      post++
      return result
    },
  }
  const { runtime, events } = await start(registry)
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  await waitFor(() => notices(events).some(message => message.startsWith('TOOL_ANSWER')), 'the tool answer')
  assert.deepEqual([pre, post, calls, explicitChecks], [1, 1, 1, 0])
})

test('an unresolved hook ask refuses the tool with a plain reply', async (t) => {
  const kernel = new ExtensionKernel()
  let calls = 0
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({
      name: 'shout', description: '', inputSchema: {},
      execute: () => { calls++; return 'ran' },
    })
    ctx.hooks.register({
      event: 'preToolUse',
      handle: () => ({ decision: 'ask', reason: 'Please check first' }),
    })
  })
  const { runtime, events } = await start(kernel)
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  await waitFor(() => notices(events).some(message => message.startsWith('TOOL_ANSWER')), 'the refusal')
  const answer = notices(events).find(message => message.startsWith('TOOL_ANSWER'))
  assert.match(answer ?? '', /success=false.*The person did not allow .*shout\./)
  assert.equal(calls, 0)
})

test('a tool from an unloaded plugin fails with a readable explanation', async (t) => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({ name: 'shout', description: '', inputSchema: {}, execute: () => 'ok' })
  })

  const { runtime, events } = await start(kernel)
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })

  const session = await runtime.createSession({ cwd: '/w' })
  // The thread was created with the tool declared; removing the plugin now
  // leaves Codex able to call something that no longer exists.
  await kernel.unload('demo')
  await settle()

  await session.send([{ type: 'text', text: 'go' }])
  await waitFor(() => notices(events).some((m) => m.startsWith('TOOL_ANSWER')), 'the failure')
  const answer = notices(events).find((m) => m.startsWith('TOOL_ANSWER'))
  assert.match(answer ?? '', /success=false/)
  assert.match(answer ?? '', /reloaded or removed/, 'says why, rather than a bare error')
})

test('an open thread says which plugin tools the desk has that it was never offered', async (t) => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({ name: 'shout', description: '', inputSchema: {}, execute: () => 'ok' })
    ctx.tools.register({ name: 'held_back', description: '', inputSchema: {}, execute: () => 'ok' })
  })
  const { runtime } = await start(kernel)
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })

  // Codex takes its tools once, at thread/start: a tool the desk withholds
  // from this conversation was never offered, and never becomes missing.
  const session = await runtime.createSession({ cwd: '/w', withheldTools: ['held_back'] })
  assert.deepEqual(session.unofferedTools?.(), [], 'what it was offered is what the desk has')

  await loadPlugin(kernel, 'quiet', () => {})
  assert.deepEqual(session.unofferedTools?.(), [], 'a plugin with no tools adds nothing an agent could call')

  await loadPlugin(kernel, 'late', (ctx) => {
    ctx.tools.register({ name: 'wave', description: '', inputSchema: {}, execute: () => 'ok' })
  })
  assert.deepEqual(session.unofferedTools?.(), ['hd_late/wave'], 'a plugin installed while the thread is open does not reach it')

  // A removed tool is not missing: a call to it is answered with why it failed.
  await kernel.unload('demo')
  await settle()
  assert.deepEqual(session.unofferedTools?.(), ['hd_late/wave'])

  await kernel.unload('late')
  await settle()
  assert.deepEqual(session.unofferedTools?.(), [], 'back within what it was offered')

  // A thread opened again keeps what Codex gave it; what the desk has as it
  // opens here is the line a later install is measured from.
  await loadPlugin(kernel, 'early', (ctx) => {
    ctx.tools.register({ name: 'bow', description: '', inputSchema: {}, execute: () => 'ok' })
  })
  await session.close()
  const resumed = await runtime.resumeSession(session.id)
  assert.deepEqual(resumed.unofferedTools?.(), [], 'nothing was installed while it was open')
  await loadPlugin(kernel, 'later', (ctx) => {
    ctx.tools.register({ name: 'nod', description: '', inputSchema: {}, execute: () => 'ok' })
  })
  assert.deepEqual(resumed.unofferedTools?.(), ['hd_later/nod'])
})

test('a session with no extension kernel behaves exactly as before', async (t) => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, env: testProcessEnv({ FAKE_CODEX_MODE: 'dynamic-tools' }) })
  t.after(() => runtime.dispose())
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))

  await runtime.createSession({ cwd: '/w' })
  await waitFor(() => notices(events).some((m) => m.startsWith('TOOLS_DECLARED')), 'the declaration')
  assert.match(
    notices(events).find((m) => m.startsWith('TOOLS_DECLARED')) ?? '',
    /\(none\)/,
    'the two planes stay independent',
  )
})

test('context contributions are folded into the turn, not exposed as tools', async (t) => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'conventions', (ctx) => {
    ctx.context.register({ label: 'Repo conventions', resolve: () => 'Always use tabs.' })
  })

  const { runtime } = await start(kernel, 'turn')
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })

  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'do the thing' }])
  await settle(200)

  // Nothing was registered as a tool; the material reaches the model as input.
  assert.equal(kernel.list('tool').length, 0)
  assert.equal(kernel.list('context').length, 1)
})

/** Every request the session writes to the app-server, by method, while the test runs. */
const requestsOf = (session: unknown, t: { after: (fn: () => void) => void }): string[] => {
  const server = (session as { deps: { server: { request: (method: string, ...rest: unknown[]) => Promise<unknown> } } }).deps.server
  const original = server.request
  const seen: string[] = []
  server.request = function (this: unknown, method: string, ...rest: unknown[]) {
    seen.push(method)
    return original.call(this, method, ...rest)
  }
  t.after(() => { server.request = original })
  return seen
}

test('round 5: a send withdrawn while its context resolves writes no turn/start, once the context is let go', async (t) => {
  const kernel = new ExtensionKernel()
  let holding = false
  let release!: () => void
  let resolving!: () => void
  const resolved = new Promise<void>((done) => { resolving = done })
  await loadPlugin(kernel, 'slow', (ctx) => {
    ctx.context.register({
      label: 'Held',
      resolve: () => holding
        ? new Promise<string>((done) => { release = () => done('Held context.'); resolving() })
        : 'Held context.',
    })
  })
  const { runtime } = await start(kernel, 'turn')
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const session = await runtime.createSession({ cwd: '/w' })
  const seen = requestsOf(session, t)
  const withdraw = new AbortController()
  holding = true
  const sending = session.send([{ type: 'text', text: 'do the thing' }], { recordAs: 'notice', signal: withdraw.signal })
  await resolved
  withdraw.abort(new Error('withdrawn'))
  release()
  await assert.rejects(sending, /withdrawn/)
  await settle(200)
  assert.deepEqual(seen.filter((method) => method === 'turn/start'), [], 'nothing was written once the send was withdrawn')
})

test('round 5: a send withdrawn while the agent accepts it interrupts the turn it started', async (t) => {
  const kernel = new ExtensionKernel()
  const { runtime } = await start(kernel, 'turn')
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const session = await runtime.createSession({ cwd: '/w' })
  const seen = requestsOf(session, t)
  const withdraw = new AbortController()
  const server = (session as unknown as { deps: { server: { request: (method: string, ...rest: unknown[]) => Promise<unknown> } } }).deps.server
  const spy = server.request
  server.request = function (this: unknown, method: string, ...rest: unknown[]) {
    const pending = spy.call(this, method, ...rest)
    if (method === 'turn/start') withdraw.abort(new Error('withdrawn'))
    return pending
  }
  await assert.rejects(session.send([{ type: 'text', text: 'do the thing' }], { signal: withdraw.signal }), /withdrawn/)
  assert.deepEqual(seen.filter((method) => method.startsWith('turn/')), ['turn/start', 'turn/interrupt'], 'the started turn was stopped')
})

test("a sub-agent's call to a plugin tool is its parent thread's: the scope names the conversation the desk opened", async (t) => {
  const kernel = new ExtensionKernel()
  const scopes: unknown[] = []
  await loadPlugin(kernel, 'demo', (ctx) => {
    ctx.tools.register({
      name: 'shout',
      description: 'Uppercases its input.',
      inputSchema: { type: 'object' },
      execute: (args: { text: string }, scope: unknown) => {
        scopes.push(scope)
        return args.text.toUpperCase()
      },
    })
  })
  const { runtime, events } = await start(kernel, 'delegated-tools')
  t.after(async () => {
    await runtime.dispose()
    await kernel.dispose()
  })
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'delegate it' }])
  await waitFor(() => notices(events).some((m) => m.startsWith('TOOL_ANSWER')), 'the tool answer')
  assert.match(notices(events).find((m) => m.startsWith('TOOL_ANSWER')) ?? '', /FROM A SUB-AGENT/)
  assert.deepEqual(
    scopes.map((scope) => String((scope as { sessionId?: unknown }).sessionId)),
    [String(session.id)],
  )
})

test("the managed tool call receives a child signal that ends with the child's turn", async t => {
  const kernel = new ExtensionKernel()
  await loadPlugin(kernel, 'demo', ctx => {
    ctx.tools.register({ name: 'inspect_fixture', description: 'Inspect', inputSchema: {}, execute: () => 'ordinary call' })
  })
  let entered: { scope: Parameters<CapabilityRegistry['invokeTool']>[2]; signal: AbortSignal } | undefined
  const managed = Object.assign(kernel, {
    handlesToolHooks: true as const,
    async invokeDelegatedTool(_id: unknown, _args: unknown, scope: Parameters<CapabilityRegistry['invokeTool']>[2], signal: AbortSignal) {
      entered = { scope, signal }
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      return { ok: false as const, error: 'Child call ended.' }
    },
  })
  const { runtime, events } = await start(managed, 'delegated-tools-completes')
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'delegate it' }])
  await waitFor(() => !!entered || notices(events).some(message => message.startsWith('TOOL_ANSWER')), 'the delegated call')
  assert.ok(entered)
  assert.equal(entered.scope.sessionId, session.id)
  assert.equal(entered.signal.aborted, false)
  await runtime.readSession(session.id)
  await waitFor(() => notices(events).some(message => message.includes('Child call ended.')), 'the cancelled reply')
  assert.equal(entered.signal.aborted, true)
})

for (const [mode, expected] of [
  ['delegated-tools-deep', 'scoped'],
  ['delegated-tools-evicted', 'refused'],
] as const) {
  test(`a ${mode} child is ${expected}`, async (t) => {
    const kernel = new ExtensionKernel()
    let executed = false
    await loadPlugin(kernel, 'demo', (ctx) => {
      ctx.tools.register({
        name: 'shout', description: 'Uppercases its input.', inputSchema: { type: 'object' },
        execute: () => { executed = true; return 'ran' },
      })
    })
    const { runtime, events } = await start(kernel, mode)
    t.after(async () => { await runtime.dispose(); await kernel.dispose() })
    const session = await runtime.createSession({ cwd: '/w' })
    await session.send([{ type: 'text', text: 'delegate it' }])
    // In the eviction case 2,001 registrations precede the tool request on the wire.
    await waitFor(() => notices(events).includes('CHILD_REGISTRATIONS_SENT'), 'the child registrations', 30_000)
    await waitFor(() => notices(events).some((message) => message.startsWith('TOOL_ANSWER')), 'the tool answer')
    const answer = notices(events).find((message) => message.startsWith('TOOL_ANSWER')) ?? ''
    if (expected === 'scoped') {
      assert.match(answer, /success=true/)
      assert.equal(executed, true)
      return
    }
    assert.match(answer, /success=false/)
    assert.equal(executed, false, 'a child without a confirmed root must not run a tool')
  })
}

test('a restarted Codex runtime requires a fresh child registration before protected calls can run', async (t) => {
  const kernel = new ExtensionKernel()
  const executed: string[] = []
  await loadPlugin(kernel, 'desk', (ctx) => {
    for (const name of ['publish', 'merge']) {
      ctx.tools.register({
        name, description: name, inputSchema: { type: 'object' },
        execute: () => { executed.push(name); return `${name} ran` },
      })
    }
  })
  const { runtime, events } = await start(kernel, 'delegated-tools-restart-epoch')
  t.after(async () => { await runtime.dispose(); await kernel.dispose() })
  const root = await runtime.createSession({ cwd: '/w' })
  await root.send([{ type: 'text', text: 'register the child' }])
  await waitFor(() => notices(events).some((message) => message.startsWith('TOOL_ANSWER')), 'the initial rooted call')
  assert.deepEqual(executed, ['publish'], 'the pre-restart child was registered under its root')
  await root.interrupt()

  const saved = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.200.0'
  try {
    const moved = await runtime.checkInstallation()
    assert.equal(moved.changed, true, 'the test finds the upgraded runtime')
    assert.equal(moved.restarted, true, 'the test crosses a real runtime restart')
    const freshRoot = await runtime.createSession({ cwd: '/w' })
    const before = notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length
    await freshRoot.send([{ type: 'text', text: 'call the stale child' }])
    await waitFor(
      () => notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length >= before + 2,
      'the stale child calls',
    )
    const stale = notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).slice(before)
    assert.ok(stale.every((message) => /success=false/.test(message)), 'both protected calls refuse before a fresh child registration')
    assert.deepEqual(executed, ['publish'], 'the stale child executes neither protected call')

    await freshRoot.send([{ type: 'text', text: 'register and call the child again' }])
    await waitFor(
      () => notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length >= before + 4,
      'the freshly registered child calls',
    )
    assert.deepEqual(executed, ['publish', 'publish', 'merge'], 'fresh registration restores the root-scoped calls')
  } finally {
    if (saved === undefined) delete process.env['FAKE_CODEX_VERSION']
    else process.env['FAKE_CODEX_VERSION'] = saved
  }
})

for (const retirement of ['close', 'crash'] as const) {
  test(`a conversation ${retirement} requires fresh delegated registrations after resume`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-codex-delegation-'))
    const version = join(dir, 'version')
    const claims = join(dir, 'servers')
    await writeFile(version, '0.149.0')
    const kernel = new ExtensionKernel()
    const executed: string[] = []
    await loadPlugin(kernel, 'desk', (ctx) => {
      for (const name of ['publish', 'merge']) ctx.tools.register({
        name, description: name, inputSchema: { type: 'object' },
        execute: () => { executed.push(name); return `${name} ran` },
      })
    })
    const runtime = new CodexRuntime({ binaryPath: FAKE, capabilities: kernel,
      env: testProcessEnv({ FAKE_CODEX_MODE: 'delegated-tools-restart-epoch', FAKE_CODEX_VERSION_FILE: version,
        FAKE_CODEX_CLAIMS: claims }) })
    t.after(async () => { await runtime.dispose(); await kernel.dispose(); await rm(dir, { recursive: true, force: true }) })
    const events: AgentEvent[] = []
    runtime.subscribe((event) => events.push(event))
    await runtime.start()
    const root = await runtime.createSession({ cwd: '/w' })
    await root.send([{ type: 'text', text: 'Register the child' }])
    await waitFor(() => notices(events).some((message) => message.startsWith('TOOL_ANSWER')), 'the initial rooted call')
    assert.deepEqual(executed, ['publish'])
    await root.interrupt()
    if (retirement === 'close') await root.close()
    else {
      // The upgrade is on disk before the process dies, so its replacement is the new build.
      await writeFile(version, '0.200.0')
      const pid = (await readFile(claims, 'utf8')).trim().split('\n').map(Number)[0]!
      process.kill(pid, 'SIGKILL')
      await waitFor(() => events.some((event) => event.type === 'session/detached' && event.sessionId === root.id), 'the detached root')
      await waitFor(() => runtime.health().state === 'ready', 'the replacement process')
    }
    const resumed = await runtime.resumeSession(root.id)
    const before = notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length
    await resumed.send([{ type: 'text', text: 'Call the stale child' }])
    await waitFor(() => notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length >= before + 2, 'the stale child calls')
    assert.deepEqual(executed, ['publish'], 'retired registrations cannot authorize calls in the new owner')
    assert.ok(notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).slice(before).every((message) => /success=false/.test(message)))
    await resumed.send([{ type: 'text', text: 'Register the child again' }])
    await waitFor(() => notices(events).filter((message) => message.startsWith('TOOL_ANSWER')).length >= before + 4, 'the fresh child calls')
    assert.deepEqual(executed, ['publish', 'publish', 'merge'])
  })
}
