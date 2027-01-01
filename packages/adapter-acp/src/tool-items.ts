import { isAbsolute, resolve } from 'node:path'
import { PATH_KEYS, shellCommandOf, type AgentItem, type FileChange, type ToolCallItem } from '@harnessdesk/protocol'
import type { AcpToolCallUpdate } from '@harnessdesk/transport-acp'

/** Keep wire facts beside the generic call, never in the public transcript. */
export interface ToolItemState {
  readonly call: ToolCallItem
  readonly kind?: string
  readonly title?: string
  readonly diffContent?: AcpToolCallUpdate['content']
  readonly locations?: AcpToolCallUpdate['locations']
  readonly item: Extract<AgentItem, { type: 'toolCall' | 'fileChange' | 'command' | 'subagent' }>
}

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

// Input describes an intention, not a file's prior state or a line boundary.
// Keep its text visible, but omit hunk headers so Undo refuses these fragments.
// Only ACP diff content may establish a creation or a reversible line patch.
const inputChangesOf = (call: ToolCallItem, cwd: string): readonly FileChange[] | undefined => {
  const input = objectOf(call.args)
  if (!input) return undefined
  const path = PATH_KEYS.map(key => input[key]).find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
  if (!path) return undefined
  const stringOf = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string')
  const marked = (mark: string, text: string) => (text.match(/[^\n]*\n|[^\n]+$/g) ?? [])
    .map(line => `${mark}${line.endsWith('\n') ? line : `${line}\n`}`).join('')
  const replacement = (value: Record<string, unknown>): string | undefined => {
    const before = stringOf(value.old_string, value.old_str)
    const after = stringOf(value.new_string, value.new_str)
    return before === undefined || after === undefined ? undefined
      : before === after ? '' : marked('-', before) + marked('+', after)
  }
  let diff = replacement(input)
  if (diff === undefined && Array.isArray(input.edits)) {
    const edits = input.edits.map(edit => {
      const value = objectOf(edit)
      return value ? replacement(value) : undefined
    })
    if (edits.length && edits.every(edit => edit !== undefined)) diff = edits.join('')
  }
  if (diff === undefined) {
    const content = stringOf(input.content, input.file_text, input.file_content, input.streamContent, input.code_edit, input.diff, input.patch, input.new_source)
    if (content !== undefined) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?:[ \r]|$)/m
      if (hunk.test(content)) {
        // Keep patch marks for the preview, but not input-only line positions
        // that would let Undo treat the agent's intention as an applied edit.
        let inHunk = false
        let oldRemaining = 0
        let newRemaining = 0
        const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
        diff = lines.filter((line, index) => {
          const header = hunk.exec(line)
          if (header) {
            inHunk = true
            oldRemaining = Number(header[1] ?? 1)
            newRemaining = Number(header[2] ?? 1)
            return false
          }
          if (line.startsWith('diff ')) inHunk = false
          if (inHunk && oldRemaining <= 0 && newRemaining <= 0 && line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) inHunk = false
          if (inHunk) {
            if (line.startsWith('-') || line.startsWith(' ')) oldRemaining--
            if (line.startsWith('+') || line.startsWith(' ')) newRemaining--
          }
          return inHunk && /^[ +\-]/.test(line)
        }).join('')
      } else diff = marked('+', content)
    }
  }
  return diff === undefined ? undefined : [{ path: resolve(cwd, path), kind: { type: 'update' }, diff }]
}

