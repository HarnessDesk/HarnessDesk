import { withToolCallSignal } from '@harnessdesk/cordis-host'
import type {
  CapabilityContribution,
  CapabilityRegistry,
  ContributionId,
  ContributionKind,
  ExtensionEvent,
  HookInvocation,
  HookVerdict,
  PluginInstance,
  ScopeQuery,
  ToolResult,
} from '@harnessdesk/protocol'

/**
 * Each agent tool call carries the life of the turn it belongs to: a signal
 * the host aborts when that conversation's turn ends, is interrupted, or the
 * conversation goes. Whatever the call asks the person — a plugin step that
 * waits for their say — is withdrawn with it, and a yes that arrives after
 * runs nothing (`withToolCallSignal` in the extension host). A call made
 * while no turn is running has a life of its own instead (`TurnSignals`).
 */
export class CallSignalRegistry implements CapabilityRegistry {
  constructor(private readonly inner: CapabilityRegistry, private readonly signalFor: (scope: ScopeQuery) => AbortSignal | undefined) {}
  list<K extends ContributionKind>(kind: K, query?: ScopeQuery): readonly Extract<CapabilityContribution, { kind: K }>[] { return this.inner.list(kind, query) }
  plugins(): readonly PluginInstance[] { return this.inner.plugins() }
  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    return withToolCallSignal(this.signalFor(scope), () => this.inner.invokeTool(id, args, scope))
  }
  runHooks(invocation: HookInvocation): Promise<HookVerdict> { return this.inner.runHooks(invocation) }
  resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> { return this.inner.resolveContext(query) }
  subscribe(listener: (event: ExtensionEvent) => void): () => void { return this.inner.subscribe(listener) }
}

/**
 * The longest a call made outside any turn lives: as long as the tool bridge
 * itself ever waits for one — its normal two minutes, plus the most a card of
 * the person's may hold it (`CallClock` in the bridge).
 */
export const OUTSIDE_TURN_CALL_MS = 37 * 60_000

/**
 * The live turns' signals, one per conversation: begun when its turn starts,
 * aborted when that turn ends or the conversation goes. A call made while no
 * turn is running — after one ended, before the next — belongs to no turn, so
 * it is never left to wait for the next turn's end: it gets a signal of its
 * own, ended by its caller (the bridge's cancel, its timeout, its socket
 * closing, which `withToolCall` joins to this one) and capped at
 * `outsideTurnMs` whatever its caller does.
 */
export class TurnSignals {
  readonly #turns = new Map<string, AbortController>()
  readonly #outsideTurnMs: number

  constructor(outsideTurnMs: number = OUTSIDE_TURN_CALL_MS) {
    this.#outsideTurnMs = outsideTurnMs
  }

  /** The conversation's turn started: its calls share its life from now on. One still open from before is over. */
  begin(runtime: string, sessionId: string): void {
    const key = TurnSignals.#key(runtime, sessionId)
    this.#turns.get(key)?.abort()
    this.#turns.set(key, new AbortController())
  }

  /**
   * The signal for the turn the conversation is in now, or for a call outside any turn one of its own; none for a
   * call that names no conversation, which nothing can ask a person about.
   */
  signalFor(scope: ScopeQuery): AbortSignal | undefined {
    if (scope.runtime === undefined || scope.sessionId === undefined) return undefined
    return this.#turns.get(TurnSignals.#key(String(scope.runtime), String(scope.sessionId)))?.signal
      ?? AbortSignal.timeout(this.#outsideTurnMs)
  }

  /** The conversation's turn is over — finished, failed or interrupted — or, without `sessionId`, the runtime is gone. */
  end(runtime: string, sessionId?: string): void {
    for (const [key, controller] of this.#turns) {
      if (sessionId === undefined ? key.startsWith(`${runtime}\u0000`) : key === TurnSignals.#key(runtime, sessionId)) {
        this.#turns.delete(key)
        controller.abort()
      }
    }
  }

  static #key(runtime: string, sessionId: string): string {
    return `${runtime}\u0000${sessionId}`
  }
}
