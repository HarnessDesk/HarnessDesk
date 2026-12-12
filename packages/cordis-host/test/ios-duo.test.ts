import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { IosEngine, IosStaleFrameError } from '../src/ios-engine.js'
import { PNG } from './fixtures/ios.js'

const duo = '22222222-2222-2222-2222-222222222222'

/** A PNG header for the given size followed by filler: the engine reads only the size and the byte count. */
const png = (width: number, height: number, bytes: number): Buffer => {
  const header = Buffer.from(PNG.subarray(0, 33))
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return Buffer.concat([header, Buffer.alloc(Math.max(0, bytes - 33))])
}
const LIT = 1_000_000
const DARK = 20_000
const SIZES: Record<string, [number, number]> = { '1': [1398, 2034], '3': [2007, 2853] }

const screen = (id: number, name: string, deviceName: string, orientation = 'Portrait') => {
  const [width, height] = SIZES[String(id)] ?? [720, 480]
  const [w, h] = orientation.startsWith('Landscape') ? [height, width] : [width, height]
  return `    (${id}) ${name}:\n        Screen ID: ${id}\n        Name: ${name}\n        Device Name: ${deviceName}\n        Screen Type: Integrated\n        Pixel Size: {${w}, ${h}}\n        UI Orientation: ${orientation}\n`
}
const tvOut = '    (2) TVOut:\n        Screen ID: 2\n        Device Name: external-0\n        Screen Type: TVOut\n        Pixel Size: {720, 480}\n        UI Orientation: Ambiguous\n'

interface Rig { bytes: Record<string, number>; fail: Set<string>; orientation: string; shots: string[][] }
/** A simctl that, like the real one on a two-screen device, refuses a screenshot that names no display. */
const simctl = (rig: Rig) => async (_bin: string, args: readonly string[]) => {
  if (args[1] === 'list') return { stdout: JSON.stringify({ devices: { iOS: [{ udid: duo, name: 'iPhone Duo', state: 'Booted' }] } }), stderr: '' }
  if (args[3] === 'enumerate') return { stdout: screen(1, 'LCD', 'primary', rig.orientation) + tvOut + screen(3, 'LCD-1', 'primary-1'), stderr: '' }
  if (args[3] === 'screenshot') {
    rig.shots.push([...args])
    const display = args.find((arg) => arg.startsWith('--display='))?.slice('--display='.length)
    if (display === undefined) throw new Error('--display=1 LCD (primary) 1398x2034 · Invalid argument')
    if (rig.fail.has(display)) throw new Error(`display ${display} could not be captured`)
    const [w, h] = SIZES[display]!
    writeFileSync(args.at(-1)!, rig.orientation.startsWith('Landscape') && display === '1' ? png(h, w, rig.bytes[display]!) : png(w, h, rig.bytes[display]!))
  }
  return { stdout: '', stderr: '' }
}
const rigOf = (bytes: Record<string, number>, fail: string[] = []): Rig => ({ bytes, fail: new Set(fail), orientation: 'Portrait', shots: [] })
const engineOf = (rig: Rig, inputs: unknown[] = []) =>
  new IosEngine({ run: simctl(rig) as never, input: { request: async (...args: unknown[]) => { inputs.push(args); return {} } } })
const displays = (rig: Rig) => rig.shots.map((args) => args.find((arg) => arg.startsWith('--display=')))

for (const [lit, size] of [['1', 1398], ['3', 2007]] as const) {
  test(`a two-screen simulator is captured on the lit screen (${lit})`, async () => {
    const rig = rigOf(lit === '1' ? { '1': LIT, '3': DARK } : { '1': DARK, '3': LIT })
    const frame = await engineOf(rig).frame(duo)
    assert.equal(frame.width, size)
    assert.ok(rig.shots.every((args) => args.some((arg) => arg.startsWith('--display='))))
    assert.deepEqual(displays(rig), ['--display=1', '--display=3'])
  })
}

