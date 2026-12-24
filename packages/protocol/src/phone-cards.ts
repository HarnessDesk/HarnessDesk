import { artifactIdOf } from './plugin-jobs.js'

/**
 * Phone cards: a plugin's panel, drawn by the phone app from data.
 *
 * A plugin marks a panel for the phone (`surfaces: ['desk', 'phone']`, under
 * the `ui.phone` permission) and the desk sends the phone the panel's blocks
 * as JSON. The phone draws them with its own components; it runs nothing of
 * the plugin's and fetches nothing for it. Every button names one of the
 * plugin's own commands, and pressing it asks the desk to run that command.
 *
 * This file is the one reading of a panel as a card. The kernel uses it when
 * the plugin registers the panel, so a plugin hears what is wrong at once,
 * and the host uses it again for every card it serves, on data that may have
 * crossed from the plugin's own process. What it returns is built afresh from
 * the fields named here and nothing else, so a field a plugin adds never
 * reaches a phone. `docs/phone-cards.md` is the contract the phone follows.
 */

/**
 * The newest block set this desk can send. A phone says which set it draws,
 * and the desk never sends it a block from a newer one: it leaves such a block
 * out and says how many it left out, so the phone can say part of the card
 * needs a newer app.
 */
export const PHONE_BLOCK_SET = 1

/** A block as a phone card carries it. */
export type PhoneBlockType = 'markdown' | 'keyValue' | 'list' | 'table' | 'actions' | 'progress' | 'chart' | 'media'

/** The blocks each set adds. A phone that draws set n draws every block of sets 1 to n. */
export const PHONE_BLOCK_SETS: Readonly<Record<number, readonly PhoneBlockType[]>> = {
  1: ['markdown', 'keyValue', 'list', 'table', 'actions', 'progress', 'chart', 'media'],
}

/** The block set a block first appeared in. */
export const phoneBlockSetOf = (type: PhoneBlockType): number => {
  for (const [set, types] of Object.entries(PHONE_BLOCK_SETS)) if (types.includes(type)) return Number(set)
  return Number.POSITIVE_INFINITY
}

/** Blocks the desk draws and a phone never does. A panel that holds one cannot list the phone. */
export const DESK_ONLY_BLOCKS: readonly string[] = ['code', 'document', 'tree', 'diff']

/** The most a card may weigh, as the JSON the phone is sent. */
export const PHONE_CARD_MAX_BYTES = 64 * 1024
/** The columns of a table a phone shows: the first three. The desk sends no more, and says how many it left. */
export const PHONE_TABLE_COLUMNS = 3
/** At most this many blocks on one card, and this many rows, entries, items, buttons or points in one block. */
export const PHONE_CARD_MAX_BLOCKS = 64
export const PHONE_BLOCK_MAX_ROWS = 500
/** A card's label and its plugin's name, as a phone is sent them, in characters: longer is cut. */
export const PHONE_CARD_LABEL_CHARS = 80
/** A card's title, as a phone is sent it, in characters: longer is cut. */
export const PHONE_CARD_TITLE_CHARS = 120
/** The cards one plugin may show on a phone: its phone panels past these, in their order, stay on the desk. */
export const PHONE_CARDS_PER_PLUGIN = 16
/** A card's name: what a note names to open it. Lower-case letters, digits and hyphens. */
export const PHONE_CARD_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/

/** A panel's card name when the plugin gave none: its label, lower-cased, with hyphens for the rest. */
export const phoneCardNameOf = (label: string): string =>
  label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'card'

export interface PhoneButton {
  readonly label: string
  /** One of the plugin's own commands, without the slash. */
  readonly command: string
  readonly argument?: string
}

