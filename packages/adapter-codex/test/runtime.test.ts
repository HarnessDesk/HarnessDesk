import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  allItems,
  approvalId,
  reduceAll,
  sessionId,
  type AgentEvent,
  type UserMessageItem,
  type Approval,
  runtimeId,
  type Session,
  type SessionOptions,
  type ConfigOption,
  wrapContext,
  deskContextContent,
  splitContextContent,
} from '@harnessdesk/protocol'
import { ExtensionKernel } from '@harnessdesk/cordis-host'

import { automaticContext } from '../src/capabilities.js'
import { CodexRuntime, type CodexRuntimeOptions } from '../src/index.js'
import { CODEX_PROFILE_OPTION_ID } from '../src/profiles.js'
import { VENDOR_SURFACES_OFF } from '../src/vendor-surfaces.js'
import { nameFromMessage, mapSummary, stripContext } from '../src/mapping/session.js'
import { testProcessEnv } from './fixtures/test-process-env.js'
import { moderationCases } from './fixtures/items.js'

/**
 * End-to-end through a real child process: spawn, handshake, thread start, turn
 * streaming, approval round-trip, interrupt, history.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

const makeRuntime = (
  env: Readonly<Record<string, string>> = {},
  options: Omit<CodexRuntimeOptions, 'binaryPath' | 'clientName' | 'env'> = {},
): CodexRuntime =>
  new CodexRuntime({ ...options, binaryPath: FAKE, clientName: 'harnessdesk-test', env: testProcessEnv(env) })

/** Collects the event stream so assertions can look at ordering, not just state. */
const recorder = (runtime: CodexRuntime) => {
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return {
    events,
    /** Waits until `predicate` is satisfied by the accumulated stream. */
    async until(predicate: (events: AgentEvent[]) => boolean, timeoutMs = 10_000): Promise<void> {
      const deadline = Date.now() + timeoutMs
      while (!predicate(events)) {
        if (Date.now() > deadline) {
          throw new Error(
            `timed out; saw ${events.map((event) => event.type).join(', ') || '(nothing)'}`,
          )
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
  }
}

const baseSession = (id = 'thread-e2e'): Session => ({
  id: sessionId(id),
  runtime: 'codex' as never,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
})

const noticeMessages = (events: readonly AgentEvent[]): string[] =>
  events.filter((event) => event.type === 'notice').map((event) => event.message)

test('starting the runtime reports Codex as ready with a version', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.deepEqual(runtime.health(), { state: 'ready' })
  assert.equal(runtime.info.version, 'codex-cli 0.149.0')
  assert.equal(runtime.info.name, 'Codex')
})

test('Codex says it takes extra folders, and a thread starts with the ones it is given', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(runtime.info.capabilities.workspaceRoots, true)
  // The scripted Codex answers a start with the roots it was sent, so what the session reports is what reached it.
  const session = await runtime.createSession({ cwd: '/w', workspaceRoots: ['/w', '/lib'] })
  assert.deepEqual(session.settings().workspaceRoots, ['/w', '/lib'])
})

test('a thread reopened with extra folders is given them, and one reopened with none is sent none', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const first = await runtime.createSession({ cwd: '/w' })
  await first.close()
  // The scripted agent keeps the folders a thread had, and answers a reopen with the ones it is sent in their place, so
  // what the reopened thread reports is what reached it.
  const reopened = await runtime.resumeSession(first.id, { workspaceRoots: ['/w', '/lib'] })
  assert.notEqual(reopened, first, 'the closed handle was let go and a new one opened')
  assert.deepEqual(reopened.settings().workspaceRoots, ['/w', '/lib'])
  // Named none, the reopen is sent none, and the thread has the ones it had.
  await reopened.close()
  const kept = await runtime.resumeSession(first.id)
  assert.deepEqual(kept.settings().workspaceRoots, ['/w', '/lib'])
})

test('a fork is given the extra folders it is asked for, and one asked for none is sent none', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const source = await runtime.createSession({ cwd: '/w', workspaceRoots: ['/w', '/other'] })
  const fork = await runtime.forkSession(source.id, { workspaceRoots: ['/w', '/lib'] })
  assert.notEqual(fork.id, source.id)
  assert.deepEqual(fork.settings().workspaceRoots, ['/w', '/lib'])
  // Named none, the fork is sent none, and has the ones the thread it came from has.
  const plain = await runtime.forkSession(source.id)
  assert.deepEqual(plain.settings().workspaceRoots, ['/w', '/other'])
})

test('a missing Codex reports actionable first-run guidance', async () => {
  const runtime = new CodexRuntime({ binaryPath: '/definitely/not/real' })
  await assert.rejects(() => runtime.start())
  const health = runtime.health()
  assert.equal(health.state, 'unavailable')
  assert.equal(health.state === 'unavailable' && health.reason, 'notInstalled')
  assert.match(health.state === 'unavailable' ? (health.remediation ?? '') : '', /brew install/)
  await runtime.dispose()
})

test('models exclude hidden entries and carry reasoning efforts', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const models = await runtime.listModels()
  assert.equal(models.length, 1, 'hidden models are not offered')
  assert.equal(models[0]?.id, 'gpt-6.2-sol')
  assert.deepEqual(
    models[0]?.reasoningLevels.map((level) => level.id),
    ['low', 'high'],
  )
  assert.equal(models[0]?.supportsImages, true)
  assert.equal(models[0]?.supportsFast, true)
})

test('tool reviewers from config/read accompany draft and live reviewer choices and refresh', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-tool-reviewers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const config = join(dir, 'config.json')
  await writeFile(config, JSON.stringify({ apps: {
    _default: { approvals_reviewer: 'auto_review' },
    calendar: { approvals_reviewer: 'auto_review', tools: {
      create_event: { approvals_reviewer: 'user' },
      list_events: { approvals_reviewer: 'auto_review' },
      inherited: { approvals_reviewer: null },
    }, links: { account: { approvals_reviewer: 'auto_review' } } },
    files: { tools: { write: { approvals_reviewer: 'guardian_subagent' } } },
  } }))
  const runtime = makeRuntime({ FAKE_CODEX_VERSION: '0.172.0', FAKE_CODEX_TOOL_REVIEWERS_FILE: config })
  t.after(() => runtime.dispose())
  await runtime.start()
  const notes = (options: readonly ConfigOption[]) =>
    (options.find(option => option.id === 'approvalsReviewer') as ConfigOption & { notes?: readonly string[] })?.notes
  const expected = [
    'Tool reviewers override the session, app and account defaults. Managed policy still applies.',
    'calendar / create_event: You',
    'calendar / list_events: Automatic review',
    'files / write: Guardian sub-agent',
  ]
  assert.deepEqual(notes(await runtime.defaultSessionOptions('/w')), expected)
  const session = await runtime.createSession({ cwd: '/w' })
  assert.deepEqual(notes(session.options()), expected)
  await session.setOption('approvalsReviewer', 'auto_review')
  assert.deepEqual(notes(session.options()), expected, 'changing the session default does not replace tool reviewers')
  await writeFile(config, '{}')
  await runtime.refreshCatalog()
  assert.equal(notes(session.options()), undefined, 'a refresh removes deleted tool overrides')
  assert.equal(notes(await runtime.defaultSessionOptions('/w')), undefined)
})

test('lazy MCP connection status keeps cached tools and follows the runtime into connected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-lazy-mcp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'status')
  await writeFile(file, 'notStarted')
  const runtime = makeRuntime({ FAKE_CODEX_VERSION: '0.172.0', FAKE_CODEX_MCP_STATUS_FILE: file })
  t.after(() => runtime.dispose())
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/w' })
  const expected = { id: 'notStarted', label: 'Not started yet', description: 'Starts when first used.' }
  const servers = await runtime.extensions.mcpServers('/w')
  const lazy = servers.find(server => server.name === 'optional-cached')!
  assert.deepEqual((lazy as typeof lazy & { status?: unknown }).status, expected)
  assert.deepEqual(lazy.tools, ['read'])
  assert.deepEqual(servers.find(server => server.name === 'required')?.status, { id: 'connected', label: 'Connected' })
  assert.deepEqual(servers.find(server => server.name === 'broken')?.status,
    { id: 'failed', label: 'Failed', description: 'Tool discovery failed.' })
  assert.equal(servers.find(server => server.name === 'unreported')?.status, undefined, 'null is unknown, not notStarted')
  const report = await runtime.loadout(live.id, '/w')
  assert.ok(report.mcp.reported)
  assert.equal(report.mcp.items[0]?.count, 1)
  assert.deepEqual((report.mcp.items[0] as { status?: unknown }).status, expected)
  assert.equal(report.mcp.items[0]?.enabled, null, 'not started does not mean disabled')
  await writeFile(file, 'connected')
  const connected = (await runtime.extensions.mcpServers()).find(server => server.name === 'optional-cached')!
  assert.deepEqual((connected as typeof connected & { status?: unknown }).status, { id: 'connected', label: 'Connected' })
  const active = await runtime.loadout(live.id, '/w')
  assert.ok(active.mcp.reported)
  assert.deepEqual((active.mcp.items[0] as { status?: unknown }).status, { id: 'connected', label: 'Connected' })
})

test('account and rate limits are normalised, including no-credits', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()

  const account = await runtime.getAccount()
  assert.deepEqual(account.accounts, [
    { kind: 'chatgpt', label: 'dev@example.com', email: 'dev@example.com', planType: 'team', planLabel: 'Team' },
  ])

  const limits = await runtime.getRateLimits()
  assert.equal(limits?.hasCredits, false)
  assert.equal(limits?.balance, 0)
})

// ------------------------------------------------------------------- sign-in

const loginEvents = (events: AgentEvent[]) =>
  events.filter(
    (event): event is Extract<AgentEvent, { type: 'account/loginCompleted' }> =>
      event.type === 'account/loginCompleted',
  )

test('signed out means no accounts, and the methods Codex permits', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut' })
  t.after(() => runtime.dispose())
  await runtime.start()

  const status = await runtime.getAccount()
  assert.deepEqual(status.accounts, [])
  assert.deepEqual(
    status.signInMethods.map((method) => [method.id, method.flow]),
    [
      ['chatgpt', 'browser'],
      ['chatgptDeviceCode', 'deviceCode'],
      ['apiKey', 'external'],
    ],
  )
})

test('a configuration that forces API-key login leaves nothing to drive', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut', FAKE_CODEX_FORCED_LOGIN: 'api' })
  t.after(() => runtime.dispose())
  await runtime.start()

  const status = await runtime.getAccount()
  assert.deepEqual(
    status.signInMethods.map((method) => method.flow),
    ['external'],
    'the interface must not offer a flow the configuration would refuse',
  )
  await assert.rejects(() => runtime.login('apiKey'), /cannot be started from the interface/)
})

test('restored account without an observed sign-in policy offers no invented methods', async t => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  runtime.restoreObservations({ account: { accounts: [], signInMethods: [] } })
  assert.deepEqual((await runtime.getAccount()).signInMethods, [])
  assert.equal(runtime.health().state, 'idle')
  assert.deepEqual(runtime.resourceProcessIds(), [])
})

