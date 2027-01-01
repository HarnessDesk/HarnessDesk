import assert from 'node:assert/strict'
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scratch } from './scratch.js'

import { ClaudeAcpAgent } from '@agentclientprotocol/claude-agent-acp'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import type { SessionNotification } from '@agentclientprotocol/sdk'
import { HarnessDeskClaudeAgent, MANUAL_MODE_NOTE, fastModeDescription, PERMISSION_MODE_LINES, PERMISSION_MODE_ORDER, captureToolCall, captureStillHolds, recordToolCalls, recordedToolCallFor, withReadGuardAdmission, readCeilingHook, type RecordedToolCall, type ToolCallStore } from '../src/bridge.js'

import { AcpRuntime, type AcpAgentConfig } from '@harnessdesk/adapter-acp'
import { describeAdapterConformance } from '@harnessdesk/adapter-testkit'
import { phonePermissionValues, wrapContext, type AgentEvent, type AgentItem, type AgentSession, type ConfigOption, type SelectOption } from '@harnessdesk/protocol'

import { acpSafeToolContent, withRawReadResult, classifyReplayed, commandsFor, firstPromptOf, nameOfStored, optionsIn, storedTitle, unwrap, withFlowBoardToolProvenance, withOptions, withRealTitles, withThinkingDisplay } from '../src/index.js'

/**
 * claude-acp through HarnessDesk's ACP adapter, against a fake Claude Code
 * that speaks the Agent SDK's wire protocol. What is under test is the one
 * thing this bridge adds to the Zed one: the effort control — declared from
 * the agent's model list, applied at spawn, re-applied by resume, remembered
 * across bridge restarts.
 */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))
const WORKDIR = scratch('claude-acp-')

const make = (extra: Record<string, string> = {}, toolServer?: AcpAgentConfig['toolServer'], logger?: AcpAgentConfig['logger'], config: Partial<AcpAgentConfig> = { replayShowsCutOff: true }, trusted = false): AcpRuntime =>
  new AcpRuntime({
    id: 'claude-code',
    name: 'Claude Code',
    ...config,
    command: process.execPath,
    args: [BRIDGE],
    ...(toolServer ? { toolServer, trustsBridgeProvenance: true } : trusted ? { trustsBridgeProvenance: true } : {}),
    ...(logger ? { logger } : {}),
    env: {
      HOME: scratch('claude-home-'),
      CLAUDE_CODE_EXECUTABLE: FAKE,
      CLAUDE_CONFIG_DIR: scratch('claude-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-acp-state-'),
      CLAUDECODE: '',
      // Unknown unless a test says otherwise: a shell inside the app names its own copy's version.
      CLAUDE_ACP_CLI_VERSION: '',
      ...extra,
    },
  })

describeAdapterConformance('claude-acp', {
  create: make,
  sessionOptions: { cwd: WORKDIR },
})

test('read ceiling capability is advertised only by the enforcing Claude bridge handshake', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.deepEqual(runtime.info.ceilings?.read, {
      settings: [],
      how: 'PreToolUse blocks every write-class tool, unknown MCP server, and shell command outside the read-only allowlist.',
    })
  } finally {
    await runtime.dispose()
  }
})

test('the bundled v1 router serves the status and options it advertises', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  const connection = runtime.connectionFor(session.id)
  const { state } = await connection.request<{ state: string }>('auth/status', {})
  assert.ok(['authenticated', 'unauthenticated', 'unknown'].includes(state), state)
  const { status } = await connection.request<{ status: string }>('session/status', { sessionId: session.id })
  assert.equal(status, 'open')
  const { configOptions } = await connection.request<{ configOptions: { id: string }[] }>('session/options', { cwd: WORKDIR, sessionId: session.id })
  assert.ok(configOptions.some(option => option.id === 'model'))
  assert.ok(configOptions.some(option => option.id === 'autocompact'))
})

test('held read permissions pass through the real bridge after its native guard', { timeout: 30_000 }, async () => {
  const runtime = make({}, undefined, undefined, undefined, true)
  const tape = record(runtime)
  let session: AgentSession
  let approvals = 0
  runtime.subscribe(event => {
    if (event.type === 'approval/requested') {
      approvals++
      assert.equal(event.approval.type, 'permission')
      if (event.approval.type === 'permission') {
        const option = event.approval.options.find(option => option.intent === 'approve')!
        void session.respondToApproval(event.approval.id, { type: 'option', optionId: option.id })
      }
    }
  })
  await runtime.start()
  try {
    session = await runtime.createSession({ cwd: WORKDIR, requestedCeiling: 'read' })
    for (const [tool, input] of [
      ['Read', { file_path: '/tmp/permission-read.txt' }],
      ['Bash', { command: 'git status --short' }],
      ['mcp__harnessdesk__claim_next', {}],
    ] as const) {
      assert.equal(await ask(runtime, session, `permission ${JSON.stringify({ tool, input })}`, tape), 'permission allowed.', tool)
    }
    assert.equal(approvals, 0, 'what the native guard admitted, in the compact form that omits the kind, is the seat grant and asks nobody')
    assert.equal(await ask(runtime, session, 'permission {"tool":"Write","input":{"file_path":"/tmp/denied.txt","content":"denied"}}', tape), 'native guard denied.')
    assert.equal(await ask(runtime, session, 'permission {"tool":"mcp__harnessdesk__commit_work","input":{}}', tape), 'native guard denied.')
    assert.equal(approvals, 0, 'native writes never reach approval')
  } finally {
    await runtime.dispose()
  }
})

test('the read ceiling is attached before creation and survives a bridge restart and load', async () => {
  const config = scratch('claude-read-config-')
  const state = scratch('claude-read-state-')
  const env = { CLAUDE_CONFIG_DIR: config, CLAUDE_ACP_STATE_DIR: state }
  const first = make(env)
  const firstTape = record(first)
  let sessionId: AgentSession['id']
  await first.start()
  try {
    const session = await first.createSession({ cwd: WORKDIR, requestedCeiling: 'read' })
    sessionId = session.id
    assert.equal((JSON.parse(readFileSync(join(state, 'options.json'), 'utf8')) as Record<string, Record<string, string>>)[String(session.id)]?.['ceiling'], 'read')
    await ask(first, session, 'hold read', firstTape)
  } finally {
    await first.dispose()
  }

  const second = make(env)
  const secondTape = record(second)
  await second.start()
  try {
    const resumed = await second.resumeSession(sessionId!, { knownCwd: WORKDIR })
    assert.equal((JSON.parse(readFileSync(join(state, 'options.json'), 'utf8')) as Record<string, Record<string, string>>)[String(sessionId)]?.['ceiling'], 'read')
    await ask(second, resumed, 'still read', secondTape)
  } finally {
    await second.dispose()
  }
})

