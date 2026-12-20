import assert from 'node:assert/strict'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setConsentPort, type ConsentQuestion, type HarnessContext, type ToolConsent } from '@harnessdesk/cordis-host'
import {
  approvalId,
  PLUGIN_ACTION_LIMITS,
  readPluginActions,
  runtimeId,
  sessionId,
  type ConsentMode,
  type ConsentRecordEntry,
  type PermissionApproval,
  type ScopeQuery,
  type Session,
} from '@harnessdesk/protocol'

import type { HeldQuestion } from '../src/ceilings/gate.js'
import { ConsentGate, type HeldAnswer } from '../src/consent/gate.js'
import { ConsentPolicyStore, ConsentRecordLog } from '../src/consent/store.js'
import { Host, StateStore } from '../src/index.js'
import { assessApproval } from '../src/phone-thread.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * The host's say over a plugin step: each project's table, the four modes,
 * the person's card and its deadline, "From now on" only where an action
 * allows it, and the record of every answer.
 */

const [upload, release] = readPluginActions([
  { id: 'upload-testing', sentence: 'Upload {build} to testing', undoable: true, audience: 'private', fromNowOn: true },
  { id: 'release', sentence: 'Release {build} to everyone', undoable: false },
]).actions as [NonNullable<ReturnType<typeof readPluginActions>['actions'][number]>, NonNullable<ReturnType<typeof readPluginActions>['actions'][number]>]

const conversation: ScopeQuery = { runtime: runtimeId('fake'), sessionId: sessionId('chat'), workspaceRoot: '/work/acme' }

const question = (over: Partial<ConsentQuestion> = {}): ConsentQuestion => ({
  plugin: 'shipper', pluginName: 'Shipper', action: upload, sentence: 'Upload 42 to testing',
  details: [{ label: 'Build', value: '42' }], deadlineAt: 1_000 + PLUGIN_ACTION_LIMITS.defaultWaitMs, scope: conversation, ...over,
})

/** A gate over a real policy file and record, with the person's answer scripted and the clock in the test's hands. */
const gate = (said: HeldAnswer | ((question: HeldQuestion, waitMs: number) => HeldAnswer) = 'allowed') => {
  const directory = tempDir('hd-consent-gate-')
  const policy = new ConsentPolicyStore(directory)
  const record = new ConsentRecordLog(directory)
  const clock = { now: 1_000 }
  const asked: { question: HeldQuestion; waitMs: number }[] = []
  const subject = new ConsentGate({
    policy, record, now: () => clock.now,
    projectOf: async scope => scope.workspaceRoot ?? null,
    ask: async (_caller, held, waitMs) => {
      asked.push({ question: held, waitMs })
      const answer = typeof said === 'function' ? said(held, waitMs) : said
      if (answer === 'unanswered') clock.now += waitMs
      return answer
    },
    formatTime: at => `t${at}`,
  })
  return { subject, policy, record, clock, asked, directory }
}

test('Off refuses, Observe is a dry run, Act goes ahead — all without asking, and all recorded', async () => {
  const g = gate()
  for (const [mode, answer] of [['off', 'no'], ['observe', 'observe'], ['act', 'yes']] as const) {
    await g.policy.set('/work/acme', 'shipper', 'upload-testing', mode)
    const said = await g.subject.decide(question())
    assert.equal(said.answer, answer, mode)
    assert.equal(said.mode, mode)
  }
  assert.equal(g.asked.length, 0)
  const entries = await g.record.recent()
  assert.deepEqual(entries.map(entry => [entry.mode, entry.answer, entry.by]), [['off', 'no', 'policy'], ['observe', 'observe', 'policy'], ['act', 'yes', 'policy']])
  assert.deepEqual(entries[0]!.details, [{ label: 'Build', value: '42' }])
  assert.equal(entries[0]!.project, '/work/acme')
  assert.equal(entries[0]!.sessionId, 'chat')
})

