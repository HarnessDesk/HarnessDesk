import { isNoticeTurn, preserveDeskContext, preserveNoticeItems, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'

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

/** The words of a person message, as both records name the same ask. */
const personKey = (item: AgentItem): string | null => {
  if (item.type !== 'userMessage' || item.content.length === 0) return null
  const text = item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim()
  return text ? `t:${text}` : `c:${JSON.stringify(item.content)}`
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
  return people.every(item => said.has(personKey(item)))
}

/** Restore desk provenance and notice classification before comparing words. */
function normalize(read: Session, held: Pick<Session, 'turns'>): readonly Turn[] {
  const stored = held.turns.flatMap(turn => turn.items)
  const flat = preserveNoticeItems(preserveDeskContext(read.turns.flatMap(turn => turn.items), stored), stored)
  let offset = 0
  return read.turns.map(turn => {
    const items = flat.slice(offset, offset + turn.items.length); offset += turn.items.length
    return items.length === turn.items.length && items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items }
  })
}

/** Where each held person message sits in the replay: an in-order subsequence, or null if one is missing. */
function matchPeople(turns: readonly Turn[], held: Pick<Session, 'turns'>): Map<AgentItem, Place> | null {
  const flat: { item: AgentItem; place: Place }[] = []
  turns.forEach((turn, t) => turn.items.forEach((item, i) => flat.push({ item, place: { turn: t, item: i } })))
  const matches = new Map<AgentItem, Place>()
  let cursor = 0
  for (const turn of held.turns) for (const item of turn.items) {
    const key = personKey(item)
    if (key === null) continue
    while (cursor < flat.length && personKey(flat[cursor]!.item) !== key) cursor++
    if (cursor >= flat.length) return null
    matches.set(item, flat[cursor]!.place)
    cursor++
  }
  return matches
}

/**
 * The replay as the conversation's body, with what only the desk knows put
 * back. Null when the replay is missing a person message the desk holds.
 */
export function adoptNativeReplay(read: Session, held: Pick<Session, 'turns'>): Session | null {
  if (!read.itemsLoaded || read.partialHistory || read.turns.length === 0) return null
  const turns = normalize(read, held)
  const matches = matchPeople(turns, held)
  if (!matches) return null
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
    if (item.type === 'notice' && !item.kind && !readLines.has(lineOf(item)!)) {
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
