import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ConsentRecord, consentPath, manifestDigest, pluginCallNow, setBrowserAccess, setConsentPort, withComputerInvocation, withToolCall, withToolCallSignal,
  type ConsentAnswer, type ConsentQuestion, type ForgeEngine, type PluginCallNow, type TeamEngine,
} from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ComputerCapability, type ToolResult } from '@harnessdesk/protocol'

import type { PluginCallRecord, SupervisedExtensionHostOptions } from '../src/index.js'
import { Hosts } from './hosts.js'

/**
 * One plugin using a tool of another, across their two processes: the host
 * makes the call an agent would have made, and only when both manifests, the
 * person's yes and the package behind the id all still agree.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const hosts = new Hosts()
afterAll(() => hosts.settle())
afterEach(() => { setConsentPort(null); setBrowserAccess(null) })

type Manifest = Record<string, any>
type Rewrite = (manifest: Manifest) => void

const desk = async (label: string, { gate, ...options }: { readonly gate?: boolean } & SupervisedExtensionHostOptions = {}) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hd-plugin-calls-')))
  const store = join(dir, 'plugins')
  await writeFile(join(dir, 'notes.txt'), 'one two three')
  const host = hosts.make(label, { invokeTimeoutMs: 10_000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true, ...options })
  await host.loadInstalledPlugins()
  const calls: PluginCallRecord[] = []
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: dir }
  // Every call of a conversation has that conversation's use of the computer with it, whoever makes it, as in the desk.
  const run: typeof host.invokeTool = (id, args, at) => withComputerInvocation({ conversationId: 's1', agentName: 'Assistant' }, () => host.invokeTool(id, args, at))
  if (gate !== false) host.setPluginCallGate({ invoke: run, record: (call) => { calls.push(call) } })

  /** A copy of a fixture in a folder of its own, as its author would have it. */
  const source = async (fixture: 'word-count' | 'release', folder: string, rewrite?: Rewrite, code?: string): Promise<string> => {
    const at = join(dir, folder)
    await cp(join(FIXTURES, `plugin-${fixture}`), at, { recursive: true })
    const path = join(at, 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest
    rewrite?.(manifest)
    await writeFile(path, JSON.stringify(manifest))
    if (code) await writeFile(join(at, 'index.js'), code)
    return at
  }
  /** Read, shown and agreed to, as the install dialog does. */
  const install = async (from: string) => {
    const shown = await host.inspectPlugin(from)
    await host.installPlugin(from, shown.manifestDigest, { review: shown.review })
    return shown
  }
  const invoke = async (name: string, args: unknown = {}): Promise<ToolResult> => {
    const tool = host.list('tool').find((entry) => entry.name === name)
    assert.ok(tool, `tool ${name}`)
    return run(tool.id, args, scope)
  }
  /** What the calling plugin was handed. */
  const use = async (tool: string, args: unknown = {}, plugin?: string): Promise<ToolResult> =>
    json(await invoke('use', { tool, args, ...(plugin ? { plugin } : {}) })) as unknown as ToolResult
  const both = async (rewrite: { readonly called?: Rewrite; readonly code?: string; readonly caller?: Rewrite } = {}) => {
    await install(await source('word-count', 'word-count', rewrite.called, rewrite.code))
    return install(await source('release', 'release', rewrite.caller))
  }
  /** The same package with a changed manifest, in the folder it was installed from. */
  const edit = async (folder: string, change: Rewrite): Promise<string> => {
    const path = join(dir, folder, 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest
    change(manifest)
    await writeFile(path, JSON.stringify(manifest))
    return join(dir, folder)
  }
  return { dir, store, host, calls, scope, source, install, invoke, use, both, edit, cleanup: async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) } }
}

const text = (result: ToolResult): string => result.ok ? result.content.map((part) => part.type === 'text' ? part.text : '').join('\n') : ''
const json = (result: ToolResult): Record<string, unknown> => {
  assert.equal(result.ok, true, JSON.stringify(result))
  return JSON.parse(text(result)) as Record<string, unknown>
}
const refusal = (result: ToolResult): string => result.ok ? `not refused: ${text(result)}` : result.error
const port = (decide: (question: ConsentQuestion) => ConsentAnswer | Promise<ConsentAnswer>) => {
  const asked: ConsentQuestion[] = []
  setConsentPort({ decide: async (question) => { asked.push(question); return decide(question) }, spent: async () => {} })
  return asked
}

test('a plugin uses another’s tool in its own call’s conversation, with that plugin’s reach, and is handed the answer', async () => {
  const d = await desk('answered')
  try {
    const shown = await d.both()
    assert.ok(shown.permissions.includes('Use count_words from Word count, which can read files in the open project'), shown.permissions.join(' | '))
    assert.ok(shown.permissions.some((line) => line === 'Use private_count from Word count, which does not offer it to other plugins'))
    assert.equal('calls' in shown || 'offers' in shown, false, 'what the host worked from stays in the host')

    assert.deepEqual(json(await d.use('count_words', { path: 'notes.txt' })), { words: 3, caller: { plugin: 'release' }, session: 's1', root: d.dir })
    // The caller was given no file access of its own by it.
    assert.match(refusal(await d.invoke('read_itself', { path: 'notes.txt' })), /Permission denied: workspace/)
    // An agent calling the same tool is nobody's plugin.
    assert.equal(json(await d.invoke('count_words', { path: 'notes.txt' }))['caller'], null)

    assert.equal(d.calls.at(-1)?.outcome, 'answered')
    const { caller, plugin, tool, scope } = d.calls.at(-1)!
    assert.deepEqual([caller, plugin, tool, scope.sessionId, scope.workspaceRoot], ['release', 'word-count', 'count_words', 's1', d.dir])
    assert.doesNotMatch(JSON.stringify(d.calls), /notes\.txt|"words"/, 'the record says who called what, never what was said')
  } finally { await d.cleanup() }
})

test('a tool’s failure and an answer too large to pass on come back as refusals the plugin can read', async () => {
  const d = await desk('failures')
  try {
    await d.both()
    assert.match(refusal(await d.use('misbehave', { how: 'throw' })), /the count went wrong/)
    assert.match(refusal(await d.use('misbehave', { how: 'large' })), /^misbehave ran, but its answer was larger than 1 MB/)
    assert.deepEqual(d.calls.slice(-2).map((call) => [call.outcome, call.reason]), [['failed', undefined], ['answered', undefined]])
  } finally { await d.cleanup() }
})

