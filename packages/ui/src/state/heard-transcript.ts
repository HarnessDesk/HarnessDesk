import { applyDelta, fullerGaps, preserveDeskContext, type AgentEvent, type AgentItem, type ItemDelta, type Turn } from '@harnessdesk/protocol'
import { transcriptSessionFingerprint } from './transcript-fingerprint'

/** What a person would miss of an item: its words, output, attachments and results. Not its times, status or counts. */
const contentOf = (item: AgentItem): unknown => {
  switch (item.type) {
    case 'userMessage': return { content: item.content, context: item.context }
    case 'assistantMessage': return { text: item.text, citation: item.citation }
    case 'reasoning': return { summary: item.summary, content: item.content }
    case 'command': return { command: item.command, output: item.output }
    case 'fileChange': return { changes: item.changes }
    case 'toolCall': return { tool: item.tool, args: item.args, result: item.result, error: item.error }
    case 'subagent': return { prompt: item.prompt, members: item.members.map(member => member.sessionId) }
    case 'webSearch': return { query: item.query, results: item.results }
    case 'plan': return { text: item.text }
    case 'image': return { path: item.path }
    case 'compaction': return { summary: item.summary }
    case 'notice': return { text: item.text }
    case 'review': return { review: item.review }
    case 'publication': return { url: item.reference.url }
    case 'carryOn': return { phase: item.phase, link: item.link, note: item.note }
    case 'error': return { message: item.message }
  }
}

/** Everything in `part` is somewhere in `whole`: a text may have grown or lost the space around it, a list gained entries, and nothing is gone. */
const within = (whole: unknown, part: unknown): boolean => {
  if (part === undefined || part === null || part === '') return true
  if (typeof part === 'string') return typeof whole === 'string' && whole.includes(part.trim())
  if (Array.isArray(part)) {
    if (!Array.isArray(whole)) return false
    let from = 0
    return part.every(entry => {
      const at = whole.findIndex((value, index) => index >= from && within(value, entry))
      if (at >= 0) from = at + 1
      return at >= 0
    })
  }
  if (typeof part === 'object') return typeof whole === 'object' && whole !== null && !Array.isArray(whole) &&
    Object.entries(part).every(([name, value]) => within((whole as Record<string, unknown>)[name], value))
  return whole === part
}

const holds = (whole: AgentItem, part: AgentItem): boolean => whole.type === part.type && within(contentOf(whole), contentOf(part))

const textsIn = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.entries(value).flatMap(([name, part]) => name === 'type' ? [] : textsIn(part)) : []

/** The words of an item, for a person to copy. */
const wordsOf = (item: AgentItem): string[] => {
  if (item.type === 'userMessage') return item.content.flatMap(part => part.type === 'text' ? [part.text] : [])
  if (item.type !== 'toolCall') return textsIn(contentOf(item)).filter(Boolean)
  return [...(item.result ?? []).flatMap(part => part.type === 'text' ? [part.text] : part.type === 'json' ? textsIn(part.value) : []), item.error ?? ''].filter(Boolean)
}

/** Whether a telling of a turn has nothing of its messages that `whole` lacks. */
export const turnHolds = (whole: Turn, part: Turn): boolean => part.items.every(item => whole.items.some(have => have.id === item.id && holds(have, item)))

/** An item heard only from the middle on: what was added to it, on nothing. */
const addedBy = (id: AgentItem['id'], delta: ItemDelta): AgentItem | null => {
  switch (delta.kind) {
    case 'assistantText': return applyDelta({ id, type: 'assistantMessage', text: '' }, delta)
    case 'reasoningSummary': case 'reasoningSummaryPart': case 'reasoningText': return applyDelta({ id, type: 'reasoning', summary: [], content: [] }, delta)
    case 'commandOutput': return applyDelta({ id, type: 'command', command: '', cwd: '', origin: 'agent', status: 'inProgress', actions: [] }, delta)
    case 'planText': return applyDelta({ id, type: 'plan', text: '' }, delta)
    case 'fileChangePatch': return applyDelta({ id, type: 'fileChange', changes: [], status: 'inProgress' }, delta)
    case 'toolProgress': return null
  }
}

