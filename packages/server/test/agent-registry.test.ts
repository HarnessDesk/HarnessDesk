import assert from 'node:assert/strict'
import fs from 'node:fs'
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { AgentRuntime, InstallationCheck, RuntimeId, WireNotification } from '@harnessdesk/protocol'

import { AgentDirectory, AgentRegistryStore, slugOf } from '../src/agent-registry.js'
import { InstallService } from '../src/installs/service.js'
import { agentSetup } from '../src/installs/setup.js'
import { currentNameOf, knownAgent } from '../src/installs/known-agents.js'
import { Host, Logger, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

/**
 * The writable agent registry: the same `agents.json` the app has always
 * read, now written on behalf of the interface. What these tests hold to:
 * the file survives entries it does not understand, a hand-edit gone wrong
 * is never silently overwritten, and the host's wire methods register and
 * remove real runtimes — not merely rows.
 */

const silent = new Logger('test', { level: 'error', console: false })

const tempDir = () => mkdtemp(join(tmpdir(), 'hd-agents-'))

test('a custom entry round-trips through the store', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  store.add({ id: 'my-agent', name: 'My Agent', command: 'my-agent', args: ['--acp'] })
  const configs = store.configs()
  assert.equal(configs.length, 1)
  assert.equal(configs[0]?.id, 'my-agent')
  assert.equal(configs[0]?.command, 'my-agent')
  assert.deepEqual(configs[0]?.args, ['--acp'])
})

test('loading saved stock registry rows repairs their arguments without changing the stored commands', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'agents.json')
  const store = new AgentRegistryStore(path)
  const harn = {
    id: 'harn', name: 'Harn', command: join(dir, 'acp-agents', 'harn', '0.10.204', 'harn'),
    args: ['serve', 'acp'], registry: { id: 'harn', version: '0.10.204' },
  }
  const minion = {
    id: 'minion-code', name: 'Minion', command: 'uvx',
    args: ['minion-code@0.1.44', 'acp'], registry: { id: 'minion-code', version: '0.1.44' },
  }
  store.add(harn)
  store.add(minion)
  const original = await readFile(path, 'utf8')
  const [h, m] = store.configs()
  assert.deepEqual(h?.args, ['serve', 'acp', '--session-environment', 'isolated'])
  assert.deepEqual(m?.args, ['--with', 'agent-client-protocol==0.8.1', ...minion.args])
  assert.equal(await readFile(path, 'utf8'), original)
  const customRegistry = new AgentRegistryStore(path, undefined, 'https://example.test/registry.json')
  assert.deepEqual(customRegistry.configs().map(c => c.args), [harn.args, minion.args])
  store.patch(harn.id, { command: '/opt/bin/harn' })
  store.patch(minion.id, { command: '/opt/bin/uvx' })
  assert.deepEqual(store.configs().map(c => c.args), [harn.args, minion.args])
  store.patch(harn.id, { command: harn.command, args: ['serve', 'acp', '--session-environment', 'inherited'] })
  store.patch(minion.id, { command: minion.command, args: ['--with', 'custom', ...minion.args] })
  assert.deepEqual(store.configs().map(c => c.args), [
    ['serve', 'acp', '--session-environment', 'inherited'], ['--with', 'custom', ...minion.args],
  ])
  store.patch(harn.id, { args: harn.args, registry: { ...harn.registry, custom: true } })
  store.patch(minion.id, { args: minion.args, registry: undefined })
  assert.deepEqual(store.configs().map(c => c.args), [harn.args, minion.args])
})

test('a template entry expands to the bridge this build carries', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  store.add({ id: 'claude-code', template: 'claude-code' })
  const [config] = store.configs()
  assert.ok(config, 'the template expanded to a runnable config')
  assert.equal(config.id, 'claude-code')
  assert.equal(config.name, 'Claude')
  // The bridge runs under this process's own executable, which is what still
  // exists in a packaged app where `node` may not be on PATH.
  assert.equal(config.command, process.execPath)
  assert.match(config.args?.[0] ?? '', /claude-acp[/\\]dist[/\\]src[/\\]main\.js$/)
  assert.equal(config.executable?.env, 'CLAUDE_CODE_EXECUTABLE')
  // What is stored is the pointer, not the expansion: the path is resolved on
  // every load, so moving the app cannot strand the registry.
  const raw = JSON.parse(await readFile(join(dir, 'agents.json'), 'utf8')) as {
    agents: Record<string, unknown>[]
  }
  assert.deepEqual(raw.agents, [{ id: 'claude-code', template: 'claude-code' }])
})

test('only the Claude template vouches for its bridge\'s tool provenance; a copied or hand-written row cannot', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  store.add({ id: 'claude-code', template: 'claude-code' })
  store.add({ id: 'cursor', template: 'cursor' })
  const claude = store.configs().find((config) => config.id === 'claude-code')
  assert.equal(claude?.trustsBridgeProvenance, true)
  assert.equal(store.configs().find((config) => config.id === 'cursor')?.trustsBridgeProvenance, undefined)
  // The same launch line, written by hand and claiming the flag, gets nothing.
  store.add({
    id: 'copied',
    name: 'Copied',
    command: claude!.command,
    args: [...(claude!.args ?? [])],
    trustsBridgeProvenance: true,
  })
  assert.equal(store.configs().find((config) => config.id === 'copied')?.trustsBridgeProvenance, undefined)
})

