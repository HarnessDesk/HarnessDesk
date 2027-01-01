import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { sessionId, type AgentEvent, type AgentSession } from '@harnessdesk/protocol'
import { CodexRuntime } from '../src/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}
const until = async (condition: () => boolean | Promise<boolean>, message: string): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await condition()) {
    assert.ok(Date.now() < deadline, message)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const lines = async <T>(path: string): Promise<T[]> =>
  (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as T)

/** A Codex session's stop of its own turn alone, the one closing uses; the shared session interface does not expose it. */
const ownStop = (session: AgentSession) => session as unknown as { interruptTurn: () => Promise<void> }

const environment = (start: number) => ({
  HARNESSDESK_GOAL_ID: 'g1',
  HARNESSDESK_LANE_ID: `lane-${start}`,
  HARNESSDESK_PORT_START: String(start),
  HARNESSDESK_PORT_END: String(start + 19),
  HARNESSDESK_PORT_COUNT: '20',
  PORT: String(start),
})

/** One account: a Codex home of its own, and ledgers of the app-servers and tool helpers the scripted Codex starts for it. */
const account = async (
  t: TestContext,
  env: Readonly<Record<string, string>> = {},
  gates: readonly ('unload' | 'close' | 'delegate-list' | 'delegate-read' | 'interrupt' | 'start')[] = [],
  options: { readonly afreshMs?: number } = {},
) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-codex-shared-'))
  const helpers = join(dir, 'helpers.ndjson')
  const claims = join(dir, 'servers.ndjson')
  const opened = join(dir, 'threads.ndjson')
  const calls = join(dir, 'calls.ndjson')
  await Promise.all([helpers, claims, opened, calls].map((file) => writeFile(file, '')))
  // A gate holds a step of Codex's close open for as long as its file exists.
  const gateFile = (name: string) => join(dir, `${name}.gate`)
  await Promise.all(gates.map((name) => writeFile(gateFile(name), '')))
  const runtime = new CodexRuntime({
    binaryPath: FAKE, codexHome: dir, clientName: 'harnessdesk-test', ...options,
    env: { HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), HARNESSDESK_CODEX_GENERATION: '0', FAKE_CODEX_MODE: 'hold',
      FAKE_CODEX_MCP_CHILDREN: helpers, FAKE_CODEX_CLAIMS: claims, FAKE_CODEX_THREADS: opened,
      FAKE_CODEX_PROCESS_CALLS: calls,
      ...Object.fromEntries(gates.map((name) => [`FAKE_CODEX_${name.toUpperCase().replaceAll('-', '_')}_GATE`, gateFile(name)])), ...env },
  })
  t.after(async () => { await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  return {
    runtime, events, dir,
    servers: async () => (await readFile(claims, 'utf8')).trim().split('\n').filter(Boolean).map(Number),
    helpers: () => lines<{ threadId: string; pid: number; parent: number }>(helpers),
    opened: () => lines<{ method: string; threadId: string; pid: number; cwd: string | null; model: string | null; environment: Record<string, string> | null; plugins: Record<string, unknown> }>(opened),
    calls: () => lines<{ method: string; threadId?: string }>(calls),
    seat: async (name: string, options: { model?: string; environment?: Readonly<Record<string, string>> } = {}): Promise<AgentSession> => {
      const cwd = join(dir, name)
      await mkdir(cwd, { recursive: true })
      return runtime.createSession({ cwd, ...options })
    },
    turn: async (session: AgentSession) => {
      await session.send([{ type: 'text', text: 'Keep working' }])
      await until(() => events.some((event) => event.type === 'turn/started' && event.sessionId === session.id), 'the turn started')
    },
    ended: (session: AgentSession) =>
      events.some((event) => event.type === 'turn/completed' && event.sessionId === session.id),
    release: (name: 'unload' | 'close' | 'delegate-list' | 'delegate-read' | 'interrupt' | 'start') => rm(gateFile(name), { force: true }),
  }
}

test('seats on one account share its one process, and a second account has its own', async (t) => {
  const first = await account(t)
  for (let n = 0; n < 8; n++) await first.seat(`seat-${n}`)
  const servers = await first.servers()
  assert.equal(servers.length, 1, 'eight seats start one app-server')
  const helpers = await first.helpers()
  assert.equal(helpers.length, 8, 'each seat still has its own tool helpers')
  assert.deepEqual([...new Set(helpers.map((helper) => helper.parent))], servers, 'every helper hangs under that one process')

  const second = await account(t, { FAKE_CODEX_CLAIMS: join(first.dir, 'servers.ndjson') })
  await second.seat('seat-0')
  await second.seat('seat-1')
  const both = await first.servers()
  assert.equal(both.length, 2, 'two accounts start two app-servers however many seats each has')
  assert.equal(new Set(both).size, 2)
})

test('each seat’s folder, environment and model reach its own thread', async (t) => {
  const d = await account(t)
  const one = await d.seat('seat-one', { model: 'model-one', environment: environment(30000) })
  const two = await d.seat('seat-two', { model: 'model-two', environment: environment(30020) })
  const plain = await d.seat('seat-plain')
  await one.close()
  await two.close()
  await d.runtime.resumeSession(one.id, { cwd: join(d.dir, 'seat-one') })
  await d.runtime.resumeSession(two.id, { cwd: join(d.dir, 'seat-two') })
  await d.runtime.forkSession(one.id)

  const rows = await d.opened()
  assert.deepEqual([...new Set(rows.map((row) => row.pid))], await d.servers(), 'every thread was opened in the one process')
  const of = (id: string, method: string) => rows.find((row) => row.threadId === id && row.method === method)!
  assert.deepEqual(
    [of(one.id, 'thread/start'), of(two.id, 'thread/start'), of(plain.id, 'thread/start')].map((row) => [row.cwd, row.model, row.environment]),
    [
      [join(d.dir, 'seat-one'), 'model-one', environment(30000)],
      [join(d.dir, 'seat-two'), 'model-two', environment(30020)],
      [join(d.dir, 'seat-plain'), null, null],
    ],
  )
  assert.equal(of(one.id, 'thread/resume').cwd, join(d.dir, 'seat-one'))
  assert.deepEqual(of(one.id, 'thread/resume').environment, environment(30000), 'a resumed seat keeps its own environment')
  assert.deepEqual(of(two.id, 'thread/resume').environment, environment(30020))
  const forks = rows.filter((row) => row.method === 'thread/fork')
  assert.deepEqual(forks.map((row) => row.environment), [environment(30000)], 'a fork inherits its source’s environment, not another seat’s')
  assert.equal(d.runtime.session(one.id)?.settings()?.model, 'model-one')
  assert.equal(d.runtime.session(two.id)?.settings()?.model, 'model-two')
})

test('every thread opened here turns the vendor’s browser and computer-use plugins off for itself', async (t) => {
  const d = await account(t)
  const plain = await d.seat('seat-plain')
  const lane = await d.seat('seat-lane', { environment: environment(30040) })
  await plain.close()
  await lane.close()
  await d.runtime.resumeSession(plain.id, { cwd: join(d.dir, 'seat-plain') })
  await d.runtime.resumeSession(lane.id, { cwd: join(d.dir, 'seat-lane') })
  await d.runtime.forkSession(plain.id)

  // Spelled out rather than imported, so a change to the key shape the probe
  // proved (script/probe/vendor-plugins-off.mjs) fails here first.
  const off = Object.fromEntries(['browser', 'chrome', 'computer-use', 'unified-computer-use']
    .map((name) => [`plugins.${name}@openai-bundled.enabled`, false]))
  const rows = await d.opened()
  assert.deepEqual(rows.map((row) => row.method).sort(), ['thread/fork', 'thread/resume', 'thread/resume', 'thread/start', 'thread/start'])
  for (const row of rows) assert.deepEqual(row.plugins, off, `${row.method} of ${row.threadId} carries the overrides`)
  const resumed = rows.find((row) => row.method === 'thread/resume' && row.threadId === lane.id)!
  assert.deepEqual(resumed.environment, environment(30040), 'the overrides sit beside a lane’s environment, not instead of it')
  const written = (await d.calls()).filter((call) => call.method.startsWith('config/') && call.method !== 'config/read')
  assert.deepEqual(written, [], 'the agent home’s own configuration is never written')
})

test('stopping one seat leaves the other seats’ turns running', async (t) => {
  const d = await account(t)
  const stopped = await d.seat('stopped')
  const working = await d.seat('working')
  const other = await d.seat('other')
  await d.turn(working)
  await d.turn(other)
  await d.turn(stopped)
  const [pid] = await d.servers()
  const helpers = await d.helpers()

  await stopped.interrupt()
  await until(() => d.ended(stopped), 'the stopped seat’s turn ended')
  await stopped.close()

  assert.deepEqual(await d.servers(), [pid], 'one process before and after')
  assert.ok(running(pid!), 'the process the others work in is still there')
  assert.ok(!d.ended(working) && !d.ended(other), 'no other turn was touched')
  assert.equal(d.runtime.session(working.id), working)
  assert.equal(d.runtime.session(other.id), other)
  assert.equal(d.runtime.health().state, 'ready')
  assert.ok(!d.events.some((event) => event.type === 'session/detached'), 'no seat lost its handle')
  for (const helper of helpers.filter((one) => one.threadId !== stopped.id)) assert.ok(running(helper.pid), 'the others keep their helpers')

  await working.interrupt()
  await until(() => d.ended(working), 'the working seat can still be stopped by its own call')
  assert.ok(!d.ended(other), 'and stopping it does not stop the next one either')
})

test('closing a seat interrupts its turn before unsubscribing, leaving the other seat working', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const other = await d.seat('other')
  await d.turn(seat)
  await d.turn(other)
  await seat.close()
  await until(() => d.ended(seat), 'the closed seat must finish its interrupted turn')
  const calls = (await d.calls()).filter(call => call.threadId === seat.id).map(call => call.method)
  assert.ok(calls.indexOf('turn/interrupt') >= 0)
  assert.ok(calls.indexOf('turn/interrupt') < calls.indexOf('thread/unsubscribe'))
  const again = await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  await assert.rejects(() => again.interrupt(), /no turn is currently running/)
  assert.ok(!d.ended(other), 'the other seat keeps working')
})

