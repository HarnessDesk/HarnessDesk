import { unwrapGitCommand } from '@harnessdesk/protocol'
import type { AgentItem, FileChange, ItemStatus, Turn } from '@harnessdesk/protocol'

import { elapsedSince, instant } from './clock'
import { changeLines, countChanges, splitByFile } from '../editor'
import { readToolResult } from './tool-result'
import { browserDoing, isBrowserCall } from './browser-stretch'
import { planOf } from './todos'
import { GROUP_THRESHOLD, describedTitle, editedPathOf, isDeclined, isDescribed, isPlanCall, isSilentReasoning, toolCallVerb } from './group-items'

/**
 * A turn, as the transcript lays it out: the prompt, the work, the answer.
 *
 * Agents narrate while they work and then answer; rendered as one flat list
 * the answer is the last thing in a column of steps. Codex's desktop app
 * folds the work under "Worked for 1m 14s" and leaves the answer standing,
 * which is the shape a person reading back actually wants. This is the split
 * — pure, so it can be tested without a DOM.
 *
 * And the fold's one line (`describeTurnWork`), which also decides whether a
 * finished turn's work reads back standing or folded. It folds by
 * information: steps the app could only template fold to a count, and so
 * does a turn of more than a few steps the agent described in its own words,
 * because past a few a list of sentences stops being read. One to a few
 * sentences stand, because there the sentences are the record.
 */

export interface TurnView {
  /** What the person sent: the user message(s) that opened the turn, under a carry-on marker that opens it. */
  readonly prompt: readonly AgentItem[]
  /** Narration, reasoning and steps, in order. Empty for a plain answer. */
  readonly work: readonly AgentItem[]
  /** The assistant's final-phase messages, in order. */
  readonly answer: readonly AgentItem[]
  /** Errors and other things that belong after the answer. */
  readonly trailing: readonly AgentItem[]
  /**
   * What closes the turn, below its failure line: a carry-on marker recorded
   * into the turn that hit the limit (see `closesTurn`).
   */
  readonly closing: readonly AgentItem[]
  /** Every file change the turn reported, in order. */
  readonly changes: readonly FileChange[]
}

const isAnswer = (item: AgentItem): boolean =>
  item.type === 'assistantMessage' && item.phase !== 'commentary'

const failedResult = (value: unknown): boolean => {
  const reading = readToolResult(value)
  return (reading.kind === 'command' && typeof reading.exitCode === 'number' && reading.exitCode !== 0) || ((reading.kind === 'output' || reading.kind === 'blocks') && reading.error)
}

/** The status a reader sees after a step has supplied its final result. */
export const effectiveItemStatus = (item: AgentItem): ItemStatus | undefined => {
  if (!('status' in item)) return undefined
  if (item.status !== 'completed') return item.status
  if (item.type === 'toolCall' && item.error) return 'failed'
  // A result that says so itself: a command record that exited non-zero, or
  // an output flagged as an error. Read the way the transcript draws it, so
  // an "Exit code 1" line never sits under a success mark.
  if (item.type === 'toolCall' && item.result?.some((part) => part.type === 'json' && failedResult(part.value))) return 'failed'
  if (item.type === 'command' && typeof item.exitCode === 'number' && item.exitCode !== 0) return 'failed'
  return item.status
}

/**
 * What opens a turn: the person's message, or a notice standing in for one —
 * the command echo or background-task report the turn actually began with.
 * A notice belongs beside the prompt rather than inside the work fold, where
 * a turn that is nothing but a notice would fold away to nothing.
 *
 * And a review's start: Codex opens a review turn with it, ahead of the
 * review's own request, and counted as work it took the request into the
 * fold with it — the turn then opened on "Worked" with no ask above it.
 */
const opensTurn = (item: AgentItem): boolean =>
  item.type === 'userMessage' || item.type === 'notice' || (item.type === 'review' && item.phase === 'entered')

/**
 * A carry-on marker is hoisted out of the run of the turn it was recorded
 * into, so it always stands between the turn that stopped and the one that
 * carried on. Where it goes follows what it says, because the host records
 * each phase into a known turn:
 *
 * - `switched`, `resumed` and `arrived` are recorded into the turn that
 *   continues — on the new account, after the reset, or as the first turn of
 *   the conversation a handoff made — so they open it, above its prompt.
 * - `left`, `waiting`, `stopped` and `exhausted` are recorded into the turn
 *   that hit the limit, with nothing running after it, so they close it,
 *   below its failure line.
 *
 * Read by phase rather than by the turn's status: a continuing turn can fail
 * at a limit of its own, and its `switched` still belongs on top.
 */
