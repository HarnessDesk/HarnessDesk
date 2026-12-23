import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import type { FlowExecution, GoalView } from '@harnessdesk/protocol'

import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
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

const desk = async (t: TestContext) => {
  const stateDir = tempDir('hd-phone-team-state-')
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
  const allow = async (mayStart: boolean) => host.call('phone/starts/set', { revision: (await host.call('phone/starts/get', {})).revision, mayStart })
  return { host, runtime, work, project: basename(work), allow, stateDir }
}

test('a paired phone starts a saved Flow as a real Team run, stamped as the phone’s, once', async (t) => {
  const { host, work, project, allow } = await desk(t)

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
  assert.deepEqual(preview.checks, [{ name: 'verify', command: 'node -e 0' }])
  assert.deepEqual(preview.seats[0]?.agent, { name: 'Fake Runtime', model: 'Fake One' }, JSON.stringify(preview.seats))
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
