import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CapabilityGrant, ConversationHandoff, ConversationLineage, ConversationSegment, HostParams, SessionId, RuntimeId, Turn, OptionValue, WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { deskContextContent, meet, parseGrant, splitContext, splitContextContent, SwitchAgentError, UNREADABLE_GRANT } from '@harnessdesk/protocol'
import type { HandoffPacket } from './carry-on/handoff.js'
import { transaction } from './session-database.js'

type Address = HostParams<'session/conversation'>
/**
 * What a handoff was confirmed against: the folder, the permissions, and the folders beyond its own that the new agent
 * held when the switch checked them (its project's linked repositories, which the host gave it); none when it held none.
 */
export interface HandoffScope {
  readonly folder: WorkspaceFolderBinding
  readonly permissions: Readonly<Record<string, OptionValue>>
  readonly roots?: readonly string[]
}
/**
 * A limit a conversation stores, as the host reads it. `source` says who wrote the row, so that a copy that was carried can be told
 * from a limit a person set (a person may clear either); it labels the view and changes no limit, which is the row's body. A value
 * that is neither is read as `person` (`storedGrant`), which the table's CHECK (`source IN ('person','carried')`) makes unreachable.
 */
export interface StoredGrant {
  readonly grant: CapabilityGrant
  readonly source: 'person' | 'carried'
  readonly setAt: number
}
/** What a conversation that is deleted leaves to a helper recorded under it. */
export interface CarriedGrant {
  readonly at: Address
  readonly grant: CapabilityGrant
}
/** What the desk stores of what one conversation is held to: the limits of its own, and the conversation it is recorded under. */
export interface StoredLimits {
  readonly at: Address
  readonly grant: StoredGrant | null
  readonly parent: Address | null
}
/** Whether two grants limit the same, however their lists were written: both are put in the one canonical form first. */
const sameLimits = (a: CapabilityGrant, b: CapabilityGrant): boolean => JSON.stringify(meet(a, a)) === JSON.stringify(meet(b, b))
/** A stored row as the grant it holds: one that no longer parses is the narrowest there is, never none. */
const storedGrant = (row: Record<string, unknown>): StoredGrant => {
  let parsed: CapabilityGrant | null = null
  try { parsed = parseGrant(JSON.parse(String(row['body']))) } catch { parsed = null }
  return { grant: parsed ?? UNREADABLE_GRANT, source: row['source'] === 'carried' ? 'carried' : 'person', setAt: Number(row['set_at']) }
}
type Switch = HostParams<'session/switchAgent'>
const closed = () => new Error('This conversation switched agents. Open the active segment to continue.')

/** The host keeps native identities and its first-message receipt in the same transaction. */
export class ConversationSegments {
  readonly #member
  readonly #active
  readonly #packet
  constructor(private readonly db: DatabaseSync, private readonly changed: (runtime: RuntimeId, id: SessionId) => void) {
    this.#member = db.prepare('SELECT conversation_id FROM conversation_segments WHERE runtime=? AND id=?')
    this.#active = db.prepare('SELECT runtime,id FROM conversation_segments WHERE conversation_id=? ORDER BY position DESC LIMIT 1')
    this.#packet = db.prepare('SELECT packet,scope,sending,recent_turns FROM conversation_segments WHERE runtime=? AND id=? AND scope IS NOT NULL')
  }

  contains(runtime: RuntimeId, id: SessionId): boolean {
    return !!this.#member.get(runtime, id)
  }

  read(at: Address): ConversationLineage | null {
    const member = this.#member.get(at.runtime, at.sessionId)
    if (!member) return null
    const conversationId = String(member.conversation_id)
    const segments = this.db.prepare('SELECT runtime,id AS sessionId,attempt_id,handoff_state,characters,recent_turns FROM conversation_segments WHERE conversation_id=? ORDER BY position')
      .all(conversationId).map(row => ({ runtime: row.runtime as RuntimeId, sessionId: row.sessionId as SessionId,
        ...(row.handoff_state ? { handoff: {
          state: row.handoff_state as ConversationHandoff['state'], characters: Number(row.characters),
          ...(row.recent_turns == null ? {} : { recentTurns: Number(row.recent_turns) }),
        } } : {}),
        ...(row.attempt_id ? { attemptId: String(row.attempt_id) } : {}) }))
    return { conversationId, segments }
  }