test('bridge templates carry whether their CLI is required into the runtime config', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  store.add({ id: 'cursor', template: 'cursor' })
  store.add({ id: 'claude-code', template: 'claude-code' })

  const configs = store.configs()
  assert.equal(configs.find(config => config.id === 'cursor')?.cliRequired, true)
  assert.equal(configs.find(config => config.id === 'claude-code')?.cliRequired, false)
})

test('only the Gemini template declares per-tool MCP approval guidance', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  for (const id of ['claude-code', 'cursor', 'dsh', 'gemini', 'hermes', 'openclaw']) {
    store.add({ id, template: id })
  }
  const configs = store.configs()
  assert.deepEqual(configs.find((config) => config.id === 'gemini')?.perToolMcpApproval, {
    permanentApprovalSetting: 'security.enablePermanentToolApproval',
  })
  assert.ok(configs.filter((config) => config.id !== 'gemini').every((config) => config.perToolMcpApproval === undefined))
})

test('only the DeepSeek Harness template declares delegation tools and says its cancel leaves subagents running', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  for (const id of ['claude-code', 'cursor', 'dsh', 'gemini', 'hermes', 'openclaw']) {
    store.add({ id, template: id })
  }
  const configs = store.configs()
  assert.deepEqual(configs.find((config) => config.id === 'dsh')?.delegationTools, {
    spawn: ['subagent', 'subagent_fork'], send: ['send_message'], wait: ['wait_agent'], cancel: ['interrupt_agent'],
  })
  assert.ok(configs.filter(config => config.id !== 'dsh').every(config => config.delegationTools === undefined))
  assert.equal(configs.find((config) => config.id === 'dsh')?.cancelLeavesSubagents, true)
  assert.ok(configs.filter((config) => config.id !== 'dsh').every((config) => config.cancelLeavesSubagents === undefined))
})

test('entries the store did not write survive an add and a remove untouched', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'agents.json')
  const handWritten = {
    id: 'dsh',
    name: 'DeepSeek Harness',
    command: 'node',
    args: ['/somewhere/bin.js', '--config', '/etc/dsh.yml'],
    cwd: '/somewhere',
    secrets: [{ env: 'DEEPSEEK_API_KEY', label: 'DeepSeek API key' }],
    somethingFutureVersionsUse: { nested: true },
  }
  await writeFile(path, JSON.stringify({ agents: [handWritten] }))
  const store = new AgentRegistryStore(path)

  store.add({ id: 'extra', name: 'Extra', command: 'extra' })
  store.remove('extra')
  const raw = JSON.parse(await readFile(path, 'utf8')) as { agents: unknown[] }
  assert.deepEqual(raw.agents, [handWritten], 'the hand-written entry came through byte-for-byte')
})

test('a duplicate id and a malformed id are refused', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  store.add({ id: 'one', name: 'One', command: 'one' })
  assert.throws(() => store.add({ id: 'one', name: 'Two', command: 'two' }), /already registered/)
  assert.throws(() => store.add({ id: 'Bad Id!', name: 'Bad', command: 'bad' }), /lowercase/)
})

test('a corrupt registry is never overwritten by a write', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'agents.json')
  await writeFile(path, '{ agents: [ this was hand-edited') // not JSON
  const store = new AgentRegistryStore(path)

  assert.deepEqual(store.configs(), [], 'reading a corrupt file yields nothing, not a crash')
  assert.throws(() => store.add({ id: 'new', name: 'New', command: 'new' }), /not valid JSON/)
  assert.equal(
    await readFile(path, 'utf8'),
    '{ agents: [ this was hand-edited',
    'the broken file is left for the user to fix, not clobbered',
  )
})

test('saved agents survive when the registry cannot be read', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'agents.json')
  const saved = { id: 'saved', name: 'Saved', command: 'fake-agent' }
  const added = { id: 'added', name: 'Added', command: 'fake-agent' }
  const original = JSON.stringify({ agents: [saved] }) + '\n'
  await writeFile(file, original)

  const realRead = fs.readFileSync
  const read = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof realRead>) => {
    if (args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  const store = new AgentRegistryStore(file)
  const failures: unknown[] = []
  try {
    assert.deepEqual(store.configs(), [])
    for (const write of [() => store.add(added), () => store.patch(saved.id, { name: 'Renamed' }), () => store.remove(saved.id)]) {
      try { write() } catch (error) { failures.push(error) }
    }
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(file, 'utf8'), original)
  assert.deepEqual(failures.map(error => (error as Error).message), Array(3).fill(`HarnessDesk could not read ${file}. Give your user access to it, then try again.`))
  assert.deepEqual(store.configs(), [saved])
  store.add(added)
  assert.deepEqual(new AgentRegistryStore(file).entries(), [saved, added])
})

test('an agent removed and added again under the same name is told from the one before', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let now = 1_000
  t.mock.method(Date, 'now', () => now)
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const directory = new AgentDirectory({ store, registry: stubRegistry(), which: async () => '/bin/fake', usageFor: () => null,
    build: config => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }) })
  const add = async () => {
    await directory.register({ custom: { name: 'Mine', command: '/bin/fake' } }, new Set())
    return agentSetup(store.entry('mine')!, undefined, { env: {} })
  }
  const first = await add()
  assert.equal(await agentSetup(store.entry('mine')!, undefined, { env: {} }), first)
  store.remove('mine')
  now = 2_000
  assert.notEqual(await add(), first)
})

