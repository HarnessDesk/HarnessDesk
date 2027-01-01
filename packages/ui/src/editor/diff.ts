import { HUNK, HUNK_LINE, classifier, withoutCr, parseDiff, type DiffLine, type LineKind } from '@harnessdesk/protocol'
import { lineShown } from '../lib/escape-controls'
export { parseDiff, isBinaryDiff, fileDiffState, splitByFile, type FileDiff, type DiffLine, type LineKind } from '@harnessdesk/protocol'

/**
 * Unified diff parsing.
 *
 * The runtime already hands us a unified diff, so the only work is classifying
 * lines and tracking gutter numbers. A diff library would be a dependency that
 * re-derives what we were given.
 */

/**
 * Where a diff's first change sits in the file as it is now: the first added
 * line, or for a removal the line that now stands where it was. Null when the
 * diff carries no hunk to place it by.
 */
export const firstChangedLine = (diff: string): number | null => {
  const lines = parseDiff(diff)
  const at = lines.findIndex((line) => line.kind === 'add' || line.kind === 'remove')
  if (at < 0) return null
  const placed = lines.slice(at).find((line) => line.newNumber !== null) ?? lines.slice(0, at).reverse().find((line) => line.newNumber !== null)
  return placed?.newNumber ?? null
}

/**
 * Whole-file content, as runtimes send for added files, shown as all additions.
 *
 * A CRLF file's lines each keep a `\r` after `split('\n')`, exactly as a CRLF
 * diff's do, so they are handed out by the same rule `parseDiff` draws with.
 * They were not, and an added or deleted file written on Windows was the one
 * payload still showing the character — `asRemovals` reads through here, so it
 * showed it too (review of #250, round 2).
 */
export const asAdditions = (content: string): DiffLine[] => {
  const lines = content.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((text, index) => ({
    kind: 'add' as const,
    text: withoutCr(text),
    oldNumber: null,
    newNumber: index + 1,
  }))
}

/** Whole-file content of a deleted file, shown as all removals, numbered on the old side. */
export const asRemovals = (content: string): DiffLine[] =>
  asAdditions(content).map((line) => ({ ...line, kind: 'remove' as const, oldNumber: line.newNumber, newNumber: null }))

/**
 * Additions and removals, by the same rule `parseDiff` draws them with. A
 * counter of its own is what let the two disagree; this allocates nothing per
 * line, which matters because the review pane counts every file on render.
 */
export const countChanges = (diff: string): { added: number; removed: number } => {
  const classify = classifier(HUNK_LINE.test(diff))
  let added = 0
  let removed = 0
  for (const line of diff.split('\n')) {
    const kind = classify.kind(line)
    if (kind === 'add') added += 1
    else if (kind === 'remove') removed += 1
  }
  return { added, removed }
}

/**
 * The `+N −M` for one file change, counted from what its view draws.
 *
 * `DiffView` draws an added file's whole content as additions when it carries
 * no hunks, and a diff otherwise; this counts by that rule, so the badge and
 * the view beneath it cannot disagree. `Items` counted an added file's
 * removals with `countChanges` — reading whole-file content as though it were
 * a diff — so a markdown `- item` was a removal from a file that had just been
 * created, and once headers were read positionally a front-matter `---` was
 * one too. Review caught it. The addition count had an error of its own:
 * `split('\n').length` counts the artefact after a final newline, which the
 * view drops.
 */
export const countDrawn = (diff: string, wholeFile: boolean | WholeFile): { added: number; removed: number } => {
  /* The same question `DiffView` asks, in the same words: `true` is an added
     file. Taking only a boolean, this counted a deleted file's content as
     additions for any caller but `countFileChange`, which had to swap them
     back (review, round four). */
  const whole: WholeFile = wholeFile === true ? 'added' : wholeFile || false
  if (!drawnWhole(diff, whole !== false)) return countChanges(diff)
  const lines = linesIn(diff)
  return whole === 'removed' ? { added: 0, removed: lines } : { added: lines, removed: 0 }
}

/**
 * Whether an added or deleted file's payload is drawn as its content rather
 * than as a diff — `DiffView` and `countDrawn` both ask this, so they cannot
 * disagree.
 * It is content unless it carries a hunk header: a line of its own reading
 * `@@ -a,b +c,d @@`. The test was `@@` anywhere, so an added file whose text
 * merely held `@@` — `@@mention`, `a@@b`, a template's `@@var@@` — was drawn
 * and counted by the diff rule, and its `- ` list items read as removals
 * (review, round 2). A file whose content holds a real hunk header line — a
 * patch file, added or deleted — is the one case this cannot tell apart.
 */
