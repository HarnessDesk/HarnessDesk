import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { wrapContext } from '@harnessdesk/protocol'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { describeAdapterConformance } from '@harnessdesk/adapter-testkit'
import type { AgentEvent, AgentItem, AgentSession } from '@harnessdesk/protocol'

import { DatabaseSync } from 'node:sqlite'

import { SCRATCH_TMP, tempDir } from './scratch.js'

import { cursorMeta, previewFor, readChatPreview, readCursorSkills, readWorkspaceChats, titleOf, workspaceKey } from '../src/index.js'
import { writeToolPlugin } from '../src/bridge.js'

/**
 * The bridge under the real HarnessDesk ACP adapter — the full path a user's
 * prompt takes: adapter → bridge process → (fake) cursor-agent process →
 * NDJSON back up. The fake emits the stream-json dialect captured from the
 * live CLI, so what these tests prove is the translation, not the tape.
 */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-cursor-agent.mjs', import.meta.url))
const WORKDIR = tempDir('cursor-acp-')
// Every runtime in this file gets its own state dir: the bridge keeps a
// session index, and tests must never write fake sessions into the real one.
const STATE = tempDir('cursor-acp-idx-')

/**
 * A Cursor config directory of the test's own. The bridge reads the CLI's
 * `modelParameters` to learn a model's parameterised form, and reading the
 * developer's real `~/.cursor` would make these tests say different things on
 * different machines.
 */
const CURSOR_HOME = tempDir('cursor-acp-home-')

// The bridge also discovers chats and skills relative to HOME, independently
// of CURSOR_CONFIG_DIR. Keep both roots inside the test's synthetic home.
const isolatedRuntime = (config: ConstructorParameters<typeof AcpRuntime>[0]): AcpRuntime =>
  new AcpRuntime({
    ...config,
    env: { HOME: CURSOR_HOME, CURSOR_CONFIG_DIR: CURSOR_HOME, ...config.env },
  })

const make = (): AcpRuntime =>
  isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
  })

describeAdapterConformance('cursor-acp', {
  create: make,
  sessionOptions: { cwd: WORKDIR },
})

test('a failed create-chat reports authentication only when Cursor confirms it is signed out', async (t) => {
  for (const [status, code, message] of [
    ['Not logged in', -32000, /cursor-agent login/],
    ['Logged in', -32603, /chat unavailable/],
    ['Status unavailable', -32603, /chat unavailable/],
  ] as const) {
    const runtime = isolatedRuntime({
      id: 'cursor', name: 'Cursor', command: process.execPath, args: [BRIDGE],
      env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, FAKE_CURSOR_AUTH_STATUS: status },
    })
    t.after(() => runtime.dispose())
    await runtime.start()
    await assert.rejects(runtime.createSession({ cwd: WORKDIR }), { code, message })
  }
})

/**
 * HarnessDesk offers every agent an MCP server carrying its plugin tools.
 * `cursor-agent` takes it through a generated plugin directory — the
 * marketplace layout, `.cursor-plugin/plugin.json` beside `.mcp.json` —
 * passed as `--plugin-dir` with `--approve-mcps` on every turn. What this
 * pins: the directory holds the offered server with its env (the per-open
 * `HD_TOOLS_CALLER` token among it), the flags actually reach the spawned
 * CLI, and `pluginTools` stays true because nothing was refused.
 */
