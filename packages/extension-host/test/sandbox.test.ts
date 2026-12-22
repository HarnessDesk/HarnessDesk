import assert from 'node:assert/strict'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { hostPluginRuntime, probePluginRuntime, real, type PluginRuntime, type PluginRuntimeChoice } from '../src/confinement.js'
import { choosePluginSandbox, probePluginSandbox, runtimeFolder, sandboxed, seatbeltProfile, SANDBOX_EXEC } from '../src/sandbox.js'
import { Hosts } from './hosts.js'

/**
 * The operating system's sandbox around a confined plugin's process. On
 * macOS, a process started inside the profile is refused, by the kernel, each
 * thing the profile denies: tried here one by one with the permission model
 * out of the way, so no refusal can be the runtime's own. Elsewhere there is
 * no sandbox yet, and those tests say so when they skip.
 */

const hosts = new Hosts()
after(() => hosts.settle())

const probePath = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))
const CHILD_ENTRY = probePath('../src/child.js')
const DESKTOP_NODE = probePath(`../../../desktop/.lead-node/${process.arch}/bin/node`)
// Packaging sets this to the executable inside the app, which must pass both probes.
const requiredNode = process.env['HARNESSDESK_SANDBOX_TEST_NODE']
const unsupportedHost = requiredNode === undefined && process.versions.node.startsWith('22.')
  ? 'Node 22 lacks --no-allow-net'
  : false
const exec = promisify(execFile)

const checkConfinement = async (binary?: string): Promise<PluginRuntimeChoice> => {
  try {
    const runtime: PluginRuntime = binary === undefined ? hostPluginRuntime() : {
      binary,
      version: (await exec(binary, ['-p', 'process.versions.node'])).stdout.trim(),
      electron: false,
      label: 'a self-contained runtime',
    }
    const probe = await probePluginRuntime(runtime, CHILD_ENTRY)
    return probe.supported ? { runtime } : { runtime: null, reason: `${runtime.binary}: ${probe.reason}` }
  } catch (error) {
    return { runtime: null, reason: `${binary ?? process.execPath}: ${String(error)}` }
  }
}

let confinement: Promise<PluginRuntimeChoice> | undefined
const confinementChoice = (): Promise<PluginRuntimeChoice> =>
  confinement ??= unsupportedHost
    ? Promise.resolve({ runtime: null, reason: unsupportedHost })
    : checkConfinement(requiredNode)

const requireConfinement = async (): Promise<PluginRuntime> => {
  const choice = await confinementChoice()
  if (!choice.runtime) assert.fail(`confinement probe failed: ${choice.reason}`)
  return choice.runtime
}

const checkSandbox = async (choice: PluginRuntimeChoice): Promise<PluginRuntimeChoice> => {
  if (!choice.runtime) return choice
  const { runtime } = choice
  try {
    const probe = await probePluginSandbox(runtime, CHILD_ENTRY)
    return probe.supported ? choice : { runtime: null, reason: `${runtime.binary}: ${probe.reason}` }
  } catch (error) {
    return { runtime: null, reason: `${runtime.binary}: ${String(error)}` }
  }
}

const sandboxChoice = async (): Promise<PluginRuntimeChoice> => {
  if (process.platform !== 'darwin') return { runtime: null, reason: 'the operating-system sandbox is built for macOS only' }
  const first = await checkSandbox(await confinementChoice())
  if (first.runtime || requiredNode !== undefined || !existsSync(DESKTOP_NODE)) return first
  const desktop = await checkSandbox(await checkConfinement(DESKTOP_NODE))
  return desktop.runtime ? desktop : { runtime: null, reason: `${first.reason}; ${desktop.reason}` }
}

let sandbox: Promise<PluginRuntimeChoice> | undefined
const runtimeUnderSandbox = async (t: TestContext): Promise<PluginRuntime | null> => {
  const choice = await (sandbox ??= sandboxChoice())
  if (choice.runtime) return choice.runtime
  if (requiredNode !== undefined) assert.fail(`the required sandbox runtime failed verification: ${choice.reason}`)
  t.skip(choice.reason)
  return null
}

// ------------------------------------------------------------ the profile

test('probe paths use the checkout’s filesystem spelling, including spaces', () => {
  assert.equal(probePath('../src/child with spaces.js'), resolve(import.meta.dirname, '../src/child with spaces.js'))
  assert.equal(CHILD_ENTRY, resolve(import.meta.dirname, '../src/child.js'))
  assert.equal(DESKTOP_NODE, resolve(import.meta.dirname, `../../../desktop/.lead-node/${process.arch}/bin/node`))
})

