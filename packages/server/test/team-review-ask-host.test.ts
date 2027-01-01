import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setTeamEngine } from '@harnessdesk/cordis-host'
import { teamPlugin } from '@harnessdesk/plugins'
import {
  cardReview, evidenceForCard, placeCard, sessionId,
  type BoardEvidence, type GoalView, type SeatRecord,
} from '@harnessdesk/protocol'

import { GatedRegistry } from '../src/ceilings/gate.js'
import { Host, StateStore } from '../src/index.js'
import { makeRepo, until, type Repo } from './fixtures/evidence-desk.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * The same on a whole desk: Agents read from their files, commits in a real
 * repository, and every tool called through the gate that holds each Seat to
 * what it may do.
 */

/** A repository nobody has committed in yet. */
const unborn = async (): Promise<Repo> => {
  const repo = await makeRepo('hd-team-ask-unborn-')
  await repo.git('update-ref', '-d', 'HEAD')
  await repo.git('rm', '-q', '-r', '--cached', '.')
  await rm(join(repo.dir, '.git', 'logs'), { recursive: true, force: true })
  return repo
}

const desk = async (t: TestContext, at: { readonly repo?: Repo; readonly stateDir?: string; readonly goal?: string } = {}) => {
  const repo = at.repo ?? await makeRepo('hd-team-ask-')
  const stateDir = at.stateDir ?? tempDir('hd-team-ask-state-')
  const agent = async (id: string, name: string, front: string): Promise<void> => {
    await mkdir(join(stateDir, 'agents', id), { recursive: true })
    await writeFile(join(stateDir, 'agents', id, 'AGENT.md'), `---\nname: ${name}\n${front}\nprefer: [fake]\n---\nDo your part.\n`)
  }
  await agent('writer', 'Implementer', 'ceiling: edit\nproduces: [diff]')
  await agent('reader', 'Code reviewer', 'ceiling: read\nproduces: [review]')
  await agent('looker', 'Researcher', 'ceiling: read\nproduces: [report]')
  // A reviewer that may commit: one that also leaves a diff counts as a writer, not a reviewer.
  await agent('both', 'Engineer', 'ceiling: edit\nproduces: [review]')
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-team-ask-agents-'), catalogRefreshMs: 0, extensions: kernel })
  const runtime = new FakeRuntime()
  const heard = new Map<string, string[]>()
  runtime.onSend = (session, text) => { heard.set(String(session.id), [...(heard.get(String(session.id)) ?? []), text]) }
  host.register(runtime)
  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    setTeamEngine(null)
    await host.dispose()
    await kernel.dispose()
  }
  t.after(stop)
  await host.start()
  setTeamEngine(host.teamPlane)
  await kernel.load(teamPlugin)
  await until(() => kernel.list('tool').some((one) => one.name === 'complete_claim') || null, 'the Team tools')
  await host.call('workspace/open', { path: repo.dir })
  const goal = at.goal ?? (await host.call('goal/create', { root: repo.dir, sentence: 'Add a limit' }) as GoalView).goal.id
  const gated = new GatedRegistry(kernel, () => host.ceilingGate)
  const view = async (): Promise<GoalView> => await host.call('goal/read', { goal }) as GoalView
  /** Where a finished card stands and why, read as the window reads it. */
  const stands = async (card: number) => {
    const { board, members } = await view()
    const evidence = await host.call('evidence/board', { room: goal }) as BoardEvidence
    const intent = board.intents.find((one) => one.id === card)!
    const review = cardReview(intent, board.intents, board.members, evidence)
    const { column, why } = placeCard({
      intent, evidence: evidenceForCard(intent, board.intents, evidence, undefined, []), review,
      stranded: false, holderWaits: false, forPerson: false, live: false, runStopped: false,
    })
    const by = (review?.by ?? []).map((one) => members.find((seat) => seat.session.sessionId === one.sessionId)?.agent?.name)
    return { column, why, state: review?.state ?? null, by, fix: review?.fix }
  }
  return {
    repo, host, runtime, goal, view, stands, stateDir, stop,
    commit: async (words: string): Promise<string> => {
      await writeFile(join(repo.dir, `${words}.txt`), `${words}\n`)
      await repo.git('add', '.')
      await repo.git('commit', '-q', '-m', words)
      return repo.git('rev-parse', 'HEAD')
    },
    seat: async (id: string, card?: number): Promise<SeatRecord> => await host.call('goal/seat', { goal, agent: id, ...(card ? { card } : {}) }) as SeatRecord,
    add: async (title: string): Promise<number> => (await host.call('team/add', { room: goal, title }) as { id: number }).id,
    heard: (seat: SeatRecord): readonly string[] => heard.get(seat.session.sessionId) ?? [],
    /** The turn it is in ends. */
    rest: async (seat: SeatRecord): Promise<void> => {
      runtime.sessions.get(sessionId(seat.session.sessionId))!.finish('Done.')
      await until(() => host.registry.get(seat.session.runtime as never, sessionId(seat.session.sessionId))?.running.size === 0 || null, 'the turn to end')
    },
    call: async (seat: SeatRecord, name: string, args: unknown): Promise<string> => {
      const said = await gated.invokeTool(kernel.list('tool').find((one) => one.name === name)!.id, args, { runtime: seat.session.runtime as never, sessionId: sessionId(seat.session.sessionId) })
      return said.ok ? said.content.map((one) => one.type === 'text' ? one.text : one.type).join('\n') : `!${said.error}`
    },
  }
}

