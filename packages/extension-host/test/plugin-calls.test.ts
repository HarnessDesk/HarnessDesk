import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { consentPath, setConsentPort, withToolCall, withToolCallSignal, type ConsentAnswer, type ConsentQuestion } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ToolResult } from '@harnessdesk/protocol'

import type { PluginCallRecord } from '../src/index.js'
import { Hosts } from './hosts.js'

/**
 * One plugin using a tool of another, across their two processes: the host
 * makes the call an agent would have made, and only when both manifests, the
 * person's yes and the package behind the id all still agree.
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))
const hosts = new Hosts()
afterAll(() => hosts.settle())
afterEach(() => setConsentPort(null))

type Manifest = Record<string, any>
type Rewrite = (manifest: Manifest) => void

const desk = async (label: string, options: { readonly invokeTimeoutMs?: number; readonly gate?: boolean } = {}) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hd-plugin-calls-')))
  const store = join(dir, 'plugins')
  await writeFile(join(dir, 'notes.txt'), 'one two three')
  const host = hosts.make(label, { invokeTimeoutMs: options.invokeTimeoutMs ?? 10_000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  await host.loadInstalledPlugins()
  const calls: PluginCallRecord[] = []
  if (options.gate !== false) host.setPluginCallGate({ invoke: (id, args, scope) => host.invokeTool(id, args, scope), record: (call) => { calls.push(call) } })
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: dir }

  /** A copy of a fixture in a folder of its own, as its author would have it. */
  const source = async (fixture: 'word-count' | 'release', folder: string, rewrite?: Rewrite): Promise<string> => {
    const at = join(dir, folder)
    await cp(join(FIXTURES, `plugin-${fixture}`), at, { recursive: true })
    const path = join(at, 'harnessdesk.plugin.json')
    const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest
    rewrite?.(manifest)
    await writeFile(path, JSON.stringify(manifest))
    return at
  }
  /** Read, shown and agreed to, as the install dialog does. */
  const install = async (from: string) => {
    const shown = await host.inspectPlugin(from)
    await host.installPlugin(from, shown.manifestDigest)
    return shown
  }
  const invoke = async (name: string, args: unknown = {}): Promise<ToolResult> => {
    const tool = host.list('tool').find((entry) => entry.name === name)
    assert.ok(tool, `tool ${name}`)
    return host.invokeTool(tool.id, args, scope)
  }
  /** What the calling plugin was handed. */
  const use = async (tool: string, args: unknown = {}, plugin?: string): Promise<ToolResult> =>
    json(await invoke('use', { tool, args, ...(plugin ? { plugin } : {}) })) as unknown as ToolResult
  const both = async (rewrite: { readonly called?: Rewrite; readonly caller?: Rewrite } = {}) => {
    await install(await source('word-count', 'word-count', rewrite.called))
    return install(await source('release', 'release', rewrite.caller))
  }
  return { dir, store, host, calls, scope, source, install, invoke, use, both, cleanup: async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) } }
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
    assert.match(refused, /^Refused: Word count too is not the plugin Release was allowed to call/)
    assert.equal(d.calls.at(-1)?.outcome, 'refused')

    // Installing Release again shows the plugin that is here now, and agreeing to that is the new yes.
    const again = await d.host.inspectPlugin(join(d.dir, 'release'))
    assert.ok(again.update?.changes.some((change) => change.change === 'added' && change.line === 'Use count_words from Word count too (word-count), which can read files in the open project'), JSON.stringify(again.update))
    await d.host.installPlugin(join(d.dir, 'release'), again.manifestDigest)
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
    await d.host.installPlugin(same, more.manifestDigest)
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
    assert.deepEqual(record['release']?.['calls'], { 'word-count': `local:${join(d.dir, 'word-count')}` })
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
