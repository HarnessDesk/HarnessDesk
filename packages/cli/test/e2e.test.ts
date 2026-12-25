import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, type WebSocket } from 'ws'
import { approvalId, itemId, sessionId, runtimeId, CLIENT_METHODS, type HostResult, type FlowExecution, type FlowPreview, type GoalView } from '@harnessdesk/protocol'
const { openClientDoor } = await import(new URL('../../../server/dist/src/client-door.js', import.meta.url).href) as typeof import('../../server/src/client-door.js')
const { silent, start, stop } = await import(new URL('../../../server/dist/test/fixtures/harness.js', import.meta.url).href) as typeof import('../../server/test/fixtures/harness.js')
const { makeRepo } = await import(new URL('../../../server/dist/test/fixtures/evidence-desk.js', import.meta.url).href) as typeof import('../../server/test/fixtures/evidence-desk.js')

const flowRig = await import(new URL('../../../server/dist/test/fixtures/flow-host-evidence.js', import.meta.url).href) as typeof import('../../server/test/fixtures/flow-host-evidence.js')

const bin = fileURLToPath(new URL('../src/bin.js', import.meta.url))
// A ceiling sized for a starved machine, not a wait: every wait below ends on the
// event it waits for, so a passing run never reaches it (#1289). Windows that prove
// nothing happens stay short; only a wait for something that must happen uses this.
const LOADED_MACHINE_MS = 30_000
// A test that starts a real host gets room for several such waits plus the host itself.
const REAL_HOST_TEST_MS = 4 * LOADED_MACHINE_MS
const launch = (t: TestContext, directory: string, home: string, args: readonly string[], cwd?: string, preload?: string, lifetimeMs = REAL_HOST_TEST_MS, pipeInput = false) => {
  const child = spawn(process.execPath, [...(preload ? ['--import', preload] : []), bin, ...args], { cwd, env: { ...process.env, HARNESSDESK_CLIENT_DIR: directory, HARNESSDESK_HOME: home }, stdio: preload ? [pipeInput ? 'pipe' : 'ignore', 'pipe', 'pipe', 'ipc'] : [pipeInput ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  const changed = new Set<() => void>()
  child.stdout!.on('data', chunk => { stdout += chunk.toString(); for (const wake of changed) wake() })
  child.stderr!.on('data', chunk => { stderr += chunk.toString() })
  const exit = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve) })
  const timer = setTimeout(() => child.kill('SIGKILL'), lifetimeMs)
  t.after(async () => { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exit })
  const lines = () => stdout.split('\n').filter(Boolean).map(line => JSON.parse(line)) as any[]
  const until = async (predicate: (lines: any[]) => boolean) => {
    const started = Date.now()
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { changed.delete(wake); reject(new Error(`no streamed change after ${Date.now() - started}ms: ${stdout} ${stderr}`)) }, LOADED_MACHINE_MS)
      const wake = () => { if (predicate(lines())) { clearTimeout(timeout); changed.delete(wake); resolve() } }
      changed.add(wake); wake()
    })
  }
  return { child, exit, lines, until, output: () => ({ stdout, stderr }) }
}

const rig = async (t: TestContext) => {
  const directory = await mkdtemp('/tmp/hd-door-')
  await chmod(directory, 0o700)
  const home = join(directory, 'home'); await mkdir(home)
  const h = await start({ catalogRefreshMs: 0 }, home)
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  // A stopped host can still be finishing a write under load, so removal retries rather than failing the test (#1289).
  t.after(async () => { await door.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  const repo = await makeRepo('hd-cli-project-')
  await h.host.call('workspace/open', { path: repo.dir })
  const source = 'version: 2\nname: CLI proof\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship it }\n'
  const preview = await h.host.call('flow/preview', { root: repo.dir, source }) as FlowPreview
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const run = await h.host.call('flow/start-goal', { root: repo.dir, source, token: preview.token!, sentence: 'Finish the demo' }) as FlowExecution
  const complete = async () => {
    let detach = () => {}, timer: ReturnType<typeof setTimeout>
    const started = Date.now()
    const settled = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => { detach(); reject(new Error(`Flow did not settle after ${Date.now() - started}ms`)) }, LOADED_MACHINE_MS)
      detach = h.host.addBroadcaster(message => {
        if (message.method === 'flow/execution-changed' && message.params.execution.id === run.id && message.params.execution.state === 'settled') {
          clearTimeout(timer); detach(); resolve()
        }
      })
    })
    const view = await h.host.call('goal/read', { goal: run.goal }) as GoalView
    await h.host.call('team/intent', { room: run.goal, id: view.board.intents[0]!.id, action: 'done', outcome: 'shipped' })
    await settled
  }
  return { directory, home, h, door, repo, run, complete }
}

test('flow commands refuse an unopened folder and flows lists summaries or names', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const other = await makeRepo('hd-cli-unopened-')
  t.after(() => rm(other.dir, { recursive: true, force: true }))
  for (const args of [['flows'], ['flow', 'preview', 'review-pr'], ['flow', 'start', 'review-pr', '--yes']]) {
    const child = launch(t, r.directory, r.home, [...args, '--project', other.dir])
    assert.equal(await child.exit, 4, child.output().stderr)
    assert.match(child.output().stderr, /^refused: .*harnessdesk open /)
    assert.ok(child.output().stderr.includes(other.dir))
  }
  const folder = join(r.repo.dir, '.harnessdesk', 'flows')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'demo.yml'), 'version: 2\nname: Demo handoff\nroles:\n  handoff: { kind: person, outcomes: [done] }\nseed: { role: handoff, title: Hand off }\n')
  const child = launch(t, r.directory, r.home, ['flows', '--project', r.repo.dir])
  assert.equal(await child.exit, 0, child.output().stderr)
  assert.match(child.output().stdout, /demo  project  Demo handoff/)
  assert.match(child.output().stdout, /review-pr  builtin  Two blind reviews and a script check; you merge\./)
})

test('built CLI reads the real host and canonical relative/symlink project filters', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const desks = launch(t, r.directory, r.home, ['desks'])
  assert.equal(await desks.exit, 0, desks.output().stderr)
  assert.match(desks.output().stdout, /9\.9\.9/)
  const status = launch(t, r.directory, r.home, ['status', '--json'])
  assert.equal(await status.exit, 0, status.output().stderr)
  assert.equal(status.lines().length, 1)
  assert.equal(status.lines()[0].hello.hostVersion, '9.9.9')
  assert.equal(status.lines()[0].runs[0].id, r.run.id)
  assert.deepEqual(status.lines()[0].hello.runtimes[0].models.map((model: { id: string }) => model.id), ['fake-1', 'fake-2'])
  const models = launch(t, r.directory, r.home, ['status'])
  assert.equal(await models.exit, 0, models.output().stderr)
  assert.match(models.output().stdout, /fake-1/)
  const prefix = r.run.goal.slice(5, 13)
  const abbreviated = launch(t, r.directory, r.home, ['teams'])
  assert.equal(await abbreviated.exit, 0, abbreviated.output().stderr)
  assert.match(abbreviated.output().stdout, new RegExp('^' + prefix + '  '))
  const named = launch(t, r.directory, r.home, ['status', '--team=finish', '--json'])
  assert.equal(await named.exit, 0, named.output().stderr)
  assert.equal(named.lines()[0].overviews[0].team, r.run.goal)
  const projectAlias = join(r.directory, 'project-alias'); await symlink(r.repo.dir, projectAlias)
  for (const [command, field] of [['runs', 'runs'], ['teams', 'teams']] as const) {
    const child = launch(t, r.directory, r.home, [command, '--json', '--project', 'project-alias'], r.directory)
    assert.equal(await child.exit, 0, child.output().stderr)
    assert.equal(child.lines()[0][field].length, 1)
  }
  const wrong = launch(t, r.directory, r.home, ['teams', '--json', '--project', './other'], r.directory)
  assert.equal(await wrong.exit, 0); assert.deepEqual(wrong.lines()[0].teams, [])
  const byPrefix = launch(t, r.directory, r.home, ['runs', '--team', prefix, '--json'])
  assert.equal(await byPrefix.exit, 0, byPrefix.output().stderr)
  assert.equal(byPrefix.lines()[0].runs[0].team, r.run.goal)
  const missingRun = launch(t, r.directory, r.home, ['run', 'show', 'missing-run', '--json'])
  assert.equal(await missingRun.exit, 4, missingRun.output().stderr)
  await r.complete()
  const active = launch(t, r.directory, r.home, ['runs', '--json'])
  assert.equal(await active.exit, 0); assert.deepEqual(active.lines()[0].runs, [])
  const all = launch(t, r.directory, r.home, ['runs', '--json', '--all', '--team', r.run.goal])
  assert.equal(await all.exit, 0); assert.equal(all.lines()[0].runs[0].state, 'settled')
  const finished = launch(t, r.directory, r.home, ['status', '--json', '--team', r.run.goal])
  assert.equal(await finished.exit, 0, finished.output().stderr)
  assert.deepEqual(finished.lines()[0].runs, [], 'runs still lists only active Runs')
  assert.equal(finished.lines()[0].overviews[0].overview.run.run, r.run.id, "a settled Team keeps its newest Run's strip")
  assert.equal(finished.lines()[0].overviews[0].overview.run.state, 'settled')
  const finishedText = launch(t, r.directory, r.home, ['status', '--team', r.run.goal])
  assert.equal(await finishedText.exit, 0, finishedText.output().stderr)
  assert.match(finishedText.output().stdout, new RegExp(`${r.run.id}\\s+settled`))
})

test('record reads a project\'s run record as lines or as JSON, one turn of it, and refuses an unopened project', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const project = await r.h.host.runRecord.projectOf(r.repo.dir)
  assert.ok(project)
  const turn = { runtime: 'fake', sessionId: 'session-1', turnId: 'turn-1' }
  await r.h.host.runRecord.delivered(turn, project, null, [{ path: 'notes/report.md', artifact: `artifact:art_${'0'.repeat(20)}`, size: 3, sha256: '0'.repeat(64) }])
  await r.h.host.runRecord.delivered({ ...turn, turnId: 'turn-2' }, project, null, [{ path: 'notes/other.md', artifact: `artifact:art_${'1'.repeat(20)}`, size: 3, sha256: '1'.repeat(64) }])
  const one = launch(t, r.directory, r.home, ['record', '--json', '--turn', 'turn-1'], r.repo.dir)
  assert.equal(await one.exit, 0, one.output().stderr)
  assert.equal(one.lines().length, 1)
  assert.equal(one.lines()[0].project, project)
  assert.deepEqual(one.lines()[0].entries.map((entry: { kind: string; turn: { turnId: string } }) => [entry.kind, entry.turn.turnId]), [['delivered', 'turn-1']])
  assert.equal(one.lines()[0].more, false)
  const lines = launch(t, r.directory, r.home, ['record', '--all', '--project', r.repo.dir])
  assert.equal(await lines.exit, 0, lines.output().stderr)
  assert.match(lines.output().stdout, /delivered  turn turn-2  notes\/other\.md\n.*delivered  turn turn-1  notes\/report\.md/)
  const other = await makeRepo('hd-cli-record-unopened-')
  t.after(() => rm(other.dir, { recursive: true, force: true }))
  const refused = launch(t, r.directory, r.home, ['record', '--project', other.dir])
  assert.equal(await refused.exit, 4, refused.output().stderr)
  assert.match(refused.output().stderr, /^refused: .*harnessdesk open /)
})

test('real Flow running → settled is streamed without polling, SIGINT writes end last and exits 130', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const child = launch(t, r.directory, r.home, ['watch', '--json', '--run', r.run.id, '--trace-wire'])
  await child.until(lines => lines.some(e => e.type === 'run.changed' && e.state === 'running'))
  await r.complete()
  await child.until(lines => lines.some(e => e.type === 'run.changed' && e.state === 'settled'))
  child.child.kill('SIGINT')
  assert.equal(await child.exit, 130, child.output().stderr)
  assert.equal(child.lines()[0].type, 'hello')
  assert.equal(child.lines().at(-1).type, 'end')
  assert.equal(child.lines().at(-1).reason, 'interrupted')
  assert.equal(child.lines().filter(e => e.type === 'end').length, 1)
  const calls = child.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send').map(e => e.message.method)
  assert.deepEqual(calls.slice(0, 3), ['client/hello', 'client/subscribe', 'flow/execution'])
  assert.ok(calls.slice(3).every(method => method === 'finding/run'), 'watch adds only event-driven review reads')
  t.diagnostic(`Flow proof: ${child.lines().filter(e => ['hello', 'run.changed', 'end'].includes(e.type)).map(e => e.type === 'run.changed' ? e.state : e.type).join(' → ')}; exit 130`)
})