  restrict(runtime: RuntimeId, sessionId: SessionId): void {
    this.db.prepare('INSERT OR IGNORE INTO conversation_restrictions(runtime,id) VALUES(?,?)').run(runtime, sessionId)
  }

  restricted(at: Address): boolean {
    return !!this.db.prepare('SELECT 1 FROM conversation_restrictions WHERE runtime=? AND id=?').get(at.runtime, at.sessionId)
  }

  /**
   * That a caller named folders for the conversation, or for the one it was branched from: folders beyond what its project
   * links. `restricted` is written for other reasons as well (a route, a ceiling, attachments, runtime servers, an
   * environment, an ephemeral run), so it does not say whose the conversation's folders are; this does. A conversation
   * marked here is restricted too: the host writes both together (`Host#noteAskedFolders`).
   */
  noteAskedFolders(runtime: RuntimeId, sessionId: SessionId): void {
    this.db.prepare('INSERT OR IGNORE INTO conversation_asked_folders(runtime,id) VALUES(?,?)').run(runtime, sessionId)
  }

  hasAskedFolders(at: Address): boolean {
    return !!this.db.prepare('SELECT 1 FROM conversation_asked_folders WHERE runtime=? AND id=?').get(at.runtime, at.sessionId)
  }

  /** A switched chat's own record of its folder moves with the conversation's. */
  moveScope(at: Address, path: string, identity: string): void {
    this.db.prepare(`UPDATE conversation_segments SET scope=json_set(scope,'$.folder.identity',?)
      WHERE runtime=? AND id=? AND json_extract(scope,'$.folder.path')=?`).run(identity, at.runtime, at.sessionId, path)
  }

  /** The person's or a fork's grant for this conversation; null when none was ever stored. */
  grant(at: Address): StoredGrant | null {
    const row = this.db.prepare('SELECT body,source,set_at FROM conversation_grants WHERE runtime=? AND id=?').get(at.runtime, at.sessionId)
    return row ? storedGrant(row) : null
  }

  /**
   * Everything the desk stores of what conversations are held to, as one list: a conversation for each row and each edge, once, with
   * both when it has both. It is what a backup carries of them, so it does not depend on a transcript. A row that cannot be read is
   * the narrowest grant there is, as it is everywhere else. In the order of the runtime, then the id.
   */
  limits(): StoredLimits[] {
    const listed = new Map<string, { runtime: RuntimeId; id: SessionId; grant: StoredGrant | null; parent: Address | null }>()
    const entry = (runtime: unknown, id: unknown) => {
      const key = JSON.stringify([String(runtime), String(id)])
      let found = listed.get(key)
      if (!found) listed.set(key, found = { runtime: runtime as RuntimeId, id: id as SessionId, grant: null, parent: null })
      return found
    }
    for (const row of this.db.prepare('SELECT runtime,id,body,source,set_at FROM conversation_grants').all()) entry(row.runtime, row.id).grant = storedGrant(row)
    for (const row of this.db.prepare('SELECT runtime,id,parent_runtime,parent_id FROM conversation_parents').all()) {
      entry(row.runtime, row.id).parent = { runtime: row.parent_runtime as RuntimeId, sessionId: row.parent_id as SessionId }
    }
    const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
    return [...listed.values()]
      .sort((a, b) => order(String(a.runtime), String(b.runtime)) || order(String(a.id), String(b.id)))
      .map(({ runtime, id, grant, parent }) => ({ at: { runtime, sessionId: id }, grant, parent }))
  }

  setGrant(at: Address, grant: CapabilityGrant, source: 'person' | 'carried', now = Date.now()): void {
    this.db.prepare(`INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)
      ON CONFLICT(runtime,id) DO UPDATE SET body=excluded.body, source=excluded.source, set_at=excluded.set_at`)
      .run(at.runtime, at.sessionId, JSON.stringify(grant), source, now)
  }

