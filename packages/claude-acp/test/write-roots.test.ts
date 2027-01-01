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
import { DESK_TOOL_CEILINGS, type AgentEvent, type AgentSession } from '@harnessdesk/protocol'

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

test('edits inside the list pass; outside it, or by a path that does not start at the top of the file system, are denied', async () => {
  const { base, w } = await roots()
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: join(w, 'src', 'a.ts') }, [w]), undefined, tool)
    assert.equal(writeRootsDecision(tool, { file_path: join(base, 'other.ts') }, [w])?.permissionDecision, 'deny', tool)
  }
  // The brief let `src/new.ts` through as a file in the folder the conversation was opened in. Fix round 1 (M2): a `cd` moves the
  // agent's own working folder, so a name that is not a full path is no longer judged from the one the conversation was opened in.
  assert.equal(writeRootsDecision('Edit', { file_path: 'src/new.ts' }, [w])?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('Edit', { file_path: '../other.ts' }, [w])?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: join(base, 'n.ipynb') }, [w])?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('Edit', {}, [w])?.permissionDecision, 'deny', 'no path is not a path inside')
})

test('Git\'s own files are refused to the edit tools, not put to the person: at any depth, in any letters, and through a link', async () => {
  const { base, w } = await roots()
  await mkdir(join(w, 'src', 'nested', '.git'), { recursive: true })
  await writeFile(join(w, '.git'), `gitdir: ${join(base, 'main', '.git', 'worktrees', 'w')}\n`)
  await symlink(join(w, '.git'), join(w, 'pointer'))
  await symlink(join(w, 'src', 'nested', '.git'), join(w, 'inside'))
  const refused = [
    '.git', '.GIT', '.Git', '.git/config', 'src/nested/.git/config', 'src/nested/.GIT/hooks/pre-commit', 'src/not-yet/.git/config',
    'pointer', 'inside/config', '.g\u200cit', '.git.', '.git ./config', 'git~1', '.git::$INDEX_ALLOCATION/config',
  ]
  for (const name of refused) for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: `${w}/${name}` }, [w])?.permissionDecision, 'deny', `${tool} ${JSON.stringify(name)}`)
  }
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: join(w, '.git', 'n.ipynb') }, [w])?.permissionDecision, 'deny')
  assert.match(writeRootsDecision('Edit', { file_path: join(w, '.git') }, [w])?.permissionDecisionReason ?? '', /Git/)
  for (const name of ['.gitignore', '.gitattributes', '.github/workflows/a.yml', 'src/git/config', 'notes.git', '.gitmodules', 'digit~1']) {
    assert.equal(writeRootsDecision('Write', { file_path: join(w, name) }, [w]), undefined, `${name} is an ordinary file`)
  }
  // A folder of the list that itself lies under a `.git` is one the person chose: only what is below it is looked at.
  const odd = join(base, 'main', '.git', 'kept', 'w')
  await mkdir(odd, { recursive: true })
  assert.equal(writeRootsDecision('Write', { file_path: join(odd, 'a.ts') }, [odd]), undefined)
  assert.equal(writeRootsDecision('Write', { file_path: join(odd, '.git') }, [odd])?.permissionDecision, 'deny')
})

test('Bash is asked, except the read-only allowlist (R2-8); other MCP servers are denied; reads pass', async () => {
  const { w } = await roots()
  assert.equal(writeRootsDecision('Bash', { command: 'npm test' }, [w])?.permissionDecision, 'ask')
  assert.equal(writeRootsDecision('Bash', { command: 'echo hi > x' }, [w])?.permissionDecision, 'ask')
  assert.equal(writeRootsDecision('Bash', { command: 'git status' }, [w]), undefined)
  assert.equal(writeRootsDecision('Bash', { command: 'ls src' }, [w]), undefined)
  assert.equal(writeRootsDecision('mcp__other__write', {}, [w])?.permissionDecision, 'deny')
  assert.equal(writeRootsDecision('mcp__harnessdesk__pr_create', {}, [w]), undefined, 'desk tools are judged by the desk gate (Task 6)')
  for (const tool of ['Read', 'Grep', 'Glob']) assert.equal(writeRootsDecision(tool, { file_path: '/etc/hosts' }, [w]), undefined, tool)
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

type Hook = (input: { tool_name: string; tool_input: unknown; mcp_server?: unknown }) => Promise<{ hookSpecificOutput?: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }>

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
  const hook = writeRootsHook([w]) as unknown as Hook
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
  // The desk's own Git hook is made anew for each conversation, so it is off here, also when an agent in the desk runs this.
  const claudeCode = { options: { env: { HD_GIT_STEER: '' }, disallowedTools: ['Weather'], hooks: { PostToolUse: [own], PreToolUse: [own] } } }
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
  for (const tool of ['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'TaskStop', 'ExitPlanMode']) assert.equal(writeRootsDecision(tool, {}, [w]), undefined, tool)
  assert.equal(writeRootsDecision('SomeNewTool', {}, [w])?.permissionDecision, 'ask')
})

test('a list of several folders lets an edit inside any one of them through, and an edit inside none is refused', async () => {
  const { base, w } = await roots()
  const other = join(base, 'other')
  await mkdir(other, { recursive: true })
  const list = [w, other]
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: join(w, 'a.ts') }, list), undefined, `${tool} in the first`)
    assert.equal(writeRootsDecision(tool, { file_path: join(other, 'b.ts') }, list), undefined, `${tool} in the second`)
    assert.equal(writeRootsDecision(tool, { file_path: join(base, 'neither.ts') }, list)?.permissionDecision, 'deny', `${tool} in neither`)
  }
})

