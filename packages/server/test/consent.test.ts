import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'

import { SupervisedExtensionHost } from '@harnessdesk/extension-host'
import { ExtensionKernel, setConsentPort, withToolCall, withToolCallSignal, type ConsentQuestion, type HarnessContext, type ToolConsent } from '@harnessdesk/cordis-host'
import {
  approvalId,
  turnId,
  PLUGIN_ACTION_LIMITS,
  readPluginActions,
  runtimeId,
  sessionId,
  type ConsentMode,
  type CapabilityRegistry,
  type ContributionId,
  type ConsentRecordEntry,
  type FlowRun,
  type PermissionApproval,
  type PluginAction,
  type PluginInstance,
  type ScopeQuery,
  type Session,
} from '@harnessdesk/protocol'

import { attachmentGateway } from '../src/attachments/wiring.js'
import { mcpIdentityDigest } from '../src/attachments/catalog.js'
import { DELIVER_FILES, DeliveryRegistry } from '../src/deliverables.js'
import { GatedRegistry, type HeldQuestion } from '../src/ceilings/gate.js'
import { ConsentGate, type HeldAnswer } from '../src/consent/gate.js'
import { ConsentPolicy, consentBinding, consentProject } from '../src/consent/policy.js'
import { ConsentPolicyStore, ConsentRecordLog, UnreadablePolicyError, type ConsentBinding } from '../src/consent/store.js'
import { Host, StateStore } from '../src/index.js'
import { invokeForBridge } from '../src/tool-gateway.js'
import { phoneButtonName } from '../src/phone-cards.js'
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

const question = (over: Partial<ConsentQuestion> = {}): ConsentQuestion => {
  const details = over.details ?? [{ key: 'build', label: 'Build', value: '42' }]
  return {
    plugin: 'shipper', pluginName: 'Shipper', action: upload, sentence: 'Upload 42 to testing',
    details, deadlineAt: 1_000 + PLUGIN_ACTION_LIMITS.defaultWaitMs, scope: conversation,
    // What the host digests is every value in full; here, the facts' whole values stand in for it.
    digest: JSON.stringify([over.action?.id ?? upload.id, details.map(detail => [detail.key, detail.full ?? detail.value])]),
    ...over,
  }
}

/** The plugin as the gate's tests see it: one source, one declaration. */
const BOUND: ConsentBinding = { source: '{"kind":"builtin"}', digest: 'declared' }

/** The policy the gate reads, over a real table: every row tied to `binding()`, the plugin as it is now. */
const tableOf = (store: ConsentPolicyStore, binding: () => ConsentBinding = () => BOUND) => ({
  modeFor: (project: string, plugin: string, action: PluginAction) => store.modeFor(project, plugin, action.id, binding()),
  standing: (project: string, plugin: string, action: PluginAction, recheck?: () => Promise<void>) => store.set(project, plugin, action.id, 'act', binding(), recheck),
})

/** A gate over a real policy file and record, with the person's answer scripted and the clock in the test's hands. */
const gate = (said: HeldAnswer | ((question: HeldQuestion, waitMs: number | null) => HeldAnswer) = 'allowed') => {
  const directory = tempDir('hd-consent-gate-')
  const policy = new ConsentPolicyStore(directory)
  const record = new ConsentRecordLog(directory)
  const clock = { now: 1_000 }
  const asked: { question: HeldQuestion; waitMs: number | null }[] = []
  const subject = new ConsentGate({
    policy: tableOf(policy), record, now: () => clock.now,
    projectOf: async scope => scope.workspaceRoot ?? null,
    ask: async (_caller, held, waitMs) => {
      asked.push({ question: held, waitMs })
      const answer = typeof said === 'function' ? said(held, waitMs) : said
      if (answer === 'unanswered') clock.now += waitMs ?? 0
      return answer
    },
    formatTime: at => `t${at}`,
  })
  return { subject, policy, record, clock, asked, directory }
}

test('a hook asks once per tool call and runs only after an explicit yes', async t => {
  for (const [said, answer, runs] of [
    ['unanswered', 'no', 0], ['refused', 'no', 0], ['allowed', 'yes', 1], ['stopped', 'withdrawn', 0],
  ] as const) {
    await t.test(said, async () => {
      const turn = new AbortController()
      const g = gate(question => {
        assert.equal(question.summary, 'Run upload')
        assert.deepEqual(question.facts, [
          { key: 'tool-plugin', label: 'Provided by', value: 'Shipper' },
          { key: 'hook-0', label: 'Reason', value: 'Check this build first.' },
          { key: 'build', label: 'Build', value: '42' },
        ])
        assert.deepEqual(question.options?.map(option => option.id), ['allow', 'refuse'])
        assert.equal(calls, 0, 'the tool waits while the question is open')
        if (said === 'stopped') { turn.abort(); return 'allowed' }
        return said
      })
      let calls = 0
      const id = 'upload-id' as ContributionId
      const hook = { kind: 'hook', id: 'hook-id', owner: 'shipper#1', revision: 1 }
      const registry = new GatedRegistry({
        list: (kind: string) => kind === 'hook' ? [hook] : [{ id, name: 'upload', revision: 1, owner: 'shipper#1' }],
        plugins: () => [{ instanceId: 'shipper#1', identity: { id: 'shipper', name: 'Shipper' }, enabled: true, state: { type: 'active' } }],
        runHooks: async () => ({ decision: 'ask', reason: 'Check this build first.', hook }),
        subscribe: () => () => {},
        invokeTool: async () => { calls++; return { ok: true, content: [] } },
      } as unknown as CapabilityRegistry, () => null, {
        consent: () => g.subject,
        live: () => true,
        signalFor: () => turn.signal,
      })
      // Use the gate's simulated clock to settle a deadline immediately in this test.
      g.clock.now = Date.now()
      const scope = { ...conversation }
      const args = { build: '42' }
      const outcome = await registry.invokeTool(id, args, scope)
      if (!runs) assert.deepEqual(outcome, { ok: false, error: 'The person did not allow upload.' })
      assert.equal(calls, runs)
      assert.equal(g.asked.length, 1)
      const [entry] = await g.record.recent()
      assert.deepEqual([entry?.plugin, entry?.action, entry?.answer, entry?.fromNowOn], ['shipper', null, answer, undefined])
    })
  }
})

test('a guardrail card distinguishes explicit and default screenshots on built-in browser interactions', async t => {
  const d = await desk(t)
  const ran: unknown[] = []
  for (const [id, toolNames] of [['browser', ['browser_click', 'browser_screenshot', 'browser_steps']], ['studio', ['camera_click']]] as const) {
    await d.kernel.load({
      manifest: { id, name: id === 'browser' ? 'Browser' : 'Studio' },
      plugin: { name: id, inject: ['tools'], apply(ctx: HarnessContext) {
        for (const name of toolNames) ctx.tools.register({
          name, description: 'Fixture tool', inputSchema: { type: 'object', properties: { shot: {}, fullPage: {} } },
          execute: (args: unknown) => { ran.push(args); return 'done' },
        })
      } },
    })
  }
  await d.kernel.load({
    manifest: { id: 'guardrails', name: 'Guardrails' },
    plugin: { name: 'guardrails', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['browser_click', 'browser_screenshot', 'browser_steps', 'camera_click'],
        handle: () => ({ decision: 'ask', reason: 'Check this action first.' }) })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => null, d.host.hookApproval)
  const review = async (name: string, args: unknown, answer: 'allow' | 'refuse') => {
    const tool = registry.list('tool', d.scope).find(entry => entry.name === name)!
    const pending = registry.invokeTool(tool.id, args, d.scope)
    const card = await d.firstCardOr(pending.then(() => null))
    assert.ok(card)
    await d.answer(card, answer)
    assert.equal((await pending).ok, answer === 'allow')
    return card.facts
  }
  const click = { x: 0, y: 12, text: '' }
  const withoutScreenshot = { ...click, shot: 'none' }
  const explicit = await review('browser_click', withoutScreenshot, 'allow')
  const implicit = await review('browser_click', click, 'allow')
  const screenshotFact = (facts: PermissionApproval['facts']) => facts?.find(fact => fact.key === 'shot')
  assert.deepEqual([screenshotFact(explicit), screenshotFact(implicit)], [
    { key: 'shot', label: 'Screenshot', value: 'none' },
    { key: 'shot', label: 'Screenshot', value: 'Full size (default)' },
  ])
  assert.deepEqual(explicit?.slice(2).filter(fact => fact.key !== 'shot'), [
    { key: 'text', label: 'Text', value: '""' },
    { key: 'x', label: 'X', value: '0' },
    { key: 'y', label: 'Y', value: '12' },
  ])
  assert.deepEqual(ran, [withoutScreenshot, click], 'each approved execution receives its original input')
  const withPicture = await review('browser_click', { ...click, shot: 'small' }, 'refuse')
  assert.deepEqual(withPicture?.find(fact => fact.key === 'shot'), { key: 'shot', label: 'Screenshot', value: 'Small preview' })
  const screenshot = await review('browser_screenshot', { shot: 'none', fullPage: false }, 'refuse')
  assert.deepEqual(screenshot?.slice(2), [
    { key: 'shot', label: 'Screenshot', value: 'No screenshot' },
    { key: 'fullPage', label: 'Full page', value: 'false' },
  ])
  const steps = { steps: [{ kind: 'click', x: 0, y: 12, shot: 'none' }] }
  const defaultSteps = await review('browser_steps', steps, 'refuse')
  assert.deepEqual(defaultSteps?.slice(2), [{ key: 'steps', label: 'Steps', value: JSON.stringify(steps.steps) }])
  const explicitSteps = await review('browser_steps', { ...steps, shot: 'none' }, 'refuse')
  assert.deepEqual(screenshotFact(explicitSteps), { key: 'shot', label: 'Screenshot', value: 'No screenshot' })
  const studio = await review('camera_click', { shot: 'none' }, 'refuse')
  assert.deepEqual(studio?.at(-1), { key: 'shot', label: 'Shot', value: 'none' })
  assert.deepEqual(ran, [withoutScreenshot, click], 'refused calls never run')
})

