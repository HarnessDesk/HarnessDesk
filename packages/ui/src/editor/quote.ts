import { languageForPath } from './language-path'
import { parseDiff, wholeTextDiff } from './diff'

const fenced = (path: string, text: string, lines = '', language = languageForPath(path)): string => {
  let longest = 2
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length)
  const fence = '`'.repeat(longest + 1)
  return `${path}${lines}\n${fence}${language ?? ''}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n`
}

/** The one-based, inclusive lines a half-open offset range covers. */
export const linesOf = (source: string, from: number, to: number): { readonly first: number; readonly last: number } | null =>
  from < 0 || to > source.length || from >= to ? null
    : { first: source.slice(0, from).split('\n').length, last: source.slice(0, to - 1).split('\n').length }

/** Offsets are half-open; lines are one-based and inclusive. */
export const quoteSelection = (path: string, source: string, from: number, to: number): string | null => {
  const span = linesOf(source, from, to)
  if (!span) return null
  const { first, last } = span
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

/**
 * Lines picked in a whole-file Changes view, quoted exactly as the Changes
 * panel quotes its picked lines: the current side's lines are what they are
 * now (added or unchanged), the old side's are the removed lines, named as
 * before the change. So a note says the same thing wherever it was taken.
 */
export const quoteChangedLines = (
  path: string, before: string, after: string,
  side: 'old' | 'new', first: number, last: number,
): string | null => quoteDiffLines(path, parseDiff(wholeTextDiff(before, after)).flatMap(line => {
  if (line.kind !== 'add' && line.kind !== 'remove' && line.kind !== 'context') return []
  const number = side === 'old' ? (line.kind === 'remove' ? line.oldNumber : null) : line.newNumber
  return number !== null && number >= first && number <= last ? [{ ...line, kind: line.kind }] : []
}))

/**
 * Text picked out of a conversation, as a Markdown blockquote that ends in a
 * blank line. Zero-width and control characters are dropped (newlines and tabs
 * stay); the pick is kept whole, never cut.
 */
export const quoteReply = (picked: string): string | null => {
  const plain = picked
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\u061c\u180e\ufff9-\ufffb\u{e0000}-\u{e007f}\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad]/gu, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/^\n+|\s+$/g, '')
  return plain.trim() === '' ? null : `${plain.split('\n').map(line => `> ${line}`).join('\n')}\n\n`
}