export type PhoneBlock =
  | { readonly type: 'markdown'; readonly text: string }
  | { readonly type: 'keyValue'; readonly entries: readonly { readonly label: string; readonly value: string }[] }
  | { readonly type: 'list'; readonly items: readonly { readonly label: string; readonly hint?: string; readonly done?: boolean }[] }
  | {
      readonly type: 'table'
      /** At most `PHONE_TABLE_COLUMNS`, in the panel's order. What a phone reads, the desk keys `c0` onward. */
      readonly columns: readonly { readonly key: string; readonly label: string; readonly align?: 'start' | 'end' }[]
      /** Each row keyed by column; a cell a row does not carry is empty. */
      readonly rows: readonly Readonly<Record<string, string>>[]
      readonly caption?: string
      /** How many of the panel's columns past the third were left out. */
      readonly moreColumns?: number
    }
  | { readonly type: 'actions'; readonly actions: readonly PhoneButton[] }
  | { readonly type: 'progress'; readonly label: string; readonly fraction: number | null; readonly value?: string }
  | {
      readonly type: 'chart'
      readonly kind: 'line' | 'bar'
      readonly label: string
      readonly points: readonly { readonly value: number; readonly label?: string }[]
      readonly value?: string
    }
  | {
      readonly type: 'media'
      readonly kind: 'image' | 'video'
      /** `artifact:<id>`, one of this plugin's artifacts; the phone reads its bytes through the desk. */
      readonly artifact: string
      readonly alt?: string
      readonly caption?: string
    }

/** A card's content as the phone draws it. */
export interface PhoneCardBody {
  readonly title: string | null
  readonly blocks: readonly PhoneBlock[]
}

export type PhoneCardCheck =
  | { readonly ok: true; readonly body: PhoneCardBody; readonly bytes: number }
  | { readonly ok: false; readonly reason: string }

export interface PhoneCardOptions {
  /** The plugin's own command names. Given, every button must name one of them. */
  readonly commands?: ReadonlySet<string>
}

class Refusal extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown, what: string): string => {
  if (typeof value !== 'string') throw new Refusal(`${what} is not text`)
  return value
}
const optionalText = (value: unknown, what: string): string | undefined =>
  value === undefined ? undefined : text(value, what)
const list = (value: unknown, what: string): readonly unknown[] => {
  if (!Array.isArray(value)) throw new Refusal(`${what} is not a list`)
  if (value.length > PHONE_BLOCK_MAX_ROWS) throw new Refusal(`${what} has more than ${PHONE_BLOCK_MAX_ROWS} entries`)
  return value
}
const record = (value: unknown, what: string): Record<string, unknown> => {
  if (!isRecord(value)) throw new Refusal(`${what} is not an object`)
  return value
}
/** Only the fields that are there: an absent optional field stays absent, never `undefined`. */
const defined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as T

