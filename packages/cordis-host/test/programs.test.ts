import assert from 'node:assert/strict'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, mergePermissions, parseManifest, PermissionGate, PluginCapabilityHost, type HarnessContext, type HarnessPlugin, type ProgramOutput, type ProgramStream } from '../src/index.js'
import { LiveOutput } from '../src/program-output.js'

/**
 * A `shell` grant that names its programs, and the `programs` proposal:
 * variables of a program's own, a job's folder to run in, and its output as
 * it comes. Served by the parent, which believes nothing the plugin's process
 * says about any of them.
 */

type Shell = NonNullable<Parameters<typeof mergePermissions>[0]>['shell']
interface Ran { readonly stdout: string; readonly stderr: string; readonly exitCode: number }

const posix = { skip: process.platform === 'win32' }

const setup = async (t: TestContext) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-programs-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  const bin = join(base, 'bin')
  const job = join(base, 'jobs', 'one')
  const other = join(base, 'jobs', 'two')
  await Promise.all([mkdir(join(project, 'tools'), { recursive: true }), mkdir(bin), mkdir(job, { recursive: true }), mkdir(other, { recursive: true })])
  const program = async (folder: string, name: string, script: string): Promise<void> => {
    await writeFile(join(folder, name), `#!/bin/sh\n${script}\n`)
    await chmod(join(folder, name), 0o755)
  }
  const host = (shell: Shell, more: { readonly proposedApi?: readonly string[]; readonly storage?: boolean; readonly read?: false; readonly path?: string; readonly env?: NodeJS.ProcessEnv } = {}): PluginCapabilityHost => {
    const env = { ...more.env, PATH: more.path ?? [bin, '/usr/bin', '/bin'].join(delimiter) }
    const made = new PluginCapabilityHost('p', mergePermissions({ workspace: { read: more.read ?? true, write: false }, shell, ...(more.storage ? { storage: true } : {}) }), () => ({ env }), more.proposedApi ?? ['programs'])
    made.setWorkspace({ root: project, branch: null })
    return made
  }
  await program(bin, 'render', 'echo "render $*"')
  return { base, project, bin, job, other, program, host, inJob: { root: project, enterCheckout: false, jobFolder: job } }
}

const run = (command: string, options: Record<string, unknown> = {}, args: readonly string[] = []) => ({ kind: 'programs', command, args, options })

test('a grant that names programs runs those by name, and nothing else', posix, async (t) => {
  const { bin, program, host } = await setup(t)
  await program(bin, 'upload', 'echo upload')
  const plugin = host({ programs: ['render'] })
  for (const kind of ['shell', 'programs']) {
    const ran = await plugin.serve({ kind, command: 'render', args: ['a b', '$HOME'] }, undefined) as Ran
    assert.deepEqual(ran, { stdout: 'render a b $HOME\n', stderr: '', exitCode: 0 }, 'never through a shell')
    for (const command of ['upload', join(bin, 'render'), './render', 'render;upload', 'RENDER', '']) {
      await assert.rejects(plugin.serve({ kind, command }, undefined), /Permission denied: shell — refused to run: .*this plugin may run only render/, command)
    }
  }
})

test('a named program is the one on the host’s own path, never one beside the project', posix, async (t) => {
  const { base, project, bin, program, host } = await setup(t)
  await program(project, 'render', 'echo planted')
  await program(join(project, 'tools'), 'render', 'echo planted')
  const plugin = host({ programs: ['render'] }, { path: ['', '.', 'tools', './tools', bin].join(delimiter) })
  assert.equal((await plugin.serve(run('render'), undefined) as Ran).stdout, 'render \n')
  // A folder of the project on the path, written out or reached by a link from outside it, is passed over as well.
  await symlink(join(project, 'tools', 'render'), join(base, 'jobs', 'render'))
  const inside = host({ programs: ['render'] }, { path: [join(project, 'tools'), join(base, 'jobs'), bin].join(delimiter) })
  assert.equal((await inside.serve(run('render'), undefined) as Ran).stdout, 'render \n')
  const without = async (path: readonly string[]): Promise<Ran> =>
    await host({ programs: ['render'] }, { path: path.join(delimiter) }).serve(run('render'), undefined) as Ran
  assert.deepEqual(await without(['', '.', 'tools']), { stdout: '', stderr: 'render could not be run (ENOENT)', exitCode: -1 })
  const skipped = await without(['', '.', 'tools', join(project, 'tools')])
  assert.equal(skipped.exitCode, -1)
  assert.equal(skipped.stderr, 'render could not be run: the only one on this computer’s PATH is inside the open folder, where a plugin may write')
})

