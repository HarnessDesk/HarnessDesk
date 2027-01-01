import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { agentPairKey, approvalId, HOST_APPROVALS_OPTION_ID, INDEPENDENT_AGENTS_PREFERENCE, sessionId, type FlowExecution, type GoalView, type PhoneDeviceKind, type PhoneTier } from '@harnessdesk/protocol'

import { GoalPlane } from '../src/goals/plane.js'
import { Host, StateStore } from '../src/index.js'
import { PhoneActs } from '../src/phone-acts.js'
import { PhoneStarts } from '../src/phone-starts.js'
import { phoneLinkOff, type PhoneLinkControl } from '../src/phone-link.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { HoldFake } from './fixtures/hold-runtime.js'
import { tempDir } from './scratch.js'

/*
 * The phone's door on a real Host: a saved Flow in a real repository, a scripted agent, and the calls a paired phone
 * makes, with the caller the link would have filled in. A start here makes a real Team and a real Run, and the Run
 * carries the phone's stamp.
 */

const exec = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await exec('git', ['-C', cwd, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()

const FLOW = [
  'version: 2',
  'name: Fix and check',
  'summary: One writes in its own checkout, then the checks run.',
  'inputs:',
  '  task: { label: Task }',
  'roles:',
  '  fixer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "node -e 0", exits: { "0": pass }, otherwise: fail, timeout: 60 }',
  'seed: { role: fixer, title: "{{task}}" }',
  'rules:',
  '  - { id: to-verify, on: fixer, then: { role: verify, title: Check the fix } }',
  'messaging: board-only',
  'wait: 240',
  '',
].join('\n')

/** What the link adds to a call from a paired phone: the device it proved and the name it is called. */
const PHONE = { phone: '0a1b2c3d-device', device: { id: 'phone:0a1b2c3d-device', label: 'Jane’s phone' } }
const KEY = '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a11'

const desk = async (t: TestContext, stateDir = tempDir('hd-phone-team-state-')) => {
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-phone-team-builtins-'), catalogRefreshMs: 0 })
  const runtime = new FakeRuntime()
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  await mkdir(join(stateDir, 'agents', 'implementer'), { recursive: true })
  await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'), '---\nname: Implementer\nceiling: edit\nanswers: [committed]\nprefer: [fake]\n---\nDo the work.\n', 'utf8')
  const work = tempDir('hd-phone-team-repo-')
  await git(work, 'init', '-q', '-b', 'main')
  await mkdir(join(work, '.harnessdesk', 'flows'), { recursive: true })
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-check.yml'), FLOW)
  await writeFile(join(work, 'README.md'), 'hello\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'first')
  await host.call('workspace/open', { path: work })
  // The phone link as the host sees it: one paired phone that may read, run and answer. A start asks it again, right
  // before it begins, whether the phone that sent the request is still paired and may still run things.
  let tiers: readonly PhoneTier[] = ['read', 'run', 'answer']
  // When the phone paired, or null once it is removed: pairing it again is a later time.
  let pairedAt: number | null = 1
  let kind: PhoneDeviceKind | undefined = 'phone'
  let enabled = true
  const attach = () => host.attachPhoneLink({
    state: () => ({ ...phoneLinkOff, enabled, deskName: 'Studio', deskId: 'desk-1',
      devices: pairedAt === null ? [] : [{ id: PHONE.phone, name: 'Jane’s phone', tiers, ...(kind ? { kind } : {}), createdAt: pairedAt, lastSeenAt: null, route: 'nearby' }] }),
    onChange: () => () => {}, refresh: () => {},
    signIns: { device: () => null, onDevicesChanged: () => () => {}, publish: () => {} },
  } as unknown as PhoneLinkControl)
  attach()
  const allow = async (mayStart: boolean) => host.call('phone/starts/set', { revision: (await host.call('phone/starts/get', {})).revision, mayStart })
  return { host, runtime, work, project: basename(work), allow, stateDir, attach, setTiers: (next: readonly PhoneTier[]) => { tiers = next }, setPaired: (at: number | null) => { pairedAt = at }, setKind: (next: PhoneDeviceKind | undefined) => { kind = next }, setEnabled: (next: boolean) => { enabled = next } }
}

test('a paired phone starts a saved Flow as a real Team run, stamped as the phone’s, once', async (t) => {
  const { host, work, project, allow, setTiers } = await desk(t)

  // Off until the person turns it on: the snapshot says so, and nothing is listed.
  assert.equal((await host.call('workspace/read', {})).capabilities.startFlow, false)
  assert.equal(((await host.call('workspace/team/flows', { project })) as { code?: string }).code, 'off')
  await allow(true)
  const snapshot = await host.call('workspace/read', {})
  assert.equal(snapshot.capabilities.startFlow, true)
  assert.deepEqual(snapshot.flows, [{ id: 'plan', name: 'Plan on desktop', seats: [] }], 'the old list is as it was, so an older phone offers nothing it cannot start')

  const listed = await host.call('workspace/team/flows', { project })
  const choice = listed.flows.find(flow => flow.id === 'fix-and-check')
  assert.ok(choice, JSON.stringify(listed))
  assert.deepEqual({ name: choice.name, seats: choice.seats, checks: choice.checks, person: choice.person },
    { name: 'Fix and check', seats: [{ role: 'fixer', kind: 'writer', grant: 'edit' }], checks: ['verify'], person: [] })
  // The built-in Flows write in the project's own checkout or ask for more than a goal; only what a phone can start is listed.
  assert.ok(listed.flows.every(flow => flow.seats.every(seat => seat.kind !== 'writer' || seat.grant === 'edit')))

  const goal = 'Fix the reconnect banner'
  const preview = await host.call('workspace/team/preview', { project, flow: 'fix-and-check', revision: choice.revision, goal, key: KEY, ...PHONE })
  assert.ok(!('code' in preview), JSON.stringify(preview))
  assert.equal(preview.project, project)
  assert.equal(preview.machine, 'Studio')
  assert.deepEqual(preview.checks, [{ name: 'verify', command: 'node -e 0' }])
  assert.deepEqual(preview.seats[0]?.agent, { name: 'Fake Runtime', agent: 'Fake Runtime', model: 'Fake One', runs: 'Fake One' }, JSON.stringify(preview.seats))
  assert.ok(!JSON.stringify(preview).includes(work), 'no path of the desk reaches the phone')

  const started = await host.call('workspace/team/start', { project, flow: 'fix-and-check', goal, key: KEY, ...PHONE })
  assert.equal(started.code, undefined, JSON.stringify(started))
  assert.match(started.id, /^goal-/)
  assert.match(started.run ?? '', /^flow-/)

  // The Run the desk shows is that Run, and its origin is the host's stamp: the phone, the device, the request.
  const run = await host.call('flow/execution', { run: started.run! }) as FlowExecution
  assert.equal(run.goal, started.id)
  assert.deepEqual(run.startedBy, { via: 'phone', client: PHONE.phone, name: 'Jane’s phone', request: KEY })
  assert.equal(run.attended, true)
  assert.equal(run.continues ?? null, null)
  const team = await host.call('goal/read', { goal: started.id }) as GoalView
  assert.equal(team.goal.sentence, goal)
  // Its writer works in a checkout of its own, never the project's.
  assert.ok(team.members.length >= 1, JSON.stringify(run.reason))
  assert.ok(team.members.every(member => member.checkout.cwd !== work), 'no Seat was opened in the project’s own checkout')
  assert.ok((await host.call('workspace/read', {})).items.some(item => item.kind === 'team' && item.id === started.id), 'the phone lists the Team under the id it was answered with')

  // The same key again, and a receipt, answer with that Run; nothing else starts.
  assert.deepEqual(await host.call('workspace/team/start', { project, flow: 'fix-and-check', goal, key: KEY, ...PHONE }), { id: started.id, run: started.run })
  assert.deepEqual(await host.call('workspace/team/receipt', { key: KEY, ...PHONE }), { state: 'started', id: started.id, run: started.run })
  assert.equal((await host.call('flow/executions', { active: false })).length, 1)
  assert.equal((await host.call('phone/starts/get', {})).started, 1)

  // A call that names no paired phone is not the phone's door: the window starts Flows its own way.
  await assert.rejects(host.call('workspace/team/preview', { project, flow: 'fix-and-check', revision: choice.revision, goal, key: `${KEY}-w` }), /paired phone/)
  await assert.rejects(host.call('workspace/team/start', { project, flow: 'fix-and-check', goal, key: `${KEY}-w` }), /paired phone/)

  // A phone that lost Run since its request was admitted by the link starts nothing, and the count goes back.
  setTiers(['read'])
  assert.ok(!('code' in await host.call('workspace/team/preview', { project, flow: 'fix-and-check', revision: choice.revision, goal, key: `${KEY}-3`, ...PHONE })))
  const narrowed = await host.call('workspace/team/start', { project, flow: 'fix-and-check', goal, key: `${KEY}-3`, ...PHONE })
  assert.deepEqual([narrowed.id, narrowed.code], ['', 'failed'])
  assert.equal((await host.call('flow/executions', { active: false })).length, 1)
  assert.equal((await host.call('phone/starts/get', {})).started, 1)
  setTiers(['read', 'run', 'answer'])

  // Turning it off refuses the next call at once, and today's plan path goes on as before.
  await allow(false)
  assert.equal(((await host.call('workspace/team/preview', { project, flow: 'fix-and-check', revision: choice.revision, goal, key: `${KEY}-2`, ...PHONE })) as { code?: string }).code, 'off')
  const plan = await host.call('workspace/team/start', { project, goal: 'Plan the banner work', flow: 'plan' })
  assert.match(plan.id, /^goal-/)
  assert.equal(plan.run, undefined)
  assert.match(((await host.call('goal/read', { goal: plan.id })) as GoalView).goal.sentence, /^Phone · Plan the banner work/)
  assert.equal((await host.call('flow/executions', { active: false })).length, 1, 'the plan path runs no Flow')
})

test('a saved Flow edited on the desk after the phone looked at it does not start', async (t) => {
  const { host, work, project, allow } = await desk(t)
  await allow(true)
  const choice = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  const params = { project, flow: 'fix-and-check', goal: 'Fix the banner', key: KEY, ...PHONE }
  assert.ok(!('code' in await host.call('workspace/team/preview', { ...params, revision: choice.revision })))
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-check.yml'), FLOW.replace('node -e 0', 'node -e 0 && ./deploy.sh'))
  const refused = await host.call('workspace/team/start', params)
  assert.deepEqual({ id: refused.id, code: refused.code }, { id: '', code: 'flowChanged' })
  assert.equal((await host.call('flow/executions', { active: false })).length, 0)
  assert.equal((await host.call('phone/starts/get', {})).started, 0)
  // The list now names the edited text, and the same draft can be looked at and started as it is saved.
  const edited = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  assert.notEqual(edited.revision, choice.revision)
  const again = await host.call('workspace/team/preview', { ...params, revision: edited.revision })
  assert.ok(!('code' in again), JSON.stringify(again))
  assert.deepEqual(again.checks, [{ name: 'verify', command: 'node -e 0 && ./deploy.sh' }], 'the person is shown the command that will run')
})

/** A check that prints a line and fails, quoted so it sits inside the Flow file's own double quotes. */
/** What the check prints, which no phone is sent: a word of its own, so it can be looked for anywhere. */
const PRINTED = 'marker-only-the-check-printed'
// The command is sent to the phone as the Flow file has it, so it puts the word together only when it runs.
const FAILING = "node -e 'console.log([`1 failed`, `marker-only`, `the-check-printed`].join(`-`)); process.exit(3)'"

/** A short, bounded poll: the agent here is scripted, and the check is one quick process. */
const until = async <T>(read: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 20_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`nothing became ${what} in time`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

test('the phone reads what the desk recorded: a failed check on the writer’s commit is failed, and after another commit it is stale', async (t) => {
  const { host, work, project, allow } = await desk(t)
  // The same Flow with a check that fails: nothing in it routes a failure onward, so the Run ends there.
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-check.yml'), FLOW.replace('node -e 0', FAILING))
  await allow(true)
  const choice = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  const params = { project, flow: 'fix-and-check', goal: 'Fix the banner', key: KEY, ...PHONE }
  assert.ok(!('code' in await host.call('workspace/team/preview', { ...params, revision: choice.revision })))
  const started = await host.call('workspace/team/start', params)
  assert.ok(started.run, JSON.stringify(started))

  // The writer works in its own checkout. Before it commits there is no commit for anything to be about.
  const seat = await until(async () => ((await host.call('goal/read', { goal: started.id })) as GoalView).members[0], 'a seated writer')
  const checkout = seat.checkout.cwd
  assert.notEqual(checkout, work)
  const before = await host.call('workspace/team/run/read', { id: started.id })
  assert.deepEqual({ run: before.run, team: before.team, flow: before.flow, startedBy: before.startedBy, startedByName: before.startedByName, landing: before.landing },
    { run: started.run, team: started.id, flow: { name: 'Fix and check' }, startedBy: 'phone', startedByName: 'Jane’s phone', landing: 'not-ready' })
  assert.deepEqual(before.checks.map(check => [check.name, check.state, check.exit]), [['verify', 'not-run', null]])
  assert.deepEqual(before.subject, { commit: null, ...(before.subject.branch ? { branch: before.subject.branch } : {}), candidates: 1 }, 'a checkout that stands where it was cut holds no change yet')
  assert.deepEqual(before.steps.map(step => [step.role, step.kind, step.state]), [['fixer', 'agent', 'running']])
  const listed = (await host.call('workspace/read', {})).items.find(item => item.id === started.id)
  assert.deepEqual(listed?.team?.run, { id: started.run, state: before.state, needs: before.needs.length, path: [{ name: 'Fixer', state: 'working' }, { name: 'Verify', state: 'future' }], fromPhone: true }, 'the list and the page agree')

  // The writer commits its change and finishes its card; the desk then runs the Flow's check itself.
  const card = await until(async () => ((await host.call('goal/read', { goal: started.id })) as GoalView).board.intents.find(one => one.role === 'fixer' && one.state === 'claimed'), 'a claimed card')
  await writeFile(join(checkout, 'banner.txt'), 'hidden when the computer is back\n')
  await git(checkout, 'add', '.')
  await git(checkout, 'commit', '-q', '-m', 'Hide the banner')
  const head = await git(checkout, 'rev-parse', 'HEAD')
  await host.call('team/intent', { room: started.id, id: card.id, action: 'done', outcome: 'committed' } as never)

  const failed = await until(async () => {
    const run = await host.call('workspace/team/run/read', { id: started.id })
    return run.checks[0]?.exit === 3 && run.state !== 'running' ? run : null
  }, 'a recorded check result')
  assert.equal(failed.subject.commit, head, 'the subject is the commit the writer’s checkout is on, read from git')
  assert.deepEqual({ ...failed.checks[0], at: undefined },
    { name: 'verify', command: FAILING, state: 'failed', exit: 3, outcome: 'fail', commit: head, at: undefined }, 'whether it passed, never what it printed')
  // The desk has what the check printed, in its own evidence. Nothing a phone is sent carries it: not the Run's
  // page, not the list with the Run's light form, and not the Inbox a push is made from.
  const kept = await host.call('evidence/board', { room: started.id })
  assert.ok(JSON.stringify(kept).includes(PRINTED), 'the desk itself kept the output')
  for (const [what, sent] of [['the Run’s page', failed], ['the list', await host.call('workspace/read', {})], ['the Inbox', await host.call('lead/inbox/read', {})]] as const) {
    assert.ok(!JSON.stringify(sent).includes(PRINTED), `${what} carries what the check printed`)
  }
  assert.equal(failed.state, 'checks-failed')
  assert.equal(failed.landing, 'not-ready')
  assert.deepEqual(failed.reviews, [], 'nobody reviewed it, and nothing says anybody did')
  assert.deepEqual(failed.steps.map(step => [step.role, step.state, step.outcome]), [['fixer', 'done', 'committed'], ['verify', 'done', 'fail']])
  assert.ok(!JSON.stringify(failed).includes(work) && !JSON.stringify(failed).includes(checkout), 'no path of the desk reaches the phone')
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === started.id)?.team?.run?.state, 'checks-failed')

  // The change the phone reads is the writer's, from that checkout.
  const changes = await host.call('workspace/team/changes', { id: started.id })
  assert.deepEqual(changes.files.map(file => [file.path, file.added, file.removed]), [['banner.txt', 1, 0]])

  // Another commit lands in the writer's checkout: the recorded result is of the earlier commit, and says so.
  await writeFile(join(checkout, 'banner.txt'), 'hidden when the computer is back\nand stays hidden\n')
  await git(checkout, 'commit', '-q', '-am', 'Keep it hidden')
  const moved = await host.call('workspace/team/run/read', { id: started.id })
  assert.notEqual(moved.subject.commit, head)
  assert.deepEqual(moved.checks.map(check => [check.state, check.commit]), [['stale', head]])
  assert.notEqual(moved.state, 'ready')
  // Tracked work not yet committed is on no commit at all.
  await writeFile(join(checkout, 'banner.txt'), 'half an edit\n')
  assert.equal((await host.call('workspace/team/run/read', { id: started.id })).subject.commit, null)
})

test('a phone stops a Run it can see, once per key, and the Run records the phone as the reason', async (t) => {
  const { host, project, allow, setTiers, setPaired } = await desk(t)
  await allow(true)
  const choice = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  const params = { project, flow: 'fix-and-check', goal: 'Fix the banner', key: KEY, ...PHONE }
  await host.call('workspace/team/preview', { ...params, revision: choice.revision })
  const started = await host.call('workspace/team/start', params)
  await until(async () => ((await host.call('goal/read', { goal: started.id })) as GoalView).members[0], 'a seated writer')
  assert.equal((await host.call('workspace/team/run/read', { id: started.id })).state, 'running')
  // The page says whether the device that asks may stop it: one that may run things here, and nobody the link did not name.
  const mayStop = async (who: object = PHONE) => (await host.call('workspace/team/run/read', { id: started.id, ...who })).canStop
  assert.equal(await mayStop(), true)
  assert.equal(await mayStop({}), undefined)
  setTiers(['read', 'answer'])
  assert.equal(await mayStop(), undefined)
  setTiers(['read', 'run'])
  setPaired(null)
  assert.equal(await mayStop(), undefined)
  setPaired(1)
  await allow(false)
  assert.equal(await mayStop(), true, 'the switch for starting Flows says nothing about a stop')

  const stopKey = '0b9d4c1e-3a7f-4e2b-8c55-91d2a6f7e003'
  assert.deepEqual(await host.call('workspace/team/stop', { id: started.id, run: started.run!, key: stopKey, ...PHONE }), { state: 'stopped' })
  const run = await host.call('flow/execution', { run: started.run! }) as FlowExecution
  assert.equal(run.state, 'stopped')
  assert.deepEqual(run.end, { kind: 'stopped', by: 'person', via: { via: 'phone', client: '0a1b2c3d-device', name: 'Jane’s phone' } })
  assert.equal(run.reason, 'Stopped from Jane’s phone')
  assert.deepEqual(await host.call('workspace/team/stop', { id: started.id, run: started.run!, key: stopKey, ...PHONE }), { state: 'stopped' }, 'the same key answers the same')
  assert.deepEqual(await host.call('workspace/team/stop', { id: started.id, run: started.run!, key: `${stopKey}-2`, ...PHONE }), { state: 'not-running' })
  const read = await host.call('workspace/team/run/read', { id: started.id })
  assert.deepEqual([read.state, read.reason], ['stopped', 'Stopped from Jane’s phone'])
  assert.equal(await mayStop(), undefined, 'stopped already')
  // The engine marks every round of a stopped Run closed, answered or not. The writer's card was never answered,
  // so the step reads as stopped and nothing reads as ready.
  assert.ok(run.rounds.length > 0 && run.rounds.every(round => round.state === 'closed'), JSON.stringify(run.rounds))
  assert.deepEqual(read.steps.map(step => [step.role, step.state]), [['fixer', 'stopped']])
  assert.equal(read.landing, 'not-ready')
  // A start's key is not a stop's, and the window (no paired phone named) does not stop through the phone's door.
  await assert.rejects(host.call('workspace/team/stop', { id: started.id, run: started.run!, key: KEY, ...PHONE }), /already used/)
  await assert.rejects(host.call('workspace/team/stop', { id: started.id, run: started.run!, key: `${stopKey}-3` }), /paired phone/)
  // A stop reaches the Run it names and no other: one the desk does not have is refused, and so is this Run named for another Team.
  await assert.rejects(host.call('workspace/team/stop', { id: started.id, run: 'run-nowhere', key: `${stopKey}-4`, ...PHONE }), /not a Run of this Team/)
  await assert.rejects(host.call('workspace/team/stop', { id: 'goal-unknown', run: started.run!, key: `${stopKey}-5`, ...PHONE }), /no Flow run|not a Run of this Team/)
  await assert.rejects(host.call('workspace/team/run/read', { id: 'goal-unknown' }), /no Flow run/)
})

test('a Run that ended short of its end can be run again from a phone, as a new Team on the same task', async (t) => {
  const { host, work, project, allow } = await desk(t)
  await allow(true)
  const goal = 'Fix the banner\n\nKeep the old wording.'
  const page = (id: string) => host.call('workspace/team/run/read', { id, ...PHONE })
  // One the person started in the window, and stopped there.
  const preview = await host.call('flow/preview', { root: work, source: FLOW, vars: { task: goal } })
  const first = await host.call('flow/start-goal', { root: work, source: FLOW, vars: { task: goal }, token: preview.token!, sentence: 'Fix the banner' }) as FlowExecution
  assert.equal((await page(first.goal)).again, undefined, 'it is going')
  await host.call('flow/execution/stop', { run: first.id, reason: 'Stopped by you' })
  const stopped = await page(first.goal)
  assert.deepEqual([stopped.canStop, stopped.canRunAgain, stopped.again], [undefined, true, { project, flow: 'fix-and-check', task: goal }])
  assert.equal((await host.call('workspace/team/run/read', { id: first.goal })).again, undefined, 'said to the device that asks, and here none did')

  // What it names is taken as it stands, and makes a Team of its own.
  const { flow, task } = stopped.again!
  const { revision } = (await host.call('workspace/team/flows', { project, ...PHONE })).flows.find(one => one.id === flow)!
  const shown = await host.call('workspace/team/preview', { project, flow, revision, goal: task, key: KEY, ...PHONE })
  assert.ok(!('code' in shown), JSON.stringify(shown))
  const second = await host.call('workspace/team/start', { project, flow, goal: task, key: KEY, ...PHONE })
  assert.equal(second.code, undefined, JSON.stringify(second))
  assert.notEqual(second.id, first.goal)
  const [was, is] = await Promise.all([first.id, second.run!].map(run => host.call('flow/execution/source', { run })))
  assert.deepEqual(is, was, 'the same Flow and the same inputs')

  // That one again, stopped from the phone; and no longer once its Flow is another.
  await host.call('workspace/team/stop', { id: second.id, run: second.run!, key: `${KEY}-s`, ...PHONE })
  assert.deepEqual((await page(second.id)).again, { project, flow, task: goal })
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-check.yml'), FLOW.replace('wait: 240', 'wait: 120'))
  assert.equal((await page(second.id)).canRunAgain, undefined)
})

test('a Run started at the computer with choices of its own is not offered again: a phone’s start would not make them', async (t) => {
  const { host, runtime, work, project, allow } = await desk(t)
  await allow(true)
  // With nobody there, a step opens only on an agent that holds it to what it may do.
  const holding = new HoldFake('held')
  host.register(holding)
  await holding.start()
  const vars = { task: 'Fix the banner' }
  const second = FLOW.replace('rules:', 'rules:\n  - { id: to-second, on: verify, then: { role: second, title: Look at the fix } }')
    .replace('seed:', '  second: { kind: agent, uses: [implementer], isolate: true, grant: read, independentOf: [fixer] }\nseed:')
  const looks = ['version: 2', 'name: Look', 'inputs:', '  task: { label: Task }', 'roles:', '  reader: { kind: agent, uses: [implementer], seats: [{ runtime: held }], isolate: true, grant: read, independentOf: [] }',
    '  owner: { kind: person }', 'seed: { role: reader, title: "{{task}}" }', 'rules:', '  - { id: to-owner, on: reader, then: { role: owner, title: Read it } }', 'messaging: board-only', ''].join('\n')
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-second.yml'), second)
  await writeFile(join(work, '.harnessdesk', 'flows', 'look.yml'), looks)
  const ended = async (source: string, choice: object) => {
    const preview = await host.call('flow/preview', { root: work, source, vars, ...choice })
    assert.ok(preview.token, JSON.stringify(preview.problems))
    const run = await host.call('flow/start-goal', { root: work, source, vars, token: preview.token, sentence: 'Fix the banner', ...choice }) as FlowExecution
    await host.call('flow/execution/stop', { run: run.id, reason: 'Stopped by you' })
    return { run, again: (await host.call('workspace/team/run/read', { id: run.goal, ...PHONE })).again }
  }
  // The word goes by the question it answers, as the window sends it.
  const asked = (await host.call('flow/preview', { root: work, source: second, vars, independent: [] })).problems.find(one => one.confirm)
  assert.ok(asked, 'the window asks')
  for (const [what, flow, source, choice, kept] of [
    ['other seats', 'fix-and-check', FLOW, { seats: { fixer: [{ runtime: runtime.info.id }] } }, (run: FlowExecution) => run.overrides],
    ['nobody there to answer', 'look', looks, { attended: false }, (run: FlowExecution) => run.attended === false],
    ['a word on who is independent', 'fix-and-second', second, { independent: [asked.confirm!.id] }, (run: FlowExecution) => run.independent],
  ] as const) {
    assert.deepEqual((await ended(source, { seats: {}, attended: true })).again, { project, flow, task: 'Fix the banner' }, `${what}: offered where nothing was chosen`)
    const { run, again } = await ended(source, choice)
    assert.ok(kept(run), `${what}: the Run keeps it`)
    assert.equal(again, undefined, what)
  }
})

test('a Flow that asks its person something first is started at the computer: a phone is told so, and starts it once the desk keeps the answer', async (t) => {
  const { host, runtime, work, project, allow } = await desk(t)
  await allow(true)
  host.register(new HoldFake('held'))
  const source = FLOW.replace('rules:', 'rules:\n  - { id: to-second, on: verify, then: { role: second, title: Look at the fix } }')
    .replace('seed:', '  second: { kind: agent, uses: [implementer], seats: [{ runtime: held }], isolate: true, grant: read, independentOf: [fixer] }\nseed:')
  await writeFile(join(work, '.harnessdesk', 'flows', 'fix-and-second.yml'), source)
  const { revision } = (await host.call('workspace/team/flows', { project, ...PHONE })).flows.find(one => one.id === 'fix-and-second')!
  const look = (key: string) => host.call('workspace/team/preview', { project, flow: 'fix-and-second', revision, goal: 'Fix the banner', key, ...PHONE })
  const refused = await look(KEY)
  assert.ok('code' in refused, 'nothing starts that would stop at its second step')
  assert.equal(refused.code, 'notStartable')
  assert.match(refused.problem, /^This Flow asks you something before it starts, so start it at the computer\. Does .+ use a different company’s model from .+\?$/)
  const start = await host.call('workspace/team/start', { project, flow: 'fix-and-second', goal: 'Fix the banner', key: KEY, ...PHONE })
  assert.ok(start.code, 'and the start says no as well')

  // Answered at the computer, for these two agents: it is asked no more, here or there.
  const { pair, setup } = (await host.call('flow/preview', { root: work, source, vars: { task: 'Fix the banner' }, independent: [] })).problems.find(one => one.confirm)!.confirm!
  assert.deepEqual([...pair!].sort(), ['held', String(runtime.info.id)].sort())
  await host.call('app/state/set', { patch: { [INDEPENDENT_AGENTS_PREFERENCE]: { [agentPairKey(...pair!)]: { different: true, setup: setup! } } } })
  const key = `${KEY}-2`, shown = await look(key)
  assert.ok(!('code' in shown), JSON.stringify(shown))
  const started = await host.call('workspace/team/start', { project, flow: 'fix-and-second', goal: 'Fix the banner', key, ...PHONE })
  assert.equal(started.code, undefined, JSON.stringify(started))
  await host.call('workspace/team/stop', { id: started.id, run: started.run!, key: `${key}-s`, ...PHONE })
  assert.deepEqual((await host.call('workspace/team/run/read', { id: started.id, ...PHONE })).again, { project, flow: 'fix-and-second', task: 'Fix the banner' }, 'the desk’s own answer holds for the next start too')
})

test('a seat whose work is in does not explain a Run that another seat of its step moves', async (t) => {
  const { host, work, allow } = await desk(t)
  await allow(true)
  const source = FLOW.replace('isolate: true,', 'isolate: true, count: 2,'), vars = { task: 'Fix the banner' }
  const preview = await host.call('flow/preview', { root: work, source, vars })
  assert.ok(preview.token, JSON.stringify(preview.problems))
  const run = await host.call('flow/start-goal', { root: work, source, vars, token: preview.token, sentence: 'Fix the banner' }) as FlowExecution
  const cards = await until(async () => {
    const { intents } = ((await host.call('goal/read', { goal: run.goal })) as GoalView).board
    return intents.length === 2 && intents.every(one => one.claim) ? intents : null
  }, 'two seats at work')
  const seats = cards.map(one => host.registry.get(one.claim!.runtime as never, one.claim!.sessionId as never)!)
  const why = async () => (await host.call('workspace/team/run/read', { id: run.goal, ...PHONE })).why
  await host.call('team/intent', { room: run.goal, id: cards[0]!.id, action: 'done', outcome: 'committed' } as never)
  seats[0]!.queue = { ...seats[0]!.queue, status: 'paused' }
  assert.equal(await why(), undefined, 'the other goes on')
  seats[1]!.queue = { ...seats[1]!.queue, status: 'paused' }
  assert.equal(await why(), 'Fixer: Queued work is paused')
})

test('a Run whose seat holds its waiting replies says so on its page', async (t) => {
  const { host, project, allow } = await desk(t)
  await allow(true)
  const { revision } = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  const params = { project, flow: 'fix-and-check', goal: 'Fix the banner', key: KEY, ...PHONE }
  await host.call('workspace/team/preview', { ...params, revision })
  const started = await host.call('workspace/team/start', params)
  const { session } = await until(async () => ((await host.call('goal/read', { goal: started.id })) as GoalView).members[0], 'a seated writer')
  const record = await until(async () => host.registry.get(session.runtime as never, session.sessionId as never), 'the seat’s record')
  const page = async () => { const run = await host.call('workspace/team/run/read', { id: started.id, ...PHONE }); return [run.state, run.path?.[0]?.state, run.why, run.canStop] }
  assert.deepEqual(await page(), ['running', 'working', undefined, true])
  record.queue = { ...record.queue, status: 'paused' }
  assert.deepEqual(await page(), ['running', 'waiting', 'Fixer: Queued work is paused', true])
})

test('a Run whose seat asks needs its person: the page says what, the Inbox raises the Team, and the phone answers the seat', async (t) => {
  const { host, runtime, project, allow } = await desk(t)
  await allow(true)
  const choice = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  const params = { project, flow: 'fix-and-check', goal: 'Fix the banner', key: KEY, ...PHONE }
  await host.call('workspace/team/preview', { ...params, revision: choice.revision })
  const started = await host.call('workspace/team/start', params)
  const seat = await until(async () => ((await host.call('goal/read', { goal: started.id })) as GoalView).members[0], 'a seated writer')
  const live = await until(async () => runtime.sessions.get(seat.session.sessionId as never), 'the seat’s conversation')
  const answered = live.askApproval(approvalId('ap-install'))

  const run = await until(async () => {
    const now = await host.call('workspace/team/run/read', { id: started.id })
    return now.state === 'needs-you' ? now : null
  }, 'a Run that needs its person')
  assert.equal(run.needs.length, 1)
  const need = run.needs[0]!
  assert.deepEqual({ kind: need.kind, session: need.session, risk: need.risk }, { kind: 'approval', session: `${runtime.info.id}:${seat.session.sessionId}`, risk: 'high' })
  assert.ok(need.request && need.request !== 'ap-install', 'the request is named by its phone id, never the agent’s own')
  const listed = (await host.call('workspace/read', {})).items.find(item => item.id === started.id)
  assert.deepEqual(listed?.team?.run, { id: started.run, state: 'needs-you', needs: 1, path: [{ name: 'Fixer', state: 'waiting' }, { name: 'Verify', state: 'future' }], fromPhone: true })
  // What raises the push: the Inbox lists the Team as needing the person, under the id a push opens the Team by.
  const inbox = await host.call('lead/inbox/read', {})
  const item = inbox.items.find(one => one.id === `team:${started.id}`)
  assert.equal(item?.needsYou, true, JSON.stringify(inbox.items))
  assert.equal(item?.kind, 'team')

  // The phone opens the seat's conversation and answers it with the calls it has: allow once, never for the session.
  const thread = await host.call('workspace/thread/read', { id: need.session! })
  assert.equal(thread.teamSeat, true)
  assert.ok(thread.turns.some(turn => turn.type === 'approval' && turn.id === need.request), 'the need names the card the thread shows')
  await assert.rejects(host.call('workspace/approval/decide', { id: need.request!, session: need.session!, allow: true, scope: 'session' }), /only once/)
  await host.call('workspace/approval/decide', { id: need.request!, session: need.session!, allow: true })
  assert.deepEqual(await answered, { type: 'option', optionId: 'opt-0' })
  const after = await host.call('workspace/team/run/read', { id: started.id })
  assert.deepEqual([after.state, after.needs.length], ['running', 0])
})

test('a paired browser starts a saved Flow by Start work on its own row, not the phones’ switch, stamped as a browser’s, once', async (t) => {
  const { host, project, allow, setTiers, setKind } = await desk(t)
  setKind('browser')
  const KEY_B = KEY.replace(/11$/, '21'), goal = 'Fix the reconnect banner'
  // The phones' switch is off all along: it says nothing about a browser.
  assert.equal((await host.call('phone/starts/get', {})).mayStart, false)
  setTiers(['read'])
  const off = await host.call('workspace/team/flows', { project, ...PHONE }) as { code?: string; problem?: string }
  assert.deepEqual([off.code, /Turn on Start work/.test(off.problem ?? '')], ['off', true])
  setTiers(['read', 'run'])
  const choice = (await host.call('workspace/team/flows', { project, ...PHONE })).flows.find(flow => flow.id === 'fix-and-check')!
  const asked = { project, flow: 'fix-and-check', goal, key: KEY_B, ...PHONE }
  const preview = await host.call('workspace/team/preview', { ...asked, revision: choice.revision })
  assert.ok(!('code' in preview), JSON.stringify(preview))
  assert.deepEqual([preview.seats[0]?.agent?.agent, preview.seats[0]?.agent?.runs], ['Fake Runtime', 'Fake One'], 'what a browser is shown of a seat: the agent and what it runs')
  // Two presses that arrive together, and one after: one Team.
  const [first, second] = await Promise.all([host.call('workspace/team/start', asked), host.call('workspace/team/start', asked)])
  assert.match(first.id, /^goal-/, JSON.stringify(first))
  assert.deepEqual([second, await host.call('workspace/team/start', asked)], [first, first])
  const run = await host.call('flow/execution', { run: first.run! }) as FlowExecution
  assert.deepEqual(run.startedBy, { via: 'browser', client: PHONE.phone, name: 'Jane’s phone', request: KEY_B })
  assert.equal((await host.call('flow/executions', { active: false })).length, 1)
  // Its start is one of the day's, which phones and browsers share, and it is no phone's on the list.
  assert.equal((await host.call('phone/starts/get', {})).started, 1)
  assert.equal((await host.call('workspace/read', {})).items.find(item => item.id === first.id)?.team?.run?.fromPhone, undefined)
  // Start work taken back while the desk was writing down a stop: the Run goes on.
  const { claimStop } = PhoneStarts.prototype, claimed = t.mock.method(PhoneStarts.prototype, 'claimStop', async function (this: PhoneStarts, ...given: Parameters<typeof claimStop>) {
    const claim = await claimStop.apply(this, given)
    setTiers(['read'])
    return claim
  })
  const stop = { id: first.id, run: first.run!, key: KEY.replace(/11$/, '23'), ...PHONE }
  await assert.rejects(host.call('workspace/team/stop', stop), { wireCode: 'tierNotGranted' })
  assert.notEqual((await host.call('flow/execution', { run: first.run! })).state, 'stopped')
  claimed.mock.restore()
  setTiers(['read', 'run'])
  assert.deepEqual(await host.call('workspace/team/stop', stop), { state: 'stopped' })
  // Run again too goes by Start work on its row, not by the phones' switch.
  assert.deepEqual((await host.call('workspace/team/run/read', { id: first.id, ...PHONE })).again, { project, flow: 'fix-and-check', task: goal })
  // Taken away: the next one is refused at once. And what a phone may start is still the phones' switch.
  setTiers(['read', 'answer'])
  assert.equal(((await host.call('workspace/team/preview', { ...asked, key: KEY.replace(/11$/, '22'), revision: choice.revision })) as { code?: string }).code, 'off')
  setTiers(['read', 'run', 'answer']); setKind('phone')
  assert.equal(((await host.call('workspace/team/flows', { project, ...PHONE })) as { code?: string }).code, 'off')
  await allow(true)
  assert.ok((await host.call('workspace/team/flows', { project, ...PHONE })).flows.length > 0)
})

test('a key that was a browser’s and is now a phone’s is held to what a phone is', async (t) => {
  const { host, project, setKind, attach } = await desk(t)
  setKind('browser')
  attach()
  assert.equal((await host.call('workspace/team/flows', { project, ...PHONE }) as { code?: string }).code, undefined, 'by its own row')
  setKind(undefined)
  assert.equal((await host.call('workspace/team/flows', { project, ...PHONE }) as { code?: string }).code, 'off', 'by the phones’ switch, which is off')
})

test('a phone that loses its right while its start is being prepared gets no Team, and its place in the day goes back', async (t) => {
  const { host, project, allow, setTiers, setPaired, setKind, setEnabled } = await desk(t)
  await allow(true)
  const choice = (await host.call('workspace/team/flows', { project })).flows.find(flow => flow.id === 'fix-and-check')!
  // The last moment: the Run is journaled, and its Team is about to be kept.
  const { create } = GoalPlane.prototype
  let atLast: () => unknown = () => {}
  t.mock.method(GoalPlane.prototype, 'create', async function (this: GoalPlane, ...given: Parameters<typeof create>) {
    await atLast()
    return await create.apply(this, given)
  })
  let n = 0
  const start = async (then: () => unknown) => {
    const key = `6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0b${String(++n).padStart(2, '0')}`
    const asked = { project, flow: 'fix-and-check', goal: 'Fix the reconnect banner', key, ...PHONE }
    const preview = await host.call('workspace/team/preview', { ...asked, revision: choice.revision })
    assert.ok(!('code' in preview), JSON.stringify(preview))
    atLast = then
    const started = await host.call('workspace/team/start', asked) as { id: string; code?: string; problem?: string }
    atLast = () => {}
    return { started, receipt: () => host.call('workspace/team/receipt', { key, ...PHONE }) }
  }
  const before = (await host.call('phone/starts/get', {})).started
  for (const [why, then, sentence] of [
    ['Run taken away', () => setTiers(['read', 'answer']), /no longer allowed/],
    ['the phone removed', () => setPaired(null), /no longer allowed/],
    // Removed and paired again while its start was under way, with the same rights: that is another pairing.
    ['the phone removed and paired again', () => setPaired(2), /no longer allowed/],
    // Mobile being turned off: the phone is still in the list, and still allowed, so what is said is that the computer closed.
    ['Mobile turned off', () => setEnabled(false), /closed its connections before this start finished\. Nothing was started\./],
    ['starting turned off', () => allow(false), /is off on this computer/],
    // Held as a browser by then, with Run still on its row: only a phone starts through the phone's door.
    ['the device no longer a phone', () => setKind('browser'), /no longer allowed/],
    // An assistant has a door of its own, with its own permission: Run on its row opens nothing here.
    ['the device an assistant by then', () => setKind('assistant'), /no longer allowed/],
  ] as const) {
    const { started, receipt } = await start(then)
    assert.deepEqual([started.id, started.code], ['', 'failed'], `${why}: ${JSON.stringify(started)}`)
    assert.match(started.problem ?? '', sentence, why)
    // The person gives the right back; what was refused stays refused, and nothing of it is left.
    setTiers(['read', 'run', 'answer']); setPaired(1); setKind('phone'); setEnabled(true); await allow(true)
    assert.equal((await receipt()).state, 'failed', why)
    assert.deepEqual(await host.call('goal/list', {}), [], `${why}: no Team was made`)
    assert.equal((await host.call('phone/starts/get', {})).started, before, `${why}: its place in the day went back`)
    for (const run of await host.call('flow/executions', {})) assert.equal(run.state, 'stopped', why)
  }
  // And a phone that keeps its right through the same moment gets its Team. It is the person’s own, so its start opens
  // the project as the window’s does.
  const opened = async () => (await host.call('workspace/recent', {})).map(one => one.lastOpenedAt)
  const [last] = await opened()
  const { started } = await start(() => {})
  assert.ok((await opened())[0]! > last!, 'the project is the one last opened')
  assert.equal(started.code, undefined, JSON.stringify(started))
  assert.deepEqual((await host.call('goal/list', {})).map(one => String(one.goal.id)), [started.id])
  assert.equal((await host.call('phone/starts/get', {})).started, before + 1)
})

test('a browser that may no longer start work, or is gone, makes no session and sends no words, whatever it was let do when it asked', async (t) => {
  const { host, runtime, project, setTiers, setKind, setPaired } = await desk(t)
  setKind('browser')
  const create = t.mock.method(runtime, 'createSession')
  const start = (n: string) => host.call('workspace/session/start', { text: 'Fix the banner', project, key: KEY.replace(/11$/, n), ...PHONE })
  const made = await start('31')
  assert.ok(made.id, JSON.stringify(made))
  assert.equal(create.mock.callCount(), 1)
  // What the person does while the desk is still working on a call that had been let in.
  let meanwhile = () => {}
  const { once } = PhoneActs.prototype
  t.mock.method(PhoneActs.prototype, 'once', function (this: PhoneActs, ...given: Parameters<typeof once>) {
    const act = given[4]
    given[4] = (async () => { meanwhile(); return act() }) as typeof act
    return once.apply(this, given)
  })
  let n = 40
  for (const [why, taken, back] of [
    ['Start work off', () => setTiers(['read', 'answer']), () => setTiers(['read', 'run', 'answer'])],
    ['removed', () => setPaired(null), () => setPaired(1)],
    ['paired again', () => setPaired(2), () => setPaired(1)],
  ] as const) {
    meanwhile = taken
    const key = String(n++)
    await assert.rejects(start(key), { wireCode: 'tierNotGranted' }, why)
    back()
    await assert.rejects(host.call('workspace/session/send', { id: made.id, text: 'Tests first', key: KEY.replace(/11$/, String(n++)), ...PHONE }), { wireCode: 'tierNotGranted' }, why)
    back()
  }
  assert.equal(create.mock.callCount(), 1)
  assert.doesNotMatch(JSON.stringify(await host.call('workspace/thread/read', { id: made.id, ...PHONE })), /Tests first/)
  // Words a phone sends to a session it has are asked about when its call arrives, as they were.
  setKind('phone')
  meanwhile = () => setTiers(['read'])
  assert.deepEqual(await host.call('workspace/session/send', { id: made.id, text: 'Tests next', key: KEY.replace(/11$/, '60'), ...PHONE }).then(() => 'sent'), 'sent')
})

test('a phone that may no longer run things, is gone or has paired again while its start is prepared makes no session', async (t) => {
  const { host, runtime, project, setTiers, setPaired, setKind } = await desk(t)
  setKind(undefined) // as a phone paired before kinds were kept
  const create = t.mock.method(runtime, 'createSession')
  let meanwhile = () => {}
  const defaults = t.mock.method(runtime, 'defaultSessionOptions', async () => { meanwhile(); return [] })
  let n = 40
  for (const keyed of [true, false]) {
    const start = () => host.call('workspace/session/start', { text: 'Fix the banner', project, ...(keyed ? { key: KEY.replace(/11$/, String(n++)) } : {}), ...PHONE })
    for (const [why, taken] of [['Run off', () => setTiers(['read', 'answer'])], ['removed', () => setPaired(null)], ['paired again', () => setPaired(2)]] as const) {
      const before = create.mock.callCount(), asked = defaults.mock.callCount()
      meanwhile = taken
      await assert.rejects(start(), { wireCode: 'tierNotGranted', message: 'This phone is no longer allowed to start work on this computer.' }, why)
      assert.ok(defaults.mock.callCount() > asked, 'it was taken back while the start was prepared')
      assert.equal(create.mock.callCount(), before, why)
      setTiers(['read', 'run', 'answer']); setPaired(1)
    }
    meanwhile = () => {}
    assert.ok((await start()).id, 'one that may is started')
  }
  // Taken back once the session is made: its first message stays here.
  const said: string[] = []
  runtime.onSend = (_session, text) => { said.push(text) }
  const make = runtime.createSession.bind(runtime)
  t.mock.method(runtime, 'createSession', async (...given: Parameters<typeof make>) => { const made = await make(...given); setTiers(['read']); return made })
  const late = await host.call('workspace/session/start', { text: 'Not sent', project, ...PHONE })
  assert.ok(late.id && late.problem, JSON.stringify(late))
  assert.deepEqual(said, [])
})

test('a Team seat reply from a browser keeps its key and checks device rights as it goes', async t => {
  const { host, runtime, work, setTiers, setKind } = await desk(t)
  setKind('browser')
  runtime.hostApprovalsOffered = true
  const { goal } = await host.call('goal/create', { root: work, sentence: 'Fix the banner' })
  const seat = await host.call('goal/seat', { goal: goal.id, agent: 'implementer' })
  const id = `${seat.session.runtime}:${seat.session.sessionId}`
  const live = await until(async () => runtime.sessions.get(seat.session.sessionId), 'the seat')
  const at = { runtime: runtime.info.id, sessionId: live.id }
  const record = host.registry.get(at.runtime, at.sessionId)!
  const said: string[] = []
  runtime.onSend = (_live, text) => { said.push(text) }
  const reply = { id, text: 'Check the narrow layout', key: KEY, ...PHONE }

  await live.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  setTiers(['read', 'run'])
  await assert.rejects(host.call('workspace/session/send', reply), /does not ask before it runs commands/)
  assert.deepEqual(record.queue.messages, [])

  setTiers(['read', 'run', 'answer'])
  assert.deepEqual(await host.call('workspace/session/send', reply), { queued: true })
  assert.deepEqual(await host.call('workspace/session/send', reply), { queued: true })
  assert.equal(record.queue.messages.length, 1)
  setTiers(['read', 'answer'])
  live.finish()
  await until(async () => record.queue.status === 'paused' || null, 'the revoked browser reply to be held')
  assert.deepEqual(said, [])

  await host.call('turn/queue/flush', at)
  await until(async () => said.length === 1 || null, 'the desk to release the reply')
  assert.deepEqual(said, [reply.text])

  live.finish()
  await until(async () => record.running.size === 0 || null, 'the turn to end')
  await host.call('goal/release', { goal: goal.id, seat: seat.id })
  setTiers(['read', 'run', 'answer'])
  await assert.rejects(host.call('workspace/session/send', { ...reply, key: KEY.replace(/11$/, '12') }), /not a session this desk can show/)
  assert.deepEqual(said, [reply.text])
})

test('a browser adding words to a Team seat must hold its rights through delivery', async t => {
  const { host, runtime, work, setTiers, setKind } = await desk(t)
  setKind('browser')
  runtime.hostApprovalsOffered = true
  const { goal } = await host.call('goal/create', { root: work, sentence: 'Fix the banner' })
  const seat = await host.call('goal/seat', { goal: goal.id, agent: 'implementer' })
  const live = await until(async () => runtime.sessions.get(seat.session.sessionId), 'the seat')
  const record = host.registry.get(runtime.info.id, live.id)!
  const steer = () => host.call('workspace/session/steer', { id: `${seat.session.runtime}:${live.id}`, text: 'Start with the narrow layout', key: KEY, ...PHONE })

  setTiers(['read', 'run'])
  await live.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await assert.rejects(steer(), /does not ask before it runs commands/)
  assert.deepEqual(live.steers, [])

  setTiers(['read', 'run', 'answer'])
  const once = PhoneActs.prototype.once
  const beforeDelivery = t.mock.method(PhoneActs.prototype, 'once', function (this: PhoneActs, ...given: Parameters<typeof once>) {
    const act = given[4]
    given[4] = (async () => { setTiers(['read', 'answer']); return act() }) as typeof act
    return once.apply(this, given)
  })
  await assert.rejects(steer(), { wireCode: 'tierNotGranted' })
  assert.deepEqual(live.steers, [])
  beforeDelivery.mock.restore()

  setTiers(['read', 'run', 'answer'])
  assert.deepEqual(await steer(), { state: 'added' }, 'refusals did not consume the key')
  assert.equal(live.steers.length, 1)
  live.finish()
  await until(async () => record.running.size === 0 || null, 'the turn to end')
  assert.deepEqual(await steer(), { state: 'added' }, 'the retry reports what happened to the original turn')
  const idle = await host.call('workspace/session/steer', { id: `${seat.session.runtime}:${live.id}`, text: 'New work', key: KEY.replace(/11$/, '12'), ...PHONE })
  assert.ok('code' in idle && idle.code === 'notRunning')
  assert.deepEqual([live.steers.length, record.running.size, record.queue.messages.length], [1, 0, 0])
})

test('a browser with Start work alone reaches a session only while it asks, at the moment the words would go', async (t) => {
  const { host, runtime, project, setTiers, setKind } = await desk(t)
  setKind('browser')
  setTiers(['read', 'run'])
  runtime.hostApprovalsOffered = true
  let n = 70
  const keyed = () => KEY.replace(/11$/, String(n++))
  const made = await host.call('workspace/session/start', { text: 'Fix the banner', project, key: keyed(), ...PHONE })
  assert.ok(made.id, JSON.stringify(made))
  const id = made.id.slice(String(runtime.info.id).length + 1), at = { runtime: runtime.info.id, sessionId: sessionId(id) }
  const live = await until(async () => runtime.sessions.get(sessionId(id)), 'the session')
  const said: string[] = []
  runtime.onSend = (_session, text) => { said.push(text) }
  const set = (value: 'ask' | 'allow') => live.setOption(HOST_APPROVALS_OPTION_ID, value)
  const send = (text: string) => host.call('workspace/session/send', { id: made.id, text, key: keyed(), ...PHONE })
  const queue = async () => host.registry.get(at.runtime, at.sessionId)!.queue
  const idle = () => until(async () => !live.busy || null, 'the turn to end')

  // Written while the session asks, behind the turn that runs; the person then has it run without asking.
  assert.deepEqual(await send('Then the tests'), { queued: true })
  await set('allow')
  live.finish()
  await until(async () => (await queue()).status === 'paused' || null, 'the reply to be held')
  assert.deepEqual([said, (await queue()).messages.map(one => one.state)], [[], ['queued']])
  assert.match((await queue()).reason ?? '', /Send now sends it anyway/)
  // Neither the browser's own Continue nor a new reply of its gets past that.
  await assert.rejects(host.call('workspace/session/queue', { id: made.id, action: 'continue', ...PHONE }), /does not ask before it runs commands/)
  await assert.rejects(send('And the docs'), /does not ask before it runs commands/)
  assert.deepEqual(said, [])
  // The person's own Continue does.
  await host.call('turn/queue/flush', at)
  await until(async () => said.length === 1 || null, 'the reply to go')
  assert.deepEqual(said, ['Then the tests'])
  live.finish(); await idle()

  // A turn that began without asking takes nothing from the browser, whatever is picked while it runs.
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Run it all' }] })
  said.length = 0
  const steer = () => host.call('workspace/session/steer', { id: made.id, text: 'That too', key: keyed(), ...PHONE })
  await assert.rejects(steer(), /does not ask before it runs commands/)
  await set('ask')
  await assert.rejects(steer(), /This turn has run without asking/)
  assert.deepEqual(await send('And the docs'), { queued: true }, 'it waits for the next turn, which asks')
  await assert.rejects(host.call('workspace/session/queue', { id: made.id, action: 'now', reply: (await queue()).messages[0]!.id, ...PHONE }), /This turn has run without asking/)
  assert.deepEqual([live.steers.length, (await queue()).messages.map(one => one.state)], [0, ['queued']])
  live.finish()
  await until(async () => said.length === 1 || null, 'the reply to go')
  assert.deepEqual(said, ['And the docs'])
  assert.deepEqual(await steer(), { state: 'added' }, 'this one asks')
  live.finish(); await idle()
  said.length = 0

  // What the person wrote is the person's: the browser may let it go on while the session asks, and what the person
  // changes after that is theirs to change.
  await set('ask')
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Look first' }] })
  await host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'Publish it' }] })
  await host.call('turn/interrupt', at)
  live.finish(); await idle()
  await until(async () => (await queue()).status === 'paused' || null, 'the stop to hold the queue')
  await set('allow')
  await assert.rejects(host.call('workspace/session/queue', { id: made.id, action: 'continue', ...PHONE }), /does not ask before it runs commands/)
  await set('ask')
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'One more look' }] })
  await host.call('workspace/session/queue', { id: made.id, action: 'continue', ...PHONE })
  await set('allow')
  live.finish()
  await until(async () => said.length === 3 || null, 'it to go')
  assert.equal(said[2], 'Publish it')
})

