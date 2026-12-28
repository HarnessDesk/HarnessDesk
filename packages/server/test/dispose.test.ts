import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  approvalId,
  runtimeId,
  type CatalogRefresh,
  type RuntimeId,
  type Session,
} from '@harnessdesk/protocol'

import { Host, Logger, StateStore } from '../src/index.js'
import { ProvenancePlane } from '../src/provenance/plane.js'
import { RefObserver } from '../src/provenance/observer.js'
import { EvidenceStore } from '../src/evidence/store.js'
import type { EvidencePlane } from '../src/evidence/plane.js'
import { Team } from '../src/team.js'
import { SessionIndex } from '../src/session-index.js'
import { TranscriptStore } from '../src/transcripts.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { shippedAgentsCopy } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'
import { WORK } from './fixtures/work-folder.js'

/**
 * The quit reaches every runtime before a catalogue re-read can resume.
 *
 * `AcpRuntime` and `CodexRuntime` each refuse to spawn once disposed, and both
 * refusals rest on one claim about the host that neither adapter can check
 * from where it stands: that by the time a re-read parked mid-restart wakes
 * up, `dispose()` has already run on the runtime it is about to restart.
 * `Host.dispose()` disposes runtimes with `Promise.all(map(…))`, and the flag
 * each adapter sets is written before its first `await` — so the claim is that
 * `map` gets every `dispose()` to its first yield before any parked work is
 * let go. That is the seam the adapters' guards are bolted to, and this is the
 * only test that stands on both sides of it.
 *
 * The refusal itself belongs to the adapters and is pinned there, against real
 * process families — `adapter-acp/test/dispose.test.ts` and
 * `adapter-codex/test/dispose.test.ts`. What is proved here is the ordering
 * they depend on, through the real refresher, the real wire method and the
 * real `Host.dispose()`, with nothing of the runtime faked but the agent.
 */

const silent = new Logger('test', { level: 'error', console: false })

test('a failed main-checkout admission does not orphan an already admitted worktree observer', async t => {
  const repo = await makeRepo()
  const base = await repo.commitTree(null, { one: 'synthetic base\n' }, 'Synthetic initial commit')
  await repo.git('update-ref', 'refs/heads/main', base)
  const checkout = join(repo.dir, '..', 'a-checkout')
  await repo.git('worktree', 'add', '--detach', checkout, base)
  const store = new EvidenceStore(join(repo.stateDir, 'evidence'))
  const plane = new ProvenancePlane({
    evidence: { store, seats: { byId: () => null } } as unknown as EvidencePlane,
    stateDir: repo.stateDir, projects: () => [checkout, repo.dir], push: () => {}, log: () => {},
  })
  const opened = new Set<RefObserver>()
  const closed = new Set<RefObserver>()
  const start = RefObserver.prototype.start
  const close = RefObserver.prototype.close
  t.mock.method(RefObserver.prototype, 'start', async function (this: RefObserver, ...args: Parameters<RefObserver['start']>) {
    opened.add(this)
    await start.apply(this, args)
    // The linked checkout is admitted first. Make the main checkout's next
    // admission fail after the observer exists, without racing filesystem timing.
    await fs.rename(repo.dir, `${repo.dir}-moved`)
  })
  t.mock.method(RefObserver.prototype, 'close', async function (this: RefObserver) {
    closed.add(this)
    await close.call(this)
  })
  try {
    await plane.start()
    await plane.backup() // Joins the queued registration of both roots.
    assert.equal(opened.size, 1)
    await plane.close()
    assert.deepEqual(closed, opened, 'every admitted observer belongs to the quit, even after another root fails')
  } finally {
    await plane.close()
    // A failing regression must still close the orphan it exposed.
    for (const observer of opened) await close.call(observer)
  }
})

/**
 * An agent whose catalogue re-read parks, and which keeps the two adapters'
 * bargain: the disposed flag is written before `dispose()`'s first `await`,
 * and a start after that is refused rather than quietly skipped.
 */
