import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { statSync } from 'node:fs'
import { connect, Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { contributionId, GLOBAL_SCOPE, pluginInstanceId, scopeApplies, sessionId, type CapabilityRegistry, type ScopeQuery, type ToolContribution, type ToolResult } from '@harnessdesk/protocol'

import { toolSocketPath } from '../src/bootstrap.js'
import { invokeForBridge, toolGatewayListens, toolPurposes, ToolGateway } from '../src/tool-gateway.js'

/**
 * The gateway's half of caller scoping: a `caller` token on `tools/invoke`
 * reaches the backend, and its absence reaches the backend as its absence.
 * The token's meaning lives in the wiring's map; the gateway only carries it
 * — but if it dropped it here, no map could help.
 */

/**
 * A directory short enough to hold a unix socket.
 *
 * `sun_path` is 104 bytes on macOS and 108 on Linux, and the path is the
 * whole address — so a long `TMPDIR` (a sandbox, a CI workspace, an agent's
 * scratch directory) makes `bind` fail on a name the test composed itself.
 * It does not fail as a refused test: the process dies inside the runtime
 * with a native assertion and the runner reports the file as failed with no
 * failing test in it, which is a long afternoon for whoever meets it. So the
 * test asks for a short home when its own temp directory is too long.
 */
const socketHome = (): string => {
  const room = 104 - '/hd-gateway-XXXXXX/tools.sock'.length
  const preferred = tmpdir()
  return preferred.length <= room ? preferred : '/tmp'
}

const invokeOver = async (
  request: object,
): Promise<{ caller: string | undefined; reply: unknown }> => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  let seen: string | undefined = 'never-called'
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [],
    invokeByName: async (_namespace, _name, _args, caller): Promise<ToolResult> => {
      seen = caller
      return { ok: true, content: [{ type: 'text', text: 'done' }] }
    },
  })
  gateway.start()
  try {
    const reply = await new Promise<unknown>((resolve, reject) => {
      const socket = connect(socketPath, () => {
        socket.write(`${JSON.stringify({ id: 1, method: 'tools/invoke', params: request })}\n`)
      })
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        const line = buffer.indexOf('\n')
        if (line === -1) return
        socket.end()
        resolve(JSON.parse(buffer.slice(0, line)))
      })
      socket.on('error', reject)
      setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
    })
    return { caller: seen, reply }
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
}

test('the socket is its owner\'s alone from the moment it exists, and the umask is left as it was', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const gateway = new ToolGateway(socketPath, { listTools: () => [], invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }) })
  const before = process.umask(0o002)
  try {
    gateway.start()
    assert.equal(statSync(socketPath).mode & 0o777, 0o600)
    assert.equal(process.umask(), 0o002)
  } finally {
    process.umask(before)
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a tool socket path at the platform byte limit stays under the desk home', { skip: process.platform === 'win32' }, () => {
  const limit = process.platform === 'linux' ? 107 : 103
  const stateDir = `/tmp/${'a'.repeat(limit - '/tmp//run/tools.sock'.length)}`
  assert.equal(toolSocketPath(stateDir), join(stateDir, 'run', 'tools.sock'))
})

/** Every listen fails the way the system reports it: an `error` event, after `listen` has returned. */
const failListen = (t: TestContext, code: string): Error => {
  const error = Object.assign(new Error(`listen ${code}`), { code })
  t.mock.method(Server.prototype, 'listen', function (this: Server) {
    // Let the assertion report a missing rejection without crashing the runner.
    if (this.listenerCount('error') === 0) this.once('error', () => {})
    process.nextTick(() => this.emit('error', error))
    return this
  })
  return error
}
const silentBackend = { listTools: () => [], invokeByName: async () => ({ ok: true as const, content: [] }) }

/** The socket path of a desk whose home and TMPDIR are both too long. */
const longSocketPath = async (t: TestContext): Promise<string> => {
  const dir = await mkdtemp('/tmp/hd-gateway-')
  const previous = process.env['TMPDIR']
  process.env['TMPDIR'] = join(dir, 'é'.repeat(40))
  t.after(async () => {
    if (previous === undefined) delete process.env['TMPDIR']
    else process.env['TMPDIR'] = previous
    await rm(dir, { recursive: true, force: true })
  })
  const socketPath = toolSocketPath(join(dir, 'é'.repeat(40), 'home'))
  assert.equal(dirname(socketPath), process.env['TMPDIR'])
  return socketPath
}

