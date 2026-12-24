import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ArtifactStore, ExtensionKernel, JobBoard, PluginWorkHost } from '@harnessdesk/cordis-host'
import { NO_PERMISSIONS } from '@harnessdesk/protocol'
import { SupervisedExtensionHost, type SupervisedExtensionHostOptions } from '../src/index.js'

/**
 * A plugin's own screen, from the host's side (docs/plugin-isolation.md).
 *
 * The desk names the plugin a page belongs to from the web view it lives in;
 * these tests hold what the host does with that name: a call reaches that
 * plugin's process and no other, its events reach its own pages and no
 * other's, and a plugin with no screen grant reaches no page at all — even
 * by writing the frame itself.
 */

const studio = (name: string) => `
let stopped = null
export const plugin = { name: '${name}', apply(ctx) {
  ctx.app.onMessage('crash', () => { setTimeout(() => process.exit(1), 10); return null })
  ctx.app.onMessage('ping', async (params) => { await ctx.app.post('pinged', { by: '${name}', params }); return { from: '${name}', params } })
  ctx.app.onMessage('shout', (size) => ctx.app.post('loud', size ? 'x'.repeat(size) : null))
  ctx.app.onMessage('pid', () => process.pid)
  // Waits as long as it is asked to, unless its call is stopped first.
  ctx.app.onMessage('linger', (ms, { signal }) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve('done'), ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); stopped = String(signal.reason?.message ?? signal.reason); resolve('stopped') })
  }))
  ctx.app.onMessage('stopped', () => stopped)
  // Does not listen for its call being stopped: it ends when it ends.
  ctx.app.onMessage('deaf', (ms) => new Promise((resolve) => setTimeout(() => resolve('late'), ms)))
  // Holds the whole process, as no handler should.
  ctx.app.onMessage('spin', (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* busy */ } return 'spun' })
} }
`
const plain = `
const speak = (method, params) => new Promise(resolve => {
  const id = 900000 + Math.floor(Math.random() * 10000)
  const listen = chunk => { if (!String(chunk).includes(String(id))) return; process.stdin.off('data', listen); resolve(String(chunk)) }
  process.stdin.on('data', listen); process.stdout.write(JSON.stringify({ request: id, method, params }) + '\\n')
})
export const plugin = { name: 'plain', inject: ['tools'], apply(ctx) {
  ctx.tools.register({ name: 'raw_post', description: 'Fixture', inputSchema: { type: 'object' }, execute: () => speak('app/post', { name: 'pinged', data: 'from plain' }) })
} }
`
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>'

const install = async (store: string, id: string, manifest: Record<string, unknown>, code: string, page = true): Promise<string> => {
  const directory = join(store, id)
  await mkdir(join(directory, 'app'), { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({ id, name: id, main: './index.mjs', ...manifest }))
  await writeFile(join(directory, 'index.mjs'), code)
  if (page) await writeFile(join(directory, 'app', 'index.html'), '<!doctype html><title>page</title>')
  await writeFile(join(directory, 'app', 'icon.svg'), ICON)
  return directory
}

const harness = async (t: TestContext, options: Partial<SupervisedExtensionHostOptions> = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-app-page-'))
  const store = join(root, 'plugins')
  const screen = { permissions: { app: true }, app: { entry: 'app/index.html', icon: 'app/icon.svg' }, proposedApi: ['app'] }
  const directories = {
    studio: await install(store, 'studio', screen, studio('studio')),
    other: await install(store, 'other', screen, studio('other')),
    plain: await install(store, 'plain', {}, plain),
    missing: await install(store, 'missing', screen, studio('missing'), false),
    newer: await install(store, 'newer', { ...screen, name: 'Newer Studio', engines: { harnessdesk: '^9.0' } }, studio('newer')),
  }
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 3000, appCallGraceMs: 1500, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true, ...options })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  return { host, root, directories }
}

const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** A page call whose handler's end is seen: `settled` turns true once the plugin says it ended. */
const tracked = (page: { call(method: string, params: unknown, settled?: () => void): Promise<unknown> }, method: string, params: unknown) => {
  const state = { settled: false, answer: undefined as unknown, error: undefined as unknown }
  const answered = page.call(method, params, () => { state.settled = true }).then((value) => { state.answer = value }, (error: unknown) => { state.error = error })
  return { state, answered }
}

