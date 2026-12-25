#!/usr/bin/env node
/**
 * Packaged-app smoke: launch the built `.app` and ask its catalogue whether
 * every bridge actually shipped.
 *
 * `pnpm verify` never packages the app, so a packaging defect is invisible to
 * every test and every dev launch — the workspace serves the bridges as
 * ordinary files. This script is the check that runs against the artifact a
 * user would download: it boots the app with a throwaway home and profile,
 * reads `acp/catalog` through the real renderer, and fails on the one
 * sentence that means the build is missing a bridge: "This build of
 * HarnessDesk does not carry …". Rows that are unavailable because a CLI is
 * not installed on this machine are fine — that is the machine's fact, not
 * the build's.
 *
 * It then runs the command line the app carries, on the app's own runtime
 * with `ELECTRON_RUN_AS_NODE=1`, against that same throwaway desk: the very
 * thing the launcher written by "Install command-line tool…" does.
 *
 * Before launching anything it checks that the app carries the agent SDK binary
 * for its own architecture, and only that one.
 *
 * Last, the Node bundled for the Lead's child: it must be there, executable,
 * signed with the app's identity, and pass the Lead's capability probe run by
 * the probe code this build carries. The real restricted child must also load
 * its packaged dependencies and handle shutdown, without a provider request.
 *
 *   pnpm --filter @harnessdesk/desktop run pack
 *   pnpm --filter @harnessdesk/desktop run smoke   # [path/to/HarnessDesk.app]
 *
 * The CDP port defaults to 9271; set HD_SMOKE_CDP_PORT when something else
 * owns it. The script refuses a port that already answers, so it can never
 * judge somebody else's Electron.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

import { Cdp } from '../../../script/lib/desk.mjs'
import { stopProcessesUnder } from '../../../script/mounted-processes.mjs'
import { binaryArchs, runsTranslated } from '../../../script/smoke-artifacts.mjs'
import { verifyAgentSdk, verifyAppArchive, verifyAppInterface, verifyAppReadable } from '../../../script/verify-app-contents.mjs'
import { verifyIosHelperUniqueness } from '../../../script/verify-ios-artifact.mjs'
import { LEAD_NODE, LEAD_NODE_RESOURCE } from '../electron/lead-runtime.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const PORT = Number(process.env['HD_SMOKE_CDP_PORT'] ?? 9271)
// The first launch of a freshly signed bundle sits in Gatekeeper's scan for
// minutes before Electron runs a line — measured at 3m12s for this app — and
// during that scan the debugger port accepts connections it never answers.
// Hence the generous deadline, and a timeout on every individual call.
const READY_MS = 300_000

const fail = (message) => {
  console.error(`smoke: ${message}`)
  process.exitCode = 1
}

const appPath = (() => {
  // Absolute, so the app's own command line starts with the same path its
  // helpers' do, and the leftover-process match below sees all of them.
  if (process.argv[2]) return resolve(process.argv[2])
  const candidates = ['release/mac-arm64', 'release/mac', 'release/mac-x64'].map((dir) =>
    join(here, '..', dir, 'HarnessDesk.app'),
  )
  return candidates.find((path) => existsSync(path)) ?? candidates[0]
})()
const binary = join(appPath, 'Contents/MacOS/HarnessDesk')
if (!existsSync(binary)) {
  fail(`no built app at ${appPath} — run \`pnpm --filter @harnessdesk/desktop run pack\` first`)
  process.exit(1)
}

// Without its interface the app stops at a modal "HarnessDesk is incomplete"
// that never exits, which would read here as a five-minute "no renderer page".
try { verifyAppInterface(appPath) }
catch (error) { fail(error.message); process.exit(1) }
console.log('smoke: the interface is bundled')

// Rosetta translates an x86_64 binary on its first launch from a new place —
// measured at 9.1s for the bundled Lead Node on a freshly mounted DMG, 0.07s
// after — so a check that gives such a binary a few seconds is a coin toss on
// Apple silicon. Each one is started once, with time to spare, before it is
// timed. A native binary is not touched; the product's own timeouts stay.
const WARM_MS = 120_000
const warmIfTranslated = (path, args, label) => {
  if (!runsTranslated(binaryArchs(path))) return
  const started = Date.now()
  const warmed = spawnSync(path, args, { stdio: 'ignore', timeout: WARM_MS })
  if (warmed.status !== 0) {
    throw new Error(`the ${label} did not run under Rosetta within ${WARM_MS / 1000}s: ${warmed.error?.message ?? `exit ${warmed.status}`}`)
  }
  console.log(`smoke: warmed the x64 ${label} under Rosetta (${((Date.now() - started) / 1000).toFixed(1)}s)`)
}

// The actual bundled native executable, independent of a booted simulator or account.
let iosHelper
try { iosHelper = verifyIosHelperUniqueness(appPath) }
catch (error) { fail(error.message); process.exit(1) }
console.log('smoke: bundled iOS input helper is unique')
try { verifyAppArchive(join(appPath, 'Contents/Resources/app.asar')) }
catch (error) { fail(error.message); process.exit(1) }
console.log('smoke: the archive holds the app and nothing else')
try { verifyAppReadable(appPath) }
catch (error) { fail(error.message); process.exit(1) }
console.log('smoke: everyone can read the app')
try { console.log(`smoke: the bundled agent binary is the app's own architecture (${verifyAgentSdk(appPath, { archsOf: binaryArchs })})`) }
catch (error) { fail(error.message); process.exit(1) }
try { warmIfTranslated(iosHelper, ['--version'], 'iOS input helper') }
catch (error) { fail(error.message); process.exit(1) }
const iosVersion = spawnSync(iosHelper, ['--version'], { encoding: 'utf8', timeout: 5000 })
if (iosVersion.status !== 0) { fail('the bundled iOS input helper could not report its version'); process.exit(1) }
try {
  if (JSON.parse(iosVersion.stdout).protocolVersion !== 1) throw new Error('version')
} catch { fail('the bundled iOS input helper has an incompatible protocol'); process.exit(1) }
console.log('smoke: bundled iOS input helper protocol 1 answered')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const targets = async () => {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`, {
    signal: AbortSignal.timeout(3000),
  })
  return response.json()
}

const ANSWER_MS = runsTranslated(binaryArchs(binary)) ? 60_000 : 10_000

/**
 * One evaluation over the page's debugger socket, result by value. It goes
 * through the desk driver, which keeps an awaited promise alive until the
 * debugger has read it (`script/lib/held-evaluation.mjs`).
 *
 * A translated app gets longer to answer. Measured on Apple silicon, the x64
 * app's first `agent/list` took 10.1s and 10.7s in two builds, so ten seconds
 * was a coin toss. A native app keeps the ten seconds.
 */
