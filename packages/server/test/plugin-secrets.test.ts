import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setPluginSecretVault } from '@harnessdesk/cordis-host'
import { parseClientMessage, type PluginSecretsView } from '@harnessdesk/protocol'

import { CredentialBroker, plainCipher, type CredentialCipher } from '../src/credentials.js'
import { pluginSecretVault } from '../src/plugin-secrets.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A plugin's secrets on a real host: written once from the window, held
 * encrypted with the saved sign-ins' cipher, described without a value on
 * every answer, and read back only by the signer.
 */

const cipher: CredentialCipher = { protection: 'test encryption', encrypt: (text) => Buffer.from(text).reverse(), decrypt: (blob) => Buffer.from(blob).reverse().toString() }

const TOKEN = 'tok-host-held-0123456789abcdef' // hd-secrets-ok: a stand-in generated for this test
const PASSWORD = 'pw-host-held-98765' // hd-secrets-ok: a stand-in generated for this test

const secretsPlugin = {
  manifest: {
    id: 'acme-deploy',
    name: 'Acme deploy',
    // Secrets are a proposed API: a plugin that uses them names it.
    proposedApi: ['secrets'],
    permissions: {
      network: { hosts: ['api.acme.dev'] },
      secrets: [
        { name: 'deploy', label: 'Deploy token', kind: 'bearer' as const },
        { name: 'ci', label: 'CI login', kind: 'basic' as const },
        { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt' as const, hosts: ['api.appstoreconnect.apple.com'] },
      ],
    },
  },
  plugin: { name: 'acme-deploy', apply() {} },
}

const desk = async (t: TestContext) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  await kernel.load(secretsPlugin)
  const harness = await start({ extensions: kernel, credentialCipher: cipher })
  const client = await Client.connect(harness.server)
  t.after(async () => { client.close(); await stop(harness); await kernel.dispose() })
  return { harness, client }
}

test('a secret goes in once, and every answer from then on carries no value', async (t) => {
  const { harness, client } = await desk(t)
  const empty = await client.call('plugin/secrets/list', { pluginId: 'acme-deploy' }) as PluginSecretsView
  assert.deepEqual(empty.items.map((one) => [one.name, one.kind, one.set]), [['deploy', 'bearer', false], ['ci', 'basic', false], ['asc', 'asc-jwt', false]])
  assert.equal(empty.available, true)
  assert.equal(empty.protection, 'test encryption')

  const answers: unknown[] = []
  answers.push(await client.call('plugin/secrets/set', { pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'lead', role: 'App Manager' }))
  answers.push(await client.call('plugin/secrets/set', { pluginId: 'acme-deploy', name: 'ci', value: { kind: 'basic', username: 'jane', password: PASSWORD }, owner: 'person', role: '' }))
  const listed = await client.call('plugin/secrets/list', { pluginId: 'acme-deploy' }) as PluginSecretsView
  answers.push(listed)
  assert.deepEqual(listed.items[0], { name: 'deploy', label: 'Deploy token', kind: 'bearer', set: true, owner: 'lead', role: 'App Manager' })
  assert.deepEqual(listed.items[1], { name: 'ci', label: 'CI login', kind: 'basic', set: true, owner: 'person' })
  assert.deepEqual(listed.items[2], { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', set: false, hosts: ['api.appstoreconnect.apple.com'] })

  // Replacing keeps one entry; the store on disk holds neither value in the clear.
  answers.push(await client.call('plugin/secrets/set', { pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: `${TOKEN}-2` }, owner: 'person', role: 'Developer' }))
  const disk = await readFile(join(harness.stateDir, 'credentials.json'), 'utf8')
  assert.match(disk, /plugin:acme-deploy:deploy/)
  for (const value of [TOKEN, PASSWORD]) {
    assert.ok(!JSON.stringify(answers).includes(value), 'no wire answer carries a value')
    assert.ok(!disk.includes(value), 'the store keeps it encrypted')
    assert.ok(!JSON.stringify(client.notifications).includes(value), 'no notification carries a value')
  }

  // The signer is the one reader.
  assert.deepEqual(await harness.host.credentials.resolvePluginSecret('acme-deploy', 'deploy'), { kind: 'bearer', token: `${TOKEN}-2` })
  // And nothing else that lists credentials shows it.
  assert.deepEqual((await harness.host.credentials.describe()).filter((one) => one.name.startsWith('plugin:')), [])

  const removed = await client.call('plugin/secrets/remove', { pluginId: 'acme-deploy', name: 'deploy' }) as PluginSecretsView
  assert.equal(removed.items[0]?.set, false)
  assert.equal(await harness.host.credentials.resolvePluginSecret('acme-deploy', 'deploy'), null)
})

test('a secret the plugin does not declare, of the wrong kind, or for no plugin is refused without echoing it', async (t) => {
  const { client } = await desk(t)
  const refusals: [unknown, RegExp][] = [
    [{ pluginId: 'acme-deploy', name: 'other', value: { kind: 'bearer', token: TOKEN }, owner: 'person', role: '' }, /does not declare that secret/],
    [{ pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'basic', username: 'jane', password: TOKEN }, owner: 'person', role: '' }, /takes a bearer secret/],
    [{ pluginId: 'nobody', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'person', role: '' }, /not installed/],
    [{ pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN, extra: TOKEN }, owner: 'person', role: '' }, /unexpected field extra/],
    [{ pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'someone', role: '' }, /owner/],
  ]
  for (const [params, why] of refusals) {
    const error = await client.call('plugin/secrets/set', params).then(() => null, (reason: Error) => reason)
    assert.ok(error)
    assert.match(error.message, why)
    assert.ok(!error.message.includes(TOKEN), 'the refusal never repeats the value')
  }
})

