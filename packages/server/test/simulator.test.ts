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
