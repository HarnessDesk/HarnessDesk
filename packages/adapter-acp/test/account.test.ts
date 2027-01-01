import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isSignInRefusal, type AccountStatus, type AgentEvent } from '@harnessdesk/protocol'

import { EventEmitter } from 'node:events'

import { CliAccount } from '../src/account.js'
import { firstSentence } from '../src/runtime.js'
import { AcpRuntime, parseStatus, type AcpAgentConfig } from '../src/index.js'

/**
 * The registry-declared account contract: identity from the agent's own CLI,
 * sign-in as a browser flow whose URL the CLI prints, sign-out as a command.
 * The fake CLI answers in both dialects observed live — `claude auth status`
 * JSON and `cursor-agent status` prose.
 */

const FAKE_AGENT = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
const FAKE_CLI = fileURLToPath(new URL('./fixtures/fake-agent-cli.mjs', import.meta.url))

const make = (env: Record<string, string> = {}): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    account: {
      status: { command: FAKE_CLI, args: ['status'], env },
      login: { command: FAKE_CLI, args: ['login'], env },
      logout: { command: FAKE_CLI, args: ['logout'], env },
    },
  })

test('parseStatus reads both observed dialects, and refuses to invent identity', () => {
  assert.deepEqual(
    parseStatus('{"loggedIn":true,"email":"a@b.c","planType":"max","orgId":"x"}'),
    { kind: 'cli', label: 'a@b.c', email: 'a@b.c', planType: 'max' },
  )
  assert.equal(parseStatus('{"loggedIn":false}'), null)
  assert.deepEqual(parseStatus('✓ Logged in as olivia@example.com\n'), {
    kind: 'cli',
    label: 'olivia@example.com',
    email: 'olivia@example.com',
  })
  assert.equal(parseStatus('Not logged in'), null)
  assert.equal(parseStatus('gibberish'), null)
})

test('the registry account commands become the account surface', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.account, true)
    const status = await runtime.getAccount()
    assert.equal(status.accounts[0]?.email, 'tester@example.com')
    assert.equal(status.accounts[0]?.planType, 'max')
    assert.equal(status.signInMethods[0]?.flow, 'browser')
  } finally {
    await runtime.dispose()
  }
})

test('account status and sign-in use the agent environment and command overrides', async (t) => {
  const previous = process.env.HD_TEST_DESK_SECRET
  process.env.HD_TEST_DESK_SECRET = 'placeholder'
  t.after(() => {
    if (previous === undefined) delete process.env.HD_TEST_DESK_SECRET
    else process.env.HD_TEST_DESK_SECRET = previous
  })
  const command = (answer: string) => ({
    command: process.execPath,
    args: ['-e', `
      if (process.env.HD_TEST_DESK_SECRET !== undefined) throw new Error('desk-only variable reached the helper')
      if (process.env.HD_TEST_PROFILE !== 'account' || process.env.HD_TEST_ALLOWED !== 'kept') {
        throw new Error('the account environment is missing')
      }
      console.log(${JSON.stringify(answer)})
    `],
    env: { HD_TEST_PROFILE: 'account' },
  })
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT],
    baseEnv: () => ({ PATH: process.env.PATH, HD_TEST_ALLOWED: 'kept', HD_TEST_PROFILE: 'base' }),
    account: {
      status: command('{"loggedIn":true,"email":"tester@example.com"}'),
      login: command('https://auth.example.com/flow'),
    },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  await t.test('status finds the account', async () => {
    assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
  })
  await t.test('sign-in returns a browser URL', async () => {
    assert.equal((await runtime.login('cli-browser')).url, 'https://auth.example.com/flow')
  })
})

test('signed out is an empty list, not an error — even when status exits 1', async () => {
  /* Each CLI the way it answers, measured (review, round 15): `claude auth status` prints its record and exits 1,
     and the record is read all the same; `cursor-agent status` prints `Not logged in` and exits 0. */
  for (const style of ['json', 'text']) {
    const runtime = make({ FAKE_CLI_STYLE: style, FAKE_CLI_STATE: 'out' })
    await runtime.start()
    try {
      const status = await runtime.getAccount()
      assert.deepEqual(status.accounts, [], style)
      assert.equal(status.unasked, undefined, 'the agent said so itself')
      assert.equal(status.signInMethods.length, 1, 'sign-in is still offered')
    } finally {
      await runtime.dispose()
    }
  }
})

test('a status command that fails, or says neither, is no proof that nobody is signed in', async () => {
  const says = (out: string, code: number) =>
    new CliAccount({ status: { command: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(out)}); process.exitCode = ${code}`] }, login: { command: 'unused' } }, 'fake-acp' as never, () => {})
  for (const [out, code, unasked] of [
    ['', 1, true], ['could not read the keychain', 1, true], ['{"error":"offline"}', 1, true], ['', 0, true], ['{"error":"offline"}', 0, true],
    // A failure that names somebody is not believed either way.
    ['{"loggedIn":true,"email":"dev@example.com"}', 1, true],
    // Words about the asking are not words about the sign-in.
    ['Could not determine whether you are logged in', 1, true], ["Couldn't confirm that you are signed in", 1, true],
    ['Could not get logged in user details', 1, true], ['Could not get signed in account', 1, true], ['You have not been logged in', 1, undefined],
    ['Not logged in as dev@example.com. Logged in as jane@example.com.', 1, true], ['Not logged in as:\tdev@example.com. Logged in as:\tjane@example.com.', 1, true],
    ['Not signed in to work. Personal: jane@example.com', 1, true], ['Not signed in.\nSigned in\nas Jane Doe', 1, true], ['Not signed in. Last logged in as dev@example.com.', 1, true], ['Could not check if you are logged out', 1, true],
    ['You are not currently logged in.', 1, undefined], ["You aren't signed in", 0, undefined], ['You were logged out', 1, undefined],
    ['{"loggedIn":false}', 1, undefined], ['Not logged in', 0, undefined], ['Not logged in', 1, undefined], ['{"isAuthenticated":false}', 1, undefined],
  ] as const) {
    const status = await says(out, code).status()
    assert.deepEqual([status.accounts, status.unasked], [[], unasked], `${out} ${code}`)
  }
  assert.equal((await says('{"loggedIn":true,"email":"dev@example.com"}', 0).status()).unasked, undefined)
})

test('an account with no status command keeps its browser methods', async () => {
  const account = new CliAccount(
    {
      login: { command: FAKE_CLI, args: ['login'] },
      logout: { command: FAKE_CLI, args: ['logout'] },
    },
    'fake-acp' as never,
    () => {},
  )
  assert.deepEqual((await account.status()).signInMethods, [
    { id: 'cli-browser', label: 'Sign in in your browser', flow: 'browser' },
  ])
  assert.deepEqual((await account.status()).accounts, [])
})

test('the fallback can identify an unnamed CLI sign-in or confirm that it signed out', async () => {
  const query = (status: object) => ({
    command: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', JSON.stringify(status)],
  })
  const primary = { isAuthenticated: true, userInfo: null }
  const named = { kind: 'cli', label: 'dev@example.com', email: 'dev@example.com' }
  for (const [fallback, expected] of [
    [{ isAuthenticated: true, userInfo: { email: 'dev@example.com' } }, [named]],
    [{ loggedIn: true, email: 'dev@example.com' }, [named]],
    [{ isAuthenticated: false, userInfo: { email: 'old@example.com' } }, []],
    [{ isAuthenticated: true, userInfo: { email: '  ' } }, [{ kind: 'cli', label: 'Signed in' }]],
    [{}, [{ kind: 'cli', label: 'Signed in' }]],
  ] as const) {
    const account = new CliAccount({ status: query(primary), statusFallback: query(fallback) }, 'fake-acp' as never, () => {})
    assert.deepEqual(await account.status(), { accounts: expected, signInMethods: [] })
  }
})

test('login returns the URL the CLI printed and completion arrives as an event', async () => {
  const runtime = make()
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    const start = await runtime.login('cli-browser')
    assert.equal(start.type, 'browser')
    assert.equal(start.url, 'https://auth.example.com/flow/abc123')
    const deadline = Date.now() + 5_000
    for (;;) {
      const done = events.find((event) => event.type === 'account/loginCompleted')
      if (done) {
        assert.equal((done as Extract<AgentEvent, { type: 'account/loginCompleted' }>).success, true)
        assert.equal((done as Extract<AgentEvent, { type: 'account/loginCompleted' }>).loginId, start.loginId)
        break
      }
      if (Date.now() > deadline) throw new Error('no completion event')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(events.some((event) => event.type === 'account/changed'))
  } finally {
    await runtime.dispose()
  }
})

test('a failed browser flow completes as a failure, in the CLI’s words', async () => {
  const runtime = make({ FAKE_CLI_LOGIN: 'fail' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await runtime.login('cli-browser')
    const deadline = Date.now() + 5_000
    for (;;) {
      const done = events.find((event) => event.type === 'account/loginCompleted')
      if (done) {
        const completed = done as Extract<AgentEvent, { type: 'account/loginCompleted' }>
        assert.equal(completed.success, false)
        assert.match(completed.error ?? '', /refused/)
        break
      }
      if (Date.now() > deadline) throw new Error('no completion event')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  } finally {
    await runtime.dispose()
  }
})

test('a login command that prints no URL rejects with its own explanation', async () => {
  const runtime = make({ FAKE_CLI_LOGIN: 'silent' })
  await runtime.start()
  try {
    await assert.rejects(runtime.login('cli-browser'), /needs a terminal/)
  } finally {
    await runtime.dispose()
  }
})

test('logout runs the command and announces the change', async () => {
  const runtime = make()
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await runtime.logout()
    assert.ok(events.some((event) => event.type === 'account/changed'))
  } finally {
    await runtime.dispose()
  }
})

test('a no-status account uses the observed identity and clears it after logout', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    account: {
      login: { command: FAKE_CLI, args: ['login'] },
      logout: { command: FAKE_CLI, args: ['logout'] },
    },
    resolveIdentity: () => ({ kind: 'agent', label: 'Google account', anonymous: true }),
  })
  await runtime.start()
  try {
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [{ kind: 'agent', label: 'Google account', anonymous: true }])
    await runtime.logout()
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    assert.equal((await runtime.getAccount()).signInMethods[0]?.flow, 'browser')
  } finally {
    await runtime.dispose()
  }
})

/**
 * The other kind of agent: no status command, no stored key — nothing the
 * desk can ask. Its sign-in is observed from its own answers, and until one
 * has been given the desk claims nothing, which is what keeps "Needs sign-in"
 * off an agent that is in the middle of opening pull requests.
 */
/** The first event that matches, or a failure naming what did arrive. */
const until = async (
  events: readonly AgentEvent[],
  matches: (event: AgentEvent) => boolean,
  timeoutMs = 5000,
): Promise<AgentEvent> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = events.find(matches)
    if (found) return found
    if (Date.now() > deadline) throw new Error(`timed out; saw ${events.map((e) => e.type).join(', ')}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const bare = (env: Record<string, string> = {}): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env,
  })

/* #1759. Before a session the agent has said nothing about its sign-in, so
   the answer is "not checked yet" — with the ways in it declared, which are its
   own offer — and never the empty answer an agent with no account gives: the
   Sign in pane read that as "needs no account here" about Antigravity, which
   declares four methods and refuses every session signed out. */
test('an agent the desk cannot ask is not checked until a session opens, then reads as signed in', async () => {
  const runtime = bare()
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    assert.equal(runtime.info.capabilities.account, false, 'no CLI, no key, nothing seen: no claim')
    assert.deepEqual(await runtime.getAccount(), {
      accounts: [],
      signInMethods: [{ id: 'acp:device', label: 'Sign in on the agent side', flow: 'browser', description: 'Run the agent login.' }],
      unchecked: true,
    })
    await runtime.createSession({ cwd: process.cwd() })
    assert.equal(runtime.info.capabilities.account, true, 'a session opened, so there is something to say')
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    assert.deepEqual(status.signInMethods, [])
    assert.equal(status.unchecked, undefined, 'a session opened: it has been checked')
    assert.ok(events.some((event) => event.type === 'account/changed'), 'the surface was told to look again')
  } finally {
    await runtime.dispose()
  }
})

test('an agent not started yet is not checked either', async () => {
  const runtime = bare()
  try {
    assert.deepEqual(await runtime.getAccount(), { accounts: [], signInMethods: [], unchecked: true })
  } finally {
    await runtime.dispose()
  }
})

test('an agent with a status command that has not started yet is not checked, not accountless', async () => {
  // Its status command runs once it is up; until then nothing has answered,
  // and the pane said "needs no account here" about an idle signed-in agent.
  const runtime = make()
  try {
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.unchecked, true)
  } finally {
    await runtime.dispose()
  }
})

test('an agent that declared no way in and takes no key needs no account, which is its own answer', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_METHODS: '[]' })
  await runtime.start()
  try {
    assert.deepEqual(await runtime.getAccount(), { accounts: [], signInMethods: [] })
  } finally {
    await runtime.dispose()
  }
})

test('an agent whose only way in is a key, with none stored, is signed out rather than unchecked', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    secrets: [{ env: 'HD_FAKE_ONLY_KEY', label: 'Fake key' }],
    resolveSecret: () => undefined,
  })
  await runtime.start()
  try {
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.unchecked, undefined)
    assert.deepEqual(status.signInMethods.map((method) => method.id), ['apiKey:HD_FAKE_ONLY_KEY'])
    await runtime.createSession({ cwd: process.cwd() })
    const opened = await runtime.getAccount()
    assert.deepEqual(opened.accounts, [], 'an open session does not prove a required key exists')
    assert.deepEqual(opened.signInMethods.map(method => method.id), ['apiKey:HD_FAKE_ONLY_KEY'])
  } finally {
    await runtime.dispose()
  }
})

/* #1760. Antigravity declares `gemini-api-key`, which reads its key from the
   server's environment, and `agent-platform`, which needs a project the desk
   cannot supply; pressed as browser flows, both could only be refused. */
const KEYED_METHODS = JSON.stringify([
  { id: 'google', name: 'Log in with Google' },
  { id: 'api-key', name: 'API key' },
  { id: 'platform', name: 'Agent Platform' },
])

const keyed = (key: () => string | undefined, env: Record<string, string> = {}, onRefusal?: () => void, cliLogout = false): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env: { FAKE_ACP_AUTH_METHODS: KEYED_METHODS, FAKE_ACP_AUTH_NEEDS_ENV: JSON.stringify({ 'api-key': 'HD_FAKE_KEY' }), ...env },
    secrets: [{ env: 'HD_FAKE_KEY', label: 'Fake API key', optional: true, acpMethod: 'api-key' }],
    authMethodNotes: { platform: 'Set a project in the agent’s environment, then start it again.' },
    resolveSecret: (name) => (name === 'HD_FAKE_KEY' ? key() : undefined),
    logger: onRefusal ? { warn: (message) => { if (message === 'the agent would not switch to the stored key') onRefusal() } } : undefined,
    ...(cliLogout ? { account: { logout: { command: FAKE_CLI, args: ['logout'] } } } : {}),
  })