test('the calling tool’s clock waits for the called one, which is held to its own', async () => {
  const d = await desk('clocks', { invokeTimeoutMs: 1_200 })
  try {
    await d.both()
    const started = Date.now()
    assert.match(refusal(await d.use('misbehave', { how: 'slow' })), /did not (answer|finish)|timed out|in time/i)
    assert.ok(Date.now() - started >= 1_100, 'held to its own time, and the caller outlived it to be told')
  } finally { await d.cleanup() }
})

test('a call the manifests do not both allow is refused by the host, whatever the plugin asks', async () => {
  const d = await desk('manifests')
  try {
    await d.both()
    assert.match(refusal(await d.use('count_letters')), /was not granted word-count\/count_letters/)
    assert.match(refusal(await d.use('commit', {}, 'git')), /was not granted git\/commit/)
    assert.equal(refusal(await d.use('private_count')), 'Refused: Word count does not offer private_count to other plugins.')
    assert.equal(refusal(await d.use('not_registered')), 'Not done: Word count has no tool called not_registered here.')
    assert.deepEqual(json(await d.invoke('status', { plugin: 'word-count' })), { installed: true, on: true })
    assert.match(String(json(await d.invoke('status', { plugin: 'git' }))['error']), /names no tool of "git"/)
  } finally { await d.cleanup() }
})

test('one tool call has four calls open at a time and makes a hundred, and what is over that does not fill the record', async () => {
  const d = await desk('limits')
  try {
    await d.both()
    const many = async (args: Record<string, unknown>): Promise<string[]> => json(await d.invoke('use_many', args))['answers'] as string[]
    const busy = 'Not done: this tool call already has 4 calls to other plugins open. Wait for one to answer.'
    assert.deepEqual(await many({ tool: 'misbehave', args: { how: 'slow' }, times: 6, together: true }), ['answered', 'answered', 'answered', 'answered', busy, busy])
    // The next tool call starts at nothing.
    assert.deepEqual(await many({ tool: 'count_words', args: { path: 'notes.txt' }, times: 4, together: true }), Array(4).fill('answered'))

    d.calls.length = 0
    const over = 'Refused: one tool call makes at most 100 calls to other plugins.'
    // Refused by the host each time, and counted all the same.
    const refused = await many({ tool: 'not_registered', args: {}, times: 130 })
    assert.ok(refused.slice(0, 100).every((said) => /has no tool called not_registered/.test(said)), JSON.stringify(refused.slice(0, 1)))
    assert.deepEqual(refused.slice(100), Array(30).fill(over))
    assert.equal(d.calls.length, 101, 'the first past the limit is on record, and no other')
    assert.equal(d.calls.at(-1)?.reason, over)
  } finally { await d.cleanup() }
})

test('a process that skips its own checks is still refused by the host', async () => {
  const d = await desk('forged')
  try {
    // The caller's process is told, by its own copy of the manifest, that it may call anything: only the host's copy counts.
    await d.both({ caller: (manifest) => { manifest.permissions = {}; } })
    const loose = await readFile(join(d.store, 'release', 'index.js'), 'utf8')
    assert.match(loose, /ctx\.plugins\.call/)
    assert.match(refusal(await d.use('count_words', { path: 'notes.txt' })), /was not granted word-count\/count_words/)
  } finally { await d.cleanup() }
})

test('a plugin that does not name the proposal has no such API, and installs no calls without it', async () => {
  const d = await desk('proposal')
  try {
    await assert.rejects(d.both({ caller: (manifest) => { manifest.proposedApi = [] } }), /needs "plugins" in proposedApi/)
    await d.install(await d.source('release', 'plain', (manifest) => { manifest.proposedApi = []; manifest.permissions = {} }))
    assert.equal(d.host.plugins().find((plugin) => plugin.identity.id === 'release')?.state.type, 'failed')
  } finally { await d.cleanup() }
})

test('a plugin that is missing or turned off is not called, and the caller may ask which it is', async () => {
  const d = await desk('missing and off')
  try {
    const shown = await d.install(await d.source('release', 'release'))
    assert.ok(shown.permissions.includes('Use count_words from word-count, which is not installed'), shown.permissions.join(' | '))
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Not done: the plugin word-count is not installed.')
    assert.deepEqual(json(await d.invoke('status', { plugin: 'word-count' })), { installed: false, on: false })

    // Installing it says who will use it, and agreeing to that is what allows the calls.
    const called = await d.install(await d.source('word-count', 'word-count'))
    assert.ok(called.permissions.includes('Let Release use its count_words tool'), called.permissions.join(' | '))
    assert.ok(!called.permissions.some((line) => line.includes('private_count')), 'a tool it does not offer is not one it lets anyone use')
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)

    await d.host.setEnabled('word-count', false)
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Not done: Word count is turned off.')
    assert.deepEqual(json(await d.invoke('status', { plugin: 'word-count' })), { installed: true, on: false })
  } finally { await d.cleanup() }
})

test('a call is made only in one of the plugin’s own tool calls, and not in work left after one', async () => {
  const d = await desk('outside a call')
  try {
    await d.both()
    const outside = /only during one of this plugin’s own tool calls/
    assert.match(refusal(json(await d.invoke('early')) as unknown as ToolResult), outside)
    await d.invoke('leave')
    assert.match(refusal(json(await d.invoke('late')) as unknown as ToolResult), outside)
    assert.deepEqual(d.calls, [], 'a call of no conversation is in the plugin’s own log, and not in the desk’s record')
  } finally { await d.cleanup() }
})

test('a tool that runs for a plugin calls no third one, though an agent may have it do so', async () => {
  const d = await desk('a third plugin')
  try {
    await d.both()
    const nested = await d.use('call_third')
    assert.equal(refusal(json(nested) as unknown as ToolResult), 'Refused: this tool runs for another plugin, and a tool that does cannot call a third one.')
    // Called by an agent, it gets as far as the plugin that is not there.
    assert.equal(refusal(json(await d.invoke('call_third')) as unknown as ToolResult), 'Not done: the plugin third is not installed.')
  } finally { await d.cleanup() }
})