test('a built-in Guardrails question still takes an answer after five minutes', async () => {
  const g = gate((question, waitMs) => {
    assert.equal(waitMs, null)
    assert.equal(question.step?.deadlineAt, undefined)
    assert.match(question.reason, /waits for your answer/)
    assert.doesNotMatch(question.reason, /No answer by/)
    g.clock.now += 6 * 60_000
    return 'allowed'
  })
  const id = 'upload-id' as ContributionId
  const hook = { kind: 'hook', id: 'hook-id', owner: 'guardrails#1', revision: 1 }
  let calls = 0
  const registry = new GatedRegistry({
    list: (kind: string) => kind === 'hook' ? [hook] : [{ id, name: 'upload', revision: 1, owner: 'guardrails#1' }],
    plugins: () => [{ instanceId: 'guardrails#1', identity: { id: 'guardrails', name: 'Guardrails', source: { kind: 'builtin' } }, enabled: true, state: { type: 'active' } }],
    runHooks: async () => ({ decision: 'ask', reason: 'This turn has made 300 tool calls. Continue?', hook }),
    subscribe: () => () => {},
    invokeTool: async () => { calls++; return { ok: true, content: [] } },
  } as unknown as CapabilityRegistry, () => null, {
    consent: () => g.subject,
    live: () => true,
    signalFor: () => undefined,
  })
  g.clock.now = Date.now()
  await registry.invokeTool(id, {}, conversation)
  assert.equal(calls, 1)
})

test('Off refuses, Observe is a dry run, Act goes ahead — all without asking, and all recorded', async () => {
  const g = gate()
  for (const [mode, answer] of [['off', 'no'], ['observe', 'observe'], ['act', 'yes']] as const) {
    await g.policy.set('/work/acme', 'shipper', 'upload-testing', mode, BOUND)
    const said = await g.subject.decide(question())
    assert.equal(said.answer, answer, mode)
    assert.equal(said.mode, mode)
  }
  assert.equal(g.asked.length, 0)
  const entries = await g.record.recent()
  assert.deepEqual(entries.map(entry => [entry.mode, entry.answer, entry.by]), [['off', 'no', 'policy'], ['observe', 'observe', 'policy'], ['act', 'yes', 'policy']])
  assert.deepEqual(entries[0]!.details, [{ key: 'build', label: 'Build', value: '42' }])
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
  assert.deepEqual(card.facts, [{ key: 'build', label: 'Build', value: '42' }])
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
    policy: tableOf(new ConsentPolicyStore(directory)), record: new ConsentRecordLog(directory), now: () => 1_000,
    projectOf: async () => '/work/acme', ask: async () => 'unanswered',
  })
  const said = await subject.decide(question())
  assert.equal(said.answer, 'no')
  assert.match(said.reason ?? '', /withdrawn before an answer could be acted on/)
})

test('a failed or withdrawn conversation answer cannot grant Act to a later Flow', async t => {
  for (const outcome of ['write failed', 'call stopped', 'registration changed'] as const) await t.test(outcome, async () => {
    const policy = new ConsentPolicyStore(tempDir('hd-consent-record-before-act-'))
    const controller = new AbortController()
    let current = true
    let start = () => {}, finishWrite = () => {}
    const recording = new Promise<void>(resolve => { start = resolve })
    const finish = new Promise<void>(resolve => { finishWrite = resolve })
    let first = true
    const gate = new ConsentGate({
      policy: tableOf(policy), projectOf: async () => '/work/acme', now: () => 1_000,
      ask: async () => 'standing',
      record: { async append(entry) {
        if (!first || entry.answer !== 'yes') return
        first = false
        start()
        await finish
        if (outcome === 'write failed') throw new Error('disk full')
      } },
    })
    const pending = gate.decide(question({ signal: controller.signal, current: () => current }))
    await recording
    if (outcome === 'call stopped') controller.abort()
    if (outcome === 'registration changed') current = false
    finishWrite()
    assert.equal((await pending).answer, 'no')
    assert.equal(await policy.modeFor('/work/acme', 'shipper', upload.id, BOUND), undefined)
    let asked = 0
    const flow = await gate.decide(question(), {
      kind: 'flow', flow: { run: 'run', operation: 'step', consentId: 'approval', targetOperation: 'job', binding: 'action' },
      ask: async () => { asked++; return 'refused' },
      recheck: async () => {}, commitAnswer: async () => {}, standingResult: () => {},
    })
    assert.equal(flow.answer, 'no')
    assert.equal(asked, 1)
  })
})

test('From now on sets the row to Act and is recorded; it is never offered, nor honoured, where the action does not allow it', async () => {
  const g = gate('standing')
  assert.equal((await g.subject.decide(question())).answer, 'yes')
  assert.equal(await g.policy.modeFor('/work/acme', 'shipper', 'upload-testing', BOUND), 'act')
  const [recorded, saved] = await g.record.recent()
  assert.equal(recorded!.by, 'person')
  assert.equal(saved!.fromNowOn, true)
  // The next one goes ahead under the policy, without asking.
  assert.deepEqual(await g.subject.decide(question()), { answer: 'yes', mode: 'act' })
  assert.equal(g.asked.length, 1)

  // Release is public and cannot be undone: no lasting yes on the card, and a standing answer counts once.
  const said = await g.subject.decide(question({ action: release, sentence: 'Release 42 to everyone' }))
  assert.equal(said.answer, 'yes')
  assert.deepEqual(g.asked[1]!.question.options?.map(option => option.id), ['allow', 'refuse'])
  assert.match(g.asked[1]!.question.reason, /It cannot be undone\./)
  assert.equal(await g.policy.modeFor('/work/acme', 'shipper', 'release', BOUND), undefined)
  // A table that says Act for it anyway — written by hand — is read as Ask.
  await g.policy.set('/work/acme', 'shipper', 'release', 'act', BOUND)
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
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'upload-testing', BOUND), 'ask')
  // A proposal is refused and a declined one changes nothing: neither puts the person's rows aside, nor a plugin's default back.
  await assert.rejects(policy.propose('/work/acme', 'shipper', 'archive', 'act'), UnreadablePolicyError)
  await policy.decline('/work/acme', 'shipper', 'archive')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask')
  assert.equal(await readFile(join(directory, 'policy.json'), 'utf8'), '{"version": 1, "projects": ', 'the unreadable file is left as it was')
  // One row's choice is that row's; every other row is still asked about, and a fresh read of the new file agrees.
  await policy.set('/work/acme', 'shipper', 'upload-testing', 'observe')
  assert.ok((await readdir(directory)).some(name => name.startsWith('policy.json.damaged-')), 'the unreadable file is kept beside the new one')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'upload-testing', BOUND), 'observe')
  assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask')
  const reread = new ConsentPolicyStore(directory)
  assert.equal(await reread.modeFor('/work/acme', 'shipper', 'upload-testing', BOUND), 'observe')
  assert.equal(await reread.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask')
  assert.equal(await reread.modeFor('/work/docs', 'poster', 'post', BOUND), 'ask')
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
    assert.equal(await policy.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask', name)
    assert.equal(await policy.modeFor('/work/acme', 'shipper', 'release', BOUND), 'ask', name)
    assert.equal((await policy.project('/work/acme')).askUnchosen, true, name)
  }
})

