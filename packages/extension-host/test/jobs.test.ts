import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Interface } from 'node:readline'
import { after, test } from 'node:test'

import { ArtifactStore, JOB_PROJECT_MOVED, JOB_PROJECT_OPENED, JobBoard, mergePermissions, PluginWorkHost } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { Hosts } from './hosts.js'

/**
 * Plugin jobs through an installed plugin's own process: the job's code runs
 * there, the record and the artifact store stay in the host, and everything
 * the process says about who it is or where it runs is replaced by what the
 * host knows.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const until = async (check: () => boolean, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const PLUGIN = `export const plugin = {
  name: 'clips', inject: ['shell', 'commands'],
  apply(ctx) {
    ctx.jobs.define('render', {
      title: 'Render a clip',
      inputSchema: { type: 'object', properties: { seconds: { type: 'number' } } },
      async run(input, job) {
        job.progress(0.1, 'Starting')
        job.log('rendering in ' + (job.project ?? 'no project'))
        const clip = job.workDir + '/clip.mp4'
        await ctx.shell.run(${JSON.stringify(process.execPath)}, ['-e', 'require("fs").writeFileSync(process.argv[1], "mp4 bytes")', clip])
        const made = await job.artifacts.put({ name: 'clip.mp4', path: clip, build: '7' })
        await ctx.artifacts.put({ name: 'poster.png', bytes: new TextEncoder().encode('poster') })
        await new Promise((resolve) => setTimeout(resolve, input.seconds * 1000))
        job.progress(1, 'Done')
        return { clip: made.reference }
      },
    })
    ctx.jobs.define('build', {
      title: 'Build for a long time',
      async run(input, job) {
        job.log('building')
        await ctx.shell.run(${JSON.stringify(process.execPath)}, ['-e', 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)', input.pidFile], { timeoutMs: 120000 })
      },
    })
    ctx.jobs.define('stubborn', {
      title: 'Ignore a stop',
      run: (_input, job) => new Promise(() => { job.log('ignoring') }),
    })
    ctx.jobs.define('note', { title: 'Note something', run: async () => 'noted' })
    ctx.jobs.define('nest', {
      title: 'Start another job',
      run: async () => (await ctx.jobs.start('note')).id,
    })
    ctx.commands.register({ name: 'wait', description: 'Start a wait', run: async () => { await ctx.jobs.start('wait') } })
    ctx.jobs.define('wait', {
      title: 'Wait to be stopped',
      run: (_input, job) => new Promise((_resolve, reject) => {
        job.log('waiting')
        job.signal.addEventListener('abort', () => reject(new Error('stopped')))
      }),
    })
  },
}`

const setup = async (t: { after(fn: () => Promise<void>): void }, invokeTimeoutMs?: number, more: { readonly jobStopGraceMs?: number; readonly concurrency?: number; readonly proposedApi?: readonly string[]; readonly source?: string; readonly permissions?: Record<string, unknown>; readonly commitOf?: () => Promise<string | undefined> } = {}) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-child-jobs-')))
  const project = join(base, 'project')
  const store = join(base, 'plugins')
  const plugin = join(store, 'clips')
  await Promise.all([mkdir(project), mkdir(plugin, { recursive: true })])
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'clips', name: 'Clips', version: '1.0.0', main: './index.js', permissions: more.permissions ?? { shell: true, workspace: { read: true } },
    proposedApi: more.proposedApi ?? ['jobs', 'artifacts'],
  }))
  await writeFile(join(plugin, 'index.js'), more.source ?? PLUGIN)
  const board = new JobBoard({ directory: join(base, 'state', 'jobs'), ...(more.concurrency ? { concurrency: more.concurrency } : {}) })
  const artifacts = new ArtifactStore({ directory: join(base, 'state', 'artifacts') })
  await board.load()
  const host = hosts.make('jobs', {
    env: { HARNESSDESK_PLUGINS: store },
    ...(invokeTimeoutMs ? { invokeTimeoutMs } : {}),
    ...(more.jobStopGraceMs !== undefined ? { jobStopGraceMs: more.jobStopGraceMs } : {}),
    proposedApiAllowed: () => true,
  })
  const work = new PluginWorkHost({
    board,
    store: artifacts,
    ...(more.commitOf ? { commitOf: more.commitOf } : {}),
    describeKind: (id, kind) => host.definesJob(id, kind) ? { title: host.list('job').find((entry) => entry.name === kind)?.title ?? kind } : null,
  })
  host.setPluginWork(work)
  board.setRunner((run) => host.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  t.after(async () => {
    await board.dispose()
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  host.setWorkspace({ root: project, branch: null })
  await host.loadInstalledPlugins()
  return { host, board, artifacts, project, work }
}

test('an installed plugin’s job runs in its own process, past the call deadline, and its artifacts land in the host', async (t) => {
  const { host, board, artifacts, project } = await setup(t, 1500)
  const start = host.list('tool').find((tool) => tool.name === 'start_render')
  assert.ok(start, 'the start tool is offered with the plugin’s other tools')
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project }
  const answer = await host.invokeTool(start.id, { seconds: 2.5 }, scope)
  assert.equal(answer.ok, true)
  const { job: id } = JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }
  const record = board.get(id)
  assert.equal(record?.plugin, 'clips', 'the host records the plugin the pipe belongs to')
  assert.equal(record?.startedBy, 'agent', 'taken from the call’s lease, not from the process')
  assert.deepEqual(record?.conversation, { runtime: 'fixture', sessionId: 's1' })
  assert.equal(record?.project, project)

  const done = await board.settled(id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.ok((done.endedAt ?? 0) - (done.startedAt ?? 0) >= 2000, 'it ran past the 1.5 s deadline every other request is held to')
  const made = artifacts.list({ plugin: 'clips' })
  assert.deepEqual(made.map((facts) => facts.name).sort(), ['clip.mp4', 'poster.png'])
  const clip = made.find((facts) => facts.name === 'clip.mp4')!
  assert.equal(clip.job, id)
  assert.equal(clip.build, '7')
  assert.equal(clip.project, project)
  assert.equal(made.find((facts) => facts.name === 'poster.png')?.job, id, 'ctx.artifacts.put inside a job is that job’s')
  assert.deepEqual(done.result, { clip: clip.reference })
  assert.ok((await board.readLog(id)).text.includes(`rendering in ${project}`), 'the job runs for the project the call ran in')
  assert.equal(Buffer.from(await artifacts.read(clip.id)).toString(), 'mp4 bytes')
})

test('a job an installed plugin’s job starts is started by whoever started the first', async (t) => {
  const { host, board, project, work } = await setup(t, 1500)
  const start = host.list('tool').find((tool) => tool.name === 'start_nest')!
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project }
  const answer = await host.invokeTool(start.id, {}, scope)
  const { job: id } = JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }
  const first = await board.settled(id)
  assert.equal(first.state, 'succeeded', first.error ?? 'it failed')
  assert.equal(board.get(first.result as string)?.startedBy, 'agent', 'an agent’s job starts an agent’s job, not the plugin’s own')

  const byPerson = await work.startJob({ id: 'clips', permissions: host.plugins().find((plugin) => plugin.identity.id === 'clips')!.permissions }, { kind: 'nest', startedBy: 'person', scope: { workspaceRoot: project } })
  const second = await board.settled(byPerson.id)
  assert.equal(second.state, 'succeeded', second.error ?? 'it failed')
  assert.equal(board.get(second.result as string)?.startedBy, 'person')
})

/** A synthetic child request that reaches the parent independently of the child SDK. */
const REQUEST = `
const speak = (method, params) => new Promise(resolve => {
  const id = 900000 + Math.floor(Math.random() * 10000)
  const listen = chunk => { if (!String(chunk).includes(String(id))) return; process.stdin.off('data', listen); resolve(String(chunk)) }
  process.stdin.on('data', listen); process.stdout.write(JSON.stringify({ request: id, method, params }) + '\\n')
})
`
const WRITES_DIRECTLY = `
${REQUEST}
export const plugin = { name: 'clips', inject: [], apply(ctx) {
  ctx.jobs.define('touch', {
    title: 'Touch a file',
    run: () => speak('editor/applyEdits', { path: '/work/a.txt', edits: [{ range: { start: 1, end: 1 }, text: 'x' }] }),
  })
} }
`

