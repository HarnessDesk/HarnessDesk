import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { ExtensionEvent, SessionId } from '@harnessdesk/protocol'

import { folderFingerprint } from '@harnessdesk/cordis-host'

import type { SupervisedExtensionHost } from '../src/index.js'
import { Hosts } from './hosts.js'

/**
 * The reload door (`reloadPlugin`, docs/extending.md, "Installation and
 * development"): `harnessdesk plugin dev` has the desk load a plugin again
 * from the folder it was installed from, after a save.
 *
 * It reloads, and does nothing else. It reaches only a plugin installed by
 * path from the same real folder; it never installs, never turns a plugin
 * on and never loads a manifest other than the one agreed to, which it hands
 * to the person instead. A copy it refuses leaves the old code running; new
 * code that does not start leaves the plugin stopped, with the reason.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const scope = { sessionId: 's1' as SessionId }

const hosts = new Hosts()
afterAll(() => hosts.settle())

/** A plugin whose tools say which copy of it answers, and one call that takes its time. */
const pluginCode = (copy: string): string => `
export const plugin = {
  name: 'reloadable',
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register({
      name: 'which',
      description: 'Says which copy runs.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => JSON.stringify({ copy: ${JSON.stringify(copy)}, pid: process.pid }),
    })
    ctx.tools.register({
      name: 'linger',
      description: 'Answers late.',
      inputSchema: { type: 'object', properties: {} },
      execute: () => new Promise((done) => setTimeout(() => done('late'), 20000)),
    })
  },
}
`

const MANIFEST = { id: 'reloadable', name: 'Reloadable plugin', version: '1.0.0', main: './index.js', permissions: {} }

interface Rig {
  readonly host: SupervisedExtensionHost
  readonly dir: string
  readonly store: string
  /** The folder it was installed from, by path, as the person named it. */
  readonly source: string
  readonly events: ExtensionEvent[]
  which(): Promise<{ copy: string; pid: number }>
  reload(folder?: string): ReturnType<NonNullable<SupervisedExtensionHost['reloadPlugin']>>
}

const until = async (predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const rig = async (t: TestContext, label: string): Promise<Rig> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-reload-'))
  const store = join(dir, 'plugins')
  const source = join(dir, 'source')
  await mkdir(source, { recursive: true })
  await writeFile(join(source, 'harnessdesk.plugin.json'), JSON.stringify(MANIFEST))
  await writeFile(join(source, 'index.js'), pluginCode('first'))
  const host = hosts.make(label, { invokeTimeoutMs: 30_000, env: { HARNESSDESK_PLUGINS: store } })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()
  const shown = await host.inspectPlugin(source)
  await host.installPlugin(source, shown.manifestDigest, { review: shown.review })
  const events: ExtensionEvent[] = []
  const stop = host.subscribe((event) => { events.push(event) })
  t.after(stop)
  const which = async () => {
    await until(() => host.list('tool').some((entry) => entry.name === 'which'))
    const tool = host.list('tool').find((entry) => entry.name === 'which')!
    const result = await host.invokeTool(tool.id, {}, scope)
    assert.equal((result as { ok: boolean }).ok, true, JSON.stringify(result))
    const match = /\{[^{}]*"copy"[^{}]*\}/.exec(JSON.stringify(result).replace(/\\"/g, '"'))
    assert.ok(match, `no answer in ${JSON.stringify(result)}`)
    return JSON.parse(match[0]) as { copy: string; pid: number }
  }
  return {
    host, dir, store, source, events, which,
    reload: async (folder = source) => host.reloadPlugin(folder, await folderFingerprint(folder).catch(() => '0'.repeat(64))),
  }
}

const stateOf = (host: SupervisedExtensionHost) => host.plugins().find((plugin) => plugin.identity.id === 'reloadable')?.state

test('a save is loaded without asking while the manifest is the one agreed to, and nothing is recorded', async (t) => {
  const { host, dir, source, which, reload } = await rig(t, 'reload: happy path')
  const before = await which()
  assert.equal(before.copy, 'first')
  const record = await readFile(join(dir, 'plugin-consent.json'), 'utf8')

  await writeFile(join(source, 'index.js'), pluginCode('second'))
  const result = await reload()
  assert.deepEqual(result, { outcome: 'reloaded', plugin: { id: 'reloadable', name: 'Reloadable plugin' }, message: 'Reloadable plugin: reloaded.' })
  const after = await which()
  assert.equal(after.copy, 'second', 'the new code answers')
  assert.notEqual(after.pid, before.pid, 'in a new process')
  assert.equal(await readFile(join(dir, 'plugin-consent.json'), 'utf8'), record, 'the consent record is untouched')
  assert.match(host.pluginLog('reloadable').join('\n'), /Reloaded from .* by the command line\./, 'its page says who reloaded it')
  assert.equal((await readFile(join(dir, 'plugins', 'reloadable', 'index.js'), 'utf8')).includes('second'), true)
})

test('the door reaches the folder by its real path: a link to it is the same folder, a link put in its place is not', async (t) => {
  const { host, dir, source, which, reload } = await rig(t, 'reload: real paths')
  const link = join(dir, 'link-to-source')
  await symlink(source, link)
  await writeFile(join(source, 'index.js'), pluginCode('through a link'))
  assert.equal((await reload(link)).outcome, 'reloaded', 'a link to the folder it was installed from is that folder')
  assert.equal((await which()).copy, 'through a link')
  const pid = (await which()).pid

  // The folder named at install is moved away, and a link to another folder put in its place.
  const elsewhere = join(dir, 'elsewhere')
  await cp(source, elsewhere, { recursive: true })
  await writeFile(join(elsewhere, 'index.js'), pluginCode('elsewhere'))
  await rename(source, join(dir, 'moved'))
  await symlink(elsewhere, source)
  assert.equal((await reload(source)).outcome, 'notInstalled', 'the path now leads to another folder')
  assert.equal((await reload(elsewhere)).outcome, 'notInstalled')
  assert.equal((await which()).pid, pid, 'nothing was stopped')
  assert.equal(stateOf(host)?.type, 'active')
})

test('a folder no plugin was installed from, or one that is not there, reaches nothing', async (t) => {
  const { dir, which, reload } = await rig(t, 'reload: not installed')
  const pid = (await which()).pid
  const other = join(dir, 'other')
  await cp(join(FIXTURES, 'plugin-good'), other, { recursive: true })
  assert.deepEqual(await reload(other), {
    outcome: 'notInstalled', plugin: null,
    message: 'No plugin on this desk was installed from this folder. Install it once from Customize › Plugins › Add plugin; saves reload it from then on.',
  })
  assert.equal((await reload(join(dir, 'missing'))).outcome, 'notInstalled')
  assert.equal((await which()).pid, pid)
})

test('a plugin installed before folders were recorded by their real path is refused unless its path is one', async (t) => {
  const { host, dir, store, source, which, reload } = await rig(t, 'reload: older record')
  const real = await realpath(source)
  const sourceFile = join(store, 'reloadable', '.harnessdesk-source.json')
  // What an older install wrote: the path as named, and no real path.
  await writeFile(sourceFile, JSON.stringify({ kind: 'local', path: join(dir, 'named') }))
  await symlink(source, join(dir, 'named'))
  const refused = await reload()
  assert.equal(refused.outcome, 'refused')
  assert.match(refused.message, /installed before HarnessDesk recorded which folder/)

  await writeFile(sourceFile, JSON.stringify({ kind: 'local', path: real }))
  await writeFile(join(source, 'index.js'), pluginCode('upgraded'))
  assert.equal((await reload()).outcome, 'reloaded', 'a path that leads nowhere else is the folder')
  assert.equal((await which()).copy, 'upgraded')
  assert.deepEqual(JSON.parse(await readFile(sourceFile, 'utf8')), { kind: 'local', path: real, real }, 'and its real path is recorded from then on')
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'reloadable')?.identity.source.kind, 'local')
})