const closesTurn = (item: Extract<AgentItem, { type: 'carryOn' }>): boolean =>
  item.phase === 'left' || item.phase === 'waiting' || item.phase === 'stopped' || item.phase === 'exhausted'

export const splitTurn = (turn: Turn): TurnView => {
  const prompt: AgentItem[] = []
  const work: AgentItem[] = []
  const answer: AgentItem[] = []
  const trailing: AgentItem[] = []
  const closing: AgentItem[] = []
  const opening: AgentItem[] = []
  const changes: FileChange[] = []
  // The answer is the run of final-phase messages the turn ends on — not
  // every final-phase message in it. An agent that narrates between tool
  // calls without marking the narration as commentary (Claude Code does not)
  // would otherwise have all its prose pooled below the fold and all its
  // steps pooled inside it, the two halves of the same story torn apart.
  // Errors and empty reasoning may sit among the closing messages without
  // ending the run.
  let boundary = turn.items.length
  for (let index = turn.items.length - 1; index >= 0; index -= 1) {
    const item = turn.items[index] as AgentItem
    if (item.type === 'error' || item.type === 'publication' || item.type === 'carryOn' || (item.type === 'notice' && item.kind) || isSilentReasoning(item)) continue
    if (!isAnswer(item)) break
    boundary = index
  }
  turn.items.forEach((item, index) => {
    if (item.type === 'carryOn') {
      ;(closesTurn(item) ? closing : opening).push(item)
      return
    }
    if (item.type === 'publication' || item.type === 'notice' && item.kind) {
      trailing.push(item)
      return
    }
    if (opensTurn(item) && work.length === 0 && answer.length === 0) {
      prompt.push(item)
      return
    }
    // Only a write that happened: one still waiting for an answer, or one the
    // person declined, is not a change the turn left behind (#2355).
    if (item.type === 'fileChange' && item.status !== 'declined' && item.status !== 'failed' && !(item.status === 'inProgress' && turn.status === 'inProgress')) changes.push(...item.changes)
    if (index >= boundary && isAnswer(item)) {
      answer.push(item)
      return
    }
    if (item.type === 'error') {
      trailing.push(item)
      return
    }
    work.push(item)
  })
  return { prompt: [...opening, ...prompt], work, answer, trailing, closing, changes }
}

/**
 * Whether the boundary above a turn already carries a carry-on marker's rule:
 * the turn opens with one, or the turn before it closed with one. The marker
 * is then the only rule there; a turn separator beside it would stack two.
 */
export const carryOnAtBoundary = (previous: Turn | undefined, turn: Turn): boolean =>
  turn.items.some((item) => item.type === 'carryOn' && !closesTurn(item)) ||
  (previous?.items.some((item) => item.type === 'carryOn' && closesTurn(item)) ?? false)

/** The per-file totals of a turn, one row per path, last change wins the kind. */
export interface FileTotal {
  readonly path: string
  readonly kind: FileChange['kind']['type']
  readonly added: number
  readonly removed: number
  /** A binary file has no line counts to show. */
  readonly binary?: true
}

/**
 * Where one patch's added and removed lines sit, read from its hunk headers,
 * and how it moves every line it did not touch; `null` for a patch without
 * numbered hunks, which says what it changed but not where.
 */
interface Placed {
  /** Each removed line's old line number, in order. */
  readonly removedAt: readonly number[]
  /** Each added line's new line number, and the run of changes it belongs to. */
  readonly addedAt: readonly { readonly line: number; readonly run: number }[]
  /** Each run of adjacent changes: the old lines it spans, and where it starts in the new file. */
  readonly runs: readonly { readonly oldFrom: number; readonly oldTo: number; readonly newAt: number }[]
  /** Where an untouched old line, or an insertion point before one, is after the patch. */
  readonly after: (old: number) => number
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:[ \r]|$)/