test('slugOf turns a display name into a usable id', () => {
  assert.equal(slugOf('My Great Agent'), 'my-great-agent')
  assert.equal(slugOf('  DSH (local) '), 'dsh-local')
  assert.equal(slugOf('!!!'), '')
})

// ---------------------------------------------------------------- templates

const directoryWith = (
  store: AgentRegistryStore,
  which: (command: string) => Promise<string | null> = async () => null,
) =>
  new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which,
  })

test('the Claude template identifies its duplicate registry offer', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  const templates = await directoryWith(store).templates(new Set())
  assert.deepEqual(templates.find((entry) => entry.key === 'claude-code')?.catalogAliases, ['claude-acp'])
})

test('the catalogue reports availability from this machine, not from hope', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  // No CLI is installed anywhere in this test.
  const templates = await directoryWith(store).templates(new Set())

  const claude = templates.find((entry) => entry.key === 'claude-code')
  assert.ok(claude)
  // The bridge embeds its own copy, so a machine without the CLI still works.
  assert.equal(claude.available, true)
  assert.equal(claude.requires?.found, false)

  const cursor = templates.find((entry) => entry.key === 'cursor')
  assert.ok(cursor)
  assert.equal(cursor.available, false, 'the cursor bridge cannot run without cursor-agent')
  assert.match(cursor.reason ?? '', /cursor-agent is not installed/)
  assert.ok(cursor.requires?.installCommand)
})

test('a template says whether this build carries the program it drives', async (t) => {
  // `available` is the bridge being here and the program not being required. A build without a copy for this
  // computer answers that too, and "nothing to install" would be untrue there.
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const templates = async (copy: { path: string; version: string } | null) => {
    const directory = new AgentDirectory({
      store,
      build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
      usageFor: () => null,
      which: async () => null,
      installs: new InstallService({ stateDir: dir, store, embeddedCopy: () => copy, locate: { env: { PATH: '' }, home: dir, exists: () => false, probe: async () => null } }),
    })
    return new Map((await directory.templates(new Set())).map((entry) => [entry.key, entry] as const))
  }

  const carrying = await templates({ path: '/Applications/Desk.app/copy/claude', version: '2.1.334' })
  assert.deepEqual([carrying.get('claude-code')?.available, carrying.get('claude-code')?.requires?.found, carrying.get('claude-code')?.requires?.carried], [true, false, true])
  assert.equal(carrying.get('cursor')?.requires?.carried, false, 'a bridge that ships no program carries none')

  const without = await templates(null)
  assert.deepEqual([without.get('claude-code')?.available, without.get('claude-code')?.requires?.found, without.get('claude-code')?.requires?.carried], [true, false, false])
})

test("DeepSeek Harness is a template: its own ACP server, the key it keeps in its own store", async (t) => {
  // It could not be one while the only ACP server worth using was ours and
  // needed a machine-specific --config. DSH now ships its own, which takes a
  // tool server per session — the one thing a seat needs to be attributed —
  // and starts with `dsh --profile acp` on any machine with `dsh` installed.
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))

  store.add({ id: 'dsh', template: 'dsh' })
  const [config] = store.configs()
  assert.ok(config, 'the template expanded to a runnable config')
  assert.equal(config.name, 'DeepSeek')
  assert.equal(config.brand, 'deepseek')
  assert.equal(config.command, 'dsh')
  assert.deepEqual(config.args, ['--profile', 'acp'])
  // The key is DeepSeek's own to keep: the desk reads where it lives, and
  // offers to store one only when DSH has none.
  const secret = config.secrets?.[0]
  assert.equal(secret?.env, 'DEEPSEEK_API_KEY')
  // Under $DSH_HOME when that is set, as DSH itself reads it.
  assert.deepEqual(secret?.alsoAt?.map((source) => source.path), ['${DSH_HOME:-~/.dsh}/.credentials.yaml', '${DSH_HOME:-~/.dsh}/.env'])
  // Its own store is read ahead of the environment the desk hands the key over
  // in from the first build that does (measured against 0.2.1-alpha.1 → alpha.3);
  // the `.env` has never been. The known-agent table spells the same secret and
  // must say the same, since presence detection and the balance meter both
  // follow what the registry declares.
  assert.deepEqual(
    secret?.alsoAt?.map((source) => source.outranksEnvFrom ?? null),
    ['0.2.1-alpha.3', null],
  )
  assert.deepEqual(knownAgent('dsh')?.auth.secrets?.[0]?.alsoAt, secret?.alsoAt)
})

