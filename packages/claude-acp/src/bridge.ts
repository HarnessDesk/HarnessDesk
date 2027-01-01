import { spawn, spawnSync } from 'node:child_process'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, fstatSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { mkdirSync, renameSync, rmSync } from 'node:fs'
import {
  ndJsonStream,
  RequestError,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type SessionOptionsRequest,
  type SessionOptionsResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable'
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk'
import type { CanUseTool, ResolvedSettings, ResolveSettingsOptions, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import { ClaudeAcpAgent, nodeToWebReadable, nodeToWebWritable, v1AgentApp } from '@agentclientprotocol/claude-agent-acp'
import { parseGitCommand, gitCommandDirectories, gitAliasResolver, testRunTool, COMPACTION_NOTICE, DESK_TOOL_CEILINGS, isCompactionSummary, peelDeskContextPrefix, readLimitRefusal, withoutCompaction } from '@harnessdesk/protocol'

import { sessionFiles, sourceOf, trash } from './store.js'
import { DELEGATION_CAPABILITY, DELEGATION_LIST, DELEGATION_NOTIFICATION } from './delegation-wire.js'
import { SESSION_DELETE, SESSION_DELETE_CAPABILITY, TASKS_CAPABILITY, TASKS_CLEAR, TASKS_LIST, TASKS_NOTIFICATION, TASKS_STOP } from './tasks-wire.js'
import { DelegationRegistry } from './delegation.js'
import { readTaskOutput } from './task-output.js'
import { childEnvironment, environmentAck, environmentIn } from './lane-environment.js'
import { readOnlyShellCommand } from './shell-allowlist.js'
import { closeAmbientConfig, guardWrites, sameWriteRoots, writeRootsAck, writeRootsApplied } from './write-roots.js'
import { FIRST_TOOL, FIRST_TOOL_CAPABILITY, FirstToolWatch } from './first-tool.js'
import { TaskRegistry } from './tasks.js'
import { backgroundReport, oneLine, tagContents, userTexts } from './background-report.js'
import { OwnTurns, storedOwnTurns, type StoredOwnTurn } from './own-turns.js'
import { apiRetryOf, gaveUpLine, RETRY_NOTIFICATION, SIGNED_OUT_GRACE_MS, SignInRefusals, type GaveUpLine } from './api-retry.js'
import { AGENT_WORD_NOTICE, noAnswerMessage, noConnectionMessage } from '@harnessdesk/protocol'
import { OWN_TURN_CAPABILITY, OWN_TURN_NOTIFICATION } from './own-turn-wire.js'
import { MODEL_NOTIFICATION, modelFallbackOf, modelRowOf, plainLine } from './model-wire.js'
import {
  ATTACHMENT_CAPABILITY_VALUE,
  ATTACHMENT_RECEIPT,
  ATTACHMENTS_CAPABILITY,
  attachmentOptions,
  attachmentReceipt,
  decodeAttachmentInput,
  type AttachmentInput,
  type StagedAttachments,
} from './attachments.js'

import { SESSION_SOURCE, SESSION_SOURCE_CAPABILITY } from './session-source-wire.js'
import { SESSION_LOADOUT, SESSION_LOADOUT_CAPABILITY } from './loadout-wire.js'
import { ManagerDoor, MANAGER_MIN_CLAUDE_CODE } from './manager.js'
import { MANAGER_CAPABILITY, MANAGER_OPEN, MANAGER_TURN } from './manager-wire.js'
import { spentLimit } from './spent-limit.js'
import { USAGE_READ, USAGE_CAPABILITY, UsageReader } from './usage.js'

/**
 * HarnessDesk's `_meta.steering.synthetic`: the words are relayed for someone
 * else (another agent, the Lead) or written by the desk, not typed by the
 * person into this conversation. Null when the key holds something else.
 */
const steeringSynthetic = (params: { readonly _meta?: unknown }): boolean | null => {
  const steering = (params._meta as { steering?: { synthetic?: unknown } } | null | undefined)?.steering
  const value = steering?.synthetic
  return value === undefined ? false : typeof value === 'boolean' ? value : null
}
/**
 * Claude Code 2.1.332 reads a message injected mid-turn as the person's own
 * unless it says `isSynthetic`. A relayed one says so, and no longer claims
 * the human origin the upstream conversion stamps on every ACP prompt.
 */
export const asSyntheticSteer = <T extends { readonly type?: unknown }>(message: T): T => {
  if (message?.type !== 'user') return message
  const { origin: _origin, ...rest } = message as T & { origin?: unknown }
  return { ...rest, isSynthetic: true } as unknown as T
}
/** Whether a prompt's `_meta` marks it as words no person typed here: a relayed steer that arrived as the turn ended. */
export const promptSynthetic = (params: unknown): boolean => {
  const meta = (params as { _meta?: { harnessdesk?: { synthetic?: unknown } } } | null)?._meta
  return meta?.harnessdesk?.synthetic === true
}
const DEFAULT = 'default'
/** What the default ("Manual") permission mode does not ask about, in the words the composer shows under the modes. */
export const MANUAL_MODE_NOTE = 'Manual asks before edits and commands that change things. Commands that only read or wait, such as ls, cat or sleep, run without asking.'
/**
 * What each permission mode lets Claude Code do without asking, one line each,
 * shown under the mode in the composer's Permissions menu. Claude Code's own
 * lines ("Accepts all permissions", "Claude handles permission decisions") said
 * who decides, not what then happens (blind test round 18). A mode not listed
 * keeps the agent's own line.
 */
export const PERMISSION_MODE_LINES: Readonly<Record<string, string>> = {
  default: 'Asks before edits and commands that change things.',
  acceptEdits: 'Edits files and runs file commands such as mkdir, mv or rm in the project without asking; asks before other commands.',
  plan: 'Reads and plans; changes nothing until you approve the plan.',
  auto: 'A safety check approves routine actions; risky ones are stopped or come to you.',
  dontAsk: 'Never asks: runs only what was allowed beforehand and refuses the rest.',
  bypassPermissions: 'Runs every edit and command without asking.',
}
/** Claude Code's permission modes, most careful first. */
export const PERMISSION_MODE_ORDER: readonly string[] = ['default', 'acceptEdits', 'auto', 'bypassPermissions']
/** Whether a mode is known to let Claude Code do no more than another. Plan is the most careful; a mode with no place in the order cannot be told. */
const asksAtLeast = (mode: string | undefined, other: string): boolean => {
  const place = (one: string | undefined): number => one === 'plan' ? -1 : one !== undefined && PERMISSION_MODE_ORDER.includes(one) ? PERMISSION_MODE_ORDER.indexOf(one) : NaN
  return mode === other || place(mode) <= place(other)
}
const EFFORT_OPTION_ID = 'effort'
const AUTOCOMPACT_OPTION_ID = 'autocompact'
const OUTPUT_STYLE_OPTION_ID = 'output_style'
const INSTRUCTIONS_CAPABILITY = 'instructions'
const CLAUDE_CONFIG_DIR = process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')
const TITLE_WINDOW = 512 * 1024
const LABELS: Readonly<Record<string, string>> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
const AUTOCOMPACT_CHOICES = [
  { value: DEFAULT, name: 'Default', description: "Claude Code's own setting for this project." },
  { value: 'auto', name: 'Automatic', description: 'Claude Code decides when to compact.' },
  { value: '100k', name: '100k' },
  { value: '200k', name: '200k' },
  { value: '500k', name: '500k' },
  { value: '1m', name: '1M' },
] as const
type Meta = Record<string, unknown> | null | undefined

const encodeProjectPath = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')
export const transcriptPath = (cwd: string, sessionId: string): string => join(CLAUDE_CONFIG_DIR, 'projects', encodeProjectPath(cwd), `${sessionId}.jsonl`)

const WRAPPER_TAGS = ['local-command-caveat', 'local-command-stdout', 'local-command-stderr', 'command-name', 'command-message', 'command-args', 'system-reminder', 'preview-annotation-context', 'context'] as const
const FOLDED_TAGS = ['context', 'preview-annotation-context'] as const
const PLUMBING_TAGS = [...WRAPPER_TAGS.filter((tag) => !(FOLDED_TAGS as readonly string[]).includes(tag)), 'task-notification'] as const
const INTERRUPTIONS = ['[Request interrupted by user', '[Request interrupted for tool use']
const IMAGE_NOTES = /\[Image:[^\]]*\]/g

export const unwrap = (title: string | null | undefined): string | null => {
  let text = title ?? ''
  text = peelDeskContextPrefix(text)?.text ?? text
  for (const tag of WRAPPER_TAGS) {
    if (tag === 'context') continue
    text = text.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?(?:</${tag}>|$)`, 'g'), ' ')
  }
  const cleaned = text.replace(/\s+/g, ' ').trim()
  return cleaned.length > 0 ? cleaned : null
}
/** The marker Claude Code leaves where a turn was stopped. */
const isInterruption = (text: string): boolean => INTERRUPTIONS.some((marker) => text.trim().startsWith(marker))
export type Replayed = { readonly kind: 'prompt'; readonly text: string } | { readonly kind: 'notice'; readonly text: string; readonly echo?: true } | null
export type StoredKind = 'meta' | 'compact'

/** Joins the words on both sides of something taken out, with one gap where there were two. The first line keeps its indent. */
const closeGap = (before: string, after: string): string => {
  const left = before.trimEnd(), right = after.trimStart()
  if (!left) return /^\s*\n/.test(after) ? after.replace(/^\s*\n/, '') : right
  if (!right) return left
  const gap = `${before.slice(left.length)}${after.slice(0, after.length - right.length)}`.split('\n')
  return `${left}${gap.length === 1 ? ' ' : `${gap.length === 2 ? '\n' : '\n\n'}${gap.at(-1)}`}${right}`
}
/**
 * The person's words without what Claude Code wrote around them. The words
 * keep their own spacing: indented code, a table or blank lines are part of
 * what was typed, and a replay that changes them is no longer the message the
 * desk saved. A tag that is never closed is a word of theirs.
 */
const withoutPlumbing = (text: string): string =>
  PLUMBING_TAGS.reduce((said, tag) => said.split(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`)).reduce(closeGap), text)
export const classifyReplayed = (raw: string, stored?: StoredKind): Replayed => {
  const text = raw.trim()
  if (text.length === 0) return null
  if (isInterruption(text)) return { kind: 'notice', text: 'Interrupted' }
  const report = backgroundReport(text)
  if (report !== null) return { kind: 'notice', text: report }
  for (const tag of ['local-command-stdout', 'local-command-stderr'] as const) {
    if (!text.includes(`<${tag}>`)) continue
    const said = oneLine(tagContents(text, tag) ?? '')
    return said.length > 0 ? { kind: 'notice', text: said, echo: true } : null
  }
  const spoken = withoutPlumbing(raw)
  if (spoken.trim().length === 0) return null
  if (stored === undefined) return { kind: 'prompt', text: spoken }
  if (stored === 'compact') return { kind: 'notice', text: COMPACTION_NOTICE }
  const worth = spoken.replace(IMAGE_NOTES, ' ').replace(/[ \t]+/g, ' ').trim()
  return worth.length > 0 ? { kind: 'notice', text: `Claude Code added: ${oneLine(worth)}` } : null
}

/** The end of a stored conversation, at most `most` bytes of it. */
const endOf = (path: string, most: number): string | null => {
  let handle: number
  try { handle = openSync(path, 'r') } catch { return null }
  try {
    const size = fstatSync(handle).size
    const length = Math.min(size, most)
    const buffer = Buffer.alloc(length)
    readSync(handle, buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally { closeSync(handle) }
}

export const storedTitle = (path: string): string | null => {
  let ai: string | null = null
  for (const line of (endOf(path, TITLE_WINDOW) ?? '').split('\n').reverse()) {
    if (!line.includes('-title"')) continue
    try {
      const entry = JSON.parse(line) as { type?: string; customTitle?: string; aiTitle?: string }
      if (entry.type === 'custom-title') {
        const named = unwrap(entry.customTitle)
        if (named) return named
      }
      if (entry.type === 'ai-title' && ai === null) ai = unwrap(entry.aiTitle)
    } catch { continue }
  }
  return ai
}

/** How much of a first prompt names a conversation: the same width the sidebar's other names are cut at. */
const NAME_LIMIT = 200

/**
 * What a person first asked in a stored conversation, past everything Claude
 * Code or the desk put in the user's seat that no one typed.
 *
 * The SDK names a conversation Claude Code never titled after its first
 * prompt, and a conversation that was continued after a compaction opens with
 * the summary Claude wrote of what it dropped (`isCompactSummary`): "This
 * session is being continued from a previous conversation…". So the name is
 * read from the transcript instead, skipping that, a slash command's caveat,
 * a background task's report and a reminder — the first message that is a
 * person's words. Read from the head of the file only; nothing here costs a
 * token.
 */
export const firstPromptOf = (path: string): string | null => {
  let handle: number
  try { handle = openSync(path, 'r') } catch { return null }
  try {
    const length = Math.min(fstatSync(handle).size, TITLE_WINDOW)
    const buffer = Buffer.alloc(length)
    readSync(handle, buffer, 0, length, 0)
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.startsWith('{') || !line.includes('"user"')) continue
      let entry: { type?: string; isMeta?: boolean; isCompactSummary?: boolean; isSidechain?: boolean; message?: { content?: unknown } }
      // The window can cut the last line in half; half a line is not an entry.
      try { entry = JSON.parse(line) } catch { continue }
      if (entry.type !== 'user' || entry.isMeta === true || entry.isCompactSummary === true || entry.isSidechain === true) continue
      const content = entry.message?.content
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((block: { type?: string; text?: unknown } | null) => (block?.type === 'text' ? String(block.text) : '')).join('\n')
          : ''
      const replay = classifyReplayed(text)
      if (replay?.kind !== 'prompt') continue
      const name = unwrap(withoutCompaction(replay.text))
      if (name !== null && !isCompactionSummary(name)) return name.slice(0, NAME_LIMIT)
    }
    return null
  } finally { closeSync(handle) }
}

/** Where the last prompt is looked for: Claude Code writes it again at the end of the file, and its own library looks no further. */
const LAST_PROMPT_WINDOW = 64 * 1024

/**
 * The name of a stored conversation, given what the agent calls it.
 *
 * Claude Code keeps the last thing a person asked beside the messages, and its
 * library calls a conversation that has no name yet by that: a chat about a
 * failing build was "Continue" once somebody had pressed Continue in it. Such
 * a name says nothing of the conversation, changes with every message, and is
 * not the opening the desk takes for "no name yet". So it is called by the
 * first thing a person asked; any other name is left as the agent said it.
 */
export const nameOfStored = (title: string, path: string): string => {
  for (const line of (endOf(path, LAST_PROMPT_WINDOW) ?? '').split('\n').reverse()) {
    if (!line.includes('"last-prompt"')) continue
    let entry: { type?: string; lastPrompt?: unknown }
    try { entry = JSON.parse(line) } catch { continue }
    if (entry.type !== 'last-prompt' || typeof entry.lastPrompt !== 'string') continue
    const last = entry.lastPrompt.replace(/\s+/g, ' ').trim(), said = title.trim()
    const same = last !== '' && (said === last || said.endsWith('…') && last.startsWith(said.slice(0, -1)))
    return same ? storedTitle(path) ?? firstPromptOf(path) ?? title : title
  }
  return title
}

/**
 * The agent's listing, with a summary it wrote of its own history taken off
 * any row's name.
 *
 * A row whose name is only that summary — or the continuation message — has
 * no name; it takes the first real thing a person asked, from `promptOf`, or
 * none. A row that was never named, or was named by anything else, is left
 * exactly as the agent said it.
 */
export const withRealTitles = <T extends { readonly title?: string | null; readonly cwd: string; readonly sessionId: string }>(
  rows: readonly T[],
  promptOf: (row: T) => string | null,
): T[] =>
  rows.map((row) => {
    if (!row.title) return row
    const title = withoutCompaction(row.title).trim()
    if (title === row.title) return row
    return { ...row, title: title !== '' ? title : promptOf(row) }
  })

const safeBlock = (block: unknown): unknown => {
  const shaped = block as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown; source?: { type?: unknown; data?: unknown; media_type?: unknown; url?: unknown } } | null
  if (shaped === null || typeof shaped !== 'object') return { type: 'text', text: '[unreadable content]' }
  if (shaped.type === 'text' && typeof shaped.text === 'string') return block
  if (shaped.type === 'image') {
    if (typeof shaped.data === 'string' && typeof shaped.mimeType === 'string') return block
    if (shaped.source?.type === 'base64' && typeof shaped.source.data === 'string') return { type: 'image', data: shaped.source.data, mimeType: shaped.source.media_type ?? 'image/png' }
    if (typeof shaped.source?.url === 'string') return { type: 'text', text: `[image: ${shaped.source.url}]` }
    return { type: 'text', text: '[image]' }
  }
  return { type: 'text', text: `[${typeof shaped.type === 'string' ? shaped.type : 'unknown'} content]` }
}
/**
 * A finished Read, with Claude Code's own tool_result carried through: a
 * picture or a document the adapter cannot shape arrives as raw blocks, and
 * the record keeps the raw result whichever way it came.
 *
 * A text file's result is a plain string. That string is already the record
 * (`rawOutput`, which the transcript shows), so it adds no content entry: a
 * string is not a block, and shaping it as one put an "[unreadable content]"
 * box above every text Read whose result came without content of its own.
 */
export const withRawReadResult = (
  update: Extract<SessionNotification['update'], { sessionUpdate: 'tool_call_update' }>,
  raw: unknown,
): SessionNotification['update'] => {
  if (raw === undefined || update.rawOutput !== undefined) return update
  const hasContent = Array.isArray(update.content) && update.content.length > 0
  const content = hasContent || !Array.isArray(raw) ? undefined : raw.map((block) => ({ type: 'content', content: safeBlock(block) }))
  return { ...update, ...(content && content.length > 0 ? { content } : {}), rawOutput: raw } as SessionNotification['update']
}
export const acpSafeToolContent = (update: SessionNotification['update']): SessionNotification['update'] => {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return update
  const entries = (update as { content?: readonly unknown[] }).content
  if (!Array.isArray(entries)) return update
  let changed = false
  const safe = entries.map((entry) => {
    const wrapper = entry as { type?: unknown; content?: unknown }
    if (wrapper === null || typeof wrapper !== 'object' || wrapper.type !== 'content') return entry
    const block = safeBlock(wrapper.content)
    if (block === wrapper.content) return entry
    changed = true
    return { ...wrapper, content: block }
  })
  return changed ? ({ ...update, content: safe } as SessionNotification['update']) : update
}

export const levelsOf = (models: readonly { value: string; supportedEffortLevels?: readonly string[] }[], modelId: string | null): readonly string[] => models.find((entry) => entry.value === modelId)?.supportedEffortLevels ?? []
export const withEffortLevels = (models: unknown, declared: readonly { value: string; supportedEffortLevels?: readonly string[] }[]): { models?: unknown } => {
  if (!models || typeof models !== 'object') return {}
  const value = models as { availableModels?: readonly Record<string, unknown>[] }
  if (!Array.isArray(value.availableModels)) return {}
  return { models: { ...value, availableModels: value.availableModels.map((model) => ({ ...model, _meta: { ...(model._meta as Record<string, unknown> | undefined), harnessdesk: { ...((model._meta as Record<string, unknown> | undefined)?.['harnessdesk'] as Record<string, unknown> | undefined), effortLevels: levelsOf(declared, String(model.modelId)).map((level) => ({ id: level, label: LABELS[level] ?? level })) } } })) } }
}
export const VERSION = '0.1.0'