test('without the grant or the proposal nothing runs', posix, async (t) => {
  const { host } = await setup(t)
  await assert.rejects(host(false).serve(run('render'), undefined), /Permission denied: shell/)
  await assert.rejects(host(false).serve({ kind: 'shell', command: 'render' }, undefined), /Permission denied: shell/)
  await assert.rejects(host(true, { proposedApi: [] }).serve(run('render'), undefined), /ctx\.programs is a proposed API/)
  assert.equal((await host(true, { proposedApi: [] }).serve({ kind: 'shell', command: 'render' }, undefined) as Ran).exitCode, 0, 'ctx.shell is as it was')
})

test('a program is given the variables the grant names, over the host’s own', posix, async (t) => {
  const { bin, program, host } = await setup(t)
  await program(bin, 'show', 'echo "$FORMAT/$PROFILE/$KEPT"')
  const env = { KEPT: 'kept', FORMAT: 'from the host' }
  const read = async (shell: Shell, set: Record<string, string>): Promise<string> =>
    (await host(shell, { env }).serve(run('show', { env: set }), undefined) as Ran).stdout.trim()
  const named: Shell = { programs: ['show'], env: ['FORMAT', 'PROFILE'] }
  assert.equal(await read(named, { FORMAT: 'mp4', PROFILE: 'a b' }), 'mp4/a b/kept')
  assert.equal(await read(named, {}), 'from the host//kept')
  assert.equal(await read(true, { KEPT: 'changed' }), 'from the host//changed', 'the whole grant sets any')

  await assert.rejects(read(named, { FORMAT: 'mp4', KEPT: 'x' }), /Permission denied: shell\.env — this plugin did not say it sets KEPT/)
  await assert.rejects(read({ programs: ['show'] }, { FORMAT: 'mp4' }), /Permission denied: shell\.env/)
  await assert.rejects(read({ programs: ['show'] }, { PATH: '/elsewhere' }), /Permission denied: shell\.env/)
  // `ctx.shell` has no variables of its own to set, and does not read any.
  assert.equal((await host(named, { env }).serve({ kind: 'shell', command: 'show', options: { env: { KEPT: 'x' } } }, undefined) as Ran).stdout, 'from the host//kept\n')
})

test('variables that are not, or are too many, are refused', posix, async (t) => {
  const { host } = await setup(t)
  const plugin = host(true)
  const set = (env: unknown) => plugin.serve(run('render', { env }), undefined)
  for (const name of ['', 'A=B', '1A', 'A B', 'A\0']) await assert.rejects(set({ [name]: 'x' }), /is not the name of a variable/, JSON.stringify(name))
  await assert.rejects(set({ A: 'x\0y' }), /not text a program can be given/)
  await assert.rejects(set(Object.fromEntries(Array.from({ length: 65 }, (_, at) => [`A${at}`, 'x']))), /at most 64 variables, and 32 KB/)
  await assert.rejects(set({ A: 'é'.repeat(16 * 1024) }), /at most 64 variables, and 32 KB/)
  for (const env of ['A=B', ['A'], { A: 1 }, null]) assert.throws(() => set(env), /not a capability request/, JSON.stringify(env))
})

test('a program runs in its job’s own folder with the storage grant, and in no other', posix, async (t) => {
  const { base, project, bin, job, other, program, host, inJob } = await setup(t)
  await program(bin, 'where', 'pwd -P')
  const named: Shell = { programs: ['where'] }
  const plugin = host(named, { storage: true })
  const at = async (cwd: string | undefined, lease: Parameters<PluginCapabilityHost['serve']>[1] | null = inJob): Promise<string> =>
    (await plugin.serve(run('where', cwd === undefined ? {} : { cwd }), lease ?? undefined) as Ran).stdout.trim()
  await mkdir(join(job, 'frames'))
  assert.equal(await at(job), job)
  assert.equal(await at(join(job, 'frames')), join(job, 'frames'))
  assert.equal(await at(undefined), project, 'the checkout, when it names no folder')
  assert.equal(await at('tools'), join(project, 'tools'))

  for (const cwd of [other, join(job, '..'), base]) await assert.rejects(at(cwd), /Permission denied: workspace — .*outside the open workspace/, cwd)
  await assert.rejects(at(job, null), /Permission denied: workspace — .*outside the open workspace/, 'outside a job')
  await assert.rejects(at(job, { ...inJob, jobRunning: () => false }), /Permission denied: workspace — .*outside the open workspace/, 'once the job has ended')
  await assert.rejects(host(named).serve(run('where', { cwd: job }), inJob), /Permission denied: storage/)
  // Its own folder is all a plugin without the checkout runs a program in.
  const own = host(named, { storage: true, read: false })
  assert.equal((await own.serve(run('where', { cwd: job }), inJob) as Ran).stdout.trim(), job)
  for (const options of [{}, { cwd: 'tools' }]) await assert.rejects(own.serve(run('where', options), inJob), /Permission denied: workspace/)
  await assert.rejects(host(named, { storage: true }).serve({ kind: 'shell', command: 'where', options: { cwd: job } }, inJob), /Permission denied: workspace — .*outside the open workspace/, 'ctx.shell stays in the checkout')
})

