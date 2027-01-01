import { statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { canonicalTranscriptBody, typedUserText, type AgentItem, type RuntimeId, type SessionSource, type SessionId, type Turn, type TurnInsightContext } from '@harnessdesk/protocol'
import { endedUnfinished } from './cut-turn.js'
import { answersKey, dropSessionBody, notedSourceKey, openSessionDatabase, transaction } from './session-database.js'
import type { Stored } from './transcripts.js'

export const TOOL_INDEX_CAP = 3000

/** Only output, never tool arguments, command text, or reasoning. */
export function toolOutput(item: AgentItem): string {
  if (item.type === 'command') return item.output ?? ''
  if (item.type !== 'toolCall') return ''
  return [...(item.result ?? []).flatMap(part => part.type === 'text' ? [part.text] : part.type === 'json' ? [JSON.stringify(part.value)] : []),
    ...(item.error ? [item.error] : [])].join('\n')
}

const textOf = (item: AgentItem): string => item.type === 'assistantMessage' ? item.text ?? ''
  : item.type === 'userMessage' ? Array.isArray(item.content) ? typedUserText(item.content) : '' : toolOutput(item)
interface TurnRow { turn_id: string; seq: number; payload: string; insight: string | null; fingerprint: string }
interface ItemRow { seq: number; item_id: string; position: number; kind: string; payload: string }
// Sort row references after the read. SQLite's temporary ORDER BY tree would
// copy the entire payload of every tool result just to compare two integers.
const itemOrder = (a: Pick<ItemRow, 'position' | 'seq'>, b: Pick<ItemRow, 'position' | 'seq'>): number =>
  a.position - b.position || a.seq - b.seq
type Facts = Omit<Stored, 'turns' | 'insight'> & { insightOrder?: readonly string[]; orphanInsight?: readonly TurnInsightContext[] }

/** Private semantic identity of the durable body and facts; savedAt is bookkeeping. */
export function durableRowIdentity(stored: Stored): string {
  const { savedAt: _savedAt, ...facts } = stored
  const canonical = JSON.stringify(facts, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  return createHash('sha256').update(canonical).digest('hex')
}

/** The source fingerprint is provenance, not an access timestamp. */
export function durableStateIdentity(stored: Stored, source: SessionSource | null): string {
  return createHash('sha256').update(JSON.stringify([durableRowIdentity(stored), source && [source.path, source.mtimeMs, source.size]])).digest('hex')
}

/** A single body's JSON is unusable; this does not indicate a database failure. */
export class InvalidTranscriptBodyError extends Error {}
/** The body belongs to a newer build and must remain untouched. */
export class NewerTranscriptFormatError extends Error {}

export const decodeBody = <T>(decode: () => T): T => {
  try { return decode() }
  catch (error) {
    if (error instanceof NewerTranscriptFormatError) throw error
    throw new InvalidTranscriptBodyError('A stored transcript cannot be decoded', { cause: error })
  }
}

export const readTranscriptFacts = (payload: string): Facts | null => decodeBody(() => {
  const value = JSON.parse(payload) as Facts | null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid transcript facts')
  if (typeof value.version === 'number' && value.version > 1) throw new NewerTranscriptFormatError('A stored transcript has a newer format')
  return value.version === 1 ? value : null
})

/** Row storage only. The TranscriptStore above it owns reconciliation and settle. */
export class TranscriptDatabase {
  #db: DatabaseSync | undefined
  #dataVersion = -1
  readonly #fingerprints = new Map<string, Map<string, string>>()
  constructor(readonly file: string) {}
  get db(): DatabaseSync { return this.#db ??= openSessionDatabase(this.file) }

  openReader(): DatabaseSync {
    // Use the writer's absolute location, which also ensures the schema has been initialized.
    return new DatabaseSync(this.db.location()!, { readOnly: true })
  }

  releaseMemory(runtime: RuntimeId, id: SessionId): void {
    this.#fingerprints.delete(JSON.stringify([runtime, id]))
  }

  read(runtime: string, id: string, messagesOnly = false): Stored | null {
    const row = this.db.prepare('SELECT payload FROM bodies WHERE runtime=? AND id=?').get(runtime, id)
    if (!row) return null
    const parsed = readTranscriptFacts(String(row.payload))
    if (!parsed) return null
    const rows = this.db.prepare('SELECT * FROM turns WHERE runtime=? AND id=? ORDER BY seq').all(runtime, id) as unknown as TurnRow[]
    const itemRows = this.db.prepare(`SELECT turn_id,position,seq,payload FROM items WHERE runtime=? AND id=?${messagesOnly ? " AND kind='userMessage'" : ''}`)
      .all(runtime, id) as unknown as { turn_id: string; position: number; seq: number; payload: string }[]
    // Keep all SQL reads outside this boundary: only this conversation's
    // decoding can be ignored when a later live record is available.
    return decodeBody(() => {
      const { insightOrder, orphanInsight, ...facts } = parsed
      const itemsByTurn = new Map<string, AgentItem[]>()
      for (const row of itemRows.sort(itemOrder)) {
        const items = itemsByTurn.get(row.turn_id) ?? []
        items.push(JSON.parse(row.payload) as AgentItem)
        itemsByTurn.set(row.turn_id, items)
      }
      const contexts = new Map((orphanInsight ?? []).map(context => [context.turn, context]))
      const turns = rows.map(row => {
        const metadata = JSON.parse(row.payload) as { version: number; turn: Omit<Turn, 'items'> }
        if (metadata.version !== 1) throw new Error('A stored turn has an unsupported format')
        if (row.insight) contexts.set(row.turn_id, JSON.parse(row.insight) as TurnInsightContext)
        return { ...metadata.turn, items: itemsByTurn.get(row.turn_id) ?? [] }
      })
      return { ...facts, turns, ...(insightOrder ? { insight: insightOrder.map(id => {
        const context = contexts.get(id)
        if (!context) throw new Error('A stored turn context is missing')
        return context
      }) } : {}) }
    })
  }

  /** Read all authoritative fields from one SQLite snapshot, including absence. */
  observe(runtime: string, id: string): { stored: Stored | null; identity: string | null; removed: boolean; bodyPresent: boolean } {
    this.db.exec('BEGIN')
    try {
      const removed = this.isRemoved(runtime, id)
      const bodyPresent = !!this.db.prepare('SELECT 1 FROM bodies WHERE runtime=? AND id=?').get(runtime, id)
      const stored = removed ? null : this.read(runtime, id)

      const identity = stored ? this.stateIdentity(stored, runtime, id) : null
      this.db.exec('COMMIT')
      return { stored, identity, removed, bodyPresent }
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  source(runtime: string, id: string): SessionSource | null {
    const row = this.db.prepare('SELECT source_path,source_mtime,source_size FROM sessions WHERE runtime=? AND id=?').get(runtime, id)
    return row && typeof row.source_path === 'string' && typeof row.source_mtime === 'number' && typeof row.source_size === 'number'
      ? { path: row.source_path, mtimeMs: row.source_mtime, size: row.source_size } : null
  }

  /** Notes beside a saved copy which state of the agent's file it has in it. The copy is not written, nor its version (`savedAt`) moved. */
  noteSource(runtime: string, id: string, source: SessionSource): void {
    const savedAt = this.#version(runtime, id)
    if (savedAt !== null) this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(notedSourceKey(runtime, id), JSON.stringify({ savedAt, source }))
  }

  /** What was noted so, as long as the copy is still of that version. */
  notedSource(runtime: string, id: string): SessionSource | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(notedSourceKey(runtime, id))
    if (!row) return null
    const noted = JSON.parse(String(row.value)) as { savedAt: number; source: SessionSource }
    return noted.savedAt === this.#version(runtime, id) ? noted.source : null
  }

  #version(runtime: string, id: string): number | null {
    const row = this.db.prepare('SELECT saved_at FROM sessions WHERE runtime=? AND id=?').get(runtime, id)
    return typeof row?.saved_at === 'number' ? row.saved_at : null
  }

  stateIdentity(stored: Stored, runtime: string, id: string): string {
    return durableStateIdentity(stored, this.source(runtime, id))
  }

  /** Whether the latest turn kept for a conversation nobody holds was stopped, read without decoding the body. */
  lastTurnInterrupted(runtime: string, id: string): boolean {
    const row = this.db.prepare("SELECT json_extract(payload,'$.turn.status') AS status, json_extract(payload,'$.turn.error') AS error FROM turns WHERE runtime=? AND id=? ORDER BY seq DESC LIMIT 1").get(runtime, id) as { status?: Turn['status']; error?: string | null } | undefined
    if (!row?.status) return false
    // One still running where nobody holds it went with the app, and its conversation was not opened since.
    return row.status === 'inProgress' || endedUnfinished({ status: row.status, error: row.error ? JSON.parse(row.error) as Turn['error'] : null })
  }

  isRemoved(runtime: string, id: string): boolean {
    return this.db.prepare('SELECT removed_at FROM sessions WHERE runtime=? AND id=?').get(runtime, id)?.removed_at != null ||
      !!this.db.prepare('SELECT 1 FROM meta WHERE key=?').get(`deleted:${JSON.stringify([runtime, id])}`)
  }

  /** The removed conversations that still have something of theirs here: a body, or what the person answered in one without. */
  removedBodies(): readonly { runtime: RuntimeId; id: SessionId; removed_at: number }[] {
    return this.db.prepare(`SELECT runtime,id,removed_at FROM sessions WHERE removed_at IS NOT NULL
      AND (body <> 'none' OR EXISTS (SELECT 1 FROM meta WHERE key='answers:'||json_array(sessions.runtime,sessions.id)))`).all() as unknown as { runtime: RuntimeId; id: SessionId; removed_at: number }[]
  }

  write(stored: Stored, runtime = stored.runtime, id = stored.id, options: {
    readonly reconcile?: boolean; readonly source?: SessionSource | null; readonly preserveExactBody?: string
    readonly expectedBase?: { readonly kind: 'missing' } | { readonly kind: 'body'; readonly identity: string }
    readonly expectedSavedAt?: number | null
    readonly origin?: 'desk' | 'imported'; readonly lastOpenedAt?: number
  } = {}): void {
    if (this.isRemoved(runtime, id)) {
      if (options.expectedBase) throw new Error('Stored transcript base was removed')
      return
    }
    const version = Number(this.db.prepare('PRAGMA data_version').get()?.data_version)
    if (version !== this.#dataVersion) { this.#fingerprints.clear(); this.#dataVersion = version }
    const key = JSON.stringify([runtime, id])
    const previous = this.#fingerprints.get(key) ?? new Map((this.db.prepare('SELECT turn_id,fingerprint FROM turns WHERE runtime=? AND id=?')
      .all(runtime, id) as unknown as TurnRow[]).map(row => [row.turn_id, row.fingerprint]))
    const next = new Map<string, string>()
    const contexts = new Map((stored.insight ?? []).map(context => [context.turn, context]))
    transaction(this.db, () => {
      if (options.expectedBase) {
        if (this.isRemoved(runtime, id)) throw new Error('Stored transcript base was removed')
        const row = this.db.prepare('SELECT 1 FROM bodies WHERE runtime=? AND id=?').get(runtime, id)
        if (options.expectedBase.kind === 'missing') {
          if (row) throw new Error('Stored transcript base is no longer missing')
        } else {
          const existing = row ? this.read(runtime, id) : null
          const identity = existing && this.stateIdentity(existing, runtime, id)
          if (!existing || identity !== options.expectedBase.identity) {
            throw new Error('Stored transcript base changed')
          }
        }
      }
      if (options.expectedSavedAt !== undefined) {
        const existing = this.read(runtime, id)
        if ((existing?.savedAt ?? null) !== options.expectedSavedAt) throw new Error('Stored transcript version changed')
      }
      // A verification write must never replace any different stored body.
      // Read under the write lock so another connection cannot race the check.
      if (options.preserveExactBody !== undefined) {
        const existing = this.read(runtime, id)
        if (existing && canonicalTranscriptBody(existing.turns).canonical !== options.preserveExactBody) {
          throw new Error('Stored transcript differs from the proposed verified body')
        }
      }
      // Recheck under the write lock; a provenance read or backup restore may
      // have observed this body before another connection upgraded it.
      const current = this.db.prepare('SELECT payload FROM bodies WHERE runtime=? AND id=?').get(runtime, id)
      if (current) {
        try { readTranscriptFacts(String(current.payload)) }
        catch (error) { if (!(error instanceof InvalidTranscriptBodyError)) throw error }
      }
      const { turns, insight, ...facts } = stored
      const turnIds = new Set(turns.map(turn => String(turn.id)))
      const orphanInsight = insight?.filter(context => !turnIds.has(context.turn))
      // The writer can create the index row before any lifecycle observation.
      // Fill its missing name, but retain a name already chosen by the person.
      this.db.prepare(`INSERT INTO sessions(runtime,id,origin,title,cwd,created_at,updated_at,body,saved_at,usage,preview,last_opened_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(runtime,id) DO UPDATE SET body=CASE WHEN sessions.origin='imported' THEN 'cached' ELSE 'full' END,saved_at=excluded.saved_at,
          title=COALESCE(sessions.title,excluded.title),updated_at=MAX(sessions.updated_at,excluded.updated_at),
          usage=excluded.usage,preview=COALESCE(excluded.preview,sessions.preview),last_opened_at=MAX(COALESCE(sessions.last_opened_at,0),excluded.last_opened_at)`)
        .run(runtime, id, options.origin ?? 'desk', stored.title ?? null, stored.cwd ?? '', stored.createdAt ?? stored.updatedAt ?? stored.savedAt, stored.updatedAt ?? stored.savedAt,
          options.origin === 'imported' ? 'cached' : 'full', stored.savedAt, stored.usage ? JSON.stringify(stored.usage) : null, stored.preview ?? null, options.lastOpenedAt ?? 0)
      if (options.source !== undefined) this.db.prepare('UPDATE sessions SET source_path=?,source_mtime=?,source_size=? WHERE runtime=? AND id=?')
        .run(options.source?.path ?? null, options.source?.mtimeMs ?? null, options.source?.size ?? null, runtime, id)
      this.db.prepare('INSERT INTO bodies(runtime,id,payload) VALUES(?,?,?) ON CONFLICT(runtime,id) DO UPDATE SET payload=excluded.payload')
        .run(runtime, id, JSON.stringify({ ...facts, ...(insight ? { insightOrder: insight.map(context => context.turn),
          ...(orphanInsight?.length ? { orphanInsight } : {}) } : {}) }))
      for (const [seq, turn] of turns.entries()) {
        const context = contexts.get(String(turn.id))
        const fingerprint = createHash('sha256').update(JSON.stringify([seq, turn, context ?? null])).digest('hex')
        next.set(String(turn.id), fingerprint)
        const { items, ...metadata } = turn
        const existing = this.db.prepare('SELECT seq,item_id,position,kind,payload FROM items WHERE runtime=? AND id=? AND turn_id=?')
          .all(runtime, id, turn.id) as unknown as ItemRow[]
        existing.sort(itemOrder)
        // A fingerprint describes the live turn, not the retained rows' integrity.
        // Matching the live JSON validates every payload and its claimed identity
        // under the write lock, without decoding large tool or reasoning objects.
        if (!options.reconcile && previous.get(String(turn.id)) === fingerprint && existing.length === items.length &&
          existing.every((row, position) => {
            const item = items[position]!
            return row.position === position && row.item_id === String(item.id ?? '') && row.kind === item.type && row.payload === JSON.stringify(item)
          })) continue
        this.db.prepare(`INSERT INTO turns(runtime,id,turn_id,seq,payload,insight,fingerprint) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(runtime,id,turn_id) DO UPDATE SET seq=excluded.seq,payload=excluded.payload,insight=excluded.insight,fingerprint=excluded.fingerprint`)
          .run(runtime, id, turn.id, seq, JSON.stringify({ version: 1, turn: metadata }), context ? JSON.stringify(context) : null, fingerprint)
        const byId = new Map<string, ItemRow[]>()
        for (const row of existing) { const occurrences = byId.get(row.item_id) ?? []; occurrences.push(row); byId.set(row.item_id, occurrences) }
        const retained = new Set<number>()
        let sequence = Number(this.db.prepare('SELECT COALESCE(MAX(seq),-1) AS seq FROM items WHERE runtime=? AND id=?').get(runtime, id)?.seq) + 1
        for (const [position, item] of items.entries()) {
          const row = byId.get(String(item.id))?.shift()
          const seq = row?.seq ?? sequence++
          retained.add(seq)
          const payload = JSON.stringify(item)
          if (row?.payload === payload && row.position === position && row.kind === item.type) continue
          const text = textOf(item)
          const message = item.type === 'userMessage' || item.type === 'assistantMessage'
          this.db.prepare(`INSERT INTO items(runtime,id,seq,turn_id,item_id,position,kind,role,text,message_text,tool_text,payload)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(runtime,id,seq) DO UPDATE SET position=excluded.position,
              kind=excluded.kind,role=excluded.role,text=excluded.text,message_text=excluded.message_text,tool_text=excluded.tool_text,payload=excluded.payload`)
            .run(runtime, id, seq, turn.id, String(item.id ?? ''), position, item.type, message ? item.type === 'userMessage' ? 'user' : 'assistant' : null,
              text, message ? text.toLowerCase() : '', message ? '' : toolOutput(item).slice(0, TOOL_INDEX_CAP).toLowerCase(), payload)
        }
        for (const row of existing) if (!retained.has(row.seq)) this.db.prepare('DELETE FROM items WHERE runtime=? AND id=? AND seq=?').run(runtime, id, row.seq)
      }
      for (const turn of previous.keys()) if (!next.has(turn)) {
        this.db.prepare('DELETE FROM items WHERE runtime=? AND id=? AND turn_id=?').run(runtime, id, turn)
        this.db.prepare('DELETE FROM turns WHERE runtime=? AND id=? AND turn_id=?').run(runtime, id, turn)
      }
      this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT DO NOTHING').run(`transcripts:runtime:${runtime}`, '1')
    })
    this.#fingerprints.set(key, next)
  }

  /** Drops the body, unless a timed sweep finds it no longer removed early enough; says whether it dropped (#2292). */
  forget(runtime: RuntimeId, id: SessionId, options: { deleteIndex?: boolean; removedBefore?: number } = {}): boolean {
    const dropped = transaction(this.db, () => {
      if (options.removedBefore !== undefined) {
        const at = this.db.prepare('SELECT removed_at FROM sessions WHERE runtime=? AND id=?').get(runtime, id)?.removed_at
        if (at == null || Number(at) > options.removedBefore) return false
      }
      dropSessionBody(this.db, runtime, id)
      // What the person answered in it is part of what was said there. A cached body let go of for space keeps it.
      this.db.prepare('DELETE FROM meta WHERE key=?').run(answersKey(runtime, id))
      if (options.deleteIndex) {
        this.db.prepare('DELETE FROM sessions WHERE runtime=? AND id=?').run(runtime, id)
        this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT DO NOTHING').run(`deleted:${JSON.stringify([runtime, id])}`, '1')
        for (const prefix of ['pending', 'removed-origin']) this.db.prepare('DELETE FROM meta WHERE key=?').run(`${prefix}:${JSON.stringify([runtime, id])}`)
      }
      return true
    })
    if (dropped) this.#fingerprints.delete(JSON.stringify([runtime, id]))
    return dropped
  }

  /** Sizing reads counters, never payloads. Full and live bodies are retained. */
  evictCached(cap: number, live: (runtime: RuntimeId, id: SessionId) => boolean): {
    count: number; bytes: number; removed: readonly { runtime: RuntimeId; id: SessionId }[]
  } {
    const result = transaction(this.db, () => {
      let total = Number(this.db.prepare("SELECT COALESCE(SUM(body_bytes),0) AS bytes FROM sessions WHERE body='cached'").get()?.bytes)
      const removed: { runtime: RuntimeId; id: SessionId }[] = []
      let bytes = 0
      if (total <= cap) return { count: 0, bytes, removed }
      const rows = this.db.prepare("SELECT runtime,id,body_bytes FROM sessions WHERE body='cached' ORDER BY last_opened_at,runtime,id").all() as unknown as { runtime: RuntimeId; id: SessionId; body_bytes: number }[]
      for (const row of rows) {
        if (total <= cap) break
        if (live(row.runtime, row.id)) continue
        dropSessionBody(this.db, row.runtime, row.id)
        total -= row.body_bytes
        bytes += row.body_bytes
        removed.push({ runtime: row.runtime, id: row.id })
      }
      return { count: removed.length, bytes, removed }
    })
    for (const row of result.removed) this.#fingerprints.delete(JSON.stringify([row.runtime, row.id]))
    return result
  }

  close(): void { this.#db?.close(); this.#db = undefined; this.#fingerprints.clear(); this.#dataVersion = -1 }
}

/**
 * Reads a save back over a connection of its own, and can tell afterwards whether the file has been written since.
 *
 * SQLite's `data_version` moves when any other connection commits, and `total_changes()` when this one does. An open
 * connection follows a file that is moved away, so which file the path names is compared as well. A file another
 * program overwrites in place, past SQLite, moves none of those, though a fresh full read can find the turn gone:
 * the size and change time of the database and of its `-wal` are compared for that. All of it is taken before the
 * body is read, so an equal reading later means nothing seen here has written since.
 */
export class DurableReadback {
  #before: string | null = null
  constructor(private readonly database: TranscriptDatabase) {}

  observe(runtime: string, id: string): ReturnType<TranscriptDatabase['observe']> {
    this.#before = this.#counters()
    return this.database.observe(runtime, id)
  }

  /** False also when nothing was read yet or a counter cannot be read: then only another full read can say. */
  untouched(): boolean {
    return this.#before !== null && this.#counters() === this.#before
  }

  #counters(): string | null {
    try {
      const version = this.database.db.prepare('PRAGMA data_version').get()?.data_version
      const changes = this.database.db.prepare('SELECT total_changes() AS changes').get()?.changes
      const file = statSync(this.database.file, { bigint: true })
      // SQLite's own name for the file: its -wal lies beside that one, also when the path given is a link.
      const wal = statSync(`${this.database.db.location()}-wal`, { bigint: true })
      return Number.isSafeInteger(version) && Number.isSafeInteger(changes)
        ? [version, changes, file.dev, file.ino, file.size, file.ctimeNs, wal.size, wal.ctimeNs].join(':') : null
    } catch { return null }
  }

  close(): void { this.database.close() }
}
