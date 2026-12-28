import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { OptionValue } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

/** An agent that shows its thinking switch at high effort alone, and remembers it out of sight. */
const rig = async (t: TestContext) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-kept-probe-')), block = join(dir, 'block'), entered = join(dir, 'entered')
  const runtime = new AcpRuntime({ id: 'controls', name: 'Controls', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/option-controls-acp.mjs', import.meta.url))], env: { OPTION_READ_BLOCK: block, OPTION_READ_ENTERED: entered } })
  t.after(async () => { await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  await runtime.start()
  const ask = async (values: Record<string, OptionValue>): Promise<Record<string, unknown>> =>
    Object.fromEntries((await runtime.defaultSessionOptions(dir, values, { fresh: true })).filter(option => ['effort', 'thinking'].includes(option.id))
      .map(option => [option.id, option.currentValue]))
  return { ask, block, entered }
}

test('a kept probe answers as a new conversation would, whatever was picked on it before', async t => {
  const { ask } = await rig(t)
  assert.deepEqual(await ask({}), { effort: 'low' })
  assert.deepEqual(await ask({ effort: 'high', thinking: true }), { effort: 'high', thinking: true })
  assert.deepEqual(await ask({}), { effort: 'low' }, 'a switch that only the pick showed is gone with it')
  assert.deepEqual(await ask({ effort: 'high' }), { effort: 'high', thinking: false }, 'and is as it was when it is shown again')
})

test('a check the agent never answers holds up its folder for ten seconds and no longer', async t => {
  const { ask, block, entered } = await rig(t)
  await ask({})
  await writeFile(block, '')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  void ask({ effort: 'high' }).catch(() => {})
  let answered = false
  const next = ask({}).then(options => { answered = true; return options })
  while (!existsSync(entered)) await new Promise(resolve => setImmediate(resolve))
  assert.equal(answered, false, 'one at a time')
  await rm(block)
  t.mock.timers.tick(10_000)
  t.mock.timers.reset()
  assert.deepEqual(await next, { effort: 'low' })
})
