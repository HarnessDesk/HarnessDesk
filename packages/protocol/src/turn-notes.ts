/**
 * What a turn's card says about the commits of its work: only what a person
 * should look at, with the files it is about. Written once here, so the window
 * and a phone say it in the same words.
 */

export interface TurnNote {
  readonly kind: 'leftOut' | 'before'
  readonly paths: readonly string[]
  readonly text: string
}

/** What `session/turnCommit` found. Every list is of files from the repository's top. */
export interface TurnNoteFacts {
  readonly commits?: readonly string[]
  /** Files the turn changed that its commits leave out. */
  readonly uncommitted?: readonly string[]
  /** Committed files that already held changes when the turn began, not this conversation's own work. */
  readonly before?: readonly string[]
}

const nameOf = (path: string): string => path.split('/').pop() || path

/** The first few files by name, by their whole path where two share a name, and how many more. */
export const namedFiles = (paths: readonly string[], most = 3): string => {
  const shown = paths.slice(0, most)
  const names = shown.map((path) => paths.some((other) => other !== path && nameOf(other) === nameOf(path)) ? path : nameOf(path))
  const rest = paths.length - shown.length
  return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ')
}

/** `most` is how many files a sentence names before it counts the rest. */
export const turnNotes = (facts: TurnNoteFacts, most = 3): readonly TurnNote[] => {
  const commit = (facts.commits?.length ?? 0) > 1 ? 'commits' : 'commit'
  const note = (kind: TurnNote['kind'], says: string, paths: readonly string[] | undefined): TurnNote[] =>
    paths?.length ? [{ kind, paths, text: `${says}: ${namedFiles(paths, most)}` }] : []
  return [
    ...note('leftOut', `Not in the ${commit}`, facts.uncommitted),
    ...note('before', `In the ${commit}, changed before this turn`, facts.before),
  ]
}
