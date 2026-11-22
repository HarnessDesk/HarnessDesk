/** Physical lines include their terminator: changing the final newline changes a line. */
const physicalLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

export interface ChangeCounts {
  readonly added: number
  readonly removed: number
}

/**
 * How much edit-distance search one count may spend, in cells of the
 * (lines × distance) band Myers' algorithm walks.
 *
 * The count used to be a full longest-common-subsequence table and gave up
 * past four million cells by calling every line in the changed span changed.
 * The span runs from the first edit to the last, so four one-line edits
 * spread through a 3,000-line file read as some 2,900 lines added and
 * removed. Myers' cost grows with the number of edits rather than with the
 * product of the two lengths, so the same file costs a few thousand steps
 * and the cap binds only on a span with many edits. There the exact table
 * still answers when it fits, so no count is worse than it was before.
 */
const SEARCH_BUDGET = 8_000_000

/** The fewest insertions plus deletions turning `a` into `b`, or null past `limit`. */
const editDistance = (a: readonly string[], b: readonly string[], limit: number): number | null => {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, limit)
  const offset = max + 1
  // v[offset + k] is the furthest x reached on diagonal k = x - y.
  const v = new Int32Array(2 * max + 3)
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        ? v[offset + k + 1]!
        : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[offset + k] = x
      if (x >= n && y >= m) return d
    }
  }
  return null
}

/** The exact table's bound: the longest common subsequence costs lengths multiplied. */
const TABLE_CELLS = 4_000_000

/**
 * Lines the two sides share, by the full longest-common-subsequence table, or
 * null past its bound. Myers is the fast path when edits are few; this keeps
 * the old exact answer for a span with many edits that still fits the table.
 */
const commonLines = (a: readonly string[], b: readonly string[]): number | null => {
  if (a.length * b.length > TABLE_CELLS) return null
  let previous = new Uint32Array(b.length + 1)
  let next = new Uint32Array(b.length + 1)
  for (const line of a) {
    for (let j = 1; j <= b.length; j++) {
      next[j] = line === b[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, next[j - 1]!)
    }
    ;[previous, next] = [next, previous]
    next.fill(0)
  }
  return previous[b.length]!
}

/** Line counts for the draft toggle, without loading the editor engine. */
export const countTextChanges = (original: string, current: string): ChangeCounts => {
  if (original === current) return { added: 0, removed: 0 }
  const before = physicalLines(original)
  const after = physicalLines(current)
  let first = 0
  let endA = before.length
  let endB = after.length
  while (first < endA && first < endB && before[first] === after[first]) first++
  while (endA > first && endB > first && before[endA - 1] === after[endB - 1]) { endA--; endB-- }
  const a = before.slice(first, endA)
  const b = after.slice(first, endB)
  if (a.length === 0 || b.length === 0) return { added: b.length, removed: a.length }
  const distance = editDistance(a, b, Math.max(64, Math.floor(SEARCH_BUDGET / (a.length + b.length))))
  // Many edits in a moderate span: the exact table still fits, as it always did.
  const common = distance === null ? commonLines(a, b) : (a.length + b.length - distance) / 2
  // Past both bounds, every line in the changed span counts.
  if (common === null) return { added: b.length, removed: a.length }
  return { added: b.length - common, removed: a.length - common }
}
