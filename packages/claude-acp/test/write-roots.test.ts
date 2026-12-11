import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ClaudeAcpAgent } from '@agentclientprotocol/claude-agent-acp'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, AgentSession } from '@harnessdesk/protocol'

import { HELPER_TOOLS, writeRootsAck, writeRootsDecision, writeRootsHook, writeRootsIn } from '../src/write-roots.js'
import { withOptions } from '../src/index.js'
import { HarnessDeskClaudeAgent, readCeilingHook } from '../src/bridge.js'
import { scratch } from './scratch.js'

const roots = async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hd-write-roots-')))
  const w = join(base, 'w')
  await mkdir(join(w, 'src'), { recursive: true })
  return { base, w }
}

test('edits inside the list pass; outside it, or through a relative path that leaves it, are denied', async () => {
  const { base, w } = await roots()
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: join(w, 'src', 'a.ts') }, [w], w), undefined, tool)
    assert.equal(writeRootsDecision(tool, { file_path: join(base, 'other.ts') }, [w], w)?.permissionDecision, 'deny', tool)
  }
  assert.equal(writeRootsDecision('Edit', { file_path: 'src/new.ts' }, [w], w), undefined)
  assert.equal(writeRootsDecision('Edit', { file_path: '../other.ts' }, [w], w)?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: join(base, 'n.ipynb') }, [w], w)?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('Edit', {}, [w], w)?.permissionDecision, 'deny', 'no path is not a path inside')
})

test('Bash is asked, except the read-only allowlist (R2-8); other MCP servers are denied; reads pass', async () => {
  const { w } = await roots()
  assert.equal(writeRootsDecision('Bash', { command: 'npm test' }, [w], w)?.permissionDecision, 'ask')
  assert.equal(writeRootsDecision('Bash', { command: 'echo hi > x' }, [w], w)?.permissionDecision, 'ask')
  assert.equal(writeRootsDecision('Bash', { command: 'git status' }, [w], w), undefined)
  assert.equal(writeRootsDecision('Bash', { command: 'ls src' }, [w], w), undefined)
  assert.equal(writeRootsDecision('mcp__other__write', {}, [w], w)?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('mcp__harnessdesk__pr_create', {}, [w], w), undefined, 'desk tools are judged by the desk gate (Task 6)')
  for (const tool of ['Read', 'Grep', 'Glob']) assert.equal(writeRootsDecision(tool, { file_path: '/etc/hosts' }, [w], w), undefined, tool)
})

test('the list rides in _meta, turns helpers off, adds the guard, and is echoed', async () => {
  const { w } = await roots()
  const meta = { harnessdesk: { writeRoots: [w] } }
  assert.deepEqual(writeRootsIn(meta), [w])
  assert.equal(writeRootsIn({}), null)
  assert.equal(writeRootsIn({ harnessdesk: { writeRoots: ['relative'] } }), null, 'only absolute paths are a list')
  const spawned = withOptions(meta, {}, new AbortController(), w) as { claudeCode: { options: Record<string, unknown> } }
  const options = spawned.claudeCode.options
  for (const tool of HELPER_TOOLS) assert.ok((options['disallowedTools'] as string[]).includes(tool), tool)
  const preToolUse = (options['hooks'] as { PreToolUse: { hooks: unknown[] }[] }).PreToolUse
  assert.ok(preToolUse.length >= 1)
  const plain = withOptions({}, {}, new AbortController(), w) as { claudeCode: { options: Record<string, unknown> } }
  assert.ok(!((plain.claudeCode.options['disallowedTools'] as string[] | undefined) ?? []).includes('Task'), 'no list: nothing changes')
  assert.deepEqual((writeRootsAck({ sessionId: 's' }, [w]) as { _meta: { harnessdesk: { writeRoots: string[] } } })._meta.harnessdesk.writeRoots, [w])
  assert.deepEqual(writeRootsAck({ sessionId: 's' }, null), { sessionId: 's' })
})

// ---------------------------------------------------------------------------------------------------- what the brief's tests leave open

type Hook = (input: { tool_name: string; tool_input: unknown }) => Promise<{ hookSpecificOutput?: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }>

