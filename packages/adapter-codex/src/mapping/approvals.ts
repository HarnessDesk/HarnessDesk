import {
  approvalId as makeApprovalId,
  itemId,
  sessionId,
  turnId,
  visibleText,
  type Approval,
  type PermissionApproval,
  type ApprovalOption,
  type QuestionOption,
  TYPED_ANSWERS_MAX,
} from '@harnessdesk/protocol'
import type { CodexProtocol } from '@harnessdesk/codex'

import { mapCommandActions, mapFileChange } from './items.js'
import { typedCommand } from './windows-command.js'

/**
 * Approval translation.
 *
 * Codex sends approvals as server-initiated JSON-RPC requests whose available
 * choices vary per prompt — a command that wants network access offers different
 * buttons than one that merely wants to run. Rather than flatten those to a
 * fixed accept/deny pair, the adapter keeps the raw decisions in a side table and
 * exposes them as opaque option ids. The UI renders labels; only this file knows
 * what the ids mean.
 */

type CommandDecision = CodexProtocol.v2.CommandExecutionApprovalDecision
type FileDecision = CodexProtocol.v2.FileChangeApprovalDecision

/** What the adapter must remember to answer an approval later. */
export interface PendingApproval {
  readonly approval: Approval
  /** Raw runtime decisions, indexed by the option ids handed to the UI. */
  readonly rawDecisions: ReadonlyMap<string, unknown>
  readonly kind: 'command' | 'fileChange' | 'permission' | 'userInput' | 'elicitation'
  respond(result: unknown): void
  fail(code: number, message: string): void
}

const DEFAULT_COMMAND_DECISIONS: readonly CommandDecision[] = [
  'accept',
  'acceptForSession',
  'decline',
]

/**
 * For many commands Codex offers only yes and the end of the turn, which leaves a person who wants neither with no
 * answer. `decline` is one of its decisions for every command, so a plain no stands beside the end of the turn.
 */
const withPlainNo = (offered: readonly CommandDecision[]): readonly CommandDecision[] =>
  offered.includes('decline') ? offered : offered.flatMap((decision): CommandDecision[] => decision === 'cancel' ? ['decline', decision] : [decision])

/**
 * A decision as a card reads it. `grant` types only Codex's session choices (`session-tool`), which a phone may offer;
 * the lasting ones (an exec-policy prefix Codex chooses, a host allow) stay untyped, as the desk's card has always read
 * them, and a phone never offers them.
 */
type Described = { label: string; description?: string; intent: ApprovalOption['intent']; grant?: ApprovalOption['grant'] }

const describeCommandDecision = (
  decision: CommandDecision,
): Described => {
  if (typeof decision === 'object') {
    if ('acceptWithExecpolicyAmendment' in decision) {
      return {
        label: 'Always allow commands like this',
        description: 'Adds a rule so similar commands run without asking again.',
        intent: 'approveAlways',
      }
    }
    return {
      label: 'Allow this host',
      description: 'Permits network access to this host for future requests.',
      intent: 'approveAlways',
    }
  }
  switch (decision) {
    case 'accept':
      return { label: 'Allow', intent: 'approve' }
    case 'acceptForSession':
      return {
        label: 'Allow for this session',
        description: 'Runs without asking again until this session ends.',
        intent: 'approveAlways',
        grant: 'session-tool',
      }
    case 'decline':
      return { label: 'Deny', intent: 'deny' }
    case 'cancel':
      return { label: 'Cancel turn', intent: 'cancel' }
  }
}

const describeFileDecision = (
  decision: FileDecision,
): Described => {
  switch (decision) {
    case 'accept':
      return { label: 'Apply', intent: 'approve' }
    case 'acceptForSession':
      return {
        label: 'Apply and allow for this session',
        intent: 'approveAlways',
        grant: 'session-tool',
      }
    case 'decline':
      return { label: 'Reject', intent: 'deny' }
    case 'cancel':
      return { label: 'Cancel turn', intent: 'cancel' }
  }
}

const buildOptions = <T>(
  decisions: readonly T[],
  describe: (decision: T) => Described,
): { options: ApprovalOption[]; raw: Map<string, unknown> } => {
  const options: ApprovalOption[] = []
  const raw = new Map<string, unknown>()
  decisions.forEach((decision, index) => {
    const id = `opt-${index}`
    const described = describe(decision)
    options.push({
      id,
      label: described.label,
      ...(described.description ? { description: described.description } : {}),
      intent: described.intent,
      ...(described.grant ? { grant: described.grant } : {}),
    })
    raw.set(id, decision)
  })
  return { options, raw }
}