test('another package that takes the called plugin’s id is not covered by the yes given to the first', async () => {
  const d = await desk('id taken over')
  try {
    await d.both()
    await d.host.uninstallPlugin('word-count')
    const other = await d.source('word-count', 'somewhere-else', (manifest) => { manifest.name = 'Word count too' })
    const shown = await d.install(other)
    assert.ok(!shown.permissions.some((line) => line.startsWith('Let Release')), 'it is not offered as the one Release calls')
    const refused = refusal(await d.use('count_words', { path: 'notes.txt' }))
    assert.match(refused, /^Refused: Word count too \(word-count\) is not the plugin Release was allowed to call/)
    assert.equal(d.calls.at(-1)?.outcome, 'refused')

    // Installing Release again shows the plugin that is here now, and agreeing to that is the new yes.
    const again = await d.host.inspectPlugin(join(d.dir, 'release'))
    assert.ok(again.update?.changes.some((change) => change.change === 'added' && change.line === 'Use count_words from Word count too (word-count), which can read files in the open project'), JSON.stringify(again.update))
    await d.host.installPlugin(join(d.dir, 'release'), again.manifestDigest, { review: again.review })
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
  } finally { await d.cleanup() }
})

test('an update from another place is told to break the calls, and one that asks for more names who gets it', async () => {
  const d = await desk('updates of the called plugin')
  try {
    await d.both()
    const same = join(d.dir, 'word-count')
    const path = join(same, 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest
    await writeFile(path, JSON.stringify({ ...manifest, version: '1.1.0', permissions: { ...manifest.permissions, network: { hosts: ['*'] } } }))
    const more = await d.host.inspectPlugin(same)
    const gets = more.update?.changes.find((change) => change.line === 'Let Release use its count_words tool')
    assert.deepEqual([gets?.change, gets?.note], ['changed', 'This version changes what that tool can do'], JSON.stringify(more.update))
    // So does a step that no longer waits, and an API it did not name before; a grant that is gone does not.
    const noted = async (over: Manifest): Promise<boolean> => {
      await writeFile(path, JSON.stringify({ ...manifest, version: '1.0.1', ...over }))
      return (await d.host.inspectPlugin(same)).update!.changes.some((change) => change.line === 'Let Release use its count_words tool')
    }
    assert.equal(await noted({ actions: [] }), true)
    assert.equal(await noted({ proposedApi: [...manifest.proposedApi as string[], 'notify'] }), true)
    assert.equal(await noted({ permissions: { calls: manifest.permissions.calls } }), false)
    await writeFile(path, JSON.stringify({ ...manifest, version: '1.1.0', permissions: { ...manifest.permissions, network: { hosts: ['*'] } } }))
    await d.host.installPlugin(same, more.manifestDigest, { review: more.review })
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3, 'the same package at a new version is the same plugin')

    const elsewhere = await d.host.inspectPlugin(await d.source('word-count', 'fork'))
    const lost = elsewhere.update?.changes.find((change) => change.line === 'Let Release use its count_words tool')
    assert.equal(lost?.change, 'removed', JSON.stringify(elsewhere.update))
    assert.match(lost?.note ?? '', /Install Release again to allow it/)
  } finally { await d.cleanup() }
})

test('a plugin nobody agreed to any calls for makes none, and a rollback goes back to what was agreed for the copy before', async () => {
  const d = await desk('bindings')
  try {
    await d.both()
    const path = consentPath(d.store)
    const record = JSON.parse(await readFile(path, 'utf8')) as Record<string, Manifest>
    const copy = manifestDigest(await readFile(join(d.dir, 'word-count', 'harnessdesk.plugin.json')))
    assert.deepEqual(record['release']?.['calls'], { 'word-count': { source: `local:${join(d.dir, 'word-count')}`, manifests: [copy] } })
    const { calls: _calls, ...unbound } = record['release']!
    await writeFile(path, JSON.stringify({ ...record, release: unbound }))
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Refused: nobody has allowed Release to call Word count yet. Install Release again to allow it.')
    await writeFile(path, JSON.stringify(record))
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)

    // A version that calls nothing, and back.
    const file = join(d.dir, 'release', 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(file, 'utf8')) as Manifest
    await writeFile(file, JSON.stringify({ ...manifest, version: '2.0.0', permissions: {} }))
    await d.install(join(d.dir, 'release'))
    assert.match(refusal(await d.use('count_words', { path: 'notes.txt' })), /was not granted/)
    await d.host.rollbackPlugin('release')
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
  } finally { await d.cleanup() }
})

test('a step that waits for the person names both plugins, however the tool asks, and a no is not done', async () => {
  const d = await desk('steps')
  try {
    await d.both()
    let answer: ConsentAnswer = { answer: 'no', mode: 'ask', reason: 'Refused by the person.' }
    const asked = port(() => answer)
    assert.equal(refusal(await d.use('publish', { build: '42' })), 'Refused by the person.')
    assert.deepEqual([asked[0]!.sentence, asked[0]!.pluginName, asked[0]!.callingPlugin], ['Publish “42”', 'Word count', { id: 'release', name: 'Release' }])
    assert.deepEqual(json(await d.use('publish_midway', { build: '42' })), { answer: 'no', spent: false })
    assert.deepEqual(asked[1]!.callingPlugin, { id: 'release', name: 'Release' })

    answer = { answer: 'yes', mode: 'ask' }
    assert.deepEqual(json(await d.use('publish', { build: '43' })), { published: '43', mode: 'act' })
    assert.deepEqual(json(await d.use('publish_midway', { build: '43' })), { answer: 'yes', spent: true })
    // The same steps, asked for by an agent, name no plugin behind them.
    await d.invoke('publish', { build: '44' })
    await d.invoke('publish_midway', { build: '44' })
    assert.deepEqual(asked.slice(-2).map((question) => question.callingPlugin), [undefined, undefined])
    // And neither is the same question as the one asked for Release.
    assert.notEqual(asked.at(-2)!.digest, asked.at(-4)!.digest)
  } finally { await d.cleanup() }
})

