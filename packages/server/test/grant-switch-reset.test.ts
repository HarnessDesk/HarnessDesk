import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import {
  HOST_APPROVALS_OPTION_ID, findOption, hostApprovalsOption, refuseOptionValue, runtimeId, splitContextContent,
  type BooleanOption, type ConfigOption, type OptionCategory, type OptionChoice, type OptionValue, type SelectOption, type UserContent,
} from '@harnessdesk/protocol'
import type { AccountFactory } from '../src/host.js'
import { isSwitchPermission, switchPermissions, verifySwitchPermissions } from '../src/switch-permissions.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { start, stop } from './fixtures/harness.js'

/*
 * A conversation with no access limits that moves to another account of the same agent keeps none of its elevated choices:
 * Allow without asking, an agent's own bypass or accept-edits modes, an approval policy of never, a full-access sandbox. The new
 * account asks again, on the settings an account starts on. Settings that are not elevated carry as they were.
 */

type Values = Record<string, OptionValue>
interface More { readonly category?: OptionCategory; readonly recommendedValue?: OptionValue }

const choice = (value: string, risk?: OptionChoice['risk']): OptionChoice => ({ value, label: value, ...(risk ? { risk } : {}) })

/** One permission control as a runtime lists it. */
const control = (id: string, currentValue: string, offered: readonly OptionChoice[], more: More = {}): SelectOption =>
  ({ type: 'select', id, label: id, category: '_permissions', currentValue, choices: offered, ...more })

const toggle = (id: string, currentValue: boolean, more: More = {}): BooleanOption =>
  ({ type: 'boolean', id, label: id, category: '_permissions', currentValue, ...more })

/** An agent's modes. `marked` says whether it flags the ones that widen what it may do. */
const modes = (current: string, marked: boolean, recommended?: string): SelectOption => control('mode', current, [
  choice('plan'), choice('default'),
  choice('acceptEdits', marked ? 'elevated' : undefined),
  choice('yolo', marked ? 'high' : undefined),
  choice('bypassPermissions', marked ? 'high' : undefined),
], { category: 'mode', ...(recommended ? { recommendedValue: recommended } : {}) })

const policy = (current: string): SelectOption => control('approvals', current,
  [choice('untrusted'), choice('on-failure'), choice('on-request'), choice('never', 'high')], { recommendedValue: 'on-request' })

const sandbox = (current: string): SelectOption => control('permissions', current,
  [choice(':read-only'), choice(':workspace'), choice(':danger-full-access', 'high')], { recommendedValue: ':workspace' })

const reviewer = (current: string): SelectOption => control('approvalsReviewer', current,
  [choice('user'), choice('auto_review', 'elevated'), choice('guardian_subagent', 'elevated')], { recommendedValue: 'user' })

/** The host's Approvals control from a runtime that does not mark Allow without asking as high risk. */
const unmarkedApprovals = (current: 'ask' | 'allow'): SelectOption => {
  const own = hostApprovalsOption(current)
  return { ...own, choices: own.choices.map(({ risk: _risk, ...rest }) => rest) }
}

const unrecommended = (option: ConfigOption): ConfigOption => {
  const { recommendedValue: _recommended, ...rest } = option
  return rest as ConfigOption
}

const sameAgentSwitch = (source: readonly ConfigOption[], target: readonly ConfigOption[]): Values => switchPermissions(source, [], target, true)

interface Reset { readonly name: string; readonly source: readonly ConfigOption[]; readonly target: readonly ConfigOption[]; readonly expected: Values }