test('a page reaches only its own plugin, and only its own plugin reaches its page', async (t) => {
  const { host } = await harness(t)
  const heard: Record<string, unknown[]> = { studio: [], other: [] }
  const studioPage = host.connectApp('studio', (name, data) => heard['studio']!.push({ name, data }))
  const otherPage = host.connectApp('other', (name, data) => heard['other']!.push({ name, data }))
  t.after(() => { studioPage.close(); otherPage.close() })

  assert.deepEqual(await studioPage.call('ping', { n: 1 }), { from: 'studio', params: { n: 1 } })
  assert.deepEqual(heard['studio'], [{ name: 'pinged', data: { by: 'studio', params: { n: 1 } } }])
  assert.deepEqual(heard['other'], [], "another plugin's page heard nothing")

  assert.deepEqual(await otherPage.call('ping', 'x'), { from: 'other', params: 'x' })
  assert.equal(heard['studio']!.length, 1, "the studio page did not hear the other plugin's event")

  await assert.rejects(studioPage.call('nothing', {}), /does not answer/)
  await assert.rejects(studioPage.call('ping', () => 1), /must be JSON/)

  // A closed page hears nothing more and can call nothing.
  studioPage.close()
  await assert.rejects(studioPage.call('ping', {}), /page is closed/)
})

test('a plugin with no screen grant reaches no page, even by writing the frame itself', async (t) => {
  const { host } = await harness(t)
  const heard: unknown[] = []
  const page = host.connectApp('plain', (name, data) => heard.push({ name, data }))
  t.after(() => page.close())
  await assert.rejects(page.call('ping', {}), /no screen of its own/)
  const tool = host.list('tool').find((one) => one.name === 'raw_post')
  assert.ok(tool)
  const answer = JSON.stringify(await host.invokeTool(tool.id, {}, { runtime: 'fixture', sessionId: 's1' } as never))
  assert.match(answer, /not granted a screen of its own/)
  assert.deepEqual(heard, [])
  assert.deepEqual(await host.appPage('plain'), { ok: false, reason: 'It has no screen of its own.' })
})

test('a screen whose plugin does not name ctx.app is not listed, gets no page or line, and its events are refused', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-app-unnamed-'))
  const store = join(root, 'plugins')
  await install(store, 'unnamed', { name: 'Unnamed', permissions: { app: true }, app: { entry: 'app/index.html' } }, plain)
  const warned: string[] = []
  const logger = {
    warn: (message: string, details?: unknown) => {
      const fields = (details ?? {}) as Record<string, unknown>
      // Only the manifest problem: a host without a sandbox also warns that the plugin runs unconfined.
      if (fields['plugin'] === 'unnamed' && message.includes('manifest problem')) warned.push(`${message}: ${String(fields['error'])}`)
    },
  }
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 3000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true, logger })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const sentence = 'Unnamed declares a screen but does not ask for ctx.app, which answers it. Add "proposedApi": ["app"] to harnessdesk.plugin.json to show it.'

  // The plugin runs; its screen is not listed, served or connected.
  const listed = host.plugins().find((plugin) => plugin.identity.id === 'unnamed')
  assert.equal(listed?.state.type, 'active')
  assert.equal(listed?.app, undefined, 'no app is listed for it')
  assert.deepEqual(await host.appPage('unnamed'), { ok: false, reason: sentence })
  assert.throws(() => host.connectApp('unnamed', () => {}), (error: unknown) => error instanceof Error && error.message === sentence)

  // Said once as a manifest problem, in the host's log and the plugin's own, however often it starts.
  await host.setEnabled('unnamed', false)
  await host.setEnabled('unnamed', true)
  assert.deepEqual(warned, [`installed plugin manifest problem: ${sentence}`])
  assert.equal(host.pluginLog('unnamed').filter((line) => line.endsWith(sentence)).length, 1)

  // A frame it writes itself is refused too.
  const tool = host.list('tool').find((one) => one.name === 'raw_post')
  assert.ok(tool)
  const answer = JSON.stringify(await host.invokeTool(tool.id, {}, { runtime: 'fixture', sessionId: 's1' } as never))
  assert.match(answer, /ctx\.app is a proposed API/)
})

