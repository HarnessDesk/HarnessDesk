import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ExtensionKernel, PermissionGate, answerAppCall, asAppJson, assertAppEventFits, setAppEngine, type AppEngine } from '../src/index.js'
import { NO_PERMISSIONS } from '@harnessdesk/protocol'
import { ManifestError, declaredScreen, parseManifest } from '../src/manifest.js'

/**
 * `ctx.app` behind its grant and its proposal, and the manifest that
 * declares a screen.
 *
 * The page never names the plugin it reaches: the desk does, from the web
 * view the call came from. What these tests hold is the plugin side of that:
 * only a granted plugin can answer, a call reaches only the named plugin's
 * handlers, and what crosses is JSON or nothing.
 */

const context = { path: '/plugins/studio/harnessdesk.plugin.json', directory: '/plugins/studio', source: { kind: 'local' as const, path: '/plugins/studio' } }

test('a screen and its grant are declared together, inside the plugin folder', () => {
  const read = parseManifest({ id: 'studio', permissions: { app: true }, app: { entry: './app/index.html', icon: 'app/icon.svg' } }, context)
  assert.deepEqual(read.manifest.app, { entry: 'app/index.html', icon: 'app/icon.svg' })
  assert.equal(read.manifest.permissions?.app, true)

  // No screen and no grant is the plugin every manifest so far has been.
  assert.equal(parseManifest({ id: 'plain' }, context).manifest.app, undefined)
  assert.equal(parseManifest({ id: 'plain' }, context).manifest.permissions?.app, false)

  const refused = (raw: Record<string, unknown>, pattern: RegExp): void =>
    assert.throws(() => parseManifest({ id: 'studio', ...raw }, context), (error: unknown) => error instanceof ManifestError && pattern.test(error.message))
  refused({ app: { entry: 'app/index.html' } }, /needs permissions\.app/)
  refused({ permissions: { app: true } }, /needs an app/)
  refused({ permissions: { app: true }, app: { entry: '../outside/index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: '/etc/index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: 'app/./index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: 'app\\index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: 'app/index.js' } }, /\.html file/)
  refused({ permissions: { app: true }, app: { entry: 'app/index.html', icon: 'https://example.com/i.svg' } }, /app\.icon/)
  refused({ permissions: { app: true }, app: { entry: 'app/index.html', icon: 'app/icon.gif' } }, /app\.icon/)
  refused({ permissions: { app: true }, app: 'app/index.html' }, /must be an object/)
  // What the page is served from is never a hidden folder or installed packages.
  refused({ permissions: { app: true }, app: { entry: '.app/index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: '.index.html' } }, /inside the plugin folder/)
  refused({ permissions: { app: true }, app: { entry: 'node_modules/ui/index.html' } }, /inside node_modules/)
  refused({ permissions: { app: true }, app: { entry: 'app/Node_Modules/index.html' } }, /inside node_modules/)
})

test('the commands a screen may ask to run are named in the manifest, and a list that does not read refuses it', () => {
  const declare = (appCommands: unknown, app = true) => ({ id: 'studio', permissions: { ...(app ? { app: true } : {}), appCommands }, ...(app ? { app: { entry: 'app/index.html' } } : {}) })
  assert.deepEqual(parseManifest(declare(['publish', 'render.cut', 'publish']), context).manifest.permissions?.appCommands, ['publish', 'render.cut'])
  // A plugin that names none reads as it did before the grant existed, so what a person agreed to is unchanged.
  for (const none of [undefined, null, []]) assert.equal('appCommands' in (parseManifest(declare(none), context).manifest.permissions ?? {}), false)

  const refused = (raw: Record<string, unknown>, pattern: RegExp): void =>
    assert.throws(() => parseManifest(raw, context), (error: unknown) => error instanceof ManifestError && pattern.test(error.message))
  refused(declare('publish'), /must list commands/)
  refused(declare(true), /must list commands/)
  refused(declare(['/publish']), /without its slash/)
  refused(declare(['publish the cut']), /without its slash/)
  refused(declare(['*']), /without its slash/)
  refused(declare([7]), /without its slash/)
  refused(declare(Array.from({ length: 17 }, (_, index) => `step-${index}`)), /at most 16/)
  refused(declare(['publish'], false), /needs permissions\.app/)
})

test('the gate lets a screen ask for the commands it was granted, and no other', () => {
  const gate = (permissions: object) => new PermissionGate({ ...NO_PERMISSIONS, ...permissions }, () => null)
  assert.doesNotThrow(() => gate({ app: true, appCommands: ['publish'] }).assertAppCommand('publish'))
  assert.throws(() => gate({ app: true, appCommands: ['publish'] }).assertAppCommand('erase'), /appCommands — this plugin’s screen was not granted \/erase/)
  assert.throws(() => gate({ app: true }).assertAppCommand('publish'), /not granted \/publish/)
  assert.throws(() => gate({ appCommands: ['publish'] }).assertAppCommand('publish'), /not granted a screen of its own/)
})

test('a refused manifest still says which screen it declares, and only a well-formed one under its grant', () => {
  const newer = { id: 'studio', name: 'Video Studio', engines: { harnessdesk: '^9.0' }, permissions: { app: true }, app: { entry: 'app/index.html', icon: 'app/icon.svg' }, proposedApi: ['app'] }
  assert.throws(() => parseManifest(newer, context), ManifestError)
  assert.deepEqual(declaredScreen(newer, 'studio', context.path), { name: 'Video Studio', app: { entry: 'app/index.html', icon: 'app/icon.svg' } })
  assert.equal(declaredScreen(newer, 'other', context.path), null, 'a manifest naming another id declares nothing for this one')
  assert.equal(declaredScreen({ ...newer, permissions: {} }, 'studio', context.path), null)
  assert.equal(declaredScreen({ ...newer, app: { entry: '../elsewhere.html' } }, 'studio', context.path), null)
  assert.equal(declaredScreen({ id: 'studio' }, 'studio', context.path), null)
  assert.equal(declaredScreen({ ...newer, proposedApi: undefined }, 'studio', context.path), null, 'a screen its plugin could not answer is not one')
  assert.equal(declaredScreen({ ...newer, proposedApi: ['other'] }, 'studio', context.path), null)
  assert.equal(declaredScreen('not a manifest', 'studio', context.path), null)
})

test('only a plugin granted a screen answers its page, and a call reaches only its own handlers', async (t) => {
  const posted: unknown[] = []
  const engine: AppEngine = { post: async (pluginId, name, data) => { posted.push({ pluginId, name, data }); return 1 } }
  setAppEngine(engine)
  t.after(() => setAppEngine(null))
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())

  const refusals: string[] = []
  await kernel.load({
    manifest: { id: 'plain', name: 'Plain', proposedApi: ['app'] },
    plugin: {
      name: 'plain',
      apply(ctx: any) {
        try { ctx.app.onMessage('ping', () => 'from plain') } catch (error) { refusals.push(String((error as Error).message)) }
        void ctx.app.post('tick', 1).catch((error: Error) => refusals.push(error.message))
      },
    },
  })
  let post: ((name: string, data?: unknown) => Promise<number>) | null = null
  await kernel.load({
    manifest: { id: 'studio', name: 'Studio', permissions: { app: true }, app: { entry: 'app/index.html' }, proposedApi: ['app'] },
    plugin: {
      name: 'studio',
      apply(ctx: any) {
        ctx.app.onMessage('ping', (params: unknown) => ({ pong: params }))
        const dropped = ctx.app.onMessage('dropped', () => 'still here')
        dropped()
        ctx.app.onMessage('fails', () => { throw new Error('it broke') })
        ctx.app.onMessage('leaks', () => () => 'a function')
        ctx.app.onMessage('waits', (_params: unknown, call: { signal: AbortSignal }) => new Promise((resolve) => {
          call.signal.addEventListener('abort', () => resolve(`stopped: ${(call.signal.reason as Error).message}`))
        }))
        post = (name, data) => ctx.app.post(name, data)
      },
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(refusals.length, 2, 'both verbs refuse a plugin with no screen')
  assert.ok(refusals.every((message) => /not granted a screen/.test(message)))

  assert.deepEqual(await answerAppCall('studio', 'ping', { n: 1 }), { pong: { n: 1 } })
  await assert.rejects(answerAppCall('plain', 'ping', {}), /does not answer/)
  await assert.rejects(answerAppCall('studio', 'missing', {}), /does not answer/)
  await assert.rejects(answerAppCall('studio', 'fails', {}), /it broke/)
  await assert.rejects(answerAppCall('studio', 'leaks', {}), /must be JSON/)
  await assert.rejects(answerAppCall('studio', 'not a name', {}), /no usable name/)
  await assert.rejects(answerAppCall('studio', 'dropped', {}), /does not answer/, 'the function onMessage returns removes the handler')

  // A handler is told when its call stops being waited for.
  const stop = new AbortController()
  const waiting = answerAppCall('studio', 'waits', null, stop.signal)
  stop.abort(new Error('past its deadline'))
  assert.equal(await waiting, 'stopped: past its deadline')

  assert.equal(await post!('progress', { at: 42 }), 1)
  assert.deepEqual(posted, [{ pluginId: 'studio', name: 'progress', data: { at: 42 } }])
  await assert.rejects(post!('progress', () => 1), /must be JSON/)
  // Within the limit as data, over it as the event that carries it: refused to the plugin, not sent.
  await assert.rejects(post!('progress', 'x'.repeat(1024 * 1024 - 4)), /limited to 1 MB of JSON, its name included/)
  assert.equal(posted.length, 1)

  // Turned off, its handlers go with it.
  await kernel.setEnabled(kernel.plugins().find((plugin) => plugin.identity.id === 'studio')!.identity.id, false)
  await assert.rejects(answerAppCall('studio', 'ping', {}), /does not answer/)
})

test('ctx.app is a proposed API: absent unless named, and run only where proposals are allowed', async (t) => {
  const screen = { id: 'studio', name: 'Studio', permissions: { app: true }, app: { entry: 'app/index.html' } }
  assert.deepEqual(parseManifest({ ...screen, proposedApi: ['app'] }, context).manifest.proposedApi, ['app'], 'the host offers app')

  // A plugin with a screen that does not name the proposal is told how to ask for it.
  const allowed = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => allowed.dispose())
  const told: string[] = []
  await allowed.load({
    manifest: screen,
    plugin: {
      name: 'studio',
      apply(ctx: any) {
        try { ctx.app.onMessage('ping', () => 'pong') } catch (error) { told.push((error as Error).message) }
      },
    },
  })
  assert.deepEqual(told, ['ctx.app is a proposed API. Add "app" to proposedApi in harnessdesk.plugin.json to use it.'])
  await assert.rejects(answerAppCall('studio', 'ping', {}), /does not answer/)

  // Where proposals are not allowed, a plugin naming it does not start, and says why.
  const released = new ExtensionKernel()
  t.after(() => released.dispose())
  let applied = false
  await released.load({
    manifest: { ...screen, id: 'sealed', proposedApi: ['app'] },
    plugin: { name: 'sealed', apply() { applied = true } },
  })
  assert.equal(applied, false)
  assert.deepEqual(released.plugins().find((plugin) => plugin.identity.id === 'sealed')?.state, {
    type: 'failed',
    message: 'Studio uses proposed APIs (app), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.',
  })

  // Listed in inject, it would leave the plugin waiting for a service that never comes: refused with what to change.
  let waited = false
  await allowed.load({
    manifest: { ...screen, id: 'waits', proposedApi: ['app'] },
    plugin: { name: 'waits', inject: ['app'], apply() { waited = true } },
  })
  assert.equal(waited, false)
  assert.deepEqual(allowed.plugins().find((plugin) => plugin.identity.id === 'waits')?.state, {
    type: 'failed',
    message: 'Studio lists app in inject, but a proposed API is not a service to wait for: it is on ctx from the start. Remove it from inject.',
  })
})

test('what crosses the bridge is JSON within the limit, or refused', () => {
  assert.equal(asAppJson(undefined), null)
  assert.deepEqual(asAppJson({ a: [1, 'two', null, true] }), { a: [1, 'two', null, true] })
  assert.deepEqual(asAppJson({ at: new Date(0) }), { at: '1970-01-01T00:00:00.000Z' })
  assert.throws(() => asAppJson(() => 1), /must be JSON/)
  assert.throws(() => asAppJson(10n), /must be JSON/)
  const cycle: Record<string, unknown> = {}
  cycle['self'] = cycle
  assert.throws(() => asAppJson(cycle), /must be JSON/)
  assert.throws(() => asAppJson('x'.repeat(1024 * 1024 + 1)), /limited to 1 MB/)
  assert.doesNotThrow(() => assertAppEventFits('tick', 'x'.repeat(1024)))
  assert.throws(() => assertAppEventFits('tick', 'x'.repeat(1024 * 1024 - 20)), /limited to 1 MB of JSON/)
})