test('Ask puts the sentence, its facts, whether it can be undone and the 24-hour deadline on the person’s card', async () => {
  const g = gate('allowed')
  const said = await g.subject.decide(question())
  assert.deepEqual(said, { answer: 'yes', mode: 'ask' })
  const [{ question: card, waitMs }] = g.asked as [{ question: HeldQuestion; waitMs: number }]
  assert.equal(waitMs, PLUGIN_ACTION_LIMITS.defaultWaitMs, 'it waits until the deadline, 24 hours unless the step names one')
  assert.equal(card.summary, 'Upload 42 to testing')
  assert.equal(card.asks, 'action')
  assert.deepEqual(card.step, { plugin: 'Shipper', undoable: true, deadlineAt: 1_000 + PLUGIN_ACTION_LIMITS.defaultWaitMs })
  assert.deepEqual(card.facts, [{ label: 'Build', value: '42' }])
  assert.match(card.reason, /It can be undone\. No answer by t\d+ is a no\./)
  assert.deepEqual(card.options?.map(option => [option.id, option.intent]), [['allow', 'approve'], ['standing', 'approveAlways'], ['refuse', 'deny']])
  const [entry] = await g.record.recent()
  assert.deepEqual([entry!.answer, entry!.by, entry!.mode], ['yes', 'person', 'ask'])
})

test('an unanswered ask is a no at its deadline, named or default, and the refusal says so', async () => {
  const g = gate('unanswered')
  const named = 1_000 + 90 * 60_000
  const said = await g.subject.decide(question({ deadlineAt: named }))
  assert.equal(said.answer, 'no')
  assert.equal(said.reason, `No answer by t${named}, so it was not done: Upload 42 to testing.`)
  assert.equal(g.asked[0]!.waitMs, 90 * 60_000, 'a named deadline is the wait')
  g.clock.now = 1_000
  assert.equal((await g.subject.decide(question())).answer, 'no')
  assert.equal(g.asked[1]!.waitMs, PLUGIN_ACTION_LIMITS.defaultWaitMs)
  const entries = await g.record.recent()
  assert.deepEqual(entries.map(entry => [entry.answer, entry.by]), [['no', 'deadline'], ['no', 'deadline']])
  // A deadline already gone is never asked.
  g.clock.now = named + 1
  assert.equal((await g.subject.decide(question({ deadlineAt: named }))).answer, 'no')
  assert.equal(g.asked.length, 2)
})

test('a question withdrawn before its deadline is a no that says it was withdrawn, not that time ran out', async () => {
  const directory = tempDir('hd-consent-withdrawn-')
  const subject = new ConsentGate({
    policy: new ConsentPolicyStore(directory), record: new ConsentRecordLog(directory), now: () => 1_000,
    projectOf: async () => '/work/acme', ask: async () => 'unanswered',
  })
  const said = await subject.decide(question())
  assert.equal(said.answer, 'no')
  assert.match(said.reason ?? '', /withdrawn before anyone answered/)
})

test('From now on sets the row to Act and is recorded; it is never offered, nor honoured, where the action does not allow it', async () => {
  const g = gate('standing')
  assert.equal((await g.subject.decide(question())).answer, 'yes')
  assert.equal(await g.policy.modeFor('/work/acme', 'shipper', 'upload-testing'), 'act')
  const [entry] = await g.record.recent()
  assert.equal(entry!.fromNowOn, true)
  // The next one goes ahead under the policy, without asking.
  assert.deepEqual(await g.subject.decide(question()), { answer: 'yes', mode: 'act' })
  assert.equal(g.asked.length, 1)

  // Release is public and cannot be undone: no lasting yes on the card, and a standing answer counts once.
  const said = await g.subject.decide(question({ action: release, sentence: 'Release 42 to everyone' }))
  assert.equal(said.answer, 'yes')
  assert.deepEqual(g.asked[1]!.question.options?.map(option => option.id), ['allow', 'refuse'])
  assert.match(g.asked[1]!.question.reason, /It cannot be undone\./)
  assert.equal(await g.policy.modeFor('/work/acme', 'shipper', 'release'), undefined)
  // A table that says Act for it anyway — written by hand — is read as Ask.
  await g.policy.set('/work/acme', 'shipper', 'release', 'act')
  await g.subject.decide(question({ action: release, sentence: 'Release 42 to everyone' }))
  assert.equal(g.asked.length, 3, 'asked again')
})

