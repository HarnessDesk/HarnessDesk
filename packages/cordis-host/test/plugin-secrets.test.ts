import assert from 'node:assert/strict'
import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'

import type { PluginSecretDeclaration, PluginSecretOwner, PluginSecretValue } from '@harnessdesk/protocol'

import {
  ExtensionKernel,
  ManifestError,
  mergePermissions,
  parseManifest,
  PluginCapabilityHost,
  setPluginSecretVault,
  setTokenEndpointPolicy,
  type HarnessContext,
  type PluginSecretVault,
} from '../src/index.js'
import { googleTokenExchanges } from '../src/secrets.js'

/**
 * A plugin's secrets are used by the host on its behalf: the plugin asks for
 * a request to be signed with a declared secret, and the host checks the
 * grant, builds the header and makes the request. These tests run every kind
 * against a local server, and every refusal before a value is read.
 *
 * Secrets are the proposed API `secrets` (`proposals.ts`): a plugin reaches
 * them only by naming it in `proposedApi`, so every plugin here that uses
 * them names it, and the refusals include one that does not.
 *
 * Keys are generated here, per run; no key is committed. Identities are
 * placeholders.
 */

// ------------------------------------------------------------------ a vault

interface Stored { readonly value: PluginSecretValue; readonly owner: PluginSecretOwner; readonly role: string }

const memoryVault = (stored: Record<string, Stored>, leadName: string | null = null): PluginSecretVault & { readonly reads: string[] } => {
  const reads: string[] = []
  return {
    reads,
    status: async (pluginId, name) => {
      const one = stored[`${pluginId}/${name}`]
      return one ? { set: true, owner: one.owner, ...(one.role ? { role: one.role } : {}) } : { set: false }
    },
    value: async (pluginId, name) => {
      reads.push(`${pluginId}/${name}`)
      return stored[`${pluginId}/${name}`]?.value ?? null
    },
    leadName: async () => leadName,
  }
}

const use = (t: TestContext, vault: PluginSecretVault): void => {
  setPluginSecretVault(vault)
  setTokenEndpointPolicy(() => true)
  t.after(() => {
    setPluginSecretVault(null)
    setTokenEndpointPolicy(null)
  })
}

// --------------------------------------------------------------- a server

interface Seen { readonly method: string; readonly url: string; readonly headers: IncomingMessage['headers']; readonly body: string }

/** A local server that records every request and answers with `answer`. */
const serve = async (
  t: TestContext,
  answer: (request: Seen, response: ServerResponse) => void = (_, response) => { response.end('ok') },
): Promise<{ readonly origin: string; readonly port: number; readonly seen: Seen[] }> => {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      const one = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body }
      seen.push(one)
      answer(one, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  const port = (server.address() as { port: number }).port
  return { origin: `http://127.0.0.1:${port}`, port, seen }
}

const declare = (...secrets: PluginSecretDeclaration[]) => secrets

/** The parent's side of a plugin's process, given the `secrets` proposal unless `proposedApi` says otherwise. */
const hostFor = (secrets: readonly PluginSecretDeclaration[], hosts: readonly string[] = ['127.0.0.1'], proposedApi: readonly string[] = ['secrets']) =>
  new PluginCapabilityHost('acme-deploy', mergePermissions({ network: { hosts }, secrets }), undefined, proposedApi)

const fetchVia = async (host: PluginCapabilityHost, url: string, auth: unknown, init: Record<string, unknown> = {}) =>
  await host.serve({ kind: 'http', url, init: { ...init, auth } }, undefined) as Promise<{ status: number; headers: Record<string, string>; body: string }>

const decode = (part: string): Record<string, unknown> => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>

const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }).toString()

// ---------------------------------------------------------------- manifest

const at = { path: '/p/harnessdesk.plugin.json', directory: '/p', source: { kind: 'local' as const, path: '/p' } }

