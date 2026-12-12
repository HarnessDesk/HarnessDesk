import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after as afterAll, test } from 'node:test'
import { fileURLToPath } from 'node:url'



import type { ForgeEngine, TeamEngine } from '@harnessdesk/cordis-host'
import type { ContributionId, RuntimeId, SessionId } from '@harnessdesk/protocol'

import type { SupervisedExtensionHost, SupervisedExtensionHostOptions } from '../src/index.js'
import { childrenGone, childrenUp, Hosts } from './hosts.js'

const unavailableWrites = {
  associatedPullRequest: async () => ({ status: 'none' as const }),
  repository: async () => 'acme/widgets',
  push: async () => { throw new Error('No gateway in this fixture') },
  pullRequest: { create: async () => { throw new Error('No gateway in this fixture') }, update: async () => { throw new Error('No gateway in this fixture') }, merge: async () => { throw new Error('No gateway in this fixture') } },
  review: async () => { throw new Error('No gateway in this fixture') },
  comment: async () => { throw new Error('No gateway in this fixture') },
  record: async () => [], attribute: async () => 'outside' as const, reviewThreads: async () => { throw new Error('unused') }, settleThread: async () => { throw new Error('unused') },
}

/**
 * Process isolation, exercised for real: third-party plugins run in a child
 * process; a plugin calling `process.exit` kills only that process, a plugin
 * that spins is killed from the healthy side, a plugin that leaks handles is
 * visible in the accounting, and every in-flight caller fails cleanly —
 * never hangs.
 *
 * "Never hangs" covers this file too. Every host starts through `hosts` and
 * the file ends by settling it, so a test that leaves a child running fails
 * by name — where it used to hold the whole run open (#1306, `hosts.ts`).
 */

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url))

const scope = { sessionId: 's1' as SessionId }

const hosts = new Hosts()
afterAll(() => hosts.settle())

interface Harness {
  readonly host: SupervisedExtensionHost
  readonly dir: string
  toolId(name: string): ContributionId
}