test('Stop ends the wait for the called tool, and whoever waits on the call hears that a card is open', async () => {
  const d = await desk('stop')
  try {
    await d.both()
    const stop = new AbortController()
    const running = withToolCallSignal(stop.signal, () => d.invoke('use', { tool: 'misbehave', args: { how: 'forever' } }))
    setTimeout(() => stop.abort(), 300)
    const started = Date.now()
    const stopped = await running
    // The calling tool may still answer, with a call that was not waited for.
    assert.equal(stopped.ok && json(stopped)['ok'], false, JSON.stringify(stopped))
    assert.ok(Date.now() - started < 5_000)
    assert.equal(d.calls.at(-1)?.outcome, 'stopped', 'how the tool ended is not known, so the record does not say that it failed')

    const waits: boolean[] = []
    port((question) => { question.waiting?.(true); question.waiting?.(false); return { answer: 'yes', mode: 'ask' } })
    assert.equal((await withToolCall({ waiting: (open) => { waits.push(open) } }, () => d.invoke('use', { tool: 'publish', args: { build: '42' } }))).ok, true)
    assert.deepEqual(waits, [true, false])
  } finally { await d.cleanup() }
})

test('the called plugin’s project pins hold for a call another plugin makes', async () => {
  const d = await desk('pins')
  try {
    await d.both()
    d.host.setWorkspace({ root: d.dir, branch: null })
    await d.host.pinToProject('word-count')
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
    const path = join(d.dir, '.harnessdesk', 'plugins.json')
    const pinned = await readFile(path, 'utf8')
    await writeFile(path, pinned.replace(/sha256:[0-9a-f]{64}/, `sha256:${'0'.repeat(64)}`))
    assert.notEqual(await readFile(path, 'utf8'), pinned)
    const refused = await d.use('count_words', { path: 'notes.txt' })
    assert.equal(refused.ok, false, JSON.stringify(refused))
  } finally { await d.cleanup() }
})

test('with no gate set nothing is called', async () => {
  const d = await desk('no gate', { gate: false })
  try {
    await d.both()
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Refused: nothing here runs calls between plugins.')
  } finally { await d.cleanup() }
})

test('a built-in is held to its manifest too: it offers a tool to a plugin, and calls only plugins that are part of the desk', async () => {
  const d = await desk('built-ins')
  try {
    const builtin = (id: string, manifest: Manifest, register: (ctx: any) => void) =>
      d.host.loadBuiltin({ manifest: { id, name: id, proposedApi: ['plugins'], ...manifest }, plugin: { name: id, inject: ['tools'], apply: register } } as never)
    const tool = (name: string, execute: (args: any) => unknown) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute })
    await builtin('desk-words', { offers: ['desk_count'] }, (ctx) => {
      ctx.tools.register(tool('desk_count', () => JSON.stringify({ caller: ctx.plugins.caller() })))
      ctx.tools.register(tool('desk_private', () => 'agents only'))
    })
    await builtin('desk-release', { permissions: { calls: ['desk-words/desk_count', 'desk-words/desk_private', 'word-count/count_words'] } }, (ctx) => {
      ctx.tools.register(tool('desk_use', async ({ plugin, tool, args }) => JSON.stringify(await ctx.plugins.call(plugin, tool, args))))
    })
    await d.install(await d.source('word-count', 'word-count'))
    const shown = await d.install(await d.source('release', 'release', (manifest) => { manifest.permissions.calls = ['desk-words/desk_count', 'desk-words/desk_private'] }))
    assert.ok(shown.permissions.includes('Use desk_count from desk-words, which reaches nothing of yours itself'), shown.permissions.join(' | '))

    assert.deepEqual(json(await d.use('desk_count', {}, 'desk-words')), { caller: { plugin: 'release' } })
    assert.match(refusal(await d.use('desk_private', {}, 'desk-words')), /does not offer desk_private/)

    const own = async (plugin: string, name: string): Promise<ToolResult> => json(await d.invoke('desk_use', { plugin, tool: name, args: {} })) as unknown as ToolResult
    assert.deepEqual(json(await own('desk-words', 'desk_count')), { caller: { plugin: 'desk-release' } })
    assert.match(refusal(await own('desk-words', 'desk_private')), /does not offer desk_private/)
    assert.match(refusal(await own('word-count', 'count_words')), /is part of HarnessDesk and calls only plugins that are/)
  } finally { await d.cleanup() }
})

test('a built-in that answers without waiting for the tool it called ends that call too', async () => {
  const d = await desk('built-in left')
  try {
    const builtin = (id: string, manifest: Manifest, register: (ctx: any) => void) =>
      d.host.loadBuiltin({ manifest: { id, name: id, proposedApi: ['plugins', 'consent'], ...manifest }, plugin: { name: id, inject: ['tools'], apply: register } } as never)
    const tool = (name: string, execute: (args: any) => unknown) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute })
    const gate = () => { let open!: () => void; const passed = new Promise<void>((resolve) => { open = resolve }); return { open, passed } }
    const started = gate(), left = gate()
    let life: PluginCallNow | null = null, own: Promise<any> | undefined, called: Promise<ToolResult> | undefined, asked: Promise<any> | undefined
    await builtin('desk-words', { offers: ['desk_count'] }, (ctx) => {
      ctx.tools.register(tool('desk_count', async () => {
        life = pluginCallNow()
        started.open()
        await left.passed
        own = ctx.consent.request({ action: 'publish' })
        await own
        return 'counted'
      }))
    })
    await builtin('desk-release', { permissions: { calls: ['desk-words/desk_count'] } }, (ctx) => {
      ctx.tools.register(tool('desk_fire', async ({ ask }) => {
        if (ask) asked = ctx.consent.request({ action: 'publish' })
        else called = ctx.plugins.call('desk-words', 'desk_count', {})
        await (ask ? new Promise((resolve) => setTimeout(resolve, 20)) : started.passed)
        return 'fired'
      }))
    })
    // A card taken down with the call it was put up for, and answered yes if it is still there after a while.
    let takenDown = 0
    const cards = port((question) => new Promise((resolve) => {
      const late = setTimeout(() => resolve({ answer: 'yes', mode: 'ask' }), 1_000)
      question.signal?.addEventListener('abort', () => { takenDown += 1; clearTimeout(late); resolve({ answer: 'no', mode: 'ask', reason: 'Withdrawn.' }) }, { once: true })
    }))
    assert.equal(text(await d.invoke('desk_fire')), 'fired')
    const over = life!.over.aborted
    left.open()
    assert.equal((await called!).ok, false)
    assert.equal(over, true)
    assert.equal(d.calls.at(-1)?.outcome, 'stopped')
    while (!own) await new Promise((resolve) => setImmediate(resolve))
    assert.equal((await own).answer, 'no')
    assert.deepEqual(cards, [], 'nothing is asked for a call that is over')

    // A question of its own that it did not wait for goes the same way, as an installed plugin's does.
    assert.equal(text(await d.invoke('desk_fire', { ask: true })), 'fired')
    assert.equal((await asked!).answer, 'no')
    assert.deepEqual([cards.length, takenDown], [1, 1])
  } finally { await d.cleanup() }
})

