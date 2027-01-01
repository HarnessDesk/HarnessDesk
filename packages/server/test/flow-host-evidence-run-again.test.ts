import assert from 'node:assert/strict'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { INDEPENDENT_AGENTS_PREFERENCE, ValidationError, agentPairKey, parseClientMessage } from '@harnessdesk/protocol'

import { desk, E2E, git, settled } from './fixtures/flow-host-evidence.js'

const FLOW = `version: 2
name: Check the Team checkout
roles:
  person: { kind: person, outcomes: [done] }
  check: { kind: check, run: pwd, exits: { "0": pass }, otherwise: fail }
seed: { role: person, title: Begin }
rules:
  - { id: check, on: person, then: { role: check, title: Check } }
`

test('Run again reads the saved independence answer from the earlier Run', E2E, async t => {
  const d = await desk(t, { id: 'fake-b', provider: null })
  const source = `version: 2
name: Write and review
roles:
  writer: { kind: agent, uses: requirements-analyst, grant: read }
  reviewer: { kind: agent, uses: code-reviewer, grant: read, independentOf: [writer] }
seed: { role: writer, title: Draft the plan }
rules:
  - { id: review, on: writer, then: { role: reviewer, title: Review the plan } }
`
  const params = { root: await realpath(d.root), source }
  const asked = await d.host.call('flow/preview', { ...params, independent: [] })
  const questions = asked.problems.flatMap(problem => problem.confirm ?? [])
  assert.deepEqual(questions.map(one => [one.role, one.pair]), [['reviewer', ['fake-b', 'fake']]])
  const confirmed = await d.host.call('flow/preview', { ...params, independent: questions.map(one => one.id) })
  assert.ok(confirmed.token, JSON.stringify(confirmed.problems))
  const first = await d.host.call('flow/start-goal', { ...params, token: confirmed.token, sentence: 'Draft and review the plan' })
  d.runs.push(first.id)
  assert.deepEqual(first.independent, questions.map(one => one.id))
  await d.host.call('flow/execution/stop', { run: first.id, reason: 'Restart the work' })

  const continuation = { ...params, continues: first.id }
  const again = await d.host.call('flow/preview', { ...continuation, independent: [] })
  assert.ok(again.token, JSON.stringify(again.problems))
  assert.ok(again.problems.some(problem => problem.level === 'warning' && problem.text.startsWith('You said')))
  const next = await d.host.call('flow/start-goal', { ...continuation, token: again.token, sentence: 'Draft and review the plan' })
  d.runs.push(next.id)
  assert.deepEqual(next.independent, first.independent)
})

test('an answer about two agents is kept on the desk: the next Team of theirs starts without the question', E2E, async t => {
  const d = await desk(t, { id: 'fake-b', provider: null })
  const source = `version: 2
name: Write and review
roles:
  writer: { kind: agent, uses: requirements-analyst, grant: read, seats: [{ runtime: fake }] }
  reviewer: { kind: agent, uses: code-reviewer, grant: read, seats: [{ runtime: fake-b }], independentOf: [writer] }
seed: { role: writer, title: Draft the plan }
rules:
  - { id: review, on: writer, then: { role: reviewer, title: Review the plan } }
`
  const params = { root: await realpath(d.root), source, independent: [] }
  const asked = await d.host.call('flow/preview', params)
  const question = asked.problems.flatMap(problem => problem.confirm ?? [])[0]
  assert.ok(question?.pair && question.setup, JSON.stringify(asked.problems))
  const { pair, setup } = question
  const wire = (said: unknown) => parseClientMessage({ kind: 'request', id: 1, method: 'app/state/set', params: { patch: { [INDEPENDENT_AGENTS_PREFERENCE]: said } } })
  assert.throws(() => wire({ [agentPairKey('fake', 'fake-b')]: true }), ValidationError, 'an answer comes with what it was given for')
  assert.doesNotThrow(() => wire({ [agentPairKey('fake', 'fake-b')]: { different: false, setup } }))
  await d.host.call('app/state/set', { patch: { [INDEPENDENT_AGENTS_PREFERENCE]: { [agentPairKey(...pair)]: { different: true, setup } } } })
  const next = await d.host.call('flow/preview', params)
  assert.ok(next.token, JSON.stringify(next.problems))
  const run = await d.host.call('flow/start-goal', { root: params.root, source, token: next.token, sentence: 'Draft and review the plan' })
  d.runs.push(run.id)
  assert.deepEqual(run.independent?.map(id => id.slice(0, id.indexOf(':'))), ['reviewer[0]'])
  // The agent says it is set up another way now, so what was said of it was about something else.
  Object.assign(d.runtimes[1]!, { setupAt: async () => 'another service address' })
  const changed = await d.host.call('flow/preview', params)
  assert.equal(changed.token, null)
  assert.equal(changed.problems.filter(problem => problem.level === 'error' && problem.confirm?.pair).length, 1, JSON.stringify(changed.problems))
  const backup = await d.host.call('backup/export', {}) as { preferences: Record<string, unknown> }
  assert.ok(!Object.hasOwn(backup.preferences, INDEPENDENT_AGENTS_PREFERENCE), 'an answer about this desk’s agents stays on it')
})

