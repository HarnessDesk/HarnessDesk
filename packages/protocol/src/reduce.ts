import { fullerGaps } from './connection-gaps.js'
import { splitContext } from './context-envelope.js'
import type { AgentEvent } from './events.js'
import type { ItemId, TurnId } from './ids.js'
import type { AgentItem, FileChange, ItemDelta, UserMessageItem } from './items.js'
import type { Session, Turn } from './session.js'
import { titledAs } from './session-label.js'
import { isNoticeTurn } from './notice-turn.js'
import { cutTurn } from './turn-stop.js'
import { isWalkthroughPrompt } from './walkthrough.js'

/**
 * Folding the event stream back into a `Session`.
 *
 * Both the host (which keeps authoritative session state and replays it to late
 * joiners) and the renderer (which paints from it) need this fold. One
 * implementation, tested once, keeps them from drifting apart.
 *
 * The reducer is total: an event for an unknown session or turn is ignored
 * rather than throwing, because a client may legitimately observe a stream that
 * began before it connected.
 */

const appendText = (existing: readonly string[], index: number, text: string): string[] => {
  const next = existing.slice()
  while (next.length <= index) next.push('')
  next[index] = (next[index] ?? '') + text
  return next
}

/** Applies one delta to an item, returning a new item (or the original if inapplicable). */
export const applyDelta = (item: AgentItem, delta: ItemDelta): AgentItem => {
  switch (delta.kind) {
    case 'assistantText':
      return item.type === 'assistantMessage' ? { ...item, text: item.text + delta.text } : item

    case 'reasoningSummary':
      return item.type === 'reasoning'
        ? { ...item, summary: appendText(item.summary, delta.index, delta.text) }
        : item

    case 'reasoningSummaryPart':
      if (item.type !== 'reasoning') return item
      return item.summary.length > delta.index
        ? item
        : { ...item, summary: appendText(item.summary, delta.index, '') }

    case 'reasoningText':
      return item.type === 'reasoning'
        ? { ...item, content: appendText(item.content, delta.index, delta.text) }
        : item

    case 'commandOutput':
      return item.type === 'command'
        ? { ...item, output: (item.output ?? '') + delta.chunk }
        : item

    case 'planText':
      return item.type === 'plan' ? { ...item, text: item.text + delta.text } : item

    case 'fileChangePatch': {
      if (item.type !== 'fileChange') return item
      // Patch updates replace by path so a file revised twice in one turn shows
      // its latest diff rather than two competing cards.
      const byPath = new Map<string, FileChange>()
      for (const change of item.changes) byPath.set(change.path, change)
      for (const change of delta.changes) byPath.set(change.path, change)
      return { ...item, changes: [...byPath.values()] }
    }

    case 'toolProgress':
      return item
  }
}

/** A runtime replay cannot erase the desk's record of the input it sent.
 * User item ids are stable where available; resegmented replay also matches
 * the text and folded context, never just the position of a message. */
interface ContextMatchRecord {
  readonly id: string
  readonly rawKey?: string
  readonly foldedKey?: string | null
  readonly hasDeskContext: boolean
}