// ACP supplies old/new text, sometimes just a changed region. A single hunk
// after trimming shared edges is linear in the text size and needs no file I/O.
const unifiedDiff = (oldText: string, newText: string, oldLine: number, newLine: number): string => {
  if (oldText === newText) return ''
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const old = lines(oldText)
  const next = lines(newText)
  let prefix = 0
  while (prefix < old.length && prefix < next.length && old[prefix] === next[prefix]) prefix++
  let suffix = 0
  while (suffix < old.length - prefix && suffix < next.length - prefix && old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++
  const from = Math.max(0, prefix - 3)
  const oldEnd = Math.min(old.length, old.length - suffix + 3)
  const newEnd = Math.min(next.length, next.length - suffix + 3)
  // A block can be a joined hunk snippet: its last line says nothing about
  // the file's final newline. EOF markers would make Undo reject that hunk.
  // Only where a line changes in nothing but that newline is it the end of the file, and is said as git says it.
  const last = old.at(-1), written = next.at(-1)
  const ends = last !== undefined && written !== undefined && last !== written && last.replace(/\n$/, '') === written.replace(/\n$/, '')
  const marked = (mark: string, text: string) => `${mark}${text.endsWith('\n') ? text : `${text}\n${ends && mark !== ' ' ? '\\ No newline at end of file\n' : ''}`}`
  const body = [
    ...old.slice(from, prefix).map(text => marked(' ', text)),
    ...old.slice(prefix, old.length - suffix).map(text => marked('-', text)),
    ...next.slice(prefix, next.length - suffix).map(text => marked('+', text)),
    ...old.slice(old.length - suffix, oldEnd).map(text => marked(' ', text)),
  ].join('')
  return `@@ -${oldLine + from - (oldEnd === from ? 1 : 0)},${oldEnd - from} +${newLine + from - (newEnd === from ? 1 : 0)},${newEnd - from} @@\n${body}`
}

const diffBlocksOf = (update: AcpToolCallUpdate): readonly { path: string; oldText: string | null; newText: string }[] =>
  (Array.isArray(update.content) ? update.content : []).filter(block =>
    block?.type === 'diff' && typeof block.path === 'string' && block.path.trim() &&
    typeof block.newText === 'string' && (block.oldText === null || typeof block.oldText === 'string'))

const editPathsOf = (args: unknown, locations: AcpToolCallUpdate['locations'], cwd: string): string[] => {
  const input = objectOf(args)
  const paths = [...(Array.isArray(locations) ? locations.map(location => location?.path) : []), ...PATH_KEYS.map(key => input?.[key])]
  return paths.filter((path): path is string => typeof path === 'string' && Boolean(path.trim())).map(path => resolve(cwd, path))
}

/**
 * A permission can repeat only the call ID. A pending move or delete may name files without a transcript diff.
 * These are display facts, never filesystem grants.
 */
export const permissionEditPaths = (update: AcpToolCallUpdate, previous: ToolItemState | undefined, cwd: string): readonly string[] => {
  const pending = previous?.call.status === 'inProgress' && previous.call.id === update.toolCallId ? previous : undefined
  const earlier = pending?.item.type === 'fileChange' ? pending.item.changes : []
  const diffs = diffBlocksOf(update)
  const kind = !update.kind || update.kind === 'other' ? pending?.kind : update.kind
  if (!earlier.length && !diffs.length && kind !== 'edit' && kind !== 'delete' && kind !== 'move') return []
  const input = { ...objectOf(pending?.call.args), ...objectOf(update.rawInput) }
  const paths = editPathsOf(input, update.locations ?? pending?.locations, cwd)
  return [...new Set([...diffs.map(block => resolve(cwd, block.path)), ...paths, ...earlier.map(change => change.path)])]
}

/** The change to each file a permission names (`permissionEditPaths`), with an empty `diff` where the agent sent no lines. */
export const permissionChanges = (update: AcpToolCallUpdate, previous: ToolItemState | undefined, cwd: string, paths: readonly string[]): readonly FileChange[] => {
  const pending = previous?.call.status === 'inProgress' && previous.call.id === update.toolCallId ? previous : undefined
  const known = new Map((pending?.item.type === 'fileChange' ? pending.item.changes : []).map(change => [change.path, change]))
  for (const change of changesOf(update, cwd) ?? []) known.set(change.path, change)
  const kind = !update.kind || update.kind === 'other' ? pending?.kind : update.kind
  return paths.map(path => known.get(path) ?? { path, kind: { type: kind === 'delete' ? 'delete' : 'update' }, diff: '' })
}

/** Words that say a request reaches past the sandbox, wherever the agent puts them. */
const ESCALATION = /sandbox|escalat|permission|full[\s_-]*access/i

/**
 * What an edit's input holds of the edit itself, by any agent's names: what was there, what comes there and where in the
 * file. Whatever is not here is no part of the edit, and is named on the card (`permissionBeside`).
 */
const EDIT_INPUT = /^(?:(?:old|new)_?(?:str|string|text|source|content)|contents?|text|file_?text|insert_?text|stream_?content|code_?edit|edits|diff|patch|changes|instructions?|search|replace(?:ment)?|(?:replace|allow)_?(?:all|multiple)|expected_?(?:replacements|occurrences)|insert_?line|(?:start|end)_?line|cell_?(?:id|type|number)|edit_?mode)$/i
/** The key an edit's input names its file under. */
const PATH_INPUT = /^(?:(?:target|absolute|relative|file|notebook)_?)?(?:file|path|name|uri)$/i
const COMMAND_INPUT = /^(?:command|cmd|script)$/i
/** What an editor tool calls its own edits, under a key others keep a command in. */
const EDIT_COMMAND = /^(?:str_replace|create|insert)$/
/** The files a patch says it changes, in either of the forms agents write one. */
const PATCHED_FILE = /^--- .*\r?\n\+\+\+ (?:b\/)?([^\t\r\n]+).*\r?\n@@|^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)/gm
/** What each of several changes can say it is, and what it then says. One that deletes is named. */
const CHANGE_KIND = /^(?:type|kind|action|operation)$/i, CHANGE_SAID = /^(?:add|create|edit|insert|modify|replace|update|write)$/i
/** How deep an edit's own parts are read; anything below is named whole. */
const EDIT_DEPTH = 4
export const EDIT_KIND = /^(?:edit|delete|move)$/
const KIND_SAID: Readonly<Record<string, string>> = { execute: 'Runs a command', fetch: 'Reads from the web' }
/** The longest command line a permission card shows; a longer one keeps the card's title and summary only, or opens behind the start of it. */
export const COMMAND_SHOWN_CHARS = 65_536
/** The longest other value a card shows at once; the whole of it opens behind. */
const BESIDE_CHARS = 500
const BESIDE_MAX = 12

