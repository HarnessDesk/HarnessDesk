import type { SeatReason } from '@harnessdesk/protocol'

/** The refusal the flow runner records when no distinct provider can be seated. */
export const INDEPENDENT_PROVIDER = 'This step needs an independent provider. Choose a seat from another provider.'

/** The dry run's winning runtimes, in binding order for each role. */
export type FlowIndependenceRuntimes = Readonly<Record<string, readonly string[]>>

/**
 * Whether a Run's yeses (`FlowExecution.independent`) hold one for this seat of the step. Each is a question's id, which
 * begins with the seat it was asked about; a Run started before seats were asked about one by one holds the step's own id.
 */
export const saidOfSeat = (independent: readonly string[] | undefined, role: string, index: number): boolean =>
  independent?.some((id) => id === role || id.startsWith(`${role}[${index}]:`)) === true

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
