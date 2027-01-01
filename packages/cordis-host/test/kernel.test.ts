import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId, type ExtensionEvent, type ScopeQuery } from '@harnessdesk/protocol'

import { ExtensionKernel, parseManifest, setBrowserEngine, type HarnessContext, type HarnessPlugin } from '../src/index.js'

/**
 * The extension kernel, exercised through the real Cordis runtime.
 *
 * These tests are the evidence for the kernel decision: they assert the lifecycle
 * properties that justify depending on Cordis rather than reimplementing it.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

for (const entry of ['automatic', 'chip'] as const) {
  test(`${entry} context scopes workspace capabilities to concurrent host-admitted checkouts`, async (t) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-context-admission-')))
    const roots = ['desk', 'team-a', 'team-b'].map((name) => join(base, name))
    for (const [i, root] of roots.entries()) {
      await mkdir(root)
      await writeFile(join(root, 'marker.txt'), String(i))
    }
    const kernel = new ExtensionKernel()
    t.after(async () => { await kernel.dispose(); await rm(base, { recursive: true, force: true }) })
    kernel.setWorkspace({ root: roots[0]!, branch: 'desk-branch' })
    const callers = [sessionId('team-a'), sessionId('team-b')]
    kernel.setShellWorkspaceResolver(async (scope) => roots[callers.indexOf(scope.sessionId!) + 1])
    let arrived = 0
    let release = (): void => {}
    const together = new Promise<void>((resolve) => { release = resolve })
    let context: HarnessContext | undefined
    await kernel.load({
      manifest: { id: 'context-admission', name: 'Context admission', permissions: { shell: true, workspace: { read: true, write: false } } },
      plugin: {
        name: 'context-admission', inject: ['context', 'workspace', 'fs', 'shell'],
        apply(ctx: HarnessContext) {
          context = ctx
          ctx.context.register({
            label: 'Location', ...(entry === 'chip' ? { chip: { description: 'Fixture context' } } : {}),
            resolve: async (scope: ScopeQuery) => {
              if (++arrived === 2) release()
              await together
              return JSON.stringify({
                root: ctx.workspace.root, branch: ctx.workspace.branch, query: scope.workspaceRoot,
                marker: await ctx.fs.read('marker.txt'),
                cwd: (await ctx.shell.run(process.execPath, ['-e', 'process.stdout.write(process.cwd())'])).stdout,
                deskDenied: await ctx.fs.read(join(roots[0]!, 'marker.txt')).then(() => false, () => true),
              })
            },
          })
        },
      },
    })
    await settle()
    const contribution = kernel.list('context')[0]!
    const results = await Promise.all(callers.map((caller, i) => {
      const scope = { runtime: runtimeId('fixture'), sessionId: caller, workspaceRoot: roots[2 - i]! }
      return entry === 'chip' ? kernel.resolveOne(contribution.id, undefined, scope)
        : kernel.resolveContext(scope).then((rows) => rows[0])
    }))
    for (const [i, result] of results.entries()) {
      assert.deepEqual(JSON.parse(result?.text ?? 'null'), {
        root: roots[i + 1], branch: null, query: roots[i + 1], marker: String(i + 1), cwd: roots[i + 1], deskDenied: true,
      }, 'a caller hint cannot select the workspace or widen its filesystem permission gate')
    }
    assert.equal(context!.workspace.root, roots[0], 'the desk workspace is unchanged after both resolutions')
    assert.equal(context!.workspace.branch, 'desk-branch')
  })
}

for (const entry of ['tool', 'chip', 'automatic'] as const) {
  test(`workspace-scoped ${entry} matches an opened alias after host shell admission`, async (t) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-workspace-scope-')))
    const project = join(base, 'project')
    const alias = join(base, 'alias')
    const other = join(base, 'other')
    await Promise.all([mkdir(project), mkdir(other)])
    await symlink(project, alias)
    const kernel = new ExtensionKernel()
    t.after(async () => { await kernel.dispose(); await rm(base, { recursive: true, force: true }) })
    kernel.setWorkspace({ root: alias, branch: null })
    let admitted = project
    kernel.setShellWorkspaceResolver(async () => admitted)
    await kernel.load({
      manifest: { id: 'aliased', name: 'Aliased', permissions: { shell: true, workspace: { read: true, write: false } } },
      plugin: {
        name: 'aliased', inject: ['tools', 'context', 'workspace', 'shell'],
        apply(ctx: HarnessContext) {
          const scope = { kind: 'workspace' as const, root: ctx.workspace.root! }
          const where = async (query: { workspaceRoot?: string }) => query.workspaceRoot + '\n' +
            (await ctx.shell.run(process.execPath, ['-e', 'process.stdout.write(process.cwd())'])).stdout
          ctx.tools.register({ name: 'where', description: '', inputSchema: {}, scope, execute: (_, query) => where(query) })
          ctx.context.register({ label: 'Chip', chip: { description: 'Fixture context' }, scope, resolve: where })
          ctx.context.register({ label: 'Automatic', scope, resolve: where })
        },
      },
    })
    await settle()
    const query = { workspaceRoot: alias }
    const tool = kernel.list('tool', query)[0]!
    const chip = kernel.list('context', query).find((one) => one.chip)!
    const expected = project + '\n' + project
    const resolve = async (scope = query) => {
      if (entry === 'tool') return kernel.invokeTool(tool.id, {}, scope)
      if (entry === 'chip') return kernel.resolveOne(chip.id, undefined, scope)
      return kernel.resolveContext(scope)
    }
    const answer = entry === 'tool' ? { ok: true, content: [{ type: 'text', text: expected }] }
      : entry === 'chip' ? { label: 'Chip', text: expected } : [{ label: 'Automatic', text: expected }]
    assert.deepEqual(await resolve(), answer)
    assert.deepEqual(await resolve({ workspaceRoot: other }), answer, 'caller hints cannot replace host admission')
    assert.deepEqual(tool.scope, { kind: 'workspace', root: project }, 'registration captures the canonical scope')
    assert.deepEqual(kernel.list('tool', { workspaceRoot: project }), [tool])
    assert.deepEqual(kernel.list('tool', { workspaceRoot: other }), [])
    admitted = other
    await rm(alias)
    await symlink(other, alias)
    const refused = entry === 'tool' ? { ok: false, error: 'That tool is not available in this scope.' } : entry === 'chip' ? null : []
    assert.deepEqual(await resolve(), refused, 'retargeting an alias cannot move a registered scope')
    assert.deepEqual(kernel.list('tool', query), [])
  })
}

const echoTool: HarnessPlugin = {
  manifest: { id: 'echo', name: 'Echo' },
  plugin: {
    name: 'echo',
    inject: ['tools'],
    apply(ctx: any) {
      ctx.tools.register({
        name: 'echo',
        title: 'Echo',
        description: 'Returns what it was given.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        execute: (args: { text: string }) => `echo: ${args.text}`,
      })
    },
  },
}

test('a plugin loads, registers a tool, and the registry exposes it', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())

  await kernel.load(echoTool)
  await settle()

  const tools = kernel.list('tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0]?.name, 'echo')
  assert.equal(tools[0]?.title, 'Echo', 'keeps the plugin-authored row label in the capability record')
  assert.equal(tools[0]?.namespace, 'echo#1', 'namespaced by owning plugin instance')

  const plugins = kernel.plugins()
  assert.equal(plugins[0]?.state.type, 'active')
  assert.deepEqual(plugins[0]?.injects, ['tools'])
})

test('a manifest’s toolsDescription reaches every tool it registers as the namespace description', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const said = 'Echoes for this conversation. Use these tools to hear text back.'
  await kernel.load({ ...echoTool, manifest: { id: 'said', name: 'Said', toolsDescription: said } })
  await kernel.load(echoTool)
  await settle()

  const byPlugin = new Map(kernel.list('tool').map((tool) => [tool.owner.split('#')[0], tool]))
  assert.equal(byPlugin.get('said')?.namespaceDescription, said)
  assert.equal(byPlugin.get('echo')?.namespaceDescription, undefined, 'a plugin that says nothing leaves the runtime its own fallback')

  // An installed plugin says it in its manifest file; a blank one says nothing.
  const at = { path: '/p/harnessdesk.plugin.json', directory: '/p', source: { kind: 'local' as const, path: '/p' } }
  assert.equal(parseManifest({ id: 'demo', name: 'Demo', toolsDescription: `  ${said}  ` }, at).manifest.toolsDescription, said)
  assert.equal(parseManifest({ id: 'demo', name: 'Demo', toolsDescription: '   ' }, at).manifest.toolsDescription, undefined)
  assert.equal(parseManifest({ id: 'demo', name: 'Demo', toolsDescription: 42 }, at).manifest.toolsDescription, undefined)
})

test('disposing the kernel stops the host services too, so the browser is closed', async (t) => {
  /* The browser service's shutdown ends the CDP connection and removes a
     profile that was never meant to be kept. It is an effect on the service's
     own scope, and the kernel used to stop only the plugins. */
  let closed = 0
  let release = (): void => {}
  /* The close finishes only when this test lets it, so the assertion is about
     *waiting* rather than about timing.

     Measured, all three ways. A fake that counts immediately passes either
     way. A fake that yields a microtask first — what round 3 suggested — also
     passes with the promise discarded, because `dispose()`'s own awaits drain
     the microtask queue before the assertion runs. A `setTimeout` does catch
     it, but only by assuming 0ms lands after whatever else dispose does, which
     is a race to lose on a loaded machine. Releasing the close by hand asks
     the question directly instead: is dispose still pending while the close is
     in flight (round 3 of #244)? */
  const closing = new Promise<void>((resolve) => {
    release = resolve
  })
  setBrowserEngine({
    ensure: () => Promise.reject(new Error('nothing drives this engine')),
    close: async () => {
      await closing
      closed += 1
    },
  })
  t.after(() => {
    release()
    setBrowserEngine(null)
  })
  const kernel = new ExtensionKernel()
  await kernel.load(echoTool)
  await settle()
  // The control: the engine is the one installed, and nothing has closed it.
  assert.equal(closed, 0)

  let finished = false
  const done = kernel.dispose().then(() => {
    finished = true
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(finished, false, 'dispose waits for the close it started, rather than only starting it')
  assert.equal(closed, 0)

  release()
  await done
  assert.equal(closed, 1)
  // Once: a second dispose has nothing left to stop.
  await kernel.dispose()
  assert.equal(closed, 1)
})

