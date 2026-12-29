import { isDeepStrictEqual } from 'node:util'
import { COMPACTION_NOTICE, isCompactionSummary, isNoticeTurn, preserveDeskContext, preserveNoticeItems, splitContextContent, typedUserText, withDeskContextFrom, type AgentItem, type ItemId, type Session, type Turn, type UserMessageItem } from '@harnessdesk/protocol'
import { isCutOff } from './cut-turn.js'
import { linkOf, messageKey, messageWords, noticeWords } from './reconcile-prose.js'
import { cutOverlay } from './transcripts.js'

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
 * body, and a person message the replay is missing stays where it stood, with
 * what followed it, as a turn of the desk's own.
 */

/**
 * What the chat says, once, where the desk's copy stands beside an agent's
 * record that cannot be joined with it.
 */
export const HISTORY_DIFFERS = {
  id: 'history-differs' as ItemId, kind: 'conversation:history-differs',
  message: 'The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.',
} as const

/**
 * Whether `held` has every row of `body`: the one in its place, however it has
 * grown since, or one that says the same under another ID.
 */
export function holdsRows(held: Pick<Session, 'turns'>, body: Pick<Session, 'turns'>): boolean {
  const says = (item: AgentItem): string => item.type === 'userMessage' ? `you ${personKey(item)}` : item.type === 'assistantMessage' || item.type === 'notice' ? `${item.type} ${item.text.trim()}` : `${item.type} ${item.id}`
  const rows = new Map(held.turns.flatMap(turn => turn.items.map(item => [`${turn.id}\u0000${item.id}`, item] as const)))
  const said = new Set([...rows.values()].map(says))
  return body.turns.every(turn => turn.items.every(item => {
    const row = rows.get(`${turn.id}\u0000${item.id}`)
    return (row?.type === item.type && personKey(row) === personKey(item)) || said.has(says(item))
  }))
}

/** A message the desk sent for the person: a standing order, a handover. */
const isOrder = (item: AgentItem): item is Extract<AgentItem, { type: 'notice' }> => item.type === 'notice' && item.kind === 'agentBrief'

const isHostRow = (item: AgentItem): boolean => item.type === 'notice' || item.type === 'publication' || item.type === 'carryOn'

/**
 * The words of a person message, as both records name the same ask. The
 * context around them is not compared: the desk sends it as part of the text,
 * and a replay numbered otherwise hands it back as blocks beside the words.
 */
const personKey = (item: AgentItem): string | null => {
  return item.type !== 'userMessage' || (item.content.length === 0 && !item.context?.length) ? null : messageKey(item)
}

const picturesOf = (item: AgentItem): readonly string[] =>
  item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'image' ? [part.url] : part.type === 'localImage' ? [part.path] : []) : []

/**
 * Whether two messages show the same picture, or none. It tells the same words
 * about two pictures apart, but other bytes alone prove nothing: an agent can
 * keep a large picture smaller than it was sent.
 */
const samePictures = (a: AgentItem, b: AgentItem): boolean => {
  const mine = picturesOf(a), theirs = picturesOf(b)
  return mine.length === 0 ? theirs.length === 0 : mine.some(url => theirs.includes(url))
}

/** An agent's summary of its own compacted history, saved as if the person had typed it: earlier replays did not name it. */
const isSavedSummary = (item: AgentItem): boolean => item.type === 'userMessage' && isCompactionSummary(messageWords(item)) && /ran out of context|\bsummary:/i.test(messageWords(item))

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

/**
 * Whether a complete record has to be joined with the desk's copy although
 * nothing in it disagrees: it lacks a message the desk holds, or tells one
 * with less than was sent, names a summary the desk shows as an ask, or lacks
 * an order.
 */
export function needsJoining(read: Session, held: Pick<Session, 'turns'>): boolean {
  if (!read.itemsLoaded || read.partialHistory || read.turns.length === 0) return false
  if (summaryWasAnAsk(read, held) || lacksAnOrder(read, held)) return true
  const turns = normalize(read, held), matches = matchPeople(turns, held)
  return matches === null || ownWords(withSentContext(turns, matches), matches).size > 0
}

/**
 * Whether the replay does not tell every order the desk sent word for word: it
 * never got one, or tells it in other words. As the body by itself it would drop
 * the first and show the second as the person's.
 */
function lacksAnOrder(read: Session, held: Pick<Session, 'turns'>): boolean {
  const rows = held.turns.flatMap(turn => turn.items)
  if (!rows.some(isOrder)) return false
  const told = new Map<string, number>()
  const count = (words: string, by: number): number => { const n = (told.get(words) ?? 0) + by; told.set(words, n); return n }
  for (const turn of read.turns) for (const item of turn.items) { const words = wordsOf(item); if (words) count(words, 1) }
  // The person's own come first: what is left of the same words can be an order.
  for (const item of rows) if (item.type === 'userMessage') count(messageWords(item), -1)
  return rows.some(item => isOrder(item) && count(noticeWords(item.text), -1) < 0)
}

/** Whether the desk's copy shows such a summary as an ask where the replay names it. */
function summaryWasAnAsk(read: Session, held: Pick<Session, 'turns'>): boolean {
  const summaries = held.turns.flatMap(turn => turn.items.filter(isSavedSummary))
  if (!summaries.length || summariesNamed(read.turns, held) === 0) return false
  const said = new Set(read.turns.flatMap(turn => turn.items.map(personKey)))
  return summaries.some(item => !said.has(personKey(item)))
}

