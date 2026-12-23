#!/usr/bin/env node
/**
 * Windows and Linux packaged-app smoke: start the built app on a throwaway desk
 * and walk the path a person takes on a first run, step by step, recording each
 * one.
 *
 *   1. the desk starts and its window mounts the interface;
 *   2. every bridge and shipped Agent this build promises is on disk;
 *   3. the Lead's bundled Node is there and passes the Lead probe;
 *   4. a project folder opens;
 *   5. a conversation starts on an installed agent and answers;
 *   6. the transcript shows the answer;
 *   7. Settings opens and a setting changes;
 *   8. Settings › Mobile pairs a phone over this computer's network address;
 *   9. the macOS-only features say they are off, with a reason.
 *
 * The agent is the scripted stand-in the tests use
 * (`packages/adapter-codex/test/fixtures/fake-codex.mjs`), run by the Node
 * this build bundles through a launcher: a `.cmd` on Windows — the same shape
 * as an npm-installed agent there, so step 5 also exercises the batch-file
 * launch (`launch.ts`) — and a shell script on Linux. The phone is the
 * repository's own phone simulator, which ships in the app. No account,
 * credential or network service is used.
 *
 *   pnpm --filter @harnessdesk/desktop run pack:win      # on Windows
 *   node packages/desktop/script/smoke-windows-linux.mjs [path\to\HarnessDesk.exe]
 *   pnpm --filter @harnessdesk/desktop run pack:linux    # on Linux, under a display (xvfb-run on a runner)
 *   node packages/desktop/script/smoke-windows-linux.mjs [path/to/harnessdesk]
 *
 * On Linux the app keeps credentials with Chromium's basic store
 * (`--password-store=basic`), so a keyring that would ask to be unlocked never
 * holds up a machine with no one at it.
 *
 * Options: `--fake-codex PATH` names the stand-in agent when the script runs
 * outside a checkout; `--record FILE` writes the steps as JSON; `--frames DIR`
 * saves a picture of the window after the steps that change it, for
 * measuring only; `--source` runs the source app with the npm Electron
 * instead of a packaged one, to check this script on another platform.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { closeDesk, connectDesk, deskArgs, sleep, splitKey, STORE, waitForDebugger, waitForSnapshot, answerApprovals } from '../../../script/lib/desk.mjs'
import { LEAD_NODE, leadNodeLayout } from '../electron/lead-runtime.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'fake-codex': { type: 'string' },
    record: { type: 'string' },
    frames: { type: 'string' },
    source: { type: 'boolean', default: false },
  },
})
const source = values.source
const windows = process.platform === 'win32'
const linux = process.platform === 'linux'
const system = windows ? 'Windows' : linux ? 'Linux' : process.platform
const exe = source
  ? resolve(root, 'packages/desktop/node_modules/.bin', windows ? 'electron.cmd' : 'electron')
  : resolve(positionals[0] ?? join(here, windows ? '../release/win-unpacked/HarnessDesk.exe' : '../release/linux-unpacked/harnessdesk'))
const resources = source ? null : join(dirname(exe), 'resources')
const fakeCodex = resolve(values['fake-codex'] ?? join(root, 'packages/adapter-codex/test/fixtures/fake-codex.mjs'))
const q = (value) => JSON.stringify(value)

const steps = []
/** Every step has a deadline: a page that stops answering would otherwise hold each evaluation for its own timeout, again and again. */
const step = async (name, run, limitMs = 240_000) => {
  const started = Date.now()
  console.log(`smoke: … ${name}`)
  let timer
  try {
    const detail = await Promise.race([
      run(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${limitMs / 1000}s`)), limitMs) }),
    ])
    steps.push({ step: name, ok: true, detail: detail ?? '', seconds: (Date.now() - started) / 1000 })
    console.log(`smoke: PASS ${name}${detail ? ` — ${detail}` : ''}`)
    return true
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    steps.push({ step: name, ok: false, detail, seconds: (Date.now() - started) / 1000 })
    console.error(`smoke: FAIL ${name} — ${detail}`)
    await diagnose()
    return false
  } finally { clearTimeout(timer) }
}
const skip = (name, why) => {
  steps.push({ step: name, ok: null, detail: why, seconds: 0 })
  console.log(`smoke: SKIP ${name} — ${why}`)
}

if (!existsSync(exe)) {
  console.error(`smoke: no app at ${exe} — run \`pnpm --filter @harnessdesk/desktop run ${windows ? 'pack:win' : 'pack:linux'}\` first`)
  process.exit(1)
}
if (!existsSync(fakeCodex)) {
  console.error(`smoke: no stand-in agent at ${fakeCodex} — pass --fake-codex`)
  process.exit(1)
}

/** The Node that runs the stand-in agent: the one this build bundles, or this script's own in a source run. */
const layout = leadNodeLayout(process.platform, process.arch)
const bundledNode = resources && layout ? join(resources, layout.resource) : null
const agentNode = bundledNode && existsSync(bundledNode) ? bundledNode : process.execPath

const scratch = mkdtempSync(join(tmpdir(), 'hd-desk-smoke-'))
const home = join(scratch, 'home'), profile = join(scratch, 'profile'), project = join(scratch, 'acme-api')
for (const dir of [home, profile, project, join(home, 'codex-home'), join(scratch, 'user')]) mkdirSync(dir, { recursive: true })
writeFileSync(join(project, 'README.md'), '# acme-api\n\nA folder for the smoke test.\n')
const launcher = join(scratch, windows ? 'codex.cmd' : 'codex')
writeFileSync(launcher, windows
  ? `@echo off\r\n"${agentNode}" "${fakeCodex}" %*\r\n`
  : `#!/bin/sh\nexec "${agentNode}" "${fakeCodex}" "$@"\n`, { mode: 0o755 })
if (values.frames) mkdirSync(values.frames, { recursive: true })

let desk = null
let output = ''
let child = null
let debuggerPort = null
let diagnosed = false
const frame = async (name) => {
  if (!values.frames || !desk) return
  const shot = await desk.cdp.send('Page.captureScreenshot', { format: 'png' }).catch(() => null)
  if (shot?.data) writeFileSync(join(values.frames, `${String(steps.length).padStart(2, '0')}-${name}.png`), Buffer.from(shot.data, 'base64'))
}
const evalIn = (expression, timeout = 30_000) => desk.cdp.eval(expression, timeout)
const json = (expression, timeout = 30_000) => desk.cdp.json(expression, timeout)
const request = (method, params = {}, timeout = 60_000) => json(`${STORE}.transport.request(${q(method)}, ${q(params)})`, timeout)

const env = {
  ...process.env,
  HARNESSDESK_HOME: home,
  // A home of its own, so no agent this machine has signed in reads its real configuration.
  HOME: join(scratch, 'user'),
  USERPROFILE: join(scratch, 'user'),
  HARNESSDESK_LOG_LEVEL: process.env.HARNESSDESK_LOG_LEVEL ?? 'info',
  HARNESSDESK_QUIT_WITHOUT_ASKING: '1',
  // Chromium's own log on stderr: a renderer or GPU failure says so there, and nowhere else on a runner.
  ELECTRON_ENABLE_LOGGING: '1',
  HARNESSDESK_CODEX_BINARY: launcher,
  CODEX_HOME: join(home, 'codex-home'),
}

// The whole run's ceiling: whatever hangs, the log still says what was seen.
const watchdog = setTimeout(async () => {
  console.error('smoke: the run passed its 20-minute ceiling')
  await diagnose()
  endTree()
  process.exit(1)
}, 20 * 60_000)

try {
  const started = await step('the desk starts and mounts its window', async () => {
    const args = [...deskArgs({ executable: source ? undefined : exe, port: 0, userDataDir: profile }), ...(linux ? ['--password-store=basic'] : [])]
    child = spawn(exe, args, {
      cwd: source ? join(root, 'packages/desktop') : dirname(exe),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // A batch-file Electron launcher (the npm one, on Windows) needs cmd.exe.
      shell: source && windows,
      detached: !windows,
    })
    // Keep the app's output flowing (a full pipe stalls the writer on Windows) and the tail for a failure.
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output = (output + chunk.toString()).slice(-20_000) })
    child.on('exit', (code, signal) => console.error(`smoke:   the app exited (code ${code}${signal ? `, signal ${signal}` : ''})`))
    const browserUrl = await waitForDebugger(child, 120_000)
    debuggerPort = Number(new URL(browserUrl).port)
    console.log('smoke:   the app is up; waiting for its window')
    // A start failure shows an error box that waits for a click: read it from the output rather than wait out the deadline.
    let watching
    const startFailed = new Promise((_, reject) => {
      watching = setInterval(() => {
        const at = output.indexOf('HarnessDesk could not start:')
        if (at >= 0) reject(new Error(output.slice(at, at + 300).split('\n').slice(0, 2).join(' ')))
      }, 250)
    })
    try {
      desk = await Promise.race([connectDesk({ child, processGroup: windows ? undefined : child.pid, port: debuggerPort, browserUrl, discoveryAttempts: 120, storeAttempts: 120 }), startFailed])
    } finally { clearInterval(watching) }
    console.log('smoke:   the window has its store; waiting for the agents')
    await waitForSnapshot(() => evalIn(`${STORE}.getSnapshot().runtimes?.length ?? 0`), (count) => count > 0)
    const hello = await request('host/hello', { clientVersion: '0.1.0' })
    return `host ${hello.hostVersion}, ${hello.runtimes.length} agents, credentials kept by ${hello.credentialProtection}`
  }, 420_000)
  await frame('desk')
  if (!started) throw new Error('the desk did not start; nothing else can be checked')

  await step('every bridge and shipped Agent this build promises is on disk', async () => {
    const rows = await json(`${STORE}.agentCatalog()`, 60_000)
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('the catalogue came back empty')
    const missing = rows.filter((row) => typeof row.reason === 'string' && row.reason.includes('does not carry'))
    if (missing.length) throw new Error(`missing bridges: ${missing.map((row) => row.key).join(', ')}`)
    const roster = await request('agent/list')
    const built = (roster ?? []).filter((entry) => entry.origin === 'builtin' && entry.definition && entry.problems.length === 0)
    if (built.length === 0) throw new Error('no shipped Agent parsed')
    return `${rows.length} catalogue rows, ${built.length} shipped Agents`
  })

  if (source || !bundledNode) skip("the Lead's bundled Node passes the Lead probe", 'a source run carries no bundled Node')
  else await step("the Lead's bundled Node passes the Lead probe", async () => {
    if (!existsSync(bundledNode)) throw new Error(`this build does not carry ${bundledNode}`)
    const supervisor = findUnder(join(resources, 'app.asar.unpacked', 'node_modules'), ['@harnessdesk', 'lead', 'dist', 'src', 'supervisor.js'])
    if (!supervisor) throw new Error('this build does not carry the Lead supervisor')
    const probe = join(scratch, 'lead-probe.mjs')
    writeFileSync(probe, [
      `const { probeLeadRuntime } = await import(${q(pathToFileURL(supervisor).href)})`,
      `const bundled = await probeLeadRuntime({ binary: ${q(bundledNode)}, version: ${q(LEAD_NODE.version)}, electron: false, label: 'the bundled runtime' })`,
      'process.stdout.write(JSON.stringify(bundled))',
    ].join('\n'))
    const ran = spawnSync(exe, [probe], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120_000 })
    if (ran.status !== 0) throw new Error(`the probe did not run: ${(ran.stderr || ran.error?.message || '').slice(-500)}`)
    const verdict = JSON.parse(ran.stdout)
    if (!verdict.supported) throw new Error(`the bundled Node fails the Lead probe: ${verdict.reason}`)
    return `Node ${LEAD_NODE.version} at ${windows ? `resources\\${layout.resource.replaceAll('/', '\\')}` : `resources/${layout.resource}`}`
  })

  const opened = await step('a project folder opens', async () => {
    await evalIn(`${STORE}.openWorkspace(${q(project)})`, 120_000)
    await waitForSnapshot(() => evalIn(`${STORE}.getSnapshot().workspace?.path ?? null`), (path) => path === project, { attempts: 60 })
    return project
  })
  await frame('project')

  let key = null
  const conversed = opened && await step('a conversation starts on the installed agent and answers', async () => {
    await waitForSnapshot(() => json(`${STORE}.getSnapshot().runtimes.find((r) => r.id === 'codex') ?? null`), (codex) => codex !== null, { attempts: 120 })
    key = await evalIn(`${STORE}.newSession(${q({ cwd: project, runtime: 'codex' })})`, 180_000)
    if (!key) throw new Error('the agent would not start a session')
    await waitForSnapshot(() => evalIn(`${STORE}.getSnapshot().sessions.has(${q(key)})`), Boolean, { attempts: 60 })
    await evalIn(`${STORE}.send([{ type: 'text', text: ${q(`Say hello from ${system}.`)} }], ${q(key)})`, 60_000)
    const deadline = Date.now() + 120_000
    let status = null
    while (Date.now() < deadline) {
      await answerApprovals(desk.cdp)
      status = await evalIn(`${STORE}.getSnapshot().sessions.get(${q(key)})?.turns.at(-1)?.status ?? null`)
      if (status === 'completed' || status === 'failed' || status === 'interrupted') break
      await sleep(1000)
    }
    if (status !== 'completed') throw new Error(`the turn ended ${status ?? 'without a status'}`)
    const said = await json(`(${STORE}.getSnapshot().sessions.get(${q(key)})?.turns.at(-1)?.items ?? []).filter((item) => item.type === 'assistantMessage').map((item) => item.text)`)
    if (!said.length || !said.join('').trim()) throw new Error('the agent finished without saying anything')
    return `${said.length} answer(s) in the turn`
  })
  if (!conversed) skip('the transcript shows the answer', 'no conversation to show')
  else await step('the transcript shows the answer', async () => {
    const { runtime, sessionId } = splitKey(key)
    await evalIn(`${STORE}.openSession(${q(sessionId)}, ${q({ runtime })})`, 60_000)
    const answer = await json(`(${STORE}.getSnapshot().sessions.get(${q(key)})?.turns.at(-1)?.items ?? []).filter((item) => item.type === 'assistantMessage').map((item) => item.text).join(' ')`)
    const probe = answer.trim().split(/\s+/).slice(0, 4).join(' ')
    await waitForSnapshot(() => evalIn(`document.body.innerText.includes(${q(`Say hello from ${system}.`)})`), Boolean, { attempts: 30 })
    // A working note is folded under the turn's "Worked" line; open it as a person would.
    const shown = () => evalIn(`document.body.innerText.includes(${q(probe)})`)
    if (!(await shown())) {
      await evalIn(`(() => { const button = [...document.querySelectorAll('button')].find((b) => /^Worked/.test(b.innerText.trim())); button?.click(); return Boolean(button) })()`)
    }
    await waitForSnapshot(shown, Boolean, { attempts: 30 })
    return `the message and "${probe}" are on screen`
  })
  await frame('transcript')

  await step('Settings opens and a setting changes', async () => {
    await evalIn(`${STORE}.openDestination({ kind: 'settings', route: { kind: 'section', section: 'appearance', focus: null } })`)
    await waitForSnapshot(() => evalIn(`/Appearance/.test(document.body.innerText)`), Boolean, { attempts: 30 })
    const before = await evalIn(`${STORE}.getSnapshot().theme ?? document.body.dataset.hdTheme ?? null`)
    const next = before === 'dark' ? 'light' : 'dark'
    await evalIn(`${STORE}.setTheme(${q(next)})`)
    await waitForSnapshot(() => evalIn(`${STORE}.getSnapshot().theme ?? null`), (theme) => theme === next, { attempts: 30 })
    return `theme ${before ?? 'system'} → ${next}`
  })
  await frame('settings')

  await step("Settings › Mobile pairs a phone over this computer's network address", async () => {
    await evalIn(`${STORE}.openDestination({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })`)
    await request('app/features/set', { feature: 'mobile', enabled: true })
    const pairing = await request('phone/pairing')
    let state = await request('phone/state')
    if (!state.port) throw new Error('Mobile is on but the desk is not listening')
    const lan = pairing.addresses.find((address) => !/^(127\.|::1$|localhost$)/.test(address.host))
    if (!lan) throw new Error(`the pairing code names no network address: ${JSON.stringify(pairing.addresses)}`)
    const sim = source
      ? join(root, 'packages/phone-link/dist/src/sim.js')
      : findUnder(join(resources, 'app.asar.unpacked', 'node_modules'), ['@harnessdesk', 'phone-link', 'dist', 'src', 'sim.js'])
    if (!sim) throw new Error('the phone simulator is not in this build')
    const { PhoneSim } = await import(pathToFileURL(sim).href)
    const phone = await PhoneSim.fromCode(pairing.url)
    try {
      await phone.open(lan.port, phone.offer.deskPub, lan.host)
      await phone.enroll(phone.offer.enroll, 'Smoke phone')
      for (let i = 0; !state.pending.length && i < 100; i++) { await sleep(100); state = await request('phone/state') }
      if (!state.pending.length) throw new Error('the desk never showed the phone as waiting for approval')
      await request('phone/allow', { id: state.pending[0].id })
      await phone.next((message) => message.t === 'enroll.ok')
      state = await request('phone/state')
      if (state.devices.length !== 1) throw new Error(`expected one paired phone, the desk lists ${state.devices.length}`)
    } finally { phone.close() }
    return `paired at ${lan.host}:${lan.port}`
  })
  await frame('mobile')

  await step('the macOS-only features say they are off, with a reason', async () => {
    const computer = await request('computer/state')
    const screen = await request('screen/state')
    const found = [`computer use: ${computer.available ? 'available' : computer.reason ?? 'off, no reason'}`,
      `phone window view: ${screen.available ? 'available' : screen.reason ?? 'off, no reason'}`]
    if ((windows || linux) && (computer.available || !computer.reason)) throw new Error(found[0])
    if ((windows || linux) && (screen.available || screen.reason !== 'macos')) throw new Error(found[1])
    return found.join('; ')
  })
} catch (error) {
  console.error(`smoke: ${error instanceof Error ? error.message : String(error)}`)
} finally {
  clearTimeout(watchdog)
  if (desk) await quit(desk).catch((error) => console.error(`smoke: closing the desk: ${error.message}`))
  else endTree()
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }) } catch (error) { console.error(`smoke: left ${scratch}: ${error.message}`) }
}