const evaluate = async (socketUrl, expression) => {
  let expiry
  const deadline = new Promise((_, reject) => {
    expiry = setTimeout(() => reject(new Error('the page did not answer')), ANSWER_MS)
  })
  let cdp
  try {
    cdp = await Promise.race([
      Cdp.open(socketUrl).catch(() => {
        throw new Error('debugger socket refused')
      }),
      deadline,
    ])
    return await Promise.race([cdp.eval(expression, ANSWER_MS), deadline])
  } finally {
    clearTimeout(expiry)
    cdp?.close()
  }
}

// A port that already answers belongs to some other Electron; judging that
// app's catalogue would be worse than not running.
const portFree = await targets().then(
  () => false,
  () => true,
)
if (!portFree) {
  fail(`port ${PORT} is already a debugger — set HD_SMOKE_CDP_PORT to a free one`)
  process.exit(1)
}

const home = mkdtempSync(join(tmpdir(), 'hd-smoke-home-'))
const profile = mkdtempSync(join(tmpdir(), 'hd-smoke-profile-'))
// The desk's door for outside clients, in a folder of its own: never the shared
// one where the desks of this user meet, and short, because a socket's path has
// a length limit that a long temporary folder would pass.
const door = mkdtempSync('/tmp/hd-smoke-door-')
const child = spawn(
  binary,
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    // A newly ad-hoc-signed bundle has a new Keychain identity on every
    // build. Letting Chromium ask the login Keychain for its Safe Storage key
    // can suspend app.ready behind an OS prompt before a renderer exists — the
    // package smoke has an empty, disposable credential store and must never
    // inspect or modify the developer's real one. Chromium's own test switch
    // preserves the safeStorage code path with an isolated mock keychain.
    '--use-mock-keychain',
  ],
  { env: { ...process.env, HARNESSDESK_HOME: home, HARNESSDESK_CLIENT_DIR: door }, stdio: ['ignore', 'ignore', 'pipe'] },
)
let stderr = ''
child.stderr.on('data', (chunk) => (stderr += String(chunk)))
let exited = null
child.on('exit', (code) => (exited = code ?? -1))

