import { createHash } from 'node:crypto'
import {
  GLOBAL_SCOPE,
  PHONE_BLOCK_SET,
  jsonBytes,
  PHONE_CARD_LABEL_CHARS,
  PHONE_CARD_MAX_BYTES,
  PHONE_CARD_MEDIA_PIECE_BYTES,
  PHONE_CARD_NAME,
  PHONE_CARD_TITLE_CHARS,
  PHONE_CARDS_PER_PLUGIN,
  PHONE_CARDS_TOPIC_MS,
  PHONE_JOB_ROWS,
  phoneCardForSet,
  phoneCardNameOf,
  phoneCardOf,
  type ArtifactFacts,
  type CommandContribution,
  type PhoneBlock,
  type PhoneCard,
  type PhoneCardAnswer,
  type PhoneCardBlock,
  type PhoneCardBody,
  type PhoneCardMedia,
  type PhoneCardPress,
  type PhoneCardsList,
  type PhoneCardsRefusal,
  type PhoneJobRow,
  type PhoneJobRows,
  type PluginInstance,
  type PluginJob,
  type UiContribution,
  scopeApplies,
} from '@harnessdesk/protocol'
import type { CommandConsent } from '@harnessdesk/cordis-host'
import { scrub, scrubText } from './phone-redact.js'

/**
 * Phone cards, from the desk's side (`docs/phone-cards.md`).
 *
 * A card is a plugin's panel that lists the phone. This reads the panels the
 * plugins show now, each time it is asked, so a plugin that stops or is
 * removed takes its cards with it: there is no copy here to go stale. Every
 * card is read again with the phone's own reading (`phoneCardOf`), because a
 * plugin's panel data may have come from its own process, and then made into
 * what a phone is sent: words scrubbed as the phone's other text is, and each
 * button as its label and a name for pressing it, never its command.
 *
 * A press is found on the card as it is now. A button whose command performs
 * a step the plugin declared is not run: the phone is given the question, and
 * the person's answer, which is recorded with the desk's other answers, runs
 * it or not.
 */

export interface PhoneCardsPorts {
  /** The plugins the desk runs now, with their contributions and declared actions. */
  readonly plugins: () => readonly PluginInstance[]
  readonly commands: Pick<CommandConsent, 'press' | 'answerFrom' | 'refreshPhone'>
  /** A piece of one of `owner`'s artifacts (`PluginJobs.readArtifact`). */
  readonly readArtifact: (request: { readonly owner: string; readonly reference: string; readonly offset: number; readonly length: number }) =>
    Promise<{ readonly facts: ArtifactFacts; readonly offset: number; readonly data: string }>
  readonly now?: () => number
  readonly log?: (message: string, fields?: Record<string, unknown>) => void
}

/** A card the desk can serve now. */
interface Served {
  readonly plugin: string
  readonly name: string
  readonly owner: string
  readonly card: string
  readonly label: string
  readonly body: PhoneCardBody
  readonly commands: ReadonlyMap<string, CommandContribution>
  readonly actions: PluginInstance['actions']
}

/** Text on a card is scrubbed, never shortened: the card's size was checked when the plugin showed it. */
const UNLIMITED = Number.MAX_SAFE_INTEGER

const refuse = (code: PhoneCardsRefusal, message: string): Error => Object.assign(new Error(message), { wireCode: code })

const digest = (value: string, length = 16): string => createHash('sha256').update(value).digest('hex').slice(0, length)

/** A button's name for pressing it: the same while its command and argument are. */
export const phoneButtonName = (command: string, argument: string): string => digest(`${command}\u0000${argument}`)

const words = (text: string): string => scrubText(text, UNLIMITED)

/** A plugin the phone may show: turned on, running, and granted `ui.phone` at install. */
const showsOnPhone = (plugin: PluginInstance): boolean =>
  plugin.enabled && plugin.state.type === 'active' && plugin.permissions.ui.phone === true

/** A plugin that may show cards and send notes now, with the names of the cards it shows. */
export interface PhonePlugin {
  readonly plugin: string
  readonly name: string
  readonly owner: string
  readonly cards: readonly string[]
}
const maybe = (text: string | undefined): string | undefined => text === undefined ? undefined : words(text)
const defined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as T

