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

/**
 * Structured output as a person reads it. Plain JSON stays JSON. A result
 * carrying multi-line text, or a string that is itself JSON (a runtime that
 * encodes its result twice), is drawn as `key: value` lines with that text as
 * written: JSON would turn every newline into `\n` and every quote into `\"`.
 */
export const readableJson = (value: unknown): string =>
  unescapes(value) ? lines(value, '').join('\n') : JSON.stringify(value, null, 2)