test('a provider that needs no sign-in is said so, and the answer follows its settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-provider-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const required = join(dir, 'requires-auth')
  await writeFile(required, '0')
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut', FAKE_CODEX_REQUIRES_AUTH: required })
  t.after(() => runtime.dispose())
  const notNeeded = { accounts: [], signInMethods: [], signInNotRequired: true }
  // Asleep after a restart, it still reads as it last did.
  runtime.restoreObservations({ account: { accounts: [], signInMethods: [], signInFlows: [], signInNotRequired: true } })
  assert.deepEqual(await runtime.getAccount(), notNeeded)
  await runtime.start()
  assert.deepEqual(await runtime.getAccount(), notNeeded)
  await writeFile(required, '1')
  const needed = await runtime.getAccount()
  assert.equal(needed.signInNotRequired, undefined)
  assert.ok(needed.signInMethods.length > 0)
  await writeFile(required, '0')
  assert.deepEqual(await runtime.getAccount(), notNeeded)
})

test('an extra slot treats restored and idle account observations as unverified', async t => {
  const runtime = makeRuntime({}, { unverifiedIdleAccount: true } as CodexRuntimeOptions)
  t.after(() => runtime.dispose())
  runtime.restoreObservations({ account: { accounts: [{ kind: 'chatgpt', label: 'dev@example.com' }], signInMethods: [] } })
  assert.deepEqual(await runtime.getAccount(), { accounts: [], signInMethods: [], unchecked: true })
  assert.deepEqual(runtime.resourceProcessIds(), [])
  await runtime.start()
  assert.equal((await runtime.getAccount()).accounts.length, 1)
  assert.equal(await runtime.stopForIdle(), true)
  const idle = await runtime.getAccount()
  assert.deepEqual(idle.accounts, [])
  assert.equal(idle.unchecked, true)
})

test('an unobserved extra slot answers unchecked without starting its process', async t => {
  const runtime = makeRuntime({}, { unverifiedIdleAccount: true } as CodexRuntimeOptions)
  t.after(() => runtime.dispose())
  assert.deepEqual(await runtime.getAccount(), { accounts: [], signInMethods: [], unchecked: true })
  assert.deepEqual(runtime.resourceProcessIds(), [])
})

test('an extra slot stays unverified after logout and an idle stop', async t => {
  const runtime = makeRuntime({}, { unverifiedIdleAccount: true })
  t.after(() => runtime.dispose())
  await runtime.start()
  await runtime.getAccount()
  await runtime.logout()
  assert.equal(await runtime.stopForIdle(), true)
  const account = await runtime.getAccount()
  assert.deepEqual(account.accounts, [])
  assert.equal(account.unchecked, true)
  assert.deepEqual(runtime.resourceProcessIds(), [])
})

test('an extra slot cannot restore a read that finished after logout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-account-logout-'))
  const hold = join(dir, 'hold')
  await writeFile(hold, '')
  const runtime = makeRuntime({ FAKE_CODEX_HOLD_ACCOUNT: hold }, { unverifiedIdleAccount: true } as CodexRuntimeOptions)
  t.after(async () => { await rm(hold, { force: true }); await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
  await runtime.start()
  const tape = recorder(runtime)
  const oldRead = runtime.getAccount()
  await tape.until(events => noticeMessages(events).some(message => message.includes('ACCOUNT_HELD')))
  await runtime.logout()
  await rm(hold)
  const stale = await oldRead
  assert.deepEqual(stale.accounts, [])
  assert.equal(stale.unchecked, true)
  assert.deepEqual((await runtime.getAccount()).accounts, [])
})

test('browser sign-in returns a URL and finishes as an event, never a poll', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut', FAKE_CODEX_LOGIN: 'succeed' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const started = await runtime.login('chatgpt')
  assert.equal(started.type, 'browser')
  // Codex always hands over its page; only an agent that opened the browser
  // itself starts a `browser` flow with no URL (see `LoginStart`).
  assert.match(started.type === 'browser' ? (started.url ?? '') : '', /^https:\/\//)

  await tape.until((events) => loginEvents(events).length > 0)
  const [completed] = loginEvents(tape.events)
  assert.equal(completed?.loginId, started.loginId)
  assert.equal(completed?.success, true)

  // Codex announces the new identity; the interface re-reads on that signal.
  await tape.until((events) => events.some((event) => event.type === 'account/changed'))
  const status = await runtime.getAccount()
  assert.equal(status.accounts[0]?.email, 'dev@example.com')
})

test('device-code sign-in carries the code and where to enter it', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut' })
  t.after(() => runtime.dispose())
  await runtime.start()

  const started = await runtime.login('chatgptDeviceCode')
  assert.equal(started.type, 'deviceCode')
  if (started.type !== 'deviceCode') return
  assert.match(started.code, /^CODE-\d+$/)
  assert.match(started.url, /device/)
})

test('a sign-in that may no longer start is not sent to the server', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut', FAKE_CODEX_LOGIN: 'succeed' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  await assert.rejects(runtime.login('chatgpt', () => { throw new Error('Not any more.') }), { message: 'Not any more.' })

  // Any login the server had been sent would finish by itself, and count.
  let told = 0
  const started = await runtime.login('chatgpt', () => { told++ })
  await tape.until((events) => loginEvents(events).length > 0)
  assert.deepEqual([told, loginEvents(tape.events).map((event) => event.loginId)], [1, [started.loginId]])
  assert.match(started.loginId, /1$/, 'the first login this server was sent')
})

test('cancelling a sign-in ends it as a failed completion, not silence', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const started = await runtime.login('chatgpt')
  await runtime.cancelLogin(started.loginId)

  await tape.until((events) => loginEvents(events).length > 0)
  const [completed] = loginEvents(tape.events)
  assert.equal(completed?.loginId, started.loginId)
  assert.equal(completed?.success, false)
  assert.match(completed?.error ?? '', /not completed/)
  t.diagnostic('a dialog waiting on this login must be told it is over')
})

test('a sign-in that fails midway reports the failure with its reason', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut', FAKE_CODEX_LOGIN: 'fail' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const started = await runtime.login('chatgpt')
  await tape.until((events) => loginEvents(events).length > 0)
  const [completed] = loginEvents(tape.events)
  assert.equal(completed?.loginId, started.loginId)
  assert.equal(completed?.success, false)
  assert.match(completed?.error ?? '', /token exchange failed/)

  const status = await runtime.getAccount()
  assert.deepEqual(status.accounts, [], 'a failed login must not read as signed in')
})

test('starting a second sign-in supersedes the first, and stale cancels are harmless', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const first = await runtime.login('chatgpt')
  const second = await runtime.login('chatgptDeviceCode')
  assert.notEqual(first.loginId, second.loginId)

  // The real app-server fails the old login the moment the new one starts.
  await tape.until((events) => loginEvents(events).some((event) => event.loginId === first.loginId))
  assert.equal(loginEvents(tape.events).find((e) => e.loginId === first.loginId)?.success, false)

  // Cancelling the superseded id, or one never issued, resolves quietly: the
  // caller's intent — nothing in flight under that id — is already true.
  await runtime.cancelLogin(first.loginId)
  await runtime.cancelLogin('never-issued')

  // The live one is still cancellable.
  await runtime.cancelLogin(second.loginId)
  await tape.until((events) => loginEvents(events).some((event) => event.loginId === second.loginId))
})

test('a sign-in ended with the server that ran it, so cancelling it then is no error', async () => {
  const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT: 'signedOut' })
  await runtime.start()
  const started = await runtime.login('chatgpt')
  await runtime.dispose()
  await runtime.cancelLogin(started.loginId)
})

/*
 * The scripted Codex can say what a signed-in 0.160.0 says unprompted
 * (`script/probe/account-notice.mjs`): `account/updated`, once, shortly after it
 * is up, and nothing from a signed-out one. The host's seating test relies on
 * it, so what it plays is held here rather than assumed there.
 */
test('the scripted Codex announces its account once, and only when signed in', async (t) => {
  const changes = async (env: Record<string, string>, reads: number): Promise<number> => {
    const runtime = makeRuntime({ FAKE_CODEX_ACCOUNT_NOTICE_MS: '30', ...env })
    const tape = recorder(runtime)
    await runtime.start()
    try {
      for (let read = 0; read < reads; read += 1) await runtime.getAccount()
      await new Promise((resolve) => setTimeout(resolve, 300))
      return tape.events.filter((event) => event.type === 'account/changed').length
    } finally {
      await runtime.dispose()
    }
  }
  assert.equal(await changes({}, 2), 0, 'it is silent unless asked, as every other test expects')
  assert.equal(await changes({ FAKE_CODEX_ACCOUNT_NOTICE: 'startup' }, 0), 1, 'after the start, on its own')
  assert.equal(await changes({ FAKE_CODEX_ACCOUNT_NOTICE: 'first-read' }, 2), 1, 'with the first read, and not with the second')
  assert.equal(await changes({ FAKE_CODEX_ACCOUNT_NOTICE: 'startup', FAKE_CODEX_ACCOUNT: 'signedOut' }, 0), 0, 'signed out says nothing')
})

test('signing out announces the change and reads back as no account', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  assert.equal((await runtime.getAccount()).accounts.length, 1)
  await runtime.logout()
  await tape.until((events) => events.some((event) => event.type === 'account/changed'))
  assert.deepEqual((await runtime.getAccount()).accounts, [])
})

test('history lists and searches map onto session summaries', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()

  const listed = await runtime.listSessions({ pageSize: 10 })
  assert.equal(listed.data.length, 4)
  assert.equal(listed.data[0]?.preview, 'List the files here.')
  // A conversation whose first message came from HarnessDesk carries the
  // envelope HarnessDesk prepended for the model. It is plumbing, not what
  // the person said, so it is never what the list calls the conversation.
  const withChip = listed.data.find((summary) => String(summary.id) === 'thread-3')
  assert.equal(withChip?.preview, 'Reply with exactly: ok')
  assert.equal(withChip?.title, null, 'Codex names no thread it did not name itself')
  assert.equal(listed.data[0]?.git?.branch, 'main')
  // Codex records seconds; HarnessDesk uses milliseconds.
  assert.equal(listed.data[0]?.createdAt, 1_700_000_000_000)

  const found = await runtime.searchSessions('files')
  assert.equal(found.data.length, 1)
})

test('an item completion releases its recorded sent input', async (t) => {
  const completedRuntime = makeRuntime()
  t.after(() => completedRuntime.dispose())
  await completedRuntime.start()
  const completedTape = recorder(completedRuntime)
  const completedSession = await completedRuntime.createSession({ cwd: '/w' })
  await completedSession.send([deskContextContent(wrapContext('Git', 'On branch main'))])
  await completedTape.until(events => events.some(event => event.type === 'approval/requested'))
  const completedApprovalEvent = completedTape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> => event.type === 'approval/requested',
  )
  assert.ok(completedApprovalEvent)
  const completedApproval = completedApprovalEvent.approval
  assert.equal(completedApproval.type, 'command')
  await completedSession.respondToApproval(completedApproval.id, {
    type: 'option',
    optionId: completedApproval.options.find(option => option.intent === 'approve')!.id,
  })
  await completedTape.until(events => events.some(event => event.type === 'turn/completed'))
  const completedUser = completedTape.events.findLast(event =>
    event.type === 'item/completed' && event.item.type === 'userMessage',
  )
  assert.ok(completedUser && completedUser.type === 'item/completed' && completedUser.item.type === 'userMessage')
  const completedAccess = completedSession as unknown as {
    recordedUserInput(item: UserMessageItem): UserMessageItem
  }
  const freshRead = { ...completedUser.item, content: [{ type: 'text' as const, text: 'fresh read' }] }
  assert.deepEqual(completedAccess.recordedUserInput(freshRead), freshRead)
})

