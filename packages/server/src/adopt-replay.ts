import { COMPACTION_NOTICE, isCompactionSummary, isNoticeTurn, preserveDeskContext, preserveNoticeItems, typedUserText, withDeskContextFrom, type AgentItem, type Session, type Turn, type UserMessageItem } from '@harnessdesk/protocol'
import { isReplayOfNotice, messageWords, noticeWords } from './reconcile-prose.js'

/**
 * Adopting an agent's complete replay over the desk's own copy (decisions:
 * "The agent's complete record wins a replay conflict", 2026-12-12).
 *
 * Only a runtime that declares `completeReplay` gets here, and only for a full
 * replay with no turn running. The replay becomes the body. What only the desk
 * knows is kept: desk context on a person message is restored by
 * `preserveDeskContext`, a classified notice by `preserveNoticeItems`, and the
 * host-owned rows (`notice`, `publication`, `carryOn`) the agent never heard of
 * are put back by the person message they followed. Nothing the desk holds
 * is dropped silently: a row with no provable place goes at the end of the
 * body, and a replay that is missing any person message the desk holds is not
 * adopted at all (null), so the caller keeps today's quarantine.
 */

const isHostRow = (item: AgentItem): boolean => item.type === 'notice' || item.type === 'publication' || item.type === 'carryOn'

/**
 * The words of a person message, as both records name the same ask. The
 * context around them is not compared: the desk sends it as part of the text,
 * and a replay numbered otherwise hands it back as blocks beside the words.
 */
const personKey = (item: AgentItem): string | null => {
  if (item.type !== 'userMessage' || (item.content.length === 0 && !item.context?.length)) return null
  const words = messageWords(item)
  return words ? `t:${words}` : `c:${JSON.stringify(item.content)}`
}

/** An agent's summary of its own compacted history, saved as if the person had typed it: earlier replays did not name it. */
const isSavedSummary = (item: AgentItem): boolean => item.type === 'userMessage' && isCompactionSummary(messageWords(item))

/** The replay's own line where the agent wrote such a summary. */
const isNamedSummary = (item: AgentItem): boolean => item.type === 'notice' && item.text === COMPACTION_NOTICE

/**
 * How many summaries the replay names that the desk's copy does not. Only so
 * many saved ones can be taken for them: a message of the person's own that
 * opens in the same words is never one of the agent's without that proof.
 */
const summariesNamed = (read: readonly Turn[], held: Pick<Session, 'turns'>): number => {
  const named = (turns: readonly Turn[]) => turns.reduce((n, turn) => n + turn.items.filter(isNamedSummary).length, 0)
  return Math.max(0, named(read) - named(held.turns))
}

/** Whether the desk's copy shows such a summary as an ask where the replay names it. */
export function summaryWasAnAsk(read: Session, held: Pick<Session, 'turns'>): boolean {
  const summaries = held.turns.flatMap(turn => turn.items.filter(isSavedSummary))
  if (!summaries.length || summariesNamed(read.turns, held) === 0) return false
  const said = new Set(read.turns.flatMap(turn => turn.items.map(personKey)))
  return summaries.some(item => !said.has(personKey(item)))
}

type Place = { readonly turn: number; readonly item: number }

/**
 * Every person message in each of `bodies`, in order, appears in `read`, and
 * so does each of `loose` (items whose order is not known, such as what a
 * quarantine captured). Each body is checked on its own: the held view and any
 * unsaved bodies the store still has for this conversation must all be covered.
 */
export function replayCoversPeople(read: Session, bodies: readonly Pick<Session, 'turns'>[], loose: readonly AgentItem[] = []): boolean {
  if (!bodies.every(body => matchPeople(normalize(read, body), body) !== null)) return false
  const people = loose.filter(item => personKey(item) !== null)
  if (!people.length) return true
  const said = new Set(normalize(read, { turns: [{ id: read.turns[0]?.id ?? ('' as Turn['id']), status: 'completed', items: people }] })
    .flatMap(turn => turn.items.map(personKey)))
  const missing = new Map(people.filter(item => !said.has(personKey(item))).map(item => [personKey(item), item]))
  return missing.size <= Math.min(...bodies.map(body => summariesNamed(read.turns, body))) && [...missing.values()].every(isSavedSummary)
}

/**
 * A standing order the desk sent, told again in the person's seat. The words
 * decide which one it is: a replay that counts one turn more or less than the
 * desk (a stop is a turn of its own there) gives an order's id to the next one.
 * Each line the desk holds stands for one in the replay, the person's own among
 * them, so the same words typed by the person stay theirs: by id where every
 * line of these words still has its own, else in order.
 */
