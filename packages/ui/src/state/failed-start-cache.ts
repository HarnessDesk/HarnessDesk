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
