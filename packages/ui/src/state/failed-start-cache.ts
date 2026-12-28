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
 * Keeps a first message for a reload of this window while its chat is still being made, and answers whether it is kept.
 * In this window's own storage: another window must not take a message that is on its way for one that failed. Images
 * that would take the room of the drafts are left out, and named.
 */
export function keepStart(start: FailedStart): boolean {
  const key = STARTING + start.id
  const images = start.input.flatMap(part => part.type === 'image' ? [part.name ?? 'an image'] : [])
  const whole = JSON.stringify(start)
  const small = images.length === 0 ? whole : JSON.stringify({ ...start, input: start.input.filter(part => part.type !== 'image'), needs: 'picture',
    detail: `${start.detail} Too large to keep: ${images.join(', ')}. Add ${images.length === 1 ? 'it' : 'them'} again to send this.` } satisfies FailedStart)
  const write = (value: string): boolean => {
    try { sessionStorage.setItem(key, value); return true } catch { return false }
  }
  if (images.length === 0 || startsKept(start.id) + whole.length <= STARTING_ROOM ? write(whole) || (small !== whole && write(small)) : write(small)) return true
  // An older copy of a message that has not left is better than none. Of one that is being handed over it would say
  // that it was never sent, so that one goes.
  if (start.delivery !== 'unconfirmed') return false
  dropStart(start.id)
  return write(small)
}

/** The room the other messages on their way take. */
function startsKept(but: string): number {
  try {
    return Object.keys(sessionStorage).reduce((used, key) => key.startsWith(STARTING) && key !== STARTING + but ? used + (sessionStorage.getItem(key)?.length ?? 0) : used, 0)
  } catch { return 0 }
}

const WINDOW = 'harnessdesk:window'
let unnamed: string | undefined
/** This window's name for the desk, the same after a reload. */
export function windowName(): string {
  try {
    const held = sessionStorage.getItem(WINDOW)
    if (held) return held
    const name = crypto.randomUUID()
    sessionStorage.setItem(WINDOW, name)
    return name
  } catch { return unnamed ??= crypto.randomUUID() }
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
