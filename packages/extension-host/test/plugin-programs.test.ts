import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, test } from 'node:test'

import { ArtifactStore, JobBoard, PluginWorkHost } from '@harnessdesk/cordis-host'

import { Hosts } from './hosts.js'

/**
 * `ctx.programs` through an installed plugin's own process: the program is
 * the host's to start, and what it writes comes back over the pipe while it
 * runs. Which programs, variables and folder a call may use is the host's
 * record, whatever the process sends.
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
export const plugin = { name: 'runner', inject: ['tools', 'shell'], apply(ctx) {
  const tool = (name, run) => ctx.tools.register({ name, description: 'Fixture', inputSchema: { type: 'object' }, execute: async (input) => JSON.stringify(await run(input)) })
  tool('run', (input) => tried(() => ctx.programs.run(input.command, input.args, input.options)))
  tool('shell', (input) => tried(() => ctx.shell.run(input.command, input.args)))
  tool('forge', (input) => forged(input.call))
  tool('hear', async (input) => {
    const heard = []
    const ran = await tried(() => ctx.programs.run(input.command, [], { onOutput: (text, stream) => { heard.push([text, stream]); if (input.fail) throw new Error('the plugin’s own') } }))
    return { heard, ran }
  })
  try {
    ctx.jobs.define('make', { title: 'Make', async run(input, job) {
      const ran = await tried(() => ctx.programs.run('render', [], { cwd: job.workDir, env: { FORMAT: 'mp4' }, onOutput: (text) => job.log(text.trim()) }))
      return { workDir: job.workDir, ran }
    } })
  } catch {}
} }
`

const setup = async (t: { after(fn: () => unknown): void }, manifest: { readonly permissions?: Record<string, unknown>; readonly proposedApi?: readonly string[] } = {}) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-plugin-programs-')))
  const plugins = join(base, 'plugins')
  const project = join(base, 'project')
  const bin = join(base, 'bin')
  await Promise.all([mkdir(join(plugins, 'runner'), { recursive: true }), mkdir(project), mkdir(bin)])
  const program = async (name: string, script: string): Promise<void> => {
    await writeFile(join(bin, name), `#!/bin/sh\n${script}\n`)
    await chmod(join(bin, name), 0o755)
  }
  await writeFile(join(plugins, 'runner', 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'runner', name: 'Runner', version: '1.0.0', main: './index.mjs',
    permissions: manifest.permissions ?? { workspace: { read: true }, storage: true, shell: { programs: ['render'], env: ['FORMAT'] } },
    proposedApi: manifest.proposedApi ?? ['programs', 'jobs'],
  }))
  await writeFile(join(plugins, 'runner', 'index.mjs'), PLUGIN)
  const board = new JobBoard({ directory: join(base, 'state', 'jobs') })
  await board.load()
  const host = hosts.make('plugin programs', { env: { HARNESSDESK_PLUGINS: plugins, PATH: [bin, process.env['PATH']].join(delimiter) }, confine: true, proposedApiAllowed: () => true })
  const work = new PluginWorkHost({ board, store: new ArtifactStore({ directory: join(base, 'state', 'artifacts') }), describeKind: (id, kind) => host.definesJob(id, kind) ? { title: kind } : null })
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
  const call = async (name: string, input: Record<string, unknown> = {}): Promise<unknown> => {
    const tool = host.list('tool').find((one) => one.name === name)
    assert.ok(tool, `the plugin offers ${name}`)
    const answer = await host.invokeTool(tool.id, input, {})
    assert.equal(answer.ok, true, JSON.stringify(answer))
    return JSON.parse(answer.ok && answer.content[0]?.type === 'text' ? answer.content[0].text : 'null')
  }
  return { base, project, host, board, work, program, call }
}

const posix = { skip: process.platform === 'win32' }

test('a confined plugin runs the programs its grant names, and the parent refuses the rest', posix, async (t) => {
  const { project, program, call } = await setup(t)
  await program('render', 'echo "$FORMAT $PWD"')
  await program('upload', 'echo uploaded')
  assert.deepEqual(await call('run', { command: 'render', options: { env: { FORMAT: 'mp4' } } }), { stdout: `mp4 ${project}\n`, stderr: '', exitCode: 0 })
  assert.deepEqual(await call('shell', { command: 'render' }), { stdout: ` ${project}\n`, stderr: '', exitCode: 0 })
  assert.match(String(await call('run', { command: 'upload' })), /refused: Permission denied: shell — .*may run only render/)
  assert.match(String(await call('shell', { command: 'upload' })), /refused: Permission denied: shell — .*may run only render/)
  assert.match(String(await call('run', { command: 'render', options: { env: { PATH: '/elsewhere' } } })), /refused: Permission denied: shell\.env/)
  assert.match(String(await call('forge', { call: { kind: 'programs', command: 'upload' } })), /refused: Permission denied: shell/)
  assert.match(String(await call('forge', { call: { kind: 'shell', command: 'sh', args: ['-c', 'upload'] } })), /refused: Permission denied: shell/)
})

test('without the permission or the proposal the parent refuses, whatever the process sends', posix, async (t) => {
  await t.test('no permission', async (t) => {
    const { program, call } = await setup(t, { permissions: { workspace: { read: true } } })
    await program('render', 'echo ran')
    assert.match(String(await call('run', { command: 'render' })), /refused: Permission denied: shell/)
    assert.match(String(await call('forge', { call: { kind: 'programs', command: 'render' } })), /refused: Permission denied: shell/)
  })
  await t.test('no proposal', async (t) => {
    const { program, call } = await setup(t, { proposedApi: [] })
    await program('render', 'echo ran')
    assert.match(String(await call('run', { command: 'render' })), /refused: .*ctx\.programs is a proposed API/)
    assert.match(String(await call('forge', { call: { kind: 'programs', command: 'render', output: 'x' } })), /refused: .*ctx\.programs is a proposed API/)
  })
})

test('a confined plugin hears a program while it runs, and all of it before the answer', posix, async (t) => {
  const { program, call } = await setup(t)
  await program('render', 'echo one; sleep 0.2; echo two >&2; sleep 0.2; echo three')
  const { heard, ran } = await call('hear', { command: 'render' }) as { heard: [string, string][]; ran: unknown }
  assert.deepEqual(heard, [['one\n', 'stdout'], ['two\n', 'stderr'], ['three\n', 'stdout']])
  assert.deepEqual(ran, { stdout: 'one\nthree\n', stderr: 'two\n', exitCode: 0 })
  const failed = await call('hear', { command: 'render', fail: true }) as { heard: unknown[]; ran: unknown }
  assert.equal(failed.heard.length, 1)
  assert.equal(failed.ran, 'refused: the plugin’s own')
})

test('a confined job renders in its own folder and logs what the program says; its Stop ends the program', posix, async (t) => {
  const { host, board, work, program } = await setup(t)
  const plugin = { id: 'runner', permissions: host.plugins().find((one) => one.identity.id === 'runner')!.permissions }
  const start = () => work.startJob(plugin, { kind: 'make', startedBy: 'person', input: {}, scope: {} })
  await program('render', 'echo "$FORMAT in $PWD"')
  const done = await board.settled((await start()).id)
  assert.equal(done.state, 'succeeded', done.error ?? 'it failed')
  const { workDir, ran } = done.result as { workDir: string; ran: { stdout: string } }
  assert.equal(ran.stdout, `mp4 in ${await realpath(workDir).catch(() => workDir)}\n`)

  await program('render', 'echo going; while :; do sleep 0.05; done')
  const { id } = await start()
  const log = async (): Promise<string> => JSON.stringify(await work.jobStatus(plugin, id, { wholeLog: true }))
  for (let left = 200; left > 0 && !(await log()).includes('going'); left -= 1) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.match(await log(), /going/, 'the log has it while the job still runs')
  assert.equal(board.get(id)?.state, 'running')
  board.stop(id)
  assert.equal((await board.settled(id)).state, 'cancelled')
})
