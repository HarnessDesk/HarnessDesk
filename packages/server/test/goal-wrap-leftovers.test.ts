import { beforeDeletion } from './fixtures/git-starts.js'

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ARCHIVE_WORKTREE_PREFERENCE, type FlowExecution, type GoalReceipt, type GoalView, type ReviewCandidate } from '@harnessdesk/protocol'

import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { whileRemoving } from '../src/worktree-removal.js'
import { asked, claimed, desk, git, review, settled, start, write, type Desk } from './fixtures/flow-host-evidence.js'
import { silent } from './fixtures/harness.js'

/*
 * What wrapping a Team leaves in the project: a real host, a real repository and the real worktrees of its lanes, with
 * fake agents. A Flow's change is merged by the person's answer, and then the Team is wrapped.
 */

const TIMED = { timeout: 180_000 } as const

const FLOW = `
version: 2
name: Write and review apart
inputs:
  work: { label: Work }
roles:
  writer: { kind: agent, uses: implementer, grant: edit, isolate: true }
  reviewer: { kind: agent, uses: code-reviewer, grant: read, isolate: true, independentOf: [writer] }
  referee: { kind: person, review: true, outcomes: [merged, dropped] }
complete: { referee: [merged, dropped] }
seed: { role: writer, title: "{{work}}" }
rules:
  - { id: read, on: writer, then: { role: reviewer, title: Review the change } }
  - { id: ask, on: reviewer, when: { every: [approve] }, then: { role: referee, title: Finish the change } }
`

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)
const branches = async (d: Desk): Promise<string[]> => (await git(d.root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/harnessdesk')).split('\n').filter(Boolean)

interface Finished { readonly d: Desk; readonly run: FlowExecution; readonly home: string; readonly lanes: readonly { readonly cwd: string; readonly branch: string }[] }

const idle = (d: Desk): void => { for (const runtime of d.runtimes) for (const session of runtime.sessions.values()) session.finish() }

/** A Run whose writer and reviewer each had a lane, answered by the person. */
const finished = async (t: TestContext): Promise<Finished> => {
  const d = await desk(t, undefined, { onMain: true })
  // A Seat's brief is a turn of its own, which ends before its card's order comes.
  for (const runtime of d.runtimes) runtime.onSend = (session, text, opts) => {
    if (opts?.recordAs === 'notice' && text.startsWith('Do the ')) setTimeout(() => session.finish(), 0)
  }
  const run = await start(d, FLOW, { work: 'Say something useful' })
  await write(d, (await claimed(d, run.goal, 'writer', 1))[0]!, 'written')
  idle(d)
  await review(d, (await claimed(d, run.goal, 'reviewer', 1))[0]!, 'approve')
  idle(d)
  const card = await asked(d, run, 'referee')
  const [candidate] = await d.host.call('flow/review/candidates', { run: run.id, card: card.id }) as readonly ReviewCandidate[]
  await d.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'main', merge: true })
  await settled(d, run.id)
  const lanes = (await d.host.call('lane/list', {})).filter(lane => lane.goal === run.goal).map(({ cwd, branch }) => ({ cwd, branch }))
  assert.equal(lanes.length, 2)
  return { d, run, lanes, home: dirname(lanes[0]!.cwd) }
}

const choicesFor = async (d: Desk, goal: string) => ({ summary: 'The change is finished.',
  cards: (await d.host.call('goal/read', { goal }) as GoalView).board.intents.map(card => ({ id: card.id, resolution: 'finished' as const, reason: null })) })