for (const held of ['effect', 'reply'] as const) {
  test(`a session opened during startup key authentication waits for the effect: ${held}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-auth-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const gate = join(dir, 'gate'), mode = join(dir, 'mode'), log = join(dir, 'auth.log'), opens = join(dir, 'open-modes')
    writeFileSync(mode, 'out')
    const runtime = keyed(() => 'placeholder-key', {
      FAKE_ACP_AUTH_LOG: log, FAKE_ACP_AUTH_MODE_FILE: mode,
      FAKE_ACP_AUTH_OBSERVE_FILE: opens, FAKE_ACP_AUTH_OBSERVE_CWD: dir,
      ...(held === 'effect' ? { FAKE_ACP_AUTH_GATE: gate } : { FAKE_ACP_AUTH_REPLY_GATE: gate }),
    })
    const waitFor = async (ready: () => boolean, what: string) => {
      const deadline = Date.now() + 5000
      while (!ready()) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    const observed = () => existsSync(opens) ? readFileSync(opens, 'utf8').trim().split('\n').filter(Boolean) : []
    let attempt: Promise<{ session?: Awaited<ReturnType<AcpRuntime['createSession']>>; error?: unknown }> | undefined
    try {
      assert.equal(await runtime.reloadSecrets(), 'deferred', 'the stored key is due at the next start')
      const starting = runtime.start()
      attempt = starting.then(() => runtime.createSession({ cwd: dir })).then(session => ({ session }), error => ({ error }))
      await waitFor(() => existsSync(log), 'the peer to receive authenticate')
      if (held === 'reply') await waitFor(() => readFileSync(mode, 'utf8') === 'api-key', 'the peer to apply the key')
      else assert.equal(readFileSync(mode, 'utf8'), 'out', 'the effect is still held')
      // Let already-scheduled local open work reach the connection, then use a
      // real ordered peer round-trip. The peer records the applied mode at
      // session/new, before it accepts or rejects that request.
      await new Promise<void>(resolve => setImmediate(resolve))
      await runtime.connection.request('test/auth-barrier', {})
      const beforeRelease = observed()
      if (held === 'effect') assert.deepEqual(beforeRelease, [], 'no session may reach the peer before the key effect')
      else assert.ok(beforeRelease.every(value => value === 'api-key'), 'a delayed reply is not a delayed effect')
      writeFileSync(gate, 'release')
      const result = await attempt
      assert.ifError(result.error)
      assert.ok(result.session)
      assert.ok(observed().length > 0 && observed().every(value => value === 'api-key'), 'the actual session opened under the key mode')
    } finally {
      writeFileSync(gate, 'release')
      await attempt
      await runtime.dispose()
    }
  })
}

const waitForStartupAuth = async (ready: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('a missing stored key does not hold an ordinary session open', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-no-key-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log'), mode = join(dir, 'mode')
  writeFileSync(mode, 'google')
  const runtime = keyed(() => undefined, { FAKE_ACP_AUTH_LOG: log, FAKE_ACP_AUTH_MODE_FILE: mode })
  try {
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    await runtime.start()
    const session = await runtime.createSession({ cwd: dir })
    assert.ok(session)
    assert.equal(existsSync(log), false, 'no unrelated authentication request was sent')
    assert.equal(readFileSync(mode, 'utf8'), 'google')
  } finally { await runtime.dispose() }
})

test('a refused startup key switch releases the open without inventing success', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-refusal-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = join(dir, 'gate'), mode = join(dir, 'mode'), log = join(dir, 'auth.log'), opens = join(dir, 'open-modes'), refuse = join(dir, 'refuse')
  writeFileSync(mode, 'google'); writeFileSync(refuse, '')
  const runtime = keyed(() => 'placeholder-key', { FAKE_ACP_AUTH_GATE: gate, FAKE_ACP_AUTH_LOG: log,
    FAKE_ACP_AUTH_MODE_FILE: mode, FAKE_ACP_REFUSE_KEY_FILE: refuse,
    FAKE_ACP_AUTH_OBSERVE_FILE: opens, FAKE_ACP_AUTH_OBSERVE_CWD: dir })
  let attempt: Promise<{ session?: Awaited<ReturnType<AcpRuntime['createSession']>>; error?: unknown }> | undefined
  try {
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    const starting = runtime.start()
    attempt = starting.then(() => runtime.createSession({ cwd: dir })).then(session => ({ session }), error => ({ error }))
    await waitForStartupAuth(() => existsSync(log), 'held authentication')
    await new Promise<void>(resolve => setImmediate(resolve))
    await runtime.connection.request('test/auth-barrier', {})
    assert.equal(existsSync(opens), false, 'session waits for the actual refusal')
    writeFileSync(gate, 'release')
    const result = await attempt
    assert.ifError(result.error); assert.ok(result.session)
    assert.equal(readFileSync(mode, 'utf8'), 'google', 'refusal keeps the peer’s prior mode')
    assert.deepEqual(readFileSync(opens, 'utf8').trim().split('\n'), ['google'])
  } finally { writeFileSync(gate, 'release'); await attempt; await runtime.dispose() }
})

test('a changed key waits while the startup open is fenced and reaches the next process', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-new-key-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = join(dir, 'gate'), log = join(dir, 'auth.log'), matches = join(dir, 'key-matches'), opens = join(dir, 'open-modes')
  let key = 'first-placeholder-key'
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_GATE: gate, FAKE_ACP_AUTH_LOG: log,
    FAKE_ACP_AUTH_MODE_FILE: join(dir, 'mode'), FAKE_ACP_AUTH_KEY_MATCH_FILE: matches,
    FAKE_ACP_AUTH_EXPECTED_KEY: 'replacement-placeholder-key',
    FAKE_ACP_AUTH_OBSERVE_FILE: opens, FAKE_ACP_AUTH_OBSERVE_CWD: dir })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  let attempt: Promise<{ session?: Awaited<ReturnType<AcpRuntime['createSession']>>; error?: unknown }> | undefined
  try {
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    const starting = runtime.start()
    attempt = starting.then(() => runtime.createSession({ cwd: dir })).then(session => ({ session }), error => ({ error }))
    await waitForStartupAuth(() => existsSync(log), 'held authentication')
    await new Promise<void>(resolve => setImmediate(resolve))
    await runtime.connection.request('test/auth-barrier', {})
    assert.equal(existsSync(opens), false)
    key = 'replacement-placeholder-key'
    assert.equal(await runtime.reloadSecrets(), 'busy', 'a pending open is not killed to apply a newer key')
    writeFileSync(gate, 'release')
    const first = await attempt
    assert.ifError(first.error); assert.ok(first.session)
    const beforeRestart = events.length
    assert.equal(await runtime.reloadSecrets(), 'restarted')
    await waitForStartupAuth(() => readFileSync(matches, 'utf8').trim().split('\n').length >= 2, 'the replacement peer to receive authenticate')
    await waitForStartupAuth(() => events.slice(beforeRestart).some(event => event.type === 'account/changed'), 'the replacement authentication to settle')
    assert.deepEqual(readFileSync(matches, 'utf8').trim().split('\n'), ['other', 'match'], 'the next process receives the newer key')
  } finally { writeFileSync(gate, 'release'); await attempt; await runtime.dispose() }
})

test('disposing during a held startup key switch cannot dispatch its waiting session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-dispose-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = join(dir, 'gate'), log = join(dir, 'auth.log'), opens = join(dir, 'open-modes')
  const runtime = keyed(() => 'placeholder-key', { FAKE_ACP_AUTH_GATE: gate, FAKE_ACP_AUTH_LOG: log,
    FAKE_ACP_AUTH_OBSERVE_FILE: opens, FAKE_ACP_AUTH_OBSERVE_CWD: dir })
  let attempt: Promise<{ session?: Awaited<ReturnType<AcpRuntime['createSession']>>; error?: unknown }> | undefined
  try {
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    const starting = runtime.start()
    attempt = starting.then(() => runtime.createSession({ cwd: dir })).then(session => ({ session }), error => ({ error }))
    await waitForStartupAuth(() => existsSync(log), 'held authentication')
    await new Promise<void>(resolve => setImmediate(resolve))
    await runtime.connection.request('test/auth-barrier', {})
    assert.equal(existsSync(opens), false)
    await runtime.dispose()
    const result = await attempt
    assert.ok(result.error, 'the old open is refused on disposal')
    assert.equal(existsSync(opens), false, 'no session was sent after shutdown')
  } finally { writeFileSync(gate, 'release'); await attempt; await runtime.dispose() }
})

test('a retired startup key switch cannot open its session on a replacement process', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-startup-replacement-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const oldCwd = join(dir, 'old'), mode = join(dir, 'mode'), opens = join(dir, 'old-opens')
  mkdirSync(oldCwd)
  const runtime = keyed(() => 'placeholder-key', { FAKE_ACP_AUTH_MODE_FILE: mode,
    FAKE_ACP_AUTH_OBSERVE_FILE: opens, FAKE_ACP_AUTH_OBSERVE_CWD: oldCwd })
  let release!: () => void, applied!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  let first = true
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate' && first) { first = false; applied(); await held }
    return answer
  })
  let attempt: Promise<{ session?: Awaited<ReturnType<AcpRuntime['createSession']>>; error?: unknown }> | undefined
  try {
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    await runtime.start(); await appliedReceipt
    attempt = runtime.createSession({ cwd: oldCwd }).then(session => ({ session }), error => ({ error }))
    await new Promise<void>(resolve => setImmediate(resolve))
    await runtime.connection.request('test/auth-barrier', {})
    assert.equal(existsSync(opens), false)
    const crash = assert.rejects(runtime.connection.request('test/crash', {}))
    await waitForStartupAuth(() => runtime.health().state === 'unavailable', 'the first process to exit')
    await crash
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    await runtime.start()
    const fresh = await runtime.createSession({ cwd: dir })
    assert.ok(fresh, 'the replacement process accepts a new open')
    release()
    const result = await attempt
    assert.ok(result.error, 'the original process cannot authorize an open on its replacement')
    assert.equal(existsSync(opens), false)
  } finally { release(); await attempt; await runtime.dispose() }
})

test('a refused key switch preserves the earlier successful key mode on removal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-key-refused-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const refuse = join(dir, 'refuse')
  let key: string | undefined
  let refused!: () => void
  const refusal = new Promise<void>((resolve) => { refused = resolve })
  const mode = join(dir, 'mode')
  const runtime = keyed(() => key, { FAKE_ACP_REFUSE_KEY_FILE: refuse, FAKE_ACP_AUTH_MODE_FILE: mode }, refused)
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    events.length = 0
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await until(events, (event) => event.type === 'account/changed')
    writeFileSync(refuse, '')
    key = 'replacement-placeholder-key'
    await runtime.reloadSecrets()
    await refusal
    assert.equal(readFileSync(mode, 'utf8'), 'api-key', 'refusal leaves the peer in its previous mode')
    key = undefined
    await runtime.reloadSecrets()
    const status = await runtime.getAccount()
    // The error says itself that the agent refused for want of a sign-in, so the host need not guess from the account.
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), error => isSignInRefusal(error) && /Authentication required/.test(String(error)))
    assert.match(status.refusal ?? '', /key was removed/)
  } finally { await runtime.dispose() }
})

for (const transition of ['browser', 'logout'] as const) {
  test(`removing a key after ${transition} preserves the newer account state`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-key-transition-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const mode = join(dir, 'mode')
    let key: string | undefined
    const runtime = keyed(() => key, { FAKE_ACP_LOGOUT: '1', FAKE_ACP_AUTH_MODE_FILE: mode })
    const events: AgentEvent[] = []
    runtime.subscribe((event) => events.push(event))
    await runtime.start()
    try {
      events.length = 0
      key = 'placeholder-key'
      await runtime.reloadSecrets()
      await until(events, (event) => event.type === 'account/changed')
      if (transition === 'browser') {
        const start = await runtime.login('acp:google')
        const done = await until(events, (event) => event.type === 'account/loginCompleted' && event.loginId === start.loginId)
        assert.equal(done.type === 'account/loginCompleted' && done.success, true)
      } else {
        await runtime.logout()
      }
      key = undefined
      const beforeReload = await runtime.getAccount()
      if (transition === 'browser') {
        assert.deepEqual(beforeReload.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
        assert.equal(beforeReload.refusal, undefined)
      } else assert.equal(beforeReload.refusal, 'Signed out.')
      await runtime.reloadSecrets()
      const status = await runtime.getAccount()
      assert.deepEqual(status.accounts, [])
      assert.equal(status.unchecked, true)
      assert.equal(status.refusal, undefined)
      assert.equal(readFileSync(mode, 'utf8'), transition === 'browser' ? 'google' : 'out')
      if (transition === 'browser') await runtime.createSession({ cwd: process.cwd() })
      else await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    } finally { await runtime.dispose() }
  })
}

for (const transition of ['browser', 'logout'] as const) {
  test(`held key mode reply cannot override a newer ${transition}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-held-mode-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const mode = join(dir, 'mode')
    let key: string | undefined
    const runtime = keyed(() => key, { FAKE_ACP_LOGOUT: '1', FAKE_ACP_AUTH_MODE_FILE: mode })
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    let applied!: () => void
    let release!: () => void
    let returned!: () => void
    const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    const returnedReceipt = new Promise<void>(resolve => { returned = resolve })
    const request = runtime.connection.request.bind(runtime.connection)
    t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
      const answer = await request<T>(method, params, timeout)
      if (method === 'authenticate' && (params as { methodId?: string }).methodId === 'api-key') {
        applied(); await held; returned()
      }
      return answer
    })
    try {
      key = 'placeholder-key'
      await runtime.reloadSecrets()
      await appliedReceipt
      assert.equal(readFileSync(mode, 'utf8'), 'api-key')
      if (transition === 'browser') {
        const login = await runtime.login('acp:google')
        const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
        assert.equal(done.type === 'account/loginCompleted' && done.success, true)
      } else await runtime.logout()
      assert.equal(readFileSync(mode, 'utf8'), transition === 'browser' ? 'google' : 'out')
      const changes = events.filter(event => event.type === 'account/changed').length
      release(); await returnedReceipt
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(events.filter(event => event.type === 'account/changed').length, changes, 'a stale reply emits no account change')
      key = undefined
      const beforeReload = await runtime.getAccount()
      if (transition === 'browser') {
        assert.deepEqual(beforeReload.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
        assert.equal(beforeReload.refusal, undefined)
      } else assert.equal(beforeReload.refusal, 'Signed out.')
      await runtime.reloadSecrets()
      const status = await runtime.getAccount()
      assert.deepEqual(status.accounts, [])
      assert.equal(status.unchecked, true)
      assert.equal(status.refusal, undefined)
      assert.equal(readFileSync(mode, 'utf8'), transition === 'browser' ? 'google' : 'out')
      if (transition === 'browser') await runtime.createSession({ cwd: process.cwd() })
      else await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    } finally { release(); await runtime.dispose() }
  })
}

test('retired control process cannot admit a held key mode reply', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-retired-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode })
  await runtime.start()
  let applied!: () => void
  let release!: () => void
  let returned!: () => void
  const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const returnedReceipt = new Promise<void>(resolve => { returned = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate' && (params as { methodId?: string }).methodId === 'api-key') {
      applied(); await held; returned()
    }
    return answer
  })
  try {
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await appliedReceipt
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    key = undefined
    await runtime.reloadSecrets()
    release(); await returnedReceipt
    await new Promise<void>(resolve => setImmediate(resolve))
    await runtime.reloadSecrets()
    const status = await runtime.getAccount()
    assert.equal(status.refusal, undefined)
    assert.equal(status.unchecked, true)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { release(); await runtime.dispose() }
})

test('crashed control process cannot admit a held key mode reply', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-crashed-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  let crashed!: () => void
  const crashReceipt = new Promise<void>(resolve => { crashed = resolve })
  runtime.onHealthChange(health => { if (health.state === 'unavailable') crashed() })
  let applied!: () => void
  let release!: () => void
  let returned!: () => void
  const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const returnedReceipt = new Promise<void>(resolve => { returned = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate' && (params as { methodId?: string }).methodId === 'api-key') {
      applied(); await held; returned()
    }
    return answer
  })
  try {
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await appliedReceipt
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    const crash = assert.rejects(runtime.connection.request('test/crash', {}))
    await crashReceipt; await crash
    const changes = events.filter(event => event.type === 'account/changed').length
    release(); await returnedReceipt
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(events.filter(event => event.type === 'account/changed').length, changes)
    key = undefined
    await runtime.reloadSecrets()
    await runtime.start()
    const status = await runtime.getAccount()
    assert.equal(status.refusal, undefined)
    assert.equal(status.unchecked, true)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { release(); await runtime.dispose() }
})