test('completion in the turn/start reply chunk keeps the finished turn inactive', async (t) => {
  const d = await account(t, { FAKE_CODEX_COMPLETE_ON_START: '1', FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'Finish immediately' }])
  assert.ok(d.ended(seat))
  await assert.rejects(seat.interrupt(), /no turn is currently running/)
  await seat.close()
  assert.equal(d.runtime.session(seat.id), undefined)
  assert.equal(d.runtime.canStopForIdle(), true)
})

test('closing accepts a turn that ended before its completion notice arrives', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1', FAKE_CODEX_NO_ACTIVE_ON_INTERRUPT: '1' })
  const seat = await d.seat('seat')
  await d.turn(seat)
  await seat.close()
  assert.equal(d.runtime.session(seat.id), undefined)
  assert.equal(d.runtime.canStopForIdle(), true)
})

test('close after interrupt waits for completion without sending a second interrupt', { timeout: 5_000 }, async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' }, ['interrupt'])
  const seat = await d.seat('seat')
  await d.turn(seat)
  await seat.interrupt()
  let closed = false
  const closing = seat.close().then(() => { closed = true })
  // A later read is a transport barrier for close's synchronous start.
  await d.runtime.extensions.catalog()
  assert.equal(closed, false, 'close still hears the held completion')
  assert.equal((await d.calls()).filter(call => call.threadId === seat.id && call.method === 'turn/interrupt').length, 1)
  assert.ok(!(await d.calls()).some(call => call.threadId === seat.id && call.method === 'thread/unsubscribe'))
  await d.release('interrupt')
  await closing
  assert.ok(d.ended(seat))
  assert.equal(d.runtime.session(seat.id), undefined)
})