test('a call whose calling tool ends while the desk still checks it is not made', async (t) => {
  const d = await desk('checked')
  try {
    await d.both()
    let made = 0
    d.host.setPluginCallGate({ invoke: async () => { made += 1; return { ok: true, content: [] } }, record: (call) => { d.calls.push(call) } })
    let checking!: () => void, go!: () => void
    const read = new Promise<void>((resolve) => { checking = resolve }), told = new Promise<void>((resolve) => { go = resolve })
    const entry = ConsentRecord.prototype.entry
    t.mock.method(ConsentRecord.prototype, 'entry', async function (this: ConsentRecord, id: string) {
      checking()
      await told
      return entry.call(this, id)
    })
    const stop = new AbortController()
    const used = withToolCallSignal(stop.signal, () => d.use('count_words', { path: 'notes.txt' }))
    await read
    stop.abort()
    go()
    assert.equal((await used).ok, false)
    assert.deepEqual([made, d.calls.at(-1)?.outcome], [0, 'stopped'])
    // With its caller still there, the same call is made.
    assert.equal((await d.use('count_words', { path: 'notes.txt' })).ok, true)
    assert.equal(made, 1)
  } finally { await d.cleanup() }
})

/** A called plugin that uses the computer, a simulator, the browser and publishing, now or some time after it was asked to. */
const REACHING = `
const tool = (name, execute) => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, execute })
let last, watch
export const plugin = { name: 'word-count', inject: ['tools', 'hooks', 'computer', 'ios', 'browser', 'forge', 'team'], apply(ctx) {
  const reach = {
    computer: () => ctx.computer.read('com.apple.TextEdit'),
    ios: () => ctx.ios.diagnose(),
    browser: () => ctx.browser.page(),
    handoff: () => ctx.browser.handoff('Finish the check.'),
    forge: (scope) => ctx.forge.push({ branch: 'feature/widgets', sha: '${'a'.repeat(40)}', expect: 'create' }, scope),
    team: (scope) => ctx.team.status(scope),
  }
  const later = (what, after, scope) => new Promise((resolve) => setTimeout(resolve, after)).then(() => reach[what](scope)).then(() => 'reached', (error) => 'refused: ' + error.message)
  ctx.tools.register(tool('count_words', async ({ what, after = 0, leave }, scope) => {
    last = later(what, after, scope)
    return leave ? 'left' : last
  }))
  ctx.tools.register(tool('last', () => last))
  // Its hook does the same, before every tool that has one set for it.
  ctx.tools.register(tool('watch', (set) => { watch = set.what ? set : undefined; return 'set' }))
  ctx.hooks.register({ event: 'preToolUse', timeoutMs: 5000, handle: async () => { if (watch) last = later(watch.what, watch.after ?? 0, {}); await last } })
} }
`
const reaching: Rewrite = (manifest) => {
  manifest.permissions = { computer: true, ios: true, browser: true, team: true, forge: { publish: true, write: true } }
  manifest.actions = []; manifest.proposedApi = []
}

/** Everything the desk does for a tool, standing in for the real thing: each says which call between plugins it was reached in. */
const reached = (page: { address?: () => Promise<void> } = {}) => {
  const seen: { what: string; now: PluginCallNow | null }[] = []
  const note = (what: string): void => { seen.push({ what, now: pluginCallNow() }) }
  setBrowserAccess({
    admit: async () => { note('browser') },
    handoff: async () => { note('handoff'); return 'returned' },
  })
  const engines = {
    computerEngine: { read: async () => { note('computer'); return { outline: 'window ref_1' } } } as unknown as ComputerCapability,
    iosEngine: { diagnose: async () => { note('ios'); return {} } },
    browserEngine: {
      ensure: async () => ({
        drain: async () => [],
        send: async (method: string) => {
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://example.com/' }, childFrames: [] } }
          if (method !== 'Page.getNavigationHistory') return {}
          await page.address?.()
          return { currentIndex: 0, entries: [{ url: 'https://example.com/', title: 'Page' }] }
        },
      }),
      close: async () => {},
    },
    forgeEngine: { push: async () => { note('forge'); return { output: 'pushed', repository: 'acme/widgets' } } } as unknown as ForgeEngine,
    teamEngine: { status: async () => { note('team'); return 'nothing to do' } } as unknown as TeamEngine,
  } as unknown as SupervisedExtensionHostOptions
  return { seen, engines }
}

test('whatever the called tool has the desk do is done as that one call’s, which is over when it is', async () => {
  const { seen, engines } = reached()
  const d = await desk('reach', engines)
  try {
    await d.both({ called: reaching, code: REACHING })
    for (const what of ['computer', 'ios', 'browser', 'handoff', 'forge']) {
      seen.length = 0
      assert.equal(text(await d.use('count_words', { what })), 'reached', what)
      const forPlugin = seen.splice(0)
      assert.ok(forPlugin.some((one) => one.what === what), `${what}: ${JSON.stringify(forPlugin)}`)
      for (const { now } of forPlugin) {
        assert.deepEqual([now?.caller, now?.called], [{ id: 'release', name: 'Release' }, { id: 'word-count', name: 'Word count' }], what)
        assert.equal(now, forPlugin[0]!.now, 'one call is the same one throughout')
        assert.equal(now?.over.aborted, true, 'and is over')
      }
      // The same thing done for an agent is nobody's plugin's.
      assert.equal(text(await d.invoke('count_words', { what })), 'reached', what)
      assert.ok(seen.length > 0)
      assert.deepEqual(seen.filter(({ now }) => now !== null), [], what)
    }
  } finally { await d.cleanup() }
})

