import { createHash } from 'node:crypto'
import { type AgentItem, type ItemId, type Session, type Turn, type TurnId } from '@harnessdesk/protocol'
import { stopsOnce } from './cut-turn.js'
import { itemContent, messageKey, messageWords, noticeWords } from './reconcile-prose.js'

/**
 * Opening a chat never changes what the desk has of it (decisions, 2026-12-30).
 *
 * Only a runtime that declares `completeReplay` gets here, with its whole
 * record and no turn running. The body is the desk's copy, turn by turn the
 * very same objects. What the record has behind the last thing the desk has
 * too is added at the end, whole. Nothing is removed, replaced, joined, sorted
 * or put right, and what the record has in between is left there.
 */

/** What the chat says, once, where the agent's record has nothing in common with the desk's copy, or cannot stand beside it. */
export const HISTORY_DIFFERS = {
  id: 'history-differs' as ItemId, kind: 'conversation:history-differs',
  message: 'The agent’s own history of this chat is different. HarnessDesk keeps showing and saving this copy.',
} as const

/** The words of a message as both records have them: an agent can keep other quotes, dots and spacing than were sent. */
const letters = (words: string): string =>
  words.normalize('NFC').replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e\u201f]/g, '"').replaceAll('\u2026', '...').replace(/[\s\p{Cf}]/gu, '')

const picturesOf = (item: AgentItem): readonly string[] =>
  item.type === 'userMessage' ? item.content.flatMap(part => part.type === 'image' ? [part.url] : part.type === 'localImage' ? [part.path] : []) : []

const isStep = (item: AgentItem): boolean =>
  item.type === 'command' || item.type === 'toolCall' || item.type === 'fileChange' || item.type === 'subagent' || item.type === 'webSearch'

const row = (kind: string, words: string, pictures: readonly string[] = []): string | null =>
  words || pictures.length ? JSON.stringify([kind, words, ...pictures.map(url => createHash('sha256').update(url).digest('hex'))]) : null
const answered = (text: string): string | null => row('answer', letters(text))

/**
 * What a row says, and null for one that says nothing. A message is known by
 * its words and pictures, whoever is shown as its writer: an order the desk
 * sent comes back in the person's seat.
 */
const saysOf = (item: AgentItem): string | null => {
  switch (item.type) {
    case 'userMessage': return row('message', letters(messageWords(item)), picturesOf(item))
    case 'notice': return row('message', letters(noticeWords(item.text)))
    case 'assistantMessage': return answered(item.text)
    case 'reasoning': return row('thought', letters([...item.summary, ...item.content].join('')))
    default: return row(item.type, itemContent(item))
  }
}

/** How often each of these is there. `take` uses one up, and says whether there was one. */
const counted = (keys: readonly string[]) => {
  const left = new Map<string, number>()
  for (const key of keys) left.set(key, (left.get(key) ?? 0) + 1)
  const of = (key: string): number => left.get(key) ?? 0
  return { of, take: (key: string): boolean => { const n = of(key); if (n) left.set(key, n - 1); return n > 0 } }
}

/** What was added from the record has its number there behind this, so the next opening knows it again however often its words are said. */
const ADDED = 'record-'
const numberThere = (id: string): string | undefined => id.startsWith(ADDED) ? id.slice(ADDED.length).replace(/~\d+$/, '') : undefined

export interface KeptBody {
  /** The desk's turns, and behind them what was added. The desk's own list where nothing was. */
  readonly turns: readonly Turn[]
  readonly added: boolean
  /** The record says something, and nothing of it is the desk's. */
  readonly differs: boolean
}

