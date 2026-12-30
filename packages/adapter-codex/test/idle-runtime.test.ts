import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { SessionArchivedError, sessionId, type AgentEvent, type AgentRuntime } from '@harnessdesk/protocol'
import { CodexRuntime } from '../src/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))
const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}
const until = async (condition: () => boolean | Promise<boolean>, message = 'the expected resource lifecycle settled'): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await condition()) {
    assert.ok(Date.now() < deadline, message)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
/** `released` makes Codex close an unsubscribed idle thread at once rather than after its minute. */
const released = { FAKE_CODEX_UNLOAD_MS: '1' } as const
const rig = async (t: TestContext, mode = 'hold', env: Readonly<Record<string, string>> = {}, maxRestarts = 5) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-codex-idle-'))
  const ledger = join(dir, 'children.ndjson')
  const claims = join(dir, 'servers.ndjson')
  await writeFile(claims, '')
  await writeFile(ledger, '')
  const runtime = new CodexRuntime({ binaryPath: FAKE, codexHome: dir,
    maxRestarts,
    env: { HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), HARNESSDESK_CODEX_GENERATION: '0',
      FAKE_CODEX_MCP_CHILDREN: ledger, FAKE_CODEX_CLAIMS: claims, FAKE_CODEX_MODE: mode, ...env } })
  t.after(async () => { await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  const children = async () => (await readFile(ledger, 'utf8')).trim().split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as { threadId: string; pid: number; parent: number })
  const managed: AgentRuntime = runtime
  const stop = () => {
    assert.equal(typeof managed.stopForIdle, 'function', 'the adapter participates in the host idle reaper')
    return managed.stopForIdle!()
  }
  const servers = async () => (await readFile(claims, 'utf8')).trim().split('\n').filter(Boolean).map(Number)
  return { runtime, events, children, servers, stop, dir }
}

test('closing finished threads releases their children before the process rests', async (t) => {
  const d = await rig(t, 'hold', released)
  for (let n = 0; n < 3; n++) {
    const session = await d.runtime.createSession({ cwd: d.dir })
    await session.close()
  }
  const children = await d.children()
  assert.equal(children.length, 3)
  await until(() => children.every((child) => !running(child.pid)))
  assert.equal(await d.stop(), true)
  await until(() => children.every((child) => !running(child.pid)))
  assert.deepEqual(d.runtime.health(), { state: 'idle' })
  assert.equal(await d.stop(), false, 'a second idle stop does nothing')
})

test('finished conversations release their children while another turn keeps working', async (t) => {
  const d = await rig(t, 'hold', released)
  const active = await d.runtime.createSession({ cwd: d.dir })
  await active.send([{ type: 'text', text: 'Keep working' }])
  await until(() => d.events.some((event) => event.type === 'turn/started' && event.sessionId === active.id))
  const working = (await d.children()).find((child) => child.threadId === active.id)!
  for (let n = 0; n < 3; n++) {
    const finished = await d.runtime.createSession({ cwd: d.dir })
    await finished.send([{ type: 'text', text: 'Finish inspection' }])
    await finished.interrupt()
    await until(() => d.events.some((event) => event.type === 'turn/completed' && event.sessionId === finished.id))
    await finished.close()
    const child = (await d.children()).find((entry) => entry.threadId === finished.id)!
    await until(() => !running(child.pid))
    assert.ok(running(working.pid), 'the working conversation keeps its own helpers')
    assert.ok(!d.events.some((event) => event.type === 'turn/completed' && event.sessionId === active.id),
      'releasing another conversation never interrupts this turn')
    assert.equal(d.runtime.session(active.id), active)
    assert.equal(d.runtime.health().state, 'ready')
  }
  await active.interrupt()
  await until(() => d.events.some((event) => event.type === 'turn/completed' && event.sessionId === active.id))
  await active.close()
  await until(() => !running(working.pid))
})

test('an open conversation and a working turn keep their children alive', async (t) => {
  const d = await rig(t, 'hold', released)
  const finished = await d.runtime.createSession({ cwd: d.dir })
  await finished.close()
  const active = await d.runtime.createSession({ cwd: d.dir })
  assert.equal(await d.stop(), false, 'an open handle still belongs to the host')
  await active.send([{ type: 'text', text: 'Keep working' }])
  await until(() => d.events.some((event) => event.type === 'turn/started'))
  assert.equal(await d.stop(), false)
  const childrenBefore = await d.children()
  await until(() => childrenBefore.filter((child) => child.threadId === finished.id).every((child) => !running(child.pid)), 'the finished conversation was released')
  assert.ok(childrenBefore.filter((child) => child.threadId === active.id).every((child) => running(child.pid)))
  await active.interrupt()
  await until(() => d.events.some((event) => event.type === 'turn/completed'))
  await active.close()
  const children = await d.children()
  assert.equal(await d.stop(), true)
  await until(() => children.every((child) => !running(child.pid)))
})

test('idle stop keeps learned models, options, account and history readable and resumes the same conversation', async (t) => {
  const d = await rig(t)
  const session = await d.runtime.createSession({ cwd: d.dir })
  const info = d.runtime.info
  const models = await d.runtime.listModels()
  const options = await d.runtime.listOptions()
  const defaults = await d.runtime.defaultSessionOptions(d.dir)
  const account = await d.runtime.getAccount()
  await session.close()
  const history = await d.runtime.listSessions()
  const children = await d.children()
  assert.equal(await d.stop(), true)
  await until(() => children.every((child) => !running(child.pid)))
  assert.deepEqual(d.runtime.info, info)
  assert.deepEqual(await d.runtime.listModels(), models)
  assert.deepEqual(await d.runtime.listOptions(), options)
  assert.deepEqual(await d.runtime.defaultSessionOptions(d.dir), defaults)
  assert.deepEqual(await d.runtime.getAccount(), account)
  assert.deepEqual(await d.runtime.listSessions(), history)
  assert.deepEqual(await d.runtime.listSessions({ archived: 'exclude' }), history, 'equivalent history queries keep their cached rows')
  assert.deepEqual(d.runtime.health(), { state: 'idle' }, 'reads do not restart or sign out the runtime')
  await d.runtime.start()
  const resumed = await d.runtime.resumeSession(session.id, { cwd: d.dir })
  assert.equal(resumed.id, session.id)
  assert.deepEqual(d.runtime.health(), { state: 'ready' })
  assert.ok((await d.children()).some((child) => child.parent !== children[0]!.parent && running(child.pid)))
})