const block = (raw: unknown, at: number, options: PhoneCardOptions): PhoneBlock => {
  const where = `block ${at + 1}`
  const value = record(raw, where)
  const type = value['type']
  if (typeof type !== 'string') throw new Refusal(`${where} has no type`)
  if (DESK_ONLY_BLOCKS.includes(type)) {
    throw new Refusal(`${where} is a ${type} block, which is drawn on the desk only; a panel that lists the phone cannot hold one`)
  }
  const named = `${where} (${type})`
  switch (type) {
    case 'markdown':
      return { type, text: text(value['text'], `${named} text`) }
    case 'keyValue':
      return {
        type,
        entries: list(value['entries'], `${named} entries`).map((entry, index) => {
          const one = record(entry, `${named} entry ${index + 1}`)
          return { label: text(one['label'], `${named} entry ${index + 1} label`), value: text(one['value'], `${named} entry ${index + 1} value`) }
        }),
      }
    case 'list':
      return {
        type,
        items: list(value['items'], `${named} items`).map((item, index) => {
          const one = record(item, `${named} item ${index + 1}`)
          if (one['done'] !== undefined && typeof one['done'] !== 'boolean') throw new Refusal(`${named} item ${index + 1} done is not true or false`)
          return defined({
            label: text(one['label'], `${named} item ${index + 1} label`),
            hint: optionalText(one['hint'], `${named} item ${index + 1} hint`),
            done: typeof one['done'] === 'boolean' ? one['done'] : undefined,
          })
        }),
      }
    case 'table': {
      const columns = list(value['columns'], `${named} columns`).map((column, index) => {
        const one = record(column, `${named} column ${index + 1}`)
        const raw = one['align']
        if (raw !== undefined && raw !== 'start' && raw !== 'end') throw new Refusal(`${named} column ${index + 1} align is not start or end`)
        const align: 'start' | 'end' | undefined = raw
        return defined({ key: text(one['key'], `${named} column ${index + 1} key`), label: text(one['label'], `${named} column ${index + 1} label`), align })
      })
      const shown = columns.slice(0, PHONE_TABLE_COLUMNS)
      const rows = list(value['rows'], `${named} rows`).map((row, index) => {
        const one = record(row, `${named} row ${index + 1}`)
        return Object.fromEntries(shown.flatMap((column) => {
          const cell = Object.hasOwn(one, column.key) ? one[column.key] : undefined
          return cell === undefined ? [] : [[column.key, text(cell, `${named} row ${index + 1} ${column.key}`)]]
        }))
      })
      return defined({
        type,
        columns: shown,
        rows,
        caption: optionalText(value['caption'], `${named} caption`),
        moreColumns: columns.length > shown.length ? columns.length - shown.length : undefined,
      })
    }
    case 'actions':
      return {
        type,
        actions: list(value['actions'], `${named} buttons`).map((action, index) => {
          const one = record(action, `${named} button ${index + 1}`)
          if (one['job'] !== undefined) {
            throw new Refusal(`${named} button ${index + 1} starts a job, which a phone card cannot: name a command that starts it`)
          }
          const command = text(one['command'], `${named} button ${index + 1} command`)
          if (options.commands && !options.commands.has(command)) {
            throw new Refusal(`${named} button ${index + 1} names /${command}, which is not one of this plugin's commands`)
          }
          return defined({ label: text(one['label'], `${named} button ${index + 1} label`), command, argument: optionalText(one['argument'], `${named} button ${index + 1} argument`) })
        }),
      }
    case 'progress': {
      const fraction = value['fraction']
      if (fraction !== null && (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1)) {
        throw new Refusal(`${named} fraction is not a number from 0 to 1, or null`)
      }
      return defined({ type, label: text(value['label'], `${named} label`), fraction, value: optionalText(value['value'], `${named} value`) })
    }
    case 'chart': {
      const kind = value['kind']
      if (kind !== 'line' && kind !== 'bar') throw new Refusal(`${named} kind is not line or bar`)
      return defined({
        type,
        kind,
        label: text(value['label'], `${named} label`),
        points: list(value['points'], `${named} points`).map((point, index) => {
          const one = record(point, `${named} point ${index + 1}`)
          const figure = one['value']
          if (typeof figure !== 'number' || !Number.isFinite(figure)) throw new Refusal(`${named} point ${index + 1} value is not a number`)
          return defined({ value: figure, label: optionalText(one['label'], `${named} point ${index + 1} label`) })
        }),
        value: optionalText(value['value'], `${named} value`),
      })
    }
    case 'image':
    case 'video': {
      const artifact = text(value['artifact'], `${named} artifact`)
      if (artifactIdOf(artifact) === null) throw new Refusal(`${named} artifact is not an artifact:<id> reference`)
      return defined({
        type: 'media' as const,
        kind: type,
        artifact,
        alt: type === 'image' ? optionalText(value['alt'], `${named} alt`) : undefined,
        caption: optionalText(value['caption'], `${named} caption`),
      })
    }
    default:
      throw new Refusal(`${where} is a ${JSON.stringify(type).slice(0, 40)} block, which is not one a phone card can hold`)
  }
}

/** The size of a value as the JSON a phone is sent, in bytes. */
export const jsonBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length

/**
 * A panel's data (`UiPanelData`) read as a phone card, or the reason it
 * cannot be one: a block a phone does not draw, a desk-only block, a button
 * that is not one of the plugin's commands, a field of the wrong shape, or a
 * card over `PHONE_CARD_MAX_BYTES`. Never throws, whatever it is handed.
 */
export const phoneCardOf = (data: unknown, options: PhoneCardOptions = {}): PhoneCardCheck => {
  try {
    const value = record(data, 'the panel data')
    const blocks = list(value['blocks'], 'the panel blocks')
    if (blocks.length > PHONE_CARD_MAX_BLOCKS) throw new Refusal(`the panel has more than ${PHONE_CARD_MAX_BLOCKS} blocks`)
    const title = value['title'] === undefined ? null : text(value['title'], 'the panel title')
    const body: PhoneCardBody = { title, blocks: blocks.map((one, index) => block(one, index, options)) }
    const bytes = jsonBytes(body)
    if (bytes > PHONE_CARD_MAX_BYTES) {
      throw new Refusal(`the card is ${Math.ceil(bytes / 1024)} KB, over the ${PHONE_CARD_MAX_BYTES / 1024} KB a phone card may weigh`)
    }
    return { ok: true, body, bytes }
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message }
    // A getter that throws, a cycle, a value JSON cannot say: data a card cannot be made from.
    return { ok: false, reason: 'the panel data could not be read as JSON' }
  }
}

