/**
 * The message Claude Code writes itself when work it put in the background
 * ends: `<task-notification>…<summary>…</summary>…</task-notification>`, in
 * the user's seat, typed by nobody. One reading of it, shared by the live
 * stream, the bridge's own replay and the adapter's.
 */
const ANSI = /\u001b\[[0-9;]*m/g
const NOTICE_LIMIT = 300

/** What a report with no words of its own is called. */
export const TASK_REPORTED = 'A background task reported back'

export const oneLine = (text: string): string => {
  const clean = text.replace(ANSI, '').replace(/\s+/g, ' ').trim()
  return clean.length > NOTICE_LIMIT ? `${clean.slice(0, NOTICE_LIMIT - 1)}…` : clean
}

export const tagContents = (text: string, tag: string): string | null =>
  new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(text)?.[1] ?? null

export const reportSummary = (summary: string): string => oneLine(summary) || TASK_REPORTED

/** The report's own line, or null for a message that is not one. */
export const backgroundReport = (text: string): string | null =>
  text.trim().startsWith('<task-notification>') ? reportSummary(tagContents(text, 'summary') ?? '') : null

/** The text blocks of a stored or streamed user message. */
export const userTexts = (entry: Record<string, unknown>): readonly string[] => {
  const content = (entry['message'] as { content?: unknown } | undefined)?.content
  const blocks = typeof content === 'string' ? [content] : Array.isArray(content) ? content : []
  return blocks.flatMap((block) => typeof block === 'string' ? [block]
    : (block as { type?: string; text?: unknown })?.type === 'text' ? [String((block as { text: unknown }).text)] : [])
}
