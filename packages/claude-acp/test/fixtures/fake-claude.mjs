#!/usr/bin/env node
/**
 * A stand-in for the Claude Code CLI in the Agent SDK's stream-json mode —
 * just enough of the control protocol for the Claude Agent SDK
 * to open a session, list models, and run turns, with none of the model.
 *
 * What it plays back is what the tests need to see:
 *
 * - models with `supportedEffortLevels`, the way Claude Code 2.1.240 reports
 *   them (none on haiku);
 * - every reply names the `--effort` and `--autocompact` it was spawned
 *   with and whether it was `--resume`d, so a test can tell which process
 *   answered and how it was configured;
 * - `/effort <level>` and `/autocompact <window>` as prompts are handled
 *   locally and answer with a line, like the real commands.
 *
 * It also plays background tasks, in the shapes observed from Claude Code
 * 2.1.240 (`background_tasks_changed` with the whole running set,
 * `task_started`, `task_notification`, and a `stop_task` control request):
 *
 * - `bg <command>` starts one and answers with its id;
 * - `movebg <command>` runs one in the foreground and moves it while it runs;
 * - `endbg <id>` finishes one, as a task ending between turns does;
 * - `idlebg <id>` finishes one after the turn has already ended, which is
 *   what the bridge's continuous pump exists to catch;
 * - a prompt containing `survey` plays a whole research turn — described
 *   shell calls, undescribed reads, narration between them, a test run sent
 *   to the background that finishes on its own with an output file — for a
 *   renderer that wants to watch one arrive.
 *
 * - `wake <json>` ends its turn with a command in the background, and goes
 *   back to work by itself when that ends, in the shapes Claude Code has: the
 *   report as a user record with a `task-notification` origin, the work, and a
 *   result with the same origin. `reports` are the reports it answers
 *   together, `ask` a command it asks about, `hang` a turn only a stop ends,
 *   `error` one that fails, and `text` what it says.
 *
 * FAKE_CLAUDE_LOG names a file that receives one line per spawn and exit,
 * so a test can see a replaced process actually go away.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import readline from 'node:readline'
import { spawn as spawnShell } from 'node:child_process'

const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(name)
  if (index !== -1) return argv[index + 1] ?? null
  const inline = argv.find((arg) => arg.startsWith(`${name}=`))
  return inline ? inline.slice(name.length + 1) : null
}

let effort = flag('--effort') ?? 'default'
let autocompact = flag('--autocompact') ?? 'default'
const resumed = flag('--resume')
let sessionId = flag('--session-id') ?? resumed ?? 'fake-session'
let model = flag('--model') ?? 'default'
let permissionMode = flag('--permission-mode') ?? 'default'
let lastUserUuid = null
// The SDK can deliver settings at launch or in its initialize request.
const settings = (() => {
  try {
    return JSON.parse(flag('--settings') ?? '{}')
  } catch {
    return {}
  }
})()
let disallowedTools = flag('--disallowedTools')
let mcpServers = []
let outputStyle = typeof settings.outputStyle === 'string' ? settings.outputStyle : 'default'

const log = (line) => {
  const file = process.env.FAKE_CLAUDE_LOG
  if (file) appendFileSync(file, `${line}\n`)
}
const fail = (label, error) => {
  log(`${label} ${error?.stack ?? error}`)
  process.exit(1)
}
process.on('uncaughtException', (error) => fail('uncaught', error))
process.on('unhandledRejection', (error) => fail('unhandled', error))
log(`spawn ${process.pid} effort=${effort} autocompact=${autocompact} style=${outputStyle} resume=${resumed ?? 'none'} session=${sessionId}`)
process.on('exit', () => log(`exit ${process.pid}`))
// A signal death skips 'exit'; the SDK ends a replaced process with SIGTERM.
process.on('SIGTERM', () => process.exit(0))

if (argv.length === 3 && argv[0] === 'auth' && argv[1] === 'status' && argv[2] === '--json') {
  const account = JSON.parse(process.env.FAKE_CLAUDE_ACCOUNT ?? '{"email":"fake@example.com","subscriptionType":"fake"}')
  process.stdout.write(`${JSON.stringify({ ...account, loggedIn: Boolean(account.subscriptionType) })}\n`)
} else {

if (process.env.FAKE_LANE_ENV_LOG && process.env.HARNESSDESK_LANE_ID) {
  const keys = [
    'HARNESSDESK_GOAL_ID',
    'HARNESSDESK_LANE_ID',
    'HARNESSDESK_PORT_START',
    'HARNESSDESK_PORT_END',
    'HARNESSDESK_PORT_COUNT',
    'PORT',
  ]
  appendFileSync(
    process.env.FAKE_LANE_ENV_LOG,
    `${JSON.stringify(Object.fromEntries(keys.map((key) => [key, process.env[key]])))}\n`,
  )
}

const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)

const MODELS = [
  {
    value: 'default',
    // FAKE_CLAUDE_DEFAULT_RESOLVES points the default at a listed model, the
    // way a plan whose default is Sonnet lists it beside its own row.
    resolvedModel: process.env.FAKE_CLAUDE_DEFAULT_RESOLVES ?? 'claude-opus-5[1m]',
    displayName: 'Default (recommended)',
    description: 'Opus 5 with 1M context',
    supportsEffort: true,
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    value: 'sonnet',
    resolvedModel: 'claude-sonnet-5-5',
    displayName: 'Sonnet 5.5',
    description: 'Sonnet 5.5',
    supportsEffort: true,
    // FAKE_CLAUDE_SONNET_LEVELS gives Sonnet the levels a newer one has.
    supportedEffortLevels: process.env.FAKE_CLAUDE_SONNET_LEVELS?.split(',') ?? ['low', 'medium', 'high'],
  },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku', description: 'Haiku 4.5' },
]

// Token counts grow the way a real conversation's do: every call re-sends
// the whole context, most of it served from cache, so `cache_read` climbs by
// the previous call's size and `input_tokens` stays the new part. The real
// CLI's shapes, exactly: the *assistant* message carries `message_start`
// usage whose `output_tokens` is a placeholder (1); the *result* carries the
// turn's true counts, plus `modelUsage` — cumulative over the process — and
// the running cost.
let calls = 0
let spent = 0
const totals = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
const usageOf = () => {
  calls += 1
  const usage = {
    input_tokens: 12,
    output_tokens: 40,
    cache_creation_input_tokens: 3000,
    cache_read_input_tokens: 20000 * calls,
  }
  spent += 0.0123
  totals.inputTokens += usage.input_tokens
  totals.outputTokens += usage.output_tokens
  totals.cacheReadInputTokens += usage.cache_read_input_tokens
  totals.cacheCreationInputTokens += usage.cache_creation_input_tokens
  return usage
}

/** What a streamed assistant message really says: real inputs, output stub. */
const asStreamed = (usage) => ({ ...usage, output_tokens: 1 })