const placeOf = (change: FileChange, expected: { added: number; removed: number }): Placed | null => {
  if (change.kind.type === 'add' && !/^@@ /m.test(change.diff)) {
    // A new file's whole content: its lines are 1 to N, and nothing was there before.
    return { removedAt: [], addedAt: Array.from({ length: expected.added }, (_, at) => ({ line: at + 1, run: 0 })), runs: [{ oldFrom: 1, oldTo: 1, newAt: 1 }], after: (old) => old + expected.added }
  }
  const removedAt: number[] = []
  const addedAt: { line: number; run: number }[] = []
  const runs: { oldFrom: number; oldTo: number; newAt: number }[] = []
  const context = new Map<number, number>()
  const hunks: { oldEnd: number; newEnd: number }[] = []
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0
  let run: { oldFrom: number; oldTo: number; newAt: number } | null = null
  const close = (): void => {
    if (run) { run.oldTo = oldLine; runs.push(run); run = null }
  }
  for (const raw of change.diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const mark = raw[0]
      if (mark === '\\') continue
      if (mark === '-' && oldLeft > 0) {
        run ??= { oldFrom: oldLine, oldTo: oldLine, newAt: newLine }
        removedAt.push(oldLine)
        oldLine += 1; oldLeft -= 1
      } else if (mark === '+' && newLeft > 0) {
        run ??= { oldFrom: oldLine, oldTo: oldLine, newAt: newLine }
        addedAt.push({ line: newLine, run: runs.length })
        newLine += 1; newLeft -= 1
      } else if ((mark === ' ' || raw === '' || raw === '\r') && oldLeft > 0 && newLeft > 0) {
        close()
        context.set(oldLine, newLine)
        oldLine += 1; newLine += 1; oldLeft -= 1; newLeft -= 1
      } else return null
      if (oldLeft === 0 && newLeft === 0) { close(); hunks.push({ oldEnd: oldLine, newEnd: newLine }) }
      continue
    }
    const header = HUNK_HEADER.exec(raw)
    if (!header) continue
    oldLeft = header[2] === undefined ? 1 : Number(header[2])
    newLeft = header[4] === undefined ? 1 : Number(header[4])
    // An empty side names the line before the change, not the first in it.
    oldLine = Number(header[1]) + (oldLeft === 0 ? 1 : 0)
    newLine = Number(header[3]) + (newLeft === 0 ? 1 : 0)
    if (oldLeft === 0 && newLeft === 0) return null
  }
  if (oldLeft > 0 || newLeft > 0) return null
  // Placed only when it reads the same lines `changeLines` counts.
  if (removedAt.length !== expected.removed || addedAt.length !== expected.added) return null
  const after = (old: number): number => {
    const kept = context.get(old)
    if (kept !== undefined) return kept
    const inRun = runs.find((one) => old >= one.oldFrom && old <= one.oldTo)
    if (inRun) return inRun.newAt
    let shift = 0
    for (const hunk of hunks) if (hunk.oldEnd <= old) shift = hunk.newEnd - hunk.oldEnd
    return old + shift
  }
  return { removedAt, addedAt, runs, after }
}

/** A line the turn has added so far, or one it has removed, and where it is now: `null` once no patch says. */
interface Held { readonly text: string; at: number | null }

/** Net `+N −M` over every edit to one file, in order. See `totalsByFile`. */
class NetCount {
  added = 0
  removed = 0
  seen = 0
  #added: Held[] = []
  #removed: Held[] = []

  /* A line the agent added and a later edit took out again is no change, and
     one it took out and a later edit wrote back is none either. Lines inside
     one patch never cancel each other: a removal and an addition of the same
     text in one patch is a move, which git counts as +1 −1.

     Where both patches say where their lines are, only the same line
     cancels: a later removal of the very line an edit added, or an addition
     written back into the place a line was taken from. Text alone cannot say
     that when the file holds the same line twice, and a line moved there
     would vanish from the count. A patch that does not say where is matched
     by text, and only lines with some text in the second direction: a `}`
     or a blank line removed here and added there is a move. */
  take(change: FileChange): void {
    const { added, removed } = changeLines(change)
    this.seen += added.length + removed.length
    const placed = placeOf(change, { added: added.length, removed: removed.length })
    const takenAdded = new Set<number>()
    const takenRemoved = new Set<number>()
    const priorAdded = this.#added.filter((held) => {
      const at = placed && held.at !== null
        ? removed.findIndex((text, index) => !takenRemoved.has(index) && placed.removedAt[index] === held.at && text === held.text)
        : removed.findIndex((text, index) => !takenRemoved.has(index) && text === held.text)
      if (at < 0) return true
      takenRemoved.add(at)
      this.added -= 1
      return false
    })
    const priorRemoved = this.#removed.filter((held) => {
      const at = placed && held.at !== null
        ? added.findIndex((text, index) => {
            if (takenAdded.has(index) || text !== held.text) return false
            const run = placed.runs[placed.addedAt[index]!.run]
            return run !== undefined && held.at! >= run.oldFrom && held.at! <= run.oldTo
          })
        : added.findIndex((text, index) => !takenAdded.has(index) && text === held.text && text.trim().length > 2)
      if (at < 0) return true
      takenAdded.add(at)
      this.removed -= 1
      return false
    })
    // What is left stands, each line where this patch moved it.
    for (const held of [...priorAdded, ...priorRemoved]) held.at = placed && held.at !== null ? placed.after(held.at) : null
    removed.forEach((text, index) => {
      if (takenRemoved.has(index)) return
      const old = placed?.removedAt[index]
      priorRemoved.push({ text, at: old === undefined ? null : placed!.after(old) })
      this.removed += 1
    })
    added.forEach((text, index) => {
      if (takenAdded.has(index)) return
      priorAdded.push({ text, at: placed?.addedAt[index]?.line ?? null })
      this.added += 1
    })
    this.#added = priorAdded
    this.#removed = priorRemoved
  }
}