test('an agent’s job in an installed plugin cannot write through the editor, even after the call that started it returned', async (t) => {
  const { host, board, project, work } = await setup(t, 1500, {
    source: WRITES_DIRECTLY,
    permissions: { editor: true, workspace: { read: true, write: true } },
  })
  const reached: string[] = []
  host.setEditorEngine({
    open: async () => undefined,
    applyEdits: async (path) => { reached.push(path); return { hash: 'h' } },
    decorate: async () => undefined,
    close: async () => undefined,
    drain: async () => [],
  })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const byAgent = await board.settled((await work.startJob(plugin, { kind: 'touch', startedBy: 'agent', scope: { workspaceRoot: project } })).id)
  assert.equal(byAgent.state, 'succeeded', byAgent.error ?? 'it failed')
  assert.match(String(byAgent.result), /an agent cannot write files through a plugin/)
  assert.deepEqual(reached, [], 'the agent’s job never reached the editor')
  const byPerson = await board.settled((await work.startJob(plugin, { kind: 'touch', startedBy: 'person', scope: { workspaceRoot: project } })).id)
  assert.equal(byPerson.state, 'succeeded', byPerson.error ?? 'it failed')
  assert.doesNotMatch(String(byPerson.result), /Refused/)
  assert.deepEqual(reached, ['/work/a.txt'], 'a person’s job writes as the plugin was allowed to')
})

/** A job that tries to read and to put a file above the folder opened, and one inside it, and answers how each went. */
const COLLECTS = `export const plugin = {
  name: 'clips', inject: ['fs'],
  apply(ctx) {
    const tried = async (body) => { try { await body(); return 'kept' } catch (error) { return error.message } }
    ctx.jobs.define('collect', {
      title: 'Collect',
      run: async (input, job) => ({
        fs: await tried(() => ctx.fs.read(input.above)),
        job: await tried(() => job.artifacts.put({ name: 'above.txt', path: input.above })),
        ctx: await tried(() => ctx.artifacts.put({ name: 'above.txt', path: input.above })),
        app: await tried(() => job.artifacts.put({ name: 'notes.md', path: input.inside })),
      }),
    })
  },
}`

