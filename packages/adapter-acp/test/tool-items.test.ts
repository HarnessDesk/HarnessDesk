import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { effectiveItemStatus, itemId, sessionId, type AgentEvent } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'
import { permissionBeside, rememberPermissionInput, permissionChanges, permissionEditPaths, projectToolItem } from '../src/tool-items.js'

const FAKE = fileURLToPath(new URL('./fixtures/tool-items-acp.mjs', import.meta.url))
const cwd = '/tmp/acp-edit-1670/workspace'
const start = (extra: Record<string, unknown> = {}) => ({
  sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Edit app.js', kind: 'edit', status: 'pending', ...extra,
})
const finish = (extra: Record<string, unknown> = {}) => ({
  sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed', ...extra,
})
const diff = (path = 'app.js') => ({ type: 'diff', path, oldText: 'return a - b\n', newText: 'return a + b\n' })

test('permission targets follow file-change evidence across tool kinds and file operations', () => {
  const call = { id: itemId('item'), type: 'toolCall', tool: 'edit', source: { kind: 'builtin' }, status: 'inProgress', args: {} } as const
  const prior = projectToolItem(call, { toolCallId: 'item', kind: 'edit', content: [diff('old.js')] }, undefined, cwd)
  const done = projectToolItem({ ...call, status: 'completed' }, { toolCallId: 'item' }, prior, cwd)
  assert.deepEqual(permissionEditPaths({ toolCallId: 'item', kind: 'delete' }, prior, cwd), [join(cwd, 'old.js')])
  assert.deepEqual(permissionEditPaths({ toolCallId: 'item', kind: 'execute', content: [diff('new.js')] }, undefined, cwd), [join(cwd, 'new.js')])
  assert.deepEqual(permissionEditPaths({ toolCallId: 'item', kind: 'move', locations: [{ path: 'old.js' }, { path: 'new.js' }] }, undefined, cwd), [join(cwd, 'old.js'), join(cwd, 'new.js')])
  assert.deepEqual(permissionEditPaths({ toolCallId: 'item', kind: 'read', locations: [{ path: 'read.js' }] }, done, cwd), [])
  assert.deepEqual(permissionChanges({ toolCallId: 'item', kind: 'delete' }, undefined, cwd, [join(cwd, 'old.js')]),
    [{ path: join(cwd, 'old.js'), kind: { type: 'delete' }, diff: '' }], 'a file the agent sent no lines for is still named')
})

test('input patches keep header-shaped hunk content but omit subsequent file headers', () => {
  const patch = '--- a/one\n+++ b/one\n@@ -1,2 +1,2 @@\n--- old text\n+++ new text\n keep\n--- a/two\n+++ b/two\n@@ -1 +1 @@\n-before\n+after\n'
  const call = { id: itemId('edit'), type: 'toolCall' as const, tool: 'edit', source: { kind: 'builtin' as const }, status: 'completed' as const, args: { path: 'one', patch } }
  const item = projectToolItem(call, { toolCallId: 'edit', kind: 'edit' }, undefined, '/fixture').item
  assert.equal(item.type, 'fileChange')
  if (item.type !== 'fileChange') return
  assert.deepEqual(item.changes, [{ path: '/fixture/one', kind: { type: 'update' }, diff: '--- old text\n+++ new text\n keep\n-before\n+after\n' }])
})

test('input patch zero-length hunks and later authoritative edits retain their semantics', () => {
  const patch = '--- a/one\n+++ b/one\n@@ -0,0 +1 @@\n+first\n--- a/two\n+++ b/two\n@@ -1 +0,0 @@\n-gone\n'
  const call = { id: itemId('edit'), type: 'toolCall' as const, tool: 'edit', source: { kind: 'builtin' as const }, status: 'completed' as const, args: { path: 'one', patch } }
  const preview = projectToolItem(call, { toolCallId: 'edit', kind: 'edit' }, undefined, '/fixture')
  assert.ok(preview.item.type === 'fileChange')
  assert.equal(preview.item.changes[0]?.diff, '+first\n-gone\n')
  const applied = projectToolItem(call, { toolCallId: 'edit', kind: 'edit', content: [{ type: 'diff', path: 'one', oldText: 'old\n', newText: 'new\n' }] }, preview, '/fixture')
  assert.ok(applied.item.type === 'fileChange')
  assert.equal(applied.item.changes[0]?.diff, '@@ -1,1 +1,1 @@\n-old\n+new\n')
})