type Place = { readonly turn: number; readonly item: number }

/**
 * Whether every person message in each of `bodies`, as often as it stands
 * there, and each of `loose` (items whose order is not known, such as what a
 * quarantine captured) is in `read`: the held view and any unsaved bodies the
 * store still has for this conversation must all be covered.
 */
export function replayCoversPeople(read: Session, bodies: readonly Pick<Session, 'turns'>[], loose: readonly AgentItem[] = []): boolean {
  const covers = (items: readonly AgentItem[], summaries: number, once: boolean): boolean => {
    const people = items.filter(item => personKey(item) !== null)
    if (!people.length) return true
    const told = new Map<string, number>()
    for (const turn of normalize(read, { turns: [{ id: read.turns[0]?.id ?? ('' as Turn['id']), status: 'completed', items: people }] })) for (const item of turn.items) {
      const key = personKey(item)
      if (key !== null) told.set(key, (told.get(key) ?? 0) + 1)
    }
    const missing = new Map<string, AgentItem>()
    let short = 0
    for (const item of people) {
      const key = personKey(item)!, left = told.get(key) ?? 0
      if (left > 0) { if (!once) told.set(key, left - 1); continue }
      if (!missing.has(key) || !once) short++
      missing.set(key, item)
    }
    return short <= summaries && [...missing.values()].every(isSavedSummary)
  }
  const named = bodies.map(body => summariesNamed(read.turns, body))
  return bodies.every((body, i) => covers(body.turns.flatMap(turn => turn.items), named[i]!, false)) && covers(loose, Math.min(...named), true)
}

/** The words of a message to the agent, whoever is shown as its writer, without what is changed on the way. */
const wordsOf = (item: AgentItem): string | null => item.type === 'notice' ? noticeWords(item.text) : item.type === 'userMessage' ? messageWords(item) : null
const plainWords = (item: AgentItem): string | null => { const words = wordsOf(item); return words === null ? null : withoutShape(words) }

/** Text without what is changed on the way: the shape of its quotes, the three dots, and spacing. Every other mark can be its meaning. */
const withoutShape = (words: string): string =>
  words.normalize('NFC').replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e\u201f]/g, '"').replaceAll('\u2026', '...').replace(/[\s\p{Cf}]/gu, '')

/**
 * A standing order the desk sent, told again in the person's seat. The words
 * decide which one it is: a replay that counts one turn more or less than the
 * desk (a stop is a turn of its own there) gives an order's id to the next one.
 * Each line the desk holds stands for one in the replay, the person's own among
 * them, so the same words typed by the person stay theirs: by id where every
 * line of these words still has its own, else by the work under it, else in order.
 */
function restoreOrders(items: readonly AgentItem[], stored: readonly AgentItem[]): readonly AgentItem[] {
  if (!stored.some(item => item.type === 'notice')) return items
  const lines = new Map<string, AgentItem[]>()
  for (const item of stored) {
    const words = plainWords(item)
    if (!words) continue
    const same = lines.get(words)
    if (same) same.push(item); else lines.set(words, [item])
  }
  const wordsById = new Map(items.map(item => [String(item.id), plainWords(item)]))
  const numbered = new Set([...lines].filter(([words, same]) => same.every(line => wordsById.get(String(line.id)) === words)).map(([words]) => words))
  const told = new Set<AgentItem>(), placeOf = new Map(stored.map((item, i) => [item, i]))
  /** Which of the lines with the same words has the same work under it. */
  const byWork = (same: readonly AgentItem[], i: number): number => {
    if (same.length < 2) return 0
    const { steps, first } = workUnder(items, i)
    return Math.max(0, same.findIndex(line => { const mine = workUnder(stored, placeOf.get(line)!); return first ? mine.first === first : [...mine.steps].some(id => steps.has(id)) }))
  }
  const next = items.map((item, i) => {
    const words = plainWords(item), same = words ? lines.get(words) : undefined
    if (!words || !same?.length) return item
    const at = numbered.has(words) ? same.findIndex(line => line.id === item.id) : byWork(same, i)
    const line = same[at]
    if (!line) return item
    if (item.type === 'userMessage' && line.type === 'notice' && !item.content.every(part => part.type === 'text' && !part.spans?.length && !part.deskContext)) return item
    same.splice(at, 1)
    told.add(line)
    return item.type === 'userMessage' && line.type === 'notice' ? { ...line, id: item.id } : item
  })
  // One told in other words is known by the work the agent did for it. Its
  // number alone says nothing: one the agent never got leaves it to the next ask.
  const ranFor = new Map<string, number>(), at = new Map(items.map((item, i) => [String(item.id), i]))
  const free = (i: number | undefined): i is number => i !== undefined && items[i]!.type === 'userMessage' && next[i] === items[i] && !lines.get(plainWords(items[i]!) ?? '')?.length
  if (stored.some(item => isOrder(item) && !told.has(item))) items.forEach((item, i) => { if (item.type === 'userMessage') for (const id of workUnder(items, i).steps) ranFor.set(id, i) })
  stored.forEach((item, i) => {
    if (!isOrder(item) || told.has(item)) return
    const { steps, first } = workUnder(stored, i), same = at.get(String(item.id))
    const there = [...steps].map(id => ranFor.get(id)).find(free) ?? (first && free(same) && workUnder(items, same).first === first ? same : undefined)
    if (there === undefined) return
    next[there] = { ...item, id: items[there]!.id }
    told.add(item)
  })
  return preserveNoticeItems(next, stored.filter(item => !told.has(item) && !isOrder(item)))
}

