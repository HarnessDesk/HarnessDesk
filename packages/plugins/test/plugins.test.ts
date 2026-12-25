import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'

import { ExtensionKernel, setTeamEngine, type HarnessContext, type HarnessPlugin, type TeamEngine } from '@harnessdesk/cordis-host'
import { runtimeId, type ContributionId, type SessionId, type ToolResult } from '@harnessdesk/protocol'

import {
  builtinPlugins,
  callSignature,
  checkpointPlugin,
  filesPlugin,
  htmlToText,
  recoveryHint,
  renderTodos,
  todoPlugin,
  gitPlugin,
  testsPlugin,
  guardrailsPlugin,
  searchPlugin,
  webPlugin,
  teamPlugin,
} from '../src/index.js'

/**
 * The built-in plugins, exercised through the real kernel.
 *
 * Running them through `ExtensionKernel` rather than calling their `apply`
 * directly is the point: these are the tests that would catch a plugin that
 * works in isolation but registers nothing under the permission gate.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

const text = (result: ToolResult): string =>
  result.ok && result.content[0]?.type === 'text' ? result.content[0].text : `!${result.ok ? '' : result.error}`

const toolNamed = (kernel: ExtensionKernel, name: string): ContributionId => {
  const found = kernel.list('tool').find((entry) => entry.name === name)
  assert.ok(found, `no tool named ${name}`)
  return found.id
}

test('await_member requires only member and maps block_ms to the host option', async (t) => {
  const calls: unknown[] = []
  setTeamEngine({
    awaitMember: async (scope: unknown, options: unknown) => { calls.push({ scope, options }); return 'idle; cycle: 8' },
  } as unknown as TeamEngine)
  t.after(() => setTeamEngine(null))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(teamPlugin)
  await settle()
  const tool = kernel.list('tool').find((entry) => entry.name === 'await_member')!
  assert.ok(tool)
  assert.deepEqual(tool.inputSchema.required, ['member'])
  const result = await kernel.invokeTool(tool.id, { member: 'Reviewer', cycle: 7, block_ms: 2345 }, {
    runtime: runtimeId('codex'), sessionId: 'one' as SessionId,
  })
  assert.equal(text(result), 'idle; cycle: 8')
  assert.deepEqual((calls[0] as { options: unknown }).options, { member: 'Reviewer', cycle: 7, blockMs: 2345 })
})

// ---------------------------------------------------------------- pure logic

test('htmlToText drops scripts and styles rather than reading them aloud', () => {
  const html = '<html><head><style>a{}</style><script>evil()</script></head><body><p>Hello</p><p>World</p></body></html>'
  const result = htmlToText(html)
  assert.equal(result.includes('evil'), false)
  assert.equal(result.includes('a{}'), false)
  assert.match(result, /Hello/)
  assert.match(result, /World/)
})

test('htmlToText decodes entities and collapses whitespace', () => {
  assert.equal(htmlToText('<p>a &amp; b &lt;c&gt;&nbsp;d</p>'), 'a & b <c> d')
})

test('callSignature ignores key order, so a reordered repeat still counts', () => {
  assert.equal(
    callSignature('read', { path: 'a', limit: 2 }),
    callSignature('read', { limit: 2, path: 'a' }),
  )
  assert.notEqual(callSignature('read', { path: 'a' }), callSignature('read', { path: 'b' }))
  assert.notEqual(callSignature('read', { path: 'a' }), callSignature('write', { path: 'a' }))
})

test('renderTodos marks each status distinctly', () => {
  const rendered = renderTodos([
    { task: 'first', status: 'done' },
    { task: 'second', status: 'inProgress' },
    { task: 'third', status: 'pending' },
  ])
  assert.match(rendered, /\[x\] 1\. first/)
  assert.match(rendered, /\[~\] 2\. second/)
  assert.match(rendered, /\[ \] 3\. third/)
})

test('recoveryHint names a command the user can actually run', () => {
  assert.match(recoveryHint('abc123'), /git restore --source abc123/)
})

// ------------------------------------------------------------------ registry

test('every built-in plugin loads active and registers something', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  for (const plugin of builtinPlugins) await kernel.load(plugin)
  await settle()

  for (const plugin of kernel.plugins()) {
    assert.equal(
      plugin.state.type,
      'active',
      `${plugin.identity.id} is ${plugin.state.type}`,
    )
    assert.ok(
      plugin.contributions.length > 0,
      `${plugin.identity.id} contributed nothing`,
    )
  }
})

test('every built-in tool has a short human title', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  for (const plugin of builtinPlugins) await kernel.load(plugin)
  await settle()

  const tools = kernel.list('tool')
  assert.ok(tools.length > 0)
  for (const tool of tools) {
    assert.ok(tool.title, `${tool.namespace}/${tool.name} has no title`)
    assert.equal(tool.title, tool.title.trim())
    assert.ok(tool.title.length <= 60, `${tool.name} needs a short title`)
  }
})

test('no built-in plugin asks for more than it needs', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  for (const plugin of builtinPlugins) await kernel.load(plugin)
  await settle()

  for (const plugin of kernel.plugins()) {
    // Nothing built in needs to write to the workspace: Codex applies its own
    // patches, and a plugin that can write is a plugin that can clobber.
    assert.equal(
      plugin.permissions.workspace.write,
      false,
      `${plugin.identity.id} requests workspace write`,
    )
    assert.notEqual(
      plugin.permissions.network.hosts.includes('*'),
      true,
      `${plugin.identity.id} requests unrestricted network access`,
    )
  }
})

// ---------------------------------------------------------------------- todo

test('a rewrite that adds an item does not reopen what is already done', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  await kernel.invokeTool(write, { tasks: [{ task: 'design', status: 'done' }, { task: 'build' }] }, {})

  // A model that re-sends the list to append one item, and does not repeat
  // the statuses, must not silently reopen finished work.
  const rewritten = await kernel.invokeTool(write, { tasks: ['design', 'build', 'ship'] }, {})
  assert.match(text(rewritten), /\[x\] 1\. design/)
  assert.match(text(rewritten), /\[ \] 3\. ship/)

  // An explicit status is still the model's to set, in both directions.
  const reopened = await kernel.invokeTool(write, { tasks: [{ task: 'design', status: 'pending' }] }, {})
  assert.match(text(reopened), /\[ \] 1\. design/)
})

test('the task list is contributed as context only when it has items', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  assert.deepEqual(await kernel.resolveContext({}), [], 'empty list adds nothing to the turn')

  await kernel.invokeTool(toolNamed(kernel, 'todo_write'), { tasks: ['ship it'] }, {})
  const context = await kernel.resolveContext({})
  assert.equal(context.length, 1)
  assert.match(context[0]?.text ?? '', /ship it/)
})

// ---------------------------------------------------------------- guardrails

test('repeated identical calls escalate to the user, once', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()

  const call = () =>
    kernel.runHooks({
      event: 'preToolUse',
      toolName: 'read_file',
      arguments: { path: 'a.ts' },
      scope: {},
    })

  assert.equal((await call()).decision, 'allow')
  assert.equal((await call()).decision, 'allow')
  const third = await call()
  assert.equal(third.decision, 'ask', 'the third identical call asks')

  // Asking again on every subsequent repeat would turn one loop into a stream
  // of prompts.
  assert.equal((await call()).decision, 'allow')
})

test('repeated screenshots ask only after the picture stops changing', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()

  const call = { toolName: 'browser_screenshot', arguments: {}, scope: {} }
  const before = () => kernel.runHooks({ ...call, event: 'preToolUse' })
  const after = (frame: number) => kernel.runHooks({
    ...call,
    event: 'postToolUse',
    result: { ok: true, content: [
      { type: 'text', text: 'Moving page' },
      { type: 'image', url: `data:image/png;base64,${Buffer.from([frame]).toString('base64')}` },
    ] },
  })

  for (let frame = 1; frame <= 12; frame += 1) {
    assert.equal((await before()).decision, 'allow', `capture ${frame} of the moving page`)
    await after(frame)
  }

  assert.equal((await before()).decision, 'allow', 'the second call with the same picture is allowed')
  await after(12)
  assert.equal((await before()).decision, 'ask', 'the third call asks after two matching pictures')
  await after(12)
  assert.equal((await before()).decision, 'allow', 'the same loop asks once')
})

test('observations separated by other tool calls only trip the consecutive limit', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()
  const call = (toolName: string, args: unknown) => kernel.runHooks({ event: 'preToolUse', toolName, arguments: args, scope: {} })

  for (const tool of ['browser_screenshot', 'mcp__harnessdesk__browser_screenshot', 'server_list', 'read_file']) {
    await kernel.runHooks({ event: 'preTurn', scope: {} })
    for (let round = 1; round <= 12; round += 1) {
      assert.equal((await call(tool, {})).decision, 'allow', `${tool} after other work, call ${round}`)
      assert.equal((await call('browser_click', { x: round, y: 1 })).decision, 'allow')
    }
    assert.equal((await call(tool, {})).decision, 'allow')
    assert.equal((await call(tool, {})).decision, 'allow')
    const third = await call(tool, {})
    assert.equal(third.decision, 'ask')
    if (third.decision === 'ask') assert.match(third.reason, /3 times in a row/)
    assert.equal((await call(tool, {})).decision, 'allow', 'asked once for this streak')
  }
})

test('Guardrails still catches identical actions that recur with other calls in between', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()
  const call = (toolName: string, args: unknown) => kernel.runHooks({ event: 'preToolUse', toolName, arguments: args, scope: {} })

  // A claim needs only a read ceiling but changes the board.
  for (const tool of ['browser_click', 'claim_work']) {
    await kernel.runHooks({ event: 'preTurn', scope: {} })
    for (let round = 1; round < 12; round += 1) {
      assert.equal((await call(tool, {})).decision, 'allow')
      assert.equal((await call('browser_screenshot', { round })).decision, 'allow')
    }
    const late = await call(tool, {})
    assert.equal(late.decision, 'ask')
    if (late.decision === 'ask') assert.match(late.reason, /12 times in this turn/)
    assert.equal((await call('browser_screenshot', { round: 12 })).decision, 'allow')
    assert.equal((await call(tool, {})).decision, 'allow', 'asked once for the turn total')
  }
})

test('Guardrails asks at 300 tool calls by default, once per turn', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()
  const call = (n: number) => kernel.runHooks({ event: 'preToolUse', toolName: 'read_file', arguments: { n }, scope: {} })

  for (let n = 1; n < 300; n++) assert.equal((await call(n)).decision, 'allow', `call ${n}`)
  const question = await call(300)
  assert.equal(question.decision, 'ask')
  if (question.decision === 'ask') assert.match(question.reason, /300 tool calls/)
  assert.equal((await call(301)).decision, 'allow')
})

test('different arguments are not a repeat', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()

  for (const path of ['a', 'b', 'c', 'd']) {
    const verdict = await kernel.runHooks({
      event: 'preToolUse',
      toolName: 'read_file',
      arguments: { path },
      scope: {},
    })
    assert.equal(verdict.decision, 'allow')
  }
})

test('a new turn forgets the previous turn′s repeats', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()

  const call = () =>
    kernel.runHooks({ event: 'preToolUse', toolName: 'x', arguments: {}, scope: {} })
  await call()
  await call()
  assert.equal((await call()).decision, 'ask')

  await kernel.runHooks({ event: 'preTurn', scope: {} })
  assert.equal((await call()).decision, 'allow', 'asking again is the user, not a loop')
})

test('guardrails allow a tool call whose arguments cannot be normalized', async (t) => {
  const warnings: string[] = []
  const kernel = new ExtensionKernel({ logger: { warn: (message) => warnings.push(message) } })
  t.after(() => kernel.dispose())
  await kernel.load(guardrailsPlugin)
  await settle()

  const args: unknown = JSON.parse('['.repeat(20_000) + '0' + ']'.repeat(20_000))
  assert.deepEqual(await kernel.runHooks({ event: 'preToolUse', toolName: 'read_file', arguments: args, scope: {} }), { decision: 'allow' })
  assert.deepEqual(warnings, [], 'the guardrail handled the arguments itself')
})

test('an unavailable automatic checkpoint allows the tool call', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root: process.cwd(), branch: null })
  await kernel.load({ ...checkpointPlugin, manifest: { ...checkpointPlugin.manifest, permissions: {} } })
  await settle()

  const warnings: string[] = []
  t.after(kernel.subscribe((event) => {
    if (event.type === 'extension/log' && event.level === 'warn') warnings.push(event.message)
  }))
  assert.deepEqual(await kernel.runHooks({ event: 'preToolUse', toolName: 'write_file', scope: {} }), { decision: 'allow' })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /automatic checkpoint.*Permission denied: shell/i)
})

// ----------------------------------------------------------------------- web

test('the web plugin reaches nothing until a host is granted', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(webPlugin)
  await settle()

  const result = await kernel.invokeTool(
    toolNamed(kernel, 'fetch_url'),
    { url: 'https://example.com' },
    {},
  )
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.error : '', /not in this plugin/)
})

// -------------------------------------------------------------------- search

/**
 * Whether ripgrep is here to test against, with a skip that says so when it
 * is not. The search tools shell out to `rg`, CI's runner does not have it,
 * and a search test without it would be testing the install message.
 */