for (const cancelled of [false, true]) {
  test(`held alternate mode reply cannot undo logout${cancelled ? ' after cancellation' : ''}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-held-alternate-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const mode = join(dir, 'mode')
    let key: string | undefined
    const runtime = keyed(() => key, { FAKE_ACP_LOGOUT: '1', FAKE_ACP_AUTH_MODE_FILE: mode })
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    let applied!: () => void
    let release!: () => void
    let returned!: () => void
    const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    const returnedReceipt = new Promise<void>(resolve => { returned = resolve })
    try {
      key = 'placeholder-key'
      await runtime.reloadSecrets()
      await until(events, event => event.type === 'account/changed')
      assert.equal(readFileSync(mode, 'utf8'), 'api-key')
      const request = runtime.connection.request.bind(runtime.connection)
      t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
        const answer = await request<T>(method, params, timeout)
        if (method === 'authenticate' && (params as { methodId?: string }).methodId === 'google') {
          applied(); await held; returned()
        }
        return answer
      })
      const login = await runtime.login('acp:google')
      await appliedReceipt
      assert.equal(readFileSync(mode, 'utf8'), 'google')
      if (cancelled) await runtime.cancelLogin(login.loginId)
      await runtime.logout()
      assert.equal(readFileSync(mode, 'utf8'), 'out')
      release(); await returnedReceipt
      await new Promise<void>(resolve => setImmediate(resolve))
      if (!cancelled) {
        const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
        assert.equal(done.type === 'account/loginCompleted' && done.success, true)
      }
      key = undefined
      assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
      await runtime.reloadSecrets()
      const status = await runtime.getAccount()
      assert.equal(status.unchecked, true)
      assert.equal(status.refusal, undefined)
      await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    } finally { release(); await runtime.dispose() }
  })
}

test('held key mode survives a failed logout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-mode-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  t.mock.method(CliAccount.prototype, 'logout', async () => { throw new Error('sign-out failed') })
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  let applied!: () => void
  let release!: () => void
  const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate' && (params as { methodId?: string }).methodId === 'api-key') { applied(); await held }
    return answer
  })
  try {
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await appliedReceipt
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    await assert.rejects(runtime.logout(), /sign-out failed/)
    release()
    await until(events, event => event.type === 'account/changed')
    key = undefined
    await runtime.reloadSecrets()
    assert.match((await runtime.getAccount()).refusal ?? '', /key was removed/)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { release(); await runtime.dispose() }
})

for (const succeeds of [false, true]) {
  test(`key removal mode during ${succeeds ? 'successful' : 'failed'} logout follows its world`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-removal-world-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const mode = join(dir, 'mode')
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    t.mock.method(CliAccount.prototype, 'logout', async () => {
      await held
      if (!succeeds) throw new Error('sign-out failed')
      writeFileSync(mode, 'out')
    })
    let key: string | undefined
    const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    try {
      key = 'placeholder-key'
      await runtime.reloadSecrets()
      await until(events, event => event.type === 'account/changed')
      const logout = runtime.logout()
      const result = succeeds ? logout : assert.rejects(logout, /sign-out failed/)
      key = undefined
      await runtime.reloadSecrets()
      assert.equal((await runtime.getAccount()).refusal, undefined, 'removal waits for logout settlement')
      release(); await result
      const status = await runtime.getAccount()
      if (succeeds) { assert.equal(status.refusal, undefined); assert.equal(status.unchecked, true) }
      else assert.match(status.refusal ?? '', /key was removed/)
      assert.equal(readFileSync(mode, 'utf8'), succeeds ? 'out' : 'api-key')
      await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    } finally { release(); await runtime.dispose() }
  })
}

test('retired deferred ACP login does not erase an earlier host refusal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-observation-owner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await until(events, event => event.type === 'account/changed')
    const logout = assert.rejects(runtime.logout(), /sign-out failed/)
    key = undefined
    await runtime.reloadSecrets()
    const login = await runtime.login('acp:google')
    const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.equal(readFileSync(mode, 'utf8'), 'google')
    assert.equal(await runtime.stopForIdle(), true)
    release(); await logout
    assert.match((await runtime.getAccount()).refusal ?? '', /key was removed/)
  } finally { release(); await runtime.dispose() }
})

test('retired deferred key mode does not erase an earlier host mode removal', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-deferred-owner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await until(events, event => event.type === 'account/changed')
    const logout = assert.rejects(runtime.logout(), /sign-out failed/)
    key = undefined
    await runtime.reloadSecrets()
    events.length = 0
    key = 'replacement-placeholder-key'
    await runtime.reloadSecrets()
    await until(events, event => event.type === 'account/changed')
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    assert.equal(await runtime.stopForIdle(), true)
    release(); await logout
    key = undefined
    await runtime.reloadSecrets()
    await runtime.start()
    const status = await runtime.getAccount()
    assert.equal(status.refusal, undefined)
    assert.equal(status.unchecked, true)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { release(); await runtime.dispose() }
})

test('retired deferred key mode is discarded when failed logout rejoins its world', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-deferred-retired-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  const refuse = join(dir, 'refuse')
  let releaseLogout!: () => void
  const logoutHeld = new Promise<void>(resolve => { releaseLogout = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await logoutHeld; throw new Error('sign-out failed') })
  let refused!: () => void
  const refusal = new Promise<void>(resolve => { refused = resolve })
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode, FAKE_ACP_REFUSE_KEY_FILE: refuse }, refused, true)
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    const out = assert.rejects(runtime.logout(), /sign-out failed/)
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await until(events, event => event.type === 'account/changed')
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    writeFileSync(refuse, '')
    await runtime.reloadSecrets()
    await refusal
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    releaseLogout(); await out
    key = undefined
    await runtime.reloadSecrets()
    const status = await runtime.getAccount()
    assert.equal(status.refusal, undefined)
    assert.equal(status.unchecked, true)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { releaseLogout(); await runtime.dispose() }
})

test('retired ACP logout reply cannot retire replacement process mode', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-retired-logout-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mode = join(dir, 'mode')
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_LOGOUT: '1', FAKE_ACP_AUTH_MODE_FILE: mode })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  let applied!: () => void
  let release!: () => void
  const appliedReceipt = new Promise<void>(resolve => { applied = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'logout') { applied(); await held }
    return answer
  })
  try {
    const login = await runtime.login('acp:google')
    await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(readFileSync(mode, 'utf8'), 'google')
    const logout = runtime.logout()
    const rejected = assert.rejects(logout, /retired/)
    await appliedReceipt
    assert.equal(readFileSync(mode, 'utf8'), 'out')
    events.length = 0
    key = 'placeholder-key'
    await runtime.reloadSecrets()
    await until(events, event => event.type === 'account/changed')
    assert.equal(readFileSync(mode, 'utf8'), 'api-key')
    release(); await rejected
    key = undefined
    await runtime.reloadSecrets()
    assert.match((await runtime.getAccount()).refusal ?? '', /key was removed/)
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally { release(); await runtime.dispose() }
})

for (const overlap of [true, false]) {
  test(`alternate sign-in ${overlap ? 'inside overlapping' : 'inside independent'} logout worlds follows their settlement`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'hd-acp-login-world-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const mode = join(dir, 'mode')
    const releases: Array<() => void> = []
    let calls = 0
    t.mock.method(CliAccount.prototype, 'logout', async () => {
      const call = ++calls
      await new Promise<void>(resolve => { releases.push(resolve) })
      if (call === 2) throw new Error('sign-out failed')
      writeFileSync(mode, 'out')
    })
    const runtime = keyed(() => undefined, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    try {
      const older = runtime.logout()
      if (!overlap) { releases[0]!(); await older; assert.equal(readFileSync(mode, 'utf8'), 'out') }
      const newer = assert.rejects(runtime.logout(), /sign-out failed/)
      const login = await runtime.login('acp:google')
      const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
      assert.equal(done.type === 'account/loginCompleted' && done.success, true)
      assert.equal(readFileSync(mode, 'utf8'), 'google', 'the peer applied sign-in before its response')
      if (overlap) { releases[0]!(); await older; assert.equal(readFileSync(mode, 'utf8'), 'out') }
      releases[1]!(); await newer
      const status = await runtime.getAccount()
      if (overlap) {
        assert.equal(readFileSync(mode, 'utf8'), 'out')
        // The later world survives rollback, although the fake peer applied
        // the older logout afterwards. ACP cannot report that ordering.
        assert.deepEqual(status.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
        assert.equal(status.refusal, undefined)
        await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
      } else {
        assert.equal(readFileSync(mode, 'utf8'), 'google')
        assert.deepEqual(status.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
        assert.equal(status.refusal, undefined)
        await runtime.createSession({ cwd: process.cwd() })
      }
    } finally { for (const release of releases) release(); await runtime.dispose() }
  })
}

for (const order of ['older first', 'newer first'] as const) {
  for (const outcome of ['both fail', 'older succeeds', 'newer succeeds', 'both succeed'] as const) {
    test(`mode in nested logout worlds: ${outcome}, ${order}`, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'hd-acp-mode-world-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const mode = join(dir, 'mode')
      const releases: Array<() => void> = []
      let calls = 0
      t.mock.method(CliAccount.prototype, 'logout', async () => {
        const call = ++calls
        await new Promise<void>(resolve => { releases.push(resolve) })
        const succeeds = outcome === 'both succeed' || (call === 1 && outcome === 'older succeeds') || (call === 2 && outcome === 'newer succeeds')
        if (!succeeds) throw new Error('sign-out failed')
        writeFileSync(mode, 'out')
      })
      let key: string | undefined
      const runtime = keyed(() => key, { FAKE_ACP_AUTH_MODE_FILE: mode }, undefined, true)
      const events: AgentEvent[] = []
      runtime.subscribe(event => events.push(event))
      await runtime.start()
      try {
        const first = runtime.logout()
        const second = runtime.logout()
        const firstResult = outcome === 'older succeeds' || outcome === 'both succeed' ? first : assert.rejects(first, /sign-out failed/)
        const secondResult = outcome === 'newer succeeds' || outcome === 'both succeed' ? second : assert.rejects(second, /sign-out failed/)
        key = 'placeholder-key'
        await runtime.reloadSecrets()
        await until(events, event => event.type === 'account/changed')
        assert.equal(readFileSync(mode, 'utf8'), 'api-key')
        if (outcome === 'both fail') await runtime.createSession({ cwd: process.cwd() })
        const firstIndex = order === 'older first' ? 0 : 1
        releases[firstIndex]!()
        await (firstIndex === 0 ? firstResult : secondResult)
        releases[1 - firstIndex]!()
        await (firstIndex === 0 ? secondResult : firstResult)
        assert.equal(readFileSync(mode, 'utf8'), outcome === 'both fail' ? 'api-key' : 'out')
        key = undefined
        await runtime.reloadSecrets()
        const status = await runtime.getAccount()
        const retained = outcome === 'both fail' || (outcome === 'older succeeds' && order === 'older first')
        if (retained) assert.match(status.refusal ?? '', /key was removed/)
        else { assert.equal(status.refusal, undefined); assert.equal(status.unchecked, true) }
        await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
      } finally { for (const release of releases) release(); await runtime.dispose() }
    })
  }
}

test('a method a key stands for is the key field, and one that needs setup is a step, not a button', async () => {
  const runtime = keyed(() => undefined, { FAKE_ACP_AUTH_REQUIRED: '1' })
  await runtime.start()
  try {
    const before = await runtime.getAccount()
    assert.equal(before.unchecked, true, 'an optional key missing is not a verdict')
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const status = await runtime.getAccount()
    assert.deepEqual(
      status.signInMethods.map((method) => [method.id, method.flow]),
      [['apiKey:HD_FAKE_KEY', 'apiKey'], ['acp:google', 'browser'], ['acp:platform', 'external']],
    )
    assert.equal(
      status.signInMethods.find((method) => method.id === 'acp:platform')?.description,
      'Set a project in the agent’s environment, then start it again.',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a fresh host restores the saved key method before opening the first session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-key-start-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log')
  for (let i = 0; i < 2; i++) {
    const runtime = keyed(() => 'fixture', { FAKE_ACP_AUTH_LOG: log })
    try {
      await runtime.start()
      await runtime.createSession({ cwd: dir })
      assert.equal((await runtime.getAccount()).accounts.some(a => a.kind === 'apiKey'), true)
    } finally { await runtime.dispose() }
  }
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['api-key', 'api-key'])
})

test('a key stored for an agent that must be told to use it is used after the restart that hands it over', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-keyauth-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log')
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_LOG: log })
  await runtime.start()
  try {
    assert.equal(existsSync(log), false, 'no key, so nothing to switch to')
    key = 'placeholder-key'
    assert.equal(await runtime.reloadSecrets(), 'restarted')
    const deadline = Date.now() + 5000
    while (!(existsSync(log) && readFileSync(log, 'utf8').includes('api-key')) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['api-key'], 'told once, after the key reached it')
  } finally {
    await runtime.dispose()
  }
})

test('a key taken away from an agent told to use it leaves it needing a sign-in, not unchecked', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-keyoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log')
  let key: string | undefined
  const runtime = keyed(() => key, { FAKE_ACP_AUTH_LOG: log })
  await runtime.start()
  try {
    key = 'placeholder-key'
    assert.equal(await runtime.reloadSecrets(), 'restarted')
    const told = Date.now() + 5000
    while (!existsSync(log) && Date.now() < told) await new Promise((resolve) => setTimeout(resolve, 20))
    // The reply that says it switched is read just after the line is written.
    await new Promise((resolve) => setTimeout(resolve, 50))
    key = undefined
    assert.equal(await runtime.reloadSecrets(), 'restarted')
    const deadline = Date.now() + 5000
    let status = await runtime.getAccount()
    while (status.refusal === undefined && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      status = await runtime.getAccount()
    }
    assert.equal(status.unchecked, undefined, 'it was pointed at that key, so it is not waiting to be asked')
    assert.match(status.refusal ?? '', /key was removed/)
    assert.deepEqual(
      status.signInMethods.map((method) => method.id),
      ['apiKey:HD_FAKE_KEY', 'acp:google', 'acp:platform'],
      'every way back in, and the desk presses none of them itself',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a key stored while the agent was starting is not asked for until a process has it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-keyrace-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log')
  // The spawn reads the store first and finds nothing; the key lands just
  // after, while the handshake is still under way.
  let reads = 0
  const runtime = keyed(() => (reads++ === 0 ? undefined : 'placeholder-key'), { FAKE_ACP_AUTH_LOG: log })
  const starting = runtime.start()
  assert.equal(await runtime.reloadSecrets(), 'deferred')
  await starting
  try {
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(existsSync(log), false, 'the running process never had the key')
    assert.equal(await runtime.reloadSecrets(), 'restarted')
    await waitForStartupAuth(() => existsSync(log) && readFileSync(log, 'utf8').trim() !== '', 'the authentication record')
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['api-key'], 'told once the key reached a process')
  } finally {
    await runtime.dispose()
  }
})

test('a key stored before a starting agent captures its environment is deferred without another restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-key-before-spawn-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'auth.log')
  let key: string | undefined
  let entered!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT],
    env: { FAKE_ACP_AUTH_METHODS: KEYED_METHODS, FAKE_ACP_AUTH_NEEDS_ENV: JSON.stringify({ 'api-key': 'HD_FAKE_KEY' }), FAKE_ACP_AUTH_LOG: log },
    secrets: [{ env: 'HD_FAKE_KEY', label: 'Fake API key', optional: true, acpMethod: 'api-key' }],
    resolveSecret: () => key,
    resolveLaunch: async () => { entered(); await gate; return null },
  })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  const starting = runtime.start()
  try {
    await waiting
    assert.equal(runtime.health().state, 'starting')
    assert.deepEqual(runtime.resourceProcessIds(), [])
    key = 'placeholder-key'
    assert.equal(await runtime.reloadSecrets(), 'deferred')
    release()
    await starting
    await until(events, event => event.type === 'account/changed')
    assert.equal(readFileSync(log, 'utf8').trim(), 'api-key', 'the first child accepted the key it captured')
    assert.equal(runtime.resourceProcessIds().length, 1, 'the pending start captured the key without an extra restart')
  } finally {
    release()
    await starting.catch(() => {})
    await runtime.dispose()
  }
})

test('an agent that refuses a session for want of a sign-in says so, in its declared methods', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_REQUIRED: '1' })
  await runtime.start()
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    assert.equal(runtime.info.capabilities.account, true)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.signInMethods.length, 1)
    assert.equal(status.signInMethods[0]?.id, 'acp:device')
    assert.equal(status.signInMethods[0]?.label, 'Sign in on the agent side')
    assert.equal(status.signInMethods[0]?.flow, 'browser', 'the agent asked to be called, so the desk offers a button')
    /* The method keeps its own words, and the refusal is said once, for the
       account: appended to every method it printed the same sentence under
       each of them. The whole line, because it used to show the agent's
       `error.data` as a brace: `Authentication required: {"message":"No
       authentication method selected.` — cut mid-record, since the sentence
       it is trimmed to ended inside the JSON. The fake refuses in
       Antigravity's own shape, `data.message` (#749). */
    assert.equal(status.signInMethods[0]?.description, 'Run the agent login.')
    assert.equal(status.refusal, 'Authentication required: No authentication method selected.')
  } finally {
    await runtime.dispose()
  }
})

test('a sign-in that lapses turns an observed agent back into one that needs signing in', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_REQUIRED_AFTER: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [], 'the observation followed the agent’s latest answer')
    assert.equal(status.signInMethods[0]?.id, 'acp:device')
    assert.equal(events.filter((event) => event.type === 'account/changed').length, 2, 'each change was announced once')
  } finally {
    await runtime.dispose()
  }
})

test('a -32000 that is not about signing in is not read as a sign-in refusal', async () => {
  const runtime = bare({ FAKE_ACP_SERVER_ERROR: '1' })
  await runtime.start()
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Internal server error/)
    assert.equal(runtime.info.capabilities.account, false, 'a server error says nothing about the sign-in')
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.unchecked, true, 'so the agent is still not checked')
    assert.equal(status.refusal, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a prompt-time auth refusal moves an observed agent to sign-in required', async () => {
  const runtime = bare({
    FAKE_ACP_AUTH_METHODS: JSON.stringify([
      { id: 'devin-browser', name: 'Log in with browser', description: 'Sign in via your browser' },
    ]),
    FAKE_ACP_PROMPT_AUTH_REQUIRED: '1',
  })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    const session = await runtime.createSession({ cwd: process.cwd() })
    // Control: session/new succeeds, agent is observed as signed in
    const initial = await runtime.getAccount()
    assert.deepEqual(initial.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    assert.deepEqual(initial.signInMethods, [])

    const turnFinished = new Promise<void>((resolve) => {
      runtime.subscribe((event) => {
        if (event.type === 'turn/completed') resolve()
      })
    })
    await session.send([{ type: 'text', text: 'hello' }])
    await turnFinished

    // The failed turn says what kind of failure it was, on the turn the
    // transcript keeps and on the event the store refreshes the runtime on.
    const failed = events.find((event) => event.type === 'turn/completed')
    assert.equal(failed?.type === 'turn/completed' ? failed.turn.error?.code : null, 'auth')
    // In the desk's words: the agent's own refusal can hold a status, an address or a command to run.
    assert.equal(failed?.type === 'turn/completed' ? failed.turn.error?.message : null, `${runtime.info.presentation.name} is signed out.`)
    const error = events.find((event) => event.type === 'error')
    assert.equal(error?.type === 'error' ? error.error.code : null, 'auth')

    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [], 'accounts must be empty when sign-in is required')
    assert.equal(status.signInMethods.length, 1)
    assert.equal(status.signInMethods[0]?.id, 'acp:devin-browser')
    assert.equal(status.signInMethods[0]?.label, 'Log in with browser')
    assert.equal(status.signInMethods[0]?.flow, 'browser')
    assert.match(status.refusal ?? '', /Please log in to use Devin/)
    assert.ok(
      events.some((event) => event.type === 'account/changed'),
      'account/changed event was announced on prompt-time auth refusal',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a prompt-time non-auth error leaves an observed agent signed in (control)', async () => {
  const runtime = bare({
    FAKE_ACP_AUTH_METHODS: JSON.stringify([
      { id: 'devin-browser', name: 'Log in with browser', description: 'Sign in via your browser' },
    ]),
    FAKE_ACP_PROMPT_ERROR: '1',
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: process.cwd() })
    const initial = await runtime.getAccount()
    assert.deepEqual(initial.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])

    const turnFinished = new Promise<string | undefined>((resolve) => {
      runtime.subscribe((event) => {
        if (event.type === 'turn/completed') resolve(event.turn.error?.code)
      })
    })
    await session.send([{ type: 'text', text: 'hello' }])
    // A bare internal error names no remedy, so none is claimed for it.
    assert.equal(await turnFinished, 'unknown')

    // Non-auth error must NOT move #signIn to required
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    assert.deepEqual(status.signInMethods, [])
  } finally {
    await runtime.dispose()
  }
})

/**
 * Sign-in over ACP itself — #749.
 *
 * `authenticate` takes one of the ids from `initialize`'s `authMethods` and
 * answers nothing; the agent does whatever signing in means for it, and for
 * Antigravity's server that is opening Google in the browser from inside the
 * call. So the desk starts the flow, hands back no URL, and waits for the
 * reply. Before this, an agent's declared methods were `external` — a
 * sentence and nothing to press — which for an agent whose CLI is a
 * different program left no way in at all.
 */
test('a declared ACP method is a sign-in the desk can drive, and hands back no URL to open', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_REQUIRED: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const offered = (await runtime.getAccount()).signInMethods[0]
    assert.equal(offered?.flow, 'browser', 'the agent asked to be called; that is a button')
    assert.equal(offered?.id, 'acp:device')

    const started = await runtime.login(offered!.id)
    assert.equal(started.type, 'browser')
    assert.equal(started.type === 'browser' ? started.url : 'x', undefined, 'the agent opened the browser, not the desk')

    const completed = (await until(events, (e) => e.type === 'account/loginCompleted')) as Extract<
      AgentEvent,
      { type: 'account/loginCompleted' }
    >
    assert.equal(completed.success, true)
    assert.equal(completed.loginId, started.loginId)
    assert.ok(events.some((event) => event.type === 'account/changed'))

    // It took: the agent opens sessions again, and the desk says signed in.
    assert.deepEqual((await runtime.getAccount()).accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    await runtime.createSession({ cwd: process.cwd() })
  } finally {
    await runtime.dispose()
  }
})

test('a sign-in the agent refuses completes as a failure, in the agent’s own words', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_REQUIRED: '1', FAKE_ACP_AUTH_FAILS: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const started = await runtime.login('acp:device')
    const completed = (await until(events, (e) => e.type === 'account/loginCompleted')) as Extract<
      AgentEvent,
      { type: 'account/loginCompleted' }
    >
    assert.equal(completed.success, false)
    assert.equal(completed.loginId, started.loginId)
    // One sentence, not the agent's whole paragraph.
    assert.equal(completed.error, 'the browser flow was refused.')
    assert.deepEqual((await runtime.getAccount()).accounts, [], 'still signed out')
  } finally {
    await runtime.dispose()
  }
})

test('a cancelled ACP sign-in ends at once, and the agent signing in anyway still tells the desk to look', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_REQUIRED: '1', FAKE_ACP_AUTH_MS: '400' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const started = await runtime.login('acp:device')
    await runtime.cancelLogin(started.loginId)
    const completed = (await until(events, (e) => e.type === 'account/loginCompleted')) as Extract<
      AgentEvent,
      { type: 'account/loginCompleted' }
    >
    assert.equal(completed.success, false)
    assert.equal(completed.error, 'Sign-in was cancelled.')

    /* The request was already sent and cannot be recalled, so the agent goes
       on and signs in. That is one ending for the flow — the cancel — and a
       changed account the desk must still hear about.
       Counted, not matched: the refusal above already emitted one, and
       waiting for "an account/changed" found that one and returned before
       the agent had finished. */
    const changedByNow = events.filter((e) => e.type === 'account/changed').length
    await until(events, () => events.filter((e) => e.type === 'account/changed').length > changedByNow)
    assert.equal(
      events.filter((e) => e.type === 'account/loginCompleted').length,
      1,
      'the flow ended once, however the agent finished',
    )
    const after = await runtime.getAccount()
    assert.deepEqual(after.accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    assert.equal(after.refusal, undefined, 'a refusal is not kept past the sign-in that answered it')
  } finally {
    await runtime.dispose()
  }
})

test('a refusal keeps its sentence and drops only a record the agent appended', () => {
  // Qwen Code's own shape: a sentence, then its `error.data` as JSON.
  assert.equal(
    firstSentence('Authentication required: Use Qwen Code CLI to authenticate first.: {"authMethods":[{"id":"openai"}]}'),
    'Authentication required: Use Qwen Code CLI to authenticate first.',
  )
  assert.equal(firstSentence('Sign-in failed: [{"code":1}]'), 'Sign-in failed')
  // A reason written in brackets is the clue, not a record.
  assert.equal(firstSentence('Sign-in failed: [Errno 13] Permission denied'), 'Sign-in failed: [Errno 13] Permission denied')
  assert.equal(firstSentence('Sign-in failed: [auth] token expired'), 'Sign-in failed: [auth] token expired')
})

test('an agent that declared no methods is still refused a sign-in in words', async () => {
  const runtime = bare({ FAKE_ACP_AUTH_METHODS: '[]' })
  await runtime.start()
  try {
    await assert.rejects(runtime.login('cli-browser'), /declares no sign-in command/)
  } finally {
    await runtime.dispose()
  }
})

/**
 * Sign-out over ACP itself — #749.
 *
 * Google Antigravity's ACP server is the case this exists for: its
 * credentials are its own, the `agy` CLI beside it is a different program,
 * and `agy --print /logout` is refused by print mode because clearing
 * credentials outlives the run. The server does declare ACP's `logout` in
 * `agentCapabilities.auth`, so that is what the desk drives. The fixture
 * declares and serves it the same way, and refuses to open anything after.
 */
test('an agent that declares ACP logout is signed out over the protocol, with no CLI to ask', async () => {
  const runtime = bare({ FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])

    await runtime.logout()
    assert.ok(events.some((event) => event.type === 'account/changed'), 'the surface was told to look again')
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [], 'signed out, and the desk says so')
    assert.equal(status.signInMethods[0]?.id, 'acp:device', 'the way back in is the agent’s own declared method')
    assert.equal(status.signInMethods[0]?.flow, 'browser', 'and it is one the desk can drive — signing out is not a dead end')
    // And it took: the agent itself now refuses to open anything.
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
  } finally {
    await runtime.dispose()
  }
})

test('an agent that declares no sign-out at all is refused in words, not asked anyway', async () => {
  const runtime = bare()
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await assert.rejects(runtime.logout(), /declares no sign-out command/)
    assert.deepEqual(
      (await runtime.getAccount()).accounts,
      [{ kind: 'agent', label: 'Signed in', anonymous: true }],
      'a refusal to try changes nothing about the account',
    )
  } finally {
    await runtime.dispose()
  }
})

test('a sign-out the agent refuses leaves the account standing, in the agent’s words', async () => {
  const runtime = bare({ FAKE_ACP_LOGOUT_FAILS: '1' })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await assert.rejects(runtime.logout(), /keychain refused/)
    assert.deepEqual(
      (await runtime.getAccount()).accounts,
      [{ kind: 'agent', label: 'Signed in', anonymous: true }],
      'the credentials are still there, so the surface must not say otherwise',
    )
  } finally {
    await runtime.dispose()
  }
})

/**
 * A row that names a sign-out command keeps it: the registry's instruction is
 * explicit, works with the agent stopped, and is what Claude Code and Cursor
 * are driven by. ACP's own is the fallback for an agent whose CLI cannot be
 * asked, never a replacement.
 */
/**
 * The other half of ACP's rule, and the defect review caught in this PR.
 *
 * "If `agentCapabilities.auth.logout` is omitted or `null`, the Agent does
 * not support `logout`" — and the client **MUST NOT** call it in either
 * case. The capability read was `!== undefined`, which let the null form
 * through: the desk sent the forbidden request and surfaced the agent's
 * "Method not found" as if the agent had failed, when it was the desk that
 * broke the rule. The fake refuses `logout` in this mode for exactly that
 * reason — a client that obeys never reaches the refusal.
 */
test('a logout capability of null is no capability, and the request is never sent', async () => {
  const runtime = bare({ FAKE_ACP_LOGOUT_NULL: '1' })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await assert.rejects(
      runtime.logout(),
      /declares no sign-out command/,
      'refused here, rather than by the agent after the desk broke the rule',
    )
    assert.deepEqual(
      (await runtime.getAccount()).accounts,
      [{ kind: 'agent', label: 'Signed in', anonymous: true }],
      'nothing was attempted, so nothing about the account changed',
    )
    // And the session the agent had open is still open, since it never signed out.
    await runtime.createSession({ cwd: process.cwd() })
  } finally {
    await runtime.dispose()
  }
})

test('a declared logout command outranks the agent’s ACP logout', async () => {
  const calls = mkdtempSync(join(tmpdir(), 'hd-logout-'))
  const marker = join(calls, 'logged-out')
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env: { FAKE_ACP_LOGOUT: '1' },
    account: { logout: { command: FAKE_CLI, args: ['logout'], env: { FAKE_CLI_TOUCH: marker } } },
  })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await runtime.logout()
    assert.equal(existsSync(marker), true, 'the CLI ran')
    // The agent was never asked, so it still opens sessions.
    await runtime.createSession({ cwd: process.cwd() })
  } finally {
    await runtime.dispose()
    rmSync(calls, { recursive: true, force: true })
  }
})

/**
 * Who, not only whether. An agent with no status command may still write
 * down who it signed in as, and the host hands the adapter a reader for
 * that record; the observation still decides whether anything is shown.
 */
const recorded = (resolveIdentity: AcpAgentConfig['resolveIdentity'], env: Record<string, string> = {}): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env,
    ...(resolveIdentity ? { resolveIdentity } : {}),
  })

const DEV = { kind: 'agent', label: 'dev@example.com', email: 'dev@example.com' }

test('once a session opens, the agent’s own record names the account', async () => {
  const runtime = recorded(() => DEV)
  await runtime.start()
  try {
    const before = await runtime.getAccount()
    assert.deepEqual(before.accounts, [], 'a record on disk is what the agent will try, not proof that it works')
    assert.equal(before.unchecked, true, 'and until a session opens, nobody has checked')
    assert.equal(runtime.info.capabilities.account, false)
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally {
    await runtime.dispose()
  }
})

test('a record that names nobody, or cannot be read, leaves “Signed in” standing', async () => {
  const unreadable = (): never => {
    throw new Error('unreadable')
  }
  for (const resolveIdentity of [() => null, unreadable]) {
    const runtime = recorded(resolveIdentity)
    await runtime.start()
    try {
      await runtime.createSession({ cwd: process.cwd() })
      assert.deepEqual((await runtime.getAccount()).accounts, [{ kind: 'agent', label: 'Signed in', anonymous: true }])
    } finally {
      await runtime.dispose()
    }
  }
})

test('a refusal outranks the record: the agent’s own answer is the newer evidence', async () => {
  const runtime = recorded(() => DEV, { FAKE_ACP_AUTH_REQUIRED: '1' })
  await runtime.start()
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.signInMethods[0]?.id, 'acp:device')
  } finally {
    await runtime.dispose()
  }
})

/**
 * An agent whose own record is its sign-in status (OpenCode) and that offers
 * no status command: "Sign in outside HarnessDesk" is its way back in, and
 * the desk never sees that sign-in happen. The sign-out the desk itself ran
 * is the only thing it knows, so that must not outlast a record that now
 * names an account — while a refusal, the agent's own answer, still does.
 */
type Named = ReturnType<NonNullable<AcpAgentConfig['resolveIdentity']>>
const OTHER = { kind: 'agent', label: 'other@example.com', email: 'other@example.com' }

const statusIsRecord = (read: () => Named, env: Record<string, string> = {}, account?: AcpAgentConfig['account']): AcpRuntime =>
  new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env,
    identityIsStatus: true,
    resolveIdentity: read,
    ...(account ? { account } : {}),
  })

test('a provider record keeps sign-out across a reordered label and detects changes hidden by a shortened label', async t => {
  let provider = { kind: 'agent', label: 'alpha, beta, gamma +1 more', recordKey: 'initial-set' }
  const runtime = new AcpRuntime({
    id: 'record-backed', name: 'Record-backed agent', command: process.execPath, args: [FAKE_AGENT],
    identityIsStatus: true, resolveIdentityStatus: () => provider,
    account: { logout: { command: process.execPath, args: ['-e', ''] } },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  await runtime.logout()
  provider = { ...provider, label: 'beta, gamma, delta +1 more' }
  assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  provider = { ...provider, recordKey: 'replacement-set' }
  const expected = [{ kind: 'agent', label: provider.label }]
  assert.deepEqual((await runtime.getAccount()).accounts, expected)
  assert.deepEqual((await runtime.getAccount()).accounts, expected)
})

test('a cold record-backed account follows external sign-in, replacement and removal without a session', async t => {
  let identity: typeof DEV | null = null
  const runtime = statusIsRecord(() => identity)
  t.after(() => runtime.dispose())
  assert.deepEqual((await runtime.getAccount()).accounts, [])
  identity = DEV
  assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  identity = OTHER
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
  identity = null
  const removed = await runtime.getAccount()
  assert.deepEqual(removed.accounts, [])
  assert.equal(removed.signInMethods[0]?.flow, 'external')
  assert.equal(removed.unchecked, undefined)
  assert.equal(runtime.health().state, 'idle')
})

test('an unreadable cold identity record cannot prove sign-out or erase the last confirmed provider', async t => {
  let identity: typeof DEV | null | undefined
  const runtime = new AcpRuntime({
    id: 'record-backed', name: 'Record-backed agent', command: FAKE_AGENT,
    identityIsStatus: true, resolveIdentity: () => identity ?? null, resolveIdentityStatus: () => identity,
  })
  t.after(() => runtime.dispose())
  assert.equal((await runtime.getAccount()).unchecked, true)
  identity = DEV
  const read = await runtime.getAccount()
  assert.deepEqual([read.accounts, read.lastKnown], [[DEV], undefined])
  identity = undefined
  const unread = await runtime.getAccount()
  assert.deepEqual([unread.accounts, unread.lastKnown], [[DEV], true], 'shown, and said to be the last answer')
  identity = DEV
  assert.equal((await runtime.getAccount()).lastKnown, undefined, 'a record that reads again is an answer again')
  identity = null
  const empty = await runtime.getAccount()
  assert.deepEqual(empty.accounts, [])
  assert.equal(empty.unchecked, undefined)
})

for (const resting of [false, true]) {
  test(`an explicit account read follows the provider after a model probe while ${resting ? 'idle' : 'ready'}`, async t => {
    let record: typeof DEV | null | undefined = DEV
    let display: typeof DEV | null = DEV
    const runtime = new AcpRuntime({
      id: 'record-backed', name: 'Record-backed agent', command: process.execPath, args: [FAKE_AGENT],
      identityIsStatus: true, resolveIdentity: () => display, resolveIdentityStatus: () => record,
    })
    t.after(() => runtime.dispose())
    await runtime.start()
    assert.ok((await runtime.listModels()).length > 0)
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
    if (resting) assert.equal(await runtime.stopForIdle(), true)
    record = OTHER
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
    record = undefined
    display = null
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
    record = null
    const removed = await runtime.getAccount()
    assert.deepEqual(removed.accounts, [])
    assert.equal(removed.unchecked, undefined)
    record = undefined
    assert.equal((await runtime.getAccount()).unchecked, true)
    assert.deepEqual((await runtime.getAccount()).accounts, [])
  })
}

test('the identity that confirms external sign-in survives an unreadable follow-up and its account-change listener', async t => {
  let record: typeof DEV | null | undefined = DEV
  let partial: typeof DEV | null | undefined = DEV
  let makeUnreadable = false
  const runtime = new AcpRuntime({
    id: 'record-backed', name: 'Record-backed agent', command: FAKE_AGENT,
    identityIsStatus: true, resolveIdentity: () => partial ?? null,
    resolveIdentityStatus: (purpose: 'account' | 'logout' = 'logout') => {
      if (purpose === 'account') return partial
      const identity = record
      if (makeUnreadable) { record = undefined; partial = undefined }
      return identity
    },
    account: { logout: { command: FAKE_CLI, args: ['logout'] } },
  })
  t.after(() => runtime.dispose())
  t.mock.method(CliAccount.prototype, 'logout', async () => {})
  assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  await runtime.logout()
  record = undefined
  partial = OTHER
  assert.equal((await runtime.getAccount()).refusal, 'Signed out.', 'partial evidence cannot lift logout')
  let handedOff: Promise<AccountStatus> | undefined
  runtime.subscribe(event => { if (event.type === 'account/changed') handedOff = runtime.getAccount() })
  record = OTHER
  makeUnreadable = true
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
  assert.ok(handedOff)
  assert.deepEqual((await handedOff).accounts, [OTHER])
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
})

test('an unreadable record after explicit login cannot return the provider that was signed out', async t => {
  let record: typeof DEV | undefined = DEV
  const runtime = new AcpRuntime({
    id: 'record-backed', name: 'Record-backed agent', command: process.execPath, args: [FAKE_AGENT],
    identityIsStatus: true, resolveIdentity: () => record ?? null, resolveIdentityStatus: () => record,
    account: { login: { command: FAKE_CLI, args: ['login'] }, logout: { command: FAKE_CLI, args: ['logout'] } },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe(e => events.push(e))
  await runtime.start()
  assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  await runtime.logout()
  record = undefined
  await runtime.login('cli-browser')
  await until(events, e => e.type === 'account/loginCompleted' && e.success)
  const after = await runtime.getAccount()
  assert.deepEqual(after.accounts, [])
  assert.equal(after.unchecked, true)
})

test('failed logout restores the last verified provider even when the record cannot be reread', async t => {
  let record: typeof DEV | undefined = DEV
  const runtime = new AcpRuntime({
    id: 'record-backed', name: 'Record-backed agent', command: process.execPath, args: [FAKE_AGENT],
    identityIsStatus: true, resolveIdentity: () => record ?? null, resolveIdentityStatus: () => record,
    account: { logout: { command: FAKE_CLI, args: ['logout'] } },
  })
  t.after(() => runtime.dispose())
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    record = undefined
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    throw new Error('Sign-out failed.')
  })
  await runtime.start()
  await runtime.listModels()
  assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  await assert.rejects(runtime.logout(), /Sign-out failed/)
  const account = await runtime.getAccount()
  assert.deepEqual(account.accounts, [DEV])
  assert.equal(account.refusal, undefined)
})

test('a restored session refusal outranks the provider record on a cold account read', async t => {
  const runtime = statusIsRecord(() => DEV)
  t.after(() => runtime.dispose())
  runtime.restoreObservations({ account: { accounts: [], signInMethods: [], refusal: 'Authentication required.' } })
  const status = await runtime.getAccount()
  assert.deepEqual(status.accounts, [])
  assert.equal(status.refusal, 'Authentication required.')
})

test('an idle cached account does not survive a sign-out in flight or after it succeeds', async (t) => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held })
  const runtime = statusIsRecord(() => DEV, {}, { login: { command: FAKE_CLI, args: ['login'] }, logout: { command: FAKE_CLI, args: ['logout'] } })
  await runtime.start()
  try {
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
    assert.equal(await runtime.stopForIdle(), true)
    const out = runtime.logout()
    const during = await runtime.getAccount()
    assert.deepEqual(during.accounts, [])
    assert.ok(during.signInMethods.some((method) => method.id === 'cli-browser'))
    release()
    await out
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { release(); await runtime.dispose() }
})

test('a session reply sent before sign-out cannot replace the newer sign-out', async (t) => {
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT], sharedSessionProcess: true, identityIsStatus: true, resolveIdentity: () => DEV, account: { logout: { command: FAKE_CLI, args: ['logout'] } } })
  await runtime.start()
  let release!: () => void
  let arrived!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'session/new') { arrived(); await held }
    return answer
  })
  try {
    const opening = runtime.createSession({ cwd: process.cwd() })
    await received
    await runtime.logout()
    release()
    await opening
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.refusal, 'Signed out.')
  } finally { release(); await runtime.dispose() }
})

test('an idle cached account returns after a failed sign-out', async (t) => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  await runtime.start()
  try {
    await runtime.getAccount()
    await runtime.stopForIdle()
    const out = runtime.logout()
    const rejected = assert.rejects(out, /sign-out failed/)
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    release()
    await rejected
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally { release(); await runtime.dispose() }
})

for (const observation of ['ACP sign-in', 'CLI sign-in', 'session open', 'session refusal'] as const) {
  for (const timing of ['before success', 'after success'] as const) {
    test(`${observation} begun during logout and completed ${timing}`, async (t) => {
      let releaseLogout!: () => void
      const logoutHeld = new Promise<void>(resolve => { releaseLogout = resolve })
      t.mock.method(CliAccount.prototype, 'logout', async () => { await logoutHeld })
      const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT], sharedSessionProcess: true, account: {
        login: { command: FAKE_CLI, args: ['login'], env: { FAKE_CLI_LOGIN: 'paste' }, pasteCode: 'Paste code here if prompted' },
        logout: { command: FAKE_CLI, args: ['logout'] },
      } })
      const events: AgentEvent[] = []
      runtime.subscribe(event => events.push(event))
      await runtime.start()
      let releaseReply!: () => void
      let arrived!: () => void
      const held = new Promise<void>(resolve => { releaseReply = resolve })
      const received = new Promise<void>(resolve => { arrived = resolve })
      const request = runtime.connection.request.bind(runtime.connection)
      t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
        if (observation === 'session refusal' && method === 'session/new') { arrived(); await held; throw new Error('Authentication required. Sign in again.') }
        const result = await request<T>(method, params, timeout)
        if ((observation === 'session open' && method === 'session/new') || (observation === 'ACP sign-in' && method === 'authenticate')) { arrived(); await held }
        return result
      })
      try {
        const out = runtime.logout()
        let completion: Promise<void> | undefined
        let loginId: string | undefined
        if (observation === 'session refusal') {
          completion = assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
          await received
        } else if (observation === 'session open') {
          completion = runtime.createSession({ cwd: process.cwd() }).then(() => {})
          await received
        } else {
          const login = await runtime.login(observation === 'ACP sign-in' ? 'acp:device' : 'cli-browser')
          if (login.type !== 'browser') throw new Error('expected browser login')
          loginId = login.loginId
          if (observation === 'ACP sign-in') await received
          else if (!login.pasteCode) await until(events, event => event.type === 'account/loginAwaitsCode' && event.loginId === loginId)
        }
        const finishObservation = async () => {
          if (observation === 'CLI sign-in') await runtime.submitLoginCode(loginId!, 'right-code#state')
          else releaseReply()
          if (completion) await completion
          else {
            const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === loginId)
            assert.equal(done.type === 'account/loginCompleted' && done.success, true)
          }
        }
        if (timing === 'before success') {
          await finishObservation()
          assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
          releaseLogout(); await out
          assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
        } else {
          releaseLogout(); await out
          assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
          await finishObservation()
          const account = await runtime.getAccount()
          if (observation === 'session refusal') assert.equal(account.refusal, 'Authentication required.')
          else assert.equal(account.accounts.length, 1)
        }
      } finally { releaseLogout(); releaseReply(); await runtime.dispose() }
    })
  }
}

test('repeated CLI status reads cannot undo a pending successful logout', async (t) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held })
  const runtime = make()
  await runtime.start()
  try {
    const out = runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    release(); await out
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { release(); await runtime.dispose() }
})

test('a sign-in completed during a failed logout is replayed after failure', async (t) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    const out = assert.rejects(runtime.logout(), /sign-out failed/)
    const login = await runtime.login('acp:device')
    if (login.type !== 'browser') throw new Error('expected browser login')
    const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    release(); await out
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally { release(); await runtime.dispose() }
})

test('an older successful logout leaves a newer pending logout world intact', async (t) => {
  const releases: Array<() => void> = []
  let calls = 0
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    const call = ++calls
    await new Promise<void>(resolve => { releases.push(resolve) })
    if (call === 2) throw new Error('sign-out failed')
  })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    const first = runtime.logout()
    const second = assert.rejects(runtime.logout(), /sign-out failed/)
    const login = await runtime.login('acp:device')
    if (login.type !== 'browser') throw new Error('expected browser login')
    const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releases[0]!(); await first
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releases[1]!(); await second
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally { for (const release of releases) release(); await runtime.dispose() }
})

test('a newer failed logout cannot replay its observation through an older pending logout that succeeds', async (t) => {
  const releases: Array<() => void> = []
  let calls = 0
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    const call = ++calls
    await new Promise<void>(resolve => { releases.push(resolve) })
    if (call === 2) throw new Error('sign-out failed')
  })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    const first = runtime.logout()
    const second = assert.rejects(runtime.logout(), /sign-out failed/)
    const login = await runtime.login('acp:device')
    if (login.type !== 'browser') throw new Error('expected browser login')
    const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releases[1]!(); await second
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releases[0]!(); await first
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { for (const release of releases) release(); await runtime.dispose() }
})

test('a session refusal begun during a failed sign-out remains visible after it fails', async (t) => {
  let releaseLogout!: () => void
  const logoutHeld = new Promise<void>((resolve) => { releaseLogout = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await logoutHeld; throw new Error('sign-out failed') })
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT], sharedSessionProcess: true, account: { logout: { command: FAKE_CLI, args: ['logout'] } } })
  await runtime.start()
  let releaseOpen!: () => void
  let arrived!: () => void
  const openHeld = new Promise<void>((resolve) => { releaseOpen = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  try {
    await runtime.createSession({ cwd: process.cwd() })
    assert.equal((await runtime.getAccount()).accounts.length, 1)
    const request = runtime.connection.request.bind(runtime.connection)
    t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
      if (method === 'session/new') { arrived(); await openHeld; throw new Error('Authentication required. Sign in again.') }
      return request<T>(method, params, timeout)
    })
    const out = runtime.logout()
    const outRejected = assert.rejects(out, /sign-out failed/)
    const opening = runtime.createSession({ cwd: process.cwd() })
    const openRejected = assert.rejects(opening, /Authentication required/)
    await received
    releaseLogout()
    await outRejected
    releaseOpen()
    await openRejected
    assert.equal((await runtime.getAccount()).refusal, 'Authentication required.')
  } finally { releaseLogout(); releaseOpen(); await runtime.dispose() }
})

test('a sign-in that may no longer start reaches neither the agent nor its command', async (t) => {
  const logins = t.mock.method(CliAccount.prototype, 'login')
  const runtime = statusIsRecord(() => null, {}, { login: { command: FAKE_CLI, args: ['login'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  const requests = t.mock.method(runtime.connection, 'request')
  const no = () => { throw new Error('Not any more.') }
  try {
    for (const method of ['acp:device', 'cli-browser']) await assert.rejects(runtime.login(method, no), { message: 'Not any more.' })
    assert.deepEqual([requests.mock.calls.filter((call) => call.arguments[0] === 'authenticate').length, logins.mock.callCount()], [0, 0])
    assert.deepEqual(events.filter((event) => event.type === 'account/loginCompleted'), [], 'and no sign-in is said to have ended')
    let told = 0
    await runtime.login('acp:device', () => { told++ })
    assert.deepEqual([told, requests.mock.calls.filter((call) => call.arguments[0] === 'authenticate').length], [1, 1])
  } finally { await runtime.dispose() }
})

test('a sign-in begun before a failed sign-out can still establish sign-in', async (t) => {
  let releaseLogout!: () => void
  const logoutHeld = new Promise<void>((resolve) => { releaseLogout = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await logoutHeld; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  let releaseLogin!: () => void
  let arrived!: () => void
  const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await loginHeld }
    return answer
  })
  try {
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    await runtime.login('acp:device')
    await received
    const out = runtime.logout()
    const rejected = assert.rejects(out, /sign-out failed/)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releaseLogout()
    await rejected
    releaseLogin()
    await until(events, (event) => event.type === 'account/loginCompleted')
    const account = await runtime.getAccount()
    assert.deepEqual(account.accounts, [DEV])
    assert.equal(account.refusal, undefined)
  } finally { releaseLogout(); releaseLogin(); await runtime.dispose() }
})

test('an ACP sign-in begun during a failed sign-out remains valid after failure', async (t) => {
  let releaseLogout!: () => void
  const held = new Promise<void>((resolve) => { releaseLogout = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  let releaseLogin!: () => void
  let arrived!: () => void
  const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await loginHeld }
    return answer
  })
  try {
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    const out = runtime.logout()
    const rejected = assert.rejects(out, /sign-out failed/)
    await runtime.login('acp:device')
    await received
    releaseLogout()
    await rejected
    releaseLogin()
    const done = await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally { releaseLogout(); releaseLogin(); await runtime.dispose() }
})

test('a CLI sign-in begun during a failed sign-out remains valid after failure', async (t) => {
  let releaseLogout!: () => void
  const held = new Promise<void>((resolve) => { releaseLogout = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await held; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, {
    login: { command: FAKE_CLI, args: ['login'], env: { FAKE_CLI_LOGIN: 'paste' }, pasteCode: 'Paste code here if prompted' },
    logout: { command: FAKE_CLI, args: ['logout'] },
  })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    const out = runtime.logout()
    const rejected = assert.rejects(out, /sign-out failed/)
    const login = await runtime.login('cli-browser')
    if (login.type !== 'browser') throw new Error('expected browser login')
    if (!login.pasteCode) await until(events, (event) => event.type === 'account/loginAwaitsCode' && event.loginId === login.loginId)
    releaseLogout()
    await rejected
    await runtime.submitLoginCode(login.loginId, 'right-code#state')
    const done = await until(events, (event) => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(done.type === 'account/loginCompleted' && done.success, true)
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  } finally { releaseLogout(); await runtime.dispose() }
})

test('an ACP sign-in begun during a failed sign-out cannot undo a later successful sign-out', async (t) => {
  let releaseLogout!: () => void
  const logoutHeld = new Promise<void>((resolve) => { releaseLogout = resolve })
  let calls = 0
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    if (++calls === 1) { await logoutHeld; throw new Error('sign-out failed') }
  })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  let releaseLogin!: () => void
  let arrived!: () => void
  const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await loginHeld }
    return answer
  })
  try {
    const first = runtime.logout()
    const rejected = assert.rejects(first, /sign-out failed/)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    await runtime.login('acp:device')
    await received
    releaseLogout()
    await rejected
    await runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    releaseLogin()
    const completion = await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal(completion.type === 'account/loginCompleted' && completion.success, true)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { releaseLogout(); releaseLogin(); await runtime.dispose() }
})

test('a CLI sign-in begun during a failed sign-out cannot undo a later successful sign-out', async (t) => {
  let releaseLogout!: () => void
  const held = new Promise<void>((resolve) => { releaseLogout = resolve })
  let calls = 0
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    if (++calls === 1) { await held; throw new Error('sign-out failed') }
  })
  const runtime = statusIsRecord(() => DEV, {}, {
    login: { command: FAKE_CLI, args: ['login'], env: { FAKE_CLI_LOGIN: 'paste' }, pasteCode: 'Paste code here if prompted' },
    logout: { command: FAKE_CLI, args: ['logout'] },
  })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    const first = runtime.logout()
    const rejected = assert.rejects(first, /sign-out failed/)
    const login = await runtime.login('cli-browser')
    assert.equal(login.type, 'browser')
    if (login.type !== 'browser') throw new Error('expected browser login')
    if (!login.pasteCode) await until(events, (event) => event.type === 'account/loginAwaitsCode' && event.loginId === login.loginId)
    releaseLogout()
    await rejected
    await runtime.logout()
    await runtime.submitLoginCode(login.loginId, 'right-code#state')
    const completion = await until(events, (event) => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal(completion.type === 'account/loginCompleted' && completion.success, true)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { releaseLogout(); await runtime.dispose() }
})

test('a failed older sign-out cannot undo the epoch of a newer successful sign-out', async (t) => {
  let releaseLogout!: () => void
  const held = new Promise<void>((resolve) => { releaseLogout = resolve })
  let calls = 0
  t.mock.method(CliAccount.prototype, 'logout', async () => {
    if (++calls === 1) { await held; throw new Error('sign-out failed') }
  })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  let releaseLogin!: () => void
  let arrived!: () => void
  const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await loginHeld }
    return answer
  })
  try {
    await runtime.login('acp:device')
    await received
    const older = runtime.logout()
    const rejected = assert.rejects(older, /sign-out failed/)
    await runtime.logout()
    releaseLogout()
    await rejected
    releaseLogin()
    await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { releaseLogout(); releaseLogin(); await runtime.dispose() }
})

for (const ending of ['newer refusal', 'successful logout'] as const) {
  test(`a deferred older sign-in cannot replace a ${ending}`, async (t) => {
    const releases: Array<() => void> = []
    let calls = 0
    t.mock.method(CliAccount.prototype, 'logout', async () => {
      const call = ++calls
      await new Promise<void>(resolve => { releases.push(resolve) })
      if (call === 1 || ending === 'newer refusal') throw new Error('sign-out failed')
    })
    const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    let releaseLogin!: () => void
    let arrived!: () => void
    const held = new Promise<void>(resolve => { releaseLogin = resolve })
    const received = new Promise<void>(resolve => { arrived = resolve })
    const request = runtime.connection.request.bind(runtime.connection)
    t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
      const answer = await request<T>(method, params, timeout)
      if (method === 'authenticate') { arrived(); await held }
      return answer
    })
    try {
      await runtime.login('acp:device')
      await received
      const first = assert.rejects(runtime.logout(), /sign-out failed/)
      const secondOut = runtime.logout()
      const second = ending === 'newer refusal' ? assert.rejects(secondOut, /sign-out failed/) : secondOut
      releases[0]!(); await first
      releaseLogin()
      await until(events, event => event.type === 'account/loginCompleted')
      assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
      if (ending === 'newer refusal') runtime.refusedForSignIn(new Error('Authentication required. New refusal.'))
      releases[1]!(); await second
      assert.equal((await runtime.getAccount()).refusal, ending === 'newer refusal' ? 'Authentication required.' : 'Signed out.')
      if (ending === 'newer refusal') assert.deepEqual((await runtime.getAccount()).accounts, [])
    } finally { for (const release of releases) release(); releaseLogin(); await runtime.dispose() }
  })
}

for (const order of ['older first', 'newer first'] as const) {
  for (const observation of ['session refusal', 'session open', 'ACP sign-in', 'CLI sign-in'] as const) {
    test(`an ${observation} completing between failed sign-outs (${order}) is retained`, async (t) => {
      const releases: Array<() => void> = []
      t.mock.method(CliAccount.prototype, 'logout', async () => {
        await new Promise<void>((resolve) => { releases.push(resolve) })
        throw new Error('sign-out failed')
      })
      const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT], sharedSessionProcess: true, identityIsStatus: true, resolveIdentity: () => DEV, account: {
        login: { command: FAKE_CLI, args: ['login'], env: { FAKE_CLI_LOGIN: 'paste' }, pasteCode: 'Paste code here if prompted' },
        logout: { command: FAKE_CLI, args: ['logout'] },
      } })
      const events: AgentEvent[] = []
      runtime.subscribe(event => events.push(event))
      await runtime.start()
      let releaseReply!: () => void
      let arrived!: () => void
      const held = new Promise<void>(resolve => { releaseReply = resolve })
      const received = new Promise<void>(resolve => { arrived = resolve })
      const request = runtime.connection.request.bind(runtime.connection)
      t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
        if (observation === 'session refusal' && method === 'session/new') { arrived(); await held; throw new Error('Authentication required. Sign in again.') }
        const answer = await request<T>(method, params, timeout)
        if (observation === 'session open' && method === 'session/new') { arrived(); await held }
        if (observation === 'ACP sign-in' && method === 'authenticate') { arrived(); await held }
        return answer
      })
      try {
        let completion: Promise<void> | undefined
        let loginId: string | undefined
        if (observation === 'session refusal') {
          completion = assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
          await received
        } else if (observation === 'session open') {
          completion = runtime.createSession({ cwd: process.cwd() }).then(() => {})
          await received
        } else {
          runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
          const login = await runtime.login(observation === 'ACP sign-in' ? 'acp:device' : 'cli-browser')
          if (login.type !== 'browser') throw new Error('expected browser login')
          loginId = login.loginId
          if (observation === 'ACP sign-in') await received
          else if (!login.pasteCode) await until(events, event => event.type === 'account/loginAwaitsCode' && event.loginId === loginId)
        }
        const first = assert.rejects(runtime.logout(), /sign-out failed/)
        const second = assert.rejects(runtime.logout(), /sign-out failed/)
        if (order === 'older first') { releases[0]!(); await first } else { releases[1]!(); await second }
        if (observation === 'CLI sign-in') await runtime.submitLoginCode(loginId!, 'right-code#state')
        else releaseReply()
        if (completion) await completion
        else {
          const done = await until(events, event => event.type === 'account/loginCompleted' && event.loginId === loginId)
          assert.equal(done.type === 'account/loginCompleted' && done.success, true)
        }
        assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
        if (order === 'older first') { releases[1]!(); await second } else { releases[0]!(); await first }
        const account = await runtime.getAccount()
        if (observation === 'session refusal') assert.equal(account.refusal, 'Authentication required.')
        else assert.deepEqual(account.accounts, [DEV])
      } finally { for (const release of releases) release(); releaseReply(); await runtime.dispose() }
    })
  }
}

for (const order of ['older first', 'newer first'] as const) {
  for (const when of ['before', 'between', 'during both'] as const) {
    test(`two failed sign-outs (${order}) preserve a sign-in begun ${when}`, async (t) => {
      const releases: Array<() => void> = []
      t.mock.method(CliAccount.prototype, 'logout', async () => {
        await new Promise<void>((resolve) => { releases.push(resolve) })
        throw new Error('sign-out failed')
      })
      const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
      const events: AgentEvent[] = []
      runtime.subscribe((event) => events.push(event))
      await runtime.start()
      let releaseLogin!: () => void
      let arrived!: () => void
      const loginHeld = new Promise<void>((resolve) => { releaseLogin = resolve })
      const received = new Promise<void>((resolve) => { arrived = resolve })
      const request = runtime.connection.request.bind(runtime.connection)
      t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
        const answer = await request<T>(method, params, timeout)
        if (method === 'authenticate') { arrived(); await loginHeld }
        return answer
      })
      const startLogin = async () => { await runtime.login('acp:device'); await received }
      try {
        runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
        if (when === 'before') await startLogin()
        const first = assert.rejects(runtime.logout(), /sign-out failed/)
        if (when === 'between') await startLogin()
        const second = assert.rejects(runtime.logout(), /sign-out failed/)
        if (when === 'during both') await startLogin()
        if (order === 'older first') { releases[0]!(); await first; releases[1]!(); await second }
        else { releases[1]!(); await second; releases[0]!(); await first }
        assert.equal((await runtime.getAccount()).refusal, 'Authentication required.')
        releaseLogin()
        const done = await until(events, (event) => event.type === 'account/loginCompleted')
        assert.equal(done.type === 'account/loginCompleted' && done.success, true)
        assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
      } finally { for (const release of releases) release(); releaseLogin(); await runtime.dispose() }
    })
  }
}

test('an old session refusal cannot replace a newer sign-out', async (t) => {
  const runtime = new AcpRuntime({ id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT], env: { FAKE_ACP_AUTH_REQUIRED: '1' }, sharedSessionProcess: true, identityIsStatus: true, resolveIdentity: () => DEV, account: { logout: { command: FAKE_CLI, args: ['logout'] } } })
  await runtime.start()
  let release!: () => void
  let arrived!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    try { return await request<T>(method, params, timeout) } catch (error) {
      if (method === 'session/new') { arrived(); await held }
      throw error
    }
  })
  try {
    const opening = runtime.createSession({ cwd: process.cwd() })
    const rejected = assert.rejects(opening, /Authentication required/)
    await received
    await runtime.logout()
    release()
    await rejected
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { release(); await runtime.dispose() }
})

test('a sign-in reply begun before sign-out cannot replace it', async (t) => {
  const runtime = statusIsRecord(() => DEV, { FAKE_ACP_LOGOUT: '1' })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  let release!: () => void
  let arrived!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const received = new Promise<void>((resolve) => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await held }
    return answer
  })
  try {
    await runtime.login('acp:device')
    await received
    await runtime.logout()
    release()
    await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { release(); await runtime.dispose() }
})

test('a CLI sign-in begun before sign-out cannot replace it when its code is later submitted', async (t) => {
  t.mock.method(CliAccount.prototype, 'logout', async () => {})
  const runtime = statusIsRecord(() => DEV, {}, {
    login: { command: FAKE_CLI, args: ['login'], env: { FAKE_CLI_LOGIN: 'paste' }, pasteCode: 'Paste code here if prompted' },
    logout: { command: FAKE_CLI, args: ['logout'] },
  })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    const login = await runtime.login('cli-browser')
    assert.equal(login.type, 'browser')
    if (login.type !== 'browser') throw new Error('expected browser login')
    if (!login.pasteCode) await until(events, (event) => event.type === 'account/loginAwaitsCode' && event.loginId === login.loginId)
    await runtime.logout()
    await runtime.submitLoginCode(login.loginId, 'right-code#state')
    await until(events, (event) => event.type === 'account/loginCompleted' && event.loginId === login.loginId)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally { await runtime.dispose() }
})

test('successful sign-out holds against the unchanged record until it changes', async () => {
  let record: Named = DEV
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await runtime.logout()
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    record = null
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    record = DEV
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV], 'a later sign-in to the same identity is allowed')
  } finally {
    await runtime.dispose()
  }
})

test('a different record after successful sign-out can sign in without an empty record', async () => {
  let record: Named = DEV
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    record = OTHER
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
  } finally {
    await runtime.dispose()
  }
})

test('after a sign-out, an account the agent’s record later names reads as signed in, not “Signed out.”', async () => {
  let record: Named = DEV
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  try {
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])

    record = null
    await runtime.logout()
    const out = await runtime.getAccount()
    assert.deepEqual(out.accounts, [])
    assert.equal(out.refusal, 'Signed out.', 'the sign-out is what the record says too, until it says otherwise')

    // The person signs in outside HarnessDesk, the way the agent offers: the desk sees only the record change.
    record = OTHER
    const changed = events.filter((event) => event.type === 'account/changed').length
    const back = await runtime.getAccount()
    assert.deepEqual(back.accounts, [OTHER])
    assert.equal(back.refusal, undefined, 'no longer signed out')
    assert.deepEqual(back.signInMethods, [])
    assert.equal(events.filter((event) => event.type === 'account/changed').length, changed + 1, 'the surface was told to look again')
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER], 'and it stays')

    // Signed out again from outside: an empty record is the sign-in outside the desk once more, with no stale sentence.
    record = null
    const gone = await runtime.getAccount()
    assert.deepEqual(gone.accounts, [])
    assert.equal(gone.refusal, undefined)
    assert.equal(gone.signInMethods[0]?.id, 'acp:device')
  } finally {
    await runtime.dispose()
  }
})

test('a runtime that rested after a sign-out reads the account the record later names, not the saved “Signed out.”', async () => {
  let record: Named = null
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  try {
    await runtime.logout()
    const out = await runtime.getAccount()
    assert.deepEqual(out.accounts, [])
    assert.equal(out.refusal, 'Signed out.')
    assert.equal(await runtime.stopForIdle(), true)
    assert.equal(runtime.health().state, 'idle')
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.', 'resting changes nothing about the sign-out')

    // The person signs in outside HarnessDesk while the agent rests: its record is a local read, and reading it wakes nothing.
    record = OTHER
    const back = await runtime.getAccount()
    assert.deepEqual(back.accounts, [OTHER])
    assert.equal(back.refusal, undefined, 'no longer signed out')
    assert.deepEqual(back.signInMethods, [])
    assert.equal(runtime.health().state, 'idle')
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER], 'and it stays')
  } finally {
    await runtime.dispose()
  }
})

test('a question of the desk’s own, refused after a sign-out, keeps “Signed out.” and is not asked again', async (t) => {
  let record: Named = DEV
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  const asked = t.mock.method(runtime.connection, 'request')
  const opens = () => asked.mock.calls.filter((call) => call.arguments[0] === 'session/new').length
  try {
    await runtime.logout()
    assert.equal(runtime.awaitsSignIn(), false, 'the sign-out is no refusal: the agent may open conversations still')

    assert.deepEqual(await runtime.listModels(), [])
    assert.equal(opens(), 1, 'so it is asked')
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    assert.equal(runtime.awaitsSignIn(), true, 'it has refused now')
    assert.equal(runtime.observations().signInRefused, true, 'which a restart of the desk keeps')
    assert.equal(events.filter((event) => event.type === 'account/changed').length, 2, 'the sign-out, and the refusal to keep')
    await runtime.listModels()
    await assert.rejects(runtime.defaultSessionOptions(), /Signed out\./)
    assert.equal(opens(), 1)

    // The sign-out still gives way to the record, for a sign-in made outside the app.
    record = OTHER
    assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
    assert.equal(runtime.awaitsSignIn(), false)
  } finally {
    await runtime.dispose()
  }
})

for (const asking of ['the first read of a new chat', 'the message itself'] as const) {
  test(`after a refused question of the desk’s own, a refusal of ${asking} says what the agent said`, async () => {
    const runtime = statusIsRecord(() => DEV, { FAKE_ACP_LOGOUT: '1' })
    await runtime.start()
    try {
      await runtime.logout()
      await runtime.listModels()
      assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
      await assert.rejects(asking === 'the message itself'
        ? runtime.createSession({ cwd: process.cwd() })
        : runtime.defaultSessionOptions(undefined, undefined, { starting: true }), /Authentication required/)
      assert.match((await runtime.getAccount()).refusal ?? '', /^Authentication required/)
      assert.equal(runtime.awaitsSignIn(), true)
    } finally {
      await runtime.dispose()
    }
  })
}

test('a sign-out stands while its command still runs, and the record still names the account', async (t) => {
  let record: Named = DEV
  let release!: () => void
  const running = new Promise<void>((resolve) => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await running })
  const runtime = statusIsRecord(() => record, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
    const signingOut = runtime.logout()
    const during = await runtime.getAccount()
    assert.deepEqual(during.accounts, [], 'the account being signed out is not signed in again by a read in between')
    assert.equal(during.refusal, 'Signed out.')
    record = null
    release()
    await signingOut
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
  } finally {
    release()
    await runtime.dispose()
  }
})

test('a sign-out that fails after a read in between puts the account back (#1842)', async (t) => {
  let release!: () => void
  const running = new Promise<void>((resolve) => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await running; throw new Error('keychain refused') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    const signingOut = runtime.logout()
    assert.deepEqual((await runtime.getAccount()).accounts, [])
    release()
    await assert.rejects(signingOut, /keychain refused/)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [DEV], 'the credentials are still there')
    assert.equal(status.refusal, undefined)
  } finally {
    release()
    await runtime.dispose()
  }
})

test('a successful desk sign-in lifts a same-identity sign-out', async () => {
  const runtime = statusIsRecord(() => DEV, { FAKE_ACP_LOGOUT: '1' })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    await runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    await runtime.login('acp:device')
    const completion = await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal(completion.type === 'account/loginCompleted' && completion.success, true)
    const account = await runtime.getAccount()
    assert.deepEqual(account.accounts, [DEV])
    assert.equal(account.refusal, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a successful CLI sign-in lifts a same-identity sign-out while the runtime rests', async () => {
  const runtime = statusIsRecord(() => DEV, {}, {
    login: { command: FAKE_CLI, args: ['login'] },
    logout: { command: FAKE_CLI, args: ['logout'] },
  })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    await runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    assert.equal(await runtime.stopForIdle(), true)
    await runtime.login('cli-browser')
    const completion = await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal(completion.type === 'account/loginCompleted' && completion.success, true)
    const account = await runtime.getAccount()
    assert.deepEqual(account.accounts, [DEV])
    assert.equal(account.refusal, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a failed sign-out does not roll back a concurrent successful desk sign-in', async (t) => {
  let release!: () => void
  const running = new Promise<void>((resolve) => { release = resolve })
  t.mock.method(CliAccount.prototype, 'logout', async () => { await running; throw new Error('sign-out failed') })
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    const signingOut = runtime.logout()
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    await runtime.login('acp:device')
    const completion = await until(events, (event) => event.type === 'account/loginCompleted')
    assert.equal(completion.type === 'account/loginCompleted' && completion.success, true)
    release()
    await assert.rejects(signingOut, /sign-out failed/)
    const account = await runtime.getAccount()
    assert.deepEqual(account.accounts, [DEV])
    assert.equal(account.refusal, undefined)
  } finally {
    release()
    await runtime.dispose()
  }
})

test('a refusal is not lifted by the record, even one that follows a sign-out', async () => {
  let record: Named = DEV
  const runtime = statusIsRecord(() => record, { FAKE_ACP_LOGOUT: '1' })
  await runtime.start()
  try {
    await runtime.createSession({ cwd: process.cwd() })
    record = null
    await runtime.logout()
    // The agent's own word on it is newer than the desk’s sign-out.
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    record = OTHER
    const refused = await runtime.getAccount()
    assert.deepEqual(refused.accounts, [], 'a record on disk is what the agent will try, not proof it works')
    assert.equal(refused.refusal, 'Authentication required.')
    assert.equal(refused.signInMethods[0]?.id, 'acp:device')
    assert.equal((await runtime.getAccount()).refusal, 'Authentication required.', 'and it stays')
  } finally {
    await runtime.dispose()
  }
})

test('an agent that refused a session at the start is not lifted by its record either', async () => {
  const runtime = statusIsRecord(() => DEV, { FAKE_ACP_AUTH_REQUIRED: '1' })
  await runtime.start()
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /Authentication required/)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.match(status.refusal ?? '', /^Authentication required/)
  } finally {
    await runtime.dispose()
  }
})

/**
 * #17 — a sign-in binary that does not exist.
 *
 * With no `'error'` listener, `spawn` of a missing command threw an unhandled
 * `'error'` event and took the whole process down. Reproduced on the unfixed
 * build before this was written: `Unhandled 'error' event … ENOENT`, and the
 * process gone. Here the process is the test runner, so this test finishing
 * at all is half the proof; the rejection is the other half.
 */
test('a sign-in command that does not exist is a refusal in words, not a crashed host', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    account: {
      status: { command: FAKE_CLI, args: ['status'] },
      login: { command: 'hd-no-such-sign-in-binary' },
      logout: { command: FAKE_CLI, args: ['logout'] },
    },
  })
  await runtime.start()
  try {
    const started = Date.now()
    // Said as what to do about it, not as errno: `spawn … ENOENT` is the
    // one reading of a missing command nobody acts on.
    await assert.rejects(
      runtime.login('cli-browser'),
      (error: Error) =>
        error.message === 'The sign-in command "hd-no-such-sign-in-binary" was not found. Install it, or put it on the PATH HarnessDesk starts agents with.',
    )
    /* At once, not after the URL timeout. Node may never emit `'exit'` after
       a spawn error, so a listener that only kept the process alive would
       leave the flow waiting out the whole timeout before saying anything. */
    assert.ok(Date.now() - started < 2_000, 'rejected without waiting out the URL timeout')
  } finally {
    await runtime.dispose()
  }
})

/**
 * #39 — a status object with text after it.
 *
 * The parse took everything from the first brace to the end of the output, so
 * any line a CLI printed after its JSON made it throw; the catch fell through
 * to the sentence form, that found nothing, and a signed-in account was
 * reported as signed out.
 */
test('a status object with text after it is read, and the account is signed in', () => {
  const signedIn = { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }
  assert.deepEqual(parseStatus('{"loggedIn": true, "email": "user@example.com"}\nSession active.'), signedIn)
  // Pretty-printed, as some CLIs print it, and then a log line.
  assert.deepEqual(parseStatus('{\n  "loggedIn": true,\n  "email": "user@example.com"\n}\nReady.'), signedIn)
  // A banner before it and a remark after it on the same line.
  assert.deepEqual(parseStatus('Checking…\n{"loggedIn":true,"email":"user@example.com"} (cached)'), signedIn)
})

test('a brace or an escaped quote inside a string does not end the object early', () => {
  // A plan or an org name can hold a brace; counting it would cut the object short.
  assert.deepEqual(parseStatus('{"loggedIn":true,"email":"a@b.c","planType":"team {eu}"}\ndone'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
    planType: 'team {eu}',
  })
  assert.deepEqual(parseStatus('{"loggedIn":true,"email":"a@b.c","planType":"say \\"}\\" plan"}\nok'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
    planType: 'say "}" plan',
  })
})

test('an object that never closes is not a signed-in account', () => {
  // The control: it read as nothing before, and it still does.
  assert.equal(parseStatus('{"loggedIn": true, "email": "a@b.c"'), null)
})

test('a status after a braced preface, or after an NDJSON log line, is still found', () => {
  // Round one anchored on the first brace, so the preface was the object tried.
  const signedIn = { kind: 'cli', label: 'a@b.c', email: 'a@b.c' }
  assert.deepEqual(parseStatus('info {cache}\n{"loggedIn":true,"email":"a@b.c"}'), signedIn)
  // This one parses — it is JSON, just not a status — and has to be passed over.
  assert.deepEqual(parseStatus('{"level":"info","msg":"checking"}\n{"loggedIn":true,"email":"a@b.c"}'), signedIn)
})

test('a " in a value is a character to the scanner, as it is to JSON', () => {
  /* Review asked whether the scanner, which does not decode `\u` escapes,
     could end an object somewhere JSON.parse would not. It cannot: an escape
     never ends a string in either. The scanner takes the backslash and the
     `u` as one escape and the four digits as characters, which is where
     JSON.parse leaves them too — the brace after it is still inside the
     string for both. */
  const text = '{"loggedIn":true,"email":"a@b.c","plan":"x\\u0022}{\\u0022"}'
  // The plan comes back whole — quote, braces, quote — so the object ended
  // where JSON.parse ends it, not at the brace inside the value.
  assert.deepEqual(parseStatus(text), { kind: 'cli', label: 'a@b.c', email: 'a@b.c', planType: 'x"}{"' })
})

/** A child process the test drives by hand, for endings a real CLI cannot stage. */
const fakeChild = () =>
  Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true })

const accountWith = (child: ReturnType<typeof fakeChild>, events: AgentEvent[], urlTimeoutMs?: number) =>
  new CliAccount(
    { status: { command: 'unused' }, login: { command: 'hd-missing' } },
    'fake-acp' as never,
    (event) => events.push(event),
    undefined,
    { spawn: (() => child) as never, ...(urlTimeoutMs === undefined ? {} : { urlTimeoutMs }) },
  )

const completions = (events: readonly AgentEvent[]) =>
  events.filter((event) => event.type === 'account/loginCompleted').length

test('an error and an exit in the same tick, before the URL, report no completion', async () => {
  /* Some Node versions emit 'exit' after a spawn error; the one this runs on
     does not, so both are emitted here by hand — in one tick, which is the
     order that defeated round one's fix. Nobody was handed this login's id,
     so nothing may be announced for it. */
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.emit('error', Object.assign(new Error('spawn hd-missing ENOENT'), { code: 'ENOENT' }))
  child.emit('exit', null)
  await assert.rejects(login, /"hd-missing" was not found/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(completions(events), 0)
})

test('an error after the URL was handed out ends the flow once, even with an exit behind it', async () => {
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.stdout.emit('data', Buffer.from('Open https://auth.example.com/flow/xyz to sign in\n'))
  const start = await login
  assert.equal(start.type, 'browser')

  child.emit('error', new Error('the pipe went away'))
  child.emit('exit', 1)
  await new Promise((resolve) => setImmediate(resolve))
  const ended = events.filter((event) => event.type === 'account/loginCompleted') as Extract<
    AgentEvent,
    { type: 'account/loginCompleted' }
  >[]
  assert.equal(ended.length, 1, 'one ending, not one per event')
  assert.equal(ended[0]?.success, false)
  assert.match(ended[0]?.error ?? '', /stopped: the pipe went away/)
})

test('an object nested in another is not a status, alone or ahead of the real one', () => {
  // Round two scanned every brace, so a field of some other object read as a status.
  assert.equal(parseStatus('{"payload":{"email":"ops@example.com"}}'), null)
  assert.equal(parseStatus('{"level":"info","payload":{"email":"ops@example.com"}}\n{"loggedIn":false}'), null)
  assert.deepEqual(parseStatus('{"level":"info","payload":{"email":"ops@example.com"}}\n{"loggedIn":true,"email":"a@b.c"}'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
  })
})

const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a URL and an error in the same tick hand out nothing', async () => {
  // The flow ended before login() could return its id, so login() reports it.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.stdout.emit('data', Buffer.from('Open https://auth.example.com/flow/xyz to sign in\n'))
  child.emit('error', new Error('the pipe went away'))
  await assert.rejects(login, /stopped: the pipe went away/)
  await tick()
  assert.equal(completions(events), 0)
})

test("an exit before any URL is login()'s to report, once", async () => {
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.stdout.emit('data', Buffer.from('You are already signed in.\n'))
  child.emit('exit', 0)
  await assert.rejects(login, /already signed in/i)
  await tick()
  assert.equal(completions(events), 0, 'no completion for an id nobody was given')
  assert.equal(events.filter((event) => event.type === 'account/changed').length, 1, 'but the account is looked at again')
})

test('no URL in time is login()\'s to report, and the exit its kill causes adds nothing', async (t) => {
  /* The timeout is unref'd on purpose, so that a stuck sign-in never holds
     the host open. A real child's pipes keep the loop alive while it waits;
     this fake holds nothing, so on Node 22 the loop emptied before the timer
     fired and the test was cancelled (CI did exactly that). The test holds
     the loop open itself, as a real child would. */
  const hold = setInterval(() => {}, 1_000)
  t.after(() => clearInterval(hold))
  const child = fakeChild()
  let killed: string | undefined
  child.kill = ((signal?: string) => {
    killed = signal
    setImmediate(() => child.emit('exit', null))
    return true
  }) as typeof child.kill
  const events: AgentEvent[] = []
  await assert.rejects(accountWith(child, events, 20).login(), /printed no URL/)
  await tick()
  await tick()
  assert.equal(killed, 'SIGTERM')
  assert.equal(completions(events), 0)
})

test('a record that says signed in or out outranks one that only names an email', () => {
  // Round three: a log line with a top-level email, ahead of the status, read as signed in.
  assert.equal(parseStatus('{"level":"info","email":"ops@example.com"}\n{"loggedIn":false}'), null)
  assert.deepEqual(parseStatus('{"type":"log","email":"ops@example.com"}\n{"loggedIn":true,"email":"a@b.c"}'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
  })
  // A CLI whose whole status is an email is still read.
  assert.deepEqual(parseStatus('{"email":"a@b.c"}'), { kind: 'cli', label: 'a@b.c', email: 'a@b.c' })
})

test('logged_in, in snake case, reads like loggedIn', () => {
  assert.deepEqual(parseStatus('{"logged_in":true,"email":"a@b.c"}'), { kind: 'cli', label: 'a@b.c', email: 'a@b.c' })
  // Signed out says so, even beside an email.
  assert.equal(parseStatus('{"logged_in":false,"email":"a@b.c"}'), null)
})

test('a cancelled flow ends once, as a failure, and its child is stopped', async () => {
  const child = fakeChild()
  let killed: string | undefined
  child.kill = ((signal?: string) => {
    killed = signal
    setImmediate(() => child.emit('exit', null))
    return true
  }) as typeof child.kill
  const events: AgentEvent[] = []
  const account = accountWith(child, events)
  const login = account.login()
  child.stdout.emit('data', Buffer.from('Open https://auth.example.com/flow/xyz to sign in\n'))
  const start = (await login) as { loginId: string }
  await account.cancel(start.loginId)
  await tick()
  await tick()
  assert.equal(killed, 'SIGTERM')
  const ended = events.filter((event) => event.type === 'account/loginCompleted') as Extract<
    AgentEvent,
    { type: 'account/loginCompleted' }
  >[]
  assert.equal(ended.length, 1)
  assert.equal(ended[0]?.success, false)
})

test('an object that never closes hides nothing that could be read as a status', () => {
  // Round four: resuming at the next brace walked into a truncated object.
  assert.equal(parseStatus('{"wrap":{"loggedIn":true,"email":"a@b.c"}'), null)
})

test('a sentence that says who is signed in outranks a record that only names an email', () => {
  // Round four: a log line's email was taken over the CLI's own sentence.
  assert.deepEqual(parseStatus('{"level":"info","email":"ops@example.com"}\nLogged in as a@b.c'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
  })
})

test('a sentence that says signed out outranks a record that only names an email', () => {
  // Round five: a log line's email, then "Not logged in", read as signed in.
  assert.equal(parseStatus('{"level":"info","email":"ops@example.com"}\nNot logged in'), null)
  assert.equal(parseStatus('{"level":"info","email":"ops@example.com"}\nYou are logged out.'), null)
})

test('an error after the first from the sign-in child is heard, not thrown', async () => {
  // Round five: `once` left no listener for a second error, and an unheard error throws.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.emit('error', Object.assign(new Error('spawn hd-missing ENOENT'), { code: 'ENOENT' }))
  await assert.rejects(login)
  assert.doesNotThrow(() => child.emit('error', new Error('and again, in teardown')))
})

test('a JSON log line that says "logged in as" is not the CLI saying so', () => {
  // Round 6 of #134: sentences were read from the whole output, JSON included, and this was the account `warmup"}`.
  assert.equal(parseStatus('{"level":"info","msg":"logged in as warmup"}'), null)
  assert.deepEqual(parseStatus('{"level":"info","msg":"logged in as warmup"}\nLogged in as dev@example.com'), {
    kind: 'cli',
    label: 'dev@example.com',
    email: 'dev@example.com',
  })
})

test('a sentence that says nobody is signed in is signed out, whoever it names', () => {
  // Round 6 of #134: "Not logged in as …" matched "logged in as" and read as signed in.
  assert.equal(parseStatus('Not logged in as user@example.com'), null)
  assert.equal(parseStatus('not logged in as anyone'), null)
  assert.deepEqual(parseStatus('Logged in as user@example.com.'), { kind: 'cli', label: 'user@example.com', email: 'user@example.com' })
})

test('a log record whose loggedIn or email holds nothing does not stand in for the status', () => {
  // Round 6 of #134: the key being there was enough, whatever it held.
  const signedIn = { kind: 'cli', label: 'a@b.c', email: 'a@b.c' }
  assert.deepEqual(parseStatus('{"level":"info","loggedIn":null}\n{"loggedIn":true,"email":"a@b.c"}'), signedIn)
  assert.deepEqual(parseStatus('{"level":"info","email":null}\n{"email":"a@b.c"}'), signedIn)
})

test('a stray brace in a line of prose does not hide the status after it', () => {
  // Round 6 of #134: an object that never closed stopped the scan, wherever it was.
  assert.deepEqual(parseStatus('[INFO] {cache-init starting\n{"loggedIn":true,"email":"a@b.c"}'), {
    kind: 'cli',
    label: 'a@b.c',
    email: 'a@b.c',
  })
  // The control: a record cut short still reads as nothing, as round four made it, wherever it starts.
  assert.equal(parseStatus('{"wrap":{"loggedIn":true,"email":"a@b.c"}'), null)
  assert.equal(parseStatus('status: {"wrap":{"loggedIn":true,"email":"a@b.c"}'), null)
})

test('a negation anywhere before the verb, or a past sign-in, is not a signed-in account', () => {
  // Round 7 of #134: the guard looked at the one word before "logged", so each of these read as signed in.
  for (const text of [
    'Not currently logged in as user@example.com',
    'You are not currently logged in as user@example.com.',
    'Not signed in. Last logged in as user@example.com',
    'Previously logged in as user@example.com',
    'No longer signed in as user@example.com',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
  // "Signed in as" is a sentence too, and one that names nobody is no answer.
  assert.deepEqual(parseStatus('Signed in as user@example.com'), { kind: 'cli', label: 'user@example.com', email: 'user@example.com' })
  assert.equal(parseStatus('Logged in as ""'), null)
})

test('a cancelled sign-in says so at once, and a killed one says it was stopped, not what it printed', async () => {
  // Round 7 of #134: a flow ended by a signal reported its URL prompt as the error, or "code null".
  const child = fakeChild()
  const events: AgentEvent[] = []
  const account = accountWith(child, events)
  const login = account.login()
  child.stdout.emit('data', Buffer.from('Open https://example.com/device to sign in\n'))
  const started = (await login) as { loginId: string }
  await account.cancel(started.loginId)
  const ended = events.filter((event) => event.type === 'account/loginCompleted') as { error?: string; success: boolean }[]
  assert.equal(ended.length, 1, 'said at once, before any exit')
  assert.equal(ended[0]?.error, 'Sign-in was cancelled.')
  child.emit('exit', null, 'SIGTERM')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(completions(events), 1, 'the exit after it adds nothing')

  const killed = fakeChild()
  const heard: AgentEvent[] = []
  const second = accountWith(killed, heard).login()
  killed.stdout.emit('data', Buffer.from('Open https://example.com/device to sign in\n'))
  await second
  killed.emit('exit', null, 'SIGKILL')
  await new Promise((resolve) => setImmediate(resolve))
  const stopped = heard.find((event) => event.type === 'account/loginCompleted') as { error?: string } | undefined
  assert.equal(stopped?.error, 'The sign-in command was stopped (SIGKILL).')
})

test('a contracted negation is a signed-out sentence too', () => {
  // Round 8 of #134: "aren't" is no `not`, and it matched the signed-in sentence instead.
  for (const text of [
    "You aren't logged in as user@example.com",
    "This desk isn't signed in as user@example.com.",
    'You weren’t logged in as user@example.com',
    "Haven't logged in as anyone yet",
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
  assert.deepEqual(parseStatus('Logged in as user@example.com'), { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }, 'the control')
})


test('a negation in another clause, or a sign-out in the past, does not sign out the account a sentence names', () => {
  // Round 9 of #134: a negation reached across `!`, `?` and `;`, and "logged out" counted wherever it stood.
  const signedIn = { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }
  for (const text of [
    'Could not check for updates! Logged in as user@example.com',
    'Not sure which account? Logged in as user@example.com',
    'Do not share your token; logged in as user@example.com',
    'Logged in as user@example.com\nLast logged out 2 days ago',
    'Logged in as user@example.com (previously logged out)',
  ]) {
    assert.deepEqual(parseStatus(text), signedIn, text)
  }
  // A sign-out that is the state now still is one.
  for (const text of ['Logged out.', 'You were logged out. Sign in again to continue.', 'Your session was signed out']) {
    assert.equal(parseStatus(text), null, text)
  }
})

test('an object inside a sentence is cut from it, not made a break in it', () => {
  // Round 9 of #134: a braced chunk became a line break, which ended the clause its negation was in.
  assert.equal(parseStatus('Not {cache} logged in as user@example.com'), null)
  assert.equal(parseStatus('Not {"level":"debug"} logged in as user@example.com'), null)
})

test('a status record names its plan as planType, plan or subscriptionType', () => {
  // Round 9 of #134: only planType was read in any test.
  for (const key of ['planType', 'plan', 'subscriptionType']) {
    assert.deepEqual(
      parseStatus(JSON.stringify({ loggedIn: true, email: 'dev@example.com', [key]: 'pro' })),
      { kind: 'cli', label: 'dev@example.com', email: 'dev@example.com', planType: 'pro' },
      key,
    )
  }
})

test('a URL the CLI prints on stderr is handed out like one on stdout', async () => {
  // Round 9 of #134: both streams are scanned, and every test printed its URL on stdout.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events, 1_000).login()
  child.stderr.emit('data', Buffer.from('Open https://auth.example.com/flow/err to sign in\n'))
  const started = (await login) as { url: string }
  assert.equal(started.url, 'https://auth.example.com/flow/err')
})

test('a flow that printed nothing but its URL says how it ended', async () => {
  // Round 9 of #134: the URL is left out of an ending's last words, and with nothing else printed the exit is the ending.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.stdout.emit('data', Buffer.from('https://auth.example.com/flow/only\n'))
  await login
  child.emit('exit', 1, null)
  await tick()
  const ended = events.find((event) => event.type === 'account/loginCompleted') as { error?: string } | undefined
  assert.equal(ended?.error, 'The sign-in command exited with code 1.')
})

test('a status record whose email is empty names nobody', () => {
  // Round 10 of #134: "email": "" was an account called nothing.
  assert.deepEqual(parseStatus('{"loggedIn":true,"email":""}'), { kind: 'cli', label: 'Signed in' })
  assert.equal(parseStatus('{"email":""}'), null)
})

test('a sign-in command that ends before its URL, saying nothing, says how it ended', async () => {
  // Round 10 of #134: an exit with code 1 and no output read "printed no URL to open".
  const failed = fakeChild()
  const first = accountWith(failed, []).login()
  failed.emit('exit', 1, null)
  await assert.rejects(first, { message: 'The sign-in command exited with code 1.' })
  const killed = fakeChild()
  const second = accountWith(killed, []).login()
  killed.emit('exit', null, 'SIGKILL')
  await assert.rejects(second, { message: 'The sign-in command was stopped (SIGKILL).' })
})

test('a comma, a colon or a carriage return ends the clause a negation is in', () => {
  // Round 10 of #134: "Not cached, logged in as …" read as signed out.
  const signedIn = { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }
  for (const text of [
    'Not cached, logged in as user@example.com',
    "Can't check for updates: logged in as user@example.com",
    'Not verified yet…\rLogged in as user@example.com',
  ]) {
    assert.deepEqual(parseStatus(text), signedIn, JSON.stringify(text))
  }
  // Within one clause, a negation still signs out.
  assert.equal(parseStatus('You are not currently logged in as user@example.com'), null)
})

test('cancelling a flow that has already ended does nothing', async () => {
  // Round 10 of #134: "unknown ids are not an error" had no test.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const account = accountWith(child, events)
  const login = account.login()
  child.stdout.emit('data', Buffer.from('Open https://example.com/device to sign in\n'))
  const started = (await login) as { loginId: string }
  child.emit('exit', 0, null)
  await tick()
  await account.cancel(started.loginId)
  await tick()
  assert.equal(completions(events), 1, 'the exit ended it, and the cancel adds nothing')
})

test('two sign-ins at once each end once, and cancelling one leaves the other', async () => {
  // Round 10 of #134: nothing ran two flows on one account.
  const children = [fakeChild(), fakeChild()]
  const queue = [...children]
  const events: AgentEvent[] = []
  const account = new CliAccount(
    { status: { command: 'unused' }, login: { command: 'hd-missing' } },
    'fake-acp' as never,
    (event) => events.push(event),
    undefined,
    { spawn: (() => queue.shift()) as never },
  )
  const a = account.login()
  children[0]!.stdout.emit('data', Buffer.from('Open https://example.com/a to sign in\n'))
  const b = account.login()
  children[1]!.stdout.emit('data', Buffer.from('Open https://example.com/b to sign in\n'))
  const [one, two] = (await Promise.all([a, b])) as { loginId: string; url: string }[]
  assert.notEqual(one!.loginId, two!.loginId)
  assert.deepEqual([one!.url, two!.url], ['https://example.com/a', 'https://example.com/b'])
  await account.cancel(one!.loginId)
  children[1]!.emit('exit', 0, null)
  await tick()
  const ended = events.filter((event) => event.type === 'account/loginCompleted') as { loginId: string; success: boolean }[]
  assert.deepEqual(
    ended.map((event) => [event.loginId, event.success]),
    [
      [one!.loginId, false],
      [two!.loginId, true],
    ],
  )
})

/**
 * Watches the sign-in child, and resolves `left`, with how it left, once it has gone and the adapter has had its turn
 * with the exit.
 *
 * A flow that has ended reports nothing of the exit its kill causes, so there is no event to wait on, and a sleep
 * passes having seen nothing whenever the exit comes later than it does. The wait is on the child. The adapter hears
 * of the exit in a listener on the child's own events, and whatever it does then, promise reactions included, is
 * finished before the loop goes on to another callback, so a `setImmediate` after the child's `close` (the last event
 * a child emits) runs after all of it, however late the exit arrives. Nothing here is timed.
 *
 * A socket the child holds open, which closes when it dies, does not stand in for this. It says the process is gone,
 * not that the adapter has been handed the exit, and the two arrive in either order: measured, the exit was still
 * undelivered a turn after the socket had closed.
 *
 * `runtime.login()` does not hand out the child it spawns, so the one place to listen from is
 * `ChildProcess.prototype.emit`. The wrapper calls through, answers only to the sign-in command, and is put back
 * when the test ends. `seen()` says whether it has heard that child at all: a wrapper that matched nothing would leave
 * `left` waiting on nothing, and the agent the test never got to dispose would keep the file's process alive to the
 * job's timeout, so the test asks it right after `login()` and fails by name instead.
 */
type Left = { code: number | null; signal: NodeJS.Signals | null }

const watchSignInChild = (t: TestContext): { left: Promise<Left>; seen: () => boolean } => {
  let seen = false
  const left = new Promise<Left>((resolve) => {
    const emit = ChildProcess.prototype.emit as (this: ChildProcess, event: string | symbol, ...args: unknown[]) => boolean
    t.mock.method(ChildProcess.prototype, 'emit', function (this: ChildProcess, event: string | symbol, ...args: unknown[]) {
      const heard = emit.call(this, event, ...args)
      if (this.spawnfile === FAKE_CLI && this.spawnargs[1] === 'login') {
        seen = true
        if (event === 'close') {
          const [code, signal] = args as [number | null, NodeJS.Signals | null]
          setImmediate(() => resolve({ code, signal }))
        }
      }
      return heard
    })
  })
  return { left, seen: () => seen }
}

test('a cancelled sign-in with a real child ends once, and the kill it causes adds nothing', async (t) => {
  // Round 10 of #134: cancel was tested on a child the test drives by hand, never on a process.
  const runtime = make({ FAKE_CLI_LOGIN: 'hang' })
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  const watch = watchSignInChild(t)
  try {
    const start = await runtime.login('cli-browser')
    assert.ok(watch.seen(), 'the watcher heard the sign-in child, so the wait below can end')
    await runtime.cancelLogin(start.loginId)
    /* The exit the kill causes emits nothing on a healthy adapter, so what is waited on is the child going and the
       adapter having heard it. A sleep in its place passes, having seen nothing, whenever the exit is later than the
       sleep is long. */
    const left = await watch.left
    assert.equal(left.code, null, 'the cancel killed the child; it did not leave on its own')
    const ended = events.filter((event) => event.type === 'account/loginCompleted') as { error?: string }[]
    assert.equal(ended.length, 1, 'the flow ended once, by its cancel, and the exit the kill caused added nothing')
    assert.equal(ended[0]?.error, 'Sign-in was cancelled.')
  } finally {
    await runtime.dispose()
  }
})

test('a prompt over two lines is not a killed flow’s last words', async () => {
  // Round 11 of #134: only the URL's own line was skipped, so the line above it was the error.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const login = accountWith(child, events).login()
  child.stdout.emit('data', Buffer.from('Open the link to sign in:\n  https://example.com/device\n'))
  await login
  child.emit('exit', null, 'SIGKILL')
  await tick()
  const ended = events.find((event) => event.type === 'account/loginCompleted') as { error?: string } | undefined
  assert.equal(ended?.error, 'The sign-in command was stopped (SIGKILL).')
})

test('a command that prints its URL and exits in the same breath is not reported by its prompt', async () => {
  // Round 11 of #134: the flow ended before the hand-out, and login() rejected with "Open … to sign in".
  const child = fakeChild()
  const login = accountWith(child, []).login()
  child.stdout.emit('data', Buffer.from('Open https://example.com/device to sign in\n'))
  child.emit('exit', 0, null)
  await assert.rejects(login, { message: 'The sign-in command finished before its URL could be opened.' })
})

test('a parenthesis or a dash ends a clause too, and a sign-out that is denied is none', () => {
  // Round 11 of #134: "(not using the cache) logged in as …" read as signed out, and so did "(not logged out)".
  const signedIn = { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }
  for (const text of [
    '(not using the cache) logged in as user@example.com',
    'Warning: do not share your token - logged in as user@example.com',
    'Token not refreshed — logged in as user@example.com',
    'Logged in as user@example.com (not logged out)',
    "Logged in as user@example.com; you haven't logged out",
  ]) {
    assert.deepEqual(parseStatus(text), signedIn, text)
  }
  // A hyphen inside a word is no dash: the negation still reaches the verb.
  assert.equal(parseStatus('Not re-authenticated or logged in as user@example.com'), null)
})

test('a cancelled flow whose command signs in anyway still tells the desk to look again', async () => {
  // Round 11 of #134: the exit after a cancel was ignored whole, the account's change with it.
  const child = fakeChild()
  const events: AgentEvent[] = []
  const account = accountWith(child, events)
  const login = account.login()
  child.stdout.emit('data', Buffer.from('Open https://example.com/device to sign in\n'))
  const started = (await login) as { loginId: string }
  await account.cancel(started.loginId)
  child.emit('exit', 0, null)
  await tick()
  assert.equal(completions(events), 1, 'the cancel is the ending')
  assert.equal(events.filter((event) => event.type === 'account/changed').length, 1)
})

test('a sign-out is denied only right before it, and a negation aimed elsewhere in its clause leaves it standing', () => {
  // Round 12 of #134: only a negation right before the verb counted, so "not yet logged out" read as signed out.
  const signedIn = { kind: 'cli', label: 'user@example.com', email: 'user@example.com' }
  for (const text of [
    'Logged in as user@example.com; you have not yet logged out',
    'Logged in as user@example.com. You are not currently signed out.',
    "Logged in as user@example.com; you haven't ever logged out",
    'Logged in as user@example.com; you have not been logged out',
  ]) {
    assert.deepEqual(parseStatus(text), signedIn, text)
  }
  assert.equal(parseStatus('You were logged out.'), null, 'a sign-out that is the state now')
  // Round 13: a negation anywhere in the clause denied it, and kept the account these sentences sign out.
  for (const text of [
    '{"email":"ops@example.com"}\nThe refresh token was not accepted so you were logged out',
    'Logged in as user@example.com\nThis machine has never been trusted and was logged out',
    "Logged in as user@example.com\nYou haven't used this device in 90 days and were logged out",
    // A word outside the closed set between them doesn't deny it either.
    'Logged in as user@example.com\nYou have not quietly been logged out',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
  // Round 14: the gap is spaces, not line breaks, so a negation that ends one line doesn't deny the sign-out on the next.
  for (const text of [
    'Logged in as old@example.com\nLast sync: never\nLogged out.',
    'Logged in as old@example.com\nVerified: not yet\nLogged out.',
    '{"email":"ops@example.com"}\nLast sync: never\nLogged out.',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
  // And `be` is in the set: "will not be logged out" keeps the account.
  assert.deepEqual(parseStatus('Logged in as user@example.com; you will not be logged out'), signedIn)
})

test('a JSON array is data, not a status, and a bracket in prose is only characters', () => {
  // Round 12 of #134: an object inside a top-level array was taken for the status.
  assert.equal(parseStatus('[{"level":"info","loggedIn":true,"email":"ops@example.com"}]\nNot logged in'), null)
  assert.deepEqual(parseStatus('[1/3] Logged in as user@example.com'), { kind: 'cli', label: 'user@example.com', email: 'user@example.com' })
  // A status that is only an array reads as none, on purpose (round 13).
  assert.equal(parseStatus('[{"loggedIn":true,"email":"a@b.c"}]'), null)
  // The record inside a bracket of prose is still read.
  assert.equal(parseStatus('[INFO starting {"loggedIn":true,"email":"a@b.c"} done]')?.email, 'a@b.c')
})

test('an array that opens like data is data when it is cut short or does not parse', () => {
  // Round 13 of #134: only an array that closed and parsed was cut, and the records inside the rest came back.
  for (const text of [
    '[{"level":"info","loggedIn":true,"email":"ops@example.com"}\nNot logged in',
    '[{"level":"info","loggedIn":true,"email":"ops@example.com"},]\nNot logged in',
    '[{"level":"info","loggedIn":true,"email":"ops@example.com"}\n{"level":"info"}]\nNot logged in',
    // Round 14: whatever its first element is, a number, true or null included.
    '[1, 2, {"loggedIn":true,"email":"a@b.c"}',
    '[true, {"loggedIn":true,"email":"a@b.c"}',
    '[null, {"loggedIn":true,"email":"a@b.c"}',
    '[1, {"loggedIn":true,"email":"ops@example.com"},]\nNot logged in',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
})

test('a bracket in prose that never closes leaves the status after it readable', () => {
  // Round 14 of #134: a quote after a bracket was taken for an array cut short, and the scan stopped there.
  // The bracket half of round 6's stray brace.
  assert.equal(parseStatus('Use ["--json" for machine output\n{"loggedIn":true,"email":"a@b.c"}')?.email, 'a@b.c')
  assert.equal(parseStatus('Reading ["config\nLogged in as a@b.c')?.email, 'a@b.c')
  // A bracketed address is the address without its brackets.
  assert.equal(parseStatus('Logged in as <a@b.c>')?.email, 'a@b.c')
  assert.equal(parseStatus('Logged in as [a@b.c]')?.email, 'a@b.c')
  // Round 15: only the first word is read, so a name before the address is the name. Neither CLI prints one.
  assert.deepEqual(parseStatus('Logged in as Shane <shane@example.com>'), { kind: 'cli', label: 'Shane' })
})

test('the two CLIs this file is wired to, as they print their status signed in and signed out', () => {
  /* Round 14 of #134: captured by a reviewer from claude auth status and cursor-agent status. Round 15: the whole
     records, and the signed-out halves, measured with an empty HOME. Addresses, names, ids and paths replaced. */
  const claudeIn = `${JSON.stringify(
    {
      loggedIn: true,
      authMethod: 'claude.ai',
      apiProvider: 'firstParty',
      analyticsDisabled: false,
      projectsDirectory: '/home/dev/.claude/projects',
      email: 'user@example.com',
      orgId: '00000000-0000-0000-0000-000000000000',
      orgName: "user@example.com's Organization",
      subscriptionType: 'max',
    },
    null,
    2,
  )}\n`
  assert.deepEqual(parseStatus(claudeIn), { kind: 'cli', label: 'user@example.com', email: 'user@example.com', planType: 'max' })
  // Printed with exit 1, so the probe's rejection answers first (see the test with the fake CLI); read, it says the same.
  const claudeOut = `${JSON.stringify(
    { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', analyticsDisabled: false, projectsDirectory: '/home/dev/.claude/projects' },
    null,
    2,
  )}\n`
  assert.equal(parseStatus(claudeOut), null)
  // The same line :41 reads, as cursor-agent printed it here.
  assert.deepEqual(parseStatus(`${String.fromCharCode(0x2713)} Logged in as user@example.com\n`), { kind: 'cli', label: 'user@example.com', email: 'user@example.com' })
  // Printed with exit 0, so this is what answers.
  assert.equal(parseStatus('Not logged in\n'), null)
})

test('what the scan reads again is bounded, and past the bound nothing more is read', () => {
  // Round 12 of #134: an unclosed prose brace was scanned to the end each time, the square of the output.
  // Round 13: past a count of them the rest was read as prose, JSON and all, and a log line's words named an account.
  const warmup = '\n{"level":"info","msg":"logged in as warmup"}'
  assert.equal(parseStatus(`${'{cache '.repeat(65)}${warmup}`), null, 'a record the scan still reaches is cut')
  assert.equal(parseStatus(`${'{cache '.repeat(400)}${warmup}`), null, 'and one it never reaches is not read as prose')
  // A few prose braces are only characters, and the record after them is read (round six).
  assert.equal(parseStatus(`${'{cache '.repeat(10)}{"loggedIn":true,"email":"a@b.c"}`)?.email, 'a@b.c')
  // Past the bound nothing is read, a record or a sentence.
  assert.equal(parseStatus(`${'{cache '.repeat(400)}{"loggedIn":true,"email":"a@b.c"}`), null)
  assert.equal(parseStatus(`${'{cache '.repeat(400)}\nLogged in as user@example.com`), null)
  // Round 14: where the output begins, the bound is 122 openings that never close, measured.
  assert.equal(parseStatus(`${'{cache '.repeat(100)}\nLogged in as user@example.com`)?.email, 'user@example.com')
  assert.equal(parseStatus(`${'{cache '.repeat(150)}\nLogged in as user@example.com`), null)
  assert.equal(parseStatus(`${'{cache '.padEnd(200, '.').repeat(100)}\nLogged in as user@example.com`)?.email, 'user@example.com')
  // Round 15: it is a bound on reading, so the same openings further into a long output cost far less, and are read past.
  assert.equal(parseStatus(`${'x '.repeat(25_000)}${'{cache '.repeat(500)}\nLogged in as user@example.com`)?.email, 'user@example.com')
  // Brackets nested in prose count too. Each was read to its end again, which took seconds here; it stops early now.
  const nested = 20_000
  assert.equal(parseStatus(`${'[a '.repeat(nested)}${']'.repeat(nested)} Logged in as user@example.com`), null)
})

test('a denial and a past marker keep to the sign-out’s own line, with only spaces and tabs between', () => {
  // Round 15 of #134: other whitespace joined a denial to the sign-out, and a past marker still reached across a line.
  const vt = String.fromCharCode(11)
  const ff = String.fromCharCode(12)
  for (const text of [
    `Logged in as a@b.c; you are not${ff}been logged out`,
    `Logged in as a@b.c; you are not${vt}been logged out`,
    'Logged in as a@b.c\nUpdated last\nLogged out.',
    'Logged in as a@b.c\nChecked previously\nLogged out.',
    'Logged in as a@b.c\nSession cached formerly\nSigned out.',
    'Logged in as a@b.c\nToken checked previously\rLogged out.',
    `Logged in as a@b.c\nUpdated last${ff}Logged out.`,
  ]) {
    assert.equal(parseStatus(text), null, JSON.stringify(text))
  }
  // The controls: on its own line, with a space or a tab, each still says the sign-out isn't now.
  assert.equal(parseStatus('Logged in as a@b.c; last logged out yesterday')?.email, 'a@b.c')
  assert.equal(parseStatus('Logged in as a@b.c; you are not\tyet logged out')?.email, 'a@b.c')
})

test('a bracket that closes is data by its whole first element', () => {
  // Round 15 of #134: a record or an array was taken for the whole first element from its opening alone.
  assert.equal(parseStatus('[{"loggedIn":true,"email":"a@b.c"} current account]')?.email, 'a@b.c')
  assert.equal(parseStatus('[[1, 2] tags] Logged in as a@b.c')?.email, 'a@b.c')
  // Data: the first element whole, then the next element, with a comma or without one as NDJSON has it, or the end.
  for (const text of [
    '[{"a":1}, {"loggedIn":true,"email":"a@b.c"}]',
    '[{"a":1}\n{"loggedIn":true,"email":"a@b.c"}]',
    '[[1, 2], {"loggedIn":true,"email":"a@b.c"}]',
    '[[1, 2]\n{"loggedIn":true,"email":"a@b.c"}]',
    '["a", {"loggedIn":true,"email":"a@b.c"}]',
    '[1, {"loggedIn":true,"email":"a@b.c"}]',
    '[{"loggedIn":true,"email":"a@b.c"}]',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
  // Each scalar that closes the array at once is data too, cut, and the sentence after it is read.
  for (const first of ['"a"', '1', '-2.5e3', 'true', 'false', 'null']) {
    assert.equal(parseStatus(`[${first}] Logged in as a@b.c`)?.email, 'a@b.c', first)
  }
})

test('telling an array from its opening is a trade, and this is the side it loses', () => {
  /* Round 15 of #134, recorded rather than fixed: a bracket in prose that never closes and whose first element
     looks whole is taken for data cut short, and holds everything after it. What separates it from an array cut
     short is at the far end of the text, where the scan never gets. */
  for (const text of [
    'Tags: [1, 2\nLogged in as a@b.c',
    'Ports: [8080,\n{"loggedIn":true,"email":"a@b.c"}',
    'Use ["--json", "--text" for machine output\n{"loggedIn":true,"email":"a@b.c"}',
  ]) {
    assert.equal(parseStatus(text), null, text)
  }
})

test('a URL split across two reads is handed out whole (#178)', async () => {
  const child = fakeChild()
  const login = accountWith(child, []).login()
  child.stdout.emit('data', Buffer.from('Open https://example.com/dev'))
  child.stdout.emit('data', Buffer.from('ice?code=42 to sign in\n'))
  assert.equal((await login).url, 'https://example.com/device?code=42')
})

test('a URL with nothing after it is handed out once the command goes quiet (#178)', async (t) => {
  /* The settle timer is unref'd, like the URL timeout, so a stuck sign-in never holds the host open, and this
     fake holds nothing: on Node 22 the loop emptied before the timer fired, and the runner cancelled this test
     and every one after it (CI did, on 7b3461f9). The test holds the loop open, as a real child's pipes would. */
  const hold = setInterval(() => {}, 1_000)
  t.after(() => clearInterval(hold))
  const child = fakeChild()
  const account = new CliAccount(
    { status: { command: 'unused' }, login: { command: 'hd-missing' } },
    'fake-acp' as never,
    () => {},
    undefined,
    // Bounded, so a URL that is never handed out fails in a second rather than at the thirty-second timeout.
    { spawn: (() => child) as never, urlSettleMs: 20, urlTimeoutMs: 1_000 },
  )
  const login = account.login()
  // No line break after it, and the command waits: a URL at the end of what has arrived is still one.
  child.stdout.emit('data', Buffer.from('Open https://example.com/device'))
  assert.equal((await login).url, 'https://example.com/device')
})

test('advice beside a status is not a status: a clause that opens with if says what to do (#178)', () => {
  assert.deepEqual(parseStatus('✓ Logged in as dev@example.com\nIf not logged in, run: agent login'), {
    kind: 'cli',
    label: 'dev@example.com',
    email: 'dev@example.com',
  })
  assert.equal(parseStatus('Logged in as dev@example.com\nIf you are not logged in, run agent login')?.email, 'dev@example.com')
  assert.equal(parseStatus("Logged in as dev@example.com\nIf you aren't signed in, run agent login")?.email, 'dev@example.com')
  assert.equal(parseStatus('Logged in as dev@example.com\nIf you get logged out, run agent login')?.email, 'dev@example.com')
  assert.equal(parseStatus('Logged in as dev@example.com. Run agent logout if you want to be logged out')?.email, 'dev@example.com')
  // The status still decides: advice beside a sign-out leaves it signed out, and advice alone names nobody.
  assert.equal(parseStatus('Not logged in. If not logged in, run agent login'), null)
  assert.equal(parseStatus('If you are not logged in, run agent login'), null)
  assert.equal(parseStatus('You were logged out when the token expired. Logged in as dev@example.com'), null, 'when tells what happened')
})

test('a sign-in command that ignores SIGTERM is killed after a grace, not left running (#178)', async () => {
  const { spawn } = await import('node:child_process')
  let child: import('node:child_process').ChildProcess | undefined
  const script = "process.on('SIGTERM', () => {}); console.log('Open https://example.com/device'); setInterval(() => {}, 1000)"
  const account = new CliAccount(
    { status: { command: 'unused' }, login: { command: process.execPath, args: ['-e', script] } },
    'fake-acp' as never,
    () => {},
    undefined,
    { spawn: ((...args: Parameters<typeof spawn>) => (child = spawn(...args))) as never, killGraceMs: 100 },
  )
  try {
    const start = await account.login()
    const exited = new Promise<string | null>((resolve) => child!.once('exit', (_code, signal) => resolve(signal)))
    await account.cancel(start.loginId)
    const how = await Promise.race([exited, new Promise<string>((resolve) => setTimeout(() => resolve('still running'), 3_000))])
    assert.equal(how, 'SIGKILL')
  } finally {
    child?.kill('SIGKILL')
  }
})

test('a status probe whose binary is missing is signed out with the reason logged, not a rejection (#178)', async () => {
  const logged: unknown[] = []
  const account = new CliAccount(
    { status: { command: '/nonexistent/hd-no-such-cli' }, login: { command: 'unused' } },
    'fake-acp' as never,
    () => {},
    (message, details) => logged.push([message, details]),
  )
  const status = await account.status()
  assert.deepEqual(status.accounts, [])
  assert.equal(status.signInMethods.length, 1, 'sign-in is still offered')
  assert.match(JSON.stringify(logged), /ENOENT/)
})

test('a brace inside quotes in prose hides neither a record nor a sentence after it (#178)', () => {
  // Found by an early round of #134's review; later rounds' scan passes such a brace over, and this pins it.
  assert.equal(parseStatus('[INFO] running "{task"\n{"loggedIn":true,"email":"dev@example.com"}')?.email, 'dev@example.com')
  assert.equal(parseStatus('[INFO] running "{task"\nLogged in as dev@example.com')?.email, 'dev@example.com')
})

/**
 * #1761: the account commands are the row's, not the desk's. A row whose
 * environment moves the agent's home asked, signed in and signed out the
 * default account, because the commands ran with the host's environment; and
 * a row whose install the desk chose asked whichever copy came first on PATH.
 */
test('the account commands run with the row’s own environment (#1761)', async () => {
  const calls = mkdtempSync(join(tmpdir(), 'hd-row-env-'))
  const marker = join(calls, 'logged-out')
  // The row's environment says signed out, refuses a sign-in, and marks the sign-out.
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env: { FAKE_CLI_STATE: 'out', FAKE_CLI_LOGIN: 'silent', FAKE_CLI_TOUCH: marker },
    account: {
      status: { command: FAKE_CLI, args: ['status'] },
      login: { command: FAKE_CLI, args: ['login'] },
      logout: { command: FAKE_CLI, args: ['logout'] },
    },
  })
  await runtime.start()
  try {
    assert.deepEqual((await runtime.getAccount()).accounts, [], 'status asked the row’s account')
    await assert.rejects(runtime.login('cli-browser'), /needs a terminal/, 'sign-in ran in the row’s environment')
    await runtime.logout()
    assert.equal(existsSync(marker), true, 'sign-out ran in the row’s environment')
  } finally {
    await runtime.dispose()
    rmSync(calls, { recursive: true, force: true })
  }
})

test('a command’s own environment still outranks the row’s (#1761)', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    env: { FAKE_CLI_STATE: 'out' },
    account: { status: { command: FAKE_CLI, args: ['status'], env: { FAKE_CLI_STATE: 'in' } } },
  })
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
  } finally {
    await runtime.dispose()
  }
})

test('a registry update restores the account command’s host environment when the new release drops a variable', async (t) => {
  const host = { FAKE_CLI_STATE: 'in' }
  let release = { command: process.execPath, args: [FAKE_AGENT], env: { FAKE_CLI_STATE: 'out' } as Record<string, string>, version: '1.0.0' }
  const runtime = new AcpRuntime({
    id: 'fixture-accounts', name: 'Fixture', command: release.command, args: release.args,
    env: { ...host, ...release.env }, launchBaseEnv: host, resolveLaunch: async () => release,
    account: { status: { command: FAKE_CLI, args: ['status'] } },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.deepEqual((await runtime.getAccount()).accounts, [])
  release = { ...release, version: '2.0.0', env: {} }
  assert.deepEqual(await runtime.checkInstallation(), { changed: true, from: '1.0.0', to: '2.0.0', restarted: true })
  assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
})

/** A copy of the agent under a name nothing on PATH answers to: its ACP side and its account commands, in one file. */
const installedCopy = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-install-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hd-fake-installed-agent')
  writeFileSync(
    path,
    `#!/bin/sh\ncase "$1" in status|login|logout) exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CLI)} "$@";; esac\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGENT)} "$@"\n`,
  )
  chmodSync(path, 0o755)
  return path
}

test('the account commands ask the copy the desk chose to run, not whichever is on PATH (#1761)', async (t) => {
  const copy = installedCopy(t)
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: 'hd-fake-installed-agent',
    resolveLaunch: async () => ({ command: copy, args: [], version: '1.0.0' }),
    account: { status: { command: 'hd-fake-installed-agent', args: ['status'] } },
  })
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
  } finally {
    await runtime.dispose()
  }
})

test('a bridge’s account commands ask the CLI it was pointed at (#1761)', async (t) => {
  const copy = installedCopy(t)
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    executable: { command: 'hd-fake-installed-agent', env: 'HD_FAKE_AGENT_EXECUTABLE' },
    resolveExecutable: async () => ({ path: copy, version: '1.0.0' }),
    account: { status: { command: 'hd-fake-installed-agent', args: ['status'] } },
  })
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
  } finally {
    await runtime.dispose()
  }
})

test('a row run by a launcher keeps its own account commands when the start chose a copy (#1761)', async (t) => {
  // The row's command is the launcher; an account command run by the same
  // launcher is the launcher's, not the agent's, and is left as written.
  const copy = installedCopy(t)
  const runtime = new AcpRuntime({
    id: 'fake-acp',
    name: 'Fake ACP Agent',
    command: process.execPath,
    args: [FAKE_AGENT],
    resolveLaunch: async () => ({ command: copy, args: [], version: '1.0.0' }),
    account: { status: { command: process.execPath, args: [FAKE_CLI, 'status'] } },
  })
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts[0]?.email, 'tester@example.com')
  } finally {
    await runtime.dispose()
  }
})


