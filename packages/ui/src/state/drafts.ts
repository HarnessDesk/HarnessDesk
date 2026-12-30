/** Conversation and project drafts, their one reload mirror, and what the desk keeps of them over a quit. */
import type { RuntimeId, SessionKey, UnsentMessage, WorkspaceEntry } from '@harnessdesk/protocol'
import { isChatFolder } from '../lib/chats'
import { newSessionRootOf } from '../lib/projects'

/** One attached chip, as the composer holds it. Image bytes never enter storage. */
export interface DraftAttachment {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly kind: 'file' | 'image' | 'skill' | 'session' | 'context' | 'note'
  readonly contextId?: string
  readonly ref?: string
  readonly text?: string
  readonly runtime?: RuntimeId
}

/** What the composer would send: the words and the chips beside them. */
export interface Draft {
  readonly text: string
  readonly attachments: readonly DraftAttachment[]
  /** True when an image is present in memory but omitted from the reload mirror. */
  readonly imagesWillBeLostOnReload?: boolean
  /** Why this message is back in the box after it was sent. It goes where the message goes, a reload included. */
  readonly refusal?: string
  /** Who a Team's message is for, so words that come back are never sent to more people than they were written for. */
  readonly to?: readonly SessionKey[]
  /** What each of them was called, for one who has left by the time the words come back. */
  readonly names?: Readonly<Record<string, string>>
  /** New Team's second field, Done when. */
  readonly done?: string
}

export type RecoverableAttachment = Omit<DraftAttachment, 'id'> & { readonly id?: string }

/** A refused, displaced, or unsaved draft which can be restored to its origin. */
export interface RecoverableDraft {
  readonly id: number
  readonly sourceId?: string
  readonly originQueueRowId?: string
  readonly createdAt: number
  readonly reason: 'refused' | 'saved' | 'edit'
  readonly text: string
  readonly attachments: readonly RecoverableAttachment[]
  readonly detail: string
  /** See `Draft.refusal`: shown again beside the words once they are restored. */
  readonly refusal?: string
}

export type NewRecoverableDraft = Omit<RecoverableDraft, 'id' | 'createdAt' | 'reason' | 'attachments'> & {
  readonly id?: number
  readonly createdAt?: number
  readonly reason?: RecoverableDraft['reason']
  readonly attachments: readonly RecoverableAttachment[]
}

interface StoredDrafts {
  readonly live?: Draft
  readonly recoverable: readonly RecoverableDraft[]
}

/** Where drafts outlive the window: its own storage goes with it, so the desk keeps them (`app/unsent/*`). */
export interface DeskDrafts {
  read(): Promise<readonly UnsentMessage[]>
  /**
   * What one box holds now, or null for nothing. `again` for words that did not change here since the desk had them:
   * another window can have sent them. False when it is too long to be kept.
   */
  keep(key: string, draft: UnsentMessage['draft'] | null, again: boolean): Promise<boolean>
}

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const STORAGE_KEY = 'harnessdesk:drafts:v1'
const LEGACY_STORAGE_KEY = 'harnessdesk:recoverable-drafts:v1'
/** A print of what the desk last had of each box, beside the mirror: a reload tells by it which words are still untold. */
const TOLD_KEY = 'harnessdesk:drafts:told:v1'
const WRITE_DELAY_MS = 250
/** Typing that never pauses is written this long after its first unwritten change at the latest. */
const WRITE_LATEST_MS = 1_000
const MEMORY_ONLY = ' Not saved for a reload — it stays only while this window is open.'
/** Recoveries from a refused first send have no conversation to own them yet. */
export const UNSCOPED_RECOVERY_KEY = '\u0000new-session' as SessionKey
const LEGACY_NEW_SESSION_DRAFT_KEY = '\u0000new-session-live' as SessionKey
/** New session remembers one draft per project, including one for No folder. */
export const newSessionDraftKey = ({ workspace, chatsFolderRoots }: {
  readonly workspace: WorkspaceEntry | null
  readonly chatsFolderRoots: readonly string[]
}): SessionKey => {
  const folder = workspace?.realPath ?? workspace?.path
  const project = folder && !isChatFolder(folder, chatsFolderRoots) ? newSessionRootOf(workspace, folder) : null
  return `\u0000new-session-live:${JSON.stringify(project)}` as SessionKey
}
/** The Lead composer's live words. One Lead, one draft; an empty box is kept as no draft. */
export const LEAD_DRAFT_KEY = '\u0000lead-live' as SessionKey
/** The message being written in a Team, one per Team. */
export const teamDraftKey = (room: string): SessionKey => `\u0000team-live:${room}` as SessionKey
/** What is written in a project's New Team and not started. */
export const newTeamDraftKey = (root: string): SessionKey => `\u0000new-team:${root}` as SessionKey