test('a waiting reply goes only while the browser that wrote it may, and a refused one keeps its place', async (t) => {
  const { host, runtime, project, setTiers, setKind, setPaired } = await desk(t)
  setKind('browser')
  setTiers(['read', 'run'])
  runtime.hostApprovalsOffered = true
  let n = 30
  const keyed = () => KEY.replace(/11$/, String(n++))
  const made = await host.call('workspace/session/start', { text: 'Fix the banner', project, key: keyed(), ...PHONE })
  const id = made.id.slice(String(runtime.info.id).length + 1), at = { runtime: runtime.info.id, sessionId: sessionId(id) }
  const live = await until(async () => runtime.sessions.get(sessionId(id)), 'the session')
  const said: string[] = []
  runtime.onSend = (_session, text) => { said.push(text) }
  const set = (value: 'ask' | 'allow') => live.setOption(HOST_APPROVALS_OPTION_ID, value)
  const queue = () => host.registry.get(at.runtime, at.sessionId)!.queue
  const paused = () => until(async () => queue().status === 'paused' || null, 'the queue to stop')
  const type = (text: string, sendAt?: number) => host.call('turn/queue', { ...at, input: [{ type: 'text', text }], ...(sendAt ? { sendAt } : {}) })

  // Start work turned off, or the browser removed, while its reply waits: the reply stays, and the person may send it.
  for (const [taken, back] of [[() => setTiers(['read']), () => setTiers(['read', 'run'])], [() => setPaired(null), () => setPaired(1)]] as const) {
    said.length = 0
    assert.deepEqual(await host.call('workspace/session/send', { id: made.id, text: 'Then the tests', key: keyed(), ...PHONE }), { queued: true })
    taken()
    live.finish()
    await paused()
    assert.deepEqual([said, /may not start work any more/.test(queue().reason ?? '')], [[], true])
    await host.call('turn/queue/now', { ...at, id: queue().messages[0]!.id })
    await until(async () => said.length === 1 || null, 'the reply to go')
    back()
  }

  // Refused mid-turn, a reply keeps its place in the line and the time it was given.
  live.finish()
  await until(async () => !live.busy || null, 'the turn to end')
  await set('allow')
  await host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Run it all' }] })
  await type('Three'); await type('Later', Date.now() + 3_600_000)
  await set('ask')
  const before = queue().messages
  await assert.rejects(host.call('workspace/session/queue', { id: made.id, action: 'now', reply: before[1]!.id, ...PHONE }), /This turn has run without asking/)
  assert.deepEqual(queue().messages, before)
})