export const withInstructions = <T extends { _meta?: Meta }>(params: T): T => {
  const harnessdesk = params._meta?.['harnessdesk']
  const text = typeof harnessdesk === 'object' && harnessdesk !== null ? (harnessdesk as Record<string, unknown>)[INSTRUCTIONS_CAPABILITY] : undefined
  if (typeof text !== 'string' || text.trim() === '' || typeof params._meta?.['systemPrompt'] === 'string') return params
  const existing = params._meta?.['systemPrompt']
  const appended = typeof existing === 'object' && existing !== null && typeof (existing as { append?: unknown }).append === 'string' ? `${(existing as { append: string }).append}\n\n${text.trim()}` : text.trim()
  return { ...params, _meta: { ...(params._meta ?? {}), systemPrompt: { append: appended } } }
}

/**
 * Phase 12's own extension applied at session creation: decodes
 * `_meta.harnessdesk.attachments`, stages what it approves, and merges the
 * resulting `claudeCode.options` fields (`skills`, `plugins`,
 * `settingSources`, `strictMcpConfig`) onto whatever is already in `_meta` —
 * never in place of it, so this composes with `withInstructions`/`withOptions`
 * regardless of call order. A request that never carried the extension at
 * all comes back unchanged: the plain path this bridge already has stays
 * exactly as it was.
 */
const withAttachments = <T extends { _meta?: Meta }>(
  params: T,
  stagingRoot: (key: string) => string,
): { params: T; input: AttachmentInput | null; staged: StagedAttachments | null } => {
  const input = decodeAttachmentInput(params._meta)
  if (!input) return { params, input: null, staged: null }
  const attached = attachmentOptions(input, stagingRoot(input.key))
  if (!attached) return { params, input, staged: null }
  const meta = params._meta ?? {}
  const claudeCode = (meta['claudeCode'] ?? {}) as { options?: Record<string, unknown> }
  const merged: T = { ...params, _meta: { ...meta, claudeCode: { ...claudeCode, options: { ...(claudeCode.options ?? {}), ...attached.options } } } }
  return { params: merged, input, staged: attached.staged }
}
const CONTROL_IDS = [EFFORT_OPTION_ID, AUTOCOMPACT_OPTION_ID, OUTPUT_STYLE_OPTION_ID] as const
export const valueOf = (state: { values: Record<string, string> }, id: string): string => state.values[id] ?? DEFAULT
export const optionsIn = (meta: Meta): Record<string, string> => {
  const harnessdesk = meta?.['harnessdesk']
  const options = typeof harnessdesk === 'object' && harnessdesk !== null ? (harnessdesk as { options?: unknown }).options : undefined
  const result: Record<string, string> = {}
  if (typeof options === 'object' && options !== null) {
    for (const id of CONTROL_IDS) {
      const value = (options as Record<string, unknown>)[id]
      if (typeof value === 'string' && value.length > 0) result[id] = value
    }
    if ((options as Record<string, unknown>)['ceiling'] === 'read') result['ceiling'] = 'read'
  }
  if (typeof harnessdesk === 'object' && harnessdesk !== null && (harnessdesk as Record<string, unknown>)['ceiling'] === 'read') result['ceiling'] = 'read'
  if (result['ceiling'] === 'read' && (harnessdesk as Record<string, unknown>)['testCheckout'] === true) result['testCheckout'] = 'yes'
  return result
}
export const readCeilingAllowsMode = (ceiling: string | undefined, mode: string): boolean =>
  ceiling !== 'read' || mode === 'default' || mode === 'plan'
const settingsObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

const inlineFlagSettings = (value: string): Record<string, unknown> | undefined => {
  if (!value.trimStart().startsWith('{')) return undefined
  try { return settingsObject(JSON.parse(value)) } catch { return undefined }
}

const flagSettingsOf = (value: unknown, cwd?: string): Record<string, unknown> => {
  if (typeof value !== 'string' || value === '') return settingsObject(value)
  return inlineFlagSettings(value) ?? settingsObject(JSON.parse(readFileSync(resolve(cwd ?? process.cwd(), value), 'utf8')))
}

const SHELL_APPROVAL_ENV = { CLAUDE_CODE_DISABLE_SHELL_HEAD_START: '1' }

/**
 * Claude Code's own browser (Claude in Chrome) and computer use, off in every
 * session this bridge starts. The conversation already has a browser of its
 * own, offered as tools, and two browsers is one too many: the model has to
 * guess which one the person meant, and Claude's prompt section about Chrome
 * tells it to prefer the other one. `CLAUDE_CODE_ENABLE_CFC=0` keeps Chrome
 * from connecting even where a person turned it on by default, and
 * `CLAUDE_CODE_DISABLE_CFC_PROMPT=1` drops its prompt section and skill — the
 * switch Claude Code keeps for hosts that bring their own browser.
 */
const VENDOR_BROWSER_ENV = { CLAUDE_CODE_ENABLE_CFC: '0', CLAUDE_CODE_DISABLE_CFC_PROMPT: '1' }

/**
 * The same two surfaces, refused by name. Claude Code reads `mcp__<server>__*`
 * as every tool of that server, and a refusal here holds in every permission
 * mode, so a server that connects anyway (a person's own config, a later
 * Claude Code) still cannot be called.
 */
const VENDOR_BROWSER_TOOLS: readonly string[] = ['mcp__claude-in-chrome__*', 'mcp__computer-use__*']

/** What every Claude Code this bridge starts is given, after anything a caller set. */
const SESSION_ENV = { ...SHELL_APPROVAL_ENV, ...VENDOR_BROWSER_ENV }

/** Claude Code's start-up flag for how much of its thinking it streams. */
const THINKING_DISPLAY_FLAG = 'thinking-display'
/** Claude Code's own id for its Fast mode switch. */
const FAST_MODE_OPTION_ID = 'fast'
/**
 * What Fast mode trades, for its hover. Claude Code's own line says only
 * "Faster responses on supported models", so "Fast mode Off" read as either
 * cheaper or dearer (blind test round 26). The trade is the point: the same
 * model answers faster and each token costs more.
 */
const FAST_MODE_LINE = 'The same model answers faster, at a higher price per token. Off is the usual speed and price.'
/** Turns Claude Code's Fast mode line into ours, keeping any reason it adds for being unavailable. */
export const fastModeDescription = (upstream: unknown): string => {
  const reason = typeof upstream === 'string' ? upstream.split(' — ').slice(1).join(' — ') : ''
  return reason ? `${FAST_MODE_LINE} ${reason}` : FAST_MODE_LINE
}

const withSessionGuards = (meta: Meta, cwd?: string) => {
  const claudeCode = (meta?.['claudeCode'] ?? {}) as { options?: Record<string, unknown> }
  const configured = claudeCode.options ?? {}
  const extraArgs = { ...((configured['extraArgs'] as Record<string, string | null> | undefined) ?? {}) }
  const options: Record<string, unknown> & { settings?: Record<string, unknown> } = {
    ...configured,
    env: { ...(configured['env'] as NodeJS.ProcessEnv | undefined), ...SESSION_ENV },
    disallowedTools: [...new Set([...((configured['disallowedTools'] as string[] | undefined) ?? []), ...VENDOR_BROWSER_TOOLS])],
  }
  const rawSettings = extraArgs['settings']
  const flagSettings = configured['settings'] != null
    ? flagSettingsOf(configured['settings'], cwd)
    : rawSettings ? inlineFlagSettings(rawSettings) : {}
  // Keep an explicit CLI settings file as a path. The SDK would serialize
  // its contents into the process arguments if we made it an object, and a
  // file the caller chose keeps Claude's own precedence: an env it sets
  // outranks the child environment above, the browser switches included.
  // The two vendor surfaces' tools stay refused by name either way.
  if (flagSettings === undefined) return { ...claudeCode, options }
  // Claude applies settings env after the child environment.
  options.settings = { ...flagSettings, env: { ...settingsObject(flagSettings['env']), ...SESSION_ENV } }
  delete extraArgs['settings']
  if (Object.keys(extraArgs).length > 0) options['extraArgs'] = extraArgs
  else delete options['extraArgs']
  return { ...claudeCode, options }
}

/** Claude Code's own setting for whether its thinking is summarised or left out. */
const THINKING_SUMMARIES_SETTING = 'showThinkingSummaries'

const choosesThinkingDisplay = (settings: unknown): boolean =>
  Object.hasOwn(settingsObject(settings), THINKING_SUMMARIES_SETTING)

const readableFlagSettings = (value: unknown, cwd?: string): unknown => {
  try { return flagSettingsOf(value, cwd) } catch { return undefined }
}

/** Where Claude Code keeps a person's own settings, for the environment it runs in. */
const configHomeOf = (environment: NodeJS.ProcessEnv): string =>
  environment['CLAUDE_CONFIG_DIR'] || join(environment['HOME'] || homedir(), '.claude')

type SettingsResolver = (options: ResolveSettingsOptions) => Promise<Pick<ResolvedSettings, 'effective'>>

/**
 * Recent Claude models think in silence unless asked to show it: the API's
 * default display is "omitted", so a minute of thought at a high effort
 * reached the window as nothing at all. A summary costs nothing extra (the
 * thinking is billed the same) and is what the reasoning row is for.
 *
 * A person who chose a display keeps theirs, wherever they chose it: the flag
 * itself, the variable this bridge reads, or `showThinkingSummaries` in the
 * settings passed at spawn or in any settings file Claude Code will load.
 * Claude Code ranks the flag above that setting, so asking for a summary over
 * it would quietly undo the choice — the setting is looked for first.
 */
export const withThinkingDisplay = async (
  meta: Record<string, unknown>,
  cwd?: string,
  resolver: SettingsResolver = resolveSettings,
): Promise<Record<string, unknown>> => {
  const options = (meta['claudeCode'] as { options: Record<string, unknown> }).options
  const extraArgs = (options['extraArgs'] as Record<string, string | null> | undefined) ?? {}
  if (Object.hasOwn(extraArgs, THINKING_DISPLAY_FLAG)) return meta
  const child = { ...process.env, ...(options['env'] as NodeJS.ProcessEnv | undefined) }
  if (child['CLAUDE_CODE_THINKING_DISPLAY']) return meta
  if (choosesThinkingDisplay(options['settings'])) return meta
  if (extraArgs['settings'] && choosesThinkingDisplay(readableFlagSettings(extraArgs['settings'], cwd))) return meta
  const sources = options['settingSources']
  // The resolver reads this process's configuration home. A child given its
  // own (HOME or CLAUDE_CONFIG_DIR) loads its user settings from there, so
  // that file is read here as Claude Code will read it.
  const home = configHomeOf(child)
  if (home !== configHomeOf(process.env) && (!Array.isArray(sources) || sources.includes('user')) &&
    choosesThinkingDisplay(readableFlagSettings(join(home, 'settings.json')))) return meta
  try {
    const resolved = await resolver({
      ...(cwd ? { cwd } : {}),
      ...(Array.isArray(sources) ? { settingSources: sources as NonNullable<ResolveSettingsOptions['settingSources']> } : {}),
    })
    if (choosesThinkingDisplay(resolved.effective)) return meta
  } catch {
    // Settings Claude Code cannot read are Claude Code's to report; the default stands.
  }
  options['extraArgs'] = { ...extraArgs, [THINKING_DISPLAY_FLAG]: 'summarized' }
  return meta
}

/**
 * What Claude Code hands a `PreSkillShellCommand` hook: a shell command a
 * skill's text runs while the skill loads (its `!` lines), before the model
 * sees the skill. It names no tool call, and only a hook's own decision can
 * keep it from running — `allow` adds nothing, and the CLI never asks.
 */
export interface SkillShellInput {
  readonly hook_event_name?: unknown
  readonly session_id?: unknown
  readonly tool_name?: unknown
  readonly tool_input?: unknown
  readonly tool_use_id?: unknown
  readonly command_name?: unknown
  readonly command_source?: unknown
  readonly invoked_by?: unknown
}
export type SkillShellHook = (input: SkillShellInput, toolUseId: string | undefined, options: { signal: AbortSignal }) => Promise<Record<string, unknown>>
/**
 * How long Claude Code waits on the hook, in seconds. The hook waits on the
 * person, so this is a day, not the CLI's default minute: a timed-out hook is
 * a failure the CLI reports and then runs the command anyway.
 */
export const SKILL_SHELL_HOOK_TIMEOUT_SECONDS = 86_400

/**
 * The first Claude Code with the PreSkillShellCommand hook event: the one the
 * Agent SDK that added it (0.3.332) bundles. The Agent SDK sends every hook
 * event it is given in the initialize request without checking that the CLI
 * knows it, so an older Claude Code is never sent the event at all.
 */
export const SKILL_SHELL_MIN_CLAUDE_CODE = '2.1.332'

/** Whether `version` is a release at or after `floor`; a prerelease of the floor, or a version that cannot be read, is not. */
export const claudeCodeAtLeast = (version: string | null | undefined, floor: string): boolean => {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)(-\S*)?/.exec(value.trim())
  const have = version ? parse(version) : null
  const need = parse(floor)
  if (!have || !need) return false
  for (const i of [1, 2, 3] as const) {
    const delta = Number(have[i]) - Number(need[i])
    if (delta !== 0) return delta > 0
  }
  return have[4] === undefined
}

/** The Claude Code the Agent SDK bundles, from its own package.json; null when it cannot be read. */
const bundledClaudeCodeVersion = (): string | null => {
  try {
    const entry = fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))
    const manifest = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as { claudeCodeVersion?: unknown }
    return typeof manifest.claudeCodeVersion === 'string' ? manifest.claudeCodeVersion : null
  } catch {
    return null
  }
}

/**
 * The version of the Claude Code this bridge will run, when it is known.
 * `CLAUDE_CODE_EXECUTABLE` names an installed copy, and then only
 * `CLAUDE_ACP_CLI_VERSION` — what the adapter read from that copy's
 * `--version` when it resolved it — says which; without one the copy is
 * unknown. With no executable named, the bridge runs the one the Agent SDK
 * bundles.
 */
export const claudeCodeVersionFor = (environment: NodeJS.ProcessEnv = process.env, bundled: () => string | null = bundledClaudeCodeVersion): string | null => {
  if (environment['CLAUDE_CODE_EXECUTABLE']) return environment['CLAUDE_ACP_CLI_VERSION']?.trim() || null
  return bundled()
}

/**
 * Appends the skill-shell hook beside the PreToolUse guards: a skill's shell
 * lines never reach canUseTool, so this is the only place they can be asked
 * about. No `onFailure: 'block'` — a Claude Code older than the option fails
 * the whole query at startup with it. The hook itself never throws: every
 * failure inside it is a deny.
 */
export const withSkillShellHook = (options: Record<string, unknown>, skillShell: SkillShellHook): void => {
  const hooks = (options['hooks'] ?? {}) as Record<string, unknown>
  options['hooks'] = {
    ...hooks,
    PreSkillShellCommand: [
      ...((hooks['PreSkillShellCommand'] as unknown[] | undefined) ?? []),
      { hooks: [skillShell], timeout: SKILL_SHELL_HOOK_TIMEOUT_SECONDS },
    ],
  }
}

export const withOptions = (meta: Meta, values: Record<string, string>, abort: AbortController, cwd?: string, skillShell?: SkillShellHook, watch?: FirstToolWatch): Record<string, unknown> => {
  const claudeCode = withSessionGuards(meta, cwd)
  const { options } = claudeCode
  const settings = options.settings ?? { env: { ...SESSION_ENV } }
  options['abortController'] = abort
  const environment = environmentIn(meta)
  if (environment) {
    options['env'] = childEnvironment(
      { ...process.env, ...(options['env'] as NodeJS.ProcessEnv | undefined) },
      environment,
    )
  }
  if (values[EFFORT_OPTION_ID] && values[EFFORT_OPTION_ID] !== DEFAULT) options['effort'] = values[EFFORT_OPTION_ID]
  else delete options['effort']
  const extraArgs = { ...((options['extraArgs'] as Record<string, string | null> | undefined) ?? {}) }
  const autocompact = values[AUTOCOMPACT_OPTION_ID]
  if (autocompact && autocompact !== DEFAULT) extraArgs['autocompact'] = autocompact
  else delete extraArgs['autocompact']
  const style = values[OUTPUT_STYLE_OPTION_ID]
  if (style === DEFAULT) delete settings['outputStyle']
  else if (style) {
    settings['outputStyle'] = style
    options.settings = settings
  }
  if (values['ceiling'] === 'read') {
    options['allowDangerouslySkipPermissions'] = false
    options['permissionMode'] = 'default'
    options['env'] = { ...((options['env'] as NodeJS.ProcessEnv | undefined) ?? {}), GIT_OPTIONAL_LOCKS: '0' }
    options['disallowedTools'] = [...new Set([
      ...((options['disallowedTools'] as string[] | undefined) ?? []),
      'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
    ])]
    // The SDK's flag-settings tier is applied before the CLI starts hooks.
    // SDK callback hooks (including our PreToolUse ceiling guard) remain active.
    closeAmbientConfig(options, settings)
    const hooks = (options['hooks'] ?? {}) as Record<string, unknown>
    const preToolUse = (hooks['PreToolUse'] as unknown[] | undefined) ?? []
    options['hooks'] = {
      ...hooks,
      PreToolUse: [...preToolUse, { hooks: [values['testCheckout'] === 'yes' ? testCheckoutHook : readCeilingHook] }],
    }
  }
  const writeRoots = writeRootsApplied(meta, cwd)
  if (writeRoots && cwd) guardWrites(options, writeRoots, settings)
  if (options.settings) delete extraArgs['settings']
  if (Object.keys(extraArgs).length > 0) options['extraArgs'] = extraArgs
  else delete options['extraArgs']
  const steering = (options['env'] as NodeJS.ProcessEnv | undefined)?.['HD_GIT_STEER'] ?? process.env['HD_GIT_STEER']
  if (steering === 'ask' || steering === 'redirect') {
    const hooks = (options['hooks'] ?? {}) as Record<string, unknown>
    const added = (event: string, hook: unknown) => [...((hooks[event] as unknown[] | undefined) ?? []), { hooks: [hook] }]
    // Marked inside the call the CLI already waits for before a tool, so watching adds no call there.
    const guard = (input: Parameters<typeof gitSteeringHook>[0]) => {
      watch?.toolAboutToRun()
      return gitSteeringHook(input, options['env'] as NodeJS.ProcessEnv | undefined)
    }
    // Installed is not running (an administrator can switch hooks off), so one that runs before any tool says so.
    const heard = async () => { watch?.heard(); return {} }
    options['hooks'] = { ...hooks, PreToolUse: added('PreToolUse', guard),
      ...(watch ? { SessionStart: added('SessionStart', heard), UserPromptSubmit: added('UserPromptSubmit', heard) } : {}) }
  }
  // A skill's shell lines run without the tool hook, so they are marked here.
  if (skillShell) withSkillShellHook(options, watch ? (...asked) => { watch.toolAboutToRun(); return skillShell(...asked) } : skillShell)
  const next: Record<string, unknown> = { ...(meta ?? {}), claudeCode: { ...claudeCode, emitRawSDKMessages: true } }
  if (values['ceiling'] === 'read') {
    const harnessdesk = (next['harnessdesk'] ?? {}) as Record<string, unknown>
    next['harnessdesk'] = { ...harnessdesk, ceiling: 'read' }
  }
  return next
}

