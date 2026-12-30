import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { flowStepOf, placeCard } from '@harnessdesk/protocol'

import { ExecutionFiles } from '../src/flow-execution.js'
import { commandIn, git, LIMIT, openDesk, settled } from './fixtures/held-card.js'

/*
 * A branch changed in a terminal cannot be stopped, and is not the Seat's: `commit_work` and `complete_claim` refuse with
 * one answer, the card then waits for the person, and says what gets the same Run going again.
 */

/** What the person types: the card's own command, in a terminal standing in the project's folder. */
const typed = (cwd: string, text: string) => promisify(execFile)('sh', ['-c', commandIn(text)], { cwd, timeout: 20_000 })

for (const [how, away, command] of [
  ['switched to another branch', ['switch', '-q', '-c', 'elsewhere'], (lane: string, branch: string) => `git -C ${lane} switch ${branch}`],
  ['renamed in a terminal', ['branch', '-m', 'elsewhere'], (lane: string, branch: string) => `git -C ${lane} branch -m elsewhere ${branch}`],
] as const) {
  test(`a worktree ${how} stops the card, and going back lets the same Run finish it`, LIMIT, async (t) => {
    const { repo, restart, team } = await openDesk(t)
    const { goal, lane, branch, board, handed, endTurn, commit, finish, run, sent, tell } = await team()
    await handed()
    await writeFile(join(lane, 'answer.md'), '# Answer\n')
    await git(lane, ...away)
    const before = await git(lane, 'rev-parse', 'HEAD'), { id } = run()
    const refused = [await commit('Answer'), await finish()]
    for (const answer of refused) {
      assert.ok(answer.includes(`it is on elsewhere, not ${branch}`), answer)
      assert.equal(commandIn(answer), command(lane, branch))
      assert.match(answer, /If you cannot, end your turn and say so: the card then waits for the person\.$/)
    }
    assert.doesNotMatch(refused[1]!, /Commit them with commit_work/, 'one refusal does not send the agent to the other')
    assert.equal(await git(lane, 'rev-parse', 'HEAD'), before, 'nothing was committed')

    endTurn()
    await settled(async () => run().state !== 'running' || sent() > 1, 'the turn’s end is answered')
    assert.equal(run().state, 'stalled')
    const reason = run().reason ?? ''
    assert.ok(reason.startsWith('Card #1 is waiting for you: ') && reason.includes(`it is on elsewhere, not ${branch}`), reason)
    assert.equal(commandIn(reason), command(lane, branch))
    assert.match(reason, /1 file from its work is not committed\..*tell it to go on/)
    assert.doesNotMatch(reason, /Run again/, 'that starts over in a new worktree, without this work')
    assert.equal(sent(), 1, 'the card was not handed out again')
    const intent = (await board()).board.intents[0]!, step = flowStepOf(intent, undefined, [run()])!
    assert.deepEqual(placeCard({ intent, evidence: undefined, stranded: false, holderWaits: false, forPerson: false, live: step.live, runStopped: step.stopped, flowStep: step }),
      { column: 'needs', why: 'run stopped' })

    // The person goes back as the card says, also after a restart, and the same Run goes on.
    if (how.startsWith('renamed')) await restart()
    const main = await repo.git('symbolic-ref', '--short', 'HEAD')
    await typed(repo.dir, reason)
    assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), main, 'the project’s own branch was left alone')
    await tell('Go on.')
    assert.match(await commit('Answer'), /^Committed 1 file/)
    assert.equal(run().state, 'running')
    assert.match(await finish(), /^Completed #1/)
    await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
    assert.equal((await board()).board.intents[1]!.role, 'person')
    assert.deepEqual([run().id, run().state, run().goal], [id, 'running', goal])
  })
}

