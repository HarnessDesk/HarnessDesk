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

/** A rule's title as a person reads it before any card is made of it. */
export const ruleTitleWords = (title: string): string => title.replace(MERGE_INTO, MERGE_INTO_WORDS)
