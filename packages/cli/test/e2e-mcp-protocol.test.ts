/**
 * `harnessdesk mcp` against a real host, over its own stdio: the handshake,
 * the tool list, the page that asks the person, reads, starting work (not
 * allowed, allowed, the daily number, a refund, an edited Flow), a card only
 * the person answers, a desk that goes away
 * and comes back, a long wait's progress, cancellation and timeout, and the
 * guard that keeps a desk's own Seat from starting work through it.
 *
 * Every desk here is a scripted fake: no vendor, credential or network.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FlowExecution, GoalView, McpStartsView } from '@harnessdesk/protocol'
import { allow, askedPage, cleanEnv, initialize, LOADED_MACHINE_MS, mcpServer } from './mcp-server.js'
import { MCP_EXCLUDED, toolsOf } from '../src/mcp-tools.js'
import { MCP_INSTRUCTIONS, MCP_PERSON_WAIT_MS, MCP_VERSIONS, personWaitMs } from '../src/mcp.js'
import { COMMANDS } from '../src/cli.js'
const { openClientDoor } = await import(new URL('../../../server/dist/src/client-door.js', import.meta.url).href) as typeof import('../../server/src/client-door.js')
const { silent, start, stop } = await import(new URL('../../../server/dist/test/fixtures/harness.js', import.meta.url).href) as typeof import('../../server/test/fixtures/harness.js')
const { makeRepo } = await import(new URL('../../../server/dist/test/fixtures/evidence-desk.js', import.meta.url).href) as typeof import('../../server/test/fixtures/evidence-desk.js')
const flowRig = await import(new URL('../../../server/dist/test/fixtures/flow-host-evidence.js', import.meta.url).href) as typeof import('../../server/test/fixtures/flow-host-evidence.js')

const REAL_HOST_TEST_MS = 4 * LOADED_MACHINE_MS
const CLIENT = 'example-client@1.0.0'
/** A Flow saved in the project, so the catalogue holds it: one person step, named by its one input. */
const SAVED = 'version: 2\nname: MCP proof\ninputs: { brief: { label: What to ship, default: Ship it } }\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: "{{brief}}" }\n'

/** A desk with its client door, in a private directory, and a project holding one saved Flow. */
const personDesk = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-mcp-')
  await chmod(directory, 0o700)
  const home = join(directory, 'home'); await mkdir(home)
  const repo = await makeRepo('hd-mcp-project-')
  await mkdir(join(repo.dir, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(repo.dir, '.harnessdesk', 'flows', 'mcp-proof.yml'), SAVED)
  const up = async () => {
    const h = await start({ catalogRefreshMs: 0 }, home)
    const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
    assert.ok(door)
    await h.host.call('workspace/open', { path: repo.dir })
    let closed = false
    const down = async () => { if (closed) return; closed = true; await door.close(); await stop(h) }
    t.after(down)
    return { h, down }
  }
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return { directory, home, repo, up }
}