test('closing bounds an interrupt the server never answers', { timeout: 5_000 }, async (t) => {
  const d = await account(t, { FAKE_CODEX_HOLD_INTERRUPT: '1' })
  const seat = await d.seat('seat')
  await d.turn(seat)
  await assert.rejects(seat.close(), /turn\/interrupt timed out after 2000ms/)
  assert.equal(d.runtime.session(seat.id), seat, 'an unanswered stop keeps the live handle')
})

test('a failed close interruption retains the subscribed handle for a retry', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await d.turn(seat)
  const own = ownStop(seat)
  const interrupt = own.interruptTurn.bind(seat)
  own.interruptTurn = async () => { throw new Error('Synthetic interruption refusal') }
  await assert.rejects(seat.close(), /Synthetic interruption refusal/)
  assert.equal(d.runtime.session(seat.id), seat)
  assert.ok(!(await d.calls()).some(call => call.method === 'thread/unsubscribe' && call.threadId === seat.id))
  own.interruptTurn = interrupt
  await seat.close()
  await until(() => d.ended(seat), 'the retry ends the turn')
  assert.equal(d.runtime.session(seat.id), undefined)
})

test('a resumed active thread can steer and stop its current turn', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const other = await d.seat('other')
  await d.turn(seat)
  await d.turn(other)

  // Simulate an externally unsubscribed active thread. Local pane close now interrupts.
  ownStop(seat).interruptTurn = async () => {}
  await seat.close()
  const again = await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  await again.steer([{ type: 'text', text: 'Continue here' }])
  await again.interrupt()
  await until(() => d.ended(seat), 'the reopened handle stops its turn')
  await assert.rejects(() => again.steer([{ type: 'text', text: 'Too late' }]), /no turn is currently running/)
  assert.ok(!d.ended(other), 'the other seat keeps working')
  assert.equal((await d.servers()).length, 1)
})

test('a completion heard while recovering a resumed turn beats the older turn snapshot', async (t) => {
  const d = await account(t, { FAKE_CODEX_COMPLETE_ON_TURNS_LIST: '1' })
  const seat = await d.seat('seat')
  await d.turn(seat)
  ownStop(seat).interruptTurn = async () => {}
  await seat.close()
  const again = await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  assert.ok(d.ended(seat), 'completion arrived with the in-progress history snapshot')
  await assert.rejects(() => again.steer([{ type: 'text', text: 'Too late' }]), /no turn is currently running/)
  await assert.rejects(() => again.interrupt(), /no turn is currently running/)
})

test('a crashed process is restarted and every seat re-attached', async (t) => {
  const d = await account(t)
  const seats = [await d.seat('one'), await d.seat('two'), await d.seat('three')]
  await d.turn(seats[0]!)
  const [first] = await d.servers()
  assert.equal((await d.servers()).length, 1)

  process.kill(first!, 'SIGKILL')
  await until(async () => (await d.servers()).length === 2 && d.runtime.health().state === 'ready', 'the runtime started its process again')
  const [, second] = await d.servers()
  assert.notEqual(second, first)
  assert.ok(running(second!) && !running(first!))
  for (const seat of seats) {
    assert.ok(d.events.some((event) => event.type === 'session/detached' && event.sessionId === seat.id), 'each seat is told it lost its handle')
    assert.equal(d.runtime.session(seat.id), undefined, 'and the dead handle is not offered again')
  }

  const back = await Promise.all(seats.map((seat, n) => d.runtime.resumeSession(seat.id, { cwd: join(d.dir, ['one', 'two', 'three'][n]!) })))
  assert.deepEqual(back.map((seat) => seat.id), seats.map((seat) => seat.id), 'every seat reopens as itself')
  assert.deepEqual(await d.servers(), [first, second], 're-attaching the three seats started no process beyond the restarted one')
  assert.ok((await d.opened()).filter((row) => row.method === 'thread/resume').every((row) => row.pid === second))
})

test('a finished seat’s thread is released while the others keep working', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' })
  const finished = await d.seat('finished')
  const working = await d.seat('working')
  await d.turn(working)
  const helpers = await d.helpers()
  const own = helpers.find((helper) => helper.threadId === finished.id)!
  const kept = helpers.find((helper) => helper.threadId === working.id)!
  assert.equal((await d.servers()).length, 1)

  const told = d.events.length
  await finished.close()
  await until(() => !running(own.pid), 'the finished seat’s helpers were released')
  assert.ok(running(kept.pid), 'the working seat keeps its own')
  assert.ok(!d.ended(working), 'and its turn was not touched')
  assert.equal((await d.servers()).length, 1, 'all of it in the one process')
  assert.deepEqual(d.events.slice(told).filter((event) => 'sessionId' in event && event.sessionId === finished.id), [],
    'the close the desk asked for is not announced back as one it did not')
})

