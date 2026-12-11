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

import { recommendAcpOptions } from '../src/recommendations.js'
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

test('only a mode list is read for them: another list with a choice of the same name is left alone', () => {
  const category = (value: ConfigOption['category']): ConfigOption => modeList(['default', 'yolo', 'full-access', 'bypassPermissions'], { category: value })
  for (const one of ['model', 'thought_level', 'other'] as const) {
    assert.deepEqual(risksOf(recommendAcpOptions([category(one)], 'default')[0]), { default: null, yolo: null, 'full-access': null, bypassPermissions: null }, one)
  }
})
