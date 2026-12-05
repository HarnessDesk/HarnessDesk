// Run against each supported boundary release with an isolated CODEX_HOME.
// The model is a scripted loopback Responses endpoint. The plugin and both
// app-server processes are real. No account or provider key is needed.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { CodexRuntime } from '../../packages/adapter-codex/dist/src/index.js'
import { ExtensionKernel } from '../../packages/cordis-host/dist/src/index.js'

const binary = process.argv[2] ?? 'codex'
const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim()
const pluginReplyText = 'synthetic-plugin-receipt'
const gateway = http.createServer(serve)
let nextCall = 'plugin'
let responses = 0
let returned = false
let headlessResults = null

async function serve(req, res) {
  if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
    res.writeHead(404).end()
    return
  }
  let raw = ''
  for await (const chunk of req) raw += chunk
  const { input } = JSON.parse(raw)
  if (headlessResults) headlessResults.push(...input.filter(item => item.type === 'function_call_output'))
  returned ||= input.some(item => item.type === 'function_call_output' && JSON.stringify(item.output).includes(pluginReplyText))

  const n = ++responses
  const pending = nextCall
  nextCall = null
  let item
  if (pending) {
    const tool = pending === 'plugin'
      ? { namespace: 'hd_demo', name: 'probe', arguments: '{}' }
      : { name: 'exec_command', arguments: JSON.stringify({
          cmd: 'echo fixture > approval-fixture', sandbox_permissions: 'require_escalated', justification: 'Exercise the approval fixture?',
        }) }
    item = { type: 'function_call', id: 'fc_' + n, call_id: 'call_' + n, status: 'completed', ...tool }
  } else {
    item = { type: 'message', id: 'msg_' + n, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Done', annotations: [] }] }
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
  const response = { id: 'resp_' + n, object: 'response', created_at: Math.floor(Date.now() / 1000), model: 'probe-model' }
  send('response.created', { response: { ...response, status: 'in_progress', output: [] } })
  send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } })
  send('response.output_item.done', { output_index: 0, item })
  send('response.completed', { response: { ...response, status: 'completed', output: [item],
    usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } })
  res.end()
}

const root = await mkdtemp(join(tmpdir(), 'hd-codex-compat-'))
const home = join(root, 'agent')
const project = join(root, 'project')
const kernel = new ExtensionKernel()
const events = []
let calls = 0
let runtime

async function start() {
  runtime = new CodexRuntime({ binaryPath: binary, codexHome: home, capabilities: kernel, clientName: 'hd-compat-probe' })
  runtime.subscribe(event => events.push(event))
  await runtime.start()
}

async function eventOf(type) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const event = events.find(event => event.type === type)
    if (event) return event
    await delay(30)
  }
  throw new Error(`${version}: timed out waiting for ${type}. Events: ${events.map(event => event.type).join(', ')}`)
}

function checkOptions(session) {
  const options = Object.fromEntries(session.options().map(option => [option.id, option.currentValue]))
  assert.equal(options.permissions, ':read-only')
  assert.equal(options.approvals, 'on-request')
}

try {
  await mkdir(home)
  await mkdir(project)
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  await writeFile(join(home, 'config.toml'), `model = "probe-model"
model_provider = "fixture"
approval_policy = "on-request"
sandbox_mode = "read-only"

[model_providers.fixture]
name = "Loopback"
base_url = "http://127.0.0.1:${gateway.address().port}/v1"
wire_api = "responses"
supports_websockets = false

[analytics]
enabled = false
`)
  await kernel.load({
    manifest: { id: 'demo', name: 'Demo' },
    plugin: { name: 'demo', inject: ['tools'], apply(ctx) {
      ctx.tools.register({ name: 'probe', description: 'Return a fixture result.',
        inputSchema: { type: 'object', properties: {} }, execute() { calls++; return pluginReplyText } })
    } },
  })
  await start()
  const first = await runtime.createSession({ cwd: project, options: { permissions: ':read-only', approvals: 'on-request' } })
  checkOptions(first)
  await first.send([{ type: 'text', text: 'Call the fixture tool.' }])
  assert.equal((await eventOf('turn/completed')).turn.status, 'completed')
  assert.equal(calls, 1)
  assert.equal(returned, true, 'the model received the plugin result')
  await runtime.dispose()

  await start()
  const resumed = await runtime.resumeSession(first.id)
  assert.equal(resumed.id, first.id)
  checkOptions(resumed)
  events.length = 0
  nextCall = 'approval'
  await resumed.send([{ type: 'text', text: 'Exercise the permission prompt.' }])
  const { approval } = await eventOf('approval/requested')
  assert.equal(approval.type, 'command')
  const cancel = approval.options.find(option => option.intent === 'cancel')
  assert.ok(cancel)
  await resumed.respondToApproval(approval.id, { type: 'option', optionId: cancel.id })
  const settled = await eventOf('approval/resolved')
  assert.equal(settled.approvalId, approval.id)
  await eventOf('turn/completed')
  assert.equal(events.filter(event => event.type === 'approval/requested').length, 1)
  await runtime.dispose()
  runtime = null

  // The exec command can complete successfully after a tool was refused.
  // Inspect the result returned to the model and check the command's effect.
  nextCall = 'approval'
  headlessResults = []
  await new Promise((resolve, reject) => {
    const child = execFile(binary, ['exec', '--skip-git-repo-check', '--json', '--', 'Exercise the permission prompt.'], {
      cwd: project, env: { PATH: process.env.PATH, CODEX_HOME: home }, timeout: 30_000,
    }, error => error ? reject(error) : resolve())
    child.stdin.end()
  })
  assert.equal(headlessResults.length, 1)
  assert.match(JSON.stringify(headlessResults[0].output), /reject/i)
  await assert.rejects(access(join(project, 'approval-fixture')), { code: 'ENOENT' })
  console.log(`${version}: plugin round trip, read-only resume, interactive cancellation and unattended refusal passed.`)
} finally {
  await runtime?.dispose()
  await kernel.dispose()
  gateway.closeAllConnections()
  await new Promise(resolve => gateway.close(resolve))
  await rm(root, { recursive: true, force: true })
}
