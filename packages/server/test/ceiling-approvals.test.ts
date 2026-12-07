import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HOST_APPROVALS_CEILING_REFUSAL, HOST_APPROVALS_OPTION_ID } from '@harnessdesk/protocol'
import { seatApprovalsRefusal } from '../src/ceilings/approvals.js'

test('a seat at any ceiling, or any order, is never set to allow without asking', () => {
  for (const level of ['read', 'edit', 'publish', 'merge'] as const) {
    assert.equal(seatApprovalsRefusal(HOST_APPROVALS_OPTION_ID, 'allow', { kind: 'ceiling', level }), HOST_APPROVALS_CEILING_REFUSAL, level)
  }
  assert.equal(seatApprovalsRefusal(HOST_APPROVALS_OPTION_ID, 'allow', { kind: 'permission', permission: 'publish' }), HOST_APPROVALS_CEILING_REFUSAL)
  assert.equal(seatApprovalsRefusal(HOST_APPROVALS_OPTION_ID, 'allow', { kind: 'unknown' }), HOST_APPROVALS_CEILING_REFUSAL)
})

test('asking, another control, and a conversation that is no seat are left alone', () => {
  assert.equal(seatApprovalsRefusal(HOST_APPROVALS_OPTION_ID, 'ask', { kind: 'ceiling', level: 'merge' }), null)
  assert.equal(seatApprovalsRefusal('model', 'allow', { kind: 'ceiling', level: 'merge' }), null)
  assert.equal(seatApprovalsRefusal(HOST_APPROVALS_OPTION_ID, 'allow', undefined), null)
})