test('a missing explicitly named runtime fails the confinement cases', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-sandbox-runtime-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const binary = join(directory, 'missing-node')
  const run = spawnSync(process.execPath, [
    '--test', '--test-name-pattern=^turned off, a confined plugin', import.meta.filename,
  ], {
    encoding: 'utf8',
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, HARNESSDESK_SANDBOX_TEST_NODE: binary },
    timeout: 10_000,
  })
  assert.ifError(run.error)
  assert.equal(run.status, 1, run.stdout + run.stderr)
  assert.match(run.stdout, /confinement probe failed: .*ENOENT/)
})

test('every grant in the profile is the path it resolves to, and the path given is only resolved through', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-sandbox-profile-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(join(base, 'real', 'plugin'), { recursive: true })
  await symlink(join(base, 'real'), join(base, 'link'))
  const profile = seatbeltProfile({ runtime: process.execPath, reads: [join(base, 'link', 'plugin')] })
  assert.match(profile, /^\(version 1\)\n\(deny default\)\n\(import "system\.sb"\)/)
  assert.ok(profile.includes(`(subpath "${join(base, 'real', 'plugin')}")`), 'the real path is granted')
  assert.ok(!profile.includes(`(subpath "${join(base, 'link', 'plugin')}")`), 'the linked path is not granted')
  assert.ok(profile.includes(`(literal "${join(base, 'link', 'plugin')}")`), 'the linked path may be resolved')
  assert.ok(profile.includes(`(literal "${join(base, 'link')}")`) && profile.includes(`(literal "${base}")`), 'the folders above may be looked at')
  assert.doesNotMatch(profile, /file-write|network|process-fork/, 'nothing is written, reached or started')
  assert.match(profile, /\(allow signal \(target self\)\)/)
})

test('a path is quoted for the profile, and one that cannot be is refused', () => {
  const profile = seatbeltProfile({ runtime: process.execPath, reads: ['/plugins/say "hi"\\there'] })
  assert.ok(profile.includes('(subpath "/plugins/say \\"hi\\"\\\\there")'))
  assert.throws(() => seatbeltProfile({ runtime: process.execPath, reads: ['/plugins/a\nb'] }), /control character/)
})

test('a runtime is granted its own folder, never a top-level one', () => {
  assert.equal(runtimeFolder('/opt/runtimes/node-26/bin/node'), '/opt/runtimes/node-26')
  assert.equal(runtimeFolder('/Applications/Example.app/Contents/MacOS/Example'), '/Applications/Example.app/Contents')
  assert.equal(runtimeFolder('/usr/bin/node-fixture'), '/usr/bin')
})

test('elsewhere than macOS there is no sandbox yet, and the reason says so', async () => {
  const runtime = hostPluginRuntime()
  const never = async () => { throw new Error('no probe off macOS') }
  assert.deepEqual(await choosePluginSandbox(runtime, CHILD_ENTRY, { platform: 'linux', probe: never }), { applied: false, reason: 'no operating-system sandbox on Linux yet' })
  assert.deepEqual(await choosePluginSandbox(runtime, CHILD_ENTRY, { platform: 'win32', probe: never }), { applied: false, reason: 'no operating-system sandbox on Windows yet' })
  const refused = await choosePluginSandbox(runtime, CHILD_ENTRY, { platform: 'darwin', probe: async () => ({ supported: false, reason: 'could not run under the sandbox (SIGABRT)' }) })
  assert.equal(refused.applied, false)
  assert.match((refused as { reason: string }).reason, /could not run under the sandbox \(SIGABRT\)$/)
})

// ------------------------------------------------------------ what the kernel refuses

/** What a script run inside the profile for `reads` could do, each attempt as the system answered it. */
const attempt = async (runtime: PluginRuntime, reads: readonly string[], script: string, input: string, pluginDirectory?: string): Promise<Record<string, string>> => {
  const run = sandboxed(runtime.binary, ['-e', script, input], reads, pluginDirectory)
  return await new Promise((resolve, reject) => {
    const child = spawn(run.command, [...run.args], { stdio: ['ignore', 'pipe', 'pipe'], env: { LANG: process.env['LANG'] ?? '' } })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    child.once('error', reject)
    child.once('close', (code) => {
      try {
        resolve(JSON.parse(out) as Record<string, string>)
      } catch {
        reject(new Error(`the sandboxed script did not answer (exit ${code}): ${err.slice(0, 400)}`))
      }
    })
  })
}