export class PhoneCards {
  readonly #ports: PhoneCardsPorts
  readonly #now: () => number
  /** When each card's content last changed, by `plugin/card`, as this desk saw it. */
  readonly #seen = new Map<string, { readonly revision: string; readonly at: number }>()

  constructor(ports: PhoneCardsPorts) {
    this.#ports = ports
    this.#now = ports.now ?? Date.now
  }

  async list(params: { readonly blockSet?: number }): Promise<PhoneCardsList> {
    const blockSet = this.#blockSet(params.blockSet)
    const served = this.#served()
    await this.#settle(served)
    await this.#ports.commands.refreshPhone()
    const plugins: PhoneCardsList['plugins'][number][] = []
    for (const one of served) {
      const summary = this.#summary(one)
      const last = plugins.at(-1)
      if (last?.plugin === one.plugin) plugins[plugins.length - 1] = { ...last, cards: [...last.cards, summary] }
      else plugins.push({ plugin: one.plugin, name: scrubText(one.name, PHONE_CARD_LABEL_CHARS), cards: [summary] })
    }
    return { v: 1, blockSet, plugins }
  }

  async read(params: { readonly plugin: string; readonly card: string; readonly blockSet?: number }): Promise<PhoneCard> {
    const served = this.#served()
    await this.#settle(served)
    return this.#card(this.#find(served, params.plugin, params.card), this.#blockSet(params.blockSet))
  }

  /** A card as a phone is sent it. */
  #card(one: Served, blockSet: number, summary = this.#summary(one)): PhoneCard {
    const { blocks, omitted } = phoneCardForSet(one.body, blockSet)
    return { v: 1, ...summary, plugin: one.plugin, name: scrubText(one.name, PHONE_CARD_LABEL_CHARS), blockSet, blocks: blocks.map(block => this.#block(one, block)), omitted }
  }

  async media(params: { readonly plugin: string; readonly card: string; readonly artifact: string; readonly offset?: number; readonly length?: number }): Promise<PhoneCardMedia> {
    const one = this.#find(this.#served(), params.plugin, params.card)
    const shown = one.body.blocks.find((block): block is Extract<PhoneBlock, { type: 'media' }> => block.type === 'media' && block.artifact === params.artifact)
    if (!shown) throw refuse('mediaGone', 'This card no longer shows that picture or video.')
    const length = Math.min(PHONE_CARD_MEDIA_PIECE_BYTES, Math.max(0, Math.trunc(params.length ?? 0)))
    const offset = Math.max(0, Math.trunc(params.offset ?? 0))
    let read: Awaited<ReturnType<PhoneCardsPorts['readArtifact']>>
    try { read = await this.#ports.readArtifact({ owner: one.owner, reference: shown.artifact, offset, length }) } catch {
      throw refuse('mediaGone', 'The desk no longer keeps that picture or video.')
    }
    // Only what the block says it is: an image block plays an image, a video block a video, and nothing else crosses.
    if (!read.facts.mimeType.startsWith(`${shown.kind}/`)) throw refuse('mediaGone', `That file is not ${shown.kind === 'image' ? 'a picture' : 'a video'}.`)
    return { artifact: shown.artifact, mimeType: read.facts.mimeType, size: read.facts.size, sha256: read.facts.sha256, offset: read.offset, data: length === 0 ? '' : read.data }
  }

  async press(params: { readonly plugin: string; readonly card: string; readonly button: string }): Promise<PhoneCardPress> {
    const one = this.#find(this.#served(), params.plugin, params.card)
    const { command, argument } = this.#button(one, params.button)
    const cardOf = (served: readonly Served[]): Served | undefined =>
      served.find(card => card.plugin === one.plugin && card.card === one.card && card.owner === one.owner)
    const hasButton = (card: Served): boolean =>
      this.#buttons(card).some(button => button.name === params.button && button.command === command && button.argument === argument)
    const result = await this.#ports.commands.press({
      surface: 'phone',
      key: JSON.stringify([one.plugin, one.card, params.button, command, argument]),
      scope: {},
      argument,
      target: () => {
        const card = cardOf(this.#served())
        const contribution = card?.commands.get(command)
        if (!card || !contribution || !hasButton(card)) return undefined
        const action = card.actions?.find(action => action.id === contribution.action)
        return { command: contribution, plugin: card.plugin, name: scrubText(card.name, PHONE_CARD_LABEL_CHARS), ...(action ? { action } : {}) }
      },
      gone: () => {
        const served = this.#served()
        const card = cardOf(served)
        if (card) return hasButton(card) ? '' : 'the button left the card'
        return served.some(current => current.owner === one.owner) ? 'the card was taken away' : 'the plugin stopped'
      },
      display: words,
    })
    if (result.status === 'ask') return result
    if (result.status === 'ran') return { status: 'ran' }
    if (result.status === 'declined') throw new Error(result.refusal)
    throw refuse('buttonGone', 'That button no longer does anything; read the card again.')
  }

