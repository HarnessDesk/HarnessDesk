import {
  LEAD_MESSAGE_PREFIX, isAgentMessageSource, isLeadMessageSource, leadMessageKey, leadMessageWords, splitContextContent, wrapContext,
} from './context-envelope'
import {
  AGENT_WORD_NOTICE, NOT_RUN_BESIDE_DECLINE, QUEUED_SEND_UNCONFIRMED, SERVER_PERMISSION_ENDED, WALKTHROUGH_CONTEXT, WALKTHROUGH_REQUEST,
  carryOnMarker, emptySearchResult, networkDestination, searchFoundNothing, splitSessionKey, transcriptToolTitle,
  type AgentItem, type CarryOnItem, type CommandItem, type FileChange, type FileChangeItem, type ForgeReference, type ImageItem, type ItemStatus,
  type NoticeItem, type PublicationItem, type ReasoningItem, type ReviewItem, type SessionKey, type SubagentItem, type ToolCallItem,
  type ToolResultContent, type UserMessageItem, type WebSearchItem,
} from '@harnessdesk/protocol'

import { exitLine, publicationVerb, stateTone } from '../design'
import { COLLAPSE_AFTER, countFileChange, diffLines, diffSign, moreLines, presentedLines, wholeFileOf, type WholeFile } from '../editor'
import type { AppSnapshot } from '../state/snapshot'
import { stripAnsi } from './ansi'
import { appAction } from './app-actions'
import { instant } from './clock'
import { formatTokensWithFloor } from './context-usage'
import {
  PATH_KEYS, SHELL_TOOLS, describedTitle, isInspectionVerb, isSilentReasoning, reasoningBody, reasoningHeadline,
  shellCommandOf as toolCallCommandOf, toolCallVerb, type ToolCallVerb,
} from './group-items'
import { editOf } from './handoff'
import { drawsAsImage, isRenderableImageUrl, unshownImage } from './images'
import { clockFormat, formatReset } from './limits'
import { markdownWords } from './markdown-words'
import { surfaceFor } from './notice-policy'
import { deskToolOf } from './plugin-panels'
import { folderShown } from './projects'
import { sanitizeText } from './sanitize'
import { findTodos, planOf, type Todo } from './todos'
import { bareToolName, shellCommandOf, shortestUniquePathLabels, toolSentence, toolSentences, wireNameOf, type ToolSentenceDetail } from './tool-names'
import { readableJson, readToolResult, resultPartsToDraw } from './tool-result'
import { activityLabel, effectiveItemStatus } from './turn-view'

/**
 * What every item of a transcript says.
 *
 * One function for each kind, and it is the only place its words are made.
 * `components/Items.tsx` draws what these functions return, and a find in the
 * conversation reads it from them (`lib/turn-words.ts`). A long chat keeps most
 * of its turns out of sight, so the count cannot come from the screen. While it
 * had a reading of its own, it counted a path the row shortens and missed an
 * error the row prints.
 *
 * `itemWords` at the end lists them: a kind that is missing there does not compile.
 */

/** What stands around an item and changes how it is said. */
export interface ItemScope {
  /** The desk it is read on: its agents' names, its home folder, which notes are shown. */
  readonly desk: AppSnapshot
  /** The conversation's folder; a path in it is shown without it. */
  readonly root?: string
  readonly chat?: SessionKey | null
  /** The messages the Lead sent this chat, as the host recorded them. */
  readonly leadSent?: ReadonlySet<string>
  /** The short names of the files the turn's steps speak of. */
  readonly labels?: ReadonlyMap<string, string> | null
  /** The steps the person's Stop cut. */
  readonly stopped?: ReadonlySet<string>
  /** When the turn began, for a message that does not carry its own time. */
  readonly sentAt?: number
  readonly readOnly?: boolean
}

/** What only a step under way can be: waiting for an answer, or named by the strip under the chat. */
export interface StepNow { readonly waiting?: boolean; readonly stripped?: boolean }

// ------------------------------------------------------------------- paths

/**
 * Absolute paths are mostly the user's home directory repeated on every row.
 * Showing them relative to the session's working directory is both shorter and
 * closer to how people talk about their own files.
 */
export const relativeTo = (path: string, root: string | undefined): string => {
  if (!root) return path
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/** A path argument shared by the adapters' read, search, and edit tools. */
const pathArgument = (args: unknown): string | null => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const record = args as Record<string, unknown>
  return (
    PATH_KEYS.map((key) => record[key]).find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    ) ?? null
  )
}

/** A file path named by one step, when the row can speak about one file. */
const filePathOf = (item: AgentItem): string | null => {
  if (item.type === 'fileChange') {
    return item.changes.length === 1 ? (item.changes[0]?.path ?? null) : null
  }
  if (item.type === 'command') {
    const action = item.actions.length === 1 ? item.actions[0] : undefined
    return action?.type === 'read' ? action.path : null
  }
  if (item.type !== 'toolCall') return null
  const verb = toolCallVerb(item)
  return verb === 'read' || verb === 'fileChange' ? pathArgument(item.args) : null
}

/** File labels shared by every step in one turn, including folded groups. */
export const pathLabels = (items: readonly AgentItem[], root: string | undefined): ReadonlyMap<string, string> =>
  shortestUniquePathLabels(items.flatMap((item) => {
    const path = filePathOf(item)
    return path ? [relativeTo(path, root)] : []
  }))

const fileLabel = (path: string, { root, labels }: ItemScope): string => {
  const relative = relativeTo(path, root)
  return labels?.get(relative) ?? shortestUniquePathLabels([relative]).get(relative) ?? relative
}

// -------------------------------------------------------------------- rows

/**
 * How long a step took, when that is worth a glance. Sub-second steps — and
 * the `0ms` some backends report for anything they did not time — say nothing
 * a person would act on, so they stay out of the row.
 */