test('the tool server is accepted through a generated plugin directory', async () => {
  const reasons: string[] = []
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['-e', ''],
      env: { HD_TOOLS_SOCKET: '/tmp/nowhere.sock' },
    },
    logger: { info: (_message: string, details?: Record<string, unknown>) => reasons.push(String(details?.['reason'] ?? '')) },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    assert.ok(session, 'the session opens with the tool server')
    assert.ok(
      !reasons.some((reason) => /mcpServers/.test(reason)),
      `nothing was refused: ${JSON.stringify(reasons)}`,
    )
    assert.equal(runtime.info.capabilities.pluginTools, true, 'the tools were taken, so the capability stands')

    const dir = join(SCRATCH_TMP, 'harnessdesk-cursor-acp', String(session.id), 'plugin')
    const manifest = JSON.parse(readFileSync(join(dir, '.cursor-plugin', 'plugin.json'), 'utf8')) as {
      name?: string
    }
    assert.equal(manifest.name, 'harnessdesk')
    const declared = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as {
      mcpServers?: Record<string, { command?: string; env?: Record<string, string> }>
    }
    const server = declared.mcpServers?.['harnessdesk']
    assert.equal(server?.command, process.execPath)
    assert.equal(server?.env?.['HD_TOOLS_SOCKET'], '/tmp/nowhere.sock')
    assert.ok(server?.env?.['HD_TOOLS_CALLER'], 'the per-open correlation token rides the env')

    // The flags reach the CLI: the fake echoes them back in its answer.
    await session.send([{ type: 'text', text: 'echo the flags' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.ok(message)
    assert.ok(
      message.text.includes(`plugin-dir=${dir} approve-mcps=true`),
      `the spawn carried the plugin flags: ${message.text}`,
    )
  } finally {
    await runtime.dispose()
  }
})

const record = (runtime: AcpRuntime) => {
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return {
    events,
    // Each turn spawns a fresh fake CLI, which a loaded CI runner can take
    // several seconds to start, so the default leaves room for that. A test
    // that bounds something on purpose passes its own deadline (#2611).
    async until(predicate: (event: AgentEvent) => boolean, timeoutMs = 20_000): Promise<AgentEvent> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = events.find(predicate)
        if (found) return found
        if (Date.now() > deadline) {
          throw new Error(`timed out; saw ${events.map((e) => e.type).join(', ')}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
  }
}

/**
 * A chat in Cursor's own store, written the way Cursor writes one: a
 * `meta.json` beside a sqlite `store.db` whose `meta` row names the latest
 * root blob, and whose blobs are the messages, addressed by their hash.
 * Tests build their own store under a temporary home — the real
 * `~/.cursor` is never read here, and never written anywhere.
 */
const writeChat = (
  home: string,
  cwd: string,
  chatId: string,
  chat: {
    title?: string
    updatedAtMs?: number
    hasConversation?: boolean
    schemaVersion?: number
    messages?: readonly { role: string; text: string }[]
  },
): void => {
  const dir = join(home, '.cursor', 'chats', workspaceKey(cwd), chatId)
  mkdirSync(dir, { recursive: true })
  const updatedAtMs = chat.updatedAtMs ?? Date.now()
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify({
      schemaVersion: chat.schemaVersion ?? 1,
      createdAtMs: updatedAtMs,
      updatedAtMs,
      hasConversation: chat.hasConversation ?? true,
      ...(chat.title !== undefined ? { title: chat.title } : {}),
      cwd,
    }),
  )
  const db = new DatabaseSync(join(dir, 'store.db'))
  db.exec('create table blobs (id text primary key, data blob); create table meta (key text primary key, value text)')
  const put = db.prepare('insert or replace into blobs (id, data) values (?, ?)')
  const refs: Buffer[] = []
  for (const message of chat.messages ?? []) {
    const data = Buffer.from(
      JSON.stringify({ role: message.role, content: [{ type: 'text', text: message.text }] }),
    )
    const id = createHash('sha256').update(data).digest()
    put.run(id.toString('hex'), data)
    refs.push(Buffer.concat([Buffer.from([0x0a, 0x20]), id]))
  }
  const root = Buffer.concat(refs)
  const rootId = createHash('sha256').update(root).digest('hex')
  put.run(rootId, root)
  db.prepare('insert or replace into meta (key, value) values (?, ?)').run(
    '0',
    Buffer.from(JSON.stringify({ agentId: chatId, name: chat.title ?? 'New Agent', latestRootBlobId: rootId })).toString('hex'),
  )
  db.close()
}

const completedTurn = (event: AgentEvent) =>
  (event as Extract<AgentEvent, { type: 'turn/completed' }>).turn

test('a turn streams thinking, a real edit as a file change, and deduplicated text', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  const cwd = tempDir('cursor-acp-turn-')
  try {
    const session = await runtime.createSession({ cwd })
    await session.send([{ type: 'text', text: 'please write a file' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'completed')

    const reasoning = turn.items.find((item) => item.type === 'reasoning')
    assert.ok(reasoning, 'thinking deltas surface as reasoning')

    const edit = turn.items.find((item): item is Extract<AgentItem, { type: 'fileChange' }> => item.type === 'fileChange')
    assert.ok(edit, 'the editToolCall surfaces as a file change')
    assert.equal(edit.status, 'completed')
    assert.deepEqual(edit.changes, [{ path: realpathSync(join(cwd, 'fake.txt')), kind: { type: 'update' }, diff: '+hi\n' }])
    assert.equal(readFileSync(join(cwd, 'fake.txt'), 'utf8'), 'hi', 'the tool call really ran')

    const messages = turn.items.filter(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    // The CLI re-sends each message's full text after its deltas — with
    // timestamp_ms mid-turn, without it at the end. Both repeats must be
    // dropped, so each text appears exactly once.
    assert.deepEqual(
      messages.map((item) => item.text),
      [
        'Writing the file now.',
        'heard: please write a file [model=auto mode=default sandbox=default plugin-dir=none approve-mcps=false]',
      ],
    )
  } finally {
    await runtime.dispose()
  }
})

test('an MCP call shows its own input and its reply as text and picture, not Cursor\'s envelope', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'mcp-call please' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const calls = turn.items.filter(
      (item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall',
    )

    const open = calls.find((call) => call.tool === 'browser_open')
    assert.ok(open, 'the call is named by its tool, not "Mcp"')
    assert.equal(open.status, 'completed')
    assert.deepEqual(open.args, { url: 'http://localhost:5173/' }, 'the input is the tool\'s own, without the envelope')
    assert.deepEqual(open.result, [
      { type: 'text', text: 'Opened — Corner Shop — http://localhost:5173/' },
      { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', mimeType: 'image/png' },
    ])

    const refused = calls.find((call) => call.tool === 'browser_evaluate')
    assert.ok(refused)
    assert.equal(refused.status, 'failed', 'an MCP reply marked isError is a failed call')
    assert.deepEqual(refused.result, [{ type: 'text', text: 'The page did not answer in time.' }])

    const read = calls.find((call) => call.tool === 'Read notes.txt')
    assert.ok(read)
    assert.deepEqual(read.result, [{ type: 'text', text: 'line one\nline two\n' }], 'a file read shows the file')

    const long = calls.find((call) => call.tool === 'Read long.txt')
    assert.ok(long)
    assert.deepEqual(long.result, [
      { type: 'text', text: 'line one\n' },
      { type: 'text', text: 'Only part of the file was read: it has 5000 lines.' },
    ], 'a read cut short says so, rather than pass for the whole file')

    const audio = calls.find((call) => call.tool === 'speak')
    assert.ok(audio)
    assert.ok(JSON.stringify(audio.result).includes('UklGRg=='), 'a block that is neither text nor a picture is kept, as the raw reply')

    assert.equal(audio.status, 'completed')
    const audioRefused = calls.find((call) => call.tool === 'speak_loud')
    assert.ok(audioRefused)
    assert.equal(audioRefused.status, 'failed', 'a reply kept raw is still a failed call when it is marked isError')

    const dump = JSON.stringify(calls.filter((call) => call !== audio && call !== audioRefused))
    for (const noise of ['providerIdentifier', 'systemReminders', 'isError']) {
      assert.ok(!dump.includes(noise), `${noise} stays out of the transcript`)
    }
  } finally {
    await runtime.dispose()
  }
})

test('model and mode picks reach the cursor-agent command line', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'fast-1')
    await session.setOption('mode', 'ask')
    await session.send([{ type: 'text', text: 'echo the flags' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.ok(message)
    assert.match(message.text, /\[model=fast-1 mode=ask sandbox=default plugin-dir=none/)
  } finally {
    await runtime.dispose()
  }
})

test('the shared ACP adapter keeps Cursor sandbox out of permission controls', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const sandbox = session.options().find((option) => option.id === 'sandbox')
    assert.ok(sandbox)
    assert.equal(sandbox.category, 'other')
  } finally {
    await runtime.dispose()
  }
})

test('the sandbox is a session control, and off by default it says nothing', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const sandbox = session.options().find((option) => option.id === 'sandbox')
    assert.ok(sandbox && sandbox.type === 'select', 'every session has one, model or not')
    assert.equal(sandbox.currentValue, 'default')

    await session.setOption('sandbox', 'enabled')
    await session.send([{ type: 'text', text: 'echo the flags' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.match(message?.text ?? '', /sandbox=enabled/)
    await assert.rejects(session.setOption('sandbox', 'maybe'), /not one of the values|not one of default/)
  } finally {
    await runtime.dispose()
  }
})

test('a conversation carries the name Cursor gave it, not one of this bridge\'s', () => {
  // Cursor files a chat under the md5 of its workspace path and writes the
  // name its own picker shows into meta.json.
  const home = tempDir('cursor-home-')
  const cwd = '/Users/someone/code/thing'
  const chatId = '2e62119d-66de-4424-bb48-57180aac291e'
  const workspace = createHash('md5').update(cwd).digest('hex')
  mkdirSync(join(home, '.cursor', 'chats', workspace, chatId), { recursive: true })
  writeFileSync(
    join(home, '.cursor', 'chats', workspace, chatId, 'meta.json'),
    JSON.stringify({ schemaVersion: 1, title: 'Safe continuous scraper', updatedAtMs: 1787433657598, cwd }),
  )
  assert.deepEqual(cursorMeta(chatId, cwd, home), {
    title: 'Safe continuous scraper',
    updatedAt: 1787433657598,
  })

  // A chat Cursor has not named — one started here and never opened there —
  // reports no name, and the bridge's own first-line one stands in.
  writeFileSync(
    join(home, '.cursor', 'chats', workspace, chatId, 'meta.json'),
    JSON.stringify({ schemaVersion: 1, hasConversation: true, cwd }),
  )
  assert.deepEqual(cursorMeta(chatId, cwd, home), { title: null, updatedAt: null })
  assert.deepEqual(cursorMeta('no-such-chat', cwd, home), { title: null, updatedAt: null })
})

test("Cursor's skills are declared from the folders Cursor scans", async () => {
  // A workspace skill, written the way Cursor writes them — description as a
  // folded block scalar, which is what its own shipped skills use.
  const skill = join(WORKDIR, '.cursor', 'skills', 'greet')
  mkdirSync(skill, { recursive: true })
  writeFileSync(
    join(skill, 'SKILL.md'),
    ['---', 'name: greet', 'description: >-', '  Says hello, at length', '  and over two lines.', '---', '# Greet'].join('\n'),
  )
  assert.deepEqual(readCursorSkills(WORKDIR, join(WORKDIR, 'nowhere')), [
    { name: 'greet', description: 'Says hello, at length and over two lines.' },
  ])

  const runtime = make()
  await runtime.start()
  try {
    const skills = await runtime.listSkills(WORKDIR)
    const greet = skills.find((entry) => entry.name === 'greet')
    assert.ok(greet, "the agent's declaration reached the runtime")
    assert.equal(greet.toggleable, false, 'Cursor configures them, not this client')
  } finally {
    await runtime.dispose()
  }
})

test('a model the account does not offer is refused by the bridge', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await assert.rejects(session.setOption('model', 'gpt-imaginary'), /not offered by this Cursor account|not one of the values/)
  } finally {
    await runtime.dispose()
  }
})

test('a prompt that looks like a flag stays a prompt', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: '--yolo -p --trust' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.ok(message)
    assert.match(message.text, /heard: --yolo -p --trust/)
  } finally {
    await runtime.dispose()
  }
})

test('an attached image is written to disk and named to cursor-agent with @path', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    assert.equal(runtime.info.capabilities.imageInput, true, 'the bridge declares image input')
    const session = await runtime.createSession({ cwd: WORKDIR })
    // A 1×1 PNG, the smallest real image there is.
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    await session.send([
      { type: 'image', url: `data:image/png;base64,${png}`, name: 'dot.png' },
      { type: 'text', text: 'what colour is it' },
    ])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.ok(message)
    // The user's words come first — they are the title — and the image
    // reference follows them, pointing at a file that really holds the bytes.
    const match = /heard: what colour is it\n\nThe user attached this image; look at it: @(\S+\.png)/.exec(message.text)
    assert.ok(match, `the prompt names the spilled image: ${message.text}`)
    // Under this run's own temp root, not the fixed one every cursor-acp on
    // the machine shares: a parallel test process cleaning that root out from
    // under this read is what used to make this test flaky on CI.
    assert.ok(match[1]!.startsWith(`${SCRATCH_TMP}/`), `the image is spilled inside this run: ${match[1]}`)
    assert.equal(readFileSync(match[1]!).toString('base64'), png)
    // The transcript keeps the image as the user sent it, name included.
    const user = turn.items.find((item): item is Extract<AgentItem, { type: 'userMessage' }> => item.type === 'userMessage')
    assert.ok(user)
    assert.deepEqual(user.content[0], { type: 'image', url: `data:image/png;base64,${png}`, name: 'dot.png' })
  } finally {
    await runtime.dispose()
  }
})

test('interrupt kills the cursor-agent process and lands as interrupted', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'be slow about it' }])
    await tape.until((event) => event.type === 'item/delta')
    await session.interrupt()
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'interrupted')
  } finally {
    await runtime.dispose()
  }
})

test('a cursor-agent error fails the turn in its own words', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'explode' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'failed')
    assert.match(turn.error?.message ?? '', /the model refused to continue/)
  } finally {
    await runtime.dispose()
  }
})

test('the flat catalog collapses into families with dimension controls', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const model = session.options().find((option) => option.id === 'model')
    assert.ok(model && model.type === 'select')
    const values = model.choices.map((choice) => choice.value)
    assert.ok(values.includes('brain-9'), 'the family is one row')
    assert.ok(!values.some((value) => value.startsWith('brain-9-')), 'variants are not rows')

    await session.setOption('model', 'brain-9')
    const effort = session.options().find((option) => option.id === 'effort')
    assert.ok(effort && effort.type === 'select', 'picking a family declares its effort control')
    // `max` is a level of reasoning, not Cursor's Max mode — cursor-agent
    // resolves `-max` and `-xhigh` at the same context window — so it is
    // offered like any other level rather than gated behind a switch.
    assert.deepEqual(effort.choices.map((choice) => choice.value), ['low', 'high', 'max'])
    assert.ok(session.options().some((option) => option.id === 'thinking'), 'and its thinking toggle')
    await session.setOption('effort', 'max')
    const after = session.options().find((option) => option.id === 'effort')
    assert.equal(after?.currentValue, 'max', 'and picking it sticks')
  } finally {
    await runtime.dispose()
  }
})

test('a dimension the family has no say in is greyed, not withdrawn', async () => {
  // The break this fixes: switching to a family without a thinking variant
  // used to withdraw the `thinking` switch entirely, and the next round trip
  // — the composer re-offering the picks it is holding — then failed on
  // "Cursor has no session option named \"thinking\"", which ate the model
  // change with it.
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    await session.setOption('thinking', true)
    assert.equal(session.options().find((option) => option.id === 'thinking')?.currentValue, true)

    await session.setOption('model', 'fast-1')
    const thinking = session.options().find((option) => option.id === 'thinking')
    assert.ok(thinking, 'the switch is still declared')
    assert.equal(thinking.currentValue, false, 'and switched to what will actually run')
    assert.match(thinking.disabled ?? '', /no thinking mode/, 'greyed, with the reason')
    const effort = session.options().find((option) => option.id === 'effort')
    assert.match(effort?.disabled ?? '', /one level of effort/)

    // The preference outlives the family it could not be honoured on.
    await session.setOption('model', 'brain-9')
    assert.equal(session.options().find((option) => option.id === 'thinking')?.currentValue, true)
  } finally {
    await runtime.dispose()
  }
})

test('the catalogue lists families with every level they have', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const models = await runtime.listModels()
    const brain = models.find((model) => model.id === 'brain-9')
    assert.ok(brain, 'the family is the catalogue row')
    // The catalogue says what the model can do, `max` included: it is the
    // top level of reasoning, not a separate tier to be unlocked.
    assert.deepEqual(
      brain.reasoningLevels.map((level) => level.label),
      ['Low', 'High', 'Max'],
    )
    // A family whose ids carry no effort token has none — and says so, so
    // nothing borrows the levels of whichever family is current.
    assert.deepEqual(models.find((model) => model.id === 'fast-1')?.reasoningLevels, [])
    assert.equal(models.find((model) => model.id === 'auto')?.isDefault, true)
  } finally {
    await runtime.dispose()
  }
})

test('dimension picks compose the concrete id on the command line', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    await session.setOption('thinking', true)
    await session.setOption('effort', 'high')
    await session.send([{ type: 'text', text: 'which variant?' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const message = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.ok(message)
    assert.match(message.text, /\[model=brain-9-thinking-high /)
  } finally {
    await runtime.dispose()
  }
})

test('a Cursor conversation survives the bridge process', async () => {
  const { mkdtempSync: mkTemp, rmSync } = await import('node:fs')
  const dir = mkTemp(join(tmpdir(), 'cursor-acp-state-'))
  const withState = (): AcpRuntime =>
    isolatedRuntime({
      id: 'cursor',
      name: 'Cursor Agent',
      command: process.execPath,
      args: [BRIDGE],
      env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: dir, CURSOR_CONFIG_DIR: CURSOR_HOME },
    })

  const first = withState()
  await first.start()
  const tapeA = record(first)
  let id: string
  try {
    // A chat nobody speaks to is not a conversation: options probes and
    // abandoned drafts create chats, and the list must not fill with them.
    await first.createSession({ cwd: WORKDIR })
    const session = await first.createSession({ cwd: WORKDIR })
    id = String(session.id)
    await session.send([{ type: 'text', text: 'remember this cursor chat' }])
    await tapeA.until((event) => event.type === 'turn/completed')
    const indexed = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')) as { sessions: { sessionId: string }[] }
    assert.deepEqual(
      indexed.sessions.map((row) => row.sessionId),
      [id],
      'only the chat that was spoken to is remembered',
    )
    if (process.platform !== 'win32') {
      assert.equal(statSync(dir).mode & 0o777, 0o700, 'the previews are the person\'s alone')
      assert.equal(statSync(join(dir, 'sessions.json')).mode & 0o777, 0o600)
    }
  } finally {
    await first.dispose()
  }

  const second = withState()
  await second.start()
  const tapeB = record(second)
  try {
    assert.equal(second.info.capabilities.listHistory, true)
    const listed = await second.listSessions()
    const row = listed.data.find((entry) => String(entry.id) === id)
    assert.ok(row, 'the conversation is listed by a fresh process')
    // Cursor has not named this chat — its CLI never does — so it carries
    // no title here either, and what the user asked is the preview.
    assert.equal(row.title, null, 'a name is Cursor’s to write, not this bridge’s')
    assert.match(row.preview ?? '', /remember this cursor chat/)

    // Loading opens it empty — Cursor keeps the transcript — but the chat
    // continues: the next prompt resumes the same chat id.
    const resumed = await second.resumeSession(row.id)
    await resumed.send([{ type: 'text', text: 'still there?' }])
    const completed = await tapeB.until((event) => event.type === 'turn/completed')
    assert.equal(
      (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status,
      'completed',
    )
  } finally {
    await second.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a title is the first line the user wrote, not the context block prepended for the model', () => {
  assert.equal(titleOf('Fix the bug\nmore detail'), 'Fix the bug')
  assert.equal(
    titleOf(`${wrapContext('Handed off from Claude Code — “x”', '## Goal\nstuff')}\n\nAdd a New game button`),
    'Add a New game button',
  )
  assert.equal(titleOf(wrapContext('x', 'only context')), 'x')
})

test('a message that is only a context block is named by what the block says it is, never by its markup', () => {
  // #47: with nothing of the user's left, the title fell back to the raw envelope.
  assert.equal(
    titleOf(wrapContext('Handed off from Claude Code — “x”', '## Goal\nstuff')),
    'Handed off from Claude Code — “x”',
  )
  // An envelope with no label is one written with an empty `source`; a bare
  // `<context>` is not an envelope at all, and is the user's own words (#224).
  assert.equal(titleOf(wrapContext('', 'only context')), '')
  assert.equal(titleOf('<context>only context</context>'), '<context>only context</context>')
  // Round 1 of #167: the envelope writes its label with JSON.stringify, so a quote or a backslash arrives escaped.
  for (const label of ['Handed off from Claude Code — “fix: "404" on reload”', 'Handed off from C:\\work\\retry', 'Plain']) {
    assert.equal(titleOf(wrapContext(label, '## Goal\nstuff')), label, label)
  }
})

test('a message of several context blocks is named by the first, and by one line of it', () => {
  // Round 3 of #167: which block names it is pinned here, and a label with a line break in it put the rest in the row.
  assert.equal(titleOf(`${wrapContext('Handed off from Claude Code', 'a')}\n\n${wrapContext('Git', 'b')}`), 'Handed off from Claude Code')
  assert.equal(titleOf(wrapContext('Handed off\nfrom Claude Code', 'body')), 'Handed off')
})

test('a stored preview that says nothing gives way to the next turn\'s title', () => {
  // Round 1 of #167: an empty preview from a context-only first turn was kept with ??, for good.
  assert.equal(previewFor('', 'Fix the bug'), 'Fix the bug')
  assert.equal(previewFor(undefined, wrapContext('', 'only context')), null)
  assert.equal(previewFor('Earlier name', 'Fix the bug'), 'Earlier name')
})

test('an unmarked legacy-looking context remains a stored name', () => {
  // Without the desk marker, old markup cannot be distinguished from typed words.
  assert.equal(previewFor('<context source="Handed off from Claude Code — \\"x\\"">', 'Fix the bug'), '<context source="Handed off from Claude Code — \\"x\\"">')
  assert.equal(previewFor('<context source="">', 'Fix the bug'), '<context source="">')
  // #224: nothing writes a bare `<context>`, so a stored name that is one is a name.
  assert.equal(previewFor('<context>', 'Fix the bug'), '<context>')
  assert.equal(previewFor('<context source="Handed off', 'Fix the bug'), '<context source="Handed off')
  // #188: the envelope opens `<context` and a space or `>`, so words that only start with it are the user's own.
  assert.equal(previewFor('<context-free grammars, explained', 'Fix the bug'), '<context-free grammars, explained')
  assert.equal(titleOf('<context-free> grammar </context> is what I mean'), '<context-free> grammar </context> is what I mean')
  // Nor is a space after it: the envelope is `<context source="…">` or `<context>` (review of #207, round 1).
  assert.equal(previewFor('<context switching in Go', 'Fix the bug'), '<context switching in Go')
  assert.equal(titleOf('<context switching in Go'), '<context switching in Go')
})

test('an envelope is what wrapContext writes, so any other whitespace before `source=` is the user\u2019s words (#224)', () => {
  /* One question asked in four places in three spellings. `stripEnvelope` had
     a pattern of its own that took *any* whitespace before `source=`, so it
     cut this block out; `splitContext` requires the one space `wrapContext`
     writes and so could not read its label. With nothing left and no label to
     fall back to, the conversation was named nothing at all. */
  assert.equal(titleOf('<context\nsource="Git">\nOn main\n</context>'), '<context')
  assert.equal(titleOf('<context  source="Git">\nOn main\n</context>'), '<context  source="Git">')
  // The control: the one space wrapContext writes is read, label and all.
  assert.equal(titleOf(wrapContext('Git', 'On main')), 'Git')
})

test('a conversation is named through a turn: by its block\'s label, or by the next turn when the block has none', async () => {
  // Round 3 of #167: titleOf and previewFor were tested alone, never through a turn into sessions.json.
  const dir = tempDir('cursor-acp-preview-')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: dir },
  })
  await runtime.start()
  const tape = record(runtime)
  const turns = () => tape.events.filter((event) => event.type === 'turn/completed').length
  const say = async (session: Awaited<ReturnType<AcpRuntime['createSession']>>, text: string) => {
    const done = turns() + 1
    await session.send([{ type: 'text', text }])
    await tape.until(() => turns() >= done, 20_000)
  }
  const preview = (id: unknown) =>
    (JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')) as { sessions: { sessionId: string; preview: string | null }[] }).sessions.find(
      (row) => row.sessionId === String(id),
    )?.preview
  const ids: string[] = []
  try {
    const labelled = await runtime.createSession({ cwd: WORKDIR })
    ids.push(String(labelled.id))
    await say(labelled, wrapContext('Handed off from Claude Code', '## Goal\nstuff'))
    assert.equal(preview(labelled.id), 'Handed off from Claude Code', 'named by the label, not the markup')
    await say(labelled, 'Fix the bug')
    assert.equal(preview(labelled.id), 'Handed off from Claude Code', 'and the name stays')

    const unlabelled = await runtime.createSession({ cwd: WORKDIR })
    ids.push(String(unlabelled.id))
    await say(unlabelled, wrapContext('', 'only context'))
    assert.equal(preview(unlabelled.id), null, 'nothing to be named by yet')
    await say(unlabelled, 'Fix the bug')
    assert.equal(preview(unlabelled.id), 'Fix the bug', 'so the next turn names it')
  } finally {
    await runtime.dispose()
  }
  // The list a desk reads after a restart: conversations not open in this
  // process are the bridge's own session/list, where the name is read.
  const later = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: dir },
  })
  await later.start()
  try {
    const listed = await later.listSessions({ cwd: WORKDIR })
    const named = (id: string | undefined) => listed.data.find((row) => String(row.id) === id)?.preview
    assert.equal(named(ids[0]), 'Handed off from Claude Code', 'the list names it by its label')
    assert.equal(named(ids[1]), 'Fix the bug', 'and the unlabelled one by its next turn')
  } finally {
    await later.dispose()
  }
})

test('the list preserves unmarked context lookalikes and <context- as stored words', async () => {
  const dir = tempDir('cursor-acp-legacy-')
  const at = new Date().toISOString()
  // Old unmarked markup could have been typed by the person, so retain it verbatim.
  writeFileSync(
    join(dir, 'sessions.json'),
    JSON.stringify({
      sessions: [
        { sessionId: 'legacy-whole', cwd: WORKDIR, preview: '<context source="Handed off from Claude Code">', updatedAt: at },
        { sessionId: 'legacy-cut', cwd: WORKDIR, preview: '<context source="Handed off from Claude Code — the packet for the wid', updatedAt: at },
        { sessionId: 'grammar', cwd: WORKDIR, preview: '<context-free grammars, explained', updatedAt: at },
      ],
    }),
  )
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: dir },
  })
  await runtime.start()
  try {
    const listed = await runtime.listSessions({ cwd: WORKDIR })
    const row = (id: string) => listed.data.find((one) => String(one.id) === id)
    assert.ok(row('legacy-cut'), 'the row cut short is listed')
    assert.equal(row('legacy-whole')?.preview, '<context source="Handed off from Claude Code">')
    assert.equal(row('legacy-cut')?.preview, '<context source="Handed off from Claude Code — the packet for the wid')
    assert.equal(row('grammar')?.preview, '<context-free grammars, explained')
  } finally {
    await runtime.dispose()
  }
})

test('the model list ages out, so a long-lived bridge sees models Cursor adds later', async () => {
  // TTL 0: every session/new re-asks; the extra-models file is what Cursor
  // "added" between the two asks.
  const extra = join(tempDir('cursor-acp-extra-'), 'models.txt')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_ACP_MODELS_TTL_MS: '0',
      FAKE_CURSOR_EXTRA_MODELS: extra,
    },
  })
  await runtime.start()
  try {
    const first = await runtime.createSession({ cwd: WORKDIR })
    const before = first.options().find((option) => option.id === 'model')
    assert.ok(before?.type === 'select' && !before.choices.some((c) => c.value === 'later-1'))
    writeFileSync(extra, 'later-1 - Later Model\n')
    const second = await runtime.createSession({ cwd: WORKDIR })
    const after = second.options().find((option) => option.id === 'model')
    assert.ok(after?.type === 'select' && after.choices.some((c) => c.value === 'later-1'), 'the new family is offered')
  } finally {
    await runtime.dispose()
  }
})

/**
 * The window in a label is not the family's name. Cursor's flat catalogue
 * labels a slug with a context figure — "Claude Opus 4.6 1M" — which is per
 * variant, pinned by the slug, and not what runs (a "1M" label resolved to
 * 200K on the wire). Cursor's own picker leaves it off. Shown, the picker read
 * a wide window beside a Max mode switch that was off.
 */
test('a family is named without the window its flat labels carry', async () => {
  const extra = join(tempDir('cursor-acp-window-'), 'models.txt')
  writeFileSync(
    extra,
    'orb-2-high - Orb 2 1M\norb-2-high-thinking - Orb 2 1M Thinking\norb-2-low - Orb 2 1M Low\n' +
      'spark-3 - Spark 3 200K\nzed-4k-high - Zed-4K High\n',
  )
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, FAKE_CURSOR_EXTRA_MODELS: extra },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const model = session.options().find((option) => option.id === 'model')
    assert.ok(model && model.type === 'select')
    const named = Object.fromEntries(model.choices.map((choice) => [choice.value, choice.label]))
    assert.equal(named['orb-2'], 'Orb 2', 'the window and the dimensions both come off')
    assert.equal(named['spark-3'], 'Spark 3', 'a K window too')
    assert.equal(named['brain-9'], 'Brain 9', 'and a label without one is untouched')
    assert.equal(named['zed-4k'], 'Zed-4K', 'a figure that is part of the name is not a window')
  } finally {
    await runtime.dispose()
  }
})

/**
 * An id nobody has a record of is answered as JSON-RPC `-32602`, the params
 * naming nothing — the same answer the Claude bridge gives — rather than as
 * the `-32603` internal error every other thrown reason becomes. The host
 * reads that code to tell "the agent disowned this conversation" from "the
 * agent could not, right now".
 *
 * Only when the client names no folder, and so on the wire rather than
 * through the adapter, which always names one: given a folder the bridge
 * opens the chat and lets `--resume` decide on the first turn, because a
 * chat that never took a turn has no folder in Cursor's store and cannot
 * be told from an unknown id here.
 */
test('a conversation Cursor has no record of is refused as an unknown id, not an internal error', async () => {
  const child = spawn(process.execPath, [BRIDGE], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: CURSOR_HOME,
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
    },
  })
  const answers = new Map<number, (message: Record<string, unknown>) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line) as Record<string, unknown>
    if (typeof message['id'] === 'number') answers.get(message['id'])?.(message)
  })
  const ask = (id: number, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      answers.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  try {
    await ask(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
    const refused = await ask(2, 'session/load', { sessionId: 'no-such-chat' })
    const error = refused['error'] as { code?: unknown; message?: unknown } | undefined
    assert.ok(error, 'the load is refused')
    assert.equal(error.code, -32602, 'the params name nothing')
    assert.match(String(error.message), /no record of session no-such-chat/)
  } finally {
    child.stdin.end()
    child.kill('SIGTERM')
  }
})

test('the turn\'s tokens reach the client; the context fill stays unknown, as Cursor does not report it', async () => {
  const runtime = make()
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'count me' }])
    await tape.until((event) => event.type === 'turn/completed')
    const usage = (await runtime.readSession(session.id)).usage
    assert.ok(usage, 'result.usage became the session usage')
    assert.equal(usage.last.inputTokens, 1200)
    assert.equal(usage.last.outputTokens, 80)
    assert.equal(usage.total.totalTokens, 1280)
    // The cache split the CLI reports since 2026.08.31, in ACP's slots for it.
    assert.equal(usage.last.cachedInputTokens, 900, 'cacheReadTokens is the cached share of the input')
    assert.equal(usage.last.cacheWriteTokens, 100, 'cacheWriteTokens travels as the write half')
    assert.equal(usage.contextUsed ?? null, null, 'no window size, no fill — never a guess')
    assert.equal(usage.contextWindow ?? null, null)

    await session.send([{ type: 'text', text: 'again' }])
    await tape.until((event) => event.type === 'turn/completed' && tape.events.indexOf(event) > 0 && tape.events.filter((e) => e.type === 'turn/completed').length === 2)
    const again = (await runtime.readSession(session.id)).usage
    assert.equal(again?.total.totalTokens, 2560, 'turns accumulate')
    assert.equal(again?.last.totalTokens, 1280)
  } finally {
    await runtime.dispose()
  }
})

/**
 * A workspace's chats as Cursor records them, including the ones this
 * bridge never ran. `hasConversation` is Cursor's own record of whether
 * anyone has spoken: `create-chat` mints ids for options probes and
 * abandoned drafts too, and those must not fill the list.
 */
test('Cursor’s store lists the workspace’s chats, newest first, and skips the ones nobody spoke to', () => {
  const home = tempDir('cursor-store-')
  const cwd = '/tmp/some-workspace'
  writeChat(home, cwd, 'named-in-the-ide', {
    title: 'Payment Retry Audit',
    updatedAtMs: 3_000,
    messages: [{ role: 'user', text: '<user_query>\nlook at the retry path\n</user_query>' }],
  })
  writeChat(home, cwd, 'made-by-the-cli', {
    updatedAtMs: 9_000,
    messages: [{ role: 'user', text: '<user_query>\nadd a health check\n</user_query>' }],
  })
  writeChat(home, cwd, 'never-spoken-to', { updatedAtMs: 10_000, hasConversation: false })

  const chats = readWorkspaceChats(cwd, home)
  assert.deepEqual(
    chats.map((chat) => [chat.chatId, chat.title]),
    [
      ['made-by-the-cli', null],
      ['named-in-the-ide', 'Payment Retry Audit'],
    ],
  )
  assert.equal(readWorkspaceChats('/tmp/a-workspace-cursor-never-saw', home).length, 0)
})

test('a chat that opened with only a context block is named by its label, in Cursor’s transcript too', () => {
  // Round 4 of #167: the transcript skipped a context-only opening, so the list named the chat by its second message.
  const home = tempDir('cursor-store-')
  const cwd = '/tmp/preview-workspace'
  writeChat(home, cwd, 'labelled', {
    messages: [
      { role: 'user', text: `<user_query>\n${wrapContext('Handed off from Claude Code', '## Goal\nstuff')}\n</user_query>` },
      { role: 'assistant', text: 'Read it.' },
      { role: 'user', text: '<user_query>\nFix the bug\n</user_query>' },
    ],
  })
  assert.equal(readChatPreview('labelled', cwd, home), 'Handed off from Claude Code')
  // A block with no label names nothing, and the next message names the chat.
  writeChat(home, cwd, 'unlabelled', {
    messages: [
      { role: 'user', text: `<user_query>\n${wrapContext('', 'only context')}\n</user_query>` },
      { role: 'user', text: '<user_query>\nFix the bug\n</user_query>' },
    ],
  })
  assert.equal(readChatPreview('unlabelled', cwd, home), 'Fix the bug')
})

test('a label written escaped is read whole in Cursor’s transcript, and a name is one width wherever it came from (#188)', () => {
  const home = tempDir('cursor-store-')
  const cwd = '/tmp/escaped-workspace'
  // wrapContext writes the label with JSON.stringify: a quote, a backslash and a line break arrive escaped.
  writeChat(home, cwd, 'escaped', {
    messages: [{ role: 'user', text: `<user_query>\n${wrapContext('Handed off from "Claude" \\ Code\nsecond line', 'goal')}\n</user_query>` }],
  })
  assert.equal(readChatPreview('escaped', cwd, home), 'Handed off from "Claude" \\ Code')

  // A label was cut at 80 and the user's words at 120; the words through Cursor's transcript are the control.
  const words = 'w'.repeat(150)
  const label = 'l'.repeat(150)
  writeChat(home, cwd, 'words', { messages: [{ role: 'user', text: `<user_query>\n${words}\n</user_query>` }] })
  writeChat(home, cwd, 'label', { messages: [{ role: 'user', text: `<user_query>\n${wrapContext(label, 'goal')}\n</user_query>` }] })
  assert.equal(readChatPreview('words', cwd, home)?.length, 120)
  assert.equal(readChatPreview('label', cwd, home)?.length, 120)
  assert.equal(titleOf(words).length, 120)
  assert.equal(titleOf(wrapContext(label, 'goal')).length, 120)
})

/**
 * The opening ask of a chat this bridge never ran. Without it an unnamed
 * chat — every chat Cursor's own CLI creates — is a row reading "Untitled
 * session", which is true and useless.
 */
test('the ask a chat opened with is read from Cursor’s transcript, past the context it injects', () => {
  const home = tempDir('cursor-store-')
  const cwd = '/tmp/preview-workspace'
  writeChat(home, cwd, 'chat-1', {
    messages: [
      { role: 'system', text: 'You are an AI coding assistant.' },
      { role: 'user', text: '<user_info>\nOS Version: darwin\n</user_info>' },
      { role: 'user', text: '<timestamp>now</timestamp>\n<user_query>\nrename the exports in app.js\n</user_query>' },
      { role: 'assistant', text: 'Done.' },
    ],
  })
  assert.equal(readChatPreview('chat-1', cwd, home), 'rename the exports in app.js')

  // A context block HarnessDesk prepended is for the model, not a description.
  writeChat(home, cwd, 'chat-2', {
    messages: [
      { role: 'user', text: `<user_query>\n${wrapContext('Handed off', 'goal')}\n\nfinish the migration\n</user_query>` },
    ],
  })
  assert.equal(readChatPreview('chat-2', cwd, home), 'finish the migration')

  // A schema this reader was not written against is left alone: the row
  // keeps whatever else is known about it rather than a guess.
  writeChat(home, cwd, 'chat-3', {
    schemaVersion: 2,
    messages: [{ role: 'user', text: '<user_query>\nfrom the future\n</user_query>' }],
  })
  assert.equal(readChatPreview('chat-3', cwd, home), null)
  assert.equal(readChatPreview('no-such-chat', cwd, home), null)
})

/**
 * A chat Cursor compacted. When the context fills, Cursor replaces the head of
 * the thread with a summary of it, in the user's seat — as a `<summary>` block
 * or a `[Previous conversation summary]:` line — and the thread then opens
 * with the summary, not with what anyone asked. Naming a chat after its first
 * user message named it `<summary> 1. Primary Request and Intent …`, down the
 * whole list. A summary is not what the person said: the name is the first
 * thing they actually asked, and a chat with nothing but the summary has none.
 */
test('a chat Cursor compacted is named by the person’s first real message, never by the summary', () => {
  const home = tempDir('cursor-store-')
  const cwd = '/tmp/compacted-workspace'
  const head = [
    { role: 'system', text: 'You are an AI coding assistant.' },
    { role: 'user', text: '<user_info>\nOS Version: darwin\n</user_info>' },
  ]
  writeChat(home, cwd, 'summary-block', {
    messages: [
      ...head,
      { role: 'user', text: '<summary> 1. Primary Request and Intent: Worker 4 was asked to retry the checkout call on a 502.\n2. Key Technical Concepts: backoff\n</summary>' },
      { role: 'assistant', text: 'Picking it up.' },
      { role: 'user', text: '<timestamp>now</timestamp>\n<user_query>\nnow add the jitter\n</user_query>' },
    ],
  })
  assert.equal(readChatPreview('summary-block', cwd, home), 'now add the jitter')

  writeChat(home, cwd, 'summary-line', {
    messages: [
      ...head,
      { role: 'user', text: '[Previous conversation summary]: Summary: 1. Primary Request and Intent: the retry path' },
      { role: 'user', text: '<user_query>\nnow add the jitter\n</user_query>' },
    ],
  })
  assert.equal(readChatPreview('summary-line', cwd, home), 'now add the jitter')

  // Nothing after it that a person wrote: no name to give, so the row says what it has — it does not wear the summary.
  writeChat(home, cwd, 'summary-only', {
    messages: [
      ...head,
      { role: 'user', text: '<summary> 1. Primary Request and Intent: Worker 4 was asked to' },
      { role: 'assistant', text: 'Picking it up.' },
    ],
  })
  assert.equal(readChatPreview('summary-only', cwd, home), null)
  // The row itself: neither the title nor the ask is the summary.
  assert.equal(titleOf('<summary> 1. Primary Request and Intent: Worker 4 was asked to'), '')
})

/**
 * The point of all of it: a conversation the user started in Cursor — its
 * IDE or its CLI — is listed here under Cursor's own name, and can be
 * carried on from here. Nothing about it was ever in this bridge's index.
 */
test('a chat started in Cursor is listed under Cursor’s name and resumes from here', async () => {
  const home = tempDir('cursor-home-')
  const state = tempDir('cursor-acp-idx-')
  const cwd = tempDir('cursor-elsewhere-')
  writeChat(home, cwd, 'a-chat-from-cursor', {
    title: 'Retry Path Audit',
    updatedAtMs: Date.parse('2026-08-23T10:00:00.000Z'),
    messages: [
      { role: 'user', text: '<user_info>\nOS Version: darwin\n</user_info>' },
      { role: 'user', text: '<user_query>\nwhy does the retry loop give up early?\n</user_query>' },
    ],
  })
  writeChat(home, cwd, 'an-empty-draft', { hasConversation: false, updatedAtMs: Date.now() })

  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, HOME: home },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    // The bridge learns the workspace from the session the client opened in
    // it; the chat itself it has never seen.
    const opened = await runtime.createSession({ cwd })
    const listed = await runtime.listSessions()
    const row = listed.data.find((entry) => String(entry.id).endsWith('a-chat-from-cursor'))
    assert.ok(row, 'a chat only Cursor knows about is listed')
    assert.equal(row.title, 'Retry Path Audit', 'Cursor’s own name, unchanged')
    assert.equal(row.preview, 'why does the retry loop give up early?')
    assert.equal(row.cwd, cwd)
    assert.equal(
      listed.data.some((entry) => String(entry.id).endsWith('an-empty-draft')),
      false,
      'a chat nobody spoke to is not a conversation',
    )

    // And it carries on: the id is Cursor's, and `--resume` takes it.
    const resumed = await runtime.resumeSession(row.id)
    // Open, it still reads as itself: nothing is replayed into this process,
    // so the ask it opened with has to come from Cursor's own record.
    const open = (await runtime.listSessions()).data.find((entry) => entry.id === row.id)
    assert.equal(open?.preview, 'why does the retry loop give up early?')
    await resumed.send([{ type: 'text', text: 'carry on' }])
    const completed = await tape.until((event) => event.type === 'turn/completed')
    assert.equal(
      (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn.status,
      'completed',
    )
  } finally {
    await runtime.dispose()
  }
})

test('Max mode is offered once Cursor has named the model\'s windows', async () => {
  // Cursor's Max mode is a wider context window, and the only way to ask for
  // one is the parameterised selection the CLI keeps in its config — a flat
  // `--model` slug pins the window it was minted with. So the switch can only
  // be offered for a model the CLI has already written parameters for.
  const home = tempDir('cursor-acp-home-')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: tempDir('cursor-acp-idx-'),
      CURSOR_CONFIG_DIR: home,
    },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    const unknown = session.options().find((option) => option.id === 'max-mode')
    assert.ok(unknown, 'the switch is always declared')
    assert.match(unknown.disabled ?? '', /Send one message/, 'and says how to make it available')

    // What an ordinary turn teaches: the CLI writes the parameterised form of
    // whatever slug it was given, windows and all.
    writeFileSync(
      join(home, 'cli-config.json'),
      JSON.stringify({
        modelParameters: {
          'brain-9': [
            { id: 'thinking', value: 'true' },
            { id: 'context', value: '200k' },
            { id: 'effort', value: 'high' },
          ],
          'fast-1': [{ id: 'effort', value: 'high' }],
        },
      }),
    )
    const again = await runtime.createSession({ cwd: WORKDIR })
    await again.setOption('model', 'brain-9')
    const offered = again.options().find((option) => option.id === 'max-mode')
    assert.equal(offered?.disabled, undefined, 'a model with a context window can be widened')
    assert.equal(offered?.category, '_speed', 'Max mode is a lane of the model, shown beside it')
    assert.equal(again.options().find((option) => option.id === 'fast')?.category, '_speed')
    await again.setOption('max-mode', true)
    assert.equal(again.options().find((option) => option.id === 'max-mode')?.currentValue, true)

    // A model whose parameters carry no context has no wider window to reach.
    await again.setOption('model', 'fast-1')
    const flat = again.options().find((option) => option.id === 'max-mode')
    assert.match(flat?.disabled ?? '', /one context window/)
  } finally {
    await runtime.dispose()
  }
})

/**
 * A short reply arrives once.
 *
 * The CLI re-sends a message's complete text as one more `assistant` event —
 * mid-turn before a tool call (with a `timestamp_ms`) and again at the very end
 * (without one). Equalling everything accumulated since the last boundary is
 * what identifies that repeat, and it is the whole of what identifies it.
 *
 * This used to additionally require sixteen characters, on the theory that a
 * short repeat was more likely a stutter than a boundary. The theory cost
 * correctness on every short answer: "pong" reached the transcript, the room's
 * channel and the audit as "pongpong". Confirmed against the real binary before
 * this was changed — `pong` doubled, `acknowledged and standing by` did not.
 */
test('a reply shorter than the old length floor is not doubled', async () => {
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    assert.ok(session)
    await session.send([{ type: 'text', text: 'be terse' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const messages = turn.items.filter(
      (item): item is Extract<AgentItem, { type: 'assistantMessage' }> => item.type === 'assistantMessage',
    )
    assert.equal(messages.length, 1, `one message, not one per repeat: ${JSON.stringify(messages)}`)
    assert.equal(messages[0]?.text, 'pong')
  } finally {
    await runtime.dispose()
  }
})

test('a tool call completed with a null or non-object result does not crash the bridge (#406)', async () => {
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'tool-null-result' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    const edit = turn.items.find(
      (item): item is Extract<AgentItem, { type: 'fileChange' }> => item.type === 'fileChange',
    )
    assert.ok(edit, 'the failed edit was recorded as a file change in turn items')
    assert.equal(edit.status, 'failed')
    assert.deepEqual(edit.changes, [{ path: '/tmp/test.txt', kind: { type: 'update' }, diff: '' }])
  } finally {
    await runtime.dispose()
  }
})

test('updating config option when model catalog omits auto does not fail (#407)', async () => {
  const extraModelsFile = join(tempDir('cursor-models-'), 'extra-models.txt')
  // When models command produces no 'auto', only named models
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: tempDir('cursor-acp-idx-'),
      CURSOR_CONFIG_DIR: tempDir('cursor-acp-home-'),
      FAKE_CURSOR_NO_AUTO_MODEL: 'true',
    },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    // In a new session, session.familyId is 'auto'. Setting sandbox calls #applyDimensions.
    await session.setOption('sandbox', 'enabled')
    const sandbox = session.options().find((opt) => opt.id === 'sandbox')
    assert.equal(sandbox?.currentValue, 'enabled')
  } finally {
    await runtime.dispose()
  }
})


/*
 * Forty members handed a page each spawned forty CLIs inside two seconds,
 * and seventeen died on the spot: each boots by fetching the model
 * catalogue, the burst had some of those fetches fail, and the CLI checked
 * `--model` against an empty list and refused — before any stream-json. The
 * bridge now lets a few boot at a time and starts a turn again when its
 * process dies before its first word for a reason that reads as the
 * network's. The fake plays both: `flaky-start` dies twice that way and then
 * boots; `hold-start` says nothing until a file appears.
 */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const spawnsIn = (log: string): string[] =>
  existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []

test('a CLI that dies before its first word is started again, and the turn completes', async () => {
  const counter = join(tempDir('cursor-acp-flaky-'), 'count')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME, FAKE_CURSOR_FLAKY_COUNTER: counter, CURSOR_ACP_START_RETRY_MS: '100' },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'flaky-start: say hello' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'completed', turn.error?.message ?? 'expected a completed turn')
    assert.equal(readFileSync(counter, 'utf8'), '3', 'two deaths, then the boot that answered')
  } finally {
    await runtime.dispose()
  }
})

test('a refusal that names the models the account offers is the account\'s answer, and is not retried', async () => {
  const log = join(tempDir('cursor-acp-named-'), 'spawns')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME, FAKE_CURSOR_SPAWN_LOG: log },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'named-refusal' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'failed')
    assert.match(turn.error?.message ?? '', /Available models: auto, brain-9-high/)
    assert.equal(spawnsIn(log).length, 1, 'a named refusal is final')
  } finally {
    await runtime.dispose()
  }
})

test('only a few cursor-agents boot at once; the rest wait for a seat', async () => {
  const dir = tempDir('cursor-acp-gate-')
  const hold = join(dir, 'go')
  const log = join(dir, 'spawns')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
      CURSOR_ACP_START_LIMIT: '1',
      FAKE_CURSOR_HOLD_FILE: hold,
      FAKE_CURSOR_SPAWN_LOG: log,
    },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const first = await runtime.createSession({ cwd: WORKDIR })
    const second = await runtime.createSession({ cwd: WORKDIR })
    await first.send([{ type: 'text', text: 'hold-start one' }])
    await second.send([{ type: 'text', text: 'hold-start two' }])
    // Waited for rather than slept on: on a loaded machine the first spawn
    // can take longer than any fixed pause, and a count read too early is 0
    // (#972). Once it is logged, a further moment with no second spawn is
    // what "waiting" means — long enough that a wrong one, slowed by load,
    // would be seen.
    const spawnedBy = Date.now() + 15_000
    while (spawnsIn(log).length < 1 && Date.now() < spawnedBy) await pause(25)
    await pause(1000)
    assert.equal(spawnsIn(log).length, 1, 'the second waits while the first is still booting')
    writeFileSync(hold, 'go')
    // Distinct sessions, not evaluations: the predicate runs once per poll
    // over the same tape, so a counter would fire on one turn read twice.
    // Two turns, one spawned only after the other speaks: 15 s rather than
    // the tape's 5 s default, which measured the machine's load.
    const ended = new Set<string>()
    await tape.until((event) => event.type === 'turn/completed' && ended.add(String(event.sessionId)).size === 2, 15_000)
    assert.equal(spawnsIn(log).length, 2, 'the seat was handed on once the first spoke')
  } finally {
    await runtime.dispose()
  }
})

test('a queued turn does not teach Max mode about a model selected afterward', async () => {
  const state = tempDir('cursor-acp-model-gate-')
  const hold = join(state, 'go')
  const patch = join(state, 'result.json')
  writeFileSync(patch, JSON.stringify({
    selectedModel: { modelId: 'brain-9', parameters: [{ id: 'context', value: '200k' }] },
  }))
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: state,
      CURSOR_CONFIG_DIR: tempDir('cursor-acp-model-home-'),
      CURSOR_ACP_START_LIMIT: '1',
      FAKE_CURSOR_HOLD_FILE: hold,
      FAKE_CURSOR_CONFIG_RESULT: patch,
    },
  })
  await runtime.start()
  try {
    const first = await runtime.createSession({ cwd: WORKDIR })
    const second = await runtime.createSession({ cwd: WORKDIR })
    await second.setOption('model', 'brain-9')
    const tape = record(runtime)
    await first.send([{ type: 'text', text: 'hold-start' }])
    await second.send([{ type: 'text', text: 'pong' }])
    await second.setOption('model', 'fast-1')
    assert.match(second.options().find(option => option.id === 'max-mode')?.disabled ?? '', /Send one message/)
    writeFileSync(hold, 'go')
    await tape.until(event => event.type === 'turn/completed' && event.sessionId === second.id, 15_000)
    assert.equal(second.settings().model, 'fast-1')
    assert.match(second.options().find(option => option.id === 'max-mode')?.disabled ?? '', /Send one message/)
  } finally {
    await runtime.dispose()
  }
})

/*
 * A Stop is honoured wherever the turn is — waiting for a start seat, or
 * pausing before another attempt — not only once a process exists. Both
 * intervals used to lose it: cancel returned early with no child to kill,
 * and the process started afterwards ran the prompt the user had ended.
 */
test('a Stop while a turn waits for a start seat ends it, and nothing is spawned for it', async () => {
  const dir = tempDir('cursor-acp-stop-gate-')
  const hold = join(dir, 'go')
  const log = join(dir, 'spawns')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
      CURSOR_ACP_START_LIMIT: '1',
      FAKE_CURSOR_HOLD_FILE: hold,
      FAKE_CURSOR_SPAWN_LOG: log,
    },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const first = await runtime.createSession({ cwd: WORKDIR })
    const second = await runtime.createSession({ cwd: WORKDIR })
    await first.send([{ type: 'text', text: 'hold-start one' }])
    await second.send([{ type: 'text', text: 'never mind' }])
    // Waited for rather than slept on: under a loaded machine the first
    // spawn can take longer than any fixed pause (#972). Once it is logged,
    // a further moment with no second spawn is what "waiting" means.
    const spawnedBy = Date.now() + 15_000
    while (spawnsIn(log).length < 1 && Date.now() < spawnedBy) await pause(25)
    // Long enough that a wrong second spawn, slowed by load, would be seen.
    await pause(1000)
    assert.equal(spawnsIn(log).length, 1, 'the second is waiting behind the first')
    await second.interrupt()
    // "At once" means before the only seat comes free. The first turn holds it
    // until the hold file below is written — after this completion — or until
    // the fake's own 20 s cap, counted from its spawn. So the bound here only
    // has to sit well below that cap: at 10 s, starting over a second after
    // the spawn, a Stop that waited for the seat still fails here even with
    // several seconds of interrupt latency, while a correct one has 10 s of
    // room on a loaded machine. A tight wall-clock bound only measured the
    // machine's load (#972).
    const stopped = completedTurn(
      await tape.until((event) => event.type === 'turn/completed' && String(event.sessionId) === String(second.id), 10_000),
    )
    assert.equal(stopped.status, 'interrupted')
    // The first finishes and hands its seat on — to nobody, because the
    // second turn is over. Nothing is spawned for it.
    writeFileSync(hold, 'go')
    await tape.until((event) => event.type === 'turn/completed' && String(event.sessionId) === String(first.id), 15_000)
    // As before the Stop: long enough to see a wrong spawn slowed by load.
    await pause(1000)
    assert.equal(spawnsIn(log).length, 1, 'no process was started for the stopped turn')
  } finally {
    await runtime.dispose()
  }
})

test('a Stop during the pause before another attempt ends the turn without another start', async () => {
  const dir = tempDir('cursor-acp-stop-pause-')
  const counter = join(dir, 'count')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: {
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
      FAKE_CURSOR_FLAKY_COUNTER: counter,
      CURSOR_ACP_START_RETRY_MS: '8000',
    },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'flaky-start, then stopped' }])
    // The first process dies at once; the bridge is now pausing eight seconds.
    for (let i = 0; i < 50 && !existsSync(counter); i += 1) await pause(100)
    await pause(300)
    assert.equal(readFileSync(counter, 'utf8'), '1', 'one death so far')
    const stoppedAt = Date.now()
    await session.interrupt()
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'interrupted')
    assert.ok(Date.now() - stoppedAt < 3000, 'the pause was cut short')
    await pause(500)
    assert.equal(readFileSync(counter, 'utf8'), '1', 'no second attempt was started')
  } finally {
    await runtime.dispose()
  }
})

test('a scratch config that will not go into place is removed, and the turn still runs', async () => {
  // The private config directory's target is a *directory*, so the rename
  // of the scratch file into it fails; the bridge must not leave the scratch
  // beside it, and the turn goes on with the user's own settings.
  const state = tempDir('cursor-acp-scratch-')
  mkdirSync(join(state, 'cli-config', 'cli-config.json'), { recursive: true })
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, CURSOR_CONFIG_DIR: CURSOR_HOME },
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.send([{ type: 'text', text: 'say hello' }])
    const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.equal(turn.status, 'completed')
    const left = readdirSync(join(state, 'cli-config')).filter((name) => name.endsWith('.tmp'))
    assert.deepEqual(left, [], 'no scratch file survives a failed rename')
  } finally {
    await runtime.dispose()
  }
})

/**
 * The client's standing instruction rides ahead of the first prompt of an
 * opened session, and only there — but "first" means the first the agent
 * read. A spawn that died before its first word and was not retried never
 * showed it; the next prompt carries it again. A second turn after a turn
 * that ran does not.
 */
test('the briefing goes ahead of the first prompt the agent reads, and not again after that', async () => {
  const log = join(tempDir('cursor-acp-briefing-'), 'spawns')
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME, FAKE_CURSOR_SPAWN_LOG: log },
    instructions: () => 'Use the pr_create tool rather than gh.',
  })
  await runtime.start()
  const tape = record(runtime)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    // A refusal the bridge does not retry: the agent died before reading anything.
    await session.send([{ type: 'text', text: 'named-refusal first' }])
    const refused = completedTurn(await tape.until((event) => event.type === 'turn/completed'))
    assert.notEqual(refused.status, 'completed', 'the first spawn died, as the fixture makes it')
    // One entry per spawn: the prompt has newlines of its own, so the log is
    // split where a timestamp starts a new line, not on every newline.
    const entries = (): string[] =>
      existsSync(log) ? readFileSync(log, 'utf8').trim().split(/\n(?=\d{13} )/).map((entry) => entry.replace(/^\d{13} /, '')) : []
    const before = entries().length

    await session.send([{ type: 'text', text: 'hello for real' }])
    await tape.until((event) => event.type === 'turn/completed' && event.turn.status === 'completed')
    const prompts = entries().slice(before)
    assert.equal(prompts.length, 1)
    assert.match(prompts[0] ?? '', /^Use the pr_create tool rather than gh\.\n\nhello for real/, 'the briefing is still ahead of the first prompt the agent reads')

    await session.send([{ type: 'text', text: 'and again' }])
    await tape.until((event) => event.type === 'turn/completed' && entries().length > before + 1)
    const again = entries().at(-1) ?? ''
    assert.doesNotMatch(again, /pr_create/, 'once read, the briefing is not repeated')
    assert.match(again, /^and again/)
  } finally {
    await runtime.dispose()
  }
})

test('deleteSession removes temporary artifacts left by tool plugins and image spills', async () => {
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
    toolServer: {
      name: 'harnessdesk',
      command: process.execPath,
      args: ['-e', ''],
      env: { HD_TOOLS_SOCKET: '/tmp/nowhere.sock' },
    },
  })
  await runtime.start()
  assert.equal(runtime.info.capabilities.deleteHistory, 'trash')
  assert.equal(runtime.info.capabilities.readableHistory, false)
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const scratchDir = join(SCRATCH_TMP, 'harnessdesk-cursor-acp', String(session.id))
    assert.equal(existsSync(scratchDir), true, 'session scratch directory exists before delete')

    await runtime.deleteSession(session.id)
    assert.equal(existsSync(scratchDir), false, 'session scratch directory is removed after delete')
  } finally {
    await runtime.dispose()
  }
})

test('deleteSession rejects traversal session IDs and does not remove outside directories', async () => {
  const runtime = isolatedRuntime({
    id: 'cursor',
    name: 'Cursor Agent',
    command: process.execPath,
    args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: STATE, CURSOR_CONFIG_DIR: CURSOR_HOME },
  })
  await runtime.start()
  try {
    const sentinelDir = join(SCRATCH_TMP, 'outside-sentinel')
    mkdirSync(sentinelDir, { recursive: true })
    writeFileSync(join(sentinelDir, 'keepme.txt'), 'do-not-delete')

    await assert.rejects(
      async () => {
        await runtime.deleteSession('../outside-sentinel' as unknown as import('@harnessdesk/protocol').SessionId)
      },
      /Invalid session id/i,
      'deleteSession must reject invalid session id with directory traversal',
    )

    assert.equal(existsSync(join(sentinelDir, 'keepme.txt')), true, 'sentinel file must remain untouched')
    rmSync(sentinelDir, { recursive: true, force: true })
  } finally {
    await runtime.dispose()
  }
})

test('session/load validates sessionId and refuses path traversal (#413)', async () => {
  const child = spawn(process.execPath, [BRIDGE], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: CURSOR_HOME,
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: STATE,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
    },
  })
  const answers = new Map<number, (message: Record<string, unknown>) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line) as Record<string, unknown>
    if (typeof message['id'] === 'number') answers.get(message['id'])?.(message)
  })
  const ask = (id: number, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      answers.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const sentinelDir = join(tmpdir(), 'outside-load-sentinel-413')
  try {
    await ask(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
    const traversal = await ask(2, 'session/load', {
      sessionId: '../outside-load-sentinel-413',
      cwd: WORKDIR,
      mcpServers: [{ name: 'test', command: 'node', args: [], env: {} }],
    })
    const error = traversal['error'] as { code?: unknown; message?: unknown } | undefined
    assert.ok(error, 'the load is refused')
    assert.equal(error.code, -32602)
    assert.match(String(error.message), /Invalid session id/i)
    assert.equal(existsSync(sentinelDir), false, 'path traversal must not create outside directory')

    const empty = await ask(3, 'session/load', { sessionId: '' })
    const emptyError = empty['error'] as { code?: unknown; message?: unknown } | undefined
    assert.ok(emptyError, 'empty sessionId is refused')
    assert.equal(emptyError.code, -32602)
    assert.match(String(emptyError.message), /session id is required/i)
  } finally {
    child.stdin.end()
    child.kill('SIGTERM')
    rmSync(sentinelDir, { recursive: true, force: true })
  }
})

test('writeToolPlugin refuses invalid sessionId with directory traversal (#413)', () => {
  assert.throws(
    () => writeToolPlugin('../outside', []),
    /Invalid session id: \.\.\/outside/,
  )
})

test('writeToolPlugin keeps the tool file private to this user, even over an older readable copy', { skip: process.platform === 'win32' }, () => {
  const root = tempDir('hd-cursor-plugin-mode-')
  try {
    const old = join(root, 'chat-1', 'plugin')
    mkdirSync(old, { recursive: true, mode: 0o755 })
    writeFileSync(join(old, '.mcp.json'), '{}', { mode: 0o644 })
    const dir = writeToolPlugin('chat-1', [{ name: 'harnessdesk', command: 'node', args: [], env: { HD_TOOLS_CALLER: 'caller-token' } }], root)
    const mode = (path: string) => statSync(path).mode & 0o777
    assert.equal(mode(join(dir, '.mcp.json')), 0o600)
    assert.equal(mode(join(root, 'chat-1')), 0o700)
    assert.equal(mode(root), 0o700)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('session close releases its bridge state, keeps a sibling, and reloads the same chat', async (t) => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const first = await runtime.createSession({ cwd: WORKDIR })
  const sibling = await runtime.createSession({ cwd: WORKDIR })
  const connection = runtime.connection
  // Test the bridge's protocol itself: fallback process retirement cannot make this pass.
  await connection.request('session/close', { sessionId: first.id })
  await assert.rejects(connection.request('session/set_mode', { sessionId: first.id, modeId: 'plan' }), /unknown session/i)
  await connection.request('session/set_mode', { sessionId: sibling.id, modeId: 'plan' })
  await connection.request('session/load', { sessionId: first.id, cwd: WORKDIR, mcpServers: [] })
  await connection.request('session/set_mode', { sessionId: first.id, modeId: 'plan' })
})

test('closing a running session cancels only its turn and keeps the shared bridge', async (t) => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const first = await runtime.createSession({ cwd: WORKDIR })
  const sibling = await runtime.createSession({ cwd: WORKDIR })
  assert.equal(runtime.connectionFor(first.id), runtime.connection)
  const tape = record(runtime)
  const turn = await first.send([{ type: 'text', text: 'slow' }])
  await first.close()
  const completed = await tape.until(event => event.type === 'turn/completed' && event.turn.id === turn)
  assert.equal(completed.type, 'turn/completed')
  assert.equal(runtime.health().state, 'ready')
  assert.equal(await runtime.resumeSession(sibling.id), sibling)
})

test('the session reports CLI-enabled Max mode without widening the next turn (#1311)', async () => {
  const state = tempDir('cursor-max-state-')
  const patch = join(tempDir('cursor-max-result-'), 'result.json')
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, FAKE_CURSOR_CONFIG_RESULT: patch, FAKE_CURSOR_SYSTEM_MODEL: 'Brain 9 200K' },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    const run = async (config: Record<string, unknown>, prompt = 'pong') => {
      writeFileSync(patch, JSON.stringify(config))
      const tape = record(runtime)
      await session.send([{ type: 'text', text: prompt }])
      if (prompt === 'slow') {
        await tape.until((event) => event.type === 'item/delta')
        await session.interrupt()
      }
      await tape.until((event) => event.type === 'turn/completed')
      return session.options().find((option) => option.id === 'max-mode')
    }
    assert.equal(session.options().find((option) => option.id === 'max-mode')?.currentValue, false)
    const auto = await run({ maxMode: true, maxModeAutoEnabled: true,
      selectedModel: { modelId: 'brain-9', parameters: [{ id: 'context', value: '200k' }] } })
    assert.equal(auto?.currentValue, true, 'a 200k turn can still run in Max mode')
    assert.equal(auto?.modelStatus, 'Auto Max')
    const off = await run({ maxMode: false, maxModeAutoEnabled: false })
    const written = JSON.parse(readFileSync(join(state, 'cli-config', String(session.id), 'cli-config.json'), 'utf8'))
    assert.equal(written.selectedModel, undefined, 'reporting auto-enablement must not request 1M next time')
    assert.equal(off?.currentValue, false)
    assert.equal(off?.modelStatus, undefined)
    await run({ maxMode: true, maxModeAutoEnabled: true })
    await session.setOption('model', 'fast-1')
    assert.equal(session.options().find((option) => option.id === 'max-mode')?.modelStatus, undefined)
    await session.setOption('model', 'brain-9')

    await session.setOption('max-mode', true)
    const manual = await run({ maxMode: true, maxModeAutoEnabled: false,
      selectedModel: { modelId: 'brain-9', parameters: [{ id: 'context', value: '200k' }] } })
    assert.equal(manual?.currentValue, true, 'the saved flag outranks the window heuristic')
    assert.equal(manual?.modelStatus, undefined)
    for (const prompt of ['explode', 'slow']) {
      const stopped = await run({ maxMode: true, maxModeAutoEnabled: true }, prompt)
      assert.equal(stopped?.currentValue, true, 'failed and cancelled turns still report the saved flag')
      assert.equal(stopped?.modelStatus, 'Auto Max')
    }
    const invalid = await run({ maxMode: 'unknown', maxModeAutoEnabled: true })
    assert.equal(invalid?.modelStatus, undefined, 'malformed flags confer no provenance')
    await session.setOption('model', 'fast-1')
    assert.equal(session.options().find((option) => option.id === 'max-mode')?.modelStatus, undefined)
  } finally {
    await runtime.dispose()
  }
})

test('a Max-mode choice during a turn survives its saved report (#1311)', async () => {
  const state = tempDir('cursor-max-choice-')
  const patch = join(state, 'result.json')
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, FAKE_CURSOR_CONFIG_RESULT: patch },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    // Learn the parameterised form so the next requested Max can be written.
    writeFileSync(patch, JSON.stringify({ selectedModel: { modelId: 'brain-9', parameters: [{ id: 'context', value: '200k' }] } }))
    const warm = record(runtime)
    await session.send([{ type: 'text', text: 'pong' }])
    await warm.until((event) => event.type === 'turn/completed')
    for (const wanted of [true, false]) {
      await session.setOption('max-mode', !wanted)
      writeFileSync(patch, JSON.stringify({ maxMode: !wanted, maxModeAutoEnabled: true }))
      const tape = record(runtime)
      await session.send([{ type: 'text', text: 'slow' }])
      await tape.until((event) => event.type === 'item/delta')
      await session.setOption('max-mode', wanted)
      await session.interrupt()
      await tape.until((event) => event.type === 'turn/completed')
      const option = session.options().find((entry) => entry.id === 'max-mode')
      assert.equal(option?.currentValue, wanted, 'the mid-turn choice outranks the older report')
      assert.equal(option?.modelStatus, undefined)
      writeFileSync(patch, '{}')
      const next = record(runtime)
      await session.send([{ type: 'text', text: 'pong' }])
      await next.until((event) => event.type === 'turn/completed')
      const written = JSON.parse(readFileSync(join(state, 'cli-config', String(session.id), 'cli-config.json'), 'utf8'))
      assert.equal(written.maxMode, wanted, 'the next turn agrees with the switch')
    }
  } finally {
    await runtime.dispose()
  }
})

test('completion and Stop are bounded when a child keeps CLI pipes open (#1311)', async () => {
  const state = tempDir('cursor-pipe-holder-')
  const gate = join(state, 'release')
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, FAKE_CURSOR_PIPE_GATE: gate },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    for (const prompt of ['pong', 'slow']) {
      const tape = record(runtime)
      await session.send([{ type: 'text', text: prompt }])
      if (prompt === 'slow') {
        await tape.until((event) => event.type === 'item/delta')
        await session.interrupt()
      }
      // Well inside the holder's own 20-second exit, so a pass still means
      // completion did not wait for it to release its pipes.
      const turn = completedTurn(await tape.until((event) => event.type === 'turn/completed', 10_000))
      assert.equal(turn.status, prompt === 'slow' ? 'interrupted' : 'completed')
      assert.equal(existsSync(gate), false, 'completion did not need the holder to release its pipes')
    }
  } finally {
    writeFileSync(gate, 'release')
    await runtime.dispose()
  }
})

test('turn completion reports options without refreshing an expired catalogue (#1311)', async () => {
  const state = tempDir('cursor-models-completion-')
  const gate = join(state, 'hold-models')
  const log = join(state, 'models.log')
  const patch = join(state, 'result.json')
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, CURSOR_ACP_MODELS_TTL_MS: '0',
      FAKE_CURSOR_MODELS_GATE: gate, FAKE_CURSOR_MODELS_LOG: log, FAKE_CURSOR_CONFIG_RESULT: patch },
  })
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('model', 'brain-9')
    const before = readFileSync(log, 'utf8')
    writeFileSync(gate, 'hold')
    writeFileSync(patch, JSON.stringify({ maxMode: true, maxModeAutoEnabled: true }))
    const tape = record(runtime)
    await session.send([{ type: 'text', text: 'pong' }])
    // The gate holds the catalogue process for good, so any deadline proves
    // completion did not wait for it; this one only has to outlast CI load.
    const completed = await tape.until((event) => event.type === 'turn/completed', 10_000)
    assert.equal(completedTurn(completed).status, 'completed')
    assert.equal(readFileSync(log, 'utf8'), before, 'settling a turn never spawns a catalogue process')
    const corrected = tape.events.findIndex((event) => event.type === 'session/options' &&
      event.options.some((option) => option.modelStatus === 'Auto Max'))
    assert.ok(corrected >= 0 && corrected < tape.events.indexOf(completed), 'cached options arrive before completion')
    rmSync(gate)
    await session.setOption('effort', 'low')
    assert.notEqual(readFileSync(log, 'utf8'), before, 'the next catalogue request still refreshes it')
  } finally {
    rmSync(gate, { force: true })
    await runtime.dispose()
  }
})

/**
 * A project's other repositories reach a conversation as `additionalDirectories` on the request that opens it, and the
 * CLI takes each as `--add-dir <path>`, among its flags and before the `--` after which only the prompt comes. ACP says
 * what the list of a load is: "When omitted or empty, no additional roots are activated. When non-empty, this is the
 * complete resulting additional-root list for the loaded session." So the folders of a conversation are the ones its
 * latest open named and no others, and the bridge keeps nothing of an earlier open: a load that names none leaves the
 * conversation with none. The fake CLI records the argument list of every process it is started as, so what these read
 * is what a turn was really given, not what its reply says it was.
 */

/** Every argument list the fake CLI was started with to run a turn, oldest first. */
const turnArguments = (log: string): string[][] =>
  (existsSync(log) ? readFileSync(log, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[])
    .filter((args) => args.includes('--print'))

/** The folders a turn was given: each `--add-dir` among its flags, before the `--` where the prompt begins. */
const foldersOf = (args: readonly string[]): string[] => {
  const end = args.indexOf('--')
  const flags = end === -1 ? args : args.slice(0, end)
  return flags.flatMap((arg, index) => (arg === '--add-dir' ? [flags[index + 1] as string] : []))
}

/** The bridge's own record of a chat, as it stands on disk; nothing where it has none. It names no folders: ACP gives the list at each open. */
const indexRow = (state: string, chatId: string): { sessionId: string; additionalDirectories?: unknown } | undefined => {
  const file = join(state, 'sessions.json')
  if (!existsSync(file)) return undefined
  const rows = (JSON.parse(readFileSync(file, 'utf8')) as { sessions: { sessionId: string; additionalDirectories?: unknown }[] }).sessions
  return rows.find((row) => row.sessionId === chatId)
}

/**
 * A bridge of its own, behind the real adapter, with the fake CLI's record of what it was started with. Given what an
 * earlier rig left, it is the host started again over the same state: an adapter and a bridge that have never heard of
 * the conversations the ones before them held.
 */
const foldersRig = async (t: TestContext, before?: { readonly state: string; readonly cwd: string; readonly log: string }) => {
  const state = before?.state ?? tempDir('cursor-dirs-state-')
  const cwd = before?.cwd ?? tempDir('cursor-dirs-cwd-')
  const log = before?.log ?? join(state, 'cli-args.jsonl')
  const runtime = isolatedRuntime({
    id: 'cursor', name: 'Cursor Agent', command: process.execPath, args: [BRIDGE],
    env: { CURSOR_ACP_COMMAND: FAKE, CURSOR_ACP_STATE_DIR: state, FAKE_CURSOR_ARGS_LOG: log },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  /** One turn, waited for, and the folders the CLI was given for it. */
  const turn = async (session: AgentSession, text = 'pong'): Promise<string[]> => {
    const tape = record(runtime)
    await session.send([{ type: 'text', text }])
    await tape.until((event) => event.type === 'turn/completed')
    return foldersOf(turnArguments(log).at(-1) as string[])
  }
  return { runtime, state, cwd, log, turn }
}

/**
 * The bridge spoken to by hand. The adapter drops the working folder and repeats from what it sends; a client that
 * does not is what the bridge has to be safe against, and a load that names nothing may be, on the wire, no field at all.
 */
const bridgePeer = async (t: TestContext, state: string, log: string) => {
  const child = spawn(process.execPath, [BRIDGE], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HOME: CURSOR_HOME,
      CURSOR_CONFIG_DIR: CURSOR_HOME,
      CURSOR_ACP_COMMAND: FAKE,
      CURSOR_ACP_STATE_DIR: state,
      FAKE_CURSOR_ARGS_LOG: log,
    },
  })
  t.after(() => {
    child.stdin.end()
    child.kill('SIGTERM')
  })
  child.stderr.resume()
  const answers = new Map<number, (message: Record<string, unknown>) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return
    const message = JSON.parse(line) as Record<string, unknown>
    if (typeof message['id'] === 'number') answers.get(message['id'])?.(message)
  })
  let next = 0
  const ask = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = (next += 1)
      answers.set(id, (message) =>
        message['error'] ? reject(new Error(JSON.stringify(message['error']))) : resolve(message['result'] as Record<string, unknown>),
      )
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  await ask('initialize', { protocolVersion: 1, clientCapabilities: {} })
  /** One turn on a chat, waited for, and the folders the CLI was given for it. */
  const turn = async (sessionId: string, text = 'pong'): Promise<string[]> => {
    await ask('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
    return foldersOf(turnArguments(log).at(-1) as string[])
  }
  const open = async (method: 'session/new' | 'session/load', params: Record<string, unknown>): Promise<string> =>
    String((await ask(method, { mcpServers: [], ...params }))['sessionId'])
  return { ask, turn, open }
}

test('extra roots become --add-dir on every turn, and a reopen carries them again by naming them', async (t) => {
  const { runtime, cwd, log, turn } = await foldersRig(t)
  assert.equal(runtime.info.capabilities.workspaceRoots, true, 'the bridge says it takes extra folders')
  const session = await runtime.createSession({ cwd, workspaceRoots: [cwd, '/repos/api', '/repos/web'] })
  assert.deepEqual(await turn(session, 'hello'), ['/repos/api', '/repos/web'])
  assert.deepEqual(await turn(session, 'again'), ['/repos/api', '/repos/web'], 'every turn, not the first only')
  // The folders are flags: they come before the `--` after which nothing but the prompt does.
  const last = turnArguments(log).at(-1) as string[]
  assert.ok(last.lastIndexOf('--add-dir') + 1 < last.indexOf('--'), 'before the terminator')
  assert.deepEqual(last.slice(last.indexOf('--') + 1), ['again'], 'only the prompt after it')

  // Opened again by a caller that names them, a conversation has them: they are what the reopen says, and nothing more.
  await session.close()
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [cwd, '/repos/api', '/repos/web'] })
  assert.notEqual(reopened, session, 'the closed handle was let go and a new one opened')
  assert.deepEqual(await turn(reopened, 'after the reload'), ['/repos/api', '/repos/web'])
})

// ACP says that a load which names none activates none, and the bridge keeps nothing of an earlier open to bring them
// back. It is the host that says what a conversation holds, at every open: the desk opens one by reading it and then
// resuming it, and each of the two names the complete list, which is `[]` where it holds none.
test('a conversation opened by a load that names no folders is given none, whatever it was opened with before, however it is opened', async (t) => {
  const first = await foldersRig(t)
  const folders = [first.cwd, '/repos/api', '/repos/web']
  const read = await first.runtime.createSession({ cwd: first.cwd, workspaceRoots: folders })
  const direct = await first.runtime.createSession({ cwd: first.cwd, workspaceRoots: folders })
  for (const session of [read, direct]) assert.deepEqual(await first.turn(session), ['/repos/api', '/repos/web'])
  await first.runtime.dispose()
  assert.equal(indexRow(first.state, String(direct.id))?.additionalDirectories, undefined, 'the bridge kept none of them')

  const { runtime, turn } = await foldersRig(t, first)
  await runtime.readSession(read.id)
  const reopened = await runtime.resumeSession(read.id)
  assert.deepEqual(await turn(reopened, 'after the restart'), [], 'read and then resumed')
  const alone = await runtime.resumeSession(direct.id)
  assert.deepEqual(await turn(alone, 'after the restart'), [], 'resumed alone')
  // An empty list is the same: it names none.
  await alone.close()
  const empty = await runtime.resumeSession(direct.id, { workspaceRoots: [first.cwd] })
  assert.deepEqual(await turn(empty, 'with the working folder alone'), [])
})

// The load behind a read is a load like any other: what it names is what the conversation holds, so a window that reads a
// conversation and resumes it with the same list is one load, and a resume that names others loads it again with those.
test('a conversation read and then resumed is given the folders of the open that was named last, and the CLI is started with exactly those', async (t) => {
  const first = await foldersRig(t)
  const folders = [first.cwd, '/repos/api', '/repos/web']
  const session = await first.runtime.createSession({ cwd: first.cwd, workspaceRoots: folders })
  assert.deepEqual(await first.turn(session), ['/repos/api', '/repos/web'])
  await first.runtime.dispose()

  const { runtime, turn } = await foldersRig(t, first)
  await runtime.readSession(session.id, { workspaceRoots: [first.cwd, '/repos/web'] })
  const reopened = await runtime.resumeSession(session.id, { workspaceRoots: [first.cwd, '/repos/web'] })
  assert.deepEqual(await turn(reopened, 'read and then resumed'), ['/repos/web'])
  // One that names others replaces it, and an open that names none takes it all back.
  await reopened.close()
  const named = await runtime.resumeSession(session.id, { workspaceRoots: [first.cwd, '/repos/docs', '/repos/api'] })
  assert.deepEqual(await turn(named, 'others'), ['/repos/docs', '/repos/api'])
  await named.close()
  const none = await runtime.resumeSession(session.id, { workspaceRoots: [] })
  assert.deepEqual(await turn(none, 'none'), [])
})

test('a conversation given no extra roots runs with none, and a folder is one argument whatever its name holds', async (t) => {
  const { runtime, cwd, log, turn } = await foldersRig(t)
  const plain = await runtime.createSession({ cwd })
  assert.deepEqual(await turn(plain), [])
  assert.equal((turnArguments(log).at(-1) as string[]).includes('--add-dir'), false)
  // Nothing goes through a shell: a name with spaces, quotes or substitutions arrives whole, as the value of its flag.
  const odd = ['/repos/my repo', '/repos/a;b $(id) `x` "q"', "/repos/it's", '/repos/-flag']
  const session = await runtime.createSession({ cwd, workspaceRoots: [cwd, ...odd] })
  assert.deepEqual(await turn(session), odd)
})

test('a reopen that names fewer folders replaces what the conversation held, and one that names only the working folder takes it all back', async (t) => {
  const { runtime, cwd, state, turn } = await foldersRig(t)
  const session = await runtime.createSession({ cwd, workspaceRoots: [cwd, '/repos/api', '/repos/web'] })
  await turn(session)
  await session.close()
  const fewer = await runtime.resumeSession(session.id, { workspaceRoots: [cwd, '/repos/web'] })
  assert.deepEqual(await turn(fewer), ['/repos/web'])
  await fewer.close()
  // The host takes back what it gave by naming the working folder alone, which names no folder beyond it.
  const none = await runtime.resumeSession(session.id, { workspaceRoots: [cwd] })
  assert.deepEqual(await turn(none), [])
  assert.equal(indexRow(state, String(session.id))?.additionalDirectories, undefined, 'and does not remember them')
  await none.close()
  // And an open that names nothing brings back nothing: it names no folder either.
  const later = await runtime.resumeSession(session.id)
  assert.deepEqual(await turn(later), [], 'what was taken back stays taken back')
})

test('a client that names folders badly gets only the absolute, distinct ones that are not the working folder', async (t) => {
  const state = tempDir('cursor-dirs-hostile-')
  const cwd = tempDir('cursor-dirs-hostile-cwd-')
  const { turn, open } = await bridgePeer(t, state, join(state, 'cli-args.jsonl'))
  const hostile = [
    '/repos/api', 'relative/dir', './here', '../up', '-rf', '', '/repos/nul\0byte', 7, null, true, { path: '/repos/object' }, ['/repos/nested'],
    '/repos/api', cwd, '/repos/web',
  ]
  const named = await open('session/new', { cwd, additionalDirectories: hostile })
  assert.deepEqual(await turn(named), ['/repos/api', '/repos/web'])
  // Something that is not a list is no list at all.
  for (const garbled of ['/repos/api', null, 7, { 0: '/repos/api' }]) {
    const chat = await open('session/new', { cwd, additionalDirectories: garbled })
    assert.deepEqual(await turn(chat), [], `${JSON.stringify(garbled)} names no folders`)
    // The same on a load, where a list that is not one activates none, as one that is left out does.
    await open('session/load', { sessionId: chat, cwd, additionalDirectories: garbled })
    assert.deepEqual(await turn(chat), [], `${JSON.stringify(garbled)} names no folders at a load either`)
  }
  // And a load is read by the same rule as the opening of a new chat is.
  const loaded = await open('session/new', { cwd })
  await open('session/load', { sessionId: loaded, cwd, additionalDirectories: hostile })
  assert.deepEqual(await turn(loaded), ['/repos/api', '/repos/web'])
})

test('a load names the complete list of the conversation: another list replaces it, an empty one or none takes it back, and nothing is brought back by a later load', async (t) => {
  const state = tempDir('cursor-dirs-load-')
  const cwd = tempDir('cursor-dirs-load-cwd-')
  const { ask, turn, open } = await bridgePeer(t, state, join(state, 'cli-args.jsonl'))
  const chat = await open('session/new', { cwd, additionalDirectories: ['/repos/api', '/repos/web'] })
  // A chat becomes a conversation on its first prompt, and not before: a draft is not listed for its folders.
  assert.equal(indexRow(state, chat), undefined)
  assert.deepEqual(await turn(chat), ['/repos/api', '/repos/web'])
  // The bridge writes down that the conversation exists, and what it was said to hold is not part of that.
  assert.equal(indexRow(state, chat)?.additionalDirectories, undefined)

  const reload = async (params: Record<string, unknown> = {}) => {
    await ask('session/close', { sessionId: chat })
    await open('session/load', { sessionId: chat, cwd, ...params })
  }
  // ACP: omitted, "no additional roots are activated". Naming none is naming no folders, as an empty list is.
  await reload()
  assert.deepEqual(await turn(chat), [], 'a load that names none leaves the conversation with none')
  // A list is the whole of what the conversation holds from then on.
  await reload({ additionalDirectories: ['/repos/web', '/repos/docs'] })
  assert.deepEqual(await turn(chat), ['/repos/web', '/repos/docs'])
  await reload({ additionalDirectories: ['/repos/api'] })
  assert.deepEqual(await turn(chat), ['/repos/api'], 'replaced, not added to')
  // An empty list is a list: it takes everything back, and nothing brings it back.
  await reload({ additionalDirectories: [] })
  assert.deepEqual(await turn(chat), [])
  await reload()
  assert.deepEqual(await turn(chat), [], 'not brought back by a load that names none')
  assert.equal(indexRow(state, chat)?.additionalDirectories, undefined, 'and none is written down at any point')
})

test('a load does not make a conversation of a chat that has not had its first prompt', async (t) => {
  const state = tempDir('cursor-dirs-draft-')
  const cwd = tempDir('cursor-dirs-draft-cwd-')
  const { ask, open } = await bridgePeer(t, state, join(state, 'cli-args.jsonl'))
  const draft = await open('session/new', { cwd })
  await ask('session/close', { sessionId: draft })
  await open('session/load', { sessionId: draft, cwd, additionalDirectories: ['/repos/api'] })
  assert.equal(indexRow(state, draft), undefined, 'a draft stays one until it is spoken in')
})

// An index from an older bridge held the folders a chat was opened with, so that a reopen which named none could go on with
// them. ACP gives it no such way and the bridge no longer reads them: a row, written by an older bridge or edited by hand,
// names no folder the CLI is given, and a load takes only what it is told.
test('folders an older index recorded for a chat are no folders a load is given', async (t) => {
  const state = tempDir('cursor-dirs-edited-')
  const cwd = tempDir('cursor-dirs-edited-cwd-')
  const row = (sessionId: string, additionalDirectories: unknown) =>
    ({ sessionId, cwd, preview: 'hello', updatedAt: new Date().toISOString(), additionalDirectories })
  writeFileSync(
    join(state, 'sessions.json'),
    JSON.stringify({ sessions: [row('fake-chat-recorded', ['/repos/api', '/repos/web']), row('fake-chat-edited-by-hand', ['/repos/api', 'relative/dir', '-rf', 7, null, cwd])] }),
  )
  const { open, turn } = await bridgePeer(t, state, join(state, 'cli-args.jsonl'))
  await open('session/load', { sessionId: 'fake-chat-recorded', cwd })
  assert.deepEqual(await turn('fake-chat-recorded'), [])
  await open('session/load', { sessionId: 'fake-chat-edited-by-hand', cwd })
  assert.deepEqual(await turn('fake-chat-edited-by-hand'), [])
  // A conversation is given what the load names, and the row says nothing to it.
  await open('session/load', { sessionId: 'fake-chat-recorded', cwd, additionalDirectories: ['/repos/web'] })
  assert.deepEqual(await turn('fake-chat-recorded'), ['/repos/web'])
})
