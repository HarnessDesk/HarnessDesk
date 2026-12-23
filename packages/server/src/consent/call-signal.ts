import type { ScopeQuery } from '@harnessdesk/protocol'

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
  readonly #turns = new Map<string, { readonly id: string; readonly controller: AbortController }>()
  readonly #stops = new Map<string, AbortController>()
  readonly #outsideTurnMs: number

  constructor(outsideTurnMs: number = OUTSIDE_TURN_CALL_MS) {
    this.#outsideTurnMs = outsideTurnMs
  }

  /** The conversation's turn started: its calls share its life from now on. One still open from before is over. */
  begin(runtime: string, sessionId: string, id: string): void {
    const key = TurnSignals.#key(runtime, sessionId)
    const previous = this.#turns.get(key)
    if (previous?.id === id) return
    previous?.controller.abort()
    if (this.#stops.get(key)?.signal.aborted) this.#stops.delete(key)
    this.#turns.set(key, { id, controller: new AbortController() })
  }

  /**
   * The signal for the turn the conversation is in now, or for a call outside any turn one of its own; none for a
   * call that names no conversation, which nothing can ask a person about.
   */
  signalFor(scope: ScopeQuery): AbortSignal | undefined {
    if (scope.runtime === undefined || scope.sessionId === undefined) return undefined
    const turn = this.#turns.get(TurnSignals.#key(String(scope.runtime), String(scope.sessionId)))
    if (scope.turnId !== undefined && scope.turnId !== turn?.id) return AbortSignal.abort()
    return turn?.controller.signal ?? AbortSignal.timeout(this.#outsideTurnMs)
  }

  /** A helper can outlast the root's turn. Its root's Stop still ends its call. */
  stopSignalFor(runtime: string, sessionId: string): AbortSignal {
    return this.#stopController(runtime, sessionId).signal
  }

  #stopController(runtime: string, sessionId: string): AbortController {
    const key = TurnSignals.#key(runtime, sessionId)
    let controller = this.#stops.get(key)
    if (!controller) {
      controller = new AbortController()
      this.#stops.set(key, controller)
    }
    return controller
  }

  /** Keep the stopped signal in place until the runtime reports the end or starts another turn. */
  stop(runtime: string, sessionId: string): void {
    const key = TurnSignals.#key(runtime, sessionId)
    const turn = this.#turns.get(key)
    turn?.controller.abort()
    this.#stopController(runtime, sessionId).abort()
  }

  /** Only the turn that completed may withdraw its calls. One that was interrupted was stopped, whoever asked for it. */
  complete(runtime: string, sessionId: string, id: string, interrupted = false): void {
    const key = TurnSignals.#key(runtime, sessionId)
    const turn = this.#turns.get(key)
    if (turn?.id !== id) return
    if (interrupted) this.#stopController(runtime, sessionId).abort()
    this.#turns.delete(key)
    turn.controller.abort()
  }

  /** Releases a conversation, or all of a runtime's conversations. */
  end(runtime: string, sessionId?: string): void {
    const matches = (key: string) => sessionId === undefined ? key.startsWith(`${runtime}\u0000`) : key === TurnSignals.#key(runtime, sessionId)
    for (const [key, turn] of this.#turns) {
      if (matches(key)) {
        this.#turns.delete(key)
        turn.controller.abort()
      }
    }
    for (const [key, stop] of this.#stops) {
      if (matches(key)) {
        this.#stops.delete(key)
        stop.abort()
      }
    }
  }

  static #key(runtime: string, sessionId: string): string {
    return `${runtime}\u0000${sessionId}`
  }
}