const ripgrepOr = async (t: TestContext): Promise<boolean> => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const found = await promisify(execFile)('which', ['rg']).then(
    () => true,
    () => false,
  )
  if (!found) t.skip('ripgrep is not installed on this machine')
  return found
}

test('search finds real matches in a real directory', async (t) => {
  // Regression: ripgrep reads stdin when stdin is not a TTY, which it never is
  // for a spawned process. Without an explicit search path every query returned
  // "No matches" while looking completely healthy.
  if (!(await ripgrepOr(t))) return

  const { mkdtemp, writeFile, mkdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-'))
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src', 'target.ts'), 'export const NEEDLE_TOKEN = 1\n')
  await writeFile(join(dir, 'src', 'other.md'), 'NEEDLE_TOKEN in markdown\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()

  const found = await kernel.invokeTool(
    toolNamed(kernel, 'search_text'),
    { pattern: 'NEEDLE_TOKEN' },
    {},
  )
  assert.match(text(found), /target\.ts/)

  const filtered = await kernel.invokeTool(
    toolNamed(kernel, 'search_text'),
    { pattern: 'NEEDLE_TOKEN', glob: '*.md' },
    {},
  )
  assert.match(text(filtered), /other\.md/)
  assert.equal(text(filtered).includes('target.ts'), false, 'the glob actually restricts')

  const files = await kernel.invokeTool(
    toolNamed(kernel, 'find_files'),
    { glob: '*.ts' },
    {},
  )
  assert.match(text(files), /target\.ts/)

  const missing = await kernel.invokeTool(
    toolNamed(kernel, 'search_text'),
    { pattern: 'DEFINITELY_NOT_PRESENT_XYZ' },
    {},
  )
  assert.match(text(missing), /No matches/)
})

test('search_text shows a file past its twentieth match, up to the result limit', async (t) => {
  // #53: `--max-count` is ripgrep's cap per file, and it was 20.
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-many-'))
  await writeFile(join(dir, 'many.txt'), Array.from({ length: 30 }, (_, n) => `retry ${n}`).join('\n') + '\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()

  const found = text(await kernel.invokeTool(toolNamed(kernel, 'search_text'), { pattern: 'retry' }, {}))
  assert.equal(found.split('\n').filter((line) => /many\.txt:\d+:retry \d+$/.test(line)).length, 30)
})

test('a file with more matches than the result can show still says so', async (t) => {
  // Round one: a per-file cap of exactly the limit cut one file there in silence.
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-full-'))
  await writeFile(join(dir, 'full.txt'), Array.from({ length: 100 }, (_, n) => `retry ${n}`).join('\n') + '\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()

  const found = text(await kernel.invokeTool(toolNamed(kernel, 'search_text'), { pattern: 'retry' }, {}))
  assert.equal(found.split('\n').filter((line) => /full\.txt:\d+:retry \d+$/.test(line)).length, 80)
  // One more than the result shows is what the per-file cap lets through, and it is one match (#161).
  assert.match(found, /\[at least 1 more match not shown/)
})

test('a result limit set as a fraction is a whole one, not a search ripgrep refuses', async (t) => {
  // Round two: maxResults became ripgrep's --max-count, and `--max-count 3.5` is an error.
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-fraction-'))
  await writeFile(join(dir, 'five.txt'), Array.from({ length: 5 }, (_, n) => `retry ${n}`).join('\n') + '\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load({ ...searchPlugin, config: { maxResults: 2.5 } })
  await settle()

  const found = text(await kernel.invokeTool(toolNamed(kernel, 'search_text'), { pattern: 'retry' }, {}))
  assert.doesNotMatch(found, /Search failed/)
  assert.equal(found.split('\n').filter((line) => /five\.txt:\d+:retry \d+$/.test(line)).length, 2)
  // #161: and one more is one match, not "matches".
  assert.match(found, /\[at least 1 more match not shown/)
})

test('results ripgrep gave while failing say they may be incomplete', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async (t) => {
  // Round one: an exit of 2 with some output was shown as a whole answer.
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, mkdir, writeFile, chmod, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-partial-'))
  await mkdir(join(dir, 'open'))
  await mkdir(join(dir, 'locked'))
  await writeFile(join(dir, 'open', 'a.txt'), 'retry\n')
  await writeFile(join(dir, 'locked', 'b.txt'), 'retry\n')
  await chmod(join(dir, 'locked'), 0o000)
  t.after(async () => {
    await chmod(join(dir, 'locked'), 0o755)
    await rm(dir, { recursive: true, force: true })
  })

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()

  const files = text(await kernel.invokeTool(toolNamed(kernel, 'find_files'), { glob: '*.txt' }, {}))
  assert.match(files, /a\.txt/)
  assert.match(files, /\[ripgrep hit an error, so this may be incomplete: .*locked/)
  const found = text(await kernel.invokeTool(toolNamed(kernel, 'search_text'), { pattern: 'retry' }, {}))
  assert.match(found, /a\.txt:1:retry/)
  assert.match(found, /\[ripgrep hit an error, so this may be incomplete/)
})

test('find_files says when ripgrep refused the glob, rather than that nothing matched', async (t) => {
  // #54: an exit of 2, with ripgrep's reason on stderr, read as "No files match."
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-find-'))
  await writeFile(join(dir, 'a.txt'), 'a\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()

  const find = async (glob: string): Promise<string> =>
    text(await kernel.invokeTool(toolNamed(kernel, 'find_files'), { glob }, {}))
  assert.match(await find('['), /^File search failed: .*glob/)
  assert.equal(await find('*.nomatch'), 'No files match.', 'an exit of 1 with nothing said is still an answer')
  assert.match(await find('*.txt'), /a\.txt/)
})

test('the task list is one per conversation, and a write replaces the whole of it', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const one = { sessionId: 's-one' as SessionId }
  const two = { sessionId: 's-two' as SessionId }

  await kernel.invokeTool(write, { tasks: [{ task: 'design' }, { task: 'build' }] }, one)
  assert.match(text(await kernel.invokeTool(read, {}, one)), /\[ \] 1\. design/)

  // The kernel is one object for the whole app. A second conversation must
  // not be looking at the first one's plan — the bug that put the previous
  // agent's list in the next agent's sidebar.
  assert.match(text(await kernel.invokeTool(read, {}, two)), /empty/)
  await kernel.invokeTool(write, { tasks: [{ task: 'ship', status: 'inProgress' }] }, two)
  assert.match(text(await kernel.invokeTool(read, {}, two)), /\[~\] 1\. ship/)
  assert.match(text(await kernel.invokeTool(read, {}, one)), /\[ \] 2\. build/)

  // One call carries the whole list with its statuses, so the transcript —
  // which is what the panel and every hand-off read — always holds the
  // current plan. A status change that lived only in the plugin left that
  // record stale from the first tick onwards.
  await kernel.invokeTool(
    write,
    { tasks: [{ task: 'design', status: 'done' }, { task: 'build', status: 'inProgress' }] },
    one,
  )
  const after = text(await kernel.invokeTool(read, {}, one))
  assert.match(after, /\[x\] 1\. design/)
  assert.match(after, /\[~\] 2\. build/)

  // And it is that conversation's list that rides along in its turns.
  const context = await kernel.resolveContext(one)
  assert.match(context.find((entry) => entry.label === 'Task list')?.text ?? '', /\[x\] 1\. design/)
  assert.deepEqual(await kernel.resolveContext({ sessionId: 's-three' as SessionId }), [])
})

test('one runtime cannot read another\u2019s list under the same session id', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  // Two agents can mint the same session id; every session in this codebase
  // is identified by runtime *and* id for that reason.
  const alpha = { runtime: runtimeId('alpha'), sessionId: 's-same' as SessionId }
  const beta = { runtime: runtimeId('beta'), sessionId: 's-same' as SessionId }
  await kernel.invokeTool(write, { tasks: [{ task: 'alpha\u2019s work' }] }, alpha)
  assert.match(text(await kernel.invokeTool(read, {}, beta)), /empty/)
  assert.match(text(await kernel.invokeTool(read, {}, alpha)), /alpha/)
})

test('the status words every agent actually sends are the three states', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  // Read as an exact match against three words while the panel matched
  // substrings, a task Claude Code marked `completed` — or Cursor
  // `TODO_STATUS_COMPLETED` — was drawn done and handed back still pending.
  const write = toolNamed(kernel, 'todo_write')
  const rendered = text(
    await kernel.invokeTool(
      write,
      {
        tasks: [
          { task: 'one', status: 'completed' },
          { task: 'two', status: 'TODO_STATUS_IN_PROGRESS' },
          { task: 'three', status: 'in_progress' },
          { task: 'four', status: 'TODO_STATUS_PENDING' },
        ],
      },
      {},
    ),
  )
  assert.match(rendered, /\[x\] 1\. one/)
  assert.match(rendered, /\[~\] 2\. two/)
  assert.match(rendered, /\[~\] 3\. three/)
  assert.match(rendered, /\[ \] 4\. four/)
})

test('an empty list puts the plan down; an unreadable one changes nothing', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  await kernel.invokeTool(write, { tasks: [{ task: 'a' }, { task: 'b' }] }, {})

  // Entries that carry no readable text are a malformed call, and emptying on
  // one would look exactly like the agent having finished.
  const refused = text(await kernel.invokeTool(write, { tasks: [{ task: { nested: 1 } }] }, {}))
  assert.match(refused, /readable text/)
  assert.match(text(await kernel.invokeTool(read, {}, {})), /\[ \] 1\. a/)

  // Sending nothing is how a plan is put down, and is honoured.
  assert.match(text(await kernel.invokeTool(write, { tasks: [] }, {})), /empty/)
  assert.match(text(await kernel.invokeTool(read, {}, {})), /empty/)
})

test('a cancelled task comes off the list, and a non-list is refused', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')

  // Kept as pending, an abandoned task reaches the next agent's hand-off as
  // work still to do.
  const rendered = text(
    await kernel.invokeTool(
      write,
      { tasks: [{ task: 'keep' }, { task: 'dropped', status: 'cancelled' }] },
      {},
    ),
  )
  assert.match(rendered, /\[ \] 1\. keep/)
  assert.equal(rendered.includes('dropped'), false)

  // The schema says a list; a bare string would otherwise come back a runtime
  // TypeError instead of something the model can act on.
  const refused = text(await kernel.invokeTool(write, { tasks: 'run the tests' }, {}))
  assert.match(refused, /has to be a list/)
  assert.match(text(await kernel.invokeTool(read, {}, {})), /\[ \] 1\. keep/)
})

test('a bare string is still a task, so a model that sends a list of them is not dropped', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()

  const write = toolNamed(kernel, 'todo_write')
  assert.match(text(await kernel.invokeTool(write, { tasks: ['one', '  ', 'two'] }, {})), /\[ \] 2\. two/)
})

test('a contribution added after load announces itself — the live-panel regression', async (t) => {
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  /* A panel registered *after* the plugin loaded, which is the shape every
     live panel has and the one the announcement was missing. No built-in
     plugin owns a panel any more — the app's own panels are the app's — so
     the property is pinned here on a plugin written for it. */
  let show: (() => void) | null = null
  await kernel.load({
    manifest: {
      id: 'panel-fixture',
      name: 'Panel fixture',
      description: 'Registers a panel after load.',
      permissions: { ui: { contribute: true } },
    },
    plugin: {
      name: 'panel-fixture',
      inject: ['ui'],
      apply(ctx: HarnessContext) {
        show = () => {
          ctx.ui.register({
            slot: 'sidebar.panel',
            label: 'Fixture',
            component: 'hd.panel',
            data: { title: 'Fixture', blocks: [{ type: 'markdown', text: 'hello' }] },
          })
        }
      },
    },
  })
  await settle()
  assert.equal(kernel.list('ui').length, 0)

  const events: { type: string }[] = []
  kernel.subscribe((event) => events.push(event))
  assert.ok(show, 'the fixture never handed back its register')
  ;(show as unknown as () => void)()
  await settle()

  // The first installed plugin's panel was invisible because only a reload
  // ever emitted contributions/changed. A mid-life registration must announce.
  const announced = events.filter((event) => event.type === 'contributions/changed')
  assert.ok(announced.length >= 1, `expected an announcement; saw ${events.map((e) => e.type).join(', ')}`)
  const last = announced[announced.length - 1] as unknown as {
    contributions: { kind: string }[]
  }
  assert.ok(last.contributions.some((entry) => entry.kind === 'ui'))
})

test('todo_write reads the list under the key an agent uses, and a call with no list changes nothing', async (t) => {
  // #57: Claude Code and Cursor send `todos`. Read from `tasks` alone, that
  // arrived as nothing, which is how a plan is put down, and the plan was wiped.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-keys' as SessionId }
  const list = async (): Promise<string> => text(await kernel.invokeTool(read, {}, scope))

  await kernel.invokeTool(write, { tasks: ['design', 'build'] }, scope)
  await kernel.invokeTool(write, { todos: [{ task: 'design', status: 'done' }, { task: 'build', status: 'inProgress' }] }, scope)
  assert.match(await list(), /\[x\] 1\. design/)
  assert.match(await list(), /\[~\] 2\. build/)
  await kernel.invokeTool(write, { plan: [{ task: 'ship' }] }, scope)
  assert.match(await list(), /^\[ \] 1\. ship$/)

  // No list named at all is a malformed call, not a plan put down.
  assert.match(text(await kernel.invokeTool(write, {}, scope)), /takes the whole list/)
  assert.match(await list(), /^\[ \] 1\. ship$/)
  // Putting it down on purpose still works.
  await kernel.invokeTool(write, { tasks: [] }, scope)
  assert.match(await list(), /empty/)
})

test('todo_write takes the list with entries, as the Tasks panel does, and refuses one that is not a list', async (t) => {
  // Round one: an empty `tasks` beside a full `todos` put the plan down here
  // while the panel, which prefers a list with entries, showed the todos.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-precedence' as SessionId }
  const list = async (): Promise<string> => text(await kernel.invokeTool(read, {}, scope))

  await kernel.invokeTool(write, { tasks: [], todos: [{ task: 'build' }] }, scope)
  assert.match(await list(), /^\[ \] 1\. build$/)
  assert.match(text(await kernel.invokeTool(write, { todos: 'nope' }, scope)), /"todos" has to be a list/)
  assert.match(await list(), /^\[ \] 1\. build$/, 'refused, and unchanged')
  // Every list empty is the clear.
  await kernel.invokeTool(write, { tasks: [], plan: [] }, scope)
  assert.match(await list(), /empty/)
})

test('todo_write reads the list the Tasks panel reads, in the order it reads them', async (t) => {
  // Round two: an unreadable `tasks` refused a call whose `todos` the panel read.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-parity' as SessionId }
  const list = async (): Promise<string> => text(await kernel.invokeTool(read, {}, scope))

  await kernel.invokeTool(write, { tasks: [{}], todos: [{ task: 'ship' }] }, scope)
  assert.match(await list(), /^\[ \] 1\. ship$/)
  // Two readable lists: the call's own first, as the panel reads it.
  await kernel.invokeTool(write, { todos: [{ task: 'b' }], tasks: [{ task: 'a' }] }, scope)
  assert.match(await list(), /^\[ \] 1\. b$/)
  // Claude Code's and Cursor's own shape: content, and their words for done.
  await kernel.invokeTool(write, { todos: [{ content: 'design', status: 'completed' }] }, scope)
  assert.match(await list(), /^\[x\] 1\. design$/)
})

test('cancelling every task puts the plan down, rather than being refused as unreadable', async (t) => {
  // #58: cancelled tasks leave the list, and the readable-text check ran after they had.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-cancel' as SessionId }

  await kernel.invokeTool(write, { tasks: ['design', 'build'] }, scope)
  const answer = text(
    await kernel.invokeTool(write, { tasks: [{ task: 'design', status: 'cancelled' }, { task: 'build', status: 'cancelled' }] }, scope),
  )
  assert.doesNotMatch(answer, /readable text/)
  assert.match(text(await kernel.invokeTool(read, {}, scope)), /empty/)

  // Entries with nothing readable are still refused, and still leave the list alone.
  await kernel.invokeTool(write, { tasks: ['ship'] }, scope)
  assert.match(text(await kernel.invokeTool(write, { tasks: [{}, 42] }, scope)), /None of those 2 entries had readable text/)
  assert.match(text(await kernel.invokeTool(read, {}, scope)), /^\[ \] 1\. ship$/)
})

test('cancelling every task under todos puts the plan down too, whatever spelling cancels it', async (t) => {
  // Round 3 of #151: the cancel-all case was pinned under `tasks` alone.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-cancel-todos' as SessionId }
  await kernel.invokeTool(write, { todos: [{ content: 'design' }, { content: 'build' }] }, scope)
  assert.match(text(await kernel.invokeTool(read, {}, scope)), /design/, 'the control: the list was set')
  await kernel.invokeTool(
    write,
    { todos: [{ content: 'design', status: 'TODO_STATUS_CANCELLED' }, { content: 'build', status: 'cancelled' }] },
    scope,
  )
  assert.match(text(await kernel.invokeTool(read, {}, scope)), /empty/)
})

test('a list with an unreadable entry and a cancelled one is put down, as the Tasks panel reads it', async (t) => {
  // Round 3 of #151: the one task that can be read was cancelled, and the entry beside it says nothing.
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(todoPlugin)
  await settle()
  const write = toolNamed(kernel, 'todo_write')
  const read = toolNamed(kernel, 'todo_read')
  const scope = { sessionId: 's-cancel-mixed' as SessionId }
  await kernel.invokeTool(write, { tasks: ['ship'] }, scope)
  assert.doesNotMatch(text(await kernel.invokeTool(write, { tasks: [{}, { task: 'design', status: 'cancelled' }] }, scope)), /readable text/)
  assert.match(text(await kernel.invokeTool(read, {}, scope)), /empty/)
})

// ---------------------------------------------------------------- context chips

test('git contributes chips that stay out of every turn and resolve on demand', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'hd-git-chip-'))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  writeFileSync(join(dir, 'a.txt'), 'hello\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(gitPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: 'main' })

  const chips = kernel.list('context').filter((entry) => entry.chip)
  assert.deepEqual(
    chips.map((entry) => entry.label).sort(),
    ['GitHub issue or PR', 'Uncommitted changes'],
  )
  const github = chips.find((entry) => entry.label === 'GitHub issue or PR')
  assert.ok(github?.chip?.match, 'the GitHub chip matches pasted URLs')
  assert.match('https://github.com/owner/repo/issues/42', new RegExp(github!.chip!.match!))
  assert.doesNotMatch('https://github.com/owner/repo', new RegExp(github!.chip!.match!))
  // Anchored as the composer reads it: a paste of `#123` alone, or of a grey
  // copied from a design tool, stays text. The shorthand is the prompt's (#52).
  const pasted = new RegExp(`^(?:${github!.chip!.match!})$`)
  assert.match('https://github.com/owner/repo/pull/7', pasted)
  assert.doesNotMatch('#123', pasted)
  assert.doesNotMatch('#333333', pasted)

  // Automatic context is the branch only; the chips wait to be attached.
  const automatic = await kernel.resolveContext({})
  assert.equal(automatic.length, 1)
  assert.match(automatic[0]?.text ?? '', /on git branch/)

  const changes = chips.find((entry) => entry.label === 'Uncommitted changes')!
  const resolved = await kernel.resolveOne(changes.id, undefined, {})
  assert.equal(resolved?.label, 'Uncommitted changes')
  assert.match(resolved?.text ?? '', /a\.txt/)

  await assert.rejects(kernel.resolveOne(github!.id, '', {}), /Which issue/)
})

test('the #123 shorthand resolves where the prompt offers it', { skip: process.platform === 'win32' }, async (t) => {
  /* #52 read the paste pattern as the shorthand's gate. It is not: a typed
     reference goes from the prompt straight to `resolve`, which takes `#123`.
     A `gh` on PATH that writes down what it was asked stands in for GitHub. */
  const { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join, delimiter } = await import('node:path')
  const bin = mkdtempSync(join(tmpdir(), 'hd-gh-'))
  const log = join(bin, 'calls.log')
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      `printf '%s\n' "$*" >> '${log}'`,
      'case "$*" in *--comments*) exit 0 ;; esac',
      `printf 'title:\tRetry the checkout call on a 502\nstate:\tOPEN\n'`,
      '',
    ].join('\n'),
  )
  chmodSync(join(bin, 'gh'), 0o755)
  const path = process.env['PATH']
  process.env['PATH'] = `${bin}${delimiter}${path ?? ''}`
  t.after(() => {
    process.env['PATH'] = path
    rmSync(bin, { recursive: true, force: true })
  })

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(gitPlugin)
  await settle()
  kernel.setWorkspace({ root: bin, branch: null })
  const github = kernel.list('context').find((entry) => entry.label === 'GitHub issue or PR')!
  const resolved = await kernel.resolveOne(github.id, '#123', {})
  assert.match(resolved?.text ?? '', /Retry the checkout call on a 502/)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['issue view 123', 'issue view 123 --comments'])
})