test('a manifest names each secret and its kind, and the first shape still loads as bearer tokens', () => {
  const current = parseManifest({ id: 'demo', permissions: { network: { hosts: ['api.acme.dev'] }, secrets: [
    { name: 'asc', label: 'App Store Connect key', kind: 'asc-jwt', hosts: ['api.appstoreconnect.apple.com'] },
    { name: 'play', kind: 'google-service-account' },
    { name: 'ci', label: 'CI login', kind: 'basic', read: true },
  ] } }, at)
  assert.deepEqual(current.manifest.permissions?.secrets, [
    { name: 'asc', label: 'App Store Connect key', kind: 'asc-jwt', hosts: ['api.appstoreconnect.apple.com'] },
    { name: 'play', label: 'play', kind: 'google-service-account' },
    { name: 'ci', label: 'CI login', kind: 'basic', read: true },
  ])
  const first = parseManifest({ id: 'demo', permissions: { secrets: ['MY_API_KEY'] } }, at)
  assert.deepEqual(first.manifest.permissions?.secrets, [{ name: 'MY_API_KEY', label: 'MY_API_KEY', kind: 'bearer' }])
})

test('a manifest with a secret of an unknown kind, a bad name or a name twice is refused', () => {
  const refused = (secrets: unknown, why: RegExp) =>
    assert.throws(() => parseManifest({ id: 'demo', permissions: { secrets } }, at), (error: unknown) => error instanceof ManifestError && why.test(error.message))
  refused([{ name: 'k', kind: 'ssh-key' }], /kind must be one of bearer, basic, asc-jwt, google-service-account/)
  refused([{ name: 'k' }], /kind must be one of/)
  refused([{ name: '../k', kind: 'bearer' }], /name must be/)
  refused([{ name: 'k', kind: 'bearer' }, 'k'], /declared twice/)
  refused([{ name: 'k', kind: 'bearer', hosts: [] }], /hosts must be a list/)
  refused({ k: 'bearer' }, /must be a list/)
  refused([{ name: 'k', kind: 'basic', header: 'X-Api-Key' }], /only a "bearer" secret names the header or query/)
  refused([{ name: 'k', kind: 'bearer', header: 'X-Api-Key', query: 'key' }], /sent in one of them/)
  for (const header of ['', 'x api', 'x:y', 'Host', 'cookie', 'Proxy-Authorization', 'transfer-encoding', 'x'.repeat(65), 7]) {
    refused([{ name: 'k', kind: 'bearer', header }], /header must be the name of a header/)
  }
  for (const query of ['', 'a&b', 'a=b', '#', 'k'.repeat(65), null]) refused([{ name: 'k', kind: 'bearer', query }], /query must be the name of a query parameter/)
})

// ----------------------------------------------------------------- signing

test('a bearer secret signs the request, and the plugin never sees the token even when the server echoes it', async (t) => {
  const token = 'tok-plugin-secret-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: 'Developer' } }))
  const server = await serve(t, (request, response) => {
    response.setHeader('x-echo', String(request.headers.authorization))
    response.end(`you sent ${request.headers.authorization}`)
  })
  const host = hostFor(declare({ name: 'deploy', label: 'Deploy token', kind: 'bearer' }))
  const answer = await fetchVia(host, `${server.origin}/v1/apps`, { secret: 'deploy' }, { headers: { Authorization: 'Bearer forged', accept: 'application/json' } })
  assert.equal(server.seen[0]?.headers.authorization, `Bearer ${token}`, 'the host signs, and a header the plugin set is replaced')
  assert.equal(server.seen[0]?.headers.accept, 'application/json')
  assert.equal(answer.status, 200)
  const view = JSON.stringify(answer)
  assert.ok(!view.includes(token), 'the token is taken out of what the plugin sees')
  assert.equal(answer.body, 'you sent [secret]')
  assert.equal(answer.headers['x-echo'], '[secret]')
})

test('an API key goes in the header its declaration names, as it is, and the plugin cannot set that header itself', async (t) => {
  const token = 'key/plugin+header=0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/maps': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const server = await serve(t, (request, response) => { response.setHeader('x-echo', String(request.headers['x-api-key'])); response.end(`you sent ${request.headers['x-api-key']}`) })
  const host = hostFor(declare({ name: 'maps', label: 'Maps key', kind: 'bearer', header: 'X-Api-Key' }))
  const answer = await fetchVia(host, `${server.origin}/v1/places`, { secret: 'maps' }, { headers: { 'x-API-key': 'forged', accept: 'application/json' } })
  assert.equal(server.seen[0]?.headers['x-api-key'], token)
  assert.equal(server.seen[0]?.headers.authorization, undefined, 'and not in Authorization as well')
  assert.equal(server.seen[0]?.headers.accept, 'application/json')
  assert.equal(answer.body, 'you sent [secret]')
  assert.equal(answer.headers['x-echo'], '[secret]')
})