test('a plugin that is off is not turned on', async (t) => {
  const { host, source, reload } = await rig(t, 'reload: off')
  await host.setEnabled('reloadable', false)
  await writeFile(join(source, 'index.js'), pluginCode('second'))
  const result = await reload()
  assert.equal(result.outcome, 'refused')
  assert.match(result.message, /is off, so nothing was loaded/)
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'reloadable')?.enabled, false)
  assert.equal(host.list('tool').some((entry) => entry.name === 'which'), false, 'none of its code runs')
})

test('a changed manifest loads nothing, records nothing, and asks the person', async (t) => {
  const { host, dir, source, events, which, reload } = await rig(t, 'reload: manifest changed')
  const before = await which()
  const record = await readFile(join(dir, 'plugin-consent.json'), 'utf8')
  await writeFile(join(source, 'harnessdesk.plugin.json'), JSON.stringify({ ...MANIFEST, permissions: { shell: true } }))
  await writeFile(join(source, 'index.js'), pluginCode('wider'))
  const digest = (await host.inspectPlugin(source)).manifestDigest

  const result = await reload()
  assert.equal(result.outcome, 'review')
  assert.match(result.message, /its manifest changed, so nothing was loaded/)
  const asked = events.filter((event) => event.type === 'plugin/review')
  assert.deepEqual(asked, [{ type: 'plugin/review', pluginId: 'reloadable', name: 'Reloadable plugin', source: await realpath(source), manifestDigest: digest }])
  assert.equal(await readFile(join(dir, 'plugin-consent.json'), 'utf8'), record, 'nothing unseen is recorded')
  const after = await which()
  assert.equal(after.pid, before.pid, 'the old code was never stopped')
  assert.equal(after.copy, 'first')
  const installed = JSON.parse(await readFile(join(dir, 'plugins', 'reloadable', 'harnessdesk.plugin.json'), 'utf8')) as { permissions?: Record<string, unknown> }
  assert.notEqual(installed.permissions?.['shell'], true, 'the installed copy keeps the agreed manifest')
})