test('human output sanitizes actual agent text while JSON retains escaped data and raw relays notifications', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  await r.h.host.call('goal/create', { root: r.repo.dir, sentence: 'a\x1b]52;c;secret\x07b\n\x1b[31mc\x1b[0m\x9d52;c;c1secret\x9c' })
  const human = launch(t, r.directory, r.home, ['teams'])
  assert.equal(await human.exit, 0)
  assert.ok(human.output().stdout.includes('abc'))
  assert.doesNotMatch(human.output().stdout, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/)
  assert.doesNotMatch(human.output().stdout, /secret/)
  const json = launch(t, r.directory, r.home, ['teams', '--json'])
  assert.equal(await json.exit, 0)
  assert.doesNotMatch(json.output().stdout, /[\x7f-\x9f]/, 'JSON also escapes C1 controls')
  assert.ok(json.lines()[0].teams.some((team: GoalView) => team.goal.sentence.includes('\x1b]52;c;secret')))
  const raw = launch(t, r.directory, r.home, ['watch', '--raw', '--run', r.run.id])
  await raw.until(lines => lines.some(e => e.method === 'flow/execution-changed' && e.params.execution.id === r.run.id))
  raw.child.kill('SIGINT'); assert.equal(await raw.exit, 130)
  assert.equal(raw.lines()[0].type, 'hello'); assert.equal(raw.lines().at(-1).type, 'end')
  assert.ok(raw.lines().some(e => e.method === 'flow/execution-changed' && e.params.execution.document.flow.name === 'CLI proof'))
})

test('human status strips escape payloads from runtime health messages as well as titles', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  r.h.runtime.setHealth({ state: 'unavailable', reason: 'unknown', message: 'a\x1b]52;c;secret\x07b\x1b[31mc\x1b[0m' })
  const child = launch(t, r.directory, r.home, ['status'])
  assert.equal(await child.exit, 0)
  assert.doesNotMatch(child.output().stdout, /secret/)
  assert.ok(child.output().stdout.includes('abc'))
})

test('until settled handles already terminal runs, live completion, and SIGTERM 143', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const alias = join(r.directory, 'project-alias'); await symlink(r.repo.dir, alias)
  const project = launch(t, r.directory, r.home, ['watch', '--json', '--project', 'project-alias'], r.directory)
  await project.until(lines => lines.some(e => e.type === 'run.changed' && e.run === r.run.id))
  project.child.kill('SIGTERM'); assert.equal(await project.exit, 143)
  assert.equal(project.lines().at(-1).type, 'end')
  const child = launch(t, r.directory, r.home, ['watch', '--json', '--run', r.run.id, '--until', 'settled'])
  await child.until(lines => lines.some(e => e.type === 'run.changed' && e.state === 'running'))
  await r.complete()
  assert.equal(await child.exit, 0, child.output().stderr)
  assert.equal(child.lines().at(-1).reason, 'until')
  const terminal = launch(t, r.directory, r.home, ['watch', '--json', '--run', r.run.id, '--until', 'settled'])
  assert.equal(await terminal.exit, 0)
  assert.ok(terminal.lines().some(e => e.type === 'run.changed' && e.state === 'settled'))
  assert.equal(terminal.lines().at(-1).reason, 'until')
})

test('until settled ends a real stopped Flow, and host shutdown ends observation cleanly', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const child = launch(t, r.directory, r.home, ['watch', '--json', '--run', r.run.id, '--until', 'settled'])
  await child.until(lines => lines.some(e => e.type === 'run.changed' && e.state === 'running'))
  await r.h.host.flowsPlane.stopRun(r.run.id, 'Synthetic test stop')
  assert.equal(await child.exit, 0, child.output().stderr)
  assert.ok(child.lines().some(e => e.type === 'run.changed' && e.state === 'stopped'))
  assert.equal(child.lines().at(-1).reason, 'until')
  const stopped = launch(t, r.directory, r.home, ['status', '--json', '--team', r.run.goal])
  assert.equal(await stopped.exit, 0, stopped.output().stderr)
  assert.equal(stopped.lines()[0].overviews[0].overview.run.run, r.run.id, "a stopped Team keeps its newest Run's strip")
  assert.equal(stopped.lines()[0].overviews[0].overview.run.state, 'stopped')
  const shutdown = launch(t, r.directory, r.home, ['watch', '--json'])
  await shutdown.until(lines => lines[0]?.type === 'hello')
  await r.door.close()
  assert.equal(await shutdown.exit, 0); assert.equal(shutdown.lines().at(-1).reason, 'desk-closed')
})

test('no desk exits 3, unsafe boundary exits 4, invalid usage exits 2', async t => {
  const directory = await mkdtemp('/tmp/hd-door-'); t.after(() => rm(directory, { recursive: true, force: true }))
  const missing = launch(t, directory, join(directory, 'missing'), ['status', '--json'])
  assert.equal(await missing.exit, 3); assert.equal(missing.output().stdout, ''); assert.match(missing.output().stderr, /noDesk/)
  await chmod(directory, 0o755)
  const unsafe = launch(t, directory, directory, ['status']); assert.equal(await unsafe.exit, 4)
  const usage = launch(t, directory, directory, ['open']); assert.equal(await usage.exit, 2)
})

test('EPERM during desk discovery still reaches the socket and preserves wrong-home exit 3', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const preload = join(r.directory, 'denied-probe.mjs')
  await writeFile(preload, `const kill = process.kill.bind(process);
    process.kill = (pid, signal) => {
      if (signal === 0) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      return kill(pid, signal);
    };`)
  const status = launch(t, r.directory, r.home, ['status', '--json'], undefined, preload)
  assert.equal(await status.exit, 0, status.output().stderr)
  assert.equal(status.lines()[0].hello.hostVersion, '9.9.9')
  const desks = launch(t, r.directory, r.home, ['desks', '--json'], undefined, preload)
  assert.equal(await desks.exit, 0, desks.output().stderr)
  assert.equal(desks.lines()[0].desks[0].hostVersion, '9.9.9')
  const wrong = launch(t, r.directory, r.home, ['status', '--home', join(r.directory, 'missing')], undefined, preload)
  assert.equal(await wrong.exit, 3, wrong.output().stderr)
  assert.match(wrong.output().stderr, /noDesk/)
})

const stub = async (t: TestContext, reconnectCode?: string, terminalState?: 'stalled', delayHello = false, fail?: { method: string; code: string; message: string }) => {
  const directory = await mkdtemp('/tmp/hd-door-'); await chmod(directory, 0o700)
  const home = await realpath(directory)
  const socket = join(directory, `${createHash('sha256').update(home).digest('hex').slice(0, 16)}.sock`)
  const server = createServer(), sockets = new WebSocketServer({ noServer: true })
  let first: WebSocket | undefined, connections = 0
  let sawHello = () => {}
  const helloSeen = new Promise<void>(resolve => { sawHello = resolve })
  server.on('upgrade', (req, socket, head) => sockets.handleUpgrade(req, socket, head, ws => {
    const n = ++connections; first ??= ws
    ws.on('message', raw => {
      const request = JSON.parse(raw.toString())
      if (request.method === 'client/hello') { sawHello(); if (delayHello) return }
      if (fail && request.method === fail.method) { ws.send(JSON.stringify({ id: request.id, ok: false, error: { code: fail.code, message: fail.message } })); return }
      const code = terminalState || reconnectCode && n === 1 ? null : reconnectCode ?? 'incompatible'
      const result = request.method === 'client/hello' ? { protocolVersion: 1, hostVersion: 'demo', desk: { home, pid: process.pid, startedAt: 1 }, tiers: ['read'], methods: Object.keys(CLIENT_METHODS), runtimes: [] } : request.method === 'client/subscribe' ? { baseline: 0 } : request.method === 'flow/execution' ? { id: request.params.run, goal: 'demo-team', document: { flow: { name: 'Demo', roles: [] } }, state: terminalState, rounds: [], reason: 'Synthetic stall' } : null
      ws.send(JSON.stringify(code ? { id: request.id, ok: false, error: { code, message: 'Demo refusal' } } : { id: request.id, ok: true, result }))
    })
  }))
  await new Promise<void>(resolve => server.listen(socket, resolve)); await chmod(socket, 0o600)
  await writeFile(socket.replace('.sock', '.json'), JSON.stringify({ home, pid: process.pid, startedAt: 1, hostVersion: 'demo', protocolVersion: 1 }), { mode: 0o600 })
  t.after(async () => { for (const ws of sockets.clients) ws.terminate(); await new Promise<void>(resolve => sockets.close(() => server.close(() => resolve()))); await rm(directory, { recursive: true, force: true }) })
  return { directory, home, helloSeen, drop: () => first!.terminate(), send: (notification: object) => first!.send(JSON.stringify(notification)) }
}

test('brief wait uses its deadline even if the desk has not answered hello', async t => {
  const r = await stub(t, undefined, undefined, true)
  const wait = launch(t, r.directory, r.home, ['run', 'wait', 'brief-demo', '--timeout', '0.5', '--json'], undefined, undefined, 5_000)
  assert.equal(await wait.exit, 8, wait.output().stderr)
  assert.deepEqual(wait.lines(), [{ run: 'brief-demo', outcome: 'timedOut' }])
})

test('stable watch consumes the independent raw queue while emitting only stable events', async t => {
  const r = await stub(t, 'incompatible')
  const core = new URL('../../../client/dist/src/index.js', import.meta.url).href
  const wrapper = join(r.directory, 'observed-client.mjs')
  const preload = join(r.directory, 'observe-notifications.mjs')
  // Observe reads of the real client's queue without replacing its transport or projections.
  await writeFile(wrapper, `
export * from ${JSON.stringify(core)}
import { connect as actualConnect } from ${JSON.stringify(core)}
export async function connect(options) {
  const client = await actualConnect(options)
  return {
    ...client,
    get hello() { return client.hello },
    async *notifications() {
      for await (const notification of client.notifications()) {
        process.send({ type: 'raw-consumed' })
        yield notification
      }
    },
  }
}
`)
  await writeFile(preload, `
import { registerHooks } from 'node:module'
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@harnessdesk/client' && context.parentURL.endsWith('/cli/dist/src/cli.js')) {
    return { url: new URL('./observed-client.mjs', import.meta.url).href, shortCircuit: true }
  }
  return next(specifier, context)
} })
`)
  const child = launch(t, r.directory, r.home, ['watch', '--json'], undefined, preload)
  let consumed = 0
  const drained = new Promise<boolean>(resolve => {
    child.child.on('message', message => {
      if ((message as { type?: string }).type === 'raw-consumed' && ++consumed === 3) resolve(true)
    })
  })
  await child.until(lines => lines[0]?.type === 'hello')
  for (const state of ['open', 'claimed', 'done']) r.send({ method: 'team/changed', params: { state: {
    id: 'demo-team', intents: [{ id: 1, state, title: 'Synthetic snapshot', outcome: null }], members: [], channel: [],
  } } })
  await child.until(lines => lines.some(event => event.type === 'card.changed' && event.state === 'done'))
  let timer: ReturnType<typeof setTimeout>
  const deadline = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), LOADED_MACHINE_MS) })
  t.after(() => clearTimeout(timer!))
  assert.equal(await Promise.race([drained, deadline]), true, 'stable watch must consume all three delivered raw snapshots')
  assert.equal(consumed, 3)
  child.child.kill('SIGINT')
  assert.equal(await child.exit, 130, child.output().stderr)
  assert.equal(child.lines()[0].type, 'hello')
  assert.equal(child.lines().at(-1).type, 'end')
  assert.equal(child.lines().filter(event => event.type === 'card.changed').length, 3)
  assert.ok(child.lines().every(event => event.type && !event.method), 'normal watch must not print raw envelopes')
})

