import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { ArtifactStore, JobBoard, PluginStore, PluginWorkHost, setPluginStore, setRunRecordEngine, type HarnessPlugin } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type WorkspaceAdmission } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * A call the host has no folder for runs, and whatever it asks of a folder answers with why there is none: in the host's
 * own process and in a plugin's. The folder that is open is another project's, and nothing of it is read.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const WHY = 'This chat has no folder here.'

const PLUGIN = `
const tried = async (body) => { try { return (await body()) ?? 'done' } catch (error) { return 'refused: ' + error.message } }
export const make = (id, folder) => ({ name: id, inject: ['tools', 'hooks', 'commands', 'context', 'fs', 'shell', 'workspace', 'harness', 'editor'], apply(ctx) {
  const saw = []
  const looks = () => tried(() => ctx.workspace.root)
  const tool = (name, run) => ctx.tools.register({ name: id + '_' + name, description: 'Fixture', inputSchema: { type: 'object' }, execute: async (input) => JSON.stringify(await run(input) ?? null) })
  const ask = {
    root: looks,
    'its other name': () => tried(() => ctx.harness.workspaceRoot),
    'a file by name': () => tried(() => ctx.fs.read('file.txt')),
    'a file by its path': () => tried(() => ctx.fs.read(folder + '/file.txt')),
    'whether one is there': () => tried(() => ctx.fs.exists('file.txt')),
    'a new file': () => tried(() => ctx.fs.write('new.txt', 'text')),
    'a program': () => tried(async () => (await ctx.shell.run('ls', [])).stdout),
    'a program in a folder it names': () => tried(async () => (await ctx.shell.run('ls', [], { cwd: folder })).stdout),
    'a file shown in the editor': () => tried(() => ctx.editor.open(folder + '/file.txt')),
    'what it keeps for the project': () => tried(() => ctx.store.get('k')),
    'a file handed over': () => tried(async () => (await ctx.artifacts.put({ name: 'file.txt', path: folder + '/file.txt' })).name),
    'one by name': () => tried(async () => (await ctx.artifacts.put({ name: 'file.txt', path: 'file.txt' })).name),
    'the run record': () => tried(() => ctx.runRecord.read()),
  }
  tool('asks', async () => Object.fromEntries(await Promise.all(Object.entries(ask).map(async ([what, run]) => [what, await run()]))))
  tool('needs_none', async () => ({ bytes: (await ctx.artifacts.put({ name: 'made.txt', bytes: new Uint8Array([1]) })).name, settings: await ctx.config.get() }))
  tool('saw', async () => saw.splice(0))
  tool('starts', async () => ({ job: (await ctx.jobs.start('look')).id }))
  tool('plain', () => ctx.workspace.root)
  ctx.jobs.define('look', { title: 'Look', run: async (_input, job) => ({ root: await looks(), project: job.project, file: await ask['a file by name'](), own: await tried(async () => {
    await ctx.fs.write(job.workDir + '/own.txt', 'own')
    return (await job.artifacts.put({ name: 'own.txt', path: job.workDir + '/own.txt' })).name
  }), other: await tried(async () => (await job.artifacts.put({ name: 'file.txt', path: folder + '/file.txt' })).name) }) })
  ctx.hooks.register({ event: 'preToolUse', match: ['any_' + id], handle: () => { saw.push('hook') } })
  ctx.hooks.register({ event: 'preToolUse', match: ['guarded_by_' + id], handle: async () => { await ctx.fs.read('file.txt') } })
  ctx.commands.register({ name: id + '-look', description: 'Looks.', run: async () => { saw.push('command ' + await looks()) } })
  ctx.context.register({ label: id, resolve: async () => 'at ' + ctx.workspace.root })
  ctx.context.register({ label: id + ' without one', resolve: async () => 'nothing to look up' })
} })
`

const PROPOSED = ['store', 'files', 'jobs', 'artifacts', 'runRecord', 'config']
const PERMISSIONS = { workspace: { read: true, write: true }, shell: true, storage: true, editor: true } as const