/** `item`: as told last. `also`: more of it, told before the whole chat was told again with less. `partial`: only what was added to it was heard. */
interface HeardItem { item: AgentItem; also: AgentItem[]; partial: boolean }
interface HeardTurn { diff?: string | null; plan?: Turn['plan']; connectionGaps?: Turn['connectionGaps']; items: Map<string, HeardItem> }

const whole = (item: AgentItem): HeardItem => ({ item, also: [], partial: false })
/** One id is one item, of the kind told last: a loaded window shows nothing of the kinds before it either. */
const isTold = (have: AgentItem, { item, also }: HeardItem): boolean => holds(have, item) && also.every(part => holds(have, part))

/** The words of an item as they were heard, each piece once. */
const heardWords = ({ item, also }: HeardItem): string => [...also, item].reduce<string[]>((all, telling) => {
  const next = [...new Set(wordsOf(telling))], kept = all.filter(piece => !next.some(other => other.includes(piece)))
  return [...kept, ...next.filter(piece => !kept.some(other => other.includes(piece)))]
}, []).join('\n')

const placeOf = (turn: string, item: string): string => JSON.stringify([turn, item])
const markOf = (item: AgentItem): string => transcriptSessionFingerprint([item.type, contentOf(item)])
/** Rows the desk adds to a turn. They may move to another one, so only their text is looked for. */
const isDeskRow = (item: AgentItem): boolean => item.type === 'notice' || item.type === 'error'

/** The item as it was before `added` was written to its end. */
const before = (item: AgentItem, added: AgentItem | undefined): AgentItem | null => {
  if (!added) return item
  if (item.type === 'assistantMessage' && added.type === 'assistantMessage' && item.text.endsWith(added.text)) return { ...item, text: item.text.slice(0, item.text.length - added.text.length) }
  if (item.type === 'command' && added.type === 'command' && item.output?.endsWith(added.output ?? '')) return { ...item, output: item.output.slice(0, item.output.length - (added.output ?? '').length) }
  return null
}

/**
 * What must still be in a chat whose messages this window unloaded: what it held then, kept as fingerprints, and all it
 * has heard since. It answers one thing of a copy the host offers: whether any text, output, attachment or item is gone
 * from it. Everything else about the chat belongs to whoever said it last (`docs/decisions.md`).
 */
export class HeardTranscript {
  /** Null once the host announced the whole chat again: what came before is told in there. */
  #kept: readonly { readonly id: string; readonly diff: boolean; readonly plan: boolean; readonly items: readonly { readonly place: string; readonly deskRow: boolean; readonly mark: string }[] }[] | null
  readonly #turns = new Map<string, HeardTurn>()
  /** Turns told before something went by unheard: they may have been taken back since. */
  readonly #unsure = new Set<string>()

  constructor(turns: readonly Turn[]) {
    this.#kept = turns.map(({ id, diff, plan, items }) => ({ id, diff: !!diff, plan: !!plan, items: items.map(item => ({ place: placeOf(id, item.id), deskRow: isDeskRow(item), mark: markOf(item) })) }))
  }