test('what a program writes arrives while it runs, in whole characters, all of it before the answer', posix, async (t) => {
  const { bin, base, program, host } = await setup(t)
  // The first bytes of a two-byte letter, a pause, and the rest. It ends only once it has been heard.
  await program(bin, 'slow', `printf 'caf\\303'; sleep 0.1; printf '\\251\\n'; echo aside >&2; while [ ! -e "${base}/heard" ]; do sleep 0.02; done; echo done`)
  const pieces: { text: string; stream: ProgramStream }[] = []
  const take: ProgramOutput = async (text, stream) => {
    pieces.push({ text, stream })
    if (stream === 'stderr') await writeFile(join(base, 'heard'), '')
  }
  const ran = await host({ programs: ['slow'] }).serve({ ...run('slow', { timeoutMs: 10_000 }), output: 'one' }, undefined, undefined, take) as Ran
  assert.deepEqual(ran, { stdout: 'café\ndone\n', stderr: 'aside\n', exitCode: 0 })
  const said = (stream: ProgramStream): string => pieces.filter((one) => one.stream === stream).map((one) => one.text).join('')
  assert.equal(said('stdout'), ran.stdout)
  assert.equal(said('stderr'), ran.stderr)
  assert.ok(pieces.every((one) => !one.text.includes('\uFFFD')), JSON.stringify(pieces))
})

test('a job’s Stop ends the program, and what it had written is still handed on', posix, async (t) => {
  const { bin, program, host, inJob } = await setup(t)
  await program(bin, 'endless', 'echo started; while :; do sleep 0.05; done')
  const stop = new AbortController()
  const heard: string[] = []
  const ran = await host({ programs: ['endless'] }).serve({ ...run('endless', { timeoutMs: 20_000 }), output: 'one' }, inJob, stop.signal, (text) => {
    heard.push(text)
    stop.abort()
  }) as Ran
  assert.equal(ran.exitCode, -1)
  assert.match(ran.stderr, /was stopped with its job/)
  assert.equal(heard.join(''), 'started\n')
})

test('a program asked for after the job was stopped is never started', posix, async (t) => {
  const { host, inJob } = await setup(t)
  // Node says so whenever this process starts another, one that is ended at once included.
  let started = 0
  const count = (): void => { started += 1 }
  subscribe('child_process', count)
  t.after(() => unsubscribe('child_process', count))
  const stop = new AbortController()
  const programs = host({ programs: ['render'] })
  assert.equal((await programs.serve(run('render'), inJob, stop.signal) as Ran).exitCode, 0)
  assert.equal(started, 1)
  stop.abort()
  assert.deepEqual(await programs.serve(run('render'), inJob, stop.signal), { stdout: '', stderr: 'render was stopped with its job', exitCode: -1 })
  assert.equal(started, 1)
})

test('a taker that is slow is sent one piece at a time, and one that fails stops nothing', async () => {
  const taken: string[] = []
  let going = 0
  let most = 0
  const live = new LiveOutput(async (text, stream) => {
    going += 1
    most = Math.max(most, going)
    await new Promise((resolve) => setTimeout(resolve, 5))
    going -= 1
    taken.push(`${stream}:${text}`)
    if (taken.length === 1) throw new Error('gone')
  })
  for (let at = 0; at < 200; at += 1) live.write('stdout', Buffer.from(`${at};`))
  live.write('stderr', Buffer.from('warn'))
  live.write('stdout', Buffer.from('last'))
  await live.end()
  assert.equal(most, 1)
  assert.deepEqual(taken, ['stdout:0;', `stdout:${Array.from({ length: 199 }, (_, at) => `${at + 1};`).join('')}last`, 'stderr:warn'])
})

test('a program that writes to both streams in turn leaves at most one piece of each waiting', async () => {
  const taken: string[] = []
  const live = new LiveOutput(async (text, stream) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    taken.push(`${stream}:${text}`)
  })
  for (let at = 0; at < 2000; at += 1) live.write(at % 2 ? 'stderr' : 'stdout', Buffer.from('x'))
  await live.end()
  assert.deepEqual(taken, ['stdout:x', `stderr:${'x'.repeat(1000)}`, `stdout:${'x'.repeat(999)}`])
})

