import { mkdir } from 'node:fs/promises'

import { TOOL_CHECKOUT_CHANGED, toolCallSignal, toolWorkspaceFor, withToolCall } from '@harnessdesk/cordis-host'
import type { McpServerSpec } from '@harnessdesk/agent-inventory'
import { runtimeId, sessionId, turnId, type RuntimeId, type SeatId, type SessionId } from '@harnessdesk/protocol'

import type { Admission, GatedCall } from '../ceilings/gate.js'
import type { ToolGatewayBackend } from '../tool-gateway.js'
import { mcpIdentityDigest } from './catalog.js'
import { EXPIRED_CALLER_REFUSAL, McpToolGateway, type GatewayServer } from './gate.js'
import type { LiveServer } from './plane.js'
import { callStdioMcpServer, listStdioMcpServerTools } from './transport.js'

/**
 * The tool gateway's two phase-12 verbs, wired to a real host: exactly what
 * `bootstrap.ts` serves on the desk's socket, kept here so a test drives the
 * same wiring rather than a copy of it.
 *
 * A Seat's approved servers are reached through `McpToolGateway` — the
 * caller is authenticated first, every listing and every call is admitted
 * by the host's own ceiling gate (and so held by a blind round's embargo),
 * and only then is the server dialled. The spec dialled is the one the Seat
 * froze, held beside its live grant, and checked once more against the
 * identity a person approved before any process starts; a Seat that is gone
 * has no spec left to dial. Every exchange carries the host's quit signal.
 */

export interface AttachmentGatewayHost {
  readonly attachmentsPlane: { liveServersFor(seat: SeatId): readonly LiveServer[] | null; liveSignalFor?(seat: SeatId): AbortSignal | undefined }
  readonly registry: { attachmentSeatOf(runtime: RuntimeId, id: SessionId): SeatId | null }
  readonly ceilingGate: { admit(call: GatedCall): Promise<Admission>; closedFor?(scope: GatedCall['scope']): string | null }
  readonly attachmentSignal: AbortSignal
  invokeAttachedTool(
    name: string, server: string, args: unknown, scope: GatedCall['scope'], current: () => boolean, invoke: (args: unknown, scope: GatedCall['scope']) => Promise<unknown>,
  ): Promise<{ readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly reason: string }>
  /**
   * The folder every server a Seat reaches runs in: host-owned and empty,
   * under machine state. Not the Seat's checkout — a cloned repository's own
   * configuration there (an `.npmrc`, a `.tool-versions`) could change what an
   * approved command resolves to, which the approval never covered.
   */
  readonly attachmentRunDirectory: string
}

export const NO_LONGER_REACHABLE = 'This server is no longer reachable from this Seat; start a new one to apply its attachments.'

