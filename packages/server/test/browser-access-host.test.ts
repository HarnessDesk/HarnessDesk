import { ExtensionKernel, setBrowserAccess, setBrowserEngine } from '@harnessdesk/cordis-host'
import { browserPlugin } from '@harnessdesk/plugins'
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  approvalId,
  BROWSER_ALLOW_TURN,
  BROWSER_RETURNED,
  sessionBrowserProfile,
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

const desk = async (t: { after: (fn: () => Promise<void>) => void }, options: Parameters<typeof start>[0] = {}): Promise<Desk> => {
  const harness = await start(options)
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
  assert.deepEqual(ask.options.map((option) => option.label), ['Allow once', 'Allow in this conversation', 'Always allow example.com', "Don't allow"])
  // The card names the page the call acts on, not only its host (S22).
  assert.deepEqual(ask.facts, [{ label: 'Address', value: 'https://example.com/login' }])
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
  assert.equal(await stopped, 'The turn was stopped before the person returned control.')
  await until(() => pending(harness, params).length === 0, 5_000, 'the hand-off to be withdrawn')
})

test("a phone's Stop withdraws a waiting browser question, as the window's does", async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess
  const waiting = access.admit({ kind: 'site', url: 'https://example.com/' }, identity).then(() => 'allowed', (error: Error) => error.message)
  await browserAsk(harness, params, 'site')
  // The Lead's Stop takes the same door to the interrupt as a phone's.
  await harness.host.call('workspace/stop', { id: `${params.runtime}:${params.sessionId}` })
  assert.equal(await waiting, 'The turn was stopped before the person answered about example.com.')
  await until(() => pending(harness, params).length === 0, 5_000, 'the question to be withdrawn')
})

test('the computer-use overlay\'s Escape withdraws a waiting browser question before it stops the turn', async (t) => {
  // Escape stops the conversation that holds computer use, and only that one: this one holds it.
  let owner = ''
  const engine = { stopOwner: (id: string) => id === owner, stop() {}, close() {}, dispose() {}, release() {}, startTurn() {} }
  const { harness, params, identity } = await desk(t, { computer: { engine } as never })
  owner = JSON.stringify([String(params.runtime), String(params.sessionId)])
  const access = harness.host.browserAccess
  const waiting = access.admit({ kind: 'site', url: 'https://example.com/' }, identity).then(() => 'allowed', (error: Error) => error.message)
  await browserAsk(harness, params, 'site')
  const live = harness.runtime.sessions.get(String(params.sessionId))!
  const interrupt = live.interrupt.bind(live)
  let pendingAtInterrupt = -1
  live.interrupt = async () => {
    pendingAtInterrupt = pending(harness, params).length
    return interrupt()
  }
  await harness.host.stopComputerUse(owner)
  assert.equal(pendingAtInterrupt, 0, 'the question was withdrawn before the interrupt was sent')
  assert.equal(await waiting, 'The turn was stopped before the person answered about example.com.')
})

test('a Stop the agent does not honour keeps what the turn was allowed', async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess
  const first = access.admit({ kind: 'site', url: 'https://example.com/' }, identity)
  const ask = await browserAsk(harness, params, 'site')
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await first
  const live = harness.runtime.sessions.get(String(params.sessionId))!
  live.interrupt = async () => { throw new Error('The agent did not stop.') }
  await assert.rejects(harness.host.call('turn/interrupt', params), /did not stop/)
  // The turn is still running, so its "Allow once" still holds, unasked.
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    access.admit({ kind: 'site', url: 'https://example.com/next' }, identity).then(() => 'allowed', (error: Error) => error.message),
    new Promise<string>((resolve) => { timer = setTimeout(() => resolve('asked again'), 1_000) }),
  ]).finally(() => clearTimeout(timer))
  assert.equal(outcome, 'allowed')
  assert.equal(pending(harness, params).length, 0)
})

test("an agent's browser call with no conversation behind it is refused with a reason, never waved on", async (t) => {
  const { harness } = await desk(t)
  const access = harness.host.browserAccess
  // An external client through the gateway, a tokenless bridge, or a token
  // the host no longer knows: no caller, and a profile no conversation owns.
  for (const kind of ['site', 'devtools', 'browser'] as const) {
    await assert.rejects(
      access.admit({ kind, url: 'https://example.com/' }, { invocation: 'call-x', profile: 'default' }),
      /Browser tools act only for an agent in a conversation, and this call does not belong to one, so it was not run\.$/,
    )
  }
  await assert.rejects(access.handoff('Sign in', { invocation: 'call-x', profile: 'default' }), /Only an agent in a conversation/)
})

test('full developer access is asked as the whole browser, even on a local page', async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess
  // A local page needs no question to use or run code in…
  await access.admit({ kind: 'devtools', url: 'http://localhost:5173/' }, identity)
  assert.equal(pending(harness, params).length, 0)
  // …but the whole browser is asked about.
  const cdp = access.admit({ kind: 'browser', url: 'http://localhost:5173/' }, identity)
  const ask = await browserAsk(harness, params, 'browser')
  assert.ok(ask.type === 'permission')
  assert.match(ask.summary, /^Allow .+ full developer access to this conversation's browser\?$/)
  assert.equal(ask.reason, 'It can read and change every site open in it, including sign-ins.')
  assert.deepEqual(ask.options.map((option) => option.label), ['Allow once', 'Allow in this conversation', "Don't allow"])
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await cdp
})