test('a finished fork releases its helpers while its source turn keeps working', async (t) => {
  const d = await rig(t, 'hold', released)
  const source = await d.runtime.createSession({ cwd: d.dir })
  await source.send([{ type: 'text', text: 'Keep working' }])
  const fork = await d.runtime.forkSession(source.id, { cwd: d.dir })
  await fork.close()
  const children = await d.children()
  const finished = children.find((child) => child.threadId === fork.id)!
  await until(() => !running(finished.pid))
  assert.ok(children.filter((child) => child.threadId === source.id).every((child) => running(child.pid)))
  assert.ok(!d.events.some((event) => event.type === 'turn/completed' && event.sessionId === source.id))
  await source.interrupt()
  await source.close()
})

test('ordinary Codex spawns do not receive HarnessDesk process markers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-codex-env-'))
  const captured = join(dir, 'process-env.ndjson')
  await writeFile(captured, '')
  const runtime = new CodexRuntime({ binaryPath: FAKE, codexHome: dir,
    env: { FAKE_CODEX_PROCESS_ENV: captured } })
  try {
    await runtime.start()
    const session = await runtime.createSession({ cwd: dir })
    await session.close()
    const rows = (await readFile(captured, 'utf8')).trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { processGroup?: string; generation?: string })
    assert.equal(rows.length, 1, 'one process serves the runtime and its conversation')
    assert.ok(rows.every((row) => row.processGroup === undefined && row.generation === undefined),
      'the process receives no test-only HarnessDesk environment markers')
  } finally {
    await runtime.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a never-answering unsubscribe times out so close and reopen can finish', async (t) => {
  const hold = join(tmpdir(), `hd-unsubscribe-never-${process.pid}.hold`)
  await writeFile(hold, '')
  t.after(() => rm(hold, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_UNSUBSCRIBE: hold })
  const session = await d.runtime.createSession({ cwd: d.dir })
  const started = Date.now()
  const closing = session.close()
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'UNSUBSCRIBING'))
  const reopen = d.runtime.resumeSession(session.id, { cwd: d.dir })
  const settled = await Promise.race([
    Promise.all([closing, reopen]).then(([_, live]) => live),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('close and reopen did not settle promptly')), 6_000)),
  ])
  assert.equal(settled.id, session.id)
  assert.ok(Date.now() - started < 6_000)
  await rm(hold, { force: true })
  await settled.close()
})

test('approvals from separate conversations in one process remain independently answerable', async (t) => {
  const d = await rig(t, 'turn')
  const first = await d.runtime.createSession({ cwd: d.dir })
  const second = await d.runtime.createSession({ cwd: d.dir })
  await first.send([{ type: 'text', text: 'Inspect' }])
  await second.send([{ type: 'text', text: 'Inspect' }])
  await until(() => d.events.filter((event) => event.type === 'approval/requested').length === 2)
  const approvals = d.events.filter((event) => event.type === 'approval/requested').map((event) => event.approval)
  assert.notEqual(approvals[0]!.id, approvals[1]!.id)
  for (const session of [first, second]) {
    const approval = approvals.find((entry) => entry.sessionId === session.id)!
    await session.respondToApproval(approval.id, { type: 'option', optionId: 'opt-0' })
    await until(() => d.events.some((event) => event.type === 'turn/completed' && event.sessionId === session.id))
    await session.close()
  }
})

test('closing an old handle again cannot release its reopened conversation', async (t) => {
  const d = await rig(t)
  const session = await d.runtime.createSession({ cwd: d.dir })
  await session.close()
  const reopened = await d.runtime.resumeSession(session.id, { cwd: d.dir })
  await session.close()
  assert.equal(d.runtime.session(session.id), reopened)
  await reopened.send([{ type: 'text', text: 'Continue' }])
  await reopened.interrupt()
  await reopened.close()
})

test('a standalone terminal keeps an otherwise unused runtime running', async (t) => {
  const d = await rig(t)
  const terminal = await d.runtime.processes.spawn({ cwd: d.dir,
    command: [process.execPath, '-e', 'process.stdin.resume()'], tty: false })
  assert.equal(d.runtime.canStopForIdle(), false, 'the resource observation must also refuse a live terminal')
  assert.equal(await d.stop(), false, 'idle stop must preserve a terminal outside a conversation')
  const exited = new Promise<void>((resolve) => terminal.onExit(() => resolve()))
  await terminal.kill()
  await exited
  assert.equal(await d.stop(), true)
})

test('idle usage reads retain the observed rate limits and account activity without restarting', async (t) => {
  const d = await rig(t, 'hold', { FAKE_CODEX_WINDOWS: '1' })
  const limits = await d.runtime.getRateLimits()
  const activity = await d.runtime.getAccountActivity()
  assert.ok(limits?.windows?.length)
  assert.equal(activity?.lifetimeTokens, 4200)
  assert.equal(await d.stop(), true)
  assert.deepEqual(await d.runtime.getRateLimits(), limits)
  assert.deepEqual(await d.runtime.getAccountActivity(), activity)
  assert.equal(d.runtime.health().state, 'idle')
})

test('an active file watch prevents idle shutdown until unsubscribed', async (t) => {
  const d = await rig(t)
  const unwatch = await d.runtime.files.watch(d.dir, () => {})
  assert.equal(d.runtime.canStopForIdle(), false, 'the resource observation must also refuse a live watch')
  assert.equal(await d.stop(), false, 'a live file subscription still needs this process')
  unwatch()
  assert.equal(await d.stop(), true)
})

