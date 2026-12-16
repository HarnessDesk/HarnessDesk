import assert from 'node:assert/strict'
import { test } from 'node:test'

import { androidPlugin } from '../src/android.js'

/**
 * #42 at the tool surface. The service puts a serial where adb reads it;
 * what is pinned here is that every tool hands the service the serial it was
 * given — and that the screenshot a tool answers with is of the device it
 * just acted on, not of whichever one adb would pick.
 */
interface Tool {
  readonly name: string
  readonly execute: (args: unknown) => Promise<unknown>
  readonly inputSchema: { readonly properties: Record<string, unknown> }
}

const withAndroid = () => {
  const calls: unknown[][] = []
  const record =
    (verb: string, answer?: unknown) =>
    async (...args: unknown[]) => {
      calls.push([verb, ...args])
      return answer
    }
  const android = {
    devices: record('devices', []),
    interact: record('interact', { url: 'data:image/png;base64,AAAA', frameId: 'after' }),
    install: record('install'),
    launch: record('launch'),
    frame: record('frame', { width: 256, height: 512, frameId: 'frame-a', url: 'data:image/png;base64,AAAA' }),
    tap: record('tap'),
    key: record('key'),
    text: record('text'),
    logcat: record('logcat', 'I/Tag: hello'),
  }
  const tools = new Map<string, Tool>()
  androidPlugin.plugin.apply({ tools: { register: (tool: Tool) => tools.set(tool.name, tool) }, android,
    pictures: { save: record('save', { id: 'id', name: 'home', path: '/evidence/home.png' }) } } as never)
  const run = (name: string, args: Record<string, unknown>) => tools.get(name)!.execute(args)
  return { tools, calls, run }
}

test('a named screenshot saves the chosen device’s picture', async () => {
  const { run, calls } = withAndroid()
  const result = await run('android_screenshot', { serial: 'emulator-5556', saveAs: 'home' })
  assert.deepEqual(calls[0], ['frame', 'emulator-5556'])
  assert.deepEqual(calls.at(-1)?.slice(0, 3), ['save', 'data:image/png;base64,AAAA', 'home'])
  assert.match(JSON.stringify(result), /Saved picture id home .*image\/png/)
})

test('every tool that acts on a device takes a serial', () => {
  const { tools } = withAndroid()
  const acting = [...tools.keys()].filter((name) => name !== 'android_devices')
  assert.equal(acting.length, 18)
  for (const name of acting) assert.ok(tools.get(name)!.inputSchema.properties['serial'], `${name} takes a serial`)
})

test('the serial reaches the device, and the screenshot after is of that device', async () => {
  const { calls, run } = withAndroid()
  const on = 'emulator-5556'
  await run('android_install', { path: '/tmp/app.apk', serial: on })
  await run('android_launch', { target: 'com.example', serial: on })
  await run('android_screenshot', { serial: on })
  await run('android_tap', { x: 3, y: 4, serial: on })
  await run('android_key', { key: 'BACK', serial: on })
  await run('android_text', { text: 'hi', serial: on })
  await run('android_logcat', { lines: 5, tag: 'MyTag', serial: on })
  assert.deepEqual(calls, [
    ['install', '/tmp/app.apk', on],
    ['launch', 'com.example', on],
    ['frame', on],
    ['frame', on],
    ['tap', 3, 4, on],
    ['frame', on],
    ['key', 'BACK', on],
    ['frame', on],
    ['text', 'hi', on],
    ['frame', on],
    ['logcat', 5, 'MyTag', on],
  ])
})

test('a serial that is blank or missing names no device, and one with space around it is trimmed', async () => {
  const { calls, run } = withAndroid()
  await run('android_install', { path: '/tmp/app.apk', serial: '   ' })
  await run('android_screenshot', {})
  await run('android_logcat', { serial: '' })
  await run('android_screenshot', { serial: ' emulator-5556\n' })
  assert.deepEqual(calls, [
    ['install', '/tmp/app.apk', undefined],
    ['frame', undefined],
    ['logcat', 100, undefined, undefined],
    ['frame', 'emulator-5556'],
  ])
})

test('gesture defaults, serial and optional evidence are kept separate', async () => {
  const { run, calls } = withAndroid()
  const from = { x: 5, y: 6 }, to = { x: 7, y: 8 }
  const result = await run('android_swipe', { from, to, serial: 'a', saveAs: 'after' })
  assert.deepEqual(calls[0], ['interact', { kind: 'swipe', from, to, durationMs: 350 }, 'a'])
  assert.match(JSON.stringify(result), /after.*Saved picture/)
})

test('the screenshot gives a frame id accepted by gestures', async () => {
  const { run } = withAndroid()
  assert.match(JSON.stringify(await run('android_screenshot', { serial: 'a' })), /256 × 512 pixels · frame-a/)
})