type Beside = { readonly label: string; readonly value: string; readonly full?: string }

/** An input's own name as words: `page_size` is "Page size". */
const labelOf = (key: string): string => /^(?:url|uri|href)$/i.test(key) ? 'Address' : /[/\\]/.test(key) ? key
  : key.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase().replace(/^./, first => first.toUpperCase())
/** A value under its name. A long one is cut, and the whole of it opens behind. */
const factOf = (label: string, value: string, most = BESIDE_CHARS): Beside =>
  ({ label, ...(value.length > most ? { value: `${value.slice(0, BESIDE_CHARS)}\u2026`, full: value } : { value }) })
const listOf = (facts: readonly Beside[]): string => facts.map(fact => `${fact.label}: ${fact.full ?? fact.value}`).join('\n')

/** A tool titled by its wire name — `server__tool`, `mcp__server__tool`, `server: tool` or `tool (server MCP Server)` — and nothing else. */
const WIRE_TOOL_TITLE = /^(?:mcp__)?[A-Za-z0-9][A-Za-z0-9._-]*?__[A-Za-z0-9][A-Za-z0-9_-]*$|^[\w-]+: [\w.-]+$|^[A-Za-z0-9][A-Za-z0-9_-]* \([^()]+ MCP Server\)$/

/** Names under which a value means what a sentence that ends in it means. Any other says what is done with it, and stays. */
const SAID_NAME = /^(?:address|(?:file )?path|input file|query|prompt|skill|title|name|description)$/i
/** Whether a sentence ends in this very value: it is all of it, or stands after a colon, in quotes, or as an address or a whole path. */
const saysInput = (sentence: string, label: string, value: string): boolean => SAID_NAME.test(label) && sentence.includes(value) &&
  new RegExp(String.raw`(?:^|: |["'\`“‘]${/^(?:[a-z][\w+.-]*:\/\/|[/~]|[a-z]:\\)\S*$/i.test(value) ? String.raw`|\s` : ''})${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\`”’]?\??$`).test(sentence)