test('a commit is read by the Team’s reviewer with nobody carrying it, and what it found goes back', async (t) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const writer = await d.seat('writer', card)
  const reader = await d.seat('reader')
  await until(() => d.heard(reader).length === 1 || null, 'its brief')
  assert.match(d.heard(reader)[0]!, /opens a review card for you/)
  assert.doesNotMatch(d.heard(reader)[0]!, /If you committed/)
  assert.match(d.heard(writer)[0]!, /If you committed, the desk asks the members that review/)
  await d.rest(reader)
  assert.equal((await d.view()).review, undefined)

  await writeFile(join(d.repo.dir, 'limit.txt'), '10\n')
  await d.repo.git('add', '.')
  await d.repo.git('commit', '-q', '-m', 'Add a limit')
  const head = await d.repo.git('rev-parse', 'HEAD')
  assert.match(await d.call(writer, 'complete_claim', { intent: card, note: 'Committed for the Code reviewer' }), /^Completed #1/)
  await until(() => d.heard(reader).length === 2 || null, 'the reviewer to be told')
  assert.match(d.heard(reader)[1]!, new RegExp(head))
  await d.rest(writer)
  let view = await d.view()
  assert.deepEqual(view.review, { state: 'reading', card, by: 'Code reviewer' })
  assert.equal(view.activity, 'working', 'not ready to wrap while its commit is unread')
  assert.equal(view.board.intents.some((one) => 'handOn' in one), false, 'what is still owed is the host’s own')

  await d.rest(reader)
  await until(async () => (await d.view()).review?.state === 'waiting' || null, 'the page to say it was not read')
  await d.host.call('team/ask-review', { room: d.goal })
  await until(() => d.heard(reader).length === 3 || null, 'the person’s press to reach it')
  assert.equal((await d.view()).board.intents.length, 2)

  // What a read Seat may do is what it was: its own card, and no other.
  assert.match(await d.call(reader, 'add_intent', { title: 'A card of its own' }), /^!Edit refused|^!.*may (only )?read/i)
  assert.match(await d.call(reader, 'claim_work', { intent: 2 }), /^Claimed #2/)
  assert.match(await d.call(reader, 'raise_finding', { intent: 2, candidate: 'x', request: 'x', title: 'x', body: 'x', category: 'ordinary', blocking: true }), /complete_claim/)
  assert.match(await d.call(reader, 'complete_claim', { intent: 2, outcome: 'request-changes', note: 'One fault', context: 'The limit is off by one.' }), /^Completed #2/)
  await until(() => d.heard(writer).length === 2 || null, 'the writer to be told')
  assert.match(d.heard(writer)[1]!, /Card #3/)
  assert.doesNotMatch(d.heard(writer)[1]!, /One fault/, 'what it wrote is on its card')
  assert.match(await d.call(writer, 'claim_work', { intent: 3 }), /The limit is off by one/)
  view = await d.view()
  assert.equal(view.review, undefined, 'a fix under way is work, not a review owed')
  assert.equal(view.uncheckedDone, 0, 'a finished review is nothing left to check, and the card it sent back says so')
  assert.equal((await d.stands(card)).state, 'fixing')
  assert.equal((await d.stands(card)).column, 'review')
})

test('the first commit of a repository is read too', async (t) => {
  const d = await desk(t, { repo: await unborn() })
  const card = await d.add('Begin')
  const writer = await d.seat('writer')
  assert.match(await d.call(writer, 'claim_work', { intent: card }), /^Claimed #1/)
  const head = await d.commit('begin')
  assert.match(await d.call(writer, 'complete_claim', { intent: card }), /^Completed #1/)
  const reader = await d.seat('reader')
  const view = await d.view()
  assert.equal(view.board.intents[0]?.committed?.commit, head)
  assert.deepEqual(view.review, { state: 'waiting', card, by: 'Code reviewer' })
  assert.equal(view.activity, 'working')
  assert.doesNotMatch(view.board.intents[0]?.note ?? '', /history unavailable/)
  assert.ok(reader)
})

test('a commit is its writer’s by whose turn ran, and either’s where both did', async (t) => {
  const d = await desk(t)
  const one = await d.seat('writer'), two = await d.seat('writer')
  const first = await d.add('One'), second = await d.add('Two')
  await d.call(one, 'claim_work', { intent: first })
  await d.call(two, 'claim_work', { intent: second })
  await d.commit('both')
  await d.call(two, 'complete_claim', { intent: second })
  const card = async (id: number) => (await d.view()).board.intents.find((intent) => intent.id === id)!
  assert.deepEqual((await card(second)).committed?.or?.map((member) => member.sessionId), [one.session.sessionId])
  await d.call(one, 'complete_claim', { intent: first })
  assert.equal((await card(first)).committed, undefined, 'one commit, one review')

  await d.rest(two)
  // Git keeps whole seconds: past them, the ended turn cannot have made it.
  await new Promise((resolve) => setTimeout(resolve, 2_100))
  const third = await d.add('Three')
  await d.call(one, 'claim_work', { intent: third })
  await d.commit('mine')
  await d.call(one, 'complete_claim', { intent: third })
  const { committed } = await card(third)
  assert.equal(committed?.by.sessionId, one.session.sessionId)
  assert.equal(committed?.or, undefined)
})

test('a desk that closed with a review unasked sends nothing at the next start, and the press asks for it', async (t) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const writer = await d.seat('writer', card), reader = await d.seat('reader')
  const head = await d.commit('limit')
  await d.call(writer, 'complete_claim', { intent: card })
  assert.equal(d.heard(reader).length, 1, 'still in the turn of its brief')
  await d.stop()

  const next = await desk(t, { repo: d.repo, stateDir: d.stateDir, goal: d.goal })
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(next.heard(reader).length, 0)
  const view = await next.view()
  assert.deepEqual(view.review, { state: 'waiting', card, by: 'Code reviewer' })
  assert.equal(view.board.intents.length, 2)
  await next.host.call('team/ask-review', { room: next.goal })
  await until(() => next.heard(reader).length === 1 || null, 'the press to reach it')
  assert.match(next.heard(reader)[0]!, new RegExp(head))
})

test('a review given to somebody else is theirs', async (t) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const writer = await d.seat('writer', card), reader = await d.seat('reader')
  await d.commit('limit')
  await d.call(writer, 'complete_claim', { intent: card })
  // A Seat opened for the card takes it by the same door "Give this to…" does.
  const other = await d.seat('looker', 2)
  await d.rest(reader)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(d.heard(reader).length, 1, 'never told it has a card it does not have')
  assert.equal((await d.view()).review?.by, 'Researcher')
  assert.match(await d.call(other, 'complete_claim', { intent: 2, outcome: 'approve' }), /^Completed #2/)
  assert.equal((await d.view()).review, undefined)
})

/** A writer's card finished with a commit, and the reviewer free to take the review card the desk opens for it. */
const committedCard = async (t: TestContext) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const writer = await d.seat('writer', card), reader = await d.seat('reader')
  await d.rest(reader)
  const head = await d.commit('limit')
  await d.call(writer, 'complete_claim', { intent: card })
  await until(() => d.heard(reader).length === 2 || null, 'the reviewer to be told')
  return {
    ...d, card, writer, reader, head,
    /** The reviewer takes a review card and answers it. */
    answer: async (review: number, outcome: 'approve' | 'request-changes'): Promise<void> => {
      await d.call(reader, 'claim_work', { intent: review })
      assert.match(await d.call(reader, 'complete_claim', { intent: review, outcome, ...(outcome === 'approve' ? {} : { context: 'Off by one.' }) }), new RegExp(`^Completed #${review}`))
    },
  }
}

test('a commit its reviewer approved reads so, by name, and not as finished without a check', async (t) => {
  const d = await committedCard(t)
  assert.deepEqual(await d.stands(d.card), { column: 'review', why: 'being reviewed', state: 'reading', by: ['Code reviewer'], fix: undefined })
  assert.equal((await d.view()).reviewed, undefined, 'nobody has answered yet')
  await d.answer(2, 'approve')
  assert.deepEqual(await d.stands(d.card), { column: 'ready', why: null, state: 'approved', by: ['Code reviewer'], fix: undefined })
  const view = await d.view()
  assert.equal(view.uncheckedDone, 0)
  assert.deepEqual(view.reviewed, { approved: 1, by: ['Code reviewer'], since: 0 })
  await d.rest(d.reader)
  await d.rest(d.writer)
  assert.equal((await d.view()).activity, 'ready-to-wrap')
})

test('an approval is of its commit: more committed on top, or a rewrite, is said, and not by the next card’s own work', async (t) => {
  const d = await committedCard(t)
  await d.answer(2, 'approve')
  const next = await d.add('Say it')
  await d.call(d.writer, 'claim_work', { intent: next })
  await d.commit('words')
  assert.equal((await d.stands(d.card)).state, 'approved', 'being made under the next card, which gets its own review')
  await d.call(d.writer, 'complete_claim', { intent: next })
  assert.equal((await d.stands(d.card)).state, 'approved', 'the next card answers for its own commit')
  assert.equal((await d.stands(next)).state, 'reading')

  await d.commit('unasked')
  assert.deepEqual(await d.stands(d.card), { column: 'needs', why: 'changed since its review', state: 'moved', by: ['Code reviewer'], fix: undefined })
  const view = await d.view()
  assert.deepEqual(view.reviewed, { approved: 0, by: [], since: 1 })
  assert.equal(view.activity, 'working', 'said on the card and the page, not a call to the person')

  await d.repo.git('reset', '-q', '--hard', `${d.head}~1`)
  assert.equal((await d.stands(d.card)).state, 'moved', 'a commit that is gone from the branch')
})

test('an approved branch that was merged and deleted stays approved; one deleted unmerged cannot be read', async (t) => {
  const d = await committedCard(t)
  await d.answer(2, 'approve')
  const branch = await d.repo.git('rev-parse', '--abbrev-ref', 'HEAD')
  await d.repo.git('checkout', '-q', '-b', 'elsewhere')
  await d.repo.git('branch', '-q', '-D', branch)
  assert.equal((await d.stands(d.card)).state, 'approved', 'the commit is in what the project holds')
  await d.repo.git('reset', '-q', '--hard', `${d.head}~1`)
  assert.equal((await d.stands(d.card)).state, 'unknown')
})

test('a branch deleted or renamed away with more on it than was approved does not read as approved', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'approve')
  const branch = await d.repo.git('rev-parse', '--abbrev-ref', 'HEAD')
  await d.commit('unread')
  // Renamed away, with the checkout still on the unread commit.
  await d.repo.git('branch', '-q', '-m', branch, 'other')
  assert.equal((await d.stands(d.card)).state, 'unknown')
  // Merged whole, then deleted: what was merged is more than the approved commit.
  await d.repo.git('checkout', '-q', '-b', 'main-line', `${d.head}~1`)
  await d.repo.git('merge', '-q', '--no-ff', '--no-edit', 'other')
  await d.repo.git('branch', '-q', '-D', 'other')
  assert.equal((await d.stands(d.card)).state, 'unknown')
})

test('an approved commit that is itself what was merged stays approved once its branch is gone', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'approve')
  const branch = await d.repo.git('rev-parse', '--abbrev-ref', 'HEAD')
  await d.repo.git('checkout', '-q', '-b', 'main-line', `${d.head}~1`)
  await d.repo.git('merge', '-q', '--no-ff', '--no-edit', branch)
  await d.repo.git('branch', '-q', '-D', branch)
  await d.commit('later-on-the-main-line')
  assert.equal((await d.stands(d.card)).state, 'approved')
})

