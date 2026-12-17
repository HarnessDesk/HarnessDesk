import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import test from 'node:test'
import { ExtensionKernel, IosEngine } from '@harnessdesk/cordis-host'
import { simulatorPlugin } from '@harnessdesk/plugins'
import { runtimeId, sessionId, testRunTool } from '@harnessdesk/protocol'
import { SessionIndex } from '../src/session-index.js'
import { Pictures } from '../src/pictures.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { decode, encode } from '../src/picture-sheet.js'
import { tempDir } from './scratch.js'

test('the built-in simulator tool reserves and captures three sizes into a real conversation sheet without a browser grant', async t => {
  const runtime = runtimeId('example'), id = sessionId('one')
  const index = new SessionIndex(':memory:')
  index.upsert({ runtime, id, createdAt: 1, updatedAt: 1, cwd: '/demo', status: { type: 'idle' } })
  const claims = index.simulators(runtime, id)
  const devices = ['iPhone SE', 'iPhone Pro Max', 'iPad'].map((name, i) =>
    ({ name, state: 'Booted', udid: '00000000-0000-0000-0000-00000000000' + i }))
  const personal = devices.map(d => ({ ...d, udid: d.udid.replace(/^0/, 'F') }))
  const allocated: typeof devices = []
  const calls: string[][] = []
  const engine = new IosEngine({
    claims: scope => {
      assert.equal(scope.sessionId, id)
      assert.equal(scope.runtime, runtime)
      return claims
    },
    run: async (binary, args) => {
      calls.push([binary, ...args])
      if (args[1] === 'create') {
        const device = devices.find(d => d.name === args[3])!
        allocated.push({ ...device, name: args[2]! })
        return { stdout: device.udid, stderr: '' }
      }
      const stdout = args[1] === 'list' ? JSON.stringify({
        devices: { 'iOS-27': [...personal, ...allocated] },
        runtimes: [{ identifier: 'iOS-27', supportedDeviceTypes: devices.map(d => ({ name: d.name, identifier: d.name })) }],
      }) : ''
      if (args[3] === 'screenshot') await writeFile(args[4]!, encode({ width: 2, height: 3, data: Buffer.alloc(24, 255) }))
      return { stdout, stderr: '' }
    },
  })
  const kernel = new ExtensionKernel({ iosEngine: engine })
  t.after(async () => { await kernel.dispose(); index.close() })
  const pictures = new Pictures(new EvidenceStore(tempDir('hd-sizes-')), {} as never, () => ({} as never))
  kernel.setPictureEngine(pictures)
  await kernel.load(simulatorPlugin)
  await new Promise(resolve => setTimeout(resolve, 60))
  const tool = kernel.list('tool').find(t => t.name === 'ios_screenshots_on')!
  const result = await kernel.invokeTool(tool.id, { path: '/Demo.app', bundleId: 'com.example.demo', url: 'demo://cart', settleMs: 0 },
    { runtime, sessionId: id })
  assert.ok(result.ok, JSON.stringify(result))
  const first = result.content[0]
  assert.ok(first?.type === 'text')
  const { saved, skipped } = JSON.parse(first.text)
  assert.equal(saved.length, 3)
  assert.equal(allocated.length, 3)
  assert.equal(calls.some(call => personal.some(d => call.includes(d.udid))), false)
  assert.ok(allocated.every(d => d.name.startsWith('HarnessDesk ') && claims.created(d.udid)))
  assert.match(skipped[0], /Foldable.*No compatible/)
  for (const picture of saved) assert.equal((await pictures.read(picture.id)).name, picture.name)
  const images = result.content.filter(p => p.type === 'image')
  assert.equal(images.length, 1)
  assert.equal(decode(Buffer.from(images[0]!.url.split(',')[1]!, 'base64')).height, 62)
  assert.equal(index.get(runtime, id)?.simulator?.count, 3)
  for (const d of devices) for (const [verb, value] of [['install','/Demo.app'],['launch','com.example.demo'],['openurl','demo://cart']]) {
    assert.ok(calls.some(c => c.join(' ') === `xcrun simctl ${verb} ${d.udid} ${value}`))
  }
})

test('only the sandboxed simulator build is an app run in a read-only test checkout', () => {
  assert.equal(testRunTool('simulator', 'ios_build'), true)
  assert.equal(testRunTool('simulator', 'ios_install'), false)
  assert.equal(testRunTool('other', 'ios_build'), false)
})