/**
 * Everything a tool was given, from its own input, under the name each part came with, for the card to show under a
 * title that does not say it: an external browser request read `<server>__new_page` and nothing else, with the address
 * it would open behind the dimmed transcript (blind test K28), and "Save an issue" did not say which. An object or a
 * list is one line of JSON, and what is empty says so. What does not fit is said, and opens on the desk; no other card
 * can be answered then. What a sentence says already is not said twice. They grant nothing.
 */
export const permissionInputFacts = (title: string | undefined, rawInput: unknown, kind?: string): readonly Beside[] => {
  const sentence = title?.trim() ?? '', wire = WIRE_TOOL_TITLE.test(sentence)
  // One word is no sentence: it says what kind of tool it is. A call that reads, searches or thinks says in its sentence what it does.
  if (rawInput === undefined || rawInput === null || !wire && (sentence !== '' && !/\s/.test(sentence) || !/^(?:other|fetch)$/.test(kind || 'other'))) return []
  // A file it is given is not one it asks to change, which is what a `File` fact means to a conversation's limits.
  const all = Object.entries(objectOf(rawInput) ?? { input: rawInput }).map(([key, given]) => factOf(labelOf(key).replace(/^File(?=$| \d+$)/, 'Input file'),
    given === null || given === undefined ? '(none)' : typeof given === 'string' ? given.trim() ? given : '(empty)'
      : typeof given === 'object' && Object.keys(given).length === 0 ? '(empty)' : JSON.stringify(given))).filter(({ label, value, full = value }) => wire || !saysInput(sentence, label, full))
  const more = all.splice(BESIDE_MAX)
  return more.length ? [...all, { label: 'Also', value: `${more.length} more ${more.length === 1 ? 'input is' : 'inputs are'} not shown here`, full: listOf(more) }] : all
}

/** What a call was given, as its notice, an earlier request and this one say it together. */
export const permissionInput = (update: AcpToolCallUpdate, previous: ToolItemState | undefined, earlier: PermissionInput | undefined): unknown =>
  update.rawInput !== undefined && update.rawInput !== null && !objectOf(update.rawInput) ? update.rawInput
    : { ...objectOf(previous?.call.id === update.toolCallId ? previous.call.args : undefined), ...earlier?.rawInput, ...objectOf(update.rawInput) }

/** What an agent writes in place of a part it leaves out: `[Payload omitted due to length]`. */
const OMITTED = /\[(?:[\w-]+ ){0,3}(?:omitted|truncated)\b[^\]]*\]/i
/** Whether the agent wrote, anywhere in what it says of the call, that a part of it is left out. The words of a change can hold such a mark of their own: there it is one only where it is all there is. */
export const permissionInputOmitted = (title: string, reason: string | null, rawInput: unknown, changes = false): boolean =>
  [title, reason ?? '', JSON.stringify(rawInput, (key, value: unknown) => changes && typeof value === 'string' && EDIT_INPUT.test(key) && value.trim().replace(OMITTED, '') ? '' : value) ?? ''].some(text => OMITTED.test(text))

/** What a run that asks for more is given beside its command, and whether any of `texts` says that it does. */
export const permissionWider = (input: Record<string, unknown>): readonly Beside[] =>
  permissionInputFacts(undefined, Object.fromEntries(Object.entries(input).filter(([key]) => !COMMAND_INPUT.test(key))))
export const saysWider = (texts: readonly string[]): boolean => texts.some(text => ESCALATION.test(text))

