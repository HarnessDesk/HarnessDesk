#!/usr/bin/env node
/**
 * A scripted ACP agent, as a real child process.
 *
 * Speaks Agent Client Protocol v1 over stdio the way the adapter expects a
 * conforming agent to: initialize → session/new → session/prompt with
 * session/update notifications, permission requests, cancellation, modes and
 * config options. Deliberately un-Codex vocabulary throughout — a "voice"
 * select and a "verbose" toggle — so anything Codex-shaped in the layers
 * above fails here.
 *
 * Scripted behaviours, keyed on the prompt text:
 *  - "use the tool"   → emits a tool_call, asks permission, completes or
 *                       fails it by the chosen option
 *  - "think"          → emits a thought chunk before the answer
 *  - "slow"           → answers only after 10s (interrupt target)
 *  - "start a subagent" → starts a child that a cancel does not stop; see
 *                       the branch itself
 *  - anything else    → two message chunks and end_turn
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
if (process.env.FAKE_ACP_SPAWNS) appendFileSync(process.env.FAKE_ACP_SPAWNS, `${process.pid}\n`)
const REFUSES_AT_START = process.env.FAKE_ACP_REFUSE_TOOLS_WHILE ? existsSync(process.env.FAKE_ACP_REFUSE_TOOLS_WHILE) : false

/**
 * With FAKE_ACP_STORE set, completed conversations persist to that file and
 * session/list + session/load serve them — mirroring how Claude Code keeps
 * its own store, so the adapter's resume path is tested across "restarts".
 */
const STORE = process.env.FAKE_ACP_STORE ?? null
/**
 * The ways `session/list` can fail to say where a conversation ran while
 * `session/load` still serves it, which a client asking the listing where to
 * reopen one has to survive:
 *  - FAKE_ACP_UNLISTED=<id>,<id>… leaves those out of it. Claude Code's
 *    bridge skips a conversation its own listing has no folder for, and
 *    Cursor's lists only the workspaces it has been shown.
 *  - FAKE_ACP_LIST_PAGE=<n> answers n rows a page and a `nextCursor` for the
 *    rest, as ACP's `session/list` allows, so a row past the first page is
 *    found only by asking for the next. With FAKE_ACP_LIST_STUCK=1 every page
 *    hands back its own cursor as the next one, and with FAKE_ACP_LIST_ENDLESS=1
 *    every page names a new next one, past the last row as well: the two
 *    walks that never end, which a client reading the pages has to notice.
 *  - FAKE_ACP_NO_LIST=1 declares `loadSession` and no listing, and answers
 *    `session/list` as Gemini CLI 0.59.0 does: -32601, "Method not found".
 *  - FAKE_ACP_LIST_FAILS=1 declares a listing and fails every call to it;
 *    `later` answers the first page and fails every one after it.
 * FAKE_ACP_UNLOADABLE=<id> is the other way round: listed, and refused when
 * it is loaded, with the reason in `data` the way Claude Code gives one.
 * FAKE_ACP_OPENS=<file> records every session it is asked to open, new or
 * loaded, with the folder it was handed, one JSON line each, and the extra
 * folders (`additionalDirectories`) the open carried, null where it carried none.
 * FAKE_ACP_ADDITIONAL_DIRECTORIES=1 declares that it accepts them
 * (`sessionCapabilities.additionalDirectories`, an object); without it the
 * capability is absent, as it is on an agent that has never heard of them.
 * `null` and `true` are the two other things a peer can put there, and neither
 * is a yes.
 * FAKE_ACP_WRITE_ROOTS plays the Claude bridge's write guard, which is told the folders a conversation may change in an open's
 * `_meta.harnessdesk.writeRoots` and says which it holds by echoing them in the open's reply. `1` declares the capability at
 * `initialize` and echoes the list an open carried (nothing, for an open that carried none); `silent` declares it and never
 * echoes; `new-only` declares it and echoes in the reply that makes a conversation but not in the replies that open it again, as an agent
 * that lost its guard across a restart would; `undeclared` declares nothing, so that what an agent that never said it guards is sent can be seen. Every value
 * records the list each open carried in FAKE_ACP_OPENS (`writeRoots`, null where it carried none). With
 * FAKE_ACP_WRITE_ROOTS_ECHO=<json> the echo is that value instead of the list sent, whatever it is: an agent that holds other
 * folders than it was given, or answers with something that is not a list. FAKE_ACP_WRITE_ROOTS_DECLARED=<json> is what it says at
 * `initialize` in place of `true`: an agent that says it guards in some other way than a plain yes.
 * FAKE_ACP_ACTIVE=<file> reports what each session holds beyond its own folder,
 * as the protocol says an agent does: a session opened by `session/new`,
 * `session/load`, `session/resume` or `session/fork` holds the extra folders
 * that request carried and no others. "When omitted or empty, no additional
 * roots are activated. When non-empty, this is the complete resulting
 * additional-root list": an open that names none leaves its session holding
 * none, whatever an earlier open of it carried, and a process that has just
 * started holds nothing. The file maps each session id to its list, and is
 * rewritten at every open.
 */
const UNLISTED = new Set((process.env.FAKE_ACP_UNLISTED ?? '').split(',').filter(Boolean))
const LIST_PAGE = Number(process.env.FAKE_ACP_LIST_PAGE ?? 0)
const NO_LIST = process.env.FAKE_ACP_NO_LIST === '1'
// FAKE_ACP_LIST_FAILS=once fails only the first `session/list`, a transient error.
let listFailedOnce = 0
/**
 * FAKE_ACP_GREY_ON_LOAD=<option id>,<option id>… is the peer that cannot
 * honour a control once a stored conversation is opened again, such as a
 * bridge that has lost what a turn taught it. The controls it names are
 * declared and greyed on `session/load` and `session/resume`, never on
 * `session/new`, so a pick made while the conversation was open has no place
 * when it comes back.
 */