/**
 * Whether a turn has a files card: an edit the agent reported, or a diff of
 * its own, which also lists what a shell command wrote when no edit did.
 */
export const hasTurnFiles = (changes: readonly FileChange[], turn: Pick<Turn, 'diff'>): boolean =>
  changes.length > 0 || (turn.diff ?? '').trim().length > 0

/**
 * The repository's root, spelled the way the conversation's folder is: what a
 * turn's diff and the working tree's paths are written from. A conversation
 * may run in a folder below it, and its folder may be spelled through a link
 * Git resolves (`/tmp` for `/private/tmp`), so the root is the folder with
 * the part Git found it below taken off its end. Without Git's answer, the
 * folder is all there is.
 */
export const repositoryRootFor = (
  cwd: string,
  status: { readonly root: string; readonly resolvedRoot?: string } | null,
): string => {
  if (!status) return cwd
  const root = status.root.replace(/\/$/, '')
  const resolved = status.resolvedRoot?.replace(/\/$/, '')
  const folder = cwd.replace(/\/$/, '')
  if (resolved === undefined) return root
  if (resolved === root) return folder
  if (!resolved.startsWith(`${root}/`)) return root
  const below = resolved.slice(root.length + 1)
  return folder.endsWith(`/${below}`) ? folder.slice(0, folder.length - below.length - 1) : root
}

/**
 * One row per file the turn changed, with the turn's *net* change in it.
 *
 * The turn's own aggregated diff (`turn.diff`, which Review's "This turn"
 * reads too) is the first source: its per-file counts are the same numbers
 * Review shows, and a file in it that no edit item reported — one a shell
 * command wrote — gets its row here as well. Without one, the counts come
 * from the agent's edits, cancelling the lines a later edit took out again,
 * so a file edited three times is not three times its change (#2297).
 */
export const totalsByFile = (
  changes: readonly FileChange[],
  turnDiff: string | null | undefined = null,
  root: string | null = null,
): FileTotal[] => {
  const byPath = new Map<string, { first: FileChange['kind']['type']; kind: FileChange['kind']['type']; moved: string | null; net: NetCount }>()
  for (const change of changes) {
    const path = [...byPath].find(([, held]) => held.moved === change.path)?.[0] ?? change.path
    const held = byPath.get(path) ?? { first: change.kind.type, kind: change.kind.type, moved: null, net: new NetCount() }
    held.kind = change.kind.type
    if (change.kind.type === 'update' && change.kind.movePath) held.moved = change.kind.movePath
    held.net.take(change)
    byPath.set(path, held)
  }
  type Row = FileTotal & { readonly moved: string | null }
  const rows: Row[] = []
  for (const [path, { first, kind, moved, net }] of byPath) {
    // A scratch file made and removed in the same turn left nothing behind.
    if (first === 'add' && kind === 'delete') continue
    // Edited and edited back: nothing changed, which git would not list.
    if (kind === 'update' && net.seen > 0 && net.added === 0 && net.removed === 0 && !moved) continue
    rows.push({ path, kind, moved, added: net.added, removed: net.removed })
  }
  const plain = ({ moved: _moved, ...row }: Row): FileTotal => row
  const aggregate = turnDiff && turnDiff.trim().length > 0 ? splitByFile(turnDiff).filter((file) => file.path) : []
  if (aggregate.length === 0) return rows.map(plain)
  /* Paths are compared as root-joined absolute paths, never by suffix: the
     aggregate names files relative to the repository, and `a/index.ts` is not
     `b/a/index.ts`. A rename is one file under two names, so a row matches the
     entry that names either of its ends. */
  const absolute = (path: string): string => (root && !path.startsWith('/') ? `${root.replace(/\/$/, '')}/${path}` : path)
  const ends = (file: { path: string; diff: string }): string[] => {
    const from = /^rename from (.+)$/m.exec(file.diff)?.[1]
    return [file.path, ...(from ? [from] : [])].map(absolute)
  }
  const covered = new Set<number>()
  const merged: FileTotal[] = rows.map((row) => {
    const mine = [row.path, ...(row.moved ? [row.moved] : [])].map(absolute)
    const at = aggregate.findIndex((entry) => ends(entry).some((end) => mine.includes(end)))
    if (at < 0) return plain(row)
    covered.add(at)
    return plain({ ...row, ...countOf(aggregate[at]!.diff) })
  })
  aggregate.forEach((file, at) => {
    if (covered.has(at)) return
    const kind = /^new file mode /m.test(file.diff) ? 'add' : /^deleted file mode /m.test(file.diff) ? 'delete' : 'update'
    merged.push({ path: absolute(file.path), kind, ...countOf(file.diff) })
  })
  return merged
}