const base = (params: {
  threadId: string
  turnId?: string | null
  itemId?: string
  startedAtMs?: number
  reason?: string | null
}, id: string) => ({
  id: makeApprovalId(id),
  sessionId: sessionId(params.threadId),
  ...(params.turnId ? { turnId: turnId(params.turnId) } : {}),
  ...(params.itemId ? { itemId: itemId(params.itemId) } : {}),
  requestedAt: params.startedAtMs ?? Date.now(),
  reason: params.reason ?? null,
})

/**
 * The text a stdin approval is asking to send, out of the line Codex
 * composes for it: `write_stdin --session-id <id> <text>`.
 *
 * Read tolerantly rather than by one exact shape. The argv is Codex's to
 * change — another flag, a different order — and a strict pattern that stops
 * matching would put `write_stdin --session-id 42 y` in front of a person as
 * the thing they are approving. So the tool's own name goes, then any
 * leading `--flag value` pairs, and what remains is the text. A line that
 * does not begin with the tool's name is passed through untouched: it is
 * some shape this code has not met, and showing it whole is better than
 * showing a piece of it.
 */
export const stdinInputOf = (composed: string): string => {
  const tokenRegex = /\S+/g
  const first = tokenRegex.exec(composed)
  if (!first || first[0] !== 'write_stdin' || first.index !== 0) return composed
  let lastIndex = tokenRegex.lastIndex
  while (true) {
    const flagMatch = tokenRegex.exec(composed)
    if (!flagMatch || !flagMatch[0].startsWith('--')) break
    // If a flag token or value opens a quote (' or "), stop and pass through
    // rather than guessing a boundary (#326).
    if (flagMatch[0].includes("'") || flagMatch[0].includes('"')) return composed
    if (flagMatch[0].includes('=')) {
      // `--flag=value` carries its value.
      lastIndex = tokenRegex.lastIndex
    } else {
      // `--flag value` takes the next word.
      const valMatch = tokenRegex.exec(composed)
      if (valMatch) {
        if (valMatch[0].includes("'") || valMatch[0].includes('"')) return composed
        lastIndex = tokenRegex.lastIndex
      } else {
        lastIndex = flagMatch.index + flagMatch[0].length
        break
      }
    }
  }
  // Sliced directly from the original token offset rather than doing an indexOf
  // on a rejoined string, so irregular whitespace between flags does not corrupt
  // the slice index and the remaining text keeps the whitespace it was typed with.
  const rest = composed.slice(lastIndex)
  return rest.replace(/^[ \t]/, '')
}

/** A command an item announced when it began: its line and its folder. */
export interface StartedCommand { readonly command: string; readonly cwd: string }

export const mapCommandApproval = (
  requestId: string,
  params: CodexProtocol.v2.CommandExecutionRequestApprovalParams,
  /**
   * The command the approval's item started, and where. A stdin approval does
   * not repeat it, and any other may leave its folder out — the request names
   * the item, and the item was announced when the command began — so the
   * caller looks it up.
   */
  started?: StartedCommand,
): { approval: Approval; raw: Map<string, unknown> } => {
  const { options, raw } = buildOptions(
    withPlainNo(params.availableDecisions ?? DEFAULT_COMMAND_DECISIONS),
    describeCommandDecision,
  )
  const extraGrants = [
    ...(params.additionalPermissions != null ? [{ label: 'Additional permissions', value: JSON.stringify(params.additionalPermissions) }] : []),
    ...(params.networkApprovalContext != null ? [{ label: 'Network approval context', value: JSON.stringify(params.networkApprovalContext) }] : []),
  ]
  // 0.153.0 added `kind`. A stdin approval is input to a command that is
  // already running: its `command` is the `write_stdin --session-id <id>
  // <text>` line Codex composed, and `cwd` is where that command was
  // launched. Read as an ordinary command it asked the person to approve
  // "(unknown command)" — or worse, a line that looked like a command to
  // run — so the kind decides the shape.
  if (params.kind === 'writeStdin') {
    const composed = params.command ?? ''
    const input = stdinInputOf(composed)
    return {
      approval: {
        ...base(params, requestId),
        ...(extraGrants.length ? { extraGrants } : {}),
        type: 'command',
        kind: 'stdin',
        command: started?.command ?? '(a running command)',
        cwd: params.cwd ?? '',
        input,
        actions: [],
        options,
      },
      raw,
    }
  }
  // A step inside a command (`approvalId`) may have moved since, so its item's folder says nothing of it.
  const cwd = params.cwd ?? (params.approvalId == null ? started?.cwd : undefined)
  return {
    approval: {
      ...base(params, requestId),
      ...(extraGrants.length ? { extraGrants } : {}),
      type: 'command',
      // On Windows, as a person would type it: each backslash once (#2699).
      command: params.command?.trim() ? typedCommand(params.command, cwd) : '(unknown command)',
      ...(params.command?.trim() ? {} : { unsaid: true as const }),
      cwd: cwd ?? '',
      actions: mapCommandActions(params.commandActions ?? [], cwd),
      options,
    },
    raw,
  }
}

