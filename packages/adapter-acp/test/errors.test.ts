import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SessionFolderGoneError, setReasonCleaner, type AgentError } from '@harnessdesk/protocol'
import { AcpError } from '@harnessdesk/transport-acp'

import { classifyAcpError, isAlreadyClosed, isAuthRefusal, isBillingRefusal, isNoModelsRefusal, gaveUpOf, limitRefusalWords, refusedLimit, statedLimitReset } from '../src/errors.js'

/** A refused request as the Claude Code bridge hands it on: its words, and what the agent last said of the account's window. */
const refused = (words: string, rateLimit?: object): AcpError =>
  new AcpError(`Internal error: API Error: ${words}`, -32603, JSON.stringify({ errorKind: 'rate_limit', ...(rateLimit ? { rateLimit } : {}) }), undefined, { errorKind: 'rate_limit', ...(rateLimit ? { rateLimit } : {}) })

const cases: readonly (readonly [string, unknown, AgentError['code']])[] = [
  // Structured signals first.
  ['a process exit', new AcpError('The agent exited (code 1) while requests were waiting.', undefined, undefined, 1), 'runtimeUnavailable'],
  ['an exit with no code, said by the transport', new AcpError('The agent is not running.'), 'runtimeUnavailable'],
  ['a spawn failure', new AcpError('agent failed to start: spawn ENOENT'), 'runtimeUnavailable'],
  ['ACP request cancelled', new AcpError('Request cancelled', -32800), 'interrupted'],
  ['ACP auth_required with its words', new AcpError('Authentication required', -32000), 'auth'],
  ['auth words only in the details', new AcpError('Internal error', -32603, 'Not logged in · Please run /login'), 'auth'],
  ['a bridge that sends the words alone', new Error('Please log in to use the agent.'), 'auth'],
  ['an expired sign-in', new AcpError('Internal error', -32603, 'The agent requires re-authentication.'), 'auth'],
  ['a token that ran out', new AcpError('Internal error', -32603, 'OAuth token has expired. Please run /login.'), 'auth'],
  ['a missing provider key', new Error('Missing API key for the selected provider.'), 'auth'],
  ['a provider that could not find its configured key', new AcpError('Internal error', -32603, 'No API key found.'), 'auth'],
  ['a provider that names the missing key', new AcpError('Internal error', -32603, 'Anthropic API key not found'), 'auth'],
  ['method not found', new AcpError('Method not found', -32601), 'protocol'],
  ['invalid params', new AcpError('Invalid params', -32602), 'protocol'],
  ['parse error', new AcpError('Parse error', -32700), 'protocol'],
  ['structured usage limit', new AcpError('Internal error', -32603, 'Try again later', undefined, { kind: 'usage_limit' }), 'credits'],
  ['structured rate limit', new AcpError('Internal error', -32603, 'Try again later', undefined, { error: { type: 'rate_limit_error' } }), 'rateLimit'],
  ['a weekly window in the refusal', new AcpError('Internal error', -32603, "You've hit your weekly limit · resets 5pm (America/Los_Angeles)"), 'credits'],
  // Words after, conservatively.
  ['an upstream 401', new AcpError('Internal error', -32603, 'API Error: 401 {"type":"error"}'), 'auth'],
  ['an invalid key', new Error('Invalid API key · Fix external API key'), 'auth'],
  ['an account out of its window, in the provider’s words', refused('Request rejected (429) · This request would exceed your account\'s rate limit. Please try again later.'), 'credits'],
  ['the same words while the agent says the window is open', refused('Request rejected (429) · This request would exceed your account\'s rate limit. Please try again later.', { status: 'allowed', resetsAt: 1_900_000_000 }), 'rateLimit'],
  ['a per-minute limit', refused('Request rejected (429) · This request would exceed your organization\'s rate limit of 50,000 input tokens per minute.'), 'rateLimit'],
  ['a per-minute limit of the account', refused('Request rejected (429) · This request would exceed your account\'s rate limit of 50,000 input tokens per minute.'), 'rateLimit'],
  ['a window the agent says is spent', refused('Request rejected (429) · Try again later.', { status: 'rejected', resetsAt: 1_900_000_000 }), 'credits'],
  ['a spent window whose extra usage is spent too', refused('Request rejected (429) · Try again later.', { status: 'rejected', isUsingOverage: true, overageStatus: 'rejected' }), 'credits'],
  ['one model’s window, in Claude Code’s words', new AcpError("Internal error: You've hit your Opus limit · resets 5pm", -32603), 'credits'],
  ['a spent window that goes on into extra usage', refused('Request rejected (429) · Try again later.', { status: 'rejected', isUsingOverage: true }), 'rateLimit'],
  ['a short throttle', refused('Request rejected (429) · Too many requests'), 'rateLimit'],
  ['an upstream 429', new AcpError('Internal error', -32603, 'API Error: 429 Too Many Requests'), 'rateLimit'],
  ['a rate limit in words', new Error('Rate limit reached, try again shortly'), 'rateLimit'],
  ['a quota', new Error('Quota exceeded for quota metric generate_content_requests'), 'credits'],
  ['a per-minute request quota sent with 429', new Error('429 Too Many Requests: Quota exceeded for quota metric generate_content_requests per minute'), 'rateLimit'],
  ['spent credit sent as a 429', new Error('429 You exceeded your current quota, please check your plan and billing details'), 'credits'],
  ['a low credit balance sent as a 429', new AcpError('Internal error', -32603, 'API Error: 429 Your credit balance is too low'), 'credits'],
  ['a rate limit worded as a quota', new Error('Rate limit reached: request quota exceeded'), 'rateLimit'],
  ['a usage limit', new Error('Usage limit reached. Your limit resets at 5pm.'), 'credits'],
  ['a credit balance', new Error('Your credit balance is too low to access the API.'), 'credits'],
  ['a billing problem', new Error('Billing details required'), 'credits'],
  ['connection refused', new Error('connect ECONNREFUSED 127.0.0.1:443'), 'network'],
  ['a DNS failure', new AcpError('Internal error', -32603, 'getaddrinfo ENOTFOUND api.example.com'), 'network'],
  ['a fetch failure', new Error('fetch failed'), 'network'],
  ['a version gate', new Error('This model requires a newer version of the agent.'), 'versionGate'],
  ['an unknown model', new AcpError('Internal error', -32603, 'Unknown model: gpt-9'), 'modelUnavailable'],
  ['a model that is not found', new Error('The model `x-1` was not found'), 'modelUnavailable'],
  ['a model refused by account data policy', new AcpError('Internal error: All providers for this model train on request data. Change the account settings to use it.', -32603, '{"status":400}'), 'modelUnavailable'],
  ['a model denied to this account', new AcpError('Internal error', -32603, '{"message":"This account does not have access to the requested model."}'), 'modelUnavailable'],
  ['an empty model catalogue, in the readable details', new AcpError('Internal error', -32603, 'No models are available'), 'modelUnavailable'],
  ['an empty model catalogue, named only in the data', new AcpError('Internal error', -32603, undefined, undefined, { name: 'CatalogNotReady' }), 'modelUnavailable'],
  ['an unrelated bad request', new AcpError('Internal error', -32603, '{"status":400,"message":"The request is too large for this model."}'), 'unknown'],
  // Nothing certain is unknown.
  ['a bare -32000', new AcpError('Internal server error', -32000), 'unknown'],
  ['a bare internal error', new AcpError('Internal error', -32603), 'unknown'],
  ['a backend timeout', new AcpError('Internal server error: model backend timed out', -32603), 'unknown'],
  ['a thrown string', 'something went wrong', 'unknown'],
  ['a refusal stop reason in words', new Error('The agent stopped: refusal.'), 'unknown'],
]

