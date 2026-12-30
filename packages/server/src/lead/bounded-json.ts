import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { syncDirectory } from '../directory-sync.js'
import { savedAt } from '../home-file.js'

export type BoundedJsonResult = { readonly kind: 'missing' } | { readonly kind: 'unreadable' } | { readonly kind: 'io'; readonly code: string } | { readonly kind: 'value'; readonly value: unknown }

/** Only absence is empty. Invalid content is distinct from a retryable I/O failure. */
export const readBoundedJsonResult = async (file: string, maxBytes: number): Promise<BoundedJsonResult> => {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > maxBytes) return { kind: 'unreadable' }
      const bytes = Buffer.alloc(stat.size + 1)
      let length = 0
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, length)
        if (read.bytesRead === 0) break
        length += read.bytesRead
      }
      // These files are replaced whole, never added to: one that grew while it was read is read again.
      if (length > stat.size) return { kind: 'io', code: 'EAGAIN' }
      return { kind: 'value', value: JSON.parse(bytes.subarray(0, length).toString('utf8')) }
    } finally { await handle.close() }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'missing' }
    if (error instanceof SyntaxError || code === 'ELOOP') return { kind: 'unreadable' }
    return { kind: 'io', code: code ?? 'I/O' }
  }
}

/**
 * The same for a file that keeps what the person said to the Lead, by the rule of `home-file.ts`: a link is followed, and
 * a link that leads nowhere or a file from a newer HarnessDesk is one that cannot be read, so it is never written over.
 */
export const readSavedJson = async (file: string, maxBytes: number, format = 1): Promise<BoundedJsonResult> => {
  let at: string
  try { at = await savedAt(file) } catch { return { kind: 'io', code: 'ENOENT' } }
  const read = await readBoundedJsonResult(at, maxBytes)
  const version = read.kind === 'value' ? (read.value as { version?: unknown } | null)?.version : undefined
  return typeof version === 'number' && version > format ? { kind: 'io', code: 'saved by a newer HarnessDesk' } : read
}

/** Existing observation-only stores treat unreadable and absent alike; control records use the full result. */
export const readBoundedJson = async (file: string, maxBytes: number): Promise<unknown> => {
  const read = await readBoundedJsonResult(file, maxBytes)
  return read.kind === 'value' ? read.value : undefined
}

/** Temporary file, fsync, `recheck`, rename, directory fsync. `recheck` throwing leaves the old file. */
export const writeAtomicJson = async (file: string, value: unknown, recheck: () => Promise<void>): Promise<void> => {
  const directory = dirname(file)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync() } finally { await handle.close() }
    await recheck()
    await rename(temporary, file)
    await syncDirectory(directory)
  } finally { await rm(temporary, { force: true }) }
}

/** The same for what `readSavedJson` reads: a link stays a link. */
export const writeSavedJson = async (file: string, value: unknown, recheck: () => Promise<void>): Promise<void> =>
  writeAtomicJson(await savedAt(file), value, recheck)