test('git_log takes a limit that is not a number as no limit, and never asks git for -NaN', async (t) => {
  // #97: a string limit survived `??`, and Math.max and Math.min made it NaN.
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'hd-git-log-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
  git('init', '-q', '-b', 'main')
  for (const n of [1, 2, 3]) git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', `c${n}`)

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(gitPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: 'main' })
  const commits = async (args: Record<string, unknown>): Promise<number> => {
    const out = text(await kernel.invokeTool(toolNamed(kernel, 'git_log'), args, {}))
    assert.doesNotMatch(out, /NaN|fatal/, `git_log ${JSON.stringify(args)} answered: ${out}`)
    return out.split(/\r?\n/).filter((line) => /^[0-9a-f]{7,} c\d$/.test(line)).length
  }
  // Not a number, or nothing at all: the default, which is more than three.
  assert.equal(await commits({ limit: 'abc' }), 3)
  // The issue's own reproduction: JSON cannot carry NaN, an in-process call can.
  assert.equal(await commits({ limit: Number.NaN }), 3)
  assert.equal(await commits({ limit: '' }), 3)
  assert.equal(await commits({ limit: null }), 3)
  assert.equal(await commits({}), 3)
  // A number, including one sent as a string, cut to whole commits and clamped.
  assert.equal(await commits({ limit: '2' }), 2)
  assert.equal(await commits({ limit: 2.7 }), 2)
  assert.equal(await commits({ limit: 0 }), 1)
})