const GREY_ON_LOAD = new Set((process.env.FAKE_ACP_GREY_ON_LOAD ?? '').split(',').filter(Boolean))
// FAKE_ACP_SEQUENCE=<file> records, one line each and in the order they
// arrived, every cancel, close and open the agent was sent.
const sequence = (line) => {
  if (process.env.FAKE_ACP_SEQUENCE) appendFileSync(process.env.FAKE_ACP_SEQUENCE, `${line}\n`)
}
// What each session holds beyond its own folder (FAKE_ACP_ACTIVE): what the latest open of it carried, and nothing from
// an open before it.
const active = new Map()
const persistActive = () => {
  const file = process.env.FAKE_ACP_ACTIVE
  if (!file) return
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(Object.fromEntries(active)))
  renameSync(temp, file)
}
persistActive()
const OPENS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork'])
// `additionalDirectories` is what the open carried beyond `cwd`, and null where
// it carried none: an agent that never declared the capability must be sent no
// such field at all, which only an absent list (null here) can tell from an
// empty one.
const recordOpen = (method, sessionId, cwd, meta, mcpServers, additionalDirectories) => {
  sequence(`${method} ${sessionId}`)
  if (OPENS.has(method)) {
    active.set(sessionId, Array.isArray(additionalDirectories) ? [...additionalDirectories] : [])
    persistActive()
  }
  if (process.env.FAKE_ACP_OPENS) {
    // With the attachment extension on, each line also says whether the open
    // carried a Seat's filter — the one fact a test of "never unfiltered" needs.
    const filtered = process.env.FAKE_ACP_ATTACHMENTS === '1' ? { filtered: Boolean(meta?.harnessdesk?.attachments) } : {}
    const ceiling = process.env.FAKE_ACP_READ_CEILING === '1' ? { ceiling: meta?.harnessdesk?.ceiling ?? null, testCheckout: meta?.harnessdesk?.testCheckout } : {}
    const servers = process.env.FAKE_ACP_OPENS_CAPTURE_MCP === '1' ? { mcpServers: mcpServers ?? [] } : {}
    const options = process.env.FAKE_ACP_OPENS_CAPTURE_OPTIONS === '1' ? { options: meta?.harnessdesk?.options ?? null } : {}
    const writeRoots = process.env.FAKE_ACP_WRITE_ROOTS ? { writeRoots: meta?.harnessdesk?.writeRoots ?? null } : {}
    appendFileSync(process.env.FAKE_ACP_OPENS, `${JSON.stringify({ method, sessionId, cwd, additionalDirectories, ...filtered, ...ceiling, ...servers, ...options, ...writeRoots, ...(method === 'session/fork' ? { _meta: meta ?? null } : {}) })}\n`)
  }
}
// What an open's reply says of the folders its conversation may change: the list the open carried, echoed as the bridge's
// guard does, or whatever FAKE_ACP_WRITE_ROOTS_ECHO says. Nothing for an agent that does not echo, and for an open that
// carried no list.
const writeRootsEcho = (meta, method) => {
  const mode = process.env.FAKE_ACP_WRITE_ROOTS
  if (mode !== '1' && !(mode === 'new-only' && method === 'session/new')) return {}
  const echoed = process.env.FAKE_ACP_WRITE_ROOTS_ECHO ? JSON.parse(process.env.FAKE_ACP_WRITE_ROOTS_ECHO) : meta?.harnessdesk?.writeRoots
  return echoed === undefined ? {} : { _meta: { harnessdesk: { writeRoots: echoed } } }
}
const CONFIG_MODEL_ONLY = process.env.FAKE_ACP_CONFIG_MODEL_ONLY === '1'
// FAKE_ACP_CONFIG_MODEL_EFFORT=1, with FAKE_ACP_CONFIG_MODEL_ONLY=1, plays an
// agent whose model control declares levels for `large` alone, in the
// choice's own `_meta` — the shape #1023 found: a real per-model declaration
// on one choice, nothing on the other.
const CONFIG_MODEL_EFFORT = process.env.FAKE_ACP_CONFIG_MODEL_EFFORT === '1'
// FAKE_ACP_GROUPED_MODELS offers the model control the way DeepSeek Harness's
// own ACP server does: choices grouped by provider, each value an opaque
// JSON-encoded [provider, model] pair rather than a readable id.
const GROUPED_MODELS = process.env.FAKE_ACP_GROUPED_MODELS === '1'
// FAKE_ACP_NO_MODELS=1 plays an agent that names no model at all: no `models`
// block on new or load, and no model config option.
const NO_MODELS = process.env.FAKE_ACP_NO_MODELS === '1'
// FAKE_ACP_RESUME_ONLY plays DeepSeek Harness's own server: it keeps a store
// and offers `session/resume`, which restores a conversation without replaying
// it, and has no `session/load` at all.
const RESUME_ONLY = process.env.FAKE_ACP_RESUME_ONLY === '1'
// FAKE_ACP_RESUME_NO_MODES=1 has that resume leave out its modes, as an agent does that comes back without saying which
// permission it is on.
const RESUME_NO_MODES = process.env.FAKE_ACP_RESUME_NO_MODES === '1'
// FAKE_ACP_LIST_ONLY plays an agent that lists what it keeps and can open none of it again.
const LIST_ONLY = process.env.FAKE_ACP_LIST_ONLY === '1'
// FAKE_ACP_LOAD_REPLAYS_NOTHING=1 plays the bridge whose transcript cannot be
// read back (packages/cursor-acp): it declares `loadSession`, and a load opens
// the conversation with its context intact and replays none of it.
const LOAD_REPLAYS_NOTHING = process.env.FAKE_ACP_LOAD_REPLAYS_NOTHING === '1'
const groupedValue = (model) => JSON.stringify(['house', model])
const readStore = () => {
  if (!STORE) return {}
  try { return JSON.parse(readFileSync(STORE, 'utf8')) } catch { return {} }
}
const writeStore = (data) => {
  // Write beside it and rename over it, so a test reading the store never
  // sees a half-written file (#2577).
  if (STORE) { const temp = `${STORE}.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify(data)); renameSync(temp, STORE) }
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
// `data` is optional and rarely used, but real agents lean on it: Claude Code
// answers a load it cannot serve with a terse message and the reason in
// `data.details`, which is the half a user can act on.
const fail = (id, message, data) =>
  send({ jsonrpc: '2.0', id, error: { code: -32600, message, ...(data ? { data } : {}) } })
const notify = (method, params) => send({ jsonrpc: '2.0', method, params })

let nextOutgoingId = 1000
/** What the client said it can do, read by the scenarios that depend on it. */
let clientCapabilities = {}
const pendingOutgoing = new Map()
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++nextOutgoingId
    pendingOutgoing.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })

let sessionCounter = 0
const sessions = new Map()
const helpers = new Map()
const lifetime = (event) => {
  if (process.env.FAKE_ACP_LIFETIME) appendFileSync(process.env.FAKE_ACP_LIFETIME, JSON.stringify({ pid: process.pid, ...event }) + '\n')
}
lifetime({ type: 'bridge' })
const cancelled = new Set()

const newSession = (id0, cwd) => {
  const id = id0 ?? `acp-session-${process.pid}-${Date.now().toString(36)}-${++sessionCounter}`
  const state = {
    id,
    // Where the conversation ran. A real agent stores this and hands it back
    // when the session is listed, which is the only way a client can know
    // where to reopen it.
    cwd: cwd ?? '/w',
    modeId: 'chatty',
    modelId: 'small',
    options: {
      mode: 'default',
      voice: 'plain',
      verbose: false,
      auto_approve: false,
      ponder: 'default',
      // A control that exists but cannot be moved — see `configOptionsOf`.
      wide: false,
      ...(process.env.FAKE_ACP_CLAIMS_HOST_APPROVALS === '1' ? { 'harnessdesk.approvals': 'ask' } : {}),
    },
  }
  sessions.set(id, state)
  if (process.env.FAKE_ACP_LIFETIME) {
    const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    helpers.set(id, helper)
    lifetime({ type: 'open', sessionId: id, helper: helper.pid })
  }
  return state
}

// FAKE_ACP_EXTRA_MODES=<id,id> adds modes to the two every session has: a
// permission posture (`yolo`) or a planning mode (`plan`) of the agent's own.
const EXTRA_MODES = (process.env.FAKE_ACP_EXTRA_MODES ?? '').split(',').filter(Boolean)
const availableModes = () => [
  { id: 'chatty', name: 'Chatty', description: 'Talks a lot.' },
  { id: 'terse', name: 'Terse' },
  ...EXTRA_MODES.map((mode) => ({ id: mode, name: mode })),
]

// FAKE_ACP_LATE_WORD=1 answers a mode or a model pick and says where it landed
// 30 ms later, or, where another pick comes first, while that one is open: a
// word sent after its answer has no other place in the stream.
const LATE_WORD = process.env.FAKE_ACP_LATE_WORD === '1'
let lateWord = null
const sayLateWord = () => { const say = lateWord; lateWord = null; say?.() }
const announce = (say) => {
  if (!LATE_WORD) return say()
  lateWord = say
  setTimeout(() => { if (lateWord === say) sayLateWord() }, 30)
}

const declaredOptionsOf = (state) => [
  ...(process.env.FAKE_ACP_CONFIG_MODE === '1' ? [{
    id: 'mode',
    name: 'Session Mode',
    category: 'mode',
    type: 'select',
    currentValue: state.options.mode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'auto_edit', name: 'Auto Edit' },
      { value: 'yolo', name: 'YOLO' },
      // FAKE_ACP_MODE_PLAN=1 adds a planning mode, which the control names as one (`collaboration`).
      ...(process.env.FAKE_ACP_MODE_PLAN === '1' ? [{ value: 'plan', name: 'Plan' }] : []),
    ],
    ...(process.env.FAKE_ACP_MODE_PLAN === '1' ? { _meta: { harnessdesk: { collaboration: { planValue: 'plan', actValue: 'default' } } } } : {}),
    // FAKE_ACP_MODE_RISKS=1 ranks the three from careful to wide and marks the two that widen, as a bridge that vouches
    // for its permission list does.
    ...(process.env.FAKE_ACP_MODE_RISKS === '1' ? { _meta: { harnessdesk: { carefulOrder: ['default', 'auto_edit', 'yolo'], risks: { auto_edit: 'elevated', yolo: 'high' } } } } : {}),
  }] : []),
  ...(GROUPED_MODELS ? [{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: groupedValue(state.modelId),
    options: [{
      group: 'house',
      name: 'House models',
      options: [
        { value: groupedValue('small'), name: 'Small' },
        { value: groupedValue('large'), name: 'Large', description: 'The big one.' },
      ],
    }],
  }] : []),
  ...(CONFIG_MODEL_ONLY ? [{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: state.modelId,
    options: [
      ...(process.env.FAKE_ACP_MODEL_ALIAS === '1'
        ? [{ value: 'default', name: 'Large', _meta: { harnessdesk: { aliasOf: 'large' } } }]
        : []),
      { value: 'small', name: 'Small' },
      {
        value: 'large',
        name: 'Large',
        ...(CONFIG_MODEL_EFFORT
          ? {
              _meta: {
                harnessdesk: {
                  effortLevels: [
                    { id: 'brief', label: 'Brief' },
                    { id: 'long', label: 'Long' },
                    { id: 'eternal', label: 'Eternal' },
                  ],
                },
              },
            }
          : {}),
      },
    ],
  }] : []),
  {
    id: 'voice',
    name: 'Voice',
    description: 'How the fake answers.',
    type: 'select',
    currentValue: state.options.voice,
    ...(process.env.FAKE_MODEL_STATUS ? { _meta: { harnessdesk: {
      modelStatus: state.options.voice === 'plain' ? JSON.parse(process.env.FAKE_MODEL_STATUS) : '',
    } } } : {}),
    options: [
      { value: 'plain', name: 'Plain' },
      { value: 'pirate', name: 'Pirate', description: 'Yarr.' },
    ],
  },
  {
    id: 'verbose',
    name: 'Verbose',
    type: 'toggle',
    currentValue: state.options.verbose,
    ...(process.env.FAKE_MODEL_STATUS ? { _meta: { harnessdesk: {
      modelStatus: !state.options.verbose ? JSON.parse(process.env.FAKE_MODEL_STATUS) : '',
    } } } : {}),
  },
  // FAKE_ACP_NO_AUTO_APPROVE=1 plays an agent that asks for every call and
  // declares no permission control at all, so the host's own stands in.
  // The prompts `declare permissions` and `withdraw permissions` play one that
  // declares a control of its own later, and takes it away again.
  ...(process.env.FAKE_ACP_NO_AUTO_APPROVE === '1' && !state.declaresPermissions ? [] : [{
    id: 'auto_approve',
    name: 'Auto-approve tools',
    description: 'Automatically approve all tool calls without asking for permission.',
    // Cline 3.x reports the ACP-native boolean shape rather than the older
    // toggle spelling; keep the fixture on the wire shape we need to support.
    type: 'boolean',
    currentValue: state.options.auto_approve,
  }]),
  // FAKE_ACP_CLAIMS_HOST_APPROVALS=1 plays an agent that declares a control
  // under the host's own Approvals id: the host must never write to it.
  ...(process.env.FAKE_ACP_CLAIMS_HOST_APPROVALS === '1' ? [{
    id: 'harnessdesk.approvals',
    name: 'Approvals',
    type: 'select',
    currentValue: state.options['harnessdesk.approvals'],
    options: [{ value: 'ask', name: 'Ask' }, { value: 'allow', name: 'Allow' }],
  }] : []),
  // A thought-level control the un-Codex way: the levels belong to whatever
  // model is current, which is all a conforming agent can declare.
  // A control the agent declares, shows the state of, and will not let you
  // change. A family with one context window greys the wider-window control,
  // which reads `false` because that is what it is. Setting
  // it to `false` is asking for what is already true, and must be allowed;
  // setting it to `true` is asking for something this agent cannot do.
  {
    id: 'wide',
    name: 'Wide window',
    type: 'toggle',
    currentValue: state.options.wide,
    disabled: 'The fake has one window; there is no wider one to switch to.',
  },
  {
    id: 'ponder',
    name: 'Pondering',
    description: 'How long the fake stares into the middle distance.',
    category: 'thought_level',
    type: 'select',
    currentValue: state.options.ponder,
    options: [
      { value: 'default', name: 'Default', description: "The fake's own choice." },
      { value: 'brief', name: 'Brief' },
      { value: 'long', name: 'Long' },
    ],
  },
]

// What the session declares: a control the peer cannot honour on this open is greyed, with its reason.
const configOptionsOf = (state) => declaredOptionsOf(state).map((option) => state.greyed?.has(option.id)
  ? { ...option, disabled: 'The fake cannot honour this control until a turn has taught it.' }
  : option)

const update = (sessionId, body) => notify('session/update', { sessionId, update: body })

const runPrompt = async (id, params) => {
  const state = sessions.get(params.sessionId)
  if (!state) return fail(id, `no session ${params.sessionId}`)
  const text = (params.prompt ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join(' ')

  const say = (chunk) =>
    update(state.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } })

  if (text === 'wait for steer') {
    state.waitingPrompt = id
    say('waiting')
    return
  }
  if (text === 'two messages by id') {
    // DeepSeek Harness's shape when a subagent reports mid-prompt: one
    // committed message, then another, each chunk carrying its message id.
    const chunk = (kind, messageId, words) => update(state.id, {
      sessionUpdate: kind, content: { type: 'text', text: words }, ...(messageId ? { messageId } : {}),
    })
    chunk('agent_thought_chunk', 'm1', 'pondering')
    chunk('agent_message_chunk', 'm1', 'Started a helper; ')
    chunk('agent_message_chunk', 'm1', 'waiting.')
    chunk('agent_message_chunk', 'm2', 'The helper reported.')
    chunk('agent_message_chunk', null, ' Done.')
    chunk('agent_thought_chunk', 'm3', 'first')
    chunk('agent_thought_chunk', 'm4', 'second')
    return reply(id, { stopReason: 'end_turn' })
  }
  if (process.env.FAKE_ACP_GOALS && text.startsWith('/goal ')) {
    const objective = text.slice(6)
    update(state.id, { sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { goal: objective === 'clear' ? null : { objective, status: 'active', controlMethod: '_session/goal' } } } } })
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.startsWith('git-steer-run ')) {
    const request = JSON.parse(text.slice('git-steer-run '.length)), command = [request.binary, ...request.args].join(' ')
    update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'git-write', title: command, kind: 'execute', status: 'in_progress', rawInput: { command } })
    const child = spawn(request.binary, request.args, { cwd: state.cwd, env: process.env })
    let output = ''
    child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
    child.on('close', code => {
      update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'git-write', status: code === 0 ? 'completed' : 'failed', rawOutput: { stdout: output, exitCode: code } })
      reply(id, { stopReason: 'end_turn' })
    })
    return
  }
  if (text.includes('run a tool in this session')) {
    const { execFileSync } = await import('node:child_process')
    say(execFileSync('/bin/pwd', { cwd: state.cwd, encoding: 'utf8' }).trim())
    return reply(id, { stopReason: 'end_turn' })
  }

  if (process.env.FAKE_ACP_PROMPT_AUTH_REQUIRED === '1') {
    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32000,
        message: 'Please log in to use Devin. Use `/login` to authenticate again.',
      },
    })
    return
  }

  if (text === 'use the rejected key') {
    const refusal = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: JSON.stringify({ error: { message: JSON.stringify(refusal) } }) } })
    return
  }

  if (text.includes('use a model blocked by data policy')) {
    send({ jsonrpc: '2.0', id, error: {
      code: -32603,
      message: 'Internal error',
      data: {
        message: 'All providers for this model train on request data. Change the policy at https://example.com/privacy to proceed.',
        status: 400,
      },
    } })
    return
  }

  // A prompt that says "spend the window" is refused the way a provider's spent window arrives over ACP: a bare
  // Internal error whose data is the provider's own JSON, stating when the window comes back.
  if (text.includes('spend the window')) {
    const field = text.includes('top-level message') ? 'message' : text.includes('top-level details') ? 'details' : null
    const reset = text.includes('absolute reset') ? { resetsAt: Date.now() + 6_840_000 } : { retryAfterMs: 6_840_000 }
    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: 'Internal error',
        data: field ? { [field]: 'Usage limit reached', ...reset } : { type: 'error', error: { type: 'GoUsageLimitError', message: 'Go usage limit exceeded' }, metadata: { limitName: '5 hour' }, ...reset },
      },
    })
    return
  }

  // FAKE_ACP_PROMPT_ERROR=1 refuses every prompt; a prompt that says "reject this prompt" refuses only itself.
  if (process.env.FAKE_ACP_PROMPT_ERROR === '1' || text.includes('reject this prompt')) {
    send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: 'Internal server error: model backend timed out',
      },
    })
    return
  }

  if (handleTaskPrompt(state, text.trim())) {
    say('ok.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('echo blocks')) {
    say(JSON.stringify(params.prompt ?? []))
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('omit stop reason')) {
    say('finished without explicit stop reason')
    return reply(id, { usage: null })
  }

  if (text.includes('null stop reason')) {
    say('finished with null stop reason')
    return reply(id, { stopReason: null })
  }

  if (text.includes('fail with detail')) {
    return fail(id, 'Internal error', { details: 'the session is owned by another process' })
  }

  // "start a subagent" plays DeepSeek Harness's `subagent` tool, as measured
  // on 0.2.2-rc.2: the prompt starts a child process and waits on it; a
  // cancel settles the prompt as cancelled at once, and the child runs on,
  // the agent speaking for it with no prompt open, until the session is
  // closed. FAKE_ACP_SUBAGENTS=<file> records each child's pid as it starts.
  // FAKE_ACP_IGNORE_CANCEL=1 plays a prompt that never settles on the cancel:
  // only the close ends it, and as an error. FAKE_ACP_ASK_AFTER_CANCEL=1 has
  // the subagent ask for a permission once the cancel arrives, and records
  // the answer in the sequence file.
  if (text.includes('start a subagent')) {
    if (STORE) {
      const store = readStore()
      const entry = store[state.id] ?? { sessionId: state.id, cwd: state.cwd, title: 'A chat about a subagent', updatedAt: new Date().toISOString(), turns: [] }
      entry.turns.push([text])
      store[state.id] = entry
      writeStore(store)
    }
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    if (process.env.FAKE_ACP_SUBAGENTS) appendFileSync(process.env.FAKE_ACP_SUBAGENTS, `${child.pid}\n`)
    let ticks = 0
    const subagent = { child, closed: false, ticker: setInterval(() => say(`subagent still working ${++ticks}.`), 20) }
    state.subagent = subagent
    if (process.env.FAKE_ACP_DELEGATION_TOOL) {
      update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'spawn-child', title: 'subagent', status: 'in_progress', rawInput: { name: 'helper', description: 'Read the fixture' } })
      update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'spawn-child', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'started subagent helper' } }] })
    }
    say('started a subagent.')
    // A cancelled prompt can settle without a desk interrupt; the child
    // still lives, so the next Stop has to find it from the tool alone.
    if (process.env.FAKE_ACP_CHILD_CANCELS_ROOT) {
      say('subagent still working after the root is cancelled.')
      return reply(id, { stopReason: 'cancelled' })
    }
    let asked = false
    for (;;) {
      if (subagent.closed) return fail(id, 'Internal error', { details: 'the session was closed' })
      if (cancelled.has(state.id) && process.env.FAKE_ACP_ASK_AFTER_CANCEL && !asked) {
        asked = true
        void request('session/request_permission', {
          sessionId: state.id,
          toolCall: { toolCallId: 'subagent-ask', title: 'Run the subagent\'s command', kind: 'execute' },
          options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
        }).then(({ outcome }) => sequence(`permission ${outcome.outcome}`), () => sequence('permission failed'))
      }
      if (cancelled.has(state.id) && !process.env.FAKE_ACP_IGNORE_CANCEL) {
        cancelled.delete(state.id)
        return reply(id, { stopReason: 'cancelled' })
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  if (text.includes('slow')) {
    for (let waited = 0; waited < 10_000; waited += 50) {
      if (cancelled.has(state.id)) {
        cancelled.delete(state.id)
        return reply(id, { stopReason: 'cancelled' })
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    say('finally.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('think')) {
    update(state.id, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'pondering quietly' },
    })
  }

  if (text.includes('ask an idle unshowable form')) {
    setTimeout(() => {
      void request('elicitation/create', {
        mode: 'form', sessionId: state.id, message: 'How many?',
        requestedSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] },
      }).then(response => {
        if (process.env.FAKE_ACP_IDLE_FORM_RESULT) writeFileSync(process.env.FAKE_ACP_IDLE_FORM_RESULT, JSON.stringify(response))
      })
    }, 30)
    return reply(id, { stopReason: 'end_turn' })
  }

  // A sub-agent that outlives its turn and then needs the person: the question comes with no turn open.
  if (text.includes('ask for leave after the turn')) {
    setTimeout(() => void request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'late-ask', title: 'Run the deploy script', kind: 'execute' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    }).catch(() => {}), 30)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask outside a session')) {
    // A request-scoped form, as an agent sends one while signing in or being
    // set up: it names the client request it belongs to, not a session.
    const response = await request('elicitation/create', {
      mode: 'form',
      requestId: 'auth-1',
      message: 'Which workspace should this sign-in use?',
      requestedSchema: { type: 'object', properties: { workspace: { type: 'string', enum: ['personal', 'team'] } }, required: ['workspace'] },
    })
    say(`form ${JSON.stringify(response)}.`)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask by form') || text.includes('ask an unshowable form')) {
    // What OpenCode's question tool sends when the client can show a form:
    // one field per question, a titled `oneOf` (or an array of titled
    // `anyOf` items for several answers), each with an optional free-text
    // companion. Without the capability it answers itself, as OpenCode does.
    if (!clientCapabilities.elicitation?.form) {
      say('nobody to ask; picking myself.')
      return reply(id, { stopReason: 'end_turn' })
    }
    const requestedSchema = text.includes('unshowable')
      ? { type: 'object', properties: { count: { type: 'integer', title: 'How many?' } }, required: ['count'] }
      : {
          type: 'object',
          properties: {
            q0: {
              type: 'string',
              title: 'Quantity',
              description: 'What should minus do at quantity 1?',
              oneOf: [
                { const: 'keep', title: 'Stop at 1', description: 'Remove stays the only way out.' },
                { const: 'remove', title: 'Remove the line' },
              ],
            },
            q0_other: { type: 'string', title: 'Quantity (other)', description: 'Type your own answer' },
            q1: {
              type: 'array',
              title: 'Checks',
              description: 'Which checks should run?',
              items: { anyOf: [{ const: 'unit', title: 'Unit tests' }, { const: 'browser', title: 'Browser' }] },
            },
            q2: { type: 'boolean', title: 'Commit when done?' },
          },
          required: ['q0'],
        }
    const response = await request('elicitation/create', {
      mode: 'form',
      sessionId: state.id,
      toolCallId: 'ask-form-1',
      message: 'Questions',
      requestedSchema,
    })
    say(`form ${JSON.stringify(response)}.`)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask me')) {
    // What our Claude bridge sends for one `AskUserQuestion`: a permission
    // request whose options are the answers, the question beside them.
    const question = {
      question: 'Which library should we use?',
      header: 'Library',
      multiSelect: false,
      options: [
        { label: 'date-fns', description: 'Small, tree-shakeable.' },
        { label: 'dayjs', description: 'Moment-compatible API.' },
      ],
    }
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'ask-1', title: question.question, kind: 'think', rawInput: { questions: [question] } },
      options: [
        { optionId: 'answer-0', name: 'date-fns', kind: 'allow_once' },
        { optionId: 'answer-1', name: 'dayjs', kind: 'allow_once' },
      ],
      _meta: { harnessdesk: { question } },
    })
    const chosen = outcome.outcome === 'selected' ? outcome.optionId : 'none'
    say(`you chose ${chosen}.`)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('notice me')) {
    // A user-role chunk the agent owns up to as its own housekeeping, live:
    // what DeepSeek Harness relays when a child reports back.
    update(state.id, {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text: 'Agent child-1 sent a message: tests pass.' },
      _meta: { harnessdesk: { notice: true, from: { kind: 'agent-message', senderSessionId: 'child-1' } } },
    })
    say('noted.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('use the desk tool with provenance')) {
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'tc-desk', title: 'Claim the next card', kind: 'other', rawInput: { board: 'release' } },
      options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }],
      _meta: { harnessdesk: { flowBoardTool: { server: 'harnessdesk', tool: 'mcp__harnessdesk__claim_next' } } },
    })
    say(outcome.outcome === 'selected' ? 'allowed.' : 'denied.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('run the skill shell line')) {
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'tc-skill-shell', title: 'Run a command for the skill \u201cnotes\u201d', kind: 'execute', rawInput: { command: 'git log -1' } },
      options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }],
      _meta: { harnessdesk: { skillShell: { skill: 'notes', command: 'git log -1', invokedBy: 'user' } } },
    })
    say(outcome.outcome === 'selected' && outcome.optionId === 'yes' ? 'allowed.' : 'denied.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('use the Gemini board tool')) {
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'tc-gemini-board', title: 'list_intents (harnessdesk MCP Server)', kind: 'other' },
      options: [
        { optionId: 'proceed_always_server', name: 'Allow all server tools for this session', kind: 'allow_always' },
        { optionId: 'proceed_always_tool', name: 'Allow tool for this session', kind: 'allow_always' },
        { optionId: 'proceed_always_and_save', name: 'Allow tool for all future sessions', kind: 'allow_always' },
        { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
      ],
    })
    say(outcome.outcome === 'selected' ? 'allowed.' : 'denied.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // Several permission requests in one turn, one after another:
  // `ceiling permissions [toolCall, ...]`. An entry `{ "notice": toolCall }`
  // sends that call as a tool notice instead, between the requests.
  if (text.startsWith('ceiling permissions ')) {
    const outcomes = []
    for (const toolCall of JSON.parse(text.slice('ceiling permissions '.length))) {
      if (toolCall.notice) {
        update(state.id, { sessionUpdate: 'tool_call', status: 'pending', ...toolCall.notice })
        continue
      }
      const { outcome } = await request('session/request_permission', {
        sessionId: state.id, toolCall,
        options: [
          { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
      })
      outcomes.push(outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome)
    }
    say(outcomes.join(' '))
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.startsWith('ceiling permission ')) {
    const input = JSON.parse(text.slice('ceiling permission '.length))
    const toolCall = input.toolCall ?? input
    // A request with a `gate` asks only once that file exists: a turn that is running while the desk does something to its conversation.
    while (input.gate && !existsSync(input.gate)) await new Promise(resolve => setTimeout(resolve, 10))
    // The fork fixture's native guard uses only the ceiling actually received.
    if (process.env.FAKE_ACP_READ_CEILING === '1' && state.forkCeiling === 'read' && ['edit', 'execute'].includes(toolCall.kind)) {
      say('denied.')
      return reply(id, { stopReason: 'end_turn' })
    }
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id, toolCall,
      ...(input._meta ? { _meta: input._meta } : {}),
      options: input.options ?? [
        { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    })
    const allowed = outcome.outcome === 'selected' && outcome.optionId === 'yes'
    say(input.reportOutcome ? JSON.stringify(outcome) : allowed ? 'allowed.' : 'denied.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('approve edits')) {
    const toolCallId = 'edit-call-17'
    const changes = {
      kind: 'edit',
      locations: [{ path: 'src/data.js', line: 2 }],
      content: [
        { type: 'diff', path: 'src/data.js', oldText: 'const n = 1\n', newText: 'const n = 2\n' },
        { type: 'diff', path: 'test/data.js', oldText: '', newText: 'check()\n' },
      ],
    }
    if (!text.includes('request only')) {
      update(state.id, { sessionUpdate: 'tool_call', toolCallId, title: 'edit_file', status: 'pending', ...changes })
      update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'unrelated', kind: 'edit', locations: [{ path: 'unrelated.js' }] })
    }
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId, title: 'Run edit_file?', ...(text.includes('request only') ? changes : {}),
        // A change on a request that runs a command.
        ...(text.includes('with a command') ? { title: 'Edit src/data.js', kind: 'execute', rawInput: { command: 'node tool.js' } } : {}) },
      options: [
        { optionId: 'edit/allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'edit/decline', name: 'Decline', kind: 'reject_once' },
      ],
    })
    // Grok and others report a refused call as failed, the same as one that ran and broke.
    if (text.includes('fail on decline') && outcome.outcome === 'selected' && outcome.optionId === 'edit/decline') {
      update(state.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
    }
    say(outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask for the browser')) {
    // A tool from another MCP server, titled by its wire name; this agent ends its whole turn on a refusal.
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: {
        toolCallId: 'browser-call-1',
        title: 'page-tools__new_page',
        kind: 'other',
        rawInput: { url: 'http://127.0.0.1:5173/', isolatedContext: 'preview', timeout: 5000, pages: ['a'] },
      },
      options: [
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      ],
    })
    if (outcome.outcome === 'selected' && outcome.optionId === 'deny') return reply(id, { stopReason: 'cancelled' })
    say('opened the page.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask after the turn')) {
    // A permission request sent between turns, as a background task might.
    setTimeout(() => {
      void request('session/request_permission', {
        sessionId: state.id,
        toolCall: { toolCallId: 'tc-between', title: 'poke_between_turns', kind: 'other' },
        options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
      }).then(({ outcome }) => sequence(`permission ${outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome}`), () => sequence('permission failed'))
    }, 30)
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.startsWith('sandbox site')) {
    const toolCallId = 'tc-site'
    const options = [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    if (text.includes('command')) {
      const command = { toolCallId, title: 'Command', kind: 'execute', rawInput: { command: 'curl https://example.com' } }
      update(state.id, { sessionUpdate: 'tool_call', ...command, status: 'pending' })
      await request('session/request_permission', { sessionId: state.id, toolCall: command, options })
    }
    const toolCall = { toolCallId, title: text.includes('unrelated') ? 'LookupSite' : 'SandboxNetworkAccess', kind: 'other',
      rawInput: text.includes('port') ? { host: 'example.com', port: 8443, protocol: 'https' } : { host: 'example.com' } }
    if (!text.includes('command')) update(state.id, { sessionUpdate: 'tool_call', ...toolCall, status: 'pending' })
    const answer = request('session/request_permission', { sessionId: state.id, toolCall, options })
    if (text.includes('expires')) {
      update(state.id, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
      // Keep the turn open until the client settles the unanswered request.
      await answer
    } else {
      const { outcome } = await answer
      update(state.id, { sessionUpdate: 'tool_call_update', toolCallId, status: outcome.optionId === 'yes' ? 'completed' : 'failed' })
      // A Stop withdraws the request; the prompt ends the way a cancel does.
      if (outcome.outcome === 'cancelled') return reply(id, { stopReason: 'cancelled' })
    }
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('ask and move on')) {
    // An agent that asks, then ends its prompt without waiting for the answer.
    void request('session/request_permission', {
      sessionId: state.id,
      toolCall: { toolCallId: 'tc-moved-on', title: 'poke_the_other_thing', kind: 'other' },
      options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    }).then(({ outcome }) => sequence(`permission ${outcome.outcome}`), () => sequence('permission failed'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    say('moved on.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // An edit and a command, both waiting for a yes. Once the edit is answered the command is dropped, as an agent that
  // runs a group of steps does when one of them is refused; 'later' drops it only after the agent has gone on.
  if (text.includes('an edit beside a command')) {
    const options = [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
    const ask = (toolCallId, title, kind, rawInput) => {
      update(state.id, { sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'pending', rawInput })
      return request('session/request_permission', { sessionId: state.id, toolCall: { toolCallId, title, kind, rawInput }, options })
    }
    const edit = ask('tc-edit', 'Edit notes.md', 'edit', { file_path: 'notes.md' })
    void ask('tc-beside', 'npm test', 'execute', { command: 'npm test' }).catch(() => {})
    const { outcome } = await edit
    const refused = outcome.optionId === 'no'
    update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-edit', status: refused ? 'failed' : 'completed' })
    if (text.includes('left open')) return reply(id, { stopReason: 'end_turn' })
    if (text.includes('later')) say('going on.')
    await new Promise((resolve) => setTimeout(resolve, 100))
    update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-beside', status: 'failed', rawOutput: 'The tool use was cancelled.' })
    say('left as it is.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // A shell call that reports its result while the turn is being cancelled.
  if (text.startsWith('runheld ')) {
    const variant = text.split(' ').at(-1)
    const title = variant.startsWith('named') ? 'Wait for the scripted process' : 'Terminal'
    const rawInput = variant === 'terminal-only' ? undefined : { command: 'sleep 60' }
    const failure = { sessionUpdate: 'tool_call_update', toolCallId: 'before-stop', status: 'failed', rawOutput: { exitCode: 1 } }
    update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'before-stop', kind: 'execute', title: 'Terminal', status: 'in_progress', rawInput: { command: 'false' } })
    update(state.id, failure)
    update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'cut-command', kind: 'execute', title, status: 'in_progress', rawInput })
    while (!cancelled.has(state.id)) await new Promise((resolve) => setTimeout(resolve, 10))
    cancelled.delete(state.id)
    update(state.id, failure)
    const completed = variant.endsWith('completed') || variant === 'named-success'
    const exitCode = variant === 'named-success' ? 0 : completed ? 130 : 137
    update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'cut-command',
      status: completed ? 'completed' : 'failed', rawOutput: { success: { exit_code: exitCode } },
    })
    return reply(id, { stopReason: 'cancelled' })
  }

  // A cancellation can also carry a model-facing note that the user declined.
  if (text.includes('run a step until stopped')) {
    update(state.id, { sessionUpdate: 'tool_call', toolCallId: 'tc-cut', title: 'run_page_script', kind: 'other', status: 'in_progress', rawInput: { script: 'reload()' } })
    while (!cancelled.has(state.id)) await new Promise((resolve) => setTimeout(resolve, 10))
    cancelled.delete(state.id)
    update(state.id, {
      sessionUpdate: 'tool_call_update', toolCallId: 'tc-cut', status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: "The user doesn't want to proceed with this tool use. The tool use was rejected." } }],
      rawOutput: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
    })
    return reply(id, { stopReason: 'cancelled' })
  }

  if (text.includes('use the tool')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'poke_the_thing',
      kind: 'other',
      status: 'pending',
      rawInput: { target: 'the thing' },
    })
    if (state.options.auto_approve) {
      update(state.id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
        rawOutput: { poked: true },
      })
      say('poked it.')
      return reply(id, { stopReason: 'end_turn' })
    }
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      // A real agent says why: Claude Code and DeepSeek Harness both attach
      // the explanation to the request's own tool call, as content blocks.
      toolCall: {
        toolCallId: 'tc-1',
        title: 'poke_the_thing',
        content: [{ type: 'content', content: { type: 'text', text: 'the thing is outside the workspace' } }],
      },
      options: [
        { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    })
    if (outcome.outcome === 'selected' && outcome.optionId !== 'no') {
      update(state.id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
        rawOutput: { poked: true },
      })
      say('poked it.')
      return reply(id, { stopReason: 'end_turn' })
    }
    update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'failed' })
    say('fine, not poking it.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('use tool with malformed content')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-null-block',
      title: 'poke_with_null_block',
      kind: 'other',
      status: 'pending',
      rawInput: { target: 'the thing' },
    })
    const { outcome } = await request('session/request_permission', {
      sessionId: state.id,
      toolCall: {
        toolCallId: 'tc-null-block',
        title: 'poke_with_null_block',
        content: [null, { type: 'content', content: { type: 'text', text: 'reason despite null block' } }],
      },
      options: [
        { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    })
    if (outcome.outcome === 'selected' && outcome.optionId !== 'no') {
      update(state.id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-null-block',
        status: 'completed',
        rawOutput: { poked: true },
      })
      say('poked it.')
      return reply(id, { stopReason: 'end_turn' })
    }
    update(state.id, { sessionUpdate: 'tool_call_update', toolCallId: 'tc-null-block', status: 'failed' })
    say('fine, not poking it.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.includes('tool update with null content')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-null-content',
      title: 'test_tool',
      kind: 'other',
      status: 'pending',
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-null-content',
      status: 'completed',
      content: [null, { type: 'content', content: null }],
      rawOutput: { ok: true },
    })
    say('handled null content update.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // The way DeepSeek Harness's own server reports a call: no rawOutput at
  // all, the output as a text `content` block on the completing update.
  if (text.includes('output as content')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-content',
      title: 'bash',
      kind: 'other',
      status: 'in_progress',
      rawInput: { command: 'ls -a', description: 'List all entries' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-content',
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: '.\n..\nREADME.md\n' } },
        { type: 'content', content: { type: 'text', text: 'second block' } },
      ],
    })
    say('listed.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // #961 review P3: a call whose first update carries a structured
  // `rawOutput`, and whose later, completing update carries only a plainer
  // text echo of the same thing (no `rawOutput` at all) — the structured
  // result must survive, not be overwritten by the later, plainer one.
  if (text.includes('structured then text')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-structured-then-text',
      title: 'bash',
      kind: 'other',
      status: 'in_progress',
      rawInput: { command: 'ls -a' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-structured-then-text',
      status: 'in_progress',
      rawOutput: { stdout: 'first, structured' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-structured-then-text',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'a later, plainer echo' } }],
    })
    say('done twice over.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // The same rule, for an image instead of text: a later, completing update
  // carries only a screenshot (no `rawOutput` at all) — the earlier update's
  // structured result must survive that too.
  if (text.includes('structured then image')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-structured-then-image',
      title: 'screenshot',
      kind: 'other',
      status: 'in_progress',
      rawInput: { command: 'screenshot' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-structured-then-image',
      status: 'in_progress',
      rawOutput: { path: '/tmp/shot.png' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-structured-then-image',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' } }],
    })
    say('captured.')
    return reply(id, { stopReason: 'end_turn' })
  }

  // The way Claude Code's bridge actually talks: one call announced twice —
  // the permission flow first, with a bare title, then the stream again with
  // the real input — and one call whose only notice is its completion.
  if (text.includes('announce twice')) {
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-twice',
      title: 'Terminal',
      kind: 'execute',
      status: 'pending',
    })
    update(state.id, {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-twice',
      title: '`cat notes.txt`',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'cat notes.txt', description: 'Show the notes' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-twice',
      status: 'completed',
      rawOutput: { stdout: 'the notes' },
    })
    update(state.id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-orphan',
      title: 'Read File',
      status: 'completed',
      rawOutput: { text: 'late but here' },
    })
    say('did both.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text === 'rename to blank') {
    // Whitespace is not a name — the client must not read this as the agent
    // clearing a title it never gave.
    update(state.id, { sessionUpdate: 'session_info_update', title: '   ' })
    say('tried to blank it.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text.startsWith('rename to ')) {
    // DSH's own fork, and the RFD any ACP agent may follow: a title, learned
    // mid-conversation rather than only the next time `session/list` is read.
    update(state.id, { sessionUpdate: 'session_info_update', title: text.slice('rename to '.length).trim() })
    say('renamed.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (text === 'plan with priority') {
    // A mix worth testing in one update: a well-formed entry with a
    // priority, one with none, and two an honest client must throw away — a
    // blank label and a status this client has never heard of. Schema-light
    // on purpose (see the adapter's own file), because a plan update is
    // exactly where an ACP agent of "varying fidelity" is likeliest to send
    // something half-shaped.
    update(state.id, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'ship the fix', status: 'in_progress', priority: 'high' },
        { content: 'write the tests', status: 'pending' },
        { content: '   ', status: 'pending' },
        { content: 'not a real status', status: 'blocked' },
      ],
    })
    say('planned.')
    return reply(id, { stopReason: 'end_turn' })
  }

  if (STORE) {
    const store = readStore()
    // Named the way an agent names a conversation — its own summary, not the
    // words the user typed. What the client shows must be this.
    const named = text.replace(/<context[^>]*>[\s\S]*?<\/context>/g, '').trim().slice(0, 40)
    const entry = store[state.id] ?? { sessionId: state.id, cwd: state.cwd, title: process.env.FAKE_ACP_PLACEHOLDER_TITLE ? `Session ${state.id}` : `A chat about ${named}`, updatedAt: new Date().toISOString(), turns: [] }
    // Stored the way Claude Code stores it: one entry per content block —
    // text as text, an image as the block itself, bytes and all.
    entry.turns.push(
      (params.prompt ?? [])
        .filter((block) => block.type === 'text' || block.type === 'image')
        .map((block) => (block.type === 'text' ? block.text : block)),
    )
    entry.updatedAt = new Date().toISOString()
    // FAKE_ACP_LATE_TITLE=<name> plays an agent that names a conversation
    // after its turn and never says so: the listing has no title while the
    // turn runs, then carries <name>, with no `session_info_update`.
    if (process.env.FAKE_ACP_LATE_TITLE) {
      entry.title = ''
      setTimeout(() => {
        const later = readStore()
        if (later[state.id]) { later[state.id].title = process.env.FAKE_ACP_LATE_TITLE; writeStore(later) }
      }, 10)
    }
    store[state.id] = entry
    writeStore(store)
  }
  const flavour = state.options.voice === 'pirate' ? 'yarr, ' : ''
  say(`${flavour}hearing: ${text}`)
  say(state.options.verbose ? ' …and at great length.' : ' done.')
  update(state.id, {
    sessionUpdate: 'plan',
    entries: [
      { content: 'listen', status: 'completed' },
      { content: 'answer', status: 'in_progress' },
    ],
  })
  if (text.includes('compose')) {
    // The `_meta` an agent attaches when it can say what the context is made
    // of, plus two segments the adapter must throw away: one with no tokens
    // and one with no id. `_meta` is where anyone may put anything.
    update(state.id, {
      sessionUpdate: 'usage_update',
      used: 4321,
      size: 32000,
      _meta: {
        harnessdesk: {
          contextBreakdown: {
            approximate: true,
            source: 'a fake meter',
            segments: [
              { id: 'system', label: 'System prompt', tokens: 700 },
              { id: 'tools', label: 'Tool schemas', tokens: 4300, count: 15 },
              { id: 'empty', label: 'Nothing', tokens: 0 },
              { label: 'Anonymous', tokens: 12 },
            ],
          },
        },
      },
    })
    // A second fill with no composition on it: the composition must survive,
    // because the two move on different events.
    update(state.id, { sessionUpdate: 'usage_update', used: 4400, size: 32000 })
    return reply(id, { stopReason: 'end_turn' })
  }
  // --- delegation, the extension channel -----------------------------------
  //
  // `deleg spawn` starts one and leaves it running; `deleg finish` reports the
  // same id as completed, which a later turn can do — that is the sequence
  // that put a second row on the wrong turn. `deleg floor` reports a child
  // whose output count is still a streaming placeholder. `deleg refused` and
  // `deleg cancelled` report a running child and then end the turn some way
  // other than as asked: the row is there, and the turn is not a finished one.
  // `deleg again` starts a second child, `d3`, after a stop ended the first,
  // and `deleg child-<name>` one of any other name.
  if (text.startsWith('deleg ')) {
    const [, verb] = text.split(/\s+/)
    const one = (over) => ({
      id: 'd1',
      label: 'Explore',
      prompt: 'look around',
      models: ['fake-child'],
      startedAt: 1,
      calls: 1,
      ...over,
    })
    if (verb === 'spawn' || verb === 'refused' || verb === 'cancelled') {
      notify('_harnessdesk/delegation/changed', {
        sessionId: state.id,
        delegations: [one({ state: 'running', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedReadTokens: 0, cachedWriteTokens: 0, outputExact: true } })],
        delegated: { inputTokens: 10, outputTokens: 2, totalTokens: 12, outputExact: true },
      })
    }
    if (verb === 'finish') {
      notify('_harnessdesk/delegation/changed', {
        sessionId: state.id,
        delegations: [one({ state: 'completed', endedAt: 2, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedReadTokens: 0, cachedWriteTokens: 0, outputExact: true } })],
        delegated: { inputTokens: 10, outputTokens: 2, totalTokens: 12, outputExact: true },
      })
    }
    if (verb === 'again') {
      notify('_harnessdesk/delegation/changed', {
        sessionId: state.id,
        delegations: [one({ id: 'd3', state: 'running' })],
      })
    }
    if (verb?.startsWith('child-')) {
      notify('_harnessdesk/delegation/changed', {
        sessionId: state.id,
        delegations: [one({ id: verb, state: 'running' })],
      })
    }
    if (verb === 'floor') {
      notify('_harnessdesk/delegation/changed', {
        sessionId: state.id,
        delegations: [one({ id: 'd2', state: 'running', usage: { inputTokens: 900, outputTokens: 1, totalTokens: 901, outputExact: false } })],
        delegated: { inputTokens: 900, outputTokens: 1, totalTokens: 901, outputExact: false },
      })
    }
    return reply(id, {
      stopReason: verb === 'refused' ? 'refusal' : verb === 'cancelled' ? 'cancelled' : 'end_turn',
    })
  }
  // A turn that reports cache writes, and one that says nothing about them —
  // the pair that decides whether a running total may claim to be exact.
  if (text === 'writes') {
    return reply(id, {
      stopReason: 'end_turn',
      usage: { totalTokens: 150, inputTokens: 100, outputTokens: 50, cachedReadTokens: 20, cachedWriteTokens: 50 },
    })
  }
  if (text === 'split') {
    return reply(id, {
      stopReason: 'end_turn',
      usage: { totalTokens: 170, inputTokens: 100, outputTokens: 20, cachedReadTokens: 20, cachedWriteTokens: 50 },
      _meta: { harnessdesk: { inputTokensAreUncached: true } },
    })
  }
  if (text === 'declare permissions' || text === 'withdraw permissions') {
    state.declaresPermissions = text === 'declare permissions'
    update(state.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsOf(state) })
    return reply(id, { stopReason: 'end_turn' })
  }
  if (text === 'nowrites') {
    return reply(id, {
      stopReason: 'end_turn',
      usage: { totalTokens: 60, inputTokens: 40, outputTokens: 20, cachedReadTokens: 10 },
    })
  }
  if (text.includes('quota')) {
    // Gemini CLI's way of counting a turn (0.59.0): no `usage`, no
    // `usage_update` — the sums in `_meta.quota`, then the same split per
    // model, which the adapter has no use for.
    return reply(id, {
      stopReason: 'end_turn',
      _meta: {
        quota: {
          token_count: { input_tokens: 12400, output_tokens: 380 },
          model_usage: [{ model: 'fake-flash', token_count: { input_tokens: 12400, output_tokens: 380 } }],
        },
      },
    })
  }
  if (text.includes('count')) {
    // ACP's unstable usage shapes, both halves: the fill as a session
    // update, the turn's tokens on the reply. Un-Claude, un-Codex numbers.
    update(state.id, { sessionUpdate: 'usage_update', used: 4321, size: 32000, cost: { amount: 0.5, currency: 'EUR' } })
    return reply(id, {
      stopReason: 'end_turn',
      usage: { totalTokens: 900, inputTokens: 800, outputTokens: 100, cachedReadTokens: 600, thoughtTokens: 25 },
    })
  }
  return reply(id, await closingReply(state))
}

/**
 * How an ordinary turn closes, for the rigs that photograph a usage ring.
 * Off unless set, so the adapter's own suite sees the plain reply.
 *  - FAKE_ACP_USAGE=quota answers as Gemini CLI does (0.59.0): no `usage`,
 *    the turn's tokens in `_meta.quota`.
 *  - FAKE_ACP_AGY_STORE=<a .gemini folder> answers as Antigravity's server
 *    does: nothing about usage on the wire, and the turn's model calls
 *    written to a conversation store laid out the way that server lays out
 *    its own, held open for as long as the agent runs.
 */
const closingReply = async (state) => {
  state.turn = (state.turn ?? 0) + 1
  if (process.env.FAKE_ACP_USAGE === 'quota') {
    const counts = { input_tokens: 11800 + 3100 * state.turn, output_tokens: 240 + 90 * state.turn }
    return {
      stopReason: 'end_turn',
      _meta: { quota: { token_count: counts, model_usage: [{ model: state.modelId, token_count: counts }] } },
    }
  }
  if (process.env.FAKE_ACP_AGY_STORE) await recordAgyCalls(state)
  return { stopReason: 'end_turn' }
}

const agyStores = new Map()

/** Two model calls a turn, the context growing call on call and most of it cached. */
const recordAgyCalls = async (state) => {
  let store = agyStores.get(state.id)
  if (!store) {
    const { DatabaseSync } = await import('node:sqlite')
    const folder = join(process.env.FAKE_ACP_AGY_STORE, 'antigravity-acp', 'conversations')
    mkdirSync(folder, { recursive: true })
    const db = new DatabaseSync(join(folder, `${state.id}.db`))
    db.exec('PRAGMA journal_mode=WAL')
    db.exec('CREATE TABLE IF NOT EXISTS `gen_metadata` (`idx` integer,`data` blob,`size` integer NOT NULL DEFAULT 0,PRIMARY KEY (`idx`))')
    store = { db, next: 0 }
    agyStores.set(state.id, store)
  }
  const cached = 9000 + 6500 * (state.turn - 1)
  for (const [input, read, thinking, response] of [
    [2400, cached, 310, 96],
    [1800, cached + 2600, 120, 180],
  ]) {
    const data = agyCall({ input, read, thinking, response })
    store.db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(store.next++, data, data.length)
  }
}

const pbVarint = (value) => {
  const out = []
  let rest = value
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  out.push(rest)
  return out
}
const pbInt = (field, value) => [...pbVarint(field * 8), ...pbVarint(value)]
const pbBytes = (field, body) => [...pbVarint(field * 8 + 2), ...pbVarint(body.length), ...body]

/** A `gen_metadata` row as Antigravity writes one: field 1 the call, field 4 in it Codeium's `ModelUsageStats`. */
const agyCall = ({ input, read, thinking, response }) =>
  Uint8Array.from(
    pbBytes(1, [
      ...pbInt(3, 326),
      ...pbBytes(4, [...pbInt(2, input), ...pbInt(3, thinking + response), ...pbInt(5, read), ...pbInt(9, thinking), ...pbInt(10, response)]),
      ...pbBytes(19, [...Buffer.from('gemini-3.8-flash')]),
    ]),
  )

/**
 * The background-task extension, agent side.
 *
 * Off unless FAKE_ACP_TASKS=1, because most ACP agents have no such concept
 * and the honest thing for them is to have no panel at all — that state needs
 * a fixture too, and it is this one with the flag unset.
 *
 * A prompt of `bg <command>` starts one, `endbg <id>` ends it. `bghelper <name>`
 * starts a sub-agent the agent keeps as a task, as Claude Code does; one named
 * `stubborn` cannot be stopped, and a stop of `silent` is never answered. The whole list is pushed on every change, and
 * the three requests are served.
 */
const TASKS = process.env.FAKE_ACP_TASKS === '1'

/** Whether this agent serves `_harnessdesk/session/delete`. Off by default. */
const DELETES = process.env.FAKE_ACP_DELETE === '1'

/**
 * Phase 12's attachment extension, agent side. Off by default — most ACP
 * agents have never heard of it, and that is the state a conformance suite
 * needs to see honestly reported as `unsupported`, not merely untested.
 *
 *  - FAKE_ACP_ATTACHMENTS=1 declares `{version:1, skills:true, mcp:true,
 *    suppressUnapproved:true}` at `initialize` and actually answers
 *    `_harnessdesk/attachment_receipt` from what `session/new`/`session/load`
 *    handed it under `_meta.harnessdesk.attachments.input` — an honest
 *    fake, the way `FakeRuntime` on the host side is.
 *  - FAKE_ACP_ATTACHMENTS_VERSION=<n> declares a different version number.
 *  - FAKE_ACP_ATTACHMENTS_MALFORMED=1 declares the capability with a
 *    non-boolean field, which a strict decoder must refuse.
 *  - FAKE_ACP_ATTACHMENTS_RECEIPT=<json> overrides the honest receipt this
 *    agent would otherwise answer, for a test that wants to hand the host a
 *    dishonest one (wrong key, an extra unrequested item, excess bytes).
 */
const ATTACHMENTS = process.env.FAKE_ACP_ATTACHMENTS === '1'
const attachmentsBySession = new Map()

/**
 * Whether this agent answers ACP's own `logout` and declares it in
 * `agentCapabilities.auth`, the way Google Antigravity's server does. Off by
 * default: most ACP agents hold no credentials of their own, and an agent
 * that declares nothing must never be asked. FAKE_ACP_LOGOUT_FAILS=1 plays
 * one that declares it and then refuses the call.
 */
const LOGS_OUT = process.env.FAKE_ACP_LOGOUT === '1' || process.env.FAKE_ACP_LOGOUT_FAILS === '1'
/**
 * FAKE_ACP_LOGOUT_NULL=1 plays the other half of ACP's rule: the capability
 * is *present and null*, which means exactly what omitting it means — the
 * agent does not support `logout`, and a client MUST NOT call it. Such an
 * agent still refuses the request, which is how a client that ignores the
 * rule is caught.
 */
const LOGOUT_NULL = process.env.FAKE_ACP_LOGOUT_NULL === '1'
/** Set by a served `logout`, after which this agent opens nothing. */
let signedOut = false
const tasks = new Map()
let taskCounter = 0

const pushTasks = (sessionId) => {
  if (!TASKS) return
  send({
    jsonrpc: '2.0',
    method: '_harnessdesk/tasks/changed',
    params: { sessionId, tasks: [...tasks.values()] },
  })
}

/** Returns true when the prompt was a task command and has been handled. */
const handleTaskPrompt = (state, text) => {
  if (!TASKS) return false
  const starting = /^bg\s+(.+)$/.exec(text)
  if (starting) {
    taskCounter += 1
    const id = `t${taskCounter}`
    tasks.set(id, {
      id,
      label: `Run ${starting[1]}`,
      kind: 'command',
      state: 'running',
      command: starting[1],
      cwd: state.cwd ?? null,
      startedAt: Date.now(),
      stoppable: true,
    })
    pushTasks(state.id)
    return true
  }
  const helping = /^bghelper\s+(.+)$/.exec(text)
  if (helping) {
    const id = `t${taskCounter += 1}`
    tasks.set(id, { id, label: helping[1], kind: 'agent', state: 'running', startedAt: Date.now(), stoppable: true })
    pushTasks(state.id)
    return true
  }
  const ending = /^endbg\s+(\S+)$/.exec(text)
  if (ending) {
    const task = tasks.get(ending[1])
    if (task) tasks.set(task.id, { ...task, state: 'completed', endedAt: Date.now(), stoppable: false })
    pushTasks(state.id)
    return true
  }
  return false
}

/** The list a closing or reopening session may still say: its first child running. */
const staleDelegations = (sessionId) => notify('_harnessdesk/delegation/changed', {
  sessionId,
  delegations: [{ id: 'd1', label: 'Explore', prompt: 'look around', models: ['fake-child'], startedAt: 1, calls: 1, state: 'running' }],
})

const handlers = {
  // An explicit peer barrier: emit a session-scoped extension notification
  // before answering, even if the client has discarded its replay handle.
  '_test/push-tasks': (id, params) => {
    send({ jsonrpc: '2.0', method: '_harnessdesk/tasks/changed', params: {
      sessionId: params.sessionId,
      tasks: [{ id: 'late-task', kind: 'command', state: 'running', label: 'Synthetic task', stoppable: false }],
    } })
    reply(id, {})
  },
  initialize: async (id, params) => {
    if (process.env.FAKE_ACP_MCP_INITIALIZE === '1') {
      return reply(id, { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Fixture', version: '1' } })
    }
    // Hold a real spawned process after its environment was captured, without
    // recording the synthetic key itself. The test releases the gate on disk.
    const startGate = process.env.FAKE_ACP_START_GATE
    if (startGate) {
      const keyName = process.env.FAKE_ACP_START_KEY_NAME
      if (process.env.FAKE_ACP_START_ENTERED) {
        appendFileSync(process.env.FAKE_ACP_START_ENTERED, `${JSON.stringify({ pid: process.pid, keyPresent: Boolean(keyName && process.env[keyName]), matchesExpected: Boolean(keyName && process.env[keyName] === process.env.FAKE_ACP_EXPECT_KEY) })}\n`)
      }
      // Poll rather than watch: a folder watch can go live a moment after it
      // returns, and a gate written in that moment would hold this process forever.
      while (!existsSync(startGate)) await new Promise(resolve => setTimeout(resolve, 10))
    }
    const startDelay = Number(process.env.FAKE_ACP_START_DELAY_MS ?? 0)
    if (startDelay > 0) await new Promise(resolve => setTimeout(resolve, startDelay))
    // The refusals from the agent's side: a client that offers fs or terminal is a
    // client this fake refuses, so the declines can never quietly regress.
    const caps = params?.clientCapabilities ?? {}
    clientCapabilities = caps
    if (caps.fs?.readTextFile || caps.fs?.writeTextFile || caps.terminal) {
      return fail(id, 'this fake refuses clients that offer fs or terminal capabilities')
    }
    reply(id, {
      protocolVersion: 1,
      // The process id as the version, so a test can tell a restart from a
      // reconnect; FAKE_ACP_AGENT_VERSION overrides it, and
      // FAKE_ACP_NO_AGENT_VERSION=1 plays an agent that reports none at all.
      agentInfo:
        process.env.FAKE_ACP_NO_AGENT_VERSION === '1'
          ? { name: 'fake-acp-agent' }
          : { name: 'fake-acp-agent', version: process.env.FAKE_ACP_AGENT_VERSION ?? String(process.pid) },
      agentCapabilities: {
        loadSession: Boolean(STORE) && !RESUME_ONLY && !LIST_ONLY,
        // FAKE_ACP_NO_IMAGES=1 plays an agent that cannot look at pictures.
        promptCapabilities: { image: process.env.FAKE_ACP_NO_IMAGES !== '1' },
        sessionCapabilities: { ...(process.env.FAKE_ACP_FORK === '1' ? { fork: {} } : process.env.FAKE_ACP_FORK === 'null' ? { fork: null } : {}), ...(LIST_ONLY ? { list: {} } : STORE && !NO_LIST ? { list: {}, resume: {} } : {}),
          ...(process.env.FAKE_ACP_NO_CLOSE ? {} : { close: {} }),
          // An object is the only yes. `null` is a no spelled out, and `true` is not an object: both are
          // what a peer can put on the wire, and neither is a yes.
          ...(process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES === 'null' ? { additionalDirectories: null }
            : process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES === 'true' ? { additionalDirectories: true }
              : process.env.FAKE_ACP_ADDITIONAL_DIRECTORIES ? { additionalDirectories: {} } : {}) },
        /* `{}` is the only yes; `null` is a no that is spelled out rather
           than omitted, and both are on the wire. */
        ...(LOGS_OUT ? { auth: { logout: {} } } : LOGOUT_NULL ? { auth: { logout: null } } : {}),
      },
      authMethods: process.env.FAKE_ACP_AUTH_METHODS
        ? JSON.parse(process.env.FAKE_ACP_AUTH_METHODS)
        : [
            { id: 'device', name: 'Sign in on the agent side', description: 'Run the agent login.' },
          ],
      ...(TASKS || DELETES || ATTACHMENTS || process.env.FAKE_ACP_LOADOUT_FILE || process.env.FAKE_ACP_READ_CEILING === '1' || process.env.FAKE_ACP_STEER || process.env.FAKE_ACP_GOALS || process.env.FAKE_ACP_ENVIRONMENT
        || ['1', 'silent', 'new-only'].includes(process.env.FAKE_ACP_WRITE_ROOTS ?? '') || process.env.FAKE_ACP_FIRST_TOOL
        ? {
            _meta: {
              ...(process.env.FAKE_ACP_STEER ? { steering: { supported: true } } : {}),
              ...(process.env.FAKE_ACP_GOALS ? { jetbrains: { air: { goal: { version: 1, controlMethod: '_session/goal', actions: ['set', 'clear'] } } } } : {}),
              harnessdesk: {
                ...(process.env.FAKE_ACP_ENVIRONMENT ? { sessionEnvironment: true } : {}),
                ...(process.env.FAKE_ACP_FIRST_TOOL ? { firstTool: true } : {}),
                ...(process.env.FAKE_ACP_LOADOUT_FILE ? { sessionLoadout: true } : {}),
                // Handshake only; the bundled bridge tests native enforcement.
                ...(process.env.FAKE_ACP_READ_CEILING === '1' ? { readCeiling: true } : {}),
                ...(['1', 'silent', 'new-only'].includes(process.env.FAKE_ACP_WRITE_ROOTS ?? '') ? { writeRoots: process.env.FAKE_ACP_WRITE_ROOTS_DECLARED ? JSON.parse(process.env.FAKE_ACP_WRITE_ROOTS_DECLARED) : true } : {}),
                ...(TASKS ? { backgroundTasks: true } : {}),
                // FAKE_ACP_DELETE=1 plays a bridge that knows where its agent
                // writes. Most ACP agents do not, and declare nothing.
                ...(DELETES ? { deleteSession: process.env.FAKE_ACP_DELETE_DISPOSITION === 'legacy' ? true : process.env.FAKE_ACP_DELETE_DISPOSITION ?? 'trash' } : {}),
                ...(ATTACHMENTS
                  ? {
                      attachments: process.env.FAKE_ACP_ATTACHMENTS_MALFORMED
                        ? { version: 1, skills: 'yes', mcp: true, suppressUnapproved: true }
                        : {
                            version: Number(process.env.FAKE_ACP_ATTACHMENTS_VERSION ?? 1),
                            skills: true,
                            mcp: true,
                            suppressUnapproved: true,
                          },
                    }
                  : {}),
              },
            },
          }
        : {}),
    })
  },
  /* ACP's own sign-in. Answers nothing, as the schema has it, and takes
     however long the sign-in takes — the real ones open a browser inside
     this call. FAKE_ACP_AUTH_MS delays the reply so a test can watch the
     pending state and cancel it; FAKE_ACP_AUTH_FAILS=1 refuses it. */
  authenticate: (id, params) => {
    const known = (process.env.FAKE_ACP_AUTH_METHODS
      ? JSON.parse(process.env.FAKE_ACP_AUTH_METHODS)
      : [{ id: 'device' }]
    ).map((m) => m.id)
    if (!known.includes(params?.methodId)) return fail(id, `unknown auth method ${String(params?.methodId)}`)
    // FAKE_ACP_AUTH_NEEDS_ENV={"<method>":"<VAR>"} refuses a method whose
    // variable is not in this process's environment — Antigravity's
    // `gemini-api-key`, which reads GEMINI_API_KEY (#1760). The auth log
    // records requests after that check, before any gate or refusal; it is
    // not evidence that the peer applied the method.
    const needs = process.env.FAKE_ACP_AUTH_NEEDS_ENV ? JSON.parse(process.env.FAKE_ACP_AUTH_NEEDS_ENV)[params?.methodId] : undefined
    if (needs && !process.env[needs]) {
      return fail(id, `The ${needs} environment variable must be set in the environment the ACP server is launched from.`)
    }
    if (process.env.FAKE_ACP_AUTH_LOG) appendFileSync(process.env.FAKE_ACP_AUTH_LOG, `${params?.methodId}\n`)
    if (process.env.FAKE_ACP_AUTH_KEY_MATCH_FILE) appendFileSync(process.env.FAKE_ACP_AUTH_KEY_MATCH_FILE, `${process.env.HD_FAKE_KEY === process.env.FAKE_ACP_AUTH_EXPECTED_KEY ? 'match' : 'other'}\n`)
    const answer = () => {
      if (params?.methodId === 'api-key' && process.env.FAKE_ACP_REFUSE_KEY_FILE && existsSync(process.env.FAKE_ACP_REFUSE_KEY_FILE)) return fail(id, 'key switch refused')
      if (process.env.FAKE_ACP_AUTH_FAILS === '1') return fail(id, 'the browser flow was refused. Try again.')
      if (process.env.FAKE_ACP_AUTH_MODE_FILE) writeFileSync(process.env.FAKE_ACP_AUTH_MODE_FILE, params.methodId)
      // Signed in, so the sessions this agent was refusing now open.
      signedOut = false
      delete process.env.FAKE_ACP_AUTH_REQUIRED
      // This gate holds only the response: the mode is already applied.
      const replyGate = process.env.FAKE_ACP_AUTH_REPLY_GATE
      if (replyGate) {
        const timer = setInterval(() => {
          if (existsSync(replyGate)) { clearInterval(timer); reply(id, {}) }
        }, 10)
      } else reply(id, {})
    }
    if (process.env.FAKE_ACP_AUTH_GATE) {
      const timer = setInterval(() => {
        if (existsSync(process.env.FAKE_ACP_AUTH_GATE)) { clearInterval(timer); answer() }
      }, 10)
      return
    }
    const wait = Number(process.env.FAKE_ACP_AUTH_MS ?? 0)
    if (wait > 0) setTimeout(answer, wait)
    else answer()
  },
  // ACP's own sign-out. Served only when it was declared: an agent that
  // never put `auth.logout` in its capabilities and is asked anyway should
  // answer the way any agent answers a method it does not have.
  logout: (id) => {
    // Including the `null` form: declaring it null is declaring no support.
    if (!LOGS_OUT) return fail(id, 'Method not found: logout')
    if (process.env.FAKE_ACP_LOGOUT_FAILS === '1') return fail(id, 'the keychain refused to give up the token')
    signedOut = true
    if (process.env.FAKE_ACP_AUTH_MODE_FILE) writeFileSync(process.env.FAKE_ACP_AUTH_MODE_FILE, 'out')
    reply(id, {})
  },
  // An ordered peer round-trip for the auth/session interleaving test.
  'test/auth-barrier': (id) => {
    if (process.env.FAKE_ACP_AUTH_OBSERVE_FILE) reply(id, {})
    else fail(id, 'test barrier unavailable')
  },
  'test/crash': () => { process.exit(1) },
  'session/close': async (id, params) => {
    sequence(`session/close ${params.sessionId}`)
    // FAKE_ACP_DELEGATION_REPLAY has the closing session say its last list,
    // and the reopened one replay it while opening and once open: `d1` still
    // running, as an agent restoring its own record of it might.
    if (process.env.FAKE_ACP_DELEGATION_REPLAY) staleDelegations(params.sessionId)
    // FAKE_ACP_CLOSE_ENDS_DELEGATIONS has the closing session say its last
    // list with the child it ends marked stopped, as an agent might.
    if (process.env.FAKE_ACP_CLOSE_ENDS_DELEGATIONS) notify('_harnessdesk/delegation/changed', {
      sessionId: params.sessionId,
      delegations: [{ id: 'd1', label: 'Explore', prompt: 'look around', models: ['fake-child'], startedAt: 1, endedAt: 2, calls: 1, state: 'stopped' }],
    })
    if (process.env.FAKE_ACP_NO_CLOSE) return fail(id, 'close is unsupported')
    if (process.env.FAKE_ACP_CLOSE_SILENT) return
    if (process.env.FAKE_ACP_CLOSE_FAIL) return fail(id, 'close refused')
    // FAKE_ACP_CLOSE_GONE answers every close as an agent answers one for a
    // session it no longer has: `gemini` as Gemini CLI 0.73.0 does (-32602
    // with its words), `spec` with ACP's unknown-session code.
    if (process.env.FAKE_ACP_CLOSE_GONE) {
      const gone = process.env.FAKE_ACP_CLOSE_GONE === 'spec'
        ? { code: -32002, message: 'Resource not found', data: { sessionId: params.sessionId } }
        : { code: -32602, message: `Session not found: ${params.sessionId}` }
      return send({ jsonrpc: '2.0', id, error: gone })
    }
    // Closing is what ends a subagent the cancel left running.
    const subagent = sessions.get(params.sessionId)?.subagent
    if (subagent) {
      subagent.closed = true
      clearInterval(subagent.ticker)
      const exited = once(subagent.child, 'exit')
      subagent.child.kill('SIGTERM')
      await exited
    }
    const helper = helpers.get(params.sessionId)
    if (helper) {
      const exited = once(helper, 'exit')
      helper.kill('SIGTERM')
      await exited
      helpers.delete(params.sessionId)
    }
    sessions.delete(params.sessionId)
    if (process.env.FAKE_ACP_CLOSES) appendFileSync(process.env.FAKE_ACP_CLOSES, `${params.sessionId}\n`)
    lifetime({ type: 'close', sessionId: params.sessionId })
    reply(id, {})
  },
  'session/new': async (id, params) => {
    if (process.env.FAKE_ACP_MISSING_SESSION_NEW === '1') {
      return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    }
    const modelDelay = Number(process.env.FAKE_ACP_MODEL_DELAY_MS ?? 0)
    if (modelDelay > 0) await new Promise(resolve => setTimeout(resolve, modelDelay))
    // FAKE_ACP_SLOW_OPEN_MS=<n> answers an open that carries no tool server n ms
    // late, as a loaded machine does: the retry after a refusal then lands
    // after the refusal has been seen (#215).
    const slow = Number(process.env.FAKE_ACP_SLOW_OPEN_MS ?? 0)
    if (slow > 0 && (params?.mcpServers?.length ?? 0) === 0 && !params?.late) {
      setTimeout(() => handlers['session/new'](id, { ...params, late: true }), slow)
      return
    }
    // FAKE_ACP_AUTH_REQUIRED=1 plays an agent that wants a sign-in before it
    // opens anything — ACP's auth_required, code and words both, as Google
    // Antigravity's server answers it.
    // FAKE_ACP_AUTH_REQUIRED_AFTER=<n> plays a sign-in that lapses: the first
    // n opens succeed and every later one is refused the same way.
    // FAKE_ACP_ASKED=<file> has one line for each new conversation asked for, refused ones too.
    if (process.env.FAKE_ACP_ASKED) appendFileSync(process.env.FAKE_ACP_ASKED, `${JSON.stringify({ cwd: params?.cwd })}\n`)
    const opensSoFar = (globalThis.__opens = (globalThis.__opens ?? 0) + 1)
    const lapsed =
      process.env.FAKE_ACP_AUTH_REQUIRED_AFTER !== undefined &&
      opensSoFar > Number(process.env.FAKE_ACP_AUTH_REQUIRED_AFTER)
    // FAKE_ACP_SERVER_ERROR=1 plays an agent that fails to open a session
    // for some other reason, under JSON-RPC's generic server-error code —
    // the same number ACP gives auth_required, without the words.
    if (process.env.FAKE_ACP_SERVER_ERROR === '1') {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Internal server error', data: { details: 'the model backend timed out' } } })
      return
    }
    // FAKE_ACP_NO_CATALOG=<file> plays an agent whose account has no usable model while the file exists: OpenCode
    // answers every open with a bare internal error, its catalogue's state in the data.
    if (process.env.FAKE_ACP_NO_CATALOG && existsSync(process.env.FAKE_ACP_NO_CATALOG)) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error', data: { message: 'No models are available', name: 'CatalogNotReady' } } })
      return
    }
    if (process.env.FAKE_ACP_MISSING_API_KEY === '1') {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Gemini API key is missing or not configured.' } })
      return
    }
    const savedMode = process.env.FAKE_ACP_AUTH_MODE_FILE && existsSync(process.env.FAKE_ACP_AUTH_MODE_FILE) ? readFileSync(process.env.FAKE_ACP_AUTH_MODE_FILE, 'utf8') : null
    if (process.env.FAKE_ACP_AUTH_OBSERVE_FILE && params?.cwd === process.env.FAKE_ACP_AUTH_OBSERVE_CWD) {
      appendFileSync(process.env.FAKE_ACP_AUTH_OBSERVE_FILE, `${savedMode ?? 'none'}\n`)
    }
    if (process.env.FAKE_ACP_AUTH_REQUIRED === '1' || lapsed || signedOut || savedMode === 'out' || (savedMode === 'api-key' && !process.env.HD_FAKE_KEY)) {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32000,
          message: 'Authentication required',
          data: { message: 'No authentication method selected. Call `authenticate` with one of: device.' },
        },
      })
      return
    }
    // FAKE_ACP_REFUSE_TOOLS makes this agent behave like DeepSeek Harness,
    // OpenClaw, or cursor-agent: it will not be handed an MCP tool server on
    // the session request, and says so in the words the caller learns from.
    // FAKE_ACP_REFUSE_TOOLS_WHILE names a file: this process refuses while
    // it exists, read at start, so a test can upgrade the agent between two
    // processes of one runtime by deleting it.
    if (process.env.FAKE_ACP_REFUSE_TOOLS_WHILE && REFUSES_AT_START && (params?.mcpServers?.length ?? 0) > 0) {
      fail(id, 'Invalid params: mcpServers is not supported')
      return
    }
    if (process.env.FAKE_ACP_REFUSE_TOOLS && (params?.mcpServers?.length ?? 0) > 0) {
      if (process.env.FAKE_ACP_REFUSE_TOOLS === 'openclaw') {
        fail(id, 'Internal error', {
          details: 'ACP bridge mode does not support per-session MCP servers. Configure MCP on the OpenClaw gateway or agent instead.',
        })
        return
      }
      fail(id, 'Invalid params: mcpServers is not supported')
      return
    }
    // FAKE_ACP_DUMP_SERVERS names a file to write the received mcpServers to,
    // so a test can see exactly what an agent would spawn — env and all.
    if (process.env.FAKE_ACP_DUMP_SERVERS) {
      try {
        writeFileSync(process.env.FAKE_ACP_DUMP_SERVERS, JSON.stringify(params?.mcpServers ?? []))
      } catch {}
    }
    const state = newSession(undefined, params?.cwd)
    recordOpen('session/new', state.id, params?.cwd, params?._meta, params?.mcpServers, params?.additionalDirectories ?? null)
    // Some agents store unprompted drafts as soon as session/new answers.
    if (STORE && process.env.FAKE_ACP_STORE_DRAFTS === '1') {
      writeStore({ ...readStore(), [state.id]: { sessionId: state.id, cwd: state.cwd, title: 'Draft', updatedAt: new Date().toISOString(), turns: [] } })
    }
    if (ATTACHMENTS && params?._meta?.harnessdesk?.attachments) {
      attachmentsBySession.set(state.id, params._meta.harnessdesk.attachments.input)
    }
    reply(id, {
      sessionId: state.id,
      ...(CONFIG_MODEL_ONLY || GROUPED_MODELS || NO_MODELS ? {} : { models: {
        currentModelId: state.modelId,
        availableModels: [
          { modelId: 'small', name: 'Small' },
          {
            modelId: 'large',
            name: 'Large',
            description: 'Slower, wiser.',
            // The per-model form: this model thinks harder than the session
            // option can say, and says so in ACP's extension slot.
            _meta: {
              ...(process.env.FAKE_ACP_STEER ? { steering: { supported: true } } : {}),
              ...(process.env.FAKE_ACP_GOALS ? { jetbrains: { air: { goal: { version: 1, controlMethod: '_session/goal', actions: ['set', 'clear'] } } } } : {}),
              harnessdesk: {
                effortLevels: [
                  { id: 'brief', label: 'Brief' },
                  { id: 'long', label: 'Long' },
                  { id: 'eternal', label: 'Eternal' },
                ],
              },
            },
          },
          // FAKE_ACP_EXTRA_MODEL plays a model the vendor added since the
          // agent last started: present only in processes started after it was set.
          ...(process.env.FAKE_ACP_EXTRA_MODEL ? [{ modelId: process.env.FAKE_ACP_EXTRA_MODEL, name: 'New' }] : []),
        ],
      } }),
      modes: {
        currentModeId: state.modeId,
        availableModes: availableModes(),
      },
      configOptions: configOptionsOf(state),
      ...writeRootsEcho(params?._meta, 'session/new'),
    })
    // What this agent can be asked to run, declared the ACP way: after the
    // session exists, as an update rather than in the reply.
    if (!process.env.FAKE_ACP_NO_COMMANDS) update(state.id, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'rehearse', description: 'Practises the answer first.' },
        { name: 'forget', description: 'Drops what it was told.', input: { hint: '[what]' } },
      ],
    })
  },
  'session/set_mode': (id, params) => {
    const state = sessions.get(params.sessionId)
    if (!state) return fail(id, 'no such session')
    if (!availableModes().some((mode) => mode.id === params.modeId)) return fail(id, `no mode ${params.modeId}`)
    sayLateWord()
    state.modeId = params.modeId
    reply(id, null)
    announce(() => update(state.id, { sessionUpdate: 'current_mode_update', currentModeId: params.modeId }))
  },
  'session/set_model': (id, params) => {
    const state = sessions.get(params.sessionId)
    if (!state) return fail(id, 'no such session')
    if (!['small', 'large'].includes(params.modelId)) return fail(id, `no model ${params.modelId}`)
    sayLateWord()
    state.modelId = params.modelId
    reply(id, null)
    announce(() => update(state.id, { sessionUpdate: 'current_model_update', currentModelId: params.modelId }))
  },
  'session/set_config_option': (id, params) => {
    const state = sessions.get(params.sessionId)
    if (!state) return fail(id, 'no such session')
    if (process.env.FAKE_ACP_CONFIG_MODE === '1' && params.configId === 'mode') {
      if (!['default', 'auto_edit', 'yolo', ...(process.env.FAKE_ACP_MODE_PLAN === '1' ? ['plan'] : [])].includes(params.value)) return fail(id, `no mode ${params.value}`)
      state.options.mode = params.value
      reply(id, { configOptions: configOptionsOf(state) })
      update(state.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsOf(state) })
      return
    }
    if (params.configId === 'auto_approve' && params.type !== 'boolean') {
      return fail(id, 'auto_approve must use the ACP boolean option type')
    }
    if (GROUPED_MODELS && params.configId === 'model') {
      const model = ['small', 'large'].find((one) => groupedValue(one) === params.value)
      if (!model) return fail(id, `no model ${params.value}`)
      state.modelId = model
      reply(id, { configOptions: configOptionsOf(state) })
      update(state.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsOf(state) })
      return
    }
    if (CONFIG_MODEL_ONLY && params.configId === 'model') {
      if (!['small', 'large'].includes(params.value)) return fail(id, `no model ${params.value}`)
      state.modelId = params.value
      reply(id, { configOptions: configOptionsOf(state) })
      update(state.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsOf(state) })
      return
    }
    if (!(params.configId in state.options)) {
      return fail(id, `no option ${params.configId}`)
    }
    if (params.configId === 'voice' && !['plain', 'pirate'].includes(params.value)) {
      return fail(id, `voice cannot be ${params.value}`)
    }
    if (params.configId === 'ponder' && !['default', 'brief', 'long'].includes(params.value)) {
      return fail(id, `ponder cannot be ${params.value}`)
    }
    if (params.configId === 'wide' && params.value !== false) {
      return fail(id, 'the fake has one window')
    }
    state.options[params.configId] = params.value
    reply(id, null)
    update(state.id, { sessionUpdate: 'config_option_update', configOptions: configOptionsOf(state) })
  },
  'session/fork': async (id, params) => {
    const source = sessions.get(params.sessionId) ?? readStore()[params.sessionId]
    if (process.env.FAKE_ACP_FORK_ERROR) {
      const gate = process.env.FAKE_ACP_FORK_GATE
      if (gate) recordOpen('session/fork/refused', params.sessionId, params.cwd, params._meta, params?.mcpServers)
      while (gate && !existsSync(gate)) await new Promise(resolve => setTimeout(resolve, 10))
      return fail(id, 'fork refused')
    }
    if (!source || process.env.FAKE_ACP_FORK !== '1') return fail(id, 'fork unavailable')
    const state = newSession(undefined, params.cwd)
    state.options = { ...state.options, ...source.options }
    if (ATTACHMENTS && params._meta?.harnessdesk?.attachments) attachmentsBySession.set(state.id, params._meta.harnessdesk.attachments.input)
    state.forkCeiling = params._meta?.harnessdesk?.ceiling
    recordOpen('session/fork', state.id, params.cwd, params._meta, params?.mcpServers, params?.additionalDirectories ?? null)
    if (STORE) {
      const store = readStore()
      store[state.id] = { ...store[params.sessionId], sessionId: state.id, cwd: params.cwd, options: state.options, turns: store[params.sessionId]?.turns ?? [], updatedAt: new Date().toISOString() }
      writeStore(store)
    }
    const gate = process.env.FAKE_ACP_FORK_GATE
    // A disk gate gives the test control without consuming a native watcher.
    while (gate && !existsSync(gate)) await new Promise(resolve => setTimeout(resolve, 10))
    reply(id, { sessionId: state.id, configOptions: configOptionsOf(state) })
  },
  // Whether the model has asked for a tool yet: `yes` says it has not, `no` that it has, `silent` never answers.
  '_harnessdesk/before_first_tool': (id, params) => {
    if (process.env.FAKE_ACP_FIRST_TOOL !== 'silent') reply(id, { beforeFirstTool: process.env.FAKE_ACP_FIRST_TOOL === 'yes' && params.caller === 'asking' })
  },
  '_session/steering': (id, params) => {
    const state = sessions.get(params.sessionId)
    if (!state || !process.env.FAKE_ACP_STEER) return fail(id, 'steering unavailable')
    if (process.env.FAKE_ACP_STEER_REQUESTS) appendFileSync(process.env.FAKE_ACP_STEER_REQUESTS, `${JSON.stringify(params)}\n`)
    if (params._meta?.steering?.idleBehavior !== 'promptRequired') return fail(id, 'host must own the idle fallback')
    if (process.env.FAKE_ACP_STEER === 'goal-failure-race' && state.waitingGoal !== undefined) {
      fail(state.waitingGoal, 'the earlier goal turn failed')
      state.waitingGoal = undefined
      return reply(id, { outcome: 'promptRequired', reason: 'noRunningTurn' })
    }
    const original = state.waitingPrompt
    state.waitingPrompt = undefined
    if (!original || process.env.FAKE_ACP_STEER === 'race') {
      if (original) reply(original, { stopReason: 'end_turn' })
      return reply(id, { outcome: 'promptRequired', reason: 'noRunningTurn' })
    }
    update(state.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: params.prompt.map(block => block.text ?? '').join(' ') } })
    reply(id, { outcome: 'injected' })
    reply(original, { stopReason: 'end_turn' })
  },
  '_session/goal': (id, params) => {
    if (!process.env.FAKE_ACP_GOALS) return fail(id, 'goals unavailable')
    if (process.env.FAKE_ACP_GOAL_REQUESTS) appendFileSync(process.env.FAKE_ACP_GOAL_REQUESTS, `${JSON.stringify(params)}\n`)
    const state = sessions.get(params.sessionId)
    if (process.env.FAKE_ACP_GOALS === 'race' && state.waitingPrompt !== undefined) {
      reply(state.waitingPrompt, { stopReason: 'end_turn' })
      state.waitingPrompt = undefined
      // A goal can find that its running prompt ended and start its own prompt.
      // Let the host process the first reply before this continuation arrives.
      setTimeout(() => {
        update(state.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'structured goal continuation' } })
        if (process.env.FAKE_ACP_GOAL_LIFECYCLE === 'pending') state.waitingGoal = id
        else reply(id, {})
      }, 30)
      update(params.sessionId, { sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { goal: { objective: params.objective, status: 'active', controlMethod: '_session/goal' } } } } })
      return
    }
    update(params.sessionId, { sessionUpdate: 'session_info_update', _meta: { jetbrains: { air: { goal: params.action === 'clear' ? null : { objective: params.objective, status: 'active', controlMethod: '_session/goal' } } } } })
    if (process.env.FAKE_ACP_GOAL_LIFECYCLE) {
      const state = sessions.get(params.sessionId)
      state.waitingGoal = id
      if (process.env.FAKE_ACP_GOAL_LIFECYCLE === 'fail') setImmediate(() => {
        state.waitingGoal = undefined
        fail(id, 'the accepted goal turn failed')
      })
      return
    }
    reply(id, {})
  },
  'session/prompt': (id, params) => {
    if (process.env.FAKE_ACP_PROMPT_REQUESTS) appendFileSync(process.env.FAKE_ACP_PROMPT_REQUESTS, `${JSON.stringify({ text: params.prompt.map(block => block.text ?? '').join(' '), _meta: params._meta ?? null })}\n`)
    // FAKE_ACP_RAN_ON=<file> writes down what each message really ran on: the model, the mode and the controls the
    // session held when the prompt reached it, whatever any client was told.
    if (process.env.FAKE_ACP_RAN_ON) {
      const state = sessions.get(params.sessionId)
      appendFileSync(process.env.FAKE_ACP_RAN_ON, `${JSON.stringify({ sessionId: params.sessionId, pid: process.pid, text: params.prompt.map(block => block.text ?? '').join(' '), model: state?.modelId ?? null, mode: state?.modeId ?? null, options: state?.options ?? null })}\n`)
    }
    void runPrompt(id, params)
  },
  'session/list': async (id, params) => {
    if (process.env.FAKE_ACP_LIST_LOG) appendFileSync(process.env.FAKE_ACP_LIST_LOG, 'session/list\n')
    if (NO_LIST) {
      return send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: '"Method not found": session/list', data: { method: 'session/list' } },
      })
    }
    if (process.env.FAKE_ACP_LIST_FAILS === '1' || (process.env.FAKE_ACP_LIST_FAILS === 'once' && !listFailedOnce++) || (process.env.FAKE_ACP_LIST_FAILS === 'later' && params?.cursor != null)) {
      return send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error', data: { details: 'the index is locked' } } })
    }
    const rows = Object.values(readStore())
      .filter((entry) => !UNLISTED.has(entry.sessionId))
      // FAKE_ACP_LIST_BY_CWD=1 plays an agent that lists only the folder it is asked about.
      .filter((entry) => process.env.FAKE_ACP_LIST_BY_CWD !== '1' || !params?.cwd || entry.cwd === params.cwd)
      .map((entry) => ({
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        title: entry.title,
        preview: entry.preview,
        updatedAt: entry.updatedAt,
      }))
    // Hold a post-turn lookup after its snapshot, while other reads/deletion proceed.
    const gate = process.env.FAKE_ACP_TITLE_LIST_GATE
    if (gate && params?.cwd && existsSync(gate)) {
      writeFileSync(`${gate}.entered`, 'entered')
      while (existsSync(gate)) await new Promise(resolve => setTimeout(resolve, 10))
      writeFileSync(`${gate}.released`, 'released')
    }
    if (!(LIST_PAGE > 0)) return reply(id, { sessions: rows })
    const from = Number(params?.cursor ?? 0)
    const rest = from + LIST_PAGE < rows.length
    // Stuck, every page names itself as the next one; endless, a new one.
    const next =
      process.env.FAKE_ACP_LIST_STUCK === '1'
        ? String(from)
        : process.env.FAKE_ACP_LIST_ENDLESS === '1' || rest
          ? String(from + LIST_PAGE)
          : null
    reply(id, { sessions: rows.slice(from, from + LIST_PAGE), ...(next !== null ? { nextCursor: next } : {}) })
  },
  'session/resume': async (id, params) => {
    if (!RESUME_ONLY) return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    recordOpen('session/resume', params.sessionId, params.cwd, params?._meta, params?.mcpServers, params?.additionalDirectories ?? null)
    const firstGate = process.env.FAKE_ACP_FIRST_RESUME_GATE
    const heldFirst = !!firstGate && !existsSync(`${firstGate}.entered`)
    if (heldFirst) {
      writeFileSync(`${firstGate}.entered`, 'entered')
      while (existsSync(firstGate)) await new Promise(resolve => setTimeout(resolve, 10))
    }
    // FAKE_ACP_RESUME_DELAY_MS holds the answer, for a reopen that takes too long.
    if (process.env.FAKE_ACP_RESUME_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_ACP_RESUME_DELAY_MS)))
    const entry = readStore()[params.sessionId]
    if (!entry) return fail(id, `no stored session ${params.sessionId}`)
    const state = newSession(entry.sessionId, entry.cwd)
    state.greyed = GREY_ON_LOAD
    // FAKE_ACP_OPEN_MODE=<mode> has the reopened session declare its mode as
    // an update before it answers, the way an agent restoring it might.
    if (process.env.FAKE_ACP_OPEN_MODE) {
      state.modeId = process.env.FAKE_ACP_OPEN_MODE
      update(state.id, { sessionUpdate: 'current_mode_update', currentModeId: state.modeId })
      update(state.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'said while reopening.' } })
    }
    if (process.env.FAKE_ACP_DUMP_SERVERS) {
      try {
        writeFileSync(process.env.FAKE_ACP_DUMP_SERVERS, JSON.stringify(params?.mcpServers ?? []))
      } catch {}
    }
    if (process.env.FAKE_ACP_DELEGATION_REPLAY) staleDelegations(state.id)
    // No replay: resume restores the context and says nothing about it.
    reply(id, {
      ...(RESUME_NO_MODES ? {} : { modes: { currentModeId: state.modeId, availableModes: availableModes() } }),
      configOptions: configOptionsOf(state),
      ...writeRootsEcho(params?._meta, 'session/resume'),
    })
    if (heldFirst) writeFileSync(`${firstGate}.replied`, 'replied')
    if (process.env.FAKE_ACP_DELEGATION_REPLAY) setTimeout(() => staleDelegations(state.id), 20)
  },
  'session/load': async (id, params) => {
    if (RESUME_ONLY) return send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found', data: { method: 'session/load' } } })
    recordOpen('session/load', params.sessionId, params.cwd, params?._meta, params?.mcpServers, params?.additionalDirectories ?? null)
    // A file gate lets a test promote an in-flight read without racing a timer.
    const gate = process.env.FAKE_ACP_LOAD_GATE
    while (gate && !existsSync(gate)) await new Promise(resolve => setTimeout(resolve, 10))
    if (process.env.FAKE_ACP_LOAD_REFUSE_TOOLS === '1' && (params?.mcpServers?.length ?? 0) > 0) return fail(id, 'Invalid params: mcpServers is not supported')
    const authGate = process.env.FAKE_ACP_FALLBACK_AUTH_GATE
    if (authGate && (params?.mcpServers?.length ?? 0) === 0) {
      while (!existsSync(authGate)) await new Promise(resolve => setTimeout(resolve, 10))
      return fail(id, 'authentication required')
    }
    // Hold replay so tests can overlap a read or resume with a load already in flight.
    if (process.env.FAKE_ACP_LOAD_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_ACP_LOAD_DELAY_MS)))
    const store = readStore()
    const entry = store[params.sessionId]
    // FAKE_ACP_LOAD_GONE=spec refuses an unknown session as ACP names it and Claude Code does: the code, and the id alone.
    if (!entry && process.env.FAKE_ACP_LOAD_GONE === 'spec') return send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Resource not found', data: { sessionId: params.sessionId } } })
    if (!entry) return fail(id, `no stored session ${params.sessionId}`, { details: 'the store has no such id' })
    if (process.env.FAKE_ACP_UNLOADABLE === params.sessionId) {
      return fail(id, 'Internal error', { details: 'the transcript could not be read' })
    }
    const state = newSession(entry.sessionId, entry.cwd)
    // FAKE_ACP_LOAD_MODE=<value> is the permission mode (the config control of FAKE_ACP_CONFIG_MODE) a stored conversation
    // comes back on, as an agent that restores it from its own record does: wider or more careful than the client left it.
    if (process.env.FAKE_ACP_LOAD_MODE) state.options.mode = process.env.FAKE_ACP_LOAD_MODE
    if (process.env.FAKE_ACP_LOAD_APPROVAL_FILE) {
      const output = process.env.FAKE_ACP_LOAD_APPROVAL_FILE
      appendFileSync(output, 'requested\n')
      // The load reply remains independent of the outstanding permission.
      void request('session/request_permission', {
        sessionId: state.id,
        toolCall: { toolCallId: 'load-permission', title: 'Synthetic load command', kind: 'execute' },
        options: [{ optionId: 'yes', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
      }).then(({ outcome }) => appendFileSync(output, `answered ${JSON.stringify(outcome)}\n`),
        () => appendFileSync(output, 'failed\n'))
    }
    state.greyed = GREY_ON_LOAD
    // A load is handed the servers a session/new is: dumped the same way.
    if (process.env.FAKE_ACP_DUMP_SERVERS) {
      try {
        writeFileSync(process.env.FAKE_ACP_DUMP_SERVERS, JSON.stringify(params?.mcpServers ?? []))
      } catch {}
    }
    // A load carries a reopened Seat's filter the same way session/new does.
    if (ATTACHMENTS && params?._meta?.harnessdesk?.attachments) {
      attachmentsBySession.set(state.id, params._meta.harnessdesk.attachments.input)
    }
    // Replay: every content block of a stored turn as its own user chunk,
    // then an answer chunk — the shape Claude Code replays.
    for (const blocks of LOAD_REPLAYS_NOTHING ? [] : entry.turns) {
      const parts = Array.isArray(blocks) ? blocks : [blocks]
      for (const part of parts) {
        const content = typeof part === 'string' ? { type: 'text', text: part } : part
        update(state.id, { sessionUpdate: 'user_message_chunk', content })
      }
      const texts = parts.filter((part) => typeof part === 'string')
      update(state.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `hearing: ${texts.join(' ')} done.` } })
    }
    // FAKE_ACP_LOAD_DELEGATIONS replays a list from the stored history: `d1`
    // as it was last recorded, running.
    if (process.env.FAKE_ACP_LOAD_DELEGATIONS) staleDelegations(state.id)
    const replyGate = process.env.FAKE_ACP_LOAD_REPLY_GATE
    if (replyGate) while (!existsSync(replyGate)) await new Promise(resolve => setTimeout(resolve, 10))
    reply(id, {
      sessionId: state.id,
      ...(CONFIG_MODEL_ONLY || GROUPED_MODELS || NO_MODELS ? {} : { models: {
        currentModelId: state.modelId,
        availableModels: [
          { modelId: 'small', name: 'Small' },
          { modelId: 'large', name: 'Large', description: 'Slower, wiser.' },
        ],
      } }),
      modes: {
        currentModeId: state.modeId,
        availableModes: availableModes(),
      },
      configOptions: configOptionsOf(state),
      ...writeRootsEcho(params?._meta, 'session/load'),
    })
  },
  'session/cancel': (_id, params) => {
    sequence(`session/cancel ${params.sessionId}`)
    cancelled.add(params.sessionId)
    const state = sessions.get(params.sessionId)
    if (state?.waitingGoal !== undefined) {
      const goal = state.waitingGoal
      state.waitingGoal = undefined
      // The real bridge drops its inner prompt's cancelled stop reason.
      reply(goal, {})
    }
  },
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (typeof message.id === 'number' && pendingOutgoing.has(message.id)) {
    const pending = pendingOutgoing.get(message.id)
    pendingOutgoing.delete(message.id)
    if (message.error) pending.reject(new Error(message.error.message))
    else pending.resolve(message.result)
    return
  }
  if (process.env.FAKE_ACP_LOADOUT_FILE && typeof message.id === 'number' && message.method === '_harnessdesk/session/loadout') {
    reply(message.id, JSON.parse(readFileSync(process.env.FAKE_ACP_LOADOUT_FILE, 'utf8')))
    return
  }
  if (TASKS && typeof message.id === 'number' && message.method?.startsWith('_harnessdesk/tasks/')) {
    const sessionId = message.params?.sessionId
    if (message.method === '_harnessdesk/tasks/list') {
      reply(message.id, { tasks: [...tasks.values()] })
      return
    }
    if (message.method === '_harnessdesk/tasks/stop') {
      const task = tasks.get(message.params?.taskId)
      if (task?.label === 'silent') return
      if (!task || task.state !== 'running' || task.label === 'stubborn') {
        reply(message.id, { stopped: false })
        return
      }
      tasks.set(task.id, { ...task, state: 'stopped', endedAt: Date.now(), stoppable: false })
      reply(message.id, { stopped: true })
      pushTasks(sessionId)
      return
    }
    if (message.method === '_harnessdesk/tasks/clear') {
      for (const [id, task] of tasks) if (task.state !== 'running') tasks.delete(id)
      reply(message.id, {})
      pushTasks(sessionId)
      return
    }
  }
  if (DELETES && typeof message.id === 'number' && message.method === '_harnessdesk/session/delete') {
    if (process.env.FAKE_ACP_DELETE_FAIL_WHILE && existsSync(process.env.FAKE_ACP_DELETE_FAIL_WHILE)) {
      writeFileSync(`${process.env.FAKE_ACP_DELETE_FAIL_WHILE}.attempted`, 'attempted')
      return fail(message.id, 'history is temporarily locked')
    }
    const store = readStore()
    const had = Boolean(store[message.params?.sessionId])
    delete store[message.params?.sessionId]
    writeStore(store)
    reply(message.id, { removed: had ? [`${message.params.sessionId}.jsonl`] : [], disposition: 'trash' })
    return
  }
  if (ATTACHMENTS && typeof message.id === 'number' && message.method === '_harnessdesk/attachment_receipt') {
    if (process.env.FAKE_ACP_ATTACHMENTS_RECEIPT) {
      reply(message.id, JSON.parse(process.env.FAKE_ACP_ATTACHMENTS_RECEIPT))
      return
    }
    const input = attachmentsBySession.get(message.params?.sessionId)
    if (!input || input.key !== message.params?.key) {
      fail(message.id, 'no attachments were prepared for this session, or the key has moved on')
      return
    }
    // Honest by default: reports loading exactly what it was asked to load,
    // the same way `FakeRuntime` on the host side does.
    reply(message.id, {
      key: input.key,
      loaded: [
        ...(input.skills ?? []).map((one) => ({ kind: 'skill', name: one.name, digest: one.digest })),
        ...(input.mcp ?? []).map((one) => ({ kind: 'mcp', name: one.name, digest: one.digest })),
      ],
      refused: [],
    })
    return
  }
  const handler = handlers[message.method]
  if (!handler) {
    if (typeof message.id === 'number') fail(message.id, `unknown method ${message.method}`)
    return
  }
  handler(message.id, message.params)
})

process.stdin.on('close', () => process.exit(0))
