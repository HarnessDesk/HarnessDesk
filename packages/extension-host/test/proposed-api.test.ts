import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { defineProposal } from '@harnessdesk/cordis-host'

import { Hosts } from './hosts.js'

/**
 * An installed plugin that names proposed APIs, under a host that does not
 * allow them and then does (`proposals.ts`, docs/extending.md).
 *
 * The parent here defines a test-only proposal, `probe`, so the manifest is
 * one this host accepts. A plugin's process cannot be handed a test-only
 * definition — its environment is built from scratch — so once the switch
 * lets it start, the process answers with its own refusal of the name. That
 * is the evidence the gate opened: a process was started and asked. That the
 * service reaches a plugin that names it is `cordis-host`'s proposals test.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))

const hosts = new Hosts()
afterAll(() => hosts.settle())

const pluginProcesses = async (host: { stats(): Promise<{ processes?: readonly { plugin?: string }[] }> }): Promise<number> =>
  ((await host.stats()).processes ?? []).filter((entry) => entry.plugin !== undefined).length

test('a plugin that names a proposed API is listed as failed until proposed APIs are allowed, and can be uninstalled', async (t) => {
  t.after(defineProposal('probe', 'Exists only in tests.', () => ({})))
  const dir = await mkdtemp(join(tmpdir(), 'hd-proposed-'))
  const target = join(dir, 'plugins', 'good')
  await cp(join(FIXTURES, 'plugin-good'), target, { recursive: true })
  const path = join(target, 'harnessdesk.plugin.json')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  await writeFile(path, JSON.stringify({ ...manifest, proposedApi: ['probe'] }))

  let allowed = false
  const host = hosts.make('proposed API', { invokeTimeoutMs: 1500, env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') }, proposedApiAllowed: () => allowed })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()

  const good = () => host.plugins().find((plugin) => plugin.identity.id === 'good')
  assert.deepEqual(good()?.state, {
    type: 'failed',
    message: 'Well-behaved plugin uses proposed APIs (probe), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.',
  })
  assert.equal(await pluginProcesses(host), 0, 'no process was started for it')

  allowed = true
  await host.reconsiderProposedApis()
  const state = good()?.state
  assert.equal(state?.type, 'failed')
  assert.match(
    state?.type === 'failed' ? state.message : '',
    /proposedApi names "probe", which this version of HarnessDesk does not offer/,
    'its own process was started, and refused the test-only name itself',
  )
  const updates: string[] = []
  const stop = host.subscribe((event) => { if (event.type === 'plugin/updated') updates.push(event.plugin.identity.id) })
  await host.reconsiderProposedApis()
  stop()
  assert.deepEqual(updates, [], 'asked again with the same answer, nothing is started over')

  allowed = false
  await host.reconsiderProposedApis()
  assert.match((good()?.state as { message?: string }).message ?? '', /Allow proposed APIs/, 'turned off, it is refused again')

  await host.uninstallPlugin('good')
  assert.equal(good(), undefined)
  assert.equal(await readFile(path, 'utf8').then(() => true, () => false), false, 'its files are gone')
})

test('a plugin that names no proposed API is not restarted when the answer changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-proposed-'))
  await cp(join(FIXTURES, 'plugin-good'), join(dir, 'plugins', 'good'), { recursive: true })
  let allowed = false
  const host = hosts.make('no proposed API', { invokeTimeoutMs: 1500, env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') }, proposedApiAllowed: () => allowed })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()
  assert.equal(host.plugins().find((plugin) => plugin.identity.id === 'good')?.state.type, 'active')
  const before = (await host.stats()).processes?.find((entry) => entry.plugin !== undefined)

  allowed = true
  await host.reconsiderProposedApis()
  const after = (await host.stats()).processes?.find((entry) => entry.plugin !== undefined)
  assert.ok(before && after)
  assert.equal(after.pid, before.pid, 'the same process')
})