for (const code of ['EINVAL', 'ENAMETOOLONG']) {
  test(`startup says the tool socket path is too long when listening fails with ${code}`, { skip: process.platform === 'win32' }, async t => {
    const socketPath = await longSocketPath(t)
    const error = failListen(t, code)
    const gateway = new ToolGateway(socketPath, silentBackend)
    await assert.rejects(async () => gateway.start(), { message: /tool socket path is too long.*Shorten HARNESSDESK_HOME or TMPDIR/, cause: error })
  })
}

test('a long tool socket path that the system accepts is not refused', { skip: process.platform === 'win32' }, async t => {
  const socketPath = await longSocketPath(t)
  t.mock.method(Server.prototype, 'listen', function (this: Server, _path: string, listening?: () => void) {
    if (listening) process.nextTick(listening)
    return this
  })
  const gateway = new ToolGateway(socketPath, silentBackend)
  await gateway.start()
  await gateway.stop()
})

test('startup rejects any other tool socket listen error as it is', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const code of ['EACCES', 'EINVAL']) {
    const error = failListen(t, code)
    const gateway = new ToolGateway(join(dir, 'tools.sock'), silentBackend)
    await assert.rejects(async () => gateway.start(), { message: `The tool socket could not listen. listen ${code}`, cause: error })
    t.mock.restoreAll()
  }
})

test('a caller token on tools/invoke reaches the backend', async () => {
  const { caller } = await invokeOver({
    namespace: 'test',
    name: 'ping',
    args: {},
    caller: 'token-123',
  })
  assert.equal(caller, 'token-123')
})

test('a bridge without a token is simply unscoped — never refused', async () => {
  const { caller, reply } = await invokeOver({ namespace: 'test', name: 'ping', args: {} })
  assert.equal(caller, undefined)
  assert.deepEqual(
    (reply as { result?: { ok?: boolean } }).result?.ok,
    true,
    'the old bridge shape still invokes',
  )
})

test('a malformed caller is refused before reaching the tokenless path', async () => {
  for (const malformed of [42, null]) {
    const { caller, reply } = await invokeOver({ namespace: 'test', name: 'ping', args: {}, caller: malformed })
    assert.equal(caller, 'never-called')
    assert.match((reply as { error?: { message?: string } }).error?.message ?? '', /caller token/i)
  }
})

test('a caller token on tools/list reaches the backend too, so a per-Seat listing can be scoped', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  let seen: string | undefined = 'never-called'
  const gateway = new ToolGateway(socketPath, {
    listTools: (caller) => {
      seen = caller
      return []
    },
    invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
  })
  gateway.start()
  try {
    await new Promise<unknown>((resolve, reject) => {
      const socket = connect(socketPath, () => {
        socket.write(`${JSON.stringify({ id: 1, method: 'tools/list', params: { caller: 'token-456' } })}\n`)
      })
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        const line = buffer.indexOf('\n')
        if (line === -1) return
        socket.end()
        resolve(JSON.parse(buffer.slice(0, line)))
      })
      socket.on('error', reject)
      setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
    })
    assert.equal(seen, 'token-456')
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * Phase 12's own two verbs: a Seat's approved external MCP servers, listed
 * and called through the very same socket as the desk's own plugin tools —
 * but never through `tools/list`/`tools/invoke`, which stay the desk
 * capability registry's alone. A backend that does not implement them
 * answers "unknown method", never silently drops the call into the wrong
 * universe of tools.
 */