// The Agents that ship with the app. A build that lost the folder lists none,
// and nothing else in a packaged launch would say so.
const SHIPPED_AGENTS = [
  'api-reviewer',
  'code-reviewer',
  'implementer',
  'judge',
  'performance-reviewer',
  'requirements-analyst',
  'researcher',
  'security-reviewer',
  'test-reviewer',
]

try {
  // The window, then the store: both take a moment, and an app that dies
  // early should say so with its own stderr rather than a timeout.
  const deadline = Date.now() + READY_MS
  let rows = null
  let socketUrl = null
  let lastProblem = 'the debugger never answered'
  while (Date.now() < deadline && rows === null) {
    if (exited !== null) {
      throw new Error(`the app exited (${exited}) before it was ready\n${stderr.slice(-2000)}`)
    }
    await sleep(500)
    try {
      const page = (await targets()).find(
        (target) => target.type === 'page' && target.url.startsWith('http://127.0.0.1'),
      )
      if (!page) {
        lastProblem = 'no renderer page yet'
        continue
      }
      socketUrl = page.webSocketDebuggerUrl
      rows = await evaluate(
        page.webSocketDebuggerUrl,
        `window.__hdStore ? window.__hdStore.agentCatalog() : Promise.reject(new Error('store not mounted'))`,
      )
    } catch (error) {
      lastProblem = error instanceof Error ? error.message : String(error)
    }
  }
  if (rows === null) throw new Error(`not ready after ${READY_MS / 1000}s: ${lastProblem}`)

  // The store answers [] for a transport error, so an empty catalogue is a
  // failure here, never a pass.
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('the catalogue came back empty')
  }
  for (const row of rows) {
    console.log(
      `smoke: ${row.key} available=${row.available}${row.reason ? ` — ${row.reason}` : ''}`,
    )
  }
  const missing = rows.filter((row) => typeof row.reason === 'string' && row.reason.includes('does not carry'))
  if (missing.length > 0) {
    throw new Error(
      `this build is missing bridges: ${missing.map((row) => row.key).join(', ')} — ` +
        `check dependencies and asarUnpack in packages/desktop/package.json, ` +
        `and that pnpm build:node ran before packaging`,
    )
  }
  console.log(`smoke: ok — every bridge this build promises is on disk (${rows.length} rows)`)

  const roster = await evaluate(socketUrl, `window.__hdStore.transport.request('agent/list', {})`)
  const built = (Array.isArray(roster) ? roster : []).filter((entry) => entry.origin === 'builtin')
  const broken = SHIPPED_AGENTS.filter(
    (id) => !built.some((entry) => entry.id === id && entry.definition && entry.problems.length === 0),
  )
  if (broken.length > 0) {
    throw new Error(
      `this build is missing shipped Agents, or ships them broken: ${broken.join(', ')} — ` +
        `check build.files and build.asarUnpack in packages/desktop/package.json (packaging.test.mjs pins both)`,
    )
  }
  console.log(`smoke: ok — the ${SHIPPED_AGENTS.length} shipped Agents are on disk and parse`)

  // The command line the app carries, run the way the launcher that
  // "Install command-line tool…" writes runs it: this build's own runtime as
  // Node, on the bundled script, against this throwaway desk and no other.
  const bundledCli = join(
    appPath,
    'Contents/Resources/app.asar.unpacked/node_modules/@harnessdesk/cli/dist/src/bin.js',
  )
  if (!existsSync(bundledCli)) {
    throw new Error(
      `this build does not carry the command line at ${bundledCli} — ` +
        `check that packages/desktop/package.json depends on @harnessdesk/cli and that pnpm build:node ran before packaging`,
    )
  }
  const cli = spawnSync(binary, [bundledCli, 'status', '--json'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HARNESSDESK_HOME: home, HARNESSDESK_CLIENT_DIR: door },
    encoding: 'utf8',
    timeout: 60_000,
  })
  if (cli.status !== 0) {
    throw new Error(`the bundled command line exited ${cli.status}: ${(cli.stderr || cli.error?.message || '').slice(-500)}`)
  }
  const reported = JSON.parse(cli.stdout)
  if (typeof reported.hello?.hostVersion !== 'string' || reported.hello.hostVersion === '') {
    throw new Error(`the bundled command line did not read this desk: ${cli.stdout.slice(0, 300)}`)
  }
  console.log(
    `smoke: ok — the bundled command line ran on the app's own runtime and read this desk (host ${reported.hello.hostVersion})`,
  )

  // The Node bundled for the Lead's child alone (electron/lead-runtime.mjs).
  const leadNode = join(appPath, 'Contents/Resources', LEAD_NODE_RESOURCE)
  if (!existsSync(leadNode)) {
    throw new Error(`this build does not carry the Lead's Node at ${leadNode} — check build.beforePack and build.extraResources in packages/desktop/package.json`)
  }
  if ((statSync(leadNode).mode & 0o111) === 0) throw new Error(`the Lead's Node at ${leadNode} is not executable`)
  const signing = (path) => {
    const shown = spawnSync('codesign', ['--display', '--verbose=2', path], { encoding: 'utf8' })
    if (shown.status !== 0) throw new Error(`codesign could not read ${path}: ${shown.stderr.slice(-300)}`)
    return { team: /^TeamIdentifier=(.*)$/m.exec(shown.stderr)?.[1], runtime: /flags=0x[0-9a-f]*\([^)]*runtime[^)]*\)/.test(shown.stderr) }
  }
  const verified = spawnSync('codesign', ['--verify', '--strict', '--verbose=2', leadNode], { encoding: 'utf8' })
  if (verified.status !== 0) throw new Error(`the Lead's Node is not validly signed — check build.mac.binaries: ${verified.stderr.slice(-300)}`)
  const app = signing(appPath), node = signing(leadNode)
  if (app.team !== node.team) throw new Error(`the Lead's Node is signed by ${node.team}, the app by ${app.team}`)
  if (app.runtime) {
    if (!node.runtime) throw new Error("the app has the hardened runtime and the Lead's Node does not")
    const entitlements = spawnSync('codesign', ['--display', '--entitlements', '-', '--xml', leadNode], { encoding: 'utf8' })
    if (!entitlements.stdout.includes('com.apple.security.cs.allow-jit')) {
      throw new Error("the Lead's Node lacks the JIT entitlement V8 needs under the hardened runtime — check build.mac.entitlementsInherit")
    }
  }
  console.log(`smoke: ok — the Lead's Node ${LEAD_NODE.version} is on disk, executable and signed with the app (team ${app.team})`)
  // Before the probe and the restricted child below, which give it 10s each.
  warmIfTranslated(leadNode, ['-e', '0'], 'Lead Node')

  const leadModule = [
    'Contents/Resources/app.asar.unpacked/node_modules/@harnessdesk/lead/dist/src/supervisor.js',
    'Contents/Resources/app.asar.unpacked/node_modules/@harnessdesk/server/node_modules/@harnessdesk/lead/dist/src/supervisor.js',
  ].map((path) => join(appPath, path)).find((path) => existsSync(path))
  if (!leadModule) throw new Error('this build does not carry the Lead supervisor under app.asar.unpacked')
  // Import through the archive as the desktop does. Importing the unpacked file here hid a child entry
  // that still pointed inside app.asar, which Electron can read but the bundled standalone Node cannot.
  const hostLeadModule = leadModule.replace('app.asar.unpacked/', 'app.asar/')
  const probeScript = join(home, 'lead-probe.mjs')
  writeFileSync(probeScript, [
    `const { probeLeadRuntime, leadChildArgs, leadChildEnv } = await import(${JSON.stringify(pathToFileURL(hostLeadModule).href)})`,
    `const { encodeLeadFrame } = await import(${JSON.stringify(new URL('./child-ipc.js', pathToFileURL(hostLeadModule)).href)})`,
    "const { spawnSync } = await import('node:child_process')",
    'const args = leadChildArgs()',
    "const paths = [args.at(-1), ...args.filter(arg => arg.startsWith('--allow-fs-read=')).map(arg => arg.slice('--allow-fs-read='.length))]",
    "const archived = paths.find(path => path.includes('/app.asar/'))",
    "if (archived) throw new Error(`the Lead entry or a read grant still points inside app.asar: ${archived}`)",
    `const own = await probeLeadRuntime({ binary: process.execPath, version: process.versions.node, electron: true, label: "this app's runtime" })`,
    `const bundled = await probeLeadRuntime({ binary: ${JSON.stringify(leadNode)}, version: ${JSON.stringify(LEAD_NODE.version)}, electron: false, label: 'the bundled runtime' })`,
    `const loaded = spawnSync(${JSON.stringify(leadNode)}, args, { env: leadChildEnv(process.env, false), encoding: 'utf8', timeout: 10_000, input: Buffer.from(encodeLeadFrame({ version: 1, type: 'shutdown' })) })`,
    "if (loaded.status !== 0) throw new Error(`the bundled Lead child could not load its dependencies or handle shutdown: ${(loaded.stderr || loaded.error?.message || `exit ${loaded.status}`).slice(-1500)}`)",
    'process.stdout.write(JSON.stringify({ own, bundled, node: process.versions.node }))',
  ].join('\n'))
  // A freshly signed binary's first launch can wait on Gatekeeper; give it the app's own allowance.
  const probed = spawnSync(binary, [probeScript], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: READY_MS })
  if (probed.status !== 0) throw new Error(`the Lead probe did not run: ${(probed.stderr || probed.error?.message || '').slice(-500)}`)
  const verdict = JSON.parse(probed.stdout)
  console.log(`smoke: this app's runtime (Node ${verdict.node}) ${verdict.own.supported ? 'passes the Lead probe — the bundled Node is not needed' : `fails the Lead probe: ${verdict.own.reason}`}`)
  if (!verdict.bundled.supported) throw new Error(`the bundled Node fails the Lead probe: ${verdict.bundled.reason}`)
  console.log(`smoke: ok — the bundled Node ${LEAD_NODE.version} passes the Lead probe`)
  console.log('smoke: ok — the restricted Lead child loads its packaged dependencies and handles shutdown')
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
} finally {
  const waitForExit = (timeout) => {
    if (exited !== null) return Promise.resolve(true)
    return Promise.race([
      new Promise((resolve) => child.once('exit', () => resolve(true))),
      sleep(timeout).then(() => false),
    ])
  }
  if (exited === null) {
    child.kill('SIGTERM')
    if (!(await waitForExit(3000))) {
      child.kill('SIGKILL')
      await waitForExit(3000)
    }
  }
  // The pid above is not the whole app. The shell answers an uncaught
  // exception by relaunching itself (electron/crash-policy.mjs), and a
  // relaunch is a new process with these same arguments that outlives the
  // one spawned here. The x64 smoke of 0.7.1 left a HarnessDesk with these
  // arguments running from the release volume after the spawned process had
  // exited, which a SIGKILL'd pid cannot do and a relaunch does. Anything
  // still running from this bundle is stopped, matched by the path it was
  // started from, so an installed copy elsewhere never is.
  const left = await stopProcessesUnder(appPath, { label: 'smoke' })
  // The shell writes these under HARNESSDESK_HOME, which is this smoke's own
  // throwaway home, so read them before it is deleted.
  const crashDir = join(home, 'logs', 'crashes')
  const crashes = existsSync(crashDir) ? readdirSync(crashDir).sort() : []
  for (const file of crashes) {
    let record = {}
    try { record = JSON.parse(readFileSync(join(crashDir, file), 'utf8')) } catch { /* reported by name alone */ }
    console.error(`smoke: the shell recorded ${record.kind ?? 'a crash'}${record.platform ? ` (${record.platform})` : ''}: ${String(record.message ?? file).slice(0, 500)}`)
    if (record.stack) console.error(String(record.stack).split('\n').slice(1, 6).join('\n'))
  }
  if (existsSync(join(home, 'logs', 'last-relaunch'))) {
    fail('the app relaunched itself after an uncaught exception during the smoke (logs/last-relaunch was written) — see the crash above')
  } else if (left.length > 0) {
    console.error(`smoke: ${left.length} process(es) were still running from ${appPath} after the app's own process exited, and were stopped`)
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  rmSync(door, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
process.exit(process.exitCode ?? 0)
