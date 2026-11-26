/**
 * The conflict markers git writes into a file a merge could not settle, read
 * into blocks, and one block settled by keeping a side.
 *
 * A block is the lines between `<<<<<<< label` and `>>>>>>> label`: the
 * current side (what the checkout had), git's `=======`, the incoming side
 * (what the merge brought). With `merge.conflictStyle=diff3` (or `zdiff3`)
 * a `||||||| label` section between the current side and the separator holds
 * the common ancestor's text.
 *
 * Read the way git writes them, and no looser: a marker is exactly the
 * file's marker size at the start of a line — seven unless `.gitattributes`
 * gives the file a `conflict-marker-size`, which the host asks git for —
 * then the end of the line or a space and a label (the separator takes no
 * label). Anything else — indented, one longer or shorter, glued to a word —
 * is the file's own text, which is what keeps a
 * document *about* conflict markers from being mistaken for one. A block
 * that is never closed is text as well; a second opening marker before a
 * close starts over there, so an unfinished stray before a real block cannot
 * swallow it. Inside the incoming side a separator is text: git writes one
 * separator per block.
 *
 * Every offset and every side keeps the file's own line endings, so settling a
 * block in a CRLF file writes CRLF, and nothing outside the block moves.
 */

export interface ConflictBlock {
  /** Position among the file's blocks, from 0. */
  readonly index: number
  /** Offset of the opening marker's first character. */
  readonly start: number
  /** Offset just past the closing marker's line, its line ending included when it has one. */
  readonly end: number
  /** 1-based line of the opening marker. */
  readonly line: number
  /** What git wrote after the opening marker (`<<<<<<<`) — `HEAD`, a branch, or nothing. */
  readonly currentLabel: string
  /** What git wrote after `>>>>>>>` — a branch, a commit id, or nothing. */
  readonly incomingLabel: string
  /** What git wrote after `|||||||`; null without a base section. */
  readonly baseLabel: string | null
  /** The current side's text, every line with its ending. */
  readonly current: string
  /** The common ancestor's text in a diff3 block; null otherwise. */
  readonly base: string | null
  /** The incoming side's text, every line with its ending. */
  readonly incoming: string
}

export type ConflictChoice = 'current' | 'incoming' | 'both'

/** The size git writes markers at when nothing configures another (`DEFAULT_CONFLICT_MARKER_SIZE`). */
export const DEFAULT_MARKER_SIZE = 7

/**
 * A marker of `size` × `char`, alone or followed by a space and a label: the
 * label, or null for a line that is not one. Compared a character at a time,
 * so a size a repository wrote into its attributes costs no more than the
 * line it is checked against.
 */
const marker = (body: string, char: string, size: number, labelled: boolean): string | null => {
  if (body.length < size) return null
  for (let at = 0; at < size; at++) if (body[at] !== char) return null
  if (body.length === size) return ''
  if (!labelled || body[size] !== ' ') return null
  return body.slice(size + 1)
}

interface Line {
  readonly start: number
  readonly end: number
  /** The line without its ending. */
  readonly body: string
}

const linesOf = (text: string): Line[] => {
  const lines: Line[] = []
  let at = 0
  while (at < text.length) {
    const newline = text.indexOf('\n', at)
    const end = newline === -1 ? text.length : newline + 1
    let body = text.slice(at, newline === -1 ? text.length : newline)
    if (newline !== -1 && body.endsWith('\r')) body = body.slice(0, -1)
    lines.push({ start: at, end, body })
    at = end
  }
  return lines
}

/**
 * The file's blocks, at its marker size: `conflict-marker-size` as git reads
 * it (any positive whole number; anything else is the default).
 */
