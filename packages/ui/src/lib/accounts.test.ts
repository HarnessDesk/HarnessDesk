import { describe, expect, it } from 'vitest'
import type { Account } from '@harnessdesk/protocol'
import { accountIdentity, accountName, accountPlan, shownDeskName } from './accounts'

it('handles a missing account label when no agent name is supplied', () => {
  const account = { kind: 'oauth', anonymous: true } as Account
  expect(accountName(account, undefined)).toBe('')
  expect(accountName({ ...account, email: 'dev@example.com' }, undefined)).toBe('dev')
  expect(accountName(account, { nickname: 'Work' })).toBe('Work')
  // A nickname typed as an address is shown as typed, and cut at the @ only
  // while addresses are hidden.
  expect(accountName(account, { nickname: 'jane@example.com' })).toBe('jane@example.com')
  expect(accountName(account, { nickname: 'jane@example.com' }, undefined, true)).toBe('jane')
})

describe('the HarnessDesk account name while addresses are hidden', () => {
  it('cuts a name that is itself an address, and never falls back to the email', () => {
    expect(shownDeskName({ name: 'jane@example.com', email: 'jane@example.com' }, true)).toBe('jane')
    expect(shownDeskName({ name: null, email: 'jane@example.com' }, true)).toBeNull()
    expect(shownDeskName({ name: 'Jane Doe', email: 'jane@example.com' }, true)).toBe('Jane Doe')
    expect(shownDeskName({ name: null, email: 'jane@example.com' }, false)).toBe('jane@example.com')
  })
})

it('prefers account nickname while preserving the address privacy rule', () => {
  expect(shownDeskName({ nickname: 'Work Jane', name: 'Jane Doe', email: 'jane@example.com' }, false)).toBe('Work Jane')
  expect(shownDeskName({ nickname: null, name: 'Jane Doe' }, false)).toBe('Jane Doe')
  expect(shownDeskName({ nickname: 'jane@example.com', name: 'Jane Doe' }, true)).toBe('jane')
})

it('names a plan by the adapter’s label, else its raw id made readable, and leaves a key’s source alone (#2429)', () => {
  expect(accountPlan({ kind: 'chatgpt', label: 'dev@example.com', planType: 'self_serve_business_prolite', planLabel: 'Business Pro Lite' })).toBe('Business Pro Lite')
  expect(accountPlan({ kind: 'cli', label: 'dev@example.com', planType: 'max' })).toBe('Max')
  expect(accountPlan({ kind: 'cli', label: 'dev@example.com', planType: 'Max 20x' })).toBe('Max 20x')
  expect(accountPlan({ kind: 'cli', label: 'dev@example.com' })).toBeNull()
  expect(accountPlan({ kind: 'externalKey', label: 'API key', planType: 'a .env in its home' })).toBe('a .env in its home')
  expect(accountIdentity({ kind: 'chatgpt', label: 'dev@example.com', email: 'dev@example.com', planType: 'self_serve_business_prolite', planLabel: 'Business Pro Lite' }))
    .toBe('dev@example.com · Business Pro Lite')
})
