import { isDeepStrictEqual } from 'node:util'
import { preserveDeskContext, splitContext, splitContextContent, type AgentItem, type Session, type Turn, type UserContent, type UserMessageItem } from '@harnessdesk/protocol'

/** Canonical JSON retains array order and ignores object property order. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, entry: unknown) => {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
  return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
})

/** Replay can omit or restamp observation timings without changing an item. */
const withoutItemTiming = (item: AgentItem) => {
  const { startedAt: _start, completedAt: _end, durationMs: _duration, ...content } = item as AgentItem & {
    startedAt?: number | null; completedAt?: number | null; durationMs?: number | null
  }
  return content
}

const contentOf = (item: AgentItem) => {
  const { id: _id, ...content } = withoutItemTiming(item)
  return content
}

/** All that a row holds, without its number and its times. */
export const itemContent = (item: AgentItem): string => canonical(contentOf(item))

/** The same words, however they are spaced: a copy saved by an earlier version can hold a message with its spacing closed up. */
const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim()

/**
 * What a message is known by in both records: the words in it, without the
 * context the desk or a plugin wrote around them. One record can hold that
 * context as part of the text and the other as blocks beside it, or not at
 * all. A message that is nothing but context is known by its blocks. A file
 * the person attached is one of the words: some agents keep it as a link.
 */
export const messageWords = (item: UserMessageItem): string =>
  wordsIn(splitContextContent(item.content.map(part => { const text = linkOf(part); return text === null ? part : { type: 'text', text, deskContext: { prefixLength: 0 } } })), item.context)

/** An attached file as an agent that has text only writes it down. */
export const linkOf = (part: UserContent): string | null =>
  part.type === 'mention' || part.type === 'skill' ? `[@${part.path.split('/').pop() || part.path}](file://${part.path})` : null

/** What makes two person messages the same one: their words, or without any their pictures. What a picture is called is the desk's own. */
export const messageKey = (item: UserMessageItem): string => {
  const words = messageWords(item)
  return words ? `t:${words}` : `c:${JSON.stringify(item.content.map(part => part.type === 'image' ? part.url : part))}`
}

/** The words of a notice, as `messageWords` gives them for the message it can come back as. */
export const noticeWords = (text: string): string => wordsIn(splitContext(text))

const wordsIn = ({ text, injections }: ReturnType<typeof splitContext>, beside: UserMessageItem['context'] = []): string =>
  spaced(text) || [...beside, ...injections].map(block => spaced(`${block.label}\n${block.text}`)).join('\n')

/** A sent notice can come back as the same words in the agent's user channel. */
export const isReplayOfNotice = (saved: AgentItem, replay: AgentItem): boolean =>
  saved.type === 'notice' && replay.type === 'userMessage' && replay.content.length > 0 &&
  replay.content.every(part => part.type === 'text' && !part.spans?.length && !part.deskContext) &&
  messageWords(replay) === noticeWords(saved.text)

const differenceKey = (item: AgentItem): string =>
  item.type === 'userMessage' ? (messageWords(item) ? messageKey(item) : `c:${item.content.map(part => part.type)}`) : canonical(item.type === 'toolCall' ? withoutItemTiming(item) : contentOf(item))

/** Match occurrences before counting differences, without exposing item values. */
export function replayDifferences(desk: readonly Turn[], replay: readonly Turn[]) {
  const saved = desk.flatMap(turn => turn.items), incoming = replay.flatMap(turn => turn.items)
  const deskItems: Partial<Record<AgentItem['type'], number>> = {}, replayItems: typeof deskItems = {}
  const byContent = new Map<string, number>()
  const keyed = incoming.map(item => ({ item, key: differenceKey(item) }))
  for (const { key } of keyed) byContent.set(key, (byContent.get(key) ?? 0) + 1)
  const take = (key: string): boolean => {
    const remaining = byContent.get(key) ?? 0
    if (!remaining) return false
    byContent.set(key, remaining - 1)
    return true
  }
  // Match actual person messages first, then look for echoed desk notices.
  for (const item of saved.filter(item => !take(differenceKey(item)))) {
    if (item.type === 'notice') {
      if (take(`t:${noticeWords(item.text)}`)) continue
      const echo = keyed.find(one => (byContent.get(one.key) ?? 0) > 0 && isReplayOfNotice(item, one.item))
      if (echo && take(echo.key)) continue
    }
    deskItems[item.type] = (deskItems[item.type] ?? 0) + 1
  }
  for (const { item, key } of keyed) if (take(key)) replayItems[item.type] = (replayItems[item.type] ?? 0) + 1
  return { deskTurns: desk.length, replayTurns: replay.length, deskItems, replayItems }
}

