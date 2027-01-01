import type { AgentItem, Session, SessionKey, Turn, TurnRetry } from '@harnessdesk/protocol'

import { activeSegmentKey } from '../state/conversation'
import { closedTurnFilesKey, type AppSnapshot } from '../state/snapshot'
import { waitsForApproval } from './approval-wait'
import { readBrowserStretch, stretchLine } from './browser-stretch'
import { describeGroup, foldNotes, groupItems, type DisplayNode } from './group-items'
import { stoppedSteps } from './item-scope'
import { itemWords, pathLabels, planWords, sentMessage, type ItemScope } from './item-words'
import { surfaceFor, type NoticePolicy } from './notice-policy'
import { folderRefusal, turnsFromAnotherFolder } from './session-folders'
import { childrenOfSession, delegationCard, delegationRows, delegationWords } from './subagent-flow'
import { planOf, turnPlan, type Todo } from './todos'
import { knownTurnFiles, openRootsOf, turnFilesCard, turnFilesWords } from './turn-files'
import { turnEnd, turnEndWords } from './turn-end'
import { describeTurnWork, hasTurnFiles, liveActivity, retryLine, splitTurn, type TurnWorkLine } from './turn-view'

/**
 * What a turn says, read from the turn and not from the screen: a long chat
 * keeps most of its turns out of sight, and many are not drawn at all
 * (`use-conversation-history.ts`). A find counts them here, and a screen
 * reader hears them.
 *
 * It has no reading of its own. Its head, its steps and its end are said by
 * the functions its components draw from, so the count is the page's:
 * `components/turn-words.test.tsx` draws a turn of every kind and holds the
 * two together.
 */

/**
 * What a turn's words depend on besides the turn (`useTurnFacts`). It is one
 * object for as long as nothing in it changes what a turn says.
 */
export interface TurnFacts {
  readonly desk: AppSnapshot
  readonly session: Session
  readonly chat: SessionKey | null
  readonly leadSent: ReadonlySet<string>
  readonly canChooseModel: boolean
}

/** The work of a turn as it is laid out: its one line, the plan nothing else in it draws, and whether it stands open by itself. */
export interface TurnWorkShape {
  readonly line: TurnWorkLine
  readonly plan: readonly Todo[] | null
  /** Nothing is drawn for a plain answer: no head and no fold. */
  readonly drawn: boolean
  readonly standsOpen: boolean
}

export const turnWorkShape = (turn: Turn, work: readonly AgentItem[], now: number): TurnWorkShape => {
  const line = describeTurnWork(turn, work, now)
  /*
   * ACP's own `plan` update, preferred over a plan tool call's arguments —
   * `lib/todos.ts`'s `turnPlan` is the same function the Tasks panel reads,
   * so the two can never show a different plan for the same turn.
   *
   * Drawn here only when nothing else in this turn already draws it: an
   * agent whose `TodoWrite` (or equivalent) call is *also* mirrored as an
   * ACP plan update already gets that checklist from the described step
   * below, and a second copy from `turn.plan` would say the same list twice.
   *
   * `planOf(item.args) !== null` is the one reading of "this call wrote to
   * the plan" — the same one the sentence for a plan tool call uses — so the
   * two can never disagree about a call that cleared the plan (`{todos: []}`)
   * or wrote it under a key the other would have missed.
   */
  const own = turnPlan(turn)
  const shownByAToolCall = work.some((item) => item.type === 'toolCall' && planOf(item.args) !== null)
  const plan = own && own.length > 0 && !shownByAToolCall ? own : null
  return {
    line, plan,
    // A turn with nothing else to show still has something to show when it is
    // the plan itself — an ACP agent may send only that, with no tool call in
    // the same turn to fold or describe.
    drawn: work.length > 0 || turn.status === 'inProgress' || plan !== null,
    standsOpen: line.failed > 0 || line.stands || plan !== null,
  }
}

/** Between what a turn's head says. */
export const DOT = '· '
/** What stands for the head while a step waits for the person's answer. */
export const WORK_PAUSED = 'Work paused'

/**
 * What a running turn says of this second, under its head: the try the agent
 * is on after a request failed, or else the step it is at. While a request
 * waits nothing goes on: the step it is for says so, and the request itself.
 */