test('deletion invalidates retained alternate history pages before idle snapshots', async (t) => {
  const d = await rig(t)
  const query = { pageSize: 20 }
  const before = await d.runtime.listSessions(query)
  const id = before.data.find((row) => row.id === 'thread-2')!.id
  await d.runtime.deleteSession(id)
  assert.equal(await d.stop(), true)
  assert.ok(!(await d.runtime.listSessions()).data.some((row) => row.id === id))
  assert.equal(d.runtime.canReadWhileIdle({ method: 'listSessions', query }), false,
    'the stale page must be fetched through the host start barrier')
  await assert.rejects(() => d.runtime.listSessions(query), /not been read/)
})

for (const archived of [true, false]) {
  test(`${archived ? 'archiving' : 'unarchiving'} invalidates both sides of retained history`, async (t) => {
    const d = await rig(t, 'hold', { FAKE_CODEX_MUTABLE_HISTORY: '1' })
    const id = 'thread-2' as never
    if (!archived) await d.runtime.archiveSession(id, true)
    const active = { pageSize: 20 }
    const archive = { pageSize: 20, archived: 'only' as const }
    await d.runtime.listSessions(active)
    await d.runtime.listSessions(archive)
    await d.runtime.archiveSession(id, archived)
    assert.equal(await d.stop(), true)
    for (const query of [active, archive]) {
      assert.equal(d.runtime.canReadWhileIdle({ method: 'listSessions', query }), false)
      await assert.rejects(() => d.runtime.listSessions(query), /not been read/)
    }
    assert.equal((await d.runtime.listSessions()).data.some((row) => row.id === id), !archived)
    assert.equal((await d.runtime.listSessions({ archived: 'only' })).data.some((row) => row.id === id), archived)
  })
}

test('renaming a conversation invalidates retained history titles', async (t) => {
  const d = await rig(t, 'hold', { FAKE_CODEX_MUTABLE_HISTORY: '1' })
  const session = await d.runtime.resumeSession('thread-2' as never, { cwd: d.dir })
  const query = { pageSize: 20 }
  await d.runtime.listSessions(query)
  await session.setTitle('Updated title')
  await until(() => d.events.some((event) => event.type === 'session/title' && event.title === 'Updated title'))
  assert.equal(d.runtime.canReadWhileIdle({ method: 'listSessions', query }), false, 'the title notification invalidates the page immediately')
  await session.close()
  assert.equal(await d.stop(), true)
  assert.equal(d.runtime.canReadWhileIdle({ method: 'listSessions', query }), false)
  assert.equal((await d.runtime.listSessions()).data.find((row) => row.id === session.id)?.title, 'Updated title')
})

test('a history read completed after deletion cannot refill the invalidated cache', async (t) => {
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_HISTORY_PAGE: '1' })
  const query = { pageSize: 20 }
  const listing = d.runtime.listSessions(query)
  await d.runtime.deleteSession('thread-2' as never)
  assert.ok((await listing).data.some((row) => row.id === 'thread-2'), 'the controlled read captured the older store')
  assert.equal(d.runtime.canReadWhileIdle({ method: 'listSessions', query }), false)
  assert.equal(await d.stop(), true)
  await assert.rejects(() => d.runtime.listSessions(query), /not been read/)
})

test('stored history survives conversation release and a control idle restart', async (t) => {
  const d = await rig(t)
  const session = await d.runtime.resumeSession('thread-legacy' as never)
  await session.rollback!(1)
  assert.equal((await d.runtime.readSession(session.id)).turns.length, 1)
  await session.close()
  assert.equal(await d.stop(), true)
  await d.runtime.start()
  const reopened = await d.runtime.resumeSession(session.id)
  assert.equal((await d.runtime.readSession(reopened.id)).turns.length, 1, 'the stored edit survives both process replacements')
  await reopened.close()
})

test('a resume arriving while the close is in flight waits for it', async (t) => {
  const hold = join(tmpdir(), `hd-unsubscribe-${process.pid}.hold`)
  t.after(() => rm(hold, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_UNSUBSCRIBE: hold })
  const session = await d.runtime.createSession({ cwd: d.dir })
  await writeFile(hold, '')
  const closing = session.close()
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'UNSUBSCRIBING'))
  const opening = d.runtime.resumeSession(session.id, { cwd: d.dir })
  const outcome = opening.then((live) => ({ live }), (error: unknown) => ({ error }))
  // Round trips to the process while its unsubscribe is held.
  await d.runtime.readSession(session.id)
  await rm(hold)
  await closing
  const result = await outcome
  assert.ok('live' in result, 'error' in result ? String(result.error) : '')
  const reopened = result.live
  assert.equal(d.runtime.session(session.id), reopened)
  await reopened.send([{ type: 'text', text: 'Continue' }])
  await reopened.interrupt()
  await reopened.close()
})

