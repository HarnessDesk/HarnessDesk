import { answeredWithNothing, brandKeyField, isLaneKnown, burn, elapsedMinutes, formatElapsed, formatResetIn, remainingOf, leadStage, isWaitingOnYou, workWaitWords, isSilentUsage, periodSpendSaid, todaySpendSaid } from '@harnessdesk/protocol'
import { teamLeadStage } from './work-stage.js'
import {
  repeatedLabelNumbers,
  sessionLabel,
  type LeadUsageSummary, type LeadUsageWindow, type LeadDeskSummary, type LeadDeskItem, type LeadStage,
  type GoalView, type LedgerQuery, type LedgerReport, type PhoneDashboard, type PhoneProjectShare, type PhoneRange, type PhoneSeatUsage,
  type PhoneSessionRow, type PhoneSessionsList, type PhoneSessionState, type PhoneTeamRow, type PhoneTeamsList, type PhoneTeamStage,
  type PhoneTeamAsk, type PhoneTeamStatus, type PhoneWorkAllowance, type PhoneWorkItem, type PhoneWorkPeriod, type PhoneWorkUsage, type PhoneWorkWorker,
  type RuntimeId, type SessionId, type SessionSummary, type UsageLane, type UsageReport, type UsageStandingStatus, useFirstNote, usageLaneBlocks, usageLaneNote, usageStandingSaid, usageStandingOf, usageIsFresh, keptReading, pacingAdvice, type PhoneWorkPacing,
} from '@harnessdesk/protocol'
import { folderName, micros, money, phoneTeamTitle, scrub } from './phone-redact.js'
import { lastActivity, phoneCursorOf } from './session-index.js'

export { scrub }

/**
 * What a paired phone reads of the desk's work, written as projections: each row is built field by field from a
 * desk record, so a field a record grows later reaches the phone only when someone adds it here on purpose.
 * Nothing in this file produces a path, a transcript, a token, an account address or a file's contents; the
 * free text a person typed (a session's title, a Team's sentence) goes through `scrub` on its way out.
 */

export interface PhoneLiveSession {
  readonly runtime: RuntimeId
  readonly id: SessionId
  readonly unanswered?: boolean
  readonly failed?: boolean
  readonly failedAt?: number
  readonly queued?: boolean
  readonly queuePaused?: boolean
  readonly unconfirmedSend?: boolean
  readonly mergeStopped?: boolean
  readonly running: boolean
  /** An approval or a question is waiting on the person. */
  readonly waiting: boolean
  /** Everything it waits with is a question: there is nothing to approve. */
  readonly asking?: boolean
  /** Start of the oldest request still open in this conversation. */
  readonly requestAt?: number
  /** The latest turn was interrupted: stopped, not finished. */
  readonly stopped?: boolean
  /** The desk holds its transcript and no agent has it open, as when somebody only read it. */
  readonly unheld?: boolean
  readonly cost: number | null
  /** Live opening, while the runtime's preview has not reached the index yet. */
  readonly preview?: string | null
}

/** One open seat of a Team, as the phone draws a worker. */
export interface PhoneTeamMember {
  readonly readable?: boolean
  readonly intervals?: PhoneWorkWorker['intervals']
  readonly seat: string
  readonly session: { readonly runtime: RuntimeId; readonly id: SessionId }
  /** The card it holds right now, or the role it was seated for. */
  /** The seat's own name, numbered when the Team seated that name more than once; its title may be its card's. */
  readonly name?: string
  readonly title: string
  readonly role: string | null
  /** The model the seat runs on, where the desk knows it. */
  readonly model: string | null
  /** Whether it holds an open card. */
  readonly holding: boolean
  readonly activity?: PhoneWorkWorker['status'] | 'idle'
  /** Oldest open approval or question on this Seat. */
  readonly requestAt?: number
  readonly cost: number | null
  /**
   * The seat's own conversation state. The phone's live list holds only the person's own conversations, so a seat
   * asking for approval read as done until these were carried here; absent from an older host.
   */
  readonly waiting?: boolean
  readonly running?: boolean
  /** Its Team still has a card that is neither done nor abandoned. */
  readonly teamUnfinished?: boolean
}

export interface PhoneTeamInput {
  readonly flowConsent?: boolean
  readonly view: GoalView
  /** The Team's open seats. Left out by a caller that only needs the row. */
  readonly members?: readonly PhoneTeamMember[]
  /** The Team's latest Flow run, if it has had one. */
  readonly execution: { readonly state: 'running' | 'settled' | 'stopped' | 'stalled'; readonly role: string | null } | null
  /** Dollars of each seat's conversation, live figure first and the stored one otherwise; null where unpriced. */
  readonly costs: readonly (number | null)[]
}

/** Wait dates are host-side only. Activity dates in the public summary are the last changes. */
export type PhoneDeskSummary = LeadDeskSummary & { readonly inboxDates?: ReadonlyMap<string, number> }

export interface PhoneWorkspacePorts {
  readonly intervals?: (runtime: RuntimeId, id: SessionId, running: boolean) => PhoneWorkWorker['intervals']
  readonly accountState?: (runtime: RuntimeId) => { signedIn?: boolean; plan?: string }
  readonly openedFolder?: (cwd: string) => boolean
  readonly now: () => number
  readonly sessions: {
    /**
     * The open list and its counts leave out a chat whose folder is gone, unless it is pinned or `keep` names it
     * (`runtime:session`). The archive leaves nothing out, and neither do the figures of what was finished or spent.
     */
    page(options: { archived: boolean; cursor?: string; pageSize: number; keep: readonly string[] }): { rows: { summary: SessionSummary; cost: number | null }[]; nextCursor: string | null }
    isOwn(runtime: RuntimeId, id: SessionId): boolean
    /** `byRuntime` lets a count leave out agents the desk cannot show, as the list does. */
    counts(keep: readonly string[]): { active: number; archived: number; byRuntime?: readonly { runtime: RuntimeId; active: number; archived: number }[] }
    touchedSince(since: number): number
    isTouchedSince(runtime: RuntimeId, id: SessionId, since: number): boolean
    coldStoppedSince(since: number, live: readonly PhoneLiveSession[]): number
    costliestSince(since: number, limit: number): { summary: SessionSummary; cost: number }[]
  }
  /** The person's own open conversations that are live in this host right now. */
  readonly live: () => readonly PhoneLiveSession[]
  /** Whether a conversation the host does not hold ended on a stop, from the host's kept transcript: Stopped survives a restart. */
  readonly lastIssue?: (runtime: RuntimeId, id: SessionId) => 'failed' | 'no-reply' | 'stopped' | undefined
  readonly stopped?: (runtime: RuntimeId, id: SessionId) => boolean
  /** The agent's presentation name, from the runtime's own `presentation`; null for an agent this host does not know. */
  readonly seatName: (runtime: RuntimeId) => string | null
  /** The agent itself, whichever of its accounts this is; sent beside the name so a browser can be told that and no more. */
  readonly agentName?: (runtime: RuntimeId) => string
  /** The same, numbered from the second of an agent's accounts on, where two of them stand in one list. */
  readonly agentChoice?: (runtime: RuntimeId) => string
  /**
   * The number the desk gives an account among its agent's, the same wherever it is said and whatever is signed in or
   * listed; null where `shown`, the name it is given here, is one no other account on the desk has here.
   */
  readonly accountNumber: (runtime: RuntimeId, shown: (runtime: RuntimeId) => string) => number | null
  /** The agent's mark, a lobe-icons key from `brandForRuntime`; null or absent when it has none. Checked here before it is sent. */
  readonly seatBrand?: (runtime: RuntimeId) => string | null
  /** Whether this agent moves deleted conversations to the Trash. */
  readonly isLinked?: (runtime: RuntimeId, id: SessionId) => boolean
  readonly canDelete?: (runtime: RuntimeId) => boolean
  /** Whether this runtime's `createdAt` is a measured start (`capabilities.startTimes`); absent means it is not. */
  readonly knowsStart?: (runtime: RuntimeId) => boolean
  readonly flowConsentTeams?: () => ReadonlySet<string>
  readonly teams: () => Promise<readonly PhoneTeamInput[]>
  /** Why a Team needs its person, in one sentence (who is asking, or why its run stopped); null when nothing says. */
  readonly teamWaiting?: (goal: string, nameOf?: (runtime: string, sessionId: string) => string | undefined) => string | null
  readonly teamMemberAsk?: (runtime: RuntimeId, id: SessionId) => Omit<PhoneTeamAsk, 'member' | 'session'> | undefined
  readonly reports: () => Promise<readonly UsageReport[]>
  readonly ledger: (query: LedgerQuery) => Promise<LedgerReport>
  /** The Lead's name and the chats it directs (`runtime:session`); null while no Lead runs here. */
  readonly leadChats?: () => LeadChats | null
}