export const mapFileChangeApproval = (
  requestId: string,
  params: CodexProtocol.v2.FileChangeRequestApprovalParams,
  /**
   * Codex does not repeat the diff in the approval request — it arrives on the
   * `fileChange` item that the approval refers to, which the caller has already
   * seen.
   */
  changes: readonly CodexProtocol.v2.FileUpdateChange[] = [],
): { approval: Approval; raw: Map<string, unknown> } => {
  const { options, raw } = buildOptions<FileDecision>(
    ['accept', 'acceptForSession', 'decline'],
    describeFileDecision,
  )
  // The folder it opens stays open for the session, so the plain yes lasts as well.
  const lasting = params.grantRoot ? options.map(option => option.intent === 'approve' ? { ...option, lasts: 'conversation' as const } : option) : options
  return {
    approval: {
      ...base(params, requestId),
      type: 'fileChange',
      changes: changes.map(mapFileChange),
      // One without its text reads as an empty file.
      ...(changes.every(change => typeof (change as { diff?: unknown } | null)?.diff === 'string') ? {} : { unsaid: true as const }),
      grantRoot: params.grantRoot ?? null,
      options: lasting,
    },
    raw,
  }
}

type Place = NonNullable<PermissionApproval['access']>[number]
type Fields = Readonly<Record<string, unknown>>
const fieldsOf = (value: unknown): Fields | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Fields : null
/** Nothing in it but these keys: another one may ask for something no card would say. */
const onlyHas = (value: Fields, ...keys: string[]): boolean => Object.entries(value).every(([key, one]) => keys.includes(key) || one === null || one === undefined)

/** Where one entry of a wider grant points, in words where Codex has a sign for it; null for one this adapter cannot read. */
const placeOf = (given: unknown): string | null => {
  if (typeof given === 'string') return given || null
  const path = fieldsOf(given), special = path?.type === 'special' && onlyHas(path, 'type', 'value') ? fieldsOf(path.value) : null
  if (path?.type === 'path' && onlyHas(path, 'type', 'path') && typeof path.path === 'string') return path.path || null
  if (path?.type === 'glob_pattern' && onlyHas(path, 'type', 'pattern') && typeof path.pattern === 'string') return path.pattern || null
  if (!special || !onlyHas(special, 'kind', ...(special.kind === 'project_roots' ? ['subpath'] : []))) return null
  switch (special.kind) {
    case 'root': return '/'
    case 'slash_tmp': return '/tmp'
    case 'tmpdir': return 'the temporary folder'
    case 'minimal': return 'the system folders programs need'
    case 'project_roots': {
      const { subpath } = special
      if (subpath === null || subpath === undefined || subpath === '') return 'the project'
      return typeof subpath === 'string' && !/^[/\\~]|^[A-Za-z]:|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(subpath) ? `${subpath} in the project` : null
    }
    default: return null
  }
}

/** The places a wider grant names and what may be done in each. `unread` when any part of it is not among them. */
const placesOf = (given: unknown): { readonly places: readonly Place[]; readonly unread: boolean } => {
  if (given === null || given === undefined) return { places: [], unread: false }
  const asked = fieldsOf(given)
  let unread = !asked || !onlyHas(asked, 'read', 'write', 'entries')
  const list = (key: string): readonly unknown[] => {
    const value = asked?.[key] ?? []
    if (!Array.isArray(value)) unread = true
    return Array.isArray(value) ? value : []
  }
  type Found = { readonly path: string | null; readonly may: Place['may'] | null }
  const found: readonly Found[] = [
    ...(['read', 'write'] as const).flatMap(may => list(may).map((path): Found => ({ path: placeOf(path), may }))),
    ...list('entries').map((entry): Found => {
      const one = fieldsOf(entry), use = one?.access
      return { path: one && onlyHas(one, 'path', 'access') ? placeOf(one.path) : null, may: use === 'deny' ? 'none' : use === 'read' || use === 'write' ? use : null }
    }),
  ]
  const places = found.flatMap((one): Place[] => {
    if (one.path !== null && one.may !== null) return [{ path: one.path, may: one.may }]
    unread = true
    return []
  })
  return { places, unread }
}

