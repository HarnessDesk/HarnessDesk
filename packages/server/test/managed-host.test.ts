import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { connect } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { managedHomeInUse } from '../src/managed-host.js'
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

test('a home is in use from before its host answers until after it has stopped answering', async t => {
  const home = tempDir('hd-managed-')
  const cli = (command: string) => exec(process.execPath, [fixture.pathname, home, command], { timeout: 15_000 })
  t.after(async () => { await cli('stop').catch(() => {}) })
  assert.equal(managedHomeInUse(home), false)
  assert.deepEqual(await readdir(home), [])
  await cli('start')
  assert.equal(managedHomeInUse(home), true)
  // The host is up and says nothing: no state file is what a start or a stop looks like from outside.
  const state = join(home, 'managed-host.json')
  const record = await readFile(state)
  await rm(state)
  await assert.rejects(cli('status'), { code: 3 })
  assert.equal(managedHomeInUse(home), true)
  await writeFile(state, record, { mode: 0o600 })
  await cli('stop')
  // The host says it is going a moment before its program has ended and let go of the home.
  for (const until = Date.now() + 5_000; managedHomeInUse(home) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(managedHomeInUse(home), false)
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

test('managed host closes its home to other accounts and leaves what its agents write alone', { skip: process.platform === 'win32' }, async t => {
  const home = tempDir('hd-managed-')
  // A home from before, open to everyone, as an earlier `serve` leaves one.
  await chmod(home, 0o755)
  const cli = (command: string) => exec('/bin/sh', ['-c', 'umask 022; exec "$@"', 'sh', process.execPath, fixture.pathname, home, command], { timeout: 15_000 })
  t.after(async () => { await cli('stop').catch(() => {}) })
  await cli('start')
  assert.equal((await stat(home)).mode & 0o777, 0o700)
  // The fixture writes this from inside the host, as an agent installing a package would.
  assert.equal((await stat(join(home, 'index.html'))).mode & 0o777, 0o644)
  assert.equal((await stat(join(home, 'managed-host.json'))).mode & 0o777, 0o600)
})

test('managed host lets exactly one of two racing starts take the lease on a fresh home', async t => {
  const homes: string[] = []
  const cli = (home: string, command: string) => exec(process.execPath, [fixture.pathname, home, command], { timeout: 30_000 })
  t.after(async () => { await Promise.all(homes.map(home => cli(home, 'stop').catch(() => {}))) })
  // Ten fresh homes, raced in two waves of five: enough at once to make the
  // two starts collide, few enough that a small CI runner is not swamped.
  // No wall-clock bound: a slow runner is not a failure, and a start that
  // never answers fails on its own timeout.
  for (const wave of [0, 1]) {
    await Promise.all(Array.from({ length: 5 }, async (_, index) => {
      const round = wave * 5 + index
      const home = tempDir('hd-managed-')
      homes.push(home)
      const results = await Promise.allSettled([cli(home, 'start'), cli(home, 'start')])
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1, `round ${round}`)
      assert.match(JSON.stringify(results.find(result => result.status === 'rejected')), /already running or starting/, `round ${round}`)
      await cli(home, 'stop')
    }))
  }
})

test('managed host stops promptly when a window dropped off the network never answers', async t => {
  const home = tempDir('hd-managed-')
  const cli = (command: string) => exec(process.execPath, [fixture.pathname, home, command], { timeout: 20_000 })
  t.after(async () => { await cli('stop').catch(() => {}) })
  await cli('start')
  const { port, token } = JSON.parse((await cli('status')).stdout)
  // A raw socket upgrades like a window, then says nothing more, not even to a close.
  const lost = connect(port, '127.0.0.1')
  t.after(() => lost.destroy())
  lost.write(`GET /ws?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
    'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n')
  assert.match(String((await once(lost, 'data'))[0]), /101 Switching Protocols/)
  const began = Date.now()
  assert.match((await cli('stop')).stdout, /Host stopped/)
  assert.ok(Date.now() - began < 10_000, `stop took ${Date.now() - began} ms`)
})