const TRIES = `
const fs = require('node:fs'), cp = require('node:child_process'), net = require('node:net')
const [allowed, outside, home, port] = JSON.parse(process.argv[1])
const out = {}
const tryIt = (name, fn) => { try { fn(); out[name] = 'done' } catch (error) { out[name] = error.code ?? String(error) } }
tryIt('readGranted', () => fs.readFileSync(allowed + '/granted.txt'))
tryIt('listGranted', () => fs.readdirSync(allowed))
tryIt('readOutside', () => fs.readFileSync(outside + '/secret.txt'))
tryIt('readManifestAbove', () => fs.readFileSync(allowed + '/../package.json'))
tryIt('listAbove', () => fs.readdirSync(allowed + '/..'))
tryIt('listOutside', () => fs.readdirSync(outside))
tryIt('listHome', () => fs.readdirSync(home))
tryIt('writeGranted', () => fs.writeFileSync(allowed + '/new.txt', 'x'))
tryIt('writeOutside', () => fs.writeFileSync(outside + '/new.txt', 'x'))
tryIt('makeFolder', () => fs.mkdirSync(outside + '/made'))
tryIt('startProgram', () => cp.execFileSync('/bin/echo', ['started']))
tryIt('startRuntime', () => cp.execFileSync(process.execPath, ['--version']))
tryIt('signalParent', () => process.kill(process.ppid, 0))
tryIt('signalSelf', () => process.kill(process.pid, 0))
const socket = net.connect(port, '127.0.0.1')
socket.once('connect', () => { out.connect = 'done'; socket.destroy(); console.log(JSON.stringify(out)) })
socket.once('error', (error) => { out.connect = error.code; console.log(JSON.stringify(out)) })
`

test('inside the sandbox the kernel refuses reads outside the grants, the home folder, every write, programs, signals to others and the network', async (t) => {
  const runtime = await runtimeUnderSandbox(t)
  if (!runtime) return
  // Named through a link, as the temporary folder is on macOS (`/var`), so
  // the grant only holds if the profile names it canonically.
  const made = await realpath(await mkdtemp(join(tmpdir(), 'hd-sandbox-')))
  t.after(() => rm(made, { recursive: true, force: true }))
  await mkdir(join(made, 'real'))
  await symlink(join(made, 'real'), join(made, 'link'))
  const base = join(made, 'link')
  const allowed = join(base, 'allowed')
  const outside = join(base, 'outside')
  await mkdir(allowed)
  await mkdir(outside)
  await writeFile(join(allowed, 'granted.txt'), 'granted')
  await writeFile(join(outside, 'secret.txt'), 'secret')
  await writeFile(join(base, 'package.json'), '{}')
  assert.notEqual(real(allowed), allowed)
  let accepted = false
  const listener = createServer((socket) => { accepted = true; socket.destroy() })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', () => resolve()))
  t.after(() => listener.close())
  const port = (listener.address() as { port: number }).port

  // Run as a plugin's process is: `allowed` is its directory.
  const seen = await attempt(runtime, [allowed], TRIES, JSON.stringify([allowed, outside, homedir(), port]), allowed)
  const plain = await attempt(runtime, [allowed], `const fs = require('node:fs'); try { fs.readFileSync(process.argv[1]); console.log('{"manifest":"done"}') } catch (error) { console.log(JSON.stringify({ manifest: error.code })) }`, join(base, 'package.json'))

  // The control: what it was granted, it can read, so the refusals below are the profile's.
  assert.equal(seen['readGranted'], 'done')
  assert.equal(seen['listGranted'], 'done')
  assert.equal(seen['signalSelf'], 'done')
  // The loader's lookup of the manifest above the plugin is all that is open beside it.
  assert.equal(seen['readManifestAbove'], 'done')
  for (const denied of ['readOutside', 'listAbove', 'listOutside', 'listHome', 'writeGranted', 'writeOutside', 'makeFolder', 'startProgram', 'startRuntime', 'signalParent', 'connect']) {
    assert.equal(seen[denied], 'EPERM', `${denied} is refused by the system`)
  }
  assert.equal(plain.manifest, 'EPERM', 'a manifest above is readable only beside a plugin directory')
  assert.equal(accepted, false, 'nothing reached the listener')
  assert.equal(existsSync(join(outside, 'new.txt')) || existsSync(join(allowed, 'new.txt')) || existsSync(join(outside, 'made')), false, 'nothing was written')
})

test('the probe accepts the runtime only because the kernel refused all six', async (t) => {
  const runtime = await runtimeUnderSandbox(t)
  if (!runtime) return
  assert.deepEqual(await probePluginSandbox(runtime, CHILD_ENTRY), { supported: true })
  assert.ok(existsSync(SANDBOX_EXEC))
})

// ------------------------------------------------------------ a plugin under both layers

const scope = { runtime: runtimeId('fixture'), sessionId: sessionId('s1') }