const comparableItem = (item: AgentItem): boolean =>
  item.type === 'userMessage' || item.type === 'assistantMessage' || (item.type === 'toolCall' && item.status === 'completed')

const replayKey = (item: AgentItem): string | null => !comparableItem(item) ? null :
  canonical(item.type === 'toolCall' ? withoutItemTiming(item) : contentOf(item))

/** An exact, unique correspondence is needed before moving host-only rows. */
export type ProseReplay = { readonly kind: 'ordinary'; readonly advanced?: boolean } | { readonly kind: 'ambiguous' } | { readonly kind: 'reconciled'; readonly session: Session; readonly replaceTurns?: boolean; readonly advanced?: boolean }

/** A running turn may grow, but an existing person item cannot change identity or content. */
export function conflictsWithRunningPrompt(read: Session, held: Pick<Session, 'turns'>, running: ReadonlySet<Turn['id']>): boolean {
  if (!read.itemsLoaded) return false
  const knownTurns = new Set(held.turns.map(turn => turn.id))
  const readTurns = new Map<Turn['id'], Turn>()
  const homes = new Map<AgentItem['id'], Turn['id'] | null>()
  let unknownPersonTurn = false
  for (const turn of read.turns) {
    if (running.has(turn.id) && readTurns.has(turn.id)) return true
    readTurns.set(turn.id, turn)
    for (const item of turn.items) {
      if (item.type === 'userMessage' && !knownTurns.has(turn.id)) unknownPersonTurn = true
      const prior = homes.get(item.id)
      homes.set(item.id, prior === undefined ? turn.id : prior === turn.id ? prior : null)
    }
  }
  for (const previous of held.turns) {
    if (!running.has(previous.id)) continue
    const people = previous.items.filter((item): item is Extract<AgentItem, { type: 'userMessage' }> => item.type === 'userMessage')
    if (!people.length) continue
    const ids = new Set(people.map(item => item.id))
    // A watched person item on another turn is never evidence that it moved.
    if ([...ids].some(id => homes.has(id) && homes.get(id) !== previous.id)) return true
    const turn = readTurns.get(previous.id)
    if (!turn) {
      // A previously unknown turn with person text may be the same active
      // turn under a regenerated ID. Do not fold it beside the watched one.
      if (unknownPersonTurn) return true
      continue
    }
    const normalized = preserveDeskContext(turn.items, previous.items)
    const incoming = new Map<AgentItem['id'], AgentItem>()
    const orderedPeople: AgentItem['id'][] = []
    for (const item of normalized) {
      if (ids.has(item.id) && incoming.has(item.id)) return true
      incoming.set(item.id, item)
      if (item.type === 'userMessage') orderedPeople.push(item.id)
    }
    if (orderedPeople.length && people.some((person, index) => orderedPeople[index] !== person.id)) return true
    for (const person of people) {
      const item = incoming.get(person.id)
      if (item && (item.type !== 'userMessage' || !isDeepStrictEqual(item.content, person.content))) return true
      if (!item && (normalized.some(entry => entry.type === 'userMessage') || normalized.length >= previous.items.length)) return true
    }
  }
  return false
}

/**
 * Whether the held copy has, inside a turn both name, work the replay gives a
 * turn of its own that opens with what the agent went back to work for. Such
 * a turn used to be replayed as more of the one before, and a copy saved then
 * still holds it there: merged by turn id, both copies would be shown.
 */