test('a multi-line error from the desk is printed with every line after the first marked, and exits with the code of the refusal', async t => {
  // A desk's message is the desk's, and an agent's text can be in it: no line of it may pass for one the command line wrote.
  const r = await stub(t, 'only the first connection answers', undefined, false, { method: 'goal/list', code: 'refused', message: 'The flow has problems:\nreview.yml: no role x\n\x1b[31mUsage: forged\x1b[0m\nnoDesk: forged\x9d52;c;x\x9c' })
  const child = launch(t, r.directory, r.home, ['teams'])
  assert.equal(await child.exit, 4, child.output().stderr)
  assert.equal(child.output().stdout, '')
  assert.equal(child.output().stderr, 'refused: The flow has problems:\n  | review.yml: no role x\n  | Usage: forged\n  | noDesk: forged\n')
})

test('incompatible hello exits 6', async t => {
  const r = await stub(t)
  const child = launch(t, r.directory, r.home, ['status', '--json'])
  assert.equal(await child.exit, 6); assert.match(child.output().stderr, /incompatible/)
})

test('until settled also ends on a scripted stalled baseline', async t => {
  const r = await stub(t, undefined, 'stalled')
  const child = launch(t, r.directory, r.home, ['watch', '--json', '--run', 'demo-run', '--until', 'settled'])
  assert.equal(await child.exit, 0, child.output().stderr)
  assert.equal(child.lines()[0].type, 'hello')
  assert.ok(child.lines().some(e => e.type === 'run.changed' && e.state === 'stalled'))
  assert.equal(child.lines().at(-1).reason, 'until')
})

for (const [code, exit] of [['incompatible', 6], ['tierNotGranted', 4]] as const) test(`fatal reconnect ${code} retains error code after end`, async t => {
  const r = await stub(t, code)
  const child = launch(t, r.directory, r.home, ['watch', '--json'])
  await child.until(lines => lines[0]?.type === 'hello'); r.drop()
  assert.equal(await child.exit, exit, child.output().stderr)
  assert.equal(child.lines().at(-1).type, 'end'); assert.equal(child.lines().at(-1).reason, 'error')
})

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) test(`${signal} cancels a pending hello and writes only truthful end`, async t => {
  const r = await stub(t, undefined, undefined, true)
  const child = launch(t, r.directory, r.home, ['watch', '--json'])
  await r.helloSeen
  child.child.kill(signal)
  let timer: ReturnType<typeof setTimeout>
  const exit = await Promise.race([child.exit, new Promise<string>(resolve => { timer = setTimeout(() => resolve('still waiting on hello'), LOADED_MACHINE_MS) })])
  clearTimeout(timer!)
  assert.equal(exit, code)
  assert.equal(child.lines().length, 1)
  assert.equal(child.lines()[0].type, 'end'); assert.equal(child.lines()[0].reason, 'interrupted')
  assert.equal(child.output().stderr, '')
})


test('built watch streams real synthetic Seat activity and review publication without polling', { timeout: 2 * REAL_HOST_TEST_MS }, async t => {
  const directory = await mkdtemp('/tmp/hd-door-'); await chmod(directory, 0o700)
  const d = await flowRig.desk(t)
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const run = await flowRig.start(d, await flowRig.shipped(d, 'independent-review'), flowRig.TASK)
  const build = (await flowRig.claimed(d, run.goal, 'build', 1))[0]!
  let producedInvalidations = 0
  const detach = d.host.addBroadcaster(notification => {
    if (notification.method === 'finding/changed' && notification.params.goal === run.goal) producedInvalidations++
  })
  t.after(detach)
  const child = launch(t, directory, d.stateDir, ['watch', '--json', '--run', run.id, '--trace-wire'], undefined, undefined, 2 * REAL_HOST_TEST_MS)
  await child.until(lines => lines.some(e => e.type === 'seat.changed' && e.card === build.id && e.state === 'working'))
  await flowRig.write(d, build, 'Synthetic CLI proof')
  const reviewers = await flowRig.claimed(d, run.goal, 'specialists', 3)
  for (const card of reviewers) await flowRig.review(d, card, 'approve')
  await child.until(lines => lines.some(e => e.type === 'review.changed' && e.state === 'local' && e.cards.includes(reviewers[0]!.id)))
  const calls = () => child.output().stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => e.direction === 'send').map(e => e.message.method)
  await flowRig.person(d, run.goal, 'ship', 'shipped')
  await flowRig.settled(d, run.id)
  await child.until(lines => lines.some(e => e.type === 'run.changed' && e.state === 'settled'))
  // Wait for durable round-close processing before measuring the quiet desk.
  await d.host.flowsPlane.flush()
  const trace = () => child.output().stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const reviews = (frames: ReturnType<typeof trace>) => {
    let invalidated = true, invalidations = 0, reviewReads = 0
    for (const frame of frames) {
      if (frame.direction === 'receive' && frame.message.method === 'finding/changed') { invalidated = true; invalidations++ }
      if (frame.direction === 'send' && frame.message.method === 'finding/run') {
        assert.ok(invalidated, `each review read needs the initial baseline or a discrete finding invalidation; frame: ${JSON.stringify(frame)}`)
        invalidated = false; reviewReads++
      }
    }
    return { invalidated, invalidations, reviewReads }
  }
  const drainedDeadline = Date.now() + LOADED_MACHINE_MS
  for (;;) {
    const frames = trace(), requests = frames.filter(f => f.direction === 'send')
    const answered = new Set(frames.filter(f => f.direction === 'receive' && f.message.id !== undefined).map(f => f.message.id))
    const delivered = frames.filter(f => f.direction === 'receive' && f.message.method === 'finding/changed').length
    // An invalidation received during a read queues another batch. The in-flight answer
    // can reach the trace before the client sends that queued read (#1343).
    if (delivered === producedInvalidations && !reviews(frames).invalidated && requests.every(f => answered.has(f.message.id))) break
    assert.ok(Date.now() < drainedDeadline, 'event-triggered reads must finish before quiet measurement')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const { invalidations, reviewReads } = reviews(trace())
  assert.ok(reviewReads <= invalidations + 1)
  const before = calls()
  const quietStart = trace().length
  await new Promise(resolve => setTimeout(resolve, 2_700))
  assert.deepEqual(calls(), before, `a quiet desk makes no periodic reads; quiet-window frames: ${JSON.stringify(trace().slice(quietStart))}`)
  assert.deepEqual(before.slice(0, 3), ['client/hello', 'client/subscribe', 'flow/execution'])
  assert.ok(before.includes('finding/run'))
  assert.ok(before.every(method => ['client/hello', 'client/subscribe', 'flow/execution', 'finding/run'].includes(method)), JSON.stringify(before))
  child.child.kill('SIGINT'); assert.equal(await child.exit, 130, child.output().stderr)
  const events = child.lines()
  assert.equal(events[0].type, 'hello'); assert.equal(events.at(-1).type, 'end')
  const seat = events.find(e => e.type === 'seat.changed' && e.card === build.id)
  const review = events.find(e => e.type === 'review.changed' && e.state === 'local' && e.cards.includes(reviewers[0]!.id))
  assert.equal(seat.team, run.goal); assert.ok(seat.since !== undefined); assert.deepEqual(seat.doing, { kind: 'thinking' })
  assert.equal(review.run, run.id); assert.deepEqual(review.cards, reviewers.map(c => c.id)); assert.equal(review.pr, null)
  const human = launch(t, directory, d.stateDir, ['watch', '--run', run.id])
  // Human output is intentionally text, so await bytes rather than the launcher's JSON parser.
  const humanDeadline = Date.now() + LOADED_MACHINE_MS
  while (!human.output().stdout.includes('review.changed') || !human.output().stdout.includes('seat.changed')) {
    assert.ok(Date.now() < humanDeadline, human.output().stdout + human.output().stderr)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  human.child.kill('SIGINT'); assert.equal(await human.exit, 130)
  if (process.env['HD_TASK5_PROOF_DIR']) {
    const proof = process.env['HD_TASK5_PROOF_DIR']
    await mkdir(proof, { recursive: true })
    await writeFile(join(proof, 'watch-events.ndjson'), child.output().stdout)
    await writeFile(join(proof, 'watch-wire.ndjson'), child.output().stderr)
    await writeFile(join(proof, 'watch-human.txt'), human.output().stdout)
    await writeFile(join(proof, 'examples.json'), JSON.stringify({ seat, review, calls: before, producedInvalidations, invalidations, reviewReads, quietMs: 2700 }, null, 2) + '\n')
    t.diagnostic(`CLI proof artifacts: ${proof}`)
  }
  t.diagnostic(`Real desk proof: ${JSON.stringify({ seat, review, calls: before, producedInvalidations, invalidations, reviewReads, quietMs: 2700 })}`)
})

test('status uses the shared overview on an isolated desk with a working tool and no polling', { timeout: 2 * REAL_HOST_TEST_MS }, async t => {
  const d = await flowRig.desk(t)
  const turns = new Map<string, import('@harnessdesk/protocol').TurnId>()
  for (const runtime of d.runtimes) t.after(runtime.subscribe(event => {
    if (event.type === 'turn/started') turns.set(`${runtime.info.id}:${event.sessionId}`, event.turn.id)
  }))
  const run = await flowRig.start(d, await flowRig.shipped(d, 'independent-review'), flowRig.TASK)
  const cards = await flowRig.claimed(d, run.goal, 'build', 1)
  const view = await d.host.call('goal/read', { goal: run.goal }) as GoalView
  const seat = view.members.find(one => one.session.runtime === cards[0]!.claim!.runtime && one.session.sessionId === cards[0]!.claim!.sessionId)!
  assert.ok(seat)
  const turnId = turns.get(`${seat.session.runtime}:${seat.session.sessionId}`)!
  assert.ok(turnId)
  d.runtimes.find(one => one.info.id === seat.session.runtime)!.emit({
    type: 'item/started', sessionId: sessionId(seat.session.sessionId), turnId,
    item: { id: itemId('status-read'), type: 'toolCall', tool: 'Read', args: { path: 'src/demo.ts' }, status: 'inProgress', source: { kind: 'builtin' } },
  })
  const idle = await d.host.call('goal/create', { root: d.root, sentence: 'An idle Team' }) as GoalView
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const json = launch(t, directory, d.stateDir, ['status', '--json', '--trace-wire'])
  assert.equal(await json.exit, 0, json.output().stderr)
  const value = json.lines()[0]
  assert.equal(value.hello.hostVersion, '9.9.9')
  assert.equal(value.runs[0].id, run.id)
  assert.equal(value.runs[0].team, run.goal)
  assert.equal(value.runs[0].flow, run.document.flow.name)
  assert.equal(value.runs[0].document, undefined, 'runs keep their summary shape')
  assert.equal(value.overviews.length, 1, 'only Teams with active runs are shown by default')
  assert.equal(value.overviews[0].team, run.goal)
  const overview = value.overviews[0].overview
  assert.equal(overview.run.run, run.id)
  assert.equal(overview.run.state, 'running')
  assert.equal(overview.run.role, 'build')
  assert.equal(overview.run.round, 1)
  assert.ok(overview.run.reviewRounds)
  assert.ok(overview.run.total)
  const row = overview.seats.find((one: any) => one.seat === seat.id)
  assert.equal(row.state, 'working')
  assert.equal(row.role, 'build')
  assert.equal(row.card.id, cards[0]!.id)
  assert.match(row.doing, /src\/demo\.ts/)
  assert.equal(typeof row.since, 'number')
  const sent = json.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send')
  assert.deepEqual(sent.map(e => e.message.method), ['client/hello', 'client/subscribe', 'insight/goal'])
  assert.deepEqual(sent[1].message.params.topics, ['runs', 'cards', 'teams', 'seats', 'waiting'])
  const human = launch(t, directory, d.stateDir, ['status'])
  assert.equal(await human.exit, 0, human.output().stderr)
  assert.match(human.output().stdout, /9\.9\.9/)
  assert.ok(human.output().stdout.includes(run.id))
  assert.match(human.output().stdout, /round 1.*build/)
  assert.match(human.output().stdout, /reviews \d+ of \d+.*cost/)
  assert.match(human.output().stdout, /src\/demo\.ts.*since (now|\d+[smhd] ago)/)
  const scoped = launch(t, directory, d.stateDir, ['status', '--team', idle.goal.id, '--json'])
  assert.equal(await scoped.exit, 0, scoped.output().stderr)
  assert.deepEqual(scoped.lines()[0].runs, [])
  assert.deepEqual(scoped.lines()[0].overviews, [{ team: idle.goal.id, overview: { run: null, needsYou: [], seats: [] } }])
  const proof = process.env['HD_STATUS_PROOF_DIR']
  if (proof) {
    await mkdir(proof, { recursive: true })
    await writeFile(join(proof, 'status.txt'), human.output().stdout)
    await writeFile(join(proof, 'status.json'), json.output().stdout)
    await writeFile(join(proof, 'status-wire.jsonl'), json.output().stderr)
  }
  t.diagnostic(`status proof: run strip + working Read seat; wire hello → subscribe → insight/goal; idle --team included`)
})


test('built flow CLI opens and previews caller files without spending, and starts from a bound token', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const path = join(r.directory, 'demo.yaml'), brief = join(r.directory, 'brief.md')
  await writeFile(path, 'version: 2\nname: CLI start\ninputs: { brief: { default: "" }, title: { default: "" } }\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship it }\n')
  await writeFile(brief, 'Read the synthetic brief.\n')
  const opened = launch(t, r.directory, r.home, ['open', '.', '--json'], r.repo.dir)
  assert.equal(await opened.exit, 0, opened.output().stderr)
  assert.equal(opened.lines()[0].path, await realpath(r.repo.dir))
  const flows = launch(t, r.directory, r.home, ['flows', '--project', r.repo.dir, '--json'])
  assert.equal(await flows.exit, 0, flows.output().stderr)
  assert.ok(Array.isArray(flows.lines()[0].flows))
  const before = await r.h.host.call('goal/list', {})
  const preview = launch(t, r.directory, r.home, ['flow', 'preview', path, '--brief-file', brief, '--title', 'Demo', '--json'], r.repo.dir)
  assert.equal(await preview.exit, 0, preview.output().stderr)
  assert.ok(preview.lines()[0].token)
  assert.equal((await r.h.host.call('goal/list', {})).length, before.length)
  const noConsent = launch(t, r.directory, r.home, ['flow', 'start', path], r.repo.dir)
  assert.equal(await noConsent.exit, 2, noConsent.output().stderr)
  const started = launch(t, r.directory, r.home, ['flow', 'start', path, '--brief-file', brief, '--title', 'Demo', '--yes', '--json'], r.repo.dir)
  assert.equal(await started.exit, 0, started.output().stderr)
  assert.equal(started.lines().length, 1)
  assert.deepEqual(Object.keys(started.lines()[0]).sort(), ['run', 'team'])
  const run = await r.h.host.call('flow/execution', { run: started.lines()[0].run })
  assert.equal(run.attended, true)
  assert.equal(run.brief, 'Read the synthetic brief.\n')
  assert.equal((await r.h.host.call('goal/read', { goal: run.goal })).goal.sentence, 'Demo')
  // A reader that is gone takes nothing from the work: the Flow starts after its preview found nobody.
  const teams = (await r.h.host.call('goal/list', {})).length
  const unread = (closed: 'stdout' | 'stderr', ...json: string[]) => {
    const start = launch(t, r.directory, r.home, ['flow', 'start', path, '--brief-file', brief, '--title', 'Unread', '--yes', ...json], r.repo.dir)
    start.child[closed]!.destroy()
    return start.exit
  }
  // The preview goes to the first of these, and with --json to the other.
  assert.deepEqual(await Promise.all([unread('stdout'), unread('stderr', '--json')]), [0, 0])
  assert.equal((await r.h.host.call('goal/list', {})).length, teams + 2)
  await writeFile(join(r.repo.dir, 'no-brief.yaml'), 'version: 2\nname: No brief\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship }\n')
  const badBrief = launch(t, r.directory, r.home, ['flow', 'preview', 'no-brief.yaml', '--brief-file', brief], r.repo.dir)
  assert.equal(await badBrief.exit, 2, badBrief.output().stderr)
  assert.match(badBrief.output().stderr, /declares/)
})