test('the validators read each kind and never repeat a value in a refusal', () => {
  const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'plugin/secrets/set', params })
  const ok = { pluginId: 'acme-deploy', name: 'deploy', owner: 'person', role: 'Developer' }
  assert.doesNotThrow(() => parse({ ...ok, value: { kind: 'bearer', token: TOKEN } }))
  assert.doesNotThrow(() => parse({ ...ok, value: { kind: 'asc-jwt', issuerId: 'i', keyId: 'k', privateKey: 'not-a-real-key' } }))
  assert.doesNotThrow(() => parse({ ...ok, value: { kind: 'google-service-account', serviceAccount: '{"client_email":"x"}' } }))
  // Stored without the spaces around it, as a header sends it.
  const spaced = parse({ ...ok, value: { kind: 'bearer', token: `  ${TOKEN} ` } }) as { params: { value: { token: string } } }
  assert.equal(spaced.params.value.token, TOKEN)
  // A Basic credential is kept as entered: inside the encoding a space counts.
  const basic = parse({ ...ok, value: { kind: 'basic', username: ' jane ', password: ` ${PASSWORD} ` } }) as { params: { value: { username: string; password: string } } }
  assert.deepEqual([basic.params.value.username, basic.params.value.password], [' jane ', ` ${PASSWORD} `])
  for (const value of [{ kind: 'bearer', token: '' }, { kind: 'bearer', token: ' short ' }, { kind: 'basic', username: 'jane', password: 'pw' }, { kind: 'bearer' }, { kind: 'ssh', token: TOKEN }, { kind: 'basic', username: 'jane' }, { kind: 'bearer', token: TOKEN.repeat(1000) }]) {
    assert.throws(() => parse({ ...ok, value }), (error: Error) => !error.message.includes(TOKEN))
  }
  assert.throws(() => parse({ ...ok, name: '../x', value: { kind: 'bearer', token: TOKEN } }))
  assert.throws(() => parse({ pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'person', role: '', extra: 1 }))
})

test('a host that cannot encrypt stores no plugin secret, and the signer gets nothing from it', async () => {
  const broker = new CredentialBroker(join(tempDir('hd-plugin-secrets-'), 'credentials.json'), plainCipher)
  const declared = { name: 'deploy', label: 'Deploy', kind: 'bearer' as const }
  const view = await broker.pluginSecrets('acme-deploy', [declared])
  assert.equal(view.available, false)
  await assert.rejects(broker.putPluginSecret('acme-deploy', declared, { kind: 'bearer', token: TOKEN }, 'person', ''), /Cannot store a plugin secret/)
  assert.equal(await broker.resolvePluginSecret('acme-deploy', 'deploy'), null)
})

test('secrets stored for a plugin that it no longer declares as they are are counted, so uninstalling can say they go too', async () => {
  const broker = new CredentialBroker(join(tempDir('hd-plugin-secrets-'), 'credentials.json'), cipher)
  await broker.putPluginSecret('acme-deploy', { name: 'deploy', label: 'Deploy token', kind: 'bearer' }, { kind: 'bearer', token: TOKEN }, 'person', '')
  await broker.putPluginSecret('acme-deploy', { name: 'ci', label: 'CI login', kind: 'basic' }, { kind: 'basic', username: 'dev', password: PASSWORD }, 'person', '')
  await broker.putPluginSecret('acme-other', { name: 'deploy', label: 'Deploy token', kind: 'bearer' }, { kind: 'bearer', token: TOKEN }, 'person', '')
  const declared = [{ name: 'deploy', label: 'Deploy token', kind: 'bearer' as const }, { name: 'ci', label: 'CI login', kind: 'basic' as const }]
  assert.equal((await broker.pluginSecrets('acme-deploy', declared)).undeclared, undefined, 'every stored secret is a declared one')
  // A later version dropped one and declares the other as another kind: neither is used, and both are still stored.
  const view = await broker.pluginSecrets('acme-deploy', [{ name: 'deploy', label: 'Deploy login', kind: 'basic' }])
  assert.deepEqual(view.items.map(item => item.set), [false])
  assert.equal(view.undeclared, 2)
  assert.doesNotMatch(JSON.stringify(view), /tok-host-held|pw-host-held/)
})