test('a process that crashes while a conversation is opening never registers it as live', async (t) => {
  const hold = join(tmpdir(), `hd-catalogue-${process.pid}.hold`)
  t.after(() => rm(hold, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_CATALOGUE: hold })
  await writeFile(hold, '')
  // A named model: with none, the served-model check reads the catalogue before
  // the thread starts, and the hold would stop the open before there is a thread.
  const opening = d.runtime.createSession({ cwd: d.dir, model: 'gpt-6.2-sol' })
  const outcome = opening.then((live) => ({ live }), (error: unknown) => ({ error }))
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'CATALOGUE_HELD'))
  const child = (await d.children())[0]!
  process.kill(child.parent, 'SIGKILL')
  await until(async () => (await d.servers()).length === 2 && d.runtime.health().state === 'ready', 'the runtime started its process again')
  await rm(hold)
  const result = await outcome
  assert.ok('error' in result, 'opening in a dead process must fail instead of publishing a live handle')
  assert.match(String(result.error), /stopped|not running|shutting down|exited/)
  assert.equal(d.runtime.session(child.threadId as never), undefined)
})
test('a failed catalogue load gives its thread back so its helpers are released', async (t) => {
  const failing = join(tmpdir(), `hd-failed-catalogue-${randomUUID()}.fail`)
  t.after(() => rm(failing, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_FAIL_CATALOGUE: failing, ...released })
  const kept = await d.runtime.createSession({ cwd: d.dir })
  await writeFile(failing, '')
  // Another folder, so the refused read is not one an earlier open already cached.
  await assert.rejects(() => d.runtime.createSession({ cwd: join(d.dir, 'refused') }), /could not be listed/)
  const [own, started] = await d.children()
  assert.ok(started, 'the refused conversation had started a thread, and tools with it')
  await until(() => !running(started!.pid), 'the thread of a failed registration was released')
  assert.ok(running(own!.pid), 'the conversation that opened is untouched')
  assert.equal(d.runtime.session(started!.threadId as never), undefined)
  assert.equal(d.runtime.session(kept.id), kept)
  assert.equal((await d.servers()).length, 1)
  await kept.close()
})
for (const mode of ['turn', 'delegated-approval']) {
  test(`closing a conversation abandons its pending ${mode === 'turn' ? 'root' : 'delegated'} approval once`, async (t) => {
    const d = await rig(t, mode)
    const session = await d.runtime.createSession({ cwd: d.dir })
    const other = await d.runtime.createSession({ cwd: d.dir })
    await session.send([{ type: 'text', text: 'Inspect' }])
    await other.send([{ type: 'text', text: 'Keep inspecting' }])
    await until(() => d.events.filter((event) => event.type === 'approval/requested').length === 2)
    const approvals = d.events.filter((event) => event.type === 'approval/requested').map((event) => event.approval)
    const target = mode === 'turn' ? String(session.id) : `${session.id}-child`
    const approval = approvals.find((entry) => String(entry.sessionId) === target)!
    assert.ok(approval)
    await session.close()
    const resolved = d.events.filter((event) => event.type === 'approval/resolved')
    assert.equal(resolved.length, 1, 'the other conversation keeps its pending approval')
    assert.equal(resolved[0]!.approvalId, approval.id)
    assert.equal(resolved[0]!.sessionId, approval.sessionId)
    // A close stops the turn first: the root's ask ends with its turn, the
    // delegated child's (whose own turn is not the one stopped) with the close.
    assert.deepEqual(resolved[0]!.resolution, {
      outcome: 'abandoned',
      reason: mode === 'turn' ? 'The turn ended before it was answered.' : 'The conversation was closed.',
    })
    assert.equal(d.runtime.session(other.id), other)
    await other.close()
  })
}

test('a crashed process abandons every pending approval, each once', async (t) => {
  const d = await rig(t, 'turn')
  const first = await d.runtime.createSession({ cwd: d.dir })
  const second = await d.runtime.createSession({ cwd: d.dir })
  await first.send([{ type: 'text', text: 'Inspect' }])
  await second.send([{ type: 'text', text: 'Keep inspecting' }])
  await until(() => d.events.filter((event) => event.type === 'approval/requested').length === 2)
  const approvals = d.events.filter((event) => event.type === 'approval/requested').map((event) => event.approval)
  process.kill((await d.servers())[0]!, 'SIGKILL')
  await until(() => d.events.filter((event) => event.type === 'approval/resolved').length === 2)
  const resolved = d.events.filter((event) => event.type === 'approval/resolved')
  assert.deepEqual(resolved.map((event) => event.approvalId).sort(), approvals.map((approval) => approval.id).sort())
  assert.ok(resolved.every((event) => JSON.stringify(event.resolution) === JSON.stringify({ outcome: 'abandoned', reason: 'The Codex runtime restarted.' })))
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(d.events.filter((event) => event.type === 'approval/resolved').length, 2, 'and none twice')
})

test('a process that ends by itself says so of every conversation it held, by the name on screen', async (t) => {
  const d = await rig(t, 'hold')
  const first = await d.runtime.createSession({ cwd: d.dir })
  const second = await d.runtime.createSession({ cwd: d.dir })
  await first.send([{ type: 'text', text: 'Keep working' }])
  await until(() => d.events.some((event) => event.type === 'turn/started' && event.sessionId === first.id))
  const before = Date.now()
  process.kill((await d.servers())[0]!, 'SIGKILL')
  const detached = () => d.events.filter((event) => event.type === 'session/detached')
  await until(() => detached().length === 2)
  assert.deepEqual(detached().map((event) => String(event.sessionId)).sort(), [first.id, second.id].map(String).sort())
  for (const { ended } of detached()) {
    assert.equal(ended?.message, `${d.runtime.info.presentation.name} closed unexpectedly. Send a message to continue.`)
    assert.ok(ended!.at >= before && ended!.at <= Date.now())
  }
})

test('a process this desk starts again for an update is not said to have closed unexpectedly', async (t) => {
  const d = await rig(t, 'hold')
  await d.runtime.createSession({ cwd: d.dir })
  const saved = process.env['FAKE_CODEX_VERSION']
  t.after(() => { if (saved === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = saved })
  process.env['FAKE_CODEX_VERSION'] = '0.200.0'
  const moved = await d.runtime.checkInstallation()
  assert.ok(moved.changed && moved.restarted, 'the update started it again')
  const detached = d.events.filter((event) => event.type === 'session/detached')
  assert.equal(detached.length, 1)
  assert.equal(detached[0]!.ended, undefined)
})

test('idle rest refuses a conversation still loading its catalogue', async (t) => {
  const hold = join(tmpdir(), `hd-opening-catalogue-${randomUUID()}.hold`)
  const calls = `${hold}.log`
  await writeFile(calls, '')
  t.after(async () => { await rm(hold, { force: true }); await rm(calls, { force: true }) })
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_CATALOGUE: hold, FAKE_CODEX_PROCESS_CALLS: calls })
  await d.runtime.defaultSessionOptions()
  await writeFile(hold, '')
  const opening = d.runtime.createSession({ cwd: d.dir })
  const outcome = opening.then((live) => ({ live }), (error: unknown) => ({ error }))
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'CATALOGUE_HELD'))
  await writeFile(calls, '')
  assert.equal(d.runtime.canStopForIdle(), false, 'the resource observation refuses an opening conversation')
  assert.equal(await d.stop(), false, 'an opening conversation prevents idle rest before snapshot reads')
  assert.equal(await readFile(calls, 'utf8'), '', 'no idle snapshots are requested while registration is pending')
  await rm(hold)
  const result = await outcome
  assert.ok('live' in result, 'error' in result ? String(result.error) : '')
  await result.live.close()
})

