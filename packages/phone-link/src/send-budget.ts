/** A complete retained event window plus room for framing and replies. */
export const PHONE_SEND_BYTES = 16 * 1024 * 1024
export const PHONE_SEND_FRAMES = 2048

export class SendBudget {
  #bytes = 0
  #frames = 0

  constructor(private readonly maxBytes: number, private readonly maxFrames: number) {}

  take(bytes: number): boolean {
    if (this.#frames >= this.maxFrames || bytes > this.maxBytes - this.#bytes) return false
    this.#frames++
    this.#bytes += bytes
    return true
  }

  release(bytes: number): void {
    this.#frames--
    this.#bytes -= bytes
  }
}
