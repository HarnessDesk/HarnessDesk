import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { FILE_BYTES_LIMIT } from '../src/capabilities.js'
import { mergePermissions, PluginCapabilityHost } from '../src/index.js'

/**
 * The `files` proposal: bytes and folders on `ctx.fs`, and a running job's
 * own folder. Served by the parent, which believes nothing the plugin's
 * process says about what it was given or which job it is.
 */

const BYTES = Buffer.from([0, 255, 128, 10, 13, 200])
const write = (path: string, more: Record<string, unknown> = {}) =>
  ({ kind: 'fs', method: 'write', path, content: BYTES.toString('base64'), encoding: 'base64', ...more })

const setup = async (t: TestContext) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-files-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  const job = join(base, 'jobs', 'one')
  const other = join(base, 'jobs', 'two')
  await Promise.all([mkdir(project), mkdir(job, { recursive: true }), mkdir(other, { recursive: true })])
  const host = (permissions: Parameters<typeof mergePermissions>[0], proposedApi: readonly string[] = ['files']): PluginCapabilityHost => {
    const made = new PluginCapabilityHost('p', mergePermissions(permissions), undefined, proposedApi)
    made.setWorkspace({ root: project, branch: null })
    return made
  }
  return { base, project, job, other, host, inJob: { root: project, enterCheckout: false, jobFolder: job } }
}

const WRITES = { workspace: { read: true, write: true } }

test('bytes are written as they are, with the folders above them, and read back whole or in part', async (t) => {
  const { project, host } = await setup(t)
  const plugin = host(WRITES)
  await plugin.serve(write('out/frames/one.png', { folders: true }), undefined)
  assert.deepEqual(await readFile(join(project, 'out/frames/one.png')), BYTES)
  const read = async (range?: unknown): Promise<Buffer> =>
    Buffer.from(await plugin.serve({ kind: 'fs', method: 'readBytes', path: 'out/frames/one.png', ...(range ? { range } : {}) }, undefined) as string, 'base64')
  assert.deepEqual(await read(), BYTES)
  assert.deepEqual(await read({ offset: 1, length: 2 }), BYTES.subarray(1, 3))
  assert.deepEqual(await read({ offset: 4 }), BYTES.subarray(4))
  assert.equal((await read({ offset: 99 })).length, 0)
  await plugin.serve({ kind: 'fs', method: 'mkdir', path: 'empty/inner' }, undefined)
  await plugin.serve({ kind: 'fs', method: 'mkdir', path: 'empty/inner' }, undefined)
  assert.equal((await stat(join(project, 'empty/inner'))).isDirectory(), true)
})

test('without folders a write still needs one that is there', async (t) => {
  const { host } = await setup(t)
  await assert.rejects(host(WRITES).serve(write('missing/one.png'), undefined), /ENOENT/)
})

test('a plugin that did not name the proposal keeps text, and is refused the rest', async (t) => {
  const { project, host } = await setup(t)
  const plugin = host(WRITES, [])
  await plugin.serve({ kind: 'fs', method: 'write', path: 'note.txt', content: 'text' }, undefined)
  assert.equal(await readFile(join(project, 'note.txt'), 'utf8'), 'text')
  for (const call of [
    write('one.png'),
    { kind: 'fs', method: 'write', path: 'in/note.txt', content: 'text', folders: true },
    { kind: 'fs', method: 'mkdir', path: 'in' },
    { kind: 'fs', method: 'readBytes', path: 'note.txt' },
  ]) await assert.rejects(plugin.serve(call, undefined), /ctx\.files is a proposed API/, JSON.stringify(call))
  await assert.rejects(stat(join(project, 'in')), /ENOENT/)
})

test('the checkout still takes the workspace grant, and nothing outside it is made', async (t) => {
  const { base, project, host } = await setup(t)
  const reader = host({ workspace: { read: true, write: false } })
  await assert.rejects(reader.serve(write('one.png'), undefined), /Permission denied: workspace\.write/)
  await assert.rejects(reader.serve({ kind: 'fs', method: 'mkdir', path: 'in' }, undefined), /Permission denied: workspace\.write/)
  await assert.rejects(host({ storage: true }).serve({ kind: 'fs', method: 'readBytes', path: 'x' }, undefined), /Permission denied: workspace\.read/)

  const writer = host(WRITES)
  await assert.rejects(writer.serve(write('../out/one.png', { folders: true }), undefined), /Permission denied/)
  await symlink(base, join(project, 'link'))
  await assert.rejects(writer.serve(write('link/out/one.png', { folders: true }), undefined), /Permission denied/)
  await assert.rejects(writer.serve({ kind: 'fs', method: 'mkdir', path: 'link/out' }, undefined), /Permission denied/)
  await assert.rejects(stat(join(base, 'out')), /ENOENT/)
})

