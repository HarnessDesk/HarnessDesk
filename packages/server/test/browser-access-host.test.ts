import { ExtensionKernel, setBrowserAccess, setBrowserEngine, withCallingPlugin } from '@harnessdesk/cordis-host'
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

import { join } from 'node:path'
import { Host, StateStore } from '../src/index.js'
import { tempDir } from './scratch.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, start, stop, until, type Harness } from './fixtures/harness.js'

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

const pending = (harness: Pick<Harness, 'host'>, params: Desk['params']): Approval[] =>
  [...(harness.host.registry.get(params.runtime, params.sessionId)?.approvals.values() ?? [])]

const browserAsk = async (harness: Pick<Harness, 'host'>, params: Desk['params'], kind: string): Promise<Approval> => {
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
  assert.deepEqual(ask.options.map((option) => option.label), ['Allow for this turn', 'Allow in this conversation', 'Always allow example.com', "Don't allow"])
  assert.deepEqual(ask.options.map((option) => option.lasts), ['turn', undefined, undefined, undefined], 'later calls of the turn go through on it')
  // The card names the page the call acts on, not only its host (S22).
  assert.deepEqual(ask.facts, [{ label: 'Address', value: 'https://example.com/login' }])
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await first
  assert.equal(pending(harness, params).length, 0, 'the answered question is gone')

  // Later calls on the same site in the same turn go straight through.
  await access.admit({ kind: 'site', url: 'https://example.com/account' }, identity)
  assert.equal(pending(harness, params).length, 0)

  // The turn ends, and "Allow for this turn" with it.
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
  // The turn is still running, so its "Allow for this turn" still holds, unasked.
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
  assert.deepEqual(ask.options.map((option) => option.label), ['Allow for this turn', 'Allow in this conversation', "Don't allow"])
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

test('saved sign-ins ask on the current document, mask later tools and refuse developer access conflicts', async t => {
  const cwd = tempDir('hd-sign-in-')
  const host = new Host({
    logger: silent, state: new StateStore(join(cwd, 'state.json')), catalogRefreshMs: 0,
    credentialCipher: { protection: 'test encryption', encrypt: text => Buffer.from(text).reverse(), decrypt: blob => blob.reverse().toString() },
  })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const harness = { host }
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd } }) as { id: SessionId }
  const params = { runtime: runtime.info.id, sessionId: session.id }
  const identity = { invocation: 'test', profile: 'default', caller: params }
  await host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Sign in.' }] })
  const site = 'staging.acme.dev'
  const username = 'jane@acme.dev'
  const password = 'fake "password" +/?'
  const forms = [password, encodeURIComponent(password), new URLSearchParams({ x: password }).toString().slice(2),
    JSON.stringify(password).slice(1, -1), Buffer.from(password).toString('base64')]
  const echo = forms.join(' | ')
  const inserted: unknown[] = []
  let url = 'http://staging.acme.dev/'
  const kernel = new ExtensionKernel()
  setBrowserAccess(harness.host.browserAccess)
  setBrowserEngine({
    async ensure() {
      return {
        async drain() { return [{ method: 'Network.requestWillBeSent', params: { requestId: '1', request: { url, method: 'POST', postData: echo } } }] },
        async send(method, args) {
          if (method === 'Page.getNavigationHistory') return { currentIndex: 0, entries: [{ url, title: echo }] }
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { url, id: 'top', loaderId: '1' } } }
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 }
          if (method === 'Runtime.evaluate') {
            if (args?.contextId !== 42) return { result: { value: echo } }
            return { result: args.returnByValue ? { value: true } : { objectId: 'field' } }
          }
          if (method === 'Input.insertText') inserted.push(args?.text)
          if (method === 'Network.getResponseBody') return { body: echo }
          return {}
        },
      }
    }, async close() {},
  })
  t.after(async () => { await kernel.dispose(); setBrowserAccess(null); setBrowserEngine(null) })
  await kernel.load(browserPlugin)
  const invoke = (name = 'browser_sign_in', args: object = { shot: 'none' }) =>
    kernel.invokeTool(kernel.list('tool').find(tool => tool.name === name)!.id, args, {}, identity)
  const respond = async (kind: string, optionId: string) => {
    const ask = await browserAsk(harness, params, kind)
    assert.ok(ask.type === 'permission')
    await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId } })
    return ask
  }
  kernel.setBrowserSettings({ placement: 'window', keepProfile: true })
  try {
    assert.match(JSON.stringify(await invoke()), /built-in browser/)
  } finally {
    kernel.setBrowserSettings({ placement: 'pane', keepProfile: true })
  }
  assert.match(JSON.stringify(await invoke()), /HTTPS/)
  url = 'file:///tmp/'
  assert.match(JSON.stringify(await invoke()), /HTTPS/)
  url = 'https://staging.acme.dev/'
  await harness.host.call('app/browserSites/set', { add: { site, kind: 'site', decision: 'allow' } })
  assert.match(JSON.stringify(await invoke()), /No saved sign-in.*browser_handoff/)
  for (const user of [username, 'dev@example.com']) await harness.host.call('app/signIns/add', { site, username: user, password })
  assert.match(JSON.stringify(await invoke()), /jane@acme.dev.*dev@example.com/)
  const use = () => invoke('browser_sign_in', { username, shot: 'none' })
  const denied = use()
  const card = await respond('signIn', 'browser-refuse')
  assert.equal(card.summary, 'Sign in to staging.acme.dev as jane@acme.dev?')
  assert.deepEqual(card.options.map(o => [o.label, o.lasts]), [['Allow once', undefined], ['Allow for this conversation', undefined], ['Deny', undefined]], 'one sign-in uses it up')
  assert.equal((await denied).ok, false)
  // A refusal stands for the turn: no second card until the next one.
  assert.match(JSON.stringify(await use()), /did not allow/)
  assert.deepEqual(inserted, [])
  runtime.sessions.get(session.id)!.finish()
  await host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Try again.' }] })
  const allowed = use()
  await respond('signIn', BROWSER_ALLOW_TURN)
  const masked = (result: Awaited<ReturnType<typeof invoke>>) => {
    assert.ok(result.ok, JSON.stringify(result))
    const text = result.content.map(part => part.type === 'text' ? part.text : '').join('')
    assert.match(text, /••••/)
    for (const form of forms) assert.ok(!text.includes(form))
  }
  masked(await allowed)
  assert.deepEqual(inserted, [username, password])
  const again = use()
  await respond('signIn', 'browser-conversation')
  masked(await again)
  masked(await use())
  masked(await invoke('browser_read_page', { format: 'text' }))
  masked(await invoke('browser_network', { requestId: '1' }))
  const evaluate = invoke('browser_evaluate', { expression: 'document.title' })
  assert.match((await respond('devtools', BROWSER_ALLOW_TURN)).reason!, /saved sign-in/)
  masked(await evaluate)
  assert.match(JSON.stringify(await use()), /Sign-in is refused/)
  const cdp = invoke('browser_cdp', { events: true })
  assert.match((await respond('browser', BROWSER_ALLOW_TURN)).reason!, /saved sign-in/)
  masked(await cdp)
  url = 'https://example.com/'
  await harness.host.call('app/signIns/add', { site: 'example.com', username, password })
  assert.match(JSON.stringify(await use()), /Sign-in is refused/)
})

