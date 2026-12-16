import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExtensionKernel, type ForgeEngine, type ForgeScope } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId } from '@harnessdesk/protocol'
import { SupervisedExtensionHost } from '../src/index.js'

const plugin = `
const speak = (method, params) => new Promise(resolve => {
  const id = 900000 + Math.floor(Math.random() * 10000)
  const listen = chunk => { if (!String(chunk).includes(String(id))) return; process.stdin.off('data', listen); resolve(String(chunk)) }
  process.stdin.on('data', listen); process.stdout.write(JSON.stringify({ request: id, method, params }) + '\\n')
})
let savedScope
let releaseSuggestion
let suggestionStarted
let toolStarted
const toolReady = new Promise(resolve => { toolStarted = resolve })
export const plugin = { name: 'writer', inject: ['tools', 'context', 'forge'], apply(ctx) {
  ctx.tools.register({ name: 'forge_write', description: 'Fixture', inputSchema: { type: 'object' }, execute: async (args, scope) => {
    if (args.overlap) {
      await new Promise(resolve => { suggestionStarted = resolve; toolStarted() })
      try {
        return await speak('forge/repository', { args: {}, scope: { runtime: scope.runtime, sessionId: scope.sessionId, plugin: 'writer#1' } })
      } finally { releaseSuggestion() }
    }
    if (args.saveScope) {
      savedScope = { runtime: scope.runtime, sessionId: scope.sessionId, plugin: 'writer#1' }
      return 'saved'
    }
    if (args.savedRaw) return speak('forge/associatedPullRequest', { args: {}, scope: savedScope })
    if (args.raw) return speak('forge/' + args.verb, {
      args: args.input,
      scope: {
        runtime: scope.runtime,
        sessionId: scope.sessionId,
        plugin: 'writer#1',
        ...(args.rawScope || {}),
      },
    })
    if (args.verb === 'repository' || args.verb === 'associatedPullRequest') {
      return JSON.stringify(await ctx.forge[args.verb](scope))
    }
    if (['create', 'update', 'merge'].includes(args.verb)) return JSON.stringify(await ctx.forge.pullRequest[args.verb](args.input, scope))
    return JSON.stringify(await ctx.forge[args.verb](args.input, scope))
  } })
  ctx.context.register({ label: 'Record', resolve: async scope => JSON.stringify(await ctx.forge.record({}, scope)) })
  ctx.context.register({
    label: 'References', chip: { prompt: 'Reference' }, scope: { kind: 'workspace', root: '/project' },
    resolve: () => '',
    async suggest(scope, query) {
      if (query === 'overlap') {
        await toolReady
        await new Promise(resolve => {
          releaseSuggestion = resolve
          suggestionStarted()
        })
      } else await new Promise(resolve => setTimeout(resolve, 30))
      return [{ ref: query, title: await ctx.forge.repository(scope) }]
    },
  })
  ctx.context.register({ label: 'Typed only', chip: { prompt: 'Reference' }, resolve: () => '' })
} }
`

const inputs = {
  associatedPullRequest: {},
  push: { branch: 'feature/widgets', sha: 'a'.repeat(40), expect: 'create' },
  create: { head: 'feature/widgets', title: 'Widgets', body: 'Body' }, update: { number: 1, body: 'Body' },
  merge: { number: 1, head: 'a'.repeat(40), method: 'squash' }, review: { number: 1, event: 'approve', body: '' },
  comment: { subject: 'pullRequest', number: 1, body: 'Body' }, repository: {}, record: {}, attribute: { branch: 'feature/widgets', sha: 'a'.repeat(40) },
  reviewThreads: { number: 1 }, settleThread: { number: 1, thread: 'PRRT_fixture1', outcome: 'declined', answer: 'This stays as it is on purpose.' },
}

