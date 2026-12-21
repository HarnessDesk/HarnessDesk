import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel, PLUGIN_API_VERSION, proposals, type HarnessContext } from '@harnessdesk/cordis-host'

import { Host, Logger, ProposedApiSwitch, StateStore } from '../src/index.js'

/**
 * What `harnessdesk plugin inspect` reads (`plugin-describe.ts`): the desk's
 * offer, and one plugin, names and schemas only.
 */

const silent = new Logger('test', { level: 'error', console: false })
const STORED = 'stored-value-never-shown'

const start = async (t: { after: (fn: () => unknown) => void }) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-describe-'))
  const state = new StateStore(join(stateDir, 'state.json'))
  const proposedApi: ProposedApiSwitch = new ProposedApiSwitch({
    preferences: () => state.state.preferences,
    save: (patch) => state.setPreferences(patch),
    reconsider: () => extensions.reconsiderProposedApis(),
  })
  const extensions = new ExtensionKernel({ proposedApiAllowed: () => proposedApi.allowed() })
  const host = new Host({ logger: silent, state, extensions, proposedApi })
  await host.start()
  await extensions.load({
    manifest: {
      id: 'acme.release',
      name: 'Release',
      version: '1.2.3',
      description: 'Ships a build.',
      permissions: { shell: true, network: { hosts: ['api.example.com'] }, secrets: ['RELEASE_TOKEN'] },
      configSchema: { type: 'object', properties: { channel: { type: 'string' }, retries: { type: 'integer' } }, required: ['channel'] },
      actions: [{ id: 'publish', sentence: 'Publish {build}', undoable: false }],
      proposedApi: ['jobs'],
    },
    config: { channel: STORED, retries: 3 },
    plugin: {
      name: 'release',
      inject: ['tools'],
      apply(ctx: HarnessContext) {
        ctx.tools.register({
          name: 'status',
          title: 'Release status',
          description: 'Says where the release is.',
          inputSchema: { type: 'object', properties: { build: { type: 'string' } }, required: ['build'] },
          execute: async () => 'fine',
        })
        ctx.jobs.define('upload', {
          title: 'Upload a build',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          run: async () => null,
        })
      },
    },
  })
  await extensions.load({
    manifest: { id: 'acme.other', name: 'Other', configSchema: { type: 'object', properties: { key: { type: 'string' } } } },
    config: { key: STORED },
    plugin: { name: 'other', apply() {} },
  })
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  return { host }
}

test('the offer is the plugin API version, the services and each proposal with this desk\'s switch', async (t) => {
  const { host } = await start(t)
  const offer = await host.call('plugin/api', {})
  assert.equal(offer.apiVersion, PLUGIN_API_VERSION)
  for (const service of ['tools', 'fs', 'http', 'shell', 'workspace', 'commands', 'ui']) assert.ok(offer.services.includes(service), service)
  assert.deepEqual([...offer.services], [...offer.services].sort())
  const named = proposals().map((one) => one.name)
  assert.deepEqual(offer.proposals.map((one) => one.name), named)
  for (const name of named) assert.equal(offer.services.includes(name), false, `${name} is a proposal, not a service`)
  assert.ok(offer.proposals.every((one) => one.allowed === false && one.description.length > 0), 'a released build starts with them off')

  await host.call('plugin/proposedApi/set', { allowed: true })
  assert.ok((await host.call('plugin/api', {})).proposals.every((one) => one.allowed), 'the switch is read as it stands')
})

test('a plugin is described by names and schemas, never by what it stores', async (t) => {
  const { host } = await start(t)
  await host.call('plugin/proposedApi/set', { allowed: true })
  const plugin = await host.call('plugin/describe', { pluginId: 'acme.release' })
  assert.ok(plugin)
  assert.equal(plugin.name, 'Release')
  assert.equal(plugin.version, '1.2.3')
  assert.equal(plugin.enabled, true)
  assert.equal(plugin.state.type, 'active', JSON.stringify(plugin.state))
  assert.deepEqual(plugin.permissions.secrets, [{ name: 'RELEASE_TOKEN', label: 'RELEASE_TOKEN', kind: 'bearer' }], 'a secret by its declaration, never its value')
  assert.ok(plugin.grants.includes('Run programs on this machine'))
  assert.ok(plugin.grants.includes('Reach api.example.com'))
  assert.ok(plugin.grants.includes('Sign requests with the "RELEASE_TOKEN" secret you enter for it'))
  const status = plugin.tools.find((tool) => tool.name === 'status')
  assert.deepEqual(status && { title: status.title, schema: status.inputSchema }, {
    title: 'Release status',
    schema: { type: 'object', properties: { build: { type: 'string' } }, required: ['build'] },
  })
  assert.ok(plugin.tools.some((tool) => tool.name === 'start_upload'), 'a job kind\'s start tool is a tool too')
  assert.deepEqual(plugin.jobs.map((job) => [job.name, job.title]), [['upload', 'Upload a build']])
  assert.deepEqual(plugin.actions.map((action) => [action.id, action.sentence, action.undoable]), [['publish', 'Publish {build}', false]])
  assert.deepEqual(plugin.settingsSchema, { type: 'object', properties: { channel: { type: 'string' }, retries: { type: 'integer' } }, required: ['channel'] })

  assert.equal('config' in plugin, false, 'no stored settings')
  const text = JSON.stringify(plugin)
  assert.equal(text.includes(STORED), false, 'neither its own stored value')
  assert.equal(text.includes('acme.other'), false, 'nor anything of another plugin')
})

test('a plugin that is off says so, and an id the desk does not have is null', async (t) => {
  const { host } = await start(t)
  // The jobs proposal is off in a released build, so the plugin that names it does not run.
  const refused = await host.call('plugin/describe', { pluginId: 'acme.release' })
  assert.equal(refused?.state.type, 'failed')
  assert.match(refused?.state.type === 'failed' ? refused.state.message : '', /jobs/)

  await host.call('plugin/setEnabled', { pluginId: 'acme.other', enabled: false })
  const off = await host.call('plugin/describe', { pluginId: 'acme.other' })
  assert.equal(off?.enabled, false)
  assert.equal(JSON.stringify(off).includes(STORED), false)

  assert.equal(await host.call('plugin/describe', { pluginId: 'acme.missing' }), null)
})