/** Everything an input holds that is no part of a change to these files, under the name it came with. */
const besideIn = (input: Record<string, unknown>, shown: (path: string) => boolean, edits: boolean, depth = 0): Beside[] => Object.entries(input).flatMap(([key, given]): Beside[] => {
  const text = given === null || given === undefined ? '' : typeof given === 'string' ? given.trim() : ''
  if (typeof given === 'string' ? !text : given === null || given === undefined || typeof given === 'object' && Object.keys(given).length === 0) return []
  if (typeof given === 'string' && PATH_INPUT.test(key) && shown(given)) return []
  if (typeof given === 'string' && edits && COMMAND_INPUT.test(key) && EDIT_COMMAND.test(text)) return []
  if (typeof given === 'string' && depth > 0 && CHANGE_KIND.test(key) && CHANGE_SAID.test(text)) return []
  // A change can also be listed under the file it is for.
  if (EDIT_INPUT.test(key) || depth > 0 && shown(key)) {
    if (typeof given !== 'object') return [...text.matchAll(PATCHED_FILE)].map(found => (found[1] ?? found[2]!).trim()).filter(path => path !== '/dev/null' && !shown(path)).map(value => ({ label: 'Path', value }))
    if (depth < EDIT_DEPTH) return (Array.isArray(given) ? given : [given]).flatMap(part => { const inner = objectOf(part); return inner ? besideIn(inner, shown, edits, depth + 1) : [] })
  }
  const command = COMMAND_INPUT.test(key)
  const value = typeof given === 'string' ? command ? text : given
    : command && Array.isArray(given) ? given.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' ') : JSON.stringify(given)
  return [command ? factOf('Command', value, COMMAND_SHOWN_CHARS) : factOf(labelOf(key), value)]
})

/**
 * What a request that names a change to files asks for besides it, for the card to show: a command it runs, an address,
 * wider access. An agent may put a change on a request of any kind, and the change alone would then stand for all of
 * it. What is known to belong to an edit of these files says nothing; everything else in the input is named, and where
 * nothing is, a call that ever was more than an edit says at least what kind of step it was. Display facts, never a grant.
 */
export const permissionBeside = (update: AcpToolCallUpdate, previous: ToolItemState | undefined, earlier: PermissionInput | undefined, files: readonly string[], cwd: string): readonly Beside[] => {
  const pending = previous?.call.id === update.toolCallId ? previous : undefined
  // Every kind and every input the call was given counts: calling itself an edit now does not take back what it was.
  // The call's own notice can still be half written, or name a file the request corrects: there the request's word stands.
  const sent = objectOf(update.rawInput) ?? {}
  const notice = Object.fromEntries(Object.entries(objectOf(pending?.call.args) ?? {}).filter(([key, value]) =>
    !(key in sent) || !PATH_INPUT.test(key) && !(typeof value === 'string' && typeof sent[key] === 'string' && sent[key].startsWith(value))))
  const asked = [{ kind: pending?.kind, rawInput: notice }, ...earlier?.asked ?? [], { kind: earlier?.kind, rawInput: earlier?.rawInput }, { kind: update.kind, rawInput: sent }]
  const other = asked.map(one => one.kind).find(kind => kind && kind !== 'other' && !EDIT_KIND.test(kind))
  const shown = (path: string): boolean => files.includes(resolve(cwd, path))
  const facts = new Map(asked.flatMap(one => besideIn(one.rawInput ?? {}, shown, !one.kind || one.kind === 'other' || EDIT_KIND.test(one.kind))).map(fact => [JSON.stringify(fact), fact]))
  // What it runs comes first, and is never among those left out for their number.
  const all = [...facts.values()].sort((a, b) => Number(b.label === 'Command') - Number(a.label === 'Command'))
  const more = all.splice(BESIDE_MAX)
  if (more.length) all.push({ label: 'Also', value: `${more.length} more`, full: listOf(more) })
  return all.length || other === undefined ? all : [{ label: 'Also', value: KIND_SAID[other] ?? 'Uses another tool' }]
}

/**
 * What a permission request said about its call: its kind and its input. A
 * later request on the same call may leave the input out, with no tool
 * notice between them to carry it, so the turn keeps this for it.
 */