/**
 * A card for a phone that draws `set`: the blocks it can draw, and how many it
 * cannot. A phone that said nothing draws the first set.
 */
export const phoneCardForSet = (body: PhoneCardBody, set: number | undefined): { readonly blocks: readonly PhoneBlock[]; readonly omitted: number } => {
  const draws = typeof set === 'number' && Number.isInteger(set) && set >= 1 ? set : 1
  const blocks = body.blocks.filter((one) => phoneBlockSetOf(one.type) <= draws)
  return { blocks, omitted: body.blocks.length - blocks.length }
}

// ------------------------------------------------------------ on the wire

/**
 * What a phone reads of cards, and how it presses a button. `docs/phone-cards.md`
 * is the contract in prose; these are its shapes.
 *
 * A button reaches the phone as its words and a name for pressing it, never
 * as the command and argument behind it: the phone presses what it was shown,
 * and the desk finds the command again on the card as it is now.
 */
export interface PhoneCardButton {
  readonly label: string
  /** What `phone/cards/press` names. The same while the button's command and argument stay the same. */
  readonly button: string
  /** Pressing it asks first: the command performs a step the plugin declared as needing a person. */
  readonly asks: boolean
}

/** A block as a phone is sent it: `PhoneBlock`, with an actions block's buttons as `PhoneCardButton`. */
export type PhoneCardBlock =
  | Exclude<PhoneBlock, { readonly type: 'actions' }>
  | { readonly type: 'actions'; readonly actions: readonly PhoneCardButton[] }

/** One card in the list: enough to draw its row and to know whether a held copy is current. */
export interface PhoneCardSummary {
  readonly card: string
  /** The panel's label on the desk. */
  readonly label: string
  readonly title: string | null
  /** Changes whenever the card's content does. */
  readonly revision: string
  /** When the desk last saw the card change, in ms since the epoch. */
  readonly changedAt: number
}

export interface PhoneCardPlugin {
  /** The plugin's manifest id. */
  readonly plugin: string
  readonly name: string
  readonly cards: readonly PhoneCardSummary[]
}

/** `phone/cards/list`: every running plugin with a card for the phone, in the order the desk lists plugins. */
export interface PhoneCardsList {
  readonly v: 1
  /** The block set the desk used for this phone: the lower of the phone's and the desk's. */
  readonly blockSet: number
  readonly plugins: readonly PhoneCardPlugin[]
}

/** `phone/cards/read`: one card, as the phone draws it. */
export interface PhoneCard extends PhoneCardSummary {
  readonly v: 1
  readonly plugin: string
  /** The plugin's name. */
  readonly name: string
  readonly blockSet: number
  readonly blocks: readonly PhoneCardBlock[]
  /** Blocks left out because they belong to a newer block set than the phone draws. */
  readonly omitted: number
}

/** `phone/cards/media`: a piece of an artifact a media block on the card shows. */
export interface PhoneCardMedia {
  readonly artifact: string
  readonly mimeType: string
  /** The whole artifact, in bytes. */
  readonly size: number
  /** Hex SHA-256 of the whole artifact, to check the pieces once they are joined. */
  readonly sha256: string
  readonly offset: number
  /** Base64; empty past the end, or when no length was asked for. */
  readonly data: string
}

/** The desk's question for a button whose command performs a declared step. */
export interface PhoneCardAsk {
  /** What `phone/cards/answer` names. */
  readonly ask: string
  /** The step in its own words: "Close every open position". */
  readonly sentence: string
  readonly plugin: string
  readonly name: string
  readonly undoable: boolean
  /** After this, the question is gone and an answer is refused with `askGone`. */
  readonly expiresAt: number
}

