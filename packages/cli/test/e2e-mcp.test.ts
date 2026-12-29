/**
 * The end-to-end proof the MCP surface exists for: a real MCP client
 * process, an agent's stand-in, starts a saved Flow on a desk and waits on
 * the run it started until the run settles. Its Seat is a scripted fake that
 * commits an answer; nothing here reaches a vendor or the network.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { approvalId, type McpStartsView } from '@harnessdesk/protocol'
import { allow, askedPage, bin, cleanEnv, initialize, LOADED_MACHINE_MS, mcpServer, type McpMessage } from './mcp-server.js'
const { openClientDoor } = await import(new URL('../../../server/dist/src/client-door.js', import.meta.url).href) as typeof import('../../server/src/client-door.js')
const { silent, start, stop } = await import(new URL('../../../server/dist/test/fixtures/harness.js', import.meta.url).href) as typeof import('../../server/test/fixtures/harness.js')
const { makeRepo } = await import(new URL('../../../server/dist/test/fixtures/evidence-desk.js', import.meta.url).href) as typeof import('../../server/test/fixtures/evidence-desk.js')
const { TunedFake } = await import(new URL('../../../server/dist/test/fixtures/tuned-runtime.js', import.meta.url).href) as typeof import('../../server/test/fixtures/tuned-runtime.js')
const flowRig = await import(new URL('../../../server/dist/test/fixtures/flow-host-evidence.js', import.meta.url).href) as typeof import('../../server/test/fixtures/flow-host-evidence.js')

const client = fileURLToPath(new URL('../../test/fixtures/mcp-client.mjs', import.meta.url))
/** Saved in the project, so an MCP client may start it: one researcher, who commits its answer. */
const SAVED = [
  'version: 2', 'name: "MCP agent proof"',
  'inputs:', '  question:', '    label: "Question"',
  'roles:', '  research:', '    kind: agent', '    uses: [researcher]', '    grant: edit', '    independentOf: []',
  'seed: { role: research, title: "{{question}}" }', '',
].join('\n')