export const liveLine = (turn: Turn, work: readonly AgentItem[], { waiting, writing, retry, shownElsewhere }: {
  readonly waiting: boolean
  readonly writing: boolean
  readonly retry?: TurnRetry
  readonly shownElsewhere?: (item: AgentItem) => boolean
}): string | null => turn.status !== 'inProgress' || waiting ? null
  : retry ? retryLine(retry) : liveActivity(work, { writing, ...(shownElsewhere ? { shownElsewhere } : {}) })

/** What a turn's head says while its work is folded: open, the rows say it themselves. */
export const receiptParts = (line: TurnWorkLine): { readonly receipt: string | null; readonly declined: string | null; readonly failed: string | null } => ({
  receipt: line.receipt.length > 0 ? line.receipt : null,
  declined: line.declined > 0 ? `${line.declined} declined` : null,
  failed: line.failed > 0 ? `${line.failed} failed` : null,
})

/** Everything under a turn's head, every step of it unfolded. The labels are the turn's own (`StepNameScope`). */
export const workWords = (plan: readonly Todo[] | null, shown: readonly AgentItem[], scope: ItemScope, session: Session | null): string[] => [
  ...(plan ? planWords(plan) : []),
  ...groupItems(shown).flatMap(node => nodeWords(node, scope, session)),
]

const nodeWords = (node: DisplayNode, scope: ItemScope, session: Session | null): string[] => {
  switch (node.kind) {
    case 'item': return itemWords(node.item, scope)
    case 'group': return [describeGroup(node.items), ...node.items.flatMap(item => itemWords(item, scope))]
    case 'browser': {
      const line = stretchLine(readBrowserStretch(node.items), node.running)
      return [line.summary, ...(line.detail ? [` · ${line.detail}`] : []), ...node.items.flatMap(item => itemWords(item, scope))]
    }
    case 'agents': return delegationWords(
      delegationCard(node.items, delegationRows(node.items, session, session ? childrenOfSession(session) : []), Date.now()), scope.readOnly ?? false)
  }
}

/** Notes after an answer: those that follow each other in one fold are one line of its words and how many. */
export const shownNotes = (items: readonly AgentItem[], policy: NoticePolicy): readonly DisplayNode[] =>
  // A note the person turned off draws nothing, so it is counted on no line.
  foldNotes(items.filter((item) => item.type !== 'notice' || !item.fold || !item.kind || surfaceFor(policy, item.kind) !== null))
export const foldedLine = (items: readonly AgentItem[]): string => {
  const first = items[0]
  const count = items.reduce((sum, item) => sum + (item.type === 'notice' ? item.count ?? 1 : 1), 0)
  return `${first?.type === 'notice' ? first.fold : ''} ×${count}`
}

/** A turn's texts, in three parts: whether the fold's own or its head's are on screen depends on what is looked for. */
export interface TurnTexts {
  readonly outside: readonly string[]
  readonly work: readonly string[]
  readonly receipt: readonly string[]
  readonly standsOpen: boolean
}

/** What every files card of a chat asks alike, looked up once for all of its turns. */
const folders = new WeakMap<TurnFacts, { readonly openRoots: readonly string[]; readonly elsewhere: (turn: Turn) => boolean; readonly gone: boolean }>()
const foldersOf = (facts: TurnFacts) => {
  const known = folders.get(facts)
  if (known) return known
  const { desk, chat } = facts
  const made = {
    openRoots: openRootsOf(desk, chat), elsewhere: chat === null ? () => false : turnsFromAnotherFolder(desk, chat),
    gone: chat !== null && folderRefusal(desk, desk.sessions.get(chat)) !== null,
  }
  folders.set(facts, made)
  return made
}