test('warning-only previews can be displayed and started while errors and missing tokens are refused', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  await r.repo.git('remote', 'add', 'origin', r.repo.dir)
  const path = join(r.directory, 'remote-base.yaml')
  const source = 'version: 2\nname: Remote base\nbase: { remote: origin, branch: main }\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship }\n'
  await writeFile(path, source)
  const frozen = await r.h.host.call('flow/preview', { root: r.repo.dir, source })
  assert.ok(frozen.token)
  assert.ok(frozen.problems.some(problem => problem.level === 'warning'))
  assert.ok(frozen.problems.every(problem => problem.level === 'warning'))
  await t.test('preview exits successfully and retains the warning', async () => {
    const preview = launch(t, r.directory, r.home, ['flow', 'preview', path, '--json'], r.repo.dir)
    assert.equal(await preview.exit, 0, preview.output().stderr)
    assert.ok(preview.lines()[0].problems.some((problem: { level: string }) => problem.level === 'warning'))
  })
  await t.test('start redeems the token and keeps warnings on stderr in JSON mode', async () => {
    const started = launch(t, r.directory, r.home, ['flow', 'start', path, '--yes', '--json'], r.repo.dir)
    assert.equal(await started.exit, 0, started.output().stderr)
    assert.equal(started.lines().length, 1)
    assert.deepEqual(Object.keys(started.lines()[0]).sort(), ['run', 'team'])
    assert.match(started.output().stderr, /At Start, fetch remote/)
  })
  for (const command of ['preview', 'start']) {
    const invalid = launch(t, r.directory, r.home, ['flow', command, path, '--seat', 'missing=fake', ...(command === 'start' ? ['--yes'] : [])], r.repo.dir)
    assert.equal(await invalid.exit, 4, invalid.output().stderr)
    assert.match(invalid.output().stdout, /There is no role/)
  }
  await writeFile(path, 'name: Legacy\nroles:\n  ship: { seats: [fake], prompt: Ship }\nseed: { role: ship, title: Ship }\n')
  const missing = launch(t, r.directory, r.home, ['flow', 'start', path, '--yes'], r.repo.dir)
  assert.equal(await missing.exit, 4, missing.output().stderr)
})

test('run show preserves the execution and wait distinguishes person, settled, stopped and timeout without polling', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const show = launch(t, r.directory, r.home, ['run', 'show', r.run.id, '--json'])
  assert.equal(await show.exit, 0, show.output().stderr)
  assert.deepEqual(show.lines()[0], await r.h.host.call('flow/execution', { run: r.run.id }))
  const person = launch(t, r.directory, r.home, ['run', 'wait', r.run.id, '--json', '--trace-wire'])
  assert.equal(await person.exit, 5, person.output().stderr)
  assert.equal(person.lines()[0].state, 'running')
  await r.complete()
  const settled = launch(t, r.directory, r.home, ['run', 'wait', r.run.id, '--json', '--trace-wire'])
  assert.equal(await settled.exit, 0, settled.output().stderr)
  assert.equal(settled.lines()[0].state, 'settled')
  const calls = settled.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send')
  assert.deepEqual(calls.map(e => e.message.method), ['client/hello', 'client/subscribe', 'flow/execution'])
  assert.deepEqual(calls[1].message.params.scope, { run: r.run.id })
  const timeout = launch(t, r.directory, r.home, ['run', 'wait', r.run.id, '--timeout', '0', '--json'])
  assert.equal(await timeout.exit, 8, timeout.output().stderr)
  const r2 = await rig(t)
  await r2.h.host.flowsPlane.stopRun(r2.run.id, 'Synthetic stop')
  const stopped = launch(t, r2.directory, r2.home, ['run', 'wait', r2.run.id, '--json'])
  assert.equal(await stopped.exit, 7, stopped.output().stderr)
  assert.equal(stopped.lines()[0].reason, 'Synthetic stop')
})

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`run wait cancels a pending hello on ${signal}`, async t => {
    const r = await stub(t, undefined, undefined, true)
    const child = launch(t, r.directory, r.home, ['run', 'wait', 'demo', '--json'])
    await Promise.race([r.helloSeen, child.exit.then(code => assert.fail(child.output().stderr + String(code)))])
    child.child.kill(signal)
    assert.equal(await child.exit, code, child.output().stderr)
  })
}