test('git_log falls back through the setting as it does through the argument', async (t) => {
  // Review: the configured logLimit goes through the same reading, untested.
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'hd-git-log-config-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir })
  git('init', '-q', '-b', 'main')
  for (const n of [1, 2, 3]) git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', `c${n}`)

  const configured = async (config: Record<string, unknown>) => {
    const kernel = new ExtensionKernel()
    t.after(() => kernel.dispose())
    await kernel.load({ ...gitPlugin, config })
    await settle()
    kernel.setWorkspace({ root: dir, branch: 'main' })
    return async (args: Record<string, unknown>): Promise<number> => {
      const out = text(await kernel.invokeTool(toolNamed(kernel, 'git_log'), args, {}))
      assert.doesNotMatch(out, /NaN|fatal/, out)
      return out.split(/\r?\n/).filter((line) => /^[0-9a-f]{7,} c\d$/.test(line)).length
    }
  }
  assert.equal(await (await configured({ logLimit: 'abc' }))({}), 3, 'a setting that is not a number is no setting')
  const two = await configured({ logLimit: 2 })
  assert.equal(await two({}), 2, 'a number setting is the default')
  assert.equal(await two({ limit: 1 }), 1, 'and the asked limit still wins')
  // Removed once every `configured()` kernel above has registered its own
  // dispose, not from inside the factory itself (#868).
  t.after(() => rmSync(dir, { recursive: true, force: true }))
})