export interface PermissionInput {
  readonly kind?: string
  readonly rawInput?: Record<string, unknown>
  /** A request for this call, of this kind, hinted at an escalation, in its title or its input. */
  readonly escalates?: true
  /** The requests for this call that were more than an edit, whatever a later one calls itself: the first `ASKED_KEPT` of them. */
  readonly asked?: readonly { readonly kind?: string; readonly rawInput?: Record<string, unknown> }[]
}
const ASKED_KEPT = 8

/** The kind a card reads: this request's, else the call's tool notice, else an earlier request's. */
export const permissionKind = (update: AcpToolCallUpdate, previous: ToolItemState | undefined, earlier: PermissionInput | undefined): string | undefined =>
  !update.kind || update.kind === 'other' ? (previous?.call.id === update.toolCallId ? previous.kind : undefined) ?? earlier?.kind : update.kind

/**
 * The request's own word on its call, over what an earlier request said. A
 * request that names another kind starts again; one that names none, or
 * `other`, keeps the earlier kind, and its input is merged over the earlier
 * input, key by key.
 */
export const rememberPermissionInput = (
  earlier: PermissionInput | undefined,
  update: AcpToolCallUpdate,
  previous?: ToolItemState,
): PermissionInput => {
  // A request that leaves its kind to the notice is remembered as that kind,
  // so a bare repeat keeps it.
  const kind = permissionKind(update, previous, earlier)
  const same = kind === earlier?.kind
  // Merged as the card merges it, so a later repeat agrees with this one.
  const sent = objectOf(update.rawInput)
  const kept = same ? earlier?.rawInput : undefined
  const input = sent && kept ? { ...kept, ...sent } : sent ?? kept
  // Once a request has hinted at an escalation, a repeat that leaves the
  // hint out must not read as a plain run.
  const escalates = same && earlier?.escalates || [update.title, JSON.stringify(objectOf(update.rawInput) ?? {})]
    .some(text => typeof text === 'string' && ESCALATION.test(text))
  const more = kind && kind !== 'other' && !EDIT_KIND.test(kind) || sent && besideIn(sent, () => true, true).length > 0
  const asked = [...earlier?.asked ?? [], ...(more ? [{ ...(kind ? { kind } : {}), ...(sent ? { rawInput: sent } : {}) }] : [])].slice(0, ASKED_KEPT)
  return { ...(kind ? { kind } : {}), ...(input ? { rawInput: input } : {}), ...(escalates ? { escalates: true as const } : {}), ...(asked.length ? { asked } : {}) }
}

/**
 * A tool notice on a call the turn remembers a request for. Its input is
 * newer than the request's, so it is folded in, and what is remembered stays
 * the newest word on the call; a notice that names another kind starts
 * again, with nothing remembered.
 */
export const foldToolNotice = (earlier: PermissionInput, update: AcpToolCallUpdate): PermissionInput | undefined => {
  if (update.kind && update.kind !== 'other' && update.kind !== earlier.kind) return undefined
  const input = objectOf(update.rawInput)
  return input ? { ...earlier, rawInput: { ...earlier.rawInput, ...input } } : earlier
}

/** The line a request asks to run and the input it came from. */
export interface PermissionCommand {
  /** As the agent sent it, or empty where it did not. */
  readonly line: string
  readonly input: Record<string, unknown>
  /** Something in the request hints that the run escalates, so it is more than a command to run. */
  readonly wider: boolean
}

/**
 * The shell command a permission request asks to run: the agent called it one
 * (`kind: "execute"`), on the request, on the pending call it repeats by ID,
 * or on an earlier request for the same call. It is all the request asks when
 * its input carries the command itself, and nothing in its title or input,
 * or in an earlier request's for the same call, hints that the run escalates (a sandbox setting, an escalation flag, a
 * reason that asks for wider access). Anything that might be an escalation
 * keeps the grant title, which never understates one. It names the card and
 * shows the line, never a grant.
 */