/**
 * A paragraph of the assistant's, mid-turn: the stream events the bridge
 * reads the words from, then the assistant message. No `result` — the turn
 * goes on, which is how the real CLI narrates between tool calls.
 */
const narrate = (text, responseModel = 'fake', uuid) => {
  log('narrate begin')
  const usage = usageOf()
  // The bridge asks for partial messages and takes assistant text from the
  // stream events, not from the assistant message itself.
  const messageId = `msg_${Date.now()}${uuid ? `_${uuid}` : ''}`
  const messageUuid = uuid ?? `uuid-${messageId}`
  const stream = (event) => send({ type: 'stream_event', event, session_id: sessionId, parent_tool_use_id: null, uuid: messageUuid })
  stream({ type: 'message_start', message: { id: messageId, role: 'assistant', model: responseModel, content: [], usage: asStreamed(usage) } })
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  stream({ type: 'content_block_stop', index: 0 })
  stream({ type: 'message_stop' })
  log('narrate stream done')
  send({
    type: 'assistant',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      model: responseModel,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: asStreamed(usage),
    },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: messageUuid,
    ...(lastUserUuid ? { user_message_uuid: lastUserUuid } : {}),
  })
  log('narrate assistant done')
  return usage
}

/** `origin` marks the answer of a turn Claude Code started itself, which answers no message. */
const reply = (text, { responseModel = 'fake', childModelUsage = {}, origin } = {}) => {
  const usage = narrate(text, responseModel)
  log('reply result begin')
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    result: text,
    session_id: sessionId,
    total_cost_usd: spent,
    usage,
    modelUsage: { ...childModelUsage, [responseModel]: { contextWindow: 200000, ...totals } },
    permission_denials: [],
    stop_reason: 'end_turn',
    uuid: `result-${Date.now()}`,
    ...(origin ? { origin } : lastUserUuid ? { user_message_uuid: lastUserUuid } : {}),
  })
  log('reply result done')
  // Claude Agent SDK 0.3.x uses the explicit idle transition to settle a
  // prompt after its terminal result. Older fake sessions omitted it because
  // the 0.2.x bridge settled directly from `result`.
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sessionId, uuid: `idle-${Date.now()}` })
  log('reply idle done')
}

// --- background tasks ----------------------------------------------------

/** Running tasks, by id, in the shape `background_tasks_changed` reports. */
const tasks = new Map()
let taskCounter = 0

const announce = () =>
  send({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: [...tasks.values()].map((task) => ({
      task_id: task.task_id,
      task_type: 'local_bash',
      description: task.description,
    })),
    uuid: `uuid-${Date.now()}-${taskCounter}`,
    session_id: sessionId,
  })

/** Where a finished task's output is written, the way the real CLI keeps one per task. */
const OUTPUT_DIR = process.env.FAKE_CLAUDE_TASK_OUTPUT_DIR ?? `${tmpdir()}/fake-claude-${process.pid}`

/* Best effort: this stand-in is stopped by a signal, and an exit handler is
   the only hook a signal leaves room for. A SIGKILL still skips it, so the
   directory is made per-pid and never reused. */
process.on('exit', () => {
  try {
    rmSync(OUTPUT_DIR, { recursive: true, force: true })
  } catch {
    /* nothing to do at exit */
  }
})
const outputFileOf = (id) => `${OUTPUT_DIR}/${id}.output`

/**
 * Which wire to play. `2.1.240` (the default) sends `background_tasks_changed`
 * and `task_started` and names the tool use on the notification; `2.1.258`,
 * traced on 2026-09-05, sends none of those — the backgrounded call's own
 * tool result is the only start message, and the notification carries no
 * `tool_use_id`. `FAKE_CLAUDE_TASK_WIRE=modern` plays the second. On both, the
 * result carries the call's structured `tool_use_result`, as the real one does.
 */
const MODERN_WIRE = process.env.FAKE_CLAUDE_TASK_WIRE === 'modern'

/**
 * `FAKE_CLAUDE_LATE_OUTPUT=<ms>` writes a finished task's output file that
 * many milliseconds *after* the notification names it — the race a client
 * that reads the file once, at the notification, would lose. `never` names
 * a file and never writes it, which is the loss a client has to be able to
 * tell from the race.
 */
const LATE_OUTPUT = process.env.FAKE_CLAUDE_LATE_OUTPUT ?? ''
const NEVER_WRITE_OUTPUT = LATE_OUTPUT === 'never'
const LATE_OUTPUT_MS = NEVER_WRITE_OUTPUT ? 0 : Number(LATE_OUTPUT) || 0