function restoreOrders(items: readonly AgentItem[], stored: readonly AgentItem[]): readonly AgentItem[] {
  if (!stored.some(item => item.type === 'notice')) return items
  const wordsOf = (item: AgentItem): string | null =>
    item.type === 'notice' ? noticeWords(item.text) : item.type === 'userMessage' ? messageWords(item) : null
  const lines = new Map<string, AgentItem[]>()
  for (const item of stored) {
    const words = wordsOf(item)
    if (!words) continue
    const same = lines.get(words)
    if (same) same.push(item); else lines.set(words, [item])
  }
  const wordsById = new Map(items.map(item => [String(item.id), wordsOf(item)]))
  const numbered = new Set([...lines].filter(([words, same]) => same.every(line => wordsById.get(String(line.id)) === words)).map(([words]) => words))
  const told = new Set<AgentItem>()
  const next = items.map(item => {
    const words = wordsOf(item), same = words ? lines.get(words) : undefined
    if (!words || !same?.length) return item
    const at = numbered.has(words) ? same.findIndex(line => line.id === item.id) : 0
    const line = same[at]
    if (!line) return item
    if (item.type === 'userMessage' && line.type === 'notice' && !isReplayOfNotice(line, item)) return item
    same.splice(at, 1)
    told.add(line)
    return item.type === 'userMessage' && line.type === 'notice' ? { ...line, id: item.id } : item
  })
  return preserveNoticeItems(next, stored.filter(item => !told.has(item)))
}

/** Restore desk provenance and notice classification before comparing words. */
function normalize(read: Session, held: Pick<Session, 'turns'>): readonly Turn[] {
  const stored = held.turns.flatMap(turn => turn.items)
  const native = read.turns.flatMap(turn => turn.items)
  const flat = restoreOrders(preserveDeskContext(native, stored).map((item, i) => {
    const own = native[i]!
    return item !== own && item.type === 'userMessage' && own.type === 'userMessage' ? sentAround(own, item) : item
  }), stored)
  let offset = 0
  return read.turns.map(turn => {
    const items = flat.slice(offset, offset + turn.items.length); offset += turn.items.length
    return items.length === turn.items.length && items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items }
  })
}

/** The context the desk sent around an ask, with the words as the agent has them: an earlier copy can hold them with their spacing closed up. */
function sentAround(item: UserMessageItem, source: UserMessageItem): UserMessageItem {
  const kept = withDeskContextFrom(item, source), said = typedUserText(item.content)
  if (typedUserText(source.content) === said) return kept
  // The words go where the first of them stood; marks counted along the old ones no longer fit.
  let placed = false
  return { ...kept, content: source.content.flatMap(part => {
    const from = part.type === 'text' ? part.deskContext?.prefixLength ?? 0 : 0
    if (part.type !== 'text' || !part.text.slice(from).trim()) return [part]
    const { spans: _spans, ...rest } = part, before = part.text.slice(0, from)
    if (placed) return before ? [{ ...rest, text: before }] : []
    placed = true
    return [{ ...rest, text: `${before}${from ? /^\n*/.exec(part.text.slice(from))![0] : ''}${said}` }]
  }) }
}

/** Give each matched ask the context the desk sent with it, where the replay numbered it otherwise. */
function withSentContext(turns: readonly Turn[], matches: ReadonlyMap<AgentItem, Place>): readonly Turn[] {
  const sent = new Map<string, AgentItem>()
  for (const [item, place] of matches) {
    if (item.type === 'userMessage' && item.content.some(part => part.type === 'text' && part.deskContext !== undefined)) sent.set(`${place.turn}:${place.item}`, item)
  }
  if (!sent.size) return turns
  return turns.map((turn, t) => turn.items.some((_item, i) => sent.has(`${t}:${i}`)) ? { ...turn, items: turn.items.map((item, i) => {
    const source = sent.get(`${t}:${i}`)
    if (!source || source.type !== 'userMessage' || item.type !== 'userMessage' || item.content.some(part => part.type === 'text' && part.deskContext !== undefined)) return item
    return sentAround(item, source)
  }) } : turn)
}

/** Where each held person message sits in the replay: an in-order subsequence, or null if one is missing. */
function matchPeople(turns: readonly Turn[], held: Pick<Session, 'turns'>): Map<AgentItem, Place> | null {
  const flat: { item: AgentItem; place: Place }[] = []
  turns.forEach((turn, t) => turn.items.forEach((item, i) => flat.push({ item, place: { turn: t, item: i } })))
  const matches = new Map<AgentItem, Place>()
  let cursor = 0, summaries = summariesNamed(turns, held)
  const taken = new Set<number>()
  const nextNamed = () => flat.findIndex((one, i) => i >= cursor && !taken.has(i) && isNamedSummary(one.item))
  for (const turn of held.turns) for (const item of turn.items) {
    if (isNamedSummary(item)) taken.add(nextNamed())
    const key = personKey(item)
    if (key === null) continue
    let at = cursor
    while (at < flat.length && personKey(flat[at]!.item) !== key) at++
    if (at >= flat.length) {
      // Where the replay has the agent's own line in its place, it was never an ask.
      const named = summaries > 0 && isSavedSummary(item) ? nextNamed() : -1
      if (named < 0) return null
      summaries--; cursor = named + 1
      continue
    }
    matches.set(item, flat[at]!.place)
    cursor = at + 1
  }
  return matches
}