class RestartingRuntime extends FakeRuntime {
  starts = 0
  /** Whether `dispose()` had already run when the parked re-read woke. */
  quitFirst: boolean | null = null
  disposed = false
  /** Set by a test that wants this runtime's shutdown to fail. */
  disposeThrows = false
  #disposed = false
  #open: () => void = () => undefined
  #arrived: () => void = () => undefined
  readonly parked: Promise<void>

  constructor(info: { id: RuntimeId; name: string }) {
    super(info)
    this.parked = new Promise<void>((resolve) => {
      this.#arrived = resolve
    })
  }

  override async start(): Promise<void> {
    if (this.#disposed) throw new Error(`${this.info.name} has been shut down.`)
    this.starts += 1
    await super.start()
  }

  override async dispose(): Promise<void> {
    // Before the first `await`, as both real adapters do.
    this.#disposed = true
    this.disposed = true
    if (this.disposeThrows) throw new Error('this runtime will not go quietly')
    await super.dispose()
  }

  /** The refresher's door: an ACP agent re-reads by stopping and starting. */
  async refreshCatalog(): Promise<CatalogRefresh> {
    const held = new Promise<void>((resolve) => {
      this.#open = resolve
    })
    this.#arrived()
    await held
    // Waking on the far side of the quit, which is the whole scenario.
    this.quitFirst = this.#disposed
    await this.start()
    return { refreshed: true }
  }

  release(): void {
    this.#open()
  }
}

const hostWith = async (t: TestContext, runtimes: readonly RestartingRuntime[]) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    startTimeoutMs: 2_000,
    // The timer is off; this drives the refresher through its wire method
    // instead, so the tick is arranged rather than waited for.
    catalogRefreshMs: 0,
  })
  for (const runtime of runtimes) host.register(runtime as never)
  return { host, stateDir }
}

/**
 * Released *during* the quit, not after it.
 *
 * The first version of this test awaited the whole of `host.dispose()` before
 * letting the parked re-read go, which all three reviewers of round two said
 * the same thing about: it proves only that a runtime disposed in the past is
 * still disposed in the future. The teardown's own awaits — terminals,
 * transcripts, gateways — were the gap, and nothing stood in it.
 *
 * So the release happens on `dispose()`'s first yield. `dispose()` runs
 * synchronously as far as its first `await` and then hands control back here;
 * that is the exact moment a parked re-read would wake in production, and it
 * is reached by construction rather than by timing.
 *
 * Two runtimes, and the parked one is the last registered. `Promise.all` over
 * `map` is only worth claiming if `map` reaches every runtime before any of
 * them yields — with one runtime that claim cannot fail.
 */
test('a re-read that wakes inside the quit finds its runtime already disposed', async (t) => {
  const first = new RestartingRuntime({ id: runtimeId('fake'), name: 'Fake' })
  const last = new RestartingRuntime({ id: runtimeId('fake-two'), name: 'Fake Two' })
  const { host, stateDir } = await hostWith(t, [first, last])
  await host.start()
  // Launch starts only the default in the background; these are two live agents.
  for (const runtime of [first, last]) {
    await host.call('session/create', { runtime: runtime.info.id, options: { cwd: stateDir } })
  }
  assert.deepEqual([first.starts, last.starts], [1, 1], 'both up once')

  const refresh = host.call('runtime/refreshCatalog', { runtime: last.info.id })
  await last.parked

  const quitting = host.dispose()
  // The first yield of the teardown. Nothing waits for the re-read — a check
  // that has reached the agent is unbounded — so being armed before this is
  // the only thing between it and a spawn.
  last.release()
  await quitting
  const result = await refresh

  assert.equal(last.quitFirst, true, 'the quit had reached it before its re-read woke')
  assert.equal(last.starts, 1, 'so nothing was started inside the quit')
  assert.equal(first.starts, 1, 'and the runtime registered ahead of it is untouched')
  // The refresher never throws; the reason is where the truth is.
  assert.equal(result.refreshed, false)
  assert.match(result.reason ?? '', /has been shut down/)
})

