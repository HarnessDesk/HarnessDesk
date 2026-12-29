import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { flowStepOf, placeCard } from '@harnessdesk/protocol'

import { git, LIMIT, openDesk, settled } from './fixtures/held-card.js'

/*
 * A branch changed in a terminal cannot be stopped, and is not the Seat's: `commit_work` and `complete_claim` refuse with
 * one answer, the card then waits for the person, and says what gets the same Run going again.
 */

for (const [how, away, back] of [
  ['switched to another branch', ['switch', '-q', '-c', 'elsewhere'], (branch: string) => ['switch', '-q', branch]],
  ['renamed in a terminal', ['branch', '-m', 'elsewhere'], (branch: string) => ['branch', '-m', branch]],
] as const) {
  test(`a worktree ${how} stops the card, and going back lets the same Run finish it`, LIMIT, async (t) => {
    const { restart, team } = await openDesk(t)
    const { goal, lane, branch, board, handed, endTurn, commit, finish, run, sent, tell } = await team()
    await handed()
    await writeFile(join(lane, 'answer.md'), '# Answer\n')
    await git(lane, ...away)
    const before = await git(lane, 'rev-parse', 'HEAD'), { id } = run()
    const refused = [await commit('Answer'), await finish()]
    for (const answer of refused) {
      assert.ok(answer.includes(`it is on elsewhere, not ${branch}`), answer)
      assert.match(answer, /If you cannot, end your turn and say so: the card then waits for the person\.$/)
    }
    assert.doesNotMatch(refused[1]!, /Commit them with commit_work/, 'one refusal does not send the agent to the other')
    assert.equal(await git(lane, 'rev-parse', 'HEAD'), before, 'nothing was committed')

    endTurn()
    await settled(async () => run().state !== 'running' || sent() > 1, 'the turn’s end is answered')
    assert.equal(run().state, 'stalled')
    const reason = run().reason ?? ''
    assert.ok(reason.startsWith('Card #1 is waiting for you: ') && reason.includes(`it is on elsewhere, not ${branch}`), reason)
    assert.ok(reason.includes(`git branch -m ${branch}`) && /tell it to go on/.test(reason), reason)
    assert.doesNotMatch(reason, /Run again/, 'that starts over in a new worktree, without this work')
    assert.equal(sent(), 1, 'the card was not handed out again')
    const intent = (await board()).board.intents[0]!, step = flowStepOf(intent, undefined, [run()])!
    assert.deepEqual(placeCard({ intent, evidence: undefined, stranded: false, holderWaits: false, forPerson: false, live: step.live, runStopped: step.stopped, flowStep: step }),
      { column: 'needs', why: 'run stopped' })

    // The person goes back as the card says, also after a restart, and the same Run goes on.
    if (how.startsWith('renamed')) await restart()
    await git(lane, ...back(branch))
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
  assert.match(run().reason ?? '', /tell it to go on/)
  await git(lane, 'switch', '-q', branch)
  assert.match(await host().teamPlane.claim(1, seat), /^Claimed #1/)
  assert.match(await commit('Answer'), /^Committed 1 file/)
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the next step is opened')
})