export const drawnWhole = (diff: string, wholeFile: boolean): boolean => wholeFile && !HUNK_LINE.test(diff)

/**
 * How many lines `asAdditions` would draw for this content, without drawing
 * them: one per newline, and one more for a last line that has none. The
 * count used to build every line to take its length (review, round 2).
 */
export const linesIn = (content: string): number => {
  let count = 0
  for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) count += 1
  return content.length > 0 && !content.endsWith('\n') ? count + 1 : count
}

/**
 * How a file change's payload may be drawn whole: an added file as its
 * additions, a deleted one as its removals; a modified file is always a diff.
 */
export type WholeFile = 'added' | 'removed' | false

export const wholeFileOf = (kind: string): WholeFile => (kind === 'add' ? 'added' : kind === 'delete' ? 'removed' : false)

/**
 * The `+N −M` of one file change, by the rule its view draws it with. The
 * change's row, the turn's totals and an approval all ask this one question.
 * A deleted file whose payload is its content counts as its removals, the
 * way it is drawn: round three found the row drawing it as context while the
 * turn's totals counted it as removed.
 */
export const countFileChange = (change: {
  readonly kind: { readonly type: string }
  readonly diff: string
}): { added: number; removed: number } => countDrawn(change.diff, wholeFileOf(change.kind.type))

/**
 * The lines one file change adds and removes, by the rule `countFileChange`
 * counts with: an added or deleted file's content is all additions or all
 * removals, and anything else is read as the diff it is. The net change of a
 * file edited several times in a turn is built from these.
 */
export const changeLines = (change: {
  readonly kind: { readonly type: string }
  readonly diff: string
}): { added: string[]; removed: string[] } => {
  const whole = wholeFileOf(change.kind.type)
  const lines = drawnWhole(change.diff, whole !== false)
    ? (whole === 'removed' ? asRemovals(change.diff) : asAdditions(change.diff))
    : parseDiff(change.diff)
  const added: string[] = []
  const removed: string[] = []
  for (const line of lines) {
    if (line.kind === 'add') added.push(line.text)
    else if (line.kind === 'remove') removed.push(line.text)
  }
  return { added, removed }
}

export interface DiffHunk {
  /** The `@@ …` line as it is drawn: verbatim but for a CRLF diff's `\r`. */
  readonly header: string
  /** Header plus body — a unified-diff fragment that reads on its own. */
  readonly text: string
}

/**
 * One file's diff as its hunks, for per-hunk review actions. The pre-hunk
 * headers (`diff --git`, `index`, `---`, `+++`) are dropped: a quoted hunk
 * names its file in the sentence around it, not in a header.
 */
export const splitHunks = (diff: string): DiffHunk[] => {
  const hunks: { header: string; lines: string[] }[] = []
  for (const raw of diff.split('\n')) {
    /* Stripped once, here, so neither the head a reader sees nor the fragment
       `reviseHunk` quotes to the agent carries the character out of the
       interface. `HUNK` reads the line the same either way — it closes on a
       `\r` as well as on a space or the line's end (review of #250, round 2). */
    const line = withoutCr(raw)
    // The strict pattern, as everywhere else: `@@ -1 +1 @@not-a-hunk` is text (#171).
    if (HUNK.test(line)) {
      hunks.push({ header: line, lines: [line] })
      continue
    }
    hunks[hunks.length - 1]?.lines.push(line)
  }
  return hunks.map((hunk) => ({ header: hunk.header, text: hunk.lines.join('\n').trimEnd() }))
}

/**
 * A unified diff between two whole-file texts, computed here because nothing
 * hands the flow Update dialog one: a converted flow's before and after are a
 * legacy file and a wholly different v2 document, so no runtime's own diff
 * exists to reuse. A true line-level diff still keeps identical lines — a
 * blank line, a comment neither side touched — from being drawn as both
 * removed and added, which a naive whole-file replace would do.
 *
 * Bounded to a plain remove-then-add fallback above the line-count product
 * limit: the table below is the ordinary O(n·m) longest-common-subsequence
 * one, and a flow or Agent file has no business being large enough to need
 * more than that.
 */
const LINE_DIFF_PRODUCT_LIMIT = 4_000_000