test('a step the plugin did not declare is always asked, with no lasting yes, and needs a conversation to ask in', async () => {
  const g = gate('refused')
  const said = await g.subject.decide(question({ action: null, named: 'mystery', sentence: 'Run Mystery' }))
  assert.equal(said.answer, 'no')
  assert.match(said.reason ?? '', /^Refused by the person/)
  assert.deepEqual(g.asked[0]!.question.options?.map(option => option.id), ['allow', 'refuse'])
  assert.equal(g.asked[0]!.question.step?.undoable, null)
  assert.match(g.asked[0]!.question.reason, /does not say whether it can be undone/)
  const [entry] = await g.record.recent()
  assert.equal(entry!.action, 'mystery')
  const lonely = await g.subject.decide(question({ scope: { workspaceRoot: '/work/acme' } }))
  assert.equal(lonely.answer, 'no')
  assert.equal(g.asked.length, 1, 'nobody to ask, so nobody is asked')
})

test('an unreadable table asks about every row, and goes on asking about each row until the person chooses it', async () => {
  const directory = tempDir('hd-consent-damaged-')
  await writeFile(join(directory, 'policy.json'), '{"version": 1, "projects": ')
  const policy = new ConsentPolicyStore(directory)
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'upload-testing'), 'ask')
  // A proposal and a declined one change no mode, so neither may put a plugin's default back.
  await policy.propose('/work/acme', 'shipper', 'archive', 'act')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive'), 'ask')
  await policy.decline('/work/acme', 'shipper', 'archive')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive'), 'ask')
  const kept = (await import('node:fs/promises')).readdir(directory)
  assert.ok((await kept).some(name => name.startsWith('policy.json.damaged-')), 'the unreadable file is kept beside the new one')
  // One row's choice is that row's; every other row is still asked about, and a fresh read of the new file agrees.
  await policy.set('/work/acme', 'shipper', 'upload-testing', 'observe')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'upload-testing'), 'observe')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive'), 'ask')
  const reread = new ConsentPolicyStore(directory)
  assert.equal(await reread.modeFor('/work/acme', 'shipper', 'upload-testing'), 'observe')
  assert.equal(await reread.modeFor('/work/acme', 'shipper', 'archive'), 'ask')
  assert.equal(await reread.modeFor('/work/docs', 'poster', 'post'), 'ask')
  assert.deepEqual(await reread.project('/work/acme'), { chosen: { shipper: { 'upload-testing': 'observe' } }, proposals: {}, askUnchosen: true })
})

test('a table that parses but is not one the host wrote is unreadable, not empty', async () => {
  for (const [name, text] of [
    ['null projects', '{"version": 1, "projects": null, "proposals": {}}'],
    ['a mode that is not one', '{"version": 1, "projects": {"/work/acme": {"shipper": {"release": "act", "upload-testing": "sometimes"}}}, "proposals": {}}'],
    ['a row that is not a table', '{"version": 1, "projects": {"/work/acme": {"shipper": ["act"]}}, "proposals": {}}'],
    ['missing proposals', '{"version": 1, "projects": {}}'],
    ['another version', '{"version": 2, "projects": {}, "proposals": {}}'],
  ] as const) {
    const directory = tempDir('hd-consent-malformed-')
    await writeFile(join(directory, 'policy.json'), text)
    const policy = new ConsentPolicyStore(directory)
    assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive'), 'ask', name)
    assert.equal(await policy.modeFor('/work/acme', 'shipper', 'release'), 'ask', name)
    assert.equal((await policy.project('/work/acme')).askUnchosen, true, name)
  }
})

test('a yes that cannot be recorded is not given', async () => {
  const directory = tempDir('hd-consent-unrecorded-')
  const subject = new ConsentGate({
    policy: new ConsentPolicyStore(directory), record: { append: async () => { throw new Error('disk full') } }, now: () => 1_000,
    projectOf: async () => '/work/acme', ask: async () => 'allowed',
  })
  const said = await subject.decide(question())
  assert.equal(said.answer, 'no')
  assert.match(said.reason ?? '', /could not be recorded/)
})