test('a missing API key refusal offers all declared sign-in methods (#1762)', async () => {
  const ids = ['oauth-personal', 'gemini-api-key', 'vertex-ai', 'gateway']
  const runtime = bare({
    FAKE_ACP_MISSING_API_KEY: '1',
    FAKE_ACP_AUTH_METHODS: JSON.stringify(ids.map(id => ({ id, name: id }))),
  })
  await runtime.start()
  try {
    await assert.rejects(runtime.createSession({ cwd: process.cwd() }), /API key is missing/)
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [])
    assert.equal(status.unchecked, undefined)
    assert.equal(status.refusal, 'Gemini API key is missing or not configured.')
    assert.deepEqual(status.signInMethods.map(method => method.id), ids.map(id => `acp:${id}`))
  } finally {
    await runtime.dispose()
  }
})


test('a session refusal outranks the last CLI status until a fresh status or session succeeds (#1765)', async (t) => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts.length, 1)
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    const refused = await runtime.getAccount()
    assert.deepEqual(refused.accounts, [])
    assert.equal(refused.refusal, 'Authentication required.')
    assert.equal(refused.unasked, true, 'the agent itself was not asked, and may still list an account')
    assert.ok(refused.signInMethods.some(method => method.id === 'cli-browser'))
    // A command that cannot say takes nothing back, however often it is asked.
    const unsure = t.mock.method(CliAccount.prototype, 'status', async () => ({ accounts: [], signInMethods: [], unasked: true }))
    for (let reads = 0; reads < 2; reads++) {
      const still = await runtime.getAccount()
      assert.deepEqual([still.accounts, still.refusal, still.unasked], [[], 'Authentication required.', true])
    }
    assert.equal(unsure.mock.callCount(), 2)
    unsure.mock.restore()
    const probe = t.mock.method(CliAccount.prototype, 'status')
    const asked = await runtime.getAccount()
    assert.equal(asked.accounts.length, 1, 'a subsequent status answer can restore sign-in')
    assert.equal(asked.unasked, undefined)
    assert.equal(probe.mock.callCount(), 1, 'the status answer that restored sign-in is returned to its caller')
    assert.equal((await runtime.getAccount()).refusal, undefined)
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    await runtime.createSession({ cwd: process.cwd() })
    assert.equal((await runtime.getAccount()).accounts.length, 1, 'a successful session clears the refusal')
  } finally {
    await runtime.dispose()
  }
})