/** The same question on the desk. `unnamed` when the command names no declared step, which only a plugin's screen is asked about. */
export interface CommandAsk extends PhoneCardAsk { readonly unnamed?: true }

/** The longest argument a plugin's screen may ask to run a command with: the person is shown all of it. */
export const SCREEN_ARGUMENT_CHARS = 1_000

export type PhoneCardPress = { readonly status: 'ran' } | { readonly status: 'ask'; readonly ask: PhoneCardAsk }
export interface PhoneCardAnswer { readonly status: 'ran' | 'declined' }

/** The most of an artifact one `phone/cards/media` answer carries, before base64. */
export const PHONE_CARD_MEDIA_PIECE_BYTES = 512 * 1024
/** How long a phone's question waits for its answer. */
export const PHONE_CARD_ASK_MS = 5 * 60_000
/** The least time between two `cards` topic events. */
export const PHONE_CARDS_TOPIC_MS = 1000
/** A button's name for pressing it: hex. */
export const PHONE_CARD_BUTTON = /^[0-9a-f]{16}$/

/**
 * Refusals with a way out. `cardGone`: the plugin stopped, was removed or no
 * longer shows the card, so the phone drops it. `buttonGone`: the card changed
 * and no longer has that button, so the phone reads it again. `askGone`: the
 * question expired, was answered, or its card or button went. `mediaGone`: the
 * card no longer shows that artifact, or the desk no longer keeps it.
 * `pluginGone`: a mute named a plugin the desk no longer runs.
 */
export type PhoneCardsRefusal = 'cardGone' | 'buttonGone' | 'askGone' | 'mediaGone' | 'pluginGone'

// ------------------------------------------------------------ notes and job rows

/** Notes from one plugin that reach a phone in an hour; the rest are folded into one summary when the hour is up. */
export const PHONE_NOTES_PER_HOUR = 3
/** A note's title, one line. */
export const PHONE_NOTE_TITLE_CHARS = 120
/** Notes the desk keeps for phones to read, newest first, across every plugin, in memory only. */
export const PHONE_NOTES_KEPT = 50
/** Plugins a phone may mute. */
export const PHONE_NOTE_MUTES = 256
/** Plugin jobs a phone's Live Activity shows as rows; the rest are counted. */
export const PHONE_JOB_ROWS = 2

/**
 * A note a plugin sent through the desk (`ctx.notify`). `id` is also the id of the push that carried it, so a phone
 * that got both shows one. A summary stands for the notes past the hour's three: `folded` is how many, and `title` is
 * the last of them.
 */
export interface PhoneCardNote {
  readonly id: string
  readonly plugin: string
  readonly name: string
  readonly title: string
  /** The plugin's card a tap opens; null opens the plugin's cards. */
  readonly card: string | null
  /** Epoch milliseconds. */
  readonly at: number
  readonly folded?: number
}

/** A plugin that may send this phone notes, as the phone's notification settings list it. */
export interface PhoneCardNotePlugin {
  readonly plugin: string
  readonly name: string
  /** This phone muted it: its notes reach neither this phone's list nor its pushes. Asks are the desk's and still come. */
  readonly muted: boolean
  /** Notes sent since midnight on the desk, and how many of them were folded into a summary. */
  readonly today: number
  readonly folded: number
}

export interface PhoneCardNotes {
  readonly v: 1
  /** Newest first, of running plugins this phone has not muted. */
  readonly notes: readonly PhoneCardNote[]
  readonly plugins: readonly PhoneCardNotePlugin[]
}

/**
 * One plugin job as a row of the desk's Live Activity: the job's title, how far it is (`fraction`, 0 to 1, or null when
 * the job has not said), and the plugin's own short figure or message.
 */
export interface PhoneJobRow {
  readonly flow?: { readonly run: string; readonly team?: string; readonly role: string; readonly card: number }
  readonly plugin: string
  readonly name: string
  readonly job: string
  readonly title: string
  readonly state: 'queued' | 'running'
  readonly fraction: number | null
  readonly value?: string
}

/** Up to `PHONE_JOB_ROWS` rows, running before queued and the oldest first; `more` counts the rest. */
export interface PhoneJobRows {
  readonly rows: readonly PhoneJobRow[]
  readonly more: number
}
