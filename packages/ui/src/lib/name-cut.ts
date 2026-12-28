/**
 * Cutting a name to the room a row has, between its words.
 *
 * A list is scanned by its names' beginnings, so a long name ends in an
 * ellipsis after its last whole word that fits. Where that would leave two
 * names reading the same, the words they share give way instead and the part
 * that differs stays: `Checkout summary on … upright` beside
 * `Checkout summary on … sideways`.
 */
const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
const letters = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

/**
 * Where each word of a name starts. Spaces part words, and so do the words of
 * a script that writes none; `pull-request` and `checkout.ts` stay whole.
 */
const starts = (name: string): readonly number[] => {
  const found: number[] = []
  let before: { readonly wordy: boolean; readonly space: boolean } | null = null
  const parts = words ? [...words.segment(name)] : [...name.matchAll(/\s+|\S+/g)].map((one) => ({ segment: one[0], index: one.index, isWordLike: true }))
  for (const { segment, index, isWordLike } of parts) {
    const now = { wordy: isWordLike === true, space: segment.trim() === '' }
    if (!now.space && (!before || before.space || (before.wordy && now.wordy))) found.push(index)
    before = now
  }
  return found
}

/** No row is wide enough for more of a name than this, so no more of one is split into words or measured. */
const READ = 300

/** The last of `count` steps that fits, each wider than the one before; -1 when none does. */
const last = (count: number, fits: (step: number) => boolean): number => {
  let low = -1, high = count
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (fits(middle)) low = middle
    else high = middle
  }
  return low
}

/** What is left before a cut, with nothing hanging in front of the ellipsis. */
const trimmed = (text: string): string => text.replace(/[\s,;:.·–—-]+$/u, '')

/** The longest beginning, a whole word at a time, that `fits`; null when not one word does. */
const beginning = (text: string, fits: (part: string) => boolean): string | null => {
  const read = text.slice(0, READ)
  const parts = starts(read).slice(1).map((end) => trimmed(read.slice(0, end))).filter(Boolean)
  return parts[last(parts.length, (step) => fits(parts[step]!))] ?? null
}

/**
 * A name as it is drawn in `width`. `differs` is where it stops being the same
 * as another name in its list (`whereNamesDiffer`), 0 when none starts like it.
 */
export const cutName = (name: string, width: number, measure: (text: string) => number, differs = 0): string => {
  const fits = (text: string): boolean => measure(text) <= width
  if (name.length <= READ && fits(name)) return name
  const plain = beginning(name, (part) => fits(`${part}…`))
  if (differs > 0 && (plain?.length ?? 0) <= differs) {
    const rest = name.slice(differs)
    if (rest.length <= READ && fits(`… ${rest}`)) {
      const head = beginning(name.slice(0, differs), (part) => fits(`${part} … ${rest}`))
      return head ? `${head} … ${rest}` : `… ${rest}`
    }
    const part = beginning(rest, (one) => fits(`… ${one}…`))
    if (part) return `… ${part}…`
  }
  if (plain) return `${plain}…`
  // One word wider than the row: the only cut there is runs through it, between its letters.
  const read = name.slice(0, READ)
  const parts = letters ? Array.from(letters.segment(read), (part) => part.segment) : Array.from(read)
  return `${parts.slice(0, last(parts.length, (step) => fits(`${parts.slice(0, step + 1).join('')}…`)) + 1).join('')}…`
}

/**
 * For each name, where it stops being the same as the name most like it: the
 * start of the first word they do not share, ignoring case. 0 when no name
 * starts with the same word, and when there is nothing left to tell it by.
 */
export const whereNamesDiffer = (names: readonly string[]): readonly number[] => {
  const split = names.map((whole, index) => {
    const name = whole.slice(0, READ), at = starts(name)
    return { index, at, words: at.map((start, word) => name.slice(start, at[word + 1]).trim().toLocaleLowerCase()) }
  })
  const differs = names.map(() => 0)
  // Sorted, the name most like another stands beside it.
  const order = (a: readonly string[], b: readonly string[]): number => {
    for (let word = 0; word < a.length && word < b.length; word += 1) if (a[word] !== b[word]) return a[word]! < b[word]! ? -1 : 1
    return a.length - b.length
  }
  const sorted = [...split].sort((a, b) => order(a.words, b.words))
  for (let place = 1; place < sorted.length; place += 1) {
    const pair = [sorted[place - 1]!, sorted[place]!] as const
    let shared = 0
    while (shared < pair[0].words.length && pair[0].words[shared] === pair[1].words[shared]) shared += 1
    if (shared > 0) for (const one of pair) differs[one.index] = Math.max(differs[one.index]!, one.at[shared] ?? 0)
  }
  return differs
}
