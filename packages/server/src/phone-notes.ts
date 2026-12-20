import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  PHONE_NOTE_MUTES,
  PHONE_NOTE_TITLE_CHARS,
  PHONE_NOTES_KEPT,
  PHONE_NOTES_PER_HOUR,
  type PhoneCardNote,
  type PhoneCardNotePlugin,
  type PhoneCardNotes,
} from '@harnessdesk/protocol'
import type { PluginNote, PluginNoteResult } from '@harnessdesk/cordis-host'
import type { PhonePlugin } from './phone-cards.js'
import { scrub } from './phone-redact.js'

/** A note's words as a phone reads them, in the list and in the push alike: scrubbed as card text is, one line. */
const said = (text: string): string => scrub(text, PHONE_NOTE_TITLE_CHARS)

/**
 * Plugins' notes to the person's phone (`ctx.notify`, `docs/phone-cards.md`).
 *
 * The desk sends a note under the plugin's name; the plugin never reaches a phone. Three of a plugin's notes reach
 * the phone in any hour. The rest are counted, and when the hour that held them is up the desk sends one summary
 * of them: how many, and the last one's title. A summary is the desk's and does not count against the next hour.
 *
 * Notes are kept in memory only, the newest `PHONE_NOTES_KEPT`, and a plugin that stops or is removed takes its
 * notes and its waiting summary with it. Each phone can mute a plugin; that choice is kept on disk, by phone, and a
 * phone that is removed loses its choices with it. Muting touches notes only: an ask is the desk's, and still comes.
 */

export interface PhoneNotesPorts {
  /** The plugins a phone may show now (`PhoneCards.phonePlugins`). */
  readonly plugins: () => readonly PhonePlugin[]
  /** The phones paired with this desk now, or null while the phone link is off (mutes are then left as they are). */
  readonly paired: () => readonly string[] | null
  /**
   * Hands a note to the phone link, which tells open phones and pushes it to the phones that can get a push and have
   * not muted its plugin (`mutedOn`). Null: the notes changed some other way, and open phones read them again.
   */
  readonly deliver: (note: PhoneCardNote | null, mutedOn: ReadonlySet<string>) => void
  /** Where the phones' mutes are kept. */
  readonly file: string
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (timer: unknown) => void
  readonly log?: (message: string, fields?: Record<string, unknown>) => void
}

const HOUR = 60 * 60_000

interface Fold {
  readonly owner: string
  count: number
  title: string
  card: string | null
  readonly timer: unknown
}

interface Stored {
  readonly v: 1
  /** Phone id to the plugin ids it muted. */
  readonly phones: Record<string, readonly string[]>
}

const noteId = (): string => randomBytes(16).toString('base64url')

const refuse = (code: string, message: string): Error => Object.assign(new Error(message), { wireCode: code })

export class PhoneNotes {
  readonly #ports: PhoneNotesPorts
  readonly #now: () => number
  readonly #setTimer: (fn: () => void, ms: number) => unknown
  readonly #clearTimer: (timer: unknown) => void
  /** Newest first. */
  #notes: PhoneCardNote[] = []
  /** When each plugin's notes of the last hour were sent, by plugin id. Kept across a restart of the plugin. */
  readonly #sent = new Map<string, number[]>()
  readonly #folds = new Map<string, Fold>()
  /** When each plugin's last summary went, by plugin id: one summary an hour, whatever the notes' own hour does. */
  readonly #summarised = new Map<string, number>()
  readonly #today = new Map<string, { day: string; sent: number; folded: number }>()
  #mutes: Map<string, Set<string>> | null = null
  #loading: Promise<Map<string, Set<string>>> | null = null
  #writes: Promise<void> = Promise.resolve()
  #closed = false

  constructor(ports: PhoneNotesPorts) {
    this.#ports = ports
    this.#now = ports.now ?? Date.now
    this.#setTimer = ports.setTimer ?? ((fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer })
    this.#clearTimer = ports.clearTimer ?? (timer => clearTimeout(timer as ReturnType<typeof setTimeout>))
  }