test('mcp/list and mcp/call reach a backend that implements them, scoped by the same caller token', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const calls: { readonly caller: string | undefined; readonly server: string; readonly tool: string; readonly args: unknown }[] = []
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [],
    invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
    mcpList: async (caller) =>
      caller === 'seat-token'
        ? [{ name: 'flag_issue', server: 'reviewer-tools', description: 'Flag a line for review.', inputSchema: { type: 'object' } }]
        : [],
    mcpCall: async (caller, server, tool, args) => {
      calls.push({ caller, server, tool, args })
      return caller === 'seat-token' && server === 'reviewer-tools'
        ? { ok: true, result: 'flagged' }
        : { ok: false, reason: 'refused' }
    },
  })
  gateway.start()
  const send = async (payload: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const socket = connect(socketPath, () => socket.write(`${JSON.stringify(payload)}\n`))
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        const line = buffer.indexOf('\n')
        if (line === -1) return
        socket.end()
        resolve(JSON.parse(buffer.slice(0, line)))
      })
      socket.on('error', reject)
      setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
    })
  try {
    const listing = await send({ id: 1, method: 'mcp/list', params: { caller: 'seat-token' } })
    assert.deepEqual(listing, {
      id: 1,
      result: { tools: [{ name: 'flag_issue', server: 'reviewer-tools', description: 'Flag a line for review.', inputSchema: { type: 'object' } }] },
    })

    const ok = await send({
      id: 2,
      method: 'mcp/call',
      params: { caller: 'seat-token', server: 'reviewer-tools', tool: 'flag_issue', args: { line: 1 } },
    })
    assert.deepEqual(ok, { id: 2, result: { ok: true, result: 'flagged' } })

    // A different, unrecognised caller reaches the very same backend method —
    // the socket carries no opinion of its own about who may call what.
    const refused = await send({
      id: 3,
      method: 'mcp/call',
      params: { caller: 'someone-else', server: 'reviewer-tools', tool: 'flag_issue', args: {} },
    })
    assert.deepEqual(refused, { id: 3, result: { ok: false, reason: 'refused' } })
    assert.deepEqual(calls.map((c) => c.caller), ['seat-token', 'someone-else'])
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('mcp/list and mcp/call refuse cleanly when the backend does not implement them at all', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const gateway = new ToolGateway(socketPath, { listTools: () => [], invokeByName: async () => ({ ok: true, content: [] }) })
  gateway.start()
  const send = async (payload: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const socket = connect(socketPath, () => socket.write(`${JSON.stringify(payload)}\n`))
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        const line = buffer.indexOf('\n')
        if (line === -1) return
        socket.end()
        resolve(JSON.parse(buffer.slice(0, line)))
      })
      socket.on('error', reject)
      setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
    })
  try {
    assert.deepEqual(await send({ id: 1, method: 'mcp/list', params: {} }), { id: 1, result: { tools: [] } })
    assert.deepEqual(await send({ id: 2, method: 'mcp/call', params: { server: 's', tool: 't', args: {} } }), {
      id: 2,
      result: { ok: false, reason: 'This desk does not offer external MCP servers over this socket.' },
    })
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * The third verb: the standing instruction, for a bridge's `initialize`.
 * Read through the backend at the moment of asking, and nothing at all —
 * not a failure — from a backend with no sentence to give.
 */
test('server/info carries the backend’s instruction, told who is asking, and an empty one when it has none', async () => {
  const ask = async (instructions?: (caller?: string) => string, caller?: string): Promise<unknown> => {
    const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
    const socketPath = join(dir, 'tools.sock')
    const gateway = new ToolGateway(socketPath, {
      listTools: () => [],
      invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
      ...(instructions ? { instructions } : {}),
    })
    gateway.start()
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const socket = connect(socketPath, () => {
          socket.write(`${JSON.stringify({ id: 1, method: 'server/info', params: caller ? { caller } : {} })}\n`)
        })
        let buffer = ''
        socket.on('data', (chunk) => {
          buffer += chunk.toString()
          const line = buffer.indexOf('\n')
          if (line === -1) return
          socket.end()
          resolve(JSON.parse(buffer.slice(0, line)))
        })
        socket.on('error', reject)
        setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
      })
    } finally {
      await gateway.stop()
      await rm(dir, { recursive: true, force: true })
    }
  }
  assert.deepEqual(await ask(() => 'Use the pr_create tool.'), { id: 1, result: { instructions: 'Use the pr_create tool.' } })
  assert.deepEqual(await ask(), { id: 1, result: { instructions: '' } })
  // The bridge's token reaches the backend, which is how an agent whose own
  // bridge carries the sentence is answered nothing here.
  assert.deepEqual(
    await ask((caller) => (caller === 'briefed-already' ? '' : 'Use the pr_create tool.'), 'briefed-already'),
    { id: 1, result: { instructions: '' } },
  )
})

/**
 * MCP has no namespace to describe, so what a plugin says its tools are for
 * rides `server/info`, after the standing instruction, naming the tools.
 */
