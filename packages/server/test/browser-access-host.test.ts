import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  approvalId,
  BROWSER_ALLOW_TURN,
  BROWSER_RETURNED,
  type Approval,
  type RuntimeId,
  type SessionId,
} from '@harnessdesk/protocol'

import { start, stop, until, type Harness } from './fixtures/harness.js'

/*
 * The site gate on a real host.
 *
 * An agent's browser tool used to be asked about on every call, by whichever
 * agent asks per call. Now the host asks once per site, and answers the
 * agent's own per-call ask for its desk browser tools itself — with that
 * agent's one-call approval, audited, and no setting of the agent's changed.
 * A turn's end takes back what was allowed for the turn and hands the
 * browser back from the person.
 */

const RULE = 'desk browser tool: the site is asked about instead'

interface Desk {
  readonly harness: Harness
  readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
  readonly identity: { readonly invocation: string; readonly profile: string; readonly caller: { readonly runtime: string; readonly sessionId: string } }
}

const desk = async (t: { after: (fn: () => Promise<void>) => void }): Promise<Desk> => {
  const harness = await start()
  t.after(() => stop(harness))
  const session = (await harness.host.call('session/create', { runtime: harness.runtime.info.id, options: { cwd: harness.stateDir } })) as { id: string }
  const params = { runtime: harness.runtime.info.id, sessionId: session.id as SessionId }
  await harness.host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Look at the page.' }] })
  return { harness, params, identity: { invocation: 'call-1', profile: 'default', caller: { runtime: String(params.runtime), sessionId: String(params.sessionId) } } }
}

const pending = (harness: Harness, params: Desk['params']): Approval[] =>
  [...(harness.host.registry.get(params.runtime, params.sessionId)?.approvals.values() ?? [])]

const browserAsk = async (harness: Harness, params: Desk['params'], kind: string): Promise<Approval> => {
  await until(() => pending(harness, params).some((entry) => entry.type === 'permission' && entry.browser?.kind === kind), 5_000, `a ${kind} question`)
  return pending(harness, params).find((entry) => entry.type === 'permission' && entry.browser?.kind === kind)!
}

test("a desk browser tool's own per-call ask is answered for the person, and nothing else is", async (t) => {
  const { harness, params } = await desk(t)
  const live = harness.runtime.sessions.get(String(params.sessionId))!

  const answer = await live.askPermission(approvalId('browser-click'), 'browser_click', { server: 'harnessdesk', tool: 'mcp__harnessdesk__browser_click' })
  assert.deepEqual(answer, { type: 'option', optionId: 'allow-once' }, 'the one-call approval, never "Always allow"')
  // The audit line is written just after the answer is delivered.
  const audited = async (): Promise<number> =>
    (await harness.host.call('audit/query', {})).filter((entry) => entry.kind === 'approval/autoDecided' && entry.rule === RULE).length
  for (let tries = 0; tries < 100 && (await audited()) === 0; tries++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(await audited(), 1, 'the answer is audited under its rule')

  // A harnessdesk tool that is not a browser tool still reaches the person.
  void live.askPermission(approvalId('not-browser'), 'git_push', { server: 'harnessdesk', tool: 'mcp__harnessdesk__git_push' })
  await until(() => pending(harness, params).some((entry) => String(entry.id) === 'not-browser'), 5_000, 'the person to be asked')
  // And a tool of another server that merely shares the name is the agent's own business.
  void live.askPermission(approvalId('other-server'), 'browser_click', { server: 'other' as 'harnessdesk', tool: 'mcp__harnessdesk__browser_click' })
  await until(() => pending(harness, params).some((entry) => String(entry.id) === 'other-server'), 5_000, 'the other server\'s ask to reach the person')
  assert.equal(await audited(), 1, 'only the desk browser tool was answered')
})

test('a site is asked about once, on the approval path; the turn ending takes a turn grant back', async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess

  const first = access.admit({ kind: 'site', url: 'https://example.com/login' }, identity)
  const ask = await browserAsk(harness, params, 'site')
  assert.equal(ask.type === 'permission' && ask.browser?.kind === 'site' ? ask.browser.site : null, 'example.com')
  assert.ok(ask.type === 'permission')
  assert.match(ask.summary, /^Allow .+ to use example\.com\?$/)
  assert.deepEqual(ask.options.map((option) => option.label), ['Allow once', 'Allow in this conversation', 'Always allow this site', "Don't allow"])
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await first
  assert.equal(pending(harness, params).length, 0, 'the answered question is gone')

  // Later calls on the same site in the same turn go straight through.
  await access.admit({ kind: 'site', url: 'https://example.com/account' }, identity)
  assert.equal(pending(harness, params).length, 0)

  // The turn ends, and "Allow once" with it.
  harness.runtime.sessions.get(String(params.sessionId))!.finish()
  await harness.host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Again.' }] })
  const again = access.admit({ kind: 'site', url: 'https://example.com/' }, identity).then(() => 'allowed', (error: Error) => error.message)
  const second = await browserAsk(harness, params, 'site')
  await harness.host.call('approval/respond', { ...params, approvalId: second.id, decision: { type: 'option', optionId: 'browser-refuse' } })
  assert.match(await again, /^The person did not allow example\.com\./)
})

test('a hand-off waits on the person in the pane, and stopping the turn releases it', async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess

  const returned = access.handoff('Sign in to example.com', identity)
  const ask = await browserAsk(harness, params, 'handoff')
  assert.equal(ask.type === 'permission' && ask.browser?.kind === 'handoff' ? ask.browser.reason : null, 'Sign in to example.com')
  // While the person has it, the agent's other browser calls are refused.
  await assert.rejects(access.admit({ kind: 'site', url: 'http://localhost:5173/' }, identity), /The person has the browser right now/)
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_RETURNED } })
  assert.equal(await returned, 'The person returned control.')

  const stopped = access.handoff('Enter the code from your phone', identity).then(() => 'returned', (error: Error) => error.message)
  await browserAsk(harness, params, 'handoff')
  await harness.host.call('turn/interrupt', params)
  assert.equal(await stopped, 'The turn ended before the person returned control.')
  await until(() => pending(harness, params).length === 0, 5_000, 'the hand-off to be withdrawn')
})