export const wholeTextDiff = (before: string, after: string): string => {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length * b.length > LINE_DIFF_PRODUCT_LIMIT) {
    return [`@@ -1,${a.length} +1,${b.length} @@`, ...a.map((line) => `-${line}`), ...b.map((line) => `+${line}`)].join('\n')
  }
  const n = a.length
  const m = b.length
  // dp[i][j]: the LCS length of a[i:] and b[j:].
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const out: string[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(` ${a[i]}`)
      i += 1
      j += 1
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push(`-${a[i]}`)
      i += 1
    } else {
      out.push(`+${b[j]}`)
      j += 1
    }
  }
  while (i < n) {
    out.push(`-${a[i]}`)
    i += 1
  }
  while (j < m) {
    out.push(`+${b[j]}`)
    j += 1
  }
  return [`@@ -1,${n} +1,${m} @@`, ...out].join('\n')
}

export interface WordPart {
  readonly text: string
  readonly changed: boolean
  /** The change is in its spaces, tabs or line end, so each of them is drawn. */
  readonly spaces?: true
}

/** Word/punctuation LCS, bounded for generated or minified lines. No text is discarded. */
export const changedWords = (before: string, after: string): readonly [WordPart[], WordPart[]] => {
  const tokens = (text: string) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? []
  const a = tokens(before), b = tokens(after)
  let start = 0, endA = a.length, endB = b.length
  while (start < endA && start < endB && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const left: WordPart[] = [], right: WordPart[] = []
  const push = (parts: WordPart[], text: string, changed: boolean) => {
    if (!text) return
    const last = parts.at(-1)
    if (last?.changed === changed) parts[parts.length - 1] = { text: last.text + text, changed }
    else parts.push({ text, changed })
  }
  const common = a.slice(0, start).join('')
  push(left, common, false); push(right, common, false)
  const n = endA - start, m = endB - start
  if ((n + 1) * (m + 1) > 250_000) {
    push(left, a.slice(start, endA).join(''), true)
    push(right, b.slice(start, endB).join(''), true)
  } else {
    const lengths = new Uint32Array((n + 1) * (m + 1))
    const at = (i: number, j: number) => lengths[i * (m + 1) + j]!
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      lengths[i * (m + 1) + j] = a[start + i] === b[start + j] ? 1 + at(i + 1, j + 1) : Math.max(at(i + 1, j), at(i, j + 1))
    }
    let i = 0, j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        push(left, a[start + i++]!, false); push(right, b[start + j++]!, false)
      } else if (i < n && (j === m || at(i + 1, j) >= at(i, j + 1))) push(left, a[start + i++]!, true)
      else push(right, b[start + j++]!, true)
    }
  }
  const suffix = a.slice(endA).join('')
  push(left, suffix, false); push(right, suffix, false)
  return [left, right]
}

export interface PresentedDiffLine extends DiffLine { readonly words?: readonly WordPart[] }

/** Marks the parts whose change nobody would see drawn plainly, and drops a line end that did not change. */
const spacesNamed = (parts: readonly WordPart[], onlySpaces: boolean): WordPart[] => parts.flatMap((part, at): WordPart[] => {
  if (!part.changed) return [at === parts.length - 1 ? { ...part, text: withoutCr(part.text) } : part]
  if (onlySpaces || /^\s+$/.test(part.text)) return [{ ...part, spaces: true }]
  return part.text.endsWith('\r') ? [{ ...part, text: withoutCr(part.text) }, { text: '\r', changed: true, spaces: true }] : [part]
})
const nameSpaces = (line: PresentedDiffLine): PresentedDiffLine => line.words ? line
  : (line.kind === 'add' || line.kind === 'remove') && /^\s*[^\S\r]\s*$/.test(line.text) ? { ...line, words: [{ text: withoutCr(line.text), changed: true, spaces: true }] }
    : { ...line, text: withoutCr(line.text) }

/** Whether drawing this change puts anything of it on the screen: a line that comes or goes, or what git says instead of one. */
export const drawsChange = (diff: string, wholeFile: WholeFile): boolean => {
  if (drawnWhole(diff, wholeFile !== false)) return linesIn(diff) > 0
  const lines = parseDiff(diff)
  return lines.some(line => line.kind === 'add' || line.kind === 'remove') || lines.length > 0 && lines.every(line => line.kind === 'meta')
}

/**
 * Pair removal/addition blocks by position; a no-newline annotation belongs to its preceding line. `exact` is for a
 * change a person allows by what is drawn: nothing of it is left out, and one of spaces, tabs or line ends is named.
 * Its lines come with their line ends (`parseDiff`).
 */