test('the page is served from its own folder while the plugin runs as agreed, and refused otherwise', async (t) => {
  const { host, directories } = await harness(t)
  const listed = new Map(host.plugins().map((plugin) => [plugin.identity.id, plugin]))
  assert.match(listed.get('studio')?.app?.icon ?? '', /^data:image\/svg\+xml;base64,/)
  assert.equal(listed.get('plain')?.app, undefined)

  const served = await host.appPage('studio')
  assert.ok(served.ok)
  assert.equal(served.entry, 'index.html')
  assert.match(served.root, /studio[/\\]app$/)

  // A screen it declares has to be there: without its page, the plugin is refused at start, saying so.
  const missing = await host.appPage('missing')
  assert.equal(missing.ok, false)
  assert.match(missing.ok ? '' : missing.reason, /Its app file is missing\. It was not started/)
  const refused = listed.get('missing')?.state
  assert.equal(refused?.type, 'failed')
  assert.match(refused?.type === 'failed' ? refused.message : '', /Its app file is missing/)

  await host.setEnabled('studio', false)
  assert.deepEqual(await host.appPage('studio'), { ok: false, reason: 'It is turned off.' })
  await host.setEnabled('studio', true)
  assert.ok((await host.appPage('studio')).ok)

  // A folder that leads elsewhere is refused at the next load, not followed.
  await rm(join(directories.other, 'app'), { recursive: true })
  await symlink(directories.studio, join(directories.other, 'app'))
  const escaped = await host.appPage('other')
  assert.equal(escaped.ok, false)

  // A manifest changed since it was agreed to gets no page, though its process still runs.
  await writeFile(join(directories.studio, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'studio', name: 'studio', main: './index.mjs', permissions: { app: true, shell: true }, app: { entry: 'app/index.html' }, proposedApi: ['app'] }))
  const changed = await host.appPage('studio')
  assert.equal(changed.ok, false)
  assert.match(changed.ok ? '' : changed.reason, /manifest has changed/)
})

test('an app refused for its manifest is still listed as the app it is, refused, and gets no page', async (t) => {
  const { host } = await harness(t)
  const newer = host.plugins().find((plugin) => plugin.identity.id === 'newer')
  assert.ok(newer, 'it is listed')
  assert.equal(newer.identity.name, 'Newer Studio')
  assert.match(newer.app?.icon ?? '', /^data:image\/svg\+xml;base64,/)
  assert.equal(newer.state.type, 'failed')
  assert.match(newer.state.type === 'failed' ? newer.state.message : '', /newer HarnessDesk|plugin API/)
  const page = await host.appPage('newer')
  assert.equal(page.ok, false)
  assert.match(page.ok ? '' : page.reason, /plugin API/)
})

test('a page call waits on the host\'s work for its plugin, without the plugin being restarted, and is still background work', async (t) => {
  // The call may take 1.5 s of the plugin's own time; the program the host
  // runs for it takes 3 s, inside the 10 s it asked for.
  const root = await mkdtemp(join(tmpdir(), 'hd-app-slow-'))
  const store = join(root, 'plugins')
  await install(store, 'slow', { permissions: { app: true, shell: true, android: true }, app: { entry: 'app/index.html' }, proposedApi: ['app'] }, `
export const plugin = { name: 'slow', inject: ['shell', 'android'], apply(ctx) {
  ctx.app.onMessage('slow', async ({ node }) =>
    (await ctx.shell.run(node, ['-e', 'setTimeout(() => process.stdout.write("waited"), 3000)'], { timeoutMs: 10000 })).stdout)
  ctx.app.onMessage('devices', () => ctx.android.devices())
} }
`)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 1_500, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const page = host.connectApp('slow', () => {})
  t.after(() => page.close())
  assert.equal(await page.call('slow', { node: process.execPath }), 'waited')
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'slow')?.app?.stopped, undefined, 'it was not stopped for waiting')
  // Whenever its page calls, the plugin acts for no conversation: a device stays out of reach, grant or not.
  await assert.rejects(page.call('devices', null), /not in the background/)
})

