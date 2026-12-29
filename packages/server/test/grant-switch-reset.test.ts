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
 * Allow without asking, a mode the runtime marks (an agent's bypass or yolo mode), an approval policy of never, a full-access
 * sandbox. The new account asks again, on the first of these that widens nothing on either list and that it accepts: the setting
 * its agent recommends, the one it opens on, then its first choice. An account with none of them is refused. Settings that are
 * not elevated carry as they were.
 */

type Values = Record<string, OptionValue>
interface More { readonly category?: OptionCategory; readonly recommendedValue?: OptionValue }

const choice = (value: string, risk?: OptionChoice['risk']): OptionChoice => ({ value, label: value, ...(risk ? { risk } : {}) })

/** One permission control as a runtime lists it. */
const control = (id: string, currentValue: string, offered: readonly OptionChoice[], more: More = {}): SelectOption =>
  ({ type: 'select', id, label: id, category: '_permissions', currentValue, choices: offered, ...more })

const toggle = (id: string, currentValue: boolean, more: More = {}): BooleanOption =>
  ({ type: 'boolean', id, label: id, category: '_permissions', currentValue, ...more })

/**
 * An agent's modes. `marked` says whether it flags the ones that widen what it may do: `raised` stands for any mode a runtime
 * marks elevated, and `yolo` and `bypassPermissions` for those it marks high.
 */
const modes = (current: string, marked: boolean, recommended?: string): SelectOption => control('mode', current, [
  choice('plan'), choice('default'),
  choice('raised', marked ? 'elevated' : undefined),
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
  { name: 'a mode the runtime marks elevated', source: [modes('raised', true)], target: [modes('default', true, 'default')], expected: { mode: 'default' } },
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

/** What a switch is refused with when the new account has no ordinary setting at all to put in an elevated one's place. */
const NO_ORDINARY = /has no ordinary permission setting to start this chat on/

/** A control with some of its choices switched off by a policy. */
const unavailable = (option: SelectOption, ...values: string[]): SelectOption =>
  ({ ...option, choices: option.choices.map(one => values.includes(one.value) ? { ...one, disabled: 'Set by policy.' } : one) })

/** A control offering only some of its choices. */
const only = (option: SelectOption, ...values: string[]): SelectOption =>
  ({ ...option, choices: option.choices.filter(one => values.includes(one.value)) })

/** A control with some choices marked on its own list. */
const marking = (option: SelectOption, risk: NonNullable<OptionChoice['risk']>, ...values: string[]): SelectOption =>
  ({ ...option, choices: option.choices.map(one => values.includes(one.value) ? { ...one, risk } : one) })

interface Fall { readonly name: string; readonly source: readonly ConfigOption[]; readonly target: readonly ConfigOption[]; readonly lands: Values }

// An elevated choice is replaced by the first of what the new account recommends, what it opens on and its first choice that is
// marked on neither list and that it accepts. Each row has the steps before it fail, so each step is the one that decides.
const falls: readonly Fall[] = [
  { name: 'the setting the new account recommends', source: [policy('never')], target: [policy('untrusted')], lands: { approvals: 'on-request' } },
  { name: 'the setting it opens on, when it recommends nothing', source: [policy('never')], target: [unrecommended(policy('untrusted'))], lands: { approvals: 'untrusted' } },
  { name: 'the setting it opens on, when it recommends the elevated one', source: [policy('never')], target: [{ ...policy('on-failure'), recommendedValue: 'never' }], lands: { approvals: 'on-failure' } },
  { name: 'the setting it opens on, when it recommends one it does not offer', source: [policy('never')], target: [{ ...policy('untrusted'), recommendedValue: 'on-demand' }], lands: { approvals: 'untrusted' } },
  { name: 'the setting it opens on, when its policy has switched off the one it recommends', source: [policy('never')], target: [unavailable(policy('untrusted'), 'on-request')], lands: { approvals: 'untrusted' } },
  { name: 'the setting it opens on, though its whole control is switched off', source: [policy('never')], target: [{ ...policy('untrusted'), disabled: 'Set by policy.' }], lands: { approvals: 'untrusted' } },
  { name: 'its first choice, when it opens on the elevated one and recommends nothing else', source: [policy('never')], target: [unrecommended(policy('never'))], lands: { approvals: 'untrusted' } },
  { name: 'its first choice, when it recommends the elevated one and opens on it', source: [policy('never')], target: [{ ...policy('never'), recommendedValue: 'never' }], lands: { approvals: 'untrusted' } },
  { name: 'its first choice that is not elevated, when the first one is', source: [policy('never')],
    target: [control('approvals', 'never', [choice('never', 'high'), choice('on-request')])], lands: { approvals: 'on-request' } },
  { name: 'its first choice that is switched on, when the first one is switched off', source: [policy('never')],
    target: [unrecommended(unavailable(policy('never'), 'untrusted'))], lands: { approvals: 'on-failure' } },
  { name: 'its first choice that the conversation does not mark, when the conversation marks the first one', source: [marking(policy('never'), 'elevated', 'untrusted')],
    target: [unrecommended(policy('never'))], lands: { approvals: 'on-failure' } },
  { name: 'off, for a switch that is on where the new account opens with it on', source: [toggle('auto_approve', true)], target: [toggle('auto_approve', true)], lands: { auto_approve: false } },
  { name: 'Ask me, where the new account recommends Allow without asking', source: [hostApprovalsOption('allow')],
    target: [{ ...hostApprovalsOption('allow'), recommendedValue: 'allow' }], lands: { [HOST_APPROVALS_OPTION_ID]: 'ask' } },
  // Nothing but the control's id and its value say this is the host's own Approvals, so a runtime that does not mark Allow is still read.
  { name: 'Ask me, where no runtime marks Allow without asking and the new account recommends it', source: [unmarkedApprovals('allow')],
    target: [{ ...unmarkedApprovals('ask'), recommendedValue: 'allow' }], lands: { [HOST_APPROVALS_OPTION_ID]: 'ask' } },
  { name: 'Ask me, where no runtime marks Allow without asking and the new account opens on it', source: [unmarkedApprovals('allow')],
    target: [{ ...unmarkedApprovals('allow'), recommendedValue: 'allow' }], lands: { [HOST_APPROVALS_OPTION_ID]: 'ask' } },
  // A running conversation lists no marks on an agent's modes, but what a new one opens on does.
  { name: 'its first mode, where only the new account marks the one it opens on', source: [modes('bypassPermissions', false)],
    target: [unrecommended(modes('bypassPermissions', true))], lands: { mode: 'plan' } },
  { name: 'its first mode that the conversation does not mark, where the conversation marks the ordinary default itself', source: [marking(modes('bypassPermissions', true), 'elevated', 'default')],
    target: [modes('default', false, 'default')], lands: { mode: 'plan' } },
  { name: 'each control of several on its own, and the ordinary ones as they were', source: [modes('plan', true), policy('never'), sandbox(':danger-full-access'), toggle('auto_approve', false)],
    target: [modes('default', true, 'default'), unrecommended(policy('never')), sandbox(':workspace'), toggle('auto_approve', false, { recommendedValue: false })],
    lands: { mode: 'plan', approvals: 'untrusted', permissions: ':workspace', auto_approve: false } },
]

for (const one of falls) {
  test(`an elevated choice falls back to ${one.name}`, () => {
    assert.deepEqual(sameAgentSwitch(one.source, one.target), one.lands)
  })
}

// Codex lists its sandbox as profiles: read only, workspace write and full access, and recommends workspace write.
test('a Codex-shaped account whose recommended workspace profile is refused and whose own is full access falls back to read only', () => {
  const refused = unavailable(sandbox(':danger-full-access'), ':workspace')
  assert.equal(refuseOptionValue(refused, ':workspace'), 'Set by policy.', 'the account refuses what it recommends')
  assert.deepEqual(sameAgentSwitch([sandbox(':danger-full-access')], [refused]), { permissions: ':read-only' })
  // Before it is refused, the recommendation is what it lands on.
  assert.deepEqual(sameAgentSwitch([sandbox(':danger-full-access')], [sandbox(':danger-full-access')]), { permissions: ':workspace' })
})

const nowhere: readonly { readonly name: string; readonly source: readonly ConfigOption[]; readonly target: readonly ConfigOption[] }[] = [
  { name: 'every setting the new account offers is elevated', source: [policy('never')],
    target: [control('approvals', 'never', [choice('never', 'high'), choice('always', 'elevated')])] },
  { name: 'every ordinary setting it offers is switched off', source: [policy('never')], target: [unavailable(policy('never'), 'untrusted', 'on-failure', 'on-request')] },
  { name: 'its whole control is switched off on the elevated setting', source: [policy('never')], target: [{ ...policy('never'), disabled: 'Set by policy.' }] },
  { name: 'a switch is on and cannot be turned off', source: [toggle('auto_approve', true)], target: [{ ...toggle('auto_approve', true), disabled: 'Set by policy.' }] },
  { name: 'the host’s Approvals offers only Allow without asking', source: [hostApprovalsOption('allow')],
    target: [only({ ...hostApprovalsOption('allow'), recommendedValue: 'allow' }, 'allow')] },
  { name: 'the new account marks everything it offers for a mode', source: [modes('bypassPermissions', false)],
    target: [control('mode', 'bypassPermissions', [choice('bypassPermissions', 'high'), choice('yolo', 'high')], { category: 'mode' })] },
  { name: 'the conversation marks everything the new account offers for a mode', source: [control('mode', 'yolo', [choice('yolo', 'high'), choice('default', 'elevated')], { category: 'mode' })],
    target: [control('mode', 'default', [choice('default')], { category: 'mode', recommendedValue: 'default' })] },
  // Nothing is carried when one of several controls has nowhere to go: the whole switch is refused.
  { name: 'one of several controls has nowhere to go', source: [modes('plan', true), policy('never')],
    target: [modes('default', true, 'default'), control('approvals', 'never', [choice('never', 'high')])] },
]

for (const one of nowhere) {
  test(`a switch is refused, and says why, when ${one.name}`, () => {
    assert.throws(() => sameAgentSwitch(one.source, one.target), error => {
      assert.match((error as Error).message, NO_ORDINARY)
      // Nothing the person chooses on the conversation puts an ordinary setting on an account that offers none.
      assert.doesNotMatch((error as Error).message, /Choose ordinary permission settings/)
      assert.match((error as Error).message, /original chat remains active/)
      return true
    })
  })
}

test('a choice that is not elevated is still refused when the new account cannot hold it', () => {
  assert.throws(() => sameAgentSwitch([modes('plan', true)], [control('mode', 'default', [choice('default')], { category: 'mode' })]), /cannot preserve this permission setting/)
  assert.throws(() => sameAgentSwitch([policy('untrusted')], [{ ...sandbox(':workspace'), id: 'other' }]), /cannot preserve this permission setting/)
  assert.throws(() => sameAgentSwitch([policy('untrusted')], [policy('on-request'), sandbox(':workspace')]), /different permission controls/)
  assert.throws(() => sameAgentSwitch([modes('plan', true), { ...control('profile', 'work', [choice('work')]), category: '_profile' }], [modes('default', true, 'default')]), /custom agent profile/)
})

test('switching accounts puts the first setting that neither list marks in an elevated one’s place, and refuses only when there is none', () => {
  const values = ['safe', 'plan', 'raised', 'high']
  const marks: Readonly<Record<string, OptionChoice['risk']>> = { raised: 'elevated', high: 'high' }
  const level = (current: string, offered: readonly string[], marked: boolean, recommended?: string): SelectOption =>
    control('level', current, offered.map(value => choice(value, marked ? marks[value] : undefined)), recommended === undefined ? {} : { recommendedValue: recommended })
  // Every non-empty set of the choices a new account may offer.
  const subsets = values.reduce<string[][]>((sets, value) => sets.flatMap(set => [set, [...set, value]]), [[]]).filter(set => set.length > 0)
  const seen = { carried: 0, unlisted: 0, replaced: 0, refused: 0 }
  for (const sourceMarks of [true, false]) for (const targetMarks of [true, false]) for (const held of values)
    for (const offered of subsets) for (const opens of offered) for (const recommended of [undefined, ...values]) {
      const where = `source ${held}${sourceMarks ? '' : ' (unmarked)'}, new account offers ${offered.join('/')}${targetMarks ? '' : ' (unmarked)'}, opens on ${opens}, recommends ${recommended ?? 'nothing'}`
      // A choice is elevated when a list that carries it marks it, whichever list that is.
      const raised = (value: string): boolean => marks[value] !== undefined && (sourceMarks || targetMarks && offered.includes(value))
      const run = () => sameAgentSwitch([level(held, values, sourceMarks)], [level(opens, offered, targetMarks, recommended)])['level']
      if (!raised(held)) {
        if (offered.includes(held)) { assert.equal(run(), held, `${where}: an ordinary value is carried`); seen.carried += 1 }
        else { assert.throws(run, /cannot preserve this permission setting/, where); seen.unlisted += 1 }
        continue
      }
      // The first of what it recommends, what it opens on and its choices in the order it lists them that it offers and no list marks.
      const expected = [recommended, opens, ...offered].find(value => value !== undefined && offered.includes(value) && !raised(value))
      if (expected === undefined) { assert.throws(run, NO_ORDINARY, where); seen.refused += 1 }
      else {
        const picked = run()
        assert.equal(picked, expected, `${where}: an elevated value is replaced by the first ordinary setting`)
        assert.equal(raised(String(picked)), false, `${where}: a marked value was set`)
        seen.replaced += 1
      }
    }
  assert.ok(seen.carried > 0 && seen.unlisted > 0 && seen.replaced > 0 && seen.refused > 0, JSON.stringify(seen))
})

/**
 * The rules for two different agents, written out apart from the code: the chat must sit on its own agent's ordinary
 * setting, and the new chat opens on the new agent's. "Ordinary" is the first value that widens nothing of the one the
 * agent recommends, the one it opens on, then its choices in order: a config that starts every chat on an elevated
 * setting opens one step down instead of being refused. Nothing elevated is ever carried or opened on.
 */
const crossAgentRule = (source: readonly ConfigOption[], sourceDefaults: readonly ConfigOption[], target: readonly ConfigOption[]): Values => {
  const raised = (option: ConfigOption, value: OptionValue): boolean => option.type === 'boolean'
    ? option.category === '_permissions' && !!value
    : !!option.choices.find(one => one.value === value)?.risk || (option.id === HOST_APPROVALS_OPTION_ID && value === 'allow')
  const ordinaryOf = (option: ConfigOption, accept: (value: OptionValue) => boolean = () => true): OptionValue | undefined => {
    const offered = option.type === 'select' ? option.choices.filter(one => !one.disabled).map(one => one.value) : [false, true]
    return [option.recommendedValue, option.currentValue, ...offered].find((value): value is OptionValue =>
      value !== undefined && !raised(option, value) && accept(value))
  }
  if ([...source, ...target].some(option => option.category === '_profile' && !!option.currentValue))
    throw new Error('This chat uses a custom agent profile. Select ordinary permission settings before switching.')
  const result: Values = {}
  for (const option of source.filter(isSwitchPermission)) {
    const defaults = sourceDefaults.find(one => one.id === option.id && one.type === option.type)
    const wanted = defaults ? ordinaryOf(defaults) : undefined
    if (!defaults || wanted === undefined || option.currentValue !== wanted || raised(option, option.currentValue))
      throw new Error('This chat has custom permissions.')
  }
  for (const option of target.filter(isSwitchPermission)) {
    const wanted = ordinaryOf(option, value => refuseOptionValue(option, value) === null)
    if (wanted === undefined) throw new Error('The new agent offers no ordinary choice.')
    result[option.id] = wanted
  }
  return result
}

const outcome = (run: () => Values): { readonly picks: Values } | { readonly refused: string } => {
  try { return { picks: run() } } catch (error) { return { refused: (error as Error).message } }
}

test('two different agents switch only from the chat’s ordinary setting, and the new chat opens on the new agent’s ordinary setting', () => {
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
      const expected = outcome(() => crossAgentRule(source, sourceDefaults, target))
      // The refusal names the setting to change; the rule above only says which kind of refusal it is.
      assert.deepEqual('picks' in now ? now : { refused: /before switching agents\.$/.test(now.refused) ? 'This chat has custom permissions.'
        : /offers no ordinary choice/.test(now.refused) ? 'The new agent offers no ordinary choice.' : now.refused }, expected,
        `source ${held}/${auto}, its defaults ${sourceOpens} recommending ${sourceRecommends}, new agent ${targetOpens} recommending ${targetRecommends}/${targetAuto}`)
      kinds['picks' in now ? 'picks' : 'refused'] += 1
      cases += 1
    }
  assert.ok(kinds.picks > 0 && kinds.refused > 0 && cases === 4 * 4 * 5 * 4 * 5 * 4, JSON.stringify({ ...kinds, cases }))
  assert.throws(() => switchPermissions([hostApprovalsOption('allow')], [hostApprovalsOption('ask')], [hostApprovalsOption('ask')], false), /before switching agents/)
  // A new agent whose Approvals open on Allow without asking is opened on Ask instead: never carried, never opened on.
  assert.deepEqual(switchPermissions([hostApprovalsOption('ask')], [hostApprovalsOption('ask')], [hostApprovalsOption('allow')], false), { [HOST_APPROVALS_OPTION_ID]: 'ask' })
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

test('a mode the runtime marks, such as bypass or yolo, is not carried to the other account', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  const theirs = governed(other, shape, ordinary)
  const runtime = h.runtime.info.id
  for (const mode of ['bypassPermissions', 'yolo', 'raised']) {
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

test('an elevated setting the other account recommends nothing for lands on its first ordinary choice', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  // The other account opens on Never ask and recommends nothing else.
  const theirs = governed(other, values => shape(values).map(option => option.id === 'approvals' ? unrecommended(option) : option), { ...ordinary, approvals: 'never' })
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  mine.held.get(String(original.id))!['approvals'] = 'never'
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: 'first-ordinary' })
  const opened = String(line.segments[1]!.sessionId)
  const expected = { ...ordinary, approvals: 'untrusted' }
  assert.deepEqual(theirs.held.get(opened), expected, 'the new chat holds its first ordinary choice')
  assert.deepEqual(theirs.asked.get(opened), expected, 'and was asked for it')
})

test('an account that offers no ordinary setting for an elevated one refuses the switch, and the original chat stays active', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const other = new FakeRuntime({ id: runtimeId('fake-2') })
  h.host.register(other)
  const mine = governed(h.runtime, shape, ordinary)
  // The other account opens on Never ask, and it is all it offers for that control.
  governed(other, values => shape(values).map(option => option.id === 'approvals' ? control('approvals', String(values['approvals']), [choice('never', 'high')]) : option), { ...ordinary, approvals: 'never' })
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  mine.held.get(String(original.id))!['approvals'] = 'never'
  await assert.rejects(h.host.call('session/switchAgent', { ...source, targetRuntime: other.info.id, attemptId: 'no-ordinary' }), error => {
    assert.match((error as Error).message, NO_ORDINARY)
    assert.doesNotMatch((error as Error).message, /Choose ordinary permission settings/)
    return true
  })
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
 * a new one is opened on marks the modes that skip every prompt high and Auto elevated, and recommends the one that accepts
 * edits only.
 */
test('an ACP agent’s yolo, bypass and auto modes are not carried to the other account, and its accept-edits and own modes are', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  // The peer keeps a store so that it can reopen a conversation, which a switch needs of the agent it moves to.
  const account = (id: string) => new AcpRuntime({ id, name: id, command: process.execPath, args: [PEER],
    env: { FAKE_ACP_EXTRA_MODES: 'yolo,bypassPermissions,acceptEdits,auto', FAKE_ACP_STORE: join(h.stateDir, `${id}.json`) } })
  const mine = account('fake-acp'), other = account('fake-acp-2')
  h.host.register(mine)
  h.host.register(other)
  const runtime = mine.info.id
  const modeOf = (id: string): OptionValue | undefined => findOption(h.host.registry.get(other.info.id, id as never)!.live!.options(), 'mode')?.currentValue
  const held = [['yolo', 'acceptEdits'], ['bypassPermissions', 'acceptEdits'], ['auto', 'acceptEdits'], ['acceptEdits', 'acceptEdits'], ['terse', 'terse'], ['chatty', 'chatty']] as const
  for (const [mode, expected] of held) {
    const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
    await h.host.call('session/options/set', { runtime, sessionId: original.id, optionId: 'mode', value: mode })
    const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: `acp-${mode}` })
    assert.equal(modeOf(String(line.segments[1]!.sessionId)), expected, `a chat on ${mode} opens the other account on ${expected}`)
  }
})

/**
 * A switch to another agent starts the new conversation on that agent's ordinary setting: what it opens on, unless that widens
 * what it may do, and then one step down. Auto, where the agent leaves the approving to itself, is such a mode though nothing in
 * what the agent lists says so: the adapter marks it, and the mark is all that keeps the new chat off it (final review M1). Before
 * the merge with the tester fix that opens a switched chat one step down, this switch was refused instead.
 */
test('a switch to another agent that opens on Auto opens the new chat one step down, never on Auto, and one that opens on an ordinary mode keeps it (final review M1)', async t => {
  const h = await start()
  t.after(() => stop(h))
  // An agent that lists Auto and nothing that accepts edits only, so that it recommends no mode over the one it opens on: only the
  // mark on Auto can keep the new chat off it.
  const target = new AcpRuntime({ id: 'fake-acp', name: 'fake-acp', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_EXTRA_MODES: 'auto', FAKE_ACP_STORE: join(h.stateDir, 'fake-acp.json') } })
  let opensOn = 'auto'
  const listed = target.defaultSessionOptions.bind(target)
  target.defaultSessionOptions = (cwd, values, request) => listed(cwd, { ...values, mode: opensOn }, request)
  h.host.register(target)
  const runtime = h.runtime.info.id
  const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const source = { runtime, sessionId: original.id }
  const stepped = await h.host.call('session/switchAgent', { ...source, targetRuntime: target.info.id, attemptId: 'opens-on-auto' })
  assert.equal(findOption(h.host.registry.get(target.info.id, stepped.segments[1]!.sessionId as never)!.live!.options(), 'mode')?.currentValue, 'chatty',
    'the new chat opens on the first mode that is not marked, not on Auto')
  // What it was kept off.
  const mode = findOption(await target.defaultSessionOptions(h.stateDir, {}, { fresh: true }), 'mode')
  assert.equal(mode?.currentValue, 'auto', 'it opens on Auto')
  assert.equal(mode?.recommendedValue, undefined, 'and recommends nothing over it')
  assert.equal(mode?.type === 'select' && mode.choices.find(one => one.value === 'auto')?.risk, 'elevated', 'Auto is marked')
  // The same agent opening on a mode that is not marked opens the new chat on that mode.
  opensOn = 'terse'
  const other = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
  const line = await h.host.call('session/switchAgent', { runtime, sessionId: other.id, targetRuntime: target.info.id, attemptId: 'opens-on-terse' })
  assert.equal(findOption(h.host.registry.get(target.info.id, line.segments[1]!.sessionId as never)!.live!.options(), 'mode')?.currentValue, 'terse')
})