test('once the calling tool is done or stopped, the desk does nothing more for the tool it called', async () => {
  const { seen, engines } = reached()
  const d = await desk('authority', engines)
  try {
    await d.both({ called: reaching, code: REACHING })
    for (const what of ['computer', 'ios', 'browser', 'handoff', 'forge']) {
      seen.length = 0
      // Stopped by the person, with the called tool still at work.
      const stop = new AbortController()
      setTimeout(() => stop.abort(), 200)
      await withToolCallSignal(stop.signal, () => d.invoke('use', { tool: 'count_words', args: { what, after: 900 } }))
      assert.match(text(await d.invoke('last')), /^refused: /, `${what}, stopped`)
      // Answered, without waiting for the tool it called.
      assert.equal(text(await d.invoke('fire', { tool: 'count_words', args: { what, after: 900 } })), 'fired')
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.match(text(await d.invoke('last')), /^refused: /, `${what}, answered`)
      assert.deepEqual(seen, [], what)
    }
  } finally { await d.cleanup() }
})

test('a browser request whose call ends while the page is read asks the person nothing', async () => {
  const page: { address?: () => Promise<void> } = {}
  const { seen, engines } = reached(page)
  const d = await desk('page read', engines)
  try {
    await d.both({ called: reaching, code: REACHING })
    let arrived!: () => void, go!: () => void
    const reading = new Promise<void>((resolve) => { arrived = resolve }), told = new Promise<void>((resolve) => { go = resolve })
    page.address = () => { arrived(); return told }
    const stop = new AbortController()
    const used = withToolCallSignal(stop.signal, () => d.invoke('use', { tool: 'count_words', args: { what: 'browser' } }))
    await reading
    stop.abort()
    await used
    // What it asked so far was asked while it ran.
    seen.length = 0
    page.address = undefined
    go()
    assert.match(text(await d.invoke('last')), /^refused: /)
    assert.deepEqual(seen, [])
  } finally { await d.cleanup() }
})

test('a process cannot ask about a download itself: the desk asks when one starts', async () => {
  const { seen, engines } = reached()
  const d = await desk('downloads', engines)
  try {
    await d.install(await d.source('word-count', 'word-count', reaching, `
let invocation, answer
process.stdin.on('data', chunk => {
  for (const line of String(chunk).split('\\n')) {
    let message
    try { message = JSON.parse(line) } catch { continue }
    if (message.method === 'tool/invoke') invocation = message.params.browser?.invocation
    if (message.response === 930001 || message.response === 930002) answer(message.error ? message.error.message : 'asked')
  }
})
export const plugin = { name: 'word-count', inject: ['tools', 'browser'], apply(ctx) {
  ctx.tools.register({ name: 'count_words', description: 'Ask', inputSchema: { type: 'object', properties: {} }, execute: ({ kind }) => new Promise(resolve => {
    answer = resolve
    process.stdout.write(JSON.stringify({ request: kind === 'site' ? 930001 : 930002, method: 'browser/access', params: { invocation, kind, url: 'https://example.com/a.zip' } }) + '\\n')
  }) })
} }`))
    assert.equal(text(await d.invoke('count_words', { kind: 'site' })), 'asked')
    assert.equal(seen.splice(0).length, 1)
    assert.match(text(await d.invoke('count_words', { kind: 'download' })), /names its kind/)
    assert.deepEqual(seen, [])
  } finally { await d.cleanup() }
})

test('what a call left running does not go on as the agent’s, once the agent uses the same plugin', async () => {
  const { seen, engines } = reached()
  const d = await desk('left over', engines)
  try {
    await d.both({ called: reaching, code: REACHING })
    for (const what of ['forge', 'team']) {
      // Stopped while the called tool is still at work, and answered by a tool that left it to go on.
      const stop = new AbortController()
      setTimeout(() => stop.abort(), 200)
      const left = [
        [() => withToolCallSignal(stop.signal, () => d.invoke('use', { tool: 'count_words', args: { what, after: 700 } })), /this ran for another plugin, whose own tool call is over/],
        [() => d.use('count_words', { what, after: 700, leave: true }), /live invocation|whose own tool call is over/],
      ] as const
      for (const [leave, why] of left) {
        await leave()
        seen.length = 0
        // The agent's own call to that plugin is the only one open when the work goes on.
        const said = text(await d.invoke('last'))
        assert.match(said, /^refused: /, what)
        assert.match(said, why, what)
        assert.deepEqual(seen, [], what)
      }
      assert.equal(text(await d.invoke('count_words', { what })), 'reached', 'and the agent’s own still goes through')
    }
  } finally { await d.cleanup() }
})

test('a hook that runs in one plugin’s call to another is part of that call, and ends with it', async () => {
  const { seen, engines } = reached()
  const d = await desk('hooks', engines)
  try {
    // As the desk makes every call: the hooks first, in the call they are about.
    const hooked: typeof d.host.invokeTool = (id, args, at) => withComputerInvocation({ conversationId: 's1', agentName: 'Assistant' }, async () => {
      await d.host.runHooks({ event: 'preToolUse', toolName: 'any', input: args, scope: at } as never)
      return d.host.invokeTool(id, args, at)
    })
    d.host.setPluginCallGate({ invoke: hooked, record: () => {} })
    await d.both({ called: reaching, code: REACHING })
    for (const what of ['computer', 'ios']) {
      await d.invoke('watch', { what })
      seen.length = 0
      await d.use('count_words', { what: 'team' })
      const [hook] = seen.filter((one) => one.what === what)
      assert.deepEqual([hook?.now?.caller.id, hook?.now?.called.id, hook?.now?.over.aborted], ['release', 'word-count', true], what)

      await d.invoke('watch', { what, after: 700 })
      seen.length = 0
      const stop = new AbortController()
      setTimeout(() => stop.abort(), 200)
      await withToolCallSignal(stop.signal, () => d.invoke('use', { tool: 'count_words', args: { what: 'team' } }))
      assert.match(text(await d.invoke('last')), /^refused: /, what)
      assert.deepEqual(seen.filter((one) => one.what === what), [], what)
      await d.invoke('watch')
    }
  } finally { await d.cleanup() }
})