test('one unified install offers native Grok Build while preserving a saved Cursor seat', async t => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  store.add({ id: 'cursor', template: 'cursor' })
  const cursor = join(dir, 'cursor-agent')
  const grok = join(dir, 'grok')
  const unifiedVersion = 'grok 2.0.6 (example, public 1.0.97) [unified]'
  let grokVersion = unifiedVersion
  let sameFile = true
  const installs = new InstallService({ stateDir: dir, store, locate: {
    home: dir, env: { PATH: dir }, exists: path => path === cursor || path === grok,
    realpath: path => sameFile ? grok : path,
    probe: async path => path === grok ? grokVersion : unifiedVersion,
  } })
  const directory = new AgentDirectory({
    store, installs, which: async () => null, usageFor: () => null,
    registry: {
      ...stubRegistry(),
      catalog: async registered => ({
        fetchedAt: 1,
        agents: ['cursor', 'grok-build'].map(id => ({
          id, name: id, available: true, version: '1', run: 'binary', registered: registered(id),
        })),
      }),
    },
    build: config => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
  })
  const catalog = await directory.templates(new Set(['cursor']))
  assert.equal(catalog.some(row => row.key === 'cursor'), false)
  const offer = catalog.find(row => row.key === 'grok-build')
  assert.equal(offer?.brand, 'cursor')
  assert.equal(offer?.name, 'Grok Build')
  assert.equal(offer?.alias, 'Cursor')
  assert.match(offer?.tagline ?? '', /cursor-agent/)
  assert.deepEqual(offer?.catalogAliases, ['cursor', 'grok-build'])
  assert.equal(offer?.registered, false)
  const registry = await directory.registryCatalog(new Set(['cursor']))
  assert.deepEqual(registry.agents.map(agent => [agent.id, agent.name, agent.brand, agent.catalogAliases]), [
    ['grok-build', 'Grok Build', 'cursor', ['cursor', 'grok-build']],
  ])
  assert.equal(registry.agents[0]?.alias, 'Cursor')
  await directory.register({ template: 'grok-build' }, new Set(['cursor']))
  assert.equal(store.configs().find(row => row.id === 'grok-build')?.command, 'grok')
  assert.deepEqual(store.entry('cursor'), { id: 'cursor', template: 'cursor' })
  sameFile = false
  const separate = await directory.templates(new Set())
  assert.equal(separate.find(row => row.key === 'cursor')?.catalogAliases, undefined)
  assert.equal(separate.find(row => row.key === 'cursor')?.alias, undefined)
  assert.ok(separate.some(row => row.key === 'cursor'))
  assert.deepEqual((await directory.registryCatalog(new Set())).agents.map(agent => agent.id), ['cursor', 'grok-build'])
  grokVersion = 'grok 1.0.46'
  const mixed = await directory.templates(new Set())
  assert.deepEqual(mixed.filter(row => row.key === 'cursor' || row.key === 'grok-build').map(row => row.key), ['grok-build'])
  const mixedRegistry = await directory.registryCatalog(new Set())
  assert.deepEqual(mixedRegistry.agents.map(agent => [agent.id, agent.installed?.path]), [['grok-build', cursor]])
})

test('an Antigravity row says which program answers when agy is on PATH, and says nothing when it is not', async t => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const installs = new InstallService({ stateDir: dir, store, locate: {
    home: dir, env: { PATH: dir }, exists: () => false, realpath: path => path, probe: async () => null,
  } })
  const build = (which: (command: string) => Promise<string | null>) => new AgentDirectory({
    store, installs, which, usageFor: () => null,
    registry: {
      ...stubRegistry(),
      catalog: async registered => ({
        fetchedAt: 1,
        agents: [{ id: 'antigravity-acp', name: 'Antigravity', available: true, version: '1.5.2', run: 'binary', registered: registered('antigravity-acp') }],
      }),
    },
    build: config => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
  })
  const withAgy = await build(async command => command === 'agy' ? '/opt/agy/bin/agy' : null).registryCatalog(new Set())
  assert.match(withAgy.agents[0]?.runNote ?? '', /agy is installed here\..*separate program.*version 1\.5\.2/)
  const without = await build(async () => null).registryCatalog(new Set())
  assert.equal(without.agents[0]?.runNote, undefined)
})

test('the template set is a decision', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const templates = await directoryWith(store).templates(new Set())

  // Pinned so a row appearing or vanishing is a conscious test change. The
  // bar is "runs without the user editing anything". See the TEMPLATES doc
  // in agent-registry.ts.
  //
  // The display name is pinned beside the key: it is what every meter, menu
  // and hand-off in the interface goes on to say, so shortening one is a
  // choice made here rather than a spelling that drifts.
  assert.deepEqual(
    templates.map((entry) => [entry.key, entry.name]).sort(),
    [
      ['claude-code', 'Claude'],
      ['cursor', 'Cursor'],
      // DeepSeek Harness's own ACP server, `dsh --profile acp`.
      ['dsh', 'DeepSeek'],
      ['gemini', 'Gemini CLI'],
      // Neither is in the public ACP registry, and both speak ACP from
      // their own CLI: OpenClaw through `openclaw acp`, which needs the
      // person's Gateway running; Hermes through `hermes acp`.
      ['hermes', 'Hermes Agent'],
      ['openclaw', 'OpenClaw'],
    ],
  )
})

test('the catalogue marks registered templates, from the file and from live runtimes', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  store.add({ id: 'claude-code', template: 'claude-code' })
  const directory = directoryWith(store)

  const templates = await directory.templates(new Set(['gemini']))
  assert.equal(templates.find((entry) => entry.key === 'claude-code')?.registered, true)
  assert.equal(templates.find((entry) => entry.key === 'gemini')?.registered, true)
  assert.equal(templates.find((entry) => entry.key === 'cursor')?.registered, false)
})

