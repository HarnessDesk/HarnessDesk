import { failedStartValidator, isFailedStartId, type FailedStart } from '@harnessdesk/protocol'

const PREFIX = 'harnessdesk:pending-first-message:'

export function pendingFailedStarts(): Map<string, FailedStart | null> {
  const records = new Map<string, FailedStart | null>()
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue
      const id = key.slice(PREFIX.length)
      if (!isFailedStartId(id)) continue
      try {
        const raw = localStorage.getItem(key)
        if (raw === null) continue
        const value: unknown = JSON.parse(raw)
        const record = value === null ? null : failedStartValidator(value)
        if (record === null || record.id === id) records.set(id, record)
      } catch { /* A damaged record does not hide the other messages. */ }
    }
  } catch { /* Storage may be unavailable. */ }
  return records
}

export function cacheFailedStart(id: string, start: FailedStart | null): boolean {
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify(start))
    return true
  } catch {
    // Full or unavailable. An older copy of the same message is still better than none.
    return false
  }
}

export function clearCachedFailedStart(id: string): void {
  try { localStorage.removeItem(PREFIX + id) } catch { /* Storage may be unavailable. */ }
}

const STARTING = 'harnessdesk:starting-first-message:'

/** The most every message on its way may take together with its images: this storage also holds the unsent drafts. */
export const STARTING_ROOM = 1_000_000

/**
 * Keeps a first message for a reload of this window while its chat is still being made. In this window's own storage:
 * another window must not take a message that is on its way for one that failed. Images that would take the room of the
 * drafts are left out, and named.
 */
export function keepStart(start: FailedStart): void {
  const images = start.input.flatMap(part => part.type === 'image' ? [part.name ?? 'an image'] : [])
  const words = { ...start, input: start.input.filter(part => part.type !== 'image'),
    detail: `${start.detail} Too large to keep: ${images.join(', ')}.` }
  try {
    let used = 0
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(STARTING) && key !== STARTING + start.id) used += sessionStorage.getItem(key)?.length ?? 0
    const whole = JSON.stringify(start)
    sessionStorage.setItem(STARTING + start.id, images.length > 0 && used + whole.length > STARTING_ROOM ? JSON.stringify(words) : whole)
  } catch { /* Full or unavailable: what is kept already stays. */ }
}

export function dropStart(id: string): void {
  try { sessionStorage.removeItem(STARTING + id) } catch { /* Storage may be unavailable. */ }
}

/** The first messages a reload cut short. From here on they are messages that did not start, kept as every other one. */
export function interruptedStarts(): FailedStart[] {
  const starts: FailedStart[] = []
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(STARTING)) continue
      try {
        const start = failedStartValidator(JSON.parse(sessionStorage.getItem(key) ?? 'null'))
        if (cacheFailedStart(start.id, start)) sessionStorage.removeItem(key)
        starts.push(start)
      } catch { /* A damaged record does not hide the other messages. */ }
    }
  } catch { /* Storage may be unavailable. */ }
  return starts
}