/**
 * The replay as the conversation's body, with what only the desk knows put
 * back. Null when the replay is missing a person message the desk holds.
 */
export function adoptNativeReplay(read: Session, held: Pick<Session, 'turns'>): Session | null {
  if (!read.itemsLoaded || read.partialHistory || read.turns.length === 0) return null
  const replayed = normalize(read, held)
  const matches = matchPeople(replayed, held)
  if (!matches) return null
  const turns = withSentContext(replayed, matches)
  const readIds = new Set(turns.flatMap(turn => turn.items.map(item => String(item.id))))
  // A line of the agent's own (what it went back to work for) is in both
  // records, and a replay numbered otherwise gives it another id, or its id to
  // another line. So one is matched by its words first: each the replay has
  // stands for one the desk holds, and only what is left is the desk's own.
  const lineOf = (item: AgentItem): string | null => item.type === 'notice' ? JSON.stringify([String(item.id), item.text]) : null
  const lines = (list: readonly Turn[]) => new Set(list.flatMap(turn => turn.items.flatMap(item => lineOf(item) ?? [])))
  const readLines = lines(turns), heldLines = lines(held.turns)
  const elsewhere = new Map<string, number>()
  for (const turn of turns) for (const item of turn.items) {
    if (item.type === 'notice' && !heldLines.has(lineOf(item)!)) elsewhere.set(item.text, (elsewhere.get(item.text) ?? 0) + 1)
  }
  const inReplay = (item: AgentItem): boolean => {
    if (item.type === 'notice' && (!item.kind || item.kind === 'agentBrief') && !readLines.has(lineOf(item)!)) {
      const left = elsewhere.get(item.text) ?? 0
      if (left > 0) { elsewhere.set(item.text, left - 1); return true }
    }
    return readIds.has(String(item.id))
  }
  const before = new Map<string, AgentItem[]>()
  const endOf = new Map<number, AgentItem[]>()
  const turnsAfter = new Map<number, Turn[]>()
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const group = map.get(key) ?? []; group.push(value); map.set(key, group) }
  const facts = new Map<number, Partial<Turn>>()
  const tail = turns.length - 1
  // The replay turn of the person message most recently passed in held order.
  let last: Place | undefined
  for (const turn of held.turns) {
    const people = turn.items.filter(item => personKey(item) !== null)
    if (isNoticeTurn(turn)) {
      // A host-made turn of notices stays a turn of its own, after the ask it followed.
      const rows = turn.items.filter(item => isHostRow(item) && !inReplay(item))
      if (rows.length) push(turnsAfter, last ? last.turn : -1, { ...turn, items: rows })
      continue
    }
    const first = people[0] ? matches.get(people[0]) : undefined
    let seenPerson = false
    for (const item of turn.items) {
      const place = matches.get(item)
      if (place) { last = place; seenPerson = true; continue }
      if (!isHostRow(item) || inReplay(item)) continue
      // Before the turn's first ask: it stays before that ask.
      if (!seenPerson && first) push(before, `${first.turn}:${first.item}`, item)
      // After an ask: at the end of the replay turn that ask is in.
      else if (last) push(endOf, last.turn, item)
      // No ask to place it by: kept, at the end of the body.
      else push(endOf, tail, item)
    }
    // Facts only the desk measured fill a turn that starts with the same ask.
    if (first && first.item === turns[first.turn]!.items.findIndex(item => personKey(item) !== null)) {
      const fresh = turns[first.turn]!
      facts.set(first.turn, {
        ...(turn.startedAt != null ? { startedAt: turn.startedAt } : {}),
        ...(fresh.completedAt == null && fresh.status !== 'inProgress' && turn.completedAt != null ? { completedAt: turn.completedAt } : {}),
        ...(fresh.durationMs == null && turn.durationMs != null ? { durationMs: turn.durationMs } : {}),
        ...(fresh.plan === undefined && turn.plan !== undefined ? { plan: turn.plan } : {}),
        ...(fresh.diff == null && turn.diff != null ? { diff: turn.diff } : {}),
      })
    }
  }
  const out: Turn[] = [...(turnsAfter.get(-1) ?? [])]
  turns.forEach((turn, t) => {
    const items = turn.items.flatMap((item, i) => [...(before.get(`${t}:${i}`) ?? []), item])
    items.push(...(endOf.get(t) ?? []))
    out.push({ ...turn, ...facts.get(t), items })
    out.push(...(turnsAfter.get(t) ?? []))
  })
  return { ...read, turns: out }
}
