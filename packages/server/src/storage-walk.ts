import { join } from 'node:path'
import { lstat, readdir } from './plain-fs.js'

/** Four outstanding fs operations at most; symbolic links are measured, never followed. An aborted walk is refused. */
export const diskBytes = (root: string, signal?: AbortSignal): Promise<number> => new Promise((resolve, reject) => {
  const queue = [root]
  let active = 0, bytes = 0, failed = false
  const pump = (): void => {
    if (failed) return
    if (signal?.aborted) { failed = true; reject(new Error('The measurement was stopped.')); return }
    if (!queue.length && !active) { resolve(bytes); return }
    while (queue.length && active < 4) {
      const path = queue.pop()!
      active++
      void (async () => {
        let info
        try { info = await lstat(path) }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
        if (info.isDirectory()) for (const name of await readdir(path)) queue.push(join(path, name))
        else bytes += info.size
      })().then(() => { active--; pump() }, error => { failed = true; reject(error) })
    }
  }
  pump()
})