test('invoking a plugin tool returns its result', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(echoTool)
  await settle()

  const tool = kernel.list('tool')[0]!
  const result = await kernel.invokeTool(tool.id, { text: 'hi' }, {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok && result.content, [{ type: 'text', text: 'echo: hi' }])
})

test('unloading a plugin withdraws its contributions automatically', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(echoTool)
  await settle()
  assert.equal(kernel.list('tool').length, 1)

  // The plugin registers no teardown code; Cordis effect tracking does it.
  await kernel.unload('echo')
  await settle()
  assert.equal(kernel.list('tool').length, 0, 'no ghost tools survive the unload')
  assert.equal(kernel.plugins().length, 0)
})

test('a plugin waiting on a missing service stays pending, then starts when it appears', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())

  let applied = 0
  await kernel.load({
    manifest: { id: 'needs-db', name: 'Needs DB' },
    plugin: {
      name: 'needs-db',
      inject: ['database'],
      apply() {
        applied += 1
      },
    },
  })
  await settle()

  assert.equal(applied, 0, 'did not run without its dependency')
  const pending = kernel.plugins()[0]
  assert.equal(pending?.state.type, 'pending')
  assert.deepEqual(
    pending?.state.type === 'pending' ? pending.state.waitingFor : [],
    ['database'],
    'the UI can say what it is waiting for',
  )

  // Provide the service from another plugin.
  const provider = await kernel.load({
    manifest: { id: 'db', name: 'Database' },
    plugin: {
      name: 'db',
      apply(ctx: any) {
        ctx.provide('database', { query: () => [] })
      },
    },
  })
  assert.ok(provider)
  await settle()
  assert.equal(applied, 1, 'started on its own once the dependency existed')

  // And unloads again when the dependency disappears.
  await kernel.unload('db')
  await settle()
  const after = kernel.plugins().find((entry) => entry.identity.id === 'needs-db')
  assert.equal(after?.state.type, 'pending', 'dependents unload when a service vanishes')
})