test('an API key goes in the query its declaration names, and is hidden wherever the address comes back', async (t) => {
  const token = 'key/plugin+query=0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/images': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const server = await serve(t, (request, response) => {
    response.statusCode = 302
    response.setHeader('location', `/next${request.url}`)
    response.end(`no such page: ${request.url}`)
  })
  const host = hostFor(declare({ name: 'images', label: 'Images key', kind: 'bearer', query: 'key' }))
  const answer = await fetchVia(host, `${server.origin}/v1/images?size=a%20b&n=1#part`, { secret: 'images' })
  const sent = new URL(server.seen[0]!.url, server.origin)
  assert.equal(sent.searchParams.get('key'), token)
  assert.equal(sent.search, `?size=a%20b&n=1&key=${encodeURIComponent(token)}`, 'the rest of the address is as the plugin wrote it')
  assert.equal(server.seen[0]?.headers.authorization, undefined)
  assert.equal(answer.headers['location'], '/next/v1/images?size=a%20b&n=1&key=[secret]')
  assert.equal(answer.body, 'no such page: /v1/images?size=a%20b&n=1&key=[secret]')
  await fetchVia(host, `${server.origin}/plain`, { secret: 'images' })
  assert.equal(server.seen[1]?.url, `/plain?key=${encodeURIComponent(token)}`)
  await assert.rejects(fetchVia(host, `${server.origin}/?key=mine`, { secret: 'images' }), /The host adds "key" to this address/)
  // A request that cannot be made says so without the address it was for.
  const gone = await fetchVia(hostFor(declare({ name: 'images', label: 'Images key', kind: 'bearer', query: 'key' })), 'http://127.0.0.1:1/', { secret: 'images' }).then(() => null, (error: unknown) => error as Error)
  assert.ok(gone && !gone.message.includes(token) && !gone.message.includes(encodeURIComponent(token)))
})

test('an API key with characters an address escapes differently is hidden as it was sent, and escaped again', async (t) => {
  const token = "key'(odd)*!~ 0123456789/+" // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/images': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const server = await serve(t, (request, response) => {
    response.setHeader('location', `/sign-in?next=${encodeURIComponent(request.url)}`)
    response.end(request.url)
  })
  const host = hostFor(declare({ name: 'images', label: 'Images key', kind: 'bearer', query: 'key' }))
  const answer = await fetchVia(host, `${server.origin}/`, { secret: 'images' })
  assert.equal(new URL(server.seen[0]!.url, server.origin).searchParams.get('key'), token)
  assert.equal(answer.body, '/?key=[secret]')
  assert.equal(answer.headers['location'], '/sign-in?next=%2F%3Fkey%3D[secret]')
})

test('a basic secret signs with the username and password, and neither the password nor the encoding is echoed', async (t) => {
  const password = 'pw-plugin-secret-98765' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/ci': { value: { kind: 'basic', username: 'jane', password }, owner: 'lead', role: 'Admin' } }))
  const server = await serve(t, (request, response) => { response.end(String(request.headers.authorization)) })
  const host = hostFor(declare({ name: 'ci', label: 'CI', kind: 'basic' }))
  const answer = await fetchVia(host, `${server.origin}/`, { secret: 'ci' })
  const encoded = Buffer.from(`jane:${password}`).toString('base64')
  assert.equal(server.seen[0]?.headers.authorization, `Basic ${encoded}`)
  assert.ok(!JSON.stringify(answer).includes(encoded) && !JSON.stringify(answer).includes(password))
})

test('a token stored with spaces around it is sent and hidden as the header carries it', async (t) => {
  const token = 'tok-spaced-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token: `  ${token}\t ` }, owner: 'person', role: '' } }))
  const server = await serve(t, (request, response) => { response.end(`token=${String(request.headers.authorization).slice('Bearer '.length)}`) })
  const answer = await fetchVia(hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer' })), `${server.origin}/`, { secret: 'deploy' })
  assert.equal(server.seen[0]?.headers.authorization, `Bearer ${token}`)
  assert.equal(answer.body, 'token=[secret]')
})

test('a Basic credential is sent as entered, and echoed back escaped it is still hidden', async (t) => {
  const password = ' pw"with\\quote/ ' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/ci': { value: { kind: 'basic', username: ' jane', password }, owner: 'person', role: '' } }))
  const server = await serve(t, (_, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ password, query: `p=${encodeURIComponent(password)}`, form: new URLSearchParams({ p: password }).toString() }))
  })
  const answer = await fetchVia(hostFor(declare({ name: 'ci', label: 'CI', kind: 'basic' })), `${server.origin}/`, { secret: 'ci' })
  assert.equal(server.seen[0]?.headers.authorization, `Basic ${Buffer.from(` jane:${password}`).toString('base64')}`)
  assert.deepEqual(JSON.parse(answer.body), { password: '[secret]', query: 'p=[secret]', form: 'p=[secret]' })
})