/** The chats the Lead holds in its project. A chat the person took over is theirs again. */
interface LeadChats {
  readonly name: string; readonly ids: ReadonlySet<string>; readonly retrying?: ReadonlySet<string>
  /** The Teams the current Lead goal started, by Team id. */
  readonly teams?: ReadonlyMap<string, { readonly step: string | null; readonly accepted: boolean }>
  /** The Teams whose waiting seat the Lead puts to the person as its own card, by Team id. */
  readonly relayed?: ReadonlySet<string>
  /**
   * Whether this Team's wrap needs a choice only the desk asks: a posting of its findings the pull request could not
   * confirm. The phone wraps with no such choice, so it does not offer Wrap there.
   */
  readonly wrapsOnDesk?: (team: string) => boolean
}

/** A generated accusation about a request is not a useful subject line.
 * Keep a person's own title, and keep those terms when the prompt actually uses them. */
export const phoneSubject = (row: SessionSummary, named: boolean): SessionSummary => {
  if (named || !row.fromPhone || !row.title || !row.preview) return row
  const label = /\b(?:jailbreak|prompt injection|policy violation)\b/i
  const opening = sessionLabel({ preview: row.preview }, '')
  if (!opening || !label.test(row.title) || label.test(opening)) return row
  return { ...row, title: scrub(opening, 64) }
}

const workTeamStage = (input: PhoneTeamInput, lead: LeadChats | null) => {
  const state = input.view.stage === undefined
    ? teamLeadStage(input.view, input.execution) : { stage: input.view.stage, reason: input.view.stageReason ?? 'idle' }
  if (input.flowConsent && (!isWaitingOnYou(state.stage) || state.stage === 'you-review'))
    return { stage: 'you-answer' as const, reason: 'flow-consent', inactive: false }
  const emptyPlan = state.reason === 'running' && !input.view.members.length && !input.view.board.intents.length
  const parked = input.members?.length ? input.members.every(member => member.activity === 'idle') : emptyPlan
  const inactive = !input.execution && parked
    && input.view.board.intents.every(card => card.state === 'claimed') && !input.view.waitingOn.length
    && (state.reason === 'running' || state.reason === 'needs-you') && !lead?.teams?.has(input.view.goal.id)
  return inactive ? { stage: 'idle' as const, reason: 'idle', inactive } : { ...state, inactive }
}

const waitsForPerson = (card: GoalView['board']['intents'][number]) =>
  card.state === 'blocked' && card.blockedBy === 'hand' && card.blockedByAgent?.forPerson

/**
 * A card its seat released as waiting for a person, in the card's own words: what a Team with nothing else to say is
 * waiting on. Its reason is the agent's text, so the caller scrubs it. Null when no card waits so.
 */
const cardAsk = (view: GoalView): string | null => {
  const card = view.board.intents.find(waitsForPerson)
  if (!card) return null
  const reason = card.blockedReason?.trim()
  return reason ? `Card #${card.id} is waiting for you: ${reason}` : `Card #${card.id} is waiting for you, and its seat gave no reason.`
}

/**
 * When a Team's work last changed: its own edits, or any card's. A card that starts waiting on the person moves only
 * the card, so ordered by the Team's own time alone a Team that just began to wait sorted under older waits, and past
 * the attention list's cut it was counted but never listed, so neither the bell nor a push named it (12-12).
 */
const teamChangedAt = (view: GoalView): number => Math.max(view.goal.updatedAt,
  ...view.board.intents.map(card => card.updatedAt).filter((at): at is number => typeof at === 'number' && Number.isFinite(at)))

const WEEK_MINUTES = 7 * 24 * 60
const SCAN_LIMIT = 2000
const WORK_ITEMS = 80
const USAGE_TTL = 60_000
/** What the phone is told for a count the desk does not keep: its decoder has no way to read "unknown". */

const clamp = (value: number | undefined, fallback: number, max: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(1, Math.floor(value)))



const keyOf = (runtime: string, id: string): string => `${runtime}\u0000${id}`

const localMidnight = (at: number): number => { const date = new Date(at); date.setHours(0, 0, 0, 0); return date.getTime() }
const daysAgo = (midnight: number, days: number): number => { const date = new Date(midnight); date.setDate(date.getDate() - days); return date.getTime() }
const sameDay = (a: number, b: number): boolean => localMidnight(a) === localMidnight(b)

export class PhoneWorkspace {
  readonly #ports: PhoneWorkspacePorts

  #undatedWaits = new Map<string, number>()

  constructor(ports: PhoneWorkspacePorts) { this.#ports = ports }

  async #teams(): Promise<readonly PhoneTeamInput[]> {
    const teams = await this.#ports.teams()
    const waiting = this.#ports.flowConsentTeams?.()
    return waiting?.size ? teams.map(team => waiting.has(team.view.goal.id) ? { ...team, flowConsent: true } : team) : teams
  }

