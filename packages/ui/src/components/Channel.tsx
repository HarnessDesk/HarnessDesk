import { roomUserIdentity, teamDeliveryStatus } from '@harnessdesk/protocol'
import { memo, useMemo, type ReactNode } from 'react'

import { sessionKey } from '@harnessdesk/protocol'
import type {
  FlowExecution,
  TeamActor,
  TeamEntry,
  TeamMessage,
  TeamNotice,
  TeamSignal,
} from '@harnessdesk/protocol'

import { useSnapshotSelector, useStore } from '../state/context'
import type { AppSnapshot } from '../state/store'
import { Button, FaultBoundary, ChannelMessage, ChannelNotice, ChannelSignal, PersonFace, ChannelDayDivider } from '../design'
import { brandForRuntime } from '../lib/brands'
import { Markdown } from './Markdown'
import { sanitizeText } from '../lib/sanitize'

/**
 * The channel: what the conversations on one board said, in order.
 *
 * One stream carries both kinds of event — agent messages *and* board
 * signals — because "what happened while I was away" is one question, not
 * two. Every delivery state is shown rather than implied: *delivered*,
 * *queued*, *held*, or *refused and why*, with the exact envelope the
 * receiver saw one press away, because trust in this surface comes from
 * being able to check it, once.
 *
 * This lived inside a Team panel that also drew the board and a composer.
 * The room pane draws all three now, better and at a size worth reading, so
 * the panel is gone and what is left here is the part that was never the
 * panel's: the derivation, and the rows it produces. Presentation and the
 * host's verbs only — where it is mounted, and how wide, is the caller's.
 */

const channelClock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const timeOf = (at: number): string => channelClock.format(at)

/** One calendar day, as an identity — the unit the channel divides on. */
const dayOf = (at: number): string => new Date(at).toDateString()

const dayLabel = (at: number): string => {
  const date = new Date(at)
  return date.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}),
  })
}

const SIGNAL_WORD: Record<string, string> = {
  added: 'added',
  claimed: 'claimed',
  released: 'released',
  blocked: 'marked blocked',
  unblocked: 'unblocked',
  completed: 'completed',
  abandoned: 'abandoned',
  reopened: 'reopened',
  conflict: 'hit a conflict on',
}


/** One sender, stable across their messages — the conversation, not the agent. */
const senderKey = (actor: TeamActor): string =>
  actor.kind === 'user' ? `user\u0000${roomUserIdentity(actor)?.accountId ?? ''}\u0000${roomUserIdentity(actor)?.name ?? ''}` : actor.kind === 'flow' ? `flow\u0000${actor.name}` : actor.kind === 'trigger' ? `trigger\u0000${actor.trigger}` : `${actor.runtime}\u0000${actor.sessionId}`

/** A run of messages from one sender is one person talking. */
const GROUP_WINDOW_MS = 5 * 60 * 1000

/**
 * Who a fan-out reached, said in one breath. Three names and a count past
 * four: a hand-out to 138 members printed 138 names on one line and pushed
 * a horizontal scrollbar into the channel. The full list is what the title
 * carries, for whoever hovers.
 */
