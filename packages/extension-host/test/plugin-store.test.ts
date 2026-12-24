import assert from 'node:assert/strict'
import fs, { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, test } from 'node:test'

import { ArtifactStore, JobBoard, PluginStore, PluginWorkHost, setPluginStore } from '@harnessdesk/cordis-host'

import { Hosts } from './hosts.js'

/**
 * `ctx.store` and the `files` proposal through an installed plugin's own
 * process: the data and the files are the host's to write, and which plugin,
 * which project and which job a call is for is the host's record of the call.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const PLUGIN = `
const tried = async (body) => { try { return (await body()) ?? 'done' } catch (error) { return 'refused: ' + error.message } }
const forged = (call) => new Promise((resolve) => {
  const id = 900000 + Math.floor(Math.random() * 90000)
  let buffered = ''
  const listen = (chunk) => {
    buffered += String(chunk)
    for (const line of buffered.split('\\n')) {
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message?.response === id) { process.stdin.off('data', listen); return resolve(message.error ? 'refused: ' + message.error.message : message.result ?? 'done') }
    }
  }
  process.stdin.on('data', listen)
  process.stdout.write(JSON.stringify({ request: id, method: 'capability/call', params: { call } }) + '\\n')
})
export const plugin = { name: 'keeper', inject: ['tools', 'fs'], apply(ctx) {
  const tool = (name, run) => ctx.tools.register({ name: 'ID_' + name, description: 'Fixture', inputSchema: { type: 'object' }, execute: async (input) => JSON.stringify(await run(input)) })
  tool('set', (input) => tried(() => ctx.store.set(input.key, input.value)))
  tool('get', (input) => tried(async () => ({ value: await ctx.store.get(input.key), keys: await ctx.store.keys() })))
  tool('forge', async () => ({
    set: await forged({ kind: 'store', method: 'set', key: 'k', json: '1' }),
    bytes: await forged({ kind: 'fs', method: 'write', path: 'forged.bin', content: 'AAEC', encoding: 'base64' }),
    folder: await forged({ kind: 'fs', method: 'mkdir', path: 'forged' }),
  }))
  try {
    ctx.jobs.define('make', { title: 'Make files', async run(input, job) {
      const file = job.workDir + '/frames/one.bin'
      const wrote = await tried(() => ctx.fs.write(file, new Uint8Array([0, 255, 7]), { folders: true }))
      return {
        workDir: job.workDir, wrote,
        read: await tried(async () => [...await ctx.files.read(file)]),
        folder: await tried(() => ctx.files.mkdir(job.workDir + '/more')),
        beside: await tried(() => ctx.fs.write(job.workDir + '/../beside.txt', 'text')),
        checkout: await tried(() => ctx.fs.write(input.checkout, 'text')),
        kept: await tried(async () => (await job.artifacts.put({ name: 'one.bin', path: file })).name),
        stored: await tried(() => ctx.store.set('from-job', true)),
      }
    } })
  } catch {}
} }
`

interface Setup {
  readonly plugins?: Readonly<Record<string, { readonly permissions?: Record<string, unknown>; readonly proposedApi?: readonly string[] }>>
  /** How long the installer may take, with a clean-up that takes longer. */
  readonly slowCleanUp?: number
}

/** The installer's process, and no plugin's, with a clean-up that never ends. */
const SLOW_CLEAN_UP = `import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
const rm = fs.rm
fs.rm = (path, ...rest) => /\\.(previous|removed)-/.test(String(path)) ? new Promise(() => { setInterval(() => {}, 1000) }) : rm(path, ...rest)
syncBuiltinESMExports()
`