test('git_diff names files a/ and b/, whatever the repository is configured to show (#171)', async (t) => {
  /* Review of #250 found a fourth patch-producing call left unpinned: the
     three the host makes for its own parser were pinned, and this one — the
     patch an agent reads and applies — was not. Under diff.noprefix the
     `diff --git` line named no readable path, and `git apply -p1` could not
     take the patch it handed back. */
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'hd-git-diff-prefix-'))
  const git = (...args: string[]): string => String(execFileSync('git', args, { cwd: dir }))
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'f.txt'), 'one\n')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
  writeFileSync(join(dir, 'f.txt'), 'two\n')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(gitPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: 'main' })

  for (const setting of ['diff.noprefix', 'diff.mnemonicPrefix']) {
    git('config', setting, 'true')
    // The control: the setting took, and git's own diff drops or changes the prefixes.
    assert.ok(!git('diff').includes('diff --git a/f.txt b/f.txt'), setting)
    const read = text(await kernel.invokeTool(toolNamed(kernel, 'git_diff'), {}, {}))
    assert.ok(read.includes('diff --git a/f.txt b/f.txt'), `${setting}: ${read.split('\n')[0]}`)
    assert.ok(read.includes('--- a/f.txt') && read.includes('+++ b/f.txt'), setting)
    git('config', '--unset', setting)
  }
})

test('the last test run becomes a chip: nothing before a run, the verdict after', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'hd-tests-chip-'))
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'x', scripts: { test: 'node -e "console.log(\'1 passing\')"' } }),
  )

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(testsPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: null })

  const chip = kernel.list('context').find((entry) => entry.label === 'Last test run')
  assert.ok(chip?.chip, 'declared as a chip, never automatic context')
  // Before any run there is nothing to attach — which resolves to nothing
  // rather than refusing, so attaching it to a fresh draft does not block the
  // send. A provider that *fails* is the case that still throws.
  assert.equal((await kernel.resolveOne(chip!.id, undefined, {}))?.text, '')

  const verdict = text(await kernel.invokeTool(toolNamed(kernel, 'run_tests'), {}, {}))
  assert.match(verdict, /PASS/)

  const resolved = await kernel.resolveOne(chip!.id, undefined, {})
  assert.match(resolved?.text ?? '', /Test run from just now/)
  assert.match(resolved?.text ?? '', /PASS/)
})