  /** A note from the plugin `owner` (its instance id), already checked by the kernel for its grant and its shape. */
  async send(owner: string, note: PluginNote): Promise<PluginNoteResult> {
    this.#sender(owner, note)
    const mutes = await this.#load()
    // Asked again once the mutes are read: a plugin that stopped, or a card that went, while the desk read them sends nothing.
    const plugin = this.#sender(owner, note)
    const now = this.#now()
    const today = this.#count(plugin.plugin, now)
    today.sent += 1
    const recent = (this.#sent.get(plugin.plugin) ?? []).filter(at => now - at < HOUR)
    if (recent.length >= PHONE_NOTES_PER_HOUR) {
      this.#sent.set(plugin.plugin, recent)
      today.folded += 1
      const fold = this.#folds.get(plugin.plugin)
      if (fold && fold.owner === owner) {
        fold.count += 1
        fold.title = said(note.title)
        fold.card = note.card ?? null
      } else {
        if (fold) this.#clearTimer(fold.timer)
        // The summary goes when the oldest of the hour's three leaves it, which is when the hour that held these is up,
        // and never within an hour of the plugin's last summary: three notes and one summary an hour, however they fall.
        const last = this.#summarised.get(plugin.plugin)
        const due = Math.max(recent[0]! + HOUR, last === undefined ? 0 : last + HOUR)
        const timer = this.#setTimer(() => this.#summarise(plugin.plugin), Math.max(1, due - now))
        this.#folds.set(plugin.plugin, { owner, count: 1, title: said(note.title), card: note.card ?? null, timer })
      }
      return { status: 'folded' }
    }
    recent.push(now)
    this.#sent.set(plugin.plugin, recent)
    this.#keep({ id: noteId(), plugin: plugin.plugin, name: said(plugin.name), title: said(note.title), card: note.card ?? null, at: now }, mutes)
    return { status: 'sent' }
  }

  /** The plugin that may send this note now, or a refusal saying why it may not. */
  #sender(owner: string, note: PluginNote): PhonePlugin {
    if (this.#closed) throw new Error('This desk sends no notes to a phone now.')
    const plugin = this.#ports.plugins().find(one => one.owner === owner)
    if (!plugin) throw new Error('This plugin cannot send notes now: it must be running and allowed to show cards on your phone.')
    if (note.card !== undefined && !plugin.cards.includes(note.card)) {
      throw new Error(`This plugin shows no phone card named "${note.card}".`)
    }
    return plugin
  }

  /** The notes this phone may read, newest first, and every plugin that may send it one. */
  async notes(params: { readonly phone?: string }): Promise<PhoneCardNotes> {
    const mutes = await this.#load()
    const plugins = this.#ports.plugins()
    this.#settle(plugins)
    await this.#prune(mutes)
    const muted = params.phone === undefined ? new Set<string>() : mutes.get(params.phone) ?? new Set<string>()
    const now = this.#now()
    return {
      v: 1,
      notes: this.#notes.filter(note => !muted.has(note.plugin)),
      plugins: plugins.map((plugin): PhoneCardNotePlugin => {
        const today = this.#count(plugin.plugin, now)
        return { plugin: plugin.plugin, name: said(plugin.name), muted: muted.has(plugin.plugin), today: today.sent, folded: today.folded }
      }),
    }
  }

  /** Mutes or unmutes a plugin's notes on this phone. Muting needs a plugin the phone may show now. */
  async mute(params: { readonly plugin: string; readonly muted: boolean; readonly phone?: string }): Promise<{ readonly muted: boolean }> {
    const phone = params.phone
    if (phone === undefined) throw new Error('Only a paired phone mutes a plugin, and only for itself.')
    const mutes = await this.#load()
    await this.#prune(mutes)
    const paired = this.#ports.paired()
    if (paired !== null && !paired.includes(phone)) throw new Error('This phone is not paired with this desk.')
    const mine = mutes.get(phone) ?? new Set<string>()
    if (params.muted) {
      if (!this.#ports.plugins().some(one => one.plugin === params.plugin)) {
        throw refuse('pluginGone', 'This plugin is not on the desk now.')
      }
      if (!mine.has(params.plugin) && mine.size >= PHONE_NOTE_MUTES) throw new Error(`A phone mutes at most ${PHONE_NOTE_MUTES} plugins.`)
      if (mine.has(params.plugin)) return { muted: true }
      mine.add(params.plugin)
      mutes.set(phone, mine)
    } else {
      if (!mine.delete(params.plugin)) return { muted: false }
      if (mine.size === 0) mutes.delete(phone)
    }
    await this.#save(mutes)
    this.#ports.deliver(null, new Set())
    return { muted: params.muted }
  }

  /** A plugin started, stopped or went: notes and summaries of plugins no longer shown are dropped. */
  settle(): void {
    if (this.#closed) return
    this.#settle(this.#ports.plugins())
  }

  close(): void {
    this.#closed = true
    for (const fold of this.#folds.values()) this.#clearTimer(fold.timer)
    this.#folds.clear()
  }

  #settle(plugins: readonly PhonePlugin[]): void {
    const owners = new Map(plugins.map(one => [one.plugin, one.owner]))
    for (const [plugin, fold] of this.#folds) {
      if (owners.get(plugin) === fold.owner) continue
      this.#clearTimer(fold.timer)
      this.#folds.delete(plugin)
    }
    const kept = this.#notes.filter(note => owners.has(note.plugin))
    if (kept.length === this.#notes.length) return
    this.#notes = kept
    this.#ports.deliver(null, new Set())
  }

  #summarise(plugin: string): void {
    const fold = this.#folds.get(plugin)
    this.#folds.delete(plugin)
    if (!fold || this.#closed) return
    const present = this.#ports.plugins().find(one => one.plugin === plugin && one.owner === fold.owner)
    if (!present) return
    const card = fold.card !== null && present.cards.includes(fold.card) ? fold.card : null
    const note: PhoneCardNote = { id: noteId(), plugin, name: said(present.name), title: fold.title, card, at: this.#now(), folded: fold.count }
    this.#summarised.set(plugin, note.at)
    void this.#load().then(mutes => { if (!this.#closed) this.#keep(note, mutes) }, error => {
      this.#ports.log?.('phone note mutes could not be read', { error: error instanceof Error ? error.name : 'error' })
    })
  }

  #keep(note: PhoneCardNote, mutes: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.#notes = [note, ...this.#notes].slice(0, PHONE_NOTES_KEPT)
    const mutedOn = new Set([...mutes].filter(([, plugins]) => plugins.has(note.plugin)).map(([phone]) => phone))
    this.#ports.deliver(note, mutedOn)
  }

  #count(plugin: string, now: number): { day: string; sent: number; folded: number } {
    const day = new Date(now).toDateString()
    let count = this.#today.get(plugin)
    if (!count || count.day !== day) {
      count = { day, sent: 0, folded: 0 }
      this.#today.set(plugin, count)
    }
    return count
  }

