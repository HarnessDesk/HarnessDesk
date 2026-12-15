/**
 * NDJSON framing.
 *
 * The app-server writes one JSON value per line. Payloads are not small — a
 * single `fileChange` item can carry a multi-megabyte diff — so the decoder
 * works on buffered chunks and never assumes a message arrives whole.
 */

export interface DecoderOptions {
  /**
   * Guard against a malformed peer streaming an unbounded line. Generous by
   * default because legitimate payloads do get large: a plugin catalog was
   * measured at 67 MB on one line.
   */
  readonly maxLineBytes?: number
  readonly onMalformedLine?: (line: string, error: unknown) => void
  /**
   * A line past the limit is skipped to its newline rather than buffered, and
   * reported here with its first characters, which name the request a
   * response answers (`{"id":…`), and its full size once its end arrived.
   */
  readonly onOversizedLine?: (head: string, size: number) => void
}

const DEFAULT_MAX_LINE_BYTES = 256 * 1024 * 1024
const HEAD_CHARS = 256

export class NdjsonDecoder {
  #buffer = ''
  /** Set while the rest of an oversized line is being skipped: its head, and how much was seen. */
  #skipping: { head: string; size: number } | null = null
  readonly #maxLineBytes: number
  readonly #onMalformedLine: ((line: string, error: unknown) => void) | undefined
  readonly #onOversizedLine: ((head: string, size: number) => void) | undefined

  constructor(options: DecoderOptions = {}) {
    this.#maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES
    this.#onMalformedLine = options.onMalformedLine
    this.#onOversizedLine = options.onOversizedLine
  }

  /**
   * Feeds a chunk and yields every complete message it produced. A trailing
   * partial line is retained for the next call, up to the limit; past it, the
   * line is dropped to its newline and the stream goes on after it — losing
   * one message, never every message after it.
   */
  push(chunk: string): unknown[] {
    if (this.#skipping) {
      const newline = chunk.indexOf('\n')
      if (newline === -1) {
        this.#skipping.size += chunk.length
        return []
      }
      const { head, size } = this.#skipping
      this.#skipping = null
      this.#onOversizedLine?.(head, size + newline)
      chunk = chunk.slice(newline + 1)
    }
    this.#buffer += chunk

    const out: unknown[] = []
    let start = 0
    while (true) {
      const newline = this.#buffer.indexOf('\n', start)
      if (newline === -1) break
      const line = this.#buffer.slice(start, newline).trim()
      start = newline + 1
      if (line.length === 0) continue
      try {
        out.push(JSON.parse(line))
      } catch (error) {
        // A single unparsable line must not poison the stream: Codex writes
        // diagnostics to stderr, but a stray write to stdout is survivable.
        this.#onMalformedLine?.(line, error)
      }
    }
    if (start > 0) this.#buffer = this.#buffer.slice(start)
    // Only the unfinished line counts against the limit: complete lines
    // arriving together in one chunk are not one long line.
    if (this.#buffer.length > this.#maxLineBytes) {
      this.#skipping = { head: this.#buffer.slice(0, HEAD_CHARS), size: this.#buffer.length }
      this.#buffer = ''
    }
    return out
  }

  /** Bytes held back waiting for a newline. Useful in diagnostics. */
  get pending(): number {
    return this.#buffer.length
  }

  reset(): void {
    this.#buffer = ''
    this.#skipping = null
  }
}

export const encodeLine = (value: unknown): string => `${JSON.stringify(value)}\n`
