import { StringDecoder } from 'node:string_decoder'

export type ProgramStream = 'stdout' | 'stderr'

/** Takes a piece of what a program wrote. The next piece waits for what this returns. */
export type ProgramOutput = (text: string, stream: ProgramStream) => void | Promise<void>

/**
 * Hands on what a program writes while it runs, in whole characters and each
 * stream in the order it came. What comes while one piece is being taken is
 * joined into the next of its stream, so at most one piece of each waits: a
 * program that writes a character at a time does not become a message each,
 * and a slow taker cannot hold the program's answer back by more than that.
 */
export class LiveOutput {
  readonly #decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  readonly #waiting: { readonly stream: ProgramStream; text: string }[] = []
  #taking: Promise<void> | null = null

  constructor(private readonly take: ProgramOutput) {}

  write(stream: ProgramStream, bytes: Buffer): void {
    this.#add(stream, this.#decoders[stream].write(bytes))
  }

  /** Resolves once everything the program wrote has been taken. */
  async end(): Promise<void> {
    for (const stream of ['stdout', 'stderr'] as const) this.#add(stream, this.#decoders[stream].end())
    await this.#taking
  }

  #add(stream: ProgramStream, text: string): void {
    if (text === '') return
    const next = this.#waiting.find((one) => one.stream === stream)
    if (next) next.text += text
    else this.#waiting.push({ stream, text })
    this.#taking ??= this.#drain()
  }

  async #drain(): Promise<void> {
    for (let next = this.#waiting.shift(); next; next = this.#waiting.shift()) {
      try {
        await this.take(next.text, next.stream)
      } catch {
        // Nobody is left to take it: the program runs on, and its whole output is in the answer.
      }
    }
    this.#taking = null
  }
}