test('what asks for a folder is told why there is none, and everything else runs, in the host and in a plugin’s own process', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-no-place-')))
  const open = join(base, 'open'), store = join(base, 'plugins'), state = join(base, 'state')
  await Promise.all([mkdir(open), mkdir(join(store, 'installed'), { recursive: true })])
  await writeFile(join(open, 'file.txt'), 'of the open folder')
  await writeFile(join(store, 'installed', 'make.mjs'), PLUGIN)
  await writeFile(join(store, 'installed', 'index.mjs'), `import { make } from './make.mjs'\nexport const plugin = make('installed', ${JSON.stringify(open)})\n`)
  await writeFile(join(store, 'installed', 'harnessdesk.plugin.json'), JSON.stringify({ id: 'installed', name: 'Installed', version: '1.0.0', main: './index.mjs', permissions: PERMISSIONS, proposedApi: PROPOSED }))
  setPluginStore(new PluginStore({ directory: join(state, 'plugin-store') }))
  const recordOf: (string | null)[] = []
  setRunRecordEngine({ read: async (_query: unknown, root: string | null) => { recordOf.push(root); return {} } } as never)
  const board = new JobBoard({ directory: join(state, 'jobs') })
  await board.load()
  const host = hosts.make('no place', { env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  host.setPluginWork(new PluginWorkHost({ board, store: new ArtifactStore({ directory: join(state, 'artifacts') }), describeKind: (id, kind) => host.definesJob(id, kind) ? { title: kind } : null }))
  board.setRunner((run) => host.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  t.after(async () => {
    setPluginStore(null)
    setRunRecordEngine(null)
    await board.dispose()
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  const { make } = await import(pathToFileURL(join(store, 'installed', 'make.mjs')).href) as { make(id: string, folder: string): HarnessPlugin['plugin'] }
  await host.loadBuiltin({ manifest: { id: 'builtin', name: 'Builtin', version: '1.0.0', permissions: PERMISSIONS, proposedApi: PROPOSED }, plugin: make('builtin', open) } as unknown as HarnessPlugin)
  await host.loadInstalledPlugins()
  host.setWorkspace({ root: open, branch: 'main' })
  let place: WorkspaceAdmission | undefined = { noPlace: WHY }
  // A call no chat made still works in the open folder.
  host.setShellWorkspaceResolver(async (scope) => scope.sessionId === undefined ? open : place)

  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('chat'), workspaceRoot: open, enterCheckout: true }
  const answer = async (id: string, name: string) => {
    const tool = host.list('tool').find((one) => one.name === `${id}_${name}`)
    assert.ok(tool, `${id} offers ${name}`)
    return host.invokeTool(tool.id, {}, scope)
  }
  const call = async (id: string, name: string): Promise<any> => {
    const said = await answer(id, name)
    assert.equal(said.ok, true, JSON.stringify(said))
    return JSON.parse(said.ok && said.content[0]?.type === 'text' ? said.content[0].text : 'null')
  }
  for (const id of ['builtin', 'installed']) {
    const asked = await call(id, 'asks') as Record<string, string>
    assert.equal(Object.keys(asked).length, 13)
    assert.deepEqual(asked, Object.fromEntries(Object.keys(asked).map((what) => [what, `refused: ${WHY}`])), id)
    assert.deepEqual(await answer(id, 'plain'), { ok: false, error: WHY }, id)
    assert.deepEqual(await call(id, 'needs_none'), { bytes: 'made.txt', settings: {} }, id)
    const { job } = await call(id, 'starts') as { job: string }
    const ran = await board.settled(job)
    assert.deepEqual(ran.result, { root: `refused: ${WHY}`, project: null, file: `refused: ${WHY}`, own: 'own.txt', other: `refused: ${WHY}` }, `${id}: ${ran.error}`)
    // A hook that needs none runs; a guard that cannot look stops the call it guards, and says why.
    assert.equal((await host.runHooks({ event: 'preToolUse', toolName: `any_${id}`, scope })).decision, 'allow', id)
    const guarded = await host.runHooks({ event: 'preToolUse', toolName: `guarded_by_${id}`, scope })
    assert.equal(guarded.decision, 'deny', id)
    assert.ok(guarded.reason?.endsWith(` ${WHY}`), guarded.reason)
    assert.equal(await host.runCommand(`${id}-look`, '', scope), true)
    assert.deepEqual(await call(id, 'saw'), ['hook', `command refused: ${WHY}`], id)
  }
  assert.deepEqual((await host.resolveContext(scope)).map(({ label, text }) => `${label}: ${text}`).sort(),
    ['builtin without one: nothing to look up', 'installed without one: nothing to look up'])
  assert.deepEqual(recordOf, [], 'nobody’s run record was read')

  // The chat's folder is opened: the same calls work in it, and one no chat made never stopped.
  place = open
  for (const id of ['builtin', 'installed']) {
    const asked = await call(id, 'asks') as Record<string, string>
    assert.deepEqual([asked['root'], asked['a file by name'], asked['one by name']], [open, 'of the open folder', 'file.txt'], id)
  }
})