test('forge writes cross the child only with a write grant, valid shapes, and a host-owned live scope', async t => {
  for (const forge of [true, { publish: true, write: true }]) {
    const root = await mkdtemp(join(tmpdir(), 'hd-forge-child-')), store = join(root, 'plugins'), directory = join(store, 'writer')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'writer', name: 'Writer', main: './index.mjs', permissions: { forge } }))
    await writeFile(join(directory, 'index.mjs'), plugin)
    const heard: ForgeScope[] = []
    const answer = async (_args: unknown, scope: ForgeScope) => {
      assert.ok(scope.signal && !scope.signal.aborted)
      heard.push(scope)
      return { output: 'written', repository: 'acme/widgets' }
    }
    const engine: ForgeEngine = {
      seat: async () => null, identity: async () => ({ via: 'gh', login: null, available: true, reason: null }),
      publish: async () => {}, publicationAllowed: async () => ({ ok: true }),
      repository: async () => 'acme/widgets',
      associatedPullRequest: async scope => {
        assert.ok(scope.signal && !scope.signal.aborted)
        heard.push(scope)
        return { status: 'found', number: 17, repository: 'acme/widgets' }
      },
      push: answer, pullRequest: { create: answer, update: answer, merge: answer }, review: answer, comment: answer,
      record: async (_args, scope) => { assert.ok(scope.signal && !scope.signal.aborted); heard.push(scope); return [] }, attribute: async () => 'outside',
      reviewThreads: async (_args, scope) => { assert.ok(scope.signal && !scope.signal.aborted); heard.push(scope); return { repository: 'acme/widgets', number: 1, title: null, url: 'https://github.com/acme/widgets/pull/1', state: 'open', threads: [] } },
      settleThread: async (args, scope) => ({ ...await answer(args, scope), outcome: 'answered', url: null, pullRequest: { title: null, url: 'https://github.com/acme/widgets/pull/1', state: 'open' } }),
    }
    const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 3000, env: { HARNESSDESK_PLUGINS: store }, forgeEngine: engine })
    try {
      await host.loadInstalledPlugins()
      const tool = host.list('tool').find(one => one.name === 'forge_write'); assert.ok(tool)
      const scope = { runtime: 'fixture', sessionId: 's1' } as never
      for (const [verb, input] of Object.entries(inputs)) {
        const result = await host.invokeTool(tool.id, { verb, input }, scope)
        const needsWrite = !['repository', 'record', 'attribute', 'associatedPullRequest', 'reviewThreads'].includes(verb)
        if (forge === true && needsWrite) { assert.equal(result.ok, false); assert.match(JSON.stringify(result), /forge.write/) }
        else assert.equal(result.ok, true, JSON.stringify(result))
        if (needsWrite) {
          const raw = await host.invokeTool(tool.id, { verb, input, raw: true }, scope)
          if (forge === true) assert.match(JSON.stringify(raw), /forge.write/)
          else assert.match(JSON.stringify(raw), /written/)
        }
      }
      const beforeRawAssociation = heard.length
      const rawAssociation = await host.invokeTool(
        tool.id,
        { verb: 'associatedPullRequest', input: {}, raw: true },
        scope,
      )
      assert.ok(rawAssociation.ok)
      const associationFrame = JSON.parse(rawAssociation.content.map(part => part.type === 'text' ? part.text : '').join(''))
      assert.deepEqual(associationFrame.result, { status: 'found', number: 17, repository: 'acme/widgets' })
      assert.equal(heard.length, beforeRawAssociation + 1)

      for (const input of [
        { runtime: 'other' },
        { sessionId: 'other' },
        { repository: 'acme/other' },
      ]) {
        const beforeForgedArgs = heard.length
        const result = await host.invokeTool(
          tool.id,
          { verb: 'associatedPullRequest', input, raw: true },
          scope,
        )
        assert.match(JSON.stringify(result), /Invalid forge associatedPullRequest/)
        assert.equal(heard.length, beforeForgedArgs)
      }

      // Who is asking is the pipe the frame came in on. A frame naming another
      // plugin is answered as this plugin's own, and the engine is told so.
      const beforeNamedOther = heard.length
      const namedOther = await host.invokeTool(
        tool.id,
        { verb: 'associatedPullRequest', input: {}, raw: true, rawScope: { plugin: 'other#1' } },
        scope,
      )
      assert.ok(namedOther.ok, JSON.stringify(namedOther))
      assert.equal(heard.length, beforeNamedOther + 1)
      assert.match(String(heard.at(-1)?.plugin), /^writer#/)

      for (const rawScope of [
        { runtime: 'other' },
        { sessionId: 'other' },
      ]) {
        const beforeForgedScope = heard.length
        const result = await host.invokeTool(
          tool.id,
          { verb: 'associatedPullRequest', input: {}, raw: true, rawScope },
          scope,
        )
        assert.match(JSON.stringify(result), /cannot be attributed/)
        assert.equal(heard.length, beforeForgedScope)
      }

      assert.equal((await host.invokeTool(tool.id, { saveScope: true }, scope)).ok, true)
      const beforeSaved = heard.length
      const saved = await host.invokeTool(
        tool.id,
        { savedRaw: true },
        { runtime: 'fixture', sessionId: 'another-session' } as never,
      )
      assert.match(JSON.stringify(saved), /cannot be attributed/)
      assert.equal(heard.length, beforeSaved)
      const before = heard.length
      const invalid = await host.invokeTool(tool.id, { verb: 'push', input: { ...inputs.push, sha: 'bad' }, raw: true }, scope)
      assert.match(JSON.stringify(invalid), forge === true ? /forge.write/ : /Invalid forge push/)
      assert.equal(heard.length, before)
      for (const input of [{ ...inputs.settleThread, answer: 'One sentence. And another.' }, { ...inputs.settleThread, outcome: 'fixed' }, { ...inputs.settleThread, thread: 'x y' }]) {
        const refused = await host.invokeTool(tool.id, { verb: 'settleThread', input, raw: true }, scope)
        assert.match(JSON.stringify(refused), forge === true ? /forge.write/ : /Invalid forge settleThread/)
      }
      assert.equal(heard.length, before)
      const context = await host.resolveContext(scope)
      assert.equal(context.length, 1)
      assert.ok(heard.every(one => one.runtime === 'fixture' && one.sessionId === 's1' && one.plugin === 'writer#installed'), JSON.stringify(heard.map(({ signal: _s, ...rest }) => rest)))
      assert.ok(heard.every(one => one.actor === 'agent' || one.actor === 'context'))
      assert.ok(heard.every(one => one.signal?.aborted), 'the parent closes every invocation lease')
    } finally { await host.dispose(); await rm(root, { recursive: true, force: true }) }
  }
})