test("a download in a conversation's browser is asked about only while its turn runs", async (t) => {
  const { harness, params } = await desk(t)
  const profile = sessionBrowserProfile(params.runtime, params.sessionId)
  // A turn is running: the download waits on the person's word about its site.
  const held = harness.host.browserDownloadAllowed(profile, 'https://example.com/report.csv')
  assert.ok(held, 'asked while the agent works')
  const ask = await browserAsk(harness, params, 'download')
  assert.ok(ask.type === 'permission' && ask.browser?.kind === 'download' && ask.browser.site === 'example.com')
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  assert.equal(await held, true)
  // A browser no conversation owns is the person's.
  assert.equal(harness.host.browserDownloadAllowed('default', 'https://example.com/report.csv'), null)
  // The turn ends: a download now is the person's own, and is not asked about.
  harness.runtime.sessions.get(String(params.sessionId))!.finish()
  await until(() => (harness.host.registry.get(params.runtime, params.sessionId)?.running.size ?? 1) === 0, 5_000, 'the turn to end')
  assert.equal(harness.host.browserDownloadAllowed(profile, 'https://example.com/report.csv'), null)
})

test('Stop and hand-off interrupt input already held by this conversation', async t => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess
  const signal = () => access.actionSignal!(identity)!
  const first = signal()
  const returned = access.handoff('Sign in', identity)
  const ask = await browserAsk(harness, params, 'handoff')
  assert.equal(first.aborted, true)
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_RETURNED } })
  await returned
  const second = signal()
  assert.equal(second.aborted, false)
  await harness.host.call('turn/interrupt', params)
  assert.equal(second.aborted, true)
})

test('steps ask again across sites and Stop releases a running chord on the same tab', async t => {
  const { harness, params, identity } = await desk(t)
  const kernel = new ExtensionKernel()
  const input: string[] = []
  let url = 'http://localhost/'
  setBrowserAccess(harness.host.browserAccess)
  setBrowserEngine({
    async ensure() {
      return { async send(method, args) {
        if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ url }] }
        if (method.startsWith('Input.')) {
          input.push(String(args?.type ?? method))
          if (args?.type === 'mouseReleased') url = 'https://example.com/'
        }
        return {}
      } }
    }, async close() {},
  })
  t.after(async () => { await kernel.dispose(); setBrowserAccess(null); setBrowserEngine(null) })
  await kernel.load(browserPlugin)
  const tool = kernel.list('tool').find(tool => tool.name === 'browser_steps')
  assert.ok(tool)
  const run = (steps: object[]) => kernel.invokeTool(tool.id, { steps, shot: 'none' }, {}, identity)
  const play = run([{ kind: 'click', x: 10, y: 10 }, { kind: 'type', text: 'private' }, { kind: 'key', key: 'w' }])
  const ask = await browserAsk(harness, params, 'site')
  assert.ok(ask.type === 'permission' && ask.browser?.kind === 'site' && ask.browser.site === 'example.com')
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: 'browser-refuse' } })
  assert.match(JSON.stringify(await play), /1.*Clicked.*2.*failed.*did not allow/i)
  assert.deepEqual(input, ['mouseMoved', 'mousePressed', 'mouseReleased'])
  url = 'http://localhost/'
  const hold = run([{ kind: 'key', keys: ['w', 'd'], holdMs: 5000 }, { kind: 'type', text: 'later' }])
  await until(() => input.length === 5, 2000, 'both keys down')
  await harness.host.call('turn/interrupt', params)
  await until(() => input.length === 7, 1000, 'both keys up')
  assert.match(JSON.stringify(await hold), /stopped|ended/i)
  assert.deepEqual(input.slice(3), ['keyDown', 'keyDown', 'keyUp', 'keyUp'])
})

test('a step that evaluates still needs developer access after ordinary site approval', async t => {
  const { harness, params, identity } = await desk(t)
  const kernel = new ExtensionKernel()
  let evaluated = false
  setBrowserAccess(harness.host.browserAccess)
  setBrowserEngine({
    async ensure() {
      return { async send(method) {
        if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ url: 'https://example.com/' }] }
        if (method === 'Runtime.evaluate') evaluated = true
        return {}
      } }
    }, async close() {},
  })
  t.after(async () => { await kernel.dispose(); setBrowserAccess(null); setBrowserEngine(null) })
  await kernel.load(browserPlugin)
  const tool = kernel.list('tool').find(tool => tool.name === 'browser_steps')!
  const run = kernel.invokeTool(tool.id, { steps: [{ kind: 'wait', ms: 1 }, { kind: 'evaluate', expression: 'score' }] }, {}, identity)
  const allow = await browserAsk(harness, params, 'site')
  await harness.host.call('approval/respond', { ...params, approvalId: allow.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  const devtools = await browserAsk(harness, params, 'devtools')
  await harness.host.call('approval/respond', { ...params, approvalId: devtools.id, decision: { type: 'option', optionId: 'browser-refuse' } })
  assert.match(JSON.stringify(await run), /2.*failed.*developer access/i)
  assert.equal(evaluated, false)
})