/** The desk's client audit entry a predicate names, read from its file as soon as the write lands. */
const clientAudit = async (home: string, predicate: (entry: Record<string, unknown>) => boolean, kind = 'client/call'): Promise<Record<string, unknown>> => {
  const deadline = Date.now() + LOADED_MACHINE_MS
  for (;;) {
    const lines = await readFile(join(home, 'audit.ndjson'), 'utf8').catch(() => '')
    const found = lines.split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>)
      .find(entry => entry['via'] === 'client' && entry['kind'] === kind && predicate(entry))
    if (found) return found
    assert.ok(Date.now() < deadline, `no such client audit entry: ${lines.split('\n').slice(-5).join('\n')}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

const text = (result: any): string => result.content.map((one: { text: string }) => one.text).join('')

const starts = async (host: { call: (method: 'app/mcpStarts/get', params: Record<string, never>) => Promise<unknown> }) =>
  await host.call('app/mcpStarts/get', {}) as McpStartsView

test('initialize, tools, reads, the start gate with its daily number and refund, answers, and the seat guard', { timeout: 2 * REAL_HOST_TEST_MS }, async t => {
  const r = await personDesk(t)
  const { h } = await r.up()
  const env = { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home }
  const server = mcpServer(t, env)

  const hello = await initialize(server)
  assert.deepEqual(hello.result, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'harnessdesk', version: '0.1.0' }, instructions: MCP_INSTRUCTIONS })
  assert.equal((await server.request('resources/list')).error?.code, -32601)
  assert.deepEqual((await server.request('ping')).result, {})
  const unknown = await server.request('tools/call', { name: 'watch', arguments: {} })
  assert.equal(unknown.error?.code, -32602)
  assert.match(unknown.error!.message, /Unknown tool watch/)

  await t.test('tools/list is the generated table, nothing more', async () => {
    const listed = (await server.request('tools/list')).result.tools as { name: string; inputSchema: { additionalProperties: boolean }; annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } }[]
    assert.equal(listed.length, 31)
    assert.deepEqual(listed.map(tool => tool.name), toolsOf(COMMANDS).map(tool => tool.name))
    assert.ok(listed.every(tool => tool.inputSchema.additionalProperties === false))
    assert.ok(!listed.some(tool => Object.hasOwn(MCP_EXCLUDED, tool.name)))
    const hints = Object.fromEntries(listed.map(tool => [tool.name, Object.values(tool.annotations).map(Number).join('')]))
    assert.deepEqual([hints['agents'], hints['run_wait'], hints['connect'], hints['agent_set'], hints['run_start'], hints['run_stop'], hints['plugin_use']],
      ['100', '100', '000', '000', '011', '011', '011'])
  })

  await t.test('nothing answers until the person allows it, and the call that asked goes on', async () => {
    const connected = server.tool('connect')
    const ask = await askedPage(h.host)
    assert.deepEqual([ask.name, ask.needs, ask.may], ['example-client', ['look'], null])
    await h.host.call('assistants/answer', { id: ask.id, allow: true, start: false, settings: false })
    const answer = await connected
    assert.equal(answer.isError, undefined, text(answer))
    assert.deepEqual([answer.structuredContent.opened, answer.structuredContent.may, answer.structuredContent.starts],
      [false, { look: true, start: false, settings: false }, { remaining: 20, daily: 20 }])
    assert.ok(Array.isArray(answer.structuredContent.agents))
  })

  await t.test('reads answer with their JSON as structured content', async () => {
    const status = await server.tool('status')
    assert.equal(status.isError, undefined, text(status))
    assert.ok(status.structuredContent && typeof status.structuredContent === 'object')
    assert.deepEqual(JSON.parse(text(status)), status.structuredContent)
    const flows = await server.tool('flows', { project: r.repo.dir })
    assert.equal(flows.isError, undefined, text(flows))
    assert.ok(JSON.stringify(flows.structuredContent).includes('mcp-proof'), 'the saved Flow is in the catalogue')
    const runs = await server.tool('runs')
    assert.equal(runs.isError, undefined, text(runs))
    assert.ok(Array.isArray(runs.structuredContent.runs))
  })

  const offAt = Date.now()
  await t.test('starting work asks once, a no is remembered, and the audit says the call came from an assistant', async () => {
    const asking = server.tool('flow_start', { flow: 'mcp-proof', project: r.repo.dir, title: 'From an agent' })
    const ask = await askedPage(h.host)
    assert.deepEqual([ask.needs, ask.may], [['look', 'start'], { look: true, start: false, settings: false }])
    await h.host.call('assistants/answer', { id: ask.id, allow: false })
    assert.match(text(await asking), /^exit 4: assistantNotAllowed: /)
    const off = await server.tool('flow_start', { flow: 'mcp-proof', project: r.repo.dir, title: 'From an agent' })
    assert.equal((await h.host.call('assistants/state', {})).asking.length, 0, 'not asked again')
    assert.equal(off.isError, true)
    assert.match(text(off), /^exit 4: assistantNotAllowed: /)
    // Client calls are written to the desk's audit file, not the sessions' audit query; the write lands after the answer.
    const refused = await clientAudit(r.home, entry => entry['code'] === 'assistantNotAllowed' && entry['method'] === 'flow/start-goal' && Number(entry['at']) >= offAt, 'client/refused')
    assert.equal(refused['surface'], 'mcp')
    assert.equal(refused['client'], CLIENT)
    assert.equal((await starts(h.host)).started, 0)
  })

  let run!: FlowExecution
  await t.test('allowed, a start is counted and the run says who started it', async () => {
    const before = await starts(h.host)
    await h.host.call('app/mcpStarts/set', { revision: before.revision, dailyStarts: 1 })
    const [assistant] = (await h.host.call('assistants/state', {})).assistants
    await h.host.call('assistants/update', { id: assistant!.id, permission: 'start', allowed: true })
    // An input that begins like a file's name on the command line is the words it says, never what is in that file.
    const file = join(r.directory, 'brief.md')
    await writeFile(file, 'Read from the file')
    const started = await server.tool('flow_start', { flow: 'mcp-proof', project: r.repo.dir, title: 'From an agent', input: [`brief=@${file}`] })
    assert.equal(started.isError, undefined, text(started))
    assert.equal((await h.host.call('goal/read', { goal: started.structuredContent.team }) as GoalView).board.intents[0]!.title, `@${file}`)
    assert.deepEqual(Object.keys(started.structuredContent).sort(), ['run', 'team'])
    const shown = await server.tool('run_show', { run: started.structuredContent.run })
    assert.equal(shown.isError, undefined, text(shown))
    assert.deepEqual(shown.structuredContent.startedBy, { via: 'mcp', client: CLIENT })
    const held = await server.tool('run_wait', { run: started.structuredContent.run, timeout: 60 })
    assert.equal(held.structuredContent.ended, 'needsPerson', text(held))
    assert.ok(held.structuredContent.reason, 'the Flow says what it needs the person for')
    assert.equal(held.structuredContent.next, 'The Flow needs the person: reason says what for. Tell them, and call run_wait again once it is done.')
    run = await h.host.call('flow/execution', { run: started.structuredContent.run }) as FlowExecution
    assert.deepEqual(run.startedBy, { via: 'mcp', client: CLIENT })
    assert.equal(run.attended, true, 'a start from MCP is always attended')
    assert.equal((await starts(h.host)).started, 1)
  })

  await t.test('past the daily number, starts are refused', async () => {
    const capped = await server.tool('flow_start', { flow: 'mcp-proof', project: r.repo.dir })
    assert.equal(capped.isError, true)
    assert.match(text(capped), /^exit 4: mcpDailyCap: /)
    assert.equal((await starts(h.host)).started, 1)
  })

  await t.test('a Flow is named, never read from a file the assistant points at, and nothing is counted', async () => {
    const before = await starts(h.host)
    await h.host.call('app/mcpStarts/set', { revision: before.revision, dailyStarts: 2 })
    const edited = join(r.directory, 'edited.yml')
    await writeFile(edited, SAVED.replace('name: MCP proof', 'name: Edited proof'))
    for (const flow of [edited, `@${edited}`, './edited.yml', '-']) {
      for (const name of ['flow_start', 'flow_preview']) {
        // Refused by the tool's own schema, or by the command.
        const refused = await server.request('tools/call', { name, arguments: { flow, project: r.repo.dir } })
        assert.ok(refused.error ?? refused.result?.isError, `${name} ${flow}: ${JSON.stringify(refused)}`)
        assert.doesNotMatch(JSON.stringify(refused), /Edited proof/, `${name} ${flow}`)
      }
    }
    // A sentence that begins like a file's name on the command line is only a sentence.
    const task = await server.tool('run_start', { seat: 'nobody', cwd: r.repo.dir, task: `@${edited}` })
    assert.equal(task.isError, true)
    assert.doesNotMatch(text(task), /Edited proof/)
    const after = await starts(h.host)
    assert.deepEqual([after.started, after.remaining], [1, 1])
  })

  await t.test('a card is the person\'s to answer, whatever command-line clients may do', async () => {
    const card = (await h.host.call('goal/read', { goal: run.goal }) as GoalView).board.intents[0]!
    await h.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
    const answered = await server.request('tools/call', { name: 'card_answer', arguments: { team: run.goal, card: String(card.id), outcome: 'shipped' } })
    assert.match(answered.error?.message ?? '', /Unknown tool card_answer/)
  })

  await t.test('a version this server does not speak is answered with the latest one it does, never echoed', async () => {
    // 2025-03-26 allows batches, which this server does not read, so it is not spoken either.
    for (const requested of ['2999-01-01', '2025-06-19', '2025-03-26', 'latest', '']) {
      const other = mcpServer(t, env)
      assert.equal((await initialize(other, requested)).result.protocolVersion, MCP_VERSIONS[0], requested)
      // The results follow the version agreed, not the string the client sent.
      const status = await other.tool('status')
      assert.equal(status.isError, undefined, text(status))
      assert.ok(status.structuredContent, `structured content for ${requested}, answered as ${MCP_VERSIONS[0]}`)
    }
    const latest = mcpServer(t, env)
    assert.equal((await initialize(latest, '2025-11-25')).result.protocolVersion, '2025-11-25')
    assert.deepEqual([...MCP_VERSIONS], ['2025-11-25', '2025-06-18', '2024-11-05'])
  })

  await t.test('an older protocol gets its text without structured content', async () => {
    const older = mcpServer(t, env)
    assert.equal((await initialize(older, '2024-11-05')).result.protocolVersion, '2024-11-05', 'a version this server speaks is the one agreed')
    const status = await older.tool('status')
    assert.equal(status.isError, undefined, text(status))
    assert.equal(status.structuredContent, undefined)
    assert.ok(JSON.parse(text(status)))
  })

  await t.test("a desk's own Seat that loads it is not an assistant: it reads nothing, starts nothing and asks nobody", async () => {
    const seat = mcpServer(t, { ...env, HARNESSDESK_GOAL_ID: 'x' })
    await initialize(seat)
    for (const [name, input] of [['connect', {}], ['status', {}], ['flow_start', { flow: 'mcp-proof', project: r.repo.dir }]] as const) {
      const refused = await seat.tool(name, input)
      assert.equal(refused.isError, true, name)
      assert.match(text(refused), /^exit 4: assistantOwnAgent: This is one of HarnessDesk’s own agents/, name)
    }
    assert.equal((await starts(h.host)).started, 1)
    assert.deepEqual((await h.host.call('assistants/state', {})).asking, [])
  })

  await t.test('a value that reads as a flag is refused before it reaches the command', async () => {
    const flag = await server.tool('run_show', { run: '--json' })
    assert.equal(flag.isError, true)
    assert.match(text(flag), /^exit 2: Usage: /)
    const long = await server.tool('run_wait', { run: run.id, timeout: 3601 })
    assert.equal(long.isError, true)
    assert.match(text(long), /^exit 2: Usage: timeout is a whole number of seconds from 1 to 3600/)
    // The number a client sends as a string is held to the same cap, not read past it.
    const spelled = await server.tool('run_wait', { run: run.id, timeout: '7200' })
    assert.equal(spelled.isError, true)
    assert.match(text(spelled), /^exit 2: Usage: timeout is a whole number of seconds from 1 to 3600/)
  })
})

test('cancelling a Flow start during preview does not send a start to the desk', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await personDesk(t)
  const { h } = await r.up()
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home })
  await initialize(server)
  await allow(h.host, server, { start: true })
  let seen!: () => void
  const previewing = new Promise<void>(resolve => { seen = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const call = h.host.call.bind(h.host)
  t.mock.method(h.host, 'call', async (method: Parameters<typeof call>[0], params: never) => {
    if (method === 'flow/preview') { seen(); await gate }
    return call(method, params)
  })
  const started = t.mock.method(h.host, 'clientStart')
  const id = server.nextId()
  server.send({ id, method: 'tools/call', params: { name: 'flow_start', arguments: { flow: 'mcp-proof', project: r.repo.dir } } })
  try {
    await previewing
    server.send({ method: 'notifications/cancelled', params: { requestId: id } })
    await server.request('ping')
    release()
    await clientAudit(r.home, entry => entry['method'] === 'flow/preview')
    // Close stdin after preview to wait for the command to settle in the MCP server.
    await server.close()
    assert.equal(started.mock.callCount(), 0)
    assert.equal(server.messages.some(message => message.id === id), false)
  } finally { release() }
})

test('a desk that goes away is said plainly, and the next call finds the new one without a restart', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await personDesk(t)
  const first = await r.up()
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home })
  await initialize(server)
  await allow(first.h.host, server, { start: true })
  const up = await server.tool('status')
  assert.equal(up.isError, undefined, text(up))
  // The harness clears a stopped desk's folder; a real desk keeps what the person answered.
  const answered = await readFile(join(r.home, 'assistants.json'), 'utf8')
  // Taken away or quit while a call is being answered: what became of the call is not known, so the next step is to look.
  const cutBy = async (end: () => Promise<unknown>) => {
    const reached = new Promise<void>(resolve => t.mock.method(first.h.host, 'clientBriefStart', () => { resolve(); return new Promise(() => {}) }))
    const cut = server.tool('run_start', { task: 'Look', cwd: r.repo.dir })
    await reached
    await end()
    assert.match(text(await cut), /^exit 1: disconnected: .*\n\nThe connection ended during this call: HarnessDesk closed, or the person changed what you may do\. Call connect\. Before you start anything again, call runs with all set to true: it may have started, or ended\.$/s)
  }
  const { id } = (await first.h.host.call('assistants/state', {})).assistants[0]!
  await cutBy(() => first.h.host.call('assistants/remove', { id }))
  await allow(first.h.host, server, { start: true })
  await cutBy(() => first.down())
  const gone = await server.tool('status')
  assert.equal(gone.isError, true)
  assert.match(text(gone), /^exit 3: noDesk: /)
  assert.match(text(gone), /HarnessDesk is closed\. Call connect to open it\./, 'only connect opens the app, so quitting it stays quit')
  // This copy runs outside the app, so there is no app it may open.
  assert.match(text(await server.tool('connect')), /^exit 3: noDesk: .*Ask the person to open HarnessDesk/)
  await mkdir(r.home, { recursive: true }); await writeFile(join(r.home, 'assistants.json'), answered, { mode: 0o600 })
  await r.up()
  const back = await server.tool('status')
  assert.equal(back.isError, undefined, text(back))
})

test('a call given up on while the person is being asked starts nothing once they allow it', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await personDesk(t)
  const { h } = await r.up()
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home })
  await initialize(server)
  const started = [t.mock.method(h.host, 'clientStart'), t.mock.method(h.host, 'clientBriefStart')]
  const id = server.nextId()
  server.send({ id, method: 'tools/call', params: { name: 'run_start', arguments: { task: 'Look', cwd: r.repo.dir } } })
  const ask = await askedPage(h.host)
  server.send({ method: 'notifications/cancelled', params: { requestId: id } })
  await server.request('ping')
  await h.host.call('assistants/answer', { id: ask.id, allow: true, start: true, settings: false })
  // The same assistant's next call is let in, so the answer above has reached the desk's door.
  assert.equal((await server.tool('projects')).isError, undefined)
  await server.close()
  assert.deepEqual(started.map(one => one.mock.callCount()), [0, 0])
  assert.ok(!server.messages.some(message => message.id === id))
})

test('a client is told at once that the person is asked, and its call goes on by itself when they answer, or ends at once on a no', { timeout: 2 * REAL_HOST_TEST_MS }, async t => {
  for (const allowed of [true, false]) {
    const r = await personDesk(t)
    const { h } = await r.up()
    const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home, HARNESSDESK_MCP_WAIT_SECONDS: '300' })
    await initialize(server)
    const connecting = server.tool('connect', {}, { progressToken: 'connect-1' })
    const said = await server.waitFor(message => message.method === 'notifications/progress' && message.params?.progressToken === 'connect-1', 'word that the person is asked')
    assert.match(said.params.message, /asking the person whether to allow this assistant.*answer in HarnessDesk.*by itself/)
    assert.equal(said.params.total, undefined, 'nobody knows how long a person takes')
    // The call has greeted the desk again by now or is about to: it is still one page, and the answer reaches it either way.
    const asking = (await h.host.call('assistants/state', {})).asking
    assert.equal(asking.length, 1)
    await h.host.call('assistants/answer', { id: asking[0]!.id, allow: allowed, start: false, settings: false })
    const answered = Date.now(), result = await connecting
    if (allowed) assert.equal(result.structuredContent?.may?.look, true, text(result))
    else assert.match(text(result), /^exit 4: assistantNotAllowed: /)
    assert.ok(Date.now() - answered < 20_000, 'neither waits for the rest of its time')
    const told = server.messages.filter(message => message.method === 'notifications/progress').length
    assert.equal((await server.tool('status')).isError, allowed ? undefined : true)
    assert.equal(server.messages.filter(message => message.method === 'notifications/progress').length, told, 'and nothing more is said once it is answered')
  }
})

test('a call waits for the person as long as its client lets a call run, and then says that they are still asked', { timeout: REAL_HOST_TEST_MS }, async t => {
  assert.equal(MCP_PERSON_WAIT_MS, 300_000)
  assert.deepEqual([personWaitMs('claude-code', undefined), personWaitMs('example-client', undefined)], [300_000, 40_000])
  assert.deepEqual(['3600', '90', '0', '', 'soon', '-5', '1e9'].map(said => personWaitMs('example-client', said)), [300_000, 90_000, 40_000, 40_000, 40_000, 40_000, 40_000])
  assert.equal(personWaitMs('claude-code', '30'), 30_000, 'what is said of a client counts before what is known of it')
  const r = await personDesk(t)
  const { h } = await r.up()
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home, HARNESSDESK_MCP_WAIT_SECONDS: '3' })
  await initialize(server)
  const begun = Date.now(), result = await server.tool('connect', {}, { progressToken: 7 })
  assert.match(text(result), /^exit 4: assistantWaiting: .*Ask them to answer in HarnessDesk, then call again/)
  assert.ok(Date.now() - begun >= 2_900, 'it waited past the first greeting')
  assert.equal((await h.host.call('assistants/state', {})).asking.length, 1, 'and the page is still there')
})

test('run_wait reports progress, can be cancelled, and ends on its timeout as an answer', { timeout: REAL_HOST_TEST_MS }, async t => {
  const directory = await mkdtemp('/tmp/hd-mcp-'); await chmod(directory, 0o700)
  const d = await flowRig.desk(t)
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  // A researcher holds its card and does nothing: the run stays running, with no person to wait on.
  const run = await flowRig.start(d, await flowRig.shipped(d, 'investigation'), { question: 'Where does the time go?' })
  await flowRig.claimed(d, run.goal, 'research', 1)
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: d.stateDir })
  await initialize(server)
  await allow(d.host, server)

  const id = server.nextId()
  server.send({ id, method: 'tools/call', params: { name: 'run_wait', arguments: { run: run.id }, _meta: { progressToken: 'wait-1' } } })
  const progress = await server.waitFor(message => message.method === 'notifications/progress' && message.params?.progressToken === 'wait-1', 'progress')
  assert.equal(progress.params.total, 600, 'a wait with no timeout waits the MCP default')
  assert.match(progress.params.message, /running/)
  server.send({ method: 'notifications/cancelled', params: { requestId: id, reason: 'The person moved on' } })
  await new Promise(resolve => setTimeout(resolve, 2_000))
  assert.ok(!server.messages.some(message => message.id === id), 'a cancelled call gets no answer')
  assert.deepEqual((await server.request('ping')).result, {}, 'the server still answers after a cancel')

  const timedOut = await server.tool('run_wait', { run: run.id, timeout: 1 })
  assert.equal(timedOut.isError, undefined, text(timedOut))
  assert.equal(timedOut.structuredContent.exit, 8)
  assert.equal(timedOut.structuredContent.ended, 'timeout')
  assert.equal(timedOut.structuredContent.state, 'running')
  assert.equal(timedOut.structuredContent.next, 'It has not ended yet. Call run_wait again.')
  assert.equal((await d.host.call('flow/execution', { run: run.id }) as FlowExecution).state, 'running', 'waiting changes nothing')
})

test('a run_wait outlives a graceful desk restart: it reconnects to the desk found again and keeps waiting to its deadline', { timeout: REAL_HOST_TEST_MS }, async t => {
  const directory = await mkdtemp('/tmp/hd-mcp-'); await chmod(directory, 0o700)
  const d = await flowRig.desk(t)
  const doors: { close(): Promise<void> }[] = []
  const openDoor = async () => {
    const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
    assert.ok(door); doors.push(door)
    return door
  }
  t.after(async () => { for (const door of doors) await door.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  const first = await openDoor()
  const run = await flowRig.start(d, await flowRig.shipped(d, 'investigation'), { question: 'Where does the time go?' })
  await flowRig.claimed(d, run.goal, 'research', 1)
  const server = mcpServer(t, { HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: d.stateDir })
  await initialize(server)
  await allow(d.host, server)

  const id = server.nextId()
  server.send({ id, method: 'tools/call', params: { name: 'run_wait', arguments: { run: run.id, timeout: 20 }, _meta: { progressToken: 'restart-1' } } })
  await server.waitFor(message => message.method === 'notifications/progress' && message.params?.progressToken === 'restart-1', 'progress before the restart')
  // The desk closes the way a quit does: it tells every client it is closing, then goes.
  await first.close()
  await new Promise(resolve => setTimeout(resolve, 1_500))
  assert.ok(!server.messages.some(message => message.id === id), 'the wait is not answered while the desk is away')
  const reopenedAt = Date.now()
  await openDoor()
  await clientAudit(d.stateDir, entry => entry['method'] === 'client/subscribe' && Number(entry['at']) >= reopenedAt)
  const answer = await server.waitFor(message => message.id === id, 'the wait\'s answer')
  const result = answer.result
  assert.equal(result.isError, undefined, text(result))
  assert.equal(result.structuredContent.exit, 8, text(result))
  assert.equal(result.structuredContent.ended, 'timeout')
  assert.equal(result.structuredContent.state, 'running', 'the wait read the run again from the desk it reconnected to')
})

test('the same handshake and refusal rule as the desk\'s own tools server', async t => {
  // The agents' tools bridge is the framing this server mirrors. It comes up
  // without a desk; only its calls need the gateway socket.
  const main = fileURLToPath(new URL('../../../mcp-tools/dist/src/main.js', import.meta.url))
  const child = spawn(process.execPath, [main], { env: cleanEnv({ HD_TOOLS_SOCKET: join('/tmp', `hd-mcp-absent-${process.pid}.sock`) }), stdio: ['pipe', 'pipe', 'pipe'] })
  const exit = new Promise(resolve => child.once('close', resolve))
  t.after(async () => { child.stdin.end(); const kill = setTimeout(() => child.kill('SIGKILL'), 5_000); await exit; clearTimeout(kill) })
  let out = ''
  const answers = new Promise<any[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`mcp-tools did not answer: ${out}`)), LOADED_MACHINE_MS)
    child.stdout.on('data', chunk => {
      out += chunk.toString()
      const lines = out.split('\n').filter(Boolean).map(line => JSON.parse(line))
      if (lines.length >= 2) { clearTimeout(timer); resolve(lines) }
    })
  })
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'example-client', version: '1.0.0' } } })}\n`)
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/list', params: {} })}\n`)
  const [hello, refused] = (await answers).sort((a, b) => a.id - b.id)
  const server = mcpServer(t, {})
  const ours = await initialize(server)
  const oursRefused = await server.request('resources/list')
  assert.equal(hello.result.protocolVersion, ours.result.protocolVersion)
  // One difference, on purpose: the bridge's tools follow the plugins, which
  // can change mid-conversation, so it says its list can change; this
  // server's tools are fixed.
  assert.deepEqual(hello.result.capabilities, { ...ours.result.capabilities, tools: { ...ours.result.capabilities.tools, listChanged: true } })
  assert.deepEqual(hello.result.serverInfo, ours.result.serverInfo)
  assert.equal(refused.error.code, oursRefused.error?.code)
  assert.equal(refused.error.message, oursRefused.error?.message)
})

test('wire tracing preserves the MCP tool error', async t => {
  const r = await personDesk(t)
  const { h } = await r.up()
  const peer = mcpServer(t, { HARNESSDESK_CLIENT_DIR: r.directory, HARNESSDESK_HOME: r.home, HARNESSDESK_MCP_TRACE: '1' })
  await initialize(peer)
  await allow(h.host, peer)
  const result = await peer.tool('run_show', { run: 'missing-run' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /exit 4: runMissing: There is no flow run missing-run\. runs with all set to true lists every one\./)
  assert.match(peer.stderr(), /"direction":"receive"/)
  assert.doesNotMatch(result.content[0].text, /"direction":/)
})