test('the wire continuation previews the retained Team checkout and runs its check there', E2E, async t => {
  const d = await desk(t)
  const retained = join(d.root, 'retained')
  await mkdir(retained)
  const goal = await d.host.call('goal/create', { root: d.root, cwd: retained, sentence: 'Check this checkout' })
  const { root, cwd } = goal.goal
  const binding = { id: goal.goal.id, revision: goal.goal.revision }
  const dry = await d.host.call('authoring/start/preview', { context: { kind: 'project', root }, source: FLOW, vars: {}, goal: binding })
  assert.ok(dry.flow.token, JSON.stringify(dry.flow.problems))
  const earlier = await d.host.call('flow/start-goal', { root, source: FLOW, sentence: 'Check this checkout', token: dry.flow.token, goal: binding })
  d.runs.push(earlier.id)
  await d.host.call('flow/execution/stop', { run: earlier.id, reason: 'Start a fresh Run' })
  const params = { root, source: FLOW, continues: earlier.id }
  const preview = await d.host.call('flow/preview', params)
  assert.ok(preview.token, JSON.stringify(preview.problems))
  assert.equal(preview.commands[0]!.cwd, cwd)
  await assert.rejects(d.host.call('flow/start-goal', { root, source: FLOW, sentence: 'Another Team', token: preview.token }), /Review the dry run again/)
  const fresh = await d.host.call('flow/preview', params)
  const held = await d.host.call('flow/preview', params)
  assert.ok(held.token)
  const next = await d.host.call('flow/start-goal', { ...params, sentence: 'Check this checkout', token: fresh.token! })
  d.runs.push(next.id)
  assert.equal(next.goal, earlier.goal)
  await d.host.teamPlane.intentAction(next.goal, next.rounds[0]!.cards[0]!, 'done', undefined, 'done')
  const finished = await settled(d, next.id)
  assert.equal(finished.state, 'settled')
  const evidence = await d.host.call('evidence/board', { room: next.goal })
  const checks = evidence.cards.flatMap(card => card.facts).map(one => one.record.fact).filter(one => one.kind === 'check')
  const actual = await realpath(cwd)
  assert.ok(checks.some(fact => fact.exit === 0 && fact.tail.trim() === actual), JSON.stringify(checks))
  // The card the first Run left is history: no check starts on it, and the phone does not count it as work to do.
  const left = earlier.rounds[0]!.cards[0]!
  // Stopping the Run dropped it; the person can still put it back.
  await d.host.teamPlane.intentAction(next.goal, left, 'reopen')
  assert.equal(d.host.teamPlane.stateFor(next.goal).intents.find(one => one.id === left)?.state, 'open')
  await assert.rejects(d.host.call('evidence/check/run', { room: next.goal, card: left, name: 'verify' }), /An earlier Run left this card, so no check starts on it\./)
  const loose = await d.host.call('session/create', { runtime: d.runtimes[0]!.info.id, options: { cwd } })
  await assert.rejects(d.host.call('goal/assign', { goal: next.goal, card: left, session: { runtime: loose.runtime, sessionId: loose.id } }), /An earlier Run left this card/)
  const { items } = await d.host.call('workspace/read' as never, {} as never) as { items: { id: string; team?: { stageNote?: string } }[] }
  assert.equal(items.find(one => one.id === next.goal)?.team?.stageNote, '2 of 2 done')
  const stale = await d.host.call('flow/preview', params)
  assert.equal(stale.token, null, 'a superseded Run cannot preview another successor')
  assert.ok(stale.problems.some(one => /newer Run/.test(one.text)), JSON.stringify(stale.problems))
  await assert.rejects(d.host.call('flow/start-goal', { ...params, sentence: 'Stale consent', token: held.token }), /Review the dry run again/)
  const current = { root, source: FLOW, continues: next.id }
  const currentPreview = await d.host.call('flow/preview', current)
  assert.ok(currentPreview.token, JSON.stringify(currentPreview.problems))
  const third = await d.host.call('flow/start-goal', { ...current, sentence: 'Continue current work', token: currentPreview.token })
  d.runs.push(third.id)
  assert.equal(third.continues, next.id)
  assert.equal(third.goal, earlier.goal)
})

test('Run again on a Team pinned to a commit says nothing of the files in the project checkout', E2E, async t => {
  const d = await desk(t)
  const root = await realpath(d.root)
  await git(root, 'branch', 'pinned')
  const source = `version: 2
name: Begin by hand
roles:
  person: { kind: person, outcomes: [done] }
seed: { role: person, title: Begin }
`
  const writing = `version: 2
name: Write
roles:
  writer: { kind: agent, uses: implementer, grant: edit }
seed: { role: writer, title: Write it }
`
  const said = async (context: { kind: 'branch'; branch: string } | { kind: 'project' }) => {
    const dry = await d.host.call('authoring/start/preview', { context: { ...context, root }, source, vars: {} })
    assert.ok(dry.flow.token, JSON.stringify(dry.flow.problems))
    const earlier = await d.host.call('flow/start-goal', { root, source, sentence: 'Begin', token: dry.flow.token })
    d.runs.push(earlier.id)
    await d.host.call('flow/execution/stop', { run: earlier.id, reason: 'Write instead' })
    const again = await d.host.call('flow/preview', { root, source: writing, continues: earlier.id })
    return again.problems.filter(one => /branch checked out in this project|not committed/.test(one.text)).length
  }
  await writeFile(join(root, 'notes.md'), 'x\n')
  assert.equal(await said({ kind: 'branch', branch: 'pinned' }), 0)
  assert.equal(await said({ kind: 'project' }), 2, 'a Team that is not pinned writes in the project checkout')
})