export const permissionCommand = (
  update: AcpToolCallUpdate,
  previous: ToolItemState | undefined,
  earlier?: PermissionInput,
): PermissionCommand | null => {
  const pending = previous?.call.id === update.toolCallId ? previous : undefined
  if (permissionKind(update, previous, earlier) !== 'execute') return null
  // Oldest first: the tool notices' input, then what earlier requests said
  // (kept current by `foldToolNotice`), then this request's own.
  const input = {
    ...objectOf(pending?.call.args),
    ...(earlier?.kind === 'execute' ? earlier.rawInput : undefined),
    ...objectOf(update.rawInput),
  }
  const command = input.command ?? input.cmd
  const line = typeof command === 'string' ? command
    : Array.isArray(command) ? command.filter((part): part is string => typeof part === 'string').join(' ') : ''
  const wider = earlier?.kind === 'execute' && earlier.escalates === true ||
    [update.title, pending?.title, JSON.stringify(input)].some(text => typeof text === 'string' && ESCALATION.test(text))
  return { line: line.trim() === '' ? '' : line, input, wider }
}

/**
 * Where a command runs. OpenCode's shell tool names its folder `workdir` and
 * runs there, whatever `cwd` says; other agents send `cwd`, or nothing, and
 * run in the session's folder. One said from the session's folder is resolved
 * here, once. One this desk cannot place is left unsaid rather than shown as
 * the session's folder: one under the agent's own `~`, another platform's
 * absolute path, a relative path with no folder to resolve it against, or a
 * `cwd` beside a `workdir` that names somewhere else.
 */
export const commandFolder = (input: Record<string, unknown>, sessionCwd: string): string | undefined => {
  const placed = (value: unknown): string | undefined => {
    if (typeof value !== 'string' || value.trim() === '' || /^~(?:$|[\\/])/.test(value)) return undefined
    if (/^[A-Za-z]:[\\/]|^\\\\/.test(value) && !isAbsolute(value)) return undefined
    if (!isAbsolute(value) && !isAbsolute(sessionCwd)) return undefined
    return resolve(sessionCwd, value)
  }
  if (!Object.hasOwn(input, 'workdir')) return typeof input.cwd !== 'string' || input.cwd === '' ? sessionCwd : isAbsolute(input.cwd) ? input.cwd : placed(input.cwd)
  const workdir = placed(input.workdir)
  if (workdir === undefined || Object.hasOwn(input, 'cwd') && placed(input.cwd) !== workdir) return undefined
  return workdir
}

/** Whether a permission request asks to switch the session's mode (ACP's `switch_mode`), such as leaving planning. */
export const permissionSwitchesMode = (update: AcpToolCallUpdate, previous: ToolItemState | undefined): boolean => {
  const pending = previous?.call.id === update.toolCallId ? previous : undefined
  const kind = !update.kind || update.kind === 'other' ? pending?.kind : update.kind
  return kind === 'switch_mode'
}

const changesOf = (update: AcpToolCallUpdate, cwd: string): readonly FileChange[] | undefined => {
  const changes = new Map<string, FileChange>()
  const regions = new Map<string, { count: number; delta: number }>()
  for (const block of diffBlocksOf(update)) {
    const path = resolve(cwd, block.path)
    const region = regions.get(path) ?? { count: 0, delta: 0 }
    const locations = Array.isArray(update.locations) ? update.locations.filter(location => location?.path === block.path) : []
    const location = locations[region.count]
    const line = typeof location?.line === 'number' && Number.isInteger(location.line) && location.line > 0 ? location.line : 1
    const change: FileChange = block.oldText === null
      ? { path, kind: { type: 'add' }, diff: block.newText }
      : { path, kind: { type: 'update' }, diff: unifiedDiff(block.oldText, block.newText, Math.max(1, line - region.delta), line) }
    const count = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g)?.length ?? 0
    regions.set(path, { count: region.count + 1, delta: region.delta + count(block.newText) - count(block.oldText ?? '') })
    const previous = changes.get(path)
    changes.set(path, previous ? { ...change, diff: previous.diff + change.diff } : change)
  }
  return changes.size ? [...changes.values()] : undefined
}