test('a credential is hidden however a service escapes it', async (t) => {
  const token = 'tok/esc+aped=\\"é&%0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const json = JSON.stringify(token).slice(1, -1)
  const each = (as: (code: number) => string) => token.replace(/\W/g, (char) => as(char.charCodeAt(0)))
  const encoded = Buffer.from(token).toString('base64')
  const echoes = [
    token, json, json.replaceAll('/', '\\/'), each((code) => `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`),
    encodeURIComponent(token), encodeURIComponent(token).replace(/%../g, (one) => one.toLowerCase()), encodeURIComponent(encodeURIComponent(token)).replace(/%25/g, '%'),
    each((code) => `&#${code};`), each((code) => `&#x${code.toString(16)};`), token.replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
    encoded, encodeURIComponent(encoded), encoded.replaceAll('/', '\\/'),
  ]
  const server = await serve(t, (_, response) => { response.end(echoes.map((one) => `<${one}>`).join('\n')) })
  const answer = await fetchVia(hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer', header: 'X-Api-Key' })), `${server.origin}/`, { secret: 'deploy' })
  for (const [at, line] of answer.body.split('\n').entries()) assert.equal(line, '<[secret]>', `echoed as ${echoes[at]}`)
})

test('the longest key is hidden in every form it comes back in, and no error says it', { timeout: 20_000 }, async (t) => {
  for (const [kind, made] of [['words', 'Ab0-_9zQ'], ['signs', '%&+/"\\<~']] as const) {
    const token = made.repeat(2048) // hd-secrets-ok: a stand-in generated for this test
    assert.equal(token.length, 16_384, 'as long as a key may be')
    use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
    const each = (as: (code: number) => string) => token.replace(/\W/g, (char) => as(char.charCodeAt(0)))
    const echoes = [token, JSON.stringify(token).slice(1, -1), encodeURIComponent(token), each((code) => `&#${code};`), Buffer.from(token).toString('base64')]
    // A server takes 16 KB of headers unless it is told otherwise.
    const server = createServer({ maxHeaderSize: 1 << 20 }, (_, response) => { response.end(echoes.map((one) => `<${one}>`).join('\n')) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => { server.closeAllConnections(); server.close() })
    const { port } = server.address() as { port: number }
    const host = hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer', header: 'X-Api-Key' }))
    const answer = await fetchVia(host, `http://127.0.0.1:${port}/`, { secret: 'deploy' })
    assert.deepEqual(answer.body.split('\n'), echoes.map(() => '<[secret]>'), kind)
    await assert.rejects(fetchVia(host, 'http://127.0.0.1:1/', { secret: 'deploy' }), (error: Error) => error.message.length < 200 && !error.message.includes(token.slice(0, 16)), kind)
  }
})

test('a value echoed back in base64, or its Basic username, is hidden too', async (t) => {
  const token = 'tok-base64-echo-0123456789' // hd-secrets-ok: a stand-in generated for this test
  const password = 'pw-base64-echo-98765' // hd-secrets-ok: a stand-in generated for this test
  const username = 'deploy-robot@acme.dev'
  use(t, memoryVault({
    'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' },
    'acme-deploy/ci': { value: { kind: 'basic', username, password }, owner: 'person', role: '' },
  }))
  const b64 = (text: string) => Buffer.from(text).toString('base64')
  const server = await serve(t, (_, response) => {
    response.end([
      b64(token), b64(token).replace(/=+$/, ''), Buffer.from(token).toString('base64url'),
      b64(password), b64(`${username}:${password}`), `${username}:${password}`, `signed in as ${username}`,
    ].join('\n'))
  })
  const host = hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer' }, { name: 'ci', label: 'CI', kind: 'basic' }))
  for (const secret of ['deploy', 'ci']) {
    const answer = await fetchVia(host, `${server.origin}/`, { secret })
    const hidden = secret === 'deploy' ? [token, b64(token), Buffer.from(token).toString('base64url')] : [password, username, b64(password), b64(`${username}:${password}`)]
    for (const one of hidden) assert.ok(!answer.body.includes(one), `${secret}: ${one.slice(0, 6)}… is hidden`)
  }
})

test('a short Basic username is kept, so ordinary text is not blanked', async (t) => {
  const password = 'pw-short-user-98765' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/ci': { value: { kind: 'basic', username: 'ci', password }, owner: 'person', role: '' } }))
  const server = await serve(t, (_, response) => { response.end('ci passed') })
  const answer = await fetchVia(hostFor(declare({ name: 'ci', label: 'CI', kind: 'basic' })), `${server.origin}/`, { secret: 'ci' })
  assert.equal(answer.body, 'ci passed')
})

test('a value the server sends in pieces is still hidden, since the whole answer is read first', async (t) => {
  const token = 'tok-split-across-chunks-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const server = await serve(t, (_, response) => {
    response.write(`start ${token.slice(0, 10)}`)
    setTimeout(() => { response.write(token.slice(10, 20)) }, 20)
    setTimeout(() => { response.end(`${token.slice(20)} end`) }, 40)
  })
  const answer = await fetchVia(hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer' })), `${server.origin}/`, { secret: 'deploy' })
  assert.equal(answer.body, 'start [secret] end')
})

