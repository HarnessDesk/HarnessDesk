import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ComputerSettings } from '@harnessdesk/protocol'

const empty = (): ComputerSettings => ({ enabled: false, alwaysAllow: [], alwaysDeny: [] })
const clone = (value: ComputerSettings): ComputerSettings => ({ ...value, alwaysAllow: [...value.alwaysAllow], alwaysDeny: [...value.alwaysDeny] })
const checked = (raw: unknown): ComputerSettings => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Computer use settings are malformed.')
  const value = raw as Record<string, unknown>
  const ids = (list: unknown): string[] => {
    if (!Array.isArray(list) || list.length > 256 || list.some(id => typeof id !== 'string' || id.length > 255 || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id)))
      throw new Error('Computer use app rules must contain bundle ids.')
    // Bundle ids are matched without case, so they are kept without case duplicates too.
    const seen = new Set<string>()
    return (list as string[]).filter(id => !seen.has(id.toLowerCase()) && !!seen.add(id.toLowerCase()))
  }
  if (typeof value['enabled'] !== 'boolean') throw new Error('Computer use settings must specify whether it is enabled.')
  const alwaysDeny = ids(value['alwaysDeny']), denied = new Set(alwaysDeny.map(id => id.toLowerCase()))
  // An app in both lists is denied, as the engine would treat it, and listed only once.
  return { enabled: value['enabled'], alwaysAllow: ids(value['alwaysAllow']).filter(id => !denied.has(id.toLowerCase())), alwaysDeny }
}

/** Separate from restorable preferences: importing a backup never enables desktop access. */
export class ComputerSettingsStore {
  #value: ComputerSettings | undefined
  #queue: Promise<unknown> = Promise.resolve()
  constructor(readonly path: string) {}
  read(): ComputerSettings {
    if (this.#value) return clone(this.#value)
    try { this.#value = checked(JSON.parse(readFileSync(this.path, 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.#value = empty()
      else throw new Error('Computer use settings cannot be read. Access remains off until the settings file is repaired.')
    }
    return clone(this.#value)
  }
  write(raw: ComputerSettings): Promise<void> {
    const work = this.#queue.catch(() => {}).then(async () => {
      const value = checked(raw)
      // Refuse to overwrite damaged evidence with a fresh grant.
      this.read()
      await mkdir(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
        await rename(temporary, this.path)
        this.#value = value
      } finally { await rm(temporary, { force: true }).catch(() => {}) }
    })
    this.#queue = work
    return work
  }
}
