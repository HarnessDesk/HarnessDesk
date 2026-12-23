import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import type { PluginReloadResult } from '@harnessdesk/protocol'

import { Host, Logger, PluginReloadSwitch, StateStore } from '../src/index.js'

/**
 * Reload from the command line over the wire: the switch Customize › Plugins
 * shows, the door it guards (`plugin/reload`), and where the choice is kept
 * (`plugin-reload.ts`). What the door does to a plugin is the extension
 * host's `reload.test.ts`.
 */

const silent = new Logger('test', { level: 'error', console: false })
const FINGERPRINT = 'a'.repeat(64)

const start = async (t: { after: (fn: () => unknown) => void }, packaged?: boolean) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-plugin-reload-'))
  const state = new StateStore(join(stateDir, 'state.json'))
  const pluginReload = new PluginReloadSwitch({
    ...(packaged === undefined ? {} : { packaged }),
    preferences: () => state.state.preferences,
    save: (patch) => state.setPreferences(patch),
  })
  const asked: { folder: string; fingerprint: string }[] = []
  const extensions = Object.assign(new ExtensionKernel(), {
    reloadPlugin: async (folder: string, fingerprint: string): Promise<PluginReloadResult> => {
      asked.push({ folder, fingerprint })
      return { outcome: 'reloaded', plugin: { id: 'demo', name: 'Demo' }, message: 'Demo: reloaded.' }
    },
  })
  const host = new Host({ logger: silent, state, extensions, pluginReload })
  await host.start()
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  return { host, state, asked }
}

test('a released build answers the reload door only while the switch is on, and keeps the choice', async (t) => {
  const { host, state, asked } = await start(t)
  assert.deepEqual(await host.call('plugin/reload/read', {}), { packaged: true, saved: false, allowed: false })
  const refused = await host.call('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT })
  assert.deepEqual(refused, {
    outcome: 'refused', plugin: null,
    message: 'Reload from the command line is off on this desk. Turn it on in Customize › Plugins, under Developer.',
  })
  assert.deepEqual(asked, [], 'with the switch off, no folder is looked at, so nothing says what is installed')

  assert.deepEqual(await host.call('plugin/reload/allow', { allowed: true }), { packaged: true, saved: true, allowed: true })
  assert.equal(state.state.preferences[PluginReloadSwitch.PREFERENCE], true, 'saved as a host preference')
  assert.equal((await host.call('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT })).outcome, 'reloaded')
  assert.deepEqual(asked, [{ folder: '/work/demo', fingerprint: FINGERPRINT }])

  const backup = await host.call('backup/export', {})
  assert.equal(PluginReloadSwitch.PREFERENCE in backup.preferences, false, 'the choice stays with this machine')

  assert.deepEqual(await host.call('plugin/reload/allow', { allowed: false }), { packaged: true, saved: false, allowed: false })
  assert.equal((await host.call('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT })).outcome, 'refused')
})

test('a build run from source always answers the reload door', async (t) => {
  const { host, asked } = await start(t, false)
  assert.deepEqual(await host.call('plugin/reload/read', {}), { packaged: false, saved: false, allowed: true })
  assert.equal((await host.call('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT })).outcome, 'reloaded')
  assert.equal(asked.length, 1)
})

test('only the switch writes the choice, and a backup cannot turn it on', async (t) => {
  const { host, asked } = await start(t)
  await assert.rejects(host.call('app/state/set', { patch: { [PluginReloadSwitch.PREFERENCE]: true } }), /its own control/)
  const backup = await host.call('backup/export', {})
  await host.call('backup/import', { backup: { ...backup, preferences: { ...backup.preferences, [PluginReloadSwitch.PREFERENCE]: true } } })
  assert.deepEqual(await host.call('plugin/reload/read', {}), { packaged: true, saved: false, allowed: false })
  assert.equal((await host.call('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT })).outcome, 'refused')
  assert.deepEqual(asked, [])
})
