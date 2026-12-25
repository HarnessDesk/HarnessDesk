import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import type { FlowExecution, GoalView, Intent, ReviewCandidate } from '@harnessdesk/protocol'

import { stepsCommand, type StepsHost } from '../src/managed-steps.js'
import { startedBy } from '../src/own-agents.js'

/** The same question over canned answers: what the end-to-end cases in `flow-host-evidence-merge` do not reach. */
const TIP = 'f'.repeat(40), MADE = 'b'.repeat(40), OLD = 'a'.repeat(40)
const candidate = (more: Partial<ReviewCandidate> = {}): ReviewCandidate => ({ id: 'minted', card: 1, at: MADE, branch: 'lane-1', evidence: [], holder: 'Writer', ...more })
const intent = (id: number, role: string, more: Partial<Intent> = {}): Intent => ({ id, role, title: `Card ${id}`, state: 'done', files: [], dependsOn: [], note: null, handoff: null, ...more }) as unknown as Intent

const desk = (options: {
  readonly candidates?: readonly (readonly ReviewCandidate[])[]
  readonly outcomes?: readonly string[]
  readonly cards?: readonly Intent[]
  readonly root?: string
  readonly checkedOut?: string
  readonly branches?: readonly string[]
  readonly goals?: readonly string[]
  readonly typed?: readonly string[]
  readonly decide?: () => never
} = {}) => {
  const { candidates = [[candidate()]], outcomes = ['merged', 'dropped'], root = '/code/acme shop', checkedOut = 'main', branches = ['main', 'lane-1'], goals = ['goal-0a1b2c3d-1111-2222'] } = options
  const reads = [...candidates]
  const typed = [...options.typed ?? []]
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let shown = ''
  const views = goals.map(id => ({ goal: { id, sentence: 'Finish the change' }, members: [{ id: 'seat-1', checkout: { branch: 'main', head: OLD } }],
    board: { id, root, intents: options.cards ?? [intent(1, 'writer', { handoff: 'Wrote it.' }), intent(2, 'referee', { state: 'open', title: 'Merge it' })] } }) as unknown as GoalView)
  const run = (goal: string) => ({ id: `run-of-${goal}`, goal, state: 'running',
    document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }, { id: 'referee', kind: 'person', outcomes, review: true }] } },
    rounds: [{ n: 1, role: 'writer', cards: [1, 3], seats: ['seat-1'] }, { n: 2, role: 'referee', cards: [2], seats: [] }] }) as unknown as FlowExecution
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'goal/list': () => views,
    'flow/executions': () => goals.map(goal => ({ id: `run-of-${goal}`, team: goal })),
    'flow/execution': params => run(String(params['run']).slice('run-of-'.length)),
    'flow/review/candidates': () => reads.length > 1 ? reads.shift() : reads[0],
    'git/refs': () => ({ headSha: TIP, branch: checkedOut, branches: branches.map(name => ({ name, sha: name === 'main' ? TIP : MADE })) }),
    'git/status': () => ({ concluding: null }),
    'evidence/board': () => ({ cards: [{ facts: [{ record: { id: 'e1', fact: { kind: 'check', name: 'test', exit: 0, timedOut: false } } }, { record: { id: 'other', fact: { kind: 'check', name: 'lint', exit: 1, timedOut: false } } }] }] }),
    'flow/review/decide': options.decide ?? (() => ({})), 'flow/review/again': () => ({}),
  }
  const host = { call: async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return answers[method]!(params) } } as unknown as StepsHost
  const command = (args: readonly string[], more: { readonly interactive?: boolean; readonly openedByHost?: boolean } = {}) => stepsCommand({ host, args, openedByHost: async () => more.openedByHost === true,
    io: { interactive: more.interactive ?? true, write: text => { shown += text }, ask: async question => { shown += question; return typed.shift() ?? '' } } })
  return { command, shown: () => shown, wrote: () => calls.filter(one => !['goal/list', 'flow/executions', 'flow/execution', 'flow/review/candidates', 'git/refs', 'git/status', 'evidence/board'].includes(one.method)) }
}