// `moved`: the call ran in the foreground and was sent to the background while it ran.
const startTask = (command, description = `Run ${command}`, output = '', { moved = false } = {}) => {
  taskCounter += 1
  const id = `bg${taskCounter}`
  const toolUseId = `toolu_${id}`
  // The assistant's own tool_use block, which is where the command text is;
  // the task messages never carry it.
  send({
    type: 'assistant',
    message: {
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: 'fake',
      content: [
        { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, description, ...(moved ? {} : { run_in_background: true }) } },
      ],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: asStreamed(usageOf()),
    },
    parent_tool_use_id: null,
    session_id: sessionId,
  })
  tasks.set(id, { task_id: id, description, tool_use_id: toolUseId, command, output })
  if (!MODERN_WIRE) {
    if (!moved) announce()
    send({
      type: 'system',
      subtype: 'task_started',
      task_id: id,
      tool_use_id: toolUseId,
      description,
      is_backgrounded: !moved,
      task_type: 'local_bash',
      uuid: `uuid-start-${id}`,
      session_id: sessionId,
    })
    if (moved) {
      send({ type: 'system', subtype: 'task_updated', task_id: id, patch: { is_backgrounded: true }, uuid: `uuid-moved-${id}`, session_id: sessionId })
      announce()
    }
  }
  // The tool's own answer, which is all the transcript row ever gets: the
  // real CLI closes the call at once and the work goes on beside the turn.
  // On the newer wire it is also the only message that says the task began.
  send({
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content: moved
            ? `compiling…\nCommand was moved to the background (ID: ${id}) after running for 9s. Output is being written to: ${outputFileOf(id)}. You will be notified when it completes.`
            : `Command running in background with ID: ${id}. Output is being written to: ${outputFileOf(id)}. You will be notified when it completes.`,
        },
      ],
    },
    tool_use_result: { stdout: moved ? 'compiling…' : '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: id },
    parent_tool_use_id: null,
    session_id: sessionId,
  })
  return id
}

const endTask = (id, status = 'completed') => {
  const task = tasks.get(id)
  if (!task) return false
  tasks.delete(id)
  // The output file exists by the time the notification names it — a client
  // that reads it on arrival must find the whole of it there. Unless the
  // fixture is asked to be late, which is the case such a client must survive.
  const outputFile = outputFileOf(id)
  const writeOutput = () => {
    try {
      mkdirSync(OUTPUT_DIR, { recursive: true })
      writeFileSync(outputFile, task.output ?? '')
    } catch {
      /* a fixture on a read-only disk still finishes its task */
    }
  }
  if (NEVER_WRITE_OUTPUT) {
    /* named, never written */
  } else if (LATE_OUTPUT_MS > 0) setTimeout(writeOutput, LATE_OUTPUT_MS)
  else writeOutput()
  send({
    type: 'system',
    subtype: 'task_notification',
    task_id: id,
    ...(MODERN_WIRE ? {} : { tool_use_id: task.tool_use_id }),
    status,
    output_file: outputFile,
    // 2.1.258 writes a sentence here; 2.1.240 repeated the description.
    summary: MODERN_WIRE
      ? `Background command "${task.description}" ${status === 'completed' ? 'completed' : `${status} with exit code 1`}`
      : task.description,
    uuid: `uuid-end-${id}`,
    session_id: sessionId,
  })
  if (!MODERN_WIRE) announce()
  return true
}

// --- a turn it starts itself ----------------------------------------------

/** Set while such a turn runs: how a stop ends it. */
let interruptWake = null
/** What was sent to it meanwhile, taken once it is done. */
const sentMeanwhile = []

/** One request to the model service that failed and is sent again, as the stream says it. */
const apiRetry = ({ attempt, of = 10, status = 401, error = 'authentication_failed', slow }) =>
  send({ type: 'system', subtype: 'api_retry', attempt, max_retries: of, retry_delay_ms: 40, error_status: status, error, ...(slow ? { no_response: { waited_ms: 30_000, retry_wait_ms: 60_000 } } : {}), session_id: sessionId, uuid: `retry-${attempt}-${Date.now()}` })

/** What Claude Code writes in the agent's place when a request failed for good: its own words, marked as the error they are. */
const apiError = (text, category, kind = 'server_error') => ({
  type: 'assistant',
  message: { id: `msg-api-error-${Date.now()}`, type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence', stop_sequence: '', usage: asStreamed(usageOf()) },
  parent_tool_use_id: null, error: kind, is_api_error_message: true, ...(category ? { api_error: category } : {}), session_id: sessionId, uuid: `uuid-api-error-${Date.now()}`,
})
/** The process ends with no result, as one that crashes does. */
const die = () => setTimeout(() => process.exit(1), 40)

/** It gives up on a request: what it last said of the account's window (`limit`), then the message it writes in the agent's place, with its `kind`. */
const giveUp = (words, { category, kind, limit }) => {
  if (limit) send({ type: 'rate_limit_event', rate_limit_info: limit, session_id: sessionId, uuid: `limit-${Date.now()}` })
  send(apiError(words, category, kind))
}

/** A turn whose requests fail with `refusals`, one after another. With `text` the next one is answered, with `fails` it gives up in those words (`giveUp`); without either, only Stop ends it. */
const retryTurn = async ({ said, refusals, text, fails, category, kind, limit, dies }) => {
  send({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: sessionId, uuid: `running-${Date.now()}` })
  let over = false
  const stopped = new Promise((resolve) => { interruptWake = () => { over = true; resolve() } })
  if (said) narrate(said)
  for (const [index, refusal] of refusals.entries()) {
    if (over) break
    apiRetry({ attempt: index + 1, ...refusal })
    await Promise.race([stopped, wait(60)])
  }
  if (!text && !fails && !dies) await stopped
  interruptWake = null
  if (!over && text) { reply(text); return }
  if (!over && fails) giveUp(fails, { category, kind, limit })
  if (dies) { die(); return }
  send({
    type: 'result', is_error: true, duration_ms: 1, duration_api_ms: 1, num_turns: 1,
    session_id: sessionId, total_cost_usd: spent, usage: usageOf(), modelUsage: {}, permission_denials: [], stop_reason: null,
    ...(over ? { subtype: 'error_during_execution', errors: [], terminal_reason: 'aborted_streaming' } : { subtype: 'success', result: fails }),
    uuid: `result-retry-${Date.now()}`,
  })
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sessionId, uuid: `idle-retry-${Date.now()}` })
}

