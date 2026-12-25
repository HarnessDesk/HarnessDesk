import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '../src/index.js'

test('ACP reports stable native model and effort recommendations after a draft pick', async t => {
  const runtime = new AcpRuntime({ id: 'fake', name: 'Demo runtime', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))] })
  t.after(() => runtime.dispose())
  await runtime.start()
  const options = await runtime.defaultSessionOptions('/tmp/acp-recommendations')
  const model = options.find(option => option.category === 'model')!
  assert.equal(model.recommendedValue, 'small')
  const picked = await runtime.defaultSessionOptions('/tmp/acp-recommendations', { model: 'large' })
  assert.equal(picked.find(option => option.category === 'model')?.recommendedValue, 'small')
  assert.equal(picked.find(option => option.id === 'auto_approve')?.recommendedValue, false)
})

import { markAcpOptions, recommendAcpOptions } from '../src/recommendations.js'
import type { ConfigOption } from '@harnessdesk/protocol'

test('a current model pick is not a default recommendation without a native default observation (#2315)', () => {
  const options = recommendAcpOptions([{
    id: 'model', category: 'model', label: 'Model', type: 'select', currentValue: 'picked',
    choices: [{ value: 'native', label: 'Native' }, { value: 'picked', label: 'Picked' }],
  }], null)
  assert.equal(options[0]?.recommendedValue, undefined)
})

test('ACP recommends workspace editing and native default effort without widening disabled controls', () => {
  const select = (id: string, category: ConfigOption['category'], currentValue: string, values: string[]): ConfigOption => ({
    id, category, label: id, type: 'select', currentValue, choices: values.map(value => ({ value, label: value })),
  })
  const options = recommendAcpOptions([
    select('mode', 'mode', 'bypassPermissions', ['bypassPermissions', 'acceptEdits']),
    select('sandbox', '_permissions', 'disabled', ['enabled', 'disabled']),
    select('effort', 'thought_level', 'xhigh', ['default', 'medium', 'xhigh']),
    { ...select('locked', 'thought_level', 'xhigh', ['medium', 'xhigh']), disabled: 'Managed' },
  ], null)
  assert.deepEqual(options.map(option => option.recommendedValue), ['acceptEdits', 'enabled', 'default', undefined])
  assert.equal(options[0]?.currentValue, 'bypassPermissions', 'live values stay intact')
  assert.deepEqual(options[0]?.type === 'select' && options[0].choices.map(choice => choice.risk), ['high', undefined], 'skipping every prompt is marked high risk')
})

const modeList = (offered: readonly string[], more: Partial<ConfigOption> = {}): ConfigOption => ({
  id: 'mode', category: 'mode', label: 'Mode', type: 'select', currentValue: offered[0]!,
  choices: offered.map(value => ({ value, label: value })), ...more,
} as ConfigOption)

const risksOf = (option: ConfigOption | undefined): Record<string, string | null> =>
  option?.type === 'select' ? Object.fromEntries(option.choices.map(choice => [choice.value, choice.risk ?? null])) : {}

// The owner's rule: moving a chat to another account of the same agent clears every mode that lets the agent act without
// asking, and work the Lead starts never takes one. Both read the mark, so the adapter is where each such mode is named.
for (const id of ['bypassPermissions', 'yolo', 'full-access', 'full_access', 'autoApprove', 'auto_approve']) {
  test(`ACP marks the ${id} mode, which approves everything, as high risk`, () => {
    const [mode] = recommendAcpOptions([modeList(['default', id])], null)
    assert.deepEqual(risksOf(mode), { default: null, [id]: 'high' })
  })
}

// Accepting edits is not skipping every prompt, and a mode that refuses what was not allowed beforehand asks for nothing at all.
for (const id of ['acceptEdits', 'autoEdit', 'auto_edit', 'auto-edit', 'dontAsk', 'plan']) {
  test(`ACP leaves the ${id} mode unmarked`, () => {
    const [mode] = recommendAcpOptions([modeList(['default', id])], null)
    assert.deepEqual(risksOf(mode), { default: null, [id]: null })
  })
}

