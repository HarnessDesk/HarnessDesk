import type { ClientMethodName } from './client-surface.js'

const textSchema = { type: 'string', maxLength: 16_384 }
const pathSchema = { type: 'string', maxLength: 4096 }
const schema = (properties: Record<string, unknown>, required: readonly string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const flowProperties = { root: pathSchema, source: textSchema, vars: { type: 'object', additionalProperties: textSchema },
  seats: { type: 'object' }, attended: { type: 'boolean' } }
/** What the person asked for, line by line, with what would show each (`lead-proof.ts`, which holds them to its limits). */
const linesSchema = { type: 'array', minItems: 1, maxItems: 12, items: schema({ text: { type: 'string', maxLength: 160 }, need: { type: 'string', enum: ['check', 'files', 'opinion', 'look'] },
  check: { type: 'string', maxLength: 80 }, paths: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', maxLength: 200 } } }, ['text', 'need']) }
/** Lead tool aliases, their desk methods and the input shapes advertised to the model. */
export const LEAD_TOOLS = {
  usage_summary: { method: 'lead/usage/summary', input_schema: schema({}) },
  desk_summary: { method: 'lead/desk/summary', input_schema: schema({ limit: { type: 'integer', minimum: 1, maximum: 20 } }) },
  chat_list: { method: 'lead/chat/list', input_schema: schema({ cursor: { type: 'string', maxLength: 300 }, limit: { type: 'integer', minimum: 1, maximum: 50 }, project: { type: 'string', minLength: 1, maxLength: 120 } }) },
  chat_read: { method: 'lead/chat/read', input_schema: schema({ id: { type: 'string', maxLength: 300 } }, ['id']) },
  chat_start: { method: 'lead/chat/start', input_schema: schema({ text: textSchema, commit: { type: 'string', minLength: 1, maxLength: 512 }, agent: { type: 'string', maxLength: 300 }, model: { type: 'string', minLength: 1, maxLength: 120 }, project: { type: 'string', minLength: 1, maxLength: 120 }, moveFrom: { type: 'string', maxLength: 300 }, quote: { type: 'array', minItems: 1, maxItems: 3, uniqueItems: true, items: { type: 'string', maxLength: 256 } }, ledgerItem: { type: 'string', maxLength: 64 },
    lines: linesSchema }, ['text']) },
  chat_send: { method: 'lead/chat/send', input_schema: schema({ id: { type: 'string', maxLength: 300 }, text: textSchema, retryAt: { type: 'string', enum: ['reset'] } }, ['id', 'text']) },
  chat_stop: { method: 'lead/chat/stop', input_schema: schema({ id: { type: 'string', maxLength: 300 } }, ['id']) },
  flow_catalog: { method: 'flow/catalog', input_schema: schema({ root: pathSchema }, ['root']) },
  flow_source: { method: 'flow/source', input_schema: schema({ root: pathSchema, id: textSchema,
    origin: { type: 'string', enum: ['project', 'user', 'builtin'] } }, ['root', 'id']) },
  flow_preview: { method: 'flow/preview', input_schema: schema(flowProperties, ['root', 'source']) },
  flow_start_goal: { method: 'flow/start-goal', input_schema: schema({ ...flowProperties, token: textSchema, sentence: textSchema }, ['root', 'source', 'token', 'sentence']) },
  list_findings: { method: 'finding/run', input_schema: schema({ run: textSchema, goal: textSchema }, ['run', 'goal']) },
  decide_finding: { method: 'finding/play', input_schema: schema({ run: textSchema, goal: textSchema, finding: textSchema,
    state: { type: 'string', enum: ['real', 'not real', 'intended', 'split', 'card'] },
    fault: { type: 'integer', minimum: 0 } }, ['run', 'goal', 'finding', 'state']) },
  flow_execution: { method: 'flow/execution', input_schema: schema({ run: textSchema }, ['run']) },
  flow_execution_stop: { method: 'flow/execution/stop', input_schema: schema({ run: textSchema, reason: textSchema }, ['run', 'reason']) },
  flow_executions: { method: 'flow/executions', input_schema: schema({ team: textSchema, project: pathSchema, active: { type: 'boolean' } }) },
  goal_list: { method: 'goal/list', input_schema: schema({ root: pathSchema }) },
  goal_read: { method: 'goal/read', input_schema: schema({ goal: textSchema }, ['goal']) },
  insight_goal: { method: 'insight/goal', input_schema: schema({ goal: textSchema }, ['goal']) },
  evidence_board: { method: 'evidence/board', input_schema: schema({ room: textSchema }, ['room']) },
  evidence_seat: { method: 'evidence/seat', input_schema: schema({ runtime: textSchema, sessionId: textSchema }, ['runtime', 'sessionId']) },
  library_usage: { method: 'library/usage', input_schema: schema({}) },
  work_list: { method: 'lead/work/list', input_schema: schema({ state: { type: 'string', enum: ['open', 'all'] } }) },
  work_read: { method: 'lead/work/read', input_schema: schema({ id: { type: 'string', maxLength: 64 } }, ['id']) },
  work_check: { method: 'lead/work/check', input_schema: schema({ id: { type: 'string', maxLength: 64 }, line: { type: 'string', maxLength: 16 } }, ['id']) },
  work_note: { method: 'lead/work/note', input_schema: schema({ id: { type: 'string', maxLength: 64 }, note: { type: 'string', maxLength: 300 }, lines: linesSchema,
    after: { type: ['string', 'null'], maxLength: 64 }, remindAt: { type: ['integer', 'null'], minimum: 0 } }, ['id']) },
  memory_propose: { method: 'lead/memory/propose', input_schema: schema({ text: { type: 'string', maxLength: 4096 }, kind: { type: 'string', enum: ['preference', 'fact', 'lesson', 'rule'] },
    source: schema({ kind: { type: 'string', enum: ['message', 'result'] }, id: { type: 'string', maxLength: 256 } }, ['kind', 'id']) }, ['text', 'kind']) },
  context_use: { method: 'lead/context/use', input_schema: schema({}) },
  memory_search: { method: 'lead/memory/search', input_schema: schema({ query: { type: 'string', maxLength: 300 }, limit: { type: 'integer', minimum: 1, maximum: 5 } }, ['query']) },
  reminder_set: { method: 'lead/reminder/set', input_schema: schema({ text: { type: 'string', maxLength: 200 }, inMinutes: { type: 'integer', minimum: 1, maximum: 43200 },
    at: { type: 'integer', minimum: 0 }, item: { type: 'string', maxLength: 64 } }, ['text']) },
  reminder_cancel: { method: 'lead/reminder/cancel', input_schema: schema({ id: { type: 'string', maxLength: 64 } }, ['id']) },
  autonomy_propose: { method: 'lead/autonomy/propose', input_schema: schema({ kind: { type: 'string', enum: ['desk-change', 'stuck', 'repeat', 'mention', 'brief'] },
    mode: { type: 'string', enum: ['off', 'observe', 'act'] } }, ['kind', 'mode']) },
  rules_propose: { method: 'lead/rules/propose', input_schema: schema({ section: { type: 'string', enum: ['talk', 'delegate', 'done'] },
    add: { type: 'string', maxLength: 500 }, text: { type: 'string', maxLength: 3000 } }, ['section']) },
  plugin_steps_read: { method: 'consent/policy/read', input_schema: schema({ project: { type: 'string', maxLength: 4096 } }, ['project']) },
  plugin_step_propose: { method: 'consent/policy/propose', input_schema: schema({ project: { type: 'string', maxLength: 4096 },
    plugin: { type: 'string', maxLength: 63 }, action: { type: 'string', maxLength: 64 }, mode: { type: 'string', enum: ['off', 'observe', 'ask', 'act'] } },
    ['project', 'plugin', 'action', 'mode']) },
} as const satisfies Record<string, { method: ClientMethodName; input_schema: unknown }>

/** Desk methods the Lead calls on its own, outside a tool: the desk activity it watches from the start. */
export const LEAD_OWN_CALLS = { subscribe: 'client/subscribe' } as const satisfies Record<string, ClientMethodName>

/** Every method a Lead permission rule can match: its tools' and its own calls. Settings › Lead offers exactly these. */
export const LEAD_RULE_METHODS: readonly ClientMethodName[] = [...new Set<ClientMethodName>([
  ...Object.values(LEAD_TOOLS).map(tool => tool.method), ...Object.values(LEAD_OWN_CALLS)])]
