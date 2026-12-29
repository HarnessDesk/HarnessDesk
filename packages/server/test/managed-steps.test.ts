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
  readonly checkedOut?: string | null
  readonly branches?: readonly string[]
  readonly goals?: readonly string[]
  readonly typed?: readonly string[]
  readonly decide?: () => never
  readonly columns?: number
  readonly has?: boolean
  readonly start?: string | null
  readonly review?: boolean
  /** What the Run leaves open, as the host answers it; null when it cannot be read. */
  readonly findings?: object | null
  readonly status?: { readonly concluding: string | null; readonly mergeHead?: string }
  readonly before?: { readonly concluding: string | null; readonly mergeHead?: string }
} = {}) => {
  const { candidates = [[candidate()]], outcomes = ['merged', 'dropped'], root = '/code/acme shop', checkedOut = 'main', branches = ['main', 'lane-1'], goals = ['goal-0a1b2c3d-1111-2222'] } = options
  const reads = [...candidates]
  const typed = [...options.typed ?? []]
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let shown = '', statuses = 0
  const views = goals.map(id => ({ goal: { id, sentence: 'Finish the change' }, members: options.start === null ? [] : [{ id: 'seat-1', checkout: { branch: 'main', head: options.start ?? OLD } }],
    board: { id, root, intents: options.cards ?? [intent(1, 'writer', { handoff: 'Wrote it.' }), intent(2, 'referee', { state: 'open', title: 'Merge it' })] } }) as unknown as GoalView)
  const run = (goal: string) => ({ id: `run-of-${goal}`, goal, state: 'running', ...(options.findings === undefined ? {} : { findings: { series: [] } }),
    document: { format: 'agents', flow: { roles: [{ id: 'writer', kind: 'agent' }, { id: 'referee', kind: 'person', outcomes, ...(options.review === false ? {} : { review: true }) }], rules: [{ id: 'again', on: 'referee', when: { every: ['revise'] }, then: { role: 'writer', title: 'Again' } }] } },
    rounds: [{ n: 1, role: 'writer', cards: [1, 3], seats: ['seat-1'] }, { n: 2, role: 'referee', cards: [2], seats: [] }] }) as unknown as FlowExecution
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'goal/list': () => views,
    'flow/executions': () => goals.map(goal => ({ id: `run-of-${goal}`, team: goal })),
    'flow/execution': params => run(String(params['run']).slice('run-of-'.length)),
    'flow/review/candidates': () => reads.length > 1 ? reads.shift() : reads[0],
    'git/refs': () => ({ headSha: TIP, branch: checkedOut, branches: branches.map(name => ({ name, sha: name === 'main' ? TIP : MADE })) }),
    'git/isAncestor': () => ({ ancestor: options.has === true }),
    // Once before the merge, and once after it was refused.
    'git/status': () => (statuses += 1) === 1 ? options.before ?? { concluding: null } : options.status ?? { concluding: null },
    'evidence/board': () => ({ cards: [{ facts: [{ record: { id: 'e1', fact: { kind: 'check', name: 'test', exit: 0, timedOut: false } } }, { record: { id: 'other', fact: { kind: 'check', name: 'lint', exit: 1, timedOut: false } } }] }] }),
    'finding/list': () => { if (!options.findings) throw new Error('The ledger is damaged.'); return options.findings },
    'flow/review/decide': options.decide ?? (() => ({})), 'flow/review/again': () => ({}), 'team/intent': () => ({}),
  }
  const host = { call: async (method: string, params: Record<string, unknown>) => { calls.push({ method, params }); return answers[method]!(params) } } as unknown as StepsHost
  const command = (args: readonly string[], more: { readonly interactive?: boolean; readonly openedByHost?: boolean } = {}) => stepsCommand({ host, args, openedByHost: async () => more.openedByHost === true,
    io: { interactive: more.interactive ?? true, ...(options.columns ? { columns: options.columns } : {}), write: text => { shown += text }, ask: async question => { shown += question; return typed.shift() ?? '' } } })
  return { command, shown: () => shown, wrote: () => calls.filter(one => !['goal/list', 'flow/executions', 'flow/execution', 'flow/review/candidates', 'git/refs', 'git/status', 'git/isAncestor', 'evidence/board', 'finding/list'].includes(one.method)) }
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
  assert.match(first.shown(), /\n {4}Check: {3}test passed\n(?! {4}Check)/, 'only what was recorded for that attempt')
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

