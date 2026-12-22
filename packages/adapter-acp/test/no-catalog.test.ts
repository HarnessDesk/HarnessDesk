import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { NO_MODELS_AVAILABLE, wireCodeOf } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'
import { NO_MODELS_FRESH_MS } from '../src/runtime.js'

/**
 * An agent whose account has no usable model refuses every open with a bare internal error ("No models are
 * available", OpenCode's `CatalogNotReady`). That is an account state to explain, not a crash to pass through: the
 * open, the draft's defaults and the skills read all fail with one typed error in product words, the runtime says so
 * in its info before anyone presses Start, and the next open that succeeds clears it.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
const SAID = 'Fake has no models available. Check its sign-in or plan, then try again.'

const refusedForNoModels = (error: unknown): boolean => {
  assert.equal(wireCodeOf(error), NO_MODELS_AVAILABLE)
  assert.equal((error as Error).message, SAID)
  return true
}

test('an agent with no models available refuses with a typed error and says so in its info until it has one', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-no-catalog-'))
  const flag = join(dir, 'no-catalog')
  await writeFile(flag, '')
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_NO_CATALOG: flag },
  })
  t.after(async () => {
    await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  let changes = 0
  runtime.onInfoChange(() => { changes++ })
  await runtime.start()
  assert.equal(runtime.info.modelsUnavailable, undefined, 'nothing is claimed before the agent was asked')

  // The picker's read draws nothing rather than failing, and leaves the reason on the info.
  assert.deepEqual(await runtime.listModels(), [])
  assert.equal(runtime.info.modelsUnavailable, SAID)
  assert.ok(changes > 0, 'the window hears that the runtime has no models')

  await assert.rejects(runtime.createSession({ cwd: dir }), refusedForNoModels)
  await assert.rejects(runtime.defaultSessionOptions(dir), refusedForNoModels)
  await assert.rejects(runtime.listSkills(dir), refusedForNoModels)

  // The account gets a model: the next read opens, and the reason is gone.
  await rm(flag)
  const models = await runtime.listModels()
  assert.ok(models.length > 0)
  assert.equal(runtime.info.modelsUnavailable, undefined)
  const session = await runtime.createSession({ cwd: dir })
  await session.close()
})

test('the no-models claim ages out, telling the window, so a surface that refuses up front on it does not refuse forever', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-no-catalog-'))
  const flag = join(dir, 'no-catalog')
  await writeFile(flag, '')
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_NO_CATALOG: flag },
  })
  t.after(async () => {
    t.mock.timers.reset()
    await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await runtime.start()
  // The clock is the test's from the refusal on: the claim's expiry is scheduled on it.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  assert.deepEqual(await runtime.listModels(), [])
  assert.equal(runtime.info.modelsUnavailable, SAID)
  let changes = 0
  runtime.onInfoChange(() => { changes++ })

  t.mock.timers.tick(NO_MODELS_FRESH_MS - 1)
  assert.equal(runtime.info.modelsUnavailable, SAID, 'still fresh')
  assert.equal(changes, 0)
  t.mock.timers.tick(1)
  assert.equal(runtime.info.modelsUnavailable, undefined, 'no longer claimed a minute on')
  assert.equal(changes, 1, 'the window hears that it stopped')

  // Asked again with still no model, it is claimed again, fresh.
  await assert.rejects(runtime.createSession({ cwd: dir }), refusedForNoModels)
  assert.equal(runtime.info.modelsUnavailable, SAID)
  assert.equal(changes, 2)
})