test('a commit made after the review and before its fix was claimed is put to the person', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'request-changes')
  await until(() => d.heard(d.writer).length === 2 || null, 'the writer to be told')
  await d.commit('unasked')
  await d.call(d.writer, 'claim_work', { intent: 3 })
  await d.commit('fix')
  await d.rest(d.writer)
  await d.rest(d.reader)
  await d.call(d.writer, 'complete_claim', { intent: 3 })
  await d.answer(4, 'approve')
  assert.deepEqual(await d.stands(3), { column: 'needs', why: 'commits before the fix not reviewed', state: 'gap', by: ['Code reviewer'], fix: undefined })
  assert.deepEqual(await d.stands(d.card), { column: 'done', why: null, state: 'gap', by: ['Code reviewer'], fix: 3 })
  assert.deepEqual((await d.view()).reviewed, { approved: 0, by: [], since: 1 })
})

test('a review whose reviewer was released is not one under way', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.rest(d.reader)
  assert.equal((await d.stands(d.card)).state, 'reading')
  await d.host.call('goal/release', { goal: d.goal, seat: d.reader.id })
  assert.deepEqual(await d.stands(d.card), { column: 'needs', why: 'nothing checked', state: null, by: [], fix: undefined })
  const view = await d.view()
  assert.equal(view.uncheckedDone, 1)
  assert.equal(view.review, undefined)
})