const resets: readonly Reset[] = [
  { name: 'Approvals on Allow without asking', source: [hostApprovalsOption('allow')], target: [hostApprovalsOption('ask')],
    expected: { [HOST_APPROVALS_OPTION_ID]: 'ask' } },
  // Nothing but the control's id and its value say this is the host's own Approvals, so a runtime that leaves out the mark is still read.
  { name: 'Approvals on Allow without asking from a runtime that does not mark it', source: [unmarkedApprovals('allow')], target: [unmarkedApprovals('ask')],
    expected: { [HOST_APPROVALS_OPTION_ID]: 'ask' } },
  { name: 'the agent’s bypass mode', source: [modes('bypassPermissions', true)], target: [modes('default', true, 'default')], expected: { mode: 'default' } },
  { name: 'the agent’s yolo mode', source: [modes('yolo', true)], target: [modes('default', true, 'default')], expected: { mode: 'default' } },
  { name: 'the agent’s accept-edits mode', source: [modes('acceptEdits', true)], target: [modes('default', true, 'default')], expected: { mode: 'default' } },
  { name: 'an approval policy of never, a full-access sandbox and an automatic reviewer', source: [policy('never'), sandbox(':danger-full-access'), reviewer('auto_review')],
    target: [policy('on-request'), sandbox(':workspace'), reviewer('user')], expected: { approvals: 'on-request', permissions: ':workspace', approvalsReviewer: 'user' } },
  { name: 'a permission switch that is on', source: [toggle('auto_approve', true)], target: [toggle('auto_approve', false, { recommendedValue: false })],
    expected: { auto_approve: false } },
  // A recommendation of off is still a recommendation: it is the setting to start on, whatever the control opens on.
  { name: 'a permission switch that the new account opens on and recommends off', source: [toggle('auto_approve', true)], target: [toggle('auto_approve', true, { recommendedValue: false })],
    expected: { auto_approve: false } },
  // A running conversation lists no marks on the agent's modes, but what a new one is opened on does: the choice is read as the new account lists it.
  { name: 'a mode that the source lists unmarked and the new account lists as high risk', source: [modes('bypassPermissions', false)], target: [modes('default', true, 'default')],
    expected: { mode: 'default' } },
  // The other way round: whichever list marks a choice, it is not carried.
  { name: 'a mode that the source lists as high risk and the new account lists unmarked', source: [modes('bypassPermissions', true)], target: [modes('default', false, 'default')],
    expected: { mode: 'default' } },
  { name: 'only the elevated choice among ordinary ones', source: [modes('plan', true), policy('never'), sandbox(':read-only'), hostApprovalsOption('allow')],
    target: [modes('default', true, 'default'), policy('on-request'), sandbox(':workspace'), hostApprovalsOption('ask')],
    expected: { mode: 'plan', approvals: 'on-request', permissions: ':read-only', [HOST_APPROVALS_OPTION_ID]: 'ask' } },
]

for (const one of resets) {
  test(`another account of the same agent starts without ${one.name}`, () => {
    assert.deepEqual(sameAgentSwitch(one.source, one.target), one.expected)
  })
}

test('settings that are not elevated carry to the other account unchanged, whatever they are set to', () => {
  const source = [modes('plan', true), policy('untrusted'), sandbox(':read-only'), reviewer('user'), toggle('auto_approve', false), hostApprovalsOption('ask')]
  const target = [modes('default', true, 'default'), policy('on-request'), sandbox(':workspace'), reviewer('user'), toggle('auto_approve', false, { recommendedValue: false }), hostApprovalsOption('ask')]
  assert.deepEqual(sameAgentSwitch(source, target), { mode: 'plan', approvals: 'untrusted', permissions: ':read-only', approvalsReviewer: 'user', auto_approve: false, [HOST_APPROVALS_OPTION_ID]: 'ask' })
})

test('an elevated choice with no ordinary default to put in its place refuses the switch and says what to do', () => {
  const sentence = /Choose ordinary permission settings before switching/
  const refused = (source: ConfigOption, target: ConfigOption) => assert.throws(() => sameAgentSwitch([source], [target]), sentence)
  // The new account opens on the elevated choice itself and recommends nothing else.
  refused(policy('never'), unrecommended(policy('never')))
  // It recommends the elevated choice.
  refused(policy('never'), { ...policy('on-request'), recommendedValue: 'never' })
  // It recommends a value it does not offer.
  refused(policy('never'), { ...policy('untrusted'), recommendedValue: 'on-demand' })
  // It recommends a choice that its policy has switched off.
  refused(policy('never'), { ...policy('untrusted'), choices: policy('untrusted').choices.map(one => one.value === 'on-request' ? { ...one, disabled: 'Set by policy.' } : one) })
  // The whole control is switched off, so nothing can be put on it.
  refused(policy('never'), { ...policy('untrusted'), disabled: 'Set by policy.' })
  // A switch that is on, where the new account opens with it on.
  refused(toggle('auto_approve', true), toggle('auto_approve', true))
  // The host's Approvals, where the new account offers nothing to ask on.
  refused(hostApprovalsOption('allow'), { ...hostApprovalsOption('allow'), recommendedValue: 'allow' })
  // The same where no runtime marks Allow without asking: the control’s id and the value say it.
  refused(unmarkedApprovals('allow'), { ...unmarkedApprovals('ask'), recommendedValue: 'allow' })
  // Only the new account marks what it opens on: the conversation lists no marks at all.
  refused(modes('bypassPermissions', false), unrecommended(modes('bypassPermissions', true)))
  // The conversation marks the ordinary default itself as elevated, though the new account does not.
  refused({ ...modes('bypassPermissions', true), choices: modes('bypassPermissions', true).choices.map(one => one.value === 'default' ? { ...one, risk: 'elevated' as const } : one) }, modes('default', false, 'default'))
  // Nothing is carried when one of several controls cannot be reset: the whole switch is refused.
  assert.throws(() => sameAgentSwitch([modes('plan', true), policy('never')], [modes('default', true, 'default'), unrecommended(policy('never'))]), sentence)
})