test('a delayed status refresh cannot clear a newer identical refusal (#1765)', async (t) => {
  const runtime = make()
  await runtime.start()
  try {
    const signedIn = await runtime.getAccount()
    assert.equal(signedIn.accounts.length, 1)
    const refusal = new Error('Authentication required. Sign in again.')
    runtime.refusedForSignIn(refusal)
    assert.equal((await runtime.getAccount()).refusal, 'Authentication required.')

    let release!: (status: AccountStatus) => void
    const statusReply = new Promise<AccountStatus>(resolve => { release = resolve })
    const statusRead = t.mock.method(CliAccount.prototype, 'status', () => statusReply)
    const pending = runtime.getAccount()
    assert.equal(statusRead.mock.callCount(), 1, 'the refresh has begun')
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    runtime.refusedForSignIn(refusal)
    assert.equal(events.filter(event => event.type === 'account/changed').length, 0,
      'identical refusals still deduplicate notifications')
    release(signedIn)

    const result = await pending
    assert.deepEqual(result.accounts, [], 'the old status cannot restore the rejected account')
    assert.equal(result.refusal, 'Authentication required.')
  } finally {
    await runtime.dispose()
  }
})

test('the first read after a sign-out reports the refusal, not the account the CLI still names (#1765)', async () => {
  // The fake CLI's `status` keeps answering signed in after `logout`, as a
  // real CLI does while its credential file lags the command. The sign-out is
  // a refusal newer than that answer, so the read must not ask the CLI first.
  const runtime = make()
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts.length, 1)
    await runtime.logout()
    const status = await runtime.getAccount()
    assert.deepEqual(status.accounts, [], 'the old account is not reported')
    assert.equal(status.refusal, 'Signed out.')
    assert.ok(status.signInMethods.some(method => method.id === 'cli-browser'), 'the way back in is offered')
  } finally {
    await runtime.dispose()
  }
})

