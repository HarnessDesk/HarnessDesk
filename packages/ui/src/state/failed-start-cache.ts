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
    clearCachedFailedStart(id)
    return false
  }
}

export function clearCachedFailedStart(id: string): void {
  try { localStorage.removeItem(PREFIX + id) } catch { /* Storage may be unavailable. */ }
}

const STARTING = 'harnessdesk:starting-first-message:'

/**
 * Keeps a first message for a reload of this window while its chat is still being made. In this window's own storage:
 * another window must not take a message that is on its way for one that failed. A picture too big for that storage is
 * left out rather than the words with it.
 */
export function keepStart(start: FailedStart): void {
  const input = start.input.filter(part => part.type !== 'image')
  const smaller = { ...start, input, detail: `${start.detail} Its images were too large to keep.` }
  for (const record of input.length < start.input.length ? [start, smaller] : [start]) {
    try { sessionStorage.setItem(STARTING + start.id, JSON.stringify(record)); return } catch { /* Full or unavailable. */ }
  }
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