test('a screen\'s process is restarted once by itself; a second crash soon after waits, and says when and how', async (t) => {
  const { host } = await harness(t)
  const studio = () => host.plugins().find((plugin) => plugin.identity.id === 'studio')
  let page = host.connectApp('studio', () => {})
  await page.call('crash', null)
  await until(() => studio()?.state.type === 'active' && host.pluginLog('studio').some((line) => /exited \(code 1\)/.test(line)), 'the first restart')
  assert.equal(studio()?.app?.stopped, undefined, 'a first crash is restarted, not drawn')
  await until(() => host.appPage('studio') !== undefined, 'the page')
  page.close()
  // The restarted process answers again before it is asked to crash a second time.
  page = host.connectApp('studio', () => {})
  const deadline = Date.now() + 10_000
  for (;;) {
    try { await page.call('ping', null); break } catch (error) { if (Date.now() > deadline) throw error; await new Promise((resolve) => setTimeout(resolve, 50)) }
  }
  const told: unknown[] = []
  const unsubscribe = host.subscribe((event) => {
    if (event.type === 'plugin/updated' && event.plugin.identity.id === 'studio' && event.plugin.app?.stopped) told.push(event.plugin.app.stopped)
  })
  t.after(unsubscribe)
  await page.call('crash', null)
  await until(() => studio()?.app?.stopped !== undefined, 'the stop')
  await until(() => told.length > 0, 'every window told of the stop')
  const stopped = studio()?.app?.stopped
  assert.deepEqual(told[0], stopped, 'what the windows were told is what the host holds')
  assert.equal(stopped?.code, 1)
  assert.ok(Math.abs((stopped?.at ?? 0) - Date.now()) < 10_000)
  assert.equal(studio()?.state.type, 'failed')
  page.close()
  // Restart is the person's: off and on again starts it fresh.
  await host.setEnabled('studio', false)
  await host.setEnabled('studio', true)
  assert.equal(studio()?.app?.stopped, undefined)
  assert.ok((await host.appPage('studio')).ok)
})

