import assert from 'node:assert/strict'
import test from 'node:test'
import type { IosFrame } from '@harnessdesk/protocol'
import { StateStore } from '../src/state.js'
import { Client, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'
import { join } from 'node:path'

const udid = 'AAAAAAAA-1111-1111-1111-111111111111'
const frame = (frameId: string): IosFrame => ({ udid, frameId, width: 100, height: 200, mimeType: 'image/png', url: 'data:image/png;base64,AA==' })

test('the Simulator pane reads a frame and taps through the host engine, naming the frame it saw', async () => {
  const root = tempDir('hd-sim-pane-')
  const taps: unknown[] = []
  const rig = await start({ state: new StateStore(join(root, 'state.json')), simulator: {
    remove: async () => assert.fail('unexpected removal'),
    diagnose: async () => ({ available: true, code: 'ready', message: 'Ready.' }),
    devices: async () => [{ udid, name: 'iPhone Fixture', state: 'Booted', runtime: 'iOS-27-0' }],
    boot: async () => {},
    defaultDevice: () => null,
    showFrame: async () => frame('first'),
    tapFrame: async (target, x, y, frameId) => {
      taps.push([target, x, y, frameId])
      return frameId === 'first' ? { outcome: 'tapped', frame: frame('second') } : { outcome: 'stale', frame: frame('second') }
    },
  } }, root)
  const client = await Client.connect(rig.server)
  try {
    assert.equal(((await client.call('simulator/frame', { udid: udid.toLowerCase() })) as IosFrame).frameId, 'first')
    const tapped = await client.call('simulator/tap', { udid, x: 10, y: 20, frameId: 'first' }) as { outcome: string; frame: IosFrame }
    assert.deepEqual([tapped.outcome, tapped.frame.frameId], ['tapped', 'second'])
    const stale = await client.call('simulator/tap', { udid, x: 10, y: 20, frameId: 'old' }) as { outcome: string }
    assert.equal(stale.outcome, 'stale')
    assert.deepEqual(taps[0], [udid, 10, 20, 'first'])
    // Bad params and unknown or non-iOS devices never reach the engine.
    await assert.rejects(client.call('simulator/tap', { udid, x: -1, y: 0, frameId: 'a' }))
    await assert.rejects(client.call('simulator/tap', { udid, x: 1.5, y: 0, frameId: 'a' }))
    await assert.rejects(client.call('simulator/tap', { udid: 'BBBBBBBB-1111-1111-1111-111111111111', x: 1, y: 1, frameId: 'a' }), /no longer available/)
    assert.equal(taps.length, 2)
  } finally { client.close(); await stop(rig) }
})