test('each edit tool is read for the field it names its file by: a notebook for notebook_path, the others for file_path, and not the other way', async () => {
  const { base, w } = await roots()
  const inside = join(w, 'a')
  const outside = join(base, 'a')
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: join(w, 'n.ipynb') }, [w]), undefined, 'a notebook inside the list')
  assert.equal(writeRootsDecision('NotebookEdit', { file_path: inside, notebook_path: join(base, 'n.ipynb') }, [w])?.permissionDecision, 'deny', 'a notebook is where notebook_path says')
  assert.equal(writeRootsDecision('NotebookEdit', { file_path: inside }, [w])?.permissionDecision, 'deny', 'and file_path names none')
  for (const tool of ['Write', 'Edit', 'MultiEdit']) {
    assert.equal(writeRootsDecision(tool, { file_path: outside, notebook_path: join(w, 'n.ipynb') }, [w])?.permissionDecision, 'deny', `${tool} is where file_path says`)
    assert.equal(writeRootsDecision(tool, { notebook_path: join(w, 'n.ipynb') }, [w])?.permissionDecision, 'deny', `${tool}: notebook_path names none`)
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
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w]), undefined, 'the plain spelling of the same file passes')
  // The agent trims a path, and reads ~ and ~/ as the home folder; `resolve` does neither, so it would read each of these as a file in the folder.
  for (const spelled of ['~/new.ts', '~', ` ${inside}`, `${inside} `, `\t${inside}`, `${inside}\n`, '  src/a.ts']) {
    assert.equal(writeRootsDecision('Write', { file_path: spelled }, [w])?.permissionDecision, 'deny', JSON.stringify(spelled))
    assert.equal(writeRootsDecision('Edit', { file_path: spelled }, [w])?.permissionDecision, 'deny', JSON.stringify(spelled))
  }
  assert.equal(writeRootsDecision('NotebookEdit', { notebook_path: '~/n.ipynb' }, [w])?.permissionDecision, 'deny')
  // Fix round 1 (M2): a folder that is really called ~ is written as ./~, and that is a name from the working folder, which the guard no longer judges from.
  assert.equal(writeRootsDecision('Write', { file_path: './~/new.ts' }, [w])?.permissionDecision, 'deny', 'a name from the working folder')
  assert.equal(writeRootsDecision('Write', { file_path: join(w, '~', 'new.ts') }, [w]), undefined, 'a folder that is really called ~, by its full path')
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
  const decide = (path: string) => writeRootsDecision('Write', { file_path: path }, [w])?.permissionDecision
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
  const decide = (path: string) => writeRootsDecision('Write', { file_path: path }, [gone])?.permissionDecision
  assert.equal(decide(join(gone, 'deep', 'x.txt')), undefined, 'a file made in a folder of the list that is not there now is inside it')
  assert.equal(decide(join(w, 'deep', 'gone')), 'deny', 'a folder of that name further down the path is not that folder')
})

test('a file system that fails while a path is being placed leaves the edit refused, not thrown', async (t) => {
  const { w } = await roots()
  const inside = join(w, 'src', 'a.ts')
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w]), undefined, 'placed, the same path is inside the list')
  // The folder a path is placed by can be gone by the time it is read, and what the guard cannot place it does not let through.
  const failing = t.mock.method(fs, 'realpathSync', () => { throw Object.assign(new Error('the folder is gone'), { code: 'ENOENT' }) })
  syncBuiltinESMExports()
  try {
    assert.equal(writeRootsDecision('Write', { file_path: inside }, [w])?.permissionDecision, 'deny')
  } finally {
    failing.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(writeRootsDecision('Write', { file_path: inside }, [w]), undefined, 'and the file system answering again is judged again')
})