/** Reads until it answers, for as long as one step of a small Team may take. */
const soon = async <T>(read: () => Promise<T | null>, what: () => string): Promise<T> => {
  for (const end = Date.now() + 15_000; ;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > end) throw new Error(`Still waiting: ${what()}`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** Wraps as a window does: a Team that moved while its receipt was read is reviewed again. */
const wrap = async (d: Desk, goal: string): Promise<{ reviewed: Omit<GoalReceipt, 'id' | 'wrappedAt'>; receipt: GoalReceipt }> => {
  let said = ''
  return soon(async () => {
    const choices = await choicesFor(d, goal)
    try {
      const preview = await d.host.call('goal/preview', { goal, choices })
      return { reviewed: preview.receipt, receipt: await d.host.call('goal/wrap', { goal, stamp: preview.stamp, choices }) }
    } catch (error) {
      said = error instanceof Error ? error.message : String(error)
      if (/changed while you reviewed|running work/.test(said)) return null
      throw error
    }
  }, () => `the Team to wrap (${said})`)
}

/** Each thing that stays, and why. */
const said = ({ kept }: Pick<GoalReceipt, 'kept'>): string[] => kept!.flatMap(({ names, why }) => names.map(name => `${name}: ${why}`))

test('a merged Team leaves no branch and no folder, and its receipt says nothing stays', TIMED, async t => {
  const { d, run, home, lanes } = await finished(t)
  await git(d.root, 'branch', 'harnessdesk/lane-mine', 'main')
  assert.equal((await branches(d)).length, 3)
  const { reviewed, receipt } = await wrap(d, run.goal)
  assert.deepEqual(await branches(d), ['harnessdesk/lane-mine'], 'only the branch a person made, under the desk’s own prefix')
  assert.deepEqual(await Promise.all(lanes.map(one => exists(one.cwd))), [false, false])
  await soon(async () => await exists(home) ? null : true, () => 'the empty folder to go')
  assert.deepEqual(reviewed.kept, [])
  assert.deepEqual(receipt.kept, [])
  assert.deepEqual((await d.host.call('goal/receipt', { goal: run.goal }))?.kept, [], 'and that is what is saved')
})

test('what a wrap leaves is named before the press and after it, and does not fail the wrap', TIMED, async t => {
  const { d, run, home, lanes } = await finished(t)
  const [first, second] = lanes
  await writeFile(join(first!.cwd, 'notes.txt'), 'only here\n')
  await git(second!.cwd, 'commit', '-q', '--allow-empty', '-m', 'Not merged')
  const { reviewed, receipt } = await wrap(d, run.goal)
  assert.deepEqual(said(reviewed), [`${first!.cwd}: files that are nowhere else`, `${second!.branch}: commits that were not merged`])
  assert.deepEqual(receipt.kept, reviewed.kept)
  const names = (kept: GoalReceipt['kept']) => kept!.map(({ seats }) => seats!.map(seat => receipt.members!.find(one => one.seat === seat)?.role))
  assert.deepEqual(names(receipt.kept), [['writer'], ['reviewer']], 'each by whose lane it was')
  assert.deepEqual(await branches(d), [first!.branch, second!.branch].sort())
  assert.deepEqual([await exists(first!.cwd), await exists(second!.cwd), await exists(home)], [true, false, true])
})

test('a branch renamed in a terminal, and one made in a lane, are on the receipt that is saved', TIMED, async t => {
  const { d, run, lanes } = await finished(t)
  const [first, second] = lanes
  await git(d.root, 'branch', '-m', first!.branch, 'harnessdesk/better-name')
  await git(second!.cwd, 'checkout', '-q', '-b', 'follow-up')
  await git(second!.cwd, 'commit', '-q', '--allow-empty', '-m', 'Not merged')
  const { reviewed, receipt } = await wrap(d, run.goal)
  const theirs = ['follow-up: renamed, or made by somebody else', 'harnessdesk/better-name: renamed, or made by somebody else']
  assert.deepEqual(said(reviewed), theirs)
  assert.deepEqual(said(receipt), theirs)
  assert.deepEqual(said((await d.host.call('goal/receipt', { goal: run.goal }))!), theirs)
  assert.deepEqual(await Promise.all(lanes.map(one => exists(one.cwd))), [false, false])
  assert.deepEqual(await branches(d), ['harnessdesk/better-name'], 'and the one the desk cut for the other lane is gone')
})

test('a merge taken back right before the lanes go keeps their work, and the saved receipt says so', TIMED, async t => {
  const { d, run, lanes } = await finished(t)
  const tips = await Promise.all(lanes.map(one => git(d.root, 'rev-parse', one.branch)))
  const before = await git(d.root, 'rev-parse', 'main~1')
  let taken = 0
  beforeDeletion(() => { taken++; execFileSync('git', ['-C', d.root, 'reset', '-q', '--hard', before]) })
  const { reviewed, receipt } = await wrap(d, run.goal)
  assert.deepEqual([taken, reviewed.kept], [1, []], 'the review was right when it was read')
  for (const tip of tips) assert.notEqual(await git(d.root, 'for-each-ref', `--contains=${tip}`), '', 'every lane’s work is still on a branch')
  const onMain = await Promise.all(tips.map(tip => git(d.root, 'merge-base', '--is-ancestor', tip, 'main').then(() => true, () => false)))
  const stay = lanes.filter((_, at) => !onMain[at]).map(one => one.branch).sort()
  assert.ok(stay.length > 0)
  assert.deepEqual(await branches(d), stay)
  assert.deepEqual(said(receipt), stay.map(name => `${name}: commits that were not merged`))
  assert.deepEqual((await d.host.call('goal/receipt', { goal: run.goal }))?.kept, receipt.kept)
})

test('a commit on the branch a Team was merged into, right before its lanes go, leaves none of them behind', TIMED, async t => {
  const { d, run } = await finished(t)
  let made = 0
  beforeDeletion(() => { made++; execFileSync('git', ['-C', d.root, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-q', '--allow-empty', '-m', 'The next change']) })
  const { receipt } = await wrap(d, run.goal)
  assert.equal(made, 1)
  assert.deepEqual([await branches(d), said(receipt)], [[], []])
})

test('a wrap the desk was stopped in while it archived goes on at the next start', TIMED, async t => {
  const { d, run, lanes } = await finished(t)
  const tips = await Promise.all(lanes.map(one => git(d.root, 'rev-parse', one.branch)))
  // Both members end in the archive with their worktrees standing: what a stop between the two leaves.
  await d.host.call('app/state/set', { patch: { [ARCHIVE_WORKTREE_PREFERENCE]: 'keep' } })
  const { receipt } = await wrap(d, run.goal)
  assert.deepEqual(said(receipt), lanes.map(one => `${one.cwd}: Archive is set to keep worktrees`).sort())
  await d.host.call('app/state/set', { patch: { [ARCHIVE_WORKTREE_PREFERENCE]: 'remove' } })
  await d.host.dispose()
  const file = join(d.stateDir, 'goals', `${run.goal}.json`)
  const { conversations: _conversations, kept: _kept, ...staged } = receipt
  const document = JSON.parse(await readFile(file, 'utf8')) as { goal: object }
  await writeFile(file, JSON.stringify({ ...document, receipt: null, goal: { ...document.goal, state: 'wrapping', receipt: null },
    operation: { kind: 'wrap', id: 'cut-off', goal: run.goal, stamp: 'a'.repeat(64), receipt: staged, stops: {},
      lanes: { into: ['main'], branches: lanes.map((one, at) => ({ name: one.branch, tip: tips[at] })) } } }))
  await writeFile(join(lanes[1]!.cwd, 'notes.txt'), 'only here\n')

  const host = new Host({ logger: silent, state: new StateStore(join(d.stateDir, 'state.json')), catalogRefreshMs: 0 })
  t.after(() => host.dispose())
  await host.start()
  const view = await host.call('goal/read', { goal: run.goal }) as GoalView
  assert.equal(view.goal.state, 'wrapped')
  assert.deepEqual(said(view.receipt!), [`${lanes[1]!.cwd}: files that are nowhere else`])
  assert.deepEqual(await Promise.all(lanes.map(one => exists(one.cwd))), [false, true])
  assert.deepEqual(await branches(d), [lanes[1]!.branch])
})

/** A Team's lanes, in the order their ports were taken. */
const lanesOf = async (d: Desk, goal: string) => (await d.host.call('lane/list', {})).filter(lane => lane.goal === goal)
  .sort((a, b) => a.ports.start - b.ports.start)

test('wrapping a Team frees its lanes’ ports, except where something still listens on one', TIMED, async t => {
  const { d, run } = await finished(t)
  const [first, second] = await lanesOf(d, run.goal)
  const server = createServer()
  server.listen({ port: first!.ports.start })
  await once(server, 'listening')
  let open = true
  const stop = (): Promise<void> => new Promise(resolve => { if (!open) return resolve(); open = false; server.close(() => resolve()) })
  t.after(stop)
  await wrap(d, run.goal)
  const after = await lanesOf(d, run.goal)
  assert.deepEqual(after.map(lane => [lane.id, lane.state, lane.use]), [[first!.id, 'retained', 'listening'], [second!.id, 'released', undefined]])
  await assert.rejects(d.host.call('lane/release', { lane: first!.id }), /still in use/)
  await stop()
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => lane.state), ['released', 'released'])
})

test('an open Team keeps its lanes’ ports, folder or no folder, and lists a released member’s', TIMED, async t => {
  const { d, run } = await finished(t)
  const view = await d.host.call('goal/read', { goal: run.goal }) as GoalView
  for (const seat of view.members) await d.host.call('goal/release', { goal: view.goal.id, seat: seat.id })
  const [first, second] = await lanesOf(d, run.goal)
  assert.deepEqual([first!.state, second!.state], ['retained', 'retained'], 'a row for each, as soon as its member has left')
  // A removal moves the folder aside to judge it, and may put it back.
  await whileRemoving(first!.cwd, () => assert.rejects(d.host.call('lane/release', { lane: first!.id }), /still runs/))
  await rm(first!.cwd, { recursive: true, force: true })
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => lane.state), ['retained', 'retained'], 'the folder can be made again, and the member written to')
  await wrap(d, run.goal)
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => [lane.state, lane.use]), [['released', undefined], ['released', undefined]])
})

