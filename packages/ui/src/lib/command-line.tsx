import { Fragment, type ReactNode } from 'react'

/**
 * A command line laid out for reading: wrapped between its words, never
 * inside one of its options.
 *
 * A browser may break a line after any hyphen, so `--host` at the end of a
 * line came out as `--` on one and `host` on the next, and the first line
 * looked as if it ended in stray punctuation (UX round 12-15). Each option
 * token (`-p`, `--host`, `--port=5173`) is held whole; the spaces between
 * words are where the line may wrap. The text itself is unchanged, so what is
 * selected and copied is the command as it ran.
 */
const OPTION = /(^|\s)(-{1,2}[A-Za-z0-9][^\s]*)/g

export const commandLine = (text: string): ReactNode => {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(OPTION)) {
    const start = match.index + match[1]!.length
    if (start > last) parts.push(text.slice(last, start))
    parts.push(<span key={start} className="whitespace-nowrap" data-command-option="">{match[2]}</span>)
    last = start + match[2]!.length
  }
  if (last === 0) return text
  if (last < text.length) parts.push(text.slice(last))
  return <Fragment>{parts}</Fragment>
}