/** A display reply wholly inside one Markdown fence, as its body; anything else exactly as it came. */
const unfenced = (text: string | undefined): string | undefined => {
  const whole = text?.match(/^\s*```[\w+-]*[ \t]*\n([\s\S]*?)\n?```\s*$/)
  return whole && !/^\s*```/m.test(whole[1]!) ? `${whole[1]!}\n`.replace(/\n\n$/, '\n') : text
}

export const projectToolItem = (
  call: ToolCallItem,
  update: AcpToolCallUpdate,
  previous: ToolItemState | undefined,
  cwd: string,
): ToolItemState => {
  // Streamed input can already contain a description before the command or
  // path arrives. Keep those late fields as well as the first nonempty input.
  const incoming = objectOf(update.rawInput)
  if (incoming) call = { ...call, args: { ...objectOf(call.args), ...incoming } }
  const kind = update.kind ?? previous?.kind
  const title = update.title ?? previous?.title
  const locations = update.locations ?? previous?.locations
  let changes = changesOf({ ...update, locations }, cwd)
  const diffContent = changes ? update.content : previous?.diffContent
  changes ??= changesOf({ toolCallId: call.id, content: diffContent, locations }, cwd)
  if (!changes && kind === 'edit') changes = inputChangesOf(call, cwd)
  let item: ToolItemState['item'] = call
  const base = { id: call.id, status: call.status, startedAt: call.startedAt, completedAt: call.completedAt }
  if (kind === 'edit' || changes) {
    const byPath = new Map((changes ?? []).map(change => [change.path, change]))
    for (const path of editPathsOf(call.args, locations, cwd)) {
      if (!byPath.has(path)) byPath.set(path, { path, kind: { type: 'update' }, diff: '' })
    }
    changes = [...byPath.values()]
    // The tool reply is written for the model; a file card carries only changes.
    item = { ...base, type: 'fileChange', changes }
  } else if (kind === 'execute') {
    const command = shellCommandOf(call)
    // A meaningful title is the agent's narration. Preserve that existing
    // posture; generic shell labels and command-only titles use CommandItem.
    if (command && !call.result?.some(part => part.type === 'image') && (!title || /^(terminal|bash|shell|execute|command)$/i.test(title.trim()) || title === command || title === `Run ${command.length > 60 ? `${command.slice(0, 57)}…` : command}` || title === `\`${command}\``)) {
      const text = call.result?.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
      const stored = call.result?.find(part => part.type === 'json')
      const raw = stored?.type === 'json' ? stored.value : undefined
      const envelope = objectOf(raw)
      const success = objectOf(envelope?.success)
      const output = success ?? envelope
      const printed = [output?.stdout, output?.stderr].filter((value): value is string => typeof value === 'string').join('')
      const blocks = Array.isArray(raw) ? raw.flatMap(part => {
        const block = objectOf(part)
        return block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []
      }).join('\n') : ''
      // stdout and stderr are the program's own; a reply's text is written for display, and an agent may wrap the whole
      // of it in one Markdown fence (```console … ```), which is presentation, not output.
      const outputText = printed && typeof raw !== 'string' ? printed : unfenced(typeof raw === 'string' ? raw : blocks || text)
      const exitCode = output?.exitCode ?? output?.exit_code
      const confirmed = success !== null || envelope?.success === true
      const launched = call.status === 'completed' && envelope?.isBackground === true &&
        envelope.error == null && output?.error == null &&
        (confirmed ? exitCode == null || exitCode === 0 : !('success' in envelope) && exitCode === 0)
      item = {
        ...base, type: 'command', command, cwd: typeof objectOf(call.args)?.cwd === 'string' ? objectOf(call.args)!.cwd as string : cwd, origin: 'agent', actions: [{ type: 'unknown', command }],
        ...(outputText ? { output: outputText } : {}),
        ...(launched ? { startedInBackground: true } : typeof exitCode === 'number' ? { exitCode } : {}),
      }
    }
  }
  return { call, kind, title, diffContent, locations, item }
}