// ------------------------------------------------------------- host methods

const hostWith = async (t: { after(fn: () => unknown): void }) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const directory = directoryWith(store, async (command) =>
    ['gemini', 'my-agent'].includes(command) ? `/usr/local/bin/${command}` : null,
  )
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    agents: directory,
    catalogRefreshMs: 0,
  })
  const pushed: WireNotification[] = []
  host.addBroadcaster((notification) => pushed.push(notification))
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  return { host, store, pushed, stateDir }
}

test('acp/register brings the runtime up and tells every window', async (t) => {
  const { host, store, pushed } = await hostWith(t)

  const result = await host.call('acp/register', { template: 'gemini' })
  assert.equal(result.runtime, 'gemini')
  assert.equal(result.info.origin, 'registry', 'the row knows it is the registry’s to remove')
  assert.ok(store.has('gemini'), 'the entry was persisted before the runtime existed')

  const added = pushed.find((entry) => entry.method === 'runtime/added')
  assert.ok(added, 'every window heard about the new agent')

  const hello = await host.call('host/hello', { clientVersion: 'test' })
  assert.ok(hello.runtimes.some((entry) => entry.id === 'gemini'))
})

test('acp/register identifies an existing runtime without registering it again', async (t) => {
  const { host, pushed, store } = await hostWith(t)
  const request = { custom: { name: 'My Local Agent', command: 'my-agent' } }
  const added = await host.call('acp/register', request)
  const duplicate = await host.call('acp/register', request)
  assert.ok('alreadyAdded' in duplicate && duplicate.alreadyAdded === true)
  assert.equal(duplicate.info.presentation.name, added.info.presentation.name)
  assert.equal(pushed.filter(event => event.method === 'runtime/added').length, 1)
  assert.equal(store.entries().length, 1)
})

test('a missing custom executable is refused before a registration is written', async (t) => {
  const { host, store, stateDir, pushed } = await hostWith(t)
  const missing = join(stateDir, 'missing-agent')
  await assert.rejects(host.call('acp/register', {
    custom: { name: 'Missing Agent', command: missing },
  }), { message: `No executable was found at “${missing}”.` })
  assert.equal(store.has('missing-agent'), false)
  assert.equal(pushed.some(event => event.method === 'runtime/added'), false)
})

test('a custom command is looked up on the PATH the agent itself starts with', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new AgentRegistryStore(join(dir, 'agents.json'))
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which: async (command, env) => env?.['PATH'] === '/opt/agent/bin' ? `/opt/agent/bin/${command}` : null,
  })
  const added = await directory.register({
    custom: { name: 'Env Agent', command: 'env-agent', env: { PATH: '/opt/agent/bin' } },
  }, new Set())
  assert.ok('runtime' in added)
  assert.ok(store.has('env-agent'))
  await assert.rejects(directory.register({ custom: { name: 'Plain Agent', command: 'env-agent' } }, new Set()),
    { message: 'The command “env-agent” was not found on your PATH.' })
})

test('a custom agent registers under a slug of its name', async (t) => {
  const { host, store } = await hostWith(t)
  const result = await host.call('acp/register', {
    custom: { name: 'My Local Agent', command: 'my-agent', args: ['--acp'] },
  })
  assert.equal(result.runtime, 'my-local-agent')
  assert.ok(store.has('my-local-agent'))
})

test('acp/remove unregisters the runtime and the row, and refuses what it does not own', async (t) => {
  const { host, store, pushed } = await hostWith(t)
  await host.call('acp/register', { template: 'gemini' })

  await host.call('acp/remove', { runtime: 'gemini' as RuntimeId })
  assert.equal(store.has('gemini'), false, 'the entry left the file')
  assert.ok(
    pushed.some((entry) => entry.method === 'runtime/removed'),
    'every window heard the agent leave',
  )
  const hello = await host.call('host/hello', { clientVersion: 'test' })
  assert.ok(!hello.runtimes.some((entry) => entry.id === 'gemini'))

  // A runtime the registry does not own — Codex, an account slot — is refused.
  host.register(new FakeRuntime({ id: 'builtin' as RuntimeId, name: 'Built In' }))
  await assert.rejects(
    host.call('acp/remove', { runtime: 'builtin' as RuntimeId }),
    /nothing to unregister/,
  )
})

test('removal and update name the unreadable registry without stopping the registered agent', async (t) => {
  const { host, stateDir } = await hostWith(t)
  const { runtime } = await host.call('acp/register', { custom: { name: 'Saved', command: 'my-agent' } })
  const file = join(stateDir, 'agents.json')
  const original = await readFile(file, 'utf8')
  const realRead = fs.readFileSync
  const read = t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof realRead>) => {
    if (args[0] === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    return realRead(...args)
  })
  syncBuiltinESMExports()
  try {
    const message = { message: `HarnessDesk could not read ${file}. Give your user access to it, then try again.` }
    await assert.rejects(host.call('acp/remove', { runtime }), message)
    await assert.rejects(host.call('acp/update', { runtime }), message)
    assert.ok(host.hasRuntime(runtime))
    assert.equal(await readFile(file, 'utf8'), original)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
  await host.call('acp/remove', { runtime })
  assert.equal(host.hasRuntime(runtime), false)
})