  async answer(params: { readonly ask: string; readonly yes: boolean }): Promise<PhoneCardAnswer> {
    const status = await this.#ports.commands.answerFrom('phone', params.ask, params.yes)
    if (status === 'missing') throw refuse('buttonGone', 'That button no longer does anything; read the card again.')
    return { status }
  }

  // ------------------------------------------------------------ reading

  /**
   * Every card the desk can serve now: from a plugin that is turned on and
   * running and holds `ui.phone`, a panel that lists the desk and the phone,
   * whose data is a card by the phone's reading with buttons that name the
   * plugin's own commands, and that weighs no more than a card may as it is
   * sent. A plugin's second panel with a card name it already used is left
   * out, and so are its phone panels past `PHONE_CARDS_PER_PLUGIN`.
   */
  /** Every plugin the phone may show now, cards or none, in the desk's order: who may send a note, and to which card. */
  phonePlugins(): readonly PhonePlugin[] {
    const served = this.#served()
    return this.#ports.plugins().filter(showsOnPhone).map(plugin => {
      const owner = String(plugin.instanceId)
      return { plugin: plugin.identity.id, name: plugin.identity.name, owner, cards: served.filter(one => one.owner === owner).map(one => one.card) }
    })
  }

  /**
   * The desk's plugin jobs as Live Activity rows: those of plugins the phone may show, running before queued, the
   * oldest first, at most `PHONE_JOB_ROWS`, the rest counted. Null when none runs or waits.
   */
  jobRows(jobs: readonly PluginJob[], teamOf?: (run: string) => string | undefined): PhoneJobRows | null {
    const shown = new Map(this.#ports.plugins().filter(showsOnPhone).map(plugin => [plugin.identity.id, plugin.identity.name]))
    const live = jobs.filter(job => (job.state === 'running' || job.state === 'queued') && shown.has(job.plugin))
      .sort((a, b) => (a.state === b.state ? 0 : a.state === 'running' ? -1 : 1) || (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))
    if (live.length === 0) return null
    const rows = live.slice(0, PHONE_JOB_ROWS).map((job): PhoneJobRow => {
      const safe = (id: string | undefined) => id && /^[a-zA-Z0-9._:-]{1,128}$/.test(id)
      const step = job.flow
      const team = step && safe(step.run) ? teamOf?.(step.run) : undefined
      const flow = step?.kind === 'job' && safe(step.run) && safe(step.role) && Number.isSafeInteger(step.card) && step.card > 0
        ? { run: step.run, role: step.role, card: step.card, ...(safe(team) ? { team } : {}) } : undefined
      const fraction = job.progress?.fraction
      const message = job.progress?.message
      return defined({
        flow, plugin: job.plugin, name: scrub(shown.get(job.plugin)!, 60) || job.plugin, job: job.id,
        title: scrub(job.title, 80) || 'Job', state: job.state as 'queued' | 'running',
        fraction: typeof fraction === 'number' && Number.isFinite(fraction) ? Math.round(Math.min(1, Math.max(0, fraction)) * 100) / 100 : null,
        value: message ? scrub(message, 40) || undefined : undefined,
      })
    })
    return { rows, more: live.length - rows.length }
  }

  #served(): readonly Served[] {
    const served: Served[] = []
    for (const plugin of this.#ports.plugins()) {
      if (!showsOnPhone(plugin)) continue
      const owner = String(plugin.instanceId)
      const mine = plugin.contributions.filter(one => String(one.owner) === owner)
      // The commands as a press runs them: with no conversation, and the first of each name whose scope applies, as
      // the plugin host picks it. A command only a conversation has is no button on a phone.
      const commands = new Map<string, CommandContribution>()
      for (const one of mine) {
        if (one.kind !== 'command' || commands.has(one.name) || !scopeApplies(one.scope ?? GLOBAL_SCOPE, {})) continue
        commands.set(one.name, one)
      }
      const panels = mine.filter((one): one is UiContribution => one.kind === 'ui' && one.component === 'hd.panel'
        && scopeApplies(one.scope ?? GLOBAL_SCOPE, {})
        && Array.isArray(one.surfaces) && one.surfaces.includes('phone') && one.surfaces.includes('desk'))
        .sort((a, b) => a.order - b.order)
      const names = new Set<string>()
      for (const panel of panels) {
        if (names.size >= PHONE_CARDS_PER_PLUGIN) break
        const card = typeof panel.card === 'string' ? panel.card : phoneCardNameOf(panel.label)
        if (!PHONE_CARD_NAME.test(card) || names.has(card)) continue
        const check = phoneCardOf(panel.data, { commands: new Set(commands.keys()) })
        if (!check.ok) {
          this.#ports.log?.('a phone card was left out', { plugin: plugin.identity.id, card, reason: check.reason.slice(0, 200) })
          continue
        }
        const one: Served = { plugin: plugin.identity.id, name: plugin.identity.name, owner, card, label: panel.label, body: check.body, commands, actions: plugin.actions }
        // Weighed as it is sent, at its largest: buttons become names that say whether they ask, and the card's label,
        // name and title ride along. The plugin's data passing its own weighing does not make the card pass this one.
        const bytes = jsonBytes(this.#card(one, PHONE_BLOCK_SET, this.#summary(one, { revision: digest(''), at: Number.MAX_SAFE_INTEGER })))
        if (bytes > PHONE_CARD_MAX_BYTES) {
          this.#ports.log?.('a phone card was left out', { plugin: plugin.identity.id, card, reason: `${Math.ceil(bytes / 1024)} KB as sent` })
          continue
        }
        names.add(card)
        served.push(one)
      }
    }
    return served
  }

  #find(served: readonly Served[], plugin: string, card: string): Served {
    const one = served.find(each => each.plugin === plugin && each.card === card)
    if (!one) throw refuse('cardGone', 'This card is no longer on the desk.')
    return one
  }

  #buttons(one: Served): readonly { readonly name: string; readonly command: string; readonly argument: string }[] {
    return one.body.blocks.flatMap(block => block.type === 'actions'
      ? block.actions.map(button => ({ name: phoneButtonName(button.command, button.argument ?? ''), command: button.command, argument: button.argument ?? '' }))
      : [])
  }

  #button(one: Served, name: string): { readonly command: string; readonly argument: string } {
    const found = this.#buttons(one).find(button => button.name === name)
    if (!found || !one.commands.has(found.command)) throw refuse('buttonGone', 'That button is no longer on the card; read it again.')
    return found
  }

  #block(one: Served, block: PhoneBlock): PhoneCardBlock {
    switch (block.type) {
      case 'markdown': return { type: block.type, text: words(block.text) }
      case 'keyValue': return { type: block.type, entries: block.entries.map(entry => ({ label: words(entry.label), value: words(entry.value) })) }
      case 'list': return { type: block.type, items: block.items.map(item => defined({ label: words(item.label), hint: maybe(item.hint), done: item.done })) }
      case 'table': {
        // Columns are keyed by the desk, `c0` onward: a plugin's key is never sent, and keys the scrub would make alike stay apart.
        const keys = block.columns.map((_, index) => `c${index}`)
        return defined({
          type: block.type,
          columns: block.columns.map((column, index) => defined({ key: keys[index]!, label: words(column.label), align: column.align })),
          rows: block.rows.map(row => Object.fromEntries(block.columns.flatMap((column, index) => {
            const cell = Object.hasOwn(row, column.key) ? row[column.key] : undefined
            return typeof cell === 'string' ? [[keys[index]!, words(cell)]] : []
          }))),
          caption: maybe(block.caption),
          moreColumns: block.moreColumns,
        })
      }
      case 'actions': return {
        type: block.type,
        actions: block.actions.map(button => ({
          label: words(button.label),
          button: phoneButtonName(button.command, button.argument ?? ''),
          asks: one.commands.get(button.command)?.action !== undefined,
        })),
      }
      case 'progress': return defined({ type: block.type, label: words(block.label), fraction: block.fraction, value: maybe(block.value) })
      case 'chart': return defined({
        type: block.type, kind: block.kind, label: words(block.label),
        points: block.points.map(point => defined({ value: point.value, label: maybe(point.label) })),
        value: maybe(block.value),
      })
      case 'media': return defined({ type: block.type, kind: block.kind, artifact: block.artifact, alt: maybe(block.alt), caption: maybe(block.caption) })
    }
  }

  #summary(one: Served, seen = this.#seen.get(`${one.plugin}/${one.card}`)): { readonly card: string; readonly label: string; readonly title: string | null; readonly revision: string; readonly changedAt: number } {
    return {
      card: one.card,
      label: scrubText(one.label, PHONE_CARD_LABEL_CHARS),
      title: one.body.title === null ? null : scrubText(one.body.title, PHONE_CARD_TITLE_CHARS),
      revision: seen?.revision ?? '',
      changedAt: seen?.at ?? this.#now(),
    }
  }

  /** Notes when each card changed, and forgets the cards that are gone. */
  async #settle(served: readonly Served[]): Promise<void> {
    const now = this.#now()
    const keys = new Set<string>()
    for (const one of served) {
      const key = `${one.plugin}/${one.card}`
      keys.add(key)
      const revision = digest(JSON.stringify([one.label, one.body, [...one.commands.values()].map(command => [command.name, command.action ?? null])]))
      if (this.#seen.get(key)?.revision !== revision) this.#seen.set(key, { revision, at: now })
    }
    for (const key of [...this.#seen.keys()]) if (!keys.has(key)) this.#seen.delete(key)
  }

  #blockSet(asked: number | undefined): number {
    return typeof asked === 'number' && Number.isSafeInteger(asked) && asked >= 1 ? Math.min(asked, PHONE_BLOCK_SET) : 1
  }
}

