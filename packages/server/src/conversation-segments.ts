import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ConversationLineage, ConversationSegment, HostParams, SessionId, RuntimeId, Turn, OptionValue, WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { deskContextContent, splitContextContent } from '@harnessdesk/protocol'
import { transaction } from './session-database.js'

type Address = HostParams<'session/conversation'>
export interface HandoffScope { readonly folder: WorkspaceFolderBinding; readonly permissions: Readonly<Record<string, OptionValue>> }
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
    this.#packet = db.prepare('SELECT packet,scope,sending FROM conversation_segments WHERE runtime=? AND id=? AND packet IS NOT NULL')
  }

  read(at: Address): ConversationLineage | null {
    const member = this.#member.get(at.runtime, at.sessionId)
    if (!member) return null
    const conversationId = String(member.conversation_id)
    const segments = this.db.prepare('SELECT runtime,id AS sessionId,attempt_id FROM conversation_segments WHERE conversation_id=? ORDER BY position')
      .all(conversationId).map(row => ({ runtime: row.runtime as RuntimeId, sessionId: row.sessionId as SessionId,
        ...(row.attempt_id ? { attemptId: String(row.attempt_id) } : {}) }))
    return { conversationId, segments }
  }

  restrict(runtime: RuntimeId, sessionId: SessionId): void {
    this.db.prepare('INSERT OR IGNORE INTO conversation_restrictions(runtime,id) VALUES(?,?)').run(runtime, sessionId)
  }

  restricted(at: Address): boolean {
    return !!this.db.prepare('SELECT 1 FROM conversation_restrictions WHERE runtime=? AND id=?').get(at.runtime, at.sessionId)
  }

  assertActive(at: Address): void {
    const member = this.#member.get(at.runtime, at.sessionId)
    if (!member) return
    const active = this.#active.get(member.conversation_id!)
    if (active?.runtime !== at.runtime || active.id !== at.sessionId) throw closed()
  }

  prior(request: Switch): ConversationLineage | null {
    const attempt = this.db.prepare('SELECT runtime,id,target,allocated_id FROM conversation_switches WHERE attempt_id=?').get(request.attemptId)
    if (!attempt) return null
    if (attempt.runtime !== request.runtime || attempt.id !== request.sessionId || attempt.target !== request.targetRuntime)
      throw new Error('That switch attempt belongs to a different conversation or agent.')
    const line = this.read(request)
    if (line?.segments.some(one => one.attemptId === request.attemptId)) return line
    if (attempt.allocated_id !== null) throw new Error('The target session was created but was not linked. The original chat is active.')
    throw new Error('The desk could not confirm that switch. Check the agent’s conversations before switching again.')
  }

  /** Called immediately before asking the runtime to create. A retry must never allocate twice. */
  reserve(request: Switch): void {
    this.assertActive(request)
    const uncertain = this.db.prepare(`SELECT 1 FROM conversation_switches a WHERE runtime=? AND id=? AND allocated_id IS NULL AND NOT EXISTS
      (SELECT 1 FROM conversation_segments s WHERE s.attempt_id=a.attempt_id)`).get(request.runtime, request.sessionId)
    if (uncertain) throw new Error('A previous agent switch is unconfirmed. Check the target agent’s history. This chat can still receive messages.')
    this.db.prepare('INSERT INTO conversation_switches(attempt_id,runtime,id,target) VALUES (?,?,?,?)')
      .run(request.attemptId, request.runtime, request.sessionId, request.targetRuntime)
  }

  allocated(request: Switch, id: SessionId): void {
    this.db.prepare('UPDATE conversation_switches SET allocated_id=? WHERE attempt_id=?').run(id, request.attemptId)
  }

  link(request: Switch, sessionId: SessionId, packet: string, scope: HandoffScope): ConversationLineage {
    const line = transaction(this.db, () => {
      this.assertActive(request)
      const prior = this.read(request)
      const conversationId = prior?.conversationId ?? randomUUID()
      const insert = this.db.prepare('INSERT INTO conversation_segments(conversation_id,position,runtime,id,attempt_id,packet,scope) VALUES(?,?,?,?,?,?,?)')
      if (!prior) insert.run(conversationId, 0, request.runtime, request.sessionId, null, null, null)
      insert.run(conversationId, prior?.segments.length ?? 1, request.targetRuntime, sessionId, request.attemptId, packet, JSON.stringify(scope))
      if (prior) this.acceptSend(request)
      return this.read(request)!
    })
    for (const part of line.segments) this.changed(part.runtime, part.sessionId)
    return line
  }

  pending(at: Address): string | undefined {
    return this.#packet.get(at.runtime, at.sessionId)?.packet as string | undefined
  }

  scope(at: Address): HandoffScope | null {
    const row = this.#packet.get(at.runtime, at.sessionId)
    return row ? JSON.parse(String(row.scope)) as HandoffScope : null
  }

  /** Synchronous with entry to runtime.send. A transport rejection cannot prove the message was never received. */
  beginSend(at: Address, turns: readonly Turn[]): string | undefined {
    const row = this.#packet.get(at.runtime, at.sessionId)
    if (!row) return
    const packet = String(row.packet)
    if (row.sending) {
      const [expected] = splitContextContent([deskContextContent(packet)]).injections
      if (!expected || !turns.some(turn => turn.items.some(item => item.type === 'userMessage' &&
        [...(item.context ?? []), ...splitContextContent(item.content).injections].some(block => block.label === expected.label && block.text === expected.text)))) {
        throw new Error('The agent has not confirmed the first message after switching. Check its history before sending another message.')
      }
      this.acceptSend(at)
      return
    }
    this.db.prepare('UPDATE conversation_segments SET sending=1 WHERE runtime=? AND id=?').run(at.runtime, at.sessionId)
    return packet
  }

  acceptSend(at: ConversationSegment): void {
    this.db.prepare('UPDATE conversation_segments SET sending=0,packet=NULL,scope=NULL WHERE runtime=? AND id=?').run(at.runtime, at.sessionId)
  }
}
