import type { BigIntStats, PathLike, StatOptions, Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'

/** Change just the device from stat after the saved state has been written. */
export function renumberDevice(t: TestContext, method: 'stat' | 'lstat', ...paths: string[]): void {
  type ReadStat = (path: PathLike, options?: StatOptions) => Promise<Stats | BigIntStats | undefined>
  const promises: Record<'stat' | 'lstat', ReadStat> = fs
  const original = promises[method]
  promises[method] = async (path, options) => {
    const info = await original(path, options)
    if (info && paths.includes(String(path))) {
      if (typeof info.dev === 'bigint') info.dev += 1n
      else info.dev += 1
    }
    return info
  }
  syncBuiltinESMExports()
  t.after(() => {
    promises[method] = original
    syncBuiltinESMExports()
  })
}