test('the verdict reads the run without its escape codes, tail and all (review of #221, round 2)', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'hd-tests-colour-'))
  // A runner forcing colour: a hidden cursor, a red FAIL, a file link, and a failed run's exit code.
  writeFileSync(
    join(dir, 'fail.js'),
    [
      "process.stdout.write('\\x1b[?25l\\x1b[31mFAIL\\x1b[39m src/a.test.ts > adds\\n')",
      "process.stdout.write('\\x1b]8;;file:///a.ts\\x07src/a.ts:9\\x1b]8;;\\x07\\n')",
      'process.exit(1)',
    ].join('\n'),
  )
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node fail.js' } }))

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(testsPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: null })

  const verdict = text(await kernel.invokeTool(toolNamed(kernel, 'run_tests'), {}, {}))
  assert.match(verdict, /^FAIL/)
  assert.match(verdict, /Output tail:[\s\S]*FAIL src\/a\.test\.ts > adds/, 'the tail is there, as plain text')
  assert.doesNotMatch(verdict, /\x1b/, 'and no escape reaches the model or the person')
})

test('no built-in asks to write the workspace', async () => {
  // the editor-plane decision. HarnessDesk declines ACP's `fs` capability because execution
  // belongs to the agent and its own sandbox; a file write projected to every
  // agent would be that same capability re-admitted through the plugin door —
  // routing around the backend's own approval question and landing outside
  // the profile that governs the agent's own writes.
  //
  // Asserted on the *grant* rather than on tool names, because the grant is
  // what the gate actually enforces: without `workspace.write`, no tool can
  // write a file whatever it is called. (Names would also catch `todo_write`,
  // which writes a task list and no file at all.)
  //
  // Over every built-in, not `files` alone, because the way this gets lost is
  // somebody adding the capability somewhere else.
  const asking = builtinPlugins
    .filter((plugin) => plugin.manifest.permissions?.workspace?.write === true)
    .map((plugin) => plugin.manifest.id)
  assert.deepEqual(asking, [], `a built-in asks to write the workspace: ${asking.join(', ')}`)
})

test('the files built-in asks for read and not write, and offers only reads', async () => {
  assert.equal(filesPlugin.manifest.permissions?.workspace?.write, false)
  assert.equal(filesPlugin.manifest.permissions?.workspace?.read, true)

  const kernel = new ExtensionKernel()
  await kernel.load(filesPlugin)
  await settle()
  try {
    assert.deepEqual(
      kernel
        .list('tool')
        .map((entry) => entry.name)
        .sort(),
      ['list_directory', 'read_file'],
    )
  } finally {
    await kernel.dispose()
  }
})

/**
 * The README counts these, and the app's own sidebar counts them again.
 *
 * Two numbers on the front page were read off the tree once and then left:
 * "Ten built in" when there were twelve, and "36 built-in plugin tools" when
 * the browser plugin alone registers fourteen. A reader who opens the app
 * sees the real figure on the Plugins row, which makes a stale README a claim
 * the product contradicts on its first screen. Counted here so it cannot
 * drift again in silence.
 */
test('the README counts the plugins and tools that actually ship', async (t) => {
  // This file runs from `dist/test`, so walk up to the checkout root rather
  // than counting `..` against wherever it happens to be compiled.
  let root = dirname(fileURLToPath(import.meta.url))
  while (!existsSync(join(root, 'pnpm-workspace.yaml'))) {
    const up = dirname(root)
    assert.notEqual(up, root, 'ran outside the checkout')
    root = up
  }
  const readme = await readFile(join(root, 'README.md'), 'utf8')

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  for (const plugin of builtinPlugins) await kernel.load(plugin)
  await settle()

  const tools = kernel
    .plugins()
    .flatMap((plugin) => plugin.contributions)
    .filter((contribution) => contribution.kind === 'tool').length

  const spelled = ['Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen']
  const claimed = readme.match(/\*\*Plugins\.\*\*\s+(\w+)\s+built in/)
  assert.ok(claimed, 'README no longer says how many plugins are built in')
  assert.equal(
    claimed[1],
    spelled[builtinPlugins.length - 10] ?? String(builtinPlugins.length),
    `README says "${claimed[1]} built in"; there are ${builtinPlugins.length}`,
  )

  const claimedTools = readme.match(/its (\d+) built-in plugin\s*\n?\s*tools/)
  assert.ok(claimedTools, 'README no longer says how many plugin tools there are')
  assert.equal(
    Number(claimedTools[1]),
    tools,
    `README says ${claimedTools[1]} built-in plugin tools; the kernel registers ${tools}`,
  )
})

test('htmlToText decodes each entity once, so escaped markup stays escaped', () => {
  // #59: `&amp;` went first, and the `&lt;` it uncovered was decoded again.
  assert.equal(htmlToText('&amp;lt;div&amp;gt;'), '&lt;div&gt;')
  assert.equal(htmlToText('Fish &amp; chips &lt;3 &#39;n&#39; &quot;more&quot;&nbsp;!'), `Fish & chips <3 'n' "more" !`)
  // Review of #221, round 1: any character by its number, decimal or hex, still once, and a number that names none stays.
  assert.equal(htmlToText('&#38;lt; &#x3C;b&#x3e; &#x27;q&apos;'), `&lt; <b> 'q'`)
  assert.equal(htmlToText('&#xD800; &#1114112;'), '&#xD800; &#1114112;')
})

test('htmlToText reads entities in any case, leaves unknown ones alone, and decodes each once', () => {
  // Round 1 of #164.
  assert.equal(htmlToText('&AMP; &Lt; &QUOT;x&quot;'), '& < "x"')
  assert.equal(htmlToText('&copy; &bogus; &amp;&amp;'), '&copy; &bogus; &&')
  assert.equal(htmlToText('&amp;amp;lt;'), '&amp;lt;')
  // #174: the HTML5 and hex spellings of the same quote.
  assert.equal(htmlToText('it&apos;s &#x27;quoted&#X27;'), "it's 'quoted'")
})

test('read_file stops at the byte limit it is named for, and never cuts a character in half', async (t) => {
  // #96: maxBytes was compared with content.length, so a file of three-byte characters ran to three times the bytes.
  // Round 1 of #190: through the kernel, as a person's setting reaches it, and with a limit set as a fraction.
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-files-bytes-'))
  const bom = String.fromCharCode(0xfeff)
  const files: Record<string, string> = {
    'prices.txt': '€'.repeat(500),
    'bom.txt': `${bom}${'a'.repeat(1000)}`,
    'faces.txt': '😀'.repeat(300),
    // Longer than the limit in UTF-16 units, so only its head is encoded, with a pair split at its end (review, round 2).
    'faces-long.txt': '😀'.repeat(600),
    'exact.txt': 'a'.repeat(1000),
    'short.txt': 'plain text',
  }
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body)

  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load({ ...filesPlugin, config: { maxBytes: 1000.5 } })
  await settle()
  const read = async (path: string) => text(await kernel.invokeTool(toolNamed(kernel, 'read_file'), { path }, {}))
  const bodyOf = (result: string) => result.split('\n\n[truncated')[0] ?? ''

  const prices = await read('prices.txt')
  assert.equal(new TextEncoder().encode(bodyOf(prices)).length, 999, 'the last whole character that fits')
  assert.ok(!prices.includes(String.fromCharCode(0xfffd)), 'no character is cut in half, a fractional limit included')
  // The note says where the cut is, which is not the limit when a character stops short of it (review, round 2).
  assert.match(prices, /\[truncated at 999 bytes\]$/)
  // A four-byte character that ends exactly at the limit is kept whole, and nothing is stepped back.
  assert.equal(bodyOf(await read('faces.txt')), '😀'.repeat(250))
  const long = await read('faces-long.txt')
  assert.equal(bodyOf(long), '😀'.repeat(250))
  assert.ok(!long.includes(String.fromCharCode(0xfffd)), 'the pair split at the end of the encoded head is never in what comes back')
  // A byte-order mark the file starts with is still there.
  assert.equal(bodyOf(await read('bom.txt')), `${bom}${'a'.repeat(997)}`)
  // A file exactly at the limit, and one under it, come back whole.
  assert.equal(await read('exact.txt'), 'a'.repeat(1000))
  assert.equal(await read('short.txt'), 'plain text')
})