test('a card its agent handed to the person because of the branch says the same, and goes on the same way', LIMIT, async (t) => {
  const { host, team } = await openDesk(t)
  const { seat, lane, branch, board, handed, endTurn, commit, finish, run } = await team()
  await handed()
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  await commit('Answer')
  await host().teamPlane.release(1, { blocked: true, forPerson: true, reason: 'My worktree is on another branch.' }, seat)
  endTurn()
  await settled(async () => run().state !== 'running', 'the Run stops')
  assert.match(run().reason ?? '', /1 file from its work is not committed\..*tell it to go on/)
  await git(lane, 'switch', '-q', branch)
  assert.match(await host().teamPlane.claim(1, seat), /^Claimed #1/)
  assert.match(await commit('Answer'), /^Committed 1 file/)
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})

/* Work the agent committed by hand on the other branch is not on the Team's: going back alone would leave it behind. */
for (const [how, away, rest] of [
  ['all of it, on another branch', ['-c', 'elsewhere'], false],
  ['a part of it, on another branch', ['-c', 'elsewhere'], true],
  ['a part of it, with no branch checked out', ['--detach'], true],
] as const) {
  test(`work committed by hand comes along before the card is finished: ${how}`, LIMIT, async (t) => {
    const { repo, restart, team } = await openDesk(t)
    const { lane, branch, board, handed, endTurn, commit, finish, run, tell } = await team()
    await handed()
    await git(lane, 'switch', '-q', ...away)
    await writeFile(join(lane, 'one.md'), '1\n')
    await git(lane, 'add', '.')
    await git(lane, 'commit', '-q', '-m', 'Part one')
    if (rest) await writeFile(join(lane, 'two.md'), '2\n')
    const lacks = `1 commit there is not on ${branch}.`
    const refused = await commit('Part two')
    assert.ok(refused.includes(lacks), refused)
    const finishing = await finish()
    assert.ok(finishing.startsWith('Refused: ') && finishing.includes(lacks), finishing)
    assert.equal(/not committed/.test(finishing), rest, finishing)
    endTurn()
    await settled(async () => run().state !== 'running', 'the Run stops')
    const reason = run().reason ?? ''
    assert.ok(reason.includes(lacks), reason)
    assert.equal(/not committed/.test(reason), rest, reason)
    assert.deepEqual([commandIn(refused), commandIn(finishing)], [commandIn(reason), commandIn(reason)], 'the agent and the person are told the same')

    // Only going back is not enough, also after a restart: the desk knows what the branch lacked.
    await restart()
    await git(lane, 'switch', '-q', branch)
    await tell('Go on.')
    assert.match(await commit('Part two'), rest ? /^Committed 1 file/ : /^Nothing to commit/)
    const short = await finish()
    assert.ok(short.startsWith('Refused: ') && short.includes(`${branch}, without 1 commit`), short)
    assert.equal((await board()).board.intents.length, 1, 'the next step is not opened without the work')
    await typed(repo.dir, short)
    assert.match(await finish(), /^Completed #1/)
    await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
    assert.equal(run().state, 'running')
    const files = (await repo.git('ls-tree', '--name-only', branch)).split('\n')
    assert.deepEqual(files.filter((name) => /^(one|two)\.md$/.test(name)), rest ? ['one.md', 'two.md'] : ['one.md'])
  })
}

test('commits left behind stop the card again, and the person may finish it without them', LIMIT, async (t) => {
  const { host, team } = await openDesk(t)
  const { goal, lane, branch, board, handed, endTurn, commit, finish, run } = await team()
  await handed()
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  await writeFile(join(lane, 'one.md'), '1\n')
  assert.match(await commit('Part one'), /^Refused: /)
  // Refused, the agent commits there by hand: that does not finish the card on the other branch either.
  await git(lane, 'add', '.')
  await git(lane, 'commit', '-q', '-m', 'Part one')
  assert.ok((await finish()).includes(`1 commit there is not on ${branch}.`))
  await git(lane, 'switch', '-q', branch)
  assert.match(await finish(), /^Refused: /)
  endTurn()
  await settled(async () => run().state !== 'running', 'the Run stops')
  assert.match(run().reason ?? '', /without 1 commit .*tell it to go on/)
  await host().call('team/intent', { room: goal, id: 1, action: 'done' })
  assert.equal((await board()).board.intents[0]!.state, 'done')
})

test('work committed by hand on another branch does not finish the card there, also when no commit was refused before', LIMIT, async (t) => {
  const { repo, team } = await openDesk(t)
  const { lane, branch, board, handed, finish } = await team()
  await handed()
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  await writeFile(join(lane, 'one.md'), '1\n')
  await git(lane, 'add', '.')
  await git(lane, 'commit', '-q', '-m', 'Part one')
  const refused = await finish()
  assert.ok(refused.startsWith('Refused: ') && refused.includes(`it is on elsewhere, not ${branch}`) && refused.includes(`1 commit there is not on ${branch}.`), refused)
  assert.equal((await board()).board.intents.length, 1, 'the next step is not opened without the work')
  await typed(repo.dir, refused)
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})

for (const [how, move] of [
  ['renamed', async (lane: string) => { await git(lane, 'branch', '-m', 'elsewhere') }],
  ['deleted, with its work on another', async (lane: string, branch: string) => { await git(lane, 'switch', '-q', '-c', 'elsewhere'); await git(lane, 'branch', '-D', branch) }],
] as const) test(`a card with everything committed is not finished when its branch was ${how}`, LIMIT, async (t) => {
  const { repo, team } = await openDesk(t)
  const { lane, branch, board, handed, endTurn, commit, finish, run, sent, tell } = await team()
  await handed()
  await writeFile(join(lane, 'one.md'), '1\n')
  assert.match(await commit('Part one'), /^Committed 1 file/)
  await move(lane, branch)
  const refused = await finish()
  assert.ok(refused.startsWith('Refused: ') && refused.includes(`it is on elsewhere, not ${branch}`), refused)
  assert.doesNotMatch(refused, /\b0 /)
  endTurn()
  await settled(async () => run().state !== 'running' || sent() > 1, 'the turn’s end is answered')
  assert.deepEqual([run().state, sent()], ['stalled', 1])
  assert.ok((run().reason ?? '').includes(`it is on elsewhere, not ${branch}`), run().reason ?? '')
  await typed(repo.dir, run().reason ?? '')
  await tell('Go on.')
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
  assert.match(await repo.git('ls-tree', '--name-only', branch), /^one\.md$/m)
})

test('a card is finished from another branch when its own branch is there and has everything', LIMIT, async (t) => {
  const { team } = await openDesk(t)
  const { lane, handed, commit, finish } = await team()
  await handed()
  await writeFile(join(lane, 'one.md'), '1\n')
  assert.match(await commit('Part one'), /^Committed 1 file/)
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  assert.match(await finish(), /^Completed #1/)
})

/* The stop says what was wrong when it stopped. A later turn can end without a commit or a finish, and by then that may not be so. */
test('a turn that ends with the worktree put right takes the stop away, and the card goes on', LIMIT, async (t) => {
  const { team } = await openDesk(t)
  const { lane, branch, handed, endTurn, commit, run, sent, tell } = await team()
  await handed()
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  assert.match(await commit('Answer'), /^Refused: /)
  endTurn()
  await settled(async () => run().state === 'stalled', 'the Run stops')

  // Still on another branch, and by now a different one: the stop says the one it is on.
  await git(lane, 'switch', '-q', '-c', 'further')
  await tell('Have a look.')
  endTurn()
  await settled(async () => (run().reason ?? '').includes(`it is on further, not ${branch}`), 'the stop says where it is now')
  assert.deepEqual([run().state, sent()], ['stalled', 1])

  await git(lane, 'switch', '-q', branch)
  await tell('Look again.')
  endTurn()
  await settled(async () => sent() === 2, 'the card is handed out again')
  assert.deepEqual([run().state, run().reason], ['running', null])
})

test('a card finished while the Run could not be saved as going on opens the next step when the turn ends', LIMIT, async (t) => {
  const { team } = await openDesk(t)
  const { lane, branch, board, handed, endTurn, commit, finish, run, tell } = await team()
  await handed()
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  assert.match(await commit('Answer'), /^Refused: /)
  endTurn()
  await settled(async () => run().state === 'stalled', 'the Run stops')
  await git(lane, 'switch', '-q', branch)
  await tell('Go on.')
  const save = ExecutionFiles.prototype.save
  const full = t.mock.method(ExecutionFiles.prototype, 'save', function (this: ExecutionFiles, ...args: Parameters<typeof save>) {
    return args[0].state === 'running' ? Promise.reject(new Error('the disk is full')) : save.apply(this, args)
  })
  assert.match(await commit('Answer'), /^Committed 1 file/)
  assert.match(await finish(), /^Completed #1/)
  full.mock.restore()
  assert.equal(run().state, 'stalled')
  endTurn()
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
  assert.deepEqual([run().state, run().reason], ['running', null])
})

test('an agent that goes away in a turn after its worktree was put right does not leave the old stop behind', LIMIT, async (t) => {
  const { runtime, team } = await openDesk(t)
  const { lane, branch, handed, endTurn, commit, run, tell } = await team()
  await handed()
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  assert.match(await commit('Answer'), /^Refused: /)
  endTurn()
  await settled(async () => run().state === 'stalled', 'the Run stops')
  await git(lane, 'switch', '-q', branch)
  await tell('Go on.')
  runtime().setHealth({ state: 'unavailable', reason: 'crashed', message: 'The agent exited.' })
  runtime().setHealth({ state: 'ready' })
  await settled(async () => !(run().reason ?? '').includes('it is on elsewhere'), 'the stop is looked at again')
})

/** A card refused for its branch, with a commit made there by hand; stopped for it, and its worktree back where it belongs. */
const leftBehind = async (t: TestContext, stopped = true) => {
  const desk = await openDesk(t)
  const team = await desk.team()
  const { lane, branch, handed, endTurn, commit, finish, run, tell } = team
  await handed()
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  await writeFile(join(lane, 'one.md'), '1\n')
  assert.match(await commit('Part one'), /^Refused: /)
  await git(lane, 'add', '.')
  await git(lane, 'commit', '-q', '-m', 'Part one')
  const made = await git(lane, 'rev-parse', 'HEAD')
  assert.match(await finish(), /^Refused: /)
  if (stopped) {
    endTurn()
    await settled(async () => run().state !== 'running', 'the Run stops')
  }
  await git(lane, 'switch', '-q', branch)
  if (stopped) await tell('Go on without it.')
  assert.match(await finish(), /without 1 commit/, 'while the other branch has it, the card is held')
  return { ...desk, ...team, made }
}

/* Commits thrown away on purpose do not hold their card for good, and are never left out without a word to the person. */
const GONE = '1 commit it had when it was not is on no branch any more: it will not be part of the result'

test('commits the agent threw away in the turn it made them in stop the Run, which says so, before the card is finished', LIMIT, async (t) => {
  const { repo, board, endTurn, finish, run, sent, tell } = await leftBehind(t, false)
  await repo.git('branch', '-D', 'elsewhere')
  for (let tries = 2; tries; tries--) {
    const refused = await finish()
    assert.ok(refused.startsWith('Refused: ') && refused.includes(GONE), refused)
    assert.match(refused, /End your turn and say so: the person is told first/)
  }
  endTurn()
  await settled(async () => run().state === 'stalled', 'the Run stops')
  assert.ok((run().reason ?? '').includes(GONE), run().reason ?? '')
  assert.deepEqual([sent(), (await board()).board.intents.length], [1, 1])
  await tell('Go on.')
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})

test('a commit the agent skipped in a rebase, on the branch that had it, is told to the person before the card is finished', LIMIT, async (t) => {
  const { lane, branch, board, endTurn, finish, run, sent, tell } = await leftBehind(t, false)
  await writeFile(join(lane, 'one.md'), 'lane\n')
  await git(lane, 'add', '.')
  await git(lane, 'commit', '-q', '-m', 'The lane’s own')
  await git(lane, 'switch', '-q', 'elsewhere')
  await assert.rejects(git(lane, 'rebase', branch))
  await git(lane, 'rebase', '--skip')
  assert.match(await finish(), /^Refused: .* belongs on /, 'nothing is missing there, and it is still not finished')
  await git(lane, 'switch', '-q', branch)
  const words = '1 commit it had when it was not was left out or changed by a rebase'
  assert.ok((await finish()).includes(words))
  endTurn()
  await settled(async () => run().state === 'stalled', 'the Run stops')
  assert.ok((run().reason ?? '').includes(words), run().reason ?? '')
  assert.deepEqual([sent(), (await board()).board.intents.length], [1, 1])
  await tell('Go on.')
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})

test('commits the person threw away while the Run is stopped hold the card until the stop has said so for a turn', LIMIT, async (t) => {
  const { repo, host, restart, goal, board, endTurn, finish, run, sent, tell } = await leftBehind(t)
  await repo.git('branch', '-D', 'elsewhere')
  assert.ok((await finish()).includes(GONE))
  assert.ok(!(run().reason ?? '').includes(GONE), 'the agent being refused tells the person nothing')
  const nudged = t.mock.method(host().teamPlane, 'nudgeRoom')
  endTurn()
  await settled(async () => (run().reason ?? '').includes(GONE), 'the stop says it')
  assert.match(run().reason ?? '', /tell it to go on/)
  assert.deepEqual(nudged.mock.calls.map((call) => call.arguments), [[goal]])
  assert.deepEqual([run().state, sent()], ['stalled', 1])

  // A message may have been on its way before the stop said it, so this turn does not finish the card either.
  await restart()
  await tell('Go on.')
  assert.ok((await finish()).includes(GONE))
  endTurn()
  await settled(async () => sent() === 2, 'the card is handed out again')
  assert.deepEqual([run().state, run().reason], ['running', null])
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})

test('a commit Git cannot read holds the card until the person marks it done', LIMIT, async (t) => {
  const { repo, host, goal, made, board, endTurn, finish, run, sent, tell } = await leftBehind(t)
  await repo.git('branch', '-D', 'elsewhere')
  // As a prune leaves it.
  await rm(join(repo.dir, '.git', 'objects', made.slice(0, 2), made.slice(2)))
  for (let turns = 2; turns; turns--) {
    const refused = await finish()
    assert.ok(refused.startsWith('Refused: ') && refused.includes('Git could not read 1 commit it had when it was not: it is no longer in the repository'), refused)
    assert.ok(!refused.includes(made), refused)
    endTurn()
    await settled(async () => (run().reason ?? '').includes('Git could not read 1 commit'), 'the stop says it')
    await tell('Go on.')
    assert.deepEqual([run().state, sent()], ['stalled', 1])
  }
  assert.match(run().reason ?? '', /Make it again there if it is still needed, and choose Mark done on the card\. Then open its conversation and tell it to go on/)
  await host().call('team/intent', { room: goal, id: 1, action: 'done' })
  endTurn()
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
  assert.deepEqual([run().state, run().reason], ['running', null])
})

test('more changed files than the desk compares do not let a card go without its commits', LIMIT, async (t) => {
  const { lane, board, finish } = await leftBehind(t)
  await Promise.all(Array.from({ length: 501 }, (_, at) => writeFile(join(lane, `made-${at}.txt`), '')))
  const refused = await finish()
  assert.ok(refused.startsWith('Refused: ') && refused.includes('without 1 commit'), refused)
  assert.equal((await board()).board.intents.length, 1)
})
