import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

export const buildHostRenderer = async (directory: string) => {
  await promisify(execFile)('pnpm', ['--filter', '@harnessdesk/ui', 'exec', 'vite', 'build', '--outDir', directory, '--emptyOutDir'], {
    cwd: resolve(import.meta.dirname, '../..'), timeout: 90_000, maxBuffer: 1024 * 1024,
  })
}

export const bounded = async <T>(label: string, operation: () => Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>
  try { return await Promise.race([operation(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 15_000) })]) }
  finally { clearTimeout(timer!) }
}