/** And a runtime whose shutdown throws does not abandon the rest of the quit. */
test('one runtime that will not shut down cleanly does not strand the others', async (t) => {
  const angry = new RestartingRuntime({ id: runtimeId('angry'), name: 'Angry' })
  angry.disposeThrows = true
  const calm = new RestartingRuntime({ id: runtimeId('calm'), name: 'Calm' })
  const { host } = await hostWith(t, [angry, calm])
  await host.start()

  await host.dispose()

  assert.equal(calm.disposed, true, 'the runtime behind the throwing one was still disposed')
})

/**
 * What `dispose()` has to mean.
 *
 * Every writer the host owns is fed from the event fan-out, which must not
 * wait on a disk — so each one queues and returns, and the quit is the only
 * place their queues are drained. A quit that drains all but one is not a
 * slower quit; it is a quit that lies. The entries this one used to drop were
 * the last of a session, which is the half a diagnostics bundle taken after a
 * quit is collected *for*, and on CI it was a hook removing a state directory
 * that `audit.ndjson` reappeared inside a moment later — ENOTEMPTY, in
 * whichever test happened to be last.
 */
test('the quit waits out the writers, so what was recorded is on disk when it resolves', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-audit-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const runtime = new FakeRuntime()
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    catalogRefreshMs: 0,
  })
  host.register(runtime)
  await host.start()

  // Two entries the log keeps: a session opening, and an approval answered.
  const session = (await host.call('session/create', {
    runtime: FAKE_RUNTIME_ID,
    options: { cwd: WORK },
  })) as Session
  const live = runtime.sessions.get(session.id) as FakeSession
  const asked = approvalId('ap-a')
  const answered = live.askApproval(asked)
  await host.call('approval/respond', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    approvalId: asked,
    decision: { type: 'option', optionId: 'opt-0' },
  })
  await answered

  await host.dispose()

  /* Read synchronously, and immediately. Every `await` here would hand the
     loop back and let a queue the quit failed to drain finish behind the
     test's back — which is what made this pass while the runner it is written
     for was failing. */
  const kinds = readFileSync(join(stateDir, 'audit.ndjson'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { kind: string }).kind)
  assert.deepEqual(kinds, ['session/started', 'approval/decided'])
})

/**
 * Provenance deliberately starts outside the interactive launch path, but its
 * state work still belongs to the host that started it. A quit which resolves
 * while that startup is parked lets a following test remove the state folder
 * before the observer and its journal have joined the teardown.
 */
test('the quit owns a provenance startup before its state directory can be removed', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-provenance-'))
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    catalogRefreshMs: 0,
  })
  host.register(new FakeRuntime())
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  let arrived: () => void = () => undefined
  const reading = new Promise<void>((resolve) => { arrived = resolve })
  let continueQuit: () => void = () => undefined
  const afterTeamFlush = new Promise<void>((resolve) => { continueQuit = resolve })
  let teamFlushed: () => void = () => undefined
  const atProvenanceBoundary = new Promise<void>((resolve) => { teamFlushed = resolve })
  let provenanceCloseCalled = false
  const originalRead = fs.readFile
  t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]).endsWith('provenance-preferences.json')) {
      arrived()
      await gate
    }
    return originalRead(...args)
  })
  const originalTeamFlush = Team.prototype.flush
  t.mock.method(Team.prototype, 'flush', async function (this: Team) {
    await originalTeamFlush.call(this)
    teamFlushed()
    await afterTeamFlush
  })
  const originalProvenanceClose = ProvenancePlane.prototype.close
  t.mock.method(ProvenancePlane.prototype, 'close', async function (this: ProvenancePlane) {
    provenanceCloseCalled = true
    await originalProvenanceClose.call(this)
  })

  await host.start()
  await reading
  const quitting = host.dispose()
  await atProvenanceBoundary
  continueQuit()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(provenanceCloseCalled, false, 'the detached provenance startup still belongs to this quit')

  release()
  await quitting
  await rm(stateDir, { recursive: true, force: true })
  assert.equal(existsSync(stateDir), false, 'nothing the disposed host owns can recreate its state directory')
})