  async #load(): Promise<Map<string, Set<string>>> {
    if (this.#mutes) return this.#mutes
    this.#loading ??= (async () => {
      const mutes = new Map<string, Set<string>>()
      let text: string
      try { text = await readFile(this.#ports.file, 'utf8') } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.#ports.log?.('phone note mutes could not be read', { error: (error as NodeJS.ErrnoException).code ?? 'error' })
        return mutes
      }
      try {
        const stored = JSON.parse(text) as Partial<Stored>
        if (stored.v === 1 && typeof stored.phones === 'object' && stored.phones !== null) {
          for (const [phone, plugins] of Object.entries(stored.phones)) {
            if (!Array.isArray(plugins)) continue
            const kept = plugins.filter((one): one is string => typeof one === 'string').slice(0, PHONE_NOTE_MUTES)
            if (kept.length) mutes.set(phone, new Set(kept))
          }
        }
      } catch { this.#ports.log?.('phone note mutes could not be read', { error: 'parse' }) }
      return mutes
    })()
    this.#mutes = await this.#loading
    return this.#mutes
  }

  /** Drops the mutes of phones no longer paired. */
  async #prune(mutes: Map<string, Set<string>>): Promise<void> {
    const paired = this.#ports.paired()
    if (paired === null) return
    let changed = false
    for (const phone of [...mutes.keys()]) {
      if (paired.includes(phone)) continue
      mutes.delete(phone)
      changed = true
    }
    if (changed) await this.#save(mutes)
  }

  async #save(mutes: ReadonlyMap<string, ReadonlySet<string>>): Promise<void> {
    const stored: Stored = { v: 1, phones: Object.fromEntries([...mutes].map(([phone, plugins]) => [phone, [...plugins].sort()])) }
    const file = this.#ports.file
    const write = this.#writes.catch(() => {}).then(async () => {
      await mkdir(dirname(file), { recursive: true })
      // Write-then-rename, like the host's other files: a crash mid-write never leaves a file that will not parse.
      const temp = `${file}.${process.pid}.tmp`
      await writeFile(temp, `${JSON.stringify(stored, null, 2)}\n`)
      await rename(temp, file)
    })
    this.#writes = write.catch(() => {})
    await write
  }
}