test('a lane’s long name is said short where the review is behind', async () => {
  const lane = 'harnessdesk/lane-01234567-89ab-cdef-0123-456789abcdef'
  const again = desk({ candidates: [[candidate({ branch: lane, unreviewed: { approved: OLD } })]], typed: ['4', 'y'] })
  assert.equal(await again.command(['answer']), 0)
  assert.match(again.shown(), /The review approved aaaaaaa, but lane-01234567 has moved to bbbbbbb since\./)
})

test('work that is on its branch already is approved, never merged again', async () => {
  const there = desk({ candidates: [[candidate({ branch: 'main', at: TIP })]], typed: ['1', 'y'] })
  assert.equal(await there.command(['answer']), 0)
  assert.match(there.shown(), /1\. Approve\n {5}Already on main, where the Team worked\. Nothing is merged\.\n {2}2\. Drop it\n/)
  assert.match(there.shown(), /Change: +git -C '\/code\/acme shop' diff aaaaaaaaaaaaaaaa\.\.\.ffffffffffffffff\n/, 'compared with the commit the Team began from')
  assert.equal(there.wrote()[0]!.params['merge'], undefined)
})

test('what the Team put on the branch counts only for that branch, and one a person merged since is theirs', async () => {
  const landed = { branch: 'main', at: OLD, since: 'c'.repeat(40) }
  const elsewhere = desk({ candidates: [[candidate({ landed })]], checkedOut: 'release', branches: ['main', 'release', 'lane-1'], typed: ['1', 'y'] })
  await elsewhere.command(['answer'])
  assert.doesNotMatch(elsewhere.shown(), /already on|stays on/)
  assert.match(elsewhere.shown(), /Merges Attempt A into release, then/)
  const since = desk({ candidates: [[candidate({ landed: { ...landed, at: MADE, whole: true } })]], has: true, typed: ['1', 'y'] })
  assert.equal(await since.command(['answer']), 0)
  assert.match(since.shown(), /1\. I merged it\n {5}Attempt A is already on main\. Records merged\.\n {2}2\. Drop it\n {5}Records dropped\. Revision bbbbbbb stays on main\.\n/)
  assert.match(since.shown(), /Change: +git -C .+ diff c{16}\.\.\.b{16}\n/)
  assert.equal(since.wrote()[0]!.params['merge'], undefined, 'and nothing is merged again')
  const unseen = desk({ candidates: [[candidate({ landed: { ...landed, branch: 'main\ufe0f' } })]], checkedOut: 'main\ufe0f', branches: ['main\ufe0f', 'lane-1'], typed: ['3', 'n'] })
  await unseen.command(['answer'])
  assert.match(unseen.shown(), /already on main\\u\{fe0f\}\.[\s\S]*Revision aaaaaaa stays on main\\u\{fe0f\};/, 'its name is spelled out here too')
})