test('the list is read only as a whole: an empty list, a mixed list, a list that is not a list, and an echo that carries nothing are no list', async () => {
  const { w } = await roots()
  assert.equal(writeRootsIn({ harnessdesk: { writeRoots: [] } }), null, 'an empty list is no list: it must never read as "nowhere is writable" being applied')
  assert.equal(writeRootsIn({ harnessdesk: { writeRoots: [w, 'relative'] } }), null)
  assert.equal(writeRootsIn({ harnessdesk: { writeRoots: [w, 7] } }), null)
  assert.equal(writeRootsIn({ harnessdesk: { writeRoots: w } }), null)
  assert.equal(writeRootsIn({ harnessdesk: 'x' }), null)
  assert.equal(writeRootsIn({ harnessdesk: null }), null)
  assert.equal(writeRootsIn(null), null)
  assert.equal(writeRootsIn(undefined), null)
  assert.equal(writeRootsIn({ writeRoots: [w] }), null, 'the list is the host\'s namespace, nobody else\'s')
  const kept = { _meta: { vendor: true, harnessdesk: { options: 'kept' } } }
  assert.deepEqual(writeRootsAck(kept, [w]), { _meta: { vendor: true, harnessdesk: { options: 'kept', writeRoots: [w] } } }, 'what was already there stays')
})

test('the hook answers a PreToolUse call with the decision, or with nothing', async () => {
  const { base, w } = await roots()
  const hook = writeRootsHook([w], w) as unknown as Hook
  assert.deepEqual(await hook({ tool_name: 'Read', tool_input: { file_path: join(base, 'x') } }), {})
  assert.deepEqual(await hook({ tool_name: 'Write', tool_input: { file_path: join(w, 'a.ts') } }), {})
  const denied = await hook({ tool_name: 'Write', tool_input: { file_path: join(base, 'x') } })
  assert.equal(denied.hookSpecificOutput?.hookEventName, 'PreToolUse')
  assert.equal(denied.hookSpecificOutput?.permissionDecision, 'deny')
  const asked = await hook({ tool_name: 'Bash', tool_input: { command: 'npm test' } })
  assert.equal(asked.hookSpecificOutput?.permissionDecision, 'ask')
  // Claude Code runs a call that no hook refuses, so one that cannot be judged is refused rather than failed.
  const malformed = await hook({ tool_name: undefined as unknown as string, tool_input: {} })
  assert.equal(malformed.hookSpecificOutput?.permissionDecision, 'deny')
})

test('the guard is the first hook before every tool call, ahead of the read ceiling, which would have denied what the guard asks', async () => {
  const { w } = await roots()
  const spawned = withOptions({ harnessdesk: { writeRoots: [w] } }, { ceiling: 'read' }, new AbortController(), w) as { claudeCode: { options: Record<string, unknown> } }
  const preToolUse = (spawned.claudeCode.options['hooks'] as { PreToolUse: { hooks: Hook[] }[] }).PreToolUse
  assert.ok(preToolUse.length >= 2, 'the read ceiling is still there')
  const call = { tool_name: 'Bash', tool_input: { command: 'npm test' } }
  assert.equal((await preToolUse[0]!.hooks[0]!(call)).hookSpecificOutput?.permissionDecision, 'ask', 'first: the write guard')
  assert.equal((await (readCeilingHook as unknown as Hook)(call)).hookSpecificOutput?.permissionDecision, 'deny', 'the read ceiling is a different judge')
})

