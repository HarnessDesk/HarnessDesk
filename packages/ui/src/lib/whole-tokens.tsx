import type { ReactNode } from 'react'

/** A flag, a path or a code name (`--since`, `src/store.ts`, `max_rounds`) reads as one word. */
const CODE_TOKEN = /^(?:-{1,2}\w|\S*\w[_./=]\w)\S*$/

/**
 * A sentence whose code-like tokens never break inside: a title line broke
 * `--since` after its hyphens, leaving `--` on one line and `since` on the
 * next. A token too long for a line is left to break, so it never overflows.
 *
 * Page titles and row titles read a string through this, so every title that
 * names a flag keeps it whole, not only the one screen that first showed it.
 */
export const wholeTokens = (text: string): ReactNode =>
  text.split(/(\s+)/).map((part, index) => part.length <= 32 && CODE_TOKEN.test(part)
    ? <span key={index} data-slot="code-token" className="whitespace-nowrap">{part}</span>
    : part)

/** A title given as a string keeps its code-like tokens whole; any other node is the caller's own. */
export const titleWords = (title: ReactNode): ReactNode => typeof title === 'string' ? wholeTokens(title) : title
