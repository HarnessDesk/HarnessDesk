import assert from 'node:assert/strict'
import { test } from 'node:test'
import { providerReasonWords, withoutGatewayAddress } from '@harnessdesk/protocol'
import { GatewaySupervisor } from '@harnessdesk/responses-gateway'

/*
 * Why nothing answered, as a person may ask to see it, is cleaned by the rules
 * that guard what leaves for a phone. The agents' adapters are handed them by
 * the desk, so what is tried here is what `bootstrap` hands over.
 */
await import('../src/bootstrap.js')

test('the desk’s own cleaner is the one a reason goes through', () => {
  for (const [said, hidden, kept] of [
    ['Authorization: Token abcdef123456 was refused', 'abcdef123456', 'Authorization'],
    ['key gsk_abc123DEF456ghi789 refused', 'gsk_abc123DEF456ghi789', 'refused'],
    [`key gsk_${'a1B2'.repeat(13)} refused`, 'a1B2a1B2', 'refused'],
    ['key AIzaSyA1234567890abcdefghijklmnopqrstu refused', 'AIzaSyA', 'refused'],
    ['refused by http://jane:hu/nter2@acme.dev:8080', 'nter2', 'acme.dev:8080'],
    ['refused by http://jane:pa/ss@localhost:8080 today', 'pa/ss', 'localhost:8080'],
    ['refused by http://jane:12/34@acme.dev:8080', '12/34', 'acme.dev:8080'],
    ['refused by http://jane:hunter2@localhost:8080', 'hunter2', 'localhost:8080'],
    ['refused by jane:hunter2@localhost:8080', 'hunter2', 'refused by'],
    ['url (https://api.example.com/v1?api_key=abcdef123456)', 'abcdef123456', 'api.example.com'],
    ['{"api_key":"abcdef123456"}', 'abcdef123456', 'api_key'],
  ] as const) {
    const shown = providerReasonWords(said)
    assert.ok(!shown.includes(hidden) && !shown.includes('jane:'), `${said} -> ${shown}`)
    assert.ok(shown.includes(kept), `${said} -> ${shown}`)
  }
  // Where and why are the way out, and stay.
  for (const said of ['connect ECONNREFUSED 127.0.0.1:1234', 'http://localhost:3000/@vite/client answered nothing', 'getaddrinfo ENOTFOUND api.example.com'])
    assert.match(providerReasonWords(said), said.startsWith('http') ? /localhost:3000/ : new RegExp(said.replace(/[.]/g, '\\.')), said)
  assert.ok(providerReasonWords(`refused ${'word '.repeat(400)}`).length <= 500)
  // A route and a port are not a password.
  for (const said of ['http://localhost:8080/pkg/@scope answered nothing', 'http://[::1]:8080/@fs/x answered nothing'])
    assert.doesNotMatch(providerReasonWords(said), /…@/, said)
})

test('what is taken out of an error is the address the gateway really hands out', async (t) => {
  const supervisor = new GatewaySupervisor()
  t.after(() => supervisor.dispose())
  const gateway = await supervisor.ensure('r', { upstream: 'http://127.0.0.1:9/v1', resolveKey: async () => 'k' })
  const said = `unexpected status 502 Bad Gateway: gateway: connect ECONNREFUSED 127.0.0.1:9, url: ${gateway.endpoint}/responses`
  assert.equal(withoutGatewayAddress(said), 'unexpected status 502 Bad Gateway: gateway: connect ECONNREFUSED 127.0.0.1:9')
  for (const words of [`error sending request for url (${gateway.endpoint}/responses)`, `base_url = ${gateway.endpoint}`]) {
    const shown = withoutGatewayAddress(words)
    assert.ok(!shown.includes(gateway.token) && !shown.includes('/t/'), shown)
    assert.ok(!shown.includes(new URL(gateway.endpoint).host), shown)
  }
})
