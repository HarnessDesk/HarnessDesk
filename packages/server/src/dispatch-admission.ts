/**
 * Told as an effect begins. `stillAllowed` is asked just before that, while nothing of the effect has been written
 * down, and throws to stop it: a grant can have been taken back while the desk was getting ready. `made` is told once
 * the effect is there: before it, an agent's own refusal means nothing was made.
 */
export type EffectStarted = (() => void) & { readonly stillAllowed?: () => void; readonly made?: () => void }

/** Host-only admission: asynchronous scope proof plus the synchronous fence at
 * the actual effect boundary. The latter must be checked after the last await. */
export type DispatchAdmission<T> = ((value: T) => Promise<void>) & {
  /** The message must wait for a separate turn and keep its composed input. */
  readonly fixedQueueEntry?: true
  readonly assertDispatch?: () => void
  /** Host receipts distinguish queue admission from the actual send. */
  readonly dispatchStarted?: () => void
  /** The ID returned by this exact accepted send, with its live handle. */
  readonly dispatchAccepted?: (turnId: string, live: T) => void
  /** A carry-on-owned queued send must not be retried after an unconfirmed effect. */
  readonly retireUnconfirmed?: boolean
  /** A send crossed the effect boundary but its outcome could not be confirmed. */
  readonly dispatchUnconfirmed?: () => Promise<void>
  readonly queueRemoved?: () => void
  readonly dispatchRefused?: () => void
}
