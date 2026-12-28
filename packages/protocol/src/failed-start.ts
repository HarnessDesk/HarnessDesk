import type { RuntimeId, SessionKey } from './ids.js'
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

/** A first send with no conversation to own it yet. Kept on this desk until resolved. */
export interface FailedStart {
  readonly id: string
  readonly text: string
  readonly input: readonly UserContent[]
  readonly place: DraftStartPlace & { readonly cwd: string | null }
  readonly runtime?: RuntimeId
  readonly routeId: string | null
  readonly approvals?: { readonly runtime: RuntimeId; readonly value: HostApprovals }
  readonly carried?: { readonly runtime: RuntimeId; readonly values: Readonly<Record<string, string>> }
  /** What the composer's controls said when it was sent: a retry starts on these, or says why not. */
  readonly values?: Readonly<Record<string, OptionValue>>
  readonly sendAt?: number
  readonly session?: SessionKey
  /** An older record with a session and no delivery state may already have sent. */
  readonly delivery?: 'ready' | 'unconfirmed'
  readonly detail: string
}

export type FailedStartDelivery = { readonly outcome: 'accepted'; readonly session: SessionKey }
  | { readonly outcome: 'refused'; readonly detail: string }
  | { readonly outcome: 'unconfirmed'; readonly session?: SessionKey }
