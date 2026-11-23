import type { SeatReason } from '@harnessdesk/protocol'

/** The refusal the flow runner records when no distinct provider can be seated. */
export const INDEPENDENT_PROVIDER = 'This step needs an independent provider. Choose a seat from another provider.'

/** Shared pre-open and post-open provider rule for execution and its dry run. */
export const independentProviderReason = (
  candidate: string | null,
  writers: ReadonlySet<string | null>,
  confirmed = false,
): SeatReason | null => {
  // A known clash is named first: an unreadable second writer never hides it.
  if (candidate !== null && writers.has(candidate)) return { kind: 'sameProvider' }
  // An unread provider is never independent on its own; only the person's
  // answer at start, recorded on the run, lets it through.
  if (writers.has(null) || candidate === null) return confirmed ? null : { kind: 'unknownProvider' }
  return null
}