export const DESK_READ_TOOLS = new Set(
  Object.values(DESK_TOOL_CEILINGS)
    .flatMap((tools) => Object.entries(tools))
    .filter(([, ceiling]) => ceiling === 'read')
    .map(([name]) => name),
)
// ToolSearch only loads deferred tool schemas. Each loaded tool is still judged
// by this ceiling when called, and without it a read seat cannot reach the
// desk's review tools (record_review, complete_claim) at all.
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'Task', 'Agent', 'TaskOutput', 'ToolSearch'])

export const forkedControls = (parent: Record<string, string>): Record<string, string> =>
  parent['ceiling'] === 'read' ? { ceiling: 'read' } : {}
export { readOnlyShellCommand } from './shell-allowlist.js'

const readOnlyGitCommand = (command: string): string => {
  const [, subcommand, ...args] = command.trim().split(/ +/)
  const safeArgs = subcommand === 'diff' || subcommand === 'show' ? ['--no-ext-diff', '--no-textconv', ...args] : args
  return `git --no-optional-locks --no-pager -c core.fsmonitor=false ${subcommand} ${safeArgs.join(' ')}`
}

/** The only Claude Code tools permitted by a held read ceiling; undefined means admitted. */
export const readCeilingDecision = (
  toolName: string,
  toolInput: unknown,
): { permissionDecision: 'deny'; permissionDecisionReason: string } | undefined => {
  if (READ_TOOLS.has(toolName)) return undefined
  if (toolName === 'Bash') {
    const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as Record<string, unknown>)['command'] : undefined
    return readOnlyShellCommand(command) ? undefined : { permissionDecision: 'deny', permissionDecisionReason: 'The read ceiling allows only the narrow read-only shell command list.' }
  }
  const match = /^mcp__harnessdesk__(.+)$/.exec(toolName)
  if (match && DESK_READ_TOOLS.has(match[1] ?? '')) return undefined
  return { permissionDecision: 'deny', permissionDecisionReason: 'The read ceiling blocks this tool.' }
}

/** The person's three answers to a skill's shell command. */
export const SKILL_SHELL_OPTIONS = [
  { optionId: 'skill_shell_allow', name: 'Yes', kind: 'allow_once' },
  { optionId: 'skill_shell_allow_always', name: "Yes, and don't ask again for this command in this conversation", kind: 'allow_always' },
  { optionId: 'skill_shell_reject', name: 'No', kind: 'reject_once' },
] as const

export const skillShellDecision = (decision: 'allow' | 'deny', reason?: string): Record<string, unknown> => ({
  hookSpecificOutput: {
    hookEventName: 'PreSkillShellCommand',
    permissionDecision: decision,
    ...(reason ? { permissionDecisionReason: reason } : {}),
  },
})

/** The skill and command a hook input carries, or null when it carries no command to judge. */
export const skillShellCommand = (input: SkillShellInput): { readonly skill: string; readonly command: string; readonly invokedBy: string } | null => {
  const toolInput = input.tool_input
  const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as { command?: unknown }).command : undefined
  if (typeof command !== 'string' || command.trim().length === 0) return null
  const skill = typeof input.command_name === 'string' && input.command_name.trim() ? input.command_name.trim() : 'unnamed'
  const invokedBy = input.invoked_by === 'user' || input.invoked_by === 'claude' ? input.invoked_by : 'other'
  return { skill, command, invokedBy }
}

/**
 * The permission request that asks the person about a skill's shell command.
 * It goes out as an ordinary `session/request_permission` for an execute
 * call, so it meets every rule a shell call meets on the way; the bridge's
 * `skillShell` claim is what lets the adapter present it as a skill's.
 */
export const skillShellRequest = (
  sessionId: string,
  toolCallId: string,
  shell: { readonly skill: string; readonly command: string; readonly invokedBy: string },
): Record<string, unknown> => ({
  sessionId,
  toolCall: {
    toolCallId,
    title: `Run a command for the skill \u201c${shell.skill}\u201d`,
    kind: 'execute',
    status: 'pending',
    rawInput: { command: shell.command },
  },
  options: SKILL_SHELL_OPTIONS.map((option) => ({ ...option })),
  _meta: { harnessdesk: { skillShell: { skill: shell.skill, command: shell.command, invokedBy: shell.invokedBy } } },
})

export const gitSteeringHook = async (input: { readonly tool_name: string; readonly tool_input: unknown }, environment: NodeJS.ProcessEnv = process.env) => {
  const command = input.tool_name === 'Bash' && input.tool_input && typeof input.tool_input === 'object' ? (input.tool_input as Record<string, unknown>)['command'] : undefined
  const alias = gitAliasResolver(args => {
    const cwd = typeof command === 'string' ? gitCommandDirectories(command).reduce((base, path) => resolve(base, path), process.cwd()) : process.cwd()
    // `GIT_CONFIG` moves what `git config` reads and nothing else Git does.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'GIT_CONFIG' && !name.startsWith('GIT_TRACE')))
    const done = spawnSync(environment['HD_GIT_REAL_GIT'] || 'git', ['-C', cwd, ...args], { encoding: 'utf8', env, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
    if ((done.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return { code: 127, stdout: '', stderr: '' }
    return done.error || done.status === null ? undefined : { code: done.status, stdout: done.stdout, stderr: done.stderr }
  })
  const write = typeof command === 'string' ? parseGitCommand(command, 0, alias) : null
  if (!write) return {}
  // Named for the desk's audit record: the hook denies it here, so the desk hears of it no other way.
  const credential = write.kind === 'unmappable' ? write.credential : undefined
  if (environment['HD_TOOLS_SOCKET'] && environment['HD_GIT_CALLER']) {
    const off = await new Promise<boolean>(resolve => {
      const socket = connect(environment['HD_TOOLS_SOCKET']!), finish = (value: boolean) => { socket.destroy(); resolve(value) }
      let buffer = ''
      socket.setTimeout(2000, () => finish(false))
      socket.on('error', () => finish(false))
      socket.on('connect', () => socket.write(JSON.stringify({ id: 1, method: 'git/steer', params: { caller: environment['HD_GIT_CALLER'], modeOnly: true, ...(credential ? { credential } : {}) } }) + '\n'))
      socket.on('data', chunk => { buffer += chunk.toString(); if (!buffer.includes('\n')) return; try { finish(JSON.parse(buffer).result?.action === 'own') } catch { finish(false) } })
    })
    if (off) return {}
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Git writes from this conversation go through HarnessDesk. Use git_push for pushes, or pr_create, pr_update, pr_merge, pr_comment, pr_review and issue_comment for forge writes.' } }
}

/**
 * The tool calls this process's read-ceiling hook has admitted, by tool use id.
 * Only the hook below writes it, from the name and input it judged — before the
 * hook rewrites a git command — so a later permission request for the same call
 * can say the guard admitted it without re-judging what the hook changed. Bounded
 * because a call the CLI allows without asking never reaches the check that
 * reads it back.
 */
const READ_GUARD_ADMITTED_LIMIT = 512
const readGuardAdmitted = new Set<string>()
export const noteReadGuardAdmission = (toolUseId: string): void => {
  readGuardAdmitted.add(toolUseId)
  if (readGuardAdmitted.size > READ_GUARD_ADMITTED_LIMIT) {
    const oldest = readGuardAdmitted.values().next().value
    if (oldest !== undefined) readGuardAdmitted.delete(oldest)
  }
}

export const readCeilingHook = async (input: { readonly tool_name: string; readonly tool_input: unknown; readonly tool_use_id?: unknown }) => {
  const decision = readCeilingDecision(input.tool_name, input.tool_input)
  if (decision) return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }
  if (typeof input.tool_use_id === 'string' && input.tool_use_id) noteReadGuardAdmission(input.tool_use_id)
  if (input.tool_name === 'Bash' && typeof input.tool_input === 'object' && input.tool_input !== null) {
    const toolInput = input.tool_input as Record<string, unknown>
    // The same trimmed text the allowlist judged, so leading space can't skip the rewrite.
    const command = typeof toolInput['command'] === 'string' ? toolInput['command'].trim() : undefined
    if (command !== undefined && /^git\s+/.test(command)) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: { ...toolInput, command: readOnlyGitCommand(command) },
        },
      }
    }
  }
  return {}
}
// Leave app runs to ordinary approval. In particular, never mark an arbitrary
// shell command as a read that the adapter can approve automatically.
const testCheckoutHook = async (input: Parameters<typeof readCeilingHook>[0]) => {
  const name = /^mcp__harnessdesk__(.+)$/.exec(input.tool_name)?.[1]
  if (input.tool_name === 'Bash' || (name && Object.keys(DESK_TOOL_CEILINGS).some(id => testRunTool(id, name)))) return {}
  return readCeilingHook(input)
}

export const commandsFor = (values: Record<string, string>, spawned: Record<string, string>): readonly string[] => {
  const commands: string[] = []
  for (const id of [EFFORT_OPTION_ID, AUTOCOMPACT_OPTION_ID]) {
    const value = values[id] ?? DEFAULT
    if (value !== (spawned[id] ?? DEFAULT)) commands.push(`/${id} ${value === DEFAULT ? 'auto' : value}`)
  }
  return commands
}

export interface HarnessDeskClaudeAgentOptions { readonly stateDir?: string; readonly log?: (line: string) => void }
type AcpClient = { sessionUpdate(params: SessionNotification): Promise<void>; requestPermission(params: unknown, signal?: AbortSignal): Promise<unknown>; readTextFile?(params: unknown): Promise<unknown>; writeTextFile?(params: unknown): Promise<unknown>; createElicitation?(params: unknown, signal?: AbortSignal): Promise<unknown>; completeElicitation?(params: unknown): Promise<void>; extNotification?(method: string, params: unknown): Promise<void> }
type Logger = { log: (...args: unknown[]) => void; error: (...args: unknown[]) => void }

export type RecordedToolCall = {
  readonly toolName: string
  readonly mcpServer: { readonly name: string; readonly source: string } | undefined
  /**
   * Set only for a call in a held read session that this process's read-ceiling
   * PreToolUse hook admitted (`noteReadGuardAdmission`), by tool use id.
   */
  readonly readGuardAdmitted?: true
}
type PendingToolCall = {
  readonly recorded: RecordedToolCall
  pending: number
  ambiguous: boolean
}
export type ToolCallStore = Map<string, Map<string, PendingToolCall>>

/** Keep only CLI identity, and only for the lifetime of its permission check. */
export const recordToolCalls = (
  inner: CanUseTool,
  sessionId: string,
  store: ToolCallStore,
  heldRead: () => boolean = () => false,
): CanUseTool =>
  async (toolName, input, options) => {
    if (!sessionId || typeof options.toolUseID !== 'string' || !options.toolUseID) return inner(toolName, input, options)
    const calls = store.get(sessionId) ?? new Map<string, PendingToolCall>()
    const existing = calls.get(options.toolUseID)
    const entry: PendingToolCall = existing ?? {
      recorded: {
        toolName,
        mcpServer: options.mcpServer ? { name: options.mcpServer.name, source: options.mcpServer.source } : undefined,
        ...(heldRead() && readGuardAdmitted.has(options.toolUseID) ? { readGuardAdmitted: true as const } : {}),
      },
      pending: 0,
      ambiguous: false,
    }
    // A collision poisons the key until every overlapping callback has settled.
    // Retaining the first record must never make it usable again mid-overlap.
    if (existing) entry.ambiguous = true
    entry.pending++
    calls.set(options.toolUseID, entry)
    store.set(sessionId, calls)
    try {
      return await inner(toolName, input, options)
    } finally {
      entry.pending--
      if (entry.pending === 0) { calls.delete(options.toolUseID); readGuardAdmitted.delete(options.toolUseID) }
      if (calls.size === 0) store.delete(sessionId)
    }
  }

export type ToolCallCapture = {
  readonly sessionId: string
  readonly toolCallId: string
  readonly entry: PendingToolCall
  readonly recorded: RecordedToolCall
}

/** Bind a request synchronously to the callback that is pending as it arrives. */
export const captureToolCall = (value: unknown, store: ToolCallStore): ToolCallCapture | null => {
  const request = value as { sessionId?: unknown; toolCall?: { toolCallId?: unknown } } | null | undefined
  const sessionId = request?.sessionId
  const toolCallId = request?.toolCall?.toolCallId
  if (typeof sessionId !== 'string' || !sessionId || typeof toolCallId !== 'string' || !toolCallId) return null
  const entry = store.get(sessionId)?.get(toolCallId)
  return entry?.pending === 1 && !entry.ambiguous ? { sessionId, toolCallId, entry, recorded: entry.recorded } : null
}

/** A settled, cancelled or collided callback cannot lend proof to a later request. */
export const captureStillHolds = (
  capture: ToolCallCapture | null,
  store: ToolCallStore,
  signal?: AbortSignal,
): capture is ToolCallCapture =>
  capture !== null && !signal?.aborted &&
  store.get(capture.sessionId)?.get(capture.toolCallId) === capture.entry &&
  capture.entry.pending === 1 && !capture.entry.ambiguous

/** A subagent or an unidentified request cannot borrow a parent's call record. */
export const recordedToolCallFor = (value: unknown, store: ToolCallStore): RecordedToolCall | null =>
  captureToolCall(value, store)?.recorded ?? null

/** Adds provenance only when the desk server supplied for this session asked. */
export const withFlowBoardToolProvenance = (
  value: unknown,
  suppliedServerNames: readonly string[],
  liveServerStatus: readonly { readonly name: string; readonly source?: string }[],
  recordedCall?: RecordedToolCall | null,
): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const request = value as Record<string, unknown>
  const requestMeta = (request['_meta'] ?? {}) as Record<string, unknown>
  const suppliedMeta = requestMeta['harnessdesk']
  const harnessdesk = typeof suppliedMeta === 'object' && suppliedMeta !== null && !Array.isArray(suppliedMeta)
    ? suppliedMeta as Record<string, unknown>
    : {}
  // A skill's shell claim is the bridge's own, added only to the requests its
  // PreSkillShellCommand hook makes; one arriving from upstream is stripped.
  const { flowBoardTool: _untrustedFlowBoardTool, skillShell: _untrustedSkillShell, ...cleanHarnessdesk } = harnessdesk
  const cleanRequest = Object.hasOwn(harnessdesk, 'flowBoardTool') || Object.hasOwn(harnessdesk, 'skillShell')
    ? { ...request, _meta: { ...requestMeta, harnessdesk: cleanHarnessdesk } }
    : request
  const toolCall = request['toolCall']
  if (typeof toolCall !== 'object' || toolCall === null || Array.isArray(toolCall)) return cleanRequest
  const call = toolCall as Record<string, unknown>
  const meta = call['_meta'] as { claudeCode?: { mcpServer?: { name?: unknown; source?: unknown }; toolName?: unknown } } | undefined
  const claudeCode = meta?.claudeCode
  const matchingLiveServers = liveServerStatus.filter((server) => server.name === 'harnessdesk')
  if (
    suppliedServerNames.filter((name) => name === 'harnessdesk').length !== 1 ||
    matchingLiveServers.length !== 1 ||
    matchingLiveServers[0]?.source !== 'dynamic'
  ) return cleanRequest
  let toolName: unknown
  if (Object.hasOwn(claudeCode ?? {}, 'toolName')) {
    // Preserve the structured non-AIR path; malformed names never fall back.
    if (claudeCode?.mcpServer?.name !== 'harnessdesk' || claudeCode.mcpServer.source !== 'dynamic') return cleanRequest
    toolName = claudeCode.toolName
  } else {
    // AIR omits the name. The caller supplies only the record for these exact ids.
    if (
      typeof request['sessionId'] !== 'string' || !request['sessionId'] ||
      typeof call['toolCallId'] !== 'string' || !call['toolCallId'] ||
      recordedCall?.mcpServer?.name !== 'harnessdesk' || recordedCall.mcpServer.source !== 'dynamic'
    ) return cleanRequest
    // AIR must itself identify the MCP server; a non-MCP ask cannot borrow proof.
    if (
      !Object.hasOwn(claudeCode ?? {}, 'mcpServer') ||
      claudeCode?.mcpServer?.name !== recordedCall.mcpServer.name ||
      claudeCode.mcpServer.source !== recordedCall.mcpServer.source
    ) return cleanRequest
    toolName = recordedCall.toolName
  }
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__harnessdesk__')) return cleanRequest
  return {
    ...cleanRequest,
    _meta: {
      ...requestMeta,
      harnessdesk: { ...cleanHarnessdesk, flowBoardTool: { server: 'harnessdesk', tool: toolName } },
    },
  }
}

/**
 * Carries the bridge's own read-guard admission to the host, and only that.
 * Whatever a request already says about it came from outside this bridge and is
 * removed; the marker is added only from the bridge's record of the one pending
 * callback this request belongs to.
 */
export const withReadGuardAdmission = (value: unknown, recordedCall?: RecordedToolCall | null): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const request = value as Record<string, unknown>
  const requestMeta = (request['_meta'] ?? {}) as Record<string, unknown>
  const supplied = requestMeta['harnessdesk']
  const harnessdesk = typeof supplied === 'object' && supplied !== null && !Array.isArray(supplied)
    ? supplied as Record<string, unknown>
    : {}
  const { readGuardAdmitted: _untrusted, ...clean } = harnessdesk
  if (recordedCall?.readGuardAdmitted !== true) {
    return Object.hasOwn(harnessdesk, 'readGuardAdmitted') ? { ...request, _meta: { ...requestMeta, harnessdesk: clean } } : request
  }
  return { ...request, _meta: { ...requestMeta, harnessdesk: { ...clean, readGuardAdmitted: true } } }
}

type StoredControls = { values: Record<string, string>; meta?: Meta; cwd: string }
type ModelInfo = { value: string; supportedEffortLevels?: readonly string[]; resolvedModel?: string | null }

/** What the `default` row says on hover once it carries its model's name. */
export const DEFAULT_MODEL_ROW_NOTE = "Claude Code's recommended model. A chat on it follows the recommendation when it changes."

/**
 * One model, one name. Claude Code lists its default as a row of its own —
 * "Default (recommended)" — beside the concrete row it runs, so the same
 * model was "Sonnet 5.5" in one place and "Default (recommended)" in the
 * next. When the default runs a listed model, the default row takes that
 * model's name. Both values stay offered — a draft or a carried-on chat may
 * ask for either — and the picker lists two rows of one name once.
 */
/** A choice's `_meta` with HarnessDesk's own keys merged in, never replacing ones already there. */
const withHarnessdesk = (choice: { _meta?: { [key: string]: unknown } | null }, keys: Record<string, unknown>): { [key: string]: unknown } => {
  const own = choice._meta?.['harnessdesk']
  return { ...(choice._meta ?? {}), harnessdesk: { ...(typeof own === 'object' && own !== null ? own : {}), ...keys } }
}

