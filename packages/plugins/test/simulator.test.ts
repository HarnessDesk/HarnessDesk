import assert from 'node:assert/strict'
import test from 'node:test'
import { simulatorPlugin } from '../src/simulator.js'

const pngUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg=='

interface Tool { name: string; description: string; inputSchema: { properties: Record<string, unknown>; $defs?: Record<string, unknown>; additionalProperties?: boolean }; execute(args: Record<string, unknown>): Promise<unknown> }
const fixture = (appearance = 'light') => {
  const calls: unknown[][] = []
  const record = (name: string, result?: unknown) => async (...args: unknown[]) => { calls.push([name, ...args]); return result }
  const ios = {
    appLog: record('appLog', 'log'), crashReports: record('crashReports', []), build: record('build'),
    reserveSize: async (size: string) => { if (size === 'foldable') throw new Error('missing type'); return { udid: size, name: size } },
    booted: record('booted', { udid: 'B', name: 'iPhone B', runtime: 'iOS-27' }), screenshot: record('screenshot', pngUrl), boot: record('boot'), install: record('install'), launch: record('launch'), terminate: record('terminate'), tap: record('tap'), openUrl: record('openUrl'),
    interact: record('interact', { udid: 'B', width: 1, height: 1, frameId: 'frame-B', url: pngUrl, mimeType: 'image/png' }),
    frame: record('frame', { udid: 'B', width: 1, height: 1, frameId: 'frame-B', url: pngUrl, mimeType: 'image/png' }),
    diagnose: record('diagnose', { available: true, code: 'ready', message: 'iOS Simulator is ready.' }),
    getAppearance: record('getAppearance', 'light'), setAppearance: record('setAppearance', appearance),
  }
  const tools = new Map<string, Tool>()
  simulatorPlugin.plugin.apply({ tools: { register: (tool: Tool) => tools.set(tool.name, tool) }, ios,
    pictures: { compare: record('compare', { id: 'sheet', url: pngUrl }), save: record('save', { id: 'id', name: 'menu', path: '/evidence/menu.png' }) } } as never)
  return { calls, tools, run: (name: string, args: Record<string, unknown> = {}) => tools.get(name)!.execute(args) }
}

test('saving a named simulator frame preserves its metadata and picture', async () => {
  const { run, calls } = fixture()
  const result = await run('ios_screenshot', { udid: 'B', saveAs: 'menu' })
  assert.deepEqual(calls.at(-1)?.slice(0, 3), ['save', pngUrl, 'menu'])
  assert.match(JSON.stringify(result), /frame-B.*Saved picture id menu .*image\/png/)
})

test('explicit target is used by action and screenshot at the tool surface', async () => {
  const { calls, run, tools } = fixture()
  await run('ios_launch', { bundleId: 'com.example.App', udid: 'B' })
  assert.deepEqual(calls, [['booted', 'B'], ['launch', 'com.example.App', 'B'], ['frame', 'B']])
  for (const [name, tool] of tools) if (!['ios_devices', 'ios_diagnose', 'ios_screenshots_on'].includes(name)) assert.ok(tool.inputSchema.properties['udid'], name)
})

test('boot options and structured screenshot metadata reach the tool result', async () => {
  const { calls, run } = fixture()
  const result = await run('ios_boot', { udid: 'B', openWindow: false })
  assert.deepEqual(calls, [['boot', 'B', { openWindow: false }], ['frame', 'B']])
  assert.match(JSON.stringify(result), /B.*1.*1.*frame-B/)
})

test('invalid appearance is rejected', async () => {
  const { calls, run } = fixture()
  await assert.rejects(run('ios_set_appearance', { appearance: 'sepia' }), /appearance.*light.*dark/i)
  assert.deepEqual(calls, [])
})

test('set/readback disagreement is reported', async () => {
  const { calls, run } = fixture()
  const result = await run('ios_set_appearance', { appearance: 'dark', udid: 'B' })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { requested: 'dark', observed: 'light', applied: false })
  assert.deepEqual(calls, [['booted', 'B'], ['setAppearance', 'dark', 'B']])
})

test('diagnosis and appearance reads use only the iOS capability', async () => {
  const { calls, run } = fixture()
  assert.deepEqual(simulatorPlugin.manifest.permissions, { ios: true })
  assert.match(JSON.stringify(await run('ios_diagnose')), /ready/)
  assert.equal(await run('ios_get_appearance', { udid: 'B' }), 'light')
  assert.deepEqual(calls, [['diagnose'], ['booted', 'B'], ['getAppearance', 'B']])
})


test('all udid schemas require a UUID', () => {
  const { tools } = fixture()
  const valid = '00000000-0000-0000-0000-00000000000A'
  for (const [name, tool] of tools) {
    if (['ios_devices', 'ios_diagnose', 'ios_screenshots_on'].includes(name)) continue
    const property = tool.inputSchema.properties['udid'] as { pattern?: string; $ref?: string }
    const schema = (property.$ref ? tool.inputSchema.$defs?.['udid'] : property) as { pattern?: string }
    assert.equal(typeof schema.pattern, 'string', `${name} has a UUID pattern`)
    const pattern = new RegExp(schema.pattern!)
    assert.ok(pattern.test(valid), `${name} accepts a UUID`)
    for (const invalid of ['--help', 'booted', 'iPhone Test', 'B', valid + 'extra', ' ' + valid]) {
      assert.equal(pattern.test(invalid), false, `${name} refuses ${invalid}`)
    }
  }
})

