import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { ExtensionKernel, type HarnessPlugin } from '@harnessdesk/cordis-host'
import { builtinPlugins } from '@harnessdesk/plugins'
import type { PluginManifest } from '@harnessdesk/cordis-host'

import { openClientDoor } from '../src/client-door.js'
import { allowAssistant, Peer } from './fixtures/door-peer.js'
import { silent, start, stop } from './fixtures/harness.js'

const nothing = { type: 'object', properties: {} } as const
const installed = (id: string, manifest: Partial<PluginManifest>, apply: (ctx: any) => void, inject = ['tools']): HarnessPlugin => ({
  manifest: { id, name: `The ${id} plugin`, permissions: {}, source: { kind: 'local', path: `/plugins/${id}` }, ...manifest },
  plugin: { name: id, inject, apply },
})

const repository = async (path: string, words: string) => {
  await mkdir(path)
  await writeFile(join(path, 'notes.txt'), words)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd: path, stdio: 'pipe' })
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', `The ${words} one`)
  return { path: await realpath(path), git }
}

const rig = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-plugins-')
  const home = join(directory, 'home')
  await mkdir(home)
  const [first, second, stranger] = await Promise.all(['first', 'second', 'stranger'].map(name => repository(join(directory, name), name)))
  const kernel = new ExtensionKernel()
  const h = await start({ catalogRefreshMs: 0, extensions: kernel }, home)
  for (const plugin of builtinPlugins) if (['files', 'git', 'guardrails', 'search', 'team'].includes(plugin.manifest.id)) await kernel.load(plugin)
  const ran: unknown[] = []
  await kernel.load(installed('greeter', { description: 'Says hello.', version: '1.2.0', permissions: { workspace: { read: true, write: false } } }, ctx => {
    ctx.tools.register({ name: 'greet', title: 'Greet', description: 'Says hello.', inputSchema: { type: 'object', properties: { who: { type: 'string' } } }, execute: (args: any) => { ran.push(args); return `Hello, ${args.who}` } })
    ctx.tools.register({ name: 'where', description: 'Says where it is.', inputSchema: nothing, execute: () => String(ctx.workspace.root) })
    ctx.tools.register({ name: 'asks', description: 'Asks first.', inputSchema: nothing, requiresApproval: true, execute: () => { ran.push('asks'); return 'done' } })
    ctx.tools.register({ name: 'breaks', description: 'Fails.', inputSchema: nothing, execute: () => { throw new Error('No greeting is set.') } })
    ctx.tools.register({ name: 'long', description: 'Says a lot.', inputSchema: nothing, execute: () => 'x'.repeat(70_000) })
    ctx.tools.register({ name: 'watched', description: 'A check asks about it.', inputSchema: nothing, execute: () => { ran.push('watched'); return 'done' } })
  }, ['tools', 'workspace']))
  await kernel.load(installed('starter', { permissions: { agents: { invoke: true } } }, ctx => {
    ctx.tools.register({ name: 'begin', description: 'Starts an agent.', inputSchema: nothing, execute: () => { ran.push('begin'); return 'done' } })
  }))
  await kernel.load(installed('checker', {}, ctx => {
    ctx.hooks.register({ event: 'preToolUse', match: ['watched'], handle: () => ({ decision: 'ask', reason: 'Look at this first.' }) })
  }, ['hooks']))
  await h.host.call('workspace/open', { path: second!.path })
  await h.host.call('workspace/open', { path: first!.path })
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  const peers: Peer[] = []
  t.after(async () => {
    for (const peer of peers) peer.socket.close()
    await door.close(); await stop(h); await kernel.dispose()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const peer = async () => { const one = await Peer.open(door.socketPath); peers.push(one); return one }
  const assistant = async (may: { start?: boolean; settings?: boolean } = {}) => {
    const one = await peer(); await allowAssistant(h.host, one, may, `example-client-${peers.length}`); return one
  }
  const use = async (one: Peer, plugin: string, tool: string, args: object = {}, project?: string) =>
    await one.call('client/plugin/use', { plugin, tool, arguments: args, ...(project ? { project } : {}) })
  return { host: h.host, kernel, peer, assistant, use, ran, first: first!, second: second!, stranger: stranger! }
}
const ok = (answer: any) => { assert.equal(answer.error, undefined, JSON.stringify(answer)); return answer.result }
const no = (answer: any, message: RegExp, code = 'refused') => { assert.match(answer.error?.message ?? '', message, JSON.stringify(answer)); assert.equal(answer.error.code, code) }

test('plugins are listed with what an assistant can use of each, and never with their settings', async t => {
  const { kernel, assistant } = await rig(t)
  await kernel.load({ ...installed('keeper', { configSchema: { type: 'object', properties: { token: { type: 'string' } } } as never }, () => {}, []), config: { token: 'example-secret' } })
  const reader = await assistant()
  const list = ok(await reader.call('client/plugins', {}))
  const of = (id: string) => list.find((one: any) => one.id === id)
  assert.deepEqual(of('greeter'), { id: 'greeter', name: 'The greeter plugin', description: 'Says hello.', version: '1.2.0', source: 'local', enabled: true, state: 'active', tools: 5 })
  assert.equal(of('starter').tools, 0)
  assert.equal(of('files').source, 'builtin')
  assert.doesNotMatch(JSON.stringify([list, await reader.call('client/plugin', { plugin: 'keeper' })]), /example-secret|\/plugins\//)
  const tools = Object.fromEntries(ok(await reader.call('client/plugin', { plugin: 'greeter' })).tools.map((one: any) => [one.name, one]))
  assert.deepEqual(tools.greet, { name: 'greet', title: 'Greet', description: 'Says hello.', inputSchema: { type: 'object', properties: { who: { type: 'string' } } } })
  assert.match(tools.asks.refused, /only a task can ask/)
  const git = Object.fromEntries(ok(await reader.call('client/plugin', { plugin: 'git' })).tools.map((one: any) => [one.name, one.refused]))
  assert.deepEqual(Object.entries(git).filter(([, refused]) => refused === undefined).map(([name]) => name).filter(name => /push|create|update|merge|review|comment|settle/.test(name)), [])
  assert.equal(git['git_status'], undefined)
  no(await reader.call('client/plugin', { plugin: 'gone' }), /No plugin called gone/, 'notFound')
})

test('a tool runs in the project named, or the one the window has open, and nowhere else', async t => {
  const { assistant, use, first, second, stranger } = await rig(t)
  const worker = await assistant({ start: true })
  const here = ok(await use(worker, 'files', 'read_file', { path: 'notes.txt' }))
  assert.equal(here.project, first.path); assert.match(here.text, /first/)
  const there = ok(await use(worker, 'files', 'read_file', { path: 'notes.txt' }, second.path))
  assert.equal(there.project, second.path); assert.match(there.text, /second/)
  assert.match(ok(await use(worker, 'git', 'git_log', {}, second.path)).text, /The second one/)
  assert.equal(ok(await use(worker, 'greeter', 'where', {}, second.path)).text, second.path)
  no(await use(worker, 'files', 'read_file', { path: 'notes.txt' }, stranger.path), /not in a project open in HarnessDesk/, 'folderNotOpen')
  for (const path of [join(first.path, 'notes.txt'), '../first/notes.txt', '/etc/hosts']) {
    const answer = await use(worker, 'files', 'read_file', { path }, second.path)
    assert.equal(answer.error?.code, 'pluginToolFailed', `${path}: ${JSON.stringify(answer)}`)
  }
})

test('a built-in tool names a file that holds credentials and never passes on what is in it', async t => {
  const { assistant, use, first } = await rig(t)
  const secret = 'password = "example-placeholder-value"'
  await writeFile(join(first.path, '.env'), 'WORD=kept-at-home\n')
  await writeFile(join(first.path, 'settings.txt'), `colour = blue\n${secret}\n`)
  await symlink('.env', join(first.path, 'plain.txt'))
  first.git('add', '-f', '.env', 'settings.txt'); first.git('commit', '-qm', 'Settings')
  await writeFile(join(first.path, '.env'), 'WORD=kept-at-home-too\n')
  await writeFile(join(first.path, 'settings.txt'), `colour = green\n${secret.replace('value', 'other')}\n`)
  await writeFile(join(first.path, 'notes.txt'), 'first, again')
  const worker = await assistant({ start: true })
  for (const path of ['.env', 'plain.txt', './notes/../.env', 'settings.txt']) no(await use(worker, 'files', 'read_file', { path }), /does not pass it on/)
  assert.match(ok(await use(worker, 'files', 'list_directory', { path: '.' })).text, /\.env/)
  const found = ok(await use(worker, 'search', 'search_text', { pattern: 'colour|password|kept' })).text
  assert.match(found, /colour = green/); assert.doesNotMatch(found, /example-placeholder|kept-at-home/)
  const diff = ok(await use(worker, 'git', 'git_diff')).text
  assert.match(diff, /first, again/); assert.match(diff, /Changes in 2 files left out/)
  assert.doesNotMatch(diff, /example-placeholder|kept-at-home/)
})

test('a folder opened inside a repository is the project, and the rest of the repository is not', async t => {
  const { host, assistant, use, stranger } = await rig(t)
  const inside = join(stranger.path, 'inside')
  await mkdir(inside); await writeFile(join(inside, 'own.txt'), 'inside')
  await host.call('workspace/open', { path: inside })
  const worker = await assistant({ start: true })
  const own = ok(await use(worker, 'files', 'read_file', { path: 'own.txt' }, inside))
  assert.deepEqual([own.project, /inside/.test(own.text)], [inside, true])
  assert.ok((await use(worker, 'files', 'read_file', { path: '../notes.txt' }, inside)).error)
  no(await use(worker, 'git', 'git_log', {}, inside), /Git answers for all of it/, 'folderNotOpen')
  no(await use(worker, 'files', 'read_file', { path: 'notes.txt' }, stranger.path), /./, 'folderNotOpen')
})

test('an opened worktree is read as itself, not as the project it belongs to', async t => {
  const { host, assistant, use, first } = await rig(t)
  const beside = `${first.path}-beside`
  first.git('worktree', 'add', '-q', '-b', 'beside', beside)
  await writeFile(join(beside, 'notes.txt'), 'beside')
  await host.call('workspace/open', { path: beside })
  const worker = await assistant({ start: true })
  const at = ok(await use(worker, 'files', 'read_file', { path: 'notes.txt' }, beside))
  assert.equal(at.project, beside); assert.match(at.text, /beside/)
  assert.match(ok(await use(worker, 'files', 'read_file', { path: 'notes.txt' }, first.path)).text, /first/)
})

test('a tool that would ask the person, publish, or start an agent is refused before it runs', async t => {
  const { assistant, use, ran, kernel } = await rig(t)
  const worker = await assistant({ start: true })
  no(await use(worker, 'greeter', 'asks'), /Start a task and ask its agent/)
  no(await use(worker, 'starter', 'begin'), /Start a task and ask its agent/)
  no(await use(worker, 'greeter', 'watched'), /only a task can ask/, 'pluginToolFailed')
  for (const tool of ['git_push', 'pr_create', 'pr_merge', 'pr_review']) no(await use(worker, 'git', tool), /Start a task and ask its agent/)
  const board = kernel.list('tool').find(one => one.owner === kernel.plugins().find(two => two.identity.id === 'team')!.instanceId)!
  no(await use(worker, 'team', board.name), /Start a task and ask its agent/)
  assert.deepEqual(ran, [])
})

test('what a tool answers comes back, a failure is a failure, and a long answer is cut', async t => {
  const { assistant, peer, use, ran } = await rig(t)
  const reader = await assistant(), worker = await assistant({ start: true })
  no(await use(reader, 'greeter', 'greet', { who: 'Jane' }), /./, 'assistantNotAllowed')
  const terminal = await peer(), hello = ok(await terminal.hello())
  assert.equal(hello.methods.includes('client/plugin/use'), false); assert.ok(hello.methods.includes('client/plugins'))
  no(await use(terminal, 'greeter', 'greet', { who: 'Jane' }), /command line does not use a plugin/, 'tierNotGranted')
  assert.deepEqual(ran, [])
  assert.deepEqual({ ...ok(await use(worker, 'greeter', 'greet', { who: 'Jane' })), project: null }, { plugin: 'greeter', tool: 'greet', project: null, text: 'Hello, Jane' })
  assert.deepEqual(ran, [{ who: 'Jane' }])
  no(await use(worker, 'greeter', 'breaks'), /No greeting is set/, 'pluginToolFailed')
  no(await use(worker, 'greeter', 'gone'), /no tool called gone/, 'notFound')
  const long = ok(await use(worker, 'greeter', 'long'))
  assert.equal(long.text.length, 64_000); assert.equal(long.truncated, true)
  const starts = ok(await worker.call('client/hello', { client: { name: 'example-client-2', version: '1.0.0' }, protocol: 1, pid: 42, surface: 'mcp' })).assistant.starts
  assert.equal(starts.remaining, starts.daily, 'using a tool is not a start')
})

test('an assistant turns a plugin on and off, but not one that checks what agents do', async t => {
  const { assistant, use, kernel } = await rig(t)
  const worker = await assistant({ start: true }), manager = await assistant({ settings: true })
  no(await worker.call('client/plugin/set', { plugin: 'greeter', enabled: false }), /./, 'assistantNotAllowed')
  const off = ok(await manager.call('client/plugin/set', { plugin: 'greeter', enabled: false }))
  assert.deepEqual([off.enabled, off.tools], [false, []])
  no(await use(worker, 'greeter', 'greet', { who: 'Jane' }), /is turned off/)
  assert.equal(ok(await manager.call('client/plugin/set', { plugin: 'greeter', enabled: true })).tools.length, 6)
  for (const plugin of ['checker', 'guardrails']) {
    no(await manager.call('client/plugin/set', { plugin, enabled: false }), /the person turns it off/)
    assert.equal(kernel.plugins().find(one => one.identity.id === plugin)?.enabled, true)
  }
  // One that did not start has registered nothing, so what it would check is not known.
  await kernel.load({ ...installed('broken', {}, () => { throw new Error('It did not start.') }, ['hooks']) }).catch(() => {})
  assert.notEqual(kernel.plugins().find(one => one.identity.id === 'broken')?.state.type, 'active')
  no(await manager.call('client/plugin/set', { plugin: 'broken', enabled: false }), /cannot tell what it checks/)
})

test('installing opens the page with the source filled in, and installs nothing', async t => {
  const { host, assistant, kernel } = await rig(t)
  const reader = await assistant({ start: true }), manager = await assistant({ settings: true }), before = kernel.plugins().length
  no(await reader.call('client/plugin/install', { source: 'example-plugin@1.0.0' }), /./, 'assistantNotAllowed')
  assert.deepEqual(ok(await manager.call('client/plugin/install', { source: 'example-plugin@1.0.0' })), { opened: true })
  const { page } = await host.call('assistants/state', {})
  assert.deepEqual({ ...page, id: '' }, { id: '', page: 'installPlugin', source: 'example-plugin@1.0.0' })
  assert.equal(kernel.plugins().length, before)
  await host.call('assistants/pageOpened', { id: page!.id })
  assert.equal((await host.call('assistants/state', {})).page, null)
})