/** Each held message answers one candidate at most: one of its own ID first, else one of its words. */
const matchContextRecords = (
  candidates: readonly ContextMatchRecord[], held: readonly ContextMatchRecord[],
): readonly (number | null)[] => {
  const storedIds = new Set(held.map(item => item.id))
  const replayIds = new Set(candidates.map(item => item.id))
  type Entry = { index: number; used: boolean }
  type Queue = { entries: Entry[]; cursor: number }
  const byId = new Map<string, { raw: Map<string, Queue>; folded: Map<string, Queue> }>()
  const byText = new Map<string, Queue>(), byFolded = new Map<string, Queue>()
  const add = (map: Map<string, Queue>, key: string, entry: Entry): void => {
    const queue = map.get(key)
    if (queue) queue.entries.push(entry)
    else map.set(key, { entries: [entry], cursor: 0 })
  }
  held.forEach((item, index) => {
    if (!item.hasDeskContext || item.rawKey === undefined) return
    const entry = { index, used: false }
    let sameId = byId.get(item.id)
    if (!sameId) { sameId = { raw: new Map(), folded: new Map() }; byId.set(item.id, sameId) }
    add(sameId.raw, item.rawKey, entry)
    if (item.foldedKey != null) add(sameId.folded, item.foldedKey, entry)
    if (replayIds.has(item.id)) return
    add(byText, item.rawKey, entry)
    if (item.foldedKey != null) add(byFolded, item.foldedKey, entry)
  })
  const peek = (queue: Queue | undefined): Entry | undefined => {
    if (!queue) return undefined
    while (queue.entries[queue.cursor]?.used) queue.cursor++
    return queue.entries[queue.cursor]
  }
  const first = (a: Queue | undefined, b: Queue | undefined): Entry | undefined => {
    const raw = peek(a), folded = peek(b)
    return !raw ? folded : !folded || raw.index < folded.index ? raw : folded
  }
  return candidates.map(item => {
    if (item.rawKey === undefined) return null
    const sameId = byId.get(item.id)
    let match = first(sameId?.raw.get(item.rawKey), item.foldedKey == null ? undefined : sameId?.folded.get(item.foldedKey))
    if (!match && !storedIds.has(item.id)) match = first(byText.get(item.rawKey), item.foldedKey == null ? undefined : byFolded.get(item.foldedKey))
    if (!match) return null
    match.used = true
    return item.hasDeskContext ? null : match.index
  })
}

/** Copies established desk provenance after the shared matcher selected a source. */
export const withDeskContextFrom = (item: UserMessageItem, source: UserMessageItem): UserMessageItem => {
  const { context: _context, ...rest } = item
  return { ...rest, content: source.content, ...(source.context ? { context: source.context } : {}) }
}

export const preserveDeskContext = (items: readonly AgentItem[], stored: readonly AgentItem[]): readonly AgentItem[] => {
  if (!stored.some(item => item.type === 'userMessage' && item.content.some(part => part.type === 'text' && part.deskContext !== undefined))) return items
  const joinedText = (item: UserMessageItem): string =>
    item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
  const describe = (item: AgentItem, candidate: boolean): ContextMatchRecord => {
    if (item.type !== 'userMessage') return { id: item.id, hasDeskContext: false }
    const text = joinedText(item), folded = candidate ? null : splitContext(text)
    // Folding trims the words, so a replay that kept a last line break is compared without it.
    return { id: item.id, rawKey: text,
      foldedKey: candidate ? JSON.stringify([text.trim(), item.context ?? []]) : folded!.injections.length ? JSON.stringify([folded!.text, folded!.injections]) : null,
      hasDeskContext: item.content.some(part => part.type === 'text' && part.deskContext !== undefined) }
  }
  const matches = matchContextRecords(items.map(item => describe(item, true)), stored.map(item => describe(item, false)))
  let changed = false
  const next = items.map((item, index) => {
    const matched = matches[index]
    if (matched == null || item.type !== 'userMessage') return item
    const source = stored[matched]
    if (!source || source.type !== 'userMessage') return item
    changed = true
    return withDeskContextFrom(item, source)
  })
  return changed ? next : items
}

const replaceItem = (items: readonly AgentItem[], next: AgentItem): AgentItem[] => {
  const index = items.findIndex((item) => item.id === next.id)
  if (index === -1) return [...items, next]
  const copy = items.slice()
  const previous = items[index] as AgentItem
  next = preserveDeskContext([next], [previous])[0] ?? next
  // A completion carries the item's final shape but not always when it
  // began; the start is known from the earlier event and stays.
  copy[index] =
    next.startedAt === undefined && previous.startedAt !== undefined
      ? ({ ...next, startedAt: previous.startedAt } as AgentItem)
      : next
  return copy
}

/**
 * Keeps a notice classification the live stream already established when a
 * later snapshot reports the same item as a user message.
 *
 * A runtime owns an item's content, but the client owns this distinction:
 * `notice` means the text was scaffolding or a standing order rather than
 * something the person typed. Backends commonly persist both as their own
 * user-message shape, so an equal or fuller completion/read must not undo the
 * classification merely because its list wins on length.
 */
