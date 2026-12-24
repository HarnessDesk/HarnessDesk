import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
}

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
  const host = hosts.make('plugin store', { env: { HARNESSDESK_PLUGINS: plugins }, confine: true, proposedApiAllowed: () => true })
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
  await host.uninstallPlugin('keeper')
  assert.equal(await stored.get('keeper', projects[0], 'state'), undefined)
  assert.equal(await stored.get('keeper', projects[1], 'state'), undefined)
  assert.equal(await stored.get('other', projects[0], 'state'), '2')
})

test('what an uninstall could not remove is not there for a package installed under the same id later', async (t) => {
  const { base, projects, host, stored, call } = await setup(t)
  await call('keeper', 'set', { key: 'state', value: 1 })
  const source = join(base, 'later')
  await cp(join(base, 'plugins', 'keeper'), source, { recursive: true })
  const clear = stored.clear.bind(stored)
  stored.clear = () => Promise.reject(new Error('the disk said no'))
  await host.uninstallPlugin('keeper')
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
