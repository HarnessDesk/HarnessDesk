import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { EvidenceRecord } from '@harnessdesk/protocol'
import { Observer } from '../src/evidence/observe.js'
import { EvidencePlane } from '../src/evidence/plane.js'
import { canonical } from '../src/evidence/revision.js'
import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { Flows } from '../src/flows.js'
import { GoalPlane } from '../src/goals/plane.js'
import { GoalStore } from '../src/goals/store.js'
import { evidenceDesk, makeRepo } from './fixtures/evidence-desk.js'
import { goal, intent, seat } from './fixtures/goals.js'
import { tempDir } from './scratch.js'

// A Team with a Run has its facts asked for a second way, for what the phone says of the Run.
for (const withRuns of [false, true]) test(`the phone keeps every Team’s check result visible as its Work list refreshes, ${withRuns ? 'each with a Run' : 'none with a Run'}`, async t => {
  const repo = await makeRepo()
  const project = await canonical(repo.dir)
  const stateDir = tempDir('hd-phone-team-list-')
  const checkout = join(stateDir, 'checkout')
  await repo.git('worktree', 'add', '-qb', 'team-work', checkout)
  const at = await repo.git('rev-parse', 'HEAD')
  const goals = new GoalStore(stateDir)
  await mkdir(goals.directory)
  await mkdir(join(stateDir, 'cache'))
  await writeFile(join(stateDir, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  const teamIds = Array.from({ length: 30 }, (_, i) => `team-${i + 1}`)
  for (const [i, id] of teamIds.entries()) {
    await goals.save({ version: 1, goal: goal(id, { root: project, cwd: i % 2 === 0 ? project : checkout, sentence: `Build part ${i + 1}`, updatedAt: i + 2 }),
      board: { nextIntent: 16, messaging: true, channel: [], intents: Array.from({ length: 15 }, (_, card) =>
        intent(card + 1, { state: card === 0 ? 'done' : 'open' })) }, citations: [], receipt: null, operation: null }, null)
  }
  const record = (n: number, exit: number): EvidenceRecord => ({
    id: `check-${n}`, card: { board: teamIds[n % 3]!, id: 1 }, seat: null, round: null, posted: null, observedAt: n + 1,
    checkout: { cwd: checkout, branch: 'team-work' },
    fact: { kind: 'check', name: 'verify', run: 'node --version', exit, timedOut: false, at, dirty: false, tail: '' },
  })
  const store = new EvidenceStore(join(stateDir, 'evidence'))
  const recordCount = 3000
  await store.append(project, 'evidence', Array.from({ length: recordCount }, (_, n) =>
    ({ type: 'evidence', record: record(n, n % 3 === 1 ? 1 : 0) })))
  await appendFile(join(store.folderOf(project), 'evidence.ndjson'), '{broken\n')
  // Isolate the list computation from background branch observations, as when those observations are throttled.
  t.mock.method(Observer.prototype, 'take', () => false)
  const { host } = await evidenceDesk(t, { libraryHome: join(stateDir, 'library') }, { stateDir, repo })
  if (withRuns) t.mock.method(Flows.prototype, 'executionsFor', (goal: string) => [{ id: `run-${goal}`, goal, state: 'running', rounds: [], operations: [],
    reason: null, startedAt: 1, document: { format: 'agents', flow: { name: 'Plan', roles: [], rounds: [] } } }])

  // Count the request's reads while startup work and background refreshes can still finish independently.
  const measuring = new AsyncLocalStorage<{ reads: number; cardVisits: number }>()
  const read = EvidenceStore.prototype.read
  t.mock.method(EvidenceStore.prototype, 'read', async function (this: EvidenceStore, ...args: Parameters<EvidenceStore['read']>) {
    const count = measuring.getStore()
    const result = await read.apply(this, args)
    if (!count || args[0] !== project || args[1] !== 'evidence') return result
    count.reads++
    for (const line of result.lines) {
      if (line.type !== 'evidence') continue
      const card = line.record.card
      Object.defineProperty(line.record, 'card', { get: () => { count.cardVisits++; return card } })
    }
    return result
  })
  const snapshot = () => host.call('workspace/read', {})
  const firstCost = { reads: 0, cardVisits: 0 }
  const first = await measuring.run(firstCost, snapshot)
  const row = (items: typeof first.items, id: string) => items.find(item => item.id === id)
  assert.equal(first.items.filter(item => item.kind === 'team').length, 30)
  assert.equal(row(first.items, 'team-1')?.phase, 'running')
  assert.equal(row(first.items, 'team-2')?.phase, 'needsYou')
  assert.equal(row(first.items, 'team-4')?.phase, 'running')

  // Compare the serialized rows with independent Team detail reads over the same ledger.
  const list = t.mock.method(GoalPlane.prototype, 'list', async function (this: GoalPlane, root?: string) {
    return Promise.all(this.store.list().filter(one => root === undefined || one.goal.root === root).map(one => this.view(one.goal.id)))
  })
  const individual = await snapshot()
  list.mock.restore()
  assert.equal(JSON.stringify(first.items), JSON.stringify(individual.items))
  assert.equal(firstCost.reads, 1, 'one ledger read for the Work list and its usage and Lead projections')
  // Each Run still picks its own facts out of the one copy that was read.
  if (!withRuns) assert.ok(firstCost.cardVisits <= 5 * recordCount, `linear scan, visited ${firstCost.cardVisits} record card fields`)

  const desktopCost = { reads: 0, cardVisits: 0 }
  const desktop = await measuring.run(desktopCost, () => host.call('goal/list', {}))
  assert.equal(desktop.length, 30)
  assert.equal(desktopCost.reads, 1)
  assert.ok(desktopCost.cardVisits <= 5 * recordCount)

  await store.append(project, 'evidence', [{ type: 'evidence', record: record(recordCount, 1) }])
  const nextCost = { reads: 0, cardVisits: 0 }
  const next = await measuring.run(nextCost, snapshot)
  assert.equal(row(next.items, 'team-1')?.phase, 'needsYou')
  assert.equal(row(next.items, 'team-3')?.phase, 'running')
  assert.equal(nextCost.reads, 1)
  if (!withRuns) assert.ok(nextCost.cardVisits <= 5 * (recordCount + 1))
})

const check = (n: number, board: string, exit: number, at: string, cwd: string): EvidenceRecord => ({
  id: `check-${n}`, card: { board, id: 2 }, seat: null, round: null, posted: null, observedAt: Date.now() + n,
  checkout: { cwd, branch: 'team-work' },
  fact: { kind: 'check', name: 'verify', run: 'node --version', exit, timedOut: false, at, dirty: false, tail: '' },
})

test('a check that fails while a refresh waits on an agent shows in that refresh and in the next', async t => {
  const repo = await makeRepo()
  const project = await canonical(repo.dir)
  const stateDir = tempDir('hd-phone-run-fresh-')
  const checkout = join(stateDir, 'checkout')
  await repo.git('worktree', 'add', '-qb', 'team-work', checkout)
  const at = await repo.git('rev-parse', 'HEAD')
  const goals = new GoalStore(stateDir)
  await mkdir(goals.directory)
  await mkdir(join(stateDir, 'cache'))
  await writeFile(join(stateDir, 'cache', 'model-pricing.json'), JSON.stringify({ fetchedAt: Date.now(), catalogue: {} }))
  await goals.save({ version: 1, goal: goal('team-1', { root: project, cwd: project, sentence: 'Build it' }),
    board: { nextIntent: 3, messaging: true, channel: [], intents: [intent(1, { state: 'done', outcome: 'done' }), intent(2, { state: 'done', outcome: 'passed' })] },
    citations: [], receipt: null, operation: null }, null)
  await new EvidenceStore(join(stateDir, 'evidence')).append(project, 'evidence', [{ type: 'evidence', record: check(1, 'team-1', 0, at, checkout) }])
  t.mock.method(Observer.prototype, 'take', () => false)
  const byId = SeatBook.prototype.byId
  t.mock.method(SeatBook.prototype, 'byId', function (this: SeatBook, id: string) {
    return id === 'w1' ? seat('w1', { board: 'team-1', role: 'writer', checkout: { project, cwd: checkout, branch: 'team-work', head: '0'.repeat(40) } }) : byId.call(this, id)
  })
  // The desk's own store, through which everything on this desk writes.
  let desk: EvidenceStore | undefined
  let looked = () => {}
  const read = EvidenceStore.prototype.read
  t.mock.method(EvidenceStore.prototype, 'read', async function (this: EvidenceStore, ...args: Parameters<EvidenceStore['read']>) {
    const result = await read.apply(this, args)
    if (args[0] === project && args[1] === 'evidence') { desk = this; looked() }
    return result
  })
  const { host, runtime } = await evidenceDesk(t, { libraryHome: join(stateDir, 'library') }, { stateDir, repo })
  t.mock.method(Flows.prototype, 'executionsFor', (of: string) => [{ id: `run-${of}`, goal: of, state: 'settled', operations: [], reason: null, startedAt: 1,
    end: { kind: 'complete' }, rounds: [{ n: 1, role: 'writer', cards: [1], seats: ['w1'], state: 'closed', evidence: [] },
      { n: 2, role: 'verify', cards: [2], seats: [], state: 'closed', evidence: [] }],
    document: { format: 'agents', flow: { name: 'Plan', seed: { role: 'writer', outcomes: ['done'] },
      rules: [{ on: 'writer', when: { outcome: 'done' }, then: { role: 'verify' } }],
      roles: [{ id: 'writer', kind: 'agent', grant: 'write', uses: [], seats: [], count: 1, outcomes: ['done'], independentOf: [] },
        { id: 'verify', kind: 'check', check: { run: 'node --version', exits: { 0: 'passed' }, otherwise: 'failed' } }] } } }])
  // An agent that is slow to say its models, as one still starting is.
  let hold: Promise<void> | null = null
  const list = runtime.listModels.bind(runtime)
  runtime.listModels = async () => { if (hold) await hold; return list() }
  const run = async () => (await host.call('workspace/read', {})).items.find(item => item.id === 'team-1')?.team?.run?.state

  assert.equal(await run(), 'done')
  let answer = () => {}
  hold = new Promise<void>(resolve => { answer = resolve })
  const early = new Promise<void>(resolve => { looked = resolve })
  const waiting = run()
  await early
  await desk!.append(project, 'evidence', [{ type: 'evidence', record: check(2, 'team-1', 1, at, checkout) }])
  hold = null
  answer()
  assert.equal(await waiting, 'checks-failed', 'written under the refresh, before it asked for the Run')
  assert.equal(await run(), 'checks-failed', 'asked right after')
})

test('a read a list shares is not used again once something is written under it', async t => {
  const repo = await makeRepo()
  const project = await canonical(repo.dir)
  const stateDir = tempDir('hd-shared-read-')
  const boards = Object.fromEntries(['a', 'b'].map(id => [id, goal(id, { root: project, cwd: project })]))
  const plane = new EvidencePlane({ dir: join(stateDir, 'evidence'), seenFile: join(stateDir, 'seen.json') }, {
    board: (room: string) => ({ ...boards[room]!, intents: [] }), cwdOf: () => null, log: () => {}, seatWords: () => null,
  } as unknown as ConstructorParameters<typeof EvidencePlane>[1])
  t.after(() => plane.close())
  await plane.store.append(project, 'evidence', [{ type: 'evidence', record: check(1, 'a', 0, '1'.repeat(40), repo.dir) }])
  const read = t.mock.method(plane.store, 'read')
  await plane.withOneRead(async () => {
    const board = plane.boardReader()
    await board('a')
    assert.equal((await plane.recordsForGoal('a')).length, 1)
    assert.equal(read.mock.callCount(), 1, 'nothing written: one read')
    await plane.store.append(project, 'evidence', [{ type: 'evidence', record: check(2, 'b', 1, '1'.repeat(40), repo.dir) }])
    assert.deepEqual((await plane.recordsForGoal('b')).map(one => one.id), ['check-2'])
    assert.deepEqual((await board('b')).cards.flatMap(one => one.facts.map(fact => fact.record.id)), ['check-2'])
    assert.equal(read.mock.callCount(), 2, 'read again once, and shared again')
  })
})

