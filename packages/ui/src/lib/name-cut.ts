/**
 * Cutting a name to the room a row has, between its words.
 *
 * A list is scanned by its names' beginnings, so a long name ends in an
 * ellipsis after its last whole word that fits, or inside the next one where
 * much of the row would stay empty (`intoNextWord`). Where that would leave two
 * names reading the same, the words between their beginning and the part that
 * differs give way: `Checkout summary on … upright` beside
 * `Checkout summary on … sideways`. The beginning itself stays, so a row still
 * says what it is.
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

/** Every beginning of a text that stops before one of its words, shortest first. */
const beginnings = (text: string): readonly string[] => {
  const read = text.slice(0, READ)
  return starts(read).slice(1).map((end) => trimmed(read.slice(0, end))).filter(Boolean)
}

/** The longest beginning, a whole word at a time, that `fits`; null when not one word does. */
const beginning = (text: string, fits: (part: string) => boolean): string | null => {
  const parts = beginnings(text)
  return parts[last(parts.length, (step) => fits(parts[step]!))] ?? null
}

const graphemes = (text: string): readonly string[] => letters ? Array.from(letters.segment(text), (part) => part.segment) : Array.from(text)

/** A beginning shorter than this, "A" or "The", does not say what a row is while there is room for more. */
const SAYS = 4
/** The fewest letters of a word worth showing of it. */
const TELLS = 2

/**
 * The beginning of a name, then where it differs from another, from `differs`
 * on. The first words always stay: enough of them to say what the row is, or
 * the first alone where more would leave two rows that read the same. Null when
 * there is no room for that and enough of the difference to tell it by.
 */
const toldApart = (name: string, differs: number, fits: (text: string) => boolean): string | null => {
  const shared = name.slice(0, differs), rest = name.slice(differs)
  const all = trimmed(shared)
  const heads = beginnings(shared).filter((head) => head !== all)
  // Past the last head stands the whole shared part, with nothing left out after it.
  const whole = heads.length
  const draw = (head: number, tail: string): string => head < whole ? `${heads[head]} … ${tail}` : `${shared}${tail}`
  const says = heads.findIndex((head) => head.length >= SAYS)
  const enough = says < 0 ? whole : says
  return toldFrom(enough) ?? (enough > 0 ? toldFrom(0) : null)

  /** The name with at least the beginning `least`. */
  function toldFrom(least: number): string | null {
    /** The most of the beginning that fits before `tail`; null when the least of it does not. */
    const before = (tail: string): number | null => {
      if (shared.length <= READ && fits(draw(whole, tail))) return whole
      const more = last(whole - least, (step) => fits(draw(least + step, tail)))
      return more < 0 ? null : least + more
    }
    if (rest.length <= READ) {
      const head = before(rest)
      if (head !== null) return draw(head, rest)
    }
    const tails = beginnings(rest)
    const word = tails[0] ?? (rest.length <= READ ? rest : null)
    const wordTail = word === null ? null : word === rest ? rest : `${word}…`
    const head = wordTail === null ? null : before(wordTail)
    if (head !== null) {
      // One whole word of the difference, then the beginning, then more of the difference.
      const more = last(tails.length, (step) => fits(draw(head, `${tails[step]}…`)))
      return draw(head, more < 0 ? wordTail! : `${tails[more]}…`)
    }
    // Not one whole word of it fits: cutting into it is the only way left to show it.
    const parts = graphemes((tails[0] ?? rest).slice(0, READ))
    const part = (step: number): string => `${parts.slice(0, TELLS + step).join('')}…`
    const short = least < whole || shared.length <= READ
    const more = short ? last(parts.length - TELLS + 1, (step) => fits(draw(least, part(step)))) : -1
    return more < 0 ? null : draw(least, part(more))
  }
}

/** The least of a row a whole-word cut leaves empty, and the letters of the next word that then fit, before the cut goes into it. */
const EMPTY = 1 / 4
const LETTERS = 4

/**
 * A beginning that goes on into its next word, for a name like no other, where
 * ending at `plain` leaves much of the row empty. Null when it does not, or when
 * so few letters fit that they would read as another word.
 */
const intoNextWord = (name: string, plain: string, width: number, measure: (text: string) => number): string | null => {
  if (width - measure(`${plain}…`) <= width * EMPTY) return null
  const read = name.slice(0, READ), at = starts(read)
  const next = at.map((end) => trimmed(read.slice(0, end))).lastIndexOf(plain)
  if (next < 0) return null
  const parts = graphemes(read.slice(at[next], at[next + 1]))
  const upTo = (step: number): string => read.slice(0, at[next]) + parts.slice(0, step + 1).join('')
  const into = trimmed(upTo(last(parts.length, (step) => measure(`${upTo(step)}…`) <= width)))
  return (into.slice(at[next]).match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= LETTERS ? into : null
}

/**
 * A name as it is drawn in `width`. `differs` is where it stops being the same
 * as another name in its list (`whereNamesDiffer`), 0 when none starts like it:
 * that one is cut only at its end, and inside a word where a whole one would
 * leave much of the row empty.
 */
export const cutName = (name: string, width: number, measure: (text: string) => number, differs = 0): string => {
  const fits = (text: string): boolean => measure(text) <= width
  if (name.length <= READ && fits(name)) return name
  const plain = beginning(name, (part) => fits(`${part}…`))
  if (differs > 0 && (plain?.length ?? 0) <= differs) {
    const told = toldApart(name, differs, fits)
    if (told) return told
  }
  if (plain) return `${(differs === 0 && intoNextWord(name, plain, width, measure)) || plain}…`
  // One word wider than the row: the only cut there is runs through it, between its letters.
  const parts = graphemes(name.slice(0, READ))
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
