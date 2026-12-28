import type { FailedStart, OptionValue, RuntimeId, SessionKey } from '@harnessdesk/protocol'
import type { AppSnapshot } from './snapshot'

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

/** The person pressed Stop before the chat had started. */
export class StartStopped extends Error {}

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
  readonly picks: readonly DraftPick[]
}

/**
 * One first message, from the press of Send until its agent has it. It owns
 * what it starts with: nothing chosen on the page after the press changes it.
 */
export class FirstStart {
  readonly #stop = new AbortController()
  /** The message as it is kept for a reload, once it has been put together. */
  record: FailedStart | null = null

  constructor(readonly page: StartPage) {}

  get stopped(): boolean { return this.#stop.signal.aborted }

  stop(): void { this.#stop.abort() }

  /** The work's own answer, or `StartStopped` the moment the person presses Stop. */
  until<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const { signal } = this.#stop
      const stop = (): void => reject(new StartStopped())
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
      void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
    })
  }
}