test('CLI preview → overridden cards → settled, and unattended question → stalled on an isolated fake desk', { timeout: 2 * REAL_HOST_TEST_MS }, async t => {
  const live = new Map<number, { fire: () => void; ms: number }>()
  let next = 0
  const d = await flowRig.desk(t, undefined, { questionTimers: {
    setTimer: (fire, ms) => { live.set(++next, { fire, ms }); return next },
    clearTimer: timer => { live.delete(timer as number) },
  } })
  const { HoldFake } = await import(new URL('../../../server/dist/test/fixtures/hold-runtime.js', import.meta.url).href) as typeof import('../../server/test/fixtures/hold-runtime.js')
  const holding = new HoldFake('held'); d.host.register(holding); await holding.start()
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const path = join(directory, 'work.yaml'), brief = join(directory, 'brief.md')
  const source = `version: 2
name: CLI run proof
inputs: { brief: { default: "" }, title: { default: "" } }
roles:
  writer: { kind: agent, uses: implementer }
  gate: { kind: check, run: "true", exits: { "0": pass }, otherwise: fail }
seed: { role: writer, title: "{{title}}" }
rules:
  - { id: check, on: writer, then: { role: gate, title: Check } }
`
  await writeFile(path, source); await writeFile(brief, 'Read the synthetic brief.\n')
  const flags = ['--project', d.root, '--seat', 'writer=held', '--title', 'CLI proof', '--brief-file', brief]
  const opened = launch(t, directory, d.stateDir, ['open', d.root]); assert.equal(await opened.exit, 0, opened.output().stderr)
  const catalogue = launch(t, directory, d.stateDir, ['flows', '--project', d.root]); assert.equal(await catalogue.exit, 0, catalogue.output().stderr)
  const count = holding.sessions.size
  const preview = launch(t, directory, d.stateDir, ['flow', 'preview', path, ...flags])
  assert.equal(await preview.exit, 0, preview.output().stderr)
  assert.match(preview.output().stdout, /implementer.*override.*held/)
  assert.doesNotMatch(preview.output().stdout, /file:\s*$/m)
  assert.match(preview.output().stdout, /held/); assert.match(preview.output().stdout, /check.*gate.*true/)
  assert.equal(holding.sessions.size, count, 'preview opens no session')
  const unknownRole = launch(t, directory, d.stateDir, ['flow', 'preview', path, '--project', d.root, '--seat', '__proto__=held'])
  assert.equal(await unknownRole.exit, 4, unknownRole.output().stderr)
  assert.match(unknownRole.output().stdout, /There is no role/)
  const start = launch(t, directory, d.stateDir, ['flow', 'start', path, ...flags, '--yes', '--json'])
  assert.equal(await start.exit, 0, start.output().stderr)
  assert.equal(start.lines().length, 1)
  const run = start.lines()[0]; d.runs.push(run.run)
  const [card] = await flowRig.claimed(d, run.team, 'writer', 1)
  assert.equal(card!.claim!.runtime, 'held')
  const shown = launch(t, directory, d.stateDir, ['run', 'show', run.run, '--json'])
  assert.equal(await shown.exit, 0, shown.output().stderr)
  assert.deepEqual(shown.lines()[0].overrides, { writer: [{ runtime: 'held' }] })
  // The run scope includes every Seat on this Team. An extra Seat's question
  // must not decide the target Run's outcome, even in the starting baseline.
  const extra = await d.host.call('goal/seat', { goal: run.team, agent: 'implementer', seats: [{ runtime: 'held' }], grant: { kind: 'ceiling', level: 'edit' } })
  assert.ok(!(await d.host.call('flow/execution', { run: run.run })).rounds.some(round => round.seats.includes(extra.id)))
  void holding.sessions.get(extra.session.sessionId)!.askQuestion('extra-question' as never, 'A separate task?', [{ id: 'yes', label: 'Yes' }])
  await flowRig.whenChanged(d, () => d.host.pendingApprovalEvents().some(one => one.method === 'event' && one.params.event.type === 'approval/requested' && one.params.event.approval.id === 'extra-question') ? true : null, 'the unrelated question')
  const waiting = launch(t, directory, d.stateDir, ['run', 'wait', run.run, '--json', '--trace-wire'])
  // Let the handshake's baseline land before completing the real card.
  const baselineDeadline = Date.now() + LOADED_MACHINE_MS
  while (!waiting.output().stderr.includes('flow/execution-changed')) {
    assert.ok(Date.now() < baselineDeadline, waiting.output().stderr)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  void holding.sessions.get(extra.session.sessionId)!.askQuestion('extra-live-question' as never, 'Another separate task?', [{ id: 'yes', label: 'Yes' }])
  while (!waiting.output().stderr.includes('extra-live-question')) {
    assert.ok(Date.now() < baselineDeadline, waiting.output().stderr)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await flowRig.write(d, card!, 'CLI proof')
  assert.equal(await waiting.exit, 0, waiting.output().stderr)
  assert.equal(waiting.lines()[0].state, 'settled')
  const calls = waiting.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(one => one.direction === 'send')
  assert.deepEqual(calls.map(one => one.message.method), ['client/hello', 'client/subscribe', 'flow/execution'])
  const unattended = launch(t, directory, d.stateDir, ['flow', 'start', path, ...flags, '--unattended', '--yes', '--json'])
  assert.equal(await unattended.exit, 0, unattended.output().stderr)
  const second = unattended.lines()[0]; d.runs.push(second.run)
  const [questionCard] = await flowRig.claimed(d, second.team, 'writer', 1)
  const session = holding.sessions.get(questionCard!.claim!.sessionId)!
  void session.askQuestion('cli-question' as never, 'Which base?', [{ id: 'main', label: 'main' }])
  await flowRig.whenChanged(d, () => live.size === 1 ? true : null, 'the unattended deadline')
  assert.equal([...live.values()][0]!.ms, 300_000)
  const question = launch(t, directory, d.stateDir, ['run', 'wait', second.run, '--json'])
  assert.equal(await question.exit, 5, question.output().stderr)
  assert.equal(question.lines()[0].reason, 'waiting for an answer')
  const due = [...live.values()]; live.clear(); due.forEach(one => one.fire())
  await flowRig.whenChanged(d, () => d.host.flowsPlane.executionOf(second.run)?.state === 'stalled' ? true : null, 'the question stall')
  const stopped = launch(t, directory, d.stateDir, ['run', 'wait', second.run, '--json'])
  assert.equal(await stopped.exit, 7, stopped.output().stderr)
  assert.match(stopped.lines()[0].reason, /asked a question/)
  const marker = join(directory, 'seat-marker.mjs')
  await writeFile(marker, "process.env.HARNESSDESK_GOAL_ID = 'demo-team'\n")
  const ownSeat = launch(t, directory, d.stateDir, ['flow', 'start', path, ...flags, '--yes', '--json'], undefined, marker)
  assert.equal(await ownSeat.exit, 4, ownSeat.output().stderr)
  assert.match(ownSeat.output().stderr, /refused:.*own Seats/)
  const noConsent = launch(t, directory, d.stateDir, ['flow', 'start', path, ...flags])
  assert.equal(await noConsent.exit, 2, noConsent.output().stderr)
  const bound = await d.host.call('flow/preview', { root: d.root, source, seats: { writer: [{ runtime: 'held' }] } })
  assert.ok(bound.token)
  await assert.rejects(d.host.call('flow/start-goal', { root: d.root, source, seats: { writer: [{ runtime: 'fake' }] }, token: bound.token!, sentence: 'Mismatch' }), /changed/)
  const proof = process.env['HD_FLOW_START_PROOF_DIR']
  if (proof) {
    await mkdir(proof, { recursive: true })
    await writeFile(join(proof, 'preview.txt'), preview.output().stdout)
    await writeFile(join(proof, 'show.json'), shown.output().stdout)
    await writeFile(join(proof, 'wait-wire.jsonl'), waiting.output().stderr)
    await writeFile(join(proof, 'outcomes.json'), JSON.stringify({ start: run, settled: waiting.lines()[0], unattended: stopped.lines()[0], noConsent: 2, mismatch: 'refused' }, null, 2) + '\n')
  }
  t.diagnostic('Built CLI: opened → catalogue → no-spend override preview → started → overridden card → ignored unrelated baseline/live questions → settled (0); own question (5) → unattended stall (7); no consent (2); mismatched token refused. Wait trace: hello, subscribe, execution only.')
})


test('stdin briefs preserve UTF-8 characters split across pipe reads', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const path = join(r.directory, 'stdin.yaml'), preload = join(r.directory, 'observe-stdin.mjs')
  await writeFile(path, 'version: 2\nname: Stdin\ninputs: { brief: { default: "" } }\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship }\n')
  await writeFile(preload, `
const original = process.stdin[Symbol.asyncIterator].bind(process.stdin)
process.stdin[Symbol.asyncIterator] = async function* () {
  process.send({ type: 'ready' })
  for await (const chunk of original()) { yield chunk; process.send({ type: 'consumed' }) }
}
`)
  const text = 'Brief:\n東京 — synthetic text.\n', bytes = Buffer.from(text)
  const split = Buffer.byteLength('Brief:\n') + 1
  const child = launch(t, r.directory, r.home, ['flow', 'start', path, '--brief-file', '-', '--yes', '--json'], r.repo.dir, preload, REAL_HOST_TEST_MS, true)
  child.child.on('message', message => {
    const type = (message as { type: string }).type
    if (type === 'ready') child.child.stdin!.write(bytes.subarray(0, split))
    if (type === 'consumed' && !child.child.stdin!.writableEnded) child.child.stdin!.end(bytes.subarray(split))
  })
  assert.equal(await child.exit, 0, child.output().stderr)
  const run = await r.h.host.call('flow/execution', { run: child.lines()[0].run })
  assert.equal(run.brief, text)
})


test('a terminal whose brief consumed stdin to EOF requires explicit consent', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const path = join(r.directory, 'eof.yaml'), preload = join(r.directory, 'terminal-stdin.mjs')
  await writeFile(path, 'version: 2\nname: EOF\ninputs: { brief: { default: "" } }\nroles:\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: ship, title: Ship }\n')
  await writeFile(preload, "Object.defineProperty(process.stdin, 'isTTY', { value: true })\n")
  const child = launch(t, r.directory, r.home, ['flow', 'start', path, '--brief-file', '-', '--json'], r.repo.dir, preload, REAL_HOST_TEST_MS, true)
  child.child.stdin!.end('Synthetic brief.\n')
  assert.equal(await child.exit, 2, child.output().stderr)
  assert.match(child.output().stderr, /requires --yes/)
})


