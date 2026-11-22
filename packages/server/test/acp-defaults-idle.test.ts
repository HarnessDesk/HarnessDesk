import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { findOption, type ConfigOption } from '@harnessdesk/protocol'
import { Client, start, stop, until } from './fixtures/harness.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/variant-acp-agent.mjs', import.meta.url))

test('fresh project defaults wake an idle ACP runtime even when its shared draft is cached', async t => {
  const cwd = tempDir('hd-acp-defaults-work-')
  const runtime = new AcpRuntime({
    id: 'variant', name: 'Variant', command: process.execPath, args: [PEER],
    env: { VARIANT_MODEL_OPTION: 'model', VARIANT_PROJECT: cwd },
  })
  const rig = await start({ idleStopMs: 25, catalogRefreshMs: 0 }, undefined, runtime as unknown as FakeRuntime)
  t.after(() => stop(rig))
  const client = await Client.connect(rig.server)
  t.after(() => client.close())

  // Composer reads the project's options, leaving a folder-scoped cached answer.
  const draft = await client.call('runtime/sessionDefaults', { runtime: 'variant', cwd }) as readonly ConfigOption[]
  assert.equal(findOption(draft, 'model')?.currentValue, 'fam-next')
  await until(() => runtime.health().state === 'idle', 5_000, 'the host idle reaper to stop the ACP helper')
  assert.equal(runtime.canReadWhileIdle({ method: 'defaultSessionOptions', cwd }), true)
  const cached = await client.call('runtime/sessionDefaults', { runtime: 'variant', cwd }) as readonly ConfigOption[]
  assert.equal(findOption(cached, 'model')?.currentValue, 'fam-next')
  assert.equal(runtime.health().state, 'idle', 'an ordinary cached read leaves the helper stopped')

  // The Team summary asks through the host and the real wire for a clean probe.
  const fresh = await client.call('runtime/sessionDefaults', { runtime: 'variant', cwd, fresh: true }) as readonly ConfigOption[]
  assert.equal(findOption(fresh, 'model')?.currentValue, 'fam-next', 'use the project default rather than falling back to the home catalogue')
})