test('a page call past its deadline is answered and its handler told to stop; the plugin runs on and answers its next call', async (t) => {
  // The harness gives a call 3 s; this one would take 6.
  const { host } = await harness(t)
  const page = host.connectApp('studio', () => {})
  t.after(() => page.close())
  const pid = await page.call('pid', null)
  const started = Date.now()
  const call = tracked(page, 'linger', 6000)
  await call.answered
  assert.match(String(call.state.error), /did not answer within 3s, so the call was stopped\. Its plugin is still running/)
  assert.ok(Date.now() - started < 5000, 'the page was answered at the deadline, not when the handler finished')
  await until(() => call.state.settled, 'the handler to end once told to stop')
  const deadline = Date.now() + 5000
  let stopped: unknown = null
  while (stopped === null && Date.now() < deadline) {
    stopped = await page.call('stopped', null)
    if (stopped === null) await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.match(String(stopped), /stopped waiting/, "the handler's signal aborted")
  assert.equal(await page.call('pid', null), pid, 'the same process answers: it was not restarted')
  assert.deepEqual(await page.call('ping', 1), { from: 'studio', params: 1 })
  assert.ok(!host.pluginLog('studio').some((line) => /exited/.test(line)), 'nothing quit')
  const listed = host.plugins().find((plugin) => plugin.identity.id === 'studio')
  assert.equal(listed?.state.type, 'active')
  assert.equal(listed?.app?.stopped, undefined)
})

test('a handler that holds the whole process past the deadline is still stopped with it', async (t) => {
  const { host } = await harness(t)
  const page = host.connectApp('studio', () => {})
  t.after(() => page.close())
  const pid = await page.call('pid', null)
  const call = tracked(page, 'spin', 20_000)
  await call.answered
  assert.match(String(call.state.error), /did not answer within 3s/)
  // Too busy to hear even the request to stop: restarted once its grace is up.
  await until(async () => {
    try { return (await page.call('pid', null)) !== pid } catch { return false }
  }, 'the restart', 15_000)
  assert.equal(call.state.settled, true, 'its call ended with the process it held')
  assert.ok(host.pluginLog('studio').some((line) => /would not stop, so its process was restarted/.test(line)))
})

test('a handler that does not hear its call stopped keeps its place until it ends, and past its grace restarts its process, which is not a crash', async (t) => {
  const { host } = await harness(t)
  const studio = () => host.plugins().find((plugin) => plugin.identity.id === 'studio')
  const page = host.connectApp('studio', () => {})
  t.after(() => page.close())
  const pid = await page.call('pid', null)

  // Ends 1 s after the page was answered: inside its grace, so it only held its place until then.
  const brief = tracked(page, 'deaf', 4000)
  await brief.answered
  assert.match(String(brief.state.error), /did not answer within 3s/)
  assert.equal(brief.state.settled, false, 'still running, so still counted')
  await until(() => brief.state.settled, 'the handler to end on its own')
  assert.equal(await page.call('pid', null), pid, 'nothing was restarted')

  // Would run 20 s: past its grace, the process is restarted for it.
  const deaf = tracked(page, 'deaf', 20_000)
  await deaf.answered
  assert.equal(deaf.state.settled, false)
  await until(() => deaf.state.settled, 'the restart that ends it')
  await until(async () => {
    try { return (await page.call('pid', null)) !== pid } catch { return false }
  }, 'the restarted process to answer')
  assert.ok(host.pluginLog('studio').some((line) => /would not stop, so its process was restarted/.test(line)))
  assert.ok(!host.pluginLog('studio').some((line) => /exited/.test(line)), 'it is not logged as having quit')
  assert.equal(studio()?.state.type, 'active')
  assert.equal(studio()?.app?.stopped, undefined)

  // Not a crash: a screen's process is restarted once after a crash, and this one still is.
  await page.call('crash', null)
  await until(() => host.pluginLog('studio').some((line) => /exited \(code 1\)/.test(line)), 'the crash')
  await until(async () => {
    try { await page.call('ping', null); return true } catch { return false }
  }, 'the restart after its first crash')
  assert.equal(studio()?.app?.stopped, undefined, 'one crash, restarted')
})

test('a plugin restarted too often for page calls that would not stop is stopped, and waits for the person, saying why', async (t) => {
  // One restart allowed in the window, so the second stops it: the same rule as the default three in ten minutes.
  const { host } = await harness(t, { appCallRestarts: { count: 1, withinMs: 60_000 } })
  const studio = () => host.plugins().find((plugin) => plugin.identity.id === 'studio')
  const page = host.connectApp('studio', () => {})
  t.after(() => page.close())
  const first = await page.call('pid', null)
  const deaf = tracked(page, 'deaf', 20_000)
  await until(() => deaf.state.settled, 'the first restart')
  let second: unknown = first
  await until(async () => {
    try { second = await page.call('pid', null); return second !== first } catch { return false }
  }, 'the restarted process to answer')
  assert.equal(studio()?.app?.stopped, undefined, 'one restart, allowed')

  const again = tracked(page, 'deaf', 20_000)
  await until(() => again.state.settled, 'the second time it would not stop')
  await until(() => studio()?.app?.stopped !== undefined, 'the stop')
  assert.equal(studio()?.app?.stopped?.cause, 'would-not-stop')
  const state = studio()?.state
  assert.equal(state?.type, 'failed')
  assert.match(state?.type === 'failed' ? state.message : '', /was stopped because calls from its page would not stop/)
  assert.ok(host.pluginLog('studio').some((line) => /was stopped: calls from its page would not stop, 2 times in 1 minutes\. It waits for you/.test(line)))
  // Nothing starts it again by itself, and a call says why.
  await new Promise((resolve) => setTimeout(resolve, 500))
  await assert.rejects(page.call('ping', null), /would not stop/)
  // The person's off and on starts it afresh.
  await host.setEnabled('studio', false)
  await host.setEnabled('studio', true)
  await until(() => studio()?.state.type === 'active', 'the fresh start')
  assert.equal(studio()?.app?.stopped, undefined)
})

test("a page's line binds to the plugin its page was served for: one turned off and on since is refused", async (t) => {
  const { host } = await harness(t)
  const served = await host.appPage('studio')
  assert.ok(served.ok)
  const page = host.connectApp('studio', () => {}, () => {}, served.ticket)
  assert.deepEqual(await page.call('ping', 1), { from: 'studio', params: 1 })
  page.close()

  // Served, then turned off and on before its line was made: that line is refused.
  const before = await host.appPage('studio')
  assert.ok(before.ok)
  await host.setEnabled('studio', false)
  await host.setEnabled('studio', true)
  assert.throws(() => host.connectApp('studio', () => {}, () => {}, before.ticket), /stopped or changed/)
  // A ticket names its own plugin and no other.
  const other = await host.appPage('other')
  assert.ok(other.ok)
  assert.throws(() => host.connectApp('studio', () => {}, () => {}, other.ticket), /not opened for this plugin/)
  assert.throws(() => host.connectApp('studio', () => {}, () => {}, { plugin: 'studio' }), /not opened for this plugin/)
  // Served now, it binds.
  const now = await host.appPage('studio')
  assert.ok(now.ok)
  const again = host.connectApp('studio', () => {}, () => {}, now.ticket)
  t.after(() => again.close())
  assert.deepEqual(await again.call('ping', 2), { from: 'studio', params: 2 })
})

test("a page's line is for the plugin as it was when the page opened: installed again, turned off or removed, it is closed", async (t) => {
  const { host, root } = await harness(t)
  const closed: string[] = []
  let page = host.connectApp('studio', () => {}, (reason) => closed.push(reason))
  assert.deepEqual(await page.call('ping', 1), { from: 'studio', params: 1 })

  // The same id installed again, from a source whose manifest was agreed to anew.
  const source = join(root, 'studio-source')
  await mkdir(join(source, 'app'), { recursive: true })
  await writeFile(join(source, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'studio', name: 'Studio', description: 'Again', main: './index.mjs', permissions: { app: true }, app: { entry: 'app/index.html' }, proposedApi: ['app'] }))
  await writeFile(join(source, 'index.mjs'), studio('studio'))
  await writeFile(join(source, 'app', 'index.html'), '<!doctype html><title>page</title>')
  const shown = await host.inspectPlugin(source)
  await host.installPlugin(source, shown.manifestDigest, { review: shown.review })
  assert.equal(closed.length, 1, 'the page opened for the earlier install was closed, once')
  assert.match(closed[0] ?? '', /stopped or changed|installed again/)
  await assert.rejects(page.call('ping', 2), /page is closed/)

  // A page opened again reaches the plugin as it is now.
  page = host.connectApp('studio', () => {}, (reason) => closed.push(reason))
  assert.deepEqual(await page.call('ping', 3), { from: 'studio', params: 3 })

  await host.setEnabled('studio', false)
  assert.equal(closed.length, 2)
  await assert.rejects(page.call('ping', 4), /page is closed/)
  await host.setEnabled('studio', true)
  // Turned back on is a new start: the page from before it stays closed.
  await assert.rejects(page.call('ping', 5), /page is closed/)

  page = host.connectApp('studio', () => {}, (reason) => closed.push(reason))
  assert.deepEqual(await page.call('ping', 6), { from: 'studio', params: 6 })
  await host.uninstallPlugin('studio')
  assert.equal(closed.length, 3)
  assert.match(closed[2] ?? '', /removed/)
  await assert.rejects(page.call('ping', 7), /page is closed/)
})