test('a chat that was given a lane’s ports keeps them past the wrap, until it is archived', TIMED, async t => {
  const { d, run } = await finished(t)
  const [first] = await lanesOf(d, run.goal)
  const chat = await d.host.call('session/create', { runtime: d.runtimes[0]!.info.id, options: { cwd: first!.cwd } }) as { id: string }
  await wrap(d, run.goal)
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => [lane.state, lane.use]), [['retained', 'chat'], ['released', undefined]])
  await assert.rejects(d.host.call('lane/release', { lane: first!.id }), /Archive it/)
  await d.host.call('session/archive', { runtime: 'fake' as never, sessionId: chat.id as never, archived: true })
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => lane.state), ['released', 'released'])
})

test('a start lets no ports go before the messages that wait are back', TIMED, async t => {
  const { d, run } = await finished(t)
  const [first] = await lanesOf(d, run.goal)
  const chat = await d.host.call('session/create', { runtime: d.runtimes[0]!.info.id, options: { cwd: first!.cwd } }) as { id: string }
  const target = { runtime: 'fake' as never, sessionId: chat.id as never }
  await d.host.call('turn/queue', { ...target, sendAt: Date.now() + 3_600_000, input: [{ type: 'text', text: 'Start the server' }] })
  // Archived, so that only its waiting message says it is not done with the folder.
  await d.host.call('session/archive', { ...target, archived: true })
  await wrap(d, run.goal)
  assert.deepEqual((await lanesOf(d, run.goal)).map(lane => lane.use), ['running', undefined])
  await d.host.dispose()
  await desk(t, undefined, { stateDir: d.stateDir })
  const saved = JSON.parse(await readFile(join(d.stateDir, 'lanes', 'index.json'), 'utf8')) as { lanes: { id: string; state: string }[] }
  assert.equal(saved.lanes.find(lane => lane.id === first!.id)?.state, 'retained')
})
