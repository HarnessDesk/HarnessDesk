import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '../src/index.js'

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
export const plugin = { name: '${name}', inject: ['app'], apply(ctx) {
  ctx.app.onMessage('crash', () => { setTimeout(() => process.exit(1), 10); return null })
  ctx.app.onMessage('ping', async (params) => { await ctx.app.post('pinged', { by: '${name}', params }); return { from: '${name}', params } })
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

const harness = async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-app-page-'))
  const store = join(root, 'plugins')
  const screen = { permissions: { app: true }, app: { entry: 'app/index.html', icon: 'app/icon.svg' } }
  const directories = {
    studio: await install(store, 'studio', screen, studio('studio')),
    other: await install(store, 'other', screen, studio('other')),
    plain: await install(store, 'plain', {}, plain),
    missing: await install(store, 'missing', screen, studio('missing'), false),
    newer: await install(store, 'newer', { ...screen, name: 'Newer Studio', engines: { harnessdesk: '^9.0' } }, studio('newer')),
  }
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 3000, env: { HARNESSDESK_PLUGINS: store } })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  return { host, root, directories }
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
  await assert.rejects(studioPage.call('ping', {}), /not running/)
})

test('a plugin with no screen grant reaches no page, even by writing the frame itself', async (t) => {
  const { host } = await harness(t)
  const heard: unknown[] = []
  const page = host.connectApp('plain', (name, data) => heard.push({ name, data }))
  t.after(() => page.close())
  await assert.rejects(page.call('ping', {}), /not running/)
  const tool = host.list('tool').find((one) => one.name === 'raw_post')
  assert.ok(tool)
  const answer = JSON.stringify(await host.invokeTool(tool.id, {}, { runtime: 'fixture', sessionId: 's1' } as never))
  assert.match(answer, /not granted a screen of its own/)
  assert.deepEqual(heard, [])
  assert.deepEqual(await host.appPage('plain'), { ok: false, reason: 'It has no screen of its own.' })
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
  await writeFile(join(directories.studio, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'studio', name: 'studio', main: './index.mjs', permissions: { app: true, shell: true }, app: { entry: 'app/index.html' } }))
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
  await install(store, 'slow', { permissions: { app: true, shell: true, android: true }, app: { entry: 'app/index.html' } }, `
export const plugin = { name: 'slow', inject: ['app', 'shell', 'android'], apply(ctx) {
  ctx.app.onMessage('slow', async ({ node }) =>
    (await ctx.shell.run(node, ['-e', 'setTimeout(() => process.stdout.write("waited"), 3000)'], { timeoutMs: 10000 })).stdout)
  ctx.app.onMessage('devices', () => ctx.android.devices())
} }
`)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 1_500, env: { HARNESSDESK_PLUGINS: store } })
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
  const until = async (check: () => boolean, what: string) => {
    const deadline = Date.now() + 10_000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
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