export const parseConflicts = (text: string, markerSize: number = DEFAULT_MARKER_SIZE): readonly ConflictBlock[] => {
  const size = Number.isInteger(markerSize) && markerSize > 0 ? markerSize : DEFAULT_MARKER_SIZE
  const blocks: ConflictBlock[] = []
  const lines = linesOf(text)
  type Open = { line: number; start: number; label: string; section: 'current' | 'base' | 'incoming'; current: [number, number]; base: [number, number] | null; baseLabel: string | null; incoming: [number, number] }
  let open: Open | null = null
  lines.forEach((line, number) => {
    const opening = marker(line.body, '<', size, true)
    if (opening !== null) {
      open = { line: number + 1, start: line.start, label: opening, section: 'current', current: [line.end, line.end], base: null, baseLabel: null, incoming: [line.end, line.end] }
      return
    }
    if (!open) return
    const block: Open = open
    if (block.section === 'current') {
      const base = marker(line.body, '|', size, true)
      if (base !== null) {
        block.section = 'base'
        block.baseLabel = base
        block.base = [line.end, line.end]
        return
      }
    }
    if (block.section !== 'incoming' && marker(line.body, '=', size, false) !== null) {
      block.section = 'incoming'
      block.incoming = [line.end, line.end]
      return
    }
    if (block.section === 'incoming') {
      const closing = marker(line.body, '>', size, true)
      if (closing !== null) {
        blocks.push({
          index: blocks.length,
          start: block.start,
          end: line.end,
          line: block.line,
          currentLabel: block.label,
          incomingLabel: closing,
          baseLabel: block.baseLabel,
          current: text.slice(...block.current),
          base: block.base ? text.slice(...block.base) : null,
          incoming: text.slice(...block.incoming),
        })
        open = null
        return
      }
    }
    // A line of the section underway: it runs to here.
    if (block.section === 'current') block.current = [block.current[0], line.end]
    else if (block.section === 'base') block.base = [block.base![0], line.end]
    else block.incoming = [block.incoming[0], line.end]
  })
  return blocks
}

const LINE_ENDING = /\r?\n$/

/**
 * The file with one block settled: replaced by the side kept, or by both,
 * current first. A diff3 base is dropped either way — it is what both sides
 * changed, not a third answer. A block closing the file with no newline
 * leaves the file with none, so a resolution does not add one the file did
 * not have.
 */
export const resolveConflict = (text: string, block: ConflictBlock, choice: ConflictChoice): string => {
  let kept = choice === 'current' ? block.current : choice === 'incoming' ? block.incoming : block.current + block.incoming
  const lastLine = text.slice(block.start, block.end)
  if (block.end === text.length && !lastLine.endsWith('\n')) kept = kept.replace(LINE_ENDING, '')
  return text.slice(0, block.start) + kept + text.slice(block.end)
}

const QUOTED_SOURCE = /^Merge (?:branch|remote-tracking branch|tag) '([^']+)'/

/**
 * The name a merge brought in, read from the subject git writes into
 * `MERGE_MSG` ("Merge branch 'feature' into main"). Null for a commit id
 * ("Merge commit '…'") and for anything git did not word.
 */
export const mergeSource = (message: string | null | undefined): string | null => {
  const subject = message?.split('\n')[0]?.trim() ?? ''
  return QUOTED_SOURCE.exec(subject)?.[1] ?? null
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/**
 * What to call each side of a block, by name. Git labels the current side
 * `HEAD`, which is the branch checked out; the incoming side is labelled with
 * whatever the merge was handed, which is a commit id when the merge was
 * pinned to one, so the merge message's name stands in for it. A label git
 * wrote as a name is kept as it is. Null when nothing names a side.
 */
export const conflictSides = (
  block: Pick<ConflictBlock, 'currentLabel' | 'incomingLabel'>,
  context: { readonly branch: string | null | undefined; readonly mergeMessage: string | null | undefined },
): { readonly current: string | null; readonly incoming: string | null } => {
  const current = block.currentLabel.trim()
  const incoming = block.incomingLabel.trim()
  return {
    current: current === 'HEAD' ? context.branch ?? null : current || null,
    incoming: COMMIT_ID.test(incoming) ? mergeSource(context.mergeMessage) ?? incoming.slice(0, 7) : incoming || null,
  }
}
