import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { IosEngine } from '../src/ios-engine.js'
import { withIosScope } from '../src/ios-invocation.js'
import { runtimeId, sessionId } from '@harnessdesk/protocol'
import { iosService } from './fixtures/ios.js'

const id = '00000000-0000-0000-0000-000000000001'
const fresh = '00000000-0000-0000-0000-000000000002'
const scope = { runtime: runtimeId('example'), sessionId: sessionId('a'), workspaceRoot: '/demo' }
const device = { name: 'iPhone Small', state: 'Booted', udid: id, deviceTypeIdentifier: 'small' }
const list = { devices: { 'iOS-27': [device] } }
const ok = (stdout: string) => ({ stdout, stderr: '' })

function pool(...ids: string[]) {
  const created = new Set(ids)
  return { created: (udid: string) => created.has(udid), recordCreated: (udid: string) => { created.add(udid) } }
}

test('a free booted device is never adopted, even if configured, named like ours or explicitly held', async () => {
  const registry = pool(), held = new Set<string>(), calls: string[][] = []
  const personal = { ...device, name: 'HarnessDesk iPhone 1' }
  const devices = [personal]
  const engine = new IosEngine({
    getDefaultDevice: () => id,
    claims: () => ({
      ...registry, held: () => [...held], taken: () => false, hold: d => { held.add(d.udid) },
      request: async () => { assert.fail('unheld') },
    }),
    run: async (_, args) => {
      calls.push([...args])
      if (args[1] === 'list') return ok(JSON.stringify({ devices: { 'iOS-27': devices }, runtimes: [{
        identifier: 'iOS-27', supportedDeviceTypes: [{ identifier: 'other', name: 'iPhone Other' }, { identifier: 'small', name: device.name }],
      }] }))
      if (args[1] === 'create') { devices.push({ ...device, name: args[2]!, udid: fresh, state: 'Shutdown' }); return ok(fresh) }
      if (args[1] === 'boot') devices[1]!.state = 'Booted'
      return ok('')
    },
  })
  await withIosScope(scope, async () => {
    assert.equal((await engine.booted()).udid, fresh)
    assert.ok(registry.created(fresh))
    assert.equal(registry.created(id), false)
    assert.deepEqual(calls.find(c => c[1] === 'create'), ['simctl', 'create', 'HarnessDesk iPhone 2', 'small', 'iOS-27'])
    held.clear()
    assert.equal((await engine.booted(id)).udid, id)
    devices[1]!.state = 'Shutdown'
    assert.equal((await engine.booted()).udid, fresh)
    assert.equal(calls.filter(c => c[1] === 'boot' && c[2] === fresh).length, 2)
    assert.equal(calls.filter(c => c[1] === 'create').length, 1)
  })
})

test('host reserves once, avoids held devices, creates the default type and reuses the result', async () => {
  const calls: string[] = [], owned = new Set<string>()
  const registry = pool()
  let created = false
  const engine = new IosEngine({
    claims: () => ({
      ...registry, held: () => [...owned], taken: udid => udid === id,
      hold: d => { owned.add(d.udid) },
      request: async () => { throw new Error('Held by another conversation') },
    }),
    run: async (_, args) => {
      calls.push(args.join(' '))
      if (args[1] === 'list') return ok(JSON.stringify({ ...list, devices: { 'iOS-27': created ? [device, { ...device, udid: fresh }] : [device] },
        runtimes: [{ identifier: 'iOS-27', isAvailable: true, supportedDeviceTypes: [{ identifier: 'small', name: device.name }] }] }))
      if (args[1] === 'create') { created = true; return ok(fresh) }
      return ok('')
    },
  })
  await withIosScope(scope, async () => {
    await assert.rejects(engine.launch('com.example.demo', id), /another conversation/)
    const both = await Promise.all([engine.booted(), engine.booted()])
    assert.deepEqual(both.map(d => d.udid), [fresh, fresh])
    assert.equal(calls.filter(line => line.startsWith('simctl create ') && line.endsWith('small iOS-27')).length, 1)
    assert.ok(calls.includes('simctl boot ' + fresh))
    assert.ok(!calls.some(line => line.startsWith('simctl launch')))
  })
})