test('a turn end clears input that never bound to a user item', async (t) => {
  const unboundRuntime = makeRuntime({ FAKE_CODEX_SKIP_USER_ITEM: '1' })
  t.after(() => unboundRuntime.dispose())
  await unboundRuntime.start()
  const unboundTape = recorder(unboundRuntime)
  const unboundSession = await unboundRuntime.createSession({ cwd: '/w' })
  const sent = 'input whose item the runtime did not announce'
  await unboundSession.send([{ type: 'text', text: sent }])
  await unboundTape.until(events => events.some(event => event.type === 'approval/requested'))
  const unboundApprovalEvent = unboundTape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> => event.type === 'approval/requested',
  )
  assert.ok(unboundApprovalEvent)
  const unboundApproval = unboundApprovalEvent.approval
  assert.equal(unboundApproval.type, 'command')
  await unboundSession.respondToApproval(unboundApproval.id, {
    type: 'option',
    optionId: unboundApproval.options.find(option => option.intent === 'approve')!.id,
  })
  await unboundTape.until(events => events.some(event => event.type === 'turn/completed'))
  const unboundAccess = unboundSession as unknown as {
    noteUserInput(id: string, text: string): void
    recordedUserInput(item: UserMessageItem): UserMessageItem
  }
  const lateItem = {
    id: 'late-item' as UserMessageItem['id'],
    type: 'userMessage' as const,
    content: [{ type: 'text' as const, text: sent }],
  }
  unboundAccess.noteUserInput(String(lateItem.id), sent)
  assert.deepEqual(unboundAccess.recordedUserInput(lateItem), lateItem)
})

test('a thread working on its first turn is in the list, under its ask', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()

  // Codex stores nothing at thread/start, so this thread is in no listing of
  // its own — and the sidebar used to have no row for it until the turn it
  // was busy with had ended.
  const session = await runtime.createSession({ cwd: '/w' })
  const before = await runtime.listSessions({ pageSize: 10 })
  assert.equal(
    before.data.filter((summary) => String(summary.id) === String(session.id)).length,
    1,
    'a thread open here has a row from the moment it exists',
  )

  await session.send([
    deskContextContent(wrapContext('Uncommitted changes', 'Status: ## main')),
    { type: 'text', text: 'Count slowly from 1 to 30, one number per line.' },
  ])
  const during = await runtime.listSessions({ pageSize: 10 })
  const row = during.data.find((summary) => String(summary.id) === String(session.id))
  assert.equal(row?.status.type, 'active', 'a working thread says so, so the Working band finds it')
  assert.equal(
    row?.preview,
    'Count slowly from 1 to 30, one number per line.',
    'the row shows the ask, not the envelope HarnessDesk prepended',
  )
  // Every stored thread is still listed, and the one Codex has now stored
  // under this same id is laid over rather than repeated.
  assert.equal(during.data.filter((summary) => String(summary.id) === 'thread-2').length, 1)
  assert.equal(during.data.filter((summary) => String(summary.id) === 'thread-3').length, 1)
  assert.equal(during.data.filter((summary) => String(summary.id) === String(session.id)).length, 1)

  // Later pages are Codex's alone: the live row belongs to the first page, or
  // it would repeat itself down the list.
  const paged = await runtime.listSessions({ pageSize: 10, cursor: 'next' })
  assert.ok(
    !paged.data.some((summary) => summary.status.type === 'active'),
    'no live row is laid over a later page',
  )

  // Archiving is the one thing that takes the row away again — the overlay
  // must not put back what Codex has stopped listing.
  await runtime.archiveSession(session.id, true)
  const after = await runtime.listSessions({ pageSize: 10 })
  assert.ok(
    !after.data.some((summary) => summary.status.type === 'active'),
    'a thread archived while open here leaves the list',
  )
})

test('a thread archived in Codex’s own window while open here leaves the ordinary list too', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const home = await mkdtemp(join(tmpdir(), 'hd-shared-archive-'))
  const env = { FAKE_CODEX_MUTABLE_HISTORY: '1', FAKE_CODEX_HOLD_HISTORY_PAGE: 'until-archive', FAKE_CODEX_MCP_CHILDREN: join(home, 'children.jsonl'), HARNESSDESK_CODEX_PROCESS_GROUP: 'archive' }
  const runtime = makeRuntime(env, { codexHome: home })
  const elsewhere = makeRuntime(env, { codexHome: home })
  t.after(async () => { await runtime.dispose(); await elsewhere.dispose(); await rm(home, { recursive: true, force: true }) })
  await runtime.start()
  await elsewhere.start()
  const live = await runtime.resumeSession(sessionId('thread-2'))
  const listed = async () => (await runtime.listSessions()).data.some(row => row.id === live.id)
  assert.equal(await listed(), true)
  await elsewhere.archiveSession(live.id, true)
  const inArchive = async () => (await runtime.listSessions({ archived: 'only' })).data.some(row => row.id === live.id)
  assert.equal(await inArchive(), true)
  assert.equal(await listed(), false)
  // Taken out again there, it is back in the one list and gone from the other.
  await elsewhere.archiveSession(live.id, false)
  assert.equal(await listed(), true)
  assert.equal(await inArchive(), false)
  // A list asked for before it was archived again, and answered after, does not bring it back.
  const slow = runtime.listSessions({ pageSize: 20 })
  await elsewhere.archiveSession(live.id, true)
  assert.equal(await inArchive(), true)
  await slow
  assert.equal(await listed(), false)
})

test('deleteSession closes and removes live session from in-memory registry (#412)', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()

  const session = await runtime.createSession({ cwd: '/w' })
  const before = await runtime.listSessions({ pageSize: 10 })
  assert.ok(
    before.data.some((summary) => String(summary.id) === String(session.id)),
    'session is listed before deletion',
  )

  await runtime.deleteSession(session.id)

  const after = await runtime.listSessions({ pageSize: 10 })
  assert.ok(
    !after.data.some((summary) => String(summary.id) === String(session.id)),
    'deleted session is no longer returned in listSessions',
  )
  assert.equal((await runtime.tasks.list(session.id)).length, 0, 'tasks for session are forgotten')
  await assert.rejects(
    () => runtime.resumeSession(session.id),
    /not found/,
    'resuming a deleted session fails rather than returning stale in-memory instance',
  )
})

test('reading a session brings every turn item', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()

  // The fake plays 0.149.0 here, whose threads are read whole; paged history
  // is `history.test.ts`'s.
  const session = await runtime.readSession(sessionId('thread-e2e'))
  assert.equal(session.itemsLoaded, true)
  const items = allItems(session)
  assert.equal(items.length, 2, 'both items of the stored turn')
  assert.deepEqual(
    items.map((item) => item.type),
    ['userMessage', 'assistantMessage'],
  )
})

test('moderation replaces streamed text and survives completed turns and history reads', async (t) => {
  const runtime = makeRuntime({
    FAKE_CODEX_VERSION: '0.172.0',
    FAKE_CODEX_MODERATION_ITEMS: JSON.stringify(moderationCases.map(({ item }) => ({
      ...item, moderation: item.moderation && { moderated: item.moderation.moderated, display: item.moderation.display },
    }))),
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'Exercise moderation displays.' }])
  await tape.until(events => events.some(event => event.type === 'turn/completed'))

  for (const { name, item, expected } of moderationCases) {
    const completion = tape.events.findIndex(event => event.type === 'item/completed' && event.item.id === item.id)
    assert.ok(completion >= 0, name)
    const before = allItems(reduceAll(baseSession(String(session.id)), tape.events.slice(0, completion)))
      .find(candidate => candidate.id === item.id)
    assert.equal(before?.type === 'assistantMessage' && before.text, item.text, `${name}: deltas really showed the original`)
    const after = allItems(reduceAll(baseSession(String(session.id)), tape.events.slice(0, completion + 1)))
      .find(candidate => candidate.id === item.id)
    assert.equal(after?.type === 'assistantMessage' && after.text, expected, `${name}: completion replaces the deltas`)
  }

  const expected = moderationCases.map(({ expected }) => expected)
  const texts = (session: Session) => allItems(session).flatMap(item => item.type === 'assistantMessage' ? [item.text] : [])
  assert.deepEqual(texts(reduceAll(baseSession(String(session.id)), tape.events)), expected)
  assert.deepEqual(texts(await runtime.readSession(session.id)), expected)
})

test('a full turn streams through as an ordered event sequence', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const session = await runtime.createSession({ cwd: '/w', model: 'gpt-6.2-sol' })
  assert.equal(session.settings().model, 'gpt-6.2-sol')
  const permissions = session.options().find((option) => option.id === 'permissions')
  assert.equal(permissions?.currentValue, ':workspace')

  await session.send([{ type: 'text', text: 'List the files here.' }])

  // The command asks for approval before it runs.
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
  const requested = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> =>
      event.type === 'approval/requested',
  )
  const approval = requested?.approval as Approval
  assert.equal(approval.type, 'command')
  assert.equal(approval.type === 'command' && approval.command, 'ls -la')
  assert.equal(approval.reason, 'Needs to read the working directory')
  assert.deepEqual(
    approval.type === 'command' ? approval.options.map((option) => option.intent) : [],
    ['approve', 'approveAlways', 'deny'],
  )

  const allow = approval.type === 'command' ? approval.options[0] : undefined
  await session.respondToApproval(approval.id, { type: 'option', optionId: allow?.id ?? 'opt-0' })

  await tape.until((events) => events.some((event) => event.type === 'turn/completed'))

  const folded = reduceAll(baseSession(), tape.events)
  // Conversation warnings are quiet rows beside the turn's ordered content.
  const items = allItems(folded).filter(item => item.type !== 'notice')
  assert.deepEqual(
    items.map((item) => item.type),
    ['userMessage', 'assistantMessage', 'command'],
  )
  const assistant = items[1]
  assert.equal(assistant?.type === 'assistantMessage' && assistant.text, 'Running ls.')
  const command = items[2]
  assert.equal(command?.type === 'command' && command.status, 'completed')
  assert.equal(command?.type === 'command' && command.output, 'README.md\n')
  assert.equal(folded.turns[0]?.status, 'completed')
})

test('a stop closes the turn’s open approval before the turn ends, so no card stays answerable', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const session = await runtime.createSession({ cwd: '/w', model: 'gpt-6.2-sol' })
  await session.send([{ type: 'text', text: 'List the files here.' }])
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
  const requested = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> => event.type === 'approval/requested',
  )

  await session.interrupt()
  await tape.until((events) => events.some((event) => event.type === 'turn/completed'))

  const resolvedAt = tape.events.findIndex((event) => event.type === 'approval/resolved')
  const completedAt = tape.events.findIndex((event) => event.type === 'turn/completed')
  assert.ok(resolvedAt >= 0 && resolvedAt < completedAt, 'the ask closes before the stopped turn is told')
  const resolved = tape.events[resolvedAt]
  assert.equal(resolved?.type === 'approval/resolved' && resolved.approvalId, requested?.approval.id)
  assert.equal(resolved?.type === 'approval/resolved' && resolved.resolution.outcome, 'abandoned')
  // A late answer from a card that was still on screen is refused, never sent into the ended turn.
  await assert.rejects(Promise.resolve().then(() => session.respondToApproval(requested!.approval.id, { type: 'option', optionId: 'opt-0' })))
})