for (const kind of ['phone', 'browser'] as const) {
  test(`Stop from a ${kind} holds a reply whose delivery is still being checked`, async t => {
    const { host, runtime, project, setKind } = await desk(t)
    setKind(kind)
    runtime.hostApprovalsOffered = true
    const made = await host.call('workspace/session/start', { text: 'Fix the banner', project, key: KEY, ...PHONE })
    const id = sessionId(made.id.slice(String(runtime.info.id).length + 1))
    const live = await until(async () => runtime.sessions.get(id), 'the session')
    const record = host.registry.get(runtime.info.id, id)!
    const said: string[] = []
    runtime.onSend = (_session, line) => { said.push(line) }
    let admit = (): void => {}
    const checking = new Promise<void>(resolve => {
      host.registry.enqueue(record, 'checked', [{ type: 'text', text: 'Check the tests' }], undefined,
        () => new Promise<void>(done => { admit = done; resolve() }))
    })
    live.finish()
    await checking
    try {
      assert.deepEqual(await host.call('workspace/stop', { id: made.id, ...PHONE }), { queued: true })
    } finally {
      admit()
    }
    await until(async () => !record.queue.messages.some(message => message.state === 'sending'), 'delivery to settle')
    assert.equal(record.queue.status, 'paused')
    assert.deepEqual(record.queue.messages.map(message => message.id), ['checked'])
    assert.deepEqual(said, [])
  })
}