test('the phone titles a plugin step and shows its facts, and offers no lasting yes', () => {
  const approval: PermissionApproval = {
    id: approvalId('held-1'), sessionId: sessionId('chat'), requestedAt: 1, type: 'permission', asks: 'action',
    summary: 'Upload 42 to testing', reason: 'Shipper waits for your say before this step. It can be undone. No answer by Fri 9:00 AM is a no.',
    facts: [{ label: 'Build', value: '42' }], step: { plugin: 'Shipper', undoable: true, deadlineAt: 2 },
    options: [{ id: 'allow', label: 'Allow once', intent: 'approve' }, { id: 'standing', label: 'From now on', intent: 'approveAlways' }, { id: 'refuse', label: 'Refuse', intent: 'deny' }],
  }
  const assessed = assessApproval(approval, '/work/acme', { home: '/home/jane', seat: 'Agent' })!
  assert.equal(assessed.turn.title, 'Approve a step')
  assert.equal(assessed.turn.command, 'Upload 42 to testing\nBuild: 42')
  assert.match(assessed.turn.why ?? '', /No answer by Fri 9:00 AM is a no\./)
  assert.deepEqual(Object.keys(assessed.options).sort(), ['deny', 'once'])
})

// ---------------------------------------------------------------- through the host

const ACTIONS = [
  { id: 'upload-testing', sentence: 'Upload {build} to testing', undoable: true, audience: 'private', fromNowOn: true },
  { id: 'release', sentence: 'Release {build} to everyone', undoable: false },
]