test('the guard and the helpers turned off take nothing else from the options: what they already refuse and the hooks they already run stand', async () => {
  const { w } = await roots()
  const own = { hooks: [async () => ({})] }
  const claudeCode = { options: { disallowedTools: ['Weather'], hooks: { PostToolUse: [own], PreToolUse: [own] } } }
  const plain = withOptions({ claudeCode }, { ceiling: 'read' }, new AbortController(), w) as { claudeCode: { options: Record<string, unknown> } }
  const guarded = withOptions({ claudeCode, harnessdesk: { writeRoots: [w] } }, { ceiling: 'read' }, new AbortController(), w) as { claudeCode: { options: Record<string, unknown> } }
  const was = plain.claudeCode.options['disallowedTools'] as string[]
  const now = guarded.claudeCode.options['disallowedTools'] as string[]
  for (const tool of ['Weather', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) assert.ok(was.includes(tool), `the premise: ${tool} is refused without a list`)
  for (const tool of was) assert.ok(now.includes(tool), `${tool} stays refused`)
  assert.deepEqual(now.filter((tool) => !was.includes(tool)).sort(), [...HELPER_TOOLS].sort(), 'and the helpers are all that is added')
  assert.equal(new Set(now).size, now.length, 'each is named once')
  const before = plain.claudeCode.options['hooks'] as Record<string, unknown[]>
  const after = guarded.claudeCode.options['hooks'] as Record<string, unknown[]>
  assert.deepEqual(after['PostToolUse'], [own], 'a hook of another kind is as it was')
  assert.deepEqual(after['PreToolUse']!.slice(1), before['PreToolUse'], 'the hooks that run before a tool call are the ones there were, behind the guard')
})

test('every tool that only looks, or keeps the agent\'s own notes, is let through, and a tool nobody named is put to the person', async () => {
  const { w } = await roots()
  for (const tool of ['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TaskStop', 'ExitPlanMode']) assert.equal(writeRootsDecision(tool, {}, [w], w), undefined, tool)
  assert.equal(writeRootsDecision('SomeNewTool', {}, [w], w)?.permissionDecision, 'ask')
})

test('a list of several folders lets an edit inside any one of them through, and an edit inside none is refused', async () => {
  const { base, w } = await roots()
  const other = join(base, 'other')
  await mkdir(other, { recursive: true })
  const list = [w, other]
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: join(w, 'a.ts') }, list, w), undefined, `${tool} in the first`)
    assert.equal(writeRootsDecision(tool, { file_path: join(other, 'b.ts') }, list, w), undefined, `${tool} in the second`)
    assert.equal(writeRootsDecision(tool, { file_path: join(base, 'neither.ts') }, list, w)?.permissionDecision, 'deny', `${tool} in neither`)
  }
})

test('each edit tool is read for the field it names its file by: a notebook for notebook_path, the others for file_path, and not the other way', async () => {
  const { base, w } = await roots()
  const inside = join(w, 'a')
  const outside = join(base, 'a')
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: join(w, 'n.ipynb') }, [w], w), undefined, 'a notebook inside the list')
  assert.equal(writeRootsDecision('NotebookEdit', { file_path: inside, notebook_path: join(base, 'n.ipynb') }, [w], w)?.permissionDecision, 'deny', 'a notebook is where notebook_path says')
  assert.equal(writeRootsDecision('NotebookEdit', { file_path: inside }, [w], w)?.permissionDecision, 'deny', 'and file_path names none')
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: outside, notebook_path: join(w, 'n.ipynb') }, [w], w)?.permissionDecision, 'deny', `${tool} is where file_path says`)
    assert.equal(writeRootsDecision(tool, { notebook_path: join(w, 'n.ipynb') }, [w], w)?.permissionDecision, 'deny', `${tool}: notebook_path names none`)
  }
})

test('no working folder to judge a relative path from: no guard is added', async () => {
  const { w } = await roots()
  const spawned = withOptions({ harnessdesk: { writeRoots: [w] } }, {}, new AbortController()) as { claudeCode: { options: Record<string, unknown> } }
  assert.ok(!((spawned.claudeCode.options['disallowedTools'] as string[] | undefined) ?? []).includes('Task'))
  const hooks = ((spawned.claudeCode.options['hooks'] as { PreToolUse?: { hooks: Hook[] }[] } | undefined)?.PreToolUse ?? []).flatMap((entry) => entry.hooks)
  for (const hook of hooks) assert.equal((await hook({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).hookSpecificOutput?.permissionDecision, undefined, 'nothing here asks for a command')
})

test('a path spelled the way the agent reads it, not the way the guard does, is not shown to be inside the list', async () => {
  const { w } = await roots()
  const inside = join(w, 'a.ts')
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w], w), undefined, 'the plain spelling of the same file passes')
  // The agent trims a path, and reads ~ and ~/ as the home folder; `resolve` does neither, so it would read each of these as a file in the folder.
  for (const spelled of ['~/new.ts', '~', ` ${inside}`, `${inside} `, `\t${inside}`, `${inside}\n`, '  src/a.ts']) {
    assert.equal(writeRootsDecision('Write', { file_path: spelled }, [w], w)?.permissionDecision, 'deny', JSON.stringify(spelled))
    assert.equal(writeRootsDecision('Edit', { file_path: spelled }, [w], w)?.permissionDecision, 'deny', JSON.stringify(spelled))
  }
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: '~/n.ipynb' }, [w], w)?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('Write', { file_path: './~/new.ts' }, [w], w), undefined, 'a folder that is really called ~ is written as ./~')
})