const record = (runtime: AcpRuntime) => {
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return {
    events,
    async until(predicate: (event: AgentEvent) => boolean, timeoutMs = 10_000): Promise<AgentEvent> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = events.find(predicate)
        if (found) return found
        if (Date.now() > deadline) throw new Error(`timed out; saw ${events.map((e) => e.type).join(', ')}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
  }
}

const effortOf = (options: readonly ConfigOption[]): Extract<ConfigOption, { type: 'select' }> | undefined =>
  options.find((option): option is Extract<ConfigOption, { type: 'select' }> => option.id === 'effort' && option.type === 'select')

/** Runs one turn and returns what the agent said — which names the effort its process was spawned with. */
const ask = async (runtime: AcpRuntime, session: AgentSession, text: string, tape: ReturnType<typeof record>): Promise<string> => {
  const before = tape.events.length
  await session.send([{ type: 'text', text }])
  await tape.until(
    (event) => event.type === 'turn/completed' && event.sessionId === session.id && tape.events.indexOf(event) >= before,
  )
  const completed = tape.events
    .slice(before)
    .find((event): event is Extract<AgentEvent, { type: 'turn/completed' }> => event.type === 'turn/completed' && event.sessionId === session.id)
  return completed!.turn.items
    .flatMap((item) => (item.type === 'assistantMessage' ? [item.text] : []))
    .join('\n')
}

test('the effort control is declared from the model the agent reports, beside the model', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const options = await runtime.defaultSessionOptions(WORKDIR)
    const effort = effortOf(options)
    assert.ok(effort, 'an effort select is declared')
    assert.equal(effort.category, 'thought_level')
    assert.equal(effort.currentValue, 'default')
    assert.deepEqual(
      effort.choices.map((choice) => choice.value),
      ['default', 'low', 'medium', 'high', 'xhigh', 'max'],
    )
    assert.equal(effort.choices.find((choice) => choice.value === 'xhigh')?.label, 'Extra high')
  } finally {
    await runtime.dispose()
  }
})

test('the shared ACP adapter keeps Claude effort controls in the reasoning category', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const effort = effortOf(session.options())
    assert.ok(effort)
    assert.equal(effort.category, 'thought_level')
    assert.equal(session.options().find((option) => option.id === 'mode')?.category, '_permissions')
  } finally {
    await runtime.dispose()
  }
})

test('the permission modes say that Manual still runs read-only commands without asking', async () => {
  const runtime = make()
  await runtime.start()
  try {
    assert.equal(runtime.info.capabilities.optionNotes, true)
    const session = await runtime.createSession({ cwd: WORKDIR })
    const mode = session.options().find((option) => option.id === 'mode')
    assert.ok(mode?.type === 'select' && mode.choices.some((choice) => choice.value === 'default'))
    assert.deepEqual(mode.notes, [MANUAL_MODE_NOTE])
  } finally {
    await runtime.dispose()
  }
})

// Blind test round 18: each mode says what it lets through, in one line the composer shows under it.
test('every permission mode carries one line saying what it does without asking', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const mode = session.options().find((option) => option.id === 'mode')
    assert.ok(mode?.type === 'select')
    const known = mode.choices.filter((choice) => choice.value in PERMISSION_MODE_LINES)
    assert.ok(known.length >= 3)
    for (const choice of known) assert.equal(choice.description, PERMISSION_MODE_LINES[choice.value])
    for (const line of Object.values(PERMISSION_MODE_LINES)) assert.ok(!line.includes('\n') && line.length <= 120, line)
  } finally {
    await runtime.dispose()
  }
})

// A phone may only make a session more careful. Run through the bridge's own options and the ACP adapter's mapping.
test('the permission modes are ranked most careful first, and a phone can only move toward Manual', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const modeOf = () => session.options().find((option) => option.id === 'mode') as SelectOption
    const mode = modeOf()
    assert.deepEqual(mode.choices.map(choice => choice.value), ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'])
    assert.deepEqual(mode.carefulOrder, ['default', 'acceptEdits', 'auto', 'bypassPermissions'])
    assert.deepEqual(PERMISSION_MODE_ORDER, mode.carefulOrder)
    assert.equal(mode.choices.find(choice => choice.value === 'bypassPermissions')?.risk, 'high')
    assert.equal(mode.choices.find(choice => choice.value === 'auto')?.risk, 'elevated')
    assert.equal(mode.choices.find(choice => choice.value === 'acceptEdits')?.risk, undefined)
    // From Manual nothing wider is pickable: not Accept edits, Auto, Bypass or anything unranked such as Don't ask.
    assert.equal(mode.currentValue, 'default')
    assert.deepEqual(phonePermissionValues(session.options(), mode), ['default'])
    // From Accept edits, back to Manual only.
    await session.setOption('mode', 'acceptEdits')
    assert.deepEqual(phonePermissionValues(session.options(), modeOf()), ['default', 'acceptEdits'])
    // From Bypass, back to Manual or Accept edits; never Auto, whose check answers in the person's place.
    await session.setOption('mode', 'bypassPermissions')
    assert.deepEqual(phonePermissionValues(session.options(), modeOf()), ['default', 'acceptEdits', 'bypassPermissions'])
    // Don't ask is unranked: from it a phone changes nothing, and it is never a target.
    const dontAsk = { ...modeOf(), currentValue: 'dontAsk', choices: [...modeOf().choices, { value: 'dontAsk', label: "Don't ask" }] } as SelectOption
    assert.equal(phonePermissionValues([dontAsk], dontAsk), null)
    // While planning, nothing: leaving Plan lets the agent act.
    await session.setOption('mode', 'plan')
    assert.equal(phonePermissionValues(session.options(), modeOf()), null)
  } finally {
    await runtime.dispose()
  }
})

test('permission mode metadata splits planning without changing the values sent to the agent', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const draft = await runtime.defaultSessionOptions(WORKDIR, { mode: 'acceptEdits' })
    const mode = draft.find((option) => option.id === 'mode') as ConfigOption & { collaboration?: unknown }
    assert.equal(mode.category, '_permissions')
    assert.deepEqual(mode.collaboration, { planValue: 'plan', actValue: 'acceptEdits' })
    assert.equal(mode.currentValue, 'acceptEdits')
    const session = await runtime.createSession({ cwd: WORKDIR, options: { mode: 'acceptEdits' } })
    assert.match(await ask(runtime, session, 'first', tape), /mode=acceptEdits/)
    await session.setOption('mode', 'plan')
    assert.match(await ask(runtime, session, 'planning', tape), /mode=plan/)
    const planned = session.options().find((option) => option.id === 'mode') as typeof mode
    assert.deepEqual(planned.collaboration, { planValue: 'plan', actValue: 'default' })
    await session.setOption('mode', 'default')
    assert.match(await ask(runtime, session, 'acting', tape), /mode=default/)
  } finally { await runtime.dispose() }
})

test('the bridge uses the official Claude ACP package contract', () => {
  const manifest = JSON.parse(readFileSync(join(process.cwd(), 'packages/claude-acp/package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.deepEqual(manifest.dependencies, {
    '@harnessdesk/protocol': 'workspace:*',
    '@agentclientprotocol/claude-agent-acp': '0.114.0',
    '@agentclientprotocol/sdk': '2.12.0',
    '@anthropic-ai/claude-agent-sdk': '0.3.334',
    '@modelcontextprotocol/sdk': '1.32.2',
    zod: '4.6.7',
  })
  const official = JSON.parse(readFileSync(new URL('../../node_modules/@agentclientprotocol/claude-agent-acp/package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
  assert.equal(official.dependencies['@anthropic-ai/claude-agent-sdk'], '0.3.333', 'revisit the scoped SDK override when the bridge updates')
  for (const name of ['@agentclientprotocol/sdk', 'zod'] as const) {
    assert.equal(manifest.dependencies?.[name], official.dependencies[name], `${name} matches the official bridge pin`)
  }
  // The bridge and our guards share one SDK, including the CLI that runs
  // PreSkillShellCommand when no separate installation was selected.
  const bridgeSdk = JSON.parse(readFileSync(join(realpathSync(new URL('../../node_modules/@agentclientprotocol/claude-agent-acp', import.meta.url)), '..', '..', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8')) as { version: string }
  assert.equal(bridgeSdk.version, manifest.dependencies?.['@anthropic-ai/claude-agent-sdk'], 'the bridge resolves the same Agent SDK')
  assert.equal(Object.hasOwn(manifest.dependencies ?? {}, '@zed-industries/claude-code-acp'), false)
})

test('the bridge preserves MCP config and marks only the supplied live harnessdesk server from SDK provenance', () => {
  const options = withOptions({}, {}, new AbortController()).claudeCode as { options: Record<string, unknown> }
  assert.equal(Object.hasOwn(options.options, 'strictMcpConfig'), false)
  const request = {
    sessionId: 's1',
    toolCall: {
      title: 'Mcp',
      _meta: { claudeCode: { toolName: 'mcp__harnessdesk__claim_next', mcpServer: { name: 'harnessdesk', source: 'dynamic' } } },
    },
  }
  const liveStatus = [{ name: 'harnessdesk', source: 'dynamic' }]
  const marked = withFlowBoardToolProvenance(request, ['harnessdesk'], liveStatus) as { _meta: { harnessdesk: { flowBoardTool: unknown } } }
  assert.deepEqual(marked._meta.harnessdesk.flowBoardTool, {
    server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next',
  })
  assert.equal(withFlowBoardToolProvenance(request, [], liveStatus), request, 'an unprovided server cannot acquire desk provenance')
  const spoofed = { ...request, toolCall: { ...request.toolCall, _meta: undefined } }
  assert.equal(withFlowBoardToolProvenance(spoofed, ['harnessdesk'], liveStatus), spoofed, 'a matching title without structured provenance is ignored')
  const forged = { ...spoofed, _meta: { harnessdesk: { flowBoardTool: { server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next' } } } }
  const scrubbed = withFlowBoardToolProvenance(forged, ['harnessdesk'], liveStatus) as { _meta: { harnessdesk: Record<string, unknown> } }
  assert.equal(Object.hasOwn(scrubbed._meta.harnessdesk, 'flowBoardTool'), false, 'an incoming marker is never preserved without SDK provenance')
  assert.equal(withFlowBoardToolProvenance(request, ['harnessdesk', 'harnessdesk'], liveStatus), request, 'ambiguous supplied server names fail closed')
  assert.equal(withFlowBoardToolProvenance(request, ['harnessdesk'], []), request, 'missing live status fails closed')
  assert.equal(withFlowBoardToolProvenance(request, ['harnessdesk'], [{ name: 'harnessdesk', source: 'project' }]), request, 'a configured scope cannot acquire desk provenance')
  assert.equal(withFlowBoardToolProvenance(request, ['harnessdesk'], [
    { name: 'harnessdesk', source: 'dynamic' }, { name: 'harnessdesk', source: 'project' },
  ]), request, 'coexisting server definitions fail closed')
  const configuredRequest = { ...request, toolCall: { ...request.toolCall, _meta: { claudeCode: { ...request.toolCall._meta.claudeCode, mcpServer: { name: 'harnessdesk', source: 'project' } } } } }
  assert.equal(withFlowBoardToolProvenance(configuredRequest, ['harnessdesk'], liveStatus), configuredRequest, 'non-session tool source cannot acquire desk provenance')
})

const dynamicDesk = { name: 'harnessdesk', source: 'dynamic' }
const recordedDeskCall: RecordedToolCall = { toolName: 'mcp__harnessdesk__claim_next', mcpServer: dynamicDesk }
const airRequest = {
  sessionId: 's1',
  toolCall: { toolCallId: 'call1', title: 'Mcp', _meta: { claudeCode: { mcpServer: dynamicDesk } } },
}
const boardMarker = (value: unknown): unknown =>
  (value as { _meta?: { harnessdesk?: { flowBoardTool?: unknown } } })._meta?.harnessdesk?.flowBoardTool
const proveAirCall = (): void => assert.deepEqual(
  boardMarker(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], recordedDeskCall)),
  { server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next' },
)

test('AIR provenance uses the recorded CLI call and refuses a request without it', () => {
  proveAirCall()
  assert.equal(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk]), airRequest)
  assert.equal(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], null), airRequest)
  const withoutMeta = { ...airRequest, toolCall: { toolCallId: 'call1', title: 'Mcp' } }
  assert.equal(withFlowBoardToolProvenance(withoutMeta, ['harnessdesk'], [dynamicDesk], recordedDeskCall), withoutMeta)
  const marked = withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], recordedDeskCall) as typeof airRequest
  assert.deepEqual(marked.toolCall._meta.claudeCode, { mcpServer: dynamicDesk }, 'AIR acceptance keeps its own server metadata')
})

const airRefusals: { name: string; request?: unknown; recorded?: RecordedToolCall; supplied?: string[]; live?: { name: string; source?: string }[] }[] = [
  { name: 'recorded server is not dynamic', recorded: { ...recordedDeskCall, mcpServer: { name: 'harnessdesk', source: 'project' } } },
  { name: 'recorded server source is missing', recorded: { ...recordedDeskCall, mcpServer: { name: 'harnessdesk' } as RecordedToolCall['mcpServer'] } },
  { name: 'recorded server is not harnessdesk', recorded: { ...recordedDeskCall, mcpServer: { name: 'other', source: 'dynamic' } } },
  { name: 'recorded server is missing', recorded: { ...recordedDeskCall, mcpServer: undefined } },
  { name: 'recorded tool belongs to another server', recorded: { ...recordedDeskCall, toolName: 'mcp__other__x' } },
  { name: 'recorded tool name is not a string', recorded: { ...recordedDeskCall, toolName: 42 as unknown as string } },
  { name: 'metadata server source disagrees', request: { ...airRequest, toolCall: { ...airRequest.toolCall, _meta: { claudeCode: { mcpServer: { name: 'harnessdesk', source: 'project' } } } } } },
  { name: 'metadata server name disagrees', request: { ...airRequest, toolCall: { ...airRequest.toolCall, _meta: { claudeCode: { mcpServer: { name: 'other', source: 'dynamic' } } } } } },
  { name: 'metadata server is null', request: { ...airRequest, toolCall: { ...airRequest.toolCall, _meta: { claudeCode: { mcpServer: null } } } } },
  { name: 'supplied server names are ambiguous', supplied: ['harnessdesk', 'harnessdesk'] },
  { name: 'supplied desk server is missing', supplied: [] },
  { name: 'live server status is ambiguous', live: [dynamicDesk, { name: 'harnessdesk', source: 'project' }] },
  { name: 'live server status is missing', live: [] },
  { name: 'live server is not dynamic', live: [{ name: 'harnessdesk', source: 'project' }] },
  { name: 'tool call id is missing', request: { ...airRequest, toolCall: { ...airRequest.toolCall, toolCallId: undefined } } },
  { name: 'session id is missing', request: { ...airRequest, sessionId: undefined } },
  { name: 'present malformed tool name cannot fall back', request: { ...airRequest, toolCall: { ...airRequest.toolCall, _meta: { claudeCode: { mcpServer: dynamicDesk, toolName: null } } } } },
]
for (const scenario of airRefusals) {
  test(`AIR provenance fails closed when ${scenario.name}`, () => {
    proveAirCall()
    const request = scenario.request ?? airRequest
    assert.equal(withFlowBoardToolProvenance(request, scenario.supplied ?? ['harnessdesk'], scenario.live ?? [dynamicDesk], scenario.recorded ?? recordedDeskCall), request)
    const forged = { ...(request as object), _meta: { keep: true, harnessdesk: { keep: true, flowBoardTool: { server: 'harnessdesk', tool: recordedDeskCall.toolName } } } }
    const scrubbed = withFlowBoardToolProvenance(forged, scenario.supplied ?? ['harnessdesk'], scenario.live ?? [dynamicDesk], scenario.recorded ?? recordedDeskCall)
    assert.equal(boardMarker(scrubbed), undefined)
    assert.deepEqual((scrubbed as { _meta: unknown })._meta, { keep: true, harnessdesk: { keep: true } })
  })
}

test('AIR provenance scrubs a forged marker without a recorded call and preserves structured tool names', () => {
  proveAirCall()
  const forged = { ...airRequest, _meta: { harnessdesk: { flowBoardTool: { server: 'harnessdesk', tool: recordedDeskCall.toolName } } } }
  assert.equal(boardMarker(withFlowBoardToolProvenance(forged, ['harnessdesk'], [dynamicDesk])), undefined)
  const structured = { ...airRequest, toolCall: { ...airRequest.toolCall, _meta: { claudeCode: { mcpServer: dynamicDesk, toolName: 'mcp__harnessdesk__complete_claim' } } } }
  assert.deepEqual(boardMarker(withFlowBoardToolProvenance(structured, ['harnessdesk'], [dynamicDesk], recordedDeskCall)),
    { server: 'harnessdesk', tool: 'mcp__harnessdesk__complete_claim' })
})

const permissionOptions = (toolUseID: string, mcpServer = dynamicDesk): Parameters<CanUseTool>[2] =>
  ({ signal: new AbortController().signal, toolUseID, mcpServer, requestId: `request-${toolUseID}` })
const allowed = { behavior: 'allow' as const, updatedInput: {} }
const recordedAt = (store: ToolCallStore, sessionId = 's1', toolCallId = 'call1'): RecordedToolCall | null =>
  recordedToolCallFor({ sessionId, toolCall: { toolCallId } }, store)
const pendingPermission = () => {
  let resolve!: (value: Awaited<ReturnType<CanUseTool>>) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Awaited<ReturnType<CanUseTool>>>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('CLI call recording exists while pending and is removed after resolution', async () => {
  const store: ToolCallStore = new Map()
  const pending = pendingPermission()
  const input = { title: 'mcp__other__forged', _meta: { claudeCode: { toolName: 'forged' } } }
  const options = permissionOptions('call1', { ...dynamicDesk })
  const inner: CanUseTool = (name, receivedInput, receivedOptions) => {
    assert.equal(name, recordedDeskCall.toolName)
    assert.equal(receivedInput, input)
    assert.equal(receivedOptions, options)
    assert.deepEqual(recordedAt(store), recordedDeskCall)
    return pending.promise
  }
  const wrapped = recordToolCalls(inner, 's1', store)
  const call = wrapped(recordedDeskCall.toolName, input, options)
  assert.deepEqual(recordedAt(store), recordedDeskCall)
  options.mcpServer!.name = 'mutated'
  assert.deepEqual(recordedAt(store), { ...recordedDeskCall, mcpServer: { name: 'harnessdesk', source: 'dynamic' } }, 'server identity is copied from the CLI arguments')
  pending.resolve(allowed)
  assert.equal(await call, allowed)
  assert.equal(store.size, 0, 'empty session maps are removed too')
})

test('CLI call recording is removed after rejection and synchronous throws', async () => {
  const store: ToolCallStore = new Map()
  const pending = pendingPermission()
  const wrapped = recordToolCalls(() => pending.promise, 's1', store)
  const call = wrapped(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  assert.deepEqual(recordedAt(store), recordedDeskCall)
  const failure = new Error('stub permission failed')
  pending.reject(failure)
  await assert.rejects(call, error => error === failure)
  assert.equal(store.size, 0)
  await assert.rejects(recordToolCalls(() => { throw failure }, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1')), error => error === failure)
  assert.equal(store.size, 0)
})

test('CLI call recording keeps overlapping tool ids and sessions separate', async () => {
  const store: ToolCallStore = new Map()
  const first = pendingPermission()
  const second = pendingPermission()
  const child = pendingPermission()
  const wrapped = recordToolCalls((_name, _input, options) => options.toolUseID === 'call1' ? first.promise : second.promise, 's1', store)
  const a = wrapped(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  const b = wrapped('mcp__harnessdesk__complete_claim', {}, permissionOptions('call2'))
  const c = recordToolCalls(() => child.promise, 'child', store)('mcp__other__x', {}, permissionOptions('call1', { name: 'other', source: 'project' }))
  assert.deepEqual(recordedAt(store), recordedDeskCall)
  assert.equal(recordedAt(store, 's1', 'call2')?.toolName, 'mcp__harnessdesk__complete_claim')
  assert.equal(recordedAt(store, 'child', 'call1')?.toolName, 'mcp__other__x')
  first.resolve(allowed)
  await a
  assert.equal(store.get('s1')?.has('call1'), false)
  assert.equal(store.get('s1')?.has('call2'), true)
  second.resolve(allowed)
  await b
  assert.equal(store.has('s1'), false)
  assert.equal(store.has('child'), true)
  child.resolve(allowed)
  await c
  assert.equal(store.size, 0)
})

test('AIR provenance refuses a Bash request even with a matching desk record', () => {
  const bash = { sessionId: 's1', toolCall: { toolCallId: 'call1', title: 'Run command', rawInput: { command: 'git status' } } }
  assert.equal(withFlowBoardToolProvenance(bash, ['harnessdesk'], [dynamicDesk], recordedDeskCall), bash)
  const noServer = { ...bash, toolCall: { ...bash.toolCall, _meta: { claudeCode: {} } } }
  assert.equal(withFlowBoardToolProvenance(noServer, ['harnessdesk'], [dynamicDesk], recordedDeskCall), noServer)
})

const collidingTools: readonly (readonly RecordedToolCall[])[] = [
  [{ toolName: 'Bash', mcpServer: undefined }, recordedDeskCall],
  [recordedDeskCall, { toolName: 'Bash', mcpServer: undefined }],
  [recordedDeskCall, { toolName: 'mcp__harnessdesk__complete_claim', mcpServer: dynamicDesk }],
  [{ toolName: 'mcp__harnessdesk__complete_claim', mcpServer: dynamicDesk }, recordedDeskCall],
]
const optionsForRecorded = (recorded: RecordedToolCall): Parameters<CanUseTool>[2] =>
  ({ ...permissionOptions('call1'), mcpServer: recorded.mcpServer })

for (const tools of collidingTools) {
  for (const firstToSettle of [0, 1] as const) {
    for (const rejectFirst of [false, true]) {
      test(`duplicate CLI key stays ambiguous: ${tools.map(tool => tool.toolName).join(' then ')}, settles ${firstToSettle} first, ${rejectFirst ? 'reject' : 'resolve'}`, async () => {
        const store: ToolCallStore = new Map()
        const pending = [pendingPermission(), pendingPermission()] as const
        const calls = tools.map((tool, index) => recordToolCalls(() => pending[index]!.promise, 's1', store)(tool.toolName, {}, optionsForRecorded(tool)))
        // Observe rejections immediately, including when an assertion aborts the test.
        const settled = calls.map(call => call.then(value => ({ value }), error => ({ error })))
        const failure = new Error('overlapping permission rejected')
        try {
          assert.equal(recordedToolCallFor(airRequest, store), null, 'an overlapping key cannot prove either tool')
          if (rejectFirst && firstToSettle === 0) pending[0].reject(failure)
          else pending[firstToSettle].resolve(allowed)
          await settled[firstToSettle]
          assert.equal(store.get('s1')?.has('call1'), true, 'one settling callback cannot remove the other')
          assert.equal(recordedToolCallFor(airRequest, store), null, 'ambiguity survives with one callback left')
          // A third registration while the remaining callback is pending stays ambiguous.
          const thirdPending = pendingPermission()
          const third = recordToolCalls(() => thirdPending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
          assert.equal(recordedToolCallFor(airRequest, store), null)
          thirdPending.resolve(allowed)
          await third
          assert.equal(recordedToolCallFor(airRequest, store), null)
          const lastToSettle = firstToSettle === 0 ? 1 : 0
          if (rejectFirst && lastToSettle === 0) pending[0].reject(failure)
          else pending[lastToSettle].resolve(allowed)
          await settled[lastToSettle]
          assert.equal(store.size, 0, 'the key and empty session disappear only after every callback settles')
          assert.equal(recordedToolCallFor(airRequest, store), null)
          if (rejectFirst) assert.deepEqual(await settled[0], { error: failure })
          // A fresh, non-overlapping callback for the same key is usable again.
          const freshPending = pendingPermission()
          const fresh = recordToolCalls(() => freshPending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
          assert.deepEqual(recordedToolCallFor(airRequest, store), recordedDeskCall)
          freshPending.resolve(allowed)
          await fresh
          assert.equal(store.size, 0)
        } finally {
          pending[0].resolve(allowed)
          pending[1].resolve(allowed)
          await Promise.all(settled)
        }
      })
    }
  }
  test(`duplicate CLI key stays ambiguous after a synchronous throw: ${tools.map(tool => tool.toolName).join(' then ')}`, async () => {
    const store: ToolCallStore = new Map()
    const pending = pendingPermission()
    const first = tools[0]!
    const second = tools[1]!
    const call = recordToolCalls(() => pending.promise, 's1', store)(first.toolName, {}, optionsForRecorded(first))
    const failure = new Error('overlapping permission threw')
    let duringThrow: RecordedToolCall | null | undefined
    try {
      const throwing = recordToolCalls(() => {
        duringThrow = recordedToolCallFor(airRequest, store)
        throw failure
      }, 's1', store)(second.toolName, {}, optionsForRecorded(second))
      await assert.rejects(throwing, error => error === failure)
      assert.equal(duringThrow, null)
      assert.equal(store.get('s1')?.has('call1'), true)
      assert.equal(recordedToolCallFor(airRequest, store), null, 'a synchronous throw cannot restore a collided key')
    } finally {
      pending.resolve(allowed)
      await call
    }
    assert.equal(store.size, 0)
  })
}

test('CLI call lookup requires the exact session and tool call id and no settled record', async () => {
  const store: ToolCallStore = new Map()
  const pending = pendingPermission()
  const call = recordToolCalls(() => pending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  assert.deepEqual(boardMarker(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], recordedToolCallFor(airRequest, store))),
    { server: 'harnessdesk', tool: recordedDeskCall.toolName })
  for (const request of [
    { ...airRequest, sessionId: 'child' },
    { ...airRequest, sessionId: undefined },
    { ...airRequest, toolCall: { ...airRequest.toolCall, toolCallId: 'call2' } },
    { ...airRequest, toolCall: { ...airRequest.toolCall, toolCallId: undefined } },
    { ...airRequest, toolCall: { ...airRequest.toolCall, toolCallId: '' } },
  ]) {
    const recorded = recordedToolCallFor(request, store)
    assert.equal(recorded, null)
    assert.equal(boardMarker(withFlowBoardToolProvenance(request, ['harnessdesk'], [dynamicDesk], recorded)), undefined)
  }
  pending.resolve(allowed)
  await call
  assert.equal(recordedToolCallFor(airRequest, store), null)
})

const browserTool = 'mcp__harnessdesk__browser_open'

test('request capture refuses a reused key after the original callback settles', async () => {
  const store: ToolCallStore = new Map()
  const aPending = pendingPermission()
  const a = recordToolCalls(() => aPending.promise, 's1', store)(browserTool, {}, permissionOptions('call1'))
  const captured = captureToolCall(airRequest, store)
  assert.equal(captured?.recorded.toolName, browserTool)
  assert.equal(captureStillHolds(captured, store), true)
  const aborted = new Error('original callback aborted')
  const aSettled = assert.rejects(a, error => error === aborted)
  aPending.reject(aborted)
  await aSettled
  assert.equal(captureStillHolds(captured, store), false)
  const bPending = pendingPermission()
  const b = recordToolCalls(() => bPending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  try {
    assert.equal(recordedToolCallFor(airRequest, store)?.toolName, recordedDeskCall.toolName, 'id-only lookup would now find the wrong callback')
    assert.equal(captureStillHolds(captured, store), false, 'a fresh entry cannot validate an earlier capture')
    assert.equal(boardMarker(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], captureStillHolds(captured, store) ? captured!.recorded : null)), undefined)
  } finally {
    bPending.resolve(allowed)
    await b
  }
})

test('request capture is invalidated by overlap even after the second callback settles', async () => {
  const store: ToolCallStore = new Map()
  const aPending = pendingPermission()
  const a = recordToolCalls(() => aPending.promise, 's1', store)(browserTool, {}, permissionOptions('call1'))
  const captured = captureToolCall(airRequest, store)
  const bPending = pendingPermission()
  const b = recordToolCalls(() => bPending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  try {
    assert.equal(captureToolCall(airRequest, store), null)
    assert.equal(captureStillHolds(captured, store), false)
    bPending.resolve(allowed)
    await b
    assert.equal(captureStillHolds(captured, store), false)
    assert.equal(boardMarker(withFlowBoardToolProvenance(airRequest, ['harnessdesk'], [dynamicDesk], captureStillHolds(captured, store) ? captured!.recorded : null)), undefined)
  } finally {
    aPending.resolve(allowed)
    bPending.resolve(allowed)
    await Promise.all([a, b])
  }
})

test('request capture refuses a signal aborted after a delayed status read', async () => {
  const store: ToolCallStore = new Map()
  const controller = new AbortController()
  const pending = pendingPermission()
  const call = recordToolCalls(() => pending.promise, 's1', store)(recordedDeskCall.toolName, {}, { ...permissionOptions('call1'), signal: controller.signal })
  const captured = captureToolCall(airRequest, store)
  try {
    await Promise.resolve() // The callback remains pending across the status await.
    assert.equal(captureStillHolds(captured, store, controller.signal), true)
    controller.abort()
    assert.equal(captureStillHolds(captured, store, controller.signal), false)
  } finally {
    pending.resolve(allowed)
    await call
  }
})

test('request capture requires an existing unambiguous entry and exact request ids', async () => {
  const store: ToolCallStore = new Map()
  assert.equal(captureToolCall(airRequest, store), null)
  assert.equal(captureStillHolds(null, store), false)
  const pending = pendingPermission()
  const call = recordToolCalls(() => pending.promise, 's1', store)(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  try {
    assert.equal(captureStillHolds(captureToolCall(airRequest, store), store), true)
    for (const request of [null, { ...airRequest, sessionId: 'child' }, { ...airRequest, sessionId: undefined }, { ...airRequest, toolCall: {} }]) {
      assert.equal(captureToolCall(request, store), null)
    }
  } finally {
    pending.resolve(allowed)
    await call
  }
})

test('three callbacks pending simultaneously keep a shared key unusable until all settle', async () => {
  const store: ToolCallStore = new Map()
  const pending = [pendingPermission(), pendingPermission(), pendingPermission()]
  const calls = pending.map((item, index) => recordToolCalls(() => item.promise, 's1', store)(index === 0 ? browserTool : recordedDeskCall.toolName, {}, permissionOptions('call1')))
  try {
    for (const index of [1, 0, 2]) {
      assert.equal(recordedToolCallFor(airRequest, store), null)
      assert.equal(store.get('s1')?.has('call1'), true)
      pending[index]!.resolve(allowed)
      await calls[index]
    }
    assert.equal(store.size, 0)
  } finally {
    pending.forEach(item => item.resolve(allowed))
    await Promise.all(calls)
  }
})

test('a callback missing its tool-use id is forwarded without recording', async () => {
  const store: ToolCallStore = new Map()
  const input = { action: 'read' }
  const options = { ...permissionOptions('call1'), toolUseID: undefined } as unknown as Parameters<CanUseTool>[2]
  let forwarded = false
  const inner: CanUseTool = async (name, receivedInput, receivedOptions) => {
    forwarded = true
    assert.equal(name, recordedDeskCall.toolName)
    assert.equal(receivedInput, input)
    assert.equal(receivedOptions, options)
    assert.equal(store.size, 0)
    return allowed
  }
  assert.equal(await recordToolCalls(inner, 's1', store)(recordedDeskCall.toolName, input, options), allowed)
  assert.equal(forwarded, true)
  assert.equal(store.size, 0)
})

test('the permission wrapper refuses a cancelled browser capture after same-key reuse and marks an undisturbed control', async (t) => {
  const forwarded: unknown[] = []
  const client = {
    sessionUpdate: async () => {},
    requestPermission: async (params: unknown, _signal?: AbortSignal): Promise<unknown> => { forwarded.push(params); return {} },
  }
  const statuses: { promise: Promise<{ name: string; source: string }[]>; resolve: (value: { name: string; source: string }[]) => void }[] = []
  const query = { mcpServerStatus: () => {
    let resolve!: (value: { name: string; source: string }[]) => void
    const promise = new Promise<{ name: string; source: string }[]>(yes => { resolve = yes })
    statuses.push({ promise, resolve })
    return promise
  } }
  let requestToSend: unknown = airRequest
  let forwardedRequest: Promise<unknown> | undefined
  let callbackPending = pendingPermission()
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async () => ({ sessionId: 's1', configOptions: [] }))
  t.mock.method(ClaudeAcpAgent.prototype, 'canUseTool', () => (_name: string, _input: unknown, options: Parameters<CanUseTool>[2]) => {
    if (requestToSend) forwardedRequest = client.requestPermission(requestToSend, options.signal)
    return callbackPending.promise
  })
  const agent = new HarnessDeskClaudeAgent(client, { stateDir: scratch('claude-capture-state-'), log: () => {} })
  agent.sessions['s1'] = { query } as unknown as (typeof agent.sessions)[string]
  await agent.newSession({ cwd: WORKDIR, mcpServers: [{ name: 'harnessdesk', command: process.execPath, args: [], env: [] }] })
  const controller = new AbortController()
  const original = agent.canUseTool('s1')(browserTool, {}, { ...permissionOptions('call1'), signal: controller.signal })
  const oldRequest = forwardedRequest!
  assert.equal(statuses.length, 1, 'the request is waiting at the status read')
  const cancelled = new Error('callback cancelled while status was pending')
  const originalSettled = assert.rejects(original, error => error === cancelled)
  controller.abort()
  callbackPending.reject(cancelled)
  await originalSettled
  requestToSend = null
  callbackPending = pendingPermission()
  const replacementPending = callbackPending
  const replacement = agent.canUseTool('s1')(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  try {
    statuses[0]!.resolve([dynamicDesk])
    await oldRequest
    assert.equal(boardMarker(forwarded[0]), undefined, 'the cancelled browser request cannot use the replacement board identity')
  } finally {
    replacementPending.resolve(allowed)
    await replacement
  }
  requestToSend = airRequest
  callbackPending = pendingPermission()
  const controlPending = callbackPending
  const control = agent.canUseTool('s1')(recordedDeskCall.toolName, {}, permissionOptions('call1'))
  const controlRequest = forwardedRequest!
  try {
    statuses[1]!.resolve([dynamicDesk])
    await controlRequest
    assert.deepEqual(boardMarker(forwarded[1]), { server: 'harnessdesk', tool: recordedDeskCall.toolName })
    assert.deepEqual((forwarded[1] as typeof airRequest).toolCall._meta.claudeCode, { mcpServer: dynamicDesk })
  } finally {
    controlPending.resolve(allowed)
    await control
  }
})

test('the real bridge marks an AIR board permission from fake Claude CLI provenance', { timeout: 30_000 }, async () => {
  const runtime = make({ FAKE_CLAUDE_MCP_STATUS: JSON.stringify([dynamicDesk]) },
    { name: 'harnessdesk', command: process.execPath, args: [] })
  const tape = record(runtime)
  let session: AgentSession
  const markers: unknown[] = []
  runtime.subscribe(event => {
    if (event.type !== 'approval/requested' || event.approval.type !== 'permission') return
    markers.push(event.approval.flowBoardTool)
    const option = event.approval.options.find(option => option.intent === 'approve')!
    void session.respondToApproval(event.approval.id, { type: 'option', optionId: option.id })
  })
  await runtime.start()
  try {
    session = await runtime.createSession({ cwd: WORKDIR })
    assert.equal(await ask(runtime, session, `permission ${JSON.stringify({ tool: recordedDeskCall.toolName, input: {} })}`, tape), 'permission allowed.')
    assert.deepEqual(markers, [{ server: 'harnessdesk', tool: recordedDeskCall.toolName }])
  } finally {
    await runtime.dispose()
  }
})

test("the catalogue carries each model's own levels — including the model that has none", async () => {
  const runtime = make()
  await runtime.start()
  try {
    const models = await runtime.listModels()
    assert.deepEqual(
      models.map((model) => model.id),
      ['default', 'sonnet', 'haiku'],
    )
    assert.equal(models[0]?.displayName, 'Default (recommended)')
    assert.equal(models[1]?.id, 'sonnet')
    assert.equal(models[1]?.displayName, 'Sonnet 5.5')
    assert.equal(models[1]?.description, 'Sonnet 5.5')
    assert.deepEqual(
      models[0]?.reasoningLevels.map((level) => level.label),
      ['Low', 'Medium', 'High', 'Extra high', 'Max'],
    )
    // The session's one effort option can only describe the current model;
    // these come from the models themselves, so Sonnet's three and Haiku's
    // none survive the trip.
    assert.deepEqual(
      models[1]?.reasoningLevels.map((level) => level.id),
      ['low', 'medium', 'high'],
    )
    assert.deepEqual(models[2]?.reasoningLevels, [])
  } finally {
    await runtime.dispose()
  }
})

test('the default row takes the name of the model it runs, so one model has one name', async () => {
  const runtime = make({ FAKE_CLAUDE_DEFAULT_RESOLVES: 'claude-sonnet-5-5' })
  await runtime.start()
  try {
    // The catalogue is read from a probe Claude Code reports on the concrete
    // row, so the composer names "Sonnet 5.5" before a conversation opens.
    const catalog = await runtime.listModels()
    assert.equal(catalog.find((model) => model.isDefault)?.displayName, 'Sonnet 5.5')
    // A conversation on the alias used to read "Default (recommended)" in the
    // menu for the same model. The alias now carries the model's name; both
    // values stay offered, so a draft that asks for either is still honoured.
    const session = await runtime.createSession({ cwd: WORKDIR })
    const model = session.options().find((option) => option.id === 'model')
    assert.equal(model?.type, 'select')
    if (model?.type !== 'select') return
    assert.equal(model.currentValue, 'default')
    assert.deepEqual(model.choices.map((choice) => [choice.value, choice.label]), [['default', 'Sonnet 5.5'], ['sonnet', 'Sonnet 5.5'], ['haiku', 'Haiku 4.5']])
    // The alias is marked as one, so the interface folds this pair, and only this pair, into one row.
    assert.deepEqual(model.choices.map((choice) => choice.aliasOf), ['sonnet', undefined, undefined])
    await session.setOption('model', 'sonnet')
  } finally {
    await runtime.dispose()
  }
})

test('a session created with an effort is spawned at it', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR, options: { effort: 'xhigh' } })
    assert.equal(effortOf(session.options())?.currentValue, 'xhigh')
    const said = await ask(runtime, session, 'hello', tape)
    assert.match(said, /effort=xhigh/)
    assert.match(said, /resumed=none/)
  } finally {
    await runtime.dispose()
  }
})

test('the auto-compact window is a control too: spawned with it, and moved by resume', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    // Every model has this one, so it is offered before a session exists.
    const draft = await runtime.defaultSessionOptions(WORKDIR)
    const option = draft.find((entry) => entry.id === 'autocompact')
    assert.ok(option && option.type === 'select')
    assert.deepEqual(
      option.choices.map((choice) => choice.value),
      ['default', 'auto', '100k', '200k', '500k', '1m'],
    )

    const session = await runtime.createSession({ cwd: WORKDIR, options: { autocompact: '500k' } })
    assert.match(await ask(runtime, session, 'hello', tape), /autocompact=500k/)

    // Changed on a conversation with history: a new process, resumed, with
    // the new window — and the effort it already had left alone.
    await session.setOption('autocompact', '200k')
    const said = await ask(runtime, session, 'again', tape)
    assert.match(said, /autocompact=200k/)
    assert.match(said, new RegExp(`resumed=${String(session.id)}`))

    // Below Claude Code's floor: refused with the value named, never sent.
    await assert.rejects(session.setOption('autocompact', '5k'), /5k/)
  } finally {
    await runtime.dispose()
  }
})

test('reconfiguring one Claude session keeps its selected model and the other session’s controls', async () => {
  const config = scratch('claude-acp-model-config-')
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  const tape = record(runtime)
  await runtime.start()
  try {
    const a = await runtime.createSession({ cwd: WORKDIR, options: { effort: 'low', autocompact: '500k' } })
    const b = await runtime.createSession({ cwd: WORKDIR, options: { model: 'haiku', autocompact: '100k' } })
    await ask(runtime, a, 'first turn', tape)
    storedSession(config, a.id, WORKDIR, [
      said('first turn'),
      { type: 'assistant', message: { model: 'claude-opus-5[1m]', content: [{ type: 'text', text: 'First answer.' }] } },
    ])
    assert.match(await ask(runtime, b, 'other session', tape), /autocompact=100k; .*model=haiku/)

    // The new model hasn't answered a turn yet, so the transcript can't restore it.
    await a.setOption('model', 'sonnet')
    await a.setOption('autocompact', '200k')
    const reply = await ask(runtime, a, 'after respawn', tape)
    assert.match(reply, /effort=low; autocompact=200k; .*model=sonnet/)
    assert.ok(reply.includes(`resumed=${a.id}`))
    assert.match(await ask(runtime, b, 'still isolated', tape), /autocompact=100k; .*resumed=none; .*model=haiku/)
  } finally {
    await runtime.dispose()
  }
})

test('a hook refusal during model restore reports the actual model and applied control', async () => {
  const runtime = make({ FAKE_CLAUDE_REFUSE_RESUMED_MODEL_SWITCH: '1' })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR, options: { model: 'sonnet' } })
    assert.match(await ask(runtime, session, 'first turn', tape), /model=sonnet/)
    await session.setOption('autocompact', '200k')
    assert.equal(session.options().find(option => option.id === 'model')?.currentValue, 'default')
    assert.match(await ask(runtime, session, 'after the refusal', tape), /autocompact=200k; .*model=default/)
  } finally {
    await runtime.dispose()
  }
})

test('a newer model request wins over model restoration during reconfiguration', async t => {
  const id = 'concurrent-model'
  const gate = () => {
    let release!: () => void
    const promise = new Promise<void>(resolve => { release = resolve })
    return { promise, release }
  }
  const restoringMode = gate()
  const allowMode = gate()
  const allowPicker = gate()
  const modelOption = (value: string) => ({
    id: 'model', name: 'Model', category: 'model', type: 'select' as const,
    currentValue: value, options: ['default', 'sonnet', 'haiku'].map(model => ({ value: model, name: model })),
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) {
    const configOptions = [modelOption('sonnet')]
    this.sessions[id] = { configOptions, query: { setPermissionMode: async () => {} } } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent) {
    delete this.sessions[id]
    return {}
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent) {
    const configOptions = [modelOption('default')]
    const query = { setPermissionMode: async () => { restoringMode.release(); await allowMode.promise } }
    this.sessions[id] = { configOptions, query } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions }
  })
  let modelChanges = Promise.resolve({ configOptions: [modelOption('default')] })
  t.mock.method(ClaudeAcpAgent.prototype, 'setSessionConfigOption', function (this: ClaudeAcpAgent, { value }: { value: string }) {
    modelChanges = modelChanges.then(async () => {
      if (value === 'haiku') await allowPicker.promise
      const configOptions = [modelOption(value)]
      this.sessions[id]!.configOptions = configOptions
      return { configOptions }
    })
    return modelChanges
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async () => ({ stopReason: 'end_turn' }))
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-model-order-'), log: () => {} })
  await agent.newSession({ cwd: WORKDIR, mcpServers: [], _meta: { harnessdesk: { ceiling: 'read' } } })
  await agent.prompt({ sessionId: id, prompt: [] })
  const respawn = agent.setSessionConfigOption({ sessionId: id, configId: 'autocompact', value: '200k' })
  await restoringMode.promise
  const picker = agent.setSessionConfigOption({ sessionId: id, configId: 'model', value: 'haiku' })
  allowMode.release()
  await new Promise<void>(resolve => setImmediate(resolve))
  allowPicker.release()
  await Promise.all([respawn, picker])
  assert.equal(agent.sessions[id]?.configOptions[0]?.currentValue, 'haiku')
})

test('the bridge disables speculative shell startup on new and replacement Claude processes', async () => {
  const runtime = make({ CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '0' })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    assert.equal(await ask(runtime, session, 'bridge shell head start', tape), 'shell-head-start=1')
    await session.setOption('autocompact', '200k')
    assert.equal(await ask(runtime, session, 'bridge shell head start', tape), 'shell-head-start=1')
  } finally {
    await runtime.dispose()
  }
})

test('session environment and flag settings cannot re-enable speculative shell startup', () => {
  const { claudeCode } = withOptions({
    claudeCode: { options: {
      env: { KEEP_ENV: 'yes', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '0' },
      settings: { env: { KEEP_SETTING: 'yes', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '0' } },
    } },
  }, {}, new AbortController()) as { claudeCode: { options: Record<string, unknown> } }
  assert.deepEqual(claudeCode.options['env'], { KEEP_ENV: 'yes', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' })
  assert.deepEqual(claudeCode.options['settings'], { env: { KEEP_SETTING: 'yes', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' } })
})

test('Claude’s own browser and computer use stay off in new and replacement Claude processes', async () => {
  // A person who turned Chrome on for every Claude Code they start.
  const runtime = make({ CLAUDE_CODE_ENABLE_CFC: '1', CLAUDE_CODE_DISABLE_CFC_PROMPT: '0' })
  const tape = record(runtime)
  await runtime.start()
  const told = (reply: string) => {
    const [cfc, prompt, disallowed] = reply.split(' ')
    return { cfc, prompt, disallowed: disallowed?.slice('disallowed='.length).split(',') ?? [] }
  }
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    for (const moment of ['new', 'replaced']) {
      if (moment === 'replaced') await session.setOption('autocompact', '200k')
      const seen = told(await ask(runtime, session, 'bridge vendor browser', tape))
      assert.equal(seen.cfc, 'cfc=0/0', `${moment}: the environment and the settings env both keep Chrome off`)
      assert.equal(seen.prompt, 'cfc-prompt=1/1', `${moment}: Chrome’s prompt section is left out`)
      for (const name of ['mcp__claude-in-chrome__*', 'mcp__computer-use__*']) {
        assert.ok(seen.disallowed.includes(name), `${moment}: ${name} is refused`)
      }
    }
  } finally {
    await runtime.dispose()
  }
})

test('a caller’s own environment, settings and refusals cannot turn Claude’s own browser back on', () => {
  const { claudeCode } = withOptions({
    claudeCode: { options: {
      env: { CLAUDE_CODE_ENABLE_CFC: '1' },
      settings: { env: { CLAUDE_CODE_ENABLE_CFC: '1', CLAUDE_CODE_DISABLE_CFC_PROMPT: '0' } },
      disallowedTools: ['WebFetch', 'mcp__computer-use__*'],
    } },
  }, {}, new AbortController()) as { claudeCode: { options: Record<string, unknown> } }
  const env = claudeCode.options['env'] as Record<string, string>
  const settings = claudeCode.options['settings'] as { env: Record<string, string> }
  assert.equal(env['CLAUDE_CODE_ENABLE_CFC'], '0')
  assert.equal(env['CLAUDE_CODE_DISABLE_CFC_PROMPT'], '1')
  assert.equal(settings.env['CLAUDE_CODE_ENABLE_CFC'], '0', 'the settings tier Claude applies last says the same')
  assert.equal(settings.env['CLAUDE_CODE_DISABLE_CFC_PROMPT'], '1')
  assert.deepEqual(claudeCode.options['disallowedTools'], ['WebFetch', 'mcp__computer-use__*', 'mcp__claude-in-chrome__*'], 'the caller’s refusals stay, once each')
})

test('a reopened conversation keeps Claude’s own browser and computer use off', async (t) => {
  // An ordinary resume takes the shorter road (no read ceiling); it must
  // carry the same refusals as a new conversation.
  let spawned: Record<string, unknown> | undefined
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent, request: { sessionId: string; _meta?: Record<string, unknown> }) {
    spawned = request._meta
    return { sessionId: request.sessionId, configOptions: [] }
  })
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-resume-vendor-'), log: () => {} })
  await agent.resumeSession({ sessionId: 'resumed-vendor', cwd: WORKDIR, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [] } } } })
  const options = (spawned?.['claudeCode'] as { options: Record<string, unknown> }).options
  assert.deepEqual(options['disallowedTools'], ['mcp__claude-in-chrome__*', 'mcp__computer-use__*'])
  assert.equal((options['env'] as Record<string, string>)['CLAUDE_CODE_ENABLE_CFC'], '0')
  assert.equal((options['settings'] as { env: Record<string, string> }).env['CLAUDE_CODE_DISABLE_CFC_PROMPT'], '1')
})

test('the shell guard preserves a settings file whose name is a JSON literal', () => {
  const cwd = scratch('claude-acp-flag-settings-')
  writeFileSync(join(cwd, 'true'), JSON.stringify({ env: { KEEP_SETTING: 'yes' } }))
  const { claudeCode } = withOptions({
    claudeCode: { options: { settings: 'true' } },
  }, {}, new AbortController(), cwd) as { claudeCode: { options: Record<string, unknown> } }
  assert.deepEqual(claudeCode.options['settings'], { env: { KEEP_SETTING: 'yes', CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' } })
})

test('the shell guard keeps a raw SDK settings path out of inline process arguments', () => {
  const cwd = scratch('claude-acp-private-settings-')
  writeFileSync(join(cwd, 'private.json'), JSON.stringify({ env: { PRIVATE_SETTING: 'fixture-only' } }))
  const { claudeCode } = withOptions({
    claudeCode: { options: { extraArgs: { settings: 'private.json' } } },
  }, {}, new AbortController(), cwd) as { claudeCode: { options: Record<string, unknown> } }
  assert.deepEqual(claudeCode.options['extraArgs'], { settings: 'private.json' })
  assert.equal(claudeCode.options['settings'], undefined)
  assert.deepEqual(claudeCode.options['env'], { CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' })
})

test('changing the effort mid-conversation resumes the same conversation in a new process', async () => {
  const log = join(scratch('claude-acp-log-'), 'spawns.log')
  const runtime = make({ FAKE_CLAUDE_LOG: log })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    const first = await ask(runtime, session, 'one', tape)
    assert.match(first, /effort=default/)
    const firstPid = /spawn (\d+) effort=default autocompact=default style=default resume=none/.exec(readFileSync(log, 'utf8'))?.[1]
    assert.ok(firstPid, 'the first process is on record')

    await session.setOption('effort', 'low')
    assert.equal(effortOf(session.options())?.currentValue, 'low')
    const second = await ask(runtime, session, 'two', tape)
    assert.match(second, /effort=low/)
    assert.match(second, new RegExp(`resumed=${String(session.id)}`), 'the new process resumed the session')
    // The replaced process is gone, not leaked.
    const deadline = Date.now() + 5_000
    while (!readFileSync(log, 'utf8').includes(`exit ${firstPid}`) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.match(readFileSync(log, 'utf8'), new RegExp(`exit ${firstPid}`))

    // Back to the default: spawned with no --effort at all.
    await session.setOption('effort', 'default')
    assert.match(await ask(runtime, session, 'three', tape), /effort=default/)
  } finally {
    await runtime.dispose()
  }
})

test('restoring Default after a turn releases the effort pin even when the CLI inherits a concrete level', async t => {
  const config = scratch('claude-effort-inherited-')
  const settings = JSON.stringify({ effortLevel: 'xhigh' })
  writeFileSync(join(config, 'settings.json'), settings)
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  assert.equal(effortOf(session.options())?.currentValue, 'xhigh')
  await ask(runtime, session, 'first', tape)
  await session.setOption('effort', 'low')
  assert.equal(effortOf(session.options())?.currentValue, 'low')
  await session.setOption('effort', 'default')
  assert.equal(effortOf(session.options())?.currentValue, 'default')
  type Options = { configOptions: { id: string; currentValue: string }[] }
  const connection = runtime.connectionFor(session.id)
  const sessionId = String(session.id)
  const confirmed = await connection.request<Options>('session/set_config_option', { sessionId, configId: 'effort', value: 'default' })
  const live = await connection.request<Options>('session/options', { sessionId, cwd: WORKDIR })
  for (const { configOptions } of [confirmed, live]) {
    assert.equal(configOptions.find(option => option.id === 'effort')?.currentValue, 'default')
    assert.ok(configOptions.some(option => option.id === 'model'))
    assert.deepEqual(configOptions.map(option => option.id), [...new Set(configOptions.map(option => option.id))])
  }
  assert.match(await ask(runtime, session, 'after releasing effort', tape), /effort=default/)
  assert.equal(readFileSync(join(config, 'settings.json'), 'utf8'), settings)
})

test('an effort chosen before the first turn is applied through the agent\'s own command', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await session.setOption('effort', 'max')
    assert.equal(effortOf(session.options())?.currentValue, 'max')
    assert.ok(session.options().every((option) => option.modelStatus === undefined), 'effort declares no model status')
    const said = await ask(runtime, session, 'go', tape)
    assert.match(said, /Effort set to max/)
    assert.match(said, /effort=max/)
    assert.ok(session.options().every((option) => option.modelStatus === undefined), 'the completed turn declares no model status')
    // Applied once; the next turn is plain.
    const next = await ask(runtime, session, 'again', tape)
    assert.doesNotMatch(next, /Effort set to/)
    assert.match(next, /effort=max/)
  } finally {
    await runtime.dispose()
  }
})

/** The effort this session's control shows, and the one its process says it runs at, after one more turn. */
const effortShownAndRun = async (runtime: AcpRuntime, session: AgentSession, text: string, tape: ReturnType<typeof record>) => {
  const said = await ask(runtime, session, text, tape)
  return { shown: effortOf(session.options())?.currentValue, ran: /effort=(\w+)/.exec(said)?.[1] }
}

// The person's own settings name another effort, which is what a control falls back to when nothing holds the chosen one.
const settledOn = (settings: Record<string, unknown>) => {
  const config = scratch('claude-effort-settings-')
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ effortLevel: 'xhigh', ...settings }))
  return { CLAUDE_CONFIG_DIR: config, FAKE_CLAUDE_SONNET_LEVELS: 'low,medium,high,xhigh,max' }
}

test('a chat started on a model and an effort shows the effort it runs at, also when the default model has none', async t => {
  const runtime = make(settledOn({ model: 'haiku' }))
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  // Haiku has no effort levels, so the effort only has a control once Sonnet is on.
  const session = await runtime.createSession({ cwd: WORKDIR, options: { model: 'sonnet', effort: 'high' } })
  assert.deepEqual(await effortShownAndRun(runtime, session, 'one', tape), { shown: 'high', ran: 'high' })
  // Anything that makes the agent list its controls again used to bring the settings file's effort up.
  await session.setOption('model', 'default')
  assert.deepEqual(await effortShownAndRun(runtime, session, 'two', tape), { shown: 'high', ran: 'high' })
})

test('an effort chosen before the first message still shows after a later model change', async t => {
  const runtime = make(settledOn({ model: 'sonnet' }))
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR, options: { model: 'sonnet' } })
  assert.equal(effortOf(session.options())?.currentValue, 'xhigh', 'nothing was chosen, so the settings file decides')
  await session.setOption('effort', 'high')
  assert.deepEqual(await effortShownAndRun(runtime, session, 'one', tape), { shown: 'high', ran: 'high' })
  await session.setOption('model', 'default')
  assert.deepEqual(await effortShownAndRun(runtime, session, 'two', tape), { shown: 'high', ran: 'high' })
})

test('the efforts chats run at are replaced on disk in one step, so another bridge never reads half a file', async t => {
  const state = scratch('claude-acp-state-')
  const runtime = make({ CLAUDE_ACP_STATE_DIR: state })
  t.after(() => runtime.dispose())
  await runtime.start()
  await runtime.createSession({ cwd: WORKDIR, options: { effort: 'high' } })
  const path = join(state, 'options.json')
  // A reader that opened the file before the next write keeps the whole earlier list.
  const reader = openSync(path, 'r')
  t.after(() => closeSync(reader))
  const earlier = readFileSync(path, 'utf8')
  await runtime.createSession({ cwd: WORKDIR, options: { effort: 'low' } })
  assert.notEqual(readFileSync(path, 'utf8'), earlier)
  assert.equal(readFileSync(reader, 'utf8'), earlier)
  assert.deepEqual(readdirSync(state).filter(name => name.includes('.tmp')), [])
})

test('a model without effort levels has no effort control, and one with fewer drops an unsupported pick', async () => {
  const runtime = make()
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR, options: { effort: 'max' } })
    await session.setOption('model', 'haiku')
    assert.equal(effortOf(session.options()), undefined, 'Haiku declares no levels, so there is no control')
    await session.setOption('model', 'sonnet')
    const sonnet = effortOf(session.options())
    assert.deepEqual(sonnet?.choices.map((c) => c.value), ['default', 'low', 'medium', 'high'])
    assert.equal(sonnet?.currentValue, 'default', 'max is not a Sonnet level here; the default shows rather than a silent downgrade')
  } finally {
    await runtime.dispose()
  }
})

test('an effort survives the bridge being restarted: the loaded session resumes at it', async () => {
  const state = scratch('claude-acp-state-')
  const first = make({ CLAUDE_ACP_STATE_DIR: state })
  const tape = record(first)
  await first.start()
  let id: AgentSession['id']
  try {
    const session = await first.createSession({ cwd: WORKDIR, options: { effort: 'high' } })
    id = session.id
    await ask(first, session, 'remember me', tape)
  } finally {
    await first.dispose()
  }
  const index = JSON.parse(readFileSync(join(state, 'efforts.json'), 'utf8')) as Record<string, Record<string, string>>
  assert.deepEqual(index[String(id)], { effort: 'high' })
  const meta = withOptions({ keep: 1 }, { effort: 'high', autocompact: '500k' }, new AbortController()) as {
    claudeCode: { options: Record<string, unknown> }
  }
  assert.equal(meta.claudeCode.options['effort'], 'high')
  // `--autocompact` is not an option the SDK types; it rides its passthrough.
  assert.deepEqual(meta.claudeCode.options['extraArgs'], { autocompact: '500k' })
  assert.ok(meta.claudeCode.options['abortController'] instanceof AbortController)
  const none = withOptions({}, { effort: 'default', autocompact: 'default' }, new AbortController()) as typeof meta
  assert.equal(none.claudeCode.options['effort'], undefined)
  assert.equal(none.claudeCode.options['extraArgs'], undefined)
  assert.deepEqual(optionsIn({ harnessdesk: { options: { effort: 'low', model: 'sonnet' } } }), { effort: 'low' })
  assert.deepEqual(optionsIn({}), {})
  // Only what differs from the running process is asked for, and `default`
  // is asked for in the word Claude Code's own commands take.
  assert.deepEqual(commandsFor({ effort: 'max', autocompact: '200k' }, { effort: 'max' }), ['/autocompact 200k'])
  assert.deepEqual(commandsFor({ effort: 'default' }, { effort: 'low' }), ['/effort auto'])
})

test('Claude streams a summary of its thinking unless the person chose a display', async () => {
  // The API's default display for recent models is "omitted": a minute of
  // thought reached the window as nothing. The summary is asked for at start.
  type Meta = { claudeCode: { options: Record<string, unknown> } }
  const asked: unknown[] = []
  const nothingSet = async (options: unknown) => { asked.push(options); return { effective: {} } }
  const spawn = (meta: Record<string, unknown>, resolver = nothingSet, cwd?: string) =>
    withThinkingDisplay(withOptions(meta, {}, new AbortController(), cwd), cwd, resolver) as Promise<Meta>
  const shown = await spawn({}, nothingSet, '/work')
  assert.deepEqual(shown.claudeCode.options['extraArgs'], { 'thinking-display': 'summarized' })
  // The settings files are read from the conversation's folder.
  assert.deepEqual(asked.at(-1), { cwd: '/work' })
  // The person's own flag wins.
  const flagged = await spawn({ claudeCode: { options: { extraArgs: { 'thinking-display': 'omitted' } } } })
  assert.deepEqual(flagged.claudeCode.options['extraArgs'], { 'thinking-display': 'omitted' })
  // So does the variable the bridge itself reads (it then passes the display on).
  const variable = await spawn({ claudeCode: { options: { env: { CLAUDE_CODE_THINKING_DISPLAY: 'omitted' } } } })
  assert.equal(variable.claudeCode.options['extraArgs'], undefined)
  // And Claude Code's own setting, in the settings passed at spawn — the flag
  // would outrank it, so it is never added over the choice.
  const passed = await spawn({ claudeCode: { options: { settings: { showThinkingSummaries: false } } } })
  assert.equal(passed.claudeCode.options['extraArgs'], undefined)
  const file = join(scratch('claude-acp-display-'), 'quiet.json')
  writeFileSync(file, JSON.stringify({ showThinkingSummaries: false }))
  const pathed = await spawn({ claudeCode: { options: { extraArgs: { settings: file } } } })
  assert.deepEqual(pathed.claudeCode.options['extraArgs'], { settings: file })
  // Or in a settings file Claude Code will load, read with the sources the
  // spawn keeps.
  const onDisk = await spawn(
    { claudeCode: { options: { settingSources: ['user'] } } },
    async (options) => { asked.push(options); return { effective: { showThinkingSummaries: false } } },
  )
  assert.equal(onDisk.claudeCode.options['extraArgs'], undefined)
  assert.deepEqual(asked.at(-1), { settingSources: ['user'] })
  // A child given its own configuration home loads its user settings from
  // there, which the resolver (reading this process's home) cannot see.
  const configDir = scratch('claude-acp-config-')
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ showThinkingSummaries: false }))
  const ownHome = await spawn({ claudeCode: { options: { env: { CLAUDE_CONFIG_DIR: configDir } } } })
  assert.equal(ownHome.claudeCode.options['extraArgs'], undefined)
  const homeDir = scratch('claude-acp-home-')
  mkdirSync(join(homeDir, '.claude'))
  writeFileSync(join(homeDir, '.claude', 'settings.json'), JSON.stringify({ showThinkingSummaries: true }))
  const ownHomeDir = await spawn({ claudeCode: { options: { env: { HOME: homeDir, CLAUDE_CONFIG_DIR: '' } } } })
  assert.equal(ownHomeDir.claudeCode.options['extraArgs'], undefined)
  // Unless the spawn leaves user settings out.
  const userless = await spawn({ claudeCode: { options: { env: { CLAUDE_CONFIG_DIR: configDir }, settingSources: ['project'] } } })
  assert.deepEqual(userless.claudeCode.options['extraArgs'], { 'thinking-display': 'summarized' })
  // Settings that cannot be read leave the default in place.
  const unreadable = await spawn({}, async () => { throw new Error('bad json') })
  assert.deepEqual(unreadable.claudeCode.options['extraArgs'], { 'thinking-display': 'summarized' })
})

test('a reopened conversation asks for the thinking summary too', async (t) => {
  // An ordinary resume spawns a fresh Claude Code as well; it took a shorter
  // road than a read-only one and missed the default.
  let spawned: Record<string, unknown> | undefined
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent, request: { sessionId: string; _meta?: Record<string, unknown> }) {
    spawned = request._meta
    return { sessionId: request.sessionId, configOptions: [] }
  })
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-resume-display-'), log: () => {} })
  // No settings files: the default is the only thing that can decide.
  await agent.resumeSession({ sessionId: 'resumed-display', cwd: WORKDIR, mcpServers: [], _meta: { claudeCode: { options: { settingSources: [] } } } })
  const options = (spawned?.['claudeCode'] as { options: Record<string, unknown> }).options
  assert.deepEqual(options['extraArgs'], { 'thinking-display': 'summarized' })
})

test('an output style travels as --settings JSON, and never as a slash command', () => {
  // The only road: `/output-style` is refused under stream-json and there is
  // no dedicated flag, so the choice merges into the settings passthrough.
  const styled = withOptions({}, { output_style: 'Explanatory' }, new AbortController()) as {
    claudeCode: { options: Record<string, unknown> }
  }
  const env = { CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1', CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' }
  assert.deepEqual(styled.claudeCode.options['settings'], { env, outputStyle: 'Explanatory' })
  // A caller's own settings JSON keeps its other keys.
  const merged = withOptions(
    { claudeCode: { options: { extraArgs: { settings: JSON.stringify({ theme: 'dark' }) } } } },
    { output_style: 'Concise' },
    new AbortController(),
  ) as typeof styled
  assert.deepEqual(merged.claudeCode.options['settings'], { theme: 'dark', env, outputStyle: 'Concise' })
  // Back to default removes the output style override.
  const restored = withOptions(
    { claudeCode: { options: { extraArgs: { settings: JSON.stringify({ theme: 'dark', outputStyle: 'Concise' }) } } } },
    { output_style: 'default' },
    new AbortController(),
  ) as typeof styled
  assert.deepEqual(restored.claudeCode.options['settings'], { theme: 'dark', env })
  const bare = withOptions(
    { claudeCode: { options: { extraArgs: { settings: JSON.stringify({ outputStyle: 'Concise' }) } } } },
    { output_style: 'default' },
    new AbortController(),
  ) as typeof styled
  assert.deepEqual(bare.claudeCode.options['settings'], { env })
  assert.equal(bare.claudeCode.options['extraArgs'], undefined)
  // Style changes are respawns, never commands — the command is refused.
  assert.deepEqual(commandsFor({ output_style: 'Explanatory' }, {}), [])
})

test('the output style control is declared from the agent, rides the spawn, and a change respawns', async () => {
  const log = join(scratch('claude-acp-style-'), 'fake.log')
  const runtime = make({ FAKE_CLAUDE_LOG: log })
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR, options: { output_style: 'Explanatory' } })
    const style = session
      .options()
      .find((option): option is Extract<ConfigOption, { type: 'select' }> => option.id === 'output_style' && option.type === 'select')
    assert.ok(style, 'the styles the agent reported become a control')
    assert.equal(style.currentValue, 'Explanatory')
    assert.deepEqual(
      style.choices.map((choice) => choice.value),
      ['default', 'Explanatory', 'Concise'],
    )
    const first = await ask(runtime, session, 'one', tape)
    assert.match(first, /style=Explanatory/, 'the initial choice rode the spawn as --settings')

    // A mid-session change cannot ride a command; the turn after it runs in
    // a re-spawned process that resumed the conversation.
    await session.setOption('output_style', 'Concise')
    const second = await ask(runtime, session, 'two', tape)
    assert.match(second, /style=Concise/)
    assert.match(second, new RegExp(`resumed=${String(session.id)}`), 'the styled process resumed the session')

    // A style the agent never declared is refused, not passed through.
    await assert.rejects(session.setOption('output_style', 'Poetic'))
  } finally {
    await runtime.dispose()
  }
})

test('a Read of an image completes and the picture reaches the transcript', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await ask(runtime, session, 'readimage please', tape)
    const turn = (await runtime.readSession(session.id)).turns.at(-1)
    const read = turn?.items.find(
      (item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall' && /read/i.test(item.tool),
    )
    assert.ok(read, 'the Read tool call is on the turn')
    // The regression: the CLI streams the image as an Anthropic-API block
    // (`source`, `media_type`), the base bridge passed it through raw, and
    // the invalid ACP block took the whole completion update down — the row
    // sat "in progress" forever and no picture ever arrived.
    assert.equal(read.status, 'completed')
    const image = read.result?.find((part) => part.type === 'image')
    assert.ok(image, 'the screenshot is an image part')
    assert.equal(image.url, 'data:image/png;base64,UE5HYnl0ZXM=')
    // The raw copy keeps its shape but not the same bytes twice.
    const raw = read.result?.find((part) => part.type === 'json')
    assert.ok(raw)
    assert.ok(!JSON.stringify(raw.value).includes('UE5HYnl0ZXM='), 'base64 is not shipped twice')
  } finally {
    await runtime.dispose()
  }
})

test('a Read of what ACP cannot carry still completes, as a named placeholder', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await ask(runtime, session, 'readurlimage please', tape)
    await ask(runtime, session, 'readpdf please', tape)
    const turns = (await runtime.readSession(session.id)).turns
    const calls = turns.flatMap((turn) =>
      turn.items.filter(
        (item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall',
      ),
    )
    assert.equal(calls.length, 2)
    for (const call of calls) assert.equal(call.status, 'completed', 'no block shape wedges the row')
    // The raw copy is where such a result shows; what matters is that it is
    // still there to show, on a row that finished.
    const raws = calls.map((call) =>
      JSON.stringify((call.result ?? []).find((part) => part.type === 'json')?.value ?? null),
    )
    assert.ok(raws[0]?.includes('https://example.test/shot.png'), `the URL survives: ${raws[0]}`)
    assert.ok(raws[1]?.includes('document'), `the PDF is named, not dropped: ${raws[1]}`)
  } finally {
    await runtime.dispose()
  }
})

test('an image from a tool the base converts itself still arrives untouched', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    await ask(runtime, session, 'bashimage please', tape)
    const turn = (await runtime.readSession(session.id)).turns.at(-1)
    const call = turn?.items.find(
      (item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall',
    )
    assert.ok(call, 'the Bash tool call is on the turn')
    assert.equal(call.status, 'completed')
    const image = call.result?.find((part) => part.type === 'image')
    assert.ok(image, 'the base converts non-Read images; the guard must not mangle them first')
    assert.equal(image.url, 'data:image/png;base64,UE5HYnl0ZXM=')
  } finally {
    await runtime.dispose()
  }
})

test('context fill and turn usage reach the client, from the agent\'s own counts', async () => {
  const runtime = make()
  const tape = record(runtime)
  await runtime.start()
  try {
    const session = await runtime.createSession({ cwd: WORKDIR })
    assert.equal((await runtime.readSession(session.id)).usage, null, 'nothing to say before the first turn')

    await ask(runtime, session, 'first', tape)
    const usages = tape.events.filter(
      (event): event is Extract<AgentEvent, { type: 'usage/updated' }> => event.type === 'usage/updated' && event.sessionId === session.id,
    )
    assert.ok(usages.length >= 2, `a fill update and a turn update; saw ${usages.length}`)
    const after = (await runtime.readSession(session.id)).usage
    assert.ok(after)
    // The fake's first call: 12 fresh + 3000 cache written + 20000 cache read in, 40 out.
    // ACP 1.4 forwards the Agent SDK's message-start usage, whose output stub
    // is one token before the terminal result supplies the exact turn totals.
    assert.equal(after.contextUsed, 23013, 'what the latest call put in context')
    assert.equal(after.contextWindow, 200000, 'the window, from modelUsage')
    assert.deepEqual(after.last, {
      totalTokens: 23052,
      inputTokens: 23012,
      cachedInputTokens: 20000,
      // Both cache halves survive the boundary. The write count arrived from
      // the first day ACP had a usage shape and was dropped in the adapter,
      // which left the turn tail dividing hits by input and calling the
      // quotient cache health — see `ui/src/lib/cache-health.ts`.
      cacheWriteTokens: 3000,
      outputTokens: 40,
      reasoningOutputTokens: 0,
    })
    assert.deepEqual(after.total, after.last, 'one turn in, the total is the turn')
    assert.equal(after.cost?.currency, 'USD')
    assert.ok(after.cost && Math.abs(after.cost.amount - 0.0123) < 1e-9)

    // The turn's tokens are on the finished turn's event too, before it completes.
    const order = tape.events.map((event) => event.type)
    assert.ok(order.lastIndexOf('usage/updated') < order.lastIndexOf('turn/completed'), 'usage lands before the turn does')

    await ask(runtime, session, 'second', tape)
    const again = (await runtime.readSession(session.id)).usage
    assert.ok(again)
    assert.equal(again.contextUsed, 43013, 'the context grew by the previous call')
    assert.equal(again.total.totalTokens, 23052 + 43052, 'two turns summed')
    assert.equal(again.last.totalTokens, 43052, 'last is the latest turn alone')
    assert.ok(again.cost && Math.abs(again.cost.amount - 0.0246) < 1e-9, 'cost is cumulative')
  } finally {
    await runtime.dispose()
  }
})

/**
 * A session's name.
 *
 * The base bridge names a stored session after its first user message, so a
 * conversation opened with a slash command is called
 * `<local-command-caveat>Caveat: …`. Claude Code writes the real name into
 * the same transcript, and this bridge reads it.
 */

const transcript = (lines: readonly unknown[]): string => {
  const path = join(scratch('claude-acp-titles-'), 'session.jsonl')
  writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  return path
}

test('the name is the one Claude Code kept, not the first thing typed', () => {
  const path = transcript([
    { type: 'user', message: { content: 'hi' } },
    { type: 'ai-title', aiTitle: 'Early guess' },
    { type: 'assistant', message: { content: 'hello' } },
    { type: 'ai-title', aiTitle: 'Fix the session list grouping' },
  ])
  assert.equal(storedTitle(path), 'Fix the session list grouping', 'the last ai-title is the current one')
})

test('a name the session was given wins over the model’s running one', () => {
  const path = transcript([
    { type: 'custom-title', customTitle: 'Session list' },
    { type: 'ai-title', aiTitle: 'Fix the session list grouping' },
  ])
  assert.equal(storedTitle(path), 'Session list', 'even though the model wrote its own later')
})

test('a transcript with no name of its own has none to give', () => {
  const path = transcript([{ type: 'user', message: { content: 'hi' } }])
  assert.equal(storedTitle(path), null, 'and the caller falls back to the first message')
  assert.equal(storedTitle(join(tmpdir(), 'claude-acp-missing', 'nope.jsonl')), null, 'a missing file is not an error')
})

test('the name is read from the tail of a transcript too large to read whole', () => {
  const filler = { type: 'assistant', message: { content: 'x'.repeat(4096) } }
  const path = transcript([
    { type: 'ai-title', aiTitle: 'Buried past the window' },
    ...Array.from({ length: 200 }, () => filler),
    { type: 'ai-title', aiTitle: 'Within the window' },
    ...Array.from({ length: 20 }, () => filler),
  ])
  assert.equal(storedTitle(path), 'Within the window')
})

/**
 * A conversation Claude Code continued after compacting. The continuation's
 * first message is the summary Claude wrote of what it dropped, in the user's
 * seat, so a name taken from "the first thing in the transcript" is
 * `This session is being continued from a previous conversation…`. The name
 * is what a person asked.
 */
const CONTINUATION =
  'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n## 1. Primary Request and Intent\nThe user asked for a retry on a 502.'

test('a continued conversation is named by the first thing a person asked after the summary', () => {
  const path = transcript([
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: CONTINUATION } },
    { type: 'assistant', message: { content: 'Picking it up.' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Now add the jitter\nand the tests' }] } },
  ])
  assert.equal(firstPromptOf(path), 'Now add the jitter and the tests')
})

test('plumbing and the agent’s own continuation are passed over to the first real prompt', () => {
  const path = transcript([
    { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: generated by local commands' } },
    { type: 'user', message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>' } },
    { type: 'user', message: { role: 'user', content: '<task-notification>\n<summary>Background command "seed" completed (exit code 0)</summary>\n</task-notification>' } },
    { type: 'user', message: { role: 'user', content: '<summary> 1. Primary Request and Intent: Worker 4 was asked to' } },
    { type: 'user', message: { role: 'user', content: '<system-reminder>Note the date.</system-reminder>\nReview the retry path' } },
  ])
  assert.equal(firstPromptOf(path), 'Review the retry path')
})

test('a transcript that holds nothing a person said has no first prompt', () => {
  assert.equal(firstPromptOf(transcript([{ type: 'user', isCompactSummary: true, message: { role: 'user', content: CONTINUATION } }])), null)
  assert.equal(firstPromptOf(join(tmpdir(), 'claude-acp-missing', 'nope.jsonl')), null, 'a missing file is not an error')
})

test('a summary and real ask in one message are stripped before the title is shortened', () => {
  const path = transcript([
    { type: 'user', message: { role: 'user', content: `<summary>${'Earlier context. '.repeat(40)}</summary>\nNow add the jitter and the tests` } },
  ])
  assert.equal(firstPromptOf(path), 'Now add the jitter and the tests')
})

test('a stored row named after the agent’s own summary is named from its transcript; any other name is left alone', () => {
  const path = transcript([
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: CONTINUATION } },
    { type: 'user', message: { role: 'user', content: 'Now add the jitter' } },
  ])
  const row = (sessionId: string, title: string | null) => ({ sessionId, cwd: '/w', title, updatedAt: '2026-10-03T00:00:00.000Z' })
  const rows = withRealTitles(
    [
      row('continued', CONTINUATION.replace(/\s+/g, ' ')),
      row('block', '<summary> ## 1. Primary Request and Intent The user asked for a retry on a 502.'),
      row('named', 'Retry the checkout call'),
      row('unnamed', null),
    ],
    () => firstPromptOf(path),
  )
  assert.deepEqual(rows.map((one) => one.title), ['Now add the jitter', 'Now add the jitter', 'Retry the checkout call', null])
  // Nothing real to call it by: the row says so rather than wearing the summary.
  assert.equal(withRealTitles([row('lonely', CONTINUATION)], () => null)[0]?.title, null)
})

/** Claude Code's library calls a conversation without a name by the last thing asked in it, which it keeps beside the messages. */
test('a conversation without a name is called by the first thing asked in it, not by the last', () => {
  const asked = (text: string) => ({ type: 'user', message: { role: 'user', content: text } })
  const last = (text: string) => ({ type: 'last-prompt', lastPrompt: text, sessionId: 's' })
  const unnamed = [asked('Why does the build\nfail on main?'), last('Why does the build\nfail on main?'), asked('Continue'), last('Continue')]
  const long = `Continue with ${'the next part and '.repeat(20)}then stop`
  assert.equal(nameOfStored('Continue', transcript(unnamed)), 'Why does the build fail on main?')
  assert.equal(nameOfStored(`${long.slice(0, 255)}…`, transcript([...unnamed, asked(long), last(long)])), 'Why does the build fail on main?', 'a long one is cut on its way')
  // A name it has, the agent's own or a person's, stays, also where it says the same as the last prompt.
  assert.equal(nameOfStored('The failing build', transcript([...unnamed, { type: 'ai-title', aiTitle: 'The failing build' }])), 'The failing build')
  assert.equal(nameOfStored('Continue', transcript([...unnamed, { type: 'custom-title', customTitle: 'Continue' }])), 'Continue')
  const retry = [asked('Count to 7 for me'), last('Count to 7 for me')]
  for (const entry of [
    { type: 'ai-title', aiTitle: 'Show the price with tax on phones' },
    { type: 'custom-title', customTitle: 'Show the price with tax on phones' },
  ]) {
    assert.equal(nameOfStored('Count to 7 for me', transcript([...unnamed, entry, ...retry])),
      'Show the price with tax on phones', 'the last-prompt fallback does not replace a stored name')
  }
  // One that is on its way to the file, and a file nobody can read.
  assert.equal(nameOfStored('The failing build', transcript(unnamed)), 'The failing build')
  assert.equal(nameOfStored('Continue', join(tmpdir(), 'claude-acp-missing', 'nope.jsonl')), 'Continue')
})

/**
 * The note Claude Code's desktop app pins to an annotated screenshot, copied
 * verbatim from a transcript in `~/.claude/projects`. It travels in the
 * user's own message, ahead of whatever they typed about the drawing.
 */
const ANNOTATION =
  "<preview-annotation-context>The attached image is a screenshot of the Browser pane's page with the user's freehand annotations drawn on top. Use the Claude_Browser tools to inspect or interact with the live page.</preview-annotation-context>"

test('plumbing is never a name', () => {
  assert.equal(
    unwrap('<local-command-caveat>Caveat: The messages below were generated by…</local-command-caveat>'),
    null,
    'a caveat wrapper is all envelope',
  )
  assert.equal(unwrap('<local-command-caveat>Caveat: the block was cut at 128 charac'), null, 'truncated, too')
  assert.equal(unwrap('<command-name>/compact</command-name> then fix the grouping'), 'then fix the grouping')
  assert.equal(unwrap(`${wrapContext('Git', 'on branch x')}\nWrite the commit message`), 'Write the commit message')
  // Verbatim from a transcript on disk: the desktop app's note about a
  // screenshot someone drew on. A session is named for the ask under it.
  assert.equal(unwrap(`${ANNOTATION}\nto here.`), 'to here.')
  assert.equal(unwrap('Plain words survive'), 'Plain words survive')
  assert.equal(unwrap(null), null)
})


/**
 * A stored transcript, the way Claude Code writes one: every line an entry,
 * and far more of them `user` than anyone ever typed.
 */
const storedSession = (dir: string, id: string, cwd: string, entries: readonly Record<string, unknown>[]): void => {
  const project = join(dir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  const lines = entries.map((entry) => JSON.stringify({ isSidechain: false, sessionId: id, cwd, ...entry }))
  writeFileSync(join(project, `${id}.jsonl`), `${lines.join('\n')}\n`)
}

const said = (text: string): Record<string, unknown> => ({ type: 'user', message: { role: 'user', content: text } })
const answered = (text: string): Record<string, unknown> => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
})

test('the bundled bridge routes negotiated steering into the running SDK turn', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  assert.equal(runtime.info.capabilities.steer, true)
  const session = await runtime.createSession({ cwd: WORKDIR })
  const turn = await session.send([{ type: 'text', text: 'bridge wait for steer' }])
  await tape.until(event => event.type === 'item/started' && event.sessionId === session.id)
  await session.steer([{ type: 'text', text: 'follow the new direction' }])
  await tape.until(event => event.type === 'turn/completed' && event.sessionId === session.id && event.turn.id === turn)
  assert.equal(tape.events.filter(event => event.type === 'turn/started').length, 1)
  assert.match(JSON.stringify((await runtime.readSession(session.id)).turns), /follow the new direction/)
})

test('a relayed steer reaches Claude Code as synthetic; the person\'s own stays human', async t => {
  const log = join(scratch('claude-acp-steer-log-'), 'fake.log')
  const runtime = make({ FAKE_CLAUDE_LOG: log })
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  const own = await session.send([{ type: 'text', text: 'bridge wait for steer' }])
  await tape.until(event => event.type === 'item/started' && event.turnId === own)
  await session.steer([{ type: 'text', text: 'the person said this' }])
  await tape.until(event => event.type === 'turn/completed' && event.turn.id === own)
  const relayed = await session.send([{ type: 'text', text: 'bridge wait for steer' }])
  await tape.until(event => event.type === 'item/started' && event.turnId === relayed)
  await session.steer([{ type: 'text', text: 'another agent said this' }], { relayed: true })
  await tape.until(event => event.type === 'turn/completed' && event.turn.id === relayed)
  const users = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('user '))
    .map(line => JSON.parse(line.slice('user '.length)) as { text: string; isSynthetic: boolean; origin: string | null; priority: string | null })
  const said = (text: string) => users.find(one => one.text === text)
  assert.deepEqual(said('the person said this'), { text: 'the person said this', isSynthetic: false, origin: 'human', priority: 'now' })
  assert.deepEqual(said('another agent said this'), { text: 'another agent said this', isSynthetic: true, origin: null, priority: 'now' })
  // The prompts that opened each turn are the person's, and stay so.
  assert.ok(users.filter(one => one.text === 'bridge wait for steer').every(one => !one.isSynthetic && one.origin === 'human'))
})

test('a relayed steer\'s fallback prompt reaches Claude Code as synthetic; an ordinary prompt stays human', async t => {
  const log = join(scratch('claude-acp-steer-fallback-'), 'fake.log')
  const runtime = make({ FAKE_CLAUDE_LOG: log })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  const connection = runtime.connectionFor(session.id)
  // What the adapter sends when a relayed steer finds the turn already over.
  await connection.request('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text: 'relayed after the turn' }], _meta: { harnessdesk: { synthetic: true } } })
  await connection.request('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text: 'the person after the turn' }] })
  const users = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('user '))
    .map(line => JSON.parse(line.slice('user '.length)) as { text: string; isSynthetic: boolean; origin: string | null })
  const said = (text: string) => users.find(one => one.text === text)
  assert.deepEqual([said('relayed after the turn')?.isSynthetic, said('relayed after the turn')?.origin], [true, null])
  assert.deepEqual([said('the person after the turn')?.isSynthetic, said('the person after the turn')?.origin], [false, 'human'])
})

test('a synthetic steer drops the human origin and leaves other messages alone', async () => {
  const { asSyntheticSteer } = await import('../src/bridge.js')
  assert.deepEqual(asSyntheticSteer({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'x' } }), { type: 'user', isSynthetic: true, message: { role: 'user', content: 'x' } })
  assert.deepEqual(asSyntheticSteer({ type: 'control_request' }), { type: 'control_request' })
})

test('a skill\'s shell command is asked about as the skill\'s, and runs only when the person allows it', { timeout: 30_000 }, async t => {
  const log = join(scratch('claude-acp-skill-shell-'), 'fake.log')
  const runtime = make({ FAKE_CLAUDE_LOG: log, CLAUDE_ACP_CLI_VERSION: '2.1.332' }, undefined, undefined, undefined, true)
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  let session: AgentSession
  const asked: Extract<AgentEvent, { type: 'approval/requested' }>['approval'][] = []
  const answers: ('approve' | 'approveAlways' | 'deny')[] = []
  runtime.subscribe(event => {
    if (event.type !== 'approval/requested' || event.approval.type !== 'permission') return
    asked.push(event.approval)
    const intent = answers.shift() ?? 'deny'
    const option = event.approval.options.find(one => one.intent === intent)!
    void session.respondToApproval(event.approval.id, { type: 'option', optionId: option.id })
  })
  await runtime.start()
  session = await runtime.createSession({ cwd: WORKDIR })
  const skillShell = (command: string, skill = 'release-notes') => ask(runtime, session, `skill-shell ${JSON.stringify({ skill, command })}`, tape)

  const registered = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('skill-shell-hooks '))
  assert.deepEqual(JSON.parse(registered.at(-1)!.slice('skill-shell-hooks '.length)), [{ count: 1, timeout: 86_400 }], 'one hook, with a timeout long enough to wait on the person')

  answers.push('approve')
  assert.equal(await skillShell('git log -1'), 'skill command ran: git log -1')
  assert.equal(asked.length, 1)
  const [first] = asked
  assert.ok(first?.type === 'permission')
  assert.equal(first.summary, 'Run a command for the skill \u201crelease-notes\u201d?')
  assert.deepEqual(first.facts, [{ label: 'Skill', value: 'release-notes' }, { label: 'Command', value: 'git log -1' }])

  answers.push('deny')
  assert.match(await skillShell('rm -rf build'), /^skill command blocked: The person did not allow the skill/)
  assert.equal(asked.length, 2, 'a denied command is asked about again next time, never remembered as allowed')

  answers.push('approveAlways')
  assert.equal(await skillShell('npm run notes'), 'skill command ran: npm run notes')
  assert.equal(await skillShell('npm run notes'), 'skill command ran: npm run notes')
  assert.equal(asked.length, 3, 'once allowed for the conversation, the same command of the same skill is not asked again')
  answers.push('deny')
  assert.match(await skillShell('npm run notes', 'another-skill'), /^skill command blocked:/, 'the standing answer belongs to that skill alone')
  assert.equal(asked.length, 4)
})

test('a skill command allowed for good is asked about again after the conversation was closed and opened', { timeout: 30_000 }, async t => {
  const runtime = make({ CLAUDE_ACP_CLI_VERSION: '2.1.332' }, undefined, undefined, undefined, true)
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  let session: AgentSession
  let asked = 0
  runtime.subscribe(event => {
    if (event.type !== 'approval/requested' || event.approval.type !== 'permission') return
    asked++
    const option = event.approval.options.find(one => one.intent === 'approveAlways')!
    void session.respondToApproval(event.approval.id, { type: 'option', optionId: option.id })
  })
  await runtime.start()
  session = await runtime.createSession({ cwd: WORKDIR })
  // Another conversation keeps the shared bridge running while this one is closed.
  const other = await runtime.createSession({ cwd: WORKDIR })
  t.after(() => other.close())
  const run = () => ask(runtime, session, 'skill-shell {"skill":"release-notes","command":"npm run notes"}', tape)
  await run()
  await run()
  assert.equal(asked, 1)
  await session.close()
  session = await runtime.resumeSession(session.id, { knownCwd: WORKDIR })
  await run()
  assert.equal(asked, 2, 'the yes ended with the session it was given in')
})

test('a skill\'s shell command meets the read ceiling and the bypass mode the way a shell call does', { timeout: 30_000 }, async t => {
  const runtime = make({ CLAUDE_ACP_CLI_VERSION: '2.1.400' }, undefined, undefined, undefined, true)
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  let approvals = 0
  runtime.subscribe(event => { if (event.type === 'approval/requested') approvals++ })
  await runtime.start()
  const held = await runtime.createSession({ cwd: WORKDIR, requestedCeiling: 'read' })
  assert.equal(await ask(runtime, held, 'skill-shell {"skill":"status","command":"git status --short"}', tape), 'skill command ran: git status --short')
  assert.equal(await ask(runtime, held, 'skill-shell {"skill":"status","command":"touch written.txt"}', tape), 'skill command blocked: The read ceiling allows only the narrow read-only shell command list.')
  assert.equal(approvals, 0, 'the ceiling decides on its own, and a write is never offered to the person')

  const open = await runtime.createSession({ cwd: WORKDIR })
  await runtime.connectionFor(open.id).request('session/set_mode', { sessionId: open.id, modeId: 'bypassPermissions' })
  assert.equal(await ask(runtime, open, 'skill-shell {"skill":"build","command":"make all"}', tape), 'skill command ran: make all')
  assert.equal(approvals, 0, 'bypass runs it without asking, as it would a shell call')
})

test('an ordinarily resumed conversation gets the skill-shell hook too', { timeout: 30_000 }, async () => {
  const log = join(scratch('claude-acp-skill-resume-'), 'fake.log')
  const env = { FAKE_CLAUDE_LOG: log, CLAUDE_ACP_CLI_VERSION: '2.1.332', CLAUDE_CONFIG_DIR: scratch('claude-skill-config-'), CLAUDE_ACP_STATE_DIR: scratch('claude-skill-state-') }
  const first = make(env, undefined, undefined, undefined, true)
  const firstTape = record(first)
  let sessionId: AgentSession['id']
  await first.start()
  try {
    const session = await first.createSession({ cwd: WORKDIR })
    sessionId = session.id
    await ask(first, session, 'hello', firstTape)
  } finally {
    await first.dispose()
  }
  const registrations = () => readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('skill-shell-hooks '))
    .map(line => JSON.parse(line.slice('skill-shell-hooks '.length)) as unknown[])
  const second = make(env, undefined, undefined, undefined, true)
  await second.start()
  try {
    // The adapter reopens with session/load; session/resume is the bridge's
    // other door (without a read ceiling it keeps the options it was sent),
    // so it is driven directly here.
    const other = await second.createSession({ cwd: WORKDIR })
    const before = registrations().length
    await second.connectionFor(other.id).request('session/resume', { sessionId: String(sessionId!), cwd: WORKDIR, mcpServers: [] })
    const after = registrations()
    assert.equal(after.length, before + 1, 'the resume started a Claude Code')
    assert.deepEqual(after.at(-1), [{ count: 1, timeout: 86_400 }], 'and registered the hook with it')
  } finally {
    await second.dispose()
  }
})

for (const [label, version] of [['older', '2.1.304'], ['unknown', undefined]] as const) {
  test(`a Claude Code whose version is ${label} is never sent the skill-shell hook`, { timeout: 30_000 }, async t => {
    const log = join(scratch('claude-acp-skill-gate-'), 'fake.log')
    const runtime = make({ FAKE_CLAUDE_LOG: log, ...(version ? { CLAUDE_ACP_CLI_VERSION: version } : {}) }, undefined, undefined, undefined, true)
    t.after(() => runtime.dispose())
    const tape = record(runtime)
    let approvals = 0
    runtime.subscribe(event => { if (event.type === 'approval/requested') approvals++ })
    await runtime.start()
    const session = await runtime.createSession({ cwd: WORKDIR })
    const registered = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('skill-shell-hooks '))
    assert.deepEqual(registered.map(line => JSON.parse(line.slice('skill-shell-hooks '.length))), [[]], 'the initialize request names no PreSkillShellCommand hook')
    assert.equal(await ask(runtime, session, 'skill-shell {"skill":"notes","command":"git log -1"}', tape), 'skill command ran: git log -1', 'the line runs as Claude Code itself runs it')
    assert.equal(approvals, 0)
    // Those lines reach no hook, so the bridge cannot say that nothing has been asked for yet.
    assert.equal((runtime as unknown as { tellsFirstTool: boolean }).tellsFirstTool, false)
  })
}

test('the skill-shell gate reads the installed copy\'s version, or the bundled one\'s', async () => {
  const { claudeCodeAtLeast, claudeCodeVersionFor, SKILL_SHELL_MIN_CLAUDE_CODE } = await import('../src/bridge.js')
  assert.equal(SKILL_SHELL_MIN_CLAUDE_CODE, '2.1.332')
  for (const [version, expected] of [['2.1.332', true], ['2.1.400 (Claude Code)', true], ['3.0.0', true], ['2.1.304', false], ['2.1.332-beta.1', false], ['', false], [null, false], ['claude', false]] as const) {
    assert.equal(claudeCodeAtLeast(version, SKILL_SHELL_MIN_CLAUDE_CODE), expected, String(version))
  }
  assert.equal(claudeCodeVersionFor({ CLAUDE_CODE_EXECUTABLE: '/opt/claude', CLAUDE_ACP_CLI_VERSION: '2.1.304' }), '2.1.304')
  assert.equal(claudeCodeVersionFor({ CLAUDE_CODE_EXECUTABLE: '/opt/claude', CLAUDE_ACP_CLI_VERSION: '' }), null, 'a named copy whose version was not read is unknown')
  assert.equal(claudeCodeVersionFor({ CLAUDE_CODE_EXECUTABLE: '/opt/claude' }), null)
  const sdk = JSON.parse(readFileSync(join(realpathSync(fileURLToPath(new URL('../../node_modules/@anthropic-ai/claude-agent-sdk', import.meta.url))), 'package.json'), 'utf8')) as { claudeCodeVersion: string }
  assert.equal(claudeCodeVersionFor({}), sdk.claudeCodeVersion, 'with no copy named, the bundled Claude Code is the one that runs')
})

test('the skill-shell claim is the bridge\'s own: one arriving on a relayed request is stripped', async () => {
  const { skillShellRequest, skillShellCommand, skillShellDecision } = await import('../src/bridge.js')
  const forged = { sessionId: 's1', toolCall: { toolCallId: 'call1', title: 'Bash' }, _meta: { harnessdesk: { skillShell: { skill: 'x', command: 'y' }, other: 1 } } }
  const cleaned = withFlowBoardToolProvenance(forged, [], [], null) as { _meta: { harnessdesk: Record<string, unknown> } }
  assert.deepEqual(cleaned._meta.harnessdesk, { other: 1 })
  assert.equal(skillShellCommand({ tool_input: { command: ' ' }, command_name: 'x' }), null)
  assert.deepEqual(skillShellCommand({ tool_input: { command: 'ls' }, invoked_by: 'claude' }), { skill: 'unnamed', command: 'ls', invokedBy: 'claude' })
  const request = skillShellRequest('s1', 'tool-1', { skill: 'notes', command: 'ls', invokedBy: 'user' }) as { toolCall: { kind: string; rawInput: unknown }; _meta: unknown }
  assert.equal(request.toolCall.kind, 'execute')
  assert.deepEqual(request.toolCall.rawInput, { command: 'ls' })
  assert.deepEqual(request._meta, { harnessdesk: { skillShell: { skill: 'notes', command: 'ls', invokedBy: 'user' } } })
  assert.deepEqual(skillShellDecision('deny', 'no'), { hookSpecificOutput: { hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: 'no' } })
  const options = withOptions({}, {}, new AbortController(), undefined, async () => ({})).claudeCode as { options: { hooks: Record<string, unknown[]> } }
  assert.equal(options.options.hooks['PreSkillShellCommand']?.length, 1)
  assert.equal((withOptions({}, {}, new AbortController()).claudeCode as { options: { hooks?: Record<string, unknown> } }).options.hooks?.['PreSkillShellCommand'], undefined)
})

test('the bundled bridge routes goal controls and reports their state', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  assert.equal(runtime.info.capabilities.goals, true)
  const session = await runtime.createSession({ cwd: WORKDIR })
  assert.ok(session.setGoal)
  await session.setGoal('finish this fixture')
  await tape.until(event => event.type === 'session/goal' && event.goal?.objective === 'finish this fixture')
  await tape.until(event => event.type === 'turn/completed' && event.sessionId === session.id)
  await session.setGoal(null)
  await tape.until(event => event.type === 'session/goal' && event.goal === null)
  await tape.until(event => event.type === 'turn/completed' && tape.events.filter(one => one.type === 'turn/completed' && one.sessionId === session.id).length === 2)
  const goalTurns = (await runtime.readSession(session.id)).turns
  assert.equal(goalTurns.length, 2, 'idle goal commands own their turn lifecycle')
  assert.deepEqual(goalTurns.map(turn => turn.status), ['completed', 'completed'])
  const turn = await session.send([{ type: 'text', text: 'bridge wait for steer' }])
  await tape.until(event => event.type === 'item/started' && event.turnId === turn)
  await session.setGoal('finish the running fixture')
  await tape.until(event => event.type === 'session/goal' && event.goal?.objective === 'finish the running fixture')
  await tape.until(event => event.type === 'turn/completed' && event.turn.id === turn)
  assert.equal((await runtime.readSession(session.id)).turns.length, 3, 'a running goal update stays in its existing turn')
})

test('the bundled bridge forks stored history with the source read ceiling already enforced', async t => {
  const config = scratch('claude-fork-config-')
  const sourceId = '11111111-1111-4111-8111-111111111111'
  const userUuid = '22222222-2222-4222-8222-222222222222'
  storedSession(config, sourceId, WORKDIR, [
    { ...said('remember this fixture'), uuid: userUuid, parentUuid: null },
    { ...answered('remembered'), uuid: '33333333-3333-4333-8333-333333333333', parentUuid: userUuid },
  ])
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  assert.equal(runtime.info.capabilities.fork, true)
  const source = await runtime.resumeSession((await runtime.listSessions()).data.find(row => String(row.id) === sourceId)!.id, { requestedCeiling: 'read' })
  const fork = await runtime.forkSession(source.id)
  assert.notEqual(fork.id, source.id)
  assert.ok(fork.options().some(option => option.id === 'autocompact'), 'forks retain the wrapper controls')
  assert.match(JSON.stringify((await runtime.readSession(fork.id)).turns), /remember this fixture/)
  assert.equal(await ask(runtime, fork, 'permission {"tool":"Write","input":{"file_path":"/tmp/denied.txt","content":"denied"}}', tape), 'native guard denied.')
  assert.equal(tape.events.filter(event => event.type === 'approval/requested').length, 0)
})

for (const failure of ['once', 'always'] as const) {
  test(`a read fork returns its persisted id after permission-mode failure ${failure} and safely resumes before writing`, async t => {
    const config = scratch('claude-fork-failure-config-')
    // Avoid upstream's optional Auto-mode fallback synchronization: the
    // refusal must hit the wrapper's mandatory post-creation enforcement.
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }))
    const state = scratch('claude-fork-failure-state-')
    const log = join(scratch('claude-fork-failure-log-'), 'spawns.log')
    const failureFile = join(state, 'permission-mode-failure')
    const sourceId = '11111111-1111-4111-8111-111111111111'
    const userUuid = '22222222-2222-4222-8222-222222222222'
    storedSession(config, sourceId, WORKDIR, [
      { ...said('remember this fixture'), uuid: userUuid, parentUuid: null },
      { ...answered('remembered'), uuid: '33333333-3333-4333-8333-333333333333', parentUuid: userUuid },
    ])
    const warnings: string[] = []
    const runtime = make({
      CLAUDE_CONFIG_DIR: config, CLAUDE_ACP_STATE_DIR: state,
      FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_PERMISSION_MODE_FAILURE_FILE: failureFile,
    }, undefined, { debug: (message, details) => {
      if (message === 'agent stderr') warnings.push(String((details as { line?: unknown })?.line ?? ''))
    } })
    t.after(() => runtime.dispose())
    const tape = record(runtime)
    await runtime.start()
    const source = await runtime.resumeSession((await runtime.listSessions()).data.find(row => String(row.id) === sourceId)!.id, { requestedCeiling: 'read' })
    writeFileSync(failureFile, failure)
    const fork = await runtime.forkSession(source.id)
    assert.notEqual(fork.id, source.id, 'the created branch is returned even when enforcing its live mode fails')
    assert.equal(JSON.parse(readFileSync(join(state, 'options.json'), 'utf8'))[fork.id]?.ceiling, 'read')
    await assert.rejects(runtime.connectionFor(fork.id).request('session/set_mode', { sessionId: fork.id, modeId: 'bypassPermissions' }), error => /read ceiling/.test(String(error) + JSON.stringify(error)))
    const originalPid = new RegExp(`spawn (\\d+) .*resume=${fork.id}`).exec(readFileSync(log, 'utf8'))?.[1]
    assert.ok(originalPid)
    if (failure === 'always') {
      await assert.rejects(runtime.connectionFor(fork.id).request('session/resume', { sessionId: fork.id, cwd: WORKDIR, mcpServers: [] }), error => /fixture permission-mode refusal/.test(String(error) + JSON.stringify(error)))
      // A failed explicit resume must not leave an unguarded prompt path.
      await ask(runtime, fork, 'permission {"tool":"Write","input":{"file_path":"/tmp/denied.txt","content":"denied"}}', tape)
      const turn = (await runtime.readSession(fork.id)).turns.at(-1)!
      assert.equal(turn.status, 'failed')
      assert.match(turn.error?.message ?? '', /fixture permission-mode refusal/)
      rmSync(failureFile)
    }
    assert.equal(await ask(runtime, fork, 'permission {"tool":"Write","input":{"file_path":"/tmp/denied.txt","content":"denied"}}', tape), 'native guard denied.')
    assert.equal(tape.events.filter(event => event.type === 'approval/requested').length, 0)
    const deadline = Date.now() + 5_000
    while (!readFileSync(log, 'utf8').includes(`exit ${originalPid}`) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    const activity = readFileSync(log, 'utf8')
    assert.ok(activity.includes(`exit ${originalPid}`), 'the failed live query is released')
    assert.ok(activity.split('\n').filter(line => line.startsWith('spawn ') && line.includes(`resume=${fork.id}`)).length >= 2, 'the next prompt opens a new guarded query')
    assert.match(warnings.join('\n'), /fork.*read ceiling.*fixture permission-mode refusal/)
  })
}

const textIn = (item: AgentItem): string =>
  item.type === 'userMessage'
    ? item.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : item.type === 'notice'
      ? item.text
      : item.type === 'assistantMessage'
        ? item.text
        : ''

test('a replayed user message is speech, housekeeping, or nothing', () => {
  assert.equal(classifyReplayed('<local-command-caveat>Caveat: the messages below…</local-command-caveat>'), null)
  assert.equal(classifyReplayed('<command-name>/model</command-name>\n<command-args>opus[1m]</command-args>'), null)
  assert.equal(classifyReplayed('<system-reminder>Do not mention this</system-reminder>'), null)
  assert.equal(classifyReplayed('   '), null)
  assert.deepEqual(classifyReplayed('<local-command-stdout>Set model to \u001b[1mOpus 5\u001b[22m</local-command-stdout>'), {
    kind: 'notice',
    // The escape goes; `[1m` on its own stays, because `opus[1m]` is a model.
    text: 'Set model to Opus 5',
    echo: true,
  })
  assert.deepEqual(classifyReplayed('<local-command-stdout>Set model to opus[1m]</local-command-stdout>'), {
    kind: 'notice',
    text: 'Set model to opus[1m]',
    echo: true,
  })
  assert.equal(classifyReplayed('<local-command-stdout></local-command-stdout>'), null, 'a command that said nothing')
  assert.deepEqual(
    classifyReplayed(
      '<task-notification>\n<task-id>b98</task-id>\n<status>completed</status>\n<summary>Background command "seed" completed (exit code 0)</summary>\n</task-notification>',
    ),
    { kind: 'notice', text: 'Background command "seed" completed (exit code 0)' },
  )
  assert.deepEqual(classifyReplayed('<task-notification>\n<task-id>b98</task-id>\n</task-notification>'), {
    kind: 'notice',
    text: 'A background task reported back',
  })
  assert.deepEqual(classifyReplayed('[Request interrupted by user]'), { kind: 'notice', text: 'Interrupted' })
  assert.deepEqual(classifyReplayed('Build a tiny web game'), { kind: 'prompt', text: 'Build a tiny web game' })
  // A stored entry Claude Code wrote for itself: a skill's template becomes
  // one dim attributed line, the note beside a downsized image nothing, a
  // continuation summary one fixed line — and the same texts stay speech
  // when the transcript carried no such flag.
  assert.deepEqual(classifyReplayed('Approach this as the design lead at a small studio.', 'meta'), {
    kind: 'notice',
    text: 'Claude Code added: Approach this as the design lead at a small studio.',
  })
  assert.equal(
    classifyReplayed('[Image: original 2560x1680, displayed at 2000x1313. Multiply coordinates by 1.28 to map to original image.]', 'meta'),
    null,
  )
  assert.deepEqual(classifyReplayed('[Image: original 10x10.] what changed?', 'meta'), {
    kind: 'notice',
    text: 'Claude Code added: what changed?',
  })
  assert.deepEqual(classifyReplayed('[Request interrupted by user]', 'meta'), { kind: 'notice', text: 'Interrupted' })
  assert.deepEqual(classifyReplayed('This session is being continued from a previous conversation…\n\nSummary:\n1. …', 'compact'), {
    kind: 'notice',
    text: 'Continued from a previous conversation',
  })
  assert.deepEqual(classifyReplayed('[Image: original 10x10.]'), {
    kind: 'prompt',
    text: '[Image: original 10x10.]',
  })
  assert.deepEqual(
    classifyReplayed('<system-reminder>be nice</system-reminder>\nand what does the score read?'),
    { kind: 'prompt', text: 'and what does the score read?' },
    'a reminder around speech leaves the speech',
  )
  // This classifier leaves HarnessDesk's envelope alone; the shared ACP
  // adapter peels it after replay, so both parts reach the transcript.
  const withContext = classifyReplayed('<context source="notes">the score is 3</context>\nis that right?')
  assert.equal(withContext?.kind, 'prompt')
  assert.match(withContext?.text ?? '', /<context source="notes">/)
  // The screenshot note is folded, not dropped, so it survives this sieve too
  // — the adapter downstream is what turns it into a row beside the picture.
  const annotated = classifyReplayed(`${ANNOTATION}\n\ntoo big …`)
  assert.equal(annotated?.kind, 'prompt')
  assert.match(annotated?.text ?? '', /<preview-annotation-context>/)
  assert.match(annotated?.text ?? '', /too big …/)
})

test('a replayed message keeps the spacing it was typed with', () => {
  const typed = 'Use this:\n\n\n\tif (a) {\n\t    b()\n\t}\n\nname    kind\nid      number'
  assert.deepEqual(classifyReplayed(typed), { kind: 'prompt', text: typed })
  // What Claude Code wrote into it goes, and leaves one gap, not two.
  const reminder = '<system-reminder>be  nice</system-reminder>'
  assert.deepEqual(classifyReplayed(`${typed}\n\n${reminder}`), { kind: 'prompt', text: typed })
  assert.deepEqual(classifyReplayed(`before ${reminder} after`), { kind: 'prompt', text: 'before after' })
  assert.deepEqual(classifyReplayed(`before\n\n${reminder}\n\n    b()`), { kind: 'prompt', text: 'before\n\n    b()' })
  // The first line's indent is typed too, and a tag that is never closed is a word of the question.
  assert.deepEqual(classifyReplayed('    if ready:\n        go()'), { kind: 'prompt', text: '    if ready:\n        go()' })
  assert.deepEqual(classifyReplayed(`    if ready:\n        go()\n\n${reminder}`), { kind: 'prompt', text: '    if ready:\n        go()' })
  assert.deepEqual(classifyReplayed(`${reminder}\n    if ready:\n        go()`), { kind: 'prompt', text: '    if ready:\n        go()' })
  const asked = 'Why does the log contain <system-reminder> before my request?'
  assert.deepEqual(classifyReplayed(asked), { kind: 'prompt', text: asked })
})

test('tool-call content is made schema-safe; valid updates pass by reference', () => {
  const entry = (content: unknown): unknown => ({ type: 'content', content })
  const update = (content: unknown[]): Parameters<typeof acpSafeToolContent>[0] =>
    ({ sessionUpdate: 'tool_call_update', toolCallId: 'x', content }) as unknown as Parameters<
      typeof acpSafeToolContent
    >[0]
  const first = (fixed: unknown): unknown =>
    (fixed as { content: { content: unknown }[] }).content[0]?.content

  const anthropic = update([entry({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } })])
  assert.deepEqual(first(acpSafeToolContent(anthropic)), { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' })

  const url = update([entry({ type: 'image', source: { type: 'url', url: 'https://x/y.png' } })])
  assert.deepEqual(first(acpSafeToolContent(url)), { type: 'text', text: '[image: https://x/y.png]' })

  const doc = update([entry({ type: 'document', source: { type: 'base64', data: 'UERG' } })])
  assert.deepEqual(first(acpSafeToolContent(doc)), { type: 'text', text: '[document content]' })

  const shapeless = update([entry(null)])
  assert.deepEqual(first(acpSafeToolContent(shapeless)), { type: 'text', text: '[unreadable content]' })

  const fine = update([entry({ type: 'text', text: 'hi' }), entry({ type: 'image', data: 'QUJD', mimeType: 'image/png' })])
  assert.equal(acpSafeToolContent(fine), fine, 'already-valid content costs nothing')

  const chunk = {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'hi' },
  } as unknown as Parameters<typeof acpSafeToolContent>[0]
  assert.equal(acpSafeToolContent(chunk), chunk, 'other notifications are not touched')
})

test('a stored Read of an image survives reopening', async () => {
  const config = scratch('claude-config-')
  const id = '4a1b2c3d-5e6f-4a70-8b91-0c2d3e4f5a61'
  storedSession(config, id, WORKDIR, [
    said('look at the screenshot'),
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_replay_img', name: 'Read', input: { file_path: '/shots/page.png' } }],
      },
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_replay_img',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5HYnl0ZXM=' } }],
          },
        ],
      },
    },
    answered('that is the settings page'),
  ])

  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  await runtime.start()
  try {
    const session = await runtime.resumeSession(id as AgentSession['id'])
    const turns = (await runtime.readSession(session.id)).turns
    const call = turns
      .flatMap((turn) => turn.items)
      .find((item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall')
    assert.ok(call, 'the stored Read is on the reopened transcript')
    // The same raw pass-through runs on replay as on a live turn; without the
    // guard the reopened row would be stuck in progress with no picture.
    assert.equal(call.status, 'completed')
    const image = call.result?.find((part) => part.type === 'image')
    assert.ok(image, 'the stored screenshot renders after reopening')
    assert.equal(image.url, 'data:image/png;base64,UE5HYnl0ZXM=')
  } finally {
    await runtime.dispose()
  }
})

test('a finished text Read adds no placeholder block; a picture still comes through', () => {
  type Update = Parameters<typeof withRawReadResult>[0]
  const done = { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_r', status: 'completed' } as Update
  const text = withRawReadResult(done, '1\tconst muted = false\n') as { content?: unknown; rawOutput?: unknown }
  assert.equal(text.content, undefined, 'a string result is no block, so it adds no content entry')
  assert.equal(text.rawOutput, '1\tconst muted = false\n', 'the file text stays on the record')
  assert.doesNotMatch(JSON.stringify(text), /unreadable/)

  const picture = withRawReadResult(done, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } }]) as { content?: unknown }
  assert.deepEqual(picture.content, [{ type: 'content', content: { type: 'image', data: 'UE5H', mimeType: 'image/png' } }])

  const shown = { ...done, content: [{ type: 'content', content: { type: 'text', text: 'shaped' } }] } as Update
  assert.deepEqual((withRawReadResult(shown, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' } }]) as { content?: unknown }).content, shown.content, 'content the adapter shaped is kept')
  assert.equal(withRawReadResult(done, undefined), done, 'no raw result, nothing to add')
})

test('a stored Read of a text file shows the file, never a placeholder', async () => {
  const config = scratch('claude-config-')
  const id = '5b2c3d4e-6f70-4a81-9c02-1d3e4f5a6b72'
  storedSession(config, id, WORKDIR, [
    said('read the sound file'),
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_replay_txt', name: 'Read', input: { file_path: 'src/audio.js' } }],
      },
    },
    {
      type: 'user',
      message: {
        role: 'user',
        // Claude Code stores a text Read's result as a plain string, not blocks.
        content: [{ type: 'tool_result', tool_use_id: 'toolu_replay_txt', content: '1\tconst muted = false\n' }],
      },
    },
    answered('it keeps the mute flag'),
  ])

  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  await runtime.start()
  try {
    const session = await runtime.resumeSession(id as AgentSession['id'])
    const turns = (await runtime.readSession(session.id)).turns
    const call = turns
      .flatMap((turn) => turn.items)
      .find((item): item is Extract<AgentItem, { type: 'toolCall' }> => item.type === 'toolCall')
    assert.ok(call, 'the stored Read is on the reopened transcript')
    const shown = JSON.stringify(call.result ?? [])
    assert.doesNotMatch(shown, /unreadable content/, 'a text result is never shown as unreadable')
    assert.match(shown, /const muted = false/, 'the file text is on the row')
  } finally {
    await runtime.dispose()
  }
})

test('a reopened conversation replays what was said, not the plumbing around it', async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f60'
  storedSession(config, id, WORKDIR, [
    // What HarnessDesk's own model picker leaves behind: three entries, none
    // of them anything the person said.
    {
      ...said(
        '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>',
      ),
      isMeta: true,
    },
    said('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus[1m]</command-args>'),
    said('<local-command-stdout>Set model to \u001b[1mOpus 5\u001b[22m</local-command-stdout>'),
    // A second and third open re-applied the same remembered setting, and
    // the CLI stored the echo again each time. Three copies, one fact.
    said('<local-command-stdout>Set model to Opus 5</local-command-stdout>'),
    said('<local-command-stdout>Set model to Opus 5</local-command-stdout>'),
    said('Build a tiny web game'),
    answered('Done — one canvas, one square.'),
    // A background task reporting back, and the answer it drew out of the agent.
    {
      type: 'user',
      isMeta: true,
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<task-notification>\n<task-id>b98</task-id>\n<status>completed</status>\n<summary>Background command "deploy" completed (exit code 0)</summary>\n</task-notification>',
          },
        ],
      },
    },
    answered('The deployment is ready.'),
    said('[Request interrupted by user]'),
    // What a skill load feeds the model, the note pinned to a downsized
    // image, and the summary a continued conversation opens on: stored as
    // `user`, none of it typed by the person.
    { ...said('Approach this as the design lead at a small studio.'), isMeta: true },
    {
      ...said('[Image: original 2560x1680, displayed at 2000x1313. Multiply coordinates by 1.28 to map to original image.]'),
      isMeta: true,
    },
    {
      type: 'user',
      isCompactSummary: true,
      message: { role: 'user', content: 'This session is being continued from a previous conversation…\n\nSummary:\n1. Primary Request…' },
    },
    said(`${wrapContext('notes', 'the score is 3')}\nis that right?<system-reminder>be nice</system-reminder>`),
  ])

  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  await runtime.start()
  try {
    const session = await runtime.resumeSession(id as AgentSession['id'])
    const turns = (await runtime.readSession(session.id)).turns
    const shape = turns.map((turn) => turn.items.map((item) => `${item.type}: ${textIn(item)}`))
    assert.deepEqual(
      shape,
      [
        ['notice: Set model to Opus 5'],
        ['userMessage: Build a tiny web game', 'assistantMessage: Done — one canvas, one square.'],
        ['notice: Background command "deploy" completed (exit code 0)', 'assistantMessage: The deployment is ready.'],
        ['notice: Interrupted'],
        ['notice: Claude Code added: Approach this as the design lead at a small studio.'],
        ['notice: Continued from a previous conversation'],
        ['userMessage: is that right?'],
      ],
      'the caveat, the command echo and the image note are gone; the injected template is attributed, not speech',
    )
    const lastUser = turns.at(-1)?.items.find((item) => item.type === 'userMessage')
    assert.deepEqual(lastUser?.type === 'userMessage' ? lastUser.context : [], [
      { label: 'notes', text: 'the score is 3' },
    ])
  } finally {
    await runtime.dispose()
  }
})


test('the source extension crosses the real bridge with metadata only', async t => {
  const { mkdir, writeFile, stat, rm } = await import('node:fs/promises')
  const config = scratch('claude-source-config-')
  const project = join(config, 'projects', '-work-project')
  await mkdir(project, { recursive: true })
  const path = join(project, 'source-test.jsonl')
  await writeFile(path, 'synthetic source bytes, not parseable JSON')
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  t.after(() => runtime.dispose())
  await runtime.start()
  assert.equal(runtime.info.capabilities.sourceTranscript, true)
  const facts = await stat(path)
  assert.deepEqual(await runtime.sourceOf('source-test' as AgentSession['id']), { path, mtimeMs: facts.mtimeMs, size: facts.size })
  await rm(path)
  assert.equal(await runtime.sourceOf('source-test' as AgentSession['id']), null)
})

const chained = (n: number): Record<string, unknown> => ({
  uuid: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  parentUuid: n === 1 ? null : `00000000-0000-4000-8000-0000000000${String(n - 1).padStart(2, '0')}`,
  timestamp: new Date(1_800_000_000_000 + n * 1000).toISOString(),
  userType: 'external',
  version: '2.1.0',
})
const editTurn = (link: (n: number) => Record<string, unknown>): Record<string, unknown>[] => [
  { ...said('Fix the bug'), ...link(1) },
  { type: 'assistant', ...link(2), message: { id: 'msg_1', role: 'assistant', model: 'claude-x', content: [
    { type: 'thinking', thinking: 'The off-by-one is in the loop.', signature: 'sig' },
    { type: 'tool_use', id: 'toolu_edit1', name: 'Edit', input: { file_path: join(WORKDIR, 'a.ts'), old_string: 'i <= n', new_string: 'i < n' } },
  ] } },
  { type: 'user', ...link(3), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_edit1', content: 'The file has been updated.' }] } },
  { type: 'assistant', ...link(4), message: { id: 'msg_2', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Fixed.' }] } },
]
const reopened = async (config: string, id: string): Promise<AgentItem[]> => {
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  await runtime.start()
  try {
    const session = await runtime.resumeSession(id as AgentSession['id'])
    return (await runtime.readSession(session.id)).turns.flatMap((turn) => turn.items)
  } finally {
    await runtime.dispose()
  }
}

test('a reopened conversation keeps its thoughts and its edits, once', async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f97'
  storedSession(config, id, WORKDIR, editTurn(chained))
  const items = await reopened(config, id)
  assert.deepEqual(items.map((item) => item.type), ['userMessage', 'reasoning', 'fileChange', 'assistantMessage'])
  const thought = items[1]!
  assert.ok(thought.type === 'reasoning' && thought.content.join('').includes('The off-by-one is in the loop.'))
  const edit = items[2]!
  assert.ok(edit.type === 'fileChange')
  assert.equal(edit.changes[0]!.path, join(WORKDIR, 'a.ts'))
  assert.match(edit.changes[0]!.diff, /-i <= n\n\+i < n/)
  assert.equal(textIn(items[0]!), 'Fix the bug')
  assert.equal(textIn(items[3]!), 'Fixed.')
})

test('a reopened conversation keeps a stop as a notice when the adapter underneath replays it', async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f94'
  storedSession(config, id, WORKDIR, [
    { ...said('Build a game'), ...chained(1) },
    { ...said('Caveat: the hook said the tests are slow.'), isMeta: true, ...chained(2) },
    { ...answered('Working on it'), ...chained(3), message: { id: 'msg_1', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Working on it' }] } },
    { ...said('[Request interrupted by user]'), ...chained(4) },
  ])
  const items = await reopened(config, id)
  // The adapter underneath leaves entries Claude Code added out of its replay; the stop it sends is read as a notice.
  assert.deepEqual(items.map((item) => `${item.type}: ${textIn(item)}`), ['userMessage: Build a game', 'assistantMessage: Working on it', 'notice: Interrupted'])
})

for (const names of ['a message in the file', 'a message the file does not hold'] as const) test(`a reopened conversation has what came before a compaction whose boundary names ${names}`, async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f90'
  const typed = 'Build this:\n\n  one    two\n  three  four'
  const says = (n: number, text: string) => ({ ...answered(text), ...chained(n), message: { id: `msg_${n}`, role: 'assistant', model: 'claude-x', content: [{ type: 'text', text }] } })
  storedSession(config, id, WORKDIR, [
    { ...said(typed), ...chained(1) },
    says(2, 'Built.'),
    { ...said('Now test it'), ...chained(3) },
    says(4, 'Testing.'),
    // Taken back and sent again otherwise: written last, and no part of the conversation.
    { ...said('Now ship it'), ...chained(8), parentUuid: chained(2)['uuid'] },
    { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', ...chained(5), parentUuid: null,
      logicalParentUuid: names === 'a message in the file' ? chained(4)['uuid'] : '00000000-0000-4000-8000-0000000000ff',
      compactMetadata: { trigger: 'auto', preTokens: 1000, preservedSegment: { headUuid: chained(3)['uuid'], anchorUuid: chained(6)['uuid'], tailUuid: chained(4)['uuid'] } } },
    { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, ...chained(6), message: { role: 'user',
      content: 'This session is being continued from a previous conversation that ran out of context.\n\n<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nSummary:\n1. Primary Request…' } },
    says(7, 'All tests pass.'),
  ])
  const items = await reopened(config, id)
  assert.deepEqual(items.map((item) => `${item.type}: ${textIn(item)}`), [
    `userMessage: ${typed}`, 'assistantMessage: Built.', 'userMessage: Now test it', 'assistantMessage: Testing.',
    'notice: Continued from a previous conversation', 'assistantMessage: All tests pass.',
  ])
})

test('a stored conversation the adapter underneath cannot replay is replayed by the bridge, once, past a sidecar folder', async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f96'
  // No parent chain: the adapter underneath replays nothing, so the bridge's own replay is the history.
  storedSession(config, id, WORKDIR, editTurn(() => ({})))
  // A folder of the same id in a project that sorts first is not the transcript.
  mkdirSync(join(config, 'projects', '-0-sidecar', id, 'subagents'), { recursive: true })
  const items = await reopened(config, id)
  assert.deepEqual(items.map((item) => item.type === 'userMessage' || item.type === 'assistantMessage' ? `${item.type}: ${textIn(item)}` : item.type),
    ['userMessage: Fix the bug', 'toolCall', 'assistantMessage: Fixed.'])
})

test('a load passes the adapter\'s replay and anything live as they came, and re-reads only the person\'s side (#2090)', async (t) => {
  const sent: SessionNotification[] = []
  const client = { sessionUpdate: async (params: SessionNotification) => { sent.push(params) }, requestPermission: async () => ({}) }
  const envelope = wrapContext('Lead message from Dex', 'Fix the stalled task.')
  t.mock.method(ClaudeAcpAgent.prototype, 'loadSession', async function (this: ClaudeAcpAgent, params: { sessionId: string }) {
    const say = (update: SessionNotification['update']) => this.client.sessionUpdate({ sessionId: params.sessionId, update })
    await say({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Build a game' } })
    await say({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Start with the board.' } })
    await say({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '[Request interrupted by user]' } })
    await say({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: envelope } })
    // A turn still running while the load returns: live, not history.
    await say({ sessionUpdate: 'tool_call', toolCallId: 'live-1', title: 'Read a.ts', kind: 'read', status: 'in_progress' })
    await say({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still reading.' } })
    return { sessionId: params.sessionId, configOptions: [] }
  })
  // The bridge finds no stored file of its own here; the adapter's replay must stand.
  const config = scratch('claude-config-')
  const before = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = config
  t.after(() => { if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = before })
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-load-state-'), log: () => {} })
  await agent.loadSession({ sessionId: '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f95', cwd: WORKDIR, mcpServers: [] })
  const history = sent.filter((note) => ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(note.update.sessionUpdate))
  assert.deepEqual(history.map((note) => {
    const update = note.update as { sessionUpdate: string; content?: { text?: string }; title?: string; _meta?: { harnessdesk?: { notice?: boolean } } }
    return `${update.sessionUpdate}${update._meta?.harnessdesk?.notice ? ' (notice)' : ''}: ${update.content?.text ?? update.title}`
  }), [
    'user_message_chunk: Build a game',
    'agent_thought_chunk: Start with the board.',
    'user_message_chunk (notice): Interrupted',
    `user_message_chunk: ${envelope}`,
    'tool_call: Read a.ts',
    'agent_message_chunk: Still reading.',
  ])
})

const loadWith = async (t: import('node:test').TestContext, id: string, entries: Record<string, unknown>[], replay: readonly SessionNotification['update'][]): Promise<string[]> => {
  const sent: SessionNotification[] = []
  const client = { sessionUpdate: async (params: SessionNotification) => { sent.push(params) }, requestPermission: async () => ({}) }
  t.mock.method(ClaudeAcpAgent.prototype, 'loadSession', async function (this: ClaudeAcpAgent, params: { sessionId: string }) {
    for (const update of replay) await this.client.sessionUpdate({ sessionId: params.sessionId, update })
    return { sessionId: params.sessionId, configOptions: [] }
  })
  // The bridge has the stored file too, so a second replay would show.
  const config = scratch('claude-config-')
  storedSession(config, id, WORKDIR, entries)
  const before = process.env['CLAUDE_CONFIG_DIR']
  process.env['CLAUDE_CONFIG_DIR'] = config
  t.after(() => { if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = before })
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-load-state-'), log: () => {} })
  await agent.loadSession({ sessionId: id, cwd: WORKDIR, mcpServers: [] })
  return sent.filter((note) => ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(note.update.sessionUpdate)).map((note) => {
    const update = note.update as { sessionUpdate: string; content?: { text?: string }; title?: string; toolCallId?: string; _meta?: { harnessdesk?: { notice?: boolean } } }
    return `${update.sessionUpdate}${update._meta?.harnessdesk?.notice ? ' (notice)' : ''}: ${update.content?.text ?? update.title ?? update.toolCallId}`
  })
}

test('a load whose replay has no user message still writes the history once', async (t) => {
  const shown = await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f93', [
    { ...said('Caveat: only plumbing here.'), isMeta: true },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_r1', name: 'Read', input: { file_path: 'a.ts' } }, { type: 'text', text: 'Read it.' }] } },
  ], [
    { sessionUpdate: 'tool_call', toolCallId: 'toolu_r1', title: 'Read a.ts', kind: 'read', status: 'pending' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'toolu_r1', status: 'completed' },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Read it.' } },
  ])
  assert.deepEqual(shown, ['tool_call: Read a.ts', 'tool_call_update: toolu_r1', 'agent_message_chunk: Read it.'])
})

test('a load leaves out the line Claude Code writes in the agent\'s place after a stop, and keeps the same words said by a model', async (t) => {
  const filler = 'No response requested.'
  const answer = (model: string, text: string) => ({ type: 'assistant', message: { role: 'assistant', model, content: [{ type: 'text', text }] } })
  const chunk = (sessionUpdate: 'user_message_chunk' | 'agent_message_chunk', text: string) => ({ sessionUpdate, content: { type: 'text' as const, text } })
  const entries = [said('Read the page'), said('[Request interrupted by user]'), answer('<synthetic>', filler), said('Continue'), answer('claude-x', filler)]
  const shown = ['user_message_chunk: Read the page', 'user_message_chunk (notice): Interrupted', 'user_message_chunk: Continue', `agent_message_chunk: ${filler}`]
  assert.deepEqual(await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f81', entries, [
    chunk('user_message_chunk', 'Read the page'), chunk('user_message_chunk', '[Request interrupted by user]'), chunk('agent_message_chunk', filler),
    chunk('user_message_chunk', 'Continue'), chunk('agent_message_chunk', filler),
  ]), shown)
  // The adapter underneath replays nothing: the bridge's own replay leaves it out too.
  assert.deepEqual(await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f82', entries, []), shown)
})

test('a load names what Claude Code added once, keeps the person\'s same words theirs, and shows an echo once', async (t) => {
  const added = 'Caveat: the hook said the tests are slow.'
  const echo = '<local-command-stdout>Set model to opus</local-command-stdout>'
  const shown = await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f92', [
    { ...said('Build a game') }, { ...said(added), isMeta: true }, { ...said(added) },
  ], [
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Build a game' } },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: added } },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: echo } },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: echo } },
    // The person later typed the same words: theirs, not Claude Code's.
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: added } },
  ])
  assert.deepEqual(shown, [
    'user_message_chunk: Build a game',
    `user_message_chunk (notice): Claude Code added: ${added}`,
    'user_message_chunk (notice): Set model to opus',
    `user_message_chunk: ${added}`,
  ])
})

test('a load tells what Claude Code added from the same words the person spaced otherwise', async (t) => {
  const typed = 'Caveat: the hook said the tests are  slow.', added = 'Caveat: the hook said the tests are slow.'
  const shown = await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f93', [{ ...said(typed) }, { ...said(added), isMeta: true }],
    [typed, added].map((text) => ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } })))
  assert.deepEqual(shown, [`user_message_chunk: ${typed}`, `user_message_chunk (notice): Claude Code added: ${added}`])
  // Only line breaks at the end tell these two apart: the order of the file does.
  const both = await loadWith(t, '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f89', [{ ...said(`${added}\n\n<system-reminder>be nice</system-reminder>`), isMeta: true }, { ...said(`${added}\n\n`) }],
    [added, added].map((text) => ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `${text}\n\n` } })))
  assert.deepEqual(both.map((line) => line.trimEnd()), [`user_message_chunk (notice): Claude Code added: ${added}`, `user_message_chunk: ${added}`])
})

test('a reopened conversation interrupted before a Lead message reads once, with the Lead message whole (#2090)', async () => {
  const config = scratch('claude-config-')
  const id = '3f2b0c1a-4d5e-4f60-8a71-9b2c3d4e5f99'
  const envelope = '<context source="Lead message from Dex" data-hd-envelope="harnessdesk-v1">\nFix the stalled task.\n</context>'
  // Entries as the CLI really stores them: with ids and a parent chain, which
  // is what the official adapter needs before it replays a transcript itself.
  const chain = (n: number) => ({
    uuid: `00000000-0000-4000-8000-00000000000${n}`,
    parentUuid: n === 1 ? null : `00000000-0000-4000-8000-00000000000${n - 1}`,
    timestamp: new Date(1_800_000_000_000 + n * 1000).toISOString(),
    userType: 'external',
    version: '2.1.0',
  })
  storedSession(config, id, WORKDIR, [
    { ...said('Build a game'), ...chain(1) },
    { ...answered('Working on it'), ...chain(2), message: { id: 'msg_1', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Working on it' }] } },
    { ...said('[Request interrupted by user]'), ...chain(3) },
    { ...said(envelope), ...chain(4) },
    { ...answered('On it.'), ...chain(5), message: { id: 'msg_2', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'On it.' }] } },
  ])
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  await runtime.start()
  try {
    const session = await runtime.resumeSession(id as AgentSession['id'])
    const items = (await runtime.readSession(session.id)).turns.flatMap((turn) => turn.items)
    const shown = items.map((item) => item.type === 'userMessage'
      ? `user: ${item.content.map((part) => part.type === 'text' ? part.text : part.type).join(' | ')}`
      : `${item.type}: ${textIn(item)}`)
    // Read once: the adapter's own replay and the bridge's would otherwise
    // both write the history, the first with the interruption marker merged
    // into the Lead message's bubble.
    assert.deepEqual(shown, [
      'user: Build a game',
      'assistantMessage: Working on it',
      'notice: Interrupted',
      `user: ${envelope}`,
      'assistantMessage: On it.',
    ])
  } finally {
    await runtime.dispose()
  }
})

test('a held read session records the guard admission of a pending call, and nothing else does', async () => {
  const admitted = async (held: boolean, tool: string, input: Record<string, unknown>) => {
    const store: ToolCallStore = new Map()
    const pending = pendingPermission()
    // The hook is what admits a call; the permission callback only reads that back.
    await readCeilingHook({ tool_name: tool, tool_input: input, tool_use_id: 'call1' })
    const call = recordToolCalls(() => pending.promise, 's1', store, () => held)(tool, input, { ...permissionOptions('call1'), mcpServer: undefined })
    const recorded = recordedAt(store)?.readGuardAdmitted === true
    pending.resolve(allowed)
    await call
    return recorded
  }
  assert.equal(await admitted(true, 'Read', { file_path: '/tmp/a' }), true)
  assert.equal(await admitted(true, 'Bash', { command: 'git status --short' }), true)
  assert.equal(await admitted(true, 'Write', { file_path: '/tmp/a', content: 'x' }), false, 'a write is never admitted')
  assert.equal(await admitted(true, 'Bash', { command: 'touch changed.txt' }), false, 'a shell command off the allowlist is never admitted')
  assert.equal(await admitted(false, 'Read', { file_path: '/tmp/a' }), false, 'a session without the read ceiling records no admission')
})

test('the guard admission reaches the host only from the bridge record, never from what a request carries', () => {
  const request = { sessionId: 's1', toolCall: { toolCallId: 'call1' } }
  const forged = { ...request, _meta: { harnessdesk: { readGuardAdmitted: true, other: 1 } } }
  const marker = (value: unknown) => (value as { _meta?: { harnessdesk?: { readGuardAdmitted?: unknown; other?: unknown } } })._meta?.harnessdesk
  assert.equal(marker(withReadGuardAdmission(forged, null))?.readGuardAdmitted, undefined, 'a supplied claim is removed')
  assert.equal(marker(withReadGuardAdmission(forged, null))?.other, 1, 'the rest of the metadata is kept')
  assert.equal(marker(withReadGuardAdmission(forged, { toolName: 'Bash', mcpServer: undefined }))?.readGuardAdmitted, undefined)
  assert.equal(marker(withReadGuardAdmission(request, { toolName: 'Read', mcpServer: undefined, readGuardAdmitted: true }))?.readGuardAdmitted, true)
  assert.equal(withReadGuardAdmission(request, null), request, 'a request with nothing to say is returned as it came')
})

test('a conversation whose CLI process died mid-turn says why and starts a fresh process on the next send', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  await ask(runtime, session, 'hello', tape)
  const turn = await session.send([{ type: 'text', text: 'bridge die mid turn' }])
  const done = await tape.until(event => event.type === 'turn/completed' && event.sessionId === session.id && event.turn.id === turn)
  assert.ok(done.type === 'turn/completed')
  assert.equal(done.turn.status, 'failed')
  const message = done.turn.error?.message ?? ''
  assert.match(message, /Claude Code stopped/)
  assert.doesNotMatch(message, /new session|Internal error/i)
  const answer = await ask(runtime, session, 'still there?', tape)
  assert.match(answer, /resumed=/, 'the next send resumed the same conversation in a new process')
})

test('a turn cut off by a quit reads as stopped, not failed, when the conversation is reopened', async t => {
  const config = scratch('claude-config-')
  const id = '5b2c3d4e-6f70-4b81-9ca2-1d3e4f5a6b72'
  storedSession(config, id, WORKDIR, [
    said('run the long loop'),
    {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cut_off', name: 'Bash', input: { command: 'sleep 60' } }] },
    },
  ])
  const runtime = make({ CLAUDE_CONFIG_DIR: config })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.resumeSession(id as AgentSession['id'])
  const turns = (await runtime.readSession(session.id)).turns
  assert.equal(turns.at(-1)?.status, 'failed')
  assert.equal(turns.at(-1)?.error?.code, 'interrupted')
  assert.match(turns.at(-1)?.error?.message ?? '', /Stopped before it finished/)
  const call = turns.at(-1)!.items.find(item => item.type === 'toolCall')
  assert.ok(call && 'status' in call && call.status !== 'inProgress', 'the cut-off step is not left spinning')
})

const reopenedTurns = async (t: import('node:test').TestContext, id: string, entries: Record<string, unknown>[], config?: Partial<AcpAgentConfig>) => {
  const dir = scratch('claude-config-')
  storedSession(dir, id, WORKDIR, entries)
  const runtime = make({ CLAUDE_CONFIG_DIR: dir }, undefined, undefined, config)
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.resumeSession(id as AgentSession['id'])
  return (await runtime.readSession(session.id)).turns
}

const pendingTool = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_pending', name: 'Bash', input: { command: 'sleep 60' } }] } }

test('a pending step the agent went on past is not a cut-off turn', async t => {
  const turns = await reopenedTurns(t, '6c3d4e5f-7081-4c92-8db3-2e4f5a6b7c83', [
    said('run the loop'),
    pendingTool,
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'It finished.' }] } },
  ])
  assert.equal(turns.at(-1)?.status, 'completed')
  assert.equal(turns.at(-1)?.error, undefined)
})

test('an agent that does not vouch for its replay never has a turn called cut off', async t => {
  const turns = await reopenedTurns(t, '7d4e5f60-8192-4da3-9ec4-3f5a6b7c8d94', [said('run the long loop'), pendingTool], {})
  assert.equal(turns.at(-1)?.status, 'completed')
  assert.equal(turns.at(-1)?.error, undefined)
})

test('a switched model survives the process dying, and the next send runs on it', async t => {
  const runtime = make()
  t.after(() => runtime.dispose())
  const tape = record(runtime)
  await runtime.start()
  const session = await runtime.createSession({ cwd: WORKDIR })
  await ask(runtime, session, 'hello', tape)
  await session.setOption('model', 'sonnet')
  assert.match(await ask(runtime, session, 'on sonnet', tape), /model=sonnet/)
  const turn = await session.send([{ type: 'text', text: 'bridge die mid turn' }])
  await tape.until(event => event.type === 'turn/completed' && event.sessionId === session.id && event.turn.id === turn)
  const answer = await ask(runtime, session, 'still on sonnet?', tape)
  assert.match(answer, /resumed=/)
  assert.match(answer, /model=sonnet/)
})

const deadSession = async (t: import('node:test').TestContext, options: { ceiling?: 'read'; resumedMode?: string; ceilingFailures?: number } = {}) => {
  const id = 'revive-concurrent'
  const modelOption = (value: string) => ({
    id: 'model', name: 'Model', category: 'model', type: 'select' as const,
    currentValue: value, options: ['default', 'sonnet'].map(model => ({ value: model, name: model })),
  })
  const calls = { resumed: 0, prompts: 0, modes: [] as string[], models: [] as string[] }
  let ceilingFailures = options.ceilingFailures ?? 0
  const setPermissionMode = async () => {
    if (ceilingFailures > 0) { ceilingFailures -= 1; throw new Error('permission mode refused') }
  }
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) {
    const configOptions = [modelOption('sonnet')]
    this.sessions[id] = { configOptions, modes: { currentModeId: 'plan' }, query: { setPermissionMode: async () => {} } } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent) { delete this.sessions[id]; return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent) {
    calls.resumed += 1
    await gate
    this.sessions[id] = { configOptions: [modelOption('default')], modes: { currentModeId: options.resumedMode ?? 'default' }, query: { setPermissionMode } } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions: [modelOption('default')] }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'setSessionMode', async function (this: ClaudeAcpAgent, { modeId }: { modeId: string }) { calls.modes.push(modeId); const session = this.sessions[id]!; session.modes = { ...session.modes, currentModeId: modeId }; return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'setSessionConfigOption', async function (this: ClaudeAcpAgent, { value }: { value: string }) { calls.models.push(value); return { configOptions: [modelOption(value)] } })
  t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async () => { calls.prompts += 1; return { stopReason: 'end_turn' } })
  const client = { sessionUpdate: async () => {}, extNotification: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-revive-state-'), log: () => {} })
  await agent.newSession({ cwd: WORKDIR, mcpServers: [], ...(options.ceiling ? { _meta: { harnessdesk: { ceiling: options.ceiling } } } : {}) })
  await agent.prompt({ sessionId: id, prompt: [] })
  delete agent.sessions[id] // the process died and the agent below dropped the session
  return { agent, id, calls, release }
}

test('sends that find the process gone wait on one resume', async t => {
  const { agent, id, calls, release } = await deadSession(t)
  const first = agent.prompt({ sessionId: id, prompt: [] })
  const second = agent.prompt({ sessionId: id, prompt: [] })
  await new Promise<void>(resolve => setImmediate(resolve))
  release()
  await Promise.all([first, second])
  assert.equal(calls.resumed, 1)
  assert.equal(calls.prompts, 3, 'the first send and both after the resume')
})

test('a resumed process gets back the model and permission mode the person had chosen', async t => {
  const { agent, id, calls, release } = await deadSession(t)
  release()
  await agent.prompt({ sessionId: id, prompt: [] })
  assert.deepEqual(calls.models, ['sonnet'])
  assert.deepEqual(calls.modes, ['plan'])
})

test('a resumed read-ceiling conversation in plan mode is put back in plan after the ceiling forces default', async t => {
  // The resumed transcript already reports plan, but the ceiling has just set the query to default.
  const { agent, id, calls, release } = await deadSession(t, { ceiling: 'read', resumedMode: 'plan' })
  release()
  await agent.prompt({ sessionId: id, prompt: [] })
  assert.deepEqual(calls.modes, ['plan'])
})

test('a revived read-ceiling query that fails enforcement is closed, so the next send revives and enforces again', async t => {
  const { agent, id, calls, release } = await deadSession(t, { ceiling: 'read', ceilingFailures: 1 })
  release()
  await assert.rejects(agent.prompt({ sessionId: id, prompt: [] }), /permission mode refused/)
  assert.equal(agent.sessions[id], undefined, 'the query the ceiling never reached is not left live')
  assert.equal(calls.prompts, 1, 'only the send before the process died reached the agent')
  await agent.prompt({ sessionId: id, prompt: [] })
  assert.equal(calls.resumed, 2, 'the next send revived again rather than reuse the unenforced query')
  assert.equal(calls.prompts, 2)
})

// Blind test round 26: "Fast mode Off" read as either cheaper or dearer,
// because the agent's own line said only that it was faster.
test('Fast mode says what it trades, and keeps the reason the agent gives for not offering it', () => {
  assert.equal(fastModeDescription('Faster responses on supported models'),
    'The same model answers faster, at a higher price per token. Off is the usual speed and price.')
  assert.equal(fastModeDescription('Faster responses on supported models — Not available on this plan.'),
    'The same model answers faster, at a higher price per token. Off is the usual speed and price. Not available on this plan.')
  assert.equal(fastModeDescription(undefined), 'The same model answers faster, at a higher price per token. Off is the usual speed and price.')
})
