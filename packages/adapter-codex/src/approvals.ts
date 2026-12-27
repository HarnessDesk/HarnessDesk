import { randomBytes } from 'node:crypto'

import type { CodexProtocol, ServerRequestResponder } from '@harnessdesk/codex'
import {
  approvalId as makeApprovalId,
  sessionId as makeSessionId,
  type AgentEvent,
  type Approval,
  type ApprovalDecision,
  type ApprovalId,
  type SessionId,
} from '@harnessdesk/protocol'

import {
  mapCommandApproval,
  mapElicitationApproval,
  mapFileChangeApproval,
  mapPermissionApproval,
  mapUserInputApproval,
  toUserInputResponse,
} from './mapping/approvals.js'
import type { SandboxCheck } from './sandbox-check.js'

/**
 * The approval queue.
 *
 * Codex asks by opening a JSON-RPC request and waiting. Something must answer,
 * or the turn stalls forever with no visible cause — so every path out of this
 * class ends in either a response or an explicit failure, including runtime
 * restart and shutdown.
 */

interface Entry {
  readonly approval: Approval
  readonly rawDecisions: ReadonlyMap<string, unknown>
  readonly kind: Approval['type']
  readonly responder: ServerRequestResponder
  answered: boolean
}

/** Look up the diff for a file-change approval, which arrives on the item. */
export type FileChangeLookup = (
  threadId: string,
  itemId: string,
) => readonly CodexProtocol.v2.FileUpdateChange[] | undefined

/** Look up the command a stdin approval's item started, which the request does not repeat. */
export type CommandLookup = (threadId: string, itemId: string) => string | undefined

/**
 * A name for one app-server process's requests. Codex numbers the requests it
 * sends from 0 in every process, so after a restart — of the agent, or of the
 * desk with it — a new approval can carry the number an old one had, and
 * anything that remembers an answer by approval (a phone's thread, a push it
 * was sent) took the old answer for the new question (#2707). Random rather
 * than counted, because a counter would start again with the desk.
 */
const generation = (): string => randomBytes(4).toString('hex')

export class ApprovalRouter {
  readonly #pending = new Map<string, Entry>()
  #generation = generation()

  constructor(
    private readonly emit: (event: AgentEvent) => void,
    private readonly sandbox?: Pick<SandboxCheck, 'explain'>,
  ) {}