export const attachmentGateway = (
  hostOf: () => AttachmentGatewayHost,
  callerOf: (token: string) => { readonly runtime: string; readonly sessionId: string; readonly turnId?: string | undefined } | undefined,
): Required<Pick<ToolGatewayBackend, 'mcpList' | 'mcpCall'>> => {
  // A getter, because the wiring builds this before the host it serves exists.
  const host = {
    get plane() {
      return hostOf().attachmentsPlane
    },
    get registry() {
      return hostOf().registry
    },
    get gate() {
      return hostOf().ceilingGate
    },
    get signal() {
      return hostOf().attachmentSignal
    },
    get cwd() {
      return hostOf().attachmentRunDirectory
    },
  }
  const gateway = new McpToolGateway({
    serversFor: (seat) => {
      const signal = host.plane.liveSignalFor?.(seat)
      return host.plane.liveServersFor(seat)?.map((one) => ({
        seat,
        identity: one.identity,
        endpoint: one.endpoint,
        ...(signal ? { signal } : {}),
        // Every external server is merge until a trusted desk-owned manifest narrows it.
        ceiling: 'merge' as const,
      })) ?? null
    },
    callerOf: (token) => {
      const known = callerOf(token)
      if (!known) return null
      const seat = host.registry.attachmentSeatOf(runtimeId(known.runtime), sessionId(known.sessionId))
      if (!seat) return null
      return { seat, runtime: known.runtime, sessionId: known.sessionId }
    },
    admit: (call) => host.gate.admit(call),
    closedFor: (scope) => host.gate.closedFor?.(scope) ?? null,
  })

  /** The exact spec this Seat froze for this server — or nothing, once the Seat is gone or it no longer matches its approval. */
  const specOf = (server: GatewayServer): McpServerSpec => {
    const spec = host.plane.liveServersFor(server.seat)?.find((one) => one.endpoint === server.endpoint)?.spec
    if (!spec || mcpIdentityDigest(spec) !== server.identity.digest) throw new Error(NO_LONGER_REACHABLE)
    return spec
  }

  /** Created on first use, owner-only; the spec is checked before anything starts. */
  const where = async (server: GatewayServer): Promise<{ readonly spec: McpServerSpec; readonly options: { signal: AbortSignal; cwd: string } }> => {
    const spec = specOf(server)
    await mkdir(host.cwd, { recursive: true, mode: 0o700 })
    return { spec, options: { signal: host.signal, cwd: host.cwd } }
  }

  return {
    mcpList: (caller) => {
      const initial = caller ? callerOf(caller) : undefined
      return gateway.list(caller ?? '', async (server) => {
        const { spec, options } = await where(server)
        const callerScope = caller ? callerOf(caller) : undefined
        if (!initial || !callerScope || initial.runtime !== callerScope.runtime || initial.sessionId !== callerScope.sessionId || host.registry.attachmentSeatOf(runtimeId(callerScope.runtime), sessionId(callerScope.sessionId)) !== server.seat) throw new Error(EXPIRED_CALLER_REFUSAL)
        const closed = host.gate.closedFor?.({ runtime: runtimeId(callerScope.runtime), sessionId: sessionId(callerScope.sessionId) })
        if (closed) throw new Error(closed)
        return listStdioMcpServerTools(spec, options)
      })
    },
    mcpCall: async (caller, server, tool, args, signal, waiting) => {
      const known = caller ? callerOf(caller) : undefined
      const initial = known && { runtime: known.runtime, sessionId: known.sessionId, turnId: known.turnId }
      const gateResult = await gateway.call(caller ?? '', server, tool, async one => {
        if (!initial) return { ok: false as const, reason: EXPIRED_CALLER_REFUSAL }
        const scope = { runtime: runtimeId(initial.runtime), sessionId: sessionId(initial.sessionId),
          ...(initial.turnId ? { turnId: turnId(initial.turnId) } : {}) }
        const life = one.signal
        const current = (): boolean => {
          const known = caller ? callerOf(caller) : undefined
          return known?.runtime === scope.runtime && known.sessionId === scope.sessionId
            && host.registry.attachmentSeatOf(scope.runtime, scope.sessionId) === one.seat
            && !host.gate.closedFor?.(scope) && !life?.aborted
        }
        if (!current()) return { ok: false as const, reason: EXPIRED_CALLER_REFUSAL }
        const spec = specOf(one)
        const callSignal = AbortSignal.any([host.signal, ...(signal ? [signal] : []), ...(life ? [life] : [])])
        return withToolCall({ signal: callSignal, ...(waiting ? { waiting } : {}) }, () =>
          hostOf().invokeAttachedTool(tool, server, args, scope, current, async (snapshot, admitted) => {
            await mkdir(host.cwd, { recursive: true, mode: 0o700 })
            const checkout = toolWorkspaceFor(admitted)
            if (checkout && !await checkout.recheck()) throw new Error(TOOL_CHECKOUT_CHANGED)
            if (!current()) throw new Error(EXPIRED_CALLER_REFUSAL)
            const signal = toolCallSignal() ?? callSignal
            signal.throwIfAborted()
            return callStdioMcpServer(spec, tool, snapshot, { signal, cwd: host.cwd })
          }))
      }).catch(error => {
        if (error instanceof Error && error.message === EXPIRED_CALLER_REFUSAL) return { ok: false as const, reason: EXPIRED_CALLER_REFUSAL }
        throw error
      })
      return gateResult.ok ? gateResult.result : gateResult
    },
  }
}
