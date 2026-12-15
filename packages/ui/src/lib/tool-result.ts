/** A tool call's own result, read once: the reading lives in `@harnessdesk/protocol`, which the host shares. */
export { readToolResult, resultPartsToDraw, type ToolResultBlock, type ToolResultReading } from '@harnessdesk/protocol'

/** A string that is itself a JSON document — some runtimes encode a result twice. */
const embedded = (text: string): unknown => {
  if (!/^\s*[[{]/.test(text)) return undefined
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

const unescapes = (value: unknown): boolean =>
  typeof value === 'string' ? value.includes('\n') || embedded(value) !== undefined
    : Array.isArray(value) ? value.some(unescapes)
      : typeof value === 'object' && value !== null && Object.values(value).some(unescapes)

const lines = (value: unknown, indent: string): string[] => {
  if (typeof value === 'string') {
    const inner = embedded(value)
    if (inner !== undefined && typeof inner === 'object' && inner !== null) return lines(inner, indent)
    return value.includes('\n') ? value.replace(/\n$/, '').split('\n').map(line => `${indent}${line}`) : [`${indent}${value}`]
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}[]`]
    return value.flatMap(entry => {
      const [first = '', ...rest] = lines(entry, `${indent}  `)
      return [`${indent}- ${first.slice(indent.length + 2)}`, ...rest]
    })
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
    if (entries.length === 0) return [`${indent}{}`]
    return entries.flatMap(([key, entry]) => {
      const scalar = entry === null || typeof entry !== 'object'
      const text = typeof entry === 'string' ? entry : null
      if (scalar && (text === null || (!text.includes('\n') && embedded(text) === undefined)))
        return [`${indent}${key}: ${typeof entry === 'string' ? entry : JSON.stringify(entry)}`]
      return [`${indent}${key}:`, ...lines(entry, `${indent}  `)]
    })
  }
  return [`${indent}${JSON.stringify(value)}`]
}

/** The fewest bytes read as text: a short list of small numbers is more likely numbers. */
const BYTES_MIN = 8

/**
 * A list of bytes that is text, as that text: some runtimes hand a command's
 * output over as its raw bytes, a JSON array of numbers, which drew one
 * number per line down the whole conversation (blind test kenji-22). Only a
 * list of whole numbers 0–255 that decodes as UTF-8 and reads as text — no
 * control characters but tabs and line ends — is taken; anything else stays
 * the numbers it is.
 */
const bytesText = (value: readonly unknown[]): string | undefined => {
  if (value.length < BYTES_MIN || !value.every(entry => Number.isInteger(entry) && (entry as number) >= 0 && (entry as number) <= 255)) return undefined
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(value as number[]))
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ? undefined : text
  } catch { return undefined }
}

/** Every byte list in a result that is text, read as that text. */
const decodeBytes = (value: unknown): unknown => {
  if (Array.isArray(value)) return bytesText(value) ?? value.map(decodeBytes)
  if (typeof value === 'object' && value !== null) {
    // A serialised buffer, `{ type: 'Buffer', data: [...] }`, is its bytes.
    const buffer = value as { type?: unknown; data?: unknown }
    if (buffer.type === 'Buffer' && Array.isArray(buffer.data) && Object.keys(value).length === 2) {
      const text = bytesText(buffer.data)
      if (text !== undefined) return text
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodeBytes(entry)]))
  }
  return value
}

/**
 * Structured output as a person reads it. Plain JSON stays JSON. A result
 * carrying multi-line text, or a string that is itself JSON (a runtime that
 * encodes its result twice), is drawn as `key: value` lines with that text as
 * written: JSON would turn every newline into `\n` and every quote into `\"`.
 * Output handed over as raw bytes is read as the text it is.
 */
export const readableJson = (raw: unknown): string => {
  const value = decodeBytes(raw)
  return unescapes(value) ? lines(value, '').join('\n') : JSON.stringify(value, null, 2)
}