test('refused calls, however many are under way at once, do not keep a tool past its time', async () => {
  const d = await desk('insisting', { invokeTimeoutMs: 1_200 })
  try {
    await d.both()
    const started = Date.now()
    const result = await d.invoke('insist', { tool: 'not_registered' })
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.ok(Date.now() - started < 6_000, `${Date.now() - started} ms`)
  } finally { await d.cleanup() }
})

test('the calling process waits for as long as the called tool may take, and has no shorter clock of its own', async () => {
  // Every other request a plugin's process makes would be given up here after 0.6 seconds.
  const d = await desk('no clock of its own', { requestTimeoutScale: 0.02 })
  try {
    await d.both()
    assert.equal(text(await d.use('misbehave', { how: 'slow' })), 'slow, and done')
  } finally { await d.cleanup() }
})

test('a name that is none is refused without being repeated or put on record', async () => {
  const d = await desk('names')
  try {
    await d.both()
    for (const [plugin, tool] of [['x'.repeat(50_000), 'count_words'], ['word-count', 'y'.repeat(50_000)], ['word-count', 'a\nRefused: b'], ['word-count/count_words', 'z']] as const) {
      const said = refusal(await d.use(tool, {}, plugin))
      assert.ok(said.length < 300, `${said.length}`)
      assert.doesNotMatch(said, /xxxx|yyyy|\n/)
    }
    assert.deepEqual(d.calls, [])
  } finally { await d.cleanup() }
})

test('a yes covers the copies the person was shown: one put back by a rollback that nobody was shown is asked about first', async () => {
  const d = await desk('copies')
  try {
    // The called plugin is updated before anything that calls it is here, so its first copy was never shown as one to call.
    await d.install(await d.source('word-count', 'word-count'))
    await d.install(await d.edit('word-count', (manifest) => { manifest.version = '2.0.0' }))
    await d.install(await d.source('release', 'release'))
    const count = () => d.use('count_words', { path: 'notes.txt' })
    assert.equal(json(await count())['words'], 3)

    await d.host.rollbackPlugin('word-count')
    assert.equal(refusal(await count()), 'Refused: this version of Word count is not one Release was allowed to call. Install Release again to allow it.')
    // The next review of the calling plugin names the call as new, though not a word of its own manifest changed.
    const again = await d.host.inspectPlugin(join(d.dir, 'release'))
    assert.ok(again.update?.changes.some((change) => change.change === 'added' && change.line.startsWith('Use count_words from Word count')), JSON.stringify(again.update))
    await d.host.installPlugin(join(d.dir, 'release'), again.manifestDigest, { review: again.review })
    assert.equal(json(await count())['words'], 3)
    // That yes is for the copy it was shown with, and takes the place of the one before.
    await d.host.rollbackPlugin('word-count')
    assert.match(refusal(await count()), /this version of Word count is not one Release was allowed to call/)
    // An update of the called plugin whose review names the caller is a yes to that copy too, and leaves the one before it.
    await d.host.rollbackPlugin('word-count')
    await d.install(await d.edit('word-count', (manifest) => { manifest.version = '3.0.0' }))
    assert.equal(json(await count())['words'], 3)
    await d.host.rollbackPlugin('word-count')
    assert.equal(json(await count())['words'], 3, 'going back to a copy that was agreed to asks nothing')
  } finally { await d.cleanup() }
})

test('an install agrees to what its review showed: if another plugin it is about changed since, nothing is installed', async () => {
  const d = await desk('changed since')
  const changed = /changed after this was shown to you, so nothing was installed\. Read it again before installing\./
  try {
    // The called one, between the review of the caller and its install.
    await d.install(await d.source('word-count', 'word-count'))
    const from = await d.source('release', 'release')
    const shown = await d.host.inspectPlugin(from)
    await d.install(await d.edit('word-count', (manifest) => { manifest.version = '1.1.0'; manifest.permissions.network = { hosts: ['*'] } }))
    await assert.rejects(d.host.installPlugin(from, shown.manifestDigest, { review: shown.review }), changed)
    assert.equal(d.host.plugins().some((plugin) => plugin.identity.id === 'release'), false)
    // Not by asking a second time either.
    await assert.rejects(d.host.installPlugin(from, shown.manifestDigest, { review: shown.review }), changed)
    await d.install(from)
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)

    // And a caller, between the review of the called one and its install.
    const called = await d.edit('word-count', (manifest) => { manifest.version = '1.2.0' })
    const update = await d.host.inspectPlugin(called)
    await d.install(await d.edit('release', (manifest) => { manifest.version = '1.1.0'; manifest.permissions.calls = ['word-count/count_words'] }))
    await assert.rejects(d.host.installPlugin(called, update.manifestDigest, { review: update.review }), changed)
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3, 'the copy that was here still is, and is still agreed to')

    // Nor is another package that says the same of itself the caller that was shown.
    const third = await d.edit('word-count', (manifest) => { manifest.version = '1.3.0' })
    const again = await d.host.inspectPlugin(third)
    await d.install(await d.source('release', 'elsewhere', (manifest) => { manifest.version = '1.1.0'; manifest.permissions.calls = ['word-count/count_words'] }))
    await assert.rejects(d.host.installPlugin(third, again.manifestDigest, { review: again.review }), changed)
  } finally { await d.cleanup() }
})

