import {
  answerEffect, followOf, opensWords as opens, type Approval, type ApprovalDecision, type ApprovalId, type FlowExecution, type FlowPolicy, type Intent, type SessionKey,
} from '@harnessdesk/protocol'
import { stepName } from './flow-model'
import { approvalChoiceOrder } from './approval-order'
import { flowStepOf } from './board-facts'
import { boardToolLabel, boardToolNamedBy, boardToolPlacement } from './board-tool-note'

/**
 * What a person can do about what needs them, as plain data the Overview's
 * Needs-you rows and the Run inspector both draw: the answers a step offers
 * and what each will do, what abandoning a card will do, and the choices an
 * approval or a question holds. Nothing here reads a store or a component.
 *
 * The consequence sentences are read from the Run's own frozen Flow
 * (`followOf`), because the host's reply to an answer or an abandon says
 * nothing of them. Where the Flow cannot be read that way a sentence says so
 * rather than guess.
 */

const finished = (card: Intent | undefined): boolean => card?.state === 'done' || card?.state === 'abandoned'

/** A card that has not finished: open, claimed or blocked. */
export const abandonable = (card: Intent): boolean => !finished(card)

// ------------------------------------------------------------ a person's step

export interface StepAnswer {
  /** The word the answer carries; null on a step that declares none, which the board offers as "Mark done". */
  readonly outcome: string | null
  /** What the Run does after it, or null when the Flow cannot be read that way. */
  readonly effect: string | null
}

export type StepDoor =
  | { readonly kind: 'answer'; readonly card: number; readonly answers: readonly StepAnswer[] }
  /** A review step needs the attempt it answers for, which only the board's picker records. */
  | { readonly kind: 'review'; readonly card: number; readonly merge?: 'merge' | 'approve'; readonly sendBack?: true }
  | { readonly kind: 'decision'; readonly card: number }

export const reviewDoorLabel = (door?: StepDoor | null): string =>
  door?.kind === 'review' && door.merge === 'merge' ? 'Approve and merge…' :
    door?.kind === 'review' && door.merge === 'approve' ? 'Approve the reviewed change…' : 'Pick an attempt…'

export const endsWithoutMerging = (card: Intent, execution?: FlowExecution | null): boolean => {
  const door = stepDoor(card, execution)
  return execution?.state === 'running' && door?.kind === 'review' && Boolean(door.merge) &&
    !execution.document.flow.rules.some(rule => rule.on === card.role)
}

/**
 * The way to answer a card a Flow addressed to a person, or null when it has
 * none: the card is not a person's step in this Run, or has been answered or
 * set aside. The words are the role's own, the same ones the board offers.
 */
export const stepDoor = (card: Intent, execution: FlowExecution | null | undefined): StepDoor | null => {
  if (!execution || finished(card)) return null
  const step = flowStepOf(card, undefined, [execution])
  if (step?.kind !== 'person') return null
  if (step.review) {
    const round = execution.rounds.find(one => one.cards.includes(card.id))
    const flow = execution.document.format === 'agents' ? execution.document.flow : null
    const declared = flow?.roles.find(role => role.id === round?.role)
    const ruleId = round && /^after:\d+:(.+)$/.exec(round.cause)?.[1]
    const approved = ruleId && flow?.rules.some(rule =>
      rule.id === ruleId && rule.then.role === round?.role && rule.when?.evidence?.some(guard => 'review' in guard && guard.review === 'approve'))
    const merge = (approved || round?.inPlace) && declared?.kind === 'person' && declared.review && declared.outcomes.includes('merged')
    return { kind: 'review', card: card.id,
      ...(merge ? { merge: round?.inPlace ? 'approve' : 'merge' } : {}),
      ...(merge && execution.state === 'running' && round?.state === 'running' && card.state === 'open' ? { sendBack: true } : {}) }
  }
  if (step.unchanged) return { kind: 'decision', card: card.id }
  const flow = execution.document.format === 'agents' ? execution.document.flow : null
  const role = card.role ?? ''
  const words: readonly (string | null)[] = step.outcomes.length > 0 ? step.outcomes : [null]
  return {
    kind: 'answer', card: card.id,
    answers: words.map((outcome) => ({ outcome, effect: flow ? answerEffect(flow, role, outcome, execution.state) : null })),
  }
}

// ----------------------------------------------------------- abandoning a card

const GENERIC = 'Abandoning sets the card aside. If a rule follows its role, the next round opens as usual.'

/**
 * What abandoning this card will do to its Run, said the way the engine will
 * do it: nothing after a Run that is not running or a round that is over; the
 * round's decision still to come while its other cards are unfinished; and
 * otherwise the rule that reads the round with this card as it stands, which
 * for an abandoned card has no answer.
 */