test('a link inside the list that leads outside it, or nowhere, or round in a circle, is not inside it', async () => {
  const { base, w } = await roots()
  const outside = join(base, 'outside')
  await mkdir(outside)
  await symlink(outside, join(w, 'out-dir'))
  await symlink(join(outside, 'later.txt'), join(w, 'later'))
  await symlink(join(w, 'again'), join(w, 'round'))
  await symlink(join(w, 'round'), join(w, 'again'))
  await symlink(join(w, 'src'), join(w, 'in-dir'))
  const decide = (path: string) => writeRootsDecision('Write', { file_path: path }, [w], w)?.permissionDecision
  assert.equal(decide(join(w, 'out-dir', 'x.txt')), 'deny', 'a folder link that leaves the list')
  assert.equal(decide(join(w, 'later')), 'deny', 'a link to a file that does not exist yet would create it outside')
  assert.equal(decide(join(w, 'later', 'deeper.txt')), 'deny', 'and nothing is made under it')
  assert.equal(decide(join(w, 'round')), 'deny', 'a link that never ends')
  assert.equal(decide(join(w, 'in-dir', 'x.txt')), undefined, 'a link that stays inside the list is inside it')
  assert.equal(decide(join(w, 'src', 'not-yet', 'deep', 'x.txt')), undefined, 'a file that does not exist yet is judged by the folder it will be made in')
})

test('the parts of a path that are not made yet keep their order: a folder of the list that is gone is still judged by the name it had', async () => {
  const { w } = await roots()
  const gone = join(w, 'gone')
  const decide = (path: string) => writeRootsDecision('Write', { file_path: path }, [gone], w)?.permissionDecision
  assert.equal(decide(join(gone, 'deep', 'x.txt')), undefined, 'a file made in a folder of the list that is not there now is inside it')
  assert.equal(decide(join(w, 'deep', 'gone')), 'deny', 'a folder of that name further down the path is not that folder')
})

test('a file system that fails while a path is being placed leaves the edit refused, not thrown', async (t) => {
  const { w } = await roots()
  const inside = join(w, 'src', 'a.ts')
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w], w), undefined, 'placed, the same path is inside the list')
  // The folder a path is placed by can be gone by the time it is read, and what the guard cannot place it does not let through.
  const failing = t.mock.method(fs, 'realpathSync', () => { throw Object.assign(new Error('the folder is gone'), { code: 'ENOENT' }) })
  syncBuiltinESMExports()
  try {
    assert.equal(writeRootsDecision('Write', { file_path: inside }, [w], w)?.permissionDecision, 'deny')
  } finally {
    failing.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w], w), undefined, 'and the file system answering again is judged again')
})

test('what the guard says is shown to a person and never names a runtime', async () => {
  const { w } = await roots()
  const said = [
    writeRootsDecision('Edit', {}, [w], w),
    writeRootsDecision('Edit', { file_path: '../other.ts' }, [w], w),
    writeRootsDecision('Write', { file_path: '~/other.ts' }, [w], w),
    writeRootsDecision('Bash', { command: 'npm test' }, [w], w),
    writeRootsDecision('mcp__other__write', {}, [w], w),
    writeRootsDecision('SomethingNew', {}, [w], w),
  ].map((decision) => decision?.permissionDecisionReason ?? '')
  for (const reason of said) {
    assert.ok(reason.length > 0, 'every refusal says why')
    assert.doesNotMatch(reason, /codex|openai|claude|cursor/i, reason)
  }
  assert.equal(writeRootsDecision('SomethingNew', {}, [w], w)?.permissionDecision, 'ask', 'a tool nobody listed is put to the person')
})


// ---------------------------------------------------------------------------------------------------- every way of opening a conversation

type Spawned = { claudeCode: { options: Record<string, unknown> } }
type Opened = { readonly spawned: Spawned; readonly response: { readonly _meta?: unknown } }