test('work sent back whose writer was released, with its fix still open, is said on the page', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'request-changes')
  await until(() => d.heard(d.writer).length === 2 || null, 'the writer to be told')
  await d.rest(d.writer)
  await d.rest(d.reader)
  assert.equal((await d.stands(d.card)).state, 'fixing')
  assert.equal((await d.view()).reviewed, undefined, 'a fix under way is said by nothing yet')
  await d.host.call('goal/release', { goal: d.goal, seat: d.writer.id })
  assert.deepEqual(await d.stands(d.card), { column: 'needs', why: 'changes requested', state: 'changes', by: ['Code reviewer'], fix: undefined })
  const view = await d.view()
  assert.equal(view.review, undefined, 'no standing line says it')
  assert.deepEqual(view.reviewed, { approved: 0, by: [], since: 0, sentBack: 1 })
  assert.equal(view.uncheckedDone, 0, 'it was looked at, and refused')
  assert.equal(view.activity, 'ready-to-wrap')
})

test('work sent back with no fix open, whose reviewer was released, is said on the page', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'request-changes')
  await until(() => d.heard(d.writer).length === 2 || null, 'the writer to be told')
  await d.call(d.writer, 'claim_work', { intent: 3 })
  // Finished with nothing committed: there is no fix open and no newer commit.
  await d.call(d.writer, 'complete_claim', { intent: 3 })
  await d.rest(d.writer)
  await d.rest(d.reader)
  assert.equal((await d.view()).review?.state, 'sent-back')
  await d.host.call('goal/release', { goal: d.goal, seat: d.reader.id })
  assert.equal((await d.stands(d.card)).state, 'changes')
  const view = await d.view()
  assert.equal(view.review, undefined)
  assert.deepEqual(view.reviewed, { approved: 0, by: [], since: 0, sentBack: 1 })
  assert.equal(view.activity, 'ready-to-wrap')
})

