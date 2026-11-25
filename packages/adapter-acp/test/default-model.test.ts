import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findOption } from '@harnessdesk/protocol'

import { AcpRuntime } from '../src/index.js'

const make = (env: Record<string, string>) => new AcpRuntime({
  id: 'defaultfake', name: 'Default Fake', command: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/variant-acp-agent.mjs', import.meta.url))],
  env: { VARIANT_MODEL_OPTION: 'model', ...env },
})

test('a configured checkout default survives a different spelling of the same directory (#2315)', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'hd-default-model-path-'))
  let runtime: AcpRuntime | undefined
  t.after(async () => { await runtime?.dispose(); await rm(base, { recursive: true, force: true }) })
  const project = join(base, 'project')
  const alias = join(base, 'project-alias')
  const truth = join(base, 'truth.jsonl')
  await mkdir(project)
  await symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const canonical = await realpath(alias)
  runtime = make({ VARIANT_PROJECT: alias, VARIANT_TRUTH: truth })
  await runtime.start()
  assert.equal((await runtime.listModels()).find(model => model.isDefault)?.id, 'fam')
  const defaults = await runtime.defaultSessionOptions(alias, {}, { fresh: true })
  assert.equal(findOption(defaults, 'model')?.currentValue, 'fam-next')
  const bare = await runtime.createSession({ cwd: canonical })
  assert.equal(findOption(bare.options(), 'model')?.currentValue, 'fam-next')
  assert.equal(bare.settings().model, 'fam-next')
  await bare.send([{ type: 'text', text: 'Record the configured model.' }])
  for (let n = 0; n < 100 && !await readFile(truth, 'utf8').catch(() => ''); n++) await new Promise(resolve => setTimeout(resolve, 20))
  const used = (await readFile(truth, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { model: string })
  assert.ok(used.length > 0)
  assert.deepEqual([...new Set(used.map(line => line.model))], ['fam-next'])
})

test('the catalogue default follows the configured model control, not a stale legacy model (#2315)', async (t) => {
  const runtime = make({ VARIANT_DEFAULT_MODEL: 'fam-next', VARIANT_LEGACY_MODEL: 'fam' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const catalogue = await runtime.listModels()
  const defaults = await runtime.defaultSessionOptions('/synthetic/project', {}, { fresh: true })
  const opened = await runtime.createSession({ cwd: '/synthetic/project' })
  assert.equal(findOption(defaults, 'model')?.currentValue, 'fam-next')
  assert.equal(findOption(opened.options(), 'model')?.currentValue, 'fam-next')
  assert.equal(catalogue.find(model => model.isDefault)?.id, 'fam-next')
  assert.equal(opened.settings().model, 'fam-next')
  // Asking explicitly for the stale legacy id must still change the control.
  await opened.setOption('model', 'fam')
  assert.equal(findOption(opened.options(), 'model')?.currentValue, 'fam')
  const explicit = await runtime.createSession({ cwd: '/synthetic/project', model: 'fam' })
  assert.equal(findOption(explicit.options(), 'model')?.currentValue, 'fam')
  assert.equal((await runtime.listModels()).find(model => model.isDefault)?.id, 'fam-next')
})

test('an unknown configured model makes no catalogue default claim (#2315)', async (t) => {
  const runtime = make({ VARIANT_DEFAULT_MODEL: '', VARIANT_LEGACY_MODEL: 'fam' })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal((await runtime.listModels()).some(model => model.isDefault), false)
})

test('an explicitly configured first session is not evidence of a runtime default (#2315)', async (t) => {
  const runtime = make({ VARIANT_DEFAULT_MODEL: 'fam-next' })
  t.after(() => runtime.dispose())
  await runtime.start()
  await runtime.createSession({ cwd: '/synthetic/project', model: 'fam' })
  // No untouched home session has declared a default. The project session's
  // answer is its model, not a statement of the runtime's global default.
  assert.equal((await runtime.listModels()).some(model => model.isDefault), false)
})

test('model recommendations retain the checkout default after a draft pick (#2315)', async (t) => {
  const runtime = make({ VARIANT_PROJECT: '/synthetic/project' })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal((await runtime.listModels()).find(model => model.isDefault)?.id, 'fam')
  const defaults = await runtime.defaultSessionOptions('/synthetic/project')
  assert.equal(findOption(defaults, 'model')?.recommendedValue, 'fam-next')
  const picked = await runtime.defaultSessionOptions('/synthetic/project', { model: 'fam' })
  assert.equal(findOption(picked, 'model')?.recommendedValue, 'fam-next')
})

test('a default mark from an earlier process cannot fill an unknown configured model (#2315)', async (t) => {
  const env = { VARIANT_MODEL_OPTION: 'model', VARIANT_DEFAULT_MODEL: 'fam-next', VARIANT_LEGACY_MODEL: 'fam' }
  const runtime = new AcpRuntime({ id: 'defaultfake', name: 'Default Fake', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/variant-acp-agent.mjs', import.meta.url))], env })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal((await runtime.listModels()).find(model => model.isDefault)?.id, 'fam-next')
  assert.equal(await runtime.stopForIdle(), true)
  env.VARIANT_DEFAULT_MODEL = ''
  await runtime.start()
  assert.equal((await runtime.listModels()).some(model => model.isDefault), false)
})