  /**
   * Stores a grant for a conversation by meeting it with the one already stored, which is how everything that is written for a
   * conversation that may have limits of its own is written: with none stored it is stored as it is, and with one stored the two are
   * met and the row is written only if the meet narrows it. What is written this way can never widen a row, and a row it does not
   * narrow is left exactly as it is, its source and its time too. A row it does narrow is no longer only what the person set, and is
   * written `carried`. Says whether a row was written.
   */
  meetGrant(at: Address, grant: CapabilityGrant, source: 'person' | 'carried', now = Date.now()): boolean {
    const own = this.grant(at)
    if (!own) {
      this.setGrant(at, grant, source, now)
      return true
    }
    const met = meet(own.grant, grant)
    if (sameLimits(met, own.grant)) return false
    this.setGrant(at, met, 'carried', now)
    return true
  }

  /**
   * What a backup brings back of the place of a helper: the conversation it was recorded under, if it is recorded under none (its
   * first parent stands), and, only when that place is written, the limits that conversation is held to (`inherited`) as a row of the
   * helper's own, met with the one it has: a restored place can then only ever add limits, and the helper keeps them if the place is
   * ever gone. Both are written or neither is. Says what was written.
   */
  restoreEdge(child: Address, parent: Address, inherited: CapabilityGrant | null, now = Date.now()): { readonly edge: boolean; readonly row: boolean } {
    return transaction(this.db, () => {
      const edge = this.noteParent(child, parent)
      return { edge, row: edge && inherited !== null && this.meetGrant(child, inherited, 'carried', now) }
    })
  }

  clearGrant(at: Address): boolean {
    return Number(this.db.prepare('DELETE FROM conversation_grants WHERE runtime=? AND id=?').run(at.runtime, at.sessionId).changes) > 0
  }

  /** Every conversation of a runtime with a stored grant. */
  grantedIn(runtime: RuntimeId): Address[] {
    return this.db.prepare('SELECT runtime,id FROM conversation_grants WHERE runtime=? ORDER BY id').all(runtime)
      .map((row) => ({ runtime: row.runtime as RuntimeId, sessionId: row.id as SessionId }))
  }

  /** A helper's first parent stands: noting it again changes nothing, so a helper is never moved under a wider parent. Says whether it was written. */
  noteParent(child: Address, parent: Address): boolean {
    return Number(this.db.prepare('INSERT OR IGNORE INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)')
      .run(child.runtime, child.sessionId, parent.runtime, parent.sessionId).changes) > 0
  }

  /** The conversations with an edge to this one, which is what it holds above them; the order is the ids'. */
  helpersOf(runtime: RuntimeId, id: SessionId): Address[] {
    return this.db.prepare('SELECT runtime,id FROM conversation_parents WHERE parent_runtime=? AND parent_id=? ORDER BY id').all(runtime, id)
      .map((row) => ({ runtime: row.runtime as RuntimeId, sessionId: row.id as SessionId }))
  }

  parentOf(runtime: RuntimeId, id: SessionId): Address | null {
    const row = this.db.prepare('SELECT parent_runtime,parent_id FROM conversation_parents WHERE runtime=? AND id=?').get(runtime, id)
    return row ? { runtime: row.parent_runtime as RuntimeId, sessionId: row.parent_id as SessionId } : null
  }

  /**
   * A conversation that is gone takes with it the grant stored for it and every helper edge it is on: the edge to its own
   * parent, and the edges of the helpers it started. What is stored in a runtime is then what conversations that still exist
   * hold, so a grant that outlived its conversation cannot go on making every chain cut short, and every conversation nobody
   * placed, read as pending. Only the grant and the edges of this one runtime and id: the same id on another runtime is
   * another conversation. A conversation that is only removed keeps both, as it can be opened again with its limits.
   *
   * But its edges are all that held the helpers it started to what it held, so before they go each is left `carry`: the limits the
   * conversation held, as a row of its own, met with the row it already has, and never a wider one. A helper whose row the carried
   * limits do not narrow is left exactly as it is, its source and its time too. Everything is written in one transaction: a limit
   * that cannot be written leaves the conversation, its edges and every helper's row as they were.
   * Says which helpers a row was written for, so that each can be audited as a carry is: a row the carry left as it was is not among them.
   */
  forget(runtime: RuntimeId, id: SessionId, carry: readonly CarriedGrant[] = [], now = Date.now()): Address[] {
    return transaction(this.db, () => {
      const written: Address[] = []
      for (const { at, grant } of carry) if (this.meetGrant(at, grant, 'carried', now)) written.push(at)
      this.db.prepare('DELETE FROM conversation_grants WHERE runtime=? AND id=?').run(runtime, id)
      this.db.prepare('DELETE FROM conversation_parents WHERE (runtime=? AND id=?) OR (parent_runtime=? AND parent_id=?)').run(runtime, id, runtime, id)
      return written
    })
  }

