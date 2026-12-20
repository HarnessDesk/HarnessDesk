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
 * runs nothing (`withToolCallSignal` in the extension host).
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
 * The live turns' signals, one per conversation, aborted when its turn ends or
 * it goes. A call made after that gets a fresh one for the turn it is in.
 */
export class TurnSignals {
  readonly #turns = new Map<string, AbortController>()

  /** The signal for the turn the conversation is in now; none for a call that names no conversation. */
  signalFor(scope: ScopeQuery): AbortSignal | undefined {
    if (scope.runtime === undefined || scope.sessionId === undefined) return undefined
    const key = TurnSignals.#key(String(scope.runtime), String(scope.sessionId))
    let controller = this.#turns.get(key)
    if (!controller) {
      controller = new AbortController()
      this.#turns.set(key, controller)
    }
    return controller.signal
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
