/** The names a project's base branch goes by, in the order they are looked for. */
const BASE_NAMES = ['main', 'master', 'trunk', 'development', 'develop'] as const

/**
 * The branch a person's merge answer lands on: the one checked out in the
 * Team's folder, or the project's base branch when the attempt itself is
 * checked out there. The host names it on the card and the answer's dialog
 * offers it, so both read this one rule. Null when there is no such branch.
 *
 * A Team that works on the base branch itself, which is where a project with
 * one branch always works, has left its attempt where it belongs: the answer
 * is that branch, with nothing to merge. Without this the only answer left to
 * the person was to drop the work (a first Team on a new project, 2026-12-24).
 */
export const mergeBranchFor = (checkedOut: string | null, branches: readonly string[], attempt: string | null | undefined): string | null =>
  checkedOut && checkedOut !== attempt ? checkedOut
    : checkedOut && ((BASE_NAMES as readonly string[]).includes(checkedOut) || (branches.length === 1 && branches[0] === checkedOut)) ? checkedOut
    : BASE_NAMES.find(name => branches.includes(name) && name !== attempt && name !== checkedOut) ?? null

/** `{{merge.into}}` in a card's title or detail: the branch `mergeBranchFor` names when the card is made. */
export const MERGE_INTO = /\{\{\s*merge\.into\s*\}\}/g
/** What `{{merge.into}}` reads as before, or without, a branch to name. */
export const MERGE_INTO_WORDS = 'the base branch'

/**
 * A merge card's words when the reviewed work was made on the branch it would
 * merge into: there is an answer to give and nothing to merge. Only the words
 * HarnessDesk's own Flows carry are changed; a project's own stay as written.
 */
export const mergeWordsInPlace = (text: string): string => text
  .replace(/^Merge the reviewed change into \{\{\s*merge\.into\s*\}\}$/, 'Approve the reviewed change')
  .replace(/^Merge revision (\{\{\s*evidence\.review\.short\s*\}\}) on \{\{\s*evidence\.review\.branch\s*\}\} into (\{\{\s*merge\.into\s*\}\}), or drop it\./,
    'Revision $1 is already on $2, where this Team worked. Approve it, or drop it.')

/** What of a Team's own is on the branch an answer merges into: the newest such commit, and how the attempt stands to it. */
export interface LandedRevision {
  readonly branch: string
  readonly at: string
  /** The attempt was made without it. */
  readonly apart?: true
  /** The attempt is on that branch whole, under whatever name: nothing is left to add. */
  readonly whole?: true
}

/** That revision in a sentence, wherever a person is asked for the answer. */
export const landedWords = ({ branch, at }: LandedRevision): string => `This Team’s revision ${at.slice(0, 7)} is already on ${branch}.`

/**
 * A merge card's words when part of this Team's work is on that branch
 * already (#2932): merging adds the rest, and dropping takes nothing back. An
 * attempt made without that part is no rest of it, so it keeps its title, and
 * one that is there whole asks for an answer like work done on the branch.
 * Like the words above, only those HarnessDesk's own Flows carry are changed;
 * a project's own title is left alone, and its detail gets the sentence.
 */
export const mergeWordsLanded = (words: { readonly title: string; readonly detail?: string | null }, landed: LandedRevision): { readonly title: string; readonly detail: string } => {
  // The card is told the branch as a value: a name may hold the braces its words use.
  const short = landed.at.slice(0, 7), said = landedWords({ ...landed, branch: '{{merge.into}}' })
  const inPlace = landed.whole && words.detail ? mergeWordsInPlace(words.detail) : words.detail
  if (inPlace && inPlace !== words.detail) return { title: mergeWordsInPlace(words.title), detail: inPlace }
  const title = landed.whole ? mergeWordsInPlace(words.title) : landed.apart ? words.title
    : words.title.replace(/^Merge the (reviewed|picked) change into (\{\{\s*merge\.into\s*\}\})$/, 'Merge the rest of the $1 change into $2')
  const own = /^Merge (revision \{\{\s*evidence\.review\.short\s*\}\}) on (\{\{\s*evidence\.review\.branch\s*\}\}) into (\{\{\s*merge\.into\s*\}\}), or drop it\./
  const detail = words.detail ?? ''
  if (!own.test(detail)) return { title, detail: [detail, said].filter(Boolean).join('\n\n') }
  return {
    title,
    detail: detail.replace(own, landed.apart
      ? `${said} The change under review was made without it. Merge $1 on $2 into $3, or drop it: ${short} stays on $3.`
      : `${said} Merge $1 on $2 to add the rest, or drop it: ${short} stays on $3.`),
  }
}

/** A rule's title as a person reads it before any card is made of it. */
export const ruleTitleWords = (title: string): string => title.replace(MERGE_INTO, MERGE_INTO_WORDS)
