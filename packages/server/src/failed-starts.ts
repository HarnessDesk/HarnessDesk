import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failedStartValidator, isFailedStartId, type FailedStart } from '@harnessdesk/protocol'

const folder = (home: string) => join(home, 'failed-starts')
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
const file = (home: string, id: string) => {
  if (!isFailedStartId(id)) throw new Error('Invalid first message ID.')
  return join(folder(home), `${id}.json`)
}

// A disconnected caller can repeat a write while the first one is still
// finishing. Preserve the order the host received changes to this record.
const writes = new Map<string, Promise<null>>()
async function change(path: string, apply: () => Promise<void>): Promise<null> {
  const result = (writes.get(path) ?? Promise.resolve(null)).catch(() => null).then(async () => {
    await apply()
    return null
  })
  writes.set(path, result)
  try { return await result }
  finally { if (writes.get(path) === result) writes.delete(path) }
}

export async function listFailedStarts(home: string): Promise<readonly FailedStart[]> {
  const names = await readdir(folder(home)).catch(error => { if (missing(error)) return []; throw error })
  const starts: FailedStart[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!isFailedStartId(id)) continue
    const text = await readFile(file(home, id), 'utf8').catch(error => { if (missing(error)) return null; throw error })
    if (text !== null) starts.push(failedStartValidator(JSON.parse(text)))
  }
  return starts
}

export function saveFailedStart(home: string, start: FailedStart): Promise<null> {
  const path = file(home, start.id)
  return change(path, async () => {
    const temp = `${path}.${randomUUID()}.tmp`
    await mkdir(folder(home), { recursive: true, mode: 0o700 })
    try {
      // Save each message on its own so a large attachment does not rewrite the other drafts.
      await writeFile(temp, JSON.stringify(start), { mode: 0o600, flag: 'wx', flush: true })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  })
}

export function removeFailedStart(home: string, id: string): Promise<null> {
  const path = file(home, id)
  return change(path, () => rm(path, { force: true }))
}
