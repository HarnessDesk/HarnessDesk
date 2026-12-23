import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ArtifactStore, ExtensionKernel, RESTARTED_WHILE_RUNNING, type HarnessContext } from '@harnessdesk/cordis-host'
import { parseClientMessage, type BackgroundTask, type SessionId } from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * Plugin jobs at the desk: a job an agent starts is its conversation's
 * background task, a person's Stop reaches the job's signal, the window's
 * reads are held to the panel's own plugin, and a desk that restarts while
 * a job runs says so on the job.
 */

interface Gate { release: () => void }

const rig = async (t: TestContext, stateDir = tempDir('hd-jobs-state-')) => {
  const cwd = await realpath(tempDir('hd-jobs-project-'))
  const runtime = new FakeRuntime()
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  const state = new StateStore(join(stateDir, 'state.json'))
  const host = new Host({ logger: silent, state, extensions: kernel })
  const pushed: { method: string; params: unknown }[] = []
  const unsubscribe = host.addBroadcaster((notification) => { pushed.push(notification as { method: string; params: unknown }) })
  host.register(runtime)
  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    unsubscribe()
    await host.dispose()
    await kernel.dispose()
  }
  t.after(dispose)
  await host.start()
  await host.call('workspace/open', { path: cwd })
  const gate: Gate = { release: () => {} }
  const chatty: Gate & { done: () => void } = { release: () => {}, done: () => {} }
  let aborted = 0
  await kernel.load({
    manifest: { id: 'acme.clips', name: 'Clips', proposedApi: ['jobs', 'artifacts'] },
    plugin: {
      name: 'clips',
      apply(ctx: HarnessContext) {
        ctx.jobs.define('render', {
          title: 'Render a clip',
          async run(_input, job) {
            job.progress(0.5, 'Half way')
            job.log('encoding')
            await job.artifacts.put({ name: 'clip.mp4', bytes: Buffer.from('mp4 bytes') })
            await new Promise<void>((resolve, reject) => {
              gate.release = resolve
              job.signal.addEventListener('abort', () => { aborted++; reject(new Error('stopped')) })
            })
            return { ok: true }
          },
        })
        // A job that goes on logging with nothing else to report.
        ctx.jobs.define('watch', {
          title: 'Watch the build',
          async run(_input, job) {
            job.log('first line')
            await new Promise<void>((resolve) => { chatty.release = resolve })
            job.log('second line')
            await new Promise<void>((resolve) => { chatty.done = resolve })
            return null
          },
        })
      },
    },
  })
  await kernel.load({
    manifest: { id: 'acme.other', name: 'Other', proposedApi: ['jobs'] },
    plugin: { name: 'other', apply(ctx: HarnessContext) { ctx.jobs.define('noop', { title: 'Nothing', run: async () => null }) } },
  })
  const owner = { runtime: runtime.info.id, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })).id as SessionId }
  const tasks = (): readonly BackgroundTask[] => host.registry.get(owner.runtime, owner.sessionId)?.tasks ?? []
  const startByAgent = async (kind = 'render'): Promise<string> => {
    const tool = kernel.list('tool').find((one) => one.name === `start_${kind}`)!
    const answer = await kernel.invokeTool(tool.id, {}, { ...owner, workspaceRoot: cwd })
    assert.equal(answer.ok, true, answer.ok ? '' : answer.error)
    return (JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : '{}') as { job: string }).job
  }
  return { host, kernel, cwd, owner, tasks, gate, chatty, aborted: () => aborted, pushed, startByAgent, stateDir, dispose }
}