test('a risk the agent declares for a mode is kept, and the modes it does not mark are marked', () => {
  const declared = modeList(['default', 'yolo', 'bypassPermissions', 'full-access'])
  if (declared.type !== 'select') throw new Error('a select')
  const [mode] = recommendAcpOptions([{ ...declared, choices: declared.choices.map(choice => choice.value === 'yolo' ? { ...choice, risk: 'elevated' as const } : choice) }], null)
  assert.deepEqual(risksOf(mode), { default: null, yolo: 'elevated', bypassPermissions: 'high', 'full-access': 'high' })
})

test('marking a mode as high risk leaves the current mode and the recommended one as they were', () => {
  const [mode] = recommendAcpOptions([modeList(['yolo', 'default', 'acceptEdits'])], null)
  assert.equal(mode?.currentValue, 'yolo', 'live values stay intact')
  assert.equal(mode?.recommendedValue, 'acceptEdits')
  assert.deepEqual(risksOf(mode), { yolo: 'high', default: null, acceptEdits: null })
})

test('only a mode list and a permission list are read for them: another list with a choice of the same name is left alone', () => {
  const category = (value: ConfigOption['category']): ConfigOption => modeList(['default', 'yolo', 'full-access', 'bypassPermissions', 'auto'], { category: value })
  for (const one of ['model', 'thought_level', 'other', '_speed'] as const) {
    assert.deepEqual(risksOf(recommendAcpOptions([category(one)], 'default')[0]), { default: null, yolo: null, 'full-access': null, bypassPermissions: null, auto: null }, one)
  }
})

// Claude declares its modes as a permission list (`_permissions`, with a collaboration split), not as a mode list, and the
// owner's rule is the same for it: Bypass is one of the modes that approve everything, so it carries the mark too.
const permissionList = (offered: readonly string[], more: Partial<ConfigOption> = {}): ConfigOption => ({
  id: 'mode', category: '_permissions', label: 'Mode', type: 'select', currentValue: offered[0]!,
  choices: offered.map(value => ({ value, label: value })), ...more,
} as ConfigOption)