test('idle rest rechecks opening conversations after its snapshot reads', async (t) => {
  const hold = join(tmpdir(), `hd-snapshot-${randomUUID()}.hold`)
  const catalogue = `${hold}.catalogue`
  t.after(async () => { await rm(hold, { force: true }); await rm(catalogue, { force: true }) })
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_ACCOUNT: hold, FAKE_CODEX_HOLD_CATALOGUE: catalogue })
  await d.runtime.defaultSessionOptions()
  await writeFile(hold, '')
  const resting = d.stop()
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'ACCOUNT_HELD'))
  await writeFile(catalogue, '')
  const opening = d.runtime.createSession({ cwd: d.dir })
  const outcome = opening.then((live) => ({ live }), (error: unknown) => ({ error }))
  await until(() => d.events.some((event) => event.type === 'notice' && event.message === 'CATALOGUE_HELD'))
  await rm(hold)
  assert.equal(await resting, false, 'an opening worker prevents idle rest after snapshot reads')
  await rm(catalogue)
  const result = await outcome
  assert.ok('live' in result, 'error' in result ? String(result.error) : '')
  await result.live.close()
})

test('tool settings are sent once, to the one process, whatever conversations are open', async (t) => {
  const calls = join(tmpdir(), `hd-settings-${randomUUID()}.log`)
  await writeFile(calls, '')
  t.after(() => rm(calls, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_PROCESS_CALLS: calls })
  const first = await d.runtime.createSession({ cwd: d.dir })
  const second = await d.runtime.createSession({ cwd: d.dir })
  for (const [method, run] of [
    ['config/mcpServer/reload', () => d.runtime.extensions.reloadMcp()],
    ['skills/config/write', () => d.runtime.setSkillEnabled({ name: 'release-notes' }, true)],
    ['plugin/install', () => d.runtime.extensions.install('official', 'helper')],
    ['plugin/uninstall', () => d.runtime.extensions.uninstall('helper')],
    ['mcpServer/oauth/login', () => d.runtime.extensions.mcpLogin('github')],
  ] as const) {
    await writeFile(calls, '')
    await run()
    const asked = (await readFile(calls, 'utf8')).trim().split('\n')
      .map((line) => JSON.parse(line) as { method: string; generation: string })
    assert.deepEqual(asked.filter((call) => call.method === method).map((call) => Number(call.generation)), [0], method)
  }
  await first.close()
  await second.close()
})

test('a filtered conversation opening holds Reload, and a prior Reload finishes before opening', async (t) => {
  const hold = join(tmpdir(), `hd-reload-open-${randomUUID()}.hold`)
  const catalogue = `${hold}.catalogue`
  const calls = `${hold}.log`
  await writeFile(calls, '')
  t.after(async () => { await rm(hold, { force: true }); await rm(catalogue, { force: true }); await rm(calls, { force: true }) })
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_MCP_RELOAD: hold, FAKE_CODEX_HOLD_CATALOGUE: catalogue,
    FAKE_CODEX_NATIVE_SERVERS: '["docs"]', FAKE_CODEX_PROCESS_CALLS: calls })
  await d.runtime.defaultSessionOptions()
  await writeFile(hold, '')
  const reload = d.runtime.extensions.reloadMcp()
  await until(() => d.events.some(event => event.type === 'notice' && event.message === 'MCP_RELOAD_HELD'))
  assert.equal(d.runtime.canStopForIdle(), false, 'a reload must finish before idle recycling')
  await writeFile(catalogue, '')
  const opening = d.runtime.createSession({ cwd: d.dir, runtimeServers: ['docs'] })
  await assert.rejects(d.runtime.extensions.reloadMcp(), /Reload is held while a conversation opens/)
  const readCalls = async () => (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { method: string })
  assert.ok(!(await readCalls()).some(call => call.method === 'thread/start'), 'opening waits for the earlier Reload')
  await rm(hold)
  await reload
  await until(() => d.events.some(event => event.type === 'notice' && event.message === 'CATALOGUE_HELD'))
  await assert.rejects(d.runtime.extensions.reloadMcp(), /Reload is held while a conversation opens/)
  await rm(catalogue)
  const selected = await opening
  await selected.close()
  await d.runtime.extensions.reloadMcp()
})

test('native server selection suppresses unused helpers on create, resume and fork while another seat works', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_VERSION: '0.160.0', FAKE_CODEX_NATIVE_SERVERS: '["docs","simulator.v2"]' })
  const selected = { runtimeServers: ['docs'] }
  const working = await d.runtime.createSession({ cwd: d.dir })
  const reviewer = await d.runtime.createSession({ cwd: d.dir, ...selected })
  const selectedChildren = async (id: string) => (await d.children()).filter(one => one.threadId === id) as (Awaited<ReturnType<typeof d.children>>[number] & { name: string })[]
  assert.deepEqual((await selectedChildren(reviewer.id)).map(one => one.name), ['docs'])
  assert.equal((await selectedChildren(working.id)).length, 2)
  const fork = await d.runtime.forkSession(reviewer.id)
  assert.deepEqual((await selectedChildren(fork.id)).map(one => one.name), ['docs'])
  await reviewer.close()
  const resumed = await d.runtime.resumeSession(reviewer.id, { cwd: d.dir, ...selected })
  assert.deepEqual((await selectedChildren(resumed.id)).filter(one => running(one.pid)).map(one => one.name), ['docs'])
  const none = await d.runtime.createSession({ cwd: d.dir, runtimeServers: [] } as Parameters<typeof d.runtime.createSession>[0])
  assert.equal((await selectedChildren(none.id)).length, 0)
  assert.ok((await selectedChildren(working.id)).every(one => running(one.pid)))
})