test('server/info says what each namespace’s tools are for, after the standing instruction', async () => {
  const tool = (namespace: string, name: string, namespaceDescription?: string) => ({
    kind: 'tool' as const,
    id: contributionId(`${namespace}/${name}`),
    owner: pluginInstanceId(`${namespace}#1`),
    revision: 1,
    scope: GLOBAL_SCOPE,
    namespace,
    name,
    description: `${name} does one thing.`,
    inputSchema: { type: 'object' },
    ...(namespaceDescription ? { namespaceDescription } : {}),
  })
  const browser = 'This conversation’s browser. Use these tools for any task that opens, reads, tests or operates a web page, including localhost.'
  const tools = [
    tool('browser', 'browser_open', browser),
    tool('browser', 'browser_click', browser),
    tool('forge', 'pr_create'),
    tool('notes', 'remember', 'Notes kept for this project.'),
  ]
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const gateway = new ToolGateway(socketPath, {
    listTools: () => tools,
    invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
    instructions: () => 'Use the pr_create tool.',
  })
  gateway.start()
  try {
    const reply = await new Promise<unknown>((resolve, reject) => {
      const socket = connect(socketPath, () => socket.write(`${JSON.stringify({ id: 1, method: 'server/info', params: { caller: 'c1' } })}\n`))
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        const line = buffer.indexOf('\n')
        if (line === -1) return
        socket.end()
        resolve(JSON.parse(buffer.slice(0, line)))
      })
      socket.on('error', reject)
      setTimeout(() => reject(new Error('gateway did not answer')), 5000).unref()
    })
    assert.deepEqual(reply, { id: 1, result: { instructions: [
      'Use the pr_create tool.',
      `The browser_* tools: ${browser}`,
      'The tool remember: Notes kept for this project.',
    ].join('\n\n') } })
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
  // A namespace that says nothing adds nothing, and nothing at all is empty.
  assert.equal(toolPurposes([tool('forge', 'pr_create')]), '')
  assert.equal(toolPurposes([tool('mixed', 'open', 'Mixed.'), tool('mixed', 'shut', 'Mixed.')]), 'The tools open, shut: Mixed.')
})

test('stop closes the socket even while a bridge is still connected — a quit never waits on an agent that has not hung up', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const gateway = new ToolGateway(socketPath, { listTools: () => [], invokeByName: async () => ({ ok: true, content: [] }) as never })
  gateway.start()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const bridge = connect(socketPath)
  await new Promise<void>((resolve, reject) => {
    bridge.once('connect', () => resolve())
    bridge.once('error', reject)
  })
  const ended = new Promise<void>((resolve) => bridge.once('close', () => resolve()))
  const stopped = await Promise.race([
    gateway.stop().then(() => 'stopped'),
    new Promise((resolve) => setTimeout(() => resolve('still waiting'), 2000)),
  ])
  assert.equal(stopped, 'stopped')
  await ended
  bridge.destroy()
  await rm(dir, { recursive: true, force: true })
})

/**
 * A bridge that introduces itself with no caller token was not offered by any
 * conversation: something composed it into an agent's own configuration. Its
 * board calls will be refused as unattributed, so the backend is told — with
 * the agent the bridge says spawned it — and says so once.
 */
test('server/info from a bridge with no token tells the backend which agent composed it', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const told: (string | undefined)[] = []
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [],
    invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
    tokenless: (agent) => told.push(agent),
  })
  gateway.start()
  const ask = (params: Record<string, string>): Promise<void> =>
    new Promise((resolve, reject) => {
      const socket = connect(socketPath, () => {
        socket.write(`${JSON.stringify({ id: 1, method: 'server/info', params })}\n`)
      })
      socket.on('data', () => {
        socket.end()
        resolve()
      })
      socket.on('error', reject)
    })
  try {
    await ask({ caller: 'minted-for-a-session' })
    await ask({ agent: 'rig-agent' })
    await ask({})
    assert.deepEqual(told, ['rig-agent', undefined], 'only the bridges without a token')
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})