test('read_file cuts at 64,000 bytes when nothing is configured', async (t) => {
  // Round 1 of #190: the default path had no test.
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-files-default-'))
  await writeFile(join(dir, 'big.txt'), 'a'.repeat(70_000))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(filesPlugin)
  await settle()
  const result = text(await kernel.invokeTool(toolNamed(kernel, 'read_file'), { path: 'big.txt' }, {}))
  assert.equal(result, `${'a'.repeat(64_000)}\n\n[truncated at 64000 bytes]`)
})

test('read_file keeps its floor of 1,000 bytes, and a limit that is not a number is the default (review of #190, round 2)', async (t) => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-files-floor-'))
  await writeFile(join(dir, 'long.txt'), 'a'.repeat(2_000))
  await writeFile(join(dir, 'short.txt'), 'twenty-five bytes of text')
  const readWith = async (config: unknown, path: string) => {
    const kernel = new ExtensionKernel()
    t.after(() => kernel.dispose())
    kernel.setWorkspace({ root: dir, branch: null })
    await kernel.load({ ...filesPlugin, config: config as never })
    await settle()
    return text(await kernel.invokeTool(toolNamed(kernel, 'read_file'), { path }, {}))
  }
  assert.equal(await readWith({ maxBytes: 10 }, 'long.txt'), `${'a'.repeat(1_000)}\n\n[truncated at 1000 bytes]`)
  // Nothing checks a setting's type over plugin/configure, and `Math.max(1_000, 'abc')` is NaN: every file came back empty.
  for (const maxBytes of ['abc', {}]) {
    assert.equal(await readWith({ maxBytes }, 'short.txt'), 'twenty-five bytes of text', JSON.stringify(maxBytes))
  }
  // Removed once every `readWith()` kernel above has registered its own
  // dispose, not from inside the factory itself (#868).
  t.after(() => rm(dir, { recursive: true, force: true }))
})

/**
 * A stand-in `rg` on PATH, for what real ripgrep can't be made to do on cue:
 * exit 2 and say nothing, print its own arguments, or flood the shell. It runs
 * where ripgrep isn't installed, CI among them.
 */