/** The list a reply says the conversation holds, whatever it is. */
const echoOf = (response: { readonly _meta?: unknown }): unknown => (response._meta as { harnessdesk?: { writeRoots?: unknown } } | null | undefined)?.harnessdesk?.writeRoots

/** Opens a conversation by the named verb against a stand-in for the agent underneath, and reports what it was spawned with and what it said back. */
const open = async (t: TestContext, verb: 'newSession' | 'loadSession' | 'resumeSession', meta: Record<string, unknown> | undefined, cwd: string): Promise<Opened> => {
  let spawned: Spawned | undefined
  t.mock.method(ClaudeAcpAgent.prototype, verb, async function (request: { sessionId?: string; _meta?: Spawned }) {
    spawned = request._meta
    return { sessionId: request.sessionId ?? 'new-1', configOptions: [] }
  } as never)
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const config = scratch('hd-write-roots-config-')
  const before = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = config
  t.after(() => { if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = before })
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('hd-write-roots-state-'), log: () => {} })
  const request = { cwd, mcpServers: [], ...(meta ? { _meta: meta } : {}), ...(verb === 'newSession' ? {} : { sessionId: 'resumed-1' }) }
  const response = await agent[verb](request as never)
  assert.ok(spawned, 'the agent underneath was opened')
  return { spawned, response }
}

const guardOf = (spawned: Spawned): Hook => {
  const entries = (spawned.claudeCode.options['hooks'] as { PreToolUse?: { hooks: Hook[] }[] } | undefined)?.PreToolUse ?? []
  assert.ok(entries[0]?.hooks[0], 'a hook runs before each tool call')
  return entries[0].hooks[0]
}

for (const verb of ['newSession', 'loadSession', 'resumeSession'] as const) {
  test(`${verb}: given a write list, the conversation is guarded by it, its helpers are off, and the list is echoed`, async (t) => {
    const { base, w } = await roots()
    const { spawned, response } = await open(t, verb, { harnessdesk: { writeRoots: [w] } }, w)
    const disallowed = spawned.claudeCode.options['disallowedTools'] as string[]
    for (const tool of HELPER_TOOLS) assert.ok(disallowed.includes(tool), `${tool} is off`)
    const guard = guardOf(spawned)
    assert.equal((await guard({ tool_name: 'Write', tool_input: { file_path: join(base, 'other.ts') } })).hookSpecificOutput?.permissionDecision, 'deny', 'an edit outside the list is refused')
    assert.deepEqual(await guard({ tool_name: 'Write', tool_input: { file_path: join(w, 'a.ts') } }), {}, 'an edit inside it is left to the rest')
    assert.deepEqual(echoOf(response), [w], 'and the list is said back, which is what the host takes as held')
  })

  test(`${verb}: given no list, nothing about the conversation changes`, async (t) => {
    const { w } = await roots()
    const { spawned, response } = await open(t, verb, undefined, w)
    const disallowed = (spawned.claudeCode.options['disallowedTools'] as string[] | undefined) ?? []
    for (const tool of HELPER_TOOLS) assert.ok(!disallowed.includes(tool), `${tool} is not turned off`)
    const entries = (spawned.claudeCode.options['hooks'] as { PreToolUse?: { hooks: Hook[] }[] } | undefined)?.PreToolUse ?? []
    for (const hook of entries.flatMap((entry) => entry.hooks)) assert.equal((await hook({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).hookSpecificOutput?.permissionDecision, undefined, 'nothing asks')
    assert.equal(echoOf(response), undefined, 'and nothing is said of a list that was not given')
  })
}

// ---------------------------------------------------------------------------------------------------- through the bridge, as a person's desk runs it

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))

const bridgeOn = (home: string): AcpRuntime =>
  new AcpRuntime({
    id: 'write-roots-fixture',
    name: 'Fixture Runtime',
    command: process.execPath,
    args: [BRIDGE],
    env: { HOME: home, CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: join(home, 'config'), CLAUDE_ACP_STATE_DIR: join(home, 'state'), CLAUDECODE: '' },
  })