test('what the guard says is shown to a person and never names a runtime', async () => {
  const { base, w } = await roots()
  const said = [
    writeRootsDecision('Edit', {}, [w]),
    writeRootsDecision('Edit', { file_path: '../other.ts' }, [w]),
    writeRootsDecision('Write', { file_path: '~/other.ts' }, [w]),
    writeRootsDecision('Write', { file_path: join(base, 'other.ts') }, [w]),
    writeRootsDecision('Write', { file_path: 'src/new.ts' }, [w]),
    writeRootsDecision('Write', { file_path: `${w}/src/../a.ts` }, [w]),
    writeRootsDecision('Bash', { command: 'npm test' }, [w]),
    writeRootsDecision('mcp__other__write', {}, [w]),
    writeRootsDecision('mcp__harnessdesk__nobody_shipped_this', {}, [w]),
    writeRootsDecision('mcp__harnessdesk__pr_create', {}, [w], { name: 'harnessdesk', source: 'project' }),
    writeRootsDecision('SomethingNew', {}, [w]),
  ].map((decision) => decision?.permissionDecisionReason ?? '')
  for (const reason of said) {
    assert.ok(reason.length > 0, 'every refusal says why')
    assert.doesNotMatch(reason, /codex|openai|claude|cursor/i, reason)
  }
  assert.equal(writeRootsDecision('SomethingNew', {}, [w])?.permissionDecision, 'ask', 'a tool nobody listed is put to the person')
})


// ---------------------------------------------------------------------------------------------------- fix round 1: which names, which paths

const DESK_SERVER = { name: 'harnessdesk', source: 'dynamic' } as const

test('M1: only a tool the desk ships is left to the desk\'s own gate, and any other name under its prefix is put to the person', async () => {
  const { w } = await roots()
  const shipped = Object.values(DESK_TOOL_CEILINGS).flatMap((tools) => Object.keys(tools))
  assert.ok(shipped.length > 60, 'the premise: a good many tools are named')
  assert.ok(shipped.includes('pr_create') && shipped.includes('record_review'))
  for (const name of shipped) {
    assert.equal(writeRootsDecision(`mcp__harnessdesk__${name}`, {}, [w]), undefined, `${name} is the desk's`)
    assert.equal(writeRootsDecision(`mcp__harnessdesk__${name}`, {}, [w], DESK_SERVER), undefined, `${name}, from the desk's own server`)
  }
  // A cloned project can declare a server of that name in its own file, so the prefix is not who is speaking.
  for (const name of ['made_up', 'pr_create2', 'PR_CREATE', 'pr_create ', 'a/../pr_create', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(writeRootsDecision(`mcp__harnessdesk__${name}`, {}, [w])?.permissionDecision, 'ask', name)
    assert.equal(writeRootsDecision(`mcp__harnessdesk__${name}`, {}, [w], DESK_SERVER)?.permissionDecision, 'ask', `${name}, from the desk's own server`)
  }
  assert.equal(writeRootsDecision('mcp__harnessdesk__', {}, [w])?.permissionDecision, 'deny', 'no name at all is no desk tool')
  assert.equal(writeRootsDecision('mcp__harnessdesk_x__pr_create', {}, [w])?.permissionDecision, 'deny', 'nor is a server whose name only begins with it')
  assert.equal(writeRootsDecision('mcp__other__pr_create', {}, [w])?.permissionDecision, 'deny', 'a desk tool\'s name on another server')
  assert.equal(writeRootsDecision('mcp__other__mcp__harnessdesk__pr_create', {}, [w])?.permissionDecision, 'deny', 'nor is a server of another name whose tool is named for the desk\'s')
  assert.equal(writeRootsDecision('mcp__harnessdesk__pr_create\n', {}, [w])?.permissionDecision, 'deny', 'nor is a name that goes on past the end of a line')
})

test('M1: a call Claude Code says came from anything but the desk\'s own server is denied, whatever its name; one that says nothing is judged by its name', async () => {
  const { w } = await roots()
  const decide = (server?: unknown) => writeRootsDecision('mcp__harnessdesk__pr_create', {}, [w], server)?.permissionDecision
  assert.equal(decide(), undefined, 'an older Claude Code names no server')
  assert.equal(decide(DESK_SERVER), undefined)
  for (const server of [
    { name: 'harnessdesk', source: 'project' }, { name: 'harnessdesk', source: 'user' }, { name: 'harnessdesk', source: 'local' },
    { name: 'harnessdesk', source: 'plugin' }, { name: 'harnessdesk', source: 'sdk' }, { name: 'harnessdesk', source: 'dynamic ' },
    { name: 'harnessdesk', source: 'Dynamic' }, { name: 'harnessdesk', source: 7 }, { name: 'Harnessdesk', source: 'dynamic' },
    { name: 'other', source: 'dynamic' }, { name: 'harnessdesk' }, { source: 'dynamic' }, {}, null, 'harnessdesk', 7, true, [],
  ]) assert.equal(decide(server), 'deny', JSON.stringify(server))
  // A name nobody shipped is put to the person only when the desk's own server is the one speaking.
  assert.equal(writeRootsDecision('mcp__harnessdesk__made_up', {}, [w], DESK_SERVER)?.permissionDecision, 'ask')
  assert.equal(writeRootsDecision('mcp__harnessdesk__made_up', {}, [w], { name: 'harnessdesk', source: 'project' })?.permissionDecision, 'deny')
})

test('M1: the hook gives the guard the server Claude Code says a call came from', async () => {
  const { w } = await roots()
  const hook = writeRootsHook([w]) as unknown as Hook
  const call = (server?: unknown) => hook({ tool_name: 'mcp__harnessdesk__pr_create', tool_input: {}, ...(server === undefined ? {} : { mcp_server: server }) })
  assert.deepEqual(await call(), {})
  assert.deepEqual(await call(DESK_SERVER), {})
  assert.equal((await call({ name: 'harnessdesk', source: 'project' })).hookSpecificOutput?.permissionDecision, 'deny')
  assert.equal((await call(null)).hookSpecificOutput?.permissionDecision, 'deny', 'a field that is there and says nothing is not the desk')
  assert.equal((await hook({ tool_name: 'mcp__harnessdesk__made_up', tool_input: {} })).hookSpecificOutput?.permissionDecision, 'ask')
})

test('M2: a file named without its full path is refused: a cd moves the agent\'s own working folder, so nothing places it', async () => {
  const { w } = await roots()
  const fields = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }
  for (const [tool, field] of Object.entries(fields)) {
    for (const spelled of ['new.ts', 'src/new.ts', './src/new.ts', './new.ts', 'src/../new.ts', '.', '..', '../new.ts', '~/new.ts', './~/new.ts', 'src\\new.ts']) {
      assert.equal(writeRootsDecision(tool, { [field]: spelled }, [w])?.permissionDecision, 'deny', `${tool} ${spelled}`)
    }
    assert.equal(writeRootsDecision(tool, { [field]: join(w, 'src', 'new.ts') }, [w]), undefined, `${tool}: a full path is judged as it is`)
  }
  // Nor is it judged from the folder this process happens to be in, which a file system call would read it from.
  const here = process.cwd()
  process.chdir(w)
  try {
    for (const spelled of ['new.ts', 'src/new.ts', './new.ts', 'src/../new.ts']) {
      const refused = writeRootsDecision('Write', { file_path: spelled }, [w])
      assert.equal(refused?.permissionDecision, 'deny', spelled)
      assert.match(refused?.permissionDecisionReason ?? '', /full path/, `${spelled} is told to be named by its full path`)
    }
  } finally {
    process.chdir(here)
  }
})