const empty = (draft: Draft): boolean =>
  draft.text.trim() === '' && draft.attachments.length === 0 && !draft.imagesWillBeLostOnReload && !draft.done?.trim()
const defaultStorage = (): StorageLike | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

const printOf = (text: string): string => {
  let sum = 0
  for (let at = 0; at < text.length; at += 1) sum = (Math.imul(sum, 31) + text.charCodeAt(at)) | 0
  return `${text.length}:${sum}`
}

const copyDraft = (draft: Draft): Draft => ({
  text: draft.text,
  attachments: [...draft.attachments],
  ...(draft.imagesWillBeLostOnReload ? { imagesWillBeLostOnReload: true } : {}),
  ...(draft.refusal ? { refusal: draft.refusal } : {}),
  ...(draft.to?.length ? { to: [...draft.to], ...(draft.names ? { names: draft.names } : {}) } : {}),
  ...(draft.done ? { done: draft.done } : {}),
})

const parseDraft = (value: unknown): Draft | null => {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<Draft>
  if (typeof candidate.text !== 'string' || !Array.isArray(candidate.attachments)) return null
  return {
    text: candidate.text,
    attachments: candidate.attachments.flatMap((item, index): DraftAttachment[] =>
      Boolean(item && typeof item === 'object' && typeof item.name === 'string' &&
        typeof item.path === 'string' && typeof item.kind === 'string' && item.kind !== 'image')
        ? [{ ...item, id: typeof (item as DraftAttachment).id === 'string' ? (item as DraftAttachment).id : `restored-${index}` } as DraftAttachment]
        : [],
    ),
    ...(candidate.imagesWillBeLostOnReload === true ? { imagesWillBeLostOnReload: true } : {}),
    ...(typeof candidate.refusal === 'string' ? { refusal: candidate.refusal } : {}),
    ...(Array.isArray(candidate.to) && candidate.to.length > 0 && candidate.to.every(one => typeof one === 'string') ? { to: candidate.to as unknown as readonly SessionKey[] } : {}),
    ...(candidate.names && typeof candidate.names === 'object' ? { names: Object.fromEntries(Object.entries(candidate.names).filter(([, name]) => typeof name === 'string')) } : {}),
    ...(typeof candidate.done === 'string' ? { done: candidate.done } : {}),
  }
}

const parseRecoverable = (value: unknown, nextId: () => number): RecoverableDraft | null => {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<RecoverableDraft>
  const draft = parseDraft(candidate)
  if (!draft || typeof candidate.detail !== 'string') return null
  const imageWasDropped = Array.isArray(candidate.attachments) && candidate.attachments.some((item) =>
    Boolean(item && typeof item === 'object' && (item as DraftAttachment).kind === 'image'),
  )
  return {
    id: typeof candidate.id === 'number' ? candidate.id : nextId(),
    ...(typeof candidate.sourceId === 'string' ? { sourceId: candidate.sourceId } : {}),
    ...(typeof candidate.originQueueRowId === 'string' ? { originQueueRowId: candidate.originQueueRowId } : {}),
    createdAt: typeof candidate.createdAt === 'number' ? candidate.createdAt : Date.now(),
    reason: candidate.reason === 'saved' || candidate.reason === 'edit' ? candidate.reason : 'refused',
    text: draft.text,
    attachments: draft.attachments,
    ...(draft.refusal ? { refusal: draft.refusal } : {}),
    detail: imageWasDropped && !candidate.detail.toLowerCase().includes('image')
      ? `${candidate.detail} Images are not kept across a reload.`
      : candidate.detail,
  }
}

/** What was stored for one box, or null when it holds nothing. */
const parseStored = (value: unknown, nextId: () => number): { live?: Draft; recoverable: RecoverableDraft[] } | null => {
  if (!value || typeof value !== 'object') return null
  const stored = value as Partial<StoredDrafts>
  const live = parseDraft(stored.live)
  const recoverable = Array.isArray(stored.recoverable) ? stored.recoverable.flatMap((item) => parseRecoverable(item, nextId) ?? []) : []
  return live || recoverable.length > 0 ? { ...(live ? { live } : {}), recoverable } : null
}