test('contributions are grouped by owner and revised as a set', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())

  const events: ExtensionEvent[] = []
  kernel.subscribe((event) => events.push(event))

  await kernel.load({
    manifest: { id: 'multi', name: 'Multi' },
    plugin: {
      name: 'multi',
      inject: ['tools'],
      apply(ctx: any, config: { count?: number }) {
        for (let index = 0; index < (config?.count ?? 2); index += 1) {
          ctx.tools.register({
            name: `tool_${index}`,
            description: 'x',
            inputSchema: { type: 'object' },
            execute: () => 'ok',
          })
        }
      },
    },
    config: { count: 2 },
  })
  await settle()
  assert.equal(kernel.list('tool').length, 2)

  const before = kernel.plugins()[0]!.revision
  await kernel.reconfigure('multi', { count: 3 })
  await settle()

  assert.equal(kernel.list('tool').length, 3)
  assert.ok(kernel.plugins()[0]!.revision > before, 'revision advanced')

  const swaps = events.filter((event) => event.type === 'contributions/changed')
  const last = swaps[swaps.length - 1]
  assert.equal(
    last?.type === 'contributions/changed' && last.contributions.length,
    3,
    'the whole set is announced at once, never half a plugin',
  )
})

test('scope narrows which contributions are in force', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())

  const session = sessionId('s1')
  await kernel.load({
    manifest: { id: 'scoped', name: 'Scoped' },
    plugin: {
      name: 'scoped',
      inject: ['tools'],
      apply(ctx: any) {
        ctx.tools.register({
          name: 'everywhere',
          description: '',
          inputSchema: {},
          execute: () => 'ok',
        })
        ctx.tools.register({
          name: 'only_here',
          description: '',
          inputSchema: {},
          scope: { kind: 'session', sessionId: session },
          execute: () => 'ok',
        })
        ctx.tools.register({
          name: 'only_codex',
          description: '',
          inputSchema: {},
          scope: { kind: 'agent', runtime: runtimeId('codex') },
          execute: () => 'ok',
        })
      },
    },
  })
  await settle()

  assert.deepEqual(kernel.list('tool', {}).map((t) => t.name), ['everywhere'])
  assert.deepEqual(
    kernel.list('tool', { sessionId: session }).map((t) => t.name).sort(),
    ['everywhere', 'only_here'],
  )
  assert.deepEqual(
    kernel.list('tool', { runtime: runtimeId('codex') }).map((t) => t.name).sort(),
    ['everywhere', 'only_codex'],
  )
})

