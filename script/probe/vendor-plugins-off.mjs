#!/usr/bin/env node
/**
 * Proves that a thread's `config` overrides turn the Codex app's bundled
 * browser and computer-use plugins off for that thread only, the way the
 * Codex adapter starts, resumes and forks every thread
 * (`VENDOR_SURFACES_OFF` in packages/adapter-codex/src/vendor-surfaces.ts).
 *
 *   node script/probe/vendor-plugins-off.mjs [--codex <binary>] [--cache <dir>]
 *
 * It runs no turn and calls no model. It builds a throwaway agent home whose
 * config.toml enables the four plugins, copies them into it from the bundled
 * plugin cache (`~/.codex/plugins/cache/openai-bundled` unless `--cache` names
 * another), and asks each thread for its own tool servers:
 * `mcpServerStatus/list` with a `threadId` answers from that thread's plugin
 * set. The real agent home is only read: the plugins are copied, not linked,
 * so nothing Codex writes can reach it.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? fallback : process.argv[i + 1]
}
const CODEX = arg('codex', process.env['HARNESSDESK_CODEX_BINARY'] || 'codex')
const CACHE = arg('cache', join(homedir(), '.codex', 'plugins', 'cache', 'openai-bundled'))
const MARKETPLACE = 'openai-bundled'
const PLUGINS = ['browser', 'chrome', 'computer-use', 'unified-computer-use']
const IDS = PLUGINS.map((name) => `${name}@${MARKETPLACE}`)
// The overrides under test, spelled exactly as the adapter sends them.
const OFF = Object.fromEntries(IDS.map((id) => [`plugins.${id}.enabled`, false]))

for (const name of PLUGINS) {
  await access(join(CACHE, name)).catch(() => {
    console.error(`No ${name} plugin in ${CACHE}. This probe needs the Codex app's bundled plugins installed.`)
    process.exit(2)
  })
}

const home = await mkdtemp(join(tmpdir(), 'hd-vendor-plugins-'))
const cwd = join(home, 'work')
await mkdir(cwd, { recursive: true })
for (const name of PLUGINS) {
  await cp(join(CACHE, name), join(home, 'plugins', 'cache', MARKETPLACE, name), { recursive: true, dereference: true })
}
const ENABLED = IDS.map((id) => `[plugins.${JSON.stringify(id)}]\nenabled = true\n`).join('\n')
const configHash = async () => createHash('sha256').update(await readFile(join(home, 'config.toml'))).digest('hex')

const open = async () => {
  const child = spawn(CODEX, ['app-server'], { env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] })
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
      // A server request (an elicitation, an approval) is declined, never acted on.
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'probe declines' } }) + '\n')
    }
  })
  child.stderr.on('data', () => {})
  const request = (method, params) => {
    const rid = ++id
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: rid, method, params }) + '\n')
    return new Promise((resolve, reject) => pending.set(rid, { resolve, reject }))
  }
  await request('initialize', {
    clientInfo: { name: 'harnessdesk-probe', version: '0.0.1', title: 'probe' },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: [] },
  })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
  const close = async () => {
    child.stdin.end()
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }
  return { request, close }
}

/** The tool servers one thread carries from the four plugins. */
const vendorServers = async (server, threadId) => {
  const status = await server.request('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly' })
  return status.data
    .filter((entry) => entry.name === 'cua_repl' || (entry.pluginId && IDS.includes(entry.pluginId)))
    .map((entry) => `${entry.name} (${entry.pluginId ?? 'no plugin'}; tools: ${Object.keys(entry.tools ?? {}).sort().join(', ') || 'none listed'})`)
}

const results = []
const expect = (label, condition) => {
  results.push(condition)
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`)
}
const show = (label, servers) => console.log(`     ${label.padEnd(30)} ${servers.length === 0 ? 'none' : servers.join('; ')}`)

/** A rollout for a thread that never ran a turn, so it can be resumed and forked without one. */
const syntheticRollout = async (threadId, version) => {
  const path = join(home, `rollout-${threadId}.jsonl`)
  const stamp = new Date().toISOString()
  await writeFile(path, [
    { type: 'session_meta', payload: { id: threadId, timestamp: stamp, cwd, originator: 'harnessdesk-probe', cli_version: version, source: 'cli', model_provider: 'openai' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic probe' }] } },
  ].map((value) => JSON.stringify({ timestamp: stamp, ...value })).join('\n') + '\n')
  return path
}

const versionOf = () => new Promise((resolve) => {
  const child = spawn(CODEX, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] })
  let text = ''
  child.stdout.on('data', (chunk) => { text += chunk })
  child.on('exit', () => resolve(text.trim()))
})

let server
try {
  const version = await versionOf()
  console.log(`codex: ${version}`)
  console.log(`overrides: plugins.<id>.enabled = false for ${IDS.join(', ')}`)

  // A home that enables none of them: the overrides must not be refused.
  await writeFile(join(home, 'config.toml'), '')
  server = await open()
  const bare = await server.request('thread/start', { cwd, config: OFF }).then(() => true, () => false)
  expect('a home without these plugins takes the overrides', bare)
  await server.close()
  server = undefined

  await writeFile(join(home, 'config.toml'), ENABLED)
  const before = await configHash()
  server = await open()
  const skills = await server.request('skills/list', { cwds: [cwd] })
  const pluginSkills = skills.data.flatMap((entry) => entry.skills).filter((skill) => skill.pluginId && IDS.includes(skill.pluginId))
  console.log(`     skills from the four plugins:  ${pluginSkills.length}`)

  const plain = await server.request('thread/start', { cwd })
  const plainSeen = await vendorServers(server, plain.thread.id)
  show('thread/start, no overrides', plainSeen)
  expect('thread/start without overrides: cua_repl loads', plainSeen.some((one) => one.startsWith('cua_repl')))

  const off = await server.request('thread/start', { cwd, config: OFF })
  const offSeen = await vendorServers(server, off.thread.id)
  show('thread/start, overrides', offSeen)
  expect('thread/start with overrides: nothing from the four loads', offSeen.length === 0)

  const neighbour = await vendorServers(server, plain.thread.id)
  expect('the thread beside it keeps its plugins', neighbour.length === plainSeen.length)
  const semver = version.split(' ').pop()
  const plainPath = await syntheticRollout(plain.thread.id, semver)
  await server.close()
  server = undefined

  // Resume and fork open a thread that is not loaded, as reopening a
  // conversation after a restart does: a fresh process for each.
  for (const verb of ['thread/resume', 'thread/fork']) {
    for (const config of [undefined, OFF]) {
      server = await open()
      const opened = await server.request(verb, { threadId: plain.thread.id, path: plainPath, cwd, excludeTurns: true, ...(config ? { config } : {}) })
      const seen = await vendorServers(server, opened.thread.id)
      show(`${verb}, ${config ? 'overrides' : 'no overrides'}`, seen)
      expect(`${verb} ${config ? 'with overrides: nothing from the four loads' : 'without overrides: cua_repl loads'}`, config ? seen.length === 0 : seen.some((one) => one.startsWith('cua_repl')))
      await server.close()
      server = undefined
    }
  }
  expect('config.toml was never written', (await configHash()) === before)
  const passed = results.filter(Boolean).length
  console.log(`${passed}/${results.length} checks passed`)
  process.exitCode = passed === results.length ? 0 : 1
} finally {
  if (server) await server.close()
  await rm(home, { recursive: true, force: true })
}
