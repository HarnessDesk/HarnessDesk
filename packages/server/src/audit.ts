import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { pathWithin } from '@harnessdesk/cordis-host'
import type { AgentEvent, AssistantMay, AssistantWhere, ClientTier, RuntimeId } from '@harnessdesk/protocol'

/**
 * The audit log: one append-only record of what every agent did,
 * whichever vendor made it. This is the artefact only a neutral shell can
 * produce — each backend keeps its own history in its own shape; this one
 * answers "what happened in this repository this week" across all of them.
 *
 * NDJSON on disk, one entry per line, written as events arrive. Reads filter
 * by workspace root and age. Nothing here is ever transmitted; it ships only
 * inside a diagnostics bundle the user saves themselves.
 */

export interface SessionAuditEntry {
  readonly via?: never
  readonly at: number
  readonly runtime: RuntimeId
  readonly sessionId: string
  /** The workspace the session worked in, for the per-repository question. */
  readonly cwd?: string
  readonly kind:
    | 'session/started'
    | 'turn/completed'
    | 'turn/reverted'
    | 'turn/reapplied'
    | 'approval/decided'
    | 'approval/autoDecided'
    | 'team/message'
    | 'team/intent'
    | 'library/write'
    /** An Agent told the person something; `decision` is where it went, or why not. */
    | 'person/notice'
    /** A seat asked another agent with `ask_agent`: whom, how it ended, and the sizes — never the words. */
    | 'consult'
    /**
     * A conversation's grant was set (by the person; carried onto a fork or onto a helper, where `detail` is `carried`; or brought back
     * by a restore, where it is `restored`) or cleared (`detail` is the cleared row's source).
     */
    | 'grant/set'
    | 'grant/cleared'
    /**
     * A plugin used a tool of another (`ctx.plugins.call`), or was refused: `name` is the calling plugin, `op` the tool as
     * `plugin/tool`, `status` how it ended (`answered`, `failed`, `refused` or `stopped`) and `detail` why the host refused it. Never what was
     * asked or answered.
     */
    | 'plugin/call'
    /**
     * A read of a forge credential was refused: `name` is the command, by the words that name it and never what was typed
     * after them, and `detail` why. Never a token, and nothing the command printed.
     */
    | 'git/refused'
  /** turn/completed; for library writes, the op's outcome. */
  readonly status?: string
  readonly steps?: number
  readonly durationMs?: number
  /** approvals */
  readonly approvalType?: string
  readonly decision?: string
  /** Which policy rule decided, for auto-decisions. */
  readonly rule?: string
  /**
   * library/write — writing into another program's configuration is the most
   * destructive thing this app does, so each op names what it did, to what,
   * where, and where the replaced content was filed.
   */
  readonly op?: string
  readonly name?: string
  readonly path?: string
  readonly backupPath?: string
  /** Why a library write failed, when it did. */
  readonly detail?: string
  /** consult: the runtime asked, how the ask ended (`answered`, `truncated` or a refusal code), and its sizes in bytes. */
  readonly agent?: string
  readonly outcome?: string
  readonly bytesIn?: number
  readonly bytesOut?: number
}

export interface ClientAuditEntry {
  readonly at: number
  readonly via: 'client'
  readonly kind: 'client/connected' | 'client/call' | 'client/refused' | 'client/closed'
    /** An assistant asked, and what the person decided about it, then or later in Settings. */
    | 'assistant/asked' | 'assistant/allowed' | 'assistant/refused' | 'assistant/changed' | 'assistant/removed'
  readonly client: string
  readonly statedPid: number | null
  readonly method?: string
  readonly tier?: ClientTier
  readonly outcome?: 'ok' | 'refused' | 'failed'
  readonly code?: string
  /** What the connection stated it serves on its hello: `mcp` for an MCP client. Stated, never proof. */
  readonly surface?: 'mcp'
  /** What an assistant may do from here on, after a decision about it. */
  readonly may?: AssistantMay
  /** Where an assistant connects from: a program on this computer, or the person's account. */
  readonly where?: AssistantWhere
}

export type AuditEntry = SessionAuditEntry | ClientAuditEntry

const STEP_TYPES = new Set(['command', 'fileChange', 'toolCall', 'webSearch'])

export class AuditLog {
  readonly #path: string
  #writes: Promise<void> = Promise.resolve()

  constructor(path: string) {
    this.#path = path
  }