for (const [name, error, code] of cases) {
  test(`classifyAcpError: ${name} → ${code}`, () => {
    assert.equal(classifyAcpError(error), code)
  })
}

test('a process exit outranks the words it carries', () => {
  const error = new AcpError('The agent exited (code 1) while requests were waiting.', undefined, 'Not logged in', 1)
  assert.equal(classifyAcpError(error), 'runtimeUnavailable')
})

test('isAuthRefusal reads the details as well as the message, and nothing else', () => {
  assert.equal(isAuthRefusal(new AcpError('Internal error', -32603, 'authRequired')), true)
  assert.equal(isAuthRefusal(new AcpError('Internal server error', -32000)), false)
  // A folder can be called anything, and one that is gone is no reason to sign in.
  assert.equal(isAuthRefusal(new Error('Its folder no longer exists (/work/login required).')), true)
  assert.equal(isAuthRefusal(new SessionFolderGoneError('Its folder no longer exists (/work/login required).', '/work/login required')), false)
  assert.equal(isAuthRefusal('Authentication required'), false, 'a thrown string is not an agent refusal')
})

test('statedLimitReset reads a spent window’s reset from the message and the details, for a limit only (#2331)', () => {
  const now = Date.UTC(2026, 10, 21, 22, 0, 0)
  const spent = new AcpError('Internal error', -32603, 'OpenCode Go 5 hour usage limit reached. It resets in 1h 54m.')
  assert.equal(classifyAcpError(spent), 'credits')
  assert.equal(statedLimitReset(spent, classifyAcpError(spent), now), now + 114 * 60_000)
  assert.equal(statedLimitReset(new Error('Usage limit reached. Resets in 1h54m.'), 'credits', now), now + 114 * 60_000)
  assert.equal(statedLimitReset(new Error('Usage limit reached. Resets in 1d3h.'), 'credits', now), now + 27 * 60 * 60_000)
  const throttled = new AcpError('Internal error', -32603, '{"status":429,"retryAfterMs":45000}')
  assert.equal(statedLimitReset(throttled, 'rateLimit', now), now + 45_000)
  assert.equal(statedLimitReset(new Error('Usage limit reached.'), 'credits', now), undefined, 'no time said is no time')
  assert.equal(statedLimitReset(new Error('try again in 5 minutes'), 'network', now), undefined, 'only a limit carries a reset')
})

