/**
 * Characters a code face draws almost exactly like a plain one.
 *
 * In a monospaced face every character takes one cell, so an em dash and a
 * hyphen are the same width and differ only in a few pixels of bar. A person
 * who asked an agent to replace one with the other could not see from the
 * diff whether it had (blind tests rounds 21 to 25: the file held a hyphen,
 * the diff was current, and the line still read as an em dash). A diff marks
 * each of these where it is drawn and names it on hover, so the two read
 * differently at a glance.
 *
 * Only characters that pass for an ASCII one are listed. Curly quotes are not:
 * prose is full of them, and marking every one would mark nothing.
 */
const LOOKALIKES: ReadonlyMap<string, string> = new Map([
  ['‐', 'Hyphen (U+2010), not the keyboard hyphen'],
  ['‑', 'Non-breaking hyphen (U+2011), not the keyboard hyphen'],
  ['‒', 'Figure dash (U+2012), not a hyphen'],
  ['–', 'En dash (U+2013), not a hyphen'],
  ['—', 'Em dash (U+2014), not a hyphen'],
  ['―', 'Horizontal bar (U+2015), not a hyphen'],
  ['−', 'Minus sign (U+2212), not a hyphen'],
  [' ', 'Non-breaking space (U+00A0), not a space'],
  [' ', 'Narrow non-breaking space (U+202F), not a space'],
])

const PATTERN = new RegExp(`[${[...LOOKALIKES.keys()].join('')}]`, 'g')

export type LookalikePart = string | { readonly char: string; readonly name: string }

/** The text cut around each lookalike character; plain runs stay strings. */
export const lookalikeParts = (text: string): readonly LookalikePart[] => {
  if (!text.match(PATTERN)) return [text]
  const parts: LookalikePart[] = []
  let from = 0
  for (const match of text.matchAll(PATTERN)) {
    const at = match.index
    if (at > from) parts.push(text.slice(from, at))
    parts.push({ char: match[0], name: LOOKALIKES.get(match[0])! })
    from = at + match[0].length
  }
  if (from < text.length) parts.push(text.slice(from))
  return parts
}
