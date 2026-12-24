import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as contract from '../src/index.js'

const schemas = contract as unknown as Record<string, { safeParse(value: unknown): { success: boolean } }>
const deskId = 'A'.repeat(22)
test('desk link schemas distinguish polling from browser approval and validate proofs', () => {
  assert.ok(schemas['StartDeskLinkRequest'], 'desk link must be in the shared contract')
  assert.equal(schemas['StartDeskLinkRequest']!.safeParse({ deskPub: 'A'.repeat(43), name: 'Studio Mac', challenge: 'A'.repeat(43), sig: 'A'.repeat(86) }).success, true)
  assert.equal(schemas['PollDeskLinkRequest']!.safeParse({ userCode: 'ABCD-EFGH' }).success, false)
  assert.equal(schemas['DeskLinkCodeRequest']!.safeParse({ pollSecret: 'A'.repeat(43) }).success, false)
  assert.equal(schemas['PollDeskLinkResponse']!.safeParse({ status: 'approved', deskId }).success, true)
  assert.equal(schemas['PollDeskLinkResponse']!.safeParse({ status: 'approved' }).success, false)
})
test('desk account schemas validate identity and phone data without inventing missing fields', () => {
  assert.ok(schemas['DeskAccountResponse'], 'desk account response must be shared')
  const response = { account: { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }, desk: { deskId, name: 'Studio Mac' }, phones: [{ deviceId: deskId, name: 'Phone', lastSeenAt: null }] }
  assert.equal(schemas['DeskAccountResponse']!.safeParse(response).success, true)
  assert.equal(schemas['DeskAccountResponse']!.safeParse({ ...response, account: { name: null, email: null, pictureUrl: 'javascript:alert(1)' } }).success, false)
  // Whether the service makes codes for assistants: an older one does not say, and a later one may say no.
  for (const said of [{}, { assistants: true }, { assistants: false }]) assert.deepEqual(contract.DeskAccountResponse.parse({ ...response, ...said }), { ...response, ...said })
  assert.equal(schemas['RenameDeskRequest']!.safeParse({ name: ' ' }).success, false)
  assert.equal(schemas['RevokeDeskRequest']!.safeParse({ deskId: 'bad' }).success, false)
})


test('account identity remains compatible and validates stable id and nickname', () => {
  const base = { name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null }
  assert.equal(contract.AccountProfile.safeParse(base).success, true)
  assert.deepEqual(contract.AccountProfile.parse({ ...base, id: 'acct-a', nickname: '  Jane  ' }), { ...base, id: 'acct-a', nickname: 'Jane' })
  for (const id of ['', 'a'.repeat(257)]) assert.equal(contract.AccountProfile.safeParse({ ...base, id }).success, false)
  for (const nickname of ['', ' ', 'a'.repeat(81), 1]) assert.equal(contract.AccountProfile.safeParse({ ...base, nickname }).success, false)
  assert.equal(contract.AccountProfile.safeParse({ ...base, nickname: null }).success, true)
})

test('account profile updates accept exactly a nickname or explicit reset', () => {
  const update = schemas['UpdateAccountProfileRequest']
  assert.ok(update, 'nickname mutation must be shared')
  assert.equal(update.safeParse({ nickname: 'Jane' }).success, true)
  assert.equal(update.safeParse({ nickname: null }).success, true)
  for (const value of [{}, { nickname: '' }, { nickname: ' ' }, { nickname: 'a'.repeat(81) }, { nickname: 1 }, { nickname: 'Jane', accountId: 'acct-b' }, { nickname: 'Jane', name: 'Other' }, { nickname: null, email: 'other@example.com' }]) assert.equal(update.safeParse(value).success, false)
})

// #2743: signing the same computer in again reuses its record instead of adding a second one.
test('a sign-in may name the record it replaces, and only a real desk id', () => {
  const start = { deskPub: 'A'.repeat(43), name: 'Studio Mac', challenge: 'A'.repeat(43), sig: 'A'.repeat(86) }
  assert.equal(contract.StartDeskLinkRequest.safeParse({ ...start, replaces: deskId, recordSecret: 'A'.repeat(43) }).success, true)
  assert.equal(contract.StartDeskLinkRequest.safeParse({ ...start, replaces: 'bad' }).success, false)
  assert.equal(contract.StartDeskLinkRequest.safeParse({ ...start, recordSecret: 'A'.repeat(22) }).success, false, 'a record secret is 32 bytes')
  // An older service strips the field, so a desk that sends it still starts a sign-in there.
  assert.equal('replaces' in contract.StartDeskLinkRequest.omit({ replaces: true }).parse({ ...start, replaces: deskId }), false)
  const session = { deskPub: 'A'.repeat(43), challenge: 'A'.repeat(43), sig: 'A'.repeat(86) }
  assert.equal(contract.DeskSessionRequest.safeParse(session).success, true)
  assert.equal(contract.DeskSessionRequest.safeParse({ ...session, deskId, recordSecret: 'A'.repeat(43) }).success, true)
  assert.equal(contract.DeskSessionRequest.safeParse({ ...session, deskId: 'bad' }).success, false)
})
test('the approval page learns what approving reuses and may remove a stale copy in the same approval', () => {
  const lookup = { name: 'Studio Mac', deskId, expiresAt: 1 }
  assert.equal(contract.LookupDeskLinkResponse.safeParse(lookup).success, true, 'an older service says neither')
  assert.equal(contract.LookupDeskLinkResponse.safeParse({ ...lookup, replaces: { deskId, name: 'Studio Mac' }, sameName: [{ deskId, createdAt: 1 }] }).success, true)
  assert.equal(contract.LookupDeskLinkResponse.safeParse({ ...lookup, sameName: Array.from({ length: 9 }, () => ({ deskId, createdAt: 1 })) }).success, false)
  assert.equal(contract.ApproveDeskLinkRequest.safeParse({ userCode: 'ABCD-EFGH' }).success, true)
  assert.equal(contract.ApproveDeskLinkRequest.safeParse({ userCode: 'ABCD-EFGH', remove: [deskId] }).success, true)
  assert.equal(contract.ApproveDeskLinkRequest.safeParse({ userCode: 'ABCD-EFGH', remove: ['bad'] }).success, false)
  assert.equal(contract.ApproveDeskLinkRequest.safeParse({ userCode: 'ABCD-EFGH', remove: Array.from({ length: 9 }, () => deskId) }).success, false)
})