const fakeRipgrep = async (t: TestContext, script: string): Promise<void> => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-fake-rg-'))
  await writeFile(
    join(dir, 'rg'),
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "ripgrep 14.1.0"
  exit 0
fi
${script}
`,
    { mode: 0o755 },
  )
  const was = process.env['PATH']
  process.env['PATH'] = `${dir}:${was ?? ''}`
  t.after(async () => {
    if (was === undefined) delete process.env['PATH']
    else process.env['PATH'] = was
    await rm(dir, { recursive: true, force: true })
  })
}

/** The search plugin on an empty workspace, and a way to call its tools. */
const searchWith = async (t: TestContext, config: Record<string, unknown> = {}) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-fake-'))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load({ ...searchPlugin, config })
  await settle()
  return async (tool: 'search_text' | 'find_files', args: Record<string, unknown>): Promise<string> =>
    text(await kernel.invokeTool(toolNamed(kernel, tool), args, {}))
}

const posixOnly = { skip: process.platform === 'win32' }

test('an exit of 2 with nothing said is a failure, not an empty answer (#161)', posixOnly, async (t) => {
  await fakeRipgrep(t, 'exit 2')
  const call = await searchWith(t)
  assert.equal(await call('search_text', { pattern: 'x' }), 'Search failed: ripgrep exited 2 and said nothing')
  assert.equal(await call('find_files', { glob: '*.x' }), 'File search failed: ripgrep exited 2 and said nothing')
})

test('a limit that is not a finite number is the default, not a search ripgrep refuses (#161)', posixOnly, async (t) => {
  // --max-count NaN is refused, and a caller that isn't JSON can hand the plugin a NaN.
  await fakeRipgrep(t, 'echo "args.txt:1:$*"')
  const call = await searchWith(t, { maxResults: Number.NaN, maxLineLength: Number.POSITIVE_INFINITY })
  const shown = await call('search_text', { pattern: 'x' })
  assert.match(shown, /--max-count 81 /)
  assert.match(shown, /--max-columns 300 /)
})

test('one more is one match and one file (#161)', posixOnly, async (t) => {
  await fakeRipgrep(t, "printf 'a.txt:1:x\\nb.txt:1:x\\nc.txt:1:x\\n'")
  const call = await searchWith(t, { maxResults: 2 })
  assert.match(await call('search_text', { pattern: 'x' }), /\[at least 1 more match not shown — narrow the pattern\]$/)
  assert.match(await call('find_files', { glob: '*' }), /\[1 more file\]$/)
})

test('several files are cut together at the limit, in the order ripgrep gave them (#161)', posixOnly, async (t) => {
  await fakeRipgrep(t, "printf 'a.txt:1:x\\nb.txt:1:x\\nc.txt:1:x\\na.txt:2:x\\nb.txt:2:x\\n'")
  const call = await searchWith(t, { maxResults: 3 })
  const shown = await call('search_text', { pattern: 'x' })
  assert.deepEqual(shown.split('\n').filter((line) => /^[abc]\.txt:\d+:x$/.test(line)), ['a.txt:1:x', 'b.txt:1:x', 'c.txt:1:x'])
  assert.match(shown, /\[at least 2 more matches not shown/)
})

test('a result both cut short and partial says both (#161)', posixOnly, async (t) => {
  await fakeRipgrep(t, "printf 'a.txt:1:x\\na.txt:2:x\\nb.txt:1:x\\nb.txt:2:x\\nc.txt:1:x\\n'; echo 'locked: Permission denied' >&2; exit 2")
  const call = await searchWith(t, { maxResults: 2 })
  const shown = await call('search_text', { pattern: 'x' })
  assert.equal(shown.split('\n').filter((line) => /^[abc]\.txt:\d+:x$/.test(line)).length, 2)
  assert.match(shown, /\[at least 3 more matches not shown — narrow the pattern\]/)
  assert.match(shown, /\[ripgrep hit an error, so this may be incomplete: locked: Permission denied\]$/)
})

test('a search whose output passed the shell limit says it is incomplete (#161)', posixOnly, async (t) => {
  // It came back as exit 1, ripgrep's "nothing found", with the cut-off output read as a whole answer.
  await fakeRipgrep(t, "head -c 17000000 /dev/zero | tr '\\000' 'x'")
  const call = await searchWith(t)
  assert.match(await call('search_text', { pattern: 'x' }), /\[ripgrep hit an error, so this may be incomplete: rg's output passed 16 MB and was cut there\]$/)
})

test('ripgrep cuts a long line itself, so minified files do not fill the output (#161)', async (t) => {
  // A hundred files of one 200 KB matching line is 20 MB, past the shell's 16 MB.
  if (!(await ripgrepOr(t))) return
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-search-wide-'))
  const line = `retry ${'x'.repeat(200_000)}\n`
  await Promise.all(Array.from({ length: 100 }, (_, n) => writeFile(join(dir, `bundle-${n}.js`), line)))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  kernel.setWorkspace({ root: dir, branch: null })
  await kernel.load(searchPlugin)
  await settle()
  const found = text(await kernel.invokeTool(toolNamed(kernel, 'search_text'), { pattern: 'retry' }, {}))
  assert.doesNotMatch(found, /may be incomplete/)
  assert.equal(found.split('\n').filter((l) => /bundle-\d+\.js:1:retry x+…$/.test(l)).length, 80)
  assert.match(found, /\[at least 20 more matches not shown/)
})

test('a longest-line setting past what ripgrep can read is held to 100,000 (review of #239, round 1)', async (t) => {
  await fakeRipgrep(t, 'echo "$*"')
  const call = await searchWith(t, { maxLineLength: 1e308 })
  assert.match(await call('search_text', { pattern: 'x' }), /--max-columns 100000 /)
})

test('ripgrep reads the bound on the longest line as a number, and not the setting it replaces (review of #239, round 1)', async (t) => {
  if (!(await ripgrepOr(t))) return
  const { execFile } = await import('node:child_process')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'harnessdesk-rg-bound-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Exit 1 is "no match", so the flag was read; exit 2 is a flag ripgrep could not read.
  const exit = (value: string) =>
    new Promise<unknown>((resolve) => execFile('rg', ['--max-columns', value, 'needle', dir], (error) => resolve(error ? error.code : 0)))
  assert.equal(await exit('100000'), 1)
  assert.equal(await exit(String(1e308)), 2, 'the control: the value the bound replaces is refused')
})

test('a test run the shell cut short says it did not finish, not that it exited -1 (review of #239, round 1)', async (t) => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'hd-tests-flood-'))
  // More than the shell keeps, 16 MB, so the run is cut off rather than finished.
  writeFileSync(join(dir, 'flood.js'), "process.stdout.write('x\\n'.repeat(9_000_000))")
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node flood.js' } }))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await kernel.load(testsPlugin)
  await settle()
  kernel.setWorkspace({ root: dir, branch: null })
  const verdict = text(await kernel.invokeTool(toolNamed(kernel, 'run_tests'), {}, {}))
  assert.match(verdict, /^FAIL — .+ did not finish\./)
  assert.doesNotMatch(verdict, /exited -1/)
})

test('hasRipgrep probes `rg --version` rather than `which rg` (#459)', async (t) => {
  // On platforms without `which` (such as Windows) or where `which` is not installed,
  // searching for `rg` via `which` fails with ENOENT even when `rg` is installed and on PATH.
  // Probing `rg --version` directly checks if ripgrep can be run.
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-search-probe-'))

  let ranWhich = false
  let ranRgVersion = false

  const mockKernel = new ExtensionKernel()
  t.after(() => mockKernel.dispose())
  t.after(() => rm(dir, { recursive: true, force: true }))
  mockKernel.setWorkspace({ root: dir, branch: null })

  // We can load searchPlugin with a mock or spy on shell service
  // Or test searchPlugin directly in an isolated mock shell context
  const runs: Array<{ command: string; args: readonly string[] }> = []
  const customPlugin: HarnessPlugin = {
    manifest: { id: 'search-probe-test', name: 'Probe Test', permissions: { workspace: { read: true, write: false }, shell: true } },
    plugin: {
      name: 'probe-test',
      inject: ['tools', 'shell', 'workspace'],
      apply(ctx: any) {
        const origRun = ctx.shell.run.bind(ctx.shell)
        ctx.shell.run = async (cmd: string, args: readonly string[] = [], opts: any = {}) => {
          runs.push({ command: cmd, args })
          if (cmd === 'which') {
            ranWhich = true
            return { stdout: '', stderr: 'which could not be run (ENOENT)', exitCode: -1 }
          }
          if (cmd === 'rg' && args[0] === '--version') {
            ranRgVersion = true
            return { stdout: 'ripgrep 14.1.0\n', stderr: '', exitCode: 0 }
          }
          return origRun(cmd, args, opts)
        }
      },
    },
  }

  await mockKernel.load(customPlugin)
  await mockKernel.load(searchPlugin)
  await settle()

  const searchTool = toolNamed(mockKernel, 'search_text')
  await mockKernel.invokeTool(searchTool, { pattern: 'test' }, {})

  assert.equal(ranWhich, false, 'hasRipgrep must not run `which rg`')
  assert.equal(ranRgVersion, true, 'hasRipgrep must run `rg --version`')
})

test('the reference picker reads open items from the pinned repository through fake gh', { skip: process.platform === 'win32' }, async (t) => {
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join, delimiter } = await import('node:path')
  const { setForgeEngine } = await import('@harnessdesk/cordis-host')
  const bin = mkdtempSync(join(tmpdir(), 'hd-gh-picker-'))
  const log = join(bin, 'calls')
  const list = [
    { number: 42, title: 'Fix the drawer', state: 'open', updated_at: '2026-12-13T10:00:00Z' },
    { number: 7, title: 'Add a drawer', state: 'open', updated_at: '2026-12-14T10:00:00Z', pull_request: {} },
    { number: 9, title: 'Closed drawer', state: 'closed', updated_at: '2026-12-15T10:00:00Z' },
  ]
  writeFileSync(join(bin, 'gh'), [
    '#!/bin/sh',
    `printf '%s\\n' "$@" >> '${log}'`,
    `if [ -f '${join(bin, 'refuse')}' ]; then printf 'HTTP 401\\n' >&2; exit 1; fi`,
    'case "$2" in',
    `  repos/acme/widgets/issues/42) printf '%s' '${JSON.stringify(list[0])}' ;;`,
    `  repos/acme/widgets/issues) printf '%s' '${JSON.stringify(list)}' ;;`,
    `  search/issues) printf '%s' '${JSON.stringify(list.slice(0, 1))}' ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  const before = process.env['PATH']
  process.env['PATH'] = `${bin}${delimiter}${before ?? ''}`
  t.after(() => { process.env['PATH'] = before; rmSync(bin, { recursive: true, force: true }) })
  let pinned: string | null = 'acme/widgets'
  setForgeEngine({ repository: async () => pinned } as unknown as import('@harnessdesk/cordis-host').ForgeEngine)
  t.after(() => setForgeEngine(null))
  const kernel = new ExtensionKernel()
  t.after(() => kernel.dispose())
  await kernel.load(gitPlugin)
  await settle()
  kernel.setWorkspace({ root: bin, branch: null })
  const entry = kernel.list('context').find(item => item.chip?.icon === 'issue')!
  assert.equal(entry.chip?.suggests, true)
  const suggest = async (query: string, scope: import('@harnessdesk/protocol').ScopeQuery) => {
    const rows = await kernel.suggest(entry.id, query, scope)
    assert.ok(rows)
    return rows
  }
  const scope = { runtime: runtimeId('fixture'), sessionId: 'draft' as SessionId }
  const rows = await suggest('', scope)
  assert.deepEqual(rows.map(({ ref, title, detail }) => ({ ref, title, detail })), [
    { ref: 'https://github.com/acme/widgets/pull/7', title: '#7 Add a drawer', detail: 'Pull request' },
    { ref: 'https://github.com/acme/widgets/issues/42', title: '#42 Fix the drawer', detail: 'Issue' },
  ])
  assert.equal((await suggest('Fix the drawer', scope))[0]?.ref, rows[1]?.ref)
  assert.equal((await suggest('#42', scope))[0]?.ref, rows[1]?.ref)
  await suggest('--repo=outside/another', scope)
  const args = readFileSync(log, 'utf8').split('\n')
  assert.ok(args.includes('direction=desc'))
  assert.ok(args.includes('order=desc'))
  assert.ok(args.includes('q=repo:acme/widgets is:open in:title "--repo=outside/another"'))
  assert.ok(!args.includes('--repo=outside/another'))
  writeFileSync(join(bin, 'refuse'), '')
  await assert.rejects(suggest('', scope), /not signed in/)
  pinned = null
  await assert.rejects(suggest('', scope), /no GitHub repository/)
})