test('work finished with changes not committed is not read as approved', async (t) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const writer = await d.seat('writer', card), reader = await d.seat('reader')
  await d.rest(reader)
  await d.commit('limit')
  await writeFile(join(d.repo.dir, 'the-rest.txt'), 'never committed\n')
  await d.call(writer, 'complete_claim', { intent: card })
  await d.call(reader, 'claim_work', { intent: 2 })
  await d.call(reader, 'complete_claim', { intent: 2, outcome: 'approve' })
  const left = { column: 'needs', why: 'uncommitted changes nobody reviewed', state: 'left', by: ['Code reviewer'], fix: undefined }
  assert.deepEqual(await d.stands(card), left)
  await d.stop()
  const next = await desk(t, { repo: d.repo, stateDir: d.stateDir, goal: d.goal })
  assert.deepEqual(await next.stands(card), left, 'kept with the card')
})

test('finished again by another member with nothing committed, its leftovers are still said', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'approve')
  await d.host.call('team/intent', { room: d.goal, id: d.card, action: 'reopen' })
  const other = await d.seat('writer')
  assert.match(await d.call(other, 'claim_work', { intent: d.card }), /^Claimed #1/)
  await writeFile(join(d.repo.dir, 'more.txt'), 'never committed\n')
  await d.call(other, 'complete_claim', { intent: d.card })
  assert.equal((await d.stands(d.card)).state, 'left')
})