test('bridge invocation forwards the host-recorded checkout, never a tool argument', async () => {
  const seen: ScopeQuery[] = []
  const tools = {
    list: () => [{ id: 'git-status', namespace: 'git', name: 'git_status' }],
    invokeTool: async (_id: unknown, _args: unknown, scope: ScopeQuery) => {
      seen.push(scope)
      return { ok: true, content: [] }
    },
  } as unknown as CapabilityRegistry
  // A live read, as in bootstrap: a session can change checkout after its bridge opens.
  let cwd = '/synthetic/lane-one'
  const callers = new Map([['seat-token', { runtime: 'fake', sessionId: 'seat', get workspaceRoot() { return cwd } }]])
  const call = { namespace: 'git', name: 'git_status', args: { workspaceRoot: '/untrusted' }, caller: 'seat-token' }
  await invokeForBridge(tools, callers, call)
  cwd = '/synthetic/lane-two'
  await invokeForBridge(tools, callers, call)
  assert.equal((await invokeForBridge(tools, callers, { ...call, caller: 'unknown' })).ok, false)
  await invokeForBridge(tools, callers, { namespace: call.namespace, name: call.name, args: call.args })
  assert.deepEqual(seen, [
    { runtime: 'fake', sessionId: 'seat', workspaceRoot: '/synthetic/lane-one' },
    { runtime: 'fake', sessionId: 'seat', workspaceRoot: '/synthetic/lane-two' },
    {},
  ])
})

test('bridge invocation selects a scoped tool and never falls back to another namespace', async () => {
  const scoped: ToolContribution = {
    kind: 'tool', id: contributionId('private-search'), owner: pluginInstanceId('private#1'),
    scope: { kind: 'session', sessionId: sessionId('seat') }, revision: 1,
    namespace: 'private', name: 'search', description: 'Search private notes.', inputSchema: {},
  }
  const global = { ...scoped, id: contributionId('global-search'), namespace: 'public', scope: GLOBAL_SCOPE }
  const invoked: string[] = []
  const tools = {
    list: (_kind: string, scope: ScopeQuery) => [global, scoped].filter((tool) => scopeApplies(tool.scope, scope)),
    invokeTool: async (id: string): Promise<ToolResult> => {
      invoked.push(id)
      return { ok: true, content: [] }
    },
  } as unknown as CapabilityRegistry
  const callers = new Map([['seat-token', { runtime: 'fake', sessionId: 'seat' }]])
  const call = { namespace: 'private', name: 'search', args: {}, caller: 'seat-token' }
  assert.equal((await invokeForBridge(tools, callers, call)).ok, true)
  assert.deepEqual(invoked, ['private-search'])
  assert.equal((await invokeForBridge(tools, callers, { ...call, caller: 'other-token' })).ok, false)
  assert.equal((await invokeForBridge(tools, callers, { ...call, namespace: 'withdrawn' })).ok, false)
  assert.deepEqual(invoked, ['private-search'])
})

test('bridge invocation forwards the turn the host has running, read at each call, never a tool argument', async () => {
  const seen: ScopeQuery[] = []
  const tools = {
    list: () => [{ id: 'git-status', namespace: 'git', name: 'git_status' }],
    invokeTool: async (_id: unknown, _args: unknown, scope: ScopeQuery) => {
      seen.push(scope)
      return { ok: true, content: [] }
    },
  } as unknown as CapabilityRegistry
  let turn: string | undefined = 'turn-1'
  const callers = new Map([['seat-token', { runtime: 'fake', sessionId: 'seat', get turnId() { return turn } }]])
  const call = { namespace: 'git', name: 'git_status', args: { turnId: 'forged' }, caller: 'seat-token' }
  await invokeForBridge(tools, callers, call)
  turn = 'turn-2'
  await invokeForBridge(tools, callers, call)
  turn = undefined
  await invokeForBridge(tools, callers, call)
  assert.deepEqual(seen, [
    { runtime: 'fake', sessionId: 'seat', turnId: 'turn-1' },
    { runtime: 'fake', sessionId: 'seat', turnId: 'turn-2' },
    { runtime: 'fake', sessionId: 'seat' },
  ])
})