test('a Seat keeps the tool servers it opened with across a Reload on the shared process', async (t) => {
  const calls = join(tmpdir(), `hd-native-reload-${randomUUID()}.log`)
  await writeFile(calls, '')
  t.after(() => rm(calls, { force: true }))
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["docs","simulator"]', FAKE_CODEX_PROCESS_CALLS: calls })
  const unfiltered = await d.runtime.createSession({ cwd: d.dir })
  const selected = await d.runtime.createSession({ cwd: d.dir, runtimeServers: ['docs'] })
  const empty = await d.runtime.createSession({ cwd: d.dir, runtimeServers: [] })
  const reloads = async () => (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as { method: string }).filter(one => one.method === 'config/mcpServer/reload')
  await assert.rejects(d.runtime.extensions.reloadMcp(), { message: 'Reload is held by 2 conversations with selected tool servers. Close those conversations, then try Reload again.' })
  assert.equal((await reloads()).length, 0)
  await selected.close()
  await assert.rejects(d.runtime.extensions.reloadMcp(), { message: 'Reload is held by 1 conversation with selected tool servers. Close that conversation, then try Reload again.' })
  assert.equal((await reloads()).length, 0, 'an empty selection also holds Reload')
  await empty.close()
  await d.runtime.extensions.reloadMcp()
  assert.equal((await reloads()).length, 1, 'the last filtered close allows Reload with other conversations open')
  assert.equal(d.runtime.session(unfiltered.id), unfiltered)
  assert.equal(d.runtime.resourceProcessIds().length, 1)
})

test('plugin installation cannot start a new helper on an open filtered Seat', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["docs"]', FAKE_CODEX_INSTALL_MCP: 'plugin-tools' })
  const selected = await d.runtime.createSession({ cwd: d.dir, runtimeServers: ['docs'] })
  const empty = await d.runtime.createSession({ cwd: d.dir, runtimeServers: [] })
  const before = await d.children()
  await assert.rejects(d.runtime.extensions.install('openai-curated', 'spreadsheets'),
    /Install is held by 2 conversations with selected tool servers/)
  assert.deepEqual(await d.children(), before, 'installation never starts a helper on either filtered Seat')
  assert.equal((await d.runtime.extensions.catalog()).plugins.find(plugin => plugin.id === 'spreadsheets@openai-curated')?.installed, false)
  await selected.close()
  await assert.rejects(d.runtime.extensions.install('openai-curated', 'spreadsheets'), /Install is held by 1 conversation/)
  await empty.close()
  await d.runtime.extensions.install('openai-curated', 'spreadsheets')
  assert.equal((await d.runtime.extensions.catalog()).plugins.find(plugin => plugin.id === 'spreadsheets@openai-curated')?.installed, true)
  const resumed = await d.runtime.resumeSession(selected.id, { cwd: d.dir })
  const helpers = (await d.children()).filter(child => child.threadId === resumed.id && running(child.pid)) as (Awaited<ReturnType<typeof d.children>>[number] & { name: string })[]
  // The fake applies installs only to subscribed handles; a reopened filtered
  // Seat must still apply its saved selection against the new configuration.
  assert.deepEqual(helpers.map(child => child.name), ['docs'])
})

/** How a request ended, read rather than left unhandled: the refusal, or nothing when it went through. */
const failure = (pending: Promise<unknown>): Promise<unknown> => pending.then(() => undefined, (error: unknown) => error)

/** A rig whose Codex holds one tool change until `hold` is removed, and writes down each request it reads. */
const heldChange = async (t: TestContext, change: 'FAKE_CODEX_HOLD_MCP_RELOAD' | 'FAKE_CODEX_HOLD_PLUGIN_INSTALL',
  env: Readonly<Record<string, string>> = {}) => {
  const hold = join(tmpdir(), `hd-tool-change-${randomUUID()}.hold`)
  const calls = `${hold}.log`
  await writeFile(calls, '')
  await writeFile(hold, '')
  t.after(async () => { await rm(hold, { force: true }); await rm(calls, { force: true }) })
  const d = await rig(t, 'hold', { [change]: hold, FAKE_CODEX_PROCESS_CALLS: calls, ...env })
  const sent = async () => (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean)
    .map(line => (JSON.parse(line) as { method: string }).method)
  const isHeld = (message: string) => until(() => d.events.some(event => event.type === 'notice' && event.message === message))
  return { d, hold, sent, isHeld }
}

test('an Install asked for while a Reload is held goes out only after the Reload is answered', async (t) => {
  const { d, hold, sent, isHeld } = await heldChange(t, 'FAKE_CODEX_HOLD_MCP_RELOAD')
  const reload = d.runtime.extensions.reloadMcp()
  await isHeld('MCP_RELOAD_HELD')
  const install = d.runtime.extensions.install('official', 'helper')
  // One turn of the loop lets an Install that was not held behind the Reload go
  // out, and the scripted Codex reads in order, so its answer to this read comes
  // after anything sent before it.
  await new Promise(resolve => setImmediate(resolve))
  await d.runtime.extensions.catalog()
  assert.ok(!(await sent()).includes('plugin/install'), 'the Install waits for the Reload in flight')
  await rm(hold)
  await Promise.all([reload, install])
  const order = await sent()
  const answered = order.indexOf('MCP_RELOAD_HELD_REPLIED')
  assert.ok(answered >= 0 && order.indexOf('plugin/install') > answered, 'and goes out after the Reload was answered')
})

test('a tool change that fails does not stop the change queued behind it', async (t) => {
  const { d, hold, sent, isHeld } = await heldChange(t, 'FAKE_CODEX_HOLD_PLUGIN_INSTALL', { FAKE_CODEX_FAIL_PLUGIN_INSTALL: '1' })
  const install = failure(d.runtime.extensions.install('official', 'helper'))
  await isHeld('PLUGIN_INSTALL_HELD')
  const reload = failure(d.runtime.extensions.reloadMcp())
  await rm(hold)
  assert.match(String(await install), /could not be downloaded/, 'the one who asked for the Install is told it failed')
  assert.equal(await reload, undefined, 'the Reload queued behind it still runs')
  assert.ok((await sent()).includes('config/mcpServer/reload'))
})

test('a conversation that opened behind a failed tool change still opens', async (t) => {
  const { d, hold, isHeld } = await heldChange(t, 'FAKE_CODEX_HOLD_PLUGIN_INSTALL', { FAKE_CODEX_FAIL_PLUGIN_INSTALL: '1' })
  const install = failure(d.runtime.extensions.install('official', 'helper'))
  await isHeld('PLUGIN_INSTALL_HELD')
  const opening = d.runtime.createSession({ cwd: d.dir }).then((live) => ({ live }), (error: unknown) => ({ error }))
  await rm(hold)
  assert.match(String(await install), /could not be downloaded/, 'the Install reports its own failure')
  const result = await opening
  assert.ok('live' in result, 'error' in result ? String(result.error) : '')
  await result.live.close()
})