test('saved conversations stay readable after their runtime is removed', async t => {
  const { host, stateDir } = await hostWith(t)
  await host.start()
  const { runtime } = await host.call('acp/register', { template: 'gemini' })
  const opened = await host.call('session/create', { runtime, options: { cwd: stateDir } })
  const address = { runtime, sessionId: opened.id }
  await host.call('turn/send', { ...address, input: [{ type: 'text', text: 'Check this project' }] })
  await host.call('acp/remove', { runtime })
  const saved = await host.call('session/read', address)
  assert.ok(saved.itemsLoaded)
  assert.ok(saved.turns.some(turn => turn.items.some(item => item.type === 'userMessage')))
})

// ---------------------------------------------------------- the ACP registry

/** The registry as a stub: one addable entry, resolving to a plain command. */
const stubRegistry = () => {
  const calls: string[] = []
  const registry = {
    calls,
    async catalog(isRegistered: (id: string) => boolean) {
      return {
        fetchedAt: 1,
        agents: [
          {
            id: 'goose',
            name: 'goose',
            version: '1.0.0',
            run: 'binary' as const,
            available: true,
            registered: isRegistered('goose'),
          },
        ],
      }
    },
    /** What the document names now; a test moves it to stand for a new release. */
    version: '1.0.0',
    async resolve(id: string) {
      calls.push(id)
      if (id !== 'goose') throw new Error(`The ACP registry has no agent with the id "${id}".`)
      const entry = {
        id: 'goose',
        name: 'goose',
        command: `/state/acp-agents/goose/${registry.version}/goose`,
        args: ['acp'],
        registry: { id: 'goose', version: registry.version },
      }
      return { entry, config: entry as never }
    },
    uninstallVersion(id: string, version: string) {
      calls.push(`uninstallVersion:${id}@${version}`)
    },
    uninstall(id: string) {
      calls.push(`uninstall:${id}`)
    },
  }
  return registry
}

const registryHostWith = async (t: { after(fn: () => unknown): void }) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which: async () => null,
    registry: stubRegistry(),
  })
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    agents: directory,
    catalogRefreshMs: 0,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  return { host, store }
}

test('acp/registry answers through the directory, marking what this desk holds', async (t) => {
  const { host, store } = await registryHostWith(t)
  const before = await host.call('acp/registry', {})
  assert.equal(before.agents[0]?.registered, false)

  // Registered in the file or running live both count as held.
  store.add({ id: 'goose', name: 'goose', command: 'goose' })
  const after = await host.call('acp/registry', {})
  assert.equal(after.agents[0]?.registered, true)
})

test('a host without a registry says so instead of erroring', async (t) => {
  const { host } = await hostWith(t)
  const result = await host.call('acp/registry', {})
  assert.equal(result.agents.length, 0)
  assert.match(result.unavailable ?? '', /reads no ACP registry/)
})

test('acp/register takes a registry entry, provenance and all', async (t) => {
  const { host, store } = await registryHostWith(t)
  const result = await host.call('acp/register', { registry: { id: 'goose' } })
  assert.equal(result.runtime, 'goose')
  assert.equal(result.info.origin, 'registry', 'a registry row is removable like any other')

  const raw = store.entries().find((entry) => entry['id'] === 'goose')
  assert.deepEqual(raw?.['registry'], { id: 'goose', version: '1.0.0' })

  // The stored row is a plain command entry: it survives with no registry.
  const [config] = store.configs()
  assert.equal(config?.command, '/state/acp-agents/goose/1.0.0/goose')
})

test('a registry id that resolves to nothing leaves no row behind', async (t) => {
  const { host, store } = await registryHostWith(t)
  await assert.rejects(
    host.call('acp/register', { registry: { id: 'nope' } }),
    /no agent with the id/,
  )
  assert.equal(store.ids().length, 0)
})

test('a registry name the desk has retired is not the one it lists, shows or writes', async (t) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  // What the public registry calls Antigravity, which the desk no longer does.
  const listed = { id: 'antigravity-acp', name: 'Google Antigravity', version: '1.1.1' }
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which: async () => null,
    registry: {
      async catalog(isRegistered: (id: string) => boolean) {
        return {
          fetchedAt: 1,
          agents: [{ ...listed, run: 'binary' as const, available: true, registered: isRegistered(listed.id) }],
        }
      },
      async resolve() {
        const entry = {
          id: listed.id,
          name: listed.name,
          command: '/state/acp-agents/antigravity-acp/1.1.1/agy_acp_server.par',
          registry: { id: listed.id, version: listed.version },
        }
        return { entry, config: entry as never }
      },
      uninstall() {},
    },
  })
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    agents: directory,
    catalogRefreshMs: 0,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  assert.equal((await host.call('acp/registry', {})).agents[0]?.name, 'Antigravity')
  const result = await host.call('acp/register', { registry: { id: 'antigravity-acp' } })
  assert.equal(result.info.name, 'Antigravity')
  assert.equal(store.entry('antigravity-acp')?.['name'], 'Antigravity', 'the file says what the screen says')
})

