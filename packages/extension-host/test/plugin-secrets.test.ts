import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel, setPluginSecretVault, setProposedSecretsGate } from '@harnessdesk/cordis-host'
import type { SessionId } from '@harnessdesk/protocol'

import { SupervisedExtensionHost } from '../src/index.js'

/**
 * A confined plugin's secrets, end to end: the plugin's process holds no
 * secret and no network, asks the host to sign a request, and gets back an
 * answer with the credential taken out. The vault and the server are the
 * test's; the token is a stand-in made up for it.
 */

const TOKEN = 'tok-confined-0123456789abcdef' // hd-secrets-ok: a stand-in generated for this test

const plugin = `
export const plugin = { name: 'signer', inject: ['tools', 'http', 'secrets'], apply(ctx) {
  ctx.tools.register({ name: 'sign', description: 'Fixture', inputSchema: { type: 'object' }, execute: async (args) => {
    const attempt = async (fn) => { try { return await fn() } catch (error) { return 'refused: ' + error.message } }
    return JSON.stringify({
      described: await ctx.secrets.describe('deploy'),
      signed: await attempt(async () => (await ctx.http.fetch('http://127.0.0.1:' + args.port + '/v1', { auth: { secret: 'deploy' } })).body),
      raw: await attempt(() => ctx.secrets.read('deploy')),
      undeclared: await attempt(() => ctx.http.fetch('http://127.0.0.1:' + args.port + '/v1', { auth: { secret: 'other' } })),
    })
  } })
} }
`

test('a confined plugin has its request signed by the host and never holds the token', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-secrets-')))
  const store = join(base, 'plugins')
  const directory = join(store, 'signer')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'signer', name: 'Signer', version: '1.0.0', main: './index.mjs',
    permissions: { network: { hosts: ['127.0.0.1'] }, secrets: [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }] },
  }))
  await writeFile(join(directory, 'index.mjs'), plugin)

  const seen: IncomingHttpHeaders[] = []
  const server = createServer((request, response) => { seen.push(request.headers); response.end(`echo ${request.headers.authorization}`) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  const reads: string[] = []
  setPluginSecretVault({
    status: async (pluginId, name) => (pluginId === 'signer' && name === 'deploy' ? { set: true, owner: 'person', role: 'Developer' } : { set: false }),
    value: async (pluginId, name) => { reads.push(`${pluginId}/${name}`); return pluginId === 'signer' && name === 'deploy' ? { kind: 'bearer', token: TOKEN } : null },
  })
  setProposedSecretsGate(() => true)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 20_000, env: { HARNESSDESK_PLUGINS: store }, confine: true })
  t.after(async () => {
    setPluginSecretVault(null)
    setProposedSecretsGate(null)
    await host.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(base, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find((one) => one.name === 'sign')
  assert.ok(tool)
  const result = await host.invokeTool(tool.id, { port }, { sessionId: 's1' as SessionId })
  assert.equal(result.ok, true, JSON.stringify(result))
  const text = result.ok ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('') : ''
  const said = JSON.parse(text) as Record<string, unknown>
  assert.deepEqual(said['described'], { set: true, owner: 'person', role: 'Developer' })
  assert.equal(said['signed'], 'echo [secret]')
  assert.match(String(said['raw']), /refused: .*signed with deploy, not read it/)
  assert.match(String(said['undeclared']), /refused: .*other was not granted/)
  assert.equal(seen[0]?.authorization, `Bearer ${TOKEN}`, 'the host signed the one request that reached the server')
  assert.equal(seen.length, 1)
  assert.ok(!text.includes(TOKEN), 'nothing the plugin had carried the token')
  assert.deepEqual(reads, ['signer/deploy'])
})
