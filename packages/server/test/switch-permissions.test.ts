import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConfigOption } from '@harnessdesk/protocol'
import { switchPermissions } from '../src/switch-permissions.js'

const mode = (currentValue: string, recommendedValue?: string): ConfigOption => ({
  id: 'mode', label: 'Mode', category: '_permissions', type: 'select', currentValue,
  ...(recommendedValue ? { recommendedValue } : {}),
  choices: [{ value: 'default', label: 'Default' }, { value: 'acceptEdits', label: 'Accept edits' },
    { value: 'auto', label: 'Auto', risk: 'elevated' }, { value: 'bypass', label: 'Bypass', risk: 'high' }],
} as ConfigOption)

test('a chat whose agent starts on an elevated default can still reach the ordinary setting, and is told which', () => {
  // The agent's own config opens every chat on Auto: Auto stays refused, and Default is the way out.
  assert.throws(() => switchPermissions([mode('auto')], [mode('auto')], [], false), /Set Mode to Default before switching agents/)
  assert.throws(() => switchPermissions([mode('acceptEdits')], [mode('auto')], [], false), /Set Mode to Default before switching agents/)
  assert.deepEqual(switchPermissions([mode('default')], [mode('auto')], [], false), {})
})

test('a chat on its ordinary default switches; anything else is refused by name', () => {
  assert.deepEqual(switchPermissions([mode('acceptEdits')], [mode('acceptEdits')], [], false), {})
  assert.throws(() => switchPermissions([mode('default')], [mode('acceptEdits')], [], false), /Set Mode to Accept edits/)
})