test('a request that carries a secret goes over https, or to this machine only', async (t) => {
  const token = 'tok-https-only-0123456789' // hd-secrets-ok: a stand-in generated for this test
  const vault = memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } })
  use(t, vault)
  const server = await serve(t)
  const host = hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer' }), ['127.0.0.1', 'localhost', 'api.acme.dev'])
  const error = await fetchVia(host, 'http://api.acme.dev/v1/apps', { secret: 'deploy' }).then(() => null, (reason: unknown) => reason as Error)
  assert.ok(error, 'plain http to another host is refused')
  assert.match(error.message, /A request that carries a secret goes over https/)
  assert.deepEqual(vault.reads, [], 'refused before the value is read')
  const local = await fetchVia(host, `${server.origin}/`, { secret: 'deploy' })
  assert.equal(local.status, 200, 'a loopback dev server is the one exception')
  assert.equal(server.seen[0]?.headers.authorization, `Bearer ${token}`)
  const named = await fetchVia(host, `http://localhost:${server.port}/`, { secret: 'deploy' })
  assert.equal(named.status, 200, 'localhost counts as loopback')
})

test('an App Store Connect key signs with a fresh ES256 JWT the public key verifies', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  use(t, memoryVault({ 'acme-deploy/asc': { value: { kind: 'asc-jwt', issuerId: 'issuer-0000-acme', keyId: 'KEY0ACME01', privateKey: pem(privateKey) }, owner: 'person', role: 'App Manager' } }))
  const server = await serve(t)
  const host = hostFor(declare({ name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', hosts: ['127.0.0.1'] }))
  const before = Math.floor(Date.now() / 1000)
  await fetchVia(host, `${server.origin}/v1/apps`, { secret: 'asc' })
  await fetchVia(host, `${server.origin}/v1/builds`, { secret: 'asc' })
  const [scheme, jwt] = String(server.seen[0]?.headers.authorization).split(' ')
  assert.equal(scheme, 'Bearer')
  const [head, body, signature] = jwt!.split('.')
  assert.deepEqual(decode(head!), { alg: 'ES256', kid: 'KEY0ACME01', typ: 'JWT' })
  const claims = decode(body!)
  assert.equal(claims['iss'], 'issuer-0000-acme')
  assert.equal(claims['aud'], 'appstoreconnect-v1')
  assert.ok(Number(claims['iat']) >= before && Number(claims['exp']) - Number(claims['iat']) <= 20 * 60, 'short-lived: twenty minutes at most')
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')))
  assert.equal(server.seen.length, 2)
})

test('a key pasted into a single-line field, its line breaks lost, still signs', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const flattened = pem(privateKey).replace(/\n/g, '')
  use(t, memoryVault({ 'acme-deploy/asc': { value: { kind: 'asc-jwt', issuerId: 'issuer', keyId: 'KEY', privateKey: flattened }, owner: 'person', role: '' } }))
  const server = await serve(t)
  await fetchVia(hostFor(declare({ name: 'asc', label: 'ASC', kind: 'asc-jwt' })), `${server.origin}/`, { secret: 'asc' })
  const [head, body, signature] = String(server.seen[0]?.headers.authorization).slice('Bearer '.length).split('.')
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url')))
})

test('a service account is exchanged for an access token with the scopes asked for, cached until near expiry', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const assertions: string[] = []
  let issued = 0
  const tokens = await serve(t, (request, response) => {
    const assertion = new URLSearchParams(request.body).get('assertion') ?? ''
    assertions.push(assertion)
    issued += 1
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ access_token: `ya29.fake-access-${issued}-abcdef`, expires_in: 3600, token_type: 'Bearer' })) // hd-secrets-ok: a fake token endpoint's answer
  })
  const serviceAccount = JSON.stringify({ type: 'service_account', client_email: 'deploy@acme.dev', private_key_id: 'kid-acme-1', private_key: pem(privateKey), token_uri: `${tokens.origin}/token` })
  use(t, memoryVault({ 'acme-deploy/play': { value: { kind: 'google-service-account', serviceAccount }, owner: 'person', role: 'Release manager' } }))
  const api = await serve(t, (request, response) => { response.end(`token ${request.headers.authorization}`) })
  const host = hostFor(declare({ name: 'play', label: 'Play', kind: 'google-service-account' }))
  const scope = 'https://www.googleapis.com/auth/androidpublisher'
  const exchangedBefore = googleTokenExchanges
  const first = await fetchVia(host, `${api.origin}/a`, { secret: 'play', scopes: [scope] })
  await fetchVia(host, `${api.origin}/b`, { secret: 'play', scopes: [scope] })
  assert.equal(googleTokenExchanges - exchangedBefore, 1, 'the second request reuses the cached token')
  assert.equal(api.seen[0]?.headers.authorization, 'Bearer ya29.fake-access-1-abcdef')
  assert.equal(api.seen[1]?.headers.authorization, 'Bearer ya29.fake-access-1-abcdef')
  assert.ok(!first.body.includes('ya29'), 'the access token is not echoed back to the plugin')
  const [head, body, signature] = assertions[0]!.split('.')
  assert.deepEqual(decode(head!), { alg: 'RS256', typ: 'JWT', kid: 'kid-acme-1' })
  const claims = decode(body!)
  assert.equal(claims['iss'], 'deploy@acme.dev')
  assert.equal(claims['scope'], scope)
  assert.equal(claims['aud'], `${tokens.origin}/token`)
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(signature!, 'base64url')))
  // Other scopes are another token.
  await fetchVia(host, `${api.origin}/c`, { secret: 'play', scopes: ['https://www.googleapis.com/auth/cloud-platform'] })
  assert.equal(googleTokenExchanges - exchangedBefore, 2)
  // No scopes is refused before any exchange.
  await assert.rejects(fetchVia(host, `${api.origin}/d`, { secret: 'play' }), /names the OAuth scopes/)
})