test('a folder that changed after it was checked is not copied', async (t) => {
  const { host, source, which } = await rig(t, 'reload: moved')
  const before = await which()
  const checked = await folderFingerprint(source)
  await writeFile(join(source, 'index.js'), pluginCode('half'))
  const result = await host.reloadPlugin(source, checked)
  assert.equal(result.outcome, 'moved')
  assert.equal((await which()).pid, before.pid, 'nothing was stopped')
  assert.equal((await which()).copy, 'first')
})

test('a copy that breaks the install rules is refused, and the old code runs on', async (t) => {
  const { dir, source, which, reload } = await rig(t, 'reload: refused copy')
  const before = await which()
  await writeFile(join(dir, 'outside.txt'), 'not the plugin\'s')
  await symlink(join(dir, 'outside.txt'), join(source, 'escape.txt'))
  const result = await reload()
  assert.equal(result.outcome, 'refused')
  assert.match(result.message, /was not reloaded/)
  assert.equal((await which()).pid, before.pid)
  await rm(join(source, 'escape.txt'))

  await writeFile(join(source, 'harnessdesk.plugin.json'), '{ not json')
  const unreadable = await reload()
  assert.equal(unreadable.outcome, 'refused')
  assert.match(unreadable.message, /its manifest could not be read/)
  assert.equal((await which()).pid, before.pid, 'still the old code')
})

test('new code that does not start leaves the plugin stopped with the reason, until a save that starts', async (t) => {
  const { host, source, which, reload } = await rig(t, 'reload: broken code')
  await which()
  await writeFile(join(source, 'index.js'), 'export const plugin = { name: "reloadable", apply() { throw new Error("broken on purpose") } }\n')
  const result = await reload()
  assert.equal(result.outcome, 'failed')
  assert.match(result.message, /broken on purpose/)
  assert.match(result.message, /stays stopped/)
  const state = stateOf(host)
  assert.equal(state?.type, 'failed')
  assert.match(state?.type === 'failed' ? state.message : '', /broken on purpose/, 'the reason is on its page')
  assert.equal(host.list('tool').some((entry) => entry.name === 'which'), false, 'the old code is not kept running behind the failure')

  await writeFile(join(source, 'index.js'), pluginCode('mended'))
  assert.equal((await reload()).outcome, 'reloaded')
  assert.equal((await which()).copy, 'mended')
  assert.equal(stateOf(host)?.type, 'active')
})

test('a call under way when the plugin reloads ends cleanly, as at any stop', async (t) => {
  const { host, source, which, reload } = await rig(t, 'reload: mid-call')
  await which()
  const linger = host.list('tool').find((entry) => entry.name === 'linger')!
  const call = host.invokeTool(linger.id, {}, scope)
  await new Promise((resolve) => setTimeout(resolve, 200))
  await writeFile(join(source, 'index.js'), pluginCode('second'))
  const result = await reload()
  assert.equal(result.outcome, 'reloaded')
  const ended = await call
  assert.equal((ended as { ok: boolean }).ok, false, 'the call fails rather than hangs')
  assert.match(JSON.stringify(ended), /exited|unavailable/)
  assert.equal((await which()).copy, 'second')
})

test('a save read before the plugin was installed again from another folder does not undo that install', async (t) => {
  const { host, dir, store, source, which, reload } = await rig(t, 'reload: reinstalled elsewhere')
  const other = join(dir, 'other')
  await mkdir(join(other, 'pages'), { recursive: true })
  await writeFile(join(other, 'harnessdesk.plugin.json'), JSON.stringify(MANIFEST))
  await writeFile(join(other, 'index.js'), pluginCode('other'))
  // Enough files that the install is still copying when the save is read.
  for (let i = 0; i < 1500; i++) await writeFile(join(other, 'pages', `${i}.txt`), String(i))
  await writeFile(join(source, 'index.js'), pluginCode('second'))

  const shown = await host.inspectPlugin(other)
  const installing = host.installPlugin(other, shown.manifestDigest, { review: shown.review })
  const staging = join(store, '.staging')
  await until(async () => (await readdir(staging).catch(() => [] as string[])).some((name) => name.startsWith('reloadable.install-')), 10_000)
  const result = await reload()
  await installing
  assert.equal(result.outcome, 'refused', result.message)
  assert.match(result.message, /installed again from another folder/)
  assert.equal((await which()).copy, 'other', 'the install the person made last is what runs')
  const record = JSON.parse(await readFile(join(store, 'reloadable', '.harnessdesk-source.json'), 'utf8')) as { path: string; real: string }
  assert.equal(record.real, await realpath(other))
})

test('an uninstall asked for with a reload leaves the plugin removed', async (t) => {
  const { host, source, reload } = await rig(t, 'reload: uninstall')
  await writeFile(join(source, 'index.js'), pluginCode('second'))
  const removing = host.uninstallPlugin('reloadable')
  const result = await reload()
  await removing
  assert.ok(['refused', 'notInstalled'].includes(result.outcome), result.message)
  assert.equal(host.plugins().some((plugin) => plugin.identity.id === 'reloadable'), false)
})