/** What the agent did for the message at `at`: its steps, and the first thing it said, up to the next message. */
function workUnder(items: readonly AgentItem[], at: number): { readonly steps: ReadonlySet<string>; readonly first: string } {
  const steps = new Set<string>()
  let first = ''
  for (let i = at + 1; i < items.length; i++) {
    const item = items[i]!
    if (item.type === 'userMessage' || isOrder(item)) break
    if (isStep(item)) steps.add(String(item.id))
    else if (item.type === 'assistantMessage') first ||= item.text.trim()
  }
  return { steps, first }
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

/** The words the agent has for an ask, without the links that stand for the files the desk holds beside them. */
const typedWithoutFiles = (item: UserMessageItem, source: UserMessageItem): string =>
  source.content.reduce((said, part) => {
    const link = linkOf(part), at = link === null ? -1 : said.indexOf(link)
    if (at < 0) return said
    const end = at + link!.length
    return said[end] === '\n' ? said.slice(0, at) + said.slice(end + 1) : said.slice(0, said[at - 1] === '\n' ? at - 1 : at) + said.slice(end)
  }, typedUserText(item.content))

/**
 * Whether the agent's words for an ask are the ones to show: other words, or
 * the same with spacing the desk's copy lost. An earlier replay closed some up
 * and nothing ever adds any, so the wider copy is as it was typed.
 */
const saysMore = (said: string, source: UserMessageItem): boolean => {
  const held = typedUserText(source.content), indent = (text: string): number => text.length - text.trimStart().length
  return held.replace(/\s/g, '') !== said.replace(/\s/g, '') || said.trim().length > held.trim().length || indent(said) > indent(held)
}

/** The context the desk sent around an ask, with the words as the agent has them: an earlier copy can hold them with their spacing closed up. */
function sentAround(item: UserMessageItem, source: UserMessageItem): UserMessageItem {
  const kept = withDeskContextFrom(item, source), said = typedWithoutFiles(item, source)
  if (!saysMore(said, source)) return kept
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

/** The asks the replay tells in other words, with less spacing, or with their files and pictures told otherwise, by their place in it. */
function ownWords(turns: readonly Turn[], matches: ReadonlyMap<AgentItem, Place>): ReadonlyMap<string, UserMessageItem> {
  const own = new Map<string, UserMessageItem>()
  for (const [item, place] of matches) {
    const told = turns[place.turn]!.items[place.item]!
    if (item.type !== 'userMessage' || told.type !== 'userMessage' || isDeepStrictEqual(told.content, item.content)) continue
    // A copy that lacks a picture the replay has is not the whole one.
    if (personKey(told) !== personKey(item) || (picturesOf(told).length <= picturesOf(item).length && !saysMore(typedWithoutFiles(told, item), item))) own.set(`${place.turn}:${place.item}`, item)
  }
  return own
}

/** Shows those as the person wrote them. */
function inOwnWords(turns: readonly Turn[], matches: ReadonlyMap<AgentItem, Place>): readonly Turn[] {
  const own = ownWords(turns, matches)
  if (!own.size) return turns
  return turns.map((turn, t) => ({ ...turn, items: turn.items.map((item, i) => {
    const written = own.get(`${t}:${i}`)
    if (!written) return item
    // Context the agent's side keeps beside the words stays, unless the desk's copy tells its own.
    const beside = item.type === 'userMessage' && item.context?.length && !written.context?.length && !splitContextContent(written.content).injections.length ? { context: item.context } : {}
    return { ...written, ...beside, id: item.id }
  }) }))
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
    while (at < flat.length && (personKey(flat[at]!.item) !== key || !samePictures(item, flat[at]!.item))) at++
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

/** A person message and what followed it in its turn, up to the next one. */
type Ask = { readonly item: AgentItem; readonly place: Place; readonly after: readonly AgentItem[] }

const asksOf = (turns: readonly Turn[]): Ask[] => turns.flatMap((turn, t) => {
  const at = turn.items.flatMap((item, i) => personKey(item) === null ? [] : [i])
  return at.map((i, n) => ({ item: turn.items[i]!, place: { turn: t, item: i }, after: turn.items.slice(i + 1, at[n + 1] ?? turn.items.length) }))
})

const isStep = (item: AgentItem): boolean => item.type === 'command' || item.type === 'toolCall' || item.type === 'fileChange' || item.type === 'subagent'

/** From how many characters on an answer is the agent's work on one ask. Shorter ones, a limit or an error, are given to any. */
const LONG_ANSWER = 200

/** A tag an agent adds itself, opened. No `<` inside it, so a text full of half-written ones is read once. */
const OPENED_TAG = /<(system-reminder|task-notification|command-(?:name|message|args)|local-command-(?:stdout|stderr|caveat))(?:\s[^<>]*)?>/g

/**
 * The words that are left of a question where an agent takes a tag typed in it
 * for one of its own: without what stands between a pair of them, and, where a
 * block of its own followed, without all from an open one on. It walks the
 * words once: a tag that is not closed is looked for no second time.
 */
const asCut = (words: string): string => {
  const open = new Set<string>()
  let left = '', from = 0
  for (const { 0: tag, 1: name, index } of words.matchAll(OPENED_TAG)) {
    if (index < from || open.has(name!)) continue
    const close = `</${name}>`, end = words.indexOf(close, index + tag.length)
    if (end < 0) { open.add(name!); continue }
    left += words.slice(from, index)
    from = end + close.length
  }
  left += words.slice(from)
  const cut = left.search(OPENED_TAG)
  return cut < 0 ? left : left.slice(0, cut)
}

/** What tells one ask from another: its words, what the agent said after it, and the steps it ran. */
const told = (ask: Ask) => {
  const said = ask.after.flatMap(item => item.type === 'assistantMessage' && item.text.trim() ? [item.text.trim()] : [])
  const words = wordsOf(ask.item) ?? '', cut = asCut(words)
  return { key: personKey(ask.item), plain: withoutShape(words), cut: cut === words ? '' : withoutShape(cut), first: said[0] ?? '', said: said.join('\n'), steps: new Set(ask.after.filter(isStep).map(item => String(item.id))) }
}

/** The places of each value, in order. */
const placesOf = <T>(list: readonly T[], keysOf: (one: T) => Iterable<string>): ReadonlyMap<string, readonly number[]> => {
  const places = new Map<string, number[]>()
  list.forEach((one, i) => { for (const key of keysOf(one)) { const at = places.get(key); if (at) at.push(i); else places.set(key, [i]) } })
  return places
}

/** The most asks compared pair by pair; past it the caller keeps the desk's copy. */
const PAIR_LIMIT = 9_000_000

/**
 * Pairs the asks of both records in order, as many as can be, and names those
 * only the desk holds (`lone`), and where the record has the desk's lines for a
 * summary (`named`). Null where there are too many to compare.
 */
function pairAsks(turns: readonly Turn[], held: Pick<Session, 'turns'>): { matches: Map<AgentItem, Place>; lone: Set<AgentItem>; named: Map<AgentItem, Place> } | null {
  const strict = matchPeople(turns, held), named = new Map<AgentItem, Place>()
  const theirs = asksOf(turns), ours = asksOf(held.turns)
  // Where the record has the same words more often than the desk, the first of them need not be the one: the work after it says.
  if (strict) {
    const spare = new Map<string | null, number>()
    for (const [list, by] of [[theirs, 1], [ours, -1]] as const) for (const { item } of list) spare.set(personKey(item), (spare.get(personKey(item)) ?? 0) + by)
    if (!ours.some(({ item }) => (spare.get(personKey(item)) ?? 0) > 0)) return { matches: strict, lone: new Set(), named }
  }
  const matches = new Map<AgentItem, Place>()
  /** For each of ours, the index of its pair in theirs. */
  const pair = new Array<number>(ours.length).fill(-1), taken = new Set<number>()
  const join = (o: number, n: number) => { pair[o] = n; taken.add(n); matches.set(ours[o]!.item, theirs[n]!.place) }
  const our = ours.map(told), their = theirs.map(told)
  // Numbers for the words: they are compared many times.
  const numbers = new Map<string | null, number>()
  const numberOf = ({ key }: { key: string | null }): number => { const known = numbers.get(key) ?? numbers.size; numbers.set(key, known); return known }
  const ourKeys = our.map(numberOf), theirKeys = their.map(numberOf)
  const ranBy = placesOf(their, one => one.steps)
  const sameWork = our.map(one => new Set([...one.steps].flatMap(id => ranBy.get(id) ?? [])))
  // Where the pictures differ, the answer says whether one was only kept
  // smaller: the same one, or as much of it as either has. With no answer at
  // one of the two, only the number they share does.
  const fitting = (o: number, n: number) => {
    if (samePictures(ours[o]!.item, theirs[n]!.item) || sameWork[o]!.has(n)) return true
    const mine = our[o]!.said, other = their[n]!.said
    return mine && other ? mine.startsWith(other) || other.startsWith(mine) : ours[o]!.item.id === theirs[n]!.item.id
  }
  const same = (o: number, n: number) => ourKeys[o] === theirKeys[n] && fitting(o, n)
  // The same few words can be written many times: the same work after them, or the same picture, says which one it is.
  const answered = (o: number, n: number) => {
    const one = our[o]!, other = their[n]!
    return one.first === other.first && (one.first !== '' || one.steps.size === other.steps.size) || sameWork[o]!.has(n)
  }
  const proven = (o: number, n: number) => answered(o, n) && samePictures(ours[o]!.item, theirs[n]!.item)
  let start = 0, a = ours.length, b = theirs.length
  while (start < a && start < b && same(start, start) && proven(start, start)) { join(start, start); start++ }
  while (a > start && b > start && same(a - 1, b - 1) && proven(a - 1, b - 1)) join(--a, --b)
  const width = b - start + 1
  if ((a - start) * (b - start) > PAIR_LIMIT) return strict && { matches: strict, lone: new Set(), named }
  // The longest run of asks both records have, in the same order, and of those the one with most of the same work.
  const longest = new Float64Array((a - start + 1) * width)
  const worth = (o: number, n: number) => same(o, n) ? PAIR_LIMIT + Number(answered(o, n)) + Number(samePictures(ours[o]!.item, theirs[n]!.item)) : 0
  for (let o = a - 1; o >= start; o--) for (let n = b - 1; n >= start; n--) {
    const at = (o - start) * width + n - start, one = worth(o, n)
    longest[at] = Math.max(one && longest[at + width + 1]! + one, longest[at + width]!, longest[at + 1]!)
  }
  for (let o = start, n = start; o < a && n < b;) {
    const at = (o - start) * width + n - start, one = worth(o, n)
    if (one && longest[at] === longest[at + width + 1]! + one) join(o++, n++)
    else if (longest[at] === longest[at + width]!) o++
    else n++
  }
  if (strict) return { matches: matches.size < strict.size ? strict : matches, lone: new Set(), named }
  // Between two asks both have, the desk's lines for a summary are the
  // record's, in order. One it shows as an ask is taken for one of them only
  // where the record names more of them than the desk does.
  const lines = turns.flatMap((turn, t) => turn.items.flatMap((item, i): Place[] => isNamedSummary(item) ? [{ turn: t, item: i }] : []))
  const past = (place: Place, ask: Ask | undefined) => ask !== undefined && (place.turn > ask.place.turn || (place.turn === ask.place.turn && place.item > ask.place.item))
  let from = -1, gap: AgentItem[] = []
  const settle = (to: number) => {
    const before = theirs[pair[from]!], next = theirs[pair[to]!]
    const places = gap.length ? lines.filter(place => (!before || past(place, before)) && !past(place, next)) : []
    let more = places.length - gap.filter(isNamedSummary).length, at = 0
    for (const item of gap) if (at < places.length && (isNamedSummary(item) || more-- > 0)) named.set(item, places[at++]!)
    from = to; gap = []
  }
  let passed = 0
  for (const turn of held.turns) for (const item of turn.items) {
    const o = personKey(item) === null ? -1 : passed++
    if (o !== -1 && pair[o] !== -1) settle(o)
    else if (isNamedSummary(item) || (o !== -1 && isSavedSummary(item))) gap.push(item)
  }
  settle(ours.length)
  // What is left on both sides can still be one turn told in two ways: the
  // agent ran the same step for it, only quotes and spacing differ, it gave the
  // same long answer, which can have grown since, or the same answer to words
  // that end where a tag was typed: an agent that adds blocks of its own in such
  // tags can take what follows for one.
  const lone = new Set<AgentItem>()
  const nextOf = new Array<number>(ours.length).fill(theirs.length)
  for (let o = ours.length - 2; o >= 0; o--) nextOf[o] = pair[o + 1] === -1 ? nextOf[o + 1]! : pair[o + 1]!
  const plainAt = placesOf(their, one => [one.plain]), firstAt = placesOf(their, one => [one.first]), keyAt = placesOf(theirKeys, key => [String(key)])
  let before = -1
  ours.forEach((one, o) => {
    if (pair[o] !== -1) { before = pair[o]!; return }
    if (named.has(one.item)) return
    const next = nextOf[o]!, { said, first, plain, cut } = our[o]!
    const free = (places: Iterable<number> | undefined, fits: (n: number) => boolean = () => true): number | undefined => {
      for (const n of places ?? []) if (!taken.has(n) && fits(n)) return n
      return undefined
    }
    const between = (n: number) => n > before && n < next
    const twin = free([...sameWork[o]!].sort((x, y) => x - y))
      ?? (plain ? free(plainAt.get(plain), n => between(n) && fitting(o, n)) : undefined)
      ?? (said.length >= LONG_ANSWER ? free(firstAt.get(first), n => between(n) && (their[n]!.said === said || their[n]!.said.startsWith(`${said}\n`))) : undefined)
      ?? (!plain && picturesOf(one.item).length ? free(plainAt.get(''), n => between(n) && picturesOf(theirs[n]!.item).length === picturesOf(one.item).length && fitting(o, n)) : undefined)
      ?? (cut && said ? free(plainAt.get(cut), n => between(n) && said === their[n]!.said) : undefined)
      ?? free(keyAt.get(String(ourKeys[o])), n => said === their[n]!.said)
    if (twin === undefined) lone.add(one.item); else join(o, twin)
  })
  return { matches, lone, named }
}

/** What an agent answers where a turn of its own record has no answer. It is no work. */
const FILLER = /^no response requested\.?$/i

/**
 * Whether the agent went on with a turn after the desk saw it end: its record
 * closes the turn with an answer the desk never saw the start of. Only that is
 * proof. The same answer with more words in it, or a step after it, is what the
 * agent still wrote down as it was cut, and a time in the record can be that of
 * the reading.
 */
const wentOn = (told: readonly AgentItem[], seen: readonly AgentItem[]): boolean => {
  const last = told.findLast(item => isStep(item) || (item.type === 'assistantMessage' && item.text.trim() !== '' && !FILLER.test(item.text.trim())))
  if (last?.type !== 'assistantMessage') return false
  const words = last.text.trim()
  return !seen.some(item => item.type === 'assistantMessage' && item.text.trim() !== '' && (words.startsWith(item.text.trim()) || item.text.trim().startsWith(words)))
}

/** What starts a piece of work: an ask, or an order. */
const isOpening = (item: AgentItem): boolean => personKey(item) !== null || isOrder(item)

/** The held turns that did not finish, with the turn of the record each ended in, or `null` where the agent went on with it. */
type Endings = ReadonlyMap<Turn, { readonly turn: number; readonly ending: Partial<Turn> } | null>

/**
 * Where the desk's endings belong in the record (decisions, "A turn the quit
 * cut is recorded as cut"). A turn ended under its last ask, wherever the
 * record has that one: in a turn that starts with another ask, or in the second
 * of two. A record that goes on with the next ask in the same turn is split
 * there, since a turn has one end; `places` then name where each item went.
 */
function placeEndings(turns: readonly Turn[], held: Pick<Session, 'turns'>, places: readonly Map<AgentItem, Place>[], savedAt: number | null): { turns: readonly Turn[]; endings: Endings } {
  const ends = new Map(held.turns.flatMap(turn => { const ending = isNoticeTurn(turn) ? null : cutOverlay(turn, savedAt, false); return ending ? [[turn, ending] as const] : [] }))
  if (!ends.size) return { turns, endings: new Map() }
  const flat = turns.flatMap((turn, t) => turn.items.map((item, i) => ({ item, place: { turn: t, item: i } })))
  const starts: number[] = []
  turns.reduce((n, turn) => { starts.push(n); return n + turn.items.length }, 0)
  const indexOf = (item: AgentItem): number | undefined => { for (const map of places) { const place = map.get(item); if (place) return starts[place.turn]! + place.item } return undefined }
  // What opened each held turn's last piece of work, and the lines among them by their words: one of those is in no list of asks.
  const opened = held.turns.flatMap(turn => { const at = Math.max(turn.items.findLastIndex(isOpening), 0), item = turn.items[at]; return item && !isNoticeTurn(turn) ? [{ turn, at, item, first: workUnder(turn.items, at) }] : [] })
  const lineAt = placesOf(flat, ({ item, place }) => item.type === 'notice' && (isOrder(item) || place.item === 0) ? [noticeWords(item.text)] : [])
  const taken = new Set<number>(), startOf = new Map<Turn, number>()
  const rows = flat.map(({ item }) => item)
  const lines = opened.filter(({ item }) => item.type === 'notice')
  const take = (one: typeof opened[number], fits: (n: number) => boolean) => {
    const at = startOf.has(one.turn) || one.item.type !== 'notice' ? undefined : lineAt.get(noticeWords(one.item.text))?.find(n => !taken.has(n) && fits(n))
    if (at !== undefined) { startOf.set(one.turn, at); taken.add(at) }
  }
  // The same line can be there many times: the one with the same work after it, then in order.
  for (const one of lines) take(one, n => { const { steps, first } = workUnder(rows, n); return [...one.first.steps].some(id => steps.has(id)) || (first !== '' && first === one.first.first) })
  for (const one of lines) take(one, () => true)
  const stepAt = new Map(flat.flatMap(({ item }, n) => isStep(item) ? [[String(item.id), n] as const] : []))
  const splits = new Map<number, number[]>(), found = new Map<Turn, { at: number; ending: Partial<Turn> } | null>()
  for (const { turn, at, item } of opened) {
    const ending = ends.get(turn), start = indexOf(item) ?? startOf.get(turn) ?? (isOpening(item) ? undefined : turn.items.map(one => stepAt.get(isStep(one) ? String(one.id) : '')).find(n => n !== undefined))
    if (!ending || start === undefined) continue
    const next = rows.findIndex((row, n) => n > start && isOpening(row)), limit = next < 0 ? rows.length : next
    // The record can begin a turn of its own under the same ask, for a report the agent went back to work for.
    let end = start
    for (const seen of turn.items.slice(at + 1)) {
      const n = isStep(seen) ? stepAt.get(String(seen.id)) : seen.type === 'notice' ? lineAt.get(noticeWords(seen.text))?.find(one => one > end) : undefined
      if (n !== undefined && n > end && n < limit) end = n
    }
    const t = flat[end]!.place.turn, stop = Math.min(limit, starts[t]! + turns[t]!.items.length), own = turns[t]!
    if (wentOn(rows.slice(Math.max(start + 1, starts[t]!), stop), turn.items.slice(at + 1))) { found.set(turn, null); continue }
    if (stop < starts[t]! + own.items.length) { const list = splits.get(t) ?? []; list.push(stop - starts[t]!); splits.set(t, list) }
    // A failure the agent names, and a turn it says still runs, are its own to tell.
    else if (own.status === 'inProgress' || (own.status === 'failed' && !isCutOff(own))) continue
    found.set(turn, { at: end, ending })
  }
  if (!splits.size) return { turns, endings: new Map([...found].map(([turn, one]) => [turn, one && { turn: flat[one.at]!.place.turn, ending: one.ending }])) }
  // The part that goes on has the number the desk gave that turn, so it keeps it at the next opening.
  const heldAt = new Map(held.turns.flatMap(turn => turn.items.flatMap(item => { const n = indexOf(item) ?? (item === turn.items[0] ? startOf.get(turn) : undefined); return n === undefined ? [] : [[n, turn.id] as const] })))
  const ids = new Set(turns.flatMap(turn => [String(turn.id), ...turn.items.map(item => String(item.id))]))
  const out: Turn[] = [], moved = new Map<number, Place>()
  turns.forEach((turn, t) => {
    const cuts = [0, ...new Set((splits.get(t) ?? []).sort((a, b) => a - b))]
    cuts.forEach((from, k) => {
      const to = cuts[k + 1] ?? turn.items.length
      for (let i = from; i < to; i++) moved.set(starts[t]! + i, { turn: out.length, item: i - from })
      if (cuts.length === 1) { out.push(turn); return }
      let id = String(k === 0 ? turn.id : heldAt.get(starts[t]! + from) ?? `${turn.id}-next`)
      while (k > 0 && ids.has(id)) id = `${id}-desk`
      ids.add(id)
      // What the record says of the whole turn is true of its last part, but not how long that took.
      const { startedAt, durationMs: _duration, ...whole } = turn
      const items = turn.items.slice(from, to)
      out.push(to === turn.items.length ? { ...whole, id: id as Turn['id'], items }
        : { id: id as Turn['id'], ...(turn.model !== undefined ? { model: turn.model } : {}), status: 'completed', items, ...(k === 0 && startedAt !== undefined ? { startedAt } : {}) })
    })
  })
  for (const map of places) for (const [item, place] of map) map.set(item, moved.get(starts[place.turn]! + place.item)!)
  return { turns: out, endings: new Map([...found].map(([turn, one]) => [turn, one && { turn: moved.get(one.at)!.turn, ending: one.ending }])) }
}

/** A turn of the record with the desk's ending in place of its own. */
const endedAs = (turn: Turn, ending: Partial<Turn>): Turn => {
  const { error: _error, interruptedItems: _interrupted, unstartedItems: _unstarted, ...rest } = turn
  if (ending.completedAt == null) return { ...rest, ...ending }
  const { durationMs: _duration, ...untimed } = rest
  return { ...untimed, ...ending }
}

/**
 * The replay as the conversation's body, with what only the desk knows put
 * back. Null for a replay that is not a whole one, or too long to compare.
 * `savedAt` is when the desk's copy was saved: a turn still running in it ended then.
 */
export function adoptNativeReplay(read: Session, held: Pick<Session, 'turns'>, savedAt: number | null = null): Session | null {
  if (!read.itemsLoaded || read.partialHistory || read.turns.length === 0) return null
  const replayed = normalize(read, held)
  const paired = pairAsks(replayed, held)
  if (!paired) return null
  const { matches, lone, named } = paired
  const { turns, endings } = placeEndings(inOwnWords(withSentContext(replayed, matches), matches), held, [matches, named], savedAt)
  const readIds = new Set(turns.flatMap(turn => turn.items.map(item => String(item.id))))
  /** An order the agent never got can have the number of an ask: the two are not one row. */
  const askIds = new Set(turns.flatMap(turn => turn.items.flatMap(item => item.type === 'userMessage' ? [String(item.id)] : [])))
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
    return readIds.has(String(item.id)) && !(isHostRow(item) && askIds.has(String(item.id)))
  }
  // An ID the desk gave a row of its own can be another row's in the replay.
  const takenIds = new Set([...readIds, ...turns.map(turn => String(turn.id))])
  const ownId = <T extends string>(id: T): T => {
    let fresh = String(id)
    while (takenIds.has(fresh)) fresh = `${fresh}-desk`
    takenIds.add(fresh)
    return fresh as T
  }
  const own = (item: AgentItem): AgentItem => { const id = ownId(item.id); return id === item.id ? item : { ...item, id } }
  // Where the replay has a question and nothing after it, what the desk saw
  // the agent do stays, unless the replay tells it somewhere else.
  const readTexts = new Set(turns.flatMap(turn => turn.items.flatMap(item => item.type === 'assistantMessage' ? [item.text.trim()] : [])))
  const answered = new Set(asksOf(turns).filter(one => one.after.some(item => !isHostRow(item))).map(one => `${one.place.turn}:${one.place.item}`))
  const elsewhereToo = (item: AgentItem): boolean => item.type === 'assistantMessage' ? readTexts.has(item.text.trim()) : isStep(item) && readIds.has(String(item.id))
  const onlyHere = new Set(asksOf(held.turns).filter(one => {
    const place = matches.get(one.item), work = one.after.filter(item => !isHostRow(item))
    return place && !answered.has(`${place.turn}:${place.item}`) && work.length > 0 && !work.some(elsewhereToo)
  }).map(one => one.item))
  const before = new Map<string, AgentItem[]>()
  const endOf = new Map<number, AgentItem[]>()
  const turnsAfter = new Map<number, Turn[]>()
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => { const group = map.get(key) ?? []; group.push(value); map.set(key, group) }
  const facts = new Map<number, Partial<Turn>>()
  const tail = turns.length - 1
  const nextAskIn = (place: Place): number => turns[place.turn]!.items.findIndex((item, i) => i > place.item && personKey(item) !== null)
  // Where the replay has the very same row: what places a line in a turn nobody asked for, such as one a standing order began.
  const rowOf = (item: AgentItem): string | null => item.type === 'notice' || item.type === 'assistantMessage' ? JSON.stringify([item.type, item.id, item.text]) : isStep(item) ? String(item.id) : null
  const rowAt = new Map(turns.flatMap((turn, t) => turn.items.flatMap((item, i) => { const row = rowOf(item); return row === null ? [] : [[row, { turn: t, item: i }] as const] })))
  // The replay turn of the person message, or of such a row, most recently passed in held order.
  let last: Place | undefined
  for (const turn of held.turns) {
    const people = turn.items.filter(item => personKey(item) !== null)
    if (isNoticeTurn(turn)) {
      for (const item of turn.items) last = named.get(item) ?? last
      // A host-made turn of notices stays a turn of its own, after the ask it followed.
      const rows = turn.items.filter(item => isHostRow(item) && !inReplay(item))
      if (rows.length) push(turnsAfter, last ? last.turn : -1, { ...turn, id: ownId(turn.id), items: rows.map(own) })
      continue
    }
    const first = people[0] ? matches.get(people[0]) : undefined
    const ending = cutOverlay(turn, savedAt, false), lastAsk = turn.items.findLast(isOpening)
    // An order the replay does not have is an ask of the desk's own too.
    const orders = turn.items.filter(isOrder), unsent = new Set<AgentItem>(orders.filter(item => !inReplay(item)))
    const whole = people.length + orders.length > 0 && people.every(item => lone.has(item)) && orders.every(item => unsent.has(item)) &&
      // What stands before its first ask can be the end of something the replay has.
      !turn.items.slice(0, turn.items.findIndex(item => lone.has(item) || unsent.has(item))).some(item => !isHostRow(item) && elsewhereToo(item))
    let seenPerson = false, kept: AgentItem[] | undefined, keepWork = false
    if (whole) {
      // Nothing of this turn is in the replay: it stays as it is.
      push(turnsAfter, last ? last.turn : -1, { ...turn, ...ending, id: ownId(turn.id), items: turn.items.filter(item => !isHostRow(item) || unsent.has(item) || !inReplay(item)).map(own) })
      continue
    }
    for (const item of turn.items) {
      if (!seenPerson && !people.length) last = rowAt.get(rowOf(item) ?? '') ?? last
      if (isHostRow(item) && named.has(item)) { last = named.get(item); inReplay(item); continue }
      const place = matches.get(item) ?? named.get(item)
      if (place) { last = place; seenPerson = true; kept = undefined; keepWork = onlyHere.has(item); continue }
      if (lone.has(item) || unsent.has(item)) {
        // One ask of a turn the replay has otherwise: a turn of its own, with what followed it.
        kept = [own(item)]
        push(turnsAfter, last ? last.turn : -1, { id: ownId(turn.id), status: ending ? 'completed' : turn.status, ...(item === lastAsk ? ending : {}), items: kept })
        continue
      }
      // An order the replay has: what follows it is there.
      if (isOrder(item)) { kept = undefined; keepWork = false; continue }
      if (isHostRow(item) ? inReplay(item) : !kept && !keepWork) continue
      if (kept) kept.push(own(item))
      // Before the turn's first ask: it stays before that ask.
      else if (!seenPerson && first) push(before, `${first.turn}:${first.item}`, own(item))
      // Under an ask the replay has no answer to: before the next ask of that turn, which may have one.
      else if (last && keepWork && nextAskIn(last) !== -1) push(before, `${last.turn}:${nextAskIn(last)}`, own(item))
      // After an ask: at the end of the replay turn that ask is in.
      else if (last) push(endOf, last.turn, own(item))
      // No ask to place it by: kept, at the end of the body.
      else push(endOf, tail, own(item))
    }
    // Facts only the desk measured fill a turn that starts with the same ask.
    if (first && first.item === turns[first.turn]!.items.findIndex(item => personKey(item) !== null)) {
      const fresh = turns[first.turn]!
      const timed = !endings.has(turn) && !(ending && lastAsk && (lone.has(lastAsk) || unsent.has(lastAsk)))
      facts.set(first.turn, {
        ...(turn.startedAt != null ? { startedAt: turn.startedAt } : {}),
        // When it was cut goes with the ending, and says nothing of a turn that went on.
        ...(timed && fresh.completedAt == null && fresh.status !== 'inProgress' && turn.completedAt != null ? { completedAt: turn.completedAt } : {}),
        ...(timed && fresh.durationMs == null && turn.durationMs != null ? { durationMs: turn.durationMs } : {}),
        ...(fresh.plan === undefined && turn.plan !== undefined ? { plan: turn.plan } : {}),
        ...(fresh.diff == null && turn.diff != null ? { diff: turn.diff } : {}),
      })
    }
  }
  const endingAt = new Map([...endings.values()].flatMap(one => one ? [[one.turn, one.ending] as const] : []))
  const out: Turn[] = [...(turnsAfter.get(-1) ?? [])]
  turns.forEach((turn, t) => {
    const items = turn.items.flatMap((item, i) => [...(before.get(`${t}:${i}`) ?? []), item])
    items.push(...(endOf.get(t) ?? []))
    const ending = endingAt.get(t), whole = { ...turn, ...facts.get(t), items }
    out.push(ending ? endedAs(whole, ending) : whole)
    out.push(...(turnsAfter.get(t) ?? []))
  })
  return { ...read, turns: out }
}