test('statedLimitReset takes the reset of a spent window from what the agent says of it, and none from one still open', () => {
  const now = 1_800_000_000_000, resetsAt = 1_800_003_600
  const spent = refused('Request rejected (429) · Try again later.', { status: 'rejected', resetsAt })
  assert.equal(statedLimitReset(spent, classifyAcpError(spent), now), resetsAt * 1000)
  const throttled = refused('Request rejected (429) · Too many requests', { status: 'allowed', resetsAt })
  assert.equal(statedLimitReset(throttled, classifyAcpError(throttled), now), undefined, 'a throttle does not wait for the window')
})

test('a refusal that names what ran out says which, and carries it', () => {
  const opus = new AcpError("Internal error: You've hit your Opus limit · resets 5pm", -32603, undefined, undefined, { errorKind: 'rate_limit', limit: { window: 'week', model: 'Opus' } })
  assert.deepEqual(refusedLimit(opus, classifyAcpError(opus)), { window: 'week', model: 'Opus' })
  assert.equal(limitRefusalWords('Alpha', 'credits', opus), 'Alpha reached its weekly limit for Opus. Another model may still have room.')
  const group = new AcpError('Internal error: Anything', -32603, undefined, undefined, { errorKind: 'rate_limit', limit: { budget: 'group' } })
  assert.equal(limitRefusalWords('Alpha', classifyAcpError(group) as 'credits', group), 'Alpha used up the budget its group shares.')
  assert.equal(refusedLimit(new Error("You've hit your usage limit."), 'credits'), undefined, 'nothing more is known')
  assert.equal(refusedLimit(opus, 'rateLimit'), undefined)
})

test('limitRefusalWords says a spent window in the host’s words, and keeps a billing refusal’s own reason, cleaned (#2511)', () => {
  const window = new AcpError('Internal error', -32603, '{"type":"GoUsageLimitError","message":"5 hour usage limit reached. It resets in 1h 54m."}')
  assert.equal(limitRefusalWords('Alpha', 'credits', window), 'Alpha reached its usage limit.')
  assert.equal(limitRefusalWords('Alpha', 'rateLimit', new Error('429 Too Many Requests')), 'Alpha is getting too many requests. Try again in a moment.')

  const balance = new AcpError('Internal error', -32603, '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the API. Please go to Plans & Billing to upgrade or purchase credits."}}')
  assert.equal(classifyAcpError(balance), 'credits')
  assert.equal(limitRefusalWords('Alpha', 'credits', balance), 'Alpha was refused for billing: Your credit balance is too low to access the API. Please go to Plans & Billing to upgrade or purchase credits.')
  assert.equal(limitRefusalWords('Alpha', 'credits', new Error('Billing details required')), 'Alpha was refused for billing: Billing details required.')
  assert.equal(limitRefusalWords('Alpha', 'credits', new Error('You are out of credits: {"plan":"free"}')), 'Alpha was refused for billing: You are out of credits.')
  // Nothing readable left after the record is cut: the host's own sentence, never the JSON.
  assert.equal(limitRefusalWords('Alpha', 'credits', new AcpError('Internal error', -32603, '{"code":"billing"}')), 'Alpha was refused for its account’s billing or credit balance.')
})

