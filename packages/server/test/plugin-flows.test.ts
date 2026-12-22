import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { contributionId, GLOBAL_SCOPE, NO_PERMISSIONS, parseClientMessage, pluginInstanceId, ValidationError, type FlowContribution, type PluginInstance } from '@harnessdesk/protocol'

import { AuthoringPlane } from '../src/authoring/plane.js'
import { FlowCatalog } from '../src/flow-catalog.js'
import { FlowStepValidation } from '../src/flow-preview.js'
import { FlowUpdates, TreeQueue } from '../src/flow-update.js'
import { dispatch, type HostContext } from '../src/methods/index.js'
import { PluginFlows } from '../src/plugin-flows.js'
import { tempDir } from './scratch.js'

const source = `version: 2
name: Archive
summary: Build an archive.
description: Build and check an archive.
roles:
  make: { kind: job, job: { plugin: release, kind: archive, input: {} } }
  check: { kind: agent, uses: writer }
seed: { role: make, title: Make }
rules:
  - { on: make, when: { every: [succeeded] }, then: { role: check, title: Check } }
complete: { check: [done] }
`
const plugin = (id = 'release'): PluginInstance => ({
  instanceId: pluginInstanceId(id), identity: { id, name: id.toUpperCase(), version: '1', source: { kind: 'builtin' } },
  enabled: true, state: { type: 'active' }, revision: 1, permissions: NO_PERMISSIONS, injects: [], provides: [], contributions: [],
})
const flow = (owner = 'release', text = source, name = 'archive'): FlowContribution => ({
  owner: pluginInstanceId(owner), id: contributionId(owner + name), revision: 1, kind: 'flow', scope: GLOBAL_SCOPE, name, source: text,
})
const setup = async () => {
  const root = tempDir('hd-plugin-flows-')
  const home = join(root, 'home'), userRoot = join(home, 'flows'), builtinRoot = join(root, 'builtin')
  await Promise.all([mkdir(userRoot, { recursive: true }), mkdir(builtinRoot)])
  await writeFile(join(builtinRoot, 'archive.yml'), source)
  const plugins = new PluginFlows()
  plugins.refresh([plugin()], [flow()], [])
  const catalogue = new FlowCatalog({ plugins, userRoot, builtinRoot, confine: async () => {} })
  return { root, home, userRoot, builtinRoot, plugins, catalogue }
}

test('plugin wins over built-in even when broken, project and user win over both', async () => {
  const { root, userRoot, plugins, catalogue } = await setup()
  assert.equal(await catalogue.readById(root, 'archive', 'plugin'), source)
  plugins.refresh([plugin()], [flow('release', 'name: [bad')], [])
  const [broken] = await catalogue.list(root)
  assert.equal(broken?.origin, 'plugin')
  assert.ok(broken?.problem)
  await assert.rejects(catalogue.readById(root, 'archive'))
  await writeFile(join(userRoot, 'archive.yml'), source)
  assert.equal((await catalogue.list(root))[0]?.origin, 'user')
  await mkdir(join(root, '.harnessdesk/flows'), { recursive: true })
  await writeFile(join(root, '.harnessdesk/flows/archive.yml'), 'name: [bad')
  const [entry] = await catalogue.list(root)
  assert.ok(entry?.problem)
  assert.deepEqual(entry.shadows.map(row => row.origin), ['user', 'plugin', 'builtin'])
  assert.equal(entry.shadows[1]?.provider?.id, 'release')
})

test('collisions cannot select a provider by load order and foreign references fail closed', async () => {
  const { root, plugins, catalogue } = await setup()
  for (const order of [['release', 'other'], ['other', 'release']]) {
    plugins.refresh(order.map(id => plugin(id)), order.map(id => flow(id)), [])
    const [entry] = await catalogue.list(root)
    assert.match(entry?.problem ?? '', /RELEASE/)
    assert.match(entry?.problem ?? '', /OTHER/)
    await assert.rejects(catalogue.readById(root, 'archive'))
  }
  plugins.refresh([plugin('other')], [flow('other')], [])
  assert.match((await catalogue.list(root))[0]?.problem ?? '', /release/)
})