const stepDuration = (ms: number | undefined): string | null => {
  if (ms === undefined || ms === null || ms < 1000) return null
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}m`
}

/** One thing an opened step shows, in the order it shows them. */
export type StepPart =
  /** The tool's name as a permission rule names it. */
  | { readonly kind: 'wire'; readonly text: string }
  | { readonly kind: 'code'; readonly command?: string; readonly output?: string; readonly exitCode?: number | null; readonly unfolded?: boolean }
  | { readonly kind: 'diff'; readonly diff: string; readonly whole?: WholeFile }
  | { readonly kind: 'files'; readonly changes: readonly FileChange[] }
  | { readonly kind: 'arguments'; readonly rows: readonly (readonly [name: string, value: string])[] }
  | { readonly kind: 'exchange'; readonly rows: readonly (readonly [name: string, value: string])[] }
  | { readonly kind: 'plan'; readonly todos: readonly Todo[] }
  | { readonly kind: 'note'; readonly text: string; readonly quiet?: boolean }
  | { readonly kind: 'image'; readonly url: string; readonly mimeType?: string }
  | { readonly kind: 'picture'; readonly id: string }
  | { readonly kind: 'pictureLink'; readonly id: string; readonly name: string }
  | { readonly kind: 'paragraphs'; readonly texts: readonly string[] }
  | { readonly kind: 'markdown'; readonly text: string; readonly document?: boolean }
  | { readonly kind: 'members'; readonly members: readonly SubagentMember[] }

/** A step's row: its line, and what opens under it. */
export interface StepRow {
  readonly title: string
  /** The one telling argument, beside a title that has no object of its own. */
  readonly aside?: string | null
  readonly hover?: string
  /** The person ran it, not the agent. */
  readonly yours?: boolean
  readonly noMatches?: boolean
  readonly counts?: { readonly added: number; readonly removed: number } | null
  /** How long it took, or what it ran on and used. */
  readonly facts?: string | null
  readonly status?: ItemStatus
  readonly stopped?: boolean
  readonly body: readonly StepPart[]
}

export const YOURS = 'You', NO_MATCHES = 'No matches'

/** How a step ended, in a word; a step that went well has none. */
export const statusWord = (status: ItemStatus | undefined, stopped: boolean | undefined): string | null =>
  stopped ? 'Stopped' : status === 'failed' ? 'failed' : status === 'declined' ? 'Declined' : null

export const commandRow = (item: CommandItem, at: ItemScope, { waiting = false, stripped = false }: StepNow = {}): StepRow => {
  const said = describeCommand(item, at)
  const folder = folderShown(item.cwd, at.desk.home, item.cwd)
  const listing = item.actions.length === 1 && item.actions[0]?.type === 'listFiles'
  // A command the person declined never ran, so it never reads "Ran …" (#2440).
  const stopped = at.stopped?.has(item.id) ?? false
  const noMatches = !stopped && searchFoundNothing(item)
  const status = effectiveItemStatus(item)
  const title = stopped ? shellCommandOf(item.command)
    : waiting ? `Waiting for approval · ${listing ? `List files in ${folder}` : shellCommandOf(item.command)}`
    : item.status === 'declined' && item.output?.trim() === NOT_RUN_BESIDE_DECLINE ? `Not run: ${shellCommandOf(item.command)}`
    : item.status === 'declined' ? `Declined ${listing ? `to list files in ${folder}` : shellCommandOf(item.command)}`
    : listing ? `${status === 'completed' ? 'Listed' : status === 'failed' ? 'Could not list' : 'Listing'} files in ${folder}`
      : stripped ? 'Running a command'
      : item.status === 'inProgress' ? activityLabel(item) : said.sentence
  const output = item.output ? stripAnsi(item.output) : item.status === 'inProgress' ? '' : item.status === 'declined' ? '(not run)' : '(no output)'
  // The test runner prints its assertion details after the counts. Put that
  // section first on an open failure card and retain the whole report.
  const failureHeading = !stopped && !noMatches && status === 'failed' ? /^[✖ℹi]\uFE0F? failing tests:[ \t]*$/m.exec(output) : null
  const report = failureHeading && output.slice(failureHeading.index + failureHeading[0].length).trim()
    ? `${output.slice(failureHeading.index).trimEnd()}\n\n${output.slice(0, failureHeading.index).trimEnd()}`.trimEnd()
    : null
  return {
    title,
    ...(said.path === undefined ? {} : { hover: said.path }),
    yours: item.origin === 'user',
    noMatches,
    facts: stepDuration(item.durationMs),
    ...(waiting || noMatches || item.status === 'declined' ? {} : { status }),
    stopped,
    body: [{
      kind: 'code',
      ...(stripped ? {} : { command: shellCommandOf(item.command) }),
      output: noMatches && !item.output ? NO_MATCHES : report ?? output,
      unfolded: report !== null,
      ...(stopped || noMatches ? {} : { exitCode: item.exitCode }),
    }],
  }
}

/** A command's transcript sentence and the path disclosed on hover. */
const describeCommand = (item: CommandItem, at: ItemScope): { readonly sentence: string; readonly path?: string } => {
  const { root } = at
  if (item.startedInBackground) return { sentence: `Started ${shellCommandOf(item.command)} in the background` }
  const first = item.actions[0]
  const ran = () => toolSentence('command', NO_SENTENCES, { kind: 'command', command: shellCommandOf(item.command) })
  if (!first || item.actions.length !== 1) return { sentence: ran() }
  switch (first.type) {
    case 'read':
      return {
        sentence: toolSentence('read', NO_SENTENCES, { kind: 'read', target: fileLabel(first.path, at) }),
        path: relativeTo(first.path, root),
      }
    case 'listFiles':
      return {
        sentence: toolSentence('list', NO_SENTENCES, { kind: 'list', ...(first.path ? { target: relativeTo(first.path, root) } : {}) }),
        ...(first.path ? { path: relativeTo(first.path, root) } : {}),
      }
    case 'search':
      return {
        sentence: first.query
          ? toolSentence('search', NO_SENTENCES, { kind: 'search', pattern: first.query, ...(first.path ? { folder: relativeTo(first.path, root) } : {}) })
          : toolSentence('search', NO_SENTENCES),
        ...(first.path ? { path: relativeTo(first.path, root) } : {}),
      }
    case 'unknown':
      return { sentence: ran() }
  }
}
const NO_SENTENCES = new Map<string, string>()

export const fileChangeRow = (item: FileChangeItem, at: ItemScope, { waiting = false }: StepNow = {}): StepRow => {
  const totals = item.changes.reduce((sum, change) => {
    const counts = countFileChange(change)
    return { added: sum.added + counts.added, removed: sum.removed + counts.removed }
  }, { added: 0, removed: 0 })
  const only = item.changes.length === 1 ? item.changes[0] : undefined
  const created = createsFiles(item)
  // A change that names no path is still one the agent reported, so it keeps
  // its row — but never as "0 files" (`ItemView` drops one still in flight).
  const target = only ? fileLabel(only.path, at) : item.changes.length === 0 ? 'files' : `${item.changes.length} files`
  // Counts are shown once there are some: a write still in flight has none
  // yet, and "+0 −0" beside its spinner read as a write of nothing.
  const counted = item.changes.length > 0 && !(item.status === 'inProgress' && totals.added === 0 && totals.removed === 0)
  const action = `${created ? 'create' : 'edit'} ${target}`
  const verb = created ? 'write' : 'edit'
  return {
    title: waiting ? `Wants to ${action}` : item.status === 'declined' ? `Declined to ${action}` : toolSentence(verb, NO_SENTENCES, { kind: verb, target }),
    ...(only ? { hover: relativeTo(only.path, at.root) } : {}),
    counts: waiting || item.status === 'declined' || !counted ? null : totals,
    ...(waiting ? {} : { status: item.status }),
    stopped: at.stopped?.has(item.id) ?? false,
    body: [only ? { kind: 'diff', diff: only.diff, whole: wholeFileOf(only.kind.type) } : { kind: 'files', changes: item.changes }],
  }
}
/** Whether every file of a change is a new one. */
export const createsFiles = (item: FileChangeItem): boolean => item.changes.length > 0 && item.changes.every((change) => change.kind.type === 'add')

/**
 * A unified diff hiding inside a tool result, wherever the vendor nested it.
 * Only named keys are trusted — a string that merely looks diff-ish is not
 * one — so an agent's structured edit result renders as a real diff instead
 * of JSON with escaped newlines.
 */
const findDiff = (value: unknown): string | null => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findDiff(entry)
      if (found) return found
    }
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  for (const key of ['diffString', 'unifiedDiff', 'diff', 'patch']) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.includes('\n')) return candidate
  }
  for (const entry of Object.values(record)) {
    const found = findDiff(entry)
    if (found) return found
  }
  return null
}

/** The one argument worth showing beside a call's title, shortened to the repo. */
const headlineArg = (args: unknown, root: string | undefined): string | null => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const record = args as Record<string, unknown>
  for (const key of ['file_path', 'path', 'filePath', 'command', 'query', 'url', 'pattern']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      const shown = relativeTo(value, root)
      return shown.length > 64 ? `${shown.slice(0, 61)}…` : shown
    }
  }
  return null
}

/**
 * Arguments as labelled values, not a JSON dump. Structure stays visible for
 * nested values, but the common case — a path, a command, a flag — reads as
 * a sentence fragment rather than syntax.
 */
const argumentParts = (args: unknown, root: string | undefined): readonly StepPart[] => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return args === null || args === undefined ? [] : [{ kind: 'code', output: JSON.stringify(args, null, 2) }]
  }
  // The same test the receipt and the grouping use for "is a plan write".
  // `planOf` answers `null` for "not a plan" and `[]` for "a plan write with
  // nothing left in it" — an all-cancelled or explicitly cleared plan — and
  // an empty array is truthy in JS, so a plain `if (argTodos)` opened a
  // Checklist card with no rows in it for exactly that call.
  const todos = planOf(args)
  if (todos !== null) return [todos.length > 0 ? { kind: 'plan', todos } : { kind: 'note', text: 'Cleared the plan.', quiet: true }]
  const entries = Object.entries(args as Record<string, unknown>)
  if (entries.length === 0) return []
  return [{ kind: 'arguments', rows: entries.map(([key, value]) => [key, typeof value === 'string' ? relativeTo(value, root) : JSON.stringify(value, null, 1) ?? ''] as const) }]
}

/**
 * One part of a tool's result, drawn the way its shape earns: text and image
 * parts are already what a top-level result carries, so a content array
 * found inside a `json` part recurses through this same function rather
 * than a second copy of the same two cases.
 *
 * The recognition itself — which runtime's envelope this is — is
 * `readToolResult`'s job, kept free of rendering so it can be run straight
 * over stored transcripts. This function only decides how each kind draws.
 * A part with nothing in it draws nothing: an empty plate under a step reads
 * as output that failed to load, when there was simply none.
 */
const resultParts = (part: ToolResultContent, hasImage: boolean): readonly StepPart[] => {
  if (part.type === 'text' || (part.type === 'json' && typeof part.value === 'string')) {
    const text = part.type === 'text' ? part.text : String(part.value)
    if (text.trim() === '') return []
    const saved = /^Saved picture ([a-f0-9]{64}-[a-f0-9-]{36}) ([A-Za-z0-9_-]{1,64}) [^\n]+$/.exec(text)
    if (saved) return [hasImage ? { kind: 'pictureLink', id: saved[1]!, name: saved[2]! } : { kind: 'picture', id: saved[1]! }]
    return [{ kind: 'code', output: stripAnsi(text) }]
  }
  // An <img> only for what one can draw: a PDF in one was a broken image
  // (#79), and so was a link that declares a PDF (review, round 1).
  // Anything else is named, with its type and size.
  if (part.type === 'image') return [{ kind: 'image', url: part.url, ...(part.mimeType === undefined ? {} : { mimeType: part.mimeType }) }]
  const reading = readToolResult(part.value)
  // Some runtimes (Claude Code's Agent tool among them) answer a call with
  // an MCP content array rather than the plain value the call produced.
  // Unwrapped, its blocks draw exactly as a top-level result would; still
  // wrapped, a person sees the array's own `"type": "text"` punctuation.
  if (reading.kind === 'blocks') {
    const images = reading.blocks.some(one => one.type === 'image')
    return reading.blocks.flatMap(block => resultParts(block, images))
  }
  if (reading.kind === 'command') {
    // A command's own record (Antigravity's shell tool, among others) draws
    // as the same plate a `command` step does — the exit line included,
    // through the plate's own mechanism rather than a second one here.
    const noMatches = emptySearchResult(reading.command, reading.exitCode)
    return [{ kind: 'code', command: reading.command, output: reading.output ? stripAnsi(reading.output) : noMatches ? NO_MATCHES : '(no output)',
      ...(noMatches ? {} : { exitCode: reading.exitCode }) }]
  }
  // A bare `{output, isError}` pair (DeepSeek, among others): the text is
  // drawn the same way `item.error` already is, whichever it says.
  if (reading.kind === 'output') return reading.text.trim() === '' ? [] : [{ kind: 'code', output: stripAnsi(reading.text) }]
  const todos = findTodos(part.value)
  if (todos) return [{ kind: 'plan', todos }]
  const diff = findDiff(part.value)
  if (diff) return [{ kind: 'diff', diff }]
  // Structured output is output: the same plate as a text result.
  return [{ kind: 'code', output: stripAnsi(readableJson(part.value)) }]
}

/** A string argument with words in it, or null. */
const wordsOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

/**
 * `ask_agent`, the desk's own tool: one question this agent put to another.
 * It is not drawn as a tool call — no wire name, no server, no argument
 * names — but as the exchange it was: "Asked <agent>", by the desk's own name
 * for that agent (never a brand or a runtime id written here), opening onto
 * the question, the context sent with it, and the answer. Every one of them
 * is agent text, so each goes through `sanitizeText` before it is drawn.
 */
export const askAgentRow = (item: ToolCallItem, at: ItemScope, { waiting = false }: StepNow = {}): StepRow => {
  const record = typeof item.args === 'object' && item.args !== null && !Array.isArray(item.args) ? (item.args as Record<string, unknown>) : null
  const agent = at.desk.runtimes.find((runtime) => runtime.id === record?.['agent'])?.presentation.name ?? null
  const said = toolSentence(item.tool, sentencesOf(at.desk), { kind: 'ask', agent, ...(item.status === 'inProgress' ? { running: true } : {}) })
  const question = wordsOf(record?.['question'])
  const context = wordsOf(record?.['context'])
  const answer = wordsOf((item.result ?? []).flatMap((part) =>
    part.type === 'text' ? [part.text] : part.type === 'json' && typeof part.value === 'string' ? [part.value] : []).join('\n\n'))
  const rows = ([
    ['Question', question], ['Context', context], item.error ? ['Error', item.error] : ['Answer', answer],
  ] as const).flatMap(([name, text]): (readonly [string, string])[] => name && text ? [[name, sanitizeText(text)]] : [])
  return {
    title: waiting ? `Waiting for approval · ${said}` : said,
    facts: stepDuration(item.durationMs),
    ...(waiting ? {} : { status: effectiveItemStatus(item) }),
    stopped: at.stopped?.has(item.id) ?? false,
    body: rows.length === 0 ? [] : [{ kind: 'exchange', rows }],
  }
}

/** The sentences the desk's plugins gave their tools, made once for one list of them. */
const sentences = new WeakMap<AppSnapshot['contributions'], ReadonlyMap<string, string>>()
const sentencesOf = ({ contributions }: AppSnapshot): ReadonlyMap<string, string> => {
  const known = sentences.get(contributions)
  if (known) return known
  const made = toolSentences(contributions)
  sentences.set(contributions, made)
  return made
}

/** A tool call's row, with what its frame needs to know beside the words. */
export interface ToolCallRow extends StepRow {
  readonly icon: ToolCallVerb | 'plan' | 'site'
  /** What opens under it draws its own plate: a change, or a command. */
  readonly plates: boolean
  /** The command it ran and what that printed, for the lines under a call still going. */
  readonly ran: { readonly command?: string; readonly output?: string } | null
  readonly opensWhileRunning: boolean
}

export const isAskAgent = (item: ToolCallItem): boolean => bareToolName(item.tool) === 'ask_agent'

/**
 * A step, as a sentence.
 *
 * The wire name is what you need to write a permission rule against, so it
 * belongs inside the opened step and on the Permissions page. In the row it
 * would be a symbol where a reader wants a history, so the row says what the
 * plugin says its tool does.
 *
 * A call that carries its own description — Claude Code's shell tool asks
 * for one on every call — reads as *that* sentence, set in the text face, the
 * way the agent's own app titles the step. The command it ran is not glued
 * to the sentence: it is the first thing inside the opened row, under a
 * prompt mark, with the output beneath. A sentence in monospace with a
 * command hanging off it is a tool call dressed as a shell line, and the
 * reader learns a CLI that does not exist.
 */
export const toolCallRow = (item: ToolCallItem, at: ItemScope, { waiting = false }: StepNow = {}): ToolCallRow => {
  const { root } = at
  const stopped = at.stopped?.has(item.id) ?? false
  if (item.networkAccess) {
    const site = sanitizeText(networkDestination(item.networkAccess))
    return {
      icon: 'site', plates: false, ran: null, opensWhileRunning: false, stopped, body: [],
      title: waiting ? `Waiting for approval · Access ${site}`
        : item.status === 'completed' ? `Accessed ${site}`
        : item.status === 'declined' ? `Access to ${site} denied` : `Access ${site}`,
      ...(waiting || item.status === 'declined' ? {} : { status: item.status }),
    }
  }
  const noMatches = !stopped && searchFoundNothing(item)
  const described = describedTitle(item)
  const verb = toolCallVerb(item)
  const record =
    typeof item.args === 'object' && item.args !== null && !Array.isArray(item.args)
      ? (item.args as Record<string, unknown>)
      : null
  const path = pathArgument(item.args)
  const relativePath = path ? relativeTo(path, root) : null
  const target = path ? fileLabel(path, at) : null
  const command = toolCallCommandOf(item)
  const commandRecord = item.result?.flatMap(part => {
    const reading = part.type === 'json' ? readToolResult(part.value) : null
    return reading?.kind === 'command' ? [reading] : []
  })[0]
  const recordsCommand = commandRecord !== undefined
  const drawn = resultPartsToDraw(item.result ?? [])
  const hasImage = drawn.some(({ part }) => part.type === 'image')
  const commandOutputParts = command ? drawn.map(({ part }) => {
    if (part.type === 'text') return stripAnsi(part.text)
    if (part.type === 'json' && typeof part.value === 'string') return stripAnsi(part.value)
    // A shell call whose runtime wraps its output in `{output, isError}`:
    // the output belongs inside the command's own plate, not in a second box.
    if (part.type === 'json') {
      const reading = readToolResult(part.value)
      if (reading.kind === 'output') return stripAnsi(reading.text)
    }
    return null
  }) : undefined
  const commandOutput = commandOutputParts && commandOutputParts.length > 0
    && commandOutputParts.every((part): part is string => part !== null)
    ? commandOutputParts.join('\n')
    : undefined
  const pattern = [record?.['pattern'], record?.['query']].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  )
  // A plan tool is said as the plan it set, whatever the agent calls it —
  // `planOf`, the one reading of "did this call write to the plan", so this
  // sentence and the Tasks panel can never disagree about a call that
  // cleared the plan (`{todos: []}`) or wrote it under a different key.
  const plans = planOf(item.args) !== null
  const detail: ToolSentenceDetail | undefined = (() => {
    if (plans) return { kind: 'plan' }
    switch (verb) {
      case 'read':
        return target ? { kind: 'read', target } : undefined
      case 'search':
        return pattern
          ? {
              kind: 'search',
              pattern,
              ...(relativePath ? { folder: relativePath } : {}),
            }
          : undefined
      case 'fileChange':
        if (!target) return undefined
        return { kind: 'fileChange', target }
      case 'command':
        return command ? { kind: 'command', command: shellCommandOf(command) } : undefined
      case 'toolCall':
        return undefined
    }
  })()
  // A command still going, or still asking, has not run: the same words a command step uses.
  const said = detail?.kind === 'command' && (stopped || item.status === 'inProgress')
    ? stopped || waiting ? detail.command : `Running ${detail.command}`
    : toolSentence(item.tool, sentencesOf(at.desk), detail)
  // An identifier that only repeats the sentence's own verb — an agent's
  // bare `read` under "Read README.md", its `bash` under the command, its
  // plan tool under "Updated the plan" — is dropped. Any other name stays,
  // because a person writes a permission rule against it: a plugin's
  // `read_file` or `search_text` keeps its row.
  const bare = bareToolName(item.tool).toLowerCase()
  const saysOnlyTheVerb =
    detail?.kind === 'plan' ||
    (detail?.kind === 'read' && bare === 'read') ||
    (detail?.kind === 'command' && SHELL_TOOLS.test(bare) && /^[a-z]+$/.test(bare))
  const wire = saysOnlyTheVerb ? null : wireNameOf(item.tool)
  // An MCP tool's server is the one word that says whose tool ran.
  const recordedLabel = transcriptToolTitle(item, described ?? said)
  const declinedCommand = detail?.kind === 'command' && item.status === 'declined'
  const notRun = item.status === 'declined' && item.result?.length === 1 && item.result[0]?.type === 'text' && item.result[0].text === NOT_RUN_BESIDE_DECLINE
  const label = notRun ? `Not run: ${detail?.kind === 'command' ? detail.command : recordedLabel}`
    : declinedCommand ? `Declined ${detail.command}`
    : waiting ? `Waiting for approval · ${recordedLabel}` : recordedLabel
  // A call the lookup has no grammar for carries no object in its sentence,
  // so its one telling argument — the page, the query — stands beside it.
  const argument = !described && !detail ? headlineArg(item.args, root) : null
  const aside = argument && !label.includes(argument.split('/').pop() ?? argument) ? argument : null
  const change = verb === 'fileChange' ? editOf(item) : null
  const counted = change ? countFileChange(change) : null
  // An edit in flight shows its name and its spinner; "+0 −0" waits for counts.
  const counts = counted && !(item.status === 'inProgress' && counted.added === 0 && counted.removed === 0) ? counted : null
  const readsInFull =
    detail?.kind === 'read' && record !== null && Object.keys(record).every((key) => PATH_KEYS.includes(key))
  // A plan write that went through already shows the plan it wrote;
  // the agent's echo of it ("Updated todo list: …") says it twice.
  const results = plans && effectiveItemStatus(item) !== 'failed' ? []
    : drawn.flatMap(({ part }) => resultParts(part, hasImage))
  // A shell call opens onto the command it ran, the way a command step does;
  // every other call lists its arguments. The description is the row's title
  // and the background flag is the panel's business, so neither is repeated
  // here as a field. A result that is its own command record already opens
  // onto the command it ran; its arguments would only say it again, with the
  // absolute folder it ran in beside it. So would a read whose only argument
  // is the file the title already names.
  const inside: readonly StepPart[] = item.error ? [{ kind: 'code', output: stripAnsi(item.error) }]
    : change ? [{ kind: 'diff', diff: change.diff, whole: wholeFileOf(change.kind.type) }]
    : [
        ...(command ? [{
          kind: 'code' as const, command: shellCommandOf(command),
          ...(commandOutput === undefined ? {} : commandOutput.trim() !== '' ? { output: commandOutput } : item.status === 'inProgress' ? {} : { output: '(no output)' }),
        }] : recordsCommand || readsInFull ? [] : argumentParts(item.args, root)),
        ...(commandOutput === undefined ? results : []),
      ]
  /* A step with nothing to show under it does not offer to open: an opened
     card with an empty body reads as something that failed to load. */
  const body: readonly StepPart[] = [...(wire ? [{ kind: 'wire' as const, text: wire }] : []), ...inside]
  const pluginCall = deskToolOf(item) !== null || (item.source.kind === 'mcp' && Boolean(item.source.pluginId))
  return {
    icon: plans ? 'plan' : verb,
    title: label,
    aside,
    ...(relativePath ? { hover: relativePath } : item.source.kind === 'mcp' ? { hover: label } : {}),
    noMatches,
    counts: noMatches ? null : counts,
    facts: noMatches || counts ? null : stepDuration(item.durationMs),
    ...(waiting || declinedCommand || notRun || noMatches ? {} : { status: effectiveItemStatus(item) }),
    stopped,
    body,
    plates: Boolean(change) || Boolean(command) || recordsCommand,
    ran: item.error || !(command || commandRecord) ? null : {
      ...(command ? { command: shellCommandOf(command) } : commandRecord ? { command: commandRecord.command } : {}),
      ...(commandOutput !== undefined ? { output: commandOutput } : commandRecord?.output === undefined ? {} : { output: stripAnsi(commandRecord.output) }),
    },
    // Plugin details and file inspection stay behind the row, including during a turn.
    opensWhileRunning: !pluginCall && (change ? change.kind.type !== 'add'
      : item.status === 'inProgress' && verb !== 'command' && !command && !commandRecord && !isInspectionVerb(verb)),
  }
}

const ACTION_LABEL: Record<string, string> = {
  spawn: 'Started a sub-agent',
  send: 'Sent to a sub-agent',
  wait: 'Waiting on a sub-agent',
  cancel: 'Cancelled a sub-agent',
}

/** A plain word for a sub-agent's own state, never the bridge's wire value. */
const MEMBER_STATE_WORDS: Readonly<Record<string, string>> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  stopped: 'Stopped',
}

/** A chip's own word, sentence case — never a phrase's own lowercase start. */
const capitalize = (text: string): string => (text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : text)

/** One of the conversations a sub-agent call addressed; `name` is agent output, `sessionId` only a handle. */
export interface SubagentMember {
  readonly sessionId: string
  readonly name: string
  readonly role: string | null
  readonly state: string | null
  readonly used: { readonly text: string; readonly atLeast: boolean } | null
  readonly openable: boolean
}

export const subagentRow = (item: SubagentItem, at: Pick<ItemScope, 'stopped'>): StepRow => {
  const members = item.members.map((member): SubagentMember => ({
    sessionId: member.sessionId,
    name: sanitizeText(member.nickname ?? member.sessionId.slice(0, 8)),
    role: member.role ? capitalize(member.role) : null,
    state: member.state ? MEMBER_STATE_WORDS[member.state] ?? capitalize(member.state) : null,
    used: member.usage && member.usage.totalTokens > 0
      ? { text: `${formatTokensWithFloor(member.usage)} tokens`, atLeast: member.usage.outputExact === false } : null,
    openable: member.openable !== false,
  }))
  const title = ACTION_LABEL[item.action] ?? `Sub-agent ${item.action}`
  return {
    title: members.length === 1 ? `${title}: ${members[0]?.name ?? 'agent'}` : `${title} · ${members.length}`,
    // What it ran on and what it cost, where the runtime says. A delegation
    // has its own model and its own bill; those are the two facts that make
    // it not a tool row, and the row header is where they belong.
    facts: [item.model, item.usage && item.usage.totalTokens > 0 ? `${formatTokensWithFloor(item.usage)} tokens` : null].filter(Boolean).join(' · ') || null,
    status: item.status,
    stopped: at.stopped?.has(item.id) ?? false,
    body: [
      ...(item.prompt ? [{ kind: 'code' as const, output: sanitizeText(item.prompt) }] : []),
      ...(members.length > 0 ? [{ kind: 'members' as const, members }] : []),
    ],
  }
}

export const webSearchRow = (item: WebSearchItem): StepRow => ({
  title: toolSentence('web_search', NO_SENTENCES, { kind: 'webSearch', query: item.query }), status: item.status, body: [],
})

/** Null for a thought nothing was sent for: there is nothing to read, so there is no line. */
export const reasoningRow = (item: ReasoningItem): StepRow | null => {
  if (isSilentReasoning(item)) return null
  const texts = reasoningBody(item)
  return { title: reasoningHeadline(item), body: texts.length > 0 ? [{ kind: 'paragraphs', texts }] : [] }
}

export const imageRow = (item: ImageItem): StepRow => ({ title: item.generated ? 'Generated an image' : item.path.split('/').pop() ?? 'Image', body: [] })

// ---------------------------------------------------------------- messages

/** "7:57 PM" today, "Aug 22, 7:57 PM" otherwise — nothing for a stamp that is not one. */
const sentAt = (at: number | undefined): string | null => {
  const stamp = instant(at)
  if (stamp === null) return null
  const date = new Date(stamp)
  const time = clockFormat('time', date)
  const today = new Date()
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  return sameDay ? time : `${clockFormat('day', date)}, ${time}`
}

/** Context that went with a message: the line it folds to, and what it holds. */
export interface SentContext { readonly head: string; readonly name: string; readonly peer: boolean; readonly text: string }

export interface SentMessage {
  /** A step a button handed the agent, said as that act rather than as the person's words (`lib/app-actions`). */
  readonly action: string | null
  readonly contexts: readonly SentContext[]
  /** Named files, skills and pictures that are not drawn; `kind` picks the glyph. */
  readonly attachments: readonly { readonly name: string; readonly kind: 'skill' | 'mention' | 'image'; readonly path?: string }[]
  readonly lead: readonly { readonly from: string; readonly text: string }[]
  readonly text: string
  readonly when: string | null
}

export const SKILL = 'Skill'

export const sentMessage = (item: UserMessageItem, at: ItemScope): SentMessage => {
  const { injections, text } = splitContextContent(item.content)
  const identity = at.chat ? splitSessionKey(at.chat) : null
  const id = identity ? `${identity.runtime}:${identity.id}` : ''
  type Block = { readonly label: string; readonly text: string }
  // Only an exact envelope recorded by the host earns the sender label.
  const isLead = (block: Block) =>
    isLeadMessageSource(block.label) && (at.leadSent?.has(leadMessageKey(id, wrapContext(block.label, block.text))) ?? false)
  const shown = (block: Block) => !isLead(block) && !(text.trim() === WALKTHROUGH_REQUEST && block.label === WALKTHROUGH_CONTEXT)
  // An adapter that peels the desk's envelope off a runtime's history leaves the block in `context`.
  const peeled = item.context ?? []
  const lead = [...injections, ...peeled].filter(isLead)
  const context = (origin: string) => (block: Block): SentContext => {
    // A third origin: another conversation's message, routed by the host. It
    // must never read as the user's words — the row says who sent it before it
    // says anything else. But the label alone is text anyone can type, so the
    // badge is granted only when this exact envelope appears in a team
    // channel the host itself wrote: the claim is checked against host-owned
    // state, never inferred from prose. An unverifiable lookalike renders as
    // ordinary context — failing closed loses a badge, not a boundary.
    const peer = isAgentMessageSource(block.label) && sentByAgent(wrapContext(block.label, block.text), at.desk)
    return { peer, head: peer ? 'From another agent' : origin, name: peer ? block.label.replace(/^Message from /, '') : block.label, text: block.text }
  }
  const contexts = [
    ...injections.filter(shown).map(context('Context added')),
    // Peeled off by the adapter, because the shape of the wrapper is the agent's, not ours. See `peelContext`.
    ...peeled.filter(shown).map(context('Sent with your message')),
  ]
  const attached = item.content.filter((part) => part.type !== 'text')
  return {
    action: attached.length === 0 && contexts.length === 0 && lead.length === 0 ? appAction(text) : null,
    contexts,
    attachments: attached.flatMap((part): SentMessage['attachments'][number][] => {
      if (part.type === 'image' && isRenderableImageUrl(part.url)) return []
      if (part.type === 'skill' || part.type === 'mention') return [{ name: part.name, kind: part.type, path: part.path }]
      // A path on the runtime's machine, or a URL the transcript will
      // not load: the name is all there is to show.
      if (part.type === 'localImage') return [{ name: part.path.split('/').pop() ?? part.path, kind: 'image', path: part.path }]
      return [{ name: part.type === 'image' ? part.name ?? 'Image' : 'Image', kind: 'image' }]
    }),
    lead: lead.map(block => ({ from: `Sent by ${block.label.slice(LEAD_MESSAGE_PREFIX.length)}`, text: leadMessageWords(block.text) })),
    text,
    when: sentAt(item.startedAt ?? at.sentAt),
  }
}

const sentByAgent = (envelope: string, { teams }: AppSnapshot): boolean => {
  for (const team of teams.values()) {
    for (const entry of team.channel) if (entry.kind === 'message' && entry.from.kind === 'agent' && entry.envelope === envelope) return true
  }
  return false
}

/** An address, or a run typed as code, which is matched first so that a command keeps its address as it was typed. */
const CODE_OR_URL = /`[^`\n]+`|\bhttps?:\/\/[^\s<>"'`]+/gi

/** Sentence punctuation belongs to the sentence, not to the link before it. */
const splitUrlEnd = (candidate: string): { readonly url: string; readonly suffix: string } => {
  let end = candidate.length
  while (end > 0 && /[.,;:!?]/.test(candidate[end - 1] ?? '')) end -= 1
  const pairs: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }
  while (end > 0) {
    const close = candidate[end - 1] ?? ''
    const open = pairs[close]
    if (!open) break
    const body = candidate.slice(0, end)
    if (body.split(close).length <= body.split(open).length) break
    end -= 1
  }
  return { url: candidate.slice(0, end), suffix: candidate.slice(end) }
}

/** A sent message in pieces: its words, the addresses in them, and the lines it quotes. */
export type MessagePiece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly url: string }
  | { readonly kind: 'code'; readonly text: string; readonly diff: boolean }

