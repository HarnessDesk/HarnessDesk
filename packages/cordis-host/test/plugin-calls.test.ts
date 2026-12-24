import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PLUGIN_CALL_LIMITS, type ToolResult } from '@harnessdesk/protocol'

import {
  askedByPlugin, boundPluginAnswer, callingPlugin, cleanPluginCall, ExtensionKernel, parseManifest, pluginCallNow, resumePluginCall, runningToolCall, withCallingPlugin,
  type HarnessContext, type PluginCallNow, type PluginCallRequest,
} from '../src/index.js'

/**
 * `ctx.plugins`, the `plugins` proposal, as the kernel hands it to a plugin.
 * Who may call what is the host's (`packages/extension-host`), which is asked
 * for every call; here is what reaches it, and the mark of who is calling.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))
const CALLS = { calls: ['word-count/count_words'] }

const load = async (t: { after(fn: () => void): void }, manifest: Record<string, unknown> = {}, engine = true) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => void kernel.dispose())
  const asked: { owner: string; request: PluginCallRequest }[] = []
  if (engine) {
    kernel.setPluginCalls({
      call: async (owner, request) => { asked.push({ owner, request }); return { ok: true, content: [{ type: 'text', text: '12' }] } },
      status: async () => ({ installed: true, on: false }),
    })
  }
  let context: HarnessContext | null = null
  let touched: string | null = null
  await kernel.load({
    manifest: { id: 'release', name: 'Release', permissions: CALLS, proposedApi: ['plugins'], ...manifest } as never,
    plugin: {
      name: 'release',
      apply(ctx: HarnessContext) {
        context = ctx
        try { void ctx.plugins } catch (error) { touched = error instanceof Error ? error.message : String(error) }
      },
    } as never,
  })
  await settle()
  return { kernel, asked, context: () => context!, touched: () => touched }
}
const error = (result: ToolResult): string => result.ok ? 'not refused' : result.error

test('a call reaches the host as the plugin that made it, with its arguments copied', async (t) => {
  const { asked, context } = await load(t)
  const args = { path: 'README.md' }
  const answer = await context().plugins.call('word-count', 'count_words', args)
  assert.deepEqual(answer, { ok: true, content: [{ type: 'text', text: '12' }] })
  assert.deepEqual(asked, [{ owner: 'release#1', request: { plugin: 'word-count', tool: 'count_words', args: { path: 'README.md' } } }])
  assert.notEqual(asked[0]!.request.args, args)
  await context().plugins.call('word-count', 'count_words')
  assert.deepEqual(asked[1]!.request.args, {}, 'a call with no arguments is a call with none')
})

test('ctx.plugins is a proposed API: a plugin that does not name it has none', async (t) => {
  const { touched, asked } = await load(t, { proposedApi: [] })
  assert.equal(touched(), 'ctx.plugins is a proposed API. Add "plugins" to proposedApi in harnessdesk.plugin.json to use it.')
  assert.equal(asked.length, 0)
})

test('a tool its manifest does not name is refused before the host is asked, and so is a question about its plugin', async (t) => {
  const { context, asked } = await load(t)
  assert.match(error(await context().plugins.call('word-count', 'delete_words')), /was not granted word-count\/delete_words/)
  assert.match(error(await context().plugins.call('git', 'commit')), /was not granted git\/commit/)
  await assert.rejects(context().plugins.status('git'), /names no tool of "git"/)
  assert.deepEqual(await context().plugins.status('word-count'), { installed: true, on: false })
  assert.equal(asked.length, 0)
})

test('a call that is not one plugin’s tool with JSON arguments is refused with a sentence', async (t) => {
  const { context, asked } = await load(t)
  const loop: Record<string, unknown> = {}
  loop['self'] = loop
  const { plugins } = context()
  for (const [plugin, tool, args] of [
    ['word-count/count_words', '', {}], ['', 'count_words', {}], [null, null, {}], [{ toString: () => 'word-count' }, 'a/b', {}],
    ['word-count', 'count_words', loop], ['word-count', 'count_words', { n: 1n }], ['word-count', 'count_words', () => 1],
    ['word-count', 'count_words', 'x'.repeat(PLUGIN_CALL_LIMITS.bytes)],
  ] as never[][]) {
    assert.match(error(await plugins.call(plugin!, tool!, args)), /^Refused: /)
  }
  assert.equal(asked.length, 0)
})

test('with no host behind it every call is refused, and no plugin is reported as here', async (t) => {
  const { context } = await load(t, {}, false)
  assert.match(error(await context().plugins.call('word-count', 'count_words')), /nothing here runs calls between plugins/)
  assert.deepEqual(await context().plugins.status('word-count'), { installed: false, on: false })
})

test('a call that the host could not take comes back as an answer, never as an error to catch', async (t) => {
  const { kernel, context } = await load(t, {}, false)
  kernel.setPluginCalls({ call: async () => { throw new Error('the host went away') }, status: async () => ({ installed: true, on: true }) })
  assert.deepEqual(await context().plugins.call('word-count', 'count_words'), { ok: false, error: 'the host went away' })
})

test('a stopped plugin’s calls stopped with it', async (t) => {
  const { kernel, context, asked } = await load(t)
  const { plugins } = context()
  await kernel.setEnabled('release', false)
  await settle()
  assert.match(error(await plugins.call('word-count', 'count_words')), /has stopped/)
  assert.equal(asked.length, 0)
})

test('an answer over the limit is not passed on, and the caller is told that the tool ran', () => {
  const small: ToolResult = { ok: true, content: [{ type: 'text', text: '12' }] }
  assert.equal(boundPluginAnswer('count_words', small), small)
  const large = boundPluginAnswer('count_words', { ok: true, content: [{ type: 'text', text: 'é'.repeat(PLUGIN_CALL_LIMITS.bytes / 2) }] })
  assert.match(error(large), /^count_words ran, but its answer was larger than 1 MB/)
  assert.ok('args' in cleanPluginCall({ plugin: 'word-count', tool: 'count_words', args: { text: 'x'.repeat(1000) } }))
})

test('who is calling lasts as long as the call, and work left running after it is nobody’s', async () => {
  let later!: Promise<unknown>
  const seen = await withCallingPlugin({ id: 'release', name: 'Release' }, async () => {
    later = new Promise((resolve) => setTimeout(() => resolve(callingPlugin()), 20))
    await Promise.resolve()
    return [callingPlugin(), await withCallingPlugin(null, () => callingPlugin()), callingPlugin()]
  })
  assert.deepEqual(seen, [{ id: 'release', name: 'Release' }, null, { id: 'release', name: 'Release' }])
  assert.equal(await later, null)
  assert.equal(callingPlugin(), null)
})

test('a step asked for a plugin is another step than the same one asked for the agent, or for another plugin', async () => {
  const question = { digest: 'd', sentence: 'Publish build 42' } as never
  assert.equal(askedByPlugin(question), question)
  const of = (id: string) => withCallingPlugin({ id, name: id }, () => askedByPlugin(question))
  const one = await of('release'), two = await of('other')
  assert.deepEqual(one.callingPlugin, { id: 'release', name: 'release' })
  assert.notEqual(one.digest, 'd')
  assert.notEqual(one.digest, two.digest)
  assert.equal(one.digest, (await of('release')).digest)
})

test('a tool learns which plugin called it, and a tool call is running only while its tool is', async (t) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => void kernel.dispose())
  const seen: unknown[] = [], lives: unknown[] = [], kept: (AbortSignal | undefined)[] = []
  let later!: Promise<unknown>
  await kernel.load({
    manifest: { id: 'word-count', name: 'Word count', proposedApi: ['plugins'], offers: ['count_words'] } as never,
    plugin: {
      name: 'word-count',
      inject: ['tools'],
      apply(ctx: HarnessContext) {
        ctx.tools.register({
          name: 'count_words', description: 'Counts.', inputSchema: { type: 'object' },
          async execute() {
            seen.push(ctx.plugins.caller(), runningToolCall('word-count#1') !== null, runningToolCall('other#1'))
            lives.push(runningToolCall('word-count#1')?.signal?.aborted)
            kept.push(runningToolCall('word-count#1')?.signal)
            later = new Promise((resolve) => setTimeout(() => resolve(runningToolCall('word-count#1')), 20))
            return { ok: true, content: [] }
          },
        } as never)
      },
    } as never,
  })
  await settle()
  assert.deepEqual(kernel.plugins()[0]?.offers, ['count_words'])
  const tool = kernel.list('tool')[0]!
  await kernel.invokeTool(tool.id, {}, {})
  await withCallingPlugin({ id: 'release', name: 'Release' }, () => kernel.invokeTool(tool.id, {}, {}))
  assert.deepEqual(seen, [null, true, null, { plugin: 'release' }, true, null])
  assert.equal(await later, null)
  // What it asked of another plugin and did not wait for was given this signal, which ends with the tool.
  assert.deepEqual(lives, [false, false])
  assert.deepEqual(kept.map((signal) => signal?.aborted), [true, true])
})

test('a manifest’s calls and offers are read whole, or the manifest is refused with the reason', () => {
  const at = { path: '/plugins/release/harnessdesk.plugin.json', directory: '/plugins/release', source: { kind: 'local' as const, path: '/plugins/release' } }
  const read = (over: Record<string, unknown>) => parseManifest({ id: 'release', proposedApi: ['plugins'], ...over }, at).manifest
  const good = read({ permissions: { calls: ['word-count/count_words', 'word-count/count_words'] }, offers: ['publish', 'publish'] })
  assert.deepEqual(good.permissions?.calls, ['word-count/count_words'])
  assert.deepEqual(good.offers, ['publish'])
  assert.equal('offers' in read({}), false)
  for (const [over, reason] of [
    [{ permissions: { calls: 'word-count/count_words' } }, /permissions\.calls must list tools/],
    [{ permissions: { calls: ['word-count/count_words', '*'] } }, /permissions\.calls names "\*"/],
    [{ permissions: { calls: ['release/publish'] } }, /a tool of this plugin itself/],
    [{ permissions: { calls: ['word-count/count_words'] }, proposedApi: [] }, /needs "plugins" in proposedApi/],
    [{ permissions: { calls: Array.from({ length: 33 }, (_, i) => `word-count/t${i}`) } }, /at most 32/],
    [{ offers: 'publish' }, /offers must list/],
    [{ offers: ['release/publish'] }, /offers names "release\/publish"/],
    [{ offers: Array.from({ length: 65 }, (_, i) => `t${i}`) }, /at most 64/],
  ] as const) assert.throws(() => read(over), reason)
})

const parties = { caller: { id: 'release', name: 'Release' }, called: { id: 'word-count', name: 'Word count' } }

test('a call names both plugins while it runs, and is over with itself or with the call it was made in', async () => {
  assert.equal(pluginCallNow(), null)
  const made = new AbortController()
  let first: PluginCallNow | null = null, second: PluginCallNow | null = null
  await withCallingPlugin(parties.caller, () => {
    first = pluginCallNow()
    assert.deepEqual([first?.caller, first?.called, first?.over.aborted], [parties.caller, parties.called, false])
    assert.equal(pluginCallNow(), first, 'one call is one object, which what is allowed for it is kept by')
  }, { called: parties.called })
  assert.equal(first!.over.aborted, true)
  await withCallingPlugin(parties.caller, () => {
    second = pluginCallNow()
    made.abort()
    assert.equal(second?.over.aborted, true, 'the call it was made in ended')
  }, { called: parties.called, signal: made.signal })
  assert.notEqual(first, second)
  // Without the other party there is no call to name: an agent's, or one from before a tool is known.
  assert.equal(await withCallingPlugin(parties.caller, () => pluginCallNow()), null)
  assert.equal(await withCallingPlugin(null, () => pluginCallNow()), null)
})

test('what a plugin’s process asks for is taken up again as the call it belongs to, and never once that is over', async () => {
  let kept: PluginCallNow | null = null
  let inside!: () => void, end!: () => void
  const started = new Promise<void>((resolve) => { inside = resolve })
  const running = withCallingPlugin(parties.caller, async () => {
    kept = pluginCallNow()
    inside()
    await new Promise<void>((resolve) => { end = resolve })
  }, { called: parties.called })
  await started
  // From outside, as a message on a pipe comes in: nothing of the call is there until it is taken up.
  assert.equal(pluginCallNow(), null)
  assert.equal(resumePluginCall(kept, () => pluginCallNow()), kept)
  assert.deepEqual(resumePluginCall(kept, () => callingPlugin()), parties.caller)
  // A request that belongs to no such call is nobody's, whatever happens to be running where it arrives.
  await withCallingPlugin(parties.caller, () => {
    assert.equal(resumePluginCall(null, () => pluginCallNow()), null)
    assert.equal(resumePluginCall(undefined, () => callingPlugin()), null)
  }, { called: parties.called })
  end()
  await running
  let ran = false
  assert.throws(() => resumePluginCall(kept, () => { ran = true }), /whose call is over/)
  assert.throws(() => resumePluginCall({ ...parties, over: new AbortController().signal }, () => { ran = true }), /whose call is over/, 'one nobody made')
  assert.equal(ran, false)
})