test('log show limits the app predicate, filters and tails, newest last', async () => {
  const calls: string[][] = []
  const engine = new IosEngine({ run: async (bin, args) => {
    calls.push([bin, ...args])
    return ok(args[1] === 'list' ? JSON.stringify(list) : 'old match\nnew match\nnoise\nlast match\n')
  } })
  assert.equal(await engine.appLog({ bundleId: 'com.example.demo', process: 'Demo', filter: 'match', level: 'debug', since: '2m', lines: 2 }, id), 'new match\nlast match')
  assert.deepEqual(calls.at(-1), ['xcrun', 'simctl', 'spawn', id, 'log', 'show', '--style', 'compact', '--last', '2m', '--predicate', 'subsystem == "com.example.demo" OR process == "Demo"', '--info', '--debug'])
  await assert.rejects(engine.appLog({ bundleId: 'x" OR true' }, id), /bundle/i)
  await assert.rejects(iosService({}, true).appLog({ bundleId: 'com.example.demo' }, id), /permission/)
})

test('crash ids are scoped to the app and simulator and never serve arbitrary files', async () => {
  const reports = await mkdtemp(join(tmpdir(), 'hd-reports-'))
  const body = (app: string, udid: string) => JSON.stringify({ bundleID: app }) + '\n' + JSON.stringify({
    procPath: '/Library/Developer/CoreSimulator/Devices/' + udid + '/data/Demo.app/Demo',
    exception: { type: 'EXC_BAD_ACCESS', signal: 'SIGSEGV' }, faultingThread: 1,
    threads: [{ frames: [{ symbol: 'unrelated' }] }, { triggered: true, frames: [{ symbol: 'checkout' }] }],
  })
  const full = body('com.example.demo', id)
  await writeFile(join(reports, 'Demo.ips'), full)
  await writeFile(join(reports, 'Other.ips'), body('com.example.other', id))
  await writeFile(join(reports, 'Elsewhere.ips'), body('com.example.demo', fresh))
  await symlink(join(reports, 'Demo.ips'), join(reports, 'alias.ips'))
  const engine = new IosEngine({ reports, run: async () => ok(JSON.stringify(list)) })
  const result = await engine.crashReports('com.example.demo', undefined, id)
  assert.ok(Array.isArray(result))
  assert.equal(result.length, 1)
  assert.match(JSON.stringify(result), /EXC_BAD_ACCESS.*checkout/)
  assert.doesNotMatch(JSON.stringify(result), /unrelated|Library/)
  assert.equal(await engine.crashReports('com.example.demo', result[0]!.id, id), full)
  await assert.rejects(engine.crashReports('com.example.demo', '../Other.ips', id), /report/i)
})

test('sandboxed build reports diagnostics even on nonzero exit and never returns the build log', async () => {
  const calls: string[][] = []
  const engine = new IosEngine({ buildRoot: await mkdtemp(join(tmpdir(), 'hd-build-')), run: async (bin, args, options) => {
    if (args[1] === 'list') return ok(JSON.stringify(list))
    calls.push([bin, ...args])
    assert.equal(options.cwd, scope.workspaceRoot)
    assert.ok(options.timeoutMs && options.timeoutMs <= 600000)
    return { stdout: 'CompileSwift private\n/demo/App.swift:8:3: warning: unused\n/demo/App.swift:12:4: error: missing\n** BUILD FAILED **',
      stderr: '', exitCode: 65 }
  } })
  const result = await withIosScope(scope, () => engine.build({ scheme: 'Demo' }, id))
  assert.deepEqual(result, { result: 'failed', diagnostics: ['/demo/App.swift:8: warning: unused', '/demo/App.swift:12: error: missing'], app: null })
  assert.match(calls[0]!.join(' '), /sandbox-exec.*xcodebuild -scheme Demo -destination platform=iOS Simulator,id=.*-derivedDataPath/s)
})

test('build success finds the scheme product under fresh host-owned DerivedData', async () => {
  const { mkdir } = await import('node:fs/promises')
  // The engine resolves its build root, so compare against the real path
  // (a default macOS temp folder sits behind the /var symlink).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-products-')))
  let app = ''
  const engine = new IosEngine({ buildRoot: root, run: async (_, args, opts) => {
    if (args[1] === 'list') return ok(JSON.stringify(list))
    const derived = args[args.indexOf('-derivedDataPath') + 1]!
    assert.ok(derived.startsWith(root + '/build-'))
    assert.equal(opts.cwd, '/demo')
    assert.ok(args.includes('generic/platform=iOS Simulator'))
    app = join(derived, 'Build/Products/Debug-iphonesimulator/Demo.app')
    await mkdir(app, { recursive: true })
    return ok('Link hidden details\n** BUILD SUCCEEDED **')
  } })
  const result = await withIosScope(scope, () => engine.build({ scheme: 'Demo', destination: 'generic/platform=iOS Simulator' }, id))
  assert.deepEqual(result, { result: 'succeeded', diagnostics: [], app })
  await assert.rejects(engine.build({ scheme: 'Demo' }, id), /checkout/)
})