test('a seat reopened inside the release window keeps its thread and its helpers', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, ['unload'])
  const seat = await d.seat('seat')
  const [own] = await d.helpers()
  await seat.close()
  const again = await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  await d.release('unload')
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.ok(running(own!.pid), 'the thread was subscribed again, so Codex never closed it')
  assert.equal((await d.helpers()).length, 1, 'and no second set of helpers was started')
  assert.equal(d.runtime.session(seat.id), again)
  // The close it was waiting for is no longer owed, so one Codex makes later is news again.
  await again.send([{ type: 'text', text: 'closeit' }])
  await until(() => d.events.some((event) => event.type === 'session/closed' && event.sessionId === seat.id), 'a close of the reopened thread is announced')
})

test('a seat reopened while Codex is closing its thread waits for the close and loads it afresh', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, ['close'])
  const seat = await d.seat('seat')
  const [old] = await d.helpers()
  await seat.close()
  await until(() => !running(old!.pid), 'Codex began closing the thread')
  let reopened: AgentSession | null = null
  const reopening = d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') }).then((session) => { reopened = session })
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(reopened, null, 'the reopening waits for the close rather than failing')
  await d.release('close')
  await reopening
  assert.equal(reopened!.id, seat.id)
  const helpers = await d.helpers()
  assert.equal(helpers.length, 2, 'the reloaded thread has helpers of its own')
  assert.ok(running(helpers[1]!.pid))
  assert.ok(!d.events.some((event) => event.type === 'session/closed' && event.sessionId === seat.id))
  assert.equal((await d.servers()).length, 1)
})

test('a conversation that has to open afresh waits for Codex to close the thread it still holds', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, ['unload'])
  const seat = await d.seat('seat')
  const [own] = await d.helpers()
  d.runtime.openAfresh(seat.id)
  await seat.close()
  let reopened: AgentSession | null = null
  const reopening = d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') }).then((session) => { reopened = session })
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(reopened, null, 'it does not join the loaded thread again')
  await d.release('unload')
  await reopening
  const helpers = await d.helpers()
  assert.equal(helpers.length, 2, 'the thread was loaded a second time')
  // Codex says the thread is closed once it has told its helpers to end; on a busy machine they are still ending.
  await until(() => !running(own!.pid), 'and nothing of the first is left')
  // Once is enough: after that a reopen in the window joins the loaded thread as it always has.
  await writeFile(join(d.dir, 'unload.gate'), '')
  await reopened!.close()
  await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  assert.equal((await d.helpers()).length, 2)
})

test('an open that waits for the thread from before says so, and takes it back however the wait ends', async (t) => {
  for (const end of ['closed', 'out of time', 'Codex gone'] as const) await t.test(end, async (t) => {
    const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, ['unload'], end === 'out of time' ? { afreshMs: 200 } : {})
    const session = await d.seat('seat')
    await d.turn(session)
    await ownStop(session).interruptTurn()
    await until(() => d.ended(session), 'the turn to end')
    d.runtime.openAfresh(session.id)
    await session.close()
    const from = d.events.length
    const said = () => d.events.slice(from).flatMap((event) => event.type === 'session/status' && event.sessionId === session.id && event.status.type === 'idle' ? [event.status.endingEarlier === true] : [])
    const reopened = d.runtime.resumeSession(session.id, { cwd: join(d.dir, 'seat') }).then(() => 'opened', (error: Error) => error.message)
    await until(() => said().length > 0, 'the wait to be said')
    if (end === 'closed') await d.release('unload')
    if (end === 'Codex gone') process.kill((await d.servers())[0]!, 'SIGKILL')
    const outcome = await reopened
    if (end === 'closed') assert.equal(outcome, 'opened')
    if (end === 'out of time') assert.match(outcome, /has not ended yet/)
    assert.deepEqual([said().filter(Boolean).length, said()[0], said().at(-1)], [1, true, false], 'said once, and not left standing')
  })
})

test('where Codex never closes the thread the reopen is refused in plain words, and works once it has', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, ['unload'], { afreshMs: 200 })
  const seat = await d.seat('seat')
  await seat.close()
  d.runtime.openAfresh(seat.id)
  const reopen = () => d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
  await assert.rejects(reopen(), /has not ended yet\. Try again in a minute, or restart HarnessDesk\./)
  assert.equal((await d.opened()).filter((row) => row.method === 'thread/resume').length, 0)
  await d.release('unload')
  await until(async () => !running((await d.helpers())[0]!.pid), 'Codex closed the thread')
  assert.equal((await reopen()).id, seat.id)
  assert.equal((await d.helpers()).length, 2)
})

test('a close Codex makes on its own, of a thread the desk still holds, is still announced', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const other = await d.seat('other')
  await seat.send([{ type: 'text', text: 'closeit' }])
  await until(() => d.events.some((event) => event.type === 'session/closed' && event.sessionId === seat.id), 'the close was announced')
  assert.ok(!d.events.some((event) => event.type === 'session/closed' && event.sessionId === other.id), 'and only for the thread that closed')
})

