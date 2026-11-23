import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

const OUTPUT_BYTES = 64 * 1024

/** Bounded snapshots of the agent's own log, for running and finished tasks. */
export const readTaskOutput = (path: string): { text: string; truncated: boolean } | null => {
  let handle: number
  try { handle = openSync(path, 'r') } catch { return null }
  try {
    const stat = fstatSync(handle)
    if (!stat.isFile()) return null
    const length = Math.min(stat.size, OUTPUT_BYTES)
    const buffer = Buffer.alloc(length)
    const read = readSync(handle, buffer, 0, length, stat.size - length)
    const truncated = stat.size > length
    let start = 0
    if (truncated) {
      const newline = buffer.subarray(0, read).indexOf(10)
      // Prefer whole lines, but keep the tail of a single very long line.
      if (newline >= 0 && newline < read - 1) start = newline + 1
      else while (start < read && (buffer[start]! & 0xc0) === 0x80) start++
    }
    return { text: buffer.subarray(start, read).toString('utf8'), truncated }
  } catch { return null }
  finally { closeSync(handle) }
}