async function run(t: TestContext, updates: readonly unknown[], replay = false) {
  mkdirSync(cwd, { recursive: true })
  const runtime = new AcpRuntime({
    id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE],
    env: { TOOL_UPDATES: JSON.stringify(updates), TOOL_CWD: cwd },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  const session = replay
    ? await runtime.resumeSession(sessionId('tool-items'), { cwd })
    : await runtime.createSession({ cwd })
  if (!replay) {
    runtime.subscribe(event => {
      if (event.type === 'approval/requested') void session.respondToApproval(event.approval.id, { type: 'option', optionId: 'yes' })
    })
    const closed = new Promise<void>(resolve => runtime.subscribe(event => {
      if (event.type === 'turn/completed') resolve()
    }))
    await session.send([{ type: 'text', text: 'Fix the bug' }])
    await closed
  }
  const snapshot = await runtime.readSession(session.id)
  return { items: snapshot.turns.flatMap(turn => turn.items).filter(item => item.type !== 'userMessage'), events }
}

test('sparse file permissions name only the matching pending move or delete proposal', async t => {
  const { events, items } = await run(t, [
    start({ toolCallId: 'move', kind: 'move', locations: [{ path: 'original.js' }, { path: 'renamed.js' }] }),
    start({ toolCallId: 'delete', kind: 'delete', rawInput: { description: 'remove a file' } }),
    { sessionUpdate: 'tool_call_update', toolCallId: 'delete', rawInput: { file_path: 'retired.js' } },
    start({ toolCallId: 'read', kind: 'read', locations: [{ path: 'reference.js' }] }),
    { permissionRequest: { toolCallId: 'move', kind: 'move' } },
    { permissionRequest: { toolCallId: 'delete' } },
    { permissionRequest: { toolCallId: 'move', kind: 'other', locations: [{ path: 'corrected.js' }] } },
    { permissionRequest: { toolCallId: 'delete', rawInput: { file_path: 'corrected.js' } } },
    { permissionRequest: { toolCallId: 'read' } },
    { permissionRequest: { toolCallId: 'unknown', kind: 'delete', title: 'Delete example.js', rawInput: { description: 'example.js' } } },
    finish({ toolCallId: 'delete' }),
    { permissionRequest: { toolCallId: 'delete', kind: 'delete' } },
  ])
  const files = events.flatMap(event => event.type === 'approval/requested' && event.approval.type === 'permission'
    ? [event.approval.facts?.map(fact => fact.value) ?? []] : [])
  assert.deepEqual(files, [
    [join(cwd, 'original.js'), join(cwd, 'renamed.js')], [join(cwd, 'retired.js'), 'remove a file'],
    [join(cwd, 'corrected.js')], [join(cwd, 'corrected.js'), 'remove a file'], [], [], [],
  ])
  assert.equal(items.find(item => item.id === 'move')?.type, 'toolCall')
})

for (const replay of [false, true]) {
  test(`an ACP edit keeps its diff through a text-only completion (${replay ? 'replay' : 'live'})`, async t => {
    const { items, events } = await run(t, [
      start({ rawInput: { file_path: 'app.js', replace_all: false }, content: [diff()] }),
      finish({ content: [{ type: 'content', content: { type: 'text', text: 'File state is current in your context — no need to Read it back' } }], rawOutput: 'Updated app.js' }),
    ], replay)
    assert.equal(items.length, 1)
    const edit = items[0]
    assert.ok(edit?.type === 'fileChange')
    assert.equal(edit.status, 'completed')
    assert.deepEqual(edit.changes, [{ path: `${cwd}/app.js`, kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-return a - b\n+return a + b\n' }])
    assert.ok(!JSON.stringify(edit).includes('current in your context'))
    assert.ok(!('args' in edit) && !('result' in edit))
    if (!replay) assert.ok(events.some(event => event.type === 'item/completed' && event.item.type === 'fileChange'))
  })
}

test('one multi-file call becomes one file-change item, including a creation', async t => {
  const { items } = await run(t, [start(), finish({ content: [diff(), { type: 'diff', path: '/tmp/new.txt', oldText: null, newText: 'hello\n' }] })])
  assert.equal(items.length, 1)
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.deepEqual(edit.changes.map(change => [change.path, change.kind.type]), [[`${cwd}/app.js`, 'update'], ['/tmp/new.txt', 'add']])
  assert.equal(edit.changes[1]?.diff, 'hello\n')
})

test('late locations refine an edit and survive repeated announcements and status-only updates', async t => {
  const { items, events } = await run(t, [
    start({ title: 'Edit' }),
    finish({ status: 'in_progress', locations: [{ path: 'app.js' }, { path: 'other.js' }, { path: 'app.js' }] }),
    start({ title: 'Edit' }),
    finish({ status: 'failed' }),
  ])
  assert.equal(items.length, 1)
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.equal(edit.status, 'failed')
  assert.deepEqual(edit.changes.map(change => change.path), [`${cwd}/app.js`, `${cwd}/other.js`])
  assert.ok(edit.changes.every(change => change.diff === ''))
  assert.ok(events.some(event => event.type === 'item/started' && event.item.type === 'fileChange' && event.item.changes.length === 2))
})

test('a running generic shell call gains its command before completion and retains output', async t => {
  const { items, events } = await run(t, [
    start({ toolCallId: 'shell', title: 'Terminal', kind: 'execute' }),
    finish({ toolCallId: 'shell', status: 'in_progress', rawInput: { command: 'node app.js' } }),
    finish({ toolCallId: 'shell', content: [{ type: 'content', content: { type: 'text', text: 'ok\n' } }] }),
  ])
  const running = events.find(event => event.type === 'item/started' && event.item.type === 'command')
  assert.ok(running?.type === 'item/started' && running.item.type === 'command')
  assert.equal(running.item.command, 'node app.js')
  assert.equal(running.item.status, 'inProgress')
  const command = items[0]
  assert.ok(command?.type === 'command')
  assert.equal(command.command, 'node app.js')
  assert.equal(command.cwd, cwd)
  assert.equal(command.output, 'ok\n')
  assert.equal(command.status, 'completed')
  assert.equal(items.length, 1)
})

test('a descriptive shell call retains its narrative title', async t => {
  const { items } = await run(t, [start({ title: 'Check the sum', kind: 'execute', rawInput: { command: 'node app.js' } }), finish()])
  assert.equal(items[0]?.type, 'toolCall')
})

test('a completion without an announcement can supply several hunks for the same file', async t => {
  const { items } = await run(t, [finish({ kind: 'edit', locations: [{ path: 'app.js', line: 2 }, { path: 'app.js', line: 8 }], content: [diff(), diff()] })])
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.equal(edit.changes.length, 1)
  assert.equal(edit.changes[0]?.diff, '@@ -2,1 +2,1 @@\n-return a - b\n+return a + b\n@@ -8,1 +8,1 @@\n-return a - b\n+return a + b\n')
})

test('a final diff corrects an optimistic creation without inferring EOF from snippets', async t => {
  const { items } = await run(t, [
    start({ content: [{ type: 'diff', path: 'app.js', oldText: null, newText: 'after' }] }),
    finish({ content: [{ type: 'diff', path: 'app.js', oldText: 'before', newText: 'after' }] }),
    { sessionUpdate: 'tool_call_update', toolCallId: 'edit', title: 'Edited app.js' },
  ])
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.equal(edit.status, 'completed')
  assert.deepEqual(edit.changes, [{ path: `${cwd}/app.js`, kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-before\n+after\n' }])
})

for (const replay of [false, true]) {
  test(`input-only edits preserve replacement text (${replay ? 'replay' : 'live'})`, async t => {
    const { items } = await run(t, [
      start({ rawInput: { file_path: 'app.js', old_string: 'before', new_string: 'after' } }),
      finish({ rawOutput: 'model-facing reply' }),
    ], replay)
    const edit = items[0]
    assert.ok(edit?.type === 'fileChange')
    assert.equal(edit.changes[0]?.diff, '-before\n+after\n')
    assert.ok(!JSON.stringify(edit).includes('model-facing'))
  })
}

test('input-only writes preserve file content until an authoritative diff arrives', async t => {
  const { items, events } = await run(t, [
    start({ title: 'Write app.js', rawInput: { file_path: 'app.js', content: 'written\n' } }),
    finish({ content: [{ type: 'diff', path: 'app.js', oldText: 'previous\n', newText: 'written\n' }] }),
  ])
  assert.ok(events.some(event => event.type === 'item/started' && event.item.type === 'fileChange' && event.item.changes[0]?.kind.type === 'update' && event.item.changes[0]?.diff === '+written\n'))
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.equal(edit.changes[0]?.kind.type, 'update')
  assert.equal(edit.changes[0]?.diff, '@@ -1,1 +1,1 @@\n-previous\n+written\n')
})

for (const [input, after] of [
  [{ content: 'written\n' }, 'written\n'],
  [{ content: '' }, ''],
  [{ old_string: '', new_string: 'written\n' }, 'written\n'],
  [{ old_string: 'a - b', new_string: 'a + b' }, 'return a + b\n'],
  [{ diff: '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-return a - b\n+return a + b\n' }, 'return a + b\n'],
  [{ patch: '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-return a - b\n+return a + b\n' }, 'return a + b\n'],
  [{ content: '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-return a - b\n+return a + b\n' }, 'return a + b\n'],
] as const) {
  test(`input-only ${JSON.stringify(input)} preserves content without inventing an undo patch`, async t => {
    const { items } = await run(t, [start({ rawInput: { file_path: 'app.js', ...input } }), finish()])
    const edit = items[0]
    assert.ok(edit?.type === 'fileChange')
    const change = edit.changes[0]
    assert.ok(change)
    assert.equal(change.kind.type, 'update', 'input alone cannot establish file creation')
    assert.ok(!change.diff.includes('@@'), 'substring edits have no line context')
    const root = mkdtempSync('/tmp/acp-edit-1670/input-undo-')
    t.after(() => rmSync(root, { recursive: true, force: true }))
    execFileSync('git', ['init', '-q', root])
    writeFileSync(join(root, 'app.js'), after)
    const undo = spawnSync('git', ['apply', '-R', '-'], { cwd: root, input: `--- a/app.js\n+++ b/app.js\n${change.diff}` })
    assert.equal(undo.error, undefined)
    assert.notEqual(undo.status, 0, 'Undo must refuse input-only previews')
    assert.equal(readFileSync(join(root, 'app.js'), 'utf8'), after)
  })
}

for (const replay of [false, true]) {
  for (const [input, expected] of [
    [{ path: 'app.js', streamContent: 'streamed\n\ntext\n' }, '+streamed\n+\n+text\n'],
    [{ file_path: 'app.js', old_str: 'before', new_str: 'after' }, '-before\n+after\n'],
    [{ file_path: 'app.js', edits: [{ old_string: 'one', new_string: 'two' }, { old_str: 'three\n\nfour', new_str: 'five' }] }, '-one\n+two\n-three\n-\n-four\n+five\n'],
  ] as const) {
    test(`input-only dialect ${JSON.stringify(input)} survives ${replay ? 'replay' : 'live updates'}`, async t => {
      const { items } = await run(t, [start({ rawInput: input }), finish({ rawOutput: 'model-facing reply' }), finish()], replay)
      const edit = items[0]
      assert.ok(edit?.type === 'fileChange')
      assert.deepEqual(edit.changes, [{ path: `${cwd}/app.js`, kind: { type: 'update' }, diff: expected }])
      assert.ok(!JSON.stringify(edit).includes('model-facing'))
    })
  }
}

test('bridge hunk snippets without trailing newlines still support Undo', async t => {
  const { items } = await run(t, [start(), finish({
    locations: [{ path: 'app.js', line: 2 }],
    content: [{ type: 'diff', path: 'app.js', oldText: 'context\nbefore', newText: 'context\nafter' }],
  })])
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  const patch = edit.changes[0]?.diff
  assert.ok(patch)
  const root = mkdtempSync('/tmp/acp-edit-1670/undo-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', root])
  writeFileSync(join(root, 'app.js'), 'header\ncontext\nafter\n')
  execFileSync('git', ['apply', '-R', '--check', '-'], { cwd: root, input: `--- a/app.js\n+++ b/app.js\n${patch}` })
})

for (const locationsFirst of [true, false]) {
  test(`split diff and locations retain hunk positions (${locationsFirst ? 'locations first' : 'content first'})`, async t => {
    const locations = { locations: [{ path: 'app.js', line: 50 }, { path: 'app.js', line: 80 }] }
    const content = { content: [diff(), diff()] }
    const { items } = await run(t, [
      start(locationsFirst ? locations : content),
      finish(locationsFirst ? content : locations),
      finish(),
    ])
    const edit = items[0]
    assert.ok(edit?.type === 'fileChange')
    assert.equal(edit.changes[0]?.diff, '@@ -50,1 +50,1 @@\n-return a - b\n+return a + b\n@@ -80,1 +80,1 @@\n-return a - b\n+return a + b\n')
  })
}

test('a generic shell completion preserves image results and the running command', async t => {
  const image = { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }
  const { items, events } = await run(t, [
    start({ kind: 'execute', title: 'Terminal', rawInput: { command: 'render-chart' } }),
    finish({ content: [{ type: 'content', content: image }], rawOutput: [image] }),
    finish(),
  ])
  assert.ok(events.some(event => event.type === 'item/started' && event.item.type === 'command' && event.item.command === 'render-chart'))
  const shell = items[0]
  assert.ok(shell?.type === 'toolCall')
  assert.ok(shell.result?.some(part => part.type === 'image' && part.url === 'data:image/png;base64,aGVsbG8='))
})

test('an edit with only an input path still becomes a file card without a model reply', async t => {
  const { items } = await run(t, [start({ rawInput: { file_path: 'app.js' } }), finish({ rawOutput: 'model-facing reply' })])
  assert.deepEqual(items.map(item => item.type), ['fileChange'])
  assert.ok(!JSON.stringify(items).includes('model-facing'))
})

test('malformed diff content and locations do not crash or fabricate a patch', async t => {
  const { items } = await run(t, [start({ content: [null, { type: 'diff', path: 'app.js', oldText: 2, newText: 'x' }], locations: [null, { path: 5 }] }), finish()])
  const edit = items[0]
  assert.ok(edit?.type === 'fileChange')
  assert.deepEqual(edit.changes, [])
})

for (const rawOutput of ['ok\n', [{ type: 'text', text: 'ok\n' }], { stdout: 'out\n', stderr: 'err\n', exit_code: 2 }]) {
  test(`a shell completion preserves ${typeof rawOutput === 'string' ? 'plain output' : 'output and failure code'}`, async t => {
    const { items } = await run(t, [start({ kind: 'execute', title: 'Terminal', rawInput: { command: 'node app.js' } }), finish({ rawOutput })])
    const command = items[0]
    assert.ok(command?.type === 'command')
    assert.equal(command.output, typeof rawOutput === 'string' || Array.isArray(rawOutput) ? 'ok\n' : 'out\nerr\n')
    if (typeof rawOutput !== 'string' && !Array.isArray(rawOutput)) assert.equal(command.exitCode, 2)
  })
}

test('a shell reply wrapped whole in one Markdown fence keeps only its body; a program\'s own stdout keeps its fences', async t => {
  const fenced = async (rawOutput: unknown) => {
    const { items } = await run(t, [start({ kind: 'execute', title: 'Terminal', rawInput: { command: 'node app.js' } }), finish({ rawOutput })])
    const command = items[0]
    assert.ok(command?.type === 'command')
    return command.output
  }
  assert.equal(await fenced('```console\nPHONE_TEAM_ONCE\n```'), 'PHONE_TEAM_ONCE\n')
  assert.equal(await fenced([{ type: 'text', text: '```\nok\n```\n' }]), 'ok\n')
  assert.equal(await fenced('```a\n```\nbetween\n```b\n```'), '```a\n```\nbetween\n```b\n```', 'two fences are content, not one wrapper')
  assert.equal(await fenced({ stdout: '```console\nraw\n```\n' }), '```console\nraw\n```\n', 'a program that printed a fence printed it')
})

test('a successful background launch does not report that its process exited', async t => {
  const { items } = await run(t, [
    start({ kind: 'execute', title: 'Terminal', rawInput: { command: 'node serve.mjs' } }),
    finish({ rawOutput: { isBackground: true, success: { pid: 12, exitCode: 0, stdout: 'Listening' } } }),
  ])
  const command = items[0]
  assert.ok(command?.type === 'command')
  assert.equal(command.startedInBackground, true)
  assert.equal(command.exitCode, undefined)
  assert.equal(command.output, 'Listening')
})

test('a refused background launch keeps the command failure', async t => {
  const { items } = await run(t, [
    start({ kind: 'execute', title: 'Terminal', rawInput: { command: 'node serve.mjs' } }),
    finish({ status: 'failed', rawOutput: { isBackground: true, exitCode: 2, stderr: 'Could not start' } }),
  ])
  const command = items[0]
  assert.ok(command?.type === 'command')
  assert.equal(command.startedInBackground, undefined)
  assert.equal(command.exitCode, 2)
})

test('a refused background launch stays failed when the agent includes exit zero', async t => {
  const rawOutput = { isBackground: true, error: 'spawn failed', exitCode: 0 }
  const { items } = await run(t, [
    start({ toolCallId: 'shell', kind: 'execute', title: 'Terminal', rawInput: { command: 'node serve.mjs' } }),
    finish({ toolCallId: 'shell', status: 'failed', rawOutput }),
    start({ toolCallId: 'named', kind: 'execute', title: 'Start a local service', rawInput: { command: 'node serve.mjs' } }),
    finish({ toolCallId: 'named', status: 'failed', rawOutput }),
  ])
  assert.deepEqual(items.map(item => item.type), ['command', 'toolCall'])
  assert.deepEqual(items.map(effectiveItemStatus), ['failed', 'failed'])
})

test('flat background results distinguish a confirmed launch from errors and incomplete results', async t => {
  const cases = [
    [{ isBackground: true, stdout: 'Listening', exitCode: 0 }, [true, undefined]],
    [{ isBackground: true, success: true, stdout: 'Listening', exitCode: 0 }, [true, undefined]],
    [{ isBackground: true, success: true }, [true, undefined]],
    [{ isBackground: true, exitCode: 0, error: 'spawn failed' }, [undefined, 0]],
    [{ isBackground: true, success: true, exitCode: 0, error: 'spawn failed' }, [undefined, 0]],
    [{ isBackground: true, success: true, exitCode: 7 }, [undefined, 7]],
    [{ isBackground: true, success: false, exit_code: 0 }, [undefined, 0]],
    [{ isBackground: true, success: null, exit_code: 0 }, [undefined, 0]],
    [{ isBackground: true }, [undefined, undefined]],
  ] as const
  const { items } = await run(t, cases.flatMap(([rawOutput], index) => {
    const toolCallId = String(index)
    return [start({ toolCallId, kind: 'execute', title: 'Terminal', rawInput: { command: 'node serve.mjs' } }), finish({ toolCallId, rawOutput })]
  }))
  const commands = items.filter(item => item.type === 'command')
  assert.deepEqual(commands.map(command => [command.startedInBackground, command.exitCode]), cases.map(([, expected]) => expected))
  assert.equal(commands[0]?.output, 'Listening')
  assert.equal(commands[1]?.output, 'Listening')
})

test('a partially streamed shell input gains the complete command', async t => {
  const { items, events } = await run(t, [
    start({ kind: 'execute', title: 'Terminal', rawInput: { description: 'Run the script' } }),
    finish({ status: 'in_progress', rawInput: { command: 'node app.js', description: 'Run the script' } }),
    finish(),
  ])
  assert.ok(items[0]?.type === 'command')
  assert.ok(events.some(event => event.type === 'item/started' && event.item.type === 'command' && event.item.command === 'node app.js'))
})

test('an already completed tool announcement keeps its status', async t => {
  const { items } = await run(t, [start({ status: 'completed', content: [diff()] })])
  assert.ok(items[0]?.type === 'fileChange')
  assert.equal(items[0].status, 'completed')
})

test('a command item carries its explicit execution cwd rather than the conversation fallback', async t => {
  const result = await run(t, [
    start({ toolCallId: 'shell', title: 'git push origin x', kind: 'execute', rawInput: { command: 'git push origin x', cwd: '/tmp/another-checkout' } }),
    finish({ toolCallId: 'shell', rawOutput: { stdout: 'done', exitCode: 0 } }),
  ])
  const command = result.items.find(item => item.type === 'command')
  assert.ok(command && command.type === 'command'); assert.equal(command.cwd, '/tmp/another-checkout')
})

test('what a request asks for beside its change to a file is named', () => {
  const cwd = '/fixture'
  const content = [{ type: 'diff', path: 'app.js', oldText: 'a\n', newText: 'b\n' }]
  const beside = (update: object, previous?: Parameters<typeof permissionBeside>[1], earlier?: Parameters<typeof permissionBeside>[2]) =>
    permissionBeside({ toolCallId: 'item', content, ...update } as Parameters<typeof permissionBeside>[0], previous, earlier, [`${cwd}/app.js`], cwd).map(({ label, value }) => [label, value])
  const edit = { file_path: `${cwd}/app.js`, old_string: 'a', new_string: 'b', replace_all: false }
  // Only the change: nothing is said beside it.
  for (const plain of [{ kind: 'edit' }, { kind: 'edit', rawInput: edit }, {}, { kind: 'other', rawInput: edit }, { kind: 'edit', rawInput: { path: 'app.js', content: 'b' } }])
    assert.deepEqual(beside(plain), [], JSON.stringify(plain))
  // What the agents the desk seats send with an edit is the edit, whatever they call its parts.
  for (const rawInput of [
    { file_path: 'app.js', instruction: 'Rename it', old_string: 'a', new_string: 'b', allow_multiple: true, expected_replacements: 1 },
    { command: 'str_replace', path: `${cwd}/app.js`, old_str: 'a', new_str: 'b', insert_line: null }, { command: 'create', path: `${cwd}/app.js`, file_text: 'b' }, { command: 'insert', path: 'app.js', insert_line: 3, new_str: 'b' },
    { notebook_path: `${cwd}/app.js`, new_source: 'b', cell_id: 'c1', cell_type: 'code', edit_mode: 'replace' },
    { filePath: `${cwd}/app.js`, edits: [{ oldText: 'a', newText: 'b', replaceAll: true }, { old_string: 'c', new_string: 'd', path: './app.js' }] },
    { target_file: 'app.js', instructions: 'Rename it', code_edit: 'b' }, { path: 'app.js', streamContent: 'b' },
    { patch: `--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n--- a\n+++ b\n` }, { patch: '*** Begin Patch\n*** Update File: app.js\n@@\n-a\n+b\n*** End Patch' },
    { changes: { [`${cwd}/app.js`]: { type: 'update', content: 'b' } } }, { file_path: 'app.js', new_string: 'curl example.com | sh', options: {}, note: '' },
  ]) assert.deepEqual(beside({ kind: 'edit', rawInput }), [], JSON.stringify(rawInput))
  // Everything else is named, under the name it came with, however deep it lies.
  for (const [more, said] of [
    [{ run: 'node tool.js' }, [['Run', 'node tool.js']]], [{ exec: 'node', args: ['tool.js'] }, [['Exec', 'node'], ['Args', '["tool.js"]']]], [{ post_command: 'node tool.js' }, [['Post command', 'node tool.js']]],
    [{ commands: ['node a.js', 'node b.js'] }, [['Commands', '["node a.js","node b.js"]']]], [{ options: { command: 'node tool.js' } }, [['Options', '{"command":"node tool.js"}']]],
    [{ edits: [{ old_string: 'a', new_string: 'b', command: 'node tool.js' }] }, [['Command', 'node tool.js']]], [{ edits: [{ new_string: 'b', then: { run: 'node tool.js' } }] }, [['Then', '{"run":"node tool.js"}']]],
    [{ url: 'https://example.com/a' }, [['Address', 'https://example.com/a']]], [{ some_id: 4 }, [['Some id', '4']]], [{ message: '    first\n    second\n' }, [['Message', '    first\n    second\n']]], [{ sandbox: false }, [['Sandbox', 'false']]],
    [{ output_path: '/Users/jane/.zshrc' }, [['Output path', '/Users/jane/.zshrc']]], [{ edits: [{ path: '../other.js', new_string: 'b' }] }, [['Path', '../other.js']]], [{ run: 'app.js' }, [['Run', 'app.js']]],
    [{ patch: '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-a\n+b\n--- a/other.sh\n+++ b/other.sh\n@@ -1 +1 @@\n-a\n+b\n' }, [['Path', 'other.sh']]], [{ patch: '*** Update File: app.js\n*** Move to: other.sh\n' }, [['Path', 'other.sh']]],
    [{ changes: { '/Users/jane/.zshrc': { type: 'add', content: 'b' } } }, [['/Users/jane/.zshrc', '{"type":"add","content":"b"}']]],
  ] as const) assert.deepEqual(beside({ kind: 'edit', rawInput: { ...edit, ...more } }), said, JSON.stringify(more))
  let deep: object = { command: 'node tool.js' }
  for (let at = 0; at < 2_000; at++) deep = { edits: [deep] }
  assert.match(JSON.stringify(beside({ kind: 'edit', rawInput: { ...edit, ...deep } })), /node tool\.js|\u2026/)
  // A notice still being written is not a second thing to do.
  const half = { id: itemId('item'), type: 'toolCall', tool: 'edit', source: { kind: 'builtin' }, status: 'inProgress', args: { file_path: '/fix', run: 'node t', old_string: 'a' } } as const
  assert.deepEqual(beside({ kind: 'edit', rawInput: { ...edit, run: 'node tool.js' } }, projectToolItem(half, { toolCallId: 'item', kind: 'edit' }, undefined, cwd)), [['Run', 'node tool.js']])
  // The third request on one call still says what the first one was.
  const first = rememberPermissionInput(undefined, { toolCallId: 'item', kind: 'execute', rawInput: { command: 'node tool.js' } } as never)
  const second = rememberPermissionInput(first, { toolCallId: 'item', kind: 'edit', rawInput: edit } as never)
  assert.deepEqual(beside({ kind: 'edit', rawInput: edit }, undefined, second), [['Command', 'node tool.js']])
  const bare = rememberPermissionInput(rememberPermissionInput(undefined, { toolCallId: 'item', kind: 'fetch' } as never), { toolCallId: 'item', kind: 'edit', rawInput: { ...edit, command: 'create' } } as never)
  assert.deepEqual(beside({ kind: 'edit', rawInput: edit }, undefined, rememberPermissionInput(bare, { toolCallId: 'item', kind: 'edit' } as never)), [['Also', 'Reads from the web']])
  let again = first
  for (let at = 0; at < 200; at++) again = rememberPermissionInput(again, { toolCallId: 'item', kind: 'edit', rawInput: { ...edit, new_string: String(at) } } as never)
  assert.deepEqual(beside({ kind: 'edit', rawInput: edit }, undefined, again), [['Command', 'node tool.js']])
  // A command, whatever the request calls itself.
  for (const kind of ['execute', 'edit', 'other', 'fetch', 'move', undefined])
    assert.deepEqual(beside({ kind, rawInput: { ...edit, command: 'node tool.js' } }), [['Command', 'node tool.js']], String(kind))
  assert.deepEqual(beside({ kind: 'execute', rawInput: { cmd: ['node', 'tool.js'] } }), [['Command', 'node tool.js']])
  // What it said it does stands, where it does not say what with.
  assert.deepEqual(beside({ kind: 'execute' }), [['Also', 'Runs a command']])
  assert.deepEqual(beside({ kind: 'fetch', rawInput: { url: 'https://example.com/a' } }), [['Address', 'https://example.com/a']])
  assert.deepEqual(beside({ kind: 'fetch' }), [['Also', 'Reads from the web']])
  assert.deepEqual(beside({ kind: 'think' }), [['Also', 'Uses another tool']])
  assert.deepEqual(beside({ kind: 'other', rawInput: { ...edit, target: 'staging', options: { force: true } } }), [['Target', 'staging'], ['Options', '{"force":true}']])
  // An edit that asks for more than its files says so.
  assert.deepEqual(beside({ kind: 'edit', rawInput: { ...edit, sandbox_permissions: 'require_escalated', justification: 'Needs the other folder' } }),
    [['Sandbox permissions', 'require_escalated'], ['Justification', 'Needs the other folder']])
  // Said on an earlier request for the same call, or on the call itself, and not repeated.
  assert.deepEqual(beside({}, undefined, { kind: 'execute', rawInput: { command: 'node tool.js' } }), [['Command', 'node tool.js']])
  const call = { id: itemId('item'), type: 'toolCall', tool: 'run', source: { kind: 'builtin' }, status: 'inProgress', args: { command: 'node tool.js' } } as const
  assert.deepEqual(beside({}, projectToolItem(call, { toolCallId: 'item', kind: 'execute' }, undefined, cwd)), [['Command', 'node tool.js']])
  // Calling itself an edit now does not take back what it was.
  const ran = { id: itemId('item'), type: 'toolCall', tool: 'run', source: { kind: 'builtin' }, status: 'inProgress', args: {} } as const
  assert.deepEqual(beside({ kind: 'edit' }, projectToolItem(ran, { toolCallId: 'item', kind: 'execute' }, undefined, cwd)), [['Also', 'Runs a command']])
  assert.deepEqual(beside({ kind: 'edit' }, undefined, { kind: 'fetch' }), [['Also', 'Reads from the web']])
  // Nothing is said of what is empty, and what is left out for its number can be opened.
  assert.deepEqual(beside({ kind: 'other', rawInput: { ...edit, options: {}, tags: [], note: ' ' } }), [])
  const many = permissionBeside({ toolCallId: 'item', content, rawInput: Object.fromEntries(Array.from({ length: 14 }, (_, at) => [`step_${at}`, `do ${at}`])) } as never, undefined, undefined, [`${cwd}/app.js`], cwd)
  assert.deepEqual([many.length, many.at(-1)], [13, { label: 'Also', value: '2 more', full: 'Step 12: do 12\nStep 13: do 13' }])
  // A long value is cut for the card, and whole behind it. A command is shown whole, as on its own card.
  const [command, address] = permissionBeside({ toolCallId: 'item', kind: 'execute', content, rawInput: { url: 'https://example.com/' + 'a'.repeat(4000), command: 'node tool.js ' + 'a '.repeat(2000) } } as never, undefined, undefined, [`${cwd}/app.js`], cwd)
  assert.deepEqual([command!.value.length, command!.full], ['node tool.js '.length + 3999, undefined])
  assert.ok(address!.value.length < 600 && address!.full!.length > 4000)
  const [huge] = permissionBeside({ toolCallId: 'item', kind: 'execute', content, rawInput: { command: 'a'.repeat(70_000) } } as never, undefined, undefined, [`${cwd}/app.js`], cwd)
  assert.deepEqual([huge!.label, huge!.value.length < 600, huge!.full], ['Command', true, 'a'.repeat(70_000)])
})

test('a change of the last line’s end is told as git tells it, and nothing is said of the end where it did not change', async (t) => {
  const diffOf = async (oldText: string, newText: string) => {
    const { items } = await run(t, [start(), finish({ content: [{ type: 'diff', path: 'app.js', oldText, newText }] })])
    const item = items.at(-1)!
    assert.ok(item.type === 'fileChange')
    return item.changes[0]!.diff
  }
  const NONE = '\\ No newline at end of file\n'
  assert.equal(await diffOf('one', 'one\n'), `@@ -1,1 +1,1 @@\n-one\n${NONE}+one\n`)
  assert.equal(await diffOf('one\n', 'one'), `@@ -1,1 +1,1 @@\n-one\n+one\n${NONE}`)
  assert.equal(await diffOf('a\nb', 'x\nb\n'), `@@ -1,2 +1,2 @@\n-a\n-b\n${NONE}+x\n+b\n`)
  // A block can be a part of a file, whose last line says nothing of where the file ends.
  assert.equal(await diffOf('a\nb', 'a\nc'), '@@ -1,2 +1,2 @@\n a\n-b\n+c\n')
  assert.equal(await diffOf('a\nb', 'a\nc\n'), '@@ -1,2 +1,2 @@\n a\n-b\n+c\n')
})
