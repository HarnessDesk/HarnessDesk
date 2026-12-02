import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { runtimeId } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { silent } from './fixtures/harness.js'

const fake = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))
// Advance the production handshake deadline while allowing the child to do real pipe I/O.
const realDelay = setTimeout
const until = async (condition: () => boolean, description: string) => {
  const deadline = Date.now() + 10_000
  while (!condition()) {
    assert.ok(Date.now() < deadline, description)
    await new Promise(resolve => realDelay(resolve, 10))
  }
}

test('a timed-out Codex startup can be retried once per selection and recovers the signed-in account', {
  skip: process.platform === 'win32', timeout: 45_000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-codex-initialize-'))
  const calls = join(dir, 'calls')
  const block = join(dir, 'block')
  await Promise.all([writeFile(calls, ''), writeFile(block, '')])
  const runtime = new CodexRuntime({
    binaryPath: fake,
    codexHome: join(dir, 'codex'),
    env: { FAKE_CODEX_BLOCK_INITIALIZE: block, FAKE_CODEX_PROCESS_CALLS: calls },
  })
  const reportedErrors: string[] = []
  runtime.subscribe(event => {
    if (event.type === 'error') reportedErrors.push(event.error.code)
  })
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), version: '1.0.0', catalogRefreshMs: 0 })
  host.register(runtime)
  t.after(async () => {
    t.mock.timers.reset()
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const initialized = () => readFileSync(calls, 'utf8').split('\n').filter(line => line.includes('"method":"initialize"')).length
  const params = { runtime: runtimeId('codex') }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const opening = host.start()
  await until(() => initialized() === 1, 'the first child received initialize')
  const [first] = runtime.resourceProcessIds()
  assert.ok(first)
  t.mock.timers.tick(30_000)
  await opening
  await until(() => runtime.health().state === 'unavailable', 'startup was reported as failed')
  assert.throws(() => process.kill(first, 0), { code: 'ESRCH' })
  const failure = await host.call('runtime/health', params)
  assert.ok(failure.state === 'unavailable' && failure.reason === 'crashed', JSON.stringify(failure))
  assert.match(failure.message, /initializ|start/i)
  assert.match(failure.remediation ?? '', /select|choose/i)
  assert.deepEqual(reportedErrors, ['runtimeUnavailable'])
  await assert.rejects(host.call('runtime/account', params))
  assert.equal(initialized(), 1, 'observing the failed runtime leaves it stopped')

  const retries = Promise.all([host.call('runtime/refreshCatalog', params), host.call('runtime/refreshCatalog', params)])
  await until(() => initialized() === 2, 'the first reselect started a new child')
  const [second] = runtime.resourceProcessIds()
  assert.ok(second && second !== first)
  t.mock.timers.tick(30_000)
  let settled = false
  void retries.then(() => { settled = true })
  await until(() => settled || initialized() > 2, 'the failed selection returned')
  assert.equal(initialized(), 2, 'a failed selection does not start another child')
  assert.ok((await retries).every(verdict => !verdict.refreshed))
  assert.throws(() => process.kill(second, 0), { code: 'ESRCH' })

  await rm(block)
  const recovered = await host.call('runtime/refreshCatalog', params)
  assert.equal(recovered.refreshed, true)
  assert.deepEqual(await host.call('runtime/health', params), { state: 'ready' })
  const account = await host.call('runtime/account', params)
  assert.equal(account.accounts[0]?.label, 'dev@example.com')
  assert.ok((await host.call('runtime/models', params)).length > 0)
  assert.equal(initialized(), 3)
  const [live] = runtime.resourceProcessIds()
  assert.ok(live)
  await host.call('runtime/refreshCatalog', params)
  assert.deepEqual(runtime.resourceProcessIds(), [live], 'refreshing a healthy catalog keeps its child')
  await host.dispose()
  assert.throws(() => process.kill(live, 0), { code: 'ESRCH' })
})