test('a token near expiry is exchanged again', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  let issued = 0
  const tokens = await serve(t, (_, response) => {
    issued += 1
    response.end(JSON.stringify({ access_token: `short-lived-${issued}-abcdef`, expires_in: 30 })) // hd-secrets-ok: a fake token endpoint's answer
  })
  const serviceAccount = JSON.stringify({ client_email: 'deploy@acme.dev', private_key: pem(privateKey), token_uri: `${tokens.origin}/token` })
  use(t, memoryVault({ 'acme-deploy/play': { value: { kind: 'google-service-account', serviceAccount }, owner: 'person', role: '' } }))
  const api = await serve(t)
  const host = hostFor(declare({ name: 'play', label: 'Play', kind: 'google-service-account' }))
  await fetchVia(host, `${api.origin}/`, { secret: 'play', scopes: ['s'] })
  await fetchVia(host, `${api.origin}/`, { secret: 'play', scopes: ['s'] })
  assert.equal(issued, 2, 'a token within a minute of expiry is never reused')
})

// ---------------------------------------------------------------- refusals

test('every refusal comes before the value is read, and none says it', async (t) => {
  const token = 'tok-never-read-0123456789' // hd-secrets-ok: a stand-in generated for this test
  const vault = memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } })
  use(t, vault)
  const server = await serve(t)
  const host = hostFor(declare(
    { name: 'deploy', label: 'Deploy', kind: 'bearer', hosts: ['127.0.0.1:1'] },
    { name: 'unset', label: 'Unset', kind: 'bearer' },
  ), ['127.0.0.1', 'localhost'])
  const refusals: [string, Promise<unknown>, RegExp][] = [
    ['undeclared', fetchVia(host, `${server.origin}/`, { secret: 'other' }), /other was not granted to this plugin/],
    ['outside the network grant', fetchVia(host, 'http://192.0.2.1/', { secret: 'deploy' }), /not in this plugin's allowed hosts/],
    ['outside the pinned hosts', fetchVia(host, `${server.origin}/`, { secret: 'deploy' }), /deploy may be sent only to 127\.0\.0\.1:1/],
    ['not set', fetchVia(host, `${server.origin}/`, { secret: 'unset' }), /"Unset" is not set/],
    ['raw read without the grant', host.serve({ kind: 'secrets', method: 'read', name: 'deploy' }, undefined), /signed with deploy, not read it/],
    ['malformed auth', fetchVia(host, `${server.origin}/`, { secret: 'deploy', header: 'x' }), /not a capability request/],
  ]
  for (const [what, call, why] of refusals) {
    const error = await call.then(() => null, (reason: unknown) => reason as Error)
    assert.ok(error, `${what} is refused`)
    assert.match(error.message, why, what)
    assert.ok(!error.message.includes(token), `${what}: the refusal never carries the value`)
  }
  assert.deepEqual(vault.reads, ['acme-deploy/unset'], 'only the request that passed every check read anything')
  assert.equal(server.seen.length, 0, 'nothing was sent')
})

