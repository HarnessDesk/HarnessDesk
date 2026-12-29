import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { createLeadJournal, type LeadPermissionCall, type LeadPermissionContext } from '@harnessdesk/lead'
import { isNoticeTurn, isStoppable, sessionId, subagentsOutlastTurn } from '@harnessdesk/protocol'

import { browserDeskResult } from '../src/browser-desk.js'
import { Host, StateStore } from '../src/index.js'
import { phoneTurnId } from '../src/phone-thread.js'
import type { SessionRecord } from '../src/registry.js'
import { leftByStop, stillWorksLine } from '../src/stop-reach.js'
import { makeRepo, personLooks } from './fixtures/evidence-desk.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * Stop, in a conversation whose turn is over and whose sub-agents or background commands still work, from every place a
 * person or the Lead can press it: the window, a phone, a browser and `chat_stop`. A real host over scripted agents:
 *
 * - `closes`: only a close of its session ends a sub-agent (`cancelLeavesSubagents`);
 * - `tasks`: a sub-agent is a task of its own the agent can stop, as Claude Code keeps it;
 * - `tells`: the agent says a sub-agent works and offers no way to stop it;
 * - `threads`: a sub-agent is a thread with turns of its own, as Codex has it.
 */

const ACP = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const CODEX = fileURLToPath(new URL('../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url))
type Kind = 'closes' | 'tasks' | 'tells' | 'threads'

const agent = (kind: Kind, dir: string) => kind === 'threads'
  ? new CodexRuntime({ binaryPath: CODEX, clientName: 'harnessdesk-test', codexHome: join(dir, 'codex'), env: { HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), HARNESSDESK_CODEX_GENERATION: '0' } })
  : new AcpRuntime({ id: 'helper', name: 'Helper', command: process.execPath, args: [ACP], env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_TASKS: '1' }, cancelLeavesSubagents: kind === 'closes' })

/** A chat the Lead started, on a desk where the Lead manages chats; `lead` is its own way in, as its tools take it. */
const desk = async (t: TestContext, kind: Kind) => {
  const dir = tempDir('hd-stop-reaches-'), repo = await makeRepo(), runtime = agent(kind, dir)
  const host = new Host({ logger: silent, state: new StateStore(join(dir, 'state.json')), builtinAgents: join(dir, 'agents'), libraryHome: join(dir, 'library'), catalogRefreshMs: 0, leadEnabled: true })
  host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  await host.call('workspace/open', { path: repo.dir })
  const project = { id: 'project-demo', path: await realpath(repo.dir) }
  const journal = await createLeadJournal({ read: async () => [], append: async () => {} })
  await journal.setPolicy({ version: 1, revision: 1, mode: 'manage', rules: [] })
  await journal.updateBudget({ version: 1, type: 'initialize', logicalGoalId: 'ordinary-delegation', now: Date.now(), caps: { usdMicros: 100000, rounds: 3 }, freshnessMs: 60000 })
  const context = (): LeadPermissionContext => ({ desk: journal.state.policy!, projectPolicy: null, project, approved: null, budget: null, now: Date.now(), policyInterpretation: 'idle' })
  const service = host.createLeadService({ journal, project, prices: {},
    resolveTool: async () => ({ project, runId: null, start: null, stepId: null, context: context() }),
    freezePlan: async proposal => proposal, readEvidence: async () => { throw new Error('unused') },
    createSupervisor: () => ({ live: false, ensure: async () => {}, send: async () => ({ status: 'completed', text: '' }), stop: async () => {}, ownershipWithdrawn() {} }) })
  await service.setEnabled(true)
  await personLooks(host)
  const call = (method: string, params: unknown): Promise<any> => host.call(method as never, params as never)
  let attempt = 0
  const lead = async (request: LeadPermissionCall): Promise<any> => {
    const done = await journal.execute({ id: `chat-${++attempt}`, request: { ...request, project, runId: null, start: null }, context: context() },
      async parsed => ({ value: await host.call(parsed.method, parsed.params as never), identity: null }))
    assert.equal(done.outcome, 'succeeded', done.decision.reason)
    return done.value
  }
  const chat = (await lead({ method: 'lead/chat/start', params: { text: 'Look around' } })).id as string
  const at = { runtime: runtime.info.id, sessionId: sessionId(chat.slice(chat.indexOf(':') + 1)) }
  const record = host.registry.get(at.runtime, at.sessionId)!
  const rests = () => until(() => record.running.size === 0 && record.session.status.type === 'idle' && record.session.turns.length > 0, 10_000, 'the turn to end')
  // The scripted Codex asks before it runs its first command, and its turn ends once somebody has answered.
  if (kind === 'threads') {
    await until(() => record.approvals.size > 0, 10_000, 'the first turn to ask')
    const [asked] = record.approvals.values()
    assert.ok(asked && 'options' in asked)
    await call('approval/respond', { ...at, approvalId: asked.id, decision: { type: 'option', optionId: asked.options.find(one => one.intent === 'approve')!.id } })
  }
  await until(() => record.session.turns.some(turn => !isNoticeTurn(turn)), 10_000, 'the first turn')
  await rests()
  return {
    call, chat, at, record,
    /** One more turn that says `words`, and ends. */
    says: async (words: string) => { const turns = record.session.turns.length; await call('turn/send', { ...at, input: [{ type: 'text', text: words }] }); if (kind !== 'threads') await until(() => record.session.turns.length > turns); await rests() },
    works: () => isStoppable(record.session),
    /** Its turn is over, and a sub-agent it started works on. */
    outlived: () => record.running.size === 0 && subagentsOutlastTurn(record.session),
    tasks: () => record.tasks.filter(task => task.state === 'running').map(task => task.label).sort(),
    thread: () => call('workspace/thread/read', { id: chat }),
    doors: {
      phone: () => call('workspace/stop', { id: chat }),
      browser: async () => browserDeskResult('workspace/stop', await call('workspace/stop', { id: chat }), ['read', 'run']),
      Dex: () => lead({ method: 'lead/chat/stop', params: { id: chat } }),
      window: () => call('turn/interrupt', at),
    },
  }
}