const desk = async (t: TestContext) => {
  const stateDir = await realpath(tempDir('hd-consent-host-'))
  const repo = await makeRepo('hd-consent-repo-')
  const work = await realpath(repo.dir)
  const kernel = new ExtensionKernel()
  const host = new Host({ logger: silent, state: new StateStore(join(stateDir, 'state.json')), builtinAgents: tempDir('hd-consent-builtins-'), catalogRefreshMs: 0, extensions: kernel })
  kernel.setBrowserResolver(() => 'default')
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { setConsentPort(null); await host.dispose(); await kernel.dispose() })
  await host.start()
  setConsentPort(host.consentPort)
  const ran: { build: string; consent: ToolConsent | undefined }[] = []
  await kernel.load({
    manifest: { id: 'shipper', name: 'Shipper', actions: ACTIONS as never },
    plugin: {
      name: 'shipper', inject: ['tools', 'consent'],
      apply(ctx: HarnessContext) {
        ctx.tools.register({
          name: 'upload', description: 'Uploads a build.', inputSchema: { type: 'object' }, action: 'upload-testing',
          execute: (args: { build: string }, _scope: ScopeQuery, consent?: ToolConsent) => { ran.push({ build: args.build, consent }); return 'uploaded' },
        })
        ctx.tools.register({
          name: 'release', description: 'Releases a build.', inputSchema: { type: 'object' },
          execute: async (args: { build: string; deadline?: number }) => {
            const said = await ctx.consent.request({ action: 'release', details: { build: args.build }, ...(args.deadline ? { deadline: args.deadline } : {}) })
            return said.answer === 'yes' && said.token && await ctx.consent.use(said.token) ? 'released' : `not released: ${said.reason}`
          },
        })
      },
    } as never,
  })
  await new Promise(resolve => setTimeout(resolve, 60))
  await host.call('workspace/open', { path: work })
  const chat = (await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: work } })) as Session
  await host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, input: [{ type: 'text', text: 'Ship it' }] })
  const scope: ScopeQuery = { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, workspaceRoot: work }
  const call = (name: string, args: unknown) => {
    const tool = kernel.list('tool').find(one => one.name === name)
    assert.ok(tool, name)
    return kernel.invokeTool(tool.id, args, scope)
  }
  const waiting = (): PermissionApproval[] =>
    [...(host.registry.get(FAKE_RUNTIME_ID, chat.id)?.approvals.values() ?? [])].filter((one): one is PermissionApproval => one.type === 'permission')
  const card = async (): Promise<PermissionApproval> => {
    const deadline = Date.now() + 5_000
    for (;;) {
      const [first] = waiting()
      if (first) return first
      if (Date.now() > deadline) throw new Error('no card')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const answer = (approval: PermissionApproval, optionId: string) =>
    host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, approvalId: approval.id, decision: { type: 'option', optionId } })
  const record = async (): Promise<ConsentRecordEntry[]> =>
    (await readFile(join(stateDir, 'consent', 'record.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as ConsentRecordEntry)
  return { host, work, ran, call, card, answer, record, waiting }
}

test('through the host: the card asks, From now on sets the project’s row, and the table and record show it', async (t) => {
  const d = await desk(t)
  const view = await d.host.call('consent/policy/read', { project: d.work })
  assert.deepEqual(view.rows.map(row => [row.action.id, row.mode, row.chosen]), [['release', 'ask', false], ['upload-testing', 'ask', false]])

  const first = d.call('upload', { build: '42' })
  const card = await d.card()
  assert.equal(card.asks, 'action')
  assert.equal(card.summary, 'Upload 42 to testing')
  assert.equal(card.step?.plugin, 'Shipper')
  assert.deepEqual(card.options.map(option => option.id), ['allow', 'standing', 'refuse'])
  assert.equal(d.ran.length, 0, 'nothing runs while the person decides')
  await d.answer(card, 'standing')
  assert.equal((await first).ok, true)
  assert.equal(d.ran[0]!.consent?.mode, 'act')

  const after = await d.host.call('consent/policy/read', { project: d.work })
  assert.deepEqual(after.rows.find(row => row.action.id === 'upload-testing')?.mode, 'act')
  // Now it goes ahead, recorded, and the result says it was the policy.
  const second = await d.call('upload', { build: '43' })
  assert.match(second.ok ? second.content.map(part => part.type === 'text' ? part.text : '').join('\n') : '', /Done under this project’s policy \(Act\)/)
  assert.equal(d.waiting().length, 0)
  const record = await d.record()
  assert.deepEqual(record.map(entry => [entry.sentence, entry.answer, entry.by, entry.fromNowOn ?? false]), [
    ['Upload 42 to testing', 'yes', 'person', true],
    ['Upload 43 to testing', 'yes', 'policy', false],
  ])
  assert.equal(record[0]!.project, d.work)
})

test('through the host: a refused step never runs, and a step with a short deadline is a no when nobody answers', async (t) => {
  const d = await desk(t)
  const refused = d.call('upload', { build: '1' })
  await d.answer(await d.card(), 'refuse')
  const result = await refused
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.error, /^Refused by the person: Upload 1 to testing/)
  assert.equal(d.ran.length, 0)

  const quick = await d.call('release', { build: '9', deadline: Date.now() + 300 })
  assert.match(quick.ok ? quick.content.map(part => part.type === 'text' ? part.text : '').join('') : quick.error, /^not released: No answer by .*, so it was not done: Release 9 to everyone\.$/)
  const record = await d.record()
  assert.deepEqual(record.map(entry => [entry.action, entry.answer, entry.by]), [['upload-testing', 'no', 'person'], ['release', 'no', 'deadline']])
})

test('through the host: the person sets a row, a lasting yes is refused where the action does not allow one, and a proposal waits', async (t) => {
  const d = await desk(t)
  const set = (action: string, mode: ConsentMode | null) => d.host.call('consent/policy/set', { project: d.work, plugin: 'shipper', action, mode })
  await assert.rejects(set('release', 'act'), /asked about every time/)
  assert.equal((await set('release', 'off')).rows.find(row => row.action.id === 'release')?.mode, 'off')
  const refused = await d.call('release', { build: '2' })
  assert.match(refused.ok ? refused.content.map(part => part.type === 'text' ? part.text : '').join('') : '', /set to Off/)
  assert.equal((await set('release', null)).rows.find(row => row.action.id === 'release')?.chosen, false, 'back to the plugin’s default')

  assert.equal((await d.host.call('consent/policy/propose', { project: d.work, plugin: 'shipper', action: 'release', mode: 'act' })).outcome, 'refused')
  const proposed = await d.host.call('consent/policy/propose', { project: d.work, plugin: 'shipper', action: 'upload-testing', mode: 'observe' })
  assert.equal(proposed.outcome, 'created')
  let row = (await d.host.call('consent/policy/read', { project: d.work })).rows.find(one => one.action.id === 'upload-testing')!
  assert.deepEqual([row.mode, row.proposed], ['ask', 'observe'], 'a proposal changes no mode')
  row = (await d.host.call('consent/policy/decline', { project: d.work, plugin: 'shipper', action: 'upload-testing' })).rows.find(one => one.action.id === 'upload-testing')!
  assert.deepEqual([row.mode, row.proposed], ['ask', undefined])
})