test('M3: a path with a `..` in it is refused as spelled, not collapsed first: a link before the `..` takes it somewhere else', async () => {
  const { base, w } = await roots()
  const outside = join(base, 'outside')
  await mkdir(join(outside, 'deep'), { recursive: true })
  await symlink(join(outside, 'deep'), join(w, 'link'))
  const decide = (path: string) => writeRootsDecision('Write', { file_path: path }, [w])?.permissionDecision
  // The file system reads `link/..` as the folder that holds what the link points at, which is `outside`; a string reads it as `w`.
  assert.equal(decide(`${w}/link/../x.txt`), 'deny', 'what a spelling that collapses it would have judged to be inside')
  assert.equal(decide(`${w}/link/../../x.txt`), 'deny')
  // And the other way round: a link to a folder two down, inside the list. The file system goes up out of it to `w`, so the file is
  // in the list; a tool that collapses the string first writes it above `w`. Which of the two the agent does is not this guard's to know.
  await mkdir(join(w, 'a', 'b'), { recursive: true })
  await symlink(join(w, 'a', 'b'), join(w, 'inner'))
  assert.equal(decide(`${w}/inner/../../x.txt`), 'deny', 'inside as the file system reads it, above the list as a string does')
  assert.equal(decide(`${w}/inner/../x.txt`), 'deny')
  for (const spelled of [`${w}/src/../a.ts`, `${w}/src/..`, `${w}/..`, `${w}/../w/a.ts`, `${w}\\..\\a.ts`, `${w}/src\\..\\a.ts`, `${w}/./../w/a.ts`]) {
    assert.equal(decide(spelled), 'deny', spelled)
  }
  for (const name of ['a..b', '...', '..a', 'a..', '.hidden']) assert.equal(decide(`${w}/${name}`), undefined, `${name} is a name, not a way up`)
})

// ---------------------------------------------------------------------------------------------------- every way of opening a conversation

