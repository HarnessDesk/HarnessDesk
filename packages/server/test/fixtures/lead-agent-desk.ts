import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from '../scratch.js'

/**
 * A whole desk whose Lead runs on the scripted Codex: `createDefaultHost` in its own process, with a scratch home, no
 * login shell, no Keychain and no network. `turns` is what the scripted model does (`fake-manager.mjs`); `script` runs
 * in that process with `desk` (the host), `out`, `sleep`, `codes`, `settled` and `play` in reach, and answers with `out`.
 */
const PRELUDE = `
import { chmodSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'
const { ToolGateway } = await import(process.env.HD_TOOL_GATEWAY)
mock.method(ToolGateway.prototype, 'start', () => {})
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const out = {}, stateDir = process.env.HD_STATE, project = process.env.HD_PROJECT, other = process.env.HD_OTHER
const codes = async run => { try { await run(); return null } catch (error) { return error.wireCode ?? error.code ?? String(error.message) } }
const cipher = { protection: 'synthetic cipher', encrypt: plain => Buffer.from(Buffer.from(plain).toString('hex')), decrypt: blob => Buffer.from(blob.toString(), 'hex').toString() }
const open = async (options = {}) => {
  const made = createDefaultHost({ stateDir, console: false, logLevel: 'info', codexHome: join(stateDir, 'codex'), codexBinaryPath: process.env.HD_FAKE, credentialCipher: cipher, leadEnabled: true, ...options })
  await made.pathReady
  await made.host.start()
  return made
}
const close = async made => { await made.host.dispose(); await made.extensions.dispose() }
/** A scripted program that carries its own settings: an agent that manages is given only the machine's variables. */
const program = (file, fake, env) => { writeFileSync(file, ['#!/bin/sh', ...Object.entries(env).map(([name, value]) => 'export ' + name + "='" + value + "'"), "exec '" + fake + "' " + '"$@"', ''].join(String.fromCharCode(10))); chmodSync(file, 0o755); return file }
/** What the scripted model does from its next turn on. */
const play = value => writeFileSync(process.env.FAKE_CODEX_MANAGER, JSON.stringify(value))
/** How many turns the scripted model has been given so far. */
const turns = () => existsSync(process.env.FAKE_CODEX_MANAGER_LOG) ? (readFileSync(process.env.FAKE_CODEX_MANAGER_LOG, 'utf8').match(/"event":"turn"/g) ?? []).length : 0
const until = async (want, ms = 30_000) => { for (let waited = 0; waited < ms; waited += 50) { if (await want()) return true; await sleep(50) } return false }
let made = await open(process.env.HD_HERE_MS ? { leadHereMs: Number(process.env.HD_HERE_MS) } : {})
let desk = made.host
const thread = () => desk.call('lead/thread/read', {})
const settled = async (want = window => !window.requestInFlight, ms = 45_000) => {
  let window
  for (let waited = 0; waited < ms; waited += 50) { window = await thread(); if (want(window)) return window; await sleep(50) }
  throw new Error('not settled: ' + JSON.stringify([window.thread.state, window.waitReason, window.requestInFlight, window.thread.messages.map(one => one.text)]))
}
let sent = 0
const say = (text, extra = {}) => desk.call('lead/thread/send', { idempotencyKey: 'say-' + ++sent, text, ...extra })
/** Sends, and waits for what comes of it. */
const ask = async (text, want) => { const before = (await thread()).revision; await say(text); return settled(window => window.revision > before && !window.requestInFlight && (want ? want(window) : window.thread.messages.at(-1)?.role === 'assistant' || window.waitReason)) }
await desk.call('workspace/open', { path: project })
`
export interface LeadAgentDeskRun {
  readonly out: Record<string, any>
  /** What the scripted agent was started with, told and answered. */
  readonly heard: readonly { readonly event: string; readonly [key: string]: any }[]
  readonly log: string
  readonly stateDir: string
}
export const leadAgentDesk = async (options: { readonly turns: readonly unknown[][]; /** What a chat's own scripted agent does (`FAKE_CODEX_WORKER`). */ readonly workers?: readonly unknown[]; readonly script: string; readonly env?: Record<string, string> }): Promise<LeadAgentDeskRun> => {
  // The Lead's private socket lives under the home, and a socket path is capped near 104 bytes.
  const stateDir = realpathSync(mkdtempSync('/tmp/hdlg-')), home = realpathSync(tempDir('hd-lead-agent-home-'))
  try {
    const plays = join(home, 'manager.json'), ledger = join(home, 'manager.jsonl')
    const projects = ['project', 'other'].map(name => { const path = join(home, name); mkdirSync(path); return path })
    writeFileSync(plays, JSON.stringify({ turns: options.turns }))
    const workers = join(home, 'workers.json'), codex = join(home, 'codex')
    if (options.workers) writeFileSync(workers, JSON.stringify(options.workers))
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, HARNESSDESK_NO_UPDATE_CHECK: '1', HD_STATE: stateDir, HD_PROJECT: projects[0], HD_OTHER: projects[1],
      HD_BOOTSTRAP: new URL('../../src/bootstrap.js', import.meta.url).href, HD_TOOL_GATEWAY: new URL('../../src/tool-gateway.js', import.meta.url).href,
      HD_CODEX: import.meta.resolve('@harnessdesk/adapter-codex'), HD_ACP: import.meta.resolve('@harnessdesk/adapter-acp'),
      HD_BRIDGE: fileURLToPath(new URL('../../../../claude-acp/dist/src/main.js', import.meta.url)),
      HD_FAKE_OTHER: fileURLToPath(new URL('../../../../claude-acp/test/fixtures/fake-claude-manager.mjs', import.meta.url)),
      HD_FAKE: codex,
      HARNESSDESK_AGENT_ENV: 'inherit', FAKE_CODEX_VERSION: '0.160.0', FAKE_CODEX_MANAGER: plays, FAKE_CODEX_MANAGER_LOG: ledger, ...(options.workers ? { FAKE_CODEX_WORKER: workers } : {}), ...options.env }
    delete env['SHELL']
    // An agent that manages is given only the machine's variables, so the program itself says where its script is. A test's own setting comes first.
    writeFileSync(codex, ['#!/bin/sh', ...Object.entries(env).filter(([name]) => name.startsWith('FAKE_CODEX_')).map(([name, value]) => `export ${name}="\${${name}-${value}}"`),
      `exec '${fileURLToPath(new URL('../../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))}' "$@"`, ''].join('\n'))
    chmodSync(codex, 0o755)
    for (const name of Object.keys(env)) if (name.startsWith('NODE_TEST')) delete env[name]
    const child = spawn(process.execPath, ['--input-type=module', '-e', `${PRELUDE}\ntry {\n${options.script}\n} catch (error) { out.error = String(error.stack ?? error) }\nawait close(made)\nprocess.stdout.write(JSON.stringify(out) + '\\n')`], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    const code = await new Promise<number | null | 'hung'>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('hung') }, 150_000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('exit', status => { clearTimeout(timer); resolve(status) })
    })
    const logFile = join(stateDir, 'logs', 'host.ndjson'), log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
    if (code !== 0) throw new Error(`the desk process ended with ${code}: ${stderr.slice(-4000)}`)
    const out = JSON.parse(stdout.trim().split('\n').at(-1)!) as Record<string, any>
    const heard = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    if (out['error']) throw new Error(`${out['error']}\n${JSON.stringify(out).slice(0, 2500)}\n${JSON.stringify(heard.slice(-6)).slice(0, 3000)}\n${log.slice(-3000)}`)
    return { out, heard, log, stateDir }
  } finally { rmSync(stateDir, { recursive: true, force: true }) }
}