export const nameSome = (names: readonly string[]): string =>
  names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`

/**
 * What the channel shows, which is not quite what the host stored.
 *
 * Two derivations, both about reading rather than record-keeping. The host
 * keeps every attempt, because a message that did not land is exactly what
 * this surface exists to show; but a refusal followed by the same text
 * delivered is *one* thing that happened to the reader, and printing both in
 * full made the panel unreadable the first time two agents talked — the same
 * nine-hundred-word review, twice, differing by a word in the corner. So the
 * refusal is absorbed into the row that succeeded and kept as a footnote.
 *
 * And a sender who says three things in a minute says them once: the second
 * and third rows drop the header and keep the body.
 *
 * Exported because anything that *counts* the channel has to count the same
 * things it draws. The room's "new messages" pill counted raw entries, so one
 * broadcast to three agents — three stored rows, one drawn row — read as three
 * new messages, and a claim signal read as a message.
 */
export type ChannelSignalBatch = { readonly key: string; readonly flow: string }

/** Card identity in a frozen execution round is the only evidence of a batch. */
export const channelSignalBatches = (room: string, executions: Iterable<FlowExecution>): ReadonlyMap<number, ChannelSignalBatch> => {
  const batches = new Map<number, ChannelSignalBatch>()
  const ambiguous = new Set<number>()
  for (const execution of executions) {
    if (execution.goal !== room) continue
    for (const round of execution.rounds) for (const card of round.cards) {
      const batch = { key: `${execution.id}:${round.n}`, flow: execution.document.flow.name }
      const previous = batches.get(card)
      if (previous && previous.key !== batch.key) ambiguous.add(card)
      else batches.set(card, batch)
    }
  }
  for (const card of ambiguous) batches.delete(card)
  return batches
}

export const readChannel = (
  channel: readonly TeamEntry[],
  signalBatches: ReadonlyMap<number, ChannelSignalBatch> = new Map(),
): readonly (
  | { readonly kind: 'signal'; readonly entry: TeamSignal; readonly entries?: readonly TeamSignal[] }
  | { readonly kind: 'notice'; readonly entry: TeamNotice }
  | {
      readonly kind: 'message'
      readonly entry: TeamMessage
      readonly grouped: boolean
      readonly refusedFirst?: string
      /** Everyone one broadcast reached, when the host stored a row each. */
      readonly reached?: readonly string[]
      readonly recipients?: readonly NonNullable<TeamMessage['to']>[]
      /** Outcomes among those recipients that differ from this row's own. */
      readonly outcomes?: readonly { readonly state: string; readonly names: readonly string[] }[]
    }
)[] => {
  // Pass zero: a post to everyone is stored once per recipient, because a
  // delivery state belongs to a delivery and the user's one sentence may reach
  // one agent and miss another. That is right for the record and wrong for the
  // reader, who typed it once.
  //
  // One broadcast is one row. The header names everyone it went to; the
  // outcomes that differ from the row's are named under it as chips. This used
  // to emit a row per outcome, which printed the same sentence twice — "to
  // Gemini, GPT · delivered" above "to Haiku · queued" — and read as the app
  // having sent the message twice. The exception is the news; the words are
  // not news the second time.
  const fanout = new Map<string, string[]>()
  const recipients = new Map<string, NonNullable<TeamMessage['to']>[]>()
  const merged = new Set<string>()
  /** The outcomes a row stands in for, other than its own. */
  const otherOutcomes = new Map<string, { state: string; names: string[] }[]>()
  for (let i = 0; i < channel.length; i += 1) {
    const head = channel[i]
    if (head?.kind !== 'message' || !head.to) continue
    if (merged.has(head.id)) continue
    /** Every copy of this broadcast, whatever became of it. */
    const copies: TeamMessage[] = [head]
    for (let j = i + 1; j < channel.length; j += 1) {
      const next = channel[j]
      // One sentence typed once and stored per recipient, or one hand-out
      // rendered per member: both are one action, and read as one row. A
      // hand-out's copies differ in their words — that is what it is for —
      // so they are tied by the batch they came from, not by their text.
      const sameBatch = head.batch != null && next?.kind === 'message' && next.batch?.id === head.batch.id
      if (
        next?.kind !== 'message' ||
        !next.to ||
        senderKey(next.from) !== senderKey(head.from) ||
        (!sameBatch && next.text !== head.text)
      ) {
        break
      }
      copies.push(next)
      merged.add(next.id)
    }
    if (copies.length === 1) {
      merged.delete(head.id)
      continue
    }
    const nameOf = (copy: TeamMessage): string => copy.to?.nickname ?? copy.to?.title ?? ''
    // Everyone it went to, in the order the host stored them.
    fanout.set(head.id, copies.map(nameOf))
    recipients.set(head.id, copies.flatMap(copy => copy.to ? [copy.to] : []))
    /* The reason is part of the outcome, not a decoration on it. Two copies
       both `refused` — one because the conversation had closed, one because
       the send itself failed — are two different pieces of news, and keying
       on the state alone collapsed them into one chip and silently dropped
       the second reason. Which is the actionable difference this channel
       exists to keep. */
    const outcomeOf = (copy: TeamMessage): string => `${teamDeliveryStatus(copy)}\u0000${copy.reason ?? ''}`
    const byOutcome = new Map<string, TeamMessage[]>()
    for (const copy of copies) {
      const key = outcomeOf(copy)
      const group = byOutcome.get(key)
      if (group) group.push(copy)
      else byOutcome.set(key, [copy])
    }
    // The row wears the outcome most of them share; the rest are named under it.
    const rest = [...byOutcome.values()]
      .filter((group) => outcomeOf(group[0] as TeamMessage) !== outcomeOf(head))
      .map((group) => {
        const one = group[0] as TeamMessage
        return {
          state: teamDeliveryStatus(one),
          names: group.map(nameOf),
          ...(one.reason ? { reason: one.reason } : {}),
        }
      })
    if (rest.length > 0) otherOutcomes.set(head.id, rest)
  }

  // Pass one: absorb a refusal into the later attempt that carried the same
  // text from the same sender. Only forwards, and only into a row that is not
  // itself refused — two refusals are two failures and both are news.
  const absorbed = new Map<string, string>()
  const skip = new Set<string>()
  const laterDeliveries = new Map<string, Map<string, string>>()
  for (let i = channel.length - 1; i >= 0; i -= 1) {
    const entry = channel[i]
    if (entry?.kind !== 'message' || entry.deliveryStarted === true) continue
    const key = senderKey(entry.from)
    const sender = laterDeliveries.get(key)
    if (entry.state !== 'refused') {
      if (sender) sender.set(entry.text, entry.id)
      else laterDeliveries.set(key, new Map([[entry.text, entry.id]]))
      continue
    }
    const later = sender?.get(entry.text)
    if (later === undefined) continue
    skip.add(entry.id)
    if (!absorbed.has(later)) absorbed.set(later, entry.reason ?? 'the host would not send it as addressed')
  }

  const rows: (
    | { kind: 'signal'; entry: TeamSignal; entries?: TeamSignal[] }
    | { kind: 'notice'; entry: TeamNotice }
    | {
        kind: 'message'
        entry: TeamMessage
        grouped: boolean
        refusedFirst?: string
        reached?: readonly string[]
        recipients?: readonly NonNullable<TeamMessage['to']>[]
        outcomes?: readonly {
          readonly state: string
          readonly names: readonly string[]
          readonly reason?: string
        }[]
      }
  )[] = []
  let last: { key: string; at: number } | null = null
  const signalIntents = new Set<number>()

  for (const entry of channel) {
    if (entry.kind === 'signal') {
      const previous = rows.at(-1)
      const batch = signalBatches.get(entry.intent)
      const previousBatch = previous?.kind === 'signal' ? signalBatches.get(previous.entry.intent) : undefined
      if (entry.signal === 'added' && entry.by.kind === 'flow' && !entry.detail &&
        previous?.kind === 'signal' && previous.entry.signal === 'added' && previous.entry.by.kind === 'flow' && !previous.entry.detail &&
        batch && previousBatch?.key === batch.key && batch.flow === entry.by.name && previousBatch.flow === previous.entry.by.name &&
        senderKey(entry.by) === senderKey(previous.entry.by) && dayOf(entry.at) === dayOf(previous.entry.at) && entry.at >= (previous.entries?.at(-1)?.at ?? previous.entry.at) &&
        !signalIntents.has(entry.intent)) {
        previous.entries ??= [previous.entry]
        previous.entries.push(entry)
      } else {
        rows.push({ kind: 'signal', entry })
        signalIntents.clear()
      }
      signalIntents.add(entry.intent)
      // A signal between two messages ends the run: something happened in
      // between, so the next message introduces itself again.
      last = null
      continue
    }
    if (entry.kind === 'notice') {
      rows.push({ kind: 'notice', entry })
      last = null
      continue
    }
    if (skip.has(entry.id) || merged.has(entry.id)) continue
    // A run is one sender speaking to one audience. The header is the only
    // place a recipient is named, so an addressed message may join a run only
    // behind another to the same member: a room of a hundred handed a page
    // each read as one wall of text, with no way to tell which member any of
    // it was for.
    const targets = recipients.get(entry.id) ?? (entry.to ? [entry.to] : [])
    const audienceKeys = [...new Set(targets.map(target => sessionKey(target.runtime, target.sessionId)))].sort()
    const key = JSON.stringify([senderKey(entry.from), audienceKeys])
    // Only a delivered message joins a run. A grouped row has no header, and
    // the header is where a state is said — so anything that is not the
    // expected outcome introduces itself, every time, and carries its chip.
    const grouped =
      entry.state === 'delivered' &&
      last !== null &&
      last.key === key &&
      dayOf(last.at) === dayOf(entry.at) &&
      entry.at >= last.at &&
      entry.at - last.at < GROUP_WINDOW_MS
    const reason = absorbed.get(entry.id)
    const reached = fanout.get(entry.id)
    rows.push({
      kind: 'message',
      entry,
      grouped,
      ...(reason !== undefined ? { refusedFirst: reason } : {}),
      ...(reached ? { reached, recipients: recipients.get(entry.id) } : {}),
      ...(otherOutcomes.get(entry.id) ? { outcomes: otherOutcomes.get(entry.id) } : {}),
    })
    last = { key, at: entry.at }
  }
  return rows
}

/**
 * The channel, rendered.
 *
 * Exported for the room pane, which brings its own chrome — the measure, the
 * empty state, the composer. The grouping, the retry-collapse and the day
 * dividers live here, with the tests that pin them; what a row *looks* like
 * is `ChannelMessage`'s.
 */
export const ChannelStream = memo(function ChannelStream({
  entries,
  room,
  onTrouble: setTrouble,
  identify,
  onOpenCard,
  displayName,
  rows: preparedRows,
}: {
  readonly rows?: ReturnType<typeof readChannel>
  readonly entries: readonly TeamEntry[]
  readonly room: string
  readonly onOpenCard?: (card: number) => void
  readonly displayName?: (actor: TeamActor) => string | undefined
  readonly onTrouble: (message: string | null) => void
  /**
   * Hangs something off a message's face and author name — a name card, where
   * the caller knows the roster.
   *
   * Passed down rather than built here on purpose. The channel knows who spoke
   * (a runtime and a session id) but not whether that member can take a job or
   * what it is holding, and those facts live on the room's roster. Building a
   * thinner card here would give the room two answers about one member, which
   * is the failure the roster was centralised to prevent.
   */
  readonly identify?: (actor: TeamActor, node: ReactNode) => ReactNode
}) {
  const store = useStore()
  const runtimes = useSnapshotSelector(snapshot => snapshot.runtimes)
  const brands = useMemo(() => new Map(runtimes.map(info => [info.id, brandForRuntime(info)])), [runtimes])
  const account = useSnapshotSelector(snapshot => snapshot.harnessDeskAccount)
  const teams = useSnapshotSelector(snapshot => snapshot.teams)
  const executions = useSnapshotSelector(snapshot => snapshot.flowExecutions)
  const rows = useMemo(() => preparedRows ?? readChannel(entries, channelSignalBatches(room, executions.values())), [preparedRows, entries, room, executions])
  const compactName = (actor: TeamActor): string => sanitizeText(displayName?.(actor) ?? actorName(actor, runtimes))
  const recipientName = (target: NonNullable<TeamMessage['to']>): string => sanitizeText(displayName?.({ kind: 'agent', ...target }) ?? target.nickname ?? target.title)
  const audience = (entry: TeamMessage, targets?: readonly NonNullable<TeamMessage['to']>[]): { to: string; toTitle: string } => {
    if (!entry.to) return { to: 'Everyone', toTitle: 'Everyone in this Team' }
    if (!targets) return { to: recipientName(entry.to), toTitle: sanitizeText(entry.to.nickname ?? entry.to.title) }
    const sender = entry.from.kind === 'agent' ? sessionKey(entry.from.runtime, entry.from.sessionId) : null
    const members = (teams.get(room)?.members ?? []).filter(key => key !== sender)
    const reached = new Set(targets.map(target => sessionKey(target.runtime, target.sessionId)))
    const everyone = members.length > 0 && reached.size === members.length && members.every(key => reached.has(key))
    if (!everyone && reached.size === 1) {
      const target = targets[0]!
      return { to: recipientName(target), toTitle: sanitizeText(target.nickname ?? target.title) }
    }
    return { to: everyone ? 'Everyone' : `${reached.size} agents`, toTitle: targets.map(target => sanitizeText(target.nickname ?? target.title)).join(', ') }
  }
  const cardLink = (entry: TeamSignal): ReactNode => {
    const title = sanitizeText(entry.title)
    const label = `Open task #${entry.intent}: ${title}`
    return onOpenCard ? <Button key={entry.id} variant="link" size="inline-meta" title={title} aria-label={label} onClick={() => onOpenCard(entry.intent)}>#{entry.intent}</Button>
      : <span key={entry.id} title={title} aria-label={`Task #${entry.intent}: ${title}`}>#{entry.intent}</span>
  }

  const nodes = (() => {
    const nodes: ReactNode[] = []
    let day: string | null = null
    for (const row of rows) {
      const startsDay = dayOf(row.entry.at) !== day
      if (startsDay) {
        day = dayOf(row.entry.at)
        nodes.push(
          <ChannelDayDivider key={`day-${row.entry.at}`} label={dayLabel(row.entry.at)} />,
        )
      }
      nodes.push(<FaultBoundary key={row.entry.id} part="message" subject={row.entry.id} content={row.entry}>{() =>
        row.kind === 'notice' ? (
          <ChannelNotice
            key={row.entry.id}
            about={sanitizeText(actorName(row.entry.about, runtimes))}
            cause={row.entry.cause}
            text={sanitizeText(row.entry.text)}
            at={timeOf(row.entry.at)}
          />
        ) : row.kind === 'signal' ? (
          <ChannelSignal
            key={row.entry.id}
            by={compactName(row.entry.by)}
            byTitle={sanitizeText(actorName(row.entry.by, runtimes))}
            said={row.entries ? <>added {row.entries.length} tasks · {row.entries.map((entry, index) => <span key={entry.id}>{index > 0 && ', '}{cardLink(entry)}</span>)}</> : <>{SIGNAL_WORD[row.entry.signal] ?? row.entry.signal} {cardLink(row.entry)}</>}
            detail={row.entry.detail ? sanitizeText(row.entry.detail) : undefined}
            at={row.entries && timeOf(row.entries.at(-1)!.at) !== timeOf(row.entry.at) ? `${timeOf(row.entry.at)}–${timeOf(row.entries.at(-1)!.at)}` : timeOf(row.entry.at)}
          />
        ) : (
          <ChannelMessage
            key={row.entry.id}
            own={row.entry.from.kind === 'user'}
            showOwnName={row.entry.from.kind === 'user' && Boolean(roomUserIdentity(row.entry.from)?.name)}
            from={compactName(row.entry.from)}
            fromTitle={sanitizeText(actorName(row.entry.from, runtimes))}
            at={timeOf(row.entry.at)}
            {...(identify
              ? { identify: (node: ReactNode) => identify(row.entry.from, node) }
              : {})}
            text={row.entry.batch ? row.entry.batch.template : row.entry.text}
            /* Rendered here rather than in the pattern: highlighting a fence
               needs the resolved theme, and the theme is app state. A
               hand-out shows the template it was made from — the words every
               member got, slots and all — rather than the first member's copy. */
            body={<Markdown text={row.entry.batch ? row.entry.batch.template : row.entry.text} chat />}
            state={teamDeliveryStatus(row.entry)}
            grouped={row.grouped && !startsDay}
            brand={row.entry.from.kind === 'agent' ? brands.get(row.entry.from.runtime) ?? undefined : undefined}
            face={row.entry.from.kind === 'user' && (!row.grouped || startsDay) ? (
              <PersonFace pictureDataUrl={account?.status === 'signedIn' && account.account?.id && roomUserIdentity(row.entry.from)?.accountId === account.account.id ? account.account.pictureDataUrl : null} />
            ) : undefined}
            roomPost={!row.entry.to}
            {...audience(row.entry, row.recipients)}
            {...(row.entry.reason ? { reason: row.entry.reason } : {})}
            {...(row.refusedFirst !== undefined ? { refusedFirst: row.refusedFirst } : {})}
            {...(row.outcomes ? { outcomes: row.outcomes } : {})}
            {...(row.entry.envelope && row.entry.from.kind === 'agent'
              ? { envelope: row.entry.envelope }
              : {})}
            {...(row.entry.state === 'held'
              ? {
                  onDeliver: () =>
                    void store
                      .teamDeliver(room, row.entry.id)
                      .then(() => setTrouble(null))
                      .catch((error: unknown) =>
                        setTrouble(
                          error instanceof Error
                            ? error.message
                            : 'The release did not reach the host.',
                        ),
                      ),
                }
              : {})}
          />
        )}</FaultBoundary>,
      )
    }
    return nodes
  })()

  return <>{nodes}</>
})

