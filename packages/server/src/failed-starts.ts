import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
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

/** The window that asks: its connection, and what to do when that ends with the message still in its hands. */
export interface Asking { readonly window: AbortSignal | undefined; readonly gone: () => void }

/**
 * The first messages on their way to an agent at this moment, by file: each is
 * in the hands of the window that sends it, for as long as that window is
 * connected. This is what a quit asks about. It is only in memory, so whatever
 * ends the desk leaves the file, which then is a message that did not start.
 */
const sending = new Map<string, {
  /** Sent for the first time, so no window has a card for it: it is in no list, and leaves no receipt. */
  readonly first: boolean
  /** Its chat, once it has one. */
  session: SessionKey | undefined
  readonly window: AbortSignal | undefined
  readonly forget: () => void
}>()

function letGo(path: string): void {
  sending.get(path)?.forget()
  sending.delete(path)
}

function hold(path: string, first: boolean, session: SessionKey | undefined, { window, gone }: Asking): void {
  const before = sending.get(path)
  const left = (): void => {
    letGo(path)
    // Only once what is still being written about it is there to be read.
    void (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(gone)
  }
  before?.forget()
  sending.set(path, { first: before?.first ?? first, session, window, forget: () => window?.removeEventListener('abort', left) })
  if (window?.aborted) left()
  else window?.addEventListener('abort', left, { once: true })
}

const hasChat = (path: string, session: SessionKey): void => {
  const held = sending.get(path)
  if (held) held.session = session
}

/** The chat of each first message on its way, undefined for one that has none yet. */
export const startsOnTheirWay = (home: string): readonly (SessionKey | undefined)[] => {
  const mine = join(folder(home), sep)
  return [...sending].flatMap(([path, { session }]) => path.startsWith(mine) ? [session] : [])
}

export async function listFailedStarts(home: string): Promise<readonly FailedStart[]> {
  const names = await readdir(folder(home)).catch(error => { if (missing(error)) return []; throw error })
  const starts: FailedStart[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!isFailedStartId(id)) continue
    const path = file(home, id), record = await read(path)
    if (record && !('resolved' in record) && !sending.get(path)?.first) starts.push(record)
  }
  return starts
}

/** Keeps a message from the press of Send. One that cannot be written down is on its way all the same, and that is said. */
export function beginStart(home: string, start: FailedStart, by: Asking): Promise<null> {
  const path = file(home, start.id)
  const kept = change(path, async () => {
    if (!await read(path)) await write(home, path, start)
    return null
  })
  hold(path, true, undefined, by)
  return kept
}

/**
 * What a request made for a message on its way, written down before it is
 * answered, so that the next try goes on with it. A failure to write is not one
 * of the request: what it made is there, and its window goes on with it.
 */
export async function noteStart(home: string, id: string | undefined, made: Pick<FailedStart, 'place'> | { readonly session: SessionKey; readonly delivery: 'ready' }): Promise<void> {
  if (id === undefined) return
  const path = file(home, id)
  if ('session' in made) hasChat(path, made.session)
  await change(path, async () => {
    const start = await read(path)
    if (start && !('resolved' in start) && !start.session) await write(home, path, { ...start, ...made })
  }).catch(() => {})
}

export function saveFailedStart(home: string, start: FailedStart): Promise<null> {
  const path = file(home, start.id)
  return change(path, async () => {
    try {
      const current = await read(path)
      // A replay of an old save cannot undo a delivery or a discard.
      const waits = !current || (!('resolved' in current) && (!current.session || (current.session === start.session && current.delivery === 'ready')))
      if (waits) await write(home, path, start)
      return null
    // A save is how a window says that it is through: from here another one may go on with it.
    } finally { letGo(path) }
  })
}

/** Whose a saved message is. `gone` looks whether the folder it would go to is still there. */
export function claimFailedStart(home: string, id: string, by: Asking, gone: (start: FailedStart) => Promise<boolean>): Promise<FailedStartClaim> {
  const path = file(home, id)
  return change<FailedStartClaim>(path, async () => {
    const current = await read(path)
    if (current && 'resolved' in current) return current.resolved === 'accepted' ? { outcome: 'sent', session: current.session } : { outcome: 'discarded' }
    const held = sending.get(path)
    if (held && held.window !== by.window) return { outcome: 'busy' }
    hold(path, false, current?.session, by)
    return { outcome: 'yours', start: current, folderGone: current !== null && await gone(current) }
  })
}