test('a request that is not one is refused as malformed', async (t) => {
  const { host } = await setup(t)
  const plugin = host(true)
  for (const call of [
    { kind: 'programs' }, { kind: 'programs', command: 'render', args: 'a' }, { kind: 'programs', command: 'render', args: [1] },
    { kind: 'programs', command: 'render', options: { cwd: 1 } }, { kind: 'programs', command: 'render', output: 7 },
    { kind: 'programs', command: 'render', output: '' }, { kind: 'programs', command: 'render', output: 'x'.repeat(65) },
  ]) assert.throws(() => plugin.serve(call, undefined), /not a capability request/, JSON.stringify(call))
})

test('a grant that names programs is not the whole grant where a line or any program is run', () => {
  const gate = new PermissionGate(mergePermissions({ shell: { programs: ['render'] } }), () => null)
  assert.throws(() => gate.assertShell('render'), /this plugin may run only render/)
  assert.equal(gate.assertProgram('render', []), 'named')
  assert.equal(new PermissionGate(mergePermissions({ shell: true }), () => null).assertProgram('render', []), 'any')
})

test('ctx.programs in a built-in plugin: the same runner, and a callback that throws is not lost', posix, async (t) => {
  const { project } = await setup(t)
  let seen: HarnessContext | undefined
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root: project, branch: null })
  await kernel.load({
    manifest: { id: 'runner', name: 'Runner', permissions: { workspace: { read: true, write: false }, shell: { programs: ['sh'], env: ['WORD'] } }, proposedApi: ['programs'] },
    plugin: { name: 'runner', apply(ctx: HarnessContext) { seen = ctx } },
  } as HarnessPlugin)
  const { programs } = seen!
  const heard: string[] = []
  const ran = await programs.run('sh', ['-c', 'echo "$WORD"; exit 3'], { env: { WORD: 'said' }, onOutput: (text, stream) => { heard.push(`${stream}:${text}`) } })
  assert.deepEqual(ran, { stdout: 'said\n', stderr: '', exitCode: 3 })
  assert.deepEqual(heard, ['stdout:said\n'])
  await assert.rejects(programs.run('git', ['status']), /this plugin may run only sh/)
  let calls = 0
  await assert.rejects(programs.run('sh', ['-c', 'echo a; sleep 0.1; echo b'], { onOutput: () => { calls += 1; throw new Error('mine') } }), /mine/)
  assert.equal(calls, 1)
  await assert.rejects(programs.run('sh', ['-c', 'echo a; sleep 0.1; echo b'], { onOutput: async () => { calls += 1; throw new Error('mine too') } }), /mine too/)
  assert.equal(calls, 2, 'a rejected promise is the same as a throw, and ends no process')
})

test('a manifest names programs and variables, and one that does not read is refused whole', () => {
  const at = { path: '/plugins/demo/harnessdesk.plugin.json', directory: '/plugins/demo', source: { kind: 'local' as const, path: '/plugins/demo' } }
  const read = (shell: unknown) => parseManifest({ id: 'demo', permissions: { shell } }, at).manifest.permissions?.shell
  assert.deepEqual(read({ programs: ['ffmpeg', 'xcrun', 'ffmpeg'] }), { programs: ['ffmpeg', 'xcrun'] })
  assert.deepEqual(read({ programs: ['ffmpeg'], env: ['FORMAT', 'FORMAT'] }), { programs: ['ffmpeg'], env: ['FORMAT'] })
  assert.deepEqual(read({ programs: ['ffmpeg'], env: [] }), { programs: ['ffmpeg'] })
  assert.equal(read(true), true)
  for (const other of [undefined, false, 'yes', 1, null]) assert.equal(read(other), false, 'as it always read')

  for (const [shell, says] of [
    [{}, /must be true, or name programs/], [[], /must be true/], [['ffmpeg'], /must be true/], [{ programs: [] }, /must be true/],
    [{ programs: 'ffmpeg' }, /must be true/], [{ programs: ['ffmpeg'], any: true }, /must be true/], [{ programs: ['ffmpeg'], env: 'A' }, /must be true/],
    [{ programs: ['/usr/bin/ffmpeg'] }, /write a command name/], [{ programs: ['../ffmpeg'] }, /write a command name/], [{ programs: ['ffmpeg -y'] }, /write a command name/], [{ programs: [1] }, /write a command name/],
    [{ programs: ['ffmpeg'], env: ['A=B'] }, /not a variable/], [{ programs: ['ffmpeg'], env: ['PATH'] }, /cannot name PATH/], [{ programs: ['ffmpeg'], env: ['Dyld_Insert_Libraries'] }, /decides what code/],
    [{ programs: ['ffmpeg'], env: ['NODE_OPTIONS'] }, /decides what code/], [{ programs: Array.from({ length: 33 }, (_, one) => `p${one}`) }, /at most 32 programs/],
  ] as const) assert.throws(() => read(shell), says, JSON.stringify(shell))
})