test('the parent admits only suggesting context providers and isolates overlapping repository reads', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-forge-suggest-'))
  const directory = join(root, 'writer')
  await mkdir(directory)
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'writer', name: 'Writer', main: './index.mjs', permissions: { forge: true },
  }))
  await writeFile(join(directory, 'index.mjs'), plugin)
  const reads: ForgeScope[] = []
  const host = new SupervisedExtensionHost(new ExtensionKernel(), {
    env: { HARNESSDESK_PLUGINS: root },
    forgeEngine: { repository: async (scope: ForgeScope) => {
      reads.push(scope)
      return 'acme/widgets'
    } } as ForgeEngine,
  })
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()
  const tool = host.list('tool')[0]!
  const contexts = host.list('context', { workspaceRoot: '/project' })
  const provider = contexts.find(entry => entry.label === 'References')!
  const typed = contexts.find(entry => entry.label === 'Typed only')!
  const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1'), workspaceRoot: '/project' }
  let browserLookups = 0
  host.setBrowserResolver(() => { browserLookups++; return undefined })
  await t.test('wrong kind, missing flag and wrong scope are refused before lease setup', async () => {
    assert.equal(await host.suggest(tool.id, '', scope), null)
    assert.equal(await host.suggest(typed.id, '', scope), null)
    assert.equal(await host.suggest(provider.id, '', { ...scope, workspaceRoot: '/other' }), null)
    assert.equal(browserLookups, 0)
    assert.deepEqual(reads, [])
  })
  await t.test('two conversation searches retain their own lifetimes', async () => {
    const rows = await Promise.all(['one', 'two'].map(query => host.suggest(provider.id, query, scope)))
    assert.deepEqual(rows.flat(), [{ ref: 'one', title: 'acme/widgets' }, { ref: 'two', title: 'acme/widgets' }])
    assert.equal(new Set(reads.map(read => read.signal)).size, 2)
    assert.ok(reads.every(read => read.signal?.aborted))
  })
  await t.test('a draft search can read the repository without a conversation lease', async () => {
    assert.deepEqual(await host.suggest(provider.id, 'draft', { workspaceRoot: '/project' }), [{ ref: 'draft', title: 'acme/widgets' }])
    assert.equal(reads.at(-1)?.workspaceRoot, '/project')
  })
  await t.test('a tokenless request is ambiguous only while the tool overlaps a suggestion', async () => {
    const toolCall = host.invokeTool(tool.id, { overlap: true }, scope)
    const [result, rows] = await Promise.all([toolCall, host.suggest(provider.id, 'overlap', scope)])
    assert.deepEqual(rows, [{ ref: 'overlap', title: 'acme/widgets' }])
    assert.match(JSON.stringify(result), /no unambiguous live invocation/)
    const ordinary = await host.invokeTool(tool.id, { verb: 'repository', raw: true, input: {} }, scope)
    assert.match(JSON.stringify(ordinary), /acme\/widgets/)
  })
})