export function keepBody(read: Pick<Session, 'turns'>, held: Pick<Session, 'turns'>): KeptBody {
  const desk = held.turns.flatMap(turn => turn.items)
  // A step's number proves which one it is only where it is long and given once. A short one is counted anew in every turn.
  const numbers = (items: readonly AgentItem[]) => counted(items.filter(isStep).map(item => String(item.id)))
  const theirs = numbers(read.turns.flatMap(turn => turn.items)), ours = numbers(desk)
  const proves = (id: string): boolean => id.length >= 8 && theirs.of(id) === 1
  const said = (item: AgentItem, id: string): string | null => isStep(item) ? proves(id) ? 'step' : itemContent(item) : saysOf(item)
  const rows = read.turns.flatMap(turn => turn.items.map(item => ({ item, turn, id: String(item.id), says: said(item, String(item.id)) })))
  // Why a turn failed stands in its ending, and an agent can have written that sentence down as its answer.
  const has = counted([...desk.flatMap(item => isStep(item) ? [] : saysOf(item) ?? []), ...held.turns.flatMap(turn => turn.error ? answered(turn.error.message.replace(/^internal error:/i, '')) ?? [] : [])])
  const added = counted(held.turns.flatMap(turn => {
    const from = numberThere(String(turn.id))
    return from === undefined ? [] : turn.items.flatMap(item => { const id = numberThere(String(item.id)); return id === undefined ? [] : [`${from} ${id} ${said(item, id)}`] })
  }))
  const again = rows.map(({ turn, id, says }) => says !== null && added.take(`${turn.id} ${id} ${says}`) && (has.take(says) || true))
  let place = -1
  rows.forEach(({ item, id, says }, n) => {
    if (again[n] || (isStep(item) ? proves(id) && ours.of(id) === 1 : says !== null && has.take(says))) place = n
  })
  const behind = rows.slice(place + 1)
  if (place < 0 || !behind.some(row => row.says !== null)) return { turns: held.turns, added: false, differs: place < 0 && behind.some(row => row.says !== null) }

  const taken = new Set(held.turns.flatMap(turn => [String(turn.id), ...turn.items.map(item => String(item.id))]))
  const free = (id: string): string => {
    let own = id
    for (let n = 2; taken.has(own); n++) own = `${id}~${n}`
    taken.add(own)
    return own
  }
  const turns = new Map<Turn, (typeof behind)[number][]>()
  for (const row of behind) { const group = turns.get(row.turn); if (group) group.push(row); else turns.set(row.turn, [row]) }
  const tail = [...turns].map(([turn, rows]): Turn => {
    const ids = new Map<string, string>()
    const items = rows.map(({ item, id }) => {
      const own = free(isStep(item) && proves(id) && !taken.has(id) ? id : `${ADDED}${id}`)
      ids.set(id, own)
      return { ...item, id: own as ItemId }
    })
    const renamed = (list: readonly string[] | undefined, key: 'interruptedItems' | 'unstartedItems') => list ? { [key]: list.flatMap(id => ids.get(id) ?? []) } : {}
    return { ...turn, id: free(`${ADDED}${turn.id}`) as TurnId, items, ...renamed(turn.interruptedItems, 'interruptedItems'), ...renamed(turn.unstartedItems, 'unstartedItems') }
  })
  // A line that only says that the turn before it was stopped tells nothing the desk has not. That is the turn with the last row both have.
  const { item: known, id: at, says } = rows[place]!
  const before = held.turns.findLast(turn => turn.items.some(item => isStep(known) ? String(item.id) === at : !isStep(item) && saysOf(item) === says)) ?? held.turns.at(-1)!
  const told = stopsOnce([before, ...tail]).slice(1)
  return { turns: told.length ? [...held.turns, ...told] : held.turns, added: told.length > 0, differs: false }
}

/** Whether the desk has anything of a chat that its agent could tell. A line of the desk's own is no copy of it. */
export const hasCopy = (held: Pick<Session, 'turns'>): boolean =>
  held.turns.some(turn => turn.items.some(item => item.type !== 'publication' && item.type !== 'carryOn' && (item.type !== 'notice' || !item.kind || isOrder(item))))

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

const personKey = (item: AgentItem): string | null =>
  item.type !== 'userMessage' || (item.content.length === 0 && !item.context?.length) ? null : messageKey(item)

/** A message the desk sent for the person: a standing order, a handover. */
const isOrder = (item: AgentItem): item is Extract<AgentItem, { type: 'notice' }> => item.type === 'notice' && item.kind === 'agentBrief'