test('card CLI answers a person once, streams stable waiting ids, and reads the written handoff', { timeout: REAL_HOST_TEST_MS }, async t => {
  const previous = process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']
  delete process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']
  t.after(() => { if (previous === undefined) delete process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']; else process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = previous })
  const r = await rig(t)
  const card = (await r.h.host.call('goal/read', { goal: r.run.goal })).board.intents[0]!
  const list = launch(t, r.directory, r.home, ['waiting', '--json', '--trace-wire'])
  assert.equal(await list.exit, 0, list.output().stderr)
  const item = list.lines()[0].waiting.find((one: any) => one.card === card.id)
  assert.ok(item)
  const trace = list.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(one => one.direction === 'send')
  assert.deepEqual(trace.map(one => one.message.method), ['client/hello', 'client/subscribe', 'flow/person-card'])
  assert.deepEqual(trace[1].message.params.topics, ['waiting'])
  const noHandoff = launch(t, r.directory, r.home, ['card', 'handoff', r.run.goal, String(card.id)])
  assert.equal(await noHandoff.exit, 1, noHandoff.output().stderr)
  assert.match(noHandoff.output().stderr, /no handoff/i)
  const off = launch(t, r.directory, r.home, ['card', 'answer', 'finish', String(card.id), 'shipped'])
  assert.equal(await off.exit, 4, off.output().stderr)
  assert.match(off.output().stderr, /tierNotGranted.*Let command-line clients answer for me/)
  process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = '1'
  const watch = launch(t, r.directory, r.home, ['waiting', '--watch', '--json'])
  await watch.until(lines => lines.some(one => one.type === 'waiting' && one.id === item.id && one.decision?.answerTierGranted === true))
  const bad = launch(t, r.directory, r.home, ['card', 'answer', r.run.goal, String(card.id), 'wrong'])
  assert.equal(await bad.exit, 4, bad.output().stderr)
  assert.match(bad.output().stderr, /refused/)
  const context = 'First line.\nSecond \x1b[31mline\x1b[0m.\n'
  const contextFile = join(r.directory, 'context.txt'); await writeFile(contextFile, context)
  const answer = launch(t, r.directory, r.home, ['card', 'answer', r.run.goal, String(card.id), 'shipped', '--context-file', contextFile, '--json'])
  assert.equal(await answer.exit, 0, answer.output().stderr)
  await watch.until(lines => lines.some(one => one.type === 'waiting.cleared' && one.id === item.id))
  watch.child.kill('SIGINT'); assert.equal(await watch.exit, 130)
  const repeat = launch(t, r.directory, r.home, ['card', 'answer', r.run.goal, String(card.id), 'shipped'])
  assert.equal(await repeat.exit, 4, repeat.output().stderr)
  assert.match(repeat.output().stderr, /alreadyAnswered/)
  const written = (await r.h.host.call('goal/read', { goal: r.run.goal })).board.intents.find(one => one.id === card.id)!
  assert.equal(written.handoff, context.trim())
  await new Promise<void>((resolve, reject) => {
    let detach = () => {}
    const timer = setTimeout(() => { detach(); reject(new Error('The answered person run did not settle')) }, LOADED_MACHINE_MS)
    const check = async () => {
      if ((await r.h.host.call('flow/execution', { run: r.run.id })).state === 'settled') { clearTimeout(timer); detach(); resolve() }
    }
    detach = r.h.host.addBroadcaster(message => { if (message.method === 'flow/execution-changed') void check() })
    void check()
  })
  const shown = launch(t, r.directory, r.home, ['card', 'show', r.run.goal, String(card.id), '--json'])
  assert.equal(await shown.exit, 0, shown.output().stderr)
  assert.deepEqual(shown.lines()[0], { ...written, result: null,
    decision: { outcomes: ['shipped'], open: false, reviewInApp: false, pullRequests: [] } })
  const abandoned = launch(t, r.directory, r.home, ['card', 'abandon', 'finish', String(card.id), '--reason', 'Ended', '--yes'])
  assert.equal(await abandoned.exit, 4, abandoned.output().stderr)
  assert.match(abandoned.output().stderr, /alreadyAnswered/)
  assert.doesNotMatch(abandoned.output().stderr, /Possible next roles|Abandoning/)
  const handoff = launch(t, r.directory, r.home, ['card', 'handoff', r.run.goal, String(card.id)])
  assert.equal(await handoff.exit, 0, handoff.output().stderr)
  assert.equal(handoff.output().stdout, 'First line.\nSecond line.\n')
  const human = launch(t, r.directory, r.home, ['card', 'show', r.run.goal, String(card.id)])
  assert.equal(await human.exit, 0, human.output().stderr)
  assert.match(human.output().stdout, /ship.*done/); assert.match(human.output().stdout, /shipped/)
  const channel = await r.h.host.call('team/state', { room: r.run.goal })
  assert.ok(JSON.stringify(channel).includes('command line'), 'channel attributes the person answer to command line')
  const source = 'version: 2\nname: Answer advances\nroles:\n  decide: { kind: person, outcomes: [approved] }\n  ship: { kind: person, outcomes: [shipped] }\nseed: { role: decide, title: Decide, detail: Revision c1c1c1c is already on main. }\nrules:\n  - { id: ship, on: decide, when: { every: [approved] }, then: { role: ship, title: Ship } }\n'
  const preview = await r.h.host.call('flow/preview', { root: r.repo.dir, source })
  assert.ok(preview.token)
  const nextRun = await r.h.host.call('flow/start-goal', { root: r.repo.dir, source, token: preview.token!, sentence: 'Advance proof' })
  const first = (await r.h.host.call('goal/read', { goal: nextRun.goal })).board.intents[0]!
  // What the step asks is read before it is answered (#2932): a title and its outcomes do not say what stays where.
  const asked = launch(t, r.directory, r.home, ['card', 'show', nextRun.goal, String(first.id)])
  assert.equal(await asked.exit, 0, asked.output().stderr)
  assert.match(asked.output().stdout, /^step {2}Revision c1c1c1c is already on main\.$/m)
  const queue = launch(t, r.directory, r.home, ['waiting', '--json'])
  assert.equal(await queue.exit, 0, queue.output().stderr)
  assert.equal(queue.lines()[0].waiting.find((one: any) => one.team === nextRun.goal && one.card === first.id)?.decision?.detail, 'Revision c1c1c1c is already on main.')
  const stdin = launch(t, r.directory, r.home, ['card', 'answer', nextRun.goal, String(first.id), 'approved', '--context-file', '-'], undefined, undefined, REAL_HOST_TEST_MS, true)
  stdin.child.stdin!.end('Context from stdin.\n')
  assert.equal(await stdin.exit, 0, stdin.output().stderr)
  await new Promise<void>((resolve, reject) => {
    let detach = () => {}
    const timer = setTimeout(() => { detach(); reject(new Error('The next person round did not open')) }, LOADED_MACHINE_MS)
    const check = async () => {
      if ((await r.h.host.call('goal/read', { goal: nextRun.goal })).board.intents.some(one => one.role === 'ship')) { clearTimeout(timer); detach(); resolve() }
    }
    detach = r.h.host.addBroadcaster(() => { void check() })
    void check()
  })
  const advanced = await r.h.host.call('goal/read', { goal: nextRun.goal })
  assert.ok(advanced.board.intents.some(one => one.role === 'ship'))
  assert.equal(advanced.board.intents.find(one => one.id === first.id)!.handoff, 'Context from stdin.')

})


test('card abandon warns about continuation and run stop interrupts the writer without a reviewer', { timeout: REAL_HOST_TEST_MS }, async t => {
  const d = await flowRig.desk(t)
  const { HoldFake } = await import(new URL('../../../server/dist/test/fixtures/hold-runtime.js', import.meta.url).href) as typeof import('../../server/test/fixtures/hold-runtime.js')
  const holding = new HoldFake('held'); d.host.register(holding); await holding.start()
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const source = `version: 2
name: Stop proof
roles:
  writer: { kind: agent, uses: researcher, seats: [held] }
  reviewer: { kind: person, outcomes: [approved] }
seed: { role: writer, title: Write }
rules:
  - { id: conditional-review, on: writer, when: { every: [gathered] }, then: { role: reviewer, title: Review } }
  - { id: review, on: writer, then: { role: reviewer, title: Review } }
`
  const run = await flowRig.start(d, source, {})
  const [card] = await flowRig.claimed(d, run.goal, 'writer', 1)
  const prior = process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']; process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = '1'
  t.after(() => { if (prior === undefined) delete process.env['HARNESSDESK_CLIENTS_MAY_ANSWER']; else process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] = prior })
  const agentAnswer = launch(t, directory, d.stateDir, ['card', 'answer', run.goal, String(card!.id), 'done'])
  assert.equal(await agentAnswer.exit, 4, agentAnswer.output().stderr)
  assert.match(agentAnswer.output().stderr, /refused/)
  const noConsent = launch(t, directory, d.stateDir, ['run', 'stop', run.id, '--reason', 'Stop proof'])
  assert.equal(await noConsent.exit, 2, noConsent.output().stderr)
  const stopped = launch(t, directory, d.stateDir, ['run', 'stop', run.id, '--reason', 'Stop proof', '--yes', '--json'])
  assert.equal(await stopped.exit, 0, stopped.output().stderr)
  assert.equal(stopped.lines()[0].state, 'stopped')
  assert.deepEqual([stopped.lines()[0].end.by, stopped.lines()[0].end.via.via], ['person', 'cli'])
  // In words, who stopped it is said with it, here and by a wait on a Run that was stopped (#2902).
  const told = launch(t, directory, d.stateDir, ['run', 'stop', run.id, '--reason', 'Again', '--yes'])
  assert.equal(await told.exit, 0, told.output().stderr)
  assert.equal(told.output().stdout.trim(), `${run.id}  stopped  By you · From the command line  Stop proof`)
  assert.equal((await flowRig.execution(d, run.id)).state, 'stopped')
  assert.ok((await flowRig.board(d, run.goal)).every(one => one.role !== 'reviewer'))
  const second = await flowRig.start(d, source, {})
  const [secondCard] = await flowRig.claimed(d, second.goal, 'writer', 1)
  const refuse = launch(t, directory, d.stateDir, ['card', 'abandon', second.goal, String(secondCard!.id), '--reason', 'Replan'])
  assert.equal(await refuse.exit, 2, refuse.output().stderr)
  assert.match(refuse.output().stderr, /requires --yes/)
  assert.doesNotMatch(refuse.output().stderr, /rule after the role/)
  const abandoned = launch(t, directory, d.stateDir, ['card', 'abandon', second.goal, String(secondCard!.id), '--reason', 'Replan', '--yes', '--json'])
  assert.equal(await abandoned.exit, 0, abandoned.output().stderr)
  assert.deepEqual(abandoned.lines()[0], { role: 'writer', nextRole: 'reviewer' })
  assert.match(abandoned.output().stderr, /rule after the role/)
  assert.match(abandoned.output().stderr, /reviewer/)
  assert.match(abandoned.output().stderr, /if its conditions match/)
  assert.ok((await flowRig.board(d, second.goal)).some(one => one.role === 'reviewer'))
})


test('run show human output is the shared timeline, with attendance and overrides, and JSON stays the execution', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const human = launch(t, r.directory, r.home, ['run', 'show', r.run.id, '--trace-wire'])
  assert.equal(await human.exit, 0, human.output().stderr)
  const view = await r.h.host.call('goal/read', { goal: r.run.goal }) as GoalView
  const card = view.board.intents[0]!
  assert.equal(human.output().stdout, [
    `${r.run.id}  CLI proof  running  attended  revision ${r.run.revision}`,
    'Start',
    'Round 1 · ship  0 of 1 answered',
    `#${card.id} · ${card.title}  Needs you`,
    '',
  ].join('\n'))
  const sent = human.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send')
  assert.deepEqual(sent.map(e => e.message.method), ['client/hello', 'client/subscribe', 'flow/execution', 'evidence/board', 'finding/list', 'finding/run'])
  assert.deepEqual(sent[1].message.params, { topics: ['cards', 'teams'], scope: { run: r.run.id } })
  await r.complete()
  const ended = launch(t, r.directory, r.home, ['run', 'show', r.run.id])
  assert.equal(await ended.exit, 0, ended.output().stderr)
  assert.match(ended.output().stdout, /Settled  Nothing waits\./)
  const json = launch(t, r.directory, r.home, ['run', 'show', r.run.id, '--json', '--trace-wire'])
  assert.equal(await json.exit, 0, json.output().stderr)
  assert.deepEqual(json.lines()[0], await r.h.host.call('flow/execution', { run: r.run.id }))
  const jsonSent = json.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send')
  assert.deepEqual(jsonSent.map(e => e.message.method), ['client/hello', 'flow/execution', 'finding/run'])
})


test('status and run show replay the window stream, including check evidence, paged findings and publication words', async t => {
  const { readFile } = await import('node:fs/promises')
  const replay = JSON.parse(await readFile(new URL('../../../../e2e/fixtures/client-views-stream.json', import.meta.url), 'utf8')) as {
    stream: import('@harnessdesk/protocol').WireNotification[]
    execution: FlowExecution
    evidence: import('@harnessdesk/protocol').BoardEvidence
    findings: import('@harnessdesk/protocol').FindingView[]
    findingRun: import('@harnessdesk/protocol').FindingRunView
    expectedRows: string[]
  }
  const goalChanged = replay.stream.find(notification => notification.method === 'goal/changed')
  assert.ok(goalChanged)
  const goal: HostResult<'goal/read'> = goalChanged.params.view
  assert.ok(replay.execution.operations.some(operation => operation.kind === 'seat' && operation.seat === 'writer-seat'))
  const loadout: HostResult<'session/loadout'> = {
    session: sessionId('alpha'), runtime: runtimeId('demo'), seat: 'writer-seat',
    epochs: [{
      version: 1, session: sessionId('alpha'), runtime: runtimeId('demo'), seat: 'writer-seat',
      epoch: 0, observedAt: 400, build: 'demo', approximate: true, source: 'scripted',
      skills: { reported: true, items: [{ name: 'demo-skill', group: null, origin: 'agent', pathLabel: null, digest: null, tokens: 1200, count: null, enabled: true }], more: 0 },
      mcp: { reported: true, items: [], more: 0 },
      memory: { reported: false, reason: 'The agent does not report memory.' },
      agents: { reported: true, items: [], more: 0 },
    }],
  }
  const attachments: HostResult<'attachment/seat'> = {
    version: 1, seat: 'writer-seat', agentDigest: 'demo-digest', runtime: 'demo', build: 'demo',
    epoch: 0, observedAt: 400, skillsMode: 'allowlist', mcpMode: 'runtime-defaults', declarations: [], restored: false,
    results: [{ identity: { kind: 'skill', name: 'pending-skill', digest: 'pending-digest', source: 'agent', pathLabel: 'skills/pending-skill' }, status: 'not-loaded', reason: 'Review this content before loading it.' }],
  }
  const directory = await mkdtemp('/tmp/hd-door-'); await chmod(directory, 0o700)
  const home = await realpath(directory)
  const socket = join(directory, `${createHash('sha256').update(home).digest('hex').slice(0, 16)}.sock`)
  const server = createServer(), sockets = new WebSocketServer({ noServer: true })
  let stopped = false, byAssistant = false
  let omittedMethod: string | undefined
  const unexpectedMethods: string[] = []
  const currentRun = () => stopped ? { ...replay.execution, state: 'stopped', currentEndedAt: 500,
    end: { kind: 'stopped', by: 'person', ...(byAssistant ? { via: { via: 'mcp', client: 'Example assistant@2.1.0' } } : {}) }, reason: 'Pause the demo.' } : replay.execution
  server.on('upgrade', (req, socket, head) => sockets.handleUpgrade(req, socket, head, ws => {
    ws.on('message', raw => {
      const request = JSON.parse(raw.toString())
      const results: Record<string, unknown> = {
        'client/hello': { protocolVersion: 1, hostVersion: 'demo', desk: { home, pid: process.pid, startedAt: 1 }, tiers: ['read'], methods: Object.keys(CLIENT_METHODS), runtimes: [] },
        'client/subscribe': { baseline: replay.stream.length },
        'flow/execution': currentRun(), 'evidence/board': replay.evidence,
        'finding/list': { rows: request.params.cursor ? replay.findings.slice(1) : replay.findings.slice(0, 1), next: request.params.cursor ? null : 'second-page' },
        'finding/run': replay.findingRun, 'insight/goal': null,
        'goal/list': [goal], 'goal/read': goal, 'session/loadout': loadout, 'attachment/seat': attachments,
      }
      if (omittedMethod) delete results[omittedMethod]
      if (!Object.hasOwn(results, request.method)) {
        unexpectedMethods.push(request.method)
        ws.send(JSON.stringify({ id: request.id, ok: false, error: { code: 'methodFailed', message: `Unexpected stub method: ${request.method}` } }))
        return
      }
      ws.send(JSON.stringify({ id: request.id, ok: true, result: results[request.method] }))
      if (request.method === 'client/subscribe') for (const notification of replay.stream) ws.send(JSON.stringify(notification))
    })
  }))
  await new Promise<void>(resolve => server.listen(socket, resolve)); await chmod(socket, 0o600)
  await writeFile(socket.replace('.sock', '.json'), JSON.stringify({ home, pid: process.pid, startedAt: 1, hostVersion: 'demo', protocolVersion: 1 }), { mode: 0o600 })
  t.after(async () => { for (const ws of sockets.clients) ws.terminate(); await new Promise<void>(resolve => sockets.close(() => server.close(() => resolve()))); await rm(directory, { recursive: true, force: true }) })
  const show = launch(t, directory, home, ['run', 'show', 'demo-run', '--seats', '--trace-wire'])
  assert.equal(await show.exit, 0, show.output().stderr)
  assert.equal(show.output().stdout, [
    'demo-run  Scripted demo  running  unattended  revision demo-revision  continues previous-run  This desk only',
    ...replay.expectedRows, 'writer  override  demo',
    'writer  Seat writer-seat  Writer', 'skills  1 reported · ~1.2K tokens', 'mcp  0 reported',
    'memory  not reported — The agent does not report memory.', 'agents  0 reported',
    '0 loaded · 1 not loaded', '  pending-skill  Review this content before loading it.', '',
  ].join('\n'))
  const sends = show.output().stderr.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.direction === 'send')
  assert.deepEqual(sends.filter(e => e.message.method === 'finding/list').map(e => e.message.params), [
    { goal: 'demo-team', filter: 'all' }, { goal: 'demo-team', filter: 'all', cursor: 'second-page' },
  ])
  assert.deepEqual(sends.filter(e => ['goal/read', 'session/loadout', 'attachment/seat'].includes(e.message.method)).map(e => ({ method: e.message.method, params: e.message.params })), [
    { method: 'goal/read', params: { goal: 'demo-team' } },
    { method: 'session/loadout', params: { runtime: 'demo', session: 'alpha' } },
    { method: 'attachment/seat', params: { seat: 'writer-seat' } },
  ])
  const status = launch(t, directory, home, ['status', '--team', 'demo-team', '--json'])
  assert.equal(await status.exit, 0, status.output().stderr)
  const overview = status.lines()[0].overviews[0].overview
  assert.partialDeepStrictEqual(overview.seats, [{ seat: 'writer-seat', name: 'Writer', done: true, state: 'idle' }])
  assert.partialDeepStrictEqual(overview.needsYou, [{ kind: 'card', card: 4, summary: 'Choose the next step' }])
  assert.partialDeepStrictEqual(overview.run, { run: 'demo-run', state: 'running', round: 4, role: 'person' })
  stopped = true
  const ended = launch(t, directory, home, ['run', 'show', 'demo-run'])
  assert.equal(await ended.exit, 0, ended.output().stderr)
  assert.ok(ended.output().stdout.includes('Stopped by you  This desk only  Pause the demo.'))
  byAssistant = true
  const other = launch(t, directory, home, ['run', 'show', 'demo-run'])
  assert.equal(await other.exit, 0, other.output().stderr)
  assert.ok(other.output().stdout.includes('Stopped by an assistant  Example assistant  This desk only  Pause the demo.'), other.output().stdout)
  const waited = launch(t, directory, home, ['run', 'wait', 'demo-run'])
  assert.equal(await waited.exit, 7, waited.output().stderr)
  assert.equal(waited.output().stdout.trim(), 'demo-run  stopped  By an assistant · Example assistant  Pause the demo.')
  byAssistant = false
  assert.deepEqual(unexpectedMethods, [])
  omittedMethod = 'session/loadout'
  const unknown = launch(t, directory, home, ['run', 'show', 'demo-run', '--seats'])
  assert.equal(await unknown.exit, 1)
  assert.match(unknown.output().stderr, /methodFailed: Unexpected stub method: session\/loadout/)
  assert.deepEqual(unexpectedMethods, ['session/loadout'])
})