test('an agent’s job is its conversation’s background task, with progress, log and what it made', async (t) => {
  const { host, owner, tasks, gate, pushed, startByAgent } = await rig(t)
  const id = await startByAgent()
  await until(() => tasks().some((task) => task.id === id && task.job?.artifacts?.length === 1 && task.output?.includes('encoding') === true), 15_000, 'the job card')
  const card = tasks().find((task) => task.id === id)!
  assert.equal(card.label, 'Render a clip')
  assert.equal(card.state, 'running')
  assert.equal(card.stoppable, true)
  assert.deepEqual(card.job?.progress, { fraction: 0.5, message: 'Half way' })
  assert.equal(card.job?.artifacts?.[0]?.name, 'clip.mp4')
  assert.match(card.job?.artifacts?.[0]?.reference ?? '', /^artifact:art_/)
  assert.ok(pushed.some((one) => one.method === 'jobs/changed'), 'the desk’s Jobs list is told')

  const listed = await host.call('tasks/list', owner)
  assert.ok(listed.some((task) => task.id === id), 'a read of the conversation’s tasks has it too')

  gate.release()
  await until(() => tasks().find((task) => task.id === id)?.state === 'completed', 15_000, 'the card to say completed')
  assert.equal(tasks().find((task) => task.id === id)?.job?.state, 'succeeded')
  const told = pushed.length
  await host.call('tasks/clear', owner)
  assert.equal(tasks().some((task) => task.id === id), false, 'Clear forgets a finished job')
  assert.equal((await host.call('jobs/list', {})).some((job) => job.id === id), false)
  // The desk's Jobs list and every other window hear it, not only this conversation.
  const lastList = () => pushed.slice(told).filter((one) => one.method === 'jobs/changed').at(-1)?.params as { jobs: { id: string }[] } | undefined
  await until(() => lastList() !== undefined, 15_000, 'the Jobs list to be told')
  assert.equal(lastList()!.jobs.some((job) => job.id === id), false)
})

test('a job that only logs still moves its card: the log’s end reaches the conversation while it runs', async (t) => {
  const { tasks, chatty, startByAgent } = await rig(t)
  const id = await startByAgent('watch')
  await until(() => tasks().find((task) => task.id === id)?.output?.includes('first line') === true, 15_000, 'the first line')
  chatty.release()
  await until(() => tasks().find((task) => task.id === id)?.output?.includes('second line') === true, 15_000, 'the second line, with nothing else changed')
  assert.equal(tasks().find((task) => task.id === id)?.state, 'running')
  chatty.done()
})

test('Stop on a job’s card reaches its signal; another conversation’s Stop does not', async (t) => {
  const { host, owner, tasks, aborted, startByAgent, cwd } = await rig(t)
  const runtime = owner.runtime
  const id = await startByAgent()
  await until(() => tasks().some((task) => task.id === id && task.job?.state === 'running'), 15_000, 'running')
  await until(() => tasks().find((task) => task.id === id)?.output?.includes('encoding') === true, 15_000, 'listening')
  const other = (await host.call('session/create', { runtime, options: { cwd } })).id
  assert.deepEqual(await host.call('tasks/stop', { runtime, sessionId: other, taskId: id }), { stopped: false })
  assert.deepEqual(await host.call('tasks/stop', { ...owner, taskId: id }), { stopped: true })
  await until(() => aborted() === 1, 15_000, 'the signal')
  await until(() => tasks().find((task) => task.id === id)?.state === 'stopped', 15_000, 'the card to say stopped')
  assert.equal(tasks().find((task) => task.id === id)?.job?.state, 'cancelled')
  assert.deepEqual(await host.call('jobs/stop', { jobId: id }), { stopped: false }, 'a second Stop finds it over')
})