/**
 * The one exception to literal message text is a web address: it is a door,
 * so it says where it goes and opens through the desktop boundary.
 */
const linkedPieces = (text: string): MessagePiece[] => {
  const parts: MessagePiece[] = []
  let cursor = 0, words = ''
  for (const match of text.matchAll(CODE_OR_URL)) {
    const start = match.index ?? cursor
    const whole = match[0] ?? ''
    if (whole.startsWith('`')) continue
    const { url, suffix } = splitUrlEnd(whole)
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    words += text.slice(cursor, start)
    if (words) parts.push({ kind: 'text', text: words })
    parts.push({ kind: 'link', url, text: parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname) })
    words = suffix
    cursor = start + whole.length
  }
  words += text.slice(cursor)
  if (words) parts.push({ kind: 'text', text: words })
  return parts
}

const FENCED = /^(`{3,})([\w+#.-]*)[^\S\n]*\n([\s\S]*?)\n\1[^\S\n]*$/gm

/**
 * Lines a message quotes, a file's or a change's, are drawn as code: the desk's own Quote and line notes write them
 * between fences, which read as noise around them. Everything else in the message stays as it was typed.
 */
export const messagePieces = (text: string): readonly MessagePiece[] => {
  const parts: MessagePiece[] = []
  let cursor = 0
  for (const match of text.matchAll(FENCED)) {
    const start = match.index
    // The line break on each side belongs to the block, not to the words around it.
    parts.push(...linkedPieces(text.slice(cursor, start).replace(/\n$/, '')))
    parts.push({ kind: 'code', text: match[3] ?? '', diff: match[2] === 'diff' })
    cursor = start + match[0].length
    if (text[cursor] === '\n') cursor += 1
  }
  parts.push(...linkedPieces(text.slice(cursor)))
  return parts
}

// -------------------------------------------------------- lines of the desk

export const COMPACTION_LINE = 'Earlier messages were summarised to free up context'

export const reviewLine = (item: ReviewItem): string => item.phase === 'entered' ? `Started review: ${item.review}` : 'Finished review'

/** Where a conversation carried on past a usage limit, or stopped at one: `CARRY_ON_MARKER`'s words, which the phone says too. */
export interface CarryOnLines {
  readonly headline: string
  readonly detail: string | null
  /** Why, on hover: the conversation that goes on says it. A find reads no hover. */
  readonly why: string | null
  readonly link: string | null
  /** The link stands on the line itself: a conversation that was left needs no second one. */
  readonly inline: boolean
}
export const carryOnLines = (item: CarryOnItem, readOnly: boolean): CarryOnLines => {
  const text = carryOnMarker(item, (at) => formatReset(at) ?? '')
  return {
    headline: sanitizeText(text.headline),
    detail: text.detail ? sanitizeText(text.detail) : null,
    why: text.why ? sanitizeText(text.why) : null,
    inline: item.phase === 'left',
    link: item.link && text.link && !readOnly ? text.link : null,
  }
}

/** A note of the desk's or the runtime's own, in the shape it is drawn in. Null where the person turned its kind off. */
export type NoticeLine =
  | { readonly shape: 'brief'; readonly title: string; readonly text: string }
  | { readonly shape: 'banner' | 'line'; readonly text: string; readonly warning: boolean }
  /** Folded: its title stands for it. */
  | { readonly shape: 'record'; readonly title: string; readonly count: string; readonly text: string }
  | { readonly shape: 'details'; readonly title: string; readonly text: string }

export const noticeLine = (item: NoticeItem, desk: AppSnapshot): NoticeLine | null => {
  if (item.kind === 'agentBrief') return { shape: 'brief', title: 'Agent brief', text: sanitizeText(item.text) }
  const unconfirmed = item.kind === QUEUED_SEND_UNCONFIRMED
  // Two lines stand in for what a conversation would else have to say for itself, and no setting hides them.
  const owed = item.kind === SERVER_PERMISSION_ENDED || item.kind === AGENT_WORD_NOTICE
  if (!unconfirmed && item.kind && !owed && surfaceFor(desk.noticePolicy, item.kind) === null) return null
  const text = sanitizeText(desk.home ? item.text.split(`${desk.home}/`).join('~/') : item.text)
  const count = item.count && item.count > 1 ? ` ×${item.count}` : ''
  if (item.kind === 'git:outside') return { shape: 'banner', text: text + count, warning: true }
  const long = text.length > 180 || text.split('\n').length > 4
  const warning = unconfirmed || item.kind === 'conversation:warning' || item.kind === 'runtime:warning'
  // Kind, never a phrase in authored text, decides which notices are housekeeping.
  const neutral = !item.kind || item.kind === 'conversation:compacted' || item.kind === 'conversation:rerouted'
  if (long && neutral) return { shape: 'record', title: 'Recorded note', count, text }
  if (long && warning) {
    const firstLine = text.split('\n')[0]?.trim()
    const summary = firstLine && firstLine.length <= 180 ? firstLine : null
    const label = unconfirmed ? summary ?? 'Queued message unconfirmed' : `Runtime warning${summary ? `: ${summary}` : ''}`
    return { shape: 'details', title: label + count, text: unconfirmed && summary ? text.slice(summary.length).replace(/^\n\n/, '') : text }
  }
  return { shape: 'line', text: text + count, warning }
}

/** What a conversation put on a forge: the verb, the thing, how it stands, and for a branch the commit. */
export const publicationLine = (reference: ForgeReference): { readonly verb: string; readonly address: string; readonly state: string | null; readonly commit: string | null } => ({
  verb: publicationVerb(reference),
  address: reference.kind === 'branch' ? reference.ref : `${reference.repo} #${reference.number}`,
  state: reference.state ? stateTone(reference.state).label : null,
  commit: reference.kind === 'branch'
    ? `${reference.sha.slice(0, 7)} · ${reference.previousSha ? reference.commits !== undefined ? `${reference.commits} commits on ${reference.previousSha.slice(0, 7)}` : `update on ${reference.previousSha.slice(0, 7)}` : 'new branch'}`
    : null,
})
export const REVIEW_PUBLICATION = 'Review…'
export const canReviewPublication = (reference: ForgeReference, root: string | undefined): boolean => root !== undefined && reference.kind === 'pullRequest'