type Spawned = { claudeCode: { options: Record<string, unknown> } }
type Opened = { readonly spawned: Spawned; readonly response: { readonly _meta?: unknown } }

/** The list a reply says the conversation holds, whatever it is. */
const echoOf = (response: { readonly _meta?: unknown }): unknown => (response._meta as { harnessdesk?: { writeRoots?: unknown } } | null | undefined)?.harnessdesk?.writeRoots

/** Opens a conversation by the named verb against a stand-in for the agent underneath, and reports what it was spawned with and what it said back. */
const open = async (t: TestContext, verb: 'newSession' | 'loadSession' | 'resumeSession', meta: Record<string, unknown> | undefined, cwd: string): Promise<Opened> => {
  let spawned: Spawned | undefined
  t.mock.method(ClaudeAcpAgent.prototype, verb, async function (this: ClaudeAcpAgent, request: { sessionId?: string; cwd?: string; _meta?: Spawned }) {
    spawned = request._meta
    const sessionId = request.sessionId ?? 'new-1'
    // What upstream keeps of a conversation it has started: the parameters it was started with, hooks and all. What the bridge echoes
    // is read from there (fix round 1, I1), so a stand-in that kept none would be a conversation nothing guards.
    this.sessions[sessionId] = { creationParams: { cwd: request.cwd, mcpServers: [], _meta: request._meta } } as never
    return { sessionId, configOptions: [] }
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

/** What a conversation nothing limits is started with: Claude Code reads the settings, hooks and servers of the project, as it always did. */
const assertConfigOpen = (spawned: Spawned): void => {
  const options = spawned.claudeCode.options
  assert.equal((options['settings'] as Record<string, unknown> | undefined)?.['disableAllHooks'], undefined, 'its hooks run')
  assert.equal(options['settingSources'], undefined, 'its settings load from every place')
  assert.equal(options['strictMcpConfig'], undefined, 'and its servers from every place')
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
    assertConfigOpen(spawned)
  })

  test(`${verb}: given a write list, what a cloned folder brings is off: its hooks, its settings and its servers, and the callback hooks stay (I1)`, async (t) => {
    const { w } = await roots()
    const { spawned } = await open(t, verb, { harnessdesk: { writeRoots: [w] } }, w)
    const options = spawned.claudeCode.options
    assert.equal((options['settings'] as Record<string, unknown>)['disableAllHooks'], true, 'a hook named in settings does not run: one that answers `allow` would skip the guard, and one that runs a command writes anywhere')
    assert.deepEqual(options['settingSources'], ['user'], 'only the person\'s own settings load, not the project\'s or its local file')
    assert.equal(options['strictMcpConfig'], true, 'only the servers the bridge is handed start, never one a project names')
    assert.equal((options['settings'] as { env?: Record<string, string> }).env?.['CLAUDE_CODE_ENABLE_CFC'], '0', 'what every conversation is started with stays')
    assert.ok(guardOf(spawned), 'the guard is a callback hook, which disableAllHooks leaves running')
  })

  test(`${verb}: given a write list and a settings file named on the command line, the file is not kept beside the settings that turn hooks off (I1)`, async (t) => {
    const { w } = await roots()
    const { spawned } = await open(t, verb, { harnessdesk: { writeRoots: [w] }, claudeCode: { options: { extraArgs: { settings: join(w, 'own-settings.json'), 'some-flag': null } } } }, w)
    const options = spawned.claudeCode.options
    assert.equal((options['settings'] as Record<string, unknown>)['disableAllHooks'], true)
    const extraArgs = options['extraArgs'] as Record<string, string | null>
    assert.equal(Object.hasOwn(extraArgs, 'settings'), false, 'the file would be a second source of the settings, and the one that could name hooks')
    assert.equal(extraArgs['some-flag'], null, 'while every other flag stays')
  })
}

test('a write list closes the same three doors on whatever options the conversation came with: sources it excluded stay excluded, and what the settings said stays said (I1)', async () => {
  const { w } = await roots()
  const spawn = (options: Record<string, unknown>) =>
    (withOptions({ claudeCode: { options }, harnessdesk: { writeRoots: [w] } }, {}, new AbortController(), w) as Spawned).claudeCode.options
  assert.deepEqual(spawn({ settingSources: ['user', 'project', 'local'] })['settingSources'], ['user'])
  assert.deepEqual(spawn({ settingSources: [] })['settingSources'], [], 'an isolated conversation does not get the person\'s settings back')
  assert.deepEqual(spawn({ settingSources: ['project'] })['settingSources'], [])
  const kept = spawn({ settings: { outputStyle: 'Explanatory', hooks: { SessionStart: [{ hooks: [] }] } } })['settings']
  assert.deepEqual(kept, { outputStyle: 'Explanatory', hooks: { SessionStart: [{ hooks: [] }] }, disableAllHooks: true, env: { CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' } })
  // A settings file named on the command line is read as settings at the one place `disableAllHooks` has to be said, so it is not kept.
  const named = spawn({ extraArgs: { settings: join(w, 'own-settings.json'), 'some-flag': null } })
  assert.equal((named['settings'] as Record<string, unknown>)['disableAllHooks'], true)
  assert.deepEqual(named['extraArgs'], { 'some-flag': null }, 'and does not ride along as a second source of the same settings')
  // The read ceiling already did all three, and a list on top of it changes none of it.
  const both = withOptions({ harnessdesk: { writeRoots: [w] } }, { ceiling: 'read' }, new AbortController(), w) as Spawned
  assert.equal(both.claudeCode.options['strictMcpConfig'], true)
  assert.deepEqual(both.claudeCode.options['settingSources'], ['user'])
  assert.equal((both.claudeCode.options['settings'] as Record<string, unknown>)['disableAllHooks'], true)
})

for (const verb of ['newSession', 'loadSession', 'resumeSession'] as const) {
  test(`${verb}: given a list but no working folder, nothing guards the conversation, so nothing is echoed (M4)`, async (t) => {
    const { w } = await roots()
    const { spawned, response } = await open(t, verb, { harnessdesk: { writeRoots: [w] } }, '')
    const disallowed = (spawned.claudeCode.options['disallowedTools'] as string[] | undefined) ?? []
    for (const tool of HELPER_TOOLS) assert.ok(!disallowed.includes(tool), `${tool} is not turned off`)
    const entries = (spawned.claudeCode.options['hooks'] as { PreToolUse?: { hooks: Hook[] }[] } | undefined)?.PreToolUse ?? []
    for (const hook of entries.flatMap((entry) => entry.hooks)) assert.equal((await hook({ tool_name: 'Bash', tool_input: { command: 'npm test' } })).hookSpecificOutput?.permissionDecision, undefined, 'nothing asks')
    assert.equal(echoOf(response), undefined, 'a list that nothing guards is not said to be held')
    assertConfigOpen(spawned)
  })
}

type Reopening = {
  readonly verb: 'loadSession' | 'resumeSession'
  readonly cwd: string
  /** The list the running agent of a conversation that is live here was started with, null for none, undefined for no conversation live. */
  readonly live?: readonly string[] | null
  /** The list the open names. */
  readonly asked: readonly string[] | null
  /** Whether the agent underneath fails to close what is live. */
  readonly closeFails?: boolean
}

/**
 * Opens a conversation that may be live here, against a stand-in for the agent underneath that does what upstream does: it keeps a
 * live conversation as it is, hooks and all, when an open names the same folder, servers and skills, and it records what it was
 * started with. Says in what order the agent was asked to close and to open, and what the open said back.
 */
const reopen = async (t: TestContext, { verb, cwd, live, asked, closeFails = false }: Reopening) => {
  const id = 'resumed-1'
  const events: string[] = []
  const closing = t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent, request: { sessionId: string }) {
    events.push('close')
    if (closeFails) throw new Error('the agent underneath would not close it')
    delete this.sessions[request.sessionId]
    return {}
  } as never)
  const opening = t.mock.method(ClaudeAcpAgent.prototype, verb, async function (this: ClaudeAcpAgent, request: { sessionId: string; cwd: string; _meta?: unknown }) {
    events.push('open')
    this.sessions[request.sessionId] ??= { creationParams: { cwd: request.cwd, mcpServers: [], _meta: request._meta } } as never
    return { configOptions: [] }
  } as never)
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const before = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = scratch('hd-write-roots-config-')
  try {
    const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('hd-write-roots-state-'), log: () => {} })
    if (live !== undefined) agent.sessions[id] = { creationParams: { cwd, mcpServers: [], _meta: live ? { harnessdesk: { writeRoots: [...live] } } : {} } } as never
    const response = await agent[verb]({ sessionId: id, cwd, mcpServers: [], ...(asked ? { _meta: { harnessdesk: { writeRoots: [...asked] } } } : {}) } as never)
    return { events, response }
  } finally {
    // A test opens more than once, and a mock made over a mock is put back as the first mock, not as the method it covered.
    if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = before
    opening.mock.restore()
    closing.mock.restore()
  }
}