test('the tokens Codex reported survive re-reading the session', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  // A thread this process has never opened has no tokens to report, and
  // `thread/read` carries none of its own — the honest answer is nothing.
  const cold = await runtime.readSession(sessionId('thread-e2e'))
  assert.equal(cold.usage, null)

  const session = await runtime.createSession({ cwd: '/w', model: 'gpt-6.2-sol' })
  await session.send([{ type: 'text', text: 'List the files here.' }])
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
  const requested = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> =>
      event.type === 'approval/requested',
  )
  const approval = requested?.approval as Approval
  const allow = approval.type === 'command' ? approval.options[0] : undefined
  await session.respondToApproval(approval.id, { type: 'option', optionId: allow?.id ?? 'opt-0' })
  await tape.until((events) => events.some((event) => event.type === 'usage/updated'))

  const reported = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'usage/updated' }> =>
      event.type === 'usage/updated',
  )?.usage
  // Codex's own `tokens_in_context_window`: the last response's tokens less the
  // reasoning it drops from the next request.
  assert.equal(reported?.contextUsed, 55_200)
  assert.equal(reported?.contextWindow, 272_000)

  // Re-opening a conversation reads it again, and the ring must not go out.
  const reread = await runtime.readSession(session.id)
  assert.deepEqual(reread.usage, reported)
})

test('declining an approval is carried through to the runtime', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))

  const requested = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> =>
      event.type === 'approval/requested',
  )
  const approval = requested!.approval
  const deny = approval.type === 'command' ? approval.options.find((o) => o.intent === 'deny') : undefined
  // Asserted rather than `deny!`: if the fixture ever stops offering a deny
  // option this should read as "there was nothing to decline", not as a
  // TypeError on a line that looks unrelated.
  assert.ok(deny, 'the command approval offers a way to decline')
  await session.respondToApproval(approval.id, { type: 'option', optionId: deny.id })

  await tape.until((events) => events.some((event) => event.type === 'approval/resolved'))
  await tape.until((events) => events.some((event) => event.type === 'turn/completed'))

  /* Waiting for those two proves nothing on its own: an *approval* produces
     both. What "carried through to the runtime" means is that the command did
     not run — the fake answers an approval by streaming `ls -la` output and
     completing the item, and a decline by completing the turn with nothing in
     it. So the decision is checked where it landed, and the absence of the
     work is checked beside it. */
  const resolved = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/resolved' }> =>
      event.type === 'approval/resolved',
  )
  assert.deepEqual(resolved?.resolution, { outcome: 'decided', decision: { type: 'option', optionId: deny.id } })

  /* Completion *and* output. A regression that streams the command's output
     without ever completing its item would leave a "no completed command"
     check green while the command had plainly run. */
  const commandItems = new Set(
    tape.events
      .filter((event) => event.type === 'item/started' && event.item.type === 'command')
      .map((event) => (event as Extract<AgentEvent, { type: 'item/started' }>).item.id),
  )
  const ranTheCommand = tape.events.some(
    (event) =>
      (event.type === 'item/completed' && event.item.type === 'command') ||
      (event.type === 'item/delta' && commandItems.has(event.itemId)),
  )
  assert.equal(ranTheCommand, false, 'declining must not run the command it asked about')
  // The command item *is* started — that is how the runtime says what it wants
  // to run. Started is not run; output and completion are.
  assert.ok(commandItems.size > 0, 'the command was proposed, so there is something to have declined')
})

test('a user verification (0.155.0) is answered cancel over the wire, and the person is told, not asked', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  const session = await runtime.createSession({ cwd: '/w' })
  const from = tape.events.length
  await session.send([{ type: 'text', text: 'verify Confirm the transfer' }])
  await tape.until((events) => events.slice(from).some((event) => event.type === 'turn/completed'))
  const turn = tape.events.slice(from)

  // The fake's agent repeats what reached it on the wire, so the answer is
  // checked where it landed rather than where it was written.
  const said = turn.flatMap((event) =>
    event.type === 'item/completed' && event.item.type === 'assistantMessage' ? [event.item.text] : [],
  )
  assert.deepEqual(said, ['The verification came back "cancel" with nothing signed.'])
  assert.deepEqual(
    turn.filter((event) => event.type === 'notice'),
    [
      {
        type: 'notice',
        class: 'conversation',
        kind: 'conversation:verification',
        sessionId: session.id,
        level: 'warning',
        message:
          'payments asked to verify it is you ("Confirm the transfer"). HarnessDesk cannot do that, so the request was cancelled.',
      },
    ],
  )
  assert.equal(turn.some((event) => event.type === 'approval/requested'), false, 'nobody is asked to sign anything')
})

test('answering an unknown approval fails loudly rather than silently', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })
  await assert.rejects(
    () => session.respondToApproval(approvalId('nope'), { type: 'option', optionId: 'opt-0' }),
    /No approval is pending/,
  )
})

test('steer and interrupt refuse when no turn is running', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })

  await assert.rejects(() => session.interrupt(), /no turn is currently running/)
  await assert.rejects(
    () => session.steer([{ type: 'text', text: 'also check tests' }]),
    /no turn is currently running/,
  )
})

test('steer sends the active turn id as a precondition', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  // The fake rejects any expectedTurnId that is not the live turn.
  await session.steer([{ type: 'text', text: 'also check tests' }])
})

test('interrupt ends the turn as interrupted', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  await session.interrupt()
  await tape.until((events) =>
    events.some((event) => event.type === 'turn/completed' && event.turn.status === 'interrupted'),
  )
})

test('setting a title round-trips through the runtime', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.setTitle('Directory audit')
  await tape.until((events) =>
    events.some((event) => event.type === 'session/title' && event.title === 'Directory audit'),
  )
})

test('a thread name is the person\'s words, cut on a word', () => {
  assert.equal(
    nameFromMessage(`${wrapContext('Git', 'on branch x')}\n\nAdd a New game button`),
    'Add a New game button',
  )
  // Only the first line: the rest is the request, not its name.
  assert.equal(nameFromMessage('Fix the grouping\nand then commit it'), 'Fix the grouping')
  assert.equal(
    nameFromMessage(`Rewrite ${'the sidebar grouping logic '.repeat(4)}today`),
    'Rewrite the sidebar grouping logic the sidebar grouping…',
  )
  // Nothing but envelope is nothing to call it.
  assert.equal(nameFromMessage(wrapContext('Git', 'on branch x')), null)
})

test('a first message with HarnessDesk\'s own envelope names the thread; a plain one does not', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)

  // The composer sends a chip as a context block ahead of the ask. Codex
  // would show that block as the thread's name, so the thread is named
  // through Codex's own call and both windows read the same.
  const enveloped = await runtime.createSession({ cwd: '/w' })
  await enveloped.send([
    deskContextContent(wrapContext('Uncommitted changes', 'Status: ## main')),
    { type: 'text', text: 'Reply with exactly: ok' },
  ])
  await tape.until((events) =>
    events.some((event) => event.type === 'session/title' && event.title === 'Reply with exactly: ok'),
  )

  // A plain first message already reads the same in both windows; nothing is
  // written, and the thread stays free for Codex to name.
  const plain = await runtime.createSession({ cwd: '/w' })
  const before = tape.events.length
  await plain.send([{ type: 'text', text: 'List the files here.' }])
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.ok(
    !tape.events.slice(before).some((event) => event.type === 'session/title'),
    'no name is invented for a message that needed no cleaning',
  )
})

test('a name Codex has not answered yet is not replaced by the opening message', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = mkdtempSync(join(tmpdir(), 'codex-name-'))
  const hold = join(home, 'hold')
  writeFileSync(hold, '')
  const runtime = makeRuntime({ FAKE_CODEX_NAME_HOLD: hold })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(home, { recursive: true, force: true }))
  await runtime.start()
  const tape = recorder(runtime)

  // An assistant names its task, waits a while, and begins without the answer.
  const session = await runtime.createSession({ cwd: '/w' })
  const named = session.setTitle('Explain the rounding')
  await session.send([
    deskContextContent(wrapContext('Git', 'on branch main')),
    { type: 'text', text: 'Read price.js and say how it rounds' },
  ])
  rmSync(hold)
  await named
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
  assert.deepEqual(
    tape.events.flatMap((event) => event.type === 'session/title' ? [event.title] : []),
    ['Explain the rounding'],
  )
})

test('the opening message names the thread before its turn is asked for, not as it begins', async (t) => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = mkdtempSync(join(tmpdir(), 'codex-name-'))
  const calls = join(home, 'calls.log')
  const runtime = makeRuntime({ FAKE_CODEX_CALLS: calls })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(home, { recursive: true, force: true }))
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([
    deskContextContent(wrapContext('Git', 'on branch main')),
    { type: 'text', text: 'Read price.js' },
  ])
  // Codex refuses a name that reaches it while it is still writing the thread's file.
  assert.deepEqual(
    readFileSync(calls, 'utf8').split('\n').filter((method) => method === 'thread/name/set' || method === 'turn/start'),
    ['thread/name/set', 'turn/start'],
  )
})

test('resuming twice returns the same live handle', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const first = await runtime.resumeSession(sessionId('thread-e2e'))
  const second = await runtime.resumeSession(sessionId('thread-e2e'))
  assert.equal(first, second)
})

test('disposal abandons any approval still waiting', async (t) => {
  const runtime = makeRuntime()
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'go' }])
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))

  await runtime.dispose()

  const resolved = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/resolved' }> =>
      event.type === 'approval/resolved',
  )
  assert.equal(resolved?.resolution.outcome, 'abandoned')
  t.diagnostic('an open dialog must be told its request is dead')
})

// ------------------------------------------------------------------- options

const optionsEvents = (events: AgentEvent[]) =>
  events.filter(
    (event): event is Extract<AgentEvent, { type: 'session/options' }> =>
      event.type === 'session/options',
  )

test('a settings change is applied through thread/settings/update and folded back from Codex', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })

  await session.setOption('permissions', ':read-only')
  assert.equal(session.options().find((o) => o.id === 'permissions')?.currentValue, ':read-only')

  // Codex answers with the whole settings record; the fold must agree with it.
  await tape.until((events) => optionsEvents(events).length >= 2)
  const latest = optionsEvents(tape.events).at(-1)
  assert.equal(latest?.options.find((o) => o.id === 'permissions')?.currentValue, ':read-only')

  // Switching to plan mode makes Codex set the mode's preset effort too, and
  // the notification is what tells us so — one change, two options moved.
  await session.setOption('mode', 'plan')
  await tape.until((events) =>
    optionsEvents(events).some((event) =>
      event.options.some((o) => o.id === 'mode' && o.currentValue === 'plan'),
    ),
  )
  const options = session.options()
  assert.equal(options.find((o) => o.id === 'mode')?.currentValue, 'plan')
  assert.equal(options.find((o) => o.id === 'effort')?.currentValue, 'medium')
})

