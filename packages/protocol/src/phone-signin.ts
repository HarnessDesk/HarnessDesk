/**
 * Signing this computer's agents in from a paired phone (`phone/signin/…`, `docs/phone-sign-in.md`).
 *
 * The agent's own sign-in runs on this computer and keeps what it makes there. The phone is only the browser: it is
 * given a page to open and a code to type or paste, and hears how it ended. No shape below has a field for an account,
 * an address of a person or a credential, so none can be shown by adding one to a desk record.
 */

/**
 * What the computer knows of one agent's sign-in.
 *
 * - `signedIn`: it holds an account, and nothing has said it no longer works.
 * - `needed`: it has none, or its service asked for a new sign-in.
 * - `unknown`: the computer has not asked it yet, or it did not answer. Ask for this agent alone to have it asked.
 * - `untracked`: the agent keeps its sign-in to itself, and the computer cannot say.
 * - `unavailable`: its program is missing or will not run.
 */
export type PhoneSignInState = 'signedIn' | 'needed' | 'unknown' | 'untracked' | 'unavailable'

/** One way to sign this agent in that a phone can finish. */
export interface PhoneSignInWay {
  readonly id: string
  readonly label: string
}

export interface PhoneSignInAgent {
  readonly agent: string
  readonly name: string
  /** Which mark to draw: the same key a session row carries. */
  readonly brand?: string
  readonly state: PhoneSignInState
  /** Empty when this agent cannot be signed in from a phone; `note` then says where it can. */
  readonly ways: readonly PhoneSignInWay[]
  readonly note?: string
  /** The command that signs it in, typed in a terminal on that computer. */
  readonly command?: string
  /** The sign-in this phone started, while it is open and for a few minutes after it ended. Never another phone's. */
  readonly attempt?: PhoneSignInAttempt
  /** Another phone is signing this agent in now. */
  readonly busy?: true
}

export interface PhoneSignInList {
  readonly agents: readonly PhoneSignInAgent[]
}

/**
 * - `starting`: the agent has not given its page yet.
 * - `open`: the page is ready, and the agent waits for the person.
 * - `checking`: a pasted code was handed to the agent.
 * - `done`, `failed`: over.
 */
export type PhoneSignInStep = 'starting' | 'open' | 'checking' | 'done' | 'failed'

export interface PhoneSignInAttempt {
  readonly id: string
  readonly agent: string
  readonly step: PhoneSignInStep
  /** The vendor's page, always https. Only while the sign-in is open, and only to the phone that started it. */
  readonly url?: string
  /** The code to type on that page. */
  readonly code?: string
  /** The page shows a code to bring back: send it with `phone/signin/code`. */
  readonly takesCode?: true
  /** The agent refused the last code it was given and still waits for one. */
  readonly codeRefused?: true
  /** Epoch milliseconds: when the computer stops waiting. */
  readonly expiresAt: number
  /** Why it failed, in a sentence. */
  readonly error?: string
}

/** Why a request could not be done, for a person to act on: not a broken link and not a missing permission. */
export type PhoneSignInProblem =
  /** Another phone is signing this agent in. */
  | 'busy'
  /** This agent is signed in already. */
  | 'signedIn'
  /** This agent, or this way, cannot be signed in from a phone. */
  | 'notFromPhone'
  /** The agent is missing, will not start, or did not answer. */
  | 'agentUnavailable'
  /** That sign-in is over, or was never this phone's. */
  | 'ended'
  /** The sign-in is not waiting for a code now, or the agent could not take it. */
  | 'codeNotTaken'

export type PhoneSignInAnswer =
  | { readonly attempt: PhoneSignInAttempt }
  | { readonly problem: string; readonly code: PhoneSignInProblem }

/** Longer than any code a sign-in page shows. */
export const PHONE_SIGN_IN_CODE_LIMIT = 4_096