test('a browser that lets a stopped queue go on takes none of the person’s replies as its own, and answers for its own still', async (t) => {
  const { host, runtime, project, setTiers, setKind } = await desk(t)
  setKind('browser')
  setTiers(['read', 'run'])
  runtime.hostApprovalsOffered = true
  const made = await host.call('workspace/session/start', { text: 'Fix the banner', project, key: KEY, ...PHONE })
  const id = made.id.slice(String(runtime.info.id).length + 1), at = { runtime: runtime.info.id, sessionId: sessionId(id) }
  const live = await until(async () => runtime.sessions.get(sessionId(id)), 'the session')
  const said: string[] = []
  runtime.onSend = (_session, text) => { said.push(text) }
  const queue = () => host.registry.get(at.runtime, at.sessionId)!.queue
  await host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'One' }] })
  await host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'Two' }] })
  assert.deepEqual(await host.call('workspace/session/send', { id: made.id, text: 'And the docs', key: KEY.replace(/11$/, '12'), ...PHONE }), { queued: true })
  await host.call('turn/interrupt', at)
  live.finish()
  await until(async () => queue().status === 'paused' || null, 'the queue to stop')
  await host.call('workspace/session/queue', { id: made.id, action: 'continue', ...PHONE })
  setTiers(['read'])
  for (const left of [2, 1]) {
    await until(async () => (live.busy && queue().messages.length === left) || null, 'the person’s reply to go')
    live.finish()
  }
  await until(async () => queue().status === 'paused' || null, 'the browser’s own to wait')
  assert.deepEqual([said, queue().messages.length], [['One', 'Two'], 1])
  assert.match(queue().reason ?? '', /may not start work any more/)
})