  /** Extracts what is worth keeping from an event stream; most events are not. */
  record(runtime: RuntimeId, event: AgentEvent, cwdOf: (sessionId: string) => string | undefined): void {
    let entry: AuditEntry | null = null
    if (event.type === 'session/started') {
      entry = {
        at: Date.now(),
        runtime,
        sessionId: String(event.session.id),
        cwd: event.session.cwd,
        kind: 'session/started',
      }
    } else if (event.type === 'turn/completed') {
      entry = {
        at: Date.now(),
        runtime,
        sessionId: String(event.sessionId),
        ...(cwdOf(String(event.sessionId)) ? { cwd: cwdOf(String(event.sessionId)) } : {}),
        kind: 'turn/completed',
        status: event.turn.status,
        steps: event.turn.items.filter((item) => STEP_TYPES.has(item.type)).length,
        ...(event.turn.durationMs ? { durationMs: event.turn.durationMs } : {}),
      }
    } else if (event.type === 'approval/resolved') {
      entry = {
        at: Date.now(),
        runtime,
        sessionId: String(event.sessionId),
        ...(cwdOf(String(event.sessionId)) ? { cwd: cwdOf(String(event.sessionId)) } : {}),
        kind: 'approval/decided',
        decision:
          event.resolution.outcome === 'decided'
            ? event.resolution.decision.type === 'option'
              ? event.resolution.decision.optionId
              : event.resolution.decision.type
            : event.resolution.outcome,
      }
    }
    if (entry) this.append(entry)
  }

  append(entry: AuditEntry): void {
    // Serialised writes: an audit log with interleaved half-lines answers nothing.
    this.#writes = this.#writes
      .then(async () => {
        await mkdir(dirname(this.#path), { recursive: true })
        await appendFile(this.#path, `${JSON.stringify(entry)}\n`)
      })
      .catch(() => {})
  }

  /**
   * Resolves once every queued entry has hit disk. `append` returns before its
   * write lands — it is called from the event fan-out, which must not wait on
   * a disk — so without this the quit is only the *request* to stop writing:
   * the last approval of a session can still be appending after `dispose()`
   * has resolved. That costs the entries a diagnostics bundle taken straight
   * after a quit would otherwise be missing, and it costs a test the directory
   * it is trying to remove.
   */
  async flush(): Promise<void> {
    await this.#writes
  }

  /** Entries under `root` (all, when omitted) within the window, newest first. */
  async query(options: { root?: string; sinceDays?: number } = {}): Promise<SessionAuditEntry[]> {
    /* Everything appended before the question is part of its answer. The
       writes are queued so that `append` never makes the fan-out wait on a
       disk, and reading the file without waiting for them answered one write
       early: the policy path appends its decision and pushes the notice about
       it in the same tick, so a client answering that notice read the log
       before the decision was in it. */
    await this.#writes
    let raw: string
    try {
      raw = await readFile(this.#path, 'utf8')
    } catch {
      return []
    }
    const cutoff = Date.now() - (options.sinceDays ?? 7) * 24 * 60 * 60 * 1000
    const out: SessionAuditEntry[] = []
    /* `pathWithin` follows symlinks now (#110), so it asks the filesystem, and
       this is the one caller that asks it in a loop — once per line of a log
       that nothing trims. Measured over 10,000 entries written from three
       working directories, which is the shape a real log has: 344ms unmemoised
       against 5ms to parse the same lines, and 0.7ms with this map. The entries
       repeat a handful of roots between them, so almost every one of those
       calls was re-asking the same question.

       Scoped to the single pass deliberately: it is built here and dropped when
       the query returns, so a link made between two queries is seen by the next
       one. Caching it across calls would be a stale answer to a question about
       the filesystem, which is the thing worth not getting wrong here. */
    const contained = new Map<string, boolean>()
    for (const line of raw.split('\n')) {
      if (!line) continue
      let entry: AuditEntry
      try {
        entry = JSON.parse(line) as AuditEntry
      } catch {
        continue
      }
      if (entry.via === 'client') continue
      if (entry.at < cutoff) continue
      /* One containment test, shared with the plugin gate. Spelled out here as
         string arithmetic it was wrong twice over: `${root}/` doubles the
         separator when the caller passes a root that already ends in one, and
         a cwd is not compared after resolution, so `/repo/../etc` counted as
         inside `/repo`. */
      if (options.root) {
        const cwd = entry.cwd
        if (cwd === undefined) continue
        let inside = contained.get(cwd)
        if (inside === undefined) {
          inside = pathWithin(options.root, cwd)
          contained.set(cwd, inside)
        }
        if (!inside) continue
      }
      out.push(entry)
    }
    return out.reverse()
  }
}
