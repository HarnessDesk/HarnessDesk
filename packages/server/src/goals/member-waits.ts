export interface MemberStatus {
  readonly exists: boolean
  readonly turn: string | null
  readonly stopped: string | null
}

type MailReceipt = Promise<Error | null> | undefined
type RefusingMail = () => MailReceipt

function mailReceipt(departure: MailReceipt, queued: MailReceipt): MailReceipt {
  if (!departure || !queued) return departure ?? queued
  return Promise.all([departure, queued]).then(([releaseError, queueError]) => releaseError ?? queueError)
}

interface Wait {
  readonly caller: string
  readonly member: string
  readonly turn: string | null
  readonly cycle: number
  readonly resolve: (answer: string) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly cleanup: () => void
  readonly refusingMail: RefusingMail | undefined
  saving: boolean
}

/** Event-driven waits for one Goal. The captured turn, not the current one, owns completion. */
export class MemberWaits {
  readonly #waits = new Set<Wait>()

  constructor(private readonly read: (member: string) => MemberStatus) {}

  get size(): number {
    return this.#waits.size
  }

  wait(
    caller: string,
    member: string,
    cycle = 0,
    blockMs = 50_000,
    signal?: AbortSignal,
    refusingMail?: RefusingMail,
    departure?: MailReceipt,
  ): Promise<string> {
    if (!Number.isSafeInteger(cycle) || cycle < 0 || cycle >= Number.MAX_SAFE_INTEGER) {
      return Promise.reject(new Error('Use a nonnegative safe cycle below the maximum safe integer.'))
    }
    if (!Number.isSafeInteger(blockMs) || blockMs < 1_000 || blockMs > 50_000) {
      return Promise.reject(new Error('Wait for between 1000 and 50000 milliseconds.'))
    }
    if (caller === member) {
      return Promise.reject(new Error('Choose another member; a turn cannot wait for itself.'))
    }
    if (signal?.aborted) return Promise.resolve(this.#answer('stopped: the calling turn ended', cycle))

    const status = this.read(member)
    let done: string | undefined
    if (!status.exists) done = 'gone'
    else if (status.turn === null) {
      if (!status.stopped) return Promise.resolve(this.#answer('idle', cycle))
      done = `stopped: ${status.stopped}`
    }
    const saved = done ? mailReceipt(departure, refusingMail?.()) : undefined
    if (done && !saved) return Promise.resolve(this.#answer(done, cycle))
    if (this.#waits.size >= 128) {
      return Promise.reject(new Error('This Goal already has 128 member waits'))
    }

    return new Promise((resolve, reject) => {
      const abort = (): void => this.#finish(waiting, 'stopped: the calling turn ended')
      const waiting: Wait = {
        caller,
        member,
        turn: status.turn,
        cycle,
        resolve,
        reject,
        refusingMail,
        saving: false,
        cleanup: () => signal?.removeEventListener('abort', abort),
        timer: this.deadline(() => this.#finish(waiting, waiting.saving ? 'still saving the refusal of queued mail' : 'still working'), blockMs),
      }
      this.#waits.add(waiting)
      signal?.addEventListener('abort', abort, { once: true })
      if (done) this.#memberDone(waiting, done, saved)
    })
  }

  /**
   * Arms one wait's deadline. A method rather than a bare `setTimeout` so a
   * test can fire a bounded wait as soon as it is armed instead of sleeping
   * out the real second (goal-release-mail.test.ts).
   */
  deadline(fire: () => void, ms: number): ReturnType<typeof setTimeout> {
    return setTimeout(fire, ms)
  }

  ended(member: string, turn: string, reason: string | null): void {
    for (const waiting of [...this.#waits]) {
      if (waiting.member === member && waiting.turn === turn) {
        this.#memberDone(waiting, reason ? `stopped: ${reason}` : 'idle', reason ? waiting.refusingMail?.() : undefined)
      }
    }
  }

  gone(member: string, release?: Promise<Error | null>): void {
    for (const waiting of [...this.#waits]) {
      if (waiting.caller === member) this.#finish(waiting, 'gone')
      else if (waiting.member === member) {
        this.#memberDone(waiting, 'gone', mailReceipt(release, waiting.refusingMail?.()))
      }
    }
  }

  cancel(caller: string): void {
    for (const waiting of [...this.#waits]) {
      if (waiting.caller === caller) this.#finish(waiting, 'stopped: the calling turn ended')
    }
  }

  close(reason = 'the desk closed'): void {
    for (const waiting of [...this.#waits]) this.#finish(waiting, `stopped: ${reason}`)
  }

  #answer(text: string, cycle: number): string {
    return `${text.replace(/[\r\n]+/g, ' ').slice(0, 2_000)}; cycle: ${cycle + 1}`
  }

  /** The captured turn ended. Its mail receipt shares this wait’s existing deadline and cancellation. */
  #memberDone(waiting: Wait, answer: string, saved: Promise<Error | null> | undefined): void {
    if (waiting.saving) return
    if (!saved) return this.#finish(waiting, answer)
    waiting.saving = true
    void saved.then(error => this.#finish(waiting, error
      ? new Error(`The conversation stopped, but the room could not save the refusal of its queued mail: ${error.message}`)
      : answer))
  }

  #finish(waiting: Wait, answer: string | Error): void {
    if (!this.#waits.delete(waiting)) return
    clearTimeout(waiting.timer)
    waiting.cleanup()
    if (answer instanceof Error) waiting.reject(answer)
    else waiting.resolve(this.#answer(answer, waiting.cycle))
  }
}
