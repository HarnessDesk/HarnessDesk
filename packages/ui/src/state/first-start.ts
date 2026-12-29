import { hasContent, type ConfigOption, type FailedStart, type OptionValue, type RuntimeId, type SessionKey, type StartMade, type Worktree } from '@harnessdesk/protocol'
import type { AppSnapshot, DraftPlace } from './snapshot'

/** One pick for the next session, from the moment it is made until the runtime has answered it. */
export interface DraftPick {
  readonly id: string
  readonly value: OptionValue
  /** What it asked for, as a sentence's verb and object: "set Effort to High". */
  readonly words: string
  /** Ends when the runtime took it or refused it, or when a newer pick speaks for its control. */
  readonly answered: Promise<void>
  readonly end: () => void
  /** The first message that waits for this pick: it says a refusal, with what became of the message. */
  start?: FirstStart
  refusal?: string
}

/** Why a draft whose message is on its way takes no pick: it was sent with what stood there, and becomes that chat. */
export const STARTING_PICK = 'This chat is starting. Its settings can be changed once it is open.'

/** The agent would not start on the settings asked for. `taken` are the ones it does take. */
export class SettingsRefused extends Error {
  constructor(message: string, readonly taken: Readonly<Record<string, OptionValue>>) { super(message) }
}

/** The person pressed Stop before the chat had started. */
export class StartStopped extends Error {}

/** How long a stopped start may stay without an answer before the person is told what it still holds. */
export const STOP_PATIENCE_MS = 10_000

/** How the store clears up behind a stopped start. */
export interface ClearingUp {
  takeAway(made: StartMade): Promise<unknown>
  /** The step Stop came in has not answered, or never will (`lost`). */
  unanswered(made: StartMade, lost: boolean): void
}

/** What a saved message lacks before it can be sent. A record without its whole place is of a version that kept only the folder. */
export const startNeeds = ({ needs, input, place, session }: FailedStart): 'picture' | 'place' | 'chat' | 'content' | null =>
  needs ?? (!hasContent(input) ? 'content'
    : session || place.whole || place.cwd === null || place.worktree || place.testCommit || place.isolated ? null : 'place')

/** What stood on the page when Send was pressed. */
export interface StartPage {
  readonly pane: string
  readonly id: number
  readonly draftKey: SessionKey
  readonly navigation: number
  readonly runtime: RuntimeId | undefined
  readonly routeId: string | null
  readonly approvals?: FailedStart['approvals']
  readonly carried?: FailedStart['carried']
  readonly place: Pick<AppSnapshot, 'draftPlace' | 'draftHandoff' | 'workspace'>
  /** What the controls said, picks still on their way included. */
  readonly values: Readonly<Record<string, OptionValue>>
  /** The controls themselves, for the names of those values. */
  readonly options: readonly ConfigOption[]
  readonly picks: readonly DraftPick[]
  /**
   * The draft's worktree, where Run setup was still making it at the press:
   * answered once the setup has started in it, refused as the making was.
   */
  readonly checkout?: () => Promise<Worktree>
}

/**
 * One first message, from the press of Send until its agent has it. It owns
 * what it starts with: nothing chosen on the page after the press changes it.
 *
 * It is a short list of steps, and `step` is the only wait there is between
 * them. Whatever else is waited for belongs in one: that is what makes Stop
 * end it, and what makes Stop take away what it made.
 */
export class FirstStart {
  readonly #stop = new AbortController()
  readonly #back: (() => void)[] = []
  #made: StartMade = {}
  /** The last step, answering whether what it made is not known because its answer was lost. */
  #last: Promise<boolean> = Promise.resolve(false)
  /** The message as the desk keeps it, once it has been put together, until this start is over. */
  record: FailedStart | null = null
  /** The place this start put on the page: the worktree it is making, then the one it made. */
  put: DraftPlace | null = null
  /** A Run setup pressed after Send. The start waits for it before the chat starts, and leaves its worktree to it. */
  setup: Promise<boolean> | null = null
  /** The worktree this start asks for, answered as that request is; null when the start ends without asking. */
  readonly tree: Promise<Worktree | null>
  #asked!: (request: Promise<Worktree> | null) => void

  constructor(readonly page: StartPage) {
    this.tree = new Promise((resolve) => { this.#asked = resolve })
    this.tree.catch(() => {})
  }

  /** The worktree has been asked for. The first word stands. */
  asks(request: Promise<Worktree>): void { this.#asked(request) }

  /** No worktree will be asked for after this. */
  asksNothing(): void { this.#asked(null) }

  get stopped(): boolean { return this.#stop.signal.aborted }

  /** What this window has heard of its start, for a message that ends up waiting in the Inbox. */
  note(change: Partial<FailedStart>): void { if (this.record) this.record = { ...this.record, ...change } }

  /** Puts something on the page back as it was, at the moment of Stop. */
  onStop(back: () => void): void { this.#back.push(back) }

  /** What the start made that is still its own to take away: a worktree a setup waits for is the setup's now. */
  #stillIts(): StartMade {
    const made: StartMade = this.#made
    return this.setup ? { ...(made.chat ? { chat: made.chat } : {}) } : made
  }

  /**
   * The page is as it was at once. What was made goes after the step that Stop
   * came in, so that nothing is taken from under a request still being
   * answered, and in one question.
   */
  stop(clear: ClearingUp): void {
    if (this.stopped) return
    this.#stop.abort()
    for (const back of this.#back.splice(0)) back()
    const late = setTimeout(() => clear.unanswered(this.#stillIts(), false), STOP_PATIENCE_MS)
    void this.#last.then((lost) => {
      clearTimeout(late)
      const made = this.#stillIts()
      if (lost) clear.unanswered(made, true)
      else if (made.chat || made.worktree) void clear.takeAway(made)
    })
  }

  /**
   * One wait. It is not begun after Stop, and ends with `StartStopped` the
   * moment Stop is pressed. `made` says what of its answer is to be taken away
   * then, also when it arrives after Stop.
   */
  step<T>(work: () => Promise<T>, made?: (answer: T) => StartMade): Promise<T> {
    if (this.stopped) return Promise.reject(new StartStopped())
    const working = work()
    this.#last = working.then((answer) => { this.#made = { ...this.#made, ...made?.(answer) }; return false },
      (error: unknown) => made !== undefined && (error as { unanswered?: unknown } | null)?.unanswered === true)
    return new Promise<T>((resolve, reject) => {
      const { signal } = this.#stop
      const stop = (): void => reject(new StartStopped())
      signal.addEventListener('abort', stop, { once: true })
      void working.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
    })
  }
}
