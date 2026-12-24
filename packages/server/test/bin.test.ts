import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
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
    for (const command of ['service on', 'phone pair', 'account', 'assistants remove <id>']) assert.ok((result.stdout + result.stderr).includes(`  ${command}`), command)
    assert.deepEqual(await readdir(home), [])
  })
}

for (const args of [['allow', '-aB3dE6gH9jK2mN5pQ8sT0'], ['remove', '--B3dE6gH9jK2mN5pQ8sT0'], ['sign-ins', '-h_3dE6gH9jK2mN5pQ8sT0', 'on']].map(args => ['phone', ...args]).concat([['assistants', 'remove', '-aB3dE6gH9jK2mN5pQ8sT0'], ['assistants']])) {
  test(`host ${args.join(' ')} gets as far as the host, also with an id that begins with a dash`, async t => {
    const home = await mkdtemp('/tmp/hd-dash-id-')
    t.after(() => rm(home, { recursive: true, force: true }))
    const result = spawnSync(process.execPath, [bin, ...args], {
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

test('an empty HARNESSDESK_HOME is one that is not set, so nothing looks in the folder the person stands in', async t => {
  const home = await mkdtemp('/tmp/hd-empty-home-')
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.harnessdesk-host'))
  const lease = new DatabaseSync(join(home, '.harnessdesk-host', 'managed-host.lock.sqlite'))
  lease.exec('BEGIN EXCLUSIVE')
  const held = spawnSync(process.execPath, [bin, '__can-start'], { cwd: home, env: { ...process.env, HOME: home, HARNESSDESK_HOME: '' }, encoding: 'utf8', timeout: 30_000 })
  lease.close()
  assert.equal(held.status, 1)
  assert.match(held.stderr, /\.harnessdesk-host\./)
})

test('an archive that lacks a module a start loads cannot start, and says so before it takes another one\'s place', async t => {
  // A copy of the compiled host, laid out as an archive has it, with every start module in turn taken out. It is inside
  // the build folder so that its dependencies are the real ones.
  const root = await mkdtemp(join(fileURLToPath(new URL('..', import.meta.url)), 'hd-part-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await cp(fileURLToPath(new URL('../src', import.meta.url)), join(root, 'dist/src'), { recursive: true })
  await writeFile(join(root, 'host-version'), '1.2.3\n')
  const ask = () => spawnSync(process.execPath, [join(root, 'dist/src/bin.js'), '__can-start'], { env: { ...process.env, HOME: root, HARNESSDESK_HOME: join(root, 'home') }, encoding: 'utf8', timeout: 30_000 })
  assert.equal(ask().status, 0, ask().stderr)
  for (const part of ['bootstrap', 'crash', 'client-door', 'server', 'host-key']) {
    await rename(join(root, 'dist/src', `${part}.js`), join(root, 'gone'))
    assert.equal(ask().status, 1, part)
    await rename(join(root, 'gone'), join(root, 'dist/src', `${part}.js`))
  }
})