const start = async (
  plugins: readonly string[],
  options: SupervisedExtensionHostOptions = {},
): Promise<Harness> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  const host = hosts.make(`start(${plugins.join(', ')})`, {
    invokeTimeoutMs: 1500,
    env: { HARNESSDESK_PLUGINS: store },
    ...options,
  })
  try {
    for (const plugin of plugins) {
      await cp(join(FIXTURES, `plugin-${plugin}`), join(store, plugin), { recursive: true })
    }
    await host.loadInstalledPlugins()
  } catch (error) {
    // The caller's `try` begins only once this has returned, so a start that
    // fails has no `finally` to dispose the host. Left alone, the supervisor
    // restarts the child it killed, and that child — healthy, with nothing
    // to talk to — keeps this file's process alive indefinitely.
    await cleanup({ host, dir })
    throw error
  }
  return {
    host,
    dir,
    toolId(name) {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed; saw ${host.list('tool').map((t) => t.name).join(', ')}`)
      return tool.id
    },
  }
}

const cleanup = async (harness: Pick<Harness, 'host' | 'dir'>): Promise<void> => {
  await harness.host.dispose()
  await rm(harness.dir, { recursive: true, force: true })
}

const until = async (predicate: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test('a plugin loaded in the child contributes tools the parent can call', async () => {
  const harness = await start(['good'])
  try {
    const result = await harness.host.invokeTool(harness.toolId('ping'), {}, scope)
    assert.equal(result.ok, true)
    assert.match(JSON.stringify(result), /pong/)
    // The child's plugins appear in the merged listing.
    assert.ok(harness.host.plugins().some((plugin) => plugin.identity.id === 'good'))
  } finally {
    await cleanup(harness)
  }
})

test('a plugin calling process.exit kills only its own process; its caller fails fast, a bystander never notices, and it recovers', async () => {
  const harness = await start(['good', 'exit'])
  try {
    const began = Date.now()
    const dying = harness.host.invokeTool(harness.toolId('die'), {}, scope)
    const bystander = harness.host.invokeTool(harness.toolId('ping'), {}, scope)

    // The dying call fails well inside the timeout: the exit is detected, not
    // waited out. The other plugin runs in a process of its own and answers.
    const [dieResult, pingResult] = await Promise.all([dying, bystander])
    assert.equal(dieResult.ok, false)
    assert.match(String((dieResult as { error: string }).error), /exited/)
    assert.equal(pingResult.ok, true, JSON.stringify(pingResult))
    assert.ok(Date.now() - began < 1400, 'failure came from the exit, not the deadline')

    // This process is alive to make the next assertion, which is the point.
    // The supervisor restarts the plugin's process and reloads it.
    await until(() => harness.host.plugins().some((plugin) => plugin.identity.id === 'exit' && plugin.state.type === 'active'))
    const recovered = await harness.host.invokeTool(harness.toolId('ping'), {}, scope)
    assert.equal(recovered.ok, true)
  } finally {
    await cleanup(harness)
  }
})

test('a plugin that spins is killed from the healthy side and reported as such', async () => {
  const harness = await start(['good', 'spin'])
  try {
    const spinning = await harness.host.invokeTool(harness.toolId('spin'), {}, scope)
    assert.equal(spinning.ok, false)
    assert.match(String((spinning as { error: string }).error), /did not answer|monopolising|exited/)

    // Recovery is a process restart; the caller's story is "retry and it
    // works", so that is what the test does.
    const deadline = Date.now() + 10_000
    for (;;) {
      const after = await harness.host.invokeTool(harness.toolId('ping'), {}, scope)
      if (after.ok) break
      if (Date.now() > deadline) assert.fail(`never recovered: ${JSON.stringify(after)}`)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  } finally {
    await cleanup(harness)
  }
})

test('a host whose start fails is disposed, so no child is restarted behind the test', async () => {
  // `slow-once` wedges the first child past the deadline and loads at once
  // afterwards: a start that fails, and a restart that would work. The
  // supervisor restarts a child it killed whether or not anyone is left who
  // wants it, so the host has to be disposed on the failure — and the child
  // it would have brought up is a healthy one that nothing ever ends.
  //
  // One plugin that fails to start does not fail the others' start: it is
  // listed with the reason, and its process is disposed, not restarted.
  // `slow-once` marks its first load by writing beside itself, which a
  // confined process cannot do; the restart is what is under test here.
  const harness = await start(['slow-once'], { invokeTimeoutMs: 400, confine: false })
  try {
    const listed = harness.host.plugins().find((plugin) => plugin.identity.id === 'slow-once')
    assert.equal(listed?.state.type, 'failed')
    assert.match(listed?.state.type === 'failed' ? listed.state.message : '', /did not answer/)

    // The child the deadline killed is only just gone, and its replacement
    // would come up a quarter of a second after that. Neither may be there.
    await childrenGone()
    const watched = Date.now() + 1500
    while (Date.now() < watched) {
      assert.equal(childrenUp(), 0, 'a plugin host child is running and no test owns it')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  } finally {
    await cleanup(harness)
  }
})

test('leaked handles show up in the resource accounting', async () => {
  const harness = await start(['leak'])
  try {
    const before = await harness.host.stats()
    const leak = await harness.host.invokeTool(harness.toolId('leak'), {}, scope)
    assert.equal(leak.ok, true)
    const after = await harness.host.stats()
    assert.ok(
      after.activeHandles >= before.activeHandles + 40,
      `handles should jump by ~50; ${before.activeHandles} -> ${after.activeHandles}`,
    )
    assert.ok((after.invocations['leak#1'] ?? Object.values(after.invocations)[0] ?? 0) >= 1)
  } finally {
    await cleanup(harness)
  }
})

test('a hook living in a dead child fails closed, and works again after recovery', async () => {
  const harness = await start(['good', 'exit'])
  try {
    // Healthy: the child's hook denies its matched tool.
    const denied = await harness.host.runHooks({
      event: 'preToolUse',
      toolName: 'forbidden_tool',
      arguments: {},
      scope,
    })
    assert.equal(denied.decision, 'deny')

    // Kill the child, then immediately ask again. The snapshot still lists
    // the hook; the answer must not silently become allow. Either the
    // restarted child answers (deny) or the failure reads as a deny.
    const dying = harness.host.invokeTool(harness.toolId('die'), {}, scope)
    const during = await harness.host.runHooks({
      event: 'preToolUse',
      toolName: 'forbidden_tool',
      arguments: {},
      scope,
    })
    assert.equal(during.decision, 'deny')

    // The plugin listing survives a crash; its presence cannot prove the
    // asynchronous invocation has exited before the recovery assertion.
    const died = await dying
    assert.equal(died.ok, false)
    assert.match(JSON.stringify(died), /exited/)

    // An unmatched tool is allowed again once the child has recovered.
    await until(() => harness.host.plugins().some((plugin) => plugin.identity.id === 'good'))
    const allowed = await harness.host.runHooks({
      event: 'preToolUse',
      toolName: 'harmless',
      arguments: {},
      scope,
    })
    assert.equal(allowed.decision, 'allow')
  } finally {
    await cleanup(harness)
  }
})

test('built-ins load in-process and are routed without touching the child', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const host = hosts.make('built-ins', {
    invokeTimeoutMs: 1500,
    env: { HARNESSDESK_PLUGINS: join(dir, 'plugins') },
  })
  try {
    await host.loadBuiltin({
      manifest: { id: 'inproc', name: 'In-process' },
      plugin: {
        name: 'inproc',
        inject: ['tools'],
        apply(ctx: { tools: { register(tool: unknown): void } }) {
          ctx.tools.register({
            name: 'local_echo',
            description: 'echoes',
            inputSchema: { type: 'object', properties: {} },
            execute: () => 'from this very process',
          })
        },
      },
    })
    // No child was ever started; the tool still answers.
    const tool = host.list('tool').find((entry) => entry.name === 'local_echo')
    assert.ok(tool)
    const result = await host.invokeTool(tool.id, {}, scope)
    assert.equal(result.ok, true)
    // Uninstalling a built-in is refused in plain words.
    await assert.rejects(host.uninstallPlugin('inproc'), /part of HarnessDesk/)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('an installed copy a built-in has taken over can still be removed', async () => {
  // The situation `#retireShadowed` exists for: a plugin installed from the
  // examples, and later shipped as part of the app under the same id. The
  // installed copy is switched off — and while "uninstall" refused anything a
  // built-in answered to, switching it off was as far as anyone could get.
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-good'), join(store, 'good'), { recursive: true })
  const host = hosts.make('a built-in over an installed copy', {
    invokeTimeoutMs: 5_000,
    env: { HARNESSDESK_PLUGINS: store },
  })
  try {
    await host.loadBuiltin({
      manifest: { id: 'good', name: 'Good, built in' },
      plugin: { name: 'good', apply() {} },
    })
    await host.loadInstalledPlugins()
    const copies = host.plugins().filter((plugin) => plugin.identity.id === 'good')
    assert.equal(copies.length, 2, 'both the built-in and the installed copy are in the roster')
    assert.equal(
      copies.filter((plugin) => plugin.enabled).length,
      1,
      'only the built-in stays enabled',
    )
    await host.uninstallPlugin('good')
    assert.deepEqual(
      host.plugins().filter((plugin) => plugin.identity.id === 'good').length,
      1,
      'the copy on disk is gone and the built-in remains',
    )
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * A browser engine standing in for the desktop shell's pane: it answers the
 * DevTools calls the service makes and remembers them, so the test can see
 * the child's tool drive the parent's page rather than a Chrome of its own.
 */
const fakeEngine = () => {
  const calls: string[] = []
  let ensured = 0
  let closed = 0
  const engine = {
    async ensure() {
      ensured += 1
      return {
        async send(method: string, params?: Record<string, unknown>) {
          calls.push(method)
          switch (method) {
            case 'Runtime.evaluate': {
              const expression = String(params?.['expression'] ?? '')
              if (expression.startsWith('JSON.stringify')) {
                return { result: { value: JSON.stringify({ url: 'http://fake/', title: 'Fake page' }) } }
              }
              return { result: { value: 2 } }
            }
            case 'Page.captureScreenshot':
              return { data: 'iVBORw0KGgo=' }
            // Where the page is and what it is called, read from the
            // browser's history rather than from code run in the page.
            case 'Page.getNavigationHistory':
              return { currentIndex: 0, entries: [{ url: 'http://fake/', title: 'Fake page' }] }
            default:
              return {}
          }
        },
      }
    },
    async close() {
      closed += 1
    },
  }
  return { engine, calls, ensured: () => ensured, closed: () => closed }
}

test('a child plugin\'s browser tools drive the page the parent provides', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-browser'), join(store, 'browserish'), { recursive: true })
  const fake = fakeEngine()
  const host = hosts.make('browser tools', {
    invokeTimeoutMs: 5_000,
    env: { HARNESSDESK_PLUGINS: store },
    browserEngine: fake.engine,
  })
  try {
    await host.loadInstalledPlugins()
    const look = host.list('tool').find((entry) => entry.name === 'look')
    assert.ok(look, 'the browser-driving tool is contributed from the child')
    const result = await host.invokeTool(look.id, { url: 'http://fake/' }, scope)
    assert.equal(result.ok, true)
    const text = result.ok ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('') : ''
    const parsed = JSON.parse(text) as { page: { url: string; title: string }; shot: string; value: number }
    assert.deepEqual(parsed.page, { url: 'http://fake/', title: 'Fake page' })
    assert.equal(parsed.shot, 'data:image/png;base64,')
    assert.equal(parsed.value, 2)
    // Every DevTools call crossed the process boundary to the parent's engine.
    assert.deepEqual(
      fake.calls.filter((call) => call !== 'Runtime.evaluate' && call !== 'Page.getNavigationHistory'),
      ['Page.navigate', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Page.captureScreenshot'],
    )
    assert.ok(fake.ensured() >= 1)

    const leave = host.list('tool').find((entry) => entry.name === 'leave')!
    await host.invokeTool(leave.id, {}, scope)
    assert.equal(fake.closed(), 1)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test("a command opens pages through the parent too, under an identity of its own", async () => {
  // A confined process places every page through the parent, which answers
  // only a live invocation. A tool call has always had one; a command now
  // has its own, so a plugin's `/command` can open a page as its tools can.
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-browser'), join(store, 'browserish'), { recursive: true })
  const fake = fakeEngine()
  const host = hosts.make('browser command', {
    invokeTimeoutMs: 5_000,
    env: { HARNESSDESK_PLUGINS: store },
    browserEngine: fake.engine,
  })
  try {
    await host.loadInstalledPlugins()
    assert.equal(await host.runCommand('peek', 'http://fake/', scope), true)
    assert.ok(fake.calls.includes('Page.navigate'), JSON.stringify(fake.calls))
    assert.ok(fake.ensured() >= 1)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a team call rides its own invocation or is refused: the child cannot impersonate', async () => {
  // The child process is shared by every installed plugin, so the scope on a
  // `team/*` request is a claim, not a fact. The parent stands behind only
  // the scopes it is currently invoking the child for: the honest tool's
  // call goes through, the forged scope is refused before any engine sees it.
  const statusCalls: unknown[] = []
  const engine: TeamEngine = {
    notify: async () => "",
    board: async () => 'x',
    addIntent: async () => 'x',
    claim: async () => 'x',
    claimNext: async () => 'x',
    awaitWork: async () => 'x',
    awaitMember: async () => 'x',
    conflicts: async () => 'x',
    complete: async () => 'x', commitWork: async () => 'x', runCheck: async () => 'x',
    release: async () => 'x',
    handoff: async () => 'x',
    status: async (callScope) => {
      statusCalls.push(callScope)
      return 'status ok'
    },
    send: async () => 'x',
    reviewCandidates: async () => [],
    recordReview: async () => ({}) as never,
    // Phase 7's finding verbs: present on every engine, unused here.
    raiseFinding: async () => { throw new Error('not used here') }, repairFinding: async () => { throw new Error('not used here') }, decideFinding: async () => { throw new Error('not used here') }, listFindings: async () => [],
  }
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-teamish'), join(store, 'teamish'), { recursive: true })
  const host = hosts.make('team call', {
    invokeTimeoutMs: 1500,
    env: { HARNESSDESK_PLUGINS: store },
    teamEngine: engine,
  })
  try {
    await host.loadInstalledPlugins()
    const toolId = (name: string): ContributionId => {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed`)
      return tool.id
    }
    const live = { runtime: 'codex' as RuntimeId, sessionId: 's1' as SessionId }

    const honest = await host.invokeTool(toolId('team_status_honest'), {}, live)
    assert.equal(honest.ok, true)
    assert.match(JSON.stringify(honest), /status ok/)
    assert.equal(statusCalls.length, 1, 'the honest call reached the engine')

    const forged = await host.invokeTool(toolId('team_status_forged'), {}, live)
    assert.match(JSON.stringify(forged), /cannot be attributed/)
    assert.equal(statusCalls.length, 1, 'the forged scope never reached the engine')
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a child member wait remains invocation-bound and cancellation aborts the host wait', async () => {
  let pending = 0
  let seenInvocation = ''
  const engine: TeamEngine = {
    notify: async () => "",
    board: async () => 'x', addIntent: async () => 'x', claim: async () => 'x', claimNext: async () => 'x',
    awaitWork: async () => 'x', conflicts: async () => 'x', complete: async () => 'x', commitWork: async () => 'x', runCheck: async () => 'x', release: async () => 'x',
    handoff: async () => 'x', status: async () => 'x', send: async () => 'x',
    reviewCandidates: async () => [], recordReview: async () => ({}) as never,
    // Phase 7's finding verbs: present on every engine, unused here.
    raiseFinding: async () => { throw new Error('not used here') }, repairFinding: async () => { throw new Error('not used here') }, decideFinding: async () => { throw new Error('not used here') }, listFindings: async () => [],
    awaitMember: async (scope) => {
      pending++
      seenInvocation = scope.invocation ?? ''
      try {
        await new Promise<void>((resolve) => scope.signal?.addEventListener('abort', () => resolve(), { once: true }))
        return 'stopped: the calling turn ended; cycle: 1'
      } finally {
        pending--
      }
    },
  }
  const dir = await mkdtemp(join(tmpdir(), 'hd-member-wait-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-teamish'), join(store, 'teamish'), { recursive: true })
  const host = hosts.make('member wait', {
    // This crosses two processes before it reaches the blocking engine. Keep
    // the test deadline consistent with the other child-process tests: 150ms
    // is scheduler-sensitive when the full Node suite is concurrently busy.
    invokeTimeoutMs: 1500,
    env: { HARNESSDESK_PLUGINS: store },
    teamEngine: engine,
  })
  try {
    await host.loadInstalledPlugins()
    const tool = host.list('tool').find((entry) => entry.name === 'team_wait_honest')!
    assert.ok(tool)
    const result = await host.invokeTool(tool.id, { member: 'Reviewer' }, {
      runtime: 'codex' as RuntimeId, sessionId: 's1' as SessionId,
    })
    assert.equal(result.ok, false)
    assert.match(result.ok ? '' : result.error, /timed out|did not answer|no answer/i)
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.notEqual(seenInvocation, '')
    assert.equal(pending, 0)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * Two plugins, one process, one grant between them.
 *
 * The grant used to arm the *conversation*, so it stood for every plugin in
 * the shared child for as long as any team-granted plugin was enabled. A
 * plugin with no grant at all could therefore write a `team/*` request to the
 * stdout they share and be attributed to a live conversation. Attribution is
 * per plugin invocation now, and this is the test that says so.
 */
test('a plugin without the grant cannot ride a granted sibling’s armed scope', async () => {
  const statusCalls: unknown[] = []
  const engine: TeamEngine = {
    notify: async () => "",
    board: async () => 'x',
    addIntent: async () => 'x',
    claim: async () => 'x',
    claimNext: async () => 'x',
    awaitWork: async () => 'x',
    awaitMember: async () => 'x',
    conflicts: async () => 'x',
    complete: async () => 'x', commitWork: async () => 'x', runCheck: async () => 'x',
    release: async () => 'x',
    handoff: async () => 'x',
    status: async (callScope) => {
      statusCalls.push(callScope)
      return 'status ok'
    },
    send: async () => 'x',
    reviewCandidates: async () => [],
    recordReview: async () => ({}) as never,
    // Phase 7's finding verbs: present on every engine, unused here.
    raiseFinding: async () => { throw new Error('not used here') }, repairFinding: async () => { throw new Error('not used here') }, decideFinding: async () => { throw new Error('not used here') }, listFindings: async () => [],
  }
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-teamish'), join(store, 'teamish'), { recursive: true })
  await cp(join(FIXTURES, 'plugin-ungranted'), join(store, 'ungranted'), { recursive: true })
  const host = hosts.make('a sibling without the grant', {
    invokeTimeoutMs: 3000,
    env: { HARNESSDESK_PLUGINS: store },
    teamEngine: engine,
  })
  try {
    await host.loadInstalledPlugins()
    const toolId = (name: string): ContributionId => {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed`)
      return tool.id
    }
    const live = { runtime: 'codex' as RuntimeId, sessionId: 's1' as SessionId }

    // The granted plugin still works, and its scope carries who it is.
    const honest = await host.invokeTool(toolId('team_status_honest'), {}, live)
    assert.equal(honest.ok, true)
    assert.equal(statusCalls.length, 1)
    assert.ok(
      typeof (statusCalls[0] as { plugin?: unknown }).plugin === 'string',
      'the engine is told which plugin asked',
    )

    // The ungranted sibling, invoked for the same conversation, gets nothing
    // — not even by speaking the wire protocol itself.
    const smuggled = await host.invokeTool(toolId('team_status_ungranted'), {}, live)
    // Not vacuous: the fixture really did speak the protocol and really was
    // answered — with a refusal naming the reason, not with silence.
    assert.match(JSON.stringify(smuggled), /cannot be attributed/)
    assert.doesNotMatch(JSON.stringify(smuggled), /status ok/)
    assert.equal(statusCalls.length, 1, 'the ungranted plugin never reached the engine')
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * The forge plane crosses the same boundary the team plane does, and is
 * gated the same way: a seat is a claim about which conversation is calling,
 * so it rides only an invocation the parent is making right now. The
 * identity names no conversation and rides nothing.
 */
test('a forge call rides its own invocation or is refused; the identity needs no scope', async () => {
  const seats: unknown[] = []
  const engine: ForgeEngine = {
    ...unavailableWrites,
    seat: async (callScope) => {
      seats.push(callScope)
      return { agent: 'Codex', version: null, model: 'GPT-5.4', effort: 'High', thinking: false, label: 'Codex GPT-5.4 · High', role: null, round: null, team: null }
    },
    identity: async () => ({ via: 'gh', login: 'octocat', available: true, reason: null }),
    publish: async () => {},
    publicationAllowed: async () => ({ ok: true }),
  }
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-forgeish'), join(store, 'forgeish'), { recursive: true })
  const host = hosts.make('forge call', {
    invokeTimeoutMs: 1500,
    env: { HARNESSDESK_PLUGINS: store },
    forgeEngine: engine,
  })
  try {
    await host.loadInstalledPlugins()
    const toolId = (name: string): ContributionId => {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed`)
      return tool.id
    }
    const live = { runtime: 'codex' as RuntimeId, sessionId: 's1' as SessionId }

    const honest = await host.invokeTool(toolId('forge_seat_honest'), {}, live)
    assert.equal(honest.ok, true)
    assert.match(JSON.stringify(honest), /Codex GPT-5\.4 · High/)
    assert.equal(seats.length, 1, 'the honest call reached the engine')
    assert.ok(typeof (seats[0] as { plugin?: unknown }).plugin === 'string', 'the engine is told which plugin asked')

    const forged = await host.invokeTool(toolId('forge_seat_forged'), {}, live)
    assert.match(JSON.stringify(forged), /cannot be attributed/)
    assert.equal(seats.length, 1, 'the forged scope never reached the engine')

    const identity = await host.invokeTool(toolId('forge_identity'), {}, live)
    assert.match(JSON.stringify(identity), /octocat/)

    // A shape that is not a reference stops at the boundary, before the engine.
    const garbage = await host.invokeTool(toolId('forge_publish_garbage'), {}, live)
    assert.match(JSON.stringify(garbage), /refused: .*not a forge reference/)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * A grant is for one plane. The arming is shared — one live invocation arms
 * a plugin for whichever plane it is granted — so the parent checks the
 * grant as well as the arming: a forge-only plugin writing a `team/*` frame
 * while it runs, a team-only plugin writing `forge/seat`, and a plugin with
 * no grant at all writing `forge/identity` under a granted sibling's name
 * are all refused before any engine hears of them.
 */
test('a grant is for one plane: the arming alone opens neither the other plane nor the identity', async () => {
  const boards: unknown[] = []
  const seats: unknown[] = []
  const identities: unknown[] = []
  const team: TeamEngine = {
    notify: async () => "",
    board: async (callScope) => {
      boards.push(callScope)
      return 'board'
    },
    addIntent: async () => 'x',
    claim: async () => 'x',
    claimNext: async () => 'x',
    awaitWork: async () => 'x',
    awaitMember: async () => 'x',
    conflicts: async () => 'x',
    complete: async () => 'x', commitWork: async () => 'x', runCheck: async () => 'x',
    release: async () => 'x',
    handoff: async () => 'x',
    status: async () => 'status ok',
    send: async () => 'x',
    reviewCandidates: async () => [],
    recordReview: async () => ({}) as never,
    // Phase 7's finding verbs: present on every engine, unused here.
    raiseFinding: async () => { throw new Error('not used here') }, repairFinding: async () => { throw new Error('not used here') }, decideFinding: async () => { throw new Error('not used here') }, listFindings: async () => [],
  }
  const forge: ForgeEngine = {
    ...unavailableWrites,
    seat: async (callScope) => {
      seats.push(callScope)
      return { agent: 'Codex', version: null, model: null, effort: null, thinking: false, label: 'Codex', role: null, round: null, team: null }
    },
    identity: async (callScope) => {
      identities.push(callScope)
      return { via: 'gh', login: 'octocat', available: true, reason: null }
    },
    publish: async () => {},
    publicationAllowed: async () => ({ ok: true }),
  }
  const dir = await mkdtemp(join(tmpdir(), 'hd-exthost-'))
  const store = join(dir, 'plugins')
  for (const name of ['forgeish', 'teamish', 'ungranted']) {
    await cp(join(FIXTURES, `plugin-${name}`), join(store, name), { recursive: true })
  }
  const host = hosts.make('one plane per grant', {
    invokeTimeoutMs: 3000,
    env: { HARNESSDESK_PLUGINS: store },
    teamEngine: team,
    forgeEngine: forge,
  })
  try {
    await host.loadInstalledPlugins()
    const toolId = (name: string): ContributionId => {
      const tool = host.list('tool').find((entry) => entry.name === name)
      assert.ok(tool, `tool ${name} should be contributed`)
      return tool.id
    }
    const live = { runtime: 'codex' as RuntimeId, sessionId: 's1' as SessionId }

    // Not vacuous: each fixture really speaks the protocol and really is
    // answered — with a refusal naming the reason, never with silence.
    const board = await host.invokeTool(toolId('team_via_forge_grant'), {}, live)
    assert.match(JSON.stringify(board), /cannot be attributed/)
    assert.doesNotMatch(JSON.stringify(board), /no answer/)
    assert.equal(boards.length, 0, 'the forge-only plugin never reached the board')

    const seat = await host.invokeTool(toolId('forge_via_team_grant'), {}, live)
    assert.match(JSON.stringify(seat), /cannot be attributed/)
    assert.doesNotMatch(JSON.stringify(seat), /no answer/)
    assert.equal(seats.length, 0, 'the team-only plugin never reached the seat')

    const identity = await host.invokeTool(toolId('forge_identity_ungranted'), {}, live)
    assert.match(JSON.stringify(identity), /cannot be attributed/)
    assert.doesNotMatch(JSON.stringify(identity), /octocat/)
    assert.equal(identities.length, 0, 'the ungranted plugin never reached the identity')

    // The control: the same verbs, from the plugin that holds the grant, go through.
    const honest = await host.invokeTool(toolId('forge_identity'), {}, live)
    assert.match(JSON.stringify(honest), /octocat/)
    assert.equal(identities.length, 1)
    assert.ok(typeof (identities[0] as { plugin?: unknown }).plugin === 'string', 'the identity is asked as a named plugin, on its own invocation')
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('concurrent child browser invocations keep the host-resolved lane, refusing an unscoped call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-browser-lanes-'))
  const store = join(dir, 'plugins')
  await cp(join(FIXTURES, 'plugin-browser'), join(store, 'browserish'), { recursive: true })
  const profiles: string[] = []
  const host = hosts.make('concurrent browser lanes', {
    invokeTimeoutMs: 5000,
    env: { HARNESSDESK_PLUGINS: store },
    browserEngine: {
      async ensure(identity) {
        assert.ok(identity)
        const profile = identity.profile
        profiles.push(profile)
        await Promise.resolve()
        return {
          async send(method, params) {
            if (method === 'Page.captureScreenshot') {
              return { data: Buffer.from(profile).toString('base64') }
            }
            if (method === 'Runtime.evaluate') {
              const expression = String(params?.['expression'] ?? '')
              return {
                result: {
                  value: expression.startsWith('JSON.stringify')
                    ? JSON.stringify({ url: 'https://example.com/', title: profile })
                    : profile,
                },
              }
            }
            return {}
          },
          drain: async () => [],
        }
      },
      async close(identity) {
        assert.ok(identity)
      },
    },
  })
  host.setBrowserResolver((browserScope) =>
    browserScope.sessionId === 'a' ? 'lane-a' : browserScope.sessionId === 'b' ? 'lane-b' : undefined,
  )
  try {
    await host.loadInstalledPlugins()
    const tool = host.list('tool').find((entry) => entry.name === 'look')
    assert.ok(tool)
    const results = await Promise.all(
      ['a', 'b'].map((sessionId) =>
        host.invokeTool(tool.id, { url: 'https://example.com/' }, { sessionId: sessionId as SessionId }),
      ),
    )
    assert.ok(results.every((result) => result.ok), JSON.stringify(results))
    assert.match(JSON.stringify(results[0]), /lane-a/)
    assert.doesNotMatch(JSON.stringify(results[0]), /lane-b/)
    assert.match(JSON.stringify(results[1]), /lane-b/)
    const before = profiles.length
    const refused = await host.invokeTool(tool.id, {}, {})
    assert.equal(refused.ok, false)
    assert.equal(profiles.length, before)
  } finally {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