/**
 * Who wrote an entry, said for a person: "You", or the conversation's name
 * with its agent — and just the agent once when the conversation is
 * untitled, because "Alpha (Alpha)" says one thing twice.
 */
const actorName = (actor: TeamActor, runtimes: AppSnapshot['runtimes']): string => {
  if (actor.kind === 'user') return roomUserIdentity(actor)?.name ?? 'You'
  if (actor.kind === 'flow') return `The Flow ${actor.name}`
  /* Admission opened this while nobody was at the keyboard: the card is the
     trigger's, never "You" — the misattribution a Goal a trigger opened used
     to show in its own chat (#898). */
  if (actor.kind === 'trigger') return `The trigger ${actor.trigger}`
  const agent =
    runtimes.find((entry) => entry.id === actor.runtime)?.presentation.name ??
    actor.runtime
  /* The room name first: it is the one that is always there and always
     distinct. Three untitled Cursor conversations fell through to the agent and
     drew three rows all saying "Cursor" — a record nobody can read a
     conversation back out of. A row written before rooms had names still has
     only its title, and still reads. */
  if (actor.nickname) {
    return actor.title && actor.title !== agent && !actor.nickname.split(' · ').includes(actor.title)
      ? `${actor.nickname} (${actor.title})`
      : actor.nickname
  }
  return actor.title && actor.title !== agent ? `${actor.title} (${agent})` : agent
}
