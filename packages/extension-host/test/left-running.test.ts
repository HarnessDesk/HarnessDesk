import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { ArtifactStore, JobBoard, PluginStore, PluginWorkHost, setPluginStore, type HarnessPlugin } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type WorkspaceAdmission } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * What a call leaves running when it has answered goes on in the folder of that call, in the host's own process and in a
 * plugin's. The folder that is open is another project's. Work a plugin began by itself is in that one, as ever.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const WHY = 'This chat has no folder here.'

const PLUGIN = `
const tried = async (body) => { try { return (await body()) ?? 'done' } catch (error) { return 'refused: ' + error.message } }
export const make = (id) => ({ name: id, inject: ['tools', 'hooks', 'commands', 'fs', 'shell', 'workspace', 'android'], apply(ctx) {
  const left = []
  const look = async (who) => ({ who, root: await tried(() => ctx.workspace.root), read: await tried(() => ctx.fs.read('file.txt')), wrote: await tried(() => ctx.fs.write('by-' + id + '-' + who + '.txt', 'x')),
    program: await tried(async () => (await ctx.shell.run('pwd', [])).stdout.trim()), kept: await tried(async () => { await ctx.store.set('k', who); return ctx.store.get('k') }),
    put: await tried(async () => (await ctx.artifacts.put({ name: 'file.txt', path: 'file.txt' })).name), job: await tried(async () => (await ctx.jobs.start('look', { who })).id),
    device: await tried(async () => { await ctx.android.devices() }) })
  const leave = (who) => { setTimeout(() => { look(who).then(said => left.push(said)) }, 60) }
  const tool = (name, run) => ctx.tools.register({ name: id + '_' + name, description: 'Fixture', inputSchema: { type: 'object' }, execute: async (input) => JSON.stringify(await run(input) ?? null) })
  tool('leaves', () => { leave('tool') })
  tool('left', () => left.splice(0))
  ctx.hooks.register({ event: 'preToolUse', match: ['hooked_' + id], handle: () => { leave('hook') } })
  ctx.hooks.register({ event: 'preToolUse', match: ['starting_' + id], handle: async () => { left.push({ job: (await ctx.jobs.start('look')).id }) } })
  ctx.commands.register({ name: id + '-leaves', description: 'Leaves work running.', run: () => { leave('command') } })
  ctx.jobs.define('look', { title: 'Look', run: async (_input, job) => ({ root: await tried(() => ctx.workspace.root), project: job.project }) })
  ctx.jobs.define('leaves', { title: 'Leave', run: async () => { leave('job') } })
  tool('job', async () => (await ctx.jobs.start('leaves')).id)
  leave('itself')
} })
`

const PROPOSED = ['store', 'jobs', 'artifacts']
const PERMISSIONS = { workspace: { read: true, write: true }, shell: true, storage: true, android: true } as const

