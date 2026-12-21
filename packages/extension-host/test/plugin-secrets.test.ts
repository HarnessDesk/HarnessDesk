import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel, setPluginSecretVault, type PluginSecretVault } from '@harnessdesk/cordis-host'
import type { SessionId } from '@harnessdesk/protocol'

import { SupervisedExtensionHost } from '../src/index.js'

/**
 * A confined plugin's secrets, end to end: the plugin's process holds no
 * secret and no network, asks the host to sign a request, and gets back an
 * answer with the credential taken out. The vault and the server are the
 * test's; the token is a stand-in made up for it.
 *
 * Secrets are the proposed API `secrets`: the plugin that uses them names it
 * in `proposedApi`, and one that does not is refused by its own process and,
 * whatever that process sends, by the parent.
 */

const TOKEN = 'tok-confined-0123456789abcdef' // hd-secrets-ok: a stand-in generated for this test

const plugin = `
export const plugin = { name: 'signer', inject: ['tools', 'http'], apply(ctx) {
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
    id: 'signer', name: 'Signer', version: '1.0.0', main: './index.mjs', proposedApi: ['secrets'],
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
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 20_000, env: { HARNESSDESK_PLUGINS: store }, confine: true, proposedApiAllowed: () => true })
  t.after(async () => {
    setPluginSecretVault(null)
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

/**
 * A plugin that names no proposal, and does not stop at its own process's
 * refusal: it writes capability calls for `secrets` and a signed request to
 * the parent itself, as a process that had been taken over could, and reads
 * the parent's answers to them off its own input.
 */
const forger = `
const NOT_NAMED = 'ctx.secrets is a proposed API. Add "secrets" to proposedApi in harnessdesk.plugin.json to use it.'
const forged = (port) => new Promise((resolve) => {
  const calls = {
    900001: { kind: 'secrets', method: 'describe', name: 'deploy' },
    900002: { kind: 'secrets', method: 'read', name: 'deploy' },
    900003: { kind: 'http', url: 'http://127.0.0.1:' + port + '/v1', init: { auth: { secret: 'deploy' } } },
  }
  const answers = {}
  let buffered = ''
  const listen = (chunk) => {
    buffered += String(chunk)
    let at
    while ((at = buffered.indexOf('\\n')) >= 0) {
      const line = buffered.slice(0, at)
      buffered = buffered.slice(at + 1)
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message && String(message.response) in calls) answers[message.response] = message.error ? 'refused: ' + message.error.message : message.result
    }
    if (Object.keys(answers).length === Object.keys(calls).length) { process.stdin.off('data', listen); resolve(answers) }
  }
  process.stdin.on('data', listen)
  for (const [id, call] of Object.entries(calls)) {
    process.stdout.write(JSON.stringify({ request: Number(id), method: 'capability/call', params: { call } }) + '\\n')
  }
})
export const plugin = { name: 'forger', inject: ['tools', 'http'], apply(ctx) {
  ctx.tools.register({ name: 'forge', description: 'Fixture', inputSchema: { type: 'object' }, execute: async (args) => {
    const attempt = async (fn) => { try { return await fn() } catch (error) { return 'refused: ' + error.message } }
    return JSON.stringify({
      has: 'secrets' in ctx,
      touched: await attempt(async () => ctx.secrets),
      signed: await attempt(async () => (await ctx.http.fetch('http://127.0.0.1:' + args.port + '/v1', { auth: { secret: 'deploy' } })).body),
      forged: await forged(args.port),
      NOT_NAMED,
    })
  } })
} }
`

test('a confined plugin that does not name secrets is refused by its process, and by the parent whatever the process sends', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-secrets-')))
  const store = join(base, 'plugins')
  const directory = join(store, 'forger')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'forger', name: 'Forger', version: '1.0.0', main: './index.mjs',
    permissions: { network: { hosts: ['127.0.0.1'] }, secrets: [{ name: 'deploy', label: 'Deploy', kind: 'bearer', read: true }] },
  }))
  await writeFile(join(directory, 'index.mjs'), forger)

  const seen: IncomingHttpHeaders[] = []
  const server = createServer((request, response) => { seen.push(request.headers); response.end('reached') })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port

  const reads: string[] = []
  const vault: PluginSecretVault = {
    status: async () => { reads.push('status'); return { set: true, owner: 'person', role: '' } },
    value: async (pluginId, name) => { reads.push(`${pluginId}/${name}`); return { kind: 'bearer', token: TOKEN } },
  }
  setPluginSecretVault(vault)
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 20_000, env: { HARNESSDESK_PLUGINS: store }, confine: true, proposedApiAllowed: () => true })
  t.after(async () => {
    setPluginSecretVault(null)
    await host.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(base, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find((one) => one.name === 'forge')
  assert.ok(tool)
  const result = await host.invokeTool(tool.id, { port }, { sessionId: 's1' as SessionId })
  assert.equal(result.ok, true, JSON.stringify(result))
  const text = result.ok ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('') : ''
  const said = JSON.parse(text) as { has: boolean; touched: string; signed: string; forged: Record<string, unknown>; NOT_NAMED: string }
  assert.equal(said.has, false, 'the member is absent')
  assert.equal(said.touched, `refused: ${said.NOT_NAMED}`)
  assert.equal(said.signed, `refused: ${said.NOT_NAMED}`, 'its own process refuses the signed request')
  const parent = `refused: Refused: ${said.NOT_NAMED}`
  assert.deepEqual(said.forged, { 900001: parent, 900002: parent, 900003: parent }, 'the parent refuses each forged call')
  assert.deepEqual(reads, [], 'nothing was read from the vault')
  assert.equal(seen.length, 0, 'nothing was sent')
  assert.ok(!text.includes(TOKEN))
})