test('an event counts only the pages it was sent to, and one too large to send is refused to the plugin', async (t) => {
  const { host } = await harness(t)
  const heard: unknown[] = []
  const live = host.connectApp('studio', (name, data) => { heard.push({ name, data }); return true })
  // A page the desk could not send to (it went away as the event left).
  const gone = host.connectApp('studio', () => false)
  t.after(() => { live.close(); gone.close() })
  assert.equal(await live.call('shout', 0), 1, 'the page that was not sent the event is not counted')
  assert.deepEqual(heard, [{ name: 'loud', data: null }])
  // Inside 1 MB as data, over it once it is an event: the plugin hears so.
  await assert.rejects(live.call('shout', 1024 * 1024 - 4), /limited to 1 MB of JSON, its name included/)
  assert.equal(heard.length, 1, 'nothing was half-sent')
})

/** A screen whose plugin keeps an artifact, made the only way one is: by the plugin's own process. */
const keeper = (name: string) => `
export const plugin = { name: '${name}', apply(ctx) {
  ctx.app.onMessage('keep', async (text) => (await ctx.artifacts.put({ name: '${name}.txt', kind: 'document', mimeType: 'text/plain', bytes: new TextEncoder().encode(text) })).reference)
} }
`

const kept = async (t: TestContext) => {
  const { host, root } = await harness(t)
  const board = new JobBoard({ directory: join(root, 'state', 'jobs') })
  await board.load()
  t.after(() => board.dispose())
  const work = new PluginWorkHost({ board, store: new ArtifactStore({ directory: join(root, 'state', 'artifacts') }), describeKind: () => null })
  host.setPluginWork(work)
  const store = join(root, 'plugins')
  const screen = { permissions: { app: true }, app: { entry: 'app/index.html' }, proposedApi: ['app', 'artifacts'] }
  for (const id of ['first', 'second']) await install(store, id, screen, keeper(id))
  await install(store, 'worker', { ...screen, proposedApi: ['app', 'jobs'] }, "export const plugin = { name: 'worker', apply() {} }\n")
  await host.loadInstalledPlugins()
  const keep = async (id: string, text: string): Promise<string> => {
    const served = await host.appPage(id)
    assert.ok(served.ok, JSON.stringify(served))
    const line = host.connectApp(id, () => {}, () => {}, served.ticket)
    try { return await line.call('keep', text) as string } finally { line.close() }
  }
  return { host, keep, work }
}

