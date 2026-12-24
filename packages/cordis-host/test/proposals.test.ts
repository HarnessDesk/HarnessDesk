import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginPermissions } from '@harnessdesk/protocol'

import { ExtensionKernel, ManifestError, PluginCapabilityHost, defineProposal, mergePermissions, parseManifest, proposals, type HarnessContext, type HarnessPlugin } from '../src/index.js'

/**
 * Proposed APIs (`proposals.ts`): a service a plugin reaches only by naming
 * it, and only where the host allows proposals at all.
 *
 * The registry ships with the host's own proposals (`app`, `artifacts`,
 * `binary`, `config`, `consent`, `files`, `flows`, `jobs`, `notify`, `programs`, `runRecord`, `secrets` and `store`),
 * so each test defines one of its own, `probe`, and withdraws it when it ends.
 */

const at = { path: '/plugins/demo/harnessdesk.plugin.json', directory: '/plugins/demo', source: { kind: 'local' as const, path: '/plugins/demo' } }

interface Probe {
  readonly pluginId: string
  readonly shell: PluginPermissions['shell']
}

/** A proposal that tells a plugin who it was made for, and counts its own disposals. */
const defineProbe = (t: { after(fn: () => void): void }): { disposed: string[] } => {
  const disposed: string[] = []
  const withdraw = defineProposal('probe', 'Says which plugin it was made for; exists only in tests.', (scope) => {
    scope.onDispose(() => { disposed.push(scope.pluginId) })
    return { pluginId: scope.pluginId, shell: scope.permissions.shell } satisfies Probe
  })
  t.after(withdraw)
  return { disposed }
}

/** A plugin that keeps the context it was given, for the test to look at. */
const keeper = (id: string, proposedApi?: readonly string[]): { definition: HarnessPlugin; seen: () => HarnessContext | undefined } => {
  let seen: HarnessContext | undefined
  return {
    definition: {
      manifest: { id, name: id, ...(proposedApi ? { proposedApi } : {}) },
      plugin: { name: id, apply(ctx: HarnessContext) { seen = ctx } },
    },
    seen: () => seen,
  }
}

const stateOf = (kernel: ExtensionKernel, id: string) => kernel.plugins().find((plugin) => plugin.identity.id === id)?.state

test('the registry holds the host\'s own proposals, and a manifest naming an unknown proposal is refused with the reason', () => {
  assert.deepEqual(proposals().map((one) => one.name), ['app', 'artifacts', 'binary', 'config', 'consent', 'files', 'flows', 'jobs', 'notify', 'plugins', 'programs', 'runRecord', 'secrets', 'store'], 'the host defines only its own proposals')
  assert.throws(
    () => parseManifest({ id: 'demo', proposedApi: ['telepathy'] }, at),
    (error: unknown) => error instanceof ManifestError &&
      error.message.endsWith('proposedApi names "telepathy", which this version of HarnessDesk does not offer (it offers app, artifacts, binary, config, consent, files, flows, jobs, notify, plugins, programs, runRecord, secrets, store)'),
  )
  assert.throws(() => parseManifest({ id: 'demo', proposedApi: 'jobs' }, at), /proposedApi must be a list of proposal names/)
  assert.equal(parseManifest({ id: 'demo' }, at).manifest.proposedApi, undefined)
  assert.equal(parseManifest({ id: 'demo', proposedApi: [] }, at).manifest.proposedApi, undefined)
})

test('a manifest may name a proposal the host offers', (t) => {
  defineProbe(t)
  assert.deepEqual(parseManifest({ id: 'demo', proposedApi: ['probe', 'probe'] }, at).manifest.proposedApi, ['probe'])
  assert.deepEqual(proposals().filter((one) => one.name === 'probe').map((one) => [one.name, one.description]), [['probe', 'Says which plugin it was made for; exists only in tests.']])
  assert.deepEqual(proposals().map((one) => one.name), ['app', 'artifacts', 'binary', 'config', 'consent', 'files', 'flows', 'jobs', 'notify', 'plugins', 'probe', 'programs', 'runRecord', 'secrets', 'store'], 'by name')
})