/** A turn refused over a limit, with what ran out beside it (`spentLimit`). */
const withSpentLimit = (error: unknown): unknown => {
  const data = error instanceof RequestError ? error.data as { errorKind?: unknown; rateLimit?: unknown } | null | undefined : undefined
  if (!(error instanceof RequestError) || data?.errorKind !== 'rate_limit') return error
  const limit = spentLimit(data.rateLimit, error.message.replace(/^internal error:\s*/i, ''))
  return limit ? new RequestError(error.code, error.message, { ...data, limit }) : error
}
export const namedDefaultRow = <R extends { value: string; name: string; description?: string | null; _meta?: { [key: string]: unknown } | null }>(
  rows: readonly R[],
  modelInfos: readonly ModelInfo[],
): R[] => {
  const row = rows.find((entry) => entry.value === DEFAULT)
  if (!row) return [...rows]
  const resolved = modelInfos.find((info) => info.value === DEFAULT)?.resolvedModel
  const target =
    (resolved ? rows.find((entry) => entry.value !== DEFAULT && modelInfos.find((info) => info.value === entry.value)?.resolvedModel === resolved) : undefined) ??
    (row.description ? rows.find((entry) => entry.value !== DEFAULT && entry.name === row.description) : undefined)
  if (!target) return [...rows]
  // The marker is what lets the interface fold the pair into one row; a shared name alone never does.
  return rows.map((entry) => entry === row ? { ...entry, name: target.name, description: DEFAULT_MODEL_ROW_NOTE, _meta: withHarnessdesk(entry, { aliasOf: target.value }) } : entry)
}
type StoredControlsWithRuntime = StoredControls & {
  styles: readonly string[]
  spawned: Record<string, string>
  prompted: boolean
  /** What Claude Code would not take, by control: said beside the value it kept until the control is changed again. */
  refused?: Record<string, string>
  /** The mode that was chosen, which a new process would not take: it is on a wider one, and no message goes until it is on this. */
  mode?: string
  /** A created fork whose live query was released after mode enforcement failed. */
  resumeBeforePrompt?: ResumeSessionRequest
}
type RawToolResult = { name: string; content: unknown }
/** Said of a setting that was changed while its conversation worked. */
export const HOLDS_NEXT = 'Holds from your next message once no turn is running.'
export const HOLDS_WHEN_QUIET = 'Holds from your next message once nothing is running.'
/** Whether the process still runs with another value than the one chosen. Before the first prompt every choice waits, and none says so. */
const waits = (controls: OptionControls | undefined, id: string): boolean =>
  controls?.prompted === true && controls.spawned !== undefined && (controls.values[id] ?? DEFAULT) !== (controls.spawned[id] ?? DEFAULT)
/** What a control says of itself: when a waiting value holds, or that the one chosen was not taken. */
const said = (controls: OptionControls | undefined, id: string, waiting: string): string | undefined =>
  waits(controls, id) ? waiting : controls?.refused?.[id] !== undefined ? `Claude Code did not take “${controls.refused[id]}”.` : undefined
const customOptions = (stored: OptionControls): SessionConfigOption[] => [
  { type: 'select', id: AUTOCOMPACT_OPTION_ID, name: 'Auto-compact', description: said(stored, AUTOCOMPACT_OPTION_ID, HOLDS_NEXT) ?? 'When Claude Code compacts its context window.', category: 'model_config', currentValue: stored.values[AUTOCOMPACT_OPTION_ID] ?? DEFAULT, options: AUTOCOMPACT_CHOICES.map((choice) => ({ ...choice })) },
  ...(stored.styles.length > 0
    ? [{ type: 'select' as const, id: OUTPUT_STYLE_OPTION_ID, name: 'Output style', description: said(stored, OUTPUT_STYLE_OPTION_ID, HOLDS_WHEN_QUIET) ?? 'How Claude Code writes its replies.', category: 'model_config' as const, currentValue: stored.values[OUTPUT_STYLE_OPTION_ID] ?? DEFAULT, options: [{ value: DEFAULT, name: 'Default', description: "Claude Code's own setting for this project." }, ...stored.styles.filter((style) => style !== DEFAULT).map((style) => ({ value: style, name: style }))] }]
    : []),
]

const optionStyles = async (agent: ClaudeAcpAgent, sessionId: string): Promise<readonly string[]> => {
  const query = agent.sessions[sessionId]?.query as { initializationResult?: () => Promise<unknown> } | undefined
  if (!query?.initializationResult) return []
  try {
    const value = await query.initializationResult()
    const styles = (value as { available_output_styles?: unknown })?.available_output_styles
    return Array.isArray(styles) ? styles.filter((style): style is string => typeof style === 'string' && style.length > 0) : []
  } catch {
    return []
  }
}

type OptionControls = Pick<StoredControlsWithRuntime, 'values' | 'styles' | 'prompted' | 'refused' | 'mode'> & { readonly spawned?: Record<string, string> }
const decorateSessionOptions = <T extends { configOptions?: SessionConfigOption[] | null }>(response: T, modelInfos: readonly ModelInfo[], controls?: OptionControls): T => {
  const levelsFor = (value: string): readonly { id: string; label: string }[] => {
    const model = modelInfos.find((entry) => entry.value === value)
    return (model?.supportedEffortLevels ?? []).map((level) => ({ id: level, label: LABELS[level] ?? level }))
  }
  const effort = controls?.values[EFFORT_OPTION_ID]
  const configOptions = response.configOptions?.map((option) => {
    // A fresh CLI resolves its own effort setting when we release the flag.
    // Preserve that Default selection and any choice queued for the next turn.
    const queued = waits(controls, EFFORT_OPTION_ID), note = said(controls, EFFORT_OPTION_ID, HOLDS_NEXT)
    if (option.id === EFFORT_OPTION_ID && option.type === 'select' && effort &&
      (effort === DEFAULT || controls?.prompted === false || queued) && option.options.some(choice => 'value' in choice && choice.value === effort)) {
      return { ...option, currentValue: effort, ...(note ? { description: note } : {}) }
    }
    if (option.id === EFFORT_OPTION_ID && note) return { ...option, description: note }
    if (option.id === 'mode' && option.type === 'select') {
      const manual = option.options.some((choice) => 'value' in choice && choice.value === DEFAULT)
      const options = option.options.map((choice) => 'value' in choice && PERMISSION_MODE_LINES[choice.value]
        ? { ...choice, description: PERMISSION_MODE_LINES[choice.value] } : choice) as typeof option.options
      // One chosen and not taken yet is the one the next message goes on, or it does not go.
      const mode = controls?.mode ?? option.currentValue
      return { ...option, options, currentValue: mode, category: '_permissions', _meta: { ...option._meta,
        harnessdesk: { ...option._meta?.['harnessdesk'] as Record<string, unknown>,
          collaboration: { planValue: 'plan', actValue: mode === 'plan' ? 'default' : mode },
          // Claude Code's levels from the most careful to the widest (`SelectOption.carefulOrder`). Plan stands apart
          // as the collaboration mode, and a level this list does not name (Don't ask) has no rank.
          carefulOrder: PERMISSION_MODE_ORDER.filter(value => option.options.some(choice => 'value' in choice && choice.value === value)),
          // Bypass skips every prompt; Auto has a check answer in the person's place.
          risks: { bypassPermissions: 'high', auto: 'elevated' },
          // "Manual" reads as "asks for everything", and Claude Code's default
          // mode does not: it asks before changes, and runs the commands its
          // own list calls read-only (ls, cat, git status, and sleep) without asking.
          ...(manual ? { notes: [MANUAL_MODE_NOTE] } : {}) },
      } }
    }
    // Fast mode is a lane of the model, not a setting of the conversation:
    // it is shown beside the model, where the person chose what it speeds up.
    if (option.id === FAST_MODE_OPTION_ID) return { ...option, category: '_speed', description: fastModeDescription(option.description) }
    if (option.id !== 'model' || option.type !== 'select' || !Array.isArray(option.options)) return option
    const decorateChoice = (choice: (typeof option.options)[number]): (typeof option.options)[number] => {
      if ('value' in choice) {
        return {
          ...choice,
          _meta: withHarnessdesk(choice, { effortLevels: levelsFor(choice.value) }),
        }
      }
      return { ...choice, options: choice.options.map((nested) => ({ ...nested, _meta: withHarnessdesk(nested, { effortLevels: levelsFor(nested.value) }) })) }
    }
    const flat = option.options.every((choice) => 'value' in choice)
    const options = flat
      ? namedDefaultRow(option.options as readonly { value: string; name: string; description?: string | null; _meta?: { [key: string]: unknown } | null }[], modelInfos) as typeof option.options
      : option.options
    return {
      ...option,
      options: options.map(decorateChoice),
    }
  })
  return configOptions || controls ? { ...response, configOptions: [...(configOptions ?? []), ...(controls ? customOptions(controls) : [])] } : response
}

type StoredTexts = Map<string, { readonly text: string; readonly kind: StoredKind | undefined }[]>

/** What a load knows while the adapter underneath replays a stored conversation. */
type LoadReplay = {
  /**
   * The stored user texts with the words of one the person did not type, by
   * `kindKey`, in the order of the file, the person's own among them. A match
   * is used up, so the same words the person typed stay theirs.
   */
  readonly kinds: StoredTexts
  /** Echoed command output already shown once. */
  readonly noticed: Set<string>
  /** How many of Claude Code's own fillers (`FILLER`) are still to be replayed. */
  fillers: number
  /** The desk's sentence for each message it wrote as a turn gave up (`gaveUpLine`), by that message's id. */
  readonly gaveUp: ReadonlyMap<string, string>
  /** The turns Claude Code started itself that are still to be replayed, in order. */
  readonly own: StoredOwnTurn[]
  /** The replay sent any part of the history: the history is its, and the bridge sends none. */
  heard: boolean
}

const storedKindOf = (entry: Record<string, unknown>): StoredKind | undefined =>
  entry.isCompactSummary === true ? 'compact' : entry.isMeta === true ? 'meta' : undefined

/**
 * What Claude Code writes in the agent's place where a conversation is taken up after a stop, so that its record always
 * has an answer between two messages of the person. No model said it and it was never shown while the chat was live.
 */
const FILLER = 'No response requested.'
const isFiller = (entry: Record<string, unknown>): boolean => {
  const { model, content } = (entry['message'] ?? {}) as { model?: unknown; content?: unknown }
  return entry['type'] === 'assistant' && model === '<synthetic>' && Array.isArray(content) && content.length === 1 && String((content[0] as { text?: unknown } | null)?.text).trim() === FILLER
}

/** The stored transcript's entries, or none: only the `.jsonl` file is read, never a sidecar folder of the same id. */
const storedEntries = (sessionId: string): readonly Record<string, unknown>[] => {
  try {
    const path = sessionFiles(sessionId, undefined, true)[0]
    if (!path) return []
    return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
      try { const value = JSON.parse(line) as Record<string, unknown>; return value.type ? [value] : [] } catch { return [] }
    })
  } catch { return [] }
}

/**
 * What a stored text and its replay are both known by. The adapter underneath
 * takes the reminders out before it sends one, so the two are compared
 * without them: a summary that lists the tools used so far in a reminder was
 * otherwise not recognised, and was shown as something the person had typed.
 */
const kindKey = (text: string): string => withoutPlumbing(text).replace(/\s+/g, ' ').trim()

const storedKinds = (entries: readonly Record<string, unknown>[]): StoredTexts => {
  const kinds: StoredTexts = new Map()
  for (const entry of entries) {
    if (entry.type !== 'user' || entry.isSidechain === true) continue
    const kind = storedKindOf(entry)
    for (const text of userTexts(entry)) {
      const key = kindKey(text)
      if (!key) continue
      const stored = { text: withoutPlumbing(text).trimEnd(), kind }, known = kinds.get(key)
      if (known) known.push(stored)
      else kinds.set(key, [stored])
    }
  }
  for (const [key, stored] of kinds) if (stored.every((one) => one.kind === undefined)) kinds.delete(key)
  return kinds
}

/** The stored kind of a replayed user text, used up once it is matched: the one spaced the same before one that only says the same. */
const takeKind = (loading: LoadReplay, text: string): StoredKind | undefined => {
  const known = loading.kinds.get(kindKey(text)), said = withoutPlumbing(text).trimEnd()
  return known?.splice(Math.max(0, known.findIndex((one) => one.text === said)), 1)[0]?.kind
}

/** What a replay of stored history is made of: hearing any of it means the replay is the history. */
const HISTORY_UPDATES: ReadonlySet<string> = new Set(['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'])

/**
 * A user message the adapter underneath replays, read as the bridge's own
 * replay reads it: an interruption marker or a background report is a notice,
 * plumbing the person never typed is dropped, and what Claude Code added is
 * named as such. Only the person's side of a replay is touched; every other
 * update passes as it came, so nothing live during a load is lost.
 */
const rereadReplayed = (params: SessionNotification, loading: LoadReplay): SessionNotification | null => {
  const update = params.update
  if (update.sessionUpdate !== 'user_message_chunk') return params
  if (update.content.type !== 'text') return params
  const replay = classifyReplayed(update.content.text, takeKind(loading, update.content.text))
  if (replay === null) return null
  const echo = replay.kind === 'notice' && replay.echo === true
  if (echo && loading.noticed.has(replay.text)) return null
  if (echo) loading.noticed.add(replay.text)
  const meta = replay.kind === 'notice' ? { _meta: { ...update._meta, harnessdesk: { notice: true } } } : {}
  return { ...params, update: { ...update, content: { ...update.content, text: replay.text }, ...meta } }
}

/** A turn that gave up: how, and Claude Code's words for why, which the desk cleans before anything shows them. */
const givenUp = ({ how, words }: GaveUpLine): RequestError =>
  RequestError.internalError({ errorKind: how, reason: words.replace(/^API Error:\s*/, '') })

/** The name the agent wears where the bridge has to say it. */
const AGENT_TITLE = 'Claude Code'

/**
 * The sentences a replay puts where Claude Code wrote that it gave up. A failure only its own words explain is left
 * as it wrote it: the desk keeps no sentence to put its failure back by.
 */
const gaveUpSentences = (entries: readonly Record<string, unknown>[]): ReadonlyMap<string, string> =>
  new Map(entries.flatMap((entry): (readonly [string, string])[] => {
    const line = gaveUpLine(entry)
    if (!line || line.how === 'own_words') return []
    return [[line.id, line.how === 'no_answer' ? noAnswerMessage(AGENT_TITLE) : noConnectionMessage(AGENT_TITLE)]]
  }))

/** What marks a replayed line as what a turn Claude Code started itself opened with. */
const OWN_TURN_NOTICE = { harnessdesk: { notice: true, ownTurn: true } }

/**
 * The adapter underneath leaves out of its replay a report that started a turn
 * (live, it was never a message to the person), so the answer to it was read
 * as more of the turn before. These are the stored turns whose reports have
 * to be put back, right before the answer.
 */
const leftOut = (turns: readonly StoredOwnTurn[]): StoredOwnTurn[] =>
  turns.filter((turn) => [...turn.entries].every((entry) => {
    const origin = entry['origin'] as { kind?: unknown; subkind?: unknown } | null | undefined
    return origin?.kind === 'task-notification' && origin.subkind === undefined
  }))

/** The reports that belong right before this replayed update, used up once they are taken. */
const reportsBefore = (update: SessionNotification['update'], loading: LoadReplay): readonly string[] => {
  const id = update.sessionUpdate === 'tool_call' ? update.toolCallId
    : update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk' ? update.messageId : null
  if (typeof id !== 'string') return []
  const at = loading.own.findIndex((turn) => turn.before.has(id))
  return at === -1 ? [] : loading.own.splice(at, 1)[0]!.notices
}

/** The parts of the adapter underneath that know when Claude Code works with no prompt open. */
interface ForegroundWork {
  startAutonomousCycle(sessionId: string, ...rest: unknown[]): void
  endAutonomousCycle(sessionId: string): void
  startForeground(sessionId: string, owner: unknown): void
  runsAutonomousCycle(sessionId: string): boolean
  /** Called once for a process that is gone, whether it ended by itself or was closed (`tornDown`). */
  closeQueryStream(session: unknown): void
}

