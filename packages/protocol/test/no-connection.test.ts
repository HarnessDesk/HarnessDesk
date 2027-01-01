import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isNoConnectionMessage, namesCertificate, noAnswerMessage, noConnectionMessage, providerReasonWords, setReasonCleaner, withoutGatewayAddress } from '../src/index.js'

test('the sentence names the agent, and the service where it is the person’s own', () => {
  assert.equal(noConnectionMessage('Codex'), 'No connection. Codex stopped trying.')
  assert.equal(noConnectionMessage('Codex', 'Acme'), 'No connection to the model service Acme. Codex stopped trying.')
  assert.equal(noConnectionMessage('Codex', ''), 'No connection to the model service. Codex stopped trying.')
  assert.equal(noAnswerMessage('Claude Code'), 'No answer in time. Claude Code stopped trying.')
  for (const line of [noAnswerMessage('Claude Code'), ...[null, '', 'Acme'].map((name) => noConnectionMessage('Claude Code', name))]) assert.equal(isNoConnectionMessage(line), true, line)
  assert.equal(isNoConnectionMessage('No connection. Check the cable.'), false)
})

test('a reason is shown only through the cleaner the desk hands over', () => {
  // With none, nothing is shown: there is no lesser cleaning to fall back on.
  assert.equal(providerReasonWords('connect ECONNREFUSED 127.0.0.1:1234'), '')
  setReasonCleaner((words) => words.replace('secret', '…'))
  assert.equal(providerReasonWords('  a secret\u0007reason  '), 'a … reason')
})

test('the desk’s own gateway is nowhere in what it was answered with', () => {
  const gateway = `http://127.0.0.1:52011/t/${'ab12'.repeat(12)}`
  assert.equal(withoutGatewayAddress(`boom, url: ${gateway}/v1/responses`), 'boom')
  assert.equal(withoutGatewayAddress(`boom (${gateway}/v1/responses) again`), 'boom (…) again')
  assert.equal(withoutGatewayAddress('boom, url: http://127.0.0.1:1234/v1/responses'), 'boom, url: http://127.0.0.1:1234/v1/responses', 'the person’s own service stays')
})

test('a certificate is known by any of its names', () => {
  for (const words of ['fetch failed: UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'self-signed certificate in certificate chain', 'SELF_SIGNED_CERT_IN_CHAIN', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'SSL error'])
    assert.equal(namesCertificate(words), true, words)
  assert.equal(namesCertificate('fetch failed: connect ECONNREFUSED 127.0.0.1:443'), false)
})