test('a host-held forge approval keeps a child invocation alive beyond its injected timeout', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-forge-held-')), store = join(root, 'plugins'), directory = join(store, 'writer')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'writer', name: 'Writer', main: './index.mjs', permissions: { forge: { write: true } } }))
  // Model registration outlasting the old 200ms budget on a cold or busy host.
  // The test must reach the host-held response instead of timing out at startup.
  const slowRegistration = plugin.replace('apply(ctx) {', 'apply(ctx) { const ready = Date.now() + 250; while (Date.now() < ready) {}')
  await writeFile(join(directory, 'index.mjs'), slowRegistration)
  const invokeTimeoutMs = 3_000
  const heard: ForgeScope[] = []
  const answer = async (_args: unknown, scope: ForgeScope) => {
    heard.push(scope)
    await new Promise(resolve => setTimeout(resolve, invokeTimeoutMs + 500))
    assert.equal(scope.signal?.aborted, false, 'answering after the normal deadline is still live')
    return { output: 'written', repository: 'acme/widgets' }
  }
  const engine: ForgeEngine = {
    associatedPullRequest: async () => ({ status: 'none' as const }),
    repository: async () => 'acme/widgets', seat: async () => null, identity: async () => ({ via: 'gh', login: null, available: true, reason: null }),
    publish: async () => {}, publicationAllowed: async () => ({ ok: true }),
    push: answer, pullRequest: { create: answer, update: answer, merge: answer }, review: answer, comment: answer,
    record: async () => [], attribute: async () => 'outside', reviewThreads: async () => { throw new Error('unused') }, settleThread: async () => { throw new Error('unused') },
  }
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs, env: { HARNESSDESK_PLUGINS: store }, forgeEngine: engine })
  t.after(async () => { await host.dispose(); await rm(root, { recursive: true, force: true }) })
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find(one => one.name === 'forge_write')!
  const result = await host.invokeTool(tool.id, { verb: 'push', input: inputs.push }, { runtime: 'fixture', sessionId: 's1', turnId: 't1' } as never)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(heard.length, 1)
  assert.equal(heard[0]?.turnId, 't1')
  assert.equal(heard[0]?.actor, 'agent')
  assert.equal(heard[0]?.signal?.aborted, true)
})


test('an ungranted child cannot invoke the association capability over raw IPC', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hd-forge-ungranted-'))
  const store = join(root, 'plugins')
  const directory = join(store, 'writer')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'writer',
    name: 'Writer',
    main: './index.mjs',
  }))
  await writeFile(join(directory, 'index.mjs'), plugin)

  let calls = 0
  const engine: ForgeEngine = {
    repository: async () => 'acme/widgets',
    associatedPullRequest: async () => {
      calls++
      return { status: 'none' }
    },
    seat: async () => null,
    identity: async () => ({ via: 'gh', login: null, available: true, reason: null }),
    publish: async () => {},
    publicationAllowed: async () => ({ ok: true }),
    push: async () => { throw new Error('unused') },
    pullRequest: {
      create: async () => { throw new Error('unused') },
      update: async () => { throw new Error('unused') },
      merge: async () => { throw new Error('unused') },
    },
    review: async () => { throw new Error('unused') },
    comment: async () => { throw new Error('unused') },
    record: async () => [],
    attribute: async () => 'outside', reviewThreads: async () => { throw new Error('unused') }, settleThread: async () => { throw new Error('unused') },
  }
  const host = new SupervisedExtensionHost(new ExtensionKernel(), {
    invokeTimeoutMs: 3000,
    env: { HARNESSDESK_PLUGINS: store },
    forgeEngine: engine,
  })
  t.after(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find(one => one.name === 'forge_write')
  assert.ok(tool)
  const scope = { runtime: 'fixture', sessionId: 's1' } as never

  const direct = await host.invokeTool(tool.id, { verb: 'associatedPullRequest', input: {} }, scope)
  assert.equal(direct.ok, false)
  const raw = await host.invokeTool(tool.id, { verb: 'associatedPullRequest', input: {}, raw: true }, scope)
  assert.match(JSON.stringify(raw), /cannot be attributed/)
  assert.equal(calls, 0)
})
