/**
 * Told as an effect begins. `stillAllowed` is asked just before that, while nothing of the effect has been written
 * down, and throws to stop it: a grant can have been taken back while the desk was getting ready.
 *
 * `whenDelivered` stays with a message that has to wait. It is asked as that message goes, and throws to keep it
 * waiting: what was so when it was written may not be by then. `joins`: it would go into the turn that is running.
 * The person who sends it on ends it. `sender`: the paired device whose words they are, which alone may answer for them
 * after a restart.
 */
export type EffectStarted = (() => void) & { readonly stillAllowed?: () => void; readonly whenDelivered?: QueuedHold }
export type QueuedHold = ((joins?: boolean) => void) & { readonly sender?: string }

/** Host-only admission: asynchronous scope proof plus the synchronous fence at
 * the actual effect boundary. The latter must be checked after the last await. */
export type DispatchAdmission<T> = ((value: T) => Promise<void>) & {
  /** The message must wait for a separate turn and keep its composed input. */
  readonly fixedQueueEntry?: true
  readonly assertDispatch?: () => void
  /** Waited for once the host has done its own work for a send, with only the synchronous fence after it. */
  readonly lastLook?: () => Promise<void>
  /** Host receipts distinguish queue admission from the actual send. */
  readonly dispatchStarted?: () => void
  /** The ID returned by this exact accepted send, with its live handle. */
  readonly dispatchAccepted?: (turnId: string, live: T) => void
  /** Retire an unconfirmed queued send. 'hold' also records its words in the transcript and pauses the remaining queue. */
  readonly retireUnconfirmed?: boolean | 'hold'
  /** A send crossed the effect boundary but its outcome could not be confirmed. */
  readonly dispatchUnconfirmed?: () => Promise<void>
  readonly queueRemoved?: () => void
  readonly dispatchRefused?: () => void
}
