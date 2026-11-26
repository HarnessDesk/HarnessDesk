import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

/**
 * Downloads in a browser the desk drives over DevTools — a separate window —
 * where no download item is the desk's to pause. The browser saves each file
 * aside, under its download id (`Browser.setDownloadBehavior` `allowAndName`),
 * and this moves it into Downloads only once the person's word allows it, so
 * a refused file never lands where a person keeps files. A download nobody is
 * asked about — no turn of the conversation is running — is the person's own,
 * and lands as soon as it finishes.
 */
export interface HeldDownloadsOptions {
  /** Where the browser saves files while they are held. */
  readonly staging: string
  /** Where a kept file lands. */
  readonly downloads: string
  /**
   * Null when nobody is asked; otherwise whether the file may be kept.
   * `signal` is the download going away before an answer.
   */
  readonly ask: (url: string, signal: AbortSignal) => Promise<boolean> | null
  /** Stops a download still on its way; a refused one need not finish. */
  readonly cancel: (guid: string) => Promise<unknown>
}

interface Held {
  readonly name: string
  readonly controller: AbortController
  readonly allowed: Promise<boolean>
  finished: boolean
}

/** The browser's download ids: a uuid, never a path. */
const GUID = /^[0-9A-Za-z-]{1,64}$/

export class HeldDownloads {
  readonly #held = new Map<string, Held>()
  readonly #settling = new Set<Promise<void>>()

  constructor(private readonly options: HeldDownloadsOptions) {}

  /** One DevTools event; anything but a download's is ignored. */
  event(method: string, params: Readonly<Record<string, unknown>>): void {
    const guid = params['guid']
    if (typeof guid !== 'string' || !GUID.test(guid)) return
    if (method === 'Browser.downloadWillBegin') this.#begin(guid, params)
    else if (method === 'Browser.downloadProgress') this.#progress(guid, params['state'])
  }

  /** Every held file settled — kept or removed — for a test or a close. */
  async settled(): Promise<void> {
    while (this.#settling.size) await Promise.all([...this.#settling])
  }

  /**
   * The browser went away: nothing still held is kept, finished or not, and
   * nothing is still asked.
   */
  dispose(): void {
    for (const [guid, held] of this.#held) {
      held.controller.abort()
      rmSync(join(this.options.staging, guid), { force: true })
    }
    this.#held.clear()
  }

  #begin(guid: string, params: Readonly<Record<string, unknown>>): void {
    if (this.#held.has(guid)) return
    const url = typeof params['url'] === 'string' ? params['url'] : ''
    const controller = new AbortController()
    let asked: Promise<boolean> | null
    try {
      asked = this.options.ask(url, controller.signal)
    } catch {
      asked = Promise.resolve(false)
    }
    // A download that goes away, or a browser that closes, settles it as no.
    const withdrawn = new Promise<boolean>((resolve) => controller.signal.addEventListener('abort', () => resolve(false), { once: true }))
    const allowed = Promise.race([(asked ?? Promise.resolve(true)).catch(() => false), withdrawn])
    const held: Held = { name: downloadName(params['suggestedFilename']), controller, allowed, finished: false }
    this.#held.set(guid, held)
    void allowed.then((yes) => {
      if (!yes && !held.finished) void this.options.cancel(guid).catch(() => undefined)
    })
  }

  #progress(guid: string, state: unknown): void {
    if (state !== 'completed' && state !== 'canceled') return
    const held = this.#held.get(guid)
    if (!held || held.finished) return
    held.finished = true
    const staged = join(this.options.staging, guid)
    if (state === 'canceled') {
      this.#held.delete(guid)
      held.controller.abort()
      rmSync(staged, { force: true })
      return
    }
    // Finished before the person answered: it stays aside until they do.
    const settling = held.allowed.then((yes) => {
      if (!yes || held.controller.signal.aborted || !existsSync(staged)) {
        rmSync(staged, { force: true })
        return
      }
      mkdirSync(this.options.downloads, { recursive: true })
      moveFile(staged, uniquePath(this.options.downloads, held.name))
    }).catch(() => {
      rmSync(staged, { force: true })
    }).finally(() => {
      if (this.#held.get(guid) === held) this.#held.delete(guid)
      this.#settling.delete(settling)
    })
    this.#settling.add(settling)
  }
}

/** The server's name for the file, as a name and nothing more. */
export const downloadName = (suggested: unknown): string => {
  const raw = typeof suggested === 'string' ? suggested : ''
  const name = basename(raw.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 200)
  return name || 'download'
}

/** A second copy numbered rather than the first replaced, as the pane's are. */
const uniquePath = (dir: string, name: string): string => {
  const extension = extname(name)
  const stem = extension ? name.slice(0, -extension.length) : name
  for (let n = 0; ; n += 1) {
    const candidate = join(dir, n === 0 ? name : `${stem} (${n})${extension}`)
    if (!existsSync(candidate)) return candidate
  }
}

const moveFile = (from: string, to: string): void => {
  try {
    renameSync(from, to)
  } catch {
    // Another volume: copy, then take the held file away.
    copyFileSync(from, to)
    rmSync(from, { force: true })
  }
}
