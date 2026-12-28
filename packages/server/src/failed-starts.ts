import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failedStartValidator, hasContent, isFailedStartId, type FailedStart, type FailedStartClaim, type FailedStartDelivery, type SessionKey } from '@harnessdesk/protocol'
import { ensureDirectory, syncDirectory } from './directory-sync.js'
import { agentRefused } from './phone-acts.js'

type Receipt = { readonly resolved: 'accepted'; readonly session: SessionKey } | { readonly resolved: 'discarded' }
type Record = FailedStart | Receipt

const folder = (home: string) => join(home, 'failed-starts')
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
const file = (home: string, id: string) => {
  if (!isFailedStartId(id)) throw new Error('Invalid first message ID.')
  return join(folder(home), `${id}.json`)
}

// A disconnected caller can repeat a write while the first one is still
// finishing. Preserve the order the host received changes to this record.
const writes = new Map<string, Promise<unknown>>()
async function change<T>(path: string, apply: () => Promise<T>): Promise<T> {
  const result = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(apply)
  writes.set(path, result)
  try { return await result }
  finally { if (writes.get(path) === result) writes.delete(path) }
}

async function read(path: string): Promise<Record | null> {
  const text = await readFile(path, 'utf8').catch(error => { if (missing(error)) return null; throw error })
  if (text === null) return null
  const value: unknown = JSON.parse(text)
  if (value && typeof value === 'object' && 'resolved' in value) {
    if (value.resolved === 'discarded') return { resolved: 'discarded' }
    if (value.resolved === 'accepted' && 'session' in value && typeof value.session === 'string') {
      return { resolved: 'accepted', session: value.session as SessionKey }
    }
  }
  return failedStartValidator(value)
}

async function write(home: string, path: string, record: Record): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  await ensureDirectory(folder(home))
  try {
    await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true })
    await rename(temp, path)
    await syncDirectory(folder(home))
  } finally {
    await rm(temp, { force: true })
  }
}

export async function listFailedStarts(home: string): Promise<readonly FailedStart[]> {
  const names = await readdir(folder(home)).catch(error => { if (missing(error)) return []; throw error })
  const starts: FailedStart[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!isFailedStartId(id)) continue
    const record = await read(file(home, id))
    if (record && !('resolved' in record)) starts.push(record)
  }
  return starts
}

export function saveFailedStart(home: string, start: FailedStart): Promise<null> {
  const path = file(home, start.id)
  return change(path, async () => {
    const current = await read(path)
    // A replay of an old save cannot undo a delivery or a discard.
    if (!current || (!('resolved' in current) && !current.session)) await write(home, path, start)
    // A save is how a window says how far it got: from here another one may go on with it.
    claims.delete(path)
    return null
  })
}

/** A window that went away does not hold a message for longer than this. */
const CLAIM_MS = 2 * 60_000
/** The windows sending a saved message at this moment, by its file. */
const claims = new Map<string, { readonly window: string; readonly until: number }>()

/** Whose a saved message is. `gone` looks whether the folder it would go to is still there. */
export function claimFailedStart(home: string, id: string, window: string, gone: (start: FailedStart) => Promise<boolean>): Promise<FailedStartClaim> {
  const path = file(home, id)
  return change<FailedStartClaim>(path, async () => {
    const current = await read(path)
    if (current && 'resolved' in current) return current.resolved === 'accepted' ? { outcome: 'sent', session: current.session } : { outcome: 'discarded' }
    const held = claims.get(path)
    if (held && held.window !== window && held.until > Date.now()) return { outcome: 'busy' }
    claims.set(path, { window, until: Date.now() + CLAIM_MS })
    return { outcome: 'yours', start: current, folderGone: current !== null && await gone(current) }
  })
}

export function removeFailedStart(home: string, id: string): Promise<null> {
  const path = file(home, id)
  return change(path, async () => {
    const current = await read(path)
    if (!current || !('resolved' in current)) await write(home, path, { resolved: 'discarded' })
    claims.delete(path)
    return null
  })
}

export function sendFailedStart(home: string, id: string, session: SessionKey,
  send: (start: FailedStart, began: () => void) => Promise<unknown>): Promise<FailedStartDelivery> {
  const path = file(home, id)
  return change<FailedStartDelivery>(path, async () => {
    claims.delete(path)
    const start = await read(path)
    if (!start) return { outcome: 'unconfirmed' }
    if ('resolved' in start) return start.resolved === 'accepted' ? { outcome: 'accepted', session: start.session } : { outcome: 'unconfirmed' }
    if (start.session && (start.session !== session || start.delivery !== 'ready')) return { outcome: 'unconfirmed', session: start.session }

    if (!hasContent(start.input)) return { outcome: 'refused', detail: 'There is nothing in this message to send.' }
    // Leave a durable fence even if the host stops between dispatch and its reply.
    const attempt = { ...start, session, delivery: 'unconfirmed' } as const
    await write(home, path, attempt)
    let began = false
    try { await send(attempt, () => { began = true }) }
    catch (error) {
      // The agent's own refusal is an answer: it does not have the words, so they can be sent again.
      if (began && !agentRefused(error)) return { outcome: 'unconfirmed', session }
      const detail = error instanceof Error ? error.message : String(error)
      await write(home, path, { ...attempt, delivery: 'ready', detail })
      return { outcome: 'refused', detail }
    }
    await write(home, path, { resolved: 'accepted', session })
    return { outcome: 'accepted', session }
  })
}