test('defineProposal refuses a name that is not a ctx member, a missing description, and a duplicate', (t) => {
  defineProbe(t)
  assert.throws(() => defineProposal('Jobs', 'x', () => ({})), /camelCase/)
  assert.throws(() => defineProposal('_jobs', 'x', () => ({})), /camelCase/)
  assert.throws(() => defineProposal('jobs', ' ', () => ({})), /one-line description/)
  assert.throws(() => defineProposal('jobs', 'two\nlines', () => ({})), /one-line description/)
  assert.throws(() => defineProposal('probe', 'again', () => ({})), /already defined/)
})

test('a plugin that names a proposal gets its own service; one that does not has no such member', async (t) => {
  const { disposed } = defineProbe(t)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const named = keeper('named', ['probe'])
  const plain = keeper('plain')
  await kernel.load({ ...named.definition, manifest: { ...named.definition.manifest, permissions: { shell: true } } })
  await kernel.load(plain.definition)

  assert.equal(stateOf(kernel, 'named')?.type, 'active')
  assert.equal(stateOf(kernel, 'plain')?.type, 'active')

  const given = named.seen() as unknown as Record<string, unknown>
  assert.equal('probe' in given, true)
  assert.deepEqual(given['probe'], { pluginId: 'named', shell: true }, 'made for this plugin, with its permissions')

  const ctx = plain.seen() as unknown as Record<string, unknown>
  assert.equal('probe' in ctx, false, 'the member is absent')
  assert.throws(
    () => ctx['probe'],
    { message: 'ctx.probe is a proposed API. Add "probe" to proposedApi in harnessdesk.plugin.json to use it.' },
  )
  // Any other unknown member keeps Cordis's own answer.
  assert.throws(() => ctx['nothingHere'], /cannot get property "nothingHere"/)

  await kernel.setEnabled('named', false)
  assert.deepEqual(disposed, ['named'], 'what the proposal made is disposed when its plugin stops')
})

test('a host that does not allow proposals lists the plugin as failed, and allowing them starts it', async (t) => {
  defineProbe(t)
  let allowed = false
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => allowed })
  t.after(() => kernel.dispose())
  const named = keeper('named', ['probe'])
  const plain = keeper('plain')
  await kernel.load(named.definition)
  await kernel.load(plain.definition)

  assert.deepEqual(stateOf(kernel, 'named'), {
    type: 'failed',
    message: 'named uses proposed APIs (probe), which this build runs only with Allow proposed APIs turned on in Customize › Plugins.',
  })
  assert.equal(named.seen(), undefined, 'nothing of the plugin ran')
  assert.equal(stateOf(kernel, 'plain')?.type, 'active', 'a plugin that names none is not affected')

  const events: string[] = []
  kernel.subscribe((event) => { if (event.type === 'plugin/updated') events.push(event.plugin.identity.id) })
  allowed = true
  await kernel.reconsiderProposedApis()
  assert.equal(stateOf(kernel, 'named')?.type, 'active')
  assert.deepEqual((named.seen() as unknown as Record<string, Probe>)['probe'], { pluginId: 'named', shell: false })
  assert.deepEqual(events, ['named'], 'only the plugin that names a proposal is restarted')

  allowed = false
  await kernel.reconsiderProposedApis()
  assert.equal(stateOf(kernel, 'named')?.type, 'failed', 'turning the switch off stops it again')
})

