import { applyDelta, preserveDeskContext, type AgentEvent, type AgentItem, type ItemDelta, type Turn } from '@harnessdesk/protocol'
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

/** Everything in `part` is somewhere in `whole`: a text may have grown and a list gained entries, and nothing is gone. */
const within = (whole: unknown, part: unknown): boolean => {
  if (part === undefined || part === null || part === '') return true
  if (typeof part === 'string') return typeof whole === 'string' && whole.includes(part)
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

/** `tellings`: every version of an item a copy must hold. `partial`: only what was added to it was heard, not what it was. */
interface HeardItem { tellings: AgentItem[]; partial: boolean }
interface HeardTurn { diff?: string | null; plan?: Turn['plan']; items: Map<string, HeardItem> }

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
  #kept: readonly { readonly place: string; readonly deskRow: boolean; readonly mark: string }[] | null
  readonly #turns = new Map<string, HeardTurn>()

  constructor(turns: readonly Turn[]) {
    this.#kept = turns.flatMap(turn => turn.items.map(item => ({ place: placeOf(turn.id, item.id), deskRow: isDeskRow(item), mark: markOf(item) })))
  }

  #turn(id: string): HeardTurn {
    let turn = this.#turns.get(id)
    if (!turn) this.#turns.set(id, turn = { items: new Map() })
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
        const heard = turn.items
        // Its end tells a turn's items again, often with less than was streamed: that telling counts only for an item
        // not heard before. The host takes its order when it lists more (`reduceSession`).
        if (event.turn.items.length > heard.size) turn.items = new Map(event.turn.items.flatMap(({ id }) => { const item = heard.get(id); return item ? [[id, item]] : [] }))
        for (const item of event.turn.items) {
          const known = heard.get(item.id)
          if (!known) turn.items.set(item.id, { tellings: [item], partial: false })
          else if (known.tellings.every(telling => telling.type !== item.type)) known.tellings.push(item)
        }
        for (const [id, item] of heard) if (!turn.items.has(id)) turn.items.set(id, item)
        return
      }
      case 'turn/diff': this.#turn(event.turnId).diff = event.diff; return
      case 'turn/plan': this.#turn(event.turnId).plan = event.steps; return
      case 'item/started': case 'item/completed': {
        const items = this.#turn(event.turnId).items, known = items.get(event.item.id)?.tellings ?? []
        // The same id told as another kind of item is a contradiction: both stay required, and no copy has both.
        items.set(event.item.id, { tellings: [...known.filter(item => item.type !== event.item.type), preserveDeskContext([event.item], known)[0] ?? event.item], partial: false })
        return
      }
      case 'item/delta': {
        const added = addedBy(event.itemId, event.delta)
        if (!added) return
        const items = this.#turn(event.turnId).items, known = items.get(event.itemId)
        if (!known) items.set(event.itemId, { tellings: [added], partial: true })
        else if (known.tellings.some(item => item.type === added.type)) known.tellings = known.tellings.map(item => applyDelta(item, event.delta))
        else known.tellings.push(added)
        return
      }
      default: return
    }
  }

  /** The whole chat told again, under other ids where the agent's own record took over. What it lacks stays required. */
  #retold(turns: readonly Turn[]): void {
    this.#kept = null
    const free = new Set(turns.flatMap(turn => turn.items.map(item => ({ turn: turn.id as string, item }))))
    const take = (find: (entry: { turn: string; item: AgentItem }) => boolean): boolean => {
      for (const entry of free) if (find(entry)) return free.delete(entry)
      return false
    }
    const missing = [...this.#turns].flatMap(([turn, { items }]) => [...items.values()].flatMap(({ tellings }) => tellings.map(item => ({ turn, item }))))
      .filter(({ turn, item }) => !take(entry => entry.turn === turn && entry.item.id === item.id && holds(entry.item, item)))
      .filter(({ item }) => !take(entry => holds(entry.item, item)))
    this.#turns.clear()
    for (const { id, diff, plan, items } of turns) this.#turns.set(id, { diff, plan, items: new Map(items.map(item => [item.id, { tellings: [item], partial: false }])) })
    for (const { turn, item } of missing) {
      const items = this.#turn(turn).items, now = items.get(item.id)
      if (now) now.tellings.push(item)
      else items.set(item.id, { tellings: [item], partial: false })
    }
  }

  /** Events went by unheard. Words only grow, but a turn's changes and steps may have been replaced since. */
  missed(): void {
    for (const turn of this.#turns.values()) { delete turn.diff; delete turn.plan }
  }

  /**
   * Whether a copy has every item held and heard, in their order, with all of the content. An agent's own record may
   * name an item otherwise, so one that is not there by its id may be there by what it says.
   */
  heldBy(turns: readonly Turn[]): boolean {
    const items = turns.flatMap(turn => turn.items.map(item => ({ place: placeOf(turn.id, item.id), item })))
    const places = new Map(items.map(({ place }, index) => [place, index]))
    if (places.size !== items.length) return false
    const heard = new Map([...this.#turns].flatMap(([turn, { items }]) => [...items].map(([id, item]) => [placeOf(turn, id), item] as const)))
    const named = new Set([...heard.keys(), ...(this.#kept ?? []).map(({ place }) => place)]), taken = new Set<number>()
    /** Looks for items that follow each other, in the copy too. */
    const following = () => {
      let last = -1
      return (place: string, fits: (item: AgentItem) => boolean): boolean => {
        const at = places.get(place) ?? items.findIndex((entry, index) => index > last && !taken.has(index) && !named.has(entry.place) && fits(entry.item))
        if (at <= last || !fits(items[at]!.item)) return false
        taken.add(at)
        last = at
        return true
      }
    }
    const next = following()
    const rows = this.#kept?.some(({ deskRow }) => deskRow) ? new Set(items.filter(({ item }) => isDeskRow(item)).map(({ item }) => markOf(item))) : null
    for (const { place, deskRow, mark } of this.#kept ?? []) {
      if (deskRow) { if (!rows!.has(mark)) return false; continue }
      const since = heard.get(place)
      if (since && !since.partial) continue // Told whole since, and looked for below.
      if (!next(place, item => { const was = before(item, since?.tellings[0]); return !!was && markOf(was) === mark })) return false
    }
    const ends = new Set(turns.map(turn => turn.error?.message))
    return [...this.#turns].every(([turn, { items }]) => {
      const follow = following()
      return [...items].every(([id, { tellings }]) =>
        // A turn's own error line stands for an error item that says the same.
        tellings.every(item => item.type === 'error' && ends.has(item.message)) || follow(placeOf(turn, id), item => tellings.every(telling => holds(item, telling))))
    })
  }

  /** The copy, with the changes and steps heard of a turn where it has none. */
  fill(turns: readonly Turn[]): readonly Turn[] {
    return turns.map(turn => {
      const { diff, plan } = this.#turns.get(turn.id) ?? {}
      return (diff == null || turn.diff != null) && (!plan || turn.plan) ? turn : { ...turn, ...(turn.diff == null && diff != null ? { diff } : {}), ...(!turn.plan && plan ? { plan } : {}) }
    })
  }
}