const failed = steps.filter((one) => one.ok === false)
console.log('\nstep | result | detail')
for (const one of steps) console.log(`${one.step} | ${one.ok === null ? 'skipped' : one.ok ? 'pass' : 'FAIL'} | ${one.detail}`)
if (values.record) writeFileSync(values.record, JSON.stringify({ platform: process.platform, arch: process.arch, at: new Date().toISOString(), steps }, null, 2))
process.exit(failed.length || steps.length === 0 ? 1 : 0)

/** What the app was doing when a step failed: its output, its own logs, and which pages it had open. Once per run. */
async function diagnose() {
  if (diagnosed) return
  diagnosed = true
  if (output) console.error(`\nsmoke: the app's last output:\n${output}`)
  for (const file of [...listFiles(home), ...listFiles(profile)].filter((path) => /\.(log|jsonl|ndjson)$/.test(path) || /[\\/]crashes[\\/][^\\/]+\.json$/.test(path)).slice(0, 12)) {
    try { console.error(`\nsmoke: ${file.slice(scratch.length + 1)} (last lines):\n${readFileSync(file, 'utf8').split('\n').slice(-40).join('\n')}`) } catch {}
  }
  if (debuggerPort) {
    const pages = await fetch(`http://127.0.0.1:${debuggerPort}/json/list`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch((error) => error.message)
    console.error(`\nsmoke: pages: ${JSON.stringify(Array.isArray(pages) ? pages.map(({ type, title, url }) => ({ type, title, url: String(url).replace(/[?#].*$/, '') })) : pages)}`)
  }
  if (desk) {
    const text = await desk.cdp.eval('document.body?.innerText?.slice(0, 1500) ?? null', 5_000).catch((error) => `(no answer: ${error.message})`)
    console.error(`\nsmoke: the window shows:\n${text}`)
  }
}

/** Ends the app this script started, and everything under it, when there is no window to close. */
function endTree() {
  if (!child || child.exitCode !== null) return
  if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
  else try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
}

function listFiles(dir, depth = 0) {
  if (depth > 4) return []
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return [] }
  return entries.flatMap((entry) => entry.isDirectory() ? listFiles(join(dir, entry.name), depth + 1) : [join(dir, entry.name)])
}