export const mapPermissionApproval = (
  requestId: string,
  params: CodexProtocol.v2.PermissionsRequestApprovalParams,
): { approval: Approval; raw: Map<string, unknown> } => {
  const asked: Fields = fieldsOf(params.permissions) ?? {}
  const { places, unread } = placesOf(asked.fileSystem ?? asked.filesystem)
  const reach = fieldsOf(asked.network)
  const network: string[] = []
  if (reach?.enabled) network.push('Network access')
  const domains = Array.isArray(reach?.domains) ? reach.domains.map(one => typeof one === 'string' ? one : fieldsOf(one)?.domain) : []
  for (const domain of domains) if (typeof domain === 'string' && domain && !network.includes(domain)) network.push(domain)
  // What is granted is what was asked, whole. So a part this adapter does not read is on the card as it came, for the
  // person at the computer; every other card leaves it to them.
  const whole = !unread && places.length + network.length > 0 && onlyHas(asked, 'network', asked.fileSystem ? 'fileSystem' : 'filesystem') &&
    (reach ? onlyHas(reach, 'enabled') : asked.network === null || asked.network === undefined)

  const raw = new Map<string, unknown>([
    ['opt-grant-turn', { grant: true, scope: 'turn', permissions: params.permissions }],
    ['opt-grant-session', { grant: true, scope: 'session', permissions: params.permissions }],
    ['opt-deny', { grant: false }],
  ])

  return {
    approval: {
      ...base(params, requestId),
      type: 'permission',
      summary: params.reason ?? 'Codex is requesting additional permissions.',
      // A folder of the project is meant from here.
      ...(params.cwd ? { cwd: params.cwd } : {}),
      filesystem: [...new Set(places.map(place => place.path))],
      access: places,
      network,
      ...(whole ? {} : { extraGrants: [{ label: 'Additional permissions', value: JSON.stringify(params.permissions ?? null) }] }),
      options: [
        { id: 'opt-grant-turn', label: 'Grant for this turn', intent: 'approve', lasts: 'turn' },
        {
          id: 'opt-grant-session',
          label: 'Grant for this session',
          intent: 'approveAlways',
        },
        { id: 'opt-deny', label: 'Deny', intent: 'deny' },
      ],
    },
    raw,
  }
}

export const mapUserInputApproval = (
  requestId: string,
  params: CodexProtocol.v2.ToolRequestUserInputParams,
): { approval: Approval; raw: Map<string, unknown> } => {
  // One decision carries at most `TYPED_ANSWERS_MAX` typed answers, so past
  // that many a question is answered by its choices only: a card offering
  // more fields than it can send would be refused after it was filled in.
  let typed = 0
  return {
    approval: {
      ...base(params, requestId),
      type: 'userInput',
      tool: 'request_user_input',
      questions: params.questions.map((question) => ({
        id: question.id,
        question: question.question,
        header: question.header,
        // Codex's question shape has no multi-select flag today.
        multiSelect: false,
        options: (question.options ?? []).map(
          (option, index): QuestionOption => ({
            id: `${question.id}:${index}`,
            label: option.label,
            description: option.description,
          }),
        ),
        // `isOther` accepts a typed answer: beside the choices, or alone when
        // there are none. A secret is never typed into the card, where it would
        // be shown and kept like any other answer, so a secret question stays
        // choices only.
        ...(question.isOther && !question.isSecret && typed++ < TYPED_ANSWERS_MAX ? { text: true as const } : {}),
      })),
    },
    raw: new Map(),
  }
}

/**
 * The elicitations a person can answer: a form to fill in, or a page to
 * visit. Codex 0.155.0 added a third kind, `openai/userVerification`, which
 * is answered with a signature over a challenge, made by a key enrolled on
 * the device — nothing a person could type — so the router answers it before
 * it gets here, and the compiler holds that.
 */
export type AnswerableElicitation = Exclude<
  CodexProtocol.v2.McpServerElicitationRequestParams,
  { readonly mode: 'openai/userVerification' }
>

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** An empty object form asks for consent. A form that can require input stays a question. */
const isConfirmation = (value: unknown): boolean => {
  const schema = record(value)
  if (schema?.['type'] !== 'object' || Object.keys(schema).some(key =>
    !['$schema', 'type', 'title', 'description', 'properties', 'required', 'additionalProperties'].includes(key))) return false
  const properties = record(schema['properties'])
  const required = schema['required']
  return (!Object.hasOwn(schema, 'properties') || (!!properties && Object.keys(properties).length === 0)) &&
    (required === undefined || (Array.isArray(required) && required.length === 0)) &&
    (schema['additionalProperties'] === undefined || typeof schema['additionalProperties'] === 'boolean')
}

