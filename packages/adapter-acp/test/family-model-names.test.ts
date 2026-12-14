import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findOption } from '@harnessdesk/protocol'

import { AcpRuntime } from '../src/index.js'

/**
 * An agent that names models by a codename family ("Gemini 4 Neon") is shown
 * under that whole name, with no description line: what the agent itself
 * calls them, never the bare codename.
 */
test('a model family keeps the full name its agent gives it, with no hint line', async (t) => {
  const runtime = new AcpRuntime({
    id: 'familyfake', name: 'Family Fake', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/family-models-acp-agent.mjs', import.meta.url))],
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/synthetic/project' })
  const model = findOption(session.options(), 'model')
  assert.equal(model?.type, 'select')
  const choices = model?.type === 'select' ? model.choices : []
  assert.deepEqual(choices.map(choice => choice.label), ['Gemini 4 Carbon', 'Gemini 4 Neon', 'Gemini 4 Hydrogen', 'Gemini 4 Argon'])
  assert.ok(choices.every(choice => choice.description === undefined), 'a family entry carries no hint line')
  const catalogue = await runtime.listModels()
  assert.deepEqual(catalogue.map(entry => entry.id), choices.map(choice => choice.value))
  assert.ok(catalogue.every(entry => entry.reasoningLevels.some(level => level.id === 'medium')))
  assert.ok(catalogue.every(entry => entry.displayName.startsWith('Gemini 4 ')))
})