  #projectOf(summary: SessionSummary): string | null {
    if (summary.repo) return folderName(summary.repo.root)
    return this.#ports.openedFolder?.(summary.cwd) ? folderName(summary.cwd) : null
  }

  // ------------------------------------------------------------------ sessions

  /** The `brand` field of a row about this agent: a key shaped as the wire allows, or nothing. */
  #brand(runtime: RuntimeId): { brand?: string } { return brandKeyField(this.#ports.seatBrand?.(runtime)) }

  #stateOf(summary: SessionSummary, live: ReadonlyMap<string, PhoneLiveSession>): PhoneSessionState {
    if (summary.archived) return 'archived'
    const one = live.get(keyOf(summary.runtime, summary.id))
    return one?.waiting ? 'needs-you' : one?.running || this.#ports.leadChats?.()?.retrying?.has(`${summary.runtime}:${summary.id}`) ? 'running' : 'done'
  }

  /** The name a chat's row carries, before a number tells it from its namesakes. */
  #labelOf(summary: SessionSummary, one: PhoneLiveSession | undefined): string {
    return scrub(sessionLabel(one?.preview == null ? summary : { ...summary, preview: one.preview }, ''))
  }

  /** The numbers of chats named alike in one project, by id: the sidebar's, for the same chats. */
  #numbers(chats: readonly SessionSummary[], live: ReadonlyMap<string, PhoneLiveSession>): ReadonlyMap<string, number> {
    return repeatedLabelNumbers(chats.map(summary => {
      const label = this.#labelOf(summary, live.get(keyOf(summary.runtime, summary.id)))
      return { key: `${summary.runtime}:${summary.id}`, label: label && `${summary.repo?.root ?? summary.cwd}\n${label}`, createdAt: summary.createdAt }
    }))
  }

  #sessionRow(entry: { summary: SessionSummary; cost: number | null }, live: ReadonlyMap<string, PhoneLiveSession>,
    lead: LeadChats | null): PhoneSessionRow | null {
    const { summary } = entry
    const seat = this.#ports.seatName(summary.runtime)
    if (seat === null) return null
    const one = live.get(keyOf(summary.runtime, summary.id))
    const id = `${summary.runtime}:${summary.id}`
    const linked = this.#ports.isLinked?.(summary.runtime, summary.id)
    // A runtime's own time can be when the conversation was opened; the end of the last turn the desk saw is kept with
    // the row, so the time is the same after a restart as before it.
    const activity = lastActivity(summary)
    return {
      id,
      ...(summary.fromPhone ? { fromPhone: true as const } : {}),
      canDelete: !linked && this.#ports.canDelete?.(summary.runtime) === true,
      ...(linked && { canArchive: false as const }),
      title: this.#labelOf(summary, one) || 'Untitled',
      project: this.#projectOf(summary),
      state: this.#stateOf(summary, live),
      // The desk lists the person's own conversations; a Team's seats are listed under their Team. A chat the
      // Lead directs is its work, even though it runs as an ordinary conversation.
      startedBy: lead?.ids.has(id) ? 'lead' : 'you',
      seat,
      ...this.#brand(summary.runtime),
      cost: money(one?.cost ?? entry.cost),
      lastActivityAt: activity,
      // A start the agent never recorded, or one later than the last activity, is left out rather than guessed.
      ...(this.#ports.knowsStart?.(summary.runtime) === true && Number.isFinite(summary.createdAt) && summary.createdAt > 0 &&
        summary.createdAt <= activity ? { startedAt: summary.createdAt } : {}),
      unread: (summary.lastCompletedAt ?? 0) > (summary.lastOpenedAt ?? 0),
      pinned: summary.pinned === true,
      archived: summary.archived === true,
    }
  }

  #sessionStage(one: PhoneLiveSession | undefined, archived = false) {
    return leadStage({ kind: 'session', archived, waiting: one?.waiting ?? false, failed: one?.failed ?? false, queuePaused: one?.queuePaused ?? false, unconfirmedSend: one?.unconfirmedSend === true, mergeStopped: one?.mergeStopped === true, running: one?.running ?? false, queued: one?.queued ?? false, stopped: one?.stopped ?? false })
  }

  /**
   * The chats listed although their folder is gone, beside the pinned ones the index knows itself: those an agent has
   * open, those at work or waiting for the person, and those the Lead is trying again. Every list and count takes the
   * same, so none names a chat another leaves out.
   */
  #keep(live: readonly PhoneLiveSession[]): readonly string[] {
    const current = live.filter(one => {
      if (!one.unheld) return true
      const { stage } = this.#sessionStage(one)
      return stage === 'working' || stage === 'queued' || isWaitingOnYou(stage)
    })
    return [...current.map(one => `${one.runtime}:${one.id}`), ...this.#ports.leadChats?.()?.retrying ?? []]
  }

  /**
   * The person's own sessions by state. Live ones are filtered to their own, as `deskSummary` filters them: a Team's
   * seat waiting on the person is the Team's, and counted here it moved one of their sessions from done to needs-you,
   * so the phone and the Lead said different numbers for the same desk (#2150).
   */
  #counts(all: readonly PhoneLiveSession[], keep: readonly string[]): PhoneSessionsList['counts'] {
    const live = all.filter(one => this.#ports.sessions.isOwn(one.runtime, one.id))
    const { active, archived } = this.#ownCounts(keep)
    const running = live.filter(one => this.#sessionStage(one).stage === 'working').length
    const queued = live.filter(one => this.#sessionStage(one).stage === 'queued').length
    const needsYou = live.filter(one => isWaitingOnYou(this.#sessionStage(one).stage)).length
    return { running, needsYou, done: Math.max(0, active - running - queued - needsYou), archived }
  }

  sessionsList(params: { state?: PhoneSessionState; limit?: number; cursor?: string }): PhoneSessionsList {
    const limit = clamp(params.limit, 30, 100)
    const liveSessions = this.#ports.live()
    const live = new Map(liveSessions.map(one => [keyOf(one.runtime, one.id), one]))
    const lead = this.#ports.leadChats?.() ?? null
    const keep = this.#keep(liveSessions)
    const archived = params.state === 'archived'
    const rows: PhoneSessionRow[] = [], seen: SessionSummary[] = []
    let cursor = params.cursor
    let next: string | null = null
    let scanned = 0
    while (rows.length < limit && next === null) {
      const page = this.#ports.sessions.page({ archived, cursor, pageSize: params.state === undefined || archived ? limit : 200, keep })
      let last: SessionSummary | null = null
      for (const [index, entry] of page.rows.entries()) {
        scanned++
        last = entry.summary
        if (this.#ports.seatName(entry.summary.runtime) !== null) seen.push(entry.summary)
        const row = this.#sessionRow(entry, live, lead)
        if (row && (params.state === undefined || row.state === params.state)) rows.push(row)
        if (rows.length === limit) {
          const more = index < page.rows.length - 1 || page.nextCursor !== null
          next = more ? phoneCursorOf(entry.summary, archived) : null
          break
        }
      }
      if (rows.length === limit) break
      if (page.nextCursor === null) { next = null; break }
      if (scanned >= SCAN_LIMIT && last) { next = phoneCursorOf(last, archived); break }
      cursor = page.nextCursor
    }
    // A page is part of the list: a chat keeps its number whichever page, filter or length it is read by.
    const whole = archived || params.cursor === undefined && next === null ? seen : this.#summarySessions(keep).rows
    const numbers = this.#numbers(whole, live)
    return { rows: rows.map(row => numbers.has(row.id) ? { ...row, title: `${row.title} (${numbers.get(row.id)})` } : row), counts: this.#counts(liveSessions, keep), next }
  }

  /** The person's own conversations by one definition everywhere: those the list can show, so an agent the desk no
   * longer knows is in no count, as it is in no list. */
  #ownCounts(keep: readonly string[]): { active: number; archived: number } {
    const counts = this.#ports.sessions.counts(keep)
    if (!counts.byRuntime) return counts
    const shown = counts.byRuntime.filter(one => this.#ports.seatName(one.runtime) !== null)
    return { active: shown.reduce((sum, one) => sum + one.active, 0), archived: shown.reduce((sum, one) => sum + one.archived, 0) }
  }

  /** Same 200-row pages and 2,000-session ceiling as filtered Sessions reads; also bound empty pages. */
  #summarySessions(keep: readonly string[]): { rows: SessionSummary[]; partial: boolean } {
    const rows: SessionSummary[] = []
    let cursor: string | undefined
    for (let pages = 0; pages < SCAN_LIMIT / 200; pages++) {
      const page = this.#ports.sessions.page({ archived: false, cursor, pageSize: 200, keep })
      rows.push(...page.rows.slice(0, 200).map(entry => entry.summary).filter(summary => this.#ports.seatName(summary.runtime) !== null))
      if (page.nextCursor === null) return { rows, partial: false }
      cursor = page.nextCursor
    }
    return { rows, partial: true }
  }

  /** The same own-session index and host stages as Sessions, with no preview/message fallback. */
  async deskSummary(params: { limit?: number }): Promise<PhoneDeskSummary> {
    const limit = clamp(params.limit, 8, 20)
    const inputs = await this.#teams()
    const lead = this.#ports.leadChats?.() ?? null
    const liveSessions = this.#ports.live().filter(one => this.#ports.sessions.isOwn(one.runtime, one.id))
    const live = new Map(liveSessions.map(one => [keyOf(one.runtime, one.id), one]))
    const items: LeadDeskItem[] = []
    const now = this.#ports.now(), undated = new Map<string, number>(), inboxDates = new Map<string, number>()
    const waitingAt = (kind: LeadDeskItem['kind'], id: string, wait: string, updatedAt: number, recorded?: number) => {
      const key = `${kind}:${id}`
      const waiting = JSON.stringify([key, wait])
      const seen = this.#undatedWaits.get(waiting)
      const at = recorded === undefined
        ? Math.min(seen ?? now, updatedAt > 0 ? updatedAt : now)
        : Math.min(seen ?? recorded, recorded)
      if (recorded === undefined || seen !== undefined) undated.set(waiting, at)
      inboxDates.set(key, Math.min(inboxDates.get(key) ?? at, at))
    }
    const stateOf = (stage: LeadStage): LeadDeskItem['state'] => isWaitingOnYou(stage) ? 'needs-you'
      : stage === 'working' ? 'running' : 'idle'
    const keep = this.#keep(liveSessions)
    const scan = this.#summarySessions(keep), numbers = this.#numbers(scan.rows, live)
    for (const summary of scan.rows) {
      const one = live.get(keyOf(summary.runtime, summary.id))
      const { stage, reason } = this.#sessionStage(one), updatedAt = lastActivity(summary)
      // Named as the Sessions list names it: an untitled chat by what it was asked, else by its agent.
      const label = this.#labelOf(summary, one), id = `${summary.runtime}:${summary.id}`, number = numbers.get(id)
      const title = label ? `${label}${number ? ` (${number})` : ''}` : `${this.#ports.seatName(summary.runtime) ?? 'Agent'} conversation`
      if (isWaitingOnYou(stage)) waitingAt('chat', id, reason, updatedAt,
        reason === 'worker-approval' ? one?.requestAt : reason === 'failed' ? one?.failedAt : undefined)
      items.push({
        id, title,
        project: this.#projectOf(summary), kind: 'chat', updatedAt,
        state: stateOf(stage), ...(isWaitingOnYou(stage) ? { reason } : {}),
        ...(reason === 'worker-approval' && one?.asking ? { detail: workWaitWords('needs-you') } : {}),
      })
    }
    for (const input of inputs) {
      const { stage, reason } = workTeamStage(input, lead)
      // A Team ready to wrap has finished: the Teams board files it under Ready to wrap, not Needs attention,
      // and the inbox lists what waits on the person by that same account.
      const state = stage === 'you-review' ? 'idle' : stateOf(stage)
      // Why it waits, as the phone's Team row says it: a seat asking first, else a card waiting on the person.
      const detail = reason === 'flow-consent' ? 'Review a Flow step. Continue on desktop.' : state === 'needs-you' ? scrub(this.#ports.teamWaiting?.(input.view.goal.id) ?? cardAsk(input.view) ?? '', 160) : ''
      const id = input.view.goal.id, updatedAt = teamChangedAt(input.view)
      if (state === 'needs-you') {
        const seats = input.members?.filter(member => member.waiting) ?? []
        const cards = input.view.board.intents.filter(waitsForPerson)
        for (const seat of seats) waitingAt('team', id, `seat:${seat.seat}`, updatedAt, seat.requestAt)
        for (const card of cards) waitingAt('team', id, `card:${card.id}`, updatedAt)
        if (!seats.length && !cards.length || reason === 'stopped' || reason === 'flow-consent') {
          waitingAt('team', id, reason, updatedAt)
        }
      }
      items.push({ id, title: phoneTeamTitle(input.view.goal.sentence),
        project: folderName(input.view.goal.root), kind: 'team', updatedAt,
        state, ...(state === 'needs-you' ? { reason } : {}), ...(detail ? { detail } : {}) })
    }
    this.#undatedWaits = undated
    const empty = () => ({ chats: { running: 0, needsYou: 0, idle: 0 }, teams: { running: 0, needsYou: 0, idle: 0 } })
    const totals = empty(), projects = new Map<string | null, ReturnType<typeof empty>>()
    // Mutate only local counters: returned fields are readonly to consumers.
    for (const item of items) {
      const project = projects.get(item.project) ?? empty()
      projects.set(item.project, project)
      const kind = item.kind === 'chat' ? 'chats' : 'teams', state = item.state === 'needs-you' ? 'needsYou' : item.state
      for (const counts of [totals[kind], project[kind]]) counts[state]++
    }
    // The index already has an exact aggregate. Live membership is checked without walking old session rows.
    const active = this.#ownCounts(keep).active
    totals.chats.running = liveSessions.filter(one => this.#sessionStage(one).stage === 'working').length
    totals.chats.needsYou = liveSessions.filter(one => isWaitingOnYou(this.#sessionStage(one).stage)).length
    totals.chats.idle = Math.max(0, active - totals.chats.running - totals.chats.needsYou)
    items.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    const running = items.filter(item => item.state === 'running').slice(0, 20)
    const attention = items.filter(item => item.state === 'needs-you')
    const needsYou = attention.slice(0, 20)
    const flowConsentMore = attention.slice(20).filter(item => item.reason === 'flow-consent').length
    const projectRows = [...projects].map(([project, counts]) => ({ project, ...counts }))
      .sort((a, b) => (a.project ?? '').localeCompare(b.project ?? ''))
    const recent = items.slice(0, limit)
    return { totals, countsPartial: scan.partial, sessionsScanned: scan.rows.length,
      projects: projectRows.slice(0, 20), projectsMore: Math.max(0, projectRows.length - 20), recent,
      running, runningMore: Math.max(0, totals.chats.running + totals.teams.running - running.length),
      needsYou, ...(flowConsentMore ? { flowConsentMore } : {}), needsYouMore: Math.max(0, totals.chats.needsYou + totals.teams.needsYou - needsYou.length),
      olderCount: Math.max(0, active + inputs.length - recent.length), inboxDates }
  }

  /** Cached Dashboard reports only. Runtime activity uses the same own-session index and stages as deskSummary. */
  async usageSummary(reports: readonly UsageReport[]): Promise<LeadUsageSummary> {
    const now = this.#ports.now()
    const live = new Map(this.#ports.live().map(one => [keyOf(one.runtime, one.id), one]))
    // Free text may repeat an account identity; redact known identities before the path/address/key scrub.
    const identities = reports.flatMap(report => report.account ? [report.account] : [])
    const safe = (text: string): string => scrub(identities.reduce((value, identity) => {
      if (identity.length >= 3) return value.split(identity).join('…')
      // Short account names still identify a person, but must not erase letters inside ordinary words.
      const literal = identity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return value.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, 'gu'), '…')
    }, text), 400)
    const names = new Map<RuntimeId, string>()
    const running = new Map<string, number>()
    const shown = (runtime: RuntimeId) => names.get(runtime) ?? safe(this.#ports.seatName(runtime) ?? 'Agent')
    const nameOf = (runtime: RuntimeId) => {
      const name = shown(runtime)
      names.set(runtime, name)
      if (!running.has(name)) running.set(name, 0)
      return name
    }
    const scan = this.#summarySessions(this.#keep([...live.values()]))
    for (const summary of scan.rows) {
      const name = nameOf(summary.runtime)
      if (this.#sessionStage(live.get(keyOf(summary.runtime, summary.id))).stage === 'working')
        running.set(name, running.get(name)! + 1)
    }
    const accounts = reports.map(report => {
      const runtime = nameOf(report.runtime), nth = this.#ports.accountNumber(report.runtime, shown)
      const plan = report.planLabel ?? report.plan
      const windowsOf = (lanes: readonly UsageLane[], failed: boolean, hit: string | null): LeadUsageWindow[] => lanes.map(lane => {
        const view = failed ? null : burn(lane, now)
        const projection: LeadUsageWindow['projection'] = view?.forecast && lane.placeholder !== true ? {
          kind: view.runsOut ? 'runs-out' : 'lasts-to-reset',
          at: view.runsOut ? now + (view.etaMs ?? 0) : view.resetsAt,
          basis: 'average consumption since window start', since: view.startsAt, asOf: now,
        } : null
        const minutes = lane.windowMinutes
        return {
          label: safe(lane.scope ? `${lane.label} · ${lane.scope}` : lane.label),
          kind: minutes === 300 ? '5h' : minutes === 10080 ? 'weekly'
            : minutes !== null && minutes >= 28 * 24 * 60 && minutes <= 31 * 24 * 60 ? 'monthly'
            : minutes === null ? 'allowance' : 'window',
          windowMinutes: minutes, remainingPercent: lane.placeholder === true ? null : remainingOf(lane),
          remaining: lane.usageKnown !== false && lane.placeholder !== true && lane.used != null && lane.limit != null ? Math.max(0, lane.limit - lane.used) : null,
          // The Dashboard's countdown, so the Lead quotes it rather than rounding a timestamp itself (#2174).
          unit: lane.unit ? safe(lane.unit) : null, resetsAt: lane.resetsAt,
          resetsIn: lane.resetsAt === null ? null : formatResetIn(lane.resetsAt - now),
          ...(lane.resetsAt !== null && lane.resetsAt <= now ? { resetPassed: true as const } : {}),
          reached: lane.placeholder !== true && (hit === lane.id || hit === lane.label || remainingOf(lane) === 0), projection,
        }
      })
      const windows = windowsOf(report.lanes, report.error !== null || !knownReadTime(report.fetchedAt, now), report.reached)
      // Another sign-in's figures, as the Dashboard draws them for this agent: said as that sign-in's, never as its own.
      const other = report.unverified
      const borrowed = other && other.lanes.length > 0 ? {
        whose: safe(other.whose), windows: windowsOf(other.lanes, Boolean(other.error) || !knownReadTime(other.fetchedAt, now), other.reached),
        readAgeMinutes: readAgeMinutes(other.fetchedAt, now), readAge: readAge(other.fetchedAt, now),
        stale: Boolean(other.error) || !usageIsFresh(other, now),
      } : null
      if (report.credits) windows.push({ label: 'Balance', kind: 'balance', unlimited: report.credits.unlimited === true, windowMinutes: null,
        remainingPercent: null, remaining: report.credits.remaining, unit: safe(report.credits.unit), resetsAt: null, resetsIn: null,
        reached: report.reached === 'credits' || report.credits.unlimited !== true && report.credits.remaining !== null && report.credits.remaining <= 0, projection: null })
      const silent = isSilentUsage(report)
      // The Plans table's "plan usage unavailable · Not reporting": an answer with nothing to show is said the same way.
      const nothing = silent || answeredWithNothing(report, now)
      return {
        runtime, label: `${runtime}${plan ? ` · ${safe(plan)}` : ''}${nth === null ? '' : ` · account ${nth}`}`,
        plan: plan === null ? null : safe(plan), runningSessions: running.get(runtime) ?? 0, windows,
        reached: report.reached !== null, fetchedAt: report.fetchedAt,
        stale: !silent && !usageIsFresh(report, now),
        ...(nothing ? { notReporting: true as const } : {}),
        ...(borrowed ? { unverified: borrowed } : {}),
        ...(useFirstNote(report, now) ? { useFirst: true as const } : {}),
        error: report.error ? report.error.needsSignIn === true ? 'sign-in needed' as const : 'reading failed' as const : null,
        spend: report.spend ? { currency: safe(report.spend.currency), today: report.spend.todayCost,
          last30Days: report.spend.windowDays === 30 ? report.spend.windowCost : null, provenance: report.spend.provenance } : null,
        readAgeMinutes: readAgeMinutes(report.fetchedAt, now), readAge: readAge(report.fetchedAt, now),
        ...(keptReading(report) ? { refreshFailed: true as const } : {}),
      }
    })
    // The same advice the Dashboard and the phone give, said with the label the Lead was given for that account. With
    // one account there is no "first", as on the desktop (`pacingNote`).
    const read = reports.filter(report => !isSilentUsage(report))
    const advice = read.length < 2 ? null : pacingAdvice(reports.map((report, at) => ({ id: String(at), report })), now)
    const advised = advice ? accounts[Number(advice.id)]! : null
    const pacing = advice && advised ? {
      account: advised.label, reason: advice.reason, window: safe(advice.laneLabel), remainingPercent: advice.remainingPercent,
      resetsAt: advice.resetsAt, resetsAtLocal: deskClock(advice.resetsAt), readAgeMinutes: ageMinutes(advice.readAt, now),
      said: pacingSaid(advised.label, advice.reason, safe(advice.laneLabel), advice.remainingPercent, deskClock(advice.resetsAt)),
    } : null
    return { countsPartial: scan.partial, sessionsScanned: scan.rows.length, asOf: now, runtimes: [...running].map(([name, runningSessions]) => ({ name, runningSessions })), accounts, pacing }
  }

  // --------------------------------------------------------------------- teams

  async teamsList(params: { limit?: number }): Promise<PhoneTeamsList> {
    const limit = clamp(params.limit, 30, 100)
    const inputs = await this.#teams()
    const rows = inputs.map(input => this.#teamRow(input)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
    return { rows }
  }

  #teamRow({ view, execution, costs, flowConsent }: PhoneTeamInput): PhoneTeamRow {
    const cards = view.board.intents
    const priced = costs.filter((cost): cost is number => cost !== null)
    return {
      id: view.goal.id,
      title: phoneTeamTitle(view.goal.sentence),
      project: folderName(view.goal.root),
      stage: stageOf(view, execution),
      progress: { done: cards.filter(card => card.state === 'done').length, total: cards.filter(card => card.state !== 'abandoned').length },
      workers: { count: view.members.length, initials: view.members.slice(0, 3).map(member => initialsOf(member.agent?.name ?? member.role ?? member.seatLabel)) },
      cost: priced.length === 0 ? null : money(priced.reduce((sum, cost) => sum + cost, 0)),
      status: flowConsent ? 'needs-you' : statusOf(view, execution),
      updatedAt: view.goal.updatedAt,
    }
  }

  // ----------------------------------------------------------------- dashboard

  async dashboardRead(params: { range?: PhoneRange }): Promise<PhoneDashboard> {
    const range = params.range ?? 'today'
    const days = range === 'today' ? 1 : range === '7d' ? 7 : 30
    const now = this.#ports.now()
    const midnight = localMidnight(now)
    const rangeStart = daysAgo(midnight, days - 1)
    const [reports, week, inRange, doubled, monthly, teams] = await Promise.all([
      this.#ports.reports(),
      this.#ports.ledger({ days: 7, groupBy: 'runtime' }),
      this.#ports.ledger({ days, groupBy: 'project' }),
      this.#ports.ledger({ days: days * 2, groupBy: 'runtime' }),
      this.#ports.ledger({ days: new Date(now).getDate(), groupBy: 'runtime' }),
      this.#teams(),
    ])

    const daily = Array.from({ length: 7 }, (_, index) => {
      const day = daysAgo(midnight, 6 - index)
      const spent = week.scannedAt === null ? null : week.daily.filter(row => sameDay(row.day, day)).reduce((sum, row) => sum + row.cost, 0)
      return { day, spent: money(spent) }
    })

    const live = this.#ports.live()
    const lead = this.#ports.leadChats?.() ?? null
    const counts = {
      running: live.filter(one => this.#sessionStage(one).stage === 'working').length + teams.filter(input => workTeamStage(input, lead).stage === 'working').length,
      needsYou: live.filter(one => isWaitingOnYou(this.#sessionStage(one).stage)).length + teams.filter(input => isWaitingOnYou(workTeamStage(input, lead).stage)).length,
      doneToday: this.#finishedSince(midnight, live, teams),
    }

    const spent = money(inRange.totalCost)
    const previous = inRange.totalCost !== null && doubled.totalCost !== null ? money(Math.max(0, doubled.totalCost - inRange.totalCost)) : null
    const costly = this.#ports.sessions.costliestSince(rangeStart, 3).flatMap(({ summary, cost }) => {
      const seat = this.#ports.seatName(summary.runtime)
      return seat === null ? [] : [{ id: `${summary.runtime}:${summary.id}`, title: scrub(sessionLabel(summary, '')) || 'Untitled', project: this.#projectOf(summary), cost: money(cost)! }]
    })

    return {
      today: { spent: daily[6]!.spent },
      allowance: allowanceOf(reports, monthly, now),
      counts,
      daily,
      seats: seatsOf(reports, this.#ports),
      period: {
        range,
        finished: this.#finishedSince(rangeStart, live, teams),
        waitedOnYou: null,
        ruleBreaks: null,
        spent,
        spentPrevious: previous,
        spentVsPrevious: spent !== null && previous !== null && previous > 0 ? Math.round((spent - previous) / previous * 100) : null,
        byProject: projectShares(inRange),
        mostExpensive: costly,
      },
    }
  }

  /** Conversations touched since a time that are no longer working or waiting, and Teams wrapped since then. */
  #finishedSince(since: number, live: readonly PhoneLiveSession[], teams: readonly PhoneTeamInput[]): number {
    const touched = this.#ports.sessions.touchedSince(since)
    // A stopped conversation finished nothing, so it is not counted as finished either.
    const busy = live.filter(one => (one.running || one.waiting || one.failed || one.stopped || one.queued || one.unanswered) &&
      this.#ports.sessions.isTouchedSince(one.runtime, one.id, since)).length
    const wrapped = teams.filter(({ view }) => view.goal.state === 'wrapped' && view.goal.updatedAt >= since).length
    const coldStopped = this.#ports.sessions.coldStoppedSince(since, live)
    return Math.max(0, touched - busy - coldStopped) + wrapped
  }

  // ------------------------------------------------------------ the phone's workspace

  workSessions(params: { archived?: boolean; cursor?: string; limit?: number }): { items: PhoneWorkItem[]; nextCursor: string | null } {
    const page = this.sessionsList({ ...(params.archived ? { state: 'archived' as const } : {}), cursor: params.cursor, limit: params.limit ?? WORK_ITEMS })
    const lead = this.#ports.leadChats?.()?.name
    const live = new Map(this.#ports.live().map(one => [`${one.runtime}:${one.id}`, one]))
    return { items: page.rows.map(row => this.#sessionItem(row, lead, live.get(row.id) ?? this.#keptStop(row))), nextCursor: page.next }
  }

  /** A conversation the host no longer holds, after a restart, keeps the stop it ended on. Runtime ids carry no colon. */
  #keptStop(row: PhoneSessionRow): PhoneLiveSession | undefined {
    const at = row.id.indexOf(':')
    if (row.archived === true || at < 0) return undefined
    const runtime = row.id.slice(0, at) as RuntimeId, id = row.id.slice(at + 1) as SessionId
    const issue = this.#ports.lastIssue?.(runtime, id)
    if (issue) return { runtime, id, running: false, waiting: false, failed: issue === 'failed', stopped: issue === 'stopped', unanswered: issue === 'no-reply', cost: null }
    return this.#ports.stopped?.(runtime, id) ? { runtime, id, running: false, waiting: false, stopped: true, cost: null } : undefined
  }

  #sessionItem(row: PhoneSessionRow, leadName: string | undefined, live: PhoneLiveSession | undefined): PhoneWorkItem {
    const split = row.id.indexOf(':')
    const intervals = split > 0 && row.state !== 'archived' && (row.state === 'running' || row.lastActivityAt >= localMidnight(this.#ports.now()))
      ? this.#ports.intervals?.(row.id.slice(0, split) as RuntimeId, row.id.slice(split + 1) as SessionId, row.state === 'running')
      : undefined
    const lead = row.startedBy === 'lead' ? leadName : undefined
    const { stage, reason } = this.#sessionStage(live, row.state === 'archived')
    const stageReason = stage === 'idle' && reason !== 'stopped' && live?.unanswered ? 'no-reply' : reason
    // A message left in its queue gives the stage another reason than the stop. The line still says how the chat ended.
    return {
      ...(intervals ? { intervals } : {}),
      stage, stageReason, id: row.id, kind: 'session', title: row.title, ...(row.project ? { project: row.project } : {}),
      canDelete: row.canDelete, ...(row.canArchive === false && { canArchive: false as const }), pinned: row.pinned, archived: row.archived === true, unread: row.unread,
      phase: row.state === 'needs-you' ? 'needsYou' : row.state === 'running' ? 'running' : 'done',
      line: row.state === 'archived' ? 'Archived' : stageReason === 'failed' ? 'Failed' : row.state === 'needs-you' ? 'Waiting on you' : row.state === 'running' ? 'Working' : stageReason === 'stopped' || live?.stopped ? 'Stopped' : stageReason === 'no-reply' ? 'No reply' : 'Done',
      agent: { name: row.seat, ...(split > 0 && this.#ports.agentName ? { agent: this.#ports.agentName(row.id.slice(0, split) as RuntimeId) } : {}), ...(row.brand ? { brand: row.brand } : {}) }, ...(lead ? { by: lead } : {}),
      ...(row.fromPhone ? { fromPhone: true as const } : {}),
      updatedAt: row.lastActivityAt, ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
      ...(row.cost === null ? {} : { cost: micros(row.cost) }),
    }
  }

  /** The conversation of each Team seat the phone may open, keyed as `keyOf` keys it, to the id of the Team it lists. */
  async teamSeats(): Promise<ReadonlyMap<string, string>> {
    const seats = new Map<string, string>()
    for (const input of await this.#teams())
      for (const member of input.members ?? []) if (member.readable !== false) seats.set(keyOf(member.session.runtime, member.session.id), input.view.goal.id)
    return seats
  }

  /** Open sessions and Teams as the phone lists them, newest first. */
  async workItems(limit = WORK_ITEMS): Promise<PhoneWorkItem[]> {
    const [{ rows: sessions }, inputs] = [this.sessionsList({ limit }), await this.#teams()]
    const live = new Map(this.#ports.live().map(one => [keyOf(one.runtime, one.id), one]))
    // Read once: the Lead's view walks its seats and approvals, and every Team row consults it.
    const lead = this.#ports.leadChats?.() ?? null
    const items: PhoneWorkItem[] = [
      ...sessions.map(row => this.#sessionItem(row, lead?.name, [...live.values()].find(one => `${one.runtime}:${one.id}` === row.id) ?? this.#keptStop(row))),
      ...inputs.map(input => this.#teamItem(input, live, lead)),
    ]
    return items.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  #teamItem(input: PhoneTeamInput, live: ReadonlyMap<string, PhoneLiveSession>, lead: LeadChats | null): PhoneWorkItem {
    const row = this.#teamRow(input)
    const { stage, reason: stageReason, inactive } = workTeamStage(input, lead)
    const stageLine = { plan: 'Planning', build: 'Building', review: 'In review', land: 'Landing' }[row.stage]
    const [phase, line] = ({
      working: [row.stage === 'review' ? 'watching' : 'running', stageLine],
      'needs-you': ['needsYou', 'Needs you'],
      ready: ['needsYou', 'Ready to wrap'],
      stopped: ['needsYou', 'Stopped'],
      done: ['done', 'Done'],
    } as const)[row.status]
    const members = input.members ?? []
    const workers: PhoneWorkWorker[] = members.map(member => {
      const one = live.get(keyOf(member.session.runtime, member.session.id))
      // The seat's own conversation decides where the desk knows it: a seat set aside while still holding its card
      // (it ended its turn three times) is not working, and a spinner said it was. Holding is the guess otherwise.
      const busy = member.running ?? (one?.running || member.holding)
      // Waiting is only a seat with an approval or a question pending: the phone tells the person to open it and
      // answer. A seat the run set aside still holds its card but asks nothing, so it is idle, as the desk says; the
      // Team's own line says why and where to look.
      // The host's own reading of the seat comes first where it gave one; a seat that holds its card and runs nothing is
      // idle, as is one that holds nothing while its Team still has unfinished cards.
      const status: PhoneWorkWorker['status'] = member.activity === 'idle' ? 'done'
        : member.activity ?? (one?.waiting || member.waiting ? 'waiting' : busy ? 'running' : 'done')
      const idle = member.activity === 'idle' || (status === 'done' && member.teamUnfinished === true)
      return {
        // Only a seat the phone may open carries its conversation: the host says so (`readable`).
        ...(member.readable !== false ? { session: `${member.session.runtime}:${member.session.id}` } : {}),
        ...(member.intervals ? { intervals: member.intervals } : {}),
        id: member.seat, title: scrub(member.title, 80) || 'Seat',
        seat: { name: this.#ports.seatName(member.session.runtime) ?? 'Agent', ...(this.#ports.agentName ? { agent: this.#ports.agentName(member.session.runtime) } : {}), ...(member.model ? { model: scrub(member.model, 80) } : {}), ...this.#brand(member.session.runtime) },
        status, ...(idle ? { idle: true as const } : {}),
        cost: micros(member.cost ?? 0),
      }
    })
    const { done, total } = row.progress
    // A Team the Lead started is the Lead's work: it says so, names its plan step, and once the person accepted the
    // result it can be wrapped from the phone.
    const owned = lead?.teams?.get(input.view.goal.id)
    const step = owned?.step ? scrub(owned.step, 80) : ''
    // Only for a Team waiting on its person: what it waits for, so the phone can say it and route to the seat asking.
    // The seat asking is named as its row names it ("Fixer 1" when the Team seated two fixers).
    const nameOf = (runtime: string, sessionId: string): string | undefined =>
      members.find(member => member.session.runtime === runtime && member.session.id === sessionId)?.name
    const waiting = stageReason === 'flow-consent' ? 'Review a Flow step. Continue on desktop.' : row.status === 'needs-you' ? scrub(this.#ports.teamWaiting?.(input.view.goal.id, nameOf) ?? cardAsk(input.view) ?? '', 160) : ''
    const asking = row.status === 'needs-you' ? members.find(member => member.waiting && member.readable !== false) : undefined
    const ask = asking && this.#ports.teamMemberAsk?.(asking.session.runtime, asking.session.id)
    const session = asking && ask?.request ? `${asking.session.runtime}:${asking.session.id}` : undefined
    return {
      stage, stageReason, id: row.id, kind: 'team', title: row.title, ...(row.project ? { project: row.project } : {}), phase, line,
      ...(inactive ? { phase: 'done' as const, line: 'Idle' } : {}),
      // Stopped by the person: said as Stopped, and not listed among what needs them.
      ...(stage === 'idle' && stageReason === 'stopped' ? { phase: 'done' as const } : {}),
      ...(owned && lead ? { by: lead.name } : {}),
      updatedAt: row.updatedAt, ...(row.cost === null ? {} : { cost: micros(row.cost) }),
      team: {
        stage: row.stage, ...(inactive ? { stageNote: 'Idle · No active run' } : total > 0 ? { stageNote: `${done} of ${total} done` } : {}),
        roomId: input.view.board.id, startedAt: input.view.goal.createdAt, workers,
        reviewers: members.filter(member => /review|referee|audit|critic/i.test(member.role ?? '')).length,
        spent: micros(row.cost ?? 0),
        ...(step ? { step } : {}),
        ...(waiting ? { waiting } : {}),
        ...(asking && ask ? { ask: { member: scrub(asking.name ?? asking.title, 60) || 'Team member', ...ask, ...(session ? { session } : {}) } } : {}),
        ...(owned?.accepted && row.status === 'ready' && !lead?.wrapsOnDesk?.(input.view.goal.id) ? { canWrap: true as const } : {}),
        ...(owned && lead?.relayed?.has(input.view.goal.id) ? { relayed: true as const } : {}),
      },
    }
  }

  #usage: { at: number; value: PhoneWorkUsage | undefined } | null = null

  #usageRevision = 0

  invalidateUsage(): void {
    this.#usageRevision++
    this.#usage = null
  }

  /** Session updates may reuse a snapshot until the next scan, allowance update or local day. */
  async workUsage(refresh = false): Promise<PhoneWorkUsage | undefined> {
    if (refresh) this.invalidateUsage()
    const now = this.#ports.now()
    if (this.#usage && now - this.#usage.at < USAGE_TTL && now >= this.#usage.at && sameDay(now, this.#usage.at)) return this.#usage.value
    const revision = this.#usageRevision
    const value = await this.#readUsage(now)
    if (revision === this.#usageRevision && value) this.#usage = { at: now, value }
    return value
  }

  async #readUsage(now: number): Promise<PhoneWorkUsage | undefined> {
    const midnight = localMidnight(now)
    const ask = (days: number, groupBy: LedgerQuery['groupBy']): Promise<LedgerReport> => this.#ports.ledger({ days, groupBy })
    const [reports, byRuntime7, byProject7, total14, byRuntime30, byProject30, total60, teams, today] = await Promise.all([
      this.#ports.reports(), ask(7, 'runtime'), ask(7, 'project'), ask(14, 'runtime'), ask(30, 'runtime'), ask(30, 'project'), ask(60, 'runtime'),
      this.#teams(),
      // Today's own window, so the words say how today's figure was priced, not the week's.
      ask(1, 'runtime'),
    ])
    if (byRuntime7.scannedAt === null) return undefined
    const live = this.#ports.live()
    const letters = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
    const days = Array.from({ length: 7 }, (_, index) => {
      const day = daysAgo(midnight, 6 - index)
      const spent = byRuntime7.daily.filter(row => sameDay(row.day, day)).reduce((sum, row) => sum + row.cost, 0)
      return { label: letters[new Date(day).getDay()]!, cost: micros(money(spent) ?? 0), isToday: index === 6 }
    })
    const period = (span: number, runtimes: LedgerReport, projects: LedgerReport, doubled: LedgerReport): PhoneWorkPeriod => {
      const spent = money(runtimes.totalCost) ?? 0
      const previous = doubled.totalCost === null || runtimes.totalCost === null ? null : money(Math.max(0, doubled.totalCost - runtimes.totalCost))
      const slices = runtimes.rows.flatMap(row => {
        const name = row.cost === null || row.cost <= 0 ? null : this.#ports.seatName(row.key as RuntimeId)
        return name === null ? [] : [{ label: name, cost: micros(money(row.cost)!) }]
      })
      return {
        finished: this.#finishedSince(daysAgo(midnight, span - 1), live, teams),
        // The desk keeps neither how often it needed the person nor rule breaks per range, so both are left out.
        spent: micros(spent),
        // Said with the figure: "Spend · last 7 days" read as money paid on a subscription (iOS hands-on 12-17).
        ...(runtimes.provenance !== 'unknown' ? { spentBasis: runtimes.provenance } : {}),
        spentSaid: periodSpendSaid(runtimes.provenance, span),
        ...(previous !== null && previous > 0 ? { change: Math.round((spent - previous) / previous * 1000) / 1000 } : {}),
        slices,
        byProject: projectShares(projects).map(share => ({ name: share.project, cost: micros(share.spent) })),
        mostExpensive: this.#ports.sessions.costliestSince(daysAgo(midnight, span - 1), 3).flatMap(({ summary, cost }) => {
          const seat = this.#ports.seatName(summary.runtime)
          const project = this.#projectOf(summary)
          return seat === null ? [] : [{ id: `${summary.runtime}:${summary.id}`, title: scrub(sessionLabel(summary, '')) || 'Untitled', ...(project ? { project } : {}), cost: micros(money(cost) ?? 0) }]
        }),
      }
    }
    const seats = seatRows(reports, this.#ports)
    const runtimes = seats.map(seat => {
      const row = { ...allowanceRowOf(seat, now), ...(this.#ports.agentChoice ? { agent: this.#ports.agentChoice(seat.runtime) } : {}) }
      const account = this.#ports.accountState?.(seat.runtime)
      if (account?.signedIn === undefined) return row
      return { ...row, ...(account.signedIn && row.notReporting && !seat.report.error ? { status: 'Signed in' } : {}), signedIn: account.signedIn, ...(!row.plan && account.plan ? { plan: account.plan } : {}) }
    })
    const pacing = pacingOf(seats, runtimes, now)
    return {
      spentToday: days[6]!.cost,
      spentTodaySaid: todaySpendSaid(today.provenance, 'all'),
      days,
      runtimes,
      week: period(7, byRuntime7, byProject7, total14),
      month: period(30, byRuntime30, byProject30, total60),
      ...(pacing ? { pacing } : {}),
    }
  }
}

const STANDING_WORD: Record<UsageStandingStatus, string> = {
  // Nothing read says what the desk's Plans table and cards say for it.
  ready: 'Ready', low: 'Low', short: 'May run out early', out: 'Out', overdrawn: 'Overdrawn', unknown: 'Unknown',
}

/**
 * One allowance row in the phone's shape. The standing is the desk's own `usageStandingOf`, so the phone's word
 * and the Plans table's never disagree; times are epoch milliseconds the phone counts down to. The older string
 * fields stay for a phone that reads only them. A source's error goes through `scrub`; the account never leaves.
 */
const allowanceRowOf = (seat: SeatRow, now: number): PhoneWorkAllowance => ({ ...allowanceFiguresOf(seat, now), ...(seat.brand ? { brand: seat.brand } : {}) })
const allowanceFiguresOf = (seat: SeatRow, now: number): PhoneWorkAllowance => {
  const { report } = seat
  if (report.billing?.kinds.includes('metered') && !report.lanes.length && !report.credits && !report.error) {
    return { id: seat.id, name: seat.label, models: [], running: [], last7: [], status: 'Pay as you go', standing: 'ready', readAt: report.fetchedAt }
  }
  // A tracked agent nothing has read: listed, as the desk lists it, with no figures and no reading to date.
  if (answeredWithNothing(report, now) && !isSilentUsage(report)) return { id: seat.id, name: seat.label, models: [], running: [], last7: [], status: 'Ready, not metered', standing: 'ready', readAt: report.fetchedAt }
  if (isSilentUsage(report)) return { id: seat.id, name: seat.label, models: [], running: [], last7: [], status: 'Not reporting', standing: 'unknown', notReporting: true }
  const standing = usageStandingOf(report, now)
  const atRead = usageStandingOf(report, report.fetchedAt)
  const runsOutAt = !report.error && usageIsFresh(report, now) && standing.runsOutAt !== null && standing.lane === atRead.lane ? atRead.runsOutAt : null
  // No window still inside the cycle it was read in (the host's mark, `UsageReport.stale`): its figures are last
  // cycle's, so none of them goes out as what is left; the phone says when it was last read instead. A reading where
  // only some windows refilled goes out as usual, those lanes alone carrying `resetSinceRead` and no share.
  const resetSince = report.stale === 'reset'
  // A failed refresh that kept its last good figures: they stand, as a stale reading, never as Unknown (#2094).
  const refreshFailed = keptReading(report) && !resetSince
  const reset = seat.resetsAt === null ? null : resetsIn(seat.resetsAt - now)
  const fraction = (left: number): number => Math.round(Math.min(100, Math.max(0, left)) * 10) / 1000
  // Unknown means nothing has been read at all; a kept reading is not unknown, so its figures go out with it.
  const unread = standing.status === 'unknown'
  // A balance that decided Out or Overdrawn is the whole story: a window's figures beside it would contradict it.
  const onBalance = standing.lane === null && (standing.status === 'out' || standing.status === 'overdrawn') &&
    typeof report.credits?.remaining === 'number'
  // Which window decided the standing, which is extra credit and not a plan window, and the desk's sentence where a
  // figure alone would mislead: "Ready" beside a window at 0% left is explained by the desk, in one place.
  const laneRows = (from: readonly UsageLane[], known: boolean, own = false) => from.filter(lane => !lane.placeholder).map(lane => ({
    label: scrub(lane.label, 40),
    ...(own && known && lane === standing.lane ? { deciding: true as const } : {}),
    ...(lane.beyondPlan === true ? { extra: true as const } : {}),
    ...(own && known && standing.status === 'out' && usageLaneBlocks(lane, from, standing.lane) ? { blocks: true as const } : {}),
    ...(own && known && lane.usageKnown !== false && usageLaneNote(lane, from) ? { note: scrub(usageLaneNote(lane, from)!, 200) } : {}),
    ...(lane.scope ? { scope: scrub(lane.scope, 40) } : {}),
    ...(lane.usageKnown === false || lane.resetSinceRead || !known ? {} : { left: fraction(100 - lane.usedPercent) }),
    ...(lane.resetsAt === null || lane.resetsAt <= now ? {} : { resetsAt: lane.resetsAt }),
    // The host's mark on a window refilled since the reading: no share went out above, and the phone says so.
    ...(lane.resetSinceRead ? { resetSinceRead: true as const } : {}),
  }))
  const lanes = laneRows(report.lanes, !unread, true)
  // Another sign-in's figures travel apart from the agent's own, as the desk's card keeps them: never a lane of its own.
  const borrowed = report.unverified ? laneRows(report.unverified.lanes, true) : []
  const scoped = standing.scopedOut
  // A non-finite amount turns into null on the wire and breaks the phone's numeric field.
  const raw = report.credits?.remaining
  const remaining = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
  const plan = report.planLabel ?? report.plan
  return {
    id: seat.id, name: seat.label, models: [], running: [], last7: [],
    ...(seat.windowPercent === null || unread || onBalance ? {} : { used: seat.windowPercent / 100 }),
    ...(reset === null || onBalance ? {} : { resetsIn: reset }),
    ...(seat.weekPercent === null || unread || onBalance ? {} : { weekUsed: seat.weekPercent / 100 }),
    status: STANDING_WORD[standing.status],
    standing: standing.status,
    ...(standing.left === null || unread ? {} : { left: fraction(standing.left) }),
    ...(unread || !usageStandingSaid(standing.status, standing.lane, standing.left) ? {} : { standingSaid: scrub(usageStandingSaid(standing.status, standing.lane, standing.left)!, 200) }),
    ...(standing.lane === null || standing.left === null || unread ? {} : { window: scrub(standing.lane.scope ? `${standing.lane.label} · ${standing.lane.scope}` : standing.lane.label, 60) }),
    ...(standing.lane?.resetsAt != null && standing.lane.resetsAt > now ? { resetsAt: standing.lane.resetsAt } : {}),
    ...(standing.backAt === null ? {} : { backAt: standing.backAt }),
    ...(runsOutAt === null ? {} : { runsOutAt: Math.round(runsOutAt) }),
    ...(scoped?.scope ? { scopedOut: { scope: scrub(scoped.scope, 40), ...(scoped.resetsAt === null || scoped.resetsAt <= now ? {} : { backAt: scoped.resetsAt }) } } : {}),
    ...(lanes.length === 0 ? {} : { lanes }),
    ...(remaining === null || unread || report.credits?.unlimited ? {} : { balance: { amount: remaining, unit: scrub(report.credits!.unit, 12) } }),
    ...(plan ? { plan: scrub(plan, 40) } : {}),
    ...(useFirstNote(report, now) ? { useFirst: true as const } : {}),
    ...(report.unverified && borrowed.length ? { unverified: { whose: scrub(report.unverified.whose, 60), lanes: borrowed, readAt: report.unverified.fetchedAt,
      ...(report.unverified.error || !usageIsFresh(report.unverified, now) ? { stale: true as const } : {}) } } : {}),
    readAt: report.fetchedAt,
    ...(!usageIsFresh(report, now) || refreshFailed || resetSince ? { stale: true } : {}),
    ...(report.error ? { problem: scrub(report.error.message, 120) } : {}),
    ...(refreshFailed ? { refreshFailed: true as const } : {}),
    ...(resetSince ? { resetSinceRead: true as const } : {}),
  }
}

/**
 * The phone's pacing note: the account whose allowance is about to be lost, as the desk's own surfaces say it. Only
 * the `use-first` advice is a note; "resets soonest" with nothing at risk is an order, not something to tell anyone.
 */
const pacingOf = (seats: readonly SeatRow[], rows: readonly PhoneWorkAllowance[], now: number): PhoneWorkPacing | null => {
  // With one account there is no "first", as on the desktop (`pacingNote`).
  if (seats.filter(seat => !isSilentUsage(seat.report)).length < 2) return null
  const advice = pacingAdvice(seats.map(seat => ({ id: seat.id, report: seat.report })), now)
  const row = advice?.reason === 'use-first' ? rows.find(one => one.id === advice.id) : undefined
  if (!advice || !row) return null
  const seat = seats.find(one => one.id === advice.id)
  return { id: row.id, name: row.name, ...(seat ? { label: seat.accountLabel } : {}), window: scrub(advice.laneLabel, 40),
    left: Math.round(advice.remainingPercent * 10) / 1000, resetsAt: advice.resetsAt, readAt: advice.readAt }
}

/**
 * The pacing advice as the Lead says it. "Use first" is the note the Dashboard and the phone show; "resets soonest"
 * is only the order of the accounts with room, which no surface shows as a note, so the sentence says it plainly as
 * that order and never as a suggestion from somewhere the person cannot see.
 */
const pacingSaid = (account: string, reason: 'use-first' | 'resets-soonest', window: string, left: number, at: string): string =>
  reason === 'use-first'
    ? `Use ${account} first: its ${window} has ${left}% left and resets ${at}, so the rest would go unused.`
    : `Nothing is about to go unused. Of the accounts with room, ${account} resets soonest (its ${window}, ${left}% left, resets ${at}), so it is the one to use next.`

/** Whole minutes since a reading, rounded down and never negative: the protocol's one elapsed rule (#2150). */
const ageMinutes = (at: number, now: number): number => elapsedMinutes(at, now)
const knownReadTime = (at: number, now: number): boolean => Number.isFinite(at) && at > 0 && at <= now
const readAgeMinutes = (at: number, now: number): number | null => knownReadTime(at, now) ? ageMinutes(at, now) : null
const readAge = (at: number, now: number): string => knownReadTime(at, now) ? formatElapsed(at, now) : 'read time unknown'

/**
 * A time on the desk's own clock, as a person reads it, with its zone: "Tue, Nov 17, 5:00 PM PST". The zone is the
 * desk process's, so it is named rather than left for the reader to assume. Node writes a narrow no-break space
 * before AM/PM; a plain space reads the same and survives every client.
 */
const deskClock = (at: number): string =>
  new Date(at)
    .toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
    .replace(/\u202f/g, ' ')

/** "45m", "2h 10m", "3d 4h": how long until a window frees up; null once it has. */
const resetsIn = (ms: number): string | null => {
  const minutes = Math.round(ms / 60_000)
  if (minutes <= 0) return null
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
  return `${Math.floor(minutes / (24 * 60))}d ${Math.floor((minutes % (24 * 60)) / 60)}h`
}

// ------------------------------------------------------------------ pure parts

const initialsOf = (name: string): string => {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return (words.length === 0 ? '?' : words.slice(0, 2).map(word => [...word][0]!).join('')).toUpperCase()
}

/**
 * Where a Team is, in the four words the phone draws. The desk has no stage field: this reads the latest run's
 * round role, which a Flow author names, so a Flow with unusual role names lands in `build`.
 */
const stageOf = (view: GoalView, execution: PhoneTeamInput['execution']): PhoneTeamStage => {
  if (view.goal.state !== 'open') return 'land'
  if (view.activity === 'ready-to-wrap') return 'land'
  const role = execution?.role?.toLowerCase() ?? ''
  if (/review|check|verif|audit|test|referee|critic/.test(role)) return 'review'
  if (/land|merge|ship|wrap|publish|release/.test(role)) return 'land'
  if (/plan|scope|design|research|spec|intake|triage/.test(role)) return 'plan'
  if (execution === null && view.members.length === 0 && view.board.intents.length === 0) return 'plan'
  return 'build'
}

const statusOf = (view: GoalView, execution: PhoneTeamInput['execution']): PhoneTeamStatus => {
  if (view.goal.state === 'wrapped' || view.activity === null) return 'done'
  // The person stopped its Run and nobody asks for anything: the desk's own stage says so, whatever the board has left.
  if (view.stage === 'idle' && view.stageReason === 'stopped') return 'stopped'
  if (view.activity === 'needs-you') return 'needs-you'
  if (view.activity === 'ready-to-wrap') return 'ready'
  return execution && (execution.state === 'stopped' || execution.state === 'stalled') ? 'stopped' : 'working'
}

/** One row per signed-in agent, with the runtime and its report kept for the caller and never sent whole. */
interface SeatRow extends PhoneSeatUsage {
  readonly runtime: RuntimeId
  /** The runtime's own id. Never with the row's number in it: a phone keeps this. */
  readonly id: string
  readonly report: UsageReport
  /**
   * The words that tell this account from the agent's others, as the Lead says them: the agent's name, the plan when
   * the source names one, and the desk's number for the account when another has the same name
   * ("Codex · Pro · account 2"). Never the account's address or handle.
   */
  readonly accountLabel: string
}

type SeatPorts = Pick<PhoneWorkspacePorts, 'seatName' | 'accountNumber' | 'seatBrand'>

/**
 * One row per signed-in agent. A name shared by several accounts gets the desk's number for each so the rows can be
 * told apart; the account itself is never part of a row.
 */
const seatRows = (reports: readonly UsageReport[], ports: SeatPorts): SeatRow[] => {
  const named = reports.flatMap(report => { const name = ports.seatName(report.runtime); return name === null ? [] : [{ report, name }] })
  return named.map(({ report, name }) => {
    const nth = ports.accountNumber(report.runtime, one => ports.seatName(one) ?? 'Agent')
    const planWide = report.lanes.filter(lane => !lane.scope)
    const short = pick(planWide.filter(lane => lane.windowMinutes !== null && lane.windowMinutes < WEEK_MINUTES), (a, b) => a.windowMinutes! - b.windowMinutes!)
    const week = planWide.find(lane => lane.id === 'weekly') ?? planWide.find(lane => lane.windowMinutes === WEEK_MINUTES)
    const plan = report.planLabel ?? report.plan
    // A plan name that repeats the account's identity would carry it to the phone; such a plan is left out.
    const planWords = plan && !(report.account && report.account.length >= 3 && plan.includes(report.account)) ? scrub(plan, 40) : null
    return {
      runtime: report.runtime,
      accountLabel: `${name}${planWords ? ` · ${planWords}` : ''}${nth === null ? '' : ` · account ${nth}`}`,
      id: String(report.runtime),
      report,
      label: nth === null ? name : `${name} ${nth}`,
      ...brandKeyField(ports.seatBrand?.(report.runtime)),
      // A window with no figure (one refilled since the reading, say) sends none: an older phone reads these.
      windowPercent: short && isLaneKnown(short) ? Math.round(short.usedPercent) : null,
      resetsAt: short?.resetsAt ?? null,
      weekPercent: week && isLaneKnown(week) ? Math.round(week.usedPercent) : null,
    }
  })
}

const seatsOf = (reports: readonly UsageReport[], ports: SeatPorts): PhoneSeatUsage[] =>
  seatRows(reports, ports).map(({ label, brand, windowPercent, resetsAt, weekPercent }) => ({ label, ...(brand ? { brand } : {}), windowPercent, resetsAt, weekPercent }))

const pick = (lanes: readonly UsageLane[], compare: (a: UsageLane, b: UsageLane) => number): UsageLane | undefined => [...lanes].sort(compare)[0]

/** The sum of the monthly caps the person set, against what the ledger shows spent so far this month. */
const allowanceOf = (reports: readonly UsageReport[], monthSoFar: LedgerReport, now: number): PhoneDashboard['allowance'] => {
  const caps = reports.flatMap(report => {
    const budget = report.billing?.budget
    return budget && budget.currency === 'USD' && budget.period === 'month' && budget.amount > 0 ? [budget.amount] : []
  })
  if (caps.length === 0) return null
  const date = new Date(now)
  return { amount: money(caps.reduce((sum, amount) => sum + amount, 0))!, spent: money(monthSoFar.totalCost), resetsAt: new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime() }
}

const projectShares = (report: LedgerReport): PhoneProjectShare[] => {
  const byName = new Map<string, number>()
  for (const row of report.rows) {
    if (row.cost === null || row.cost <= 0) continue
    // The row's key is a folder path: only its last component leaves the desk. Two folders of one name merge.
    const name = folderName(row.key) ?? 'Other'
    byName.set(name, (byName.get(name) ?? 0) + row.cost)
  }
  const sorted = [...byName.entries()].sort((a, b) => b[1] - a[1])
  const sum = sorted.reduce((total, [, cost]) => total + cost, 0)
  if (sum <= 0) return []
  const top = sorted.slice(0, 5)
  const rest = sorted.slice(5).reduce((total, [, cost]) => total + cost, 0)
  const shares = top.map(([project, cost]) => ({ project, spent: money(cost)!, share: Math.round(cost / sum * 1000) / 1000 }))
  return rest > 0 ? [...shares, { project: 'Other', spent: money(rest)!, share: Math.round(rest / sum * 1000) / 1000 }] : shares
}