test('the vault the host signs with reads the broker, and an ES256 key stored here signs', async (t) => {
  const broker = new CredentialBroker(join(tempDir('hd-plugin-secrets-'), 'credentials.json'), cipher)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  await broker.putPluginSecret('acme-deploy', { name: 'asc', label: 'ASC', kind: 'asc-jwt' }, { kind: 'asc-jwt', issuerId: 'issuer', keyId: 'KEY', privateKey: key }, 'lead', 'App Manager')
  const vault = pluginSecretVault(() => broker, async () => 'Dex')
  setPluginSecretVault(vault)
  t.after(() => { setPluginSecretVault(null) })
  assert.deepEqual(await vault.status('acme-deploy', 'asc'), { set: true, owner: 'lead', role: 'App Manager' })
  assert.equal(await vault.leadName?.(), 'Dex')
  const value = await vault.value('acme-deploy', 'asc')
  assert.equal(value?.kind, 'asc-jwt')
  // Uninstalling forgets every secret of the plugin.
  await broker.removePluginSecret('acme-deploy')
  assert.deepEqual(await vault.status('acme-deploy', 'asc'), { set: false })
})

test('uninstalling forgets a plugin’s secrets unless the person keeps them, and installing that id again says it will use the kept ones', async (t) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  await kernel.load(secretsPlugin)
  const uninstalled: string[] = []
  // What the package read for the review declares; a later case declares the kept one as another kind.
  let declared: readonly { name: string; label: string; kind: string }[] = [{ name: 'deploy', label: 'Deploy token', kind: 'bearer' }, { name: 'ci', label: 'CI login', kind: 'basic' }]
  // The plugin was loaded, not installed, so the removal of its files is recorded rather than done.
  Object.assign(kernel, {
    uninstallPlugin: async (pluginId: string, options: { readonly expectNoData?: boolean } = {}) => {
      if (options.expectNoData) throw new Error('Acme deploy saved data after you were asked.')
      uninstalled.push(pluginId)
      return uninstalled.length === 1 ? { dataLeft: 'the disk said no' } : {}
    },
    pluginDataKept: async (pluginId: string) => pluginId === 'acme-deploy' ? true : null,
    inspectPlugin: async () => ({
      id: 'acme-deploy', name: 'Acme deploy', source: { kind: 'local', path: '/work/acme-deploy' },
      permissions: [], alreadyInstalled: false, manifestDigest: 'a'.repeat(64), secrets: declared,
    }),
  })
  const harness = await start({ extensions: kernel, credentialCipher: cipher })
  const client = await Client.connect(harness.server)
  t.after(async () => { client.close(); await stop(harness); await kernel.dispose() })
  const set = () => client.call('plugin/secrets/set', { pluginId: 'acme-deploy', name: 'deploy', value: { kind: 'bearer', token: TOKEN }, owner: 'person', role: '' })

  await set()
  assert.deepEqual(await client.call('plugin/data/read', { pluginId: 'acme-deploy' }), { kept: true })
  assert.deepEqual(await client.call('plugin/data/read', { pluginId: 'another' }), { kept: null })
  // Refused, it takes nothing with it.
  await assert.rejects(client.call('plugin/uninstall', { pluginId: 'acme-deploy', expectNoData: true }), /saved data after you were asked/)
  assert.deepEqual(await harness.host.credentials.resolvePluginSecret('acme-deploy', 'deploy'), { kind: 'bearer', token: TOKEN })
  assert.deepEqual(await client.call('plugin/uninstall', { pluginId: 'acme-deploy', keepSecrets: true }), { dataLeft: 'the disk said no' })
  assert.deepEqual(uninstalled, ['acme-deploy'])
  assert.deepEqual(await harness.host.credentials.resolvePluginSecret('acme-deploy', 'deploy'), { kind: 'bearer', token: TOKEN })
  // Installing the same id again is told, before it is agreed to, which kept secrets it will sign with,
  // by the labels it declares them under; the declarations themselves stay with the host.
  const shown = await client.call('plugin/inspect', { specifier: '/work/acme-deploy' }) as { keptSecrets?: readonly string[]; secrets?: unknown }
  assert.deepEqual(shown.keptSecrets, ['Deploy token'])
  assert.equal(shown.secrets, undefined)
  // A package that declares that name as another kind would not sign with it, so it is not named.
  declared = [{ name: 'deploy', label: 'Deploy login', kind: 'basic' }]
  const other = await client.call('plugin/inspect', { specifier: '/work/acme-deploy' }) as { keptSecrets?: readonly string[] }
  assert.equal(other.keptSecrets, undefined)
  declared = [{ name: 'deploy', label: 'Deploy token', kind: 'bearer' }]

  assert.deepEqual(await client.call('plugin/uninstall', { pluginId: 'acme-deploy' }), {})
  assert.equal(await harness.host.credentials.resolvePluginSecret('acme-deploy', 'deploy'), null)
  const again = await client.call('plugin/inspect', { specifier: '/work/acme-deploy' }) as { keptSecrets?: readonly string[] }
  assert.equal(again.keptSecrets, undefined)

  assert.throws(() => parseClientMessage({ id: 1, method: 'plugin/uninstall', params: { pluginId: 'acme-deploy', keepSecrets: 'yes' } }))
  assert.throws(() => parseClientMessage({ id: 1, method: 'plugin/uninstall', params: { pluginId: 'acme-deploy', expectNoData: 'yes' } }))
})