test('toolsChanged coalesces global and caller-only notifications and never pushes to git/steer callers', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  let approve: (() => void) | undefined
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [],
    invokeByName: async (): Promise<ToolResult> => ({ ok: true, content: [] }),
    // An approval the person has not answered yet: the steer reply is pending while the push goes out.
    steerGit: () => new Promise((resolve) => { approve = () => resolve({ action: 'own' }) }),
  })
  gateway.start()
  const open = async () => {
    const lines: string[] = []
    const socket = connect(socketPath)
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      for (let i = buffer.indexOf('\n'); i !== -1; i = buffer.indexOf('\n')) {
        lines.push(buffer.slice(0, i))
        buffer = buffer.slice(i + 1)
      }
    })
    socket.on('error', () => {})
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    return { socket, lines }
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  try {
    const a = await open()
    const b = await open()
    const legacy = await open()
    const steer = await open()
    // A bridge's first call is `server/info`; the git stand-in sends only `git/steer`.
    a.socket.write(`${JSON.stringify({ id: 1, method: 'server/info', params: { caller: 'seat-a' } })}\n`)
    b.socket.write(`${JSON.stringify({ id: 1, method: 'tools/list', params: { caller: 'seat-b' } })}\n`)
    legacy.socket.write(`${JSON.stringify({ id: 1, method: 'tools/list' })}\n`)
    steer.socket.write(`${JSON.stringify({ id: 1, method: 'git/steer', params: {} })}\n`)
    await wait(50)
    // Control: each bridge has its reply and nothing more until the tool set changes.
    assert.equal(a.lines.length, 1)
    assert.equal(b.lines.length, 1)
    assert.equal(legacy.lines.length, 1)
    assert.deepEqual(steer.lines, [])
    a.socket.write(`${JSON.stringify({ id: 2, method: 'tools/list', params: {} })}\n`)
    await wait(50)
    assert.equal(a.lines.length, 2)
    a.lines.length = 0
    b.lines.length = 0
    legacy.lines.length = 0

    const pushed = [JSON.stringify({ method: 'tools/changed' })]
    gateway.toolsChanged('seat-a')
    gateway.toolsChanged('seat-a')
    await wait(500)
    assert.deepEqual(a.lines, pushed)
    assert.deepEqual(b.lines, [], 'another conversation does not get the caller-specific refresh')
    assert.deepEqual(legacy.lines, [], 'a tokenless bridge does not get the caller-specific refresh')
    a.lines.length = 0

    gateway.toolsChanged('seat-a')
    gateway.toolsChanged('seat-b')
    await wait(500)
    assert.deepEqual(a.lines, pushed)
    assert.deepEqual(b.lines, pushed)
    assert.deepEqual(legacy.lines, [])
    a.lines.length = 0
    b.lines.length = 0

    // Registry and caller changes in the same window yield one push each.
    gateway.toolsChanged('seat-a')
    for (let i = 0; i < 5; i += 1) gateway.toolsChanged()
    await wait(500)
    assert.deepEqual(a.lines, pushed)
    assert.deepEqual(b.lines, pushed)
    assert.deepEqual(legacy.lines, pushed)
    assert.equal('id' in JSON.parse(a.lines[0]!), false, 'a push carries no id, so it cannot pass for a reply')
    // The steer caller reads its first line as the answer: the only line it gets is that answer.
    assert.deepEqual(steer.lines, [], 'a git/steer caller is never pushed to')
    approve!()
    await wait(50)
    assert.deepEqual(steer.lines.map((line) => JSON.parse(line)), [{ id: 1, result: { action: 'own' } }])

    // A change queued and then a stop: the pending push is dropped.
    gateway.toolsChanged()
    await gateway.stop()
    gateway.toolsChanged()
    await wait(400)
    assert.equal(a.lines.length, 1)
    assert.equal(b.lines.length, 1)
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('on Windows the gateway does not listen, so the desk still starts and agents run without its tools', async () => {
  assert.equal(toolGatewayListens('win32'), false)
  assert.equal(toolGatewayListens('darwin'), true)
  assert.equal(toolGatewayListens('linux'), true)
  const home = await mkdtemp(join(tmpdir(), 'hd-gw-win-'))
  try {
    const gateway = new ToolGateway(join(home, 'run', 'tools.sock'), { listTools: () => [], invokeByName: async () => ({ ok: false, error: 'unused' }) }, { platform: 'win32' })
    assert.equal(gateway.listens, false)
    gateway.start()
    gateway.toolsChanged()
    await gateway.stop()
    assert.deepEqual(await readdir(home), [], 'no run folder and no socket')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a bridge call carries its own life: tools/cancel ends it, and so does its socket closing', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  const signals: AbortSignal[] = []
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [],
    invokeByName: (_namespace, _name, _args, _caller, _owner, signal) => new Promise<ToolResult>((resolve) => {
      signals.push(signal!)
      signal!.addEventListener('abort', () => resolve({ ok: false, error: 'withdrawn' }), { once: true })
    }),
  })
  gateway.start()
  const open = () => new Promise<import('node:net').Socket>((resolve, reject) => {
    const socket = connect(socketPath, () => resolve(socket))
    socket.on('error', reject)
  })
  const until = async (count: number) => {
    for (let i = 0; i < 200 && signals.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(signals.length, count)
  }
  try {
    const first = await open()
    const replies: unknown[] = []
    let buffer = ''
    first.on('data', (chunk) => {
      buffer += chunk.toString()
      for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
        replies.push(JSON.parse(buffer.slice(0, at)))
        buffer = buffer.slice(at + 1)
      }
    })
    first.write(`${JSON.stringify({ id: 7, method: 'tools/invoke', params: { namespace: 'shipper', name: 'release', args: {} } })}\n`)
    await until(1)
    assert.equal(signals[0]!.aborted, false)
    first.write(`${JSON.stringify({ id: 8, method: 'tools/cancel', params: { id: 7 } })}\n`)
    for (let i = 0; i < 200 && replies.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(signals[0]!.aborted, true)
    assert.deepEqual(replies.find((reply) => (reply as { id: number }).id === 7), { id: 7, result: { ok: false, error: 'withdrawn' } })
    first.end()

    const second = await open()
    second.write(`${JSON.stringify({ id: 1, method: 'tools/invoke', params: { namespace: 'shipper', name: 'release', args: {} } })}\n`)
    await until(2)
    second.destroy()
    for (let i = 0; i < 200 && !signals[1]!.aborted; i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(signals[1]!.aborted, true, 'a closed socket ends the call')
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('the bridge hears when a card of the person’s for its call opens and closes, and a step lists like any tool', async () => {
  const dir = await mkdtemp(join(socketHome(), 'hd-gateway-'))
  const socketPath = join(dir, 'tools.sock')
  let release: (() => void) | undefined
  const step: ToolContribution = {
    id: contributionId('shipper/release'), kind: 'tool', owner: pluginInstanceId('shipper'), namespace: 'shipper', name: 'release',
    description: 'Releases a build.', inputSchema: { type: 'object' }, action: 'release', scope: GLOBAL_SCOPE, revision: 1,
  }
  const gateway = new ToolGateway(socketPath, {
    listTools: () => [step],
    invokeByName: (_namespace, _name, _args, _caller, _owner, _signal, waiting) => new Promise<ToolResult>((resolve) => {
      // Two cards at once, as a plugin asking twice in one call would show: the bridge hears the first open and the last close.
      waiting!(true)
      waiting!(true)
      waiting!(false)
      release = () => { waiting!(false); resolve({ ok: true, content: [{ type: 'text', text: 'released' }] }) }
    }),
  })
  gateway.start()
  try {
    const socket = await new Promise<import('node:net').Socket>((resolve, reject) => {
      const opened = connect(socketPath, () => resolve(opened))
      opened.on('error', reject)
    })
    const lines: Record<string, unknown>[] = []
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      for (let at = buffer.indexOf('\n'); at !== -1; at = buffer.indexOf('\n')) {
        lines.push(JSON.parse(buffer.slice(0, at)))
        buffer = buffer.slice(at + 1)
      }
    })
    const until = async (ready: () => boolean) => {
      for (let i = 0; i < 200 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10))
      assert.ok(ready())
    }
    socket.write(`${JSON.stringify({ id: 1, method: 'tools/list', params: {} })}\n`)
    await until(() => lines.some((line) => line['id'] === 1))
    const listed = (lines.find((line) => line['id'] === 1) as { result: { tools: Record<string, unknown>[] } }).result.tools
    assert.equal(listed.length, 1)
    assert.equal('waitsOnPerson' in listed[0]!, false, 'no tool is given a longer wait up front')
    socket.write(`${JSON.stringify({ id: 2, method: 'tools/invoke', params: { namespace: 'shipper', name: 'release', args: {} } })}\n`)
    await until(() => release !== undefined)
    await until(() => lines.some((line) => line['method'] === 'tools/waiting'))
    release!()
    await until(() => lines.some((line) => line['id'] === 2))
    assert.deepEqual(lines.filter((line) => line['method'] === 'tools/waiting'), [
      { method: 'tools/waiting', params: { id: 2, open: true } },
      { method: 'tools/waiting', params: { id: 2, open: false } },
    ])
    const reply = lines.findIndex((line) => line['id'] === 2), closed = lines.findLastIndex((line) => line['method'] === 'tools/waiting')
    assert.ok(closed < reply, 'nothing about a call follows its answer')
    socket.end()
  } finally {
    await gateway.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