test('a CLI status read overtaken by logout publishes the sign-out on its retry', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const stale = await runtime.getAccount()
  let release!: (value: AccountStatus) => void
  const held = new Promise<AccountStatus>(resolve => { release = resolve })
  const probe = t.mock.method(CliAccount.prototype, 'status', () => held)
  const reading = runtime.getAccount()
  assert.equal(probe.mock.callCount(), 1)
  await runtime.logout()
  release(stale)
  const result = await reading
  assert.equal(result.refusal, 'Signed out.')
  assert.deepEqual(result.accounts, [])
  assert.equal(probe.mock.callCount(), 1)
})

test('a sign-out the CLI refuses leaves no signed-out refusal behind (#1765)', async (t) => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts.length, 1)
    t.mock.method(CliAccount.prototype, 'logout', async () => { throw new Error('keychain refused') })
    await assert.rejects(runtime.logout(), /keychain refused/)
    const status = await runtime.getAccount()
    assert.equal(status.accounts.length, 1, 'the account is still signed in')
    assert.equal(status.refusal, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a refused sign-out puts the refusal bookkeeping back as it found it (#1765)', async (t) => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal((await runtime.getAccount()).accounts.length, 1)
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    assert.equal((await runtime.getAccount()).refusal, 'Authentication required.', 'the refusal was published once')
    t.mock.method(CliAccount.prototype, 'logout', async () => { throw new Error('keychain refused') })
    await assert.rejects(runtime.logout(), /keychain refused/)
    // The refusal had been published already, so the next read asks the CLI
    // again, exactly as it would have had the sign-out never been tried.
    const status = await runtime.getAccount()
    assert.equal(status.accounts.length, 1, 'the CLI is asked again, as before the attempt')
    assert.equal(status.refusal, undefined)
    // And a later refusal is still the newer observation.
    runtime.refusedForSignIn(new Error('Authentication required. Sign in again.'))
    const refused = await runtime.getAccount()
    assert.deepEqual(refused.accounts, [])
    assert.equal(refused.refusal, 'Authentication required.')
  } finally {
    await runtime.dispose()
  }
})

