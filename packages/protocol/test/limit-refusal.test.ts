import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isWindowReset, limitReachedText, limitSentence, readLimitRefusal, spentLimitOf, statedResetOf } from '../src/index.js'

const TAIL = 'Upgrade to Pro (https://example.com/pro), visit https://example.com/usage to purchase more credits'
const read: readonly (readonly [string, ReturnType<typeof readLimitRefusal>])[] = [
  ["You've hit your usage limit.", { limit: {} }],
  ["You've hit your usage limit. Try again at 3:15 PM.", { limit: {} }],
  ["You've hit your usage limit. Try again at Jan 2nd, 2027 3:15 PM.", { limit: {} }],
  ["You've hit your usage limit. It resets at 3:20 PM.", { limit: {} }],
  [`You've hit your usage limit. ${TAIL} or try again later.`, { limit: {} }],
  [`You've hit your usage limit. ${TAIL} or try again at 3:15 PM.`, { limit: {} }],
  ["You've hit your usage limit. Upgrade to Plus to continue using Codex (https://example.com/plus), or try again at 3:15 PM.", { limit: {} }],
  ["You've hit your usage limit. To get more access now, send a request to your admin or try again at 3:15 PM.", { limit: { askAdmin: true } }],
  ["You've hit your usage limit for GPT-5.3-Spark. Switch to another model now, or try again at 3:15 PM.", { limit: { model: 'GPT-5.3-Spark' } }],
  ['Internal error: You’ve hit your weekly limit · resets 5pm (America/Los_Angeles)', { limit: { window: 'week' } }],
  ["You've hit your session limit · resets 11:30pm", { limit: { window: 'session' } }],
  ["You've hit your Opus limit · resets Jan 3, 5pm (UTC)", { limit: { window: 'week', model: 'Opus' } }],
  ["You've hit your group's usage limit · contact your admin", { limit: { budget: 'group', askAdmin: true } }],
  ["You've hit your org's monthly spend limit · run /usage-credits to request more", { limit: { budget: 'organization' } }],
  ['Your org is out of usage · contact your admin', { limit: { budget: 'organization', askAdmin: true } }],
  ["You're out of usage credits · add funds to continue", { limit: { budget: 'extra' } }],
  ["API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.", { limit: {} }],
  ['API Error: Request rejected (429) · This request would exceed your organization’s rate limit of 50,000 input tokens per minute.', { throttle: true }],
  ['API Error: 429 Too Many Requests', { throttle: true }],
  ['API Error: Request rejected (429)', { throttle: true }],
  // Claude Code's own sentences, part by part as it builds them.
  ["You've hit your weekly limit · resets Jan 3, 5pm (America/Los_Angeles) · out of usage credits", { limit: { window: 'week', budget: 'extra' } }],
  ["You've hit your 5-hour limit · resets 5pm (UTC) · progress saved", { limit: { window: 'session' } }],
  ["You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage?from=cli · your weekly limit resets Jan 3, 5pm (UTC)", { limit: { window: 'week', budget: 'spend', inSettings: true } }],
  ["You've hit your org's monthly spend limit · run /usage-credits to ask your admin for a higher limit · your 5-hour limit resets 5pm (UTC)", { limit: { window: 'session', budget: 'organization', askAdmin: true } }],
  ["You've hit your org's monthly spend limit · ask your admin for a higher limit", { limit: { budget: 'organization', askAdmin: true } }],
  ["You've hit your org's monthly spend limit · visit https://claude.ai/admin-settings/usage to raise it", { limit: { budget: 'organization', inSettings: true } }],
  ["You've hit your org's monthly spend limit · run /usage-credits to raise it, or visit https://claude.ai/admin-settings/usage", { limit: { budget: 'organization', inSettings: true } }],
  ["You've hit your org's monthly spend limit · manage it in admin settings on the web", { limit: { budget: 'organization', inSettings: true } }],
  ["You've hit your team's pooled group budget · resets Feb 1 · ask your admin to raise it at https://claude.ai/admin-settings/usage · your Opus limit resets 5pm (UTC)", { limit: { window: 'week', model: 'Opus', budget: 'group', askAdmin: true } }],
  ["You've hit your channel's monthly spend limit · an org owner or channel manager can raise it in the channel's Claude settings", { limit: { budget: 'channel', askAdmin: true } }],
  ["You've hit your usage limit · contact your admin to increase it", { limit: { askAdmin: true } }],
  ["You've hit your Fable limit · resets 5pm (UTC)", { limit: { window: 'week', model: 'Fable' } }],
  ["You've hit your limit · resets 5pm (America/Los_Angeles)", { limit: {} }],
  ["You've hit your limit", { limit: {} }],
  ["You're out of usage credits · resets 5pm (UTC) · progress saved", { limit: { budget: 'extra' } }],
  ["You're out of usage credits. Run /usage-credits to keep using Fable 5 or /model to switch models.", { limit: { budget: 'extra' } }],
  ['API Error: Request rejected (429) · this may be a temporary capacity issue. If it persists, check https://status.claude.com.', { throttle: true }],
  ['API Error: Request rejected (429) · this may be a temporary capacity issue. If it persists, check your inference gateway (gateway.example.com).', { throttle: true }],
  // Anything the desk has no words for is left as it came.
  ["You've hit your weekly limit · resets 5pm (UTC) · your seat was moved to another plan", null],
  ["You've hit your usage limit. It resets at 3:20 PM. Your plan was paused on Monday.", null],
  ['API Error: Request rejected (429) · this may be a temporary capacity issue. Extra usage is off.', null],
  ["You've hit your usage limit. Your plan was paused on Monday.", null],
  ['API Error: Request rejected (429) · Extra usage is required for long context requests.', null],
  ['Your seat type doesn’t include usage', null],
  ["You've hit your stride limit", null],
  ['You hit your spend cap set by the owner of your workspace.', null],
  ['I fixed it. You’ve hit your usage limit.', null],
]
for (const [text, expected] of read) test(`readLimitRefusal: ${text}`, () => assert.deepEqual(readLimitRefusal(text), expected))