const BINARY = /^(?:Binary files .* differ|GIT binary patch)$/m
const countOf = (diff: string): { added: number; removed: number; binary?: true } =>
  BINARY.test(diff) ? { added: 0, removed: 0, binary: true } : countChanges(diff)

/** Explicit write operands only; scripts and implicit tree-wide writes cannot
 * prove which already-dirty files belong to this turn. Quotes stay together so
 * a command mentioned in an echo or a sed expression is never run here. */
const writeOperands = (command: string): string[] => {
  const tokens = command.match(/(?:[^\s'"\\;&|<>()]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|\d*(?:>>?|<<?)&?|&>>?|&&|\|\||[;&|()\n]/g) ?? []
  const word = (token: string): string => token.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'|\\(.)/g, (_match, double: string | undefined, single: string | undefined, escaped: string | undefined) => double ?? single ?? escaped ?? '')
  const writes: string[] = []
  let words: string[] = []
  const take = (): void => {
    const [verb, ...args] = words
    const operands = args.filter((arg) => !arg.startsWith('-'))
    if (verb === 'cp') writes.push(...operands.slice(-1))
    else if (verb === 'mv' || verb === 'rm' || verb === 'touch' || verb === 'tee') writes.push(...operands)
    else if (verb === 'sed') {
      let script = false
      let inPlace = false
      const files: string[] = []
      for (let at = 0; at < args.length; at += 1) {
        const arg = args[at]!
        if (arg === '-e' || arg === '-f') { script = true; at += 1 }
        else if (arg === '-i') { inPlace = true; if (args[at + 1] === '') at += 1 }
        else if (/^-\w*i/.test(arg)) inPlace = true
        else if (arg.startsWith('-')) continue
        else if (!script) script = true
        else files.push(arg)
      }
      if (inPlace) writes.push(...files)
    } else if (verb === 'git' && ['checkout', 'restore', 'reset', 'clean'].includes(args[0] ?? '')) {
      const separator = args.indexOf('--')
      if (separator >= 0) writes.push(...args.slice(separator + 1))
      else if (args[0] === 'restore' || args[0] === 'clean') writes.push(...operands.slice(1))
    }
    words = []
  }
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]!
    if (/^(?:&&|\|\||[;&|()\n])$/.test(token)) take()
    else if (/^(?:\d*|&)(?:>>?|<<?)&?$/.test(token)) {
      const target = tokens[++at]
      if (target && /^(?:\d*|&)>>?$/.test(token)) writes.push(word(target))
    } else words.push(word(token))
  }
  take()
  return writes.filter((path) => !/^(?:\/dev\/null$|\/tmp\/|\/var\/|\/private\/)/.test(path))
}

/**
 * Which of the working tree's changed paths this turn's own shell commands
 * name. The renderer has no snapshot of what was already dirty when the turn
 * began, so a count of "everything dirty" would charge the person's earlier
 * work, and the previous turn's, to this one. A path written out in a command
 * that can write is evidence that is this turn's. Build output and files a
 * script writes by itself are not named, and are not counted.
 */
export const shellWrittenPaths = (turn: Turn, dirty: readonly string[], root: string | null = null): string[] => {
  const base = root ? root.replace(/\/$/, '') : null
  const commands = turn.items
    .flatMap((item) => (item.type === 'command' ? [{ text: unwrapGitCommand(item.command), cwd: item.cwd }] : []))
    .map(({ text, cwd }) => {
      // The command's directory below the repository root, which its relative
      // paths are written from; null when it ran outside the repository.
      const below = base && cwd === base ? '' : base && cwd.startsWith(`${base}/`) ? cwd.slice(base.length + 1).replace(/\/$/, '') : null
      return { paths: writeOperands(text).map((path) => path.replace(/^\.\//, '')), below }
    })
  if (commands.length === 0) return []
  return dirty.filter((path) => commands.some(({ paths, below }) => {
    if (base && paths.includes(`${base}/${path}`)) return true
    if (below === null) return base === null ? paths.includes(path) : false
    if (below === '') return paths.includes(path)
    // From a subdirectory a path is named relative to it (`generated.ts`),
    // or climbs back out of it (`../other.ts`).
    if (path.startsWith(`${below}/`)) return paths.includes(path.slice(below.length + 1))
    const depth = below.split('/').length
    return paths.includes(`${'../'.repeat(depth)}${path}`)
  }))
}

/**
 * What the agent is doing right now, for the live line under "Working for".
 *
 * `writing` says whether text is arriving this second (the turn's last item
 * is a message being written, which wears its own caret). When it is not and
 * no step is in progress, the agent is between steps — a model at a high
 * effort spends a minute there with nothing to stream — and that is
 * "Thinking", never a blank line that reads as a hang.
 */
export const liveActivity = (work: readonly AgentItem[], { writing = true }: { readonly writing?: boolean } = {}): string | null => {
  for (let index = work.length - 1; index >= 0; index -= 1) {
    const item = work[index] as AgentItem
    if ('status' in item && item.status === 'inProgress') return activityLabel(item)
  }
  const last = work[work.length - 1]
  if (last?.type === 'reasoning') return isSilentReasoning(last) ? 'Thinking' : (last.summary[0] ?? 'Thinking')
  return writing ? null : 'Thinking'
}

/**
 * When the step `liveActivity` names began, as far as the items say: the
 * running item's start, the thought's start, or — thinking between steps —
 * when the last step finished. Undefined when nothing says, so a caller can
 * fall back to the moment it first saw the step.
 */
export const liveActivitySince = (work: readonly AgentItem[]): number | undefined => {
  for (let index = work.length - 1; index >= 0; index -= 1) {
    const item = work[index] as AgentItem
    if ('status' in item && item.status === 'inProgress') return item.startedAt
  }
  const last = work[work.length - 1]
  if (!last) return undefined
  return last.type === 'reasoning' ? last.startedAt : last.completedAt
}

export const activityLabel = (item: AgentItem): string => {
  switch (item.type) {
    case 'command': {
      const first = item.actions[0]
      if (first?.type === 'read') return `Reading ${first.name}`
      if (first?.type === 'search') return first.query ? `Searching for ${first.query}` : 'Searching'
      if (first?.type === 'listFiles') return 'Listing files'
      return `Running ${unwrapGitCommand(item.command).slice(0, 80)}`
    }
    case 'toolCall': {
      // A browser step says what it is doing, in the same words as its card.
      const tool = item.tool
      return isBrowserCall(item) ? browserDoing(item) : tool
    }
    case 'fileChange':
      return item.changes.length === 1 ? `Editing ${item.changes[0]?.path.split('/').pop() ?? 'a file'}` : `Editing ${item.changes.length} files`
    case 'webSearch':
      return `Searching the web for ${item.query}`
    case 'subagent':
      return 'Running a sub-agent'
    case 'reasoning':
      return isSilentReasoning(item) ? 'Thinking' : (item.summary[0] ?? 'Thinking')
    default:
      return 'Working'
  }
}

/** "39s", "1m 14s", "13m 42s", "1h 3m". */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

/**
 * How long a turn has taken, or took: measured by the runtime when it says.
 *
 * A runtime that stamps a turn with something that is not a wall-clock instant
 * — a fixture's `1`, a timestamp still in seconds — gets no duration at all.
 * "Working…" is true; "Working for 496541h 26m" is the epoch showing through.
 */
export const elapsedOf = (turn: Turn, now: number): number | null => {
  if (turn.status === 'inProgress') return elapsedSince(turn.startedAt, now)
  // A completed turn under a second is a replay stamped with load time, or
  // a duration the runtime never kept; "Worked for 0s" over two minutes of
  // work is the stamp showing, so the line drops the time instead.
  const kept = typeof turn.durationMs === 'number' ? turn.durationMs : null
  const measured = kept ?? elapsedSince(turn.startedAt, instant(turn.completedAt) ?? now)
  return measured !== null && measured >= 1000 ? measured : null
}

/** The one line that stands in for a folded turn. */
export interface TurnWorkLine {
  /** "Working for 18s" · "Worked for 25s" · "Stopped after 12s". */
  readonly head: string
  /**
   * What it amounted to. For a turn that stands, the agent's own sentences —
   * "Read the limiter · Find every caller of take" — then a count of the
   * steps it did not describe: "read 2 files". For a turn that folds, the
   * count of everything, described steps included: "ran 12 commands, edited
   * 4 files". Empty when there is nothing to say.
   */
  readonly receipt: string
  /** Something went wrong: the head keeps its warning posture while folded. */
  readonly trouble: boolean
  /** Failed steps, kept separate so the receipt can use danger ink. */
  readonly failed: number
  /** Declined steps, kept separate because refusal is not failure. */
  readonly declined: number
  /** The work carries at least one step the agent described in its own words. */
  readonly informative: boolean
  /**
   * The finished turn reads back standing rather than folded: it has a few
   * described steps and no more (`STANDING_SENTENCES`), and those sentences
   * are its record. A turn of templated steps folds to its count, and so does
   * a turn of more sentences than that — past a few, a list of sentences is
   * scrolled past rather than read, and the count says it in one line.
   * Always false while the turn runs: the live posture is the component's.
   */
  readonly stands: boolean
}

/**
 * How many described steps a finished turn may have and still stand open.
 *
 * The transcript's own small number (`GROUP_THRESHOLD`), read one step
 * later: three templated labels already say less than a count of them, but
 * three sentences are still read at a glance, as one short paragraph. A
 * fourth makes it a list, and a list of "Run the tests", "Check the cart
 * module", "Run the tests again" between a question and its answer is what a
 * reader scrolls past. Reusing the number keeps the rule one the transcript
 * already has rather than a second constant to tune.
 */
export const STANDING_SENTENCES = GROUP_THRESHOLD

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/**
 * What the turn amounted to, counted off the items.
 *
 * Codex folds a two-minute turn into "Worked for 2m 04s" and throws away what
 * it did — which is the half a person scrolling back is looking for. The count
 * costs nothing to keep and rides on the same line.
 *
 * A shell command is only "a command" when it was not really a read or a
 * search: `sed -n 1,80p file` classified as a read is six reads, not six
 * commands, and saying "ran 6 commands" would misdescribe a read-only pass.
 *
 * An ACP agent sends every step as a `toolCall`, so counting by item type
 * alone said "called 47 tools" for a Claude Code turn whose own body — which
 * asks `toolCallVerb` — said "ran 44 commands, read 3 files". The header and
 * the thing it heads now read the same items the same way.
 *
 * A plan-shaped tool call in `work` is folded into "updated the plan" by the
 * loop below, once, however many times the agent rewrote its list.
 * `planWithNoToolCall` covers the other shape: a turn's own ACP `plan`
 * update with no such call anywhere — it is not a tool call, so there is
 * nothing here for the loop to find — and without it the fold's receipt
 * said nothing happened in a turn that only ever set its plan.
 */
const tally = (work: readonly AgentItem[], planWithNoToolCall: boolean): string[] => {
  const paths = new Set<string>()
  let ran = 0
  let read = 0
  let searched = 0
  let tools = 0
  let planned = false

  for (const item of work) {
    /* A step still running is not yet a thing the turn did. `runsOf` in
       `turn-summary.ts` has always skipped one; counting it here made an
       interrupted turn read "ran 1 command" over a summary row that had
       vanished entirely, because that side had nothing left to report. */
    if ('status' in item && item.status === 'inProgress') continue
    /* Nor is a step the person declined: it never started, so "ran 7
       commands" over six that ran and one refused overstates the turn. The
       refusal has its own count beside the receipt. A failed step did start
       — the command ran and exited non-zero, the edit was attempted — so it
       stays in "ran" and is said again as "1 failed". */
    if (isDeclined(item)) continue
    switch (item.type) {
      case 'fileChange':
        for (const change of item.changes) paths.add(change.path)
        break
      case 'command': {
        const action = item.actions[0]?.type
        if (action === 'read') read += 1
        else if (action === 'search') searched += 1
        else ran += 1
        break
      }
      case 'webSearch':
        searched += 1
        break
      case 'toolCall':
        // A call that writes the turn's task list is the plan changing, not
        // a tool the reader needs counted: however often an agent rewrites
        // its list, the receipt says so once. Read by `planOf` — the same
        // reading the Tasks panel uses, so a list under some other key is a
        // tool, and a cleared list is still the plan changing — and only
        // when the write went through.
        if (planOf(item.args) !== null) {
          if (effectiveItemStatus(item) !== 'failed') planned = true
          break
        }
        // ACP flattens every step to a tool call; the arguments still say
        // what it was, and "ran 3 commands, read 2 files" is the receipt
        // where "called 5 tools" is a shrug.
        switch (toolCallVerb(item)) {
          case 'command':
            ran += 1
            break
          case 'read':
            read += 1
            break
          case 'search':
            searched += 1
            break
          case 'fileChange':
            {
              // Counted as a path, like a native file change, so two edits of
              // one file are one file.
              const path = editedPathOf(item)
              if (path !== null) paths.add(path)
            }
            break
          default:
            tools += 1
        }
        break
      default:
        break
    }
  }

  const parts: string[] = []
  if (paths.size > 0) parts.push(`edited ${plural(paths.size, 'file')}`)
  if (ran > 0) parts.push(`ran ${plural(ran, 'command')}`)
  if (read > 0) parts.push(`read ${plural(read, 'file')}`)
  if (searched > 0) parts.push(`searched ${plural(searched, 'time')}`)
  if (tools > 0) parts.push(`called ${plural(tools, 'tool')}`)
  // Either the loop above found a plan-shaped call to fold in, or
  // `describeTurnWork` found none but the turn has a plan of its own —
  // never both at once, since finding one here is exactly what makes the
  // other false, but said once regardless of which one it was.
  if (planned || planWithNoToolCall) parts.push('updated the plan')
  return parts
}

/** Steps that ended badly, in the words the header uses for them. */
const troubles = (work: readonly AgentItem[]): { readonly failed: number; readonly declined: number } => {
  let failed = 0
  let declined = 0
  /* `summariseTurn` calls a completed command with a non-zero exit a failure
     and puts it in the row's own count; this read only `status`, so the fold
     line above it stayed untinted and folded a turn whose tests had just gone
     red. The two now agree on what went wrong. */
  for (const item of work) {
    const status = effectiveItemStatus(item)
    if (status === 'declined') declined += 1
    else if (status === 'failed') failed += 1
  }
  return { failed, declined }
}

/**
 * The header of a turn's work: how long, what it amounted to, whether it hurt.
 *
 * Trouble is the reason this is not merely cosmetic. A turn that was blocked,
 * declined or interrupted folds away exactly like a clean one unless something
 * says otherwise, and a UI that hides a blocked command behind "Worked for 4s"
 * is quiet rather than reliable. The receipt keeps declined and failed counts
 * distinct so the closed fold can state both without opening thousands of
 * pixels of output.
 */
export const describeTurnWork = (
  turn: Turn,
  work: readonly AgentItem[],
  now: number,
): TurnWorkLine => {
  const elapsed = elapsedOf(turn, now)
  const running = turn.status === 'inProgress'
  const took = elapsed !== null ? formatElapsed(elapsed) : null

  // A turn cut off (the app quit mid-step) is a stop whose reason the line
  // below says, not work that failed: its pending step is not counted.
  const cutOff = turn.status === 'failed' && turn.error?.code === 'interrupted'
  const head = running
    ? took !== null
      ? `Working for ${took}`
      : 'Working…'
    : turn.status === 'interrupted' || cutOff
      ? took !== null
        ? `Stopped after ${took}`
        : 'Stopped'
      : took !== null
        ? `Worked for ${took}`
        : 'Worked'

  const interrupted = new Set(cutOff ? turn.interruptedItems : [])
  const hurt = troubles(work.filter((item) => !interrupted.has(item.id)))
  const trouble = !running && turn.status !== 'completed' && (hurt.failed > 0 || hurt.declined > 0 || (!cutOff && turn.status === 'failed'))
  const said = work.map(describedTitle).filter((title): title is string => title !== null)
  const informative = said.length > 0

  // While it runs the live line already says what is happening; a count that
  // changes every second under it is noise, not information.
  if (running) return { head, receipt: '', trouble: false, failed: 0, declined: 0, informative, stands: false }

  // A few sentences stand, and are their own receipt; more than a few fold,
  // and the count of everything is. A plan write is not a step of the work
  // even when the agent titled it — the list it wrote is drawn as a list,
  // and three sentences beside it are still three — so it does not count
  // toward the limit. Trouble does not hold a long turn open either: a
  // failed or interrupted turn folds the same way, its warning ink and its
  // failed and declined counts on the folded line.
  const steps = work.filter((item) => isDescribed(item) && !isPlanCall(item)).length
  const stands = informative && steps <= STANDING_SENTENCES
  // Checked against the whole turn, not what is counted: a plan tool call is
  // already described and filtered out of a standing turn's count, and
  // asking that remainder would have found no tool call there either way
  // and said the plan twice.
  const planWithNoToolCall = (turn.plan?.length ?? 0) > 0 && !work.some(isPlanCall)
  // Standing: the sentences first, as the agent wrote them, then the count of
  // what it did not describe — what a person scrolling back is looking for,
  // on the one line that stands for the turn when it is closed by hand.
  // Folded: every step counted by what it did, the sentences one click away
  // in the rows. Twelve sentences joined on one line would be the busy list
  // again, cut off at the window's edge.
  const counted = tally(stands ? work.filter((item) => !isDescribed(item)) : work, planWithNoToolCall)
  const parts = [...(stands ? [said.join(' · ')] : []), ...(counted.length > 0 ? [counted.join(', ')] : [])]
  // An interrupted turn is asked one question above all others, and the items
  // answer it: nothing was written, or these files were.
  if (turn.status === 'interrupted' && parts.length === 0) {
    return { head, receipt: 'nothing was written', trouble, informative, stands, ...hurt }
  }
  return { head, receipt: parts.join(' · '), trouble, informative, stands, ...hurt }
}
