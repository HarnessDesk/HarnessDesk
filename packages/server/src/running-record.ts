import { isDeepStrictEqual } from 'node:util'
import { COMPACTION_NOTICE, isCompactionSummary, preserveDeskContext, preserveNoticeItems, typedUserText, withDeskContextFrom, type AgentItem, type Session, type Turn, type UserMessageItem } from '@harnessdesk/protocol'
import { linkOf, messageKey, messageWords, noticeWords } from './reconcile-prose.js'

/*
 * What an agent without a whole record (`completeReplay`) tells of a chat while
 * a turn runs in it: whether that lacks a message the desk holds, or tells one
 * with less than was sent. Then it does not become the body. Nothing is joined
 * here, and the chats of an agent with a whole record never come here: the
 * desk's copy of those is not weighed against anything (`adopt-replay`).
 */

/** A message the desk sent for the person: a standing order, a handover. */
const isOrder = (item: AgentItem): item is Extract<AgentItem, { type: 'notice' }> => item.type === 'notice' && item.kind === 'agentBrief'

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

const isStep = (item: AgentItem): boolean => item.type === 'command' || item.type === 'toolCall' || item.type === 'fileChange' || item.type === 'subagent'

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
