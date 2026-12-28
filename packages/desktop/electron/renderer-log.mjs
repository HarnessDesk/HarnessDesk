/** The line `FaultBoundary` prints: our word for the part, and the class of the error. */
const FAULT = /^\[fault\] ([a-z-]+) ([A-Za-z]+)$/

/**
 * What one console line of the window leaves in the diagnostics log, as the
 * logger's own arguments, or `null` for a line that is not trouble.
 *
 * A part that could not be drawn is logged by its name and the kind of error
 * only: no source, which is a link, and no words, which may be a person's.
 */
export const rendererLogEntry = (event) => {
  if (event.level !== 'warning' && event.level !== 'error') return null
  const message = String(event.message)
  const fault = FAULT.exec(message)
  if (fault) return ['renderer fault', { part: fault[1], kind: fault[2] }]
  return ['renderer console', { message: message.slice(0, 500), line: event.lineNumber, source: event.sourceId }]
}
