import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FlowJobRole, FlowStepOutput } from '@harnessdesk/protocol'
import { resolveFlowStepInputs } from '../src/flow-step-inputs.js'

const role: FlowJobRole = { id: 'upload', kind: 'job', job: { plugin: 'release', kind: 'upload', timeout: 60,
  input: { file: { $ref: 'steps.archive.result.file' }, build: { $ref: 'inputs.build' }, literal: 'inputs.build' } } }
const archive: FlowStepOutput = { role: 'archive', card: 1, run: 'run', operation: 'op', kind: 'job', outcome: 'succeeded',
  artifacts: [], result: { file: [false, 2, null] }, endedAt: 1 }

test('job inputs preserve ancestor types and require one unambiguous own value', () => {
  assert.deepEqual(resolveFlowStepInputs(role, { build: '42' }, [archive]), { file: [false, 2, null], build: '42', literal: 'inputs.build' })
  assert.throws(() => resolveFlowStepInputs(role, {}, [archive]))
  assert.throws(() => resolveFlowStepInputs(role, { build: '42' }, []))
  assert.throws(() => resolveFlowStepInputs(role, { build: '42' }, [archive, archive]))
  assert.throws(() => resolveFlowStepInputs(role, { build: '42' }, [{ ...archive, result: {} }]))
  assert.throws(() => resolveFlowStepInputs({ id: 'approve', kind: 'consent', consent: { plugin: 'release', action: 'publish', for: 'upload', timeout: 60,
    details: { file: { $ref: 'steps.archive.result.file' } } } }, {}, [archive]))
})

test('failed and cancelled jobs never supply results', () => {
  for (const outcome of ['failed', 'cancelled'] as const) {
    assert.throws(() => resolveFlowStepInputs(role, { build: '42' }, [{ ...archive, outcome }]))
  }
})

test('native objects cannot masquerade as JSON', () => {
  for (const file of [new Date(), new Map()]) {
    const step = { ...archive, result: { file } } as unknown as FlowStepOutput
    assert.throws(() => resolveFlowStepInputs(role, { build: '42' }, [step]))
  }
})