test('closing a seat gives back the sub-agent threads it left loaded, and only its own', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' })
  const finished = await d.seat('finished')
  const working = await d.seat('working')
  await finished.send([{ type: 'text', text: 'spawn' }])
  await working.send([{ type: 'text', text: 'spawn' }])
  await until(async () => (await d.helpers()).length === 4, 'each seat spawned a sub-agent with helpers of its own')
  const helpers = await d.helpers()
  const own = helpers.filter((helper) => helper.threadId.startsWith(`${finished.id}`))
  const theirs = helpers.filter((helper) => helper.threadId.startsWith(`${working.id}`))
  assert.equal(own.length, 2, 'the seat and its sub-agent')
  assert.equal(theirs.length, 2)

  await until(() => d.ended(finished) && d.ended(working), 'both spawning turns finished')
  const told = d.events.length
  await finished.close()
  await until(() => own.every((helper) => !running(helper.pid)), 'the closed seat and its sub-agent were both released')
  assert.ok(theirs.every((helper) => running(helper.pid)), 'the other seat and its sub-agent were not touched')
  assert.deepEqual(
    d.events.slice(told).filter((event) => 'sessionId' in event && String(event.sessionId).startsWith(String(finished.id))), [],
    'and the desk is told nothing of the closed seat’s threads, the sub-agent’s included',
  )

  await working.close()
  await until(() => theirs.every((helper) => !running(helper.pid)), 'closing the other seat gives back its own')
  assert.equal((await d.servers()).length, 1)
})

test('closing stops a running descendant before unsubscribe and preserves another root’s descendant', async (t) => {
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1', FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  const other = await d.seat('other')
  await seat.send([{ type: 'text', text: 'spawn-working' }])
  await other.send([{ type: 'text', text: 'spawn-working' }])
  await until(() => d.ended(seat) && d.ended(other), 'the parent turns ended')
  const helpers = await d.helpers()
  const own = helpers.find(helper => helper.threadId.startsWith(`${seat.id}-sub-`))!
  const theirs = helpers.find(helper => helper.threadId.startsWith(`${other.id}-sub-`))!
  await seat.close()
  await until(() => !running(own.pid), 'the running descendant was stopped and released')
  const calls = (await d.calls()).filter(call => call.threadId === own.threadId).map(call => call.method)
  assert.ok(calls.indexOf('turn/interrupt') >= 0)
  assert.ok(calls.indexOf('turn/interrupt') < calls.indexOf('thread/unsubscribe'))
  assert.ok(running(theirs.pid), 'another root’s descendant keeps working')
  assert.ok(!(await d.calls()).some(call => call.threadId === theirs.threadId && call.method === 'turn/interrupt'))
})

/** The turn a Codex session holds as running, which the shared session interface does not expose. */
const runningTurn = (session: AgentSession): unknown => (session as unknown as { activeTurnId: unknown }).activeTurnId

/** A seat whose turn runs over `spawn-tree`: a working child and grandchild, and a child already finished. */
const tree = async (d: Awaited<ReturnType<typeof account>>, seat: AgentSession) => {
  await seat.send([{ type: 'text', text: 'spawn-tree' }])
  await until(() => d.events.some((event) => event.type === 'turn/started' && event.sessionId === seat.id), 'the root turn started')
  const below = async () => (await d.helpers()).filter((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))
  await until(async () => (await below()).length === 3, 'the sub-agent tree is loaded')
  const [child, grandchild, finished] = (await below()).map((helper) => helper.threadId)
  return { child: child!, grandchild: grandchild!, finished: finished! }
}

test('Stop interrupts every running turn below the conversation and unsubscribes nothing', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  const sibling = await d.seat('sibling')
  await d.turn(sibling)
  const { child, grandchild, finished } = await tree(d, seat)
  const before = (await d.calls()).length

  await seat.interrupt()

  const calls = (await d.calls()).slice(before)
  const interrupted = calls.filter((call) => call.method === 'turn/interrupt').map((call) => call.threadId)
  assert.deepEqual([...interrupted].sort(), [seat.id, child, grandchild].sort(), 'the root, its child and its grandchild were each stopped once')
  assert.equal(interrupted[0], seat.id, 'the root’s own stop is asked first')
  assert.ok(!interrupted.includes(finished), 'a child whose turn already finished is not stopped')
  assert.ok(!interrupted.includes(sibling.id), 'a sibling conversation is not stopped')
  assert.ok(!calls.some((call) => call.method === 'thread/unsubscribe'), 'Stop keeps every thread subscribed')
  const cleaned = calls.filter((call) => call.method === 'thread/backgroundTerminals/clean').map((call) => call.threadId)
  assert.deepEqual([...cleaned].sort(), [child, grandchild, finished].sort(),
    'every sub-agent’s background shells end with the Stop, a finished one’s too')
  assert.ok(!cleaned.includes(seat.id), 'the root keeps its own background shells')
  assert.ok(!cleaned.includes(sibling.id), 'a sibling conversation’s shells are untouched')
  await until(() => d.ended(seat), 'the root’s turn ended')
  assert.ok(!d.ended(sibling), 'the sibling keeps working')
  assert.equal(d.runtime.session(seat.id), seat, 'the conversation stays open')

  // A late report does not restart the root, as far as the adapter can see:
  // no further turn is asked for or announced on it.
  await new Promise((resolve) => setTimeout(resolve, 200))
  const after = (await d.calls()).slice(before)
  assert.ok(!after.some((call) => call.method === 'turn/start'), 'nothing started another turn')
  assert.equal(d.events.filter((event) => event.type === 'turn/started' && event.sessionId === seat.id).length, 1, 'the root saw one turn')
  assert.equal(runningTurn(seat), null)
})