for (const goesOn of ['the browser', 'the person'] as const) {
  test(`after a restart, a browser’s waiting reply still answers for its sender when ${goesOn} lets the queue go on`, async (t) => {
    const first = await desk(t)
    first.setKind('browser')
    first.setTiers(['read', 'run'])
    first.runtime.hostApprovalsOffered = true
    const made = await first.host.call('workspace/session/start', { text: 'Fix the banner', project: first.project, key: KEY, ...PHONE })
    const id = sessionId(made.id.slice(String(first.runtime.info.id).length + 1)), at = { runtime: first.runtime.info.id, sessionId: id }
    const before = await until(async () => first.runtime.sessions.get(id), 'the session')
    await first.host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'One' }] })
    assert.deepEqual(await first.host.call('workspace/session/send', { id: made.id, text: 'And the docs', key: KEY.replace(/11$/, '12'), ...PHONE }), { queued: true })
    await first.host.call('turn/interrupt', at)
    await until(async () => (first.host.registry.get(at.runtime, id)!.queue.status === 'paused' && !before.busy) || null, 'the queue to stop')
    await first.host.dispose()

    const { host, runtime, setTiers, setKind } = await desk(t, first.stateDir)
    setKind('browser')
    setTiers(['read', 'run'])
    runtime.hostApprovalsOffered = true
    const said: string[] = []
    runtime.onSend = (_session, text) => { said.push(text) }
    const record = await until(async () => host.registry.get(at.runtime, id), 'the restored queue')
    const queue = () => record.queue
    await until(async () => queue().messages.length === 2 || null, 'both replies')
    assert.equal(JSON.stringify(queue()).includes('held'), false, 'no window is told whose check it was')
    const live = () => until(async () => runtime.sessions.get(id), 'the reopened session')
    if (goesOn === 'the person') {
      await host.call('turn/queue/flush', at)
      for (const left of [1, 0]) {
        await until(async () => queue().messages.length === left || null, 'a reply to go')
        ;(await live()).finish()
      }
      assert.deepEqual(said, ['One', 'And the docs'])
      return
    }
    await host.call('workspace/session/queue', { id: made.id, action: 'continue', ...PHONE })
    await until(async () => said.length === 1 || null, 'the person’s reply to go')
    setTiers(['read'])
    ;(await live()).finish()
    await until(async () => queue().status === 'paused' || null, 'the browser’s own to wait')
    assert.deepEqual([said, queue().messages.length], [['One'], 1])
    assert.match(queue().reason ?? '', /may not start work any more/)
  })
}

