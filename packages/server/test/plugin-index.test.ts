import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { PLUGIN_INDEX_PREFERENCE, type PluginIndexState } from '@harnessdesk/protocol'

import { Host, Logger, StateStore } from '../src/index.js'

/**
 * The plugin index over the wire: where its address is kept, that only its own
 * control writes it, that a backup does not carry it, and that the update
 * check and the index read hand the saved address to the plugin host.
 */

const silent = new Logger('test', { level: 'error', console: false })

const start = async (t: { after: (fn: () => unknown) => void }) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-plugin-index-'))
  const state = new StateStore(join(stateDir, 'state.json'))
  const read: { url: string | null; refresh: boolean }[] = []
  const checked: { pluginId?: string; index: string | null }[] = []
  // The in-process kernel stands in for the supervised plugin host, with the
  // two reads the host asks of it recorded.
  const extensions = Object.assign(new ExtensionKernel(), {
    readPluginIndex: async (url: string | null, refresh = false): Promise<PluginIndexState> => {
      read.push({ url, refresh })
      return { url, entries: [] }
    },
    checkPluginUpdates: async (options: { readonly pluginId?: string; readonly index: string | null }) => {
      checked.push({ ...options })
      return { checkedAt: 1, updates: [] }
    },
  })
  const host = new Host({ logger: silent, state, extensions })
  await host.start()
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  return { host, state, read, checked }
}

test('no index is set until the person sets one, and setting it reads it at once', async (t) => {
  const { host, state, read } = await start(t)
  assert.deepEqual(await host.call('plugin/index/read', {}), { url: null, entries: [] })
  assert.deepEqual(read.at(-1), { url: null, refresh: false })

  assert.deepEqual(await host.call('plugin/index/set', { url: '  https://example.com/plugins.json ' }), { url: 'https://example.com/plugins.json', entries: [] })
  assert.equal(state.state.preferences[PLUGIN_INDEX_PREFERENCE], 'https://example.com/plugins.json')
  assert.deepEqual(read.at(-1), { url: 'https://example.com/plugins.json', refresh: true }, 'read again, not from a cache')

  await host.call('plugin/index/read', { refresh: true })
  assert.deepEqual(read.at(-1), { url: 'https://example.com/plugins.json', refresh: true })

  await host.call('plugin/index/set', { url: null })
  assert.equal(state.state.preferences[PLUGIN_INDEX_PREFERENCE], null)
  assert.deepEqual(await host.call('plugin/index/read', {}), { url: null, entries: [] })
})

test('an address the index does not take is refused, and nothing is saved', async (t) => {
  const { host, state } = await start(t)
  await assert.rejects(host.call('plugin/index/set', { url: 'http://example.com/plugins.json' }))
  await assert.rejects(host.call('plugin/index/set', { url: 'https://jane:secret@example.com/plugins.json' }))
  assert.equal(PLUGIN_INDEX_PREFERENCE in state.state.preferences, false)
})

test('only its own control writes the index, and a backup does not carry it', async (t) => {
  const { host, state } = await start(t)
  await assert.rejects(host.call('app/state/set', { patch: { [PLUGIN_INDEX_PREFERENCE]: 'https://example.com/plugins.json' } }))
  assert.equal(PLUGIN_INDEX_PREFERENCE in state.state.preferences, false)

  await host.call('plugin/index/set', { url: 'https://example.com/plugins.json' })
  const backup = await host.call('backup/export', {})
  assert.equal(PLUGIN_INDEX_PREFERENCE in backup.preferences, false, 'the index stays with this machine')
})

test('the update check is given the saved index, and a single plugin when asked', async (t) => {
  const { host, checked } = await start(t)
  await host.call('plugin/updates/check', {})
  assert.deepEqual(checked.at(-1), { index: null })
  await host.call('plugin/index/set', { url: 'https://example.com/plugins.json' })
  await host.call('plugin/updates/check', { pluginId: 'word-count' })
  assert.deepEqual(checked.at(-1), { pluginId: 'word-count', index: 'https://example.com/plugins.json' })
})

test('plugins run in this process keep no earlier copy, so rollback says so', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-plugin-index-'))
  const extensions = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), extensions })
  await host.start()
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  await assert.rejects(host.call('plugin/rollback', { pluginId: 'word-count' }), /no earlier copy/)
  assert.deepEqual((await host.call('plugin/updates/check', {})).updates, [])
})