// ------------------------------------------------------------ for the find

/** Each text a screen shows is one entry; `null` and nothing are left out. */
type Said = string | null | undefined | false
export const said = (...texts: readonly Said[]): string[] => texts.filter((text): text is string => typeof text === 'string' && text !== '')

export const countWords = ({ added, removed }: { readonly added: number; readonly removed: number }): string[] => [`+${added}`, `−${removed}`]

const diffWords = (diff: string, whole: WholeFile | undefined, { desk }: ItemScope): string[] => {
  // Which of its words changed cuts a line into pieces and leaves what it says.
  const lines = presentedLines(diffLines(diff, whole ?? false), { ...desk.diffPrefs, highlightWords: false })
  return [
    ...lines.slice(0, COLLAPSE_AFTER).flatMap(line => said(String(line.newNumber ?? line.oldNumber ?? ''), diffSign(line.kind) + line.text)),
    ...(lines.length > COLLAPSE_AFTER ? [moreLines(lines.length - COLLAPSE_AFTER)] : []),
  ]
}

export const planWords = (todos: readonly Todo[]): string[] => todos.flatMap(todo => said(todo.label, todo.priority))

const codeWords = ({ command, output, exitCode }: Extract<StepPart, { kind: 'code' }>): string[] =>
  said(command, output, exitCode !== null && exitCode !== undefined && exitCode !== 0 && exitLine(exitCode))

