import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mapTurnError } from '../src/mapping/errors.js'
import { mapSession } from '../src/mapping/session.js'

test('rateLimitExceeded (0.153.0) is a rate limit, not an unknown', () => {
  const error = mapTurnError({ message: 'slow down', codexErrorInfo: 'rateLimitExceeded' })
  assert.equal(error.code, 'rateLimit')
})

test('a misalignment block carries its explanation and the way to continue', () => {
  const error = mapTurnError({
    message: 'Turn blocked by misalignment policy',
    codexErrorInfo: 'misalignmentPolicyViolation',
    additionalDetails: null,
    misalignment: {
      errorType: 'scope',
      detailedExplanation: 'The requested change reaches outside the task you described.',
      steer: { message: 'Proceed with the change to the deployment script as well.' },
    },
  })
  assert.equal(error.message, 'Turn blocked by misalignment policy')
  assert.ok(error.details?.includes('reaches outside the task'))
  assert.ok(error.details?.includes('To continue anyway, send: Proceed with the change'))
})

test('a misalignment block with no continuation offers none', () => {
  const error = mapTurnError({
    message: 'blocked',
    misalignment: { errorType: null, detailedExplanation: 'Not allowed here.', steer: null },
  })
  assert.equal(error.details, 'Not allowed here.')
})

test('a turn error without misalignment keeps its details as before', () => {
  const error = mapTurnError({ message: 'boom', additionalDetails: 'stack' })
  assert.equal(error.details, 'stack')
})

/**
 * Measured mid-review on 2026-09-06, codex-cli 0.149.0: a workspace that has
 * run out says so in a sentence and nothing else — no discriminant the
 * taxonomy can read. Classified as `unknown` it was indistinguishable from a
 * crash, which is how a reviewer that had stopped for the afternoon looked
 * exactly like one still reading.
 */
test('a workspace spend cap is running out of credit, not an unknown failure', () => {
  const error = mapTurnError({
    message: 'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.',
  })
  assert.equal(error.code, 'credits')
})

test('a usage limit in the message is read the same way', () => {
  assert.equal(mapTurnError({ message: "You've hit your usage limit. It resets at 3:20 PM." }).code, 'credits')
})

test('a spent limit is told in the desk’s words, with its reset, and no address', () => {
  const at = new Date(2026, 11, 30, 14, 0).getTime(), reset = new Date(2026, 11, 30, 15, 15).getTime()
  const refused = (message: string) => mapTurnError({ message, codexErrorInfo: 'usageLimitExceeded' }, false, null, at)
  assert.deepEqual(refused("You've hit your usage limit. Upgrade to Pro (https://example.com/pro), visit https://example.com/usage to purchase more credits or try again at 3:15 PM."),
    { message: 'Codex reached its usage limit.', code: 'credits', retrying: false, details: null, resetsAt: reset })
  assert.deepEqual(refused("You've hit your usage limit for GPT-5.3-Spark. Switch to another model now, or try again at 3:15 PM."),
    { message: 'Codex reached its usage limit for GPT-5.3-Spark. Another model may still have room.', code: 'credits', retrying: false, details: null, resetsAt: reset, limit: { model: 'GPT-5.3-Spark' } })
  assert.equal(refused("You've hit your usage limit. To get more access now, send a request to your admin or try again at 3:15 PM.").message, 'Codex reached its usage limit. An admin can allow more.')
  const kept = "You've hit your usage limit. Your plan was paused on Monday."
  assert.equal(refused(kept).message, kept, 'one that says anything else is kept')
})

for (const [scope, codexErrorInfo] of [
  ['key', 'apiKeySpendLimitExceeded'],
  ['project', 'projectSpendLimitExceeded'],
  ['organization', 'organizationSpendLimitExceeded'],
] as const) {
  test(`an API ${scope} spend limit preserves its scope and counts as exhausted credit`, () => {
    const message = `Your API ${scope} has reached its spend limit.`
    const error = mapTurnError({ message, codexErrorInfo })
    assert.equal(error.code, 'credits')
    assert.equal(error.message, message)
  })
}

test('0.167 terminal and policy-capacity failures are not read as a retryable rate limit', () => {
  assert.equal(mapTurnError({ message: 'No such model', codexErrorInfo: 'modelNotFound' }).code, 'unknown')
  assert.equal(mapTurnError({ message: 'Capacity restricted by policy', codexErrorInfo: 'policyCapacityUnavailable' }).code, 'unknown')
  assert.equal(mapTurnError({ message: 'busy', codexErrorInfo: 'serverOverloaded' }).code, 'rateLimit')
})