test('changes asked for and fixed: both cards read the last review, and it is still so after a restart', async (t) => {
  const d = await committedCard(t)
  await d.rest(d.writer)
  await d.answer(2, 'request-changes')
  await until(() => d.heard(d.writer).length === 2 || null, 'the writer to be told')
  await d.call(d.writer, 'claim_work', { intent: 3 })
  await d.commit('fix')
  await d.rest(d.writer)
  await d.rest(d.reader)
  await d.call(d.writer, 'complete_claim', { intent: 3 })
  assert.equal((await d.stands(d.card)).state, 'reading', 'the fix is what is being read now')
  await d.answer(4, 'approve')
  const both = [
    { column: 'ready', why: null, state: 'approved', by: ['Code reviewer'], fix: 3 },
    { column: 'ready', why: null, state: 'approved', by: ['Code reviewer'], fix: undefined },
  ]
  assert.deepEqual([await d.stands(d.card), await d.stands(3)], both)
  assert.equal((await d.view()).uncheckedDone, 0)
  await d.stop()

  const next = await desk(t, { repo: d.repo, stateDir: d.stateDir, goal: d.goal })
  const after = [await next.stands(d.card), await next.stands(3)]
  assert.deepEqual(after, both)
  assert.equal((await next.view()).uncheckedDone, 0)
})

/**
 * A card one member committed on and left, finished by another: the review of
 * it asks for everything made on the card, and everyone who made it is a writer.
 */
/** Past the whole seconds Git keeps: after this, a turn that has ended cannot have made the next commit. */
const later = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 2_100))