test('changing the model is reported as a settings change as well as an options change', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.updateSettings({ model: 'gpt-6.2-sol' })
  // Same model: nothing to announce as a settings change.
  assert.ok(!tape.events.some((e) => e.type === 'session/settings'))
  await assert.rejects(() => session.setOption('model', 'gpt-99'), /not one of the values/)
  t.diagnostic('Codex would have accepted gpt-99 silently; the adapter refuses it first')
})

test('a profile Codex refuses is surfaced, and the session is unchanged', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })
  // `ci` is declared by the fake's profile list but the fake refuses it on
  // update, the way the real server refuses a profile its config cannot load.
  const before = session.options()
  await assert.rejects(() => runtime.createSession({ cwd: '/w', options: { permissions: 'nope' } }))
  assert.deepEqual(session.options(), before)
})

test('initial options that need a follow-up update are applied, or the session is closed', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({
    cwd: '/w',
    options: { permissions: ':read-only', effort: 'high', approvals: 'never' },
  })
  const options = session.options()
  assert.equal(options.find((o) => o.id === 'permissions')?.currentValue, ':read-only')
  assert.equal(options.find((o) => o.id === 'effort')?.currentValue, 'high')
  assert.equal(options.find((o) => o.id === 'approvals')?.currentValue, 'never')
})

test('a feature Codex cannot flip at runtime fails with Codex\'s own explanation', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const options = await runtime.listOptions()
  assert.deepEqual(
    options.map((o) => o.id),
    ['feature.memories', 'feature.prevent_idle_sleep', 'feature.silent_flag'],
    'beta features only, across both pages',
  )
  await assert.rejects(
    () => runtime.setOption('feature.prevent_idle_sleep', true),
    /currently supported features are memories/,
  )
  await runtime.setOption('feature.memories', true)
  assert.equal((await runtime.listOptions()).find((o) => o.id === 'feature.memories')?.currentValue, true)
})

test('a feature Codex 0.153.0 silently declines to flip is refused out loud, naming config.toml', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  // The server answers `{ enablement: {} }` with no error; before this read
  // the answer, the toggle reported success and snapped back on the next list.
  await assert.rejects(() => runtime.setOption('feature.silent_flag', true), /config\.toml/)
  assert.equal((await runtime.listOptions()).find((o) => o.id === 'feature.silent_flag')?.currentValue, false)
})

test('defaultSessionOptions declares the next session before one exists', async () => {
  const runtime = makeRuntime()
  await runtime.start()
  try {
    const options = await runtime.defaultSessionOptions('/tmp/repo')
    const model = options.find((option) => option.id === 'model')
    assert.ok(model, 'a model option is declared with no thread started')
    assert.equal(model.type, 'select')
    assert.equal(model.currentValue, 'gpt-6.2-sol')

    // A pick rides along and the list re-declares around it, the same
    // constraint model live sessions use.
    const picked = await runtime.defaultSessionOptions('/tmp/repo', { effort: 'high' })
    assert.equal(picked.find((option) => option.id === 'effort')?.currentValue, 'high')

    // A value the runtime would refuse at start is refused here too.
    await assert.rejects(
      runtime.defaultSessionOptions('/tmp/repo', { model: 'no-such-model' }),
      /not one of the values/,
    )
  } finally {
    await runtime.dispose()
  }
})

test("a draft named no folder reads the home folder's configuration, not this process's", async (t) => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { homedir, tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'codex-draft-'))
  const folders = join(dir, 'folders.jsonl')
  const runtime = makeRuntime({ FAKE_CODEX_FOLDERS: folders })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await runtime.start()
  // Which folder each configuration read made for one draft was asked about.
  const asked = async (cwd?: string): Promise<string[]> => {
    const read = (): string[] => {
      try {
        return readFileSync(folders, 'utf8').split('\n').filter(Boolean)
      } catch {
        return []
      }
    }
    const before = read().length
    await runtime.defaultSessionOptions(cwd)
    return read()
      .slice(before)
      .map((line) => JSON.parse(line) as { method: string; cwd: string | null })
      .map((entry) => `${entry.method} ${entry.cwd}`)
      .sort()
  }
  // The control: a folder named is the folder asked about.
  assert.deepEqual(await asked('/tmp/repo'), ['config/read /tmp/repo', 'permissionProfile/list /tmp/repo'])
  // Named none, the project layers are the home folder's — the same however
  // the app was started — and never this process's working directory.
  assert.notEqual(process.cwd(), homedir())
  assert.deepEqual(await asked(), [`config/read ${homedir()}`, `permissionProfile/list ${homedir()}`])
})

test('Codex profiles are offered for new sessions while an unselected start stays plain', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const codexHome = mkdtempSync(join(tmpdir(), 'codex-profile-runtime-'))
  writeFileSync(
    join(codexHome, 'sol.config.toml'),
    'model = "gpt-5.6-sol"\nmodel_context_window = 872000\nmodel_auto_compact_token_limit = 550000\n',
  )
  const runtime = makeRuntime({ FAKE_CODEX_ECHO_STARTS: '1' }, { codexHome })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(codexHome, { recursive: true, force: true }))
  await runtime.start()

  const defaults = await runtime.defaultSessionOptions('/w')
  const profile = defaults.find((option) => option.id === CODEX_PROFILE_OPTION_ID)
  assert.equal(profile?.type, 'select')
  assert.deepEqual(
    profile?.type === 'select' ? profile.choices.map((choice) => [choice.value, choice.label]) : [],
    [['', 'None'], ['sol', 'sol']],
  )

  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await tape.until((events) => noticeMessages(events).some((message) => message.startsWith('STARTED ')))
  const start = JSON.parse(
    noticeMessages(tape.events).find((message) => message.startsWith('STARTED '))!.slice('STARTED '.length),
  ) as Record<string, unknown>
  assert.deepEqual(start['config'], VENDOR_SURFACES_OFF, 'no profile adds nothing but the vendor plugins turned off')
  assert.ok(!session.options().some((option) => option.id === CODEX_PROFILE_OPTION_ID), 'the unreported profile is start-only')
})

test('a selected profile reaches thread/start and the context window is read back from usage', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const codexHome = mkdtempSync(join(tmpdir(), 'codex-profile-runtime-'))
  writeFileSync(
    join(codexHome, 'sol.config.toml'),
    'model = "gpt-5.6-sol"\nmodel_context_window = 872000\nmodel_auto_compact_token_limit = 550000\n',
  )
  const runtime = makeRuntime(
    {
      FAKE_CODEX_ECHO_STARTS: '1',
      FAKE_CODEX_ADDITIONAL_MODEL: 'gpt-5.6-sol',
      FAKE_CODEX_ADDITIONAL_MODEL_NAME: 'GPT-5.6 Sol',
    },
    { codexHome },
  )
  t.after(() => runtime.dispose())
  t.after(() => rmSync(codexHome, { recursive: true, force: true }))
  await runtime.start()

  const selected = await runtime.defaultSessionOptions('/w', { [CODEX_PROFILE_OPTION_ID]: 'sol' })
  assert.equal(selected.find((option) => option.id === CODEX_PROFILE_OPTION_ID)?.currentValue, 'sol')
  assert.equal(selected.find((option) => option.id === 'model')?.currentValue, 'gpt-5.6-sol')

  const tape = recorder(runtime)
  const session = await runtime.createSession({
    cwd: '/w',
    options: { [CODEX_PROFILE_OPTION_ID]: 'sol' },
  })
  assert.equal(session.settings().model, 'gpt-5.6-sol', 'the model is read from thread/start response')
  await tape.until((events) => noticeMessages(events).some((message) => message.startsWith('STARTED ')))
  const start = JSON.parse(
    noticeMessages(tape.events).find((message) => message.startsWith('STARTED '))!.slice('STARTED '.length),
  ) as { config?: Record<string, unknown> }
  assert.deepEqual(start.config, {
    model_context_window: 872_000,
    model_auto_compact_token_limit: 550_000,
    ...VENDOR_SURFACES_OFF,
  })

  await session.send([{ type: 'text', text: 'Report the active context window.' }])
  await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
  const requested = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'approval/requested' }> => event.type === 'approval/requested',
  )
  assert.ok(requested)
  const approval = requested.approval as Approval
  const allow = approval.type === 'command' ? approval.options[0] : undefined
  await session.respondToApproval(approval.id, { type: 'option', optionId: allow?.id ?? 'opt-0' })
  await tape.until((events) => events.some((event) => event.type === 'usage/updated'))
  const usage = tape.events.find(
    (event): event is Extract<AgentEvent, { type: 'usage/updated' }> => event.type === 'usage/updated',
  )?.usage
  assert.equal(usage?.contextWindow, 872_000, 'the number is the fake app-server usage report')
})

test('a selected profile is revalidated at start after discovery', async (t) => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const codexHome = mkdtempSync(join(tmpdir(), 'codex-profile-runtime-'))
  const profilePath = join(codexHome, 'sol.config.toml')
  const callsPath = join(codexHome, 'calls.log')
  writeFileSync(profilePath, 'model = "gpt-5.6-sol"\n')
  const runtime = makeRuntime({ FAKE_CODEX_CALLS: callsPath }, { codexHome })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(codexHome, { recursive: true, force: true }))
  await runtime.start()

  for (const change of ['malformed', 'missing'] as const) {
    writeFileSync(profilePath, 'model = "gpt-5.6-sol"\n')
    const discovered = await runtime.defaultSessionOptions('/w', { [CODEX_PROFILE_OPTION_ID]: 'sol' })
    const choice = discovered.find((option) => option.id === CODEX_PROFILE_OPTION_ID)
    assert.ok(choice?.type === 'select' && choice.choices.some((entry) => entry.value === 'sol' && !entry.disabled))
    if (change === 'malformed') writeFileSync(profilePath, 'model = ["not-a-model"]\n')
    else unlinkSync(profilePath)

    await assert.rejects(
      () => runtime.createSession({ cwd: '/w', options: { [CODEX_PROFILE_OPTION_ID]: 'sol' } }),
      /sol\.config\.toml/,
      `${change} profile must be refused at session start`,
    )
  }

  const calls = readFileSync(callsPath, 'utf8').split('\n').filter(Boolean)
  assert.ok(calls.includes('initialize'), 'the fake app-server request log is populated')
  assert.ok(
    !calls.includes('thread/start'),
    `a rejected selection never sends thread/start; fake saw: ${calls.join(', ')}`,
  )
})

test('a profile outside the bounded discovery set cannot be started by a retained selection', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const codexHome = mkdtempSync(join(tmpdir(), 'codex-profile-runtime-'))
  for (let index = 64; index >= 0; index -= 1) {
    writeFileSync(join(codexHome, `p${String(index).padStart(2, '0')}.config.toml`), 'model = "gpt-profile"\n')
  }
  const runtime = makeRuntime({}, { codexHome })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(codexHome, { recursive: true, force: true }))
  await runtime.start()

  const selected = await runtime.defaultSessionOptions('/w', { [CODEX_PROFILE_OPTION_ID]: 'p64' })
  const option = selected.find((entry) => entry.id === CODEX_PROFILE_OPTION_ID)
  assert.match(
    option?.type === 'select' ? (option.choices.find((choice) => choice.value === 'p64')?.disabled ?? '') : '',
    /not available/,
  )
  await assert.rejects(
    () => runtime.createSession({ cwd: '/w', options: { [CODEX_PROFILE_OPTION_ID]: 'p64' } }),
    /not an available profile/,
  )
})