test('an empty identity status offers external sign-in rather than an accountless answer (#1776)', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath,
    args: [FAKE_AGENT], env: { FAKE_ACP_AUTH_METHODS: '[]' },
    identityIsStatus: true, resolveIdentity: () => null,
  })
  await runtime.start()
  try {
    for (const opened of [false, true]) {
      if (opened) await runtime.createSession({ cwd: process.cwd() })
      const status = await runtime.getAccount()
      assert.deepEqual(status.accounts, [])
      assert.equal(status.unchecked, undefined, 'the identity record has answered')
      assert.equal(status.signInMethods[0]?.flow, 'external', 'the empty home needs a sign-in elsewhere')
      assert.ok(status.signInMethods[0]?.description)
      // The UI's SignIn.accounts.test.tsx holds this answer as a literal, since
      // it cannot import this package's build. Keep the two the same.
      assert.deepEqual(status, {
        accounts: [],
        signInMethods: [{
          id: 'external', label: 'Sign in outside HarnessDesk', flow: 'external',
          description: "Sign in using the agent's own application or command line.",
        }],
      })
    }
  } finally {
    await runtime.dispose()
  }
})

test('agent-provided browser descriptions outrank known fallback without changing external methods', async () => {
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE_AGENT],
    env: { FAKE_ACP_AUTH_METHODS: JSON.stringify([{ id: 'business', name: 'Business', description: 'The agent explains this.' }, { id: 'external', name: 'External' }]) },
    authMethodDescriptions: { business: 'Fallback sentence.', external: 'Must not replace the setup note.' },
    authMethodNotes: { external: 'Set up the agent first.' },
  })
  await runtime.start()
  try {
    const methods = (await runtime.getAccount()).signInMethods
    assert.deepEqual(methods, [
      { id: 'acp:business', label: 'Business', flow: 'browser', description: 'The agent explains this.' },
      { id: 'acp:external', label: 'External', flow: 'external', description: 'Set up the agent first.' },
    ])
  } finally { await runtime.dispose() }
})

