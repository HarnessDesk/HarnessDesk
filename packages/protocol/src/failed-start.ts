import type { RuntimeId, SessionId, SessionKey } from './ids.js'
import type { UserContent } from './items.js'
import type { HostApprovals, OptionValue } from './options.js'

export interface DraftStartPlace {
  readonly cwd?: string | null
  readonly testCommit?: string
  readonly worktree?: string
  readonly base?: string
  readonly fromDefault?: boolean
  /** A worktree of its own if the folder uses Git, which was not known yet when this was chosen. */
  readonly isolated?: boolean
}

/** A first send with no conversation to own it yet. Kept on this desk from the press of Send until resolved. */
export interface FailedStart {
  readonly id: string
  readonly text: string
  readonly input: readonly UserContent[]
  /** `whole`: nothing of the choice was left out. A record without it may be of a version that kept only the folder. */
  readonly place: DraftStartPlace & { readonly cwd: string | null; readonly whole?: true }
  readonly runtime?: RuntimeId
  readonly routeId: string | null
  /** The project it was written in. */
  readonly project?: string
  readonly approvals?: { readonly runtime: RuntimeId; readonly value: HostApprovals }
  readonly carried?: { readonly runtime: RuntimeId; readonly values: Readonly<Record<string, string>> }
  /** What the composer's controls said when it was sent: a retry starts on these, or says why not. */
  readonly values?: Readonly<Record<string, OptionValue>>
  readonly sendAt?: number
  readonly session?: SessionKey
  /** An older record with a session and no delivery state may already have sent. */
  readonly delivery?: 'ready' | 'unconfirmed'
  readonly detail: string
  /** What the person has to give before this can be sent: another place or chat, or a picture an earlier version had no room for. */
  readonly needs?: 'picture' | 'place' | 'chat'
}

/** Whose a saved message is, asked before anything is made for it. `start` is null when the desk has not been given it yet. */
export type FailedStartClaim = { readonly outcome: 'yours'; readonly start: FailedStart | null; readonly folderGone: boolean }
  | { readonly outcome: 'sent'; readonly session: SessionKey }
  | { readonly outcome: 'discarded' }
  /** Another window is sending it at this moment. */
  | { readonly outcome: 'busy' }

/** What one start made for itself. */
export interface StartMade {
  readonly chat?: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
  /** The path of the worktree. */
  readonly worktree?: string
}

/** `kept` is one sentence for the person: what stayed, where it is and why. */
export interface StartTakenBack { readonly chatGone: boolean; readonly kept: string | null }

/** Whether there is anything in a message for an agent to read. */
export const hasContent = (input: readonly UserContent[]): boolean => input.some((part) => part.type !== 'text' || part.text.trim().length > 0)

export type FailedStartDelivery = { readonly outcome: 'accepted'; readonly session: SessionKey }
  | { readonly outcome: 'refused'; readonly detail: string }
  /** Its chat could not be opened again. This is the message without that chat, and it says why. */
  | { readonly outcome: 'closed'; readonly start: FailedStart }
  | { readonly outcome: 'unconfirmed'; readonly session?: SessionKey }