  #turn(id: string): HeardTurn {
    let turn = this.#turns.get(id)
    if (!turn) this.#turns.set(id, turn = { items: new Map() })
    this.#unsure.delete(id)
    return turn
  }

  hear(event: AgentEvent): void {
    switch (event.type) {
      case 'session/started':
        if (event.session.itemsLoaded && !event.session.partialHistory) this.#retold(event.session.turns)
        return
      case 'turn/started': case 'turn/completed': {
        const turn = this.#turn(event.turn.id)
        if (event.turn.diff != null) turn.diff = event.turn.diff
        if (event.turn.plan) turn.plan = event.turn.plan
        if (event.turn.connectionGaps) turn.connectionGaps = fullerGaps(turn.connectionGaps, event.turn.connectionGaps)
        const heard = turn.items, more = event.turn.items.length > heard.size
        // Its end tells a turn's items again, often with less than was streamed: that telling counts only for an item
        // not heard before. The host takes its order when it lists more (`reduceSession`).
        if (more) turn.items = new Map(event.turn.items.flatMap(({ id }) => { const item = heard.get(id); return item ? [[id, item]] : [] }))
        for (const item of event.turn.items) {
          const known = heard.get(item.id)
          if (!known) turn.items.set(item.id, whole(item))
          else if (more && known.item.type !== item.type) turn.items.set(item.id, whole(item))
        }
        for (const [id, item] of heard) if (!turn.items.has(id)) turn.items.set(id, item)
        return
      }
      case 'turn/diff': this.#turn(event.turnId).diff = event.diff; return
      case 'turn/plan': this.#turn(event.turnId).plan = event.steps; return
      case 'turn/connection': this.#turn(event.turnId).connectionGaps = event.gaps; return
      case 'item/started': case 'item/completed': {
        const items = this.#turn(event.turnId).items, known = items.get(event.item.id)
        items.set(event.item.id, whole(preserveDeskContext([event.item], known ? [known.item] : [])[0] ?? event.item))
        return
      }
      case 'item/delta': {
        const added = addedBy(event.itemId, event.delta)
        if (!added) return
        const items = this.#turn(event.turnId).items, known = items.get(event.itemId)
        if (!known) items.set(event.itemId, { item: added, also: [], partial: true })
        else known.item = applyDelta(known.item, event.delta) // Nothing, where the item is of another kind.
        return
      }
      default: return
    }
  }

  #knows(turn: string): boolean {
    return this.#turns.has(turn) || !!this.#kept?.some(({ id }) => id === turn)
  }

  /**
   * The whole chat told again, under other ids where the agent's own record took over. A turn it no longer names was
   * taken back, unless the work of that turn is there under a name not heard before. Of the others, what it lacks stays required.
   */
  #retold(turns: readonly Turn[]): void {
    const free = new Set(turns.flatMap(turn => turn.items.map(item => ({ turn: turn.id as string, item })))), stays = new Set<string>(turns.map(turn => turn.id))
    const take = (find: (entry: { turn: string; item: AgentItem }) => boolean) => {
      for (const entry of free) if (find(entry)) { free.delete(entry); return entry }
      return null
    }
    const missing = [...this.#turns].flatMap(([turn, { items }]) => [...items.values()].map(heard => ({ turn, heard })))
      .filter(({ turn, heard }) => !take(entry => entry.turn === turn && entry.item.id === heard.item.id && (entry.item.type !== heard.item.type || isTold(entry.item, heard))))
      .filter(({ turn, heard }) => {
        const found = take(entry => isTold(entry.item, heard))
        if (found && found.item.type !== 'userMessage' && !this.#knows(found.turn)) stays.add(turn)
        return !found
      })
    this.#kept = null
    this.#turns.clear()
    this.#unsure.clear()
    for (const { id, diff, plan, connectionGaps, items } of turns) this.#turns.set(id, { diff, plan, connectionGaps, items: new Map(items.map(item => [item.id, whole(item)])) })
    for (const { turn, heard } of missing) {
      if (!stays.has(turn)) continue
      const items = this.#turn(turn).items, now = items.get(heard.item.id)
      if (!now) items.set(heard.item.id, heard)
      else if (holds(heard.item, now.item)) items.set(heard.item.id, heard)
      else now.also = [...heard.also, heard.item].filter(part => !holds(now.item, part))
    }
  }

  /**
   * Events went by unheard. Words only grow, but a turn's changes and steps may have been replaced since, and in the
   * `same` running host a turn that is gone was taken back.
   */
  missed(same: boolean): void {
    for (const turn of this.#turns.values()) { delete turn.diff; delete turn.plan }
    if (same) for (const id of [...this.#turns.keys(), ...(this.#kept ?? []).map(({ id }) => id)]) this.#unsure.add(id)
  }

  /**
   * Whether a copy has every item held and heard, in their order, with all of the content. An agent's own record may
   * name an item otherwise, so one that is not there by its id may be there by what it says. `newer`: the copy knows
   * more of this running host than was heard here, so a turn it does not name was taken back.
   */
  heldBy(turns: readonly Turn[], newer = false): boolean {
    return !this.#lacking(turns, newer, true)
  }

  /** What a copy lacks, in any order: where it was, and its words where they were heard since the messages were unloaded. */
  missingFrom(turns: readonly Turn[], newer = false): ReadonlyMap<string, string> | null {
    return this.#lacking(turns, newer, false)
  }

  /** One entry for each thing a copy lacks: its words, or nothing where only its fingerprint was kept. */
  #lacking(turns: readonly Turn[], newer: boolean, ordered: boolean): ReadonlyMap<string, string> | null {
    const items = turns.flatMap(turn => turn.items.map(item => ({ turn: turn.id as string, place: placeOf(turn.id, item.id), item })))
    const places = new Map<string, number[]>(), named = new Map(turns.map(turn => [turn.id as string, turn]))
    items.forEach(({ place }, index) => { places.set(place, [...places.get(place) ?? [], index]) })
    const heard = new Map([...this.#turns].flatMap(([turn, { items }]) => [...items].map(([id, item]) => [placeOf(turn, id), item] as const)))
    const own = new Set([...heard.keys(), ...(this.#kept ?? []).flatMap(turn => turn.items.map(({ place }) => place))]), taken = new Set<number>()
    const marks: string[] = [], markAt = (index: number): string => marks[index] ??= markOf(items[index]!.item)
    const lost: { turn: string; place: string; words: string }[] = [], renamed = new Set<string>()
    /** Looks for items that follow each other, in the copy too. An id may be there twice. */
    const following = () => {
      let last = -1
      const used = new Set<number>()
      return (turn: string, place: string, fits: (item: AgentItem, index: number) => boolean, words = ''): void => {
        const free = (index: number): boolean => (ordered ? index > last : !used.has(index)) && fits(items[index]!.item, index)
        const at = places.get(place)?.find(free) ?? (places.has(place) ? -1 : items.findIndex((entry, index) => !taken.has(index) && !own.has(entry.place) && free(index)))
        if (at < 0) { lost.push({ turn, place, words }); return }
        if (!named.has(turn) && items[at]!.item.type !== 'userMessage' && !this.#knows(items[at]!.turn)) renamed.add(turn)
        taken.add(at)
        used.add(at)
        last = at
      }
    }
    const next = following()
    const rows = this.#kept?.some(turn => turn.items.some(({ deskRow }) => deskRow)) ? new Set(items.filter(({ item }) => isDeskRow(item)).map(({ item }) => markOf(item))) : null
    for (const { id, diff, plan, items } of this.#kept ?? []) {
      const have = named.get(id), since = this.#turns.get(id)
      // Which changes and steps a turn has is the host's to say; that it has them is not.
      if (have && (diff && !have.diff && !since?.diff || plan && !have.plan && !since?.plan)) lost.push({ turn: id, place: id, words: '' })
      for (const { place, deskRow, mark } of items) {
        if (deskRow) { if (!rows!.has(mark)) lost.push({ turn: id, place, words: '' }); continue }
        const since = heard.get(place)
        if (since && !since.partial) continue // Told whole since, and looked for below.
        next(id, place, (item, index) => { const was = before(item, since?.item); return !!was && (was === item ? markAt(index) : markOf(was)) === mark })
      }
    }
    const ends = new Set(turns.map(turn => turn.error?.message))
    for (const [turn, { items }] of this.#turns) {
      const follow = following()
      for (const [id, told] of items) {
        // A turn's own error line stands for an error item that says the same.
        if (told.item.type === 'error' && ends.has(told.item.message)) continue
        follow(turn, placeOf(turn, id), item => isTold(item, told), heardWords(told))
      }
    }
    const gone = lost.filter(({ turn }) => named.has(turn) || renamed.has(turn) || !newer && !this.#unsure.has(turn))
    return gone.length ? new Map(gone.map(({ place, words }) => [place, words])) : null
  }

  /** The copy, with the changes, steps and waits heard of a turn where it has none. */
  fill(turns: readonly Turn[]): readonly Turn[] {
    return turns.map(turn => {
      const { diff, plan, connectionGaps } = this.#turns.get(turn.id) ?? {}
      const gaps = fullerGaps(turn.connectionGaps, connectionGaps)
      return (diff == null || turn.diff != null) && (!plan || turn.plan) && gaps === turn.connectionGaps ? turn : { ...turn, ...(turn.diff == null && diff != null ? { diff } : {}), ...(!turn.plan && plan ? { plan } : {}), ...(gaps ? { connectionGaps: gaps } : {}) }
    })
  }
}