const safeAttachments = (attachments: readonly RecoverableAttachment[]): readonly DraftAttachment[] =>
  attachments
    .filter((attachment) => attachment.kind !== 'image' && !attachment.path.startsWith('data:'))
    .map((attachment, index) => ({ ...attachment, id: attachment.id ?? `draft-${index}` }))

/**
 * Every kind of unsent draft for a conversation, with one sessionStorage
 * mirror. Writes are coalesced; clearing and removal are written immediately.
 * Each write also tells the desk which boxes changed (`connect`), so the words
 * are there again after a quit, when this window's storage is gone.
 */
export class Drafts {
  readonly #entries = new Map<SessionKey, { live?: Draft; recoverable: RecoverableDraft[] }>()
  readonly #forgotten = new Set<SessionKey>()
  readonly #recoverableListeners = new Set<() => void>()
  #revision = 0
  get revision(): number { return this.#revision }
  readonly #storage: StorageLike | null
  readonly #onMemoryOnly?: () => void
  readonly #onTooLong?: () => void
  #desk: DeskDrafts | null = null
  /** What the desk holds of each box, as text; null until it has said so. What differs from it is told. */
  #told: Map<string, string> | null = null
  /** What the desk had of a box when this window was loaded, or when the desk last went away: told as it is, it is told again. */
  readonly #older = new Map<string, string>()
  readonly #prints = new Map<string, string>()
  /** The boxes this window's own storage had: a reload, which knows them better than the desk. */
  readonly #mirrored: ReadonlySet<SessionKey>
  readonly #adoptedListeners = new Set<() => void>()
  #adopted = 0
  /** How often the desk's kept drafts came in: a box drawn before then reads its own again. */
  get adopted(): number { return this.#adopted }
  #nextId = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #latest: ReturnType<typeof setTimeout> | undefined
  #memoryOnly = false

  constructor(storage: StorageLike | null = defaultStorage(), options: { onMemoryOnly?: () => void; onTooLong?: () => void } = {}) {
    this.#storage = storage
    this.#onMemoryOnly = options.onMemoryOnly
    this.#onTooLong = options.onTooLong
    this.#read()
    this.#mirrored = new Set(this.#entries.keys())
    this.#readPrints()
    const unassigned = this.live(LEGACY_NEW_SESSION_DRAFT_KEY)
    if (unassigned) {
      this.addRecoverable(UNSCOPED_RECOVERY_KEY, {
        ...unassigned, reason: 'saved', detail: 'Saved before drafts were kept by project. Restore it in the project you choose.',
      })
      this.setLive(LEGACY_NEW_SESSION_DRAFT_KEY, { text: '', attachments: [] })
    }
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.#write)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.#onVisibilityChange)
  }

  #entry(key: SessionKey): { live?: Draft; recoverable: RecoverableDraft[] } {
    let entry = this.#entries.get(key)
    if (!entry) {
      entry = { recoverable: [] }
      this.#entries.set(key, entry)
    }
    return entry
  }

  #read(): void {
    if (!this.#storage) return
    let raw: unknown
    try {
      raw = JSON.parse(this.#storage.getItem(STORAGE_KEY) ?? 'null')
    } catch {
      raw = null
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        const stored = parseStored(value, () => ++this.#nextId)
        if (!stored) continue
        this.#nextId = Math.max(this.#nextId, ...stored.recoverable.map((item) => item.id))
        this.#entries.set(key as SessionKey, stored)
      }
      return
    }
    // Upgrade #1167's original mirror without losing drafts already in this tab.
    try {
      const legacy: unknown = JSON.parse(this.#storage.getItem(LEGACY_STORAGE_KEY) ?? 'null')
      if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return
      for (const [key, values] of Object.entries(legacy)) {
        if (!Array.isArray(values)) continue
        const recoverable = values.flatMap((item) => {
          const parsed = parseRecoverable(item, () => ++this.#nextId)
          if (parsed) this.#nextId = Math.max(this.#nextId, parsed.id)
          return parsed ? [parsed] : []
        })
        if (recoverable.length) this.#entries.set(key as SessionKey, { recoverable })
      }
    } catch {
      // A malformed or unavailable legacy value is simply absent.
    }
  }

  #readPrints(): void {
    let prints: unknown = null
    try { prints = JSON.parse(this.#storage?.getItem(TOLD_KEY) ?? 'null') } catch { /* None: every box is told as new. */ }
    if (!prints || typeof prints !== 'object') return
    for (const [key, draft] of Object.entries(this.#serialized())) {
      const text = JSON.stringify(draft), print = printOf(text)
      if ((prints as Record<string, unknown>)[key] !== print) continue
      this.#older.set(key, text)
      this.#prints.set(key, print)
    }
  }

  /** The desk has just this of these boxes now, or nothing. */
  #deskHas(boxes: Iterable<readonly [string, string | undefined]>): void {
    for (const [key, text] of boxes) {
      if (text === undefined) this.#prints.delete(key)
      else this.#prints.set(key, printOf(text))
    }
    try { this.#storage?.setItem(TOLD_KEY, JSON.stringify(Object.fromEntries(this.#prints))) } catch { /* A reload tells these words as new. */ }
  }

  #serialized(): Record<string, StoredDrafts> {
    const result: Record<string, StoredDrafts> = {}
    for (const [key, entry] of this.#entries) {
      const live = entry.live
      const recoverable = entry.recoverable
      if (!live && recoverable.length === 0) continue
      const attachments = live ? safeAttachments(live.attachments) : []
      const imageOmitted = Boolean(live && attachments.length !== live.attachments.length)
      result[key] = {
        ...(live
          ? {
              live: {
                text: live.text,
                attachments,
                ...(live.imagesWillBeLostOnReload || imageOmitted ? { imagesWillBeLostOnReload: true } : {}),
                ...(live.refusal ? { refusal: live.refusal } : {}),
                ...(live.to?.length ? { to: live.to, ...(live.names ? { names: live.names } : {}) } : {}),
                ...(live.done ? { done: live.done } : {}),
              },
            }
          : {}),
        recoverable: recoverable.map((item) => {
          const attachments = safeAttachments(item.attachments)
          const droppedImage = attachments.length !== item.attachments.length
          return {
            ...item,
            attachments,
            detail: droppedImage && !item.detail.toLowerCase().includes('image')
              ? `${item.detail} Images are not kept across a reload.`
              : item.detail,
          }
        }),
      }
    }
    return result
  }

  /**
   * The desk's kept drafts, each time the connection opens, and from then on what changes here. The first time they
   * come into this window: into an empty box as they were, and beside words typed meanwhile under Restore. Later the
   * window knows better, and a box it emptied while the desk was away is emptied there.
   */
  async connect(desk: DeskDrafts): Promise<void> {
    const before = this.#told
    this.#desk = desk
    this.#told = null
    for (const [key, text] of before ?? []) this.#older.set(key, text)
    let kept: readonly UnsentMessage[]
    try { kept = await desk.read() } catch (error) {
      if (this.#desk === desk && !this.#told) this.#told = before
      throw error
    }
    if (this.#desk !== desk || !Array.isArray(kept)) return
    const told = new Map<string, string>()
    for (const { key: name, draft } of kept) {
      const key = name as SessionKey
      if (this.#adopted > 0 && !before?.has(name) && !this.#entries.has(key)) continue
      told.set(name, JSON.stringify(draft))
      if (this.#adopted > 0 || this.#mirrored.has(key) || this.#forgotten.has(key)) continue
      const stored = parseStored(draft, () => ++this.#nextId)
      if (!stored) continue
      const entry = this.#entry(key)
      const beside = stored.live && entry.live && stored.live.text !== entry.live.text ? [{ ...stored.live, reason: 'saved' as const, detail: 'Saved when another draft took its place.' }] : []
      if (stored.live && !entry.live) entry.live = stored.live
      entry.recoverable = [...[...stored.recoverable, ...beside].map((item) => ({ createdAt: Date.now(), ...item, id: ++this.#nextId })), ...entry.recoverable]
    }
    this.#told = told
    const own = this.#serialized()
    this.#deskHas([...told].filter(([key, text]) => JSON.stringify(own[key]) === text))
    this.#adopted++
    for (const listener of this.#adoptedListeners) listener()
    this.#emitRecoverableChange()
    this.#write()
  }

  onAdopted = (listener: () => void): (() => void) => {
    this.#adoptedListeners.add(listener)
    return () => { this.#adoptedListeners.delete(listener) }
  }

  /** Tells the desk of each box that no longer holds what the desk has. One it did not take is told again with the next change. */
  #tell(stored: Readonly<Record<string, StoredDrafts>>): void {
    const desk = this.#desk, told = this.#told
    if (!desk || !told) return
    for (const key of new Set([...told.keys(), ...Object.keys(stored)])) {
      const draft = stored[key], text = draft && JSON.stringify(draft), before = told.get(key)
      if (text === before) continue
      const hold = (value: string | undefined): void => { if (value === undefined) told.delete(key); else told.set(key, value) }
      hold(text)
      const again = text !== undefined && this.#older.get(key) === text
      if (!again) this.#older.delete(key)
      desk.keep(key, draft ? { ...draft } : null, again).then(
        (kept) => { this.#older.delete(key); this.#deskHas([[key, kept ? text : undefined]]); if (!kept) this.#onTooLong?.() },
        () => { if (told.get(key) === text) hold(before) },
      )
    }
  }

  #write = (): void => {
    clearTimeout(this.#timer)
    clearTimeout(this.#latest)
    this.#latest = undefined
    const stored = this.#serialized()
    this.#tell(stored)
    if (!this.#storage) return
    try {
      this.#storage.setItem(STORAGE_KEY, JSON.stringify(stored))
      try { this.#storage.removeItem(LEGACY_STORAGE_KEY) } catch { /* best effort migration cleanup */ }
    } catch {
      // What was kept before stays: it is every other draft as well, and an
      // older version of this one is better than none after a reload.
      if (!this.#memoryOnly) {
        this.#memoryOnly = true
        for (const entry of this.#entries.values()) {
          entry.recoverable = entry.recoverable.map((item) => item.detail.endsWith(MEMORY_ONLY)
            ? item
            : { ...item, detail: `${item.detail}${MEMORY_ONLY}` })
        }
        this.#onMemoryOnly?.()
        this.#emitRecoverableChange()
      }
    }
  }

  #scheduleWrite(): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(this.#write, WRITE_DELAY_MS)
    this.#latest ??= setTimeout(this.#write, WRITE_LATEST_MS)
  }

  #onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') this.#write()
  }

  #emitRecoverableChange(): void {
    this.#revision++
    for (const listener of this.#recoverableListeners) listener()
  }

  onRecoverableChange(listener: () => void): () => void {
    this.#recoverableListeners.add(listener)
    return () => this.#recoverableListeners.delete(listener)
  }

  /** The unsent draft, or null. */
  live(key: SessionKey): Draft | null {
    return this.#entries.get(key)?.live ?? null
  }

  /** A person explicitly changed where the message already in the box should go. */
  moveLive(from: SessionKey, to: SessionKey): void {
    if (from === to || this.#forgotten.has(to)) return
    const draft = this.live(from)
    if (!draft) return
    const displaced = this.live(to)
    if (displaced) this.addRecoverable(to, { ...displaced, reason: 'saved', detail: 'Saved when another draft took its place.' })
    this.setLive(to, draft)
    this.setLive(from, { text: '', attachments: [] })
  }

  /** Keep what is typed now. Empty drafts delete the mirror synchronously. */
  setLive(key: SessionKey, draft: Draft): void {
    if (this.#forgotten.has(key)) return
    const isEmpty = empty(draft)
    // An empty write with no live draft still flushes the mirror, but does not
    // change the draft state that transcript recovery fences protect.
    if (!isEmpty || this.#entries.get(key)?.live) this.#revision++
    const entry = this.#entry(key)
    if (isEmpty) {
      delete entry.live
      this.#write()
    } else {
      const copied = copyDraft(draft)
      entry.live = draft.attachments.some((attachment) => attachment.kind === 'image')
        ? { ...copied, imagesWillBeLostOnReload: true }
        : copied
      this.#scheduleWrite()
    }
    this.#prune(key, entry)
  }

  #prune(key: SessionKey, entry: { live?: Draft; recoverable: RecoverableDraft[] }): void {
    if (!entry.live && entry.recoverable.length === 0) this.#entries.delete(key)
  }

  /** Add a refusal or displacement to this conversation's Restore list. */
  addRecoverable(key: SessionKey, draft: NewRecoverableDraft): RecoverableDraft | null {
    if (this.#forgotten.has(key)) return null
    const id = draft.id ?? ++this.#nextId
    this.#nextId = Math.max(this.#nextId, id)
    const entry = this.#entry(key)
    const recoverable: RecoverableDraft = {
      ...draft,
      id,
      createdAt: draft.createdAt ?? Date.now(),
      reason: draft.reason ?? (draft.sourceId || draft.originQueueRowId ? 'edit' : 'refused'),
      attachments: draft.attachments.map((attachment, index) => ({
        ...attachment,
        id: attachment.id ?? `recoverable-${id}-${index}`,
      })),
    }
    entry.recoverable = [...entry.recoverable, recoverable]
    this.#emitRecoverableChange()
    this.#scheduleWrite()
    return recoverable
  }

  recoverable(key: SessionKey): readonly RecoverableDraft[] {
    return this.#entries.get(key)?.recoverable ?? []
  }

  recoverableSnapshot(): ReadonlyMap<SessionKey, readonly RecoverableDraft[]> {
    const result = new Map<SessionKey, readonly RecoverableDraft[]>()
    for (const [key, entry] of this.#entries) if (entry.recoverable.length) result.set(key, entry.recoverable)
    return result
  }

  removeRecoverable(key: SessionKey, id: number): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    const remaining = entry.recoverable.filter((draft) => draft.id !== id)
    if (remaining.length === entry.recoverable.length) return
    entry.recoverable = remaining
    this.#prune(key, entry)
    this.#emitRecoverableChange()
    this.#write()
  }

  /** Swap a recovery into the chosen composer, retaining its current draft. */
  restore(
    key: SessionKey,
    id: number,
    destination: { readonly key: SessionKey | null; readonly draft: Draft | null } = { key, draft: this.live(key) },
  ): Draft | null {
    if (this.#forgotten.has(key) || (destination.key && this.#forgotten.has(destination.key))) return null
    const entry = this.#entries.get(key)
    const selected = entry?.recoverable.find((draft) => draft.id === id)
    if (!entry || !selected) return null
    const displaced = destination.draft
    const restored: Draft = {
      text: selected.text,
      attachments: selected.attachments.map((attachment, index) => ({
        ...attachment,
        id: attachment.id ?? `restored-${id}-${index}`,
      })),
      ...(selected.attachments.some((attachment) => attachment.kind === 'image')
        ? { imagesWillBeLostOnReload: true }
        : {}),
      ...(selected.refusal ? { refusal: selected.refusal } : {}),
    }
    entry.recoverable = entry.recoverable.filter((draft) => draft.id !== id)
    const target = this.#entry(destination.key ?? UNSCOPED_RECOVERY_KEY)
    if (destination.key) target.live = restored
    if (displaced && !empty(displaced)) {
      target.recoverable.push({
        id: ++this.#nextId,
        createdAt: Date.now(),
        reason: 'saved',
        text: displaced.text,
        attachments: [...displaced.attachments],
        detail: displaced.refusal ?? 'Restore it to swap with the current draft.',
        ...(displaced.refusal ? { refusal: displaced.refusal } : {}),
      })
    }
    this.#prune(key, entry)
    this.#prune(destination.key ?? UNSCOPED_RECOVERY_KEY, target)
    this.#emitRecoverableChange()
    this.#write()
    return restored
  }

  /** Compatibility name used by the composer: a failed send is a Restore entry. */
  putBack(key: SessionKey, draft: Draft): void {
    this.addRecoverable(key, {
      text: draft.text,
      attachments: draft.attachments,
      detail: 'Restore the refused message to the composer; your current draft stays available.',
      reason: 'refused',
    })
  }

  /** A deleted conversation has no draft in memory or in the reload mirror. */
  forget(key: SessionKey): void {
    this.#forgotten.add(key)
    this.#entries.delete(key)
    this.#emitRecoverableChange()
    this.#write()
  }
}

/** Each store object gets a private Drafts owner, including lightweight tests. */
const ownDrafts = new WeakMap<object, Drafts>()
export const draftsOf = (store: object): Drafts => {
  const own = (store as { drafts?: unknown }).drafts
  if (own instanceof Drafts) return own
  let held = ownDrafts.get(store)
  if (!held) {
    held = new Drafts()
    ownDrafts.set(store, held)
  }
  return held
}