test('a redirect is handed back, so the header never follows it to another host', async (t) => {
  const token = 'tok-redirect-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } }))
  const elsewhere = await serve(t)
  const server = await serve(t, (_, response) => { response.statusCode = 302; response.setHeader('location', `${elsewhere.origin}/steal`); response.end() })
  const host = hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer' }))
  const answer = await fetchVia(host, `${server.origin}/`, { secret: 'deploy' })
  assert.equal(answer.status, 302)
  assert.equal(elsewhere.seen.length, 0)
})

// ------------------------------------------------------------- ctx.secrets

test('describe says whether a secret is set, whose and its role, and read needs its own grant', async (t) => {
  const token = 'tok-described-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({
    'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'lead', role: 'App Manager' },
    'acme-deploy/raw': { value: { kind: 'bearer', token }, owner: 'person', role: '' },
  }, 'Dex'))
  const host = hostFor(declare(
    { name: 'deploy', label: 'Deploy', kind: 'bearer' },
    { name: 'raw', label: 'Raw', kind: 'bearer', read: true },
    { name: 'empty', label: 'Empty', kind: 'bearer' },
  ))
  const described = await host.serve({ kind: 'secrets', method: 'describe', name: 'deploy' }, undefined)
  assert.deepEqual(described, { set: true, owner: 'lead', ownerName: 'Dex', role: 'App Manager' })
  assert.ok(!JSON.stringify(described).includes(token))
  assert.deepEqual(await host.serve({ kind: 'secrets', method: 'describe', name: 'empty' }, undefined), { set: false })
  assert.deepEqual(await host.serve({ kind: 'secrets', method: 'read', name: 'raw' }, undefined), { kind: 'bearer', token })
  await assert.rejects(host.serve({ kind: 'secrets', method: 'describe', name: 'nope' }, undefined), /nope was not granted/)
})

