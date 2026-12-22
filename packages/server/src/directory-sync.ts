import { closeSync, fsyncSync, openSync } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

// Flush the links made by recursive mkdir, including links another writer may
// have just made under the host state directory. The file writer flushes the leaf.
export async function ensureDirectory(directory: string, levels = 1): Promise<void> {
  const leaf = resolve(directory)
  const first = await mkdir(leaf, { recursive: true, mode: 0o700 })
  let boundary = first && dirname(first)
  let current = leaf
  while (dirname(current) !== current && (levels > 0 || boundary)) {
    current = dirname(current)
    await syncDirectory(current)
    if (current === boundary) boundary = undefined
    levels--
  }
}

/**
 * Whether this platform can flush a folder. On macOS and Linux a rename, a
 * creation or a removal is durable only once its folder is flushed. Windows
 * cannot flush a folder handle (the call fails with EPERM) and NTFS journals
 * the rename itself, so there the step is left out: otherwise every save, and
 * the desk's own start, would fail.
 */
export const flushesFolders = (platform: NodeJS.Platform = process.platform): boolean => platform !== 'win32'

/**
 * Makes the last rename, creation or removal in `folder` durable. Every save
 * that flushes its folder goes through here, so no store learns the rule
 * above on its own. A failed flush is the error reported, not the close after it.
 */
export async function syncDirectory(folder: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!flushesFolders(platform)) return
  const handle = await open(folder, 'r')
  let failed = false
  try {
    await handle.sync()
  } catch (error) {
    failed = true
    throw error
  } finally {
    try { await handle.close() } catch (error) { if (!failed) throw error }
  }
}

/** The same, for the few callers that must not yield. */
export function syncDirectorySync(folder: string, platform: NodeJS.Platform = process.platform): void {
  if (!flushesFolders(platform)) return
  const fd = openSync(folder, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
