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

  /** Keep the stopped signal in place until the runtime reports the end or starts another turn. */
  stop(runtime: string, sessionId: string): void {
    const key = TurnSignals.#key(runtime, sessionId)
    const controller = this.#turns.get(key) ?? new AbortController()
    this.#turns.set(key, controller)
    controller.abort()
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
