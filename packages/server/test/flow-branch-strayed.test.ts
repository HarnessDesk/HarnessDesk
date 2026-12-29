import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { flowStepOf, placeCard } from '@harnessdesk/protocol'

import { git, heldCard, LIMIT, settled } from './fixtures/held-card.js'

/*
 * A branch changed anywhere but on the desk is not the Seat's: `commit_work` and `complete_claim` refuse with one answer,
 * where each used to send the agent to the other, and the card then waits for the person.
 */

for (const [how, args] of [['switched to another branch', ['switch', '-q', '-c', 'elsewhere']], ['renamed its branch in a terminal', ['branch', '-m', 'elsewhere']]] as const) {
  test(`an agent that ${how} is refused by both tools with one answer, and the card waits for the person`, LIMIT, async (t) => {
    const { host, goal, card, seat, lane, branch, board, handed, endTurn } = await heldCard(t)
    await handed()
    await writeFile(join(lane, 'answer.md'), '# Answer\n')
    await git(lane, ...args)
    const before = await git(lane, 'rev-parse', 'HEAD')
    const commit = await host.teamPlane.commitWork(card.id, 'Answer', seat)
    const finish = await host.teamPlane.complete(card.id, {}, seat)
    for (const answer of [commit, finish]) {
      assert.ok(answer.includes(`it is on elsewhere, not ${branch}`), answer)
      assert.match(answer, /release_claim with blocked: true and forPerson: true/)
    }
    assert.doesNotMatch(finish, /Commit them with commit_work/, 'one refusal does not send the agent to the other')
    assert.equal(await git(lane, 'rev-parse', 'HEAD'), before, 'nothing was committed')

    // Its turn ends with the card still held: no second round, the person is asked.
    endTurn()
    await settled(async () => host.flowsPlane.executionsFor(goal)[0]?.state !== 'running' || host.flowsPlane.executionsFor(goal)[0]!.operations.filter((one) => one.kind === 'turn').length > 1, 'the turn’s end is answered')
    const run = host.flowsPlane.executionsFor(goal)[0]!
    assert.equal(run.state, 'stalled')
    assert.match(run.reason ?? '', new RegExp(`^Card #1 is waiting for you: .*it is on elsewhere, not ${branch}`))
    assert.equal(run.operations.filter((one) => one.kind === 'turn').length, 1, 'the card was not handed out again')
    const intent = (await board()).board.intents[0]!
    assert.equal(intent.state, 'claimed', 'the work is still its Seat’s')
    const step = flowStepOf(intent, undefined, [run])!
    assert.deepEqual(placeCard({ intent, evidence: undefined, stranded: false, holderWaits: false, forPerson: false, live: step.live, runStopped: step.stopped, flowStep: step }),
      { column: 'needs', why: 'run stopped' })

    // The person puts it back, and the same Seat commits what it kept.
    await git(lane, ...(how.startsWith('switched') ? ['switch', '-q', branch] : ['branch', '-m', branch]))
    assert.match(await host.teamPlane.commitWork(card.id, 'Answer', seat), /^Committed 1 file/)
    assert.match(await host.teamPlane.complete(card.id, {}, seat), /^Completed #1/)
  })
}
