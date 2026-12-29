export type StepKind = 'agent' | 'check' | 'person' | 'job' | 'consent'

export interface FlowStep {
  readonly id: string
  readonly kind: StepKind
  /** The id as a word: `test_review` is "Test review". */
  readonly name: string
  /** The one earned line: what an Agent may do, the command a check runs, the words a person may answer. */
  readonly line: string
  /** The full command or ceiling meaning, kept on hover. */
  readonly title?: string
  /**
   * What the step is, on hover of its name, where the name alone does not say:
   * a person's step is named for its role ("Referee"), which read as jargon
   * until it said that the person decides there (blind test round 24).
   */
  readonly about?: string
  /** How many seats the step opens at once; more than one is drawn as a fanned stack. */
  readonly count: number
  /** The Agents the step names, for the list; a check or a person names none. */
  readonly agents: readonly string[]
}

export interface FlowRuleView {
  readonly id: string
  readonly on: string
  readonly to: string
  /** The outcome that takes the rule, or what the desk saw if none does; null when nothing guards it. */
  readonly word: string | null
  /** The whole guard, as a sentence. */
  readonly when: string
}

export interface FlowModel {
  readonly name: string
  readonly steps: readonly FlowStep[]
  readonly rules: readonly FlowRuleView[]
  /** The step the Flow starts at. */
  readonly seed: string
  /** `layout.positions` of the current format, read defensively; empty when the file carries none. */
  readonly positions: Readonly<Record<string, GraphPoint>>
  /** Whether something in `layout.positions` was dropped for being unreadable. */
  readonly invalidPositions: boolean
}

/** The protocol's `stepName`, which a web page cannot load: it is built from this file and the protocol's types alone. */
export const stepName = (id: string): string => {
  const words = id.replace(/[_\-\s]+/g, ' ').trim()
  return words === '' ? '' : `${words[0]!.toUpperCase()}${words.slice(1)}`
}

export type FlowStepState = 'future' | 'done' | 'working' | 'paused' | 'waiting' | 'blocked' | 'stopping' | 'stopped'
/** The protocol's `FlowUnreviewed`, told here for the same reason: what the review read, and what the branch is at. */
export interface OlderReview {
  readonly approved: string
  readonly at: string
}

/** Said beside a step that waits on a person when the review they would rely on read an earlier commit. */
export const OLDER_REVIEW = 'Older version reviewed'
export const olderReviewTitle = (one: OlderReview): string =>
  `The review approved ${one.approved.slice(0, 7)}, and the change is at ${one.at.slice(0, 7)} now.`

export interface FlowStepRun {
  readonly state: FlowStepState
  /** The open person step whose change moved past its review; absent everywhere else. */
  readonly olderReview?: OlderReview
  /** Null when earlier check results are unavailable or damaged. */
  readonly runs: number | null
  readonly durationMs: number | null
  readonly since: number | null
  readonly line: string | null
  readonly seats: readonly string[]
  /** How many of the round's own answers are in, for a step that asked several Seats at once. */
  readonly answers?: { readonly done: number; readonly total: number }
}
export interface FlowRuleRun { readonly count: number; readonly current: boolean }
export interface FlowOverlay {
  readonly steps: ReadonlyMap<string, FlowStepRun>
  readonly rules: ReadonlyMap<string, FlowRuleRun>
}
/** Every step kind, named in the plain word the editor shows for it. */
export const ROLE_KIND_WORDS: Readonly<Record<StepKind, string>> = {
  job: 'Job', consent: 'Consent', agent: 'Agent', check: 'Check', person: 'Person',
}

export type GraphPoint = { readonly x: number; readonly y: number }

export const defaultGraphPosition = (index: number): GraphPoint => ({ x: 40, y: 40 + index * 96 })

/** Keep spacing inside recorded outcomes while reading their separators as spaces. */
export const outcomeWord = (word: string): string => {
  const spaced = word.replace(/[-_]+/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