export const turnTexts = (turn: Turn, facts: TurnFacts): TurnTexts => {
  const { desk, session, chat, leadSent, canChooseModel } = facts
  const root = session.cwd
  const view = splitTurn(turn)
  const scope: ItemScope = { desk, root, chat, leadSent, ...(turn.startedAt ? { sentAt: turn.startedAt } : {}) }
  const say = (items: readonly AgentItem[]) => items.flatMap(item => itemWords(item, scope))
  const { line, plan, drawn, standsOpen } = turnWorkShape(turn, view.work, Date.now())
  const receipt = receiptParts(line)
  // The turn that runs is always awake, so nothing counts it from here. It says what it shows all the same.
  const waiting = waitsForApproval(desk.approvals, chat, view.work, turn.id), last = turn.items.at(-1)
  const live = liveLine(turn, view.work, {
    waiting, writing: last?.type === 'assistantMessage' && last.completedAt === undefined,
    ...(chat === null ? {} : { retry: desk.retries.get(activeSegmentKey(desk.conversationLineages, chat) ?? chat) }),
  })
  const files = hasTurnFiles(view.changes, turn) && !(chat !== null && desk.closedTurnFiles.has(closedTurnFilesKey(chat, turn.id)))
    ? turnFilesCard(turn, view.changes, knownTurnFiles(turn), { root, openRoots: foldersOf(facts).openRoots, elsewhere: foldersOf(facts).elsewhere(turn), gone: foldersOf(facts).gone })
    : null
  return {
    outside: [
      ...say(view.prompt),
      ...(drawn ? [waiting ? WORK_PAUSED : line.head] : []),
      ...(live === null ? [] : [live]),
      ...say(view.answer),
      ...shownNotes(view.trailing, desk.noticePolicy).flatMap(node =>
        node.kind === 'item' ? say([node.item]) : node.kind === 'group' ? [foldedLine(node.items), ...say(node.items)] : []),
      ...turnFilesWords(files),
      ...(turn.status === 'inProgress' ? [] : turnEndWords(turnEnd(turn, { desk, session, canChooseModel }))),
      ...say(view.closing),
    ],
    work: drawn ? workWords(plan, view.work, { ...scope, labels: pathLabels(view.work, root), stopped: stoppedSteps(turn) }, session) : [],
    receipt: drawn ? [receipt.receipt, receipt.declined, receipt.failed].flatMap(text => text === null ? [] : [DOT + text]) : [],
    standsOpen,
  }
}

/**
 * What was asked and answered in a turn, as a screen reader hears it while the
 * turn rests. Chromium keeps such a turn in the accessibility tree only if it
 * was laid out while a screen reader ran, so the turn says it in its own name.
 */
const spoken = new WeakMap<Turn, string>()
export const spokenTurn = (turn: Turn, { desk, chat, leadSent }: TurnFacts): string => {
  const known = spoken.get(turn)
  if (known !== undefined) return known
  const parts = turn.items.flatMap(item => {
    if (item.type === 'assistantMessage') return itemWords(item, { desk })
    if (item.type !== 'userMessage') return []
    const sent = sentMessage(item, { desk, chat, leadSent })
    return sent.action ? [sent.action] : [...sent.attachments.map(file => file.name), ...sent.lead.map(block => block.text), sent.text]
  })
  const text = parts.map(part => part.trim()).filter(Boolean).join(' ')
  spoken.set(turn, text)
  return text
}

/** No query holds this letter, so no match reaches from one text into the next. */
const BETWEEN = '\u0000'
interface Read { readonly facts: TurnFacts; readonly files: object; readonly outside: string; readonly work: string; readonly receipt: string; readonly standsOpen: boolean }
/** Kept while a find is open: the second letter typed reads none of it again. */
let read = new WeakMap<Turn, Read>()
export const forgetTurnWords = (): void => { read = new WeakMap() }

/** What a count was made from: another desk, or files git has told of since, and it is made again. */
export const readsAsBefore = (turn: Turn, facts: TurnFacts, from: { readonly facts: TurnFacts; readonly files: object }): boolean =>
  from.facts === facts && from.files === knownTurnFiles(turn)

const wordsOf = (turn: Turn, facts: TurnFacts): Read => {
  const known = read.get(turn)
  if (known && readsAsBefore(turn, facts, known)) return known
  const { outside, work, receipt, standsOpen } = turnTexts(turn, facts)
  const join = (texts: readonly string[]) => texts.join(BETWEEN).toLowerCase()
  const made: Read = { facts, files: knownTurnFiles(turn), outside: join(outside), work: join(work), receipt: join(receipt), standsOpen }
  read.set(turn, made)
  return made
}

const occurrences = (text: string, needle: string): number => {
  let count = 0
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++
  return count
}

/** How often a turn on screen would show the words, with every fold that holds them open. */
export const countInTurn = (turn: Turn, query: string, facts: TurnFacts): number => {
  const needle = query.toLowerCase()
  if (needle === '') return 0
  const { outside, work, receipt, standsOpen } = wordsOf(turn, facts)
  const inside = occurrences(work, needle)
  return occurrences(outside, needle) + (inside > 0 || standsOpen ? inside : occurrences(receipt, needle))
}