// iOS hands-on 12-17: Stop ended a Codex turn, and the `sleep 60` it was running ran its full minute.
test('Stop ends the command the stopped turn was running, through Codex, and keeps a shell an earlier turn left running', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const said = (text: string) => seat.send([{ type: 'text', text }])
  const live = async () => (await d.runtime.tasks.list(seat.id)).filter((task) => task.state === 'running').map((task) => task.command)
  // An earlier turn leaves a dev server running on purpose; its turn finishes.
  await said('bg npm run dev')
  await until(() => d.ended(seat), 'the server’s turn ended')
  const turns = () => d.events.filter((event) => event.type === 'turn/started' && event.sessionId === seat.id).length
  const before = turns()
  await said('runheld sleep 60')
  await until(() => turns() > before && runningTurn(seat) !== null, 'the command’s turn is running')
  const mark = (await d.calls()).length

  await seat.interrupt()

  const terminated = (await d.calls()).slice(mark).filter((call) => call.method === 'thread/backgroundTerminals/terminate')
  assert.equal(terminated.length, 1, 'one command was ended')
  assert.equal(terminated[0]!.threadId, seat.id)
  assert.deepEqual(await live(), ['npm run dev'],
    'the stopped turn’s command is gone, and the shell the earlier turn left is still running')
})

test('Stop finds a running command Codex named no process for by its item, and a Stop with no command asks nothing more', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await d.turn(seat)
  let mark = (await d.calls()).length
  await seat.interrupt()
  await until(() => d.ended(seat), 'the plain turn ended')
  const plain = (await d.calls()).slice(mark).map((call) => call.method)
  assert.ok(!plain.some((method) => method.startsWith('thread/backgroundTerminals/')), 'a turn running no command asks for no terminal')

  const turns = () => d.events.filter((event) => event.type === 'turn/started' && event.sessionId === seat.id).length
  const before = turns()
  await seat.send([{ type: 'text', text: 'runheld-unnamed sleep 60' }])
  await until(() => turns() > before && runningTurn(seat) !== null, 'the command’s turn is running')
  mark = (await d.calls()).length
  await seat.interrupt()
  const asked = (await d.calls()).slice(mark).map((call) => call.method)
  assert.deepEqual(asked.filter((method) => method.startsWith('thread/backgroundTerminals/')),
    ['thread/backgroundTerminals/list', 'thread/backgroundTerminals/terminate'])
})

test('A refused clean of a sub-agent’s shells does not hold up the Stop or the other sub-agents', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1', FAKE_CODEX_CLEAN: 'fail' })
  const seat = await d.seat('seat')
  const { child, grandchild } = await tree(d, seat)
  const before = (await d.calls()).length

  await seat.interrupt()

  const calls = (await d.calls()).slice(before)
  const interrupted = calls.filter((call) => call.method === 'turn/interrupt').map((call) => call.threadId)
  assert.deepEqual([...interrupted].sort(), [seat.id, child, grandchild].sort(), 'every running turn was still stopped')
  const cleaned = calls.filter((call) => call.method === 'thread/backgroundTerminals/clean').map((call) => call.threadId)
  assert.ok(cleaned.includes(child) && cleaned.includes(grandchild), 'each sub-agent was still asked, though the others refused')
  await until(() => d.ended(seat), 'the root’s turn ended')
  assert.equal(runningTurn(seat), null)
})

test('Stop also stops a descendant that is open as a conversation of its own', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  const { child, grandchild } = await tree(d, seat)
  const opened = await d.runtime.resumeSession(sessionId(child), { cwd: join(d.dir, 'seat') })
  await until(() => runningTurn(opened) !== null, 'the opened child recovered its running turn')
  const before = (await d.calls()).length

  await seat.interrupt()

  const calls = (await d.calls()).slice(before)
  const interrupted = calls.filter((call) => call.method === 'turn/interrupt').map((call) => call.threadId)
  assert.deepEqual([...interrupted].sort(), [seat.id, child, grandchild].sort(), 'the open child, and the grandchild below it, were stopped once each')
  assert.ok(!calls.some((call) => call.method === 'thread/unsubscribe'))
  await until(() => runningTurn(opened) === null, 'the open child’s turn ended')
  assert.equal(d.runtime.session(opened.id), opened, 'the child’s conversation stays open')
})

/** The last status the conversation was given, as a window folds it. */
const lastStatus = (events: readonly AgentEvent[], session: AgentSession) =>
  events.filter((event): event is Extract<AgentEvent, { type: 'session/status' }> =>
    event.type === 'session/status' && event.sessionId === session.id).at(-1)?.status
const outlasting = (events: readonly AgentEvent[], session: AgentSession): boolean => {
  const status = lastStatus(events, session)
  return status?.type === 'idle' && status.subagentsRunning === true
}

test('a conversation whose turn ended says so while a sub-agent it started is still working, and stops saying it when the sub-agent ends', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-done' }])
  await until(() => d.ended(seat), 'the root turn ended')
  await until(() => outlasting(d.events, seat), 'the idle conversation says a sub-agent still works')
  await until(() => lastStatus(d.events, seat)?.type === 'idle' && !outlasting(d.events, seat), 'the sub-agent finished and the conversation is plainly idle')
})