/** Name each argument and keep strings, numbers, lists, and nested records distinct. */
const argumentWords = (value: unknown): string => {
  const lines: string[] = []
  const pending: { value: unknown; label: string; indent: string }[] = [{ value, label: '', indent: '' }]
  let entry: (typeof pending)[number] | undefined
  while ((entry = pending.pop()) !== undefined) {
    const { label, indent, value } = entry
    const object = record(value)
    const children = object ? Object.entries(object).map(([key, child]) => ({
      label: /^[\w.-]+$/.test(key) ? key : visibleText(JSON.stringify(key)), value: child,
    })) : Array.isArray(value) ? value.map((child, index) => ({ label: `Item ${index + 1}`, value: child })) : null
    const prefix = label ? `${indent}${label}: ` : ''
    if (children?.length) {
      if (label || !object) lines.push(`${prefix}${object ? 'Object' : 'List'}`)
      const childIndent = label || !object ? `${indent}  ` : indent
      for (const child of children.reverse()) pending.push({ ...child, indent: childIndent })
    } else {
      const shown = object ? (label ? 'Empty object' : 'None') : Array.isArray(value) ? 'Empty list' : visibleText(JSON.stringify(value) ?? 'None')
      lines.push(`${prefix}${shown}`)
    }
  }
  return lines.join('\n')
}

export const mapElicitationApproval = (
  requestId: string,
  params: AnswerableElicitation,
): { approval: Approval; raw: Map<string, unknown> } => {
  const common = base({ threadId: params.threadId, turnId: params.turnId }, requestId)
  if (params.mode !== 'url' && isConfirmation(params.requestedSchema)) {
    const meta = record(params._meta)
    const call = meta?.['codex_approval_kind'] === 'mcp_tool_call' ? meta : undefined
    const prefix = `Allow the ${params.serverName} MCP server to run tool `
    const fallback = params.message.startsWith(prefix)
      ? /^(?:"([\w.-]+)"|([\w.-]+))\?$/.exec(params.message.slice(prefix.length)) : null
    const name = call?.['tool_name']
    const tool = typeof name === 'string' && name !== '' ? name : fallback?.[1] ?? fallback?.[2]
    const args = call?.['tool_params']
    const hasArguments = call !== undefined && (args == null || record(args) !== undefined)
    const standardMessage = tool !== undefined && [`${prefix}"${tool}"?`, `${prefix}${tool}?`].includes(params.message)
    const reason = [standardMessage ? '' : visibleText(params.message), tool && !hasArguments ? 'Tool arguments were not provided.' : '']
      .filter(Boolean).join('\n')
    return {
      approval: {
        ...common, type: 'permission', asks: 'tool', summary: params.message,
        reason: reason || null,
        facts: [
          { label: 'Server', value: visibleText(params.serverName) },
          ...(tool ? [{ label: 'Tool', value: visibleText(tool) }] : []),
          ...(hasArguments ? [{ label: 'Arguments', value: argumentWords(args ?? {}) }] : []),
        ],
        options: [
          { id: 'allow', label: 'Allow once', intent: 'approve' },
          { id: 'decline', label: 'Decline', intent: 'deny' },
        ],
      },
      raw: new Map([['allow', { action: 'accept', content: {}, _meta: null }]]),
    }
  }
  return {
    approval: {
      ...common, type: 'elicitation', server: params.serverName, message: params.message,
      schema: params.mode === 'url' ? { url: params.url } : params.requestedSchema,
    },
    raw: new Map(),
  }
}

/**
 * Turns a UI answer map back into the shape Codex expects for
 * `item/tool/requestUserInput`.
 */
export const toUserInputResponse = (
  approval: Extract<Approval, { type: 'userInput' }>,
  answers: Readonly<Record<string, readonly string[]>>,
  text: Readonly<Record<string, string>> = {},
): CodexProtocol.v2.ToolRequestUserInputResponse => {
  const out: Record<string, unknown> = {}
  for (const question of approval.questions) {
    const chosen = answers[question.id] ?? []
    // The UI answers with option ids; Codex wants the labels back.
    const labels = chosen.map((optionId) => {
      const option = question.options.find((candidate) => candidate.id === optionId)
      return option?.label ?? optionId
    })
    // A typed answer is one more answer, after any chosen: Codex reads the
    // list as the person's answers, in order. Only a question that takes one.
    const typed = question.text ? text[question.id]?.trim() : undefined
    out[question.id] = { answers: typed ? [...labels, typed] : labels }
  }
  return { answers: out } as CodexProtocol.v2.ToolRequestUserInputResponse
}