test('a retired name is replaced where it is read, and a name someone chose is left alone', () => {
  const antigravity = knownAgent('antigravity-acp')
  assert.equal(currentNameOf(antigravity, 'Google Antigravity'), 'Antigravity')
  assert.equal(currentNameOf(antigravity, 'Work Antigravity'), 'Work Antigravity')
  assert.equal(currentNameOf(knownAgent('gemini'), 'Gemini CLI'), 'Gemini CLI')
  assert.equal(currentNameOf(undefined, 'Google Antigravity'), 'Google Antigravity', 'a row the desk cannot place keeps its name')
})

test('removing a registry-installed agent deletes its download; removing anything else never does', async (t) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const registry = stubRegistry()
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which: async command => command === process.execPath ? command : null,
    registry,
  })
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    agents: directory,
    catalogRefreshMs: 0,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  await host.call('acp/register', { registry: { id: 'goose' } })
  await host.call('acp/remove', { runtime: 'goose' as RuntimeId })
  assert.ok(
    registry.calls.includes('uninstall:goose'),
    'the provenance told removal which download to delete',
  )

  // A custom row has no provenance and owns no download: nothing to delete.
  registry.calls.length = 0
  await host.call('acp/register', { custom: { name: 'Plain', command: process.execPath } })
  await host.call('acp/remove', { runtime: 'plain' as RuntimeId })
  assert.ok(
    !registry.calls.some((entry) => entry.startsWith('uninstall:')),
    'removal of a plain entry never reaches the registry',
  )
})

test('an update replaces the download and collects the build it superseded', async (t) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const registry = stubRegistry()
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    which: async command => command === process.execPath ? command : null,
    registry,
  })
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    agents: directory,
    catalogRefreshMs: 0,
  })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })

  await host.call('acp/register', { registry: { id: 'goose' } })
  registry.calls.length = 0
  registry.version = '1.1.0'
  await host.call('acp/update', { runtime: 'goose' as RuntimeId })

  // The row now runs the new build, and its provenance says which one.
  const entry = store.entry('goose')!
  assert.equal(entry['command'], '/state/acp-agents/goose/1.1.0/goose')
  assert.deepEqual(entry['registry'], { id: 'goose', version: '1.1.0' })
  // A runtime with no `checkInstallation` can never report a restart, and the
  // row already points elsewhere — so the superseded download is collected
  // rather than orphaned on disk forever.
  assert.ok(registry.calls.includes('uninstallVersion:goose@1.0.0'))

  // An agent the desk did not install is its package manager's to update.
  await host.call('acp/register', { custom: { name: 'Plain', command: process.execPath } })
  await assert.rejects(
    host.call('acp/update', { runtime: 'plain' as RuntimeId }),
    /package manager updates it/,
  )
})

test('store write does not follow preexisting pid temp symlink and overwrite outside files (#454)', async (t) => {
  const dir = await tempDir()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'agents.json')
  const outside = join(dir, 'outside.txt')
  await writeFile(outside, 'outside-before')
  await symlink(outside, join(dir, `.agents.json.${process.pid}.tmp`))

  const store = new AgentRegistryStore(file)
  store.add({ id: 'demo', name: 'Demo', command: 'demo' })

  const outsideContent = await readFile(outside, 'utf8')
  assert.equal(outsideContent, 'outside-before', 'outside file must not be overwritten through symlink')

  const stat = await lstat(file)
  assert.equal(stat.isSymbolicLink(), false, 'agents.json must not be a symlink')
})

test('duplicate runtime IDs are deduplicated in store configs and replaced after unregister without keeping old listeners', async (t) => {
  const dir = await tempDir()
  const agentsPath = join(dir, 'agents.json')
  await writeFile(
    agentsPath,
    JSON.stringify({
      agents: [
        { id: 'dup', name: 'First', command: 'first' },
        { id: 'dup', name: 'Second', command: 'second' },
      ],
    }, null, 2),
  )
  const store = new AgentRegistryStore(agentsPath)
  const configs = store.configs()
  assert.equal(configs.length, 1, 'store.configs() must deduplicate by id')
  assert.equal(configs[0]?.command, 'first')

  const host = new Host({
    logger: silent,
    state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0,
  })
  // Dispose before removing the folder the host wrote into (#868).
  t.after(() => host.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))

  const one = new FakeRuntime({ id: 'dup' as RuntimeId, name: 'One' })
  const two = new FakeRuntime({ id: 'dup' as RuntimeId, name: 'Two' })
  const pushed: WireNotification[] = []
  host.addBroadcaster((n) => pushed.push(n))

  host.register(one)
  await host.unregister(one.info.id)
  host.register(two)

  const hello = await host.call('host/hello', { clientVersion: 'test' })
  assert.deepEqual(
    hello.runtimes.filter((r) => r.id === ('dup' as RuntimeId)).map((r) => r.name),
    ['Two'],
  )

  one.emit({ type: 'runtime/options', runtime: 'dup' as RuntimeId, options: [] })
  two.emit({ type: 'runtime/options', runtime: 'dup' as RuntimeId, options: [] })

  const eventNotifications = pushed.filter((n) => n.method === 'event')
  assert.equal(eventNotifications.length, 1, 'only the active runtime should emit events')
})

