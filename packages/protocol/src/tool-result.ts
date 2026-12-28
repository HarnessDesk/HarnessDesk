import type { ToolResultContent } from './items.js'

/**
 * What a tool call's own result actually is, however the runtime shaped it.
 *
 * Every adapter answers a call in its own JSON, and a step used to draw
 * whatever didn't match a known shape as pretty-printed JSON — right for
 * genuinely structured output, wrong for the several shapes that are a plain
 * result wearing a different runtime's envelope: an MCP content array
 * (Claude Code's Agent tool), a command's own record (Antigravity), or an
 * `{output, isError}` pair (DeepSeek). Read once, here, into one of a few
 * known kinds; a shape none of these name stays `'json'`, unchanged.
 *
 * Pure — no React, no store, nothing runtime-specific — so it can be run
 * straight over stored transcripts to check nothing real still falls
 * through. The desktop transcript decides how each kind draws, and the host reads
 * the same result when it counts what a turn did (`turn-receipt.ts`).
 */

export type ToolResultBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly url: string; readonly mimeType?: string }

export type ToolResultReading =
  /** An MCP-shaped content array. */
  | { readonly kind: 'blocks'; readonly blocks: readonly ToolResultBlock[]; readonly error: boolean }
  /** A command's own record. */
  | { readonly kind: 'command'; readonly command: string; readonly output?: string; readonly exitCode?: number }
  /** A bare output-and-error pair. */
  | { readonly kind: 'output'; readonly text: string; readonly error: boolean }
  /** Nothing named above recognised it; it stays structured JSON. */
  | { readonly kind: 'json' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The exit code in a shell result, including the success envelope used by some agents. */
export const shellResultExitCode = (value: unknown): number | undefined => {
  if (!isRecord(value)) return undefined
  const result = isRecord(value['success']) ? value['success'] : value
  const code = result['exitCode'] ?? result['exit_code']
  return typeof code === 'number' ? code : undefined
}

/**
 * The mark the ACP adapter leaves where it lifted an image's bytes out of a
 * raw result (`withoutImageBytes`): the picture is already drawn as its own
 * image part beside this copy, so the block says nothing more here.
 */
const LIFTED = '(shown below)'

/** A base64 image as the data URL a result image draws. */
const dataUrl = (mimeType: unknown, data: unknown): string | null =>
  typeof mimeType === 'string' && typeof data === 'string' && data !== LIFTED ? `data:${mimeType};base64,${data}` : null

/**
 * One block of a content array, in the shape a top-level text/image result
 * already draws; `'drawn'` for an image the adapter already drew beside it.
 * An image arrives three ways: by URL, as MCP's `{data, mimeType}`, or as the
 * model API's `{source: {type: "base64", media_type, data}}`.
 */
const blockOf = (value: unknown): ToolResultBlock | 'drawn' | null => {
  if (!isRecord(value)) return null
  if (value['type'] === 'text' && typeof value['text'] === 'string') {
    return { type: 'text', text: value['text'] }
  }
  if (value['type'] !== 'image') return null
  if (value['data'] === LIFTED) return 'drawn'
  if (typeof value['url'] === 'string') {
    const mimeType = value['mimeType']
    return typeof mimeType === 'string'
      ? { type: 'image', url: value['url'], mimeType }
      : { type: 'image', url: value['url'] }
  }
  const source = value['source']
  const fromMcp = dataUrl(value['mimeType'], value['data'])
  const fromSource = isRecord(source) && source['type'] === 'base64' ? dataUrl(source['media_type'], source['data']) : null
  const url = fromMcp ?? fromSource
  if (url === null) return null
  const mimeType = (fromMcp ? value['mimeType'] : isRecord(source) ? source['media_type'] : undefined) as string
  return { type: 'image', url, mimeType }
}

/**
 * The MCP-shaped content array a tool's own result sometimes arrives wrapped
 * in — `[{type: "text", text: "…"}]`, sometimes one level further under a
 * `content` key. Every element has to be a block this reads, or none of it
 * is: an array carrying one block this module does not know (a
 * `tool_reference` block, among others) falls back to plain JSON as a
 * whole, rather than drawing what it understood and dropping the rest.
 */
/** Only these keys, so a result carrying anything more stays JSON and loses nothing. */
const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key))

