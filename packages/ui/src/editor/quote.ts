import { languageForPath } from './language-path'

const fenced = (path: string, text: string, lines = '', language = languageForPath(path)): string => {
  let longest = 2
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length)
  const fence = '`'.repeat(longest + 1)
  return `${path}${lines}\n${fence}${language ?? ''}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n`
}

/** Offsets are half-open; lines are one-based and inclusive. */
export const quoteSelection = (path: string, source: string, from: number, to: number): string | null => {
  if (from < 0 || to > source.length || from >= to) return null
  const first = source.slice(0, from).split('\n').length
  const last = source.slice(0, to - 1).split('\n').length
  return fenced(path, source.slice(from, to), `:${first}${first === last ? '' : `–${last}`}`)
}

/** Rendered text has line provenance only when exactly one source substring matches. */
export const previewSelection = (path: string, source: string, text: string): string | null => {
  if (!text) return null
  const from = source.indexOf(text)
  return from !== -1 && source.indexOf(text, from + 1) === -1
    ? quoteSelection(path, source, from, from + text.length) : fenced(path, text)
}

/** How much of a diff selection rides a quote; enough to identify, not a paste bomb. */
const DIFF_QUOTE_CAP = 1_800

/**
 * Diff lines as a quote: the file, the new-side line numbers, and the lines as
 * the diff shows them. A quote of removed lines only has no new-side number, so
 * it names the old ones and says they are from before the change.
 */
export const quoteDiffLines = (
  path: string,
  lines: readonly { readonly kind: 'context' | 'add' | 'remove'; readonly text: string; readonly oldNumber: number | null; readonly newNumber: number | null }[],
): string | null => {
  if (lines.length === 0) return null
  const range = (numbers: readonly number[]): string => {
    const first = Math.min(...numbers), last = Math.max(...numbers)
    return `:${first}${first === last ? '' : `–${last}`}`
  }
  const current = lines.flatMap(line => line.newNumber === null ? [] : [line.newNumber])
  const where = current.length > 0 ? range(current) : `${range(lines.flatMap(line => line.oldNumber === null ? [] : [line.oldNumber]))} (before the change)`
  const text = lines.map(line => `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}${line.text}`).join('\n')
  return fenced(path, text.length > DIFF_QUOTE_CAP ? `${text.slice(0, DIFF_QUOTE_CAP)}\n…` : text, where, 'diff')
}