test('bundle-id options are refused before the tool resolves a simulator', async () => {
  const { calls, run } = fixture()
  await assert.rejects(run('ios_launch', { bundleId: '--help' }), /bundle.*begin.*-/i)
  await assert.rejects(run('ios_terminate', { bundleId: '--help' }), /bundle.*begin.*-/i)
  assert.deepEqual(calls, [])
})

test('appearance application status distinguishes matches from unsupported and unknown', async () => {
  for (const observed of ['dark', 'unsupported', 'unknown']) {
    const { run } = fixture(observed)
    const result = await run('ios_set_appearance', { appearance: 'dark', udid: 'B' })
    assert.deepEqual(JSON.parse(JSON.stringify(result)), { requested: 'dark', observed, applied: observed === 'dark' })
  }
})

test('ios_devices refuses additional schema properties', () => {
  assert.equal(fixture().tools.get('ios_devices')!.inputSchema.additionalProperties, false)
})

test('native input tools have local definitions, UUID targeting and no generic permissions', () => {
  const {tools}=fixture()
  for(const name of ['ios_long_press','ios_swipe','ios_drag','ios_pinch','ios_rotate_gesture','ios_text','ios_key','ios_button','ios_rotate','ios_keyboard']) {
    const tool=tools.get(name)
    assert.ok(tool,`${name} is registered`)
    assert.equal(tool.inputSchema.additionalProperties,false)
    assert.ok('$defs' in tool.inputSchema)
  }
})
test('tap and new tools use atomic interact and apply bounded defaults', async () => {
  const {calls,run}=fixture()
  await run('ios_tap',{x:0,y:0,udid:'B',frameId:'frame-B'})
  await run('ios_long_press',{x:0,y:0,udid:'B'})
  await run('ios_key',{key:'return',udid:'B'})
  assert.deepEqual(calls,[
    ['interact',{kind:'tap',x:0,y:0,frameId:'frame-B'},'B'],
    ['interact',{kind:'longPress',x:0,y:0,durationMs:750},'B'],
    ['interact',{kind:'key',key:'return',count:1},'B'],
  ])
})

test('text and key descriptions have no coordinate or distance instructions', () => {
  const {tools}=fixture()
  for(const name of ['ios_text','ios_key'])assert.doesNotMatch(tools.get(name)!.description,/coordinates|distances/i)
})

test('a tap sequence delivers one bounded interaction and returns one PNG', async () => {
  const { calls, run } = fixture()
  const points = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }]
  const result = await run('ios_tap_sequence', { points, udid: 'B', frameId: 'frame-B' })
  assert.deepEqual(calls, [['interact', { kind: 'tapSequence', points, intervalMs: 160, frameId: 'frame-B' }, 'B']])
  assert.equal((result as { type: string }[]).filter(part => part.type === 'image').length, 1)
})

test('gesture evidence keeps saveAs out of native input', async () => {
  const { calls, run } = fixture()
  await run('ios_long_press', { x: 0, y: 0, saveAs: 'pressed' })
  assert.deepEqual(calls[0], ['interact', { kind: 'longPress', x: 0, y: 0, durationMs: 750 }, undefined])
  assert.deepEqual(calls[1]?.slice(0, 3), ['save', pngUrl, 'pressed'])
})

test('size capture opens the same link on each available device and returns one sheet', async () => {
  const { calls, run } = fixture()
  const result = await run('ios_screenshots_on', { path: '/Demo.app', bundleId: 'com.example.demo', url: 'demo://cart', settleMs: 0 })
  for (const verb of ['install', 'launch', 'openUrl', 'save']) assert.equal(calls.filter(c => c[0] === verb).length, 3, verb)
  assert.deepEqual(calls.filter(c => c[0] === 'openUrl').map(c => c.slice(1)), ['small', 'large', 'tablet'].map(id => ['demo://cart', id]))
  assert.equal(calls.at(-1)?.[0], 'compare')
  assert.match(JSON.stringify(result), /foldable.*missing/i)
  assert.equal((result as { type: string }[]).filter(p => p.type === 'image').length, 1)
})

test('log, crash and build tools pass typed inputs and pin explicit destinations', async () => {
  const { calls, run } = fixture()
  await run('ios_app_log', { bundleId: 'com.example.demo', level: 'info', lines: 20, udid: 'B' })
  await run('ios_crash_reports', { bundleId: 'com.example.demo', id: 'report', udid: 'B' })
  const id = '00000000-0000-0000-0000-000000000002'
  const destination = 'platform=iOS Simulator,id=' + id
  await run('ios_build', { scheme: 'Demo', destination })
  assert.deepEqual(calls, [
    ['appLog', { bundleId: 'com.example.demo', level: 'info', lines: 20 }, 'B'],
    ['crashReports', 'com.example.demo', 'report', 'B'],
    ['build', { scheme: 'Demo', destination }, id],
  ])
})