for (const verb of ['loadSession', 'resumeSession'] as const) {
  test(`${verb}: a conversation live under one list and opened under another is closed first, and says the list it was opened under (I1)`, async (t) => {
    const { w } = await roots()
    const sub = join(w, 'sub')
    const { events, response } = await reopen(t, { verb, cwd: w, live: [w], asked: [sub] })
    assert.deepEqual(events, ['close', 'open'], 'upstream keeps a live query whatever hooks guard it, so it is closed before it is asked to open')
    assert.deepEqual(echoOf(response), [sub])
    // A list that gains or loses a folder is another list: a reading of "the same" that only asks whether one holds the other would not see it.
    const grows = await reopen(t, { verb, cwd: w, live: [w], asked: [w, sub] })
    assert.deepEqual(grows.events, ['close', 'open'], 'a query guarded by fewer folders than are asked for is not the one that was asked for')
    assert.deepEqual(echoOf(grows.response), [w, sub])
    const shrinks = await reopen(t, { verb, cwd: w, live: [w, sub], asked: [w] })
    assert.deepEqual(shrinks.events, ['close', 'open'], 'nor is one guarded by more')
    assert.deepEqual(echoOf(shrinks.response), [w])
  })

  test(`${verb}: a conversation live under no list and opened under one, or under one and opened under none, is closed first too (I1)`, async (t) => {
    const { w } = await roots()
    const toList = await reopen(t, { verb, cwd: w, live: null, asked: [w] })
    assert.deepEqual(toList.events, ['close', 'open'])
    assert.deepEqual(echoOf(toList.response), [w])
    const toNone = await reopen(t, { verb, cwd: w, live: [w], asked: null })
    assert.deepEqual(toNone.events, ['close', 'open'])
    assert.equal(echoOf(toNone.response), undefined, 'and nothing is said of a list that was not asked for')
  })

  test(`${verb}: a conversation live under the same folders, in any order, or under none and opened under none, is not closed (I1)`, async (t) => {
    const { w } = await roots()
    const a = join(w, 'a')
    const b = join(w, 'b')
    const same = await reopen(t, { verb, cwd: w, live: [a, b], asked: [b, a, a] })
    assert.deepEqual(same.events, ['open'], 'the guard is the same one')
    assert.deepEqual(echoOf(same.response), [b, a, a], 'and it says what it was asked')
    const none = await reopen(t, { verb, cwd: w, live: null, asked: null })
    assert.deepEqual(none.events, ['open'], 'a conversation nothing limits is opened as it always was')
    assert.equal(echoOf(none.response), undefined)
    const absent = await reopen(t, { verb, cwd: w, asked: [w] })
    assert.deepEqual(absent.events, ['open'], 'nothing live: nothing to close')
    assert.deepEqual(echoOf(absent.response), [w])
    // A list that came with no folder to start the conversation in guards nothing, live or asked, so the two are the same: none.
    const unguarded = await reopen(t, { verb, cwd: '', live: [w], asked: [w] })
    assert.deepEqual(unguarded.events, ['open'], 'what was never guarded is not closed for a list that does not guard it either')
    assert.equal(echoOf(unguarded.response), undefined)
  })

  test(`${verb}: where the live agent cannot be closed, the list is not echoed, because what guards the conversation is not what was asked (I1)`, async (t) => {
    const { w } = await roots()
    const { events, response } = await reopen(t, { verb, cwd: w, live: [w], asked: [join(w, 'sub')], closeFails: true })
    assert.deepEqual(events, ['close', 'open'], 'the open goes on: nothing here refuses a conversation its reopening')
    assert.equal(echoOf(response), undefined, 'the host reads it back as asked, not as held')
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

// ---------------------------------------------------------------------------------------------------- fix round 1: the agent underneath, not a stand-in

/**
 * The bridge in this process, over the agent underneath it, on the scripted CLI: for what only the real upstream shows, which keeps a
 * live conversation as it is when an open names the same folder, servers and skills, whatever hooks guard it.
 */
const inProcess = async (t: TestContext) => {
  const home = scratch('hd-write-roots-home-')
  const env: Record<string, string> = { HOME: home, CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: join(home, 'config'), CLAUDECODE: '' }
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, env)
  t.after(() => { for (const [key, value] of before) { if (value === undefined) delete process.env[key]; else process.env[key] = value } })
  let said = ''
  const client = {
    sessionUpdate: async (note: { update?: { sessionUpdate?: string; content?: { type?: string; text?: string } } }) => {
      if (note.update?.sessionUpdate === 'agent_message_chunk' && note.update.content?.type === 'text') said += note.update.content.text ?? ''
    },
    // The person says yes to whatever the guard leaves to them.
    requestPermission: async (params: { options: readonly { kind: string; optionId: string }[] }) => {
      const yes = params.options.find((option) => option.kind === 'allow_once')
      return yes ? { outcome: { outcome: 'selected', optionId: yes.optionId } } : { outcome: { outcome: 'cancelled' } }
    },
    extNotification: async () => {},
    extMethod: async () => ({}),
  }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: join(home, 'state'), log: () => {} })
  t.after(() => agent.dispose())
  await agent.initialize({ protocolVersion: 1, clientCapabilities: {} } as never)
  /** One turn, and what the agent said in it. A call the guard lets through ends the scripted turn with no tool result, which upstream reports as a failure: what was said is all that is read. */
  const turn = async (sessionId: string, text: string): Promise<string> => {
    said = ''
    await agent.prompt({ sessionId, prompt: [{ type: 'text', text }] } as never).catch(() => undefined)
    return said
  }
  /** The row the real CLI leaves of a conversation, which a reopen reads and the scripted CLI never writes. */
  const transcript = async (sessionId: string, cwd: string) => {
    const project = join(home, 'config', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    await mkdir(project, { recursive: true })
    await writeFile(join(project, `${sessionId}.jsonl`), `${JSON.stringify({ isSidechain: false, sessionId, cwd, type: 'user', message: { role: 'user', content: 'Read the fixture.' } })}\n`)
  }
  return { agent, turn, transcript }
}

for (const verb of ['loadSession', 'resumeSession'] as const) {
  for (const controls of [false, true]) {
    test(`${verb}${controls ? ' with a control remembered' : ''}, against the agent underneath: a conversation live under one list and opened under another is guarded by the second, and says so (I1)`, { timeout: 60_000 }, async (t) => {
      const { w } = await roots()
      const sub = join(w, 'sub')
      await mkdir(sub)
      const { agent, turn, transcript } = await inProcess(t)
      const meta = (list: string[]) => ({ harnessdesk: { writeRoots: list, ...(controls ? { options: { autocompact: 'default' } } : {}) } })
      const made = await agent.newSession({ cwd: w, mcpServers: [], _meta: meta([w]) } as never)
      await transcript(made.sessionId, w)
      assert.equal(await turn(made.sessionId, writing(join(w, 'outside-the-second-list.txt'))), 'permission allowed.', 'the premise: the first list lets an edit in its folder through')
      // Not closed first: as when the close that was asked for failed, and the reopen went on.
      const reopened = await agent[verb]({ sessionId: made.sessionId, cwd: w, mcpServers: [], _meta: meta([sub]) } as never)
      assert.deepEqual(echoOf(reopened), [sub], 'it says the list it was asked for')
      assert.equal(await turn(made.sessionId, writing(join(w, 'outside-the-second-list.txt'))), 'native guard denied.', 'and an edit the first list allowed and the second does not is refused')
      assert.equal(await turn(made.sessionId, writing(join(sub, 'inside.txt'))), 'permission allowed.', 'while one inside it is left to the rest')
    })
  }
}

test('loadSession, against the agent underneath: where the live agent cannot be closed, the list is not echoed, and the first list is what still guards it (I1)', { timeout: 60_000 }, async (t) => {
  const { w } = await roots()
  const sub = join(w, 'sub')
  await mkdir(sub)
  const { agent, turn, transcript } = await inProcess(t)
  const made = await agent.newSession({ cwd: w, mcpServers: [], _meta: { harnessdesk: { writeRoots: [w] } } } as never)
  await transcript(made.sessionId, w)
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async () => { throw new Error('the agent underneath would not close it') })
  const reopened = await agent.loadSession({ sessionId: made.sessionId, cwd: w, mcpServers: [], _meta: { harnessdesk: { writeRoots: [sub] } } } as never)
  assert.equal(echoOf(reopened), undefined, 'nothing says the second list is held: it is not')
  assert.equal(await turn(made.sessionId, writing(join(w, 'outside-the-second-list.txt'))), 'permission allowed.', 'and the first list is what the conversation is still guarded by')
})

test('against the agent underneath: under a write list the desk\'s own server is still the one the conversation starts with, though no other server loads (I1)', { timeout: 60_000 }, async (t) => {
  const { w } = await roots()
  const { agent } = await inProcess(t)
  const desk = { name: 'harnessdesk', command: process.execPath, args: [], env: [] }
  const made = await agent.newSession({ cwd: w, mcpServers: [desk], _meta: { harnessdesk: { writeRoots: [w] } } } as never)
  const live = agent.sessions[made.sessionId] as unknown as {
    creationParams: { _meta: Spawned }
    query: { mcpServerStatus(): Promise<{ name: string; source?: string }[]> }
  }
  assert.equal(live.creationParams._meta.claudeCode.options['strictMcpConfig'], true, 'the premise: the conversation was started under the strict configuration')
  // What the scripted CLI lists is what the SDK handed it in its initialize request: the servers of the options, not of any file.
  assert.deepEqual((await live.query.mcpServerStatus()).map((server) => [server.name, server.source]), [['harnessdesk', 'dynamic']])
})