test('a choice that is not elevated is still refused when the new account cannot hold it', () => {
  assert.throws(() => sameAgentSwitch([modes('plan', true)], [control('mode', 'default', [choice('default')], { category: 'mode' })]), /cannot preserve this permission setting/)
  assert.throws(() => sameAgentSwitch([policy('untrusted')], [{ ...sandbox(':workspace'), id: 'other' }]), /cannot preserve this permission setting/)
  assert.throws(() => sameAgentSwitch([policy('untrusted')], [policy('on-request'), sandbox(':workspace')]), /different permission controls/)
  assert.throws(() => sameAgentSwitch([modes('plan', true), { ...control('profile', 'work', [choice('work')]), category: '_profile' }], [modes('default', true, 'default')]), /custom agent profile/)
})

test('switching accounts never sets an option to a value more elevated than its ordinary default, whichever side marks it', () => {
  const values = ['safe', 'plan', 'raised', 'high']
  const marks: Readonly<Record<string, OptionChoice['risk']>> = { raised: 'elevated', high: 'high' }
  const level = (current: string, marked: boolean, recommended?: string): SelectOption =>
    control('level', current, values.map(value => choice(value, marked ? marks[value] : undefined)), recommended === undefined ? {} : { recommendedValue: recommended })
  const seen = { carried: 0, reset: 0, refused: 0 }
  for (const sourceMarked of [true, false]) for (const held of values) for (const opens of values) for (const recommended of [undefined, ...values]) {
    const where = `source ${held}${sourceMarked ? '' : ' (unmarked)'}, new account opens on ${opens}, recommends ${recommended ?? 'nothing'}`
    const ordinary = recommended ?? opens
    try {
      const picked = sameAgentSwitch([level(held, sourceMarked)], [level(opens, true, recommended)])['level']!
      assert.equal(marks[String(picked)], undefined, `${where}: a marked value was set`)
      if (marks[held] === undefined) { assert.equal(picked, held, `${where}: an ordinary value is carried`); seen.carried += 1 }
      else { assert.equal(picked, ordinary, `${where}: an elevated value is replaced by the ordinary default`); seen.reset += 1 }
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error
      assert.match(String((error as Error).message), /Choose ordinary permission settings before switching/, where)
      assert.notEqual(marks[held], undefined, `${where}: only an elevated value is refused`)
      assert.notEqual(marks[ordinary], undefined, `${where}: refused only where the ordinary default is itself elevated`)
      seen.refused += 1
    }
  }
  assert.ok(seen.carried > 0 && seen.reset > 0 && seen.refused > 0, JSON.stringify(seen))
})

/** The rules for two different agents as they were written before an account of the same agent was handled apart. */
const crossAgentBefore = (source: readonly ConfigOption[], sourceDefaults: readonly ConfigOption[], target: readonly ConfigOption[]): Values => {
  const elevated = (option: ConfigOption): boolean => option.type === 'boolean'
    ? option.category === '_permissions' && option.currentValue
    : !!option.choices.find(one => one.value === option.currentValue)?.risk
  if ([...source, ...target].some(option => option.category === '_profile' && !!option.currentValue))
    throw new Error('This chat uses a custom agent profile. Select ordinary permission settings before switching.')
  const result: Values = {}
  for (const option of source.filter(isSwitchPermission)) {
    const defaults = sourceDefaults.find(one => one.id === option.id && one.type === option.type)
    if (!defaults || option.currentValue !== (defaults.recommendedValue ?? defaults.currentValue) || elevated(option))
      throw new Error('This chat has custom permissions. Restore its ordinary permission settings before switching agents.')
  }
  for (const option of target.filter(isSwitchPermission)) {
    if (elevated(option) || option.currentValue !== (option.recommendedValue ?? option.currentValue))
      throw new Error('The new agent has custom or elevated permissions. Check its defaults before switching.')
    result[option.id] = option.currentValue
  }
  return result
}