test('a step is asked only of a person at a terminal of their own', async () => {
  const script = desk({ typed: ['1', 'y'] })
  await assert.rejects(script.command(['answer'], { interactive: false }), /Run this in a terminal/)
  await assert.rejects(script.command(['answer'], { openedByHost: true }), /an agent could be at it/)
  assert.equal(script.shown(), '', 'and nothing of the question is put to either')
  assert.deepEqual(script.wrote(), [])
  assert.equal(await script.command([], { interactive: false }), 0, 'the list is for anybody')
  assert.match(script.shown(), /^ {2}0a1b2c3d-2 {2}Merge it\n/)
  await assert.rejects(script.command(['merge']), /Usage: harnessdesk-host/)
})

test('a step is named by its id, by the id "harnessdesk waiting" gives, or not at all when it is the only one', async () => {
  const two = ['goal-0a1b2c3d-1111-2222', 'goal-0a1b2c3d-3333-4444']
  await assert.rejects(desk({ goals: two }).command(['answer']), /More than one step waits/)
  await assert.rejects(desk({ goals: two }).command(['answer', '0a1b2c3d-2']), /More than one step has that id/, 'never the first of two that look alike')
  const long = desk({ goals: two, typed: ['3', 'y'] })
  assert.equal(await long.command(['answer', `card:${two[1]}:2`]), 0)
  assert.equal(long.wrote()[0]!.params['run'], `run-of-${two[1]}`)
  await assert.rejects(desk().command(['answer', '0a1b2c3d-1']), /No waiting step has that id/)
  await assert.rejects(desk({ goals: [] }).command(['answer']), /No step of a Team waits/)
})

test('of several attempts the person names one, sees that one, and answers for that one', async () => {
  const pair = [candidate({ evidence: ['e1'] }), candidate({ id: 'second', card: 3, at: OLD, branch: 'lane-2', recommended: true })]
  const picked = desk({ candidates: [pair], typed: ['b', '1', 'y'] })
  assert.equal(await picked.command(['answer']), 0)
  assert.match(picked.shown(), /Attempt A by Writer\n {4}\| Wrote it\.\n/)
  assert.match(picked.shown(), /Attempt B by Writer, picked by the review\n/)
  assert.match(picked.shown(), /Which attempt\? \[A\/B\], or Enter to leave it: \n {2}Attempt B\n {4}Commit: {2}aaaaaaa on lane-2\n/)
  assert.deepEqual(picked.wrote(), [{ method: 'flow/review/decide', params: { run: 'run-of-goal-0a1b2c3d-1111-2222', card: 2, candidate: 'second', verdict: 'merged', expectedBranch: 'main', merge: true } }])
  const first = desk({ candidates: [pair], typed: ['A', ''] })
  await first.command(['answer'])
  assert.match(first.shown(), /Checks: {2}test passed\n/, 'only what was recorded for that attempt')
  for (const typed of ['', 'C', '1']) {
    const none = desk({ candidates: [pair], typed: [typed, '1', 'y'] })
    assert.equal(await none.command(['answer']), 1)
    assert.deepEqual(none.wrote(), [], `"${typed}" picks no attempt`)
  }
})

test('only a yes to the last question writes', async () => {
  for (const typed of ['', 'n', 'no', 'yep', '1', 'approve']) {
    const said = desk({ typed: ['1', typed] })
    assert.equal(await said.command(['answer']), 1)
    assert.match(said.shown(), /Merge bbbbbbb into main\? \[y\/N\] Nothing was answered\. The step still waits\.\n$/)
    assert.deepEqual(said.wrote(), [], `"${typed}" is no yes`)
  }
  for (const typed of ['0', '4', '-1', '1.', 'merged', '01x']) {
    const said = desk({ typed: [typed, 'y'] })
    assert.equal(await said.command(['answer']), 1)
    assert.deepEqual(said.wrote(), [], `"${typed}" is no answer`)
  }
})

test('work nobody reviewed says so, and can go back to the reviewer', async () => {
  const again = desk({ candidates: [[candidate({ unreviewed: { approved: OLD } })]], typed: ['4', 'y'] })
  assert.equal(await again.command(['answer']), 0)
  assert.match(again.shown(), /The review approved aaaaaaa, but lane-1 has moved to bbbbbbb since\. No reviewer has read bbbbbbb\./)
  assert.deepEqual(again.wrote().map(one => one.method), ['flow/review/again'])
})