interface NoticeMatchRecord { readonly id: string; readonly type: string; readonly hasKind: boolean }

const planNoticeRecords = (
  items: readonly NoticeMatchRecord[], held: readonly NoticeMatchRecord[], keepRuntimeRows = false,
): { readonly replacements: readonly (number | null)[]; readonly appended: readonly number[] } => {
  const notices = new Map<string, number>()
  held.forEach((item, index) => { if (item.type === 'notice') notices.set(item.id, index) })
  const replacements = items.map(item => item.type === 'userMessage' ? notices.get(item.id) ?? null : null)
  const ids = new Set(items.map(item => item.id))
  const appended = keepRuntimeRows ? held.flatMap((item, index) => item.type === 'notice' && item.hasKind && !ids.has(item.id) ? [index] : []) : []
  return { replacements, appended }
}

export const preserveNoticeItems = (
  items: readonly AgentItem[],
  held: readonly AgentItem[],
  keepRuntimeRows = false,
): readonly AgentItem[] => {
  if (!held.some(item => item.type === 'notice')) return items
  const describe = (item: AgentItem): NoticeMatchRecord => ({ id: item.id, type: item.type, hasKind: item.type === 'notice' && Boolean(item.kind) })
  const plan = planNoticeRecords(items.map(describe), held.map(describe), keepRuntimeRows)
  const changed = plan.replacements.some(index => index !== null)
  if (!changed && plan.appended.length === 0) return items
  const next = items.map((item, index) => plan.replacements[index] == null ? item : held[plan.replacements[index]!]!)
  return plan.appended.length ? [...next, ...plan.appended.map(index => held[index]!)] : next
}

/** The footer owns a final turn error even if its event arrived first. */
const withoutRepeatedError = (items: readonly AgentItem[], turn: Turn): readonly AgentItem[] =>
  turn.error ? items.filter(item => item.type !== 'error' || item.message !== turn.error?.message) : items

const mapTurn = (
  session: Session,
  id: TurnId,
  update: (turn: Turn) => Turn,
): Session => {
  const index = session.turns.findIndex((turn) => turn.id === id)
  if (index === -1) return session
  const turns = session.turns.slice()
  turns[index] = update(turns[index] as Turn)
  return { ...session, turns }
}

const mapItem = (
  session: Session,
  turnIdValue: TurnId,
  itemIdValue: ItemId,
  update: (item: AgentItem) => AgentItem,
): Session =>
  mapTurn(session, turnIdValue, (turn) => {
    const index = turn.items.findIndex((item) => item.id === itemIdValue)
    if (index === -1) return turn
    const items = turn.items.slice()
    items[index] = update(items[index] as AgentItem)
    return { ...turn, items }
  })

/**
 * Applies one event to a session. Returns the same reference when the event does
 * not concern this session, which lets callers use identity to skip re-renders.
 */