  /** Codex asks to go on without its sandbox and does not say when it never started. The card does. */
  #explained(approval: Approval): Approval {
    return approval.reason && this.sandbox ? { ...approval, reason: this.sandbox.explain(approval.reason) } : approval
  }

  /** The approval id for a request of the current app-server process: its number, named for the process. */
  #key(requestId: string | number): string {
    return `${this.#generation}-${String(requestId)}`
  }

  /** Returns false when the request is not an approval this router owns. */
  handle(
    request: CodexProtocol.ServerRequest,
    responder: ServerRequestResponder,
    lookupChanges: FileChangeLookup,
    lookupCommand: CommandLookup = () => undefined,
  ): boolean {
    const key = this.#key(request.id)

    switch (request.method) {
      case 'item/commandExecution/requestApproval': {
        const running =
          request.params.kind === 'writeStdin'
            ? lookupCommand(request.params.threadId, request.params.itemId)
            : undefined
        const mapped = mapCommandApproval(key, request.params, running)
        this.#enqueue(key, this.#explained(mapped.approval), mapped.raw, responder)
        return true
      }
      case 'item/fileChange/requestApproval': {
        const changes = lookupChanges(request.params.threadId, request.params.itemId) ?? []
        const mapped = mapFileChangeApproval(key, request.params, changes)
        this.#enqueue(key, this.#explained(mapped.approval), mapped.raw, responder)
        return true
      }
      case 'item/permissions/requestApproval': {
        const mapped = mapPermissionApproval(key, request.params)
        this.#enqueue(key, mapped.approval, mapped.raw, responder)
        return true
      }
      case 'item/tool/requestUserInput': {
        const mapped = mapUserInputApproval(key, request.params)
        this.#enqueue(key, mapped.approval, mapped.raw, responder)
        return true
      }
      case 'mcpServer/elicitation/request': {
        if (request.params.mode === 'openai/userVerification') {
          this.#cancelVerification(request.params, responder)
          return true
        }
        const mapped = mapElicitationApproval(key, request.params)
        this.#enqueue(key, mapped.approval, mapped.raw, responder)
        return true
      }
      default:
        return false
    }
  }

  /**
   * An MCP server asking, through Codex, to verify that the person is who
   * they are (0.155.0). The answer is a signature over the request's
   * challenge, made with a key the client enrolled on the device
   * (`userVerification/enroll`). HarnessDesk enrols none, so nothing the
   * person could enter would verify anything: drawn as a form, which is what
   * this router did with every elicitation before, it would have asked them
   * for something no answer of theirs could satisfy.
   *
   * So it is cancelled — the answer Codex gives itself on every connection it
   * has not enabled verification for. 0.155.0 enables it only for its own
   * in-process terminal UI, so over `codex app-server` this is for a later
   * Codex that widens that. A refusal would come to the same thing: Codex
   * reads any error to a verification as a cancel and passes its message on
   * to no one. The tool call that asked now fails, and the person is told why
   * here, because nothing else would tell them.
   */
  #cancelVerification(
    params: Extract<
      CodexProtocol.v2.McpServerElicitationRequestParams,
      { readonly mode: 'openai/userVerification' }
    >,
    responder: ServerRequestResponder,
  ): void {
    responder.respond({
      action: 'cancel',
      content: null,
      _meta: null,
    } satisfies CodexProtocol.v2.McpServerElicitationRequestResponse)
    this.emit({
      type: 'notice',
        class: 'conversation',
        kind: 'conversation:verification',
      sessionId: makeSessionId(params.threadId),
      level: 'warning',
      message: `${params.serverName} asked to verify it is you ("${params.title}"). HarnessDesk cannot do that, so the request was cancelled.`,
    })
  }

  #enqueue(
    key: string,
    approval: Approval,
    rawDecisions: ReadonlyMap<string, unknown>,
    responder: ServerRequestResponder,
  ): void {
    this.#pending.set(key, {
      approval,
      rawDecisions,
      kind: approval.type,
      responder,
      answered: false,
    })
    this.emit({ type: 'approval/requested', approval })
  }

  has(id: ApprovalId): boolean {
    return this.#pending.has(String(id))
  }

  /**
   * Answers a pending approval. Throws when the id is unknown, which is the
   * honest outcome — a stale dialog must not silently do nothing.
   */
  respond(id: ApprovalId, decision: ApprovalDecision): void {
    const key = String(id)
    const entry = this.#pending.get(key)
    if (!entry) {
      throw new Error(`No approval is pending with id ${key}`)
    }
    this.#pending.delete(key)
    if (entry.answered) return
    entry.answered = true

    entry.responder.respond(this.#toCodexResponse(entry, decision))
    this.emit({
      type: 'approval/resolved',
      sessionId: entry.approval.sessionId,
      approvalId: id,
      resolution: { outcome: 'decided', decision },
    })
  }

  #toCodexResponse(entry: Entry, decision: ApprovalDecision): unknown {
    switch (entry.kind) {
      case 'command':
      case 'fileChange': {
        if (decision.type !== 'option') return { decision: 'cancel' }
        const raw = entry.rawDecisions.get(decision.optionId)
        return { decision: raw ?? 'decline' }
      }

      case 'permission': {
        if (entry.approval.type === 'permission' && entry.approval.asks === 'tool') {
          return decision.type === 'option'
            ? entry.rawDecisions.get(decision.optionId) ?? { action: 'decline', content: null, _meta: null }
            : { action: decision.type === 'cancel' ? 'cancel' : 'decline', content: null, _meta: null }
        }
        if (decision.type !== 'option') return { permissions: {}, scope: 'turn' }
        const raw = entry.rawDecisions.get(decision.optionId) as
          | {
              grant: boolean
              scope?: 'turn' | 'session'
              permissions?: CodexProtocol.v2.RequestPermissionProfile
            }
          | undefined
        if (!raw?.grant) return { permissions: {}, scope: 'turn' }
        const requested = entry.approval.type === 'permission' ? entry.approval : null
        const permissions: CodexProtocol.v2.GrantedPermissionProfile = {
          ...(raw.permissions?.fileSystem
            ? { fileSystem: raw.permissions.fileSystem }
            : (requested?.filesystem?.length ?? 0) > 0
              ? {
                  fileSystem: {
                    read: [...(requested?.filesystem ?? [])],
                    write: [...(requested?.filesystem ?? [])],
                  },
                }
              : {}),
          ...(raw.permissions?.network
            ? { network: raw.permissions.network }
            : (requested?.network?.length ?? 0) > 0
              ? { network: { enabled: true } }
              : {}),
        }
        return {
          permissions,
          scope: raw.scope === 'session' ? 'session' : 'turn',
        }
      }

      case 'userInput': {
        if (decision.type !== 'answers') return { answers: {} }
        return toUserInputResponse(
          entry.approval as Extract<Approval, { type: 'userInput' }>,
          decision.answers,
          decision.text,
        )
      }

      case 'elicitation': {
        if (decision.type === 'content') {
          return { action: 'accept', content: decision.value, _meta: null }
        }
        return { action: decision.type === 'cancel' ? 'cancel' : 'decline', content: null, _meta: null }
      }
    }
  }

  /**
   * Codex settled a request itself (`serverRequest/resolved`): another client
   * answered it, or the turn it belonged to ended. Nothing waits on it any
   * more, so it is dropped without a reply and every card for it closes.
   */
  settledByServer(requestId: string | number): void {
    const key = this.#key(requestId)
    const entry = this.#pending.get(key)
    if (entry) this.#drop(key, entry, 'The request was settled before it was answered here.')
  }

  /**
   * A turn ended (finished or stopped) with permission requests still open
   * (a command, a file change, a permission). Codex no longer waits on them,
   * so they close rather than staying on the desk and the phone looking as if
   * an answer would still do something. Questions (`userInput`,
   * `elicitation`) stay the desk's, as every stopped turn's question does
   * (docs/decisions.md), and close only when Codex says it settled them.
   * Only the ended turn's own asks close; one that names no turn is left to
   * `serverRequest/resolved`.
   */
  endTurn(threadId: string, turn: string): void {
    const session = makeSessionId(threadId)
    for (const [key, entry] of [...this.#pending.entries()]) {
      const asked = entry.approval.turnId
      const question = entry.approval.type === 'userInput' || entry.approval.type === 'elicitation'
      if (!question && entry.approval.sessionId === session && asked !== undefined && String(asked) === turn) {
        this.#drop(key, entry, 'The turn ended before it was answered.')
      }
    }
  }

  #drop(key: string, entry: Entry, reason: string): void {
    this.#pending.delete(key)
    entry.answered = true
    this.emit({
      type: 'approval/resolved',
      sessionId: entry.approval.sessionId,
      approvalId: makeApprovalId(String(entry.approval.id)),
      resolution: { outcome: 'abandoned', reason },
    })
  }

  /**
   * Fails outstanding approvals for one session when that session is deleted or closed.
   */
  abandonSession(sessionId: SessionId, reason: string): void {
    const target = makeSessionId(String(sessionId))
    for (const [key, entry] of this.#pending.entries()) {
      if (entry.approval.sessionId === target) {
        this.#pending.delete(key)
        if (!entry.answered) {
          entry.answered = true
          entry.responder.fail(-32003, reason)
        }
        this.emit({
          type: 'approval/resolved',
          sessionId: entry.approval.sessionId,
          approvalId: makeApprovalId(String(entry.approval.id)),
          resolution: { outcome: 'abandoned', reason },
        })
      }
    }
  }

  /**
   * Fails everything outstanding. Called when the runtime restarts or shuts
   * down: the responder's socket is gone, but the UI still has dialogs open and
   * needs to be told they are dead.
   */
  abandonAll(reason: string): void {
    const entries = [...this.#pending.entries()]
    this.#pending.clear()
    // Whatever asks next is a new process's request, numbered from 0 again.
    this.#generation = generation()
    for (const [, entry] of entries) {
      if (!entry.answered) {
        entry.answered = true
        entry.responder.fail(-32003, reason)
      }
      this.emit({
        type: 'approval/resolved',
        sessionId: entry.approval.sessionId,
        approvalId: makeApprovalId(String(entry.approval.id)),
        resolution: { outcome: 'abandoned', reason },
      })
    }
  }

  /** Outstanding approvals for one session, for replay to a late-joining client. */
  pendingFor(threadId: string): Approval[] {
    const target = makeSessionId(threadId)
    return [...this.#pending.values()]
      .filter((entry) => entry.approval.sessionId === target)
      .map((entry) => entry.approval)
  }

  get size(): number {
    return this.#pending.size
  }
}