test('start model precedence is route, ordinary option, legacy option, then profile', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const codexHome = mkdtempSync(join(tmpdir(), 'codex-profile-runtime-'))
  writeFileSync(join(codexHome, 'sol.config.toml'), 'model = "profile-model"\n')
  const runtime = makeRuntime({ FAKE_CODEX_ECHO_STARTS: '1', FAKE_CODEX_ADDITIONAL_MODEL: 'profile-model' }, { codexHome })
  t.after(() => runtime.dispose())
  t.after(() => rmSync(codexHome, { recursive: true, force: true }))
  await runtime.start()
  const tape = recorder(runtime)
  const profile = { [CODEX_PROFILE_OPTION_ID]: 'sol' }
  const cases: readonly { readonly options: SessionOptions; readonly model: string }[] = [
    { options: { cwd: '/w', options: profile }, model: 'profile-model' },
    { options: { cwd: '/w', model: 'legacy-model', options: profile }, model: 'legacy-model' },
    {
      options: { cwd: '/w', model: 'legacy-model', options: { ...profile, model: 'ordinary-model' } },
      model: 'ordinary-model',
    },
    {
      options: {
        cwd: '/w',
        model: 'legacy-model',
        options: { ...profile, model: 'ordinary-model' },
        route: {
          id: 'route-1',
          name: 'Gateway',
          endpoint: 'http://127.0.0.1:9/t/example',
          wireProtocol: 'responses',
          token: 'example',
          model: 'route-model',
        },
      },
      model: 'route-model',
    },
  ]

  const starts: Record<string, unknown>[] = []
  for (const entry of cases) {
    const before = noticeMessages(tape.events).filter((message) => message.startsWith('STARTED ')).length
    const session = await runtime.createSession(entry.options)
    await tape.until(
      (events) => noticeMessages(events).filter((message) => message.startsWith('STARTED ')).length > before,
    )
    starts.push(
      JSON.parse(
        noticeMessages(tape.events).filter((message) => message.startsWith('STARTED ')).at(-1)!.slice('STARTED '.length),
      ) as Record<string, unknown>,
    )
    await session.close()
  }
  assert.deepEqual(starts.map((start) => start['model']), cases.map((entry) => entry.model))
  assert.equal(starts.at(-1)?.['modelProvider'], 'harnessdesk_route')
})

test('the install command names the package manager that put this Codex here', async () => {
  const { installCommandFor } = await import('../src/runtime.js')
  assert.equal(installCommandFor('/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'), 'npm i -g @openai/codex')
  assert.equal(installCommandFor('/nowhere/Cellar/codex/0.1.0/bin/codex', 'darwin'), 'brew install codex')
  assert.equal(installCommandFor(null, 'darwin'), 'brew install codex')
  // Homebrew is the exception on a Linux server, and is not there at all on Windows.
  assert.equal(installCommandFor('/nowhere/Cellar/codex/0.1.0/bin/codex', 'linux'), 'brew install codex')
  assert.equal(installCommandFor('/usr/local/bin/codex-nowhere', 'linux'), 'npm i -g @openai/codex')
  assert.equal(installCommandFor(null, 'linux'), 'npm i -g @openai/codex')
  assert.equal(installCommandFor(null, 'win32'), 'npm i -g @openai/codex')
})

test('a Codex that could not read its catalogue says so on the model option', async () => {
  const runtime = makeRuntime({ FAKE_CODEX_CATALOG_WARNING: '1' })
  await runtime.start()
  try {
    // The warning arrives on stderr during startup; give the pipe a moment.
    let description: string | undefined
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const options = await runtime.defaultSessionOptions('/tmp/repo')
      description = options.find((option) => option.id === 'model')?.description
      if (description) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.match(description ?? '', /could not read its current model catalogue/)
    assert.match(description ?? '', /unknown variant `max`/)
    assert.doesNotMatch(description ?? '', /body:|column/)
    // It survives a catalogue re-read — the binary is the same binary.
    await runtime.refreshCatalog()
    const again = await runtime.defaultSessionOptions('/tmp/repo')
    assert.match(again.find((option) => option.id === 'model')?.description ?? '', /unknown variant/)
  } finally {
    await runtime.dispose()
  }
})

test('a clean Codex draws no catalogue note', async () => {
  const runtime = makeRuntime()
  await runtime.start()
  try {
    const options = await runtime.defaultSessionOptions('/tmp/repo')
    assert.equal(options.find((option) => option.id === 'model')?.description, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('refreshCatalog re-reads and announces; live sessions re-declare', async () => {
  const runtime = makeRuntime()
  const { events, until } = recorder(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: '/tmp/repo' })
    await until((seen) => seen.some((event) => event.type === 'session/started'))
    const before = events.length
    await runtime.refreshCatalog()
    const after = events.slice(before)
    assert.ok(after.some((event) => event.type === 'catalog/changed'), 'the runtime announces the re-read')
    assert.ok(
      after.some((event) => event.type === 'session/options' && event.sessionId === session.id),
      'the live session re-declares its options',
    )
  } finally {
    await runtime.dispose()
  }
})

test('checkInstallation moves an idle runtime onto an upgraded binary, and waits while busy', async () => {
  const runtime = makeRuntime()
  const { until } = recorder(runtime)
  await runtime.start()
  const saved = process.env['FAKE_CODEX_VERSION']
  try {
    assert.equal(runtime.info.version, 'codex-cli 0.149.0')
    assert.deepEqual(await runtime.checkInstallation(), { changed: false })

    // "Upgrade" the binary: discovery probes `--version` in this process's
    // environment, so the fixture reports the new number from here on.
    const session = await runtime.createSession({ cwd: '/tmp/repo' })
    process.env['FAKE_CODEX_VERSION'] = '0.200.0'

    // Busy: the existing conversation stays on its original build while its turn runs.
    await session.send([{ type: 'text', text: 'hello' }])
    await until((seen) => seen.some((event) => event.type === 'turn/started'))
    const deferred = await runtime.checkInstallation()
    assert.deepEqual(deferred, { changed: true, from: 'codex-cli 0.149.0', to: 'codex-cli 0.200.0', restarted: false })
    assert.equal(runtime.info.version, 'codex-cli 0.149.0')
    await session.interrupt().catch(() => undefined)
    await until((seen) => seen.some((event) => event.type === 'turn/completed'))

    // The old owner is retired only when the old process has actually stopped.
    const owner = runtime.resumeOwner(session.id), deaths: object[] = []
    let replacement: object | undefined
    runtime.onResumeOwnerDied(value => {
      deaths.push(value)
      if (value === owner) replacement = runtime.resumeOwner(session.id)
    })
    // Idle: the runtime restarts onto the new build and is ready again.
    const moved = await runtime.checkInstallation()
    assert.ok(deaths.includes(owner))
    assert.notEqual(replacement, owner)
    assert.equal(runtime.resumeOwner(session.id), replacement, "reentrant replacement stays alive")
    assert.deepEqual(moved, { changed: true, from: 'codex-cli 0.149.0', to: 'codex-cli 0.200.0', restarted: true })
    assert.equal(runtime.info.version, 'codex-cli 0.200.0')
    assert.equal(runtime.health().state, 'ready')
    await until((seen) => seen.some((event) => event.type === 'catalog/changed'))
    const options = await runtime.defaultSessionOptions('/tmp/repo')
    assert.ok(options.find((option) => option.id === 'model'), 'the new process answers')
    assert.deepEqual(await runtime.checkInstallation(), { changed: false })
  } finally {
    if (saved === undefined) delete process.env['FAKE_CODEX_VERSION']
    else process.env['FAKE_CODEX_VERSION'] = saved
    await runtime.dispose()
  }
})

test('a conversation that opened with only context blocks is called by the first one (#186)', async (t) => {
  // Listed: Codex's stored preview is the raw first message, blocks and all.
  const opening = `${wrapContext('Handed off from Claude Code', '## Goal\nfinish the migration')}\n${wrapContext('Git', 'On branch main.')}`
  const thread = {
    id: 'thread-9',
    sessionId: 'thread-9',
    forkedFromId: null,
    preview: opening,
    ephemeral: false,
    modelProvider: 'openai',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    status: { type: 'idle' },
    path: '/tmp/rollout.jsonl',
    cwd: '/w',
    cliVersion: '0.149.0',
    source: 'vscode',
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: { sha: 'abc123', branch: 'main', originUrl: 'git@example.com:me/repo.git' },
    name: null,
    turns: [],
  } as unknown as Parameters<typeof mapSummary>[0]
  assert.equal(mapSummary(thread).preview, 'Handed off from Claude Code')
  // Live: the opening kept when the first message is sent had its blocks stripped and nothing left.
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([
    deskContextContent(wrapContext('Handed off from Claude Code', '## Goal\nfinish the migration')),
    deskContextContent(wrapContext('Git', 'On branch main.')),
  ])
  // The session the runtime hands back is Codex's own, whose summary the list is made from.
  assert.equal((session as unknown as { summary(): { preview: string | null } }).summary().preview, 'Handed off from Claude Code')
})

/** A stored Codex thread, as `thread/list` returns one. */
const storedThread = (preview: string): Parameters<typeof mapSummary>[0] =>
  ({
    id: 'thread-10',
    sessionId: 'thread-10',
    forkedFromId: null,
    preview,
    ephemeral: false,
    modelProvider: 'openai',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    status: { type: 'idle' },
    path: '/tmp/rollout.jsonl',
    cwd: '/w',
    cliVersion: '0.149.0',
    source: 'vscode',
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
  }) as unknown as Parameters<typeof mapSummary>[0]

test('a thread whose head was compacted into a summary is not named after the summary', () => {
  // The summary an agent writes of its own history sits in the user's seat; it is not what anyone asked.
  const summary = '<summary>\n## 1. Primary Request and Intent\nThe user asked for a retry on a 502.\n</summary>'
  assert.equal(mapSummary(storedThread(summary)).preview, null)
  assert.equal(mapSummary({ ...storedThread('Retry the checkout call'), name: summary }).title, null, 'nor is a name that is only the summary')
  assert.equal(mapSummary({ ...storedThread('Retry the checkout call'), name: 'Retry the checkout call' }).title, 'Retry the checkout call')
  // What a person said after it still names the thread.
  assert.equal(mapSummary(storedThread(`${summary}\n\nNow add the jitter`)).preview, 'Now add the jitter')
  assert.equal(nameFromMessage(summary), null)
  assert.equal(nameFromMessage(`${summary}\n\nNow add the jitter`), 'Now add the jitter')
})

test('a hand-off to Codex is called by the hand-off, not by the block the adapter puts in front of it (review of #231)', async (t) => {
  /* A real kernel with a context provider that is not a chip, the way the Git
     plugin registers its block: the adapter prepends it to every message. */
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'branch', name: 'branch' },
    plugin: {
      name: 'branch',
      inject: ['context'],
      apply: (ctx: { context: { register(entry: { label: string; resolve: () => Promise<string> }): void } }) =>
        ctx.context.register({ label: 'Git', resolve: async () => 'On branch main.' }),
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 60))
  const runtime = new CodexRuntime({ binaryPath: FAKE, clientName: 'harnessdesk-test', capabilities: kernel, env: testProcessEnv() })
  t.after(() => runtime.dispose())
  await runtime.start()
  const previewOf = (session: unknown): string | null => (session as { summary(): { preview: string | null } }).summary().preview

  const handed = await runtime.createSession({ cwd: '/w' })
  await handed.send([deskContextContent(wrapContext('Handed off from Claude Code — “Migrate webhooks”', '## Goal\nfinish the migration'))])
  assert.equal(previewOf(handed), 'Handed off from Claude Code — “Migrate webhooks”')

  const chipped = await runtime.createSession({ cwd: '/w' })
  await chipped.send([deskContextContent(wrapContext('Uncommitted changes', 'M src/a.ts'))])
  assert.equal(previewOf(chipped), 'Uncommitted changes')

  // Listed: Codex stored the message with the adapter's block in front of the chip.
  const listed = storedThread(`${wrapContext('Git', 'On branch main.')}\n\n${wrapContext('Uncommitted changes', 'M src/a.ts')}`)
  assert.equal(mapSummary(listed, runtimeId('codex'), automaticContext(kernel)).preview, 'Uncommitted changes')
  // The control: the same stored message, read without the kernel, starts with the adapter's block.
  assert.equal(mapSummary(listed).preview, 'Git')
})