test('a job reaches its own folder with the storage grant alone, and with every verb', async (t) => {
  const { job, project, host, inJob } = await setup(t)
  const plugin = host({ storage: true })
  await plugin.serve(write(join(job, 'a/one.png'), { folders: true }), inJob)
  await plugin.serve({ kind: 'fs', method: 'write', path: join(job, 'note.txt'), content: 'text' }, inJob)
  assert.equal(await plugin.serve({ kind: 'fs', method: 'read', path: join(job, 'note.txt') }, inJob), 'text')
  assert.equal(await plugin.serve({ kind: 'fs', method: 'exists', path: join(job, 'a') }, inJob), true)
  assert.deepEqual(((await plugin.serve({ kind: 'fs', method: 'list', path: job }, inJob)) as { name: string }[]).map((one) => one.name).sort(), ['a', 'note.txt'])
  // The grant is for the job's folder, not for the checkout the job runs in.
  await assert.rejects(plugin.serve(write(join(project, 'one.png')), inJob), /Permission denied: workspace\.write/)
})

test('a job’s folder is refused without the grant, without the proposal, to another job and outside a job', async (t) => {
  const { job, other, host, inJob } = await setup(t)
  const target = join(job, 'one.png')
  await assert.rejects(host(WRITES).serve(write(target), inJob), /Permission denied: storage/)
  await assert.rejects(host({ ...WRITES, storage: true }, []).serve({ kind: 'fs', method: 'write', path: target, content: 'text' }, inJob), /Permission denied/)
  const plugin = host({ ...WRITES, storage: true })
  await assert.rejects(plugin.serve(write(join(other, 'one.png')), inJob), /Permission denied/)
  await assert.rejects(plugin.serve(write(target), undefined), /Permission denied/)
  // What the process says about its job is not read.
  await assert.rejects(plugin.serve(write(target, { jobFolder: job, workDir: job }), undefined), /Permission denied/)
  await symlink(other, join(job, 'link'))
  await assert.rejects(plugin.serve(write(join(job, 'link/one.png')), inJob), /Permission denied/)
  await assert.rejects(plugin.serve({ kind: 'fs', method: 'read', path: join(job, 'link/one.png') }, inJob), /Permission denied/)
})

test('a job’s folder is closed to what is left of the job once it has ended, and is not made again', async (t) => {
  const { job, host, inJob } = await setup(t)
  const plugin = host({ ...WRITES, storage: true })
  let running = true
  const lease = { ...inJob, jobRunning: () => running }
  await plugin.serve(write(join(job, 'one.png')), lease)
  running = false
  await rm(job, { recursive: true })
  await assert.rejects(plugin.serve(write(join(job, 'late/two.png'), { folders: true }), lease), /Permission denied/)
  await assert.rejects(stat(job), /ENOENT/)
  // Ended between the check and the folder being made: nothing of it stays.
  let asked = 0
  const ending = { ...inJob, jobRunning: () => (asked += 1) <= 2 }
  await assert.rejects(plugin.serve(write(join(job, 'late/two.png'), { folders: true }), ending), /Permission denied/)
  await assert.rejects(stat(job), /ENOENT/)
})

test('a link in the checkout to a file outside it that is not there yet is not written through', async (t) => {
  const { base, project, host } = await setup(t)
  await symlink(join(base, 'made.png'), join(project, 'out.png'))
  await assert.rejects(host(WRITES).serve(write('out.png'), undefined), /outside the open workspace/)
  await assert.rejects(host(WRITES, []).serve({ kind: 'fs', method: 'write', path: 'out.png', content: 'text' }, undefined), /outside the open workspace/)
  await assert.rejects(stat(join(base, 'made.png')), /ENOENT/)
})

test('a named pipe is refused rather than waited on', { skip: process.platform === 'win32' }, async (t) => {
  const { project, host } = await setup(t)
  execFileSync('mkfifo', [join(project, 'pipe')])
  await assert.rejects(host(WRITES).serve({ kind: 'fs', method: 'readBytes', path: 'pipe' }, undefined), /is not a file/)
})

test('one write and one read each move at most 64 MB', async (t) => {
  const { project, host } = await setup(t)
  const plugin = host(WRITES)
  await writeFile(join(project, 'large.bin'), '')
  await truncate(join(project, 'large.bin'), FILE_BYTES_LIMIT + 10)
  await assert.rejects(plugin.serve({ kind: 'fs', method: 'readBytes', path: 'large.bin' }, undefined), /at most 64 MB/)
  const tail = await plugin.serve({ kind: 'fs', method: 'readBytes', path: 'large.bin', range: { offset: FILE_BYTES_LIMIT } }, undefined) as string
  assert.equal(Buffer.from(tail, 'base64').length, 10)
  const over = Buffer.alloc(FILE_BYTES_LIMIT + 3).toString('base64')
  await assert.rejects(plugin.serve({ kind: 'fs', method: 'write', path: 'over.bin', content: over, encoding: 'base64' }, undefined), /at most 64 MB/)
  await assert.rejects(stat(join(project, 'over.bin')), /ENOENT/)
})

test('a request that is not one is refused as malformed', async (t) => {
  const { host } = await setup(t)
  const plugin = host(WRITES)
  for (const call of [
    write('a', { encoding: 'hex' }), write('a', { content: 'not base64!' }), write('a', { folders: 'yes' }),
    { kind: 'fs', method: 'mkdir' }, { kind: 'fs', method: 'readBytes' }, { kind: 'fs', method: 'readBytes', path: 'a', range: { offset: -1 } },
    { kind: 'fs', method: 'readBytes', path: 'a', range: { length: 1.5 } }, { kind: 'fs', method: 'remove', path: 'a' },
  ]) assert.throws(() => plugin.serve(call, undefined), /not a capability request/, JSON.stringify(call))
})