const antigravityAccountsHost = async (t: { after(fn: () => unknown): void }) => {
  const stateDir = await tempDir()
  const store = new AgentRegistryStore(join(stateDir, 'agents.json'))
  const id = 'antigravity-acp'
  const original = {
    id, name: 'Antigravity', command: `/state/acp-agents/${id}/1.0.0/agy_acp_server.par`,
    registry: { id, version: '1.0.0' },
  }
  const next = {
    ...original, command: `/state/acp-agents/${id}/1.1.0/agy_acp_server.par`,
    args: ['--new'], cwd: '/state/new', env: { NEW_ENV: 'new', GEMINI_HOME: '/state/original' },
    registry: { id, version: '1.1.0' },
  }
  store.add(original)
  store.add({
    id: 'extra', name: 'Antigravity 2', command: original.command, accountOf: id,
    args: ['--old'], cwd: '/state/old',
    env: { GEMINI_HOME: join(stateDir, 'accounts', 'extra'), AGY_ACP_FORCE_FILE_STORAGE: '1', OLD_ENV: 'old' },
  })
  const discarded: string[] = []
  const directory = new AgentDirectory({
    store,
    build: (config) => new FakeRuntime({ id: config.id as RuntimeId, name: config.name }),
    usageFor: () => null,
    registry: {
      async catalog() { return { fetchedAt: 1, agents: [] } },
      async resolve() { return { entry: next, config: next } },
      uninstallVersion(_id, version) { discarded.push(version) },
      uninstall() { discarded.push('all') },
    },
  })
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), agents: directory, catalogRefreshMs: 0 })
  t.after(async () => {
    await host.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const originalRuntime: AgentRuntime = new FakeRuntime({ id: id as RuntimeId, name: 'Antigravity' })
  const extraRuntime: AgentRuntime = new FakeRuntime({ id: 'extra' as RuntimeId, name: 'Antigravity 2' })
  host.register(originalRuntime)
  host.register(extraRuntime)
  return { host, store, directory, stateDir, original, next, discarded, originalRuntime, extraRuntime }
}

test('a managed update repoints every extra account while preserving only its own home and file storage', async (t) => {
  const { directory, store, stateDir, original, next } = await antigravityAccountsHost(t)
  await directory.updateManaged(original.id)
  const extra = store.entry('extra')!
  assert.equal(extra['command'], next.command)
  assert.deepEqual(extra['args'], next.args)
  assert.equal(extra['cwd'], next.cwd)
  assert.deepEqual(extra['env'], { ...next.env, GEMINI_HOME: join(stateDir, 'accounts', 'extra'), AGY_ACP_FORCE_FILE_STORAGE: '1' })
  assert.equal(extra['registry'], undefined)
  assert.equal(extra['accountOf'], original.id)
  assert.equal(extra['name'], 'Antigravity 2')
  // Missing optional launch fields in another release clear the stale ones.
  const plainStore = new AgentRegistryStore(join(stateDir, 'plain-agents.json'))
  plainStore.add(original)
  plainStore.add({ ...extra, id: 'extra' })
  const plain = new AgentDirectory({
    store: plainStore, build: () => { throw new Error('not built') }, usageFor: () => null,
    registry: {
      async catalog() { return { fetchedAt: 1, agents: [] } },
      async resolve() { return { entry: original, config: original } },
      uninstall() {},
    },
  })
  await plain.updateManaged(original.id)
  assert.equal(plainStore.entry('extra')?.['args'], undefined)
  assert.equal(plainStore.entry('extra')?.['cwd'], undefined)
  assert.deepEqual(plainStore.entry('extra')?.['env'], { GEMINI_HOME: join(stateDir, 'accounts', 'extra'), AGY_ACP_FORCE_FILE_STORAGE: '1' })
})

for (const state of ['busy', 'restarted', 'no check', 'throws'] as const) {
  test(`an update checks all registered extra runtimes before collecting the old download: ${state}`, async (t) => {
    const { host, originalRuntime, extraRuntime, discarded, original } = await antigravityAccountsHost(t)
    const checked: string[] = []
    originalRuntime.checkInstallation = async (): Promise<InstallationCheck> => {
      checked.push('original')
      return { changed: true, from: 'old', to: 'new', restarted: true }
    }
    if (state !== 'no check') extraRuntime.checkInstallation = async (): Promise<InstallationCheck> => {
      checked.push('extra')
      if (state === 'throws') throw new Error('not ready')
      return { changed: true, from: 'old', to: 'new', restarted: state === 'restarted' }
    }
    await host.call('acp/update', { runtime: original.id as RuntimeId })
    assert.deepEqual(checked, state === 'no check' ? ['original'] : ['original', 'extra'])
    assert.deepEqual(discarded, state === 'restarted' || state === 'no check' ? ['1.0.0'] : [])
  })
}

test('removing an original with extra accounts refuses before unregistering or deleting its download', async (t) => {
  const { host, store, discarded, original } = await antigravityAccountsHost(t)
  await assert.rejects(host.call('acp/remove', { runtime: original.id as RuntimeId }), /Remove its other accounts first\./)
  assert.ok(store.entry(original.id))
  assert.ok(host.syncPayload().params.runtimes.some((runtime) => runtime.id === original.id))
  assert.deepEqual(discarded, [])
})