test('what a call leaves running goes on in the folder of that call, and never in the one that is open', { skip: process.platform === 'win32' }, async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-left-running-')))
  const open = join(base, 'open'), own = join(base, 'own'), store = join(base, 'plugins'), state = join(base, 'state')
  await Promise.all([mkdir(open), mkdir(own), mkdir(join(store, 'installed'), { recursive: true })])
  await Promise.all([writeFile(join(open, 'file.txt'), 'open'), writeFile(join(own, 'file.txt'), 'own'), writeFile(join(store, 'installed', 'make.mjs'), PLUGIN)])
  await writeFile(join(store, 'installed', 'index.mjs'), `import { make } from './make.mjs'\nexport const plugin = make('installed')\n`)
  await writeFile(join(store, 'installed', 'harnessdesk.plugin.json'), JSON.stringify({ id: 'installed', name: 'Installed', version: '1.0.0', main: './index.mjs', permissions: PERMISSIONS, proposedApi: PROPOSED }))
  setPluginStore(new PluginStore({ directory: join(state, 'plugin-store') }))
  const board = new JobBoard({ directory: join(state, 'jobs') })
  await board.load()
  const host = hosts.make('left running', { env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  const work = new PluginWorkHost({ board, store: new ArtifactStore({ directory: join(state, 'artifacts') }), describeKind: (id, kind) => host.definesJob(id, kind) ? { title: kind } : null })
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
  let place: WorkspaceAdmission = { root: own, enterCheckout: true }
  host.setShellWorkspaceResolver(async (scope) => scope.sessionId === undefined ? open : place)
  host.setWorkspace({ root: open, branch: 'main' })
  const { make } = await import(pathToFileURL(join(store, 'installed', 'make.mjs')).href) as { make(id: string): HarnessPlugin['plugin'] }
  await host.loadBuiltin({ manifest: { id: 'builtin', name: 'Builtin', version: '1.0.0', permissions: PERMISSIONS, proposedApi: PROPOSED }, plugin: make('builtin') } as unknown as HarnessPlugin)
  await host.loadInstalledPlugins()

  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('chat') }
  const call = async (id: string, name: string): Promise<any> => {
    const said = await host.invokeTool(host.list('tool').find((one) => one.name === `${id}_${name}`)!.id, {}, scope)
    assert.equal(said.ok, true, JSON.stringify(said))
    return JSON.parse(said.ok && said.content[0]?.type === 'text' ? said.content[0].text : 'null')
  }
  const left = async (id: string): Promise<Record<string, string>> => {
    for (let i = 0; i < 200; i++) {
      const [one] = await call(id, 'left')
      if (one) return one
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('It left nothing.')
  }
  const jobOf = async ({ job }: Record<string, string>) => { const { result, conversation, error } = await board.settled(job!); return { result, conversation, error } }
  const chat = { runtime: 'fixture', sessionId: 'chat' }
  const device = 'refused: Refused: a plugin reaches Android devices only while one of its calls runs, not in the background.'
  for (const id of ['builtin', 'installed']) {
    // What it began as it started, for no call.
    const itself = await left(id)
    assert.deepEqual([itself['who'], itself['root'], itself['read'], itself['program'], itself['put']], ['itself', open, 'open', open, 'file.txt'], id)
    assert.deepEqual(await jobOf(itself), { result: { root: open, project: open }, conversation: undefined, error: undefined }, id)

    for (const who of ['tool', 'hook', 'command', 'job']) for (const [root, read] of [[own, 'own'], [null, null]] as const) {
      place = root ? { root, enterCheckout: true } : { noPlace: WHY }
      if (who === 'tool') await call(id, 'leaves')
      else if (who === 'hook') assert.equal((await host.runHooks({ event: 'preToolUse', toolName: `hooked_${id}`, scope })).decision, 'allow')
      else if (who === 'command') assert.equal(await host.runCommand(`${id}-leaves`, '', scope), true)
      else await board.settled(await call(id, 'job'))
      const said = await left(id), what = `${id}, ${who}, ${root ? 'in its folder' : 'without one'}`
      const refused = `refused: ${WHY}`
      assert.deepEqual([said['who'], said['root'], said['read'], said['wrote'], said['kept']], root ? [who, root, read, 'done', who] : [who, refused, refused, refused, refused], what)
      // Once a job is over, its code starts no program and hands no file over.
      if (who !== 'job') assert.deepEqual([said['program'], said['put']], root ? [root, 'file.txt'] : [refused, refused], what)
      if (id === 'installed') assert.equal(said['device'], device, what)
      assert.deepEqual(await jobOf(said), { result: { root: root ?? refused, project: root }, conversation: chat, error: undefined }, what)
    }
    // And a job a hook starts while its call waits for it is of that call's conversation too.
    place = own
    await host.runHooks({ event: 'preToolUse', toolName: `starting_${id}`, scope })
    assert.deepEqual(await jobOf(await left(id)), { result: { root: own, project: own }, conversation: chat, error: undefined }, id)
  }
  assert.deepEqual((await readdir(open)).sort(), ['by-builtin-itself.txt', 'by-installed-itself.txt', 'file.txt'])
})