test('overlapping reconsiderations start a plugin once, and turning off leaves no service behind', async (t) => {
  const { disposed } = defineProbe(t)
  let made = 0
  let applied = 0
  t.after(defineProposal('counted', 'Counts the services it makes; exists only in tests.', (scope) => {
    made += 1
    scope.onDispose(() => { made -= 1 })
    return {}
  }))
  let allowed = false
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => allowed })
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'named', name: 'named', proposedApi: ['probe', 'counted'] },
    plugin: { name: 'named', async apply() { applied += 1; await new Promise((resolve) => setTimeout(resolve, 20)) } },
  })
  assert.equal(stateOf(kernel, 'named')?.type, 'failed')

  allowed = true
  await Promise.all([kernel.reconsiderProposedApis(), kernel.reconsiderProposedApis(), kernel.reconsiderProposedApis()])
  assert.equal(stateOf(kernel, 'named')?.type, 'active')
  assert.equal(applied, 1, 'started once')
  assert.equal(made, 1, 'one service of each proposal')

  allowed = false
  await Promise.all([kernel.reconsiderProposedApis(), kernel.reconsiderProposedApis()])
  assert.equal(stateOf(kernel, 'named')?.type, 'failed')
  assert.equal(made, 0, 'every service it was given is disposed')
  assert.deepEqual(disposed, ['named'])
})

test('a plugin turned off while proposals are reconsidered stays off', async (t) => {
  defineProbe(t)
  const named = keeper('named', ['probe'])
  let allowed = false
  let turningOff: Promise<void> | undefined
  let offDuringCheck = false
  const kernel: ExtensionKernel = new ExtensionKernel({
    proposedApiAllowed: () => {
      // Turned off just after the check that found it may now start.
      if (offDuringCheck) { offDuringCheck = false; queueMicrotask(() => { turningOff = kernel.setEnabled('named', false) }) }
      return allowed
    },
  })
  t.after(() => kernel.dispose())
  await kernel.load(named.definition)
  assert.equal(stateOf(kernel, 'named')?.type, 'failed')

  allowed = true
  offDuringCheck = true
  await kernel.reconsiderProposedApis()
  await turningOff
  assert.ok(turningOff, 'the plugin was turned off during the reconsideration')
  assert.equal(named.seen(), undefined, 'nothing of it ran')
  assert.equal(kernel.plugins().find((plugin) => plugin.identity.id === 'named')?.enabled, false)
})

test('the kernel refuses proposals unless its host says otherwise', async (t) => {
  defineProbe(t)
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  const named = keeper('named', ['probe'])
  await kernel.load(named.definition)
  assert.equal(stateOf(kernel, 'named')?.type, 'failed')
})

test('a built-in naming a proposal the host does not offer is listed as failed with the reason', async (t) => {
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const named = keeper('named', ['telepathy'])
  await kernel.load(named.definition)
  assert.deepEqual(stateOf(kernel, 'named'), {
    type: 'failed',
    message: 'proposedApi names "telepathy", which this version of HarnessDesk does not offer (it offers app, artifacts, binary, config, consent, files, flows, jobs, notify, plugins, programs, runRecord, secrets, store)',
  })
  assert.equal(named.seen(), undefined)
})

test('a proposal whose service cannot be made leaves the plugin failed, not half started', async (t) => {
  t.after(defineProposal('broken', 'Fails to start; exists only in tests.', () => { throw new Error('no engine') }))
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  const named = keeper('named', ['broken'])
  await kernel.load(named.definition)
  assert.deepEqual(stateOf(kernel, 'named'), { type: 'failed', message: 'A proposed API it names did not start: no engine' })
  assert.equal(named.seen(), undefined)
})

test('the parent serves a proposal only to a plugin process it gave that proposal', (t) => {
  defineProbe(t)
  const given = new PluginCapabilityHost('named', mergePermissions(undefined), undefined, ['probe'])
  const notGiven = new PluginCapabilityHost('plain', mergePermissions(undefined))
  assert.doesNotThrow(() => given.assertProposal('probe'))
  assert.throws(() => notGiven.assertProposal('probe'), { message: 'Refused: ctx.probe is a proposed API. Add "probe" to proposedApi in harnessdesk.plugin.json to use it.' })
  assert.throws(() => given.assertProposal('jobs'), /^Error: Refused/, 'a name the host does not offer is never served')
})
