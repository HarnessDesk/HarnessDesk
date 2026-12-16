/** The names a project's base branch goes by, in the order they are looked for. */
const BASE_NAMES = ['main', 'master', 'trunk', 'development', 'develop'] as const

/**
 * The branch a person's merge answer lands on: the one checked out in the
 * Team's folder, or the project's base branch when the attempt itself is
 * checked out there. The host names it on the card and the answer's dialog
 * offers it, so both read this one rule. Null when there is no such branch.
 */
export const mergeBranchFor = (checkedOut: string | null, branches: readonly string[], attempt: string | null | undefined): string | null =>
  checkedOut && checkedOut !== attempt ? checkedOut
    : BASE_NAMES.find(name => branches.includes(name) && name !== attempt && name !== checkedOut) ?? null

/** `{{merge.into}}` in a card's title or detail: the branch `mergeBranchFor` names when the card is made. */
export const MERGE_INTO = /\{\{\s*merge\.into\s*\}\}/g
/** What `{{merge.into}}` reads as before, or without, a branch to name. */
export const MERGE_INTO_WORDS = 'the base branch'

/** A rule's title as a person reads it before any card is made of it. */
export const ruleTitleWords = (title: string): string => title.replace(MERGE_INTO, MERGE_INTO_WORDS)