test('both screens dark right after boot is reported as not ready, not guessed', async () => {
  const rig = rigOf({ '1': DARK, '3': DARK + 5_000 })
  await assert.rejects(engineOf(rig).frame(duo), /not ready/i)
})

test('a tie of two lit screens keeps the one that was lit before', async () => {
  const rig = rigOf({ '1': LIT, '3': DARK })
  const engine = engineOf(rig)
  assert.equal((await engine.frame(duo)).width, 1398)
  rig.bytes = { '1': 1_000_000, '3': 1_200_000 }
  assert.equal((await engine.frame(duo)).width, 1398)
  // Once the earlier screen goes dark the other, now clearly lit, one is used.
  rig.bytes = { '1': DARK, '3': LIT }
  assert.equal((await engine.frame(duo)).width, 2007)
})

test('one screen failing to capture does not lose the other', async () => {
  const rig = rigOf({ '1': LIT, '3': LIT }, ['3'])
  assert.equal((await engineOf(rig).frame(duo)).width, 1398)
  await assert.rejects(engineOf(rigOf({ '1': LIT, '3': LIT }, ['1', '3'])).frame(duo), /could not be captured/)
})

test('a one-screen simulator is still captured without naming a display', async () => {
  const shots: string[][] = []
  const engine = new IosEngine({
    run: (async (_bin: string, args: readonly string[]) => {
      if (args[1] === 'list') return { stdout: JSON.stringify({ devices: { iOS: [{ udid: duo, state: 'Booted' }] } }), stderr: '' }
      if (args[3] === 'enumerate') return { stdout: screen(1, 'LCD', 'primary'), stderr: '' }
      if (args[3] === 'screenshot') { shots.push([...args]); writeFileSync(args.at(-1)!, PNG) }
      return { stdout: '', stderr: '' }
    }) as never,
    input: { request: async () => ({}) },
  })
  await engine.frame(duo)
  assert.equal(shots.length, 1)
  assert.ok(!shots[0]!.some((arg) => arg.startsWith('--display=')))
})

test('a person tap on the main screen goes through; on a stale frame it refreshes and sends no input', async () => {
  const inputs: unknown[] = []
  const engine = engineOf(rigOf({ '1': LIT, '3': DARK }), inputs)
  const seen = await engine.frame(duo)
  assert.equal((await engine.tapFrame(duo, 0, 0, seen.frameId)).outcome, 'tapped')
  assert.equal(inputs.length, 1)
  const stale = await engine.tapFrame(duo, 0, 0, seen.frameId.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')))
  assert.equal(stale.outcome, 'stale')
  assert.equal(inputs.length, 1)
  assert.match(stale.frame.frameId, /^[A-Za-z0-9_-]{64}$/)
})

test('taps are refused, with a reason, while the second screen is the lit one', async () => {
  const inputs: unknown[] = []
  const engine = engineOf(rigOf({ '1': DARK, '3': LIT }), inputs)
  const seen = await engine.frame(duo)
  await assert.rejects(engine.tapFrame(duo, 0, 0, seen.frameId), /second screen/)
  assert.equal(inputs.length, 0)
})

test('a tap on a frame from before a rotation is stale, even when its point is out of bounds now', async () => {
  const rig = rigOf({ '1': LIT, '3': DARK })
  const inputs: unknown[] = []
  const engine = engineOf(rig, inputs)
  const portrait = await engine.frame(duo)
  rig.orientation = 'LandscapeLeft'
  // (1397, 2033) is inside the portrait frame and outside the landscape one that is on screen now.
  const result = await engine.tapFrame(duo, 1397, 2033, portrait.frameId)
  assert.equal(result.outcome, 'stale')
  assert.equal(inputs.length, 0)
  await assert.rejects(engine.interact({ kind: 'tap', x: 1397, y: 2033, frameId: portrait.frameId }, duo), IosStaleFrameError)
})