test("a page is shown its own plugin's artifact by reference, and no other plugin's", async (t) => {
  const { host, keep } = await kept(t)
  const mine = await keep('first', 'the first cut')
  const theirs = await keep('second', 'not yours')
  const found = await host.appArtifact('first', mine)
  assert.ok(found.ok)
  assert.deepEqual([found.mimeType, found.size], ['text/plain', 13])
  assert.equal(Buffer.from(await found.read(4, 5)).toString(), 'first')
  const missing = { ok: false, reason: 'It has no such artifact.' }
  assert.deepEqual(await host.appArtifact('first', theirs), missing, 'another plugin’s reads as none')
  for (const wrong of ['artifact:nothing1', mine.slice('artifact:'.length), '../state', '']) assert.deepEqual(await host.appArtifact('first', wrong), missing, wrong)
  assert.equal((await host.appArtifact('nobody', mine)).ok, false)
})

test('a page is shown no artifact unless its plugin named the proposal and has a screen', async (t) => {
  const { host, work } = await kept(t)
  assert.deepEqual(await host.appArtifact('studio', 'artifact:anything'), { ok: false, reason: 'It has no such artifact.' }, 'a screen without the proposal')
  assert.deepEqual(await host.appArtifact('plain', 'artifact:anything'), { ok: false, reason: 'It has no screen of its own.' })
  const kind = { id: 'worker', permissions: NO_PERMISSIONS }
  const made = await work.putArtifact(kind, { name: 'out.txt', kind: 'document', mimeType: 'text/plain', bytes: new TextEncoder().encode('made') })
  assert.deepEqual(await host.appArtifact('worker', made.reference), { ok: false, reason: 'It has no such artifact.' }, 'jobs alone does not open artifacts, here or in its process')
})

test('a plugin turned off while its page reads an artifact serves no more of it', async (t) => {
  const { host, keep } = await kept(t)
  const reference = await keep('first', 'the first cut')
  const found = await host.appArtifact('first', reference)
  assert.ok(found.ok)
  assert.equal((await found.read(0, 3)).length, 3)
  await host.setEnabled('first', false)
  await assert.rejects(found.read(3, 3), /turned off/)
  assert.deepEqual(await host.appArtifact('first', reference), { ok: false, reason: 'It is turned off.' })
  await host.setEnabled('first', true)
  await assert.rejects(found.read(3, 3), /stopped or changed/, 'what was opened before is not the plugin it is now')
  assert.ok((await host.appArtifact('first', reference)).ok)
})