export const reduceSession = (session: Session, event: AgentEvent): Session => {
  switch (event.type) {
    case 'session/started': {
      if (event.session.id !== session.id) return session
      // Registration may finish after a scoped notice has already arrived.
      // Its synthetic turn waits for the first real turn, just as it does
      // when the notice arrives after registration; the snapshot cannot see it.
      const ids = new Set(event.session.turns.map(turn => turn.id))
      const pending = session.turns.filter(turn => isNoticeTurn(turn) && !ids.has(turn.id))
      return pending.length ? { ...event.session, turns: [...event.session.turns, ...pending] } : event.session
    }

    case 'session/status':
      return event.sessionId === session.id ? { ...session, status: event.status } : session

    case 'session/title':
      return event.sessionId === session.id ? titledAs(session, event) : session

    case 'session/goal':
      return event.sessionId === session.id ? { ...session, goal: event.goal } : session

    case 'session/settings':
      return event.sessionId === session.id ? { ...session, settings: event.settings } : session

    case 'turn/started': {
      if (event.sessionId !== session.id) return session
      const exists = session.turns.some((turn) => turn.id === event.turn.id)
      return exists
        ? mapTurn(session, event.turn.id, (turn) => ({ ...turn, ...event.turn, items: turn.items }))
        : { ...session, turns: [...session.turns.filter(turn => !isNoticeTurn(turn)), { ...event.turn, items: [...session.turns.filter(isNoticeTurn).flatMap(turn => turn.items), ...event.turn.items] }] }
    }

    case 'turn/completed': {
      if (event.sessionId !== session.id) return session
      // The completed turn carries authoritative status and timing, but the
      // streamed items are richer than the summary the runtime sends back.
      return mapTurn(session, event.turn.id, (turn) => {
        let items = withoutRepeatedError(event.turn.items.length > turn.items.length
          ? preserveDeskContext(preserveNoticeItems(event.turn.items, turn.items, true), turn.items)
          : turn.items, event.turn)
        // Some replies arrive only with the turn outcome. Keep the streamed
        // request and work while taking the walkthrough's final reply.
        if (turn.items.some(isWalkthroughPrompt)) {
          for (const item of event.turn.items) {
            if (item.type === 'assistantMessage' && item.text.trim()) items = replaceItem(items, item)
          }
        }
        return { ...turn, ...event.turn, items }
      })
    }

    case 'turn/diff':
      return event.sessionId === session.id
        ? mapTurn(session, event.turnId, (turn) => ({ ...turn, diff: event.diff }))
        : session

    case 'turn/plan':
      return event.sessionId === session.id
        ? mapTurn(session, event.turnId, (turn) => ({ ...turn, plan: event.steps }))
        : session

    // The Seat's record keeps it; the turn holds the model it began on.
    case 'turn/model':
      return session

    case 'turn/connection':
      return event.sessionId === session.id
        ? mapTurn(session, event.turnId, (turn) => ({ ...turn, connectionGaps: event.gaps }))
        : session

    case 'item/started':
    case 'item/completed':
      return event.sessionId === session.id
        ? mapTurn(session, event.turnId, (turn) => ({
            ...turn,
            items: replaceItem(turn.items, event.item),
          }))
        : session

    case 'item/delta':
      return event.sessionId === session.id
        ? mapItem(session, event.turnId, event.itemId, (item) => applyDelta(item, event.delta))
        : session

    case 'usage/updated':
      return event.sessionId === session.id ? { ...session, usage: event.usage } : session

    case 'session/detached':
      return event.sessionId === session.id
        ? {
            ...session,
            status: { type: 'idle' },
            turns: session.turns.map((turn): Turn => turn.status !== 'inProgress' ? turn
              : event.ended ? cutTurn(turn, event.ended.at, event.ended.message) : { ...turn, status: 'interrupted' }),
          }
        : session

    case 'session/closed':
      return event.sessionId === session.id
        ? { ...session, status: { type: 'idle' } }
        : session

    case 'session/options':
      return event.sessionId === session.id ? { ...session, options: event.options } : session

    case 'session/memory':
      return event.sessionId === session.id ? { ...session, memory: event.enabled } : session

    // The queue is the host's own state, not the session's: it travels beside
    // a `Session` rather than inside one, so a runtime re-emitting a whole
    // session cannot wipe what the user has waiting. Background tasks sit
    // beside it for the same reason, and because they outlive the turns the
    // session is made of.
    case 'session/queue':
    case 'session/tasks':
    case 'approval/requested':
    case 'approval/resolved':
    case 'limits/updated':
    case 'runtime/options':
    case 'catalog/changed':
    case 'account/loginCompleted':
    case 'account/loginAwaitsCode':
    case 'account/changed':
      return session
    case 'notice': {
      if (event.sessionId !== session.id || event.class === 'info' || event.class === 'result' || event.kind === 'runtime:config' || event.kind === 'runtime:deprecation') return session
      const key = event.contentKey ?? JSON.stringify([event.kind ?? 'conversation:warning', event.message])
      const id = (event.id ?? `notice:${key}`) as ItemId
      if (session.turns.some(turn => turn.items.some(item => item.id === id || (item.type === 'notice' && item.lastEventId === id)))) return session
      const last = session.turns.at(-1)
      const repeated = last?.items.some(item => item.type === 'notice' && item.contentKey === key) ? last : undefined
      if (repeated) return mapTurn(session, repeated.id, turn => ({ ...turn, items: turn.items.map(item => item.type === 'notice' && item.contentKey === key ? { ...item, count: (item.count ?? 1) + 1, lastEventId: id, completedAt: event.at } : item) }))
      const item: AgentItem = { id, type: 'notice', kind: event.kind ?? 'conversation:warning', contentKey: key, text: event.message, count: 1, ...(event.at === undefined ? {} : { startedAt: event.at }) }
      return last ? mapTurn(session, last.id, turn => ({ ...turn, items: [...turn.items, item] })) : { ...session, turns: [{ id: `notice:${id}` as TurnId, status: 'completed', items: [item] }] }
    }
    case 'error': {
      // A retry says what is happening now, not what happened: it is shown while it lasts and is no part of the conversation.
      if (event.sessionId !== session.id || event.error.retrying) return session
      const failed = { ...session, status: { type: 'error' as const, message: event.error.message } }
      const last = session.turns.at(-1)
      if (last?.error?.message === event.error.message || last?.items.some(item => item.type === 'error' && item.message === event.error.message)) return failed
      const item: AgentItem = { id: `error:${event.error.message}` as ItemId, type: 'error', message: event.error.message }
      return last ? mapTurn(failed, last.id, turn => ({ ...turn, items: [...turn.items, item] })) : { ...failed, turns: [{ id: `error:${item.id}` as TurnId, status: 'failed', items: [item] }] }
    }
  }
}