test('built CLI starts, reads and continues single turns without a window', { timeout: REAL_HOST_TEST_MS }, async t => {
  const { HoldFake } = await import(new URL('../../../server/dist/test/fixtures/hold-runtime.js', import.meta.url).href) as typeof import('../../server/test/fixtures/hold-runtime.js')
  const directory = await mkdtemp('/tmp/hd-brief-')
  await chmod(directory, 0o700)
  const home = join(directory, 'home')
  await mkdir(home)
  const agent = new HoldFake()
  const h = await start({ catalogRefreshMs: 0 }, home, agent)
  const door = await openClientDoor({ host: h.host, logger: silent, home, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await stop(h); await rm(directory, { recursive: true, force: true, maxRetries: 5 }) })
  const run = async (code: number, ...args: string[]) => {
    const child = launch(t, directory, home, [...args, '--json'], directory)
    assert.equal(await child.exit, code, child.output().stderr)
    assert.equal(child.lines().length, 1)
    return child.lines()[0]
  }
  const startArgs = ['run', 'start', '--brief', 'input.md', '--yes']
  await writeFile(join(directory, 'input.md'), 'Check this\nDetails')
  const first = await run(0, ...startArgs)
  assert.ok(first.run)
  assert.equal(first.sessionId, agent.held[0]!.id)
  const active = await run(0, 'runs')
  assert.ok(active.runs.some((entry: { id: string; kind: string }) => entry.id === first.run && entry.kind === 'brief'))
  assert.equal((await run(8, 'run', 'wait', first.run, '--timeout', '0')).outcome, 'timedOut')
  agent.held[0]!.answer('Done?')
  assert.equal((await run(0, 'run', 'show', first.run)).lastMessage, 'Done?')
  assert.equal((await run(0, 'run', 'wait', first.run)).outcome, 'finished')
  agent.onSend = session => session.answer('Answered')
  const second = await run(0, ...startArgs, '--continue', first.run, '--out', 'answer.json', '--wait')
  assert.equal(second.sessionId, first.sessionId)
  assert.equal(second.lastMessage, 'Answered')
  assert.deepEqual(second.findings, [])
  assert.deepEqual((await run(0, 'run', 'show', first.run)).findings, [])
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'answer.json'), 'utf8')), second)
  agent.onSend = null
  const third = await run(0, ...startArgs, '--continue', second.run)
  assert.equal((await run(0, 'run', 'stop', first.run, '--reason', 'Old turn', '--yes')).outcome, 'finished')
  assert.ok(agent.held[0]!.busy, 'stopping an old brief leaves the later turn running')
  assert.equal((await run(0, 'run', 'stop', third.run, '--reason', 'Enough', '--yes')).outcome, 'stopped')
  assert.equal((await run(7, 'run', 'wait', third.run)).outcome, 'stopped')
  const ended = (await run(0, 'runs', '--all')).runs
  assert.ok(ended.some((entry: { id: string; state: string }) => entry.id === third.run && entry.state === 'stopped'))
  for (const [outcome, code] of [['blocked', 5], ['asked', 5], ['failed', 7], ['stopped', 7], ['timedOut', 8]] as const) {
    agent.onSend = session => {
      if (outcome === 'blocked') void session.askApproval(approvalId('permission'))
      if (outcome === 'asked') void session.askQuestion(approvalId('question'), 'Choose', [])
      if (outcome === 'failed') session.fail('Problem')
      if (outcome === 'stopped') void session.interrupt()
    }
    const result = await run(code, ...startArgs, '--wait', '--timeout', outcome === 'timedOut' ? '0' : '3')
    assert.equal(result.outcome, outcome)
  }
})

test('a Flow surfaces its tool approval, final report and person-required checkout wait', { timeout: REAL_HOST_TEST_MS }, async t => {
  const d = await flowRig.desk(t)
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const source = `version: 2
name: Investigate demo files
inputs: { question: { label: Question } }
roles:
  research: { kind: agent, uses: [researcher], grant: edit }
  close: { kind: person, outcomes: [closed] }
seed: { role: research, title: "{{question}}" }
rules:
  - { id: to-close, on: research, when: { every: [gathered], evidence: [{ diff: true }] }, then: { role: close, title: Read the answer } }
`
  const path = join(directory, 'source.yml')
  await writeFile(path, source)
  const catalogueDir = join(d.root, '.harnessdesk', 'flows')
  await mkdir(catalogueDir, { recursive: true })
  await writeFile(join(catalogueDir, 'demo.yml'), source)
  await flowRig.git(d.root, 'add', '.harnessdesk/flows/demo.yml')
  await flowRig.git(d.root, 'commit', '-qm', 'Save demo flow')
  const catalogue = launch(t, directory, d.stateDir, ['flows', '--project', d.root, '--json'])
  assert.equal(await catalogue.exit, 0, catalogue.output().stderr)
  const demo = catalogue.lines()[0].flows.find((entry: { id: string }) => entry.id === 'demo')
  assert.deepEqual(demo.inputs, [{ id: 'question', label: 'Question' }])
  assert.deepEqual(demo.roles, [{ id: 'research', kind: 'agent' }, { id: 'close', kind: 'person' }])
  const preview = launch(t, directory, d.stateDir, ['flow', 'preview', path, '--project', d.root, '--input=question=Read the demo', '--seat', 'research=fake=missing-model'])
  assert.equal(await preview.exit, 4, preview.output().stderr)
  assert.match(preview.output().stdout, /Available models: fake-1, fake-2/)
  const invalidInput = launch(t, directory, d.stateDir, ['flow', 'preview', path, '--project', d.root, '--input=queston=Demo'])
  assert.equal(await invalidInput.exit, 2, invalidInput.output().stderr)
  assert.match(invalidInput.output().stderr, /declares: question/)
  assert.doesNotMatch(invalidInput.output().stderr, /<desks|card handoff/)
  // A tracked file: one git does not track, there from the start, no longer holds a run back.
  await writeFile(join(catalogueDir, 'demo.yml'), `${source}# An existing local change.\n`)
  const run = await flowRig.start(d, source, { question: 'Read the demo' })
  const [card] = await flowRig.claimed(d, run.goal, 'research', 1)
  const scope = flowRig.scopeOf(card!)
  const runtime = d.runtimes.find(one => one.info.id === scope.runtime)!
  const session = runtime.sessions.get(scope.sessionId)!
  const launched = (...argv: string[]) => launch(t, directory, d.stateDir, [...argv, '--json'])
  const approval = session.askApproval(approvalId('research-approval'))
  const needsApproval = launched('run', 'wait', run.id, '--timeout', '5')
  assert.equal(await needsApproval.exit, 5, needsApproval.output().stderr)
  assert.equal(needsApproval.lines()[0].reason, 'waiting for tool approval')
  await d.host.call('approval/respond', { runtime: runtime.info.id, sessionId: session.id, approvalId: approvalId('research-approval'), decision: { type: 'option', optionId: 'opt-0' } })
  await approval
  // The board tool saves the outcome during the turn. The agent's final
  // answer only arrives after the tool returns.
  assert.ok(session.busy)
  const note = 'The demo file is intact.'
  const completion = await d.host.teamPlane.complete(card!.id, { outcome: 'gathered', note }, scope)
  assert.doesNotMatch(completion, /^Refused/, completion)
  const shortTeam = run.goal.slice(5, 13)
  const pendingReport = launched('card', 'show', shortTeam, String(card!.id))
  assert.equal(await pendingReport.exit, 0, pendingReport.output().stderr)
  assert.equal(pendingReport.lines()[0].state, 'done')
  assert.equal(pendingReport.lines()[0].result, note)
  const pendingHandoff = launch(t, directory, d.stateDir, ['card', 'handoff', shortTeam, String(card!.id)])
  assert.equal(await pendingHandoff.exit, 0, pendingHandoff.output().stderr)
  assert.equal(pendingHandoff.output().stdout, `${note}\n`)

  session.answer('The investigation is complete.\nThe demo file is \x1b[31mintact\x1b[0m.')
  await flowRig.whenChanged(d, () => d.host.flowsPlane.executionOf(run.id)?.reason?.includes('changes that are not committed') ? true : null, 'the checkout wait')
  const waits = launched('waiting')
  assert.equal(await waits.exit, 0, waits.output().stderr)
  const wait = waits.lines()[0].waiting.find((item: { run?: string }) => item.run === run.id)
  assert.equal(wait.team, run.goal)
  const recovery = `If the Run stays waiting, use harnessdesk run stop ${run.id} --reason "Retry checkout", then start it again with harnessdesk flow start.`
  assert.ok(wait.summary.endsWith(recovery), wait.summary)
  const waitingText = launch(t, directory, d.stateDir, ['waiting'])
  assert.equal(await waitingText.exit, 0, waitingText.output().stderr)
  assert.ok(waitingText.output().stdout.includes(`  run  ${shortTeam}  ${card!.id}  ${wait.summary}`), waitingText.output().stdout)
  const status = launch(t, directory, d.stateDir, ['status'])
  assert.equal(await status.exit, 0, status.output().stderr)
  assert.match(status.output().stdout, /needs-you.*changes that are not committed.*Commit or discard/)
  assert.ok(status.output().stdout.includes(recovery), status.output().stdout)
  const statusJson = launched('status')
  assert.equal(await statusJson.exit, 0, statusJson.output().stderr)
  assert.equal(statusJson.lines()[0].overviews[0].overview.run.checkoutAttention.card, card!.id)
  assert.equal(statusJson.lines()[0].overviews[0].overview.run.checkoutAttention.summary, wait.summary)
  const waited = launched('run', 'wait', run.id, '--timeout', '5')
  assert.equal(await waited.exit, 5, waited.output().stderr)
  assert.equal(waited.lines()[0].reason, wait.summary)
  const shown = launched('card', 'show', run.goal.slice(5, 13), String(card!.id))
  assert.equal(await shown.exit, 0, shown.output().stderr)
  assert.equal(shown.lines()[0].result, 'The investigation is complete.\nThe demo file is intact.')
  const handoff = launch(t, directory, d.stateDir, ['card', 'handoff', run.goal, String(card!.id)])
  assert.equal(await handoff.exit, 0, handoff.output().stderr)
  assert.equal(handoff.output().stdout, 'The investigation is complete.\nThe demo file is intact.\n')
})