/**
 * F6 of the Task 8 fix: a quit that lands while `start()` is still working
 * through its own awaits (state, rooms, flow runs, names — every one of them
 * a yield a quit can land in) must never leave a roster watch made after
 * `dispose()` has already run. `start()` guards making one on `#disposed`,
 * read at the one place the watch is about to be made; the plainest way to
 * land a quit before that read, without racing real timing, is to dispose
 * before `start()` is ever called; a disposed host's own `#disposed` reads no
 * differently whichever came first, so this is the same guard a quit reaching
 * mid-`start()` depends on, exercised without a probabilistic race.
 */
test('a host disposed before start() ever runs makes no roster watch', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-watch-'))
  const host = new Host({
    logger: silent,
    state: new StateStore(join(stateDir, 'state.json')),
    catalogRefreshMs: 0,
    // Counted below: a copy, so no edit to the real shipped folder can be one.
    builtinAgents: await shippedAgentsCopy(),
  })
  const pushed: unknown[] = []
  host.addBroadcaster((notification) => pushed.push(notification))

  await host.dispose()
  await host.start()
  // Dispose before removing the folder it wrote into: removing first races
  // the host's own writes and can leave later hooks unrun (#868).
  t.after(() => host.dispose())
  t.after(() => rm(stateDir, { recursive: true, force: true }))

  // If a watch had been made anyway, this is exactly what it exists to notice.
  await mkdir(join(stateDir, 'agents', 'scout'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'scout', 'AGENT.md'), '---\nname: Scout\n---\nLook.\n')
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.deepEqual(
    pushed.filter((one) => typeof one === 'object' && one !== null && 'method' in one && (one as { method: unknown }).method === 'agent/changed'),
    [],
    'a host disposed before start() ever ran made no watch to notice this',
  )
})

test('session observations before start do not schedule worktree inventory reads', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-inventory-'))
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), catalogRefreshMs: 0 })
  t.after(async () => { await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  const original = SessionIndex.prototype.worktree
  let reads = 0
  t.mock.method(SessionIndex.prototype, 'worktree', function (this: SessionIndex, ...args: Parameters<SessionIndex['worktree']>) {
    reads++
    return original.apply(this, args)
  })
  await runtime.createSession({ cwd: stateDir })
  assert.equal(reads, 0)
})

test('the quit waits for a removal sweep parked during startup before closing its database', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'hd-dispose-sweep-'))
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), catalogRefreshMs: 0 })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let arrive!: () => void
  const parked = new Promise<void>(resolve => { arrive = resolve })
  t.after(async () => { release(); await host.dispose(); await rm(stateDir, { recursive: true, force: true }) })
  const original = TranscriptStore.prototype.sweepRemoved
  t.mock.method(TranscriptStore.prototype, 'sweepRemoved', async function (this: TranscriptStore, before: number) {
    arrive()
    await gate
    await original.call(this, before)
  })
  const starting = host.start()
  await parked
  let closed = false
  const quitting = host.dispose().then(() => { closed = true })
  // Join the quit at its database boundary without a timing assumption.
  const indexClosed = new Promise<void>(resolve => {
    const close = SessionIndex.prototype.close
    t.mock.method(SessionIndex.prototype, 'close', function (this: SessionIndex) { close.call(this); resolve() })
  })
  // A correct quit waits here; release from the next event-loop turn.
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(closed, false)
  release()
  await Promise.all([starting, quitting, indexClosed])
})