export const presentDiffLines = (lines: readonly DiffLine[], hideWhitespace: boolean, highlightWords = true, exact = false): PresentedDiffLine[] => {
  const result: PresentedDiffLine[] = []
  for (let index = 0; index < lines.length;) {
    const first = index
    if (lines[index]!.kind !== 'remove') { result.push(lines[index++]!); continue }
    const removed: number[] = [], added: number[] = []
    const annotation = (row: number) => lines[row]?.kind === 'meta' && lines[row]?.text === '\\ No newline at end of file'
    while (lines[index]?.kind === 'remove' || annotation(index)) {
      if (lines[index]!.kind === 'remove') removed.push(index)
      index++
    }
    while (lines[index]?.kind === 'add' || annotation(index)) {
      if (lines[index]!.kind === 'add') added.push(index)
      index++
    }
    const hidden = new Set<number>()
    const words = new Map<number, readonly WordPart[]>()
    for (let pair = 0; pair < Math.min(removed.length, added.length); pair++) {
      const oldIndex = removed[pair]!, newIndex = added[pair]!
      const before = lines[oldIndex]!.text, after = lines[newIndex]!.text
      const onlySpaces = before.replace(/\s/g, '') === after.replace(/\s/g, '')
      if (hideWhitespace && !exact && onlySpaces) {
        hidden.add(oldIndex); hidden.add(newIndex)
        if (annotation(oldIndex + 1)) hidden.add(oldIndex + 1)
        if (annotation(newIndex + 1)) hidden.add(newIndex + 1)
      } else if (highlightWords || exact) {
        const [left, right] = changedWords(before, after)
        words.set(oldIndex, exact ? spacesNamed(left, onlySpaces) : left); words.set(newIndex, exact ? spacesNamed(right, onlySpaces) : right)
      }
    }
    for (let row = first; row < index; row++) if (!hidden.has(row)) {
      const parts = words.get(row)
      result.push(parts ? { ...lines[row]!, words: parts } : lines[row]!)
    }
  }
  if (!exact) return result
  return result.map(nameSpaces).map(line => line.kind === 'hunk' || line.kind === 'meta' ? line
    : { ...line, text: lineShown(line.text), ...(line.words ? { words: line.words.map(part => ({ ...part, text: lineShown(part.text) })) } : {}) })
}

/** Lines shown before "Show all"; the review page folds a whole file by the same count. */
export const COLLAPSE_AFTER = 400
export const moreLines = (count: number): string => `${count.toLocaleString()} more lines`
export const diffSign = (kind: LineKind): string => kind === 'add' ? '+' : kind === 'remove' ? '−' : ''

/** A payload's lines: a whole file's as its additions or removals, anything else as the diff it is. */
export const diffLines = (diff: string, wholeFile: boolean | WholeFile, exact = false): readonly DiffLine[] => {
  const whole: WholeFile = wholeFile === true ? 'added' : wholeFile || false
  if (!drawnWhole(diff, whole !== false)) return parseDiff(diff, exact)
  return whole === 'removed' ? asRemovals(diff) : asAdditions(diff)
}

const startsAtFirstNewLine = (text: string): boolean => /^@@+ .*\+1(?:,\d+)? @@+/.test(text)

/** Drop file introductions only for the file section that has content to show instead. */
const withoutIntroductions = (lines: readonly PresentedDiffLine[]): PresentedDiffLine[] => {
  const shown: PresentedDiffLine[] = []
  let section: PresentedDiffLine[] = []
  const flush = () => {
    const hasContent = section.some((line) => line.kind !== 'meta')
    // The post-hunk "no newline" marker is a fact about the change, not part
    // of git's file introduction, so it keeps the quiet metadata treatment.
    shown.push(...(hasContent
      ? section.filter((line) => line.kind !== 'meta' || line.text.startsWith('\\'))
      : section))
    section = []
  }
  for (const line of lines) {
    if (section.length > 0 && line.kind === 'meta' && line.text.startsWith('diff ')) flush()
    section.push(line)
  }
  flush()
  return shown
}

/** The rows a view draws of a diff's lines, its fold aside: what `DiffView` shows, and what a find reads. */
export const presentedLines = (
  lines: readonly DiffLine[],
  prefs: { readonly hideWhitespace: boolean; readonly highlightWords: boolean },
  { hunkHeader = true, exact = false }: { readonly hunkHeader?: boolean; readonly exact?: boolean } = {},
): readonly PresentedDiffLine[] => {
  const shown = withoutIntroductions(presentDiffLines(lines, prefs.hideWhitespace, prefs.highlightWords, exact))
  const hunks = shown.filter((line) => line.kind === 'hunk')
  if (!hunkHeader) return shown.filter((line) => line.kind !== 'hunk')
  return hunks.length === 1 && startsAtFirstNewLine(hunks[0]!.text) ? shown.filter((line) => line !== hunks[0]) : shown
}
