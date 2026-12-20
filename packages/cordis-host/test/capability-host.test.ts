import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { MAX_PLUGIN_REDIRECTS } from '../src/capabilities.js'
import { mergePermissions, PluginCapabilityHost } from '../src/index.js'

/**
 * The host serves a confined plugin's `ctx.http` and `ctx.android`
 * (docs/plugin-isolation.md, layer 4). The signal it is handed is the plugin
 * process's lifetime: when the plugin stops, work it started in the host
 * stops with it, rather than finishing for a plugin that is gone.
 */

const within = async <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`still running after ${ms}ms`)), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

test('an HTTP request the host makes for a plugin ends when the plugin stops', async (t) => {
  let closed = false
  let arrived: () => void = () => {}
  const reached = new Promise<void>((resolve) => { arrived = resolve })
  // Answers nothing: the request would run to its 20 s timeout.
  const server = createServer((request: IncomingMessage) => {
    request.socket.on('close', () => { closed = true })
    arrived()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  const port = (server.address() as { port: number }).port

  const stopped = new AbortController()
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: ['127.0.0.1'] } }), () => ({ signal: stopped.signal }))
  const call = host.serve({ kind: 'http', url: `http://127.0.0.1:${port}/`, init: { method: 'POST', body: 'x', timeoutMs: 20_000 } }, undefined)
  await reached
  stopped.abort()
  await within(2_000, assert.rejects(call))
  await within(2_000, (async () => { while (!closed) await new Promise((resolve) => setTimeout(resolve, 20)) })())
})

test('an Android command the host runs for a plugin ends when the plugin stops', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-adb-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  // An adb that would take a minute to list the devices.
  const adb = join(directory, 'adb')
  await writeFile(adb, '#!/bin/sh\nexec sleep 60\n')
  await chmod(adb, 0o755)
  const previous = process.env['HARNESSDESK_ADB']
  process.env['HARNESSDESK_ADB'] = adb
  t.after(() => {
    if (previous === undefined) delete process.env['HARNESSDESK_ADB']
    else process.env['HARNESSDESK_ADB'] = previous
  })

  const stopped = new AbortController()
  const host = new PluginCapabilityHost('p', mergePermissions({ android: true }), () => ({ signal: stopped.signal }))
  const call = host.serve({ kind: 'android', method: 'devices', args: [] }, { enterCheckout: false })
  await new Promise((resolve) => setTimeout(resolve, 200))
  stopped.abort()
  await within(2_000, assert.rejects(call))
})

// ------------------------------------------------------------ redirects

interface Hit { readonly method: string; readonly url: string; readonly headers: IncomingMessage['headers']; readonly body: string }

/** A local server that records each request and answers with `answer`. */
const listen = async (
  t: TestContext,
  answer: (hit: Hit, response: ServerResponse) => void,
): Promise<{ readonly origin: string; readonly port: number; readonly hits: Hit[] }> => {
  const hits: Hit[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      const hit = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body }
      hits.push(hit)
      answer(hit, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  const port = (server.address() as { port: number }).port
  return { origin: `http://127.0.0.1:${port}`, port, hits }
}

const redirect = (response: ServerResponse, status: number, location: string): void => {
  response.statusCode = status
  response.setHeader('location', location)
  response.end()
}

type Answer = { status: number; headers: Record<string, string>; body: string }

test('a redirect within the network grant is followed, and a 303 after a POST becomes a GET', async (t) => {
  const server = await listen(t, (hit, response) => {
    if (hit.url === '/start') redirect(response, 302, '/middle')
    else if (hit.url === '/middle') redirect(response, 303, '/end')
    else response.end(`arrived by ${hit.method}`)
  })
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: ['127.0.0.1'] } }))
  const answer = await host.serve({ kind: 'http', url: `${server.origin}/start`, init: { method: 'POST', body: 'x' } }, undefined) as Answer
  assert.equal(answer.status, 200)
  assert.equal(answer.body, 'arrived by GET')
  assert.deepEqual(server.hits.map((hit) => hit.url), ['/start', '/middle', '/end'])
})

test('a redirect to a host outside the network grant is refused before it is requested', async (t) => {
  const elsewhere = await listen(t, (_, response) => { response.end('should not be reached') })
  const server = await listen(t, (_, response) => { redirect(response, 302, `${elsewhere.origin}/`) })
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: [`127.0.0.1:${server.port}`] } }))
  await assert.rejects(
    host.serve({ kind: 'http', url: `${server.origin}/` }, undefined),
    new RegExp(`127\\.0\\.0\\.1:${elsewhere.port} is not in this plugin's allowed hosts`),
  )
  assert.equal(server.hits.length, 1)
  assert.equal(elsewhere.hits.length, 0, 'the host outside the grant is never contacted')
})

test('a request that keeps redirecting is stopped after the limit', async (t) => {
  const server = await listen(t, (hit, response) => { redirect(response, 307, `/again${server.hits.length}`) })
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: ['127.0.0.1'] } }))
  await assert.rejects(host.serve({ kind: 'http', url: `${server.origin}/` }, undefined), new RegExp(`redirected more than ${MAX_PLUGIN_REDIRECTS} times`))
  assert.equal(server.hits.length, MAX_PLUGIN_REDIRECTS + 1)
})

test('a redirect to another origin drops the Authorization and Cookie headers', async (t) => {
  const elsewhere = await listen(t, (_, response) => { response.end('ok') })
  const server = await listen(t, (_, response) => { redirect(response, 307, `${elsewhere.origin}/next`) })
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: ['127.0.0.1'] } }))
  const answer = await host.serve({
    kind: 'http',
    url: `${server.origin}/`,
    init: { headers: { Authorization: 'Bearer plugin-own-token', Cookie: 'a=b', accept: 'text/plain' } },
  }, undefined) as Answer
  assert.equal(answer.body, 'ok')
  assert.equal(server.hits[0]?.headers.authorization, 'Bearer plugin-own-token')
  assert.equal(elsewhere.hits[0]?.headers.authorization, undefined)
  assert.equal(elsewhere.hits[0]?.headers.cookie, undefined)
  assert.equal(elsewhere.hits[0]?.headers.accept, 'text/plain')
})

test('a hop that becomes a GET drops the headers that described its body, and a 303 to a HEAD stays a HEAD', async (t) => {
  const server = await listen(t, (hit, response) => {
    if (hit.url === '/post' || hit.url === '/head') redirect(response, 303, '/end')
    else response.end()
  })
  const host = new PluginCapabilityHost('p', mergePermissions({ network: { hosts: ['127.0.0.1'] } }))
  await host.serve({ kind: 'http', url: `${server.origin}/post`, init: { method: 'POST', body: '{"a":1}', headers: { 'Content-Type': 'application/json', accept: 'application/json' } } }, undefined)
  const followed = server.hits[1]
  assert.equal(followed?.method, 'GET')
  assert.equal(followed?.headers['content-type'], undefined)
  assert.equal(followed?.headers['content-length'], undefined)
  assert.equal(followed?.headers.accept, 'application/json')
  await host.serve({ kind: 'http', url: `${server.origin}/head`, init: { method: 'HEAD' } }, undefined)
  assert.equal(server.hits[3]?.method, 'HEAD')
})