export const abandonEffect = (execution: FlowExecution, cards: readonly Intent[], card: Intent): string => {
  const round = execution.rounds.find((one) => one.cards.includes(card.id))
  const document = execution.document
  if (!round || document.format !== 'agents') return GENERIC
  if (execution.state !== 'running') return `This Run is ${execution.state}, so no rule follows${execution.state === 'stalled' ? ' now' : ''}: abandoning only sets the card aside.`
  if (round.state === 'closed' || execution.rounds.at(-1)?.n !== round.n) return 'Its round has already ended, so no rule follows: abandoning only sets the card aside.'
  // The engine reads a card it cannot find as unfinished, so the round keeps waiting for it.
  const unfinished = round.cards.filter((id) => id !== card.id && !finished(cards.find((one) => one.id === id)))
  if (unfinished.length > 0) {
    return `This ${stepName(round.role)} step stays open until its other ${unfinished.length === 1 ? 'card finishes' : 'cards finish'} (${unfinished.map((id) => `#${id}`).join(', ')}). `
      + `Then the rule that follows the ${round.role} role decides, with this card counting as no answer.`
  }
  const flow = document.flow
  const follow = followOf(flow, round.role, round.cards.map((id) => (id === card.id ? card : cards.find((one) => one.id === id))?.outcome ?? null))
  if (follow.kind === 'opens') {
    return follow.guarded
      ? `The rule that follows the ${round.role} role still applies, so abandoning this card may open ${opens(flow, follow.role)}, depending on the Run's evidence.`
      : `The rule that follows the ${round.role} role still fires, so abandoning this card opens ${opens(flow, follow.role)}.`
  }
  return follow.ruled
    ? `No rule that follows the ${round.role} role accepts a card with no answer, so abandoning this card ends the Run without a next step.`
    : `Nothing follows the ${round.role} role, so abandoning this card ends the Run without a next step.`
}

// ----------------------------------------------------- an approval or question

/**
 * Everything a Needs-you row and the Run inspector can do about what needs a
 * person, so the screens that draw them hold no store: the doors, and the
 * calls that answer through them. `respond` and `answerStep` are the same
 * requests the docked approval and the board make.
 */
export interface NeedsYouAnswers {
  /** The way to answer a person's card, or null when it has none now. */
  readonly stepDoor: (card: number) => StepDoor | null
  /** The way to answer this open approval or question, addressed within its conversation. */
  readonly approvalDoor: (approval: ApprovalId, key: SessionKey) => (ApprovalDoor & { readonly key: SessionKey; readonly approval: Approval }) | null
  /** Answers a person's card, and rejects with the host's refusal. */
  readonly answerStep: (card: number, outcome: string | null, note: string) => Promise<void>
  /** Refused choices persist above the row while the store restores its optimistic request removal. */
  readonly approvalRefusals: (key: SessionKey, approval: Approval) => readonly ApprovalRefusal[]
  readonly respond: (key: SessionKey, approval: Approval, decision: ApprovalDecision, choiceId: string) => Promise<void>
  /** Opens the picker over a review step's attempts, over the view that asked (sam-45). */
  readonly pickAttempt: (card: number) => void
  readonly sendBack?: (card: number, feedback: string) => Promise<void>
}

export interface ApprovalChoice {
  readonly id: string
  readonly label: string
  /** The plain yes is the one filled answer; every other is quiet, and so is a yes that lasts. */
  readonly primary: boolean
  readonly decision: ApprovalDecision
  /** What the agent said this choice does, on hover. */
  readonly title?: string
}

/** What is being approved, shown with the choices so an answer is given knowing it: the command whole, the files a change touches, what an access would open, and why the runtime asks. */
export interface ApprovalDetail {
  readonly code?: string
  readonly reason?: string
  /** The working folder for any command approval. */
  readonly folder?: string
  /** What a person calls that folder, where only an id names it: the chat or the Team its worktree is for. */
  readonly folderCalled?: string
  /** That folder is outside the conversation's project. */
  readonly folderOutside?: true
  /** For stdin requests, what receives the input. */
  readonly inputTo?: { readonly command: string }
  readonly lists?: readonly { readonly label: string; readonly items: readonly string[] }[]
}

export interface ApprovalDoor {
  readonly detail: ApprovalDetail
  readonly choices: readonly ApprovalChoice[]
  /** The request needs more than a button, so its conversation holds the form to answer it. */
  readonly elsewhere: boolean
}

export type ApprovalResponseResult =
  | { readonly ok: true; readonly unsentReason?: true }
  | { readonly ok: false; readonly message: string }

export interface ApprovalRefusal {
  readonly choiceId: string
  readonly message: string
}