/** What became of a message. The receipt is for the windows that have a card for it: nobody has one of a message on its way for the first time. */
async function settle(home: string, path: string, receipt: Receipt): Promise<void> {
  if (sending.get(path)?.first) await rm(path, { force: true })
  else await write(home, path, receipt)
}

export function removeFailedStart(home: string, id: string): Promise<null> {
  const path = file(home, id)
  return change(path, async () => {
    try {
      const current = await read(path)
      if (!current || !('resolved' in current)) await settle(home, path, { resolved: 'discarded' })
      return null
    } finally { letGo(path) }
  })
}

type Handed<T> = { readonly answer: T } | { readonly refused: boolean; readonly error: unknown }
const said = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Sends a message whose doubt is already written down (`fence`), and takes the doubt away again when the agent does not have it. */
async function handOver<T>(home: string, path: string, fence: FailedStart, send: (began: () => void) => Promise<T>): Promise<Handed<T>> {
  let began = false
  try { return { answer: await send(() => { began = true }) } }
  catch (error) {
    // The agent's own refusal is an answer: it does not have the words, so they can be sent again.
    const refused = !began || agentRefused(error)
    if (refused) await write(home, path, { ...fence, delivery: 'ready', detail: said(error) }).catch(() => {})
    return { refused, error }
  }
}

/**
 * Hands a message over for the first time. Its answer or refusal is the send's
 * own, for the window that waits for it. What is kept is for when that window
 * has gone, and never holds the message up: one that cannot be written down is
 * sent all the same. One that did not go stays in that window's hands, which
 * then saves or removes it.
 */
export function sendFirst<T>(home: string, id: string, session: SessionKey, send: (began: () => void) => Promise<T>): Promise<T> {
  const path = file(home, id)
  return change(path, async () => {
    const start = await read(path).catch(() => null)
    hasChat(path, session)
    if (!start) {
      const answer = await send(() => {})
      letGo(path)
      return answer
    }
    if ('resolved' in start) throw new Error(start.resolved === 'accepted' ? 'This message was already sent.' : 'This message was discarded in another window.')
    if (start.session && (start.session !== session || start.delivery !== 'ready')) throw new Error('This message was already sent in another chat.')
    // Leave a durable fence even if the host stops between dispatch and its reply. Without room for one, what is there must not say "never sent".
    const fence = { ...start, session, delivery: 'unconfirmed' } as const
    await write(home, path, fence).catch(() => rm(path, { force: true }))
    const handed = await handOver(home, path, fence, send)
    if ('error' in handed) throw handed.error
    // It has arrived. A file that cannot be taken away still says to look before sending it again.
    await settle(home, path, { resolved: 'accepted', session }).catch(() => {})
    letGo(path)
    return handed.answer
  })
}

export function sendFailedStart(home: string, id: string, session: SessionKey,
  send: (start: FailedStart, began: () => void) => Promise<unknown>): Promise<FailedStartDelivery> {
  const path = file(home, id)
  return change<FailedStartDelivery>(path, async () => {
    try {
      const start = await read(path)
      if (!start) return { outcome: 'unconfirmed' }
      if ('resolved' in start) return start.resolved === 'accepted' ? { outcome: 'accepted', session: start.session } : { outcome: 'unconfirmed' }
      if (start.session && (start.session !== session || start.delivery !== 'ready')) return { outcome: 'unconfirmed', session: start.session }

      if (!hasContent(start.input)) return { outcome: 'refused', detail: 'There is nothing in this message to send.' }
      hasChat(path, session)
      const fence = { ...start, session, delivery: 'unconfirmed' } as const
      await write(home, path, fence)
      const handed = await handOver(home, path, fence, began => send(fence, began))
      if ('error' in handed) return handed.refused ? { outcome: 'refused', detail: said(handed.error) } : { outcome: 'unconfirmed', session }
      await settle(home, path, { resolved: 'accepted', session })
      return { outcome: 'accepted', session }
    } finally { letGo(path) }
  })
}