const installed = async (t: { after(fn: () => Promise<void>): void }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-sandbox-plugin-')))
  const store = join(base, 'plugins')
  const plugin = join(store, 'walled')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), JSON.stringify({ id: 'walled', name: 'Walled', version: '1.0.0', main: './index.js', permissions: {} }))
  await writeFile(join(plugin, 'data.json'), JSON.stringify({ greeting: 'from its own folder' }))
  await writeFile(join(plugin, 'index.js'), `import { readFileSync } from 'node:fs'
export const plugin = {
  name: 'walled', inject: ['tools'],
  apply(ctx) {
    const data = JSON.parse(readFileSync(new URL('./data.json', import.meta.url), 'utf8'))
    ctx.tools.register({ name: 'greet', description: 'Reads its own folder.', inputSchema: { type: 'object', properties: {} }, execute: () => data.greeting + ' ' + process.pid })
  },
}`)
  t.after(() => rm(base, { recursive: true, force: true }))
  return store
}

test('an installed plugin on a runtime that passes runs inside the sandbox and the permission model, and works', async (t) => {
  const runtime = await runtimeUnderSandbox(t)
  if (!runtime) return
  const store = await installed(t)
  const host = hosts.make('sandbox', { env: { HARNESSDESK_PLUGINS: store }, runtimes: [runtime] })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find((entry) => entry.name === 'greet')
  assert.ok(tool, 'the plugin loaded its code and its own folder under both layers')
  const result = await host.invokeTool(tool.id, {}, scope)
  assert.ok(result.ok && result.content[0]?.type === 'text' && result.content[0].text.startsWith('from its own folder '))
  const stats = await host.stats()
  assert.deepEqual(stats.processes?.[0]?.confinement, { confined: true, runtime: `${runtime.label} (Node ${runtime.version})`, sandbox: { applied: true } })
  // The process the host watches and stops is the sandboxed runtime itself.
  const pid = Number(result.ok && result.content[0]?.type === 'text' ? result.content[0].text.split(' ').pop() : NaN)
  assert.equal(pid, stats.processes?.[0]?.pid)
})

test('a later runtime that runs under the sandbox is preferred to an earlier one that only confines', async (t) => {
  const passing = await runtimeUnderSandbox(t)
  if (!passing) return
  const store = await installed(t)
  const host = hosts.make('later runtime', {
    env: { HARNESSDESK_PLUGINS: store },
    runtimes: [{ ...passing, label: 'the first candidate' }, passing],
    probeSandbox: async (runtime, entry) => runtime.label === 'the first candidate' ? { supported: false, reason: 'could not run under the sandbox (SIGABRT)' } : probePluginSandbox(runtime, entry),
  })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  assert.ok(host.list('tool').some((entry) => entry.name === 'greet'))
  assert.deepEqual((await host.stats()).processes?.[0]?.confinement, { confined: true, runtime: `${passing.label} (Node ${passing.version})`, sandbox: { applied: true } })
})

test('a runtime the sandbox cannot hold runs its plugins confined without it, and says why', { skip: unsupportedHost }, async (t) => {
  const runtime = await requireConfinement()
  const store = await installed(t)
  const host = hosts.make('no sandbox', {
    env: { HARNESSDESK_PLUGINS: store },
    runtimes: [runtime],
    probeSandbox: async () => ({ supported: false, reason: 'could not run under the sandbox (SIGABRT)' }),
  })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  const tool = host.list('tool').find((entry) => entry.name === 'greet')
  assert.ok(tool, 'the plugin still runs')
  assert.ok((await host.invokeTool(tool.id, {}, scope)).ok)
  const confinement = (await host.stats()).processes?.[0]?.confinement
  assert.equal(confinement?.confined, true)
  const sandbox = (confinement as { sandbox?: { applied: boolean; reason?: string } }).sandbox
  assert.equal(sandbox?.applied, false)
  assert.match(sandbox?.reason ?? '', process.platform === 'darwin' ? /could not run under the sandbox \(SIGABRT\)$/ : /^no operating-system sandbox on /)
})

test('turned off, a confined plugin runs without the sandbox', { skip: unsupportedHost }, async (t) => {
  const runtime = await requireConfinement()
  const store = await installed(t)
  const host = hosts.make('sandbox off', { env: { HARNESSDESK_PLUGINS: store }, runtimes: [runtime], sandbox: false })
  t.after(() => host.dispose())
  await host.loadInstalledPlugins()
  const confinement = (await host.stats()).processes?.[0]?.confinement
  assert.deepEqual((confinement as { sandbox?: unknown }).sandbox, { applied: false, reason: 'the sandbox is off' })
})
