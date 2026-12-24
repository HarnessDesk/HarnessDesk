import assert from 'node:assert/strict'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setConsentPort } from '@harnessdesk/cordis-host'
import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { filesPlugin } from '@harnessdesk/plugins'
import { runtimeId, sessionId, type ConsentMode, type ScopeQuery, type ToolResult } from '@harnessdesk/protocol'

import { GatedRegistry, type HeldQuestion } from '../src/ceilings/gate.js'
import { ConsentGate, type HeldAnswer } from '../src/consent/gate.js'
import { ConsentRecordLog } from '../src/consent/store.js'
import { Host, StateStore } from '../src/index.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A plugin's call to another plugin's tool, through the desk's own gate: the
 * hooks an agent's call meets, the project's setting for a step, the card and
 * both records of it. Who may call what at all is `extension-host`'s, and
 * tested there.
 */

const word = `
export const plugin = { name: 'word-count', inject: ['tools', 'hooks'], apply(ctx) {
  const inputSchema = { type: 'object', properties: {} }
  ctx.tools.register({ name: 'publish_count', description: 'Publishes.', inputSchema, action: 'publish', execute: (_args, _scope, consent) => 'published (' + consent.mode + ')' })
  ctx.tools.register({ name: 'publish_midway', description: 'Publishes after some work.', inputSchema, execute: async () => {
    const step = { action: 'publish', details: { build: '42' } }
    const answer = await ctx.consent.request(step)
    return answer.answer + ' ' + (answer.token ? await ctx.consent.use(answer.token, step) : false)
  } })
  ctx.hooks.register({ event: 'preToolUse', match: ['read_file'], handle: ({ arguments: args }) => args.path === 'private.txt' ? { decision: 'deny', reason: 'Not that one.' } : undefined })
} }
`
const release = `
export const plugin = { name: 'release', inject: ['tools'], apply(ctx) {
  ctx.tools.register({ name: 'use', description: 'Uses another plugin.', inputSchema: { type: 'object', properties: {} },
    execute: async ({ plugin, tool, args }) => { const answer = await ctx.plugins.call(plugin, tool, args); return answer.ok ? answer.content[0].text : 'Refused: ' + answer.error } })
} }
`