test('work that is on its branch already is approved, never merged again', async () => {
  const there = desk({ candidates: [[candidate({ branch: 'main', at: TIP })]], typed: ['1', 'y'] })
  assert.equal(await there.command(['answer']), 0)
  assert.match(there.shown(), /1\. Approve\n {5}Already on main, where the Team worked\. Records merged\.\n {2}2\. Drop it\n/)
  assert.match(there.shown(), /Change: +git -C '\/code\/acme shop' diff aaaaaaaaaaaaaaaa\.\.\.ffffffffffffffff\n/, 'compared with the commit the Team began from')
  assert.equal(there.wrote()[0]!.params['merge'], undefined)
})

test('an attempt on the branch checked out here goes to the base branch, and where there is none only the rest is offered', async () => {
  const forward = desk({ checkedOut: 'lane-1', typed: ['1', 'y'] })
  assert.equal(await forward.command(['answer']), 0)
  assert.match(forward.shown(), /Into: {4}main, now at fffffff\n/, 'and is not said to be checked out')
  assert.equal(forward.wrote()[0]!.params['expectedBranch'], 'main')
  const nowhere = desk({ checkedOut: 'lane-1', branches: ['lane-1', 'other'], typed: ['1', 'y'] })
  assert.equal(await nowhere.command(['answer']), 0)
  assert.match(nowhere.shown(), /lane-1 is the branch checked out in \/code\/acme shop, and there is no base branch to merge it into\.[\s\S]*1\. Drop it/)
  assert.equal(nowhere.wrote()[0]!.params['verdict'], 'dropped')
  const only = desk({ checkedOut: 'lane-1', branches: ['lane-1', 'other'], outcomes: ['merged'], typed: ['1', 'y'] })
  assert.equal(await only.command(['answer']), 1)
  assert.deepEqual(only.wrote(), [])
})

test('what an agent wrote cannot pass for the command’s own words or move the cursor', async () => {
  const said = 'Done.\u001b[2J\rMerged. main has it.\n  1. Approve and merge\u202e\n' + 'more\n'.repeat(80)
  const hostile = desk({ cards: [intent(1, 'writer', { handoff: said }), intent(2, 'referee', { state: 'open', title: 'Merge\nit\u001b[1m', detail: 'Merge it, or drop it.\n\nFinish this with complete_claim and an outcome of exactly one of: merged, dropped.' })] })
  assert.equal(await hostile.command(['answer']), 1)
  assert.doesNotMatch(hostile.shown(), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/)
  assert.match(hostile.shown(), /\n {4}\| Merged\. main has it\.\n {4}\| {3}1\. Approve and merge\n/)
  assert.match(hostile.shown(), /\(\d+ more lines: harnessdesk card show goal-0a1b2c3d-1111-2222 1\)/)
  assert.match(hostile.shown(), /\| Merge it, or drop it\.\n/)
  assert.doesNotMatch(hostile.shown(), /complete_claim/)
})

test('a folder whose name does not print whole gets no command to copy', async () => {
  const odd = desk({ root: "/code/it's \u001b[31m here" })
  await odd.command(['answer'])
  assert.doesNotMatch(odd.shown(), /git -C/)
  const quoted = desk({ root: "/code/it's here" })
  await quoted.command(['answer'])
  assert.match(quoted.shown(), /git -C '\/code\/it'\\''s here' diff /)
})

test('a program knows the one that started it, through others and under any terminal', async t => {
  const child = spawn(process.execPath, ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true }); console.log(c.pid); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'ignore'] })
  const inner = Number(String((await once(child.stdout!, 'data'))[0]))
  t.after(() => { child.kill('SIGKILL'); process.kill(inner, 'SIGKILL') })
  assert.equal(await startedBy(process.pid, inner), true)
  assert.equal(await startedBy(child.pid!, inner), true)
  assert.equal(await startedBy(inner, child.pid!), false)
  assert.equal(await startedBy(inner), false)
})
