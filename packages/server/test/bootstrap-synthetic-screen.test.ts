import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { tempDir } from './scratch.js'

// A stand-in for the bundled `hd-mac-control`: as computer use (no `--stream`) it stops at once, so macOS grants read
// as missing; in stream mode it notes whether it was started with the synthetic desk and answers `restore`.
const FAKE_HELPER = `
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
if (!process.argv.includes('--stream')) process.exit(1)
appendFileSync(join(__dirname, 'seen.ndjson'), JSON.stringify({ synthetic: process.env.HD_SCREEN_SYNTHETIC ?? null }) + '\\n')
let buffered = ''
process.stdin.on('data', chunk => {
  buffered += chunk
  for (let at = buffered.indexOf('\\n'); at >= 0; at = buffered.indexOf('\\n')) {
    const { id, op } = JSON.parse(buffered.slice(0, at))
    buffered = buffered.slice(at + 1)
    const body = Buffer.from(JSON.stringify(op === 'restore' ? { id, ok: true, restored: 1 } : { id, ok: false, code: 'failed', message: 'Not in this fake.' }))
    const head = Buffer.alloc(5)
    head.writeUInt32BE(body.length + 1, 0)
    head[4] = 1
    process.stdout.write(Buffer.concat([head, body]))
  }
})
process.stdin.on('end', () => process.exit(0))
`

// The real desktop switch -> bootstrap -> phone screen and its helper, in an isolated process started with
// HD_SCREEN_SYNTHETIC=1, as a packaged app launched with that variable in its environment would be.
const CHECK = `
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock } from 'node:test'
const { ToolGateway } = await import(process.env.HD_TOOL_GATEWAY)
mock.method(ToolGateway.prototype, 'start', () => {})
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const { syntheticScreen } = await import(process.env.HD_SYNTHETIC_SCREEN)
const results = []
for (const packaged of [true, false]) {
  const root = join(process.env.HD_STATE, packaged ? 'packaged' : 'development')
  const stateDir = join(root, 'state'), bin = join(root, 'bin')
  await mkdir(join(stateDir, 'phone-screen'), { recursive: true })
  await mkdir(bin)
  // A window left fitted, so the host starts its helper as soon as it is created.
  const frame = (width, height) => ({ x: 0, y: 0, width, height })
  await writeFile(join(stateDir, 'phone-screen', 'fits.json'), JSON.stringify({ fits: [{ pid: 4242, window: 7, before: frame(900, 700), after: frame(390, 844) }] }))
  const helper = join(bin, 'hd-mac-control')
  await writeFile(helper, '#!' + process.execPath + '\\n' + process.env.HD_FAKE_HELPER, { mode: 0o755 })
  const { host, extensions, pathReady } = createDefaultHost({ stateDir, console: false, logLevel: 'error',
    codexHome: join(stateDir, 'codex'), codexBinaryPath: null, macHelperPath: helper,
    syntheticScreen: syntheticScreen({ packaged, env: process.env }) })
  try {
    await pathReady
    const state = await host.call('screen/settings/update', { enabled: true })
    const seen = join(bin, 'seen.ndjson')
    // The helper creates the file and then writes its line, so the file can exist and still be empty: wait for a whole line.
    let first = null
    for (let i = 0; i < 400 && first === null; i++) {
      const text = existsSync(seen) ? await readFile(seen, 'utf8') : '', end = text.indexOf('\\n')
      if (end >= 0) first = JSON.parse(text.slice(0, end))
      else await new Promise(resolve => setTimeout(resolve, 25))
    }
    const helperSaw = first === null ? 'not started' : first.synthetic
    results.push({ packaged, permissions: state.permissions, helperSaw })
  } finally { await host.dispose(); await extensions.dispose() }
}
process.stdout.write(JSON.stringify(results) + '\\n')
`

test('a packaged app ignores HD_SCREEN_SYNTHETIC: no granted permissions, and its helper never sees the switch', { timeout: 60_000, skip: process.platform === 'win32' && 'the stand-in helper is a script with a shebang' }, async () => {
  const stateDir = tempDir('hd-bootstrap-synthetic-')
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tempDir('hd-bootstrap-synthetic-home-'), HARNESSDESK_NO_UPDATE_CHECK: '1',
    HD_SCREEN_SYNTHETIC: '1', HD_STATE: stateDir, HD_FAKE_HELPER: FAKE_HELPER,
    HD_BOOTSTRAP: new URL('../src/bootstrap.js', import.meta.url).href,
    HD_TOOL_GATEWAY: new URL('../src/tool-gateway.js', import.meta.url).href,
    HD_SYNTHETIC_SCREEN: new URL('../../../desktop/electron/synthetic-screen.mjs', import.meta.url).href }
  delete env['SHELL']
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHECK], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
  child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
  const exited = await new Promise<number | null | 'hung'>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('hung') }, 45_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); resolve(code) })
  })
  assert.equal(exited, 0, `bootstrap child exits; stderr: ${err}`)
  assert.deepEqual(JSON.parse(out.trim()), [
    { packaged: true, permissions: { screenRecording: false, accessibility: false }, helperSaw: null },
    { packaged: false, permissions: { screenRecording: true, accessibility: true }, helperSaw: '1' },
  ])
})