test('only installed, previously registered stopped providers keep rows until restart or uninstall', async () => {
  const { root, plugins, catalogue } = await setup()
  const before = plugins.revision
  plugins.refresh([{ ...plugin(), revision: 5 }], [flow()], [])
  assert.equal(plugins.revision, before)
  const stopped: PluginInstance = { ...plugin(), state: { type: 'failed', message: 'Process stopped' } }
  plugins.refresh([stopped], [], [])
  assert.ok(plugins.revision > before)
  const [unavailable] = await catalogue.list(root)
  assert.match(unavailable?.problem ?? '', /Process stopped/)
  assert.equal(unavailable?.name, 'Archive')
  assert.equal(unavailable?.summary, 'Build an archive.')
  assert.equal(unavailable?.description, 'Build and check an archive.')
  assert.equal(unavailable?.policy, null)
  assert.equal(plugins.rows()[0]?.source, '')
  await assert.rejects(catalogue.readById(root, 'archive'))
  plugins.refresh([{ ...plugin(), state: { type: 'loading', message: 'Process exited unexpectedly.' } }], [], [])
  assert.match((await catalogue.list(root))[0]?.problem ?? '', /Process exited unexpectedly/)
  const cold = new PluginFlows()
  cold.refresh([stopped], [], [])
  assert.deepEqual(cold.rows(), [])
  plugins.refresh([plugin()], [flow()], [])
  assert.equal(await catalogue.readById(root, 'archive'), source)
  plugins.refresh([plugin()], [], [])
  assert.equal((await catalogue.list(root))[0]?.origin, 'builtin', 'explicit disposal withdraws the flow')
  plugins.refresh([plugin()], [flow()], [])
  plugins.refresh([stopped], [], [])
  plugins.refresh([], [], [])
  assert.equal((await catalogue.list(root))[0]?.origin, 'builtin')
})

test('authoring reads plugin text without a writable path and customize refuses stale providers', async () => {
  const { root, home, builtinRoot, catalogue, plugins } = await setup()
  const queue = new TreeQueue()
  const plane = new AuthoringPlane({ home, journal: join(home, 'journal'), builtinAgents: home, builtinFlows: builtinRoot,
    catalogue, confine: async () => {}, agents: async () => [], queue })
  const doc = await plane.read({ kind: 'flow', origin: 'plugin', root, id: 'archive' })
  assert.equal(doc.writable, false)
  assert.equal(doc.source, source)
  const updates = new FlowUpdates({ stateDir: home, catalogue, queue })
  const stale = await updates.customizePreview(root, 'archive')
  plugins.refresh([plugin()], [flow('release', source + '\n')], [])
  assert.equal((await updates.customizeApply(root, 'archive', stale.token)).state, 'refused')
  const fresh = await updates.customizePreview(root, 'archive')
  assert.equal((await updates.customizeApply(root, 'archive', fresh.token)).state, 'applied')
  assert.equal(await readFile(join(root, '.harnessdesk/flows/archive.yml'), 'utf8'), source + '\n')
  assert.equal(await readFile(join(builtinRoot, 'archive.yml'), 'utf8'), source)
})

test('only flow reads accept plugin origins', () => {
  const target = { kind: 'flow', origin: 'plugin', root: '/work/project', id: 'archive' }
  const call = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
  call('flow/source', { root: target.root, id: target.id, origin: target.origin })
  call('authoring/read', { target })
  assert.throws(() => call('authoring/read', { target: { ...target, kind: 'agent' } }), ValidationError)
  assert.throws(() => call('authoring/save/preview', { target, expected: null, source }), ValidationError)
  assert.throws(() => call('authoring/flow/remove', { target, expected: 'a'.repeat(64) }), ValidationError)
})

test('the authoring transaction can copy plugin YAML into personal Flows', async () => {
  const { root, home, builtinRoot, catalogue, plugins, userRoot } = await setup()
  const plane = new AuthoringPlane({ home, journal: join(home, 'journal'), builtinAgents: home, builtinFlows: builtinRoot,
    catalogue, confine: async () => {}, agents: async () => [], queue: new TreeQueue() })
  const doc = await plane.read({ kind: 'flow', origin: 'plugin', root, id: 'archive' })
  const input = { target: { kind: 'flow', origin: 'user', root, id: 'archive' } as const, source: doc.source,
    expected: null, agents: [{ id: 'writer', source: '---\nname: Writer\nceiling: read\nanswers: [done]\nprefer: [fixture]\n---\n\nWrite.\n' }] }
  assert.ok(doc.pluginSource)
  const params = { ...input, pluginSource: doc.pluginSource }
  parseClientMessage({ id: 1, method: 'authoring/save/preview', params })
  assert.throws(() => parseClientMessage({ id: 1, method: 'authoring/save/preview',
    params: { ...params, pluginSource: { ...doc.pluginSource, revision: -1 } } }), ValidationError)
  const stale = await dispatch({ authoring: plane } as unknown as HostContext, 'authoring/save/preview', params)
  assert.ok(stale.token)
  plugins.refresh([{ ...plugin(), enabled: false }], [], [])
  assert.equal((await plane.apply(stale.token)).state, 'refused')
  await assert.rejects(readFile(join(userRoot, 'archive.yml')), { code: 'ENOENT' })
  plugins.refresh([plugin()], [flow()], [])
  assert.equal((await plane.preview(params)).token, null)
  const current = await plane.read(doc.target)
  assert.ok(current.pluginSource)
  assert.equal((await plane.preview({ ...input, pluginSource: current.pluginSource, source: source + '\n' })).token, null)
  const preview = await plane.preview({ ...input, pluginSource: current.pluginSource })
  assert.ok(preview.token, JSON.stringify(preview.issues))
  assert.equal((await plane.apply(preview.token)).state, 'applied')
  assert.equal(await readFile(join(userRoot, 'archive.yml'), 'utf8'), source)
  assert.equal(plugins.rows()[0]?.source, source)
  assert.equal((await catalogue.list(root))[0]?.origin, 'user')
})