test('a Send now that is refused leaves no waiting reply to answer for', async (t) => {
  const { host, runtime, project, setTiers, setKind } = await desk(t)
  setKind('browser')
  setTiers(['read', 'run', 'answer'])
  const made = await host.call('workspace/session/start', { text: 'Fix the banner', project, key: KEY, ...PHONE })
  const id = made.id.slice(String(runtime.info.id).length + 1), at = { runtime: runtime.info.id, sessionId: sessionId(id) }
  const live = await until(async () => runtime.sessions.get(sessionId(id)), 'the session')
  const record = () => host.registry.get(at.runtime, at.sessionId)!
  const holds = () => record().queue.messages.map(message => host.registry.queuedHold(record(), message.id))
  const now = (reply: string) => host.call('workspace/session/queue', { id: made.id, action: 'now', reply, ...PHONE })
  await host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'One' }] })
  await host.call('turn/queue', { ...at, input: [{ type: 'text', text: 'Tomorrow' }], sendAt: Date.now() + 86_400_000 })

  // The turn is one the agent cannot add to at this moment.
  const steer = live.steer
  live.steer = async () => { throw new Error('no turn is currently running') }
  const before = record().queue.messages
  await assert.rejects(now(before[1]!.id))
  assert.deepEqual([record().queue.messages.length, holds()], [2, [undefined, undefined]])
  live.steer = steer

  // One that waits for the agent to be done is not sent now, and the stopped replies beside it keep what they had.
  const one = () => {}
  host.registry.enqueue(record(), 'fixed', [{ type: 'text', text: 'Walk me through it' }], undefined, Object.assign(async () => {}, { fixedQueueEntry: true as const }))
  host.registry.holdQueued(record(), one, before[0]!.id)
  await host.call('turn/interrupt', at)
  await until(async () => record().queue.status === 'paused' || null, 'the queue to stop')
  const stopped = record().queue, had = holds()
  assert.equal(had.filter(hold => hold === one).length, 1)
  await assert.rejects(now('fixed'), /waits until the agent is done/)
  assert.deepEqual([record().queue, holds()], [stopped, had])

  // Not taken on its way, with nothing running: it waits as the person's, not as the browser's.
  const tomorrow = record().queue.messages.find(message => message.id === before[1]!.id)!
  runtime.onSend = () => { throw new Error('nothing goes here') }
  await now(tomorrow.id)
  assert.equal(record().queue.status, 'paused')
  assert.deepEqual(holds().filter(Boolean), [one])
})

test('a new session that opens on a setting that does not ask is not given a browser’s first message', async (t) => {
  const { host, runtime, project, setTiers, setKind } = await desk(t)
  setKind('browser')
  setTiers(['read', 'run'])
  const said: string[] = []
  runtime.onSend = (_session, text) => { said.push(text) }
  // This agent shows no permission setting at all: how it stands is not known.
  const start = (n: string) => host.call('workspace/session/start', { text: 'Fix the banner', project, key: KEY.replace(/11$/, n), ...PHONE })
  const made = await start('90') as { id: string; problem?: string }
  assert.match(JSON.stringify(made), /does not ask before it runs commands/)
  assert.deepEqual(said, [])
  runtime.hostApprovalsOffered = true
  assert.ok((await start('91')).id)
  assert.deepEqual(said, ['Fix the banner'])
})