test('a throwing tool fails the call without taking the kernel down', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'bad', name: 'Bad' },
    plugin: {
      name: 'bad',
      inject: ['tools'],
      apply(ctx: any) {
        ctx.tools.register({
          name: 'explode',
          description: '',
          inputSchema: {},
          execute: () => {
            throw new Error('boom')
          },
        })
      },
    },
  })
  await settle()

  const result = await kernel.invokeTool(kernel.list('tool')[0]!.id, {}, {})
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.error : '', /boom/)
  assert.equal(kernel.plugins()[0]?.state.type, 'active', 'the plugin is still running')
})

test('disabling keeps the plugin listed but stops its contributions', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(echoTool)
  await settle()

  await kernel.setEnabled('echo', false)
  await settle()
  assert.equal(kernel.list('tool').length, 0)
  assert.equal(kernel.plugins().length, 1, 'still listed, so it can be switched back on')
  assert.equal(kernel.plugins()[0]?.enabled, false)

  await kernel.setEnabled('echo', true)
  await settle()
  assert.equal(kernel.list('tool').length, 1)
})

test('a chip provider can resolve to an image beside its text; auto context never rides it', async (t) => {
  const screenshotChip: HarnessPlugin = {
    manifest: { id: 'shot', name: 'Shot' },
    plugin: {
      name: 'shot',
      inject: ['context'],
      apply(ctx: any) {
        ctx.context.register({
          label: 'Current page screenshot',
          form: 'resource',
          chip: { description: 'A picture.' },
          resolve: () => ({
            text: 'The browser is on Example.',
            image: { dataUrl: 'data:image/png;base64,AAAA', name: 'Example' },
          }),
        })
      },
    },
  }
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(screenshotChip)
  await settle()

  const contribution = kernel.list('context')[0]!
  const resolved = await kernel.resolveOne(contribution.id, undefined, {})
  assert.equal(resolved?.text, 'The browser is on Example.')
  assert.equal(resolved?.image?.dataUrl, 'data:image/png;base64,AAAA')
  assert.equal(resolved?.image?.name, 'Example')

  // A chip is attached on purpose; the every-turn collection skips it, so
  // an image can never ride a turn uninvited.
  assert.deepEqual(await kernel.resolveContext({}), [])
})