const setup = async (t: { after(fn: () => unknown): void }, spec: Setup = {}) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-plugin-store-host-')))
  const plugins = join(base, 'plugins')
  const projects = [join(base, 'a'), join(base, 'b')] as const
  await Promise.all(projects.map((project) => mkdir(project)))
  for (const [id, manifest] of Object.entries(spec.plugins ?? { keeper: {} })) {
    await mkdir(join(plugins, id), { recursive: true })
    await writeFile(join(plugins, id, 'harnessdesk.plugin.json'), JSON.stringify({
      id, name: id, version: '1.0.0', main: './index.mjs',
      permissions: manifest.permissions ?? { storage: true },
      proposedApi: manifest.proposedApi ?? ['store', 'files', 'jobs', 'artifacts'],
    }))
    await writeFile(join(plugins, id, 'index.mjs'), PLUGIN.replace('ID_', `${id}_`))
  }
  const stored = new PluginStore({ directory: join(base, 'state', 'plugin-store') })
  setPluginStore(stored)
  const board = new JobBoard({ directory: join(base, 'state', 'jobs') })
  const artifacts = new ArtifactStore({ directory: join(base, 'state', 'artifacts') })
  await board.load()
  const slow = join(base, 'slow.mjs')
  if (spec.slowCleanUp) await writeFile(slow, SLOW_CLEAN_UP)
  const host = hosts.make('plugin store', {
    env: { HARNESSDESK_PLUGINS: plugins, ...(spec.slowCleanUp ? { NODE_OPTIONS: `--import=${pathToFileURL(slow).href}` } : {}) },
    ...(spec.slowCleanUp ? { invokeTimeoutMs: spec.slowCleanUp } : {}), confine: true, proposedApiAllowed: () => true,
  })
  const work = new PluginWorkHost({ board, store: artifacts, describeKind: (id, kind) => host.definesJob(id, kind) ? { title: kind } : null })
  host.setPluginWork(work)
  board.setRunner((run) => host.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  t.after(async () => {
    setPluginStore(null)
    await board.dispose()
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  host.setWorkspace({ root: projects[0], branch: null })
  await host.loadInstalledPlugins()
  const call = async (plugin: string, name: string, input: Record<string, unknown> = {}): Promise<unknown> => {
    const tool = host.list('tool').find((one) => one.name === `${plugin}_${name}`)
    assert.ok(tool, `${plugin} offers ${name}`)
    const answer = await host.invokeTool(tool.id, input, {})
    assert.equal(answer.ok, true, JSON.stringify(answer))
    return JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : 'null')
  }
  const run = async (plugin: string, input: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const permissions = host.plugins().find((one) => one.identity.id === plugin)!.permissions
    const started = await work.startJob({ id: plugin, permissions }, { kind: 'make', startedBy: 'person', input, scope: { workspaceRoot: projects[0] } })
    const done = await board.settled(started.id)
    assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
    return done.result as Record<string, unknown>
  }
  return { base, projects, host, stored, artifacts, call, run }
}

test('what a confined plugin keeps is its own, for the project that is open', async (t) => {
  const { projects, host, call } = await setup(t, { plugins: { keeper: {}, other: {} } })
  assert.equal(await call('keeper', 'set', { key: 'state', value: { seen: 3 } }), 'done')
  assert.deepEqual(await call('keeper', 'get', { key: 'state' }), { value: { seen: 3 }, keys: ['state'] })
  assert.deepEqual(await call('other', 'get', { key: 'state' }), { keys: [] }, 'another plugin sees neither the value nor the key')
  host.setWorkspace({ root: projects[1], branch: null })
  assert.deepEqual(await call('keeper', 'get', { key: 'state' }), { keys: [] }, 'nor does the same plugin in another project')
})

test('without the storage grant the store is refused, and a job’s own folder with it', async (t) => {
  const { projects, call, run } = await setup(t, { plugins: { keeper: { permissions: { workspace: { read: true, write: true } } } } })
  assert.match(String(await call('keeper', 'set', { key: 'state', value: 1 })), /refused: Permission denied: storage/)
  const outcome = await run('keeper', { checkout: join(projects[0], 'note.txt') })
  assert.match(String(outcome['wrote']), /refused: Permission denied: storage/)
  assert.match(String(outcome['read']), /refused: Permission denied: storage/)
  assert.equal(outcome['checkout'], 'done', 'the checkout is the workspace grant’s, which it has')
})

test('a plugin that named neither proposal is refused by the parent, whatever its process sends', async (t) => {
  const { projects, call, stored } = await setup(t, { plugins: { keeper: { permissions: { storage: true, workspace: { read: true, write: true } }, proposedApi: [] } } })
  assert.match(String(await call('keeper', 'set', { key: 'k', value: 1 })), /refused: .*ctx\.store is a proposed API/)
  const forged = await call('keeper', 'forge') as Record<string, string>
  assert.match(forged['set']!, /refused: .*ctx\.store is a proposed API/)
  assert.match(forged['bytes']!, /refused: .*ctx\.files is a proposed API/)
  assert.match(forged['folder']!, /refused: .*ctx\.files is a proposed API/)
  assert.deepEqual(await stored.keys('keeper', projects[0]), [])
})

test('a confined job writes its own folder, reads it back and puts from it, and nothing beside it', async (t) => {
  const { projects, stored, artifacts, run } = await setup(t)
  const outcome = await run('keeper', { checkout: join(projects[0], 'note.txt') })
  assert.equal(outcome['wrote'], 'done')
  assert.deepEqual(outcome['read'], [0, 255, 7])
  assert.equal(outcome['folder'], 'done')
  assert.match(String(outcome['beside']), /refused: Permission denied/)
  assert.match(String(outcome['checkout']), /refused: Permission denied: workspace\.write/)
  assert.equal(outcome['kept'], 'one.bin')
  assert.deepEqual([...await artifacts.read(artifacts.list({ plugin: 'keeper' })[0]!.id)], [0, 255, 7])
  assert.equal(await stored.get('keeper', projects[0], 'from-job'), 'true', 'a job keeps data for the project it runs for')
  await assert.rejects(readFile(join(String(outcome['workDir']), 'frames/one.bin')), /ENOENT/, 'the folder goes with the job')
})

test('uninstalling a plugin removes what it kept in every project, and no other plugin’s', async (t) => {
  const { projects, host, stored, call } = await setup(t, { plugins: { keeper: {}, other: {} } })
  await call('keeper', 'set', { key: 'state', value: 1 })
  await call('other', 'set', { key: 'state', value: 2 })
  await stored.set('keeper', projects[1], 'state', '3')
  assert.deepEqual(await host.uninstallPlugin('keeper'), {})
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
  assert.equal(await stored.get('keeper', projects[1], 'state'), undefined)
  assert.equal(await stored.get('other', projects[0], 'state'), '2')
})

test('a plugin whose folder is gone starts with nothing kept when it is installed again, whatever the consent record says', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  const source = join(base, 'again')
  await cp(join(base, 'plugins', 'keeper'), source, { recursive: true })
  const { manifestDigest, review } = await host.inspectPlugin(source)
  await host.installPlugin(source, manifestDigest, { review })
  await call('keeper', 'set', { key: 'state', value: 1 })
  // An uninstall that was cut short after its files went: the record of the yes and the data are both still there.
  await host.dispose()
  await rm(join(base, 'plugins', 'keeper'), { recursive: true })
  const later = hosts.make('plugin store, started again', { env: { HARNESSDESK_PLUGINS: join(base, 'plugins') }, confine: true, proposedApiAllowed: () => true })
  t.after(() => later.dispose())
  later.setWorkspace({ root: projects[0], branch: null })
  await later.loadInstalledPlugins()
  assert.equal(await stored.get('keeper', projects[0], 'state'), '1')
  await later.installPlugin(source, manifestDigest)
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('an update cut short between its two moves loses nothing the plugin kept, unless the next install is from another place', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  const plugins = join(base, 'plugins'), source = join(base, 'again'), elsewhere = join(base, 'elsewhere')
  for (const folder of [source, elsewhere]) await cp(join(plugins, 'keeper'), folder, { recursive: true })
  const { manifestDigest, review } = await host.inspectPlugin(source)
  await host.installPlugin(source, manifestDigest, { review })
  await call('keeper', 'set', { key: 'state', value: 1 })
  await host.dispose()
  // The installed copy was set aside, and the new one never took its place.
  const cutShort = async () => {
    await rm(join(plugins, '.previous', 'keeper'), { recursive: true, force: true })
    await rename(join(plugins, 'keeper'), join(plugins, '.previous', 'keeper'))
    const next = hosts.make('plugin store, cut short', { env: { HARNESSDESK_PLUGINS: plugins }, confine: true, proposedApiAllowed: () => true })
    t.after(() => next.dispose())
    next.setWorkspace({ root: projects[0], branch: null })
    await next.loadInstalledPlugins()
    assert.equal(next.plugins().some((plugin) => plugin.identity.id === 'keeper'), false)
    return next
  }
  const second = await cutShort()
  const read = await second.inspectPlugin(source)
  await second.installPlugin(source, read.manifestDigest, { review: read.review })
  assert.equal(await stored.get('keeper', projects[0], 'state'), '1', 'the same package goes on with what it kept')
  await second.dispose()
  const third = await cutShort()
  const other = await third.inspectPlugin(elsewhere)
  await third.installPlugin(elsewhere, other.manifestDigest, { review: other.review })
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined, 'another package starts with nothing')
})