const wakeRound = async ({ reports = ['Background command "Wait" completed'], ask, hang, late, error, kind, limit, refused, lost, dies, text = 'The wait is over.' }) => {
  const origin = { kind: 'task-notification' }
  const result = (fields) => {
    send({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: text,
      session_id: sessionId, total_cost_usd: spent, usage: usageOf(), modelUsage: { fake: { contextWindow: 200000, ...totals } },
      permission_denials: [], stop_reason: 'end_turn', uuid: `result-wake-${Date.now()}`, origin, ...fields,
    })
  }
  send({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: sessionId, uuid: `running-${Date.now()}` })
  for (const [index, summary] of reports.entries()) {
    send({
      type: 'user', origin, parent_tool_use_id: null, session_id: sessionId, uuid: `report-${Date.now()}-${index}`,
      message: { role: 'user', content: `<task-notification>\n<task-id>w${index}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>` },
    })
    // Reports answered together each get a result, empty for all but the last.
    if (index < reports.length - 1) result({ num_turns: 0, result: '' })
  }
  const stopped = new Promise((resolve) => { interruptWake = resolve })
  await call('Bash', { command: 'npm test', description: 'Run the tests again' }, 'ok', 20)
  if (ask) {
    narrate('I need to run one more thing.')
    await requestControl({ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: ask }, tool_use_id: 'toolu_wake_ask' })
  }
  narrate(text)
  for (let attempt = 1; attempt <= (refused ?? 0); attempt += 1) { apiRetry({ attempt }); await wait(40) }
  if (lost) {
    apiRetry({ attempt: 1, status: null, error: 'unknown' })
    await wait(40)
    send(apiError(lost))
  }
  if (dies) { die(); return }
  if (hang) {
    await stopped
    // It takes the interrupt and goes on saying nothing.
    if (late) await wait(late)
    result({ subtype: 'error_during_execution', is_error: true, errors: [], terminal_reason: 'aborted_streaming', result: undefined, stop_reason: null })
  } else {
    if (error && kind) giveUp(error, { kind, limit })
    result(error || lost ? { is_error: true, result: error ?? lost } : {})
  }
  interruptWake = null
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sessionId, uuid: `idle-wake-${Date.now()}` })
  for (const line of sentMeanwhile.splice(0)) onLine(line)
}

const wake = async ({ rounds = [{}], delay = 60 }) => {
  const id = startTask('sleep 50', 'Wait')
  reply('The wait is running in the background. I will go on when it ends.')
  await wait(delay)
  endTask(id)
  for (const round of rounds) {
    await wakeRound(round)
    await wait(delay)
  }
}