/**
 * Folds a fresh read of a session into the one already held.
 *
 * A read comes from the agent's own store, and the store is behind whoever
 * watched the events: it cannot know the turn that is running right now, and
 * its copy of a turn we did watch is poorer than the one we folded item by
 * item — Codex says so itself, "we explicitly do not persist all agent
 * interactions". So a read brings the session's own fields and any turn we
 * have not seen, and is never allowed to take anything away. Without this,
 * leaving a working conversation and coming back to it read the store over
 * the live transcript and the turn in flight disappeared, deltas included.
 *
 * `keep` decides which of the held turns survive a read that omits them. The
 * default keeps a turn still in progress, the one case where the store cannot
 * possibly be right yet; the host passes its own rule, because it knows which
 * turns it watched start.
 */
export const mergeRead = (
  held: Session,
  read: Session,
  keep: (turn: Turn) => boolean = (turn) => turn.status === 'inProgress',
): Session => {
  if (held.id !== read.id || held.runtime !== read.runtime) return read
  /**
   * Tokens are reported by the runtime and never re-derived here, so a read
   * that carries none is *silent* about them — it is not saying there are
   * none. Keeping what we already heard is what stops the context ring going
   * out for the rest of a conversation the moment its agent re-registers
   * under us, after a crash or an upgrade.
   */
  const keepUsage = (merged: Session): Session =>
    merged.usage || !held.usage ? merged : { ...merged, usage: held.usage }
  // A summary-shaped read — a history row, a resume's metadata — knows nothing
  // about items and must never be mistaken for an empty transcript.
  if (!read.itemsLoaded) {
    return keepUsage(held.itemsLoaded ? { ...read, turns: held.turns, itemsLoaded: true } : read)
  }
  const ours = new Map(held.turns.map((turn) => [turn.id, turn]))
  const readIds = new Set(read.turns.map((turn) => turn.id))
  const turns = read.turns.map((turn) => {
    const mine = ours.get(turn.id)
    if (!mine) return turn
    // The read is authoritative about how the turn ended and how long it took;
    // the items are ours when we saw more of them than it did. A diff or a
    // plan the read has no opinion on is ours whatever the item counts say:
    // both are turn *metadata*, not items, and an agent that reports a plan
    // over the wire and stores none — every ACP agent — has a read that is
    // silent about it rather than one that says there is none. Gating that
    // carry-over on winning the item count is what emptied the Tasks panel
    // the moment a conversation was reopened.
    const diff = turn.diff ?? mine.diff
    const plan = turn.plan ?? mine.plan
    // Only the desk ever heard the connection go.
    const connectionGaps = fullerGaps(mine.connectionGaps, turn.connectionGaps)
    const items = withoutRepeatedError(mine.items.length > turn.items.length
      ? mine.items
      : preserveDeskContext(preserveNoticeItems(turn.items, mine.items, true), mine.items), turn)
    if (items === turn.items && diff === turn.diff && plan === turn.plan && connectionGaps === turn.connectionGaps) return turn
    return {
      ...turn,
      items,
      ...(diff === undefined ? {} : { diff }),
      ...(plan === undefined ? {} : { plan }),
      ...(connectionGaps === undefined ? {} : { connectionGaps }),
    }
  })
  // A read that starts partway — a reopen that replayed nothing — is silent
  // about what came before its first turn: every settled turn held ahead of
  // the first one it shares with us is history, and stays ahead of it.
  const noticeIds = new Set(turns.flatMap(turn => turn.items.flatMap(item => item.type === 'notice' ? [item.id] : [])))
  const unrepresented = (turn: Turn): boolean =>
    !isNoticeTurn(turn) || !turn.items.every(item => noticeIds.has(item.id))
  const firstShared = held.turns.findIndex((turn) => readIds.has(turn.id))
  const earlier = read.partialHistory
    ? held.turns.slice(0, firstShared === -1 ? held.turns.length : firstShared)
        .filter((turn) => turn.status !== 'inProgress' && unrepresented(turn))
    : []
  const earlierIds = new Set(earlier.map((turn) => turn.id))
  // Ours that the read has not caught up with, in the order we hold them —
  // the turn in flight is the last of them, which is where it belongs.
  // A pending notice may now live in a real turn. Its synthetic turn is no
  // longer missing history, even when the caller keeps all watched turns.
  const missing = held.turns.filter((turn) => !readIds.has(turn.id) && !earlierIds.has(turn.id) &&
    unrepresented(turn) && (keep(turn) || isNoticeTurn(turn)))
  return keepUsage({ ...read, turns: [...earlier, ...turns, ...missing] })
}