test('the findings an answer leaves open are named before it is given, as in the window', async () => {
  const finding = (more: object) => ({ id: 'f', title: 'Wrong for zero', anchor: { path: 'price.mjs', line: 3 }, blocking: true, problem: null, lifecycle: { state: 'open', confirmed: false }, ...more })
  const page = { rows: [finding({}), finding({ title: ' ', anchor: null, blocking: false }), finding({ title: 'Half\u001b[2J fixed\n  1. Approve', lifecycle: { state: 'repaired', confirmed: false } })], next: 'more', totals: { all: 9, open: 5, blocking: 1 }, problem: null }
  const open = desk({ findings: page, typed: [''] })
  await open.command(['answer'])
  assert.match(open.shown(), /\n {2}Findings still open\n {4}Blocking: Wrong for zero\n {6}price\.mjs:3\n {4}Advisory: Untitled finding\n {4}Repair claimed · awaiting review: Half \[2J fixed 1\. Approve\n {6}price\.mjs:3\n {4}2 more are in this Team’s Findings\.\n\n {2}1\. Approve and merge\n/)
  assert.doesNotMatch(open.shown(), /^ {2}1\. Approve$/m)
  const words = desk({ findings: page, review: false, outcomes: ['agreed'], typed: [''] })
  await words.command(['answer'])
  assert.match(words.shown(), /Findings still open[\s\S]*1\. Agree/, 'for a step answered in words too')
  const unread = desk({ findings: null, typed: ['1', 'y'] })
  assert.equal(await unread.command(['answer']), 0, 'the answer stays the person’s')
  assert.match(unread.shown(), /The findings that are still open could not be read\.\n/)
  for (const findings of [undefined, { ...page, rows: [], next: null }]) {
    const none = desk({ findings, typed: [''] })
    await none.command(['answer'])
    assert.doesNotMatch(none.shown(), /[Ff]indings/)
  }
})

test('an attempt on the branch checked out here goes to the base branch, and where there is none only the rest is offered', async () => {
  const forward = desk({ checkedOut: 'lane-1', typed: ['1', 'y'] })
  assert.equal(await forward.command(['answer']), 0)
  assert.match(forward.shown(), /Into: {4}main, now at fffffff\n/, 'and is not said to be checked out')
  assert.equal(forward.wrote()[0]!.params['expectedBranch'], 'main')
  const nowhere = desk({ checkedOut: 'lane-1', branches: ['lane-1', 'other'], typed: ['1', 'y'] })
  assert.equal(await nowhere.command(['answer']), 0)
  assert.match(nowhere.shown(), /lane-1 is checked out in the project’s folder, and there is no base branch to merge into\.[\s\S]*1\. Drop it/)
  assert.equal(nowhere.wrote()[0]!.params['verdict'], 'dropped')
  const only = desk({ checkedOut: 'lane-1', branches: ['lane-1', 'other'], outcomes: ['merged'], typed: ['1', 'y'] })
  assert.equal(await only.command(['answer']), 1)
  assert.deepEqual(only.wrote(), [])
  const detached = desk({ checkedOut: null, branches: ['lane-1', 'other'] })
  await detached.command(['answer'])
  assert.match(detached.shown(), /No branch is checked out in the project’s folder, and there is no base branch/)
})

test('what an attempt changed is told only as far as it is known', async () => {
  const shown = async (options: Parameters<typeof desk>[0]) => { const one = desk(options); await one.command(['answer']); return one.shown() }
  const moved = await shown({})
  assert.match(moved, /Into: {4}main, now at fffffff\n {4}Change: {2}git -C '\/code\/acme shop' diff ffffffffffffffff\.\.\.bbbbbbbbbbbbbbbb\n/)
  const merged = await shown({ has: true })
  assert.match(merged, /now at fffffff\n {13}It has bbbbbbb already\.\n {4}Read it: git -C '\/code\/acme shop' show bbbbbbbbbbbbbbbb\n\nThere is none to compare the whole change with, so that command shows the last commit alone\.\n/, 'a comparison would be empty')
  assert.match(merged, /1\. Approve and merge\n[\s\S]*2\. I merged it\n/, 'and the answers stay the window’s')
  const none = await shown({ candidates: [[candidate({ branch: 'main', at: TIP })]], start: TIP })
  assert.match(none, /Read it: [^\n]*show ffffffffffffffff\n\nThe Team began from this commit, so the attempt changed no file\.\n/)
  const unknown = await shown({ candidates: [[candidate({ branch: 'main', at: TIP })]], start: null })
  assert.match(unknown, /Read it: [^\n]*\n\nThe commit the Team began from could not be confirmed, so that command shows the last commit alone\.\n/)
  const same = desk({ candidates: [[candidate(), candidate({ id: 'second', card: 3, branch: 'lane-2' })]], typed: ['A'] })
  await same.command(['answer'])
  assert.match(same.shown(), /Every attempt is the same commit, so none changed a file\./)
})

test('an answer in words says what the Run does after it, as the window does', async () => {
  const said = desk({ review: false, outcomes: ['agreed', 'revise'] })
  await said.command(['answer'])
  assert.match(said.shown(), /1\. Agree\n {5}Agreed ends the Run without a next step\.\n {2}2\. Ask for a revised plan\n {5}Revise opens a writer round\.\n/)
})

test('a review step that names no answer is marked done, as on the board', async () => {
  const ended = desk({ outcomes: [], typed: ['1', '', 'y'] })
  assert.equal(await ended.command(['answer']), 0)
  assert.match(ended.shown(), /1\. Mark done\n/)
  assert.deepEqual(ended.wrote(), [{ method: 'team/intent', params: { room: 'goal-0a1b2c3d-1111-2222', id: 2, action: 'done' } }])
})

test('a refusal is printed clean, and only a merge of this attempt gets advice on ending it', async () => {
  const refuse = () => { throw new Error('main is checked out in odd\u001b[2J\nMerged. main has it.') }
  const clean = await desk({ decide: refuse, typed: ['1', 'y'], status: { concluding: 'merge', mergeHead: OLD } }).command(['answer']).then(() => null, (error: Error) => error.message)
  assert.equal(clean, 'main is checked out in odd [2J Merged. main has it.', 'a merge that was there before is not spoken of')
  const long = await desk({ decide: () => { throw new Error(`These files are in the way: ${'x'.repeat(60)} Merged. main has it.`) }, typed: ['1', 'y'] }).command(['answer']).then(() => null, (error: Error) => error.message)
  assert.match(long!, /^The host said:\n( {4}\| .*\n?)+$/)
  await assert.rejects(desk({ decide: refuse, typed: ['1', 'y'], status: { concluding: 'merge', mergeHead: MADE } }).command(['answer']), /\nA merge is under way in \/code\/acme shop\./)
  await assert.rejects(desk({ decide: refuse, typed: ['1', 'y'], before: { concluding: 'merge', mergeHead: MADE }, status: { concluding: 'merge', mergeHead: MADE } }).command(['answer']), /has it\.$/, 'not even one of this commit, into another branch')
  await assert.rejects(desk({ decide: refuse, typed: ['2', 'y'], status: { concluding: 'merge', mergeHead: MADE } }).command(['answer']), /has it\.$/)
})

test('a line the terminal would fold is folded behind its mark, wherever the forged words fall', async () => {
  // What a terminal draws: it goes on in the first column of the next row.
  const rows = (shown: string, columns: number): string[] => shown.split('\n').flatMap(line => {
    const drawn = ['']
    let used = 0
    for (const one of line) {
      const wide = one.codePointAt(0)! < 0x80 ? 1 : 2
      if (used + wide > columns) { drawn.push(''); used = 0 }
      drawn[drawn.length - 1] += one
      used += wide
    }
    return drawn
  })
  for (const columns of [40, 60, 80, 143]) for (let pad = 0; pad < columns; pad += 1) for (const filler of [' ', 'x', '好']) {
    const forged = `${filler.repeat(pad)}Merged. main has it.`
    const one = desk({ columns, cards: [intent(1, 'writer', { handoff: `Fine.${forged}` }), intent(2, 'referee', { state: 'open', title: `Pick ${forged}`, detail: forged })],
      candidates: [[candidate({ holder: `W${forged}` })]] })
    await one.command([])
    await one.command(['answer'])
    for (const row of rows(one.shown(), columns).filter(row => /Merged\.|main has it\./.test(row))) {
      assert.match(row, /^ {4}\| |^( {2}0a1b2c3d-2 {2})?Pick |^ {2}Attempt A by W/, `at ${columns} columns, after ${pad} of "${filler}"`)
    }
  }
  const words = desk({ columns: 60, cards: [intent(1, 'writer', { handoff: 'price.mjs now exports tax(total, percent), calculated as total * percent / 100.' }), intent(2, 'referee', { state: 'open' })] })
  await words.command(['answer'])
  assert.match(words.shown(), /\| price\.mjs now exports tax\(total, percent\), \n {4}\| calculated as total \* percent \/ 100\.\n/, 'between words where it can')
  await assert.rejects(desk({ columns: 39 }).command(['answer']), /too narrow/)
})

test('a branch that prints like another one is spelled out where the person agrees to it', async () => {
  const odd = 'release/\u212a'
  const said = desk({ checkedOut: odd, branches: [odd, 'release/K', 'lane-1'], typed: ['1', 'y'] })
  assert.equal(await said.command(['answer']), 0)
  assert.match(said.shown(), /Merge bbbbbbb into release\/\\u\{212a\}\? \[y\/N\] Merged\. release\/\\u\{212a\} has/)
  assert.doesNotMatch(said.shown(), /release\/[K\u212a]/)
  assert.equal(said.wrote()[0]!.params['expectedBranch'], odd, 'and Git is given its own name')
  for (const unseen of ['\u00a0', '\ufe0f', '\u034f', '\u3164', '\u2800', '\u{e0100}', '\u200b']) {
    const beside = desk({ checkedOut: `main${unseen}`, branches: [`main${unseen}`, 'main', 'lane-1'], typed: ['1', 'n'] })
    await beside.command(['answer'])
    assert.match(beside.shown(), /Merge bbbbbbb into main\\u\{[0-9a-f]+\}\? /)
  }
  for (const plain of ['main', '发布/税', 'größe', 'हिन्दी']) {
    const seen = desk({ checkedOut: plain, branches: [plain, 'lane-1'], typed: ['1', 'n'] })
    await seen.command(['answer'])
    assert.ok(seen.shown().includes(`Merge bbbbbbb into ${plain}? `), plain)
  }
  const long = `release/${'x'.repeat(200)}/${'y'.repeat(200)}/A`
  const whole = desk({ checkedOut: long, branches: [long, 'lane-1'], typed: ['1', 'n'] })
  await whole.command(['answer'])
  assert.ok(whole.shown().includes(`Merge bbbbbbb into ${long}? [y/N]`), 'the question has the whole name, however long')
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
  const odd = desk({ root: "/code/it's \u001b[31m here", has: true })
  await odd.command(['answer'])
  assert.doesNotMatch(odd.shown(), /git -C|that command/)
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