/** One turn of a session, and what the agent said in it. */
const say = async (runtime: AcpRuntime, session: AgentSession, text: string): Promise<string> => {
  const events: AgentEvent[] = []
  const off = runtime.subscribe((event) => events.push(event))
  try {
    await session.send([{ type: 'text', text }])
    const deadline = Date.now() + 10_000
    for (;;) {
      const done = events.find((event): event is Extract<AgentEvent, { type: 'turn/completed' }> => event.type === 'turn/completed' && event.sessionId === session.id)
      if (done) return done.turn.items.flatMap((item) => (item.type === 'assistantMessage' ? [item.text] : [])).join('\n')
      if (Date.now() > deadline) throw new Error('The fake turn did not finish.')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  } finally {
    off()
  }
}

const writing = (path: string) => `permission ${JSON.stringify({ tool: 'Write', input: { file_path: path, content: 'x' } })}`

test('through the bridge: a conversation created with a write list is held, refused its edits outside it, and has no helpers', { timeout: 30_000 }, async (t) => {
  const { base, w } = await roots()
  const home = scratch('hd-write-roots-home-')
  const runtime = bridgeOn(home)
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.ok(runtime.info.grantControls?.write, 'the bridge says it guards the folders a conversation may change')
  const session = await runtime.createSession({ cwd: w, narrowed: true, grantWrite: [w] })
  assert.deepEqual(await session.writeRoots?.(), { roots: [w], temporary: false, helpers: 'none', why: null })
  assert.equal(await say(runtime, session, writing(join(base, 'outside.txt'))), 'native guard denied.')
  assert.equal(await say(runtime, session, writing('../outside.txt')), 'native guard denied.')
  assert.equal(await say(runtime, session, writing('~/outside.txt')), 'native guard denied.')
  const switched = await say(runtime, session, 'bridge vendor browser')
  assert.match(switched, /disallowed=.*\bTask\b/)
  assert.match(switched, /disallowed=.*\bAgent\b/)
})

test('through the bridge: a conversation created with no list is read back asked, and keeps its helpers and its edits', { timeout: 30_000 }, async (t) => {
  const { base, w } = await roots()
  const home = scratch('hd-write-roots-home-')
  const runtime = bridgeOn(home)
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: w })
  const readback = await session.writeRoots?.()
  assert.deepEqual(readback?.roots, [])
  assert.match(readback?.why ?? '', /did not confirm/, 'nothing was told it, so nothing is held')
  const switched = await say(runtime, session, 'bridge vendor browser')
  assert.doesNotMatch(switched, /disallowed=.*\bTask\b/)
  assert.doesNotMatch(switched, /disallowed=.*\bAgent\b/)
  runtime.subscribe((event) => {
    if (event.type === 'approval/requested' && event.approval.type === 'permission') {
      const approve = event.approval.options.find((option) => option.intent === 'approve')!
      void session.respondToApproval(event.approval.id, { type: 'option', optionId: approve.id })
    }
  })
  assert.notEqual(await say(runtime, session, writing(join(base, 'outside.txt'))), 'native guard denied.', 'no list, no guard')
})

test('through the bridge: a conversation reopened after the bridge restarts is told the list again, and is guarded by it again', { timeout: 40_000 }, async (t) => {
  const { base, w } = await roots()
  const home = scratch('hd-write-roots-home-')
  const first = bridgeOn(home)
  let second: AcpRuntime | null = null
  t.after(async () => { await first.dispose(); await second?.dispose() })
  await first.start()
  const made = await first.createSession({ cwd: w, narrowed: true, grantWrite: [w] })
  await say(first, made, 'Read the fixture.')
  // The scripted CLI does not write Claude's on-disk transcript store; the restarted bridge needs the minimal row the real one leaves.
  const project = join(home, 'config', 'projects', w.replace(/[^a-zA-Z0-9]/g, '-'))
  await mkdir(project, { recursive: true })
  await writeFile(join(project, `${made.id}.jsonl`), `${JSON.stringify({ isSidechain: false, sessionId: String(made.id), cwd: w, type: 'user', message: { role: 'user', content: 'Read the fixture.' } })}\n`)
  await first.dispose()
  second = bridgeOn(home)
  await second.start()
  const resumed = await second.resumeSession(made.id, { narrowed: true, grantWrite: [w] })
  assert.deepEqual(await resumed.writeRoots?.(), { roots: [w], temporary: false, helpers: 'none', why: null })
  assert.equal(await say(second, resumed, writing(join(base, 'outside.txt'))), 'native guard denied.')
  assert.match(await say(second, resumed, 'bridge vendor browser'), /disallowed=.*\bTask\b/)
})