export class HarnessDeskClaudeAgent extends ClaudeAcpAgent {
  readonly #usageReader = new UsageReader()
  readonly #controls = new Map<string, StoredControlsWithRuntime>()
  readonly #optionChanges = new Map<string, Promise<unknown>>()
  readonly #refusals = new Map<string, SignInRefusals>()
  /** The words of a refusal that have still to come as a message; see `#followRefusal`. */
  readonly #refusalWords = new Map<string, string>()
  /** The ids of what the model wrote in each conversation's turn on the desk, to tell what a decline took back. One such turn can hold several results. */
  readonly #wrote = new Map<string, Set<string>>()
  /** Conversations whose next answer chunk is Claude Code's word about the turn and not the model's answer; see `#followModel`. */
  readonly #beside = new Set<string>()
  /** Conversations whose wait on a refused sign-in this bridge ended: the turn that ends now was refused, not stopped by anybody. */
  readonly #signedOut = new Set<string>()
  readonly #signedOutTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * What Claude Code wrote in the answer's place as a turn gave up, until it says something of its own again.
   * `ended` once the turn's result came: a process that dies before it did not give up, it died.
   */
  readonly #gaveUp = new Map<string, GaveUpLine & { ended: boolean }>()
  /** Prompts Claude Code has not answered yet, by conversation: one sent into a running turn counts beside the turn's own. */
  readonly #prompting = new Map<string, number>()
  readonly #rawToolResults = new Map<string, Map<string, RawToolResult>>()
  readonly #tasks = new Map<string, TaskRegistry>()
  readonly #creation = new Map<string, NonNullable<ClaudeAcpAgent['sessions'][string]['creationParams']>>()
  /** The model and permission mode the person last had, kept for a conversation whose process dies and takes its live session with it. */
  readonly #lastPicks = new Map<string, { model?: string; mode?: string }>()
  /** A conversation's resume in flight, so sends that arrive while it runs wait on that one resume instead of each starting another. */
  readonly #reviving = new Map<string, Promise<void>>()
  readonly #delegations = new Map<string, DelegationRegistry>()
  readonly #ownTurns = new Map<string, OwnTurns>()
  /** Whether the client is told of the turns Claude Code starts itself. */
  readonly #saysOwnTurns: boolean
  readonly #outputPollers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #deletedSessions = new Set<string>()
  readonly #deletingSessions = new Set<string>()
  readonly #writersByController = new WeakMap<AbortController, { id?: string; active: Set<Promise<void>> }>()
  readonly #sessionWriters = new Map<string, Set<Promise<void>>>()
  // Sessions whose stored history the adapter underneath is replaying inside a
  // load. Its replay is the history (thoughts, tool kinds, diffs and locations
  // are its own); the bridge only re-reads the person's side of it, and
  // replays the stored file itself only when that replay sent no part of the history (see
  // `loadSession`).
  readonly #loading = new Map<string, LoadReplay>()
  readonly #suppliedMcpServers = new Map<string, readonly string[]>()
  readonly #toolCalls: ToolCallStore = new Map()
  /** The exact input a session was prepared with, and what actually got staged for it — set once at create/load, reapplied unchanged by `#recreate`. */
  readonly #attachments = new Map<string, { input: AttachmentInput; staged: StagedAttachments }>()
  readonly #stateDir: string
  /** Whether the model in this process has asked for anything yet; the desk asks when it refuses a credential read. */
  readonly #firstTool = new FirstToolWatch()
  readonly #log: (line: string) => void
  /** The client's own permission ask, before the tool-call provenance wrapper; the skill-shell hook adds its own claim. */
  readonly #askPermission: AcpClient['requestPermission']
  /** Per conversation, the skill commands the person said not to ask about again (skill, then command). */
  readonly #skillShellAllowed = new Map<string, Set<string>>()
  /** The `events` of turns whose prompt is a relayed steer's fallback. */
  readonly #syntheticTurns = new WeakSet<object>()
  readonly #watchedInputs = new WeakSet<object>()
  /** Whether the Claude Code this bridge runs knows PreSkillShellCommand; decided once, at start. */
  readonly #skillShellGuarded: boolean
  constructor(client: AcpClient, options: HarnessDeskClaudeAgentOptions = {}, mcp?: ConstructorParameters<typeof ClaudeAcpAgent>[2]) {
    const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
    const logger: Logger = { log: (...args) => log(String(args[0] ?? '')), error: (...args) => log(String(args[0] ?? '')) }
    super(client as never, logger, mcp)
    // Every session the adapter underneath registers gets its input watched
    // (see `startTurn`), including one a sign-out respawn swaps in mid-prompt.
    this.sessions = new Proxy(this.sessions, {
      set: (target, key, value) => {
        this.#watchInput(value)
        const writers = this.#writersByController.get(value.abortController)
        if (writers && typeof key === 'string') {
          writers.id = key
          for (const done of writers.active) this.#rememberWriter(key, done)
        }
        return Reflect.set(target, key, value)
      },
    })
    const requestPermission = client.requestPermission.bind(client)
    this.#askPermission = requestPermission
    client.requestPermission = async (params, signal) => {
      const capture = captureToolCall(params, this.#toolCalls)
      const sessionId = typeof (params as { sessionId?: unknown } | null)?.sessionId === 'string'
        ? (params as { sessionId: string }).sessionId
        : ''
      const query = this.sessions[sessionId]?.query as
        | { mcpServerStatus(): Promise<readonly { readonly name: string; readonly source?: string }[]> }
        | undefined
      const liveServerStatus = await query?.mcpServerStatus().catch(() => []) ?? []
      const recorded = captureStillHolds(capture, this.#toolCalls, signal) ? capture.recorded : null
      return requestPermission(withReadGuardAdmission(withFlowBoardToolProvenance(
        params,
        this.#suppliedMcpServers.get(sessionId) ?? [],
        liveServerStatus,
        recorded,
      ), recorded), signal)
    }
    const notify = client.sessionUpdate.bind(client)
    const extNotify = client.extNotification?.bind(client)
    if (extNotify) {
      client.extNotification = async (method, params) => {
        if (method === '_claude/sdkMessage') {
          const payload = params as { sessionId?: unknown; message?: unknown }
          const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : ''
          if (sessionId && !this.#deletedSessions.has(sessionId) && payload.message) {
            const message = payload.message as { type?: unknown; message?: { content?: unknown } }
            const content = message.message?.content
            if (Array.isArray(content)) {
              const results = this.#rawToolResults.get(sessionId) ?? new Map<string, RawToolResult>()
              for (const raw of content) {
                if (!raw || typeof raw !== 'object') continue
                const block = raw as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown; content?: unknown }
                if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
                  results.set(block.id, { name: block.name, content: results.get(block.id)?.content })
                } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
                  const previous = results.get(block.tool_use_id)
                  results.set(block.tool_use_id, { name: previous?.name ?? '', content: block.content })
                }
              }
              this.#rawToolResults.set(sessionId, results)
            }
            const own = this.#ownTurns.get(sessionId) ?? new OwnTurns()
            this.#ownTurns.set(sessionId, own)
            own.observe(payload.message)
            await this.#followModel(sessionId, payload.message, extNotify)
            await this.#followRetries(sessionId, payload.message, extNotify)
            this.#followRefusal(sessionId, payload.message)
            this.#followGivingUp(sessionId, payload.message)
            const tasks = this.#tasks.get(sessionId) ?? new TaskRegistry()
            const delegations = this.#delegations.get(sessionId) ?? new DelegationRegistry()
            this.#tasks.set(sessionId, tasks)
            this.#delegations.set(sessionId, delegations)
            if (tasks.observe(payload.message)) {
              await extNotify(TASKS_NOTIFICATION, { sessionId, tasks: tasks.list() })
              this.#pollTaskOutput(sessionId)
            }
            if (delegations.observe(payload.message)) {
              await extNotify(DELEGATION_NOTIFICATION, { sessionId, delegations: delegations.list(), delegated: delegations.totals() })
            }
          }
        }
        return extNotify(method, params)
      }
    }
    client.sessionUpdate = async (params) => {
      let next = params
      const loading = this.#loading.get(params.sessionId)
      // Any part of the history marks the replay as the history; none of it is held back.
      if (loading && HISTORY_UPDATES.has(params.update.sessionUpdate)) loading.heard = true
      if (loading && params.update.sessionUpdate === 'user_message_chunk') {
        const reread = rereadReplayed(params, loading)
        if (reread === null) return
        next = reread
      } else if (loading) {
        const said = params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type === 'text' ? params.update.content.text : ''
        if (loading.fillers > 0 && said.trim() === FILLER) {
          loading.fillers -= 1
          return
        }
        for (const text of reportsBefore(params.update, loading)) {
          await notify({ sessionId: params.sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, _meta: OWN_TURN_NOTICE } })
        }
      }
      const update = next.update
      if (!loading && update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && this.#beside.delete(params.sessionId)) {
        // Said beside the answer, so that no model is said to have written it.
        return notify({ ...next, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: plainLine(update.content.text) }, _meta: { ...update._meta, harnessdesk: { notice: true, kind: AGENT_WORD_NOTICE } } } })
      }
      if (!loading && update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' && update.content.text === this.#refusalWords.get(params.sessionId)) {
        this.#refusalWords.delete(params.sessionId)
        return
      }
      if (update.sessionUpdate === 'agent_message_chunk') {
        // Not an answer. Live, the turn that ends now says it in the desk's words. Read back, the desk's sentence
        // stands where it stood: with nothing there, a turn that had said nothing would run into the next one.
        if (update.messageId != null && update.messageId === this.#gaveUp.get(params.sessionId)?.id) return
        const sentence = update.messageId == null ? undefined : loading?.gaveUp.get(update.messageId)
        if (sentence !== undefined) next = { ...next, update: { ...update, content: { type: 'text', text: sentence } } }
      }
      if (update.sessionUpdate === 'tool_call_update' && typeof update.toolCallId === 'string' && (update.status === 'completed' || update.status === 'failed')) {
        const raw = this.#rawToolResults.get(params.sessionId)?.get(update.toolCallId)
        if (raw?.name === 'Read') next = { ...params, update: withRawReadResult(update, raw.content) } as SessionNotification
        this.#rawToolResults.get(params.sessionId)?.delete(update.toolCallId)
      }
      if (next.update.sessionUpdate === 'session_info_update' && next.update.title) {
        const cwd = (this.sessions[next.sessionId] as { cwd?: string } | undefined)?.cwd
        if (cwd) next = { ...next, update: { ...next.update, title: nameOfStored(next.update.title, transcriptPath(cwd, next.sessionId)) } }
      }
      if (next.update.sessionUpdate === 'config_option_update') {
        const stored = this.#controls.get(next.sessionId)
        return notify({ ...next, update: decorateSessionOptions(next.update, this.sessions[next.sessionId]?.modelInfos ?? [], stored) })
      }
      return notify(next)
    }
    this.#stateDir = options.stateDir ?? process.env['CLAUDE_ACP_STATE_DIR'] ?? join(homedir(), '.harnessdesk', 'claude-acp')
    this.#log = options.log ?? ((line) => process.stderr.write(`${line}\n`))
    this.#followProcessEnd()
    this.#saysOwnTurns = extNotify !== undefined && this.#followOwnTurns(extNotify)
    const claudeCode = claudeCodeVersionFor()
    this.#skillShellGuarded = claudeCodeAtLeast(claudeCode, SKILL_SHELL_MIN_CLAUDE_CODE)
    if (!this.#skillShellGuarded) {
      this.#log(`claude-acp: Claude Code ${claudeCode ?? '(version unknown)'} predates ${SKILL_SHELL_MIN_CLAUDE_CODE}; skill shell lines run without being asked about.`)
    }
  }
  /** Keeps the id of a message the model wrote; false for any other message. */
  #noteWritten(sessionId: string, message: unknown): boolean {
    const at = (message ?? {}) as { type?: unknown; uuid?: unknown; parent_tool_use_id?: unknown; message?: { model?: unknown } }
    if (at.type !== 'assistant' || at.parent_tool_use_id != null || at.message?.model === '<synthetic>' || typeof at.uuid !== 'string') return false
    this.#wrote.set(sessionId, (this.#wrote.get(sessionId) ?? new Set<string>()).add(at.uuid))
    return true
  }
  /**
   * Follows what a declined turn does. Claude Code does it again on another
   * model, says so, and takes back what the first one wrote of the reply it
   * declined; the desk is told which turn moved, and to what. The line saying it,
   * and the words a refusal with no model to fall back to is explained in, are
   * sent by the adapter underneath while it handles the message that asks for
   * them, before it reads the next: that chunk is marked as beside the answer.
   */
  async #followModel(sessionId: string, message: unknown, notify: (method: string, params: Record<string, unknown>) => Promise<void>): Promise<void> {
    this.#beside.delete(sessionId)
    if (this.#noteWritten(sessionId, message)) return
    const at = (message ?? {}) as { type?: unknown; stop_reason?: unknown }
    if (at.type === 'result') {
      if (at.stop_reason === 'refusal') this.#beside.add(sessionId)
      return
    }
    const fallback = modelFallbackOf(message)
    if (!fallback) return
    this.#beside.add(sessionId)
    // A sub-agent's own switch: the conversation is still on its model.
    if (!fallback.main) return
    const wrote = this.#wrote.get(sessionId)
    const takenBack = fallback.retracted !== null && [...wrote ?? []].every((id) => fallback.retracted!.includes(id))
    for (const id of fallback.retracted ?? []) wrote?.delete(id)
    const row = modelRowOf(this.sessions[sessionId]?.modelInfos ?? [], fallback.model)
    await notify(MODEL_NOTIFICATION, { sessionId, model: row.model, ...(takenBack ? { takenBack: true } : {}), ...(row.effortless ? { effortless: true } : {}) })
  }
  /**
   * Claude Code writes a request refused over a limit in the agent's place, and fails the turn with the same words.
   * Those the desk says better are not passed on as a reply. Any other stay: they may be all there is to know why.
   */
  #followRefusal(sessionId: string, message: unknown): void {
    const at = (message ?? {}) as { type?: unknown; error?: unknown; parent_tool_use_id?: unknown; message?: { model?: unknown; content?: unknown } }
    if (at.type !== 'assistant' && at.type !== 'result') return
    this.#refusalWords.delete(sessionId)
    const [block, more] = Array.isArray(at.message?.content) ? at.message.content as { type?: unknown; text?: unknown }[] : []
    if (at.type === 'assistant' && at.error === 'rate_limit' && at.parent_tool_use_id == null && at.message?.model === '<synthetic>' && !more && block?.type === 'text' && typeof block.text === 'string' && readLimitRefusal(block.text))
      this.#refusalWords.set(sessionId, block.text)
  }
  /** Says each retry, and ends a wait that can only be refused again (`SignInRefusals`). */
  async #followRetries(sessionId: string, message: unknown, notify: (method: string, params: Record<string, unknown>) => Promise<void>): Promise<void> {
    const refusals = this.#refusals.get(sessionId) ?? new SignInRefusals()
    this.#refusals.set(sessionId, refusals)
    const retry = apiRetryOf(message), over = refusals.observe(message)
    if (!retry || this.#signedOut.has(sessionId) || this.sessions[sessionId]?.cancelled === true) return
    if (!over) {
      await notify(RETRY_NOTIFICATION, { sessionId, attempt: retry.attempt, of: retry.of })
      return
    }
    this.#signedOut.add(sessionId)
    this.#log(`claude-acp: ${sessionId} was refused its sign-in twice in a row; the wait is ended`)
    // Not awaited: the reply to the interrupt comes on the stream this call is reading.
    void super.cancel({ sessionId }).catch((error: unknown) => this.#log(`claude-acp: could not end the wait of ${sessionId}: ${String(error)}`))
    // A prompt's turn has the adapter's own floor under a cancel. A turn Claude
    // Code started has none, so without an answer it is ended here.
    const work = this as unknown as Partial<ForegroundWork>
    if (!work.runsAutonomousCycle?.(sessionId)) return
    const timer = setTimeout(() => {
      this.#signedOutTimers.delete(sessionId)
      if (this.#signedOut.has(sessionId) && work.runsAutonomousCycle?.(sessionId)) work.endAutonomousCycle?.(sessionId)
    }, SIGNED_OUT_GRACE_MS)
    timer.unref()
    this.#signedOutTimers.set(sessionId, timer)
  }
  /** Holds what Claude Code wrote as it gave up, and lets it go once a request gets through after all. */
  #followGivingUp(sessionId: string, message: unknown): void {
    const line = gaveUpLine(message)
    if (line !== null) {
      this.#gaveUp.set(sessionId, { ...line, ended: false })
      this.#log(`claude-acp: ${sessionId} gave up: ${line.how}`)
      return
    }
    const at = (message ?? {}) as { type?: unknown; parent_tool_use_id?: unknown }
    // What a helper says is not this conversation getting through.
    if (at.parent_tool_use_id != null) return
    const held = this.#gaveUp.get(sessionId)
    if (at.type === 'result' && held) held.ended = true
    else if (at.type === 'stream_event' || at.type === 'assistant') this.#gaveUp.delete(sessionId)
  }
  /** The failure of a turn that gave up, and nothing for one that did not. */
  #takeGivingUp(sessionId: string): RequestError | null {
    const held = this.#gaveUp.get(sessionId)
    this.#gaveUp.delete(sessionId)
    return held?.ended ? givenUp(held) : null
  }
  /** The turn a refused sign-in ended is over, or another begins. True when there was one. */
  #forgetSignedOut(sessionId: string): boolean {
    clearTimeout(this.#signedOutTimers.get(sessionId))
    this.#signedOutTimers.delete(sessionId)
    return this.#signedOut.delete(sessionId)
  }
  /** A process can die with no turn open to say so, and what it ran in the background went with it. */
  #followProcessEnd(): void {
    const work = this as unknown as Partial<ForegroundWork>
    const close = work.closeQueryStream?.bind(this)
    if (!close) {
      this.#log('claude-acp: the end of a Claude Code process cannot be followed; background work of one that dies between turns goes on reading as running.')
      return
    }
    work.closeQueryStream = (session) => {
      const [sessionId, held] = Object.entries(this.sessions).find(([, one]) => one === session) ?? []
      close(session)
      if (sessionId && (held as { tornDown?: boolean } | undefined)?.tornDown !== true) void this.#stopBackground(sessionId).catch(() => {})
    }
  }
  /** Ends what still ran in a process that is gone: listed as stopped, never as running and never as if it had not been. */
  async #stopBackground(sessionId: string): Promise<void> {
    const tasks = this.#tasks.get(sessionId), delegations = this.#delegations.get(sessionId)
    const [stopped, ended] = [tasks?.stopRunning() === true, delegations?.stopRunning() === true]
    if (delegations && ended) {
      await this.client.extNotification?.(DELEGATION_NOTIFICATION, { sessionId, delegations: delegations.list(), delegated: delegations.totals() })
    }
    if (tasks && stopped) await this.client.extNotification?.(TASKS_NOTIFICATION, { sessionId, tasks: tasks.list() })
  }
  /**
   * Tells the client when a turn Claude Code starts itself begins and ends.
   * The adapter underneath already keeps that, for its own bookkeeping, and
   * says nothing of it; this listens where it does. False when the adapter no
   * longer keeps it there, and then the client is never told it would be.
   */
  #followOwnTurns(notify: (method: string, params: Record<string, unknown>) => Promise<void>): boolean {
    const work = this as unknown as ForegroundWork
    const known = ['startAutonomousCycle', 'endAutonomousCycle', 'startForeground', 'runsAutonomousCycle'] as const
    if (known.some((name) => typeof work[name] !== 'function')) {
      this.#log('claude-acp: turns Claude Code starts itself cannot be followed; they will not be shown.')
      return false
    }
    const say = (sessionId: string, params: Record<string, unknown>): void => {
      void notify(OWN_TURN_NOTIFICATION, { sessionId, ...params }).catch(() => {})
    }
    const end = (sessionId: string): void => {
      const { usage, ...result } = this.#ownTurns.get(sessionId)?.ended(this.sessions[sessionId]?.cancelled === true) ?? { stopReason: 'end_turn' }
      const gaveUp = this.#takeGivingUp(sessionId)
      const ended = this.#forgetSignedOut(sessionId) ? { stopReason: 'end_turn', error: { message: RequestError.authRequired().message } }
        : gaveUp && result.stopReason !== 'cancelled' ? { stopReason: 'end_turn', error: { message: gaveUp.message, data: gaveUp.data } }
        : result
      say(sessionId, { state: 'ended', ...ended, ...(usage ? { usage, inputTokensAreUncached: true } : {}) })
    }
    const [starts, ends, takes] = [work.startAutonomousCycle.bind(this), work.endAutonomousCycle.bind(this), work.startForeground.bind(this)]
    work.startAutonomousCycle = (sessionId, ...rest) => {
      const running = work.runsAutonomousCycle(sessionId)
      starts(sessionId, ...rest)
      if (running || !work.runsAutonomousCycle(sessionId)) return
      // A turn of its own on the desk, unless a prompt still waits: then this is that turn going on, held open.
      // The message that started it was read before this, and is the new turn's.
      if (!this.#prompting.has(sessionId)) {
        this.#wrote.delete(sessionId)
        this.#noteWritten(sessionId, rest[1])
      }
      this.#forgetSignedOut(sessionId)
      this.#gaveUp.delete(sessionId)
      say(sessionId, { state: 'started', notices: this.#ownTurns.get(sessionId)?.started() ?? [] })
    }
    work.endAutonomousCycle = (sessionId) => {
      const running = work.runsAutonomousCycle(sessionId)
      ends(sessionId)
      if (running) end(sessionId)
    }
    // A prompt that Claude Code takes into the turn makes the rest of it the
    // prompt's. The client sent that prompt, so its answer ends the turn.
    work.startForeground = (sessionId, owner) => {
      const running = work.runsAutonomousCycle(sessionId)
      takes(sessionId, owner)
      if (running && !work.runsAutonomousCycle(sessionId)) say(sessionId, { state: 'ended', stopReason: 'end_turn' })
    }
    return true
  }
  /**
   * A relayed steer goes in marked synthetic. The upstream steer builds its
   * message and pushes it onto the session's input in one synchronous section
   * after it finds the running turn (a sign-out respawn, its only earlier
   * wait, happens only when no turn runs, and then nothing is pushed), so the
   * push is wrapped for exactly the length of that call.
   */
  override steer(params: Parameters<ClaudeAcpAgent['steer']>[0]): ReturnType<ClaudeAcpAgent['steer']> {
    const synthetic = steeringSynthetic(params)
    if (synthetic === null) throw RequestError.invalidParams('The synthetic steering marker must be a boolean.')
    const input = synthetic ? this.sessions[params.sessionId]?.input : undefined
    if (!input) return super.steer(params)
    const own = Object.hasOwn(input, 'push')
    const push = input.push
    input.push = (message) => push.call(input, asSyntheticSteer(message))
    try { return super.steer(params) } finally {
      if (own) input.push = push
      else delete (input as { push?: unknown }).push
    }
  }
  /**
   * A relayed steer that found the turn already over comes back from the
   * adapter as a fresh prompt marked `_meta.harnessdesk.synthetic`. Its user
   * message must reach Claude Code as synthetic too, never as the person's.
   * The turn this call queues is known by its `events` object, which the
   * upstream turn carries; the session's input wrapper (`#watchInput`) marks
   * the one message whose uuid is that turn's prompt.
   */
  override startTurn(...args: Parameters<ClaudeAcpAgent['startTurn']>): ReturnType<ClaudeAcpAgent['startTurn']> {
    const [params, events] = args
    if (promptSynthetic(params) && events && typeof events === 'object') this.#syntheticTurns.add(events)
    return super.startTurn(...args)
  }
  /** Wraps a session's input once, so a synthetic turn's own prompt is marked as it is pushed, whichever session object pushes it. */
  #watchInput(session: unknown): void {
    const live = session as { input?: { push(message: unknown): unknown }; turnQueue?: readonly { promptUuid?: unknown; events?: unknown }[] } | null
    const input = live?.input
    if (!input || this.#watchedInputs.has(input)) return
    this.#watchedInputs.add(input)
    const push = input.push
    input.push = (message: unknown) => {
      const turn = live.turnQueue?.at(-1)
      const own = typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'user' &&
        turn !== undefined && (message as { uuid?: unknown }).uuid === turn.promptUuid &&
        typeof turn.events === 'object' && turn.events !== null && this.#syntheticTurns.has(turn.events)
      return push.call(input, own ? asSyntheticSteer(message as { type?: unknown }) : message)
    }
  }
  override canUseTool(sessionId: string): CanUseTool {
    return recordToolCalls(super.canUseTool(sessionId), sessionId, this.#toolCalls, () => this.#controls.get(sessionId)?.values?.['ceiling'] === 'read')
  }
  override async initialize(request: InitializeRequest): Promise<InitializeResponse> {
    const response = await super.initialize(request)
    return {
      ...response,
      agentInfo: { name: '@harnessdesk/claude-acp', title: 'Claude Code', version: VERSION },
      _meta: {
        ...(response._meta ?? {}),
        harnessdesk: {
          readCeiling: true,
          // A write list sent with a conversation is guarded and echoed back. Bash is asked and the helper tools are off.
          writeRoots: true,
          // Whether a skill's shell lines are asked about before they run.
          // False when the Claude Code this bridge runs is older than the
          // hook event, or its version is unknown: those lines then run
          // unasked, as Claude Code itself runs them.
          skillShellGuard: this.#skillShellGuarded,
          [SESSION_SOURCE_CAPABILITY]: true,
          [SESSION_LOADOUT_CAPABILITY]: true,
          // It can hold a conversation to the tools it is handed. False for a Claude Code older than what that rests on.
          [MANAGER_CAPABILITY]: claudeCodeAtLeast(claudeCodeVersionFor(), MANAGER_MIN_CLAUDE_CODE),
          [TASKS_CAPABILITY]: true,
          // Only where a skill's shell lines are seen too: otherwise one could run, asked for by the model, unmarked.
          [FIRST_TOOL_CAPABILITY]: this.#skillShellGuarded,
          [USAGE_CAPABILITY]: true,
          [SESSION_DELETE_CAPABILITY]: 'trash',
          readableHistory: true,
          // A load replays the stored conversation whole and in order (the
          // upstream loader, or this bridge's own replay of the .jsonl).
          completeReplay: true,
          // It says when a turn Claude Code started itself begins and ends.
          [OWN_TURN_CAPABILITY]: this.#saysOwnTurns,
          [DELEGATION_CAPABILITY]: true,
          [INSTRUCTIONS_CAPABILITY]: true,
          sessionEnvironment: true,
          [ATTACHMENTS_CAPABILITY]: ATTACHMENT_CAPABILITY_VALUE,
        },
      },
    }
  }
  /** Where one session's approved skills are staged — a key `decodeAttachmentInput` already proved is a plain token. */
  #stagingRoot(key: string): string {
    return join(this.#stateDir, 'attachments', key)
  }

  /**
   * Forgets what a session was prepared with and removes its staged folder —
   * on close, on delete, and when a new or reloaded session replaces it under
   * another key. `#recreate` closes through `super`, so a reconfigure keeps
   * the folder its frozen options still point at.
   */
  #releaseAttachments(sessionId: string, keep?: string): void {
    const held = this.#attachments.get(sessionId)
    this.#attachments.delete(sessionId)
    if (held && held.input.key !== keep) rmSync(this.#stagingRoot(held.input.key), { recursive: true, force: true })
  }

  override async closeSession(params: Parameters<ClaudeAcpAgent['closeSession']>[0]): ReturnType<ClaudeAcpAgent['closeSession']> {
    let response: Awaited<ReturnType<ClaudeAcpAgent['closeSession']>>
    try {
      response = await super.closeSession(params)
    } finally {
      const stored = this.#controls.get(params.sessionId)
      if (stored) delete stored.resumeBeforePrompt
      this.#rawToolResults.delete(params.sessionId)
      this.#refusals.delete(params.sessionId)
      this.#refusalWords.delete(params.sessionId)
      this.#wrote.delete(params.sessionId)
      this.#beside.delete(params.sessionId)
      this.#gaveUp.delete(params.sessionId)
      this.#forgetSignedOut(params.sessionId)
      this.#suppliedMcpServers.delete(params.sessionId)
      // What the person allowed for good was for this session, as the agent's own answers are.
      this.#skillShellAllowed.delete(params.sessionId)
      this.#releaseAttachments(params.sessionId)
      // Release this pane's poller even if its writer takes longer to exit.
      const poller = this.#outputPollers.get(params.sessionId)
      if (poller) clearTimeout(poller)
      this.#outputPollers.delete(params.sessionId)
    }
    if (params._meta?.['harnessdesk/writerStopped'] === true) {
      await Promise.all(this.#sessionWriters.get(params.sessionId) ?? [])
      return { ...response, _meta: { 'harnessdesk/writerStopped': true } }
    }
    return response
  }

  /** The SDK closes its query before the child has necessarily exited. */
  #trackWriters(options: Record<string, unknown>, abort: AbortController, id?: string): void {
    const writers = { ...(id === undefined ? {} : { id }), active: new Set<Promise<void>>() }
    this.#writersByController.set(abort, writers)
    options['spawnClaudeCodeProcess'] = ({ command, args, cwd, env, signal }: SpawnOptions) => {
      if (writers.id && this.#deletingSessions.has(writers.id)) {
        throw new Error('The conversation is being moved to the Trash.')
      }
      const child = spawn(command, args, { cwd, env, signal, stdio: 'pipe', windowsHide: true })
      const stderr = options['stderr']
      child.stderr.on('data', (bytes: Buffer) => {
        if (typeof stderr === 'function') stderr(bytes.toString())
        else if (env['DEBUG_CLAUDE_AGENT_SDK']) this.#log(bytes.toString())
      })
      const done = new Promise<void>(resolve => {
        child.once('exit', () => resolve())
        child.on('error', () => { if (child.pid === undefined) resolve() })
      })
      writers.active.add(done)
      if (writers.id) this.#rememberWriter(writers.id, done)
      void done.then(() => writers.active.delete(done))
      return child
    }
  }

  #rememberWriter(id: string, done: Promise<void>): void {
    const active = this.#sessionWriters.get(id) ?? new Set<Promise<void>>()
    if (active.has(done)) return
    active.add(done)
    this.#sessionWriters.set(id, active)
    void done.then(() => {
      active.delete(done)
      if (!active.size && this.#sessionWriters.get(id) === active) this.#sessionWriters.delete(id)
    })
  }

  /** Close a live query and confirm child exit even if an earlier close already detached it. */
  async #stopWritersForDelete(sessionId: string): Promise<void> {
    const stopped = async () => {
      if (this.sessions[sessionId]) await this.closeSession({ sessionId })
      await Promise.all(this.#sessionWriters.get(sessionId) ?? [])
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The conversation is still stopping. Try deleting it again.')), 7_000)
    })
    try { await Promise.race([stopped(), deadline]) } finally { clearTimeout(timer) }
  }

  /** Everything a spawn carries: the controls and the skill-shell guard, then the thinking display. */
  #spawnOptions(meta: Meta, values: Record<string, string>, cwd?: string, id?: string): Promise<Record<string, unknown>> {
    const abort = new AbortController()
    const prepared = withOptions(meta, values, abort, cwd, this.#skillShellGuarded ? this.#skillShellGuard(abort, values) : undefined, this.#firstTool)
    this.#trackWriters((prepared['claudeCode'] as { options: Record<string, unknown> }).options, abort, id)
    return withThinkingDisplay(prepared, cwd)
  }

  /**
   * The PreSkillShellCommand hook for one conversation. A skill's shell line
   * is decided the way a shell tool call is: the read ceiling's allowlist,
   * then the conversation's permission mode, then what the person already
   * said for this command, and otherwise the person is asked. Anything that
   * goes wrong is a deny — Claude Code runs the command unless a hook refuses.
   */
  #skillShellGuard(abort: AbortController, values: Record<string, string>): SkillShellHook {
    return async (input, _toolUseId, { signal }) => {
      try {
        return await this.#decideSkillShell(abort, values, input, signal)
      } catch (error) {
        return skillShellDecision('deny', `The command was not run: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  async #decideSkillShell(abort: AbortController, values: Record<string, string>, input: SkillShellInput, signal: AbortSignal): Promise<Record<string, unknown>> {
    const shell = skillShellCommand(input)
    if (!shell) return skillShellDecision('deny', 'The skill gave no command to run.')
    if (signal.aborted || abort.signal.aborted) return skillShellDecision('deny', 'The turn was stopped before the command was decided.')
    // The conversation is found by the abort controller this hook was built
    // with, which the adapter underneath keeps on the session it creates: the
    // Claude session id in the input can differ from the conversation's id.
    const claimed = typeof input.session_id === 'string' ? input.session_id : ''
    const sessionId = this.sessions[claimed]?.abortController === abort
      ? claimed
      : Object.entries(this.sessions).find(([, session]) => session.abortController === abort)?.[0]
    if (!sessionId) return skillShellDecision('deny', 'No open conversation owns this command.')
    if (values['ceiling'] === 'read' || this.#controls.get(sessionId)?.values?.['ceiling'] === 'read') {
      return readOnlyShellCommand(shell.command)
        ? skillShellDecision('allow')
        : skillShellDecision('deny', 'The read ceiling allows only the narrow read-only shell command list.')
    }
    const mode = this.sessions[sessionId]?.modes?.currentModeId
    if (mode === 'bypassPermissions') return skillShellDecision('allow')
    if (mode === 'dontAsk') return skillShellDecision('deny', 'This conversation does not ask, and the command was not approved beforehand.')
    const key = `${shell.skill}\u0000${shell.command}`
    if (this.#skillShellAllowed.get(sessionId)?.has(key)) return skillShellDecision('allow')
    const toolUseId = typeof input.tool_use_id === 'string' && input.tool_use_id ? input.tool_use_id : `skill-shell-${randomUUID()}`
    const response = await this.#askPermission(skillShellRequest(sessionId, toolUseId, shell), signal) as
      | { outcome?: { outcome?: unknown; optionId?: unknown } }
      | null
      | undefined
    const outcome = response?.outcome
    const chosen = outcome?.outcome === 'selected' ? SKILL_SHELL_OPTIONS.find((option) => option.optionId === outcome.optionId) : undefined
    if (chosen?.kind === 'allow_always') {
      const allowed = this.#skillShellAllowed.get(sessionId) ?? new Set<string>()
      allowed.add(key)
      this.#skillShellAllowed.set(sessionId, allowed)
    }
    if (chosen?.kind === 'allow_once' || chosen?.kind === 'allow_always') return skillShellDecision('allow')
    return skillShellDecision('deny', `The person did not allow the skill \u201c${shell.skill}\u201d to run this command.`)
  }

  override async sessionOptions(request: SessionOptionsRequest): Promise<SessionOptionsResponse> {
    const stored = request.sessionId ? this.#controls.get(request.sessionId) : undefined
    const remembered = stored?.values ?? (request.sessionId ? this.#readControls(request.sessionId) : {})
    const values = { ...remembered, ...optionsIn(request._meta) }
    // Upstream can start a temporary CLI to read the options. It needs the
    // same native tool guards and browser settings as a real conversation.
    const params = withInstructions(request)
    const response = await super.sessionOptions({ ...params, _meta: await this.#spawnOptions(params._meta, values, params.cwd) })
    const models = request.sessionId ? this.sessions[request.sessionId]?.modelInfos : undefined
    return decorateSessionOptions(response, models ?? [], { values, styles: stored?.styles ?? [], prompted: stored?.prompted ?? true, ...(stored ? { spawned: stored.spawned, ...(stored.refused ? { refused: stored.refused } : {}), ...(stored.mode ? { mode: stored.mode } : {}) } : {}) })
  }

  /**
   * The list the live agent of a conversation was started under, read from how the agent underneath says it was started, so that what
   * is said of a conversation is what guards it and not what it was last asked. None for a conversation that is not live.
   */
  #guardedBy(sessionId: string): readonly string[] | null {
    const started = this.sessions[sessionId]?.creationParams
    return started ? writeRootsApplied(started._meta, started.cwd) : null
  }

  /**
   * Closes a live conversation that an open names a different list for. The agent underneath keeps a live query as it is when an open
   * names the same folder, servers and skills, and a hook is none of those: left alone, the conversation would go on under the list it
   * was started with while the list the host is told is held is the one asked for now. Where it cannot be closed it is left as it is,
   * and `#echoed` says nothing of the list.
   */
  async #replaceStaleGuard(sessionId: string, wanted: readonly string[] | null): Promise<void> {
    if (!this.sessions[sessionId] || sameWriteRoots(this.#guardedBy(sessionId), wanted)) return
    try {
      await super.closeSession({ sessionId })
    } catch (error) {
      this.#log(`claude-acp: could not close ${sessionId} before it was opened under other folders: ${String(error)}`)
    }
  }

  /** The list to say a conversation is held under: the one it was opened under, and only when what runs it was started under that list. */
  #echoed(sessionId: string, wanted: readonly string[] | null): readonly string[] | null {
    return wanted && sameWriteRoots(this.#guardedBy(sessionId), wanted) ? wanted : null
  }

  override async newSession(request: NewSessionRequest): Promise<NewSessionResponse> {
    const instructed = withInstructions(request)
    const { params, input, staged } = withAttachments(instructed, (key) => this.#stagingRoot(key))
    const values = optionsIn(params._meta)
    const response = await super.newSession({ ...params, _meta: await this.#spawnOptions(params._meta, values, params.cwd) })
    await this.#forceReadPermissionMode(response.sessionId, values)
    this.#suppliedMcpServers.set(response.sessionId, params.mcpServers?.map((server) => server.name) ?? [])
    this.#deletedSessions.delete(response.sessionId)
    this.#releaseAttachments(response.sessionId, input?.key)
    if (input && staged) this.#attachments.set(response.sessionId, { input, staged })
    const session = this.sessions[response.sessionId]
    const stored: StoredControlsWithRuntime = { values: { ...values }, spawned: { ...values }, prompted: false, styles: await optionStyles(this, response.sessionId), meta: params._meta, cwd: params.cwd }
    this.#controls.set(response.sessionId, stored)
    this.#tasks.set(response.sessionId, new TaskRegistry())
    this.#delegations.set(response.sessionId, new DelegationRegistry())
    this.#writeControls(response.sessionId, stored.values)
    return writeRootsAck(environmentAck(decorateSessionOptions(response, session?.modelInfos ?? [], stored), environmentIn(params._meta)), this.#echoed(response.sessionId, writeRootsApplied(params._meta, params.cwd)))
  }
  override async loadSession(request: LoadSessionRequest): Promise<LoadSessionResponse> {
    const remembered = { ...this.#readControls(request.sessionId), ...optionsIn(request._meta) }
    this.#deletedSessions.delete(request.sessionId)
    const instructed = withInstructions(request)
    const { params, input, staged } = withAttachments(instructed, (key) => this.#stagingRoot(key))
    const wanted = writeRootsApplied(params._meta, params.cwd)
    await this.#replaceStaleGuard(request.sessionId, wanted)
    // The adapter underneath replays the stored transcript itself during the
    // load, and its replay is the richer one. Its user messages are read
    // through the same classifier as ours, so an interruption marker is a
    // notice and never merges into the next message's bubble; and ours runs
    // only when it sent no part of the history, so the history is written
    // once (#2090).
    const entries = storedEntries(request.sessionId)
    const own = storedOwnTurns(entries, isInterruption)
    const loading: LoadReplay = { kinds: storedKinds(entries), noticed: new Set(), fillers: entries.filter(isFiller).length, gaveUp: gaveUpSentences(entries), own: leftOut(own), heard: false }
    this.#loading.set(request.sessionId, loading)
    let response: LoadSessionResponse
    try {
      response = await super.loadSession({ ...params, _meta: await this.#spawnOptions(params._meta, remembered, params.cwd, request.sessionId) })
    } finally {
      this.#loading.delete(request.sessionId)
    }
    await this.#forceReadPermissionMode(request.sessionId, remembered)
    this.#suppliedMcpServers.set(request.sessionId, params.mcpServers?.map((server) => server.name) ?? [])
    this.#releaseAttachments(request.sessionId, input?.key)
    if (input && staged) this.#attachments.set(request.sessionId, { input, staged })
    const session = this.sessions[request.sessionId]
    const stored: StoredControlsWithRuntime = { values: remembered, spawned: { ...remembered }, prompted: true, styles: await optionStyles(this, request.sessionId), meta: params._meta, cwd: params.cwd }
    this.#controls.set(request.sessionId, stored)
    this.#tasks.set(request.sessionId, new TaskRegistry())
    this.#delegations.set(request.sessionId, new DelegationRegistry())
    if (!loading.heard) await this.#replayStored(request.sessionId, entries, loading.noticed, own)
    return writeRootsAck(environmentAck(decorateSessionOptions(response, session?.modelInfos ?? [], stored), environmentIn(params._meta)), this.#echoed(request.sessionId, wanted))
  }
  override async resumeSession(request: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    const recovery = this.#controls.get(request.sessionId)?.resumeBeforePrompt
    if (recovery) request = { ...recovery, ...request, _meta: request._meta ?? recovery._meta }
    const wanted = writeRootsApplied(request._meta, request.cwd)
    await this.#replaceStaleGuard(request.sessionId, wanted)
    const remembered = { ...this.#readControls(request.sessionId), ...optionsIn(request._meta) }
    let meta: Record<string, unknown>
    if (Object.keys(remembered).length === 0) {
      // A resume without stored controls keeps the options it was sent. It starts a
      // Claude Code like any other path, so it carries the skill-shell guard
      // too — bound, like every other, to this conversation's own abort
      // controller, which is how the hook finds the conversation.
      const claudeCode = withSessionGuards(request._meta, request.cwd)
      const abort = new AbortController()
      claudeCode.options['abortController'] = abort
      this.#trackWriters(claudeCode.options, abort, request.sessionId)
      if (this.#skillShellGuarded) withSkillShellHook(claudeCode.options, this.#skillShellGuard(abort, remembered))
      // The list is not one of the stored controls, so a resume with none of those still carries it, and is guarded by it like any
      // other path: it is echoed below, and an echo is what the host takes as held.
      if (wanted && request.cwd) guardWrites(claudeCode.options, wanted, typeof claudeCode.options.settings === 'object' && claudeCode.options.settings !== null ? claudeCode.options.settings : { env: { ...SESSION_ENV } })
      meta = await withThinkingDisplay({ ...request._meta, claudeCode }, request.cwd)
    } else {
      meta = await this.#spawnOptions(request._meta, remembered, request.cwd, request.sessionId)
    }
    const response = await super.resumeSession({ ...request, _meta: meta })
    try {
      await this.#forceReadPermissionMode(request.sessionId, remembered)
    } catch (error) {
      // A failed recovery stays closed and pending. Neither an explicit
      // resume nor a later prompt may reuse a query that failed enforcement.
      if (recovery) await super.closeSession({ sessionId: request.sessionId })
      throw error
    }
    const stored: StoredControlsWithRuntime = {
      values: remembered,
      spawned: { ...remembered },
      prompted: true,
      styles: await optionStyles(this, request.sessionId),
      meta: request._meta,
      cwd: request.cwd,
    }
    this.#controls.set(request.sessionId, stored)
    this.#writeControls(request.sessionId, remembered)
    return writeRootsAck(decorateSessionOptions(response, this.sessions[request.sessionId]?.modelInfos ?? [], stored), this.#echoed(request.sessionId, wanted))
  }
  override async setSessionMode(params: Parameters<ClaudeAcpAgent['setSessionMode']>[0]): ReturnType<ClaudeAcpAgent['setSessionMode']> {
    const stored = this.#controls.get(params.sessionId)
    if (!readCeilingAllowsMode(stored?.values['ceiling'], params.modeId)) {
      throw RequestError.invalidParams('The read ceiling allows only the default and plan permission modes.')
    }
    const response = await super.setSessionMode(params)
    if (stored) delete stored.mode
    this.#picks(params.sessionId)
    return response
  }
  override async unstable_forkSession(params: Parameters<ClaudeAcpAgent['unstable_forkSession']>[0]): ReturnType<ClaudeAcpAgent['unstable_forkSession']> {
    const parent = this.#controls.get(params.sessionId)?.values ?? this.#readControls(params.sessionId)
    const inherited = { ...optionsIn(params._meta), ...forkedControls(parent) }
    const prepared = withInstructions(params)
    const { params: filtered, input, staged } = withAttachments(prepared, (key) => this.#stagingRoot(key))
    // Apply the source's read ceiling BEFORE upstream starts the fork's query.
    const result = await super.unstable_forkSession({ ...filtered, _meta: await this.#spawnOptions(filtered._meta, inherited, params.cwd) })
    // The branch already exists. Persist its ceiling before any further SDK
    // call can fail, and keep the same controls in memory for mode requests.
    this.#writeControls(result.sessionId, inherited)
    const stored: StoredControlsWithRuntime = { values: inherited, spawned: { ...inherited }, prompted: true, styles: [], meta: filtered._meta, cwd: params.cwd }
    this.#controls.set(result.sessionId, stored)
    try {
      await this.#forceReadPermissionMode(result.sessionId, inherited)
    } catch (error) {
      stored.resumeBeforePrompt = { sessionId: result.sessionId, cwd: params.cwd, mcpServers: filtered.mcpServers, additionalDirectories: filtered.additionalDirectories, systemPrompt: filtered.systemPrompt, _meta: filtered._meta }
      // Use upstream's handle release, as reconfiguration does, retaining the
      // frozen attachment preparation for a guarded resume of this same id.
      await super.closeSession({ sessionId: result.sessionId })
      this.#log(`claude-acp: fork ${result.sessionId} could not enforce its read ceiling; released live query: ${String(error)}`)
    }
    stored.styles = await optionStyles(this, result.sessionId)
    this.#suppliedMcpServers.set(result.sessionId, filtered.mcpServers?.map(server => server.name) ?? [])
    this.#tasks.set(result.sessionId, new TaskRegistry())
    this.#delegations.set(result.sessionId, new DelegationRegistry())
    if (input && staged) this.#attachments.set(result.sessionId, { input, staged })
    return environmentAck(decorateSessionOptions(result, this.sessions[result.sessionId]?.modelInfos ?? [], stored), environmentIn(params._meta))
  }
  async #serializeOptions<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
    const pending = this.#optionChanges.get(sessionId) ?? Promise.resolve()
    const result = pending.then(change, change)
    this.#optionChanges.set(sessionId, result)
    try { return await result }
    finally { if (this.#optionChanges.get(sessionId) === result) this.#optionChanges.delete(sessionId) }
  }
  override setSessionConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    // A picker choice must queue behind a respawn that would restore an older
    // model, even after the replacement query is visible to upstream.
    return this.#serializeOptions(params.sessionId, () => this.#setOption(params))
  }
  /**
   * Gives the adapter underneath the effort this conversation was given, where
   * its own list shows another one.
   *
   * It keeps a chosen effort only when the process was started with it on a
   * model that has it, or when it was set through its own control. A
   * conversation started on a model without levels, or whose effort waited for
   * the first message, ran at the chosen effort while every later list named
   * the one in the person's settings file: a chat started on High said "Extra
   * high". Null when there is nothing to put right.
   */
  async #holdEffort(sessionId: string): Promise<SetSessionConfigOptionResponse | null> {
    const effort = this.#controls.get(sessionId)?.values[EFFORT_OPTION_ID]
    if (!effort || effort === DEFAULT) return null
    const shown = this.sessions[sessionId]?.configOptions.find(option => option.id === EFFORT_OPTION_ID)
    if (shown?.type !== 'select' || shown.currentValue === effort || !shown.options.some(choice => 'value' in choice && choice.value === effort)) return null
    try { return await super.setSessionConfigOption({ sessionId, configId: EFFORT_OPTION_ID, value: effort }) }
    catch (error) {
      this.#log(`claude-acp: could not hold effort for ${sessionId}: ${String(error)}`)
      return null
    }
  }
  async #setOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    if (!CONTROL_IDS.includes(params.configId as typeof CONTROL_IDS[number])) {
      let response = await super.setSessionConfigOption(params)
      const stored = this.#controls.get(params.sessionId)
      if (stored && params.configId === 'mode') delete stored.mode
      if (params.configId === 'model') response = await this.#holdEffort(params.sessionId) ?? response
      if (params.configId === 'model') await this.client.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: 'config_option_update', configOptions: response.configOptions } })
      return decorateSessionOptions(response, this.sessions[params.sessionId]?.modelInfos ?? [], stored)
    }
    const stored = this.#controls.get(params.sessionId)
    if (!stored) throw RequestError.invalidParams(`Session not found: ${params.sessionId}`)
    const value = String(params.value)
    if (params.configId === AUTOCOMPACT_OPTION_ID && !AUTOCOMPACT_CHOICES.some((choice) => choice.value === value)) throw RequestError.invalidParams(`${JSON.stringify(value)} is not an auto-compact window Claude Code takes.`)
    if (params.configId === OUTPUT_STYLE_OPTION_ID && value !== DEFAULT && !stored.styles.includes(value)) throw RequestError.invalidParams(`${JSON.stringify(value)} is not an output style Claude Code reported.`)
    const effort = params.configId === EFFORT_OPTION_ID
      ? this.sessions[params.sessionId]?.configOptions.find((entry): entry is Extract<SessionConfigOption, { type: 'select' }> => entry.id === EFFORT_OPTION_ID && entry.type === 'select')
      : undefined
    if (params.configId === EFFORT_OPTION_ID && !effort?.options.some(choice => 'value' in choice && choice.value === value)) {
      throw RequestError.invalidParams(`${JSON.stringify(value)} is not an effort level Claude Code takes.`)
    }
    if (stored.values[params.configId] !== value || (effort && stored.prompted && value !== DEFAULT && effort.currentValue !== value)) {
      // The one held is chosen again because the process shows another: it waits like any other choice.
      if (stored.values[params.configId] === value) delete stored.spawned[params.configId]
      stored.values[params.configId] = value
      delete stored.refused?.[params.configId]
      this.#writeControls(params.sessionId, stored.values)
      if (!stored.prompted) {
        this.#log(`claude-acp: ${params.configId}=${value} queued for ${params.sessionId} until its first prompt`)
      } else if ((this.#prompting.get(params.sessionId) ?? 0) > 0 || this.#ownTurnRuns(params.sessionId) || this.#runsInBackground(params.sessionId)) {
        this.#log(`claude-acp: ${params.configId}=${value} waits for the next prompt of ${params.sessionId}: it is at work`)
      } else {
        await this.#recreate(params.sessionId, stored)
        stored.spawned = { ...stored.values }
      }
    }
    const session = this.sessions[params.sessionId]
    return decorateSessionOptions({ configOptions: session?.configOptions ?? [] }, session?.modelInfos ?? [], stored)
  }
  /** A command or a sub-agent goes on in this conversation's process, whether or not a turn runs. */
  #runsInBackground(sessionId: string): boolean {
    return this.#tasks.get(sessionId)?.list().some(task => task.state === 'running') === true ||
      this.#delegations.get(sessionId)?.list().some(child => child.state === 'running') === true
  }
  #ownTurnRuns(sessionId: string): boolean {
    return (this as unknown as Partial<ForegroundWork>).runsAutonomousCycle?.(sessionId) === true
  }
  /**
   * Gives the process what was chosen while it worked, in front of a prompt that begins a turn.
   *
   * A new process ends whatever the old one still runs, so it is only for a
   * conversation with nothing in the background. Beside running work the
   * effort and the auto-compact window go in as Claude Code's own commands, as
   * before a first prompt; an output style has no command, and waits.
   *
   * It waits for a prompt, and not for the last task to end: what Claude Code
   * does then is answer that task's report, in a turn it starts itself.
   */
  async #takeUpChoices(sessionId: string, stored: StoredControlsWithRuntime): Promise<void> {
    if (![EFFORT_OPTION_ID, AUTOCOMPACT_OPTION_ID, OUTPUT_STYLE_OPTION_ID].some(id => waits(stored, id))) return
    if (this.#prompting.get(sessionId) !== 1 || this.#ownTurnRuns(sessionId)) return
    if (this.#runsInBackground(sessionId)) await this.#commandChoices(sessionId, stored)
    else {
      await this.#serializeOptions(sessionId, async () => {
        await this.#recreate(sessionId, stored)
        stored.spawned = { ...stored.values }
      })
    }
    await this.#sayOptions(sessionId)
  }
  /** The controls again, as they stand now that a choice was taken up or has begun to wait. */
  async #sayOptions(sessionId: string): Promise<void> {
    const configOptions = this.sessions[sessionId]?.configOptions
    if (configOptions) await this.client.sessionUpdate({ sessionId, update: { sessionUpdate: 'config_option_update', configOptions } })
  }
  async #commandChoices(sessionId: string, stored: StoredControlsWithRuntime): Promise<void> {
    // As they are now: one chosen while the commands go in waits for the next prompt.
    const values = { ...stored.values }
    for (const id of [EFFORT_OPTION_ID, AUTOCOMPACT_OPTION_ID]) {
      const [command] = commandsFor({ [id]: values[id] ?? DEFAULT }, { [id]: stored.spawned[id] ?? DEFAULT })
      if (!command) continue
      try {
        await super.prompt({ sessionId, prompt: [{ type: 'text', text: command }] })
      } catch (error) {
        // The person sent a message, not this: it goes on with the setting as it was.
        this.#log(`claude-acp: ${command} was not taken in ${sessionId}: ${String(error)}`)
        const chosen = values[id] ?? DEFAULT, kept = stored.spawned[id] ?? DEFAULT
        values[id] = kept
        if ((stored.values[id] ?? DEFAULT) !== chosen) continue
        stored.values[id] = kept
        stored.refused = { ...stored.refused, [id]: chosen }
        this.#writeControls(sessionId, stored.values)
      }
    }
    // A style has no command: what the process was started with is still what it writes in.
    stored.spawned = { ...values, [OUTPUT_STYLE_OPTION_ID]: stored.spawned[OUTPUT_STYLE_OPTION_ID] ?? DEFAULT }
    stored.prompted = true
    await this.#serializeOptions(sessionId, () => this.#holdEffort(sessionId))
  }
  override async prompt(params: Parameters<ClaudeAcpAgent['prompt']>[0]): ReturnType<ClaudeAcpAgent['prompt']> {
    const { sessionId } = params
    this.#prompting.set(sessionId, (this.#prompting.get(sessionId) ?? 0) + 1)
    try {
      // A change that is starting the process anew is waited for, or this would find no process and start another.
      const changing = this.#optionChanges.get(sessionId)
      if (changing) await changing.catch(() => {})
      return await this.#prompt(params)
    } finally {
      const left = (this.#prompting.get(sessionId) ?? 1) - 1
      if (left > 0) this.#prompting.set(sessionId, left)
      else this.#prompting.delete(sessionId)
    }
  }
  async #prompt(params: Parameters<ClaudeAcpAgent['prompt']>[0]): ReturnType<ClaudeAcpAgent['prompt']> {
    let stored = this.#controls.get(params.sessionId)
    // Upstream prompt requires a live session. A fork released after a mode
    // failure must pass our read-enforcing resume before any input is queued.
    if (stored?.resumeBeforePrompt) {
      await this.resumeSession(stored.resumeBeforePrompt)
      stored = this.#controls.get(params.sessionId)
    }
    // The CLI process under this conversation died on an earlier turn (the
    // underlying agent evicts the session, or leaves its stream closed). The
    // conversation is not dead: its history is on disk, so a new process is
    // resumed from it and the message goes to that.
    const live = this.sessions[params.sessionId]
    if (live?.creationParams) this.#creation.set(params.sessionId, live.creationParams)
    if (stored && (!live || live.queryClosed)) {
      await this.#reviveOnce(params.sessionId, stored)
      stored = this.#controls.get(params.sessionId)
    } else {
      this.#picks(params.sessionId)
    }
    if (stored?.prompted) await this.#takeUpChoices(params.sessionId, stored)
    else if (stored) {
      await this.#commandChoices(params.sessionId, stored)
      if (waits(stored, OUTPUT_STYLE_OPTION_ID) || stored.refused) await this.#sayOptions(params.sessionId)
    }
    if (stored?.mode) await this.#askAsChosen(params.sessionId, stored, stored.mode)
    let response: Awaited<ReturnType<ClaudeAcpAgent['prompt']>>
    try {
      this.#forgetSignedOut(params.sessionId)
      this.#refusals.delete(params.sessionId)
      this.#refusalWords.delete(params.sessionId)
      this.#wrote.delete(params.sessionId)
      this.#beside.delete(params.sessionId)
      this.#gaveUp.delete(params.sessionId)
      response = await super.prompt(params)
    } catch (error) {
      const gaveUp = this.#takeGivingUp(params.sessionId)
      const explained = await this.#explainProcessDeath(params.sessionId, error)
      // A process that died says so, whatever it had written first. A limit goes with what ran out.
      throw explained === error && gaveUp ? gaveUp : withSpentLimit(explained)
    }
    const gaveUp = this.#takeGivingUp(params.sessionId)
    if (gaveUp && response.stopReason !== 'cancelled') throw gaveUp
    if (response.stopReason === 'cancelled' && this.#signedOut.has(params.sessionId)) throw RequestError.authRequired()
    if (!response.usage) return response
    return {
      ...response,
      _meta: {
        ...((response._meta ?? {}) as Record<string, unknown>),
        harnessdesk: {
          ...(((response._meta as Record<string, unknown> | null | undefined)?.['harnessdesk'] as Record<string, unknown> | undefined) ?? {}),
          inputTokensAreUncached: true,
        },
      },
    }
  }
  async extMethod(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (method === FIRST_TOOL) {
      // Only for the caller this process was handed. A program left from an earlier one keeps that one's,
      // and what this process has or has not asked for says nothing about who started it.
      const own = typeof params['caller'] === 'string' && params['caller'] !== '' && params['caller'] === process.env['HD_GIT_CALLER']
      return { beforeFirstTool: own && this.#firstTool.beforeFirstTool }
    }
    if (method === USAGE_READ) {
      const live = Object.values(this.sessions).flatMap(session => session.query && !session.queryClosed ? [session.query] : [])
      return { limits: await this.#usageReader.read(live, params['refresh'] === true) }
    }
    if (method === SESSION_LOADOUT) {
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : ''
      if (!sessionId || !Object.hasOwn(this.sessions, sessionId)) throw RequestError.invalidParams('A known session id is required.')
      try {
        const usage = await this.sessions[sessionId]!.query.getContextUsage({ detail: 'summary' })
        return {
          ready: true,
          skills: usage.skills?.skillFrontmatter.map(({ name, source, tokens }) => ({ name, source, tokens })) ?? null,
          mcpTools: usage.mcpTools.map(({ name, serverName, tokens, isLoaded }) => ({ name, serverName, tokens, isLoaded })),
          memoryFiles: usage.memoryFiles.map(({ path, type, tokens }) => ({ path, type, tokens })),
          agents: usage.agents.map(({ agentType, source, tokens }) => ({ agentType, source, tokens })),
        }
      } catch (error) {
        return { ready: false, reason: (error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0] }
      }
    }
    if (method === SESSION_SOURCE) {
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : ''
      if (!sessionId) throw RequestError.invalidParams('A session id is required.')
      return { source: sourceOf(sessionId) }
    }
    if (method === SESSION_DELETE) {
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : ''
      if (!sessionId) throw RequestError.invalidParams('A session id is required.')
      if (this.#deletingSessions.has(sessionId)) throw new RequestError(-32603, 'This conversation is already being moved to the Trash.')
      this.#deletingSessions.add(sessionId)
      let removed: readonly string[]
      try {
        await this.#stopWritersForDelete(sessionId)
        removed = trash(sessionFiles(sessionId))
      } catch (error) {
        const detail = (error as NodeJS.ErrnoException).code === 'EXDEV'
          ? 'Its files are on another disk. HarnessDesk kept its copy. Archive hides the conversation.'
          : error instanceof Error ? error.message : String(error)
        throw new RequestError(-32603, `Could not move the conversation to the Trash. ${detail}`)
      } finally {
        this.#deletingSessions.delete(sessionId)
      }
      this.#deletedSessions.add(sessionId)
      this.#controls.delete(sessionId)
      this.#rawToolResults.delete(sessionId)
      this.#tasks.delete(sessionId)
      this.#ownTurns.delete(sessionId)
      this.#delegations.delete(sessionId)
      this.#releaseAttachments(sessionId)
      const poller = this.#outputPollers.get(sessionId)
      if (poller) clearTimeout(poller)
      this.#outputPollers.delete(sessionId)
      this.#writeControls(sessionId, {})
      return { removed, disposition: 'trash' }
    }
    if (method === TASKS_LIST) return { tasks: this.#tasks.get(String(params['sessionId']))?.list() ?? [] }
    if (method === DELEGATION_LIST) {
      const registry = this.#delegations.get(String(params['sessionId']))
      return { delegations: registry?.list() ?? [], delegated: registry?.totals() ?? null }
    }
    if (method === TASKS_STOP) {
      const sessionId = String(params['sessionId'] ?? '')
      const taskId = String(params['taskId'] ?? '')
      const registry = this.#tasks.get(sessionId)
      if (!registry?.list().some((task) => task.id === taskId && task.state === 'running')) {
        this.#log(`claude-acp: task stop refused ${sessionId} ${taskId} ${JSON.stringify(registry?.list() ?? [])}`)
        return { stopped: false }
      }
      try {
        await this.sessions[sessionId]?.query.stopTask(taskId)
        registry.markStopped(taskId)
        await this.client.extNotification?.(TASKS_NOTIFICATION, { sessionId, tasks: registry.list() })
        return { stopped: true }
      } catch (error) {
        this.#log(`claude-acp: failed to stop task ${taskId}: ${String(error)}`)
        return { stopped: false }
      }
    }
    if (method === TASKS_CLEAR) {
      const sessionId = String(params['sessionId'] ?? '')
      const registry = this.#tasks.get(sessionId)
      if (registry?.clearFinished()) await this.client.extNotification?.(TASKS_NOTIFICATION, { sessionId, tasks: registry.list() })
      return { cleared: true }
    }
    if (method === ATTACHMENT_RECEIPT) {
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : ''
      const key = typeof params['key'] === 'string' ? params['key'] : ''
      const prepared = this.#attachments.get(sessionId)
      // The client never accepts a receipt it did not ask for and never
      // trusts a key that does not match what it prepared — enforced on its
      // own side too, but this bridge never answers for a session/key pair
      // it does not itself recognize as the one it was actually prepared
      // with, host-side re-validation or not.
      if (!prepared || prepared.input.key !== key) throw RequestError.invalidParams(`No prepared attachment input matches session ${sessionId} and its key.`)
      const query = this.sessions[sessionId]?.query as
        | { supportedCommands(): Promise<readonly { readonly name: string }[]>; mcpServerStatus(): Promise<readonly { readonly name: string; readonly status: string }[]> }
        | undefined
      if (!query) throw RequestError.invalidParams(`Session not found: ${sessionId}`)
      const receipt = await attachmentReceipt(prepared.input, prepared.staged, query)
      return { key: receipt.key, loaded: receipt.loaded, refused: receipt.refused }
    }
    throw RequestError.methodNotFound(method)
  }

  #pollTaskOutput(sessionId: string): void {
    if (this.#deletedSessions.has(sessionId) || this.#outputPollers.has(sessionId)) return
    const retries = (process.env['CLAUDE_ACP_TASK_OUTPUT_RETRIES_MS'] ?? '250,500,1000,2000,4000,8000').split(',').map(Number).filter((value) => Number.isFinite(value) && value >= 0)
    // Retry clocks belong to finished tasks, never to a session's running
    // time: a server may be quiet for hours before its first line appears.
    const waiting = new Map<string, { attempt: number; at: number }>()
    const poll = (): void => {
      this.#outputPollers.delete(sessionId)
      if (this.#deletedSessions.has(sessionId)) return
      const registry = this.#tasks.get(sessionId)
      if (!registry) return
      const running = new Set(registry.list().filter(task => task.state === 'running').map(task => task.id))
      let changed = false
      for (const entry of registry.awaitingOutput()) {
        const retry = waiting.get(entry.id)
        if (!running.has(entry.id) && retry && retry.at > Date.now()) continue
        const output = readTaskOutput(entry.outputFile)
        // A log created before its first byte is not "no output" yet: while
        // the task runs, an empty snapshot leaves the running placeholder.
        if (output && (output.text.length > 0 || output.truncated || !running.has(entry.id))) {
          changed = registry.attachOutput(entry.id, output.text, output.truncated) || changed
          waiting.delete(entry.id)
        } else if (!running.has(entry.id)) {
          const attempt = retry?.attempt ?? 0
          if (attempt >= retries.length) {
            changed = registry.markOutputMissing(entry.id) || changed
            waiting.delete(entry.id)
          } else {
            waiting.set(entry.id, { attempt: attempt + 1, at: Date.now() + retries[attempt]! })
          }
        }
      }
      if (changed) void this.client.extNotification?.(TASKS_NOTIFICATION, { sessionId, tasks: registry.list() })
      const pending = registry.awaitingOutput()
      if (pending.length === 0) return
      // Wake at least once a second so a newly announced running task never
      // inherits another task's long completion backoff.
      const delay = Math.min(1000, ...pending.map(entry => running.has(entry.id) ? 1000 : Math.max(0, (waiting.get(entry.id)?.at ?? Date.now()) - Date.now())))
      this.#outputPollers.set(sessionId, setTimeout(poll, delay).unref())
    }
    poll()
  }

  /**
   * A turn that ended because the CLI process was killed or crashed says so
   * in one line, and what happens next, instead of the underlying agent's
   * "Internal error ... start a new session". The turn's background work died
   * with its process, so what still read "running" reads as stopped.
   */
  async #explainProcessDeath(sessionId: string, error: unknown): Promise<unknown> {
    const text = `${error instanceof Error ? error.message : String(error)} ${JSON.stringify((error as { data?: unknown } | null)?.data ?? '')}`
    if (!/process (?:exited|died)|session (?:has )?ended|not found/i.test(text) || !this.#controls.has(sessionId)) return error
    const live = this.sessions[sessionId]
    if (live && !live.queryClosed) return error
    await this.#stopBackground(sessionId)
    return new RequestError(-32603, 'Claude Code stopped unexpectedly, so this turn did not finish. Send a message to continue in this conversation.')
  }

  /** The model and permission mode a conversation has now, remembered so a later respawn can put them back. */
  #picks(sessionId: string): { model?: string; mode?: string } {
    const live = this.sessions[sessionId]
    if (!live) return this.#lastPicks.get(sessionId) ?? {}
    const model = live.configOptions.find(option => option.id === 'model')
    const picks = {
      ...(model?.type === 'select' ? { model: model.currentValue } : {}),
      ...(live.modes?.currentModeId ? { mode: this.#controls.get(sessionId)?.mode ?? live.modes.currentModeId } : {}),
    }
    this.#lastPicks.set(sessionId, picks)
    return picks
  }

  /**
   * After a respawn: the read ceiling, then what the person had picked. A
   * resume reads the model and mode of the last turn in the transcript, which
   * a picker change can be newer than, so the live choice is put back through
   * ACP — unless the new process offers no such model, or the read ceiling
   * forbids the mode.
   */
  async #restorePicks(sessionId: string, stored: StoredControlsWithRuntime, picks: { model?: string; mode?: string }): Promise<void> {
    try {
      await this.#forceReadPermissionMode(sessionId, stored.values)
    } catch (error) {
      // A respawned query that failed enforcement must not outlive the
      // failure: left open, the next send would find a live session, skip
      // revival and prompt a query the read ceiling never reached. Closed,
      // that send revives again and enforcement is tried again.
      if (this.sessions[sessionId]) await super.closeSession({ sessionId })
      throw error
    }
    const resumed = this.sessions[sessionId]
    if (!resumed) return
    // Under the read ceiling the query was just set to default, which the
    // session's own record of its mode has not caught up with: compare with
    // what the query is in, not with that record.
    const inMode = stored.values['ceiling'] === 'read' ? 'default' : resumed.modes?.currentModeId
    if (picks.mode && inMode !== picks.mode && readCeilingAllowsMode(stored.values['ceiling'], picks.mode)) {
      if (await this.#putMode(sessionId, picks.mode, inMode)) delete stored.mode
      else stored.mode = picks.mode
    } else delete stored.mode
    const resumedModel = resumed.configOptions.find(option => option.id === 'model')
    if (picks.model && resumedModel?.type === 'select' && picks.model !== resumedModel.currentValue) {
      if (resumedModel.options.some(choice => 'value' in choice && choice.value === picks.model)) {
        try { await super.setSessionConfigOption({ sessionId, configId: 'model', value: picks.model }) }
        catch (error) { this.#log(`claude-acp: could not restore model for ${sessionId}: ${String(error)}`) }
        await this.#holdEffort(sessionId)
      }
      await this.client.sessionUpdate({ sessionId, update: { sessionUpdate: 'config_option_update', configOptions: resumed.configOptions } })
    }
    this.#picks(sessionId)
  }

  /**
   * The mode a new process would not take, once more before a message. The message does not go out on a wider one: it is
   * refused, and the process stays, so that the next message tries again or another mode can be chosen.
   */
  async #askAsChosen(sessionId: string, stored: StoredControlsWithRuntime, mode: string): Promise<void> {
    if (await this.#putMode(sessionId, mode)) { delete stored.mode; return }
    const shown = this.sessions[sessionId]?.configOptions.find(option => option.id === 'mode')
    const name = shown?.type === 'select' ? shown.options.flatMap(choice => 'value' in choice && choice.value === mode ? [choice.name] : [])[0] : undefined
    throw new RequestError(-32603, `Claude Code did not go back to ${name ?? 'the mode you chose'}, so your message was not sent. Send it again, or choose another mode.`)
  }

  /** Puts the process on a mode, and says whether it now asks at least as much. `inMode` is where it stood, when that is known. */
  async #putMode(sessionId: string, mode: string, inMode?: string): Promise<boolean> {
    try { await super.setSessionMode({ sessionId, modeId: mode }) }
    catch (error) {
      this.#log(`claude-acp: could not restore permission mode for ${sessionId}: ${String(error)}`)
      return asksAtLeast(inMode, mode)
    }
    return asksAtLeast(this.sessions[sessionId]?.modes?.currentModeId, mode)
  }

  /** One resume for however many sends find the process gone. */
  #reviveOnce(sessionId: string, stored: StoredControlsWithRuntime): Promise<void> {
    const pending = this.#reviving.get(sessionId)
    if (pending) return pending
    const resumed = this.#revive(sessionId, stored).finally(() => { this.#reviving.delete(sessionId) })
    this.#reviving.set(sessionId, resumed)
    return resumed
  }

  /** A fresh CLI process for a conversation whose last one is gone, resumed from its saved history. */
  async #revive(sessionId: string, stored: StoredControlsWithRuntime): Promise<void> {
    const creation = this.#creation.get(sessionId)
    const picks = this.#picks(sessionId)
    if (this.sessions[sessionId]) await super.closeSession({ sessionId })
    await this.#stopBackground(sessionId)
    const frozenClaudeCode = (stored.meta?.['claudeCode'] as Record<string, unknown> | undefined) ?? {}
    const frozenOptions = (frozenClaudeCode['options'] as Record<string, unknown> | undefined) ?? {}
    await super.resumeSession({
      sessionId,
      cwd: stored.cwd ?? creation?.cwd,
      ...(creation?.mcpServers ? { mcpServers: creation.mcpServers } : {}),
      _meta: await this.#spawnOptions({ ...(stored.meta ?? {}), claudeCode: { ...frozenClaudeCode, options: { ...frozenOptions, resume: sessionId } } }, stored.values, stored.cwd, sessionId),
    })
    await this.#restorePicks(sessionId, stored, picks)
    stored.spawned = { ...stored.values }
    stored.styles = await optionStyles(this, sessionId)
  }

  async #recreate(sessionId: string, stored: StoredControlsWithRuntime): Promise<void> {
    const session = this.sessions[sessionId]
    if (!session) throw RequestError.invalidParams(`Session not found: ${sessionId}`)
    const creation = session.creationParams
    const picks = this.#picks(sessionId)
    await super.closeSession({ sessionId })
    // `resume: sessionId` is added to whatever `claudeCode.options` already
    // held — never in its place. Phase 12's own fields (`skills`, `plugins`,
    // `settingSources`, `strictMcpConfig`) live in exactly that object, set
    // once at create/load time and never re-derived from the Agent's current
    // file here: a reconfigure or a resume reapplies the same frozen filter,
    // it does not ask this Agent what it wishes for today.
    const frozenClaudeCode = (stored.meta?.['claudeCode'] as Record<string, unknown> | undefined) ?? {}
    const frozenOptions = (frozenClaudeCode['options'] as Record<string, unknown> | undefined) ?? {}
    await super.resumeSession({
      sessionId,
      cwd: stored.cwd,
      ...(creation?.mcpServers ? { mcpServers: creation.mcpServers } : {}),
      _meta: await this.#spawnOptions({ ...(stored.meta ?? {}), claudeCode: { ...frozenClaudeCode, options: { ...frozenOptions, resume: sessionId } } }, stored.values, stored.cwd, sessionId),
    })
    await this.#restorePicks(sessionId, stored, picks)
    const current = this.#controls.get(sessionId)
    if (current) {
      current.styles = await optionStyles(this, sessionId)
      this.#controls.set(sessionId, current)
    }
  }

  async #forceReadPermissionMode(sessionId: string, values: Record<string, string>): Promise<void> {
    if (values['ceiling'] !== 'read') return
    const query = this.sessions[sessionId]?.query as { setPermissionMode?: (mode: string) => Promise<void> } | undefined
    if (query?.setPermissionMode) await query.setPermissionMode('default')
  }

  /**
   * The stored sessions, without a summary the agent wrote of its own history,
   * or the last thing asked, for a name. See `withRealTitles`, `nameOfStored`.
   */
  override async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const response = await super.listSessions(params)
    const named = response.sessions.map((row) => row.title ? { ...row, title: nameOfStored(row.title, transcriptPath(row.cwd, row.sessionId)) } : row)
    return { ...response, sessions: withRealTitles(named, (row) => firstPromptOf(transcriptPath(row.cwd, row.sessionId))) }
  }

  async #replayStored(sessionId: string, entries: readonly Record<string, unknown>[], noticed: Set<string>, own: readonly StoredOwnTurn[]): Promise<void> {
    const send = async (update: SessionNotification['update']): Promise<void> => this.client.sessionUpdate({ sessionId, update })
    for (const entry of entries) {
      const message = entry.message as { role?: string; content?: unknown } | undefined
      const content = message?.content
      if (entry.type === 'user') {
        const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
        for (const block of blocks) {
          const text = typeof block === 'string' ? block : (block as { type?: string; text?: unknown })?.type === 'text' ? String((block as { text: unknown }).text) : ''
          if (text) {
            const replay = classifyReplayed(text, storedKindOf(entry))
            const echo = replay?.kind === 'notice' && replay.echo === true
            if (replay && !(echo && noticed.has(replay.text))) {
              if (echo) noticed.add(replay.text)
              await send({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: replay.text }, ...(replay.kind === 'notice' ? { _meta: own.some((turn) => turn.entries.has(entry)) ? OWN_TURN_NOTICE : { harnessdesk: { notice: true } } } : {}) })
            }
          }
          const toolResult = typeof block === 'object' && block !== null && (block as { type?: string }).type === 'tool_result' ? block as { tool_use_id?: string; content?: unknown } : null
          if (toolResult?.tool_use_id) {
            const result = Array.isArray(toolResult.content) ? toolResult.content.map((item) => safeBlock(item)) : [{ type: 'text', text: String(toolResult.content ?? '') }]
            await send({ sessionUpdate: 'tool_call_update', toolCallId: toolResult.tool_use_id, status: 'completed', content: result.map((item) => ({ type: 'content', content: item })) as never })
          }
        }
      } else if (entry.type === 'assistant' && Array.isArray(content) && !isFiller(entry)) {
        for (const block of content) {
          const value = block as { type?: string; id?: string; name?: string; input?: unknown; text?: string }
          if (value.type === 'tool_use' && value.id) {
            await send({ sessionUpdate: 'tool_call', toolCallId: value.id, title: value.name ?? 'tool', kind: 'other', status: 'in_progress', rawInput: value.input })
          } else if (value.type === 'text' && typeof value.text === 'string') {
            await send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value.text } })
          }
        }
      }
    }
  }
  static serve(options: HarnessDeskClaudeAgentOptions = {}): void {
    const stream = ndJsonStream(nodeToWebWritable(process.stdout), nodeToWebReadable(process.stdin))
    // Upstream registers the v1 methods, capabilities and connection-scoped
    // MCP transport together. Its handlers dispatch through this subclass.
    let agent: HarnessDeskClaudeAgent
    const manager = new ManagerDoor(() => ({ ...process.env, ...SESSION_ENV }))
    const app = v1AgentApp(undefined, undefined, (client, mcp) => {
      agent = new HarnessDeskClaudeAgent(client, options, mcp)
      return agent
    })
      .onRequest(SESSION_SOURCE, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(SESSION_SOURCE, ctx.params))
      .onRequest(SESSION_LOADOUT, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(SESSION_LOADOUT, ctx.params))
      .onRequest(SESSION_DELETE, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(SESSION_DELETE, ctx.params))
      .onRequest(TASKS_LIST, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(TASKS_LIST, ctx.params))
      .onRequest(USAGE_READ, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(USAGE_READ, ctx.params))
      .onRequest(FIRST_TOOL, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(FIRST_TOOL, ctx.params))
      .onRequest(TASKS_STOP, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(TASKS_STOP, ctx.params))
      .onRequest(TASKS_CLEAR, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(TASKS_CLEAR, ctx.params))
      .onRequest(DELEGATION_LIST, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(DELEGATION_LIST, ctx.params))
      .onRequest(ATTACHMENT_RECEIPT, (params: unknown) => params as Record<string, unknown>, (ctx) => agent.extMethod(ATTACHMENT_RECEIPT, ctx.params))
      .onRequest(MANAGER_OPEN, (params: unknown) => params as Record<string, unknown>, (ctx) => manager.open(ctx.params, ctx.client))
      .onRequest(MANAGER_TURN, (params: unknown) => params as Record<string, unknown>, (ctx) => manager.turn(ctx.params))
      .connect(stream)
    void app.closed.then(() => Promise.all([agent?.dispose(), manager.close()])).catch((error: unknown) => {
      const log = options.log ?? console.error
      log(`claude-acp: connection closed with an error: ${String(error)}`)
    })
  }
  #readControls(sessionId: string): Record<string, string> {
    try {
      const value = JSON.parse(readFileSync(join(this.#stateDir, 'options.json'), 'utf8')) as unknown
      const entry = value && typeof value === 'object' ? (value as Record<string, unknown>)[sessionId] : undefined
      return typeof entry === 'object' && entry !== null ? { ...(entry as Record<string, string>) } : {}
    } catch {
      try {
        const value = JSON.parse(readFileSync(join(this.#stateDir, 'efforts.json'), 'utf8')) as unknown
        const entry = value && typeof value === 'object' ? (value as Record<string, unknown>)[sessionId] : undefined
        return typeof entry === 'object' && entry !== null ? { ...(entry as Record<string, string>) } : {}
      } catch { return {} }
    }
  }
  #writeControls(sessionId: string, values: Record<string, string>): void {
    try {
      const path = join(this.#stateDir, 'options.json')
      let all: Record<string, Record<string, string>> = {}
      try { all = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, string>> } catch { all = {} }
      if (Object.keys(values).length === 0) delete all[sessionId]
      else all[sessionId] = values
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      chmodSync(dirname(path), 0o700)
      // Every bridge on this computer shares the file. One that read it half
      // written took it for empty, and wrote that back over every other chat's.
      const next = `${path}.${process.pid}.tmp`
      writeFileSync(next, JSON.stringify(all, null, 2))
      renameSync(next, path)
      if (values.effort) writeFileSync(join(this.#stateDir, 'efforts.json'), JSON.stringify({ [sessionId]: { effort: values.effort } }, null, 2))
    } catch (error) { this.#log(`claude-acp: could not persist options: ${error instanceof Error ? error.message : String(error)}`) }
  }
}
