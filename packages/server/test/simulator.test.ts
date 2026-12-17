import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import type { SimulatorState } from '@harnessdesk/protocol'
import { StateStore } from '../src/state.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('Simulator Settings validates device targets and can clear a saved default while Xcode is unavailable', async () => {
  const root = tempDir('hd-sim-settings-')
  const path = join(root, 'state.json')
  const state = new StateStore(path)
  const udid = 'AAAAAAAA-1111-1111-1111-111111111111'
  const device = { udid, name: 'iPhone Fixture', state: 'Shutdown', runtime: 'iOS-27-0' }
  const boots: string[] = []
  let available = true
  const rig = await start({ state, simulator: {
    remove: async () => assert.fail('unexpected removal'),
    diagnose: async () => available
      ? { available: true, code: 'ready', message: 'Ready.' }
      : { available: false, code: 'xcodeMissing', message: 'Choose Xcode.' },
    devices: async () => [device, { ...device, udid: 'BBBBBBBB-1111-1111-1111-111111111111', runtime: 'tvOS-27-0' }],
    boot: async target => { boots.push(target); device.state = 'Booted' },
    showFrame: async () => { throw new Error('no frame in this test') },
    tapFrame: async () => { throw new Error('no tap in this test') },
    defaultDevice: () => (state.state.preferences['iosDefaultDevice'] as string | null | undefined) ?? null,
  } }, root)
  const client = await Client.connect(rig.server)
  const read = () => client.call('simulator/state', {}) as Promise<SimulatorState>
  try {
    assert.deepEqual((await read()).devices.map(one => one.udid), [udid])
    await assert.rejects(client.call('simulator/setDefault', { udid: 'invalid' }))
    await assert.rejects(client.call('simulator/boot', { udid: 'BBBBBBBB-1111-1111-1111-111111111111' }), /no longer available/)
    assert.equal(await client.call('simulator/setDefault', { udid: udid.toLowerCase() }), udid)
    assert.equal((await new StateStore(path).load()).preferences['iosDefaultDevice'], udid)
    await client.call('simulator/boot', { udid: udid.toLowerCase() })
    await client.call('simulator/boot', { udid })
    assert.deepEqual(boots, [udid])
    available = false
    assert.equal((await read()).defaultDevice, udid)
    assert.equal(await client.call('simulator/setDefault', { udid: null }), null)
    assert.equal((await new StateStore(path).load()).preferences['iosDefaultDevice'], null)
  } finally { client.close(); await stop(rig) }
})

test('Settings verifies ownership, live reservations and inventory before deleting through simctl', async () => {
  const { IosEngine } = await import('@harnessdesk/cordis-host')
  const { runtimeId, sessionId } = await import('@harnessdesk/protocol')
  const { SessionIndex } = await import('../src/session-index.js')
  const root = tempDir('hd-sim-remove-')
  const state = new StateStore(join(root, 'state.json'))
  const udid = 'AAAAAAAA-1111-1111-1111-111111111111'
  const personal = 'BBBBBBBB-1111-1111-1111-111111111111'
  const missing = 'CCCCCCCC-1111-1111-1111-111111111111'
  const name = 'HarnessDesk iPhone 1'
  const db = new SessionIndex(join(root, 'sessions.sqlite'))
  const runtime = runtimeId('example'), id = sessionId('a')
  db.upsert({ runtime, id, createdAt: 1, updatedAt: 1, cwd: '/demo', status: { type: 'idle' } })
  const claims = db.simulators(runtime, id)
  claims.recordCreated(udid)
  claims.recordCreated(missing)
  const actions: string[][] = []
  const engine = new IosEngine({ run: async (binary, args) => {
    if (args[1] === 'list') return { stdout: JSON.stringify({ devices: { 'iOS-27': [udid, personal].map(value => ({ name, udid: value, state: 'Booted' })) } }), stderr: '' }
    actions.push([binary, ...args])
    return { stdout: '', stderr: '' }
  } })
  const rig = await start({ state, simulator: {
    diagnose: async () => ({ available: true, code: 'ready', message: 'Ready.' }),
    devices: () => engine.devices(), boot: async () => {}, remove: d => engine.remove(d),
    showFrame: async () => { throw new Error('unused') }, tapFrame: async () => { throw new Error('unused') },
    defaultDevice: () => (state.state.preferences['iosDefaultDevice'] as string | null | undefined) ?? null,
  } }, root)
  const client = await Client.connect(rig.server)
  try {
    const read = () => client.call('simulator/state', {}) as Promise<SimulatorState>
    const remove = (key: string) => client.call('simulator/remove', { udid: key })
    assert.equal((await read()).devices[0]?.managed, true)
    assert.equal((await read()).devices[1]?.managed, false)
    await assert.rejects(remove('--all'))
    await assert.rejects(remove(missing), /no longer available/)
    await assert.rejects(remove(personal), /created/i)
    claims.hold({ udid, name })
    assert.equal((await read()).devices[0]?.held, true)
    await assert.rejects(remove(udid), /reserved/i)
    assert.deepEqual(actions, [])
    db.setArchived(runtime, id, true)
    await client.call('simulator/setDefault', { udid })
    await remove(udid.toLowerCase())
    assert.deepEqual(actions, [['xcrun', 'simctl', 'shutdown', udid], ['xcrun', 'simctl', 'delete', udid]])
    assert.equal(claims.created(udid), false)
    assert.equal((await read()).defaultDevice, null)
  } finally { client.close(); await stop(rig); db.close() }
})
