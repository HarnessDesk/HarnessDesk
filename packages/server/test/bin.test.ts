import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const bin = fileURLToPath(new URL('../src/bin.js', import.meta.url))
for (const [args, code] of [[['--help'], 0], [['-h'], 0], [['--unknown'], 2], [['--port'], 2]] as const) {
  test(`host ${args.join(' ')} prints usage and leaves the home untouched`, async t => {
    const home = await mkdtemp('/tmp/bugs-1675-bin-')
    t.after(() => rm(home, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [bin, ...args], {
      env: { ...process.env, HOME: home, HARNESSDESK_HOME: join(home, 'desk'), HARNESSDESK_CODEX_BINARY: fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url)) },
      encoding: 'utf8', timeout: 3000,
    })
    assert.equal(result.status, code, result.stderr || result.error?.message || '')
    assert.match(result.stdout + result.stderr, /Usage:.*harnessdesk-host/)
    assert.match(result.stdout + result.stderr, /--port/)
    assert.deepEqual(await readdir(home), [])
  })
}

for (const args of [['allow', '-aB3dE6gH9jK2mN5pQ8sT0'], ['remove', '--B3dE6gH9jK2mN5pQ8sT0'], ['sign-ins', '-h_3dE6gH9jK2mN5pQ8sT0', 'on']]) {
  test(`host phone ${args[0]} takes a phone id that begins with a dash`, async t => {
    const home = await mkdtemp('/tmp/hd-dash-id-')
    t.after(() => rm(home, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [bin, 'phone', ...args], {
      env: { ...process.env, HOME: home, HARNESSDESK_HOME: join(home, 'desk') }, encoding: 'utf8', timeout: 10_000,
    })
    // Read as an id, it gets as far as looking for the host, which is not running here.
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /not running/)
  })
}

test('host service takes no option, because the host it starts would not have it', async t => {
  const home = await mkdtemp('/tmp/hd-service-options-')
  t.after(() => rm(home, { recursive: true, force: true }))
  for (const options of [['--port', '9000'], ['--log-level=debug']]) {
    const result = spawnSync(process.execPath, [bin, 'service', 'on', ...options], {
      env: { ...process.env, HOME: home, HARNESSDESK_HOME: join(home, 'desk') }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /takes none/)
  }
  assert.deepEqual(await readdir(home), [])
})

test('host __can-start answers from the lock a host holds, before that host can answer for itself', async t => {
  const home = await mkdtemp('/tmp/hd-idle-')
  t.after(() => rm(home, { recursive: true, force: true }))
  const ask = () => spawnSync(process.execPath, [bin, '__can-start'], { env: { ...process.env, HOME: home, HARNESSDESK_HOME: home }, encoding: 'utf8', timeout: 30_000 })
  assert.equal(ask().status, 0)
  assert.deepEqual(await readdir(home), [])
  const lease = new DatabaseSync(join(home, 'managed-host.lock.sqlite'))
  lease.exec('BEGIN EXCLUSIVE')
  const held = ask()
  assert.equal(held.status, 1)
  assert.match(held.stderr, /A host is running with its data in/)
  lease.close()
  assert.equal(ask().status, 0)
})