test('a permission list shaped like Claude’s has Bypass marked high risk and Auto elevated and nothing else, and is given no recommendation', () => {
  const claude = permissionList(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'], { collaboration: { planValue: 'plan', actValue: 'default' } })
  const [list] = recommendAcpOptions([claude], null)
  assert.deepEqual(risksOf(list), { default: null, acceptEdits: null, plan: null, auto: 'elevated', dontAsk: null, bypassPermissions: 'high' })
  assert.equal(list?.currentValue, 'default', 'live values stay intact')
  assert.equal(list?.recommendedValue, undefined, 'only the marking reads a permission list: the recommended mode stays the mode list’s')
  assert.deepEqual(list?.collaboration, { planValue: 'plan', actValue: 'default' }, 'the split between Act and Plan is kept')
})

test('a permission list marks every mode that approves everything, and none that does not', () => {
  for (const id of ['bypassPermissions', 'yolo', 'full-access', 'full_access', 'autoApprove', 'auto_approve']) {
    assert.deepEqual(risksOf(recommendAcpOptions([permissionList(['default', id])], null)[0]), { default: null, [id]: 'high' }, id)
  }
  for (const id of ['acceptEdits', 'autoEdit', 'auto_edit', 'auto-edit', 'dontAsk', 'plan']) {
    assert.deepEqual(risksOf(recommendAcpOptions([permissionList(['default', id])], null)[0]), { default: null, [id]: null }, id)
  }
})

// The owner's rule is that every "allow" is cleared, and Auto is one: the agent decides which actions need approval, so the person
// is no longer asked about each. It is marked elevated, not high: it is not the mode that skips every prompt, and the chip's tone
// says so. The mark is one id in `ELEVATED_MODE_IDS` (recommendations.ts), apart from the ids marked high.
test('ACP marks Auto, in a mode list and in a permission list, as elevated', () => {
  assert.deepEqual(risksOf(recommendAcpOptions([modeList(['default', 'auto'])], null)[0]), { default: null, auto: 'elevated' })
  assert.deepEqual(risksOf(recommendAcpOptions([permissionList(['default', 'auto'])], null)[0]), { default: null, auto: 'elevated' })
})

test('Auto is marked without moving the current mode or the recommended one, and a risk the agent declared for it is kept', () => {
  const [mode] = recommendAcpOptions([modeList(['auto', 'default', 'acceptEdits'])], null)
  assert.equal(mode?.currentValue, 'auto', 'live values stay intact')
  assert.equal(mode?.recommendedValue, 'acceptEdits')
  assert.deepEqual(risksOf(mode), { auto: 'elevated', default: null, acceptEdits: null })
  const declared = modeList(['default', 'auto'])
  if (declared.type !== 'select') throw new Error('a select')
  const kept = recommendAcpOptions([{ ...declared, choices: declared.choices.map(choice => choice.value === 'auto' ? { ...choice, risk: 'high' as const } : choice) }], null)[0]
  assert.deepEqual(risksOf(kept), { default: null, auto: 'high' })
})

test('a mode that is only named like Auto is not marked as elevated', () => {
  for (const id of ['automatic', 'Auto', 'auto-review', 'autopilot', 'dontAsk', 'acceptEdits', 'autoEdit']) {
    assert.deepEqual(risksOf(recommendAcpOptions([modeList(['default', id])], null)[0]), { default: null, [id]: null }, id)
  }
})

test('a permission list that is on Bypass is marked without being moved off it', () => {
  const [list] = recommendAcpOptions([permissionList(['bypassPermissions', 'default', 'acceptEdits'])], null)
  assert.equal(list?.currentValue, 'bypassPermissions', 'live values stay intact')
  assert.equal(list?.recommendedValue, undefined)
  assert.deepEqual(risksOf(list), { bypassPermissions: 'high', default: null, acceptEdits: null })
})

test('a permission list that offers none of those modes is left as it was, and a permission switch has nothing to mark', () => {
  const sandbox = permissionList(['enabled', 'disabled'], { id: 'sandbox' })
  const approve: ConfigOption = { id: 'auto_approve', category: '_permissions', label: 'Approve', type: 'boolean', currentValue: true }
  const [list, toggle] = recommendAcpOptions([sandbox, approve], null)
  assert.deepEqual(list, { ...sandbox, recommendedValue: 'enabled' })
  assert.deepEqual(toggle, { ...approve, recommendedValue: false })
})

test('a live session marks a mode that skips every prompt for the desk’s own decisions, and draws its options as before', async t => {
  const runtime = new AcpRuntime({ id: 'fake', name: 'Demo runtime', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))], env: { FAKE_ACP_EXTRA_MODES: 'yolo,auto' } })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/tmp/acp-marked-options' })
  const mode = (options: readonly ConfigOption[]) => risksOf(options.find(option => option.category === 'mode'))
  assert.deepEqual([mode(session.options())['yolo'], mode(session.options())['auto']], [null, null])
  assert.deepEqual([mode(session.markedOptions!())['yolo'], mode(session.markedOptions!())['auto']], ['high', 'elevated'])
})

test('commands run outside the sandbox are marked for the desk’s own decisions only', () => {
  const sandbox: ConfigOption = { id: 'sandbox', category: 'other', label: 'Sandbox', type: 'select', currentValue: 'disabled', choices: [{ value: 'enabled', label: 'On' }, { value: 'disabled', label: 'Off' }] }
  assert.deepEqual([risksOf(markAcpOptions([sandbox])[0]), risksOf(recommendAcpOptions([sandbox], null)[0])], [{ enabled: null, disabled: 'high' }, { enabled: null, disabled: null }])
})
