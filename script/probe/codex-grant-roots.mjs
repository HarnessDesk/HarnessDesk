#!/usr/bin/env node
/**
 * Does Codex report `sandbox.writableRoots` from `runtimeWorkspaceRoots`, with and without a permission profile?
 *
 *   node script/probe/codex-grant-roots.mjs [--codex <binary>]
 *
 * Throwaway CODEX_HOME, no account, no turn, no model call. NEEDS OWNER OK BEFORE IT IS RUN.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? fallback : process.argv[i + 1]
}
const CODEX = arg('codex', process.env['HARNESSDESK_CODEX_BINARY'] || 'codex')

const home = await realpath(await mkdtemp(join(tmpdir(), 'hd-grant-roots-')))
const cwd = join(home, 'work')
const extra = join(home, 'extra')
await mkdir(cwd, { recursive: true })
await mkdir(extra, { recursive: true })

const child = spawn(CODEX, ['app-server'], { env: { ...process.env, CODEX_HOME: home, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] })
let id = 0
const pending = new Map()
createInterface({ input: child.stdout }).on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  if (message.id !== undefined && !message.method && pending.has(message.id)) {
    const waiter = pending.get(message.id)
    pending.delete(message.id)
    message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result)
  } else if (message.method && message.id !== undefined) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'probe declines' } }) + '\n')
  }
})
child.stderr.on('data', () => {})
const request = (method, params) => {
  const rid = ++id
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: rid, method, params }) + '\n')
  return new Promise((resolve, reject) => pending.set(rid, { resolve, reject }))
}

const results = []
try {
  const init = await request('initialize', {
    clientInfo: { name: 'harnessdesk-probe', version: '0.0.1', title: 'probe' },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: [] },
  })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
  const cases = [
    { name: 'legacy sandbox, no profile', params: { sandbox: 'workspace-write' } },
    { name: 'profile :workspace', params: { permissions: ':workspace' } },
  ]
  for (const one of cases) {
    let started
    try {
      started = await request('thread/start', { cwd, runtimeWorkspaceRoots: [cwd, extra], approvalsReviewer: 'user', ...one.params })
    } catch (error) {
      if (/auth|login|account/i.test(String(error))) {
        console.error('thread/start needs an account here; this probe never signs in. Stopped.')
        process.exitCode = 3
        break
      }
      throw error
    }
    const roots = started.sandbox?.type === 'workspaceWrite' ? started.sandbox.writableRoots : null
    results.push({
      case: one.name,
      activeProfile: started.activePermissionProfile?.id ?? null,
      sandbox: started.sandbox?.type ?? null,
      writableRoots: roots,
      extraReported: roots ? roots.includes(extra) : null,
      runtimeWorkspaceRoots: started.runtimeWorkspaceRoots,
    })
  }
  console.log(JSON.stringify({ codex: init?.userAgent ?? null, results }, null, 2))
} finally {
  child.kill()
  await rm(home, { recursive: true, force: true })
}