const partWords = (part: StepPart, at: ItemScope): string[] => {
  switch (part.kind) {
    case 'wire': case 'note': return [part.text]
    case 'code': return codeWords(part)
    case 'diff': return diffWords(part.diff, part.whole, at)
    case 'files': return part.changes.flatMap(change =>
      [relativeTo(change.path, at.root), ...countWords(countFileChange(change)), ...diffWords(change.diff, wholeFileOf(change.kind.type), at)])
    case 'arguments': case 'exchange': return part.rows.flat()
    case 'plan': return planWords(part.todos)
    case 'image': return drawsAsImage(part.url, part.mimeType) ? [] : [unshownImage(part.url, part.mimeType)]
    case 'picture': return []
    case 'pictureLink': return []
    case 'paragraphs': return [...part.texts]
    case 'markdown': return markdownWords(part.text, part.document)
    case 'members': return part.members.flatMap(member => at.readOnly ? [member.name] : said(member.name, member.role, member.state, member.used?.text))
  }
}

const rowWords = (row: StepRow | null, at: ItemScope): string[] => row === null ? [] : [
  ...said(row.title, row.aside, row.yours && YOURS, row.noMatches && NO_MATCHES, ...(row.counts ? countWords(row.counts) : []), row.facts, statusWord(row.status, row.stopped)),
  ...row.body.flatMap(part => partWords(part, at)),
]