  assertActive(at: Address): void {
    const member = this.#member.get(at.runtime, at.sessionId)
    if (!member) return
    const active = this.#active.get(member.conversation_id!)
    if (active?.runtime !== at.runtime || active.id !== at.sessionId) throw closed()
  }

  prior(request: Switch): ConversationLineage | null {
    const attempt = this.db.prepare('SELECT runtime,id,target,allocated_id,abandoned FROM conversation_switches WHERE attempt_id=?').get(request.attemptId)
    if (!attempt) return null
    if (attempt.runtime !== request.runtime || attempt.id !== request.sessionId || attempt.target !== request.targetRuntime)
      throw new Error('That switch attempt belongs to a different conversation or agent.')
    const line = this.read(request)
    if (line?.segments.some(one => one.attemptId === request.attemptId)) return line
    if (attempt.abandoned) throw new SwitchAgentError('switchFailed', 'That switch attempt was abandoned. Choose the agent again with a new attempt.', { attemptId: request.attemptId, targetRuntime: request.targetRuntime })
    throw this.failure(request, new Error(attempt.allocated_id !== null
      ? 'The target session was created but was not linked. The original chat is active.'
      : 'The desk could not confirm that switch. Check the agent’s conversations before switching again.'))
  }

  /** Called immediately before asking the runtime to create. A retry must never allocate twice. */
  reserve(request: Switch): void {
    this.assertActive(request)
    const uncertain = this.db.prepare(`SELECT attempt_id,target FROM conversation_switches a WHERE runtime=? AND id=? AND allocated_id IS NULL AND abandoned=0 AND NOT EXISTS
      (SELECT 1 FROM conversation_segments s WHERE s.attempt_id=a.attempt_id)`).get(request.runtime, request.sessionId)
    if (uncertain) throw new SwitchAgentError('switchUnconfirmed', 'A previous agent switch is unconfirmed. Check the target agent’s history. This chat can still receive messages.',
      { attemptId: String(uncertain.attempt_id), targetRuntime: uncertain.target as RuntimeId })
    this.db.prepare('INSERT INTO conversation_switches(attempt_id,runtime,id,target) VALUES (?,?,?,?)')
      .run(request.attemptId, request.runtime, request.sessionId, request.targetRuntime)
  }

  allocated(request: Switch, id: SessionId): void {
    this.db.prepare('UPDATE conversation_switches SET allocated_id=? WHERE attempt_id=?').run(id, request.attemptId)
  }

  failure(request: Switch, cause: unknown): unknown {
    const attempt = this.db.prepare('SELECT allocated_id FROM conversation_switches WHERE attempt_id=?').get(request.attemptId)
    if (!attempt) return cause // Failed admission, before any possible allocation.
    return new SwitchAgentError(attempt.allocated_id === null ? 'switchUnconfirmed' : 'switchFailed',
      cause instanceof Error ? cause.message : String(cause), {
        attemptId: request.attemptId, targetRuntime: request.targetRuntime,
        ...(attempt.allocated_id === null ? {} : { sessionId: attempt.allocated_id as SessionId }),
      })
  }

  /** Abandon the exact unknown allocation, leaving a tombstone so late retries cannot allocate again. */
  recover(params: HostParams<'session/switchRecovery'>): ConversationLineage | null {
    this.assertActive(params)
    if (params.action === 'releaseAllocation') {
      const attempt = this.db.prepare('SELECT runtime,id,allocated_id FROM conversation_switches WHERE attempt_id=?').get(params.attemptId)
      if (!attempt || attempt.runtime !== params.runtime || attempt.id !== params.sessionId || attempt.allocated_id !== null)
        throw new Error('This is not an unconfirmed allocation for this conversation. Read its current state again.')
      this.db.prepare('UPDATE conversation_switches SET abandoned=1 WHERE attempt_id=?').run(params.attemptId)
    } else {
      const row = this.#packet.get(params.runtime, params.sessionId)
      if (!row?.sending) throw new Error('This conversation has no unconfirmed handoff to skip.')
      this.db.prepare("UPDATE conversation_segments SET sending=0,scope=NULL,handoff_state='dismissed' WHERE runtime=? AND id=?")
        .run(params.runtime, params.sessionId)
      this.changed(params.runtime, params.sessionId)
    }
    return this.read(params)
  }