test('review-pr reports a PR evidence wait across CLI reads and resumes on observed PR evidence', { timeout: REAL_HOST_TEST_MS }, async t => {
  // The check runner has its own integration tests. Supply its completed result here
  // so this test can exercise PR observation on hosts that cannot inspect process groups.
  const { EvidencePlane } = await import(new URL('../../../server/dist/src/evidence/plane.js', import.meta.url).href) as typeof import('../../server/src/evidence/plane.js')
  const gate = t.mock.method(EvidencePlane.prototype, 'runFlowCheck', async () => ({
    result: { exit: 0, timedOut: false, tail: '' }, evidence: null, problem: null,
  }))
  const evidenceTime = Date.now()
  const d = await flowRig.desk(t, undefined, { evidenceNow: () => evidenceTime })
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const invoke = (...args: string[]) => launch(t, directory, d.stateDir, args)
  const previewArgs = ['flow', 'preview', 'review-pr', '--project', d.root, '--input', 'task=Fix the quantity guard', '--json']
  const noRemote = invoke(...previewArgs)
  assert.equal(await noRemote.exit, 0, noRemote.output().stderr)
  assert.match(noRemote.lines()[0].problems.map((problem: { text: string }) => problem.text).join('\n'),
    /referee step requires an open pull request.*no GitHub remote/)
  const source = await flowRig.shipped(d, 'review-pr')
  const run = await flowRig.start(d, source, flowRig.TASK)
  const [fixer] = await flowRig.claimed(d, run.goal, 'fixer', 1)
  const reviewed = await flowRig.write(d, fixer!, 'fixed')
  for (const card of await flowRig.claimed(d, run.goal, 'reviewer', 2)) await flowRig.review(d, card, 'approve')
  const read = () => d.host.flowsPlane.executionOf(run.id)
  await flowRig.whenChanged(d, () => {
    const current = read()
    assert.equal(current?.state, 'running', current?.reason ?? 'Run is unavailable')
    return current?.rounds.at(-1)?.state === 'waiting-evidence' ? true : null
  }, 'the pull request wait')
  assert.equal(gate.mock.callCount(), 1)
  assert.match(read()?.reason ?? '', /work.*no GitHub remote.*cannot reach/)
  await flowRig.git(d.root, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
  const expected = /Push work and open a pull request for it.*desk sees it open/
  const retry = invoke('run', 'wait', run.id)
  assert.equal(await retry.exit, 5, retry.output().stderr)
  assert.match(retry.output().stdout, expected)
  assert.match(read()?.reason ?? '', expected)
  for (const args of [
    ['waiting'], ['status'], ['runs'], ['run', 'show', run.id], ['run', 'wait', run.id, '--timeout', '3'],
  ]) {
    const child = invoke(...args)
    assert.equal(await child.exit, args[1] === 'wait' ? 5 : 0, child.output().stderr)
    assert.match(child.output().stdout, expected)
    if (args[0] === 'status') assert.match(child.output().stdout, /needs-you.*Push work/)
  }
  const status = invoke('status', '--json')
  assert.equal(await status.exit, 0, status.output().stderr)
  assert.equal(status.lines()[0].teams[0].activity, 'needs-you')
  assert.equal(status.lines()[0].overviews[0].overview.run.needsYou, true)
  d.forge.open.add('work')
  const advanced = invoke('run', 'wait', run.id, '--timeout', '5')
  assert.equal(await advanced.exit, 5, advanced.output().stderr)
  assert.match(advanced.output().stdout, /waiting for a person card/)
  const referee = (await flowRig.board(d, run.goal)).find(card => card.role === 'referee')!
  assert.ok(referee)
  for (const args of [['card', 'show', run.goal, String(referee.id)], ['waiting']]) {
    const shown = invoke(...args)
    assert.equal(await shown.exit, 0, shown.output().stderr)
    const stdout = shown.output().stdout
    assert.match(stdout, /merged \| dropped/)
    assert.match(stdout, /#41.*https:\/\/github\.com\/acme\/widgets\/pull\/41/)
    assert.ok(stdout.includes(reviewed), stdout)
    assert.ok(stdout.includes(`harnessdesk card answer ${run.goal} ${referee.id} <outcome>`), stdout)
    assert.match(stdout, /Let command-line clients answer for me/)
  }
  await flowRig.person(d, run.goal, 'referee', 'merged')
  await flowRig.settled(d, run.id)
})

for (const changed of [false, true]) test(`the CLI shows and checks accepted for a comparison (${changed ? 'change' : 'answer'})`, { timeout: REAL_HOST_TEST_MS }, async t => {
  const d = await flowRig.desk(t)
  await d.host.call('app/state/set', { patch: { clientsMayAnswer: true } })
  const directory = await mkdtemp('/tmp/hd-door-')
  const door = await openClientDoor({ host: d.host, logger: silent, home: d.stateDir, directory, hostVersion: '9.9.9' })
  assert.ok(door)
  t.after(async () => { await door.close(); await rm(directory, { recursive: true, force: true }) })
  const run = await flowRig.start(d, await flowRig.comparison(d, 2, false), flowRig.TASK)
  const [attempt, other] = await flowRig.claimed(d, run.goal, 'competitor', 2)
  await flowRig.write(d, other!, 'Another attempt')
  const cwd = flowRig.cwdOf(d, attempt!)
  const at = changed ? await flowRig.write(d, attempt!, 'Changed attempt') : await flowRig.git(cwd, 'rev-parse', 'HEAD')
  if (!changed) assert.doesNotMatch(await d.host.teamPlane.complete(attempt!.id, { handoff: 'Retry once.' }, flowRig.scopeOf(attempt!)), /^Refused/)
  const [judge] = await flowRig.claimed(d, run.goal, 'judge', 1)
  const scope = flowRig.scopeOf(judge!)
  const pick = await flowRig.whenChanged(d, async () =>
    (await d.host.teamPlane.reviewCandidates(judge!.id, scope)).find(one => one.card === attempt!.id) ?? null, 'the chosen attempt to become reviewable')
  assert.equal(pick.at, at)
  await d.host.teamPlane.recordReview({ intent: judge!.id, candidate: pick.id, verdict: 'picked' }, scope)
  assert.doesNotMatch(await d.host.teamPlane.complete(judge!.id, { outcome: 'picked' }, scope), /^Refused/)
  const card = await flowRig.whenChanged(d, async () => (await flowRig.board(d, run.goal)).find(one => one.role === 'referee') ?? null, 'the referee')
  const number = String(card.id)
  for (const args of [['card', 'show', run.goal, number], ['waiting']]) {
    const shown = launch(t, directory, d.stateDir, args)
    assert.equal(await shown.exit, 0, shown.output().stderr)
    assert.match(shown.output().stdout, changed ? /outcomes\s+merged/ : /outcomes\s+accepted/)
    assert.match(shown.output().stdout, new RegExp(`attempt #${attempt!.id} \\(picked\\)\\s+${changed ? 'merged' : 'accepted'}`))
    assert.match(shown.output().stdout, new RegExp(`attempt #${other!.id}\\s+merged`))
    assert.match(shown.output().stdout, /Choose a different attempt in the app/)
    assert.ok(shown.output().stdout.includes(`card answer ${run.goal} ${number} <outcome>`))
  }
  const answer = launch(t, directory, d.stateDir, ['card', 'answer', run.goal, number, 'accepted'])
  assert.equal(await answer.exit, changed ? 4 : 0, answer.output().stderr)
  if (changed) assert.match(answer.output().stderr, /refused.*committed changes/)
  else assert.deepEqual((await flowRig.settled(d, run.id)).end, { kind: 'complete' })
})

test('a reader that stops early, as `| head` does, gets no stack trace, and the command its own exit code', async t => {
  const folder = await mkdtemp('/tmp/hd-unread-')
  t.after(() => rm(folder, { recursive: true, force: true }))
  for (const [args, expected] of [[['--help'], 0], [['plugin', 'check', folder], 1]] as const) {
    const child = launch(t, folder, folder, args)
    // Gone before the command has started, so its first write already finds nobody.
    child.child.stdout!.destroy()
    assert.equal(await child.exit, expected, args.join(' '))
    assert.doesNotMatch(child.output().stderr, /EPIPE|\n {4}at /, args.join(' '))
  }
})

test('a command that prints until it is stopped ends when nobody reads it any more', { timeout: REAL_HOST_TEST_MS }, async t => {
  const r = await rig(t)
  const children = [['watch', '--json', '--run', r.run.id], ['--json', 'watch', '--run', r.run.id]].map(args => launch(t, r.directory, r.home, args))
  await Promise.all(children.map(child => child.until(lines => lines.some(event => event.type === 'run.changed'))))
  for (const child of children) child.child.stdout!.destroy()
  await r.complete()
  for (const child of children) assert.deepEqual([await child.exit, child.output().stderr], [130, ''])
})

test('watch exits quietly when its output stream reports ENOTCONN', async t => {
  const folder = await mkdtemp('/tmp/hd-unread-')
  t.after(() => rm(folder, { recursive: true, force: true }))
  const preload = join(folder, 'disconnected-reader.mjs')
  // Raise the error as soon as watch can handle an interruption, before it needs a desk.
  await writeFile(preload, `
process.on('newListener', event => {
  if (event === 'SIGINT') queueMicrotask(() => {
    process.stdout.emit('error', Object.assign(new Error('write ENOTCONN'), { code: 'ENOTCONN' }))
  })
})
`)
  const child = launch(t, folder, folder, ['watch', '--json'], undefined, preload)
  assert.deepEqual([await child.exit, child.output().stderr], [130, ''])
})

test('the tools server ends when its client no longer reads, though its input stays open', async t => {
  const folder = await mkdtemp('/tmp/hd-unread-')
  t.after(() => rm(folder, { recursive: true, force: true }))
  const child = launch(t, folder, folder, ['mcp'], undefined, undefined, LOADED_MACHINE_MS, true)
  child.child.stdout!.destroy()
  child.child.stdin!.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
  assert.deepEqual([await child.exit, child.output().stderr], [0, ''])
})