const HELPER: Record<Exclude<Kind, 'tells'>, (n: number) => string> = {
  closes: n => `deleg child-${n}`, tasks: n => `bghelper Explore ${n}`, threads: () => 'spawn-outlive',
}

for (const kind of ['closes', 'tasks', 'threads'] as const)
  test(`Stop ends the sub-agents that outlived the turn, from every place it is pressed (${kind})`, async t => {
    const d = await desk(t, kind)
    for (const [n, [door, stop]] of Object.entries(d.doors).entries()) {
      await d.says(HELPER[kind](n))
      await until(d.outlived, 5_000, `the turn to be over and its sub-agent not, before the ${door} stops it`)
      const answer = await stop()
      await until(() => !d.works(), 5_000, `the ${door}'s Stop to end the sub-agent`)
      assert.deepEqual([answer, d.tasks()], [door === 'window' ? null : {}, []], door)
    }
  })

test('what goes on is named by the rule for what it is: a command hides every long run, a sub-agent’s name is words', () => {
  const long = 'look-through-every-setting-and-write-down-its-name'
  const task = (kind: 'command' | 'agent', stoppable: boolean) => ({ id: kind, kind, state: 'running', label: `Run ${long}`, stoppable })
  const line = (one: ReturnType<typeof task>) => stillWorksLine(leftByStop({ live: null, tasks: [one], session: { turns: [], status: { type: 'idle' } } } as unknown as SessionRecord))
  assert.equal(line(task('command', true)), '“Run …” still runs in the background. It has its own Stop.')
  assert.equal(line(task('agent', false)), `“Run ${long}” still works. This agent cannot stop it.`)
})

test('a Stop on a turn names the sub-agent beside it that has not stopped', async t => {
  const d = await desk(t, 'tasks')
  await d.says('bghelper stubborn')
  for (const door of ['phone', 'browser', 'Dex'] as const) {
    await d.call('turn/send', { ...d.at, input: [{ type: 'text', text: 'slow' }] })
    await until(() => d.record.running.size === 1)
    assert.deepEqual(await d.doors[door](), { stillWorks: '“stubborn” has not stopped yet.' }, door)
    await until(() => d.record.running.size === 0)
    assert.equal(d.works(), true, 'and Stop stays for it')
  }
})

const COMMAND = '“Run npm run dev” still runs in the background. It has its own Stop.'