/** How a runtime words the board-tool grants, when it has its own words for them. */
export interface BoardToolWords {
  readonly sessionOptionLabel?: string | undefined
  readonly onceOptionLabel?: string | undefined
}

const detailOf = (approval: Exclude<Approval, { type: 'userInput' | 'elicitation' }>, reach: RequestReach | null): ApprovalDetail => {
  const sent = approval.type === 'fileChange' ? [{ label: 'Files', items: approval.changes.map(changedFileSaid) }, { label: ALSO_WRITES, items: approval.grantRoot ? [approval.grantRoot] : [] }]
    : approval.type === 'permission' ? [{ label: 'Folders', items: reach?.filesystem ?? approval.filesystem ?? [] }]
      : []
  const lists = [
    ...(approval.extraGrants ?? []).map(({ label, value }) => ({ label, items: [value] })),
    ...sent,
    { label: OUTSIDE, items: reach?.outside ?? [] },
    { label: 'Network', items: reach?.network ?? (approval.type === 'permission' ? approval.network ?? [] : []) },
  ]
  return {
    // What a running command is asked to take is the input, and what is approved is that.
    ...(approval.type === 'command' ? { code: approval.kind === 'stdin' ? terminalInputShown(approval.input ?? '') : escapeControls(approval.command, { keepLayout: true, spaces: true }) } : {}),
    ...(approval.type === 'permission' && approval.asks === 'tool' ? { code: approval.facts?.map(fact => `${fact.label}: ${escapeControls(fact.value, { keepLayout: true, spaces: true })}`).join('\n') } : {}),
    ...(approval.type === 'command' ? { folder: approval.cwd } : {}),
    // A permission request for a command says where it runs when that is outside, as its card does.
    ...(approval.type === 'permission' && approval.cwd && reach?.runsOutside ? { folder: approval.cwd } : {}),
    ...(reach?.runsOutside ? { folderOutside: true as const } : {}),
    ...(approval.type === 'command' && approval.kind === 'stdin' ? { inputTo: { command: approval.command } } : {}),
    ...(approval.reason ? { reason: approval.reason } : {}),
    ...(lists.some((one) => one.items.length > 0) ? { lists: lists.filter((one) => one.items.length > 0) } : {}),
  }
}

const CANCEL: ApprovalChoice = { id: 'cancel', label: 'Cancel', primary: false, decision: { type: 'cancel' } }

/**
 * The choices an approval's second door offers. They are the agent's own, in
 * the docked card's order and with its words, and each answers through the
 * same decision the card sends, so the first to answer wins as it does today.
 * A question that needs a form is left to its conversation, and only the
 * cancel is offered here.
 */
export const approvalDoor = (approval: Approval, boardTool?: BoardToolWords | null, reach: RequestReach | null = null): ApprovalDoor => {
  if (approval.type === 'userInput') {
    const [only] = approval.questions
    const simple = approval.questions.length === 1 && only !== undefined && !only.multiSelect && only.options.length > 0
    return {
      detail: {},
      // A typed answer is typed in the conversation's card; the choices still answer here.
      elsewhere: !simple || only.text === true,
      choices: simple
        ? [...only.options.map((option): ApprovalChoice => ({
          id: `answer-${option.id}`, label: option.label, primary: false,
          decision: { type: 'answers', answers: { [only.id]: [option.id] } },
          ...(option.description ? { title: option.description } : {}),
        })), CANCEL]
        : [CANCEL],
    }
  }
  if (approval.type === 'elicitation') return { detail: {}, choices: [CANCEL], elsewhere: true }
  const explain = boardTool != null && boardToolNamedBy(approval) !== null
  const options = approval.options
  const placement = (option: (typeof options)[number]): 'safe' | 'proceed' =>
    explain ? boardToolPlacement(option) : option.intent === 'deny' || option.intent === 'cancel' ? 'safe' : 'proceed'
  const ordered = approvalChoiceOrder(options)
  const last = ordered.filter((option) => placement(option) === 'proceed').at(-1)
  const primary = last?.lasts ? undefined : last?.id
  return {
    detail: detailOf(approval, reach),
    // An approval that offers no choice here still has one in its conversation.
    elsewhere: ordered.length === 0,
    choices: ordered.map((option): ApprovalChoice => ({
      id: option.id,
      label: explain ? boardToolLabel(option, options, { session: boardTool.sessionOptionLabel, once: boardTool.onceOptionLabel }) : option.label,
      primary: option.id === primary,
      decision: option.intent === 'cancel' ? { type: 'cancel' } : { type: 'option', optionId: option.id },
      ...(option.description ? { title: option.description } : {}),
    })),
  }
}
import { escapeControls, terminalInputShown } from './escape-controls'
import { ALSO_WRITES, changedFileSaid, OUTSIDE, type RequestReach } from './request-reach'