test('no-cwd resume and fork reread native configuration in the source thread folder', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["user"]', FAKE_CODEX_PROJECT_NATIVE_SERVERS: '{"/tmp/native-project":["projonly"]}' })
  const childrenOf = async (id: string) => (await d.children()).filter(one => one.threadId === id && running(one.pid)) as (Awaited<ReturnType<typeof d.children>>[number] & { name: string })[]
  for (const name of ['user', 'projonly']) {
    const source = await d.runtime.createSession({ cwd: '/tmp/native-project', runtimeServers: [name] })
    assert.deepEqual((await childrenOf(source.id)).map(one => one.name), [name])
    await source.close()
    await d.stop()
    await d.runtime.start()
    const resumed = await d.runtime.resumeSession(source.id)
    assert.deepEqual((await childrenOf(resumed.id)).map(one => one.name), [name])
    const fork = await d.runtime.forkSession(source.id)
    assert.deepEqual((await childrenOf(fork.id)).map(one => one.name), [name])
    await resumed.close()
    await fork.close()
  }
})

test('native selection accepts runtime server characters and diagnoses bad characters separately', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const names = ['GitHub', '_local', 'plugin@acme/docs.v2:read-only']
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: JSON.stringify(names) })
  const source = await d.runtime.createSession({ cwd: d.dir, runtimeServers: names })
  assert.deepEqual((await d.children()).filter(one => one.threadId === source.id).map(one => (one as typeof one & { name: string }).name), names)
  await assert.rejects(d.runtime.createSession({ cwd: d.dir, runtimeServers: ['bad$name'] }), /native server names.*letters.*digits/i)
})

test('a detached side review starts only the source Seat native servers', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["docs","simulator"]' })
  const source = await d.runtime.createSession({ cwd: d.dir, runtimeServers: ['docs'] })
  const side = await source.review!({ type: 'uncommitted', delivery: 'detached' })
  assert.ok(side)
  assert.notEqual(side.id, source.id)
  const children = (await d.children()).filter(one => one.threadId === side.id)
  assert.deepEqual(children.map(one => (one as typeof one & { name: string }).name), ['docs'])
})

test('a removed native server refuses reopen with recovery guidance', async (t) => {
  const previousVersion = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previousVersion === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previousVersion })
  const d = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["docs","simulator"]' })
  const source = await d.runtime.createSession({ cwd: d.dir, runtimeServers: ['docs'] })
  await source.close()
  // A fresh process has no remembered selection; the host supplies the frozen list.
  const changed = await rig(t, 'hold', { FAKE_CODEX_NATIVE_SERVERS: '["simulator"]' })
  await assert.rejects(changed.runtime.resumeSession(source.id, { cwd: d.dir, runtimeServers: ['docs'] }),
    /No native server named docs is configured here\. Restore the server or start a new Seat\./)
  assert.equal((await changed.children()).length, 0, 'a failed reopen never starts default helpers')
})

test('resource observations track only live control and conversation roots without restarting', async (t) => {
  const d = await rig(t)
  const opened = await d.runtime.createSession({ cwd: d.dir })
  assert.deepEqual(new Set(d.runtime.resourceProcessIds()), new Set(await d.servers()))
  await opened.close()
  assert.equal(d.runtime.resourceProcessIds().length, 1)
  await d.stop()
  assert.deepEqual(d.runtime.resourceProcessIds(), [])
  assert.equal(d.runtime.health().state, 'idle')
})

test('retired Codex resume cannot publish a late thread and keeps a sibling alive', async t => {
  const hold = join(tmpdir(), `hd-resume-retire-${process.pid}.hold`)
  t.after(() => rm(hold, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_THREAD_OPEN: hold })
  const old = await d.runtime.createSession({ cwd: d.dir }), sibling = await d.runtime.createSession({ cwd: d.dir })
  await old.close(); await writeFile(hold, '')
  const owner = d.runtime.resumeOwner(old.id)
  const attempt = d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner)
  const refused = assert.rejects(attempt.result, /given up|retired/)
  await until(() => d.events.some(event => event.type === 'notice' && event.message === 'THREAD_OPEN_HELD'))
  const retirement = attempt.retire({ published: false })
  await rm(hold); await refused
  assert.equal(d.runtime.session(old.id), undefined)
  assert.equal(d.runtime.session(sibling.id), sibling)
  await d.runtime.dispose(); await retirement
})

test('an open Codex refused is over at once, and the conversation opens again in the same process', async t => {
  const archived = join(tmpdir(), `hd-resume-refused-${process.pid}.archived`)
  t.after(() => rm(archived, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_ARCHIVED: archived })
  const old = await d.runtime.createSession({ cwd: d.dir }), sibling = await d.runtime.createSession({ cwd: d.dir })
  await old.close(); await writeFile(archived, '')
  const owner = d.runtime.resumeOwner(old.id), before = await d.servers()
  const attempt = d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner)
  await assert.rejects(attempt.result, (error: Error) => error instanceof SessionArchivedError && !/codex unarchive/.test(error.message))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([attempt.retire({ published: false }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the refused open never ended')), 1000) })])
  } finally { clearTimeout(timer) }
  assert.equal(d.runtime.resumeOwner(old.id), owner, 'the process, and so its owner, is the same')
  await rm(archived)
  const reopened = await d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner).result
  assert.equal(reopened.id, old.id)
  assert.equal(d.runtime.session(sibling.id), sibling)
  assert.deepEqual(await d.servers(), before)
})

test('retirement preserves events from an already published Codex handle', async t => {
  const d = await rig(t, 'hold', released), old = await d.runtime.createSession({ cwd: d.dir })
  await old.close()
  const owner = d.runtime.resumeOwner(old.id), attempt = d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner)
  const live = await attempt.result, retirement = attempt.retire({ published: true })
  await live.send([{ type: 'text', text: 'keep working' }])
  await until(() => d.events.some(event => event.type === 'turn/started' && event.sessionId === live.id))
  await d.runtime.dispose(); await retirement
})