const messageWords = (text: string): string[] => messagePieces(text).map(piece => piece.text)

const noticeWords = (line: NoticeLine | null): string[] => {
  switch (line?.shape) {
    case undefined: return []
    case 'brief': return [line.title, ...markdownWords(line.text, true)]
    case 'banner': case 'line': return [line.text]
    case 'record': return said(line.title, line.count, line.text)
    case 'details': return [line.title, line.text]
  }
}

/** Every text an item shows with all its folds open, by its kind. */
export const ITEM_WORDS: { readonly [Kind in AgentItem['type']]: (item: Extract<AgentItem, { type: Kind }>, at: ItemScope) => string[] } = {
  userMessage: (item, at) => {
    const sent = sentMessage(item, at)
    if (sent.action) return [sent.action]
    return [
      ...sent.contexts.flatMap(context => [context.head, context.name, ...markdownWords(context.text)]),
      ...sent.attachments.flatMap(file => said(file.name, file.kind === 'skill' && SKILL)),
      ...sent.lead.flatMap(block => said(block.from, ...messageWords(block.text), sent.when)),
      ...(sent.text.length > 0 ? said(...messageWords(sent.text), sent.when) : []),
    ]
  },
  assistantMessage: item => markdownWords(item.text),
  reasoning: (item, at) => rowWords(reasoningRow(item), at),
  command: (item, at) => rowWords(commandRow(item, at), at),
  // An edit that names no file yet is not a step to show.
  fileChange: (item, at) => item.changes.length === 0 && item.status === 'inProgress' ? [] : rowWords(fileChangeRow(item, at), at),
  toolCall: (item, at) => rowWords(isAskAgent(item) ? askAgentRow(item, at) : toolCallRow(item, at), at),
  subagent: (item, at) => rowWords(subagentRow(item, at), at),
  webSearch: (item, at) => rowWords(webSearchRow(item), at),
  plan: item => [PLAN, ...markdownWords(item.text)],
  image: (item, at) => rowWords(imageRow(item), at),
  compaction: () => [COMPACTION_LINE],
  notice: (item, at) => noticeWords(noticeLine(item, at.desk)),
  review: item => [reviewLine(item)],
  publication: ({ reference }: PublicationItem, at) => {
    const line = publicationLine(reference)
    return said(line.verb, line.address, line.state, line.commit, canReviewPublication(reference, at.readOnly ? undefined : at.root) && REVIEW_PUBLICATION)
  },
  carryOn: (item, at) => {
    const line = carryOnLines(item, at.readOnly ?? false)
    return said(line.headline, line.detail, line.link)
  },
  error: item => [item.message],
}
export const PLAN = 'Plan'

export const itemWords = <Item extends AgentItem>(item: Item, at: ItemScope): string[] =>
  (ITEM_WORDS[item.type] as (item: Item, at: ItemScope) => string[])(item, at)