const outcome = (run: () => Values): { readonly picks: Values } | { readonly refused: string } => {
  try { return { picks: run() } } catch (error) { return { refused: (error as Error).message } }
}

test('two different agents are switched exactly as before: both on ordinary defaults, and the new agent’s own defaults are what it opens on', () => {
  const values = ['safe', 'plan', 'raised', 'high']
  const marks: Readonly<Record<string, OptionChoice['risk']>> = { raised: 'elevated', high: 'high' }
  const level = (current: string, recommended?: string): SelectOption =>
    control('level', current, values.map(value => choice(value, marks[value])), recommended === undefined ? {} : { recommendedValue: recommended })
  const kinds = { picks: 0, refused: 0 }
  let cases = 0
  for (const held of values) for (const sourceOpens of values) for (const sourceRecommends of [undefined, ...values])
    for (const targetOpens of values) for (const targetRecommends of [undefined, ...values]) for (const auto of [false, true]) for (const targetAuto of [false, true]) {
      const source = [level(held), toggle('auto_approve', auto)]
      const sourceDefaults = [level(sourceOpens, sourceRecommends), toggle('auto_approve', false, { recommendedValue: false })]
      const target = [level(targetOpens, targetRecommends), toggle('auto_approve', targetAuto)]
      const now = outcome(() => switchPermissions(source, sourceDefaults, target, false))
      assert.deepEqual(now, outcome(() => crossAgentBefore(source, sourceDefaults, target)),
        `source ${held}/${auto}, its defaults ${sourceOpens} recommending ${sourceRecommends}, new agent ${targetOpens} recommending ${targetRecommends}/${targetAuto}`)
      kinds['picks' in now ? 'picks' : 'refused'] += 1
      cases += 1
    }
  assert.ok(kinds.picks > 0 && kinds.refused > 0 && cases === 4 * 4 * 5 * 4 * 5 * 4, JSON.stringify({ ...kinds, cases }))
  assert.throws(() => switchPermissions([hostApprovalsOption('allow')], [hostApprovalsOption('ask')], [hostApprovalsOption('ask')], false), /custom permissions/)
  assert.throws(() => switchPermissions([hostApprovalsOption('ask')], [hostApprovalsOption('ask')], [hostApprovalsOption('allow')], false), /custom or elevated permissions/)
  assert.deepEqual(switchPermissions([hostApprovalsOption('ask')], [hostApprovalsOption('ask')], [hostApprovalsOption('ask')], false), { [HOST_APPROVALS_OPTION_ID]: 'ask' })
})

test('what a switch checks the new conversation against is the reset, so a switch does not fail its own check', () => {
  const picks = sameAgentSwitch([hostApprovalsOption('allow'), policy('never')], [hostApprovalsOption('ask'), policy('on-request')])
  assert.deepEqual(picks, { [HOST_APPROVALS_OPTION_ID]: 'ask', approvals: 'on-request' })
  const asking = [hostApprovalsOption('ask'), policy('on-request')]
  verifySwitchPermissions(asking, picks)
  verifySwitchPermissions(asking, picks, 'delivery')
  // A conversation that opened on what the source held is not what was asked for.
  assert.throws(() => verifySwitchPermissions([hostApprovalsOption('allow'), policy('on-request')], picks), /did not confirm the requested permissions/)
  // And one moved back to it before its first message no longer matches what the person was shown.
  assert.throws(() => verifySwitchPermissions([hostApprovalsOption('ask'), policy('never')], picks, 'delivery'), /changed since switching/)
})

// ------------------------------------------------------------------ the host

const typed = (text: string): UserContent[] => [{ type: 'text', text }]

const AGENT = runtimeId('fake')

/** Every runtime on the desk is an account of one agent. */
const accounts: AccountFactory = {
  canAdd: () => false,
  slotOf: info => ({ agent: AGENT, home: null, removable: info.id !== AGENT }),
  add: async () => { throw new Error('unused') },
  remove: async () => { throw new Error('unused') },
}