/**
 * Off Windows, the shared harness's close. On Windows there are no process
 * groups or signals: close the window as a person would — the app quits when
 * its last window closes there, disposing its agents on the way out — and only
 * if it has not gone in half a minute end the tree this script started.
 */
async function quit(open) {
  if (!windows) return closeDesk(open)
  const { child, cdp } = open
  const exited = child.exitCode !== null ? Promise.resolve(true) : new Promise((done) => {
    const timer = setTimeout(() => done(false), 30_000)
    child.once('exit', () => { clearTimeout(timer); done(true) })
  })
  await cdp.eval('window.close()', 5_000).catch(() => null)
  const graceful = await exited
  cdp.close()
  if (!graceful) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
    throw new Error('the app did not quit when its window closed; ended it')
  }
}

/** The first file at `<dir>/**​/<parts>` — nested copies of a workspace package live under their dependants. */
function findUnder(dir, parts) {
  const direct = join(dir, ...parts)
  if (existsSync(direct)) return direct
  let entries = []
  try { entries = readdirSync(dir) } catch { return null }
  for (const entry of entries) {
    const next = join(dir, entry)
    let isDir = false
    try { isDir = statSync(next).isDirectory() } catch { continue }
    if (!isDir || entry === '.bin') continue
    const nested = entry.startsWith('@') ? findUnder(next, parts) : existsSync(join(next, 'node_modules')) ? findUnder(join(next, 'node_modules'), parts) : null
    if (nested) return nested
  }
  return null
}