/** Convenience fold for replaying a recorded stream. */
export const reduceAll = (session: Session, events: Iterable<AgentEvent>): Session => {
  let current = session
  for (const event of events) current = reduceSession(current, event)
  return current
}

/** The most recent turn, which is what the composer and interrupt button act on. */
export const currentTurn = (session: Session): Turn | undefined =>
  session.turns.length > 0 ? session.turns[session.turns.length - 1] : undefined

/** The turn that runs, for a Stop or words meant for that one and no other; undefined while none does. */
export const runningTurnId = (session: Session | null | undefined): TurnId | undefined =>
  session?.turns.findLast((turn) => turn.status === 'inProgress')?.id

/** Whether the turn that runs is a review. An agent takes no words into one, so none are offered to it. */
export const reviewRunning = (session: Session | null | undefined): boolean =>
  session?.turns.findLast((turn) => turn.status === 'inProgress')?.items.some((item) => item.type === 'review' && item.phase === 'entered') ?? false

export const isBusy = (session: Session): boolean =>
  session.status.type === 'active' || currentTurn(session)?.status === 'inProgress'

/** The conversation's own turn is over, and sub-agents it started are still working. */
export const subagentsOutlastTurn = (session: Session): boolean =>
  session.status.type === 'idle' && session.status.subagentsRunning === true

/**
 * Whether Stop has anything to stop: a turn running, or sub-agents still
 * working after it ended. `isBusy` stays the question of whether the
 * conversation itself is working; this one only decides the Stop control.
 */
export const isStoppable = (session: Session): boolean => isBusy(session) || subagentsOutlastTurn(session)

/**
 * The turn a Stop is for: the one that runs, or the newest one while it is over and its sub-agents still work. Sent with
 * the Stop, so that one that comes too late ends nothing of a turn that has begun since.
 */
export const stoppableTurnId = (session: Session | null | undefined): TurnId | undefined =>
  runningTurnId(session) ?? (session && subagentsOutlastTurn(session) ? session.turns.findLast((turn) => !isNoticeTurn(turn))?.id : undefined)

/** Flattened transcript across every turn, in order — what the chat view renders. */
export const allItems = (session: Session): AgentItem[] =>
  session.turns.flatMap((turn) => turn.items as AgentItem[])
