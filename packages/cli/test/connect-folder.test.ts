/**
 * `connect` with the folder an assistant works in: a project that is open is
 * shown, any other is the person's to add, and a desk or an assistant's
 * package from before this goes on as it did.
 *
 * Every desk here is a scripted fake: no vendor, credential or network.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { CLIENT_METHODS } from '@harnessdesk/protocol'
import { WebSocketServer } from 'ws'
import { COMMANDS, runCommand } from '../src/cli.js'
import { toolsOf } from '../src/mcp-tools.js'
import { allow, askedPage, initialize, mcpServer } from './mcp-server.js'
const { openClientDoor } = await import(new URL('../../../server/dist/src/client-door.js', import.meta.url).href) as typeof import('../../server/src/client-door.js')
const { silent, start, stop } = await import(new URL('../../../server/dist/test/fixtures/harness.js', import.meta.url).href) as typeof import('../../server/test/fixtures/harness.js')

const text = (result: any): string => result.content.map((one: { text: string }) => one.text).join('')
const E2E = { timeout: 120_000 }

const scratch = async (t: TestContext) => {
  const directory = await realpath(await mkdtemp('/tmp/hd-connect-'))
  await chmod(directory, 0o700)
  const [home, project, outside] = ['home', 'project', 'outside'].map(name => join(directory, name)) as [string, string, string]
  for (const folder of [home, project, outside]) await mkdir(folder)
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return { directory, home, project, outside, env: { HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: home } }
}

const desk = async (t: TestContext) => {
  const rig = await scratch(t)
  const h = await start({ catalogRefreshMs: 0 }, rig.home)
  const door = await openClientDoor({ host: h.host, logger: silent, home: rig.home, directory: rig.directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await stop(h) })
  await h.host.call('workspace/open', { path: rig.project })
  return { ...rig, host: h.host, page: async () => (await h.host.call('assistants/state', {})).page }
}

test('opening HarnessDesk with a folder asks about the assistant first, and only then about the folder', E2E, async t => {
  const { host, page, project, outside, env } = await desk(t)
  const server = mcpServer(t, env)
  await initialize(server)
  const connecting = server.tool('connect', { folder: outside })
  const ask = await askedPage(host)
  assert.deepEqual(ask.needs, ['look'], 'a folder needs nothing more than Read')
  assert.equal(await page(), null, 'nothing about the folder before the person has allowed it')
  await host.call('assistants/answer', { id: ask.id, allow: true, start: false, settings: false })
  const first = (await connecting).structuredContent
  assert.equal(first.project, null)
  assert.match(first.note, /asking the person whether to add this folder/)
  assert.ok(Array.isArray(first.agents), 'and it is connected all the same')
  const asked = await page()
  assert.deepEqual([asked?.page, asked?.page === 'addProject' && asked.folder.path], ['addProject', outside])
  // The person says no: nothing is added, and connecting again neither asks nor fails.
  await host.call('assistants/pageOpened', { id: asked!.id })
  const again = await server.tool('connect', { folder: outside })
  assert.equal(again.isError, undefined, text(again))
  assert.equal(again.structuredContent.project, null)
  assert.match(again.structuredContent.note, /not a project open in HarnessDesk/)
  assert.equal(await page(), null)
  assert.deepEqual((await host.call('workspace/recent', {})).map(one => one.path), [project])
  // One that is open is shown.
  const shown = (await server.tool('connect', { folder: project })).structuredContent
  assert.deepEqual([shown.project, shown.note], [{ path: project, name: 'project' }, undefined])
  assert.deepEqual({ ...await page(), id: '' }, { id: '', page: 'project', path: project })
})

test('an assistant that names no folder, as one from before this does, connects as before', E2E, async t => {
  const { host, page, env } = await desk(t)
  const server = mcpServer(t, env)
  await initialize(server)
  const { structuredContent } = await allow(host, server)
  assert.deepEqual(Object.keys(structuredContent).filter(key => key === 'project' || key === 'note'), [])
  assert.equal(await page(), null)
  assert.equal((await server.tool('connect', { start: false })).isError, undefined)
  assert.equal(await page(), null)
})

test('an assistant turned away is told nothing about the folder', E2E, async t => {
  const { host, page, project, env } = await desk(t)
  const server = mcpServer(t, env)
  await initialize(server)
  const connecting = server.tool('connect', { folder: project })
  await host.call('assistants/answer', { id: (await askedPage(host)).id, allow: false })
  const refused = await connecting
  assert.equal(refused.isError, true)
  assert.match(text(refused), /^exit 4: assistantNotAllowed: /)
  assert.doesNotMatch(text(refused), new RegExp(project))
  assert.equal(await page(), null)
})

test('a folder an assistant gives is a full path, and that is said before HarnessDesk is opened', E2E, async t => {
  const { env } = await scratch(t)
  const server = mcpServer(t, env)
  await initialize(server)
  for (const folder of ['.', 'project', '~/project']) {
    const refused = await server.tool('connect', { folder })
    assert.match(text(refused), /^exit 2: .*full path/, folder)
  }
  const { inputSchema, description } = toolsOf(COMMANDS).find(tool => tool.name === 'connect')!
  assert.deepEqual(inputSchema.required, [])
  assert.match(String(inputSchema.properties['folder']!['description']), /full path/)
  assert.match(description, /`project`/)
})

test('a desk from before this is opened as before, and is never sent what it does not know', E2E, async t => {
  const { directory, home, project, env } = await scratch(t)
  const socketPath = join(directory, `${createHash('sha256').update(home).digest('hex').slice(0, 16)}.sock`)
  const http = createServer(), sockets = new WebSocketServer({ noServer: true }), sent: { method: string; params: object }[] = []
  const methods = Object.keys(CLIENT_METHODS).filter(method => method !== 'client/project/show')
  http.on('upgrade', (request, socket, head) => sockets.handleUpgrade(request, socket, head, ws => ws.on('message', raw => {
    const { id, method, params } = JSON.parse(raw.toString())
    sent.push({ method, params })
    const result = method === 'client/hello' && Object.keys(params).every(key => ['client', 'protocol', 'pid', 'surface', 'ask'].includes(key))
      ? { protocolVersion: 1, hostVersion: '0.8.0-beta.5', desk: { home, pid: process.pid, startedAt: 1 }, tiers: ['read'], methods, runtimes: [], assistant: { may: { look: true, start: false, settings: false }, starts: { remaining: 20, daily: 20 } } }
      : null
    ws.send(JSON.stringify(result ? { id, ok: true, result } : { id, ok: false, error: { code: 'badRequest', message: `Error: message.params.folder: unexpected field` } }))
  })))
  await new Promise<void>(resolve => http.listen(socketPath, resolve))
  await chmod(socketPath, 0o600)
  await writeFile(socketPath.replace(/\.sock$/, '.json'), JSON.stringify({ home, pid: process.pid, startedAt: 1, hostVersion: '0.8.0-beta.5', protocolVersion: 1 }), { mode: 0o600 })
  t.after(async () => { for (const ws of sockets.clients) ws.terminate(); await new Promise<void>(resolve => sockets.close(() => http.close(() => resolve()))) })
  const server = mcpServer(t, env)
  await initialize(server)
  const answer = await server.tool('connect', { folder: project })
  assert.equal(answer.isError, undefined, text(answer))
  assert.equal(answer.structuredContent.project, null)
  assert.match(answer.structuredContent.note, /0\.8\.0-beta\.5 is open.*cannot go to a folder/)
  assert.deepEqual(sent.map(one => one.method), ['client/hello'])
})

test('at the command line it shows the project of a folder named from here, and says how to add one that is not', E2E, async t => {
  const { page, host, project, outside, env } = await desk(t)
  const before = { ...process.env }
  Object.assign(process.env, env)
  t.after(() => { for (const key of Object.keys(env)) { if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key] } })
  const run = async (...args: string[]) => {
    const out: string[] = [], err: string[] = []
    const exit = await runCommand(args, { out: one => { out.push(one) }, err: one => { err.push(one) }, interactive: false })
    return { exit, out: out.join(''), err: err.join('') }
  }
  const shown = await run('connect', '--folder', join(project, '..', 'project'), '--json')
  assert.equal(shown.exit, 0, shown.err)
  assert.deepEqual(JSON.parse(shown.out).project, { path: project, name: 'project' })
  assert.equal((await page())?.page, 'project')
  await host.call('assistants/pageOpened', { id: (await page())!.id })
  const other = await run('connect', '--folder', outside)
  assert.equal(other.exit, 0)
  assert.match(other.out, /harnessdesk open/)
  assert.equal(await page(), null)
})