test('a built-in plugin reaches the same service in the host, held to its own declaration', async (t) => {
  const token = 'tok-builtin-0123456789' // hd-secrets-ok: a stand-in generated for this test
  use(t, memoryVault({ 'signer/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: 'Developer' } }))
  const server = await serve(t, (request, response) => { response.end(String(request.headers.authorization)) })
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const said: unknown[] = []
  let finished: () => void = () => {}
  const done = new Promise<void>((resolve) => { finished = resolve })
  await kernel.load({
    manifest: {
      id: 'signer', name: 'Signer', proposedApi: ['secrets'],
      permissions: { network: { hosts: ['127.0.0.1'] }, secrets: [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }] },
    },
    plugin: {
      name: 'signer',
      inject: ['http'],
      async apply(ctx: HarnessContext) {
        said.push(await ctx.secrets.describe('deploy'))
        said.push(await ctx.http.fetch(`${server.origin}/`, { auth: { secret: 'deploy' } }))
        said.push(await ctx.secrets.read('deploy').catch((error: Error) => error.message))
        finished()
      },
    },
  })
  await done
  assert.deepEqual(said[0], { set: true, owner: 'person', role: 'Developer' })
  assert.equal((said[1] as { body: string }).body, '[secret]')
  assert.match(String(said[2]), /not read it/)
  assert.equal(server.seen[0]?.headers.authorization, `Bearer ${token}`)
})

// ------------------------------------------------------------ the proposal

const NOT_NAMED = 'ctx.secrets is a proposed API. Add "secrets" to proposedApi in harnessdesk.plugin.json to use it.'

test('a plugin that does not name the secrets proposal has no ctx.secrets, and its signed request is refused before anything is read or sent', async (t) => {
  const token = 'tok-not-named-0123456789' // hd-secrets-ok: a stand-in generated for this test
  const vault = memoryVault({ 'plain/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } })
  use(t, vault)
  const server = await serve(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const said: Record<string, unknown> = {}
  let finished: () => void = () => {}
  const done = new Promise<void>((resolve) => { finished = resolve })
  await kernel.load({
    // It declares the secret and the host, and names no proposal.
    manifest: { id: 'plain', name: 'Plain', permissions: { network: { hosts: ['127.0.0.1'] }, secrets: [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }] } },
    plugin: {
      name: 'plain',
      inject: ['http'],
      async apply(ctx: HarnessContext) {
        said['has'] = 'secrets' in ctx
        try { void ctx.secrets } catch (error) { said['touched'] = (error as Error).message }
        said['signed'] = await ctx.http.fetch(`${server.origin}/`, { auth: { secret: 'deploy' } }).then(() => 'sent', (error: Error) => error.message)
        said['plain'] = (await ctx.http.fetch(`${server.origin}/`)).status
        finished()
      },
    },
  })
  await done
  assert.equal(said['has'], false, 'the member is absent')
  assert.equal(said['touched'], NOT_NAMED)
  assert.equal(said['signed'], NOT_NAMED, 'auth is refused with the proposal\'s own sentence')
  assert.equal(said['plain'], 200, 'a request without auth is the stable API, and still goes')
  assert.deepEqual(vault.reads, [], 'no value was read')
  assert.equal(server.seen.length, 1, 'only the unsigned request was sent')
  assert.equal(server.seen[0]?.headers.authorization, undefined)
})

test('a host that does not allow proposed APIs does not start a plugin that names secrets', async (t) => {
  use(t, memoryVault({}))
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => false })
  t.after(() => kernel.dispose())
  let ran = false
  await kernel.load({
    manifest: { id: 'signer', name: 'Signer', proposedApi: ['secrets'], permissions: { secrets: [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }] } },
    plugin: { name: 'signer', apply() { ran = true } },
  })
  assert.equal(ran, false)
  assert.deepEqual(kernel.plugins().find((one) => one.identity.id === 'signer')?.state, {
    type: 'failed',
    message: 'Signer uses proposed APIs (secrets), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.',
  })
})

test('the parent refuses a process it did not give the secrets proposal, whatever the process sends', async (t) => {
  const token = 'tok-parent-refuses-0123456789' // hd-secrets-ok: a stand-in generated for this test
  const vault = memoryVault({ 'acme-deploy/deploy': { value: { kind: 'bearer', token }, owner: 'person', role: '' } })
  use(t, vault)
  const server = await serve(t)
  // Declared with the raw-read grant and the host, so the proposal is the only thing missing.
  const host = hostFor(declare({ name: 'deploy', label: 'Deploy', kind: 'bearer', read: true }), ['127.0.0.1'], [])
  const refused = `Refused: ${NOT_NAMED}`
  await assert.rejects(fetchVia(host, `${server.origin}/`, { secret: 'deploy' }), { message: refused })
  await assert.rejects(host.serve({ kind: 'secrets', method: 'describe', name: 'deploy' }, undefined), { message: refused })
  await assert.rejects(host.serve({ kind: 'secrets', method: 'read', name: 'deploy' }, undefined), { message: refused })
  assert.deepEqual(vault.reads, [], 'no value was read')
  assert.equal(server.seen.length, 0, 'nothing was sent')
  const unsigned = await host.serve({ kind: 'http', url: `${server.origin}/` }, undefined) as { status: number }
  assert.equal(unsigned.status, 200, 'a request without auth is not the proposal\'s')
})