test('a background command is not what Stop ends: every answer says it goes on, and that nothing was stopped', async t => {
  const d = await desk(t, 'tasks')
  for (const door of ['phone', 'browser', 'Dex'] as const) assert.deepEqual(await d.doors[door](), { nothingStopped: true }, `${door}, with nothing at work`)
  await d.says('bg npm run dev')
  assert.equal(d.works(), false, 'the window offers no Stop for it beside the message box')
  for (const door of ['phone', 'browser', 'Dex'] as const) assert.deepEqual(await d.doors[door](), { nothingStopped: true, stillWorks: COMMAND }, door)
  assert.deepEqual(d.tasks(), ['Run npm run dev'])

  await d.says('bghelper Explore')
  await until(d.works)
  assert.deepEqual(await d.doors.phone(), { stillWorks: COMMAND }, 'the sub-agent was stopped, the command was not')
  assert.deepEqual(d.tasks(), ['Run npm run dev'])

  await d.says('bg npm test')
  assert.deepEqual(await d.doors.Dex(), { nothingStopped: true, stillWorks: '“Run npm run dev” and “Run npm test” still run in the background. Each has its own Stop.' })
  await d.says('bg npm run watch')
  assert.deepEqual((await d.doors.Dex()).stillWorks, '“Run npm run dev” and 2 more still run in the background. Each has its own Stop.')
})

test('a sub-agent its agent cannot stop is named as going on, never told as stopped', async t => {
  const d = await desk(t, 'tells')
  await d.says('deleg spawn')
  assert.equal(d.works(), false, 'no Stop is offered for it')
  for (const door of ['phone', 'browser', 'Dex'] as const)
    assert.deepEqual(await d.doors[door](), { nothingStopped: true, stillWorks: '“Explore” still works. This agent cannot stop it.' }, door)
})

test('a turn that runs is stopped, and what stays at work beside it is named', async t => {
  const d = await desk(t, 'tasks')
  await d.says('bg npm run dev')
  await d.call('turn/send', { ...d.at, input: [{ type: 'text', text: 'slow' }] })
  await until(() => d.record.running.size === 1)
  assert.deepEqual(await d.doors.phone(), { stillWorks: COMMAND })
  await until(() => d.record.running.size === 0)
  assert.equal(d.record.session.turns.at(-1)?.status, 'interrupted')
})

test('a Stop for a turn that has just ended ends the sub-agents that turn left, until a newer turn has begun', async t => {
  const d = await desk(t, 'tasks')
  const slow = async () => {
    await d.call('turn/send', { ...d.at, input: [{ type: 'text', text: 'slow' }] })
    await until(() => d.record.running.size === 1)
    return { phone: (await d.thread()).turn as string, window: String([...d.record.running][0]) }
  }
  /** A turn that ends and leaves a sub-agent at work; and what a phone and the window call that turn. */
  const leaves = async (name: string) => {
    await d.says(`bghelper ${name}`)
    await until(d.works)
    const over = String(d.record.session.turns.at(-1)!.id)
    return { phone: phoneTurnId(over), window: over }
  }

  const first = await leaves('Explore')
  assert.equal((await d.thread()).helpersOf, first.phone, 'a phone is told whose sub-agents still work')
  assert.equal((browserDeskResult('workspace/thread/read', await d.thread(), ['read', 'run']) as { helpersOf?: string }).helpersOf, first.phone, 'and so is a browser')
  assert.deepEqual(await d.call('workspace/stop', { id: d.chat, turn: first.phone }), {})
  await until(() => !d.works())
  assert.deepEqual([d.tasks(), 'helpersOf' in await d.thread()], [[], false])

  const second = await leaves('Review')
  assert.equal(await d.call('turn/interrupt', { ...d.at, turn: second.window }), null)
  await until(() => !d.works())
  assert.deepEqual(d.tasks(), [])

  // A newer turn runs: neither it nor what the older one left is touched.
  const third = await leaves('Compare')
  const newer = await slow()
  assert.deepEqual(await d.call('workspace/stop', { id: d.chat, turn: third.phone }), { ended: true })
  assert.deepEqual(await d.call('turn/interrupt', { ...d.at, turn: third.window }), { ended: true })
  assert.deepEqual([d.tasks(), d.record.running.size], [['Compare'], 1])

  // Stopping the newer one stops the tree, as every Stop on a turn does.
  assert.deepEqual(await d.call('workspace/stop', { id: d.chat, turn: newer.phone }), {})
  assert.deepEqual(d.tasks(), [], 'and answers once its sub-agents have ended')
  await until(() => d.record.running.size === 0 && !d.works())

  // A newer turn came and went: what works now may be its own, so the older name stops nothing.
  const fourth = await leaves('Search')
  await d.says('hello')
  assert.deepEqual(await d.call('workspace/stop', { id: d.chat, turn: fourth.phone }), { ended: true })
  assert.deepEqual(await d.call('turn/interrupt', { ...d.at, turn: fourth.window }), { ended: true })
  assert.deepEqual([d.tasks(), d.works()], [['Search'], true])
})
