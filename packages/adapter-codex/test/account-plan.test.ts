import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mapAccount } from '../src/mapping/account.js'

test('a ChatGPT account carries its plan’s name beside the raw id (#2429)', () => {
  const [account] = mapAccount({ type: 'chatgpt', email: 'dev@example.com', planType: 'self_serve_business_prolite' } as Parameters<typeof mapAccount>[0])
  assert.equal(account?.planType, 'self_serve_business_prolite')
  assert.equal(account?.planLabel, 'Business Pro Lite')
  const [team] = mapAccount({ type: 'chatgpt', email: 'dev@example.com', planType: 'team' } as Parameters<typeof mapAccount>[0])
  assert.equal(team?.planLabel, 'Team')
})