test('a chip scoped to one conversation is not resolved for another', async (t) => {
  /* `list` has applied a contribution's scope since it existed, but resolving
     one by id did not look at it — so a chip nothing should have offered
     answered anyway, for whichever conversation asked. */
  const scoped: HarnessPlugin = {
    manifest: { id: 'scoped', name: 'Scoped' },
    plugin: {
      name: 'scoped',
      inject: ['context'],
      apply(ctx: any) {
        ctx.context.register({
          label: 'Only in s1',
          form: 'resource',
          chip: { description: 'One conversation.' },
          scope: { kind: 'session', sessionId: sessionId('s1') },
          resolve: () => 'what s1 has been doing',
        })
      },
    },
  }
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(scoped)
  await settle()

  const contribution = kernel.list('context', { sessionId: sessionId('s1') })[0]
  assert.ok(contribution, 'listed for the conversation it is scoped to')
  assert.deepEqual(kernel.list('context', { sessionId: sessionId('s2') }), [], 'and not for another')

  // The control: asked in scope, it answers.
  const inScope = await kernel.resolveOne(contribution.id, undefined, { sessionId: sessionId('s1') })
  assert.equal(inScope?.text, 'what s1 has been doing')

  assert.equal(
    await kernel.resolveOne(contribution.id, undefined, { sessionId: sessionId('s2') }),
    null,
    'another conversation gets nothing, not s1 state',
  )
})

test('entering the folder that is open is being in the open workspace, however it was opened, and another one of its project is not', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-enter-open-')))
  const project = join(base, 'project'), inner = join(project, 'inner'), alias = join(base, 'alias')
  await mkdir(inner, { recursive: true })
  await symlink(project, alias)
  const kernel = new ExtensionKernel()
  t.after(async () => { await kernel.dispose(); await rm(base, { recursive: true, force: true }) })
  await kernel.load({
    manifest: { id: 'enter-probe', name: 'Enter probe', permissions: { workspace: { read: true, write: false } } },
    plugin: { name: 'enter-probe', inject: ['tools', 'workspace'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'where', description: '', inputSchema: {}, execute: () => JSON.stringify([ctx.workspace.root, ctx.workspace.branch]) })
    } },
  })
  await settle()
  const where = async () => {
    const said = await kernel.invokeTool(kernel.list('tool')[0]!.id, {}, { runtime: runtimeId('fixture'), sessionId: sessionId('chat') })
    return said.ok && said.content[0]?.type === 'text' ? JSON.parse(said.content[0].text) : said
  }
  kernel.setShellWorkspaceResolver(async () => ({ root: project, enterCheckout: true }))
  kernel.setWorkspace({ root: alias, real: project, branch: 'main', admitted: [project] })
  assert.deepEqual(await where(), [alias, 'main'])
  // The window goes to a folder further in: the same checkout, and not where the conversation is.
  kernel.setWorkspace({ root: inner, real: inner, branch: 'main', admitted: [project] })
  assert.deepEqual(await where(), [project, null])
})