test('each limit is said by what ran out, and one model’s by the way on it leaves', () => {
  assert.equal(limitSentence('Alpha'), 'Alpha reached its usage limit.')
  assert.equal(limitSentence('Alpha', { window: 'session' }), 'Alpha reached its session limit.')
  assert.equal(limitSentence('Alpha', { window: 'week', model: 'Large' }), 'Alpha reached its weekly limit for Large. Another model may still have room.')
  assert.equal(limitSentence('Alpha', { budget: 'group', askAdmin: true }), 'Alpha used up the budget its group shares. An admin can allow more.')
  assert.equal(limitSentence('Alpha', { window: 'week', budget: 'extra' }), 'Alpha reached its weekly limit and used up its extra credits.')
  assert.equal(limitSentence('Alpha', { window: 'week', budget: 'spend', inSettings: true }), 'Alpha reached its weekly limit and its spend limit. It can be raised in the account’s settings.')
  assert.equal(limitSentence('Alpha', { budget: 'extra' }), 'Alpha used up its extra credits.')
  assert.equal(limitSentence('Alpha', { window: 'week', model: 'Large', budget: 'group', askAdmin: true }), 'Alpha reached its weekly limit for Large and used up the budget its group shares. Another model may still have room. An admin can allow more.')
  assert.equal(limitReachedText('Alpha · work', { model: 'Large' }), 'Alpha · work reached its usage limit for Large')
})

test('a limit read from outside is kept only when every part of it is known', () => {
  assert.deepEqual(spentLimitOf({ window: 'week', model: ' Large ', extra: 1 }), { window: 'week', model: 'Large' })
  for (const bad of [null, [], { window: 'year' }, { model: '' }, { model: 'x'.repeat(61) }, { budget: 'mine' }, { askAdmin: false }, { inSettings: 1 }]) assert.equal(spentLimitOf(bad), undefined)
})

test('a wait of minutes is a throttle’s, and a longer one a window’s', () => {
  assert.deepEqual([undefined, 45_000, 600_000, 600_001].map(at => isWindowReset(at, 0)), [false, false, false, true])
})

test('a reset on another day is read with its date', () => {
  const now = new Date(2026, 11, 30, 12, 0).getTime()
  assert.equal(statedResetOf("You've hit your usage limit. Try again at Jan 2nd, 2027 3:15 PM.", now), new Date(2027, 0, 2, 15, 15).getTime())
})