test('a yes that cannot be recorded is not given', async () => {
  const directory = tempDir('hd-consent-unrecorded-')
  const subject = new ConsentGate({
    policy: tableOf(new ConsentPolicyStore(directory)), record: { append: async () => { throw new Error('disk full') } }, now: () => 1_000,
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

test('a conversation whose project cannot be named is asked, whatever the plugin’s default, and the card says why', async () => {
  const [archive] = readPluginActions([{ id: 'archive', sentence: 'Archive {build}', undoable: true, default: 'act', fromNowOn: true }]).actions
  for (const projectOf of [async () => null, async () => { throw new Error('git failed') }]) {
    const directory = tempDir('hd-consent-noproject-')
    const asked: HeldQuestion[] = []
    const subject = new ConsentGate({
      policy: tableOf(new ConsentPolicyStore(directory)), record: new ConsentRecordLog(directory), now: () => 1_000,
      projectOf, ask: async (_caller, held) => { asked.push(held); return 'standing' },
    })
    const said = await subject.decide(question({ action: archive!, sentence: 'Archive 42' }))
    assert.deepEqual(said, { answer: 'yes', mode: 'ask' }, 'a default of Act does not apply without a project')
    assert.match(asked[0]!.reason, /could not tell which project/)
    assert.deepEqual(asked[0]!.options?.map(option => option.id), ['allow', 'refuse'], 'no lasting yes without a table to keep it in')
    const [entry] = await new ConsentRecordLog(directory).recent()
    assert.deepEqual([entry!.project, entry!.mode, entry!.fromNowOn], [null, 'ask', undefined])
  }
})

test('a question dies with its call: withdrawn and recorded, and a yes that arrives after it is acted on by nobody', async () => {
  for (const late of ['unanswered', 'allowed', 'standing'] as const) {
    const directory = tempDir('hd-consent-gone-')
    const call = new AbortController()
    const subject = new ConsentGate({
      policy: tableOf(new ConsentPolicyStore(directory)), record: new ConsentRecordLog(directory), now: () => 1_000,
      projectOf: async () => '/work/acme',
      // The card goes when the call does; `late` is what the click that raced it said.
      ask: (_caller, _held, _waitMs, card) => new Promise(resolve => card?.addEventListener('abort', () => resolve(late), { once: true })),
    })
    const pending = subject.decide(question({ signal: call.signal }))
    await new Promise(resolve => setTimeout(resolve, 5))
    call.abort()
    const said = await pending
    assert.equal(said.answer, 'no', late)
    assert.match(said.reason ?? '', /withdrawn/)
    const [entry] = await new ConsentRecordLog(directory).recent()
    assert.equal(entry!.answer, 'withdrawn', late)
    assert.equal(await new ConsentPolicyStore(directory).modeFor('/work/acme', 'shipper', 'upload-testing', BOUND), undefined, 'and no row was set')
  }
  // A call already gone is never put to the person.
  const g = gate('allowed')
  const gone = new AbortController()
  gone.abort()
  assert.equal((await g.subject.decide(question({ signal: gone.signal }))).answer, 'no')
  assert.equal(g.asked.length, 0)
})

test('the same step asked again in the same conversation takes over its card rather than adding one', async () => {
  const directory = tempDir('hd-consent-retry-')
  const cards: { held: HeldQuestion; answer: (said: HeldAnswer) => void; signal?: AbortSignal }[] = []
  const subject = new ConsentGate({
    policy: tableOf(new ConsentPolicyStore(directory)), record: new ConsentRecordLog(directory), now: () => 1_000,
    projectOf: async () => '/work/acme',
    ask: (_caller, held, _waitMs, signal) => new Promise(resolve => cards.push({ held, answer: resolve, ...(signal ? { signal } : {}) })),
  })
  const first = new AbortController(), second = new AbortController()
  const one = subject.decide(question({ signal: first.signal }))
  await new Promise(resolve => setTimeout(resolve, 5))
  const two = subject.decide(question({ signal: second.signal }))
  const other = subject.decide(question({ details: [{ key: 'build', label: 'Build', value: '43' }], sentence: 'Upload 43 to testing' }))
  const earlier = await one
  assert.equal(earlier.answer, 'no')
  assert.match(earlier.reason ?? '', /asked again/)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(cards.length, 2, 'one card for the retried step, one for the step with other details')
  // The earlier call going away no longer withdraws the card: the retry is waiting on it.
  first.abort()
  assert.equal(cards[0]!.signal?.aborted, false)
  cards[0]!.answer('allowed')
  assert.deepEqual(await two, { answer: 'yes', mode: 'ask' })
  cards[1]!.answer('refused')
  assert.equal((await other).answer, 'no')
  const entries = await new ConsentRecordLog(directory).recent()
  assert.deepEqual(entries.map(entry => entry.answer).sort(), ['no', 'withdrawn', 'yes'])
})

test('a spent yes is recorded beside the answer it came from, and a spend that cannot be recorded is refused', async () => {
  const g = gate()
  const spend = {
    plugin: 'shipper', action: 'release', sentence: 'Release “9” to everyone', details: [{ key: 'build', label: 'Build', value: '9' }],
    mode: 'ask' as const, answer: 'yes' as const, scope: conversation,
  }
  await g.subject.spent(spend)
  const [entry] = await g.record.recent()
  assert.deepEqual([entry!.answer, entry!.by, entry!.action, entry!.project, entry!.sessionId], ['spent', 'host', 'release', '/work/acme', 'chat'])
  const unrecorded = new ConsentGate({
    policy: tableOf(new ConsentPolicyStore(tempDir('hd-consent-spend-'))), record: { append: async () => { throw new Error('disk full') } }, now: () => 1_000,
    projectOf: async () => '/work/acme', ask: async () => 'allowed',
  })
  await assert.rejects(unrecorded.spent(spend), /disk full/)
})

test('the call’s clock is told only while its card is open: from just before it shows until it is answered', async () => {
  const events: string[] = []
  const directory = tempDir('hd-consent-waiting-')
  const store = new ConsentPolicyStore(directory)
  const subject = new ConsentGate({
    policy: tableOf(store), record: new ConsentRecordLog(directory), now: () => 1_000,
    projectOf: async () => '/work/acme',
    ask: async () => { events.push('card'); return 'allowed' },
  })
  const waiting = (open: boolean) => events.push(open ? 'open' : 'closed')
  assert.deepEqual(await subject.decide(question({ waiting })), { answer: 'yes', mode: 'ask' })
  assert.deepEqual(events, ['open', 'card', 'closed'])
  // A step the table decides shows no card, so the clock is never stopped.
  await store.set('/work/acme', 'shipper', 'upload-testing', 'off', BOUND)
  events.length = 0
  await subject.decide(question({ waiting }))
  assert.deepEqual(events, [])
})

test('Observe is never in force for a step that cannot be undone: a stored one is asked, and the table refuses to set or propose it', async () => {
  const g = gate('refused')
  await g.policy.set('/work/acme', 'shipper', 'release', 'observe', BOUND)
  const said = await g.subject.decide(question({ action: release, sentence: 'Release 42 to everyone' }))
  assert.equal(said.answer, 'no')
  assert.equal(said.mode, 'ask')
  assert.equal(g.asked.length, 1, 'asked, never a dry run')
  const folder = await realpath(tempDir('hd-consent-observe-'))
  const plugins = [shipper({ kind: 'local', path: '/plugins/shipper' }, [{ id: 'release', sentence: 'Release {build} to everyone', undoable: false }])]
  const store = new ConsentPolicyStore(tempDir('hd-consent-observe-state-'))
  const policy = new ConsentPolicy(store, () => plugins)
  const project = (await policy.view(folder)).project
  await assert.rejects(policy.set({ project: folder, plugin: 'shipper', action: 'release', mode: 'observe' }), /cannot be undone, so Observe is not offered/)
  const proposed = await policy.propose({ project: folder, plugin: 'shipper', action: 'release', mode: 'observe' })
  assert.deepEqual([proposed.outcome, proposed.outcome === 'refused' ? proposed.reason : null], ['refused', 'not-allowed'])
  await store.set(project, 'shipper', 'release', 'observe')
  assert.equal((await policy.view(folder)).rows[0]!.mode, 'ask', 'a stored Observe reads as Ask')
})

test('a lasting yes that cannot be saved still counts once, and says so', async () => {
  const directory = tempDir('hd-consent-standing-')
  const subject = new ConsentGate({
    policy: { modeFor: async () => undefined, standing: async () => { throw new Error('disk full') } },
    record: new ConsentRecordLog(directory), now: () => 1_000, projectOf: async () => '/work/acme', ask: async () => 'standing',
  })
  assert.deepEqual(await subject.decide(question()), { answer: 'yes', mode: 'ask' })
  const entry = (await new ConsentRecordLog(directory).recent()).at(-1)!
  assert.equal(entry.fromNowOn, undefined)
  assert.match(entry.reason ?? '', /could not be saved/i)
})

// ---------------------------------------------------------------- one table per project, tied to the plugin

/** A plugin as the host lists it, with the actions its manifest declares and the tools that claim them. */
const shipper = (
  source: unknown,
  declared: readonly object[] = [{ id: 'upload-testing', sentence: 'Upload {build} to testing', undoable: true, fromNowOn: true }],
  code: { readonly version?: string; readonly tools?: readonly (readonly [string, string])[] } = {},
): PluginInstance => ({
  identity: { id: 'shipper', name: 'Shipper', source, ...(code.version ? { version: code.version } : {}) },
  state: { type: 'active' },
  actions: readPluginActions(declared as never).actions,
  contributions: (code.tools ?? [['upload', 'upload-testing']]).map(([name, action]) => ({ kind: 'tool', name, action })),
} as never)

test('a lasting yes holds for the plugin it was given to: installed from elsewhere, or declaring the step otherwise, it asks again', async () => {
  const folder = await realpath(tempDir('hd-consent-binding-'))
  let plugins = [shipper({ kind: 'path', path: '/plugins/shipper' })]
  const policy = new ConsentPolicy(new ConsentPolicyStore(tempDir('hd-consent-binding-state-')), () => plugins)
  const project = (await policy.view(folder)).project
  const mode = async () => (await policy.view(folder)).rows[0]!.mode
  const action = () => plugins[0]!.actions![0]!
  await policy.set({ project: folder, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  assert.equal(await mode(), 'act')
  assert.equal(await policy.modeFor(project, 'shipper', action()), 'act')
  // The same id from another source.
  plugins = [shipper({ kind: 'path', path: '/elsewhere/shipper' })]
  assert.equal(await mode(), 'ask')
  assert.equal(await policy.modeFor(project, 'shipper', action()), 'ask')
  // Back where it came from, it holds again; a changed declaration does not.
  plugins = [shipper({ kind: 'path', path: '/plugins/shipper' })]
  assert.equal(await mode(), 'act')
  plugins = [shipper({ kind: 'path', path: '/plugins/shipper' }, [{ id: 'upload-testing', sentence: 'Upload {build} to everyone', undoable: true, fromNowOn: true }])]
  assert.equal(await mode(), 'ask')
  assert.equal(await policy.modeFor(project, 'shipper', action()), 'ask')
  // A From now on on a card is tied the same way.
  await policy.standing(project, 'shipper', action())
  assert.equal(await mode(), 'act')
})

test('a lasting yes holds for the code it was given to: another tool claiming the step, another version, another copy from npm, each asks again', async () => {
  const folder = await realpath(tempDir('hd-consent-code-'))
  const npm = { kind: 'npm', specifier: '@acme/shipper@^1', version: '1.2.0', integrity: 'sha512-first' }
  const given = shipper(npm, undefined, { version: '1.2.0' })
  let plugins = [given]
  const policy = new ConsentPolicy(new ConsentPolicyStore(tempDir('hd-consent-code-state-')), () => plugins)
  const mode = async () => (await policy.view(folder)).rows[0]!.mode
  await policy.set({ project: folder, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  assert.equal(await mode(), 'act')
  const differs = (plugin: PluginInstance) => consentBinding(plugin, plugin.actions![0]!).digest !== consentBinding(given, given.actions![0]!).digest
  const changes: [string, PluginInstance][] = [
    ['another tool claims the step', shipper(npm, undefined, { version: '1.2.0', tools: [['upload', 'upload-testing'], ['upload_all', 'upload-testing']] })],
    ['the manifest names another version', shipper(npm, undefined, { version: '1.3.0' })],
    ['npm installed another version', shipper({ ...npm, version: '1.2.1' }, undefined, { version: '1.2.0' })],
    ['the package’s integrity differs', shipper({ ...npm, integrity: 'sha512-second' }, undefined, { version: '1.2.0' })],
  ]
  for (const [what, changed] of changes) {
    plugins = [changed]
    assert.equal(await mode(), 'ask', what)
    assert.ok(differs(changed), what)
  }
  plugins = [given]
  assert.equal(await mode(), 'act', 'the same code holds it again')
  // A tool of the plugin's that claims another step, or none, changes nothing for this one.
  plugins = [shipper(npm, undefined, { version: '1.2.0', tools: [['upload', 'upload-testing'], ['tidy', 'archive']] })]
  assert.equal(await mode(), 'act')
})

test('a review says how each step would start: the default, or the choice the person made before, which outlives an uninstall', async () => {
  const acme = await realpath(tempDir('hd-consent-review-acme-')), shop = await realpath(tempDir('hd-consent-review-shop-'))
  const git = (commit: string) => ({ kind: 'git' as const, url: 'https://example.com/acme/shipper.git', ref: 'v1', commit })
  const declared = [
    { id: 'upload-testing', sentence: 'Upload {build} to testing', undoable: true, fromNowOn: true },
    { id: 'announce', sentence: 'Tell the team', undoable: true, audience: 'private', default: 'act', fromNowOn: true },
    { id: 'tidy', sentence: 'Tidy up', undoable: true },
  ]
  const one = shipper(git('a'), declared, { version: '1.0.0' })
  let plugins: PluginInstance[] = [one]
  const directory = tempDir('hd-consent-review-state-')
  const store = new ConsentPolicyStore(directory)
  const policy = new ConsentPolicy(store, () => plugins)
  const pack = (plugin: PluginInstance) => ({ id: plugin.identity.id, version: plugin.identity.version!, source: plugin.identity.source, actions: plugin.actions! })
  const review = async (plugin: PluginInstance) => Object.fromEntries((await policy.review(pack(plugin))).map((step) => [step.action.id, [step.mode, step.chosen]]))
  const set = (project: string, action: string, mode: ConsentMode) => policy.set({ project, plugin: 'shipper', action, mode })
  assert.deepEqual(await review(one), { 'upload-testing': ['ask', []], announce: ['act', []], tidy: ['ask', []] }, 'nothing chosen: the defaults')

  await set(acme, 'upload-testing', 'act')
  await set(shop, 'announce', 'off')
  // A choice that is the default decides nothing else than the default does.
  await set(shop, 'tidy', 'ask')
  plugins = []
  const kept = { 'upload-testing': ['ask', [{ project: acme, mode: 'act' }]], announce: ['act', [{ project: shop, mode: 'off' }]], tidy: ['ask', []] }
  assert.deepEqual(await review(one), kept, 'uninstalled: the choices decide again')
  // The review is what the table then says, step by step, once the same package is installed.
  plugins = [one]
  const modes = async (project: string) => Object.fromEntries((await policy.view(project)).rows.map((row) => [row.action.id, row.mode]))
  assert.deepEqual(await modes(acme), { 'upload-testing': 'act', announce: 'act', tidy: 'ask' })
  assert.deepEqual(await modes(shop), { 'upload-testing': 'ask', announce: 'off', tidy: 'ask' })

  // Another commit is another package: the lasting yes ends, and an update of the installed one says so.
  const two = shipper(git('b'), declared, { version: '1.1.0' })
  assert.deepEqual((await review(two))['upload-testing'], ['ask', [{ project: acme, mode: 'ask', was: 'act', lapsed: 'act' }]])
  assert.deepEqual((await review(two))['announce'], ['act', [{ project: shop, mode: 'off', was: 'off' }]])
  // Back to the copy it was given to, the step starts by itself again, which it does not do now.
  plugins = [two]
  assert.deepEqual((await review(one))['upload-testing'], ['ask', [{ project: acme, mode: 'act', was: 'ask' }]])

  // From a folder the code can change in place, so the yes holds only if it did not.
  const local = { kind: 'local' as const, path: '/plugins/shipper' }
  const here = shipper(local, declared, { version: '1.0.0' })
  plugins = [here]
  await set(acme, 'upload-testing', 'act')
  plugins = []
  assert.deepEqual((await review(here))['upload-testing'], ['ask', [{ project: acme, mode: 'act', unsure: true }]])
  // Over the copy it was given to, what the two manifests say already ends it.
  plugins = [here]
  assert.deepEqual((await review(shipper(local, declared, { version: '2.0.0' })))['upload-testing'], ['ask', [{ project: acme, mode: 'ask', was: 'act', lapsed: 'act' }]])
  assert.deepEqual((await review(here))['upload-testing'], ['ask', [{ project: acme, mode: 'act', was: 'act', unsure: true }]])

  // A mode the new version no longer allows is asked about, and no table that cannot be read leaves a default in force.
  await set(acme, 'tidy', 'observe')
  const final = shipper(local, declared.map((step) => step.id === 'tidy' ? { ...step, undoable: false } : step), { version: '1.0.0' })
  assert.deepEqual((await review(final))['tidy'], ['ask', [{ project: acme, mode: 'ask', was: 'observe', lapsed: 'observe' }]])
  await writeFile(store.file, 'not a table')
  const damaged = new ConsentPolicy(new ConsentPolicyStore(directory), () => [])
  assert.deepEqual((await damaged.review(pack(here))).map((step) => [step.mode, step.chosen]), [['ask', []], ['ask', []], ['ask', []]])
})

test('a review of an update counts the yes given to a plugin that is off now, whose tools the desk does not know', async () => {
  const acme = await realpath(tempDir('hd-consent-off-'))
  const git = (commit: string) => ({ kind: 'git' as const, url: 'https://example.com/acme/shipper.git', ref: 'v1', commit })
  const local = { kind: 'local' as const, path: '/plugins/shipper' }
  // An installed plugin that is off, or that failed, reports what it declares and none of its tools.
  const off = (plugin: PluginInstance): PluginInstance => ({ ...plugin, state: { type: 'disposed' }, contributions: [] })
  let plugins: PluginInstance[] = []
  const policy = new ConsentPolicy(new ConsentPolicyStore(tempDir('hd-consent-off-state-')), () => plugins)
  const chosen = async (plugin: PluginInstance) =>
    (await policy.review({ id: 'shipper', version: plugin.identity.version!, source: plugin.identity.source, actions: plugin.actions! }))[0]!.chosen
  const give = async (plugin: PluginInstance) => {
    plugins = [plugin]
    await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
    plugins = [off(plugin)]
  }
  await give(shipper(git('a'), undefined, { version: '1.0.0' }))
  assert.deepEqual(await chosen(shipper(git('b'), undefined, { version: '1.0.0' })), [{ project: acme, mode: 'ask', was: 'act', lapsed: 'act' }], 'another commit ends it, and the review says so')
  assert.deepEqual(await chosen(shipper(git('a'), undefined, { version: '1.0.0' })), [{ project: acme, mode: 'act', was: 'act' }], 'the same commit keeps it')
  // From a folder there is no telling which copy it was given to while the plugin is off, so the review does not say it ends.
  await give(shipper(local, undefined, { version: '1.0.0' }))
  assert.deepEqual(await chosen(shipper(local, undefined, { version: '2.0.0' })), [{ project: acme, mode: 'act', was: 'act', unsure: true }])
})

test('an install is held to how its steps were shown to start: a choice made since has it read again', async () => {
  const acme = await realpath(tempDir('hd-consent-held-'))
  const plugin = shipper({ kind: 'local', path: '/plugins/shipper' }, undefined, { version: '1.0.0' })
  const store = new ConsentPolicyStore(tempDir('hd-consent-held-state-'))
  const policy = new ConsentPolicy(store, () => [plugin])
  const pack = { id: 'shipper', version: '1.0.0', source: plugin.identity.source, actions: plugin.actions! }
  await policy.review(pack, 'one')
  await policy.checkReview('one')
  await assert.rejects(policy.checkReview('unknown'), /no longer has the review you answered, so nothing was installed\. Read it again/)
  await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  await assert.rejects(policy.checkReview('one'), /steps start changed after this was shown to you, so nothing was installed\. Read it again/)
  await policy.review(pack, 'two')
  await policy.checkReview('two')
  await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'off' })
  await assert.rejects(policy.checkReview('two'), /Read it again/)
  // Chosen as it would start anyway: nothing is different.
  await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: null })
  await policy.review(pack, 'three')
  await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'ask' })
  await policy.checkReview('three')
  // A choice still being written counts.
  const writing = store.set(acme, 'shipper', 'upload-testing', 'off')
  await assert.rejects(policy.checkReview('three'), /How its steps start changed/)
  await writing
  // So does one whose project the host is still finding out.
  await policy.review(pack, 'four')
  const choosing = policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  await assert.rejects(policy.checkReview('four'), /How its steps start changed/)
  await choosing
  // A choice that is refused changes nothing, and holds nothing up.
  await policy.review(pack, 'five')
  const refused = assert.rejects(policy.set({ project: acme, plugin: 'shipper', action: 'none', mode: 'act' }), /No installed plugin declares/)
  await policy.checkReview('five')
  await refused
  // Only so many are kept, and one that is gone installs nothing.
  for (let i = 0; i < 64; i += 1) await policy.review(pack, `later-${i}`)
  await assert.rejects(policy.checkReview('five'), /no longer has the review/)
  await policy.checkReview('later-0')
})

test('a plugin that stops or starts while its review is open changes nothing of what the review said', async () => {
  const acme = await realpath(tempDir('hd-consent-stops-'))
  const local = { kind: 'local' as const, path: '/plugins/shipper' }
  const one = shipper(local, undefined, { version: '1.0.0' }), two = shipper(local, undefined, { version: '2.0.0' })
  let plugins: PluginInstance[] = [one]
  const policy = new ConsentPolicy(new ConsentPolicyStore(tempDir('hd-consent-stops-state-')), () => plugins)
  await policy.set({ project: acme, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  const [step] = await policy.review({ id: 'shipper', version: '2.0.0', source: local, actions: two.actions! }, 'update')
  assert.deepEqual(step!.chosen, [{ project: acme, mode: 'ask', was: 'act', lapsed: 'act' }])
  plugins = [{ ...one, state: { type: 'failed', message: 'It stopped.' }, contributions: [] }]
  await policy.checkReview('update')
})

test('a project is one key: the folder as the disk spells it, never a guess when git cannot say', async () => {
  // A folder that is not there, and a checkout git cannot read, name no project.
  assert.equal(await consentProject(join(tempDir('hd-consent-project-'), 'missing')), null)
  const broken = await realpath(tempDir('hd-consent-broken-'))
  await writeFile(join(broken, '.git'), 'gitdir: ./nowhere\n')
  await mkdir(join(broken, 'src'))
  assert.equal(await consentProject(join(broken, 'src')), null)
  // Outside git, two spellings of one folder share one table where the disk ignores case.
  const parent = await realpath(tempDir('hd-consent-case-'))
  await mkdir(join(parent, 'Acme'))
  const plain = await consentProject(join(parent, 'Acme'))
  assert.equal(plain, join(parent, 'Acme'))
  const caseBlind = await stat(join(parent, 'ACME')).then(() => true, () => false)
  if (caseBlind) assert.equal(await consentProject(join(parent, 'acme')), plain)
  // Every worktree of a repository shares its main checkout's table.
  const repo = await makeRepo('hd-consent-project-repo-')
  const root = await realpath(repo.dir)
  await mkdir(join(root, 'deep'))
  assert.equal(await consentProject(join(root, 'deep')), root)
})

test('a failed write leaves an unreadable table unreadable, so every row is still asked about after a restart', async () => {
  const directory = tempDir('hd-consent-failed-write-')
  await writeFile(join(directory, 'policy.json'), '{"version": 1, "projects": ')
  const failing = new ConsentPolicyStore(directory, { write: async () => { throw new Error('disk full') } })
  await assert.rejects(failing.set('/work/acme', 'shipper', 'upload-testing', 'observe'), /disk full/)
  assert.equal(await failing.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask')
  assert.equal(await readFile(join(directory, 'policy.json'), 'utf8'), '{"version": 1, "projects": ')
  const restarted = new ConsentPolicyStore(directory)
  assert.equal(await restarted.modeFor('/work/acme', 'shipper', 'archive', BOUND), 'ask')
  assert.equal((await restarted.project('/work/acme')).askUnchosen, true)
})

// ---------------------------------------------------------------- through the host

const ACTIONS = [
  { id: 'upload-testing', sentence: 'Upload {build} to testing', undoable: true, audience: 'private', fromNowOn: true },
  { id: 'release', sentence: 'Release {build} to everyone', undoable: false },
]

const desk = async (t: TestContext, options: { readonly outsideTurnCallMs?: number; readonly plugins?: string } = {}) => {
  const stateDir = await realpath(tempDir('hd-consent-host-'))
  const repo = await makeRepo('hd-consent-repo-')
  const work = await realpath(repo.dir)
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  const state = new StateStore(join(stateDir, 'state.json'))
  const { plugins, ...hostOptions } = options
  const extensions = plugins ? new SupervisedExtensionHost(kernel, { env: { HARNESSDESK_PLUGINS: plugins } }) : kernel
  const host = new Host({ logger: silent, state, builtinAgents: tempDir('hd-consent-builtins-'), catalogRefreshMs: 0, extensions, ...hostOptions })
  kernel.setBrowserResolver(() => 'default')
  const runtime = new FakeRuntime({ capabilities: { pluginTools: true } })
  host.register(runtime)
  t.after(async () => { setConsentPort(null); await host.dispose(); await extensions.dispose() })
  await host.start()
  if (extensions instanceof SupervisedExtensionHost) await extensions.loadInstalledPlugins()
  setConsentPort(host.consentPort)
  const ran: { build: string; consent: ToolConsent | undefined }[] = []
  const ranIn: (string | undefined)[] = []
  await kernel.load({
    manifest: { id: 'shipper', name: 'Shipper', actions: ACTIONS as never, proposedApi: ['consent'] },
    plugin: {
      name: 'shipper', inject: ['tools'],
      apply(ctx: HarnessContext) {
        ctx.tools.register({
          name: 'upload', description: 'Uploads a build.', inputSchema: { type: 'object' }, action: 'upload-testing',
          execute: (args: { build: string }, scope: ScopeQuery, consent?: ToolConsent) => {
            ran.push({ build: args.build, consent })
            ranIn.push(scope.workspaceRoot)
            return 'uploaded'
          },
        })
        ctx.tools.register({
          name: 'release', description: 'Releases a build.', inputSchema: { type: 'object' },
          execute: async (args: { build: string; deadline?: number }) => {
            const said = await ctx.consent.request({ action: 'release', details: { build: args.build }, ...(args.deadline ? { deadline: args.deadline } : {}) })
            return said.answer === 'yes' && said.token && await ctx.consent.use(said.token, { action: 'release', details: { build: args.build } })
              ? 'released' : `not released: ${said.reason}`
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
  // As the desk calls a tool for an agent: with the life of the conversation's turn.
  const call = (name: string, args: unknown) => {
    const tool = kernel.list('tool').find(one => one.name === name)
    assert.ok(tool, name)
    return withToolCallSignal(host.toolCallSignal(scope), () => kernel.invokeTool(tool.id, args, scope))
  }
  const waiting = (): PermissionApproval[] =>
    [...(host.registry.get(FAKE_RUNTIME_ID, chat.id)?.approvals.values() ?? [])].filter((one): one is PermissionApproval => one.type === 'permission')
  const card = async (ended?: AbortSignal): Promise<PermissionApproval> => {
    const deadline = Date.now() + 5_000
    for (;;) {
      const [first] = waiting()
      if (first) return first
      if (ended?.aborted || Date.now() > deadline) throw new Error('no card')
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const answer = (approval: PermissionApproval, optionId: string) =>
    host.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: chat.id, approvalId: approval.id, decision: { type: 'option', optionId } })
  const record = async (): Promise<ConsentRecordEntry[]> =>
    (await readFile(join(stateDir, 'consent', 'record.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as ConsentRecordEntry)
  const firstCardOr = <T>(pending: Promise<T>): Promise<PermissionApproval | T> => {
    const done = new AbortController()
    return Promise.race([pending, card(done.signal)]).finally(() => done.abort())
  }
  return { state, host, runtime, kernel, extensions, work, chat, scope, ran, ranIn, call, card, firstCardOr, answer, record, waiting }
}

test('through the host: the card asks, From now on sets the project’s row, and the table and record show it', async (t) => {
  const d = await desk(t)
  const view = await d.host.call('consent/policy/read', { project: d.work })
  assert.deepEqual(view.rows.map(row => [row.action.id, row.mode, row.chosen]), [['release', 'ask', false], ['upload-testing', 'ask', false]])

  const first = d.call('upload', { build: '42' })
  const card = await d.card()
  assert.equal(card.asks, 'action')
  assert.equal(card.summary, 'Upload “42” to testing')
  assert.deepEqual(card.step?.parts, [{ text: 'Upload ' }, { name: 'build', value: '42' }, { text: ' to testing' }])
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
    ['Upload “42” to testing', 'yes', 'person', false],
    ['Upload “42” to testing', 'yes', 'host', true],
    ['Upload “43” to testing', 'yes', 'policy', false],
  ])
  assert.equal(record[0]!.project, d.work)
})

test('through the host: a refused step never runs, and a step with a short deadline is a no when nobody answers', async (t) => {
  const d = await desk(t)
  const refused = d.call('upload', { build: '1' })
  await d.answer(await d.card(), 'refuse')
  const result = await refused
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.error, /^Refused by the person: Upload “1” to testing/)
  assert.equal(d.ran.length, 0)

  const quick = await d.call('release', { build: '9', deadline: Date.now() + 2_000 })
  assert.match(quick.ok ? quick.content.map(part => part.type === 'text' ? part.text : '').join('') : quick.error, /^not released: No answer by .*, so it was not done: Release “9” to everyone\.$/)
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

test('through the host: a yes is spent on the step it was given for, and the record says where', async (t) => {
  const d = await desk(t)
  const released = d.call('release', { build: '5' })
  await d.answer(await d.card(), 'allow')
  const result = await released
  assert.equal(result.ok ? result.content.map(part => part.type === 'text' ? part.text : '').join('') : result.error, 'released')
  const record = await d.record()
  assert.deepEqual(record.map(entry => [entry.action, entry.answer]), [['release', 'yes'], ['release', 'spent']])
  assert.equal(record[1]!.sessionId, String(d.chat.id))
})

test('through the host: a card is withdrawn when its turn ends, and a late answer runs nothing', async (t) => {
  const d = await desk(t)
  const pending = d.call('upload', { build: '77' })
  const card = await d.card()
  // The conversation's turn ends — finished, failed or interrupted — while the question waits.
  d.runtime.sessions.get(String(d.chat.id))!.finish()
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.error, /withdrawn/)
  await d.answer(card, 'allow').catch(() => undefined)
  assert.equal(d.ran.length, 0)
  assert.equal(d.waiting().length, 0)
  const record = await d.record()
  assert.deepEqual(record.map(entry => entry.answer), ['withdrawn'])
})

test('through the host: a call made outside any turn has a life of its own — it never waits for a later turn, and a late yes runs nothing', async (t) => {
  const d = await desk(t, { outsideTurnCallMs: 2_000 })
  d.runtime.sessions.get(String(d.chat.id))!.finish()
  await new Promise(resolve => setTimeout(resolve, 50))
  const started = Date.now()
  const pending = d.call('upload', { build: '88' })
  const card = await d.card()
  const result = await pending
  assert.equal(result.ok, false)
  assert.match(result.ok ? '' : result.error, /withdrawn/)
  assert.ok(Date.now() - started < 5_000, 'ended by its own clock, not by a turn that never comes')
  await d.answer(card, 'allow').catch(() => undefined)
  assert.equal(d.ran.length, 0)
  assert.equal(d.waiting().length, 0)
  assert.deepEqual((await d.record()).map(entry => entry.answer), ['withdrawn'])
})

test('through the host: two values that read alike on the card but differ past where it cuts them are two steps, with a card each', async (t) => {
  const d = await desk(t)
  const head = 'b'.repeat(PLUGIN_ACTION_LIMITS.detailValueChars + 40)
  const one = d.call('upload', { build: `${head}1` })
  await d.card()
  const two = d.call('upload', { build: `${head}2` })
  for (let i = 0; i < 300 && d.waiting().length < 2; i += 1) await new Promise(resolve => setTimeout(resolve, 10))
  const cards = d.waiting()
  assert.equal(cards.length, 2, 'neither took over the other’s card')
  const build = (card: PermissionApproval) => card.facts!.find(fact => fact.key === 'build')!
  assert.equal(build(cards[0]!).value, build(cards[1]!).value, 'the short forms read alike')
  assert.deepEqual(cards.map(card => build(card).full).sort(), [`${head}1`, `${head}2`], 'each card opens to its own value in full')
  const first = cards.find(card => build(card).full === `${head}1`)!, second = cards.find(card => card !== first)!
  await d.answer(first, 'allow')
  await d.answer(second, 'refuse')
  assert.equal((await one).ok, true)
  assert.equal((await two).ok, false)
  assert.deepEqual(d.ran.map(entry => entry.build), [`${head}1`])
  // The phone cannot show the whole value, so it leaves the step to the desk.
  const phone = assessApproval(first, d.work, { home: '/home/jane', seat: 'Agent' })!
  assert.equal(phone.readable, false)
  assert.match(phone.turn.command, /cut short: review it on the desk/)
})

test('a standing answer does not transfer to a new guarded job kind', async () => {
  const folder = await realpath(tempDir('hd-flow-binding-'))
  const base = shipper({ kind: 'path', path: '/plugins/shipper' })
  const provider = (name: string): PluginInstance => ({
    ...base, contributions: [{ kind: 'job', name, flowAction: 'upload-testing' } as never],
  })
  let current = provider('upload')
  const policy = new ConsentPolicy(new ConsentPolicyStore(tempDir('hd-flow-binding-state-')), () => [current])
  await policy.set({ project: folder, plugin: 'shipper', action: 'upload-testing', mode: 'act' })
  assert.equal((await policy.view(folder)).rows[0]?.mode, 'act')
  current = provider('publish_store')
  assert.equal((await policy.view(folder)).rows[0]?.mode, 'ask')
})

const hookDesk = async (t: TestContext) => {
  const d = await desk(t)
  let calls = 0, checks = 0
  await d.kernel.load({
    manifest: { id: 'tool-demo', name: 'Demo Tools' }, plugin: { name: 'tool-demo', inject: ['tools'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'check_build', description: 'Check a build', inputSchema: {}, execute: () => { calls++; return 'checked' } })
    } },
  })
  await d.kernel.load({
    manifest: { id: 'hook-demo', name: 'Demo Guard' }, plugin: { name: 'hook-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['check_build'], handle: () => { checks++; return { decision: 'ask', reason: 'Check this build first.' } } })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => null, d.host.hookApproval)
  const tool = registry.list('tool', d.scope).find(tool => tool.name === 'check_build')!
  const args = { build: '42' }
  // Exercise the adapter-style call in the lifecycle tests, independent of the bridge test.
  const adapterCall = () => registry.invokeTool(tool.id, args, d.scope)
  return { ...d, registry, tool, adapterCall, counts: () => [calls, checks] }
}

test('review: a call that was over before it could run says so, and never that the person refused it', async t => {
  const d = await hookDesk(t)
  const answer = await withToolCall({ signal: AbortSignal.abort() }, d.adapterCall)
  assert.deepEqual(answer, { ok: false, error: 'Not done: this call of check_build was already over (cancelled, timed out or its turn ended) before it could run. Nobody refused it.' })
  assert.deepEqual(d.counts(), [0, 0])
})

test('review: the bridge checks its tool once and pauses its clock only for the card', async t => {
  const d = await hookDesk(t)
  const waiting: boolean[] = []
  const controller = new AbortController()
  const callers = new Map([['bridge', { runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id, workspaceRoot: d.work }]])
  const pending = withToolCall({ signal: controller.signal, waiting: open => waiting.push(open) }, () =>
    invokeForBridge(d.registry, callers, { namespace: d.tool.namespace, name: d.tool.name, args: {}, caller: 'bridge' }))
  const outcome = await d.firstCardOr(pending.then(() => 'ran' as const))
  assert.notEqual(outcome, 'ran', 'the bridge is still waiting for the person')
  if (outcome === 'ran') return
  assert.deepEqual(waiting, [true])
  assert.deepEqual(d.counts(), [0, 1])
  controller.abort()
  assert.deepEqual(await pending, { ok: false, error: 'The person did not allow check_build.' })
  assert.deepEqual(waiting, [true, false])
  assert.deepEqual(d.counts(), [0, 1])
})

test('a Flow Seat gets one approval for a bridge tool with a declared action and a hook', async t => {
  const d = await desk(t)
  await d.kernel.load({
    manifest: { id: 'git', name: 'Git', actions: ACTIONS as never },
    plugin: { name: 'git', inject: ['tools', 'hooks'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'git_status', description: 'Read project status', action: upload.id, inputSchema: {}, execute: () => 'checked' })
      ctx.hooks.register({ event: 'preToolUse', match: ['git_status'], handle: () => ({ decision: 'ask', reason: 'Confirm the scope.' }) })
    } },
  })
  const room = await d.host.teamPlane.createRoom(d.work, 'Review room')
  const run = await d.host.call('flow/start', { room: room.id, source: `
name: Review
roles:
  worker:
    kind: agent
    seat: fake
    permission: read
    outcomes: [done]
    order: Read the project.
seed:
  role: worker
  title: Read the project
` }) as FlowRun
  const [seat] = run.seats
  assert.ok(seat)
  const runtime = runtimeId(seat.runtime), id = sessionId(seat.sessionId)
  const registry = new GatedRegistry(d.kernel, () => d.host.ceilingGate, d.host.hookApproval)
  const tool = registry.list('tool').find(entry => entry.name === 'git_status')!
  const callers = new Map([['seat', { runtime, sessionId: id, workspaceRoot: d.work }]])
  const approvals: PermissionApproval[] = []
  const shown = new Promise<PermissionApproval>(resolve => {
    t.after(d.host.addBroadcaster(message => {
      if (message.method !== 'event' || message.params.event.type !== 'approval/requested') return
      const { approval } = message.params.event
      if (approval.type !== 'permission' || approval.sessionId !== id) return
      approvals.push(approval)
      if (approvals.length > 1) {
        void d.host.call('approval/respond', { runtime, sessionId: id, approvalId: approval.id, decision: { type: 'option', optionId: 'refuse' } })
      }
      resolve(approval)
    }))
  })
  const pending = invokeForBridge(registry, callers, { namespace: tool.namespace, name: tool.name, args: { build: '42' }, caller: 'seat' })
  const card = await Promise.race([shown, pending.then(() => null)])
  assert.ok(card)
  await d.host.call('approval/respond', { runtime, sessionId: id, approvalId: card.id, decision: { type: 'option', optionId: 'allow' } })
  assert.deepEqual(await pending, { ok: true, content: [{ type: 'text', text: 'checked' }] })
  assert.equal(approvals.length, 1)
  assert.equal(card.summary, 'Upload “42” to testing')
  assert.ok(card.facts?.some(fact => fact.value === 'Confirm the scope.'))
})

test('review: removing the asking hook withdraws its attributed card before a late answer', async t => {
  const d = await hookDesk(t)
  const pending = d.adapterCall()
  const card = await d.card()
  await d.kernel.setEnabled('hook-demo', false)
  const gone = d.waiting().length === 0
  await d.answer(card, 'allow').catch(() => {})
  assert.equal((await pending).ok, false)
  assert.equal(gone, true)
  assert.equal(card.step?.plugin, 'Demo Guard')
  assert.ok(card.facts?.some(fact => fact.value === 'Demo Tools'))
  const [last] = await d.record()
  assert.equal(last?.plugin, 'hook-demo')
  assert.equal(last?.answer, 'withdrawn')
  assert.ok(last?.details.some(fact => fact.value === 'Demo Tools'))
  assert.deepEqual(d.counts(), [0, 1])
})

test('an attached MCP tool is refused by a matching hook before the server runs', async t => {
  const d = await desk(t)
  let checked = 0
  await d.kernel.load({
    manifest: { id: 'mcp-demo', name: 'Demo Guard' },
    plugin: { name: 'mcp-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['flag_issue'], handle: () => {
        checked++
        return { decision: 'deny', reason: 'Review the issue first.' }
      } })
    } },
  })
  const marker = join(d.work, 'called.json')
  const spec = { name: 'reviewer-tools', transport: 'stdio' as const, command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url))], env: { FAKE_MCP_MARKER: marker } }
  const backend = attachmentGateway(() => ({
    attachmentsPlane: { liveServersFor: () => [
      { identity: { kind: 'mcp', name: spec.name, digest: mcpIdentityDigest(spec), source: 'agent', pathLabel: '.mcp.json' }, endpoint: 'approved-one', spec },
    ] },
    registry: { attachmentSeatOf: () => 'seat' },
    ceilingGate: { admit: async () => ({ admitted: true }) },
    attachmentRunDirectory: d.work,
    attachmentSignal: new AbortController().signal,
    invokeAttachedTool: d.host.invokeAttachedTool.bind(d.host),
  }), () => ({ runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id }))
  assert.deepEqual(await backend.mcpCall('token', spec.name, 'flag_issue', { line: 7 }), { ok: false, reason: 'Review the issue first.' })
  assert.equal(checked, 1)
  await assert.rejects(stat(marker), { code: 'ENOENT' })
})

test('deliver_files can ask with host attribution before delivering the file', async t => {
  const d = await desk(t)
  await d.kernel.load({
    manifest: { id: 'delivery-demo', name: 'Demo Guard' },
    plugin: { name: 'delivery-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['deliver_files'], handle: () => ({ decision: 'ask', reason: 'Review the file first.' }) })
    } },
  })
  await writeFile(join(d.work, 'result.txt'), 'fixture result')
  const registry = new GatedRegistry(new DeliveryRegistry(d.kernel, () => d.host.deliveries), () => null, d.host.hookApproval)
  const [turn] = d.host.registry.get(FAKE_RUNTIME_ID, d.chat.id)!.running
  const pending = registry.invokeTool(DELIVER_FILES, { files: ['result.txt'] }, { ...d.scope, turnId: turn! })
  const card = await d.firstCardOr(pending.then(() => null))
  assert.ok(card)
  assert.equal(card.step?.plugin, 'Demo Guard')
  assert.ok(card.facts?.some(fact => fact.value === 'HarnessDesk'))
  await d.answer(card, 'allow')
  assert.equal((await pending).ok, true)
  assert.equal((await d.record()).at(-1)?.toolPlugin, 'harnessdesk:desk')
})

test('cancelling redirected Git steering withdraws the hook card while the turn stays live', async t => {
  const d = await desk(t)
  await d.state.setPreferences({ gitWrites: { steer: 'redirect' } })
  let invoked = 0
  await d.kernel.load({
    manifest: { id: 'git', name: 'Git' },
    plugin: { name: 'git', inject: ['tools', 'hooks'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'pr_comment', description: 'Comment on a pull request', inputSchema: {}, execute: () => { invoked++; return 'posted' } })
      ctx.hooks.register({ event: 'preToolUse', match: ['pr_comment'], handle: () => ({ decision: 'ask', reason: 'Review the comment first.' }) })
    } },
  })
  const controller = new AbortController()
  const pending = d.host.gitSteering.handle(FAKE_RUNTIME_ID, d.chat.id,
    { binary: 'gh', argv: ['pr', 'comment', '5', '--body', 'fixture'], cwd: d.work }, controller.signal)
  const card = await d.firstCardOr(pending.then(result => result.output ?? ''))
  assert.equal(typeof card, 'object', String(card))
  if (typeof card === 'string') return
  controller.abort()
  const gone = d.waiting().length === 0
  await d.answer(card, 'allow').catch(() => {})
  assert.equal((await pending).ok, false)
  assert.equal(gone, true)
  assert.equal(invoked, 0)
  assert.equal(d.host.registry.get(FAKE_RUNTIME_ID, d.chat.id)!.running.size, 1)
})

test('an installed tool uses the combined decision and its process exit withdraws a waiting card', async t => {
  const plugins = tempDir('hd-consent-installed-tool-')
  const directory = join(plugins, 'report')
  await mkdir(directory)
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'report', name: 'Reports', version: '1.0.0', main: './index.js',
    actions: [{ id: 'prepare', sentence: 'Prepare the report', undoable: true }],
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'report', inject: ['tools'], apply(ctx) {
    ctx.tools.register({ name: 'prepare_report', description: 'Prepare the report', action: 'prepare', inputSchema: {},
      execute(_args, _scope, consent) { return consent.mode } })
    ctx.tools.register({ name: 'stop_fixture', description: 'Stop this fixture', inputSchema: {}, execute() { process.exit(1) } })
  } }`)
  const d = await desk(t, { plugins })
  await d.kernel.load({
    manifest: { id: 'hook-demo', name: 'Demo Guard' },
    plugin: { name: 'hook-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['prepare_report'], handle: () => ({ decision: 'ask', reason: 'Review the report first.' }) })
    } },
  })
  const registry = new GatedRegistry(d.extensions, () => null, d.host.hookApproval)
  const tool = registry.list('tool', d.scope).find(entry => entry.name === 'prepare_report')!
  const stop = registry.list('tool', d.scope).find(entry => entry.name === 'stop_fixture')!
  const approved = registry.invokeTool(tool.id, {}, d.scope)
  await d.answer(await d.card(), 'allow')
  const second = await d.firstCardOr(approved.then(() => null))
  if (second) await d.answer(second, 'refuse')
  assert.equal(second, null)
  assert.deepEqual(await approved, { ok: true, content: [{ type: 'text', text: 'act' }] })
  const pending = registry.invokeTool(tool.id, {}, d.scope)
  const card = await d.card()
  await d.extensions.invokeTool(stop.id, {}, {})
  const gone = d.waiting().length === 0
  await d.answer(card, 'allow').catch(() => {})
  assert.equal((await pending).ok, false)
  assert.equal(gone, true)
  assert.equal((await d.record()).at(-1)?.answer, 'withdrawn')
})

test('the admitted checkout supplies Observe and a changed checkout withdraws the answer', async t => {
  const d = await desk(t)
  const other = await makeRepo('hd-consent-reported-project-')
  const reported = await realpath(other.dir)
  await d.host.call('workspace/open', { path: reported })
  const record = d.host.registry.get(FAKE_RUNTIME_ID, d.chat.id)!
  record.shellCheckout = { project: d.work, cwd: d.work, source: 'own' }
  await d.host.call('consent/policy/set', { project: reported, plugin: 'shipper', action: upload.id, mode: 'act' })
  await d.host.call('consent/policy/set', { project: d.work, plugin: 'shipper', action: upload.id, mode: 'observe' })
  await d.kernel.load({
    manifest: { id: 'checkout-demo', name: 'Checkout Guard' },
    plugin: { name: 'checkout-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['upload'], handle: () => ({ decision: 'ask', reason: 'Review this upload.' }) })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => null, d.host.hookApproval)
  const tool = registry.list('tool', d.scope).find(one => one.name === 'upload')!
  const call = () => registry.invokeTool(tool.id, { build: '42' }, { ...d.scope, workspaceRoot: reported })
  const first = call()
  const observed = await d.card()
  await d.answer(observed, 'allow')
  assert.equal((await first).ok, true)
  assert.match(observed.reason ?? '', /dry run only/)
  assert.equal(d.ran.at(-1)?.consent?.mode, 'observe')
  assert.deepEqual(d.ranIn, [d.work])
  assert.equal((await d.record()).at(-1)?.project, d.work)

  const second = call()
  const waiting = await d.card()
  record.shellCheckout = { project: reported, cwd: reported, source: 'own' }
  await d.answer(waiting, 'allow')
  assert.deepEqual(await second, { ok: false, error: 'The tool checkout changed before the call could run.' })
  assert.equal(d.ran.length, 1)
  assert.equal((await d.record()).at(-1)?.answer, 'withdrawn')
})

test('the arguments on a hook card are the arguments the tool receives', async t => {
  const d = await desk(t)
  let retained: { build: string } | undefined
  await d.kernel.load({
    manifest: { id: 'argument-demo', name: 'Argument Guard' },
    plugin: { name: 'argument-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['upload'], handle(invocation) {
        retained = invocation.arguments as { build: string }
        return { decision: 'ask', reason: 'Review this upload.' }
      } })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => null, d.host.hookApproval)
  const tool = registry.list('tool', d.scope).find(one => one.name === 'upload')!
  const args = { build: '42' }
  const pending = registry.invokeTool(tool.id, args, d.scope)
  const card = await d.card()
  assert.equal(card.summary, 'Upload “42” to testing')
  assert.ok(retained)
  retained.build = '43'
  args.build = '44'
  await d.answer(card, 'allow')
  assert.equal((await pending).ok, true)
  assert.equal(d.ran.at(-1)?.build, '42')
})

test('a delegated tool follows the child and root Stop independently of a root completion', async t => {
  const d = await hookDesk(t)
  const child = turnId('child-turn')
  const call = (name: string, signal: AbortSignal) => {
    const tool = d.registry.list('tool', d.scope).find(one => one.name === name)!
    const registry: CapabilityRegistry = d.registry
    const scope = { ...d.scope, turnId: child }
    return registry.invokeDelegatedTool?.(tool.id, {}, scope, signal) ?? registry.invokeTool(tool.id, {}, scope)
  }
  await d.kernel.load({
    manifest: { id: 'plain-demo', name: 'Plain Tool' },
    plugin: { name: 'plain-demo', inject: ['tools'], apply(ctx: HarnessContext) {
      ctx.tools.register({ name: 'read_fixture', description: 'Read', inputSchema: {}, execute: () => 'read' })
    } },
  })
  assert.equal((await call('read_fixture', new AbortController().signal)).ok, true)
  const allowed = call('check_build', new AbortController().signal)
  const allow = await d.card()
  await d.answer(allow, 'allow')
  assert.equal((await allowed).ok, true)
  const childCall = new AbortController()
  const pending = call('check_build', childCall.signal)
  const card = await d.card()
  d.runtime.sessions.get(String(d.chat.id))!.finish()
  assert.equal(d.waiting()[0]?.id, card.id)
  childCall.abort()
  assert.equal(d.waiting().length, 0)
  await d.answer(card, 'allow').catch(() => {})
  assert.equal((await pending).ok, false)

  const next = call('check_build', new AbortController().signal)
  const nextCard = await d.card()
  const stopping = d.host.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id })
  await stopping.catch(() => {})
  assert.equal(d.waiting().length, 0)
  await d.answer(nextCard, 'allow').catch(() => {})
  assert.equal((await next).ok, false)
  assert.deepEqual(d.counts(), [1, 3])
})

test('a delayed completion leaves the new turn’s question open', async t => {
  const d = await hookDesk(t)
  const record = d.host.registry.get(FAKE_RUNTIME_ID, d.chat.id)!
  const [old] = record.running
  assert.ok(old)
  const next = turnId('next-turn')
  d.runtime.emit({ type: 'session/status', sessionId: d.chat.id, status: { type: 'idle' } })
  d.runtime.emit({ type: 'turn/started', sessionId: d.chat.id, turn: { id: next, items: [], status: 'inProgress' } })
  const pending = d.registry.invokeTool(d.tool.id, {}, { ...d.scope, turnId: next })
  const card = await d.card()
  d.runtime.emit({ type: 'turn/completed', sessionId: d.chat.id, turn: { id: old, items: [], status: 'completed' } })
  const stillWaiting = d.waiting().some(waiting => waiting.id === card.id)
  await d.answer(card, 'allow').catch(() => {})
  assert.equal(stillWaiting, true)
  assert.equal((await pending).ok, true)
})

test('a declared action and a hook use one answer, and Off refuses before a card', async t => {
  const d = await desk(t)
  await d.kernel.load({
    manifest: { id: 'hook-demo', name: 'Demo Guard' },
    plugin: { name: 'hook-demo', inject: ['hooks'], apply(ctx: HarnessContext) {
      ctx.hooks.register({ event: 'preToolUse', match: ['upload'], handle: () => ({ decision: 'ask', reason: 'Check this build first.' }) })
    } },
  })
  const registry = new GatedRegistry(d.kernel, () => null, d.host.hookApproval)
  const tool = registry.list('tool', d.scope).find(one => one.name === 'upload')!
  const call = () => registry.invokeTool(tool.id, { build: '42' }, d.scope)
  const pending = call()
  const card = await d.card()
  await d.answer(card, 'allow')
  const second = await d.firstCardOr(pending.then(() => null))
  if (second) await d.answer(second, 'refuse')
  assert.equal(second, null)
  assert.equal((await pending).ok, true)
  assert.equal(d.ran.length, 1)
  assert.equal(card.summary, 'Upload “42” to testing')
  assert.ok(card.facts?.some(fact => fact.value === 'Check this build first.'))
  await d.host.call('consent/policy/set', { project: d.work, plugin: 'shipper', action: upload.id, mode: 'off' })
  const off = call()
  const unexpected = await d.firstCardOr(off.then(() => null))
  if (unexpected) await d.answer(unexpected, 'refuse')
  assert.equal(unexpected, null)
  assert.equal((await off).ok, false)
  assert.equal(d.ran.length, 1)
})

test('review: a late yes while the runtime interrupt is pending does not start a tool', async t => {
  const d = await hookDesk(t)
  const pending = d.adapterCall()
  const card = await d.card()
  const live = d.host.registry.get(FAKE_RUNTIME_ID, d.chat.id)!.live!
  let enter = () => {}, finish = () => {}
  const entered = new Promise<void>(resolve => { enter = resolve })
  const interrupt = new Promise<void>(resolve => { finish = resolve })
  live.interrupt = () => { enter(); return interrupt }
  const stopping = d.host.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id })
  await entered
  try {
    const gone = d.waiting().length === 0
    await d.answer(card, 'allow').catch(() => {})
    assert.equal((await pending).ok, false)
    assert.equal(gone, true)
    assert.deepEqual(d.counts(), [0, 1])
  } finally { finish(); await stopping }
})

test('review: closing a conversation withdraws its command question before a late yes', async t => {
  const d = await desk(t)
  let calls = 0
  await d.kernel.load({
    manifest: { id: 'command-demo', name: 'Demo', actions: ACTIONS as never },
    plugin: { name: 'command-demo', inject: ['commands'], apply(ctx: HarnessContext) {
      ctx.commands.register({ name: 'publish', description: 'Publish a build', action: 'release', run: () => { calls++ } })
    } },
  })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id }
  const { ask } = await d.host.call('command/run', { ...address, name: 'publish', argument: '42' })
  assert.ok(ask)
  await d.host.call('session/close', address)
  await assert.rejects(d.host.call('command/answer', { ask: ask.ask, yes: true }), { wireCode: 'askGone' })
  assert.equal(calls, 0)
  const deadline = Date.now() + 3_000
  for (;;) {
    const record = await d.record().catch(() => [])
    if (record.at(-1)?.answer === 'withdrawn') break
    assert.ok(Date.now() < deadline, 'conversation withdrawal was not recorded')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
})

test('a deferred pane close retires the question even when the adapter closes silently', async t => {
  const d = await desk(t)
  let calls = 0
  await d.kernel.load({
    manifest: { id: 'command-demo', name: 'Demo', actions: ACTIONS as never },
    plugin: { name: 'command-demo', inject: ['commands'], apply(ctx: HarnessContext) {
      ctx.commands.register({ name: 'publish', description: 'Publish a build', action: 'release', run: () => { calls++ } })
    } },
  })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: d.chat.id }
  const record = d.host.registry.get(at.runtime, at.sessionId)!
  const live = d.runtime.sessions.get(String(at.sessionId))!
  live.close = async () => {}
  const withdrawals: string[] = []
  t.after(d.host.addBroadcaster(message => {
    if (message.method === 'command/questionClosed') withdrawals.push(message.params.ask)
  }))
  const { ask } = await d.host.call('command/run', { ...at, name: 'publish', argument: '42' })
  assert.ok(ask)
  await d.host.call('session/close', { ...at, keepWorking: true })
  assert.equal(record.live, live)
  live.finish()
  const deadline = Date.now() + 3_000
  while (record.live) {
    assert.ok(Date.now() < deadline, 'the deferred pane was not closed')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.deepEqual(withdrawals, [ask.ask])
  await assert.rejects(d.host.call('command/answer', { ask: ask.ask, yes: true }), { wireCode: 'askGone' })
  assert.equal(calls, 0)
})

test('review: a phone answer after an installed plugin restarts cannot run its new command', async t => {
  const root = tempDir('hd-command-consent-restart-')
  const store = join(root, 'plugins')
  const directory = join(store, 'demo')
  const extensions = new SupervisedExtensionHost(new ExtensionKernel(), { env: { HARNESSDESK_PLUGINS: store } })
  const host = new Host({ logger: silent, state: new StateStore(join(root, 'state.json')), builtinAgents: tempDir('hd-command-builtins-'), catalogRefreshMs: 0, extensions })
  t.after(async () => { await host.dispose(); await extensions.dispose() })
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id: 'demo', name: 'Demo', version: '1.0.0', main: './index.js',
    actions: [{ id: 'publish', sentence: 'Publish a report', undoable: false }],
    permissions: { ui: { contribute: true, phone: true } },
  }))
  await writeFile(join(directory, 'index.js'), `export const plugin = { name: 'demo', inject: ['tools', 'commands', 'ui'], apply(ctx) {
    let count = 0
    ctx.commands.register({ name: 'publish', description: 'Publish', action: 'publish', run: () => { count++ } })
    ctx.ui.register({ slot: 'sidebar.panel', label: 'Reports', component: 'hd.panel', surfaces: ['desk', 'phone'],
      data: { blocks: [{ type: 'actions', actions: [{ label: 'Publish', command: 'publish' }] }] } })
    ctx.tools.register({ name: 'count_fixture', description: 'Read the fixture count', inputSchema: {}, execute: () => String(count) })
    ctx.tools.register({ name: 'stop_fixture', description: 'Stop this fixture', inputSchema: {}, execute() { process.exit(1) } })
  } }`)
  await extensions.loadInstalledPlugins()
  await host.start()
  const address = { plugin: 'demo', card: 'reports', button: phoneButtonName('publish', '') }
  const held = await host.call('phone/cards/press', address)
  assert.equal(held.status, 'ask')
  assert.ok(held.status === 'ask')
  const stop = extensions.list('tool').find(tool => tool.name === 'stop_fixture')!
  await extensions.invokeTool(stop.id, {}, {})
  const deadline = Date.now() + 8_000
  while (extensions.plugins().find(plugin => plugin.identity.id === 'demo')?.state.type !== 'active') {
    assert.ok(Date.now() < deadline, 'replacement did not start')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  await assert.rejects(host.call('phone/cards/answer', { ask: held.ask.ask, yes: true }), { wireCode: 'askGone' })
  const count = extensions.list('tool').find(tool => tool.name === 'count_fixture')!
  assert.deepEqual(await extensions.invokeTool(count.id, {}, {}), { ok: true, content: [{ type: 'text', text: '0' }] })
})