test('job-only providers change generation when their schema changes and disappear when stopped', () => {
  const plugins = new PluginFlows()
  const job = { ...flow(), kind: 'job' as const, title: 'Archive', inputSchema: {} }
  plugins.refresh([plugin()], [], [job])
  const first = plugins.provider('release')
  assert.ok(first)
  plugins.refresh([plugin()], [], [{ ...job, inputSchema: { type: 'string' } }])
  assert.notEqual(plugins.provider('release')?.revision, first.revision)
  plugins.refresh([{ ...plugin(), enabled: false }], [], [job])
  assert.equal(plugins.provider('release'), undefined)
})

test('overfull plugin layers do not expose built-ins shadowed by unavailable contributions', async () => {
  const { root, plugins, catalogue } = await setup()
  const owners = ['release', 'two', 'three', 'four', 'five']
  const rows = owners.flatMap(owner => Array.from({ length: 64 }, (_, i) => flow(owner, source, owner + i)))
  rows[0] = flow()
  plugins.refresh(owners.map(id => plugin(id)), rows, [])
  assert.ok(plugins.overflow)
  assert.ok(plugins.rows().length <= 256)
  await assert.rejects(catalogue.readById(root, 'archive'))
})

test('trigger source selection pins the winning plugin but leaves a project copy independent', async () => {
  const { root, plugins, catalogue } = await setup()
  const text = 'version: 2\nname: Write\nroles:\n  writer: { kind: agent, uses: writer }\nseed: { role: writer, title: Write }\nrules: []\n'
  plugins.refresh([plugin()], [flow('release', text)], [])
  const selected = await catalogue.resolve(root, 'archive')
  assert.deepEqual(selected.pluginSource, { root, id: 'archive', plugin: 'release', contributionId: 'releasearchive', revision: plugins.revision })
  await mkdir(join(root, '.harnessdesk/flows'), { recursive: true })
  await writeFile(join(root, '.harnessdesk/flows/archive.yml'), text)
  assert.equal((await catalogue.resolve(root, 'archive')).pluginSource, undefined)
})

test('a crash, contribution loss and replacement fence only the previous live generation', () => {
  const plugins = new PluginFlows()
  const lost: string[] = []
  const refresh = (owner: PluginInstance, rows: FlowContribution[]) => plugins.refresh([owner], rows, [], id => lost.push(id))
  refresh(plugin(), [flow()])
  refresh({ ...plugin(), revision: 77 }, [flow()])
  assert.deepEqual(lost, [])
  refresh({ ...plugin(), state: { type: 'loading', message: 'Process exited.' } }, [])
  assert.deepEqual(lost, ['release'])
  refresh(plugin(), [flow()])
  assert.deepEqual(lost, ['release'])
  refresh(plugin(), [{ ...flow(), revision: 2 }])
  assert.deepEqual(lost, ['release', 'release'])
  refresh(plugin(), [])
  assert.deepEqual(lost, ['release', 'release', 'release'])
})

test('a plugin Flow refused for a check can be saved through authoring as a project copy', async () => {
  const { root, home, builtinRoot, plugins, catalogue } = await setup()
  const text = source.replace('kind: agent, uses: writer', 'kind: check, run: "pnpm verify", exits: { "0": done }, otherwise: fail')
  plugins.refresh([plugin()], [flow('release', text)], [])
  const [entry] = await catalogue.list(root)
  assert.match(entry?.problem ?? '', /plugin flow cannot run commands.*customize a project copy/i)
  assert.equal(entry?.copyable, true)
  await assert.rejects(catalogue.resolve(root, 'archive'), /cannot run commands/)
  const plane = new AuthoringPlane({ home, journal: join(home, 'journal'), builtinAgents: home, builtinFlows: builtinRoot,
    catalogue, confine: async () => {}, agents: async () => [], queue: new TreeQueue() })
  const doc = await plane.read({ kind: 'flow', origin: 'plugin', root, id: 'archive' })
  assert.equal(doc.source, text)
  assert.equal(doc.writable, false)
  assert.equal(doc.runProblem, entry?.problem)
  assert.ok(doc.pluginSource)
  const flowSteps = new FlowStepValidation(plugins, async () => root, catalogue)
  await assert.rejects(flowSteps.preview(root, text, [], {}, doc.pluginSource), /cannot run commands/)
  const input = { target: { kind: 'flow', origin: 'project', root, id: 'archive' } as const,
    source: doc.source, expected: null, pluginSource: doc.pluginSource }
  const preview = await plane.preview(input)
  assert.ok(preview.token, JSON.stringify(preview.issues))
  assert.equal((await plane.apply(preview.token)).state, 'applied')
  assert.equal(await readFile(join(root, '.harnessdesk/flows/archive.yml'), 'utf8'), text)
  assert.equal(plugins.rows()[0]?.source, text)
  assert.equal((await catalogue.resolve(root, 'archive')).source, text)
})
