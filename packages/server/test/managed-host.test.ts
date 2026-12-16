import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { tempDir } from './scratch.js'

const exec = promisify(execFile)
const fixture = new URL('./fixtures/managed-host-rig.js', import.meta.url)

test('managed host starts detached, reports owner-only status, refuses a second start and recovers a crashed host', async t => {
  const home = tempDir('hd-managed-')
  const cli = (command: string) => exec(process.execPath, [fixture.pathname, home, command], { timeout: 15_000 })
  t.after(async () => { await cli('stop').catch(() => {}) })
  await assert.rejects(cli('status'), { code: 3 })
  const started = await cli('start')
  const first = JSON.parse((await cli('status')).stdout)
  assert.match(first.token, /^[a-f0-9]{64}$/)
  assert.equal(first.version, '1.2.3')
  assert.equal(first.protocolVersion, 1)
  assert.ok(first.port > 0)
  const state = join(home, 'managed-host.json')
  assert.equal((await stat(state)).mode & 0o777, 0o600)
  const privateRecord = JSON.parse(await readFile(state, 'utf8'))
  assert.ok(!Object.hasOwn(first, 'control'))
  assert.doesNotMatch(started.stdout + started.stderr, new RegExp(first.token))
  assert.equal((await fetch(`http://127.0.0.1:${first.port}/?token=${first.token}`)).status, 200)
  const unauthorizedStop = await fetch(`http://127.0.0.1:${first.port}/__managed/stop`, {
    method: 'POST', headers: { 'x-harnessdesk-control': first.token },
  })
  assert.equal(unauthorizedStop.status, 404)
  await assert.rejects(cli('start'), /already running or starting/)
  process.kill(privateRecord.pid, 'SIGKILL')
  await assert.rejects(cli('status'), { code: 3 })
  await cli('start')
  const second = JSON.parse((await cli('status')).stdout)
  assert.notEqual(second.token, first.token)
  await cli('stop')
  await assert.rejects(cli('status'), { code: 3 })
})

test('managed host ignores a stale state file and serializes concurrent starts', async t => {
  const home = tempDir('hd-managed-')
  await writeFile(join(home, 'managed-host.json'), '{"pid":1}', { mode: 0o600 })
  const cli = (command: string) => exec(process.execPath, [fixture.pathname, home, command], { timeout: 15_000 })
  t.after(async () => { await cli('stop').catch(() => {}) })
  const results = await Promise.allSettled([cli('start'), cli('start')])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(JSON.stringify(results.find(result => result.status === 'rejected')), /already running or starting/)
  assert.match((await cli('status')).stdout, /1\.2\.3/)
})
