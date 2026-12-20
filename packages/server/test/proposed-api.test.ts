import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ExtensionKernel, defineProposal, type HarnessContext } from '@harnessdesk/cordis-host'

import { Host, Logger, ProposedApiSwitch, StateStore } from '../src/index.js'

/**
 * Allow proposed APIs over the wire: the switch Customize › Plugins shows, what
 * it starts and stops, and where it is kept (`proposed-api.ts`).
 */

const silent = new Logger('test', { level: 'error', console: false })

const start = async (t: { after: (fn: () => unknown) => void }, packaged?: boolean) => {
  t.after(defineProposal('probe', 'Exists only in tests.', () => ({ answer: 42 })))
  const stateDir = await mkdtemp(join(tmpdir(), 'harnessdesk-proposed-'))
  const state = new StateStore(join(stateDir, 'state.json'))
  // As bootstrap builds it: one switch decides for the kernel and answers the wire.
  const proposedApi: ProposedApiSwitch = new ProposedApiSwitch({
    ...(packaged === undefined ? {} : { packaged }),
    preferences: () => state.state.preferences,
    save: (patch) => state.setPreferences(patch),
    reconsider: () => extensions.reconsiderProposedApis(),
  })
  const extensions = new ExtensionKernel({ proposedApiAllowed: () => proposedApi.allowed() })
  const host = new Host({ logger: silent, state, extensions, proposedApi })
  await host.start()
  let seen: HarnessContext | undefined
  await extensions.load({
    manifest: { id: 'probing', name: 'Probing plugin', proposedApi: ['probe'] },
    plugin: { name: 'probing', apply(ctx: HarnessContext) { seen = ctx } },
  })
  t.after(async () => {
    await host.dispose()
    await extensions.dispose()
    await rm(stateDir, { recursive: true, force: true })
  })
  const stateOf = () => extensions.plugins().find((plugin) => plugin.identity.id === 'probing')?.state.type
  return { host, state, seen: () => seen, stateOf }
}

test('a released build refuses proposed APIs until the switch is on, and keeps the choice', async (t) => {
  const { host, state, seen, stateOf } = await start(t)
  assert.deepEqual(await host.call('plugin/proposedApi/read', {}), { packaged: true, saved: false, allowed: false })
  assert.equal(stateOf(), 'failed')

  assert.deepEqual(await host.call('plugin/proposedApi/set', { allowed: true }), { packaged: true, saved: true, allowed: true })
  assert.equal(stateOf(), 'active', 'the plugin starts at once')
  assert.deepEqual((seen() as unknown as { probe: unknown }).probe, { answer: 42 })
  assert.equal(state.state.preferences[ProposedApiSwitch.PREFERENCE], true, 'saved as a host preference')
  const running = seen()
  await host.call('plugin/proposedApi/set', { allowed: true })
  assert.equal(seen(), running, 'saying the same again starts nothing over')

  const backup = await host.call('backup/export', {})
  assert.equal(ProposedApiSwitch.PREFERENCE in backup.preferences, false, 'the choice stays with this machine')

  assert.deepEqual(await host.call('plugin/proposedApi/set', { allowed: false }), { packaged: true, saved: false, allowed: false })
  assert.equal(stateOf(), 'failed', 'and stops at once when it is turned off')
})

test('a build run from source always allows proposed APIs', async (t) => {
  const { host, stateOf } = await start(t, false)
  assert.deepEqual(await host.call('plugin/proposedApi/read', {}), { packaged: false, saved: false, allowed: true })
  assert.equal(stateOf(), 'active')
})

test('only the switch writes the choice, and setting it again puts the plugins right', async (t) => {
  const { host, state, stateOf } = await start(t)
  await assert.rejects(host.call('app/state/set', { patch: { [ProposedApiSwitch.PREFERENCE]: true } }), /its own control/)
  assert.equal(stateOf(), 'failed', 'an ordinary preference write turns nothing on')

  await host.call('plugin/proposedApi/set', { allowed: true })
  assert.equal(stateOf(), 'active')
  // Saved behind the switch's back, as a hand edit would: the plugin still
  // runs, and turning the switch off has to stop it all the same.
  await state.setPreferences({ [ProposedApiSwitch.PREFERENCE]: false })
  assert.equal(stateOf(), 'active')
  await host.call('plugin/proposedApi/set', { allowed: false })
  assert.equal(stateOf(), 'failed')

  // Two windows answering at once: each set applies in turn, the last one wins.
  const answers = await Promise.all([
    host.call('plugin/proposedApi/set', { allowed: true }),
    host.call('plugin/proposedApi/set', { allowed: false }),
    host.call('plugin/proposedApi/set', { allowed: true }),
  ])
  assert.deepEqual(answers.map((answer) => answer.allowed), [true, false, true])
  assert.equal(stateOf(), 'active')
})

test('a backup cannot turn proposed APIs on', async (t) => {
  const { host, stateOf } = await start(t)
  const backup = await host.call('backup/export', {})
  await host.call('backup/import', { backup: { ...backup, preferences: { ...backup.preferences, [ProposedApiSwitch.PREFERENCE]: true } } })
  assert.deepEqual(await host.call('plugin/proposedApi/read', {}), { packaged: true, saved: false, allowed: false })
  assert.equal(stateOf(), 'failed')
})