function ownTurnsWereFolded(read: Session, held: Pick<Session, 'turns'>): boolean {
  const heldIds = new Set(held.turns.map(turn => String(turn.id)))
  const own = read.turns.filter(turn => turn.items[0]?.type === 'notice' && !turn.items.some(item => item.type === 'userMessage') && !heldIds.has(String(turn.id)))
  if (!own.length) return false
  const textOf = (item: AgentItem): string | null => item.type === 'assistantMessage' && item.text.trim() ? item.text : null
  const ids = new Set(own.flatMap(turn => turn.items.map(item => String(item.id))))
  const texts = new Set(own.flatMap(turn => turn.items.map(textOf)))
  const freshById = new Map(read.turns.map(turn => [String(turn.id), turn]))
  return held.turns.some(turn => {
    const fresh = freshById.get(String(turn.id))
    if (!fresh) return false
    return turn.items.some(item => {
      const text = textOf(item)
      if (text === null) return ids.has(String(item.id))
      return texts.has(text) && !fresh.items.some(one => textOf(one) === text)
    })
  })
}

export function reconcileProseReplay(read: Session, held: Pick<Session, 'turns'>): ProseReplay {
  if (!read.itemsLoaded || read.partialHistory || !read.turns.length || !held.turns.length) return { kind: 'ordinary' }
  // Runtime replay may peel desk context from an otherwise identical person
  // message. Restore that provenance before comparing its actual content.
  const flattened = read.turns.flatMap(turn => turn.items)
  const restored = preserveDeskContext(flattened, held.turns.flatMap(turn => turn.items))
  let offset = 0
  const normalizedTurns = read.turns.map(turn => {
    const items = restored.slice(offset, offset + turn.items.length); offset += turn.items.length
    return { ...turn, items }
  })
  read = { ...read, turns: normalizedTurns }
  // A prior fold may already have restored host-only rows into the source
  // segmentation. A renumbered notice can also match at a unique turn opening.
  // Both matches still need the same boundary in the ordered replay.
  const hostRows = new Map<string, { item: AgentItem; position: number }>()
  const openings = new Map<number, AgentItem | null>()
  let position = 0
  for (const turn of held.turns) for (const [i, item] of turn.items.entries()) {
    if (comparableItem(item)) position++
    else if (item.type === 'notice' || item.type === 'publication' || item.type === 'carryOn') hostRows.set(String(item.id), { item, position })
    if (i === 0 && item.type === 'notice') openings.set(position, openings.has(position) ? null : item)
  }
  const encountered = new Set<string>()
  let readPosition = 0, invalidHostRow = false, shiftedCounter = false
  const withoutHostRows = read.turns.map(turn => ({ ...turn, items: turn.items.filter((item, i) => {
    const row = hostRows.get(String(item.id))
    const opening = i === 0 ? openings.get(readPosition) : null
    const matched = row?.position === readPosition && (isDeepStrictEqual(row.item, item) || isReplayOfNotice(row.item, item)) ? row.item :
      opening && (isReplayOfNotice(opening, item) || isDeepStrictEqual(contentOf(opening), contentOf(item))) ? opening : null
    if (matched && !encountered.has(String(matched.id))) {
      encountered.add(String(matched.id))
      shiftedCounter ||= matched.id !== item.id
      return false
    }
    // A split steer may wear the next brief's ID. Keep it in the sequence
    // proof so a different steer cannot pass by colliding with that notice.
    if (row && item.type === 'userMessage' && row.position !== readPosition) shiftedCounter = true
    else if (row) invalidHostRow = true
    if (comparableItem(item)) readPosition++
    return true
  }) }))
  if (encountered.size) read = { ...read, turns: withoutHostRows }
  // Stable identities and exact existing content prove an append without
  // changing the ordinary merge or requiring unique prompt text. Ignore only
  // the host-owned rows the runtime is not expected to replay.
  if (!invalidHostRow && !shiftedCounter && read.turns.length === held.turns.length) {
    const ids = new Set<string>(), turnIds = new Set<string>()
    let stable = true, advanced = false
    for (let i = 0; i < held.turns.length && stable; i++) {
      const old = held.turns[i]!, fresh = read.turns[i]!
      if (old.id !== fresh.id || turnIds.has(String(old.id))) { stable = false; break }
      turnIds.add(String(old.id))
      const oldItems = old.items.filter(item => item.type !== 'notice' && item.type !== 'publication' && item.type !== 'carryOn')
      const last = i === held.turns.length - 1
      if (fresh.items.length < oldItems.length || (!last && fresh.items.length !== oldItems.length)) { stable = false; break }
      for (let j = 0; j < oldItems.length; j++) {
        const item = oldItems[j]!, id = String(item.id)
        const incoming = fresh.items[j]
        if (ids.has(id) || !incoming || !isDeepStrictEqual(withoutItemTiming(item), withoutItemTiming(incoming))) { stable = false; break }
        ids.add(id)
      }
      if (!stable) break
      for (const item of fresh.items.slice(oldItems.length)) {
        const id = String(item.id)
        if (ids.has(id) || hostRows.has(id)) { stable = false; break }
        ids.add(id); advanced = true
      }
    }
    if (stable && advanced) return { kind: 'ordinary', advanced: true }
  }
  const users = (turn: Turn) => turn.items.filter((item): item is Extract<AgentItem, { type: 'userMessage' }> => item.type === 'userMessage' && item.content.length > 0)
  const heldById = new Map(held.turns.map(turn => [String(turn.id), turn]))
  // Counter reuse is relevant only when both turns name a person message.
  const conflict = read.turns.some(turn => {
    const prior = heldById.get(String(turn.id)); if (!prior) return false
    const a = users(turn), b = users(prior)
    return a.length > 0 && b.length > 0 && !isDeepStrictEqual(a.map(item => [item.id, item.content]), b.map(item => [item.id, item.content]))
  })
  // Replays may also replace every turn id. A matching person message on a
  // different counter is evidence of possible resegmentation, not a match by
  // text: the exact, unique whole-history check below still has to succeed.
  const homes = new Map<string, { turn: Turn['id']; item: AgentItem['id']; multiple: boolean }>()
  const identities = new Map<string, string | null>()
  for (const turn of held.turns) for (const item of users(turn)) {
    const k = canonical(item.content), prior = homes.get(k)
    homes.set(k, prior ? { ...prior, multiple: true } : { turn: turn.id, item: item.id, multiple: false })
    const identity = canonical([turn.id, item.id])
    identities.set(identity, identities.has(identity) ? null : k)
  }
  const moved = read.turns.some(turn => users(turn).some(item => {
    const k = canonical(item.content)
    // A repeated sentence is harmless when its exact turn and item identity
    // still carries the same content. A changed identity needs more proof.
    if (identities.get(canonical([turn.id, item.id])) === k) return false
    const prior = homes.get(k)
    return !!prior && (prior.multiple || prior.turn !== turn.id || prior.item !== item.id)
  }))
  if (!conflict && !moved && !shiftedCounter && !ownTurnsWereFolded(read, held)) return { kind: 'ordinary' }
  if (invalidHostRow) return { kind: 'ambiguous' }
  const oldItems = held.turns.flatMap(turn => turn.items), newItems = read.turns.flatMap(turn => turn.items)
  const oldSequence = oldItems.flatMap(item => { const value = replayKey(item); return value === null ? [] : [value] })
  const newSequence = newItems.flatMap(item => { const value = replayKey(item); return value === null ? [] : [value] })
  const userKeys = oldItems.flatMap(item => item.type === 'userMessage' ? [replayKey(item)!] : [])
  if (!oldSequence.length || newSequence.length < oldSequence.length || !isDeepStrictEqual(oldSequence, newSequence.slice(0, oldSequence.length)) || new Set(userKeys).size !== userKeys.length) return { kind: 'ambiguous' }
  // A repeated answer in one exchange cannot prove which occurrence owns a
  // saved-only row. Equal answers under distinct unique prompts are safe.
  let seen = new Set<string>(), duplicate = false, savedOnly = false
  for (const item of [...oldItems, { type: 'userMessage' } as AgentItem]) {
    if (item.type === 'userMessage') {
      if (duplicate && savedOnly) return { kind: 'ambiguous' }
      seen = new Set(); duplicate = false; savedOnly = false
    } else {
      const k = replayKey(item)
      if (k === null) savedOnly ||= !encountered.has(String(item.id))
      else if (seen.has(k)) duplicate = true
      else seen.add(k)
    }
  }
  // Preserve the host-observed grouping and all its timings and host-owned
  // rows when the replay proves the exact same order and content, including
  // completed calls under their stable tool IDs. Other work stays protected.
  if (oldItems.some(item => !comparableItem(item) && item.type !== 'notice' && item.type !== 'publication' && item.type !== 'carryOn')) return { kind: 'ambiguous' }
  // The source may put newer work in the last matched turn. In that case
  // retain its entire segmentation rather than assigning its facts to a
  // guessed split.
  let count = 0, boundary = -1, interior = false
  for (let i = 0; i < read.turns.length; i++) {
    const next = count + read.turns[i]!.items.length
    if (next >= oldSequence.length) { boundary = i + 1; interior = next > oldSequence.length; break }
    count = next
  }
  if (boundary < 0) return { kind: 'ambiguous' }
  const prefix = read.turns.slice(0, boundary), tail = read.turns.slice(boundary)
  if (prefix.flatMap(turn => turn.items).slice(0, oldSequence.length).some(item => !comparableItem(item))) return { kind: 'ambiguous' }
  const tailTurnIds = new Set(tail.map(turn => String(turn.id)))
  const heldItemIds = new Set(oldItems.map(item => String(item.id)))
  if (newItems.slice(oldSequence.length).some(item => heldItemIds.has(String(item.id)))) return { kind: 'ambiguous' }
  const ranges = (turns: readonly Turn[]) => {
    let n = 0
    return turns.map(turn => { const start = n; n += turn.items.filter(comparableItem).length; return [start, n] as const })
  }
  const oldRanges = ranges(held.turns), newRanges = ranges(prefix)
  const rangeKey = ([a, b]: readonly [number, number]) => `${a}:${b}`
  const oldRangeKeys = new Set(oldRanges.map(rangeKey))
  const newRangeIndices = new Map(newRanges.map((range, index) => [rangeKey(range), index]))
  const splitHasFacts = prefix.some((turn, i) => !oldRangeKeys.has(rangeKey(newRanges[i]!)) &&
    (turn.status !== 'completed' || turn.durationMs != null || turn.completedAt != null || turn.plan !== undefined || turn.diff != null))
  const sourceLayout = interior || splitHasFacts || held.turns.some(turn => tailTurnIds.has(String(turn.id)))
  if (sourceLayout) {
    // Preserve source segmentation and its facts when a split has its own
    // measurements. Place host rows at the matched item boundary.
    const hostAt = new Map<number, AgentItem[]>()
    let at = 0
    for (const item of oldItems) {
      if (comparableItem(item)) at++
      else { const group = hostAt.get(at) ?? []; group.push(item); hostAt.set(at, group) }
    }
    const sourceIds = new Set(newItems.map(item => String(item.id)))
    if ([...hostAt.values()].some(group => group.some(item => sourceIds.has(String(item.id))))) return { kind: 'ambiguous' }
    let pos = 0
    // Waits are the desk's alone. They go to the replay turn that holds the whole of the turn they were heard in;
    // where the replay splits it, nothing says which part waited, and neither claims it.
    const waited = prefix.map((_, index) => held.turns.reduce<Turn['connectionGaps']>((gaps, old, i) => {
      const [from, to] = oldRanges[i]!, [start, end] = newRanges[index]!
      return old.connectionGaps && to > from && start === from && end >= to ? old.connectionGaps : gaps
    }, undefined))
    const turns = prefix.map((turn, index) => ({ ...turn, ...(waited[index] ? { connectionGaps: waited[index] } : {}), items: [
      ...(index === 0 ? hostAt.get(0) ?? [] : []),
      ...turn.items.flatMap(item => { pos++; return [item, ...(hostAt.get(pos) ?? [])] }),
    ] }))
    return { kind: 'reconciled', session: { ...read, turns: [...turns, ...tail] }, replaceTurns: true, advanced: newItems.length > oldSequence.length }
  }
  const turns = held.turns.map((turn, i) => {
    const range = oldRanges[i]!, j = newRangeIndices.get(rangeKey(range))
    if (j === undefined) return turn
    const fresh = prefix[j]!
    return { ...turn, status: fresh.status, error: fresh.error,
      completedAt: fresh.completedAt ?? (fresh.status === 'inProgress' ? fresh.completedAt : turn.completedAt), durationMs: fresh.durationMs ?? turn.durationMs,
      plan: fresh.plan ?? turn.plan, diff: fresh.diff ?? turn.diff }
  })
  return { kind: 'reconciled', session: { ...read, turns: [...turns, ...tail] }, advanced: newItems.length > oldSequence.length }
}
