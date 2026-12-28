import type { UsageBilling, UsageCredits, UsageLane, UsageSource } from '@harnessdesk/protocol'

/**
 * A source that can say what one account has left.
 *
 * Vendor knowledge lives here, in the host, and nowhere above it: the renderer
 * reads `UsageReport`s and has no idea whether a figure came from an API, a
 * file another application wrote, or a bridge. Design:
 * `docs/usage-dashboard.md`.
 */

export interface MeterReading {
  /** Optional in-process billing identity for fencing usage and history. Never persisted or returned in a report. */
  readonly historyIdentity?: string | null
  /** Which account, when the source names one. */
  readonly account: string | null
  readonly plan: string | null
  readonly lanes: readonly UsageLane[]
  readonly credits: UsageCredits | null
  /** Set only when a limit has actually been hit. */
  readonly reached: string | null
  /**
   * When the *source* obtained these numbers — not when we read them. A cache
   * another application wrote an hour ago is an hour old however fresh our
   * read of it is, and saying otherwise is the one lie a freshness line can tell.
   */
  readonly fetchedAt: number
  readonly staleAfterMs: number
  /**
   * Set when the source cannot show these figures are for the account the
   * agent runs as, naming whose they are instead ("agy CLI sign-in"). The
   * service then files them under `UsageReport.unverified`, never `lanes`,
   * so they are shown and never decide whether the agent can run.
   */
  readonly unverified?: string
  /** See `UsageBilling`; carried through to `UsageReport.billing` as-is. */
  readonly billing?: UsageBilling
}

/**
 * Thrown by a meter's `read()` when the source itself said the sign-in or
 * key is wrong — a 401, a revoked token — never for a plain network hiccup
 * or an unreadable body. `UsageService` files this beside the report as
 * `UsageError.needsSignIn`, so a card offers "sign in / check key" rather
 * than a retry that will only fail the same way again.
 */
export class MeterAuthError extends Error {}

export interface UsageMeter {
  /** No runtime calls, including account lookups, even on manual refresh. */
  readonly localBillingOnly?: boolean
  /** The runtime can refresh an empty cache without creating a conversation. */
  readonly headlessRefresh?: boolean
  /** Stable id, referenced from the agent registry. */
  readonly id: string
  /** Named in the card footer, in words: "from its own cache". */
  readonly source: UsageSource
  /**
   * Null when this meter has nothing to say — the file is absent, the agent is
   * signed out. Null is not an error and produces no card content of its own.
   */
  read(): Promise<MeterReading | null>
  /** False when a runtime switched credential stores and this account's entire usage report is inapplicable. */
  readonly appliesToAccount?: () => boolean
  /** Files whose change means a re-read. Watched instead of polled. */
  watchPaths(): readonly string[]
}

const HOUR = 3_600_000

/** Everything a meter needs to turn a percentage into a lane. */
export const lane = (
  input: Omit<UsageLane, 'label'> & { readonly label?: string },
): UsageLane => ({
  label: input.label ?? input.id,
  ...input,
})

/** Window lengths for the lane kinds every plan seems to share. */
export const WINDOW_MINUTES = {
  session: 5 * 60,
  daily: 24 * 60,
  weekly: 7 * 24 * 60,
  monthly: 30 * 24 * 60,
} as const

export const DEFAULT_STALE_AFTER_MS = HOUR