test('host checkout mode stays out of the frozen scopes plugins receive', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-checkout-mode-')))
  const desk = join(base, 'desk')
  const checkout = join(base, 'checkout')
  await Promise.all([mkdir(desk), mkdir(checkout)])
  const kernel = new ExtensionKernel()
  t.after(async () => { await kernel.dispose(); await rm(base, { recursive: true, force: true }) })
  kernel.setWorkspace({ root: desk, branch: 'desk-branch' })
  kernel.setShellWorkspaceResolver(async () => ({ root: checkout, enterCheckout: true }))
  const received: ScopeQuery[] = []
  await kernel.load({
    manifest: { id: 'checkout-scope-probe', name: 'Checkout scope probe', permissions: { workspace: { read: true, write: false } } },
    plugin: {
      name: 'checkout-scope-probe', inject: ['tools', 'context', 'workspace'],
      apply(ctx: HarnessContext) {
        const describe = (scope: ScopeQuery) => {
          received.push(scope)
          return JSON.stringify({ root: ctx.workspace.root, branch: ctx.workspace.branch })
        }
        ctx.tools.register({ name: 'where', description: '', inputSchema: {}, execute: (_args, scope) => describe(scope) })
        ctx.context.register({ label: 'Chip', chip: { description: 'Fixture' }, resolve: (scope) => describe(scope) })
        ctx.context.register({ label: 'Automatic', resolve: (scope) => describe(scope) })
      },
    },
  })
  await settle()

  const tool = kernel.list('tool')[0]!
  const chip = kernel.list('context').find((entry) => entry.label === 'Chip')!
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('checkout-seat') }
  assert.equal((await kernel.invokeTool(tool.id, {}, scope)).ok, true)
  assert.equal((await kernel.resolveOne(chip.id, undefined, scope))?.text, JSON.stringify({ root: checkout, branch: null }))
  assert.deepEqual(await kernel.resolveContext(scope), [{ label: 'Automatic', text: JSON.stringify({ root: checkout, branch: null }) }])
  assert.equal(received.length, 3)
  assert.ok(received.every((query) => !Object.hasOwn(query, 'enterCheckout')))
  assert.ok(received.every(Object.isFrozen))
})

test('a tool scoped to one conversation is refused when invoked out of scope (#303)', async (t) => {
  const scopedTool: HarnessPlugin = {
    manifest: { id: 'scoped-tool', name: 'Scoped Tool' },
    plugin: {
      name: 'scoped-tool',
      inject: ['tools'],
      apply(ctx: any) {
        ctx.tools.register({
          name: 'session_only',
          description: 'A tool for s1 only',
          inputSchema: {},
          scope: { kind: 'session', sessionId: sessionId('s1') },
          execute: () => 'executed in s1',
        })
      },
    },
  }
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(scopedTool)
  await settle()

  const tool = kernel.list('tool', { sessionId: sessionId('s1') })[0]
  assert.ok(tool, 'tool is listed for s1')
  assert.deepEqual(kernel.list('tool', { sessionId: sessionId('s2') }), [], 'tool is not listed for s2')

  // Control: in-scope invocation succeeds
  const inScope = await kernel.invokeTool(tool.id, {}, { sessionId: sessionId('s1') })
  assert.equal(inScope.ok, true)
  assert.deepEqual(inScope.ok && inScope.content, [{ type: 'text', text: 'executed in s1' }])

  // Out-of-scope invocation is refused
  const outOfScope = await kernel.invokeTool(tool.id, {}, { sessionId: sessionId('s2') })
  assert.equal(outOfScope.ok, false)
  assert.match(outOfScope.ok === false ? outOfScope.error : '', /not available in this scope/i)
})
