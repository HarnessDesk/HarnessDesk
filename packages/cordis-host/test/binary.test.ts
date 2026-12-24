import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'

import type { PluginSecretDeclaration } from '@harnessdesk/protocol'

import { BINARY_BYTES_LIMIT, ExtensionKernel, mergePermissions, PluginCapabilityHost, setPluginSecretVault, type BinaryResponse, type HarnessContext } from '../src/index.js'

/**
 * `ctx.binary`: a request whose body and answer are bytes. The rules are
 * `ctx.http`'s own — the network grant at every hop, signing, the time limit —
 * with a limit on what either end may carry, and a job's Stop reaches a
 * request of either kind that is still waiting.
 */

const BYTES = Buffer.from([0, 255, 128, 10, 13, 200, 34, 92])

interface Seen { readonly method: string; readonly url: string; readonly headers: IncomingMessage['headers']; readonly body: Buffer }

const serve = async (t: TestContext, answer: (request: Seen, response: ServerResponse) => void) => {
  const seen: Seen[] = []
  const closed: Promise<void>[] = []
  const server = createServer((request, response) => {
    closed.push(new Promise((resolve) => response.once('close', resolve)))
    const parts: Buffer[] = []
    request.on('data', (chunk: Buffer) => parts.push(chunk))
    request.on('end', () => {
      const one = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(parts) }
      seen.push(one)
      answer(one, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen, closed }
}

const hostFor = (proposedApi: readonly string[] = ['binary'], secrets: readonly PluginSecretDeclaration[] = [], hosts: readonly string[] = ['127.0.0.1']) =>
  new PluginCapabilityHost('p', mergePermissions({ network: { hosts }, secrets }), undefined, proposedApi)

const send = async (host: PluginCapabilityHost, url: string, init?: Record<string, unknown>, job?: AbortSignal): Promise<{ status: number; headers: Record<string, string>; bytes: Buffer }> => {
  const answer = await host.serve({ kind: 'binary', url, ...(init ? { init } : {}) }, undefined, job) as { status: number; headers: Record<string, string>; bytes: string }
  return { ...answer, bytes: Buffer.from(answer.bytes, 'base64') }
}

const useToken = (t: TestContext, token: string): void => {
  setPluginSecretVault({
    status: async () => ({ set: true, owner: 'person' }),
    value: async () => ({ kind: 'bearer', token }),
  })
  t.after(() => setPluginSecretVault(null))
}

test('bytes go out and come back as they are', async (t) => {
  const server = await serve(t, (request, response) => { response.setHeader('content-type', 'image/png'); response.end(Buffer.from(request.body).reverse()) })
  const answer = await send(hostFor(), `${server.origin}/v1/images`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: BYTES.toString('base64'), encoding: 'base64',
  })
  assert.deepEqual(server.seen[0]?.body, BYTES)
  assert.equal(server.seen[0]?.headers['content-type'], 'application/octet-stream')
  assert.equal(answer.status, 200)
  assert.equal(answer.headers['content-type'], 'image/png')
  assert.deepEqual(answer.bytes, Buffer.from(BYTES).reverse())
  // Text is text: what looks like base64 is sent as it was written.
  await send(hostFor(), `${server.origin}/`, { method: 'POST', body: 'AAEC' })
  assert.equal(server.seen[1]?.body.toString(), 'AAEC')
})

test('an answer past the limit is refused and its connection closed, whether or not it said its length', async (t) => {
  const server = await serve(t, (request, response) => {
    if (request.url === '/said') {
      response.setHeader('content-length', '1000')
      response.write(Buffer.alloc(10))
      return
    }
    if (request.url === '/exact') { response.end(Buffer.alloc(100)); return }
    // Never ends by itself.
    const more = setInterval(() => response.write(Buffer.alloc(50)), 1)
    response.once('close', () => clearInterval(more))
  })
  const plugin = hostFor()
  await assert.rejects(send(plugin, `${server.origin}/said`, { maxBytes: 100 }), /longer than 100 bytes/)
  await assert.rejects(send(plugin, `${server.origin}/unsaid`, { maxBytes: 100 }), /longer than 100 bytes/)
  await Promise.all(server.closed)
  assert.equal((await send(plugin, `${server.origin}/exact`, { maxBytes: 100 })).bytes.length, 100)
  await assert.rejects(send(plugin, `${server.origin}/exact`, { maxBytes: BINARY_BYTES_LIMIT + 1 }), /at most 64 MB/)
})

test('a HEAD is told how long the file is, and is not refused for it', async (t) => {
  const server = await serve(t, (_, response) => { response.setHeader('content-length', '5000'); response.end() })
  const answer = await send(hostFor(), server.origin, { method: 'HEAD', maxBytes: 100 })
  assert.deepEqual([answer.status, answer.headers['content-length'], answer.bytes.length], [200, '5000', 0])
})

test('one request sends at most 64 MB, and is measured before it is decoded', async (t) => {
  const server = await serve(t, (_, response) => { response.end() })
  const decoded = t.mock.method(Buffer, 'from')
  await assert.rejects(send(hostFor(), server.origin, { method: 'POST', body: 'A'.repeat(Math.ceil((BINARY_BYTES_LIMIT + 3) / 3) * 4), encoding: 'base64' }), /at most 64 MB/)
  assert.ok(decoded.mock.calls.every((call) => String(call.arguments[0]).length < 1000), 'nothing that long was decoded')
  decoded.mock.restore()
  assert.equal(server.seen.length, 0)
})

test('it is refused without the proposal, without the host, and signed without the secrets proposal', async (t) => {
  useToken(t, 'tok-binary-refusals-0123456789') // hd-secrets-ok: a stand-in generated for this test
  const elsewhere = await serve(t, (_, response) => { response.end('no') })
  const server = await serve(t, (_, response) => { response.statusCode = 302; response.setHeader('location', elsewhere.origin.replace('127.0.0.1', 'localhost')); response.end() })
  const deploy = [{ name: 'deploy', label: 'Deploy', kind: 'bearer' as const }]
  await assert.rejects(send(hostFor([]), server.origin), /ctx\.binary is a proposed API/)
  await assert.rejects(send(hostFor(['binary'], [], ['api.acme.dev']), server.origin), /not in this plugin's allowed hosts/)
  await assert.rejects(send(hostFor(['binary'], deploy), server.origin, { auth: { secret: 'deploy' } }), /ctx\.secrets is a proposed API/)
  await assert.rejects(send(hostFor(['secrets'], deploy), server.origin, { auth: { secret: 'deploy' } }), /ctx\.binary is a proposed API/)
  assert.equal(server.seen.length, 0, 'nothing was sent')
  await assert.rejects(send(hostFor(), server.origin), /localhost:\d+ is not in this plugin's allowed hosts/, 'a redirect is held to the grant too')
  assert.equal(elsewhere.seen.length, 0)
})

test('a signed request’s credential is taken out of the bytes that come back, and every other byte is kept', async (t) => {
  const token = 'tok-binary-echo-0123456789' // hd-secrets-ok: a stand-in generated for this test
  useToken(t, token)
  const server = await serve(t, (request, response) => {
    response.setHeader('x-echo', String(request.headers.authorization))
    response.end(Buffer.concat([BYTES, Buffer.from(token), BYTES]))
  })
  const host = hostFor(['binary', 'secrets'], [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }])
  const answer = await send(host, server.origin, { auth: { secret: 'deploy' } })
  assert.equal(server.seen[0]?.headers.authorization, `Bearer ${token}`)
  assert.deepEqual(answer.bytes, Buffer.concat([BYTES, Buffer.from('[secret]'), BYTES]))
  assert.equal(answer.headers['x-echo'], '[secret]')
})

test('a signed answer is searched in the clear, and refused when it cannot be', async (t) => {
  const token = 'tok-binary-packed-0123456789' // hd-secrets-ok: a stand-in generated for this test
  useToken(t, token)
  const words = Buffer.from(`you sent ${token} `.repeat(200))
  const server = await serve(t, (request, response) => {
    const encoding = request.url!.slice(1)
    if (encoding === 'packed') {
      // As `TE: gzip` asks for: the answer is packed for the trip, and its content says nothing of it.
      const packed = gzipSync(words)
      response.socket!.end(Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\ntransfer-encoding: gzip, chunked\r\nconnection: close\r\n\r\n${packed.length.toString(16)}\r\n`), packed, Buffer.from('\r\n0\r\n\r\n')]))
      return
    }
    if (encoding) response.setHeader('content-encoding', encoding)
    response.end(encoding === 'gzip' ? gzipSync(words) : encoding === 'br' ? brotliCompressSync(words) : words)
  })
  const host = hostFor(['binary', 'secrets'], [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }])
  const signed = { auth: { secret: 'deploy' }, headers: { 'Accept-Encoding': 'zstd', TE: 'gzip' } }
  for (const path of ['', 'gzip', 'br', 'identity']) {
    const answer = await send(host, `${server.origin}/${path}`, signed)
    assert.equal(answer.bytes.toString(), 'you sent [secret] '.repeat(200), path)
  }
  assert.ok(server.seen.every((one) => !String(one.headers['accept-encoding']).includes('zstd') && one.headers.te === undefined), 'what the plugin asked for is not passed on')
  // What no runtime undoes reaches the host as it was sent, whatever it was asked for.
  for (const path of ['zstd', 'compress', 'gzip,%20aes', 'packed']) {
    await assert.rejects(send(host, `${server.origin}/${path}`, signed), /cannot be read here, so it was not passed on/, path)
    await assert.rejects(host.serve({ kind: 'http', url: `${server.origin}/${path}`, init: signed }, undefined), /cannot be read here/, path)
  }
  // The limit is on what the plugin gets, not on what crossed the network; an unsigned answer has nothing to hide.
  await assert.rejects(send(host, `${server.origin}/gzip`, { maxBytes: words.length - 1 }), /longer than/)
  assert.equal((await send(host, `${server.origin}/compress`)).bytes.length, words.length)
})

test('a signed request for a part of the answer is refused before anything is sent, and an unsigned one is sent as asked', async (t) => {
  const token = 'tok-binary-part-0123456789' // hd-secrets-ok: a stand-in generated for this test
  useToken(t, token)
  const words = `you sent ${token}`
  const server = await serve(t, (request, response) => {
    const from = Number(/^bytes=(\d+)-$/.exec(String(request.headers.range))?.[1] ?? 0)
    response.statusCode = from ? 206 : 200
    response.end(words.slice(from))
  })
  const host = hostFor(['binary', 'secrets'], [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }])
  // Asked for from the middle of the credential, what comes back would not read as one.
  const from = `bytes=${words.length - 8}-`
  for (const name of ['Range', 'range', 'RANGE']) {
    const signed = { auth: { secret: 'deploy' }, headers: { [name]: from } }
    await assert.rejects(send(host, server.origin, signed), /A signed request is for the whole answer.*Range header/, name)
    await assert.rejects(host.serve({ kind: 'http', url: server.origin, init: signed }, undefined), /A signed request is for the whole answer.*Range header/, name)
  }
  assert.equal(server.seen.length, 0, 'nothing was sent')
  assert.equal((await send(host, server.origin, { headers: { Range: 'bytes=4-' } })).bytes.toString(), words.slice(4))
})

test('a job that was stopped can still send the request that cancels its work elsewhere', async (t) => {
  const server = await serve(t, (_, response) => { response.end('cancelled') })
  const job = new AbortController()
  job.abort()
  assert.equal((await send(hostFor(), `${server.origin}/renders/1`, { method: 'DELETE' }, job.signal)).bytes.toString(), 'cancelled')
  assert.equal(server.seen[0]?.method, 'DELETE')
})

test('a job stopped while its key is being read sends nothing', async (t) => {
  let give: () => void = () => undefined
  let asked: () => void = () => undefined
  const reading = new Promise<void>((resolve) => { asked = resolve })
  setPluginSecretVault({
    status: async () => ({ set: true, owner: 'person' }),
    value: () => new Promise((resolve) => { give = () => resolve({ kind: 'bearer', token: 'tok-binary-slow-0123456789' }); asked() }), // hd-secrets-ok: a stand-in generated for this test
  })
  t.after(() => setPluginSecretVault(null))
  const server = await serve(t, (_, response) => { response.end('published') })
  const host = hostFor(['binary', 'secrets'], [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }])
  const job = new AbortController()
  const call = assert.rejects(send(host, server.origin, { method: 'POST', body: 'AAEC', encoding: 'base64', auth: { secret: 'deploy' } }, job.signal), /abort/i)
  await reading
  job.abort()
  give()
  await call
  assert.equal(server.seen.length, 0)
})

test('a request that is not one is refused as malformed', async () => {
  for (const init of [
    { body: 'not base64!', encoding: 'base64' }, { encoding: 'base64' }, { body: 'AAEC', encoding: 'hex' },
    { maxBytes: -1 }, { maxBytes: 1.5 }, { maxBytes: '10' }, { headers: { a: 1 } },
  ]) await assert.rejects(send(hostFor(), 'http://127.0.0.1:1/', init), /not a capability request/, JSON.stringify(init))
})

test('a job’s Stop ends a request that is waiting for its answer, or for the rest of it', { timeout: 20_000 }, async (t) => {
  useToken(t, 'tok-binary-stop-0123456789') // hd-secrets-ok: a stand-in generated for this test
  let arrived: () => void = () => undefined
  const server = await serve(t, (request, response) => {
    if (request.url === '/half') response.write('the first of it')
    arrived()
  })
  const host = hostFor(['binary', 'secrets'], [{ name: 'deploy', label: 'Deploy', kind: 'bearer' }])
  for (const kind of ['http', 'binary']) for (const path of ['/none', '/half']) for (const auth of [undefined, { secret: 'deploy' }]) {
    const here = new Promise<void>((resolve) => { arrived = resolve })
    const job = new AbortController()
    const call = assert.rejects(host.serve({ kind, url: `${server.origin}${path}`, init: { timeoutMs: 60_000, ...(auth ? { auth } : {}) } }, undefined, job.signal), /abort/i)
    await here
    job.abort()
    await call
    await server.closed.at(-1)
  }
  assert.equal(server.seen.length, 8)
})

test('a built-in sends and reads bytes through ctx, held to its own manifest', async (t) => {
  const server = await serve(t, (request, response) => { response.end(request.body) })
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const load = async (id: string, proposedApi: readonly string[], run: (ctx: HarnessContext) => Promise<void>): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      void kernel.load({
        manifest: { id, name: id, proposedApi: [...proposedApi], permissions: { network: { hosts: ['127.0.0.1'] } } },
        plugin: { name: id, apply: (ctx: HarnessContext) => { run(ctx).then(resolve, reject) } },
      })
    })
  }
  let answer: BinaryResponse | undefined
  let wrong: unknown
  await load('bytes', ['binary'], async (ctx) => {
    answer = await ctx.binary.fetch(server.origin, { method: 'POST', body: new Uint8Array(BYTES) })
    wrong = await ctx.binary.fetch(server.origin, { method: 'POST', body: [1, 2] as never }).catch((error: Error) => error.message)
  })
  assert.ok(answer?.bytes instanceof Uint8Array)
  assert.deepEqual(Buffer.from(answer.bytes), BYTES)
  assert.match(String(wrong), /A body is a Uint8Array or text/)
  let touched = ''
  await load('plain', [], async (ctx) => { try { void ctx.binary } catch (error) { touched = (error as Error).message } })
  assert.match(touched, /ctx\.binary is a proposed API/)
})