for (const maxRestarts of [5, 0]) test(`Codex owner death is reported after app-server exit with ${maxRestarts} restarts`, async t => {
  const d = await rig(t, 'hold', released, maxRestarts), id = sessionId('owner-death')
  const owner = d.runtime.resumeOwner(id), deaths: object[] = []
  d.runtime.onResumeOwnerDied(value => deaths.push(value))
  const [pid] = await d.servers()
  assert.ok(pid)
  process.kill(pid, 'SIGTERM')
  await until(() => deaths.includes(owner))
  assert.notEqual(d.runtime.resumeOwner(id), owner)
})

test('idle stop retires the exact abandoned Codex resume owner and a new process reopens the same thread', async t => {
  const hold = join(tmpdir(), `hd-resume-idle-owner-${process.pid}.hold`)
  t.after(() => rm(hold, { force: true }))
  const d = await rig(t, 'hold', { FAKE_CODEX_HOLD_THREAD_OPEN: hold })
  const old = await d.runtime.createSession({ cwd: d.dir }), sibling = await d.runtime.createSession({ cwd: d.dir })
  await old.close(); await writeFile(hold, '')
  const owner = d.runtime.resumeOwner(old.id), deaths = new Map<object, unknown>()
  d.runtime.onResumeOwnerDied((value, release) => { deaths.set(value, release) })
  const attempt = d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner)
  const refused = assert.rejects(attempt.result, /given up|retired/)
  await until(() => d.events.some(event => event.type === 'notice' && event.message === 'THREAD_OPEN_HELD'))
  const retirement = attempt.retire({ published: false })
  await rm(hold); await refused
  assert.equal(await d.runtime.stopForIdle(), false, 'a live sibling prevents idle stop')
  assert.equal(d.runtime.session(sibling.id), sibling)
  await sibling.close()
  await until(() => d.runtime.canStopForIdle())
  const [oldPid] = await d.servers()
  assert.equal(await d.runtime.stopForIdle(), true)
  assert.deepEqual(deaths.get(owner), { sessionId: old.id }, 'confirmed idle release names the exact retired conversation')
  await retirement
  await d.runtime.start()
  const next = d.runtime.resumeOwner(old.id)
  assert.notEqual(next, owner)
  const reopened = await d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, next).result
  assert.equal(reopened.id, old.id)
  const pids = await d.servers()
  assert.ok(pids.at(-1) !== oldPid, 'the reopen uses a new process')
})

test('Codex idle-stop death notifications cannot retire a replacement owner created reentrantly', async t => {
  const d = await rig(t), id = sessionId('idle-replacement'), owner = d.runtime.resumeOwner(id), deaths: object[] = []
  let replacement: object | undefined
  d.runtime.onResumeOwnerDied(value => { deaths.push(value); if (value === owner) replacement = d.runtime.resumeOwner(id) })
  assert.equal(await d.runtime.stopForIdle(), true)
  assert.ok(replacement)
  assert.notEqual(replacement, owner)
  assert.deepEqual(deaths, [owner])
  assert.equal(d.runtime.resumeOwner(id), replacement)
})

test('Codex idle-stop snapshot failure does not report owner death', async t => {
  const d = await rig(t), id = sessionId('idle-failed'), owner = d.runtime.resumeOwner(id), deaths: object[] = []
  d.runtime.onResumeOwnerDied(value => deaths.push(value))
  t.mock.method(d.runtime, 'listModels', async () => { throw new Error('synthetic snapshot failure') })
  await assert.rejects(d.runtime.stopForIdle(), /synthetic snapshot failure/)
  assert.deepEqual(deaths, [])
  assert.equal(d.runtime.resumeOwner(id), owner)
  assert.equal(d.runtime.health().state, 'ready')
})

test('shared Codex resume retires without taking ownership or suppressing its live events', async t => {
  const d = await rig(t, 'hold', released), live = await d.runtime.createSession({ cwd: d.dir })
  const owner = d.runtime.resumeOwner(live.id), attempt = d.runtime.beginResumeAttempt(live.id, { cwd: d.dir }, owner)
  assert.equal(await attempt.result, live)
  let retired = false
  void attempt.retire({ published: false }).then(() => { retired = true })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(retired, true, 'a shared, effect-free attempt retires without process death')
  assert.equal(attempt.ownsHandle?.(live), false)
  await live.send([{ type: 'text', text: 'still live' }])
  await until(() => d.events.some(event => event.type === 'turn/started' && event.sessionId === live.id))
  assert.equal(d.runtime.session(live.id), live)
})

test('fresh Codex resume attests only the exact new handle', async t => {
  const d = await rig(t, 'hold', released), old = await d.runtime.createSession({ cwd: d.dir })
  const sibling = await d.runtime.createSession({ cwd: d.dir })
  await old.close()
  const owner = d.runtime.resumeOwner(old.id), attempt = d.runtime.beginResumeAttempt(old.id, { cwd: d.dir }, owner)
  const live = await attempt.result
  assert.equal(attempt.ownsHandle?.(live), true)
  assert.equal(attempt.ownsHandle?.(sibling), false)
  assert.equal(attempt.ownsHandle?.(old), false)
})

test('Codex retirement before any peer effect leaves a shared handle live', async t => {
  const d = await rig(t, 'hold', released), live = await d.runtime.createSession({ cwd: d.dir })
  const owner = d.runtime.resumeOwner(live.id), attempt = d.runtime.beginResumeAttempt(live.id, { cwd: d.dir }, owner)
  const rejected = assert.rejects(attempt.result, /given up/)
  await attempt.retire({ published: false })
  await rejected
  const next = d.runtime.beginResumeAttempt(live.id, { cwd: d.dir }, owner)
  assert.equal(await next.result, live)
  assert.equal(next.ownsHandle?.(live), false)
  await live.send([{ type: 'text', text: 'still live' }])
  await until(() => d.events.some(event => event.type === 'turn/started' && event.sessionId === live.id))
})
