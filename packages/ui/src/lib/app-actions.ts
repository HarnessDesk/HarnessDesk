import { commitPrompt, resolvePrompt } from './merge-back'

/**
 * A message the app wrote and sent to the agent for the person, when they
 * pressed a button that hands the agent a step — "Ask the agent to commit", "Let the
 * agent resolve it" — said in the transcript as the action it was.
 *
 * Drawn as the person's own bubble, the prompt read as something they had
 * typed, and nothing in the conversation said a button had started that turn.
 * Recognised by its words rather than by a mark sent with it, so a
 * conversation read back from the agent's own history after a restart says
 * the same; a person who types the very same sentence sees it said as the
 * same act, which it is.
 */

const HOLE = '\u0000'
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The prompt's fixed words, with each filled-in part (a branch, a file list) any one line. */
const shape = (filled: string): RegExp => new RegExp(`^${filled.split(HOLE).map(escape).join('[^\\n]+')}$`)

const ACTIONS: readonly { readonly words: string; readonly matches: RegExp }[] = [
  { words: 'Asked the agent to commit', matches: shape(commitPrompt(HOLE)) },
  { words: 'Asked the agent to resolve the merge conflicts', matches: shape(resolvePrompt(HOLE, [HOLE])) },
]

/** What the person did, when `text` is a prompt a button sent; null for anything they wrote. */
export const appAction = (text: string): string | null =>
  ACTIONS.find((action) => action.matches.test(text.trim()))?.words ?? null