test('a sub-agent Codex names only in its parent’s spawn item is counted, with no thread/started and no read of it', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const before = (await d.calls()).length
  await seat.send([{ type: 'text', text: 'spawn-outlive' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  const calls = (await d.calls()).slice(before)
  assert.ok(!calls.some((call) => call.method === 'thread/read' && call.threadId === child), 'the spawn item placed it; nothing had to read it')
})

test('a sub-agent Codex announces by an activity item is counted, with no read of it', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const before = (await d.calls()).length
  await seat.send([{ type: 'text', text: 'spawn-outlive-activity' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  const calls = (await d.calls()).slice(before)
  assert.ok(!calls.some((call) => call.method === 'thread/read' && call.threadId === child), 'the activity item placed it; nothing had to read it')
})

test('a sub-agent Codex never names is placed by one thread/read of its parent, and counted', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  const before = (await d.calls()).length
  await seat.send([{ type: 'text', text: 'spawn-outlive-unannounced' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  const reads = (await d.calls()).slice(before).filter((call) => call.method === 'thread/read' && call.threadId === child)
  assert.equal(reads.length, 1, 'its status and its turn asked one read between them')
})

test('a sub-agent whose parent could not be read yet is still counted once its spawn item names it', async (t) => {
  const d = await account(t, { FAKE_CODEX_DELEGATE_READ_FAIL_ONCE: '1' })
  const seat = await d.seat('seat')
  const before = (await d.calls()).length
  await seat.send([{ type: 'text', text: 'spawn-outlive-late' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  const reads = (await d.calls()).slice(before).filter((call) => call.method === 'thread/read' && call.threadId === child)
  assert.equal(reads.length, 1, 'the read that failed was the only one: the spawn item placed the child after it')
})

test('Stop with the turn over stops the sub-agents still working and starts no turn on the conversation', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the root is idle over a working sub-agent')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  const before = (await d.calls()).length
  const turnsBefore = d.events.filter((event) => event.type === 'turn/started' && event.sessionId === seat.id).length

  await seat.interrupt()

  const calls = (await d.calls()).slice(before)
  assert.deepEqual(calls.filter((call) => call.method === 'turn/interrupt').map((call) => call.threadId), [child],
    'only the sub-agent was stopped; the idle root was not asked')
  assert.deepEqual(calls.filter((call) => call.method === 'thread/backgroundTerminals/clean').map((call) => call.threadId), [child],
    'the sub-agent’s background shells end with it; the root’s stay')
  await until(() => !outlasting(d.events, seat), 'the conversation no longer says a sub-agent works')
  await new Promise((resolve) => setTimeout(resolve, 200))
  const after = (await d.calls()).slice(before)
  assert.ok(!after.some((call) => call.method === 'turn/start'), 'nothing started a turn')
  assert.equal(d.events.filter((event) => event.type === 'turn/started' && event.sessionId === seat.id).length, turnsBefore,
    'the root saw no new turn')
  assert.equal(runningTurn(seat), null)
  assert.ok(!after.some((call) => call.method === 'thread/unsubscribe'), 'Stop keeps every thread subscribed')
})

const statusesAfter = (events: readonly AgentEvent[], session: AgentSession, from: number) =>
  events.slice(from).filter((event): event is Extract<AgentEvent, { type: 'session/status' }> =>
    event.type === 'session/status' && event.sessionId === session.id).map((event) => event.status)

test('a sub-agent whose thread closes without finishing its turn no longer keeps Stop', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-closed' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  await until(() => lastStatus(d.events, seat)?.type === 'idle' && !outlasting(d.events, seat), 'the closed sub-agent no longer counts')
})

test('a conversation that fails while its sub-agents work drops the flag and is not said idle again when they end', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-error' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  await until(() => lastStatus(d.events, seat)?.type === 'error', 'the conversation failed')
  const from = d.events.length
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.deepEqual(statusesAfter(d.events, seat, from), [], 'the sub-agent ending says nothing over the failure')
  assert.equal(lastStatus(d.events, seat)?.type, 'error')
})

test('a conversation Codex has said is active is not said idle when one of its sub-agents ends before its turn starts', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-busy' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  await until(() => lastStatus(d.events, seat)?.type === 'active', 'Codex said the conversation is active again')
  const from = d.events.length
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.deepEqual(statusesAfter(d.events, seat, from), [], 'no idle is said over the active conversation')
  assert.equal(lastStatus(d.events, seat)?.type, 'active')
})

test('a conversation closed while its sub-agents work hears nothing more of them', async (t) => {
  const d = await account(t)
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-done' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the idle conversation says its sub-agent still works')
  await seat.close()
  const from = d.events.length
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.deepEqual(statusesAfter(d.events, seat, from), [], 'the sub-agent ending is not said of a closed conversation')
})

test('Stop after a new turn started over the sub-agents stops that turn as well as the sub-agents', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the root is idle over a working sub-agent')
  const child = (await d.helpers()).find((helper) => helper.threadId.startsWith(`${seat.id}-sub-`))!.threadId
  await seat.send([{ type: 'text', text: 'Keep working' }])
  await until(() => runningTurn(seat) !== null, 'the new turn is running')
  const before = (await d.calls()).length

  await seat.interrupt()

  const interrupted = (await d.calls()).slice(before).filter((call) => call.method === 'turn/interrupt').map((call) => call.threadId)
  assert.deepEqual([...interrupted].sort(), [seat.id, child].sort(), 'the new turn and the sub-agent were each stopped')
})

test('Stop while a new turn is still being started is refused, and stops nothing', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' }, ['start'])
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the root is idle over a working sub-agent')
  const sending = seat.send([{ type: 'text', text: 'start-held' }])
  await until(async () => (await d.calls()).filter((call) => call.method === 'turn/start' && call.threadId === seat.id).length === 2,
    'the new turn was asked for')
  const before = (await d.calls()).length

  await assert.rejects(() => seat.interrupt(), /no turn is currently running/)

  assert.ok(!(await d.calls()).slice(before).some((call) => call.method === 'turn/interrupt'),
    'a Stop that cannot reach the turn being started stops nothing, rather than only the sub-agents')
  await d.release('start')
  await sending
  await until(() => runningTurn(seat) !== null, 'the new turn runs')
})

test('a sub-agent ending while a new turn is being started says nothing over the turn being started', async (t) => {
  const d = await account(t, { FAKE_CODEX_CHILD_DONE_MS: '300' }, ['start'])
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn-outlive-done' }])
  await until(() => d.ended(seat) && outlasting(d.events, seat), 'the root is idle over a working sub-agent')
  const sending = seat.send([{ type: 'text', text: 'start-held' }])
  await until(async () => (await d.calls()).filter((call) => call.method === 'turn/start' && call.threadId === seat.id).length === 2,
    'the new turn was asked for')
  const from = d.events.length
  await new Promise((resolve) => setTimeout(resolve, 450))
  assert.deepEqual(statusesAfter(d.events, seat, from), [], 'no idle is said while the turn is being started')
  await d.release('start')
  await sending
  await until(() => runningTurn(seat) !== null, 'the new turn runs')
})

test('Stop with the turn over and nothing below it is refused as before, and asks Codex nothing', async (t) => {
  const d = await account(t, { FAKE_CODEX_STRICT_INTERRUPTS: '1' })
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn' }])
  await until(() => d.ended(seat), 'the root turn ended')
  assert.ok(!outlasting(d.events, seat), 'a child with no turn running is not said to work')
  const before = (await d.calls()).length
  await assert.rejects(() => seat.interrupt(), /no turn is currently running/)
  const calls = (await d.calls()).slice(before)
  assert.ok(!calls.some((call) => call.method === 'turn/interrupt' || call.method === 'thread/loaded/list'))
})

test('a close the desk asked for is not announced back when Codex makes it in the same read as its answer', async (t) => {
  // A client that is slow to read finds Codex's answer to the unsubscribe and its
  // notices of the close together, before the code waiting on the answer has run.
  const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1', FAKE_CODEX_UNLOAD_WITH_REPLY: '1' })
  const seat = await d.seat('seat')
  await seat.send([{ type: 'text', text: 'spawn' }])
  await until(async () => (await d.helpers()).length === 2 && d.ended(seat), 'the seat spawned a sub-agent with helpers of its own')
  const helpers = await d.helpers()
  const told = d.events.length
  await seat.close()
  await until(() => helpers.every((helper) => !running(helper.pid)), 'the seat and its sub-agent were both released')
  // The scripted Codex answers requests in order, so once this one is answered
  // everything it said about the two threads has been read.
  await d.seat('barrier')
  assert.deepEqual(
    d.events.slice(told).filter((event) => 'sessionId' in event && String(event.sessionId).startsWith(String(seat.id))), [],
    'the desk is told nothing of the closed seat’s threads, the sub-agent’s included',
  )
})

for (const gate of ['delegate-list', 'delegate-read'] as const) {
  test(`reopening a root during ${gate} abandons its old sub-agent release sweep`, async (t) => {
    const d = await account(t, { FAKE_CODEX_UNLOAD_MS: '1' }, [gate, 'unload'])
    const seat = await d.seat('seat')
    const other = await d.seat('other')
    await seat.send([{ type: 'text', text: 'spawn' }])
    await other.send([{ type: 'text', text: 'spawn' }])
    await until(() => d.ended(seat) && d.ended(other), 'both spawning turns finished')
    const helpers = await d.helpers()
    const own = helpers.filter((helper) => helper.threadId.startsWith(String(seat.id)))
    const theirs = helpers.filter((helper) => helper.threadId.startsWith(String(other.id)))
    await seat.close()
    const method = gate === 'delegate-list' ? 'thread/loaded/list' : 'thread/read'
    await until(async () => (await d.calls()).some((call) => call.method === method), 'the sweep reached its held request')
    const again = await d.runtime.resumeSession(seat.id, { cwd: join(d.dir, 'seat') })
    assert.equal(d.runtime.session(seat.id), again)
    await d.release(gate)
    const reply = gate === 'delegate-list' ? 'DELEGATE_LIST_HELD_REPLIED' : 'DELEGATE_READ_HELD_REPLIED'
    await until(async () => (await d.calls()).filter((call) => call.method === reply).length >= (gate === 'delegate-list' ? 1 : 2),
      'the old sweep’s held replies were delivered')
    await d.release('unload')
    // Completing a later sweep is the barrier for the older, released request.
    await other.close()
    await until(() => theirs.every((helper) => !running(helper.pid)), 'the later sweep completed')
    assert.ok(own.every((helper) => running(helper.pid)), 'the reopened root keeps its sub-agent subscribed')
    const calls = await d.calls()
    assert.ok(!calls.some((call) => call.method === 'thread/unsubscribe' && call.threadId === own[1]!.threadId),
      'the abandoned sweep never unsubscribed its descendant')
  })
}