const approvalsOf = (live: { options(): readonly ConfigOption[] }): OptionValue | undefined =>
  live.options().find(option => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue

const shape = (values: Readonly<Values>): ConfigOption[] => [
  modes(String(values['mode']), true, 'default'), policy(String(values['approvals'])), sandbox(String(values['permissions'])),
]
const ordinary: Values = { mode: 'default', approvals: 'on-request', permissions: ':workspace' }

/**
 * Gives a fake the permission controls `list` shows, opened on `opens`. A conversation takes the picks it is created with and
 * reports what it holds. `held` says what each conversation holds, and a test moves one by writing to its values; `asked` says
 * what each was created with.
 */
const governed = (runtime: FakeRuntime, list: (values: Readonly<Values>) => ConfigOption[], opens: Values): { readonly held: Map<string, Values>; readonly asked: Map<string, Values> } => {
  const held = new Map<string, Values>(), asked = new Map<string, Values>()
  runtime.defaultSessionOptions = async () => list(opens)
  const allocate = runtime.createSession.bind(runtime)
  runtime.createSession = async given => {
    const { options: picks = {}, ...rest } = given
    const session = await allocate(rest)
    const values: Values = { ...opens }
    for (const [id, value] of Object.entries(picks)) {
      const found = list(values).find(option => option.id === id)
      const refusal = found ? refuseOptionValue(found, value) : `This agent has no permission control ${id}.`
      if (refusal) throw new Error(refusal)
      values[id] = value
    }
    held.set(String(session.id), values)
    asked.set(String(session.id), { ...picks })
    const own = session.options.bind(session)
    session.options = () => [...own(), ...list(values)]
    return session
  }
  return { held, asked }
}

test('a conversation on Allow without asking reaches the other account on Ask me, and the handoff is delivered there', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  h.runtime.hostApprovalsOffered = true
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  other.hostApprovalsOffered = true
  h.host.register(other)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  await h.host.call('session/options/set', { ...source, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  assert.equal(approvalsOf(h.runtime.sessions.get(original.id)!), 'allow')
  await h.host.call('turn/send', { ...source, input: typed('Describe the project layout') })
  h.runtime.sessions.get(original.id)!.finish('The main package is under src.')
  const line = await h.host.call('session/switchAgent', { ...source, targetRuntime: other.info.id, attemptId: 'other-account' })
  const active = line.segments[1]!
  const live = other.sessions.get(active.sessionId)!
  assert.equal(other.lastCreateOptions?.options?.[HOST_APPROVALS_OPTION_ID], 'ask', 'the new account is asked to open on Ask me')
  assert.equal(approvalsOf(live), 'ask')
  // The settings the handoff was confirmed on are the reset ones: moved to Allow before the first message, it is refused, and nothing is used up.
  await live.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
  await assert.rejects(h.host.call('turn/send', { ...active, input: typed('Explain src now') }), /permissions changed since switching/)
  await live.setOption(HOST_APPROVALS_OPTION_ID, 'ask')
  const captured: (readonly UserContent[])[] = []
  const send = live.send.bind(live)
  live.send = input => { captured.push(input); return send(input) }
  await h.host.call('turn/send', { ...active, input: typed('Explain src now') })
  assert.equal(captured.length, 1, 'the handoff turn is delivered once')
  const next = splitContextContent(captured[0]!)
  assert.equal(next.text.trim(), 'Explain src now')
  assert.match(next.injections[0]!.text, /Describe the project layout/)
  assert.equal(approvalsOf(live), 'ask', 'the handoff turn runs on Ask me')
})

test('an agent’s own bypass, yolo and accept-edits modes are not carried to the other account', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  const theirs = governed(other, shape, ordinary)
  const runtime = h.runtime.info.id
  for (const mode of ['bypassPermissions', 'yolo', 'acceptEdits']) {
    const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
    mine.held.get(String(original.id))!['mode'] = mode
    const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: `mode-${mode}` })
    const opened = String(line.segments[1]!.sessionId)
    assert.deepEqual(theirs.held.get(opened), ordinary, `${mode} is not carried`)
    assert.deepEqual(theirs.asked.get(opened), ordinary, `${mode} is not asked of the other account`)
  }
})