const changedHands = async (t: TestContext) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const from = await d.repo.git('rev-parse', 'HEAD')
  const reader = await d.seat('reader')
  await d.rest(reader)
  const first = await d.seat('writer', card)
  await d.commit('first')
  return {
    ...d, card, from, reader, first,
    /** Another writer takes the card, commits on top and finishes it. */
    finishedByAnother: async (): Promise<{ second: SeatRecord; b1: string }> => {
      await later()
      const second = await d.seat('writer')
      assert.match(await d.call(second, 'claim_work', { intent: card }), /^Claimed #1/)
      const b1 = await d.commit('second')
      assert.match(await d.call(second, 'complete_claim', { intent: card }), /^Completed #1/)
      return { second, b1 }
    },
    /** The review asked for `commit` reads from where the card's work began, and every maker is its writer. */
    asksForAll: async (commit: string, makers: readonly SeatRecord[]): Promise<void> => {
      const { board } = await d.view()
      const review = board.intents.find((one) => one.ask?.kind === 'review' && one.ask.commit === commit)
      assert.ok(review, 'a review of the finished work is asked for')
      assert.match(review.detail ?? '', new RegExp(`git diff ${from} ${commit}`))
      assert.deepEqual(review.ask!.writers.map((one) => one.sessionId).sort(), makers.map((one) => one.session.sessionId).sort())
      assert.equal(board.intents.some((one) => 'held' in one), false, 'who held a card is the host’s own')
    },
  }
}

test('a card whose Seat was released is reviewed from where its work began', async (t) => {
  const d = await changedHands(t)
  await d.rest(d.first)
  await d.host.call('goal/release', { goal: d.goal, seat: d.first.id })
  const { second, b1 } = await d.finishedByAnother()
  await d.asksForAll(b1, [d.first, second])
})

test('a commit rewritten by the next holder is still read from where the work began', async (t) => {
  const d = await changedHands(t)
  assert.doesNotMatch(await d.call(d.first, 'release_claim', { intent: d.card }), /^!|^Refused/)
  await d.rest(d.first)
  await later()
  const second = await d.seat('writer')
  await d.call(second, 'claim_work', { intent: d.card })
  await d.repo.git('commit', '-q', '--amend', '-m', 'said better')
  const b1 = await d.repo.git('rev-parse', 'HEAD')
  await d.call(second, 'complete_claim', { intent: d.card })
  const committed = (await d.view()).board.intents.find((one) => one.id === d.card)?.committed
  // The range reads all of the result, so nothing is left to say.
  assert.deepEqual([committed?.commit, committed?.base, committed?.apart], [b1, d.from, undefined])
  await d.asksForAll(b1, [d.first, second])
})

test('a branch rebased onto a newer main between holders is read from where the work began, and approving it settles it', async (t) => {
  const d = await desk(t)
  const main = await d.repo.git('rev-parse', '--abbrev-ref', 'HEAD')
  await d.repo.git('switch', '-q', '-c', 'topic')
  const card = await d.add('Add a limit')
  const from = await d.repo.git('rev-parse', 'HEAD')
  const reader = await d.seat('reader')
  await d.rest(reader)
  const first = await d.seat('writer', card)
  await d.commit('first')
  await d.rest(first)
  await d.host.call('goal/release', { goal: d.goal, seat: first.id })
  await later()
  await d.repo.git('switch', '-q', main)
  await d.commit('newer-main')
  await d.repo.git('switch', '-q', 'topic')
  const second = await d.seat('writer')
  await d.call(second, 'claim_work', { intent: card })
  await d.repo.git('rebase', '-q', main)
  const b1 = await d.commit('second')
  await d.call(second, 'complete_claim', { intent: card })
  const { board } = await d.view()
  const review = board.intents.find((one) => one.ask?.kind === 'review' && one.ask.commit === b1)!
  assert.match(review.detail ?? '', new RegExp(`git diff ${from} ${b1}`))
  assert.deepEqual(review.ask!.writers.map((one) => one.sessionId).sort(), [first.session.sessionId, second.session.sessionId].sort())
  await d.call(reader, 'claim_work', { intent: review.id })
  await d.call(reader, 'complete_claim', { intent: review.id, outcome: 'approve' })
  assert.deepEqual([(await d.stands(card)).column, (await d.stands(card)).state], ['ready', 'approved'])
})

test('a shared checkout switched to another branch between holders still counts the first as a writer', async (t) => {
  const d = await changedHands(t)
  await d.rest(d.first)
  await d.host.call('goal/release', { goal: d.goal, seat: d.first.id })
  await later()
  await d.repo.git('switch', '-q', '-c', 'other', d.from)
  const { second, b1 } = await d.finishedByAnother()
  await d.asksForAll(b1, [d.first, second])
})

test('a card read from its first claim reaches past another card finished meanwhile, which stays approved', async (t) => {
  const d = await changedHands(t)
  assert.doesNotMatch(await d.call(d.first, 'release_claim', { intent: d.card }), /^!|^Refused/)
  const between = await d.add('Say it')
  await d.call(d.first, 'claim_work', { intent: between })
  await d.commit('words')
  await d.call(d.first, 'complete_claim', { intent: between })
  await d.rest(d.first)
  const asked = (await d.view()).board.intents.find((one) => one.ask?.kind === 'review' && one.ask.card === between)!
  await d.call(d.reader, 'claim_work', { intent: asked.id })
  await d.call(d.reader, 'complete_claim', { intent: asked.id, outcome: 'approve' })
  const { second, b1 } = await d.finishedByAnother()
  await d.asksForAll(b1, [d.first, second])
  assert.equal((await d.stands(between)).state, 'approved', 'what came after it is in the other card’s review')
})

/*
 * Between two holders of a card, a reviewer that may commit does so in the same checkout, on a card of its own that it
 * does not finish. The range from the first claim holds that commit, so it is a writer of the card too.
 */
for (const [how, secondCommits] of [['and the next holder commits on top', true], ['and the next holder commits nothing', false]] as const) {
  test(`a member that committed between two holders is a writer of what the longer range holds, ${how}`, async (t) => {
    const d = await desk(t)
    const card = await d.add('Add a limit')
    const other = await d.add('Something else')
    const from = await d.repo.git('rev-parse', 'HEAD')
    const reader = await d.seat('reader')
    await d.rest(reader)
    const first = await d.seat('writer', card)
    if (secondCommits) await d.commit('first')
    await d.rest(first)
    await d.host.call('goal/release', { goal: d.goal, seat: first.id })
    await later()
    const between = await d.seat('both', other)
    const theirs = await d.commit('between')
    await d.rest(between)
    await later()
    const second = await d.seat('writer')
    await d.call(second, 'claim_work', { intent: card })
    const head = secondCommits ? await d.commit('second') : theirs
    assert.match(await d.call(second, 'complete_claim', { intent: card }), /^Completed #1/)
    const { board } = await d.view()
    const reviews = board.intents.filter((one) => one.ask?.kind === 'review' && one.ask.commit === head)
    assert.deepEqual(reviews.flatMap((one) => one.ask!.for.map((member) => member.sessionId)), [reader.session.sessionId], 'it is not asked')
    assert.match(reviews[0]!.detail ?? '', new RegExp(`git diff ${from} ${head}`))
    assert.ok(reviews[0]!.ask!.writers.some((one) => one.sessionId === between.session.sessionId))
    // Nor can it take the review once the one it was opened for has gone.
    await d.rest(reader)
    await d.host.call('goal/release', { goal: d.goal, seat: reader.id })
    assert.match(await d.call(between, 'claim_work', { intent: reviews[0]!.id }), /^Refused/)
  })
}

/* A released Seat records no commit of its own, unlike a card let go of: the rewrite has to be seen from the claim. */
for (const [how, rewrite] of [
  ['amended', async (d: Awaited<ReturnType<typeof changedHands>>) => { await d.repo.git('commit', '-q', '--amend', '-m', 'said better') }],
  ['reset and made again', async (d: Awaited<ReturnType<typeof changedHands>>) => { await d.repo.git('reset', '-q', '--hard', d.from); await d.commit('again') }],
] as const) test(`a commit ${how} after its holder’s Seat was released is read from where the work began`, async (t) => {
  const d = await changedHands(t)
  await d.rest(d.first)
  await d.host.call('goal/release', { goal: d.goal, seat: d.first.id })
  await later()
  const second = await d.seat('writer')
  await d.call(second, 'claim_work', { intent: d.card })
  await rewrite(d)
  const b1 = await d.repo.git('rev-parse', 'HEAD')
  await d.call(second, 'complete_claim', { intent: d.card })
  await d.asksForAll(b1, [d.first, second])
})

test('a card its holder let go of is reviewed from where its work began', async (t) => {
  const d = await changedHands(t)
  assert.doesNotMatch(await d.call(d.first, 'release_claim', { intent: d.card }), /^!|^Refused/)
  await d.rest(d.first)
  const { second, b1 } = await d.finishedByAnother()
  await d.asksForAll(b1, [d.first, second])
})

test('a card reopened and finished by another is reviewed from where its work began, approved or sent back before', async (t) => {
  for (const outcome of ['approve', 'request-changes'] as const) {
    const d = await changedHands(t)
    await d.call(d.first, 'complete_claim', { intent: d.card })
    await d.rest(d.first)
    await d.call(d.reader, 'claim_work', { intent: 2 })
    await d.call(d.reader, 'complete_claim', { intent: 2, outcome, ...(outcome === 'approve' ? {} : { context: 'Off by one.' }) })
    await d.host.call('team/intent', { room: d.goal, id: d.card, action: 'reopen' })
    const { second, b1 } = await d.finishedByAnother()
    await d.asksForAll(b1, [d.first, second])
    await d.stop()
  }
})

test('a first holder that may review is not asked to review what it helped make', async (t) => {
  const d = await desk(t)
  const card = await d.add('Add a limit')
  const first = await d.seat('both', card)
  await d.commit('first')
  assert.doesNotMatch(await d.call(first, 'release_claim', { intent: card }), /^!|^Refused/)
  await d.rest(first)
  await later()
  const second = await d.seat('writer')
  await d.call(second, 'claim_work', { intent: card })
  const b1 = await d.commit('second')
  await d.call(second, 'complete_claim', { intent: card })
  assert.equal((await d.view()).board.intents.some((one) => one.ask?.kind === 'review' && one.ask.commit === b1), false, 'the only reviewer made part of it')
  assert.equal((await d.stands(card)).why, 'nothing checked')
})

test('the page keeps the reviewer’s name once that Seat is released', async (t) => {
  const d = await committedCard(t)
  await d.answer(2, 'approve')
  await d.rest(d.reader)
  await d.host.call('goal/release', { goal: d.goal, seat: d.reader.id })
  assert.deepEqual((await d.view()).reviewed, { approved: 1, by: ['Code reviewer'], since: 0 })
})