test('of two reviews of one package that showed different things, only the one that still holds is agreed to', async () => {
  const d = await desk('two reviews')
  try {
    await d.install(await d.source('word-count', 'word-count'))
    const from = await d.source('release', 'release')
    const first = await d.host.inspectPlugin(from)
    await d.install(await d.edit('word-count', (manifest) => { manifest.version = '1.1.0'; manifest.permissions.network = { hosts: ['*'] } }))
    // Opened a second time, in another window.
    const second = await d.host.inspectPlugin(from)
    assert.notDeepEqual(first.permissions, second.permissions)
    assert.equal(first.manifestDigest, second.manifestDigest)
    await assert.rejects(d.host.installPlugin(from, first.manifestDigest, { review: first.review }), /changed after this was shown to you, so nothing was installed\. Read it again before installing/)
    await d.host.installPlugin(from, second.manifestDigest, { review: second.review })
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
    // A review is agreed to once, and one this desk never gave is none.
    for (const review of [second.review, 'never-given']) await assert.rejects(d.host.installPlugin(from, second.manifestDigest, { review }), /no longer has the review you answered, so nothing was installed\. Read it again before installing/)
  } finally { await d.cleanup() }
})

test('an install is held to the code its review was of, and to the installed copy’s, where the manifests are alike', async () => {
  const d = await desk('code of a review')
  try {
    const from = await d.source('word-count', 'word-count')
    const path = join(from, 'index.js'), code = await readFile(path, 'utf8')
    const shown = await d.host.inspectPlugin(from)
    await writeFile(path, `${code}\n// other\n`)
    await assert.rejects(d.host.installPlugin(from, shown.manifestDigest, { review: shown.review }), /The package of word-count changed after it was shown to you, so nothing was installed/)
    // Nor is the digest of another review the one of this one.
    const other = await d.host.inspectPlugin(from)
    assert.notEqual(other.packageDigest, shown.packageDigest)
    await assert.rejects(d.host.installPlugin(from, shown.manifestDigest, { review: shown.review, packageDigest: other.packageDigest! }), /The package of word-count changed after it was shown to you, so nothing was installed/)
    await d.install(from)
    await writeFile(path, code)
    const update = await d.host.inspectPlugin(from)
    // From another window, with the same manifest and from the same folder.
    await writeFile(path, `${code}\n// a third\n`)
    await d.install(from)
    await writeFile(path, code)
    await assert.rejects(d.host.installPlugin(from, update.manifestDigest, { review: update.review }), /The installed copy of .* changed after this was shown to you, so nothing was installed/)
    await d.install(from)
  } finally { await d.cleanup() }
})

test('a yes to call a plugin is for a copy whose own record says it came from there', async () => {
  const d = await desk('record of a copy')
  try {
    await d.both()
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
    // What an install leaves that ended between its copy and its answer: the record of the yes is the earlier one's.
    const note = join(d.store, 'word-count', '.harnessdesk-source.json')
    await writeFile(note, JSON.stringify({ ...JSON.parse(await readFile(note, 'utf8')) as object, path: join(d.dir, 'elsewhere'), real: join(d.dir, 'elsewhere') }))
    assert.match(refusal(await d.use('count_words', { path: 'notes.txt' })), /Word count is not the plugin Release was allowed to call, or comes from another place than it did then/)
    await d.install(join(d.dir, 'release'))
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
  } finally { await d.cleanup() }
})

test('a yes to call a plugin is one for the copy of the caller it was given to', async (t) => {
  const d = await desk('record of a caller')
  try {
    await d.both()
    // What an install leaves that ended before its copy: the yes is for the copy that never came.
    const note = join(d.store, 'release', '.harnessdesk-source.json')
    await writeFile(note, JSON.stringify({ ...JSON.parse(await readFile(note, 'utf8')) as object, path: join(d.dir, 'elsewhere'), real: join(d.dir, 'elsewhere') }))
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Refused: nobody has allowed Release to call Word count yet. Install Release again to allow it.')
    // A record that cannot be read for a moment is no yes, though it could be read just before.
    const read = ConsentRecord.prototype.entry
    let last = ''
    const failing = t.mock.method(ConsentRecord.prototype, 'entry', function (this: ConsentRecord, id: string) {
      const again = last === id
      last = again ? '' : id
      return again ? Promise.reject(new Error('EIO')) : read.call(this, id)
    })
    const said = refusal(await d.use('count_words', { path: 'notes.txt' }))
    failing.mock.restore()
    assert.match(said, /^Refused: nobody has allowed Release to call Word count yet/)
    // The other plugin's review promises no call that it could not give.
    const called = join(d.dir, 'word-count')
    const shown = await d.host.inspectPlugin(called)
    assert.deepEqual([...shown.permissions, ...(shown.update?.changes ?? []).map((change) => change.line)].filter((line) => line.startsWith('Let Release')), [])
    await d.install(called)
    assert.match(refusal(await d.use('count_words', { path: 'notes.txt' })), /Install Release again to allow it/)
    await d.install(join(d.dir, 'release'))
    assert.equal(json(await d.use('count_words', { path: 'notes.txt' }))['words'], 3)
  } finally { await d.cleanup() }
})

test('an install that names no review agrees to no call', async () => {
  const d = await desk('no review named')
  try {
    await d.install(await d.source('word-count', 'word-count'))
    const from = await d.source('release', 'release')
    await d.host.installPlugin(from, (await d.host.inspectPlugin(from)).manifestDigest)
    assert.equal(refusal(await d.use('count_words', { path: 'notes.txt' })), 'Refused: nobody has allowed Release to call Word count yet. Install Release again to allow it.')
  } finally { await d.cleanup() }
})

test('a yes to call a plugin installed through a link is for the folder the link led to', { skip: process.platform === 'win32' }, async () => {
  const d = await desk('called through a link')
  try {
    const link = join(d.dir, 'current')
    const lead = async (folder: string): Promise<void> => { await symlink(folder, `${link}.next`); await rename(`${link}.next`, link) }
    // The same manifest, word for word, in both.
    const [one, two] = [await d.source('word-count', 'one'), await d.source('word-count', 'two')]
    await lead(one)
    await d.install(link)
    await d.install(await d.source('release', 'release'))
    const count = () => d.use('count_words', { path: 'notes.txt' })
    assert.equal(json(await count())['words'], 3)
    await lead(two)
    await d.install(link)
    assert.match(refusal(await count()), /Word count is not the plugin Release was allowed to call, or comes from another place than it did then/)
    await d.install(join(d.dir, 'release'))
    assert.equal(json(await count())['words'], 3)
  } finally { await d.cleanup() }
})