/**
 * The `cards` topic: which plugins' cards changed, said at most once a second.
 * A plugin change only marks the feed; when the second is up it reads the list
 * again and names the plugins whose cards differ, those that went included.
 */
export interface PhoneCardsFeedOptions {
  readonly build: () => Promise<PhoneCardsList>
  readonly publish: (plugins: readonly string[]) => void
  readonly listening: () => boolean
  readonly intervalMs?: number
  readonly onError?: (error: unknown) => void
}

/** Each plugin's cards as one string that differs whenever a card is added, taken away, renamed or changed. */
const signatures = (list: PhoneCardsList): Map<string, string> =>
  new Map(list.plugins.map(plugin => [plugin.plugin, JSON.stringify([plugin.name, plugin.cards.map(card => [card.card, card.revision])])]))

export class PhoneCardsFeed {
  readonly #options: PhoneCardsFeedOptions
  #last = new Map<string, string>()
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  /** The cards as they were when the feed started, so the first change after it, a removal included, is told. */
  readonly #ready: Promise<void>

  constructor(options: PhoneCardsFeedOptions) {
    this.#options = options
    this.#ready = options.build().then(list => { this.#last = signatures(list) }).catch(error => options.onError?.(error))
  }

  poke(): void {
    if (this.#closed || this.#timer !== undefined) return
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.#run() }, this.#options.intervalMs ?? PHONE_CARDS_TOPIC_MS)
    this.#timer.unref?.()
  }

  close(): void {
    this.#closed = true
    if (this.#timer !== undefined) clearTimeout(this.#timer)
    this.#timer = undefined
  }

  async #run(): Promise<void> {
    await this.#ready
    try {
      const next = signatures(await this.#options.build())
      const moved = [...new Set([...next.keys(), ...this.#last.keys()])].filter(plugin => next.get(plugin) !== this.#last.get(plugin))
      this.#last = next
      if (!this.#closed && moved.length > 0 && this.#options.listening()) this.#options.publish(moved)
    } catch (error) { this.#options.onError?.(error) }
  }
}