  link(request: Switch, sessionId: SessionId, packet: HandoffPacket, scope: HandoffScope): ConversationLineage {
    const line = transaction(this.db, () => {
      this.assertActive(request)
      const prior = this.read(request)
      const conversationId = prior?.conversationId ?? randomUUID()
      const insert = this.db.prepare(`INSERT INTO conversation_segments(conversation_id,position,runtime,id,attempt_id,packet,scope,handoff_state,characters,recent_turns)
        VALUES(?,?,?,?,?,?,?,?,?,?)`)
      const body = splitContext(packet.text).injections[0]?.text
      if (body === undefined) throw new Error('The handoff context could not be read.')
      if (!prior) insert.run(conversationId, 0, request.runtime, request.sessionId, null, null, null, null, null, null)
      insert.run(conversationId, prior?.segments.length ?? 1, request.targetRuntime, sessionId, request.attemptId, packet.text,
        JSON.stringify(scope), 'ready', [...body].length, packet.recentTurns ?? null)
      if (prior) this.db.prepare(`UPDATE conversation_segments SET scope=NULL,
        handoff_state=CASE WHEN sending=1 THEN 'unconfirmed' ELSE 'skipped' END
        WHERE runtime=? AND id=? AND scope IS NOT NULL`).run(request.runtime, request.sessionId)
      return this.read(request)!
    })
    for (const part of line.segments) this.changed(part.runtime, part.sessionId)
    return line
  }

  handoffText(at: Address): string | null {
    const row = this.db.prepare('SELECT packet FROM conversation_segments WHERE runtime=? AND id=?').get(at.runtime, at.sessionId)
    return row?.packet ? splitContext(String(row.packet)).injections[0]?.text ?? null : null
  }

  pending(at: Address): HandoffPacket | undefined {
    const row = this.#packet.get(at.runtime, at.sessionId)
    return row ? { text: String(row.packet), ...(row.recent_turns == null ? {} : { recentTurns: Number(row.recent_turns) }) } : undefined
  }

  scope(at: Address): HandoffScope | null {
    const row = this.#packet.get(at.runtime, at.sessionId)
    return row ? JSON.parse(String(row.scope)) as HandoffScope : null
  }

  /** A completed retained exchange proves delivery; an absent or merely local user echo does not. */
  reconcile(at: Address, turns: readonly Turn[]): void {
    const row = this.#packet.get(at.runtime, at.sessionId)
    if (!row?.sending) return
    const [expected] = splitContextContent([deskContextContent(String(row.packet))]).injections
    if (!expected || !turns.some(turn => turn.status === 'completed' && turn.items.some(item => item.type === 'userMessage' &&
      [...(item.context ?? []), ...splitContextContent(item.content).injections].some(block => block.label === expected.label && block.text === expected.text)))) {
      throw new SwitchAgentError('handoffUnconfirmed', 'The agent has not confirmed the first message after switching. Check its history. To send a fresh message, open View context and choose Continue without resending.')
    }
    this.acceptSend(at)
  }

  /** Synchronous with entry to runtime.send. A transport rejection cannot prove the message was never received. */
  beginSend(at: Address, turns: readonly Turn[]): string | undefined {
    const row = this.#packet.get(at.runtime, at.sessionId)
    if (!row) return
    const packet = String(row.packet)
    if (row.sending) {
      this.reconcile(at, turns)
      return
    }
    this.db.prepare("UPDATE conversation_segments SET sending=1,handoff_state='unconfirmed' WHERE runtime=? AND id=?").run(at.runtime, at.sessionId)
    this.changed(at.runtime, at.sessionId)
    return packet
  }

  acceptSend(at: ConversationSegment): void {
    const result = this.db.prepare("UPDATE conversation_segments SET sending=0,scope=NULL,handoff_state='sent' WHERE runtime=? AND id=? AND scope IS NOT NULL").run(at.runtime, at.sessionId)
    if (result.changes) this.changed(at.runtime, at.sessionId)
  }
}