/** One plugin's call to another's tool, as the desk runs one. */
const forPlugin = <T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
  withCallingPlugin({ id: 'release', name: 'Release' }, run, { called: { id: 'word-count', name: 'Word count' }, ...(signal ? { signal } : {}) })

test('a site a plugin reaches through another one is asked about by both names, for that call alone', async (t) => {
  const { harness, params, identity } = await desk(t)
  const access = harness.host.browserAccess
  const url = 'https://example.com/login'
  // The agent has the site for the turn.
  const own = access.admit({ kind: 'site', url }, identity)
  const first = await browserAsk(harness, params, 'site')
  await harness.host.call('approval/respond', { ...params, approvalId: first.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await own

  const work = forPlugin(() => access.admit({ kind: 'site', url }, identity))
  const card = await browserAsk(harness, params, 'site')
  assert.ok(card.type === 'permission')
  assert.match(card.summary, /^Allow .+ to use example\.com\?$/)
  assert.equal(card.reason, 'Asked by Release, through Word count. It will be able to open, read and act in pages on this site.')
  assert.deepEqual(card.options.map((option) => [option.label, option.lasts]), [['Allow once', undefined], ["Don't allow", undefined]])
  await harness.host.call('approval/respond', { ...params, approvalId: card.id, decision: { type: 'option', optionId: BROWSER_ALLOW_TURN } })
  await work

  const stop = new AbortController()
  const stopped = forPlugin(() => access.admit({ kind: 'site', url }, identity), stop.signal).then(() => 'allowed', (error: Error) => error.message)
  await browserAsk(harness, params, 'site')
  stop.abort()
  assert.equal(await stopped, 'The call ended before the person answered about example.com.')
  await until(() => pending(harness, params).length === 0, 5_000, 'the card to be withdrawn')
  // The agent still has what it was given, and is asked nothing.
  await access.admit({ kind: 'site', url }, identity)
  assert.equal(pending(harness, params).length, 0)
})

test('a plugin that hands the browser over through another one is named with it, and the pane says so', async (t) => {
  const { harness, params, identity } = await desk(t)
  const returned = forPlugin(() => harness.host.browserAccess.handoff('Sign in to example.com', identity))
  const ask = await browserAsk(harness, params, 'handoff')
  const words = 'Asked by Release, through Word count. Sign in to example.com'
  assert.ok(ask.type === 'permission' && ask.browser?.kind === 'handoff')
  assert.deepEqual([ask.reason, ask.browser.reason], [words, words])
  await harness.host.call('approval/respond', { ...params, approvalId: ask.id, decision: { type: 'option', optionId: BROWSER_RETURNED } })
  assert.equal(await returned, 'The person returned control.')
})