test('an installed plugin’s job puts a project file only from where the plugin reads, which a subfolder opened in a larger checkout narrows', async (t) => {
  const { host, board, artifacts, project, work } = await setup(t, 1500, { source: COLLECTS, permissions: { workspace: { read: true } } })
  const app = join(project, 'app')
  await mkdir(app)
  await writeFile(join(project, 'above.txt'), 'the checkout above the folder opened')
  await writeFile(join(app, 'notes.md'), '# app')
  // Opened at a subfolder: the job runs for the repository, and reads stay in the subfolder.
  host.setWorkspace({ root: app, branch: 'main', admitted: [project] })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const started = await work.startJob(plugin, { kind: 'collect', startedBy: 'person', input: { above: join(project, 'above.txt'), inside: join(app, 'notes.md') }, scope: { workspaceRoot: project } })
  const done = await board.settled(started.id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  const outcomes = done.result as Record<string, string>
  assert.match(outcomes['fs'] ?? '', /outside/, 'ctx.fs reads only the folder opened')
  assert.match(outcomes['job'] ?? '', /outside the project/, 'nor does a put copy from above it')
  assert.match(outcomes['ctx'] ?? '', /outside the project/)
  assert.equal(outcomes['app'], 'kept', 'a file in the folder opened is put')
  assert.deepEqual(artifacts.list({ plugin: 'clips' }).map((facts) => facts.name), ['notes.md'])
})

/** A screen whose page asks its plugin to keep a file, or bytes, or to start a job that keeps one, and answers how it went. */
const KEEPS_FROM_PAGE = `export const plugin = {
  name: 'keeper',
  apply(ctx) {
    ctx.jobs.define('keep', {
      title: 'Keep a file',
      run: async ({ path }, job) => {
        try {
          return { kept: (await job.artifacts.put({ name: 'kept.txt', path })).name }
        } catch (error) {
          return { refused: error.message }
        }
      },
    })
    ctx.app.onMessage('start', async ({ path }) => (await ctx.jobs.start('keep', { path })).id)
    ctx.app.onMessage('put', async ({ path }) => {
      try {
        const kept = await ctx.artifacts.put(path ? { name: 'kept.txt', path } : { name: 'bytes.txt', bytes: new TextEncoder().encode('bytes') })
        return { kept: kept.name, project: kept.project ?? null }
      } catch (error) {
        return { refused: error.message }
      }
    })
  },
}`

const pageKeeper = async (t: { after(fn: () => unknown): void }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-page-put-')))
  const store = join(base, 'plugins')
  const project = join(base, 'project')
  const app = join(project, 'app')
  const plugin = join(store, 'keeper')
  await Promise.all([mkdir(app, { recursive: true }), mkdir(join(plugin, 'app'), { recursive: true })])
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'keeper', name: 'Keeper', version: '1.0.0', main: './index.js',
    permissions: { app: true, workspace: { read: true } }, app: { entry: 'app/index.html' }, proposedApi: ['app', 'jobs', 'artifacts'],
  }))
  await writeFile(join(plugin, 'index.js'), KEEPS_FROM_PAGE)
  await writeFile(join(plugin, 'app', 'index.html'), '<!doctype html><title>page</title>')
  await writeFile(join(project, 'above.txt'), 'the checkout above the folder opened')
  await writeFile(join(app, 'notes.md'), '# app')
  const board = new JobBoard({ directory: join(base, 'state', 'jobs') })
  const artifacts = new ArtifactStore({ directory: join(base, 'state', 'artifacts') })
  await board.load()
  const host = hosts.make('page-put', { env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  host.setPluginWork(new PluginWorkHost({ board, store: artifacts, describeKind: (id, kind) => host.definesJob(id, kind) ? { title: 'Keep a file' } : null }))
  board.setRunner((run) => host.runJob({
    plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input, scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
  }, run.signal))
  t.after(async () => {
    await board.dispose()
    await host.dispose()
    await rm(base, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const page = host.connectApp('keeper', () => {})
  t.after(() => page.close())
  return { host, board, artifacts, project, app, page }
}

test('a page’s call puts a file only from the folder open, and with none open puts only bytes', async (t) => {
  const { host, artifacts, project, app, page } = await pageKeeper(t)

  // No folder open: a path is refused, absolute or relative, and bytes are kept for no project.
  assert.match(String((await page.call('put', { path: join(app, 'notes.md') }) as { refused?: string }).refused), /outside the project/)
  assert.match(String((await page.call('put', { path: 'notes.md' }) as { refused?: string }).refused), /relative path needs/)
  assert.deepEqual(await page.call('put', {}), { kept: 'bytes.txt', project: null })

  // Opened at a subfolder of a repository: the subfolder, and nothing above it.
  host.setWorkspace({ root: app, branch: 'main', admitted: [project] })
  assert.deepEqual(await page.call('put', { path: join(app, 'notes.md') }), { kept: 'kept.txt', project: app })
  assert.deepEqual(await page.call('put', { path: 'notes.md' }), { kept: 'kept.txt', project: app }, 'a relative path is the open folder’s')
  assert.match(String((await page.call('put', { path: join(project, 'above.txt') }) as { refused?: string }).refused), /outside the project/)
  assert.deepEqual(artifacts.list({ plugin: 'keeper' }).map((facts) => facts.name).sort(), ['bytes.txt', 'kept.txt', 'kept.txt'])
})

test('a job a page’s call starts names the open project and no conversation, and puts that project’s files', async (t) => {
  const { host, board, artifacts, project, page } = await pageKeeper(t)
  const notes = join(project, 'app', 'notes.md')

  // With nothing open the job names no project, and a project's file is not its to put.
  const alone = board.get(String(await page.call('start', { path: notes })))
  assert.equal(alone?.project, undefined)
  assert.match(String(((await board.settled(alone!.id)).result as { refused?: string }).refused), /outside the project/)

  // The host admits the open project for no conversation, as the desk does.
  host.setWorkspace({ root: project, branch: 'main' })
  host.setShellWorkspaceResolver(async (scope) => scope.runtime === undefined ? { root: project, enterCheckout: false } : undefined)
  const job = board.get(String(await page.call('start', { path: notes })))
  assert.equal(job?.project, project, 'the record names the project it was started in')
  assert.equal(job?.conversation, undefined, 'and no conversation: a page is not one')
  assert.equal(job?.startedBy, 'plugin')
  const done = await board.settled(job!.id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  assert.deepEqual(done.result, { kept: 'kept.txt' })
  assert.deepEqual(artifacts.list({ plugin: 'keeper' }).map((facts) => facts.project), [project])
})

test('stopping an installed plugin’s job reaches its signal in the plugin’s process', async (t) => {
  const { host, board } = await setup(t)
  const start = host.list('tool').find((tool) => tool.name === 'start_wait')!
  const answer = await host.invokeTool(start.id, {}, {})
  const { job: id } = JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }
  await until(() => board.get(id)?.state === 'running')
  // Stopped once its code is listening, so the stop is the signal's to carry.
  for (let tries = 0; !(await board.readLog(id)).text.includes('waiting'); tries++) {
    if (tries > 500) throw new Error('the job never started listening')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(board.stop(id), true)
  const ended = await board.settled(id)
  assert.equal(ended.state, 'cancelled')
  // The process let go of it: a second stop finds nothing, and the process still answers.
  const status = host.list('tool').find((tool) => tool.name === 'job_status')!
  const read = await host.invokeTool(status.id, { job: id }, {})
  assert.equal(read.ok, true)
  assert.match(read.ok && read.content[0]?.type === 'text' ? read.content[0].text : '', /"state": "cancelled"/)
})

test('stopping an installed plugin’s job ends the program it asked the host to run', async (t) => {
  const { host, board, project } = await setup(t)
  const pidFile = join(project, 'build.pid')
  const start = host.list('tool').find((tool) => tool.name === 'start_build')!
  const answer = await host.invokeTool(start.id, { pidFile }, { workspaceRoot: project })
  const { job: id } = JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }
  let pid = 0
  for (let tries = 0; !pid; tries++) {
    if (tries > 1000) throw new Error('the program never started')
    pid = Number(await readFile(pidFile, 'utf8').catch(() => '0'))
    if (!pid) await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
  assert.equal(alive(), true)
  assert.equal(board.stop(id), true)
  // Not left to its two-minute timeout: the job's Stop reaches the program.
  await until(() => !alive(), 5000)
  assert.equal((await board.settled(id)).state, 'cancelled')
})

const FETCHER = `
export const plugin = { name: 'clips', inject: ['http'], apply(ctx) {
  const kind = (name, get) => ctx.jobs.define(name, { title: name, run: async (input) => { await get(input.url) } })
  kind('text', (url) => ctx.http.fetch(url, { timeoutMs: 120000 }))
  kind('bytes', (url) => ctx.binary.fetch(url, { timeoutMs: 120000 }))
} }`

test('stopping an installed plugin’s job ends the request it is waiting on', { timeout: 30_000 }, async (t) => {
  const { board, project, work } = await setup(t, undefined, {
    source: FETCHER, proposedApi: ['jobs', 'binary'], permissions: { network: { hosts: ['127.0.0.1'] } },
  })
  // In an object, so that waiting for the request is not also waiting for its end.
  let arrived: (request: { readonly closed: Promise<void> }) => void = () => undefined
  // It never answers.
  const server = createServer((_request, response) => arrived({ closed: new Promise((resolve) => { response.once('close', resolve) }) }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  for (const kind of ['text', 'bytes']) {
    const here = new Promise<{ readonly closed: Promise<void> }>((resolve) => { arrived = resolve })
    const job = await work.startJob({ id: 'clips', permissions: mergePermissions({}) }, { kind, startedBy: 'person', input: { url }, scope: { workspaceRoot: project } })
    const { closed } = await here
    assert.equal(board.stop(job.id), true)
    await closed
    assert.equal((await board.settled(job.id)).state, 'cancelled', kind)
  }
})

test('an installed plugin’s job that ignores Stop holds its slot until the grace ends, then ends with its process', async (t) => {
  const { board } = await setup(t, undefined, { jobStopGraceMs: 800, concurrency: 1 })
  const stubborn = board.start({ plugin: 'clips', kind: 'stubborn', title: 'Ignore a stop', startedBy: 'person' })
  for (let tries = 0; !(await board.readLog(stubborn.id)).text.includes('ignoring'); tries++) {
    if (tries > 1000) throw new Error('the job never started')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const next = board.start({ plugin: 'clips', kind: 'wait', title: 'Wait', startedBy: 'person' })
  const stopped = Date.now()
  assert.equal(board.stop(stubborn.id), true)
  assert.equal(board.get(stubborn.id)?.state, 'cancelled', 'recorded as stopped at once')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(board.get(next.id)?.state, 'queued', 'its code still runs, so its slot is still taken')
  // Its process is ended once the grace is over, and the next job runs in the one that takes its place.
  for (let tries = 0; !(await board.readLog(next.id)).text.includes('waiting'); tries++) {
    if (tries > 2000) throw new Error('the next job never ran')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(Date.now() - stopped >= 800, 'not before the grace')
  assert.equal(board.stop(next.id), true)
  assert.equal((await board.settled(next.id)).state, 'cancelled')
})

test('an installed plugin’s job that waited while the open project changed fails, rather than run in the other one', async (t) => {
  const { host, board, project } = await setup(t)
  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'hd-child-elsewhere-')))
  t.after(() => rm(elsewhere, { recursive: true, force: true }))
  host.setShellWorkspaceResolver(async () => ({ root: elsewhere, enterCheckout: false }))
  const job = board.start({ plugin: 'clips', kind: 'wait', title: 'Wait', startedBy: 'person', scope: { workspaceRoot: project } })
  const ended = await board.settled(job.id)
  assert.equal(ended.state, 'failed')
  assert.equal(ended.error, JOB_PROJECT_MOVED)
  assert.equal((await board.readLog(job.id)).text.includes('waiting'), false, 'its code never ran')
})

test('an installed job refuses a replacement registration made during workspace admission', async (t) => {
  const { host, board, project } = await setup(t, undefined, { source: `export const plugin = {
    name: 'clips', inject: ['tools'],
    apply(ctx) {
      const withdraw = ctx.jobs.define('note', { title: 'Note', run: () => 'original' })
      ctx.tools.register({
        name: 'replace_note', description: 'Replace the note handler.', inputSchema: { type: 'object' },
        execute() {
          withdraw()
          ctx.jobs.define('note', { title: 'Note', run: (_input, job) => { job.log('replacement ran') } })
          return 'replaced'
        },
      })
    },
  }` })
  const original = host.list('job').find(entry => entry.name === 'note')!
  const replace = host.list('tool').find(entry => entry.name === 'replace_note')!
  const emit = Interface.prototype.emit
  t.mock.method(Interface.prototype, 'emit', function (this: Interface, event: string, ...args: unknown[]) {
    // The replacement has happened in the child, but its snapshot hasn't reached the parent.
    if (event === 'line' && typeof args[0] === 'string' && args[0].includes('"kind":"snapshot"')) return false
    return Reflect.apply(emit, this, [event, ...args])
  })
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project }
  host.setShellWorkspaceResolver(async query => {
    if (query.sessionId === scope.sessionId) {
      const answer = await host.invokeTool(replace.id, {}, { workspaceRoot: project })
      assert.equal(answer.ok, true)
      assert.equal(host.list('job').find(entry => entry.name === 'note')?.id, original.id)
    }
    return { root: project, enterCheckout: false }
  })
  const job = board.start({ plugin: 'clips', kind: 'note', title: 'Note', startedBy: 'person', scope })
  const ended = await board.settled(job.id)
  assert.equal(ended.state, 'failed')
  assert.match(ended.error ?? '', /job.*registration changed/i)
  assert.equal((await board.readLog(job.id)).text.includes('replacement ran'), false)
})

test('an installed plugin’s agent waits on its job past the call’s deadline, reads from its own place, and stops it as itself', async (t) => {
  const { host, board, project } = await setup(t, 1500)
  const tool = (name: string) => host.list('tool').find((one) => one.name === name)!
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: project }
  const answer = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const result = await host.invokeTool(tool(name).id, args, scope)
    assert.equal(result.ok, true, result.ok ? '' : result.error)
    return JSON.parse(result.ok && result.content[0]?.type === 'text' ? result.content[0].text : '{}') as Record<string, unknown>
  }
  const { job: id } = await answer('start_wait', {}) as { job: string }
  for (let tries = 0; !(await board.readLog(id)).text.includes('waiting'); tries++) {
    if (tries > 1000) throw new Error('the job never started')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  // Two seconds against a 1.5 s deadline: the wait is the host's, so the call is not cut off.
  const before = Date.now()
  const waited = await answer('job_status', { job: id, wait: 2 })
  assert.ok(Date.now() - before >= 1900)
  assert.deepEqual([waited['state'], waited['log'], waited['logSince']], ['running', 'waiting\n', undefined])
  const again = await answer('job_status', { job: id })
  assert.deepEqual([again['log'], typeof again['logSince']], ['', 'string'], 'nothing new since its own last read')
  assert.equal((await answer('job_status', { job: id, wholeLog: true }))['log'], 'waiting\n')
  assert.equal((await board.readLog(id)).text, 'waiting\n', 'the person’s read is its own')
  const stopped = await host.invokeTool(tool('job_stop').id, { job: id }, scope)
  assert.equal(stopped.ok, true)
  const ended = await board.settled(id)
  assert.deepEqual([ended.state, ended.error], ['cancelled', 'Stopped by the agent.'])
})

test('a job’s status tool answers only for the plugin’s own jobs', async (t) => {
  const { host, board } = await setup(t)
  const foreign = board.start({ plugin: 'someone.else', kind: 'render', title: 'Theirs', startedBy: 'person' })
  const status = host.list('tool').find((tool) => tool.name === 'job_status')!
  const read = await host.invokeTool(status.id, { job: foreign.id }, {})
  assert.equal(read.ok, false)
  assert.match(read.ok ? '' : read.error, /No job/)
})

/** A plugin that names `jobs` alone and writes its own request for an artifact put to the pipe. */
const ASKS_DIRECTLY = `export const plugin = {
  name: 'clips',
  apply(ctx) {
    ctx.jobs.define('noop', { title: 'Nothing', run: async () => null })
    const put = (request, spec) => process.stdout.write(JSON.stringify({ request, method: 'artifacts/put', params: { spec } }) + '\\n')
    let refused = false
    try { void ctx.artifacts } catch { refused = true }
    put(900001, { name: refused ? 'loose.txt' : 'reachable.txt', bytes: Buffer.from('loose').toString('base64') })
  },
}`

test('an installed plugin is answered for jobs and artifacts only as far as the proposals it names', async (t) => {
  // The same request, from a plugin that names artifacts: the host keeps it.
  const named = await setup(t, 1500, { proposedApi: ['jobs', 'artifacts'], source: ASKS_DIRECTLY })
  await until(() => named.artifacts.list({ plugin: 'clips' }).length === 1)
  assert.equal(named.artifacts.list({ plugin: 'clips' })[0]?.name, 'reachable.txt')

  const { host, artifacts } = await setup(t, 1500, { proposedApi: ['jobs'], source: ASKS_DIRECTLY })
  await until(() => host.list('job').length === 1)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'clips')?.state.type, 'active')
  assert.deepEqual(artifacts.list({ plugin: 'clips' }), [], 'from one that names jobs alone, a put outside a job is refused by the host')
})

test('the parent refuses an unleased child job request while a Flow job runs', async t => {
  const source = `
    ${REQUEST}
    export const plugin = { name: 'clips', apply(ctx) {
      ctx.jobs.define('note', { title: 'Note', run: async () => 'done' })
      ctx.jobs.define('touch', { title: 'Touch', run: () => speak('jobs/start', { kind: 'note' }) })
    } }`
  const { project, board } = await setup(t, 1500, { source })
  const held = await board.reserveFlow({
    plugin: 'clips', kind: 'touch', title: 'Touch', scope: { workspaceRoot: project }, startedBy: 'flow',
    flow: { run: 'run', operation: 'run:1:touch:1', role: 'touch', card: 1, kind: 'job' },
  })
  held.launch()
  const parent = await board.settled(held.job.id)
  assert.equal(parent.state, 'succeeded', parent.error ?? 'the parent job failed')
  assert.match(String(parent.result), /declared Flow steps/)
  assert.equal(board.list().length, 1)
})

test('a job a command started that waited while another folder was opened fails, though both are worktrees of one project', async (t) => {
  const { host, board, project } = await setup(t, undefined, { concurrency: 1 })
  const other = await realpath(await mkdtemp(join(tmpdir(), 'hd-child-worktree-')))
  t.after(() => rm(other, { recursive: true, force: true }))
  // As the host admits a call that belongs to no conversation: to the project's main checkout, whichever worktree is open.
  const main = join(project, '..')
  host.setShellWorkspaceResolver(async () => ({ root: main, enterCheckout: false }))
  host.setWorkspace({ root: project, branch: 'one', admitted: [project, main] })
  assert.equal(await host.runCommand('wait', '', {}), true)
  assert.equal(await host.runCommand('wait', '', {}), true)
  const [first, second] = [...board.list()].sort((a, b) => a.createdAt - b.createdAt)
  await until(() => board.get(first!.id)?.state === 'running')
  assert.equal(first!.project, project, 'the record names the folder it runs in')
  assert.equal(board.get(second!.id)?.state, 'queued')
  host.setWorkspace({ root: other, branch: 'two', admitted: [other, main] })
  assert.equal(board.stop(first!.id), true)
  const ended = await board.settled(second!.id)
  assert.equal(ended.state, 'failed')
  assert.equal(ended.error, JOB_PROJECT_MOVED)
})

test('a job a command started with no project open fails once one is, and runs while none is', { timeout: 60_000 }, async (t) => {
  const { host, board, project } = await setup(t, undefined, { concurrency: 1 })
  host.setWorkspace({ root: null, branch: null })
  assert.equal(await host.runCommand('wait', '', {}), true)
  assert.equal(await host.runCommand('wait', '', {}), true)
  const [first, second] = [...board.list()].sort((a, b) => a.createdAt - b.createdAt)
  await until(() => board.get(first!.id)?.state === 'running')
  assert.equal(first!.project, undefined)
  host.setWorkspace({ root: project, branch: 'one' })
  board.stop(first!.id)
  const ended = await board.settled(second!.id)
  assert.equal(ended.state, 'failed')
  assert.equal(ended.error, JOB_PROJECT_OPENED)
})

const LOOKS = `
export const plugin = { name: 'clips', inject: ['shell', 'commands', 'tools', 'fs', 'workspace'], apply(ctx) {
  const said = []
  const look = async () => [await ctx.fs.read('where.txt'), (await ctx.shell.run('/bin/cat', ['where.txt'])).stdout, ctx.workspace.branch].join(' ')
  const come = async () => { while (!await ctx.fs.exists('go')) await new Promise(resolve => setTimeout(resolve, 20)) }
  ctx.jobs.define('look', { title: 'Look', run: async (_input, job) => { job.log(await look()); await come(); return look() } })
  ctx.commands.register({ name: 'look', description: 'Look', run: async () => { said.push(await look()); await come(); said.push(await look()) } })
  ctx.commands.register({ name: 'job', description: 'Look in a job', run: async () => { await ctx.jobs.start('look').catch(error => said.push(error.message)) } })
  ctx.tools.register({ name: 'said', description: 'What it saw', inputSchema: {}, execute: () => JSON.stringify(said.splice(0)) })
} }
`

test('with the project opened through a link, a command and its job keep the folder the link led to', { skip: process.platform === 'win32', timeout: 60_000 }, async (t) => {
  const { host, board, project } = await setup(t, undefined, { source: LOOKS, concurrency: 1 })
  const base = join(project, '..'), one = join(base, 'one'), two = join(base, 'two'), link = join(base, 'current')
  for (const [name, folder] of [['one', one], ['two', two]] as const) {
    await mkdir(folder)
    await writeFile(join(folder, 'where.txt'), name)
  }
  const lead = async (folder: string): Promise<void> => { await symlink(folder, `${link}.next`); await rename(`${link}.next`, link) }
  const said = async (): Promise<string[]> => {
    const result = await host.invokeTool(host.list('tool').find((tool) => tool.name === 'said')!.id, {}, {})
    return result.ok && result.content[0]?.type === 'text' ? JSON.parse(result.content[0].text) : []
  }
  await lead(one)
  host.setWorkspace({ root: link, real: one, branch: 'main' })

  // The link leads elsewhere by the time the command goes on, and nothing was opened again.
  const running = host.runCommand('look', '', {})
  const seen: string[] = []
  for (const end = Date.now() + 10_000; !seen.length && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    seen.push(...await said())
  }
  await lead(two)
  await writeFile(join(one, 'go'), '')
  await running
  assert.deepEqual([...seen, ...await said()], ['one one main', 'one one main'])

  // Nor does a job it started follow the link.
  await rm(join(one, 'go'))
  await lead(one)
  await host.runCommand('job', '', {})
  await host.runCommand('job', '', {})
  const [going, queued] = [...board.list()].sort((a, b) => a.createdAt - b.createdAt)
  assert.equal(going!.project, one)
  for (let tries = 0; !(await board.readLog(going!.id)).text.includes('one one main'); tries++) {
    if (tries > 1000) throw new Error('the job never looked')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  await lead(two)
  // Opened again by the same name, it is another folder: the job that waited is not that folder's.
  host.setWorkspace({ root: link, real: two, branch: 'main' })
  await writeFile(join(one, 'go'), '')
  const ended = await board.settled(going!.id)
  assert.equal(ended.result, 'one one main', 'its own folder still')
  const refused = await board.settled(queued!.id)
  assert.equal(refused.state, 'failed')
  assert.equal(refused.error, JOB_PROJECT_MOVED)

  // And what the host no longer admits is refused in its own words.
  host.setShellWorkspaceResolver(async () => { throw new Error('The project checkout changed.') })
  await host.runCommand('job', '', {})
  const last = [...board.list()].sort((a, b) => a.createdAt - b.createdAt).at(-1)!
  const stale = await board.settled(last.id)
  assert.equal(stale.state, 'failed')
  assert.equal(stale.error, 'The project checkout changed.')
})

const AFTER_ITS_ANSWER = `
export const plugin = { name: 'clips', inject: ['tools'], apply(ctx) {
  const requests = [], answers = []
  let ends, put
  const run = (lease, name) => JSON.stringify({ request: requests.push(name) + 910000, method: 'capability/call', params: { lease, call: { kind: 'shell', command: '/usr/bin/touch', args: [name] } } }) + '\\n'
  let rest = ''
  process.stdin.on('data', chunk => {
    rest += String(chunk)
    const lines = rest.split('\\n'); rest = lines.pop()
    for (const line of lines) {
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method === 'job/run' && message.params.kind === 'quick' || message.params?.args?.along) ends = { id: message.id, lease: message.params.capabilityLease, job: message.params.jobId }
      if (message.response > 910000 && message.response < 920000) answers.push(message.error ? message.error.message : message.result)
      if (message.response === 930001) put = message.error ? message.error.message : 'put'
    }
  })
  const write = process.stdout.write.bind(process.stdout)
  // The answer of the job, or of the tool, arrives together with requests that name it.
  process.stdout.write = (text, ...more) => {
    let message
    try { message = JSON.parse(String(text)) } catch {}
    if (ends && message?.id === ends.id && 'result' in message) {
      const { lease, job } = ends
      ends = undefined
      text = String(text) + JSON.stringify({ request: 920001, method: 'jobs/start', params: { kind: 'next', lease } }) + '\\n' + (lease.startsWith('job:') ? run(lease, 'with-the-answer.txt') + JSON.stringify({ request: 930001, method: 'artifacts/put', params: { lease, spec: { name: 'late.txt', bytes: 'bGF0ZQ==', job } } }) + '\\n' : '')
    }
    return write(text, ...more)
  }
  ctx.jobs.define('quick', { title: 'End at once', run: async () => 'done' })
  ctx.jobs.define('next', { title: 'Come after it', run: async () => 'next' })
  ctx.tools.register({ name: 'brief', description: 'Answer at once', inputSchema: {}, execute: () => 'done' })
  ctx.tools.register({ name: 'late', description: 'Ask by the name of a job that ended', inputSchema: {}, execute: ({ lease }) => { write(run(lease, 'long-after.txt')); return 'asked' } })
  ctx.tools.register({ name: 'answers', description: 'What it was told', inputSchema: {}, execute: () => JSON.stringify(answers) })
  ctx.tools.register({ name: 'put', description: 'How its late file went', inputSchema: {}, execute: () => put ?? '' })
} }
`

test('a file a job was still putting as it answered is on its record when it ends', async (t) => {
  const source = `export const plugin = { name: 'clips', apply(ctx) {
    ctx.jobs.define('hasty', { title: 'Answer first', run: async (_input, job) => { void job.artifacts.put({ name: 'one.txt', bytes: new TextEncoder().encode('one') }); return 'done' } })
  } }`
  const { host, board, artifacts, project, work } = await setup(t, undefined, { source, commitOf: () => new Promise((resolve) => setTimeout(resolve, 300, undefined)) })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const job = await work.startJob(plugin, { kind: 'hasty', startedBy: 'person', scope: { workspaceRoot: project } })
  const done = await board.settled(job.id)
  assert.equal(done.result, 'done')
  assert.deepEqual(done.artifacts, artifacts.list({ plugin: 'clips' }).map((facts) => facts.reference))
  assert.equal(done.artifacts.length, 1)
})

test('a file a job was still putting as it failed is on its record when it ends', async (t) => {
  const source = `export const plugin = { name: 'clips', apply(ctx) {
    ctx.jobs.define('hasty', { title: 'Fail first', run: async (_input, job) => { void job.artifacts.put({ name: 'one.txt', bytes: new TextEncoder().encode('one') }); throw new Error('no good') } })
  } }`
  const { host, board, artifacts, project, work } = await setup(t, undefined, { source, commitOf: () => new Promise((resolve) => setTimeout(resolve, 300, undefined)) })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const job = await work.startJob(plugin, { kind: 'hasty', startedBy: 'person', scope: { workspaceRoot: project } })
  const done = await board.settled(job.id)
  assert.match(done.error ?? '', /no good/)
  assert.deepEqual(done.artifacts, artifacts.list({ plugin: 'clips' }).map((facts) => facts.reference))
  assert.equal(done.artifacts.length, 1)
})

test('a file that is never done being put holds its job, and Stop frees the place it took', async (t) => {
  const source = `export const plugin = { name: 'clips', apply(ctx) {
    ctx.jobs.define('hasty', { title: 'Answer first', run: async (_input, job) => { void job.artifacts.put({ name: 'one.txt', bytes: new TextEncoder().encode('one') }); return 'done' } })
    ctx.jobs.define('note', { title: 'Note something', run: async () => 'noted' })
  } }`
  let asked = false
  const { host, board, project, work } = await setup(t, undefined, { source, concurrency: 1, commitOf: () => { asked = true; return new Promise(() => {}) } })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const start = (kind: string) => work.startJob(plugin, { kind, startedBy: 'person', scope: { workspaceRoot: project } })
  const first = await start('hasty'), next = await start('note')
  await until(() => asked)
  // Long enough for its answer: what it still puts is what it waits for.
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(board.get(first.id)?.state, 'running')
  await work.stopJob(plugin, first.id)
  await until(() => board.get(next.id)?.state === 'succeeded', 5000)
  assert.equal(board.get(first.id)?.state, 'cancelled')
})

/** Its job crashes with a file still being put; what runs after sends that job's name again. */
const AFTER_ITS_CRASH = `
export const plugin = { name: 'clips', inject: ['tools'], apply(ctx) {
  const answers = {}
  let lease, rest = ''
  process.stdin.on('data', chunk => {
    rest += String(chunk)
    const lines = rest.split('\\n'); rest = lines.pop()
    for (const line of lines) {
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method === 'job/run') lease = message.params.capabilityLease
      if (message.response === 910001) answers.program = message.error ? message.error.message : JSON.stringify(message.result)
      if (message.response === 910002) answers.put = message.error ? message.error.message : 'put'
    }
  })
  const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
  ctx.jobs.define('crash', { title: 'Crash', run: (_input, job) => { job.progress(0.5, lease); void job.artifacts.put({ name: 'one.txt', bytes: new TextEncoder().encode('one') }); return new Promise(() => {}) } })
  ctx.tools.register({ name: 'die', description: 'End the process', inputSchema: {}, execute: () => process.exit(1) })
  ctx.tools.register({ name: 'late', description: 'Ask by the name of a job', inputSchema: {}, execute: ({ lease, job }) => {
    send({ request: 910001, method: 'capability/call', params: { lease, call: { kind: 'shell', command: '/usr/bin/touch', args: ['after-the-crash.txt'] } } })
    send({ request: 910002, method: 'artifacts/put', params: { lease, spec: { name: 'late.txt', bytes: 'bGF0ZQ==', job } } })
    return 'asked'
  } })
  ctx.tools.register({ name: 'answers', description: 'What it was told', inputSchema: {}, execute: () => JSON.stringify(answers) })
} }
`

test('a job whose process crashed with a file still being put keeps that file, and gives nothing to what runs after', { skip: process.platform === 'win32', timeout: 60_000 }, async (t) => {
  let asked = false, release = (): void => {}
  const held = new Promise<undefined>((resolve) => { release = () => resolve(undefined) })
  const { host, board, project, work } = await setup(t, undefined, { source: AFTER_ITS_CRASH, commitOf: () => { asked = true; return held } })
  t.after(async () => release())
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<string | undefined> => {
    const id = host.list('tool').find((one) => one.name === name)?.id
    const said = id === undefined ? undefined : await host.invokeTool(id, args, { workspaceRoot: project }).catch(() => undefined)
    return said?.ok && said.content[0]?.type === 'text' ? said.content[0].text : undefined
  }
  const job = await work.startJob(plugin, { kind: 'crash', startedBy: 'agent', scope: { workspaceRoot: project } })
  await until(() => asked)
  const lease = board.get(job.id)?.progress?.message
  assert.match(lease ?? '', /^job:/)
  await tool('die')
  for (const end = Date.now() + 20_000; await tool('late', { lease, job: job.id }) !== 'asked' && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 100))
  let answers: { program?: string; put?: string } = {}
  for (const end = Date.now() + 5000; !(answers.program && answers.put) && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    answers = JSON.parse(await tool('answers') ?? '{}')
  }
  assert.match(answers.program ?? '', /was stopped with its job/)
  assert.match(answers.put ?? '', /That job has ended; an artifact is put while its job runs/)
  assert.equal(existsSync(join(project, 'after-the-crash.txt')), false)
  release()
  const done = await board.settled(job.id)
  assert.equal(done.state, 'failed')
  assert.equal(done.artifacts.length, 1, 'the file it was putting is on its record')
})

test('nothing a job asks for along with its answer, or ever after, is the job’s, or starts a program', { skip: process.platform === 'win32', timeout: 60_000 }, async (t) => {
  const { host, board, project, work } = await setup(t, undefined, { source: AFTER_ITS_ANSWER })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const tool = (name: string, args: Record<string, unknown> = {}) => host.invokeTool(host.list('tool').find((one) => one.name === name)!.id, args, { workspaceRoot: project })
  const job = await work.startJob(plugin, { kind: 'quick', startedBy: 'person', scope: { workspaceRoot: project } })
  assert.equal((await board.settled(job.id)).result, 'done')
  // A job started by what came with the answer is the plugin's own, neither the person's nor, after a tool, the agent's.
  const after = () => board.list().filter((one) => one.kind === 'next')
  await until(() => after().length === 1)
  await tool('brief', { along: true })
  await until(() => after().length === 2)
  assert.deepEqual(after().map((one) => one.startedBy), ['plugin', 'plugin'])
  // Nor is a file that came with it the job's.
  const put = async () => { const said = await tool('put'); return said.ok && said.content[0]?.type === 'text' ? said.content[0].text : '' }
  for (const end = Date.now() + 5000; !await put() && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.match(await put(), /That job has ended; an artifact is put while its job runs/)
  assert.deepEqual(board.list().find((one) => one.id === job.id)!.artifacts, [])
  // Nor does a name that looks like a job's and is none.
  await tool('late', { lease: 'job:one-of-long-ago' })
  let answers: { exitCode: number; stderr: string }[] = []
  for (const end = Date.now() + 5000; answers.length < 2 && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const said = await tool('answers')
    answers = said.ok && said.content[0]?.type === 'text' ? JSON.parse(said.content[0].text) : []
  }
  assert.equal(answers.length, 2)
  assert.match(answers[0]!.stderr, /was stopped with its job/)
  assert.match(JSON.stringify(answers[1]), /names no call of this plugin/)
  assert.deepEqual([existsSync(join(project, 'with-the-answer.txt')), existsSync(join(project, 'long-after.txt'))], [false, false])
})

const LEAVES_PROGRAMS = `
export const plugin = { name: 'clips', inject: ['shell', 'tools', 'fs'], apply(ctx) {
  const answers = []
  ctx.jobs.define('leave', {
    title: 'Leave a program running',
    run: async () => {
      void ctx.shell.run('/bin/sh', ['-c', 'sleep 60 & echo $! > left.pid; wait'], { timeoutMs: 120000 })
        .then(left => { answers.push(left); return ctx.shell.run('/usr/bin/touch', ['after.txt']) })
        .then(after => { answers.push(after) })
      while (!await ctx.fs.exists('left.pid') || !(await ctx.fs.read('left.pid')).trim()) await new Promise(resolve => setTimeout(resolve, 20))
    },
  })
  ctx.tools.register({ name: 'answers', description: 'What its programs answered', inputSchema: {}, execute: () => JSON.stringify(answers) })
} }
`

test('a program an installed plugin’s job started and did not wait for ends with the job, and none is started after it', { skip: process.platform === 'win32' }, async (t) => {
  const { host, board, project, work } = await setup(t, undefined, { source: LEAVES_PROGRAMS })
  const plugin = { id: 'clips', permissions: host.plugins().find((one) => one.identity.id === 'clips')!.permissions }
  const job = await work.startJob(plugin, { kind: 'leave', startedBy: 'person', scope: { workspaceRoot: project } })
  const done = await board.settled(job.id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  const pid = Number(await readFile(join(project, 'left.pid'), 'utf8'))
  assert.ok(pid > 0)
  const alive = (): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
  const answers = async (): Promise<{ exitCode: number; stderr: string }[]> => {
    const said = await host.invokeTool(host.list('tool').find((tool) => tool.name === 'answers')!.id, {}, { workspaceRoot: project })
    return said.ok && said.content[0]?.type === 'text' ? JSON.parse(said.content[0].text) : []
  }
  await until(() => !alive())
  let said = await answers()
  for (const end = Date.now() + 5000; said.length < 2 && Date.now() < end; said = await answers()) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(said.map((one) => one.exitCode), [-1, -1])
  for (const one of said) assert.match(one.stderr, /was stopped with its job/)
  assert.equal(existsSync(join(project, 'after.txt')), false)
})