// --- a survey turn --------------------------------------------------------

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One tool call, opened and then answered a moment later, as the CLI streams it. */
const call = async (name, input, resultContent, ms = 650) => {
  const toolUseId = `toolu_${name.toLowerCase()}_${Date.now()}`
  send({
    type: 'assistant',
    message: {
      id: `msg_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model: 'fake',
      content: [{ type: 'tool_use', id: toolUseId, name, input }],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: asStreamed(usageOf()),
    },
    parent_tool_use_id: null,
    session_id: sessionId,
  })
  await wait(ms)
  send({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: resultContent }] },
    parent_tool_use_id: null,
    session_id: sessionId,
  })
}

const LIMITER = `/** A token bucket, one per caller. */
export class Limiter {
  constructor (capacity = 20, perSecond = 5) {
    this.capacity = capacity
    this.perSecond = perSecond
    this.buckets = new Map()
  }

  take (key, now = Date.now()) {
    const seat = this.buckets.get(key) ?? { tokens: this.capacity, at: now }
    // Refill for the time that has passed since we last looked.
    const gained = (now - seat.at) * this.perSecond
    seat.tokens = Math.min(this.capacity, seat.tokens + gained)
    seat.at = now
    if (seat.tokens < 1) {
      this.buckets.set(key, seat)
      return false
    }
    seat.tokens -= 1
    this.buckets.set(key, seat)
    return true
  }
}`

const TOTALS = `/** Order totals, in minor units. */
export const total = (items, discount) => {
  let sum = 0
  for (const item of items) sum += item.price * item.quantity
  if (discount) sum = sum - sum * discount
  return Math.round(sum)
}

export const withTax = (amount, rate) => amount + amount * rate`

const numbered = (text) =>
  text
    .split('\n')
    .map((line, index) => `${String(index + 1).padStart(6)}\t${line}`)
    .join('\n')

const TEST_OUTPUT = `▶ adds up an order
✔ adds up an order (1.184ms)
ℹ tests 1
ℹ suites 0
ℹ pass 1
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 43.512
`

/**
 * A research turn the way Claude Code plays one: a sentence, a burst of
 * shell calls each carrying the description the tool asks for, two reads
 * and a search with no description of their own, a second sentence, one
 * more described call, a test run sent to the background, and the answer.
 * The background run finishes on its own half a minute after the turn.
 */
const survey = async () => {
  narrate('I will read both files, check the arithmetic against a real clock, and keep the tests running while I look.')
  await wait(500)
  await call(
    'Bash',
    { command: "sed -n '1,40p' src/limiter.js", description: 'Read the limiter and its refill arithmetic' },
    LIMITER,
  )
  await call(
    'Bash',
    { command: 'grep -rn "take(" src/', description: 'Find every caller of Limiter.take' },
    'src/server.js:9:  if (!limiter.take(caller)) {\nsrc/limiter.js:9:  take (key, now = Date.now()) {',
  )
  await call(
    'Bash',
    {
      command: "node -e \"import('./src/totals.js').then(m => console.log(m.total([{ price: 333, quantity: 3 }], 0.1)))\"",
      description: 'Check how totals rounds a discounted order',
    },
    '899',
  )
  await call('Read', { file_path: 'src/totals.js' }, numbered(TOTALS), 450)
  await call('Read', { file_path: 'test/totals.test.js' }, numbered("import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { total } from '../src/totals.js'\n\ntest('adds up an order', () => {\n  assert.equal(total([{ price: 500, quantity: 2 }], 0), 1000)\n})"), 450)
  await call('Grep', { pattern: 'discount', path: 'src' }, 'src/totals.js:5:  if (discount) sum = sum - sum * discount\nsrc/server.js:15:    const discount = Number(url.searchParams.get(\'discount\'))', 450)
  narrate('Two findings so far. Let me confirm the refill rate against a real clock before I say which comes first.')
  await wait(500)
  await call(
    'Bash',
    {
      command: "node -e \"import('./src/limiter.js').then(({ Limiter }) => { const l = new Limiter(20, 5); l.take('k', 0); console.log('tokens after 1ms:', l.buckets.get('k').tokens + 5) })\"",
      description: 'Measure the refill rate over one millisecond',
    },
    'tokens after 1ms: 24',
  )
  await wait(400)
  const id = startTask('node --test test/', 'Run the test suite in the background', TEST_OUTPUT)
  await wait(500)
  reply(
    [
      'Fix the limiter first. `take()` multiplies the elapsed **milliseconds** by `perSecond`, so a bucket refills a thousand times faster than the name promises: one millisecond of waiting hands back 5 tokens and the 20-token cap is reached almost instantly. Divide the elapsed time by 1000 (or rename the rate) and add a test that asserts one token per 200ms.',
      '',
      'Second, `total()` applies the discount to the sum and only rounds at the end, so a 10% discount on three 333-cent items comes out at 899 — the caller in `server.js` also trusts `Number(url.searchParams.get("discount"))`, which accepts `1.5` and turns the order negative. Clamp it to 0–1 at the route.',
      '',
      `The test suite is running in the background (${id}); I will read its result when it reports back.`,
    ].join('\n'),
  )
  await wait(28_000)
  endTask(id)
}

const textOf = (message) => {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.filter((b) => b.type === 'text').map((b) => b.text).join('')
  return ''
}

let preToolHooks = []
// What runs when a prompt is taken, before any tool.
let promptHooks = []
let controlId = 0
const pendingControls = new Map()
const requestControl = (request) => new Promise(resolve => {
  const request_id = `fake-control-${++controlId}`
  pendingControls.set(request_id, resolve)
  send({ type: 'control_request', request_id, request })
})
const permissionTurn = async ({ tool, input }) => {
  const toolId = `tool-${controlId}`
  for (const hook of preToolHooks) {
    const result = await requestControl({
      subtype: 'hook_callback', callback_id: hook, tool_use_id: toolId,
      input: { hook_event_name: 'PreToolUse', session_id: sessionId, cwd: process.cwd(),
        transcript_path: '/tmp/fake-transcript', tool_name: tool, tool_input: input, tool_use_id: toolId },
    })
    const decision = result.response?.hookSpecificOutput
    if (decision?.permissionDecision === 'deny') {
      reply('native guard denied.')
      return
    }
    input = decision?.updatedInput ?? input
  }
  const result = await requestControl({
    subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: toolId,
    ...(tool.startsWith('mcp__harnessdesk__') ? { mcp_server: { name: 'harnessdesk', source: 'dynamic' } } : {}),
  })
  reply(result.response?.behavior === 'allow' ? 'permission allowed.' : 'permission denied.')
}
// A skill's `!` shell lines, as Claude Code decides them while the skill
// loads: each PreSkillShellCommand hook is asked, and the command runs unless
// one says deny, ask or defer, or hands back any updatedInput.
let skillShellHooks = []
const skillShellTurn = async ({ skill, command, invokedBy = 'user', tool = 'Bash' }) => {
  const toolId = `skill-shell-${++controlId}`
  for (const hook of skillShellHooks) {
    const result = await requestControl({
      subtype: 'hook_callback', callback_id: hook, tool_use_id: toolId,
      input: { hook_event_name: 'PreSkillShellCommand', session_id: sessionId, cwd: process.cwd(),
        transcript_path: '/tmp/fake-transcript', tool_name: tool, tool_input: { command }, tool_use_id: toolId,
        command_name: skill, invoked_by: invokedBy },
    })
    const decision = result.response?.hookSpecificOutput
    if (['deny', 'ask', 'defer'].includes(decision?.permissionDecision) || decision?.updatedInput !== undefined) {
      reply(`skill command blocked: ${decision?.permissionDecisionReason ?? decision?.permissionDecision}`)
      return
    }
  }
  reply(`skill command ran: ${command}`)
}
/**
 * A turn whose model declines, the way Claude Code reports it: what the model had
 * done and keeps (`kept`), what it wrote of the reply it then declined
 * (`partial`, which is taken back), the word that another model is doing the
 * turn again, and that model's reply (`text`). `scope: 'local'` is a sub-agent's
 * own switch; `refused` is a decline with nothing to fall back to. `wait` holds
 * the turn open first.
 *
 * `between` puts a result between the kept work and the decline, inside one
 * turn: `'result'` is the one a word sent in while it works leaves behind, and
 * `'subagent'` the one a turn gets while it is held open for a sub-agent, whose
 * report it then goes on to answer. `quiet` is a turn before all that which says
 * nothing; `own` puts the whole decline in a turn started after such a turn.
 * `whole` makes the kept work a tool call that comes as one message, with no
 * stream before it, the way a reply fetched without streaming does.
 */
const declinedTurn = async ({ kept, partial, scope, direction = 'retry', text = 'Reviewed.', refused, to = 'claude-haiku-4-5', wait: held = 0, between, quiet, own, whole }) => {
  send({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: sessionId, uuid: `running-${Date.now()}` })
  const declined = 'claude-sonnet-5-5'
  if (quiet) { reply('', { responseModel: declined }); return }
  const origin = { kind: 'task-notification' }
  const report = () => send({
    type: 'user', origin, parent_tool_use_id: null, session_id: sessionId, uuid: `report-${Date.now()}`,
    message: { role: 'user', content: '<task-notification>\n<task-id>held-agent</task-id>\n<status>completed</status>\n<summary>Agent "Look" completed</summary>\n</task-notification>' },
  })
  if (own) {
    reply('', { responseModel: declined })
    await wait(200)
    send({ type: 'system', subtype: 'session_state_changed', state: 'running', session_id: sessionId, uuid: `running-own-${Date.now()}` })
    report()
  }
  if (kept && whole) {
    send({
      type: 'assistant', parent_tool_use_id: null, session_id: sessionId, uuid: `uuid-kept-${Date.now()}`,
      message: { id: `msg_kept_${Date.now()}`, type: 'message', role: 'assistant', model: declined, content: [{ type: 'tool_use', id: 'toolu_kept', name: 'Read', input: { file_path: kept } }], stop_reason: 'tool_use', stop_sequence: null, usage: asStreamed(usageOf()) },
    })
    send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_kept', content: 'read' }] }, parent_tool_use_id: null, session_id: sessionId })
  } else if (kept) narrate(kept, declined, `uuid-kept-${Date.now()}`)
  if (between) {
    if (between === 'subagent') {
      send({ type: 'system', subtype: 'task_started', task_id: 'held-agent', tool_use_id: 'toolu_held', subagent_type: 'Explore', description: 'Look', prompt: 'Look', uuid: `started-${Date.now()}`, session_id: sessionId })
    }
    send({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: kept ?? '', session_id: sessionId,
      total_cost_usd: spent, usage: usageOf(), modelUsage: {}, permission_denials: [], stop_reason: 'end_turn', uuid: `result-between-${Date.now()}`,
      // The answer a word sent in cut short leaves a result that names no message.
      ...(between === 'subagent' && lastUserUuid ? { user_message_uuid: lastUserUuid } : {}),
    })
    if (between === 'subagent') {
      await wait(100)
      send({ type: 'system', subtype: 'task_notification', task_id: 'held-agent', tool_use_id: 'toolu_held', status: 'completed', output_file: '', summary: 'Agent "Look" completed', uuid: `ended-${Date.now()}`, session_id: sessionId })
      report()
    }
  }
  const partialUuid = `uuid-partial-${Date.now()}`
  if (partial) narrate(partial, declined, partialUuid)
  if (held) await wait(held)
  if (refused) {
    send({ type: 'system', subtype: 'model_refusal_no_fallback', original_model: declined, request_id: null, api_refusal_explanation: refused, content: refused, session_id: sessionId, uuid: `no-fallback-${Date.now()}` })
    send({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: '', session_id: sessionId,
      total_cost_usd: spent, usage: usageOf(), modelUsage: {}, permission_denials: [], stop_reason: 'refusal', uuid: `result-refused-${Date.now()}`,
      ...(lastUserUuid ? { user_message_uuid: lastUserUuid } : {}),
    })
    send({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sessionId, uuid: `idle-refused-${Date.now()}` })
    return
  }
  if (scope !== undefined || direction !== 'none') {
    send({
      type: 'system', subtype: 'model_refusal_fallback', trigger: 'refusal', direction, ...(scope ? { scope } : {}),
      original_model: declined, fallback_model: to, request_id: null, api_refusal_category: 'cyber',
      retracted_message_uuids: partial ? [partialUuid] : [], content: 'The request was declined and retried.',
      session_id: sessionId, uuid: `fallback-${Date.now()}`,
    })
  }
  reply(text, { responseModel: scope === 'local' || direction === 'none' ? declined : to, ...(own || between === 'subagent' ? { origin } : {}) })
}

const rl = readline.createInterface({ input: process.stdin })
const onLine = (line) => {
  if (!line.trim()) return
  if (process.env.FAKE_CLAUDE_TRACE) log(`recv ${line.slice(0, 300)}`)
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.type === 'control_response') {
    const waiting = pendingControls.get(message.response.request_id)
    pendingControls.delete(message.response.request_id)
    waiting?.(message.response)
    return
  }
  if (message.type === 'control_request') {
    const { request_id, request } = message
    const respond = (response) =>
      send({ type: 'control_response', response: { subtype: 'success', request_id, response } })
    const refuse = (error) => send({ type: 'control_response', response: { subtype: 'error', request_id, error } })
    switch (request.subtype) {
      case 'get_usage':
        log(`usage-skip-behaviors ${request.skip_behaviors}`)
        if (process.env.FAKE_CLAUDE_USAGE_ERROR) return refuse(process.env.FAKE_CLAUDE_USAGE_ERROR)
        respond(JSON.parse(process.env.FAKE_CLAUDE_USAGE ?? '{"rate_limits_available":false,"rate_limits":null}'))
        return
      case 'get_context_usage':
        log(`context-detail ${request.detail}`)
        if (request.detail !== 'summary') return refuse('Only summary detail is permitted in this fixture.')
        if (process.env.FAKE_CLAUDE_CONTEXT_ERROR) return refuse(process.env.FAKE_CLAUDE_CONTEXT_ERROR)
        respond(JSON.parse(process.env.FAKE_CLAUDE_CONTEXT ?? '{}'))
        return
      case 'initialize':
        if (request.settings) {
          Object.assign(settings, request.settings)
          outputStyle = settings.outputStyle ?? outputStyle
        }
        if (request.mcpServers) {
          mcpServers = Object.keys(request.mcpServers).map(name => ({ name, status: 'connected', source: 'dynamic' }))
        }
        if (request.disallowedTools) disallowedTools = request.disallowedTools.join(',')
        preToolHooks = (request.hooks?.PreToolUse ?? []).flatMap(hook => hook.hookCallbackIds)
        promptHooks = (request.hooks?.UserPromptSubmit ?? []).flatMap(hook => hook.hookCallbackIds)
        skillShellHooks = (request.hooks?.PreSkillShellCommand ?? []).flatMap(hook => hook.hookCallbackIds)
        log(`skill-shell-hooks ${JSON.stringify((request.hooks?.PreSkillShellCommand ?? []).map(hook => ({ count: hook.hookCallbackIds.length, timeout: hook.timeout ?? null })))}`)
        respond({
          ...(request.mcpServers && { mcp_servers_applied: true }),
          ...(request.settings && { settings_applied: true }),
          ...(request.disallowedTools && { disallowed_tools_applied: true }),
          commands: [
            { name: 'effort', description: 'Set effort level for model usage', argumentHint: '<low|medium|high|xhigh|max>' },
            { name: 'autocompact', description: 'Set the auto-compact window', argumentHint: '<auto|tokens>' },
          ],
          output_style: outputStyle,
          available_output_styles: ['default', 'Explanatory', 'Concise'],
          models: MODELS,
          account: JSON.parse(process.env.FAKE_CLAUDE_ACCOUNT ?? '{"email":"fake@example.com","subscriptionType":"fake"}'),
        })
        return
      case 'stop_task':
        // Claude Code refuses an id it does not have running, the way its own
        // TaskStop tool does ("No task found with ID: …").
        if (!tasks.has(request.task_id)) {
          refuse(`No task found with ID: ${request.task_id}`)
          return
        }
        respond({})
        // It says so on the stream a moment later, which is the only thing
        // that makes the row change for a second window watching.
        setTimeout(() => endTask(request.task_id, 'stopped'), 5)
        return
      case 'interrupt':
        respond({})
        interruptWake?.()
        return
      case 'mcp_status':
        respond({ mcpServers: process.env.FAKE_CLAUDE_MCP_STATUS ? JSON.parse(process.env.FAKE_CLAUDE_MCP_STATUS) : mcpServers })
        return
      case 'set_permission_mode': {
        const failureFile = process.env.FAKE_CLAUDE_PERMISSION_MODE_FAILURE_FILE
        if (failureFile && existsSync(failureFile)) {
          if (readFileSync(failureFile, 'utf8') === 'once') rmSync(failureFile)
          log(`permission-mode refused session=${sessionId}`)
          refuse('fixture permission-mode refusal')
          return
        }
        permissionMode = request.mode ?? permissionMode
        respond({})
        return
      }
      case 'set_model':
        if (resumed && process.env.FAKE_CLAUDE_REFUSE_RESUMED_MODEL_SWITCH === '1') {
          refuse('Model switch blocked by a PreModelSwitch hook: fixture refusal')
          return
        }
        model = request.model ?? model
        respond({})
        return
      default:
        respond({})
        return
    }
  }
  if (message.type === 'user' && interruptWake) { sentMeanwhile.push(line); return }
  if (message.type === 'user') {
    lastUserUuid = typeof message.uuid === 'string' ? message.uuid : null
    // The 0.3.x Agent SDK attributes a result to the prompt after the CLI
    // echoes the queued user message. The real CLI emits this replay frame;
    // the older fixture did not need it because the 0.2.x bridge settled from
    // the terminal result alone.
    if (typeof message.session_id === 'string') sessionId = message.session_id
    send(message)
    log('echoed user')
    const text = textOf(message.message).trim()
    log(`user ${JSON.stringify({ text, isSynthetic: message.isSynthetic === true, origin: message.origin?.kind ?? null, priority: message.priority ?? null })}`)
    if (text === 'bridge shell head start') {
      reply(`shell-head-start=${process.env.CLAUDE_CODE_DISABLE_SHELL_HEAD_START ?? 'unset'}`)
      return
    }
    // What this process was told about Claude's own browser and computer use:
    // the environment it was started in, the `--settings` env that Claude
    // applies over it, and the tools it was told to refuse.
    if (text === 'bridge vendor browser') {
      const envOf = (key) => `${process.env[key] ?? 'unset'}/${settings.env?.[key] ?? 'unset'}`
      reply(`cfc=${envOf('CLAUDE_CODE_ENABLE_CFC')} cfc-prompt=${envOf('CLAUDE_CODE_DISABLE_CFC_PROMPT')} disallowed=${disallowedTools ?? 'none'}`)
      return
    }
    // The CLI process is killed from outside while a turn runs.
    if (text === 'bridge die mid turn') { setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50); return }
    if (text === 'bridge wait for steer') { narrate('waiting for direction'); return }
    if (text.startsWith('git-steer-run ')) {
      const request = JSON.parse(text.slice('git-steer-run '.length)), quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
      // As Claude Code does it: the prompt's hooks, then, for a command the model asked for (`tool`), the tool's.
      // A command without one is the program's own.
      void (async () => {
        const hook = (id, input) => requestControl({ subtype: 'hook_callback', callback_id: id,
          input: { session_id: sessionId, cwd: process.cwd(), transcript_path: '/tmp/fake-transcript', ...input } })
        if (request.promptHooks !== false) for (const id of promptHooks) await hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'fixture' })
        if (request.tool) for (const id of preToolHooks) await hook(id, { hook_event_name: 'PreToolUse', tool_use_id: 'tool-asked', ...request.tool })
        // `env` stands for a program left over from an earlier process, which keeps what that one was handed.
        const child = spawnShell('/bin/zsh', ['-lc', [request.binary, ...request.args].map(quote).join(' ')], { cwd: process.cwd(), env: { ...process.env, ...request.env } })
        let output = ''
        child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
        child.on('close', () => reply(output))
      })()
      return
    }
    if (text.startsWith('skill-shell ')) {
      void skillShellTurn(JSON.parse(text.slice('skill-shell '.length)))
      return
    }
    if (text.startsWith('permission ')) {
      void permissionTurn(JSON.parse(text.slice('permission '.length)))
      return
    }
    if (text.startsWith('fallback ')) {
      void declinedTurn(JSON.parse(text.slice('fallback '.length)))
      return
    }
    if (text.startsWith('retry ')) {
      void retryTurn(JSON.parse(text.slice('retry '.length)))
      return
    }
    if (text.startsWith('wake ')) {
      void wake(JSON.parse(text.slice('wake '.length)))
      return
    }
    // A whole research turn, for a client that wants to watch one arrive.
    if (/\bsurvey\b/i.test(text)) {
      void survey()
      return
    }
    const background = /^bg\s+(.+)$/.exec(text)
    if (background) {
      reply(`started ${startTask(background[1])}`)
      return
    }
    const slow = /^movebg\s+(.+)$/.exec(text)
    if (slow) {
      reply(`moved ${startTask(slow[1], `Run ${slow[1]}`, '', { moved: true })}`)
      return
    }
    const ending = /^endbg\s+(\S+)/.exec(text)
    if (ending) {
      endTask(ending[1])
      reply(`ended ${ending[1]}`)
      return
    }
    // Ends *after* the turn has: nothing is pumping the stream at that point
    // unless the bridge pumps it on its own, which is the whole point.
    const idle = /^idlebg\s+(\S+)/.exec(text)
    if (idle) {
      reply(`will end ${idle[1]}`)
      setTimeout(() => endTask(idle[1]), 50)
      return
    }
    // A tool round trip the way the real CLI streams it: tool_use, then a
    // tool_result whose content is Anthropic-API blocks — nested `source`,
    // `media_type` — which is NOT the ACP shape. Several triggers share it
    // so every stored block shape the CLI can produce has a rehearsal.
    const roundTrip = (name, input, resultContent) => {
      const toolUseId = `toolu_rt_${Date.now()}`
      send({
        type: 'assistant',
        message: {
          id: `msg_${Date.now()}`,
          type: 'message',
          role: 'assistant',
          model: 'fake',
          content: [{ type: 'tool_use', id: toolUseId, name, input }],
          stop_reason: 'tool_use',
          stop_sequence: null,
          usage: asStreamed(usageOf()),
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      })
      send({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: toolUseId, content: resultContent }],
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      })
    }
    // A delegation the way the CLI plays one: the Agent tool call, then the
    // child's own API calls carrying `parent_tool_use_id`, then the result.
    // Two children on two models, so the panel has something to tell apart
    // and the token counts have to stay separate to be right.
    if (/^delegate\b/.test(text)) {
      const spawn = (id, subagentType, prompt) =>
        send({
          type: 'assistant',
          message: {
            id: `msg_${id}`,
            type: 'message',
            role: 'assistant',
            model: 'fake',
            content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: subagentType, prompt } }],
            stop_reason: 'tool_use',
            stop_sequence: null,
            usage: asStreamed(usageOf()),
          },
          parent_tool_use_id: null,
          session_id: sessionId,
        })
      const childCall = (parent, model, usage) =>
        send({
          type: 'assistant',
          message: {
            id: `msg_child_${parent}_${usage.input_tokens}`,
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: 'working' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage,
          },
          parent_tool_use_id: parent,
          session_id: sessionId,
        })
      const finish = (id) =>
        send({
          type: 'user',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] },
          parent_tool_use_id: null,
          session_id: sessionId,
        })
      spawn('toolu_kid_a', 'Explore', 'find the config loader')
      spawn('toolu_kid_b', 'general-purpose', 'summarise the findings')
      childCall('toolu_kid_a', 'fake-haiku', {
        input_tokens: 100,
        output_tokens: 40,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 0,
      })
      childCall('toolu_kid_a', 'fake-haiku', {
        input_tokens: 100,
        output_tokens: 60,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 0,
      })
      childCall('toolu_kid_b', 'fake-opus', {
        input_tokens: 200,
        output_tokens: 300,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 1800,
      })
      finish('toolu_kid_a')
      finish('toolu_kid_b')
      reply('both sub-agents reported back', {
        responseModel: 'fake-sonnet',
        childModelUsage: {
          'fake-haiku': { contextWindow: 100000, inputTokens: 200, outputTokens: 100, cacheReadInputTokens: 1800, cacheCreationInputTokens: 0 },
          'fake-opus': { contextWindow: 1000000, inputTokens: 200, outputTokens: 300, cacheReadInputTokens: 0, cacheCreationInputTokens: 1800 },
        },
      })
      return
    }
    if (/^readimage\b/.test(text)) {
      roundTrip('Read', { file_path: '/shots/page.png' }, [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5HYnl0ZXM=' } },
      ])
      reply('the screenshot shows a settings page')
      return
    }
    if (/^readurlimage\b/.test(text)) {
      roundTrip('Read', { file_path: '/shots/remote.png' }, [
        { type: 'image', source: { type: 'url', url: 'https://example.test/shot.png' } },
      ])
      reply('the linked image is noted')
      return
    }
    if (/^readpdf\b/.test(text)) {
      roundTrip('Read', { file_path: '/docs/spec.pdf' }, [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'UERGYnl0ZXM=' } },
      ])
      reply('the pdf says hello')
      return
    }
    if (/^bashimage\b/.test(text)) {
      roundTrip('Bash', { command: 'screencap out.png', description: 'Grab the screen' }, [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5HYnl0ZXM=' } },
      ])
      reply('captured')
      return
    }
    const command = /^\/(effort|autocompact)\s+(\S+)/.exec(text)
    if (command) {
      const value = command[2] === 'auto' ? 'default' : command[2]
      if (command[1] === 'effort') effort = value
      else autocompact = value
      reply(`${command[1] === 'effort' ? 'Effort' : 'Auto-compact'} set to ${command[2]}`)
      return
    }
    log(`replying ${text}`)
    reply(
      `[mode=${permissionMode}; effort=${effort}; autocompact=${autocompact}; style=${outputStyle}; resumed=${resumed ?? 'none'}; session=${sessionId}; model=${model}] ${text}`,
    )
  }
}
rl.on('line', onLine)
rl.on('close', () => process.exit(0))
}