test('the listed preview is cut where the live one is, and a stripped name is trimmed (review of #231)', () => {
  assert.equal(mapSummary(storedThread(`Retry the checkout call ${'on a 502 '.repeat(40)}`)).preview?.length, 120)
  assert.equal(stripContext('  Retry the checkout call  '), 'Retry the checkout call')
  assert.equal(stripContext(`${wrapContext('Git', 'On branch main.')}\n  Retry it  `), 'Retry it')
})

/** A context provider that is not a chip, the way the Git plugin registers its block. */
const gitKernel = async (t: { after(fn: () => unknown): void }): Promise<ExtensionKernel> => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load({
    manifest: { id: 'branch', name: 'branch' },
    plugin: {
      name: 'branch',
      inject: ['context'],
      apply: (ctx: { context: { register(entry: { label: string; resolve: () => Promise<string> }): void } }) =>
        ctx.context.register({ label: 'Git', resolve: async () => 'On branch main.' }),
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 60))
  return kernel
}

test('a preview that is the person’s own words reads the same listed as opened', async (t) => {
  // The control for the pair below: nothing here needs a predicate at all.
  const kernel = await gitKernel(t)
  const runtime = new CodexRuntime({ binaryPath: FAKE, clientName: 'harnessdesk-test', capabilities: kernel, env: testProcessEnv() })
  t.after(() => runtime.dispose())
  await runtime.start()
  const listed = (await runtime.listSessions({ pageSize: 10 })).data.find((row) => String(row.id) === 'thread-2')
  assert.equal(listed?.preview, 'Another')
  assert.equal((await runtime.readSession(sessionId('thread-2'))).preview, 'Another')
})

test('a conversation is called the same thing opened as it is in the list (review of #231, round 3)', async (t) => {
  /* The two listing paths handed `mapSummary` the labels this adapter
     prepends; `mapSession` had no parameter to take them, so `readSession`
     and the `session/started` event went on naming a conversation after the
     adapter's own block. Both paths, one thread, one answer. */
  const kernel = await gitKernel(t)
  const runtime = new CodexRuntime({ binaryPath: FAKE, clientName: 'harnessdesk-test', capabilities: kernel, env: testProcessEnv() })
  t.after(() => runtime.dispose())
  await runtime.start()

  // thread-4 opened with the adapter's own Git block ahead of the person's chip.
  const listed = (await runtime.listSessions({ pageSize: 10 })).data.find((row) => String(row.id) === 'thread-4')
  const opened = await runtime.readSession(sessionId('thread-4'))
  assert.equal(listed?.preview, 'Uncommitted changes')
  assert.equal(opened.preview, listed?.preview, 'the conversation that opens is the one the list named')
})

for (const order of ['separate', 'one-chunk']) {
  test(`a marked Agent brief keeps its kind through ${order} opening and completion`, async (t) => {
    const runtime = makeRuntime({ FAKE_CODEX_TURN_START_ORDER: order })
    t.after(() => runtime.dispose())
    await runtime.start()
    const tape = recorder(runtime)
    const session = await runtime.createSession({ cwd: '/w' })
    const options = { recordAs: 'notice' as const, noticeKind: 'agentBrief' as const }
    await session.send([{ type: 'text', text: '## Brief\n\n- Read the task.' }], options)
    await tape.until(events => events.some(event => event.type === 'item/completed' && event.item.type === 'notice'))
    const openings = tape.events.filter(event => (event.type === 'item/started' || event.type === 'item/completed') && event.item.type === 'notice')
    assert.equal(openings.length, 2)
    for (const event of openings) {
      if (event.type === 'item/started' || event.type === 'item/completed') {
        assert.equal((event.item as { kind?: string }).kind, 'agentBrief')
        assert.ok(event.item.type === 'notice' && event.item.text.includes('## Brief\n\n- Read the task.'))
      }
    }
    await tape.until(events => events.some(event => event.type === 'approval/requested'))
    const requested = tape.events.find((event): event is Extract<AgentEvent, { type: 'approval/requested' }> => event.type === 'approval/requested')!
    await session.respondToApproval(requested.approval.id, { type: 'option', optionId: 'opt-0' })
    await tape.until(events => events.some(event => event.type === 'turn/completed'))
    const items = allItems(reduceAll(baseSession(String(session.id)), tape.events))
    // The retained tool declaration is also a notice; select the marked brief.
    const opening = items.find(item => item.type === 'notice' && item.kind === 'agentBrief')
    assert.ok(opening?.type === 'notice')
    assert.equal(opening.kind, 'agentBrief')
    const from = tape.events.length
    await session.send([{ type: 'text', text: 'An ordinary notice after the brief.' }], { recordAs: 'notice' })
    await tape.until(events => events.slice(from).some(event => event.type === 'item/completed' && event.item.type === 'notice'))
    const next = tape.events.slice(from).find((event): event is Extract<AgentEvent, { type: 'item/completed' }> => event.type === 'item/completed' && event.item.type === 'notice')!
    assert.equal((next.item as { kind?: string }).kind, undefined, 'brief classification does not leak into the next notice')
  })
}

test('words steered into an Agent brief are recorded as the person’s own message', async (t) => {
  const runtime = makeRuntime({ FAKE_CODEX_ECHO_STEER: '1' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const tape = recorder(runtime)
  const session = await runtime.createSession({ cwd: '/w' })
  await session.send([{ type: 'text', text: 'Read the task.' }], { recordAs: 'notice', noticeKind: 'agentBrief' })
  await tape.until(events => events.some(event => event.type === 'approval/requested'))

  const content = [{ type: 'text' as const, text: 'Also check the tests.' }]
  await session.steer(content)
  await tape.until(events => events.some(event => event.type === 'item/completed' && event.item.id === 'steered-user'))
  const items = allItems(reduceAll(baseSession(String(session.id)), tape.events))
  assert.ok(items.some(item => item.type === 'notice' && item.kind === 'agentBrief'))
  const addition = items.find(item => item.id === 'steered-user')
  assert.equal(addition?.type, 'userMessage')
  if (addition?.type === 'userMessage') assert.deepEqual(addition.content, [{ ...content[0], deskContext: { prefixLength: 0 } }])
})

test('automatic context carries its record through the native user-message echo', async t => {
  const runtime = makeRuntime({}, { capabilities: await gitKernel(t) })
  t.after(() => runtime.dispose())
  const seen = recorder(runtime)
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/w' })
  await live.send([{ type: 'text', text: 'Explain it' }])
  await seen.until(events => events.some(event => event.type === 'item/started' && event.item.type === 'userMessage'))
  const opening = seen.events.find(event => event.type === 'item/started' && event.item.type === 'userMessage')
  assert.ok(opening?.type === 'item/started' && opening.item.type === 'userMessage')
  assert.deepEqual(splitContextContent(opening.item.content), {
    injections: [{ label: 'Git', text: 'On branch main.' }], text: 'Explain it',
  })
})

test('locally sent wrapper lookalikes carry a record through the native event stream', async t => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  const seen = recorder(runtime)
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/w' })
  const raw = `${wrapContext('Git', 'typed words')}\n\nExplain it`
  await live.send([{ type: 'text', text: raw }])
  await seen.until(events => events.some(event => event.type === 'item/started' && event.item.type === 'userMessage'))
  const opening = seen.events.find(event => event.type === 'item/started' && event.item.type === 'userMessage')
  assert.ok(opening?.type === 'item/started' && opening.item.type === 'userMessage')
  assert.deepEqual(opening.item.content, [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }])
  assert.equal(opening.item.context?.length ?? 0, 0)
})

test('presentation declares the native commit co-author', async (t) => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  assert.deepEqual(runtime.info.presentation.coAuthor, { name: 'Codex', email: 'noreply@openai.com' })
})

test('sourceOf names and stats a synthetic rollout without reading its body', async t => {
  const { mkdtemp, mkdir, writeFile, stat, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const home = await mkdtemp(join(tmpdir(), 'hd-codex-source-'))
  const folder = join(home, 'sessions', '2026', '10', '09')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'rollout-synthetic-source-id.jsonl')
  await writeFile(path, 'not a valid transcript: metadata must not parse it')
  const runtime = makeRuntime({}, { codexHome: home })
  t.after(async () => { await runtime.dispose(); await rm(home, { recursive: true, force: true }) })
  const sourceOf = (runtime as unknown as { sourceOf(id: ReturnType<typeof sessionId>): Promise<unknown> }).sourceOf?.bind(runtime)
  assert.ok(sourceOf, 'the adapter exposes source metadata')
  const facts = await stat(path)
  assert.deepEqual(await sourceOf(sessionId('source-id')), { path, mtimeMs: facts.mtimeMs, size: facts.size })
  await rm(path)
  assert.equal(await sourceOf(sessionId('source-id')), null)
  assert.equal(await sourceOf(sessionId('../escape')), null)
})

test('per-thread reads report archive authority even when a listing omits the thread', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const home = await mkdtemp(join(tmpdir(), 'hd-native-archive-read-'))
  const runtime = makeRuntime({ FAKE_CODEX_ROLLOUT_HOME: home }, { codexHome: home })
  t.after(async () => { await runtime.dispose(); await rm(home, { recursive: true, force: true }) })
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/synthetic/project' })
  assert.equal((await runtime.readSession(live.id)).archived, false)
  await runtime.archiveSession(live.id, true)
  assert.equal((await runtime.readSession(live.id)).archived, true)
})