test('an error discriminant from a newer server than this build knows falls back to the message', () => {
  assert.equal(mapTurnError({ message: 'slow down, too many requests', codexErrorInfo: 'someFutureKind' }).code, 'rateLimit')
  assert.equal(mapTurnError({ message: 'x', codexErrorInfo: { futureKind: { a: 1 } } }).code, 'unknown')
})

test('a refused sign-in is read from its status, its kind or its words, and said without them', () => {
  const raw = 'unexpected status 401 Unauthorized: Your authentication token has expired. Please sign in again., url: http://127.0.0.1:9/v1/responses'
  for (const codexErrorInfo of [undefined, 'other', 'unauthorized', { httpConnectionFailed: { httpStatusCode: null } }, { responseTooManyFailedAttempts: { httpStatusCode: 401 } }]) {
    assert.deepEqual(mapTurnError({ message: raw, codexErrorInfo, additionalDetails: raw }), { message: 'Codex is signed out.', code: 'auth', retrying: false, details: null })
  }
  assert.equal(mapTurnError({ message: 'stream closed', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } } }).code, 'network')
  assert.equal(mapTurnError({ message: 'unexpected status 403 Forbidden: Country, region, or territory not supported', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } }).code, 'network', 'a 403 can be a blocked network or region, which no sign-in fixes')
})

for (const words of [
  'Your authentication token has expired. Please try signing in again.', 'Your session has ended. Please log in again.',
  'Encountered invalidated oauth token for user, failing request', '{"error":{"code":"token_revoked"}}', '{"error":{"code":"token_expired"}}',
]) test(`a 403 whose words say the sign-in ran out is signed out: ${words}`, () => {
  assert.deepEqual(mapTurnError({ message: `unexpected status 403 Forbidden: ${words}`, codexErrorInfo: 'other' }), { message: 'Codex is signed out.', code: 'auth', retrying: false, details: null })
  assert.equal(mapTurnError({ message: 'stream closed', additionalDetails: words, codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 403 } } }).code, 'auth')
})

for (const words of ['Request blocked by your organization\'s network policy', 'Your account does not have access to this model', 'Unable to load site'])
  test(`a 403 for another reason keeps it: ${words}`, () => {
    const error = mapTurnError({ message: `unexpected status 403 Forbidden: ${words}`, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 403 } } })
    assert.notEqual(error.code, 'auth')
    assert.ok(error.message.includes(words))
  })

test('a model service with a key of its own is not the Codex account', () => {
  const raw = 'unexpected status 401 Unauthorized: Incorrect API key provided, url: http://127.0.0.1:9/token/v1/responses'
  for (const codexErrorInfo of ['other', 'unauthorized', { responseTooManyFailedAttempts: { httpStatusCode: 401 } }] as const) {
    assert.deepEqual(mapTurnError({ message: raw, codexErrorInfo }, false, 'Acme'), {
      message: 'The model service Acme did not accept its key.', code: 'unknown', retrying: false,
      details: 'unexpected status 401 Unauthorized: Incorrect API key provided',
    })
  }
  assert.equal(mapTurnError({ message: 'Reconnecting... 1/5', additionalDetails: raw, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } } }, true, 'Acme').code, 'unknown')
  assert.equal(mapTurnError({ message: 'busy', codexErrorInfo: 'serverOverloaded' }, false, 'Acme').code, 'rateLimit')
})

test('a stored turn is read by the service its thread is on', () => {
  const failed = { id: 't1', items: [], itemsView: 'full', status: 'failed', startedAt: 1, completedAt: 2, durationMs: 1, error: { message: 'unexpected status 401 Unauthorized', codexErrorInfo: 'unauthorized', additionalDetails: null } }
  const read = (modelProvider: string) => mapSession({ id: 'th', name: null, preview: '', cwd: '/w', status: { type: 'idle' }, createdAt: 1, updatedAt: 1, gitInfo: null, forkedFromId: null, modelProvider, turns: [failed] } as never,
    { itemsLoaded: true, service: (id) => id === 'acme' ? 'Acme' : null }).turns[0]?.error
  assert.equal(read('openai')?.code, 'auth')
  assert.equal(read('acme')?.message, 'The model service Acme did not accept its key.')
})

test('a retry carries which try it is, when Codex says', () => {
  assert.deepEqual(mapTurnError({ message: 'Reconnecting... 3/5' }, true).retry, { attempt: 3, of: 5 })
  assert.deepEqual(mapTurnError({ message: 'Reconnecting' }, true).retry, undefined)
  assert.deepEqual(mapTurnError({ message: 'Reconnecting... 3/5' }).retry, undefined)
})