const desk = async (t: TestContext, answer: () => HeldAnswer = () => 'allowed') => {
  const dir = await realpath(tempDir('hd-plugin-calls-'))
  const project = join(dir, 'project'), store = join(dir, 'plugins')
  await mkdir(project)
  await writeFile(join(project, 'notes.txt'), 'one two three')
  await writeFile(join(project, 'private.txt'), 'four')
  const extensions = new SupervisedExtensionHost(new ExtensionKernel({ proposedApiAllowed: () => true }), {
    invokeTimeoutMs: 10_000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true,
  })
  const host = new Host({ state: new StateStore(join(dir, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  const record = new ConsentRecordLog(join(dir, 'record'))
  const asked: HeldQuestion[] = []
  const policy = { mode: 'act' as ConsentMode }
  const gate = new ConsentGate({
    policy: { modeFor: async () => policy.mode, standing: async () => true } as never,
    record, projectOf: async () => project, formatTime: String,
    ask: async (_caller, question) => { asked.push(question); return answer() },
  })
  setConsentPort(gate)
  const gated = new GatedRegistry(extensions, () => null, { consent: () => gate, live: () => true, signalFor: () => new AbortController().signal })
  extensions.setPluginCallGate({ invoke: (id, args, scope) => gated.invokePluginTool(id, args, scope), record: (call) => host.recordPluginCall(call) })
  extensions.setWorkspace({ root: project, branch: null })
  t.after(async () => { setConsentPort(null); await host.dispose(); await extensions.dispose() })

  await extensions.loadBuiltin(filesPlugin)
  await extensions.loadInstalledPlugins()
  for (const [id, code, manifest] of [
    ['word-count', word, { name: 'Word count', permissions: {}, proposedApi: ['consent'], offers: ['publish_count', 'publish_midway'], actions: [{ id: 'publish', sentence: 'Publish build 42', undoable: true, fromNowOn: true }] }],
    ['release', release, { name: 'Release', permissions: { calls: ['files/read_file', 'files/delete_file', 'word-count/publish_count', 'word-count/publish_midway'] }, proposedApi: ['plugins'] }],
  ] as const) {
    const from = join(dir, id)
    await mkdir(from)
    await writeFile(join(from, 'index.js'), code)
    await writeFile(join(from, 'package.json'), '{"type":"module"}')
    await writeFile(join(from, 'harnessdesk.plugin.json'), JSON.stringify({ id, version: '1.0.0', main: './index.js', ...manifest }))
    await extensions.installPlugin(from, (await extensions.inspectPlugin(from)).manifestDigest)
  }
  const scope: ScopeQuery = { runtime: runtimeId('fake'), sessionId: sessionId('chat'), workspaceRoot: project }
  const invoke = (name: string, args: unknown = {}): Promise<ToolResult> => {
    const tool = gated.list('tool', scope).find((entry) => entry.name === name)
    assert.ok(tool, `tool ${name}`)
    return gated.invokeTool(tool.id, args, scope)
  }
  const said = async (name: string, args?: unknown): Promise<string> => {
    const result = await invoke(name, args)
    return result.ok ? result.content.map((part) => part.type === 'text' ? part.text : '').join('') : result.error
  }
  const use = (plugin: string, tool: string, args: unknown = {}): Promise<string> => said('use', { plugin, tool, args })
  const audited = async () => (await host.call('audit/query', {})).filter((entry) => entry.kind === 'plugin/call')
  return { dir, project, host, record, asked, policy, said, use, audited }
}

test('a plugin reads a file with a built-in’s tool, a hook on that tool still says no, and both calls are on record', async (t) => {
  const d = await desk(t)
  assert.equal(await d.use('files', 'read_file', { path: 'notes.txt' }), 'one two three')
  assert.match(await d.use('files', 'read_file', { path: 'private.txt' }), /Not that one\./)
  assert.match(await d.use('files', 'delete_file'), /does not offer delete_file to other plugins/)
  assert.match(await d.use('files', 'read_file', { path: '../word-count/index.js' }), /^Refused: /, 'the built-in’s own limits hold')

  const calls = await d.audited()
  assert.deepEqual(calls.map((entry) => [entry.name, entry.op, entry.status]).sort(), [
    ['release', 'files/delete_file', 'refused'], ['release', 'files/read_file', 'answered'],
    ['release', 'files/read_file', 'failed'], ['release', 'files/read_file', 'failed'],
  ])
  assert.ok(calls.every((entry) => entry.sessionId === 'chat' && entry.cwd === d.project))
  assert.doesNotMatch(JSON.stringify(calls), /notes\.txt|private\.txt|one two three/, 'what was asked and answered is not kept')
})

test('“Act” was said of the plugin whose step it is: a call from another one is asked about every time, by name', async (t) => {
  let answer: HeldAnswer = 'allowed'
  const d = await desk(t, () => answer)
  // For an agent, the project's setting answers.
  assert.match(await d.said('publish_count'), /^published \(act\)/)
  assert.equal(d.asked.length, 0)

  for (const tool of ['publish_count', 'publish_midway']) {
    d.asked.length = 0
    answer = 'allowed'
    assert.equal(await d.use('word-count', tool), tool === 'publish_count' ? 'published (act)' : 'yes true')
    assert.match(await d.use('word-count', tool), /published|yes/)
    assert.equal(d.asked.length, 2, `${tool}: a yes is for one call`)
    assert.match(d.asked[0]!.reason ?? '', /^Asked by Release, through Word count\./)
    assert.deepEqual(d.asked[0]!.options?.map((option) => option.id), ['allow', 'refuse'], 'no “From now on”')
    answer = 'refused'
    assert.match(await d.use('word-count', tool), /Refused|^no false/)
  }
  const last = (await d.record.recent()).at(-1)
  assert.deepEqual([last?.plugin, last?.callingPlugin, last?.answer], ['word-count', 'release', 'no'])
})

test('Off and a dry run hold for a call from another plugin too', async (t) => {
  const d = await desk(t)
  d.policy.mode = 'off'
  assert.match(await d.use('word-count', 'publish_count'), /^Refused: /)
  d.policy.mode = 'observe'
  assert.match(await d.use('word-count', 'publish_count'), /^published \(observe\)/)
  assert.equal(d.asked.length, 0)
})
