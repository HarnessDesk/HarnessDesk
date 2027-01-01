import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tempDir } from './scratch.js'
import './fixtures/own-git.js'

// Exercise the production callbacks and socket, without substituting a caller map.
const PROBE = `
import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const { createDefaultHost, toolSocketPath } = await import(process.env.HD_BOOTSTRAP)
const root = process.env.HD_STATE, cwd = join(root, 'widgets'), opens = join(root, 'opens.ndjson'), store = join(root, 'sessions.json')
mkdirSync(cwd, { recursive: true })
writeFileSync(join(root, 'agents.json'), JSON.stringify({ agents: [{ id: 'fixture', name: 'Fixture', command: process.execPath, args: [process.env.HD_ACP], env: { FAKE_ACP_OPENS: opens, FAKE_ACP_OPENS_CAPTURE_MCP: '1', FAKE_ACP_STORE: store } }] }))
const { host, extensions, pathReady } = createDefaultHost({ stateDir: root, codexHome: join(root, 'codex'), codexBinaryPath: process.env.HD_FAKE, console: false, logLevel: 'error' })
// A simultaneous options probe may open another session. Read the bridge that actually belongs to this session.
const bridgeOf = (id) => readFileSync(opens, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line))
  .findLast(open => open.sessionId === id)?.mcpServers.find(server => server.name === 'harnessdesk')
const tokens = new Map(), original = host.gitSteering.environment.bind(host.gitSteering)
host.gitSteering.environment = async (cwd, caller, path) => { tokens.set(caller, cwd); return original(cwd, caller, path) }
const notices = []
host.addBroadcaster(message => { if (message.method === 'event' && message.params.event.type === 'notice') notices.push(message.params.event.message) })
const call = (method, params) => new Promise((resolve, reject) => {
  const socket = connect(toolSocketPath(root)); let buffer = ''
  socket.setTimeout(5000, () => { socket.destroy(); reject(new Error('socket timeout')) })
  socket.on('error', reject); socket.on('connect', () => socket.write(JSON.stringify({ id: 1, method, params }) + '\\n'))
  socket.on('data', chunk => {
    buffer += chunk
    for (let newline = buffer.indexOf('\\n'); newline >= 0; newline = buffer.indexOf('\\n')) {
      const reply = JSON.parse(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      if (reply.id === 1) { socket.destroy(); resolve(reply); return }
    }
  })
})
try {
  await pathReady; await host.start(); await host.call('workspace/open', { path: cwd })
  await host.call('session/create', { runtime: 'codex', options: { cwd } })
  const codexToken = [...tokens.keys()][0]; assert.ok(codexToken)
  // The native adapter receives the real bootstrap HD_TOOLS_SOCKET addition.
  const started = notices.find(text => text.startsWith('STARTED ')); assert.ok(started)
  const config = JSON.parse(started.slice(8)).config['shell_environment_policy.set']
  assert.equal(config.HD_TOOLS_SOCKET, toolSocketPath(root)); assert.equal(config.HD_GIT_CALLER, codexToken)
  assert.deepEqual((await call('git/steer', { caller: codexToken, modeOnly: true })).result, { action: 'done' })
  // A caller the desk does not know, such as one left from before a restart, still leaves a line, tied to no conversation.
  const auditFile = join(root, 'audit.ndjson')
  const refused = () => { try { return readFileSync(auditFile, 'utf8').split(String.fromCharCode(10)).filter(line => line.includes('git/refused')).map(line => JSON.parse(line)) } catch { return [] } }
  const stranger = await call('git/steer', { caller: 'from-before', binary: 'gh', argv: ['auth', 'token', 'not-a-token-123'], cwd })
  assert.deepEqual(stranger.result, { action: 'done', ok: false, output: 'HarnessDesk: this git write has no conversation caller.' })
  await call('git/steer', { caller: 'from-before', modeOnly: true, credential: 'gh auth git-credential' })
  await call('git/steer', { caller: 'from-before', binary: 'git', argv: ['push'], cwd })
  for (const end = Date.now() + 5000; refused().length < 2 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 10))
  const detail = 'HarnessDesk does not hand out forge credentials; use the pr_* tools for forge work.'
  assert.deepEqual(refused().map(({ at, ...line }) => line), ['gh auth token', 'gh auth git-credential'].map(name => ({ runtime: '', sessionId: '', kind: 'git/refused', name, detail })))
  const denied = await call('tools/invoke', { caller: codexToken, namespace: 'fixture', name: 'probe', args: {} })
  assert.equal(denied.result.ok, false); assert.match(denied.result.error, /steering-only/)
  const mcp = await call('mcp/list', { caller: codexToken }); assert.deepEqual(mcp.result, { tools: [] }, 'steering token has no MCP scope')
  const seat = await host.call('session/create', { runtime: 'fixture', options: { cwd } })
  writeFileSync(store, JSON.stringify({ [seat.id]: { sessionId: seat.id, cwd, title: 'Fixture', updatedAt: new Date().toISOString(), turns: [] } }))
  const bridge = bridgeOf(seat.id)
  assert.ok(bridge); const caller = bridge.env.find(entry => entry.name === 'HD_TOOLS_CALLER').value
  const unscoped = await call('git/steer', { caller, modeOnly: true })
  assert.equal(unscoped.result.ok, false); assert.match(unscoped.result.output, /no conversation caller/)

  const probe = 'private_catalog_probe', publicProbe = 'public_catalog_probe'
  let invocations = 0
  await extensions.loadBuiltin({
    manifest: { id: 'catalog-fixture', name: 'Catalog fixture', toolsDescription: 'Read fixture notes in this conversation.' },
    plugin: {
      name: 'catalog-fixture', inject: ['tools'],
      apply(ctx) {
        ctx.tools.register({ name: probe, description: 'Scoped fixture.', inputSchema: { type: 'object' },
          scope: { kind: 'session', sessionId: seat.id }, execute: () => { invocations++; return 'scoped' } })
        ctx.tools.register({ name: publicProbe, description: 'Global fixture.', inputSchema: { type: 'object' },
          execute: () => 'global' })
      },
    },
  })
  const listed = (await call('tools/list', { caller })).result.tools
  const tool = listed.find(entry => entry.name === probe)
  assert.ok(tool?.owner)
  assert.ok(!listed.some(entry => entry.name === 'ask_agent'), 'a plain conversation does not see a Flow-only tool')
  assert.match((await call('server/info', { caller })).result.instructions, /Read fixture notes in this conversation/)
  const globalTool = (await call('tools/list', {})).result.tools.find(entry => entry.name === publicProbe)
  assert.ok(globalTool, 'legacy tokenless bridges still see global tools')
  const globalRoute = { namespace: globalTool.namespace, name: globalTool.name, owner: globalTool.owner, args: {} }
  assert.equal((await call('tools/invoke', globalRoute)).result.ok, true)
  for (const unknown of ['other-token', '']) {
    assert.deepEqual((await call('tools/list', { caller: unknown })).result, { tools: [] })
    assert.equal((await call('tools/invoke', { ...globalRoute, caller: unknown })).result.ok, false)
    assert.doesNotMatch((await call('server/info', { caller: unknown })).result.instructions, /Read fixture notes in this conversation/)
  }
  const route = { namespace: tool.namespace, name: tool.name, owner: tool.owner, args: {} }
  assert.equal((await call('tools/invoke', { ...route, caller: 'other-token' })).result.ok, false)
  assert.equal((await call('tools/invoke', { ...route, caller, owner: 'other-owner' })).result.ok, false)
  assert.equal((await call('tools/invoke', { ...route, caller })).result.ok, true)
  const record = host.registry.get(seat.runtime, seat.id)
  const previousLive = record.live
  await host.call('session/close', { runtime: 'fixture', sessionId: seat.id })
  assert.deepEqual((await call('tools/list', { caller })).result, { tools: [] })
  assert.equal((await call('tools/invoke', { ...route, caller })).result.ok, false)
  // Installing a handle before its new token is claimed must not give the old token life again.
  record.live = previousLive
  try {
    assert.deepEqual((await call('tools/list', { caller })).result, { tools: [] })
  } finally {
    record.live = null
  }
  await host.call('session/resume', { runtime: 'fixture', sessionId: seat.id })
  const resumed = bridgeOf(seat.id)
  const newCaller = resumed.env.find(entry => entry.name === 'HD_TOOLS_CALLER').value
  assert.notEqual(newCaller, caller)
  assert.deepEqual((await call('tools/list', { caller })).result, { tools: [] })
  assert.equal((await call('tools/invoke', { ...route, caller })).result.ok, false)
  const reopenedCall = await call('tools/invoke', { ...route, caller: newCaller })
  assert.equal(reopenedCall.result?.ok, true, JSON.stringify(reopenedCall))
  assert.equal(invocations, 2)
} finally { await host.dispose(); await extensions.dispose() }
`
test('the real tool socket separates steering authority and scopes the conversation catalog', { timeout: 60_000 }, async () => {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tempDir('hd-steer-bootstrap-home-'), HARNESSDESK_NO_UPDATE_CHECK: '1',
    HD_STATE: tempDir('hd-steer-bootstrap-'), HD_BOOTSTRAP: new URL('../src/bootstrap.js', import.meta.url).href,
    HD_FAKE: fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url)),
    HD_ACP: fileURLToPath(new URL('../../../adapter-acp/test/fixtures/fake-acp-agent.mjs', import.meta.url)), FAKE_CODEX_ECHO_STARTS: '1',
    // Agents start from an allowlist (`agent-env.ts`); the fake reads its script from FAKE_*.
    HARNESSDESK_AGENT_ENV_ALLOW: 'FAKE_*',
  }
  delete env['SHELL']; delete env['CODEX_HOME']
  const child = spawn(process.execPath, ['--input-type=module', '-e', PROBE], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''; child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
  const deadline = setTimeout(() => child.kill('SIGKILL'), 55_000)
  const code = await new Promise(resolve => child.once('exit', resolve)); clearTimeout(deadline)
  assert.equal(code, 0, output)
})