test('isBillingRefusal tells a balance refusal from a spent usage window (blind tests sam-26, kenji-18)', () => {
  assert.equal(isBillingRefusal('credits', new Error('turn failed: Insufficient Balance (request_id: 0000)')), true)
  assert.equal(isBillingRefusal('credits', new Error('Your credit balance is too low to access the API.')), true)
  assert.equal(isBillingRefusal('credits', new Error('5 hour usage limit reached. It resets in 1h 54m.')), false)
  assert.equal(isBillingRefusal('rateLimit', new Error('Insufficient Balance')), false)
  assert.equal(isBillingRefusal('credits', new Error("You've hit your monthly spend limit · raise it at https://claude.ai/settings/billing")), false, 'a word in an address is not the reason')
})

test('isAlreadyClosed takes an agent saying the session is gone as a close, and nothing else', () => {
  // ACP's unknown-session code, which a client should take as a successful close.
  assert.equal(isAlreadyClosed(new AcpError('Resource not found', -32002)), true)
  // Gemini CLI 0.73.0's answer to a second close of the same session.
  assert.equal(isAlreadyClosed(new AcpError('Session not found: 65d65830-b88b-4628-87c5-64e31d6c4c38', -32602)), true)
  assert.equal(isAlreadyClosed(new AcpError('Invalid params', -32602, 'Unknown session sess_1')), true)
  // -32602 is every other invalid-params refusal too: the words decide.
  assert.equal(isAlreadyClosed(new AcpError('Session ID is required', -32602)), false)
  assert.equal(isAlreadyClosed(new AcpError('Invalid params', -32602)), false)
  // Another code with the same words, and the words outside an agent's answer, are not a close.
  assert.equal(isAlreadyClosed(new AcpError('Session not found: s1', -32603)), false)
  assert.equal(isAlreadyClosed(new AcpError('Method not found', -32601)), false)
  assert.equal(isAlreadyClosed(new Error('Session not found: s1')), false)
  assert.equal(isAlreadyClosed('Session not found'), false)
})

test('isNoModelsRefusal reads an empty catalogue from the words or the data, and nothing else', () => {
  assert.equal(isNoModelsRefusal(new AcpError('Internal error', -32603, 'No models are available')), true)
  assert.equal(isNoModelsRefusal(new AcpError('Internal error', -32603, undefined, undefined, { message: 'x', name: 'CatalogNotReady' })), true)
  assert.equal(isNoModelsRefusal(new Error('Internal error: No models are available')), true)
  assert.equal(isNoModelsRefusal(new AcpError('Internal error', -32603, 'Unknown model: gpt-9')), false)
  assert.equal(isNoModelsRefusal(new AcpError('Authentication required', -32000)), false)
  assert.equal(isNoModelsRefusal('No models are available'), false)
})

test('a fetch that failed on a certificate is not a lost connection, and one nothing answered is', () => {
  // The desk hands the adapter its cleaner; what it takes out is tried there.
  setReasonCleaner((words) => words)
  const lost = (error: unknown) => gaveUpOf(error, classifyAcpError(error), 'Agent')
  const none = 'No connection. Agent stopped trying.'
  assert.deepEqual(lost(new AcpError('Internal error', -32603, 'fetch failed: connect ECONNREFUSED 127.0.0.1:443')),
    { message: none, reason: 'fetch failed: connect ECONNREFUSED 127.0.0.1:443' })
  assert.equal(lost(new AcpError('Internal error', -32603, 'fetch failed: unable to verify the first certificate')), null)
  // The cause is often beside the words, in the error's data.
  assert.equal(lost(new AcpError('fetch failed', -32603, undefined, undefined, { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } })), null)
  const told = (errorKind: string, reason: string) => lost(new AcpError('Internal error', -32603, undefined, undefined, { errorKind, reason }))
  assert.deepEqual(told('no_connection', 'Connection refused'), { message: none, reason: 'Connection refused' })
  assert.deepEqual(told('no_answer', 'Request timed out'), { message: 'No answer in time. Agent stopped trying.', reason: 'Request timed out' })
  assert.deepEqual(told('own_words', 'SSL certificate has expired'), { message: 'SSL certificate has expired', reason: '' })
  assert.equal(lost(new Error('429 too many requests')), null)
})