const blocksOf = (value: unknown): readonly ToolResultBlock[] | null => {
  const array = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value['content']) && onlyKeys(value, ['content', 'isError'])
      ? value['content']
      : null
  if (!array || array.length === 0) return null
  const blocks = array.map(blockOf)
  if (!blocks.every((block) => block !== null)) return null
  return blocks.filter((block): block is ToolResultBlock => block !== 'drawn')
}

/**
 * A command's own record for what it ran — not text, not a content array,
 * the shell tool's own fields. Read only when the field naming the command
 * and one naming its output are both strings, so an unrelated object with a
 * same-named key is not pulled apart on a coincidence.
 */
const commandOf = (value: unknown): ToolResultReading | null => {
  if (!isRecord(value)) return null
  if (!onlyKeys(value, ['commandLine', 'workingDir', 'exitCode', 'exit_code', 'combinedOutput', 'formatted_output'])) return null
  const command = value['commandLine']
  if (typeof command !== 'string') return null
  const output = value['combinedOutput'] ?? value['formatted_output']
  if (typeof output !== 'string') return null
  const exitCode = shellResultExitCode(value)
  return { kind: 'command', command, output, ...(exitCode === undefined ? {} : { exitCode }) }
}

/** A bare `{output, isError}` pair, carried on every one of some runtimes' results. */
const outputOf = (value: unknown): ToolResultReading | null => {
  if (!isRecord(value) || !onlyKeys(value, ['output', 'isError'])) return null
  const output = value['output']
  if (typeof output !== 'string') return null
  if (typeof value['isError'] !== 'boolean') return null
  return { kind: 'output', text: output, error: value['isError'] }
}

/** Raw bytes as an array of numbers, decoded as UTF-8; null for anything else. */
const bytesText = (value: unknown): string | null => {
  if (!Array.isArray(value) || !value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) return null
  return new TextDecoder().decode(Uint8Array.from(value as number[]))
}

/**
 * A tool's own record naming the tool and carrying what it printed — Grok
 * Build's `{type: "Bash", output}` — where the output may arrive as raw bytes,
 * an array of numbers that drew as `50, 48, 48, …` before it was read here.
 */
const typedOutputOf = (value: unknown): ToolResultReading | null => {
  if (!isRecord(value) || typeof value['type'] !== 'string' || !onlyKeys(value, ['type', 'output', 'isError'])) return null
  const output = value['output']
  const text = typeof output === 'string' ? output : bytesText(output)
  if (text === null) return null
  return { kind: 'output', text, error: value['isError'] === true }
}

/** What a tool's own JSON result reads as, for the transcript to draw. */
export const readToolResult = (value: unknown): ToolResultReading => {
  const blocks = blocksOf(value)
  if (blocks) return { kind: 'blocks', blocks, error: isRecord(value) && value['isError'] === true }
  return commandOf(value) ?? outputOf(value) ?? typedOutputOf(value) ?? { kind: 'json' }
}

const readableJsonText = (value: unknown): string | null => {
  if (typeof value === 'string') return value
  const reading = readToolResult(value)
  if (reading.kind === 'output') return reading.error ? null : reading.text
  if (reading.kind === 'blocks' && !reading.blocks.some((block) => block.type === 'image')) {
    return reading.blocks
      .filter((block): block is Extract<(typeof reading.blocks)[number], { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
  }
  if (isRecord(value)) {
    const prototype = Object.getPrototypeOf(value)
    const keys = Reflect.ownKeys(value)
    if (
      (prototype === Object.prototype || prototype === null)
      && keys.length === 1
      && typeof keys[0] === 'string'
      && ['text', 'output', 'result', 'content', 'stdout'].includes(keys[0])
    ) {
      const onlyValue = value[keys[0]]
      if (typeof onlyValue === 'string') return onlyValue
    }
  }
  return null
}

/** The adapter keeps the raw record on purpose; skip it here when it only restates text. */
export const resultPartsToDraw = (parts: readonly ToolResultContent[]): Array<{ part: ToolResultContent; index: number }> => {
  const texts = parts.filter((part) => part.type === 'text').map((part) => part.text)
  const indexed = parts.map((part, index) => ({ part, index }))
  if (texts.length === 0) return indexed
  const spoken = new Set(texts.map((text) => text.trim()))
  spoken.add(texts.join('\n').trim())
  return indexed.filter(({ part }) => {
    if (part.type !== 'json') return true
    const readable = readableJsonText(part.value)
    return readable === null || !spoken.has(readable.trim())
  })
}