test('a person starts a job from a panel as the panel’s plugin, and reads only that plugin’s artifacts', async (t) => {
  const { host, kernel, owner, gate, cwd } = await rig(t)
  const clips = String(kernel.list('job').find((entry) => entry.name === 'render')!.owner)
  const other = String(kernel.list('job').find((entry) => entry.name === 'noop')!.owner)
  await assert.rejects(host.call('jobs/start', { owner: other, kind: 'render' }), /defines no job kind render/)
  const job = await host.call('jobs/start', { owner: clips, kind: 'render', ...owner })
  assert.equal(job.startedBy, 'person')
  assert.equal(job.project, cwd, 'it runs in the conversation’s checkout')
  let status = await host.call('jobs/read', { jobId: job.id })
  for (let tries = 0; status.artifacts.length === 0 && tries < 200; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    status = await host.call('jobs/read', { jobId: job.id })
  }
  const facts = status.artifacts[0]!
  assert.equal(facts.name, 'clip.mp4')
  const read = await host.call('artifacts/read', { owner: clips, reference: facts.reference })
  assert.equal(Buffer.from(read.data, 'base64').toString(), 'mp4 bytes')
  assert.equal(read.facts.size, 9)
  const piece = await host.call('artifacts/read', { owner: clips, reference: facts.reference, offset: 4, length: 3 })
  assert.equal(Buffer.from(piece.data, 'base64').toString(), 'byt')
  await assert.rejects(host.call('artifacts/read', { owner: other, reference: facts.reference }), /No artifact/, 'another plugin’s panel sees nothing')
  await assert.rejects(host.call('artifacts/read', { owner: clips, reference: 'artifact:../../etc' }), /No artifact/)
  // The window acts as the person, for any panel's plugin: a name no running plugin answers to is refused, and so is an overlong one.
  await assert.rejects(host.call('jobs/start', { owner: 'acme.gone', kind: 'render' }), /No plugin acme\.gone is turned on/)
  await assert.rejects(host.call('artifacts/read', { owner: 'acme.gone', reference: facts.reference }), /turned on/)
  assert.throws(() => parseClientMessage({ id: 1, method: 'artifacts/read', params: { owner: 'a'.repeat(201), reference: facts.reference } }), /at most 200/)
  await kernel.setEnabled('acme.clips', false)
  await assert.rejects(host.call('artifacts/read', { owner: clips, reference: facts.reference }), /turned on/, 'a plugin turned off shows nothing')
  gate.release()
})

test('a desk that restarts while a job runs records it as interrupted, with the reason', async (t) => {
  const stateDir = tempDir('hd-jobs-restart-')
  const first = await rig(t, stateDir)
  const id = await first.startByAgent()
  await until(() => first.tasks().some((task) => task.id === id && task.job?.state === 'running'
    && task.job.artifacts?.length === 1 && task.output?.includes('encoding') === true), 15_000, 'the running job to log and archive')
  // A desk that dies does not get to say so: its record still says running.
  await new Promise((resolve) => setTimeout(resolve, 400))
  const record = join(stateDir, 'jobs', 'jobs.json')
  const { readFile, writeFile } = await import('node:fs/promises')
  const stored = await readFile(record, 'utf8')
  await first.dispose()
  await writeFile(record, stored)
  const second = await rig(t, stateDir)
  const job = (await second.host.call('jobs/list', {})).find((one) => one.id === id)
  assert.equal(job?.state, 'interrupted')
  assert.equal(job?.error, RESTARTED_WHILE_RUNNING)
  // Its conversation's card comes back with what it logged, though nothing has changed since to read it for.
  const card = (await second.host.call('tasks/list', first.owner)).find((task) => task.id === id)
  assert.equal(card?.job?.state, 'interrupted')
  assert.match(card?.output ?? '', /encoding/)
})

test('a desk that starts beside an artifact record it cannot read keeps every file in that folder', async (t) => {
  const stateDir = tempDir('hd-jobs-state-')
  const folder = join(stateDir, 'artifacts', ArtifactStore.projectKey('/elsewhere'))
  const sha = 'b'.repeat(64)
  await mkdir(join(folder, 'blobs'), { recursive: true })
  await writeFile(join(folder, 'blobs', sha), 'the only copy of a build')
  await writeFile(join(folder, 'artifacts.json'), 'not a record')
  const { tasks, gate, startByAgent } = await rig(t, stateDir)
  // The put waits behind the cleanup the desk starts with, so once it has landed that cleanup is done.
  const id = await startByAgent()
  await until(() => tasks().some((task) => task.id === id && task.job?.artifacts?.length === 1), 15_000, 'the put')
  assert.equal(await readFile(join(folder, 'blobs', sha), 'utf8'), 'the only copy of a build')
  assert.ok((await readdir(folder)).some((name) => name.startsWith('artifacts.json.damaged-')), 'the record is copied aside')
  gate.release()
})