test('loadout reads the live skills and server catalogues, with unknown sizes and unreported memory', async t => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/home/jane/project' })
  assert.equal(typeof (runtime as unknown as { loadout?: unknown }).loadout, 'function')
  const report = await runtime.loadout(live.id, '/home/jane/project')
  assert.ok(report.skills.reported)
  assert.ok(report.mcp.reported)
  assert.equal(report.skills.reported, true)
  assert.equal(report.skills.items.find((item) => item.name === 'review-checklist')!.origin, 'repo')
  assert.equal(report.skills.items[0]!.tokens, null)
  assert.equal(report.mcp.reported, true)
  assert.equal(report.mcp.items.find((item) => item.name === 'github')!.count, 2)
  assert.deepEqual(report.memory, { reported: false, reason: 'This agent does not report its memory files.' })
  assert.deepEqual(report.agents, { reported: false, reason: 'This agent does not report its agents.' })
})

test('loadout keeps an answered empty list separate from each failed catalogue read', async t => {
  const runtime = makeRuntime({ FAKE_CODEX_LOADOUT_SKILLS: 'empty', FAKE_CODEX_LOADOUT_MCP: 'fail' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/home/jane/project' })
  const report = await runtime.loadout(live.id, '/home/jane/project')
  assert.deepEqual(report.skills, { reported: true, items: [], more: 0 })
  assert.deepEqual(report.mcp, { reported: false, reason: 'Server catalogue unavailable.' })
})

test('loadout does not turn a failed skill read into none or reuse an idle catalogue', async t => {
  const runtime = makeRuntime({ FAKE_CODEX_LOADOUT_SKILLS: 'fail' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/home/jane/project' })
  const report = await runtime.loadout(live.id, '/home/jane/project')
  assert.deepEqual(report.skills, { reported: false, reason: 'Skills catalogue unavailable.' })
  await live.close()
  assert.equal(await runtime.stopForIdle(), true)
  await assert.rejects(runtime.loadout(live.id, '/home/jane/project'), /not ready/)
})

test('loadout reads each live thread native server selection, including defaults and empty selections', async t => {
  const previous = process.env['FAKE_CODEX_VERSION']
  process.env['FAKE_CODEX_VERSION'] = '0.160.0'
  t.after(() => { if (previous === undefined) delete process.env['FAKE_CODEX_VERSION']; else process.env['FAKE_CODEX_VERSION'] = previous })
  const runtime = makeRuntime({ FAKE_CODEX_VERSION: '0.160.0', FAKE_CODEX_LOADOUT_MCP: 'thread', FAKE_CODEX_NATIVE_SERVERS: '["docs","simulator"]' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const defaults = await runtime.createSession({ cwd: '/home/jane/project' })
  const selected = await runtime.createSession({ cwd: '/home/jane/project', runtimeServers: ['docs'] })
  const empty = await runtime.createSession({ cwd: '/home/jane/project', runtimeServers: [] })
  for (const [live, names] of [[selected, ['docs']], [empty, []], [defaults, ['docs', 'simulator']]] as const) {
    const report = await runtime.loadout(live.id, '/home/jane/project')
    assert.ok(report.mcp.reported)
    assert.deepEqual(report.mcp.items.map(item => item.name), names)
  }
})

test('loadout follows MCP pages and counts servers beyond its item cap', async t => {
  const runtime = makeRuntime({ FAKE_CODEX_LOADOUT_MCP: 'pages' })
  t.after(() => runtime.dispose())
  await runtime.start()
  const live = await runtime.createSession({ cwd: '/home/jane/project' })
  const report = await runtime.loadout(live.id, '/home/jane/project')
  assert.ok(report.mcp.reported)
  assert.equal(report.mcp.items.length, 500)
  assert.equal(report.mcp.items[499]!.name, 'server-499')
  assert.equal(report.mcp.more, 2)
})

for (const [mode, reason] of [['page-failure', 'Next server page unavailable.'], ['cursor-loop', 'The agent repeated an MCP server page cursor.']]) {
  test(`loadout does not claim a complete MCP report after ${mode}`, async t => {
    const runtime = makeRuntime({ FAKE_CODEX_LOADOUT_MCP: mode! })
    t.after(() => runtime.dispose())
    await runtime.start()
    const live = await runtime.createSession({ cwd: '/home/jane/project' })
    assert.deepEqual((await runtime.loadout(live.id, '/home/jane/project')).mcp, { reported: false, reason })
  })
}

test('managed account identity uses the active person and workspace without refreshing memberships', async t => {
  const response = { activeSessionId: 'fixture-session', sessions: [{ sessionId: 'fixture-session', isActive: true,
    userId: 'fixture-person', selectedWorkspaceAccountId: 'fixture-workspace', email: null,
    displayName: null, imageUrl: null, lastUsedAt: 1, workspaces: [] }] }
  const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: JSON.stringify(response) })
  t.after(() => runtime.dispose())
  assert.equal(await runtime.accountIdentitySnapshot(), null, 'must not start the idle provider')
  await runtime.start()
  const result = await runtime.accountIdentitySnapshot()
  assert.ok(result)
  assert.match(result.key, /^codex-session-v1:[0-9a-f]{64}$/)
  assert.equal(result.generation, runtime.accountIdentityGeneration())
  assert.ok(!result.key.includes('fixture-person'))
})

test('unsupported managed identity is unknown without failing the account', async t => {
  const runtime = makeRuntime()
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(await runtime.accountIdentitySnapshot(), null)
  assert.ok(await runtime.getAccount())
})

test('ambiguous active-session rows cannot identify a managed account', async t => {
  const session = { sessionId: 'fixture-session', isActive: true, userId: 'fixture-person',
    selectedWorkspaceAccountId: 'fixture-workspace', email: null, displayName: null, imageUrl: null, lastUsedAt: 1, workspaces: [] }
  const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: JSON.stringify({ activeSessionId: session.sessionId,
    sessions: [session, { ...session, isActive: false, userId: 'another-person' }] }) })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(await runtime.accountIdentitySnapshot(), null)
})

test('an account update before the identity reply invalidates its snapshot', async t => {
  const response = { activeSessionId: 'fixture-session', sessions: [{ sessionId: 'fixture-session', isActive: true,
    userId: 'fixture-person', selectedWorkspaceAccountId: 'fixture-workspace', email: null,
    displayName: null, imageUrl: null, lastUsedAt: 1, workspaces: [] }] }
  const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: JSON.stringify(response), FAKE_CODEX_IDENTITY_UPDATE_BEFORE_REPLY: '1' })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(await runtime.accountIdentitySnapshot(), null)
})

test('a non-boolean active flag is not trusted as an active session', async t => {
  const session = { sessionId: 'fixture-session', isActive: 'yes', userId: 'fixture-person',
    selectedWorkspaceAccountId: 'fixture-workspace', email: null, displayName: null, imageUrl: null, lastUsedAt: 1, workspaces: [] }
  const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: JSON.stringify({ activeSessionId: session.sessionId, sessions: [session] }) })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(await runtime.accountIdentitySnapshot(), null)
})

test('an unanswered identity request becomes unknown and leaves the runtime usable', { timeout: 15_000 }, async t => {
  const runtime = makeRuntime({ FAKE_CODEX_IDENTITY_NO_REPLY: '1' })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(await runtime.accountIdentitySnapshot(), null)
  assert.ok(await runtime.getAccount())
})

test('an update makes a fresh identity read and discards the earlier identity', async t => {
  const row = { sessionId: 'session', isActive: true, userId: 'first', selectedWorkspaceAccountId: 'workspace' }
  const answer = (userId: string) => JSON.stringify({ activeSessionId: 'session', sessions: [{ ...row, userId }] })
  const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: answer('first'), FAKE_CODEX_SESSION_IDENTITY_SECOND: answer('second'), FAKE_CODEX_IDENTITY_UPDATE_ONCE: '1' })
  const expected = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: answer('second') })
  t.after(async () => { await runtime.dispose(); await expected.dispose() })
  await runtime.start(); await expected.start()
  const actual = await runtime.accountIdentitySnapshot(), fresh = await expected.accountIdentitySnapshot()
  assert.ok(actual); assert.ok(fresh); assert.equal(actual.key, fresh.key)
  assert.equal(actual.generation, runtime.accountIdentityGeneration())
})

for (const stage of [1, 2] as const) for (const action of ['logout', 'login'] as const) {
  test(`identity read ${stage} cannot cross ${action}`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-identity-action-')), hold = join(dir, 'hold')
    await writeFile(hold, '')
    const answer = JSON.stringify({ activeSessionId: 'session', sessions: [{ sessionId: 'session', isActive: true, userId: 'person', selectedWorkspaceAccountId: 'workspace' }] })
    const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: answer, FAKE_CODEX_IDENTITY_UPDATE_ONCE: '1', FAKE_CODEX_IDENTITY_HOLD: hold, FAKE_CODEX_IDENTITY_HOLD_AT: String(stage) })
    t.after(async () => { await rm(hold, { force: true }); await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
    await runtime.start(); const tape = recorder(runtime), pending = runtime.accountIdentitySnapshot()
    await tape.until(events => noticeMessages(events).some(message => message.includes('IDENTITY_HELD')))
    if (action === 'logout') await runtime.logout(); else await runtime.login('chatgptDeviceCode')
    await rm(hold)
    assert.equal(await pending, null)
  })
}

for (const stage of [1, 2] as const) {
  test(`identity read ${stage} cannot cross another login completion`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-identity-completion-')), hold = join(dir, 'hold')
    await writeFile(hold, '')
    const answer = JSON.stringify({ activeSessionId: 'session', sessions: [{ sessionId: 'session', isActive: true, userId: 'person', selectedWorkspaceAccountId: 'workspace' }] })
    const runtime = makeRuntime({ FAKE_CODEX_SESSION_IDENTITY: answer, FAKE_CODEX_IDENTITY_UPDATE_ONCE: '1', FAKE_CODEX_IDENTITY_HOLD: hold, FAKE_CODEX_IDENTITY_HOLD_AT: String(stage), FAKE_CODEX_IDENTITY_COMPLETE_WHILE_HELD: '1' })
    t.after(async () => { await rm(hold, { force: true }); await runtime.dispose(); await rm(dir, { recursive: true, force: true }) })
    await runtime.start(); const tape = recorder(runtime), pending = runtime.accountIdentitySnapshot()
    await tape.until(events => noticeMessages(events).some(message => message.includes('IDENTITY_HELD')))
    await rm(hold)
    assert.equal(await pending, null)
  })
}

test('a session asked again by a new agent process never gets an approval id it was given before (#2707)', async (t) => {
  // Each fake process opens the same thread and numbers its first request 5001, as a restarted app-server does.
  const asked: Approval[] = []
  for (let round = 0; round < 2; round++) {
    const runtime = makeRuntime()
    t.after(() => runtime.dispose())
    await runtime.start()
    const tape = recorder(runtime)
    const session = await runtime.createSession({ cwd: '/w' })
    await session.send([{ type: 'text', text: 'List the files here.' }])
    await tape.until((events) => events.some((event) => event.type === 'approval/requested'))
    asked.push(tape.events.flatMap((event) => event.type === 'approval/requested' ? [event.approval] : [])[0]!)
    await runtime.dispose()
  }
  assert.equal(asked[0]!.sessionId, asked[1]!.sessionId)
  assert.notEqual(asked[0]!.id, asked[1]!.id)
})