test('an expired ACP login cannot undo a newer sign-out when its reply arrives later', async (t) => {
  t.mock.method(CliAccount.prototype, 'logout', async () => {})
  const runtime = statusIsRecord(() => DEV, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  let release!: () => void, arrived!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const received = new Promise<void>(resolve => { arrived = resolve })
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', async <T>(method: string, params: unknown, timeout?: number): Promise<T> => {
    const answer = await request<T>(method, params, timeout)
    if (method === 'authenticate') { arrived(); await held }
    return answer
  })
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const started = await runtime.login('acp:device')
    await received
    t.mock.timers.tick(5 * 60_000)
    t.mock.timers.reset()
    const expired = events.find(e => e.type === 'account/loginCompleted' && e.loginId === started.loginId)
    assert.equal(expired?.type === 'account/loginCompleted' && expired.reason, 'wait-expired')
    await runtime.logout()
    const changed = events.filter(e => e.type === 'account/changed').length
    release()
    await until(events, () => events.filter(e => e.type === 'account/changed').length > changed)
    assert.equal((await runtime.getAccount()).refusal, 'Signed out.')
    assert.equal(events.filter(e => e.type === 'account/loginCompleted' && e.loginId === started.loginId).length, 1)
  } finally { t.mock.timers.reset(); release(); await runtime.dispose() }
})

test('cancel removes the expiry timer while preserving the late agent success', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hd-acp-login-cancel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gate = join(dir, 'gate'), log = join(dir, 'log')
  const runtime = bare({ FAKE_ACP_AUTH_GATE: gate, FAKE_ACP_AUTH_LOG: log })
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const started = await runtime.login('acp:device')
    const deadline = Date.now() + 5_000
    while (!existsSync(log)) {
      if (Date.now() > deadline) throw new Error('peer did not receive authenticate')
      await new Promise(resolve => setImmediate(resolve))
    }
    await runtime.cancelLogin(started.loginId)
    t.mock.timers.tick(5 * 60_000)
    t.mock.timers.reset()
    const ended = events.filter(e => e.type === 'account/loginCompleted' && e.loginId === started.loginId)
    assert.equal(ended.length, 1)
    assert.equal(ended[0]?.type === 'account/loginCompleted' && ended[0].error, 'Sign-in was cancelled.')
    const changed = events.filter(e => e.type === 'account/changed').length
    writeFileSync(gate, '')
    await until(events, () => events.filter(e => e.type === 'account/changed').length > changed)
    assert.equal(events.filter(e => e.type === 'account/loginCompleted' && e.loginId === started.loginId).length, 1)
  } finally { t.mock.timers.reset(); await runtime.dispose() }
})

test('an error after wait expiry does not complete the same login twice', async t => {
  const runtime = bare()
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  let reject!: (error: Error) => void
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', <T>(method: string, params: unknown, timeout?: number): Promise<T> =>
    method === 'authenticate' ? new Promise<T>((_resolve, fail) => { reject = fail }) : request<T>(method, params, timeout))
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const started = await runtime.login('acp:device')
    t.mock.timers.tick(5 * 60_000)
    t.mock.timers.reset()
    reject(new Error('fake refusal'))
    await new Promise(resolve => setImmediate(resolve))
    const ended = events.filter(e => e.type === 'account/loginCompleted' && e.loginId === started.loginId)
    assert.equal(ended.length, 1)
    assert.equal(ended[0]?.type === 'account/loginCompleted' && ended[0].reason, 'wait-expired')
  } finally { t.mock.timers.reset(); await runtime.dispose() }
})

test('disposing the agent clears the wait timer', async t => {
  const runtime = bare()
  await runtime.start()
  const schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout
  let waitTimer: ReturnType<typeof setTimeout> | undefined, cleared = false
  t.mock.method(globalThis, 'setTimeout', ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    const timer = schedule(callback, delay, ...args)
    if (delay === 5 * 60_000) waitTimer = timer
    return timer
  }) as typeof setTimeout)
  t.mock.method(globalThis, 'clearTimeout', ((timer?: ReturnType<typeof setTimeout>) => {
    if (timer && timer === waitTimer) cleared = true
    return cancel(timer)
  }) as typeof clearTimeout)
  const request = runtime.connection.request.bind(runtime.connection)
  t.mock.method(runtime.connection, 'request', <T>(method: string, params: unknown, timeout?: number): Promise<T> =>
    method === 'authenticate' ? new Promise<T>(() => {}) : request<T>(method, params, timeout))
  try {
    await runtime.login('acp:device')
    assert.ok(waitTimer)
    await runtime.dispose()
    assert.equal(cleared, true)
  } finally { await runtime.dispose() }
})

test('a delayed identity read cannot restore an account after its session reports a refusal', async t => {
  let complete!: (value: typeof DEV) => void
  const pending = new Promise<typeof DEV>(resolve => { complete = resolve })
  const runtime = statusIsRecord(() => pending)
  t.after(() => runtime.dispose())
  const reading = runtime.getAccount()
  runtime.refusedForSignIn(new Error('Authentication required.'))
  complete(DEV)
  const result = await reading
  assert.equal(result.refusal, 'Authentication required.')
  assert.deepEqual(result.accounts, [])
})

test('a slower identity read keeps the account from a newer completed read', async t => {
  let complete!: (value: typeof DEV) => void
  const delayed = new Promise<typeof DEV>(resolve => { complete = resolve })
  let first = true
  const runtime = statusIsRecord(() => {
    if (!first) return OTHER
    first = false
    return delayed
  })
  t.after(() => runtime.dispose())
  const earlier = runtime.getAccount()
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
  complete(DEV)
  assert.deepEqual((await earlier).accounts, [OTHER])
})

test('an idle account read reports the new provider when it lifts a sign-out before a cached account was refreshed', async t => {
  let current = DEV
  t.mock.method(CliAccount.prototype, 'logout', async () => {})
  const runtime = statusIsRecord(() => current, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.deepEqual((await runtime.getAccount()).accounts, [DEV])
  assert.equal(await runtime.stopForIdle(), true)
  await runtime.logout()
  current = OTHER
  const overlapping = await Promise.all([runtime.getAccount(), runtime.getAccount()])
  for (const status of overlapping) assert.deepEqual(status.accounts, [OTHER])
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER], 'a concurrent read cannot cache the signed-out provider again')
})

test('a restored idle account keeps the new provider across repeated reads after an external sign-in', async t => {
  let current = DEV
  t.mock.method(CliAccount.prototype, 'logout', async () => {})
  const runtime = statusIsRecord(() => current, {}, { logout: { command: FAKE_CLI, args: ['logout'] } })
  t.after(() => runtime.dispose())
  runtime.restoreObservations({ account: { accounts: [DEV], signInMethods: [] } })
  await runtime.logout()
  current = OTHER
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
  assert.deepEqual((await runtime.getAccount()).accounts, [OTHER])
})
