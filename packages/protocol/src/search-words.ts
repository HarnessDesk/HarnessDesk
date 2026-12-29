/**
 * Matching a sentence of what someone wants against what a thing does —
 * "have another agent review the work" — rather than against its name. One
 * list, so ⌘K, the New Team picker and the host's search of conversation
 * names read the same sentence the same way.
 */

/** Words a sentence carries that say nothing about which thing is meant. */
const FILLER = new Set(['a', 'an', 'and', 'the', 'to', 'of', 'for', 'with', 'my', 'me', 'it', 'this', 'that', 'have', 'get', 'let', 'can', 'i', 'how', 'do'])

/** The words of `query` that mean something: lower-cased, longer than one letter, not filler. */
export const meaningfulWords = (query: string): readonly string[] =>
  query.trim().toLocaleLowerCase().split(/\s+/).filter((word) => word.length > 1 && !FILLER.has(word))

/** Whether each of `words` appears somewhere in `text`, in any order. */
export const hasEveryWord = (text: string, words: readonly string[]): boolean => {
  const haystack = text.toLocaleLowerCase()
  return words.length > 0 && words.every((word) => haystack.includes(word))
}