test('size selection uses installed types, refuses a missing class and never borrows a held phone', async () => {
  const held: string[] = []
  const engine = new IosEngine({ claims: () => ({
    ...pool(fresh), held: () => held, hold: d => { held.push(d.udid) }, taken: value => value === id,
    request: async () => { assert.fail('must not ask to borrow for a sheet') },
  }), run: async (_bin, args) => {
    assert.equal(args[1], 'list')
    return ok(JSON.stringify({ devices: { 'iOS-27': [device, { ...device, udid: fresh, name: 'iPhone 15 Pro Max', deviceTypeIdentifier: 'large' }] } }))
  } })
  await withIosScope(scope, async () => {
    assert.equal((await engine.reserveSize('large')).udid, fresh)
    await assert.rejects(engine.reserveSize('foldable'), /No compatible/)
    assert.deepEqual(held, [fresh])
  })
})

test('a pending transfer cannot block the next free simulator', async () => {
  let release!: () => void, entered!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const asked = new Promise<void>(resolve => { entered = resolve })
  const engine = new IosEngine({ claims: () => ({
    ...pool(fresh), held: () => [], taken: udid => udid === id, hold: () => {},
    request: async () => { entered(); await pending; throw new Error('Refused') },
  }), run: async () => ok(JSON.stringify({ devices: { 'iOS-27': [device, { ...device, udid: fresh }] } })) })
  const blocked = assert.rejects(withIosScope(scope, () => engine.booted(id)), /Refused/)
  await asked
  try {
    const free = withIosScope({ ...scope, sessionId: sessionId('other') }, () => engine.booted())
    assert.equal(await Promise.race([free.then(d => d.udid), new Promise(resolve => setImmediate(resolve))]), fresh)
  } finally { release(); await blocked }
})

test('legacy crash summaries keep the crashing stack and stop before other threads', async () => {
  const reports = await mkdtemp(join(tmpdir(), 'hd-legacy-'))
  await writeFile(join(reports, 'Demo.crash'), [
    'Identifier: com.example.demo', 'Path: /Library/Developer/CoreSimulator/Devices/' + id + '/data/Demo.app/Demo',
    'Exception Type: EXC_CRASH', 'Thread 0 Crashed:', '0  Demo  checkout', '1  Demo  submit', '', 'Thread 1:', '0  unrelated',
  ].join('\n'))
  const engine = new IosEngine({ reports, run: async () => ok(JSON.stringify(list)) })
  const result = await engine.crashReports('com.example.demo', undefined, id)
  assert.match(JSON.stringify(result), /checkout.*submit/)
  assert.doesNotMatch(JSON.stringify(result), /unrelated/)
})

test('an unnamed installed call budgets inventory, creation and boot before the original operation', async () => {
  const { iosCallTimeoutMs } = await import('../src/ios-deadlines.js')
  const time = (args: string[]) => iosCallTimeoutMs({ method: 'frame', args })
  assert.ok(time([]) >= time([id]) + 260000)
})

test('a missing managed udid is never targeted and an unrelated phone cannot fill a size', async () => {
  const released: string[] = []
  const engine = new IosEngine({ claims: () => ({
    ...pool(fresh), held: () => [fresh], taken: () => false, hold: () => assert.fail('foreign device'),
    release: udid => { released.push(udid) }, request: async () => assert.fail('transfer'),
  }), run: async (_, args) => {
    assert.equal(args[1], 'list')
    return ok(JSON.stringify({ devices: { 'iOS-27': [{ name: 'iPhone SE', udid: id, state: 'Booted' }] } }))
  } })
  await withIosScope(scope, async () => {
    await assert.rejects(engine.reserveSize('small'), /No compatible/)
    assert.deepEqual(released, [fresh])
  })
})

test('a numbered managed device is matched by type even without a runtime type catalogue', async () => {
  const engine = new IosEngine({ claims: () => ({
    ...pool(id), held: () => [id], taken: () => false, hold: () => assert.fail('already reserved'),
    request: async () => assert.fail('transfer'),
  }), run: async (_, args) => {
    assert.equal(args[1], 'list')
    return ok(JSON.stringify({ devices: { 'iOS-27': [{ ...device, name: 'HarnessDesk iPhone 1',
      deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max' }] } }))
  } })
  await withIosScope(scope, async () => assert.equal((await engine.reserveSize('large')).udid, id))
})