test('an approval policy of never and a full-access sandbox are not carried to the other account, and the mode beside them is', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  const theirs = governed(other, shape, ordinary)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  Object.assign(mine.held.get(String(original.id))!, { mode: 'plan', approvals: 'never', permissions: ':danger-full-access' })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: 'never-and-full' })
  const opened = String(line.segments[1]!.sessionId)
  const expected = { mode: 'plan', approvals: 'on-request', permissions: ':workspace' }
  assert.deepEqual(theirs.held.get(opened), expected)
  assert.deepEqual(theirs.asked.get(opened), expected)
})

test('settings that are not elevated carry to the other account as they were', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  const theirs = governed(other, shape, ordinary)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const held = { mode: 'plan', approvals: 'untrusted', permissions: ':read-only' }
  Object.assign(mine.held.get(String(original.id))!, held)
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: 'ordinary' })
  const opened = String(line.segments[1]!.sessionId)
  assert.deepEqual(theirs.held.get(opened), held)
  assert.deepEqual(theirs.asked.get(opened), held)
})

test('an elevated setting the other account has no ordinary default for refuses the switch, and the original chat stays active', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  // The other account opens on Never ask and recommends nothing else.
  governed(other, values => shape(values).map(option => option.id === 'approvals' ? unrecommended(option) : option), { ...ordinary, approvals: 'never' })
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  mine.held.get(String(original.id))!['approvals'] = 'never'
  await assert.rejects(h.host.call('session/switchAgent', { ...source, targetRuntime: other.info.id, attemptId: 'no-ordinary' }), /Choose ordinary permission settings before switching/)
  assert.equal(other.sessions.size, 0, 'nothing was opened on the other account')
  assert.equal(await h.host.call('session/conversation', source), null, 'the chat was not switched')
  await h.host.call('turn/send', { ...source, input: typed('Carry on here') })
})

test('a new account that opens on Allow without asking though it was asked for Ask me is refused, and the original chat stays active', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  h.runtime.hostApprovalsOffered = true
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  other.hostApprovalsOffered = true
  const allocate = other.createSession.bind(other)
  // An account that keeps a saved Allow whatever it is asked for.
  other.createSession = async given => {
    const session = await allocate(given)
    await session.setOption(HOST_APPROVALS_OPTION_ID, 'allow')
    return session
  }
  h.host.register(other)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  await h.host.call('session/options/set', { ...source, optionId: HOST_APPROVALS_OPTION_ID, value: 'allow' })
  await assert.rejects(h.host.call('session/switchAgent', { ...source, targetRuntime: other.info.id, attemptId: 'keeps-allow' }), error => {
    assert.equal((error as { wireCode?: string }).wireCode, 'switchFailed')
    assert.match((error as Error).message, /did not confirm the requested permissions/)
    return true
  })
  await h.host.call('turn/send', { ...source, input: typed('Carry on here') })
})

// ------------------------------------------------------------------ through an ACP agent

const PEER = fileURLToPath(new URL('../../../adapter-acp/test/fixtures/fake-acp-agent.mjs', import.meta.url))

/**
 * Two accounts of one ACP agent, the way the adapter reports it: a running conversation lists its modes with no marks, and what
 * a new one is opened on marks the modes that skip every prompt and recommends the one that accepts edits only.
 */
test('an ACP agent’s yolo, bypass and accept-edits modes are not carried to the other account, and its own modes are', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  // The peer keeps a store so that it can reopen a conversation, which a switch needs of the agent it moves to.
  const account = (id: string) => new AcpRuntime({ id, name: id, command: process.execPath, args: [PEER],
    env: { FAKE_ACP_EXTRA_MODES: 'yolo,bypassPermissions,acceptEdits', FAKE_ACP_STORE: join(h.stateDir, `${id}.json`) } })
  const mine = account('fake-acp'), other = account('fake-acp-2')
  h.host.register(mine)
  h.host.register(other)
  const runtime = mine.info.id
  const modeOf = (id: string): OptionValue | undefined => findOption(h.host.registry.get(other.info.id, id as never)!.live!.options(), 'mode')?.currentValue
  const held = [['yolo', 'acceptEdits'], ['bypassPermissions', 'acceptEdits'], ['acceptEdits', 'acceptEdits'], ['terse', 'terse'], ['chatty', 'chatty']] as const
  for (const [mode, expected] of held) {
    const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
    await h.host.call('session/options/set', { runtime, sessionId: original.id, optionId: 'mode', value: mode })
    const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: `acp-${mode}` })
    assert.equal(modeOf(String(line.segments[1]!.sessionId)), expected, `a chat on ${mode} opens the other account on ${expected}`)
  }
})