test('a listed plugin whose folder is gone hands nothing on to a package from another place', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  const plugins = join(base, 'plugins'), source = join(base, 'again'), elsewhere = join(base, 'elsewhere')
  for (const folder of [source, elsewhere]) await cp(join(plugins, 'keeper'), folder, { recursive: true })
  const install = async (folder: string) => {
    const shown = await host.inspectPlugin(folder)
    await host.installPlugin(folder, shown.manifestDigest, { review: shown.review })
    return shown
  }
  await install(source)
  await call('keeper', 'set', { key: 'state', value: 1 })
  await rm(join(plugins, 'keeper'), { recursive: true })
  await rm(join(plugins, '.previous'), { recursive: true, force: true })
  assert.ok(host.plugins().some((plugin) => plugin.identity.id === 'keeper'), 'it is listed until the desk starts again')
  assert.equal((await install(elsewhere)).alreadyInstalled, false, 'there is no copy to replace')
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('the copy a package from another place replaced is no update cut short, and gets nothing of what came after it', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  const plugins = join(base, 'plugins'), source = join(base, 'again'), elsewhere = join(base, 'elsewhere')
  for (const folder of [source, elsewhere]) await cp(join(plugins, 'keeper'), folder, { recursive: true })
  const install = async (folder: string) => {
    const shown = await host.inspectPlugin(folder)
    await host.installPlugin(folder, shown.manifestDigest, { review: shown.review })
  }
  await install(source)
  await install(elsewhere)
  await call('keeper', 'set', { key: 'state', value: 1 })
  await rm(join(plugins, 'keeper'), { recursive: true })
  await install(source)
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('an uninstall is done once the plugin is out of its place, though some of its files will not go', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  const kept = join(base, 'plugins', 'keeper', 'fixed'), staging = join(base, 'plugins', '.staging')
  await mkdir(kept)
  await writeFile(join(kept, 'one.txt'), 'one')
  await chmod(kept, 0o555)
  await call('keeper', 'set', { key: 'state', value: 1 })
  try {
    assert.deepEqual(await host.uninstallPlugin('keeper'), {})
    assert.equal((await readdir(staging)).length, 1, 'what will not go is out of its place')
  } finally {
    await chmod(kept, 0o755).catch(() => undefined)
    for (const left of await readdir(staging)) await chmod(join(staging, left, 'fixed'), 0o755)
  }
  assert.equal(host.plugins().some((plugin) => plugin.identity.id === 'keeper'), false)
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('an install or uninstall is what is on disk, though the clean-up after it never answers', async (t) => {
  const { base, projects, host, stored, call } = await setup(t, { slowCleanUp: 5000 })
  const source = join(base, 'again'), manifest = join(source, 'harnessdesk.plugin.json')
  await cp(join(base, 'plugins', 'keeper'), source, { recursive: true })
  const install = async (version: string) => {
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')) as object, version }))
    const shown = await host.inspectPlugin(source)
    await host.installPlugin(source, shown.manifestDigest, { review: shown.review })
    return host.plugins().find((plugin) => plugin.identity.id === 'keeper')
  }
  // The second has no copy kept before it to clean up; the third has.
  for (const version of ['1.1.0', '1.2.0', '1.3.0']) {
    const now = await install(version)
    assert.deepEqual([now?.identity.version, now?.state.type], [version, 'active'])
  }
  await call('keeper', 'set', { key: 'state', value: 1 })
  assert.deepEqual(await host.uninstallPlugin('keeper'), {})
  assert.equal(host.plugins().some((plugin) => plugin.identity.id === 'keeper'), false)
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('an install refused by the installer is not taken for done where the folder it would replace could not be looked at', async (t) => {
  const { base, host } = await setup(t)
  const plugins = join(base, 'plugins'), source = join(base, 'again')
  await cp(join(plugins, 'keeper'), source, { recursive: true })
  const first = await host.inspectPlugin(source)
  await host.installPlugin(source, first.manifestDigest, { review: first.review })
  // Other code under the same manifest, and a file where the installer stages its copy.
  await writeFile(join(source, 'more.mjs'), '')
  await rm(join(plugins, '.staging'), { recursive: true, force: true })
  await writeFile(join(plugins, '.staging'), '')
  const shown = await host.inspectPlugin(source)
  const record = await readFile(join(base, 'plugin-consent.json'), 'utf8')
  const look = fs.lstat as (path: unknown, options?: { readonly bigint?: boolean }) => Promise<unknown>
  let failed = false
  const failing = t.mock.method(fs, 'lstat', ((path: unknown, options?: { readonly bigint?: boolean }) => {
    if (failed || !options?.bigint || path !== join(plugins, 'keeper')) return look(path, options)
    failed = true
    return Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
  }) as typeof fs.lstat)
  syncBuiltinESMExports()
  try {
    await assert.rejects(host.installPlugin(source, shown.manifestDigest, { review: shown.review }), /EIO|\.staging/)
  } finally {
    failing.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(failed, true)
  assert.equal(await readFile(join(base, 'plugin-consent.json'), 'utf8'), record)
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'keeper')?.state.type, 'active', 'the version that was running runs again')
})

test('an uninstall whose question named no saved data is not done once there is some', async (t) => {
  const { projects, host, stored, call } = await setup(t)
  assert.equal(await host.pluginDataKept('keeper'), false)
  await call('keeper', 'set', { key: 'state', value: 1 })
  await assert.rejects(host.uninstallPlugin('keeper', { expectNoData: true }), /keeper saved data in HarnessDesk after you were asked, so it was not uninstalled\. Uninstall it again/)
  assert.equal(await stored.get('keeper', projects[0], 'state'), '1')
  // It goes on as before, and the next question is answered with the data named.
  assert.deepEqual(await call('keeper', 'get', { key: 'state' }), { value: 1, keys: ['state'] })
  assert.deepEqual(await host.uninstallPlugin('keeper'), {})
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
})

test('an uninstall whose question named no saved data goes on while there is none', async (t) => {
  const { host } = await setup(t)
  assert.deepEqual(await host.uninstallPlugin('keeper', { expectNoData: true }), {})
  assert.equal(host.plugins().some((plugin) => plugin.identity.id === 'keeper'), false)
})

test('a plugin that kept something is told from one that did not, before it is uninstalled', async (t) => {
  const { projects, host, stored } = await setup(t, { plugins: { keeper: {}, other: {} } })
  assert.equal(await host.pluginDataKept('keeper'), false)
  await stored.set('keeper', projects[1], 'state', '1')
  assert.equal(await host.pluginDataKept('keeper'), true, 'in a project that is not open')
  assert.equal(await host.pluginDataKept('other'), false)
  const holds = stored.holds.bind(stored)
  stored.holds = () => Promise.reject(new Error('the disk said no'))
  assert.equal(await host.pluginDataKept('keeper'), null, 'it cannot be told')
  stored.holds = holds
  await host.loadBuiltin({ manifest: { id: 'keeper', name: 'Keeper, built in' }, plugin: { name: 'keeper', apply() {} } })
  assert.equal(await host.pluginDataKept('keeper'), false, 'the built-in keeps it, so removing the copy deletes none')
})

test('what an uninstall could not remove is not there for a package installed under the same id later', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  await call('keeper', 'set', { key: 'state', value: 1 })
  const source = join(base, 'later')
  await cp(join(base, 'plugins', 'keeper'), source, { recursive: true })
  const clear = stored.clear.bind(stored)
  stored.clear = () => Promise.reject(new Error('the disk said no'))
  assert.deepEqual(await host.uninstallPlugin('keeper'), { dataLeft: 'the disk said no' })
  assert.equal(host.plugins().some((plugin) => plugin.identity.id === 'keeper'), false, 'it is uninstalled all the same')
  assert.equal(await stored.get('keeper', projects[0], 'state'), '1')
  const { manifestDigest } = await host.inspectPlugin(source)
  await assert.rejects(host.installPlugin(source, manifestDigest), /the disk said no/)
  stored.clear = clear
  await host.installPlugin(source, manifestDigest)
  assert.deepEqual(await call('keeper', 'get', { key: 'state' }), { keys: [] })
  // Installed again over itself, it keeps what it has.
  await call('keeper', 'set', { key: 'state', value: 2 })
  await host.installPlugin(source, manifestDigest)
  assert.deepEqual(await call('keeper', 'get', { key: 'state' }), { value: 2, keys: ['state'] })
})

test('removing a copy a built-in has taken over leaves the data the built-in keeps under that id', async (t) => {
  const { projects, host, stored, call } = await setup(t)
  await call('keeper', 'set', { key: 'state', value: 1 })
  await host.loadBuiltin({ manifest: { id: 'keeper', name: 'Keeper, built in' }, plugin: { name: 'keeper', apply() {} } })
  await host.uninstallPlugin('keeper')
  assert.equal(await stored.get('keeper', projects[0], 'state'), '1')
})