test('a real MCP client starts a saved Flow and waits on its run until it settles', flowRig.E2E, async t => {
  const directory = await mkdtemp('/tmp/hd-mcp-'); await chmod(directory, 0o700)
  const d = await flowRig.desk(t)
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  await mkdir(join(d.root, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(d.root, '.harnessdesk', 'flows', 'mcp-agent.yml'), SAVED)
  await flowRig.git(d.root, 'add', '.harnessdesk')
  await flowRig.git(d.root, 'commit', '-q', '-m', 'Save the MCP proof flow')
  const child = spawn(process.execPath, [client, JSON.stringify({ bin, flow: 'mcp-agent', project: d.root, input: ['question=Where does the time go?'], timeout: 120 })], {
    env: cleanEnv({ HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: d.stateDir }), stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  const changed = new Set<() => void>()
  child.stdout.on('data', chunk => { stdout += chunk.toString(); for (const wake of [...changed]) wake() })
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  const exit = new Promise<number | null>(resolve => child.once('close', resolve))
  const kill = setTimeout(() => child.kill('SIGKILL'), flowRig.SAFETY_MS)
  t.after(async () => { clearTimeout(kill); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exit })
  const lines = () => stdout.split('\n').filter(Boolean).map(line => JSON.parse(line) as McpMessage)
  const when = (predicate: (message: McpMessage) => boolean, what: string) => new Promise<McpMessage>((resolve, reject) => {
    const timer = setTimeout(() => { changed.delete(check); reject(new Error(`no ${what} after ${LOADED_MACHINE_MS}ms: ${stdout}\n${stderr}`)) }, LOADED_MACHINE_MS)
    const check = () => { const found = lines().find(predicate); if (found) { clearTimeout(timer); changed.delete(check); resolve(found) } }
    changed.add(check); check()
  })

  // Its first call needs to start work, so that is what the person is asked, once; the call goes on with the answer.
  const ask = await askedPage(d.host)
  assert.deepEqual([ask.name, ask.needs], ['example-client', ['look', 'start']])
  await d.host.call('assistants/answer', { id: ask.id, allow: true, start: true, settings: false })
  const started = await when(message => message.id === 2, 'the flow_start answer')
  assert.equal(started.result.isError, undefined, JSON.stringify(started))
  const runId = started.result.structuredContent.run as string
  d.runs.push(runId)
  const run = await flowRig.execution(d, runId)
  // The Seat does its work while the client waits.
  const [research] = await flowRig.claimed(d, run.goal, 'research', 1)
  await flowRig.write(d, research!, 'the answer', 'gathered')
  await flowRig.settled(d, runId)

  assert.equal(await exit, 0, `${stdout}\n${stderr}`)
  const waited = lines().find(message => message.id === 3)!
  assert.equal(waited.result.isError, undefined, JSON.stringify(waited))
  assert.equal(waited.result.structuredContent.exit, 0)
  assert.equal(waited.result.structuredContent.ended, 'settled')
  assert.equal(waited.result.structuredContent.state, 'settled')
  const progress = lines().filter(message => message.method === 'notifications/progress' && message.params.progressToken === 'example-wait')
  assert.ok(progress.length >= 1, 'progress arrived while the client waited')
  assert.ok(progress.every((one, index) => index === 0 || one.params.progress > progress[index - 1]!.params.progress), 'progress only goes up')
  assert.deepEqual((await flowRig.execution(d, runId)).startedBy, { via: 'mcp', client: 'example-client@1.0.0' })
  assert.equal((await d.host.call('app/mcpStarts/get', {}) as McpStartsView).started, 1)
  t.diagnostic(`MCP proof: flow_start → run ${runId} → ${progress.map(one => one.params.message).join(' → ')} → ${waited.result.structuredContent.ended}`)
})

test('an assistant finds an agent, sets its model, hands it a task, reads what changed and uses a plugin', flowRig.E2E, async t => {
  const directory = await mkdtemp('/tmp/hd-mcp-'); await chmod(directory, 0o700)
  const home = join(directory, 'home'); await mkdir(home)
  const repo = await makeRepo('hd-mcp-task-')
  const agent = new TunedFake(), extensions = new ExtensionKernel()
  const h = await start({ catalogRefreshMs: 0, extensions }, home, agent)
  await extensions.load({
    manifest: { id: 'counter', name: 'Counter', permissions: { workspace: { read: true, write: false } }, source: { kind: 'local', path: '/plugins/counter' } },
    plugin: { name: 'counter', inject: ['tools', 'fs'], apply: (ctx: any) => {
      ctx.tools.register({ name: 'count_letters', description: 'Counts the letters in a file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: async (args: any) => `${(await ctx.fs.read(args.path)).trim().length} letters` })
    } },
  })
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await stop(h); await extensions.dispose(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  await h.host.call('workspace/open', { path: repo.dir })
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: home })
  await initialize(server)
  await allow(h.host, server, { start: true, settings: true })
  const answered = async (name: string, input: object = {}) => {
    const result = await server.tool(name, input)
    assert.equal(result.isError, undefined, `${name}: ${JSON.stringify(result)}`)
    return result.structuredContent
  }

  const [tuned] = (await answered('agents')).agents
  assert.deepEqual([tuned.id, tuned.signedIn, tuned.model], ['tuned', 'yes', 'small'])
  const [project] = (await answered('projects')).projects
  assert.equal(project.path, repo.dir)
  assert.equal((await answered('agent_set', { agent: 'tuned', set: ['model=large', 'effort=high'] })).model, 'large')
  const refused = await server.tool('agent_set', { agent: 'tuned', set: ['approvals=never'] })
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused), /only make it more careful/)

  const task = await answered('run_start', { task: 'Add a line\n--mode full', cwd: project.path, seat: 'tuned' })
  const { session } = agent.opened[0]!
  assert.deepEqual(['model', 'effort', 'approvals'].map(id => session.options().find(one => one.id === id)!.currentValue), ['large', 'high', 'some'])
  await writeFile(join(repo.dir, 'added.txt'), 'hello\n')
  const waiting = answered('run_wait', { run: task.run, timeout: 60 })
  session.answer('Added the line.')
  assert.equal((await waiting).outcome, 'finished')
  assert.equal((await answered('run_show', { run: task.run })).lastMessage, 'Added the line.')
  const { files } = await answered('run_changes', { run: task.run })
  assert.deepEqual(files.map((one: any) => [one.path, one.added, one.removed]), [['added.txt', 1, 0]])
  assert.match(files[0].diff, /^\+hello$/m)
  assert.ok((await answered('runs')).runs !== undefined)
  // The agent asks before it goes on: whose answer it is, and what to do after, come with the wait.
  const asks = await answered('run_start', { task: 'And another', cwd: project.path, seat: 'tuned' })
  void agent.opened[1]!.session.askApproval(approvalId('ask-1')).catch(() => {})
  const held = await answered('run_wait', { run: asks.run, timeout: 60 })
  assert.deepEqual([held.ended, held.outcome], ['needsPerson', 'blocked'])
  assert.deepEqual(held.requests.map((one: any) => [one.kind, one.text]), [['command', 'rm']])
  const seen = held.requests.map((one: any) => one.id)
  assert.equal(held.next, `The agent asks to be allowed something. Tell the person what requests says is asked, and that they answer it in HarnessDesk. Then call run_wait again right away with seen ${JSON.stringify(seen)}: it waits until something new happens.`)
  // Told once, the next wait waits: it ends at its time limit, and still says the request stands.
  const still = await answered('run_wait', { run: asks.run, timeout: 1, seen })
  assert.deepEqual([still.ended, still.requests.map((one: any) => one.id)], ['timeout', seen])
  assert.equal(still.next, `It has not ended yet, and it still waits for the person to answer what requests says. Call run_wait again with seen ${JSON.stringify(seen)}.`)
  // Every id it has had is handed back, so one that dropped off a long list is not told again.
  const more = await answered('run_wait', { run: asks.run, timeout: 1, seen: ['0000000000000000', ...seen] })
  assert.equal(more.next, `It has not ended yet, and it still waits for the person to answer what requests says. Call run_wait again with seen ${JSON.stringify(['0000000000000000', ...seen])}.`)
  // The agent goes on without the answer: the same kind of wait ends when its turn does.
  const after = answered('run_wait', { run: asks.run, timeout: 60, seen })
  agent.opened[1]!.session.answer('Went another way.')
  assert.deepEqual([(await after).ended, (await after).lastMessage], ['settled', 'Went another way.'])
  assert.equal((await h.host.call('app/mcpStarts/get', {}) as McpStartsView).started, 2)

  assert.deepEqual((await answered('plugins')).plugins.map((one: any) => [one.id, one.enabled, one.tools]), [['counter', true, 1]])
  const [tool] = (await answered('plugin_tools', { plugin: 'counter' })).tools
  assert.deepEqual([tool.name, tool.inputSchema.required], ['count_letters', ['path']])
  const counted = await answered('plugin_use', { plugin: 'counter', tool: tool.name, arguments: { path: 'added.txt' }, project: project.path })
  assert.deepEqual([counted.text, counted.project], ['5 letters', await realpath(repo.dir)])
  assert.equal((await answered('plugin_set', { plugin: 'counter', state: 'off' })).enabled, false)
  assert.match(JSON.stringify(await server.tool('plugin_use', { plugin: 'counter', tool: tool.name })), /Counter is turned off\. plugin_set turns it on\./)

  assert.deepEqual((await answered('agent_sign_in', { agent: 'tuned' })).opened, true)
  const page = async () => ({ ...(await h.host.call('assistants/state', {})).page, id: '' })
  assert.deepEqual(await page(), { id: '', page: 'signIn', runtime: 'tuned' })
  assert.equal((await answered('plugin_install', { source: '/plugins/example' })).opened, true)
  assert.deepEqual(await page(), { id: '', page: 'installPlugin', source: '/plugins/example' })
})
